#!/usr/bin/env node
// Headless browser checks of the v3 Memory section on the program's INVENTED
// demo notes and on a fake asys written into the check's temporary folder.
//
//   node test/browser/memory.mjs [--out DIR] [--chrome PATH] [--theme light]
//
// It checks: the section opens, the map draws a mark per note in a cluster
// per namespace with no overlapping marks, the legend and the recent strip;
// a facet filters the map (and its counts agree with the notes); a search
// highlights its matches (the ids are the API's); clicking a node shows the
// whole note (text from beyond the excerpt), the front matter chips, the
// owner's quote of a decision and the supersede chain; focus mode dims what
// is not linked; the keyboard walks between linked notes; the table sorts by
// each column and follows the filters; #/memory/<id> opens a note; hostile
// Markdown never becomes HTML; a live setup with and without work.asys; a
// note, the first reading and a search while the server is away
// (lib/note-away-check.mjs); no console error; no request to any host but the app; the contrast audit.

import { writeFileSync, mkdirSync, chmodSync } from 'node:fs';
import path from 'node:path';
import { checkFullscreen, checkFullscreenAway, LISTENED } from './lib/fullscreen-check.mjs';
import { checkNoteAway, checkNotesAway, checkMovedOn } from './lib/note-away-check.mjs';
import { Harness, sleep } from './lib/harness.mjs';
import { writeSynthPack } from './lib/synth-pack.mjs';

// The demo's notes are dated, ids and all, by the day its server starts, and the check restarts that server
// with ids it read at the beginning. So the check, its server and its Chrome live where it is midday now:
// no day changes under them. (In Etc/GMT names the sign is the other way round.)
const east = 12 - new Date().getUTCHours();
process.env.TZ = 'Etc/GMT' + (east > 0 ? '-' : '+') + Math.abs(east);

// A note answered with fields of wrong types is shown as far as it can be.
async function checkWrongTypes(h) {
  const E = (x) => h.evaluate(x);
  const shown = await E(`(async () => {
    const { wholeNote } = await import('/v3/memory/notes.js'), { createReader } = await import('/v3/memory/reader.js');
    const good = { id: 'a-1', body: 'The text.', title: 'Invented', kind: 'lesson', owner: 'Alder', date: '2026-03-05' }, bad = [];
    for (const field of ['owner', 'kind', 'date', 'saved_at', 'expires', 'review_date', 'links', 'title', 'status', 'confidence', 'quote', 'superseded_by'])
      for (const value of [null, 0, 5, true, [], ['x'], {}, { toString: 1 }]) {
        const reader = createReader();
        try {
          reader.showNote(wholeNote({ ...good, [field]: value }, 'a-1'), { node: () => null });
          if (!reader.root.querySelector('.mem-r-title').textContent || !reader.root.textContent.includes('The text.')) bad.push([field, value]);
        } catch (err) {
          bad.push([field, JSON.stringify(value), String(err)]);
        }
      }
    return bad; })()`);
  h.check(
    'a note with an owner, kind, date, link or title of any wrong type is shown',
    shown.length === 0,
    JSON.stringify(shown.slice(0, 4)),
  );
}

// An answer that is no whole note is said and not kept; one with a few wrong fields is shown.
async function checkBadNotes(h, target) {
  const E = (x) => h.evaluate(x);
  // the page's next readings of the note answer with `next`, then as the monitor does
  await E(`(() => {
    const real = window.fetch;
    window.__amNote = { next: [], asked: 0 };
    window.fetch = (url, init) => {
      if (!String(url).includes('memory/note/')) return real(url, init);
      window.__amNote.asked++;
      const body = window.__amNote.next.shift();
      return body === undefined ? real(url, init) : Promise.resolve(new Response(body, { headers: { 'Content-Type': 'application/json' } }));
    };
    document.getElementById('tb-refresh').click(); // what was kept is forgotten
  })()`);
  await sleep(400);
  const open = async (/** @type {unknown[]} */ ...next) => {
    await E(
      `(location.hash = '#/memory', window.__amNote.next = ${JSON.stringify(next.map((n) => JSON.stringify(n)))}, window.__amNote.asked = 0)`,
    );
    await sleep(200);
    await E(`location.hash = '#/memory/${target.id}'`);
  };
  const title = `document.querySelector('.mem-r-title')?.textContent`,
    said = `document.querySelector('.mem-reader-error')?.textContent`;
  await open({ id: target.id, title: 'Release checklist' });
  h.check(
    'an answer that is no whole note is said in words',
    await h.until(`${said} === "This note could not be readThe monitor's answer is not readable.Try again"`, 5000),
    JSON.stringify(await E(said)),
  );
  await E(`document.querySelector('.mem-reader-error button').click()`);
  h.check(
    'and Try again asks the monitor anew and shows the note',
    await h.until(`${title} === 'Release checklist' && window.__amNote.asked === 2`, 5000),
  );
  await E(`document.getElementById('tb-refresh').click()`);
  await sleep(400);
  await open({ id: target.id, title: 'Release checklist', owner: 5, kind: {}, date: [], body: 'The text.', links: 7 });
  h.check(
    'a note whose owner is a number is shown in the page, with no error',
    (await h.until(`${title} === 'Release checklist'`, 5000)) && !(await E(said)),
    JSON.stringify(await E(said)),
  );
  await E(`(location.hash = '#/memory', document.getElementById('tb-refresh').click())`);
  await sleep(400);
}

async function theFirstVisit(ctx) {
  const { h, E, srv, notes, settled, mapReady } = ctx;
  const arrive = async () => {
    await h.page('Page.navigate', { url: 'about:blank' });
    await h.page('Page.navigate', { url: srv.base + '#/agents' });
    await h.until(`${settled} && document.body.dataset.section === 'agents'`, 20000);
    await sleep(500);
  };
  const lists = `({ rows: document.querySelectorAll('.mem-f-row').length, newest: document.querySelectorAll('.mem-recent-chip').length, clear: [...document.querySelectorAll('.mem-f-head .mem-link-btn')].some((b) => !b.hidden) })`;
  const hasMap = `(() => { const m = document.querySelector('.mem-c3'); return !!m && m._mem3.probe().notes > 0; })()`;
  await arrive();
  const frames = await E(`new Promise((done) => {
    const seen = [];
    const look = () => {
      if (${hasMap}) seen.push({ count: document.querySelector('.section-head[data-page="memory"] .section-extra').textContent, ...${lists} });
      if (seen.length < 2) requestAnimationFrame(look); else done(seen);
    };
    requestAnimationFrame(look);
    location.hash = '#/memory';
  })`);
  h.check(
    'first visit: the map and the count come in one frame, the filters and the newest notes in the next',
    frames[0].count === notes.length + ' notes' &&
      !frames[0].rows &&
      !frames[0].newest &&
      !frames[0].clear &&
      frames[1].rows > 0 &&
      frames[1].newest === 10 &&
      !frames[1].clear,
    JSON.stringify(frames),
  );
  await arrive();
  // The page changes within the call, before the frame the lists wait for.
  const left = await E(`new Promise((done) => {
    const jump = (hash) => { const oldURL = location.href; history.replaceState(history.state, '', hash); dispatchEvent(new HashChangeEvent('hashchange', { oldURL, newURL: location.href })); };
    const watch = new MutationObserver(() => {
      if (!${hasMap}) return;
      watch.disconnect();
      jump('#/agents');
      requestAnimationFrame(() => setTimeout(() => setTimeout(() => {
        const hidden = ${lists};
        jump('#/memory');
        done({ hidden, shown: ${lists} });
      })));
    });
    watch.observe(document.body, { childList: true, characterData: true, subtree: true });
    location.hash = '#/memory';
  })`);
  h.check(
    'left before the frame of the lists, they are not drawn while hidden',
    !left.hidden.rows && !left.hidden.newest,
    JSON.stringify(left),
  );
  h.check('...and shown again, the page has them at once', left.shown.rows > 0 && left.shown.newest === 10, JSON.stringify(left));

  await h.page('Page.navigate', { url: 'about:blank' });
  await h.page('Page.navigate', { url: srv.base + '#/memory' });
  h.check('the Memory section opens at #/memory and draws the map', await h.until(mapReady, 20000));
}

async function theRailAndTheHeader(ctx) {
  const { h, E, notes, text } = ctx;
  await sleep(600);
  const rail = await E(`[...document.querySelectorAll('#rail-list .rail-link')].map((a) => a.getAttribute('href'))`);
  h.check(
    'the rail has a Memory link and it is the current page',
    rail.includes('#/memory') && (await E(`document.querySelector('.rail-link[aria-current="page"]').getAttribute('href') === '#/memory'`)),
  );
  h.check(
    "the header says how many notes (the demo label is the top bar's, said once)",
    (await text('.section-head[data-page="memory"] .section-extra')) === notes.length + ' notes' &&
      !/Demo data/.test(await text('.section-mem')) &&
      (await text('#work-chip')) === 'Demo data',
  );
}

async function theMapOfTheNotes(ctx) {
  const { h, E, themeName, notes, same } = ctx;
  const drawnIds = await E(
    `(() => { const m = document.querySelector('.mem-c3')._mem3; m.redraw(); return m.marks().map((k) => k.id).sort(); })()`,
  );
  h.check(
    'the map draws one mark per note',
    same(drawnIds, notes.map((n) => n.id).sort()),
    JSON.stringify([drawnIds.length, notes.length]),
  );
  h.check(
    'the shelves name the five kinds, the six reliabilities and dates',
    await E(
      `(() => { const l = document.querySelector('.mem-c3')._mem3.labels(), of = (r) => l.filter((x) => x.role === r).map((x) => x.text).sort().join(); return of('column') === 'Artefact,Decision,Lesson,Result,State' && of('row') === 'Estimated,Expired,Measured,Stated,Superseded,Unsourced' && l.some((x) => x.role === 'date'); })()`,
    ),
  );
  const kindsDrawn = await E(`document.querySelector('.mem-c3')._mem3.probe().kinds`);
  h.check(
    'every kind of note in the demo is drawn (each kind has its own column)',
    kindsDrawn.length === 5 && same(kindsDrawn, [...new Set(notes.map((n) => n.kind))].sort()),
    JSON.stringify(kindsDrawn),
  );
  const newest = notes
    .slice()
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : a.id < b.id ? -1 : 1))
    .slice(0, 10)
    .map((n) => n.id);
  h.check(
    'the strip of the newest notes lists the ten latest, newest first',
    same(await E(`[...document.querySelectorAll('.mem-recent-chip')].map((c) => c.dataset.id)`), newest),
  );
  await h.shot(`memory-map-${themeName}-1512x982`);
}

// the clock moves a week past midnight while the page is open: the floors and the newest list are renamed
// The connections between the notes, read from the last frame (lines()) against the monitor's own edges:
// what rests in each mode of the Links switch, what the pointer alone lights, which way a replacement's
// arrow points, and that no line is of one topic alone.
const M = `document.querySelector('.mem-c3')._mem3`;
const LINKS_KEY = 'agent-monitor.v3.memory.links';

async function linkTools(ctx) {
  const { h, E, graph, clickSel } = ctx;
  const idle = () => h.until(`${M}.probe().idle`, 8000);
  const lines = async () => {
    await idle();
    return E(`(${M}.redraw(), ${M}.lines())`);
  };
  const press = async (n) => {
    await clickSel(`.mem-seg[aria-label="Links"] .mem-seg-btn:nth-child(${n})`);
    await idle();
  };
  const pressed = () => E(`document.querySelector('.mem-seg[aria-label="Links"] [aria-pressed="true"]')?.textContent`);
  const kept = () => E(`localStorage.getItem('${LINKS_KEY}')`);
  const marks = await E(`${M}.marks()`);
  const at = new Map(marks.map((m) => [m.id, m]));
  const apart = (a, b) => at.has(a) && at.has(b) && Math.hypot(at.get(a).x - at.get(b).x, at.get(a).y - at.get(b).y) > 60;
  const joins = (l, e) => (l.tail === e.from && l.head === e.to) || (l.tail === e.to && l.head === e.from);
  // every line is an edge of the monitor's of its type, a replacement's from the older note to the newer
  const true_ = (l) =>
    graph.edges.some((e) => e.type === l.type && (l.type === 'supersedes' ? l.tail === e.to && l.head === e.from : joins(l, e)));
  const markOf = (id) => (at.get(id)?.crowd ? at.get(id).cell : id);
  // is there a line for every edge of these types whose marks stand well apart (one for each two marks)
  const all = (drawn, types) =>
    graph.edges
      .filter((e) => types.includes(e.type) && apart(e.from, e.to))
      .every((e) => drawn.some((l) => [markOf(l.tail), markOf(l.head)].sort().join() === [markOf(e.from), markOf(e.to)].sort().join()));
  return { idle, lines, press, pressed, kept, marks, at, apart, joins, true_, all };
}

async function theLinksAtRest(ctx, t) {
  const { h, E, themeName } = ctx;
  await h.move(5, 5);
  const chains = await t.lines();
  h.check(
    'Links starts at Chains: the replacements rest on the map, each arrow from the older note to the newer, and nothing else',
    (await t.pressed()) === 'Chains' &&
      (await E(`${M}.probe().linkMode`)) === 'chains' &&
      chains.length > 0 &&
      chains.every((l) => l.type === 'supersedes' && l.rest && l.arrow && t.true_(l)) &&
      t.all(chains, ['supersedes']),
    JSON.stringify([await t.pressed(), chains]),
  );
  await h.shot(`mem-chains-${themeName}`);
  await theStrongAndTheOff(ctx, t, chains);
}

async function theStrongAndTheOff(ctx, t, chains) {
  const { h, themeName } = ctx;
  await t.press(3);
  const strong = await t.lines();
  h.check(
    'Strong adds the mentions, fainter than the replacements, is kept, and draws no line of a task or a topic',
    (await t.pressed()) === 'Strong' &&
      (await t.kept()) === '"strong"' &&
      strong.length > chains.length &&
      strong.every((l) => ['supersedes', 'mentions'].includes(l.type) && l.rest && t.true_(l)) &&
      strong.filter((l) => l.type === 'mentions').every((l) => !l.arrow && l.alpha < chains[0].alpha) &&
      t.all(strong, ['supersedes', 'mentions']),
    JSON.stringify([chains.length, strong]),
  );
  await h.shot(`mem-strong-${themeName}`);
  await t.press(1);
  const off = await t.lines();
  h.check('Off leaves no line at rest, and is kept', off.length === 0 && (await t.kept()) === '"off"', JSON.stringify(off));
}

// A note alone on its mark, connected by an edge of a line type to one drawn well apart from it.
function pointable(ctx, t) {
  const alone = (m) => !m.crowd && t.marks.every((o) => o === m || Math.hypot(o.x - m.x, o.y - m.y) > 2 * (o.r + m.r));
  const lineEdges = ctx.graph.edges.filter((e) => e.type !== 'same_topic');
  const found = t.marks
    .filter(alone)
    .map((m) => ({ id: m.id, edges: lineEdges.filter((e) => (e.from === m.id || e.to === m.id) && t.apart(e.from, e.to)) }))
    .filter((c) => c.edges.length);
  return found.sort((a, b) => b.edges.length - a.edges.length)[0];
}

async function thePointerPreviews(ctx, t) {
  const { h, E, themeName, graph } = ctx;
  const pick = pointable(ctx, t);
  const other = (e) => (e.from === pick.id ? e.to : e.from);
  const near = pick.edges.map(other);
  const xy = await E(`${M}.nodeScreenRect(${JSON.stringify(pick.id)})`);
  await h.move(xy.x, xy.y);
  await t.idle();
  const probe = await E(`${M}.probe()`),
    alphas = await E(`Object.fromEntries(${M}.marks().map((m) => [m.id, ${M}.markAlpha(m.id)]))`),
    drawn = await t.lines();
  const dim = Object.keys(alphas).filter((id) => alphas[id] === 0.25);
  h.check(
    'the pointer on a note, with no click, lights it and its connected notes and dims the others',
    probe.selected === null &&
      probe.hover === pick.id &&
      [pick.id, ...near].every((id) => alphas[id] === 1) &&
      dim.length > 0 &&
      dim.every((id) => !graph.edges.some((e) => e.type !== 'same_topic' && t.joins({ tail: pick.id, head: id }, e))),
    JSON.stringify([pick, probe.hover, near.map((id) => alphas[id]), dim.length]),
  );
  h.check(
    'and draws their lines at full strength, also with Off, none of one topic',
    near.every((id) => drawn.some((l) => t.joins(l, { from: pick.id, to: id }))) &&
      drawn.every((l) => !l.rest && l.type !== 'same_topic' && t.true_(l)),
    JSON.stringify(drawn),
  );
  await h.shot(`mem-hover-${themeName}`);
  await E(`location.hash = '#/memory/${pick.id}'`);
  await h.until(`${M}.probe().selected === ${JSON.stringify(pick.id)}`, 8000);
  await h.move(5, 5);
  const chosen = await t.lines(),
    lit = await E(`${JSON.stringify(near)}.map((id) => ${M}.markAlpha(id))`);
  h.check(
    'chosen, the note keeps its connected notes lit and their lines',
    lit.every((a) => a === 1) && chosen.every((l) => !l.rest && l.type !== 'same_topic' && t.true_(l)) && chosen.length > 0,
    JSON.stringify([lit, chosen]),
  );
  await E(`location.hash = '#/memory'`);
  await h.until(`${M}.probe().selected === null`, 8000);
  await t.idle();
  h.check(
    'the pointer gone, every mark is lit again and no line is left',
    (await t.lines()).length === 0 && (await E(`${M}.marks().every((m) => ${M}.markAlpha(m.id) === 1)`)),
  );
}

// A note of the same topic that no line joins to it: the reader lists it, the map draws nothing to it.
async function aTopicIsNoLine(ctx, t) {
  const { h, E, graph, notes } = ctx;
  const lined = (a, b) => graph.edges.some((e) => e.type !== 'same_topic' && t.joins({ tail: a, head: b }, e));
  const topic = graph.edges.find((e) => e.type === 'same_topic' && !lined(e.from, e.to) && t.apart(e.from, e.to));
  const note = notes.find((n) => n.id === topic.from);
  const mates = notes.filter((n) => n.namespace === note.namespace && n.id !== note.id && !lined(note.id, n.id));
  await E(`location.hash = '#/memory/${note.id}'`);
  await h.until(`${M}.probe().selected === ${JSON.stringify(note.id)} && !!document.querySelector('.mem-reader .mem-links')`, 8000);
  const drawn = await t.lines();
  const read = await E(`document.querySelector('.mem-reader section[aria-label="Related notes"]').textContent`);
  h.check(
    'notes of one topic are in the related list of the reader and have no line on the map',
    !drawn.some((l) => l.type === 'same_topic' || t.joins(l, topic)) &&
      !drawn.some((l) => mates.some((n) => t.joins(l, { from: note.id, to: n.id }))) &&
      mates.length > 0 &&
      read.includes('Same topic') &&
      mates.some((n) => read.includes(n.title)),
    JSON.stringify([topic, drawn, read.slice(0, 200)]),
  );
  const before = await E(`[${M}.probe().selected, ${M}.marks().map((m) => ${M}.markAlpha(m.id))]`);
  const far = t.marks.find((m) => !m.crowd && m.id !== note.id && before[1][t.marks.indexOf(m)] < 1);
  const xy = await E(`${M}.nodeScreenRect(${JSON.stringify(far.id)})`);
  await h.move(xy.x, xy.y);
  await t.idle();
  const after = await E(`[${M}.probe().selected, ${M}.marks().map((m) => ${M}.markAlpha(m.id))]`);
  h.check(
    'with a note chosen, the pointer on another tells its title and lights nothing else',
    JSON.stringify(before) === JSON.stringify(after) && (await E(`!!${M}.probe().hover`)),
    JSON.stringify([before, after]),
  );
  await h.move(5, 5);
  await E(`location.hash = '#/memory'`);
  await h.until(`${M}.probe().selected === null`, 8000);
}

