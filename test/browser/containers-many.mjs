#!/usr/bin/env node
// Headless browser checks of the containers view for many containers
// against invented container runtimes only.
//
//   node test/browser/containers-many.mjs [--out DIR] [--chrome PATH]
//
// The script makes an invented computer in a temporary folder and starts
// the program with AGENT_MONITOR_CONTAINERS_ROOT pointing at it, so the
// program looks for runtimes only there (never at the real computer's
// sockets). In it, this process serves invented runtimes on unix sockets:
// two Colima profiles ("default" with a few containers, "bench" with 35:
// 14 compose projects of two services and a shared "mocks" project with
// three services and four one-shot jobs that exited 0), an OrbStack socket
// that takes connections but never answers (slow), and a Podman socket
// whose list fails. Then it drives Chrome headless at 1470x900 and
// 390x844: the runtime switch (remembered), the runtime's name as the
// title, groups with "running/total", health roll-ups, collapse
// (remembered) and the group actions with confirmation, Group / Flat, the
// health badges, "Done" and "Failed (n)", the five filter chips with
// counts, search across groups, sorting within groups, the dense rows,
// their localhost links and their CPU and memory bars, the keyboard ("/",
// arrows, Enter, Escape), live changes, the Colima profiles stopped empty
// state and filling in by itself, and that nothing is read while the
// section is not shown. Needs Node 22+ and Chrome; no packages.

import http from 'node:http';
import net from 'node:net';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { Harness, socketRoot, sleep } from './lib/harness.mjs';

const PROJECTS = [
  'atlas',
  'beacon',
  'cobalt',
  'delta',
  'ember',
  'fjord',
  'garnet',
  'harbor',
  'iris',
  'juniper',
  'kestrel',
  'lumen',
  'meadow',
  'nimbus',
];
const hex = (n) => (0xb000 + n).toString(16).padStart(4, '0').repeat(16);
const short = (n) => hex(n).slice(0, 12);

function benchContainers() {
  const now = Math.floor(Date.now() / 1000);
  const iso = (s) => new Date(s * 1000).toISOString();
  const out = [];
  let n = 0;
  const add = (c) =>
    out.push(Object.assign({ n: ++n, Id: hex(n), Ports: [], started: iso(now - 3 * 3600 - n * 60), Health: 'healthy' }, c));
  PROJECTS.forEach((p, i) => {
    add({
      name: p + '-api-1',
      Image: 'registry.invented.example/team/' + p + '-api:1.' + i,
      State: 'running',
      Status: 'Up 3 hours (healthy)',
      project: p,
      Ports: [
        { IP: '0.0.0.0', PrivatePort: 80, PublicPort: 8100 + i, Type: 'tcp' },
        { IP: '0.0.0.0', PrivatePort: 9090, PublicPort: 9100 + i, Type: 'tcp' },
      ],
    });
    add({ name: p + '-worker-1', Image: 'invented/' + p + '-worker:1.' + i, State: 'running', Status: 'Up 3 hours (healthy)', project: p });
  });
  for (const s of ['mail', 'payments', 'storage'])
    add({
      name: 'mocks-' + s + '-1',
      Image: 'invented/mock-' + s + ':2',
      State: 'running',
      Status: 'Up 3 hours (healthy)',
      project: 'mocks',
    });
  for (const s of ['seed', 'migrate', 'fixtures', 'warmup'])
    add({
      name: 'mocks-' + s + '-1',
      Image: 'invented/job-' + s + ':2',
      State: 'exited',
      Status: 'Exited (0) 2 hours ago',
      project: 'mocks',
      Health: '',
    });
  return out;
}

function defaultContainers() {
  const now = Math.floor(Date.now() / 1000);
  const iso = (s) => new Date(s * 1000).toISOString();
  return [
    {
      n: 101,
      Id: hex(101),
      name: 'sandbox-web-1',
      Image: 'invented/web:3',
      State: 'running',
      Status: 'Up 5 minutes',
      started: iso(now - 300),
      project: 'sandbox',
      Ports: [],
    },
    {
      n: 102,
      Id: hex(102),
      name: 'sandbox-cron-1',
      Image: 'invented/cron:3',
      State: 'exited',
      Status: 'Exited (1) 1 minute ago',
      project: 'sandbox',
      Ports: [],
    },
    { n: 103, Id: hex(103), name: 'scratch', Image: 'invented/scratch:1', State: 'exited', Status: 'Exited (137) 1 hour ago', Ports: [] },
  ];
}

