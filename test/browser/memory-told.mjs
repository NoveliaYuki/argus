#!/usr/bin/env node
// Headless browser checks of what the Memory map tells under a resting pointer
// while the map moves, on INVENTED notes: no frame reads layout while a note is
// told, the plate names what a click would take or goes, and what lies over the
// map takes it away. It also prints the draw time per frame of a turn by keys, a
// zoom and Fit. No check of what is told draws a frame before it reads.
//
//   node test/browser/memory-told.mjs [--out DIR] [--chrome PATH] [--theme light]

import { writeFileSync, mkdirSync, chmodSync } from 'node:fs';
import { loadavg } from 'node:os';
import path from 'node:path';
import { Harness, sleep } from './lib/harness.mjs';

const M = `document.querySelector('.mem-c3')._mem3`;

// Invented notes of five kinds and three shelves over forty days, by nine owners.
function invented(count) {
  let s = 11;
  const rnd = (n) => (s = (s * 16807) % 2147483647) % n;
  const kinds = ['decision', 'lesson', 'result', 'artefact', 'state'];
  const owners = ['Alder', 'Birch', 'Cedar', 'Dogwood', 'Elm', 'Fir', 'Gum', 'Hazel', 'Ivy'];
  return Array.from({ length: count }, (_, i) => ({
    id: 'invented-' + String(i).padStart(4, '0'),
    title: 'Invented note ' + i,
    kind: kinds[rnd(5)],
    namespace: 'common/policy',
    owner: owners[rnd(owners.length)],
    date: new Date(Date.UTC(2026, 10, 1) + rnd(40) * 86400000).toISOString().slice(0, 10),
    confidence: ['measured', 'estimated', 'unsourced'][rnd(3)],
    status: 'active',
    excerpt: 'Invented.',
  }));
}

async function openTheMap(ctx) {
  const { h, E, notes } = ctx;
  const bin = h.build();
  const dir = h.tempDir('memory-told');
  const data = path.join(dir, 'graph.json'),
    asys = path.join(dir, 'asys'),
    bots = path.join(dir, 'bots');
  writeFileSync(
    data,
    JSON.stringify({
      schema: 1,
      generated_at: new Date().toISOString(),
      namespaces: [{ name: 'common/policy', count: notes.length }],
      nodes: notes,
      edges: [],
    }),
  );
  writeFileSync(asys, `#!/bin/sh\ncat '${data}'\n`);
  chmodSync(asys, 0o755);
  mkdirSync(bots, { recursive: true });
  const cfg = h.writeConfig('told', {
    version: 1,
    source: { orcaCommand: path.join(dir, 'no-such-orca'), botsDir: bots },
    bots: [{ id: 'a', name: 'A' }],
    work: { asys: { bin: asys } },
  });
  const srv = await h.serve(bin, ['-config', cfg, '-no-containers']);
  // the invented notes have no page of their own: the reader that opens one is answered with an error
  await h.browser({ ready: false, ignoreLog: (line) => line.includes('/api/v3/memory/note/') });
  await h.viewport(1440, 900);
  await h.page('Page.navigate', { url: srv.base + '#/memory' });
  h.check(
    `the map holds ${notes.length} invented notes`,
    await h.until(
      `!document.documentElement.hasAttribute('data-veil') && !!document.querySelector('.mem-c3') && ${M}.probe().notes === ${notes.length}`,
      30000,
    ),
  );
  await sleep(800);
  await E(COUNTER);
}

// Counts what a frame of the map reads of the layout: every read made in an animation frame that drew the map and began
// with a note told. With it the draw time of those frames.
const COUNTER = `(() => {
  const t = (window.__told = { in: false, now: 0, frames: 0, reads: 0, first: '', ms: [] });
  const note = () => { if (!t.in) return; t.now++; if (!t.first) t.first = new Error().stack.split('\\n').slice(2, 6).join(' | '); };
  const method = (o, name) => { const own = o[name]; o[name] = function (...args) { note(); return own.apply(this, args); }; };
  const getter = (o, name) => { const d = Object.getOwnPropertyDescriptor(o, name); if (!d) return; Object.defineProperty(o, name, { ...d, get() { note(); return d.get.call(this); } }); };
  method(window, 'getComputedStyle');
  for (const n of ['getBoundingClientRect', 'getClientRects']) method(Element.prototype, n);
  for (const n of ['elementFromPoint', 'elementsFromPoint']) method(Document.prototype, n);
  for (const n of ['clientWidth', 'clientHeight', 'clientLeft', 'clientTop', 'scrollWidth', 'scrollHeight', 'scrollLeft', 'scrollTop']) getter(Element.prototype, n);
  for (const n of ['offsetWidth', 'offsetHeight', 'offsetLeft', 'offsetTop', 'offsetParent', 'innerText']) getter(HTMLElement.prototype, n);
  const raf = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (f) => raf((now) => {
    const p = ${M}.probe(), told = p.hover !== null, frames = p.frames;
    t.in = told; t.now = 0;
    try { f(now); } finally {
      t.in = false;
      const q = ${M}.probe();
      if (told && q.frames > frames) { t.frames++; t.reads += t.now; t.ms.push(q.lastMs); }
    }
  });
})()`;

