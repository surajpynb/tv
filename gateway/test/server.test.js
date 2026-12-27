import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PAIR_CODE = '246810';

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Start a throwaway demo gateway on a free port using a temporary data folder. */
async function startGateway(extraEnv = {}) {
  const port = await freePort();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'instaon-server-'));
  const output = [];
  const child = spawn(
    process.execPath,
    [path.join(ROOT, 'gateway/src/index.js'), '--demo', '--host', '127.0.0.1', '--port', String(port)],
    {
      env: {
        ...process.env,
        DATA_DIR: dataDir,
        DEMO_DIR: path.join(ROOT, 'gateway/data/demo'),
        PAIRING_CODE: PAIR_CODE,
        ...extraEnv,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  const collect = (chunk) => {
    output.push(chunk.toString('utf8'));
    if (output.length > 200) output.shift();
  };
  child.stdout.on('data', collect);
  child.stderr.on('data', collect);

  const base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 10000;
  let up = false;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) break;
    try {
      const res = await fetch(`${base}/api/health`);
      if (res.ok) {
        up = true;
        break;
      }
    } catch {
      // not listening yet
    }
    await sleep(100);
  }
  if (!up) {
    child.kill('SIGKILL');
    throw new Error(`Gateway did not start on ${base}:\n${output.join('')}`);
  }

  async function stop() {
    if (child.exitCode !== null) return;
    child.kill('SIGTERM');
    const exitDeadline = Date.now() + 3000;
    while (child.exitCode === null && Date.now() < exitDeadline) await sleep(25);
    if (child.exitCode === null) child.kill('SIGKILL');
    await sleep(25);
    fs.rmSync(dataDir, { recursive: true, force: true });
  }

  return { base, dataDir, child, output, stop };
}

