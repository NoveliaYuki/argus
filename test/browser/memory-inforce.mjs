#!/usr/bin/env node
// Headless browser checks of how the v3 Memory section shows the notes no longer
// in force, on the program's INVENTED demo notes and on a fake asys in a
// temporary folder.
//
//   node test/browser/memory-inforce.mjs [--out DIR] [--chrome PATH] [--theme light]
//
// It checks: on opening every note is there with nothing ticked, superseded and
// expired ones in their own rows of the map and in the table, the newest list,
// the search and every count, in a quieter tone that still reads; the Status
// filter narrows to what is ticked, as the other filters do; the ticks are in
// the address and kept over a reload, a new start, Back, Forward and a phone's
// sheet; what an older page addressed or stored hides nothing; a replaced note
// names the one that replaced it, one click away also when a filter hides that
// one, and an expired one says when it expired; a task's offer shows all its
// notes and leaves the kept Status as it was; the search says when its answer may
// have left matches out; a note that is replaced while the page is open moves to
// its new row by itself, the others where they were; a status nobody knows is in
// force everywhere.

import { writeFileSync, chmodSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { Harness, sleep } from './lib/harness.mjs';
import { phonePage } from './lib/phone-page.mjs';

const M = `document.querySelector('.mem-c3')._mem3`;
const READY = `!document.documentElement.hasAttribute('data-veil') && document.body.dataset.section === 'memory' && !!document.querySelector('.mem-c3') && ${M}.probe().notes > 0`;
const ids = (list) => list.map((n) => n.id).sort();
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const newest = (list) =>
  list
    .slice()
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : a.id < b.id ? -1 : 1))
    .slice(0, 10)
    .map((n) => n.id);

// What the steps do to the page and read of it.
function pageTools(ctx) {
  const { h, E } = ctx;
  const text = (q) => E(`(document.querySelector(${JSON.stringify(q)}) || {}).textContent || ''`);
  const clickSel = async (q) => {
    await E(`document.querySelector(${JSON.stringify(q)}).scrollIntoView({ block: 'center' })`);
    await h.click(...(await h.center(q)));
    await sleep(150);
  };
  const view = (name) => clickSel(`.mem-seg[aria-label="View"] .mem-seg-btn:nth-child(${name === 'map' ? 1 : 2})`);
  const tick = (status) => clickSel(`input[data-facet="status"][data-value="${status}"]`);
  const clearAll = () => clickSel('.mem-f-head .mem-link-btn');
  const marks = () => E(`(${M}.redraw(), ${M}.marks().map((m) => m.id).sort())`);
  const rows = () => E(`[...document.querySelectorAll('.mem-table tbody tr')].map((r) => r.dataset.id).sort()`);
  const hash = () => E('location.hash');
  const recent = () => E(`[...document.querySelectorAll('.mem-recent-chip')].map((c) => c.dataset.id)`);
  // the Status filter's rows: its words, whether ticked, its count
  const statusRows = () =>
    E(
      `[...document.querySelectorAll('input[data-facet="status"]')].map((c) => [c.closest('label').querySelector('.mem-f-label').textContent, c.checked, c.closest('label').querySelector('.mem-f-count').textContent])`,
    );
  const ticked = async () => (await statusRows()).map((r) => r[1]);
  // every total the page says, and the notes it draws
  const totals = () =>
    E(
      `(() => { const t = (q) => (document.querySelector(q) || {}).textContent || ''; return [t('.section-head[data-page="memory"] .section-extra'), t('.mem-f-summary'), ${M}.probe().shown.length]; })()`,
    );
  const open = async (url) => {
    await h.page('Page.navigate', { url: 'about:blank' });
    await h.page('Page.navigate', { url });
    const ok = await h.until(READY, 20000);
    await sleep(700);
    return ok;
  };
  const opened = (n) => h.until(`(document.querySelector('.mem-r-title') || {}).textContent === ${JSON.stringify(n.title)}`, 8000);
  Object.assign(ctx, { text, clickSel, view, tick, clearAll, marks, rows, hash, recent, statusRows, ticked, totals, open, opened });
}

// How the words in `q` read: their colour's contrast with the ground under them, and their weight.
const readsAs = (ctx, q) =>
  ctx.E(`(() => {
    const n = document.querySelector(${JSON.stringify(q)});
    if (!n) return null;
    const c = document.createElement('canvas'); c.width = c.height = 1;
    const x = c.getContext('2d', { willReadFrequently: true });
    const under = [];
    for (let p = n; p; p = p.parentElement) under.unshift(getComputedStyle(p).backgroundColor);
    const paint = (list) => { x.clearRect(0, 0, 1, 1); for (const col of list) { x.fillStyle = col; x.fillRect(0, 0, 1, 1); } return [...x.getImageData(0, 0, 1, 1).data].slice(0, 3); };
    const lum = (rgb) => rgb.map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
    const base = [getComputedStyle(document.documentElement).getPropertyValue('--v3-canvas'), ...under];
    const a = lum(paint([...base, getComputedStyle(n).color])), b = lum(paint(base));
    return { ratio: Math.round(((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)) * 100) / 100, weight: Number(getComputedStyle(n).fontWeight) };
  })()`);

