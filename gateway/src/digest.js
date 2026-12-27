import crypto from 'node:crypto';

/** Parse a `WWW-Authenticate: Digest ...` header into a key/value map. */
export function parseDigestChallenge(header) {
  const challenge = {};
  const text = String(header || '').replace(/^Digest\s+/i, '');
  const re = /([a-zA-Z0-9_-]+)=(?:"((?:[^"\\]|\\.)*)"|([^,\s]+))/g;
  let match;
  while ((match = re.exec(text))) {
    const value = match[2] !== undefined ? match[2].replace(/\\(.)/g, '$1') : match[3];
    challenge[match[1].toLowerCase()] = value;
  }
  return challenge;
}

function md5(value) {
  return crypto.createHash('md5').update(value).digest('hex');
}

/**
 * Build an RFC 2617 Digest Authorization header.
 * Exported separately so the algorithm can be unit-tested against known vectors.
 */
export function buildDigestHeader({ challenge, username, password, method, uri, nc = '00000001', cnonce }) {
  const realm = challenge.realm || '';
  const nonce = challenge.nonce || '';
  const opaque = challenge.opaque;
  const algorithm = (challenge.algorithm || 'MD5').toUpperCase();
  if (algorithm !== 'MD5' && algorithm !== 'MD5-SESS') {
    throw new Error(`Unsupported digest algorithm: ${algorithm}`);
  }
  const qopOptions = (challenge.qop || '').split(',').map((q) => q.trim()).filter(Boolean);
  const qop = qopOptions.includes('auth') ? 'auth' : qopOptions[0] || '';
  if (qop && qop !== 'auth') {
    throw new Error(`Unsupported digest qop: ${qop}`);
  }
  const ha1Base = md5(`${username}:${realm}:${password}`);
  const ha1 = algorithm === 'MD5-SESS' ? md5(`${ha1Base}:${nonce}:${cnonce}`) : ha1Base;
  const ha2 = md5(`${method}:${uri}`);
  const response = qop
    ? md5(`${ha1}:${nonce}:${nc}:${cnonce}:${qop}:${ha2}`)
    : md5(`${ha1}:${nonce}:${ha2}`);
  const parts = [
    `username="${username.replace(/"/g, '\\"')}"`,
    `realm="${realm.replace(/"/g, '\\"')}"`,
    `nonce="${nonce}"`,
    `uri="${uri}"`,
    `response="${response}"`,
  ];
  if (algorithm) parts.push(`algorithm=${algorithm}`);
  if (opaque !== undefined) parts.push(`opaque="${opaque}"`);
  if (qop) {
    parts.push(`qop=${qop}`, `nc=${nc}`, `cnonce="${cnonce}"`);
  }
  return `Digest ${parts.join(', ')}`;
}

export function basicAuthHeader(username, password) {
  return `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`;
}

function makeCnonce() {
  return crypto.randomBytes(8).toString('hex');
}

/**
 * fetch() with HTTP Digest (or Basic) authentication.
 * Retries once when a nonce goes stale (`stale=true`).
 */
export async function digestFetch(url, options = {}) {
  const {
    username = '',
    password = '',
    method = options.method || 'GET',
    headers = {},
    timeoutMs = 30000,
    signal,
    ...fetchOptions
  } = options;
  const target = new URL(url);
  const uri = `${target.pathname}${target.search}`;

  if (!username) {
    return fetchWithTimeout(url, { ...fetchOptions, method, headers, signal, timeoutMs });
  }

  const first = await fetchWithTimeout(url, {
    ...fetchOptions,
    method,
    headers,
    signal,
    timeoutMs,
  });
  if (first.status !== 401) return first;

  const www = first.headers.get('www-authenticate') || '';
  await first.body?.cancel().catch(() => {});
  if (/^Basic/i.test(www)) {
    return fetchWithTimeout(url, {
      ...fetchOptions,
      method,
      headers: { ...headers, Authorization: basicAuthHeader(username, password) },
      signal,
      timeoutMs,
    });
  }
  if (!/^Digest/i.test(www)) {
    throw new Error(`Device returned 401 without a supported challenge (${www.slice(0, 80)})`);
  }

  let challenge = parseDigestChallenge(www);
  let cnonce = makeCnonce();
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const authorization = buildDigestHeader({
      challenge,
      username,
      password,
      method,
      uri,
      cnonce,
    });
    const res = await fetchWithTimeout(url, {
      ...fetchOptions,
      method,
      headers: { ...headers, Authorization: authorization },
      signal,
      timeoutMs,
    });
    if (res.status !== 401) return res;
    const nextWww = res.headers.get('www-authenticate') || '';
    await res.body?.cancel().catch(() => {});
    const nextChallenge = parseDigestChallenge(nextWww);
    const stale = String(nextChallenge.stale || '').toLowerCase() === 'true';
    if (!stale || !nextChallenge.nonce || attempt === 1) {
      const err = new Error('Device rejected the username or password (401)');
      err.code = 'AUTH_FAILED';
      throw err;
    }
    challenge = nextChallenge;
    cnonce = makeCnonce();
  }
  throw new Error('Digest authentication failed');
}

async function fetchWithTimeout(url, { timeoutMs, signal, ...options }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error(`Request timed out after ${timeoutMs}ms`)), timeoutMs);
  const onAbort = () => controller.abort(signal?.reason);
  if (signal) {
    if (signal.aborted) controller.abort(signal.reason);
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}
