#!/usr/bin/env node
/** Print the pairing code and URLs for the running gateway without starting it. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from './config.js';

const config = loadConfig({ argv: [] });
const stateFile = path.join(config.dataDir, 'state.json');
let state = null;
try {
  state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
} catch {
  // not started yet
}

const ips = [];
for (const list of Object.values(os.networkInterfaces())) {
  for (const addr of list || []) {
    if (addr.family === 'IPv4' && !addr.internal) ips.push(addr.address);
  }
}

if (!state?.pairingCode) {
  console.log('The gateway has not been started yet (no pairing code found).');
  console.log('Start it once with one of:');
  console.log('  npm run gateway:demo    # synthetic demo cameras');
  console.log('  npm run gateway         # real NVR (needs gateway/.env credentials)');
  process.exit(0);
}

const urls = config.publicUrl
  ? [config.publicUrl]
  : (ips.length ? ips : ['localhost']).map((ip) => `http://${ip}:${config.port}`);

console.log(`Gateway      : ${config.gatewayName}`);
console.log(`Gateway URL  : ${urls.join('  ')}`);
if (config.auth.pairingEnabled) {
  console.log(`Pairing code : ${state.pairingCode}`);
} else {
  console.log('Pairing code : disabled (PAIRING_ENABLED=false — new TVs cannot pair)');
}
console.log(`Paired at    : ${state.createdAt}`);
console.log('Enter the gateway URL and pairing code in the TV app setup screen.');
