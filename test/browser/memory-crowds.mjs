#!/usr/bin/env node
// Headless browser checks of the crowded places of the Memory map, on INVENTED
// notes: the authors on a crowd mark, the list of a crowd and how it shows that
// it goes on, and what the pointer on a mark is told.
//
//   node test/browser/memory-crowds.mjs [--out DIR] [--chrome PATH] [--theme light]

import { writeFileSync, mkdirSync, chmodSync } from 'node:fs';
import path from 'node:path';
import { Harness, sleep } from './lib/harness.mjs';
import { fingers } from './lib/touch.mjs';

const M = `document.querySelector('.mem-c3')._mem3`;
const OWNERS = ['Alder', 'Birch', 'Cedar', 'Dogwood', 'Elm'];
// yesterday: today's floor is drawn in the colour of an author
const DAY = new Date(Date.now() - new Date().getTimezoneOffset() * 60000 - 86400000).toISOString().slice(0, 10);

// What the canvas shows of the authors' colours in a box of the map's own pixels [x, y, w, h]: for each author how
// many pixels have it, where they stand in the middle, whether the middle of their own box is filled, and after them
// how many pixels of the second text colour there are (the names on a plate).
const SEEN = `window.seenIn = (x, y, w, h, near = 24, least = 250) => { const c = document.querySelector('.mem-c3-canvas'), k = c.width / c.getBoundingClientRect().width,
  probe = document.querySelector('.mem-c3-probe'), x0 = Math.floor(x * k), y0 = Math.floor(y * k), W = Math.ceil(w * k), H = Math.ceil(h * k),
  d = c.getContext('2d').getImageData(x0, y0, W, H).data;
  return ['accent', 'warn', 'violet', 'ok', 'text-2'].map((t) => { probe.style.color = 'var(--v3-' + t + ')';
    const tone = getComputedStyle(probe).color.match(/[\\d.]+/g).slice(0, 3).map(Number), has = (i) => d[i + 3] > least && tone.every((v, j) => Math.abs(v - d[i + j]) < near);
    let n = 0, sum = 0, l = W, r = 0, u = H, b = 0;
    for (let i = 0; i < d.length; i += 4) if (has(i)) { const px = (i / 4) % W, py = Math.floor(i / 4 / W); n++; sum += px;
      l = Math.min(l, px); r = Math.max(r, px); u = Math.min(u, py); b = Math.max(b, py); }
    return { n, at: n ? Math.round(sum / n) : -1, filled: !!n && has(4 * (Math.round((u + b) / 2) * W + Math.round((l + r) / 2))) }; }); }`;
// The faces of the first crowd mark: the box from over it down to its number.
const facesOf = (limits = '') =>
  `(() => { const m = ${M}.marks().find((q) => q.crowd), s = m.r / 5; return seenIn(m.x - m.reach, m.y - 12 * s, 2 * m.reach, 10 * s${limits}); })()`;
const FACES = facesOf();
// a retired shelf is drawn fainter: its outlines hold no pixel of the whole colour in the light theme
const FAINT = ', 60, 200';

/** Invented notes of one cell, and so one crowd: `by[i]` of them by the i-th author. */
const crowdOf = (...by) =>
  by.flatMap((n, a) =>
    Array.from({ length: n }, (_, i) => ({
      id: `invented-${a}-${String(i).padStart(3, '0')}`,
      title: `Invented note ${a}.${i} about a made-up matter`,
      kind: 'lesson',
      namespace: 'common/policy',
      owner: OWNERS[a],
      date: DAY,
      confidence: 'estimated',
      status: 'active',
      excerpt: 'Invented.',
    })),
  );

// The page with one invented note behind a stand-in asys; the maps of the checks are set on it.
async function openTheMap(ctx) {
  const { h } = ctx;
  const bin = h.build();
  const dir = h.tempDir('memory-crowds');
  const data = path.join(dir, 'graph.json'),
    asys = path.join(dir, 'asys'),
    bots = path.join(dir, 'bots');
  const nodes = crowdOf(1);
  writeFileSync(
    data,
    JSON.stringify({
      schema: 1,
      generated_at: new Date().toISOString(),
      namespaces: [{ name: 'common/policy', count: 1 }],
      nodes,
      edges: [],
    }),
  );
  writeFileSync(asys, `#!/bin/sh\ncat '${data}'\n`);
  chmodSync(asys, 0o755);
  mkdirSync(bots, { recursive: true });
  const cfg = h.writeConfig('crowds', {
    version: 1,
    source: { orcaCommand: path.join(dir, 'no-such-orca'), botsDir: bots },
    bots: [{ id: 'a', name: 'A' }],
    work: { asys: { bin: asys } },
  });
  const srv = await h.serve(bin, ['-config', cfg, '-no-containers']);
  await h.browser({ ready: false });
  await h.viewport(1440, 900);
  await h.page('Page.navigate', { url: srv.base + '#/memory' });
  h.check(
    'the map is shown',
    await h.until(
      `!document.documentElement.hasAttribute('data-veil') && !!document.querySelector('.mem-c3') && ${M}.probe().notes === 1`,
      30000,
    ),
  );
}

// Where the first crowd mark stands, in the window.
const CROWD_AT = `(() => { const r = document.querySelector('.mem-c3-canvas').getBoundingClientRect(), m = ${M}.marks().find((q) => q.crowd); return m ? [r.left + m.x, r.top + m.y] : null; })()`;

// Puts these notes on the map and says where its crowd mark stands, in the window.
async function put(ctx, nodes) {
  const { h, E } = ctx;
  await h.key('Escape');
  await E(`(${M}.setData(${JSON.stringify(nodes)}, []), ${M}.fit(false), ${M}.redraw())`);
  await sleep(250);
  return E(CROWD_AT);
}

// The open list: its head, where that stands, and whether the list goes on below.
const LIST = `(() => { const p = document.querySelector('.mem-pile:not([hidden])'); if (!p) return null;
  const head = p.querySelector('.mem-pile-head'), box = p.getBoundingClientRect(), r = head && head.getBoundingClientRect(), own = document.activeElement;
  const at = r && document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  return { head: head ? head.textContent : '', top: r ? Math.round(r.top - box.top) : -1, seen: !!head && head.contains(at),
    rows: p.querySelectorAll('.mem-pile-note').length, goesOn: p.scrollHeight > p.clientHeight,
    focus: [...p.querySelectorAll('.mem-pile-note')].indexOf(own), under: !!r && own.matches('.mem-pile-note') && own.getBoundingClientRect().top < r.bottom - 0.5 }; })()`;

