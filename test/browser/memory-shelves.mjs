#!/usr/bin/env node
// Headless browser checks of the Memory map's shelves and names on 180 invented
// notes (a stand-in asys written into the check's temporary folder): the four
// values of confidence and one nothing knows, in the map, the filters, the
// table and the reader; the dates and names at every turn, tilt and zoom at
// three widths: the dates outside the box, the names beside the ends of their rows.
//
//   node test/browser/memory-shelves.mjs [--out DIR] [--chrome PATH] [--theme light] [--only WIDTH]

import { writeFileSync, mkdirSync, chmodSync } from 'node:fs';
import path from 'node:path';
import { Harness, sleep } from './lib/harness.mjs';

const NOTES = 180;
const KINDS = ['decision', 'lesson', 'result', 'artefact', 'state'];
const KNOWN = ['measured', 'estimated', 'stated', 'unsourced'];
const OTHER = 'hearsay';
const SIDE_MOST = 70, // px a date on its line may go in a step, as in memory3d-near.mjs
  RESTARTS = 130, // times a date may fade in anew further off than that, in all the steps of one width
  JUDGED = 15000; // and the steps of dates on their lines that are judged at the least
// What the names of each window width are held to: `above` is the share that may stand on a plate seen from above, where
// the floor fills the map; `hides` the share of the marks those plates may lie on; `aside` the px a name that steps aside
// may go in one small step; `close` the share of the names whose rows are too close to tell whose they are. The map of
// 1100 is narrow between its two panels: while the floor is seen from its own height the names of both sides share one line.
// At 760, near the height of the floor, the row names go out and come back on the other edge; a column name that has slid
// home meanwhile is then pushed past its neighbour in one step: 72 there, and at that width alone.
const MOST = {
  1440: { above: 0.42, hides: 0.01, aside: 20, close: 0.2 },
  1100: { above: 0.75, hides: 0.02, aside: 80, close: 0.35 },
  760: { above: 0.42, hides: 0.01, aside: 72, close: 0.26 },
  412: { above: 0.42, hides: 0.01, aside: 120, close: 0.6 },
};

// Notes over twelve days, so a floor is a day and the newest is named with its date and "today".
// Most are "stated"; `other` gives some of them a value nothing knows.
function invented(other) {
  let s = 41;
  const rnd = (n) => (s = (s * 16807) % 2147483647) % n;
  const owners = ['Alder', 'Birch', 'Cedar', 'Dogwood', 'Elm', 'Fir'];
  const today = Math.floor((Date.now() - new Date().getTimezoneOffset() * 60000) / 86400000);
  const nodes = [];
  for (let i = 0; i < NOTES; i++) {
    const owner = owners[rnd(owners.length)],
      ns = i % 3 === 0 ? 'common/policy' : i % 3 === 1 ? 'topics/topic-' + rnd(5) : 'agents/' + owner.toLowerCase();
    const roll = rnd(10),
      status = i % 19 === 5 ? 'superseded' : i % 23 === 7 ? 'expired' : 'active';
    const confidence = other && i % 17 === 3 ? OTHER : roll < 5 ? 'stated' : KNOWN[rnd(4)];
    nodes.push({
      id: 'invented-' + String(i).padStart(4, '0'),
      title: 'Invented note ' + i + ' about a made-up matter',
      kind: KINDS[rnd(5)],
      namespace: ns,
      scope: ns,
      owner,
      date: new Date((today - (i < 4 ? 0 : rnd(12))) * 86400000).toISOString().slice(0, 10),
      confidence,
      status,
      excerpt: 'Invented.',
      task: null,
      topic: null,
    });
  }
  const names = [...new Set(nodes.map((n) => n.namespace))];
  return {
    schema: 1,
    generated_at: new Date().toISOString(),
    namespaces: names.map((name) => ({ name, count: nodes.filter((n) => n.namespace === name).length })),
    nodes,
    edges: [],
  };
}

async function openTheShelves(ctx) {
  const { h } = ctx;
  const E = (x) => h.evaluate(x);
  const bin = h.build();
  const theme = h.opts.theme || 'dark';
  const dir = h.tempDir('memory-shelves');
  const data = path.join(dir, 'graph.json'),
    asys = path.join(dir, 'asys'),
    bots = path.join(dir, 'bots'),
    notesDir = path.join(dir, 'notes');
  mkdirSync(notesDir, { recursive: true });
  mkdirSync(bots, { recursive: true });
  const write = (all) => {
    writeFileSync(data, JSON.stringify(all));
    for (const n of all.nodes)
      writeFileSync(
        path.join(notesDir, n.id),
        JSON.stringify({ ...n, superseded_by: null, body: 'An invented note about a made-up matter.' }),
      );
    return all;
  };
  writeFileSync(asys, `#!/bin/sh\ncase "$2" in graph) cat '${data}';; read) cat '${notesDir}'/"$3";; esac\n`);
  chmodSync(asys, 0o755);
  const cfg = h.writeConfig('shelves', {
    version: 1,
    source: { orcaCommand: path.join(dir, 'no-such-orca'), botsDir: bots },
    bots: [{ id: 'a', name: 'A' }],
    work: { asys: { bin: asys } },
  });
  ctx.all = write(invented(true));
  const srv = await h.serve(bin, ['-config', cfg, '-no-containers']);
  await h.browser({ ready: false });
  await h.viewport(1440, 900);
  const M = `document.querySelector('.mem-c3')._mem3`;
  const idle = () => h.until(`${M}.probe().idle`, 5000);
  const open = async (hash) => {
    await h.page('Page.navigate', { url: srv.base + hash });
    await E(`window.__left = true; location.reload()`);
    // the notes lie where no watch looks, so they are asked for, once the page has read what the server had
    const came = await h.until(
      `!window.__left && !document.documentElement.hasAttribute('data-veil') && !!document.querySelector('#tb-refresh') && !!document.querySelector('.mem-c3') && ${M}.probe().notes > 0`,
      20000,
    );
    // (not by its place, which moves while the bar of a new page fills)
    await E(`document.querySelector('#tb-refresh').click()`);
    const read = await h.until(`document.querySelector('#tb-refresh').getAttribute('aria-busy') === 'false'`, 20000);
    const ok = await h.until(
      `!!document.querySelector('.mem-c3') && ${M}.probe().notes === ${NOTES} && ${JSON.stringify(ctx.all.nodes.some((n) => n.confidence === OTHER))} === ${M}.frame().rows.some((r) => r.text === '${OTHER}')`,
      30000,
    );
    await E(`${M}.fit(false)`);
    await sleep(300);
    await idle();
    if (!came || !read || !ok) h.check('the page shows the notes just written', false, JSON.stringify({ came, read, ok }));
    return came && read && ok;
  };
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  Object.assign(ctx, { E, theme, write, M, idle, open, same });
}

