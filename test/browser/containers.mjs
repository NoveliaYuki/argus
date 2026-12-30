#!/usr/bin/env node
// Headless browser checks of the Containers section, against an invented
// container runtime.
//
//   node test/browser/containers.mjs [--out DIR] [--chrome PATH]
//
// Starts a fake runtime in this process (an HTTP server on a temporary
// unix socket that answers like the Docker Engine API, with invented
// containers), builds the program into a temporary folder and starts it on
// a free 127.0.0.1 port with a configuration whose only container socket
// is the fake one (every configuration location points at the temporary
// folder, so no real runtime is ever asked). Then it drives Chrome
// headless over the DevTools protocol and checks the section with real
// mouse and keyboard input: the list and its badges, CPU and memory,
// search and the three-way filter, the split view, only the fitting
// actions, one action at a time, Start / Stop / Restart with confirmation
// and token, the live log viewer with redaction and its tools (filter with
// highlight, pause, copy, clear, jump to latest, 2000 lines, Escape),
// the empty states with the sad mascot,
// filling in by itself, the switched-off section, phone width, reduced
// motion, no console errors, and that nothing is read while nobody looks.
// Everything it started is stopped by process id and the temporary folder
// is removed. Needs Node 22 or newer and Chrome or Chromium; no packages.

import { mkdtempSync, mkdirSync, rmSync, readdirSync, readFileSync, statSync, chmodSync } from 'node:fs';
import path from 'node:path';
import { Harness, socketRoot, sleep, VISIBLE_EXPR, VISIBLE_CHECK, PAGE_STATE_EXPR } from './lib/harness.mjs';
import { FakeRuntime } from './lib/fake-runtime.mjs';
import { fingers } from './lib/touch.mjs';
import { checkListEnd } from './lib/list-end-check.mjs';
import { TIGHT_LINE, checkTightLines } from './lib/tight-line-check.mjs';

// A short folder for the runtime's socket: unix socket paths are limited to
// about 104 bytes (the harness's own temporary folder may be longer).
const sockDir = mkdtempSync(path.join(socketRoot(), 'amcc-'));

// The harness of this run (set by Harness.main at the end of the file) and
// its helpers under the short names this file's checks use.
let h;
const check = (name, ok, detail) => h.check(name, ok, detail);
const page = (method, params) => h.page(method, params);
const evaluate = (expr) => h.evaluate(expr);
const until = (expr, ms = 10000, step = 120) => h.until(expr, ms, step);
// A wait the next steps depend on: what never came is a failed check.
async function need(what, expr, ms = 10000) {
  const ok = await until(expr, ms);
  if (!ok) check('waited for ' + what, false, 'not seen in ' + ms / 1000 + ' s');
  return ok;
}
const mouse = (type, x, y, extra) => h.mouse(type, x, y, extra);
const viewport = (width, height) => h.viewport(width, height);
const shot = (name) => h.shot(name);

// The contrast audit (lib/harness.mjs) of what is on screen.
async function audit(state) {
  await h.audit(state);
}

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
  const text = k === 'Enter' ? '\r' : k === ' ' ? ' ' : undefined;
  await page('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', key: k, code, windowsVirtualKeyCode: keyCode, text });
  await page('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: keyCode });
}

// The layout of the rows and the toolbar at the present width: what a person
// sees. Returns the problems found (an empty list is good) and the mode.
const LAYOUT_EXPR = `(() => {
  const side = document.querySelector('.ctr-side').getBoundingClientRect();
  const full = side.width >= 940;
  const rows = [...document.querySelectorAll('#section-containers .ctr-row')].filter((r) => !r.hidden && r.getBoundingClientRect().height > 0);
  const vis = (e) => { if (!e) return null; const b = e.getBoundingClientRect(); const cs = getComputedStyle(e); return b.width > 0 && b.height > 0 && cs.display !== 'none' && cs.visibility !== 'hidden' ? b : null; };
  const bad = [];
  const cols = {};
  const sel = { name: '.ctr-name', cpu: '.ctr-cpu', mem: '.ctr-mem', kebab: '.ctr-kebab', icon: '.gh-status', meta: '.ctr-meta', links: '.ctr-links-grid', spark: '.ctr-spark', word: '.ctr-word' };
  for (const r of rows) {
    const rb = r.getBoundingClientRect();
    const name = r.querySelector('.ctr-name').textContent;
    const b = {};
    for (const k in sel) b[k] = vis(r.querySelector(sel[k]));
    const live = r.dataset.state === 'running' || r.dataset.state === 'unhealthy' || r.dataset.state === 'starting';
    // Visible columns, left edges (and right edges of the numbers) collected per column.
    for (const k in sel) if (b[k] && (live || (k !== 'cpu' && k !== 'mem' && k !== 'spark')) ) (cols[k] = cols[k] || []).push({ l: b[k].left, r: b[k].right });
    // Nothing leaves the row; nothing overlaps.
    const els = Object.entries(b).filter(([k, v]) => v && k !== 'meta' || k === 'meta' && v);
    for (const [k, v] of els) if (v.left < rb.left - 1 || v.right > rb.right + 1 || v.top < rb.top - 1 || v.bottom > rb.bottom + 1) bad.push(name + ': ' + k + ' leaves the row');
    for (let i = 0; i < els.length; i++) for (let j = i + 1; j < els.length; j++) {
      const [k1, a] = els[i], [k2, c] = els[j];
      if (a.left < c.right - 1 && c.left < a.right - 1 && a.top < c.bottom - 1 && c.top < a.bottom - 1) bad.push(name + ': ' + k1 + ' overlaps ' + k2);
    }
    // The links, restarts and age are whole: nothing cut off at the cell's or the line's edge.
    // In the narrow row the links of line 2 have no box of their own: each is an
    // item of that line, and one that does not fit goes to a further, unseen one.
    for (const lk of r.querySelectorAll('.ctr-links')) {
      const inline = lk.classList.contains('ctr-links-inline');
      const lb = inline ? null : vis(lk);
      if (!inline && !lb) continue;
      const clip = inline ? r.querySelector('.ctr-meta').getBoundingClientRect() : lb;
      const seen = (e) => { const x = vis(e); return x && (!inline || x.top < clip.bottom - 1); };
      const last = [...lk.querySelectorAll('.ctr-link-item, .ctr-link-more, .ctr-restarts, .ctr-age')].filter(seen).pop();
      if (!inline && lk.scrollWidth > lk.clientWidth + 1) bad.push(name + ': the links column is cut off');
      if (last && last.getBoundingClientRect().right > clip.right + 1 && !(last.classList.contains('ctr-age'))) bad.push(name + ': links or restarts are cut off at the edge');
      const items = [...lk.querySelectorAll('.ctr-link-item')]
        .filter(seen).map((e) => e.getBoundingClientRect());
      for (let i = 1; i < items.length; i++) if (items[i].left < items[i - 1].right - 1) bad.push(name + ': two links overlap');
    }
    // No more than two lines: name above meta (the numbers sit on the name line in the narrow row).
    if (b.name && b.meta && !(b.meta.top >= b.name.bottom - 2 || b.meta.left >= b.name.right - 1)) bad.push(name + ': the meta line is not under the name');
    if (rb.height > 72) bad.push(name + ': row is ' + Math.round(rb.height) + 'px tall (more than two lines)');
    if (!full) {
      // a list of 600 px or more keeps the state word before the numbers; a narrower one has no room for it
      const said = r.querySelector('.ctr-word').textContent;
      if (b.spark || b.links || (b.word && side.width < 600)) bad.push(name + ': sparkline, state word or links column shown in the narrow row');
      if (side.width >= 600 && said && !b.word) bad.push(name + ': the state word is missing');
      if (live && b.cpu && b.name && Math.abs((b.cpu.top + b.cpu.bottom) / 2 - (b.name.top + b.name.bottom) / 2) > 6) bad.push(name + ': CPU is not on the name line');
      if (r.querySelector('.ctr-bar') && vis(r.querySelector('.ctr-bar'))) bad.push(name + ': a meter is shown in the narrow row');
    } else if (live && !b.spark) bad.push(name + ': no sparkline in the full row');
  }
  for (const k in cols) {
    const ls = cols[k].map((c) => c.l), rs = cols[k].map((c) => c.r);
    const spread = (a) => Math.max(...a) - Math.min(...a);
    if (k === 'cpu' || k === 'mem') { if (spread(rs) > 1) bad.push('column ' + k + ' right edges differ by ' + spread(rs)); }
    else if (spread(ls) > 1 && k !== 'meta') bad.push('column ' + k + ' left edges differ by ' + spread(ls));
  }
  // The toolbar: every chip whole (on further lines where one is too short), the Sort button at the end of the first.
  const chips = [...document.querySelectorAll('.ctr-filter .gh-state')].map((e) => e.getBoundingClientRect());
  const fe = document.querySelector('.ctr-filter'), f = fe.getBoundingClientRect();
  if (fe.scrollWidth > fe.clientWidth + 1 || chips.some((c) => c.left < f.left - 1 || c.right > f.right + 1 || c.top < f.top - 1 || c.bottom > f.bottom + 1)) bad.push('a filter chip is out of sight');
  const sortB = document.querySelector('.ctr-sort .gh-btn').getBoundingClientRect(), bar = document.querySelector('.ctr-toolbar').getBoundingClientRect();
  if (sortB.right > bar.right + 1 || sortB.left < bar.left) bad.push('the Sort button leaves the toolbar');
  if (!full && f.width > 0 && sortB.width > 44) bad.push('the Sort button is not icon-only (' + Math.round(sortB.width) + 'px)');
  if (chips.length && Math.abs(sortB.top + sortB.height / 2 - (chips[0].top + chips[0].height / 2)) > 8) bad.push('the Sort button is not on the chips line');
  if (bar.height > 180) bad.push('the toolbar is ' + Math.round(bar.height) + 'px tall');
  if (document.documentElement.scrollWidth > innerWidth + 1) bad.push('the page scrolls sideways');
  return { full, side: Math.round(side.width), rows: rows.length, bad };
})()`;
const row = (name) => `document.querySelector('.ctr-row[data-id="${name}"]')`;
// The actions of a row: its "..." button opens a plain menu; the words of its items, "+" when usable.
async function menuItems(id) {
  await clickOn(`.ctr-row[data-id="${id}"] .ctr-kebab`);
  const ok = await until(`!!document.querySelector('.ctr-row[data-id="${id}"] .gh-menu-pop:not([hidden])')`, 2000);
  const items = ok
    ? await evaluate(
        `[...document.querySelectorAll('.ctr-row[data-id="${id}"] .gh-menu-item')].map((b) => b.textContent + (b.getAttribute('aria-disabled') === 'true' ? '-' : '+'))`,
      )
    : [];
  await key('Escape', 'Escape', 27);
  await need('the menu to close', `!document.querySelector('.gh-menu-pop:not([hidden])')`, 1000);
  return items;
}
async function pickAction(id, verb) {
  await clickOn(`.ctr-row[data-id="${id}"] .ctr-kebab`);
  await need(
    'the menu item of the row',
    `!!document.querySelector('.ctr-row[data-id="${id}"] .gh-menu-pop:not([hidden]) .gh-menu-item[data-value="${verb}"]')`,
    2000,
  );
  await clickOn(`.ctr-row[data-id="${id}"] .gh-menu-item[data-value="${verb}"]`);
}
const ID = { web: 'a1'.repeat(6), db: 'b2'.repeat(6), queue: 'c3'.repeat(6), cache: 'd4'.repeat(6), worker: 'e5'.repeat(6) };

// The program with a configuration file (and more arguments); proc is the
// child process.
async function startProgram(bin, cfgPath, extra = [], port = 0) {
  const { child, base } = await h.serve(bin, ['-config', cfgPath, ...extra], port, {
    DOCKER_HOST: '',
    AGENT_MONITOR_CONTAINERS_HISTORY_STEP: '1s', // the sparkline takes a point at each reading
  });
  return { proc: child, base };
}

async function startTheInventedRuntime(ctx) {
  const sock = path.join(sockDir, 'colima.sock'); // named so the runtime shows as Colima
  const fake = new FakeRuntime(sock);
  await fake.start();

  const bin = h.build();
  const bots = [
    { id: 'lead', name: 'Lead', role: 'coordinator' },
    { id: 'builder', name: 'Builder', parent: 'lead', role: 'builder' },
    { id: 'checker', name: 'Checker', parent: 'lead', role: 'reviewer' },
  ];
  const cfgPath = h.writeConfig('config', { version: 1, source: { kind: 'demo' }, containers: { socket: sock }, bots });
  const offPath = h.writeConfig('off', { version: 1, source: { kind: 'demo' }, containers: { enabled: false }, bots });

  const first = await startProgram(bin, cfgPath),
    base = first.base;
  ctx.server = first.proc;
  console.log('program: ' + base + ' (invented runtime at ' + sock + ')');

  // No movable clock and no Bot monitor ready mark here; the deliberate
  // token-less request below answers 403.
  await h.browser({
    ready: false,
    ignoreLog: (t) => /\/api\/containers\/[0-9a-f]{12}\/start/.test(t) && /403/.test(t),
  });
  const problems = h.problems;

  await viewport(1470, 900);
  Object.assign(ctx, { sock, fake, bin, cfgPath, offPath, base, problems });
}

async function anotherPageReadsNothing(ctx) {
  const { fake, base } = ctx;
  await page('Page.navigate', { url: base + '#/agents' });
  check('page loads on the Agents page', await until(`document.body.dataset.section === 'agents'`, 15000));
  check(VISIBLE_CHECK, await evaluate(VISIBLE_EXPR), JSON.stringify(await evaluate(PAGE_STATE_EXPR)));
  await sleep(2500);
  check(
    'nothing is read from the runtime while the section is not shown',
    fake.requests.length === 0,
    fake.requests.length + ' requests: ' + fake.requests.slice(0, 3).join(', '),
  );
}

async function theRailAndTheSection() {
  const rail = await evaluate(
    `(() => { const a = document.querySelector('.rail-link[href="#/containers"]'); return a && { label: a.getAttribute('aria-label'), svg: !!a.querySelector('svg'), tip: a.dataset.tip }; })()`,
  );
  check(
    'rail shows the Containers section with an icon',
    rail && rail.label === 'Containers' && rail.svg && rail.tip === 'Containers',
    JSON.stringify(rail),
  );
  await clickOn('.rail-link[href="#/containers"]');
  check('the section shows six containers', await until(`document.querySelectorAll('#section-containers .ctr-row').length === 6`, 8000));
}

async function readTheRows(ctx) {
  const sec = await evaluate(`(() => {
    const s = document.getElementById('section-containers');
    const rows = [...s.querySelectorAll('.ctr-row')];
    const badge = (r) => { const w = r.querySelector('.ctr-word'); const i = r.querySelector('.gh-status'); return { state: r.dataset.state, word: w.textContent, icon: i.getAttribute('aria-label'), kind: i.className.replace('gh-status ', ''), color: getComputedStyle(i).color }; };
    return {
      hash: location.hash, current: document.querySelector('.rail-link[href="#/containers"]').getAttribute('aria-current'),
      title: document.querySelector('#topbar [data-page="containers"] .section-title').textContent, tip: document.querySelector('#topbar [data-page="containers"] .section-title').title, sub: !!document.querySelector('#topbar .ctr-pagehead .gh-pagehead-sub'),
      order: rows.map((r) => r.querySelector('.ctr-name').textContent),
      badges: Object.fromEntries(rows.map((r) => [r.querySelector('.ctr-name').textContent, badge(r)])),
      web: { image: ${row(ID.web)}.querySelector('.ctr-image').textContent, links: [...${row(ID.web)}.querySelectorAll('.ctr-links-grid .ctr-link')].map((a) => a.textContent + ' ' + a.getAttribute('href') + ' ' + a.target + ' ' + a.rel),
        restarts: ${row(ID.web)}.querySelector('.ctr-links-grid .ctr-restarts').textContent.trim(), restartTip: ${row(ID.web)}.querySelector('.ctr-links-grid .ctr-restarts').title,
        age: ${row(ID.web)}.querySelector('.ctr-links-grid .ctr-age').textContent,
        uptime: ${row(ID.web)}.querySelector('.ctr-uptime').textContent, project: ${row(ID.web)}.querySelector('.ctr-project').textContent },
      queueLinks: [...${row(ID.queue)}.querySelectorAll('.ctr-links-grid .ctr-link')].map((a) => a.textContent), queueExtra: ${row(ID.queue)}.querySelector('.ctr-links-grid .ctr-links-extra').children.length,
      cacheLinks: [...${row(ID.cache)}.querySelectorAll('.ctr-links-grid .ctr-link')].map((a) => a.textContent), cacheMore: ${row(ID.cache)}.querySelector('.ctr-links-grid .ctr-link-more').textContent + '|' + ${row(ID.cache)}.querySelector('.ctr-links-grid .ctr-link-more').title,
      dbLinksEmpty: ${row(ID.db)}.querySelector('.ctr-links-grid').classList.contains('is-empty') && ${row(ID.db)}.querySelector('.ctr-links-grid').textContent === '',
      dbUptime: ${row(ID.db)}.querySelector('.ctr-uptime').textContent,
      pageScroll: document.documentElement.scrollWidth > innerWidth + 1
    };
  })()`);
  // The actions of each row sit behind its "..." menu: open each one like a person would.
  const buttons = {};
  for (const [nm, id] of [
    ['web-frontend', ID.web],
    ['search-index', 'f6'.repeat(6)],
    ['orders-db', ID.db],
  ]) {
    buttons[nm] = (await menuItems(id)).join(' ');
  }
  sec.buttons = buttons;
  await evaluate(`document.activeElement && document.activeElement.blur()`); // the shots show no leftover focus ring
  check(
    'no summary line in the header, the runtime only as the title tooltip; address and rail highlight',
    sec.hash === '#/containers' && sec.current === 'page' && sec.title === 'Containers' && sec.tip === 'Colima' && !sec.sub,
    JSON.stringify([sec.hash, sec.current, sec.title, sec.tip, sec.sub]),
  );
  check('running containers first, then stopped', sec.order[sec.order.length - 1] === 'orders-db', sec.order.join(','));
  Object.assign(ctx, { sec });
}

async function oneStatusSignPerRow(ctx) {
  const { sec } = ctx;
  const icons = new Set(Object.values(sec.badges).map((b) => b.icon));
  const words = Object.fromEntries(Object.entries(sec.badges).map(([n, b]) => [n, b.state + ':' + b.word]));
  // One status sign per row (its meaning in the tooltip and label) and a muted word only when it adds something.
  check(
    'one status sign per row; a muted word only when not plain running',
    words['web-frontend'] === 'running:' &&
      words['orders-db'] === 'stopped:stopped' &&
      words.cache === 'paused:paused' &&
      words['nightly-worker'] === 'restarting:restarting' &&
      words.queue === 'unhealthy:unhealthy' &&
      words['search-index'] === 'starting:starting' &&
      icons.size === 6,
    JSON.stringify(sec.badges),
  );
  check(
    'no Healthy or Running badge is left in a row',
    await evaluate(
      `document.querySelectorAll('#section-containers .ctr-row .gh-label, #section-containers .ctr-row .ctr-badge, #section-containers .ctr-row .ctr-health').length === 0 && document.querySelectorAll('#section-containers .ctr-row .gh-status').length === 6`,
    ),
  );
  check(
    'name, image, project and uptime',
    sec.web.image === 'web:2.4' &&
      sec.web.project === 'shop' &&
      /^Up 2h 1[34]m$/.test(sec.web.uptime) &&
      sec.dbUptime === 'Exited (143) 3 hours ago',
    JSON.stringify([sec.web, sec.dbUptime]),
  );
}