async function theLinksOfTheFiltered(ctx, t) {
  const { h, E, clickSel } = ctx;
  await t.press(3);
  const every = (await t.lines()).length;
  await h.until(`!!document.querySelector('input[data-facet="kind"][data-value="decision"]')`, 8000);
  await clickSel('input[data-facet="kind"][data-value="decision"]');
  const drawn = await t.lines(),
    shown = await E(`${M}.probe().shown`);
  h.check(
    'a filter leaves lines only between the notes it leaves',
    drawn.length < every && drawn.every((l) => shown.includes(l.tail) && shown.includes(l.head)),
    JSON.stringify([every, drawn.length, shown.length]),
  );
  await clickSel('.mem-f-head .mem-link-btn');
  await t.idle();
}

// Where the bar has no room for both switches, Links stands among the map's own buttons, and works there.
async function theLinksOnAPhone(ctx, t) {
  const { h, E } = ctx;
  const where = () =>
    E(`(() => { const set = document.querySelector('.mem-linkset'), r = set.getBoundingClientRect(), more = document.getElementById('tb-more').getBoundingClientRect();
      return { inMap: !!set.closest('.mem-controls'), inWindow: r.left >= 0 && r.right <= innerWidth, clear: r.top >= more.bottom || r.right <= more.left }; })()`);
  await h.viewport(390, 844);
  await h.until(`!!document.querySelector('.mem-controls .mem-linkset')`, 8000);
  await sleep(600);
  const phone = await where();
  await t.press(1);
  const off = await t.pressed();
  h.check(
    'on a phone the Links switch stands among the buttons over the map, inside the window, and works there',
    phone.inMap && phone.inWindow && phone.clear && off === 'Off' && (await t.lines()).length === 0,
    JSON.stringify([phone, off]),
  );
  await h.viewport(1512, 982);
  await sleep(600);
  h.check('and with the room back it is in the bar again', await E(`!!document.querySelector('#topbar .mem-linkset')`));
}

async function theLinksOfTheMap(ctx) {
  const { h, srv, mapReady } = ctx;
  await h.page('Page.navigate', { url: 'about:blank' });
  await h.page('Page.navigate', { url: srv.base + '#/memory' });
  await h.until(mapReady, 20000);
  await sleep(600);
  const t = await linkTools(ctx);
  await theLinksAtRest(ctx, t);
  await thePointerPreviews(ctx, t);
  await aTopicIsNoLine(ctx, t);
  await theLinksOfTheFiltered(ctx, t);
  await theLinksOnAPhone(ctx, t);
  await t.press(3);
  await h.page('Page.navigate', { url: 'about:blank' });
  await h.page('Page.navigate', { url: srv.base + '#/memory' });
  await h.until(mapReady, 20000);
  h.check(
    'the Links mode is the same after a load',
    (await t.pressed()) === 'Strong' && (await h.evaluate(`${M}.probe().linkMode`)) === 'strong',
  );
  await t.press(2);
  await h.move(5, 5);
}

async function theDayTurns(ctx) {
  const { h, E } = ctx;
  const dayWords = () =>
    E(
      `JSON.stringify([document.querySelector('.mem-c3')._mem3.labels().filter((x) => x.role === 'date').map((x) => x.text), [...document.querySelectorAll('.mem-recent-d')].map((n) => n.textContent)])`,
    );
  const builds = () => E(`document.querySelector('.mem-c3')._mem3.probe().builds`);
  const [floors0, newest0] = JSON.parse(await dayWords());
  const builds0 = await builds();
  await E(`window.__now = Date.now, Date.now = () => window.__now.call(Date) + 7 * 86400000`);
  const renamed = await h.until(`document.querySelector('.mem-c3')._mem3.probe().builds > ${builds0}`, 8000);
  await sleep(200);
  const [floors1, newest1] = JSON.parse(await dayWords());
  h.check(
    'after the day changes the floors and the newest list are renamed',
    renamed && JSON.stringify(floors1) !== JSON.stringify(floors0) && JSON.stringify(newest1) !== JSON.stringify(newest0),
    JSON.stringify([renamed, floors0, floors1, newest0[0], newest1[0]]),
  );
  await E(`Date.now = window.__now`);
  if (renamed) await h.until(`document.querySelector('.mem-c3')._mem3.probe().builds > ${builds0 + 1}`, 8000);
}

async function theShapesOfTheAuthors(ctx) {
  const { h, E, sel, count } = ctx;
  const onMap = Object.fromEntries(
    (await E(`document.querySelector('.mem-c3')._mem3.marks()`)).map((m) => [m.owner, m.shape + ' t-' + m.tone]),
  );
  const marksIn = (q) =>
    E(
      `[...document.querySelectorAll(${sel(q)})].map((s) => [s.dataset.author, s.dataset.shape + ' ' + [...s.classList].find((c) => c.startsWith('t-'))])`,
    );
  const inFilter = await marksIn('.mem-f-sec[data-facet="owner"] .mem-mark');
  h.check(
    "the Owner filter shows each author's shape and colour, as on the map",
    inFilter.length === Object.keys(onMap).length &&
      inFilter.every(([a, m]) => onMap[a] === m) &&
      new Set(Object.values(onMap)).size === inFilter.length,
    JSON.stringify([onMap, inFilter]),
  );
  const inRecent = await marksIn('.mem-recent-chip .mem-mark');
  h.check(
    "the newest notes carry their author's mark",
    inRecent.length === 10 && inRecent.every(([a, m]) => onMap[a] === m),
    JSON.stringify(inRecent.slice(0, 3)),
  );
  h.check('a kind has no shape in the filter', (await count('.mem-f-sec[data-facet="kind"] svg')) === 0);
  Object.assign(ctx, { onMap, marksIn });
}

async function theEmptyReaderAndTheHeads(ctx) {
  const { h, E, same } = ctx;
  const emptyPane = await E(
    `({ reader: [...document.querySelector('.mem-reader-empty').children].map((e) => e.className), said: document.querySelector('.mem-f-summary').textContent })`,
  );
  h.check(
    'with no note open the reader holds only the newest notes, and the Filters panel counts nothing until a filter narrows',
    same(emptyPane, { reader: ['mem-recent'], said: '' }),
    JSON.stringify(emptyPane),
  );
  h.check(
    'the page header has no search field and no panel buttons',
    (await E(`!document.querySelector('.section-mem .section-head input, .section-mem .section-head [aria-controls^="mem-"]')`)) &&
      (await E(`!!document.querySelector('.mem-facets #mem-search') && !!document.querySelector('.mem-facets #mem-semantic')`)),
  );
  // the two panel heads are one pair
  const heads =
    await E(`(() => { const q = (s) => document.querySelector(s), r = (s) => q(s).getBoundingClientRect(), x = (s) => Math.round(r(s).left);
    const hide = '.mem-sidebar-btn[title="Hide the reader"]', head = q('.mem-f-head'), line = getComputedStyle(head, '::after');
    const button = (s, panel) => ({ w: Math.round(r(s).width), h: Math.round(r(s).height), y: Math.round(r(s).top), in: Math.round(Math.min(r(s).left - r(panel).left, r(panel).right - r(s).right)), text: q(s).textContent, named: q(s).getAttribute('aria-label') });
    return { filters: button('.mem-collapse', '.mem-left'), reader: button(hide, '.mem-side'),
      line: [line.content === 'none' ? null : Math.round(r('.mem-f-head').top + parseFloat(line.top)), parseFloat(getComputedStyle(q('.mem-sidebar')).borderBottomWidth) ? Math.round(r('.mem-sidebar').bottom - 1) : null],
      left: ['.mem-f-head h2', '.mem-search-field', '.mem-semantic input', '.mem-f-title > span', '.mem-f-row input'].map((s) => x(s) - x('.mem-left')),
      right: ['.mem-sidebar-k', '.mem-reader h3', '.mem-recent-chip'].map((s) => x(s) - x('.mem-side')) }; })()`);
  const { filters: a, reader: b } = heads;
  h.check(
    'the two panel heads hide with one small arrow button, mirrored, at one height',
    a.w === 24 && a.h === 24 && same([b.w, b.h, b.y, b.in], [a.w, a.h, a.y, a.in]) && !a.text && !b.text && b.named === 'Hide the reader',
    JSON.stringify([a, b]),
  );
  h.check(
    'both heads have their line at one height',
    heads.line[0] !== null && heads.line[0] === heads.line[1],
    JSON.stringify(heads.line),
  );
  h.check(
    'in each panel the head and all under it start on one left line, By meaning with the other boxes',
    new Set([...heads.left, ...heads.right]).size === 1,
    JSON.stringify([heads.left, heads.right]),
  );
  await E(`document.querySelector('.mem-collapse').click()`);
  for (const type of ['keyDown', 'keyUp'])
    await h.page('Input.dispatchKeyEvent', { type, key: 'f', code: 'KeyF', windowsVirtualKeyCode: 70, modifiers: 4 });
  h.check(
    'Command-F opens the closed Filters panel and puts the cursor in the search field',
    await h.until(
      `document.activeElement && document.activeElement.id === 'mem-search' && !document.querySelector('.mem-main').classList.contains('is-left-closed')`,
      3000,
    ),
    await E(`document.activeElement && document.activeElement.outerHTML.slice(0, 80)`),
  );
}

async function aFacetFiltersTheMap(ctx) {
  const { h, E, graph, notes, text, shown, same, clickSel } = ctx;
  const decisions = notes
    .filter((n) => n.kind === 'decision')
    .map((n) => n.id)
    .sort();
  await clickSel('input[data-facet="kind"][data-value="decision"]');
  await sleep(150);
  h.check(
    'the Decision facet leaves exactly the decision notes on the map',
    same(await shown(), decisions),
    `${(await shown()).length} of ${decisions.length}`,
  );
  h.check(
    'the facet count, the summary and the filter chip agree',
    (await text('label[for="mem-f-kind-decision"] .mem-f-count')) === String(decisions.length) &&
      (await text('.mem-f-summary')).startsWith(decisions.length + ' of ' + notes.length) &&
      (await text('.mem-fchip')).startsWith('Decision'),
  );
  const nsCounts = await E(
    `[...document.querySelectorAll('input[data-facet="namespace"]')].map((c) => [c.dataset.value, c.closest('label').querySelector('.mem-f-count').textContent])`,
  );
  const expectNs = graph.namespaces.map((x) => [
    x.name,
    String(notes.filter((n) => n.namespace === x.name && n.kind === 'decision').length),
  ]);
  h.check(
    'the other facets count what the choice would show (decisions per namespace)',
    same(nsCounts.sort(), expectNs.sort()),
    JSON.stringify(nsCounts.slice(0, 3)),
  );
  await clickSel('input[data-facet="namespace"][data-value="common/policy"]');
  await sleep(150);
  h.check(
    'two facets together narrow the map further (decisions of common/policy)',
    same(
      await shown(),
      notes
        .filter((n) => n.kind === 'decision' && n.namespace === 'common/policy')
        .map((n) => n.id)
        .sort(),
    ),
  );
  Object.assign(ctx, { expectNs });
}

async function filtersThatLeaveNothing(ctx) {
  const { h, E, notes, count, shown, clickSel, expectNs } = ctx;
  const noDecisionNs = expectNs.find(([, c]) => c === '0');
  h.check('a namespace without a decision exists to empty the filters', !!noDecisionNs, JSON.stringify(expectNs.slice(0, 3)));
  if (noDecisionNs) {
    // Facets of one group add up, so untick common/policy before ticking the namespace without decisions.
    await clickSel('input[data-facet="namespace"][data-value="common/policy"]');
    await clickSel(`input[data-facet="namespace"][data-value="${noDecisionNs[0]}"]`);
    h.check(
      'filters that match no note empty the strip of the newest notes',
      await h.until(
        `document.querySelectorAll('.mem-recent-chip').length === 0 && !!document.querySelector('.mem-recent-list .sad-note')`,
        5000,
      ),
      await E(`document.querySelector('.mem-recent-list').outerHTML.slice(0, 200)`),
    );
    const recentSad = await h.sadSlimes('.mem-recent-list');
    h.check(
      'the strip of the newest notes with no match draws the sad slime, at rest, under the pointer and after a click',
      recentSad.ok,
      recentSad.detail,
    );
  }
  await clickSel('.mem-f-head .mem-link-btn');
  await sleep(150);
  h.check('Clear all brings every note back', (await shown()).length === notes.length && (await count('.mem-fchip')) === 0);
}

async function theDateAndTaskFilters(ctx) {
  const { h, E, notes, shown, same, clickSel } = ctx;
  await clickSel('.mem-f-sec[data-facet="date"] .mem-chipbtn');
  await sleep(150);
  // the demo's newest note is of today, so the last seven days hold some of the notes and leave some out
  const weekFrom = await E(
    `import('/v3/memory/common.js').then((c) => new Date((c.todayNumber() - 6) * 86400000).toISOString().slice(0, 10))`,
  );
  h.check(
    'the date preset "7 days" keeps only the notes of the last seven days up to today',
    (await E(`document.getElementById('mem-f-from').value`)) === weekFrom &&
      same(
        await shown(),
        notes
          .filter((n) => n.date >= weekFrom)
          .map((n) => n.id)
          .sort(),
      ) &&
      (await shown()).length > 0 &&
      (await shown()).length < notes.length,
    JSON.stringify([weekFrom, (await shown()).length]),
  );
  await clickSel('.mem-f-head .mem-link-btn');
  await clickSel('input[data-facet="task"][data-value="T-12"]');
  await sleep(150);
  h.check(
    'the linked-task facet shows the notes of that task',
    same(
      await shown(),
      notes
        .filter((n) => n.task === 'T-12')
        .map((n) => n.id)
        .sort(),
    ) && (await shown()).length >= 3,
    JSON.stringify([(await shown()).length, notes.filter((n) => n.task === 'T-12').length]),
  );
  await clickSel('.mem-f-head .mem-link-btn');
}

async function theSearchField(ctx) {
  const { h, E, themeName, api, notes, count, text, same, clickSel } = ctx;
  await clickSel('#mem-search');
  await h.page('Input.insertText', { text: 'retry' });
  const isKnownNote = (r) => notes.some((n) => n.id === r.id);
  const want = (await api('search?q=retry')).results
    .filter(isKnownNote)
    .map((r) => r.id)
    .sort();
  h.check(
    "a search highlights its matches: the marked nodes are the API's results",
    (await h.until(`(document.querySelector('.mem-c3')._mem3.probe().matches || []).length === ${want.length}`, 8000)) &&
      same(await E(`(document.querySelector('.mem-c3')._mem3.probe().matches || []).slice().sort()`), want) &&
      want.length >= 2,
    String(want.length),
  );
  h.check(
    'the others are dimmed and the status says how many and how',
    (await E(`document.querySelector('.mem-c3')._mem3.markAlpha(${JSON.stringify(notes.find((n) => !want.includes(n.id)).id)}) < 0.5`)) &&
      /matches · Full-text/.test(await text('.mem-search-status')),
    await text('.mem-search-status'),
  );
  h.check(
    'the results list shows excerpts of the matches',
    (await count('.mem-result')) === Math.min(8, want.length) && (await text('.mem-result-ex')).length > 10,
  );
  await h.shot(`memory-search-${themeName}-1512x982`);
  await E(`document.querySelector('.mem-collapse').click()`);
  h.check(
    'with the Filters panel closed an active search shows on its strip, as a filter does',
    (await E(
      `(() => { const n = document.querySelector('.mem-strip-n'); return !n.hidden && n.getBoundingClientRect().width > 0 && n.textContent; })()`,
    )) === '1',
  );
  await E(`document.querySelector('.mem-left .mem-strip').click()`);
  await E(`document.getElementById('mem-search').focus()`);
  await sleep(200);
  Object.assign(ctx, { isKnownNote, want });
}

// the open list hides nothing of the Filters panel: "By meaning", the field and every section stay on top where they stand
async function theOpenResults(ctx) {
  const { h, E, onMap, marksIn, want } = ctx;
  const covered =
    await E(`(() => { const list = document.querySelector('.mem-results').getBoundingClientRect(), panel = document.querySelector('.mem-facets').getBoundingClientRect();
    const under = ['.mem-semantic', '.mem-search-input', '.mem-search-status', '.mem-f-head h2'].filter((sel) => { const n = document.querySelector(sel), r = n.getBoundingClientRect(), top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !top || !n.contains(top); });
    return { under, apart: list.width > 0 && (list.left >= panel.right || list.top >= panel.bottom || list.bottom <= panel.top), inside: list.right <= innerWidth && list.bottom <= innerHeight }; })()`);
  h.check(
    'the open results list hides nothing in the Filters panel and stays in the window',
    covered.under.length === 0 && covered.apart && covered.inside,
    JSON.stringify(covered),
  );
  const inResults = await marksIn('.mem-result .mem-mark');
  const titles = await E(
    `[...document.querySelectorAll('.mem-result')].map((r) => { const t = r.querySelector('.mem-result-title'), m = r.querySelector('.mem-result-meta'); return { whole: t.scrollWidth <= t.clientWidth + 1, under: m.getBoundingClientRect().top >= t.getBoundingClientRect().bottom - 1 }; })`,
  );
  h.check(
    'a search result says its title whole, on a line of its own, with the namespace and date under it',
    titles.length > 0 && titles.every((t) => t.whole && t.under),
    JSON.stringify(titles),
  );
  h.check(
    "each search result carries its author's mark, as on the map",
    inResults.length === Math.min(8, want.length) && inResults.every(([a, m]) => onMap[a] === m),
    JSON.stringify(inResults.slice(0, 3)),
  );
}

async function aResultChosen(ctx) {
  const { h, selectedId, clickSel, want } = ctx;
  await clickSel('.mem-result');
  h.check(
    'choosing a result opens that note',
    (await h.until(`!!document.querySelector('.mem-r-title') && !!document.querySelector('.mem-c3')._mem3.probe().selected`, 8000)) &&
      want.includes(await selectedId()),
  );
}

async function aSearchWithNoMatch(ctx) {
  const { h, E, text, clickSel } = ctx;
  await clickSel('#mem-search');
  await h.page('Input.insertText', { text: 'zzzzqqxx' });
  h.check(
    'a search with no matching note says so in the results list',
    (await h.until(`!!document.querySelector('.mem-results .mem-results-msg') && !document.querySelector('.mem-results').hidden`, 8000)) &&
      (await text('.mem-results-msg')) === `No note matches \u201c${await E(`document.getElementById('mem-search').value`)}\u201d`,
    await text('.mem-results-msg'),
  );
  const resultsSad = await h.sadSlimes('.mem-results');
  h.check(
    'the search with no matching note draws the sad slime, at rest, under the pointer and after a click',
    resultsSad.ok,
    resultsSad.detail,
  );
  await E(`(() => { const i = document.getElementById('mem-search'); i.value = ''; i.dispatchEvent(new Event('input')); })()`);
  h.check(
    "clearing the search takes the highlight and the strip's count off",
    await h.until(`!document.querySelector('.mem-c3')._mem3.probe().matches && document.querySelector('.mem-strip-n').hidden`, 5000),
  );
}

