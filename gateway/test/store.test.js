import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store, normalizePairingCode, tokensEqual } from '../src/store.js';

function tempDataDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'instaon-store-'));
}

test('Store.init creates a persistent state file with 0600 permissions', () => {
  const dataDir = tempDataDir();
  const store = new Store({ dataDir, auth: {} });
  const state = store.init();
  assert.match(state.pairingCode, /^\d{6}$/);
  assert.match(state.token, /^[0-9a-f]{48}$/);
  assert.match(state.gatewayId, /^[0-9a-f]{8}$/);
  assert.ok(!Number.isNaN(Date.parse(state.createdAt)));

  const stateFile = path.join(dataDir, 'state.json');
  assert.equal(fs.statSync(stateFile).mode & 0o777, 0o600);
  const onDisk = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  assert.deepEqual(onDisk, state);

  // A second store (gateway restart) keeps the same pairing code, token and id.
  const reopened = new Store({ dataDir, auth: {} });
  const again = reopened.init();
  assert.equal(again.pairingCode, state.pairingCode);
  assert.equal(again.token, state.token);
  assert.equal(again.gatewayId, state.gatewayId);
  assert.equal(again.createdAt, state.createdAt);
});

test('Store.init honours explicit pairing code and gateway token overrides', () => {
  const dataDir = tempDataDir();
  fs.writeFileSync(
    path.join(dataDir, 'state.json'),
    JSON.stringify({ pairingCode: '111111', token: 'a'.repeat(48), gatewayId: 'deadbeef', createdAt: '2026-01-01T00:00:00.000Z' }),
  );
  const store = new Store({
    dataDir,
    auth: { pairingCode: '654321', token: 'b'.repeat(48) },
  });
  const state = store.init();
  assert.equal(state.pairingCode, '654321');
  assert.equal(state.token, 'b'.repeat(48));
  // gatewayId / createdAt are preserved from the existing state.
  assert.equal(state.gatewayId, 'deadbeef');
  assert.equal(state.createdAt, '2026-01-01T00:00:00.000Z');
  assert.equal(fs.statSync(path.join(dataDir, 'state.json')).mode & 0o777, 0o600);
});

test('camera overrides persist, update and clear', () => {
  const dataDir = tempDataDir();
  const store = new Store({ dataDir, auth: {} });
  store.init();
  const overridesFile = path.join(dataDir, 'cameras.json');

  assert.equal(store.overrideFor(1), undefined);
  assert.deepEqual(store.reloadOverrides(), []);

  const saved = store.setOverride(1, { name: '  Main Gate  ', floor: ' Floor 1 ' });
  assert.deepEqual(saved, { channel: 1, name: 'Main Gate', floor: 'Floor 1' });
  store.setOverride(3, { name: 'Reception', floor: '' });
  store.setOverride(2, { name: 'Parking', floor: 'Basement' });
  assert.equal(fs.statSync(overridesFile).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(fs.readFileSync(overridesFile, 'utf8')), [
    { channel: 1, name: 'Main Gate', floor: 'Floor 1' },
    { channel: 2, name: 'Parking', floor: 'Basement' },
    { channel: 3, name: 'Reception', floor: '' },
  ]);

  // Update only the floor: the existing name is preserved.
  const updated = store.setOverride(1, { floor: 'Ground floor' });
  assert.deepEqual(updated, { channel: 1, name: 'Main Gate', floor: 'Ground floor' });

  // Clearing both fields removes the override entirely.
  assert.equal(store.setOverride(2, { name: '', floor: '' }), null);
  assert.equal(store.overrideFor(2), undefined);
  assert.equal(store.overrideFor(1).name, 'Main Gate');

  // A fresh Store instance reloads overrides from disk (gateway restart).
  const reopened = new Store({ dataDir, auth: {} });
  reopened.init();
  assert.equal(reopened.overrideFor(1).name, 'Main Gate');
  assert.equal(reopened.overrideFor(3).floor, '');
  assert.equal(reopened.overrideFor(2), undefined);
});

test('camera overrides tolerate a malformed file and reject bad channels', () => {
  const dataDir = tempDataDir();
  fs.writeFileSync(path.join(dataDir, 'cameras.json'), '{ not json');
  const store = new Store({ dataDir, auth: {} });
  store.init();
  assert.deepEqual(store.reloadOverrides(), []);
  assert.throws(() => store.setOverride(0, { name: 'x' }), /Invalid channel/);
  assert.throws(() => store.setOverride('abc', { name: 'x' }), /Invalid channel/);
});

test('pairing code normalization and constant-time token comparison', () => {
  assert.equal(normalizePairingCode(' 123 456\n'), '123456');
  assert.equal(normalizePairingCode('123-456'), '123456');
  assert.equal(normalizePairingCode(null), '');
  assert.equal(tokensEqual('abc123', 'abc123'), true);
  assert.equal(tokensEqual('abc123', 'abc124'), false);
  assert.equal(tokensEqual('abc123', 'abc1234'), false);
  assert.equal(tokensEqual('', ''), true);
  assert.equal(tokensEqual(undefined, ''), true);
});
