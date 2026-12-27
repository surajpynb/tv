import test from 'node:test';
import assert from 'node:assert/strict';
import { buildGo2rtcConfig, liveHlsPath, streamName, yamlQuote } from '../src/go2rtc.js';

function makeConfig(overrides = {}) {
  return {
    tunnelMode: 'p2p',
    channels: 2,
    tunnel: { host: '127.0.0.1', rtspLocalPort: 1554 },
    nvr: {
      host: '',
      rtspPort: 554,
      username: 'admin',
      password: "p'w@ss word",
      rtspUsername: 'rtsp-user',
      rtspPassword: "rtsp'pass",
    },
    streams: {
      subType: 1,
      mainType: 0,
      rtspTimeout: 12,
      keyframe: 'play',
      transcodeH264: 'auto',
      transcodeHardware: false,
    },
    go2rtc: {
      apiPort: 1984,
      rtspPort: 18554,
      webrtcPort: 18555,
      logLevel: 'info',
    },
    ffmpeg: { bin: 'ffmpeg', binPath: null },
    ...overrides,
  };
}

test('streamName and liveHlsPath expand channel/kind consistently', () => {
  assert.equal(streamName(3), 'cam_3_sub');
  assert.equal(streamName(3, 'sub'), 'cam_3_sub');
  assert.equal(streamName(3, 'main'), 'cam_3_main');
  assert.equal(streamName(1, 'anything-else'), 'cam_1_sub');
  assert.equal(
    liveHlsPath(3, 'sub'),
    '/api/rtc/stream.m3u8?src=cam_3_sub&mp4&video=h264',
  );
  assert.equal(
    liveHlsPath(16, 'main'),
    '/api/rtc/stream.m3u8?src=cam_16_main&mp4&video=h264',
  );
});

test("yamlQuote single-quotes values and doubles embedded quotes", () => {
  assert.equal(yamlQuote("p'w@ss"), "'p''w@ss'");
  assert.equal(yamlQuote('plain'), "'plain'");
  assert.equal(yamlQuote('a\\b'), "'a\\b'");
});

test('buildGo2rtcConfig writes loopback-only API and H.264-capable streams', () => {
  const yaml = buildGo2rtcConfig(makeConfig());
  const lines = yaml.split('\n');

  assert.match(yaml, /^log:\n  level: info$/m);
  assert.ok(lines.includes('  listen: "127.0.0.1:1984"'));
  assert.ok(lines.includes('  listen: "127.0.0.1:18554"'));
  assert.ok(lines.includes('  listen: "127.0.0.1:18555"'));
  // No explicit ffmpeg bin: go2rtc uses PATH.
  assert.ok(!lines.some((line) => line.trim() === 'bin:' || line.startsWith('  bin:')));

  // Credentials are single-quoted for YAML with embedded quotes doubled.
  assert.ok(
    yaml.includes(
      "  cam_1_sub:\n    - 'rtsp://rtsp-user:rtsp''pass@127.0.0.1:1554/cam/realmonitor?channel=1&subtype=1#timeout=12#keyframe=play#media=video#backchannel=0'",
    ),
  );
  assert.ok(
    yaml.includes(
      "  cam_1_main:\n    - 'rtsp://rtsp-user:rtsp''pass@127.0.0.1:1554/cam/realmonitor?channel=1&subtype=0#timeout=12#keyframe=play#backchannel=0'",
    ),
  );
  // ffmpeg fallback is present for both kinds; sub keeps media=video and yields h264.
  assert.ok(
    yaml.includes(
      "    - 'ffmpeg:rtsp://rtsp-user:rtsp''pass@127.0.0.1:1554/cam/realmonitor?channel=1&subtype=1#timeout=12#media=video#video=h264'",
    ),
  );
  assert.ok(
    yaml.includes(
      "    - 'ffmpeg:rtsp://rtsp-user:rtsp''pass@127.0.0.1:1554/cam/realmonitor?channel=1&subtype=0#timeout=12#video=h264'",
    ),
  );
  // Two channels → four stream blocks (sub + main each).
  assert.equal((yaml.match(/^  cam_\d+_(sub|main):$/gm) || []).length, 4);
  assert.ok(yaml.includes('channel=2&subtype=1'));
  assert.ok(yaml.includes('channel=2&subtype=0'));
});

test('buildGo2rtcConfig supports LAN hosts, hardware transcode, no transcode and FFmpeg bin', () => {
  const lan = makeConfig({
    tunnelMode: 'lan',
    channels: 1,
    nvr: {
      host: '192.168.1.108',
      rtspPort: 554,
      username: 'viewer',
      password: 'pass',
      rtspUsername: '',
      rtspPassword: '',
    },
    streams: {
      subType: 1,
      mainType: 0,
      rtspTimeout: 8,
      keyframe: 'off',
      transcodeH264: 'auto',
      transcodeHardware: true,
    },
    ffmpeg: { bin: 'ffmpeg', binPath: '/opt/homebrew/bin/ffmpeg' },
  });
  const yaml = buildGo2rtcConfig(lan);
  assert.ok(yaml.includes("ffmpeg:\n  bin: '/opt/homebrew/bin/ffmpeg'"));
  assert.ok(yaml.includes('rtsp://viewer:pass@192.168.1.108:554/cam/realmonitor?channel=1&subtype=1#timeout=8#media=video#backchannel=0'));
  // keyframe=off is omitted.
  assert.ok(!yaml.includes('#keyframe=off'));
  assert.ok(yaml.includes("ffmpeg:rtsp://viewer:pass@192.168.1.108:554/cam/realmonitor?channel=1&subtype=1#timeout=8#media=video#video=h264#hardware"));

  const plain = makeConfig({
    channels: 1,
    streams: {
      subType: 1,
      mainType: 0,
      rtspTimeout: 12,
      keyframe: 'play',
      transcodeH264: 'off',
      transcodeHardware: false,
    },
  });
  const plainYaml = buildGo2rtcConfig(plain);
  assert.ok(!plainYaml.includes('ffmpeg:'));
  assert.equal((plainYaml.match(/^    - /gm) || []).length, 2);
});