class FakeRuntime {
  constructor(sock, containers) {
    this.sock = sock;
    this.containers = containers;
    this.requests = [];
    this.cpu = new Map();
    this.listFails = false;
    this.server = null;
  }
  count(prefix = '') {
    return this.requests.filter((r) => r.startsWith(prefix)).length;
  }
  find(id) {
    return this.containers.find((c) => c.Id === id);
  }
  byName(name) {
    return this.containers.find((c) => c.name === name);
  }
  start() {
    mkdirSync(path.dirname(this.sock), { recursive: true });
    if (existsSync(this.sock)) unlinkSync(this.sock);
    this.server = http.createServer((req, res) => this.serve(req, res));
    return /** @type {Promise<void>} */ (
      new Promise((resolve) => /** @type {import('node:http').Server} */ (this.server).listen(this.sock, resolve))
    );
  }
  stop() {
    if (!this.server) return Promise.resolve();
    const s = this.server;
    this.server = null;
    return /** @type {Promise<void>} */ (
      new Promise((resolve) => {
        s.close(() => resolve());
        s.closeAllConnections();
      })
    ).then(() => {
      if (existsSync(this.sock)) unlinkSync(this.sock);
    });
  }
  json(res, code, v) {
    res.writeHead(code, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(v));
  }
  serve(req, res) {
    const url = new URL(req.url, 'http://localhost');
    this.requests.push(req.method + ' ' + url.pathname);
    const parts = url.pathname.split('/').filter(Boolean);
    if (url.pathname === '/_ping') return res.end('OK');
    if (req.method === 'GET' && url.pathname === '/containers/json') return this.list(res);
    if (parts[0] === 'containers' && parts.length === 3) return this.one(req, res, parts);
    return this.json(res, 404, { message: 'page not found' });
  }
  list(res) {
    if (this.listFails) return this.json(res, 500, { message: 'the list is broken' });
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
        Ports: c.Ports,
        Labels: c.project ? { 'com.docker.compose.project': c.project } : {},
      })),
    );
  }
  one(req, res, parts) {
    const [, id, what] = parts;
    const c = this.find(id);
    if (!c) return this.json(res, 404, { message: 'No such container' });
    if (req.method === 'POST') return this.act(res, c, what);
    if (req.method === 'GET' && what === 'json') return this.inspect(res, c);
    if (req.method === 'GET' && what === 'stats') return this.stats(res, c);
    if (req.method === 'GET' && what === 'logs') return this.logs(req, res, c);
    return this.json(res, 404, { message: 'page not found' });
  }
  inspect(res, c) {
    const code = /^Exited \((\d+)\)/.exec(c.Status);
    return this.json(res, 200, {
      Id: c.Id,
      State: { Status: c.State, StartedAt: c.started, ExitCode: code ? Number(code[1]) : 0, OOMKilled: false },
      Config: { Tty: false },
    });
  }
  stats(res, c) {
    if (c.State !== 'running') return this.json(res, 409, { message: 'not running' });
    // Each container its own CPU use (5% per number) and memory.
    const [cpu, sys] = this.cpu.get(c.Id) || [0, 0];
    const next = [cpu + ((c.n % 17) + 1) * 1e8, sys + 4e9];
    this.cpu.set(c.Id, next);
    return this.json(res, 200, {
      cpu_stats: { cpu_usage: { total_usage: next[0] }, system_cpu_usage: next[1], online_cpus: 2 },
      precpu_stats: { cpu_usage: { total_usage: 0 } },
      memory_stats: { usage: (40 + ((c.n * 7) % 90)) * 1048576, limit: 1024 * 1048576, stats: { inactive_file: 0 } },
    });
  }
  act(res, c, verb) {
    if (verb === 'start' || verb === 'restart')
      Object.assign(c, { State: 'running', Status: 'Up Less than a second', started: new Date().toISOString() });
    else if (verb === 'stop') Object.assign(c, { State: 'exited', Status: 'Exited (0) Less than a second ago' });
    else return this.json(res, 404, { message: 'page not found' });
    return res.writeHead(204).end();
  }
  logs(req, res, c) {
    res.writeHead(200, { 'Content-Type': 'application/vnd.docker.multiplexed-stream' });
    const frame = (text) => {
      const payload = Buffer.from(new Date().toISOString() + ' ' + text + '\n');
      const hdr = Buffer.alloc(8);
      hdr[0] = 1;
      hdr.writeUInt32BE(payload.length, 4);
      res.write(Buffer.concat([hdr, payload]));
    };
    frame(c.name + ' says hello');
    frame('ready');
    if (c.State !== 'running') return res.end();
    const t = setInterval(() => frame('tick'), 700);
    req.on('close', () => clearInterval(t));
    return;
  }
}

// A socket that takes connections and never answers.
/** @returns {Promise<{ accepted: () => number, close: () => Promise<void> }>} */
function silentSocket(sock) {
  mkdirSync(path.dirname(sock), { recursive: true });
  const held = new Set();
  const server = net.createServer((c) => {
    held.add(c);
    c.on('close', () => held.delete(c));
  });
  let accepted = 0;
  server.on('connection', () => accepted++);
  return new Promise((resolve) =>
    server.listen(sock, () =>
      resolve({
        accepted: () => accepted,
        close: () =>
          /** @type {Promise<void>} */ (
            new Promise((r) => {
              for (const c of held) c.destroy();
              server.close(() => r());
            })
          ),
      }),
    ),
  );
}

const SEC = `document.getElementById('section-containers')`;
const visibleRows = `[...${SEC}.querySelectorAll('.ctr-row')].filter((r) => !r.hidden && r.getClientRects().length)`;
const visibleNames = `${visibleRows}.map((r) => r.querySelector('.ctr-name').textContent)`;
const visibleGroups = `[...${SEC}.querySelectorAll('.ctr-group')].filter((g) => !g.hidden && g.getClientRects().length).map((g) => g.dataset.project)`;
const BAR = `document.querySelector('#topbar [data-page="containers"]')`; // the section's part of the one bar
const group = (p) => `${SEC}.querySelector('.ctr-group[data-project="${p}"]')`;
const rowOf = (n) => `${SEC}.querySelector('.ctr-row[data-id="${short(n)}"]')`;

async function openTheList(ctx) {
  const { h, root, home, bench, dflt, podman, silent } = ctx;
  for (const p of ['bench', 'default']) writeFileSync(path.join(home, '.colima', p, 'colima.yaml'), 'invented: true\n');
  const all = [bench, dflt, podman];
  const requests = () => all.reduce((s, f) => s + f.requests.length, 0) + /** @type {NonNullable<typeof silent>} */ (silent).accepted();

  const bin = h.build();
  const cfg = h.writeConfig('many', {
    version: 1,
    source: { kind: 'demo' },
    bots: [
      { id: 'lead', name: 'Lead', role: 'coordinator' },
      { id: 'builder', name: 'Builder', parent: 'lead', role: 'builder' },
    ],
  });
  const { base } = await h.serve(bin, ['-config', cfg], 0, { AGENT_MONITOR_CONTAINERS_ROOT: root });
  console.log('program: ' + base + ' (invented computer at ' + root + ')');
  await h.browser();
  await h.viewport(1470, 900);
  await h.load(base);
  await sleep(1500);
  h.check('nothing is read from any runtime while the section is not shown', requests() === 0, requests() + ' requests');

  await h.page('Page.navigate', { url: base + '#/containers' });
  // The runtime menu: its button names the one shown; its items (opened like a person would) the ones offered.
  const chips = `(() => { const m = ${BAR}.querySelector('.ctr-runtimes'); const shown = m.querySelector('.ctr-runtime-btn span').textContent; return [...m.querySelectorAll('.gh-menu-item')].map((i) => i.dataset.value + ':' + (i.dataset.value === shown)).join(' '); })()`;
  const pickMenu = async (menu, value) => {
    let c = await h.center(`.${menu} .gh-btn`);
    await h.click(c[0], c[1]);
    await h.until(`!document.querySelector('.${menu} .gh-menu-pop').hidden`, 2000);
    c = await h.center(`.${menu} .gh-menu-item[data-value="${value}"]`);
    await h.click(c[0], c[1]);
    await h.until(`document.querySelector('.${menu} .gh-menu-pop').hidden`, 2000);
  };
  // A group's "..." menu: opens it, optionally picks an item.
  const groupMenu = async (p, verb) => {
    let c = await h.center(`.ctr-group[data-project="${p}"] .ctr-kebab`);
    await h.click(c[0], c[1]);
    await h.until(`!${group(p)}.querySelector('.gh-menu-pop').hidden`, 2000);
    if (!verb) return;
    c = await h.center(`.ctr-group[data-project="${p}"] .gh-menu-item[data-value="${verb}"]`);
    await h.click(c[0], c[1]);
  };
  const openRuntimeMenu = async () => {
    const b = await h.center('.ctr-runtime-btn');
    await h.click(b[0], b[1]);
    await h.until(`!${BAR}.querySelector('.ctr-runtimes .gh-menu-pop').hidden`, 2000);
  };
  await h.until(`!${BAR}.querySelector('.ctr-runtimes').hidden && ${SEC}.querySelectorAll('.ctr-row').length === 3`, 12000);
  Object.assign(ctx, { requests, base, chips, pickMenu, groupMenu, openRuntimeMenu });
}

