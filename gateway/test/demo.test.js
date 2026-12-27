import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DEMO_CAMERAS,
  buildDemoLivePlaylist,
  buildDemoVodPlaylist,
  demoCameraList,
  demoChannelInfo,
  formatLocal,
  getDemoRecordings,
  readDemoManifest,
} from '../src/demo.js';

function makeDemoDir(segmentsPerChannel = 12, channels = [1]) {
  const demoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'instaon-demo-'));
  for (const ch of channels) {
    const dir = path.join(demoDir, 'segments', String(ch));
    fs.mkdirSync(dir, { recursive: true });
    for (let i = 0; i < segmentsPerChannel; i += 1) {
      fs.writeFileSync(path.join(dir, `seg_${String(i).padStart(3, '0')}.ts`), 'ts');
    }
  }
  return demoDir;
}

test('demoCameraList exposes 16 distinct synthetic cameras', () => {
  assert.equal(DEMO_CAMERAS.length, 16);
  const list = demoCameraList();
  assert.equal(list.length, 16);
  assert.deepEqual(
    list.map((c) => c.channel),
    Array.from({ length: 16 }, (_, i) => i + 1),
  );
  // Two camera names are intentionally reused on different floors ("Lift Lobby").
  assert.equal(new Set(list.map((c) => `${c.name}|${c.floor}`)).size, 16);
  assert.equal(new Set(list.map((c) => c.name)).size, 15);
  for (const cam of list) {
    assert.ok(cam.name.length > 0);
    assert.ok(cam.floor.length > 0);
    assert.equal(cam.liveSub, `/api/demo/live/${cam.channel}.m3u8`);
    assert.equal(cam.liveMain, `/api/demo/live/${cam.channel}.m3u8`);
    assert.equal(cam.poster, `/api/demo/poster/${cam.channel}.jpg`);
    assert.match(cam.accent, /^#[0-9a-f]{6}$/i);
  }
});

test('demoChannelInfo finds generated segments and rejects bad channels', () => {
  const demoDir = makeDemoDir(12, [1, 2]);
  const config = { demoDir };
  const info = demoChannelInfo(config, 1);
  assert.equal(info.channel, 1);
  assert.equal(info.count, 12);
  assert.equal(info.camera.channel, 1);
  assert.equal(info.dir, path.join(demoDir, 'segments', '1'));
  assert.equal(demoChannelInfo(config, '2').channel, 2);
  assert.equal(demoChannelInfo(config, 3), null); // no assets generated
  assert.equal(demoChannelInfo(config, 0), null);
  assert.equal(demoChannelInfo(config, 17), null);
  assert.equal(demoChannelInfo(config, 'abc'), null);
  assert.equal(readDemoManifest(config), null);
  fs.writeFileSync(path.join(demoDir, 'manifest.json'), JSON.stringify({ channels: { 1: { segmentCount: 7 } } }));
  assert.equal(readDemoManifest(config).channels['1'].segmentCount, 7);
  assert.equal(demoChannelInfo(config, 1).count, 7);
});

test('buildDemoLivePlaylist returns a sliding 1s HLS window that wraps around', () => {
  const demoDir = makeDemoDir(12, [1]);
  const config = { demoDir };
  const nowMs = 1_700_000_000_000;
  const playlist = buildDemoLivePlaylist(config, 1, nowMs);
  const seqNow = Math.floor(nowMs / 1000);
  const lines = playlist.trim().split('\n');
  assert.equal(lines[0], '#EXTM3U');
  assert.ok(lines.includes('#EXT-X-MEDIA-SEQUENCE:' + (seqNow - 4)));
  assert.equal((playlist.match(/#EXTINF:1\.000,/g) || []).length, 5);
  for (let i = 0; i < 5; i += 1) {
    const seq = seqNow - 4 + i;
    const idx = ((seq % 12) + 12) % 12;
    assert.ok(
      lines.includes(`/api/demo/seg/1/seg_${String(idx).padStart(3, '0')}.ts?seq=${seq}`),
      `expected segment for seq ${seq}`,
    );
  }
  // One second later the window has advanced by one sequence number.
  const next = buildDemoLivePlaylist(config, 1, nowMs + 1000);
  assert.ok(next.includes(`#EXT-X-MEDIA-SEQUENCE:${seqNow - 3}`));
  // Channel 2 has no assets generated in this fixture.
  assert.equal(buildDemoLivePlaylist(config, 2, nowMs), null);
});

test('buildDemoVodPlaylist produces a finite seekable VOD playlist', () => {
  const demoDir = makeDemoDir(12, [1]);
  const config = { demoDir };
  const built = buildDemoVodPlaylist(config, {
    channel: 1,
    start: '2026-12-27 09:00:00',
    end: '2026-12-27 09:05:00',
    maxSeconds: 300,
  });
  assert.equal(built.durationSeconds, 300);
  assert.match(built.playlist, /#EXT-X-PLAYLIST-TYPE:VOD/);
  assert.match(built.playlist, /#EXT-X-MEDIA-SEQUENCE:0/);
  assert.match(built.playlist, /#EXT-X-ENDLIST\n$/);
  assert.equal((built.playlist.match(/#EXTINF:1\.000,/g) || []).length, 300);
  const segs = built.playlist.match(/seg_\d{3}\.ts/g) || [];
  assert.equal(segs.length, 300);
  // Every referenced segment exists in the fixture (indices wrap mod 12).
  for (const name of new Set(segs)) {
    const idx = Number(name.slice(4, 7));
    assert.ok(idx >= 0 && idx < 12);
  }

  // Short windows clamp to 30s, long ones to the max, and broken dates still yield a VOD.
  const short = buildDemoVodPlaylist(config, {
    channel: 1,
    start: '2026-12-27 09:00:00',
    end: '2026-12-27 09:00:10',
    maxSeconds: 300,
  });
  assert.equal(short.durationSeconds, 30);
  const long = buildDemoVodPlaylist(config, {
    channel: 1,
    start: '2026-12-27 09:00:00',
    end: '2026-12-27 18:00:00',
    maxSeconds: 120,
  });
  assert.equal(long.durationSeconds, 120);
  assert.equal((long.playlist.match(/seg_\d{3}\.ts/g) || []).length, 120);
  const fallback = buildDemoVodPlaylist(config, {
    channel: 1,
    start: 'nonsense',
    end: 'nonsense',
    maxSeconds: 60,
  });
  assert.equal(fallback.durationSeconds, 60);

  // Deterministic offset: same inputs → same playlist; different seed → different start.
  const again = buildDemoVodPlaylist(config, {
    channel: 1,
    start: '2026-12-27 09:00:00',
    end: '2026-12-27 09:05:00',
    maxSeconds: 300,
  });
  assert.equal(again.playlist, built.playlist);
  const seeded = buildDemoVodPlaylist(config, {
    channel: 1,
    start: '2026-12-27 09:00:00',
    end: '2026-12-27 09:05:00',
    seed: 5,
    maxSeconds: 300,
  });
  assert.notEqual(seeded.playlist, built.playlist);

  assert.equal(buildDemoVodPlaylist(config, { channel: 2, start: '2026-12-27 09:00:00', end: '2026-12-27 09:05:00' }), null);
});

test('formatLocal writes local YYYY-MM-DD HH:MM:SS', () => {
  assert.equal(formatLocal(new Date(2026, 0, 2, 3, 4, 5)), '2026-01-02 03:04:05');
});

test('getDemoRecordings is deterministic, respects "now" and the 7-day retention window', () => {
  const now = new Date(2026, 11, 27, 12, 0, 0);
  const today = '2026-12-27';
  const ch1 = getDemoRecordings(1, today, now);
  assert.ok(ch1.length >= 1);
  for (const rec of ch1) {
    assert.equal(rec.channel, 1);
    assert.ok(rec.endMs > rec.startMs);
    assert.ok(rec.endMs <= now.getTime(), 'recordings never extend into the future');
    assert.ok(rec.startMs >= new Date(2026, 11, 27, 0, 0, 0).getTime());
    assert.match(rec.start, /^2026-12-27 \d{2}:\d{2}:\d{2}$/);
  }
  assert.deepEqual(getDemoRecordings(1, today, now), ch1);
  // Different channels use different recording patterns.
  const ch2 = getDemoRecordings(2, today, now);
  assert.ok(ch2.length >= 1);
  assert.notDeepEqual(
    ch2.map((r) => `${r.start}-${r.end}`),
    ch1.map((r) => `${r.start}-${r.end}`),
  );

  // Future dates and dates beyond retention have no recordings.
  assert.deepEqual(getDemoRecordings(1, '2026-12-28', now), []);
  assert.deepEqual(getDemoRecordings(1, '2026-12-19', now), []);
  // Exactly 7 days ago is still inside the window.
  assert.ok(getDemoRecordings(1, '2026-12-20', now).length >= 1);
  // Malformed dates return no recordings.
  assert.deepEqual(getDemoRecordings(1, '27-12-2026', now), []);
  assert.deepEqual(getDemoRecordings(1, '2026-13-99', now), []);
  // All-day recordings include the full day once "now" is after midnight.
  const afterMidnight = new Date(2026, 11, 28, 0, 1, 0);
  const completedDay = getDemoRecordings(4, today, afterMidnight);
  assert.ok(completedDay.length >= 1);
  for (const rec of completedDay) assert.ok(rec.endMs <= new Date(2026, 11, 28, 0, 0, 0).getTime());
});
