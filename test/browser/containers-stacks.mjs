#!/usr/bin/env node
// Headless browser checks of "Add from repository" and of the
// check that "?" opens nothing and Preferences has no key list,
// with fake git and docker programs and an invented container runtime only.
//
//   node test/browser/containers-stacks.mjs [--out DIR] [--chrome PATH] [--theme dark|light]
//
// The script writes two shell scripts, `git` and `docker`, into a
// temporary folder and puts that folder first on the PATH of the program
// under test (the real git, docker, colima, podman and compose are never
// run, nothing is cloned over the network, ~/agent-monitor-stacks is never
// touched: the stacks folder is a temporary one). The fake git "clones" an
// invented repository folder; the fake docker only writes down what it was
// asked and prints a few lines; this process watches that record and makes
// the invented runtime show the containers a "compose up" would start.
// Then Chrome headless drives the panel with real mouse and keyboard input:
// the feature absent unless enabled, refused links, a repository with
// nothing to run, a Dockerfile only, several compose files, variables with
// secrets (written to a 0600 .env and never shown again), a busy port
// changed through an override file, the streamed output and Cancel,
// Update / Stop / Start / Remove with its second confirmation, the marker
// in the list, the phone layout, light and dark, and that Preferences
// has no key list. Needs Node 22+ and Chrome; no packages.

import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync, unlinkSync, statSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { Harness, socketRoot, sleep, VISIBLE_EXPR, VISIBLE_CHECK } from './lib/harness.mjs';

const sockDir = mkdtempSync(path.join(socketRoot(), 'amst-'));
const work = mkdtempSync(path.join(tmpdir(), 'amst-work-'));
const fakeBin = path.join(work, 'bin');
const reposDir = path.join(work, 'repos');
const stacksDir = path.join(work, 'stacks');
const callsLog = path.join(work, 'calls.log');
const sleepFlag = path.join(work, 'sleep.flag');

const SECRET = 'sk-test-' + 'Zq9'.repeat(8);

function writeFakes() {
  mkdirSync(fakeBin, { recursive: true });
  const git = `#!/bin/sh
echo "git $*" >> "$FAKE_LOG"
case "$1" in
clone)
  for a in "$@"; do dest="$a"; done
  name=$(basename "$dest")
  if [ ! -d "$FAKE_REPOS/$name" ]; then echo "fatal: repository not found" >&2; exit 128; fi
  echo "Cloning into '$dest'..."
  mkdir -p "$dest" && cp -R "$FAKE_REPOS/$name/." "$dest"
  echo "done."
  ;;
pull) echo "Already up to date." ;;
esac
`;
  const docker = `#!/bin/sh
echo "docker $*" >> "$FAKE_LOG"
echo "compose: $*"
echo " Container started"
if [ -f "$FAKE_SLEEP" ]; then exec sleep 30; fi
`;
  writeFileSync(path.join(fakeBin, 'git'), git);
  writeFileSync(path.join(fakeBin, 'docker'), docker);
  chmodSync(path.join(fakeBin, 'git'), 0o755);
  chmodSync(path.join(fakeBin, 'docker'), 0o755);
}

function repo(name, files) {
  for (const [rel, body] of Object.entries(files)) {
    const p = path.join(reposDir, name, rel);
    mkdirSync(path.dirname(p), { recursive: true });
    writeFileSync(p, body);
  }
}

let busyPort = 0;
let busyServer = /** @type {import('node:net').Server | null} */ (null);

function inventRepos() {
  repo('acme-shop', {
    'docker-compose.yml': `name: shop
services:
  web:
    build: .
    image: invented/web
    ports:
      - "${busyPort}:80"
      - "9000"
    environment:
      - API_KEY=\${API_KEY}
      - MODE=\${MODE:-fast}
  db:
    image: invented/db:16
    environment:
      POSTGRES_PASSWORD: \${DB_PASSWORD:?needs a password}
`,
    '.env.example': 'API_KEY=changeme\nMODE=slow\n',
    'deploy/compose.prod.yml': 'services:\n  web:\n    image: invented/web\n',
  });
  repo('acme-tool', { Dockerfile: 'FROM scratch\nEXPOSE 3000\n' });
  repo('acme-docs', { 'README.md': 'only words\n' });
  repo('acme-multi', {
    'compose.yaml': 'services:\n  api:\n    image: invented/api\n    ports: ["18400:80"]\n  worker:\n    image: invented/worker\n',
    'docker-compose.dev.yml': 'services:\n  devbox:\n    image: invented/dev\n',
    'app/docker-compose.yaml': 'services:\n  inner:\n    image: invented/inner\n',
  });
}

// The invented runtime: containers show up when the fake docker is asked to
// "up" a project, and change on stop, start and down.

class FakeRuntime {
  constructor(sock) {
    this.sock = sock;
    this.containers = [];
    this.n = 0;
    this.seen = 0;
    this.server = null;
    this.timer = null;
  }
  add(name, project, state = 'running', built = '') {
    const now = Math.floor(Date.now() / 1000);
    const Id = (0xc000 + ++this.n).toString(16).padStart(4, '0').repeat(16);
    this.containers.push({
      Id,
      name,
      project,
      Image: 'invented/' + name,
      State: state,
      built,
      Status: state === 'running' ? 'Up 5 seconds' : 'Exited (0) 3 seconds ago',
      started: new Date((now - 5) * 1000).toISOString(),
    });
  }
  // Reads what the fake docker recorded since the last look.
  watch() {
    this.timer = setInterval(() => {
      if (!existsSync(callsLog)) return;
      const lines = readFileSync(callsLog, 'utf8').split('\n').filter(Boolean);
      for (const l of lines.slice(this.seen)) this.follow(l);
      this.seen = lines.length;
    }, 80);
  }
  // What one recorded compose command does to the containers.
  follow(l) {
    const m = /^docker compose -p (\S+) /.exec(l);
    if (!m) return;
    const p = m[1];
    if (/ up -d --build/.test(l)) {
      if (!this.containers.some((c) => c.project === p)) this.add(p + '-web-1', p);
    }
    if (/ stop$/.test(l))
      for (const c of this.containers.filter((c) => c.project === p))
        Object.assign(c, { State: 'exited', Status: 'Exited (0) 1 second ago' });
    if (/ start$/.test(l))
      for (const c of this.containers.filter((c) => c.project === p)) Object.assign(c, { State: 'running', Status: 'Up 1 second' });
    if (/ down/.test(l)) this.containers = this.containers.filter((c) => c.project !== p);
  }
  start() {
    if (existsSync(this.sock)) unlinkSync(this.sock);
    this.server = http.createServer((req, res) => this.serve(req, res));
    this.watch();
    return /** @type {Promise<void>} */ (
      new Promise((resolve) => /** @type {import('node:http').Server} */ (this.server).listen(this.sock, resolve))
    );
  }
  stop() {
    clearInterval(/** @type {NodeJS.Timeout} */ (this.timer));
    if (!this.server) return Promise.resolve();
    const s = this.server;
    this.server = null;
    return /** @type {Promise<void>} */ (
      new Promise((resolve) => {
        s.close(() => resolve());
        s.closeAllConnections();
      })
    );
  }
  json(res, code, v) {
    res.writeHead(code, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(v));
  }
  find(id) {
    return this.containers.find((c) => c.Id === id);
  }
  list(res) {
    return this.json(
      res,
      200,
      this.containers.map((c) => ({
        Id: c.Id,
        Names: ['/' + c.name],
        Image: c.Image,
        State: c.State,
        Status: c.Status,
        Created: 1700000000,
        ImageID: 'sha256:' + c.Id,
        Ports: c.ports || [],
        Labels: c.project ? { 'com.docker.compose.project': c.project } : {},
      })),
    );
  }
  image(res, ref) {
    const c = this.find(ref.replace('sha256:', ''));
    if (!c?.built) return this.json(res, 404, { message: 'No such image' });
    return this.json(res, 200, { Id: ref, Created: c.built });
  }
  stats(res, id) {
    const c = this.find(id);
    if (!c || c.State !== 'running') return this.json(res, 409, { message: 'not running' });
    return this.json(res, 200, {
      cpu_stats: { cpu_usage: { total_usage: 1e8 }, system_cpu_usage: 4e9, online_cpus: 2 },
      precpu_stats: { cpu_usage: { total_usage: 0 } },
      memory_stats: { usage: 32 * 1048576, limit: 512 * 1048576, stats: {} },
    });
  }
  serve(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const parts = url.pathname.split('/').filter(Boolean);
    if (url.pathname === '/_ping') return res.end('OK');
    if (url.pathname === '/containers/json') return this.list(res);
    if (parts[0] === 'images' && parts.length === 3) return this.image(res, parts[1]);
    if (parts[0] === 'containers' && parts.length === 3) return this.one(res, parts[1], parts[2]);
    return this.json(res, 404, { message: 'page not found' });
  }
  // What is asked of one container.
  one(res, id, what) {
    if (what === 'json') return this.inspect(res, id);
    if (what === 'stats') return this.stats(res, id);
    return this.json(res, 404, { message: 'page not found' });
  }
  inspect(res, id) {
    const c = this.find(id);
    if (!c) return this.json(res, 404, { message: 'No such container' });
    return this.json(res, 200, { Id: c.Id, RestartCount: 0, State: { Status: c.State, StartedAt: c.started }, Config: { Tty: false } });
  }
}

