import { ApiError, GatewayClient, normalizeGatewayUrl } from './api';
import { Remote } from './remote';
import { mountBoot } from './screens/boot';
import { mountFullscreen, mountLive } from './screens/live';
import { mountPlayback } from './screens/playback';
import { mountSettings } from './screens/settings';
import { mountSetup } from './screens/setup';
import {
  GRID_LAYOUTS,
  type AppContext,
  type AppSettings,
  type Bootstrap,
  type GridLayout,
  type Route,
  type Screen,
  type StatusPayload,
  type ToastKind,
} from './types';
import { esc, icon, updateClocks, updateStatusPill } from './ui';

const STORAGE = {
  url: 'instaon.gatewayUrl',
  token: 'instaon.token',
  settings: 'instaon.settings',
} as const;

const DEFAULT_SETTINGS: AppSettings = { layout: '4x4', lastPlaybackChannel: 1 };
const STATUS_POLL_MS = 5000;
const OFFLINE_RETRY_MS = 3000;

// Optional gateway address baked into a build, so a packaged TV app only needs
// the 6-digit code:
//   VITE_DEFAULT_GATEWAY_URL=https://tv.example.com npm run app:package
const BUILD_GATEWAY_URL = (() => {
  const raw = String(import.meta.env.VITE_DEFAULT_GATEWAY_URL || '').trim();
  return raw ? normalizeGatewayUrl(raw) : '';
})();

function storageGet(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function storageSet(key: string, value: string | null): void {
  try {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, value);
  } catch {
    // Storage can be unavailable (private mode); the app keeps working for this session.
  }
}

