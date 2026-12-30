#!/usr/bin/env node
// Headless browser check of how fresh the page is. The top bar
// says how long ago what the page shows was last read and found right ("Updated 12s ago", "No updates yet"); a source whose checks stopped,
// or a heartbeat that stopped, turns the dot amber and names it ("Stalled
// · Containers not checked for 5m"); a quiet team never does; a lost
// connection keeps its own words. Hovering or focusing the label shows a
// small table of every source's last check and last change.
//
//   node test/browser/fresh.mjs [--out DIR] [--chrome PATH] [--theme light|dark]
//
// It builds the program and starts it with the built-in "studio" example
// (invented bots, demo source) on a free 127.0.0.1 port, holds the page's
// stream and feeds it invented heartbeats (the page's own store, fake
// clock: the harness's movable clock), so every situation is exact:
// fresh, quiet for hours, no events yet, a stalled source, a lost
// heartbeat, a lost connection. Needs Node 22+ and Chrome.

import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { Harness, sleep } from './lib/harness.mjs';

// Installed before the page's own scripts: the page never hears the
// stream's "activity" messages, so "no events yet" is exact (the demo
// would otherwise invent an event now and then).
const deaf = `(() => {
  const add = EventSource.prototype.addEventListener;
  EventSource.prototype.addEventListener = function (name, ...rest) { if (name === 'activity') return; return add.call(this, name, ...rest); };
})();`;

const STORE = `const S = await import('/app/store.js');`;

// The audits here are of the top bar, its popovers and the other pages; the Agents canvas has its own look (finished boxes are faded on purpose).
const CANVAS = ['.ag-stage'];

async function openTheFreshPage(ctx) {
  const { h } = ctx;
  const bin = h.build();
  const { base } = await h.serve(bin, ['-example', 'studio']);
  console.log('program: ' + base + ' (example studio)');
  await h.browser();
  await h.page('Page.addScriptToEvaluateOnNewDocument', { source: deaf });
  const E = (x) => h.evaluate(x);
  await h.viewport(1470, 900);
  if (!h.check('the page loads', await h.load(base), h.problems.join(' / '))) return false;
  Object.assign(ctx, { bin, base, E });
  return true;
}

// The program's own table, before the made-up ones: the feed was read, so it has a last change.
async function theProgramsOwnTable(ctx) {
  const { h, E } = ctx;
  const workRow = `[...document.querySelectorAll('#fresh-pop tr[data-source="work"] td')].map((c) => c.textContent)`;
  h.check(
    'the work feed says when its content last changed once it was read, not "never"',
    await h.until(`/^(just now|\\d+[smh].* ago)$/.test((${workRow})[1] || '')`, 8000),
    JSON.stringify(await E(workRow)),
  );
}

async function aMadeUpFeed(ctx) {
  const { E } = ctx;
  await E(`(async () => { ${STORE} S.holdForTest(true); })()`);

  // Feeds the page one made-up heartbeat (and a state that carries the same
  // table): every source with how long ago it was checked and changed (ms,
  // null: never), judged by the server's own clock (serverTime now).
  const feed = (rows) =>
    E(`(async () => { ${STORE}
    const now = Date.now();
    const iso = (ago) => (ago == null ? null : new Date(now - ago).toISOString());
    const sources = ${JSON.stringify(rows)}.map(([id, name, every, checked, changed, idle]) => ({ id, name, everySeconds: every, checkedAt: iso(checked), changedAt: iso(changed), idle: !!idle }));
    const st = JSON.parse(JSON.stringify(S.store.state));
    st.serverTime = new Date(now).toISOString();
    st.updatedAt = iso(1000); st.delayed = false;
    st.live = Object.assign({}, st.live, { notified: true, polled: [], refreshSeconds: 15, fresh: sources });
    S.inject('state', st);
    S.inject('heartbeat', { serverTime: st.serverTime, updatedAt: st.updatedAt, delayed: false, sources });
  })()`);
  const look = () =>
    E(`(() => { const b = document.querySelector('.live'); const p = document.getElementById('fresh-pop'); const cs = getComputedStyle(p);
    return { text: document.getElementById('live-text').textContent, mode: b.dataset.mode, color: getComputedStyle(b).color, dot: getComputedStyle(document.getElementById('live-dot')).backgroundColor,
      label: b.getAttribute('aria-label') || '', popShown: cs.visibility === 'visible' && Number(cs.opacity) > 0.9 && !p.hidden,
      rows: [...p.querySelectorAll('tbody tr')].map((r) => ({ id: r.dataset.source, stalled: r.classList.contains('stalled'), cells: [...r.children].map((c) => c.textContent) })),
      heads: [...p.querySelectorAll('thead th')].map((c) => c.textContent) }; })()`);
  const S = 1000,
    M = 60 * S,
    H = 60 * M;
  const sources = (over = {}) => [
    ['orca', 'Orca', 15, over.orca ?? 1 * S, 12 * S],
    ['runs', 'Logs and runs', 15, over.runs ?? 1 * S, 20 * M],
    ['mail', 'Mail', 5, over.mail ?? 2 * S, 3 * M],
    // The task board is still checked by the server when it is configured, but no page shows it: it is never named.
    ['board', 'Task board', 5, over.board ?? 2 * S, 3 * M],
    ['containers', 'Containers', 3, over.containers ?? 1 * S, 2 * H],
    ['drafts', 'PR drafts', 2, over.drafts ?? 1 * S, null],
  ];
  Object.assign(ctx, { feed, look, S, M, H, sources });
}