let h;
const check = (name, ok, detail) => h.check(name, ok, detail);
const page = (method, params) => h.page(method, params);
const evaluate = (expr) => h.evaluate(expr);
const until = (expr, ms = 10000, step = 100) => h.until(expr, ms, step);
const mouse = (type, x, y, extra) => h.mouse(type, x, y, extra);
const shot = (name) => h.shot(name);

async function clickOn(sel) {
  const at = await evaluate(
    `(() => { const n = document.querySelector(${JSON.stringify(sel)}); if (!n) return null; n.scrollIntoView({ block: 'nearest' }); const r = n.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`,
  );
  if (!at) throw new Error('nothing to click at ' + sel);
  await mouse('mouseMoved', at[0], at[1], { button: 'none' });
  await mouse('mousePressed', at[0], at[1]);
  await mouse('mouseReleased', at[0], at[1]);
}

async function key(k, code, keyCode) {
  const text = k === 'Enter' ? '\r' : undefined;
  await page('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', key: k, code, windowsVirtualKeyCode: keyCode, text });
  await page('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: keyCode });
}

// Types into a field with a click first (the old value is replaced).
async function typeInto(sel, text) {
  await clickOn(sel);
  await evaluate(`document.querySelector(${JSON.stringify(sel)}).select()`);
  if (text === '') await key('Backspace', 'Backspace', 8);
  else await page('Input.insertText', { text });
}

const calls = () => (existsSync(callsLog) ? readFileSync(callsLog, 'utf8') : '');
const panelText = () => evaluate(`document.querySelector('.stk-panel') ? document.querySelector('.stk-panel').innerText : ''`);

async function addRepo(url, ref = '') {
  await typeInto('.stk-url', url);
  if (ref) await typeInto('.stk-ref', ref);
  await clickOn('.stk-form .stk-primary');
}

async function startOver() {
  if (await evaluate(`!!document.querySelector('.stk-form .stk-url')`)) return;
  await evaluate(
    `(() => { const b = [...document.querySelectorAll('.stk-panel .stk-actions button, .stk-panel .stk-result button')].find((x) => x.textContent === 'Back' || x.textContent === 'Done'); if (b) b.click(); })()`,
  );
  if (!(await until(`!!document.querySelector('.stk-url')`, 1500))) {
    await clickOn('.stk-trigger');
    await clickOn('.stk-trigger');
    await until(`!!document.querySelector('.stk-url')`, 3000);
  }
}

async function theInventedComputer(ctx) {
  writeFakes();
  // A free port that the check itself keeps busy (invented repositories name it).
  busyServer = net.createServer();
  await /** @type {Promise<void>} */ (new Promise((r) => /** @type {import('node:net').Server} */ (busyServer).listen(0, '0.0.0.0', r)));
  busyPort = /** @type {import('node:net').AddressInfo} */ (/** @type {import('node:net').Server} */ (busyServer).address()).port;
  inventRepos();

  const sock = path.join(sockDir, 'colima.sock');
  const fake = new FakeRuntime(sock);
  fake.add('other-app-1', 'other');
  fake.add('other-db-1', 'other');
  await fake.start();

  const bin = h.build();
  const bots = [{ id: 'lead', name: 'Lead', role: 'coordinator' }];
  const onPath = {
    PATH: fakeBin + path.delimiter + process.env.PATH,
    FAKE_LOG: callsLog,
    FAKE_REPOS: reposDir,
    FAKE_SLEEP: sleepFlag,
    DOCKER_HOST: '',
  };
  const offCfg = h.writeConfig('off', { version: 1, source: { kind: 'demo' }, containers: { socket: sock }, bots });
  const onCfg = h.writeConfig('on', {
    version: 1,
    source: { kind: 'demo' },
    containers: { socket: sock, stacks: { enabled: true, dir: stacksDir } },
    bots,
  });
  Object.assign(ctx, { fake, bin, onPath, offCfg, onCfg });
}

async function theFeatureOff(ctx) {
  const { bin, onPath, offCfg } = ctx;
  const off = await h.serve(bin, ['-config', offCfg], 0, onPath);
  await h.browser({ ready: false, ignoreLog: (t) => /\/api\/stacks\/add/.test(t) && /40[045]/.test(t) });
  await h.viewport(1470, 900);
  await page('Page.navigate', { url: off.base + '#/agents' });
  check('page loads', await until(`document.body.dataset.section === 'agents'`, 15000));
  check(VISIBLE_CHECK, await evaluate(VISIBLE_EXPR));
  await clickOn('.rail-link[href="#/containers"]');
  check(
    'containers on, stacks off: the section lists containers',
    await until(`document.querySelectorAll('#section-containers .ctr-row').length === 2`, 8000),
  );
  const offApi = await evaluate(
    `(async () => { const g = await (await fetch('/api/stacks')).json(); const t = (await (await fetch('/api/session')).json()).token; const p = await fetch('/api/stacks/add', { method: 'POST', headers: { 'X-Agent-Monitor-Token': t, 'Content-Type': 'application/json' }, body: '{"url":"https://github.com/acme/shop"}' }); return { g, status: p.status }; })()`,
  );
  check(
    'without the configuration there is no button and no endpoint that acts',
    offApi.g.enabled === false &&
      (offApi.status === 404 || offApi.status === 405) &&
      (await evaluate(`!!document.querySelector('.stk-trigger') && document.querySelector('.stk-trigger').hidden`)) &&
      !calls().includes('git clone'),
    JSON.stringify(offApi),
  );
  await h.stopChild(off.child);
}