// How many pixels of the crowd mark, a few above its box included, have each author's colour.
const COLOURS = `(() => { const c = document.querySelector('.mem-c3-canvas'), k = c.width / c.getBoundingClientRect().width;
  const m = ${M}.marks().find((q) => q.crowd), s = m.r / 5, probe = document.querySelector('.mem-c3-probe');
  const d = c.getContext('2d').getImageData(Math.floor((m.x - m.reach) * k), Math.floor((m.y - 11 * s) * k), Math.ceil(2 * m.reach * k), Math.ceil(18 * s * k)).data;
  const seen = ['accent', 'warn', 'violet', 'ok'].map((t) => { probe.style.color = 'var(--v3-' + t + ')';
    const tone = getComputedStyle(probe).color.match(/[\\d.]+/g).slice(0, 3).map(Number); let n = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 250 && tone.every((v, j) => Math.abs(v - d[i + j]) < 24)) n++;
    return n; });
  return { crowd: m.crowd, width: +(2 * m.reach / s).toFixed(2), seen }; })()`;

async function theAuthorsOfACrowd(ctx) {
  const { h, E, theme } = ctx;
  await h.move(5, 5, 1);
  // the four authors of these colours, the fourth with the fewest notes
  const read = async (...by) => {
    await put(ctx, crowdOf(...by));
    return E(COLOURS);
  };
  const two = await read(12, 9),
    four = await read(9, 7, 5, 2),
    other = await read(2, 9, 7, 5),
    one = await read(23);
  const has = (r, ...which) => r.seen.every((n, i) => (which.includes(i) ? n >= 8 : n === 0));
  h.check(
    'a crowd mark of several authors shows the colours of the three with most notes and of no other',
    has(two, 0, 1) && has(four, 0, 1, 2) && has(other, 1, 2, 3) && has(one, 0),
    JSON.stringify({ two, four, other, one }),
  );
  h.check(
    'and it is no wider than a box with the number alone',
    two.width === 21 && four.width === 21 && one.width === 33,
    JSON.stringify([two.width, four.width, one.width]),
  );
  await h.shot(`crowds-mark-${theme}`);
}

// Every crowd's count of further authors over many turns and zooms, on notes of five authors in many cells that stand
// close: how many counts there were, how many crowds had none (and how many of those at each zoom: zoomed out they lie
// on each other), and the places where one lay on another mark or count, on a name, a date or the buttons, or no nearer
// to its own crowd than to another.
const MORE_OVER = `(() => { const m = ${M}, meet = (p, q) => p.x < q.x + q.w && q.x < p.x + p.w && p.y < q.y + q.h && q.y < p.y + p.h;
  const about = (q) => ({ x: q.x - q.half[0], y: q.y - q.half[1], w: 2 * q.half[0], h: 2 * q.half[1] }),
    off = (p, q) => Math.hypot(Math.max(q.x - p.x - p.w, p.x - q.x - q.w, 0), Math.max(q.y - p.y - p.h, p.y - q.y - q.h, 0));
  const at = document.querySelector('.mem-c3-canvas').getBoundingClientRect(),
    buttons = [...document.querySelectorAll('.mem-controls')].map((e) => e.getBoundingClientRect())
      .map((r) => ({ x: r.left - at.left, y: r.top - at.top, w: r.width, h: r.height }));
  const res = { counted: 0, missing: 0, over: [], written: [], astray: [] };
  for (const zoom of [0.5, 1, 1.8, 3.5]) for (let turn = 0; turn < 6; turn++) {
    m.fit(false); m.orbit(turn * Math.PI / 3, 0); m.zoomBy(zoom); m.redraw();
    const marks = m.marks(), one = [...new Map(marks.filter((k) => k.crowd).map((k) => [k.cell, k])).values()];
    for (const k of one) {
      const own = marks.find((q) => q.cell === k.cell && q.more);
      if (!own) { res.missing++; res['zoom ' + zoom] = (res['zoom ' + zoom] || 0) + 1; continue; }
      res.counted++;
      res['of zoom ' + zoom] = (res['of zoom ' + zoom] || 0) + 1;
      const b = own.more.box;
      const on = marks.filter((q) => q.cell !== k.cell && meet(b, about(q)));
      if (on.length || marks.some((q) => q !== own && q.more && meet(b, q.more.box))) res.over.push([zoom, turn, k.cell]);
      if (m.labels().some((l) => l.alpha > 0 && meet(b, l.box)) || buttons.some((q) => meet(b, q))) res.written.push([zoom, turn, k.cell]);
      if (one.some((q) => q.cell !== k.cell && off(b, about(q)) <= off(b, about(k)))) res.astray.push([zoom, turn, k.cell]);
    }
  }
  m.fit(false); m.redraw();
  const few = (v) => [v.length, v.slice(0, 4)];
  return { ...res, buttons: buttons.length, over: few(res.over), written: few(res.written), astray: few(res.astray) }; })()`;

// How many pixels of the count have the text's own colour, whole: letters drawn small and then stretched would have none.
const MORE_SHARP = `(() => { const m = ${M}; m.redraw(); const k = m.marks().find((q) => q.more);
  if (!k) return null;
  const c = document.querySelector('.mem-c3-canvas'), s = c.width / c.getBoundingClientRect().width, b = k.more.box,
    probe = document.querySelector('.mem-c3-probe');
  probe.style.color = 'var(--v3-text)';
  const tone = getComputedStyle(probe).color.match(/[\\d.]+/g).slice(0, 3).map(Number),
    d = c.getContext('2d').getImageData(Math.floor(b.x * s), Math.floor(b.y * s), Math.ceil(b.w * s), Math.ceil(b.h * s)).data;
  let n = 0;
  for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 250 && tone.every((v, j) => Math.abs(v - d[i + j]) < 24)) n++;
  return { text: k.more.text, n }; })()`;

