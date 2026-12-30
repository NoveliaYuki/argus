#!/usr/bin/env node
// Headless browser check of the one bar, on invented data and an invented
// container runtime, at 1440x900 and 1100x720: on every page and every
// opened page nothing in the bar overlaps or leaves it, the mascot is inside
// it in every outfit, its empty parts move the window and its controls do
// not; the back button of an opened page is out of the bar, one round button
// left of the content, over none of it and still there when the page is
// scrolled, and the title stands where it stood on the page behind; Back, Escape and the event argus:back return to the page as it was
// left; the event argus:preferences opens Preferences; Refresh asks the
// server first and turns until the round is over. --out takes the pictures.
//
//   node test/browser/bar.mjs [--out DIR] [--chrome PATH] [--theme dark|light]
//
// --press runs only the focus and the presses of Refresh, --walk only the bar at
// every width from 601 to 1440 (a full run has both), --outfits only the mascot
// in every outfit, --needs only what the rail says waits for the owner,
// --unlinked only the one status of a setup with no agent system (a full run
// ends with it).

import http from 'node:http';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Harness, sleep } from './lib/harness.mjs';
import { backPlace } from './lib/back-place.mjs';
import { checkPress } from './lib/refresh-check.mjs';
import { walkBar } from './lib/bar-walk.mjs';
import { checkOrders } from './lib/unlinked-check.mjs';
import { checkNeeds } from './lib/needs-check.mjs';
import { LOGO_TAKEN, WATCH_LOGO } from './lib/logo-watch.mjs';

const sockDir = mkdtempSync(path.join(tmpdir(), 'ambar-'));
const SIZES = [
  [1440, 900],
  [1100, 720],
];

// A runtime with enough invented containers to scroll the list.
function runtime(sock) {
  const list = Array.from({ length: 24 }, (_, i) => ({
    Id: (16 + i).toString(16).repeat(32),
    name: 'invented-' + String(i + 1).padStart(2, '0'),
  }));
  const json = (res, v) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(v));
  };
  const server = http.createServer((req, res) => {
    const url = new URL(/** @type {string} */ (req.url), 'http://localhost');
    const [kind, id, what] = url.pathname.split('/').filter(Boolean);
    if (kind === '_ping') return res.end('OK');
    if (kind === 'containers' && id === 'json') {
      return json(
        res,
        list.map((c) => ({
          Id: c.Id,
          Names: ['/' + c.name],
          Image: 'invented/web:1',
          State: 'running',
          Status: 'Up 2 hours',
          Created: 1700000000,
          ImageID: 'sha256:' + c.Id,
          Ports: [],
          Labels: {},
        })),
      );
    }
    if (kind === 'containers' && what === 'json')
      return json(res, {
        Id: id,
        RestartCount: 0,
        State: { Status: 'running', StartedAt: new Date().toISOString() },
        Config: { Tty: true },
      });
    if (kind === 'containers' && what === 'logs') {
      res.writeHead(200, { 'Content-Type': 'application/vnd.docker.raw-stream' });
      for (let i = 1; i <= 80; i++) res.write(new Date().toISOString() + ' invented line ' + i + '\n');
      return url.searchParams.get('follow') === '1' ? undefined : res.end();
    }
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end('{"message":"not here"}');
  });
  return new Promise((r) => server.listen(sock, () => r(server)));
}

// What is wrong with the bar as drawn now (an empty list is good).
const BAR = `(() => {
  const bar = document.getElementById('topbar').getBoundingClientRect();
  const shown = (n) => { const r = n.getBoundingClientRect(), s = getComputedStyle(n); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
  const parts = [...document.querySelectorAll('#topbar :is(.logo-slot, .brand-mark, .night-chip, .page-back, .section-title, .page-kind, .section-extra, .page-controls button, .section-actions > button, #tb-more, .mem-search, .mem-seg, .work-chip, #tb-refresh, .live)')].filter((n) => shown(n) && !(innerWidth > 600 && n.matches('.page-back')));
  const name = (n) => n.id || n.className.toString().split(' ')[0] || n.tagName;
  const bad = [];
  for (const n of parts) {
    const r = n.getBoundingClientRect();
    if (r.left < -0.5 || r.right > innerWidth + 0.5 || r.top < bar.top - 0.5 || r.bottom > bar.bottom + 0.5) bad.push(name(n) + ' leaves the bar');
  }
  for (let i = 0; i < parts.length; i++) for (let j = i + 1; j < parts.length; j++) {
    const a = parts[i].getBoundingClientRect(), b = parts[j].getBoundingClientRect();
    if (parts[i].contains(parts[j]) || parts[j].contains(parts[i])) continue;
    if (a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5) bad.push(name(parts[i]) + ' overlaps ' + name(parts[j]));
  }
  for (const h of document.querySelectorAll('.section-head, .section-body > header, .dc-head h1, #main .gh-pagehead-title, #main .ctr-back, #main .fresh-refresh')) if (h.closest('#main') && shown(h)) bad.push('a second header: ' + name(h));
  // An opened document's own head is content of its column: no strip of its own.
  for (const n of document.querySelectorAll('#main .dc-scroll, #main .dc-scroll > :not(.dc-cols), #main .dc-head')) {
    const c = getComputedStyle(n);
    if (shown(n) && (c.position === 'sticky' || c.backgroundImage !== 'none' || (!n.matches('.dc-scroll') && (c.backgroundColor !== 'rgba(0, 0, 0, 0)' || c.borderBottomWidth !== '0px')))) bad.push('a second bar: ' + name(n));
  }
  const head = [...document.querySelectorAll('#topbar .section-head')].find(shown);
  if (head) {
    const title = head.querySelector('.section-title');
    if (title.getBoundingClientRect().width < 30) bad.push('the title is gone');
    const quiet = [...head.querySelectorAll('.page-kind:not(.is-id), .section-extra, .gh-pagehead-sub')].filter(shown);
    for (const n of quiet) if (n.scrollWidth > n.clientWidth) bad.push('cut short: ' + name(n));
    if (title.scrollWidth > title.clientWidth && quiet.some((n) => n.textContent)) bad.push('the title is cut while quiet texts show');
    const status = [...document.querySelectorAll('#topbar :is(.work-chip, #tb-refresh)')].find(shown);
    const right = Math.max(0, ...[...head.querySelectorAll('button')].filter(shown).map((n) => n.getBoundingClientRect().right));
    if (status && right > status.getBoundingClientRect().left - 8) bad.push('a button touches the status');
  }
  if ([...document.querySelectorAll('#topbar .stk-trigger[aria-expanded="true"]')].some(shown)) bad.push('Add from repository shows beside its own panel');
  if (document.querySelector('#topbar .fresh-line')) bad.push('a second freshness text');
  if (document.documentElement.scrollWidth > innerWidth) bad.push('the page scrolls sideways');
  return bad;
})()`;

// Every control says no-drag; the bar between them says drag. The window's own
// stylesheet, where one is on the page, shows the marks only with this
// attribute, as its script reads them.
const DRAG = `(() => {
  document.documentElement.setAttribute('data-argus-hand', '');
  const mark = (n) => getComputedStyle(n).getPropertyValue('--app-region').trim();
  const shown = (n) => n.getClientRects().length > 0;
  const bad = [];
  for (const n of document.querySelectorAll('#topbar :is(button, a, input, .logo-slot, .night-chip, .live-box)')) if (shown(n) && mark(n) !== 'no-drag') bad.push((n.id || n.className) + ' is not marked as a control');
  for (const n of document.querySelectorAll('#topbar .section-head:not([hidden]) :is(.section-title, .page-kind, .section-extra)')) if (shown(n) && mark(n) !== 'drag') bad.push(n.className + ' is not an empty part');
  const bar = document.getElementById('topbar').getBoundingClientRect();
  let empty = 0;
  for (let x = 4; x < innerWidth; x += 8) {
    const n = document.elementFromPoint(x, bar.top + bar.height / 2);
    if (n && n.closest('#topbar') && mark(n) === 'drag') empty++;
  }
  if (empty < 20) bad.push('too little of the bar is empty: ' + empty);
  document.documentElement.removeAttribute('data-argus-hand');
  return bad;
})()`;

// The drawn shapes of the mascot that reach outside the bar. Once the canvas has
// the mascot its drawing is not painted: the shapes are then read where they stand.
const MASCOT = `(() => {
  const bar = document.getElementById('topbar').getBoundingClientRect();
  const logo = document.querySelector('#logo-slot .mascot');
  if (!logo) return ['no mascot'];
  let drawn = 0;
  const bad = [];
  for (const n of logo.querySelectorAll('path, circle, ellipse, rect, polygon, line, image, canvas')) {
    if (n.closest('defs, clipPath, mask')) continue;
    const r = n.getBoundingClientRect(), s = getComputedStyle(n);
    let seen = Number(s.opacity);
    const cover = (p) => p.parentElement === logo && logo.classList.contains('m-gl');
    for (let p = n.parentElement; p && p !== logo && !cover(p); p = p.parentElement) seen *= Number(getComputedStyle(p).opacity);
    if (!r.width || !r.height || s.visibility === 'hidden' || s.display === 'none' || seen < 0.05 || (s.fill === 'none' && s.stroke === 'none')) continue;
    drawn++;
    if (r.top < bar.top - 0.5 || r.bottom > bar.bottom + 0.5) bad.push((n.getAttribute('class') || n.tagName) + ' ' + Math.round(r.top) + '..' + Math.round(r.bottom));
  }
  return drawn ? bad.slice(0, 6) : ['nothing drawn'];
})()`;