async function theFeatureOn(ctx) {
  const { bin, onPath, onCfg } = ctx;
  const on = await h.serve(bin, ['-config', onCfg], 0, onPath);
  await page('Page.addScriptToEvaluateOnNewDocument', {
    source: `window.__errors = []; addEventListener('error', (e) => window.__errors.push(String(e.message)));`,
  });
  await page('Page.navigate', { url: on.base + '#/containers' });
  check(
    'the section shows the containers and the Add from repository button',
    await until(
      `document.querySelectorAll('#section-containers .ctr-row').length === 2 && !document.querySelector('.stk-trigger').hidden`,
      10000,
    ),
  );
  check(
    'the shortcuts button at the right of the header is gone',
    await evaluate(
      `!document.querySelector('.ctr-keys-btn') && !document.querySelector('.ctr-pagehead [aria-label^="Keyboard shortcuts"]')`,
    ),
  );
  Object.assign(ctx, { on });
}

// Of the list beside or under the panel: its width, its rows' places, the width of each row's name,
// the cells the width has room for that do not show, and what the panel lies over.
const THE_LIST = `(() => {
  const sec = document.querySelector('#section-containers'), panel = sec.querySelector('.stk-panel');
  const p = panel && !panel.hidden ? panel.getBoundingClientRect() : null;
  const box = (n) => n.getBoundingClientRect();
  const under = (n) => { const r = box(n); return !!p && r.width > 0 && r.right > p.left + 0.5 && r.left < p.right && r.bottom > p.top + 0.5 && r.top < p.bottom; };
  const rows = [...sec.querySelectorAll('.ctr-row')], width = sec.querySelector('.ctr-rows').clientWidth;
  // A narrow row has no column for the state word, only a wide one has the line of CPU and the links' own.
  // The word stands from 598px of rows. Its column and a 160px name would fit from 492, but rows that
  // narrow also come with the panel closed (beside a log, in a small window), whose look stays as it
  // is: so up to 597 they go without the word, and are not missed here.
  const cells = ['.gh-status', '.ctr-name', '.ctr-image', '.ctr-cpu', '.ctr-mem', '.ctr-menu', ...(width >= 598 ? ['.ctr-word'] : []), ...(width >= 938 ? ['.ctr-spark'] : [])];
  const missing = rows.flatMap((row) => {
    const links = row.querySelector('.ctr-links-grid.is-empty') ? [] : [width >= 938 ? '.ctr-links-grid .ctr-link' : '.ctr-links-inline .ctr-link'];
    return [...cells, ...links].filter((s) => !row.querySelector(s)?.getClientRects().length);
  });
  const name = (row) => {
    const main = row.querySelector('.gh-row-main');
    const cell = getComputedStyle(main).display === 'contents' ? row.querySelector('.gh-row-title') : main;
    return Math.floor((under(cell) ? p.left : box(cell).right) - box(cell).left);
  };
  return {
    width, missing,
    beside: sec.classList.contains('has-stk-room'),
    at: rows.map((n) => [box(n).top, box(n).left, box(n).height]),
    wide: rows.map((n) => Math.round(box(n).width)),
    names: rows.map(name),
    links: sec.querySelectorAll('.ctr-links-grid:not(.is-empty)').length,
    under: [...sec.querySelectorAll(':is(.ctr-row, .ctr-cols) > *, .ctr-row :is(.gh-row-main, .gh-row-side) > *, .ctr-toolbar button, .ctr-toolbar input')].filter(under).map((n) => n.className),
    words: getComputedStyle(sec.querySelector('.ctr-col-cpu')).visibility,
  };
})()`;

const openTheAdd = async () => {
  await clickOn('.stk-trigger');
  await until(`!document.querySelector('.stk-panel').hidden`, 3000);
  await sleep(400);
};
const shutTheAdd = async () => {
  await clickOn('.section-head[data-page="containers"] .page-back');
  const shut = await until(`document.querySelector('.stk-panel').hidden`, 3000);
  await sleep(300);
  return shut;
};

// The panel takes its own room beside the rows, which take the layout of the width left to them; where
// a name could not keep 160px there, it lies over the list. Closing gives the rows back their places.
async function theListBesideTheAdd(w, hh, beside) {
  await h.viewport(w, hh);
  await sleep(400);
  const before = await evaluate(THE_LIST);
  await openTheAdd();
  const open = await evaluate(THE_LIST);
  await shot('stacks-beside-' + w);
  const shut = await shutTheAdd();
  const after = await evaluate(THE_LIST);
  const at = `at ${w}x${hh}`;
  const told = JSON.stringify(open);
  check(`names keep 160px beside "Add from repository", ${at}`, open.names.length === 2 && open.names.every((n) => n >= 160), told);
  check(`the rows show every column their width has room for, ${at}`, before.links === 1 && !open.missing.length, told);
  if (beside) {
    check(`the open panel lies over no column of the list and no control of its bar, ${at}`, open.beside && !open.under.length, told);
  } else {
    check(
      `with no room for both the panel lies over the list, whose column words go, ${at}`,
      !open.beside && open.words === 'hidden' && String(open.at) === String(before.at) && String(open.wide) === String(before.wide),
      told,
    );
  }
  check(
    `closing it gives the rows back their places, ${at}`,
    shut && String(after.at) === String(before.at),
    JSON.stringify([before.at, after.at]),
  );
  // Where the rows stay wide they do not move at all.
  if (w >= 1920)
    check(
      `wide rows do not move by a pixel when it opens, ${at}`,
      String(open.at) === String(before.at),
      JSON.stringify([before.at, open.at]),
    );
}

// Of a long list's rows, one with a port and one with only its image's age: whether the name and its
// line stand side by side, how wide each is, whether the uptime shows whole, and the links' column.
const longRows = (ids) => `(() => {
  const sec = document.querySelector('#section-containers');
  const of = (id) => {
    const row = sec.querySelector('.ctr-row[data-id^="' + id.slice(0, 12) + '"]'), box = (s) => row.querySelector(s).getBoundingClientRect();
    const name = box('.gh-row-title'), line = box('.gh-row-meta'), up = box('.ctr-uptime');
    return { oneLine: line.left >= name.right, name: Math.floor(name.width), line: Math.floor(line.width), uptime: up.width > 0 && up.right <= line.right + 0.5,
      links: Math.round(box('.ctr-links-grid').width), age: !!row.querySelector('.ctr-links-grid .ctr-age')?.getClientRects().length };
  };
  return { rows: sec.querySelector('.ctr-rows').clientWidth, linked: of('${ids[0]}'), plain: of('${ids[1]}') };
})()`;