// The line of an old note is plainly fainter than one in force, and still reads; a line that is not there fails.
const saysQuieter = (ctx, what, a, b) =>
  ctx.h.check(
    `${what}: a note no longer in force is fainter than one in force and its words stay at 4.5:1 or more`,
    !!a && !!b && a.ratio >= 4.5 && a.ratio < b.ratio * 0.8,
    JSON.stringify([a, b]),
  );
const quieter = async (ctx, what, old, current) => saysQuieter(ctx, what, await readsAs(ctx, old), await readsAs(ctx, current));

async function onOpening(ctx) {
  const { h, srv, notes, current, superseded, expired, open, marks, totals, statusRows, hash, recent, E, view, rows, themeName } = ctx;
  h.check(
    'the demo has superseded and expired notes',
    superseded.length > 0 && expired.length > 0,
    JSON.stringify([superseded.length, expired.length]),
  );
  h.check('the Memory page opens', await open(srv.base + '#/memory'));
  h.check('the map draws every note', same(await marks(), ids(notes)), JSON.stringify([(await marks()).length, notes.length]));
  const said = await totals();
  h.check(
    'the bar counts every note and the filters say no count of their own',
    same(said, [notes.length + ' notes', '', notes.length]),
    JSON.stringify(said),
  );
  h.check(
    'the Status filter offers In force, Superseded and Expired with their counts, none ticked',
    same(await statusRows(), [
      ['In force', false, String(current.length)],
      ['Superseded', false, String(superseded.length)],
      ['Expired', false, String(expired.length)],
    ]),
    JSON.stringify(await statusRows()),
  );
  h.check(
    'nothing is shown as a filter and the address is bare',
    (await E(`!document.querySelector('.mem-fchip') && document.querySelector('.mem-strip-n').hidden`)) && (await hash()) === '#/memory',
    await hash(),
  );
  const rowsOfMap = await E(
    `(() => { ${M}.redraw(); return ${M}.marks().filter((m) => m.status !== 'active').map((m) => [m.status, m.cell.split('|')[1]]); })()`,
  );
  h.check(
    'superseded and expired notes stand in their own rows of the map, the last two',
    rowsOfMap.length === superseded.length + expired.length && rowsOfMap.every(([s, row]) => row === (s === 'superseded' ? '4' : '5')),
    JSON.stringify(rowsOfMap),
  );
  h.check('the newest list is of every note', same(await recent(), newest(notes)), JSON.stringify(await recent()));
  await h.shot(`inforce-map-${themeName}-1440`);
  await view('table');
  h.check('the table lists every note', same(await rows(), ids(notes)));
  const row = (n) => `.mem-table tr[data-id="${n.id}"] .mem-td-t`;
  for (const old of [superseded[0], expired[0]]) await quieter(ctx, `table, ${old.status}`, row(old), row(current[0]));
  await h.shot(`inforce-table-${themeName}-1440`);
  // the sort mark of the heading is the same with or without them
  await h.audit('the Memory table with notes no longer in force', ['.mem-sortmark']);
  await view('map');
}

async function theFilterNarrows(ctx) {
  const { h, E, notes, current, superseded, expired, tick, marks, rows, view, hash, totals, clearAll, text, statusRows } = ctx;
  for (const [status, list, label] of [
    ['active', current, 'In force'],
    ['superseded', superseded, 'Superseded'],
    ['expired', expired, 'Expired'],
  ]) {
    await tick(status);
    const said = await totals();
    h.check(
      `ticking ${label} shows its notes alone, counted out of all, named by a chip and in the address`,
      same(await marks(), ids(list)) &&
        same(said, [
          notes.length + ' notes',
          `${list.length} of ${notes.length} notes ${list.length === 1 ? 'matches' : 'match'}`,
          list.length,
        ]) &&
        (await text('.mem-fchip')).startsWith(label + ' ') &&
        (await hash()) === '#/memory/status=' + status,
      JSON.stringify([said, await text('.mem-fchip'), await hash()]),
    );
    await view('table');
    h.check(`and the table lists them alone (${label})`, same(await rows(), ids(list)));
    await view('map');
    await tick(status);
  }
  await tick('superseded');
  await tick('expired');
  h.check(
    'two ticks show both',
    same(await marks(), ids([...superseded, ...expired])) && (await hash()) === '#/memory/status=superseded,expired',
    await hash(),
  );
  const counts = (await statusRows()).map((r) => r[2]);
  h.check(
    'the counts of the other Status rows stay what a tick would show',
    same(counts, [String(current.length), String(superseded.length), String(expired.length)]),
    JSON.stringify(counts),
  );
  await clearAll();
  h.check(
    'Clear all shows every note again, with a bare address',
    same(await marks(), ids(notes)) && (await hash()) === '#/memory' && !(await E(`!!document.querySelector('.mem-fchip')`)),
  );
}

