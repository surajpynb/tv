import { ApiError } from '../api';
import { attachHls, type HlsHandle } from '../hls';
import { KEY } from '../remote';
import {
  addDaysStr,
  clamp,
  formatDateLong,
  formatDuration,
  formatMediaTime,
  formatRange,
  parseNvrLocal,
  pad2,
  toDateStr,
  todayStr,
} from '../format';
import type {
  AppContext,
  Camera,
  PlaybackSession,
  Recording,
  RecordingListing,
  Screen,
} from '../types';
import { bindHeader, esc, headerHtml, icon } from '../ui';

const RETRYABLE_KEYS = [
  KEY.ENTER,
  KEY.LEFT,
  KEY.RIGHT,
  KEY.UP,
  KEY.DOWN,
  KEY.MEDIA_PLAY,
  KEY.MEDIA_PAUSE,
  KEY.MEDIA_PLAY_PAUSE,
  KEY.MEDIA_REWIND,
  KEY.MEDIA_FAST_FORWARD,
];

interface PlayerRuntime {
  recording: Recording;
  index: number;
  session: PlaybackSession | null;
  sessionId: string | null;
  hls: HlsHandle | null;
  pollTimer: number | null;
  pollFailures: number;
  hideTimer: number | null;
  retryTimer: number | null;
  status: 'preparing' | 'ready' | 'error';
  seekable: boolean;
  ended: boolean;
  errorMessage: string;
  retryCount: number;
  uiVisible: boolean;
  playToken: number;
  uiHidden: boolean;
  rootEl: HTMLElement;
  video: HTMLVideoElement;
  center: HTMLElement;
  badge: HTMLElement;
  when: HTMLElement;
  warning: HTMLElement;
  progress: HTMLElement;
  track: HTMLElement;
  buffered: HTMLElement;
  fill: HTMLElement;
  knob: HTMLElement;
  curLabel: HTMLElement;
  durLabel: HTMLElement;
  modeEl: HTMLElement;
  toggleBtn: HTMLButtonElement;
  videoCleanup: (() => void) | null;
  dragCleanup: (() => void) | null;
}

function formatWhen(session: PlaybackSession | null, rec: Recording): string {
  const startText = session?.start || rec.start;
  const endText = session?.end || rec.end;
  const s = parseNvrLocal(startText);
  const e = parseNvrLocal(endText);
  const dayLabel = s ? formatDateLong(toDateStr(s)) : '';
  return `${dayLabel ? `${dayLabel} · ` : ''}${formatRange(startText, endText)}`;
}

function dayMinutes(ms: number): number {
  const d = new Date(ms);
  return d.getHours() * 60 + d.getMinutes() + d.getSeconds() / 60;
}

function playerMarkup(rec: Recording): string {
  return `
    <div class="player-screen" data-player>
      <video class="player-video" muted playsinline autoplay data-player-video></video>
      <div class="player-shade player-shade-top"></div>
      <div class="player-shade player-shade-bottom"></div>

      <div class="player-top" data-player-ui>
        <button type="button" class="player-back" data-player-action="back" tabindex="-1">${icon('arrowLeft')}<span>Recordings</span></button>
        <div class="player-title">
          <div class="player-cam" data-player-cam></div>
          <div class="player-when" data-player-when></div>
        </div>
        <div class="player-top-right">
          <span class="player-badge" data-player-badge>PREPARING</span>
        </div>
      </div>

      <div class="player-center" data-player-center hidden></div>

      <div class="player-bottom" data-player-ui>
        <div class="player-warning" data-player-warning hidden></div>
        <div class="player-progress" data-player-progress>
          <div class="progress-track" data-player-track>
            <div class="progress-buffered" data-player-buffered></div>
            <div class="progress-fill" data-player-fill></div>
            <div class="progress-knob" data-player-knob></div>
          </div>
          <div class="progress-labels">
            <span data-player-current>0:00</span>
            <span class="progress-mode" data-player-mode></span>
            <span data-player-duration>--:--</span>
          </div>
        </div>
        <div class="player-controls">
          <button type="button" class="pbtn" data-player-action="back30" tabindex="-1">${icon('rotateCcw')}<span>30s</span></button>
          <button type="button" class="pbtn round primary" data-player-action="toggle" tabindex="-1" aria-label="Play or pause">${icon('play')}</button>
          <button type="button" class="pbtn" data-player-action="fwd30" tabindex="-1"><span>30s</span>${icon('rotateCw')}</button>
        </div>
        <div class="player-hints">
          <span><kbd>OK</kbd> Play / Pause</span>
          <span><kbd>◀ ▶</kbd> −10s / +10s</span>
          <span><kbd>REW / FF</kbd> −30s / +30s</span>
          <span><kbd>Back</kbd> Recordings</span>
        </div>
      </div>
    </div>`;
}

