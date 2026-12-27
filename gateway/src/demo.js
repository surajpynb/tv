import fs from 'node:fs';
import path from 'node:path';
import { pad2 } from './nvr.js';

/** Synthetic camera layout used only for demo mode (never mixed with real NVR data). */
export const DEMO_CAMERAS = [
  { channel: 1, name: 'Main Gate', floor: 'Floor 1', theme: 'gate', hue: 200, accent: '#38bdf8' },
  { channel: 2, name: 'Parking Entry', floor: 'Floor 1', theme: 'parking', hue: 160, accent: '#34d399' },
  { channel: 3, name: 'Reception Lobby', floor: 'Floor 1', theme: 'lobby', hue: 35, accent: '#fbbf24' },
  { channel: 4, name: 'Living Room', floor: 'Floor 2', theme: 'living', hue: 280, accent: '#a78bfa' },
  { channel: 5, name: 'Kitchen', floor: 'Floor 2', theme: 'kitchen', hue: 12, accent: '#fb7185' },
  { channel: 6, name: 'Lift Lobby', floor: 'Floor 3', theme: 'lift', hue: 190, accent: '#22d3ee' },
  { channel: 7, name: 'East Corridor', floor: 'Floor 3', theme: 'corridor', hue: 225, accent: '#60a5fa' },
  { channel: 8, name: 'West Corridor', floor: 'Floor 4', theme: 'corridor', hue: 250, accent: '#818cf8' },
  { channel: 9, name: 'Lift Lobby', floor: 'Floor 4', theme: 'lift', hue: 180, accent: '#2dd4bf' },
  { channel: 10, name: 'Common Hall', floor: 'Floor 4', theme: 'lobby', hue: 50, accent: '#facc15' },
  { channel: 11, name: 'Terrace', floor: 'Floor 5', theme: 'terrace', hue: 120, accent: '#4ade80' },
  { channel: 12, name: 'Utility Area', floor: 'Floor 5', theme: 'utility', hue: 75, accent: '#a3e635' },
  { channel: 13, name: 'Rooftop', floor: 'Floor 6', theme: 'rooftop', hue: 210, accent: '#7dd3fc' },
  { channel: 14, name: 'Water Tank', floor: 'Floor 6', theme: 'tank', hue: 300, accent: '#e879f9' },
  { channel: 15, name: 'Stairwell Top', floor: 'Floor 6', theme: 'stairs', hue: 30, accent: '#fb923c' },
  { channel: 16, name: 'Service Entry', floor: 'Floor 6', theme: 'service', hue: 0, accent: '#f87171' },
];

export function demoCameraList() {
  return DEMO_CAMERAS.map((cam) => ({
    channel: cam.channel,
    name: cam.name,
    floor: cam.floor,
    accent: cam.accent,
    liveSub: `/api/demo/live/${cam.channel}.m3u8`,
    liveMain: `/api/demo/live/${cam.channel}.m3u8`,
    poster: `/api/demo/poster/${cam.channel}.jpg`,
  }));
}

export function demoManifestPath(config) {
  return path.join(config.demoDir, 'manifest.json');
}

export function readDemoManifest(config) {
  try {
    return JSON.parse(fs.readFileSync(demoManifestPath(config), 'utf8'));
  } catch {
    return null;
  }
}

/** Validate and return the demo segment directory for a channel. */
export function demoChannelInfo(config, channel) {
  const ch = Number(channel);
  if (!Number.isInteger(ch) || ch < 1 || ch > DEMO_CAMERAS.length) return null;
  const manifest = readDemoManifest(config);
  const dir = path.join(config.demoDir, 'segments', String(ch));
  let count = manifest?.channels?.[String(ch)]?.segmentCount;
  if (!count) {
    try {
      count = fs.readdirSync(dir).filter((f) => /^seg_\d{3}\.ts$/.test(f)).length;
    } catch {
      count = 0;
    }
  }
  if (!count) return null;
  return { channel: ch, count, dir, camera: DEMO_CAMERAS[ch - 1], manifest };
}

/** HLS sliding-window playlist for the looping synthetic stream. */
export function buildDemoLivePlaylist(config, channel, nowMs = Date.now()) {
  const info = demoChannelInfo(config, channel);
  if (!info) return null;
  const windowSize = 5;
  const seqNow = Math.floor(nowMs / 1000);
  const firstSeq = seqNow - (windowSize - 1);
  const lines = [
    '#EXTM3U',
    '#EXT-X-VERSION:3',
    '#EXT-X-TARGETDURATION:1',
    `#EXT-X-MEDIA-SEQUENCE:${firstSeq}`,
    '#EXT-X-INDEPENDENT-SEGMENTS',
  ];
  for (let i = 0; i < windowSize; i += 1) {
    const seq = firstSeq + i;
    const segIndex = ((seq % info.count) + info.count) % info.count;
    lines.push('#EXTINF:1.000,');
    lines.push(`/api/demo/seg/${info.channel}/seg_${String(segIndex).padStart(3, '0')}.ts?seq=${seq}`);
  }
  return `${lines.join('\n')}\n`;
}

