import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { REPO_ROOT, loadConfig, loadEnvFile, parseArgv, parseEnvText } from '../src/config.js';

test('parseEnvText handles comments, quotes and inline comments', () => {
  const env = parseEnvText(
    [
      '# comment',
      '',
      'GATEWAY_PORT=8787',
      'GATEWAY_NAME = InstaOn TV Gateway',
      'DOUBLE="value with # hash"',
      "SINGLE='single quoted'",
      'INLINE=hello world # trailing comment',
      'EQUALS=a=b=c',
      'NOT_A_PAIR',
      '=missing-key',
      'QUOTED_HASH="a # b" # after quote',
    ].join('\r\n'),
  );
  assert.deepEqual(env, {
    GATEWAY_PORT: '8787',
    GATEWAY_NAME: 'InstaOn TV Gateway',
    DOUBLE: 'value with # hash',
    SINGLE: 'single quoted',
    INLINE: 'hello world',
    EQUALS: 'a=b=c',
    QUOTED_HASH: 'a # b',
  });
});

test('parseArgv supports flags, values and positional arguments', () => {
  assert.deepEqual(parseArgv(['--demo', '--port', '9000', 'serve']), {
    _: ['serve'],
    demo: true,
    port: '9000',
  });
  assert.deepEqual(parseArgv(['--port=8788', '--host=127.0.0.1']), {
    _: [],
    port: '8788',
    host: '127.0.0.1',
  });
  assert.deepEqual(parseArgv(['--demo', 'false']), { _: [], demo: 'false' });
  assert.deepEqual(parseArgv([]), { _: [] });
});

test('loadEnvFile reads a file and returns an empty object when missing', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'instaon-config-'));
  const file = path.join(dir, '.env');
  fs.writeFileSync(file, 'NVR_USERNAME=admin\nNVR_PASSWORD="p@ss #1"\n');
  assert.deepEqual(loadEnvFile(file), { NVR_USERNAME: 'admin', NVR_PASSWORD: 'p@ss #1' });
  assert.deepEqual(loadEnvFile(path.join(dir, 'missing.env')), {});
});

test('loadConfig applies defaults and .env values', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'instaon-config-'));
  const envFile = path.join(dir, 'gateway.env');
  fs.writeFileSync(
    envFile,
    [
      'GATEWAY_PORT=9001',
      'GATEWAY_NAME=Test Gateway',
      'INSTAON_ID=999',
      'CHANNELS=20',
      'NVR_USERNAME=bob',
      'NVR_PASSWORD=secret',
      'NVR_RTSP_USERNAME=rtsp-bob',
      'PLAYBACK_MODE=rtsp',
      'PLAYBACK_MAX_MINUTES=999',
      'CHANNELS_UNUSED=x',
      'SUB_STREAM_TYPE=1',
      'TRANSCODE_H264=off',
      'TUNNEL_NO_RECONNECT=1',
      'TUNNEL_AUTH=true',
      'GO2RTC_API_PORT=1999',
      'RECORDING_RETENTION_DAYS=0',
    ].join('\n'),
  );
  const config = loadConfig({ argv: [], env: {}, envFile });
  assert.equal(config.demo, false);
  assert.equal(config.port, 9001);
  assert.equal(config.host, '0.0.0.0');
  assert.equal(config.gatewayName, 'Test Gateway');
  assert.equal(config.instaonId, '999');
  assert.equal(config.channels, 20);
  assert.equal(config.tunnelMode, 'p2p');
  assert.equal(config.dataDir, path.join(REPO_ROOT, 'gateway/data'));
  assert.equal(config.demoDir, path.join(config.dataDir, 'demo'));
  assert.equal(config.nvr.username, 'bob');
  assert.equal(config.nvr.password, 'secret');
  assert.equal(config.nvr.rtspUsername, 'rtsp-bob');
  assert.equal(config.nvr.rtspPassword, 'secret');
  assert.equal(config.nvr.httpPort, 80);
  assert.equal(config.nvr.rtspPort, 554);
  assert.equal(config.tunnel.httpLocalPort, 18080);
  assert.equal(config.tunnel.rtspRemotePort, 554);
  assert.equal(config.tunnel.reconnect, false);
  assert.equal(config.tunnel.auth, true);
  assert.equal(config.streams.transcodeH264, 'off');
  assert.equal(config.streams.subType, 1);
  assert.equal(config.go2rtc.apiPort, 1999);
  assert.equal(config.go2rtc.bin, path.join(REPO_ROOT, 'third_party/go2rtc/go2rtc'));
  assert.equal(config.dhFwd.bin, path.join(REPO_ROOT, 'third_party/bin/dh-fwd'));
  assert.equal(config.playback.mode, 'rtsp');
  assert.equal(config.playback.maxMinutes, 360); // clamped from 999
  assert.equal(config.playback.retentionDays, 1); // clamped from 0
  assert.equal(config.playback.idleTimeoutMs, 900000);
  assert.equal(config.playback.hwEncoder, '');
  assert.equal(config.hls.liveQuery, 'video=h264');
});

