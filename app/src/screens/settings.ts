import { ApiError } from '../api';
import { pad2 } from '../format';
import {
  GRID_LAYOUTS,
  type AppContext,
  type Camera,
  type GridLayout,
  type Screen,
} from '../types';
import { bindHeader, esc, headerHtml, icon } from '../ui';

const PREF_KEYS: GridLayout[] = ['2x2', '3x3', '4x4'];

function statusLabel(status?: string): string {
  switch (status) {
    case 'online':
    case 'ready':
    case 'connected':
      return 'Online';
    case 'starting':
    case 'connecting':
      return 'Connecting…';
    case 'reconnecting':
      return 'Reconnecting…';
    case 'error':
      return 'Error';
    case 'offline':
      return 'Offline';
    case 'preparing':
      return 'Preparing…';
    default:
      return status ? status.charAt(0).toUpperCase() + status.slice(1) : '—';
  }
}

function statusClass(status?: string): string {
  if (status === 'online' || status === 'ready' || status === 'connected') return 'ok';
  if (status === 'error' || status === 'offline') return 'bad';
  if (status === 'starting' || status === 'connecting' || status === 'reconnecting' || status === 'preparing') return 'warn';
  return '';
}

function cameraBadge(cam: Camera, demo: boolean): string {
  if (cam.hasOverride) return 'Custom';
  if (cam.source === 'demo' || (demo && !cam.source)) return 'Demo';
  return 'Recorder';
}

