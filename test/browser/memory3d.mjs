#!/usr/bin/env node
// Headless browser checks of the Memory shelves (columns the kind, rows the reliability, one shape
// and colour per author), on the program's INVENTED demo notes.
//
//   node test/browser/memory3d.mjs [--out DIR] [--chrome PATH] [--theme light]
//
// It checks: the map draws one mark per demo note; there is no 2D | 3D switch, no
// legend and no help text; the names of the shelves (five kinds, six reliabilities, dates) keep
// their place relative to the point they name after the map is turned by a drag;
// the rotation centre is the table centre and stays so after select, select
// another and unselect; clicking a mark dims the others and keeps the notes of the
// same scope and the replaced / replacing notes lit; no console error and no
// foreign request.

import { Harness, sleep } from './lib/harness.mjs';

const SWEEP_DRAGS = [
  [170, 0],
  [170, 60],
  [170, 60],
  [-400, -110],
  [-200, 130],
  [260, -150],
  [-330, 150],
  [0, 160],
  [0, -160],
  [0, -160],
  [360, 0],
  [-360, 0],
  [-360, 90],
  [220, -220],
];

async function openTheStudioMap(ctx) {
  const { h } = ctx;
  const E = (x) => h.evaluate(x);
  const bin = h.build();
  const requests = [];
  const msgHook = (msg) => {
    if (msg.method === 'Network.requestWillBeSent') requests.push(msg.params.request.url);
  };
  const themeName = h.opts.theme || 'dark';
  const srv = await h.serve(bin, ['-example', 'studio', '-no-containers']);
  const graph = await (await fetch(srv.base + 'api/v3/memory/graph')).json();
  const notes = graph.nodes;
  const edges = graph.edges || [];
  await h.browser({ ready: false, onMessage: msgHook });
  await h.page('Network.enable');
  await h.viewport(1512, 982);
  const settled = `!document.documentElement.hasAttribute('data-veil')`;
  const M = `document.querySelector('.mem-c3')._mem3`;
  const near = (a, b, d = 1.5) => Math.abs(a - b) <= d;
  const open = async () => {
    // the bare address shows every note: the shelves are checked with all of them on
    await h.page('Page.navigate', { url: srv.base + '#/memory' });
    await E(`location.reload()`);
    return h.until(
      `${settled} && document.body.dataset.section === 'memory' && !!document.querySelector('.mem-c3') && ${M}.probe().notes > 0`,
      20000,
    );
  };
  Object.assign(ctx, { E, requests, themeName, srv, notes, edges, M, near, open });
  theShelfNames(ctx);
  theMapHands(ctx);
  const reset = () => E(`['left', 'right', 'dim', 'view'].forEach((k) => localStorage.removeItem('agent-monitor.v3.memory.' + k))`);

  await h.page('Page.navigate', { url: srv.base + '#/memory' });
  await h.until(`${settled} && document.body.dataset.section === 'memory'`, 20000);
  await reset();
  h.check('the Memory page opens with the map', await open());
  await sleep(600);
  await ctx.idle();
}

// The columns and rows of the shelves, as the page calls them, and the row a note belongs on.
function theShelfNames(ctx) {
  const KINDS = ['decision', 'lesson', 'result', 'artefact', 'state'],
    KIND_NAMES = ['Decision', 'Lesson', 'Result', 'Artefact', 'State'];
  const ROWS = ['measured', 'estimated', 'stated', 'unsourced', 'superseded', 'expired'],
    ROW_NAMES = ['Measured', 'Estimated', 'Stated', 'Unsourced', 'Superseded', 'Expired'];
  const rowOfNote = (n) => ROWS.indexOf(n.status === 'superseded' || n.status === 'expired' ? n.status : n.confidence);
  Object.assign(ctx, { KINDS, KIND_NAMES, ROWS, ROW_NAMES, rowOfNote });
}

function theMapHands(ctx) {
  const { h, E, M } = ctx;
  // wait until the map has drawn a frame and has no frame pending
  const idle = () => h.until(`${M}.probe().idle`, 5000);
  const probe = () => E(`${M}.probe()`);
  const labels = () => E(`${M}.labels()`);
  // a drag of the left button on an empty part of the map (turns the table)
  const turn = async (dx, dy) => {
    const r = await E(
      `(() => { const r = document.querySelector('.mem-c3-canvas').getBoundingClientRect(); return [r.left + 40, r.bottom - 40]; })()`,
    );
    await h.move(r[0], r[1], 2);
    await h.mouse('mousePressed', r[0], r[1]);
    await h.mouse('mouseMoved', r[0] + dx / 2, r[1] + dy / 2, { buttons: 1 });
    await h.mouse('mouseMoved', r[0] + dx, r[1] + dy, { buttons: 1 });
    await h.mouse('mouseReleased', r[0] + dx, r[1] + dy);
    await sleep(150);
    await idle();
  };
  const clickNote = async (id) => {
    const p = await E(`${M}.nodeScreenRect(${JSON.stringify(id)})`);
    await h.move(p.x, p.y, 3);
    await h.click(p.x, p.y);
    await sleep(250);
    await idle();
  };
  Object.assign(ctx, { idle, probe, labels, turn, clickNote });
}

async function oneMarkPerNote(ctx) {
  const { h, E, notes, M, probe } = ctx;
  const p0 = await probe();
  h.check('the map is built once as the page loads: nothing changes its size after the notes come', p0.builds === 1, String(p0.builds));
  const refit = await E(
    `(() => { const m = ${M}, n = m.probe().searches; m.fit(false); m.redraw(); m.orbit(0.3, 0); m.redraw(); m.fit(false); m.redraw(); return [n, m.probe().searches]; })()`,
  );
  h.check(
    'the distance of the fit is looked for once in a load, and never by Fit or a turn',
    refit.join() === '1,1',
    JSON.stringify(refit),
  );
  // on a busy machine the notes come before the map is told its size: a second map is given them at once
  const early = await E(`(async () => {
    const { createMap3D } = await import('/v3/memory/map3d.js');
    const g = await (await fetch('/api/v3/memory/graph')).json();
    const map = createMap3D({ onSelect() {} });
    const box = document.createElement('div');
    box.style.cssText = 'position:fixed;left:0;top:0;width:640px;height:480px;visibility:hidden';
    box.append(map.root);
    document.body.append(box);
    map.setData(g.nodes, g.edges || []);
    await new Promise((r) => setTimeout(r, 400));
    const out = [map.probe().builds, map.frame().w, map.frame().h];
    map.destroy();
    box.remove();
    return out;
  })()`);
  h.check('notes that come before the first size are built once, at that size', early.join() === '1,640,480', JSON.stringify(early));
  h.check('the map holds one mark per demo note', p0.notes === notes.length && notes.length > 0, JSON.stringify([p0.notes, notes.length]));
  h.check(
    'the map has drawn marks (pixels on the canvas, marks projected)',
    p0.drawn > 0 && (await E(`${M}.pixels()`)) > 50,
    String(p0.drawn),
  );
  h.check(
    'every note has a place on the screen',
    await E(`${JSON.stringify(notes.map((n) => n.id))}.every((id) => ${M}.hasNote(id) && !!${M}.itemPoint(id))`),
  );
  h.check(
    'there is no 2D | 3D switch',
    await E(`!document.querySelector('.mem-seg[aria-label="Dimensions"]') && !document.querySelector('.mem-map')`),
  );
  h.check('there is no legend and no help text', await E(`!document.querySelector('.mem-legend, .mem-legend-head, .mem-help')`));
}

async function theAxisNames(ctx) {
  const { h, E, themeName, M, near, labels, KIND_NAMES, ROW_NAMES } = ctx;
  await h.shot(`memory-3d-table-${themeName}-1512x982`);

  // the names of the table follow the points they name
  const placed = async (tag) => {
    const ls = await labels();
    const bad = [];
    const left = await E(`document.querySelector('.mem-c3-canvas').getBoundingClientRect().left`);
    for (const l of ls) {
      const s = await E(`${M}.screenOf(${l.anchor.join(',')})`);
      // a date stands level with its floor, to the left of it; a name stands off the point it names, on the floor's
      // edge, outside the floor (memory-shelves.mjs: nearer its own row than any other, at every turn)
      const placedAt =
        s &&
        (l.role === 'date'
          ? near(l.y - 4, s.y) && Math.abs(l.x - s.x) >= 7
          : Math.hypot(l.box.x + l.box.w / 2 + left - s.x, l.y - 4 - s.y) < 200);
      if (!s || !near(l.ax, s.x) || !placedAt) bad.push([tag, l.role, l.text, l.x, l.y, s]);
    }
    return { ls, bad };
  };
  const roles = (ls) => ['column', 'row', 'date'].map((r) => ls.filter((l) => l.role === r).length);
  const before = await placed('before');
  h.check(
    'the table names its five kinds, its six reliabilities and some dates',
    roles(before.ls)[0] === 5 && roles(before.ls)[1] === 6 && roles(before.ls)[2] >= 1,
    JSON.stringify(roles(before.ls)),
  );
  // the depth axis is the reliability, front to back (the nearest row is the lowest on the screen); along the bottom the kind, left to right
  const rowNames = before.ls
    .filter((l) => l.role === 'row')
    .sort((a, b) => b.y - a.y)
    .map((l) => l.text);
  h.check(
    'the depth axis is Measured, Estimated, Stated, Unsourced, Superseded, Expired, front to back',
    JSON.stringify(rowNames) === JSON.stringify(ROW_NAMES),
    JSON.stringify(rowNames),
  );
  const colNames = before.ls
    .filter((l) => l.role === 'column')
    .sort((a, b) => a.x - b.x)
    .map((l) => l.text);
  h.check(
    'the bottom axis is Decision, Lesson, Result, Artefact, State, left to right',
    JSON.stringify(colNames) === JSON.stringify(KIND_NAMES),
    JSON.stringify(colNames),
  );
  h.check(
    'each date stands beside its corner of the box, each name by the point it names',
    before.bad.length === 0,
    JSON.stringify(before.bad.slice(0, 3)),
  );
  Object.assign(ctx, { placed, before });
}

async function theRowsHaveRoom(ctx) {
  const { h, E, M, labels } = ctx;
  const rowsApart = async () => {
    const all = await labels(),
      boxes = all.filter((l) => l.role === 'row').map((l) => l.box);
    const apart = boxes.every((a, i) =>
      boxes.every((b, j) => i === j || !(a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h)),
    );
    return { n: boxes.length, ok: apart, ys: boxes.map((b) => [Math.round(b.x), Math.round(b.y)]), all };
  };
  const r0 = await rowsApart();
  h.check('row names do not overlap at the start view', r0.n >= 1 && r0.ok, JSON.stringify(r0.ys));
  const fl = await E(`${M}.floor()`);
  const sp = async (x, z) => E(`${M}.screenOf(${x}, ${fl.y}, ${z})`);
  const fa = await sp(fl.x0, fl.zF),
    fb = await sp(fl.x0, fl.zB),
    fc = await sp(fl.x1, fl.zF);
  const depthPx = Math.abs(fa.y - fb.y),
    widthPx = Math.abs(fc.x - fa.x);
  h.check(
    'the floor depth on screen at the start is at least 25% of its width',
    depthPx >= 0.25 * widthPx,
    JSON.stringify([depthPx, widthPx]),
  );
  Object.assign(ctx, { rowsApart, r0 });
}

async function throughManyDrags(ctx) {
  const { h, E, labels, turn, KIND_NAMES, ROW_NAMES, rowsApart, r0 } = ctx;
  await turn(120, -30);
  const r1 = await rowsApart();
  await turn(-200, 45);
  const r2 = await rowsApart();
  h.check('row names do not overlap after two drags', r1.ok && r2.ok, JSON.stringify([r1.ys, r2.ys]));
  // in every view the person can turn to, each name drawn is whole, inside the map, of one size and apart from the
  // others; one without room by its own row or column is left out, seldom: the sweep turns both ways, steep and flat
  const wantRows = ROW_NAMES;
  h.check(
    'all six reliability names are drawn at the start view and after the two drags',
    r0.n === 6 && r1.n === 6 && r2.n === 6,
    JSON.stringify([r0.n, r1.n, r2.n]),
  );
  const sweepBad = [];
  let sweepNamed = 0;
  const [mapW, mapH] = await E(
    `(() => { const r = document.querySelector('.mem-c3-canvas').getBoundingClientRect(); return [r.width, r.height]; })()`,
  );
  const lies = (q, b) => q.x < b.x + b.w && b.x < q.x + q.w && q.y < b.y + b.h && b.y < q.y + q.h;
  const judgeName = (tag, all, l) => {
    const b = l.box;
    if (b.h < 14 - 0.01) sweepBad.push([tag, 'smaller than 9 px', l.text, b.h]);
    if (b.x < 0 || b.y < 0 || b.x + b.w > mapW || b.y + b.h > mapH) sweepBad.push([tag, 'leaves the map', l.text, b]);
    for (const q of all) if (q !== l && lies(q.box, b)) sweepBad.push([tag, 'covers', l.text, q.text, b, q.box]);
  };
  const sweepOne = async (tag) => {
    const all = await labels(),
      lvs = all.filter((l) => l.role === 'row');
    const cols = all.filter((l) => l.role === 'column');
    sweepNamed += lvs.length + cols.length;
    if (new Set(lvs.map((l) => l.text)).size !== lvs.length || !lvs.every((l) => wantRows.includes(l.text)))
      sweepBad.push([tag, 'row names drawn', lvs.map((l) => l.text)]);
    if (new Set(cols.map((l) => l.text)).size !== cols.length || !cols.every((l) => KIND_NAMES.includes(l.text)))
      sweepBad.push([tag, 'column names drawn', cols.map((l) => l.text)]);
    for (const l of [...lvs, ...cols]) judgeName(tag, all, l);
  };
  for (const [dx, dy] of SWEEP_DRAGS) {
    await turn(dx, dy);
    await sweepOne(`drag ${dx},${dy}`);
  }
  h.check(
    'after fourteen drags (both ways, steep and flat) four of five axis names are drawn, each inside the map, apart from the others and at least 9 px',
    sweepBad.length === 0 && sweepNamed >= 0.8 * 11 * SWEEP_DRAGS.length,
    JSON.stringify([sweepNamed, sweepBad.slice(0, 4)]),
  );
  Object.assign(ctx, { r1, r2 });
}

