import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PlaybackManager, mergeRanges } from '../src/playback.js';

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeDemoConfig(overrides = {}) {
  const dataDir = overrides.dataDir || tempDir('instaon-pb-data-');
  const demoDir = overrides.demoDir || tempDir('instaon-pb-demo-');
  return {
    demo: true,
    dataDir,
    demoDir,
    channels: 16,
    playback: {
      mode: 'auto',
      maxMinutes: 120,
      segmentSeconds: 4,
      idleTimeoutMs: 15 * 60 * 1000,
      hwEncoder: '',
      retentionDays: 7,
      ...(overrides.playback || {}),
    },
    ...overrides,
    dataDir,
    demoDir,
  };
}

function writeDemoSegments(demoDir, channel = 1, count = 8) {
  const dir = path.join(demoDir, 'segments', String(channel));
  fs.mkdirSync(dir, { recursive: true });
  for (let i = 0; i < count; i += 1) {
    fs.writeFileSync(path.join(dir, `seg_${String(i).padStart(3, '0')}.ts`), 'x');
  }
}

function assertHttpError(promise, status, pattern) {
  return assert.rejects(promise, (err) => {
    assert.equal(err.status, status);
    if (pattern) assert.match(err.message, pattern);
    return true;
  });
}

test('mergeRanges sorts, merges close recordings and formats ranges', () => {
  const base = new Date(2026, 11, 27, 6, 0, 0).getTime();
  const min = 60 * 1000;
  const raw = [
    { channel: 1, startMs: base + 60 * min, endMs: base + 90 * min },
    { channel: 1, startMs: base + 0 * min, endMs: base + 30 * min },
    // Gap of 60s (< default 90s) from the previous end at 90 → merges to 150.
    { channel: 1, startMs: base + 91 * min, endMs: base + 150 * min },
    // Gap of 120s (> 90s) → stays a separate range.
    { channel: 1, startMs: base + 152 * min, endMs: base + 171.5 * min },
    // Overlapping range extends the first range to 40 minutes.
    { channel: 1, startMs: base + 10 * min, endMs: base + 40 * min },
  ];
  const merged = mergeRanges(raw);
  assert.equal(merged.length, 3);
  assert.equal(merged[0].start, '2026-12-27 06:00:00');
  assert.equal(merged[0].end, '2026-12-27 06:40:00');
  assert.equal(merged[0].durationSeconds, 40 * 60);
  assert.equal(merged[0].channel, 1);
  assert.equal(merged[1].start, '2026-12-27 07:00:00');
  assert.equal(merged[1].end, '2026-12-27 08:30:00');
  assert.equal(merged[1].durationSeconds, 90 * 60);
  assert.equal(merged[2].start, '2026-12-27 08:32:00');
  assert.equal(merged[2].end, '2026-12-27 08:51:30');
  assert.equal(merged[2].durationSeconds, 1170);
  assert.deepEqual(mergeRanges([]), []);
  // A smaller gap keeps the 60s gap from merging as well.
  assert.equal(mergeRanges(raw, 30_000).length, 4);
});