async function everyProfileListed(ctx) {
  const { h, chips, openRuntimeMenu } = ctx;
  await openRuntimeMenu();
  h.check(
    'every Colima profile that answers is offered; the silent and the failing runtime are not',
    await h.until(`${chips} === 'Colima · default:true Colima · bench:false' && ${SEC}.querySelectorAll('.ctr-row').length === 3`, 12000),
    await h.evaluate(chips).catch(String),
  );
  await h.key('Escape', 'Escape', 27);
}

// No summary line any more; the runtime's name is the title's tooltip.
async function theShownRuntime(ctx) {
  const { h, bench } = ctx;
  const head = `${BAR}.querySelector('.section-title').title`;
  h.check(
    'the first runtime is shown, nothing merged',
    await h.until(
      `${head} === 'Colima · default' && !${BAR}.querySelector('.ctr-pagehead .gh-pagehead-sub') && ${SEC}.querySelectorAll('.ctr-row').length === 3`,
      5000,
    ),
    await h.evaluate(head),
  );
  const dState = await h.evaluate(
    `[...${SEC}.querySelectorAll('.ctr-row')].map((r) => r.querySelector('.ctr-name').textContent + ':' + r.querySelector('.ctr-word').textContent).join(', ')`,
  );
  h.check(
    'a non-zero exit says "exited 1"; a kill by a stop says "stopped"; a plain running one says nothing',
    dState === 'sandbox-web-1:, sandbox-cron-1:exited 1, scratch:stopped',
    dState,
  );
  await h.shot('many-default');
  const benchLists0 = bench.count('GET /containers/json');
  await sleep(2500);
  h.check(
    'the runtime not shown is only asked whether it answers',
    bench.count('GET /containers/json') === benchLists0 && bench.count('GET /_ping') > 0,
    benchLists0 + ' -> ' + bench.count('GET /containers/json'),
  );
  Object.assign(ctx, { head });
}

async function switchingTheRuntime(ctx) {
  const { h, chips, openRuntimeMenu } = ctx;
  await openRuntimeMenu();
  ctx.at = await h.center(`.ctr-runtimes .gh-menu-item[data-value="Colima · bench"]`);
  await h.click(ctx.at[0], ctx.at[1]);
  h.check(
    'a click on "Colima · bench" switches to its 35 containers',
    await h.until(`${SEC}.querySelectorAll('.ctr-row').length === 35 && ${chips} === 'Colima · default:false Colima · bench:true'`, 6000),
    await h.evaluate(chips),
  );
  h.check(
    'the choice is remembered in the browser',
    (await h.evaluate(`localStorage.getItem('agent-monitor.containers.runtime')`)) === JSON.stringify('Colima · bench'),
  );
  await h.page('Page.reload', {});
  await h.until(`!!${SEC} && ${SEC}.querySelectorAll('.ctr-row').length === 35 && !${BAR}.querySelector('.ctr-runtimes').hidden`, 12000);
  await openRuntimeMenu();
  h.check(
    'after a reload the remembered runtime is shown',
    await h.until(
      `!!${SEC} && ${SEC}.querySelectorAll('.ctr-row').length === 35 && ${chips} === 'Colima · default:false Colima · bench:true'`,
      12000,
    ),
    await h.evaluate(chips).catch(String),
  );
  await h.key('Escape');
}

async function theSummaryAndGroups(ctx) {
  const { h, head } = ctx;
  h.check(
    'no summary line; the runtime is the title tooltip',
    await h.until(`${head} === 'Colima · bench' && !${BAR}.querySelector('.ctr-pagehead .gh-pagehead-sub')`, 8000),
    await h.evaluate(head),
  );

  const groupsNow = await h.evaluate(`${visibleGroups}.join(',')`);
  h.check(
    'grouped by compose project by default, one header per project',
    groupsNow === [...PROJECTS, 'mocks'].sort().join(','),
    groupsNow,
  );
}

async function theGroupHeaders(ctx) {
  const { h } = ctx;
  const gi =
    await h.evaluate(`(() => { const g = ${group('mocks')}; return { name: g.querySelector('.ctr-group-name').textContent, count: g.querySelector('.ctr-group-count').textContent,
      roll: [...g.querySelectorAll('.ctr-roll')].map((x) => x.textContent).join(' | '), atlas: ${group('atlas')}.querySelector('.ctr-group-count').textContent,
      atlasRoll: [...${group('atlas')}.querySelectorAll('.ctr-roll')].map((x) => x.textContent).join(' | '),
      layout: ${SEC}.querySelector('.ctr-layout .gh-btn').textContent + ':' + ${SEC}.querySelector('.ctr-layout .gh-menu-item[aria-selected="true"]').textContent,
      chipsInGroup: [...${SEC}.querySelectorAll('.ctr-row .ctr-project')].filter((p) => p.getClientRects().length).length }; })()`);
  h.check(
    'a header shows the name, running/total and the health roll-up',
    gi.name === 'mocks' &&
      gi.count === '3/7 running' &&
      gi.roll === 'all healthy | 4 done' &&
      gi.atlas === '2/2 running' &&
      gi.atlasRoll === 'all healthy',
    JSON.stringify(gi),
  );
  h.check(
    'Group menu (Project on); no project chip inside a group',
    gi.layout === 'Group: Project:Project' && gi.chipsInGroup === 0,
    JSON.stringify(gi),
  );
}

