# knapsack-dev-panel

A local web page for algorithms devs: run Knapview and knapsack-server on this computer, see the state of Docker and of both apps, rebuild the MATLAB and Python worker images (from the pinned commits or your working copy), and pull and restart the apps.

Node standard library only: no install step.

## Start

```sh
node src/server.mjs        # or: npm start
```

Open the link it prints (`http://127.0.0.1:8090/?t=…`). Ctrl+C, or **Quit panel** on the page, stops the panel and everything it started.

## Needs

- Docker Desktop running (Windows: your account in the `docker-users` group).
- Node 22 or later, git, and pnpm 11 (the panel uses `%APPDATA%\npm\node_modules\pnpm\bin\pnpm.cjs` with its own Node if present, else `PNPM_CJS`, else `pnpm`).
- The four repos side by side, next to this one:
  `knapview`, `knapsack-server`, `knapsack-benchmark-python`, `knapsack-benchmark-matlab`.
- Knapview's `.env.local` pointing at the local server (copy `knapview/.env.local.example`).

## What the buttons do

| Button | Runs |
|---|---|
| Start all | the stack if not running, then the server, then Knapview |
| Start / Stop stack | `node scripts/local-up.mjs` / `docker compose down` in knapsack-server (DynamoDB :8001, MinIO :9100, mock sign-in :8085) |
| Server Start / Stop / Restart | `node scripts/run.mjs apps/api/src/main` in knapsack-server, port 8095 |
| Knapview Start / Stop / Restart | Vite in knapview, port 3000 |
| Rebuild Python / MATLAB / both | `pnpm build:agent`, `docker build` of `knapsack-worker-<env>:local`, then the algorithm list; restarts the server if the panel runs it |
| Pull and restart | `git pull --ff-only` of knapview or knapsack-server, `pnpm install` if the lockfile changed, the stack if its files changed, then restarts that app |

**Build from**
- *Pinned commits*: the benchmark commit in `knapsack-server/images/pins.json` (what production runs).
- *My working copy*: the files git sees in your benchmark checkout, including uncommitted edits and new files, without ignored ones (`.venv`, `__pycache__`, leftovers of renamed algorithms).

A new image replaces `knapsack-worker-<env>:local` only if its `describe` works. Its algorithm list goes to `.data/catalog/`, and the server started by the panel reads it (`CATALOG_DIR`), so new algorithms show in Knapview without changing knapsack-server.

The same build without the panel:

```sh
node bin/build-images.mjs python --source local
node bin/build-images.mjs                # both, pinned
```

## Safety

- Listens on 127.0.0.1 only; every API call needs the token printed at start; requests with another `Host` or `Origin` are refused.
- Fixed actions only. It never stashes, resets or switches branches, never pulls your benchmark repos, and never stops a server or Knapview it did not start.
- Stopping or restarting the server, or rebuilding, while a run is in progress asks first: the server marks a running run as failed when it starts again.
- Never run it as administrator.

## Settings

Optional `config.json` (see `config.example.json`) or environment variables:

| Setting | Default | Variable |
|---|---|---|
| `root` (folder of the repos) | parent of this repo | `KDP_ROOT` |
| `panelPort` | 8090 | `KDP_PORT` |
| `knapviewPort` | 3000 | `KDP_KNAPVIEW_PORT` |
| `apiPort` | 8095 | `KDP_API_PORT` |
| `dataDir` | `.data` | `KDP_DATA` |

If you change `knapviewPort`, the sign-in callback in Knapview's `.env.local` notes still says 3000; the mock sign-in accepts any port.

## Tests

```sh
npm test
```
