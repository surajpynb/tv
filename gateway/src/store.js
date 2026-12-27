import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { readJsonFile, writeJsonAtomic } from './util.js';

/**
 * Persistent gateway state: pairing code, pairing token and gateway id.
 * Stored in gateway/data/state.json with 0600 permissions.
 */
export class Store {
  constructor(config) {
    this.config = config;
    this.stateFile = path.join(config.dataDir, 'state.json');
    this.overridesFile = path.join(config.dataDir, 'cameras.json');
    this.cameraOverrides = [];
    this.state = null;
  }

  init() {
    fs.mkdirSync(this.config.dataDir, { recursive: true, mode: 0o700 });
    const existing = readJsonFile(this.stateFile, null);
    const pairingCode =
      this.config.auth.pairingCode ||
      (existing && /^\d{6}$/.test(existing.pairingCode) ? existing.pairingCode : null) ||
      String(crypto.randomInt(100000, 1000000));
    const token =
      this.config.auth.token ||
      (existing && typeof existing.token === 'string' && existing.token.length >= 24
        ? existing.token
        : crypto.randomBytes(24).toString('hex'));
    const gatewayId =
      existing && existing.gatewayId ? existing.gatewayId : crypto.randomBytes(4).toString('hex');
    this.state = {
      pairingCode: String(pairingCode),
      token,
      gatewayId,
      createdAt: existing?.createdAt || new Date().toISOString(),
    };
    writeJsonAtomic(this.stateFile, this.state, 0o600);
    this._loadOverrides();
    return this.state;
  }

  _loadOverrides() {
    const raw = readJsonFile(this.overridesFile, []);
    if (Array.isArray(raw)) {
      this.cameraOverrides = raw
        .map((item) => ({
          channel: Number.parseInt(item.channel, 10),
          name: typeof item.name === 'string' ? item.name.trim().slice(0, 80) : undefined,
          floor: typeof item.floor === 'string' ? item.floor.trim().slice(0, 40) : undefined,
        }))
        .filter((item) => Number.isInteger(item.channel) && item.channel >= 1);
    } else {
      this.cameraOverrides = [];
    }
  }

  get pairingCode() {
    return this.state.pairingCode;
  }

  get token() {
    return this.state.token;
  }

  get gatewayId() {
    return this.state.gatewayId;
  }

  reloadOverrides() {
    this._loadOverrides();
    return this.cameraOverrides;
  }

  overrideFor(channel) {
    return this.cameraOverrides.find((o) => o.channel === channel);
  }

  /** Create or update a camera label override and persist cameras.json. */
  setOverride(channel, { name, floor }) {
    const ch = Number(channel);
    if (!Number.isInteger(ch) || ch < 1) throw new Error('Invalid channel');
    const existing = this.overrideFor(ch);
    const next = { channel: ch };
    if (name !== undefined) next.name = String(name).trim().slice(0, 80);
    else if (existing?.name !== undefined) next.name = existing.name;
    if (floor !== undefined) next.floor = String(floor).trim().slice(0, 40);
    else if (existing?.floor !== undefined) next.floor = existing.floor;
    if (!next.name && !next.floor) {
      if (existing) {
        this.cameraOverrides = this.cameraOverrides.filter((o) => o.channel !== ch);
        writeJsonAtomic(this.overridesFile, this.cameraOverrides, 0o600);
      }
      return null;
    }
    this.cameraOverrides = [...this.cameraOverrides.filter((o) => o.channel !== ch), next].sort(
      (a, b) => a.channel - b.channel,
    );
    writeJsonAtomic(this.overridesFile, this.cameraOverrides, 0o600);
    return next;
  }
}

export function normalizePairingCode(value) {
  return String(value ?? '')
    .replace(/[\s-]/g, '')
    .trim();
}

export function tokensEqual(a, b) {
  const bufA = Buffer.from(String(a ?? ''));
  const bufB = Buffer.from(String(b ?? ''));
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}