const take = (E) =>
  E(`(() => { const t = window.__told, r = { frames: t.frames, reads: t.reads, first: t.first, ms: t.ms.slice() };
    Object.assign(t, { frames: 0, reads: 0, first: '', ms: [] }); return r; })()`);

// Where the note's mark stands now, in the window.
const spotOf = (id) =>
  `(() => { const r = document.querySelector('.mem-c3-canvas').getBoundingClientRect(), m = ${M}.marks().find((q) => q.id === ${JSON.stringify(id)}); return m ? [r.left + m.x, r.top + m.y] : null; })()`;

// The note whose mark the keys' turns and zooms move least from under a pointer that rests on it.
const STEADIEST = `(() => { const m = ${M}, at = () => new Map(m.marks().map((q) => [q.id, q]));
  m.fit(false); m.redraw(); const home = at(), far = new Map();
  for (const move of [() => m.orbit(0.14, 0), () => m.orbit(-0.14, 0), () => m.orbit(0, 0.1), () => m.orbit(0, -0.1), () => m.zoomBy(1.3), () => m.zoomBy(1 / 1.3)]) {
    m.fit(false); move(); m.redraw(); const now = at();
    for (const [id, q] of home) { const n = now.get(id); far.set(id, Math.max(far.get(id) || 0, n ? Math.hypot(n.x - q.x, n.y - q.y) / (q.r + 3) : 1e9)); } }
  m.fit(false); m.redraw();
  // of those, one the pointer on its middle is on: no nearer mark over it
  const list = m.marks();
  return [...far].sort((a, b) => a[1] - b[1]).map(([id]) => id).find((id) => { const q = list.find((o) => o.id === id);
    return list.every((o) => o === q || o.id === id || Math.hypot(o.x - q.x, o.y - q.y) > o.r + q.r); }); })()`;

// Rests the pointer on the note's mark, telling it anew if a move took it away.
async function restOn(ctx, id) {
  const { h, E } = ctx;
  const at = await E(spotOf(id));
  await h.move(at[0] + 1, at[1], 1);
  await h.move(at[0], at[1], 1);
  await sleep(60);
  return at;
}

const spread = (ms) => {
  const s = ms.slice().sort((a, b) => a - b),
    q = (p) => (s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))].toFixed(2) : '-');
  return `${s.length} frames, draw ms mean ${s.length ? (s.reduce((a, b) => a + b, 0) / s.length).toFixed(2) : '-'}, median ${q(0.5)}, p95 ${q(0.95)}, worst ${q(1)}`;
};

// The reads and times of several takes, summed.
const none = () => ({ frames: 0, reads: 0, first: '', ms: /** @type {number[]} */ ([]) });
function add(all, one) {
  all.frames += one.frames;
  all.reads += one.reads;
  all.first ||= one.first;
  all.ms.push(...one.ms);
}

async function byTheWheel(ctx, id) {
  const { h, E } = ctx;
  await E(`${M}.fit(false)`);
  await sleep(200);
  const at = await restOn(ctx, id);
  await take(E);
  for (let i = 0; i < 40; i++) {
    await h.page('Input.dispatchMouseEvent', { type: 'mouseWheel', x: at[0], y: at[1], deltaX: 0, deltaY: i % 2 ? 6 : -6 });
    await sleep(30);
  }
  await sleep(200);
  return take(E);
}

