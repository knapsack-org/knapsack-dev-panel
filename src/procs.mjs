// Processes the panel starts (server, knapview), and the log channels the page shows.
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { run } from './exec.mjs';

const MAX_LINES = 2000;
export const CHANNELS = ['actions', 'server', 'knapview'];

export class Procs extends EventEmitter {
  constructor() {
    super();
    this.logs = Object.fromEntries(CHANNELS.map((c) => [c, []]));
    this.running = new Map(); // name → {child, pid, startedAt, exited: Promise}
  }

  log(channel, line) {
    const buf = this.logs[channel];
    buf.push(line);
    if (buf.length > MAX_LINES) buf.splice(0, buf.length - MAX_LINES);
    this.emit('log', { channel, line });
  }

  info(name) {
    const p = this.running.get(name);
    return p ? { managed: true, pid: p.pid, startedAt: p.startedAt } : { managed: false };
  }

  start(name, { cmd, args, cwd, env }) {
    if (this.running.has(name)) throw new Error(`${name} is already running (pid ${this.running.get(name).pid})`);
    this.log(name, `$ ${[cmd, ...args].join(' ')}  (${cwd})`);
    // Own process group off Windows, so stop() reaches grandchildren; on Windows taskkill /T does that.
    const child = spawn(cmd, args, { cwd, env, windowsHide: true, detached: process.platform !== 'win32' });
    const lines = (chunk) => {
      for (const l of chunk.toString().split(/\r?\n/)) if (l) this.log(name, l);
    };
    child.stdout.on('data', lines);
    child.stderr.on('data', lines);
    const exited = new Promise((resolve) => {
      child.on('error', (err) => this.log(name, `could not start: ${err.message}`));
      child.on('close', (code, signal) => {
        this.log(name, `exited (${signal ?? `code ${code}`})`);
        this.running.delete(name);
        resolve();
      });
    });
    this.running.set(name, { child, pid: child.pid, startedAt: new Date().toISOString(), exited });
  }

  async stop(name) {
    const p = this.running.get(name);
    if (!p) return false;
    this.log(name, 'stopping');
    if (process.platform === 'win32') await run('taskkill', ['/PID', String(p.pid), '/T', '/F'], { timeoutMs: 10000 });
    else {
      try {
        process.kill(-p.pid, 'SIGTERM');
      } catch {
        p.child.kill('SIGTERM');
      }
    }
    await Promise.race([p.exited, new Promise((r) => setTimeout(r, 10000))]);
    return true;
  }

  async stopAll() {
    await Promise.all([...this.running.keys()].map((n) => this.stop(n)));
  }
}