async function healthAndDone(ctx) {
  const { h, LIGHT } = ctx;
  const badges =
    await h.evaluate(`(() => { const r = ${rowOf(1)}; const j = [...${SEC}.querySelectorAll('.ctr-row')].find((x) => x.querySelector('.ctr-name').textContent === 'mocks-seed-1');
      const ic = (x) => x.querySelector('.gh-status');
      return { icon: ic(r).getAttribute('aria-label'), iconKind: ic(r).className, word: r.querySelector('.ctr-word').textContent, color: getComputedStyle(ic(r)).color,
        extras: r.querySelectorAll('.gh-label, .ctr-badge, .ctr-health').length, jobIcon: ic(j).getAttribute('aria-label'), jobKind: ic(j).className, jobWord: j.querySelector('.ctr-word').textContent }; })()`);
  h.check(
    'health is the colour of the one icon: healthy running is a green check, no word, no badge',
    badges.icon === 'Running, healthy' &&
      /is-success/.test(badges.iconKind) &&
      badges.word === '' &&
      badges.extras === 0 &&
      badges.color === (LIGHT ? 'rgb(31, 154, 68)' : 'rgb(63, 185, 80)'),
    JSON.stringify(badges),
  );
  h.check(
    'a container that exited with code 0 is "Done" with a grey check',
    /is-done/.test(badges.jobKind) && /Done/.test(badges.jobIcon) && badges.jobWord === 'done',
    JSON.stringify(badges),
  );
}

async function denseRows(ctx) {
  const { h } = ctx;
  h.check(
    'CPU and memory as bars with numbers',
    await h.until(
      `(() => { const r = ${rowOf(1)}; const f = r.querySelector('.ctr-cpu .ctr-bar-fill');
      return /^\\d+(\\.\\d)?%$/.test(r.querySelector('.ctr-cpu .ctr-u-value').textContent) && /MiB$/.test(r.querySelector('.ctr-mem .ctr-u-value').textContent) && /scaleX\\(0\\.[0-9]*[1-9]/.test(f.style.transform); })()`,
      9000,
    ),
    await h.evaluate(`${rowOf(1)}.querySelector('.ctr-cpu').textContent`),
  );
  const dense =
    await h.evaluate(`(() => { const rs = ${visibleRows}; const hs = rs.map((r) => r.getBoundingClientRect().height); const r = ${rowOf(1)};
      const a = r.querySelector('.ctr-kebab'); const img = r.querySelector('.ctr-image');
      const kids = ['.ctr-spark', '.ctr-cpu', '.ctr-mem', '.ctr-kebab'].map((s) => r.querySelector(s).getBoundingClientRect());
      const rr = r.getBoundingClientRect();
      const inRow = ['.ctr-name', '.ctr-image', '.ctr-uptime', '.ctr-links-grid'].map((s) => r.querySelector(s).getBoundingClientRect()).every((k) => k.top >= rr.top - 1 && k.bottom <= rr.bottom + 1);
      return { max: Math.max(...hs), min: Math.min(...hs), oneLine: inRow && kids.every((k) => Math.abs((k.top + k.height / 2) - (kids[0].top + kids[0].height / 2)) < 6),
        image: img.textContent, imageTitle: img.title, ports: r.querySelector('.ctr-links-grid').textContent,
        links: [...r.querySelectorAll('.ctr-links-grid .ctr-link')].map((a) => a.textContent + ' ' + a.getAttribute('href') + ' ' + a.target + ' ' + a.rel),
        copy: [...r.querySelectorAll('.ctr-links-grid .ctr-copy-url')].map((b) => b.getAttribute('aria-label')), more: r.querySelectorAll('.ctr-links-grid .ctr-link-more').length,
        noLinks: ${rowOf(2)}.querySelectorAll('.ctr-link').length === 0 && ${rowOf(2)}.querySelector('.ctr-links-grid').classList.contains('is-empty'),
        actions: getComputedStyle(a).opacity,
        pageScroll: document.documentElement.scrollWidth > innerWidth + 1 }; })()`);
  h.check(
    'a row is one dense line of about 44 px at 1470x900 (the name over a meta line, the labels and meters on one line)',
    dense.max <= 46 && dense.min >= 34 && dense.oneLine,
    JSON.stringify(dense),
  );
  h.check(
    'short image (the full one in its tooltip) and its ports as links',
    dense.image === 'atlas-api:1.0' &&
      dense.imageTitle === 'registry.invented.example/team/atlas-api:1.0' &&
      dense.ports === 'localhost:8100localhost:9100',
    JSON.stringify(dense),
  );
  h.check(
    'published ports as localhost links that open in a new tab, each with a copy button; a row without ports has none',
    dense.links.join('|') ===
      'localhost:8100 http://localhost:8100 _blank noopener noreferrer|localhost:9100 http://localhost:9100 _blank noopener noreferrer' &&
      dense.copy.join('|') === 'Copy http://localhost:8100|Copy http://localhost:9100' &&
      dense.more === 0 &&
      dense.noLinks,
    JSON.stringify(dense),
  );
  h.check('the "..." menu is revealed on hover, hidden otherwise', dense.actions === '0' && !dense.pageScroll, JSON.stringify(dense));
}

async function actionsOnHover(ctx) {
  const { h } = ctx;
  ctx.at = await h.center(`.ctr-row[data-id="${short(3)}"] .ctr-uptime`);
  await h.move(ctx.at[0], ctx.at[1]);
  h.check(
    'hovering a row shows its actions',
    await h.until(
      `getComputedStyle(${rowOf(3)}.querySelector('.ctr-kebab')).opacity === '1' && getComputedStyle(${rowOf(1)}.querySelector('.ctr-kebab')).opacity === '0'`,
      2000,
    ),
  );
  await h.shot('many-grouped-1470');
  await h.audit('the grouped list, 1470x900');
}