test('loadConfig gives environment variables precedence over the env file and CLI over env', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'instaon-config-'));
  const envFile = path.join(dir, 'gateway.env');
  fs.writeFileSync(envFile, 'GATEWAY_PORT=9001\nGATEWAY_NAME=File Gateway\nNVR_PASSWORD=from-file\n');
  const config = loadConfig({
    argv: ['--port', '8790', '--demo'],
    env: {
      GATEWAY_PORT: '8788',
      GATEWAY_NAME: 'Env Gateway',
      CHANNELS: '500',
      DATA_DIR: path.join(dir, 'data'),
      FFMPEG_BIN: path.join(dir, 'bin/ffmpeg'),
    },
    envFile,
  });
  assert.equal(config.demo, true);
  assert.equal(config.port, 8790); // CLI wins
  assert.equal(config.gatewayName, 'Env Gateway'); // env wins over file
  assert.equal(config.nvr.password, 'from-file'); // file value survives
  assert.equal(config.channels, 64); // clamped
  assert.equal(config.dataDir, path.join(dir, 'data')); // absolute path kept
  assert.equal(config.demoDir, path.join(dir, 'data', 'demo'));
  assert.equal(config.ffmpeg.bin, path.join(dir, 'bin/ffmpeg'));
  assert.equal(config.ffmpeg.binPath, path.join(dir, 'bin/ffmpeg'));
});

test('loadConfig reads deployment switches: PUBLIC_URL, TRUST_PROXY, PAIRING_ENABLED', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'instaon-config-'));
  const file = path.join(dir, 'missing.env');
  const defaults = loadConfig({ argv: [], env: {}, envFile: file });
  assert.equal(defaults.publicUrl, '');
  assert.equal(defaults.trustProxy, false);
  assert.equal(defaults.auth.pairingEnabled, true);

  const cloud = loadConfig({
    argv: [],
    env: {
      PUBLIC_URL: 'https://tv.example.com/',
      TRUST_PROXY: '1',
      PAIRING_ENABLED: 'false',
    },
    envFile: file,
  });
  assert.equal(cloud.publicUrl, 'https://tv.example.com');
  assert.equal(cloud.trustProxy, true);
  assert.equal(cloud.auth.pairingEnabled, false);
});

test('loadConfig reads boolean flags and empty values sensibly', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'instaon-config-'));
  const config = loadConfig({
    argv: [],
    env: {
      DEMO: 'yes',
      CHANNELS: '0',
      NVR_RTSP_PASSWORD: 'rtsp-only',
      TUNNEL_AUTH: '0',
      TRANSCODE_HARDWARE: 'true',
      FFMPEG_BIN: 'ffmpeg',
      PLAYBACK_MAX_MINUTES: '10',
      PAIRING_CODE: '123456',
      GATEWAY_TOKEN: 'fixed-token',
    },
    envFile: path.join(dir, 'missing.env'),
  });
  assert.equal(config.demo, true);
  assert.equal(config.channels, 1);
  assert.equal(config.nvr.rtspPassword, 'rtsp-only');
  assert.equal(config.tunnel.auth, false);
  assert.equal(config.streams.transcodeHardware, true);
  assert.equal(config.ffmpeg.bin, 'ffmpeg');
  assert.equal(config.ffmpeg.binPath, null);
  assert.equal(config.playback.maxMinutes, 10);
  assert.equal(config.auth.pairingCode, '123456');
  assert.equal(config.auth.token, 'fixed-token');
});