export function mountPlayback(
  root: HTMLElement,
  ctx: AppContext,
  initial?: { channel?: number; date?: string },
): Screen {
  const boot = ctx.boot;
  const cameras = boot?.cameras || [];
  const playbackInfo = boot?.playback;
  const retentionDays = Math.max(1, playbackInfo?.retentionDays || 7);
  const today = todayStr();
  const maxDate = today;
  const minDate = addDaysStr(maxDate, -(retentionDays - 1));

  const clampDate = (value: string): string => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return maxDate;
    if (value > maxDate) return maxDate;
    if (value < minDate) return minDate;
    return value;
  };

  const findCam = (ch: number): Camera =>
    cameras.find((c) => c.channel === ch) || {
      channel: ch,
      name: `Camera ${ch}`,
      floor: '',
      liveSub: '',
      liveMain: '',
      poster: null,
    };

  let destroyed = false;
  let view: 'browse' | 'player' = 'browse';

  // -------------------------------------------------------------------------
  // Browse state
  // -------------------------------------------------------------------------
  const initialChannel =
    initial?.channel && cameras.some((c) => c.channel === initial.channel)
      ? initial.channel
      : cameras.some((c) => c.channel === ctx.settings.lastPlaybackChannel)
        ? ctx.settings.lastPlaybackChannel
        : cameras[0]?.channel || 1;
  let channel = initialChannel;
  let date = clampDate(initial?.date || today);
  let listing: RecordingListing | null = null;
  let listingLoaded = false;
  let loading = false;
  let loadError: string | null = null;
  let loadSeq = 0;
  let lastPlayedIndex = -1;

  let camListEl: HTMLElement | null = null;
  let recBodyEl: HTMLElement | null = null;
  let dateValueEl: HTMLElement | null = null;
  let datePrevBtn: HTMLButtonElement | null = null;
  let dateNextBtn: HTMLButtonElement | null = null;
  let dateTodayBtn: HTMLButtonElement | null = null;
  let recTitleEl: HTMLElement | null = null;
  let recSubEl: HTMLElement | null = null;
  let recSummaryEl: HTMLElement | null = null;

  function cameraRow(ch: number): HTMLElement | null {
    return camListEl?.querySelector<HTMLElement>(`[data-cam-row="${ch}"]`) || null;
  }

  function updateCameraSelection(): void {
    camListEl?.querySelectorAll<HTMLElement>('[data-cam-row]').forEach((row) => {
      const selected = Number(row.dataset.camRow) === channel;
      row.classList.toggle('selected', selected);
      row.setAttribute('aria-pressed', selected ? 'true' : 'false');
    });
  }

  function renderCameraList(): void {
    if (!camListEl) return;
    camListEl.innerHTML = cameras
      .map((cam) => {
        const selected = cam.channel === channel;
        return `
          <button type="button" class="cam-row ${selected ? 'selected' : ''}" data-focusable data-cam-row="${cam.channel}" aria-pressed="${selected ? 'true' : 'false'}" ${selected ? 'data-autofocus' : ''}>
            <span class="cam-num">${pad2(cam.channel)}</span>
            <span class="cam-text">
              <span class="cam-name">${esc(cam.name)}</span>
              ${cam.floor ? `<span class="cam-floor">${esc(cam.floor)}</span>` : ''}
            </span>
            <span class="cam-arrow">${icon('chevronRight')}</span>
          </button>`;
      })
      .join('');
  }

  function updateDateBar(): void {
    if (!dateValueEl || !datePrevBtn || !dateNextBtn || !dateTodayBtn) return;
    const currentToday = todayStr();
    const min = addDaysStr(currentToday, -(retentionDays - 1));
    if (date > currentToday) date = currentToday;
    if (date < min) date = min;
    dateValueEl.textContent = formatDateLong(date);
    datePrevBtn.disabled = date <= min;
    dateNextBtn.disabled = date >= currentToday;
    const showToday = date !== currentToday;
    const hadFocus = document.activeElement === dateTodayBtn;
    dateTodayBtn.hidden = !showToday;
    dateTodayBtn.disabled = !showToday;
    if (!showToday && hadFocus) ctx.remote.focus(datePrevBtn);
  }

  function updateRecHeader(): void {
    const cam = findCam(channel);
    if (recTitleEl) recTitleEl.textContent = cam.name;
    if (recSubEl) {
      const bits = [`Camera ${pad2(cam.channel)}`];
      if (cam.floor) bits.push(cam.floor);
      bits.push(cam.accent ? 'Demo recordings' : 'Recorder recordings');
      if (ctx.online === false) bits.push('Gateway offline');
      recSubEl.textContent = bits.join(' · ');
    }
    if (recSummaryEl) {
      if (loading) {
        recSummaryEl.textContent = 'Loading…';
      } else if (listing && listing.recordings.length) {
        const totalSeconds = listing.recordings.reduce((sum, r) => sum + r.durationSeconds, 0);
        recSummaryEl.innerHTML = `<strong>${listing.recordings.length}</strong> recording${listing.recordings.length === 1 ? '' : 's'} · <strong>${esc(formatDuration(totalSeconds))}</strong> total`;
      } else {
        recSummaryEl.textContent = '';
      }
    }
  }

  function buildDayStrip(recordings: Recording[]): string {
    const blocks = recordings
      .map((rec) => {
        const start = clamp(dayMinutes(rec.startMs), 0, 1440);
        const end = clamp(dayMinutes(rec.endMs), 0, 1440);
        const left = (start / 1440) * 100;
        const width = Math.max(0.5, ((end - start) / 1440) * 100);
        return `<span class="day-block" style="left:${left.toFixed(3)}%;width:${width.toFixed(3)}%"></span>`;
      })
      .join('');
    const ticks = ['00:00', '06:00', '12:00', '18:00', '24:00']
      .map((label) => `<span>${label}</span>`)
      .join('');
    return `<div class="day-strip"><div class="day-track">${blocks}</div><div class="day-ticks">${ticks}</div></div>`;
  }

  function emptyStateHtml(title: string, sub: string, iconName = 'film'): string {
    return `<div class="rec-state empty"><div class="rec-state-icon">${icon(iconName)}</div><div class="rec-state-title">${esc(title)}</div><div class="rec-state-sub">${esc(sub)}</div></div>`;
  }

  function errorStateHtml(title: string, detail: string): string {
    return `<div class="rec-state error">
      <div class="rec-state-icon">${icon('alert')}</div>
      <div class="rec-state-title">${esc(title)}</div>
      <div class="rec-state-sub">${esc(detail)}</div>
      <button type="button" class="btn" data-focusable data-retry>${icon('refresh')}<span>Try again</span></button>
    </div>`;
  }

  /**
   * Render the recordings area from current browse state.
   * focusRow >= 0 moves focus to that row after rendering.
   */
  function renderRecordings(focusRow?: number): void {
    if (!recBodyEl) return;
    const supported = playbackInfo?.supported !== false;
    let html = '';
    if (!supported) {
      html = `<div class="rec-state empty"><div class="rec-state-icon">${icon('film')}</div><div class="rec-state-title">Playback is turned off</div><div class="rec-state-sub">Enable playback on the gateway (PLAYBACK_MODE) to watch recordings.</div></div>`;
    } else if (loading) {
      html = `<div class="rec-state loading"><span class="spinner big"></span><div><div class="rec-state-title">Checking recordings…</div><div class="rec-state-sub">Asking the recorder for ${esc(findCam(channel).name)} on ${esc(formatDateLong(date))}.</div></div></div>`;
    } else if (loadError) {
      html = errorStateHtml('Could not load recordings', loadError);
    } else if (listing && listing.recordings.length) {
      const rows = listing.recordings
        .map((rec, idx) => {
          return `
            <button type="button" class="rec-row" data-focusable data-rec-row data-rec-index="${idx}">
              <span class="rec-play">${icon('play')}</span>
              <span class="rec-main">
                <span class="rec-time">${esc(formatRange(rec.start, rec.end))}</span>
                <span class="rec-date">${esc(formatDateLong(toDateStr(parseNvrLocal(rec.start) || new Date(rec.startMs))))}</span>
              </span>
              <span class="rec-dur">${esc(formatDuration(rec.durationSeconds))}</span>
              <span class="rec-go">${icon('chevronRight')}</span>
            </button>`;
        })
        .join('');
      html = `${buildDayStrip(listing.recordings)}<div class="rec-list" data-rec-list>${rows}</div>`;
      if (listing.partial && listing.error) {
        html = `<div class="rec-note">${icon('info')}<span>${esc(listing.error)}</span></div>${html}`;
      }
    } else if (listing && listing.partial && listing.error) {
      html = errorStateHtml('Could not load recordings', listing.error);
    } else {
      const demoNote = listing?.source === 'demo' ? ' This camera has no demo recordings for this date — try another day.' : '';
      html = emptyStateHtml(
        `No recordings on ${formatDateLong(date)}`,
        `Nothing was recorded by ${findCam(channel).name} between 00:00 and 24:00.${demoNote} Try another date or camera.`,
      );
    }
    recBodyEl.innerHTML = html;
    recBodyEl.scrollTop = 0;
    updateRecHeader();

    if (typeof focusRow === 'number' && focusRow >= 0) {
      const rows = recBodyEl.querySelectorAll<HTMLElement>('[data-rec-row]');
      if (rows.length) {
        const target = rows[Math.min(focusRow, rows.length - 1)];
        ctx.remote.focus(target);
        return;
      }
      const retry = recBodyEl.querySelector<HTMLElement>('[data-retry]');
      if (retry) {
        ctx.remote.focus(retry);
        return;
      }
    }
  }

  async function loadRecordings(opts: { moveFocus?: boolean } = {}): Promise<void> {
    if (destroyed) return;
    const seq = ++loadSeq;
    const reqChannel = channel;
    const reqDate = date;
    const active = document.activeElement as HTMLElement | null;
    const fromList = Boolean(recBodyEl && active && recBodyEl.contains(active));
    const prevIndex = fromList && active?.dataset.recIndex !== undefined ? Number(active.dataset.recIndex) : NaN;
    const fromCameraRow = Boolean(camListEl && active && camListEl.contains(active));

    if (playbackInfo?.supported === false) {
      listing = null;
      listingLoaded = true;
      loading = false;
      loadError = null;
      renderRecordings();
      return;
    }

    loading = true;
    loadError = null;
    listing = null;
    renderRecordings();

    try {
      const res = await ctx.client.recordings(reqChannel, reqDate);
      if (destroyed || view !== 'browse' || seq !== loadSeq) return;
      listing = res;
      listingLoaded = true;
      loading = false;
      loadError = null;
      const activeNow = document.activeElement as HTMLElement | null;
      let focusRow: number | undefined;
      if (res.recordings.length) {
        if (fromList) {
          focusRow = Number.isFinite(prevIndex) ? prevIndex : 0;
        } else if (
          opts.moveFocus &&
          (fromCameraRow || !activeNow || activeNow === document.body || Boolean(camListEl?.contains(activeNow)))
        ) {
          focusRow = 0;
        }
      }
      renderRecordings(focusRow);
      if (fromList && focusRow === undefined) {
        const retry = recBodyEl?.querySelector<HTMLElement>('[data-retry]');
        if (retry) ctx.remote.focus(retry);
      }
    } catch (err) {
      if (destroyed || view !== 'browse' || seq !== loadSeq) return;
      listing = null;
      listingLoaded = true;
      loading = false;
      loadError = err instanceof ApiError ? err.message : 'Could not load recordings from the gateway.';
      renderRecordings(fromList ? 0 : undefined);
      const retry = recBodyEl?.querySelector<HTMLElement>('[data-retry]');
      if (fromList && retry) ctx.remote.focus(retry);
    }
  }

  function selectChannel(ch: number): void {
    if (destroyed || ch === channel) return;
    channel = ch;
    ctx.saveSettings({ lastPlaybackChannel: ch });
    updateCameraSelection();
    updateDateBar();
    void loadRecordings();
  }

  function changeDate(next: string): void {
    const target = clampDate(next);
    if (target === date) return;
    date = target;
    updateDateBar();
    void loadRecordings();
  }

  function renderBrowseShell(opts: { refetch: boolean; focusIndex?: number }): void {
    view = 'browse';
    root.innerHTML = `
      <div class="page playback-page">
        ${headerHtml('playback', boot)}
        <div class="playback-layout">
          <aside class="cam-panel">
            <div class="panel-head">
              <div class="panel-title">Cameras</div>
              <div class="panel-sub">${cameras.length} channels</div>
            </div>
            <div class="cam-list" data-cam-list></div>
          </aside>
          <section class="rec-panel">
            <div class="date-bar">
              <button type="button" class="date-nav" data-focusable data-date-nav="-1">${icon('chevronLeft')}<span>Previous day</span></button>
              <div class="date-current">
                <div class="date-kicker">${icon('calendar')}<span>Recordings</span></div>
                <div class="date-value" data-date-value></div>
              </div>
              <button type="button" class="date-nav" data-focusable data-date-nav="1"><span>Next day</span>${icon('chevronRight')}</button>
              <button type="button" class="date-today" data-focusable data-date-today>Today</button>
            </div>
            <div class="rec-head">
              <div>
                <div class="rec-title" data-rec-title></div>
                <div class="rec-sub" data-rec-sub></div>
              </div>
              <div class="rec-summary" data-rec-summary></div>
            </div>
            <div class="rec-body" data-rec-body></div>
          </section>
        </div>
        <div class="hints-bar">
          <span class="hint"><kbd>OK</kbd> Play recording</span>
          <span class="hint"><kbd>◀ ▶ ▲ ▼</kbd> Move</span>
          <span class="hint"><kbd>Back</kbd> Live view</span>
        </div>
      </div>`;

    bindHeader(root, ctx, 'playback');
    camListEl = root.querySelector<HTMLElement>('[data-cam-list]');
    recBodyEl = root.querySelector<HTMLElement>('[data-rec-body]');
    dateValueEl = root.querySelector<HTMLElement>('[data-date-value]');
    datePrevBtn = root.querySelector<HTMLButtonElement>('[data-date-nav="-1"]');
    dateNextBtn = root.querySelector<HTMLButtonElement>('[data-date-nav="1"]');
    dateTodayBtn = root.querySelector<HTMLButtonElement>('[data-date-today]');
    recTitleEl = root.querySelector<HTMLElement>('[data-rec-title]');
    recSubEl = root.querySelector<HTMLElement>('[data-rec-sub]');
    recSummaryEl = root.querySelector<HTMLElement>('[data-rec-summary]');

    renderCameraList();
    updateDateBar();
    updateRecHeader();

    camListEl?.addEventListener('click', (event) => {
      const row = (event.target as HTMLElement).closest<HTMLElement>('[data-cam-row]');
      if (!row) return;
      selectChannel(Number(row.dataset.camRow));
    });
    datePrevBtn?.addEventListener('click', () => changeDate(addDaysStr(date, -1)));
    dateNextBtn?.addEventListener('click', () => changeDate(addDaysStr(date, 1)));
    dateTodayBtn?.addEventListener('click', () => changeDate(todayStr()));
    recBodyEl?.addEventListener('click', (event) => {
      const target = event.target as HTMLElement;
      if (target.closest('[data-retry]')) {
        void loadRecordings();
        return;
      }
      const row = target.closest<HTMLElement>('[data-rec-row]');
      if (!row || !listing) return;
      const index = Number(row.dataset.recIndex);
      const recording = listing.recordings[index];
      if (recording) openPlayer(recording, index);
    });

    if (opts.refetch || !listingLoaded) {
      // Initial focus sits on the selected camera until recordings arrive.
      const selected = cameraRow(channel);
      if (selected) ctx.remote.focus(selected);
      updateRecHeader();
      void loadRecordings({ moveFocus: opts.refetch });
    } else {
      renderRecordings();
      const body = recBodyEl;
      if (body && typeof opts.focusIndex === 'number' && opts.focusIndex >= 0) {
        const rows = body.querySelectorAll<HTMLElement>('[data-rec-row]');
        if (rows.length) {
          ctx.remote.focus(rows[Math.min(opts.focusIndex, rows.length - 1)]);
          return;
        }
        const retry = body.querySelector<HTMLElement>('[data-retry]');
        if (retry) {
          ctx.remote.focus(retry);
          return;
        }
      }
      const selected = cameraRow(channel);
      if (selected) ctx.remote.focus(selected);
    }
  }

  // -------------------------------------------------------------------------
  // Player
  // -------------------------------------------------------------------------
  let player: PlayerRuntime | null = null;

  const isCurrent = (P: PlayerRuntime): boolean => !destroyed && view === 'player' && player === P;

  function clearTimer(id: number | null): null {
    if (id !== null) clearTimeout(id);
    return null;
  }

  function clearPlayerTimers(P: PlayerRuntime): void {
    P.pollTimer = clearTimer(P.pollTimer);
    P.hideTimer = clearTimer(P.hideTimer);
    P.retryTimer = clearTimer(P.retryTimer);
  }

  function destroyPlayerHls(P: PlayerRuntime): void {
    const hls = P.hls;
    P.hls = null;
    if (hls) {
      try {
        hls.destroy();
      } catch {
        // ignore
      }
    }
  }

  function updatePlayerWhen(P: PlayerRuntime, session: PlaybackSession | null): void {
    P.when.textContent = formatWhen(session, P.recording);
  }

  function setPlayerBadge(P: PlayerRuntime): void {
    const session = P.session;
    let text = 'RECORDING';
    let cls = 'recording';
    if (P.status === 'preparing') {
      text = 'PREPARING';
      cls = 'preparing';
    } else if (P.status === 'error') {
      text = 'UNAVAILABLE';
      cls = 'error';
    } else if (session?.backend === 'rtsp') {
      text = 'RTSP PLAYBACK';
      cls = 'compat';
    } else if (session?.backend === 'demo') {
      text = 'DEMO RECORDING';
      cls = 'demo';
    }
    P.badge.textContent = text;
    P.badge.className = `player-badge ${cls}`;
    if (P.status === 'ready' && session) {
      if (P.seekable) P.modeEl.textContent = session.backend === 'demo' ? 'Demo · seekable' : 'Seekable recording';
      else P.modeEl.textContent = session.backend === 'rtsp' ? 'RTSP fallback' : 'Live transcode';
    } else {
      P.modeEl.textContent = '';
    }
  }

  function playerDuration(P: PlayerRuntime): number {
    const d = P.video.duration;
    if (Number.isFinite(d) && d > 0) return d;
    return P.session?.durationSeconds || 0;
  }

  function updatePlayerProgress(P: PlayerRuntime): void {
    const v = P.video;
    const cur = Number.isFinite(v.currentTime) ? v.currentTime : 0;
    P.curLabel.textContent = formatMediaTime(cur);
    if (!P.seekable) {
      P.durLabel.textContent = 'Compatibility';
      P.fill.style.width = '0%';
      P.knob.style.left = '0%';
      P.buffered.style.width = '0%';
      return;
    }
    const dur = playerDuration(P);
    if (!dur || dur <= 0) {
      P.durLabel.textContent = '--:--';
      return;
    }
    const ratio = clamp(cur / dur, 0, 1);
    P.fill.style.width = `${(ratio * 100).toFixed(2)}%`;
    P.knob.style.left = `${(ratio * 100).toFixed(2)}%`;
    P.durLabel.textContent = formatMediaTime(dur);
    try {
      let bufferedEnd = 0;
      for (let i = 0; i < v.buffered.length; i += 1) bufferedEnd = Math.max(bufferedEnd, v.buffered.end(i));
      P.buffered.style.width = `${(clamp(bufferedEnd / dur, 0, 1) * 100).toFixed(2)}%`;
    } catch {
      // ignore buffered errors
    }
  }

  function updateToggleIcon(P: PlayerRuntime): void {
    const showPlay = P.ended || P.video.paused;
    P.toggleBtn.innerHTML = icon(showPlay ? 'play' : 'pause');
    P.toggleBtn.setAttribute('aria-label', showPlay ? 'Play' : 'Pause');
  }

  function hidePlayerUiImmediate(P: PlayerRuntime): void {
    P.hideTimer = clearTimer(P.hideTimer);
    if (P.status === 'ready' && !P.video.paused && !P.ended) {
      P.uiHidden = true;
      P.rootEl.classList.add('ui-hidden');
    }
  }

  function schedulePlayerHide(P: PlayerRuntime): void {
    P.hideTimer = clearTimer(P.hideTimer);
    if (P.status !== 'ready' || P.video.paused || P.ended) return;
    P.hideTimer = window.setTimeout(() => {
      P.hideTimer = null;
      if (!isCurrent(P)) return;
      if (P.status === 'ready' && !P.video.paused && !P.ended) hidePlayerUiImmediate(P);
    }, 5000);
  }

  function showPlayerUi(P: PlayerRuntime): void {
    P.uiHidden = false;
    P.rootEl.classList.remove('ui-hidden');
    schedulePlayerHide(P);
  }

  function hidePlayerCenter(P: PlayerRuntime): void {
    P.center.hidden = true;
    P.center.innerHTML = '';
  }

  function showPlayerError(P: PlayerRuntime, message: string): void {
    if (!isCurrent(P)) return;
    P.status = 'error';
    P.errorMessage = message || 'Unknown playback error';
    P.ended = false;
    clearPlayerTimers(P);
    destroyPlayerHls(P);
    P.center.hidden = false;
    P.center.innerHTML = `<div class="player-state error">
      <div class="player-state-icon">${icon('alert')}</div>
      <div class="player-state-title">Could not play this recording</div>
      <div class="player-state-sub">${esc(P.errorMessage)}</div>
      <div class="player-state-actions">
        <button type="button" class="btn primary" data-player-action="retry" tabindex="-1">${icon('refresh')}<span>Try again</span></button>
        <button type="button" class="btn ghost" data-player-action="back" tabindex="-1">${icon('arrowLeft')}<span>Back to recordings</span></button>
      </div>
    </div>`;
    P.progress.classList.add('is-disabled');
    P.warning.hidden = true;
    updatePlayerProgress(P);
    setPlayerBadge(P);
    showPlayerUi(P);
  }

  function showPlayerEnded(P: PlayerRuntime): void {
    P.ended = true;
    P.center.hidden = false;
    P.center.innerHTML = `<div class="player-state ended">
      <div class="player-state-title">Recording finished</div>
      <div class="player-state-sub">${esc(formatWhen(P.session, P.recording))}</div>
      <div class="player-state-actions">
        <button type="button" class="btn primary" data-player-action="toggle" tabindex="-1">${icon('play')}<span>Replay</span></button>
        <button type="button" class="btn ghost" data-player-action="back" tabindex="-1">${icon('arrowLeft')}<span>Back to recordings</span></button>
      </div>
    </div>`;
    updateToggleIcon(P);
    showPlayerUi(P);
  }

  function seekBy(P: PlayerRuntime, delta: number): void {
    if (!isCurrent(P) || P.status !== 'ready' || !P.seekable) return;
    const dur = playerDuration(P);
    if (!dur) return;
    const target = clamp(P.video.currentTime + delta, 0, Math.max(0, dur - 0.25));
    if (P.ended) {
      P.ended = false;
      hidePlayerCenter(P);
      updateToggleIcon(P);
      showPlayerUi(P);
    }
    try {
      P.video.currentTime = target;
    } catch {
      // ignore seek failures
    }
    updatePlayerProgress(P);
  }

  function seekToRatio(P: PlayerRuntime, ratio: number): void {
    if (!isCurrent(P) || P.status !== 'ready' || !P.seekable) return;
    const dur = playerDuration(P);
    if (!dur) return;
    const target = clamp(ratio * dur, 0, Math.max(0, dur - 0.25));
    if (P.ended) {
      P.ended = false;
      hidePlayerCenter(P);
      updateToggleIcon(P);
    }
    try {
      P.video.currentTime = target;
    } catch {
      // ignore
    }
    updatePlayerProgress(P);
    showPlayerUi(P);
  }

  function togglePlay(P: PlayerRuntime): void {
    if (!isCurrent(P) || P.status !== 'ready') return;
    const v = P.video;
    if (P.ended) {
      P.ended = false;
      hidePlayerCenter(P);
      try {
        v.currentTime = 0;
      } catch {
        // ignore
      }
      const pr = v.play();
      if (pr && typeof pr.catch === 'function') pr.catch(() => {});
      return;
    }
    if (v.paused) {
      const pr = v.play();
      if (pr && typeof pr.catch === 'function') pr.catch(() => {});
    } else {
      v.pause();
    }
  }

  function handleSessionUpdate(P: PlayerRuntime, session: PlaybackSession): void {
    if (!isCurrent(P)) return;
    P.session = session;
    if (session.warning) {
      P.warning.textContent = session.warning;
      P.warning.hidden = false;
    }
    updatePlayerWhen(P, session);
    setPlayerBadge(P);
  }

  function schedulePoll(P: PlayerRuntime, delay: number, mode: 'preparing' | 'keepalive'): void {
    P.pollTimer = clearTimer(P.pollTimer);
    P.pollTimer = window.setTimeout(async () => {
      P.pollTimer = null;
      if (!isCurrent(P) || !P.sessionId) return;
      try {
        const session = await ctx.client.getSession(P.sessionId);
        if (!isCurrent(P)) return;
        P.pollFailures = 0;
        handleSessionUpdate(P, session);
        if (session.status === 'error') {
          showPlayerError(P, session.error || 'The recorder could not prepare this clip.');
          return;
        }
        if (session.status === 'preparing') {
          schedulePoll(P, 900, 'preparing');
          return;
        }
        if (P.status === 'preparing') {
          startPlayback(P, session);
          return;
        }
        if (session.status === 'ready') {
          const keepGoing = (session.backend === 'loadfile' && !session.complete) || session.backend === 'rtsp';
          if (keepGoing) schedulePoll(P, mode === 'preparing' ? 3000 : 12000, 'keepalive');
        }
      } catch (err) {
        if (!isCurrent(P)) return;
        if (err instanceof ApiError && err.status === 404) {
          showPlayerError(P, 'The playback session expired on the gateway. Please try again.');
          return;
        }
        P.pollFailures += 1;
        if (P.pollFailures >= 4) {
          showPlayerError(
            P,
            err instanceof ApiError ? err.message : 'Lost contact with the gateway while preparing the clip.',
          );
          return;
        }
        schedulePoll(P, 1500, mode);
      }
    }, delay);
  }

  function scheduleKeepalive(P: PlayerRuntime): void {
    const session = P.session;
    if (!session) return;
    if ((session.backend === 'loadfile' && !session.complete) || session.backend === 'rtsp') {
      schedulePoll(P, session.backend === 'rtsp' ? 15000 : 3500, 'keepalive');
    }
  }

  function handlePlaybackFatal(P: PlayerRuntime, _kind: string, message: string): void {
    if (!isCurrent(P) || P.status !== 'ready') return;
    destroyPlayerHls(P);
    if (P.retryCount < 3) {
      P.retryCount += 1;
      const token = ++P.playToken;
      P.center.hidden = false;
      P.center.innerHTML = `<div class="player-state"><span class="spinner big"></span><div><div class="player-state-title">Playback interrupted</div><div class="player-state-sub">Reconnecting… attempt ${P.retryCount} of 3</div></div></div>`;
      P.retryTimer = clearTimer(P.retryTimer);
      P.retryTimer = window.setTimeout(() => {
        P.retryTimer = null;
        if (!isCurrent(P) || P.playToken !== token) return;
        if (P.session) startPlayback(P, P.session);
      }, 1800);
      return;
    }
    showPlayerError(P, `The video stream stopped (${message}).`);
  }

  function startPlayback(P: PlayerRuntime, session: PlaybackSession): void {
    if (!isCurrent(P)) return;
    P.session = session;
    P.status = 'ready';
    P.seekable = session.mode === 'vod' && session.backend !== 'rtsp';
    P.ended = false;
    handleSessionUpdate(P, session);
    P.progress.classList.toggle('is-disabled', !P.seekable);
    if (!session.playlist) {
      showPlayerError(P, 'The gateway did not return a playback stream.');
      return;
    }
    P.center.hidden = false;
    P.center.innerHTML = `<div class="player-state"><span class="spinner big"></span><div><div class="player-state-title">Starting playback…</div></div></div>`;
    const token = ++P.playToken;
    updatePlayerProgress(P);
    updateToggleIcon(P);
    const handle = attachHls({
      video: P.video,
      url: ctx.client.url(session.playlist),
      token: ctx.client.token,
      live: !P.seekable,
      muted: true,
      onReady: () => {
        if (!isCurrent(P) || P.playToken !== token) return;
        updatePlayerProgress(P);
      },
      onPlaying: () => {
        if (!isCurrent(P) || P.playToken !== token) return;
        P.retryCount = 0;
        hidePlayerCenter(P);
        updateToggleIcon(P);
        updatePlayerProgress(P);
        showPlayerUi(P);
      },
      onFatal: (kind, message) => {
        if (!isCurrent(P) || P.playToken !== token) return;
        handlePlaybackFatal(P, kind, message);
      },
    });
    if (isCurrent(P) && P.playToken === token) P.hls = handle;
    else handle.destroy();
    scheduleKeepalive(P);
  }

  async function prepareSession(P: PlayerRuntime): Promise<void> {
    if (!isCurrent(P)) return;
    clearPlayerTimers(P);
    destroyPlayerHls(P);
    P.playToken += 1;
    if (P.sessionId) {
      const oldId = P.sessionId;
      P.sessionId = null;
      void ctx.client.stopSession(oldId);
    }
    P.session = null;
    P.status = 'preparing';
    P.errorMessage = '';
    P.pollFailures = 0;
    P.ended = false;
    P.uiHidden = false;
    P.rootEl.classList.remove('ui-hidden');
    P.warning.hidden = true;
    P.progress.classList.add('is-disabled');
    P.center.hidden = false;
    P.center.innerHTML = `<div class="player-state"><span class="spinner big"></span><div><div class="player-state-title">Preparing recording…</div><div class="player-state-sub">Fetching the clip from the recorder — usually much faster than real time.</div></div></div>`;
    updatePlayerWhen(P, null);
    setPlayerBadge(P);
    updatePlayerProgress(P);

    try {
      const session = await ctx.client.createSession(P.recording.channel, P.recording.start, P.recording.end);
      if (!isCurrent(P)) {
        if (session?.id) void ctx.client.stopSession(session.id);
        return;
      }
      P.sessionId = session.id;
      handleSessionUpdate(P, session);
      if (session.status === 'error') {
        showPlayerError(P, session.error || 'The recorder could not prepare this clip.');
        return;
      }
      if (session.status === 'preparing') {
        schedulePoll(P, 900, 'preparing');
        return;
      }
      startPlayback(P, session);
    } catch (err) {
      if (!isCurrent(P)) return;
      showPlayerError(P, err instanceof ApiError ? err.message : 'Could not start playback.');
    }
  }

  function retryPlayer(P: PlayerRuntime): void {
    if (!isCurrent(P) || P.status !== 'error') return;
    P.retryCount = 0;
    void prepareSession(P);
  }

  function bindPlayerDrag(P: PlayerRuntime): void {
    let dragging = false;
    const ratioFrom = (ev: MouseEvent): number => {
      const rect = P.track.getBoundingClientRect();
      return clamp((ev.clientX - rect.left) / Math.max(1, rect.width), 0, 1);
    };
    const preview = (ratio: number): void => {
      P.fill.style.width = `${(ratio * 100).toFixed(2)}%`;
      P.knob.style.left = `${(ratio * 100).toFixed(2)}%`;
      P.curLabel.textContent = formatMediaTime(ratio * playerDuration(P));
    };
    const onDown = (ev: MouseEvent): void => {
      if (!isCurrent(P) || P.status !== 'ready' || !P.seekable) return;
      ev.preventDefault();
      dragging = true;
      showPlayerUi(P);
      preview(ratioFrom(ev));
    };
    const onMove = (ev: MouseEvent): void => {
      if (!dragging || player !== P) return;
      preview(ratioFrom(ev));
    };
    const onUp = (ev: MouseEvent): void => {
      if (!dragging) return;
      dragging = false;
      if (player === P) seekToRatio(P, ratioFrom(ev));
    };
    P.track.addEventListener('mousedown', onDown);
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    P.dragCleanup = () => {
      P.track.removeEventListener('mousedown', onDown);
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }

  function bindPlayerVideo(P: PlayerRuntime): void {
    const v = P.video;
    const bind = (name: string, fn: () => void): (() => void) => {
      v.addEventListener(name, fn);
      return () => v.removeEventListener(name, fn);
    };
    const offs = [
      bind('timeupdate', () => {
        if (player === P) updatePlayerProgress(P);
      }),
      bind('durationchange', () => {
        if (player === P) updatePlayerProgress(P);
      }),
      bind('progress', () => {
        if (player === P) updatePlayerProgress(P);
      }),
      bind('play', () => {
        if (player !== P) return;
        updateToggleIcon(P);
        showPlayerUi(P);
      }),
      bind('pause', () => {
        if (player !== P || P.ended) return;
        updateToggleIcon(P);
        showPlayerUi(P);
      }),
      bind('playing', () => {
        if (player !== P) return;
        P.retryCount = 0;
      }),
      bind('ended', () => {
        if (player !== P) return;
        showPlayerEnded(P);
      }),
    ];
    P.videoCleanup = () => offs.forEach((off) => off());
  }

  function onPlayerClick(event: MouseEvent): void {
    const P = player;
    if (!P || !isCurrent(P)) return;
    const target = (event.target as HTMLElement).closest<HTMLElement>('[data-player-action]');
    if (!target) return;
    const action = target.dataset.playerAction;
    showPlayerUi(P);
    if (action === 'back') {
      exitPlayer();
    } else if (action === 'toggle') {
      togglePlay(P);
    } else if (action === 'back30') {
      seekBy(P, -30);
    } else if (action === 'fwd30') {
      seekBy(P, 30);
    } else if (action === 'retry') {
      retryPlayer(P);
    }
  }

  function openPlayer(recording: Recording, index: number): void {
    if (destroyed) return;
    cleanupPlayer();
    view = 'player';
    lastPlayedIndex = index;
    root.innerHTML = playerMarkup(recording);
    const rootEl = root.querySelector<HTMLElement>('[data-player]')!;
    const video = root.querySelector<HTMLVideoElement>('[data-player-video]')!;
    const P: PlayerRuntime = {
      recording,
      index,
      session: null,
      sessionId: null,
      hls: null,
      pollTimer: null,
      pollFailures: 0,
      hideTimer: null,
      retryTimer: null,
      status: 'preparing',
      seekable: true,
      ended: false,
      errorMessage: '',
      retryCount: 0,
      uiVisible: true,
      playToken: 0,
      uiHidden: false,
      rootEl,
      video,
      center: root.querySelector<HTMLElement>('[data-player-center]')!,
      badge: root.querySelector<HTMLElement>('[data-player-badge]')!,
      when: root.querySelector<HTMLElement>('[data-player-when]')!,
      warning: root.querySelector<HTMLElement>('[data-player-warning]')!,
      progress: root.querySelector<HTMLElement>('[data-player-progress]')!,
      track: root.querySelector<HTMLElement>('[data-player-track]')!,
      buffered: root.querySelector<HTMLElement>('[data-player-buffered]')!,
      fill: root.querySelector<HTMLElement>('[data-player-fill]')!,
      knob: root.querySelector<HTMLElement>('[data-player-knob]')!,
      curLabel: root.querySelector<HTMLElement>('[data-player-current]')!,
      durLabel: root.querySelector<HTMLElement>('[data-player-duration]')!,
      modeEl: root.querySelector<HTMLElement>('[data-player-mode]')!,
      toggleBtn: root.querySelector<HTMLButtonElement>('[data-player-action="toggle"]')!,
      videoCleanup: null,
      dragCleanup: null,
    };
    player = P;
    const cam = findCam(recording.channel);
    const camEl = root.querySelector<HTMLElement>('[data-player-cam]')!;
    camEl.textContent = `CAM ${pad2(cam.channel)} · ${cam.name}`;
    updatePlayerWhen(P, null);
    bindPlayerVideo(P);
    bindPlayerDrag(P);
    rootEl.addEventListener('click', onPlayerClick);
    rootEl.addEventListener('mousemove', () => {
      if (player === P) showPlayerUi(P);
    });
    (document.activeElement as HTMLElement | null)?.blur?.();
    void prepareSession(P);
  }

  function cleanupPlayer(): void {
    const P = player;
    if (!P) return;
    player = null;
    clearPlayerTimers(P);
    P.playToken += 1;
    destroyPlayerHls(P);
    try {
      P.videoCleanup?.();
    } catch {
      // ignore
    }
    try {
      P.dragCleanup?.();
    } catch {
      // ignore
    }
    try {
      P.video.pause();
    } catch {
      // ignore
    }
    if (P.sessionId) {
      const id = P.sessionId;
      P.sessionId = null;
      void ctx.client.stopSession(id);
    }
  }

  function exitPlayer(): void {
    const focusIndex = lastPlayedIndex;
    cleanupPlayer();
    view = 'browse';
    renderBrowseShell({ refetch: false, focusIndex });
  }

  // -------------------------------------------------------------------------
  // Keys
  // -------------------------------------------------------------------------
  const removeKeyHandler = ctx.remote.addKeyHandler((key) => {
    if (destroyed || view !== 'player' || !player) return false;
    const P = player;
    if (P.status === 'error') {
      if (key === KEY.ENTER) {
        retryPlayer(P);
        return true;
      }
      return RETRYABLE_KEYS.includes(key as (typeof RETRYABLE_KEYS)[number]);
    }
    if (P.status === 'preparing') {
      return RETRYABLE_KEYS.includes(key as (typeof RETRYABLE_KEYS)[number]);
    }
    // Ready
    showPlayerUi(P);
    if (key === KEY.ENTER || key === KEY.MEDIA_PLAY || key === KEY.MEDIA_PAUSE || key === KEY.MEDIA_PLAY_PAUSE) {
      togglePlay(P);
      return true;
    }
    if (key === KEY.LEFT) {
      seekBy(P, -10);
      return true;
    }
    if (key === KEY.RIGHT) {
      seekBy(P, 10);
      return true;
    }
    if (key === KEY.MEDIA_REWIND) {
      seekBy(P, -30);
      return true;
    }
    if (key === KEY.MEDIA_FAST_FORWARD) {
      seekBy(P, 30);
      return true;
    }
    if (key === KEY.UP || key === KEY.DOWN || key === KEY.CHANNEL_UP || key === KEY.CHANNEL_DOWN) {
      return true;
    }
    return false;
  });

  // -------------------------------------------------------------------------
  // Mount
  // -------------------------------------------------------------------------
  renderBrowseShell({ refetch: true });

  return {
    destroy() {
      destroyed = true;
      loadSeq += 1;
      removeKeyHandler();
      cleanupPlayer();
    },
    onBack() {
      if (view === 'player') {
        exitPlayer();
        return true;
      }
      return false;
    },
  };
}