export function mountSettings(root: HTMLElement, ctx: AppContext): Screen {
  const boot = ctx.boot;
  const playback = boot?.playback;
  const demo = Boolean(boot?.demo);
  const tunnelMode = boot?.tunnel.mode || (demo ? 'demo' : 'cloud');

  root.innerHTML = `
    <div class="page settings-page">
      ${headerHtml('settings', boot)}
      <div class="settings-body" data-settings-body>
        <div class="page-intro">
          <div>
            <div class="heading-title">Settings</div>
            <div class="heading-sub">Gateway connection, recorder status and TV preferences</div>
          </div>
          <div class="intro-chip">${icon('tv')}<span>Paired with ${esc(boot?.gateway.name || 'InstaOn TV Gateway')}</span></div>
        </div>

        <div class="warnings" data-warnings hidden></div>

        <div class="settings-grid">
          <div class="settings-col">
            <section class="card">
              <div class="card-head">
                <div class="card-icon">${icon('globe')}</div>
                <div>
                  <div class="card-title">Gateway &amp; recorder</div>
                  <div class="card-sub">Live status updates automatically every few seconds</div>
                </div>
              </div>
              <dl class="kv" data-status-values></dl>
              <div class="card-actions">
                <button type="button" class="btn small" data-focusable data-action="refresh-meta" ${demo ? 'hidden' : ''}>${icon('refresh')}<span>Refresh recorder info</span></button>
                <button type="button" class="btn small" data-focusable data-action="restart-tunnel" ${demo || tunnelMode === 'lan' ? 'hidden' : ''}>${icon('rotateCw')}<span>Restart P2P tunnel</span></button>
                <button type="button" class="btn small danger" data-focusable data-action="unpair">${icon('logout')}<span>Unpair this TV</span></button>
              </div>
            </section>

            <section class="card">
              <div class="card-head">
                <div class="card-icon">${icon('film')}</div>
                <div>
                  <div class="card-title">Recorded playback</div>
                  <div class="card-sub">How the gateway fetches recordings from the recorder</div>
                </div>
              </div>
              <dl class="kv" data-playback-values></dl>
            </section>
          </div>

          <div class="settings-col">
            <section class="card">
              <div class="card-head">
                <div class="card-icon">${icon('grid')}</div>
                <div>
                  <div class="card-title">Live grid layout</div>
                  <div class="card-sub">How many cameras are shown at once on the Live screen</div>
                </div>
              </div>
              <div class="pref-row">
                <div class="segmented" role="group" aria-label="Default live grid layout">
                  ${PREF_KEYS.map(
                    (key) =>
                      `<button type="button" class="seg-btn" data-focusable data-pref-layout="${key}">${GRID_LAYOUTS[key].short}</button>`,
                  ).join('')}
                </div>
                <div class="pref-note" data-pref-note></div>
              </div>
              <div class="pref-hint">${demo ? 'All 16 cameras are ready to view now.' : 'Switching layout on the Live screen also updates this preference.'}</div>
            </section>

            <section class="card">
              <div class="card-head">
                <div class="card-icon">${icon('camera')}</div>
                <div>
                  <div class="card-title">Camera names &amp; floors</div>
                  <div class="card-sub">Select a camera to edit the name and floor shown on this TV</div>
                </div>
              </div>
              <div class="cam-overview" data-cam-overview></div>
              <div class="pref-hint">Changes are saved on the gateway. Clear both fields to fall back to the recorder's own channel title.</div>
            </section>
          </div>
        </div>
      </div>
      <div class="hints-bar">
        <span class="hint"><kbd>OK</kbd> Select</span>
        <span class="hint"><kbd>◀ ▶ ▲ ▼</kbd> Move</span>
        <span class="hint"><kbd>Back</kbd> Live view</span>
      </div>
      <div class="modal" data-modal hidden></div>
    </div>`;

  bindHeader(root, ctx, 'settings');

  const statusValuesEl = root.querySelector<HTMLElement>('[data-status-values]')!;
  const playbackValuesEl = root.querySelector<HTMLElement>('[data-playback-values]')!;
  const warningsEl = root.querySelector<HTMLElement>('[data-warnings]')!;
  const camOverviewEl = root.querySelector<HTMLElement>('[data-cam-overview]')!;
  const prefNoteEl = root.querySelector<HTMLElement>('[data-pref-note]')!;
  const modalEl = root.querySelector<HTMLElement>('[data-modal]')!;
  const refreshBtn = root.querySelector<HTMLButtonElement>('[data-action="refresh-meta"]')!;
  const restartBtn = root.querySelector<HTMLButtonElement>('[data-action="restart-tunnel"]')!;
  const unpairBtn = root.querySelector<HTMLButtonElement>('[data-action="unpair"]')!;

  let alive = true;
  let modalOpen = false;
  let modalBusy = false;
  let modalKind: 'rename' | 'unpair' | null = null;
  let modalChannel = 0;
  let opener: HTMLElement | null = null;

  // -------------------------------------------------------------------------
  // Dynamic status areas
  // -------------------------------------------------------------------------
  function statusValuesHtml(): string {
    const b = ctx.boot;
    const st = ctx.status;
    const tunnel = st?.tunnel || b?.tunnel;
    const server = st?.streamServer || b?.streamServer;
    const device = st?.device || b?.device;
    const gw = b?.gateway;
    const rows: [string, string][] = [];
    const isDemo = Boolean(b?.demo);
    const configured = b?.configured ?? true;

    let modeText: string;
    if (isDemo) modeText = 'Demo — synthetic camera feeds';
    else if (!configured) modeText = 'Not configured yet';
    else if (tunnel?.mode === 'lan') modeText = 'Live — direct LAN connection';
    else modeText = 'Live — InstaOn P2P tunnel';

    rows.push([
      'Gateway',
      `${esc(gw?.name || 'InstaOn TV Gateway')} <span class="kv-dim">v${esc(b?.version || '—')}</span>`,
    ]);
    rows.push(['Address', `<span class="mono">${esc(ctx.gatewayUrl() || '—')}</span>`]);
    rows.push(['Mode', esc(modeText)]);

    if (isDemo) {
      rows.push(['Demo streams', `<span class="val ok">Online</span> <span class="kv-dim">${(b?.cameras.length || 0)} synthetic cameras</span>`]);
    } else {
      rows.push(['InstaOn ID', `<span class="mono">${esc(tunnel?.instaonId || '—')}</span>`]);
      rows.push([
        'P2P tunnel',
        `<span class="val ${statusClass(tunnel?.status)}">${esc(statusLabel(tunnel?.status))}</span>${
          tunnel?.detail ? ` <span class="kv-dim">${esc(tunnel.detail)}</span>` : ''
        }`,
      ]);
      rows.push([
        'Stream server',
        `<span class="val ${statusClass(server?.status)}">${esc(statusLabel(server?.status))}</span>${
          server?.detail ? ` <span class="kv-dim">${esc(server.detail)}</span>` : ''
        }`,
      ]);
      const devBits = [
        device?.deviceType,
        device?.firmware ? `firmware ${device.firmware}` : '',
        device?.serial ? `S/N ${device.serial}` : '',
      ].filter(Boolean);
      let devHtml = devBits.length ? esc(devBits.join(' · ')) : 'Not checked yet';
      if (device?.authError) devHtml = `<span class="val bad">${esc(device.authError)}</span>`;
      rows.push(['Recorder', devHtml]);
      if (device?.checkedAt) {
        const d = new Date(device.checkedAt);
        rows.push(['Last checked', Number.isNaN(d.getTime()) ? esc(device.checkedAt) : esc(d.toLocaleTimeString())]);
      }
    }

    return rows.map(([k, v]) => `<div class="kv-row"><dt>${esc(k)}</dt><dd>${v}</dd></div>`).join('');
  }

  function playbackValuesHtml(): string {
    const p = ctx.boot?.playback;
    if (!p) return '';
    const rows: [string, string][] = [];
    rows.push([
      'Playback',
      p.supported ? '<span class="val ok">Ready</span>' : '<span class="val bad">Turned off</span>',
    ]);
    const engines = p.backends?.length ? p.backends.join(' → ') : '—';
    rows.push(['Engine', `<span class="mono">${esc(engines)}</span>`]);
    rows.push([
      'Seeking & skipping',
      p.seek ? 'Scrub bar, 10s jumps and 30s skips' : 'Compatibility mode (no scrub bar)',
    ]);
    rows.push(['History kept', `${esc(p.retentionDays)} day${p.retentionDays === 1 ? '' : 's'}`]);
    rows.push(['Clip length cap', `${esc(p.maxMinutes)} minute${p.maxMinutes === 1 ? '' : 's'}`]);
    rows.push(['Idle sessions', `Cleaned up after ${Math.round((p.idleTimeoutMs || 0) / 60000)} min`]);
    return rows.map(([k, v]) => `<div class="kv-row"><dt>${esc(k)}</dt><dd>${v}</dd></div>`).join('');
  }

  function renderWarnings(): void {
    const list = ctx.status?.warnings || ctx.boot?.warnings || [];
    warningsEl.hidden = !list.length;
    warningsEl.innerHTML = list
      .map((w) => `<div class="warning-banner">${icon('alert')}<span>${esc(w)}</span></div>`)
      .join('');
  }

  function updateDynamic(): void {
    if (!alive) return;
    statusValuesEl.innerHTML = statusValuesHtml();
    playbackValuesEl.innerHTML = playbackValuesHtml();
    renderWarnings();
  }

  // -------------------------------------------------------------------------
  // Preferences
  // -------------------------------------------------------------------------
  function renderPrefs(): void {
    root.querySelectorAll<HTMLButtonElement>('[data-pref-layout]').forEach((btn) => {
      const active = btn.dataset.prefLayout === ctx.settings.layout;
      btn.classList.toggle('active', active);
      btn.toggleAttribute('data-autofocus', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
    prefNoteEl.textContent = `Current default: ${GRID_LAYOUTS[ctx.settings.layout].label}`;
  }

  root.querySelectorAll<HTMLButtonElement>('[data-pref-layout]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const layout = btn.dataset.prefLayout as GridLayout;
      if (!(layout in GRID_LAYOUTS)) return;
      ctx.saveSettings({ layout });
      renderPrefs();
      ctx.toast(`Live grid set to ${GRID_LAYOUTS[layout].label}`, 'success', 2400);
    });
  });

  // -------------------------------------------------------------------------
  // Camera overview
  // -------------------------------------------------------------------------
  function renderCameras(): void {
    const cams = ctx.boot?.cameras || [];
    const isDemo = Boolean(ctx.boot?.demo);
    if (!cams.length) {
      camOverviewEl.innerHTML = `<div class="rec-sub">No cameras configured on the gateway.</div>`;
      return;
    }
    camOverviewEl.innerHTML = cams
      .map((cam) => {
        const badge = cameraBadge(cam, isDemo);
        const meta = [cam.floor || 'No floor set'];
        if (badge === 'Demo') meta.push('Demo camera');
        else if (cam.source === 'nvr') meta.push('Recorder title');
        return `
          <button type="button" class="cam-item" data-focusable data-edit-cam="${cam.channel}" aria-label="Edit ${esc(cam.name)}, camera ${pad2(cam.channel)}">
            <span class="cam-num">${pad2(cam.channel)}</span>
            <span class="cam-item-text">
              <span class="cam-item-name">${esc(cam.name)}</span>
              <span class="cam-item-meta">${esc(meta.join(' · '))}</span>
            </span>
            <span class="cam-edit-badge ${badge === 'Custom' ? 'custom' : ''}">${esc(badge)}</span>
          </button>`;
      })
      .join('');
  }

  camOverviewEl.addEventListener('click', (event) => {
    const target = (event.target as HTMLElement).closest<HTMLElement>('[data-edit-cam]');
    if (!target) return;
    const ch = Number(target.dataset.editCam);
    const cam = ctx.boot?.cameras.find((c) => c.channel === ch);
    if (cam) openRenameModal(cam);
  });

  // -------------------------------------------------------------------------
  // Modal
  // -------------------------------------------------------------------------
  function closeModal(restoreFocus = true): void {
    if (!modalOpen) return;
    modalOpen = false;
    modalKind = null;
    modalBusy = false;
    modalEl.hidden = true;
    modalEl.innerHTML = '';
    const target = opener;
    opener = null;
    if (restoreFocus && target && target.isConnected) ctx.remote.focus(target);
  }

  function openModal(html: string, focusSelector: string): void {
    opener = document.activeElement as HTMLElement | null;
    modalOpen = true;
    modalEl.innerHTML = html;
    modalEl.hidden = false;
    const focusTarget = modalEl.querySelector<HTMLElement>(focusSelector) || modalEl.querySelector<HTMLElement>('[data-focusable]');
    if (focusTarget) ctx.remote.focus(focusTarget);
  }

  function openRenameModal(cam: Camera): void {
    modalKind = 'rename';
    modalChannel = cam.channel;
    const badge = cameraBadge(cam, Boolean(ctx.boot?.demo));
    openModal(
      `<div class="modal-card" role="dialog" aria-modal="true" aria-labelledby="modal-title">
        <div class="modal-head">
          <div class="modal-icon">${icon('camera')}</div>
          <div>
            <div class="modal-title" id="modal-title">Edit camera ${pad2(cam.channel)}</div>
            <div class="modal-sub">Name and floor appear on the live grid, full-screen view and playback screen.</div>
          </div>
        </div>
        <div class="modal-body">
          <div class="field">
            <label for="cam-name">Camera name</label>
            <input id="cam-name" class="text-input" type="text" maxlength="40" autocomplete="off" spellcheck="false"
              placeholder="e.g. Main Gate" value="${esc(cam.name)}" data-focusable />
          </div>
          <div class="field">
            <label for="cam-floor">Floor / location <span class="field-optional">optional</span></label>
            <input id="cam-floor" class="text-input" type="text" maxlength="24" autocomplete="off" spellcheck="false"
              placeholder="e.g. Floor 2 · North wing" value="${esc(cam.floor)}" data-focusable />
          </div>
          <div class="field-hint">${
            badge === 'Custom'
              ? 'Custom name saved on this gateway. Leave both fields empty to clear the override.'
              : badge === 'Demo'
                ? 'Using the built-in demo camera name. Saving changes stores a custom override on the gateway.'
                : "Using the recorder's own channel title. Saving changes stores a custom override on the gateway."
          }</div>
          <div class="modal-error" data-modal-error hidden></div>
        </div>
        <div class="modal-actions">
          <button type="button" class="btn ghost" data-focusable data-modal-action="cancel">Cancel</button>
          <button type="button" class="btn primary" data-focusable data-modal-action="save">${icon('check')}<span>Save camera</span></button>
        </div>
      </div>`,
      '#cam-name',
    );
    const nameInput = modalEl.querySelector<HTMLInputElement>('#cam-name')!;
    const floorInput = modalEl.querySelector<HTMLInputElement>('#cam-floor')!;
    const saveBtn = modalEl.querySelector<HTMLButtonElement>('[data-modal-action="save"]')!;
    // Select all text so typing replaces the old name straight away.
    nameInput.addEventListener('focus', () => {
      try {
        nameInput.select();
      } catch {
        // ignore
      }
    });
    const onEnter = (event: KeyboardEvent) => {
      if (event.key === 'Enter' && !modalBusy) {
        event.preventDefault();
        void submitRename();
      }
    };
    nameInput.addEventListener('keydown', onEnter);
    floorInput.addEventListener('keydown', onEnter);
    saveBtn.addEventListener('click', () => void submitRename());
  }

  function showModalError(message: string): void {
    const el = modalEl.querySelector<HTMLElement>('[data-modal-error]');
    if (!el) return;
    el.textContent = message;
    el.hidden = false;
  }

  function setModalBusy(next: boolean, label: string): void {
    modalBusy = next;
    const saveBtn = modalEl.querySelector<HTMLButtonElement>('[data-modal-action="save"]');
    const cancelBtn = modalEl.querySelector<HTMLButtonElement>('[data-modal-action="cancel"]');
    if (saveBtn) {
      saveBtn.disabled = next;
      saveBtn.innerHTML = next
        ? '<span class="spinner" aria-hidden="true"></span><span>Saving…</span>'
        : `${icon('check')}<span>${esc(label)}</span>`;
    }
    if (cancelBtn) cancelBtn.disabled = next;
    modalEl.querySelectorAll<HTMLInputElement>('.text-input').forEach((input) => {
      input.disabled = next;
    });
  }

  async function submitRename(): Promise<void> {
    if (!alive || !modalOpen || modalKind !== 'rename' || modalBusy) return;
    const ch = modalChannel;
    const nameInput = modalEl.querySelector<HTMLInputElement>('#cam-name');
    const floorInput = modalEl.querySelector<HTMLInputElement>('#cam-floor');
    const errorEl = modalEl.querySelector<HTMLElement>('[data-modal-error]');
    if (errorEl) errorEl.hidden = true;
    const name = (nameInput?.value || '').trim();
    const floor = (floorInput?.value || '').trim();
    setModalBusy(true, 'Save camera');
    try {
      await ctx.client.updateCamera(ch, { name, floor });
      if (!alive) return;
      const fresh = await ctx.refreshBootstrap();
      if (!alive) return;
      if (!fresh) throw new ApiError('The camera was saved but the gateway did not answer with the updated list.', 0, 'REFRESH_FAILED');
      renderCameras();
      closeModal(false);
      const newTarget = camOverviewEl.querySelector<HTMLElement>(`[data-edit-cam="${ch}"]`);
      if (newTarget) ctx.remote.focus(newTarget);
      ctx.toast(name || floor ? 'Camera updated' : 'Camera name reset', 'success', 2600);
    } catch (err) {
      if (!alive) return;
      if (err instanceof ApiError && err.status === 401) {
        ctx.unpair('This TV is no longer paired with the gateway. Enter the pairing code again.');
        return;
      }
      setModalBusy(false, 'Save camera');
      showModalError(err instanceof ApiError ? err.message : 'Could not save the camera on the gateway.');
    }
  }

  function openUnpairModal(): void {
    modalKind = 'unpair';
    openModal(
      `<div class="modal-card" role="dialog" aria-modal="true" aria-labelledby="modal-title">
        <div class="modal-head">
          <div class="modal-icon danger">${icon('logout')}</div>
          <div>
            <div class="modal-title" id="modal-title">Unpair this TV?</div>
            <div class="modal-sub">The live grid and recordings stay available after pairing again with the 6-digit code from the gateway.</div>
          </div>
        </div>
        <div class="modal-body">
          <div class="field-hint">This only forgets the gateway address and pairing token on this TV. The gateway and other devices keep running.</div>
        </div>
        <div class="modal-actions">
          <button type="button" class="btn ghost" data-focusable data-modal-action="cancel" data-autofocus>Cancel</button>
          <button type="button" class="btn danger" data-focusable data-modal-action="unpair">${icon('logout')}<span>Unpair TV</span></button>
        </div>
      </div>`,
      '[data-modal-action="cancel"]',
    );
    modalEl.querySelector('[data-modal-action="cancel"]')?.addEventListener('click', () => closeModal());
    modalEl.querySelector('[data-modal-action="unpair"]')?.addEventListener('click', () => {
      if (modalBusy) return;
      modalBusy = true;
      closeModal(false);
      ctx.unpair('This TV has been unpaired. Enter the pairing code to connect again.');
    });
  }

  modalEl.addEventListener('click', (event) => {
    const target = event.target as HTMLElement;
    if (target === modalEl) {
      closeModal();
      return;
    }
    const action = target.closest<HTMLElement>('[data-modal-action]')?.dataset.modalAction;
    if (action === 'cancel') closeModal();
  });

  // Move focus between the dialog's own fields/buttons. While a text field is focused
  // the Remote ignores arrows (text editing); after Back blurs the field, the next
  // arrow lands on the first dialog control.
  function moveModalFocus(forward: boolean): void {
    const all = Array.from(modalEl.querySelectorAll<HTMLElement>('[data-focusable]')).filter(
      (el) => !(el as HTMLButtonElement).disabled,
    );
    if (!all.length) return;
    const active = document.activeElement as HTMLElement | null;
    const index = active ? all.indexOf(active) : -1;
    let next: number;
    if (index === -1) {
      // A text field was just blurred with Back: land on a dialog button rather than
      // trapping the remote back inside the input.
      const buttons = all.filter((el) => el.tagName === 'BUTTON');
      if (!buttons.length) return;
      ctx.remote.focus(forward ? buttons[0] : buttons[buttons.length - 1]);
      return;
    }
    next = (index + (forward ? 1 : -1) + all.length) % all.length;
    ctx.remote.focus(all[next]);
  }

  // Keys while a modal is open: keep spatial navigation inside the dialog.
  // Back is left to the screen's onBack so it can close the dialog.
  const removeKeyHandler = ctx.remote.addKeyHandler((key) => {
    if (!modalOpen) return false;
    if (key === 37 || key === 38 || key === 39 || key === 40) {
      moveModalFocus(key === 39 || key === 40);
      return true;
    }
    if (key === 33 || key === 34 || key === 9) {
      moveModalFocus(key !== 34);
      return true;
    }
    if (key === 415 || key === 19 || key === 179 || key === 412 || key === 417 || key === 413) return true;
    return false;
  });

  // -------------------------------------------------------------------------
  // Card actions
  // -------------------------------------------------------------------------
  function setActionBusy(btn: HTMLButtonElement, busy: boolean, busyLabel: string, idleHtml: string): void {
    btn.disabled = busy;
    btn.innerHTML = busy ? `<span class="spinner" aria-hidden="true"></span><span>${esc(busyLabel)}</span>` : idleHtml;
  }

  const REFRESH_HTML = `${icon('refresh')}<span>Refresh recorder info</span>`;
  const RESTART_HTML = `${icon('rotateCw')}<span>Restart P2P tunnel</span>`;

  refreshBtn.addEventListener('click', async () => {
    if (refreshBtn.disabled) return;
    setActionBusy(refreshBtn, true, 'Checking recorder…', REFRESH_HTML);
    try {
      const status = await ctx.client.refreshMetadata();
      if (!alive) return;
      ctx.applyStatus(status, true);
      const fresh = await ctx.refreshBootstrap();
      if (!alive) return;
      if (!fresh) throw new ApiError('The gateway did not answer. Check that it is still running.', 0, 'REFRESH_FAILED');
      renderCameras();
      updateDynamic();
      const authError = status.device?.authError || fresh.device?.authError;
      if (authError) ctx.toast(authError, 'error', 5200);
      else ctx.toast('Recorder info refreshed', 'success', 2600);
    } catch (err) {
      if (!alive) return;
      if (err instanceof ApiError && err.status === 401) {
        ctx.unpair('This TV is no longer paired with the gateway. Enter the pairing code again.');
        return;
      }
      ctx.toast(err instanceof ApiError ? err.message : 'Could not refresh recorder info.', 'error', 4600);
    } finally {
      if (alive) {
        setActionBusy(refreshBtn, false, '', REFRESH_HTML);
        updateDynamic();
      }
    }
  });

  restartBtn.addEventListener('click', async () => {
    if (restartBtn.disabled) return;
    setActionBusy(restartBtn, true, 'Restarting tunnel…', RESTART_HTML);
    try {
      const status = await ctx.client.restartTunnel();
      if (!alive) return;
      ctx.applyStatus(status, true);
      ctx.toast('P2P tunnel restarting — live streams return automatically.', 'info', 3600);
      const fresh = await ctx.refreshBootstrap();
      if (!alive) return;
      if (fresh) updateDynamic();
    } catch (err) {
      if (!alive) return;
      if (err instanceof ApiError && err.status === 401) {
        ctx.unpair('This TV is no longer paired with the gateway. Enter the pairing code again.');
        return;
      }
      ctx.toast(err instanceof ApiError ? err.message : 'Could not restart the tunnel.', 'error', 4600);
    } finally {
      if (alive) {
        setActionBusy(restartBtn, false, '', RESTART_HTML);
        updateDynamic();
      }
    }
  });

  unpairBtn.addEventListener('click', () => openUnpairModal());

  renderPrefs();
  renderCameras();
  updateDynamic();
  ctx.remote.focusInitial(root);

  return {
    destroy() {
      alive = false;
      removeKeyHandler();
    },
    onBack() {
      if (modalOpen) {
        if (!modalBusy) closeModal();
        return true;
      }
      return false;
    },
    onStatus() {
      if (!alive) return;
      updateDynamic();
    },
    onBootstrap() {
      if (!alive) return;
      const active = document.activeElement as HTMLElement | null;
      const focusedCam = active?.dataset?.editCam;
      renderCameras();
      renderPrefs();
      updateDynamic();
      if (focusedCam && !modalOpen) {
        const target = camOverviewEl.querySelector<HTMLElement>(`[data-edit-cam="${focusedCam}"]`);
        if (target) ctx.remote.focus(target);
      }
    },
  };
}