async function collapsingAGroup(ctx) {
  const { h } = ctx;
  ctx.at = await h.center(`.ctr-group[data-project="atlas"] .ctr-group-toggle`);
  await h.click(ctx.at[0], ctx.at[1]);
  h.check(
    'a group collapses: its rows hide, its header stays',
    await h.until(
      `${group('atlas')}.querySelector('.ctr-group-toggle').getAttribute('aria-expanded') === 'false' && ${rowOf(1)}.hidden && ${rowOf(2)}.hidden && !${group('atlas')}.hidden`,
      2000,
    ),
  );
  await h.shot('many-collapsed-1470');
  await h.page('Page.reload', {});
  h.check(
    'a collapsed group stays collapsed after a reload',
    await h.until(
      `!!${SEC} && ${SEC}.querySelectorAll('.ctr-row').length === 35 && ${group('atlas')} && ${group('atlas')}.querySelector('.ctr-group-toggle').getAttribute('aria-expanded') === 'false' && ${rowOf(1)}.hidden && !${rowOf(3)}.hidden`,
      12000,
    ),
  );
  ctx.at = await h.center(`.ctr-group[data-project="atlas"] .ctr-group-toggle`);
  await h.click(ctx.at[0], ctx.at[1]);
  h.check(
    'expands again',
    await h.until(
      `!${rowOf(1)}.hidden && ${group('atlas')}.querySelector('.ctr-group-toggle').getAttribute('aria-expanded') === 'true'`,
      2000,
    ),
  );
}

async function filterChipsAndSearch(ctx) {
  const { h } = ctx;
  const flabels = `[...${SEC}.querySelectorAll('.ctr-filter .gh-state')].map((b) => b.textContent + ':' + b.getAttribute('aria-pressed')).join(' ')`;
  h.check(
    'filter chips All, Running, Problems, Done, Stopped with counts',
    (await h.evaluate(flabels)) === 'All35:true Running31:false Problems0:false Done4:false Stopped0:false',
    await h.evaluate(flabels),
  );
  ctx.at = await h.center(`.gh-state[data-state="done"]`);
  await h.click(ctx.at[0], ctx.at[1]);
  h.check(
    'the chips apply across groups; a group with no match is hidden',
    await h.until(
      `${visibleNames}.join(',') === 'mocks-fixtures-1,mocks-migrate-1,mocks-seed-1,mocks-warmup-1' && ${visibleGroups}.join(',') === 'mocks'`,
      2000,
    ),
    await h.evaluate(`${visibleNames}.join(',') + ' / ' + ${visibleGroups}.join(',')`),
  );
  ctx.at = await h.center(`.gh-state[data-state="all"]`);
  await h.click(ctx.at[0], ctx.at[1]);
  ctx.at = await h.center('.ctr-search-input');
  await h.click(ctx.at[0], ctx.at[1]);
  await h.page('Input.insertText', { text: 'kestrel' });
  h.check(
    'the search applies across groups',
    await h.until(`${visibleGroups}.join(',') === 'kestrel' && ${visibleNames}.length === 2`, 2000),
    await h.evaluate(`${visibleGroups}.join(',')`),
  );
  await h.key('Escape');
  await h.until(`${visibleNames}.length === 35`, 2000);
  Object.assign(ctx, { flabels });
}

async function sortingWithinGroups(ctx) {
  const { h, pickMenu } = ctx;
  await h.until(
    `[...${SEC}.querySelectorAll('.ctr-row')].filter((r) => r.dataset.state === 'running').every((r) => /%$/.test(r.querySelector('.ctr-cpu .ctr-u-value').textContent))`,
    9000,
  );
  await pickMenu('ctr-sort', 'cpu');
  const sorted = await h.evaluate(`(() => { const out = {}; let g = '';
      for (const li of ${SEC}.querySelectorAll('.ctr-list > li')) { if (li.classList.contains('ctr-group')) { g = li.dataset.project; out[g] = []; } else out[g].push(parseFloat(li.querySelector('.ctr-cpu .ctr-u-value').textContent) || -1); }
      return { ok: Object.values(out).every((a) => a.every((v, i) => i === 0 || a[i - 1] >= v)), groups: Object.keys(out).join(','), mocks: out.mocks }; })()`);
  h.check(
    'sorting by CPU applies within the groups (groups stay by name)',
    sorted.ok && sorted.groups === [...PROJECTS, 'mocks'].sort().join(','),
    JSON.stringify(sorted),
  );
  await pickMenu('ctr-sort', 'memory');
  const memSorted = await h.evaluate(`(() => { const mb = (t) => parseFloat(t); let g = '', prev = Infinity, ok = true;
      for (const li of ${SEC}.querySelectorAll('.ctr-list > li')) { if (li.classList.contains('ctr-group')) { prev = Infinity; continue; } if (li.dataset.state !== 'running') continue; const v = mb(li.querySelector('.ctr-mem .ctr-u-value').textContent); if (v > prev) ok = false; prev = v; }
      return ok; })()`);
  h.check('sorting by memory applies within the groups', memSorted);
  await pickMenu('ctr-sort', 'name');
}

async function theFlatList(ctx) {
  const { h, pickMenu } = ctx;
  await pickMenu('ctr-layout', 'flat');
  const flat =
    await h.evaluate(`(() => { const s = ${SEC}.querySelector('.ctr-scroll'); return { groups: ${SEC}.querySelectorAll('.ctr-group').length, rows: ${visibleRows}.length,
      chips: [...${SEC}.querySelectorAll('.ctr-row .ctr-project')].filter((p) => p.getClientRects().length).length, h: s.scrollHeight, c: s.clientHeight }; })()`);
  h.check(
    'Flat: one list, every row with its project chip',
    flat.groups === 0 && flat.rows === 35 && flat.chips === 35,
    JSON.stringify(flat),
  );
  h.check(
    'flat, the 35 containers fit in two screens at 1470x900',
    flat.h <= 2 * flat.c,
    flat.h + ' px of list in ' + flat.c + ' px of screen',
  );
  await h.shot('many-flat-1470');
  await pickMenu('ctr-layout', 'group');
  const grouped = await h.evaluate(
    `(() => { const s = ${SEC}.querySelector('.ctr-scroll'); return { h: s.scrollHeight, c: s.clientHeight }; })()`,
  );
  console.log(
    'note  grouped, the list is ' +
      grouped.h +
      ' px for ' +
      grouped.c +
      ' px of screen (' +
      (grouped.h / grouped.c).toFixed(2) +
      ' screens)',
  );
  h.check(
    'Group again (remembered)',
    (await h.until(`${SEC}.querySelectorAll('.ctr-group').length === 15`, 2000)) &&
      (await h.evaluate(`localStorage.getItem('agent-monitor.containers.layout')`)) === '"group"',
  );
}