async function theWholeMapAtTheStart(ctx) {
  const { h, E, M, idle, labels } = ctx;
  await E(`${M}.fit(false)`);
  await sleep(300);
  await idle();
  // the whole map stands inside its panel: every corner of the table (so the top plane), every row name's point and every
  // column name's point, with room for the name's text (a row name is 12.5 px high, a column name too) and a margin
  const frameBad = async (why, rows = true) => {
    const f = await E(`${M}.frame()`),
      bad = [];
    const inb = (p, mx, my) => p && p[0] >= mx && p[0] <= f.w - mx && p[1] >= my && p[1] <= f.h - my;
    f.corners.forEach((p, i) => {
      if (!inb(p, 2, 2)) bad.push([why, 'corner', i, p]);
    });
    f.top.forEach((p, i) => {
      if (!inb(p, 2, 2)) bad.push([why, 'top plane', i, p]);
    });
    if (rows) {
      f.rows.forEach((r) => {
        if (!inb(r.p, 2, 8)) bad.push([why, 'row', r.text, r.p]);
      });
      f.cols.forEach((c) => {
        if (!inb(c.p, 2, 8)) bad.push([why, 'column', c.text, c.p]);
      });
    }
    return { bad, f };
  };
  const fr0 = await frameBad('start view');
  h.check(
    'at the start view the whole map is inside its panel: the top plane, every row name and every column name',
    fr0.bad.length === 0 && fr0.f.rows.length === 6 && fr0.f.cols.length === 5,
    JSON.stringify(fr0.bad.slice(0, 4)),
  );
  const lsFit = await labels();
  h.check(
    'at the start view all six row names are drawn as names, and the column names are inside the map',
    lsFit.filter((l) => l.role === 'row').length === 6 && lsFit.filter((l) => l.role === 'column').length === fr0.f.cols.length,
    JSON.stringify([lsFit.filter((l) => l.role === 'row').length, lsFit.filter((l) => l.role === 'column').length, fr0.f.cols.length]),
  );
  Object.assign(ctx, { frameBad });
}

// the day names stay fully inside the map, the column names are whole or give the full name on hover
async function noNameOverAnother(ctx) {
  const { h, E, before, r1, r2 } = ctx;
  const mapBox = await E(
    `(() => { const r = document.querySelector('.mem-c3-canvas').getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom]; })()`,
  );
  const inside = (ls) =>
    ls
      .filter((l) => l.box.x < 0 || l.box.x + l.box.w > mapBox[2] - mapBox[0] || l.box.y < 0 || l.box.y + l.box.h > mapBox[3] - mapBox[1])
      .map((l) => [l.role, l.text, l.box]);
  const dates0 = before.ls.filter((l) => l.role === 'date');
  h.check(
    'at the start view every day name (the top one included) lies inside the map',
    dates0.some((l) => /today|This week/.test(l.text)) && inside(before.ls).length === 0,
    JSON.stringify(inside(before.ls).slice(0, 3)),
  );
  const hit = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  // every label box (column names, row names, dates) is disjoint from every other and inside the map
  const allBoxes = (ls) => {
    const pairs = [];
    for (let i = 0; i < ls.length; i++)
      for (let j = i + 1; j < ls.length; j++)
        if (hit(ls[i].box, ls[j].box)) pairs.push([ls[i].role + ':' + ls[i].text, ls[j].role + ':' + ls[j].text, ls[i].box, ls[j].box]);
    return { pairs, out: inside(ls) };
  };
  const boxesOk = (r) => r.pairs.length === 0 && r.out.length === 0;
  const lv = before.ls.filter((l) => l.role === 'row'),
    dt = before.ls.filter((l) => l.role === 'date');
  const clash = dt.flatMap((d) => lv.filter((r) => hit(d.box, r.box)).map((r) => [d.text, r.text]));
  h.check('no day name overlaps a row name', clash.length === 0 && dt.length >= 1, JSON.stringify(clash));
  const ab0 = allBoxes(before.ls);
  h.check(
    'demo, start view: all label boxes (column names, row names, dates) are disjoint and inside the map',
    before.ls.length > 5 && boxesOk(ab0),
    JSON.stringify([before.ls.length, ab0.pairs.slice(0, 3), ab0.out.slice(0, 3)]),
  );
  const ab1 = allBoxes(r1.all),
    ab2 = allBoxes(r2.all);
  h.check(
    'demo, after two drags: all label boxes are disjoint and inside the map',
    r1.all.length > 5 && r2.all.length > 5 && boxesOk(ab1) && boxesOk(ab2),
    JSON.stringify([ab1.pairs.slice(0, 3), ab1.out.slice(0, 3), ab2.pairs.slice(0, 3), ab2.out.slice(0, 3)]),
  );
  Object.assign(ctx, { mapBox, inside, hit });
}

async function theReachOfEachShape(ctx) {
  const { h, E, M, mapBox } = ctx;
  const span = await E(
    `(() => { const m = ${M}.marks().filter((k) => k.ok !== false && Number.isFinite(k.x)); if (!m.length) return 0; const xs = m.map((k) => k.x); return (Math.max(...xs) - Math.min(...xs)) / (${mapBox[2] - mapBox[0]}); })()`,
  );
  h.check('the marks span at least 55% of the map width at the start view', span >= 0.55, String(span));
  // marks never overlap, in the same cell or across cells; judged on each shape's real outline (separating-axis test)
  const circ = Array.from({ length: 24 }, (_, i) => [Math.cos((i * Math.PI) / 12), Math.sin((i * Math.PI) / 12)]);
  const outline = (m) => (m.outline || circ).map(([x, y]) => [m.x + x * m.r, m.y + y * m.r]);
  const reach = await E(
    `import('/v3/memory/common.js').then((c) => c.AUTHOR_SHAPES.map((s) => Math.max(...(s.pts || [[1, 0]]).map(([x, y]) => Math.hypot(x, y)))))`,
  );
  h.check(
    'no shape reaches further than the room kept between marks',
    reach.length >= 6 && reach.every((r) => r <= 1.43 + 1e-6),
    JSON.stringify(reach),
  );
  Object.assign(ctx, { circ, outline });
}

// The checks trust nothing from the code. The room of a cell is the box the page reports for it (cellBoxes().room, in
// screen pixels at the start view), and it is judged here, on its own, against the cell's projected floor quad:
// (i) the box lies inside the quad; (ii) it holds as many of the cell's notes as the largest rectangle inside the
// quad would (found here by a brute-force scan), or 70% of its area. Every mark has one size; a cell whose notes fit
// shows them apart. A fuller one draws up to six in one run along its column, centres 6 px or more apart (two or three
// always); four or more that do not fit that way are all at one place, as a crowd mark.
// The marks are laid out at the camera's own size; at the start view the picture may be a little smaller than that, and
// a slot with it (`size`, as the page reports it).
const MARK_SLOT = 2 * 5 * 1.43 + 1.5; // the slot of one mark: its reach, hypot(1.1, 0.9) radii, rounded up as the page holds it

// true when some edge normal separates the two convex outlines
function apart(A, B) {
  for (const P of [A, B])
    for (let i = 0; i < P.length; i++) {
      const [x1, y1] = P[i],
        [x2, y2] = P[(i + 1) % P.length],
        nx = y1 - y2,
        ny = x2 - x1;
      const pr = (Q) => Q.map(([x, y]) => x * nx + y * ny);
      const a = pr(A),
        b = pr(B);
      if (Math.max(...a) <= Math.min(...b) + 1e-6 || Math.max(...b) <= Math.min(...a) + 1e-6) return true;
    }
  return false;
}

// [top, bottom] of the convex polygon on the vertical line at x, or null
function heightAt(poly, x) {
  let lo = Infinity,
    hi = -Infinity;
  for (let i = 0; i < poly.length; i++) {
    const [x1, y1] = poly[i],
      [x2, y2] = poly[(i + 1) % poly.length];
    if (x < Math.min(x1, x2) - 1e-9 || x > Math.max(x1, x2) + 1e-9) continue;
    for (const y of x1 === x2 ? [y1, y2] : [y1 + ((y2 - y1) * (x - x1)) / (x2 - x1)]) {
      lo = Math.min(lo, y);
      hi = Math.max(hi, y);
    }
  }
  return lo <= hi ? [lo, hi] : null;
}

// with half a pixel of slack
function insideQuad(poly, x, y) {
  const xs = poly.map((q) => q[0]),
    s = heightAt(poly, Math.min(Math.max(x, Math.min(...xs)), Math.max(...xs)));
  return !!s && Math.abs(x - Math.min(Math.max(x, Math.min(...xs)), Math.max(...xs))) <= 0.5 && y >= s[0] - 0.5 && y <= s[1] + 0.5;
}

function biggestRect(poly, slot) {
  // brute force: every pair of 81 vertical lines; the top edge is convex and the bottom concave, so the ends decide the height
  const xs = poly.map((q) => q[0]),
    left = Math.min(...xs),
    right = Math.max(...xs),
    K = 80;
  const col = Array.from({ length: K + 1 }, (_, i) => heightAt(poly, left + ((right - left) * i) / K));
  let best = 0,
    bestCap = 0;
  for (let i = 0; i <= K; i++)
    for (let j = i + 1; j <= K; j++) {
      if (!col[i] || !col[j]) continue;
      const hh =
        Math.min(/** @type {number[]} */ (col[i])[1], /** @type {number[]} */ (col[j])[1]) -
        Math.max(/** @type {number[]} */ (col[i])[0], /** @type {number[]} */ (col[j])[0]);
      if (hh <= 0) continue;
      const ww = ((right - left) * (j - i)) / K,
        fit = (p) => Math.floor(hh / p + 1e-9) * Math.floor(ww / p + 1e-9);
      best = Math.max(best, hh * ww);
      bestCap = Math.max(bestCap, fit(slot));
    }
  return { area: best, cap: bestCap };
}

// What the page's room box of one cell is worth, judged against the cell's floor as seen (`c.quad`).
function judgeRoom(c) {
  const poly = c.quad.map((s) => [s.x, s.y]),
    b = c.room,
    slot = MARK_SLOT * c.size,
    best = biggestRect(poly, slot);
  const cap = (p) => (b ? Math.floor(b.w / p + 1e-9) * Math.floor(b.h / p + 1e-9) : 0);
  const inQuad =
    !b ||
    [
      [b.x0, b.y0],
      [b.x0 + b.w, b.y0],
      [b.x0, b.y0 + b.h],
      [b.x0 + b.w, b.y0 + b.h],
    ].every(([x, y]) => insideQuad(poly, x, y));
  const run = Math.hypot(
    (c.quad[1].x + c.quad[2].x - c.quad[0].x - c.quad[3].x) / 2,
    (c.quad[1].y + c.quad[2].y - c.quad[0].y - c.quad[3].y) / 2,
  );
  const tight = Math.min(6, Math.max(3, Math.floor((run - 10) / 6) + 1));
  return {
    tight,
    cap: cap(slot),
    inQuad,
    ratio: best.area > 1 ? (b ? b.w * b.h : 0) / best.area : 1,
    bestCap: best.cap,
    poly,
    b,
    best: best.area,
  };
}

async function roomOfCells({ E, M }) {
  // the quads in the map's own pixels (screenOf answers in page pixels), like the page's box
  const got = await E(
    `(() => { const r = document.querySelector('.mem-c3-canvas').getBoundingClientRect(), b = ${M}.cellBoxes(), o = {}; for (const k in b) { const c = b[k]; o[k] = { room: c.room, size: ${M}.probe().size, quad: [[c.x0, c.z0], [c.x1, c.z0], [c.x1, c.z1], [c.x0, c.z1]].map(([x, z]) => { const s = ${M}.screenOf(x, c.y, z); return s && { x: s.x - r.left, y: s.y - r.top }; }) }; } return o; })()`,
  );
  const room = {};
  for (const [k, c] of Object.entries(got)) if (c.quad.every(Boolean)) room[k] = judgeRoom(c);
  return room;
}

function cellsOf(ms) {
  const c = {};
  for (const m of ms) (c[m.cell] || (c[m.cell] = [])).push(m);
  return c;
}

function wrongSizes(cells, room, badSize) {
  for (const [k, list] of Object.entries(cells)) {
    const full = !!room[k] && list.length > Math.max(room[k].cap, room[k].tight);
    if (!room[k] || list.some((m) => !!m.crowd !== full)) badSize.push([k, list.length, room[k] && room[k].cap, list[0].crowd]);
  }
}

function apartOnPurpose(a, b, all) {
  // across cells only on one level: the floors of two levels overlap in projection (a level rises 1.65 rows of
  // depth, a floor is 3 rows deep), so a mark of an upper shelf may stand before one of the shelf below
  const sameLevel = a.cell.split('|')[2] === b.cell.split('|')[2];
  return a.crowd || b.crowd || (!all && a.cell !== b.cell) || (a.cell !== b.cell && !sameLevel);
}

function judgePair(a, b, { all, cells, room, bad, outline }) {
  if (apartOnPurpose(a, b, all)) return;
  if (Math.hypot(a.x - b.x, a.y - b.y) > 1.5 * (a.r + b.r)) return;
  // where a cell draws a run, its marks may overlap, but their centres stay 6 px apart
  const run = (m) => cells[m.cell].length > Math.max(room[m.cell] ? room[m.cell].cap : 0, 1);
  if (run(a) || run(b) ? Math.hypot(a.x - b.x, a.y - b.y) < 0.6 * (a.r + b.r) - 0.3 : !apart(outline(a), outline(b)))
    bad.push([a.id, b.id, a.cell, b.cell, Math.round(Math.hypot(a.x - b.x, a.y - b.y) * 10) / 10, Math.round(a.r * 10) / 10]);
}

function theRoomOfEachCell(ctx) {
  const { E, M, outline } = ctx;
  const overlaps = async (all = false) => {
    const ms = await E(`${M}.marks()`),
      cells = cellsOf(ms),
      room = await roomOfCells(ctx);
    const inCell = await E(`${JSON.stringify(ms.map((m) => m.id))}.map((id) => ${M}.inCell(id))`);
    const bad = [],
      badSize = [],
      badIn = [];
    wrongSizes(cells, room, badSize);
    for (let i = 0; i < ms.length; i++) {
      const a = ms[i];
      if (!inCell[i]) badIn.push([a.id, a.cell]);
      if (Math.abs(a.r - ms[0].r) > 1e-6 || a.r < 4.5 - 1e-6) badSize.push([a.id, a.cell, +a.r.toFixed(2)]);
      for (let j = i + 1; j < ms.length; j++) judgePair(a, ms[j], { all, cells, room, bad, outline });
    }
    const badRoom = Object.entries(room)
      .filter(([k, r]) => !r.inQuad || (r.ratio < 0.7 && r.cap < Math.min(r.bestCap, cells[k].length)))
      .map(([k, r]) => [
        k,
        r.inQuad,
        +r.ratio.toFixed(2),
        JSON.stringify(r.poly.map((q) => q.map(Math.round))),
        JSON.stringify(r.b && [r.b.x0, r.b.y0, r.b.w, r.b.h].map(Math.round)),
        Math.round(r.best),
      ]);
    return {
      n: ms.length,
      bad,
      badSize,
      badIn,
      badRoom,
      cells,
      room,
      crowded: Object.values(cells).filter((c) => c[0].crowd).length,
      busiest: Math.max(0, ...Object.values(cells).map((c) => c.length)),
    };
  };
  Object.assign(ctx, { overlaps });
}