async function theFurtherAuthors(ctx) {
  const { h, E, theme } = ctx;
  await h.move(5, 5, 1);
  await put(ctx, crowdOf(9, 7, 5));
  const three = await E(`${M}.marks().filter((q) => q.more).length`);
  const seen = [];
  for (const zoom of [0.5, 1, 3]) {
    await put(ctx, crowdOf(9, 7, 5, 2, 1));
    await E(`${M}.zoomBy(${zoom})`);
    seen.push(await E(MORE_SHARP));
  }
  h.check(
    'a crowd of five authors says "+2" after its three marks, in sharp letters at every zoom; one of three says nothing',
    three === 0 && seen.every((q) => q?.text === '+2' && q.n >= 6),
    JSON.stringify({ three, seen }),
  );
  await put(ctx, crowdOf(9, 7, 5, 2, 1));
  await h.shot(`crowds-more-${theme}`);
  const many = ['decision', 'lesson', 'result', 'artefact', 'state'].flatMap((kind) =>
    ['measured', 'estimated', 'stated'].flatMap((confidence, c) =>
      [0, 1, 2].flatMap((day) =>
        crowdOf(12, 9, 7, 5, 2).map((n) => ({
          ...n,
          id: `${n.id}-${kind}-${c}-${day}`,
          kind,
          confidence,
          date: new Date(Date.parse(DAY) - day * 86400000).toISOString().slice(0, 10),
        })),
      ),
    ),
  );
  await put(ctx, many);
  const over = await E(MORE_OVER);
  console.log(`  counts of further authors: ${JSON.stringify(over)}`);
  await h.shot(`crowds-more-many-${theme}`);
  h.check(
    'the count of further authors lies over no other mark and no other count; from the fit on, hardly a crowd has no room',
    over.counted > 500 && over.over[0] === 0 && over.missing - (over['zoom 0.5'] ?? 0) <= over.counted * 0.03,
    JSON.stringify(over),
  );
  h.check('it stands on no name, no date and neither button', over.buttons === 1 && over.written[0] === 0, JSON.stringify(over.written));
  h.check('and nearer to its own crowd than to any other', over.astray[0] === 0, JSON.stringify(over.astray));
  // zoomed out the marks lie close and most counts have no clear place: 176 of 270 are left out as read
  h.check(
    'at zoom 0.5 no more than 70 % of the crowds are left without their count',
    over['of zoom 0.5'] > 0 && over['zoom 0.5'] <= 0.7 * (over['zoom 0.5'] + over['of zoom 0.5']),
    JSON.stringify(over),
  );
}

// A number of three digits makes the box reach out past the authors' marks.
async function theCountBesideAWideBox(ctx) {
  const { h, E } = ctx;
  await put(ctx, crowdOf(60, 40, 20, 10));
  const got = await E(
    `(() => { const m = ${M}; m.redraw(); const k = m.marks().find((q) => q.more); return k && { crowd: k.crowd, gap: +(k.more.box.x - k.x - k.reach).toFixed(2) }; })()`,
  );
  h.check(
    'beside the box of a number of three digits the count stands clear of it',
    got?.crowd >= 100 && got.gap >= 0,
    JSON.stringify(got),
  );
}

// What speaks of the mark under the pointer: the plate on the map, and whether the tip's box is seen.
const SPOKEN = `(() => { const t = document.querySelector('.mem-c3 .mem-tip'), r = t.getBoundingClientRect(), m = ${M}; m.redraw();
  return { said: m.probe().said && { words: m.probe().said.words, by: m.probe().said.by }, box: !t.hidden && r.width > 2 && r.height > 2,
    heard: t.hidden ? '' : [...t.children].map((n) => n.textContent).join('|'), titles: m.labels().filter((l) => l.role === 'title').map((l) => l.text) }; })()`;

async function thePointerOnAMark(ctx) {
  const { h, E, theme } = ctx;
  const notes = crowdOf(1, 1);
  await put(ctx, notes);
  const spot = await E(
    `(() => { const r = document.querySelector('.mem-c3-canvas').getBoundingClientRect(), m = ${M}.marks().find((q) => q.owner === 'Birch'); return [r.left + m.x, r.top + m.y]; })()`,
  );
  await h.move(spot[0], spot[1], 3);
  await sleep(200);
  const one = await E(SPOKEN);
  h.check(
    'the pointer on a mark is told its title and author on the plate, with no second box',
    !one.box && !!one.said && one.said.words === notes[1].title && one.said.by.join() === 'Birch' && one.titles.join() === notes[1].title,
    JSON.stringify(one),
  );
  await h.shot(`crowds-plate-${theme}`);
  const at = await put(ctx, crowdOf(9, 7, 5, 2));
  await h.move(at[0], at[1], 3);
  await sleep(200);
  const crowd = await E(SPOKEN);
  h.check(
    'on a crowd mark the plate tells the number and its authors, how many where there are more than three',
    !crowd.box &&
      !!crowd.said &&
      crowd.said.words === '23 notes here · 4 authors' &&
      crowd.said.by.join() === 'Alder,Birch,Cedar' &&
      crowd.heard === '23 notes here|Alder|Birch|Cedar|4 authors' &&
      crowd.titles.length === 0,
    JSON.stringify(crowd),
  );
  await h.shot(`crowds-plate-crowd-${theme}`);
}

// The chosen note is the one a crowd mark is told by: its title stays, and the box is told once, beside it.
async function theChosenNoteOfACrowd(ctx) {
  const { h, E } = ctx;
  const notes = crowdOf(9, 7);
  const at = await put(ctx, notes);
  await h.move(at[0], at[1], 3);
  const id = await E(`${M}.probe().hover`);
  await E(`${M}.select(${JSON.stringify(id)})`);
  await sleep(100);
  const chosen = await E(SPOKEN);
  const title = notes.find((n) => n.id === id)?.title;
  h.check(
    'the pointer on the crowd of the chosen note leaves its title on the map, beside the number and authors',
    !!title && chosen.titles.join() === title && chosen.said?.words === '16 notes here',
    JSON.stringify(chosen),
  );
  await E(`${M}.select(null)`);
}

// The authors are drawn on the plate, not only told: their marks and names in the pixels of its lines.
async function theAuthorsOnThePlate(ctx) {
  const { h, E } = ctx;
  const at = await put(ctx, crowdOf(9, 7, 5));
  await h.move(at[0], at[1], 3);
  await sleep(150);
  const lines = await E(
    `(() => { ${M}.redraw(); const b = ${M}.probe().said.box; return [0, 1, 2].map((i) => seenIn(b.x, b.y + b.h - 2 - (3 - i) * 15, b.w, 15)); })()`,
  );
  h.check(
    'each line of the plate draws its own author: the mark in that colour, the name beside it',
    lines.every((line, i) => line[i].n >= 8 && line[4].n >= 20 && [0, 1, 2].every((o) => o === i || line[o].n === 0)),
    JSON.stringify(lines),
  );
}