async function theShelves(ctx) {
  const { h, E, theme, M, open, same } = ctx;
  h.check('the map holds the invented notes', await open('#/memory'));
  const rows = () => E(`${M}.frame().rows.map((r) => r.text)`);
  const SHELVES = ['Measured', 'Estimated', 'Stated', 'Unsourced', OTHER, 'Superseded', 'Expired'];
  h.check(
    'front to back: Measured, Estimated, Stated, Unsourced, an unknown value by its own text, Superseded, Expired',
    same(await rows(), SHELVES),
    JSON.stringify(await rows()),
  );
  const named = await E(`${M}.labels().filter((l) => l.role === 'row').map((l) => l.text).sort()`);
  h.check('every shelf is named on the map', same(named, SHELVES.slice().sort()), JSON.stringify(named));
  const shelfOf = (n) => (n.status === 'active' ? [...KNOWN, OTHER].indexOf(n.confidence) : n.status === 'superseded' ? 5 : 6);
  const wrong = await E(`${M}.marks().map((m) => [m.id, Number(m.cell.split('|')[1])])`);
  const byId = new Map(ctx.all.nodes.map((n) => [n.id, n]));
  const crowded = wrong.filter(([id, r]) => r !== shelfOf(byId.get(id)));
  h.check(
    'each note stands on the shelf of its own confidence, or of what took it out of force',
    wrong.length > 100 && crowded.length === 0,
    JSON.stringify(crowded.slice(0, 3)),
  );
  await h.shot(`memory-shelves-${theme}`);
  Object.assign(ctx, { rows });
}

async function theConfidenceFilter(ctx) {
  const { h, E, same } = ctx;
  const facet = () =>
    E(
      `[...document.querySelectorAll('input[data-facet="confidence"]')].map((i) => [i.dataset.value, i.closest('label').querySelector('.mem-f-label').textContent, Number(i.closest('label').querySelector('.mem-f-count').textContent)])`,
    );
  const count = (v) => ctx.all.nodes.filter((n) => n.confidence === v).length;
  const wantFacet = [
    ['measured', 'Measured'],
    ['estimated', 'Estimated'],
    ['stated', 'Stated'],
    ['unsourced', 'Unsourced'],
    [OTHER, OTHER],
  ].map(([v, l]) => [v, l, count(v)]);
  h.check(
    'the Confidence filter offers each value with its own count, the unknown one after Unsourced',
    same(await facet(), wantFacet),
    JSON.stringify(await facet()),
  );
}

async function theUnknownValueTicked(ctx) {
  const { h, E, M, same } = ctx;
  const marked = () => E(`(${M}.redraw(), ${M}.probe().shown)`);
  await E(`document.querySelector('input[data-facet="confidence"][data-value="${OTHER}"]').click()`);
  h.check(
    'ticking the unknown value shows its notes and no others',
    same(
      await marked(),
      ctx.all.nodes
        .filter((n) => n.confidence === OTHER)
        .map((n) => n.id)
        .sort(),
    ),
  );
  await E(`document.querySelector('input[data-facet="confidence"][data-value="${OTHER}"]').click()`);
  Object.assign(ctx, { marked });
}

async function theTable(ctx) {
  const { h, E, same } = ctx;
  await E(`[...document.querySelectorAll('.mem-seg button')].find((b) => b.textContent.includes('Table')).click()`);
  await E(`document.querySelector('th[data-key="confidence"] button').click()`);
  const cells = await E(`[...document.querySelectorAll('.mem-table tbody td[data-key="confidence"]')].map((t) => t.textContent)`);
  const order = cells.filter((v, i) => v !== cells[i - 1]);
  h.check(
    'sorted by confidence the table goes measured, estimated, stated, unsourced, then the unknown value',
    cells.length === NOTES && same(order, [...KNOWN, OTHER]),
    JSON.stringify(order),
  );
  const look = (value) =>
    E(
      `(() => { const p = [...document.querySelectorAll('.mem-table td[data-key="confidence"] .mem-pill')].find((x) => x.textContent === '${value}'), c = getComputedStyle(p); return [c.color, c.borderTopColor, p.className]; })()`,
    );
  const stated = await look('stated'),
    unknown = await look(OTHER);
  h.check(
    'stated looks like a plain value, not like a warning',
    stated[0] === unknown[0] && stated[1] === unknown[1],
    JSON.stringify([stated, unknown]),
  );
}