function whatEachRowSays(ctx) {
  const { sec } = ctx;
  check(
    'one http localhost link per published TCP port (new tab, noopener noreferrer), at most 3 with "+n" and the rest in a tooltip',
    sec.web.links.join(',') === 'localhost:8080 http://localhost:8080 _blank noopener noreferrer' &&
      sec.queueLinks.join(',') === 'localhost:5672' &&
      sec.cacheLinks.join(',') === 'localhost:11211,localhost:11212' &&
      sec.cacheMore === '+3|localhost:11213, localhost:11214, localhost:11215',
    JSON.stringify([sec.web.links, sec.queueLinks, sec.cacheLinks, sec.cacheMore]),
  );
  check(
    'amber restart count only when it restarted (last restart in the tooltip), the image age muted; nothing for the others',
    sec.web.restarts === '2 restarts' &&
      /^Restarted 2 times; last restart /.test(sec.web.restartTip) &&
      sec.web.age === 'image built 3 days ago' &&
      sec.queueExtra === 0 &&
      sec.dbLinksEmpty,
    JSON.stringify([sec.web, sec.queueExtra, sec.dbLinksEmpty]),
  );
  check(
    'only the actions that fit the state are offered',
    sec.buttons['web-frontend'] === 'Stop+ Restart+ Logs+' &&
      sec.buttons['search-index'] === 'Stop+ Restart+ Logs+' &&
      sec.buttons['orders-db'] === 'Start+ Logs+',
    JSON.stringify(sec.buttons),
  );
  check('no horizontal page scroll', !sec.pageScroll);
}

async function oneConnectionStatusAndRefresh() {
  const head =
    await evaluate(`(() => { const shown = (n) => n.getBoundingClientRect().width > 0 && getComputedStyle(n).visibility !== 'hidden';
    return {
      line: !!document.querySelector('#topbar .fresh-line, #section-containers .fresh-line') || /(Not checked|Checked (just now|\\d))/.test(document.getElementById('topbar').innerText + document.getElementById('section-containers').innerText),
      refresh: [...document.querySelectorAll('button')].filter((b) => shown(b) && /refresh/i.test(b.getAttribute('aria-label') || b.textContent)).map((b) => b.id || b.className) }; })()`);
  check(
    'the page has no "Checked <age> ago" line and one Refresh, in the bar',
    !head.line && head.refresh.join() === 'tb-refresh',
    JSON.stringify(head),
  );
  for (const [w, ht] of [
    [1440, 900],
    [1100, 720],
  ]) {
    await viewport(w, ht);
    await sleep(300);
    await shot('containers-head-' + w);
  }
  await viewport(1470, 900);
  await evaluate(
    `window.__posts = []; (() => { const f = window.fetch; window.fetch = function (u, o) { if (o && o.method === 'POST') window.__posts.push(String(u)); return f.apply(this, arguments); }; })()`,
  );
}

// Just after a regular read, so that the next one is seconds away.
async function refreshReadsAgain(ctx) {
  const { fake } = ctx;
  const listReads = () => fake.count('GET /containers/json');
  const seen = listReads();
  for (let i = 0; i < 100 && listReads() === seen; i++) await sleep(50);
  await sleep(200);
  const reads0 = listReads();
  await clickOn('#tb-refresh');
  for (let i = 0; i < 20 && listReads() === reads0; i++) await sleep(50);
  const reads1 = listReads();
  check(
    'the Refresh of the bar asks the server for the containers again',
    (await until(`window.__posts.includes('/api/containers/refresh')`, 3000)) && reads1 > reads0,
    (await evaluate(`window.__posts.join()`)) + ' list reads ' + reads0 + ' -> ' + reads1,
  );
}

async function theStalledStatus(ctx) {
  await evaluate(`(async () => { const S = await import('/app/store.js'); S.holdForTest(true);
    const now = Date.now(); const iso = (a) => new Date(now - a).toISOString();
    S.inject('heartbeat', { serverTime: iso(0), updatedAt: iso(1000), delayed: false, changedAt: iso(5000), sources: [
      { id: 'orca', name: 'Orca', everySeconds: 15, checkedAt: iso(1000), changedAt: iso(5000) },
      { id: 'containers', name: 'Containers', everySeconds: 3, checkedAt: iso(62000), changedAt: iso(70000) },
      { id: 'drafts', name: 'PR drafts', everySeconds: 2, checkedAt: iso(30000), changedAt: null, idle: true }] }); })()`);
  await need('the status reading "Delayed · 1"', `/^Delayed · 1/.test(document.getElementById('live-text').textContent)`, 4000);
  const popShown = `getComputedStyle(document.getElementById('fresh-pop')).visibility === 'visible'`;
  await h.move(...(await h.center('.live')), 4);
  await need('the status popover', popShown, 2000);
  const st =
    await evaluate(`(() => { const p = document.createElement('i'); p.style.color = 'var(--warn-fg)'; document.body.append(p); const warn = getComputedStyle(p).color; p.remove();
    const why = document.querySelector('#fresh-pop .fresh-why');
    return { mode: document.querySelector('.live').dataset.mode, color: getComputedStyle(document.getElementById('live-text')).color, warn, why: why ? why.textContent : '' }; })()`);
  check(
    'a stalled reading: the one status is amber and gives the reason',
    st.mode === 'stale' && st.color === st.warn && /^Containers not checked for 1m\.$/.test(st.why),
    JSON.stringify(st),
  );
  await audit('the status, containers stalled');
  Object.assign(ctx, { popShown });
}

async function theStalledTable(ctx) {
  const { popShown } = ctx;
  for (const [w, ht] of [
    [1440, 900],
    [1100, 720],
  ]) {
    await viewport(w, ht);
    await sleep(300);
    await h.move(...(await h.center('.live')), 4);
    await need('the status popover at ' + w + ' px', popShown, 2000);
    await shot('containers-stalled-' + w);
  }
  await viewport(1470, 900);
  const rows = await evaluate(
    `[...document.querySelectorAll('#fresh-pop tbody tr')].map((r) => r.dataset.source + ':' + r.className + ':' + [...r.children].map((c) => c.textContent).join('|'))`,
  );
  check(
    'the table lists containers (stalled) and PR drafts (idle, never stalled)',
    rows.some((r) => /^containers:stalled:/.test(r) && /delayed/.test(r)) &&
      rows.some((r) => /^drafts:idle:/.test(r) && !/delayed/.test(r)),
    JSON.stringify(rows),
  );
  await evaluate(`import('/app/store.js').then((S) => S.holdForTest(false))`);
  await h.move(700, 600, 2);
}

async function theClosedSection() {
  await evaluate(`location.hash = '#/agents'`);
  check(
    'containers stay in the table while the section is closed, marked idle, not stalled',
    await until(
      `(() => { const p = document.getElementById('fresh-pop'); const r = p && p.querySelector('tr[data-source="containers"]'); return !!r && r.classList.contains('idle') && !r.classList.contains('stalled') && !/Delayed/.test(document.getElementById('live-text').textContent); })()`,
      14000,
    ),
    await evaluate(`document.getElementById('fresh-pop').innerText + ' / ' + document.getElementById('live-text').textContent`),
  );
  await evaluate(`location.hash = '#/containers'`);
  await need('the six containers', `document.querySelectorAll('#section-containers .ctr-row').length === 6`, 8000);
}

// The sparkline follows the invented CPU samples (idle, a burst, the usual 25%), in its own aligned column.
async function sparklinesAndColumns() {
  const sparkOf = (id) =>
    `(() => { const sv = ${row(id)}.querySelector('.ctr-spark'); const d = sv.querySelector('.ctr-spark-line').getAttribute('d') || ''; const ys = [...d.matchAll(/[ML][\\d.]+ ([\\d.]+)/g)].map((m) => parseFloat(m[1])); return { n: ys.length, ys, tip: sv.getAttribute('data-tip') || '', off: sv.classList.contains('is-off') }; })()`;
  check(
    'the sparkline shows the CPU history: flat when idle, a peak when busy, memory in its tooltip',
    await until(
      `(() => { const o = ${sparkOf(ID.web)}; return o.n >= 9 && Math.min(...o.ys) < Math.max(...o.ys) - 8 && /peak 160%/.test(o.tip) && /memory 48 MiB, now 48 MiB/.test(o.tip); })()`,
      30000,
    ),
    JSON.stringify(await evaluate(sparkOf(ID.web))),
  );
  const sparkIdle = await evaluate(
    `(() => { const o = ${sparkOf(ID.web)}; return { first: o.ys.slice(0, 4), peak: Math.min(...o.ys) }; })()`,
  );
  check(
    'the early idle samples are flat and sit under the peak',
    sparkIdle.first.every((y) => Math.abs(y - sparkIdle.first[0]) < 1) && sparkIdle.first[0] > sparkIdle.peak + 8,
    JSON.stringify(sparkIdle),
  );
  const cols =
    await evaluate(`(() => { const rs = [...document.querySelectorAll('#section-containers .ctr-row')].filter((r) => r.dataset.state === 'running' || r.dataset.state === 'unhealthy' || r.dataset.state === 'starting');
    const left = (sel) => rs.map((r) => r.querySelector(sel)).filter((e) => e.getClientRects().length).map((e) => Math.round(e.getBoundingClientRect().left));   // a row with nothing to say about links has no links cell
    const r0 = rs[0]; const sp = r0.querySelector('.ctr-spark').getBoundingClientRect(), cp = r0.querySelector('.ctr-cpu').getBoundingClientRect();
    return { spark: left('.ctr-spark'), links: left('.ctr-links-grid'), cpu: left('.ctr-cpu'), mem: left('.ctr-mem'), word: left('.ctr-word'), name: left('.ctr-name'), apart: sp.right <= cp.left + 1 }; })()`);
  const same = (a) => Math.max(...a) - Math.min(...a) <= 1;
  check(
    'every column (name, links, state word, sparkline, CPU, memory) has the same left edge in every row',
    same(cols.links) && same(cols.spark) && same(cols.cpu) && same(cols.mem) && same(cols.word) && same(cols.name) && cols.apart,
    JSON.stringify(cols),
  );
  await shot('containers-list');
  await audit('the list');
}

// The room of the list: one margin on both sides, nothing cut that could be whole, the number columns named,
// the state words at 800 px; beside an open log two lines of filter chips at most and the head whole.
async function theRoomOfTheList(ctx) {
  const roomFacts = `(() => { const q = (s) => document.querySelector(s), R = (e) => e.getBoundingClientRect(), r = Math.round;
    const box = R(q('.ctr-box')), input = q('.ctr-search-input');
    // the placeholder fits where the same words, typed, would not run over the field
    const typed = input.value; input.value = input.placeholder; const holder = [input.scrollWidth, input.clientWidth]; input.value = typed;
    const rows = [...document.querySelectorAll('#section-containers .ctr-row')].filter((e) => e.offsetWidth);
    const heads = [...document.querySelectorAll('.ctr-cols > span')].filter((e) => e.offsetWidth);
    const off = heads.map((e) => { const col = rows.map((x) => x.querySelector(e.classList.contains('ctr-col-cpu') ? '.ctr-cpu' : '.ctr-mem')).find((x) => x.offsetWidth); return col ? r(Math.abs(R(e).right - R(col).right)) : -1; });
    const filter = R(q('.ctr-filter')), chips = [...document.querySelectorAll('.ctr-filter .gh-state')];
    const sub = q('#topbar .ctr-runhead .gh-pagehead-sub');
    return { margins: q('.ctr-split.has-log') ? null : [r(box.left - R(q('.rail')).right), r(innerWidth - box.right)],
      cutImages: rows.map((x) => x.querySelector('.ctr-image')).filter((e) => e.scrollWidth > e.clientWidth).map((e) => e.textContent),
      holder,
      heads: heads.map((e) => e.textContent), off,
      words: Object.fromEntries(rows.map((x) => [x.querySelector('.ctr-name').textContent, x.querySelector('.ctr-word').offsetWidth ? x.querySelector('.ctr-word').textContent : null])),
      chipLines: new Set(chips.map((e) => r(R(e).top))).size, chipsIn: chips.every((e) => R(e).left >= filter.left - 1 && R(e).right <= filter.right + 1 && e.scrollWidth <= e.clientWidth + 1),
      sub: sub && sub.offsetWidth ? { whole: sub.scrollWidth <= sub.clientWidth + 1 && sub.scrollHeight <= sub.clientHeight + 1 && R(sub).bottom <= R(q('#topbar')).bottom, w: r(R(sub).width), h: r(R(sub).height) } : null }; })()`;
  const roomAt = {};
  for (const [w, ht] of [
    [1440, 900],
    [1100, 720],
    [800, 900],
  ]) {
    await viewport(w, ht);
    await sleep(500);
    roomAt[w] = await evaluate(roomFacts);
    await shot('containers-room-' + w);
  }
  const rooms = Object.values(roomAt);
  check(
    'the list has one margin on both sides at 1440, 1100 and 800 px',
    rooms.every((f) => f.margins[0] === f.margins[1]),
    JSON.stringify(rooms.map((f) => f.margins)),
  );
  check(
    'no image name is cut at 1440 or 1100 px',
    !roomAt[1440].cutImages.length && !roomAt[1100].cutImages.length,
    JSON.stringify([roomAt[1440].cutImages, roomAt[1100].cutImages]),
  );
  check(
    'the filter field says all of its placeholder',
    rooms.every((f) => f.holder[0] <= f.holder[1]),
    JSON.stringify(rooms.map((f) => f.holder)),
  );
  check(
    'the processor and memory columns have their heads, each over its numbers',
    rooms.every((f) => f.heads.join() === 'CPU,Memory' && f.off.every((d) => d >= 0 && d <= 1)),
    JSON.stringify(rooms.map((f) => [f.heads, f.off])),
  );
  check(
    'at 800 px the state words are there',
    roomAt[800].words['nightly-worker'] === 'restarting' &&
      roomAt[800].words.queue === 'unhealthy' &&
      roomAt[800].words['orders-db'] === 'stopped',
    JSON.stringify(roomAt[800].words),
  );
  Object.assign(ctx, { roomFacts });
}

async function theRoomBesideALog(ctx) {
  const { roomFacts } = ctx;
  await viewport(1100, 720);
  await clickOn(`.ctr-row[data-id="${ID.web}"] .ctr-name`);
  await need('the log beside the list', `!!document.querySelector('.ctr-split.has-log .ctr-log:not([hidden])')`, 5000);
  await sleep(900);
  const logAt = await evaluate(roomFacts);
  await shot('containers-room-log-1100');
  check(
    '1100 px with a log open: the filter chips take two lines at most, none cut, and the placeholder is whole',
    logAt.chipLines <= 2 && logAt.chipsIn && logAt.holder[0] <= logAt.holder[1],
    JSON.stringify([logAt.chipLines, logAt.chipsIn, logAt.holder]),
  );
  check(
    '1100 px with a log open: the line about the container in the bar is whole',
    !!logAt.sub && logAt.sub.whole,
    JSON.stringify(logAt.sub),
  );
  await clickOn('#topbar [data-page="containers"] .page-back');
  await need('the log to close again', `document.querySelector('.ctr-log').hidden`, 3000);
  await viewport(1470, 900);
}

// Groups show with two projects, so a second one comes for a moment.
async function groupsOfTwoProjects(ctx) {
  const { fake } = ctx;
  fake.containers.push({
    Id: '07'.repeat(32),
    name: 'spare',
    Image: 'invented/spare:1',
    State: 'running',
    Status: 'Up 1 hour',
    started: new Date().toISOString(),
    Ports: [],
    project: 'spare',
  });
  await need('the groups', `!!document.querySelector('.ctr-group[data-project=""]')`, 8000);
  const loose = await evaluate(
    `(() => { const g = document.querySelector('.ctr-group[data-project=""]'); return g.querySelector('.ctr-group-count').textContent + ' | ' + [...g.querySelectorAll('.ctr-roll')].map((l) => l.textContent).join(', '); })()`,
  );
  check(
    'a group counts only what runs and names the paused and the restarting',
    loose === '2/4 running | 1 unhealthy, 1 restarting, 1 starting, 1 paused',
    loose,
  );
  await clickOn('.ctr-group[data-project=""] .ctr-kebab');
  await need('the group menu', `!!document.querySelector('.ctr-group[data-project=""] .gh-menu-pop:not([hidden])')`, 2000);
  const offered = await evaluate(
    `[...document.querySelectorAll('.ctr-group[data-project=""] .gh-menu-item')].map((b) => b.textContent).join(' | ')`,
  );
  await key('Escape', 'Escape', 27);
  await need('the menu to close', `!document.querySelector('.gh-menu-pop:not([hidden])')`, 1000);
  check(
    'Stop all and Restart all also take the paused and the restarting one',
    offered === 'Stop all4 containers | Restart all4 containers',
    offered,
  );
  await shot('containers-groups');
  fake.containers.pop();
  await need(
    'the six containers again',
    `document.querySelectorAll('#section-containers .ctr-row').length === 6 && !document.querySelector('.ctr-group')`,
    8000,
  );
}

// A list long enough to scroll: the arrow keys walk it down and up, and the
// row they reach is whole, never under the column heads that stay.
async function aListLongEnoughToScroll(ctx) {
  const { fake } = ctx;
  for (let i = 0; i < 30; i++)
    fake.containers.push({
      Id: (i + 16).toString(16).repeat(32),
      name: 'extra-' + (i + 10),
      Image: 'invented/extra:1',
      State: 'running',
      Status: 'Up 1 hour',
      started: new Date().toISOString(),
      Ports: [],
    });
  await need('the long list', `document.querySelectorAll('#section-containers .ctr-row').length === 36`, 8000);
  const reachedRow = () =>
    evaluate(`(() => { const li = document.activeElement && document.activeElement.closest('.ctr-list li'); if (!li) return null;
    const s = document.querySelector('.ctr-scroll'), r = li.getBoundingClientRect(), heads = document.querySelector('.ctr-cols').getBoundingClientRect();
    return { name: document.activeElement.textContent, under: heads.bottom - r.top, past: r.bottom - s.getBoundingClientRect().bottom, top: s.scrollTop, heads: heads.height }; })()`);
  Object.assign(ctx, { reachedRow });
}

async function arrowKeysInTheLongList(ctx) {
  const { reachedRow } = ctx;
  for (const [w, ht] of [
    [1100, 500],
    [700, 600],
  ]) {
    await viewport(w, ht);
    await sleep(300);
    await evaluate(`document.querySelector('.ctr-scroll').scrollTop = 0; document.querySelector('.ctr-search-input').focus()`);
    const items = await evaluate(`document.querySelectorAll('.ctr-list .ctr-group-toggle, .ctr-list .ctr-name').length`);
    const down = [];
    for (let i = 0; i < items; i++) {
      await key('ArrowDown', 'ArrowDown', 40);
      down.push(await reachedRow());
    }
    await shot('containers-walk-down-' + w);
    const up = [];
    for (let i = 1; i < items; i++) {
      await key('ArrowUp', 'ArrowUp', 38);
      up.push(await reachedRow());
      if (i === items - 12) await shot('containers-walk-up-' + w);
    }
    const hidden = [...down, ...up].filter((s) => !s || s.under > 0.5 || s.past > 0.5);
    check(
      'the arrow keys down and up a long list at ' + w + ' px: every row reached is whole, below the column heads',
      items > 30 &&
        !hidden.length &&
        down.at(-1).heads > 0 &&
        down.at(-1).top > 0 &&
        up.at(-1).top < down.at(-1).top &&
        new Set(down.map((s) => s.name)).size === items,
      JSON.stringify([items, hidden.length, hidden.slice(0, 3)]),
    );
  }
}