async function beforeTheFirstReading(ctx) {
  const { h, feed, look, sources } = ctx;
  await feed(sources().map((r) => [r[0], r[1], r[2], null, null]));
  await sleep(250);
  ctx.l = await look();
  h.check(
    'before the first reading it reads "No updates yet"',
    ctx.l.text === 'No updates yet' && ctx.l.mode === 'live',
    JSON.stringify(ctx.l),
  );
  await h.shot('fresh-none');
}

async function aFreshReading(ctx) {
  const { h, E, feed, look, S, sources } = ctx;
  await feed(sources({ orca: 13 * S, runs: 13 * S, mail: 12 * S, containers: 8 * S, drafts: 5 * S }));
  await sleep(250);
  ctx.l = await look();
  const n1 = Number((/Updated (\d+)s ago/.exec(ctx.l.text) || [])[1]);
  await sleep(2300);
  const l2 = await look();
  const n2 = Number((/Updated (\d+)s ago/.exec(l2.text) || [])[1]);
  h.check(
    'it reads "Updated <age> ago" and ticks every second in the first minute',
    ctx.l.mode === 'live' && n1 >= 5 && n1 <= 7 && n2 > n1,
    JSON.stringify({ l: ctx.l, l2 }),
  );
  const colourOf = (v) =>
    E(
      `(() => { const e = document.createElement('i'); e.style.background = 'var(${v})'; document.body.append(e); const c = getComputedStyle(e).backgroundColor; e.remove(); return c; })()`,
    );
  h.check('its dot is the calm green', ctx.l.dot === (await colourOf('--green')), JSON.stringify(ctx.l.dot));
  await h.audit('fresh label, calm', CANVAS);
  Object.assign(ctx, { colourOf });
}

async function theTableOnHover(ctx) {
  const { h, feed, look, sources } = ctx;
  await feed(sources());
  await h.move(...(await h.center('.live')), 4);
  await h.until(`getComputedStyle(document.getElementById('fresh-pop')).visibility === 'visible'`, 1500);
  await sleep(250);
  ctx.l = await look();
  const ids = ctx.l.rows.map((r) => r.id).join(',');
  h.check(
    'hovering the label shows the table: one row per source, last checked and last change',
    ctx.l.popShown && ids === 'orca,runs,mail,containers,drafts' && ctx.l.heads.join('|') === 'Source|Last checked|Last change',
    JSON.stringify(ctx.l),
  );
  h.check(
    'the rows say how long ago each was checked and changed ("never" where nothing happened)',
    /^(just now|\ds ago)$/.test(ctx.l.rows[0].cells[1]) &&
      /^1\ds ago$/.test(ctx.l.rows[0].cells[2]) &&
      ctx.l.rows[3].cells[2] === '2h ago' &&
      ctx.l.rows[4].cells[2] === 'never',
    JSON.stringify(ctx.l.rows),
  );
  await h.audit('the freshness table, open', CANVAS);
  await h.shot('fresh-table');
  await h.move(700, 500, 2);
  await sleep(300);
  ctx.l = await look();
  h.check('moving away hides it', !ctx.l.popShown, JSON.stringify(ctx.l));
}

// The same by keyboard and for screen readers.
async function theTableByKeyboard(ctx) {
  const { h, E, look } = ctx;
  await E(`document.querySelector('.live').focus()`);
  await sleep(250);
  ctx.l = await look();
  const desc = await E(
    `(() => { const b = document.querySelector('.live'); const d = document.getElementById(b.getAttribute('aria-describedby')); return { tab: b.tabIndex, table: !!(d && d.querySelector('table')), role: d && d.getAttribute('role'), scope: !!d.querySelector('th[scope="row"]') }; })()`,
  );
  h.check(
    'keyboard focus shows the same table, and screen readers get it through aria-describedby',
    ctx.l.popShown && desc.tab === 0 && desc.table && desc.role === 'tooltip' && desc.scope,
    JSON.stringify({ l: ctx.l.popShown, desc }),
  );
  await E(`document.activeElement.blur()`);
}