async function theKeyboardAndTheLog(ctx) {
  const { h, bench, dflt } = ctx;
  await h.evaluate(`document.activeElement && document.activeElement.blur()`);
  await h.key('/');
  h.check('"/" focuses the filter', await h.until(`document.activeElement === ${SEC}.querySelector('.ctr-search-input')`, 1000));
  await h.key('ArrowDown');
  const f1 = await h.evaluate(`document.activeElement.className + ':' + document.activeElement.textContent`);
  await h.key('ArrowDown');
  await h.key('ArrowDown');
  const f3 = await h.evaluate(
    `(() => { const a = document.activeElement; const t = a.classList.contains('ctr-name') ? a.closest('li') : a; return a.className + ':' + a.textContent + ':' + getComputedStyle(t).outlineStyle; })()`,
  );
  h.check(
    'arrows move between group headers and rows, with a visible focus ring',
    f1 === 'ctr-group-toggle:atlas' && f3.startsWith('ctr-name:atlas-worker-1:') && !f3.endsWith(':none'),
    f1 + ' / ' + f3,
  );
  await h.key('ArrowUp');
  h.check('ArrowUp goes back', (await h.evaluate(`document.activeElement.textContent`)) === 'atlas-api-1');
  await h.key('Enter');
  h.check(
    'Enter opens the logs',
    (await h.until(`location.hash === '#/containers/${short(1)}' && ${SEC}.querySelectorAll('.ctr-line').length >= 2`, 5000)) &&
      bench.count('GET /containers/' + hex(1) + '/logs') >= 1 &&
      dflt.count('GET /containers/' + hex(1) + '/logs') === 0,
  );
  await h.shot('many-log-1470');
  await h.audit('the log viewer, 1470x900');
  await h.key('Escape');
  h.check(
    'Esc closes them, focus back on the row',
    await h.until(`location.hash === '#/containers' && document.activeElement === ${rowOf(1)}.querySelector('.ctr-name')`, 3000),
  );
}

async function rowsBesideAnOpenLog(ctx) {
  const { h } = ctx;
  const partsShown = `(() => { const r = ${rowOf(1)}; const side = ${SEC}.querySelector('.ctr-side').getBoundingClientRect();
      // Nothing that matters is hidden at any width: status sign, name, image, uptime, ports (as links), CPU, memory. Below
      // 940 px of list (a log beside it, a small window) a row has two lines: the sparkline and the links column give way to
      // the plain numbers and to the links of the second line (the stylesheet's container query), so those two are asked
      // for in the form that layout draws.
      const shown = (s) => r.querySelector(s).getClientRects().length > 0;
      const full = shown('.ctr-links-grid');
      const parts = ['.gh-status', '.ctr-name', '.ctr-image', '.ctr-cpu', '.ctr-mem', '.ctr-uptime', ...(full ? ['.ctr-spark'] : [])].map((s) => [s, shown(s)]);
      // The links of line 2 are items of that line: one is on it, whole.
      if (!full) {
        const line = r.querySelector('.ctr-meta').getBoundingClientRect();
        parts.push(['.ctr-links-inline', [...r.querySelectorAll('.ctr-links-inline .ctr-link-item')].some((n) => { const b = n.getBoundingClientRect(); return b.width > 0 && b.top < line.bottom - 1 && b.right <= line.right + 0.5; })]);
      }
      return { missing: parts.filter((p) => !p[1]).map((p) => p[0]), fit: r.getBoundingClientRect().right <= side.right + 1, page: document.documentElement.scrollWidth <= innerWidth + 1 }; })()`;
  await h.evaluate(`location.hash = '#/containers/${short(1)}'`);
  await h.until(`!${SEC}.querySelector('.ctr-log').hidden`, 3000);
  await sleep(300);
  const withLog = await h.evaluate(partsShown);
  h.check(
    'with a log open at 1470x900 a row still shows uptime, links and image',
    withLog.missing.length === 0 && withLog.fit && withLog.page,
    JSON.stringify(withLog),
  );
  await h.shot('many-log-open-rows-1470');
  await h.evaluate(`location.hash = '#/containers'`);
  await h.until(`${SEC}.querySelector('.ctr-log').hidden`, 3000);
  await h.viewport(800, 900);
  await sleep(500);
  const at800 = await h.evaluate(partsShown);
  h.check('at 800x900 a row shows every part', at800.missing.length === 0 && at800.fit && at800.page, JSON.stringify(at800));
  await h.shot('many-800');
  await h.viewport(1470, 900);
  await sleep(500);
}

async function stopAllOfAGroup(ctx) {
  const { h, bench, groupMenu } = ctx;
  await groupMenu('ember');
  const gbtn = await h.evaluate(
    `[...${group('ember')}.querySelectorAll('.gh-menu-item')].map((b) => (b.getAttribute('aria-disabled') === 'true' ? '-' : '+') + b.textContent).join(' | ')`,
  );
  h.check(
    'a group offers Stop all and Restart all for running containers (no Start all)',
    gbtn === '+Stop all2 containers | +Restart all2 containers',
    gbtn,
  );
  await h.key('Escape');
  const posts0 = bench.count('POST');
  await groupMenu('ember', 'stop');
  const dlg = await h.until(
    `!!document.querySelector('dialog.gh-dialog[open]') && document.querySelector('.gh-dialog-title').textContent === 'Stop 2 containers of ember?' && document.activeElement.textContent === 'Cancel'`,
    2000,
  );
  h.check(
    'Stop all asks first, naming how many containers',
    dlg,
    await h.evaluate(`document.querySelector('.gh-dialog-title') && document.querySelector('.gh-dialog-title').textContent`),
  );
  await h.shot('many-group-confirm');
  await h.audit("a group action's confirmation");
  await h.key('Escape');
  await sleep(300);
  h.check('Escape: nothing happens', bench.count('POST') === posts0);
  await groupMenu('ember', 'stop');
  await h.until(`!!document.querySelector('dialog.gh-dialog')`, 2000);
  ctx.at = await h.center('.gh-dialog [data-dialog-ok]');
  await h.click(ctx.at[0], ctx.at[1]);
  h.check(
    'confirmed: both containers stop, through the token-checked endpoint',
    (await h.until(`${group('ember')}.querySelector('.ctr-group-count').textContent === '0/2 running'`, 6000)) &&
      bench.count('POST /containers/' + hex(9) + '/stop') === 1 &&
      bench.count('POST /containers/' + hex(10) + '/stop') === 1 &&
      bench.count('POST') === posts0 + 2,
    await h.evaluate(`${group('ember')}.querySelector('.ctr-group-count').textContent`),
  );
  const stoppedHere = await h.evaluate(
    `${rowOf(9)}.querySelector('.ctr-word').textContent + ' / ' + [...${group('ember')}.querySelectorAll('.ctr-roll')].map((x) => x.textContent).join(' | ')`,
  );
  h.check('stopped from here they are "Stopped", not "Done"', stoppedHere === 'stopped / 2 stopped', stoppedHere);
}

