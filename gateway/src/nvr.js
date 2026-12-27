import { digestFetch } from './digest.js';

export function encodeQuery(params = {}) {
  const parts = [];
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null) continue;
    if (Array.isArray(value)) {
      for (const item of value) parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(item))}`);
    } else {
      parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`);
    }
  }
  return parts.join('&');
}

export function pad2(n) {
  return String(n).padStart(2, '0');
}

/** Format a Date in local time as the NVR expects: YYYY-MM-DD HH:MM:SS */
export function formatNvrTime(date) {
  const d = date instanceof Date ? date : new Date(date);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

/** Format a Date as YYYY-MM-DD in local time. */
export function formatDate(date) {
  const d = date instanceof Date ? date : new Date(date);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** Parse local wall-clock time ("YYYY-MM-DD HH:mm[:ss]" or ISO without zone). */
export function parseLocalTime(value) {
  if (value instanceof Date) return value;
  const m = String(value)
    .trim()
    .match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?/);
  if (!m) return null;
  const date = new Date(
    Number(m[1]),
    Number(m[2]) - 1,
    Number(m[3]),
    Number(m[4]),
    Number(m[5]),
    Number(m[6] || 0),
    0,
  );
  return Number.isNaN(date.getTime()) ? null : date;
}

/** Parse lines like `table.ChannelTitle[0].Name=Gate` or `key=value` into objects. */
export function parseKeyValues(text) {
  const out = {};
  for (const line of String(text || '').split(/\r?\n/)) {
    const idx = line.indexOf('=');
    if (idx <= 0) continue;
    out[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
  }
  return out;
}

export function parseChannelTitles(text, channelCount = 16) {
  const titles = new Array(channelCount).fill(null);
  const re = /(?:table\.)?ChannelTitle\[(\d+)\]\.Name=(.*)$/;
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    const match = line.match(re);
    if (!match) continue;
    const idx = Number(match[1]);
    if (idx < 0 || idx >= channelCount) continue;
    let name = match[2].trim();
    try {
      if (/%[0-9A-Fa-f]{2}/.test(name)) name = decodeURIComponent(name);
    } catch {
      // keep raw
    }
    titles[idx] = name;
  }
  return titles;
}

/** Parse mediaFileFind.cgi `findNextFile` responses. */
export function parseMediaFileList(text) {
  const files = [];
  let current = null;
  let currentIndex = -1;
  let found = null;
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const foundMatch = line.match(/^found=(\d+)$/);
    if (foundMatch) {
      found = Number(foundMatch[1]);
      continue;
    }
    const itemMatch = line.match(/^items\[(\d+)\]\.([^=]+)=(.*)$/);
    if (!itemMatch) continue;
    const idx = Number(itemMatch[1]);
    const key = itemMatch[2];
    const value = itemMatch[3];
    if (idx !== currentIndex) {
      current = {};
      currentIndex = idx;
      files.push(current);
    }
    current[key] = value;
  }
  return { found: found ?? files.length, files };
}

export class NvrError extends Error {
  constructor(message, code = 'NVR_ERROR') {
    super(message);
    this.name = 'NvrError';
    this.code = code;
  }
}

export class NvrClient {
  constructor(config) {
    this.config = config;
    this.channelCount = config.channels;
  }

  get rtspBaseUrl() {
    const c = this.config;
    if (c.tunnelMode === 'lan') {
      if (!c.nvr.host) throw new NvrError('NVR_HOST is required when TUNNEL_MODE=lan', 'CONFIG');
      return `rtsp://${c.nvr.host}:${c.nvr.rtspPort}`;
    }
    return `rtsp://${c.tunnel.host}:${c.tunnel.rtspLocalPort}`;
  }

  get baseUrl() {
    const c = this.config;
    if (c.tunnelMode === 'lan') {
      if (!c.nvr.host) throw new NvrError('NVR_HOST is required when TUNNEL_MODE=lan', 'CONFIG');
      return `http://${c.nvr.host}:${c.nvr.httpPort}`;
    }
    return `http://${c.tunnel.host}:${c.tunnel.httpLocalPort}`;
  }