async function theDemoCells(ctx) {
  const { h, E, M, idle, overlaps } = ctx;
  const o0 = await overlaps(true);
  const counts = (o) => `${o.crowded} crowded cells`;
  h.check(
    `demo: a cell shows its notes as their own marks, or one crowd mark past four that do not fit (${counts(o0)})`,
    o0.n > 0 && o0.badSize.length === 0,
    JSON.stringify(o0.badSize.slice(0, 4)),
  );
  const sizesAt = async (zoom) => {
    if (zoom !== 1) {
      await E(`${M}.zoomBy(${zoom})`);
      await sleep(200);
      await idle();
    }
    return [...new Set((await E(`${M}.marks()`)).map((m) => +m.r.toFixed(3)))];
  };
  const sizes = [await sizesAt(1), await sizesAt(1.4), await sizesAt(0.4)];
  await E(`${M}.fit(false)`);
  await sleep(300);
  await idle();
  h.check(
    'every mark in the map has one size in one view, at least 4.5 px in radius (start view, zoomed in, zoomed out)',
    sizes.every((z) => z.length === 1 && z[0] >= 4.5),
    JSON.stringify(sizes),
  );
  h.check(
    'demo: the room box of every cell lies inside its projected quad and holds its notes as the largest rectangle in it would, or 70% of its area (scan)',
    Object.keys(o0.room).length > 0 && o0.badRoom.length === 0,
    JSON.stringify([Object.keys(o0.room).length, o0.badRoom.slice(0, 4)]),
  );
  h.check(
    'demo: marks that stand apart do not overlap at the start view (outlines, inside and across cells)',
    o0.n > 0 && o0.bad.length === 0,
    JSON.stringify(o0.bad.slice(0, 3)),
  );
  h.check('demo: every mark stands inside its cell', o0.badIn.length === 0, JSON.stringify(o0.badIn.slice(0, 3)));
  Object.assign(ctx, { o0, counts });
}

// across is the kind, depth is the reliability: each note stands in both (cell key: column | row | level)
async function whereEachNoteStands(ctx) {
  const { h, E, notes, M, KINDS, rowOfNote, o0 } = ctx;
  const all0 = o0.n ? Object.values(o0.cells).flat() : [];
  const noteById = (id) => notes.find((x) => x.id === id);
  const wrongCell = all0.length
    ? all0
        .filter((m) => {
          const [c, r] = m.cell.split('|').map(Number);
          return c !== KINDS.indexOf(noteById(m.id).kind) || r !== rowOfNote(noteById(m.id));
        })
        .map((m) => m.id)
    : ['none'];
  const rowsUsed = new Set(all0.map((m) => Number(m.cell.split('|')[1])));
  h.check(
    'each note stands in the column of its kind and the row of its reliability (and the demo fills several rows)',
    wrongCell.length === 0 && rowsUsed.size >= 3,
    JSON.stringify([wrongCell.slice(0, 3), [...rowsUsed]]),
  );
  // a row's depth: the rows follow one another from the front edge, each as deep as the others
  const flr = await E(`${M}.floor()`),
    rowDepth = (flr.zF - flr.zB) / 6;
  const zOfRow = await E(`${JSON.stringify(notes.map((n) => n.id))}.map((id) => [id, ${M}.itemPoint(id)[2]])`);
  const zBad = zOfRow.filter(([id, z]) => {
    const r = rowOfNote(noteById(id));
    return !(z <= flr.zF - r * rowDepth + 1e-6 && z >= flr.zF - (r + 1) * rowDepth - 1e-6);
  });
  h.check(
    'every note stands in the depth band of its reliability in the world, front (measured) to back (expired)',
    zBad.length === 0,
    JSON.stringify(zBad.slice(0, 3)),
  );
}

// every author has one shape and colour, whatever the kind or confidence, and a note no longer current is that shape in
// outline. Read on the canvas: points well inside the outline carry the mark's colour, points well outside do not; an
// outlined mark is empty in the middle
async function oneShapeForEachAuthor(ctx) {
  const { h, E, notes, M, idle, KINDS, ROWS } = ctx;
  const owners = [...new Set(notes.map((n) => n.owner)), 'Invented One', 'Invented Two', 'Invented Three'].slice(0, 6);
  const inv = [];
  for (const [i, owner] of owners.entries())
    for (const [j, status] of ['active', 'active', 'superseded'].entries())
      inv.push({
        id: 'invented-shape-' + i + '-' + j,
        owner,
        status,
        kind: KINDS[(i + j * 2) % 5],
        confidence: ROWS[(i + j) % 3],
        day: new Date(Date.now() - (i * 3 + j + 1) * 7 * 86400000).toISOString().slice(0, 10),
      });
  await E(
    `(async () => { const g = await (await fetch('/api/v3/memory/graph')).json(); const base = g.nodes[0]; ${M}.setData(${JSON.stringify(inv)}.map((v) => ({ ...base, id: v.id, title: v.id, owner: v.owner, kind: v.kind, confidence: v.confidence, status: v.status, namespace: 'topics/shapes', date: v.day })), []); ${M}.fit(false); })()`,
  );
  await sleep(300);
  await idle();
  const drawn = await E(`${M}.marks()`);
  const styleOf = new Map();
  for (const m of drawn) {
    if (!styleOf.has(m.owner)) styleOf.set(m.owner, new Set());
    styleOf.get(m.owner).add(m.shape + ' ' + m.tone);
  }
  const pairs = [...styleOf.values()].map((v) => [...v].join());
  h.check(
    'every author has one shape and colour of their own, the same for every kind, confidence and status',
    drawn.length === inv.length &&
      [...styleOf.values()].every((v) => v.size === 1) &&
      new Set(pairs).size === owners.length &&
      new Set(drawn.map((m) => m.shape)).size === owners.length,
    JSON.stringify([...styleOf].map(([k, v]) => [k, [...v]])),
  );
}

async function readTheMarksPixels(ctx) {
  const { E, M, idle } = ctx;
  const read =
    await E(`(() => { const c = document.querySelector('.mem-c3-canvas'), k = c.width / c.getBoundingClientRect().width, g = c.getContext('2d'), ms = ${M}.marks();
    const px = (m, u, v) => [...g.getImageData(Math.round((m.x + u * m.r) * k - 0.5), Math.round((m.y + v * m.r) * k - 0.5), 1, 1).data];
    const off = (pts, u, v) => { let inside = false, best = Infinity; if (!pts) return Math.hypot(u, v) - 1; for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) { const [x1, y1] = pts[j], [x2, y2] = pts[i]; if ((y1 > v) !== (y2 > v) && u < x1 + (x2 - x1) * (v - y1) / (y2 - y1)) inside = !inside; const dx = x2 - x1, dy = y2 - y1, t = Math.max(0, Math.min(1, ((u - x1) * dx + (v - y1) * dy) / (dx * dx + dy * dy))); best = Math.min(best, Math.hypot(u - x1 - t * dx, v - y1 - t * dy)); } return inside ? -best : best; };
    return ms.filter((m) => !m.crowd && m.x > 20 && m.y > 20 && !ms.some((o) => o !== m && Math.hypot(o.x - m.x, o.y - m.y) < 1.43 * (m.r + o.r) + 2)).map((m) => {
      const inn = [], out = [], at = [];
      for (let u = -1.6; u <= 1.6; u += 0.2) for (let v = -1.6; v <= 1.6; v += 0.2) { if (Math.abs(u) < 0.35 && v > 0) continue; const d = off(m.outline, u, v); if (d < -0.3) inn.push(px(m, u, v)); else if (d > 0.35) { out.push(px(m, u, v)); at.push([u, v]); } }
      return { id: m.id, shape: m.shape, hollow: m.status !== 'active', mid: px(m, -0.05, -0.1), x: m.x, y: m.y, r: m.r, inn, out, at };
    }); })()`);
  const df = (a, b) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]) + Math.abs(a[3] - b[3]);
  // the same points with no mark drawn: a line of the table in the colour of an author (today's level edge is the
  // accent) may run behind a mark, and a point that looks the same without the mark says nothing about its shape
  await E(`${M}.setVisible(new Set())`);
  await sleep(200);
  await idle();
  const bare = await E(
    `(() => { const c = document.querySelector('.mem-c3-canvas'), k = c.width / c.getBoundingClientRect().width, g = c.getContext('2d'); return ${JSON.stringify(read.map((m) => m.at.map(([u, v]) => [m.x + u * m.r, m.y + v * m.r])))}.map((l) => l.map(([x, y]) => [...g.getImageData(Math.round(x * k - 0.5), Math.round(y * k - 0.5), 1, 1).data])); })()`,
  );
  read.forEach((m, i) => {
    m.clear = m.out.map((p, j) => df(p, m.mid) > 60 || df(p, bare[i][j]) < 12);
  });
  await E(`${M}.setVisible(null)`);
  await sleep(200);
  await idle();
  const solid = read.filter((m) => !m.hollow),
    hollow = read.filter((m) => m.hollow);
  const badSolid = solid
    .filter(
      (m) =>
        !(
          m.inn.length > 5 &&
          m.inn.filter((p) => df(p, m.mid) < 60).length >= 0.85 * m.inn.length &&
          m.clear.filter(Boolean).length >= 0.95 * m.out.length
        ),
    )
    .map((m) => [
      m.id,
      m.shape,
      m.inn.filter((p) => df(p, m.mid) >= 60).length,
      m.inn.length,
      m.clear.filter((ok) => !ok).length,
      m.out.length,
    ]);
  Object.assign(ctx, { read, df, solid, hollow, badSolid });
}

async function eachMarkAsDrawn(ctx) {
  const { h, E, M, df, solid, hollow, badSolid } = ctx;
  h.check(
    'each mark is drawn as its shape: its colour inside the outline and not outside it (read on the canvas)',
    new Set(solid.map((m) => m.shape)).size >= 4 && badSolid.length === 0,
    JSON.stringify([solid.length, badSolid.slice(0, 3)]),
  );
  const filled = hollow
    .map((m) => [m, solid.find((q) => q.shape === m.shape)])
    .filter(([m, q]) => q && df(m.mid, q.mid) <= 80)
    .map(([m]) => [m.id, m.shape, m.mid]);
  h.check(
    'a superseded note is its shape in outline: the middle is not filled with the colour of its author',
    hollow.filter((m) => solid.some((q) => q.shape === m.shape)).length >= 2 && filled.length === 0,
    JSON.stringify([hollow.length, filled.slice(0, 3)]),
  );
  // the colour on the canvas is the author's own token, the one the filter and the reader show
  const tones =
    await E(`(async () => { const c = await import('/v3/memory/common.js'), probe = document.createElement('span'); document.querySelector('.mem-c3').append(probe);
    const rgb = [...c.AUTHOR_TONES, 'pink'].map((t) => { probe.style.color = 'var(--v3-' + t + ')'; return [t, getComputedStyle(probe).color.match(/[0-9.]+/g).slice(0, 3).map(Number)]; }); probe.remove();
    return { rgb, of: Object.fromEntries(${M}.marks().map((m) => [m.id, c.authorStyle(m.owner).tone])) }; })()`);
  const nearest = (p) =>
    tones.rgb.map(([t, c]) => [t, Math.abs(p[0] - c[0]) + Math.abs(p[1] - c[1]) + Math.abs(p[2] - c[2])]).sort((a, b) => a[1] - b[1])[0];
  const offTone = solid
    .filter((m) => {
      const [t, d] = nearest(m.mid);
      return t !== tones.of[m.id] || d > 60;
    })
    .map((m) => [m.id, tones.of[m.id], nearest(m.mid), m.mid]);
  h.check(
    'the pixels of a mark are the colour token of its author (read on the canvas)',
    new Set(solid.map((m) => tones.of[m.id])).size >= 4 && offTone.length === 0,
    JSON.stringify([solid.length, offTone.slice(0, 3)]),
  );
}

async function thePointerTakesTheShape(ctx) {
  const { h, E, M, read } = ctx;
  const origin = await E(
    `(() => { const r = document.querySelector('.mem-c3-canvas').getBoundingClientRect(); return [r.left, r.top]; })()`,
  );
  const hoverAt = async (x, y) => {
    await h.move(origin[0] + x - 1, origin[1] + y - 1, 1);
    await h.move(origin[0] + x, origin[1] + y, 1);
    await sleep(60);
    return E(`${M}.probe().hover`);
  };
  const lone = (await E(`${M}.marks()`)).filter((m) => read.some((q) => q.id === m.id));
  const missed = [],
    taken = [];
  for (const m of lone) {
    for (const [u, v] of m.outline || [
      [1, 0],
      [0, 1],
      [-1, 0],
      [0, -1],
    ])
      if ((await hoverAt(m.x + u * 0.85 * m.r, m.y + v * 0.85 * m.r)) !== m.id) missed.push([m.id, m.shape, u, v]);
    if ((await hoverAt(m.x + 2.1 * m.r, m.y + 2.1 * m.r)) === m.id) taken.push([m.id, m.shape]);
  }
  h.check(
    'the pointer takes a mark inside its drawn corners and not well beside it',
    lone.length >= 6 && missed.length === 0 && taken.length === 0,
    JSON.stringify([lone.length, missed.slice(0, 3), taken.slice(0, 3)]),
  );
}

async function theHeightIsTheDay(ctx) {
  const { h, E, notes, M, idle } = ctx;
  await E(
    `(async () => { const g = await (await fetch('/api/v3/memory/graph')).json(); ${M}.setData(g.nodes, g.edges || []); ${M}.fit(false); })()`,
  );
  await sleep(300);
  await idle();
  // the height is the day: a note stands exactly at the height of its day's level, and the notes of one day share it
  const lv0 = await E(`${M}.levels()`);
  const heights = await E(`${JSON.stringify(notes.map((n) => [n.id, n.date]))}.map(([id, d]) => [d, ${M}.itemPoint(id)[1]])`);
  const yOfDay = new Map();
  for (const [d, y] of heights) {
    const k = String(d).slice(0, 10);
    if (!yOfDay.has(k)) yOfDay.set(k, new Set());
    yOfDay.get(k).add(y);
  }
  h.check(
    'every mark stands exactly at the height of its day level',
    lv0.length >= 2 && heights.every(([, y]) => lv0.some((l) => Math.abs(l - y) < 1e-9)),
    JSON.stringify([lv0, heights.slice(0, 3)]),
  );
  h.check(
    'the notes of one day share one height',
    yOfDay.size >= 2 && [...yOfDay.values()].every((s) => s.size === 1),
    JSON.stringify([...yOfDay].map(([d, s]) => [d, [...s]])),
  );
}