async function backToSixContainers(ctx) {
  const { fake } = ctx;
  await viewport(1470, 900);
  fake.containers.splice(6);
  await need(
    'the six containers after the long list',
    `document.querySelectorAll('#section-containers .ctr-row').length === 6 && !document.querySelector('.ctr-group')`,
    8000,
  );
  await evaluate(`document.activeElement && document.activeElement.blur(); document.querySelector('.ctr-scroll').scrollTop = 0`);
}

async function usageOfEachContainer(ctx) {
  const { fake } = ctx;
  const usage = (id) =>
    `(() => { const r = ${row(id)}; const u = r.querySelector('.ctr-cpu'); return u.classList.contains('is-off') ? 'hidden' : r.querySelector('.ctr-cpu').textContent + ' | ' + r.querySelector('.ctr-mem').textContent; })()`;
  check(
    'CPU and memory of a running container',
    await until(`${usage(ID.web)} === 'CPU 25% | Mem 48 MiB / 512 MiB'`, 9000),
    await evaluate(usage(ID.web)),
  );
  check(
    'a stopped container shows no CPU or memory',
    (await evaluate(usage(ID.db))) === 'hidden' && fake.count('GET /containers/' + 'b2'.repeat(32) + '/stats') === 0,
    await evaluate(usage(ID.db)),
  );
  const stats1 = fake.count('GET /containers/' + 'a1'.repeat(32) + '/stats');
  await sleep(4600);
  const stats2 = fake.count('GET /containers/' + 'a1'.repeat(32) + '/stats');
  check('CPU and memory are read again every few seconds', stats2 > stats1 && stats2 - stats1 <= 3, stats1 + ' -> ' + stats2);
}

async function theSearchFilters(ctx) {
  const visible = `[...document.querySelectorAll('#section-containers .ctr-row')].filter((r) => !r.hidden && r.offsetParent).map((r) => r.querySelector('.ctr-name').textContent).join(',')`;
  const ph = await evaluate(
    `document.querySelector('.ctr-search-input').placeholder + ' | ' + document.querySelector('.ctr-search-input').getAttribute('aria-label')`,
  );
  check('the search box says what it filters', ph === 'Filter containers by name or image | Filter containers by name or image', ph);
  await clickOn('.ctr-search-input');
  await page('Input.insertText', { text: 'que' });
  check('typing filters by name', await until(`${visible} === 'queue'`, 2000), await evaluate(visible));
  await key('Escape', 'Escape', 27);
  check(
    'Escape empties the search box',
    await until(`${visible}.split(',').length === 6 && document.querySelector('.ctr-search-input').value === ''`, 2000),
    await evaluate(visible),
  );
  await page('Input.insertText', { text: 'invented/db' });
  check('typing filters by image', await until(`${visible} === 'orders-db'`, 2000), await evaluate(visible));
  await key('Escape', 'Escape', 27);
  Object.assign(ctx, { visible });
}

async function theStateChips(ctx) {
  const { visible } = ctx;
  const fbtn = (k) => `.gh-state[data-state="${k}"]`;
  const flabels = await evaluate(
    `[...document.querySelectorAll('.ctr-filter .gh-state')].map((b) => b.innerText.split(String.fromCharCode(10)).join('') + ':' + b.getAttribute('aria-pressed')).join(' ')`,
  );
  check(
    'filter chips All / Running / Problems / Done / Stopped; a count only when not zero',
    flabels === 'All6:true Running3:false Problems2:false Done:false Stopped1:false',
    flabels,
  );
  await clickOn(fbtn('running'));
  check(
    'Running shows every container that runs, not the paused or the restarting one',
    await until(`${visible} === 'queue,search-index,web-frontend'`, 2000),
    await evaluate(visible),
  );
  await clickOn(fbtn('stopped'));
  check(
    'Stopped shows the stopped ones',
    await until(`${visible} === 'orders-db' && document.querySelector('${fbtn('stopped')}').getAttribute('aria-pressed') === 'true'`, 2000),
    await evaluate(visible),
  );
  Object.assign(ctx, { fbtn });
}

async function noContainerMatches(ctx) {
  const { visible, fbtn } = ctx;
  await clickOn('.ctr-search-input');
  await page('Input.insertText', { text: 'web' });
  check(
    'no match says so',
    await until(
      `!document.querySelector('.ctr-nomatch').hidden && document.querySelector('.ctr-nomatch').textContent.startsWith('No stopped containers match “web”.') && ${visible} === ''`,
      2000,
    ),
    await evaluate(`document.querySelector('.ctr-nomatch').textContent`),
  );
  const noMatchSad = await h.sadSlimes('.ctr-nomatch');
  check('no container matches: the sad slime stays sad at rest, under the pointer and after a click', noMatchSad.ok, noMatchSad.detail);
  await shot('containers-nomatch');
  await clickOn('.ctr-showall');
  check(
    '"Show all containers" clears search and filter',
    await until(
      `${visible}.split(',').length === 6 && document.querySelector('${fbtn('all')}').getAttribute('aria-pressed') === 'true' && document.querySelector('.ctr-search-input').value === ''`,
      2000,
    ),
  );
}

async function pickingARow() {
  const pickInfo =
    await evaluate(`(() => { const l = document.querySelector('.ctr-box').getBoundingClientRect(); const c = document.querySelector('.ctr-content').getBoundingClientRect(); const g = document.querySelector('.ctr-logside');
    return { pane: !!document.querySelector('.ctr-pick') || (getComputedStyle(g).display !== 'none' && g.getBoundingClientRect().width > 0), full: l.width >= c.width - 100, tabs: document.querySelectorAll('.ctr-filter .gh-state').length }; })()`);
  check(
    'nothing picked: one full-width list, no "Pick a container" pane',
    !pickInfo.pane && pickInfo.full && pickInfo.tabs === 5,
    JSON.stringify(pickInfo),
  );
  await shot('containers-pick');
  // A click on the row itself (not a button) opens the log beside the list.
  const metaAt = await evaluate(
    `(() => { const r = ${row(ID.queue)}.querySelector('.ctr-uptime').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`,
  );
  await mouse('mouseMoved', metaAt[0], metaAt[1], { button: 'none' });
  await mouse('mousePressed', metaAt[0], metaAt[1]);
  await mouse('mouseReleased', metaAt[0], metaAt[1]);
  check(
    'clicking a container opens its log beside the list',
    (await until(`location.hash === '#/containers/${ID.queue}' && document.querySelectorAll('.ctr-line').length >= 4`, 5000)) &&
      (await evaluate(
        `(() => { const l = document.querySelector('.ctr-list').getBoundingClientRect(); const g = document.querySelector('.ctr-log').getBoundingClientRect(); return g.left >= l.right - 1 && Math.abs(g.top - document.querySelector('.ctr-side').getBoundingClientRect().top) < 2 && ${row(ID.queue)}.classList.contains('is-selected'); })()`,
      )),
  );
  // Escape closes it (focus is wherever the click left it).
  await key('Escape', 'Escape', 27);
  check(
    'Escape closes the log',
    await until(`location.hash === '#/containers' && document.querySelector('.ctr-log').hidden`, 3000),
    await evaluate(
      `location.hash + ' ' + (document.activeElement && document.activeElement.outerHTML.slice(0, 120)) + ' log hidden ' + document.querySelector('.ctr-log').hidden`,
    ),
  );
}

// Keyboard: the name is a button that opens the log.
async function theKeyboardAndTheUptime() {
  await evaluate(`${row(ID.queue)}.querySelector('.ctr-name').focus()`);
  await key('Enter', 'Enter', 13);
  check(
    "keyboard: Enter on a container's name opens its log",
    await until(
      `location.hash === '#/containers/${ID.queue}' && !document.querySelector('.ctr-log').hidden && document.querySelector('.ctr-log-title').textContent === 'Logs'`,
      3000,
    ),
  );
  await evaluate(`document.querySelector('.ctr-log-lines').focus()`);
  await key('Escape', 'Escape', 27);
  check(
    'Escape from the log returns focus to its container',
    await until(`location.hash === '#/containers' && document.activeElement === ${row(ID.queue)}.querySelector('.ctr-name')`, 3000),
    await evaluate(`location.hash + ' ' + (document.activeElement && document.activeElement.className)`),
  );

  const up1 = await evaluate(`${row(ID.queue)}.querySelector('.ctr-uptime').textContent`);
  await sleep(1300);
  const up2 = await evaluate(`${row(ID.queue)}.querySelector('.ctr-uptime').textContent`);
  const moved = up1 !== up2 || (await until(`${row(ID.queue)}.querySelector('.ctr-uptime').textContent !== ${JSON.stringify(up1)}`, 2500));
  check('uptime counts on by itself', /^Up 12m \d+s$/.test(up1) && moved, up1 + ' / ' + up2);
}

async function aChangeWithoutTheToken(ctx) {
  const { fake } = ctx;
  const posts0 = fake.count('POST');
  const bare = await evaluate(`fetch('/api/containers/${ID.db}/start', { method: 'POST' }).then((r) => r.status)`);
  check(
    'an action without the session token is refused and never reaches the runtime',
    bare === 403 && fake.count('POST') === posts0,
    String(bare),
  );
  Object.assign(ctx, { posts0 });
}

async function stopAsksFirst(ctx) {
  const { fake, posts0 } = ctx;
  await pickAction(ID.web, 'stop');
  const dlg = await until(
    `!!document.querySelector('dialog.gh-dialog[open]') && document.activeElement && document.activeElement.textContent === 'Cancel'`,
    2000,
  );
  const dlgText = await evaluate(`document.querySelector('.gh-dialog-title') && document.querySelector('.gh-dialog-title').textContent`);
  check('Stop asks for confirmation (focus on Cancel)', dlg && dlgText === 'Stop web-frontend?', dlgText);
  await shot('containers-confirm');
  await audit('a confirmation');
  await key('Escape', 'Escape', 27);
  await sleep(300);
  check(
    'Escape closes the question and nothing happens',
    !(await evaluate(`!!document.querySelector('dialog.gh-dialog')`)) &&
      fake.count('POST') === posts0 &&
      (await evaluate(`document.activeElement === ${row(ID.web)}.querySelector('.ctr-kebab')`)),
  );
  await pickAction(ID.web, 'stop');
  await need('the confirmation dialog', `!!document.querySelector('dialog.gh-dialog')`, 2000);
  await clickOn('.gh-dialog [data-dialog-cancel]');
  await sleep(300);
  check(
    'Cancel closes the question and nothing happens',
    !(await evaluate(`!!document.querySelector('dialog.gh-dialog')`)) && fake.count('POST') === posts0,
  );
}

async function stoppingAndStarting(ctx) {
  const { fake } = ctx;
  await pickAction(ID.web, 'stop');
  await need('the confirmation dialog', `!!document.querySelector('dialog.gh-dialog')`, 2000);
  await clickOn('.gh-dialog [data-dialog-ok]');
  check(
    'confirmed Stop reaches the runtime once',
    (await until(`true`, 100)) &&
      (await (async () => {
        for (let i = 0; i < 40 && fake.count('POST /containers/' + 'a1'.repeat(32) + '/stop') === 0; i++) await sleep(100);
        return fake.count('POST /containers/' + 'a1'.repeat(32) + '/stop') === 1;
      })()),
    fake.requests.filter((r) => r.startsWith('POST')).join(', '),
  );
  check(
    'the row turns Stopped',
    await until(`${row(ID.web)}.dataset.state === 'stopped' && ${row(ID.web)}.querySelector('.ctr-word').textContent === 'stopped'`, 5000),
  );

  await pickAction(ID.web, 'start');
  check(
    'Start runs at once and the row turns Running',
    (await until(`${row(ID.web)}.dataset.state === 'running' && !document.querySelector('dialog.gh-dialog')`, 5000)) &&
      fake.count('POST /containers/' + 'a1'.repeat(32) + '/start') === 1,
  );
}

async function restartAsksToo(ctx) {
  const { fake } = ctx;
  await pickAction(ID.queue, 'restart');
  const rq = await until(
    `document.querySelector('.gh-dialog-title') && document.querySelector('.gh-dialog-title').textContent === 'Restart queue?'`,
    2000,
  );
  await clickOn('.gh-dialog [data-dialog-ok]');
  check(
    'Restart asks, then restarts',
    rq &&
      (await until(`${row(ID.queue)}.dataset.state === 'running'`, 5000)) &&
      fake.count('POST /containers/' + 'c3'.repeat(32) + '/restart') === 1,
  );
}

async function oneActionAtATime(ctx) {
  const { fake } = ctx;
  fake.actDelay = 1500;
  const dbStarts = () => fake.count('POST /containers/' + 'b2'.repeat(32) + '/start');
  await pickAction(ID.db, 'start');
  const busyNow = await until(`${row(ID.db)}.querySelector('.ctr-word').textContent === 'Starting…'`, 1000);
  const busyItems = (await menuItems(ID.db)).join(' ');
  check(
    'while an action runs its menu items are disabled and it says so',
    busyNow && busyItems === 'Start- Logs+' && !(await evaluate(`!!document.querySelector('dialog.gh-dialog')`)),
    busyItems,
  );
  // Two more tries; a disabled item leaves its menu open, so each is closed.
  for (let i = 0; i < 2; i++) {
    await pickAction(ID.db, 'start').catch(() => {});
    await key('Escape', 'Escape', 27);
  }
  check(
    'the action finishes and the row offers Stop and Restart',
    (await until(`${row(ID.db)}.dataset.state === 'running'`, 6000)) && (await menuItems(ID.db)).join(' ') === 'Stop+ Restart+ Logs+',
  );
  check('repeated clicks while it ran sent only one request', dbStarts() === 1, String(dbStarts()));
  await evaluate(`${row(ID.db)}.querySelector('.ctr-kebab').focus()`);
  check(
    'the "..." button keeps the focus and offers the actions that fit now',
    await evaluate(`document.activeElement === ${row(ID.db)}.querySelector('.ctr-kebab')`),
  );
  fake.actDelay = 0;
}

async function theLogViewer() {
  await pickAction(ID.web, 'logs');
  check(
    'Logs opens the viewer at its own address',
    await until(
      `location.hash === '#/containers/${ID.web}' && !document.querySelector('.ctr-log').hidden && document.querySelectorAll('.ctr-line').length >= 4`,
      5000,
    ),
  );
  const lg = await evaluate(`(() => {
    const lines = [...document.querySelectorAll('.ctr-line')].map((l) => ({ text: l.querySelector('.ctr-line-text').textContent, time: l.querySelector('.ctr-line-time').textContent, err: l.classList.contains('ctr-line-err') }));
    return { title: document.querySelector('.ctr-log-title').textContent, lines, selected: ${row(ID.web)}.classList.contains('is-selected'), state: document.querySelector('.ctr-log-state').textContent };
  })()`);
  const all = lg.lines.map((l) => l.text).join('\n');
  check(
    'log lines: times, stderr marked, escapes removed, token redacted',
    lg.title === 'Logs' &&
      lg.selected &&
      lg.state === 'Following' &&
      lg.lines[0].text === 'web-frontend starting up' &&
      /^\d\d:\d\d:\d\d$/.test(lg.lines[0].time) &&
      lg.lines.some((l) => l.err && l.text.includes('[redacted]')) &&
      !all.includes('Q7wQ7w') &&
      all.includes('ready in 412 ms') &&
      !all.includes('\x1b'),
    JSON.stringify(lg).slice(0, 600),
  );
  const n1 = lg.lines.length;
  check('the log follows new lines live', await until(`document.querySelectorAll('.ctr-line').length >= ${n1 + 2}`, 4000));
  check(
    'the newest line is in view',
    await evaluate(
      `(() => { const l = document.querySelector('.ctr-log-lines'); return l.scrollHeight - l.scrollTop - l.clientHeight < 30; })()`,
    ),
  );
}

async function theLogAcrossStopAndStart(ctx) {
  const { fake } = ctx;
  const webLogs = () => fake.count('GET /containers/' + 'a1'.repeat(32) + '/logs');
  const logsBefore = webLogs();
  await pickAction(ID.web, 'stop');
  await need('the confirmation dialog', `!!document.querySelector('dialog.gh-dialog')`, 2000);
  await clickOn('.gh-dialog [data-dialog-ok]');
  check(
    'Stop with the log open: the log ends with a note',
    await until(
      `document.querySelector('.ctr-log-state').textContent === 'Ended' && [...document.querySelectorAll('.ctr-line-end')].some((l) => l.textContent === 'The log ended: the container stopped.')`,
      5000,
    ),
  );
  await shot('containers-log-ended');
  await pickAction(ID.web, 'start');
  check(
    'Start: the log follows again',
    (await until(
      `document.querySelector('.ctr-log-state').textContent === 'Following' && !document.querySelector('.ctr-line-end') && document.querySelectorAll('.ctr-line').length >= 5`,
      6000,
    )) && webLogs() === logsBefore + 1,
    'log requests ' + (webLogs() - logsBefore),
  );
  await pickAction(ID.web, 'restart');
  await need('the confirmation dialog', `!!document.querySelector('dialog.gh-dialog')`, 2000);
  await clickOn('.gh-dialog [data-dialog-ok]');
  check(
    'Restart with the log open: the log follows the new start',
    (await until(
      `document.querySelector('.ctr-log-state').textContent === 'Following' && !document.querySelector('.ctr-line-end') && document.querySelectorAll('.ctr-line').length >= 5`,
      6000,
    )) &&
      (await (async () => {
        for (let i = 0; i < 40 && webLogs() < logsBefore + 2; i++) await sleep(100);
        return webLogs() === logsBefore + 2;
      })()),
    'log requests ' + (webLogs() - logsBefore),
  );
  await sleep(1500);
  check(
    'no extra log streams after a restart',
    webLogs() === logsBefore + 2 && fake.logStreams === 1,
    'log requests ' + (webLogs() - logsBefore) + ', open ' + fake.logStreams,
  );
  await shot('containers-logs');
  await audit('the log viewer');
}

async function theLogsToolsAndFilter(ctx) {
  const lineTexts = `[...document.querySelectorAll('.ctr-log-lines .ctr-line:not(.ctr-line-end)')].filter((l) => !l.hidden).map((l) => l.querySelector('.ctr-line-text').textContent)`;
  const closeAt = await evaluate(
    `(() => { const r = document.querySelector('#topbar [data-page="containers"] .page-back').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`,
  );
  await mouse('mouseMoved', closeAt[0], closeAt[1], { button: 'none' });
  const tipOk = await evaluate(
    `(() => { const n = document.querySelector('#topbar [data-page="containers"] .page-back'), r = n.getBoundingClientRect(); return !n.title && n.dataset.tip === 'Back to Containers' && r.width > 0 && r.left >= 0 && r.right <= innerWidth; })()`,
  );
  await mouse('mouseMoved', 5, 300, { button: 'none' });
  const tools = await evaluate(`(() => { const c = document.querySelector('#topbar [data-page="containers"] .page-back');
    return { filter: document.querySelector('.ctr-log-filter').placeholder, close: c.textContent + ' | ' + c.getAttribute('aria-label'), inside: ${tipOk},
      buttons: [...document.querySelectorAll('.ctr-log-tools button')].map((x) => x.textContent).join(',') }; })()`);
  check(
    'the log viewer has filter, Timestamps, Wrap, Follow, Pause, Copy, Download, Clear, and the back link "Containers"',
    tools.filter === 'Filter log lines' &&
      tools.close === 'Containers | Back to Containers' &&
      tools.inside &&
      tools.buttons === 'Timestamps,Wrap,Follow,Pause,Copy,Download,Clear',
    JSON.stringify(tools),
  );
  await clickOn('.ctr-log-filter');
  await page('Input.insertText', { text: 'HEALTH' });
  await sleep(300);
  const filtered =
    await evaluate(`(() => { const shown = ${lineTexts}; const marks = [...document.querySelectorAll('.ctr-log-lines .ctr-line:not([hidden]) mark')].map((m) => m.textContent);
    return { shown, marks, hidden: document.querySelectorAll('.ctr-log-lines .ctr-line[hidden]').length, count: document.querySelector('.ctr-log-count').textContent }; })()`);
  check(
    'the filter keeps matching lines and highlights the match',
    filtered.shown.length > 0 &&
      filtered.shown.every((t) => /health/i.test(t)) &&
      filtered.hidden >= 3 &&
      filtered.marks.length >= filtered.shown.length &&
      filtered.marks.every((m) => m === 'health') &&
      filtered.count === filtered.shown.length + ' matching lines',
    JSON.stringify(filtered).slice(0, 400),
  );
  await shot('containers-log-filter');
  Object.assign(ctx, { lineTexts });
}