// Pinned, the popover closes on Escape wherever the focus is, and the page
// under it stays. A shown tooltip still takes the key first.
async function aPinnedTable(ctx) {
  const { h, E } = ctx;
  const pinned = () => E(`document.querySelector('.live-box').classList.contains('pinned')`);
  await E(`location.hash = '#/agents/task/T-41'`);
  await sleep(800);
  await h.click(...(await h.center('.live')));
  await E(`document.activeElement.blur()`);
  const tipShown = `!!document.getElementById('tooltip') && !document.getElementById('tooltip').hidden`;
  await h.move(...(await h.center('.rail [data-tip]')));
  const tipped = await h.until(tipShown, 3000);
  await h.key('Escape');
  h.check(
    'a shown tooltip takes Escape before the pinned popover',
    tipped && !(await E(tipShown)) && (await pinned()),
    JSON.stringify([tipped, await pinned()]),
  );
  await h.key('Escape');
  await sleep(500);
  h.check(
    'Escape anywhere closes the pinned popover and leaves the opened page',
    !(await pinned()) && (await E('location.hash')) === '#/agents/task/T-41',
    JSON.stringify([await pinned(), await E('location.hash')]),
  );
  Object.assign(ctx, { pinned });
}

// However it was opened, Escape closes it, and it stays closed under the
// pointer and the focus that are still there; asked again, it opens.
async function escapeHoweverItWasOpened(ctx) {
  const { h, E, pinned } = ctx;
  const popOpen = () => E(`getComputedStyle(document.getElementById('fresh-pop')).visibility === 'visible'`);
  const liveAt = await h.center('.live');
  await E(`document.activeElement.blur()`);
  for (const [how, openIt] of /** @type {[string, () => Promise<unknown>][]} */ ([
    [
      'a click, the pointer left on it',
      async () => {
        await h.move(...liveAt, 4);
        await h.click(...liveAt);
      },
    ],
    [
      'hovering',
      async () => {
        await h.move(700, 500, 2);
        await h.move(...liveAt, 4);
      },
    ],
    [
      'the keyboard focus',
      async () => {
        await h.move(700, 500, 2);
        await E(`document.activeElement.blur()`);
        await E(`document.querySelector('.live').focus({ focusVisible: true })`);
      },
    ],
  ])) {
    await openIt();
    await sleep(300);
    const before = await popOpen();
    await h.key('Escape');
    await sleep(300);
    const after = await popOpen();
    await h.move(700, 500, 2);
    await sleep(300);
    const away = await popOpen();
    h.check(
      `Escape closes the popover opened by ${how}`,
      before && !after && !away && !(await pinned()) && (await E('location.hash')) === '#/agents/task/T-41',
      JSON.stringify({ before, after, away, hash: await E('location.hash') }),
    );
  }
  h.check('Escape leaves the focus on the status button', await E(`document.activeElement === document.querySelector('.live')`));
  Object.assign(ctx, { popOpen, liveAt });
}

// The window is left and found again: its focus is told once more.
async function comingBack(ctx) {
  const { h, E, popOpen, liveAt } = ctx;
  await E(
    `(() => { const b = document.activeElement; window.dispatchEvent(new Event('blur')); b.dispatchEvent(new FocusEvent('focus')); })()`,
  );
  await sleep(300);
  h.check(
    'coming back to the window does not show the closed popover',
    !(await popOpen()) && (await E(`document.querySelector('.live').matches(':focus-visible')`)),
  );
  await E(`document.activeElement.blur(), document.querySelector('.live').focus({ focusVisible: true })`);
  await sleep(300);
  h.check('the keyboard coming back to the button shows it again', await popOpen());
  await h.key('Escape');
  await E(`document.activeElement.blur()`);
  await h.move(...liveAt, 4);
  await sleep(300);
  h.check('the pointer coming back shows it again', await popOpen());
  await h.move(700, 500, 2);
  await E(`location.hash = '#/agents'`);
  await sleep(500);
}

async function noSourceHasReported(ctx) {
  const { h, feed } = ctx;
  await feed([]);
  await sleep(250);
  await h.move(...(await h.center('.live')), 4);
  await h.until(
    `getComputedStyle(document.getElementById('fresh-pop')).visibility === 'visible' && /No source has reported yet/.test(document.getElementById('fresh-pop').textContent)`,
    1500,
  );
  const noSrc = await h.sadSlimes('#fresh-pop');
  h.check(
    'the popover with no source reported yet draws the sad face, at rest, under the pointer and after a click',
    noSrc.ok,
    noSrc.detail,
  );
  await h.move(700, 500, 2);
}