async function startAllOfAGroup(ctx) {
  const { h, groupMenu } = ctx;
  await groupMenu('ember', 'start');
  h.check(
    'Start all asks too',
    await h.until(
      `!!document.querySelector('dialog.gh-dialog') && document.querySelector('.gh-dialog-title').textContent === 'Start 2 containers of ember?'`,
      2000,
    ),
  );
  ctx.at = await h.center('.gh-dialog [data-dialog-ok]');
  await h.click(ctx.at[0], ctx.at[1]);
  h.check('both start again', await h.until(`${group('ember')}.querySelector('.ctr-group-count').textContent === '2/2 running'`, 6000));
}

async function actingWithoutTheToken(ctx) {
  const { h, bench } = ctx;
  const tokenless = await h.evaluate(
    `fetch('/api/containers/${short(9)}/stop?runtime=' + encodeURIComponent('Colima · bench'), { method: 'POST' }).then((r) => r.status)`,
  );
  h.check(
    'without the per-run token an action is refused and never reaches the runtime',
    tokenless === 403 && bench.count('POST /containers/' + hex(9) + '/stop') === 1,
    String(tokenless),
  );
}

async function liveChanges(ctx) {
  const { h, LIGHT, bench, head, flabels } = ctx;
  const api = bench.byName('beacon-api-1');
  const job = bench.byName('mocks-migrate-1');
  const worker = bench.byName('cobalt-worker-1');
  api.Status = 'Up 3 hours (unhealthy)';
  job.Status = 'Exited (2) Less than a second ago';
  Object.assign(worker, { State: 'exited', Status: 'Exited (143) Less than a second ago' });
  const changedAt = Date.now();
  const live = await h.until(
    `(() => { const r = ${rowOf(api.n)}; const j = ${rowOf(job.n)}; const w = ${rowOf(worker.n)};
      return r.querySelector('.ctr-word').textContent === 'unhealthy' && /is-failure/.test(r.querySelector('.gh-status').className) &&
        j.querySelector('.ctr-word').textContent === 'exited 2' && w.querySelector('.ctr-word').textContent === 'stopped'; })()`,
    6000,
    50,
  );
  const took = Date.now() - changedAt;
  h.check('changes of state and health show live (within a second or two)', live && took < 3500, took + ' ms');
  const prob =
    await h.evaluate(`(() => ({ chips: ${flabels}, roll: [...${group('beacon')}.querySelectorAll('.ctr-roll')].map((x) => x.textContent).join(' | '),
      mocks: [...${group('mocks')}.querySelectorAll('.ctr-roll')].map((x) => x.textContent).join(' | '), head: ${head},
      color: getComputedStyle(${rowOf(job.n)}.querySelector('.gh-status')).color }))()`);
  h.check(
    'Problems counts unhealthy and failed; roll-ups say so',
    prob.chips === 'All35:true Running30:false Problems2:false Done3:false Stopped1:false' &&
      prob.roll === '1 unhealthy' &&
      prob.mocks === 'all healthy | 1 failed | 3 done' &&
      prob.head === 'Colima · bench' &&
      prob.color === (LIGHT ? 'rgb(207, 34, 46)' : 'rgb(248, 81, 73)'),
    JSON.stringify(prob),
  );
  ctx.at = await h.center(`.gh-state[data-state="problems"]`);
  await h.click(ctx.at[0], ctx.at[1]);
  h.check(
    'the Problems chip shows unhealthy, failed and restarting ones',
    await h.until(`${visibleNames}.sort().join(',') === 'beacon-api-1,mocks-migrate-1'`, 2000),
    await h.evaluate(`${visibleNames}.join(',')`),
  );
  await h.shot('many-problems-1470');
  await h.audit('the Problems filter, 1470x900');
  ctx.at = await h.center(`.gh-state[data-state="all"]`);
  await h.click(ctx.at[0], ctx.at[1]);
}

async function thePhoneGrouped(ctx) {
  const { h } = ctx;
  await h.viewport(390, 844);
  await sleep(600);
  const phone = async () =>
    h.evaluate(`(() => { const rs = ${visibleRows}; const s = ${SEC}.querySelector('.ctr-scroll');
      return { n: rs.length, twoLines: rs.every((r) => { const a = r.querySelector('.ctr-name').getBoundingClientRect(); const b = r.querySelector('.ctr-meta').getBoundingClientRect(); return b.top >= a.bottom - 2; }),
        fit: [...${SEC}.querySelectorAll('.ctr-row, .ctr-group')].filter((r) => r.getClientRects().length).every((r) => { const b = r.getBoundingClientRect(); return b.left >= 0 && b.right <= innerWidth + 1; }),
        inner: s.scrollWidth <= s.clientWidth + 1, page: document.documentElement.scrollWidth <= innerWidth + 1, actions: getComputedStyle(rs[0].querySelector('.ctr-kebab')).opacity,
        h: Math.max(...rs.map((r) => r.getBoundingClientRect().height)) }; })()`);
  const pg = await phone();
  h.check(
    'phone, grouped: a row is two lines and everything fits',
    pg.n === 35 && pg.twoLines && pg.fit && pg.inner && pg.page && pg.h <= 80,
    JSON.stringify(pg),
  );
  h.check('phone: the actions are always shown (no hover on a touch screen)', pg.actions === '1', JSON.stringify(pg));
  await h.shot('many-grouped-390');
  await h.audit('the grouped list, 390x844');
  Object.assign(ctx, { phone });
}

async function thePhoneFlat(ctx) {
  const { h, pickMenu, phone } = ctx;
  ctx.at = await h.center(`.ctr-group[data-project="atlas"] .ctr-group-toggle`);
  await h.click(ctx.at[0], ctx.at[1]);
  h.check('phone: a group collapses', await h.until(`${rowOf(1)}.hidden && !${group('atlas')}.hidden`, 2000));
  await h.shot('many-collapsed-390');
  ctx.at = await h.center(`.ctr-group[data-project="atlas"] .ctr-group-toggle`);
  await h.click(ctx.at[0], ctx.at[1]);
  await pickMenu('ctr-layout', 'flat');
  await sleep(300);
  const pf = await phone();
  h.check('phone, flat: two-line rows that fit', pf.n === 35 && pf.twoLines && pf.fit && pf.inner && pf.page, JSON.stringify(pf));
  await h.shot('many-flat-390');
  await h.audit('the flat list, 390x844');
}