const TITLE_X = `Math.round(document.querySelector('.section-head:not([hidden]) .section-title').getBoundingClientRect().left)`;

const stackDir = path.join(sockDir, 'stacks');

async function aPageThatReadsItsOwnData(h, w, page, s, one, AGE) {
  h.check(
    `nothing connected, ${page} at ${w}: one status, the age of its own data, not a warning`,
    AGE.test(s.says) && s.mode === 'live' && !s.warn && s.refresh === 'false' && one(s.says),
    JSON.stringify(s),
  );
}

async function aPageOfTheAgentSystem(h, w, page, reason, s, one) {
  h.check(
    `nothing connected, ${page} at ${w}: one status, "Work: not connected", not a warning`,
    s.says === 'Work: not connected' &&
      s.mode === 'wait' &&
      !s.warn &&
      s.refresh === 'false' &&
      one('Work: not connected') &&
      (!reason || s.why.includes(reason)),
    JSON.stringify(s),
  );
}

async function aFailedReadingWithNothingConnected(h, E, srv, AGE, STATUS) {
  await h.viewport(1440, 900);
  // A page that reads something else still says when that reading fails.
  await h.page('Page.navigate', { url: srv.base + '#/pr-previews' });
  await h.until(`${AGE}.test(document.getElementById('live-text').textContent)`, 20000);
  await h.page('Network.enable');
  await h.page('Network.setBlockedURLs', { urls: ['*/api/prdrafts*'] });
  await E(`window.dispatchEvent(new Event('argus:refresh'))`);
  const told = await h.until(`document.getElementById('live-text').textContent === 'Not updated'`, 16000);
  const amber = await E(STATUS);
  h.check(
    'nothing connected, a failed reading of another kind is still told, once',
    told && amber.mode === 'stale' && amber.drawn.join('|') === 'Not updated',
    JSON.stringify(amber),
  );
  await h.page('Network.setBlockedURLs', { urls: [] });
  await h.stopChild(srv.child);
  await h.until(`document.querySelector('.live').dataset.mode === 'down'`, 10000);
  const down = await E(STATUS);
  h.check('nothing connected and the server stopped: only "Disconnected"', down.drawn.join('|') === 'Disconnected', JSON.stringify(down));
}

// The statuses drawn in the bar, and what the one status button says where the menu holds it.
const STATUS = `(() => {
    const drawn = (n) => !!n && n.getClientRects().length > 0 && getComputedStyle(n).visibility !== 'hidden';
    const live = document.getElementById('live-text'), box = live.closest('.live');
    return { drawn: ['work-chip', 'live-text'].map((id) => document.getElementById(id)).filter(drawn).map((n) => n.textContent),
      says: live.textContent, mode: box.dataset.mode, warn: document.getElementById('tb-more').dataset.mode || '',
      refresh: document.getElementById('tb-refresh').dataset.failed,
      why: (document.querySelector('#fresh-pop .fresh-why') || {}).textContent || '' };
  })()`;

// Nothing connected: no agent system and no bot. A page that lives from the agent system says so
// once, in the bar's status; any other says how old its own data is.
async function checkUnlinked(h, bin, paused) {
  const E = (x) => h.evaluate(x);
  const dir = path.join(h.work, 'unlinked');
  mkdirSync(path.join(dir, 'bots'), { recursive: true });
  const cfg = h.writeConfig('unlinked', {
    version: 1,
    source: { orcaCommand: path.join(dir, 'no-such-orca'), botsDir: path.join(dir, 'bots') },
    bots: [{ id: 'keeper', name: 'Keeper' }],
  });
  const serve = () => h.serve(bin, ['-config', cfg, '-no-containers']);
  let srv;
  const CARD = (id) => `/not connected/i.test((document.querySelector('#section-${id} .v3o-empty-title') || {}).textContent || '')`;
  // The pages that read something else than the agent system.
  const OWN = ['pr-previews'];
  const AGE = /^(Updated \d+\S* ago|No updates yet)$/;
  const PAGES = [
    ['pr-previews', '', ''],
    ['usage', CARD('usage'), 'not connected'],
    ['system', CARD('system'), 'not connected'],
    ['agents', '', 'work.asys'],
    ['memory', '', 'work.asys'],
  ];
  for (const [w, hh] of [
    [1440, 900],
    [1100, 720],
    [412, 860],
  ]) {
    await h.viewport(w, hh);
    // A new server for each width: once a source has failed for 45 s it counts as delayed.
    if (srv) await h.stopChild(srv.child);
    srv = await serve();
    for (const [page, settled, reason] of PAGES) {
      await h.page('Page.navigate', { url: 'about:blank' });
      await h.page('Page.navigate', { url: srv.base + '#/' + page });
      // The page's own read has to be over: it is what turned the status to "Not updated".
      if (settled) await h.until(settled, 20000);
      // A page of the agent system is settled once it has said why it cannot read and the bar says why that is.
      const told = OWN.includes(page)
        ? `document.getElementById('live-text').textContent !== 'Connecting'`
        : `document.getElementById('live-text').textContent === 'Work: not connected' && ((document.querySelector('#fresh-pop .fresh-why') || {}).textContent || '').includes(${JSON.stringify(reason)})`;
      await h.until(told, 20000);
      await sleep(2000);
      const s = await E(STATUS);
      const phone = w <= 600;
      const one = (text) => (phone ? s.drawn.length === 0 : s.drawn.join('|') === text);
      if (OWN.includes(page)) {
        await aPageThatReadsItsOwnData(h, w, page, s, one, AGE);
      } else {
        await aPageOfTheAgentSystem(h, w, page, reason, s, one);
      }
      if (page === 'pr-previews' || page === 'usage') await h.shot(`unlinked-${page}-${w}`);
    }
  }
  await h.stopChild(srv.child);
  srv = await serve();
  await checkOrders(h, srv.base, STATUS, paused);
  await h.stopChild(srv.child);
  srv = await serve();
  await aFailedReadingWithNothingConnected(h, E, srv, AGE, STATUS);
}

async function theSkipLinkInABrowser(c) {
  const { h, E, focus, give, fresh } = c;
  // In a browser the page is as it always was.
  await fresh();
  await h.key('Tab');
  await focus('in a browser one Tab reaches the skip link first and shows it', (f) => f.on === 'skip-link' && f.shown && f.ring);
  // The page stays: its address and what is shown in it.
  const where = () => E(`location.hash + ' ' + [...document.querySelectorAll('#main > .section:not([hidden])')].map((n) => n.id).join()`);
  const stays = async (what, was) => {
    const now = await where();
    h.check(what, now === was, JSON.stringify({ was, now }));
  };
  let was = await where();
  await h.key('Enter');
  await focus('in a browser Enter goes to the content', (f) => f.on === 'main');
  await stays('... on the same page', was);
  const pressLink = async () => {
    await h.click(...(await h.center('.skip-link')));
  };
  await fresh();
  await h.key('Tab');
  await sleep(400);
  was = await where();
  await pressLink();
  await focus('in a browser a press on the shown link goes to the content', (f) => f.on === 'main');
  await stays('... and the page is the same after the press', was);
  await give('#tb-refresh');
  await give('.skip-link');
  await focus('in a browser a focus given by script stays', (f) => f.on === 'skip-link' && f.shown);
  Object.assign(c, { pressLink });
}

async function theSkipLinkInTheAppsWindow(c) {
  const { h, E, focus, give, nothing, fresh, pressLink } = c;
  // In the app's window the skip link's focus is given back when no Tab
  // brought it, and nothing else is touched.
  const script = readFileSync(new URL('../../app/internal/page/shell/keys.js', import.meta.url), 'utf8');
  const added = await h.page('Page.addScriptToEvaluateOnNewDocument', { source: script });
  // The window is left, then found again: the focus is told once more.
  const away = () =>
    E(`(() => { const a = document.activeElement; window.dispatchEvent(new Event('blur')); a.dispatchEvent(new FocusEvent('focus')); })()`);
  const off = (f) => f.on !== 'skip-link' && !f.shown;
  await fresh();
  await give('.skip-link');
  await focus('a focus given to the skip link without a key is given back', nothing);
  await h.key('Tab');
  await focus('... and the first Tab shows the link', (f) => f.on === 'skip-link' && f.shown && f.ring);
  await h.shot('skip-link');
  await h.key('Enter');
  await focus('... and Enter goes to the content', (f) => f.on === 'main');
  await fresh();
  await give('.skip-link');
  await h.key('Tab');
  await sleep(400);
  await pressLink();
  await focus('a press on the shown link goes to the content', (f) => f.on === 'main');
  await h.key('Tab');
  await focus('... and Tab goes on from there', off);
  await fresh();
  await give('.skip-link');
  await give('#tb-refresh');
  await h.key('Tab');
  await focus('the first Tab shows the link also past what the page focused by itself', (f) => f.on === 'skip-link' && f.shown && f.ring);
  await h.key('Tab');
  await h.key('Tab', { shift: true });
  await focus('Shift+Tab reaches the skip link again', (f) => f.on === 'skip-link' && f.shown && f.ring);
  await away();
  await focus('found again after Tab, the link is given back', nothing);
  await h.key('Tab');
  await focus('... and the next Tab shows it', (f) => f.on === 'skip-link' && f.shown && f.ring);
  await h.click(720, 500);
  await focus('a press of the pointer takes the link away', off);
  Object.assign(c, { added, away });
}