// A source never read that nobody is reading has no row; one still waiting
// for its first reading has, and then nothing says all are checked.
async function aSourceNeverRead(ctx) {
  const { h, E, feed, look, sources } = ctx;
  const whyText = `(document.querySelector('#fresh-pop .fresh-why') || {}).textContent || ''`;
  await feed([...sources().slice(0, 3), ['clones', 'PR clones', 60, null, null, true]]);
  await sleep(250);
  ctx.l = await look();
  h.check(
    'a source never checked and not being read has no row',
    ctx.l.rows.map((r) => r.id).join() === 'orca,runs,mail' && /checked on time/.test(await E(whyText)),
    JSON.stringify(ctx.l.rows),
  );
  await feed([...sources().slice(0, 3), ['drafts', 'PR drafts', 2, null, null]]);
  await sleep(250);
  ctx.l = await look();
  h.check(
    'one awaiting its first reading is listed, and nothing says every source was checked',
    ctx.l.rows.length === 4 && (await E(whyText)) === '' && !/checked on time/.test(ctx.l.label),
    JSON.stringify([ctx.l.rows, ctx.l.label]),
  );
}

async function aQuietTeam(ctx) {
  const { h, feed, look, M, H, sources } = ctx;
  await feed(sources().map((r) => [r[0], r[1], r[2], r[3], 5 * H + 5 * M]));
  await sleep(250);
  ctx.l = await look();
  h.check(
    'a quiet team never turns it amber, and a change hours old is not the age shown',
    /^Updated [1-3]s ago$/.test(ctx.l.text) && ctx.l.mode === 'live',
    JSON.stringify(ctx.l),
  );
  await h.audit('quiet for hours', CANVAS);
}

// Checked just now, no change for 17 minutes (the false alarm of a live page): Live, one status button, no delayed words anywhere.
async function checkedButUnchanged(ctx) {
  const { h, E, feed, look, S, M, sources } = ctx;
  await feed(sources().map((r) => [r[0], r[1], r[2], 1 * S, 17 * M]));
  await sleep(250);
  ctx.l = await look();
  const only = await E(
    `({ buttons: document.querySelectorAll('.tb-controls .live').length, chip: !!document.getElementById('delay-chip'), pop: !!document.getElementById('delay-pop'), why: document.querySelector('.fresh-why').textContent, warn: document.querySelectorAll('.fresh-table tr.stalled').length })`,
  );
  h.check(
    'sources checked just now but quiet for 17 minutes read the age of the check, never Delayed, and there is only the one status button',
    ctx.l.mode === 'live' &&
      /^Updated [1-3]s ago$/.test(ctx.l.text) &&
      !/Delayed/.test(ctx.l.label) &&
      only.buttons === 1 &&
      !only.chip &&
      !only.pop &&
      only.warn === 0 &&
      /checked on time/.test(only.why),
    JSON.stringify({ l: ctx.l, only }),
  );
}

// A stalled source: the containers not checked for 5 minutes (they
// are checked every 3 s); the others are fine.
async function aStalledSource(ctx) {
  const { h, E, feed, look, M, sources, colourOf } = ctx;
  await feed(sources({ containers: 5 * M }));
  await sleep(250);
  ctx.l = await look();
  h.check(
    'a source not checked for 3 of its intervals turns it amber and counts it: "Delayed · 1"',
    ctx.l.mode === 'stale' && ctx.l.text === 'Delayed · 1' && /Containers not checked for 5m/.test(ctx.l.label),
    JSON.stringify(ctx.l),
  );
  h.check(
    'the amber colour is the warning colour, light and dark',
    ctx.l.dot === (await colourOf('--warn-dot')),
    JSON.stringify(ctx.l.dot),
  );
  await h.move(...(await h.center('.live')), 4);
  await h.until(`getComputedStyle(document.getElementById('fresh-pop')).visibility === 'visible'`, 1500);
  await sleep(250);
  ctx.l = await look();
  const stalledRow = ctx.l.rows.find((r) => r.id === 'containers');
  h.check(
    'the popover merges both: a one-line explanation names the delayed source and the table highlights it',
    /Containers not checked for 5m/.test(await E(`document.querySelector('.fresh-why').textContent`)) && ctx.l.popShown,
    JSON.stringify(ctx.l),
  );
  h.check(
    'the table marks the stalled source',
    stalledRow && stalledRow.stalled && /delayed/.test(stalledRow.cells[1]) && ctx.l.rows.filter((r) => r.stalled).length === 1,
    JSON.stringify(ctx.l.rows),
  );
  await h.audit('stalled source, table open', CANVAS);
  await h.shot('fresh-stalled');
  await h.move(700, 500, 2);
}