async function theChoiceStays(ctx) {
  const { h, E, srv, notes, current, tick, ticked, hash, marks, open, clickSel, clearAll } = ctx;
  const inForce = [true, false, false],
    none = [false, false, false];
  const holds = async (what, want, address = want[0] ? '#/memory/status=active' : '#/memory') =>
    h.check(what, same(await ticked(), want) && (await hash()) === address, JSON.stringify([await ticked(), await hash()]));
  await tick('active');
  await E('location.reload()');
  await h.until(READY, 20000);
  await holds('the tick is kept over a reload', inForce);
  await open(srv.base + '#/memory');
  await holds('and over a new start at the bare address', inForce);
  h.check('which shows the ticked notes alone', same(await marks(), ids(current)));
  await E(`location.hash = '#/usage'`);
  await h.until(`document.body.dataset.section === 'usage'`, 8000);
  await clickSel('.rail-link[href="#/memory"]');
  await h.until(READY, 8000);
  await holds('and over a visit to another page', inForce);
  await clickSel('.mem-recent-chip');
  await h.until(`!!document.querySelector('.mem-r-title')`, 8000);
  await tick('active');
  await E('history.back()');
  await sleep(600);
  await holds('Back after the tick was taken off does not bring it back', none);
  await E('history.forward()');
  await sleep(600);
  h.check('nor does Forward', same(await ticked(), none) && !(await hash()).includes('status='), await hash());
  await h.key('Escape');
  await sleep(400);

  // what an older page addressed or stored hides and narrows nothing
  for (const old of ['/show=expired', '/show=superseded,expired']) {
    await tick('active');
    await open(srv.base + '#/memory' + old);
    await holds(`the address ${old} of an older page opens with every note shown`, none);
    h.check(`and every mark is there (${old})`, same(await marks(), ids(notes)));
  }
  await E(`localStorage.removeItem('agent-monitor.v3.memory.status')`);
  await open(srv.base + '#/memory');
  await holds('with nothing stored every note is shown', none);
  await E(`localStorage.setItem('agent-monitor.v3.memory.status', '"expired"')`);
  await open(srv.base + '#/memory');
  await holds('a stored value that is no list of statuses is none', none);
  await open(srv.base + '#/memory/status=bogus,expired');
  await holds('an unknown status in the address is left out', [false, false, true], '#/memory/status=expired');
  await E(`location.hash = '#/memory/status=active'`);
  await sleep(400);
  await holds('a link with another status followed on the page is read', inForce);
  await clearAll();
}

async function whatReplacedAndExpiredSay(ctx) {
  const { h, E, api, notes, superseded, expired, tick, hash, clickSel, opened, text, clearAll, themeName, view } = ctx;
  const old = superseded.find((n) => n.title.startsWith('Weekly budget alerts at 80')) || superseded[0];
  const newer = notes.find((n) => n.id === ctx.replacedBy);
  await tick('superseded');
  await E(`location.hash = '#/memory/${old.id}/status=superseded'`);
  await opened(old);
  await sleep(300);
  h.check(
    'a superseded note says "Superseded by" with the title of the note that replaced it',
    (await text('.mem-banner.is-warn')) === 'Superseded by ' + newer.title,
    await text('.mem-banner.is-warn'),
  );
  await h.shot(`inforce-reader-superseded-${themeName}-1440`);
  // a filter row that would show nothing is dimmed, as in every facet
  await h.audit('the reader of a superseded note', ['.mem-f-row.is-zero']);
  await clickSel('.mem-banner.is-warn a');
  h.check(
    'one click opens that one, also while the filter hides it, and says so',
    (await opened(newer)) && (await text('.mem-banner.is-info')).startsWith('Hidden by the filters'),
    JSON.stringify([await text('.mem-r-title'), await hash()]),
  );
  await h.move(5, 5, 1);
  await quieter(
    ctx,
    'the chain of the reader',
    '.mem-chain .s-superseded a .mem-chain-title',
    '.mem-chain-item.is-current .mem-chain-title',
  );
  await h.key('Escape');
  await clearAll();
  const gone = expired[0];
  const whole = await api('note/' + gone.id);
  await E(`location.hash = '#/memory/${gone.id}'`);
  await opened(gone);
  await sleep(300);
  h.check(
    'an expired note says when it expired',
    !!whole.expires && /^Expired on \d{1,2} [A-Z][a-z]{2} \d{4}$/.test(await text('.mem-banner.is-warn')),
    JSON.stringify([whole.expires, await text('.mem-banner.is-warn')]),
  );
  await h.key('Escape');
  await h.until(`!document.querySelector('.mem-r-title')`, 5000);
  await view('map');
}