async function thePlacesThatKeepTheFocus(c) {
  const { h, E, srv, focus, give, fresh, added, away } = c;
  for (const [sel, open, name] of /** @type {[string, (f: { on: string, tip: unknown, table: unknown }) => unknown, string][]} */ ([
    ['#prefs-button', (f) => !f.tip, 'no tooltip'],
    ['.live', (f) => f.table, 'the freshness table'],
  ])) {
    await fresh();
    await give(sel);
    await focus(`a focus given by script stays, with ${name}`, (f) => f.on !== 'BODY' && open(f));
    await away();
    await focus(`... and found again it is where it was, from ${name}`, (f) => f.on !== 'BODY' && f.on !== 'skip-link' && f.ring);
  }

  await fresh();
  await E(`window.dispatchEvent(new CustomEvent('argus:preferences'))`);
  const chosen = (f) => f.dialog && f.on.startsWith('theme-');
  await focus('a dialog the menu opened keeps the focus it gave its choice', chosen);
  await away();
  await focus('... also when found again', chosen);
  await h.key('Escape');
  await focus('... and then Escape closes it', (f) => !f.dialog && !f.on.startsWith('theme-'));
  await h.page('Page.removeScriptToEvaluateOnNewDocument', { identifier: added.identifier });
  await h.page('Page.navigate', { url: 'about:blank' });
  h.check('the page loads for the bar', await h.load(srv.base), h.problems.join(' / '));
}

async function thePagesOfTheBar(c) {
  const { look, go, section } = c;
  for (const [hash, id] of [
    ['#/agents', 'agents'],
    ['#/memory', 'memory'],
    ['#/usage', 'usage'],
    ['#/system', 'system'],
    ['#/containers', 'containers'],
    ['#/pr-previews', 'pr-previews'],
  ]) {
    await go(hash, section(id));
    await sleep(600);
    await look(id);
  }
}

async function theDiagram(c) {
  const { h, E, look, go, doc, atList, WAYS, returns, click } = c;
  await go('#/agents', atList('agents'));
  await sleep(800);
  // Fitted first: a zoom kept from the size before can leave the box off screen.
  await E(`document.querySelector('.ag-controls [aria-label="Fit all agents"]').click()`);
  await sleep(500);
  await E(`document.querySelector('.ag-cv').focus()`);
  const mid = await h.center('.ag-cv');
  await h.mouse('mouseWheel', mid[0], mid[1], { button: 'none', deltaX: 0, deltaY: -240, modifiers: 4 });
  await sleep(500);
  const box = `.ag-box[data-id="c:North"] .ag-open`;
  await click(box);
  await h.until(doc('coordinator'), 8000);
  await look('opened-coordinator');
  await WAYS['the back link']();
  await h.until(atList('agents'), 8000);
  await sleep(600);
  await returns(
    'diagram (zoom, place, selected box)',
    async () => {
      await click(box);
      await h.until(doc('coordinator'), 8000);
    },
    atList('agents'),
    `JSON.stringify([document.querySelector('.ag-world').style.transform, (document.querySelector('.ag-box.is-selected') || { dataset: {} }).dataset.id || ''])`,
  );
}

async function aDocumentOpenedFromADocument(c, w, ht) {
  const { h, E, look, go, doc, returns } = c;
  await h.viewport(w, 420);
  await go('#/agents/coordinator/North', doc('coordinator'));
  await sleep(400);
  await E(`document.querySelector('.dc-scroll').scrollTop = 90`);
  const scrolled = await E(`document.querySelector('.dc-scroll').scrollTop`);
  h.check(`${c.size} the coordinator document scrolls`, scrolled > 0, String(scrolled));
  await returns(
    'coordinator document (scroll)',
    async () => {
      await E(`document.querySelector('.dc-main a[href*="#/agents/"]').click()`);
      await h.until(doc('task'), 8000);
    },
    doc('coordinator'),
    `String(document.querySelector('.dc-scroll').scrollTop)`,
  );
  await h.viewport(w, ht);
  for (const [hash, kind] of [
    ['#/agents/task/T-41', 'task'],
    ['#/agents/job/J-91', 'job'],
    ['#/agents/orchestrator', 'orchestrator'],
  ]) {
    await go(hash, doc(kind));
    await look('opened-' + kind);
  }
}

async function aPullRequestDraft(c, w, ht) {
  const { h, E, look, go, atList, returns } = c;
  await h.viewport(w, 180);
  await go('#/pr-previews', atList('pr-previews'));
  const link = '#section-pr-previews .section-body a[href^="#/pr-previews/"]';
  if (await h.until(`!!document.querySelector('${link}')`, 8000)) {
    const list = `document.querySelector('#section-pr-previews .section-body')`;
    await E(`${list}.scrollTop = 40`);
    h.check(`${c.size} the draft list scrolls`, (await E(`${list}.scrollTop`)) > 0);
    const open = async () => {
      await E(`document.querySelector('${link}').click()`);
      await h.until(`!!document.querySelector('.section-head[data-page="pr-previews"] .page-back:not([hidden])')`, 8000);
    };
    await returns('PR previews list (scroll)', open, atList('pr-previews'), `String(${list}.scrollTop)`);
    await h.viewport(w, ht);
    await open();
    await look('opened-pull-request');
  } else h.check(`${c.size} a draft is listed`, false);
}

async function theContainerList(c, w, ht) {
  const { h, E, look, go, atList, WAYS, returns } = c;
  await h.viewport(w, ht);
  await go('#/containers', atList('containers'));
  await h.until(`document.querySelectorAll('.ctr-row').length >= 20`, 10000);
  // The element that scrolls the rows.
  const side = `(() => { let n = document.querySelector('.ctr-row'); while (n.parentElement && !(n.scrollHeight > n.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(n).overflowY))) n = n.parentElement; return n; })()`;
  await E(`${side}.scrollTop = 150`);
  h.check(`${c.size} the container list scrolls`, (await E(`${side}.scrollTop`)) > 0);
  const rowLink = '.ctr-row .ctr-name';
  const openLog = async () => {
    await E(
      `(() => { const top = ${side}.getBoundingClientRect().top; [...document.querySelectorAll('${rowLink}')].find((n) => n.getBoundingClientRect().top > top + 40).click(); })()`,
    );
    await h.until(`!!document.querySelector('.section-head[data-page="containers"] .page-back:not([hidden])')`, 8000);
  };
  await returns('container list (scroll), from a log', openLog, atList('containers'), `String(${side}.scrollTop)`);
  await openLog();
  await look('opened-container-log');
  await WAYS['argus:back']();
  await h.until(atList('containers'), 8000);
  const add = async () => {
    await E(`document.querySelector('.stk-trigger').click()`);
    await h.until(`!!document.querySelector('.section-head[data-page="containers"] .page-back:not([hidden])')`, 8000);
  };
  await returns('container list (scroll), from Add from repository', add, atList('containers'), `String(${side}.scrollTop)`);
  await add();
  await look('opened-stack');
  await WAYS['the back link']();
}

async function everyPageAtOneSize(c, w, ht) {
  const { h } = c;
  c.size = w + 'x' + ht;
  await h.viewport(w, ht);

  await thePagesOfTheBar(c);

  await theDiagram(c);

  await aDocumentOpenedFromADocument(c, w, ht);

  await aPullRequestDraft(c, w, ht);

  await theContainerList(c, w, ht);
}

async function backFromDocuments(c) {
  const { h, E, go, section, doc, atList, WAYS, click } = c;
  await h.viewport(...SIZES[0]);
  const backWord = `((document.querySelector('.section-head:not([hidden]) .page-back:not([hidden])') || {}).textContent || '')`;
  const press = async (label, target) => {
    const word = await E(backWord);
    const length = await E('history.length');
    await WAYS['the back link']();
    const there = await h.until(`location.hash === '${target}'`, 8000);
    await sleep(400);
    const now = await E('history.length');
    h.check(
      `Back "${label}" lands on ${target} and adds no history`,
      word === label && there && now === length,
      word + ', ' + (await E('location.hash')) + ', ' + length + ' then ' + now,
    );
  };
  const mouseBack = async (label, left) => {
    await E('history.back()');
    await sleep(700);
    h.check(
      `after Back from ${label}, the browser's back does not reopen it`,
      (await E('location.hash')) !== left,
      await E('location.hash'),
    );
  };
  const taskLink = `.dc-main a[href*="#/agents/task/"]`;
  await go('#/usage', section('usage'));
  await go('#/agents', atList('agents'));
  await click('.ag-box[data-id="c:North"] .ag-open');
  await h.until(doc('coordinator'), 8000);
  const north = await E('location.hash');
  await click(taskLink);
  await h.until(doc('task'), 8000);
  const task = await E('location.hash');
  await E(`document.querySelector('.dc a[href="#/agents/coordinator/North"]').click()`);
  await h.until(doc('coordinator'), 8000);
  await sleep(300);
  await press(task.split('/').pop(), task);
  await press('North', north);
  await press('Agents', '#/agents');
  await mouseBack('a document', north);
  Object.assign(c, { press, mouseBack, backWord });
}

