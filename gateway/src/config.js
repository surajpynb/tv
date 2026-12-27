import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const APP_VERSION = '0.1.0';

/** Parse a simple KEY=VALUE .env file. Quotes and inline comments are supported. */
export function parseEnvText(text) {
  const out = {};
  for (const rawLine of String(text).split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const idx = line.indexOf('=');
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    let value = line.slice(idx + 1).trim();
    if (value.startsWith('"') || value.startsWith("'")) {
      const quote = value[0];
      let end = -1;
      for (let i = 1; i < value.length; i += 1) {
        if (quote === '"' && value[i] === '\\') {
          i += 1;
          continue;
        }
        if (value[i] === quote) {
          end = i;
          break;
        }
      }
      if (end !== -1) {
        value = value.slice(1, end);
        if (quote === '"') value = value.replace(/\\(["\\])/g, '$1');
      } else {
        value = value.replace(/\s+#.*$/, '').trim();
      }
    } else {
      value = value.replace(/\s+#.*$/, '').trim();
    }
    out[key] = value;
  }
  return out;
}

export function loadEnvFile(file) {
  if (!fs.existsSync(file)) return {};
  return parseEnvText(fs.readFileSync(file, 'utf8'));
}

export function parseArgv(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) {
      args._.push(token);
      continue;
    }
    const eq = token.indexOf('=');
    if (eq !== -1) {
      args[token.slice(2, eq)] = token.slice(eq + 1);
      continue;
    }
    const key = token.slice(2);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith('--')) {
      args[key] = next;
      i += 1;
    } else {
      args[key] = true;
    }
  }
  return args;
}

function toBool(value, fallback = false) {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value === 'boolean') return value;
  return !['0', 'false', 'no', 'off'].includes(String(value).toLowerCase());
}

function toInt(value, fallback) {
  const num = Number.parseInt(value, 10);
  return Number.isFinite(num) ? num : fallback;
}

function resolveFromRoot(value, fallback) {
  const target = value || fallback;
  if (!target) return target;
  return path.isAbsolute(target) ? target : path.resolve(REPO_ROOT, target);
}

export function loadConfig({ argv = process.argv.slice(2), env = process.env, envFile } = {}) {
  const args = parseArgv(argv);
  const fileEnv = envFile ? loadEnvFile(envFile) : loadEnvFile(path.join(REPO_ROOT, 'gateway/.env'));
  const merged = { ...fileEnv, ...env };
  const get = (key, fallback = '') => {
    const v = merged[key];
    return v === undefined || v === null || v === '' ? fallback : String(v);
  };

  const demo = args.demo === true || toBool(args.demo) || toBool(get('DEMO'), false);
  const host = String(args.host || get('GATEWAY_HOST', '0.0.0.0'));
  const port = toInt(args.port || get('GATEWAY_PORT', '8787'), 8787);
  const dataDir = resolveFromRoot(get('DATA_DIR', 'gateway/data'));

  const channels = Math.max(1, Math.min(64, toInt(get('CHANNELS', '16'), 16)));
  const tunnelMode = get('TUNNEL_MODE', 'p2p').toLowerCase();

  const config = {
    demo,
    gatewayName: get('GATEWAY_NAME', 'InstaOn TV Gateway'),
    host,
    port,
    dataDir,
    // Set when the gateway is published by a reverse proxy / tunnel (e.g. https://tv.example.com).
    publicUrl: get('PUBLIC_URL', '').replace(/\/+$/, ''),
    // Trust X-Forwarded-For for the TV's address (only behind a reverse proxy you control).
    trustProxy: toBool(get('TRUST_PROXY'), false),
    demoDir: resolveFromRoot(get('DEMO_DIR', path.join(dataDir, 'demo'))),
    instaonId: get('INSTAON_ID', '2307012965004554'),
    channels,
    tunnelMode,
    tunnel: {
      app: get('TUNNEL_APP', 'gcmob'),
      cloud: get('TUNNEL_CLOUD', 'cpp'),
      host: get('TUNNEL_HOST', '127.0.0.1'),
      rtspLocalPort: toInt(get('TUNNEL_RTSP_LOCAL_PORT', get('RTSP_LOCAL_PORT', '1554')), 1554),
      httpLocalPort: toInt(get('TUNNEL_HTTP_LOCAL_PORT', get('HTTP_LOCAL_PORT', '18080')), 18080),
      dvrLocalPort: toInt(get('TUNNEL_DVR_LOCAL_PORT', get('DVR_LOCAL_PORT', '13777')), 13777),
      rtspRemotePort: toInt(get('NVR_RTSP_PORT', '554'), 554),
      httpRemotePort: toInt(get('NVR_HTTP_PORT', '80'), 80),
      dvrRemotePort: toInt(get('NVR_DVR_PORT', '37777'), 37777),
      readyTimeoutMs: toInt(get('TUNNEL_READY_TIMEOUT_MS', '45000'), 45000),
      reconnect: !toBool(get('TUNNEL_NO_RECONNECT'), false),
      auth: toBool(get('TUNNEL_AUTH'), false),
    },
    nvr: {
      host: get('NVR_HOST', ''),
      rtspPort: toInt(get('NVR_RTSP_PORT', '554'), 554),
      httpPort: toInt(get('NVR_HTTP_PORT', '80'), 80),
      username: get('NVR_USERNAME', 'admin'),
      password: get('NVR_PASSWORD', ''),
      rtspUsername: get('NVR_RTSP_USERNAME', get('NVR_USERNAME', 'admin')),
      rtspPassword: get('NVR_RTSP_PASSWORD', get('NVR_PASSWORD', '')),
    },
    go2rtc: {
      bin: resolveFromRoot(get('GO2RTC_BIN', 'third_party/go2rtc/go2rtc')),
      apiPort: toInt(get('GO2RTC_API_PORT', '1984'), 1984),
      rtspPort: toInt(get('GO2RTC_RTSP_PORT', '18554'), 18554),
      webrtcPort: toInt(get('GO2RTC_WEBRTC_PORT', '18555'), 18555),
      logLevel: get('GO2RTC_LOG_LEVEL', 'info'),
    },
    dhFwd: {
      bin: resolveFromRoot(get('DH_FWD_BIN', 'third_party/bin/dh-fwd')),
    },
    ffmpeg: (() => {
      const value = get('FFMPEG_BIN', 'ffmpeg');
      const isPath = value.includes('/') || value.includes(path.sep);
      const resolved = isPath ? resolveFromRoot(value) : value;
      return { bin: resolved, binPath: isPath ? resolved : null };
    })(),
    streams: {
      subType: toInt(get('SUB_STREAM_TYPE', '1'), 1),
      mainType: toInt(get('MAIN_STREAM_TYPE', '0'), 0),
      transcodeH264: get('TRANSCODE_H264', 'auto').toLowerCase(), // auto | off
      transcodeHardware: toBool(get('TRANSCODE_HARDWARE'), false),
      keyframe: get('RTSP_KEYFRAME', 'play'),
      rtspTimeout: toInt(get('RTSP_TIMEOUT', '12'), 12),
    },
    hls: {
      liveQuery: get('HLS_LIVE_QUERY', 'video=h264'),
    },
    playback: {
      mode: get('PLAYBACK_MODE', 'auto').toLowerCase(), // auto | loadfile | rtsp | off
      maxMinutes: Math.max(5, Math.min(360, toInt(get('PLAYBACK_MAX_MINUTES', '120'), 120))),
      segmentSeconds: Math.max(2, Math.min(10, toInt(get('PLAYBACK_SEGMENT_SECONDS', '4'), 4))),
      idleTimeoutMs: toInt(get('PLAYBACK_IDLE_TIMEOUT_MS', '900000'), 900000),
      hwEncoder: get('PLAYBACK_HW_ENCODER', ''), // e.g. h264_videotoolbox, h264_nvenc
      retentionDays: Math.max(1, Math.min(30, toInt(get('RECORDING_RETENTION_DAYS', '7'), 7))),
    },
    auth: {
      pairingCode: get('PAIRING_CODE', ''),
      token: get('GATEWAY_TOKEN', ''),
      // Set PAIRING_ENABLED=false after the TV is paired to reject new pairings.
      pairingEnabled: toBool(get('PAIRING_ENABLED'), true),
    },
  };
  return config;
}

/** Resolve an executable name or path. Returns null when it cannot be found. */
export function resolveExecutable(bin) {
  if (!bin) return null;
  if (bin.includes(path.sep)) {
    return fs.existsSync(bin) ? bin : null;
  }
  const dirs = String(process.env.PATH || '').split(path.delimiter);
  for (const dir of dirs) {
    const candidate = path.join(dir, bin);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      // keep looking
    }
  }
  return null;
}