function parseDateParts(date) {
  const m = String(date).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  return { y: Number(m[1]), mo: Number(m[2]) - 1, d: Number(m[3]) };
}

const RECORDING_PATTERNS = [
  [
    [6 * 60, 10 * 60],
    [12 * 60, 14 * 60 + 30],
    [18 * 60, 23 * 60 + 30],
  ],
  [
    [0, 5 * 60],
    [9 * 60, 11 * 60 + 30],
    [15 * 60, 22 * 60],
  ],
  [
    [7 * 60, 9 * 60],
    [11 * 60, 13 * 60],
    [16 * 60, 21 * 60],
    [21 * 60 + 30, 23 * 60],
  ],
  [
    [5 * 60 + 30, 8 * 60 + 30],
    [13 * 60, 17 * 60],
    [19 * 60, 23 * 60 + 45],
  ],
];

/** Deterministic synthetic recording blocks for the demo player. */
export function getDemoRecordings(channel, date, now = new Date()) {
  const parts = parseDateParts(date);
  if (!parts) return [];
  const dayStart = new Date(parts.y, parts.mo, parts.d, 0, 0, 0, 0);
  const dayEnd = new Date(parts.y, parts.mo, parts.d, 23, 59, 59, 0);
  const nowMs = now.getTime();
  if (dayStart.getTime() > nowMs) return [];
  const sevenDaysAgo = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 7, 0, 0, 0, 0).getTime();
  if (dayStart.getTime() < sevenDaysAgo) return [];
  const patternIndex = ((Number(channel) - 1) * 3 + parts.d) % RECORDING_PATTERNS.length;
  const pattern = RECORDING_PATTERNS[patternIndex];
  const results = [];
  for (const [startMin, endMin] of pattern) {
    let start = new Date(parts.y, parts.mo, parts.d, 0, startMin, 0, 0);
    let end = new Date(parts.y, parts.mo, parts.d, 0, endMin, 0, 0);
    // Small deterministic jitter so feeds differ by channel.
    const offset = ((Number(channel) * 7) % 11) - 5;
    start = new Date(start.getTime() + offset * 60 * 1000);
    if (end.getTime() > dayEnd.getTime()) end = dayEnd;
    if (start.getTime() >= nowMs) continue;
    if (end.getTime() > nowMs) end = new Date(nowMs);
    const endFloored = new Date(Math.floor(end.getTime() / 60000) * 60000);
    if (endFloored.getTime() - start.getTime() < 5 * 60000) continue;
    results.push({
      channel: Number(channel),
      start: formatLocal(start),
      end: formatLocal(endFloored),
      startMs: start.getTime(),
      endMs: endFloored.getTime(),
    });
  }
  return results;
}

export function formatLocal(d) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

/**
 * Demo VOD playlist: a finite, seekable clip built from looping synthetic segments.
 * Returns { playlist, durationSeconds, segmentCount }.
 */
export function buildDemoVodPlaylist(config, { channel, start, end, seed = 0, maxSeconds = 300 }) {
  const info = demoChannelInfo(config, channel);
  if (!info) return null;
  const startMs = new Date(String(start).replace(' ', 'T')).getTime();
  const endMs = new Date(String(end).replace(' ', 'T')).getTime();
  let duration = Math.round((endMs - startMs) / 1000);
  if (!Number.isFinite(duration) || duration <= 0) duration = 300;
  duration = Math.min(Math.max(30, duration), maxSeconds);
  const startOffset = ((Math.floor(startMs / 60000) + Number(seed)) % info.count + info.count) % info.count;
  const lines = [
    '#EXTM3U',
    '#EXT-X-VERSION:3',
    '#EXT-X-TARGETDURATION:1',
    '#EXT-X-MEDIA-SEQUENCE:0',
    '#EXT-X-PLAYLIST-TYPE:VOD',
    '#EXT-X-INDEPENDENT-SEGMENTS',
  ];
  for (let i = 0; i < duration; i += 1) {
    const segIndex = (startOffset + i) % info.count;
    lines.push('#EXTINF:1.000,');
    lines.push(`/api/demo/seg/${info.channel}/seg_${String(segIndex).padStart(3, '0')}.ts`);
  }
  lines.push('#EXT-X-ENDLIST');
  return { playlist: `${lines.join('\n')}\n`, durationSeconds: duration };
}