// A filter that matches no line leaves the empty log with the sad slime (the filter is emptied again by the Escape below).
async function aFilterThatMatchesNothing() {
  await page('Input.insertText', { text: 'zzqqxx' });
  check(
    'a log filter with no matching line says so',
    await until(
      `!document.querySelector('.ctr-log-empty').hidden && document.querySelector('.ctr-log-empty').textContent.startsWith('No lines match')`,
      2000,
    ),
    await evaluate(`document.querySelector('.ctr-log-empty').textContent`),
  );
  const logEmptySad = await h.sadSlimes('.ctr-log-empty');
  check('the empty log viewer draws the sad slime, at rest, under the pointer and after a click', logEmptySad.ok, logEmptySad.detail);
}

// Copy copies the whole log, whatever the filter shows.
async function copyingTheLog(ctx) {
  const { base } = ctx;
  await h.cdp.send('Browser.grantPermissions', {
    origin: base.replace(/\/$/, ''),
    permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'],
  });
  await page('Emulation.setFocusEmulationEnabled', { enabled: true });
  check(
    'Copy and Download say they take the whole log',
    await evaluate(
      `(() => { const c = document.querySelector('.ctr-copy'), d = document.querySelector('.ctr-download'); return c.getAttribute('aria-label') === 'Copy the whole log' && c.dataset.tip === 'Copy the whole log' && d.getAttribute('aria-label') === 'Download the whole log' && d.dataset.tip === 'Download the whole log'; })()`,
    ),
  );
  const toolBoxes = () =>
    evaluate(
      `[...document.querySelectorAll('.ctr-log-tools button')].map((b) => { const r = b.getBoundingClientRect(); return Math.round(r.left) + ':' + Math.round(r.width); }).join()`,
    );
  const before33 = await toolBoxes();
  await clickOn('.ctr-copy');
  await need('the word "Copied"', `/^Copied/.test(document.querySelector('.ctr-copy').textContent)`, 8000);
  const atCopied = await toolBoxes();
  const answer = await evaluate(
    `(() => { const c = document.querySelector('.ctr-copy'); return getComputedStyle(c, '::after').content + ' ' + c.getAttribute('aria-label'); })()`,
  );
  check(
    'Copy answers without a button moving or growing',
    atCopied === before33 && answer === '"Copied 3000 lines" Copied 3000 lines',
    JSON.stringify({ before33, atCopied, answer }),
  );
  await shot('containers-log-copied');
  const copied = await evaluate(
    `navigator.clipboard.readText().then((t) => ({ t, word: document.querySelector('.ctr-copy').textContent, note: document.querySelector('.ctr-copy-note').textContent }))`,
  );
  const copiedLines = copied.t.trim().split('\n');
  check(
    'Copy copies the whole log, redacted, not only the lines shown',
    copiedLines.length === 3000 &&
      copiedLines[0].endsWith('  full-log line 000000') &&
      copiedLines[2999].endsWith('  full-log line 002999') &&
      copied.t.includes('[redacted]') &&
      !copied.t.includes('Q7wQ7w') &&
      copied.word === 'Copied 3000 lines' &&
      copied.note === '',
    JSON.stringify({ n: copiedLines.length, word: copied.word, note: copied.note }),
  );
  Object.assign(ctx, { before33 });
}

async function escapeClearsTheFilterFirst() {
  await clickOn('.ctr-log-filter');
  await key('Escape', 'Escape', 27);
  check(
    'Escape in the filter empties it first (the log stays open)',
    await until(
      `document.querySelector('.ctr-log-filter').value === '' && !document.querySelectorAll('.ctr-log-lines .ctr-line[hidden]').length && !document.querySelector('.ctr-log').hidden`,
      2000,
    ),
  );
}

async function pauseResumeAndClear(ctx) {
  const { fake, before33 } = ctx;
  await clickOn('.ctr-pause');
  const pausedAt = await evaluate(`document.querySelectorAll('.ctr-log-lines .ctr-line').length`);
  await sleep(1400);
  const pausedNow = await evaluate(
    `({ n: document.querySelectorAll('.ctr-log-lines .ctr-line').length, btn: document.querySelector('.ctr-pause').textContent, state: document.querySelector('.ctr-log-state').textContent, held: document.getElementById('section-containers').__containers.logModel.held })`,
  );
  check(
    'Pause holds new lines and counts them',
    pausedNow.n === pausedAt &&
      pausedNow.held >= 2 &&
      pausedNow.btn === 'Resume (' + pausedNow.held + ' new)' &&
      pausedNow.state === 'Paused',
    JSON.stringify(pausedNow),
  );
  const atPaused = await evaluate(
    `(() => { const p = document.querySelector('.ctr-pause'); return { boxes: [...document.querySelectorAll('.ctr-log-tools button')].map((b) => { const r = b.getBoundingClientRect(); return Math.round(r.left) + ':' + Math.round(r.width); }).join(), count: getComputedStyle(p, '::after').content, tip: p.title }; })()`,
  );
  check(
    'Pause counts the waiting lines without a button moving or growing',
    atPaused.boxes === before33 && /^"\d+"$/.test(atPaused.count) && /^Resume \(\d+ new\)$/.test(atPaused.tip),
    JSON.stringify({ before33, atPaused }),
  );
  await shot('containers-log-paused');
  await clickOn('.ctr-pause');
  check(
    'Resume shows the held lines and follows again',
    await until(
      `document.querySelectorAll('.ctr-log-lines .ctr-line').length >= ${pausedAt + pausedNow.held} && document.querySelector('.ctr-pause').textContent === 'Pause' && document.querySelector('.ctr-log-state').textContent === 'Following'`,
      2000,
    ),
  );
  // Clear empties the view only; the log goes on.
  const logReqs = fake.count('GET /containers/' + 'a1'.repeat(32) + '/logs');
  await clickOn('.ctr-clear');
  const afterClear = await evaluate(
    `({ n: document.querySelectorAll('.ctr-log-lines .ctr-line').length, empty: document.querySelector('.ctr-log-empty').hidden ? '' : document.querySelector('.ctr-log-empty').textContent, open: document.getElementById('section-containers').__containers.logOpen })`,
  );
  check('Clear empties the view only', afterClear.n === 0 && afterClear.empty === 'Cleared' && afterClear.open, JSON.stringify(afterClear));
  check(
    'after Clear new lines keep coming on the same stream',
    (await until(`document.querySelectorAll('.ctr-log-lines .ctr-line').length >= 2`, 3000)) &&
      fake.count('GET /containers/' + 'a1'.repeat(32) + '/logs') === logReqs &&
      fake.logStreams === 1,
  );
}

// A hidden tab holds no stream; shown again, the streams reopen and the log viewer keeps its state.
async function aHiddenTab(ctx) {
  const { fake } = ctx;
  const emulateVisible = (vis) =>
    evaluate(`(() => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => '${vis ? 'visible' : 'hidden'}' });
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => ${!vis} }); document.dispatchEvent(new Event('visibilitychange')); })()`);
  const ctrState = () =>
    evaluate(
      `(() => { const c = document.getElementById('section-containers').__containers; return { list: c.streamOpen, log: c.logOpen, lines: c.logModel.lines, paused: c.logModel.paused, stick: c.logModel.stick, cleared: !document.querySelector('.ctr-log-empty').hidden && /^Cleared/.test(document.querySelector('.ctr-log-empty').textContent) }; })()`,
    );
  const beforeHide = await ctrState();
  await emulateVisible(false);
  const whileHidden = await ctrState();
  check(
    'a hidden tab closes the containers stream and the log stream',
    beforeHide.list && beforeHide.log && !whileHidden.list && !whileHidden.log,
    JSON.stringify({ beforeHide, whileHidden }),
  );
  await emulateVisible(true);
  check(
    'a shown tab opens the containers stream and the log stream again',
    await until(
      `(() => { const c = document.getElementById('section-containers').__containers; return c.streamOpen && c.logOpen; })()`,
      4000,
    ),
  );
  await sleep(800);
  const afterShow = await ctrState();
  check(
    're-showing the tab keeps the log viewer as it was (lines kept, same stick flag, no replayed tail)',
    afterShow.lines >= beforeHide.lines &&
      afterShow.lines <= beforeHide.lines + 3 &&
      afterShow.stick === beforeHide.stick &&
      afterShow.paused === beforeHide.paused,
    JSON.stringify({ beforeHide, afterShow }),
  );
  fake.burst('a1'.repeat(32), 3);
  check(
    'after re-showing, new log lines keep coming',
    await until(`document.getElementById('section-containers').__containers.logModel.lines >= ${afterShow.lines + 3}`, 3000),
    JSON.stringify({
      afterShow,
      now: await ctrState(),
      streams: fake.logStreams,
      end: await evaluate(`(document.querySelector('.ctr-line-end') || {}).textContent || ''`),
    }),
  );
  h.hidden.length = 0; // the emulated hiding is on purpose
}

// The reader's own scrolling, with a real wheel over the log, waited out.
async function jumpToLatest(ctx) {
  const { fake } = ctx;
  const wheel = async (dy) => {
    const [x, y] = await evaluate(
      `(() => { const r = document.querySelector('.ctr-log-lines').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`,
    );
    await mouse('mouseMoved', x, y, { button: 'none' });
    await mouse('mouseWheel', x, y, { button: 'none', deltaX: 0, deltaY: Math.round(dy) });
    await sleep(500);
  };
  const toMiddle = async () =>
    wheel(
      await evaluate(`(() => { const box = document.querySelector('.ctr-log-lines'); return box.scrollHeight / 2 - box.scrollTop; })()`),
    );
  fake.burst('a1'.repeat(32), 300);
  await need('300 log lines', `document.querySelectorAll('.ctr-log-lines .ctr-line').length >= 300`, 4000);
  const lb = await evaluate(
    `(() => { const r = document.querySelector('.ctr-log-lines').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`,
  );
  await mouse('mouseMoved', lb[0], lb[1], { button: 'none' });
  await mouse('mouseWheel', lb[0], lb[1], { button: 'none', deltaX: 0, deltaY: -1500 });
  check(
    'scrolled up: "Jump to latest" appears and the view stays put',
    (await until(`!document.querySelector('.ctr-jump').hidden`, 2000)) &&
      (await until(
        `/^Jump to latest · \\d+ new$/.test(document.querySelector('.ctr-jump').textContent) && (() => { const l = document.querySelector('.ctr-log-lines'); return l.scrollHeight - l.scrollTop - l.clientHeight > 200; })()`,
        3000,
      )),
    await evaluate(`document.querySelector('.ctr-jump').textContent`),
  );
  await shot('containers-log-jump');
  await clickOn('.ctr-jump');
  check(
    '"Jump to latest" goes back to the newest line and hides',
    await until(
      `document.querySelector('.ctr-jump').hidden && (() => { const l = document.querySelector('.ctr-log-lines'); return l.scrollHeight - l.scrollTop - l.clientHeight < 30; })()`,
      2000,
    ),
  );
  Object.assign(ctx, { wheel, toMiddle });
}

// The page keeps the last 2000 lines.
async function onlyTheLastLinesKept(ctx) {
  const { fake, lineTexts, toMiddle } = ctx;
  fake.burst('a1'.repeat(32), 2600);
  check(
    'the page keeps the last 2000 lines',
    await until(
      `(() => { const t = ${lineTexts}; return t.length === 2000 && t.includes('burst line 2600 of 2600') && !t.includes('burst line 1 of 2600') && document.getElementById('section-containers').__containers.logModel.lines === 2000; })()`,
      8000,
    ),
    String(await evaluate(`${lineTexts}.length`)),
  );
  await sleep(900);
  check(
    'still 2000 lines while more arrive',
    await evaluate(`${lineTexts}.length === 2000 && document.querySelectorAll('.ctr-log-lines .ctr-line').length === 2000`),
  );
  // A reader scrolled up stays where they are, the selection too, while 500
  // lines come at once. Scroll anchoring is off here: not every web view has it.
  const reading = `(() => { const box = document.querySelector('.ctr-log-lines'), li = window.__read; const s = String(getSelection());
    return { top: li.isConnected ? li.getBoundingClientRect().top : null, sel: s, n: box.querySelectorAll('.ctr-line').length }; })()`;
  await evaluate(`document.querySelector('.ctr-log-lines').style.overflowAnchor = 'none'`);
  await toMiddle();
  await need('the reader to be scrolled up', `!document.querySelector('.ctr-jump').hidden`, 2000);
  await evaluate(`(() => { const box = document.querySelector('.ctr-log-lines'), top = box.getBoundingClientRect().top;
    window.__read = [...box.querySelectorAll('.ctr-line')].find((l) => l.getBoundingClientRect().top > top + 100);
    getSelection().selectAllChildren(window.__read.querySelector('.ctr-line-text')); })()`);
  const before500 = await evaluate(reading);
  fake.burst('a1'.repeat(32), 500);
  await need('the 500 lines', `document.getElementById('section-containers').__containers.logModel.lines >= 2500`, 6000);
  await sleep(600);
  const after500 = await evaluate(reading);
  check(
    'a reader scrolled up stays exactly there, with the selection, while 500 lines come',
    before500.sel.length > 0 && after500.sel === before500.sel && after500.top !== null && Math.abs(after500.top - before500.top) < 0.5,
    JSON.stringify({ before500, after500 }),
  );
  await clickOn('.ctr-jump');
  check(
    'back at the newest line the page keeps 2000 lines again',
    await until(
      `document.querySelectorAll('.ctr-log-lines .ctr-line').length === 2000 && (() => { const l = document.querySelector('.ctr-log-lines'); return l.scrollHeight - l.scrollTop - l.clientHeight < 30; })()`,
      3000,
    ),
    String(await evaluate(`document.querySelectorAll('.ctr-log-lines .ctr-line').length`)),
  );
  Object.assign(ctx, { reading });
}

// The one bound, for a reader further up: 12000 lines are kept, 10000 of
// them in the page at most, and one mark stands where lines were let go.
async function aFloodWhilePaused(ctx) {
  const { fake, toMiddle, reading } = ctx;
  const model = `document.getElementById('section-containers').__containers.logModel`;
  const lastShown = `[...document.querySelectorAll('.ctr-log-lines .ctr-line')].at(-1).querySelector('.ctr-line-text').textContent`;
  const readHere = async () => {
    await toMiddle();
    await evaluate(`(() => { const box = document.querySelector('.ctr-log-lines'), top = box.getBoundingClientRect().top;
      window.__read = [...box.querySelectorAll('.ctr-line')].find((l) => l.getBoundingClientRect().top > top + 100);
      getSelection().selectAllChildren(window.__read.querySelector('.ctr-line-text')); })()`);
  };
  await readHere();
  await need('the reader to be scrolled up', `!document.querySelector('.ctr-jump').hidden`, 2000);
  await clickOn('.ctr-pause');
  const atPause = await evaluate(reading);
  const lastBefore = await evaluate(lastShown);
  fake.burst('a1'.repeat(32), 13000, 'flood');
  await need('the flood to be counted', `Number(document.querySelector('.ctr-pause').dataset.new) >= 13000`, 30000);
  const flood = await evaluate(`({ ...${model}, gaps: document.querySelectorAll('.ctr-line-gap').length })`);
  check(
    'paused, the log keeps 12000 lines at most and counts every new one',
    flood.lines + flood.held === 12000 && flood.lines === atPause.n && flood.gaps === 0,
    JSON.stringify(flood),
  );
  await clickOn('.ctr-pause');
  const resumed = await evaluate(reading);
  const gap = await evaluate(
    `(() => { const g = [...document.querySelectorAll('.ctr-line-gap')]; const t = (li) => li && li.querySelector('.ctr-line-text').textContent; return { n: g.length, before: g[0] && t(g[0].previousElementSibling), after: g[0] && t(g[0].nextElementSibling), word: g[0] && g[0].textContent }; })()`,
  );
  check(
    'Resume further up: one mark stands where lines were let go, and the reader stays with the selection',
    gap.n === 1 &&
      gap.word === 'Lines not shown' &&
      gap.before === lastBefore &&
      /^flood line \d+ of 13000$/.test(gap.after) &&
      gap.after !== 'flood line 1 of 13000' &&
      resumed.n === 10000 &&
      resumed.sel === atPause.sel &&
      Math.abs(resumed.top - atPause.top) < 0.5,
    JSON.stringify({ gap, lastBefore, atPause, resumed }),
  );
  Object.assign(ctx, { model, readHere, atPause });
}

async function pausingAgainKeepsTheMark(ctx) {
  const { fake, lineTexts, reading, model, atPause } = ctx;
  for (let i = 0; i < 2; i++) {
    await clickOn('.ctr-pause');
    fake.burst('a1'.repeat(32), 1500, 'cycle' + i);
    await need('the lines of the cycle', `Number(document.querySelector('.ctr-pause').dataset.new) >= 1500`, 8000);
    await clickOn('.ctr-pause');
  }
  await sleep(600);
  const cycled = await evaluate(`({ ...${model}, inPage: document.querySelectorAll('.ctr-log-lines .ctr-line').length })`);
  const stayed = await evaluate(reading);
  check(
    'Pause and Resume further up never add to the 10000 in the page or the 12000 kept',
    cycled.inPage === 10000 &&
      cycled.lines + cycled.held <= 12000 &&
      stayed.sel === atPause.sel &&
      Math.abs(stayed.top - atPause.top) < 0.5,
    JSON.stringify({ cycled, stayed }),
  );
  await clickOn('.ctr-jump');
  check(
    'Jump to latest after all that: the newest 2000 lines, nothing waiting',
    await until(
      `${model}.lines === 2000 && ${model}.held === 0 && document.querySelectorAll('.ctr-log-lines .ctr-line').length === 2000 && ${lineTexts}.includes('cycle1 line 1500 of 1500')`,
      3000,
    ),
    JSON.stringify(await evaluate(model)),
  );
  await evaluate(`getSelection().removeAllRanges(); document.querySelector('.ctr-log-lines').style.overflowAnchor = ''`);
}