async function byFit(ctx, id) {
  const { h, E } = ctx;
  const all = none();
  await E(`document.querySelector('.mem-c3').focus()`);
  for (let i = 0; i < 3; i++) {
    await E(`(${M}.fit(false), ${M}.zoomBy(1.02))`);
    await sleep(150);
    await restOn(ctx, id);
    await take(E);
    await h.key('f');
    await sleep(600);
    add(all, await take(E));
  }
  return all;
}

async function byTheKeys(ctx, id, keys) {
  const { h, E } = ctx;
  const all = none();
  await E(`document.querySelector('.mem-c3').focus()`);
  for (let i = 0; i < 24; i++) {
    await E(`${M}.fit(false)`);
    await sleep(60);
    await restOn(ctx, id);
    await take(E);
    const [key, shift] = keys[i % keys.length];
    await h.key(key, { shift });
    await sleep(80);
    add(all, await take(E));
  }
  return all;
}

async function noFrameReadsLayout(ctx) {
  const { h, E } = ctx;
  const id = await E(STEADIEST);
  const wheel = await byTheWheel(ctx, id);
  const turn = await byTheKeys(ctx, id, [
    ['ArrowLeft', true],
    ['ArrowRight', true],
    ['ArrowUp', true],
    ['ArrowDown', true],
  ]);
  const zoom = await byTheKeys(ctx, id, [
    ['+', false],
    ['-', false],
  ]);
  const fit = await byFit(ctx, id);
  const ways = { wheel, 'turn by keys': turn, 'zoom by keys': zoom, Fit: fit };
  const load = loadavg()[0].toFixed(1);
  const lines = Object.entries(ways).map(([way, r]) => `${way}: ${spread(r.ms)}; layout reads ${r.reads} (load ${load})`);
  for (const line of lines) console.log(line);
  const sum = Object.values(ways).reduce((a, r) => ({ frames: a.frames + r.frames, reads: a.reads + r.reads }), { frames: 0, reads: 0 });
  h.check(
    'no frame reads layout while a note is told: the wheel, the keys and Fit',
    Object.values(ways).every((r) => r.frames >= 10 && r.reads === 0) && sum.frames >= 60,
    JSON.stringify({ ...sum, first: Object.values(ways).find((r) => r.first)?.first }),
  );
  if (h.opts.out) {
    mkdirSync(h.opts.out, { recursive: true });
    writeFileSync(path.join(h.opts.out, 'told-numbers.txt'), lines.join('\n') + '\n');
  }
}

// What the pointer is told, read without drawing: a page that asked for no frame for it shows the old.
const TOLD = `(() => { const p = ${M}.probe(), t = document.querySelector('.mem-c3 .mem-tip');
  return { said: p.said ? p.said.words : null, hover: p.hover, hand: document.querySelector('.mem-c3-canvas').style.cursor,
    heard: t.hidden ? '' : [...t.children].map((n) => n.textContent).join('|'), seen: !t.hidden && !t.classList.contains('is-unseen') }; })()`;
const isTold = (r) => !!r.said && r.hover !== null && r.hand === 'pointer' && !!r.heard;
const isUntold = (r) => !r.said && r.hover === null && !r.hand && !r.heard;
const told = async (ctx) => {
  await sleep(250);
  return ctx.E(TOLD);
};

const YESTERDAY = new Date(Date.now() - new Date().getTimezoneOffset() * 60000 - 86400000).toISOString().slice(0, 10);
/** Invented notes of one cell, and so one crowd. */
const crowd = (count) =>
  Array.from({ length: count }, (_, i) => ({
    id: 'invented-crowd-' + String(i).padStart(3, '0'),
    title: 'Invented crowded note ' + i,
    kind: 'lesson',
    namespace: 'common/policy',
    owner: 'Alder',
    date: YESTERDAY,
    confidence: 'estimated',
    status: 'active',
    excerpt: 'Invented.',
  }));
const CROWD_AT = `(() => { const r = document.querySelector('.mem-c3-canvas').getBoundingClientRect(), m = ${M}.marks().find((q) => q.crowd); return [r.left + m.x, r.top + m.y]; })()`;

// These notes on the map, at the fit, the pointer away.
async function put(ctx, notes, edges = []) {
  const { h, E } = ctx;
  await h.move(5, 5, 1);
  await E(`(${M}.setData(${JSON.stringify(notes)}, ${JSON.stringify(edges)}), ${M}.fit(false))`);
  await sleep(250);
}
// Rests the pointer on the crowd mark of these notes.
async function onTheCrowd(ctx, notes) {
  await put(ctx, notes);
  const at = await ctx.E(CROWD_AT);
  await ctx.h.move(at[0], at[1], 3);
  return at;
}