async function theRuntimeSwitchOnAPhone(ctx) {
  const { h, chips, openRuntimeMenu } = ctx;
  await openRuntimeMenu();
  ctx.at = await h.center(`.ctr-runtimes .gh-menu-item[data-value="Colima · default"]`);
  await h.click(ctx.at[0], ctx.at[1]);
  h.check(
    'phone: the runtime switch works',
    await h.until(`${SEC}.querySelectorAll('.ctr-row').length === 3 && ${chips} === 'Colima · default:true Colima · bench:false'`, 6000),
  );
  const phoneScroll = await h.evaluate(`document.documentElement.scrollWidth <= innerWidth + 1`);
  h.check('phone: the switch fits', phoneScroll);
  await h.shot('many-runtimes-390');
  await h.viewport(1470, 900);
  await sleep(500);
}

async function aRuntimeThatGoesAway(ctx) {
  const { h, bench, dflt, head } = ctx;
  await dflt.stop();
  h.check(
    'when the shown runtime stops, the page shows the one that answers and the switch goes',
    await h.until(
      `${SEC}.querySelectorAll('.ctr-row').length === 35 && ${BAR}.querySelector('.ctr-runtimes').hidden && ${head} === 'Colima · bench'`,
      8000,
    ),
    await h.evaluate(head),
  );
  await bench.stop();
  const empty = `(() => { const e = ${SEC}.querySelector('.empty'); return e && !e.closest('[hidden]') ? [...e.querySelectorAll('h2, p')].map((x) => x.textContent).join(' | ') : ''; })()`;
  h.check(
    'Colima profiles stopped: the empty state says the state, no command',
    await h.until(`${empty} === "No container runtime is running"`, 8000),
    await h.evaluate(empty),
  );
  h.check(
    'the empty state has no instruction text',
    await h.evaluate(`!${SEC}.querySelector('.empty-text') && !/colima start/.test(${SEC}.querySelector('.empty').textContent)`),
  );
  await h.shot('many-profiles-stopped-1470');
  await h.audit("the stopped profiles' empty state");
  await h.viewport(390, 844);
  await sleep(400);
  h.check('phone: the profiles-stopped state fits', await h.evaluate(`document.documentElement.scrollWidth <= innerWidth + 1`));
  await h.shot('many-profiles-stopped-390');
  await h.viewport(1470, 900);
  await bench.start();
  h.check(
    'it fills in by itself when a profile starts',
    await h.until(`${SEC}.querySelectorAll('.ctr-row').length === 35 && !${SEC}.querySelector('.ctr-split').hidden`, 8000),
  );
}

async function reducedMotion(ctx) {
  const { h } = ctx;
  await h.page('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await sleep(300);
  const moving = await h.evaluate(
    `document.getAnimations().filter((a) => a.playState === 'running' && a.effect && a.effect.target && a.effect.target.closest && a.effect.target.closest('#section-containers')).length`,
  );
  h.check('reduced motion: nothing moves in the section', moving === 0, moving + ' running');
  await h.page('Emulation.setEmulatedMedia', { features: [] });
}

async function leavingTheSection(ctx) {
  const { h, requests, base } = ctx;
  await h.page('Page.navigate', { url: base + '#/' });
  await sleep(1500);
  const before = requests();
  await sleep(3000);
  h.check('leaving the section stops all reading', requests() === before, requests() - before + ' more requests');
}

function noConsoleError(ctx) {
  const { h } = ctx;
  h.check(
    'no console errors, exceptions or CSP violations',
    h.problems.filter((p) => !/\/api\/containers\/[0-9a-f]{12}\/stop.*403|403.*\/api\/containers/.test(p)).length === 0,
    h.problems.slice(0, 5).join(' | '),
  );
}

Harness.main(async (h) => {
  // With --theme light the same checks run on the light page; the colours
  // they compare are that theme's (web/app/tokens.css).
  const LIGHT = h.opts.theme === 'light';
  // A short folder: unix socket paths are limited to about 104 bytes.
  const root = mkdtempSync(path.join(socketRoot(), 'amm-'));
  const home = path.join(root, 'home');
  const benchSock = path.join(home, '.colima', 'bench', 'docker.sock');
  const defaultSock = path.join(home, '.colima', 'default', 'docker.sock');
  const bench = new FakeRuntime(benchSock, benchContainers());
  const dflt = new FakeRuntime(defaultSock, defaultContainers());
  const podman = new FakeRuntime(path.join(root, 'tmp', 'podman', 'lab-api.sock'), defaultContainers());
  podman.listFails = true;
  let silent = /** @type {Awaited<ReturnType<typeof silentSocket>> | null} */ (null);
  try {
    await bench.start();
    await dflt.start();
    await podman.start();
    silent = await silentSocket(path.join(home, '.orbstack', 'run', 'docker.sock'));
    const ctx = { h, LIGHT, root, home, bench, dflt, podman, silent };
    await openTheList(ctx);
    await everyProfileListed(ctx);
    await theShownRuntime(ctx);
    await switchingTheRuntime(ctx);
    await theSummaryAndGroups(ctx);
    await theGroupHeaders(ctx);
    await healthAndDone(ctx);
    await denseRows(ctx);
    await actionsOnHover(ctx);
    await collapsingAGroup(ctx);
    await filterChipsAndSearch(ctx);
    await sortingWithinGroups(ctx);
    await theFlatList(ctx);
    await theKeyboardAndTheLog(ctx);
    await rowsBesideAnOpenLog(ctx);
    await stopAllOfAGroup(ctx);
    await startAllOfAGroup(ctx);
    await actingWithoutTheToken(ctx);
    await liveChanges(ctx);
    await thePhoneGrouped(ctx);
    await thePhoneFlat(ctx);
    await theRuntimeSwitchOnAPhone(ctx);
    await aRuntimeThatGoesAway(ctx);
    await reducedMotion(ctx);
    await leavingTheSection(ctx);
    noConsoleError(ctx);
  } finally {
    for (const f of [bench, dflt, podman]) await f.stop().catch(() => {});
    if (silent) await silent.close();
    rmSync(root, { recursive: true, force: true });
  }
});