// the map's resize is debounced: four size changes, each one animation frame after the other (so the page sees four
// separate resize notifications, each well inside the delay), build nothing until the delay has passed, then once
async function resizesInOneRebuild(ctx) {
  const { h, E, M, idle, probe } = ctx;
  const b0 = (await probe()).builds;
  const during = await E(
    `(async () => { const r = document.querySelector('.mem-c3'); const w = r.getBoundingClientRect().width; const frame = () => new Promise((f) => requestAnimationFrame(() => f())); for (let i = 1; i <= 4; i++) { r.style.width = (w - i * 24) + 'px'; await frame(); } await frame(); return ${M}.probe().builds; })()`,
  );
  await sleep(500);
  const b1 = (await probe()).builds;
  await E(`document.querySelector('.mem-c3').style.width = ''`);
  await sleep(500);
  await idle();
  h.check(
    'four resizes one frame apart inside the delay cause no build during it and exactly one after it',
    during === b0 && b1 - b0 === 1,
    JSON.stringify([b0, during, b1]),
  );
  // the same where a frame takes longer than the delay (a busy machine): the next size is not told yet when the time is up
  const b2 = (await probe()).builds;
  const slowly = await E(
    `(async () => { const r = document.querySelector('.mem-c3'); const w = r.getBoundingClientRect().width; const frame = () => new Promise((f) => requestAnimationFrame(() => f())); const slow = new ResizeObserver(() => { const t = performance.now(); while (performance.now() - t < 150); }); slow.observe(r); for (let i = 1; i <= 4; i++) { r.style.width = (w - i * 24) + 'px'; await frame(); } await frame(); slow.disconnect(); return ${M}.probe().builds; })()`,
  );
  await sleep(500);
  const b3 = (await probe()).builds;
  await E(`document.querySelector('.mem-c3').style.width = ''`);
  await sleep(500);
  await idle();
  h.check(
    'four resizes in frames longer than the delay cause no build during them and exactly one after',
    slowly === b2 && b3 - b2 === 1,
    JSON.stringify([b2, slowly, b3]),
  );
}

async function crowdsOfInventedNotes(ctx) {
  const { h, E, M, idle, probe, overlaps, counts } = ctx;
  const sought = await probe();
  h.check(
    'each settled resize looks for the distance of the fit once',
    sought.searches === sought.builds,
    JSON.stringify([sought.searches, sought.builds]),
  );
  await E(`${M}.fit(false)`);
  // crowds of invented notes in one cell: only the start view has to be free of overlap
  for (const count of [12, 30]) {
    const put = await E(
      `(async () => { const g = await (await fetch('/api/v3/memory/graph')).json(); const base = g.nodes[0]; const extra = []; for (let i = 0; i < ${count}; i++) extra.push({ ...base, id: 'invented-crowd-' + i, title: 'Invented note ' + i, kind: base.kind, status: 'active' }); ${M}.setData([...g.nodes, ...extra], g.edges || []); ${M}.fit(false); return extra.length; })()`,
    );
    await sleep(300);
    await idle();
    const drawnN = await E(`${M}.marks().filter((m) => /invented-crowd/.test(m.id)).length`);
    const s0 = await overlaps();
    h.check(
      `${count} invented notes are all drawn and those of one cell do not overlap at the start view`,
      put === count && drawnN === count && s0.bad.length === 0,
      JSON.stringify([drawnN, s0.bad.slice(0, 3)]),
    );
    h.check(
      `with ${count} invented notes every mark keeps its size and its cell, a cell past its room is a crowd mark (${counts(s0)})`,
      s0.busiest >= count && s0.badSize.length === 0 && s0.badIn.length === 0,
      JSON.stringify([s0.busiest, s0.badSize.slice(0, 3), s0.badIn.slice(0, 3)]),
    );
  }
}

// far more notes than a cell holds: one crowd mark that opens the list. The invented ones copy a served note and
// stand on three days of its week.
async function farMoreNotesThanACellHolds(ctx) {
  const { h, E, themeName, notes, M, idle } = ctx;
  const served = notes.find((n) => n.status === 'active');
  for (const count of [60, 400]) {
    await E(
      `(async () => { const g = await (await fetch('/api/v3/memory/graph')).json(); const base = g.nodes.find((n) => n.id === ${JSON.stringify(served.id)}); const d = Math.floor(Date.parse(base.date.slice(0, 10)) / 86400000), monday = d - ((d + 3) % 7); const extra = []; for (let i = 0; i < ${count}; i++) extra.push({ ...base, id: 'invented-over-' + i, title: 'Invented over ' + i, date: new Date((monday + i % 3) * 86400000).toISOString().slice(0, 10) }); window.__dates = Object.fromEntries([...g.nodes, ...extra].map((n) => [n.id, n.date])); ${M}.setData([...g.nodes, ...extra], g.edges || []); ${M}.fit(false); })()`,
    );
    await sleep(300);
    await idle();
    const ov = await E(
      `(() => { const ms = ${M}.marks().filter((m) => /invented-over/.test(m.id)); return { n: ms.length, crowd: Math.min(...ms.map((m) => m.crowd)), spots: new Set(ms.map((m) => m.x + ' ' + m.y)).size, inside: ms.every((m) => ${M}.inCell(m.id)) }; })()`,
    );
    h.check(
      `${count} notes in one cell: one crowd mark inside the cell that stands for all of them`,
      ov.n === count && ov.crowd >= count && ov.spots === 1 && ov.inside,
      JSON.stringify(ov),
    );
    if (count === 60) await theCrowdedCellsList(ctx, count, served);
    await theOtherCellsBesideTheCrowd(ctx, count);
  }
  await h.shot(`memory-3d-crowded-${themeName}-1512x982`);
}

async function theCrowdedCellsList(ctx, count, served) {
  const { h, E, M } = ctx;
  // one click reaches every note of the crowded cell: a list of them, and the list opens the one chosen
  const at = await E(
    `(() => { const r = document.querySelector('.mem-c3-canvas').getBoundingClientRect(), ms = ${M}.marks().filter((m) => /invented-over/.test(m.id)), m = ms[ms.length - 1]; return [r.left + m.x, r.top + m.y]; })()`,
  );
  await h.move(at[0], at[1], 3);
  await sleep(100);
  const said = await E(`(document.querySelector('.mem-c3 .mem-tip:not([hidden]) .mem-tip-title') || {}).textContent || ''`);
  await h.click(at[0], at[1]);
  await sleep(150);
  const listed = await E(`[...document.querySelectorAll('.mem-pile:not([hidden]) .mem-pile-note')].map((b) => b.dataset.id)`);
  h.check(
    'at a crowded place hover says how many notes are there and a click lists every one of them',
    /\d+ notes here/.test(said) && listed.filter((id) => /invented-over/.test(id)).length === count,
    JSON.stringify([said, listed.length]),
  );
  await h.key('Escape');
  await sleep(100);
  h.check('Escape closes the list', (await E(`document.querySelectorAll('.mem-pile-note').length`)) === 0);
  const dates = await E(`${JSON.stringify(listed)}.map((id) => window.__dates[id].slice(0, 10))`);
  h.check(
    'the list is sorted by date, newest first',
    new Set(dates).size >= 3 && dates.every((d, i) => !i || d <= dates[i - 1]),
    JSON.stringify([...new Set(dates)]),
  );
  // choosing a note in the list opens it (a served one, so that the reader can read it)
  await h.click(at[0], at[1]);
  await sleep(150);
  await E(
    `(() => { const b = document.querySelector('.mem-pile-note[data-id="${served.id}"]'); b.scrollIntoView({ block: 'nearest' }); })()`,
  );
  await h.click(...(await h.center(`.mem-pile-note[data-id="${served.id}"]`)));
  const opened = await h.until(
    `${M}.probe().selected === ${JSON.stringify(served.id)} && (document.querySelector('.mem-r-title') || {}).textContent === ${JSON.stringify(served.title)}`,
    8000,
  );
  h.check(
    'choosing a note in the list opens it and closes the list',
    opened && (await E(`document.querySelectorAll('.mem-pile-note').length`)) === 0,
    served.id,
  );
  await E(`location.hash = '#/memory'`);
  await h.until(`${M}.probe().selected === null`, 5000);
  await sleep(200);
  await theListClosesOnAFilter(ctx, count, at);
}

async function theListClosesOnAFilter(ctx, count, at) {
  const { h, E, M } = ctx;
  // filters and a search changed without the pointer close the list; a repaint that changes neither keeps it
  const open = () => E(`document.querySelectorAll('.mem-pile:not([hidden]) .mem-pile-note').length`);
  const reopen = async () => {
    await h.click(at[0], at[1]);
    await sleep(150);
  };
  await reopen();
  await E(`${M}.setVisible(null), ${M}.setMatches(null)`);
  h.check('a repaint that changes neither filters nor search keeps the list open', (await open()) >= count);
  const box = `document.querySelector('input[data-facet="kind"]')`;
  await E(`${box}.click()`);
  await sleep(150);
  h.check('a filter changed from the keyboard closes the list', (await open()) === 0);
  await E(`${box}.click()`);
  await sleep(150);
  await reopen();
  const before = await open();
  await E(`(() => { const i = document.getElementById('mem-search'); i.value = 'retry'; i.dispatchEvent(new Event('input')); })()`);
  await h.until(`!!${M}.probe().matches`, 8000);
  h.check('a search closes the list', before >= count && (await open()) === 0, String(before));
  await E(`(() => { const i = document.getElementById('mem-search'); i.value = ''; i.dispatchEvent(new Event('input')); })()`);
  await sleep(150);
}

async function theOtherCellsBesideTheCrowd(ctx, count) {
  const { h, overlaps, counts } = ctx;
  const oc = await overlaps();
  h.check(
    `with ${count} notes in one cell the other cells keep their marks apart (${counts(oc)})`,
    oc.crowded >= 1 && oc.bad.length === 0 && oc.badSize.length === 0 && oc.badIn.length === 0,
    JSON.stringify([oc.bad.slice(0, 3), oc.badSize.slice(0, 3), oc.badIn.slice(0, 3)]),
  );
}

// a real-like set: 9 columns, the five kind rows, 20 days, about 150 notes of every kind in uneven clumps
async function aRealLikeSet(ctx) {
  const { h, E, M, idle, overlaps, counts } = ctx;
  const real = await E(
    `(async () => { const g = await (await fetch('/api/v3/memory/graph')).json(); const base = g.nodes[0]; const kinds = ['state', 'decision', 'lesson', 'result', 'artefact']; const conf = ['measured', 'estimated', 'unsourced']; const extra = []; let s = 7; const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647; for (let i = 0; i < 150; i++) { const day = Math.floor(rnd() * rnd() * 20); const d = new Date(Date.now() - day * 86400000).toISOString(); extra.push({ ...base, id: 'invented-real-' + i, title: 'Invented real ' + i, kind: kinds[i % 5], confidence: conf[Math.floor(rnd() * 3)], namespace: 'topics/col-' + Math.floor(rnd() * rnd() * 9), date: d.slice(0, 10), updated: d, created: d }); } ${M}.setData([...g.nodes, ...extra], g.edges || []); ${M}.fit(false); return extra.length; })()`,
  );
  await sleep(300);
  await idle();
  const rl = await overlaps();
  h.check(
    'real-like set: all drawn and marks of one cell do not overlap at the start view',
    real === 150 && rl.n >= 150 && rl.bad.length === 0,
    JSON.stringify([rl.n, rl.bad.slice(0, 3)]),
  );
  h.check(
    'real-like set: the room box of every cell lies inside its quad and holds 70% of the largest rectangle in it or all its notes',
    Object.keys(rl.room).length > 0 && rl.badRoom.length === 0,
    JSON.stringify([Object.keys(rl.room).length, rl.badRoom.slice(0, 4)]),
  );
  h.check(
    `real-like set: one size, every mark inside its cell, a crowd mark only past a cell's room (${counts(rl)})`,
    rl.badSize.length === 0 && rl.badIn.length === 0,
    JSON.stringify([rl.busiest, rl.badSize.slice(0, 3), rl.badIn.slice(0, 3)]),
  );
}

async function whereTwoMarksCross(ctx) {
  const { h, E, M, idle } = ctx;
  await E(
    `(async () => { const g = await (await fetch('/api/v3/memory/graph')).json(); ${M}.setData(g.nodes, g.edges || []); ${M}.fit(false); })()`,
  );
  await sleep(300);
  await idle();
  // where two marks cross in projection, hover and click take the one nearer the pointer
  const cr = await E(
    `(() => { const ms = ${M}.marks().filter((m) => !m.crowd), c = document.querySelector('.mem-c3-canvas').getBoundingClientRect(); const W = c.width, H = c.height; for (let i = 0; i < ms.length; i++) for (let j = i + 1; j < ms.length; j++) { const a = ms[i], b = ms[j], d = Math.hypot(a.x - b.x, a.y - b.y); const ok = (m) => m.x > 30 && m.x < W - 30 && m.y > 30 && m.y < H - 30; if (d > 0.5 * (a.r + b.r) && d < 1.5 * (a.r + b.r) && ok(a) && ok(b) && ms.every((m, k) => k === i || k === j || Math.hypot(m.x - (a.x + b.x) / 2, m.y - (a.y + b.y) / 2) > 3 * a.r)) return { a: a.id, b: b.id, ax: c.left + a.x, ay: c.top + a.y, bx: c.left + b.x, by: c.top + b.y }; } return null; })()`,
  );
  h.check('the demo set has marks that cross in projection', !!cr, JSON.stringify(cr));
  if (cr) {
    const at = (t) => [cr.ax + (cr.bx - cr.ax) * t, cr.ay + (cr.by - cr.ay) * t];
    const hovered = async (t) => {
      const p = at(t);
      await h.move(p[0] - 2, p[1] - 2, 1);
      await h.move(p[0], p[1], 2);
      await sleep(120);
      return E(`${M}.probe().hover`);
    };
    const hA = await hovered(0.3),
      hB = await hovered(0.7);
    h.check(
      'where two marks cross, hover takes the one nearer the pointer',
      hA === cr.a && hB === cr.b,
      JSON.stringify([hA, hB, cr.a, cr.b]),
    );
    const pb = at(0.7);
    await h.click(pb[0], pb[1]);
    await sleep(250);
    await idle();
    const sel = await E(`${M}.probe().selected`);
    h.check('where two marks cross, a click takes the one nearer the pointer', sel === cr.b, JSON.stringify([sel, cr.b]));
    await h.key('Escape');
  }
}