// Only the reader's hand turns following on or off. A reader further up,
// with far more lines than a followed log keeps, filters for old ones,
// wraps, hides the times and resizes: nothing follows, no line goes.
async function theReadersPlaceThroughChanges(ctx) {
  const { fake, wheel, model } = ctx;
  await wheel(-1500);
  await need('the reader to be scrolled up', `!document.querySelector('.ctr-jump').hidden`, 2000);
  fake.burst('a1'.repeat(32), 6000, 'a long line that wraps ' + 'on and on '.repeat(20));
  await need('the long lines', `${model}.lines >= 8000`, 30000);
  const logNow = () =>
    evaluate(
      `({ stick: ${model}.stick, all: ${model}.lines + ${model}.held, count: document.querySelector('.ctr-log-count').textContent, empty: document.querySelector('.ctr-log-empty').hidden ? '' : document.querySelector('.ctr-log-empty').textContent })`,
    );
  const type = async (text) =>
    evaluate(
      `(() => { const i = document.querySelector('.ctr-log-filter'); i.value = ${JSON.stringify(text)}; i.dispatchEvent(new Event('input')); })()`,
    );
  const steps = [];
  const step = async (name, act) => {
    await act();
    await sleep(500);
    steps.push({ name, ...(await logNow()) });
  };
  const atStart = await logNow();
  await step('a filter for old lines', () => type('cycle1 line 15'));
  await step('wrap off', () => clickOn('.ctr-wrap'));
  await step('wrap on', () => clickOn('.ctr-wrap'));
  await step('times off', () => clickOn('.ctr-time'));
  await step('times on', () => clickOn('.ctr-time'));
  await step('a smaller window', () => h.viewport(1100, 620));
  await step('a taller window', () => h.viewport(1440, 1600));
  await step('new lines', () => fake.burst('a1'.repeat(32), 40, 'later'));
  await step('a filter for nothing', () => type('zzqqxx'));
  await step('no filter', () => type(''));
  await h.viewport(1440, 900);
  check(
    'a filter, wrap, times, a change of size and new lines neither start following nor cut a line',
    steps.every((s) => !s.stick && s.all >= atStart.all),
    JSON.stringify({ atStart, steps }),
  );
  check('the filter counts its matches among all lines kept', steps[0].count === '12 matching lines', JSON.stringify(steps[0]));
  Object.assign(ctx, { logNow, type });
}

async function matchesThatOnlyWait(ctx) {
  const { fake, model, logNow, type } = ctx;
  await clickOn('.ctr-pause');
  fake.burst('a1'.repeat(32), 3, 'unshown');
  await need('the waiting lines', `${model}.held >= 3`, 5000);
  await type('unshown line');
  const waiting = await logNow();
  check(
    'the filter finds lines that wait',
    waiting.count === '3 matching lines' && waiting.empty === '3 matching lines waiting',
    JSON.stringify(waiting),
  );
  await type('');
  await clickOn('.ctr-pause');
}

async function followingThroughChanges(ctx) {
  const { fake, model, type } = ctx;
  await clickOn('.ctr-jump');
  fake.burst('a1'.repeat(32), 60, 'a long line that wraps ' + 'on and on '.repeat(20));
  await sleep(600);
  fake.quiet.add('a1'.repeat(32));
  await clickOn('.ctr-pause');
  const followed = [];
  const stays = async (name, act) => {
    await act();
    await sleep(500);
    followed.push({
      name,
      ...(await evaluate(
        `(() => { const l = document.querySelector('.ctr-log-lines'); return { stick: ${model}.stick, below: Math.round(l.scrollHeight - l.scrollTop - l.clientHeight) }; })()`,
      )),
    });
  };
  await stays('wrap off', () => clickOn('.ctr-wrap'));
  await stays('wrap on', () => clickOn('.ctr-wrap'));
  await stays('times off', () => clickOn('.ctr-time'));
  await stays('times on', () => clickOn('.ctr-time'));
  await stays('a filter', () => type('cycle1 line 15'));
  await stays('no filter', () => type(''));
  await stays('a narrower window', () => h.viewport(700, 900));
  await stays('a taller window', () => h.viewport(1440, 1200));
  // Wider and lower at once: less wraps and the view moves up by itself.
  await stays('a narrow window', () => h.viewport(700, 1200));
  await stays('a wider, lower window', () => h.viewport(1440, 700));
  await stays('the usual window', () => h.viewport(1440, 900));
  check(
    'following stays on through them, at the newest line',
    followed.every((s) => s.stick && s.below < 24),
    JSON.stringify(followed),
  );
  await clickOn('.ctr-pause');
  fake.quiet.delete('a1'.repeat(32));
}

// The hand still does it: the keys and a press held on the log.
async function keysAndTheWheel(ctx) {
  const { wheel, model, logNow } = ctx;
  await evaluate(`document.querySelector('.ctr-log-lines').focus()`);
  await key('PageUp', 'PageUp', 33);
  check('a key that scrolls up stops following', await until(`!${model}.stick`, 3000), JSON.stringify(await logNow()));
  await key('End', 'End', 35);
  check('a key that scrolls to the end follows again', await until(`${model}.stick`, 3000), JSON.stringify(await logNow()));
  await wheel(-600);
  check('the wheel up stops following', await evaluate(`!${model}.stick`));
  await wheel(100000);
  check('the wheel to the end follows again', await until(`${model}.stick`, 3000), JSON.stringify(await logNow()));
}

// So does a finger, which is followed by its touches and no pointer.
async function aFinger(ctx) {
  const { model, logNow } = ctx;
  const touch = fingers(h);
  const touching = (on) => page('Emulation.setTouchEmulationEnabled', { enabled: on, maxTouchPoints: 5 });
  const inLog = (at) =>
    evaluate(
      `(() => { const r = document.querySelector('.ctr-log-lines').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height * ${at}]; })()`,
    );
  const drag = async (from, to) => {
    await touch.down(0, ...(await inLog(from)));
    await touch.move({ 0: await inLog(to) });
    await touch.up();
    await sleep(600);
  };
  await touching(true);
  await sleep(500);
  await drag(0.2, 0.9);
  check('a finger that scrolls up stops following', await until(`!${model}.stick`, 3000), JSON.stringify(await logNow()));
  for (let i = 0; i < 15 && !(await evaluate(`${model}.stick`)); i++) await drag(0.9, 0.1);
  check('a finger that scrolls back to the newest line follows again', await until(`${model}.stick`, 3000), JSON.stringify(await logNow()));
  await touching(false);
  // Paused, nothing new is drawn: only the box changes under the finger.
  await clickOn('.ctr-pause');
  await touching(true);
  await touch.down(0, ...(await inLog(0.5)));
  await h.viewport(1440, 700);
  await sleep(500);
  const rested = await evaluate(
    `(() => { const l = document.querySelector('.ctr-log-lines'); return { stick: ${model}.stick, below: Math.round(l.scrollHeight - l.scrollTop - l.clientHeight) }; })()`,
  );
  check('a change of size does not move the log under a resting finger', rested.stick && rested.below > 24, JSON.stringify(rested));
  await touch.up();
  check(
    '...and once it is lifted, a followed log is at its newest line again',
    await until(
      `(() => { const l = document.querySelector('.ctr-log-lines'); return ${model}.stick && l.scrollHeight - l.scrollTop - l.clientHeight < 2; })()`,
      1000,
    ),
    JSON.stringify(await logNow()),
  );
  await touching(false);
  await h.viewport(1440, 900);
  await sleep(500);
  await clickOn('.ctr-pause');
  // The scroll bar and a drag of a selection: the log moves while the button
  // is held. (Paused for a scroll set by the script, which a line that
  // arrives before its event would undo.)
  await clickOn('.ctr-pause');
}

async function theScrollBarAndADrag(ctx) {
  const { fake, model, logNow } = ctx;
  const held = await evaluate(
    `(() => { const r = document.querySelector('.ctr-log-lines').getBoundingClientRect(); return [r.left + 20, r.top + 20]; })()`,
  );
  await mouse('mousePressed', held[0], held[1]);
  await sleep(600);
  await evaluate(`document.querySelector('.ctr-log-lines').scrollTop -= 500`);
  const heldUp = await until(`!${model}.stick`, 3000);
  await mouse('mouseReleased', held[0], held[1]);
  await sleep(600);
  await evaluate(`getSelection().removeAllRanges()`);
  check('a scroll with the pointer held on the log is the reader', heldUp, JSON.stringify(await logNow()));
  await clickOn('.ctr-pause');
  await clickOn('.ctr-jump');
  // A web view may tell no pointer event for its scroll bar: the view is
  // moved up from outside the page, with no hand on the log.
  await sleep(600);
  await clickOn('.ctr-pause');
  await evaluate(`document.querySelector('.ctr-log-lines').scrollTop -= 500`);
  const dragged = await until(`!${model}.stick`, 3000);
  await clickOn('.ctr-pause');
  const place = () => evaluate(`Math.round(document.querySelector('.ctr-log-lines').scrollTop)`);
  const draggedTo = await place();
  fake.burst('a1'.repeat(32), 20, 'after the drag');
  await sleep(700);
  check(
    'a scroll up that the page did not make stops following, without a pointer event',
    dragged && (await place()) === draggedTo,
    JSON.stringify({ dragged, draggedTo, now: await place() }),
  );
  // And down to the end again, in one step, after the lines that came.
  await evaluate(`document.querySelector('.ctr-log-lines').scrollTop = 1e7`);
  check(
    'a scroll to the end that the page did not make follows again',
    await until(`${model}.stick`, 3000),
    JSON.stringify(await logNow()),
  );
}

// Turned off at the newest line (paused, so it stays the newest): what the
// page does to the lines moves the view and does not turn it on.
async function followTurnedOff(ctx) {
  const { fake, model, type } = ctx;
  await clickOn('.ctr-pause');
  await clickOn('.ctr-follow');
  const turnedOff = [];
  for (const act of [
    () => clickOn('.ctr-wrap'),
    () => clickOn('.ctr-wrap'),
    () => clickOn('.ctr-time'),
    () => clickOn('.ctr-time'),
    () => type('line 1'),
    () => type(''),
    () => h.viewport(700, 900),
    () => h.viewport(1440, 1200),
    () => h.viewport(700, 1200),
    () => h.viewport(1440, 700),
    () => h.viewport(1440, 900),
  ]) {
    await act();
    await sleep(500);
    turnedOff.push(await evaluate(`${model}.stick`));
  }
  check(
    'following turned off at the newest line stays off through a filter, wrap, times and sizes',
    turnedOff.every((s) => !s),
    JSON.stringify(turnedOff),
  );
  await clickOn('.ctr-pause');
  await clickOn('.ctr-jump');
  await clickOn('#topbar [data-page="containers"] .page-back');
  check(
    'closing the log ends its stream',
    (await until(`location.hash === '#/containers' && document.querySelector('.ctr-log').hidden`, 3000)) &&
      (await (async () => {
        for (let i = 0; i < 30 && fake.logStreams > 0; i++) await sleep(100);
        return fake.logStreams === 0;
      })()),
    'open log streams: ' + fake.logStreams,
  );
}

// The server goes away and comes back: the followed log goes on. A log
// that holds only what is written here, so every line is accounted for.
async function theOutageHelpers(ctx) {
  const { fake, bin, cfgPath, base, problems } = ctx;
  const quietId = 'c3'.repeat(32);
  fake.quiet.add(quietId);
  fake.history.set(quietId, []);
  await pickAction(ID.queue, 'logs');
  await need(
    'the empty log',
    `!document.querySelector('.ctr-log').hidden && !document.querySelector('.ctr-log-empty').hidden && document.querySelector('.ctr-log-empty').textContent.startsWith('Waiting')`,
    4000,
  );
  const port = Number(new URL(base).port);
  const problemsBefore = problems.length;
  const logState = `document.querySelector('.ctr-log-state').textContent`;
  const following = `${logState} === 'Following' && !document.querySelector('.ctr-line-end')`;
  // What stands in the log, top to bottom.
  const logRows = `[...document.querySelectorAll('.ctr-log-lines > li')].filter((li) => getComputedStyle(li).display !== 'none').map((li) => li.classList.contains('ctr-line-gap') ? '<missing>' : li.classList.contains('ctr-line-end') ? '<' + li.textContent + '>' : li.querySelector('.ctr-line-text').textContent)`;
  const outage = async (meanwhile = () => {}, then = following) => {
    await h.stopChild(ctx.server);
    await need('the log to break off', `${logState} === 'Ended'`, 8000);
    meanwhile();
    ({ proc: ctx.server } = await startProgram(bin, cfgPath, [], port));
    const ok = await until(then, 20000);
    // The next outage must cut a stream that stands: the runtime has its
    // request and the server has had the answer.
    for (let i = 0; i < 100 && then === following && !fake.logStreams; i++) await sleep(100);
    await sleep(400);
    return ok;
  };
  const holds = async (name, want) => {
    const ok = await until(`JSON.stringify(${logRows}) === ${JSON.stringify(JSON.stringify(want))}`, 5000);
    await sleep(700); // a later part of a tail would show by now
    const got = await evaluate(logRows);
    check(
      name,
      ok && JSON.stringify(got) === JSON.stringify(want),
      JSON.stringify({ n: got.length, want: want.length, got: got.length > 12 ? [...got.slice(0, 6), '…', ...got.slice(-6)] : got }),
    );
  };
  Object.assign(ctx, { quietId, port, problemsBefore, logState, logRows, outage, holds });
}

async function anEmptyLogThroughOutages(ctx) {
  const { outage } = ctx;
  const empties = [];
  for (let i = 0; i < 4; i++) empties.push(await outage());
  check('an empty log stays followed however often the server is away', empties.every(Boolean), JSON.stringify(empties));
}

// A server that stops while the log is still opening has not ended it.
async function aServerThatStopsAndStartsAgain(ctx) {
  const { fake, bin, cfgPath, port, logState, logRows, outage } = ctx;
  await h.stopChild(ctx.server);
  await need('the log to break off', `${logState} === 'Ended'`, 8000);
  const heldBefore = fake.heldLogs;
  fake.holdLogs = true;
  ({ proc: ctx.server } = await startProgram(bin, cfgPath, [], port));
  for (let i = 0; i < 200 && fake.heldLogs === heldBefore; i++) await sleep(100);
  fake.holdLogs = false;
  const reopened = fake.heldLogs > heldBefore && (await outage());
  check(
    'a log still opening when the server stops goes on when the server is back',
    reopened,
    JSON.stringify({ held: fake.heldLogs - heldBefore, rows: await evaluate(logRows) }),
  );
}

// Lines of one instant, and a time whose text sorts before an earlier one.
async function linesWrittenWhileAway(ctx) {
  const { fake, quietId, outage, holds } = ctx;
  const second = new Date(Date.now() + 3000).toISOString().slice(0, 19);
  const at = (frac, text) => ({ text, stamp: second + '.' + frac + 'Z' });
  fake.write(quietId, [at('500000000', 'half a second'), at('500000000', 'twin one')]);
  await holds('the first lines of an empty log appear', ['half a second', 'twin one']);
  const expected = ['half a second', 'twin one', 'twin two', 'a moment later'];
  await outage(() => fake.write(quietId, [at('500000000', 'twin two'), at('510000000', 'a moment later')]));
  await holds('lines written while the server was away follow on: same instant, shorter time text, each once', expected);
  fake.slowTail = 600;
  await outage(() => fake.write(quietId, [at('600000000', 'slow one'), at('700000000', 'slow two')]));
  expected.push('slow one', 'slow two');
  await holds('a tail that arrives in two parts shows no line twice', expected);
  fake.slowTail = 0;
  Object.assign(ctx, { expected });
}

async function moreThanTheServerReplays(ctx) {
  const { fake, wheel, reading, model, readHere, quietId, outage, holds, expected } = ctx;
  const live = Array.from({ length: 100 }, (_, i) => 'live line ' + (i + 1) + ' of 100');
  fake.write(quietId, live);
  expected.push(...live);
  await need('the live lines', `${model}.lines === ${expected.length}`, 5000);
  await evaluate(`document.querySelector('.ctr-log-lines').style.overflowAnchor = 'none'`);
  await readHere();
  await need('the reader to be scrolled up', `!document.querySelector('.ctr-jump').hidden`, 2000);
  const beforeAway = await evaluate(reading);
  const back = await outage(() => fake.burst(quietId, 500, 'away'));
  const replayed = Array.from({ length: 200 }, (_, i) => 'away line ' + (i + 301) + ' of 500');
  expected.push('<missing>', ...replayed);
  await holds('more lines than the server replays: one mark at that place, then the newest 200', expected);
  const afterAway = await evaluate(reading);
  check(
    'the reader further up stays exactly there, with the selection, over the outage',
    back &&
      afterAway.sel === beforeAway.sel &&
      beforeAway.sel.length > 0 &&
      Math.abs(afterAway.top - beforeAway.top) < 0.5 &&
      (await evaluate(`document.querySelector('.ctr-jump').textContent === 'Jump to latest · 200 new'`)),
    JSON.stringify({ beforeAway, afterAway }),
  );
  await clickOn('.ctr-jump');
  await evaluate(`getSelection().removeAllRanges(); document.querySelector('.ctr-log-lines').style.overflowAnchor = ''`);
  await wheel(
    await evaluate(
      `(() => { const box = document.querySelector('.ctr-log-lines').getBoundingClientRect(), g = document.querySelector('.ctr-line-gap').getBoundingClientRect(); return g.top - box.top - box.height / 2; })()`,
    ),
  );
  await shot('containers-log-missing');
  await clickOn('.ctr-jump');
}

// The edge of what the tail of a stream opened again brings.
async function exactlyWhatIsReplayedAndOneMore(ctx) {
  const { fake, quietId, logRows, outage, holds, expected } = ctx;
  const numbered = (word, from, to) => Array.from({ length: to - from + 1 }, (_, i) => word + ' line ' + (from + i) + ' of ' + to);
  await outage(() => fake.burst(quietId, 200, 'exact'));
  expected.push(...numbered('exact', 1, 200));
  await holds('exactly as many new lines as are replayed: all of them and no mark', expected);
  await outage(() => fake.burst(quietId, 201, 'over'));
  expected.push('<missing>', ...numbered('over', 2, 201));
  await holds('one new line more than that: one mark where it is left out', expected);
  // A container that stopped while the server was away: its last lines and its real ending.
  const ending = '<The log ended: the container stopped.>';
  await outage(
    () => {
      fake.write(quietId, ['last words']);
      Object.assign(/** @type {Found} */ (fake.find(quietId)), { State: 'exited', Status: 'Exited (1) 1 second ago' });
    },
    `(${logRows}).at(-1) === ${JSON.stringify(ending)}`,
  );
  expected.push('last words', ending);
  await holds('a container that stopped while the server was away shows its last lines and ending', expected);
}

// The outages provoked refused connections: those entries go, no other.
async function theQueueRunsAgain(ctx) {
  const { fake, problems, quietId, problemsBefore } = ctx;
  problems.splice(
    problemsBefore,
    Infinity,
    ...problems.slice(problemsBefore).filter((t) => !/net::ERR_(CONNECTION_REFUSED|INCOMPLETE_CHUNKED_ENCODING)/.test(t)),
  );
  await clickOn('#topbar [data-page="containers"] .page-back');
  await need('the log to close', `document.querySelector('.ctr-log').hidden`, 3000);
  Object.assign(/** @type {Found} */ (fake.find(quietId)), { State: 'running', Status: 'Up 1 second' });
  fake.quiet.delete(quietId);
  fake.history.delete(quietId);
  await need('the queue to run again', `${row(ID.queue)}.dataset.state === 'running'`, 8000);
}