// The marks stand in the order of the counts, most notes first, and of equals by name, however their notes sort.
async function theOrderOfTheFaces(ctx) {
  const { h, E } = ctx;
  await h.move(5, 5, 1);
  await put(ctx, crowdOf(3, 7, 9));
  const most = await E(FACES);
  const equal = crowdOf(6, 6, 6).map((n, i) => ({ ...n, id: `invented-tie-${String(99 - i)}` }));
  await put(ctx, equal);
  const tie = await E(FACES);
  h.check(
    'the author with most notes stands first, and of equals the first by name',
    most[2].at < most[1].at && most[1].at < most[0].at && tie[0].at < tie[1].at && tie[1].at < tie[2].at,
    JSON.stringify({ most, tie }),
  );
}

// A status nobody knows is in force, so such a note stands with the others on the shelf of its confidence, and its author
// is filled on their crowd. Replaced and expired notes have shelves of their own: a crowd of them is all out of force.
async function theAuthorsOutOfForce(ctx) {
  const { h, E } = ctx;
  // `turn` brings the shelf of the crowd to the front, where its colours are whole
  const read = async (notes, turn, limits) => {
    await h.move(5, 5, 1);
    await put(ctx, notes);
    await E(`(${M}.orbit(${turn}, 0), ${M}.zoomBy(1.6), ${M}.redraw())`);
    const mark = await E(facesOf(limits));
    const at = await E(
      `(() => { const r = document.querySelector('.mem-c3-canvas').getBoundingClientRect(), m = ${M}.marks().find((q) => q.crowd); return [r.left + m.x, r.top + m.y]; })()`,
    );
    await h.move(at[0], at[1], 3);
    await sleep(150);
    const plate = await E(
      `(() => { ${M}.redraw(); const b = ${M}.probe().said.box; return [0, 1].map((i) => seenIn(b.x, b.y + b.h - 2 - (2 - i) * 15, b.w, 15)[i]); })()`,
    );
    const tip = await E(`[...document.querySelectorAll('.mem-c3 .mem-tip .mem-mark')].map((n) => n.classList.contains('is-hollow'))`);
    return { faces: [mark[0], mark[1], plate[0], plate[1]], tip: tip.join() };
  };
  const unknown = await read(
      crowdOf(9, 7).map((n, i) => (i === 0 || n.owner === 'Birch' ? { ...n, status: 'withdrawn' } : n)),
      0,
    ),
    old = await read(
      crowdOf(9, 7).map((n) => ({ ...n, status: 'superseded' })),
      Math.PI,
      FAINT,
    );
  h.check(
    'an author of notes of a status nobody knows is filled on a crowd, of replaced ones in outline: mark, plate, tip',
    unknown.faces.every((f) => f.filled) &&
      unknown.tip === 'false,false' &&
      old.faces.every((f) => !f.filled && f.n > 0) &&
      old.tip === 'true,true',
    JSON.stringify({ unknown, old }),
  );
}

// The room of the shape in a crowd mark of one author, inside the box's border, which has that author's colour too.
const shapeOf = (limits = '') =>
  `(() => { const m = ${M}.marks().find((q) => q.crowd), s = m.r / 5; return seenIn(m.x - m.reach + 5 * s, m.y - 5 * s, 10 * s, 10 * s${limits})[0]; })()`;

// The shape in a crowd of one author is filled where its notes, some or all, are of a status nobody knows, and in
// outline where they are out of force.
async function theShapeOfOneAuthor(ctx) {
  const { h, E } = ctx;
  await h.move(5, 5, 1);
  const read = async (statusAt, turn = 0, limits = '') => {
    await put(
      ctx,
      crowdOf(9).map((n, i) => ({ ...n, status: statusAt(i) })),
    );
    await E(`(${M}.orbit(${turn}, 0), ${M}.zoomBy(1.6), ${M}.redraw())`);
    return E(shapeOf(limits));
  };
  const some = await read((i) => (i === 0 ? 'withdrawn' : 'active')),
    all = await read(() => 'withdrawn'),
    old = await read(() => 'expired', Math.PI, FAINT);
  h.check(
    'the shape in a crowd of one author is filled with a status nobody knows, and in outline with its notes expired',
    some.filled && all.filled && !old.filled && old.n > 0,
    JSON.stringify({ some, all, old }),
  );
}

// The mark of one note, its tip and its line in a list follow the same rule.
async function anUnknownStatusOnItsOwn(ctx) {
  const { h, E } = ctx;
  const unknown = (notes) => notes.map((n) => ({ ...n, status: 'withdrawn' }));
  const HOLLOW = (q) => `[...document.querySelectorAll('${q} .mem-mark')].map((n) => n.classList.contains('is-hollow'))`;
  await h.move(5, 5, 1);
  await put(
    ctx,
    crowdOf(2).map((n, i) => (i ? { ...n, status: 'withdrawn' } : n)),
  );
  // the middles of the two marks of one author: the note in force, then the other
  const marks = await E(
    `(() => { ${M}.redraw(); const c = document.querySelector('.mem-c3-canvas'), r = c.getBoundingClientRect(), k = c.width / r.width;
      return ${M}.marks().sort((a, b) => a.id.localeCompare(b.id)).map((m) => ({ at: [r.left + m.x, r.top + m.y], middle: [...c.getContext('2d').getImageData(Math.round(m.x * k), Math.round(m.y * k), 1, 1).data] })); })()`,
  );
  const [known, other] = marks;
  h.check(
    'the mark of a note of a status nobody knows is filled, as of a note in force',
    known.middle[3] > 128 && known.middle.every((v, i) => Math.abs(v - other.middle[i]) < 24),
    JSON.stringify(marks),
  );
  await h.move(other.at[0], other.at[1], 3);
  await sleep(150);
  const tip = await E(HOLLOW('.mem-c3 .mem-tip'));
  h.check('nor is its author in outline in the tip', tip.join() === 'false', JSON.stringify(tip));
  await h.click(...(await put(ctx, unknown(crowdOf(9)))));
  await sleep(150);
  const rows = await E(HOLLOW('.mem-pile:not([hidden])'));
  h.check('nor on its line in the list of the notes at a place', rows.length === 9 && !rows.includes(true), JSON.stringify(rows));
  await h.key('Escape');
}