// A mark, and a small turn that brings another over its middle while its own is still just there.
const TURN_OVER = `(() => { const m = ${M}, at = (yaw) => { m.fit(false); m.orbit(yaw, 0); m.redraw(); return m.marks(); },
  far = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  for (const base of [0, 0.5, 1, -0.5, -1, 1.5, -1.5]) {
    const home = at(base), alone = home.filter((a) => !a.crowd && home.every((q) => q === a || q.id === a.id || far(q, a) > q.r + 3));
    for (let k = 1; k <= 40; k++) for (const turn of [0.004 * k, -0.004 * k]) {
      const now = at(base + turn);
      for (const a of alone) {
        const moved = now.find((q) => q.id === a.id), off = moved ? far(moved, a) : 0;
        if (off < 1.5 || off > 0.8 * a.r) continue;
        const over = now.find((q) => q.id !== a.id && !q.crowd && far(q, a) < Math.min(off - 1, 0.35 * q.r));
        if (over) return { base, turn, id: a.id, over: over.id };
      }
    }
  }
  return null; })()`;

async function anotherMarkComesOver(ctx) {
  const { h, E } = ctx;
  await put(ctx, ctx.notes);
  const found = await E(TURN_OVER);
  if (!found) return h.check('a turn that brings another mark over the told one is found', false);
  await E(`(${M}.fit(false), ${M}.orbit(${found.base}, 0))`);
  await sleep(200);
  await restOn(ctx, found.id);
  const before = await told(ctx);
  await E(`${M}.orbit(${found.turn}, 0)`);
  const after = await told(ctx);
  h.check(
    'what the pointer was told goes as a turn brings another mark over it, which a click would take',
    before.hover === found.id && isTold(before) && isUntold(after),
    JSON.stringify({ found, before, after }),
  );
}

async function theCrowdGoesOn(ctx) {
  const { E, h } = ctx;
  const notes = crowd(23);
  await onTheCrowd(ctx, notes);
  const first = await told(ctx);
  const others = notes.map((n) => n.id).filter((id) => id !== first.hover);
  const without = async (gone) => {
    await E(`${M}.setVisible(new Set(${JSON.stringify(notes.map((n) => n.id).filter((id) => !gone.includes(id)))}))`);
    return told(ctx);
  };
  const fewer = await without(others.slice(0, 3));
  const left = await without([first.hover, ...others.slice(0, 6)]);
  await E(`${M}.setVisible(null)`);
  const back = await told(ctx);
  await E(`${M}.setData(${JSON.stringify(notes.filter((n) => n.id !== back.hover))}, [])`);
  const reloaded = await told(ctx);
  const says = (r, n) => isTold(r) && r.said === `${n} notes here` && r.heard.startsWith(`${n} notes here|`);
  h.check(
    'the plate and the unseen words of a crowd are renewed as its count changes under a resting pointer',
    says(first, 23) && says(fewer, 20) && fewer.hover === first.hover,
    JSON.stringify({ first, fewer }),
  );
  h.check(
    'and go on to a member that is left as a filter or a reload takes the one that was told',
    says(left, 16) && left.hover !== first.hover && says(back, 23) && says(reloaded, 22) && reloaded.hover !== back.hover,
    JSON.stringify({ left, back, reloaded }),
  );
}

async function aNewSizeForgets(ctx) {
  const { h } = ctx;
  await onTheCrowd(ctx, crowd(23));
  const before = await told(ctx);
  await h.viewport(1440, 899); // the mark stays all but where it was
  const after = await told(ctx);
  await h.viewport(1440, 900);
  await sleep(500);
  h.check(
    'a new size of the map takes away what the pointer was told',
    isTold(before) && isUntold(after),
    JSON.stringify({ before, after }),
  );
}

// The pointer leaves the map from the mark it rests on, in one step: a move over the bare map would take the hand back.
async function thePointerLeavesTheMap(ctx) {
  const { h, E } = ctx;
  await put(ctx, ctx.notes);
  const id = await E(STEADIEST);
  await restOn(ctx, id);
  const before = await told(ctx);
  const off = await E(`!document.elementFromPoint(5, 5).closest('.mem-c3')`);
  await h.move(5, 5, 1);
  const after = await told(ctx);
  h.check(
    'what the pointer was told goes, with its hand, as it leaves the map',
    off && before.hover === id && isTold(before) && isUntold(after),
    JSON.stringify({ off, before, after }),
  );
}