async function theSearchByMeaning(ctx) {
  const { h, E, api, text, clickSel, isKnownNote } = ctx;
  await clickSel('#mem-semantic');
  await clickSel('#mem-search');
  await h.page('Input.insertText', { text: 'money' });
  const sem = (await api('search?q=money&semantic=1')).results.filter(isKnownNote);
  const plain = (await api('search?q=money')).results.filter(isKnownNote);
  h.check(
    '"By meaning" finds notes the words alone do not',
    (await h.until(`(document.querySelector('.mem-c3')._mem3.probe().matches || []).length === ${sem.length}`, 8000)) &&
      sem.length > plain.length &&
      /By meaning/.test(await text('.mem-search-status')),
    `${sem.length} vs ${plain.length}`,
  );
  await E(
    `(() => { const i = document.getElementById('mem-search'); i.value = ''; i.dispatchEvent(new Event('input')); document.getElementById('mem-semantic').click(); })()`,
  );
  await sleep(200);
}

async function aClickedNote(ctx) {
  const { h, E, themeName, api, notes, byTitle, selectedId, same, click, readerHas } = ctx;
  const pm = byTitle('Postmortem: the three-hour retry loop');
  await click(pm.id);
  h.check(
    'clicking a node selects it and opens the note in the reader',
    (await h.until(
      `document.querySelector('.mem-r-title') && document.querySelector('.mem-r-title').textContent.startsWith('Postmortem')`,
      8000,
    )) && (await selectedId()) === pm.id,
  );
  // the map alone is asked, so the page's own selection and history stay as they are
  const longest = notes.slice().sort((a, b) => b.title.length - a.title.length)[0];
  const titleOf = () =>
    E(`(() => { const m = document.querySelector('.mem-c3')._mem3; m.select(${JSON.stringify(longest.id)}); m.redraw(); const ls = m.labels(), t = ls.find((l) => l.role === 'title'), c = document.querySelector('.mem-c3-canvas').getBoundingClientRect();
    return t && { text: t.text, inside: t.box.x >= 0 && t.box.y >= 0 && t.box.x + t.box.w <= c.width && t.box.y + t.box.h <= c.height, over: ls.filter((l) => l !== t && t.box.x < l.box.x + l.box.w && l.box.x < t.box.x + t.box.w && t.box.y < l.box.y + l.box.h && l.box.y < t.box.y + t.box.h).map((l) => l.text) }; })()`);
  const chosen = await titleOf();
  h.check(
    "the chosen note's title on the map is whole, inside the map and on no other name",
    longest.title.length > 38 && !!chosen && chosen.text === longest.title && chosen.inside && chosen.over.length === 0,
    JSON.stringify([longest.title, chosen]),
  );
  await h.shot(`memory-long-title-${themeName}`);
  await E(`(() => { const m = document.querySelector('.mem-c3')._mem3; m.select(${JSON.stringify(pm.id)}); m.redraw(); })()`);
  const full = await api('note/' + pm.id);
  h.check(
    'the reader shows text from beyond the 200-character excerpt',
    full.body.length > 300 && (await readerHas('Lesson for the next postmortem')) && !pm.excerpt.includes('Lesson for the next postmortem'),
  );
  h.check(
    'the front matter is shown as chips (confidence, owner, date, source, status)',
    (() => 0)() === 0 &&
      same(
        (await E(`[...document.querySelectorAll('.mem-chip-k')].map((c) => c.textContent)`)).filter((k) =>
          ['Confidence', 'Owner', 'Date', 'Source', 'Status'].includes(k),
        ),
        ['Confidence', 'Owner', 'Date', 'Source', 'Status'],
      ) &&
      (await readerHas('Measured')),
  );
  Object.assign(ctx, { pm });
}

async function theHeadOfTheNote(ctx) {
  const { h, E, pm } = ctx;
  const factsOf = () =>
    E(
      `({ kind: document.querySelector('.mem-r-kind > span').textContent, scope: document.querySelector('.mem-r-ns').textContent, chips: Object.fromEntries([...document.querySelectorAll('.mem-reader .mem-chips .mem-chip')].map((c) => [c.querySelector('.mem-chip-k').textContent, c.querySelector('.mem-chip-v').textContent])) })`,
    );
  const facts = await factsOf();
  h.check(
    'the kind and the scope are said once, at the head, and no chip says them again',
    facts.kind.toLowerCase() === pm.kind &&
      facts.kind !== pm.kind &&
      facts.scope === pm.namespace &&
      !('Kind' in facts.chips) &&
      !('Scope' in facts.chips),
    JSON.stringify(facts),
  );
  h.check('the status is said in plain words', facts.chips.Status === 'Active', JSON.stringify(facts.chips));
  h.check(
    'the reader shows no stray "null" for a note without a quote, chain or tasks',
    !(await E(
      `[...document.querySelectorAll('.mem-reader > *')].some((n) => n.textContent.trim() === 'null') || document.querySelector('.mem-reader').childNodes.length && [...document.querySelector('.mem-reader').childNodes].some((n) => n.nodeType === 3)`,
    )),
  );
  Object.assign(ctx, { factsOf });
}

async function theLinksInTheNote(ctx) {
  const { h, E, byTitle, count } = ctx;
  h.check(
    'a note id in the body became a link to that note (with its title), not raw text',
    (await E(`!!document.querySelector('.mem-md a.mem-ref')`)) &&
      !(await E(`document.querySelector('.mem-md').textContent.includes(${JSON.stringify(byTitle('A failed job is retried once').id)})`)),
  );
  const hadPipeline = await E(`!!document.querySelector('#rail-list a[href="#/pipeline"]')`);
  if (hadPipeline)
    h.check(
      "task ids link to the Pipeline's task document (#/pipeline/task/<id>) because the Pipeline is in the rail",
      (await count('a.mem-task[href^="#/pipeline/task/T-"]')) >= 1 && (await count('.mem-task.is-plain')) === 0,
    );
  else {
    h.check(
      'task ids show as plain ids when the Pipeline has no route yet',
      (await count('.mem-task.is-plain')) >= 1 && (await count('a.mem-task')) === 0,
    );
    await E(
      `document.querySelector('#rail-list').append(Object.assign(document.createElement('li'), { id: 'mem-test-rail', innerHTML: '<a class="rail-link" href="#/pipeline"></a>' }))`,
    );
  }
}

async function theTaskAndTheOwnersWords(ctx) {
  const { h, E, api, byTitle, text, click } = ctx;
  await click(byTitle('T-27: cap attempts').id);
  h.check(
    'with a Pipeline route a task id links to #/pipeline/task/<id>',
    await h.until(`!!document.querySelector('a.mem-task[href="#/pipeline/task/T-27"]')`, 8000),
  );
  await E(`(() => { const x = document.getElementById('mem-test-rail'); if (x) x.remove(); })()`);
  const dec = byTitle('Every task states what done means');
  await click(dec.id);
  await h.until(`document.querySelector('.mem-quote')`, 8000);
  const dfull = await api('note/' + dec.id);
  h.check(
    "a decision shows the owner's words as a quote",
    (await text('.mem-quote blockquote')) === dfull.quote && (await text('.mem-quote figcaption')).includes('owner'),
  );
}

async function theChainOfANote(ctx) {
  const { h, E, byTitle, count, text, nodeXY, click, readerHas, onMap, marksIn, factsOf } = ctx;
  const chainNote = byTitle('Weekly budget alerts at 80');
  await click(chainNote.id);
  await h.until(`document.querySelector('.mem-chain')`, 8000);
  const ownerChip = await marksIn('.mem-chip .mem-mark');
  h.check(
    "the reader's Owner carries the author's mark, as on the map",
    ownerChip.length === 1 && ownerChip[0][0] === chainNote.owner && onMap[chainNote.owner] === ownerChip[0][1],
    JSON.stringify(ownerChip),
  );
  await h.move(.../** @type {number[]} */ (await nodeXY(chainNote.id)), 3);
  await sleep(150);
  const inTip = await marksIn('.mem-tip:not([hidden]) .mem-mark');
  h.check(
    "the hover tip carries the author's mark, as on the map",
    inTip.length === 1 && onMap[inTip[0][0]] === inTip[0][1],
    JSON.stringify(inTip),
  );
  h.check(
    'a superseded note shows its supersede chain, oldest first, three long',
    (await count('.mem-chain li')) === 3 &&
      (await text('.mem-chain li:nth-child(2) .mem-chain-status')) === 'this note' &&
      (await readerHas('Superseded by')) &&
      (await text('.mem-chain li:first-child .mem-chain-title')).startsWith('Weekly budget alert at 100'),
  );
  const old = await factsOf();
  h.check(
    'a superseded note says so in its banner only: no status or replacement chip',
    !('Status' in old.chips) && !('Replaced by' in old.chips),
    JSON.stringify(old.chips),
  );
  const twice = await E(
    `(() => { const chain = [...document.querySelectorAll('.mem-chain .mem-chain-title')].map((n) => n.textContent); return [...document.querySelectorAll('.mem-link-title')].map((n) => n.textContent).filter((t) => chain.includes(t)); })()`,
  );
  h.check('a note of the chain is not listed again under the related notes', twice.length === 0, JSON.stringify(twice));
  const states = await E(`[...document.querySelectorAll('.mem-chain-status')].map((n) => n.textContent)`);
  h.check(
    'the chain says each status in plain words',
    states.every((w) => /^[A-Z]/.test(w) || w === 'this note'),
    JSON.stringify(states),
  );
  const dates = await E(
    `[[...document.querySelectorAll('.mem-chip')].find((c) => c.querySelector('.mem-chip-k').textContent === 'Date').querySelector('.mem-chip-v').textContent, document.querySelector('.mem-chain .is-current .mem-chain-date').textContent]`,
  );
  const own = await E(`import('/v3/memory/common.js').then((m) => m.dateWords(${JSON.stringify(chainNote.date)}))`);
  h.check(
    'the open note says its own date, the same as its line in the chain',
    dates.every((d) => d === own),
    JSON.stringify([own, dates]),
  );
}

// no sentence of explanation: outside the note's own words no text and no tooltip ends as one
async function linksRefreshAndRaw(ctx) {
  const { h, E, byTitle, count, text, clickSel, onMap, marksIn } = ctx;
  const sentences = `[...document.querySelectorAll('.section-mem *')].filter((n) => !n.closest('.mem-md, .mem-quote, .mem-recent-t, .mem-link, .mem-chain, .mem-r-title, .mem-tip, .mem-table tbody, .mem-results-list')).flatMap((n) => [n.title, n.childElementCount ? '' : n.textContent]).filter((x) => /[a-z)]\\.(\\s|$)|arrow keys|press |drag /i.test(x || ''))`;
  h.check('with a note open the page explains nothing', (await E(sentences)).length === 0, JSON.stringify(await E(sentences)));
  await clickSel('.mem-chain li:last-child a');
  h.check(
    'clicking the newer note in the chain opens it',
    (await h.until(`document.querySelector('.mem-r-title').textContent.startsWith('Weekly budget alerts at 50')`, 8000)) &&
      (await E(`location.hash`)).includes('#/memory/' + byTitle('Weekly budget alerts at 50').id),
  );
  const inLinks = await marksIn('.mem-link .mem-mark');
  h.check(
    "linked notes are listed by kind of link, each with its author's mark",
    (await count('.mem-link')) >= 2 &&
      (await count('.mem-link-type')) >= 1 &&
      inLinks.length === (await count('.mem-link')) &&
      inLinks.every(([a, m]) => onMap[a] === m),
    JSON.stringify(inLinks.slice(0, 3)),
  );
  await E(`document.querySelector('.mem-reader').scrollTop = 200`);
  const keepTop = await E(`document.querySelector('.mem-reader').scrollTop`);
  await clickSel('#tb-refresh');
  await sleep(900);
  h.check(
    'a refresh that finds nothing new leaves the reader where it was scrolled',
    keepTop > 0 && (await E(`document.querySelector('.mem-reader').scrollTop`)) === keepTop,
    String(keepTop),
  );
  await clickSel('.mem-r-bodyhead .mem-link-btn');
  h.check(
    'Raw shows the front matter and the Markdown source',
    (await text('.mem-raw')).startsWith('---\nid: ') && (await text('.mem-raw')).includes('superseded_by: null'),
  );
  await clickSel('.mem-r-bodyhead .mem-link-btn');
  Object.assign(ctx, { sentences });
}

async function theCameraUnderClicks(ctx) {
  const { h, E, themeName, graph, byTitle, selectedId, same, click, pm } = ctx;
  const camOf = () =>
    E(
      `(() => { const c = document.querySelector('.mem-c3')._mem3.probe().cam; return [c.yaw, c.pitch, c.dist, c.tx, c.ty, c.tz].map((v) => Math.round(v * 1000) / 1000); })()`,
    );
  const sid = await selectedId();
  const linkedExpected = new Set();
  for (const e of graph.edges) {
    if (e.from === sid) linkedExpected.add(e.to);
    if (e.to === sid) linkedExpected.add(e.from);
  }
  const lk = await E(`document.querySelector('.mem-c3')._mem3.probe().linked`);
  h.check(
    'the notes not related to the selected one are dimmed, the related ones stay lit',
    lk.length > 0 &&
      lk.includes(byTitle('Weekly budget alerts at 80').id) &&
      lk.every((id) => id !== sid) &&
      (await E(
        `(() => { const m = document.querySelector('.mem-c3')._mem3; const p = m.probe(); return p.notes > p.linked.length + 1 && p.linked.every((id) => m.markAlpha(id) === 1) && m.markAlpha(p.selected) === 1; })()`,
      )),
    JSON.stringify([sid, lk, [...linkedExpected]]),
  );
  await h.click(...(await h.center('.mem-ctl[aria-label^="Fit"]')));
  await sleep(700);
  const camBefore = await camOf();
  await click(byTitle('Weekly budget alerts at 80').id);
  await sleep(700);
  h.check(
    'a click on a note leaves the camera where it was (no zoom, no pan, no turn)',
    same(await camOf(), camBefore) && (await selectedId()) === byTitle('Weekly budget alerts at 80').id,
    JSON.stringify([camBefore, await camOf()]),
  );
  await click(pm.id);
  await h.until(`document.querySelector('.mem-c3')._mem3.probe().selected === ${JSON.stringify(pm.id)}`, 8000);
  await sleep(300);
  await h.shot(`memory-focus-${themeName}-1512x982`);
  await checkFullscreen(h, E, sleep, {
    name: 'Memory map',
    rootSel: '.mem-c3',
    btnSel: '.mem-c3 .mem-ctl[data-fullscreen]',
    read: `JSON.stringify(document.querySelector('.mem-c3')._mem3.probe().cam)`,
    sharp: `(() => { const r = document.querySelector('.mem-c3'), c = r.querySelector('canvas'), q = r.getBoundingClientRect(), d = Math.min(2, devicePixelRatio || 1); return Math.abs(c.width - Math.round(q.width * d)) <= 2 && Math.abs(c.height - Math.round(q.height * d)) <= 2; })()`,
  });
  Object.assign(ctx, { camOf });
}