// At every zoom a row of the screen stays clear between the lowest of the authors' marks and the top of the number
// under them: whole rows are compared, as a mark that reaches down between two digits touches them too.
const CLEAR = `(() => { const m = ${M}, c = document.querySelector('.mem-c3-canvas'), k = c.width / c.getBoundingClientRect().width,
  probe = document.querySelector('.mem-c3-probe'), rgb = (t) => { probe.style.color = 'var(--v3-' + t + ')'; return getComputedStyle(probe).color.match(/[\\d.]+/g).slice(0, 3).map(Number); },
  ground = rgb('canvas'), text = rgb('text'), tones = ['accent', 'warn', 'violet'].map(rgb),
  // has the pixel gone a third of the way from the ground to the colour t
  is = (p, t) => { const d = t.map((v, i) => v - ground[i]), a = d.reduce((s, v, i) => s + (p[i] - ground[i]) * v, 0) / d.reduce((s, v) => s + v * v, 0);
    return a > 0.3 && Math.hypot(...p.map((v, i) => v - ground[i] - a * d[i])) < 7; };
  return Array.from({ length: 16 }, (_, step) => { m.fit(false); m.zoomBy(0.34 * Math.pow(1.11, step)); m.orbit(0, step * 0.004); m.redraw();
    const q = m.marks().find((o) => o.crowd), s = q.r / 5, x0 = Math.floor((q.x - q.reach + 3) * k), y0 = Math.floor((q.y - 12 * s) * k),
      W = Math.floor((2 * q.reach - 6) * k), H = Math.ceil(19 * s * k), d = c.getContext('2d').getImageData(x0, y0, W, H).data, inside = (q.y - 7 * s) * k - y0 + 1.5 * k;
    let face = -1, digit = H;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const p = [0, 1, 2].map((i) => d[(y * W + x) * 4 + i]);
      if (tones.some((t) => is(p, t)) && !is(p, text)) face = y;
      else if (y > inside && is(p, text)) digit = Math.min(digit, y); }
    return [+s.toFixed(2), face < 0 || digit === H ? null : digit - face - 1]; }); })()`;

async function theMarksClearOfTheNumber(ctx) {
  const { h, E, theme } = ctx;
  await h.move(5, 5, 1);
  // the marks of notes out of force are outlines, whose stroke reaches lower than the filled shape
  for (const [status, what] of [
    ['superseded', 'outlined'],
    ['active', 'filled'],
  ]) {
    await put(
      ctx,
      crowdOf(9, 7, 5).map((n) => ({ ...n, status })),
    );
    const rows = await E(CLEAR);
    h.check(
      `a row of the screen stays clear between the authors' ${what} marks and the number, from far to near`,
      rows.every(([, least]) => least >= 1),
      JSON.stringify(rows),
    );
  }
  await E(`(${M}.fit(false), ${M}.redraw())`);
  await h.shot(`crowds-clear-${theme}`);
}

// A note of today stands over yesterday's crowd when the map is seen from above: their list is still a crowd's.
async function aNoteOverACrowd(ctx) {
  const { h, E } = ctx;
  const [one] = crowdOf(0, 0, 0, 0, 1);
  const today = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  const over = { ...one, id: 'invented-over', title: 'Invented note over the others', date: today };
  const fromAbove = async (notes) => {
    await h.move(5, 5, 1);
    await put(ctx, notes);
    await E(`(${M}.orbit(0, 9), ${M}.zoomBy(0.6), ${M}.redraw())`);
    return E(
      `(() => { const r = document.querySelector('.mem-c3-canvas').getBoundingClientRect(), list = ${M}.marks(), a = list.find((q) => q.id === 'invented-over'), b = list.find((q) => q.id !== 'invented-over');
        return { at: [r.left + a.x, r.top + a.y], apart: Math.hypot(a.x - b.x, a.y - b.y), r: a.r }; })()`,
    );
  };
  const two = await fromAbove([over, ...crowdOf(1)]);
  await h.move(two.at[0], two.at[1], 3);
  await sleep(150);
  const pair = await E(SPOKEN);
  h.check(
    'the pointer on one of two marks at one place is told whose it is and how many notes are there',
    two.apart <= two.r && /^(Alder|Elm) · 2 notes here$/.test(pair.said?.by.join() || ''),
    JSON.stringify([two, pair]),
  );
  const many = await fromAbove([over, ...crowdOf(20)]);
  await h.click(...many.at);
  await sleep(150);
  const list = await E(LIST);
  const label = await E(`document.querySelector('.mem-pile').getAttribute('aria-label')`);
  h.check(
    'a list whose first line is a note over a crowd still says how many notes it holds',
    many.apart <= many.r && list?.rows === 21 && list.head === '21 notes',
    JSON.stringify([many, list]),
  );
  h.check('the name of the list says so to who hears the page', label === 'Notes here: 21 notes', label);
  await h.key('Escape');
}

// The reader lies over a mark's middle: the pointer on what is seen of it is still told. Zoomed in, where the map stays
// where it stands under a reader that comes: at the fit it goes to the middle of the room left.
async function aMarkAtTheReadersEdge(ctx) {
  const { h, E } = ctx;
  await h.move(5, 5, 1);
  await put(ctx, crowdOf(9, 7));
  await E(`(${M}.zoomBy(1.6), ${M}.redraw())`);
  const at = await E(CROWD_AT);
  await E(`(() => { const c = document.querySelector('.mem-c3-canvas').getBoundingClientRect(); ${M}.cover(c.right - ${at[0] - 3}); })()`);
  await h.until(`${M}.probe().idle`, 5000);
  const then = await E(CROWD_AT);
  await h.move(at[0] - 7, at[1], 3);
  await sleep(150);
  const edge = await E(SPOKEN);
  await E(`(${M}.cover(0), ${M}.fit(false))`);
  h.check(
    "a mark whose middle is just under the reader's edge is told on a plate as the pointer is on it",
    !!then && Math.hypot(then[0] - at[0], then[1] - at[1]) < 1 && edge.said?.words === '16 notes here',
    JSON.stringify([at, then, edge]),
  );
}

// How much of each mark's colour is seen where a date or a name on a plate stands over it, the map turned round, near.
const UNDER_NAMES = `(() => { const m = ${M}, c = document.querySelector('.mem-c3-canvas'), k = c.width / c.getBoundingClientRect().width,
  probe = document.querySelector('.mem-c3-probe'), g = c.getContext('2d');
  let pairs = 0, area = 0, seen = 0;
  for (let step = 0; step < 24; step++) {
    m.fit(false); m.orbit((step * Math.PI) / 12, 0); m.zoomBy(1.6); m.redraw();
    for (const l of m.labels()) for (const q of l.plate && l.alpha > 0.9 ? m.marks() : []) {
      const x = Math.max(l.box.x, q.x - q.r / 2), y = Math.max(l.box.y, q.y - q.r / 2),
        w = Math.min(l.box.x + l.box.w, q.x + q.r / 2) - x, h = Math.min(l.box.y + l.box.h, q.y + q.r / 2) - y;
      if (q.crowd || w < 3 || h < 3) continue;
      pairs++;
      probe.style.color = 'var(--v3-' + q.tone + ')';
      const tone = getComputedStyle(probe).color.match(/[\\d.]+/g).slice(0, 3).map(Number);
      const d = g.getImageData(Math.floor(x * k), Math.floor(y * k), Math.ceil(w * k), Math.ceil(h * k)).data;
      area += d.length / 4;
      for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 200 && tone.every((v, j) => Math.abs(v - d[i + j]) < 60)) seen++;
    } }
  return { pairs, area, seen }; })()`;