// The notes a supersede chain joins with this one.
function chainOfIds(edges, id) {
  const chain = new Set([id]);
  for (let grew = true; grew;) {
    grew = false;
    for (const e of edges)
      if (e.type === 'supersedes' && chain.has(e.from) !== chain.has(e.to)) {
        chain.add(e.from).add(e.to);
        grew = true;
      }
  }
  return chain;
}

async function theRelatedLinks(ctx) {
  const { h, E, api, notes, isOut, current, opened } = ctx;
  const { edges } = await api('graph');
  // a note in force whose namespace holds, outside its chain, both a note in force and one that is not
  const open = current.find((n) => {
    const chain = chainOfIds(edges, n.id);
    const beside = notes.filter((m) => m.namespace === n.namespace && !chain.has(m.id));
    return beside.some(isOut) && beside.some((m) => !isOut(m));
  });
  h.check('the demo has a note with related notes in force and others', !!open);
  if (!open) return;
  await E(`location.hash = '#/memory/${open.id}'`);
  await opened(open);
  await sleep(300);
  await h.move(5, 5, 1);
  await quieter(ctx, 'the related links', '.mem-links li.is-old .mem-link-title', '.mem-links li:not(.is-old) .mem-link-title');
  const meta = await readsAs(ctx, '.mem-links li.is-old .mem-link-meta');
  h.check('the related links: the line under an old title reads at 4.5:1 or more', !!meta && meta.ratio >= 4.5, JSON.stringify(meta));
  await h.key('Escape');
  await h.until(`!document.querySelector('.mem-r-title')`, 5000);
}

// Twenty invented notes of one cell, and so one crowd: all in force, or all superseded.
const aCrowd = (status) =>
  Array.from({ length: 20 }, (_, i) => ({
    id: `invented-${status}-${String(i).padStart(2, '0')}`,
    title: `Invented note ${i} about a made-up matter`,
    kind: 'lesson',
    namespace: 'common/policy',
    owner: 'North',
    date: '2026-12-20',
    confidence: 'estimated',
    status,
    excerpt: 'Invented.',
  }));

async function theListOfACrowd(ctx) {
  const { h, E, srv, open } = ctx;
  await open(srv.base + '#/memory');
  // a row that has not the focus, which the list's first one takes
  const line = '.mem-pile:not([hidden]) .mem-pile-note:nth-child(4)';
  const read = async (status, row) => {
    await h.move(5, 5, 1);
    await E(`(${M}.setData(${JSON.stringify(aCrowd(status))}, []), ${M}.fit(false), ${M}.redraw())`);
    await sleep(250);
    const at = await E(
      `(() => { const r = document.querySelector('.mem-c3-canvas').getBoundingClientRect(), m = ${M}.marks().find((q) => q.crowd); return m ? [r.left + m.x, r.top + m.y] : null; })()`,
    );
    if (at) await h.click(...at);
    await sleep(250);
    await h.move(5, 5, 1);
    const reads = await readsAs(ctx, row);
    await h.key('Escape');
    await sleep(150);
    return reads;
  };
  const old = await read('superseded', line + ':has(.is-hollow) > span'),
    now = await read('active', line + ':not(:has(.is-hollow)) > span');
  saysQuieter(ctx, 'the list of a crowd', old, now);
  await open(srv.base + '#/memory');
}

const KEPT = `localStorage.getItem('agent-monitor.v3.memory.status')`;
const taskChip = '.mem-fchip';

// What each row of the task in the open note's list offers ('' when nothing); the offer is marked for a click.
const offerOf = (ctx, task) =>
  ctx.E(
    `[...document.querySelectorAll('.mem-taskrow li')].filter((li) => li.firstChild.textContent === ${JSON.stringify(task)}).map((li) => { const b = li.querySelector('button'); if (b) b.setAttribute('data-check', 'offer'); return b ? b.textContent : ''; })`,
  );

// The note by its address; the offer of its task, when it is shown.
async function openForOffer(ctx, n, task) {
  await ctx.E(`location.hash = '#/memory/${n.id}'`);
  const shown = await ctx.opened(n);
  await sleep(300);
  return [shown, await offerOf(ctx, task)];
}

