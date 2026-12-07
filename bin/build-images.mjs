#!/usr/bin/env node
// Build knapsack-worker-<env>:local and the local catalog without the panel.
//   node bin/build-images.mjs [python] [matlab] [--source pinned|local] [--force]
// Without environments: both. --force builds even while a worker container runs.
import { ENVS, loadConfig } from '../src/config.mjs';
import { rebuild } from '../src/images.mjs';
import { workerContainers } from '../src/status.mjs';

const args = process.argv.slice(2);
const i = args.indexOf('--source');
const source = i >= 0 ? args[i + 1] : 'pinned';
const envs = args.filter((a, k) => ENVS.includes(a) && k !== i + 1);
const workers = await workerContainers();
if (workers.length && !args.includes('--force')) {
  console.error(`a run is in progress (${workers.map((w) => w.name).join(', ')}); wait for it, or pass --force`);
  process.exit(1);
}
try {
  await rebuild(loadConfig(), envs.length ? envs : ENVS, source, (line) => console.log(line));
} catch (err) {
  console.error(err.message);
  process.exit(1);
}