async function theReader(ctx) {
  const { h, E, same } = ctx;
  await E(`[...document.querySelectorAll('.mem-seg button')].find((b) => b.textContent.includes('Map')).click()`);

  const chip = async (id) => {
    await E(`location.hash = '#/memory/${id}'`);
    await h.until(`(document.querySelector('.mem-r-idrow .mem-id') || {}).textContent === '${id}'`, 8000);
    return E(
      `(() => { const of = (k) => [...document.querySelectorAll('.mem-chip')].find((c) => c.querySelector('.mem-chip-k').textContent === k).querySelector('.mem-chip-v'); return [of('Confidence').textContent, getComputedStyle(of('Confidence')).color === getComputedStyle(of('Owner')).color]; })()`,
    );
  };
  const one = (v) => ctx.all.nodes.find((n) => n.confidence === v && n.status === 'active').id;
  const said = [await chip(one('stated')), await chip(one(OTHER))];
  h.check(
    'the reader says Stated, and an unknown value by its own text, in the colour of any fact',
    same(said, [
      ['Stated', true],
      [OTHER, true],
    ]),
    JSON.stringify(said),
  );
}

// values no list knows that could be taken for something else: a confidence that spells a way out of
// force, two that spell one element id, and no value at all
async function valuesNoListKnows(ctx) {
  const { h, E, write, M, open, same } = ctx;
  const odd = ['expired', 'superseded', 'two words', 'two_words', ''],
    odds = invented(false);
  const takes = odds.nodes.filter((n) => n.status === 'active').slice(0, odd.length);
  takes.forEach((n, i) => {
    n.confidence = odd[i];
  });
  ctx.all = write(odds);
  await open('#/memory');
  const shelved = await E(
    `({ rows: ${M}.frame().rows.map((r) => r.text), of: Object.fromEntries(${M}.marks().map((m) => [m.id, Number(m.cell.split('|')[1])])) })`,
  );
  const named2 = [
    'Measured',
    'Estimated',
    'Stated',
    'Unsourced',
    'expired',
    'superseded',
    'two words',
    'two_words',
    'unknown',
    'Superseded',
    'Expired',
  ];
  h.check(
    'a confidence that says "expired" or "superseded" has a shelf of its own, apart from the notes out of force; an empty one reads as unknown, not as Unsourced',
    same(shelved.rows, named2) &&
      takes.every((n, i) => shelved.of[n.id] === named2.indexOf(odd[i] || 'unknown')) &&
      ctx.all.nodes.filter((n) => n.status === 'expired').every((n) => shelved.of[n.id] === named2.lastIndexOf('Expired')),
    JSON.stringify([shelved.rows, takes.map((n) => shelved.of[n.id])]),
  );
  Object.assign(ctx, { odd, takes });
}

async function twoValuesThatSpellOneName(ctx) {
  const { h, E, same, marked, odd, takes } = ctx;
  const boxes = await E(
    `['two words', 'two_words'].map((v) => { const i = document.querySelector('input[data-facet="confidence"][data-value="' + v + '"]'); return [i.id, i.closest('label').htmlFor]; })`,
  );
  const tickedAlone = [];
  for (const v of ['two words', 'two_words']) {
    const box = `document.querySelector('input[data-facet="confidence"][data-value="${v}"]')`;
    await E(`${box}.closest('label').querySelector('.mem-f-label').click()`);
    tickedAlone.push(same(await marked(), [takes[odd.indexOf(v)].id]));
    await E(`${box}.closest('label').querySelector('.mem-f-label').click()`);
  }
  h.check(
    'two unknown values that spell one element id have each their own box, ticked by their own words',
    boxes[0][0] !== boxes[1][0] && boxes.every(([id, of]) => id === of) && tickedAlone.every(Boolean),
    JSON.stringify([boxes, tickedAlone]),
  );
}

async function withoutTheUnknownValue(ctx) {
  const { h, write, open, same, rows } = ctx;
  ctx.all = write(invented(false));
  h.check('the map holds the notes without the unknown value', await open('#/memory'));
  h.check(
    'a shelf for an unknown value is there only while a note carries one; the known ones also when empty',
    same(await rows(), ['Measured', 'Estimated', 'Stated', 'Unsourced', 'Superseded', 'Expired']),
    JSON.stringify(await rows()),
  );
}