  _url(pathname, params) {
    const qs = params ? encodeQuery(params) : '';
    return `${this.baseUrl}${pathname}${qs ? `?${qs}` : ''}`;
  }

  async requestText(pathname, params, { timeoutMs = 12000, signal } = {}) {
    const url = this._url(pathname, params);
    let res;
    try {
      res = await digestFetch(url, {
        username: this.config.nvr.username,
        password: this.config.nvr.password,
        timeoutMs,
        signal,
      });
    } catch (err) {
      if (err.code === 'AUTH_FAILED') throw new NvrError('NVR rejected the username or password', 'AUTH_FAILED');
      throw new NvrError(`NVR request failed: ${err.message}`, 'UNREACHABLE');
    }
    const text = await res.text();
    if (!res.ok) {
      throw new NvrError(`NVR returned HTTP ${res.status} for ${pathname}${text ? `: ${text.slice(0, 120)}` : ''}`, 'HTTP_ERROR');
    }
    return text;
  }

  async getDeviceIdentity() {
    const [typeRes, versionRes, serialRes] = await Promise.allSettled([
      this.requestText('/cgi-bin/magicBox.cgi', { action: 'getDeviceType' }, { timeoutMs: 7000 }),
      this.requestText('/cgi-bin/magicBox.cgi', { action: 'getSoftwareVersion' }, { timeoutMs: 7000 }),
      this.requestText('/cgi-bin/magicBox.cgi', { action: 'getSerialNo' }, { timeoutMs: 7000 }),
    ]);
    const all = [typeRes, versionRes, serialRes];
    if (all.every((r) => r.status === 'rejected')) {
      const authError = all.find((r) => r.reason?.code === 'AUTH_FAILED');
      if (authError) throw authError.reason;
    }
    const pick = (result) => {
      if (result.status !== 'fulfilled') return null;
      const kv = parseKeyValues(result.value);
      return kv.type || kv.version || kv.serialNo || result.value.trim().split(/\r?\n/)[0] || null;
    };
    return {
      deviceType: pick(typeRes),
      firmware: pick(versionRes),
      serial: pick(serialRes),
    };
  }

  async getChannelTitles() {
    const text = await this.requestText(
      '/cgi-bin/configManager.cgi',
      { action: 'getConfig', name: 'ChannelTitle' },
      { timeoutMs: 9000 },
    );
    return parseChannelTitles(text, this.channelCount);
  }

  /**
   * List files for a channel on a local calendar day.
   * mediaFileFind uses 0-based channels; cameras in the UI and URLs are 1-based.
   */
  async findRecordings(channel, date) {
    const start = parseLocalTime(`${date} 00:00:00`);
    if (!start) throw new NvrError(`Invalid date: ${date}`, 'BAD_INPUT');
    const end = new Date(start.getTime() + 24 * 3600 * 1000);
    let objectId = null;
    const cleanup = async () => {
      if (!objectId) return;
      const obj = objectId;
      objectId = null;
      await this.requestText('/cgi-bin/mediaFileFind.cgi', { action: 'close', object: obj }, { timeoutMs: 4000 }).catch(() => {});
      await this.requestText('/cgi-bin/mediaFileFind.cgi', { action: 'destroy', object: obj }, { timeoutMs: 4000 }).catch(() => {});
    };
    try {
      const created = await this.requestText('/cgi-bin/mediaFileFind.cgi', { action: 'factory.create' }, { timeoutMs: 8000 });
      const idMatch = created.match(/result=(\d+)/);
      if (!idMatch) throw new NvrError(`Unexpected mediaFileFind response: ${created.slice(0, 100)}`, 'BAD_RESPONSE');
      objectId = idMatch[1];
      const query = {
        action: 'findFile',
        object: objectId,
        'condition.Channel': Math.max(0, channel - 1),
        'condition.StartTime': formatNvrTime(start),
        'condition.EndTime': formatNvrTime(end),
        'condition.Types[0]': 'dav',
      };
      const findRes = await this.requestText('/cgi-bin/mediaFileFind.cgi', query, { timeoutMs: 10000 });
      if (!/^OK\b/i.test(findRes.trim()) && !/found=/i.test(findRes)) {
        throw new NvrError(`mediaFileFind rejected the query: ${findRes.slice(0, 100)}`, 'BAD_RESPONSE');
      }
      const files = [];
      for (let page = 0; page < 40; page += 1) {
        const text = await this.requestText(
          '/cgi-bin/mediaFileFind.cgi',
          { action: 'findNextFile', object: objectId, count: 100 },
          { timeoutMs: 12000 },
        );
        const parsed = parseMediaFileList(text);
        if (parsed.files.length === 0) break;
        for (const file of parsed.files) {
          const s = parseLocalTime(file.StartTime);
          const e = parseLocalTime(file.EndTime);
          if (!s || !e || e <= s) continue;
          files.push({
            channel,
            start: formatNvrTime(s),
            end: formatNvrTime(e),
            startMs: s.getTime(),
            endMs: e.getTime(),
            path: file.FilePath || file.Path || '',
            type: file.Type || 'dav',
            size: Number.parseInt(file.Length || file.FileLength || '0', 10) || 0,
          });
        }
        if (parsed.files.length < 100) break;
      }
      return files;
    } catch (err) {
      if (err instanceof NvrError) throw err;
      throw new NvrError(`Could not list recordings: ${err.message}`, 'LIST_FAILED');
    } finally {
      await cleanup();
    }
  }