// A window in which the closed list's rows are `px` wide.
async function rowsAsWideAs(px) {
  await h.viewport(1200, 900);
  await sleep(300);
  await h.viewport(1200 + px - (await evaluate(`document.querySelector('.ctr-rows').clientWidth`)), 900);
  await sleep(300);
}

// Makes the list a long one: twelve more, whose images say when they were built, and a long name on
// the first. Answers the ids of a row with a port and of one without, and what undoes it.
async function aLongList(fake) {
  const [linked] = fake.containers;
  const kept = fake.containers.length,
    name = linked.name;
  linked.name = 'other-app-with-a-rather-long-name-1';
  for (let i = 10; i < 22; i++) fake.add('other-job-with-a-rather-long-name-' + i, 'other', 'running', '2026-01-02T03:04:05Z');
  const long = await until(
    `!!document.querySelector('#section-containers .ctr-list.is-compact') && document.querySelectorAll('#section-containers .ctr-links-grid .ctr-age').length === 12`,
    20000,
  );
  check('the list of fourteen is a long one, its images’ ages read', long);
  const undo = () => {
    fake.containers.length = kept;
    linked.name = name;
  };
  return { ids: [linked.Id, fake.containers[kept].Id], undo };
}

// The narrowest rows of one line: the name, its line and the row without a links column.
async function atTheOneLineWidth(read) {
  await rowsAsWideAs(1106);
  const got = await read();
  check(
    'at 1106px of rows a long name keeps 160px and its line 190px, side by side, the uptime whole',
    got.rows === 1106 && got.linked.oneLine && got.linked.name >= 160 && got.linked.line >= 190 && got.linked.uptime,
    JSON.stringify(got),
  );
  check(
    'a one-line row whose links column shows nothing gives it to the name and its line',
    got.plain.oneLine && !got.plain.links && got.plain.name >= 160 && got.plain.uptime,
    JSON.stringify(got),
  );
}

async function onePixelNarrower(read) {
  await rowsAsWideAs(1105);
  const got = await read();
  check(
    'one pixel narrower the name stands over its line, the image’s age beside it',
    got.rows === 1105 && !got.linked.oneLine && !got.plain.oneLine && got.linked.uptime && got.plain.age,
    JSON.stringify(got),
  );
}

async function longNamesBesideThePanel(read) {
  for (const [w, hh, oneLine] of [
    [1920, 1080, true],
    [1500, 900, false],
  ]) {
    await h.viewport(w, hh);
    await sleep(300);
    await openTheAdd();
    const got = await read();
    await shot('stacks-long-' + w);
    check(
      `a long name keeps 160px in a ${oneLine ? 'one' : 'two'}-line row beside the panel, at ${w}x${hh}`,
      got.linked.oneLine === oneLine && got.linked.name >= 160 && got.plain.name >= 160 && got.linked.uptime && got.plain.uptime,
      JSON.stringify(got),
    );
    await shutTheAdd();
  }
}

// Past a dozen containers the rows are one line, the name and its line side by side, but only where
// the name keeps 160px and the image and uptime about 190px; narrower, the name stands over them.
async function longNamesInALongList(fake) {
  const { ids, undo } = await aLongList(fake);
  const read = () => evaluate(longRows(ids));
  await atTheOneLineWidth(read);
  await onePixelNarrower(read);
  await longNamesBesideThePanel(read);
  undo();
}

// An engine may make the box whose width the rows ask for the containing block of their menus (as
// layout containment does). The last row's menu, which reaches past the list's end, shows whole even so.
async function theLastMenuIsWhole(panel) {
  const at = await evaluate(`(() => {
    const sec = document.querySelector('#section-containers');
    for (const n of sec.querySelectorAll('*')) if (getComputedStyle(n).containerName === 'ctr-rows') n.style.contain = 'layout';
    const b = [...sec.querySelectorAll('.ctr-row .ctr-kebab')].pop();
    b.click();
    const pop = b.closest('.ctr-menu').querySelector('.gh-menu-pop'), entries = [...pop.querySelectorAll('[role^="menuitem"]')], last = entries.pop();
    const r = last.getBoundingClientRect(), hit = document.elementFromPoint(r.left + r.width / 2, r.bottom - 3);
    const got = { past: Math.round(pop.getBoundingClientRect().bottom - sec.querySelector('.ctr-scroll').getBoundingClientRect().bottom), whole: !!hit && last.contains(hit), last: last.textContent };
    b.click();
    for (const n of sec.querySelectorAll('[style*="contain"]')) n.style.contain = '';
    return got;
  })()`);
  check(`the last row's menu, past the list's end, is whole, the panel ${panel}`, at.past > 0 && at.whole, JSON.stringify(at));
}

async function theRoomBesideTheRows(ctx) {
  const [first] = ctx.fake.containers;
  first.ports = [{ IP: '0.0.0.0', PrivatePort: 80, PublicPort: 18080, Type: 'tcp' }];
  await until(`!!document.querySelector('#section-containers .ctr-link')`, 15000);
  await openTheAdd();
  for (let i = 0; i < 2; i++) {
    await shutTheAdd();
    await openTheAdd();
  }
  const errors = await evaluate(`window.__errors`);
  check('no window error over three openings of the panel', !!errors && !errors.length, JSON.stringify(errors));
  await theLastMenuIsWhole('open');
  await shutTheAdd();
  await theLastMenuIsWhole('closed');
  for (const [w, hh, beside] of [
    [1920, 1080, true],
    [1440, 900, true],
    [1100, 720, true],
    [960, 720, true],
    [860, 720, false],
  ])
    await theListBesideTheAdd(w, hh, beside);
  await longNamesInALongList(ctx.fake);
  delete first.ports;
  // The panel is as never opened for what follows.
  await h.viewport(1470, 900);
  await h.page('Page.reload');
  await until(
    `document.querySelectorAll('#section-containers .ctr-row').length === 2 && !document.querySelector('.stk-trigger').hidden`,
    8000,
  );
}

async function theLinkStep() {
  await h.viewport(1470, 900);
  await clickOn('.stk-trigger');
  check(
    'a right panel opens, the link field has the focus, the page is not covered on the left',
    (await until(
      `!document.querySelector('.stk-panel').hidden && document.activeElement && document.activeElement.classList.contains('stk-url')`,
      3000,
    )) &&
      (await evaluate(
        `(() => { const r = document.querySelector('.stk-panel').getBoundingClientRect(); return r.right >= innerWidth - 1 && r.width <= 441 && r.left > innerWidth * 0.6; })()`,
      )),
  );
  await shot('stacks-link');
  await sleep(400);
  await h.audit('the panel, first step');
}

// A web view may leave the focus on the page when a button is pressed: closing
// the panel then gives it to the button all the same.
async function theFocusWhenThePageHadIt() {
  const at = () => evaluate(`document.activeElement.tagName + ' ' + document.activeElement.className`);
  const open = `!document.querySelector('.stk-panel').hidden && document.activeElement.classList.contains('stk-url')`;
  const shut = `document.querySelector('.stk-panel').hidden && document.activeElement === document.querySelector('.stk-trigger')`;
  await key('Escape', 'Escape', 27);
  await until(shut, 3000);
  for (const way of ['Escape', 'Back']) {
    await evaluate(`document.activeElement.blur(); document.querySelector('.stk-trigger').click()`);
    check(`opened while the page had the focus, then ${way}: the link field has it`, await until(open, 3000), await at());
    await sleep(300);
    if (way === 'Escape') await key('Escape', 'Escape', 27);
    else await clickOn('[aria-label="Back to Containers"]');
    check(`closed by ${way}, the button has the focus, not the page`, await until(shut, 3000), await at());
    await sleep(300);
  }
  await clickOn('.stk-trigger');
  await until(open, 3000);
}