// The worst one is named when two stall; just under 3 intervals is fine.
async function theWorstOfSeveral(ctx) {
  const { h, feed, look, S, M, sources } = ctx;
  await feed(sources({ mail: 14 * S, drafts: 5 * S }));
  await sleep(250);
  ctx.l = await look();
  h.check(
    'a source late by less than 3 of its intervals is not stalled (14 s of 5 s, 5 s of 2 s)',
    ctx.l.mode === 'live',
    JSON.stringify(ctx.l),
  );
  await feed(sources({ mail: 16 * S, drafts: 5 * S }));
  await sleep(250);
  ctx.l = await look();
  h.check(
    'one late by 3 intervals is (16 s of 5 s)',
    ctx.l.mode === 'stale' && ctx.l.text === 'Delayed · 1' && /Mail not checked for 16s/.test(ctx.l.label),
    JSON.stringify(ctx.l),
  );
  await feed(sources({ mail: 16 * S, drafts: 5 * S, orca: 20 * M }));
  await sleep(250);
  ctx.l = await look();
  h.check(
    'with several stalled sources they are counted and the one silent longest is named first',
    ctx.l.text === 'Delayed · 2' && /^Delayed · 2\. Orca not checked for 20m; Mail/.test(ctx.l.label),
    JSON.stringify(ctx.l),
  );
}

// The task board and the test queue are not shown by any page: a stalled one is neither counted nor named, and has no row.
async function sourcesNoPageShows(ctx) {
  const { h, feed, look, M, sources } = ctx;
  await feed(sources({ board: 20 * M }));
  await sleep(250);
  ctx.l = await look();
  h.check(
    'a stalled task board is not shown: the label stays live and names nothing of it',
    ctx.l.mode === 'live' && !/board/i.test(ctx.l.text + ' ' + ctx.l.label),
    JSON.stringify(ctx.l),
  );
  await h.move(...(await h.center('.live')));
  await sleep(300);
  ctx.l = await look();
  h.check(
    'the table has no row for the task board or the test queue',
    ctx.l.popShown && ctx.l.rows.length === 5 && ctx.l.rows.every((r) => !/^(board|suites)$/.test(r.id)),
    JSON.stringify(ctx.l.rows.map((r) => r.id)),
  );
  await h.move(700, 500, 2);
}

// The age is that of the source the shown page is made from, read 40 s
// ago here, not of another one checked a second ago.
async function theAgeOfEachPage(ctx) {
  const { h, E, feed, look, S } = ctx;
  for (const [hash, section, own] of [
    ['agents', 'agents', 'work'],
    ['agents/task/T-41', 'agents', 'work'],
    ['containers', 'containers', 'containers'],
    ['pr-previews', 'pr-previews', 'drafts'],
    ['system', 'system', 'work'],
  ]) {
    await E(`location.hash = '#/${hash}'`);
    await sleep(800);
    await feed([
      [own, own, 30, 40 * S, 40 * S],
      ['orca', 'Orca', 15, 1 * S, 1 * S],
    ]);
    await sleep(250);
    ctx.l = await look();
    const on = await E(`[...document.querySelectorAll('section.section:not([hidden])')].map((s) => s.id).join()`);
    h.check(
      `#/${hash} reads the age of its own source (${own}), not the newest of any`,
      on === 'section-' + section && /^Updated 4\ds ago$/.test(ctx.l.text),
      JSON.stringify({ on, text: ctx.l.text }),
    );
  }
  await E(`location.hash = '#/agents'`);
  await sleep(500);
}

async function theHeartbeatStops(ctx) {
  const { h, E, feed, look, sources } = ctx;
  await feed(sources());
  await E(`window.__amShift = 20000`);
  await sleep(1300);
  ctx.l = await look();
  h.check('20 s without a heartbeat is not yet stalled', ctx.l.mode === 'live' && /^Updated \d/.test(ctx.l.text), JSON.stringify(ctx.l));
  await E(`window.__amShift = 41000`);
  await sleep(1300);
  ctx.l = await look();
  h.check(
    '30 s without a heartbeat turns it amber: "Delayed · 1" (the heartbeat named in its details)',
    ctx.l.mode === 'stale' && ctx.l.text === 'Delayed · 1' && /The heartbeat not received for 4\ds/.test(ctx.l.label),
    JSON.stringify(ctx.l),
  );
  await h.audit('the heartbeat lost', CANVAS);
  await feed(sources());
  await E(`window.__amShift = 0`);
  await sleep(1300);
  ctx.l = await look();
  h.check('the next heartbeat clears it', ctx.l.mode === 'live' && /^Updated \d/.test(ctx.l.text), JSON.stringify(ctx.l));
}

