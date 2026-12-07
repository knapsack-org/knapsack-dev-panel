// HTTP server of the panel: 127.0.0.1 only, host check, token on /api/*, fixed routes. Entry point: `node src/server.mjs`.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ActionError, createActions } from './actions.mjs';
import { loadConfig, PANEL_DIR } from './config.mjs';
import { CHANNELS, Procs } from './procs.mjs';

const STATIC = { '/': ['index.html', 'text/html; charset=utf-8'], '/app.js': ['app.js', 'text/javascript; charset=utf-8'], '/app.css': ['app.css', 'text/css; charset=utf-8'] };
const HEADERS = {
  'content-security-policy': "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'cache-control': 'no-store',
};

const same = (a, b) => typeof a === 'string' && a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export function createPanelServer({ token, actions, procs, onQuit }) {
  // The port actually listened on (tests listen on port 0).
  const hostOk = (host) => {
    const port = server.address()?.port;
    return host === `127.0.0.1:${port}` || host === `localhost:${port}`;
  };
  const send = (res, status, body, type = 'application/json; charset=utf-8') => {
    res.writeHead(status, { ...HEADERS, 'content-type': type });
    res.end(type.startsWith('application/json') ? JSON.stringify(body) : body);
  };
  const readBody = (req) =>
    new Promise((resolve, reject) => {
      let data = '';
      req.on('data', (c) => {
        data += c;
        if (data.length > 10000) reject(new ActionError(413, 'too-large', 'body too large'));
      });
      req.on('end', () => {
        try {
          resolve(data ? JSON.parse(data) : {});
        } catch {
          reject(new ActionError(400, 'bad-json', 'body is not JSON'));
        }
      });
    });

  const server = createServer(async (req, res) => {
    try {
      // A page on another site can reach 127.0.0.1 through DNS rebinding; its Host header gives it away.
      if (!hostOk(req.headers.host)) return send(res, 403, { code: 'bad-host' });
      const url = new URL(req.url, `http://${req.headers.host}`);
      if (req.method === 'GET' && STATIC[url.pathname]) {
        const [file, type] = STATIC[url.pathname];
        return send(res, 200, readFileSync(join(PANEL_DIR, 'public', file)), type);
      }
      if (!url.pathname.startsWith('/api/')) return send(res, 404, { code: 'not-found' });
      if (!same(req.headers['x-panel-token'] ?? url.searchParams.get('t'), token)) return send(res, 401, { code: 'bad-token' });
      if (req.method === 'POST' && req.headers.origin && !hostOk(req.headers.origin.replace(/^http:\/\//, ''))) return send(res, 403, { code: 'bad-origin' });

      if (req.method === 'GET' && url.pathname === '/api/status') return send(res, 200, await actions.status());
      if (req.method === 'GET' && url.pathname === '/api/git') return send(res, 200, await actions.git({ fetch: url.searchParams.get('fetch') === '1' }));
      if (req.method === 'GET' && url.pathname === '/api/logs') {
        const channel = url.searchParams.get('channel');
        if (!CHANNELS.includes(channel)) return send(res, 400, { code: 'bad-channel' });
        return send(res, 200, procs.logs[channel]);
      }
      if (req.method === 'GET' && url.pathname === '/api/events') {
        res.writeHead(200, { ...HEADERS, 'content-type': 'text/event-stream', connection: 'keep-alive' });
        res.write(': connected\n\n');
        const onLog = (e) => res.write(`event: log\ndata: ${JSON.stringify(e)}\n\n`);
        const onAction = (e) => res.write(`event: action\ndata: ${JSON.stringify(e)}\n\n`);
        const ping = setInterval(() => res.write(': ping\n\n'), 20000);
        procs.on('log', onLog);
        procs.on('action', onAction);
        req.on('close', () => {
          clearInterval(ping);
          procs.off('log', onLog);
          procs.off('action', onAction);
        });
        return;
      }
      if (req.method === 'POST' && url.pathname === '/api/quit') {
        send(res, 202, { quitting: true });
        return onQuit();
      }
      const m = /^\/api\/actions\/([a-z-]+)$/.exec(url.pathname);
      if (req.method === 'POST' && m) return send(res, 202, await actions.start(m[1], await readBody(req)));
      return send(res, 404, { code: 'not-found' });
    } catch (err) {
      if (err instanceof ActionError) return send(res, err.status, { code: err.code, message: err.message });
      console.error(err);
      return send(res, 500, { code: 'error', message: err.message });
    }
  });
  return server;
}

async function main() {
  const cfg = loadConfig();
  const procs = new Procs();
  const actions = createActions(cfg, procs);
  const token = randomBytes(16).toString('hex');
  let quitting = false;
  const quit = async () => {
    if (quitting) return;
    quitting = true;
    console.log('stopping what the panel started...');
    await procs.stopAll();
    process.exit(0);
  };
  const server = createPanelServer({ token, actions, procs, onQuit: quit });
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGBREAK']) process.on(sig, quit);
  // Mirror managed process output to this terminal too.
  procs.on('log', ({ channel, line }) => console.log(`[${channel}] ${line}`));
  server.on('error', (err) => {
    console.error(err.code === 'EADDRINUSE' ? `port ${cfg.panelPort} is in use: set KDP_PORT or panelPort in config.json` : err.message);
    process.exit(1);
  });
  server.listen(cfg.panelPort, '127.0.0.1', () => {
    console.log(`knapsack dev panel: http://127.0.0.1:${cfg.panelPort}/?t=${token}`);
    console.log(`repos in ${cfg.root}; Knapview :${cfg.knapviewPort}, server :${cfg.apiPort}. Ctrl+C stops the panel and what it started.`);
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