test('demo playback capabilities, listings and validation', async () => {
  const demoDir = tempDir('instaon-pb-demo-');
  writeDemoSegments(demoDir, 1, 8);
  const config = makeDemoConfig({ demoDir });
  const manager = new PlaybackManager({ config, nvr: null, go2rtc: null });
  try {
    assert.deepEqual(manager.capabilities(), {
      supported: true,
      demo: true,
      backends: ['demo'],
      seek: true,
      maxMinutes: 5,
    });
    assert.equal(fs.existsSync(manager.cacheRoot), false);

    await assertHttpError(manager.listRecordings(0, '2026-12-27'), 400, /Invalid channel/);
    await assertHttpError(manager.listRecordings(17, '2026-12-27'), 400, /Invalid channel/);
    await assertHttpError(manager.listRecordings('abc', '2026-12-27'), 400, /Invalid channel/);
    await assertHttpError(manager.listRecordings(1, '27-12-2026'), 400, /date must be/);

    const today = new Date();
    const y = today.getFullYear();
    const m = String(today.getMonth() + 1).padStart(2, '0');
    const d = String(today.getDate()).padStart(2, '0');
    const date = `${y}-${m}-${d}`;
    const listing = await manager.listRecordings(1, date);
    assert.equal(listing.channel, 1);
    assert.equal(listing.date, date);
    assert.equal(listing.source, 'demo');
    assert.equal(listing.partial, false);
    assert.ok(listing.recordings.length >= 1);
    const first = listing.recordings[0];
    assert.ok(first.start < first.end);
    assert.ok(first.durationSeconds > 0);

    // Validation of playback windows.
    await assertHttpError(manager.createSession({ channel: 99, start: '2026-12-27 09:00:00', end: '2026-12-27 09:10:00' }), 400, /Invalid channel/);
    await assertHttpError(manager.createSession({ channel: 1, start: 'bogus', end: '2026-12-27 09:10:00' }), 400, /Invalid playback window/);
    await assertHttpError(manager.createSession({ channel: 1, start: '2026-12-27 09:10:00', end: '2026-12-27 09:00:00' }), 400, /Invalid playback window/);
    await assertHttpError(manager.createSession({ channel: 1, start: '2026-12-27 09:00:00', end: '2026-12-27 09:00:20' }), 400, /too short/);

    // Creating a demo session builds a finite seekable VOD, capped at 5 minutes.
    const session = await manager.createSession({
      channel: 1,
      start: '2026-12-27 09:00:00',
      end: '2026-12-27 10:00:00',
    });
    assert.match(session.id, /^[0-9a-f]{18}$/);
    assert.equal(session.channel, 1);
    assert.equal(session.backend, 'demo');
    assert.equal(session.mode, 'vod');
    assert.equal(session.status, 'ready');
    assert.equal(session.complete, true);
    assert.equal(session.error, null);
    assert.equal(session.durationSeconds, 300);
    assert.equal(session.start, '2026-12-27 09:00:00');
    assert.equal(session.end, '2026-12-27 09:05:00');
    assert.equal(session.segmentsReady, 300);
    assert.equal(session.playlist, `/api/demo/playback/${session.id}/index.m3u8`);

    const playlist = manager.getDemoPlaylist(session.id);
    assert.match(playlist, /#EXT-X-PLAYLIST-TYPE:VOD/);
    assert.match(playlist, /#EXT-X-ENDLIST/);
    assert.equal((playlist.match(/#EXTINF:1\.000/g) || []).length, 300);
    assert.match(playlist, /\/api\/demo\/seg\/1\/seg_\d{3}\.ts/);

    const fetched = await manager.getSession(session.id);
    assert.equal(fetched.id, session.id);
    assert.equal(fetched.status, 'ready');
    assert.equal((await manager.getSession('missing-session')), null);
    assert.equal(manager.getSessionFile(session.id, 'index.m3u8'), null);
    assert.equal(manager.getDemoPlaylist('missing-session'), null);

    // A 45s window keeps its natural duration.
    const short = await manager.createSession({
      channel: 1,
      start: '2026-12-27 11:00:00',
      end: '2026-12-27 11:00:45',
    });
    assert.equal(short.durationSeconds, 45);
    assert.equal(short.end, '2026-12-27 11:00:45');

    // Idle sessions are reaped.
    const stale = await manager.createSession({
      channel: 1,
      start: '2026-12-27 12:00:00',
      end: '2026-12-27 12:02:00',
    });
    const staleInternal = manager.sessions.get(stale.id);
    staleInternal.lastAccess = Date.now() - 16 * 60 * 1000;
    manager.reap();
    assert.equal(manager.sessions.has(stale.id), false);
    assert.equal(await manager.getSession(stale.id), null);

    // Explicit stop removes the session; a second stop reports false.
    assert.equal(await manager.stopSession(session.id), true);
    assert.equal(await manager.stopSession(session.id), false);
    assert.equal(await manager.getSession(session.id), null);
    assert.equal(manager.getDemoPlaylist(session.id), null);
    // The short session is still alive after the stale one was reaped.
    assert.ok(manager.sessions.has(short.id));
  } finally {
    await manager.stopAll();
  }
});

test('demo session creation reports missing demo assets as 503', async () => {
  const demoDir = tempDir('instaon-pb-empty-');
  const config = makeDemoConfig({ demoDir });
  const manager = new PlaybackManager({ config, nvr: null, go2rtc: null });
  try {
    await assertHttpError(
      manager.createSession({ channel: 1, start: '2026-12-27 09:00:00', end: '2026-12-27 09:10:00' }),
      503,
      /generate-demo-assets/,
    );
    assert.equal(manager.sessions.size, 0);
  } finally {
    await manager.stopAll();
  }
});

function makeNvrConfig(overrides = {}) {
  const dataDir = overrides.dataDir || tempDir('instaon-pb-nvr-');
  return {
    demo: false,
    dataDir,
    channels: 4,
    streams: { mainType: 0, rtspTimeout: 12, transcodeH264: 'auto' },
    playback: {
      mode: 'auto',
      maxMinutes: 2,
      segmentSeconds: 4,
      idleTimeoutMs: 15 * 60 * 1000,
      hwEncoder: '',
      retentionDays: 7,
      ...(overrides.playback || {}),
    },
    ...overrides,
    dataDir,
  };
}

test('non-demo playback: loadfile → RTSP fallback, capabilities and recorder errors', async () => {
  const addStreamCalls = [];
  const deleteStreamCalls = [];
  const go2rtc = {
    async addStream(name, sources) {
      addStreamCalls.push({ name, sources });
      return { ok: true };
    },
    async deleteStream(name) {
      deleteStreamCalls.push(name);
      return true;
    },
  };

  // Playback mode "off": disabled, listing reports unavailable.
  {
    const config = makeNvrConfig({ playback: { mode: 'off', maxMinutes: 120, segmentSeconds: 4, idleTimeoutMs: 900000, hwEncoder: '', retentionDays: 7 } });
    const manager = new PlaybackManager({ config, nvr: null, go2rtc });
    assert.deepEqual(manager.capabilities(), {
      supported: false,
      demo: false,
      backends: ['off'],
      seek: false,
      maxMinutes: 120,
    });
    const listing = await manager.listRecordings(1, '2026-12-27');
    assert.equal(listing.source, 'unavailable');
    assert.equal(listing.partial, true);
    assert.equal(listing.error, 'Playback is disabled');
    await assertHttpError(manager.createSession({ channel: 1, start: '2026-12-27 09:00:00', end: '2026-12-27 09:05:00' }), 400, /disabled/);
    await manager.stopAll();
  }

  // RTSP compatibility mode creates a go2rtc dynamic stream.
  {
    const config = makeNvrConfig({
      playback: { mode: 'rtsp', maxMinutes: 2, segmentSeconds: 4, idleTimeoutMs: 900000, hwEncoder: '', retentionDays: 7 },
    });
    const nvr = {
      buildPlaybackRtspUrl(channel, start, end, opts) {
        return `rtsp://nvr:554/cam/playback?channel=${channel}&subtype=${opts.subtype}&s=${start.getTime()}&e=${end.getTime()}`;
      },
    };
    const manager = new PlaybackManager({ config, nvr, go2rtc });
    assert.deepEqual(manager.capabilities(), {
      supported: true,
      demo: false,
      backends: ['rtsp'],
      seek: false,
      maxMinutes: 2,
    });
    const session = await manager.createSession({
      channel: 2,
      start: '2026-12-27 09:00:00',
      end: '2026-12-27 09:05:00',
    });
    assert.equal(session.backend, 'rtsp');
    assert.equal(session.mode, 'live');
    assert.equal(session.status, 'ready');
    assert.equal(session.complete, true);
    // The requested 5-minute window is clamped to maxMinutes=2.
    assert.equal(session.durationSeconds, 120);
    assert.equal(session.warning, 'Compatibility RTSP playback (no scrubbing).');
    assert.equal(
      session.playlist,
      `/api/rtc/stream.m3u8?src=${encodeURIComponent(`pb_${session.id}`)}&mp4&video=h264`,
    );
    assert.equal(addStreamCalls.length, 1);
    assert.equal(addStreamCalls[0].name, `pb_${session.id}`);
    assert.equal(addStreamCalls[0].sources.length, 2);
    assert.match(addStreamCalls[0].sources[0], /^rtsp:\/\/nvr:554\/cam\/playback\?channel=2&subtype=0&s=\d+&e=\d+#timeout=12#keyframe=play$/);
    assert.match(addStreamCalls[0].sources[1], /^ffmpeg:rtsp:\/\/nvr:554\/cam\/playback\?.*#timeout=12#video=h264$/);
    // The requested 5-minute window is clamped to maxMinutes=2 for non-demo sessions.
    const fetched = await manager.getSession(session.id);
    assert.equal(fetched.durationSeconds, 120);
    assert.deepEqual(deleteStreamCalls, []);
    assert.equal(await manager.stopSession(session.id), true);
    assert.deepEqual(deleteStreamCalls, [`pb_${session.id}`]);
    await manager.stopAll();
  }

  // Listing: recorder results are merged; recorder errors become partial listings.
  {
    const config = makeNvrConfig({ dataDir: tempDir('instaon-pb-list-') });
    const day = new Date(2026, 11, 27, 0, 0, 0).getTime();
    const nvr = {
      async findRecordings(channel, date) {
        assert.equal(channel, 3);
        assert.equal(date, '2026-12-27');
        return [
          { channel: 3, startMs: day + 8 * 3600_000, endMs: day + 9 * 3600_000 },
          { channel: 3, startMs: day + 9 * 3600_000 + 30_000, endMs: day + 10 * 3600_000 },
        ];
      },
    };
    const manager = new PlaybackManager({ config, nvr, go2rtc });
    const listing = await manager.listRecordings(3, '2026-12-27');
    assert.equal(listing.source, 'nvr');
    assert.equal(listing.partial, false);
    assert.equal(listing.recordings.length, 1);
    assert.equal(listing.recordings[0].start, '2026-12-27 08:00:00');
    assert.equal(listing.recordings[0].end, '2026-12-27 10:00:00');
    assert.equal(listing.recordings[0].durationSeconds, 7200);

    nvr.findRecordings = async () => {
      throw new Error('recorder busy');
    };
    const failed = await manager.listRecordings(3, '2026-12-27');
    assert.equal(failed.source, 'nvr');
    assert.equal(failed.partial, true);
    assert.deepEqual(failed.recordings, []);
    assert.match(failed.error, /recorder busy/);
    await manager.stopAll();
  }
});

test('auto playback capabilities list loadfile then rtsp', () => {
  const config = makeNvrConfig({ dataDir: tempDir('instaon-pb-cap-') });
  const manager = new PlaybackManager({ config, nvr: null, go2rtc: null });
  assert.deepEqual(manager.capabilities(), {
    supported: true,
    demo: false,
    backends: ['loadfile', 'rtsp'],
    seek: true,
    maxMinutes: 2,
  });
  // stopAll is async; make sure it settles quickly.
  return manager.stopAll();
});