async function afterADrag(ctx) {
  const { h, E, themeName, M, turn, placed, before, frameBad, inside } = ctx;
  const v0 = await E(`${M}.view`);
  await turn(160, -40);
  const v1 = await E(`${M}.view`);
  h.check(
    'a drag turns the map (yaw and pitch change)',
    Math.abs(v1.yaw - v0.yaw) > 0.3 && Math.abs(v1.pitch - v0.pitch) > 0.05,
    JSON.stringify([v0, v1]),
  );
  const after = await placed('after');
  h.check(
    'after the rotation each name still stands at the point it names',
    after.ls.length > 0 && after.bad.length === 0,
    JSON.stringify(after.bad.slice(0, 3)),
  );
  h.check(
    'after the rotation the day names that are drawn still lie inside the map',
    after.ls.some((l) => l.role === 'date') && inside(after.ls).length === 0,
    JSON.stringify(inside(after.ls).slice(0, 3)),
  );
  const key = (l) => l.role + '|' + l.text;
  const moved = before.ls.filter((l) => {
    const a = after.ls.find((x) => key(x) === key(l));
    return a && Math.hypot(a.x - l.x, a.y - l.y) > 15;
  }).length;
  h.check('the names moved with the table (they are not stuck to the screen)', moved >= 3, String(moved));
  const frT = await frameBad('turned');
  h.check(
    'after the drag the whole map is still inside its panel: the top plane, every row name and every column name',
    frT.bad.length === 0,
    JSON.stringify(frT.bad.slice(0, 4)),
  );
  await h.shot(`memory-3d-turned-${themeName}-1512x982`);
}

// Fit and revealing a note (the address of a note) frame the whole map again
async function afterFitAndReveal(ctx) {
  const { h, E, notes, M, idle, probe, turn, frameBad } = ctx;
  await E(`${M}.fit(false)`);
  await sleep(300);
  await idle();
  const frF = await frameBad('fit');
  await E(`location.hash = '#/memory/' + ${JSON.stringify(notes[3].id)}`);
  await sleep(600);
  await idle();
  const frR = await frameBad('reveal');
  h.check(
    'after Fit and after revealing a note the whole map is inside its panel',
    frF.bad.length === 0 && frR.bad.length === 0 && (await probe()).selected === notes[3].id,
    JSON.stringify([frF.bad.slice(0, 3), frR.bad.slice(0, 3)]),
  );
  await E(`${M}.select(null)`);
  await turn(160, -40); // back to a turned view for the checks that follow
}

// a resize after a drag: the table is rebuilt, the camera stays, and the fit distance follows the new table
async function aResizeAfterADrag(ctx) {
  const { h, E, M, idle, probe } = ctx;
  const fd0 = await probe();
  await E(`(() => { const r = document.querySelector('.mem-c3'); r.style.width = (r.getBoundingClientRect().width - 160) + 'px'; })()`);
  await sleep(500);
  await idle();
  const fd1 = await probe();
  const camKept = ['yaw', 'pitch', 'dist'].every((k) => Math.abs(fd1.cam[k] - fd0.cam[k]) < 1e-9);
  await E(`${M}.fit(false)`);
  await sleep(200);
  const fd2 = await probe();
  h.check(
    'a resize after a drag rebuilds the table, keeps the camera and refreshes the fit distance',
    fd1.builds > fd0.builds &&
      fd0.moved &&
      fd1.moved &&
      camKept &&
      Math.abs(fd1.fitDist - fd0.fitDist) > 1e-6 &&
      Math.abs(fd1.fitDist - fd2.fitDist) < 1e-6 * fd2.fitDist,
    JSON.stringify([fd0.fitDist, fd1.fitDist, fd2.fitDist, fd0.builds, fd1.builds, camKept]),
  );
  await E(`document.querySelector('.mem-c3').style.width = ''`);
  await sleep(500);
  await idle();
}

// exactly as many notes as fit a cell, and one more; what a filter leaves; every mark of a close run
// One served note and copies of it share a cell. Its marks are read in the order they are drawn.
function theFullCellHelpers(ctx) {
  const { E, notes, M } = ctx;
  const full = notes.find((n) => n.status === 'active' && notes.some((q) => q !== n && q.namespace === n.namespace));
  const beside = notes.find((q) => q !== full && q.namespace === full.namespace);
  const fill = (k) =>
    E(
      `(async () => { const g = await (await fetch('/api/v3/memory/graph')).json(); const b = g.nodes.find((n) => n.id === ${JSON.stringify(full.id)}); ${M}.setData([...g.nodes, ...Array.from({ length: ${k} }, (_, i) => ({ ...b, id: 'invented-fit-' + i, title: 'Invented fit ' + i }))], g.edges || []); ${M}.fit(false); ${M}.redraw(); })()`,
    );
  const allMarks = () => E(`(${M}.redraw(), ${M}.marks().map((m) => ({ ...m, inside: ${M}.inCell(m.id) })))`);
  const ofFull = (ms) => {
    const c = ms.find((m) => m.id === full.id).cell;
    return ms.filter((m) => m.cell === c);
  };
  const closest = (l) => Math.min(Infinity, ...l.flatMap((a, i) => l.slice(i + 1).map((b) => Math.hypot(a.x - b.x, a.y - b.y))));
  const apartMarks = (l) => l.every((m) => !m.crowd && m.inside) && closest(l) >= 6 - 0.3;
  const oneBox = (l, n) => l.length === n && l.every((m) => m.crowd === n && m.inside) && new Set(l.map((m) => m.x + ' ' + m.y)).size === 1;
  // keep only `keep` notes of the full cell, as a filter would
  const leave = async (l, keep) => {
    const drop = l
      .filter((m) => m.id !== full.id)
      .slice(keep - 1)
      .map((m) => m.id);
    await E(
      `${M}.setVisible(new Set(${M}.probe().shown.concat(${M}.marks().map((m) => m.id)).filter((id) => !${JSON.stringify(drop)}.includes(id))))`,
    );
    const left = ofFull(await allMarks());
    await E(`${M}.setVisible(null)`);
    return left;
  };
  ctx.runs = 0;
  Object.assign(ctx, { full, beside, fill, allMarks, ofFull, closest, apartMarks, oneBox, leave });
}

function theSeenPartHelpers(ctx) {
  const { E } = ctx;
  // how far (u, v), in mark radii, is inside a mark's outline: less than 0 inside
  const depthIn = (pts, u, v) => {
    if (!pts) return Math.hypot(u, v) - 1;
    let inside = false,
      best = Infinity;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const [x1, y1] = pts[j],
        [x2, y2] = pts[i],
        dx = x2 - x1,
        dy = y2 - y1,
        t = Math.max(0, Math.min(1, ((u - x1) * dx + (v - y1) * dy) / (dx * dx + dy * dy)));
      if (y1 > v !== y2 > v && u < x1 + (dx * (v - y1)) / dy) inside = !inside;
      best = Math.min(best, Math.hypot(u - x1 - t * dx, v - y1 - t * dy));
    }
    return inside ? -best : best;
  };
  // a point in the middle of what is seen of a mark: inside its outline, outside every mark drawn after it
  const seenAt = (m, ms) => {
    const over = ms.slice(ms.findIndex((o) => o.id === m.id) + 1),
      pts = [];
    for (let u = -1.4; u <= 1.4; u += 0.1)
      for (let v = -1.4; v <= 1.4; v += 0.1) {
        const x = m.x + u * m.r,
          y = m.y + v * m.r;
        if (depthIn(m.outline, u, v) <= -0.1 && over.every((o) => depthIn(o.outline, (x - o.x) / o.r, (y - o.y) / o.r) > 0.1))
          pts.push([x, y]);
      }
    const mid = [0, 1].map((i) => pts.reduce((a, p) => a + p[i], 0) / pts.length),
      off = (p) => Math.hypot(p[0] - mid[0], p[1] - mid[1]);
    return pts.sort((a, b) => off(a) - off(b))[0] || null;
  };
  const mapOrigin = () =>
    E(`(() => { const r = document.querySelector('.mem-c3-canvas').getBoundingClientRect(); return [r.left, r.top]; })()`);
  Object.assign(ctx, { seenAt, mapOrigin });
}

async function theFullestCellAtEverySize(ctx) {
  for (const [vw, vh] of [
    [1512, 982],
    [1100, 720],
  ]) {
    const { fits, k, now } = await fillUntilTheNumberBox(ctx, vw, vh);
    await aFilterOnTheNumberBox(ctx, vw, vh, fits, now);
    await theCloseMarksOfACell(ctx, vw, vh, fits, k);
  }
  aRunOfCloseMarksWasSeen(ctx);
}

async function fillUntilTheNumberBox(ctx, vw, vh) {
  const { h, fill, allMarks, ofFull, closest, apartMarks, oneBox } = ctx;
  await h.viewport(vw, vh);
  await sleep(500);
  const badApart = [];
  let k = 0,
    last = [],
    now = [];
  for (; k < 40; k++) {
    await fill(k);
    now = ofFull(await allMarks());
    if (now[0].crowd) break;
    if (!apartMarks(now)) badApart.push([now.length, closest(now)]);
    last = now;
  }
  const fits = last.length;
  h.check(
    `${vw}x${vh}: every number of notes up to the ${fits} that fit a cell shows its own marks, 6 px apart or more`,
    fits >= 4 && badApart.length === 0,
    JSON.stringify([fits, badApart]),
  );
  h.check(
    `${vw}x${vh}: one note more than fit makes one number box for all ${fits + 1}`,
    oneBox(now, fits + 1),
    JSON.stringify([now.length, now.map((m) => m.crowd).slice(0, 3)]),
  );
  return { fits, k, now };
}

async function aFilterOnTheNumberBox(ctx, vw, vh, fits, now) {
  const { h, allMarks, ofFull, closest, apartMarks, oneBox, leave } = ctx;
  for (const keep of [fits, 4, 3, 2]) {
    const left = await leave(now, keep),
      back = ofFull(await allMarks());
    h.check(
      `${vw}x${vh}: a filter that leaves ${keep} notes of a number box shows ${keep} marks apart, and without it the box is back`,
      left.length === keep && apartMarks(left) && oneBox(back, fits + 1),
      JSON.stringify([left.length, left.map((m) => m.crowd).slice(0, 3), closest(left), back.length]),
    );
  }
}

async function theCloseMarksOfACell(ctx, vw, vh, fits, k) {
  const { h, E, M, fill, allMarks, ofFull, closest, seenAt, mapOrigin } = ctx;
  // the fullest cell without a box: where its marks are close, each is taken at the part of it that is seen
  await fill(fits - ofFull(await allMarks()).length + k);
  const ms = await allMarks(),
    run = ofFull(ms);
  if (!run.some((a) => run.some((b) => a !== b && Math.hypot(a.x - b.x, a.y - b.y) < 1.43 * (a.r + b.r)))) return;
  ctx.runs++;
  const origin = await mapOrigin(),
    missedHover = [],
    missedClick = [];
  // the invented notes are not served: their reading is left waiting
  await E(
    `window.__fetch = window.fetch, window.fetch = (u, o) => (/invented-fit/.test(String((u && u.url) || u)) ? new Promise(() => {}) : window.__fetch(u, o))`,
  );
  for (const m of run) {
    const at = seenAt(m, ms);
    if (!at) {
      missedHover.push([m.id, 'nothing of it is seen']);
      continue;
    }
    const x = origin[0] + at[0],
      y = origin[1] + at[1];
    await h.move(x - 1, y - 1, 1);
    await h.move(x, y, 1);
    await sleep(60);
    const hover = await E(`${M}.probe().hover`);
    if (hover !== m.id) missedHover.push([m.id, hover]);
    await h.click(x, y);
    await sleep(80);
    const sel = await E(`${M}.probe().selected`);
    if (sel !== m.id) missedClick.push([m.id, sel]);
    await E(`location.hash = '#/memory'`);
    await h.until(`${M}.probe().selected === null`, 5000);
  }
  await E(`window.fetch = window.__fetch`);
  h.check(
    `${vw}x${vh}: each of the ${run.length} close marks of a cell can be hovered at the part of it that is seen`,
    run.length === fits && missedHover.length === 0,
    JSON.stringify([run.length, closest(run), missedHover]),
  );
  h.check(
    `${vw}x${vh}: each of the ${run.length} close marks of a cell is chosen by a click at the part of it that is seen`,
    run.length === fits && missedClick.length === 0,
    JSON.stringify(missedClick),
  );
}

function aRunOfCloseMarksWasSeen(ctx) {
  const { h } = ctx;
  h.check('at least one of the two sizes draws a cell as a run of close marks', ctx.runs >= 1, String(ctx.runs));
}

// a number box names no single note under the pointer; the keyboard cursor names the note Enter opens
async function aNumberBoxUnderThePointer(ctx) {
  const { h, E, M, fill, allMarks, ofFull, mapOrigin } = ctx;
  await h.viewport(1512, 982);
  await sleep(500);
  await fill(20);
  const boxed = ofFull(await allMarks());
  const origin5 = await mapOrigin();
  await h.move(origin5[0] + boxed[0].x, origin5[1] + boxed[0].y, 3);
  await sleep(150);
  const tipTitle = () => E(`(document.querySelector('.mem-c3 .mem-tip:not([hidden]) .mem-tip-title') || {}).textContent || ''`);
  const titled = await E(`(${M}.redraw(), ${M}.labels().filter((l) => l.role === 'title').map((l) => l.text))`);
  h.check(
    'the pointer on a number box says how many notes are there and names none of them',
    boxed[0].crowd >= 20 && !!(await E(`${M}.probe().hover`)) && (await tipTitle()) === boxed.length + ' notes here' && titled.length === 0,
    JSON.stringify([boxed[0].crowd, await tipTitle(), titled]),
  );
  Object.assign(ctx, { origin5, tipTitle });
}

// a box of one author's notes carries their shape and colour; one of several authors' is plain, with a small mark of
// each on its top edge: read on the canvas, where the one shape stands before the number and where the marks stand
async function aBoxOfOneAuthor(ctx) {
  const { h, E, M, full } = ctx;
  const numberBox = (authors) =>
    E(`(async () => {
    const g = await (await fetch('/api/v3/memory/graph')).json(), b = g.nodes.find((n) => n.id === ${JSON.stringify(full.id)}), of = ${JSON.stringify(authors)};
    ${M}.setData(Array.from({ length: 20 }, (_, i) => ({ ...b, id: 'invented-fit-' + i, title: 'Invented fit ' + i, owner: of[i % of.length] })), []); ${M}.fit(false); ${M}.redraw();
    const c = document.querySelector('.mem-c3-canvas'), k = c.width / c.getBoundingClientRect().width, m = ${M}.marks()[0], probe = document.querySelector('.mem-c3-probe');
    const px = (x, y) => [...c.getContext('2d').getImageData(Math.round(x * k), Math.round(y * k), 1, 1).data].slice(0, 3);
    probe.style.color = 'var(--v3-' + m.tone + ')';
    const rgb = () => getComputedStyle(probe).color.match(/[\\d.]+/g).slice(0, 3).map(Number), like = (p, to) => p.every((v, i) => Math.abs(v - to[i]) < 40);
    const tone = rgb(), near = (p) => like(p, tone);
    const got = { crowd: m.crowd, reach: m.reach, shape: near(px(m.x - m.reach + (10 * m.r) / 5, m.y)), edge: near(px(m.x - m.reach, m.y)) };
    // the marks over the number stand 6.8 px apart, 5.4 px above the middle, for a mark of 5 px (map-draw.js)
    const { authorStyle } = await import('/v3/memory/common.js');
    got.over = of.map((owner, i) => {
      probe.style.color = 'var(--v3-' + authorStyle(owner).tone + ')';
      return like(px(m.x + ((i - (of.length - 1) / 2) * 6.8 * m.r) / 5, m.y - (5.4 * m.r) / 5), rgb());
    });
    return got;
  })()`);
  const ofOne = await numberBox(['Invented One']),
    ofTwo = await numberBox(['Invented One', 'Invented Two']);
  h.check(
    "a number box of one author's notes has their shape and colour; one of several authors' is plain, with each one's mark over the number",
    ofOne.crowd === 20 && ofOne.shape && ofOne.edge && ofTwo.crowd === 20 && !ofTwo.shape && !ofTwo.edge && ofTwo.over.every(Boolean),
    JSON.stringify([ofOne, ofTwo]),
  );
}