async function linksRefusedAndMissing() {
  for (const bad of [
    'git@github.com:acme/shop.git',
    'file:///etc/passwd',
    'http://github.com/acme/shop',
    'https://evil.example/acme/shop',
  ]) {
    await addRepo(bad);
    check('refused: ' + bad, await until(`!!document.querySelector('.stk-form .gh-flash.is-error')`, 3000), await panelText());
    await evaluate(`document.querySelector('.stk-err').textContent = ''`);
  }
  check('nothing was cloned for the refused links', !calls().includes('git clone'), calls());

  await addRepo('https://github.com/acme/missing');
  check(
    'a failed clone says so and leaves no folder',
    (await until(`!!document.querySelector('.stk-state[data-state="failed"]')`, 8000)) &&
      !existsSync(path.join(stacksDir, 'acme-missing')) &&
      /exit code 128/.test(await panelText()),
    await panelText(),
  );
  await startOver();
}

async function nothingToRun() {
  await addRepo('https://github.com/acme/docs');
  check(
    'neither compose file nor Dockerfile: it says so plainly',
    (await until(`!!document.querySelector('.stk-panel .gh-blankslate')`, 8000)) && /Nothing to run here/.test(await panelText()),
    await panelText(),
  );
  const nothingSad = await h.sadSlimes('.stk-panel .gh-blankslate');
  check('nothing to run: the sad slime stays sad at rest, under the pointer and after a click', nothingSad.ok, nothingSad.detail);
  await shot('stacks-nothing');
  await startOver();
}

async function aDockerfileOnly() {
  await addRepo('https://github.com/acme/tool');
  check(
    'a Dockerfile only offers a single-service build with a port field, filled from EXPOSE',
    (await until(`!!document.querySelector('.stk-panel #stk-1-dport') || !!document.querySelector('.stk-panel .stk-port')`, 8000)) &&
      (await evaluate(`document.querySelector('.stk-panel .stk-port').value === '3000'`)),
    await panelText(),
  );
  check(
    'the review says what will run and warns that building runs the code',
    /what will run/i.test(await panelText()) &&
      /Building runs this repository's code on your machine\./.test(await panelText()) &&
      /Dockerfile/.test(await panelText()),
    await panelText(),
  );
  await typeInto('.stk-port', '4100');
  await shot('stacks-dockerfile');
  await clickOn('.stk-go');
  check(
    'Build & start streams the output live',
    await until(
      `document.querySelectorAll('.stk-out li').length >= 2 && /up -d --build/.test(document.querySelector('.stk-out').innerText)`,
      8000,
    ),
    await panelText(),
  );
  check('a clear result', await until(`!!document.querySelector('.stk-state[data-state="ok"]')`, 8000));
  await shot('stacks-built');
  const gen = path.join(stacksDir, 'acme-tool.generated.yaml');
  check(
    'the generated file publishes 4100 to the exposed 3000 and the command is fixed',
    existsSync(gen) &&
      /"4100:3000"/.test(readFileSync(gen, 'utf8')) &&
      calls().includes('docker compose -p tool -f ' + gen + ' up -d --build'),
    calls(),
  );
  check(
    'afterwards the containers appear in the list under the project, marked as added',
    await until(
      `[...document.querySelectorAll('#section-containers .ctr-group')].some((g) => g.dataset.project !== 'other' && !g.querySelector('.ctr-added').hidden)`,
      10000,
    ),
    await evaluate(
      `[...document.querySelectorAll('#section-containers .ctr-group')].map((g) => g.dataset.project + ':' + g.querySelector('.ctr-added').hidden).join(' ')`,
    ),
  );
  await shot('stacks-marked');
}

async function severalComposeFiles() {
  await startOver();
  await addRepo('https://github.com/acme/multi');
  check(
    'several compose files: a choice, the best (the one at the top) preselected',
    (await until(`!!document.querySelector('.stk-compose')`, 8000)) &&
      (await evaluate(
        `(() => { const s = document.querySelector('.stk-compose'); return s.options.length === 3 && s.options[s.selectedIndex].text.startsWith('compose.yaml') && /best guess/.test(s.options[0].text); })()`,
      )),
    await panelText(),
  );
  check(
    'services of the chosen file are listed and checked by default',
    await evaluate(
      `[...document.querySelectorAll('.stk-panel .stk-group input[type=checkbox]')].map((c) => c.checked).join() === 'true,true'`,
    ),
  );
  await evaluate(
    `(() => { const s = document.querySelector('.stk-compose'); s.value = '1'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`,
  );
  check(
    'choosing another compose file shows its services',
    await until(
      `/devbox/.test(document.querySelector('.stk-panel').innerText) && !/worker/.test(document.querySelector('.stk-panel').innerText)`,
      3000,
    ),
    await panelText(),
  );
  await evaluate(
    `(() => { const s = document.querySelector('.stk-compose'); s.value = '0'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`,
  );
  await until(`/worker/.test(document.querySelector('.stk-panel').innerText)`, 3000);
}

async function theComposeListbox() {
  // the compose choice is the app's own listbox (no native select), by mouse and by keyboard
  await clickOn('.stk-compose');
  const lb = await evaluate(
    `({ role: document.querySelector('.lb-pop')?.getAttribute('role'), opts: [...document.querySelectorAll('.lb-opt')].map((o) => o.getAttribute('aria-selected')).join(), focus: document.activeElement.dataset.value, native: document.querySelectorAll('.stk-panel select, select.stk-compose').length, expanded: document.querySelector('.stk-compose').getAttribute('aria-expanded') })`,
  );
  check(
    'the compose file choice is a styled listbox (no native select): the current file checked and focused',
    lb.role === 'listbox' && lb.opts === 'true,false,false' && lb.focus === '0' && lb.native === 0 && lb.expanded === 'true',
    JSON.stringify(lb),
  );
  await clickOn('.lb-opt[data-value="1"]');
  check(
    'picking a file with the mouse shows its services and closes the list',
    await until(`/devbox/.test(document.querySelector('.stk-panel').innerText) && !document.querySelector('.lb-pop')`, 3000),
  );
  await evaluate(`document.querySelector('.stk-compose').focus()`);
  await key('ArrowDown', 'ArrowDown', 40);
  await key('Home', 'Home', 36);
  await key('Enter', 'Enter', 13);
  check(
    'by keyboard: ArrowDown opens, Home moves to the first, Enter picks it and the services change back',
    await until(
      `/worker/.test(document.querySelector('.stk-panel').innerText) && !document.querySelector('.lb-pop') && document.activeElement === document.querySelector('.stk-compose')`,
      3000,
    ),
  );
  await evaluate(`document.querySelector('.stk-compose').focus()`);
  await key('ArrowDown', 'ArrowDown', 40);
  await key('Escape', 'Escape', 27);
  check(
    'Escape closes the list and returns the focus to the button',
    await evaluate(`!document.querySelector('.lb-pop') && document.activeElement === document.querySelector('.stk-compose')`),
  );
  await shot('stacks-several');
}