async function theMarksUnderTheNames(ctx) {
  const { h, E } = ctx;
  await h.move(5, 5, 1);
  // notes of every kind and shelf over a month, each cell with few
  const kinds = ['decision', 'lesson', 'result', 'artefact', 'state'],
    shelves = ['measured', 'estimated', 'stated', 'unsourced'],
    day = (i) => new Date(Date.parse(DAY) - ((i * 7) % 30) * 86400000).toISOString().slice(0, 10);
  const notes = crowdOf(18, 18, 18, 18, 18).map((n, i) => ({ ...n, kind: kinds[i % 5], confidence: shelves[(i * 3) % 4], date: day(i) }));
  await put(ctx, notes);
  const under = await E(UNDER_NAMES);
  h.check(
    'a mark a date or a name stands over is seen in its colour over their plate',
    under.pairs >= 5 && under.seen >= under.area * 0.25,
    JSON.stringify(under),
  );
  await E(`(${M}.fit(false), ${M}.redraw())`);
}

// The names of both axes and the dates on a plate over a mark, over views round the table and nearer: their letters are
// where the canvas has them without the marks (a filter moves no name), and there the mark under them does not show
// through; beside the letters it is seen in its colour over the plate. By role, summed over the views.
const LETTERS = `(() => { const m = ${M}, c = document.querySelector('.mem-c3-canvas'), k = c.width / c.getBoundingClientRect().width,
  probe = document.querySelector('.mem-c3-probe'), g = c.getContext('2d'),
  rgb = (t) => { probe.style.color = 'var(--v3-' + t + ')'; return getComputedStyle(probe).color.match(/[\\d.]+/g).slice(0, 3).map(Number); },
  inks = [rgb('text'), rgb('accent')], tone = rgb('warn'), near = (d, i, t, by) => d[i + 3] > 200 && t.every((v, j) => Math.abs(v - d[i + j]) < by),
  read = () => { m.redraw(); return { names: m.labels(), d: g.getImageData(0, 0, c.width, c.height).data }; },
  out = Object.fromEntries(['date', 'row', 'column'].map((role) => [role, { names: 0, letters: 0, hidden: 0, mark: 0 }]));
  const count = (l, under, on, bare) => { const sum = out[l.role]; sum.names++;
    for (let y = Math.max(0, Math.ceil(l.box.y * k)); y < Math.min(c.height, (l.box.y + l.box.h) * k); y++)
      for (let x = Math.max(0, Math.ceil(l.box.x * k)); x < Math.min(c.width, (l.box.x + l.box.w) * k); x++) {
        const i = 4 * (y * c.width + x), ink = inks.find((t) => near(bare, i, t, 24));
        if (!under.some((q) => Math.hypot(x / k - q.x, y / k - q.y) < q.r / 2)) continue;
        if (ink) { sum.letters++; if (!near(on, i, ink, 40)) sum.hidden++; } else if (near(on, i, tone, 60)) sum.mark++;
      } };
  for (let view = 0; view < 72; view++) {
    m.fit(false); m.orbit(((view % 24) * Math.PI) / 12, 0); m.zoomBy([1, 1.6, 2.4][Math.floor(view / 24)]);
    const on = read(), marks = m.marks(); m.setVisible(new Set()); const bare = read(); m.setVisible(null);
    for (const l of on.names) { if (!(l.role in out) || !l.plate || l.alpha < 0.99) continue;
      const same = bare.names.some((o) => o.role === l.role && o.text === l.text && Math.hypot(o.box.x - l.box.x, o.box.y - l.box.y) < 0.1),
        under = marks.filter((q) => q.x > l.box.x && q.x < l.box.x + l.box.w && q.y > l.box.y && q.y < l.box.y + l.box.h);
      if (same && under.length) count(l, under, on.d, bare.d); } }
  return out; })()`;

async function theLettersOverTheMarks(ctx) {
  const { h, E } = ctx;
  await h.move(5, 5, 1);
  // notes of one author, in no colour a letter has, of every kind and shelf over a month
  const kinds = ['decision', 'lesson', 'result', 'artefact', 'state'],
    shelves = ['measured', 'estimated', 'stated', 'unsourced'],
    day = (i) => new Date(Date.parse(DAY) - ((i * 7) % 30) * 86400000).toISOString().slice(0, 10);
  await put(
    ctx,
    crowdOf(0, 90).map((n, i) => ({ ...n, kind: kinds[i % 5], confidence: shelves[(i * 3) % 4], date: day(i) })),
  );
  const seen = await E(LETTERS);
  const sums = Object.values(seen);
  h.check(
    'the letters of a date and of a name of each axis are painted above a mark their plate stands over',
    sums.every((r) => r.letters >= 10 && r.hidden <= r.letters / 10),
    JSON.stringify(seen),
  );
  h.check(
    'and that plate is under the mark, which is seen in its colour beside the letters',
    sums.every((r) => r.mark >= 10),
    JSON.stringify(seen),
  );
  await E(`(${M}.fit(false), ${M}.redraw())`);
}

// Without the pointer on it nothing is told; the keys stand on one note of two that are related, and their tip is seen.
async function theKeysOnAMark(ctx) {
  const { h, E } = ctx;
  const notes = crowdOf(1, 1);
  await h.move(5, 5, 2);
  const gone = await E(SPOKEN);
  h.check('with the pointer away no plate tells anything', !gone.said && !gone.box && !gone.heard, JSON.stringify(gone));
  await put(ctx, notes);
  await E(`(${M}.select(${JSON.stringify(notes[0].id)}), document.querySelector('.mem-c3').focus())`);
  await h.key('ArrowRight');
  await sleep(150);
  const walked = await E(SPOKEN);
  h.check(
    'the note walked to by key is told its title and author in the tip',
    walked.box && walked.heard === `${notes[1].title}|Birch` && !walked.said,
    JSON.stringify(walked),
  );
}

async function aListOfACrowd(ctx) {
  const { h, E, theme } = ctx;
  const at = await put(ctx, crowdOf(9, 8, 6));
  await h.click(...at);
  await sleep(150);
  const first = await E(LIST);
  h.check(
    'a long list of a crowd says above its lines how many notes it holds, and the first line has the focus',
    !!first && first.head === '23 notes' && first.rows === 23 && first.goesOn && first.seen && first.focus === 0,
    JSON.stringify(first),
  );
  await h.shot(`crowds-list-${theme}`);
}