async function theOfferOfATask(ctx) {
  const { h, E, notes, clickSel, view, clearAll, marks, rows, text } = ctx;
  const inTask = (task) => notes.filter((n) => n.task === task);
  const many = inTask('T-12'),
    single = inTask('T-41'),
    naming = notes.find((n) => n.title.startsWith('T-12: the provider shown'));
  h.check('the demo has a task for each case of the offer', many.length > 1 && single.length === 1 && !!naming);
  for (const [n, task, words] of [
    [many[0], 'T-12', `show its ${many.length} notes`],
    [naming, 'T-41', 'show its 1 note'],
  ]) {
    const [shown, offered] = await openForOffer(ctx, n, task);
    h.check(`the task of the open note offers its notes: “${words}”`, shown && same(offered, [words]), JSON.stringify(offered));
    await clickSel('[data-check="offer"]');
    await sleep(500);
    await view('table');
    const listed = await rows();
    await view('map');
    const want = ids(inTask(task));
    h.check(
      `“${words}” shows those notes, in the table and on the map`,
      (await text(taskChip)).startsWith('Task ' + task) && same(listed, want) && same(await marks(), want),
      JSON.stringify([await text(taskChip), listed, await marks()]),
    );
    await clearAll();
  }
  const [shown, offered] = await openForOffer(ctx, single[0], 'T-41');
  h.check('the only note of its task is offered nothing', shown && same(offered, ['']), JSON.stringify(offered));
  await h.key('Escape');
  await h.until(`!document.querySelector('.mem-r-title')`, 5000);
  await E(`location.hash = '#/memory'`);
}

// The offer shows a task's notes in full while another Status is kept, and that choice comes back.
async function theOfferKeepsTheStatus(ctx) {
  const { h, E, srv, notes, open, opened, clickSel, view, tick, ticked, hash, rows, clearAll } = ctx;
  const many = notes.filter((n) => n.task === 'T-12');
  const chips = () => E(`[...document.querySelectorAll('.mem-fchip')].map((c) => c.textContent.replace(' ×', ''))`);
  const state = async () => [await ticked(), await E(KEPT), await chips(), (await hash()).split('status=')[1] || ''];
  const holds = async (what, want) => {
    const got = await state();
    h.check(what, same(got, want), JSON.stringify(got));
  };
  const expired = [[false, false, true], '["expired"]', ['Expired'], 'expired'],
    aside = [[false, false, false], '["expired"]', ['Task T-12'], ''];
  const offer = async () => {
    await openForOffer(ctx, many[0], 'T-12');
    await clickSel('[data-check="offer"]');
    await sleep(400);
  };
  h.check(
    'no note of the task stands under the kept Status',
    many.every((n) => n.status !== 'expired'),
  );
  await tick('expired');
  await offer();
  await view('table');
  h.check('the offer shows every note of the task, whatever Status is kept', same(await rows(), ids(many)), JSON.stringify(await rows()));
  await view('map');
  await holds('and leaves the kept Status as it was, ticking none', aside);
  const decisions = 'input[data-facet="kind"][data-value="decision"]';
  await clickSel(decisions);
  await clickSel(decisions);
  await holds('also after another filter is ticked and taken off', aside);
  await clickSel(taskChip);
  await holds('taking the task’s chip away brings the choice back', expired);
  await offer();
  await clickSel('input[data-facet="task"][data-value="T-12"]');
  await holds('and so does unticking the task', expired);
  await offer();
  await E('location.reload()');
  await sleep(200);
  await h.until(READY, 20000);
  await sleep(500);
  h.check('after a reload the choice is back', same(await ticked(), [false, false, true]) && (await E(KEPT)) === '["expired"]');
  await offer();
  await open(srv.base + '#/memory');
  await holds('and after a new start', expired);
  await offer();
  await tick('superseded');
  await clickSel('input[data-facet="task"][data-value="T-12"]');
  await holds('a Status ticked while the task is shown is the new choice', [
    [false, true, false],
    '["superseded"]',
    ['Superseded'],
    'superseded',
  ]);
  await offer();
  await clearAll();
  await holds('Clear all clears the choice set aside too', [[false, false, false], '[]', [], '']);
  await opened(many[0]);
  await h.key('Escape');
  await h.until(`!document.querySelector('.mem-r-title')`, 5000);
}

async function theSearch(ctx) {
  const { h, E, api, notes, isOut, clickSel, view, rows, tick, clearAll, themeName } = ctx;
  const q = 'weekly budget';
  const found = (await api('search?q=' + encodeURIComponent(q))).results.map((r) => notes.find((n) => n.id === r.id));
  h.check('the invented search finds notes in force and others', found.some(isOut) && found.some((n) => !isOut(n)));
  await clickSel('#mem-search');
  await h.page('Input.insertText', { text: q });
  await h.until(`(document.querySelector('.mem-search-status') || {}).textContent.includes('Full-text')`, 8000);
  await sleep(200);
  const listed = await E(`[...document.querySelectorAll('.mem-results:not([hidden]) .mem-result')].map((b) => b.dataset.id)`);
  const marked = await E(`(${M}.probe().matches || []).slice().sort()`);
  h.check(
    'the search lists and marks what it finds, superseded and expired notes too, with no offer',
    listed.length === Math.min(8, found.length) && same(marked, ids(found)) && !(await E(`!!document.querySelector('.mem-offer')`)),
    JSON.stringify([listed.length, marked.length, found.length]),
  );
  const old = found.slice(0, 8).find(isOut),
    now = found.slice(0, 8).find((n) => !isOut(n));
  const title = (n) => `.mem-result[data-id="${n && n.id}"] .mem-result-title`;
  await quieter(ctx, 'search results', title(old), title(now));
  await h.shot(`inforce-search-${themeName}-1440`);
  await h.audit('the Memory search with notes no longer in force');
  await E(`document.activeElement.blur()`);
  await tick('active');
  await view('table');
  h.check(
    'under In force the table of the search holds the found notes in force alone',
    same(await rows(), ids(found.filter((n) => !isOut(n)))),
  );
  await E(`(() => { const i = document.getElementById('mem-search'); i.value = ''; i.dispatchEvent(new Event('input')); })()`);
  await clearAll();
  await view('map');
}