async function aPortWithoutAHostPort() {
  check(
    'a port published without a host port is no problem',
    await evaluate(`!/A port must be/.test(document.querySelector('.stk-problems').innerText)`),
    await panelText(),
  );
}

// The port moved to newPort, and the one published without a host port as written.
const portsAsAsked = (override, newPort) => override.includes('"' + newPort + ':80"') && override.includes('- "9000"\n');

async function theOptionsForm(ctx) {
  await startOver();
  await addRepo('https://github.com/acme/shop', 'v1.2');
  check(
    'a branch or tag is passed to git clone with fixed arguments',
    (await until(`!!document.querySelector('.stk-vars')`, 8000)) &&
      calls().includes('git clone --depth 1 --branch v1.2 -- https://github.com/acme/shop ' + path.join(stacksDir, 'acme-shop')),
    calls(),
  );
  const fields = await evaluate(
    `[...document.querySelectorAll('.stk-vars input')].map((i) => i.name + ':' + i.type + ':' + i.value + ':' + i.placeholder).join('|')`,
  );
  check(
    'variables with defaults from the example file; names with KEY, TOKEN, SECRET, PASSWORD or PASS are password fields (a secret default is not sent to the page)',
    fields === "API_KEY:password::the example file's value|DB_PASSWORD:password::required|MODE:text:slow:",
    fields,
  );
  check(
    'a port already in use on this machine is warned about',
    await evaluate(
      `!!document.querySelector('.stk-portrow.is-busy') && /already in use/.test(document.querySelector('.stk-portrow').innerText)`,
    ),
    await panelText(),
  );
  await aPortWithoutAHostPort();
  check(
    'Build & start waits for what is required (the password)',
    await evaluate(
      `document.querySelector('.stk-go').disabled === true && /DB_PASSWORD needs a value/.test(document.querySelector('.stk-problems').innerText)`,
    ),
    await panelText(),
  );
  await shot('stacks-options');
  await h.audit('the options form');
  await clickOn('.stk-portrow .stk-warn button');
  check(
    '"Use a free one" changes the published port',
    (await until(
      `(() => { const v = Number(document.querySelector('.stk-port').value); return v > ${busyPort} && !document.querySelector('.stk-portrow.is-busy'); })()`,
      4000,
    )) || (await until(`!document.querySelector('.stk-portrow.is-busy')`, 3000)),
    await panelText(),
  );
  const newPort = await evaluate(`document.querySelector('.stk-port').value`);
  await typeInto('input[name="DB_PASSWORD"]', SECRET);
  check(
    'the secret field masks what is typed',
    await evaluate(
      `document.querySelector('input[name="DB_PASSWORD"]').type === 'password' && !document.querySelector('.stk-panel').innerText.includes(${JSON.stringify(SECRET)})`,
    ),
  );
  check(
    'the review lists folder, compose file, services, build, ports and project',
    await evaluate(
      `(() => { const t = document.querySelector('.stk-sum').innerText; return /Folder/.test(t) && /docker-compose\\.yml/.test(t) && /Build\\s*yes/.test(t) && new RegExp('${newPort}→80 web').test(t) && /Project\\s*shop/.test(t); })()`,
    ),
    await panelText(),
  );
  Object.assign(ctx, { newPort });
}

async function theBuildKeepsSecrets(ctx) {
  const { newPort } = ctx;
  await clickOn('.stk-go');
  check('the build ran', await until(`!!document.querySelector('.stk-state[data-state="ok"]')`, 10000), await panelText());
  const envFile = path.join(stacksDir, 'acme-shop', '.env');
  check(
    "the values are written to the stack's own .env with mode 0600",
    existsSync(envFile) &&
      (statSync(envFile).mode & 0o777) === 0o600 &&
      readFileSync(envFile, 'utf8').includes("DB_PASSWORD='" + SECRET + "'") &&
      readFileSync(envFile, 'utf8').includes("API_KEY='changeme'"),
    existsSync(envFile) ? (statSync(envFile).mode & 0o777).toString(8) : 'no file',
  );
  const over = path.join(stacksDir, 'acme-shop.override.yaml');
  check(
    "the port change is an override file the program writes; the repository's own files are untouched",
    existsSync(over) &&
      portsAsAsked(readFileSync(over, 'utf8'), newPort) &&
      readFileSync(path.join(stacksDir, 'acme-shop', 'docker-compose.yml'), 'utf8').includes('"' + busyPort + ':80"') &&
      calls().includes('-f ' + over),
    existsSync(over) ? readFileSync(over, 'utf8') : 'no override',
  );
  const leaks = await evaluate(`(async () => {
    const t = document.body.innerText + [...document.querySelectorAll('input')].map((i) => i.value).join(' ') + await (await fetch('/api/stacks')).text() + await (await fetch('/api/snapshot')).text();
    return t.includes(${JSON.stringify(SECRET)}); })()`);
  check('the secret is never shown again: not in the page, the output, the list or the snapshot', !leaks && !calls().includes(SECRET));
  await shot('stacks-shop-built');
}

async function cancelling() {
  writeFileSync(sleepFlag, '');
  await startOver();
  await addRepo('https://github.com/acme/multi');
  await until(`!!document.querySelector('.stk-compose')`, 3000); // already cloned: Update offered, options shown
  await until(`!!document.querySelector('.stk-go')`, 5000);
  await clickOn('.stk-go');
  check(
    'a running build can be cancelled',
    await until(`!!document.querySelector('.stk-cancel') && !document.querySelector('.stk-cancel').hidden`, 5000),
  );
  await clickOn('.stk-cancel');
  check(
    'Cancel ends it with a clear result',
    await until(
      `!!document.querySelector('.stk-state[data-state="failed"]') && /Cancelled/.test(document.querySelector('.stk-panel').innerText)`,
      15000,
    ),
    await panelText(),
  );
  unlinkSync(sleepFlag);
  // The step shown now has no field: closed and opened again, the focus is on its button.
  await clickOn('.stk-trigger');
  await key('Escape', 'Escape', 27);
  await until(`document.querySelector('.stk-panel').hidden`, 3000);
  await clickOn('.stk-trigger');
  check(
    'opened again on a step without a field, the focus is in the panel, not on the page',
    await until(
      `!document.querySelector('.stk-panel').hidden && document.querySelector('.stk-stage').contains(document.activeElement)`,
      3000,
    ),
    await evaluate(`document.activeElement.tagName + ' ' + document.activeElement.className`),
  );
}

