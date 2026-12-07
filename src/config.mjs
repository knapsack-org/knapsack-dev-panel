// Settings: defaults ← config.json (next to package.json, not committed) ← environment (KDP_*).
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PANEL_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const ENVS = ['python', 'matlab'];
export const APP_REPOS = ['knapview', 'knapsack-server'];

export function loadConfig(env = process.env, file = join(PANEL_DIR, 'config.json')) {
  const json = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
  const num = (v, d) => (v === undefined || v === '' ? d : Number(v));
  const root = resolve(env.KDP_ROOT ?? json.root ?? join(PANEL_DIR, '..'));
  const cfg = {
    root,
    panelPort: num(env.KDP_PORT ?? json.panelPort, 8090),
    knapviewPort: num(env.KDP_KNAPVIEW_PORT ?? json.knapviewPort, 3000),
    apiPort: num(env.KDP_API_PORT ?? json.apiPort, 8095),
    dataDir: resolve(env.KDP_DATA ?? json.dataDir ?? join(PANEL_DIR, '.data')),
    repos: {
      knapview: join(root, 'knapview'),
      'knapsack-server': join(root, 'knapsack-server'),
      python: join(root, 'knapsack-benchmark-python'),
      matlab: join(root, 'knapsack-benchmark-matlab'),
    },
  };
  for (const k of ['panelPort', 'knapviewPort', 'apiPort']) {
    if (!Number.isInteger(cfg[k]) || cfg[k] < 1 || cfg[k] > 65535) throw new Error(`config: ${k} must be a port number, got ${cfg[k]}`);
  }
  return cfg;
}