async function theLists(ctx) {
  const { h, superseded, recent, tick, themeName } = ctx;
  await h.audit(`the Memory page as opened (${themeName})`);
  const title = (id) => `.mem-recent-chip[data-id="${id}"] .mem-recent-t`;
  const inForce = await ctx.E(`(document.querySelector('.mem-recent-chip:not(.is-old)') || { dataset: {} }).dataset.id || ''`);
  h.check('the newest list holds a note in force', !!inForce);
  const now = await readsAs(ctx, title(inForce));
  await tick('superseded');
  const old = (await recent()).find((id) => superseded.some((n) => n.id === id));
  const was = await readsAs(ctx, title(old));
  h.check(
    'the newest list: a note no longer in force is fainter than one in force and its words stay at 4.5:1 or more',
    was.ratio >= 4.5 && was.ratio < now.ratio * 0.8,
    JSON.stringify([was, now]),
  );
  await tick('superseded');
}

async function thePhone(ctx) {
  const { h, E, srv, hash, ticked } = ctx;
  const p = await phonePage(h, srv.base);
  await p.device(412, 915);
  const filtersUp = () => p.press('.mem-left > .mem-strip');
  const flip = () => p.press('input[data-facet="status"][data-value="expired"]');
  const holds = async (what, on) => {
    const address = on ? '#/memory/status=expired' : '#/memory';
    h.check(what, same(await ticked(), [false, false, on]) && (await hash()) === address, JSON.stringify([await ticked(), await hash()]));
  };
  for (const { how, shut } of [
    { how: 'its button', shut: () => p.press('.mem-collapse') },
    { how: "the system's back", shut: () => p.back() },
  ]) {
    await p.open('#/usage');
    await E(`location.hash = '#/memory'`);
    await h.until(READY, 15000);
    await p.rest();
    await filtersUp();
    await flip();
    await shut();
    await holds(`phone: a tick in the sheet, closed by ${how}, stays`, true);
    await E('location.reload()');
    await sleep(200);
    await h.until(READY, 20000);
    await p.rest();
    await holds(`phone: and over a reload (${how})`, true);
    await filtersUp();
    await flip();
    await shut();
    await holds(`phone: taken off and closed by ${how}, it stays off`, false);
  }
  await h.page('Emulation.setTouchEmulationEnabled', { enabled: false });
  await h.page('Emulation.clearDeviceMetricsOverride');
  await h.viewport(1440, 900);
}

// A note is replaced while the page is open.
// Five invented notes in files a fake asys reads: `put` writes the graph, `whole` the one note read.
function liveNotes(h, change = /** @type {(n: any, i: number) => any} */ ((n) => n)) {
  const dir = h.tempDir('memory-inforce');
  const mk = (id, title, kind, date) => ({
    id,
    title,
    kind,
    namespace: 'common/policy',
    scope: 'common/policy',
    owner: 'North',
    date,
    confidence: 'measured',
    status: 'active',
    excerpt: title,
    task: null,
    topic: null,
  });
  // three notes of one kind, reliability and day: one of them is replaced by another
  const live = [
    mk('20261220-rule-one-0001', 'Rule one', 'decision', '2026-12-20'),
    mk('20261220-rule-two-0002', 'Rule two', 'decision', '2026-12-20'),
    mk('20261220-rule-three-0003', 'Rule three', 'decision', '2026-12-20'),
    mk('20261218-lesson-0004', 'A lesson', 'lesson', '2026-12-18'),
    mk('20261210-result-0005', 'A result', 'result', '2026-12-10'),
  ].map(change);
  const graphFile = path.join(dir, 'graph.json'),
    noteFile = path.join(dir, 'note.json'),
    foundFile = path.join(dir, 'found.json');
  // the ids a search finds, in the server's shape
  const found = (list) =>
    writeFileSync(
      foundFile,
      JSON.stringify({ query: 'x', mode: 'fts', results: list.map((id) => ({ id, title: id, score: 1, excerpt: id })) }),
    );
  const put = (nodes, edges = []) =>
    writeFileSync(
      graphFile,
      JSON.stringify({
        schema: 1,
        generated_at: '2026-12-20T10:00:00Z',
        namespaces: [{ name: 'common/policy', count: nodes.length }],
        nodes,
        edges,
      }),
    );
  const whole = (n, more) => writeFileSync(noteFile, JSON.stringify({ ...n, body: 'An invented body.', links: [], ...more }));
  put(live);
  whole(live[1]);
  const fake = path.join(dir, 'asys');
  writeFileSync(
    fake,
    `#!/bin/sh\ncase "$2" in\ngraph) cat '${graphFile}';;\nread) cat '${noteFile}';;\nsearch) cat '${foundFile}';;\nesac\n`,
  );
  chmodSync(fake, 0o755);
  mkdirSync(path.join(dir, 'bots'), { recursive: true });
  const config = h.writeConfig('inforce-live', {
    version: 1,
    source: { orcaCommand: path.join(dir, 'no-such-orca'), botsDir: path.join(dir, 'bots') },
    bots: [{ id: 'a', name: 'A' }],
    work: { asys: { bin: fake } },
  });
  return { live, put, whole, found, config };
}