// the pointer on a mark: one plate on the map says its title and whose it is, and no second box is seen
async function aMarkSaidOnce(ctx) {
  const { h, E, M, full, origin5 } = ctx;
  await E(
    `(${M}.setData(${JSON.stringify([{ ...full, id: 'invented-alone', title: 'Invented alone' }])}, []), ${M}.fit(false), ${M}.redraw())`,
  );
  const spot = await E(`(() => { const m = ${M}.marks()[0]; return [m.x, m.y]; })()`);
  await h.move(origin5[0] + spot[0], origin5[1] + spot[1], 3);
  await sleep(150);
  const saidOnce = await E(
    `(() => { const t = document.querySelector('.mem-c3 .mem-tip'), r = t.getBoundingClientRect(); ${M}.redraw(); const said = ${M}.probe().said;
      return { box: !t.hidden && r.width > 2 && r.height > 2, by: said && said.by.join(), map: ${M}.labels().filter((l) => l.role === 'title').map((l) => l.text) }; })()`,
  );
  h.check(
    'the pointer on a mark is told its title and author once, on the plate on the map, with no second box',
    !saidOnce.box && saidOnce.by === full.owner && saidOnce.map.join() === 'Invented alone',
    JSON.stringify(saidOnce),
  );
}

async function walkingWithTheKeyboard(ctx) {
  const { h, E, notes, M, idle, full, beside, fill, tipTitle } = ctx;
  await h.move(5, 5, 2);
  await fill(20);
  await E(`(${M}.select(${JSON.stringify(beside.id)}), document.querySelector('.mem-c3').focus())`);
  const walked = [];
  const stepTo = async (key) => {
    await h.key(key);
    await sleep(80);
    const at = await E(
      `(() => { const id = ${M}.probe().cursor, m = ${M}.marks().find((q) => q.id === id); return { id, crowd: m ? m.crowd : -1 }; })()`,
    );
    const want =
      at.id && at.id.startsWith('invented-fit-') ? 'Invented fit ' + at.id.slice(13) : (notes.find((n) => n.id === at.id) || {}).title;
    walked.push({ ...at, want, said: await tipTitle() });
    return at.id;
  };
  await stepTo('ArrowLeft'); // the last related note: one of the copies in the box
  for (let i = 0; i < 80 && (await stepTo('ArrowRight')) !== full.id; i++);
  const wrong = walked.filter((w) => w.said !== w.want);
  h.check(
    'walking with the keyboard says the title of the note Enter will open, also for a note in a number box',
    walked.filter((w) => w.crowd > 0).length >= 2 && wrong.length === 0,
    JSON.stringify([walked.length, wrong.slice(0, 3)]),
  );
  await h.key('Enter');
  const entered = await h.until(`${M}.probe().selected === ${JSON.stringify(full.id)}`, 5000);
  h.check(
    'Enter opens the note the cursor named in a number box',
    entered && walked[walked.length - 1].id === full.id && walked[walked.length - 1].crowd > 0,
    JSON.stringify([walked[walked.length - 1], await E(`${M}.probe().selected`)]),
  );
  await E(`location.hash = '#/memory'`);
  await h.until(`${M}.probe().selected === null`, 5000);
  await E(
    `(async () => { const g = await (await fetch('/api/v3/memory/graph')).json(); ${M}.setData(g.nodes, g.edges || []); ${M}.fit(false); })()`,
  );
  await sleep(300);
  await idle();
}

// the narrow map: 160 invented notes over twelve weeks, some cells of six
async function theNarrowMap(ctx) {
  const { h, E, themeName, M, idle, KINDS, hit } = ctx;
  await h.viewport(1100, 720);
  await sleep(600);
  await E(`(() => { const nodes = [], kinds = ${JSON.stringify(KINDS)}, conf = ['measured', 'estimated', 'unsourced'], owners = ['Alder', 'Birch', 'Cedar', 'Elm'];
    const add = (pos, week) => { const i = nodes.length; nodes.push({ id: 'invented-narrow-' + i, title: 'Invented narrow ' + i, kind: kinds[pos % 5], confidence: conf[Math.floor(pos / 5)], status: 'active', namespace: 'topics/narrow', owner: owners[i % 4], date: new Date(Date.now() - week * 7 * 86400000).toISOString().slice(0, 10) }); };
    const full = (pos) => (pos * 7) % 11;
    for (let pos = 0; pos < 14; pos++) for (let j = 0; j < 6; j++) add(pos, full(pos));
    for (let j = 0; nodes.length < 160; j++) add(j % 15, (full(j % 15) + 1 + Math.floor(j / 15)) % 12);
    ${M}.setData(nodes, []); ${M}.fit(false); })()`);
  await sleep(300);
  await idle();
  const nw =
    await E(`(() => { const m = ${M}; m.redraw(); const f = m.frame(), c = document.querySelector('.mem-c3-canvas').getBoundingClientRect();
    return { f, marks: m.marks(), labels: m.labels(), levels: m.levels().length, buttons: [...document.querySelectorAll('.mem-c3 .mem-ctl')].map((b) => { const r = b.getBoundingClientRect(); return { x: r.left - c.left, y: r.top - c.top, w: r.width, h: r.height }; }) }; })()`);
  h.check(
    '1100x720: the map is narrow (under 600 px, taller than wide) and holds 160 notes',
    nw.f.w < 600 && nw.f.h > nw.f.w && nw.marks.length === 160,
    JSON.stringify([nw.f.w, nw.f.h, nw.marks.length]),
  );
  const tall = (Math.max(...nw.f.corners.map((p) => p[1])) - Math.min(...nw.f.corners.map((p) => p[1]))) / nw.f.h;
  h.check('narrow map: the table uses at least 60 % of the height', tall >= 0.6, tall.toFixed(3));
  const datesNamed = nw.labels.filter((l) => l.role === 'date').length;
  h.check('narrow map: every date is named', nw.levels >= 12 && datesNamed === nw.levels, JSON.stringify([datesNamed, nw.levels]));
  const boxOf = (m) => ({ x: m.x - m.r, y: m.y - m.r, w: 2 * m.r, h: 2 * m.r });
  const onMarks = nw.labels.flatMap((l) => nw.marks.filter((m) => hit(l.box, boxOf(m))).map((m) => [l.role, l.text, m.id]));
  h.check(
    'narrow map: no name lies on a mark at the start view',
    nw.labels.length >= 22 && onMarks.length === 0,
    JSON.stringify([onMarks.length, onMarks.slice(0, 3)]),
  );
  // a button is clear when no mark, no name and no corner of the table is under it
  const under = nw.buttons.flatMap((b) => [
    ...nw.marks.filter((m) => hit(b, boxOf(m))).map((m) => m.id),
    ...nw.labels.filter((l) => hit(b, l.box)).map((l) => l.text),
    ...nw.f.corners.filter((p) => hit(b, { x: p[0], y: p[1], w: 1, h: 1 })),
  ]);
  h.check('narrow map: the two buttons are clear', nw.buttons.length === 2 && under.length === 0, JSON.stringify(under.slice(0, 4)));
  const boxes = nw.marks.filter((m) => m.crowd).length;
  h.check('narrow map: cells of six show their marks, with no number box', boxes === 0, String(boxes));
  await h.shot(`memory-3d-narrow-${themeName}-1100x720`);
  await E(
    `(async () => { const g = await (await fetch('/api/v3/memory/graph')).json(); ${M}.setData(g.nodes, g.edges || []); ${M}.fit(false); })()`,
  );
  await sleep(300);
  await idle();
}

// The axis names that do not stand outside the floor by their own column or row; with `all` none may be left out,
// else three may.
async function offOwnEdge({ E, M, labels }, all) {
  const ls = await labels(),
    s = await E(`${M}.strips()`),
    f = await E(`${M}.floor()`);
  const r = await E(`(() => { const c = document.querySelector('.mem-c3-canvas').getBoundingClientRect(); return [c.left, c.top]; })()`);
  const floor = [];
  for (const [x, z] of [
    [f.x0, f.zB],
    [f.x1, f.zB],
    [f.x1, f.zF],
    [f.x0, f.zF],
  ])
    floor.push(await E(`${M}.screenOf(${x}, ${f.y}, ${z})`));
  const within = (x, y) => {
    let inside = false;
    for (let i = 0, j = 3; i < 4; j = i++) {
      const p = floor[i],
        q = floor[j];
      if (p.y > y !== q.y > y && x < p.x + ((q.x - p.x) * (y - p.y)) / (q.y - p.y)) inside = !inside;
    }
    return inside;
  };
  let gone = 0;
  const bad = [],
    on = (v, a) => Math.abs(v - a) < 1e-6,
    between = (v, a, b) => v >= a - 1e-6 && v <= b + 1e-6;
  const onItsEdge = (l, role, w) => {
    return (
      l &&
      (role === 'column'
        ? between(l.anchor[0], w.x0, w.x1) && (on(l.anchor[2], f.zF) || on(l.anchor[2], f.zB))
        : between(l.anchor[2], w.z0, w.z1) && (on(l.anchor[0], f.x0) || on(l.anchor[0], f.x1)))
    );
  };
  const judge = (role, c) => {
    const l = ls.find((q) => q.role === role && q.text === c.text),
      w = c.world;
    if (!l && !all) {
      gone++;
      return;
    }
    const own = onItsEdge(l, role, w);
    if (!own || l.plate || within(r[0] + l.box.x + l.box.w / 2, r[1] + l.box.y + l.box.h / 2))
      bad.push([role, c.text, l && [l.anchor, l.box, l.plate]]);
  };
  for (const [role, list] of [
    ['column', s.cols],
    ['row', s.rows],
  ])
    for (const c of list) judge(role, c);
  if (gone > 3) bad.push(['left out', gone]);
  return bad;
}

async function axisNamesOutsideTheFloor(ctx) {
  const { h, E, M, idle, turn } = ctx;
  for (const [vw, vh] of [
    [1440, 900],
    [1100, 720],
  ]) {
    await h.viewport(vw, vh);
    await sleep(500);
    await E(`${M}.fit(false)`);
    await sleep(200);
    await idle();
    const atStart = await offOwnEdge(ctx, true);
    h.check(
      `${vw}x${vh}: every axis name stands outside the floor by its own column or row at the start view`,
      atStart.length === 0,
      JSON.stringify(atStart.slice(0, 3)),
    );
    // the title of the chosen note, whichever it is, covers no date and no axis name
    const covering =
      await E(`(() => { const m = ${M}, hit = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h, bad = []; let titles = 0;
      for (const id of m.probe().shown) { m.select(id); m.redraw(); const ls = m.labels(), t = ls.find((l) => l.role === 'title'); if (!t) continue; titles++; for (const l of ls) if (l.role !== 'title' && hit(t.box, l.box)) bad.push([id, l.text]); }
      m.select(null); return { titles, notes: m.probe().shown.length, bad }; })()`);
    h.check(
      `${vw}x${vh}: the title of the chosen note covers no date and no axis name`,
      covering.titles === covering.notes && covering.bad.length === 0,
      JSON.stringify([covering.titles, covering.notes, covering.bad.slice(0, 3)]),
    );
    await turn(70, -20);
    const turned = await offOwnEdge(ctx);
    h.check(
      `${vw}x${vh}: every axis name stands outside the floor by its own column or row in a turned view`,
      turned.length === 0,
      JSON.stringify(turned.slice(0, 3)),
    );
  }
  await h.viewport(1512, 982);
  await sleep(500);
  await E(`${M}.fit(false)`);
  await sleep(200);
  await idle();
}

// the least left on each side over a turn in steps of 5 degrees
async function overATurn({ E, M }, room) {
  const yaw = await E(`${M}.view.yaw`),
    least = { left: 1e9, right: 1e9, top: 1e9, bottom: 1e9 };
  for (let i = 0; i < 72; i++) {
    // twice: in the frame that takes the dates to another corner, none are written
    await E(`(${M}.orbit(${yaw + (i * Math.PI) / 36} - ${M}.view.yaw, 0), ${M}.redraw())`);
    const r = await room();
    for (const side of /** @type {const} */ (['left', 'right', 'top', 'bottom'])) least[side] = Math.min(least[side], r[side]);
  }
  await E(`${M}.fit(false)`);
  return least;
}
// Are the sides alike to `across` and `down` px, and does it fill the room of `r` one way?
function alikeAndFull(r, seen, across, down) {
  const middle = Math.abs(seen.left - seen.right) <= across && Math.abs(seen.top - seen.bottom) <= down;
  return middle && Math.max(1 - (seen.left + seen.right) / r.w, 1 - (seen.top + seen.bottom) / r.h) >= 0.8;
}
// Is what `r`, the view at rest, or a whole turn shows in the middle of the room, and does it fill it?
async function inTheMiddle(ctx, r, room) {
  // a narrow map keeps the strip of the buttons free on top, so it stands that much lower
  const narrowed = r.w < 600 && r.h > r.w,
    byView = narrowed || r.w < 560,
    seen = byView ? r : await overATurn(ctx, room),
    cut = Math.min(seen.left, seen.right, seen.top, seen.bottom) < 0 || r.under > 0;
  const [across, down] = byView ? [40, narrowed ? 56 : 24] : [8, 8];
  return { ok: !cut && alikeAndFull(r, seen, across, down), said: byView ? r : { w: r.w, h: r.h, turn: seen, under: r.under } };
}