// In the page: every view in turn, drawn at once, and what its names and dates do there.
const sweepOf = (M) => `(() => {
    const m = ${M}, c = document.querySelector('.mem-c3-canvas'), b = c.getBoundingClientRect();
    const buttons = [...document.querySelectorAll('.mem-c3 .mem-ctl')].map((e) => { const r = e.getBoundingClientRect(); return { x: r.left - b.left, y: r.top - b.top, w: r.width, h: r.height }; });
    const hit = (p, q) => p.x < q.x + q.w && q.x < p.x + p.w && p.y < q.y + q.h && q.y < p.y + p.h;
    const res = { views: 0, cut: [], buttons: [], noToday: [], onNames: [], start: 0, wanted: 0, named: 0, overMarks: [], split: [] };
    for (const zoom of [1, 1.5, 0.7, 3]) for (const tilt of [0, 0.6, -0.49, -0.74, 1.01]) for (let turn = 0; turn < 72; turn++) {
      m.fit(false); m.zoomBy(zoom); m.orbit((turn * Math.PI) / 36, tilt); m.redraw(); res.views++;
      const at = [zoom, tilt, turn], labels = m.labels(), marks = m.marks().map((q) => ({ x: q.x - q.r, y: q.y - q.r, w: 2 * q.r, h: 2 * q.r }));
      for (const l of labels) {
        const q = l.box;
        if (q.x < 0 || q.y < 0 || q.x + q.w > b.width || q.y + q.h > b.height) res.cut.push([at, l.text, q]);
        if (buttons.some((u) => hit(q, u))) res.buttons.push([at, l.text]);
        if (l.role === 'title') continue;
        if (!l.plate && marks.some((u) => hit(q, u))) res.overMarks.push([at, l.text]);
        if (l.role === 'date') continue;
        for (const o of labels) if (o !== l && o.role !== 'title' && hit(q, o.box)) res.onNames.push([at, l.text, o.text]);
      }
      const n = labels.filter((l) => l.role === 'row').length, k = labels.filter((l) => l.role === 'column').length;
      if (zoom === 1 && !tilt && !turn) res.start = n + k;
      if (zoom === 1 && (!tilt || tilt === 0.6)) { res.wanted += 11; res.named += n + k; }
      // today's floor at the box's upright edges: all of them well inside the map, today is said, but for the moment its
      // date goes from one corner of the floor to the next: turned by 3 degrees either way it is there
      const today = () => m.labels().some((l) => l.role === 'date' && /today/.test(l.text)), turned = (by) => { m.orbit(by, 0); m.redraw(); const is = today(); m.orbit(-by, 0); m.redraw(); return is; };
      const f = m.floor(), tops = [[f.x0, f.zB], [f.x0, f.zF], [f.x1, f.zB], [f.x1, f.zF]].map(([x, z]) => m.screenOf(x, m.levels().pop(), z));
      // the shelf names share an end of their shelves, the kind names a side of the floor: none jumps across the table
      const spread = (role, i) => { const v = labels.filter((l) => l.role === role).map((l) => l.anchor[i]); return v.length ? Math.max(...v) - Math.min(...v) : 0; };
      if (zoom <= 1 && (spread('row', 0) > (f.x1 - f.x0) / 2 || spread('column', 2) > Math.abs(f.zB - f.zF) / 2)) res.split.push([at, Math.round(spread('row', 0)), Math.round(spread('column', 2))]);
      if (zoom <= 1 && tops.every((t) => t && t.y - b.top > 50 && t.y - b.top < b.height - 16 && t.x > b.left + 160 && t.x < b.right - 160) && !today() && !(turned(0.052) && turned(-0.052))) res.noToday.push([at]);
    }
    m.fit(false);
    const n = (x) => [x.length, x.slice(0, 4)];
    return { views: res.views, cut: n(res.cut), buttons: n(res.buttons), noToday: n(res.noToday), onNames: n(res.onNames), start: res.start, share: res.named / res.wanted, overMarks: n(res.overMarks), split: n(res.split) };
  })()`;

// The box's outline on the screen: the hull of its eight corners, at the canvas's own pixels.
const HULL = `(() => { const f = m.floor(), top = m.levels().pop(), p = []; for (const x of [f.x0, f.x1]) for (const y of [f.y, top]) for (const z of [f.zB, f.zF]) { const q = m.screenOf(x, y, z); p.push([q.x - b.left, q.y - b.top]); }
    p.sort((u, v) => u[0] - v[0] || u[1] - v[1]); const turn = (o, u, v) => (u[0] - o[0]) * (v[1] - o[1]) - (u[1] - o[1]) * (v[0] - o[0]); const half = (list) => { const h = []; for (const q of list) { while (h.length > 1 && turn(h[h.length - 2], h[h.length - 1], q) <= 0) h.pop(); h.push(q); } h.pop(); return h; };
    return [...half(p), ...half(p.slice().reverse())]; })()`;

// The 12 turns at both tilts and from above, the box fitted: what lies under a date or a name off a plate, which names
// stand on a plate (the ones over a mark), how many marks such a plate hides (their middle is under it) and which
// dates are on the box.
const twelveOf = (M) => `(() => {
    const m = ${M}, c = document.querySelector('.mem-c3-canvas'), b = c.getBoundingClientRect();
    const hit = (p, q) => p.x < q.x + q.w && q.x < p.x + p.w && p.y < q.y + q.h && q.y < p.y + p.h;
    const res = { views: 0, names: 0, under: [], plated: [], hides: 0, marks: 0, onBox: [], sizes: [] };
    for (const tilt of [0, 0.6, 2]) for (let turn = 0; turn < 12; turn++) {
      m.fit(false); m.orbit((turn * Math.PI) / 6, tilt); m.redraw(); res.views++;
      const hull = ${HULL}, marks = m.marks().map((q) => ({ x: q.x - q.r, y: q.y - q.r, w: 2 * q.r, h: 2 * q.r }));
      const inside = (x, y) => hull.every((u, i) => { const v = hull[(i + 1) % hull.length]; return (v[0] - u[0]) * (y - u[1]) - (v[1] - u[1]) * (x - u[0]) > 0.5; });
      const plates = m.labels().filter((l) => l.plate).map((l) => l.box);
      res.marks += marks.length;
      res.hides += marks.filter((u) => plates.some((q) => u.x + u.w / 2 > q.x && u.x + u.w / 2 < q.x + q.w && u.y + u.h / 2 > q.y && u.y + u.h / 2 < q.y + q.h)).length;
      for (const l of m.labels()) {
        const q = l.box, at = [tilt, turn, l.text];
        if (!l.plate && marks.some((u) => hit(q, u))) res.under.push(at);
        if (l.plate) res.plated.push(at);
        if (l.role !== 'date') res.names++;
        // from above the floors fill the map: the newest date may stand on them there
        if (l.role === 'date' && tilt < 2 && [[q.x, q.y], [q.x + q.w, q.y], [q.x, q.y + q.h], [q.x + q.w, q.y + q.h]].some(([x, y]) => inside(x, y))) res.onBox.push(at);
        if (l.role === 'row' || l.role === 'column') res.sizes.push(q.h);
      }
    }
    res.sizes = [...new Set(res.sizes)];
    m.fit(false);
    return res;
  })()`;

