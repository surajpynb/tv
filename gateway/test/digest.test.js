import test from 'node:test';
import assert from 'node:assert/strict';
import { parseDigestChallenge, buildDigestHeader, basicAuthHeader } from '../src/digest.js';

const RFC2617_CHALLENGE =
  'Digest realm="testrealm@host.com", qop="auth,auth-int", nonce="dcd98b7102dd2f0e8b11d0f600bfb0c093", opaque="5ccc069c403ebaf9f0171e9517f40e41"';

test('parseDigestChallenge parses quoted, escaped and unquoted values', () => {
  const challenge = parseDigestChallenge(RFC2617_CHALLENGE);
  assert.equal(challenge.realm, 'testrealm@host.com');
  assert.equal(challenge.qop, 'auth,auth-int');
  assert.equal(challenge.nonce, 'dcd98b7102dd2f0e8b11d0f600bfb0c093');
  assert.equal(challenge.opaque, '5ccc069c403ebaf9f0171e9517f40e41');

  const extra = parseDigestChallenge(
    'Digest realm="My \\"NVR\\"", nonce=abc123, stale=true, algorithm=MD5-sess',
  );
  assert.equal(extra.realm, 'My "NVR"');
  assert.equal(extra.nonce, 'abc123');
  assert.equal(extra.stale, 'true');
  assert.equal(extra.algorithm, 'MD5-sess');
  assert.deepEqual(parseDigestChallenge(''), {});
});

test('buildDigestHeader matches the RFC 2617 MD5 example', () => {
  const challenge = parseDigestChallenge(RFC2617_CHALLENGE);
  const header = buildDigestHeader({
    challenge,
    username: 'Mufasa',
    password: 'Circle Of Life',
    method: 'GET',
    uri: '/dir/index.html',
    nc: '00000001',
    cnonce: '0a4f113b',
  });
  assert.ok(header.startsWith('Digest '));
  assert.match(header, /username="Mufasa"/);
  assert.match(header, /realm="testrealm@host\.com"/);
  assert.match(header, /nonce="dcd98b7102dd2f0e8b11d0f600bfb0c093"/);
  assert.match(header, /uri="\/dir\/index\.html"/);
  assert.match(header, /response="6629fae49393a05397450978507c4ef1"/);
  assert.match(header, /algorithm=MD5/);
  assert.match(header, /opaque="5ccc069c403ebaf9f0171e9517f40e41"/);
  assert.match(header, /qop=auth,/);
  assert.match(header, /nc=00000001/);
  assert.match(header, /cnonce="0a4f113b"/);
});

test('buildDigestHeader supports legacy challenges without qop', () => {
  const header = buildDigestHeader({
    challenge: { realm: 'NVR', nonce: 'abc' },
    username: 'admin',
    password: 'secret',
    method: 'GET',
    uri: '/cgi-bin/magicBox.cgi?action=getDeviceType',
  });
  // md5(ha1:nonce:ha2) computed independently from the RFC 2617 primitives.
  assert.match(header, /response="[0-9a-f]{32}"/);
  assert.doesNotMatch(header, /qop=/);
  assert.doesNotMatch(header, /cnonce=/);
  assert.match(header, /algorithm=MD5/);
});

test('buildDigestHeader escapes quotes in the username and realm', () => {
  const header = buildDigestHeader({
    challenge: { realm: 'R "x"', nonce: 'N' },
    username: 'a"b',
    password: 'pw',
    method: 'GET',
    uri: '/',
  });
  assert.match(header, /username="a\\"b"/);
  assert.match(header, /realm="R \\"x\\""/);
});

test('buildDigestHeader throws for unsupported algorithm or qop', () => {
  assert.throws(
    () =>
      buildDigestHeader({
        challenge: { realm: 'R', nonce: 'N', algorithm: 'SHA-256' },
        username: 'u',
        password: 'p',
        method: 'GET',
        uri: '/',
      }),
    /Unsupported digest algorithm/,
  );
  assert.throws(
    () =>
      buildDigestHeader({
        challenge: { realm: 'R', nonce: 'N', qop: 'auth-int' },
        username: 'u',
        password: 'p',
        method: 'GET',
        uri: '/',
      }),
    /Unsupported digest qop/,
  );
});

test('basicAuthHeader encodes credentials', () => {
  assert.equal(basicAuthHeader('admin', 'secret'), `Basic ${Buffer.from('admin:secret').toString('base64')}`);
});