// at rest the map stands in the middle of its room and fills it, names included
// What is seen: the corners of the table, the strips the column names stand on, and every date and name. `left`,
// `right`, `top` and `bottom` are what it leaves of the map on each side; the two buttons lie on none of it at the start.
// The middle of the box stays at one point over a turn, so a wide room is judged by the reach of a WHOLE turn at the
// start tilt: the least left on each side over it, as much left as right and as much above as below, to 8 px. A narrow
// map and a room under 560 px are placed view by view: there the view itself is judged.
async function atRestInTheMiddleOfItsRoom(ctx) {
  const { h, E, themeName, M, idle } = ctx;
  const room = () =>
    E(`(() => { const m = ${M}; m.redraw(); const f = m.frame(), c = document.querySelector('.mem-c3-canvas').getBoundingClientRect();
    const names = m.labels().filter((l) => l.role !== 'title'), strips = m.strips().cols.flatMap((s) => s.p);
    const pts = [...f.corners, ...strips], xs = [...pts.map((p) => p[0]), ...names.flatMap((l) => [l.box.x, l.box.x + l.box.w])], ys = [...pts.map((p) => p[1]), ...names.flatMap((l) => [l.box.y, l.box.y + l.box.h])];
    const under = [...document.querySelectorAll('.mem-c3 .mem-ctl')].flatMap((b) => { const r = b.getBoundingClientRect(), x = r.left - c.left, y = r.top - c.top, hit = (a) => a.x < x + r.width && x < a.x + a.w && a.y < y + r.height && y < a.y + a.h;
      return [...pts.filter((p) => hit({ x: p[0], y: p[1], w: 1, h: 1 })), ...names.filter((l) => hit(l.box)).map((l) => l.text)]; });
    return { w: f.w, h: f.h, left: Math.round(Math.min(...xs)), right: Math.round(f.w - Math.max(...xs)), top: Math.round(Math.min(...ys)), bottom: Math.round(f.h - Math.max(...ys)), under: under.length }; })()`);
  for (const [vw, vh] of [
    [1100, 720],
    [1440, 900],
    [1900, 1000],
  ]) {
    await h.viewport(vw, vh);
    for (const panels of ['open', 'folded']) {
      if (panels === 'folded')
        await E(
          `(document.querySelector('.mem-collapse').click(), [...document.querySelectorAll('.mem-sidebar-btn')].find((b) => !b.hidden && b.title === 'Hide the reader').click())`,
        );
      await sleep(600);
      await E(`${M}.fit(false)`);
      await idle();
      const r = await room();
      const { ok, said } = await inTheMiddle(ctx, r, room);
      h.check(`${vw}x${vh}, panels ${panels}: the whole map stands in the middle of its room and fills it`, ok, JSON.stringify(said));
      await h.shot(`memory-3d-room-${themeName}-${vw}-${panels}`);
    }
    await E(
      `(document.querySelector('.mem-left > .mem-strip').click(), document.querySelector('.mem-side > .mem-strip').click(), document.activeElement.blur())`,
    );
  }
  await h.viewport(1512, 982);
  await sleep(600);
  await E(`${M}.fit(false)`);
  await sleep(200);
  await idle();
}

// the rotation centre is the table centre, whatever is selected
async function theSelectionHelpers(ctx) {
  const { h, E, notes, edges, M, idle, probe } = ctx;
  const centreOk = async () => {
    const c = (await probe()).centre;
    return c.every((v) => v === 0);
  };
  h.check('after the drag the rotation centre is the table centre', await centreOk());
  // a mark that is not hidden behind another or off the screen
  const alpha = (id) =>
    E(
      `(() => { const c = document.querySelector('.mem-c3-canvas'); const p = ${M}.nodeScreenRect(${JSON.stringify(id)}); if (!p) return -1; const r = c.getBoundingClientRect(); const k = c.width / r.width; return c.getContext('2d').getImageData(Math.round((p.x - r.left) * k), Math.round((p.y - r.top) * k), 1, 1).data[3]; })()`,
    );
  await E(`${M}.fit(false)`);
  await sleep(200);
  await idle();
  const onScreen = await E(
    `${JSON.stringify(notes.map((n) => n.id))}.filter((id) => { const p = ${M}.nodeScreenRect(id); const r = document.querySelector('.mem-c3-canvas').getBoundingClientRect(); return p && p.x > r.left + 20 && p.x < r.right - 20 && p.y > r.top + 20 && p.y < r.bottom - 20; })`,
  );
  const withLink =
    onScreen.find((id) => {
      return edges.some((e) => e.type === 'supersedes' && (e.from === id || e.to === id));
    }) || onScreen[0];
  const other = onScreen.find(
    (id) => id !== withLink && notes.find((x) => x.id === id).namespace !== notes.find((x) => x.id === withLink).namespace,
  );
  h.check(
    'the demo notes have a note with a superseded_by or replaces link to select',
    !!withLink && !!other && edges.some((e) => e.type === 'supersedes'),
  );
  Object.assign(ctx, { centreOk, alpha, onScreen, withLink, other });
}

// the shelves are opaque behind the marks, so dimming is read as the change of the pixel under a mark
// a filled mark is read under its centre; a hollow ghost (superseded or expired) is empty there, so it is read on its
// outline: the middle of the first edge of its shape, in the page's own pixels. A filled mark is read at two more
// places above and below, as a line of the shelves in the mark's own colour may run under one of them
async function theLinkedNotes(ctx) {
  const { h, E, notes, edges, M, probe, clickNote, circ, centreOk, onScreen, withLink } = ctx;
  const ghostIds = notes.filter((n) => n.status && n.status !== 'active').map((n) => n.id);
  const rgbAll = async () => {
    const ms = Object.fromEntries((await E(`${M}.marks()`)).map((m) => [m.id, m]));
    const pts = {};
    for (const id of onScreen) {
      const p = await E(`${M}.nodeScreenRect(${JSON.stringify(id)})`),
        m = ms[id];
      let dx = 0,
        dy = 0;
      if (m && ghostIds.includes(id)) {
        const sh = m.outline || circ;
        dx = ((sh[0][0] + sh[1][0]) / 2) * m.r;
        dy = ((sh[0][1] + sh[1][1]) / 2) * m.r;
      }
      const up = m && !ghostIds.includes(id) ? m.r * 0.45 : 0;
      pts[id] = [0, -up, up].map((more) => [p.x + dx, p.y + dy + more]);
    }
    return E(
      `(() => { const c = document.querySelector('.mem-c3-canvas'); const r = c.getBoundingClientRect(); const k = c.width / r.width; const g = c.getContext('2d'); const o = {}; const pts = ${JSON.stringify(pts)}; for (const id in pts) o[id] = pts[id].map((p) => [...g.getImageData(Math.round((p[0] - r.left) * k), Math.round((p[1] - r.top) * k), 1, 1).data]); return o; })()`,
    );
  };
  const pxDiff = (a, b) => Math.max(...a.map((q, i) => Math.abs(q[0] - b[i][0]) + Math.abs(q[1] - b[i][1]) + Math.abs(q[2] - b[i][2])));
  const rgb0 = await rgbAll();
  await clickNote(withLink);
  ctx.pr = await probe();
  h.check('clicking a mark selects that note', ctx.pr.selected === withLink, JSON.stringify(ctx.pr.selected));
  h.check('the rotation centre did not move on select', await centreOk());
  const got = ctx.pr.linked;
  const wantSame = notes
    .filter((n) => n.namespace === notes.find((x) => x.id === withLink).namespace && n.id !== withLink)
    .map((n) => n.id);
  const wantChain = edges
    .filter((e) => e.type === 'supersedes' && (e.from === withLink || e.to === withLink))
    .map((e) => (e.from === withLink ? e.to : e.from));
  h.check(
    'the notes of the same scope and the superseded_by / replaces notes are the related ones',
    wantSame.every((id) => got.includes(id)) && wantChain.every((id) => got.includes(id)),
    JSON.stringify([got.length, wantSame.length, wantChain.length]),
  );
  const rgb1 = await rgbAll();
  Object.assign(ctx, { pxDiff, rgb0, got, wantSame, wantChain, rgb1 });
}

// a mark under the plate of a title shows the plate: it is not read
async function theDimmedMarks(ctx) {
  const { h, E, M, onScreen, withLink, other, pxDiff, rgb0, got, rgb1 } = ctx;
  const covered = await E(
    `(() => { const m = ${M}, plates = m.labels().filter((l) => l.role === 'title').map((l) => l.box); return m.marks().filter((k) => plates.some((b) => k.x > b.x && k.x < b.x + b.w && k.y > b.y && k.y < b.y + b.h)).map((k) => k.id); })()`,
  );
  const linkedOn = got.find((id) => rgb0[id]) || withLink;
  const dSel = pxDiff(rgb0[withLink], rgb1[withLink]),
    dLinked = pxDiff(rgb0[linkedOn], rgb1[linkedOn]),
    dimmed = onScreen.filter((id) => id !== withLink && !got.includes(id) && !covered.includes(id)),
    dEach = dimmed.map((id) => [id, pxDiff(rgb0[id], rgb1[id])]),
    dOther = Math.min(...dEach.map((d) => d[1]), pxDiff(rgb0[other], rgb1[other])); // every dimmed mark changes under its centre
  h.check(
    'the selected and the related marks stay lit, the other marks are dimmed',
    dOther > 40 &&
      (
        await E(
          `[${M}.markAlpha(${JSON.stringify(withLink)}), ${M}.markAlpha(${JSON.stringify(linkedOn)}), ${M}.markAlpha(${JSON.stringify(other)})]`,
        )
      ).join() === '1,1,0.12',
    JSON.stringify([dSel, dLinked, dOther, dEach.filter((d) => d[1] <= 40).slice(0, 4)]),
  );
}

// the selected ring stands on the selected note (read on the canvas: the text colour all round it, at the ring's radius),
// and each link ends on the mark of the note it names
async function theRingAndItsLinks(ctx) {
  const { h, E, themeName, M, near, onScreen, withLink, wantSame, wantChain } = ctx;
  const ringInfo = await E(`${M}.rings()`);
  const selPt = await E(`${M}.nodeScreenRect(${JSON.stringify(withLink)})`),
    cvs = await E(`(() => { const r = document.querySelector('.mem-c3-canvas').getBoundingClientRect(); return [r.left, r.top]; })()`);
  h.check(
    'the selected ring is on the selected note',
    !!ringInfo.selected &&
      ringInfo.selected.id === withLink &&
      near(ringInfo.selected.x + cvs[0], selPt.x, 0.6) &&
      near(ringInfo.selected.y + cvs[1], selPt.y, 0.6),
    JSON.stringify([ringInfo.selected, selPt]),
  );
  const ringPx = await E(
    `(() => { const c = document.querySelector('.mem-c3-canvas'), k = c.width / c.getBoundingClientRect().width, g = c.getContext('2d'), s = ${JSON.stringify(ringInfo.selected)}; const t = getComputedStyle(document.querySelector('.mem-c3')).getPropertyValue('--v3-text'); const probe = document.createElement('span'); probe.style.color = t.trim(); document.body.append(probe); const m = /rgba?\\(\\s*([\\d.]+)[ ,]+([\\d.]+)[ ,]+([\\d.]+)/.exec(getComputedStyle(probe).color); probe.remove(); const want = [+m[1], +m[2], +m[3]]; return [0, 1, 2, 3, 4, 5, 6, 7].map((i) => { const a = i * Math.PI / 4 + 0.3, d = g.getImageData(Math.round((s.x + Math.cos(a) * s.r) * k), Math.round((s.y + Math.sin(a) * s.r) * k), 1, 1).data; return Math.abs(d[0] - want[0]) + Math.abs(d[1] - want[1]) + Math.abs(d[2] - want[2]); }); })()`,
  );
  h.check(
    'the selected ring is drawn all round the selected note in the text colour (canvas pixels)',
    ringPx.length === 8 && ringPx.every((d) => d < 90),
    JSON.stringify(ringPx),
  );
  const linkPts = await E(`${JSON.stringify(ringInfo.links.map((l) => l.id))}.map((id) => ${M}.nodeScreenRect(id))`);
  const linkOff = ringInfo.links
    .filter((l, i) => !linkPts[i] || !near(l.x + cvs[0], linkPts[i].x, 0.6) || !near(l.y + cvs[1], linkPts[i].y, 0.6))
    .map((l) => l.id);
  const wantLinked = [...new Set([...wantSame, ...wantChain])].filter((id) => onScreen.includes(id));
  h.check(
    'the links end on the marks of the related notes (same scope, replaced and replacing)',
    linkOff.length === 0 && wantLinked.every((id) => ringInfo.links.some((l) => l.id === id)) && ringInfo.links.length >= wantChain.length,
    JSON.stringify([linkOff, ringInfo.links.length, wantLinked.length]),
  );
  await h.shot(`memory-3d-selected-${themeName}-1512x982`);
}

async function anotherMarkAndEscape(ctx) {
  const { h, idle, probe, turn, clickNote, placed, centreOk, alpha, withLink, other } = ctx;
  await clickNote(other);
  ctx.pr = await probe();
  h.check(
    'selecting another mark moves the selection and not the centre',
    ctx.pr.selected === other && (await centreOk()),
    JSON.stringify(ctx.pr.selected),
  );
  await turn(-90, 30);
  h.check('turning with a note selected still turns about the table centre', await centreOk());
  const aNow = await alpha(other);
  h.check('the other note is now the lit one', aNow > 150);
  await h.key('Escape');
  await sleep(250);
  await idle();
  ctx.pr = await probe();
  h.check(
    'Escape unselects, nothing stays dimmed, and the centre is still the table centre',
    ctx.pr.selected === null && ctx.pr.linked.length === 0 && (await centreOk()) && (await alpha(withLink)) > 150,
    JSON.stringify([ctx.pr.selected, await alpha(withLink)]),
  );
  h.check('with nothing selected the map is idle (no frame pending)', (await probe()).idle);
  const lbl = await placed('end');
  h.check(
    'the names still stand at their points after select and unselect',
    lbl.ls.length > 0 && lbl.bad.length === 0,
    JSON.stringify(lbl.bad.slice(0, 3)),
  );
}

