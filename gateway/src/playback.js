import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { Readable } from 'node:stream';
import { formatNvrTime, parseLocalTime } from './nvr.js';
import {
  buildDemoVodPlaylist,
  formatLocal,
  getDemoRecordings,
} from './demo.js';
import { log as writeLog } from './util.js';

const DEMO_MAX_CLIP_SECONDS = 300;

export function mergeRanges(items, gapMs = 90000) {
  const sorted = [...items].sort((a, b) => a.startMs - b.startMs);
  const merged = [];
  for (const item of sorted) {
    const last = merged[merged.length - 1];
    if (last && item.startMs <= last.endMs + gapMs) {
      last.endMs = Math.max(last.endMs, item.endMs);
    } else {
      merged.push({ channel: item.channel, startMs: item.startMs, endMs: item.endMs });
    }
  }
  return merged.map((r) => ({
    channel: r.channel,
    start: formatNvrTime(new Date(r.startMs)),
    end: formatNvrTime(new Date(r.endMs)),
    startMs: r.startMs,
    endMs: r.endMs,
    durationSeconds: Math.round((r.endMs - r.startMs) / 1000),
  }));
}

function rmrf(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // ignore
  }
}

function parsePlaylistState(file) {
  try {
    const text = fs.readFileSync(file, 'utf8');
    const segments = (text.match(/^#EXTINF:/gm) || []).length;
    const ended = /#EXT-X-ENDLIST/.test(text);
    const targetMatch = text.match(/#EXT-X-TARGETDURATION:(\d+)/);
    return { exists: true, segments, ended, targetDuration: targetMatch ? Number(targetMatch[1]) : 4 };
  } catch {
    return { exists: false, segments: 0, ended: false, targetDuration: 4 };
  }
}

export class PlaybackManager {
  constructor({ config, nvr, go2rtc }) {
    this.config = config;
    this.nvr = nvr;
    this.go2rtc = go2rtc;
    this.sessions = new Map();
    this.cacheRoot = path.join(config.dataDir, 'playback-cache');
    this.reaper = setInterval(() => this.reap(), 5000);
    this.reaper.unref?.();
    this._cleanupOldCache();
  }

  _cleanupOldCache() {
    try {
      if (!fs.existsSync(this.cacheRoot)) return;
      const cutoff = Date.now() - 24 * 3600 * 1000;
      for (const name of fs.readdirSync(this.cacheRoot)) {
        const full = path.join(this.cacheRoot, name);
        try {
          const stat = fs.statSync(full);
          if (stat.mtimeMs < cutoff) rmrf(full);
        } catch {
          // ignore
        }
      }
    } catch {
      // ignore
    }
  }

  capabilities() {
    if (this.config.demo) {
      return { supported: true, demo: true, backends: ['demo'], seek: true, maxMinutes: 5 };
    }
    return {
      supported: this.config.playback.mode !== 'off',
      demo: false,
      backends: this.config.playback.mode === 'auto' ? ['loadfile', 'rtsp'] : [this.config.playback.mode],
      seek: this.config.playback.mode !== 'rtsp' && this.config.playback.mode !== 'off',
      maxMinutes: this.config.playback.maxMinutes,
    };
  }

  async listRecordings(channel, date) {
    const ch = Number(channel);
    if (!Number.isInteger(ch) || ch < 1 || ch > this.config.channels) {
      const err = new Error('Invalid channel');
      err.status = 400;
      throw err;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date))) {
      const err = new Error('date must be YYYY-MM-DD');
      err.status = 400;
      throw err;
    }
    if (this.config.demo) {
      const raw = getDemoRecordings(ch, date);
      return { channel: ch, date, source: 'demo', recordings: mergeRanges(raw), partial: false };
    }
    if (this.config.playback.mode === 'off') {
      return { channel: ch, date, source: 'unavailable', recordings: [], partial: true, error: 'Playback is disabled' };
    }
    try {
      const raw = await this.nvr.findRecordings(ch, date);
      return { channel: ch, date, source: 'nvr', recordings: mergeRanges(raw), partial: false };
    } catch (err) {
      writeLog('playback', `Recording listing failed for ch ${ch} on ${date}: ${err.message}`);
      return {
        channel: ch,
        date,
        source: 'nvr',
        recordings: [],
        partial: true,
        error: err.message || 'Could not list recordings',
      };
    }
  }

  _publicSession(session) {
    return {
      id: session.id,
      channel: session.channel,
      start: session.start,
      end: session.end,
      durationSeconds: session.durationSeconds,
      mode: session.mode,
      backend: session.backend,
      status: session.status,
      complete: session.complete,
      playlist: session.status === 'ready' ? session.playlist : null,
      error: session.error || null,
      warning: session.warning || null,
      segmentsReady: session.segmentsReady || 0,
    };
  }

  async createSession({ channel, start, end }) {
    const ch = Number(channel);
    if (!Number.isInteger(ch) || ch < 1 || ch > this.config.channels) {
      const err = new Error('Invalid channel');
      err.status = 400;
      throw err;
    }
    const startDate = parseLocalTime(start);
    const endDate = parseLocalTime(end);
    if (!startDate || !endDate || endDate <= startDate) {
      const err = new Error('Invalid playback window (expected start and end as YYYY-MM-DD HH:MM:SS)');
      err.status = 400;
      throw err;
    }
    const requestedSeconds = Math.round((endDate.getTime() - startDate.getTime()) / 1000);
    if (requestedSeconds < 30) {
      const err = new Error('Playback window is too short');
      err.status = 400;
      throw err;
    }
    if (this.config.playback.mode === 'off' && !this.config.demo) {
      const err = new Error('Playback is disabled on this gateway');
      err.status = 400;
      throw err;
    }
    const id = crypto.randomBytes(9).toString('hex');
    const session = {
      id,
      channel: ch,
      start: formatLocal(startDate),
      end: formatLocal(endDate),
      startMs: startDate.getTime(),
      endMs: endDate.getTime(),
      requestedStart: formatLocal(startDate),
      requestedEnd: formatLocal(endDate),
      mode: 'vod',
      backend: 'demo',
      status: 'preparing',
      complete: false,
      playlist: null,
      dir: null,
      error: null,
      warning: null,
      segmentsReady: 0,
      createdAt: Date.now(),
      lastAccess: Date.now(),
      lastSegmentAt: null,
      ffmpeg: null,
      clipAbort: null,
      clipStream: null,
      go2rtcName: null,
      demoTimer: null,
    };

    if (this.config.demo) {
      const built = buildDemoVodPlaylist(this.config, {
        channel: ch,
        start: session.start,
        end: session.end,
        seed: sessionsSeed(this.sessions.size),
        maxSeconds: DEMO_MAX_CLIP_SECONDS,
      });
      if (!built) {
        const err = new Error('Demo video assets are missing. Run: node scripts/generate-demo-assets.mjs');
        err.status = 503;
        throw err;
      }
      session.mode = 'vod';
      session.backend = 'demo';
      session.status = 'ready';
      session.complete = true;
      session.durationSeconds = built.durationSeconds;
      session.end = formatLocal(new Date(session.startMs + built.durationSeconds * 1000));
      session.demoPlaylist = built.playlist;
      session.playlist = `/api/demo/playback/${id}/index.m3u8`;
      session.segmentsReady = built.durationSeconds;
      this.sessions.set(id, session);
      return this._publicSession(session);
    }

    const maxSeconds = this.config.playback.maxMinutes * 60;
    if (requestedSeconds > maxSeconds) {
      session.endMs = session.startMs + maxSeconds * 1000;
      session.end = formatNvrTime(new Date(session.endMs));
    }
    session.durationSeconds = Math.round((session.endMs - session.startMs) / 1000);
    session.dir = path.join(this.cacheRoot, id);
    fs.mkdirSync(session.dir, { recursive: true, mode: 0o700 });
    this.sessions.set(id, session);

    if (this.config.playback.mode === 'rtsp') {
      try {
        await this._startRtsp(session);
      } catch (err) {
        session.status = 'error';
        session.error = `Could not start RTSP playback: ${err.message}`;
      }
    } else {
      this._startLoadfile(session);
    }
    return this._publicSession(session);
  }

  async getSession(id) {
    const session = this.sessions.get(id);
    if (!session) return null;
    session.lastAccess = Date.now();
    if (session.backend === 'loadfile' && (session.status === 'preparing' || session.status === 'ready')) {
      this._refreshLoadfile(session);
    }
    if (session.status === 'preparing') {
      // Surface early clip failures quickly.
      if (session.backend === 'loadfile' && session.ffmpeg === null && session.error) {
        // fallback already attempted or failed
      }
    }
    return this._publicSession(session);
  }

  _ffmpegBin() {
    return this.config.ffmpeg.binPath || this.config.ffmpeg.bin || 'ffmpeg';
  }

  _startLoadfile(session) {
    const seg = this.config.playback.segmentSeconds;
    const enc = this.config.playback.hwEncoder;
    const videoArgs = enc
      ? ['-c:v', enc, '-b:v', '5M', '-maxrate', '5M', '-bufsize', '10M']
      : ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-maxrate', '5M', '-bufsize', '10M'];
    const args = [
      '-hide_banner',
      '-loglevel', 'warning',
      '-y',
      '-i', 'pipe:0',
      '-map', '0:v:0',
      '-an',
      ...videoArgs,
      '-pix_fmt', 'yuv420p',
      '-force_key_frames', `expr:gte(t,n_forced*${seg})`,
      '-sc_threshold', '0',
      '-f', 'hls',
      '-hls_time', String(seg),
      '-hls_playlist_type', 'event',
      '-hls_flags', 'independent_segments+temp_file',
      '-hls_segment_type', 'mpegts',
      '-hls_segment_filename', path.join(session.dir, 'seg_%05d.ts'),
      path.join(session.dir, 'index.m3u8'),
    ];
    const abort = new AbortController();
    session.clipAbort = abort;
    session.backend = 'loadfile';
    session.mode = 'vod';
    session.status = 'preparing';
    session.playlist = `/api/playback/hls/${session.id}/index.m3u8`;
    session.clipEnded = false;
    session.ffmpegExit = null;
    session.lastSegmentAt = Date.now();
    session.errorLog = '';
    session.fallbackTried = false;

    let child;
    try {
      child = spawn(this._ffmpegBin(), args, { stdio: ['pipe', 'ignore', 'pipe'], env: { ...process.env } });
    } catch (err) {
      this._failOrFallback(session, `Could not start FFmpeg: ${err.message}`);
      return;
    }
    session.ffmpeg = child;
    session.lastSegmentAt = Date.now();

    child.stderr.on('data', (chunk) => {
      const text = chunk.toString('utf8');
      session.errorLog = `${session.errorLog}${text}`.slice(-4000);
    });
    child.stdin.on('error', () => {
      // EPIPE when FFmpeg exits early; handled by exit handler.
    });
    child.on('error', (err) => {
      session.errorLog += `\nspawn error: ${err.message}`;
    });
    child.on('exit', (code, signal) => {
      if (session.ffmpeg !== child) return; // stopped or replaced during fallback
      session.ffmpeg = null;
      session.ffmpegExit = { code, signal };
      session.lastAccess = Date.now();
      this._refreshLoadfile(session);
      if (code === 0 && session.complete) {
        writeLog('playback', `Session ${session.id} (ch ${session.channel}) finished: ${session.segmentsReady} segments`);
        return;
      }
      const pstate = parsePlaylistState(path.join(session.dir, 'index.m3u8'));
      if (pstate.segments > 0) {
        session.warning = `Clip ended early: ${lastLine(session.errorLog) || `ffmpeg exit ${code}`}`;
        session.status = 'ready';
        writeLog('playback', `Session ${session.id} ended early but has ${pstate.segments} segments`);
        return;
      }
      this._failOrFallback(session, lastLine(session.errorLog) || `FFmpeg exited with code ${code}`);
    });

    // Stream raw DAV from the NVR's loadfile.cgi into FFmpeg.
    (async () => {
      try {
        const body = await this.nvr.openClipStream(
          session.channel,
          new Date(session.startMs),
          new Date(session.endMs),
          { signal: abort.signal },
        );
        const nodeStream = Readable.fromWeb(body);
        session.clipStream = nodeStream;
        nodeStream.on('error', (err) => {
          if (!abort.signal.aborted) {
            session.errorLog += `\nclip stream error: ${err.message}`;
            try {
              child.stdin.destroy(err);
            } catch {
              // ignore
            }
          }
        });
        nodeStream.on('end', () => {
          session.clipEnded = true;
        });
        nodeStream.pipe(child.stdin);
      } catch (err) {
        if (!abort.signal.aborted) {
          session.errorLog += `\nclip download error: ${err.message}`;
          try {
            child.stdin.destroy(new Error(err.message));
          } catch {
            // ignore
          }
        }
      }
    })();
  }

  _refreshLoadfile(session) {
    if (!session.dir) return;
    const state = parsePlaylistState(path.join(session.dir, 'index.m3u8'));
    if (state.exists && state.segments > 0) {
      const grew = state.segments > session.segmentsReady;
      session.segmentsReady = state.segments;
      if (grew) session.lastSegmentAt = Date.now();
      session.complete = state.ended;
      if (session.status === 'preparing') {
        session.status = 'ready';
        session.error = null;
        writeLog('playback', `Session ${session.id} (ch ${session.channel}) ready — ${state.segments} segments`);
      }
      if (state.ended) session.complete = true;
    }
    // If clip download ended but ffmpeg is still flushing, that's fine.
  }

  _failOrFallback(session, message) {
    const pstate = session.dir ? parsePlaylistState(path.join(session.dir, 'index.m3u8')) : { segments: 0 };
    if (pstate.segments > 0) {
      session.status = 'ready';
      session.warning = `Clip ended early: ${message}`;
      return;
    }
    const allowFallback =
      this.config.playback.mode === 'auto' && !session.fallbackTried && session.backend === 'loadfile';
    writeLog('playback', `Session ${session.id} loadfile path failed: ${message}${allowFallback ? ' — falling back to RTSP playback' : ''}`);
    if (!allowFallback) {
      session.status = 'error';
      session.error = `Could not prepare the recording: ${message}`;
      return;
    }
    session.fallbackTried = true;
    this._stopClip(session);
    if (session.dir) rmrf(session.dir);
    session.dir = null;
    session.segmentsReady = 0;
    session.errorLog = '';
    this._startRtsp(session, message).catch((err) => {
      session.status = 'error';
      session.error = `Could not prepare the recording: ${err.message}`;
    });
  }

  _stopClip(session) {
    try {
      session.clipAbort?.abort();
    } catch {
      // ignore
    }
    session.clipAbort = null;
    try {
      session.clipStream?.destroy();
    } catch {
      // ignore
    }
    session.clipStream = null;
    const child = session.ffmpeg;
    session.ffmpeg = null;
    if (child && !child.killed) {
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore
      }
    }
  }

  async _startRtsp(session, previousError = '') {
    const name = `pb_${session.id}`;
    const rtspUrl = this.nvr.buildPlaybackRtspUrl(session.channel, new Date(session.startMs), new Date(session.endMs), {
      subtype: this.config.streams.mainType,
    });
    const sources = [`${rtspUrl}#timeout=${this.config.streams.rtspTimeout}#keyframe=play`];
    if (this.config.streams.transcodeH264 !== 'off') {
      sources.push(`ffmpeg:${rtspUrl}#timeout=${this.config.streams.rtspTimeout}#video=h264`);
    }
    await this.go2rtc.addStream(name, sources);
    session.backend = 'rtsp';
    session.mode = 'live';
    session.go2rtcName = name;
    session.playlist = `/api/rtc/stream.m3u8?src=${encodeURIComponent(name)}&mp4&video=h264`;
    session.status = 'ready';
    session.complete = true;
    session.segmentsReady = 0;
    session.durationSeconds = Math.round((session.endMs - session.startMs) / 1000);
    session.warning = previousError
      ? 'Fast clip download is unavailable on this recorder; using compatibility RTSP playback (no scrubbing).'
      : 'Compatibility RTSP playback (no scrubbing).';
    session.error = null;
    writeLog('playback', `Session ${session.id} using RTSP playback via go2rtc stream ${name}`);
  }

  getDemoPlaylist(id) {
    const session = this.sessions.get(id);
    if (!session || session.backend !== 'demo') return null;
    session.lastAccess = Date.now();
    return session.demoPlaylist || null;
  }

  /** Resolve a file inside a loadfile session's HLS directory. */
  getSessionFile(id, relPath) {
    const session = this.sessions.get(id);
    if (!session || !session.dir) return null;
    session.lastAccess = Date.now();
    if (session.backend === 'loadfile') this._refreshLoadfile(session);
    const clean = path.normalize(String(relPath || '')).replace(/^(\.\.(\/|\\|$))+/, '');
    const base = path.resolve(session.dir);
    const target = path.resolve(base, clean);
    if (!target.startsWith(`${base}${path.sep}`) && target !== base) return null;
    if (!fs.existsSync(target)) return null;
    return target;
  }

  async stopSession(id) {
    const session = this.sessions.get(id);
    if (!session) return false;
    this.sessions.delete(id);
    this._stopClip(session);
    if (session.demoTimer) clearTimeout(session.demoTimer);
    if (session.go2rtcName) await this.go2rtc?.deleteStream(session.go2rtcName);
    if (session.dir) rmrf(session.dir);
    return true;
  }

  reap() {
    const now = Date.now();
    const idle = this.config.playback.idleTimeoutMs;
    for (const [id, session] of this.sessions) {
      if (now - session.lastAccess > idle) {
        this.stopSession(id).catch(() => {});
        continue;
      }
      if (session.backend === 'loadfile') {
        this._refreshLoadfile(session);
        if (
          session.status === 'preparing' &&
          session.ffmpeg &&
          now - (session.lastSegmentAt || session.createdAt) > 45000
        ) {
          this._failOrFallback(session, 'Timed out waiting for the first video segment');
        }
      }
    }
  }

  async stopAll() {
    clearInterval(this.reaper);
    const ids = [...this.sessions.keys()];
    await Promise.allSettled(ids.map((id) => this.stopSession(id)));
  }
}

function sessionsSeed(size) {
  return size * 17;
}
function lastLine(text) {
  const lines = String(text || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  return lines.length ? lines[lines.length - 1].slice(0, 240) : '';
}