async function theListOfStacks(ctx) {
  await startOver();
  check(
    'added stacks are listed in the panel',
    await until(`document.querySelectorAll('.stk-stack').length >= 3`, 5000),
    await panelText(),
  );
  await shot('stacks-list');
  await h.audit('the added repositories');
  const shopRow = `.stk-stack[data-name="acme-shop"]`;
  // What a stack's line says and which of Start and Stop it offers.
  const offered = () =>
    evaluate(
      `(() => { const li = document.querySelector('${shopRow}'); return [...li.querySelectorAll('.stk-act-start, .stk-act-stop')].filter((b) => b.getClientRects().length && !b.disabled).map((b) => b.textContent).join() + ' | ' + li.querySelector('.stk-stack-meta').textContent; })()`,
    );
  check(
    'a running stack offers Stop and no Start',
    (await until(`!!document.querySelector('${shopRow}')`, 3000)) && (await offered()) === 'Stop | project shop',
    await offered(),
  );
  // The ways to close the panel, and whether the list's column heading beside it still shows.
  const closers = () =>
    evaluate(
      `(() => { const shown = (n) => !!n && n.getClientRects().length > 0; const words = document.querySelector('#section-containers .ctr-col-cpu'); return { ways: [document.querySelector('.section-head[data-page="containers"] .page-back'), document.querySelector('.stk-panel [aria-label="Close"]')].filter(shown).length, words: words ? getComputedStyle(words).visibility : 'absent' }; })()`,
    );
  const one = await closers();
  check(
    'one way to close "Add from repository", the column words beside it',
    one.ways === 1 && one.words === 'visible',
    JSON.stringify(one),
  );
  Object.assign(ctx, { shopRow, offered });
}

async function aListThatDoesNotKnowOfTheBuild(ctx) {
  const { offered } = ctx;
  await evaluate(
    `(() => { const real = window.fetch; window.__realFetch = real; window.fetch = async (u, o) => { const r = await real(u, o); if (!String(u).endsWith('/api/stacks')) return r; const j = await r.json(); for (const s of j.stacks) s.ran = false; return new Response(JSON.stringify(j), { headers: { 'Content-Type': 'application/json' } }); }; return true; })()`,
  );
  const READ = `document.querySelector('#section-containers').__containers.stacks.refresh().then(() => true)`;
  await evaluate(READ);
  const unbuilt = await offered();
  check('a stack whose containers run is not called "not built yet"', unbuilt === 'Stop | project shop', unbuilt);
  await evaluate(`((window.fetch = window.__realFetch), true)`);
  await evaluate(READ);
}

// The containers stop elsewhere while Stop has the keyboard's focus.
async function stopUnderTheKeyboard(ctx) {
  const { fake, shopRow } = ctx;
  await evaluate(`(document.querySelector('${shopRow} .stk-act-stop').focus(), true)`);
  const shop = fake.containers.filter((c) => c.project === 'shop');
  const were = shop.map(({ State, Status }) => ({ State, Status }));
  for (const c of shop) Object.assign(c, { State: 'exited', Status: 'Exited (0) 1 second ago' });
  const gone = await until(`!document.querySelector('${shopRow} .stk-act-stop')`, 15000);
  const held = await evaluate(
    `(() => { const a = document.activeElement; return (a.closest('.stk-stack')?.dataset.name || 'outside') + ' ' + a.className; })()`,
  );
  check('when Stop goes under the keyboard, the focus stays in its row', gone && /^acme-shop .*stk-stack-name/.test(held), held);
  shop.forEach((c, i) => Object.assign(c, were[i]));
  await until(`!!document.querySelector('${shopRow} .stk-act-stop')`, 15000);
  await clickOn(shopRow + ' .stk-act-stop');
  check(
    'Stop runs compose stop, with the output streamed',
    (await until(`!!document.querySelector('.stk-state[data-state="ok"]')`, 8000)) &&
      /docker compose -p shop -f .*docker-compose\.yml -f .*override\.yaml stop\n/.test(calls()),
    calls(),
  );
  check(
    'the stopped containers show as stopped in the list',
    await until(
      `[...document.querySelectorAll('#section-containers .ctr-group')].some((g) => g.dataset.project === 'shop' && /0\\/1/.test(g.innerText))`,
      8000,
    ),
  );
}

async function startAndUpdate(ctx) {
  const { shopRow, offered } = ctx;
  await startOver();
  const stoppedOffer =
    (await until(`!!document.querySelector('${shopRow} .stk-act-start')?.getClientRects().length`, 5000), await offered());
  check('a stopped stack offers Start and no Stop', stoppedOffer === 'Start | project shop', stoppedOffer);
  await clickOn(shopRow + ' .stk-act-start');
  check(
    'Start runs compose start',
    (await until(`!!document.querySelector('.stk-state[data-state="ok"]')`, 8000)) && / start\n/.test(calls()),
    calls(),
  );
  await startOver();
  await clickOn(shopRow + ' .stk-act-update');
  check(
    'Update runs git pull, then rebuilds',
    (await until(`!!document.querySelector('.stk-state[data-state="ok"]')`, 8000)) &&
      /git pull --ff-only[\s\S]*docker compose -p shop[^\n]* up -d --build/.test(calls().slice(calls().lastIndexOf('git pull') - 1)),
    calls(),
  );
  await startOver();
}

// remove: the folder only after a second confirmation, volumes only when ticked
async function removingTheFolderToo(ctx) {
  const { shopRow } = ctx;
  await clickOn(shopRow + ' .stk-act-remove');
  check(
    'Remove asks first, with the volumes and the folder as separate boxes',
    await until(
      `!!document.querySelector('dialog.stk-remove[open]') && document.querySelectorAll('dialog.stk-remove input[type=checkbox]').length === 2`,
      3000,
    ),
  );
  await shot('stacks-remove');
  await clickOn('dialog.stk-remove .gh-btn-danger');
  check(
    'Remove takes the containers down but keeps the folder and the volumes by default',
    (await until(`!!document.querySelector('.stk-state[data-state="ok"]')`, 8000)) &&
      / down\n/.test(calls()) &&
      existsSync(path.join(stacksDir, 'acme-shop')),
    calls(),
  );
  await startOver();
  await clickOn(shopRow + ' .stk-act-remove');
  await until(`!!document.querySelector('dialog.stk-remove[open]')`, 3000);
  await clickOn('#stk-1-rm-fol');
  await clickOn('dialog.stk-remove .gh-btn-danger');
  check(
    'ticking the folder asks a second time',
    await until(
      `!!document.querySelector('dialog.gh-dialog[open]') && /Delete the folder too/.test(document.querySelector('dialog.gh-dialog[open]').innerText)`,
      3000,
    ),
  );
  await clickOn('dialog.gh-dialog[open] [data-dialog-cancel]');
  await sleep(400);
  check(
    'declining the second question keeps everything',
    existsSync(path.join(stacksDir, 'acme-shop')) && !!(await evaluate(`!!document.querySelector('${shopRow}')`)),
  );
}