async function backFromContainers(c) {
  const { h, E, go, atList, press, mouseBack } = c;
  await go('#/containers', atList('containers'));
  await h.until(`document.querySelectorAll('.ctr-row').length >= 20`, 10000);
  const rowAt = (i) => E(`document.querySelectorAll('.ctr-row .ctr-name')[${i}].click()`);
  const logOpen = `!!document.querySelector('.section-head[data-page="containers"] .page-back:not([hidden])')`;
  await rowAt(1);
  await h.until(logOpen, 8000);
  await rowAt(2);
  await sleep(400);
  const log = await E('location.hash');
  await press('Containers', '#/containers');
  h.check(
    'focus returns to the row whose log was left',
    (await E(`document.activeElement.className`)).includes('ctr-name'),
    await E(`document.activeElement.className`),
  );
  await mouseBack('a log', log);

  await go('#/containers', atList('containers'));
  await E(`document.querySelector('.stk-trigger').click()`);
  await h.until(logOpen, 8000);
  await E('history.back()');
  h.check(
    "the browser's back closes Add from repository and stays on Containers",
    await h.until(`!(${logOpen}) && location.hash === '#/containers'`, 5000),
    await E('location.hash'),
  );
  Object.assign(c, { logOpen });
}

async function backFromDrafts(c) {
  const { h, E, go, atList, click, press, mouseBack, backWord } = c;
  await go('#/pr-previews', atList('pr-previews'));
  await h.until(`!!document.querySelector('#section-pr-previews .section-body a[href^="#/pr-previews/"]')`, 8000);
  await E(`document.querySelector('#section-pr-previews .section-body a[href^="#/pr-previews/"]').click()`);
  await h.until(`!!document.querySelector('.pr-tab[data-tab="files"]')`, 8000);
  await click('.pr-tab[data-tab="files"]');
  await sleep(500);
  const files = await E('location.hash');
  await press('PR previews', '#/pr-previews');
  await mouseBack('a draft', files);

  // Opened by its address, with nothing of the page behind it.
  await E(`location.hash = '#/usage'`);
  await sleep(400);
  await E(`location.replace('#/pr-previews/built-in-sample')`);
  await h.until(`${backWord} !== ''`, 8000);
  await press('PR previews', '#/pr-previews');
}

async function aLongWarningBesideTheBackButton(c) {
  const { h, E, go, doc } = c;
  await h.viewport(601, 800);
  await go('#/agents/task/T-41', doc('task'));
  await sleep(400);
  const warning = await E(
    `(() => { const n = document.getElementById('banner'), was = [n.hidden, n.innerHTML]; n.hidden = false; n.textContent = 'invented warning '.repeat(40); const a = n.getBoundingClientRect(), b = document.querySelector('.section-head:not([hidden]) .page-back').getBoundingClientRect(); n.hidden = was[0]; n.innerHTML = was[1]; return [Math.round(a.width), Math.round(a.left), Math.round(b.right)]; })()`,
  );
  h.check('601: a long warning stays clear of the back button', warning[0] > 0 && warning[1] >= warning[2], JSON.stringify(warning));
}

async function theFileTreeDrawer(c) {
  const { h, E, go, click } = c;
  const shows = `getComputedStyle(document.querySelector('.section-head:not([hidden]) .page-back')).visibility`;
  // What of the open tree is out of its place, cut off or lies under something.
  const TREE = `(() => {
      const tree = document.querySelector('.pr-tree'), t = tree.getBoundingClientRect(), bad = [];
      const rail = document.getElementById('rail').getBoundingClientRect(), bar = document.getElementById('topbar').getBoundingClientRect();
      if (Math.abs(t.left - Math.max(0, rail.right)) > 0.5 || Math.abs(t.top - bar.bottom) > 0.5 || Math.abs(t.bottom - innerHeight) > 0.5 || t.right > innerWidth) bad.push('the drawer is at ' + [t.left, t.top, t.right, t.bottom].map(Math.round));
      for (const sel of ['.pr-tree-head .gh-section-label', '.pr-tree-close', '.pr-tree input', '.pr-tree-dir', '.pr-tree-file']) {
        const n = tree.parentElement.querySelector(sel), r = n.getBoundingClientRect();
        for (const x of [r.left + 2, r.left + r.width / 2, r.right - 2]) if (!n.contains(document.elementFromPoint(x, r.top + r.height / 2))) { bad.push(sel + ' is cut or covered'); break; }
      }
      return bad;
    })()`;
  for (const [w, ht] of [
    [412, 839],
    [600, 800],
    [601, 800],
    [760, 800],
    [800, 800],
  ]) {
    await h.viewport(w, ht);
    await go('#/pr-previews/built-in-sample/files', `!!document.querySelector('.pr-files [aria-label="File tree"]')`);
    await click('.pr-files [aria-label="File tree"]');
    await h.until(`!!document.querySelector('.pr-files.is-drawer-open')`, 4000);
    await sleep(500);
    const tree = await E(TREE);
    h.check(`${w}: the open file tree stands whole under the bar, beside a shown rail`, tree.length === 0, tree.join('; '));
    // (On a phone the back button is in the bar, clear of the tree.)
    if (w > 600) h.check(`${w}: the open file tree is not covered by the back button`, (await E(shows)) === 'hidden', await E(shows));
    await h.shot(`tree-${w}`);
    await h.click(...(await h.center('.pr-tree-close')));
    h.check(
      `${w}: a press on its close button shuts the tree, and the back button is there again`,
      await h.until(`!document.querySelector('.pr-files.is-drawer-open') && ${shows} === 'visible'`, 4000),
    );
    await sleep(400);
    const gone = await E(`Math.round(document.querySelector('.pr-tree').getBoundingClientRect().right)`);
    h.check(`${w}: the shut tree is out of the window`, gone <= 0, String(gone));
  }
}

async function theWordBeforeAnId(c) {
  const { h, E, go, section, doc } = c;
  const headSays = `(() => { const s = document.querySelector('.section-head:not([hidden])'), t = s.querySelector('.section-title'); return { cut: t.scrollWidth > t.clientWidth, said: s.querySelector('.page-kind').innerText.trim() }; })()`;
  // The titles of the invented tasks nearly fit: with some words more they stay
  // cut at 760 also without the word, and still fit the wide window.
  await go('#/usage', section('usage'));
  await E(`(() => { const real = window.fetch; window.__titles = () => { window.fetch = real; }; window.fetch = async (u, o) => {
      const res = await real(u, o);
      if (!String(u).includes('/api/v3/task/')) return res;
      const d = await res.json();
      return new Response(JSON.stringify({ ...d, title: 'Invented words that make it long: ' + d.title }), { headers: { 'Content-Type': 'application/json' } });
    }; })()`);
  for (const [kind, id, word] of [
    ['task', 'T-41', 'Task'],
    ['job', 'J-91', 'Worker'],
  ]) {
    await go(`#/agents/${kind}/${id}`, doc(kind));
    await sleep(500);
    const tight = await E(headSays);
    h.check(`760: ${id}: with its title still cut the bar says the id alone`, tight.cut && tight.said === id, JSON.stringify(tight));
    await h.shot(`760-${kind}`);
    await h.viewport(...SIZES[0]);
    await sleep(500);
    const wide = await E(headSays);
    h.check(`${id}: with room the bar says "${word} ${id}" again`, !wide.cut && wide.said === `${word} ${id}`, JSON.stringify(wide));
    await h.viewport(760, 800);
    await sleep(300);
  }
  await E('window.__titles()');
}

async function aCoordinatorsCount(c) {
  const { h, E, go, doc } = c;
  await go('#/agents/coordinator/North', doc('coordinator'));
  await sleep(500);
  const counted = await E(`(async () => {
      const s = document.querySelector('.section-head:not([hidden])'), t = s.querySelector('.section-title'), k = s.querySelector('.page-kind');
      const was = t.textContent, now = () => ({ cut: t.scrollWidth > t.clientWidth, count: k.getClientRects().length > 0 });
      const first = now();
      let last = first;
      for (let n = 1; n < 80 && !last.cut; n++) {
        t.textContent = was + ' x'.repeat(n);
        await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
        last = now();
      }
      t.textContent = was;
      return { id: k.classList.contains('is-id'), text: k.textContent, first, last };
    })()`);
  h.check(
    '760: the count of a coordinator is drawn with room, and is gone before its title is cut',
    /^Coordinator · \d+ tasks$/.test(counted.text) &&
      !counted.id &&
      counted.first.count &&
      !counted.first.cut &&
      counted.last.cut &&
      !counted.last.count,
    JSON.stringify(counted),
  );
}

async function thePhonesBar(c) {
  const { h, E, go, doc } = c;
  await h.viewport(390, 800);
  await go('#/agents/coordinator/North', doc('coordinator'));
  await sleep(500);
  h.check(
    'phone: a coordinator has its name on one row, without the count',
    await E(
      `(() => { const s = document.querySelector('.section-head:not([hidden])'); return getComputedStyle(s).display === 'flex' && s.querySelector('.page-kind').getClientRects().length === 0; })()`,
    ),
  );
  await h.shot('phone-coordinator');
  await go('#/agents/task/T-41', doc('task'));
  await sleep(500);
  h.check(
    'phone: an opened task shows its id in the bar',
    await E(
      `(() => { const k = document.querySelector('.section-head:not([hidden]) .page-kind'); const r = k.getBoundingClientRect(); return k.innerText.trim() === 'Task T-41' && r.width > 0 && r.right <= innerWidth; })()`,
    ),
  );
  h.check(
    'phone: an opened page keeps room for its title',
    await E(`document.querySelector('.section-head:not([hidden]) .section-title').getBoundingClientRect().width >= 90`),
  );
  const narrow = await E(BAR);
  h.check('phone: nothing in the bar overlaps or leaves it', narrow.length === 0, narrow.join('; '));
  await h.shot('phone-task');
  await E(`document.getElementById('tb-more').click()`);
  await E(`location.hash = '#/agents/task/T-41'`);
  await h.key('Escape');
  await sleep(400);
  h.check(
    'phone: Escape closes the menu and nothing else',
    (await E('location.hash')) === '#/agents/task/T-41' && !(await E(`document.getElementById('tb-controls').classList.contains('open')`)),
    await E('location.hash'),
  );
  await h.viewport(...SIZES[0]);
}