test('gateway HTTP API: auth, pairing, cameras, demo streams, playback and lockout', async (t) => {
  const gw = await startGateway();
  t.after(() => gw.stop());

  const json = (body) => ({
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const get = (pathname, token) =>
    fetch(`${gw.base}${pathname}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });

  // --- public health + CORS ------------------------------------------------
  {
    const res = await fetch(`${gw.base}/api/health`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('access-control-allow-origin'), '*');
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.demo, true);
    assert.equal(body.configured, true);
    assert.equal(body.name, 'InstaOn TV Gateway');
    assert.match(body.time, /^\d{4}-\d{2}-\d{2}T/);

    const preflight = await fetch(`${gw.base}/api/pair`, { method: 'OPTIONS' });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('access-control-allow-origin'), '*');
    assert.match(preflight.headers.get('access-control-allow-headers') || '', /Authorization/);
    assert.match(preflight.headers.get('access-control-allow-methods') || '', /PUT/);
  }

  // --- everything else is gated on the pairing token ------------------------
  {
    const noToken = await get('/api/bootstrap');
    assert.equal(noToken.status, 401);
    assert.equal((await noToken.json()).code, 'UNAUTHORIZED');

    const badBearer = await get('/api/bootstrap', 'not-the-token');
    assert.equal(badBearer.status, 401);

    const badQuery = await get('/api/bootstrap?token=wrong');
    assert.equal(badQuery.status, 401);

    const pairGet = await fetch(`${gw.base}/api/pair`);
    assert.equal(pairGet.status, 401); // GET /api/pair falls through to the token gate
    assert.equal((await pairGet.json()).code, 'UNAUTHORIZED');
  }

  // --- pairing --------------------------------------------------------------
  let token;
  {
    const wrong = await fetch(`${gw.base}/api/pair`, json({ code: '000000' }));
    assert.equal(wrong.status, 401);
    const wrongBody = await wrong.json();
    assert.equal(wrongBody.code, 'BAD_PAIRING_CODE');
    assert.match(wrongBody.error, /7 attempts left/);

    // Formatting characters (spaces / dashes) are ignored.
    const ok = await fetch(`${gw.base}/api/pair`, json({ code: '246-810', deviceName: 'Living Room TV' }));
    assert.equal(ok.status, 200);
    const body = await ok.json();
    assert.match(body.token, /^[0-9a-f]{48}$/);
    assert.equal(body.demo, true);
    assert.equal(body.gateway.name, 'InstaOn TV Gateway');
    token = body.token;

    const state = JSON.parse(fs.readFileSync(path.join(gw.dataDir, 'state.json'), 'utf8'));
    assert.equal(state.pairingCode, PAIR_CODE);
    assert.equal(state.token, token);
    assert.equal(body.gateway.id, state.gatewayId);
    assert.equal(fs.statSync(path.join(gw.dataDir, 'state.json')).mode & 0o777, 0o600);
  }

  // --- bootstrap via all three token transports -----------------------------
  {
    const bearer = await get('/api/bootstrap', token);
    assert.equal(bearer.status, 200);
    const boot = await bearer.json();
    assert.equal(boot.demo, true);
    assert.equal(boot.configured, true);
    assert.equal(boot.version, '0.1.0');
    assert.equal(boot.channels, 16);
    assert.equal(boot.cameras.length, 16);
    assert.equal(boot.cameras[0].channel, 1);
    assert.equal(boot.cameras[0].source, 'demo');
    assert.equal(boot.cameras[0].hasOverride, false);
    assert.equal(boot.cameras[0].liveSub, '/api/demo/live/1.m3u8');
    assert.equal(boot.cameras[0].liveMain, '/api/demo/live/1.m3u8');
    assert.match(boot.cameras[0].liveSub, /^\/api\//);
    assert.equal(boot.cameras[15].channel, 16);
    assert.equal(boot.tunnel.mode, 'demo');
    assert.equal(boot.tunnel.status, 'online');
    assert.equal(boot.streamServer.status, 'online');
    assert.deepEqual(boot.warnings, []);
    assert.equal(boot.playback.supported, true);
    assert.equal(boot.playback.demo, true);
    assert.equal(boot.playback.seek, true);
    assert.equal(boot.playback.maxMinutes, 5);
    assert.equal(boot.playback.retentionDays, 7);
    assert.deepEqual(boot.playback.backends, ['demo']);

    const query = await get(`/api/bootstrap?token=${token}`);
    assert.equal(query.status, 200);
    const header = await fetch(`${gw.base}/api/bootstrap`, { headers: { 'X-Gateway-Token': token } });
    assert.equal(header.status, 200);
    const statusRes = await get('/api/status', token);
    assert.equal(statusRes.status, 200);
    const status = await statusRes.json();
    assert.equal(status.demo, true);
    assert.equal(status.version, '0.1.0');
  }

  // --- camera overrides -----------------------------------------------------
  {
    const originalName = (await (await get('/api/cameras', token)).json()).cameras[0].name;
    const put = (channel, body) =>
      fetch(`${gw.base}/api/cameras/${channel}`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });

    const saved = await put(1, { name: '  Front Gate  ', floor: ' Gatehouse ' });
    assert.equal(saved.status, 200);
    const savedBody = await saved.json();
    assert.equal(savedBody.camera.name, 'Front Gate');
    assert.equal(savedBody.camera.floor, 'Gatehouse');
    assert.equal(savedBody.camera.hasOverride, true);
    assert.equal(savedBody.camera.source, 'demo');
    const overridesFile = path.join(gw.dataDir, 'cameras.json');
    assert.equal(fs.statSync(overridesFile).mode & 0o777, 0o600);
    assert.deepEqual(JSON.parse(fs.readFileSync(overridesFile, 'utf8')), [
      { channel: 1, name: 'Front Gate', floor: 'Gatehouse' },
    ]);

    const boot = await (await get('/api/bootstrap', token)).json();
    assert.equal(boot.cameras[0].name, 'Front Gate');
    assert.equal(boot.cameras[0].floor, 'Gatehouse');
    // Other cameras keep their synthetic names and floors.
    assert.equal(boot.cameras[1].name, 'Parking Entry');
    assert.equal(boot.cameras[1].floor, 'Floor 1');

    // Partial update keeps the existing name.
    const partial = await (await put(1, { floor: 'Gate 2' })).json();
    assert.equal(partial.camera.name, 'Front Gate');
    assert.equal(partial.camera.floor, 'Gate 2');

    // Clearing both fields removes the override and restores the default name.
    const cleared = await (await put(1, { name: '', floor: '' })).json();
    assert.equal(cleared.camera.name, originalName);
    assert.equal(cleared.camera.hasOverride, false);
    assert.deepEqual(JSON.parse(fs.readFileSync(overridesFile, 'utf8')), []);

    assert.equal((await put(0, { name: 'x' })).status, 404);
    assert.equal((await put(17, { name: 'x' })).status, 404);
    const badJson = await fetch(`${gw.base}/api/cameras/2`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: '{nope',
    });
    assert.equal(badJson.status, 400);
    assert.equal((await badJson.json()).code, 'BAD_JSON');
    const noAuth = await fetch(`${gw.base}/api/cameras/2`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'x' }),
    });
    assert.equal(noAuth.status, 401);
  }

  // --- demo live HLS --------------------------------------------------------
  {
    const playlistRes = await get('/api/demo/live/1.m3u8', token);
    assert.equal(playlistRes.status, 200);
    assert.match(playlistRes.headers.get('content-type') || '', /mpegurl/);
    const playlist = await playlistRes.text();
    assert.match(playlist, /^#EXTM3U/);
    assert.match(playlist, /#EXT-X-MEDIA-SEQUENCE:\d+/);
    const segments = playlist.match(/\/api\/demo\/seg\/1\/seg_\d{3}\.ts\?seq=\d+/g) || [];
    assert.equal(segments.length, 5);
    const segRes = await get(segments[0], token);
    assert.equal(segRes.status, 200);
    assert.equal(segRes.headers.get('content-type'), 'video/mp2t');
    const bytes = new Uint8Array(await segRes.arrayBuffer());
    assert.ok(bytes.length > 1000, 'segment should contain video data');
    assert.equal(bytes[0], 0x47); // MPEG-TS sync byte

    const missing = await get('/api/demo/live/99.m3u8', token);
    assert.equal(missing.status, 503);
    assert.equal((await missing.json()).code, 'DEMO_MISSING');
    const unknownSeg = await get('/api/demo/seg/99/seg_000.ts', token);
    assert.equal(unknownSeg.status, 404);

    const posterRes = await get('/api/demo/poster/1.jpg', token);
    assert.equal(posterRes.status, 200);
    assert.equal(posterRes.headers.get('content-type'), 'image/jpeg');
    assert.equal((await get('/api/demo/poster/99.jpg', token)).status, 404);
  }

  // --- playback -------------------------------------------------------------
  {
    const now = new Date();
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const listRes = await get(`/api/playback/recordings?channel=1&date=${today}`, token);
    assert.equal(listRes.status, 200);
    const listing = await listRes.json();
    assert.equal(listing.channel, 1);
    assert.equal(listing.date, today);
    assert.equal(listing.source, 'demo');
    assert.equal(listing.partial, false);
    assert.ok(listing.recordings.length >= 1);
    assert.ok(listing.recordings[0].start < listing.recordings[0].end);

    const badList = await get('/api/playback/recordings?channel=1&date=27-12-2026', token);
    assert.equal(badList.status, 400);

    // Missing token is rejected before the session is created.
    const create = await fetch(`${gw.base}/api/playback/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ channel: 1, start: '2026-12-27 09:00:00', end: '2026-12-27 09:10:00' }),
    });
    assert.equal(create.status, 401);
    assert.equal((await create.json()).code, 'UNAUTHORIZED');

    const created = await fetch(`${gw.base}/api/playback/sessions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ channel: 1, start: '2026-12-27 09:00:00', end: '2026-12-27 09:10:00' }),
    });
    assert.equal(created.status, 201);
    const session = await created.json();
    assert.match(session.id, /^[0-9a-f]{18}$/);
    assert.equal(session.channel, 1);
    assert.equal(session.backend, 'demo');
    assert.equal(session.mode, 'vod');
    assert.equal(session.status, 'ready');
    assert.equal(session.complete, true);
    assert.equal(session.durationSeconds, 300);
    assert.equal(session.playlist, `/api/demo/playback/${session.id}/index.m3u8`);

    const vodRes = await get(session.playlist, token);
    assert.equal(vodRes.status, 200);
    const vod = await vodRes.text();
    assert.match(vod, /#EXT-X-PLAYLIST-TYPE:VOD/);
    assert.match(vod, /#EXT-X-ENDLIST/);

    const fetched = await get(`/api/playback/sessions/${session.id}`, token);
    assert.equal(fetched.status, 200);
    assert.equal((await fetched.json()).id, session.id);

    // Demo sessions serve their playlist directly (no filesystem segments).
    const sessionFile = await get(`/api/playback/hls/${session.id}/index.m3u8`, token);
    assert.equal(sessionFile.status, 404);

    const badCreate = await fetch(`${gw.base}/api/playback/sessions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ channel: 99, start: '2026-12-27 09:00:00', end: '2026-12-27 09:10:00' }),
    });
    assert.equal(badCreate.status, 400);
    assert.match((await badCreate.json()).error, /Invalid channel/);

    const stopped = await fetch(`${gw.base}/api/playback/sessions/${session.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(stopped.status, 204);
    const stoppedAgain = await fetch(`${gw.base}/api/playback/sessions/${session.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(stoppedAgain.status, 404);
    assert.equal((await get(`/api/playback/sessions/${session.id}`, token)).status, 404);
    assert.equal((await get(`/api/demo/playback/${session.id}/index.m3u8`, token)).status, 404);
  }

  // --- misc authenticated routes -------------------------------------------
  {
    const restart = await fetch(`${gw.base}/api/tunnel/restart`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(restart.status, 202);
    assert.equal((await restart.json()).tunnel.mode, 'demo');

    const unknown = await get('/api/does-not-exist', token);
    assert.equal(unknown.status, 404);
    assert.equal((await unknown.json()).code, 'NOT_FOUND');

    const rtc = await get('/api/rtc/stream.m3u8?src=cam_1_sub', token);
    // No go2rtc runs in demo mode, so the proxy reports the stream server offline (or passes through if one is running).
    assert.ok([200, 502, 504].includes(rtc.status), `unexpected rtc proxy status ${rtc.status}`);
    // Path traversal and unknown endpoints under /api/rtc/ are rejected before proxying.
    assert.equal((await get('/api/rtc/..%2f..%2fetc%2fpasswd', token)).status, 404);
    assert.equal((await get('/api/rtc/other', token)).status, 404);
  }

  // --- static TV app --------------------------------------------------------
  {
    const indexRes = await get('/');
    assert.equal(indexRes.status, 200);
    assert.match(indexRes.headers.get('content-type') || '', /text\/html/);
    assert.equal(indexRes.headers.get('access-control-allow-origin'), '*');
    const html = await indexRes.text();
    assert.match(html, /<div id="app"><\/div>/);
    const asset = html.match(/\/assets\/[A-Za-z0-9._-]+\.js/)?.[0];
    assert.ok(asset, 'index.html should reference a built JS bundle');
    const assetRes = await get(asset);
    assert.equal(assetRes.status, 200);
    assert.match(assetRes.headers.get('content-type') || '', /javascript/);
    assert.match(assetRes.headers.get('cache-control') || '', /max-age=3600/);

    const head = await fetch(`${gw.base}/`, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.ok(Number(head.headers.get('content-length')) > 0);

    // Unknown non-API path falls back to the SPA shell; traversal attempts do not.
    const spa = await get('/settings/anything');
    assert.equal(spa.status, 200);
    assert.match(await spa.text(), /<div id="app"><\/div>/);
    const traversal = await fetch(`${gw.base}/..%2f..%2fpackage.json`);
    assert.equal(traversal.status, 404);
  }

  // --- pairing lockout (last: locks 127.0.0.1 for five minutes) -------------
  {
    for (let i = 1; i <= 8; i += 1) {
      const res = await fetch(`${gw.base}/api/pair`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: '999999' }),
      });
      assert.equal(res.status, 401, `attempt ${i} should be 401`);
      const body = await res.json();
      if (i < 8) assert.match(body.error, new RegExp(`${8 - i} attempts? left`));
      else assert.match(body.error, /Too many incorrect attempts/);
    }
    const locked = await fetch(`${gw.base}/api/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: PAIR_CODE }),
    });
    assert.equal(locked.status, 429);
    const lockedBody = await locked.json();
    assert.equal(lockedBody.code, 'RATE_LIMITED');
    assert.ok(Number(locked.headers.get('retry-after')) >= 1);
    assert.match(lockedBody.error, /Too many attempts/);

    // Existing paired TVs are unaffected by a locked pairing endpoint.
    assert.equal((await get('/api/bootstrap', token)).status, 200);
  }
});

test('gateway HTTP API: pairing can be disabled after the TV is paired', async (t) => {
  const gw = await startGateway({ PAIRING_ENABLED: 'false' });
  t.after(() => gw.stop());

  const res = await fetch(`${gw.base}/api/pair`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: PAIR_CODE }),
  });
  assert.equal(res.status, 403);
  const body = await res.json();
  assert.equal(body.code, 'PAIRING_DISABLED');
  assert.match(body.error, /disabled/i);
  assert.match(gw.output.join(''), /Pairing\s+: disabled/);
});

test('gateway HTTP API: TRUST_PROXY rate-limits per forwarded client address', async (t) => {
  const gw = await startGateway({ TRUST_PROXY: '1' });
  t.after(() => gw.stop());

  const pair = (code, forwardedFor) =>
    fetch(`${gw.base}/api/pair`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(forwardedFor ? { 'X-Forwarded-For': forwardedFor } : {}),
      },
      body: JSON.stringify({ code }),
    });

  for (let i = 1; i <= 8; i += 1) {
    assert.equal((await pair('999999', '203.0.113.10')).status, 401);
  }
  // The locked client stays locked even when it prepends spoofed addresses:
  // the proxy-appended (right-most) address is the one that counts.
  assert.equal((await pair(PAIR_CODE, '203.0.113.10')).status, 429);
  assert.equal((await pair(PAIR_CODE, '198.51.100.77, 203.0.113.10')).status, 429);

  // A different client behind the same proxy is not affected and can pair.
  const other = await pair('246-810', '203.0.113.20, 10.0.0.2');
  assert.equal(other.status, 200);
  assert.match((await other.json()).token, /^[0-9a-f]{48}$/);
});