// After a minute the age is written every 10 s (the text is the same
// within them); the minutes show.
async function anAgeInMinutes(ctx) {
  const { h, feed, look, S } = ctx;
  await feed([['orca', 'Orca', 60, 75 * S, 75 * S]]);
  await sleep(300);
  const t1 = (await look()).text;
  await sleep(2300);
  const t2 = (await look()).text;
  h.check('after a minute it reads in minutes ("Updated 1m ago")', t1 === 'Updated 1m ago' && t2 === t1, JSON.stringify({ t1, t2 }));
}

async function aLostConnection(ctx) {
  const { h, E, feed, look, sources } = ctx;
  await feed(sources());
  await sleep(300);
  await E(`(async () => { ${STORE} S.dropForTest(); })()`);
  await h.until(`document.querySelector('.live').dataset.mode === 'down'`, 4000);
  ctx.l = await look();
  h.check(
    'a lost connection still reads "Disconnected" in red, not "Delayed"',
    ctx.l.mode === 'down' && ctx.l.text === 'Disconnected',
    JSON.stringify(ctx.l),
  );
  await h.audit('the connection lost', CANVAS);
  await h.shot('fresh-down');
  await h.move(...(await h.center('.live')), 4);
  await sleep(400);
  ctx.l = await look();
  const lastRead = () => E(`[...document.querySelectorAll('#fresh-pop tbody td:nth-child(2)')].map((c) => c.textContent)`);
  const first = await lastRead();
  h.check(
    '"Disconnected" opens the table with when each source was last read, and claims no check',
    ctx.l.popShown &&
      ctx.l.label === 'Disconnected' &&
      ctx.l.heads.join('|') === 'Source|Last checked|Last change' &&
      ctx.l.rows.length > 1 &&
      first.every((c) => / ago$|^just now$/.test(c)) &&
      (await E(`!document.querySelector('#fresh-pop p')`)),
    JSON.stringify({ l: ctx.l, first }),
  );
  await E(`window.__amShift = 120000`);
  await sleep(1300);
  const later = await lastRead();
  h.check(
    'the ages go on counting while disconnected',
    later.length === first.length && later.every((c) => /^2m ago$/.test(c)),
    JSON.stringify([first, later]),
  );
  await h.audit('the connection lost, table open', CANVAS);
  await h.shot('fresh-down-table');
  await E(`window.__amShift = 0`);
  await h.move(700, 500, 2);
}

// One connection status: never the red pill and the green "Live data" together.
async function oneConnectionStatus(ctx) {
  const { h, E } = ctx;
  const both = () =>
    E(`(() => { const w = document.getElementById('work-chip'); const m = document.querySelector('.live').dataset.mode;
    return { mode: m, chip: w.hidden ? '' : w.textContent, kind: w.dataset.kind || '' }; })()`);
  await h.until(`document.getElementById('work-chip').hidden`, 4000).catch(() => {});
  let b = await both();
  h.check(
    'one status: while the connection is down the work chip does not say "Live data"',
    b.mode === 'down' && b.chip === '',
    JSON.stringify(b),
  );
  // The server answers again (a restart): the stream opens anew and the one status is connected.
  await E(`(async () => { ${STORE} S.holdForTest(false); })()`);
  await h.until(`document.querySelector('.live').dataset.mode !== 'down'`, 8000);
  b = await both();
  h.check('after a reconnect the status is connected and not down', b.mode !== 'down', JSON.stringify(b));
  let clash = 0;
  for (let i = 0; i < 6; i++) {
    const s = await both();
    if (s.mode === 'down' && /live/i.test(s.chip)) clash++;
    await sleep(100);
  }
  h.check('never both "Disconnected" and "Live data" at once', clash === 0, 'clashes: ' + clash);
  Object.assign(ctx, { both });
}

async function whileTheStreamStarts(ctx) {
  const { h, base, E, look, both } = ctx;
  const holdScript = await h.page('Page.addScriptToEvaluateOnNewDocument', {
    source: `(() => {
    const O = window.EventSource;
    window.EventSource = class extends O { constructor(u, o) { super(sessionStorage.getItem('holdStream') && /\\/api\\/stream$/.test(String(u)) ? '/api/no-such-stream' : u, o); } };
  })();`,
  });
  await E(`sessionStorage.setItem('holdStream', '1')`);
  await h.load(base);
  await h.until(`document.querySelector('.live') && document.querySelector('.live').dataset.mode === 'wait'`, 4000).catch(() => {});
  let st0 = await both();
  const pill0 = (await look()).text;
  h.check(
    'at the start the pill says "Connecting" and the data chip is hidden',
    pill0 === 'Connecting' && st0.chip === '',
    JSON.stringify({ pill0, st0 }),
  );
  // Only the held stream's own 404 is dropped; any other problem stays.
  h.problems.splice(0, h.problems.length, ...h.problems.filter((p) => !(/\/api\/no-such-stream\b/.test(p) && /404/.test(p))));
  await E(`sessionStorage.removeItem('holdStream')`);
  await h.page('Page.removeScriptToEvaluateOnNewDocument', { identifier: holdScript.identifier });
  await h.load(base);
  await h.until(`document.querySelector('.live').dataset.mode !== 'wait'`, 8000).catch(() => {});
  st0 = await both();
  h.check('once the stream is open the data chip shows', st0.chip !== '', JSON.stringify(st0));
}

