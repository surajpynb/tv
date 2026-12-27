import test from 'node:test';
import assert from 'node:assert/strict';
import { PairingGuard, extractToken } from '../src/auth.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('PairingGuard locks an address after the maximum number of failures', () => {
  const guard = new PairingGuard({ windowMs: 1000, maxAttempts: 3, lockoutMs: 80 });
  try {
    const ip = '192.168.1.50';
    assert.deepEqual(guard.check(ip), { allowed: true });
    assert.equal(guard.fail(ip), 2);
    assert.equal(guard.fail(ip), 1);
    assert.deepEqual(guard.check(ip), { allowed: true });
    assert.equal(guard.fail(ip), 0);

    const locked = guard.check(ip);
    assert.equal(locked.allowed, false);
    assert.ok(locked.retryAfterSeconds >= 1);
    // Other addresses are unaffected.
    assert.deepEqual(guard.check('192.168.1.51'), { allowed: true });
  } finally {
    guard.stop();
  }
});

test('PairingGuard unlocks after the lockout expires', async () => {
  const guard = new PairingGuard({ windowMs: 1000, maxAttempts: 2, lockoutMs: 30 });
  try {
    const ip = '10.0.0.7';
    guard.fail(ip);
    assert.equal(guard.fail(ip), 0);
    assert.equal(guard.check(ip).allowed, false);
    await sleep(45);
    assert.deepEqual(guard.check(ip), { allowed: true });
    // The failure counter was reset when the lockout was applied.
    assert.equal(guard.fail(ip), 1);
  } finally {
    guard.stop();
  }
});

test('PairingGuard forgets failures after a successful pairing and outside the window', async () => {
  const guard = new PairingGuard({ windowMs: 30, maxAttempts: 3, lockoutMs: 1000 });
  try {
    guard.fail('a');
    guard.fail('a');
    guard.success('a');
    assert.equal(guard.fail('a'), 2);

    guard.fail('b');
    guard.fail('b');
    await sleep(45);
    assert.equal(guard.fail('b'), 2);
  } finally {
    guard.stop();
  }
});

test('extractToken accepts Bearer, X-Gateway-Token and query tokens', () => {
  assert.equal(
    extractToken({ headers: { authorization: 'Bearer  secret-token ' } }, new URL('http://gw/api/bootstrap')),
    'secret-token',
  );
  assert.equal(
    extractToken({ headers: { authorization: 'bearer lowercase' } }, new URL('http://gw/api/bootstrap')),
    'lowercase',
  );
  assert.equal(
    extractToken({ headers: { 'x-gateway-token': ' header-token ' } }, new URL('http://gw/api/bootstrap')),
    'header-token',
  );
  assert.equal(
    extractToken({ headers: {} }, new URL('http://gw/api/rtc/stream.m3u8?src=x&token=query-token')),
    'query-token',
  );
  assert.equal(
    extractToken(
      { headers: { authorization: 'Bearer header-wins', 'x-gateway-token': 'header' } },
      new URL('http://gw/api/x?token=query'),
    ),
    'header-wins',
  );
  assert.equal(extractToken({ headers: {} }, new URL('http://gw/api/health')), '');
  assert.equal(extractToken({ headers: { authorization: 'Basic abc' } }, new URL('http://gw/api/x')), '');
});
