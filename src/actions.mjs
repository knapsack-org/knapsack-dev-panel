// The panel's fixed actions, run one at a time, and the status they act on.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { APP_REPOS, ENVS } from './config.mjs';
import { pnpmCommand, runOk } from './exec.mjs';
import { afterPull, pullFastForward, repoStatus } from './git.mjs';
import { catalogDir, hasLocalCatalog, rebuild, SOURCES } from './images.mjs';
import { dockerInfo, imagesStatus, knapviewUp, serverUp, stackStatus, workerContainers } from './status.mjs';

export const ACTIONS = ['start-all', 'stack-up', 'stack-down', 'server-start', 'server-stop', 'server-restart', 'knapview-start', 'knapview-stop', 'knapview-restart', 'rebuild', 'pull'];

const LABEL = { server: 'The server', knapview: 'Knapview' };

export class ActionError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** Checks an action's body against its allow-list; returns the clean body. */
export function checkBody(name, body = {}) {
  if (!ACTIONS.includes(name)) throw new ActionError(404, 'unknown-action', `unknown action ${name}`);
  const force = body.force === true;
  if (name === 'rebuild') {
    const envs = Array.isArray(body.envs) ? body.envs : [];
    if (!envs.length || envs.some((e) => !ENVS.includes(e))) throw new ActionError(400, 'bad-body', `envs must be a list of ${ENVS.join(', ')}`);
    if (!SOURCES.includes(body.source)) throw new ActionError(400, 'bad-body', `source must be one of ${SOURCES.join(', ')}`);
    return { envs: [...new Set(envs)], source: body.source, force };
  }
  if (name === 'pull') {
    if (!APP_REPOS.includes(body.repo)) throw new ActionError(400, 'bad-body', `repo must be one of ${APP_REPOS.join(', ')}`);
    return { repo: body.repo, force };
  }
  return { force };
}

const until = async (check, ms, failedEarly) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return true;
    if (failedEarly()) return false;
    await new Promise((r) => setTimeout(r, 1000));
  }
  return false;
};