async function featureStreamsLeaveWithTheirPage(ctx) {
  const { h, E } = ctx;
  await E(`(() => { if (window.__feat) return; window.__feat = new Set(); const Orig = window.EventSource;
    window.EventSource = class extends Orig { constructor(u, o) { super(u, o); if (!/\\/api\\/stream$/.test(String(u))) { window.__feat.add(this); } }
      close() { window.__feat.delete(this); super.close(); } }; })()`);
  const open = () => E(`[...window.__feat].filter((s) => s.readyState !== 2).length`);
  await E(`location.hash = '#/containers'`);
  await sleep(1500);
  const onPage = await open();
  await E(`location.hash = '#/agents'`);
  await sleep(800);
  const offPage = await open();
  h.check('feature streams are closed when their page is left', onPage >= 1 && offPage === 0, JSON.stringify({ onPage, offPage }));
  Object.assign(ctx, { open });
}

async function aHiddenTab(ctx) {
  const { h, E, open } = ctx;
  const setVisible = (vis, session) =>
    h.cdp.send(
      'Runtime.evaluate',
      {
        expression: `(() => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => '${vis ? 'visible' : 'hidden'}' });
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => ${!vis} }); document.dispatchEvent(new Event('visibilitychange')); })()`,
      },
      session,
    );
  await E(`location.hash = '#/containers'`);
  await sleep(1500);
  const shownOpen = await open();
  await setVisible(false, h.session);
  await sleep(500);
  const hiddenOpen = await open();
  await setVisible(true, h.session);
  await sleep(1500);
  const backOpen = await open();
  h.check(
    'a hidden tab closes its feature stream and a shown tab opens it again',
    shownOpen >= 1 && hiddenOpen === 0 && backOpen >= 1,
    JSON.stringify({ shownOpen, hiddenOpen, backOpen }),
  );
  await E(`location.hash = '#/agents'`);
  h.hidden.length = 0; // the emulated hiding is on purpose
  Object.assign(ctx, { setVisible });
}

// Seven pages to the same server: the newest reaches "connected" within a few seconds (hidden pages release their stream).
// One more page of the server in a tab of its own, read until its status says connected or 10 s are up.
async function openOneMorePage(h, base, extra) {
  const { targetId } = await h.cdp.send('Target.createTarget', { url: base });
  const { sessionId } = await h.cdp.send('Target.attachToTarget', { targetId, flatten: true });
  extra.push(targetId);
  const t0 = Date.now();
  let mode = '';
  while (Date.now() - t0 < 10000) {
    const r = await h.cdp
      .send(
        'Runtime.evaluate',
        { expression: `(document.querySelector('.live') || {dataset: {}}).dataset.mode || ''`, returnByValue: true },
        sessionId,
      )
      .catch(() => null);
    mode = r && r.result ? r.result.value : '';
    if (mode && mode !== 'wait' && mode !== 'down') break;
    await sleep(150);
  }
  return { sessionId, mode, t0 };
}

async function sevenPagesOpen(ctx) {
  const { h, base, setVisible } = ctx;
  const extra = [];
  let newest = '';
  for (let i = 0; i < 7; i++) {
    const { sessionId, mode, t0 } = await openOneMorePage(h, base, extra);
    newest = mode + ' after ' + (Date.now() - t0) + ' ms (page ' + (i + 1) + ')';
    if (!mode || mode === 'wait' || mode === 'down') break;
    await setVisible(false, sessionId);
  }
  h.check(
    'with seven pages open the newest reaches "connected" within a few seconds',
    /^(?!$| |wait|down)\S+ after \d+ ms \(page 7\)$/.test(newest),
    newest,
  );
  for (const t of extra) await h.cdp.send('Target.closeTarget', { targetId: t }).catch(() => {});
}

