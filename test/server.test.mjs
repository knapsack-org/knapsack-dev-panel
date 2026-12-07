import assert from 'node:assert/strict';
import { request } from 'node:http';
import { after, before, test } from 'node:test';
import { ActionError, checkBody } from '../src/actions.mjs';
import { Procs } from '../src/procs.mjs';
import { createPanelServer } from '../src/server.mjs';

const token = 'a'.repeat(32);
let server;
let port;
const started = [];
const actions = {
  status: async () => ({ ok: true }),
  git: async () => [],
  start: async (name, body) => {
    checkBody(name, body);
    if (name === 'server-stop' && !body.force) throw new ActionError(409, 'run-active', 'run');
    started.push(name);
    return { name };
  },
};

before(async () => {
  server = createPanelServer({ token, actions, procs: new Procs(), onQuit: () => {} });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  port = server.address().port;
});
after(() => server.close());

// Host and Origin are set by hand, as a browser on another site would send them.
function call(path, { method = 'GET', host = `127.0.0.1:${port}`, headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, method, headers: { host, ...headers } }, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, data }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

test('page is served without a token, with a CSP', async () => {
  const res = await call('/');
  assert.equal(res.status, 200);
  assert.match(res.data, /Knapsack dev panel/);
  assert.match(res.headers['content-security-policy'], /default-src 'self'/);
});

test('wrong Host is refused (DNS rebinding)', async () => {
  assert.equal((await call('/', { host: 'evil.example:8090' })).status, 403);
  assert.equal((await call('/api/status', { host: 'evil.example', headers: { 'x-panel-token': token } })).status, 403);
});

test('API needs the token', async () => {
  assert.equal((await call('/api/status')).status, 401);
  assert.equal((await call('/api/status', { headers: { 'x-panel-token': 'b'.repeat(32) } })).status, 401);
  assert.equal((await call('/api/status', { headers: { 'x-panel-token': token } })).status, 200);
  assert.equal((await call(`/api/status?t=${token}`)).status, 200);
});

test('POST from another origin is refused', async () => {
  const res = await call('/api/actions/stack-up', { method: 'POST', headers: { 'x-panel-token': token, origin: 'http://evil.example' }, body: '{}' });
  assert.equal(res.status, 403);
  assert.equal(started.length, 0);
});

test('actions: unknown 404, bad body 400, bad JSON 400, run-active 409, ok 202', async () => {
  const post = (name, body) => call(`/api/actions/${name}`, { method: 'POST', headers: { 'x-panel-token': token, origin: `http://127.0.0.1:${port}` }, body });
  assert.equal((await post('rm-rf', '{}')).status, 404);
  assert.equal((await post('pull', JSON.stringify({ repo: '../etc' }))).status, 400);
  assert.equal((await post('stack-up', '{nope')).status, 400);
  const busy = await post('server-stop', '{}');
  assert.equal(busy.status, 409);
  assert.equal(JSON.parse(busy.data).code, 'run-active');
  assert.equal((await post('server-stop', JSON.stringify({ force: true }))).status, 202);
  assert.deepEqual(started, ['server-stop']);
});

test('logs channel is checked', async () => {
  assert.equal((await call(`/api/logs?channel=../x&t=${token}`)).status, 400);
  assert.equal((await call(`/api/logs?channel=actions&t=${token}`)).status, 200);
});
