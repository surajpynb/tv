import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { log as writeLog, stripAnsi } from './util.js';

/**
 * Supervises the dh-fwd P2P tunnel that connects this gateway to the CP Plus
 * recorder through the InstaOn cloud. In LAN mode the tunnel is a no-op.
 */
export class TunnelManager extends EventEmitter {
  constructor(config) {
    super();
    this.config = config;
    this.child = null;
    this.stopping = false;
    this.restartTimer = null;
    this.restartAttempt = 0;
    this.status = config.tunnelMode === 'lan' ? 'online' : 'stopped';
    this.detail = config.tunnelMode === 'lan' ? 'Direct LAN connection' : 'Not started';
    this.relay = false;
    this.logs = [];
    this.waiters = [];
    this.startedAt = null;
  }

  get isLan() {
    return this.config.tunnelMode === 'lan';
  }

  snapshot() {
    return {
      mode: this.isLan ? 'lan' : 'p2p',
      status: this.status,
      detail: this.detail,
      relay: this.relay,
      instaonId: maskId(this.config.instaonId),
    };
  }

  start() {
    if (this.isLan) {
      this._setStatus('online', 'Direct LAN connection');
      return;
    }
    if (this.stopping) return;
    this._spawn();
  }

  _setStatus(status, detail) {
    this.status = status;
    this.detail = detail;
    this.emit('status', this.snapshot());
    if (status === 'online' || status === 'error' || status === 'stopped') {
      const pending = this.waiters.splice(0);
      for (const waiter of pending) {
        if (status === 'online') waiter.resolve();
        else waiter.reject(new Error(detail || `Tunnel ${status}`));
      }
    }
  }

  _spawn() {
    const c = this.config;
    const bin = c.dhFwd.bin;
    const localPorts = [c.tunnel.rtspLocalPort, c.tunnel.httpLocalPort, c.tunnel.dvrLocalPort];
    const remotePorts = [c.tunnel.rtspRemotePort, c.tunnel.httpRemotePort, c.tunnel.dvrRemotePort];
    const args = [
      c.instaonId,
      '-cl',
      c.tunnel.cloud,
      '--app',
      c.tunnel.app,
      '-p',
      `${localPorts.join(',')}:${remotePorts.join(',')}`,
      '-y',
    ];
    if (c.tunnel.reconnect) args.push('--reconnect');
    if (c.tunnel.auth) {
      args.push('-u', c.nvr.username, '-P', c.nvr.password);
    }

    this.startedAt = new Date().toISOString();
    this._setStatus('starting', `Connecting to ${maskId(c.instaonId)} via InstaOn cloud…`);
    writeLog('tunnel', `Starting dh-fwd (${c.tunnel.app}/${c.tunnel.cloud}) for ${maskId(c.instaonId)}`);

    let child;
    try {
      // dh-fwd writes dh-fwd.log to its working directory; keep that in the data folder.
      const cwd = fs.existsSync(this.config.dataDir) ? this.config.dataDir : undefined;
      child = spawn(bin, args, {
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env },
        ...(cwd ? { cwd } : {}),
      });
    } catch (err) {
      this._scheduleRestart(`Could not start dh-fwd: ${err.message}`);
      return;
    }
    this.child = child;
    let buffer = '';