// Turned, tilted and zoomed in the smallest steps of a hand (a pixel of a drag, a hundredth of a zoom): on the screen no
// date and no corner of the box goes further in a step than the step itself moves the box about its middle, and two
// pixels; a name, which also moves apart from the others and in from the map's border, no further than half as much
// again and four pixels. A date that stands not at a corner of its floor but where its line meets the map's left side
// goes as fast as that line crosses there: no further than SIDE_MOST, however strong it is where it arrives, but where it
// starts again: at none, or with its copy left behind fading out where it was. Those times are counted. Where a date kept in the map or a
// name round the corner comes over a name, that one steps aside: counted, held to MOST, and in a turn of the fitted map
// only on a phone. A name that changes the side of the floor is gone in between, and comes and goes faint.
const steadyOf = (M) => `(() => {
    const m = ${M}, PX = 0.0058, res = { steps: 0, jumps: [], aside: [], named: 0, side: [0], judged: 0, restarts: [], leaps: [], pops: [], worst: 0, moved: 0 };
    const along = (q, l, d, old, at) => {
      if (q.alpha < 0.05) return;
      res.judged++;
      if (d <= ${SIDE_MOST}) { if (d > res.side[0]) res.side = [+d.toFixed(1), ...at]; return; }
      const left = old.some((o) => o.text === l.text && Math.hypot(o.box.x - q.box.x, o.box.y - q.box.y) <= ${SIDE_MOST});
      res[left || l.alpha <= 0.07 ? 'restarts' : 'leaps'].push([+d.toFixed(1), ...at, q.alpha, l.alpha]);
    };
    const f = m.floor(), onLine = ({ anchor: [x, , z] }) => Math.min(Math.abs(x - f.x0), Math.abs(x - f.x1)) > 1 || Math.min(Math.abs(z - f.zB), Math.abs(z - f.zF)) > 1;
    const look = () => { m.redraw(16); const o = m.screenOf(0, 0, 0); return { o, c: m.frame().corners, f: m.fading(), l: new Map(m.labels().filter((l) => l.role !== 'title').map((l) => [l.role + ' ' + l.text, l])) }; };
    const from = (p, o, b) => [p[0] + b.left - o.x, p[1] + b.top - o.y];
    const b = document.querySelector('.mem-c3-canvas').getBoundingClientRect(), last = new Map();
    const walk = (tag, n, step) => {
      let was = look();
      last.clear();
      for (let i = 0; i < n; i++) {
        step();
        const now = look();
        res.steps++;
        let hand = 0;
        now.c.forEach((p, k) => { const q = was.c[k]; if (!p || !q) return; const u = from(p, now.o, b), v = from(q, was.o, b); hand = Math.max(hand, Math.hypot(u[0] - v[0], u[1] - v[1])); });
        res.moved = Math.max(res.moved, hand);
        const far = (what, d) => { res.worst = Math.max(res.worst, d - hand); if (d > hand + 2) res.jumps.push([tag, i, what, +d.toFixed(1), +hand.toFixed(1)]); };
        now.c.forEach((p, k) => { const q = was.c[k]; if (p && q) far('corner ' + k, Math.hypot(p[0] - q[0], p[1] - q[1])); });
        for (const [k, l] of now.l) { const q = was.l.get(k); if (!q) continue; const d = Math.hypot(l.box.x - q.box.x, l.box.y - q.box.y); if (k.startsWith('date') && (onLine(q) || onLine(l))) along(q, l, d, now.f, [tag, i, k]); else if (k.startsWith('date')) far(k, d); else if (Math.min(q.alpha, l.alpha) >= 0.3) { res.named++; if (d > hand * 1.5 + 4) res.aside.push([tag, i, k, +d.toFixed(1), +hand.toFixed(1)]); } }
        for (const [k, l] of now.l) { const q = last.get(k); if (q && i - q.i < 12 && !k.startsWith('date') && Math.hypot(l.anchor[0] - q.anchor[0], l.anchor[2] - q.anchor[2]) > 1 && l.alpha >= 0.4 && q.alpha >= 0.4) res.pops.push([tag, i, k, q.alpha, l.alpha]); last.set(k, { ...l, i }); }
        was = now;
      }
    };
    for (const zoom of [1, 1.6]) for (const tilt of [0, 0.6]) { m.fit(false); m.zoomBy(zoom); m.orbit(0, tilt); walk('turn at zoom ' + zoom + ' tilt ' + tilt, 1084, () => m.orbit(PX, 0)); }
    for (let t = 0; t < 12; t++) { m.fit(false); m.orbit((t * Math.PI) / 6, -2); walk('tilt at turn ' + t, 302, () => m.orbit(0, PX)); }
    for (let t = 0; t < 12; t++) { m.fit(false); m.orbit((t * Math.PI) / 6, 0); m.zoomBy(0.6); walk('zoom at turn ' + t, 320, () => m.zoomBy(1.005)); }
    m.fit(false);
    return { ...res, restarts: [res.restarts.length, res.restarts.slice(0, 4)], leaps: [res.leaps.length, res.leaps.slice(0, 4)], n: res.jumps.length, jumps: res.jumps.sort((p, q) => q[3] - q[4] - p[3] + p[4]).slice(0, 6), tags: [...new Set(res.jumps.map((j) => j[0]))].length, aside: [res.aside.length, res.aside.filter((j) => j[0].startsWith('turn at zoom 1 ')).length, res.aside.sort((p, q) => q[3] - q[4] - p[3] + p[4]).slice(0, 4)], pops: res.pops.slice(0, 4) };
  })()`;