async function theKeyboardWalk(ctx) {
  const { h, E, count, pm, sentences } = ctx;
  await E(`document.querySelector('.mem-c3').focus()`);
  await h.key('ArrowRight');
  const cursor = await E(`document.querySelector('.mem-c3')._mem3.probe().cursor`);
  h.check(
    'Arrow Right walks to a related note (a ring marks it; the tip names it)',
    !!cursor &&
      (await E(`document.querySelector('.mem-c3')._mem3.probe().linked`)).includes(cursor) &&
      !(await E(`document.querySelector('.mem-tip').hidden`)),
    String(cursor),
  );
  await h.key('Enter');
  h.check(
    'Enter opens that note',
    await h.until(`document.querySelector('.mem-c3')._mem3.probe().selected === ${JSON.stringify(cursor)}`, 8000),
  );
  await h.page('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 });
  await h.page('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 });
  h.check(
    'Backspace goes back to the note before',
    await h.until(`document.querySelector('.mem-c3')._mem3.probe().selected === ${JSON.stringify(pm.id)}`, 8000),
  );
  await h.key('Escape');
  h.check(
    'Escape clears the selection',
    (await h.until(`document.querySelector('.mem-c3')._mem3.probe().selected === null`, 5000)) &&
      (await count('.mem-reader-empty .mem-recent')) === 1,
  );

  h.check('with no note open the page explains nothing', (await E(sentences)).length === 0, JSON.stringify(await E(sentences)));
}

async function escapeClosesTheNote(ctx) {
  const { h, E, byTitle, mapReady, same, clickSel } = ctx;
  const esc = byTitle('Release checklist');
  const openEsc = async () => {
    await E(`location.hash = '#/memory/${esc.id}'`);
    return h.until(`(document.querySelector('.mem-r-title') || {}).textContent === 'Release checklist'`, 8000);
  };
  const isOpen = () =>
    E(`location.hash === '#/memory/${esc.id}' && (document.querySelector('.mem-r-title') || {}).textContent === 'Release checklist'`);
  const closed = () =>
    h.until(
      `location.hash === '#/memory' && !document.querySelector('.mem-r-title') && document.querySelector('.mem-c3')._mem3.probe().selected === null`,
      5000,
    );
  const bar = () =>
    E(
      `(() => { const head = document.querySelector('.section-head[data-page="memory"]'); return [head.querySelector('.section-title').textContent, head.querySelector('.page-back').hidden]; })()`,
    );
  // loaded anew: the walk above rewrote history entries, and the address before an entry is taken from the browser
  await E(`location.reload()`);
  await h.until(mapReady, 20000);
  await sleep(600);
  for (const [from, focus] of /** @type {[string, () => Promise<unknown>][]} */ ([
    ['the reader', async () => clickSel('.mem-r-title')],
    ['the map', async () => E(`document.querySelector('.mem-c3').focus()`)],
  ])) {
    await openEsc();
    await focus();
    const length = await E('history.length');
    await h.key('Escape');
    h.check(
      `Escape in ${from} closes the note and the bar says Memory`,
      (await closed()) && same(await bar(), ['Memory', true]) && (await E('history.length')) === length,
      JSON.stringify([await bar(), await E('location.hash')]),
    );
    await E('history.forward()');
    h.check(
      `Escape in ${from} stepped back: forward opens the note again`,
      await h.until(`location.hash === '#/memory/${esc.id}'`, 5000),
      await E('JSON.stringify([location.hash, history.state, history.length])'),
    );
    await E('history.back()');
    await closed();
  }
  Object.assign(ctx, { esc, openEsc, isOpen, closed });
}

// Back, by the menu and its key (argus:back) and by the reader's button.
async function backToTheNoteBefore(ctx) {
  const { h, E, byTitle, esc, openEsc, closed } = ctx;
  const second = byTitle('Weekly budget alerts at 80');
  const titled = (n) =>
    `location.hash === '#/memory/${n.id}' && (document.querySelector('.mem-r-title') || {}).textContent === ${JSON.stringify(n.title)}`;
  for (const [by, press] of /** @type {[string, () => Promise<unknown>][]} */ ([
    ['Back', () => E(`window.dispatchEvent(new CustomEvent('argus:back'))`)],
    ["the reader's button", () => E(`(document.querySelector('.mem-back:not([hidden])') || { click() {} }).click()`)],
  ])) {
    await openEsc();
    await E(`location.hash = '#/memory/${second.id}'`);
    await h.until(titled(second), 8000);
    await press();
    h.check(`${by} on a note goes to the note before`, await h.until(titled(esc), 5000), await E('location.hash'));
    await press();
    h.check(`... and ${by} with none before closes the note`, await closed(), await E('location.hash'));
  }
  // The browser's own back (or the mouse's) takes the note before off the reader's list.
  await openEsc();
  await E(`location.hash = '#/memory/${second.id}'`);
  await h.until(titled(second), 8000);
  await E('history.back()');
  await h.until(titled(esc), 5000);
  await sleep(200);
  const offered = await E(`(document.querySelector('.mem-back:not([hidden])') || {}).title`);
  await E(`window.dispatchEvent(new CustomEvent('argus:back'))`);
  h.check(
    "after the browser's back from a second note, Back closes the first: the second is not offered again",
    offered === 'Close the note' && (await closed()),
    JSON.stringify([offered, await E('location.hash')]),
  );
  h.check('with no note open the reader offers no way back', await E(`!document.querySelector('.mem-back:not([hidden])')`));
  Object.assign(ctx, { second, titled });
}

// A tick set on the second note ends its address, not that of the entry behind.
async function aTickAndAFullView(ctx) {
  const { h, E, clickSel, fullAway, esc, openEsc, isOpen, closed, second, titled } = ctx;
  await openEsc();
  await E(`location.hash = '#/memory/${second.id}'`);
  await h.until(titled(second), 8000);
  await clickSel('input[data-facet="status"][data-value="active"]');
  await h.until(`location.hash === '#/memory/${second.id}/status=active'`, 5000);
  const entries = await E('history.length');
  await E(`window.dispatchEvent(new CustomEvent('argus:back'))`);
  const stepped = await h.until(`location.hash === '#/memory/${esc.id}/status=active'`, 5000);
  await sleep(200);
  await E('history.forward()');
  h.check(
    'with a tick changed on the second note, Back still steps back: forward returns to it, with no entry twice',
    stepped && (await h.until(`location.hash.startsWith('#/memory/${second.id}')`, 3000)) && (await E('history.length')) === entries,
    JSON.stringify(await E('[location.hash, history.state, history.length]')),
  );
  await clickSel('input[data-facet="status"][data-value="active"]');
  await h.key('Escape');
  await closed();
  await openEsc();
  await E(`document.querySelector('.mem-c3').requestFullscreen = () => Promise.reject(new Error('refused'))`);
  await clickSel('.mem-c3 .mem-ctl[data-fullscreen]');
  await h.until(`!!document.querySelector('.mem-c3.v3-fs')`, 5000);
  await E(`document.querySelector('.mem-c3').focus()`);
  await h.key('Escape');
  h.check(
    'Escape leaves the full view first and keeps the note',
    (await h.until(`!document.querySelector('.mem-c3.v3-fs')`, 5000)) && (await isOpen()),
  );
  await h.key('Escape');
  h.check('the next Escape closes the note', await closed());
  await openEsc();
  await clickSel('.mem-c3 .mem-ctl[data-fullscreen]');
  await h.until(`!!document.querySelector('.mem-c3.v3-fs-fallback')`, 5000);
  await E(`window.dispatchEvent(new CustomEvent('argus:back'))`);
  h.check(
    'Back leaves the stand-in full view first and keeps the note',
    (await h.until(`!document.querySelector('.mem-c3.v3-fs')`, 5000)) && (await isOpen()),
  );
  await E(`window.dispatchEvent(new CustomEvent('argus:back'))`);
  h.check('the next Back closes the note', await closed());
  await fullAway('#/memory/' + esc.id);
  await h.key('Escape');
  await closed();
  await openEsc();
  await clickSel('#mem-search');
  await h.page('Input.insertText', { text: 'retry' });
  await h.until(`!!document.querySelector('.mem-result')`, 8000);
  await h.key('Escape');
  h.check(
    'Escape in the search field empties the field first and keeps the note',
    (await E(`document.getElementById('mem-search').value`)) === '' && (await isOpen()),
  );
  await h.key('Escape');
  h.check('the next Escape, in the empty field, closes the note', await closed());
}

async function tooltipsAndAnotherPage(ctx) {
  const { h, E, openEsc, isOpen, closed } = ctx;
  await openEsc();
  const tipShown = `!!document.getElementById('tooltip') && !document.getElementById('tooltip').hidden`;
  await h.mouse('mouseMoved', ...(await h.center('.rail [data-tip]')));
  const tipped = await h.until(tipShown, 5000);
  await h.key('Escape');
  h.check('Escape with a tooltip shown only hides the tooltip', tipped && !(await E(tipShown)) && (await isOpen()), String(tipped));
  await h.key('Escape');
  h.check('the next Escape closes the note', await closed());
  // no tooltip is left under the pointer to use up the Escapes below
  await h.move(700, 500, 2);
  h.check('no tooltip is left shown', await h.until(`!(${tipShown})`, 3000));
  await openEsc();
  await E(`document.querySelector('.mem-c3').focus()`);
  await h.key('ArrowRight');
  const walked = await E(`document.querySelector('.mem-c3')._mem3.probe().cursor`);
  await h.key('Escape');
  await sleep(400);
  h.check(
    'Escape with the walking cursor drops the cursor and keeps the note',
    !!walked && (await E(`document.querySelector('.mem-c3')._mem3.probe().cursor`)) === null && (await isOpen()),
    String(walked),
  );
  await h.key('Escape');
  h.check('the next Escape on the map closes the note', await closed());
  await openEsc();
  await E(`document.querySelector('.mem-f-sec[data-facet="date"] input[type="date"]').focus()`);
  const inDate = await E(`document.activeElement.type`);
  await h.key('Escape');
  await sleep(400);
  h.check('Escape in a date filter keeps the note', inDate === 'date' && (await isOpen()), inDate);
  await E(`location.hash = '#/usage'`);
  await h.until(`document.body.dataset.section === 'usage'`, 8000);
  await E(`document.activeElement && document.activeElement.blur()`);
  await sleep(450);
  // a tooltip under the parked pointer would take the key and pass for the wrong reason
  const bare = !(await E(tipShown));
  await h.key('Escape');
  await sleep(400);
  h.check(
    'a note left open, then another page: Escape leaves the address alone',
    bare && (await E('location.hash')) === '#/usage',
    JSON.stringify([bare, await E('location.hash')]),
  );
}

async function theTableAndTheHiddenReader(ctx) {
  const { h, E, clickSel, esc, openEsc, closed } = ctx;
  await E(`location.hash = '#/memory'`);
  await closed();
  await clickSel('.mem-seg[aria-label="View"] .mem-seg-btn:nth-child(2)');
  await clickSel('.mem-table tbody tr');
  await h.until(`!!document.querySelector('.mem-r-title')`, 8000);
  const onRow = await E('document.activeElement.dataset.id');
  await h.key('Escape');
  h.check(
    'Escape in the table closes the note and the focus stays on its row',
    (await h.until(`location.hash === '#/memory' && !document.querySelector('.mem-r-title')`, 5000)) &&
      !!onRow &&
      (await E('document.activeElement.dataset.id')) === onRow,
    String(onRow),
  );
  // the right panel hidden: the reader lies over the page and one Escape closes it with its note
  await clickSel('.mem-sidebar-btn[title="Hide the reader"]');
  const gone = () =>
    h.until(
      `location.hash === '#/memory' && !document.querySelector('.mem-r-title') && !document.querySelector('.mem-main').matches('.is-peek') && !document.querySelector('.mem-sidepanel').offsetWidth`,
      5000,
    );
  const active = () =>
    E(`(() => { const a = document.activeElement; return a.matches('.mem-c3') ? 'map' : a.dataset.id || a.tagName; })()`);
  for (const [view, n, home] of [
    ['the table', 2, esc.id],
    ['the map', 1, 'map'],
  ]) {
    await clickSel(`.mem-seg[aria-label="View"] .mem-seg-btn:nth-child(${n})`);
    for (const [from, focus] of /** @type {[string, () => Promise<unknown>][]} */ ([
      ['its text', () => clickSel('.mem-r-title')],
      ['its Close button', () => E(`document.querySelector('.mem-sidebar-btn[title="Close the reader"]').focus()`)],
    ])) {
      await openEsc();
      const over = await E(`document.querySelector('.mem-main').matches('.is-right-closed.is-peek')`);
      await focus();
      await h.key('Escape');
      const shut = await gone(),
        at = await active();
      h.check(
        `over ${view}, one Escape in the reader (${from}) closes reader and note, the focus back on ${view}`,
        over && shut && at === home,
        JSON.stringify([over, shut, at]),
      );
    }
  }
  await h.key(']');
  await sleep(300);
}

async function theFocusOutline(ctx) {
  const { h, E, clickSel } = ctx;
  const ring = () =>
    E(`(() => { const a = document.activeElement; return [a.className && String(a.className), getComputedStyle(a).outlineStyle]; })()`);
  const rings = [];
  for (const q of ['.mem-c3-canvas', '.mem-ctl[aria-label^="Fit"]', '.mem-collapse', '.mem-strip']) {
    await clickSel(q);
    await sleep(100);
    rings.push(await ring());
  }
  h.check(
    'a click of the mouse draws no outline: the map, a map button, the panel buttons',
    rings.every((r) => r[1] === 'none'),
    JSON.stringify(rings),
  );
  await E(`document.querySelector('.mem-c3').focus()`);
  await h.key('+');
  const keyed = await ring();
  h.check('after a key the focused map is outlined', keyed[1] === 'solid', JSON.stringify(keyed));
}

async function turnZoomAndFit(ctx) {
  const { h, E, selectedId, same, clickSel, camOf } = ctx;
  await h.click(...(await h.center('.mem-ctl[aria-label^="Fit"]')));
  await sleep(700);
  const t0 = await camOf();
  const [mx, my] = await h.center('.mem-c3-canvas');
  await h.page('Input.dispatchMouseEvent', { type: 'mouseWheel', x: mx, y: my, deltaX: 0, deltaY: -240 });
  await sleep(300);
  const t1 = await camOf();
  h.check('the wheel zooms the map (the camera comes closer)', t1[2] < t0[2], JSON.stringify([t0, t1]));
  await h.mouse('mousePressed', mx, my + 40);
  await h.mouse('mouseMoved', mx + 80, my + 70, { buttons: 1 });
  await h.mouse('mouseReleased', mx + 80, my + 70);
  await sleep(200);
  const t1b = await camOf();
  h.check(
    'dragging turns the table about its centre and selects nothing',
    (t1b[0] !== t1[0] || t1b[1] !== t1[1]) && t1b[3] === t1[3] && t1b[4] === t1[4] && t1b[5] === t1[5] && (await selectedId()) === null,
    JSON.stringify([t1, t1b]),
  );
  await clickSel('.mem-ctl[aria-label^="Fit"]');
  await sleep(700);
  const t2 = await camOf();
  h.check(
    'Fit brings the whole map back',
    t2.every((v, i) => Math.abs(v - t0[i]) < 0.02 * Math.max(1, Math.abs(t0[i]))),
    JSON.stringify([t0, t2]),
  );
  await E(`document.querySelector('.mem-c3').focus()`);
  await h.key('+');
  await sleep(500);
  const t3 = await camOf();
  await h.key('f');
  await sleep(700);
  h.check('the + key zooms in and F fits again', t3[2] < t0[2] && same(await camOf(), t2), JSON.stringify([t0, t3]));
}

async function theFloorNames(ctx) {
  const { h, E, mapReady } = ctx;
  const floors = (ages) =>
    E(
      `(async () => { const M = document.querySelector('.mem-c3')._mem3, c = await import('/v3/memory/common.js'); const day = (a) => new Date((c.todayNumber() - a) * 86400000).toISOString().slice(0, 10); M.setData(${JSON.stringify(ages)}.map((a, i) => ({ id: 'floor-' + i, title: 'Invented ' + i, kind: 'lesson', namespace: 'common/policy', owner: 'Alder', date: day(a), confidence: 'measured', status: 'active' })), []); M.fit(false); await new Promise((r) => setTimeout(r, 300)); return { today: c.dateWords(day(0)), dates: M.labels().filter((l) => l.role === 'date').map((l) => l.text) }; })()`,
    );
  const days = await floors([0, 1, 3]);
  h.check(
    "floors of one day say their date, and only today's says today",
    days.dates.filter((t) => /today|week/i.test(t)).join() === days.today + ' · today',
    JSON.stringify(days),
  );
  const weeks = await floors([0, 20, 40]);
  h.check(
    'floors of a week say so: this week, and the week of a date',
    weeks.dates.includes('This week') &&
      weeks.dates.length > 2 &&
      weeks.dates.every((t) => t === 'This week' || /^Week of \d+ \w{3}( \d{4})?$/.test(t)),
    JSON.stringify(weeks),
  );
  await E(`location.reload()`);
  await h.until(mapReady, 20000);
  await sleep(600);
}

async function aLinkInASentence(ctx) {
  const { h, E, themeName } = ctx;
  const flow = async (name) => {
    const out = await E(`(async () => {
    const m = await import('/v3/memory/reader.js');
    const d = m.renderMarkdown('As was agreed, see 20260101-invented-note-0001. Then go on.', { node: () => ({ title: 'An invented title long enough to run over the end of one narrow line of text', namespace: 'common/policy', owner: 'Alder', status: 'active' }) });
    d.style.cssText = 'position:fixed;left:0;top:120px;width:300px;z-index:99;background:Canvas';
    document.querySelector('.mem').append(d);
    const p = d.querySelector('p'), a = p.querySelector('a'), mark = a.querySelector('.mem-mark').getBoundingClientRect();
    const letter = (node, i) => { const r = document.createRange(); r.setStart(node, i); r.setEnd(node, i + 1); return r.getBoundingClientRect(); };
    const on = (x, y) => Math.abs((x.top + x.bottom) / 2 - (y.top + y.bottom) / 2) < 8;
    const walk = document.createTreeWalker(a, NodeFilter.SHOW_TEXT), first = walk.nextNode(), lines = [...a.getClientRects()];
    const out = { lines: lines.length, begins: on(letter(p.firstChild, p.firstChild.length - 2), lines[0]), mark: on(mark, letter(first, 0)), stop: on(letter(a.nextSibling, 0), lines[lines.length - 1]) };
    window.__flow = d;
    return out;
  })()`);
    await h.shot(name);
    await E(`window.__flow.remove()`);
    return out;
  };
  for (const [w, hh] of [
    [1512, 982],
    [412, 915],
  ]) {
    await h.viewport(w, hh);
    await sleep(400);
    const f = await flow(`memory-link-${themeName}-${w}`);
    h.check(
      `${w} wide: a link to a note runs on in its sentence: it begins beside the word before it, its mark beside its first word, and the full stop after its last`,
      f.lines > 1 && f.begins && f.mark && f.stop,
      JSON.stringify(f),
    );
  }
  await h.viewport(1512, 982);
  await sleep(400);
}

// When a note was saved: the time alone on its own date, else with the day.
async function theSavedTime(ctx) {
  const { h, E, same } = ctx;
  const savedSaid = await E(`(async () => {
    const R = (await import('/v3/memory/reader.js')).createReader({});
    return ['2026-03-05T14:07:00', '2026-03-07T09:05:00'].map((saved_at, i) => {
      R.showNote({ id: 'saved-' + i, title: 'Invented', kind: 'lesson', namespace: 'common/policy', owner: 'Alder', date: '2026-03-05', saved_at, confidence: 'measured', status: 'active', body: '' }, { node: () => null });
      return [...R.root.querySelectorAll('.mem-chip')].find((c) => c.querySelector('.mem-chip-k').textContent === 'Saved').querySelector('.mem-chip-v').textContent;
    });
  })()`);
  h.check(
    '"Saved" says the time alone on the note\'s own date, and the day with it on another',
    same(savedSaid, ['14:07', '7 Mar 2026 09:05']),
    JSON.stringify(savedSaid),
  );
}

// Brings one mark to that edge of the map by zoom and turns, chooses it and says where its title's plate lies.
const plateAt = (invented, edge) => `(async () => {
    const M = document.querySelector('.mem-c3')._mem3, notes = ${JSON.stringify(invented)};
    M.setData(notes, []);
    const c = document.querySelector('.mem-c3-canvas').getBoundingClientRect(), W = c.width, H = c.height, map = document.querySelector('.mem-c3');
    const edge = ${JSON.stringify(edge)}, of = { left: (k) => k.x, right: (k) => W - k.x, top: (k) => k.y, bottom: (k) => H - k.y }[edge];
    // how near the mark must come: at the top and bottom nearer than half the plate's height, so that the plate has to give way
    const most = { left: 40, right: 40, top: 16, bottom: 16 }[edge];
    const tilt = (key) => map.dispatchEvent(new KeyboardEvent('keydown', { key, shiftKey: true, bubbles: true }));
    const toward = (k) => ({ left: 1 - 2 * k.x / W, right: 2 * k.x / W - 1, top: 1 - 2 * k.y / H, bottom: 2 * k.y / H - 1 });
    const score = (k) => { const t = toward(k), mine = t[edge]; delete t[edge]; return mine - Math.max(...Object.values(t)); };
    let id = null, there = false;
    const mark = () => M.marks().find((k) => k.id === id);
    // the marks the zoom brings to this edge before any other are tried first; the zoom ends at 3x, and where
    // that leaves them short of the edge, or they leave by another one, the table is turned as well
    for (const [turns, tilts] of [0, 1, -1, 2, -2, 3, -3].flatMap((a) => [0, 1, -1, 2, -2, 3, -3, 4, -4].map((b) => [a, b]))) {
      for (let nth = 0; nth < 6 && !there; nth++) {
        M.fit(false);
        for (let i = 0; i < Math.abs(turns); i++) tilt(turns > 0 ? 'ArrowRight' : 'ArrowLeft');
        for (let i = 0; i < Math.abs(tilts); i++) tilt(tilts > 0 ? 'ArrowUp' : 'ArrowDown');
        M.redraw();
        id = M.marks().filter((k) => !k.crowd).sort((a, b) => score(b) - score(a))[nth].id;
        for (let i = 0; i < 80 && !there; i++) {
          const k = mark(), g = k ? of(k) : -1;
          there = g >= 4 && g <= most;
          if (!there) { M.zoomBy(g > most ? 1.02 : 1 / 1.007); M.redraw(); }
        }
      }
      if (there) break;
    }
    M.select(id); M.redraw();
    const k = mark(), want = notes.find((n) => n.id === id).title, t = M.labels().find((l) => l.role === 'title' && l.text === want);
    const buttons = document.querySelector('.mem-controls').getBoundingClientRect();
    return { edge, there, gap: k ? Math.round(of(k)) : null, whole: !!t, inside: !!t && t.box.x >= 0 && t.box.y >= 0 && t.box.x + t.box.w <= W && t.box.y + t.box.h <= H,
      clear: !!t && !!k && !(t.box.x < k.x + k.r && k.x - k.r < t.box.x + t.box.w && t.box.y < k.y + k.r && k.y - k.r < t.box.y + t.box.h),
      seen: !!t && !(c.left + t.box.x < buttons.right && buttons.left < c.left + t.box.x + t.box.w && c.top + t.box.y < buttons.bottom && buttons.top < c.top + t.box.y + t.box.h) };
  })()`;

async function thePlateAtTheEdges(ctx) {
  const { h, E, themeName, notes, mapReady } = ctx;
  const invented = notes.map((n, i) => ({
    ...n,
    title: 'An invented title long enough to take several lines of its plate beside the mark, number ' + i,
  }));
  // and one at each end of the shelves, so that a mark can be brought to the top and the bottom edge
  const ends = [
    [notes.map((n) => n.date).sort()[0], 'measured', 'active'],
    [new Date().toISOString().slice(0, 10), 'unsourced', 'expired'],
  ].map(([date, confidence, status], i) => ({
    ...invented[0],
    id: 'invented-end-' + i,
    date,
    confidence,
    status,
    title: invented[0].title + ' and ' + i,
  }));
  invented.push(...ends);
  for (const [w, hh] of [
    [1512, 982],
    [412, 915],
  ]) {
    await h.viewport(w, hh);
    await E(`location.reload()`);
    await sleep(300);
    await h.until(mapReady, 20000);
    await sleep(600);
    const seen = [];
    for (const edge of ['left', 'right', 'top', 'bottom']) {
      seen.push(await E(plateAt(invented, edge)));
      await h.shot(`memory-plate-${edge}-${themeName}-${w}`);
    }
    h.check(
      `${w} wide: with its mark at each edge of the map the chosen title's plate is inside the map, whole, under no button and not over the mark`,
      seen.every((p) => p.there && p.whole && p.inside && p.clear && p.seen),
      JSON.stringify(seen),
    );
  }
  await h.viewport(1512, 982);
  await E(`location.reload()`);
  await sleep(300);
  await h.until(mapReady, 20000);
  await sleep(600);
}

async function aNarrowPage(ctx) {
  const { h, E, themeName } = ctx;
  const panels = () =>
    E(
      `(() => { const m = document.querySelector('.mem-main'), w = (q) => Math.round(document.querySelector(q).getBoundingClientRect().width); return { left: !m.classList.contains('is-left-closed'), right: !m.classList.contains('is-right-closed'), peek: m.classList.contains('is-peek'), map: w('.mem-stage'), kept: ['left', 'right'].map((k) => localStorage.getItem('agent-monitor.v3.memory.' + k)).join() }; })()`,
    );
  const at = async (w, hh) => {
    await h.viewport(w, hh);
    await sleep(500);
    return panels();
  };
  const wide = await at(1280, 800);
  const folded = await at(760, 700);
  await h.shot(`memory-narrow-${themeName}-760`);
  h.check(
    'a narrow page folds the filters and the empty reader unasked, the map takes their room, and nothing is kept of it',
    wide.left && wide.right && !folded.left && !folded.right && !folded.peek && folded.map >= 600 && folded.kept === wide.kept,
    JSON.stringify([wide, folded]),
  );
  Object.assign(ctx, { panels, at, folded });
}

async function aNoteOnANarrowPage(ctx) {
  const { h, E, themeName, notes, panels, at, folded } = ctx;
  await E(`location.hash = '#/memory/${notes[0].id}'`);
  await sleep(600);
  const over = await panels();
  await h.shot(`memory-narrow-note-${themeName}-760`);
  const back = await at(1280, 800);
  const again = await at(760, 700);
  h.check(
    'there a chosen note opens over the map, and is docked again with the room; narrowed with it docked, it stays in sight over the map',
    over.peek && over.map === folded.map && back.right && !back.peek && back.left && again.peek && !again.left,
    JSON.stringify([over, back, again]),
  );
}

async function thePanelsAnswerAPerson(ctx) {
  const { h, E, clickSel, panels, at } = ctx;
  await E(`location.hash = '#/memory'`);
  await sleep(400);
  await clickSel('.mem-strip[aria-label="Show filters"]');
  await sleep(300);
  const opened = await panels();
  await at(1280, 800);
  await E(`document.activeElement.blur()`);
  await h.key('[');
  await sleep(200);
  const shut = await panels();
  await at(760, 700);
  const stays = await at(1280, 800);
  h.check(
    'the panels answer a person on a narrow page, and one hidden where there was room is still hidden after a narrow spell',
    opened.left && !shut.left && !stays.left && stays.right,
    JSON.stringify([opened, shut, stays]),
  );
  await h.key('[');
}

// Under 900 px the reader lies over the map, which keeps a useful width.
async function theReaderOverTheMap(ctx) {
  const { h, E, themeName, clickSel, panels, at } = ctx;
  const beside = () =>
    E(`(() => { const b = (q) => document.querySelector(q).getBoundingClientRect(), f = b('.mem-left'), m = b('.mem-stage'), r = b('.mem-sidepanel');
    return { map: Math.round(m.width), over: document.querySelector('.mem-main').matches('.is-right-closed.is-peek'), clear: r.left >= f.right - 0.5, filters: !document.querySelector('.mem-main').matches('.is-left-closed') }; })()`);
  for (const w of [601, 760]) {
    await at(1280, 800);
    await at(w, 700);
    await clickSel('.mem-strip[aria-label="Show filters"]');
    await clickSel('.mem-strip[aria-label="Show reader"]');
    await sleep(300);
    const got = await beside();
    await h.shot(`memory-both-${themeName}-${w}`);
    h.check(
      `${w} wide, both panels opened: the reader lies over the map beside the filters, and the map keeps its width`,
      got.filters && got.over && got.clear && got.map >= 300,
      JSON.stringify(got),
    );
    await h.key(']');
    await sleep(200);
    h.check(`${w} wide: the key that opened the reader over the map shuts it`, !(await panels()).peek);
  }
}

async function theNewestInANarrowReader(ctx) {
  const { h, E, themeName, at } = ctx;
  await at(1100, 720);
  await E(`location.hash = '#/memory'`);
  await sleep(300);
  const recents = await E(`(() => { const all = [...document.querySelectorAll('.mem-recent-chip')].filter((e) => e.offsetWidth);
    return { n: all.length, cut: all.map((e) => e.querySelector('.mem-recent-t')).filter((t) => t.scrollWidth > t.clientWidth || t.scrollHeight > t.clientHeight + 1).map((t) => t.textContent), dates: all.every((e) => { const d = e.querySelector('.mem-recent-d').getBoundingClientRect(), r = e.getBoundingClientRect(); return d.width > 0 && d.right <= r.right && d.bottom <= r.bottom; }) }; })()`);
  await h.shot(`memory-newest-${themeName}-1100`);
  h.check(
    '1100 wide: every newest note says its whole title, and its date',
    recents.n === 10 && !recents.cut.length && recents.dates,
    JSON.stringify(recents),
  );
}

// A title has up to two lines at any width of the reader, the mark and the date
// stand level with the first of them, and a short title's row is one line high.
async function theNewestOnTwoLines(ctx) {
  const { h, E, themeName, at } = ctx;
  await at(1440, 900);
  await E(`location.hash = '#/memory'`);
  await sleep(300);
  const got = await E(`(async () => {
    const box = document.querySelector('.mem-recent'), titles = [...box.querySelectorAll('.mem-recent-t')].slice(0, 2), kept = titles.map((t) => t.textContent);
    titles[0].textContent = 'An invented title far too long for two lines of any reader. '.repeat(6);
    titles[1].textContent = 'Short one';
    const wrong = [];
    if (box.querySelectorAll('.mem-recent-chip').length < 10) wrong.push('rows missing');
    for (const width of ['232px', '302px', '', '640px']) {
      box.style.width = width;
      await new Promise((r) => requestAnimationFrame(r));
      [...box.querySelectorAll('.mem-recent-chip')].forEach((row, i) => {
        const r = row.getBoundingClientRect(), t = row.querySelector('.mem-recent-t'), tr = t.getBoundingClientRect(),
          d = row.querySelector('.mem-recent-d').getBoundingClientRect(), m = row.querySelector('.mem-mark').getBoundingClientRect();
        const line = parseFloat(getComputedStyle(t).lineHeight), first = tr.top + line / 2, lines = Math.round(tr.height / line);
        const off = (b) => Math.abs(b.top + b.height / 2 - first) > 1;
        const why = [lines > 2 && 'over two lines', i === 0 && lines !== 2 && 'the long one is not on two', i === 1 && (lines !== 1 || r.height > line + 14) && 'the short one is not on one',
          off(m) && 'mark', off(d) && 'date', (d.left < tr.right - 0.5 || d.right > r.right) && 'date not at the right', row.scrollWidth > row.clientWidth && 'row does not fit'].filter(Boolean);
        if (why.length) wrong.push([width, i, why]);
      });
    }
    box.style.width = '';
    titles.forEach((t, i) => (t.textContent = kept[i]));
    return wrong.slice(0, 8);
  })()`);
  await h.shot(`memory-newest-${themeName}-1440`);
  h.check(
    'a newest note has its title on up to two lines, the mark and the date level with the first, at every width of the reader',
    !got.length,
    JSON.stringify(got),
  );
}

async function theTitlesOnACoveredMap(ctx) {
  const { h, E, themeName, byTitle, at } = ctx;
  await at(1280, 800);
  await at(800, 900);
  await E(`location.hash = '#/memory/${byTitle('Weekly budget alerts at 80').id}'`);
  await sleep(900);
  const shownTitles =
    await E(`(() => { const m = document.querySelector('.mem-c3')._mem3; m.redraw(); const c = document.querySelector('.mem-c3-canvas').getBoundingClientRect(), p = document.querySelector('.mem-sidepanel').getBoundingClientRect();
    return { over: document.querySelector('.mem-main').matches('.is-peek'), edge: Math.round(p.left - c.left), titles: m.labels().filter((l) => l.role === 'title').map((l) => [Math.round(l.box.x), Math.round(l.box.x + l.box.w)]) }; })()`);
  await h.shot(`memory-note-over-${themeName}-800`);
  h.check(
    '800 wide, a note open: every title on the map ends before the reader that lies over it',
    shownTitles.over && shownTitles.titles.length > 0 && shownTitles.titles.every(([x, r]) => x >= 0 && r <= shownTitles.edge),
    JSON.stringify(shownTitles),
  );
  await E(`location.hash = '#/memory'`);
  await sleep(300);
}

async function theOpenNoteStaysInSight(ctx) {
  const { h, E, themeName, notes, clickSel, at } = ctx;
  const inSight = () =>
    E(
      `(() => { const n = document.querySelector('.mem-r-title'); if (!n) return false; const r = n.getBoundingClientRect(); return r.width > 0 && n.contains(document.elementFromPoint(r.left + 4, r.top + r.height / 2)); })()`,
    );
  const seenAt = async (sizes) => {
    const out = [];
    for (const [w, hh] of sizes) out.push([(await at(w, hh)).peek, await inSight()]);
    return out;
  };
  await at(1280, 800);
  await clickSel('.mem-sidebar-btn[title="Hide the reader"]');
  await E(`location.hash = '#/memory/${notes[1].id}'`);
  await sleep(600);
  const hidden = await seenAt([
    [1280, 800],
    [760, 700],
    [412, 839],
    [839, 412],
    [1280, 800],
  ]);
  await h.shot(`memory-kept-note-${themeName}-1280`);
  h.check(
    'a note open over the map with the reader hidden stays in sight when the page is narrowed, turned and widened',
    hidden.every(([, seen]) => seen),
    JSON.stringify(hidden),
  );
  await clickSel('.mem-sidebar-btn[title="Close the reader"]');
  await h.key(']');
  await E(`location.hash = '#/memory'`);
  await at(412, 839);
  await E(`location.hash = '#/memory/${notes[2].id}'`);
  await sleep(600);
  const sheet = await inSight();
  const turned = await seenAt([[839, 412]]);
  await h.shot(`memory-turned-note-${themeName}-839`);
  const up = await seenAt([[412, 839]]);
  h.check(
    'a note in the reader sheet of an upright phone stays in sight turned to landscape and back',
    sheet && turned[0][0] && turned[0][1] && up[0][1],
    JSON.stringify([sheet, turned, up]),
  );
  await E(`location.hash = '#/memory'`);
  await at(1512, 982);
}

async function theTableOfTheNotes(ctx) {
  const { h, E, notes, clickSel, onMap } = ctx;
  await clickSel('.mem-seg[aria-label="View"] .mem-seg-btn:nth-child(2)');
  h.check(
    'the Table toggle shows a row per note',
    (await h.until(`document.querySelectorAll('.mem-table tbody tr').length === ${notes.length}`, 5000)) &&
      (await E(`document.querySelector('.mem-c3').hidden`)),
  );
  const cols = [
    ['title', (n) => n.title.toLowerCase()],
    ['kind', (n) => n.kind],
    ['namespace', (n) => n.namespace],
    ['owner', (n) => n.owner],
    ['date', (n) => n.date],
    ['confidence', (n) => ['measured', 'estimated', 'stated', 'unsourced'].indexOf(n.confidence)],
    ['status', (n) => ['active', 'superseded', 'expired'].indexOf(n.status)],
  ];
  const inTable = await E(
    `[...document.querySelectorAll('.mem-table tbody .mem-mark')].map((s) => [s.dataset.author, s.dataset.shape + ' t-' + [...s.classList].find((c) => c.startsWith('t-')).slice(2)])`,
  );
  h.check(
    'the table marks each owner with the same shape and colour, and no kind with a shape',
    inTable.length === notes.length && inTable.every(([a, m]) => onMap[a] === m),
    JSON.stringify(inTable.slice(0, 3)),
  );
  for (const [key, get] of /** @type {[string, (n: Record<string, string>) => string | number][]} */ (cols)) {
    await clickSel(`.mem-table th[data-key="${key}"] button`);
    let asc = await E(`document.querySelector('.mem-table th[data-key="${key}"]').getAttribute('aria-sort')`);
    if (asc !== 'ascending') {
      await clickSel(`.mem-table th[data-key="${key}"] button`);
      asc = await E(`document.querySelector('.mem-table th[data-key="${key}"]').getAttribute('aria-sort')`);
    }
    const ids = await E(`[...document.querySelectorAll('.mem-table tbody tr')].map((r) => r.dataset.id)`);
    const vals = ids.map((id) => get(notes.find((n) => n.id === id)));
    const ok = asc === 'ascending' && vals.every((v, i) => i === 0 || vals[i - 1] <= v);
    await clickSel(`.mem-table th[data-key="${key}"] button`);
    const ids2 = await E(`[...document.querySelectorAll('.mem-table tbody tr')].map((r) => r.dataset.id)`);
    const vals2 = ids2.map((id) => get(notes.find((n) => n.id === id)));
    h.check(`the table sorts by ${key}, ascending then descending`, ok && vals2.every((v, i) => i === 0 || vals2[i - 1] >= v), asc);
  }
}

async function sortingAndOpeningRows(ctx) {
  const { h, E, themeName, notes, count, clickSel } = ctx;
  await clickSel('.mem-table th[data-key="title"] button');
  await h.shot(`memory-table-${themeName}-1512x982`);
  await clickSel('input[data-facet="kind"][data-value="lesson"]');
  await sleep(150);
  h.check('the table follows the facets', (await count('.mem-table tbody tr')) === notes.filter((n) => n.kind === 'lesson').length);
  await clickSel('#mem-search');
  await h.page('Input.insertText', { text: 'zzzzqqxx' });
  h.check(
    'under the open results list the table says nothing of its own',
    (await h.until(`!document.querySelector('.mem-results').hidden`, 8000)) &&
      (await E(`document.querySelector('.mem-table-empty').hidden`)),
  );
  await E(`document.activeElement.blur()`);
  h.check(
    'a table with no matching note says so once the list is closed',
    await h.until(`!!document.querySelector('.mem-table-empty') && !document.querySelector('.mem-table-empty').hidden`, 8000),
  );
  const tableSad = await h.sadSlimes('.mem-table-empty');
  h.check('the empty table draws the sad slime, at rest, under the pointer and after a click', tableSad.ok, tableSad.detail);
  await h.shot(`memory-table-empty-${themeName}-1512x982`);
  await E(`(() => { const i = document.getElementById('mem-search'); i.value = ''; i.dispatchEvent(new Event('input')); })()`);
  await h.until(`document.querySelectorAll('.mem-table tbody tr').length > 0`, 8000);
  await clickSel('.mem-table tbody tr');
  h.check(
    'a row opens the note in the reader',
    await h.until(`!!document.querySelector('.mem-r-title') && document.querySelector('.mem-table tr.is-selected')`, 8000),
  );
  await clickSel('.mem-f-head .mem-link-btn');
}

async function theUnsignedCells(ctx) {
  const { h, E, same } = ctx;
  const unsigned = await E(`(async () => {
    const T = (await import('/v3/memory/table.js')).createTable({ onSort() {}, onSelect() {} });
    T.root.style.position = 'fixed';
    document.querySelector('.mem-table-wrap').parentNode.append(T.root);
    T.update([{ id: 'n-1', title: 'Invented', kind: 'lesson', namespace: 'common/policy', owner: 'Alder', date: '2026-01-01', confidence: 'guessed', status: 'parked' }], null, null, null);
    T.root.querySelector('table').classList.add('is-shapes');
    const seen = ['confidence', 'status'].map((k) => { const s = T.root.querySelector('td[data-key="' + k + '"] .mem-pill > span'); return [s.textContent, s.getBoundingClientRect().width > 10]; });
    T.root.remove();
    return seen;
  })()`);
  h.check(
    'a confidence or status without a sign keeps its word where the others show signs',
    same(unsigned, [
      ['guessed', true],
      ['parked', true],
    ]),
    JSON.stringify(unsigned),
  );
}

// A status nobody knows sorts with the notes in force, among them by date, and not before every row.
async function theSortOfAStatusNobodyKnows(ctx) {
  const { h, E, same } = ctx;
  const order = await E(`(async () => {
    const T = (await import('/v3/memory/table.js')).createTable({ onSort() {}, onSelect() {} });
    T.root.style.position = 'fixed';
    document.querySelector('.mem-table-wrap').parentNode.append(T.root);
    const notes = [['replaced', '04', 'superseded'], ['newer', '03', 'active'], ['unknown', '02', 'parked'], ['older', '01', 'active']]
      .map(([id, day, status]) => ({ id, title: 'Invented', kind: 'lesson', namespace: 'common/policy', owner: 'Alder', date: '2026-01-' + day, confidence: 'measured', status }));
    const by = ['asc', 'desc'].map((dir) => {
      T.update(notes, { key: 'status', dir }, null, null);
      return [...T.root.querySelectorAll('tbody tr')].map((r) => r.dataset.id);
    });
    T.root.remove();
    return by;
  })()`);
  h.check(
    'sorted by Status, a note of a status nobody knows stands with the notes in force, in both directions',
    same(order, [
      ['newer', 'unknown', 'older', 'replaced'],
      ['replaced', 'newer', 'unknown', 'older'],
    ]),
    JSON.stringify(order),
  );
}

const columnsInPlace = (f) => !f.off.length && !f.skew.length && !f.sideways;

// a row is one line high, two under a long title, which only the wider window has room for; none is cut
const rowsReadWhole = (f, w) =>
  f.heights.every((v) => v <= 56) && (w > 1100 || f.heights.some((v) => v > 36)) && !f.cut && !f.nsCut && f.title >= 120;

// In a little table (under 720 px) the Namespace column leaves and the title has about half of it.
async function theFittedColumns(ctx) {
  const { h, E, themeName, same, clickSel } = ctx;
  const fitted = () =>
    E(`(() => {
    const wrap = document.querySelector('.mem-table-wrap'), box = wrap.getBoundingClientRect(), t = wrap.querySelector('.mem-table');
    const heads = [...t.querySelectorAll('thead th')].filter((th) => th.offsetWidth), rows = [...t.querySelectorAll('tbody tr')];
    const inner = (n) => n.getBoundingClientRect().left + parseFloat(getComputedStyle(n).paddingLeft);
    const long = [...t.querySelectorAll('.mem-td-t')].filter((s) => s.scrollWidth > s.clientWidth + 1 || s.scrollHeight > s.clientHeight + 1);
    return { cols: heads.map((th) => th.dataset.key), nsCut: [...t.querySelectorAll('.mem-td-nsv')].filter((s) => s.scrollWidth > s.clientWidth).length,
      off: heads.filter((th) => th.getBoundingClientRect().right > box.left + wrap.clientWidth + 0.5).map((th) => th.dataset.key),
      skew: heads.filter((th) => Math.abs(inner(th.querySelector('button')) - inner(rows[0].querySelector('td[data-key="' + th.dataset.key + '"]'))) > 1).map((th) => th.dataset.key),
      sideways: wrap.scrollWidth > wrap.clientWidth, heights: [...new Set(rows.map((r) => Math.round(r.getBoundingClientRect().height)))],
      cut: long.length, title: heads[0].offsetWidth, room: wrap.clientWidth,
      panels: !document.querySelector('.mem-main').matches('.is-left-closed, .is-right-closed'), mode: t.className };
  })()`);
  const sortBy = async (key) => {
    if (!(await E(`document.querySelector('.mem-table th[data-key="${key}"]').getAttribute('aria-sort') !== 'none'`)))
      await clickSel(`.mem-table th[data-key="${key}"] button`);
  };
  const all = ['title', 'kind', 'namespace', 'owner', 'date', 'confidence', 'status'];
  const noNs = all.filter((k) => k !== 'namespace');
  for (const [w, hh, cols] of /** @type {[number, number, string[]][]} */ ([
    [1440, 900, all],
    [1100, 720, noNs],
  ])) {
    await h.viewport(w, hh);
    for (const key of ['date', 'confidence', 'status']) {
      await sortBy(key);
      await sleep(200);
      const f = await fitted();
      h.check(
        `${w}x${hh}: the table sorted by ${key} shows ${cols === all ? 'every column' : 'every column but Namespace'} beside both panels, header over cells, every title whole, on a second line where it is long`,
        f.panels && same(f.cols, cols) && (cols === all || f.title >= f.room * 0.46) && columnsInPlace(f) && rowsReadWhole(f, w),
        JSON.stringify(f),
      );
    }
    await sortBy('date');
    await sleep(200);
    await h.shot(`memory-table-${themeName}-${w}x${hh}`);
  }
  Object.assign(ctx, { fitted, sortBy, noNs });
}

async function aLongNamespace(ctx) {
  const { h, E } = ctx;
  const longNs = 'topics/an-invented-namespace-of-very-many-words-that-goes-on-and-on-and-further-still';
  const capped = await E(`(async () => {
    const T = (await import('/v3/memory/table.js')).createTable({ onSelect() {}, onSort() {} });
    const box = document.createElement('div');
    box.style.cssText = 'position:fixed;left:0;top:100px;width:1200px;height:300px;z-index:99';
    box.append(T.root);
    document.querySelector('.mem').append(box);
    T.update(['common/policy', '${longNs}'].map((namespace, i) => ({ id: 'wide-' + i, title: 'An invented title of an ordinary length, number ' + i, kind: 'lesson', namespace, owner: 'Alder', date: '2026-03-05', confidence: 'measured', status: 'active' })), { key: 'date', dir: 'desc' });
    await new Promise((r) => setTimeout(r, 200));
    const cell = [...box.querySelectorAll('td[data-key="namespace"]')].find((t) => t.textContent === '${longNs}'), said = cell.querySelector('.mem-td-nsv');
    const out = { column: cell.offsetWidth, cut: said.scrollWidth > said.clientWidth, told: cell.title, titles: [...box.querySelectorAll('.mem-td-t')].filter((t) => t.scrollWidth > t.clientWidth + 1 || t.scrollHeight > t.clientHeight + 1).length };
    box.remove();
    return out;
  })()`);
  h.check(
    "one long namespace is cut in its column, its whole name in the cell's title, and no title is cut for it",
    capped.column <= 260 && capped.cut && capped.told === longNs && capped.titles === 0,
    JSON.stringify(capped),
  );
}

async function theLeastRoom(ctx) {
  const { h, E, themeName, same, fitted, sortBy, noNs } = ctx;
  await sortBy('status');
  await h.viewport(920, 700);
  await sleep(400);
  // both panels, folded at this width, opened by hand: the table has the least room it gets
  await h.key('[');
  await h.key(']');
  await sleep(400);
  const narrow = await fitted();
  // on the edge of a step, what stood before decides whether Confidence and Status are there
  const noMarks = noNs.filter((k) => k !== 'confidence'); // sorted by Status, which stays
  await h.shot(`memory-table-${themeName}-920x700`);
  h.check(
    '920x700: the columns shown all fit beside both panels, the title with about half of the table',
    (same(narrow.cols, noNs) || same(narrow.cols, noMarks)) && !narrow.sideways && !narrow.off.length && narrow.title >= narrow.room * 0.46,
    JSON.stringify(narrow),
  );
  // a place too little even for the title and the date: scrolled to the end, the last column is in view,
  // the title has not moved and lies above what passes it
  await E(`Object.assign(document.querySelector('.mem-table-wrap').style, { right: 'auto', width: '150px' })`);
  await sleep(300);
  const least = await fitted();
  const end = await E(`(() => {
    const wrap = document.querySelector('.mem-table-wrap'), left = wrap.getBoundingClientRect().left;
    wrap.scrollLeft = wrap.scrollWidth;
    const last = [...wrap.querySelectorAll('thead th')].filter((th) => th.offsetWidth).at(-1).getBoundingClientRect();
    const titles = [wrap.querySelector('thead th[data-key="title"]'), wrap.querySelector('tbody td[data-key="title"]')];
    return { scrolled: wrap.scrollLeft, last: last.right <= left + wrap.clientWidth + 0.5 && last.left < left + wrap.clientWidth,
      stays: titles.map((n) => Math.abs(n.getBoundingClientRect().left - left) < 1),
      above: titles.map((n) => { const r = n.getBoundingClientRect(); return n.contains(document.elementFromPoint(r.right - 4, r.top + r.height / 2)); }) };
  })()`);
  h.check(
    'in a place of 150 px the table scrolls sideways under the title',
    same(least.cols, ['title', 'date', 'status']) &&
      least.sideways &&
      end.scrolled > 0 &&
      end.last &&
      end.stays.every(Boolean) &&
      end.above.every(Boolean),
    JSON.stringify([least, end]),
  );
  await h.shot(`memory-table-${themeName}-920x700-end`);
  await E(`(() => { const w = document.querySelector('.mem-table-wrap'); w.scrollLeft = 0; w.style.right = w.style.width = ''; })()`);
  await h.viewport(1512, 982);
  await sleep(400);
  await sortBy('date');
}

const keptItsColumn = (f, s, key, plain) =>
  f.cols.includes(key) &&
  f.cols.every((k) => k === key || plain.includes(k)) &&
  s.shown &&
  !s.cut &&
  !f.sideways &&
  !f.off.length &&
  !f.skew.length &&
  !f.nsCut;

// The sorted column's header: its sort, whether it is seen with its button and mark, and how many of its cells are cut.
const sortedHead = (key) => `(() => {
    const th = document.querySelector('.mem-table th[data-key="${key}"]'), b = th.querySelector('button');
    const seen = (n) => !!n && n.getBoundingClientRect().width > 4 && getComputedStyle(n).position !== 'absolute';
    const cells = [th, b, ...document.querySelectorAll('.mem-table tbody td[data-key="${key}"]')];
    return { sort: th.getAttribute('aria-sort'), shown: seen(b) && seen(b.querySelector('.mem-sortmark')) && (seen(b.querySelector('.mem-sign')) || seen(b.querySelector('.mem-td-word'))), cut: cells.filter((c) => c.scrollWidth > c.clientWidth + 1).length };
  })()`;

// The sorted column stays where columns leave.
// Its header keeps the sign or the word and the sort's mark; the others give way in its
// place, and with another sort chosen the table is as before.
async function theSortedColumnStays(ctx) {
  const { h, E, themeName, same, fitted, sortBy } = ctx;
  // a window, or a place narrower than any window gives the table
  const sized = async (w, hh, px) => {
    await h.viewport(w, hh);
    await E(
      `Object.assign(document.querySelector('.mem-table-wrap').style, ${JSON.stringify(px ? { right: 'auto', width: px + 'px' } : { right: '', width: '' })})`,
    );
    await sleep(400);
  };
  const leaving = ['kind', 'namespace', 'owner', 'confidence', 'status'];
  const short = leaving.filter((k) => k !== 'namespace'); // too long for the two narrowest places
  const colsLeft = new Set();
  await h.key('Escape'); // the reader closed: on a phone it lies over the rows
  for (const [w, hh, px, keys] of /** @type {[number, number, number, string[]][]} */ ([
    [920, 700, 0, leaving],
    [390, 844, 0, leaving],
    [320, 640, 0, leaving],
    [920, 700, 270, short],
    [920, 700, 220, short],
  ])) {
    const where = px ? `a place of ${px} px` : `${w}x${hh}`;
    await sized(w, hh, px);
    const plain = (await fitted()).cols;
    const bad = [];
    for (const key of keys) {
      if (!plain.includes(key)) colsLeft.add(key);
      await sized(1512, 982);
      await sortBy(key);
      await sized(w, hh, px);
      const f = await fitted(),
        s = await E(sortedHead(key));
      if (key === 'namespace' || key === 'status') await h.shot(`memory-table-${themeName}-sorted-${key}-${px || w}`);
      if (!keptItsColumn(f, s, key, plain))
        bad.push({
          key,
          s,
          cols: f.cols,
          sideways: f.sideways,
          off: f.off,
          skew: f.skew,
          nsCut: f.nsCut,
          title: f.title,
          room: f.room,
          mode: f.mode,
        });
      await sortBy('date');
      await sleep(200);
      const after = (await fitted()).cols;
      if (!same(after, plain)) bad.push({ key, after, plain });
    }
    h.check(
      `${where}: the column the rows are sorted by stays, whole and with its button, nothing sideways, and leaves with the next sort`,
      !bad.length,
      JSON.stringify({ plain, bad }),
    );
  }
  h.check('every column that can leave had left at one of these places', colsLeft.size === leaving.length, JSON.stringify([...colsLeft]));
  await sized(1512, 982);
}

async function backOnTheMap(ctx) {
  const { clickSel } = ctx;
  await clickSel('.mem-seg[aria-label="View"] .mem-seg-btn:nth-child(1)');
  await sleep(300);
}

async function theAddresses(ctx) {
  const { h, E, srv, byTitle, text } = ctx;
  const target = byTitle('Release checklist');
  await E(`location.hash = '#/memory/${target.id}'`);
  h.check(
    '#/memory/<id> opens that note and selects it on the map',
    await h.until(
      `document.querySelector('.mem-r-title') && document.querySelector('.mem-r-title').textContent === 'Release checklist' && document.querySelector('.mem-c3')._mem3.probe().selected === ${JSON.stringify(target.id)}`,
      8000,
    ),
  );
  await h.page('Page.navigate', { url: srv.base + '#/memory/' + target.id });
  await E(`location.reload()`);
  h.check(
    'the same address works on a fresh page load',
    await h.until(
      `document.querySelector('.mem-r-title') && document.querySelector('.mem-r-title').textContent === 'Release checklist'`,
      20000,
    ),
  );
  await E(`location.hash = '#/memory/20200101-nothing-0000'`);
  h.check(
    'an unknown note id gives a readable error, not a blank page',
    (await h.until(`document.querySelector('.mem-reader-error')`, 8000)) &&
      (await text('.mem-reader-error')).includes('This note was not found'),
  );
  await E(`location.hash = '#/memory'`);
  await sleep(300);
  await checkWrongTypes(h);
  await checkBadNotes(h, target);
}

async function aHostileNote(ctx) {
  const { h, E } = ctx;
  const hostile = await E(`(async () => {
    const m = await import('/v3/memory/reader.js');
    const src = '# <img src=x onerror=alert(1)>\\n\\n<script>alert(1)</script> **bold** [x](javascript:alert(1)) [y](https://example.com/a?b=1) [z](data:text/html,hi) [r](#/memory/abc) <b>raw</b>\\n\\n| a | b |\\n| - | - |\\n| <i>1</i> | 2 |\\n\\n\`\`\`html\\n<script>alert(2)</script>\\n\`\`\`';
    const d = m.renderMarkdown(src, { node: () => null });
    document.body.append(d);
    const out = { scripts: d.querySelectorAll('script,img,iframe,b,i,style').length, js: [...d.querySelectorAll('a')].map((a) => a.getAttribute('href')), text: d.textContent.includes('<script>alert(1)</script>'), rel: [...d.querySelectorAll('a.mem-ext')].map((a) => a.rel) };
    d.remove(); return out; })()`);
  h.check(
    'hostile Markdown stays text: no script, image or raw element; only https and app links',
    hostile.scripts === 0 &&
      hostile.text &&
      JSON.stringify(hostile.js) === JSON.stringify(['https://example.com/a?b=1', '#/memory/abc']) &&
      hostile.rel[0].includes('noopener'),
    JSON.stringify(hostile),
  );
}

async function theSizesLightAndDark(ctx) {
  const { h, E, themeName, byTitle, click } = ctx;
  for (const [w, hh] of [
    [1280, 800],
    [2560, 1440],
  ]) {
    await h.viewport(w, hh);
    await E(`location.hash = '#/memory'`);
    await sleep(500);
    await h.click(...(await h.center('.mem-ctl[aria-label^="Fit"]')));
    await sleep(700);
    const box = await E(
      `(() => { const m = document.querySelector('.mem-c3').getBoundingClientRect(); const r = document.querySelector('.mem-reader').getBoundingClientRect(); return { map: [m.width, m.height], reader: r.width, scrollX: document.documentElement.scrollWidth > innerWidth, tooBig: document.querySelector('.mem-main').scrollWidth > document.querySelector('.mem-main').clientWidth }; })()`,
    );
    h.check(
      `${w}x${hh}: the three panes fit with no horizontal scrolling and a map at least 380 px wide`,
      !box.scrollX && !box.tooBig && box.map[0] >= 380 && box.map[1] >= 300,
      JSON.stringify(box),
    );
    const fitted = await E(
      `(() => { const m = document.querySelector('.mem-c3')._mem3; const s = document.querySelector('.mem-c3-canvas').getBoundingClientRect(); return m.probe().shown.every((id) => { const p = m.nodeScreenRect(id); return p && p.x >= s.left && p.x <= s.right && p.y >= s.top && p.y <= s.bottom; }); })()`,
    );
    h.check(`${w}x${hh}: Fit shows every note inside the map`, fitted);
    await click(byTitle('Release checklist').id);
    await h.until(
      `document.querySelector('.mem-r-title') && document.querySelector('.mem-r-title').textContent === 'Release checklist'`,
      8000,
    );
    await sleep(300);
    await h.shot(`memory-map-${themeName}-${w}x${hh}`);
    if (w === 1512) await h.audit(`Memory at ${w}`);
  }
}

async function theAuditAndTheRequests(ctx) {
  const { h, requests, srv } = ctx;
  await h.viewport(1512, 982);
  await sleep(300);
  await h.audit('Memory map with a note open');
  h.check(
    'no request went to any host but the app',
    requests.every((u) => u.startsWith(srv.base) || u.startsWith('data:') || u.startsWith('blob:')),
    JSON.stringify(requests.filter((u) => !u.startsWith(srv.base)).slice(0, 3)),
  );
  h.check('no console error, exception or CSP violation on the page', h.problems.length === 0, JSON.stringify(h.problems.slice(0, 3)));
}

async function whileTheServerIsAway(ctx) {
  const { h, bin, demoCfg, srv, notes } = ctx;
  let demo = srv;
  const away = {
    url: srv.base,
    stop: () => h.stopChild(demo.child),
    start: async () => {
      demo = await h.serve(bin, ['-config', demoCfg, '-no-containers'], demo.port);
    },
  };
  await checkNoteAway(h, { ...away, notes: notes.slice(0, 8) });
  await checkNotesAway(h, away);
  await checkMovedOn(h, { url: away.url, notes: notes.slice(8, 10) });
}

// A live setup: a fake asys.
function inventLiveNotes(ctx) {
  const { h } = ctx;
  const dir = h.tempDir('memory-live');
  const calls = path.join(dir, 'calls');
  const fake = path.join(dir, 'asys');
  const mk = (id, title, kind, ns, date, extra = {}) => ({
    id,
    title,
    kind,
    namespace: ns,
    scope: ns,
    owner: 'North',
    date,
    confidence: 'measured',
    status: 'active',
    excerpt: title + ' excerpt',
    task: null,
    topic: null,
    ...extra,
  });
  const liveGraph = {
    schema: 1,
    generated_at: '2026-12-20T10:00:00Z',
    namespaces: [
      { name: 'common/policy', count: 2 },
      { name: 'topics/live-topic', count: 1 },
    ],
    nodes: [
      mk('20261220-live-rule-0001', 'A live rule', 'decision', 'common/policy', '2026-12-20'),
      mk('20261219-live-old-0002', 'An older live rule', 'decision', 'common/policy', '2026-12-19', { status: 'superseded' }),
      mk('20261218-live-lesson-0003', 'A live lesson', 'lesson', 'topics/live-topic', '2026-12-18', { task: 'T-5', owner: 'South' }),
    ],
    edges: [{ from: '20261220-live-rule-0001', to: '20261219-live-old-0002', type: 'supersedes' }],
  };
  const liveNote = {
    id: '20261220-live-rule-0001',
    title: 'A live rule',
    kind: 'decision',
    scope: 'common/policy',
    namespace: 'common/policy',
    owner: 'North',
    date: '2026-12-20',
    source: 'T-5',
    quote: 'Say it plainly.',
    confidence: 'measured',
    status: 'active',
    superseded_by: null,
    review_date: null,
    expires: null,
    body: 'The whole live body, with a **bold** word and a list:\n\n- one\n- two',
    links: [],
  };
  Object.assign(ctx, { dir, calls, fake, mk, liveGraph, liveNote });
}

async function theLiveMap(ctx) {
  const { h, bin, synthDir, settled, text, dir, calls, fake, liveGraph, liveNote } = ctx;
  const script = (cases) => `#!/bin/sh\necho "$ASYS_HOME $*" >> ${calls}\n${cases}\n`;
  const graphFile = path.join(dir, 'graph.json');
  writeFileSync(graphFile, JSON.stringify(liveGraph));
  const noteFile = path.join(dir, 'note.json');
  writeFileSync(noteFile, JSON.stringify(liveNote));
  writeFileSync(
    fake,
    script(`case "$2" in
graph) cat '${graphFile}';;
read) cat '${noteFile}';;
search) echo '{"query":"x","mode":"fts","results":[{"id":"20261218-live-lesson-0003","title":"A live lesson","kind":"lesson","namespace":"topics/live-topic","date":"2026-12-18","score":2,"excerpt":"hit"}]}';;
esac`),
  );
  chmodSync(fake, 0o755);
  const bots = path.join(dir, 'bots');
  mkdirSync(bots, { recursive: true });
  const liveCfg = (work) =>
    h.writeConfig('live-' + Math.random().toString(36).slice(2, 6), {
      version: 1,
      source: { orcaCommand: path.join(dir, 'no-such-orca'), botsDir: bots },
      theme: { dir: synthDir },
      bots: [{ id: 'a', name: 'A' }],
      work,
    });
  const live = await h.serve(bin, ['-config', liveCfg({ asys: { bin: fake, env: { ASYS_HOME: '/srv/demo-home' } } }), '-no-containers']);
  await h.page('Page.navigate', { url: live.base + '#/memory' });
  h.check(
    'live: the map shows the notes of the fake asys, not the demo ones',
    (await h.until(
      `${settled} && document.querySelector('.mem-c3') && document.querySelector('.mem-c3')._mem3.probe().notes === 3`,
      20000,
    )) && (await text('.section-head[data-page="memory"] .section-extra')) === '3 notes',
  );
  Object.assign(ctx, { graphFile, noteFile, liveCfg });
}

async function aLiveNoteRead(ctx) {
  const { h, E, text, click, readerHas } = ctx;
  await click('20261220-live-rule-0001');
  const liveRead = await h.until(`document.querySelector('.mem-quote') && document.querySelector('.mem-md li')`, 8000);
  h.check(
    'live: clicking a node reads the whole note through asys',
    liveRead && (await text('.mem-quote blockquote')) === 'Say it plainly.' && (await readerHas('The whole live body')),
    liveRead
      ? ''
      : await E(
          `(() => { const m = document.querySelector('.mem-c3')._mem3, p = m.probe(); return JSON.stringify({ selected: p.selected, hover: p.hover, builds: p.builds, idle: p.idle, at: m.nodeScreenRect('20261220-live-rule-0001'), reader: document.querySelector('.mem-reader').textContent.slice(0, 200) }); })()`,
        ),
  );
}

async function aLiveSearch(ctx) {
  const { h, E } = ctx;
  await E(`(() => { const i = document.getElementById('mem-search'); i.focus(); })()`);
  await h.page('Input.insertText', { text: 'lesson' });
  h.check(
    'live: a search runs asys memory search and highlights the answer',
    await h.until(`(document.querySelector('.mem-c3')._mem3.probe().matches || []).join() === '20261218-live-lesson-0003'`, 8000),
  );
}

// an author keeps shape and colour for good, also when a newcomer's name sorts first and their note is the oldest
async function theAuthorsKeepTheirLook(ctx) {
  const { h, E, mapReady, clickSel, mk, liveGraph, graphFile } = ctx;
  const styles = () =>
    E(`Object.fromEntries(document.querySelector('.mem-c3')._mem3.marks().map((m) => [m.owner, m.shape + ' ' + m.tone]))`);
  const held = await styles();
  writeFileSync(
    graphFile,
    JSON.stringify({
      ...liveGraph,
      nodes: [
        ...liveGraph.nodes,
        mk('20261201-live-early-0004', 'An early live result', 'result', 'common/policy', '2026-12-01', { owner: 'Amber' }),
      ],
    }),
  );
  await clickSel('#tb-refresh');
  await h.until(`document.querySelector('.mem-c3')._mem3.probe().notes === 4`, 20000);
  await sleep(300);
  const joined = await styles();
  await E(`location.reload()`);
  await sleep(300);
  await h.until(`${mapReady} && document.querySelector('.mem-c3')._mem3.probe().notes === 4`, 20000);
  await sleep(600);
  const reloaded = await styles();
  const third = await E(`import('/v3/memory/common.js').then((c) => c.AUTHOR_SHAPES[2].name + ' ' + c.AUTHOR_TONES[2])`);
  h.check(
    'an author keeps shape and colour when a newcomer arrives, also after a reload; the newcomer takes the next free pair',
    Object.keys(held).length === 2 &&
      [joined, reloaded].every((s) => s.North === held.North && s.South === held.South && s.Amber === third),
    JSON.stringify([held, joined, reloaded]),
  );
}

// when the graph returns aliases, stored authors migrate in place without shifting other authors,
// trailing duplicates are dropped, and old and new names render the exact same shape and colour mark
async function authorAliasesMigrateInPlace(ctx) {
  const { h, E, bin, dir, settled, mk } = ctx;
  const aliasGraphFile = path.join(dir, 'alias-graph.json');
  writeFileSync(
    aliasGraphFile,
    JSON.stringify({
      schema: 1,
      generated_at: '2026-12-20T10:00:00Z',
      namespaces: [
        { name: 'common/policy', count: 2 },
        { name: 'topics/live-topic', count: 1 },
      ],
      nodes: [
        mk('20261220-alias-new-0001', 'A current author note', 'decision', 'common/policy', '2026-12-20', { owner: 'North' }),
        mk('20261214-alias-old-0002', 'A legacy author note', 'decision', 'common/policy', '2026-12-14', { owner: 'OldNorth' }),
        mk('20261208-alias-other-0003', 'Another author note', 'lesson', 'topics/live-topic', '2026-12-08', { owner: 'South' }),
      ],
      edges: [],
    }),
  );
  const aliasFake = path.join(dir, 'asys-alias');
  writeFileSync(aliasFake, `#!/bin/sh\ncase "$2" in\ngraph) cat '${aliasGraphFile}';;\n*) echo '{}';;\nesac\n`);
  chmodSync(aliasFake, 0o755);
  const aliasBots = path.join(dir, 'alias-bots');
  mkdirSync(aliasBots, { recursive: true });
  const aliasCfg = h.writeConfig('alias-' + Math.random().toString(36).slice(2, 6), {
    version: 1,
    source: { orcaCommand: path.join(dir, 'no-such-orca'), botsDir: aliasBots },
    bots: [{ id: 'a', name: 'A' }],
    authorAliases: { OldNorth: 'North' },
    work: { asys: { bin: aliasFake, env: { ASYS_HOME: '/srv/demo-home' } } },
  });
  const aliased = await h.serve(bin, ['-config', aliasCfg, '-no-containers']);
  try {
    const payload = await (await fetch(aliased.base + 'api/v3/memory/graph')).json();
    await h.page('Page.navigate', { url: aliased.base + '#/usage' });
    await h.until(settled, 20000);
    await E(`localStorage.setItem('agent-monitor.v3.memory.authors', JSON.stringify(['Quill', 'OldNorth', 'Ember', 'South', 'North']))`);
    await h.page('Page.navigate', { url: aliased.base + '#/memory' });
    await h.until(`${settled} && document.querySelector('.mem-c3') && document.querySelector('.mem-c3')._mem3.probe().notes === 3`, 20000);
    await sleep(300);
    const kept = await E(`JSON.parse(localStorage.getItem('agent-monitor.v3.memory.authors') || 'null')`);
    const marks = await E(
      `Object.fromEntries(document.querySelector('.mem-c3')._mem3.marks().map((m) => [m.owner, m.shape + ' ' + m.tone]))`,
    );
    const wantNorth = await E(`import('/v3/memory/common.js').then((c) => c.AUTHOR_SHAPES[1].name + ' ' + c.AUTHOR_TONES[1])`);
    const wantSouth = await E(`import('/v3/memory/common.js').then((c) => c.AUTHOR_SHAPES[3].name + ' ' + c.AUTHOR_TONES[3])`);
    h.check(
      'author aliases migrate stored authors in place, drop trailing duplicates, and draw old and new names alike',
      JSON.stringify(payload.aliases) === JSON.stringify({ OldNorth: 'North' }) &&
        JSON.stringify(kept) === JSON.stringify(['Quill', 'North', 'Ember', 'South']) &&
        marks.OldNorth === wantNorth &&
        marks.North === wantNorth &&
        marks.South === wantSouth,
      JSON.stringify({ aliases: payload.aliases, kept, marks, wantNorth, wantSouth }),
    );
  } finally {
    await h.stopChild(aliased.child);
  }
}

function writeMarksFixture(ctx) {
  const { h, dir, mk } = ctx;
  const markGraphFile = path.join(dir, 'marks-graph.json');
  writeFileSync(
    markGraphFile,
    JSON.stringify({
      schema: 1,
      generated_at: '2026-12-20T10:00:00Z',
      namespaces: [
        { name: 'common/policy', count: 3 },
        { name: 'topics/live-topic', count: 1 },
      ],
      nodes: [
        mk('20261220-mark-north-0001', 'Pinned north note', 'decision', 'common/policy', '2026-12-20', { owner: 'North' }),
        mk('20261219-mark-old-0002', 'Legacy north note', 'decision', 'common/policy', '2026-12-19', { owner: 'OldNorth' }),
        mk('20261218-mark-harbor-0003', 'Pinned harbor note', 'lesson', 'common/policy', '2026-12-18', { owner: 'Harbor' }),
        mk('20261217-mark-lumen-0004', 'Unpinned lumen note', 'lesson', 'topics/live-topic', '2026-12-17', { owner: 'Lumen' }),
      ],
      edges: [],
    }),
  );
  const markFake = path.join(dir, 'asys-marks');
  writeFileSync(markFake, `#!/bin/sh\ncase "$2" in\ngraph) cat '${markGraphFile}';;\n*) echo '{}';;\nesac\n`);
  chmodSync(markFake, 0o755);
  const markBots = path.join(dir, 'marks-bots');
  mkdirSync(markBots, { recursive: true });
  return h.writeConfig('marks-' + Math.random().toString(36).slice(2, 6), {
    version: 1,
    source: { orcaCommand: path.join(dir, 'no-such-orca'), botsDir: markBots },
    bots: [{ id: 'a', name: 'A' }],
    authorAliases: { OldNorth: 'North' },
    authorMarks: { North: { shape: 'diamond', tone: 'pink' }, Harbor: { shape: 'star', tone: 'cyan' } },
    work: { asys: { bin: markFake, env: { ASYS_HOME: '/srv/demo-home' } } },
  });
}

async function readRenderedMarks(E) {
  const mapMarks = await E(
    `Object.fromEntries(document.querySelector('.mem-c3')._mem3.marks().map((m) => [m.owner, m.shape + ' ' + m.tone]))`,
  );
  const svgMarks = await E(`(() => {
    const out = {};
    for (const el of document.querySelectorAll('.mem-mark[data-author]')) {
      const owner = el.getAttribute('data-author');
      const tone = [...el.classList].find((c) => c.startsWith('t-'))?.slice(2) || '';
      const shape = el.getAttribute('data-shape') || '';
      if (!(owner in out)) out[owner] = { mark: shape + ' ' + tone, fill: getComputedStyle(el).fill };
    }
    return out;
  })()`);
  const tokenColors = await E(`(() => {
    const p = document.createElement('span'); document.body.append(p);
    p.style.color = 'var(--v3-pink)'; const pink = getComputedStyle(p).color;
    p.style.color = 'var(--v3-cyan)'; const cyan = getComputedStyle(p).color;
    p.remove(); return { pink, cyan };
  })()`);
  return { mapMarks, svgMarks, tokenColors };
}

function marksMatchPinned(payload, { mapMarks, svgMarks, tokenColors }) {
  const want = { North: { shape: 'diamond', tone: 'pink' }, Harbor: { shape: 'star', tone: 'cyan' } };
  const pm = payload.marks || {};
  const okPayload =
    Object.keys(pm).length === 2 && Object.entries(want).every(([k, w]) => pm[k]?.shape === w.shape && pm[k]?.tone === w.tone);
  const expected = {
    North: ['diamond pink', tokenColors.pink],
    OldNorth: ['diamond pink', tokenColors.pink],
    Harbor: ['star cyan', tokenColors.cyan],
  };
  const okPins = Object.entries(expected).every(
    ([k, [mark, fill]]) => mapMarks[k] === mark && svgMarks[k]?.mark === mark && svgMarks[k]?.fill === fill,
  );
  return okPayload && okPins && svgMarks.Lumen?.mark === mapMarks.Lumen && new Set(Object.values(mapMarks)).size === 3;
}

// when the graph returns authorMarks, both the 3D map and SVG marks (chips/lists) show the pinned shapes and tones,
// including pink and cyan, aliases follow the pin, and unpinned authors avoid collisions
async function authorMarksPinSvgAndMap(ctx) {
  const { h, E, bin, settled } = ctx;
  const marked = await h.serve(bin, ['-config', writeMarksFixture(ctx), '-no-containers']);
  try {
    const payload = await (await fetch(marked.base + 'api/v3/memory/graph')).json();
    await h.page('Page.navigate', { url: marked.base + '#/usage' });
    await h.until(settled, 20000);
    await E(`localStorage.setItem('agent-monitor.v3.memory.authors', JSON.stringify(['North', 'Harbor', 'Lumen']))`);
    await h.page('Page.navigate', { url: marked.base + '#/memory' });
    await h.until(`${settled} && document.querySelector('.mem-c3') && document.querySelector('.mem-c3')._mem3.probe().notes === 4`, 20000);
    await sleep(300);
    const got = await readRenderedMarks(E);
    h.check(
      'authorMarks pin shapes and tones (pink and cyan) on both the 3D map and SVG marks, and unpinned authors avoid collisions',
      marksMatchPinned(payload, got),
      JSON.stringify({ marks: payload.marks, ...got }),
    );
  } finally {
    await h.stopChild(marked.child);
  }
}

function writeLiveMarksFixture({ h, dir, mk }) {
  const northId = '20261220-live-north-0001';
  const graphFile = path.join(dir, 'marks-live-graph.json');
  writeFileSync(
    graphFile,
    JSON.stringify({
      schema: 1,
      generated_at: '2026-12-20T10:00:00Z',
      namespaces: [{ name: 'common/policy', count: 3 }],
      nodes: [
        mk(northId, 'Live north note', 'decision', 'common/policy', '2026-12-20', { owner: 'North' }),
        mk('20261219-live-harbor-0002', 'Live harbor note', 'lesson', 'common/policy', '2026-12-19', { owner: 'Harbor' }),
        mk('20261218-live-north-0003', 'Related north note', 'lesson', 'common/policy', '2026-12-18', { owner: 'North' }),
      ],
      edges: [],
    }),
  );
  const noteFile = path.join(dir, 'marks-live-note.json');
  writeFileSync(
    noteFile,
    JSON.stringify({
      id: northId,
      title: 'Live north note',
      kind: 'decision',
      scope: 'common/policy',
      namespace: 'common/policy',
      owner: 'North',
      date: '2026-12-20',
      source: 'T-480',
      quote: 'Live marks stay in sync.',
      confidence: 'measured',
      status: 'active',
      superseded_by: null,
      review_date: null,
      expires: null,
      body: 'Live body for the open reader author mark check.',
      links: [],
    }),
  );
  const fakeBin = path.join(dir, 'asys-marks-live');
  writeFileSync(fakeBin, `#!/bin/sh\ncase "$2" in\ngraph) cat '${graphFile}';;\nread) cat '${noteFile}';;\n*) echo '{}';;\nesac\n`);
  chmodSync(fakeBin, 0o755);
  const botsDir = path.join(dir, 'marks-live-bots');
  mkdirSync(botsDir, { recursive: true });
  const cfgObj = (shape, tone) => ({
    version: 1,
    source: { orcaCommand: path.join(dir, 'no-such-orca'), botsDir },
    bots: [{ id: 'a', name: 'A' }],
    authorMarks: { North: { shape, tone }, Harbor: { shape: 'star', tone: 'cyan' } },
    work: { asys: { bin: fakeBin, env: { ASYS_HOME: '/srv/demo-home' } } },
  });
  const cfgPath = h.writeConfig('marks-live-' + Math.random().toString(36).slice(2, 6), cfgObj('triangle', 'accent'));
  return { cfgPath, cfgObj, northId };
}

const liveShapeOfSrc = `const markShape = (el) => {
  if (!el) return '';
  const tone = [...el.classList].find((c) => c.startsWith('t-'))?.slice(2) || '';
  return (el.getAttribute('data-shape') || '') + ' ' + tone;
};
const shapeOf = (sel) => markShape(document.querySelector(sel));
const shapesOf = (sel) => [...document.querySelectorAll(sel)].map(markShape);`;

function readLiveNorthMarks(E) {
  return E(`(() => {
    ${liveShapeOfSrc}
    const mapMarks = Object.fromEntries(document.querySelector('.mem-c3')._mem3.marks().map((m) => [m.owner, m.shape + ' ' + m.tone]));
    return {
      filters: shapeOf('.mem-facets .mem-mark[data-author="North"]'),
      newest: shapeOf('.mem-recent-list .mem-mark[data-author="North"]'),
      table: shapeOf('.mem-table .mem-mark[data-author="North"]'),
      readerHeader: shapeOf('.mem-reader .mem-chips .mem-mark[data-author="North"]'),
      readerRelated: shapeOf('.mem-reader .mem-links .mem-mark[data-author="North"]'),
      reader: shapesOf('.mem-reader .mem-mark[data-author="North"]'),
      map: mapMarks.North || '',
    };
  })()`);
}

function liveOpenDomMatchesExpr(want) {
  return `(() => {
    ${liveShapeOfSrc}
    const readerMarks = shapesOf('.mem-reader .mem-mark[data-author="North"]');
    return shapeOf('.mem-facets .mem-mark[data-author="North"]') === '${want}' &&
      shapeOf('.mem-table .mem-mark[data-author="North"]') === '${want}' &&
      shapeOf('.mem-reader .mem-chips .mem-mark[data-author="North"]') === '${want}' &&
      shapeOf('.mem-reader .mem-links .mem-mark[data-author="North"]') === '${want}' &&
      readerMarks.length >= 2 && readerMarks.every((m) => m === '${want}');
  })()`;
}

async function authorMarksLiveRefresh(ctx) {
  const { h, E, bin, settled } = ctx;
  const { cfgPath, cfgObj, northId } = writeLiveMarksFixture(ctx);
  const marked = await h.serve(bin, ['-config', cfgPath, '-no-containers']);
  try {
    await h.page('Page.navigate', { url: marked.base + '#/memory' });
    await h.until(`${settled} && document.querySelector('.mem-c3') && document.querySelector('.mem-c3')._mem3.probe().notes === 3`, 20000);
    await h.until(`!!document.querySelector('.mem-recent-list .mem-mark[data-author="North"]')`, 5000);
    const newestBefore = await E(`(() => { ${liveShapeOfSrc} return shapeOf('.mem-recent-list .mem-mark[data-author="North"]'); })()`);
    // Visit Table so rows are built and cached, then open a North note in Reader before editing config.json.
    await E(`[...document.querySelectorAll('.mem-seg-btn')].find((b) => b.textContent === 'Table').click()`);
    await h.until(`!!document.querySelector('.mem-table tr[data-id="${northId}"] .mem-mark[data-author="North"]')`, 5000);
    await E(`document.querySelector('.mem-table tr[data-id="${northId}"]').click()`);
    await h.until(
      `!!document.querySelector('.mem-reader .mem-chips .mem-mark[data-author="North"]') && !!document.querySelector('.mem-reader .mem-links .mem-mark[data-author="North"]')`,
      8000,
    );
    await sleep(200);
    const before = { ...(await readLiveNorthMarks(E)), newest: newestBefore };
    const wantBefore = 'triangle accent';
    const initialOk =
      before.filters === wantBefore &&
      before.newest === wantBefore &&
      before.table === wantBefore &&
      before.readerHeader === wantBefore &&
      before.readerRelated === wantBefore &&
      before.reader.length >= 2 &&
      before.reader.every((m) => m === wantBefore) &&
      before.map === wantBefore;
    h.check(
      'live authorMarks: initial triangle mark appears in Filters, Newest, Table, open Reader, and 3D map',
      initialOk,
      JSON.stringify(before),
    );
    await checkLiveMarksAfterConfigEdit(ctx, cfgPath, cfgObj);
  } finally {
    await h.stopChild(marked.child);
  }
}

async function checkLiveMarksAfterConfigEdit(ctx, cfgPath, cfgObj) {
  const { h, E } = ctx;
  writeFileSync(cfgPath, JSON.stringify(cfgObj('pentagon', 'pink'), null, 2));
  const wantAfter = 'pentagon pink';
  const updatedOpen = await h.until(liveOpenDomMatchesExpr(wantAfter), 12000);
  const afterOpen = await readLiveNorthMarks(E);
  // Close the Reader so Newest re-mounts with the reloaded marks.
  await E(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
  const updatedNewest = await h.until(
    `(() => { ${liveShapeOfSrc} return shapeOf('.mem-recent-list .mem-mark[data-author="North"]') === '${wantAfter}'; })()`,
    5000,
  );
  // Switch back to Map so its canvas redraws S.vis with the reloaded marks.
  await E(`[...document.querySelectorAll('.mem-seg-btn')].find((b) => b.textContent === 'Map').click()`);
  const updatedMap = await h.until(
    `Object.fromEntries(document.querySelector('.mem-c3')._mem3.marks().map((m) => [m.owner, m.shape + ' ' + m.tone])).North === '${wantAfter}'`,
    5000,
  );
  const afterClosed = await readLiveNorthMarks(E);
  h.check(
    'live authorMarks: changing config.json updates Filters, Newest, Table, open Reader, and 3D map without restarting',
    updatedOpen && updatedNewest && updatedMap,
    JSON.stringify({ afterOpen, newest: afterClosed.newest, map: afterClosed.map }),
  );
}

async function aRefreshReadsTheOpenNote(ctx) {
  const { h, E, clickSel, liveGraph, liveNote, graphFile, noteFile } = ctx;
  const openId = '20261220-live-rule-0001';
  const long = { ...liveNote, body: Array.from({ length: 60 }, (_, i) => 'Invented paragraph ' + i + ' of a long note.').join('\n\n') };
  let served = [...liveGraph.nodes];
  const change = async (id, patch, until) => {
    served = served.map((n) => (n.id === id ? { ...n, ...patch } : n));
    writeFileSync(graphFile, JSON.stringify({ ...liveGraph, nodes: served }));
    await sleep(3100); // the server reads the graph at most once in 3 s
    await clickSel('#tb-refresh');
    return h.until(until, 8000);
  };
  const cells = () =>
    E(
      `(() => { const tr = document.querySelector('.mem-table tr[data-id="${openId}"]'); return tr ? [...tr.cells].map((c) => c.textContent).concat(tr.querySelector('.mem-mark').dataset.author) : []; })()`,
    );
  const chips = () =>
    E(
      `Object.fromEntries([...document.querySelectorAll('.mem-reader .mem-chips .mem-chip')].map((c) => [c.querySelector('.mem-chip-k').textContent, c.querySelector('.mem-chip-v').textContent]))`,
    );
  await E(`location.hash = '#/memory/${openId}'`);
  await h.until(`!!document.querySelector('.mem-quote')`, 8000);
  await E(`[...document.querySelectorAll('.mem-seg-btn')].find((b) => b.textContent === 'Table').click()`);
  writeFileSync(noteFile, JSON.stringify({ ...long, saved_at: '2026-12-11T23:30:00Z' }));
  h.check(
    'live: a refresh reads the open note again',
    await change('20261218-live-lesson-0003', { title: 'A lesson renamed' }, `document.querySelectorAll('.mem-md p').length === 60`),
  );
  const asEvery = await E(`import('/app/util.js').then((u) => u.fullWhen('2026-12-11T23:30:00Z'))`),
    saved = (await chips()).Saved;
  h.check(
    'when a note was saved is written as every date is, in local time',
    saved === asEvery && /^1[12] Dec 2026 \d\d:\d\d$/.test(saved),
    JSON.stringify([saved, asEvery]),
  );
  Object.assign(ctx, { openId, long, change, cells, chips });
}

async function aRefreshElsewhere(ctx) {
  const { h, E, change } = ctx;
  const place = () => E(`[document.querySelector('.mem-reader').scrollTop, String(getSelection())]`);
  await E(
    `(() => { getSelection().selectAllChildren(document.querySelectorAll('.mem-md p')[12]); document.querySelector('.mem-reader').scrollTop = 300; })()`,
  );
  const placed = await place();
  await change(
    '20261218-live-lesson-0003',
    { title: 'A lesson renamed twice' },
    `document.querySelector('.mem-table').textContent.includes('renamed twice')`,
  );
  await sleep(500);
  const stayed = await place();
  h.check(
    'live: a refresh that changes another note keeps the reader scrolled and its text selected',
    placed[0] > 0 && placed[1].includes('paragraph 12') && JSON.stringify(stayed) === JSON.stringify(placed),
    JSON.stringify([placed, stayed]),
  );
}

async function aRefreshShowsTheNewState(ctx) {
  const { h, E, noteFile, openId, long, change, cells, chips } = ctx;
  const next = { owner: 'South', kind: 'result', date: '2026-12-11', status: 'expired' };
  writeFileSync(noteFile, JSON.stringify({ ...long, ...next }));
  await change(openId, next, `/Expired/.test((document.querySelector('.mem-reader .mem-banner.is-warn') || {}).textContent || '')`);
  const row = await cells(),
    said = await chips();
  h.check(
    'live: the table row shows the new owner, mark, kind, date and status',
    row[1] === 'Result' && row[3] === 'South' && row[4] === '11 Dec 2026' && row[6] === 'expired' && row[row.length - 1] === 'South',
    JSON.stringify(row),
  );
  const head = await E(
    `[document.querySelector('.mem-r-kind > span').textContent, document.querySelector('.mem-banner.is-warn').textContent]`,
  );
  h.check(
    'live: the open reader shows the new owner, kind, date and status',
    said.Owner === 'South' &&
      head[0] === 'Result' &&
      said.Date === '11 Dec 2026' &&
      head[1].startsWith('Expired') &&
      !('Status' in said) &&
      (await E(`document.querySelector('.mem-reader .mem-chips .mem-mark').dataset.author`)) === 'South',
    JSON.stringify([said, head]),
  );
}

async function liveWithoutAsys(ctx) {
  const { h, E, bin, themeName, text, liveCfg } = ctx;
  const off = await h.serve(bin, ['-config', liveCfg({}), '-no-containers']);
  await h.page('Page.navigate', { url: off.base + '#/memory' });
  h.check(
    'live without work.asys: a clear empty state that says only that the notes are not connected, and nothing invented',
    (await h.until(`document.querySelector('.mem-state-card') && !document.querySelector('.mem-state').hidden`, 20000)) &&
      (await text('.mem-state-card')).includes('not connected') &&
      !(await E(`!!(document.querySelector('.mem-c3') && document.querySelector('.mem-c3')._mem3.probe().notes)`)),
  );
  const memSad = await h.sadSlimes('.mem-state-card');
  h.check('the Memory page without notes draws the sad slime, at rest, under the pointer and after a click', memSad.ok, memSad.detail);
  await h.shot(`memory-notconnected-${themeName}-1512x982`);
}

async function aFailingAsys(ctx) {
  const { h, E, bin, dir, liveCfg } = ctx;
  const failing = path.join(dir, 'asys-fail');
  writeFileSync(failing, '#!/bin/sh\necho "REFUSED: the store has a remote" >&2\nexit 2\n');
  chmodSync(failing, 0o755);
  const bad = await h.serve(bin, ['-config', liveCfg({ asys: { bin: failing } }), '-no-containers']);
  await h.page('Page.navigate', { url: bad.base + '#/memory' });
  await h.until(`!!document.querySelector('.mem-state .is-lost')`, 20000);
  const refused = await E(`(document.querySelector('.mem-state .is-lost')?.innerText || '').replace(/\\s+/g, ' ').trim()`);
  h.check(
    'live with a failing asys: the page says what was refused, in one line, with Try again and no status code',
    refused === 'The notes could not be read The agent system exited: REFUSED: the store has a remote Try again',
    refused,
  );
  h.check(
    'still no console error beyond the expected 502 of the failing asys',
    h.problems.every((p) => /502|503|Failed to load resource/.test(p)),
    JSON.stringify(h.problems.slice(0, 3)),
  );
}

// The demo setup matching internal/config's studio example, paired with a synthetic theme pack
// so the Slimes look and sad-slime empty states are active without bundled slime art.
function studioConfig(themeDir) {
  const bot = (id, name, project, role, description) => ({
    id,
    name,
    parent: 'coordinator',
    project,
    role,
    description,
    model: 'Medium model, medium effort',
  });
  return {
    version: 1,
    source: { kind: 'demo', seed: 5 },
    theme: { dir: themeDir },
    teams: [{ key: 'studio', label: 'Studio', color: '#c4a7e7' }],
    projects: [
      { key: 'orchard', label: 'Orchard', about: 'fruit stand app', color: '#4fd1c5' },
      { key: 'atlas', label: 'Atlas', about: 'map tiles', color: '#f6a560' },
      { key: 'quill', label: 'Quill', about: 'recipe notes', color: '#db61a2' },
    ],
    bots: [
      {
        id: 'coordinator',
        name: 'Coordinator',
        role: 'coordinator',
        team: 'studio',
        description: 'Hands every request to the right project.',
        model: 'Large model, high effort',
      },
      bot('pippin', 'Pippin', 'orchard', 'builder', "Builds the stand's order pages."),
      bot('russet', 'Russet', 'orchard', 'builder', "Builds the stand's stock list."),
      bot('bramley', 'Bramley', 'orchard', 'reviewer', 'Reviews every change to the stand.'),
      bot('mercator', 'Mercator', 'atlas', 'builder', 'Draws the map tiles.'),
      bot('lambert', 'Lambert', 'atlas', 'reviewer', 'Checks the tiles before they ship.'),
      bot('inkwell', 'Inkwell', 'quill', 'builder', 'Writes and files the recipe notes.'),
    ],
  };
}

// The demo served, the browser on it and what was read of its notes.
async function openTheDemo(ctx) {
  const { h } = ctx;
  const E = (x) => h.evaluate(x);
  const bin = h.build();
  const synthDir = writeSynthPack(path.join(h.work, 'synth-theme'));
  const demoCfg = h.writeConfig('memory-demo', studioConfig(synthDir));
  const requests = [];
  const msgHook = (msg) => {
    if (msg.method === 'Network.requestWillBeSent') requests.push(msg.params.request.url);
  };
  const themeName = h.opts.theme || 'dark';

  const srv = await h.serve(bin, ['-config', demoCfg, '-no-containers']);
  const api = async (p) => (await fetch(srv.base + 'api/v3/memory/' + p)).json();
  const graph = await api('graph');
  const notes = graph.nodes;
  const byTitle = (t) => notes.find((n) => n.title.startsWith(t));
  await h.browser({ ready: false, onMessage: msgHook, ignoreLog: (t) => t.includes('20200101-nothing-0000') });
  await h.page('Network.enable');
  await h.page('Page.addScriptToEvaluateOnNewDocument', { source: LISTENED });
  await h.viewport(1512, 982);
  const settled = `!document.documentElement.hasAttribute('data-veil')`;
  const mapReady = `${settled} && document.body.dataset.section === 'memory' && !!document.querySelector('.mem-c3') && document.querySelector('.mem-c3')._mem3.probe().notes > 0`;
  Object.assign(ctx, { E, bin, synthDir, demoCfg, requests, themeName, srv, api, graph, notes, byTitle, settled, mapReady });
}

// What the steps do to the page and read of it.
function addPageTools(ctx) {
  const { h, E } = ctx;
  const sel = (q) => JSON.stringify(q);
  const count = (q) => E(`document.querySelectorAll(${sel(q)}).length`);
  const text = (q) => E(`(document.querySelector(${sel(q)}) || {}).textContent || ''`);
  const selectedId = () => E(`document.querySelector('.mem-c3')._mem3.probe().selected`);
  const shown = () => E(`document.querySelector('.mem-c3')._mem3.probe().shown`);
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const nodeXY = async (id) => {
    const p = await E(`document.querySelector('.mem-c3')._mem3.nodeScreenRect(${JSON.stringify(id)})`);
    return p ? [p.x, p.y] : null;
  };
  const inView = (xy) =>
    E(
      `(() => { const r = document.querySelector('.mem-c3-canvas').getBoundingClientRect(); return ${xy[0]} > r.left + 20 && ${xy[0]} < r.right - 20 && ${xy[1]} > r.top + 20 && ${xy[1]} < r.bottom - 20; })()`,
    );
  // a mark is clicked once it is drawn
  const drawn = () => h.until(`document.querySelector('.mem-c3')._mem3.probe().idle`, 8000);
  const click = async (id) => {
    await drawn();
    let xy = await nodeXY(id);
    if (!(await inView(xy))) {
      await h.click(...(await h.center('.mem-ctl[aria-label^="Fit"]')));
      await sleep(600);
      xy = await nodeXY(id);
    }
    await h.click(/** @type {number[]} */ (xy)[0], /** @type {number[]} */ (xy)[1]);
    // two marks one point cannot tell apart open the list of both: the note is taken from it
    await sleep(150);
    const listed = `.mem-pile:not([hidden]) .mem-pile-note[data-id="${id}"]`;
    if (await E(`!!document.querySelector(${JSON.stringify(listed)})`)) await h.click(...(await h.center(listed)));
  };
  const clickSel = async (q) => {
    await E(`document.querySelector(${sel(q)}).scrollIntoView({ block: 'center' })`);
    await h.click(...(await h.center(q)));
  };
  const readerHas = (s) => E(`document.querySelector('.mem-reader').textContent.includes(${JSON.stringify(s)})`);

  // Leaving the page from the full view.
  const fullAway = (/** @type {string} */ hash) =>
    checkFullscreenAway(h, E, sleep, { name: 'Memory map', hash, rootSel: '.mem-c3', btnSel: '.mem-c3 .mem-ctl[data-fullscreen]' });
  Object.assign(ctx, { sel, count, text, selectedId, shown, same, nodeXY, click, clickSel, readerHas, fullAway });
}

async function theMapAndItsFilters(ctx) {
  await theFirstVisit(ctx);
  await theRailAndTheHeader(ctx);
  await theMapOfTheNotes(ctx);
  await theLinksOfTheMap(ctx);
  await theDayTurns(ctx);
  await theShapesOfTheAuthors(ctx);
  await theEmptyReaderAndTheHeads(ctx);
  await aFacetFiltersTheMap(ctx);
  await filtersThatLeaveNothing(ctx);
  await theDateAndTaskFilters(ctx);
}

async function theSearchAndTheReader(ctx) {
  await theSearchField(ctx);
  await theOpenResults(ctx);
  await aResultChosen(ctx);
  await aSearchWithNoMatch(ctx);
  await theSearchByMeaning(ctx);
  await aClickedNote(ctx);
  await theHeadOfTheNote(ctx);
  await theLinksInTheNote(ctx);
  await theTaskAndTheOwnersWords(ctx);
  await theChainOfANote(ctx);
  await linksRefreshAndRaw(ctx);
  await theCameraUnderClicks(ctx);
  await theKeyboardWalk(ctx);
  await escapeClosesTheNote(ctx);
  await backToTheNoteBefore(ctx);
  await aTickAndAFullView(ctx);
  await tooltipsAndAnotherPage(ctx);
  await theTableAndTheHiddenReader(ctx);
  await theFocusOutline(ctx);
}

async function theTurnedMapAndTheNarrowPage(ctx) {
  await turnZoomAndFit(ctx);
  await theFloorNames(ctx);
  await aLinkInASentence(ctx);
  await theSavedTime(ctx);
  await thePlateAtTheEdges(ctx);
  await aNarrowPage(ctx);
  await aNoteOnANarrowPage(ctx);
  await thePanelsAnswerAPerson(ctx);
  await theReaderOverTheMap(ctx);
  await theNewestInANarrowReader(ctx);
  await theNewestOnTwoLines(ctx);
  await theTitlesOnACoveredMap(ctx);
  await theOpenNoteStaysInSight(ctx);
}

async function theTableView(ctx) {
  await theTableOfTheNotes(ctx);
  await sortingAndOpeningRows(ctx);
  await theUnsignedCells(ctx);
  await theSortOfAStatusNobodyKnows(ctx);
  await theFittedColumns(ctx);
  await aLongNamespace(ctx);
  await theLeastRoom(ctx);
  await theSortedColumnStays(ctx);
  await backOnTheMap(ctx);
}

async function theAddressesAndWhatIsAway(ctx) {
  await theAddresses(ctx);
  await aHostileNote(ctx);
  await theSizesLightAndDark(ctx);
  await theAuditAndTheRequests(ctx);
  await whileTheServerIsAway(ctx);
}

async function theLiveSetUp(ctx) {
  inventLiveNotes(ctx);
  await theLiveMap(ctx);
  await aLiveNoteRead(ctx);
  await aLiveSearch(ctx);
  await theAuthorsKeepTheirLook(ctx);
  await aRefreshReadsTheOpenNote(ctx);
  await aRefreshElsewhere(ctx);
  await aRefreshShowsTheNewState(ctx);
  await liveWithoutAsys(ctx);
  await aFailingAsys(ctx);
  await authorAliasesMigrateInPlace(ctx);
  await authorMarksPinSvgAndMap(ctx);
  await authorMarksLiveRefresh(ctx);
}

Harness.main(async (h) => {
  const ctx = { h };
  await openTheDemo(ctx);
  addPageTools(ctx);
  // Leaving the page from the full view, alone: --only full.
  const { srv, mapReady, byTitle, fullAway } = ctx;
  if (h.opts.only === 'full') {
    await h.page('Page.navigate', { url: srv.base + '#/memory' });
    await h.until(mapReady, 20000);
    await fullAway('#/memory');
    return fullAway('#/memory/' + byTitle('Weekly budget alerts at 80').id);
  }
  // The connections between the notes, alone: --only links.
  if (h.opts.only === 'links') return theLinksOfTheMap(ctx);
  await theMapAndItsFilters(ctx);
  await theSearchAndTheReader(ctx);
  await theTurnedMapAndTheNarrowPage(ctx);
  await theTableView(ctx);
  await theAddressesAndWhatIsAway(ctx);
  await theLiveSetUp(ctx);
});
