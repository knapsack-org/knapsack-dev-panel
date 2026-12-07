// Run a command without a shell; collect output, stream lines, time out.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

/** pnpm as [command, ...args]. The pnpm shim of nvm can ask for another Node, so prefer pnpm.cjs with this Node. */
export function pnpmCommand(env = process.env) {
  const candidates = [env.PNPM_CJS, env.APPDATA && join(env.APPDATA, 'npm', 'node_modules', 'pnpm', 'bin', 'pnpm.cjs')];
  const cjs = candidates.find((p) => p && existsSync(p));
  return cjs ? [process.execPath, cjs] : ['pnpm'];
}

/**
 * Resolves {code, stdout, stderr}; never rejects for a non-zero exit (a spawn error gives code -1).
 * onLine(line) gets stdout and stderr lines as they come.
 */
export function run(cmd, args, { cwd, env, timeoutMs = 0, onLine } = {}) {
  return new Promise((resolve) => {
    // `.cmd` tools (pnpm, npm) need a shell on Windows since Node 20.12; only fixed arguments reach them.
    const shell = process.platform === 'win32' && cmd === 'pnpm';
    let child;
    try {
      child = spawn(cmd, args, { cwd, env: env ?? process.env, shell, windowsHide: true });
    } catch (err) {
      resolve({ code: -1, stdout: '', stderr: String(err.message) });
      return;
    }
    let stdout = '';
    let stderr = '';
    const feed = (kind) => {
      let rest = '';
      return (chunk) => {
        const text = chunk.toString();
        if (kind === 'out') stdout += text;
        else stderr += text;
        if (!onLine) return;
        const lines = (rest + text).split(/\r?\n/);
        rest = lines.pop();
        for (const l of lines) onLine(l);
      };
    };
    child.stdout.on('data', feed('out'));
    child.stderr.on('data', feed('err'));
    const timer = timeoutMs ? setTimeout(() => child.kill(), timeoutMs) : null;
    child.on('error', (err) => {
      if (timer) clearTimeout(timer);
      resolve({ code: -1, stdout, stderr: stderr + err.message });
    });
    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      resolve({ code: code ?? -1, stdout, stderr });
    });
  });
}

/** run(), but throws with the command's last output lines when it fails. */
export async function runOk(cmd, args, opts) {
  const res = await run(cmd, args, opts);
  if (res.code !== 0) {
    const tail = (res.stderr || res.stdout).trim().split(/\r?\n/).slice(-5).join('\n');
    throw new Error(`${[cmd, ...args].join(' ')} failed (exit ${res.code})${tail ? `:\n${tail}` : ''}`);
  }
  return res;
}