async function replacedWhileOpen(ctx) {
  const { h, E, bin, open, marks, text, hash, opened, totals } = ctx;
  const { live, put, whole, config } = liveNotes(h);
  const own = await h.serve(bin, ['-config', config, '-no-containers']);
  const [one, two] = live;
  await open(own.base + '#/memory/' + two.id);
  await opened(two);
  await sleep(600);
  // the rows, the levels and every mark's place and cell, and the map's size
  const stand = () =>
    E(
      `(() => { ${M}.redraw(); const c = document.querySelector('.mem-c3-canvas').getBoundingClientRect(); return { table: JSON.stringify([${M}.floor(), ${M}.levels(), ${M}.strips().rows.map((r) => r.p.map((p) => p.map(Math.round)))]), size: [c.width, c.height], at: Object.fromEntries(${M}.marks().map((m) => [m.id, [Math.round(m.x), Math.round(m.y), m.cell]])) }; })()`,
    );
  const before = await stand();
  const after = live.map((n) => (n.id === two.id ? { ...n, status: 'superseded' } : n));
  whole(after[1], { superseded_by: one.id });
  put(after, [{ from: one.id, to: two.id, type: 'supersedes' }]);
  // nothing is pressed and nothing told: the page reads the notes again by itself
  h.check(
    'a note replaced while the page is open moves to the Superseded row by itself',
    await h.until(
      `(${M}.redraw(), (${M}.marks().find((m) => m.id === ${JSON.stringify(two.id)}) || { cell: '||' }).cell.split('|')[1] === '4')`,
      90000,
    ),
  );
  await sleep(700);
  const moved = await stand();
  h.check('rows and levels stay where they were', before.table === moved.table, JSON.stringify([before.table, moved.table]));
  h.check('the map keeps its size', same(before.size, moved.size), JSON.stringify([before.size, moved.size]));
  h.check(
    'the notes of other places do not move',
    live.slice(3).every((n) => same(before.at[n.id], moved.at[n.id])),
    JSON.stringify([before.at, moved.at]),
  );
  h.check(
    'and none leaves: every total is as before',
    same(await marks(), ids(live)) && same(await totals(), ['5 notes', '', 5]),
    JSON.stringify(await totals()),
  );
  h.check(
    'the open note names the one that replaced it',
    await h.until(`(document.querySelector('.mem-banner.is-warn') || {}).textContent === 'Superseded by ${one.title}'`, 30000),
    await text('.mem-banner.is-warn'),
  );
  h.check('and stays open', (await hash()) === '#/memory/' + two.id, await hash());
}

// An answer as long as the server gives may have left matches out.
async function answersFullOrShort(ctx) {
  const { h, E, bin, open, text, clickSel } = ctx;
  const { live, found, config } = liveNotes(h);
  const own = await h.serve(bin, ['-config', config, '-no-containers']);
  await open(own.base + '#/memory');
  // the server answers 60 at most; a note the page does not know is counted by neither
  const answer = (n) => [live[0].id, ...Array.from({ length: n - 1 }, (_, i) => '20261201-filler-' + (1000 + i))];
  for (const [length, words, what] of [
    [60, '1+ matches · ', 'a full answer says there may be more matches than it lists'],
    [59, '1 match · ', 'an answer one short of full counts what it lists'],
  ]) {
    found(answer(length));
    await E(`(() => { const i = document.getElementById('mem-search'); i.value = ''; i.dispatchEvent(new Event('input')); })()`);
    await clickSel('#mem-search');
    await h.page('Input.insertText', { text: 'answer of ' + length });
    await h.until(`(document.querySelector('.mem-search-status') || {}).textContent.includes('Full-text')`, 8000);
    await sleep(200);
    h.check(what, (await text('.mem-search-status')).startsWith(words), await text('.mem-search-status'));
  }
  await E(`(() => { const i = document.getElementById('mem-search'); i.value = ''; i.dispatchEvent(new Event('input')); })()`);
}