// Every name off a plate stands nearer the middle of its own row or column than any other's, on the floor's edge it
// stands at (by its middle or its nearest side, two pixels either way), where the rows are as far apart as the names
// need (the others are counted: `close`); and the names of one side stand in the order of their rows.
const besideOf = (M) => `(() => {
    const m = ${M}, b = document.querySelector('.mem-c3-canvas').getBoundingClientRect(), res = { names: 0, close: 0, astray: [], order: [] };
    for (const tilt of [0, 0.3, 0.6]) for (let turn = 0; turn < 72; turn++) {
      m.fit(false); m.orbit((turn * Math.PI) / 36, tilt); m.redraw();
      const s = m.strips(), f = m.floor();
      for (const [role, all, i] of [['row', s.rows, 0], ['column', s.cols, 2]]) {
        const ls = m.labels().filter((l) => l.role === role && !l.plate), seen = [];
        for (const l of ls) {
          const spots = all.map((q) => { const w = q.world, a = l.anchor.slice(); a[2 - i] = role === 'row' ? (w.z0 + w.z1) / 2 : (w.x0 + w.x1) / 2; const p = m.screenOf(...a); return { text: q.text, x: p.x - b.left, y: p.y - b.top }; });
          const off = (p) => Math.hypot(l.box.x + l.box.w / 2 - p.x, l.box.y + l.box.h / 2 - p.y), own = spots.find((p) => p.text === l.text), side = (p) => Math.hypot(Math.max(l.box.x - p.x, 0, p.x - l.box.x - l.box.w), Math.max(l.box.y - p.y, 0, p.y - l.box.y - l.box.h)), rest = spots.filter((p) => p !== own), other = Math.min(...rest.map(off));
          res.names++;
          const apart = spots.every((p, k) => !k || Math.abs(p.x - spots[k - 1].x) > 72 || Math.abs(p.y - spots[k - 1].y) > 15);
          if (!apart) res.close++;
          else if (off(own) > other + 2 && side(own) > Math.min(...rest.map(side)) + 2) res.astray.push([tilt, turn, l.text, Math.round(off(own)), Math.round(other)]);
          seen.push([spots.indexOf(own), l.box.x + l.box.w / 2, l.box.y + l.box.h / 2, spots]);
        }
        if (seen.length < 3) continue;
        const e = seen[0][3], dx = e[e.length - 1].x - e[0].x, dy = e[e.length - 1].y - e[0].y;
        const by = seen.slice().sort((p, q) => p[0] - q[0]).map((p) => p[1] * dx + p[2] * dy);
        if (by.some((v, k) => k && v <= by[k - 1])) res.order.push([tilt, turn, role]);
      }
    }
    m.fit(false);
    return { ...res, astray: [res.astray.length, res.astray.slice(0, 4)], order: [res.order.length, res.order.slice(0, 4)] };
  })()`;

// Zoomed in, and fitted from high up, names have no place beside the marks and stand on plates: none over a mark the
// person has chosen, points at with the mouse or walks to with the arrow keys. There the name stays, faint and without
// its plate. The mark is brought under a plate's place: the views where, with nothing pointed at, a plate lies over it,
// each with that name.
const coversOf = (M, ids) => `(() => {
    const m = ${M}, res = [];
    const want = ${ids ? `new Set(${JSON.stringify(ids)})` : 'null'};
    for (const [zoom, tilt] of [[1, 1.01], [1.6, 0], [2.4, 0], [3, 0]]) for (let turn = 0, n = 0; turn < 36 && n < 5; turn++) {
      m.fit(false); m.zoomBy(zoom); m.orbit((turn * Math.PI) / 18, tilt); m.redraw();
      const plates = m.labels().filter((l) => l.plate), over = (k) => plates.find(({ box: q }) => k.x > q.x && k.x < q.x + q.w && k.y > q.y && k.y < q.y + q.h);
      for (const k of m.marks()) if (!k.crowd && (!want || want.has(k.id)) && over(k)) { n++; res.push([k.id, zoom, turn, tilt, over(k).text]); if (!want) break; }
    }
    m.fit(false);
    return res;
  })()`;