// A log that cannot be read while the list stays connected: opened, tried
// three times more as the list is read again, then left as it is.
async function aLogThatCannotBeRead(ctx) {
  const { fake, problems } = ctx;
  let logAsks = 0;
  h.cdp.on((m) => {
    if (m.sessionId === h.session && m.method === 'Network.requestWillBeSent' && /\/logs(\?|$)/.test(m.params.request.url)) logAsks++;
  });
  const problemsBlocked = problems.length;
  await page('Network.enable');
  await page('Network.setBlockedURLs', { urls: ['*/logs*'] });
  await pickAction(ID.web, 'logs');
  await need('the log to fail', `document.querySelector('.ctr-log-state').textContent === 'Ended'`, 4000);
  const image = /** @type {Found} */ (fake.find('b2'.repeat(32))).Image;
  let tag = 20;
  const sixReads = async () => {
    let pushes = 0;
    for (let i = 1; i <= 6; i++) {
      /** @type {Found} */ (fake.find('b2'.repeat(32))).Image = 'invented/db:' + ++tag;
      if (await until(`${row(ID.db)}.textContent.includes('db:${tag}')`, 8000)) pushes++;
      await sleep(300);
    }
    return pushes;
  };
  const pushes = await sixReads();
  check(
    'a log that keeps failing is tried three times more, however often the list is read',
    pushes === 6 && logAsks === 4,
    JSON.stringify({ pushes, logAsks }),
  );
  await page('Network.setBlockedURLs', { urls: [] });
  await page('Network.disable');
  problems.splice(problemsBlocked, Infinity, ...problems.slice(problemsBlocked).filter((t) => !/net::ERR_BLOCKED_BY_CLIENT/.test(t)));
  await clickOn('#topbar [data-page="containers"] .page-back');
  await need('the log to close', `document.querySelector('.ctr-log').hidden`, 3000);
  Object.assign(ctx, { image, sixReads });
}

async function aLogThatBringsTheSameLines(ctx) {
  const { fake, image, sixReads } = ctx;
  let answers = 0;
  const old =
    'event: lines\ndata: ' +
    JSON.stringify({ lines: [{ t: '2026-01-02T03:04:05.000000001Z', s: 'stdout', text: 'the same line' }] }) +
    '\n\n';
  h.cdp.on((m) => {
    if (m.sessionId !== h.session || m.method !== 'Fetch.requestPaused') return;
    answers++;
    page('Fetch.fulfillRequest', {
      requestId: m.params.requestId,
      responseCode: 200,
      responseHeaders: [{ name: 'Content-Type', value: 'text/event-stream' }],
      body: Buffer.from(old).toString('base64'),
    }).catch(() => {});
  });
  await page('Fetch.enable', { patterns: [{ urlPattern: '*/logs*' }] });
  await pickAction(ID.web, 'logs');
  await need('the log to break off', `document.querySelector('.ctr-log-state').textContent === 'Ended'`, 4000);
  const oldReads = await sixReads();
  check(
    'a log that brings only old lines before it breaks is tried three times more',
    oldReads === 6 && answers === 4,
    JSON.stringify({ oldReads, answers }),
  );
  await page('Fetch.disable');
  /** @type {Found} */ (fake.find('b2'.repeat(32))).Image = image;
  await clickOn('#topbar [data-page="containers"] .page-back');
  await need('the log to close', `document.querySelector('.ctr-log').hidden`, 3000);
}

async function timesWrapAndFollow() {
  await pickAction(ID.web, 'logs');
  await need(
    'the log with its lines',
    `!document.querySelector('.ctr-log').hidden && document.querySelectorAll('.ctr-line').length >= 3`,
    4000,
  );
  await clickOn('.ctr-time');
  check(
    'Timestamps toggle hides the times (and remembers it)',
    await until(
      `document.querySelector('.ctr-log-lines').classList.contains('no-time') && document.querySelector('.ctr-time').getAttribute('aria-pressed') === 'false' && getComputedStyle(document.querySelector('.ctr-line-time')).display === 'none'`,
      2000,
    ),
  );
  await clickOn('.ctr-time');
  await clickOn('.ctr-wrap');
  check(
    'Wrap toggle switches long lines to scrolling',
    await until(
      `document.querySelector('.ctr-log-lines').classList.contains('is-nowrap') && getComputedStyle(document.querySelector('.ctr-line-text')).whiteSpace === 'pre'`,
      2000,
    ),
  );
  await clickOn('.ctr-wrap');
  check(
    'lines are numbered from 1 by their own number',
    await evaluate(
      `[...document.querySelectorAll('.ctr-line[data-n]')].slice(0, 3).map((l) => l.dataset.n).join(',') === '1,2,3' && getComputedStyle(document.querySelector('.ctr-line'), '::before').content.includes('1')`,
    ),
  );
  await clickOn('.ctr-follow');
  check(
    'Follow off stops keeping the newest line in view',
    await until(`document.querySelector('.ctr-follow').getAttribute('aria-pressed') === 'false'`, 2000),
  );
  await clickOn('.ctr-follow');
  check('Follow on again', await until(`document.querySelector('.ctr-follow').getAttribute('aria-pressed') === 'true'`, 2000));
}

async function downloadingTheLog() {
  const dlDir = path.join(h.work, 'downloads');
  mkdirSync(dlDir, { recursive: true });
  await h.cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dlDir });
  await clickOn('.ctr-download');
  let dlFile = '';
  for (let i = 0; i < 80 && !dlFile; i++) {
    await sleep(100);
    dlFile = readdirSync(dlDir).find((f) => f.endsWith('.log')) || '';
  }
  const dl = dlFile ? readFileSync(path.join(dlDir, dlFile), 'utf8') : '';
  const dlLines = dl.trim().split('\n');
  check(
    'Download saves <container>-<YYYYMMDD-HHMMSS>.log with the whole log in full',
    /^web-frontend-\d{8}-\d{6}\.log$/.test(dlFile) &&
      dlLines.length === 3000 &&
      dlLines.every((l, i) => (i === 7 ? l.includes('[redacted]') : l.endsWith('  full-log line ' + String(i).padStart(6, '0')))) &&
      !dl.includes('Q7wQ7w'),
    JSON.stringify({ dlFile, n: dlLines.length }),
  );
}

// The big log (a stopped container too): Copy takes the newest 5 MB and says so.
async function copyingABigLog() {
  await clickOn('#topbar [data-page="containers"] .page-back');
  await need('the log to close', `document.querySelector('.ctr-log').hidden`, 3000);
  await pickAction(ID.db, 'logs');
  await need('the log to open', `!document.querySelector('.ctr-log').hidden`, 4000);
  await need('the Copy button to be ready', `document.querySelector('.ctr-copy').textContent === 'Copy'`, 4000);
  await clickOn('.ctr-copy');
  await need('the word "Copied"', `/^Copied/.test(document.querySelector('.ctr-copy').textContent)`, 20000);
  const big = await evaluate(
    `navigator.clipboard.readText().then((t) => ({ word: document.querySelector('.ctr-copy').textContent, len: t.length, first: t.split('\\n')[0], last: t.trimEnd().split('\\n').pop(), note: document.querySelector('.ctr-copy-note').textContent }))`,
  );
  check(
    'above 5 MB Copy takes the newest 5 MB (whole lines, ending at the last) and says so',
    big.len <= 5 * 1024 * 1024 &&
      big.len > 4.5 * 1024 * 1024 &&
      /^2026-01-02T\S+ {2}.*full-log line \d{6}/.test(big.first) &&
      big.last.includes('full-log line 059999') &&
      big.note === 'Copied the newest 5 MB; Download has the whole log',
    JSON.stringify(big).slice(0, 300),
  );
}

// The drag handle between the list and the log: 20% to 40%, 28% by default.
async function theSplitHandleAtRest(ctx) {
  const splitInfo = () =>
    evaluate(
      `(() => { const h = document.querySelector('.ctr-handle'), sp = document.querySelector('.ctr-split'), sd = document.querySelector('.ctr-side'); const hr = h.getBoundingClientRect(); return { now: Number(h.getAttribute('aria-valuenow')), min: h.getAttribute('aria-valuemin'), max: h.getAttribute('aria-valuemax'), role: h.getAttribute('role'), pct: sd.getBoundingClientRect().width / sp.getBoundingClientRect().width * 100, side: sd.getBoundingClientRect().width, x: hr.left + hr.width / 2, y: hr.top + hr.height / 2, shown: hr.width > 0, stored: localStorage.getItem('agent-monitor.containers.split') }; })()`,
    );
  const dragTo = async (x) => {
    const h = await splitInfo();
    await mouse('mouseMoved', h.x, h.y, { button: 'none' });
    await mouse('mousePressed', h.x, h.y);
    await mouse('mouseMoved', (h.x + x) / 2, h.y, { buttons: 1 });
    await mouse('mouseMoved', x, h.y, { buttons: 1 });
    await mouse('mouseReleased', x, h.y);
    await sleep(120);
    return splitInfo();
  };
  const alignment = () =>
    evaluate(`(() => { const rows = [...document.querySelectorAll('.ctr-row')]; const left = (sel) => [...new Set(rows.map((r) => { const n = r.querySelector(sel); return n ? Math.round(n.getBoundingClientRect().left * 2) / 2 : null; }).filter((v) => v !== null))];
    const names = [...document.querySelectorAll('.ctr-name')]; const nums = [...document.querySelectorAll('.ctr-cpu:not(.is-off), .ctr-mem:not(.is-off)')];
    return { rows: rows.length, cpu: left('.ctr-cpu'), mem: left('.ctr-mem'), menu: left('.ctr-menu'), nameOver: names.filter((n) => n.getBoundingClientRect().right > n.closest('.ctr-row').getBoundingClientRect().right + 0.5).length, numWrap: nums.filter((n) => n.getBoundingClientRect().height > 40 || n.scrollWidth > n.clientWidth + 1).length, ell: names.every((n) => getComputedStyle(n).textOverflow === 'ellipsis'), rowOver: rows.filter((r) => r.scrollWidth > r.clientWidth + 1).length }; })()`);
  ctx.sp = await splitInfo();
  check(
    "split handle: a separator with aria-valuenow/min/max, visible, today's 400 px (29% here) by default",
    ctx.sp.shown &&
      ctx.sp.role === 'separator' &&
      ctx.sp.min === '20' &&
      ctx.sp.max === '40' &&
      ctx.sp.now >= 28 &&
      Math.abs(ctx.sp.side - 400) < 2 &&
      Math.abs(ctx.sp.pct - ctx.sp.now) < 1.5,
    JSON.stringify(ctx.sp),
  );
  Object.assign(ctx, { splitInfo, dragTo, alignment });
}

async function draggingTheSplit(ctx) {
  const { splitInfo, dragTo } = ctx;
  ctx.sp = await dragTo(40);
  check(
    'split handle: dragging far left clamps at 20%',
    (ctx.sp.now === 20 && Math.abs(ctx.sp.pct - 20) < 1.5) || (ctx.sp.now === 20 && ctx.sp.side >= 299),
    JSON.stringify(ctx.sp),
  );
  ctx.sp = await dragTo(1460);
  check('split handle: dragging far right clamps at 40%', ctx.sp.now === 40 && Math.abs(ctx.sp.pct - 40) < 1.5, JSON.stringify(ctx.sp));
  // A web view that comes late to the release tells it as a mouseup without a pointerup.
  await mouse('mouseMoved', ctx.sp.x, ctx.sp.y, { button: 'none' });
  await mouse('mousePressed', ctx.sp.x, ctx.sp.y);
  await mouse('mouseMoved', ctx.sp.x - 60, ctx.sp.y, { buttons: 1 });
  await evaluate(`addEventListener('pointerup', (e) => e.stopImmediatePropagation(), { capture: true, once: true })`);
  await mouse('mouseReleased', ctx.sp.x - 60, ctx.sp.y);
  const ended = await splitInfo();
  await mouse('mouseMoved', ctx.sp.x - 200, ctx.sp.y, { button: 'none' });
  await sleep(120);
  ctx.sp = await splitInfo();
  check(
    'split handle: a release told without a pointerup ends the drag, and the width is kept',
    ctx.sp.now === ended.now &&
      ctx.sp.now < 40 &&
      ctx.sp.stored === String(ctx.sp.now) &&
      !(await evaluate(`document.querySelector('.ctr-handle').classList.contains('is-drag')`)),
    JSON.stringify([ended, ctx.sp]),
  );
}

// A context menu (of a Control-press) takes the release: the list does not follow the pointer from then on.
async function aContextMenuEndsTheDrag(ctx) {
  const { splitInfo } = ctx;
  await mouse('mouseMoved', ctx.sp.x, ctx.sp.y, { button: 'none' });
  await mouse('mousePressed', ctx.sp.x, ctx.sp.y, { modifiers: 2 });
  await evaluate(
    `document.querySelector('.ctr-handle').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })), 1`,
  );
  await mouse('mouseMoved', ctx.sp.x + 60, ctx.sp.y, { buttons: 1 });
  await mouse('mouseMoved', ctx.sp.x + 90, ctx.sp.y, { button: 'none' });
  await sleep(120);
  const menued = await splitInfo();
  check(
    'split handle: a context menu ends the drag',
    menued.now === ctx.sp.now && !(await evaluate(`document.querySelector('.ctr-handle').classList.contains('is-drag')`)),
    JSON.stringify([ctx.sp, menued]),
  );
  await mouse('mouseReleased', ctx.sp.x + 90, ctx.sp.y);
}

const columnsAligned = (sp, pct, a) =>
  sp.now === pct &&
  a.rows >= 3 &&
  a.cpu.length === 1 &&
  a.mem.length === 1 &&
  a.menu.length === 1 &&
  a.nameOver === 0 &&
  a.numWrap === 0 &&
  a.ell &&
  a.rowOver === 0;

async function theSplitAtEachWidth(ctx) {
  const { splitInfo, alignment } = ctx;
  for (const [pct, name] of [
    [20, '20%'],
    [28, '28%'],
    [40, '40%'],
  ]) {
    await evaluate(`document.querySelector('.ctr-handle').focus()`);
    await key(pct === 40 ? 'End' : 'Home', pct === 40 ? 'End' : 'Home', pct === 40 ? 35 : 36);
    if (pct === 28) for (let i = 0; i < 4; i++) await key('ArrowRight', 'ArrowRight', 39);
    const a = await alignment();
    ctx.sp = await splitInfo();
    check(
      'split ' + name + ': the list columns stay aligned (one left edge for CPU, memory and "..."), names ellipsize, numbers never wrap',
      columnsAligned(ctx.sp, pct, a),
      JSON.stringify({ sp: ctx.sp.now, a }),
    );
    await audit('containers list at ' + name);
  }
}

async function theSplitByKeys(ctx) {
  const { splitInfo } = ctx;
  await evaluate(`document.querySelector('.ctr-handle').focus()`);
  await key('Home', 'Home', 36);
  await key('ArrowRight', 'ArrowRight', 39);
  ctx.sp = await splitInfo();
  check('split handle: Home goes to 20%, ArrowRight steps 2%', ctx.sp.now === 22, JSON.stringify(ctx.sp));
  await key('End', 'End', 35);
  await key('ArrowLeft', 'ArrowLeft', 37);
  ctx.sp = await splitInfo();
  check('split handle: End goes to 40%, ArrowLeft steps 2% (no key goes past the limits)', ctx.sp.now === 38, JSON.stringify(ctx.sp));
  await key('ArrowRight', 'ArrowRight', 39);
  await key('ArrowRight', 'ArrowRight', 39);
  await key('ArrowRight', 'ArrowRight', 39);
  ctx.sp = await splitInfo();
  check('split handle: stops at 40%', ctx.sp.now === 40, JSON.stringify(ctx.sp));
  await key('ArrowLeft', 'ArrowLeft', 37);
  await key('ArrowLeft', 'ArrowLeft', 37);
  await key('ArrowLeft', 'ArrowLeft', 37);
  ctx.sp = await splitInfo();
  const kept = ctx.sp.now;
  Object.assign(ctx, { kept });
}

async function theSplitKeptAndReset(ctx) {
  const { base, splitInfo, kept } = ctx;
  await page('Page.navigate', { url: base + '#/containers' });
  await sleep(300);
  await page('Page.reload', {});
  await need('the rows after the reload', `document.querySelectorAll('.ctr-row').length >= 3`, 15000);
  await pickAction(ID.db, 'logs');
  await need('the log to open', `!document.querySelector('.ctr-log').hidden`, 4000);
  ctx.sp = await splitInfo();
  check(
    'split handle: the width is remembered after a reload',
    kept === 34 && ctx.sp.now === 34 && ctx.sp.stored === '34',
    JSON.stringify({ kept, sp: ctx.sp }),
  );
  await mouse('mouseMoved', ctx.sp.x, ctx.sp.y, { button: 'none' });
  await mouse('mousePressed', ctx.sp.x, ctx.sp.y);
  await mouse('mouseReleased', ctx.sp.x, ctx.sp.y);
  await mouse('mousePressed', ctx.sp.x, ctx.sp.y, { clickCount: 2 });
  await mouse('mouseReleased', ctx.sp.x, ctx.sp.y, { clickCount: 2 });
  await sleep(150);
  ctx.sp = await splitInfo();
  check(
    'split handle: a double click resets to the default',
    Math.abs(ctx.sp.now - ctx.sp.pct) < 0.6 && Math.abs(ctx.sp.side - 400) < 2,
    JSON.stringify(ctx.sp),
  );
  await viewport(800, 900);
  await sleep(200);
  check(
    'split handle: hidden when the panels stack (narrow view)',
    await evaluate(`document.querySelector('.ctr-handle').getBoundingClientRect().width === 0`),
  );
  await viewport(1470, 900);
  await sleep(200);
}

// Line 2 of a row (image · uptime · links): the whole row width, the image gives way first, separators only between items.
async function theRowsSecondLine(ctx) {
  const metaCheck = (twoLine) =>
    evaluate(`(() => { const bad = []; const two = ${twoLine};
    for (const r of document.querySelectorAll('.ctr-row')) {
      const nm = r.querySelector('.ctr-name').textContent; const rr = r.getBoundingClientRect();
      const m = r.querySelector('.ctr-meta'); const mr = r.querySelector('.gh-row-meta').getBoundingClientRect();
      const img = r.querySelector('.ctr-image'), up = r.querySelector('.ctr-uptime'), lk = r.querySelector('.ctr-links-inline');
      if (two) { const nameLeft = r.querySelector('.gh-row-title').getBoundingClientRect().left; if (Math.abs(mr.left - nameLeft) > 1 || mr.right < rr.right - 9.5) bad.push(nm + ': line 2 does not span the row (' + [mr.left, nameLeft, mr.right, rr.right].map(Math.round) + ')'); }
      if (up.textContent.startsWith('Up ') && up.scrollWidth > up.clientWidth + 1) bad.push(nm + ': the uptime is truncated');
      if (img.scrollWidth > img.clientWidth + 1 && !img.title) bad.push(nm + ': no tooltip on a cut image');
      const line = m.getBoundingClientRect();
      const links = [...r.querySelectorAll('.ctr-links-inline .ctr-link-item, .ctr-links-inline .ctr-restarts')].map((n) => n.getBoundingClientRect()).filter((b) => b.width);
      if (links.some((b) => b.top < line.bottom - 1 && b.right > line.right + 0.5)) bad.push(nm + ': a link is cut at the end of the line');
      if (links.length && links[0].top >= line.bottom - 1 && img.getBoundingClientRect().width > 5 * parseFloat(getComputedStyle(img).fontSize) + links[0].width + 14) bad.push(nm + ': a link is left out before the image gives way');
      if (lk && getComputedStyle(lk).display !== 'none' && !lk.querySelector('.ctr-link-item, .ctr-link-more, .ctr-restarts')) bad.push(nm + ': a separator with nothing after it');
      if (!img.textContent && up.textContent) bad.push(nm + ': the uptime leads with a separator');
    }
    return bad; })()`);
  const setListWidth = async (px) => {
    await evaluate(`document.querySelector('.ctr-split').style.setProperty('--ctr-left', '${px}px')`);
    await sleep(150);
  };
  for (const px of [340, 400, 480]) {
    await setListWidth(px);
    const side = await evaluate(`Math.round(document.querySelector('.ctr-side').getBoundingClientRect().width)`);
    const bad = await metaCheck(true);
    check(
      'line 2 at list width ' + px + ' px (' + side + '): full row width, image gives way before the uptime, no stray separators',
      Math.abs(side - px) < 2 && bad.length === 0,
      JSON.stringify(bad),
    );
    await audit('containers list at ' + px + ' px');
  }
  await setListWidth(340);
  const chipsNow = await evaluate(`(() => { const f = document.querySelector('.ctr-filter'), fr = f.getBoundingClientRect();
    return { scroll: f.scrollWidth - f.clientWidth, out: [...f.querySelectorAll('.gh-state')].filter((c) => { const b = c.getBoundingClientRect(); return !b.width || b.left < fr.left - 1 || b.right > fr.right + 1 || b.bottom > fr.bottom + 1; }).map((c) => c.dataset.state) }; })()`);
  check(
    'with a log open every filter chip shows whole, Done and Stopped too',
    chipsNow.scroll <= 1 && chipsNow.out.length === 0,
    JSON.stringify(chipsNow),
  );
  Object.assign(ctx, { metaCheck, setListWidth });
}

