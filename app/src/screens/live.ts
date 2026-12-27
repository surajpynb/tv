import { attachHls, type HlsHandle } from '../hls';
import { KEY } from '../remote';
import {
  GRID_LAYOUTS,
  type AppContext,
  type Camera,
  type GridLayout,
  type Screen,
} from '../types';
import {
  bindHeader,
  esc,
  headerHtml,
  icon,
  spinnerHtml,
} from '../ui';

const RETRY_DELAYS = [2500, 4000, 6500, 10000];
const LAYOUT_KEYS: GridLayout[] = ['2x2', '3x3', '4x4'];

interface Tile {
  channel: number;
  cam: Camera;
  el: HTMLElement;
  video: HTMLVideoElement;
  overlay: HTMLElement;
  stateLabel: HTMLElement;
  handle: HlsHandle | null;
  retryTimer: number | null;
  retryCount: number;
  status: 'loading' | 'playing' | 'error';
  destroyed: boolean;
}

export function mountLive(root: HTMLElement, ctx: AppContext): Screen {
  const cameras = ctx.boot?.cameras || [];
  const boot = ctx.boot;

  root.innerHTML = `
    <div class="page live-page">
      ${headerHtml('live', boot)}
      <div class="live-toolbar">
        <div class="live-heading">
          <div class="heading-title">Live view</div>
          <div class="heading-sub" data-live-sub></div>
        </div>
        <div class="live-controls">
          <div class="pager-slot" data-pager-slot></div>
          <div class="segmented" role="group" aria-label="Grid layout">
            ${LAYOUT_KEYS.map(
              (key) =>
                `<button type="button" class="seg-btn" data-focusable data-layout="${key}" aria-pressed="false">${GRID_LAYOUTS[key].short}</button>`,
            ).join('')}
          </div>
        </div>
      </div>
      <div class="grid-stage" data-grid-stage>
        <div class="grid" data-grid></div>
        <div class="grid-empty" data-grid-empty hidden></div>
      </div>
      <div class="hints-bar">
        <span class="hint"><kbd>OK</kbd> Open camera</span>
        <span class="hint"><kbd>◀ ▶ ▲ ▼</kbd> Move</span>
        <span class="hint"><kbd>CH ▲ ▼</kbd> Change page</span>
        <span class="hint hint-right">Back</span>
      </div>
    </div>`;

  const pageEl = root.querySelector<HTMLElement>('.live-page')!;
  const stageEl = root.querySelector<HTMLElement>('[data-grid-stage]')!;
  const gridEl = root.querySelector<HTMLElement>('[data-grid]')!;
  const emptyEl = root.querySelector<HTMLElement>('[data-grid-empty]')!;
  const subEl = root.querySelector<HTMLElement>('[data-live-sub]')!;
  const pagerSlot = root.querySelector<HTMLElement>('[data-pager-slot]')!;
  const state = {
    layout: ctx.settings.layout,
    page: 0,
    tiles: [] as Tile[],
    destroyed: false,
    wasOffline: !ctx.online,
  };

  bindHeader(root, ctx, 'live');

  function layoutMeta(): { cols: number; perPage: number } {
    const meta = GRID_LAYOUTS[state.layout];
    return { cols: meta.cols, perPage: meta.perPage };
  }

  function totalPages(): number {
    return Math.max(1, Math.ceil(cameras.length / layoutMeta().perPage));
  }

  function updateSub(): void {
    const { perPage } = layoutMeta();
    const bits = [`${cameras.length} camera${cameras.length === 1 ? '' : 's'}`];
    if (cameras.length > perPage) bits.push(`${perPage} per page`);
    if (boot?.demo) bits.push('Demo feeds');
    if (!ctx.online) bits.push('Gateway offline — retrying');
    subEl.textContent = bits.join(' · ');
  }

  function updateLayoutButtons(): void {
    root.querySelectorAll<HTMLButtonElement>('[data-layout]').forEach((btn) => {
      const active = btn.dataset.layout === state.layout;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  }

  function renderPager(): void {
    const pages = totalPages();
    if (pages <= 1) {
      pagerSlot.innerHTML = '';
      return;
    }
    const prevDisabled = state.page <= 0;
    const nextDisabled = state.page >= pages - 1;
    pagerSlot.innerHTML = `
      <div class="pager">
        <button type="button" class="pager-btn" data-focusable data-page="-1" ${prevDisabled ? 'disabled' : ''} aria-label="Previous page">${icon('chevronLeft')}</button>
        <span class="pager-label">Page ${state.page + 1} / ${pages}</span>
        <button type="button" class="pager-btn" data-focusable data-page="1" ${nextDisabled ? 'disabled' : ''} aria-label="Next page">${icon('chevronRight')}</button>
      </div>`;
    pagerSlot.querySelectorAll<HTMLButtonElement>('[data-page]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const dir = Number(btn.dataset.page);
        goToPage(state.page + dir);
      });
    });
  }

  function fitGrid(): void {
    if (state.destroyed) return;
    const { cols } = layoutMeta();
    const width = stageEl.clientWidth - 8;
    const height = stageEl.clientHeight - 8;
    if (width < 20 || height < 20) return;
    const gap = cols >= 4 ? 10 : 12;
    let tileW = (width - gap * (cols - 1)) / cols;
    let tileH = (tileW * 9) / 16;
    if (tileH * cols + gap * (cols - 1) > height) {
      tileH = (height - gap * (cols - 1)) / cols;
      tileW = (tileH * 16) / 9;
    }
    tileW = Math.max(80, Math.floor(tileW));
    tileH = Math.max(45, Math.floor(tileH));
    gridEl.style.gridTemplateColumns = `repeat(${cols}, ${tileW}px)`;
    gridEl.style.gridAutoRows = `${tileH}px`;
    gridEl.style.gap = `${gap}px`;
  }

  function setTileStatus(tile: Tile, status: Tile['status'], detail?: string): void {
    tile.status = status;
    tile.el.classList.toggle('is-loading', status === 'loading');
    tile.el.classList.toggle('is-playing', status === 'playing');
    tile.el.classList.toggle('is-error', status === 'error');
    if (status === 'playing') {
      tile.stateLabel.textContent = 'LIVE';
      tile.el.classList.remove('tile-offline');
      tile.overlay.innerHTML = '';
    } else if (status === 'loading') {
      tile.stateLabel.textContent = 'CONNECTING';
      tile.overlay.innerHTML = `<div class="tile-overlay-inner">${spinnerHtml('Connecting…')}</div>`;
    } else {
      tile.stateLabel.textContent = ctx.online ? 'RETRYING' : 'OFFLINE';
      tile.el.classList.toggle('tile-offline', !ctx.online);
      tile.overlay.innerHTML = `<div class="tile-overlay-inner">
        <div class="tile-nosignal">${icon('alert')}<span>No signal</span></div>
        <div class="tile-overlay-sub">${esc(ctx.online ? 'Reconnecting automatically…' : 'Waiting for the gateway…')}</div>
        ${detail ? `<div class="tile-overlay-tech">${esc(detail)}</div>` : ''}
      </div>`;
    }
  }

  function clearTileRetry(tile: Tile): void {
    if (tile.retryTimer !== null) {
      clearTimeout(tile.retryTimer);
      tile.retryTimer = null;
    }
  }

  function destroyTileHandle(tile: Tile): void {
    const handle = tile.handle;
    tile.handle = null;
    if (handle) {
      try {
        handle.destroy();
      } catch {
        // ignore teardown errors
      }
    }
  }

  function disposeTile(tile: Tile): void {
    tile.destroyed = true;
    clearTileRetry(tile);
    destroyTileHandle(tile);
  }

  function scheduleTileRetry(tile: Tile): void {
    if (tile.destroyed || state.destroyed || tile.retryTimer !== null) return;
    const delay = RETRY_DELAYS[Math.min(tile.retryCount, RETRY_DELAYS.length - 1)];
    tile.retryCount += 1;
    tile.retryTimer = window.setTimeout(() => {
      tile.retryTimer = null;
      if (!tile.destroyed && !state.destroyed) startTile(tile);
    }, delay);
  }

  function startTile(tile: Tile): void {
    if (tile.destroyed || state.destroyed) return;
    clearTileRetry(tile);
    destroyTileHandle(tile);
    setTileStatus(tile, 'loading');
    tile.handle = attachHls({
      video: tile.video,
      url: ctx.client.url(tile.cam.liveSub),
      token: ctx.client.token,
      live: true,
      muted: true,
      onPlaying: () => {
        if (tile.destroyed) return;
        tile.retryCount = 0;
        setTileStatus(tile, 'playing');
      },
      onFatal: (_kind, message) => {
        if (tile.destroyed) return;
        destroyTileHandle(tile);
        setTileStatus(tile, 'error', message);
        scheduleTileRetry(tile);
      },
    });
  }

  function createTile(cam: Camera, index: number): Tile {
    const el = document.createElement('div');
    el.className = 'tile is-loading';
    el.tabIndex = 0;
    el.setAttribute('role', 'button');
    el.setAttribute('data-focusable', '');
    el.setAttribute('data-tile-channel', String(cam.channel));
    el.setAttribute('aria-label', `${cam.name}, camera ${cam.channel}, live`);
    if (index === 0) el.setAttribute('data-autofocus', '');
    const poster = cam.poster
      ? `<div class="tile-poster" style="background-image:url('${esc(ctx.client.mediaUrl(cam.poster))}')"></div>`
      : `<div class="tile-poster tile-poster-empty"></div>`;
    el.innerHTML = `
      ${poster}
      <video class="tile-video" muted playsinline autoplay></video>
      <div class="tile-shade"></div>
      <div class="tile-top">
        <div class="tile-id">
          <span class="ch-badge">${String(cam.channel).padStart(2, '0')}</span>
          <span class="tile-name">${esc(cam.name)}</span>
        </div>
        <div class="tile-live"><span class="live-dot"></span><span class="tile-state">CONNECTING</span></div>
      </div>
      <div class="tile-bottom">
        ${cam.floor ? `<span class="tile-floor">${esc(cam.floor)}</span>` : '<span></span>'}
        <span class="tile-source">${cam.accent ? 'Demo feed' : ''}</span>
      </div>
      <div class="tile-overlay"></div>`;

    const tile: Tile = {
      channel: cam.channel,
      cam,
      el,
      video: el.querySelector<HTMLVideoElement>('video')!,
      overlay: el.querySelector<HTMLElement>('.tile-overlay')!,
      stateLabel: el.querySelector<HTMLElement>('.tile-state')!,
      handle: null,
      retryTimer: null,
      retryCount: 0,
      status: 'loading',
      destroyed: false,
    };
    el.addEventListener('click', () => {
      ctx.navigate({ name: 'fullscreen', channel: cam.channel });
    });
    return tile;
  }

  function disposeTiles(): void {
    for (const tile of state.tiles) disposeTile(tile);
    state.tiles = [];
  }

  function renderGrid(focusChannel?: number): void {
    disposeTiles();
    gridEl.innerHTML = '';
    const { perPage } = layoutMeta();
    const pages = totalPages();
    state.page = Math.max(0, Math.min(pages - 1, state.page));
    if (!cameras.length) {
      gridEl.classList.add('hidden');
      emptyEl.hidden = false;
      emptyEl.innerHTML = `<div class="empty-state"><div class="empty-icon">${icon('camera')}</div><h3>No cameras found</h3><p>Check the CHANNELS setting on the gateway.</p></div>`;
      return;
    }
    gridEl.classList.remove('hidden');
    emptyEl.hidden = true;
    const start = state.page * perPage;
    const visible = cameras.slice(start, start + perPage);
    fitGrid();
    visible.forEach((cam, index) => {
      const tile = createTile(cam, index);
      state.tiles.push(tile);
      gridEl.appendChild(tile.el);
    });
    updateLayoutButtons();
    renderPager();
    updateSub();
    for (const tile of state.tiles) startTile(tile);
    if (focusChannel) {
      const target = state.tiles.find((t) => t.channel === focusChannel);
      if (target) {
        ctx.remote.focus(target.el);
        return;
      }
    }
    ctx.remote.focusInitial(gridEl);
  }

  function goToPage(page: number, focusChannel?: number): void {
    const pages = totalPages();
    if (pages <= 1) return;
    const next = Math.max(0, Math.min(pages - 1, page));
    if (next === state.page) {
      // still re-focus grid in case pager button was focused
      ctx.remote.focusInitial(gridEl);
      return;
    }
    state.page = next;
    renderGrid(focusChannel);
  }

  function changeLayout(layout: GridLayout): void {
    if (layout === state.layout) return;
    const { perPage: oldPerPage } = layoutMeta();
    const focusChannel =
      (document.activeElement as HTMLElement | null)?.dataset?.tileChannel !== undefined
        ? Number((document.activeElement as HTMLElement).dataset.tileChannel)
        : cameras[state.page * oldPerPage]?.channel;
    ctx.saveSettings({ layout });
    state.layout = layout;
    const { perPage } = layoutMeta();
    const firstIndex = state.page * oldPerPage;
    state.page = Math.floor(firstIndex / perPage);
    state.tiles.forEach((tile) => clearTileRetry(tile));
    renderGrid(focusChannel);
  }

  root.querySelectorAll<HTMLButtonElement>('[data-layout]').forEach((btn) => {
    btn.addEventListener('click', () => {
      changeLayout(btn.dataset.layout as GridLayout);
    });
  });

  const removePagerKeys = ctx.remote.addKeyHandler((key) => {
    if (key === KEY.CHANNEL_UP) {
      goToPage(state.page + 1);
      return true;
    }
    if (key === KEY.CHANNEL_DOWN) {
      goToPage(state.page - 1);
      return true;
    }
    return false;
  });

  const onResize = () => {
    fitGrid();
  };
  window.addEventListener('resize', onResize);

  renderGrid();
  pageEl.classList.add('page-ready');

  return {
    destroy() {
      state.destroyed = true;
      removePagerKeys();
      window.removeEventListener('resize', onResize);
      disposeTiles();
    },
    onBack() {
      return true;
    },
    onStatus(_status, online) {
      if (state.destroyed) return;
      const wasOffline = state.wasOffline;
      state.wasOffline = !online;
      updateSub();
      for (const tile of state.tiles) {
        if (online && wasOffline && tile.status === 'error') {
          tile.retryCount = 0;
          startTile(tile);
        } else if (tile.status === 'error') {
          setTileStatus(tile, 'error');
        }
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Full-screen live view
// ---------------------------------------------------------------------------

interface FullscreenState {
  channel: number;
  controlsVisible: boolean;
  handle: HlsHandle | null;
  retryTimer: number | null;
  retryCount: number;
  hideTimer: number | null;
  osdTimer: number | null;
  status: 'loading' | 'playing' | 'error';
  wasOffline: boolean;
  destroyed: boolean;
}

export function mountFullscreen(root: HTMLElement, ctx: AppContext, initialChannel: number): Screen {
  const cameras = ctx.boot?.cameras || [];
  const findCam = (ch: number): Camera =>
    cameras.find((c) => c.channel === ch) || {
      channel: ch,
      name: `Camera ${ch}`,
      floor: '',
      liveSub: '',
      liveMain: '',
      poster: null,
    };
  const current = findCam(initialChannel);

  root.innerHTML = `
    <div class="fs-screen" data-fs>
      <video class="fs-video" muted playsinline autoplay data-fs-video></video>
      <div class="fs-overlay" data-fs-overlay></div>

      <div class="fs-top" data-fs-controls aria-hidden="true">
        <div class="fs-info">
          <span class="fs-ch">CAM ${String(current.channel).padStart(2, '0')}</span>
          <div>
            <div class="fs-name" data-fs-name>${esc(current.name)}</div>
            <div class="fs-meta" data-fs-meta></div>
          </div>
        </div>
        <div class="fs-top-right">
          <span class="fs-live-badge" data-fs-badge><span class="live-dot"></span><span data-fs-state>CONNECTING</span></span>
          <div class="fs-clock" data-clock></div>
        </div>
      </div>

      <div class="fs-bottom" data-fs-controls aria-hidden="true">
        <div class="fs-controls">
          <button type="button" class="fs-btn" data-focusable data-fs-action="grid">${icon('arrowLeft')}<span>Grid</span></button>
          <button type="button" class="fs-btn" data-focusable data-fs-action="prev">${icon('chevronLeft')}<span>Prev camera</span></button>
          <button type="button" class="fs-btn primary" data-focusable data-fs-action="playback">${icon('film')}<span>Recordings</span></button>
          <button type="button" class="fs-btn" data-focusable data-fs-action="next"><span>Next camera</span>${icon('chevronRight')}</button>
        </div>
        <div class="fs-hints">
          <span><kbd>CH ▲▼</kbd> Switch camera</span>
          <span><kbd>OK</kbd> Show controls</span>
          <span><kbd>Back</kbd> Grid</span>
        </div>
      </div>

      <div class="fs-osd" data-fs-osd>
        <div class="fs-osd-main" data-fs-osd-main></div>
        <div class="fs-osd-hint">◀ ▶ Switch camera &nbsp;·&nbsp; OK Controls &nbsp;·&nbsp; Back Grid</div>
      </div>
    </div>`;

  const screenEl = root.querySelector<HTMLElement>('[data-fs]')!;
  const video = root.querySelector<HTMLVideoElement>('[data-fs-video]')!;
  const overlay = root.querySelector<HTMLElement>('[data-fs-overlay]')!;
  const nameEl = root.querySelector<HTMLElement>('[data-fs-name]')!;
  const metaEl = root.querySelector<HTMLElement>('[data-fs-meta]')!;
  const chEl = root.querySelector<HTMLElement>('.fs-ch')!;
  const badgeEl = root.querySelector<HTMLElement>('[data-fs-badge]')!;
  const stateLabel = root.querySelector<HTMLElement>('[data-fs-state]')!;
  const osdEl = root.querySelector<HTMLElement>('[data-fs-osd]')!;
  const osdMain = root.querySelector<HTMLElement>('[data-fs-osd-main]')!;
  const controlsEls = Array.from(root.querySelectorAll<HTMLElement>('[data-fs-controls]'));

  const st: FullscreenState = {
    channel: initialChannel,
    controlsVisible: false,
    handle: null,
    retryTimer: null,
    retryCount: 0,
    hideTimer: null,
    osdTimer: null,
    status: 'loading',
    wasOffline: !ctx.online,
    destroyed: false,
  };

  function camIndex(channel: number): number {
    const idx = cameras.findIndex((c) => c.channel === channel);
    return idx >= 0 ? idx : 0;
  }

  function stepChannel(delta: number): void {
    if (cameras.length <= 1) return;
    const idx = camIndex(st.channel);
    const next = cameras[(idx + delta + cameras.length) % cameras.length];
    if (next.channel !== st.channel) switchChannel(next.channel);
  }

  function updateHeader(): void {
    const cam = findCam(st.channel);
    chEl.textContent = `CAM ${String(cam.channel).padStart(2, '0')}`;
    nameEl.textContent = cam.name;
    const bits = [];
    if (cam.floor) bits.push(cam.floor);
    bits.push(cam.accent ? 'Demo feed' : 'Main stream · HD');
    metaEl.textContent = bits.join(' · ');
  }

  function setBadge(status: FullscreenState['status']): void {
    badgeEl.classList.toggle('is-live', status === 'playing');
    badgeEl.classList.toggle('is-warn', status !== 'playing');
    stateLabel.textContent = status === 'playing' ? 'LIVE' : status === 'error' ? 'NO SIGNAL' : 'CONNECTING';
  }

  function showOverlay(status: 'loading' | 'error', detail?: string): void {
    overlay.hidden = false;
    if (status === 'loading') {
      overlay.innerHTML = `<div class="fs-overlay-card">${spinnerHtml('Connecting to camera…')}</div>`;
    } else {
      overlay.innerHTML = `<div class="fs-overlay-card error">
        <div class="fs-overlay-icon">${icon('alert')}</div>
        <div class="fs-overlay-title">Camera stream interrupted</div>
        ${detail ? `<div class="fs-overlay-detail">${esc(detail)}</div>` : ''}
        <div class="fs-overlay-sub">${spinnerHtml(ctx.online ? 'Reconnecting automatically…' : 'Waiting for the gateway…')}</div>
      </div>`;
    }
  }

  function hideOverlay(): void {
    overlay.hidden = true;
    overlay.innerHTML = '';
  }

  function clearRetry(): void {
    if (st.retryTimer !== null) {
      clearTimeout(st.retryTimer);
      st.retryTimer = null;
    }
  }

  function destroyHandle(): void {
    const handle = st.handle;
    st.handle = null;
    if (handle) {
      try {
        handle.destroy();
      } catch {
        // ignore
      }
    }
  }

  function scheduleRetry(): void {
    if (st.destroyed || st.retryTimer !== null) return;
    const delay = RETRY_DELAYS[Math.min(st.retryCount, RETRY_DELAYS.length - 1)];
    st.retryCount += 1;
    st.retryTimer = window.setTimeout(() => {
      st.retryTimer = null;
      if (!st.destroyed) loadStream();
    }, delay);
  }

  function loadStream(): void {
    if (st.destroyed) return;
    clearRetry();
    destroyHandle();
    st.status = 'loading';
    setBadge('loading');
    showOverlay('loading');
    const cam = findCam(st.channel);
    if (!cam.liveMain) {
      st.status = 'error';
      setBadge('error');
      showOverlay('error', 'This camera has no stream address');
      scheduleRetry();
      return;
    }
    st.handle = attachHls({
      video,
      url: ctx.client.url(cam.liveMain),
      token: ctx.client.token,
      live: true,
      muted: true,
      onPlaying: () => {
        if (st.destroyed) return;
        st.retryCount = 0;
        st.status = 'playing';
        setBadge('playing');
        hideOverlay();
      },
      onFatal: (_kind, message) => {
        if (st.destroyed) return;
        destroyHandle();
        st.status = 'error';
        setBadge('error');
        showOverlay('error', message);
        scheduleRetry();
      },
    });
  }

  function hideOsd(): void {
    osdEl.classList.remove('visible');
    if (st.osdTimer !== null) {
      clearTimeout(st.osdTimer);
      st.osdTimer = null;
    }
  }

  function showOsd(): void {
    if (st.controlsVisible) return;
    const cam = findCam(st.channel);
    const parts = [`<span class="osd-num">CAM ${String(cam.channel).padStart(2, '0')}</span>`, `<span>${esc(cam.name)}</span>`];
    if (cam.floor) parts.push(`<span class="osd-floor">${esc(cam.floor)}</span>`);
    osdMain.innerHTML = parts.join('<span class="osd-sep">·</span>');
    osdEl.classList.add('visible');
    if (st.osdTimer !== null) clearTimeout(st.osdTimer);
    st.osdTimer = window.setTimeout(() => {
      osdEl.classList.remove('visible');
      st.osdTimer = null;
    }, 3200);
  }

  function switchChannel(channel: number): void {
    st.channel = channel;
    st.retryCount = 0;
    updateHeader();
    loadStream();
    showOsd();
  }

  function clearHideTimer(): void {
    if (st.hideTimer !== null) {
      clearTimeout(st.hideTimer);
      st.hideTimer = null;
    }
  }

  function scheduleHideControls(): void {
    clearHideTimer();
    if (!st.controlsVisible) return;
    st.hideTimer = window.setTimeout(() => {
      st.hideTimer = null;
      if (st.controlsVisible) setControls(false);
    }, 7000);
  }

  function setControls(visible: boolean): void {
    st.controlsVisible = visible;
    screenEl.classList.toggle('controls-visible', visible);
    controlsEls.forEach((el) => el.setAttribute('aria-hidden', visible ? 'false' : 'true'));
    clearHideTimer();
    if (visible) {
      hideOsd();
      const active = document.activeElement as HTMLElement | null;
      if (!active || !screenEl.contains(active) || !active.matches('[data-fs-controls] [data-focusable]')) {
        const first = root.querySelector<HTMLElement>('[data-fs-action="grid"]');
        if (first) ctx.remote.focus(first);
      }
      scheduleHideControls();
    } else {
      const active = document.activeElement as HTMLElement | null;
      if (active && active.closest('[data-fs-controls]')) active.blur();
    }
  }

  function noteActivity(): void {
    if (st.controlsVisible) scheduleHideControls();
  }

  screenEl.addEventListener('click', (event) => {
    const target = (event.target as HTMLElement).closest<HTMLElement>('[data-fs-action]');
    if (!target) {
      // Clicking the video toggles the controls (Magic Remote pointer).
      if ((event.target as HTMLElement).closest('[data-fs-controls]')) return;
      setControls(!st.controlsVisible);
      return;
    }
    noteActivity();
    const action = target.dataset.fsAction;
    if (action === 'grid') ctx.navigate({ name: 'live' });
    else if (action === 'prev') stepChannel(-1);
    else if (action === 'next') stepChannel(1);
    else if (action === 'playback') ctx.navigate({ name: 'playback', channel: st.channel });
  });
  screenEl.addEventListener('mousemove', () => {
    noteActivity();
  });

  const removeKeyHandler = ctx.remote.addKeyHandler((key) => {
    if (key === KEY.CHANNEL_UP) {
      stepChannel(1);
      return true;
    }
    if (key === KEY.CHANNEL_DOWN) {
      stepChannel(-1);
      return true;
    }
    if (!st.controlsVisible) {
      if (key === KEY.LEFT) {
        stepChannel(-1);
        return true;
      }
      if (key === KEY.RIGHT) {
        stepChannel(1);
        return true;
      }
      if (key === KEY.UP || key === KEY.DOWN || key === KEY.ENTER) {
        setControls(true);
        return true;
      }
      if (key === KEY.MEDIA_REWIND || key === KEY.MEDIA_FAST_FORWARD) return true;
      return false;
    }
    // Controls are visible: CH keys were handled above; let arrows/Enter use spatial navigation.
    if (key === KEY.LEFT || key === KEY.RIGHT || key === KEY.UP || key === KEY.DOWN || key === KEY.ENTER) {
      noteActivity();
      return false;
    }
    return false;
  });

  updateHeader();
  setBadge('loading');
  showOverlay('loading');
  loadStream();
  showOsd();
  // Make sure the controls are hidden initially (they start aria-hidden in the template).
  setControls(false);

  return {
    destroy() {
      st.destroyed = true;
      removeKeyHandler();
      clearRetry();
      clearHideTimer();
      if (st.osdTimer !== null) {
        clearTimeout(st.osdTimer);
        st.osdTimer = null;
      }
      destroyHandle();
    },
    onBack() {
      ctx.navigate({ name: 'live' });
      return true;
    },
    onStatus(_status, online) {
      const wasOffline = st.wasOffline;
      st.wasOffline = !online;
      if (st.status === 'error') {
        if (!online) showOverlay('error');
        if (online && wasOffline) {
          st.retryCount = 0;
          clearRetry();
          loadStream();
        }
      }
    },
  };
}