// Zooms in, then chooses, points at and walks to marks under the plates' places.
function pointedProbe(ctx) {
  const { h, E, M, idle } = ctx;
  const covers = (ids) => E(coversOf(M, ids));
  const viewAt = (zoom, turn, tilt) =>
    E(`(() => { const m = ${M}; m.fit(false); m.zoomBy(${zoom}); m.orbit(${(turn * Math.PI) / 18}, ${tilt}); m.redraw(); })()`);
  const over = (id) =>
    E(`(() => { const m = ${M}, k = m.marks().find((q) => q.id === '${id}'), p = m.probe(); return { hover: p.hover, cursor: p.cursor, selected: p.selected, at: k && k.x + ',' + k.y,
    n: k ? m.labels().filter((l) => l.plate || l.role === 'title').filter(({ box: q }) => q.x < k.x + k.r && k.x - k.r < q.x + q.w && q.y < k.y + k.r && k.y - k.r < q.y + q.h).map((l) => l.text) : null,
    names: m.labels().filter((l) => l.role !== 'title').map((l) => [l.text, l.alpha]) }; })()`);
  const pointed = async () => {
    const res = { chosen: 0, hovered: 0, walked: 0, covered: /** @type {unknown[][]} */ ([]), gone: /** @type {unknown[][]} */ ([]) };
    await E(`${M}.select(null)`);
    const spots = await covers();
    const told = (how, id, o, name) => {
      res[how]++;
      if (o.n === null || o.n.length) res.covered.push([how, id, o.n]);
      const alpha = o.names.find(([text]) => text === name)?.[1];
      if (!(alpha > 0.1 && alpha < 0.35)) res.gone.push([how, id, name, alpha]);
    };
    for (const [id, zoom, turn, tilt, name] of spots.filter((_, i) => i % 5 < 3)) {
      await viewAt(zoom, turn, tilt);
      await E(`${M}.select('${id}'); ${M}.redraw()`);
      const o = await over(id);
      if (o.selected === id) told('chosen', id, o, name);
      await E(`${M}.select(null); ${M}.redraw()`);
      const xy = await E(`(() => { const p = ${M}.nodeScreenRect('${id}'); return [p.x, p.y]; })()`);
      await h.mouse('mouseMoved', xy[0], xy[1]);
      await idle();
      const hov = (await over(id)).hover; // a mark in front may lie at the same place: that one is pointed at
      if (hov) told('hovered', hov, await over(hov), name);
      await h.mouse('mouseMoved', 5, 5);
      await idle();
    }
    // from a chosen note the arrow keys walk its related ones: a view is taken where a plate would lie over the first
    for (const n of ctx.all.nodes.filter((q) => q.status === 'active').slice(0, 40)) {
      if (res.walked >= 4) break;
      await E(`${M}.fit(false); ${M}.select('${n.id}'); document.querySelector('.mem-c3').focus()`);
      await h.key('ArrowRight');
      const first = await E(`${M}.probe().cursor`);
      await E(`${M}.select(null)`);
      if (!first) continue;
      const spot = (await covers([first]))[0];
      if (!spot) continue;
      await viewAt(spot[1], spot[2], spot[3]);
      await E(`${M}.select('${n.id}'); document.querySelector('.mem-c3').focus()`);
      await h.key('ArrowRight');
      await idle();
      const o = await over(first);
      if (o.cursor === first) told('walked', first, o, spot[4]);
    }
    await E(`${M}.select(null); ${M}.fit(false)`);
    return res;
  };
  return pointed;
}

// Turned all round, tilted and zoomed, at three widths.
function theViewProbes(ctx) {
  const { E, write, M } = ctx;
  ctx.all = write(invented(false));
  const sweep = () => E(sweepOf(M));
  const twelve = () => E(twelveOf(M));
  const steady = () => E(steadyOf(M));
  const beside = () => E(besideOf(M));
  Object.assign(ctx, { sweep, twelve, steady, beside, pointed: pointedProbe(ctx) });
}

async function theMapAtThisWidth(ctx) {
  const { h, open, w, ht } = ctx;
  await h.viewport(w, ht);
  await sleep(400);
  // the bare address, with no status ticked, shows every note
  h.check(`${w}: the map is shown`, await open('#/memory'));
}

async function asFirstShown(ctx) {
  const { h, sweep, w } = ctx;
  const r = await sweep();
  h.check(
    `${w}: every date and name is whole inside the map at every turn, tilt and zoom`,
    r.views === 1440 && r.cut[0] === 0,
    JSON.stringify(r.cut),
  );
  h.check(`${w}: no date or name lies under the map's buttons`, r.buttons[0] === 0, JSON.stringify(r.buttons));
  h.check(`${w}: the newest date is named wherever its floor's corner is in sight`, r.noToday[0] === 0, JSON.stringify(r.noToday));
  h.check(
    `${w}: every shelf and kind is named at the start view, and at every turn of the fitted map`,
    r.start === 11 && r.share > 0.99,
    JSON.stringify([r.start, r.share]),
  );
  h.check(`${w}: no name lies on another name or on a date`, r.onNames[0] === 0, JSON.stringify(r.onNames));
  h.check(`${w}: a date or name that lies over a mark stands on its plate`, r.overMarks[0] === 0, JSON.stringify(r.overMarks));
  h.check(`${w}: the shelf names stay together, and the kind names`, r.split[0] === 0, JSON.stringify(r.split));
}

