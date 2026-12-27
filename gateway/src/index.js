#!/usr/bin/env node
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { APP_VERSION, REPO_ROOT, loadConfig, resolveExecutable } from './config.js';
import { log as writeLog } from './util.js';
import { Store, normalizePairingCode, tokensEqual } from './store.js';
import { PairingGuard, extractToken } from './auth.js';
import { TunnelManager } from './tunnel.js';
import { Go2rtcManager, liveHlsPath } from './go2rtc.js';
import { NvrClient } from './nvr.js';
import { PlaybackManager } from './playback.js';
import {
  buildDemoLivePlaylist,
  demoCameraList,
  demoChannelInfo,
} from './demo.js';

const APP_DIST = path.join(REPO_ROOT, 'app', 'dist');

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET,POST,PUT,DELETE,OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-Gateway-Token, Range',
  'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Content-Type',
  'Access-Control-Max-Age': '600',
};

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
  '.m3u8': 'application/vnd.apple.mpegurl',
  '.ts': 'video/mp2t',
  '.m4s': 'video/iso.segment',
  '.mp4': 'video/mp4',
};

class HttpError extends Error {
  constructor(status, message, code = 'ERROR') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function sendJson(res, status, payload, extraHeaders = {}) {
  if (res.writableEnded) return;
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    ...CORS_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
    ...extraHeaders,
  });
  res.end(body);
}

function sendText(res, status, text, contentType = 'text/plain; charset=utf-8', extraHeaders = {}) {
  if (res.writableEnded) return;
  res.writeHead(status, {
    ...CORS_HEADERS,
    'Content-Type': contentType,
    'Content-Length': Buffer.byteLength(text),
    ...extraHeaders,
  });
  res.end(text);
}

function readJsonBody(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let done = false;
    const chunks = [];
    req.on('data', (chunk) => {
      if (done) return;
      size += chunk.length;
      if (size > limit) {
        done = true;
        reject(new HttpError(413, 'Request body is too large', 'TOO_LARGE'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      if (!chunks.length) return resolve({});
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        resolve(parsed && typeof parsed === 'object' ? parsed : {});
      } catch {
        reject(new HttpError(400, 'Request body is not valid JSON', 'BAD_JSON'));
      }
    });
    req.on('error', (err) => {
      if (done) return;
      done = true;
      reject(err);
    });
  });
}

function sendFileStream(res, filePath, { cacheControl = 'no-store', contentType, method = 'GET' } = {}) {
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return false;
  }
  if (!stat.isFile()) return false;
  res.writeHead(200, {
    ...CORS_HEADERS,
    'Content-Type': contentType || MIME_TYPES[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
    'Content-Length': stat.size,
    'Cache-Control': cacheControl,
  });
  if (method === 'HEAD') {
    res.end();
    return true;
  }
  const stream = fs.createReadStream(filePath);
  stream.on('error', () => {
    if (!res.writableEnded) res.destroy();
  });
  stream.pipe(res);
  return true;
}

export function lanAddresses() {
  const out = [];
  const ifaces = os.networkInterfaces();
  for (const list of Object.values(ifaces)) {
    for (const addr of list || []) {
      if (addr.family === 'IPv4' && !addr.internal) out.push(addr.address);
    }
  }
  return out;
}

/**
 * The address used for pairing rate limits. Behind a trusted reverse proxy
 * (TRUST_PROXY=1) the proxy appends the real client address to X-Forwarded-For,
 * so the right-most entry is the one to trust.
 */
export function clientIp(req, trustProxy = false) {
  if (trustProxy) {
    const header = req.headers['x-forwarded-for'];
    const raw = Array.isArray(header) ? header.join(',') : header;
    if (raw) {
      const parts = String(raw).split(',').map((part) => part.trim()).filter(Boolean);
      if (parts.length) return parts[parts.length - 1];
    }
  }
  return req.socket.remoteAddress || 'unknown';
}

function isConfigured(config) {
  if (config.demo) return true;
  if (!config.nvr.password) return false;
  if (config.tunnelMode === 'lan' && !config.nvr.host) return false;
  return true;
}