// the map is built again between the press and the release (new notes, a resize)
async function aReleaseToldLate(ctx) {
  const { h, E, M, idle, probe, withLink } = ctx;
  await E(`${M}.fit(false)`);
  await sleep(200);
  await idle();
  // The new notes are put in by the release itself, ahead of the map's own listener: no frame can come between.
  const rebuildOnRelease = (without) =>
    E(`(async () => {
    const g = await (await fetch('/api/v3/memory/graph')).json();
    const nodes = g.nodes.filter((n) => n.id !== ${JSON.stringify(without || '')});
    window.__between = null;
    document.addEventListener('pointerup', () => {
      const before = ${M}.probe();
      ${M}.setData(nodes, g.edges || []);
      const after = ${M}.probe();
      window.__between = { built: after.builds - before.builds, drawn: after.frames - before.frames, pending: !after.idle };
    }, { capture: true, once: true });
  })()`);
  const pressAndRebuild = async (id, without) => {
    const p = await E(`${M}.nodeScreenRect(${JSON.stringify(id)})`);
    await h.move(p.x, p.y, 3);
    await h.mouse('mousePressed', p.x, p.y);
    await rebuildOnRelease(without);
    await h.mouse('mouseReleased', p.x, p.y);
    await sleep(250);
    await idle();
    return E(
      `({ ...window.__between, selected: ${M}.probe().selected, listed: document.querySelectorAll('.mem-pile-note').length, hash: location.hash })`,
    );
  };
  // A web view that comes late to a release tells it as a mouseup without a pointerup.
  const lateNote = await E(`${M}.nodeScreenRect(${JSON.stringify(withLink)})`);
  await h.move(lateNote.x, lateNote.y, 3);
  await h.mouse('mousePressed', lateNote.x, lateNote.y);
  await h.lateRelease(lateNote.x, lateNote.y);
  await sleep(250);
  await idle();
  h.check(
    'a release told without a pointerup opens the note pressed',
    (await probe()).selected === withLink,
    JSON.stringify((await probe()).selected),
  );
  const corner = await E(
    `(() => { const r = document.querySelector('.mem-c3-canvas').getBoundingClientRect(); return [r.left + 40, r.bottom - 40]; })()`,
  );
  await h.move(corner[0], corner[1], 2);
  await h.mouse('mousePressed', corner[0], corner[1]);
  await h.mouse('mouseMoved', corner[0] + 60, corner[1], { buttons: 1 });
  await h.lateRelease(corner[0] + 60, corner[1]);
  await idle();
  const turned = await E(`({ yaw: ${M}.probe().cam.yaw, turning: !!document.querySelector('.is-turning') })`);
  // Another button is down with the next move, as when the late release was told.
  await h.mouse('mouseMoved', corner[0] + 200, corner[1], { buttons: 1 });
  await sleep(150);
  await idle();
  const rest = await E(`({ yaw: ${M}.probe().cam.yaw, turning: !!document.querySelector('.is-turning') })`);
  h.check(
    'a release told without a pointerup ends the turn of the map',
    !turned.turning && !rest.turning && typeof turned.yaw === 'number' && rest.yaw === turned.yaw,
    JSON.stringify([turned, rest]),
  );
  Object.assign(ctx, { pressAndRebuild });
}

async function newDataUnderAPress(ctx) {
  const { h, E, M, idle, withLink, other, pressAndRebuild } = ctx;
  await E(`${M}.fit(false)`);
  await sleep(200);
  await idle();
  const pressed = await pressAndRebuild(withLink);
  h.check(
    'a release right after new data, before the next drawing, opens the note pressed, not a list of it twice',
    pressed.built === 1 && pressed.drawn === 0 && pressed.pending && pressed.selected === withLink && pressed.listed === 0,
    JSON.stringify(pressed),
  );
  await E(`${M}.fit(false)`);
  await sleep(200);
  await idle();
  const gone = await pressAndRebuild(other, other);
  h.check(
    'a press on a note that is gone at the release chooses nothing: the open note stays',
    gone.built === 1 && gone.selected === withLink && gone.listed === 0 && gone.hash.includes(withLink) && !gone.hash.includes(other),
    JSON.stringify(gone),
  );
}

// the pairs are kept by an author's place in the stored list: a list saved before (here fourteen invented names) gives
// the sixth a pink star and the ninth an hourglass, and every other place keeps the pair it had
async function rememberedAuthors(ctx) {
  const { h, E, open, idle } = ctx;
  const AUTHORS = 'agent-monitor.v3.memory.authors';
  const keptAuthors = await E(`localStorage.getItem('${AUTHORS}')`);
  const placeNames = Array.from({ length: 14 }, (_, i) => 'Place ' + (i + 1));
  await E(`localStorage.setItem('${AUTHORS}', ${JSON.stringify(JSON.stringify(placeNames))})`);
  await open();
  await idle();
  const PLUS_D =
    'M-0.42,-1.25L0.42,-1.25L0.42,-0.42L1.25,-0.42L1.25,0.42L0.42,0.42L0.42,1.25L-0.42,1.25L-0.42,0.42L-1.25,0.42L-1.25,-0.42L-0.42,-0.42Z';
  const stored = await E(
    `import('/v3/memory/common.js').then((c) => ({ all: ${JSON.stringify(placeNames)}.map((o) => { const s = c.authorStyle(o); return [s.shape.name, s.tone, s.shape.d]; }), shapes: c.AUTHOR_SHAPES.map((s) => s.name) }))`,
  );
  const kept = [
    ['circle', 'accent', 'M-1,0a1,1 0 1,0 2,0a1,1 0 1,0 -2,0Z'],
    ['diamond', 'warn', 'M0,-1.3L1.3,0L0,1.3L-1.3,0Z'],
    ['triangle', 'violet', 'M0,-1.3L1.15,0.82L-1.15,0.82Z'],
    ['square', 'ok', 'M-0.919,-0.919L0.919,-0.919L0.919,0.919L-0.919,0.919Z'],
    ['pentagon', 'text-2', 'M0,-1.35L1.1,-0.35L1.1,0.9L-1.1,0.9L-1.1,-0.35Z'],
    null,
    ['down-triangle', 'bad', 'M0,1.3L-1.15,-0.82L1.15,-0.82Z'],
    ['plus', 'muted', PLUS_D],
  ];
  h.check(
    'places 1 to 5, 7 and 8 keep their shape and colour',
    kept.every((k, i) => !k || k.join() === stored.all[i].join()),
    JSON.stringify(stored.all.slice(0, 8).map((s) => s.slice(0, 2))),
  );
  const rest9 = stored.all.slice(8).map((s) => s[0] + ' ' + s[1]);
  h.check(
    'a remembered sixth author has a pink star and the ninth an hourglass; the places after them keep their colour; no rectangle is left',
    stored.all[5].slice(0, 2).join(' ') === 'star pink' &&
      rest9.join() === 'hourglass accent,cross warn,circle violet,diamond ok,triangle text-2,square cyan' &&
      stored.shapes.length === 10 &&
      new Set(stored.shapes).size === 10 &&
      !stored.shapes.includes('rectangle'),
    JSON.stringify([stored.all[5].slice(0, 2), rest9, stored.shapes]),
  );
  Object.assign(ctx, { AUTHORS, keptAuthors, placeNames });
}

// the pink: seen on the map's ground, and apart from the red, violet and amber of others, also with weak red or green sight
async function theSixthAuthorsPink(ctx) {
  const { h, E } = ctx;
  const pink = await E(`(async () => { const probe = document.createElement('span'); document.querySelector('.mem-c3').append(probe);
    const rgb = (t) => { probe.style.color = 'var(--v3-' + t + ', transparent)'; return getComputedStyle(probe).color.match(/[0-9.]+/g).map(Number); };
    const lin = (c) => c.slice(0, 3).map((v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
    const lum = (t) => { const [r, g, b] = lin(rgb(t)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
    const sight = [[[1, 0, 0], [0, 1, 0], [0, 0, 1]], [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]], [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.01182, 0.04294, 0.968881]]];
    const lab = (t, m) => { const c = lin(rgb(t)), [r, g, b] = m.map((row) => Math.min(1, Math.max(0, row[0] * c[0] + row[1] * c[1] + row[2] * c[2])));   // OKLab
      const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b), q = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b), s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
      return [0.2104542553 * l + 0.793617785 * q - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * q + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * q - 0.808675766 * s]; };
    const apart = Math.min(...['bad', 'violet', 'warn'].flatMap((t) => sight.map((m) => 100 * Math.hypot(...lab('pink', m).map((v, i) => v - lab(t, m)[i])))));
    const out = { rgb: rgb('pink'), contrast: (Math.max(lum('pink'), lum('canvas')) + 0.05) / (Math.min(lum('pink'), lum('canvas')) + 0.05), apart };
    probe.remove(); return out; })()`);
  h.check(
    'the pink has 3:1 or more against the ground of the map and stands apart from red, violet and amber, also colour-blind',
    pink.rgb[3] !== 0 && pink.contrast >= 3 && pink.apart >= 10,
    JSON.stringify(pink),
  );
  // the mark of the filters, table and reader wears it too, filled and in outline
  const chips =
    await E(`(async () => { const c = await import('/v3/memory/common.js'), host = document.querySelector('.mem'), probe = document.createElement('span'); host.append(probe);
    probe.style.color = 'var(--v3-pink)'; const want = getComputedStyle(probe).color; probe.remove();
    return [false, true].map((hollow) => { const m = c.authorMark('Place 6', 12, hollow); host.append(m); const got = getComputedStyle(m)[hollow ? 'stroke' : 'fill']; m.remove(); return got === want ? 'pink' : got; }); })()`);
  h.check(
    'the sixth author is pink in the filters, table and reader, filled and in outline',
    chips.join() === 'pink,pink',
    JSON.stringify(chips),
  );
}

async function theNewShapesOnTheMap(ctx) {
  const { h, E, M, idle, KINDS, ROWS, placeNames } = ctx;
  // one note for each of the ten places, each alone in its cell: the pixel and the pointer follow the new shapes
  await E(
    `(async () => { const g = await (await fetch('/api/v3/memory/graph')).json(); const base = g.nodes[0]; ${M}.setData(${JSON.stringify(placeNames.slice(0, 10))}.map((owner, i) => ({ ...base, id: 'invented-place-' + (i + 1), title: owner, owner, kind: ${JSON.stringify(KINDS)}[i % 5], confidence: ${JSON.stringify(ROWS)}[i < 5 ? 0 : 1], status: 'active', namespace: 'topics/places', date: new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10) })), []); ${M}.fit(false); })()`,
  );
  await sleep(300);
  await idle();
  const at = await E(`(() => { const r = document.querySelector('.mem-c3-canvas').getBoundingClientRect(); return [r.left, r.top]; })()`);
  const over = async (x, y) => {
    await h.move(at[0] + x - 1, at[1] + y - 1, 1);
    await h.move(at[0] + x, at[1] + y, 1);
    await sleep(60);
    return E(`${M}.probe().hover`);
  };
  const places = (await E(`${M}.marks()`)).filter((m) => ['Place 6', 'Place 9'].includes(m.owner)),
    off = [];
  for (const m of places) {
    for (const [u, v] of m.outline)
      if ((await over(m.x + u * 0.85 * m.r, m.y + v * 0.85 * m.r)) !== m.id) off.push([m.shape, 'corner', u, v]);
    // far enough beside the waist of the hourglass, and between two arms of the star, there is no mark (the pointer
    // reaches a few pixels past an outline)
    const [u, v] = m.shape === 'star' ? [Math.cos(-0.3 * Math.PI) * 1.75, Math.sin(-0.3 * Math.PI) * 1.75] : [1.6, 0];
    if ((await over(m.x + u * m.r, m.y + v * m.r)) === m.id) off.push([m.shape, 'beside']);
  }
  await h.move(at[0] + 2, at[1] + 2, 1);
  await sleep(100);
  await idle();
  // (a mark a little way back lets a few hundredths of what is behind it through)
  const inked =
    await E(`(() => { const c = document.querySelector('.mem-c3-canvas'), k = c.width / c.getBoundingClientRect().width, g = c.getContext('2d'), probe = document.createElement('span'); document.querySelector('.mem-c3').append(probe);
    const out = ${M}.marks().filter((m) => m.owner === 'Place 6').map((m) => { probe.style.color = 'var(--v3-' + m.tone + ')'; return [[...g.getImageData(Math.round(m.x * k), Math.round(m.y * k), 1, 1).data].slice(0, 3), getComputedStyle(probe).color.match(/[0-9.]+/g).slice(0, 3).map(Number)]; }); probe.remove(); return out; })()`);
  h.check(
    'the map draws the sixth author in pink and the pointer follows the star and the hourglass',
    places
      .map((m) => m.shape)
      .sort()
      .join() === 'hourglass,star' &&
      off.length === 0 &&
      inked.length === 1 &&
      inked[0][0].every((v, i) => Math.abs(v - inked[0][1][i]) <= 12),
    JSON.stringify([places.map((m) => m.shape), off, inked]),
  );
}

async function noForeignRequest(ctx) {
  const { h, E, requests, srv, AUTHORS, keptAuthors } = ctx;
  await E(
    keptAuthors == null ? `localStorage.removeItem('${AUTHORS}')` : `localStorage.setItem('${AUTHORS}', ${JSON.stringify(keptAuthors)})`,
  );
  h.check('no console error, exception or CSP violation on the page', h.problems.length === 0, JSON.stringify(h.problems.slice(0, 3)));
  h.check(
    'no request went to any host but the app',
    requests.every((u) => u.startsWith(srv.base) || u.startsWith('data:') || u.startsWith('blob:')),
  );
}

Harness.main(async (h) => {
  const ctx = { h };
  await openTheStudioMap(ctx);
  await oneMarkPerNote(ctx);
  await theAxisNames(ctx);
  await theRowsHaveRoom(ctx);
  await throughManyDrags(ctx);
  await theWholeMapAtTheStart(ctx);
  await noNameOverAnother(ctx);
  await theReachOfEachShape(ctx);
  theRoomOfEachCell(ctx);
  await theDemoCells(ctx);
  await whereEachNoteStands(ctx);
  await oneShapeForEachAuthor(ctx);
  await readTheMarksPixels(ctx);
  await eachMarkAsDrawn(ctx);
  await thePointerTakesTheShape(ctx);
  await theHeightIsTheDay(ctx);
  await resizesInOneRebuild(ctx);
  await crowdsOfInventedNotes(ctx);
  await farMoreNotesThanACellHolds(ctx);
  await aRealLikeSet(ctx);
  await whereTwoMarksCross(ctx);
  await afterADrag(ctx);
  await afterFitAndReveal(ctx);
  await aResizeAfterADrag(ctx);
  theFullCellHelpers(ctx);
  theSeenPartHelpers(ctx);
  await theFullestCellAtEverySize(ctx);
  await aNumberBoxUnderThePointer(ctx);
  await aBoxOfOneAuthor(ctx);
  await aMarkSaidOnce(ctx);
  await walkingWithTheKeyboard(ctx);
  await theNarrowMap(ctx);
  await axisNamesOutsideTheFloor(ctx);
  await atRestInTheMiddleOfItsRoom(ctx);
  await theSelectionHelpers(ctx);
  await theLinkedNotes(ctx);
  await theDimmedMarks(ctx);
  await theRingAndItsLinks(ctx);
  await anotherMarkAndEscape(ctx);
  await aReleaseToldLate(ctx);
  await newDataUnderAPress(ctx);
  await rememberedAuthors(ctx);
  await theSixthAuthorsPink(ctx);
  await theNewShapesOnTheMap(ctx);
  await noForeignRequest(ctx);
});