// Line 2 of a stopped container that still names its port: the state's
// sentence gives way, the image stays whole, a link shows whole or not at all.
async function theSecondLineOfAStoppedRow(ctx) {
  const { fake, setListWidth } = ctx;
  /** @type {Found} */ (fake.find('a1'.repeat(32))).State = 'exited';
  /** @type {Found} */ (fake.find('a1'.repeat(32))).Status = 'Exited (143) Less than a second ago';
  await need('web-frontend to stop', `${row(ID.web)}.dataset.state === 'stopped'`, 8000);
  for (const px of [340, 400, 480]) {
    await setListWidth(px);
    const line =
      await evaluate(`(() => { const r = ${row(ID.web)}, m = r.querySelector('.ctr-meta').getBoundingClientRect(), img = r.querySelector('.ctr-image');
      const items = [...r.querySelectorAll('.ctr-links-inline .ctr-link-item, .ctr-links-inline .ctr-restarts')].map((n) => n.getBoundingClientRect()).filter((b) => b.width);
      return { image: img.scrollWidth <= img.clientWidth, meta: Math.round(m.height), cut: items.filter((b) => b.top < m.bottom - 1 && (b.right > m.right + 0.5 || b.bottom > m.bottom + 0.5)).length,
        shown: items.filter((b) => b.top < m.bottom - 1).length }; })()`);
    check(
      'line 2 of a stopped row at ' + px + ' px: the image whole, no link cut, one line',
      line.image && line.cut === 0 && line.meta <= 20 && (px < 480 || line.shown >= 1),
      JSON.stringify(line),
    );
    await shot('containers-stopped-line-' + px);
  }
  /** @type {Found} */ (fake.find('a1'.repeat(32))).State = 'running';
  /** @type {Found} */ (fake.find('a1'.repeat(32))).Status = 'Up 2 hours (healthy)';
  await need('web-frontend to run again', `${row(ID.web)}.dataset.state === 'running'`, 8000);
}

// A link that does not fit line 2 is not there for Tab either.
async function choosingTheFlatList(ctx) {
  const { fake } = ctx;
  const unseenLinks = `[...document.querySelectorAll('.ctr-links-inline .ctr-link-item')].filter((n) => !n.getBoundingClientRect().width)`;
  const chooseLayout = async (value) => {
    await clickOn('.ctr-layout > .gh-btn');
    await clickOn(`.ctr-layout .gh-menu-item[data-value="${value}"]`);
    await sleep(200);
  };
  // A second compose project (a long name, the paused container in it): the
  // flat list then names each row's project, and grouped there are several heads.
  /** @type {Found} */ (fake.find('d4'.repeat(32))).project = 'warehouse-region-north';
  await need('the projects', `!document.querySelector('.ctr-layout').hidden`, 8000);
  // A live reading that comes between the press and the release on an item of
  // the open menu does not lose the click.
  await clickOn('.ctr-layout > .gh-btn');
  const flatItem = await evaluate(
    `(() => { const r = document.querySelector('.ctr-layout .gh-menu-item[data-value="flat"]').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`,
  );
  await mouse('mouseMoved', ...flatItem, { button: 'none' });
  await mouse('mousePressed', ...flatItem);
  await evaluate(`(() => { const s = document.getElementById('section-containers').__containers; s.inject(s.view); return true; })()`);
  await mouse('mouseReleased', ...flatItem);
  await sleep(200);
  check(
    'a reading between the press and the release on a menu item does not lose the click',
    await evaluate(`document.querySelector('.ctr-layout .gh-menu-pop').hidden && !document.querySelector('.ctr-group')`),
  );
  Object.assign(ctx, { unseenLinks, chooseLayout });
}

async function theLinksReachedByTab(ctx) {
  const { setListWidth, unseenLinks, chooseLayout } = ctx;
  await chooseLayout('flat');
  await setListWidth(340);
  await need('a link that does not fit', `(${unseenLinks}).length > 0`, 3000);
  await evaluate(`document.querySelector('.ctr-search-input').focus()`);
  const reached = [];
  for (let i = 0; i < 60; i++) {
    await key('Tab', 'Tab', 9);
    const at =
      await evaluate(`(() => { const a = document.activeElement; if (!a.closest('.ctr-list')) return ''; const m = a.closest('.ctr-meta'); if (!m) return 'row';
      const r = a.getBoundingClientRect(), b = m.getBoundingClientRect(); return r.top >= b.top - 2 && r.bottom <= b.bottom + 2 && m.scrollTop === 0 ? 'link' : 'unseen ' + a.textContent + a.getAttribute('aria-label'); })()`);
    if (at) reached.push(at);
  }
  check(
    'Tab through a narrow list reaches the links in sight and never one that is not shown',
    reached.includes('link') && reached.every((w) => w === 'row' || w === 'link'),
    JSON.stringify(reached),
  );
  await setListWidth(480);
  check(
    'with room again the link is back',
    await until(
      `[...document.querySelectorAll('.ctr-links-inline .ctr-link-item')].some((n) => n.getBoundingClientRect().width) && [...document.querySelectorAll('.ctr-links-inline .ctr-link-item')].filter((n) => n.getBoundingClientRect().width).every((n) => n.getBoundingClientRect().top < n.closest('.ctr-meta').getBoundingClientRect().bottom - 1)`,
      3000,
    ),
  );
}

// "+n" says how many ports have no link in sight, at every width: with a log
// beside the list and with the log closed, in both layouts of a row.
async function portsCountedAtEveryWidth(ctx) {
  const { setListWidth } = ctx;
  const counted = () =>
    evaluate(`(() => { const bad = []; let said = 0;
    for (const r of document.querySelectorAll('.ctr-row')) {
      const ports = (document.getElementById('section-containers').__containers.view.containers.find((c) => c.id === r.dataset.id).links || []).length;
      const cell = [...r.querySelectorAll('.ctr-links')].find((n) => n.querySelector('.ctr-link-item')?.parentElement && (getComputedStyle(n).display === 'contents' || n.getClientRects().length));
      if (!ports || !cell) continue;
      const line = r.querySelector('.ctr-meta').getBoundingClientRect(), inline = cell.classList.contains('ctr-links-inline');
      const seen = (n) => { const b = n.getBoundingClientRect(); return b.width > 0 && (!inline || (b.top < line.bottom - 1 && b.right <= line.right + 0.5)); };
      const links = [...cell.querySelectorAll('.ctr-link-item')].filter(seen).length, more = cell.querySelector('.ctr-link-more');
      const n = more && more.getClientRects().length ? (seen(more) ? Number(more.textContent.slice(1)) : NaN) : 0;
      if (n) said++;
      if (links + n !== ports) bad.push(r.querySelector('.ctr-name').textContent + ': ' + links + ' shown, "+' + n + '" of ' + ports);
    }
    return { said, bad }; })()`);
  const sweep = async (what, from, to, step, set) => {
    const bad = [],
      gone = [];
    let said = 0;
    for (let at = from; at <= to; at += step) {
      const read = async () => {
        await set(at);
        return [await counted(), (await evaluate(TIGHT_LINE)).bad];
      };
      let [got, line] = await read();
      // A live update may have just put the split back to its own width, and the
      // rows are fitted a frame later: a fault is one that is still there.
      if (got.bad.length || line.length) [got, line] = await read();
      said += got.said;
      bad.push(...got.bad.map((x) => at + ' ' + x));
      gone.push(...line.map((x) => at + ' ' + x));
    }
    check('the count of the hidden ports is right ' + what, bad.length === 0 && said > 0, JSON.stringify([said, bad.slice(0, 5)]));
    check('the project and the uptime are there on line 2 ' + what, gone.length === 0, JSON.stringify(gone.slice(0, 5)));
  };
  await sweep('at every width of the list beside a log', 260, 620, 6, setListWidth);
  await setListWidth(400);
  await shot('containers-ports-400');
  await evaluate(`document.querySelector('.ctr-split').style.removeProperty('--ctr-left')`);
  await sweep('at every width of the window with a log', 390, 1470, 40, async (w) => {
    await viewport(w, 900);
    await sleep(120);
  });
  await viewport(1470, 900);
  await sleep(200);
}

// Every group head in view: what of it is cut, off the first line or under "...".
const readGroupHeads = () =>
  evaluate(`(() => { const bad = []; const all = [...document.querySelectorAll('.ctr-group')].filter((g) => g.getBoundingClientRect().height);
    for (const g of all) {
      const name = g.querySelector('.ctr-group-name').textContent, box = g.getBoundingClientRect(), first = g.querySelector('.ctr-group-toggle').getBoundingClientRect();
      const menu = g.querySelector('.ctr-menu').getBoundingClientRect();
      if (menu.width && Math.abs((menu.top + menu.bottom) / 2 - (first.top + first.bottom) / 2) > 4) bad.push(name + ': "..." is not on the first line');
      for (const e of g.querySelectorAll('.ctr-group-toggle, .ctr-group-count, .ctr-roll')) {
        const r = e.getBoundingClientRect();
        if (r.left < box.left - 1 || r.right > box.right + 1 || r.bottom > box.bottom + 1 || e.scrollWidth > e.clientWidth + 1 && !e.matches('.ctr-group-toggle')) bad.push(name + ': cut: ' + e.textContent);
        if (menu.width && r.right > menu.left + 1 && r.top < menu.bottom - 1 && r.bottom > menu.top + 1) bad.push(name + ': under "...": ' + e.textContent);
      }
    }
    return { n: all.length, paused: !!document.querySelector('.ctr-roll[data-kind="paused"]'), bad }; })()`);

// The second lines whose words do not stand on one baseline, and the links measured.
const readLineBaselines = () =>
  evaluate(`(() => { const bad = []; let links = 0;
    for (const m of document.querySelectorAll('.ctr-meta')) {
      const line = m.getBoundingClientRect(); if (!line.height) continue;
      const at = [...m.querySelectorAll('.ctr-project, .ctr-image, .ctr-uptime, .ctr-link, .ctr-link-more, .ctr-restarts > span:not(.ctr-u-label)')].filter((e) => e.textContent && e.getBoundingClientRect().width && e.getBoundingClientRect().top < line.bottom - 1).map((e) => {
        const probe = document.createElement('i'); probe.style.cssText = 'display:inline-block;width:0;height:0'; e.prepend(probe);
        const y = probe.getBoundingClientRect().top; probe.remove(); if (e.matches('.ctr-link')) links++; return y; });
      if (Math.max(...at) - Math.min(...at) > 0.25) bad.push(m.closest('.ctr-row').querySelector('.ctr-name').textContent + ': ' + at.join(' '));
    }
    return { links, bad }; })()`);

async function groupHeadsBesideALog(ctx) {
  const { fake, roomFacts, chooseLayout } = ctx;
  const placeholderFits = () => evaluate(`getComputedStyle(document.querySelector('.ctr-search-input')).textOverflow`);
  // (The list has the app's own width again since the window's first new size.
  // Taking it away here let the next reading move the button from under the click.)
  await chooseLayout('group');
  for (const [w, ht] of [
    [1440, 900],
    [1180, 800],
    [1100, 720],
  ]) {
    await viewport(w, ht);
    await sleep(300);
    const head = await readGroupHeads(),
      base2 = await readLineBaselines();
    check(
      'group heads with a log open at ' + w + ' px: "..." on the first line, every label whole, the paused pill too',
      head.n > 1 && head.paused && head.bad.length === 0,
      JSON.stringify(head),
    );
    check(
      'line 2 at ' + w + ' px with a log open stands on one baseline',
      base2.links > 0 && base2.bad.length === 0,
      JSON.stringify(base2),
    );
    const grouped = await evaluate(roomFacts);
    check(
      'projects shown, a log open at ' + w + ' px: the filter chips still take two lines at most, none cut',
      grouped.chipLines <= 2 && grouped.chipsIn,
      JSON.stringify([grouped.chipLines, grouped.chipsIn]),
    );
    check(
      'the search field ends in an ellipsis where its words do not fit (' + w + ' px)',
      (await placeholderFits()) === 'ellipsis',
      await placeholderFits(),
    );
    await shot('containers-' + w + '-heads');
  }
  await viewport(700, 900);
  await sleep(300);
  const base700 = await readLineBaselines();
  check('line 2 at 700 px stands on one baseline', base700.links > 0 && base700.bad.length === 0, JSON.stringify(base700));
  await shot('containers-700-heads');
  await viewport(1470, 900);
  delete (/** @type {Found} */ (fake.find('d4'.repeat(32))).project);
  await need('one project again', `document.querySelector('.ctr-layout').hidden`, 8000);
  await need('its sparkline again', `!${row(ID.web)}.querySelector('.ctr-spark').classList.contains('is-off')`, 8000);
  await clickOn('#topbar [data-page="containers"] .page-back');
  await need('the log to close', `document.querySelector('.ctr-log').hidden`, 3000);
  await sleep(200);
}

async function theQuestionMarkKey(ctx) {
  const { metaCheck } = ctx;
  const bad = await metaCheck(false);
  check('full layout: the uptime is whole and no stray separators', bad.length === 0, JSON.stringify(bad));
  await evaluate(`document.activeElement && document.activeElement.blur()`);
  await key('j', 'KeyJ', 74);
  check('"j" moves to the first row', await until(`document.activeElement && document.activeElement.classList.contains('ctr-name')`, 1500));
  await key('?', 'Slash', 191);
  check(
    '"?" opens nothing, and the header has no shortcuts button',
    !(await evaluate(`!!document.querySelector('dialog[open]')`)) && (await evaluate(`!document.querySelector('.ctr-keys-btn')`)),
  );
  await shot('containers-question-mark');
  check(
    '"?" changes nothing: the focus stays on the row "j" reached and the section is still shown',
    await evaluate(
      `document.activeElement && document.activeElement.classList.contains('ctr-name') && !!document.querySelector('#section-containers .ctr-row') && !document.querySelector('#section-containers').hidden`,
    ),
  );
}

async function theSortMenuAndADialog() {
  await evaluate(`document.activeElement && document.activeElement.blur()`);
  await clickOn('.ctr-sort .gh-btn');
  await need('the Sort menu', `!document.querySelector('.ctr-sort .gh-menu-pop').hidden`, 2000);
  await shot('containers-sort-menu');
  await clickOn('.ctr-sort .gh-menu-item[data-value="state"]');
  check(
    'the Sort menu orders by state (restarting first here)',
    await until(
      `document.querySelector('.ctr-row:not([hidden]) .ctr-name').textContent === 'nightly-worker' && document.querySelector('.ctr-sort .gh-btn').textContent === 'Sort: State'`,
      2000,
    ),
    await evaluate(`document.querySelector('.ctr-row .ctr-name').textContent`),
  );
  await clickOn('.ctr-sort .gh-btn');
  await clickOn('.ctr-sort .gh-menu-item[data-value="name"]');
  await pickAction(ID.web, 'stop');
  await need('the confirmation dialog', `!!document.querySelector('dialog.gh-dialog')`, 2000);
  await shot('containers-confirm-dialog');
  await clickOn('.gh-dialog [data-dialog-cancel]');
}

// Every width, light or dark by the run's theme: no row has more than its two lines,
// nothing overlaps, every column is aligned and the sparkline appears only in the full layout.
async function atEveryWidth() {
  for (const w of [1470, 1280, 1100, 960, 820, 700, 600, 480, 390]) {
    await viewport(w, w < 500 ? 844 : 900);
    await sleep(350);
    const lay = await evaluate(LAYOUT_EXPR);
    const expectFull = w >= 1100 ? true : w <= 820 ? false : null;
    check(
      `layout at ${w} px (list ${lay.side} px, ${lay.full ? 'full' : 'two-line'} row): rows, columns, toolbar`,
      lay.rows === 6 && lay.bad.length === 0 && (expectFull === null || lay.full === expectFull),
      JSON.stringify(lay),
    );
    await shot('containers-w' + w);
  }
}

async function onAPhone() {
  await viewport(390, 844);
  await sleep(400);
  const phone =
    await evaluate(`(() => { const s = document.getElementById('section-containers'); const r = [...s.querySelectorAll('.ctr-row')].map((x) => x.getBoundingClientRect()); const scroll = s.querySelector('.ctr-scroll');
    return { pageScroll: document.documentElement.scrollWidth > innerWidth + 1, rowsFit: r.every((b) => b.left >= 0 && b.right <= innerWidth + 1), inner: scroll.scrollWidth <= scroll.clientWidth + 1 }; })()`);
  check('phone width: rows fit without sideways scrolling', !phone.pageScroll && phone.rowsFit && phone.inner, JSON.stringify(phone));
  await shot('containers-phone');
  await audit('the list, phone');

  await pickAction(ID.web, 'logs');
  await need('the log to open', `!document.querySelector('.ctr-log').hidden`, 3000);
  await sleep(300);
  const phoneLog =
    await evaluate(`(() => { const s = document.querySelector('.ctr-side').getBoundingClientRect(); const g = document.querySelector('.ctr-logside').getBoundingClientRect();
    return { under: g.top >= s.bottom - 1, wide: g.width >= innerWidth - 60, scroll: document.documentElement.scrollWidth > innerWidth + 1 }; })()`);
  check('phone: the log stacks under the list', phoneLog.under && phoneLog.wide && !phoneLog.scroll, JSON.stringify(phoneLog));
  await shot('containers-phone-log');
  await audit('the log viewer, phone');
  await clickOn('#topbar [data-page="containers"] .page-back');
  await need('the log to close', `document.querySelector('.ctr-log').hidden`, 3000);
  check(
    'phone: no "Pick a container" panel beside or under the list',
    await evaluate(`document.querySelector('.ctr-logside').getBoundingClientRect().height === 0`),
  );
}