async function aMapLeftWithNoNotes(ctx) {
  const { h, E } = ctx;
  const at = await onTheCrowd(ctx, crowd(23));
  const before = await told(ctx);
  await E(`${M}.setData([], [])`);
  const emptied = await told(ctx);
  await h.move(at[0] + 2, at[1], 1);
  const moved = await told(ctx);
  h.check(
    'a map left with no notes has no plate, no hand and no unseen words, also as the pointer moves on it',
    isTold(before) && isUntold(emptied) && isUntold(moved),
    JSON.stringify({ before, emptied, moved }),
  );
}

// Three notes on the map, the first chosen, the pointer on the third and then the keys walking: whose tip is which.
async function theKeysBesideThePointer(ctx) {
  const { h, E } = ctx;
  const notes = ['lesson', 'decision', 'state'].map((kind, i) => ({ ...crowd(3)[i], kind }));
  const [chosen, related, pointed] = notes.map((n) => n.id);
  await put(ctx, notes, [{ from: chosen, to: related, type: 'supersedes' }]);
  await E(`(${M}.select(${JSON.stringify(chosen)}), document.querySelector('.mem-c3').focus())`);
  await restOn(ctx, pointed);
  const before = await told(ctx);
  await h.key('ArrowRight');
  const walked = await told(ctx);
  return { notes, chosen, related, pointed, before, walked };
}
// Is the pointer told nothing, and does the tip the keys showed still say what it said?
const onlyTheKeys = (walked, after) => after.hover === null && !after.hand && after.seen && after.heard === walked.heard;

async function theKeysTipStays(ctx) {
  const { E } = ctx;
  const { notes, chosen, related, pointed, before, walked } = await theKeysBesideThePointer(ctx);
  await E(`${M}.setVisible(new Set(${JSON.stringify([chosen, related])}))`);
  const after = await told(ctx);
  await E(`(${M}.setVisible(null), ${M}.select(null))`);
  ctx.h.check(
    "the pointer's mark going leaves the tip of the keys, which is seen",
    before.hover === pointed && walked.seen && walked.heard.startsWith(notes[1].title) && onlyTheKeys(walked, after),
    JSON.stringify({ before, walked, after }),
  );
}

async function theKeysTipStaysAtANewSize(ctx) {
  const { h, E } = ctx;
  const { pointed, walked } = await theKeysBesideThePointer(ctx);
  await h.viewport(1440, 899);
  const resized = await told(ctx);
  await h.viewport(1440, 900);
  await sleep(500);
  await E(`${M}.select(null)`);
  ctx.h.check(
    'nor does a new size of the map take the tip of the keys away',
    walked.hover === pointed && walked.seen && onlyTheKeys(walked, resized),
    JSON.stringify({ walked, resized }),
  );
}

async function aMapLeftWithNoNotesUnderTheKeys(ctx) {
  const { h, E } = ctx;
  const { walked } = await theKeysBesideThePointer(ctx);
  const stood = await E(`${M}.probe().cursor`);
  await E(`${M}.setData([], [])`);
  const emptied = await told(ctx);
  const cursor = await E(`${M}.probe().cursor`);
  h.check(
    'nor do the cursor and the tip of the keys stay on a map left with no notes',
    !!stood && walked.seen && cursor === null && isUntold(emptied),
    JSON.stringify({ stood, walked, cursor, emptied }),
  );
}

// A view in which a mark lies under the buttons.
const UNDER_BUTTONS = `(() => { const m = ${M}, c = document.querySelector('.mem-c3-canvas').getBoundingClientRect(),
  b = document.querySelector('.mem-c3 .mem-controls').getBoundingClientRect();
  for (let step = 0; step < 24; step++) for (const tilt of [0, 0.4, 0.8, -0.3]) for (let k = 0; k < 24; k++) {
    m.fit(false); m.zoomBy(1.2 + step * 0.09); m.orbit((k * Math.PI) / 12, tilt); m.redraw();
    const q = m.marks().find((o) => c.left + o.x > b.left + 2 && c.left + o.x < b.right - 2 && c.top + o.y > b.top + 2 && c.top + o.y < b.bottom - 2);
    if (q) return [c.left + q.x, c.top + q.y];
  }
  return null; })()`;
