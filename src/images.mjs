// Build the worker images knapsack-worker-<env>:local from the pinned commit or the working copy, then the local catalog.
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { ENVS } from './config.mjs';
import { pnpmCommand, run, runOk } from './exec.mjs';
import { imageName, readPins } from './status.mjs';

export const SOURCES = ['pinned', 'local'];
// shortcut: copy of HIDDEN in knapsack-server scripts/catalog.mjs, update both when it changes.
export const HIDDEN = new Set(['qaoa', 'qaoa_a10']);

export const catalogDir = (cfg) => join(cfg.dataDir, 'catalog');
export const hasLocalCatalog = (cfg) => ENVS.every((env) => existsSync(join(catalogDir(cfg), `catalog.${env}.json`)));

/** The catalog as the API serves it: hidden algorithms removed. */
export function filterCatalog(describe) {
  const out = structuredClone(describe);
  out.algorithms = out.algorithms.filter((a) => !HIDDEN.has(a.id));
  for (const id of HIDDEN) delete out.algorithm_schemas?.[id];
  return out;
}

// Git Bash's GNU tar reads "C:" as a remote host; Windows' own bsdtar does not.
const tarCmd = () => {
  const sys = process.env.SystemRoot && join(process.env.SystemRoot, 'System32', 'tar.exe');
  return process.platform === 'win32' && sys && existsSync(sys) ? sys : 'tar';
};

/** Folder and label for `--build-context benchmark=`. */
export async function benchmarkContext(cfg, env, source, log) {
  const repo = cfg.repos[env];
  if (source === 'local') {
    // The files git sees (tracked, edited or new, not ignored): no .venv, __pycache__ or leftover folders of renamed algorithms.
    const list = (await runOk('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { cwd: repo })).stdout.split('\0').filter(Boolean);
    const dir = join(cfg.dataDir, 'bench', `${env}-local`);
    rmSync(dir, { recursive: true, force: true });
    let n = 0;
    for (const f of list) {
      if (!existsSync(join(repo, f))) continue; // deleted in the working copy
      mkdirSync(dirname(join(dir, f)), { recursive: true });
      copyFileSync(join(repo, f), join(dir, f));
      n++;
    }
    log(`${env}: benchmark from your working copy ${repo}: ${n} files, uncommitted changes included (label "local")`);
    return { dir, label: 'local' };
  }
  const sha = readPins(cfg)[env]?.sha;
  if (!sha) throw new Error(`no pinned commit for ${env} in knapsack-server/images/pins.json`);
  const dir = join(cfg.dataDir, 'bench', `${env}-${sha.slice(0, 12)}`);
  if (existsSync(join(dir, '.complete'))) {
    log(`${env}: benchmark at pinned ${sha.slice(0, 7)} (cached export)`);
    return { dir, label: sha };
  }
  if ((await run('git', ['cat-file', '-e', `${sha}^{commit}`], { cwd: repo })).code !== 0) {
    log(`${env}: pinned commit ${sha.slice(0, 7)} not in ${repo}, fetching`);
    await runOk('git', ['fetch', '--quiet'], { cwd: repo, timeoutMs: 120000 });
    await runOk('git', ['cat-file', '-e', `${sha}^{commit}`], { cwd: repo });
  }
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const tar = `${dir}.tar`;
  log(`${env}: exporting pinned ${sha.slice(0, 7)} to ${dir}`);
  await runOk('git', ['archive', '--format=tar', '-o', tar, sha], { cwd: repo });
  await runOk(tarCmd(), ['-xf', tar, '-C', dir]);
  rmSync(tar, { force: true });
  writeFileSync(join(dir, '.complete'), sha);
  return { dir, label: sha };
}

export async function buildAgent(cfg, log) {
  const server = cfg.repos['knapsack-server'];
  const [pnpm, ...pre] = pnpmCommand();
  if (!existsSync(join(server, 'node_modules'))) {
    log('$ pnpm install --frozen-lockfile  (knapsack-server)');
    await runOk(pnpm, [...pre, 'install', '--frozen-lockfile'], { cwd: server, onLine: log, timeoutMs: 600000 });
  }
  log('$ pnpm build:agent  (knapsack-server)');
  await runOk(pnpm, [...pre, 'build:agent'], { cwd: server, onLine: log, timeoutMs: 600000 });
}

/** Builds under a candidate tag; `describe` must pass before it becomes knapsack-worker-<env>:local. */
export async function buildImage(cfg, env, source, log) {
  const { dir, label } = await benchmarkContext(cfg, env, source, log);
  const candidate = `${imageName(env)}-candidate`;
  const args = ['build', '--progress=plain', '--build-context', `benchmark=${dir}`, '--build-arg', `BENCHMARK_SHA=${label}`, '-f', `images/worker-${env}/Dockerfile`, '-t', candidate, '.'];
  log(`$ docker ${args.join(' ')}`);
  await runOk('docker', args, { cwd: cfg.repos['knapsack-server'], onLine: log, timeoutMs: 3600000 });
  try {
    await writeCatalog(cfg, env, candidate, log);
    await runOk('docker', ['tag', candidate, imageName(env)]);
    log(`${env}: ${imageName(env)} replaced`);
  } catch (err) {
    throw new Error(`${env}: the new image does not work, ${imageName(env)} is unchanged. ${err.message}`);
  } finally {
    await run('docker', ['image', 'rm', candidate]);
  }
}

/** `describe` of the image → <dataDir>/catalog/catalog.<env>.json; the other environment keeps the tracked file. */
export async function writeCatalog(cfg, env, image, log) {
  const tracked = (e) => join(cfg.repos['knapsack-server'], 'libs', 'catalog', `catalog.${e}.json`);
  const res = await runOk('docker', ['run', '--rm', image, 'describe'], { timeoutMs: 120000 });
  const describe = JSON.parse(res.stdout);
  const expected = JSON.parse(readFileSync(tracked(env), 'utf8')).project;
  if (describe.project !== expected || !Array.isArray(describe.algorithms)) throw new Error(`${env}: describe gave project ${describe.project}, expected ${expected}`);
  const out = filterCatalog(describe);
  mkdirSync(catalogDir(cfg), { recursive: true });
  writeFileSync(join(catalogDir(cfg), `catalog.${env}.json`), JSON.stringify(out, null, 2) + '\n');
  log(`${env}: catalog with ${out.algorithms.length} algorithms → ${catalogDir(cfg)}`);
  for (const other of ENVS) {
    const file = join(catalogDir(cfg), `catalog.${other}.json`);
    if (!existsSync(file)) copyFileSync(tracked(other), file);
  }
}

export async function rebuild(cfg, envs, source, log) {
  if (!envs.length || envs.some((e) => !ENVS.includes(e))) throw new Error(`environments must be among ${ENVS.join(', ')}`);
  if (!SOURCES.includes(source)) throw new Error(`source must be one of ${SOURCES.join(', ')}`);
  await buildAgent(cfg, log);
  for (const env of envs) {
    await buildImage(cfg, env, source, log);
  }
}