// On the list the step before left open.
async function theKeysInTheList(ctx) {
  const { h, E } = ctx;
  await h.key('ArrowUp');
  const up = await E(LIST);
  for (let i = 0; i < 22; i++) await h.key('ArrowDown');
  const end = await E(LIST);
  for (let i = 0; i < 16; i++) await h.key('ArrowUp');
  const back = await E(LIST);
  h.check(
    'the keys walk the lines and not the head, which stays; no line walked to is left under it',
    up.focus === 0 && end.focus === 22 && end.seen && end.top <= 1 && back.focus === 6 && back.seen && !back.under,
    JSON.stringify([up, end, back]),
  );
  await h.key('Escape');
}

async function aListOfManyAuthors(ctx) {
  const { h, E } = ctx;
  await h.click(...(await put(ctx, crowdOf(5, 4, 3, 2, 1))));
  await sleep(150);
  const many = await E(LIST);
  h.check(
    'of more than three authors the list says how many there are',
    !!many && many.head === '15 notes · 5 authors',
    JSON.stringify(many),
  );
  await h.key('Escape');
}

// What each line of the open list shows of its title: the lines it takes, whether the title is cut at
// the second, the height of the line, and where the mark stands against the first line of the title.
const TITLES = `(() => [...document.querySelectorAll('.mem-pile:not([hidden]) .mem-pile-note')].map((note) => {
  const span = note.querySelector(':scope > span'), mark = note.querySelector(':scope > svg');
  const text = document.createRange(); text.setStart(span.firstChild, 0); text.setEnd(span.firstChild, 1);
  const first = text.getBoundingClientRect(), m = mark.getBoundingClientRect(), s = span.getBoundingClientRect();
  const lh = parseFloat(getComputedStyle(span).lineHeight) || first.height;
  return { title: span.textContent, lines: Math.round(s.height / lh), cut: span.scrollHeight > span.clientHeight + 1, row: note.getBoundingClientRect().height,
    lh, markFromFirst: +((m.top + m.height / 2) - (first.top + first.height / 2)).toFixed(2), across: note.getBoundingClientRect().width - (s.right - note.getBoundingClientRect().left) };
}))()`;

function checkShortAndTwoLineTitles(h, short, two) {
  h.check(
    'the list of a crowd gives a short title one line, with the row no higher than that line and the mark level with it',
    !!short && short.lines === 1 && !short.cut && short.row < 2 * short.lh + 8 && Math.abs(short.markFromFirst) <= 1,
    JSON.stringify(short),
  );
  h.check(
    'a title too long for one line wraps to a second, whole, and the row is a line higher',
    !!two && two.lines === 2 && !two.cut && Math.abs(two.row - short.row - short.lh) <= 2,
    JSON.stringify([two, short]),
  );
}

function checkClampedTitles(h, two, long, solid, rows) {
  h.check(
    'a title of many lines is cut at the second, and takes no more room than a title of two',
    !!long && long.lines === 2 && long.cut && Math.abs(long.row - two.row) <= 1,
    JSON.stringify([long, two]),
  );
  h.check(
    'a title with no place to break wraps anywhere, in two lines at most, inside the row',
    !!solid && solid.lines === 2 && solid.cut && Math.abs(solid.row - two.row) <= 1 && solid.across >= 0,
    JSON.stringify(solid),
  );
  h.check(
    'the mark stands level with the first line of every title, whatever the number of lines',
    rows.length === 12 && rows.every((r) => Math.abs(r.markFromFirst) <= 1),
    JSON.stringify(rows.map((r) => [r.lines, r.markFromFirst])),
  );
}

// The titles in the list of a crowd take up to two lines: one for a short title, two where one is too
// long, the third cut off; and the mark stands level with the first line, whatever the lines.
async function theTitlesInTheList(ctx) {
  const { h, E, theme } = ctx;
  const words = (n) =>
    Array.from({ length: n }, (_, i) => ['reading', 'the', 'ledger', 'before', 'closing', 'a', 'week'][i % 7] + i).join(' ');
  const titles = ['Short title', words(8), words(60), 'x'.repeat(200), 'Another short one'];
  const nodes = crowdOf(5, 4, 3).map((n, i) => ({ ...n, title: titles[i] || `Invented note ${i} about a made-up matter` }));
  await h.click(...(await put(ctx, nodes)));
  await sleep(150);
  const rows = await E(TITLES);
  const [short, two, long, solid] = titles.map((t) => rows.find((r) => r.title === t));
  checkShortAndTwoLineTitles(h, short, two);
  checkClampedTitles(h, two, long, solid, rows);
  await E(`document.querySelector('.mem-pile:not([hidden]) .mem-pile-note:nth-child(3)')?.scrollIntoView({ block: 'nearest' })`);
  await h.shot(`crowds-titles-${theme}`);
  await h.key('Escape');
}