// A status nobody knows is in force, wherever a note is drawn or counted.
async function aStatusNobodyKnows(ctx) {
  const { h, E, bin, open, marks, tick, view, clearAll, statusRows, opened } = ctx;
  const { live, whole, config } = liveNotes(h, (n, i) =>
    i === 1 ? { ...n, status: 'withdrawn' } : i === 2 ? { ...n, status: 'superseded' } : n,
  );
  whole(live[0]);
  const own = await h.serve(bin, ['-config', config, '-no-containers']);
  const [known, unknown, old] = live;
  await open(own.base + '#/memory');
  const counts = (await statusRows()).map((r) => r[2]);
  h.check('a status nobody knows is counted in force', same(counts, ['4', '1', '0']), JSON.stringify(counts));
  await tick('active');
  const shown = await marks();
  h.check('and In force shows it', same(shown, ids(live.filter((n) => n !== old))), JSON.stringify(shown));
  await clearAll();
  // the colour in the middle of a mark: a filled one has its author's there, one in outline does not
  const middles = await E(
    `(() => { ${M}.redraw(); const c = document.querySelector('.mem-c3-canvas'), k = c.width / c.getBoundingClientRect().width;
      return Object.fromEntries(${M}.marks().map((m) => [m.id, [...c.getContext('2d').getImageData(Math.round(m.x * k), Math.round(m.y * k), 1, 1).data]])); })()`,
  );
  const alike = (a, b) => a.every((v, i) => Math.abs(v - b[i]) < 24);
  h.check(
    'its mark on the map is filled, as of a note in force',
    alike(middles[unknown.id], middles[known.id]) && !alike(middles[old.id], middles[known.id]),
    JSON.stringify([middles[known.id], middles[unknown.id], middles[old.id]]),
  );
  // whether the note is drawn as an old one there, and its author's mark in outline
  const drawn = (q) =>
    E(`(() => { const n = document.querySelector(${JSON.stringify(q)});
      return n ? [!!n.closest('.is-old'), !!n.querySelector('.mem-mark.is-hollow')] : null; })()`);
  const plain = async (what, q) => h.check(what, same(await drawn(q), [false, false]), JSON.stringify(await drawn(q)));
  await plain('nor is it old in the newest list', `.mem-recent-chip[data-id="${unknown.id}"]`);
  await view('table');
  await plain('nor in the table', `.mem-table tr[data-id="${unknown.id}"]`);
  await view('map');
  await E(`location.hash = '#/memory/${known.id}'`);
  await opened(known);
  await sleep(300);
  await plain('nor among the related notes', `.mem-links li:has(a[href="#/memory/${unknown.id}"])`);
  const aside = await drawn(`.mem-links li:has(a[href="#/memory/${old.id}"])`);
  h.check('where a superseded note is', same(aside, [true, true]), JSON.stringify(aside));
}

Harness.main(async (h) => {
  const E = (x) => h.evaluate(x);
  const bin = h.build();
  const srv = await h.serve(bin, ['-example', 'studio', '-no-containers']);
  const api = async (p) => (await fetch(srv.base + 'api/v3/memory/' + p)).json();
  const notes = (await api('graph')).nodes;
  const isOut = (n) => n.status === 'superseded' || n.status === 'expired';
  const current = notes.filter((n) => !isOut(n));
  const superseded = notes.filter((n) => n.status === 'superseded'),
    expired = notes.filter((n) => n.status === 'expired');
  const replaced = superseded.find((n) => n.title.startsWith('Weekly budget alerts at 80')) || superseded[0];
  const replacedBy = (await api('note/' + replaced.id)).superseded_by;
  await h.browser({ ready: false });
  await h.viewport(1440, 900);
  const themeName = h.opts.theme || 'dark';
  const ctx = { h, E, bin, srv, api, themeName, notes, isOut, current, superseded, expired, replacedBy };
  pageTools(ctx);
  await onOpening(ctx);
  await theLists(ctx);
  await theFilterNarrows(ctx);
  await theChoiceStays(ctx);
  await whatReplacedAndExpiredSay(ctx);
  await theSearch(ctx);
  await theRelatedLinks(ctx);
  await theListOfACrowd(ctx);
  await theOfferOfATask(ctx);
  await theOfferKeepsTheStatus(ctx);
  await thePhone(ctx);
  await replacedWhileOpen(ctx);
  await answersFullOrShort(ctx);
  await aStatusNobodyKnows(ctx);
  h.check('no console error, exception or CSP violation on the page', h.problems.length === 0, JSON.stringify(h.problems.slice(0, 3)));
});