function loadSettings(): AppSettings {
  try {
    const raw = storageGet(STORAGE.settings);
    if (!raw) return { ...DEFAULT_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<AppSettings>;
    const layout =
      parsed.layout && Object.prototype.hasOwnProperty.call(GRID_LAYOUTS, parsed.layout)
        ? (parsed.layout as GridLayout)
        : DEFAULT_SETTINGS.layout;
    const last = Number(parsed.lastPlaybackChannel);
    return {
      layout,
      lastPlaybackChannel: Number.isInteger(last) && last >= 1 ? last : DEFAULT_SETTINGS.lastPlaybackChannel,
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

function cameraSignature(boot: Bootstrap | null): string {
  if (!boot) return '';
  return JSON.stringify(
    boot.cameras.map((c) => [c.channel, c.name, c.floor, c.poster || '', c.source || '', c.hasOverride ? 1 : 0, c.accent || '']),
  );
}

export function startApp(appEl: HTMLElement): void {
  appEl.innerHTML = `
    <div class="screen" id="screen"></div>
    <div class="toast-root" id="toast-root" role="status" aria-live="polite"></div>`;

  const screenEl = appEl.querySelector<HTMLElement>('#screen')!;
  const toastRoot = appEl.querySelector<HTMLElement>('#toast-root')!;
  const client = new GatewayClient();
  const remote = new Remote();

  let paired = false;
  let mounted = false;
  let current: Screen | null = null;
  let pollTimer: number | null = null;
  let pollGen = 0;
  let pollInFlight = false;
  let bootSig = '';
  let pendingRoute: Route | null = null;

  // -------------------------------------------------------------------------
  // Toast notifications
  // -------------------------------------------------------------------------
  function clearToasts(): void {
    toastRoot.innerHTML = '';
  }

  function toast(message: string, kind: ToastKind = 'info', durationMs = 3600): void {
    if (!toastRoot) return;
    const el = document.createElement('div');
    el.className = `toast ${kind}`;
    const glyph = kind === 'success' ? 'check' : kind === 'error' || kind === 'warn' ? 'alert' : 'info';
    el.innerHTML = `${icon(glyph)}<span>${esc(message)}</span>`;
    while (toastRoot.children.length >= 3) toastRoot.firstElementChild?.remove();
    toastRoot.appendChild(el);
    // Next frame so the entrance transition runs.
    window.requestAnimationFrame(() => el.classList.add('show'));
    window.setTimeout(() => {
      el.classList.remove('show');
      window.setTimeout(() => el.remove(), 280);
    }, Math.max(1200, durationMs));
  }

  // -------------------------------------------------------------------------
  // Polling helpers (declared before ctx uses them)
  // -------------------------------------------------------------------------
  function clearPollTimer(): void {
    if (pollTimer !== null) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
  }

  function schedulePoll(delay: number): void {
    clearPollTimer();
    if (!paired || !mounted) return;
    const gen = pollGen;
    pollTimer = window.setTimeout(() => {
      pollTimer = null;
      void pollStatus(gen);
    }, delay);
  }

  async function pollStatus(gen: number): Promise<void> {
    if (!mounted || gen !== pollGen || !paired) return;
    if (pollInFlight) {
      schedulePoll(800);
      return;
    }
    pollInFlight = true;
    const wasOnline = ctx.online;
    try {
      const next = await client.status();
      if (gen !== pollGen || !paired) return;
      ctx.applyStatus(next, true);
      if (!wasOnline) {
        // Reconnected after a dropout: pull a fresh bootstrap so names/devices are current.
        try {
          const fresh = await client.bootstrap();
          if (gen === pollGen && paired) ctx.applyBootstrap(fresh);
        } catch {
          // the next poll will try again
        }
      }
    } catch (err) {
      if (gen !== pollGen || !paired) return;
      if (err instanceof ApiError && err.status === 401) {
        ctx.unpair('This TV is no longer paired with the gateway. Enter the pairing code again.');
        return;
      }
      ctx.applyStatus(ctx.status, false);
    } finally {
      if (gen === pollGen) {
        pollInFlight = false;
        schedulePoll(ctx.online ? STATUS_POLL_MS : OFFLINE_RETRY_MS);
      }
    }
  }

  function pollNow(): void {
    if (!paired || !mounted) return;
    clearPollTimer();
    const gen = pollGen;
    void pollStatus(gen);
  }

  // -------------------------------------------------------------------------
  // Navigation
  // -------------------------------------------------------------------------
  function mountScreen(target: Route): Screen | null {
    try {
      switch (target.name) {
        case 'boot':
          return mountBoot(screenEl, ctx);
        case 'setup':
          return mountSetup(screenEl, ctx);
        case 'live':
          return mountLive(screenEl, ctx);
        case 'fullscreen':
          return mountFullscreen(screenEl, ctx, target.channel);
        case 'playback':
          return mountPlayback(screenEl, ctx, { channel: target.channel });
        case 'settings':
          return mountSettings(screenEl, ctx);
        default:
          return null;
      }
    } catch (err) {
      console.error('[app] screen failed to mount', target, err);
      return null;
    }
  }

  function navigate(next: Route): void {
    if (!mounted) {
      pendingRoute = next;
      return;
    }
    let target = next;
    if (target.name !== 'boot' && target.name !== 'setup') {
      if (!paired) target = { name: 'setup' };
      else if (!ctx.boot) target = { name: 'boot' };
    }
    ctx.route = target;
    if (current) {
      try {
        current.destroy();
      } catch (err) {
        console.error('[app] screen teardown failed', err);
      }
      current = null;
    }
    screenEl.innerHTML = '';
    screenEl.className = `screen screen-${target.name}`;
    try {
      window.scrollTo(0, 0);
    } catch {
      // ignore
    }
    const screen = mountScreen(target);
    if (!screen) {
      screenEl.innerHTML = `
        <div class="boot-screen">
          <div class="boot-card">
            <div class="boot-brand">
              <div class="brand-mark xl">${icon('logo')}</div>
              <div>
                <div class="boot-name">InstaOn <span>TV</span></div>
                <div class="boot-sub">Something went wrong opening this screen</div>
              </div>
            </div>
            <div class="boot-actions">
              <button type="button" class="btn primary" data-focusable data-recover data-autofocus>${icon('refresh')}<span>Back to Live view</span></button>
            </div>
          </div>
        </div>`;
      screenEl.querySelector('[data-recover]')?.addEventListener('click', () => {
        if (paired && ctx.boot) navigate({ name: 'live' });
        else if (paired) navigate({ name: 'boot' });
        else navigate({ name: 'setup' });
      });
      current = {
        destroy() {},
        onBack() {
          return true;
        },
      };
      remote.focusInitial(screenEl);
      return;
    }
    current = screen;
    updateStatusPill(document, ctx);
    updateClocks(document);
  }

  function handleBack(): void {
    if (current?.onBack?.()) return;
    if (ctx.route.name === 'live' || ctx.route.name === 'boot' || ctx.route.name === 'setup') return;
    navigate({ name: 'live' });
  }

  // -------------------------------------------------------------------------
  // Context
  // -------------------------------------------------------------------------
  const ctx: AppContext = {
    client,
    remote,
    boot: null,
    status: null,
    online: true,
    settings: loadSettings(),
    route: { name: 'setup' },
    gatewayUrl() {
      return paired ? client.baseUrl : '';
    },
    defaultGatewayUrl() {
      if (BUILD_GATEWAY_URL) return BUILD_GATEWAY_URL;
      try {
        if (location.protocol === 'http:' || location.protocol === 'https:') {
          const local = location.hostname === 'localhost' || location.hostname === '127.0.0.1';
          // In `vite dev` the app is served from :5173 while the gateway runs on :8787.
          // A packaged/served production build is hosted by the gateway itself.
          if (import.meta.env.DEV && local && location.port !== '8787') return 'http://localhost:8787';
          return location.origin;
        }
      } catch {
        // ignore
      }
      return '';
    },
    saveSettings(patch) {
      ctx.settings = { ...ctx.settings, ...patch };
      storageSet(STORAGE.settings, JSON.stringify(ctx.settings));
    },
    navigate,
    toast,
    savePairing(url, token) {
      const norm = normalizeGatewayUrl(url);
      paired = Boolean(norm && token);
      client.configure(norm, token);
      storageSet(STORAGE.url, norm || null);
      storageSet(STORAGE.token, token || null);
      pollGen += 1;
      pollInFlight = false;
      clearToasts();
      updateStatusPill(document, ctx);
      schedulePoll(2000);
    },
    unpair(message) {
      paired = false;
      pollGen += 1;
      pollInFlight = false;
      clearPollTimer();
      storageSet(STORAGE.url, null);
      storageSet(STORAGE.token, null);
      client.configure('', '');
      ctx.boot = null;
      ctx.status = null;
      ctx.online = true;
      bootSig = '';
      clearToasts();
      updateStatusPill(document, ctx);
      navigate({ name: 'setup' });
      if (message) toast(message, 'warn', 6500);
    },
    applyBootstrap(next) {
      if (!next) return;
      const prevSig = bootSig;
      ctx.boot = next;
      ctx.online = true;
      bootSig = cameraSignature(next);
      updateStatusPill(document, ctx);
      if (prevSig && prevSig !== bootSig && ctx.route.name === 'live') {
        // Camera names/floors changed (e.g. metadata arrived) — rebuild the grid once.
        navigate({ name: 'live' });
        return;
      }
      current?.onBootstrap?.(next);
    },
    applyStatus(next, nextOnline) {
      ctx.online = nextOnline;
      if (next) {
        ctx.status = next;
        if (ctx.boot) {
          ctx.boot = {
            ...ctx.boot,
            version: next.version || ctx.boot.version,
            demo: next.demo,
            configured: next.configured,
            tunnel: next.tunnel,
            streamServer: next.streamServer,
            device: next.device,
            warnings: next.warnings,
          };
        }
      }
      updateStatusPill(document, ctx);
      current?.onStatus?.(next, ctx.online);
    },
    async refreshBootstrap() {
      if (!paired) return null;
      const gen = pollGen;
      try {
        const fresh = await client.bootstrap();
        if (gen !== pollGen || !paired) return null;
        ctx.applyBootstrap(fresh);
        return fresh;
      } catch (err) {
        if (gen === pollGen && err instanceof ApiError && err.status === 401) {
          ctx.unpair('This TV is no longer paired with the gateway. Enter the pairing code again.');
        }
        return null;
      }
    },
  };

  remote.onBack = handleBack;

  // -------------------------------------------------------------------------
  // Boot
  // -------------------------------------------------------------------------
  mounted = true;

  const storedUrl = normalizeGatewayUrl(storageGet(STORAGE.url) || '');
  const storedToken = storageGet(STORAGE.token) || '';
  if (storedUrl && storedToken) {
    client.configure(storedUrl, storedToken);
    paired = true;
  }

  if (pendingRoute) {
    const first = pendingRoute;
    pendingRoute = null;
    navigate(first);
  } else if (paired) {
    navigate({ name: 'boot' });
    schedulePoll(2500);
  } else {
    navigate({ name: 'setup' });
  }

  // Once-per-second clock refresh for every header/OSD.
  window.setInterval(() => updateClocks(document), 1000);

  window.addEventListener('online', () => {
    if (paired) pollNow();
  });
  window.addEventListener('offline', () => {
    if (paired) ctx.applyStatus(ctx.status, false);
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    updateClocks(document);
    if (paired) pollNow();
  });
}