async function theMemoryHeadInTheWindow(c) {
  const { h, E, look, go, section } = c;
  const sheet = JSON.stringify(readFileSync(new URL('../../app/internal/page/shell/window.css', import.meta.url), 'utf8'));
  await E(`document.head.append(Object.assign(document.createElement('style'), { id: 'as-window', textContent: ${sheet} }))`);
  for (const [w, ht] of SIZES) {
    c.size = w + 'x' + ht;
    await h.viewport(w, ht);
    await go('#/memory', section('memory'));
    await sleep(800);
    await look('window-memory');
    h.check(
      `${c.size} window: the memory page's count is in the bar`,
      await E(
        `(() => { const n = document.querySelector('.section-head[data-page="memory"] .section-extra'); return /notes/.test(n.textContent) && n.getClientRects().length > 0 && n.scrollWidth <= n.clientWidth; })()`,
      ),
    );
  }
  await E(`document.getElementById('as-window').remove()`);
}

async function theMascotInEveryOutfit(c) {
  const { h, E, go, section } = c;
  await h.viewport(...SIZES[0]);
  await go('#/usage', section('usage'));
  // Hold the stream, or its next picture takes the made-up weather away.
  await E(`import('/app/store.js').then((S) => S.holdForTest(true))`);
  for (const [outfit, hour, weather] of [
    ['sunny', 12, 'clear'],
    ['cloudy', 12, 'cloudy'],
    ['rain', 12, 'rain'],
    ['night', 23, 'clear'],
    ['none', 12, ''],
  ]) {
    await E(WATCH_LOGO);
    const worn = await E(`(async () => {
        const S = await import('/app/store.js');
        const d = new Date(); d.setHours(${hour}, 0, 0, 0); window.__amFrozen = d.getTime();
        const st = JSON.parse(JSON.stringify(S.store.state));
        ${weather ? `st.weather = { label: 'Harbourtown', condition: '${weather}', temp: 17, mood: '', day: true, at: new Date().toISOString() };` : 'delete st.weather;'}
        S.inject('state', st);
        document.dispatchEvent(new Event('visibilitychange'));
        const logo = document.querySelector('.logo');
        if (window.MascotOutfits) window.MascotOutfits.finish(logo);
        return logo.dataset.outfit || 'none';
      })()`);
    // Until the canvas has it, however long the machine takes to get there.
    const taken = await h.until(LOGO_TAKEN, 20000);
    await sleep(200);
    const out = await E(MASCOT);
    // Read again at the moment of the picture.
    const still = await E(
      `(() => { const l = document.querySelector('.logo'); return (l.dataset.outfit || 'none') + (l.hasAttribute('data-outfit-playing') ? ' still changing' : ''); })()`,
    );
    const seen = await E(`window.__logoWatch()`);
    h.check(
      `outfit ${outfit}: worn, and the mascot wholly inside the bar`,
      worn === outfit && still === outfit && taken && out.length === 0 && seen.pictures > 0 && seen.outside === 0,
      worn + ', then ' + still + ' ' + out.join('; ') + ' ' + JSON.stringify({ taken, ...seen }),
    );
    h.check(`outfit ${outfit}: the mascot is seen in every frame of the change`, seen.frames > 0 && seen.empty === 0, JSON.stringify(seen));
    await h.shot('outfit-' + outfit);
  }
  await E(`window.__amFrozen = null; import('/app/store.js').then((S) => S.holdForTest(false))`);
}

async function refreshStaysInPlace(c) {
  const { h, E } = c;
  for (const look of ['professional', 'slimes']) {
    await E(`import('/app/look.js').then((m) => m.setLook('${look}'))`);
    await sleep(600);
    // Written and measured in one step, so the page's own tick cannot come between.
    const at =
      await E(`[['live', 'Updated 1s ago'], ['live', 'Updated 10s ago'], ['live', 'Updated 59s ago'], ['live', 'Updated 12m ago'], ['live', 'Updated 59m ago'], ['live', 'Updated 47h ago'], ['live', 'No updates yet'], ['wait', 'Updating…'], ['wait', 'Connecting'], ['stale', 'Not updated'], ['stale', 'Delayed · 2'], ['down', 'Disconnected']].map(([mode, words]) => {
        const live = document.querySelector('#topbar .live'), text = document.getElementById('live-text'), was = [live.dataset.mode, text.textContent];
        live.dataset.mode = mode; text.textContent = words;
        const b = document.getElementById('tb-refresh').getBoundingClientRect(), l = live.getBoundingClientRect();
        const word = document.createRange(), chip = document.getElementById('work-chip');
        word.selectNodeContents(chip);
        const icon = document.querySelector('#tb-refresh svg').getBoundingClientRect(), dot = document.getElementById('live-dot').getBoundingClientRect();
        const out = [words, b.left, l.right, l.left - b.right, l.height, dot.left - icon.right, chip.hidden ? 0 : icon.left - word.getBoundingClientRect().right];
        live.dataset.mode = was[0]; text.textContent = was[1];
        return out;
      })`);
    h.check(
      `${look}: Refresh stays in place and the status beside it, inside the bar, whatever it says`,
      at.every((x) => Math.abs(x[1] - at[0][1]) < 0.1 && x[2] <= at[4][2] + 20 && x[4] <= 32),
      JSON.stringify(at),
    );
    h.check(
      `${look}: the source's word, Refresh and the status stand equally far apart, whatever the status says`,
      at.every((x) => x[6] > 0 && Math.abs(x[5] - x[6]) <= 1),
      JSON.stringify(at.map((x) => [x[0], x[5], x[6]])),
    );
    // No odd gap: the longest usual text fills the room.
    h.check(`${look}: no empty room beside the longest usual status`, at[4][3] < 18, JSON.stringify(at[4]));
  }
}

async function theWindowsMenuEvents(c) {
  const { h, E, asked } = c;
  await E(`window.dispatchEvent(new Event('argus:preferences'))`);
  h.check('argus:preferences opens Preferences', await h.until(`!!document.querySelector('#preferences[open]')`, 3000));
  await sleep(400);
  await h.shot('preferences');
  await E(`document.getElementById('preferences').close()`);
  asked.length = 0;
  await E(`window.dispatchEvent(new Event('argus:refresh')); window.dispatchEvent(new Event('argus:refresh'))`);
  h.check('Refresh turns while it reads', (await E(`document.getElementById('tb-refresh').getAttribute('aria-busy')`)) === 'true');
  h.check(
    'Refresh stops turning when everything is in',
    await h.until(`document.getElementById('tb-refresh').getAttribute('aria-busy') === 'false'`, 15000),
  );
  const posts = asked.filter((a) => a === 'POST /api/refresh').length;
  h.check(
    'one round: the server is asked once, then the sources are read again',
    posts === 1 && asked.indexOf('POST /api/refresh') < asked.findIndex((a) => /^GET \/api\/(usage|system|v3)/.test(a)),
    JSON.stringify(asked),
  );
}

