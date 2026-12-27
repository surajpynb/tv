import type { AppContext, Bootstrap, StatusPayload } from './types';
import { formatClock } from './format';

export function esc(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const ICONS: Record<string, string> = {
  logo: '<path d="M3 7.5A2.5 2.5 0 0 1 5.5 5h8A2.5 2.5 0 0 1 16 7.5v9a2.5 2.5 0 0 1-2.5 2.5h-8A2.5 2.5 0 0 1 3 16.5z"/><path d="m16 10.2 5-2.7v9l-5-2.7z"/><circle cx="8.5" cy="12" r="2"/>',
  grid: '<rect x="3" y="3" width="7.5" height="7.5" rx="1.6"/><rect x="13.5" y="3" width="7.5" height="7.5" rx="1.6"/><rect x="13.5" y="13.5" width="7.5" height="7.5" rx="1.6"/><rect x="3" y="13.5" width="7.5" height="7.5" rx="1.6"/>',
  film: '<rect x="2.5" y="4" width="19" height="16" rx="2.5"/><path d="M7 4v16M17 4v16M2.5 9h4.5M2.5 15h4.5M17 9h4.5M17 15h4.5"/>',
  sliders: '<path d="M4 6h9M18 6h2M4 12h2M11 12h9M4 18h7M16 18h4"/><circle cx="15.5" cy="6" r="2.2"/><circle cx="8.5" cy="12" r="2.2"/><circle cx="13.5" cy="18" r="2.2"/>',
  chevronLeft: '<path d="m15 18-6-6 6-6"/>',
  chevronRight: '<path d="m9 18 6-6-6-6"/>',
  arrowLeft: '<path d="M19 12H5M12 19l-7-7 7-7"/>',
  play: '<path d="M7 4.5v15l12-7.5z" fill="currentColor" stroke="none"/>',
  pause: '<rect x="6" y="4.5" width="4.2" height="15" rx="1.2" fill="currentColor" stroke="none"/><rect x="13.8" y="4.5" width="4.2" height="15" rx="1.2" fill="currentColor" stroke="none"/>',
  rotateCcw: '<path d="M3 12a9 9 0 1 0 3-6.7M3 3.5v6h6"/>',
  rotateCw: '<path d="M21 12a9 9 0 1 1-3-6.7M21 3.5v6h-6"/>',
  refresh: '<path d="M21 12a9 9 0 1 1-2.64-6.36M21 3v6h-6"/>',
  alert: '<path d="M10.3 3.6 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.6a2 2 0 0 0-3.4 0z"/><path d="M12 9v4M12 17h.01"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>',
  check: '<path d="m4 12.5 5 5L20 6.5"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="2.5"/><path d="M8 3v4M16 3v4M3 10h18"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.5 2"/>',
  expand: '<path d="M8 3H3v5M16 3h5v5M8 21H3v-5M16 21h5v-5"/>',
  logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/>',
  wifiOff: '<path d="m2 2 20 20M8.5 16.5a5 5 0 0 1 7 0M5 12.9a10 10 0 0 1 4.2-2.4M1.6 9.2a15 15 0 0 1 4.2-2.8M10.8 5.1a15 15 0 0 1 11.6 4.1M16.2 12.2a10 10 0 0 1 2.8 1.7M12 20h.01"/>',
  list: '<path d="M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01"/>',
  camera: '<path d="M3 7.5A2.5 2.5 0 0 1 5.5 5h8A2.5 2.5 0 0 1 16 7.5v9a2.5 2.5 0 0 1-2.5 2.5h-8A2.5 2.5 0 0 1 3 16.5z"/><path d="m16 10.2 5-2.7v9l-5-2.7z"/>',
  key: '<circle cx="8" cy="15" r="4"/><path d="m10.8 12.2 8.7-8.7M16 7l3 3M13.5 9.5l3 3"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a15 15 0 0 1 0 18M12 3a15 15 0 0 0 0 18"/>',
  tv: '<rect x="2.5" y="4" width="19" height="12.5" rx="2.2"/><path d="M8 21h8M12 16.5V21"/>',
};

export function icon(name: string, className = ''): string {
  const paths = ICONS[name] || ICONS.info;
  return `<svg class="icon ${className}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
}

export function clockHtml(): string {
  const now = new Date();
  const { time, date } = formatClock(now);
  return `<span class="clock-time">${time}</span><span class="clock-date">${date}</span>`;
}

export type TabId = 'live' | 'playback' | 'settings';

const TABS: { id: TabId; label: string; icon: string }[] = [
  { id: 'live', label: 'Live', icon: 'grid' },
  { id: 'playback', label: 'Playback', icon: 'film' },
  { id: 'settings', label: 'Settings', icon: 'sliders' },
];

export function headerHtml(active: TabId, boot: Bootstrap | null): string {
  const gatewayName = boot?.gateway.name || 'InstaOn TV Gateway';
  const tabs = TABS.map(
    (tab) => `
      <button type="button" class="tab ${tab.id === active ? 'active' : ''}" data-focusable data-tab="${tab.id}" aria-current="${tab.id === active ? 'page' : 'false'}">
        ${icon(tab.icon)}<span>${tab.label}</span>
      </button>`,
  ).join('');
  return `
    <header class="topbar">
      <div class="brand">
        <div class="brand-mark">${icon('logo')}</div>
        <div class="brand-text">
          <div class="brand-name">InstaOn <span>TV</span></div>
          <div class="brand-sub">${esc(gatewayName)}</div>
        </div>
      </div>
      <nav class="tabs" aria-label="Sections">${tabs}</nav>
      <div class="topbar-right">
        <div class="status-pill" data-status-pill></div>
        <div class="clock" data-clock></div>
      </div>
    </header>`;
}

export function bindHeader(root: ParentNode, ctx: AppContext, active: TabId): void {
  root.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tab = btn.dataset.tab as TabId;
      if (tab === active) return;
      if (tab === 'live') ctx.navigate({ name: 'live' });
      else if (tab === 'playback') ctx.navigate({ name: 'playback' });
      else ctx.navigate({ name: 'settings' });
    });
  });
  updateStatusPill(root, ctx);
}

export function statusInfo(
  boot: Bootstrap | null,
  status: StatusPayload | null,
  online: boolean,
): { cls: string; text: string } {
  if (!online) return { cls: 'offline', text: 'Gateway offline' };
  if (!boot) return { cls: 'connecting', text: 'Connecting…' };
  if (boot.demo) return { cls: 'demo', text: 'Demo mode' };
  if (!boot.configured) return { cls: 'warn', text: 'Recorder login needed' };
  const tunnel = status?.tunnel || boot.tunnel;
  const server = status?.streamServer || boot.streamServer;
  if (status?.device?.authError || boot.device?.authError) return { cls: 'warn', text: 'Recorder sign-in failed' };
  if (tunnel?.status === 'online' && server?.status === 'online') {
    return { cls: 'live', text: tunnel.relay ? 'Live · Cloud relay' : 'Live · Connected' };
  }
  if (tunnel?.status === 'online') return { cls: 'connecting', text: 'Starting stream server…' };
  if (tunnel?.status === 'starting') return { cls: 'connecting', text: 'Connecting to recorder…' };
  if (tunnel?.status === 'reconnecting') return { cls: 'warn', text: 'Recorder reconnecting…' };
  if (tunnel?.status === 'error') return { cls: 'danger', text: 'Recorder tunnel error' };
  return { cls: 'connecting', text: 'Starting…' };
}

export function updateStatusPill(root: ParentNode, ctx: AppContext): void {
  const info = statusInfo(ctx.boot, ctx.status, ctx.online);
  root.querySelectorAll<HTMLElement>('[data-status-pill]').forEach((pill) => {
    pill.className = `status-pill ${info.cls}`;
    pill.innerHTML = `<span class="status-dot"></span><span>${esc(info.text)}</span>`;
  });
}

export function spinnerHtml(label = ''): string {
  return `<span class="spinner" aria-hidden="true"></span>${label ? `<span>${esc(label)}</span>` : ''}`;
}

export function updateClocks(root: ParentNode = document): void {
  const { time, date } = formatClock(new Date());
  root.querySelectorAll<HTMLElement>('[data-clock]').forEach((el) => {
    const timeEl = el.querySelector('.clock-time');
    const dateEl = el.querySelector('.clock-date');
    if (timeEl) timeEl.textContent = time;
    if (dateEl) dateEl.textContent = date;
    if (!timeEl && !dateEl) el.innerHTML = `<span class="clock-time">${time}</span><span class="clock-date">${date}</span>`;
  });
}
