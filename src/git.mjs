// Repo status, and pull with the follow-up steps it implies.
import { run, runOk } from './exec.mjs';

/** `git status --porcelain=v2 --branch` → {branch, head, ahead, behind, dirty}. */
export function parseGitStatus(text) {
  const out = { branch: null, head: null, ahead: 0, behind: 0, upstream: null, dirty: false };
  for (const line of text.split(/\r?\n/)) {
    if (!line) continue;
    if (line.startsWith('# branch.oid ')) out.head = line.slice(13, 20);
    else if (line.startsWith('# branch.head ')) out.branch = line.slice(14);
    else if (line.startsWith('# branch.upstream ')) out.upstream = line.slice(18);
    else if (line.startsWith('# branch.ab ')) {
      const m = /\+(\d+) -(\d+)/.exec(line);
      if (m) [out.ahead, out.behind] = [Number(m[1]), Number(m[2])];
    } else if (!line.startsWith('#')) out.dirty = true;
  }
  return out;
}

export async function repoStatus(dir, { fetch = false } = {}) {
  if (fetch) await run('git', ['fetch', '--quiet'], { cwd: dir, timeoutMs: 30000 });
  const res = await run('git', ['status', '--porcelain=v2', '--branch'], { cwd: dir, timeoutMs: 10000 });
  if (res.code !== 0) return { error: (res.stderr || 'not a git repository').trim().split(/\r?\n/)[0] };
  return parseGitStatus(res.stdout);
}

const IMAGE_INPUTS = /^(images\/|apps\/worker-agent\/|libs\/contracts\/)/;

/** What a pull of `repo` that changed `files` needs next. */
export function afterPull(repo, files) {
  return {
    install: files.includes('pnpm-lock.yaml') || files.includes('package.json'),
    stack: repo === 'knapsack-server' && files.some((f) => f === 'docker-compose.yml' || f === 'scripts/local-up.mjs'),
    restart: repo === 'knapview' ? 'knapview' : 'server',
    imagesOutdated: repo === 'knapsack-server' && files.some((f) => IMAGE_INPUTS.test(f)),
  };
}

/** Fast-forward `main` only; never stashes, resets or switches branches. Returns the changed files. */
export async function pullFastForward(dir, log) {
  const st = await repoStatus(dir);
  if (st.error) throw new Error(st.error);
  if (st.branch !== 'main') throw new Error(`on branch ${st.branch}, not main: switch to main yourself, then pull`);
  if (st.dirty) throw new Error('the checkout has uncommitted changes: commit or stash them yourself, then pull');
  const old = (await runOk('git', ['rev-parse', 'HEAD'], { cwd: dir })).stdout.trim();
  log(`$ git pull --ff-only  (${dir})`);
  await runOk('git', ['pull', '--ff-only'], { cwd: dir, timeoutMs: 120000, onLine: log });
  const res = await runOk('git', ['diff', '--name-only', old, 'HEAD'], { cwd: dir });
  return res.stdout.split(/\r?\n/).filter(Boolean);
}