export function createActions(cfg, procs) {
  const state = { current: null, last: null };
  const log = (line) => procs.log('actions', line);
  const server = cfg.repos['knapsack-server'];
  const knapview = cfg.repos.knapview;
  const [pnpm, ...pnpmPre] = pnpmCommand();

  const pnpmInstall = async (dir) => {
    log(`$ pnpm install --frozen-lockfile  (${dir})`);
    await runOk(pnpm, [...pnpmPre, 'install', '--frozen-lockfile'], { cwd: dir, onLine: log, timeoutMs: 600000 });
  };
  const ensureInstalled = async (dir) => {
    if (!existsSync(join(dir, 'node_modules'))) await pnpmInstall(dir);
  };
  const needDocker = async () => {
    const d = await dockerInfo();
    if (!d.up) throw new Error(d.error);
  };

  const stackUp = async () => {
    await needDocker();
    await ensureInstalled(server);
    log('$ node scripts/local-up.mjs  (knapsack-server)');
    await runOk(process.execPath, ['scripts/local-up.mjs'], { cwd: server, onLine: log, timeoutMs: 300000 });
  };
  const stackDown = async () => {
    await needDocker();
    log('$ docker compose down  (knapsack-server)');
    await runOk('docker', ['compose', 'down'], { cwd: server, onLine: log, timeoutMs: 120000 });
  };

  const serverStart = async () => {
    if ((await serverUp(cfg.apiPort)).up) throw new Error(`a server already answers on port ${cfg.apiPort}`);
    await needDocker();
    await ensureInstalled(server);
    const env = { ...process.env, PORT: String(cfg.apiPort), CORS_ORIGIN: `http://localhost:${cfg.knapviewPort}` };
    if (hasLocalCatalog(cfg)) env.CATALOG_DIR = catalogDir(cfg);
    log(`starting the server on :${cfg.apiPort}${env.CATALOG_DIR ? ` with the catalog in ${env.CATALOG_DIR}` : ''}`);
    procs.start('server', { cmd: process.execPath, args: ['scripts/run.mjs', 'apps/api/src/main'], cwd: server, env });
    const ok = await until(async () => (await serverUp(cfg.apiPort)).up, 180000, () => !procs.running.has('server'));
    if (!ok) throw new Error('the server did not answer its health check: see the Server log');
    log('server up');
  };
  const knapviewStart = async () => {
    if ((await knapviewUp(cfg.knapviewPort)).up) throw new Error(`Knapview already answers on port ${cfg.knapviewPort}`);
    await ensureInstalled(knapview);
    procs.start('knapview', {
      cmd: process.execPath,
      args: ['node_modules/vite/bin/vite.js', '--port', String(cfg.knapviewPort), '--strictPort'],
      cwd: knapview,
      env: process.env,
    });
    const ok = await until(async () => (await knapviewUp(cfg.knapviewPort)).up, 60000, () => !procs.running.has('knapview'));
    if (!ok) throw new Error('Knapview did not answer: see the Knapview log');
    log(`Knapview up on http://localhost:${cfg.knapviewPort}/`);
  };
  const stop = (name, up) => async () => {
    if (await procs.stop(name)) return log(`${LABEL[name]} stopped`);
    if ((await up()).up) throw new Error(`${LABEL[name]} runs but was not started by the panel: stop it where it was started`);
    log(`${LABEL[name]} is not running`);
  };
  const serverStop = stop('server', () => serverUp(cfg.apiPort));
  const knapviewStop = stop('knapview', () => knapviewUp(cfg.knapviewPort));
  const restart = (name, stopFn, startFn, up) => async () => {
    if (!procs.running.has(name) && (await up()).up) throw new Error(`${LABEL[name]} runs but was not started by the panel: restart it where it was started`);
    await stopFn();
    await startFn();
  };
  const serverRestart = restart('server', serverStop, serverStart, () => serverUp(cfg.apiPort));
  const knapviewRestart = restart('knapview', knapviewStop, knapviewStart, () => knapviewUp(cfg.knapviewPort));

  const startAll = async () => {
    await needDocker();
    const stack = await stackStatus();
    if (stack.length < 3 || stack.some((s) => s.state !== 'running')) await stackUp();
    else log('stack already running');
    if ((await serverUp(cfg.apiPort)).up) log('server already running');
    else await serverStart();
    if ((await knapviewUp(cfg.knapviewPort)).up) log('Knapview already running');
    else await knapviewStart();
  };

  const rebuildAction = async ({ envs, source }) => {
    await needDocker();
    await rebuild(cfg, envs, source, log);
    if (procs.running.has('server')) {
      log('restarting the server to load the new catalog');
      await serverRestart();
    }
  };

  const pull = async ({ repo }) => {
    const files = await pullFastForward(cfg.repos[repo], log);
    if (!files.length) log(`${repo}: already up to date`);
    else log(`${repo}: ${files.length} file(s) changed`);
    const next = afterPull(repo, files);
    if (next.install) await pnpmInstall(cfg.repos[repo]);
    if (next.stack) await stackUp();
    const proc = next.restart;
    if (procs.running.has(proc)) await (proc === 'server' ? serverRestart : knapviewRestart)();
    else if ((await (proc === 'server' ? serverUp(cfg.apiPort) : knapviewUp(cfg.knapviewPort))).up) log(`${LABEL[proc]} was not started by the panel: restart it yourself`);
    else log(`${LABEL[proc]} is not running: start it when you need it`);
    if (next.imagesOutdated) log('the worker images are out of date: rebuild them');
    const what = files.length ? `${files.length} file(s) pulled` : 'already up to date';
    return next.imagesOutdated ? `${what}; the worker images are out of date` : what;
  };

  const impl = {
    'start-all': startAll,
    'stack-up': stackUp,
    'stack-down': stackDown,
    'server-start': serverStart,
    'server-stop': serverStop,
    'server-restart': serverRestart,
    'knapview-start': knapviewStart,
    'knapview-stop': knapviewStop,
    'knapview-restart': knapviewRestart,
    rebuild: rebuildAction,
    pull,
  };
  // Actions that would stop the server or swap images under a run.
  const touchesRun = (name, body) =>
    name === 'server-stop' || name === 'server-restart' || name === 'rebuild' || (name === 'pull' && body.repo === 'knapsack-server' && procs.running.has('server'));

  async function start(name, rawBody) {
    const body = checkBody(name, rawBody);
    if (state.current) throw new ActionError(409, 'busy', `${state.current.name} is running`);
    if (touchesRun(name, body) && !body.force) {
      const workers = await workerContainers();
      if (workers.length) throw new ActionError(409, 'run-active', 'Stopping or restarting the server, or rebuilding the images, makes the current run fail.');
    }
    state.current = { name, startedAt: new Date().toISOString() };
    procs.emit('action', { name, state: 'started' });
    log(`▶ ${name}`);
    (async () => {
      let ok = true;
      let message = 'done';
      try {
        message = (await impl[name](body)) ?? 'done';
      } catch (err) {
        ok = false;
        message = err.message;
        log(`✖ ${err.message}`);
      }
      state.current = null;
      state.last = { name, ok, message, at: new Date().toISOString() };
      if (ok) log(`✔ ${name}: ${message}`);
      procs.emit('action', { name, state: ok ? 'done' : 'failed' });
    })();
    return state.current;
  }

  let cache = null;
  async function status() {
    if (cache && Date.now() - cache.at < 2000) return { ...cache.value, action: state.current, last: state.last };
    const docker = await dockerInfo();
    const [stack, images, workers, srv, kv] = await Promise.all([
      docker.up ? stackStatus() : [],
      docker.up ? imagesStatus(cfg) : {},
      docker.up ? workerContainers() : [],
      serverUp(cfg.apiPort),
      knapviewUp(cfg.knapviewPort),
    ]);
    const value = {
      docker,
      stack,
      images,
      workers,
      catalog: hasLocalCatalog(cfg) ? catalogDir(cfg) : null,
      server: { port: cfg.apiPort, ...srv, ...procs.info('server') },
      knapview: { port: cfg.knapviewPort, url: `http://localhost:${cfg.knapviewPort}/`, ...kv, ...procs.info('knapview') },
    };
    cache = { at: Date.now(), value };
    return { ...value, action: state.current, last: state.last };
  }

  async function git({ fetch }) {
    const names = [...APP_REPOS, ...ENVS];
    return Promise.all(
      names.map(async (n) => ({
        name: ENVS.includes(n) ? `knapsack-benchmark-${n}` : n,
        repo: n,
        kind: APP_REPOS.includes(n) ? 'app' : 'benchmark',
        ...(await repoStatus(cfg.repos[n], { fetch })),
      })),
    );
  }

  return { start, status, git, state };
}