async function main() {
  const config = loadConfig();
  fs.mkdirSync(config.dataDir, { recursive: true, mode: 0o700 });

  const store = new Store(config);
  store.init();

  const guard = new PairingGuard();
  const nvr = new NvrClient(config);
  const tunnel = new TunnelManager(config);
  const go2rtc = new Go2rtcManager(config);
  const playback = new PlaybackManager({ config, nvr, go2rtc });

  const binaries = {
    go2rtc: fs.existsSync(config.go2rtc.bin),
    dhFwd: config.tunnelMode === 'lan' || fs.existsSync(config.dhFwd.bin),
    ffmpeg: Boolean(resolveExecutable(config.ffmpeg.bin)),
  };
  if (!config.demo && config.playback.hwEncoder) binaries.ffmpeg = true;

  const deviceInfo = {
    deviceType: null,
    firmware: null,
    serial: null,
    authError: null,
    checkedAt: null,
  };
  let nvrTitles = new Array(config.channels).fill(null);
  let metadataInflight = null;

  function cameraList() {
    if (config.demo) {
      return demoCameraList().map((cam) => {
        const override = store.overrideFor(cam.channel);
        return {
          ...cam,
          name: override?.name || cam.name,
          floor: override?.floor || cam.floor,
          source: 'demo',
          hasOverride: Boolean(override),
        };
      });
    }
    const list = [];
    for (let ch = 1; ch <= config.channels; ch += 1) {
      const override = store.overrideFor(ch);
      const title = nvrTitles[ch - 1];
      list.push({
        channel: ch,
        name: override?.name || (title && !/^ipc(amera)?$/i.test(title) ? title : '') || `Camera ${ch}`,
        floor: override?.floor || '',
        liveSub: liveHlsPath(ch, 'sub'),
        liveMain: liveHlsPath(ch, 'main'),
        poster: null,
        source: 'nvr',
        hasOverride: Boolean(override),
      });
    }
    return list;
  }

  function tunnelSnapshot() {
    if (config.demo) {
      return { mode: 'demo', status: 'online', detail: 'Built-in synthetic demo streams', relay: false, instaonId: '' };
    }
    return tunnel.snapshot();
  }

  function streamServerSnapshot() {
    if (config.demo) return { status: 'online', detail: 'Demo mode (no stream server needed)' };
    return go2rtc.snapshot();
  }

  function warnings() {
    const list = [];
    if (config.demo) return list;
    if (!config.nvr.password) {
      list.push(
        'NVR_PASSWORD is not set in gateway/.env. Live view and playback cannot connect to the recorder until the login password is added and the gateway is restarted.',
      );
    }
    if (config.tunnelMode === 'lan' && !config.nvr.host) {
      list.push('TUNNEL_MODE=lan requires NVR_HOST in gateway/.env.');
    }
    if (!binaries.go2rtc) list.push('go2rtc binary is missing. Run: npm run setup');
    if (!binaries.dhFwd) list.push('dh-fwd binary is missing. Run: npm run setup');
    if (!binaries.ffmpeg && config.playback.mode !== 'off') {
      list.push('FFmpeg was not found. Recorded playback needs FFmpeg installed (brew install ffmpeg).');
    }
    return list;
  }

  function statusPayload() {
    return {
      version: APP_VERSION,
      time: new Date().toISOString(),
      demo: config.demo,
      configured: isConfigured(config),
      tunnel: tunnelSnapshot(),
      streamServer: streamServerSnapshot(),
      device: deviceInfo,
      warnings: warnings(),
    };
  }

  function bootstrapPayload() {
    return {
      version: APP_VERSION,
      time: new Date().toISOString(),
      demo: config.demo,
      configured: isConfigured(config),
      gateway: { id: store.gatewayId, name: config.gatewayName, hostname: os.hostname() },
      tunnel: tunnelSnapshot(),
      streamServer: streamServerSnapshot(),
      device: deviceInfo,
      warnings: warnings(),
      channels: config.channels,
      cameras: cameraList(),
      playback: {
        ...playback.capabilities(),
        retentionDays: config.playback.retentionDays,
        idleTimeoutMs: config.playback.idleTimeoutMs,
      },
    };
  }

  async function refreshNvrMetadata() {
    if (config.demo) return;
    if (metadataInflight) return metadataInflight;
    metadataInflight = (async () => {
      try {
        const [identity, titles] = await Promise.allSettled([
          nvr.getDeviceIdentity(),
          nvr.getChannelTitles(),
        ]);
        if (identity.status === 'fulfilled') {
          deviceInfo.deviceType = identity.value.deviceType || deviceInfo.deviceType;
          deviceInfo.firmware = identity.value.firmware || deviceInfo.firmware;
          deviceInfo.serial = identity.value.serial || deviceInfo.serial;
          deviceInfo.authError = null;
          deviceInfo.checkedAt = new Date().toISOString();
          writeLog(
            'nvr',
            `Recorder identified: ${deviceInfo.deviceType || 'unknown model'} firmware ${deviceInfo.firmware || 'unknown'}`,
          );
        } else {
          const err = identity.reason;
          if (err?.code === 'AUTH_FAILED') deviceInfo.authError = 'Recorder rejected the username or password';
          writeLog('nvr', `Could not read recorder identity: ${err?.message || err}`);
        }
        if (titles.status === 'fulfilled') {
          nvrTitles = titles.value;
          const named = nvrTitles.filter(Boolean).length;
          if (named) writeLog('nvr', `Loaded ${named} channel title(s) from the recorder`);
        } else if (titles.reason?.code === 'AUTH_FAILED') {
          deviceInfo.authError = 'Recorder rejected the username or password';
        }
      } finally {
        metadataInflight = null;
      }
    })();
    return metadataInflight;
  }

  tunnel.on('status', (snap) => {
    if (snap.status === 'online') {
      setTimeout(() => {
        refreshNvrMetadata().catch(() => {});
      }, 250).unref?.();
    }
  });

  if (!config.demo) {
    tunnel.start();
    if (binaries.go2rtc) go2rtc.start();
    else writeLog('go2rtc', `Binary missing at ${config.go2rtc.bin}; live streaming disabled until npm run setup`);
  }

  // ---------------------------------------------------------------------
  // Demo streaming routes
  // ---------------------------------------------------------------------
  function handleDemoApi(req, res, url) {
    const { pathname } = url;
    if (req.method !== 'GET' && req.method !== 'HEAD') return false;

    let m = pathname.match(/^\/api\/demo\/live\/(\d{1,2})\.m3u8$/);
    if (m) {
      const channel = Number(m[1]);
      const playlist = buildDemoLivePlaylist(config, channel);
      if (!playlist) {
        throw new HttpError(503, 'Demo video assets are missing. Run: node scripts/generate-demo-assets.mjs', 'DEMO_MISSING');
      }
      sendText(res, 200, playlist, 'application/vnd.apple.mpegurl', { 'Cache-Control': 'no-store' });
      return true;
    }

    m = pathname.match(/^\/api\/demo\/seg\/(\d{1,2})\/(seg_\d{3}\.ts)$/);
    if (m) {
      const channel = Number(m[1]);
      const info = demoChannelInfo(config, channel);
      if (!info) throw new HttpError(404, 'Unknown demo channel', 'NOT_FOUND');
      const file = path.join(info.dir, m[2]);
      const ok = sendFileStream(res, file, {
        cacheControl: 'private, max-age=3600',
        contentType: 'video/mp2t',
        method: req.method,
      });
      if (!ok) throw new HttpError(404, 'Demo segment not found', 'NOT_FOUND');
      return true;
    }

    m = pathname.match(/^\/api\/demo\/poster\/(\d{1,2})\.jpg$/);
    if (m) {
      const channel = Number(m[1]);
      if (!demoChannelInfo(config, channel)) throw new HttpError(404, 'Unknown demo channel', 'NOT_FOUND');
      const file = path.join(config.demoDir, 'posters', `${channel}.jpg`);
      const ok = sendFileStream(res, file, {
        cacheControl: 'private, max-age=3600',
        contentType: 'image/jpeg',
        method: req.method,
      });
      if (!ok) throw new HttpError(404, 'Demo poster not found', 'NOT_FOUND');
      return true;
    }

    m = pathname.match(/^\/api\/demo\/playback\/([a-f0-9]{4,40})\/index\.m3u8$/);
    if (m) {
      const playlist = playback.getDemoPlaylist(m[1]);
      if (!playlist) throw new HttpError(404, 'Demo playback session not found', 'NOT_FOUND');
      sendText(res, 200, playlist, 'application/vnd.apple.mpegurl', { 'Cache-Control': 'private, max-age=3600' });
      return true;
    }

    return false;
  }

  // ---------------------------------------------------------------------
  // go2rtc HLS reverse proxy
  // ---------------------------------------------------------------------
  async function proxyRtc(req, res, url) {
    const rest = url.pathname.slice('/api/rtc/'.length);
    if (rest.includes('..') || !(rest === 'stream.m3u8' || rest.startsWith('hls/'))) {
      throw new HttpError(404, 'Unknown stream endpoint', 'NOT_FOUND');
    }
    if (!config.demo) {
      if (tunnelSnapshot().status !== 'online') {
        throw new HttpError(503, 'Recorder tunnel is reconnecting. The stream will resume automatically.', 'TUNNEL_OFFLINE');
      }
      if (go2rtc.status !== 'online') {
        throw new HttpError(503, 'Stream server is not ready yet.', 'STREAM_SERVER_OFFLINE');
      }
    }
    const forward = new URLSearchParams(url.searchParams);
    forward.delete('token');
    const qs = forward.toString();
    const target = `http://127.0.0.1:${config.go2rtc.apiPort}/api/${rest}${qs ? `?${qs}` : ''}`;

    const controller = new AbortController();
    let timedOut = false;
    const connectTimer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, 20000);
    const onClose = () => {
      if (!res.writableEnded) controller.abort();
    };
    res.on('close', onClose);

    let upstream;
    try {
      upstream = await fetch(target, { method: req.method === 'HEAD' ? 'HEAD' : 'GET', signal: controller.signal });
    } catch (err) {
      clearTimeout(connectTimer);
      res.off('close', onClose);
      if (timedOut) throw new HttpError(504, 'Stream server did not respond in time', 'STREAM_TIMEOUT');
      throw new HttpError(502, 'Stream server is unavailable', 'STREAM_SERVER_OFFLINE');
    }
    clearTimeout(connectTimer);

    const contentType = upstream.headers.get('content-type') || '';
    if (/mpegurl/i.test(contentType)) {
      let text = await upstream.text().catch(() => '');
      text = text.replace(/(^|[="'(,\s])\/api\//gm, '$1/api/rtc/');
      res.off('close', onClose);
      if (res.writableEnded) return;
      res.writeHead(upstream.status === 200 ? 200 : upstream.status, {
        ...CORS_HEADERS,
        'Content-Type': 'application/vnd.apple.mpegurl',
        'Cache-Control': 'no-store',
        'Content-Length': Buffer.byteLength(text),
      });
      res.end(text);
      return;
    }

    if (!upstream.body) {
      res.off('close', onClose);
      if (!res.writableEnded) {
        res.writeHead(upstream.status, { ...CORS_HEADERS, 'Content-Type': contentType || 'application/octet-stream' });
        res.end();
      }
      return;
    }
    if (res.writableEnded) {
      await upstream.body.cancel().catch(() => {});
      return;
    }
    const headers = {
      ...CORS_HEADERS,
      'Content-Type': contentType || 'application/octet-stream',
      'Cache-Control': 'no-store',
    };
    const length = upstream.headers.get('content-length');
    if (length && upstream.ok) headers['Content-Length'] = length;
    res.writeHead(upstream.status, headers);
    if (req.method === 'HEAD') {
      await upstream.body.cancel().catch(() => {});
      res.end();
      return;
    }
    const body = Readable.fromWeb(upstream.body);
    body.on('error', () => {
      if (!res.writableEnded) res.destroy();
    });
    res.on('close', () => {
      body.destroy();
    });
    body.pipe(res);
  }

  // ---------------------------------------------------------------------
  // API router (authenticated)
  // ---------------------------------------------------------------------
  async function handleApi(req, res, url) {
    const { pathname } = url;
    const method = req.method || 'GET';

    if (method === 'GET' && pathname === '/api/health') {
      sendJson(res, 200, {
        ok: true,
        name: config.gatewayName,
        version: APP_VERSION,
        demo: config.demo,
        configured: isConfigured(config),
        time: new Date().toISOString(),
      });
      return;
    }

    if (method === 'POST' && pathname === '/api/pair') {
      if (!config.auth.pairingEnabled) {
        sendJson(res, 403, { error: 'Pairing is disabled on this gateway.', code: 'PAIRING_DISABLED' });
        return;
      }
      const ip = clientIp(req, config.trustProxy);
      const limit = guard.check(ip);
      if (!limit.allowed) {
        sendJson(
          res,
          429,
          { error: `Too many attempts. Try again in ${limit.retryAfterSeconds}s.`, code: 'RATE_LIMITED' },
          { 'Retry-After': String(limit.retryAfterSeconds) },
        );
        return;
      }
      const body = await readJsonBody(req);
      const code = normalizePairingCode(body.code);
      if (!code || !tokensEqual(code, store.pairingCode)) {
        const remaining = guard.fail(ip);
        const error =
          remaining > 0
            ? `Incorrect pairing code. ${remaining} attempt${remaining === 1 ? '' : 's'} left.`
            : 'Too many incorrect attempts. Try again in 5 minutes.';
        sendJson(res, 401, { error, code: 'BAD_PAIRING_CODE' });
        return;
      }
      guard.success(ip);
      writeLog('pair', `TV paired from ${ip}${body.deviceName ? ` (${String(body.deviceName).slice(0, 40)})` : ''}`);
      sendJson(res, 200, {
        token: store.token,
        gateway: { id: store.gatewayId, name: config.gatewayName },
        demo: config.demo,
        version: APP_VERSION,
      });
      return;
    }

    // Everything below requires the pairing token.
    const token = extractToken(req, url);
    if (!token || !tokensEqual(token, store.token)) {
      throw new HttpError(401, 'Pairing required', 'UNAUTHORIZED');
    }

    if (method === 'GET' && pathname === '/api/bootstrap') {
      sendJson(res, 200, bootstrapPayload());
      return;
    }

    if (method === 'GET' && pathname === '/api/status') {
      sendJson(res, 200, statusPayload());
      return;
    }

    if (method === 'GET' && pathname === '/api/cameras') {
      sendJson(res, 200, { cameras: cameraList() });
      return;
    }

    let m = pathname.match(/^\/api\/cameras\/(\d{1,2})$/);
    if (m && method === 'PUT') {
      const channel = Number(m[1]);
      if (channel < 1 || channel > config.channels) throw new HttpError(404, 'Unknown channel', 'NOT_FOUND');
      const body = await readJsonBody(req);
      store.setOverride(channel, { name: body.name, floor: body.floor });
      sendJson(res, 200, { camera: cameraList().find((c) => c.channel === channel) });
      return;
    }

    if (method === 'POST' && pathname === '/api/tunnel/restart') {
      if (!config.demo) tunnel.restart();
      sendJson(res, 202, statusPayload());
      return;
    }

    if (method === 'POST' && pathname === '/api/tunnel/metadata') {
      await refreshNvrMetadata().catch(() => {});
      sendJson(res, 200, statusPayload());
      return;
    }

    if ((method === 'GET' || method === 'HEAD') && pathname.startsWith('/api/rtc/')) {
      await proxyRtc(req, res, url);
      return;
    }

    if (pathname.startsWith('/api/demo/')) {
      if (handleDemoApi(req, res, url)) return;
    }

    if (method === 'GET' && pathname === '/api/playback/recordings') {
      const channel = url.searchParams.get('channel');
      const date = url.searchParams.get('date');
      const listing = await playback.listRecordings(channel, date);
      sendJson(res, 200, listing);
      return;
    }

    if (method === 'POST' && pathname === '/api/playback/sessions') {
      const body = await readJsonBody(req);
      const session = await playback.createSession({
        channel: body.channel,
        start: body.start,
        end: body.end,
      });
      sendJson(res, 201, session);
      return;
    }

    m = pathname.match(/^\/api\/playback\/sessions\/([A-Za-z0-9_-]{4,64})$/);
    if (m && method === 'GET') {
      const session = await playback.getSession(m[1]);
      if (!session) throw new HttpError(404, 'Playback session not found or expired', 'NOT_FOUND');
      sendJson(res, 200, session);
      return;
    }
    if (m && method === 'DELETE') {
      const stopped = await playback.stopSession(m[1]);
      res.writeHead(stopped ? 204 : 404, CORS_HEADERS);
      res.end();
      return;
    }

    m = pathname.match(/^\/api\/playback\/hls\/([A-Za-z0-9_-]{4,64})\/(index\.m3u8|seg_\d{3,6}\.ts)$/);
    if (m && (method === 'GET' || method === 'HEAD')) {
      const file = playback.getSessionFile(m[1], m[2]);
      if (!file) throw new HttpError(404, 'Playback file is not ready', 'NOT_FOUND');
      const isPlaylist = m[2].endsWith('.m3u8');
      sendFileStream(res, file, {
        cacheControl: isPlaylist ? 'no-store' : 'private, max-age=3600',
        contentType: isPlaylist ? 'application/vnd.apple.mpegurl' : 'video/mp2t',
        method,
      });
      return;
    }

    throw new HttpError(404, 'Unknown API endpoint', 'NOT_FOUND');
  }

  // ---------------------------------------------------------------------
  // Static TV app (optional, when built into app/dist)
  // ---------------------------------------------------------------------
  function handleStaticApp(req, res, url) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return false;
    const { pathname } = url;
    if (pathname.startsWith('/api/')) return false;
    const distRoot = path.resolve(APP_DIST);
    if (!fs.existsSync(path.join(distRoot, 'index.html'))) return false;
    const rel = pathname === '/' ? '/index.html' : pathname;
    let decoded;
    try {
      decoded = decodeURIComponent(rel);
    } catch {
      return false;
    }
    const target = path.resolve(distRoot, `.${decoded}`);
    if (target !== distRoot && !target.startsWith(`${distRoot}${path.sep}`)) return false;
    let file = target;
    if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
    if (!fs.existsSync(file) && !path.extname(decoded)) file = path.join(distRoot, 'index.html');
    const isAsset = decoded.startsWith('/assets/');
    return sendFileStream(res, file, {
      cacheControl: isAsset ? 'public, max-age=3600' : 'no-store',
      method: req.method,
    });
  }

  // ---------------------------------------------------------------------
  // HTTP server
  // ---------------------------------------------------------------------
  const server = http.createServer(async (req, res) => {
    try {
      const method = req.method || 'GET';
      if (method === 'OPTIONS') {
        res.writeHead(204, CORS_HEADERS);
        res.end();
        return;
      }
      let url;
      try {
        url = new URL(req.url || '/', 'http://gateway.local');
      } catch {
        throw new HttpError(400, 'Bad request URL', 'BAD_URL');
      }
      if (url.pathname.startsWith('/api/')) {
        await handleApi(req, res, url);
        return;
      }
      if (handleStaticApp(req, res, url)) return;
      sendText(res, 404, 'Not found', 'text/plain; charset=utf-8');
    } catch (err) {
      const status = Number.isInteger(err?.status) ? err.status : 500;
      const code = err?.code || (status === 500 ? 'INTERNAL_ERROR' : 'ERROR');
      if (status >= 500) writeLog('http', `${req.method} ${req.url} -> ${status}: ${err?.stack || err}`);
      if (!res.headersSent) {
        sendJson(res, status, { error: err?.message || 'Internal gateway error', code });
      } else if (!res.writableEnded) {
        res.end();
      }
    }
  });
  server.keepAliveTimeout = 65000;

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.port, config.host, () => {
      server.off('error', reject);
      resolve();
    });
  });

  const urls = lanAddresses().map((ip) => `http://${ip}:${config.port}`);
  const rule = '='.repeat(64);
  console.log(`\n${rule}`);
  console.log(` InstaOn TV Gateway v${APP_VERSION}`);
  console.log(` Mode          : ${config.demo ? 'DEMO (synthetic camera feeds)' : `LIVE (${config.tunnelMode === 'lan' ? 'direct LAN' : 'InstaOn P2P tunnel'})`}`);
  console.log(` Recorder      : InstaOn ID ${config.instaonId}  ·  ${config.channels} channels`);
  if (config.auth.pairingEnabled) {
    console.log(` Pairing code  : ${store.pairingCode}    <-- enter this on the TV`);
  } else {
    console.log(' Pairing       : disabled (PAIRING_ENABLED=false) — new TVs cannot pair');
  }
  console.log(` TV app URL    : ${config.publicUrl || urls[0] || `http://localhost:${config.port}`}  (open in a browser to test)`);
  if (config.publicUrl && urls.length) {
    console.log(` LAN URL       : ${urls.join('  ')}`);
  } else if (urls.length > 1) {
    console.log(` Other URLs    : ${urls.slice(1).join('  ')}`);
  }
  console.log(` Local URL     : http://localhost:${config.port}`);
  console.log(` Data folder   : ${config.dataDir}`);
  if (!config.demo && !config.nvr.password) {
    console.log(' NOTE: NVR_PASSWORD is not set. Set it in gateway/.env and restart for live cameras.');
  }
  console.log(`${rule}\n`);
  writeLog('gateway', `Listening on ${config.host}:${config.port} (${config.demo ? 'demo' : 'live'} mode)`);

  if (!config.demo && tunnel.status === 'starting') {
    writeLog('tunnel', `Waiting for P2P tunnel to ${config.instaonId}…`);
  }

  let shuttingDown = false;
  async function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    writeLog('gateway', `Received ${signal}; shutting down…`);
    guard.stop();
    await new Promise((resolve) => {
      server.close(() => resolve());
      // Close idle keep-alive sockets so the server can close promptly.
      server.closeAllConnections?.();
      setTimeout(resolve, 1500).unref?.();
    });
    await Promise.allSettled([playback.stopAll(), tunnel.stop(), go2rtc.stop()]);
    process.exit(0);
  }
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error(`[gateway] Fatal: ${err?.stack || err}`);
  process.exit(1);
});
