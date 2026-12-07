// Knapsack dev panel page: status every 5 s while visible, actions, logs over SSE. Data goes in with textContent only.
const params = new URLSearchParams(location.search);
const token = params.get('t') || sessionStorage.getItem('kdpToken');
if (params.get('t')) {
  sessionStorage.setItem('kdpToken', params.get('t'));
  history.replaceState(null, '', '/'); // keep the token out of the address bar and history
}

const $ = (id) => document.getElementById(id);
const notice = $('notice');
let status = null;
let channel = 'actions';
let events = null;
let stopped = false; // after Quit: no more polling, keep the last message

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  Object.assign(node, props);
  for (const c of children) if (c != null) node.append(c);
  return node;
}

function say(text, kind = '') {
  notice.textContent = text;
  notice.className = `notice ${kind}`;
}

async function api(path, options = {}) {
  const res = await fetch(path, { ...options, headers: { 'x-panel-token': token, 'content-type': 'application/json', ...(options.headers || {}) } });
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body };
}

function ago(iso) {
  if (!iso) return '';
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (s < 90) return 'just now';
  if (s < 5400) return `${Math.round(s / 60)} min ago`;
  if (s < 129600) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} days ago`;
}

function setState(node, text, kind) {
  node.textContent = text;
  node.className = `state ${kind}`;
}

function render(s) {
  status = s;
  const busy = Boolean(s.action);
  // Docker
  setState($('docker-state'), s.docker.up ? `Running · Docker ${s.docker.version}` : s.docker.error, s.docker.up ? 'ok' : 'bad');
  const stack = $('stack-list');
  stack.replaceChildren(
    ...(s.stack.length
      ? s.stack.map((c) => el('li', {}, el('span', { textContent: c.service }), el('span', { className: `badge ${c.state === 'running' ? 'ok' : 'bad'}`, textContent: c.state })))
      : [el('li', { className: 'muted', textContent: s.docker.up ? 'Stack not started' : '' })]),
  );
  // Server and Knapview
  for (const [key, label] of [['server', 'Server'], ['knapview', 'Knapview']]) {
    const p = s[key];
    $(`${key}-port`).textContent = `:${p.port}`;
    const starting = p.managed && !p.up;
    setState($(`${key}-state`), p.up ? `Running${p.version ? ` · version ${p.version}` : ''}` : starting ? 'Starting…' : 'Stopped', p.up ? 'ok' : starting ? 'warn' : 'off');
    $(`${key}-detail`).textContent = p.managed ? `Started by the panel ${ago(p.startedAt)} (process ${p.pid}).` : p.up ? `${label} was not started by the panel: stop or restart it where it was started.` : '';
  }
  if (s.server.managed) $('server-detail').textContent += s.catalog ? ' Algorithms: from the latest image build.' : ' Algorithms: the list in knapsack-server.';
  const open = $('knapview-open');
  open.href = s.knapview.url;
  open.setAttribute('aria-disabled', String(!s.knapview.up));
  // Images
  const images = $('image-list');
  const envs = Object.entries(s.images);
  images.replaceChildren(
    ...(envs.length
      ? envs.map(([env, img]) => {
          const name = env === 'python' ? 'Python' : 'MATLAB';
          const from = !img.exists ? 'not built' : img.revision === 'local' ? `built ${ago(img.created)} from your working copy` : `built ${ago(img.created)} from ${String(img.revision).slice(0, 7)}`;
          return el(
            'li',
            {},
            el('span', {}, el('strong', { textContent: name }), ` ${from}`),
            el('span', { className: `badge ${img.outdated ? 'warn' : 'ok'}`, textContent: img.outdated ? `Out of date: ${img.reason}` : 'Up to date' }),
          );
        })
      : [el('li', { className: 'muted', textContent: 'Docker is not running' })]),
  );
  $('workers').textContent = s.workers.length ? `Run in progress: ${s.workers.map((w) => w.name).join(', ')}` : 'No run in progress.';
  // Busy state
  for (const b of document.querySelectorAll('[data-action],[data-rebuild],[data-pull]')) b.disabled = busy;
  if (!busy) {
    disable('server-start', s.server.up || s.server.managed);
    disable('server-stop', !s.server.up && !s.server.managed);
    disable('server-restart', !s.server.managed);
    disable('knapview-start', s.knapview.up || s.knapview.managed);
    disable('knapview-stop', !s.knapview.up && !s.knapview.managed);
    disable('knapview-restart', !s.knapview.managed);
    for (const b of document.querySelectorAll('[data-rebuild]')) b.disabled = !s.docker.up;
  }
  if (busy) say(`Running: ${s.action.name}…`, 'warn');
  else if (s.last) say(`${s.last.name}: ${s.last.message}`, s.last.ok ? 'ok' : 'bad');
}

function disable(action, value) {
  const b = document.querySelector(`[data-action="${action}"]`);
  if (b) b.disabled = value;
}

async function refreshStatus() {
  if (!token || stopped) return;
  try {
    const { status: code, body } = await api('/api/status');
    if (code === 401) return say('This page needs the link printed in the terminal where the panel started.', 'bad');
    render(body);
  } catch {
    say('The panel is not answering: is it still running?', 'bad');
  }
}

async function refreshGit(fetchRemote) {
  const rows = $('repo-rows');
  if (fetchRemote) $('git-refresh').disabled = true;
  const { body } = await api(`/api/git${fetchRemote ? '?fetch=1' : ''}`);
  $('git-refresh').disabled = false;
  rows.replaceChildren(
    ...body.map((r) => {
      const state = r.error ? r.error : [r.dirty ? 'uncommitted changes' : 'clean', r.behind ? `${r.behind} behind` : '', r.ahead ? `${r.ahead} ahead` : ''].filter(Boolean).join(' · ');
      const canPull = r.kind === 'app';
      const button = canPull ? el('button', { type: 'button', textContent: 'Pull and restart' }) : el('span', { className: 'muted', textContent: 'yours' });
      if (canPull) {
        button.dataset.pull = r.repo;
        button.setAttribute('aria-label', `Pull and restart ${r.name}`);
        button.disabled = Boolean(status?.action);
        button.addEventListener('click', () => act('pull', { repo: r.repo }));
      }
      return el(
        'tr',
        {},
        el('th', { scope: 'row', textContent: r.name }),
        el('td', { textContent: r.branch ?? '' }),
        el('td', {}, el('code', { textContent: r.head ?? '' })),
        el('td', { className: r.dirty || r.behind ? 'warn-text' : '', textContent: state }),
        el('td', {}, button),
      );
    }),
  );
}

async function act(name, body = {}) {
  let res = await api(`/api/actions/${name}`, { method: 'POST', body: JSON.stringify(body) });
  if (res.status === 409 && res.body.code === 'run-active') {
    $('confirm-text').textContent = `${res.body.message} Cancel to let it finish.`;
    const dialog = $('confirm');
    dialog.showModal();
    const answer = await new Promise((resolve) => dialog.addEventListener('close', () => resolve(dialog.returnValue), { once: true }));
    if (answer !== 'ok') return say('Nothing changed: the run goes on.');
    res = await api(`/api/actions/${name}`, { method: 'POST', body: JSON.stringify({ ...body, force: true }) });
  }
  if (res.status !== 202) return say(res.body.message || `Could not start ${name}`, 'bad');
  selectChannel('actions');
  refreshStatus();
}

// Logs
const logBox = $('log');
function showLines(lines) {
  logBox.textContent = lines.join('\n') + (lines.length ? '\n' : '');
  logBox.scrollTop = logBox.scrollHeight;
}
async function selectChannel(name) {
  channel = name;
  for (const tab of document.querySelectorAll('[role=tab]')) {
    const on = tab.dataset.channel === name;
    tab.setAttribute('aria-selected', String(on));
    tab.tabIndex = on ? 0 : -1;
    if (on) logBox.setAttribute('aria-labelledby', tab.id);
  }
  const { body } = await api(`/api/logs?channel=${name}`);
  showLines(body);
}
const tabs = [...document.querySelectorAll('[role=tab]')];
for (const tab of tabs) {
  tab.addEventListener('click', () => selectChannel(tab.dataset.channel));
  tab.addEventListener('keydown', (e) => {
    const i = tabs.indexOf(tab);
    const next = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1 }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    const t = tabs[(next + tabs.length) % tabs.length];
    t.focus();
    selectChannel(t.dataset.channel);
  });
}

// Wiring
for (const b of document.querySelectorAll('[data-action]')) b.addEventListener('click', () => act(b.dataset.action));
for (const b of document.querySelectorAll('[data-rebuild]')) {
  b.addEventListener('click', () => act('rebuild', { envs: b.dataset.rebuild.split(','), source: document.querySelector('input[name=source]:checked').value }));
}
$('git-refresh').addEventListener('click', () => refreshGit(true));
$('quit').addEventListener('click', async () => {
  stopped = true;
  events?.close();
  await api('/api/quit', { method: 'POST' }).catch(() => {});
  say('The panel stopped, with what it started. Start it again from a terminal.', 'warn');
  for (const b of document.querySelectorAll('button')) b.disabled = true;
});

if (!token) say('This page needs the link printed in the terminal where the panel started.', 'bad');
else {
  events = new EventSource(`/api/events?t=${encodeURIComponent(token)}`);
  events.addEventListener('log', (e) => {
    const { channel: c, line } = JSON.parse(e.data);
    if (c !== channel) return;
    const atBottom = logBox.scrollHeight - logBox.scrollTop - logBox.clientHeight < 40;
    logBox.textContent += line + '\n';
    if (atBottom) logBox.scrollTop = logBox.scrollHeight;
  });
  events.addEventListener('action', (e) => {
    const { state } = JSON.parse(e.data);
    refreshStatus();
    if (state !== 'started') refreshGit(false);
  });
  refreshStatus();
  refreshGit(false);
  selectChannel('actions');
  setInterval(() => document.visibilityState === 'visible' && refreshStatus(), 5000);
}
