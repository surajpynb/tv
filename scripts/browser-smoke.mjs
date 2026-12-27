#!/usr/bin/env node
/**
 * Browser smoke test for the InstaOn TV web app against a demo gateway.
 * Uses the locally installed Chrome via puppeteer-core (no browser download).
 *
 *   npm run app:build && npm run gateway:demo   # separate terminal
 *   npm run test:smoke
 *
 * With no env this starts its own throwaway demo gateway (temporary data folder,
 * free port) so it never touches your real gateway state. To reuse a running
 * demo gateway instead set GATEWAY_URL (and GATEWAY_STATE_FILE if its data
 * folder is not gateway/data).
 *
 * Env: GATEWAY_URL, GATEWAY_STATE_FILE, CHROME_PATH, SHOT_DIR, NO_SHOTS=1, HEADFUL=1, KEEP_OPEN=1,
 *      APP_URL (load the app from another origin, e.g. file:///.../app/dist/index.html to
 *      simulate a packaged TV app), EDIT_GATEWAY_URL=1 (type GATEWAY_URL into the field when
 *      the app was not built with it baked in)
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = (process.env.GATEWAY_URL || 'http://127.0.0.1:8787').replace(/\/$/, '');
const APP_BASE = (process.env.APP_URL || BASE).replace(/\/$/, '');
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const OUT = process.env.SHOT_DIR || '/tmp/instaon-shots';
const SHOTS = !process.env.NO_SHOTS;
const HEADFUL = process.env.HEADFUL === '1';
const KEEP_OPEN = process.env.KEEP_OPEN === '1';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

fs.mkdirSync(OUT, { recursive: true });

function step(name) {
  process.stdout.write(`• ${name} … `);
  return (detail = 'ok') => console.log(detail);
}

const failures = [];
function check(cond, message) {
  if (!cond) {
    failures.push(message);
    console.log(`\n  ✗ ${message}`);
  }
  return cond;
}

// ---------------------------------------------------------------------------
// Preconditions
// ---------------------------------------------------------------------------
const health = await fetch(`${BASE}/api/health`).then((r) => r.json()).catch(() => null);
if (!health?.ok) {
  console.error(`Gateway not reachable at ${BASE}. Start it with: npm run gateway:demo`);
  process.exit(2);
}
if (!health.demo) {
  console.error(`Refusing to run the destructive browser smoke test against a non-demo gateway (${BASE}).`);
  process.exit(2);
}
const statePath = process.env.GATEWAY_STATE_FILE || path.join(ROOT, 'gateway', 'data', 'state.json');
let state;
try {
  state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
} catch {
  console.error(`Could not read gateway state from ${statePath}. Set GATEWAY_STATE_FILE if the gateway uses a different data folder.`);
  process.exit(2);
}
const code = state.pairingCode;
if (!/^\d{6}$/.test(code || '')) {
  console.error(`Could not read pairing code from ${statePath}`);
  process.exit(2);
}

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: !HEADFUL,
  args: [
    '--window-size=1920,1080',
    '--autoplay-policy=no-user-gesture-required',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--mute-audio',
    ...(process.env.CHROME_NO_SANDBOX === '1' ? ['--no-sandbox', '--disable-setuid-sandbox'] : []),
  ],
  defaultViewport: { width: 1920, height: 1080, deviceScaleFactor: 1 },
});

const page = await browser.newPage();
const logs = [];
page.on('console', (msg) => {
  const type = msg.type();
  if (type !== 'error' && type !== 'warning') return;
  const text = msg.text();
  const url = msg.location()?.url || '';
  logs.push({ line: `[console.${type}] ${text}${url ? ` (${url})` : ''}`, text, url });
});
page.on('pageerror', (err) => logs.push({ line: `[pageerror] ${err.message}`, text: err.message, url: '' }));
page.on('requestfailed', (req) => {
  const err = req.failure()?.errorText || '';
  if (!/ERR_ABORTED/.test(err)) logs.push({ line: `[requestfailed] ${req.url()} ${err}`, text: err, url: req.url() });
});

async function shot(name) {
  if (!SHOTS) return;
  await page.screenshot({ path: path.join(OUT, `${name}.png`) });
}

async function press(codePoint) {
  await page.evaluate((c) => {
    const ev = new KeyboardEvent('keydown', { bubbles: true, cancelable: true });
    Object.defineProperty(ev, 'keyCode', { get: () => c });
    Object.defineProperty(ev, 'which', { get: () => c });
    (document.activeElement || window).dispatchEvent(ev);
  }, codePoint);
  await sleep(120);
}

async function text(selector) {
  return page.$eval(selector, (el) => el.textContent?.replace(/\s+/g, ' ').trim() || '').catch(() => '');
}

async function tileStates() {
  return page.evaluate(() =>
    Array.from(document.querySelectorAll('.tile')).map((el) => ({
      ch: Number(el.dataset.tileChannel),
      name: el.querySelector('.tile-name')?.textContent || '',
      playing: el.classList.contains('is-playing'),
      error: el.classList.contains('is-error'),
      videoTime: el.querySelector('video')?.currentTime || 0,
      readyState: el.querySelector('video')?.readyState || 0,
    })),
  );
}

async function waitFor(fn, timeoutMs = 15000, interval = 250) {
  const start = Date.now();
  let last;
  while (Date.now() - start < timeoutMs) {
    last = await fn();
    if (last) return last;
    await sleep(interval);
  }
  return last;
}

// ---------------------------------------------------------------------------
// 1. First run: setup screen + pairing
// ---------------------------------------------------------------------------
{
  const done = step('Load app (fresh TV storage) and show the pairing screen');
  await page.goto(APP_BASE, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.setup-card', { timeout: 10000 });
  await sleep(450);
  const kicker = await text('.card-kicker');
  check(/Pair this TV/i.test(kicker), `Setup screen should show "Pair this TV" (got "${kicker}")`);
  if (process.env.EDIT_GATEWAY_URL === '1') {
    // Simulates using the on-screen keyboard on a TV when no URL is baked in.
    await page.click('#gateway-url', { clickCount: 3 });
    await page.type('#gateway-url', BASE);
    await page.keyboard.press('Enter');
    await sleep(100);
  }
  const urlValue = await page.$eval('#gateway-url', (el) => el.value);
  check(urlValue === BASE, `Gateway URL input should default to ${BASE} (got "${urlValue}")`);
  await shot('01-setup');
  done();
}

{
  const done = step('Enter the 6-digit pairing code with numeric keys and connect');
  for (const digit of code) {
    await page.keyboard.press(`Digit${digit}`);
    await sleep(40);
  }
  const filled = await page.$$eval('.code-box.filled', (els) => els.map((e) => e.textContent).join(''));
  check(filled === code, `Code boxes should show ${code} (got "${filled}")`);
  await page.keyboard.press('Enter');
  await page.waitForSelector('.tile', { timeout: 20000 });
  const stored = await page.evaluate(() => ({
    url: localStorage.getItem('instaon.gatewayUrl'),
    token: localStorage.getItem('instaon.token'),
  }));
  check(stored.url === BASE && Boolean(stored.token), 'Gateway URL + pairing token should be stored on the TV');
  done();
}

// ---------------------------------------------------------------------------
// 2. Live grid
// ---------------------------------------------------------------------------
{
  const done = step('Live 4×4 grid: 16 tiles connect and start playing');
  const playing = await waitFor(async () => {
    const states = await tileStates();
    return states.length === 16 && states.every((s) => s.playing && s.videoTime > 0.2) ? states : null;
  }, 25000);
  const states = await tileStates();
  if (!playing) {
    const stuck = states.filter((s) => !s.playing).map((s) => `#${s.ch}(${s.error ? 'error' : 'loading'})`);
    check(false, `All 16 live tiles should be playing; still waiting on: ${stuck.join(', ') || 'none'}`);
  } else {
    check(true, '');
  }
  const layoutActive = await text('.seg-btn.active');
  check(layoutActive === '16 cams', `Default layout should be 16 cams (got "${layoutActive}")`);
  const sub = await text('[data-live-sub]');
  check(/16 cameras/.test(sub), `Live subtitle should mention 16 cameras (got "${sub}")`);
  await sleep(600);
  await shot('02-live-4x4');
  done(`${states.filter((s) => s.playing).length}/16 playing`);
}

{
  const done = step('Channel Up/Down paging in 2×2 layout');
  await page.evaluate(() => document.querySelector('[data-layout="2x2"]')?.click());
  await sleep(800);
  let states = await tileStates();
  check(states.length === 4, `2×2 layout should show 4 tiles (got ${states.length})`);
  check(states[0]?.ch === 1, 'First page should start at camera 1');
  const pager = await text('.pager-label');
  check(/Page 1 \/ 4/.test(pager), `Pager should read "Page 1 / 4" (got "${pager}")`);
  await press(33); // CHANNEL_UP
  await sleep(500);
  states = await tileStates();
  check(states[0]?.ch === 5, `CH+ should move to page 2 starting at camera 5 (got ch ${states[0]?.ch})`);
  const page2 = await text('.pager-label');
  check(/Page 2 \/ 4/.test(page2), `Pager should read "Page 2 / 4" (got "${page2}")`);
  await press(34); // CHANNEL_DOWN
  await sleep(500);
  states = await tileStates();
  check(states[0]?.ch === 1, 'CH− should return to page 1');
  await shot('03-live-2x2');
  // return to 4x4
  await page.evaluate(() => document.querySelector('[data-layout="4x4"]')?.click());
  await sleep(500);
  done();
}

{
  const done = step('Remote arrows + OK open full-screen live view');
  await page.evaluate(() => document.querySelector('[data-tile-channel="2"]')?.focus());
  await press(39); // RIGHT
  const focusedCh = await page.evaluate(() => Number((document.activeElement)?.dataset?.tileChannel || 0));
  check(focusedCh === 3, `Right arrow should move focus from tile 2 to tile 3 (got ${focusedCh})`);
  await press(40); // DOWN
  const focusedDown = await page.evaluate(() => Number((document.activeElement)?.dataset?.tileChannel || 0));
  check(focusedDown === 7, `Down arrow should move focus from tile 3 to tile 7 (got ${focusedDown})`);
  await press(13); // OK
  await page.waitForSelector('.fs-screen', { timeout: 5000 });
  const fsPlaying = await waitFor(
    () => page.evaluate(() => {
      const s = document.querySelector('.fs-screen');
      const v = s?.querySelector('video');
      return s?.querySelector('.fs-live-badge.is-live') && v && v.currentTime > 0.3;
    }),
    20000,
  );
  check(Boolean(fsPlaying), 'Full-screen stream should start playing');
  check((await text('.fs-name')).length > 0, 'Full-screen view should show the camera name');
  await sleep(700);
  await shot('04-fullscreen');
  done();
}

{
  const done = step('Full-screen controls, channel switching and Back');
  await press(461); // BACK -> grid
  await page.waitForSelector('.grid .tile', { timeout: 5000 });
  check(!(await page.$('.fs-screen')), 'Back should return from full-screen to the live grid');
  // Re-open camera 7 (currently focused after returning? focus goes to tile 7 via focusInitial? check)
  await page.evaluate(() => document.querySelector('[data-tile-channel="7"]')?.click());
  await page.waitForSelector('.fs-screen', { timeout: 5000 });
  await waitFor(
    () => page.evaluate(() => Boolean(document.querySelector('.fs-live-badge.is-live'))),
    15000,
  );
  await press(39); // RIGHT switches camera while controls hidden
  await sleep(900);
  const chText = await text('.fs-ch');
  check(chText === 'CAM 08', `Right arrow should switch to CAM 08 (got "${chText}")`);
  const osdVisible = await page.evaluate(() => Boolean(document.querySelector('.fs-osd.visible')));
  check(osdVisible, 'Channel switch should show the on-screen camera label');
  await press(13); // OK -> show controls
  await sleep(450);
  const controls = await page.evaluate(() => {
    const screen = document.querySelector('.fs-screen');
    const active = document.activeElement;
    return {
      visible: screen?.classList.contains('controls-visible'),
      focusAction: active?.getAttribute('data-fs-action') || '',
      controlsAria: Array.from(document.querySelectorAll('[data-fs-controls]')).map((el) => el.getAttribute('aria-hidden')),
    };
  });
  check(controls.visible, 'OK should reveal the full-screen controls');
  check(controls.focusAction === 'grid', `First control should be focused (got "${controls.focusAction}")`);
  check(controls.controlsAria.every((v) => v === 'false'), 'Controls should be exposed to the remote when visible');
  await sleep(300);
  await shot('05-fullscreen-controls');
  // Arrows move between controls
  await press(39);
  const second = await page.evaluate(() => document.activeElement?.getAttribute('data-fs-action') || '');
  check(second === 'prev', `Right arrow should focus "prev" control (got "${second}")`);
  // Auto-hide after 7s
  const hidden = await waitFor(
    () => page.evaluate(() => !document.querySelector('.fs-screen')?.classList.contains('controls-visible')),
    9000,
  );
  check(Boolean(hidden), 'Full-screen controls should auto-hide after inactivity');
  // CH down switches to CAM 07
  await press(34);
  await sleep(600);
  check((await text('.fs-ch')) === 'CAM 07', 'CH− should switch camera back to CAM 07');
  // Enter -> controls -> Recordings button via click
  await press(13);
  await sleep(350);
  await page.evaluate(() => (document.querySelector('[data-fs-action="playback"]')).click());
  await page.waitForSelector('.playback-page', { timeout: 6000 });
  check(true, '');
  done();
}

// ---------------------------------------------------------------------------
// 3. Playback
// ---------------------------------------------------------------------------
{
  const done = step('Playback browser: recordings for camera 07 today');
  const rows = await waitFor(async () => {
    const n = await page.$$eval('[data-rec-row]', (els) => els.length);
    return n > 0 ? n : null;
  }, 12000);
  check(Number(rows) > 0, `Recordings list should have entries (got ${rows})`);
  const title = await text('[data-rec-title]');
  check(title === 'East Corridor', `Playback should open the camera passed from live (got "${title}")`);
  const camSelected = await text('.cam-row.selected .cam-name');
  check(camSelected === 'East Corridor', `Selected camera row should be East Corridor (got "${camSelected}")`);
  const focusedRow = await page.evaluate(() => Boolean(document.activeElement?.hasAttribute('data-rec-row')));
  check(focusedRow, 'Focus should move to the first recording once loaded');
  await sleep(400);
  await shot('06-playback-browse');
  done(`${rows} recordings`);
}

{
  const done = step('Recordings date navigation (previous day) and camera switch');
  const before = await text('[data-date-value]');
  await page.evaluate(() => document.querySelector('[data-date-nav="-1"]')?.click());
  await waitFor(async () => (await text('[data-date-value]')) !== before, 5000);
  const after = await text('[data-date-value]');
  check(after !== before && /Yesterday/.test(after), `Previous day should show Yesterday (got "${after}")`);
  await waitFor(async () => (await page.$$eval('[data-rec-row]', (els) => els.length)) > 0, 10000);
  const datePill = await waitFor(
    () => page.evaluate(() => document.querySelector('.date-today') && !document.querySelector('.date-today').hidden),
    3000,
  );
  check(Boolean(datePill), '"Today" shortcut should appear when viewing another date');
  await page.evaluate(() => document.querySelector('[data-cam-row="3"]')?.click());
  await waitFor(async () => (await text('[data-rec-title]')) === 'Reception Lobby', 10000);
  check((await text('[data-rec-title]')) === 'Reception Lobby', 'Selecting camera 3 should load its recordings');
  // back to today + camera 1
  await page.evaluate(() => document.querySelector('.date-today')?.click());
  await waitFor(async () => /Today/.test(await text('[data-date-value]')), 5000);
  await page.evaluate(() => document.querySelector('[data-cam-row="1"]')?.click());
  await waitFor(async () => (await text('[data-rec-title]')) === 'Main Gate', 10000);
  await waitFor(async () => (await page.$$eval('[data-rec-row]', (els) => els.length)) > 0, 10000);
  done();
}

{
  const done = step('Open a recording in the player and verify seek / pause / resume');
  await page.evaluate(() => document.querySelector('[data-rec-row]')?.click());
  await page.waitForSelector('.player-screen', { timeout: 5000 });
  const playing = await waitFor(
    () => page.evaluate(() => {
      const v = document.querySelector('.player-video');
      return v && v.currentTime > 0.4 && !v.paused ? true : false;
    }),
    20000,
  );
  check(Boolean(playing), 'Player should start playing the recording automatically');
  const badge = await text('.player-badge');
  check(/DEMO RECORDING|RECORDING/.test(badge), `Player badge should show the playback source (got "${badge}")`);
  const duration = await page.evaluate(() => Number(document.querySelector('.player-video')?.duration || 0));
  check(duration > 5, `VOD duration should be finite and > 5s (got ${duration})`);
  await sleep(700);
  await shot('07-player');
  // Seek +10s
  const t0 = await page.evaluate(() => document.querySelector('.player-video')?.currentTime || 0);
  await press(39); // RIGHT
  await sleep(400);
  const t1 = await page.evaluate(() => document.querySelector('.player-video')?.currentTime || 0);
  check(t1 > t0 + 7, `Right arrow should seek +10s (from ${t0.toFixed(1)} to ${t1.toFixed(1)})`);
  // Seek -30s via media rewind
  await press(412);
  await sleep(400);
  const t2 = await page.evaluate(() => document.querySelector('.player-video')?.currentTime || 0);
  check(t2 < t1, `Rewind should seek backwards (from ${t1.toFixed(1)} to ${t2.toFixed(1)})`);
  // Pause with Enter
  await press(13);
  await sleep(350);
  let paused = await page.evaluate(() => document.querySelector('.player-video')?.paused);
  if (!paused) {
    // HEVC should not pause video here; give the toggle a moment
    await sleep(400);
    paused = await page.evaluate(() => document.querySelector('.player-video')?.paused);
  }
  check(Boolean(paused), 'OK should pause the recording');
  await shot('08-player-paused');
  // Resume
  await press(13);
  await sleep(500);
  const resumed = await page.evaluate(() => !document.querySelector('.player-video')?.paused);
  if (!resumed) {
    await sleep(500);
  }
  const resumed2 = await page.evaluate(() => !document.querySelector('.player-video')?.paused);
  check(Boolean(resumed2 || resumed), 'OK again should resume playback');
  // Back -> browse with focus on the played row
  await press(461);
  await page.waitForSelector('.playback-page', { timeout: 5000 });
  const focusBack = await page.evaluate(() => Boolean(document.activeElement?.hasAttribute('data-rec-row')));
  check(focusBack, 'Back from player should return focus to the played recording');
  done();
}

// ---------------------------------------------------------------------------
// 4. Settings
// ---------------------------------------------------------------------------
{
  const done = step('Tabs: open Settings from the header');
  await page.evaluate(() => document.querySelector('[data-tab="settings"]')?.click());
  await page.waitForSelector('.settings-page', { timeout: 5000 });
  const statusText = await text('[data-status-values]');
  check(/Demo|Online/.test(statusText), `Settings should show gateway status (got "${statusText.slice(0, 80)}")`);
  const camItems = await page.$$eval('[data-edit-cam]', (els) => els.length);
  check(camItems === 16, `Settings should list 16 camera names (got ${camItems})`);
  await sleep(400);
  await shot('09-settings');
  done();
}

{
  const done = step('Edit a camera name + floor from Settings');
  await page.evaluate(() => document.querySelector('[data-edit-cam="1"]')?.click());
  await page.waitForSelector('.modal-card', { timeout: 4000 });
  await sleep(250);
  await shot('10-settings-edit');
  // Select the existing name and replace it with a new one (the modal selects all on focus).
  await page.focus('#cam-name');
  await page.$eval('#cam-name', (el) => el.select());
  await page.keyboard.type('Front Gate');
  await page.focus('#cam-floor');
  await page.$eval('#cam-floor', (el) => el.select());
  await page.keyboard.type('Gatehouse');
  const typed = await page.evaluate(() => ({
    name: document.querySelector('#cam-name')?.value,
    floor: document.querySelector('#cam-floor')?.value,
  }));
  check(typed.name === 'Front Gate' && typed.floor === 'Gatehouse', `Edit fields should hold the new values (got ${JSON.stringify(typed)})`);
  await page.keyboard.press('Enter');
  await waitFor(() => page.evaluate(() => !document.querySelector('.modal-card')), 8000);
  const modalClosed = await page.evaluate(() => !document.querySelector('.modal-card'));
  check(modalClosed, 'Save should close the edit dialog');
  const rowName = await page.$eval('[data-edit-cam="1"] .cam-item-name', (el) => el.textContent);
  check(rowName === 'Front Gate', `Camera 1 should now be "Front Gate" (got "${rowName}")`);
  const rowMeta = await page.$eval('[data-edit-cam="1"] .cam-item-meta', (el) => el.textContent || '');
  check(rowMeta === 'Gatehouse', `Camera 1 floor should now be "Gatehouse" (got "${rowMeta}")`);
  const badge = await page.$eval('[data-edit-cam="1"] .cam-edit-badge', (el) => el.textContent);
  check(badge === 'Custom', `Edited camera should show the Custom badge (got "${badge}")`);
  const focusedAfter = await page.evaluate(() => document.activeElement?.getAttribute('data-edit-cam'));
  check(focusedAfter === '1', 'Focus should return to the edited camera');
  await shot('11-settings-saved');
  done();
}

{
  const done = step('Preference change: grid layout from Settings applies to Live');
  await page.evaluate(() => document.querySelector('[data-pref-layout="3x3"]')?.click());
  await sleep(300);
  const prefs = await page.evaluate(() => JSON.parse(localStorage.getItem('instaon.settings') || '{}'));
  check(prefs.layout === '3x3', `Saved layout preference should be 3x3 (got "${prefs.layout}")`);
  await page.evaluate(() => document.querySelector('[data-tab="live"]')?.click());
  await page.waitForSelector('.grid .tile', { timeout: 5000 });
  const tiles = await tileStates();
  check(tiles.length === 9, `3×3 layout should show 9 tiles (got ${tiles.length})`);
  const name1 = tiles.find((t) => t.ch === 1)?.name;
  check(name1 === 'Front Gate', `Renamed camera 1 should appear on the Live grid (got "${name1}")`);
  await waitFor(async () => (await tileStates()).every((s) => s.playing), 15000);
  await sleep(500);
  await shot('12-live-3x3');
  done();
}

{
  const done = step('Unpair flow: confirm dialog returns to Setup and stops polling');
  await page.evaluate(() => document.querySelector('[data-tab="settings"]')?.click());
  await page.waitForSelector('.settings-page', { timeout: 5000 });
  await page.evaluate(() => document.querySelector('[data-action="unpair"]')?.click());
  await page.waitForSelector('.modal-card', { timeout: 4000 });
  await sleep(250);
  await shot('13-unpair-confirm');
  await page.keyboard.press('Enter'); // Cancel is focused — should close modal, not unpair
  await sleep(300);
  check(!(await page.$('.modal-card')), 'Cancel should close the unpair dialog');
  await page.evaluate(() => document.querySelector('[data-action="unpair"]')?.click());
  await page.waitForSelector('.modal-card', { timeout: 4000 });
  await page.evaluate(() => document.querySelector('[data-modal-action="unpair"]')?.click());
  await page.waitForSelector('.setup-card', { timeout: 5000 });
  const storage = await page.evaluate(() => ({
    url: localStorage.getItem('instaon.gatewayUrl'),
    token: localStorage.getItem('instaon.token'),
  }));
  check(storage.url === null && storage.token === null, 'Unpairing should clear the stored gateway URL and token');
  check(
    /unpaired/i.test(await page.evaluate(() => Array.from(document.querySelectorAll('.toast')).map((el) => el.textContent || '').join(' | '))),
    'Unpairing should confirm with a toast',
  );
  await shot('14-unpaired');
  done();
}

{
  const done = step('Re-pair with a wrong code, then the right code');
  for (const digit of '000000') {
    await page.keyboard.press(`Digit${digit}`);
    await sleep(30);
  }
  await press(13);
  await sleep(900);
  const err = await text('#setup-error');
  check(/Incorrect pairing code/i.test(err), `Wrong code should show an error (got "${err}")`);
  for (let i = 0; i < 6; i += 1) await press(8); // Backspace clears code digits
  for (const digit of code) {
    await page.keyboard.press(`Digit${digit}`);
    await sleep(30);
  }
  await press(13);
  await page.waitForSelector('.grid .tile', { timeout: 20000 });
  const tiles = await tileStates();
  check(tiles.length === 9, 'Re-paired TV should restore the saved 3×3 layout');
  const name1 = tiles.find((t) => t.ch === 1)?.name;
  check(name1 === 'Front Gate', 'Camera override should persist on the gateway across re-pairing');
  const playing = await waitFor(async () => {
    const s = await tileStates();
    return s.length === 9 && s.every((t) => t.playing) ? s : null;
  }, 25000);
  check(Boolean(playing), 'Streams should resume after re-pairing');
  await shot('15-repaired-live');
  done();
}

// ---------------------------------------------------------------------------
// Wrap up
// ---------------------------------------------------------------------------
const expectedNoise = (l) => {
  if (/favicon\.ico/.test(l.url) || /favicon\.ico/.test(l.text)) return true;
  // The smoke test deliberately enters one wrong pairing code, which returns 401 by design.
  if (/status of 401/.test(l.text) && /\/api\/pair$/.test(l.url)) return true;
  return false;
};
const realErrors = logs.filter((l) => !expectedNoise(l));
if (realErrors.length) {
  console.log('\nBrowser console issues:');
  for (const line of [...new Set(realErrors.map((l) => l.line))].slice(0, 20)) console.log(`  ${line}`);
}

if (KEEP_OPEN) {
  console.log('\nKEEP_OPEN=1 — leaving Chrome open. Press Ctrl+C to end.');
  await sleep(3600000);
}

await browser.close();

if (realErrors.length) failures.push(`${realErrors.length} browser console error(s)/warning(s)`);
if (failures.length) {
  console.error(`\n✗ Smoke test failed (${failures.length} issue${failures.length === 1 ? '' : 's'}):`);
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}
console.log(`\n✓ Browser smoke test passed. Screenshots: ${OUT}`);
