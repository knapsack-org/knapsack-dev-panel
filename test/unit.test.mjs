import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkBody } from '../src/actions.mjs';
import { afterPull, parseGitStatus } from '../src/git.mjs';
import { filterCatalog } from '../src/images.mjs';
import { imageOutdated, parseComposePs, parseWorkers } from '../src/status.mjs';

test('parseGitStatus: branch, ahead/behind, dirty', () => {
  const clean = parseGitStatus('# branch.oid 2d2f7eeabc\n# branch.head main\n# branch.upstream origin/main\n# branch.ab +0 -3\n');
  assert.deepEqual(clean, { branch: 'main', head: '2d2f7ee', ahead: 0, behind: 3, upstream: 'origin/main', dirty: false });
  assert.equal(parseGitStatus('# branch.head x\n1 .M N... 100644 100644 100644 a b f.txt\n').dirty, true);
  assert.equal(parseGitStatus('# branch.head x\n? new.txt\n').dirty, true);
});

test('parseComposePs: NDJSON and array', () => {
  const row = { Service: 'minio', State: 'running', Health: '' };
  assert.deepEqual(parseComposePs(`${JSON.stringify(row)}\n${JSON.stringify({ ...row, Service: 'dynamodb-local' })}\n`).map((r) => r.service), ['minio', 'dynamodb-local']);
  assert.deepEqual(parseComposePs(JSON.stringify([row])), [{ service: 'minio', state: 'running', health: '' }]);
  assert.deepEqual(parseComposePs(''), []);
});

test('parseWorkers keeps only knapsack worker containers', () => {
  const text = [{ Names: 'a', Image: 'knapsack-worker-python:local', Status: 'Up 2s' }, { Names: 'b', Image: 'minio', Status: 'Up' }].map((r) => JSON.stringify(r)).join('\n');
  assert.deepEqual(parseWorkers(text), [{ name: 'a', image: 'knapsack-worker-python:local', status: 'Up 2s' }]);
});

test('imageOutdated rules', () => {
  const t = Date.parse('2026-12-07T12:00:00Z');
  const img = (revision, created = '2026-12-07T12:00:00Z') => ({ exists: true, created, revision });
  assert.equal(imageOutdated({ exists: false }, {}), 'not built');
  assert.equal(imageOutdated(img('aaaaaaa1'), { pinSha: 'aaaaaaa1', serverInputsAt: t - 1000 }), null);
  assert.match(imageOutdated(img('bbbbbbb2'), { pinSha: 'aaaaaaa1' }), /built from bbbbbbb, pinned aaaaaaa/);
  assert.match(imageOutdated(img('aaaaaaa1'), { pinSha: 'aaaaaaa1', serverInputsAt: t + 1000 }), /knapsack-server change/);
  assert.equal(imageOutdated(img('local'), { pinSha: 'aaaaaaa1', benchHeadAt: t - 1000 }), null);
  assert.match(imageOutdated(img('local'), { pinSha: 'aaaaaaa1', benchHeadAt: t + 1000 }), /working copy/);
});

test('afterPull decides install, stack, restart and images', () => {
  assert.deepEqual(afterPull('knapview', ['src/a.tsx', 'pnpm-lock.yaml']), { install: true, stack: false, restart: 'knapview', imagesOutdated: false });
  assert.deepEqual(afterPull('knapsack-server', ['docker-compose.yml', 'images/pins.json']), { install: false, stack: true, restart: 'server', imagesOutdated: true });
  assert.deepEqual(afterPull('knapsack-server', ['apps/api/src/x.ts']), { install: false, stack: false, restart: 'server', imagesOutdated: false });
  assert.equal(afterPull('knapview', ['images/x']).imagesOutdated, false);
});

test('filterCatalog removes hidden algorithms and their schemas', () => {
  const d = { project: 'p', algorithms: [{ id: 'dp' }, { id: 'qaoa' }, { id: 'qaoa_a10' }], algorithm_schemas: { dp: {}, qaoa: {}, qaoa_a10: {} } };
  const out = filterCatalog(d);
  assert.deepEqual(out.algorithms, [{ id: 'dp' }]);
  assert.deepEqual(Object.keys(out.algorithm_schemas), ['dp']);
  assert.equal(d.algorithms.length, 3, 'input unchanged');
});

test('checkBody allow-lists', () => {
  assert.throws(() => checkBody('rm-rf', {}), { code: 'unknown-action' });
  assert.throws(() => checkBody('rebuild', { envs: ['python', 'java'], source: 'pinned' }), { code: 'bad-body' });
  assert.throws(() => checkBody('rebuild', { envs: ['python'], source: '../x' }), { code: 'bad-body' });
  assert.throws(() => checkBody('pull', { repo: 'knapsack-benchmark-python' }), { code: 'bad-body' });
  assert.deepEqual(checkBody('rebuild', { envs: ['python', 'python'], source: 'local' }), { envs: ['python'], source: 'local', force: false });
  assert.deepEqual(checkBody('pull', { repo: 'knapview', force: 'yes' }), { repo: 'knapview', force: false });
});