async function aLogAtMiddleWidths() {
  const layoutAt = `(() => { const s = document.querySelector('.ctr-side').getBoundingClientRect(); const g = document.querySelector('.ctr-logside').getBoundingClientRect();
    const rows = [...document.querySelectorAll('#section-containers .ctr-row')].filter((r) => !r.hidden).map((r) => r.getBoundingClientRect());
    const btns = [...document.querySelectorAll('#section-containers .ctr-row:not([hidden]) .ctr-kebab')].map((b) => b.getBoundingClientRect());
    return { log: !document.querySelector('.ctr-log').hidden, beside: g.left >= s.right - 1 && Math.abs(g.top - s.top) < 2, under: g.top >= s.bottom - 1, pageScroll: document.documentElement.scrollWidth > innerWidth + 1,
      rowsFit: rows.every((b) => b.right <= s.right + 1), btnsFit: btns.every((b) => b.right <= s.right + 1 && b.width > 20) }; })()`;
  await viewport(1180, 800);
  await sleep(500); // leaving the phone emulation settles asynchronously
  await pickAction(ID.web, 'logs');
  await need(
    'the log with its lines',
    `!document.querySelector('.ctr-log').hidden && document.querySelectorAll('.ctr-line').length >= 4`,
    4000,
  );
  await sleep(300);
  const at1180 = await evaluate(layoutAt);
  const lay1180 = await evaluate(LAYOUT_EXPR);
  check('layout at 1180 px with a log beside the list (list ' + lay1180.side + ' px)', lay1180.bad.length === 0, JSON.stringify(lay1180));
  check(
    'at 1180 px the log sits beside the list and everything fits',
    at1180.log && at1180.beside && !at1180.pageScroll && at1180.rowsFit && at1180.btnsFit,
    JSON.stringify(at1180),
  );
  await shot('containers-1180-log');
  await viewport(800, 900);
  await sleep(300);
  const at800 = await evaluate(layoutAt);
  const lay800 = await evaluate(LAYOUT_EXPR);
  check('layout at 800 px with a log under the list (list ' + lay800.side + ' px)', lay800.bad.length === 0, JSON.stringify(lay800));
  check(
    'at 800 px the log sits under the list and everything fits',
    at800.log && at800.under && !at800.pageScroll && at800.rowsFit && at800.btnsFit,
    JSON.stringify(at800),
  );
  await shot('containers-800-log');
}

const RUN_BAR = `(() => { const box = (s) => { const n = document.querySelector(s); return n && n.getClientRects().length ? n.getBoundingClientRect() : null; };
    const head = box('.section-head[data-page="containers"]'), btns = ['.ctr-run-restart', '.ctr-run-stop'].map(box), others = ['#work-chip', '#tb-refresh', '#topbar .live'].map(box).filter(Boolean);
    return { inside: btns.every((b) => b.right <= head.right + 0.5), over: btns.some((a) => others.some((b) => a.left < b.right - 1 && b.left < a.right - 1)), widths: btns.map((b) => Math.round(b.width)) }; })()`;

// At each width, with a long name: nothing lies over anything, and the
// state stands beside the name wherever both fit.
const BAR_PARTS = `(() => { const head = document.querySelector('.section-head[data-page="containers"]'), title = head.querySelector('.section-title');
    const parts = [...document.querySelectorAll('#topbar .brand, #topbar .night-chip, .section-head[data-page="containers"] .section-title, .topbar .ctr-run-pill, .topbar .gh-pagehead-sub, .topbar .ctr-run-restart, .topbar .ctr-run-stop, #work-chip, #tb-refresh, #topbar .live')].filter((n) => n.getClientRects().length).map((n) => [n.id || n.classList[n.classList.length - 1], n.getBoundingClientRect()]);
    const over = [];
    parts.forEach(([a, x], i) => parts.slice(i + 1).forEach(([b, y]) => { if (x.left < y.right - 1 && y.left < x.right - 1 && x.top < y.bottom - 1 && y.top < x.bottom - 1) over.push(a + ' / ' + b); }));
    // Would the state, given up, have found its place after all?
    let spare = false;
    if (head.classList.contains('is-tighter')) {
      head.classList.remove('is-tighter');
      spare = head.scrollWidth <= head.clientWidth && title.scrollWidth <= title.clientWidth;
      head.classList.add('is-tighter');
    }
    return { over, spare, spill: head.scrollWidth - head.clientWidth, whole: title.scrollWidth <= title.clientWidth, pill: parts.some(([k]) => k === 'ctr-run-pill'), title: title.textContent }; })()`;

// A finger's buttons are bigger: up to 660 px the work count makes room.
async function theBarUnderAFinger(name, opened) {
  await page('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  const finger = [];
  for (const w of [601, 660, 661]) {
    await viewport(w, 900);
    await sleep(400);
    finger.push({
      w,
      ...(await evaluate(
        `({ coarse: matchMedia('(pointer: coarse)').matches, count: !!document.querySelector('#work-chip').getClientRects().length })`,
      )),
      ...(await evaluate(BAR_PARTS)),
      ...(await evaluate(RUN_BAR)),
    });
    await shot('containers-' + w + '-bar-finger' + (name === opened ? '' : '-long'));
  }
  await page('Emulation.setTouchEmulationEnabled', { enabled: false });
  check(
    'a narrow bar under a finger (' +
      name.length +
      ' letters): the work count is gone up to 660 px and there at 661, nothing lies over anything',
    finger.every((s) => s.coarse && s.count === s.w > 660 && !s.over.length && s.spill <= 0 && s.inside),
    JSON.stringify(finger.map((s) => [s.w, s.coarse, s.count, s.over, s.spill, s.inside])),
  );
}

// A narrow bar: Restart and Stop give up their words rather than go under the status.
async function theBarOfALog(ctx) {
  const { fake } = ctx;
  const opened = await evaluate(`document.querySelector('.section-head[data-page="containers"] .section-title').textContent`);
  const openedIn = /** @type {Found} */ (fake.containers.find((c) => c.name === opened));
  for (const name of [opened, 'invented-storefront-web-frontend-service-replica-1']) {
    openedIn.name = name;
    await need(
      'the name ' + name + ' in the bar',
      `document.querySelector('.section-head[data-page="containers"] .section-title').textContent === ${JSON.stringify(name)}`,
      8000,
    );
    const seen = [];
    for (const w of [601, 660, 700, 760, 820, 960, 1100]) {
      await viewport(w, 900);
      await sleep(400);
      seen.push({ w, ...(await evaluate(BAR_PARTS)), ...(await evaluate(RUN_BAR)) });
      await shot('containers-' + w + '-bar' + (name === opened ? '' : '-long'));
    }
    check(
      'a narrow bar, 601 to 1100 px (' + name.length + ' letters): nothing lies over anything, Restart and Stop stay inside',
      seen.every((s) => !s.over.length && s.spill <= 0 && s.inside),
      JSON.stringify(seen.map((s) => [s.w, s.over, s.spill])),
    );
    check(
      'a narrow bar (' +
        name.length +
        ' letters): the state is given up only where it does not fit beside the whole name, and is there at 1100 px',
      seen.every((s) => !s.spare && (!s.pill || s.whole)) && seen.at(-1).pill && seen.at(-1).whole,
      JSON.stringify(seen.map((s) => [s.w, s.whole, s.pill, s.spare])),
    );
    await theBarUnderAFinger(name, opened);
  }
  openedIn.name = opened;
  await viewport(1440, 900);
  await sleep(400);
  const wideBar = await evaluate(RUN_BAR);
  check(
    'a wide bar: Restart and Stop show their words again',
    wideBar.inside && !wideBar.over && wideBar.widths.every((w) => w > 60),
    JSON.stringify(wideBar),
  );
  await clickOn('#topbar [data-page="containers"] .page-back');
  await need('the log to close', `document.querySelector('.ctr-log').hidden`, 3000);
  await viewport(1470, 900);
}

async function theEndOfTheList(ctx) {
  const { fake } = ctx;
  const ends = await evaluate(`[...document.querySelectorAll('.ctr-row')].map((r) => r.dataset.id)`);
  await checkListEnd(h, [ends[0], ends.at(-1)]);
  await checkTightLines(h, fake);
  await viewport(1470, 900);
}

async function reducedMotion() {
  await page('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await sleep(300);
  const moving = await evaluate(
    `document.getAnimations().filter((a) => a.playState === 'running' && a.effect && a.effect.target && a.effect.target.closest && a.effect.target.closest('#section-containers')).length`,
  );
  check('reduced motion: nothing moves in the section', moving === 0, moving + ' running');
  await page('Emulation.setEmulatedMedia', { features: [] });
}

async function theRuntimeStops(ctx) {
  const { fake } = ctx;
  await fake.stop();
  check(
    'no runtime: the sad mascot and the state',
    await until(
      `(() => { const e = document.querySelector('#section-containers .empty'); return e && !e.closest('[hidden]') && e.querySelector('.empty-title').textContent === 'No container runtime is running'; })()`,
      8000,
    ),
  );
  const down =
    await evaluate(`(() => { const e = document.querySelector('#section-containers .empty'); const m = e.querySelector('.mascot');
    return { title: e.querySelector('.empty-title').textContent, lines: [...e.querySelectorAll('h2, p')].length, mood: window.Mascots.getMood(m), rows: document.querySelectorAll('#section-containers .ctr-row:not([hidden])').length, listHidden: document.querySelector('.ctr-split').hidden }; })()`);
  check(
    'no runtime: the state only, no instruction',
    down.mood === 'waiting' && down.title === 'No container runtime is running' && down.lines === 1 && down.listHidden,
    JSON.stringify(down),
  );
  await fake.start();
  check(
    'the page fills in by itself when the runtime starts',
    await until(
      `document.querySelectorAll('#section-containers .ctr-row').length === 6 && !document.querySelector('.ctr-split').hidden && document.querySelector('#section-containers .ctr-empty').hidden`,
      8000,
    ),
  );
}

// A runtime that may not be read (no permission on its socket): the page
// says so, and the instruction text stays hidden.
async function anUnreadableSocket(ctx) {
  const { sock, fake } = ctx;
  const sockMode = statSync(sock).mode & 0o777;
  chmodSync(sock, 0);
  /** @type {import('node:http').Server} */ (fake.server).closeAllConnections();
  const emptyText = `[...document.querySelectorAll('#section-containers .empty h2, #section-containers .empty p')].map((x) => x.textContent).join(' | ')`;
  check(
    'a failure to read the containers says its reason on the page',
    await until(`${emptyText} === 'The container runtime cannot be reached'`, 10000),
    await evaluate(emptyText),
  );
  await shot('containers-unreadable');
  chmodSync(sock, sockMode);
  await need(
    'the six containers once the socket may be used again',
    `document.querySelectorAll('#section-containers .ctr-row').length === 6 && !document.querySelector('.ctr-split').hidden`,
    10000,
  );
}

// The reference empty state (screenshot 06), as the server words it
// when Colima is installed but not running (the text is sent, not shown).
// The server is held still for this and the next: its reading would bring the six containers back.
async function noRuntime(ctx) {
  process.kill(ctx.server.pid, 'SIGSTOP');
  await sleep(200);
  await evaluate(`document.getElementById('section-containers').__containers.inject({ status: 'down', containers: [], advice: {
    title: 'No container runtime is running',
    text: 'Colima is installed but not running. Start it (colima start) and this page fills in by itself.'
  } })`);
  await sleep(500);
  const ref =
    await evaluate(`(() => { const e = document.querySelector('#section-containers .empty'); const m = e.querySelector('.mascot'); const b = e.getBoundingClientRect(); const body = document.querySelector('#section-containers .section-body').getBoundingClientRect();
    return { lines: [...e.querySelectorAll('h2, p')].map((x) => x.textContent), mood: window.Mascots.getMood(m), item: m.dataset.item, centred: Math.abs((b.left + b.right) / 2 - (body.left + body.right) / 2) < 4 && Math.abs((b.top + b.bottom) / 2 - (body.top + body.bottom) / 2) < 40 }; })()`);
  check(
    "screenshot 06 empty state: sad mascot with sprig, the title only (the server's advice text is not shown), centred",
    ref.mood === 'waiting' && ref.item === 'sprig' && ref.centred && ref.lines.join(' | ') === 'No container runtime is running',
    JSON.stringify(ref),
  );
  const noRuntimeSad = await h.sadSlimes('#section-containers .empty');
  check('no runtime: the sad slime stays sad at rest, under the pointer and after a click', noRuntimeSad.ok, noRuntimeSad.detail);
  await shot('containers-no-runtime');
  await audit('no runtime');
}

async function noContainers(ctx) {
  await evaluate(
    `document.getElementById('section-containers').__containers.inject({ status: 'ok', runtime: 'OrbStack', containers: [] })`,
  );
  await sleep(300);
  const none = await evaluate(
    `(() => { const e = document.querySelector('#section-containers .empty'); return e && [...e.querySelectorAll('h2, p')].map((x) => x.textContent).join(' | '); })()`,
  );
  check('no containers: its own empty state', none === 'No containers yet', none);
  const noContSad = await h.sadSlimes('#section-containers .empty');
  check('no containers: the sad slime stays sad at rest, under the pointer and after a click', noContSad.ok, noContSad.detail);
  await shot('containers-empty');
  process.kill(ctx.server.pid, 'SIGCONT');
}

async function leavingTheSection(ctx) {
  const { fake, problems } = ctx;
  await evaluate(`location.hash = '#/agents'`);
  await sleep(800);
  const before = fake.requests.length;
  await sleep(2500);
  check('leaving the section stops reading the runtime', fake.requests.length === before, fake.requests.length - before + ' more requests');

  check('no console errors, exceptions or CSP violations', problems.length === 0, problems.slice(0, 5).join(' | '));
}

async function switchedOff(ctx) {
  const { fake, bin, offPath } = ctx;
  await h.stopChild(ctx.server);
  const off = await startProgram(bin, offPath);
  const reqOff = fake.requests.length;
  await page('Page.navigate', { url: off.base + '#/containers' });
  check(
    'switched off: its own empty state',
    await until(
      `(() => { const e = document.querySelector('#section-containers .empty'); return e && e.querySelector('.empty-title').textContent === 'The containers section is switched off'; })()`,
      10000,
    ),
  );
  await shot('containers-off');
  await audit('the section switched off');
  const off404 = await evaluate(`fetch('/api/containers').then((r) => r.status)`);
  await sleep(1000);
  check(
    'switched off: no container endpoints and nothing read',
    off404 === 404 && fake.requests.length === reqOff,
    off404 + ', ' + (fake.requests.length - reqOff) + ' requests',
  );
  // Off is no failed reading: the bar says what it says of the other sources,
  // on arrival and after Refresh, and the page that it is off, once.
  const offSaid = () =>
    evaluate(
      `import('/app/status.js').then((m) => [document.getElementById('live-text').textContent, m.readFailures('containers'), (document.body.innerText.match(/switched off/g) || []).length])`,
    );
  const fine = ([bar, failed, times]) => /^Updated /.test(bar) && failed.length === 0 && times === 1;
  const arrived = await offSaid();
  check('switched off: the bar says nothing of a failed reading, the page says it once', fine(arrived), JSON.stringify(arrived));
  await clickOn('#tb-refresh');
  await sleep(1500);
  const refreshed = await offSaid();
  check('switched off: so after Refresh too', fine(refreshed), JSON.stringify(refreshed));
  await h.stopChild(off.proc);
  Object.assign(ctx, { reqOff });
}

async function switchedOffByTheFlag(ctx) {
  const { fake, bin, cfgPath, reqOff } = ctx;
  const flag = await startProgram(bin, cfgPath, ['-no-containers']);
  await page('Page.navigate', { url: flag.base + '#/containers' });
  check(
    '-no-containers: switched off as well',
    (await until(
      `(() => { const e = document.querySelector('#section-containers .empty'); return e && e.querySelector('.empty-title').textContent === 'The containers section is switched off'; })()`,
      10000,
    )) && fake.requests.length === reqOff,
  );
  await h.stopChild(flag.proc);
  await fake.stop();
}

/** @typedef {import('./lib/fake-runtime.mjs').FakeContainer} Found */

async function theSectionAndItsStatus(ctx) {
  await startTheInventedRuntime(ctx);
  await anotherPageReadsNothing(ctx);
  await theRailAndTheSection();
  await readTheRows(ctx);
  await oneStatusSignPerRow(ctx);
  whatEachRowSays(ctx);
  await oneConnectionStatusAndRefresh();
  await refreshReadsAgain(ctx);
  await theStalledStatus(ctx);
  await theStalledTable(ctx);
  await theClosedSection();
}

async function theListAndItsRoom(ctx) {
  await sparklinesAndColumns();
  await theRoomOfTheList(ctx);
  await theRoomBesideALog(ctx);
  await groupsOfTwoProjects(ctx);
  await aListLongEnoughToScroll(ctx);
  await arrowKeysInTheLongList(ctx);
  await backToSixContainers(ctx);
  await usageOfEachContainer(ctx);
  await theSearchFilters(ctx);
  await theStateChips(ctx);
  await noContainerMatches(ctx);
  await pickingARow();
  await theKeyboardAndTheUptime();
}

async function theActionsOnAContainer(ctx) {
  await aChangeWithoutTheToken(ctx);
  await stopAsksFirst(ctx);
  await stoppingAndStarting(ctx);
  await restartAsksToo(ctx);
  await oneActionAtATime(ctx);
}

async function theLogViewerAndItsReader(ctx) {
  await theLogViewer();
  await theLogAcrossStopAndStart(ctx);
  await theLogsToolsAndFilter(ctx);
  await aFilterThatMatchesNothing();
  await copyingTheLog(ctx);
  await escapeClearsTheFilterFirst();
  await pauseResumeAndClear(ctx);
  await aHiddenTab(ctx);
  await jumpToLatest(ctx);
  await onlyTheLastLinesKept(ctx);
  await aFloodWhilePaused(ctx);
  await pausingAgainKeepsTheMark(ctx);
  await theReadersPlaceThroughChanges(ctx);
  await matchesThatOnlyWait(ctx);
  await followingThroughChanges(ctx);
  await keysAndTheWheel(ctx);
  await aFinger(ctx);
  await theScrollBarAndADrag(ctx);
  await followTurnedOff(ctx);
}

async function theLogThroughOutagesAndItsTools(ctx) {
  await theOutageHelpers(ctx);
  await anEmptyLogThroughOutages(ctx);
  await aServerThatStopsAndStartsAgain(ctx);
  await linesWrittenWhileAway(ctx);
  await moreThanTheServerReplays(ctx);
  await exactlyWhatIsReplayedAndOneMore(ctx);
  await theQueueRunsAgain(ctx);
  await aLogThatCannotBeRead(ctx);
  await aLogThatBringsTheSameLines(ctx);
  await timesWrapAndFollow();
  await downloadingTheLog();
  await copyingABigLog();
}

async function theSplitTheRowsAndTheirControls(ctx) {
  await theSplitHandleAtRest(ctx);
  await draggingTheSplit(ctx);
  await aContextMenuEndsTheDrag(ctx);
  await theSplitAtEachWidth(ctx);
  await theSplitByKeys(ctx);
  await theSplitKeptAndReset(ctx);
  await theRowsSecondLine(ctx);
  await theSecondLineOfAStoppedRow(ctx);
  await choosingTheFlatList(ctx);
  await theLinksReachedByTab(ctx);
  await portsCountedAtEveryWidth(ctx);
  await groupHeadsBesideALog(ctx);
  await theQuestionMarkKey(ctx);
  await theSortMenuAndADialog();
}

async function everyWidthAndReducedMotion(ctx) {
  await atEveryWidth();
  await onAPhone();
  await aLogAtMiddleWidths();
  await theBarOfALog(ctx);
  await theEndOfTheList(ctx);
  await reducedMotion();
}

async function withoutContainers(ctx) {
  await theRuntimeStops(ctx);
  await anUnreadableSocket(ctx);
  await noRuntime(ctx);
  await noContainers(ctx);
  await leavingTheSection(ctx);
  await switchedOff(ctx);
  await switchedOffByTheFlag(ctx);
}

async function run() {
  const ctx = {};
  await theSectionAndItsStatus(ctx);
  await theListAndItsRoom(ctx);
  await theActionsOnAContainer(ctx);
  await theLogViewerAndItsReader(ctx);
  await theLogThroughOutagesAndItsTools(ctx);
  await theSplitTheRowsAndTheirControls(ctx);
  await everyWidthAndReducedMotion(ctx);
  await withoutContainers(ctx);
}

Harness.main(async (harness) => {
  h = harness;
  try {
    await run();
  } finally {
    try {
      rmSync(sockDir, { recursive: true, force: true });
    } catch {
      /* best effort */
    }
  }
});
