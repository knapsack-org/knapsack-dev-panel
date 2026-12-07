// Read-only checks: Docker, the compose stack, worker images and containers, the two apps' ports.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ENVS } from './config.mjs';
import { run } from './exec.mjs';

export const STACK_PROJECT = 'knapsack-local';
export const imageName = (env) => `knapsack-worker-${env}:local`;
const DOCKER_TIMEOUT = 5000;

/** `docker compose ps --format json`: one JSON array (older Compose) or one object per line. */
export function parseComposePs(text) {
  const t = text.trim();
  if (!t) return [];
  const rows = t.startsWith('[') ? JSON.parse(t) : t.split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));
  return rows.map((r) => ({ service: r.Service, state: r.State, health: r.Health || '' }));
}

/** NDJSON of `docker ps --format {{json .}}` → the knapsack worker containers. */
export function parseWorkers(text) {
  return text
    .split(/\r?\n/)
    .filter(Boolean)
    .map((l) => JSON.parse(l))
    .filter((c) => String(c.Image).startsWith('knapsack-worker-'))
    .map((c) => ({ name: c.Names, image: c.Image, status: c.Status }));
}

/**
 * Why an image is out of date, or null. Times in ms.
 * image {exists, created, revision}; ctx {pinSha, serverInputsAt, benchHeadAt}.
 */
export function imageOutdated(image, ctx) {
  if (!image.exists) return 'not built';
  const created = Date.parse(image.created);
  if (image.revision === 'local') {
    if (ctx.benchHeadAt && created < ctx.benchHeadAt) return 'older than the last commit in your working copy';
  } else if (ctx.pinSha && image.revision !== ctx.pinSha) {
    return `built from ${String(image.revision || 'unknown').slice(0, 7)}, pinned ${ctx.pinSha.slice(0, 7)}`;
  }
  if (ctx.serverInputsAt && created < ctx.serverInputsAt) return 'older than the last knapsack-server change to the images';
  return null;
}

export async function dockerInfo() {
  const res = await run('docker', ['info', '--format', '{{.ServerVersion}}'], { timeoutMs: DOCKER_TIMEOUT });
  const version = res.stdout.trim();
  if (res.code === 0 && version) return { up: true, version };
  return { up: false, error: /ENOENT/.test(res.stderr) ? 'docker not found: install Docker Desktop' : 'Docker is not running: start Docker Desktop' };
}

export async function stackStatus() {
  const res = await run('docker', ['compose', '-p', STACK_PROJECT, 'ps', '--all', '--format', 'json'], { timeoutMs: DOCKER_TIMEOUT });
  return res.code === 0 ? parseComposePs(res.stdout) : [];
}

export async function workerContainers() {
  const res = await run('docker', ['ps', '--format', '{{json .}}'], { timeoutMs: DOCKER_TIMEOUT });
  return res.code === 0 ? parseWorkers(res.stdout) : [];
}

const gitTime = async (cwd, paths = []) => {
  const res = await run('git', ['log', '-1', '--format=%ct', '--', ...paths], { cwd, timeoutMs: DOCKER_TIMEOUT });
  const s = Number(res.stdout.trim());
  return res.code === 0 && s ? s * 1000 : null;
};

export function readPins(cfg) {
  try {
    return JSON.parse(readFileSync(join(cfg.repos['knapsack-server'], 'images', 'pins.json'), 'utf8'));
  } catch {
    return {};
  }
}

export async function imagesStatus(cfg) {
  const pins = readPins(cfg);
  const serverInputsAt = await gitTime(cfg.repos['knapsack-server'], ['images', 'apps/worker-agent', 'libs/contracts']);
  const out = Object.fromEntries(ENVS.map((env) => [env, null])); // fixed order for the page
  await Promise.all(
    ENVS.map(async (env) => {
      const res = await run('docker', ['image', 'inspect', imageName(env), '--format', '{{.Created}}|{{index .Config.Labels "org.opencontainers.image.revision"}}'], {
        timeoutMs: DOCKER_TIMEOUT,
      });
      const [created, revision] = res.stdout.trim().split('|');
      const image = res.code === 0 ? { exists: true, created, revision } : { exists: false };
      const reason = imageOutdated(image, { pinSha: pins[env]?.sha, serverInputsAt, benchHeadAt: await gitTime(cfg.repos[env]) });
      out[env] = { ...image, pinned: pins[env]?.sha ?? null, outdated: Boolean(reason), reason };
    }),
  );
  return out;
}

async function probe(url) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(1500) });
    return { status: res.status, body: await res.text() };
  } catch {
    return null;
  }
}

/** Both loopback addresses: Vite listens on ::1, and another program may hold 127.0.0.1 on the same port. */
const hosts = (port) => [`http://127.0.0.1:${port}`, `http://[::1]:${port}`];

export async function serverUp(port) {
  for (const base of hosts(port)) {
    const res = await probe(`${base}/api/v1/health`);
    if (res?.status === 200) {
      try {
        return { up: true, version: JSON.parse(res.body).version ?? null };
      } catch {
        /* not the knapsack API */
      }
    }
  }
  return { up: false };
}

export async function knapviewUp(port) {
  for (const base of hosts(port)) {
    const res = await probe(`${base}/`);
    if (res?.status === 200 && res.body.includes('<title>Knapview')) return { up: true };
  }
  return { up: false };
}
