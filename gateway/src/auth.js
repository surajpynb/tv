/**
 * Brute-force protection for the 6-digit pairing code.
 * Codes are short, so failed attempts are throttled per client address.
 */
export class PairingGuard {
  constructor({ windowMs = 5 * 60 * 1000, maxAttempts = 8, lockoutMs = 5 * 60 * 1000 } = {}) {
    this.windowMs = windowMs;
    this.maxAttempts = maxAttempts;
    this.lockoutMs = lockoutMs;
    this.entries = new Map();
    this.timer = setInterval(() => this._prune(), 60000);
    this.timer.unref?.();
  }

  _entry(ip) {
    let entry = this.entries.get(ip);
    if (!entry) {
      entry = { failures: [], lockedUntil: 0 };
      this.entries.set(ip, entry);
    }
    return entry;
  }

  /** Returns { allowed: true } or { allowed: false, retryAfterSeconds }. */
  check(ip) {
    const entry = this._entry(ip);
    const now = Date.now();
    if (entry.lockedUntil > now) {
      return { allowed: false, retryAfterSeconds: Math.ceil((entry.lockedUntil - now) / 1000) };
    }
    return { allowed: true };
  }

  /** Record a failed attempt; returns remaining attempts before lockout. */
  fail(ip) {
    const entry = this._entry(ip);
    const now = Date.now();
    entry.failures = entry.failures.filter((t) => now - t < this.windowMs);
    entry.failures.push(now);
    if (entry.failures.length >= this.maxAttempts) {
      entry.lockedUntil = now + this.lockoutMs;
      entry.failures = [];
      return 0;
    }
    return this.maxAttempts - entry.failures.length;
  }

  success(ip) {
    this.entries.delete(ip);
  }

  _prune() {
    const now = Date.now();
    for (const [ip, entry] of this.entries) {
      const stale =
        entry.lockedUntil < now &&
        entry.failures.every((t) => now - t > this.windowMs);
      if (stale) this.entries.delete(ip);
    }
  }

  stop() {
    clearInterval(this.timer);
  }
}

/** Extract a credential from Authorization: Bearer, X-Gateway-Token or ?token=. */
export function extractToken(req, url) {
  const auth = req.headers.authorization || '';
  if (/^Bearer\s+/i.test(auth)) return auth.replace(/^Bearer\s+/i, '').trim();
  const headerToken = req.headers['x-gateway-token'];
  if (typeof headerToken === 'string' && headerToken) return headerToken.trim();
  const queryToken = url.searchParams.get('token');
  if (queryToken) return queryToken.trim();
  return '';
}
