import { ApiError } from '../api';
import type { AppContext, Screen } from '../types';
import { esc, icon, updateStatusPill } from '../ui';

/**
 * Shown on launch when this TV is already paired. Keeps retrying until the gateway
 * comes up (the Mac may boot slower than the TV), then jumps straight into Live view.
 */
export function mountBoot(root: HTMLElement, ctx: AppContext): Screen {
  root.innerHTML = `
    <div class="boot-screen">
      <div class="boot-glow"></div>
      <div class="boot-card">
        <div class="boot-brand">
          <div class="brand-mark xl">${icon('logo')}</div>
          <div>
            <div class="boot-name">InstaOn <span>TV</span></div>
            <div class="boot-sub">${esc(ctx.boot?.gateway.name || 'InstaOn TV Gateway')}</div>
          </div>
        </div>
        <div class="boot-status">
          <span class="spinner big" aria-hidden="true"></span>
          <div class="boot-status-text">
            <div class="boot-title" data-boot-title>Connecting to gateway…</div>
            <div class="boot-detail" data-boot-detail>${esc(ctx.gatewayUrl() || 'Gateway address not set')}</div>
            <div class="boot-last" data-boot-last></div>
          </div>
        </div>
        <div class="boot-actions">
          <button type="button" class="btn" data-focusable data-boot-action="retry" data-autofocus>${icon('refresh')}<span>Try now</span></button>
          <button type="button" class="btn ghost" data-focusable data-boot-action="setup">${icon('sliders')}<span>Change gateway</span></button>
        </div>
        <div class="boot-foot">This TV reconnects automatically as soon as the gateway is reachable on your Wi-Fi.</div>
      </div>
      <div class="boot-clock" data-clock></div>
    </div>`;

  const titleEl = root.querySelector<HTMLElement>('[data-boot-title]')!;
  const detailEl = root.querySelector<HTMLElement>('[data-boot-detail]')!;
  const lastEl = root.querySelector<HTMLElement>('[data-boot-last]')!;
  const retryBtn = root.querySelector<HTMLButtonElement>('[data-boot-action="retry"]')!;
  const setupBtn = root.querySelector<HTMLButtonElement>('[data-boot-action="setup"]')!;

  let alive = true;
  let running = false;
  let timer: number | null = null;

  function setBusy(): void {
    titleEl.textContent = 'Connecting to gateway…';
    detailEl.textContent = ctx.gatewayUrl() || 'Gateway address not set';
    lastEl.textContent = '';
    retryBtn.disabled = true;
  }

  function setWaiting(message: string): void {
    titleEl.textContent = 'Waiting for gateway…';
    detailEl.textContent = ctx.gatewayUrl();
    lastEl.textContent = message;
    retryBtn.disabled = false;
  }

  async function attempt(): Promise<void> {
    if (!alive || running) return;
    running = true;
    setBusy();
    try {
      const boot = await ctx.client.bootstrap();
      if (!alive) return;
      ctx.applyBootstrap(boot);
      ctx.navigate({ name: 'live' });
    } catch (err) {
      if (!alive) return;
      running = false;
      if (err instanceof ApiError && err.status === 401) {
        ctx.unpair('This TV is no longer paired with the gateway. Enter the pairing code again.');
        return;
      }
      const message =
        err instanceof ApiError
          ? err.message
          : 'The gateway could not be reached.';
      setWaiting(message);
      timer = window.setTimeout(() => {
        timer = null;
        void attempt();
      }, 2500);
    }
  }

  retryBtn.addEventListener('click', () => {
    if (running) return;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    void attempt();
  });
  setupBtn.addEventListener('click', () => {
    ctx.navigate({ name: 'setup' });
  });

  ctx.remote.focusInitial(root);
  updateStatusPill(root, ctx);
  void attempt();

  return {
    destroy() {
      alive = false;
      if (timer !== null) clearTimeout(timer);
    },
    onBack() {
      return true;
    },
  };
}