// Every page and opened page of a quiet server, each in a window of its
// own, for 40 s: the age shown never counts past the reading interval.
async function aQuietServer(ctx) {
  const { h, bin } = ctx;
  const drafts = path.join(h.work, 'drafts');
  mkdirSync(path.join(drafts, 'lamp'), { recursive: true });
  writeFileSync(
    path.join(drafts, 'lamp/draft.json'),
    JSON.stringify({
      format: 'pr-draft/1',
      title: 'An invented change',
      repo: 'example/sample',
      base: 'main',
      head: 'docs/lamp',
      commit: 'abc1234def5678abc1234def5678abc1234def56',
      state: 'ready',
      created: new Date().toISOString().replace(/\.\d+Z$/, 'Z'),
    }),
  );
  writeFileSync(path.join(drafts, 'lamp/body.md'), 'An invented change.\n');
  writeFileSync(path.join(drafts, 'lamp/diff.patch'), 'diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-one\n+two\n');
  const studio = await h.serve(bin, ['-example', 'studio', '-no-containers']);
  const prs = await h.serve(bin, [
    '-config',
    h.writeConfig('drafts', { version: 1, source: { kind: 'demo' }, bots: [{ id: 'a', name: 'A' }], prDrafts: { dir: drafts } }),
    '-no-containers',
  ]);
  const read = async (p) => (await fetch(studio.base + p)).json();
  const lanes = (await read('api/v3/pipeline')).lanes;
  const jobs = lanes.flatMap((l) => l.tasks).flatMap((t) => t.steps || []);
  const note = (await read('api/v3/memory/graph')).nodes[0].id;
  const urls = [
    ...[
      'agents',
      'agents/orchestrator',
      'agents/coordinator/North',
      'agents/task/T-41',
      'agents/job/' + jobs[0].job,
      'agents/job/' + jobs[jobs.length - 1].job,
      'memory',
      'memory/' + encodeURIComponent(note),
      'usage',
      'system',
    ].map((p) => studio.base + '#/' + p),
    prs.base + '#/pr-previews',
    prs.base + '#/pr-previews/lamp',
  ];
  Object.assign(ctx, { urls });
}

async function theAgesOnAQuietServer(ctx) {
  const { h, urls } = ctx;
  const tabs = [];
  for (const url of urls) {
    const { targetId } = await h.cdp.send('Target.createTarget', { url, newWindow: true });
    const { sessionId } = await h.cdp.send('Target.attachToTarget', { targetId, flatten: true });
    tabs.push({ url, targetId, sessionId, said: new Set() });
  }
  await sleep(5000);
  for (let i = 0; i < 20; i++) {
    for (const t of tabs) {
      const r = await h.cdp.send(
        'Runtime.evaluate',
        { expression: `(document.getElementById('live-text') || {}).textContent || ''`, returnByValue: true },
        t.sessionId,
      );
      t.said.add(r.result.value);
    }
    await sleep(2000);
  }
  // A watched drafts folder that does not change is scanned once a minute.
  const within = (url) => (url.includes('#/pr-previews') ? /^Updated (just now|[1-5]?\ds ago)$/ : /^Updated (just now|1?\ds ago)$/);
  const late = tabs.filter((t) => [...t.said].some((w) => !within(t.url).test(w))).map((t) => [t.url.replace(/^.*#/, ''), [...t.said]]);
  h.check(
    `every page and opened page of a quiet server reads an age under 20 s (PR previews: under a minute) for 40 s (${tabs.length} pages)`,
    late.length === 0,
    JSON.stringify(late),
  );
  for (const t of tabs) await h.cdp.send('Target.closeTarget', { targetId: t.targetId }).catch(() => {});
}

function noConsoleError(ctx) {
  const { h } = ctx;
  h.check('no console errors, exceptions or CSP violations', h.problems.length === 0, h.problems.slice(0, 5).join(' | '));
}

Harness.main(async (h) => {
  const ctx = { h };
  if (!(await openTheFreshPage(ctx))) return;
  await theProgramsOwnTable(ctx);
  await aMadeUpFeed(ctx);
  await beforeTheFirstReading(ctx);
  await aFreshReading(ctx);
  await theTableOnHover(ctx);
  await theTableByKeyboard(ctx);
  await aPinnedTable(ctx);
  await escapeHoweverItWasOpened(ctx);
  await comingBack(ctx);
  await noSourceHasReported(ctx);
  await aSourceNeverRead(ctx);
  await aQuietTeam(ctx);
  await checkedButUnchanged(ctx);
  await aStalledSource(ctx);
  await theWorstOfSeveral(ctx);
  await sourcesNoPageShows(ctx);
  await theAgeOfEachPage(ctx);
  await theHeartbeatStops(ctx);
  await anAgeInMinutes(ctx);
  await aLostConnection(ctx);
  await oneConnectionStatus(ctx);
  await whileTheStreamStarts(ctx);
  await featureStreamsLeaveWithTheirPage(ctx);
  await aHiddenTab(ctx);
  await sevenPagesOpen(ctx);
  await aQuietServer(ctx);
  await theAgesOnAQuietServer(ctx);
  noConsoleError(ctx);
});