async function atTwelveTurns(ctx) {
  const { h, twelve, w } = ctx;
  const turns = await twelve(),
    plated = (above) => turns.plated.filter((q) => (q[0] === 2) === above).length;
  h.check(
    `${w}: fitted, at 12 turns and three tilts, no mark lies under a date, nor under a name off its plate`,
    turns.views === 36 && turns.under.length === 0,
    JSON.stringify(turns.under.slice(0, 4)),
  );
  h.check(
    `${w}: there few names stand on a plate, all have one size, and every date is outside the box`,
    plated(false) <= (0.08 * turns.names * 2) / 3 &&
      plated(true) <= (MOST[w].above * turns.names) / 3 &&
      turns.sizes.length === 1 &&
      turns.onBox.length === 0,
    JSON.stringify([plated(false), plated(true), turns.names, turns.plated.slice(0, 4), turns.sizes, turns.onBox.slice(0, 4)]),
  );
  h.check(
    `${w}: and the plates hide ${100 * MOST[w].hides} marks in a hundred at the most`,
    turns.marks > 1000 && turns.hides <= MOST[w].hides * turns.marks,
    JSON.stringify([turns.hides, turns.marks]),
  );
}

async function turnedAndZoomed(ctx) {
  const { h, steady, w } = ctx;
  const still = await steady();
  h.check(
    `${w}: turned, tilted and zoomed in small steps, no date or corner of the box jumps, and no name but the few that step aside`,
    still.steps > 9000 &&
      still.n === 0 &&
      still.aside[0] <= (w === 412 ? 0.006 : 0.002) * still.named &&
      still.aside[1] <= (w === 412 ? 20 : 0),
    JSON.stringify(still),
  );
  console.log(`  ${w}: dates on their lines, ${still.judged} steps judged, furthest ${still.side[0]} px, ${still.restarts[0]} restarts`);
  h.check(
    `${w}: a date on its line at the map's side goes along it, never further in a step than ${SIDE_MOST} px`,
    still.judged > JUDGED && still.leaps[0] === 0,
    JSON.stringify([still.judged, still.side, still.leaps]),
  );
  h.check(`${w}: and comes anew further off ${RESTARTS} times at the most`, still.restarts[0] <= RESTARTS, JSON.stringify(still.restarts));
  h.check(
    `${w}: a name that steps aside goes no further than ${MOST[w].aside} px in a step`,
    still.aside[2].every((j) => j[3] - j[4] <= MOST[w].aside),
    JSON.stringify(still.aside),
  );
  h.check(`${w}: a name that goes to the other side of the floor fades out and in`, still.pops.length === 0, JSON.stringify(still.pops));
}

async function nearItsOwnRow(ctx) {
  const { h, beside, w } = ctx;
  const own = await beside();
  h.check(
    `${w}: each name stands nearer its own row or column than any other, in their order`,
    own.names > 1000 && own.close <= MOST[w].close * own.names && own.astray[0] === 0 && own.order[0] === 0,
    JSON.stringify(own),
  );
}

async function zoomedIn(ctx) {
  const { h, pointed, w } = ctx;
  const under = await pointed();
  h.check(
    `${w}: zoomed in, no plate covers the chosen mark, the one under the pointer or the one the arrow keys walk to`,
    under.chosen > 0 && under.hovered > 0 && under.walked > 0 && under.covered.length === 0,
    JSON.stringify(under),
  );
  h.check(`${w}: the name that lies over such a mark is still there, faint`, under.gone.length === 0, JSON.stringify(under.gone));
}

async function picturesAtThisWidth(ctx) {
  const { h, E, theme, M, w } = ctx;
  if (h.opts.out) {
    for (const [t, tilt] of [0, 0.6].entries())
      for (let turn = 0; turn < 12; turn++) {
        await E(`(() => { const m = ${M}; m.fit(false); m.orbit(${(turn * Math.PI) / 6}, ${tilt}); m.redraw(); })()`);
        await h.shot(`memory-turn-${w}-tilt${t}-${String(turn).padStart(2, '0')}-${theme}`);
      }
    await E(`${M}.fit(false)`);
  }
}

async function atThreeWidths(ctx) {
  const { h, E, theme, M, open, sweep, twelve, steady, beside, pointed } = ctx;
  const only = Number(h.opts.only) || 0;
  for (const [w, ht] of [
    [1440, 900],
    [1100, 720],
    [760, 900],
    [412, 839],
  ].filter(([v]) => !only || v === only)) {
    const ctx = { h, E, theme, M, open, sweep, twelve, steady, beside, pointed, w, ht };
    await theMapAtThisWidth(ctx);
    await asFirstShown(ctx);
    await atTwelveTurns(ctx);
    await turnedAndZoomed(ctx);
    await nearItsOwnRow(ctx);
    await zoomedIn(ctx);
    await picturesAtThisWidth(ctx);
  }
}

function noConsoleError(ctx) {
  const { h } = ctx;
  h.check('no console error on the page', h.problems.length === 0, JSON.stringify(h.problems.slice(0, 3)));
}

Harness.main(async (h) => {
  const ctx = { h };
  await openTheShelves(ctx);
  await theShelves(ctx);
  await theConfidenceFilter(ctx);
  await theUnknownValueTicked(ctx);
  await theTable(ctx);
  await theReader(ctx);
  await valuesNoListKnows(ctx);
  await twoValuesThatSpellOneName(ctx);
  await withoutTheUnknownValue(ctx);
  theViewProbes(ctx);
  await atThreeWidths(ctx);
  noConsoleError(ctx);
});