async function theMarkOfAPress(c) {
  const { h, E } = c;
  // A press is seen: the mark is up and drawn differently in every frame
  // from the first, for a short turn at least, however quick the answers.
  const mark = () =>
    E(`new Promise((done) => {
      const btn = document.getElementById('tb-refresh'), svg = btn.firstElementChild;
      const look = () => getComputedStyle(btn).backgroundColor + getComputedStyle(svg).opacity;
      const rest = look(), began = performance.now();
      let frames = 0, shown = true, still = true;
      const frame = () => {
        if (btn.getAttribute('aria-busy') !== 'true') return done({ frames, shown, still, ms: Math.round(performance.now() - began) });
        frames++;
        shown = shown && look() !== rest;
        still = still && getComputedStyle(svg).animationName === 'none';
        requestAnimationFrame(frame);
      };
      window.dispatchEvent(new Event('argus:refresh'));
      requestAnimationFrame(frame);
    })`);
  const seen = (m) => m.frames >= 2 && m.shown && m.ms >= 400;
  await sleep(300);
  const turned = await mark();
  h.check('a Refresh press is painted and stays for a turn', seen(turned) && !turned.still, JSON.stringify(turned));
  await h.page('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await sleep(300);
  const calm = await mark();
  h.check('with reduced motion the mark is painted and still', seen(calm) && calm.still, JSON.stringify(calm));
  await h.page('Emulation.setEmulatedMedia', { features: [] });
}

async function aReadingThatFails(c) {
  const { h, E, go, section } = c;
  for (const id of ['usage', 'system', 'memory']) {
    await go('#/' + id, section(id));
    await sleep(1500);
    const cards = `document.querySelectorAll('#section-${id} :is(.v3o-card, .mem-stage)').length`;
    const before = await E(cards);
    await h.page('Network.setBlockedURLs', { urls: ['*/api/v3/' + id + '*'] });
    await E(`window.dispatchEvent(new Event('argus:refresh'))`);
    const amber = await h.until(
      `document.getElementById('live-text').textContent === 'Not updated' && document.querySelector('#topbar .live').dataset.mode === 'stale'`,
      15000,
    );
    const why = await E(`(document.querySelector('.fresh-why') || {}).textContent || ''`);
    h.check(
      `${id}: a failed re-read turns the status amber with its reason, the page stays`,
      amber && why.length > 0 && before > 0 && (await E(cards)) === before,
      why + ' ' + before,
    );
    h.check(
      `${id}: Refresh says that not everything was read`,
      await h.until(`document.getElementById('tb-refresh').dataset.failed === 'true'`, 15000),
    );
    await h.shot('failed-' + id);
    await h.page('Network.setBlockedURLs', { urls: [] });
    await E(`window.dispatchEvent(new Event('argus:refresh'))`);
    h.check(
      `${id}: a good reading takes the warning off`,
      await h.until(
        `document.getElementById('live-text').textContent !== 'Not updated' && document.getElementById('tb-refresh').dataset.failed === 'false'`,
        15000,
      ),
    );
  }
}

async function oneRoundReadsEverySource(c) {
  const { h, E, asked, go, section } = c;
  const idle = `document.getElementById('tb-refresh').getAttribute('aria-busy') === 'false'`;
  const amber = `document.getElementById('live-text').textContent === 'Not updated' && document.getElementById('tb-refresh').dataset.failed === 'true'`;
  const clear = `document.getElementById('live-text').textContent !== 'Not updated' && document.getElementById('tb-refresh').dataset.failed === 'false'`;
  const why = () => E(`(document.querySelector('.fresh-why') || {}).textContent || ''`);
  const again = () => E(`window.dispatchEvent(new Event('argus:refresh'))`);
  for (const id of ['agents', 'memory', 'usage', 'system', 'containers', 'pr-previews']) {
    await go('#/' + id, section(id));
    await sleep(600);
  }
  asked.length = 0;
  await again();
  await h.until(idle, 16000);
  await sleep(500);
  const missed = [
    'POST /api/refresh',
    'GET /api/v3/pipeline',
    'GET /api/work',
    'GET /api/v3/memory/graph',
    'GET /api/v3/usage',
    'GET /api/v3/system',
    'POST /api/containers/refresh',
    'GET /api/stacks',
    'POST /api/prdrafts/refresh',
  ].filter((a) => !asked.includes(a));
  h.check('one round reads every source', missed.length === 0, 'not asked: ' + missed.join(', '));
  Object.assign(c, { idle, amber, clear, why, again });
}

async function oneClickAsksEachFeedOnce(c) {
  const { h, E, asked, go, section, idle } = c;
  const FEEDS = [
    'POST /api/refresh',
    'GET /api/v3/pipeline',
    'GET /api/work',
    'GET /api/v3/memory/graph',
    'GET /api/v3/usage',
    'GET /api/v3/system',
    'POST /api/containers/refresh',
    'GET /api/stacks',
    'POST /api/prdrafts/refresh',
  ];
  const tap = () => E(`document.getElementById('tb-refresh').click()`);
  await go('#/usage', section('usage'));
  await sleep(1500);
  // The server's answer is held back, so the second click comes while the round is on.
  await E(
    `window.__fetch = window.__fetch || window.fetch; window.fetch = async (u, i) => { if (String(u) === '/api/refresh') await new Promise((r) => setTimeout(r, 700)); return window.__fetch(u, i); }`,
  );
  asked.length = 0;
  await tap();
  await sleep(250);
  const turning = (await E(`document.getElementById('tb-refresh').getAttribute('aria-busy')`)) === 'true';
  await tap();
  await h.until(idle, 16000);
  await sleep(800);
  const times = FEEDS.map((f) => [f, asked.filter((a) => a === f).length]);
  h.check(
    "one click asks every feed exactly once, the hidden pages' too, and a second click while it turns starts no round",
    turning && times.every(([, n]) => n === 1),
    JSON.stringify(times),
  );
  await E(`window.fetch = window.__fetch`);
  Object.assign(c, { tap });
}

async function aRoundKeepsScrollAndSelection(c) {
  const { h, E, go, doc, atList, idle, tap } = c;
  // A round leaves what is scrolled and selected as it was, in every frame
  // (The draft list is short and the diagram does not scroll: the first gets a lower
  // window, the second is taken with a document open.)
  for (const [id, tall, ready] of [
    ['memory', 520],
    ['usage', 520],
    ['system', 520],
    ['containers', 520],
    ['pr-previews', 180],
    ['agents/orchestrator', 360, doc('orchestrator')],
  ]) {
    await h.viewport(1100, tall);
    await go('#/' + id, ready || atList(id));
    await sleep(1200);
    // The box that scrolls furthest goes halfway, and some words in it are selected.
    const kept = await E(`(() => {
        const box = [...document.querySelectorAll('.section.is-current *')].filter((e) => e.clientHeight > 60 && e.scrollHeight > e.clientHeight + 10 && /auto|scroll/.test(getComputedStyle(e).overflowY))
          .sort((a, b) => (b.scrollHeight - b.clientHeight) - (a.scrollHeight - a.clientHeight))[0];
        if (!box) return null;
        box.scrollTop = Math.floor((box.scrollHeight - box.clientHeight) / 2);
        const top = box.getBoundingClientRect().top;
        const node = [...box.querySelectorAll('*')].find((e) => !e.children.length && e.textContent.trim().length > 3 && e.getBoundingClientRect().height > 4 && e.getBoundingClientRect().top > top + 20);
        if (node) getSelection().selectAllChildren(node);
        window.__kept = { box, node };
        return { at: box.scrollTop, words: String(getSelection()) };
      })()`);
    if (!kept) {
      h.check(`${id}: there is a list to scroll`, false);
      continue;
    }
    await sleep(400);
    await E(`(() => {
        const { box, node } = window.__kept;
        const was = () => [Math.round(box.scrollTop), String(getSelection()), box.isConnected && (!node || node.isConnected)].join('|');
        const seen = window.__seen = new Set([was()]);
        const look = () => { seen.add(was()); if (window.__seen === seen) requestAnimationFrame(look); };
        requestAnimationFrame(look);
      })()`);
    await tap();
    await h.until(idle, 16000);
    await sleep(600);
    const seen = await E(`(() => { const s = [...window.__seen]; window.__seen = null; getSelection().removeAllRanges(); return s; })()`);
    h.check(
      `${id}: a Refresh leaves the scroll and the selection alone in every frame`,
      seen.length === 1 && kept.words.length > 0 && kept.at > 0,
      JSON.stringify({ kept, seen }),
    );
  }
  await h.viewport(...SIZES[0]);
}

// In the page: both pages get a new answer at their next reading, the shown
// page's together, and what each page draws is noted by the frame.
const standInRound = (shown, hidden) => `(() => {
        window.__fetch = window.__fetch || window.fetch;
        const kept = new Map();
        let held = [];
        window.fetch = async (u, i) => {
          const url = String(u);
          if (!/\\/api\\/v3\\/(usage|system|reports\\/)/.test(url)) return window.__fetch(u, i);
          let body = kept.get(url);
          if (!body) {
            const d = await (await window.__fetch(u, i)).json();
            d.nonce = '${shown}';
            if (url.includes('/api/v3/usage')) d.quota.week_used = 111222333;
            if (url.includes('/api/v3/system')) d.notifications.unshift({ ts: d.generated_at, kind: 'note', text: 'invented note of the ${shown} round' });
            body = kept.get(url) || JSON.stringify(d);
            kept.set(url, body);
          }
          if (url.includes('${shown}') || url.includes('/reports/')) {
            await new Promise((done) => { held.push(done); if (held.length === 1) setTimeout(() => { for (const f of held.splice(0)) f(); }, 300); });
          }
          return new Response(body, { headers: { 'Content-Type': 'application/json' } });
        };
        const drawn = window.__drawn = { shown: [], hidden: 0 };
        let frame = 0;
        const tick = () => { frame++; if (window.__drawn === drawn) requestAnimationFrame(tick); };
        requestAnimationFrame(tick);
        window.__watch = [
          new MutationObserver((all) => { for (const m of all) for (const x of m.addedNodes) if (x.classList && x.classList.contains('v3o-grid')) drawn.shown.push(frame); }),
          new MutationObserver((all) => { for (const m of all) for (const x of m.addedNodes) if (x.classList && x.classList.contains('v3o-grid')) drawn.hidden++; })
        ];
        window.__watch[0].observe(document.querySelector('#section-${shown} .v3o-page'), { childList: true });
        // (The page's own clocks may go on writing their words: a drawing brings a new grid of cards.)
        window.__watch[1].observe(document.querySelector('#section-${hidden} .v3o-page'), { childList: true, subtree: true });
      })()`;

async function aRoundDrawsOnceAFrame(c) {
  const { h, E, go, section, idle, tap } = c;
  // What a round brings is drawn once a frame, and a hidden page is not drawn.
  for (const [shown, hidden] of [
    ['system', 'usage'],
    ['usage', 'system'],
  ]) {
    await go('#/' + shown, section(shown));
    await sleep(1500);
    // Both pages read a new answer, the same at every reading of this pass, with
    // a value of this pass in it. The shown page's answers come together, as
    // they do when everything is read at once.
    const want = hidden === 'usage' ? '111,222,333' : 'invented note of the ' + shown + ' round';
    await E(standInRound(shown, hidden));
    await tap();
    await h.until(idle, 16000);
    await sleep(600);
    const drawn = await E(
      `(() => { const d = window.__drawn; window.__drawn = null; for (const w of window.__watch) w.disconnect(); return d; })()`,
    );
    h.check(
      `${shown}: what one round brings is drawn once a frame`,
      drawn.shown.length > 0 && new Set(drawn.shown).size === drawn.shown.length,
      JSON.stringify(drawn),
    );
    h.check(`${hidden}, not shown: a round draws nothing on it`, drawn.hidden === 0, JSON.stringify(drawn));
    // The answers stay as the round read them: only what the round brought can show the value.
    await go('#/' + hidden, section(hidden));
    h.check(
      `${hidden}: shown again, it has what the round brought`,
      await h.until(`document.querySelector('#section-${hidden} .v3o-page').textContent.includes('${want}')`, 5000),
      want,
    );
    await E(`window.fetch = window.__fetch`);
  }
}

async function aPageLeftBeforeItsFrame(c) {
  const { h, E, go, section, idle, again } = c;
  // A page left between an answer and its frame is drawn when it is shown.
  for (const [id, other] of [
    ['usage', 'system'],
    ['system', 'usage'],
  ]) {
    await go('#/' + id, section(id));
    await sleep(1500);
    // The frames the page asks for are held back, so that it can be left first.
    await E(`(() => {
        window.__fetch = window.__fetch || window.fetch;
        window.fetch = async (u, i) => {
          if (!String(u).includes('/api/v3/${id}')) return window.__fetch(u, i);
          const d = await (await window.__fetch(u, i)).json();
          if (d.quota) d.quota.week_used = 222333444;
          if (d.notifications) d.notifications.unshift({ ts: d.generated_at, kind: 'note', text: 'invented late note' });
          return new Response(JSON.stringify(d), { headers: { 'Content-Type': 'application/json' } });
        };
        const raf = window.__raf = window.requestAnimationFrame;
        const held = window.__held = [];
        window.requestAnimationFrame = (f) => (f.name === 'draw' ? held.push(f) : raf.call(window, f));
      })()`);
    await again();
    const asked_ = await h.until(`window.__held.length > 0`, 8000);
    await go('#/' + other, section(other));
    const late = await E(`new Promise((done) => {
        let grids = 0;
        const watch = new MutationObserver((all) => { for (const m of all) for (const x of m.addedNodes) if (x.classList && x.classList.contains('v3o-grid')) grids++; });
        watch.observe(document.querySelector('#section-${id} .v3o-page'), { childList: true, subtree: true });
        window.requestAnimationFrame = window.__raf;
        for (const f of window.__held) requestAnimationFrame(f);
        requestAnimationFrame(() => setTimeout(() => { watch.disconnect(); done(grids); }));
      })`);
    h.check(
      `${id}: left before the frame of an answer, it is not drawn while hidden`,
      asked_ && late === 0,
      JSON.stringify({ asked: asked_, grids: late }),
    );
    await go('#/' + id, section(id));
    const value = id === 'usage' ? '222,333,444' : 'invented late note';
    h.check(
      `${id}: left before the frame of an answer, it has it when shown`,
      await h.until(`document.querySelector('#section-${id} .v3o-page').textContent.includes('${value}')`, 5000),
      value,
    );
    await h.until(idle, 16000);
    await E(`window.fetch = window.__fetch`);
  }
}

async function theFrameThatChangesThePage(c) {
  const { h, E, go, section } = c;
  // The frame that changes the page does not restyle the diagram it leaves.
  await go('#/agents', section('agents'));
  await sleep(1000);
  const reach = `(() => {
      const s = document.getElementById('section-agents');
      return { behind: s.hasAttribute('data-behind'), stops: [...s.querySelectorAll('.ag-cv, .ag-open')].filter((n) => n.tabIndex >= 0).length };
    })()`;
  const change = await E(`new Promise((done) => {
      addEventListener('hashchange', () => {
        const s = document.getElementById('section-agents'), at = { behind: s.hasAttribute('data-behind') };
        requestAnimationFrame(() => setTimeout(() => setTimeout(() => done({ at, later: ${reach} }))));
      }, { once: true });
      location.hash = '#/usage';
    })`);
  h.check(
    'the diagram left behind is put out of reach after the page change, not in it',
    !change.at.behind && change.later.behind && change.later.stops === 0,
    JSON.stringify(change),
  );
  await go('#/agents', section('agents'));
  await sleep(200);
  const back = await E(reach);
  h.check('...and back on it, it is in reach', !back.behind && back.stops > 1, JSON.stringify(back));
  Object.assign(c, { reach });
}

async function leftBeforeTheFrameAfterItIsShown(c) {
  const { h, E, go, section } = c;
  // The page changes within the call, so that it can come before the frame the diagram asked for.
  const jump = `((hash) => { const oldURL = location.href; history.replaceState(history.state, '', hash); dispatchEvent(new HashChangeEvent('hashchange', { oldURL, newURL: location.href })); })`;
  await go('#/usage', section('usage'));
  await sleep(500);
  const taken = await E(`new Promise((done) => {
      const s = document.getElementById('section-agents'), jump = ${jump}, focused = [];
      const note = (e) => focused.push(e.target.className);
      if (document.activeElement) document.activeElement.blur();
      s.addEventListener('focusin', note);
      jump('#/agents');
      const free = document.activeElement === document.body;
      jump('#/usage');
      const left = s.hidden;
      requestAnimationFrame(() => setTimeout(() => setTimeout(() => { s.removeEventListener('focusin', note); done({ free, left, focused }); })));
    })`);
  h.check(
    'left before the frame after it is shown, the diagram takes no focus',
    taken.free && taken.left && !taken.focused.length,
    JSON.stringify(taken),
  );
  Object.assign(c, { jump });
}

async function backBeforeItWasPutOutOfReach(c) {
  const { h, E, reach, go, section, jump } = c;
  // Back before the diagram was put out of reach: at once, and one frame on,
  // when its frame has come and the timer that frame set has not run.
  for (const [when, later] of [
    ['at once', 'f()'],
    ['within one frame', 'requestAnimationFrame(f)'],
  ]) {
    await go('#/agents', section('agents'));
    await sleep(500);
    const kept = await E(`new Promise((done) => {
        const s = document.getElementById('section-agents'), jump = ${jump};
        jump('#/usage');
        const left = s.hidden;
        const f = () => {
          jump('#/agents');
          requestAnimationFrame(() => setTimeout(() => setTimeout(() => done({ left, ...${reach} }))));
        };
        ${later};
      })`);
    h.check(`left and back ${when}: the diagram stays in reach`, kept.left && !kept.behind && kept.stops > 1, JSON.stringify(kept));
  }
}

async function aSourceThatCouldNotBeRead(c) {
  const { h, E, go, section, idle, amber, clear, why, again } = c;
  // A request whose address holds `part` is answered by `answer` until then.
  const answering = (part, answer) =>
    E(
      `window.__fetch = window.__fetch || window.fetch; window.fetch = (u, i) => String(u).includes('${part}') ? ${answer} : window.__fetch(u, i)`,
    );
  const asBefore = () => E(`window.fetch = window.__fetch || window.fetch`);
  await go('#/usage', section('usage'));
  await sleep(1000);

  await answering(
    '/api/refresh',
    `Promise.resolve(new Response(JSON.stringify({ ok: false, sources: [{ name: 'usage', ok: false, error: 'invented failure' }] }), { headers: { 'Content-Type': 'application/json' } }))`,
  );
  await again();
  h.check(
    'a source the server could not read turns the status amber with its reason',
    (await h.until(`${idle} && ${amber}`, 16000)) && (await why()).includes('invented failure'),
    await why(),
  );
  await asBefore();
  await go('#/system', section('system'));
  await go('#/usage', section('usage'));
  h.check('its next good reading takes the warning off, without another press', await h.until(clear, 8000), await why());

  await answering('/api/v3/usage', `new Promise((done) => { window.__release = () => done(window.__fetch(u, i)); })`);
  await again();
  h.check(
    'a request held past 15 s ends the round and says what was not read',
    (await h.until(`${idle} && ${amber}`, 19000)) && (await why()).includes('not read after 15 s'),
    await why(),
  );
  await asBefore();
  await E(`window.__release && window.__release()`);
  h.check('the late answer takes the warning off, without another press', await h.until(clear, 8000), await why());
  Object.assign(c, { answering, asBefore });
}

async function aDraftThatCouldNotBeRead(c) {
  const { h, E, go, atList, idle, amber, clear, why, again, answering, asBefore } = c;
  // A draft that could not be read, left by Back.
  await go('#/pr-previews', atList('pr-previews'));
  await answering(
    '/api/prdrafts/draft/',
    `Promise.resolve(new Response('{"error":"invented failure"}', { status: 500, headers: { 'Content-Type': 'application/json' } }))`,
  );
  await E(`document.querySelector('#section-pr-previews .section-body a[href^="#/pr-previews/"]').click()`);
  await sleep(500);
  await again();
  h.check('a draft that cannot be read turns the status amber', await h.until(amber, 16000), await why());
  await h.until(idle, 16000);
  await E(`window.dispatchEvent(new Event('argus:back'))`);
  h.check(
    'left by Back, the list is not said to be out of date',
    (await h.until(atList('pr-previews'), 8000)) && (await h.until(clear, 8000)),
    await why(),
  );
  await asBefore();
}

// What shows of the focus.
const FOCUS = `(() => { const a = document.activeElement, s = getComputedStyle(a), seen = (sel) => { const n = document.querySelector(sel); return !!n && !n.hidden && getComputedStyle(n).visibility === 'visible'; }; return { on: a === document.body ? 'BODY' : a.id || a.classList[0] || a.tagName, shown: document.querySelector('.skip-link').getBoundingClientRect().bottom > 0, ring: s.outlineStyle !== 'none' && s.outlineColor !== 'rgba(0, 0, 0, 0)', tip: seen('#tooltip'), table: seen('#fresh-pop'), dialog: !!document.querySelector('#preferences[open]') }; })()`;

// Ways to put the focus somewhere, to read what shows of it and to start over.
function focusTools(h, base) {
  const E = (x) => h.evaluate(x);
  const focus = async (what, ok) => {
    await sleep(400);
    const f = await E(FOCUS);
    h.check(what, ok(f), JSON.stringify(f));
  };
  const give = (sel) => E(`document.querySelector('${sel}').focus()`);
  const nothing = (f) => f.on === 'BODY' && !f.shown && !f.ring && !f.tip && !f.table;
  // A page where nothing takes the focus by itself.
  const CALM = base + '#/containers';
  const fresh = async () => {
    await h.page('Page.navigate', { url: 'about:blank' });
    h.check('the page loads again', await h.load(CALM), h.problems.join(' / '));
  };
  return { focus, give, nothing, fresh };
}

// The three ways back from an opened page, and a walk through each of them.
function waysBack(c) {
  const { h, E } = c;
  // Each way back, each time from a fresh opening.
  const WAYS = {
    'the back link': async () => {
      const at = await h.center('.section-head:not([hidden]) .page-back');
      await h.click(...at);
    },
    Escape: async () => {
      await E(`document.activeElement && document.activeElement.blur()`);
      await h.key('Escape');
    },
    'argus:back': async () => E(`window.dispatchEvent(new Event('argus:back'))`),
  };
  // open(), then each way back; kept() must read the same as before.
  const returns = async (what, open, back, kept) => {
    for (const [way, leave] of Object.entries(WAYS)) {
      const before = await E(kept);
      await open();
      await sleep(300);
      await leave();
      const there = await h.until(back, 8000);
      await sleep(400);
      const after = await E(kept);
      h.check(
        `${c.size} ${what}: ${way} returns with ${before} as it was`,
        there && after === before,
        there ? 'now ' + after : 'did not return',
      );
      if (!there) return;
    }
  };
  return { WAYS, returns };
}

// The ways through the pages, and the look at the bar taken at each of them.
function barTools(c) {
  const { h, E } = c;
  const look = async (name) => {
    await sleep(500);
    const x = await E(TITLE_X);
    if (name.startsWith('opened-')) {
      const back = await E(backPlace(32));
      h.check(
        `${c.size} ${name}: the back button is round, on the page left of the content, over none of it, also when scrolled`,
        back.length === 0,
        back.join('; '),
      );
      h.check(`${c.size} ${name}: the title stands where it did on the page behind`, x === c.behind, x + ', before ' + c.behind);
    } else c.behind = x;
    const bar = await E(BAR);
    h.check(`${c.size} ${name}: one bar, nothing overlaps or leaves it`, bar.length === 0, bar.join('; '));
    const drag = await E(DRAG);
    h.check(`${c.size} ${name}: empty parts move the window, controls do not`, drag.length === 0, drag.join('; '));
    await h.shot(name + '-' + c.size);
  };
  const go = async (hash, ready) => {
    await E(`location.hash = '${hash}'`);
    const ok = await h.until(ready, 12000);
    if (!ok) h.check(`${c.size} ${hash} opens`, false, await E(`document.querySelector('.section.is-current').innerText.slice(0, 200)`));
    return ok;
  };
  const section = (id) => `document.body.dataset.section === '${id}'`;
  const doc = (kind) => `!!document.querySelector('.dc[data-kind="${kind}"] .dc-scroll:not(.is-part)')`;
  const atList = (id) => `${section(id)} && !document.querySelector('.section-head[data-page="${id}"] .page-back:not([hidden])')`;

  const { WAYS, returns } = waysBack(c);
  // A press goes where a person sees the thing: after a frame is painted. A diagram shown again after
  // the window changed size takes its new place in that first frame.
  const click = async (sel) => {
    await E(`new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))`);
    const at = await E(
      `(() => { const n = document.querySelector(${JSON.stringify(sel)}); if (!n) return null; n.scrollIntoView({ block: 'nearest' }); const r = n.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`,
    );
    if (!at) throw new Error('nothing to click: ' + sel);
    await h.click(...at);
  };
  return { look, go, section, doc, atList, WAYS, returns, click };
}

/** Every page at every size, the ways back, and the bar in narrow windows and the app's. */
async function theBarOnEveryPage(c) {
  const { h, srv, go, doc, section, atList } = c;
  for (const [w, ht] of SIZES) {
    await everyPageAtOneSize(c, w, ht);
  }
  // Back: named after where it lands, adds no history, and the browser's
  // back after it does not reopen the page just left
  await backFromDocuments(c);
  await backFromContainers(c);
  await backFromDrafts(c);

  // Narrow: a warning, in the middle of the page, stays beside the back button.
  await aLongWarningBesideTheBackButton(c);

  // Narrow: the file tree is a drawer under the bar and, where the rail
  // is shown, beside it: whole, over the page and the back button
  await theFileTreeDrawer(c);

  // 760: the word before an id goes before the title is cut.
  await theWordBeforeAnId(c);

  // A coordinator's count is no id: it goes, as a quiet word, before the title is cut.
  await aCoordinatorsCount(c);
  await thePhonesBar(c);
  await theMemoryHeadInTheWindow(c);
  await theMascotInEveryOutfit(c);
  await refreshStaysInPlace(c);
  await theWindowsMenuEvents(c);
  await checkPress(h, { base: srv.base, go, doc, section, atList });
  await theMarkOfAPress(c);

  h.check('no problems in the page', h.problems.length === 0, h.problems.join(' / '));
}

/** What a round of reading does to the pages, and what a reading that fails leaves. */
async function theRoundsOfReading(c) {
  // A reading that fails: the old numbers stay, the one status says why.
  await aReadingThatFails(c);

  // One round reads every source of every page that was opened.
  await oneRoundReadsEverySource(c);

  // One click asks each feed once; another while it turns starts nothing.
  await oneClickAsksEachFeedOnce(c);
  await aRoundKeepsScrollAndSelection(c);
  await aRoundDrawsOnceAFrame(c);
  await aPageLeftBeforeItsFrame(c);
  await theFrameThatChangesThePage(c);
  await leftBeforeTheFrameAfterItIsShown(c);
  await backBeforeItWasPutOutOfReach(c);
  await aSourceThatCouldNotBeRead(c);
  await aDraftThatCouldNotBeRead(c);
}

Harness.main(async (h) => {
  const E = (x) => h.evaluate(x);
  const sock = path.join(sockDir, 'colima.sock');
  const fake = await runtime(sock);
  try {
    const bin = h.build();
    const cfg = h.writeConfig('bar', {
      version: 1,
      source: { kind: 'demo' },
      logo: { outfits: true },
      containers: { socket: sock, stacks: { enabled: true, dir: stackDir } },
      bots: [
        { id: 'keeper', name: 'Keeper' },
        { id: 'scribe', name: 'Scribe', parent: 'keeper' },
      ],
    });
    const srv = await h.serve(bin, ['-config', cfg], 0, { DOCKER_HOST: '' });
    const c = { h, E, unlinked: process.argv.includes('--unlinked'), size: '', behind: 0 }; // behind: where the title of the pages stands
    const asked = [];
    const paused = []; // the requests a check holds
    await h.browser({
      // The reads that fail for want of an agent system, and the server stopped under the page.
      ignoreLog: (t) => c.unlinked && /\/api\/|ERR_CONNECTION_REFUSED/.test(t),
      onMessage: (m) => {
        if (m.method === 'Fetch.requestPaused') paused.push(m.params.requestId);
        if (m.method === 'Network.requestWillBeSent') asked.push(m.params.request.method + ' ' + new URL(m.params.request.url).pathname);
      },
    });
    await h.page('Network.enable');
    await h.viewport(...SIZES[0]);
    h.check('the page loads', await h.load(srv.base), h.problems.join(' / '));
    if (process.argv.includes('--walk')) return await walkBar(h, srv.base);
    // What the rail says waits: on a server of its own, for it answers a question.
    const needs = async () => checkNeeds(h, (await h.serve(bin, ['-config', cfg, '-no-containers'])).base, asked);
    if (process.argv.includes('--needs')) return await needs();
    if (c.unlinked) return await checkUnlinked(h, bin, paused);

    Object.assign(c, { srv, asked, ...focusTools(h, srv.base) });
    await theSkipLinkInABrowser(c);
    await theSkipLinkInTheAppsWindow(c);
    await thePlacesThatKeepTheFocus(c);

    Object.assign(c, barTools(c));
    const { go, doc, section, atList } = c;
    if (process.argv.includes('--press')) return await checkPress(h, { base: srv.base, go, doc, section, atList });
    if (process.argv.includes('--outfits')) return await theMascotInEveryOutfit(c);

    await theBarOnEveryPage(c);
    await theRoundsOfReading(c);
    await walkBar(h, srv.base);
    await needs();
    c.unlinked = true;
    await checkUnlinked(h, bin, paused);
  } finally {
    fake.closeAllConnections();
    fake.close();
    rmSync(sockDir, { recursive: true, force: true });
  }
});