async function removingTheVolumesToo(ctx) {
  const { shopRow } = ctx;
  await clickOn(shopRow + ' .stk-act-remove');
  await until(`!!document.querySelector('dialog.stk-remove[open]')`, 3000);
  await clickOn('#stk-1-rm-fol');
  await clickOn('#stk-1-rm-vol');
  await clickOn('dialog.stk-remove .gh-btn-danger');
  await until(`!!document.querySelector('dialog.gh-dialog[open]')`, 3000);
  await clickOn('dialog.gh-dialog[open] [data-dialog-ok]');
  check(
    'after the second confirmation the folder goes, and the volumes with it when ticked',
    (await until(`!!document.querySelector('.stk-state[data-state="ok"]')`, 8000)) &&
      !existsSync(path.join(stacksDir, 'acme-shop')) &&
      !existsSync(path.join(stacksDir, 'acme-shop.stack.json')) &&
      / down --volumes\n/.test(calls()),
    calls(),
  );
  check(
    'the removed project leaves the container list',
    await until(`![...document.querySelectorAll('#section-containers .ctr-group')].some((g) => g.dataset.project === 'shop')`, 8000),
  );
}

async function theKeyboardAndPreferences() {
  await key('Escape', 'Escape', 27);
  check(
    'Escape closes the panel and the focus returns to the button',
    await until(`document.querySelector('.stk-panel').hidden && document.activeElement === document.querySelector('.stk-trigger')`, 3000),
    await evaluate(`document.activeElement && document.activeElement.className`),
  );
  await evaluate(`document.activeElement.blur()`);
  await key('?', 'Slash', 191);
  check('"?" opens nothing: no Preferences panel and no shortcut list', !(await evaluate(`!!document.querySelector('dialog[open]')`)));
  await clickOn('#prefs-button');
  check(
    'Preferences from the gear has no Keyboard shortcuts group and no key list',
    (await until(`!!document.querySelector('dialog.prefs[open]')`, 3000)) &&
      (await evaluate(
        `!document.querySelector('dialog.prefs #prefs-shortcuts-group') && !document.querySelector('dialog.prefs .gh-kbd') && !/Keyboard shortcuts/.test(document.querySelector('dialog.prefs').innerText)`,
      )),
  );
  await shot('stacks-preferences');
  await h.audit('Preferences');
  await key('Escape', 'Escape', 27);
}

async function onAPhone() {
  await h.viewport(390, 844);
  await sleep(300);
  await clickOn('.stk-trigger');
  await sleep(400);
  check(
    'phone: the panel takes the width, nothing scrolls sideways',
    (await until(`!document.querySelector('.stk-panel').hidden`, 3000)) &&
      (await evaluate(
        `(() => { const r = document.querySelector('.stk-panel').getBoundingClientRect(); return r.left <= 1 && r.right <= innerWidth + 1 && document.documentElement.scrollWidth <= innerWidth + 1; })()`,
      )),
  );
  await sleep(400);
  await shot('stacks-phone');
  await h.audit('the panel on a phone');
  await key('Escape', 'Escape', 27);
  await h.viewport(1470, 900);
}

// Each container's group header and row, as [shown name, count, the header's
// "added" mark, the row's, the row hidden].
const ALIKE = (ids) => `(() => { const of = (id) => { const row = document.querySelector('.ctr-row[data-id="' + id + '"]'); let head = row;
  while (head && !head.classList.contains('ctr-group')) head = head.previousElementSibling; return { row, head }; };
  const [a, b] = ${JSON.stringify(ids)}.map(of); if (!a.head || !b.head) return '';
  return JSON.stringify([a.head !== b.head, ...[a, b].map(({ row, head }) => [head.dataset.project, head.querySelector('.ctr-group-count').textContent,
    !head.querySelector('.ctr-added').hidden, row.classList.contains('is-added'), row.hidden])]); })()`;

// Two projects whose names are redacted read alike; one of them is an added
// repository with a container running, the other has stopped and was not added.
async function projectsThatReadAlike(ctx) {
  const added = '550e8400-e29b-41d4-a716-44665544000a';
  const other = '550e8400-e29b-41d4-a716-44665544000b';
  writeFileSync(
    path.join(stacksDir, 'acme-alike.stack.json'),
    JSON.stringify({ name: 'acme-alike', url: 'https://github.com/acme/alike', project: added, ran: true, added: '2026-01-01T00:00:00Z' }),
  );
  ctx.fake.containers = []; // the two are then all the projects there are
  ctx.fake.add('alike-up', added);
  ctx.fake.add('alike-down', other, 'exited');
  const ids = ctx.fake.containers.slice(-2).map((c) => c.Id.slice(0, 12));
  await page('Page.reload');
  await until(`!!document.querySelector('.ctr-row[data-id="${ids[1]}"]') && !document.querySelector('.stk-trigger').hidden`, 8000);
  await clickOn('.stk-trigger');
  const want = JSON.stringify([true, ['[redacted]', '1/1 running', true, true, false], ['[redacted]', '0/1 running', false, false, false]]);
  check(
    'two redacted projects are two groups, each with its own count and "added" mark',
    await until(`${ALIKE(ids)} === ${JSON.stringify(want)}`, 8000),
    await evaluate(ALIKE(ids)),
  );
  check(
    "the added one's line in the panel follows its own containers, not the other's",
    await until(
      `(() => { const s = document.querySelector('.stk-stack[data-name="acme-alike"]'); return !!s && !!s.querySelector('.stk-act-stop') && !s.querySelector('.stk-act-start'); })()`,
      4000,
    ),
    await panelText(),
  );
  await key('Escape', 'Escape', 27);
  const fold = `(() => { let head = document.querySelector('.ctr-row[data-id="${ids[1]}"]'); while (!head.classList.contains('ctr-group')) head = head.previousElementSibling; head.querySelector('.ctr-group-toggle').click(); })()`;
  await evaluate(fold);
  check(
    'folding one of them leaves the other open',
    await until(`(() => { const s = JSON.parse(${ALIKE(ids)}); return !s[1][4] && s[2][4]; })()`, 3000),
    await evaluate(ALIKE(ids)),
  );
  await evaluate(fold);
}

async function noProblemInTheConsole(ctx) {
  const { fake, on } = ctx;
  check('no problems in the browser console', h.problems.length === 0, h.problems.slice(0, 3).join(' | '));
  await fake.stop();
  await h.stopChild(on.child);
}

async function run() {
  const ctx = {};
  await theInventedComputer(ctx);
  await theFeatureOff(ctx);
  await theFeatureOn(ctx);
  await theRoomBesideTheRows(ctx);
  await theLinkStep();
  await theFocusWhenThePageHadIt();
  await linksRefusedAndMissing();
  await nothingToRun();
  await aDockerfileOnly();
  await severalComposeFiles();
  await theComposeListbox();
  await theOptionsForm(ctx);
  await theBuildKeepsSecrets(ctx);
  await cancelling();
  await theListOfStacks(ctx);
  await aListThatDoesNotKnowOfTheBuild(ctx);
  await stopUnderTheKeyboard(ctx);
  await startAndUpdate(ctx);
  await removingTheFolderToo(ctx);
  await removingTheVolumesToo(ctx);
  await theKeyboardAndPreferences();
  await onAPhone();
  await projectsThatReadAlike(ctx);
  await noProblemInTheConsole(ctx);
}

Harness.main(async (harness) => {
  h = harness;
  try {
    await run();
  } finally {
    try {
      if (busyServer) busyServer.close();
    } catch {
      /* closing anyway */
    }
    for (const d of [sockDir, work]) {
      try {
        rmSync(d, { recursive: true, force: true });
      } catch {
        /* best effort */
      }
    }
  }
});
