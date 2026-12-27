const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/** Local calendar date as YYYY-MM-DD. */
export function toDateStr(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function todayStr(now = new Date()): string {
  return toDateStr(now);
}

/** Parse YYYY-MM-DD as local midnight. */
export function parseDateStr(value: string): Date {
  const m = String(value).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return new Date(NaN);
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 0, 0, 0, 0);
}

export function addDaysStr(dateStr: string, delta: number): string {
  const d = parseDateStr(dateStr);
  if (Number.isNaN(d.getTime())) return dateStr;
  d.setDate(d.getDate() + delta);
  return toDateStr(d);
}

export function diffDays(a: string, b: string): number {
  const da = parseDateStr(a);
  const db = parseDateStr(b);
  if (Number.isNaN(da.getTime()) || Number.isNaN(db.getTime())) return 0;
  return Math.round((da.getTime() - db.getTime()) / 86400000);
}

/** "Today · Sat, 27 Dec" / "Yesterday · Fri, 26 Dec" / "Thu, 25 Dec". */
export function formatDateLong(dateStr: string, now = new Date()): string {
  const d = parseDateStr(dateStr);
  if (Number.isNaN(d.getTime())) return dateStr;
  const delta = diffDays(dateStr, toDateStr(now));
  const label = `${DAYS[d.getDay()]}, ${d.getDate()} ${MONTHS[d.getMonth()]}`;
  if (delta === 0) return `Today · ${label}`;
  if (delta === -1) return `Yesterday · ${label}`;
  if (delta === 1) return `Tomorrow · ${label}`;
  return label;
}

/** "Today" / "Yesterday" / "Fri, 26 Dec". */
export function formatDateShort(dateStr: string, now = new Date()): string {
  const delta = diffDays(dateStr, toDateStr(now));
  if (delta === 0) return 'Today';
  if (delta === -1) return 'Yesterday';
  const d = parseDateStr(dateStr);
  if (Number.isNaN(d.getTime())) return dateStr;
  return `${DAYS[d.getDay()]}, ${d.getDate()} ${MONTHS[d.getMonth()]}`;
}

/** "Sat, 27 Dec · 13:47" style stamp for footers/headers. */
export function formatDateTimeShort(d: Date): string {
  return `${DAYS[d.getDay()]}, ${d.getDate()} ${MONTHS[d.getMonth()]}`;
}

export function formatClock(d: Date): { time: string; date: string } {
  return {
    time: `${pad2(d.getHours())}:${pad2(d.getMinutes())}`,
    date: formatDateTimeShort(d),
  };
}

export function formatDuration(totalSeconds: number): string {
  const s = Math.max(0, Math.round(Number(totalSeconds) || 0));
  if (s < 60) return `${s}s`;
  const hours = Math.floor(s / 3600);
  const minutes = Math.floor((s % 3600) / 60);
  if (hours > 0) return `${hours}h ${pad2(minutes)}m`;
  return `${minutes}m`;
}

/** Media time: 1:02:03 or 4:05. */
export function formatMediaTime(totalSeconds: number): string {
  const value = Number(totalSeconds);
  if (!Number.isFinite(value) || value < 0) return '0:00';
  const s = Math.floor(value);
  const hours = Math.floor(s / 3600);
  const minutes = Math.floor((s % 3600) / 60);
  const seconds = s % 60;
  if (hours > 0) return `${hours}:${pad2(minutes)}:${pad2(seconds)}`;
  return `${minutes}:${pad2(seconds)}`;
}

/** Parse "YYYY-MM-DD HH:MM:SS" from NVR/demo data as local time. */
export function parseNvrLocal(value: string): Date | null {
  const m = String(value || '')
    .trim()
    .match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?/);
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6] || 0), 0);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function formatTimeOfDay(ms: number): string {
  const d = new Date(ms);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** "06:00 – 08:30" with an optional next-day marker. */
export function formatRange(start: string, end: string): string {
  const s = parseNvrLocal(start);
  const e = parseNvrLocal(end);
  if (!s || !e) return `${start} – ${end}`;
  const startText = `${pad2(s.getHours())}:${pad2(s.getMinutes())}`;
  const endText = `${pad2(e.getHours())}:${pad2(e.getMinutes())}`;
  const sameDay = toDateStr(s) === toDateStr(e);
  return `${startText} – ${endText}${sameDay ? '' : ' (+1 day)'}`;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function greetingForHour(hour: number): string {
  if (hour < 5) return 'Good night';
  if (hour < 12) return 'Good morning';
  if (hour < 17) return 'Good afternoon';
  return 'Good evening';
}