// A mark that lies under the open list of the notes at a place.
const UNDER_LIST = `(() => { const c = document.querySelector('.mem-c3-canvas').getBoundingClientRect(), b = document.querySelector('.mem-pile:not([hidden])').getBoundingClientRect();
  const q = ${M}.marks().find((o) => c.left + o.x > b.left + 4 && c.left + o.x < b.right - 4 && c.top + o.y > b.top + 4 && c.top + o.y < b.bottom - 4);
  return q ? [c.left + q.x, c.top + q.y] : null; })()`;

// A real pointer does not reach the canvas where the buttons or the list lie over it: the browser gives it to them. The
// frame's own rule is asked with a move sent to the canvas.
async function whatLiesOverTheMap(ctx) {
  const { h, E } = ctx;
  const send = (at) =>
    E(
      `void document.querySelector('.mem-c3-canvas').dispatchEvent(new PointerEvent('pointermove', { clientX: ${at[0]}, clientY: ${at[1]}, pointerType: 'mouse' }))`,
    );
  await put(ctx, ctx.notes);
  const button = await E(UNDER_BUTTONS);
  if (button) await send(button);
  const buttons = await told(ctx);
  h.check('a note under the buttons is not told', !!button && isUntold(buttons), JSON.stringify({ button, buttons }));
  await put(ctx, [...ctx.notes, ...crowd(23)]);
  await h.click(...(await E(CROWD_AT)));
  await sleep(150);
  const under = await E(UNDER_LIST);
  if (under) await send(under);
  const list = await told(ctx);
  h.check('nor one under the open list of the notes at a place', !!under && isUntold(list), JSON.stringify({ under, list }));
  await h.key('Escape');
  // or the two checks above would pass with an event that told nothing at all; with the pointer itself off the map
  await h.move(5, 5, 1);
  if (under) await send(under);
  const open = await told(ctx);
  h.check('the same event sent where nothing covers the mark is told', !!under && isTold(open), JSON.stringify({ under, open }));
}

// The reader closed beside the map lies over it as it opens: a note is chosen by the keys while the pointer rests where
// the reader comes.
async function theReaderOpensOverThePointer(ctx) {
  const { h, E } = ctx;
  await h.move(5, 5, 1);
  await E(`document.querySelector('.mem-sidebar-btn.mem-hide').click()`);
  await sleep(600);
  const [chosen, related] = ctx.notes.map((n) => n.id);
  await put(ctx, ctx.notes, [{ from: chosen, to: related, type: 'supersedes' }]);
  await E(`(${M}.select(${JSON.stringify(chosen)}), document.querySelector('.mem-c3').focus())`);
  const right = await E(
    `${M}.marks().filter((q) => q.id !== ${JSON.stringify(chosen)} && q.id !== ${JSON.stringify(related)}).sort((a, b) => b.x - a.x)[0].id`,
  );
  const at = await restOn(ctx, right);
  const before = await told(ctx);
  await h.key('ArrowRight');
  await h.key('Enter');
  await sleep(800);
  const after = await E(TOLD);
  const over = await E(`!!document.elementFromPoint(${at[0]}, ${at[1]}).closest('.mem-side')`);
  h.check(
    'what the pointer was told goes as a note chosen by the keys opens the reader over it',
    before.hover !== null && before.hand === 'pointer' && over && isUntold(after),
    JSON.stringify({ before, over, after }),
  );
}

Harness.main(async (h) => {
  const ctx = { h, E: (x) => h.evaluate(x), notes: invented(200) };
  await openTheMap(ctx);
  await noFrameReadsLayout(ctx);
  await anotherMarkComesOver(ctx);
  await theCrowdGoesOn(ctx);
  await aNewSizeForgets(ctx);
  await thePointerLeavesTheMap(ctx);
  await aMapLeftWithNoNotes(ctx);
  await theKeysTipStays(ctx);
  await theKeysTipStaysAtANewSize(ctx);
  await aMapLeftWithNoNotesUnderTheKeys(ctx);
  await whatLiesOverTheMap(ctx);
  await theReaderOpensOverThePointer(ctx);
  h.check('no console error on the page', h.problems.length === 0, JSON.stringify(h.problems.slice(0, 3)));
});