async function aFingerOnAMark(ctx) {
  const { h, E } = ctx;
  await h.page('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  const at = await put(ctx, crowdOf(9, 7, 5)),
    finger = fingers(h);
  await finger.down(1, ...at);
  await sleep(700); // held still long enough to be named
  const held = await E(SPOKEN);
  await finger.up();
  h.check(
    'a finger held on a crowd mark is told the same on the plate, with no second box',
    !held.box && !!held.said && held.said.words === '21 notes here' && held.said.by.join() === 'Alder,Birch,Cedar',
    JSON.stringify(held),
  );
}

// What was said by a held finger stays after it, and goes with the next touch, on the map or off it; the chosen
// note keeps its title.
async function theNameOfAHeldFingerGoes(ctx) {
  const { h, E } = ctx;
  const notes = crowdOf(9, 7, 5),
    at = await put(ctx, notes),
    finger = fingers(h),
    chosen = notes[0];
  const off = await E(
    `(() => { const r = document.getElementById('mem-search').getBoundingClientRect(); return [r.left + 20, r.top + r.height / 2]; })()`,
  );
  const read = [];
  for (const next of [[at[0] + 260, at[1] + 140], off]) {
    await E(`${M}.select(${JSON.stringify(chosen.id)})`);
    await finger.down(1, ...at);
    await sleep(700);
    await finger.up();
    const stays = await E(SPOKEN);
    await finger.down(2, ...next);
    read.push({ stays, gone: await E(SPOKEN), hover: await E(`${M}.probe().hover`) });
    await finger.up();
    await E(`document.getElementById('mem-search').blur()`);
  }
  h.check(
    'what a held finger was told stays after it and goes with the next touch, on the map or beside it',
    read.every((r) => r.stays.said && !r.gone.said && !r.gone.heard && r.hover === null),
    JSON.stringify(read),
  );
  h.check(
    'and the title of the chosen note stays then',
    read.every((r) => r.gone.titles.join() === chosen.title),
    JSON.stringify(read.map((r) => r.gone.titles)),
  );
  await E(`${M}.select(null)`);
}

// The map moves from under a pointer that does not: by the wheel, and turned as the keys turn it.
async function theNameGoesAsTheMapMoves(ctx) {
  const { h, E } = ctx;
  await h.page('Emulation.setTouchEmulationEnabled', { enabled: false });
  const read = [];
  for (const moveIt of [
    (at) => h.page('Input.dispatchMouseEvent', { type: 'mouseWheel', x: at[0], y: at[1], deltaX: 0, deltaY: -200 }),
    () => E(`${M}.orbit(0.3, 0)`),
  ]) {
    await h.move(5, 5, 1);
    const at = await put(ctx, crowdOf(9, 7, 5));
    await h.move(at[0], at[1], 3);
    const told = await E(SPOKEN);
    await moveIt(at);
    await sleep(200);
    read.push({ told, after: await E(RESTING) });
  }
  h.check(
    'what the pointer was told goes as the wheel or a turn moves the map',
    read.every((r) => r.told.said && isUntold(r.after)),
    JSON.stringify(read),
  );
}

// What the pointer is told as it rests: the plate, the unseen words, the note pointed at and the hand. It draws nothing:
// a page that asked for no frame for what moved the map shows the old.
const RESTING = `(() => { const p = ${M}.probe(), t = document.querySelector('.mem-c3 .mem-tip');
  return { said: !!p.said, heard: !t.hidden && !!t.textContent, hover: p.hover, hand: document.querySelector('.mem-c3-canvas').style.cursor }; })()`;
const isTold = (r) => r.said && r.heard && r.hover !== null && r.hand === 'pointer';
const isUntold = (r) => !r.said && !r.heard && r.hover === null && !r.hand;

// Rests the mouse on the crowd mark as `view` shows it, then does what may move it.
async function restThrough(ctx, view, act) {
  const { h, E } = ctx;
  await h.move(5, 5, 1);
  await put(ctx, crowdOf(9, 7, 5));
  await E(`(${view}, ${M}.redraw())`);
  const at = await E(CROWD_AT);
  await h.move(at[0], at[1], 3);
  await sleep(150);
  const before = await E(RESTING);
  await act(at);
  await sleep(700);
  return { before, after: await E(RESTING) };
}

async function pressF({ h, E }) {
  await E(`document.querySelector('.mem-c3').focus()`);
  await h.key('f');
}

async function theNameGoesWithItsMark(ctx) {
  const { h, E } = ctx;
  const turned = `${M}.orbit(0.6, 0), ${M}.zoomBy(1.6)`,
    ways = {
      'the key F': () => pressF(ctx),
      'the reader over the pointer': ([x]) =>
        E(`${M}.cover(document.querySelector('.mem-c3-canvas').getBoundingClientRect().right - ${x} + 20)`),
      'a smaller window': () => h.viewport(1200, 760),
      'a filter that leaves the note out': () => E(`${M}.setVisible(new Set())`),
    };
  const read = {};
  for (const [way, act] of Object.entries(ways)) {
    read[way] = await restThrough(ctx, turned, act);
    await E(`(${M}.cover(0), ${M}.setVisible(null))`);
    await h.viewport(1440, 900);
    await sleep(500);
  }
  h.check(
    'what the pointer was told goes, with its hand, as F, the reader, a resize or a filter takes the mark from under it',
    Object.values(read).every((r) => isTold(r.before) && isUntold(r.after)),
    JSON.stringify(read),
  );
}

async function theNameStaysWithItsMark(ctx) {
  const { h, E } = ctx;
  const wheel = (deltaY) => (at) => h.page('Input.dispatchMouseEvent', { type: 'mouseWheel', x: at[0], y: at[1], deltaX: 0, deltaY }),
    again = () => E(`${M}.setData(${JSON.stringify(crowdOf(9, 7, 5))}, [])`),
    ways = {
      'the key F at the fit': [`${M}.fit(false)`, () => pressF(ctx)],
      'the wheel at the far end of the zoom': [`${M}.zoomBy(0.01)`, wheel(400)],
      'a zoom too small to move it off': [`${M}.zoomBy(1.6)`, wheel(-2)],
      'the same notes taken again': [`${M}.fit(false)`, again],
    };
  const read = {};
  for (const [way, [view, act]] of Object.entries(ways)) read[way] = await restThrough(ctx, view, act);
  h.check(
    'and it stays while the mark is still under the resting pointer',
    Object.values(read).every((r) => isTold(r.before) && isTold(r.after) && r.after.hover === r.before.hover),
    JSON.stringify(read),
  );
}

Harness.main(async (h) => {
  const ctx = { h, E: (x) => h.evaluate(x), theme: h.opts.theme || 'dark' };
  await openTheMap(ctx);
  await theAuthorsOfACrowd(ctx);
  await theFurtherAuthors(ctx);
  await theCountBesideAWideBox(ctx);
  await aListOfACrowd(ctx);
  await theKeysInTheList(ctx);
  await aListOfManyAuthors(ctx);
  await theTitlesInTheList(ctx);
  await thePointerOnAMark(ctx);
  await h.evaluate(SEEN);
  await theAuthorsOnThePlate(ctx);
  await theOrderOfTheFaces(ctx);
  await theAuthorsOutOfForce(ctx);
  await theShapeOfOneAuthor(ctx);
  await anUnknownStatusOnItsOwn(ctx);
  await theMarksClearOfTheNumber(ctx);
  await aNoteOverACrowd(ctx);
  await aMarkAtTheReadersEdge(ctx);
  await theChosenNoteOfACrowd(ctx);
  await theMarksUnderTheNames(ctx);
  await theLettersOverTheMarks(ctx);
  await theKeysOnAMark(ctx);
  await aFingerOnAMark(ctx);
  await theNameOfAHeldFingerGoes(ctx);
  await theNameGoesAsTheMapMoves(ctx);
  await theNameGoesWithItsMark(ctx);
  await theNameStaysWithItsMark(ctx);
  h.check('no console error on the page', h.problems.length === 0, JSON.stringify(h.problems.slice(0, 3)));
});