    const onData = (chunk) => {
      buffer += stripAnsi(chunk.toString('utf8'));
      const pieces = buffer.split(/[\r\n]+/);
      buffer = pieces.pop() || '';
      for (const raw of pieces) {
        const line = raw.replace(/\u001b\[[0-9;]*[A-Za-z]/g, '').trim();
        if (line) this._handleLine(line);
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);

    child.on('error', (err) => {
      if (this.child !== child) return;
      this.child = null;
      this._scheduleRestart(
        err.code === 'ENOENT'
          ? `dh-fwd binary not found at ${bin}. Run: npm run setup`
          : `dh-fwd error: ${err.message}`,
      );
    });

    child.on('exit', (code, signal) => {
      if (this.child !== child) return;
      this.child = null;
      if (this.stopping) return;
      this._recordLog(`dh-fwd exited (code ${code ?? 'null'}, signal ${signal ?? 'none'})`);
      this._scheduleRestart('Tunnel process stopped; reconnecting…');
    });
  }

  /** Force a fresh tunnel connection (used by the Settings screen). */
  restart() {
    if (this.isLan || this.stopping) return;
    this.restartAttempt = 0;
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    const child = this.child;
    this.child = null;
    if (child && !child.killed) {
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore
      }
    }
    this.relay = false;
    this._setStatus('starting', 'Restarting tunnel connection…');
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      if (!this.stopping) this._spawn();
    }, 400);
  }

  _handleLine(line) {
    // Progress lines contain lots of repeated status; keep only useful ones.
    if (/Listening on/i.test(line)) {
      this.relay = /relay/i.test(this.detail);
      this._setStatus('online', 'Connected to recorder via InstaOn');
      this._recordLog(line);
      this.restartAttempt = 0;
      return;
    }
    if (/Connection lost|heartbeat timeout|reconnecting/i.test(line)) {
      if (this.status !== 'starting') {
        this._setStatus('reconnecting', 'Tunnel interrupted — reconnecting…');
      }
      this._recordLog(line);
      return;
    }
    if (/STUN punch failed|Using relay path/i.test(line)) {
      this.relay = true;
      this.detail = 'Connected via relay';
      return;
    }
    if (/Tunnel uptime/i.test(line)) {
      if (this.status === 'reconnecting') {
        this._setStatus('online', this.relay ? 'Connected via relay' : 'Connected to recorder via InstaOn');
      }
      return;
    }
    if (/Tunnel failed|Failed .*Reason|no listeners|invalid remote ports/i.test(line)) {
      this._recordLog(line);
      if (/no listeners/i.test(line)) {
        this._setStatus('error', 'Local tunnel ports are already in use');
      }
      return;
    }
    if (/Connecting to|invalid|error|not found|auth|forbidden|denied/i.test(line)) {
      this._recordLog(line);
    }
  }

  _recordLog(line) {
    const clean = stripAnsi(line).replace(/\u001b\[[0-9;]*[A-Za-z]/g, '').trim();
    if (!clean) return;
    this.logs.push(`${new Date().toISOString()} ${clean}`);
    if (this.logs.length > 40) this.logs.shift();
  }

  _scheduleRestart(detail) {
    this.child = null;
    if (this.restartTimer || this.stopping) return;
    this.restartAttempt += 1;
    const delayMs = Math.min(15000, 1000 * 2 ** Math.min(4, this.restartAttempt - 1));
    this._setStatus('reconnecting', `${detail} (retry in ${Math.round(delayMs / 1000)}s)`);
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      if (!this.stopping) this._spawn();
    }, delayMs);
  }

  waitForReady(timeoutMs = this.config.tunnel.readyTimeoutMs) {
    if (this.status === 'online') return Promise.resolve();
    return new Promise((resolve, reject) => {
      const waiter = {
        resolve: () => {
          clearTimeout(timer);
          resolve();
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      };
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w !== waiter);
        reject(new Error(`Tunnel was not ready after ${Math.round(timeoutMs / 1000)}s (${this.detail})`));
      }, timeoutMs);
      this.waiters.push(waiter);
    });
  }

  async stop() {
    this.stopping = true;
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    const pending = this.waiters.splice(0);
    for (const waiter of pending) waiter.reject(new Error('Gateway is shutting down'));
    const child = this.child;
    this.child = null;
    if (child && !child.killed) {
      child.kill('SIGTERM');
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          try {
            child.kill('SIGKILL');
          } catch {
            // ignore
          }
          resolve();
        }, 2500);
        child.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
    this._setStatus('stopped', 'Stopped');
  }
}

export function maskId(id) {
  const text = String(id || '');
  if (text.length <= 6) return text || '—';
  return `${text.slice(0, 4)}…${text.slice(-4)}`;
}