  /** Open a raw DAV download stream for a time range (the fast playback path). */
  async openClipStream(channel, startTime, endTime, { signal } = {}) {
    const params = {
      action: 'startLoad',
      channel,
      startTime: formatNvrTime(startTime),
      endTime: formatNvrTime(endTime),
    };
    const url = this._url('/cgi-bin/loadfile.cgi', params);
    const res = await digestFetch(url, {
      username: this.config.nvr.username,
      password: this.config.nvr.password,
      timeoutMs: 30000,
      signal,
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      const err = new NvrError(
        `Clip download returned HTTP ${res.status}${body ? `: ${body.slice(0, 100)}` : ''}`,
        res.status === 401 ? 'AUTH_FAILED' : 'HTTP_ERROR',
      );
      throw err;
    }
    if (!res.body) throw new NvrError('Clip download returned an empty response', 'EMPTY');
    return res.body;
  }

  /** RTSP URL for recorded playback (Dahua/CP Plus compatible firmware). */
  buildPlaybackRtspUrl(channel, startTime, endTime, { subtype = 0 } = {}) {
    const start = startTime instanceof Date ? startTime : parseLocalTime(startTime);
    const end = endTime instanceof Date ? endTime : parseLocalTime(endTime);
    const fmt = (d) =>
      `${d.getFullYear()}_${pad2(d.getMonth() + 1)}_${pad2(d.getDate())}_${pad2(d.getHours())}_${pad2(d.getMinutes())}_${pad2(d.getSeconds())}`;
    const user = encodeURIComponent(this.config.nvr.rtspUsername || this.config.nvr.username);
    const pass = encodeURIComponent(this.config.nvr.rtspPassword || this.config.nvr.password);
    const base = this.rtspBaseUrl.replace(/^rtsp:\/\//, '');
    return `rtsp://${user}:${pass}@${base}/cam/playback?channel=${channel}&subtype=${subtype}&starttime=${fmt(start)}&endtime=${fmt(end)}`;
  }

  /** RTSP URL for a live channel (main or sub stream). */
  buildLiveRtspUrl(channel, subtype) {
    const user = encodeURIComponent(this.config.nvr.rtspUsername || this.config.nvr.username);
    const pass = encodeURIComponent(this.config.nvr.rtspPassword || this.config.nvr.password);
    const base = this.rtspBaseUrl.replace(/^rtsp:\/\//, '');
    return `rtsp://${user}:${pass}@${base}/cam/realmonitor?channel=${channel}&subtype=${subtype}`;
  }
}
