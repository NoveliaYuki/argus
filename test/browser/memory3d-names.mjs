#!/usr/bin/env node
// The names of the two axes on the floor of the Memory map and the dates of its floors, on the program's INVENTED demo
// notes: each name stands beside the end of its own row or column, each date beside the corner of its own floor that is
// furthest left as seen, from every turn and tilt, at the fitted size and zoomed, at three window sizes.
//
//   node test/browser/memory3d-names.mjs [--out DIR] [--chrome PATH] [--theme light] [--only WIDTH] [--panels open]
//
// The dates of the demo notes and the page's clock stand on one fixed day (lib/fixed-day.mjs): a reading is the same
// on every day.
//
// It turns the map by 5 degrees at seven tilts and six zooms and reads every name: all are there whose row ends in
// the map, none lies on another name, a date or a button, each is nearest to the end of its own row, from the lowest tilt
// too, and close to the edge of the floor. Farther out than the fit there are fewer, still each at its own row, from under the floor too
// some on each side. At rest none is half faded: it comes to that by itself, frame by frame. Then it turns the
// map a degree at a time: no name moves on without its row, none comes and goes, for however many degrees.
// Two rests are allowed: the moment a side of the floor hands its names to the other one, and an edge that runs into
// the depth while the floor is seen as a line. Views where the floor is smaller than its names (far out, and from the
// lowest tilt) are counted apart. The worst of every number is printed.
//
// The dates change their corner while a turn hands the floors' left side from one to the next: there they fade out and
// in, and the newest is away for AWAY_MOST degrees at the most. At rest they stand at one corner there too, and stay at
// it until another is clearly further out. Not closer than the fit (there it is memory3d-near.mjs that judges it), the
// newest date is always there while its outermost corner is in the map, else it stands over the box at another that is,
// but for BARE_SHARE of the views; the others are there but for
// AWAY_SHARE of them, and every date is at the outermost corner of its own floor, level with it and nearer to it than
// to another's. No date is cut away in one step, none goes and comes back, and none ever lies on a name or a button,
// nor on a line of the box but in two cases that are not judged: a date whose corner is out of the map, or leaves it no
// room there, is kept in at the border, over the box; and from under the floor a wider floor may reach over the newest
// date, which is never left out.

import { checkFixedDay, onFixedDay } from './lib/fixed-day.mjs';
import { Harness, sleep } from './lib/harness.mjs';

const SIZES = [
  [1440, 900],
  [2560, 1440],
  [412, 915],
];
const TILTS = [-90, 10, 20, 28, 35, 60, 90]; // degrees; the map stops at its own lowest and highest
const LOW = [-10, -7, -5, -2, 1, 5]; // the tilts between, at which the floor comes to be seen as a line
const ZOOMS = [1, 1.6, 3.3, 0.5],
  FAR = [0.7, 0.5, 0.35]; // out to where the map stops
// the windows and tilts (degrees) at which no name lies on a mark
const MARK_SIZES = [
    [1100, 720],
    [1440, 900],
    [1728, 1117],
  ],
  MARK_TILTS = [-90, 0, 8, 14, 20, 28, 35, 46, 57, 66, 75, 90],
  UNDER_MARKS = 0.005; // of the names, from under the floor: a way out that the map's border stops
const EDGE_MOST = 40; // px from the floor's edge to a name
const LEVEL_MOST = 12; // px from the line of its row, as seen, to the middle of a name beside a side of the floor
// px a name may move in a degree beyond what the end of its row moves, how many names may go and come back while their
// side stays named (two in all the turns of a desk, where the floor's edge is so crowded that the name would stand
// nearer to another row; four on a phone, where the names round the corner take the room), and the share of the names
// that may be missing, also where the floor is smaller than its names. At rest a name that a moving map shows faint is
// away, so it counts as missing; on a phone from its lowest tilt so is each that would stand nearer to another row.
// `astray` is how many of all the names far out may stand a few px nearer to another row, `spread` the share of them
// that stand too close together, or at the map's border, to be judged by more than their order: 6.44 per cent at most
// at 1100, 1440, 1920 and 2560 px, panels open and closed (one a moving map shows faint counts too: at rest it is
// whole), and `alone` how many sides may show one name where two have room. A phone's floor is narrower than its names
// from nearly everywhere; from its farthest it is narrower than one, and the names of both sides meet at the corner.
const DESK = {
    edge: EDGE_MOST,
    level: LEVEL_MOST,
    step: 9,
    gone: 2,
    missing: 0.0003,
    small: 0.01,
    spread: 0.07,
    astray: 0,
    alone: 0,
  },
  PHONE = {
    edge: EDGE_MOST,
    level: LEVEL_MOST,
    step: 15,
    gone: 4,
    missing: 0.006,
    small: 0.19,
    spread: 0.05,
    astray: 12,
    alone: 2,
  };

// The names that may be missing seen from under where that is more than the share above, by window and panels: from the
// lowest tilt the floor is edge-on there, and the names of its rows come on one another at the corner.
const UNDER_LEAST = { '1440 open': 8 };

const REST_ZOOMS = [1.6, 1, 0.9, 0.8, 0.7, 0.6, 0.5, 0.4, 0.35],
  FADE_MOST = 0.2; // how much more or less of a name may be seen from one frame to the next, also where a frame is late
// By the window's width and panels, the most px a date may move on the screen in a degree of turn, over all turns: its
// own step past the box, and with it the way of the whole map to its middle, 4 to 8 px at the most.
// The phone's window is parked: a date moves 7.5 px there.
const DATE_STEP = { '1440 open': 9.5, '1440 closed': 18, '2560 open': 26, '2560 closed': 28, '412 none': 8 };
// Known limits, each in its one window: one more is a fault. At 2560 with the panels closed, within 2/3 of a degree at
// tilt 60 the dates come to stand every third week, and three go in one step: to fade them the new ones would have to be
// held back in every window. At 1100 with the panels open, in five views at most (one on the fixed day), a name could
// leave a mark only for a place beside another row, or out of the rows' order: it stays at its own, on its plate. At
// 1440, and at 1728 with the panels open, one view each has a name on a mark too, at its own row and on its plate, at
// tilt 8, turned by 345 degrees: read on the fixed day, a Monday; on the Tuesday after it there is none at 1728.
const CUTS_KNOWN = { '2560 closed': 3 },
  STAYS_KNOWN = { '1100 open': 5, '1440 open': 1, '1440 closed': 1, '1728 open': 1 };
const AWAY_SHARE = 0.02, // of the dates that have room, the share that may be away or faint: the floors are just far enough apart
  BARE_SHARE = 0.015, // of the views, those where another date or a button has the place at that corner
  REST_SHARE = 0.15, // of the views, those in which a corner is about to change
  AWAY_MOST = 4, // degrees of a turn the newest date may be away for while it changes its corner
  HALF_LINE = 7; // px: half the height of a date

// Runs in the page: turns the map and reads its names and the ends of its rows and columns, in map pixels.
function reader(m) {
  const canvas = /** @type {Element} */ (document.querySelector('.mem-c3-canvas')),
    b = canvas.getBoundingClientRect();
  const buttons = [...document.querySelectorAll('.mem-c3 .mem-ctl')].map((e) => {
    const r = e.getBoundingClientRect();
    return { x: r.left - b.left, y: r.top - b.top, w: r.width, h: r.height };
  });
  // The sides change LEAD past a side-on look; this and the limits of `rest` are written here again on purpose: a map that
  // changes them fails, instead of telling the check itself where its names may be away.
  const LEAD = 0.36;
  const see = (x, z) => {
    const p = m.screenOf(x, m.floor().y, z);
    return p && [p.x - b.left, p.y - b.top];
  };
  // The view as it rests there or, with STEP, as the map moves through it.
  const look = (yaw, tilt, zoom, ms) => {
    m.fit(false);
    const v = m.view;
    m.orbit((yaw * Math.PI) / 180 - v.yaw, (tilt * Math.PI) / 180 - v.pitch);
    if (zoom !== 1) m.zoomBy(zoom);
    m.redraw(ms);
  };
  // the two named sides: the end of every row or column, one point further in on it, and whether its names may rest
  const sides = () => {
    const f = m.floor(),
      s = m.strips(),
      { cam } = m.probe(),
      sx = Math.sin(cam.yaw + LEAD),
      cz = Math.cos(cam.yaw + LEAD),
      low = Math.abs(cam.dist * Math.sin(cam.pitch) - f.y) / cam.dist, // how high over the floor, or under it, the eye is
      line = low < 0.171,
      x = sx < 0 ? f.x0 : f.x1,
      z = cz > 0 ? f.zF : f.zB;
    const rest = (turn, deep) => Math.abs(turn) < 0.045 || (line && Math.abs(deep) > 0.73),
      row = ({ text, world: w }) => ({ text, p: see(x, (w.z0 + w.z1) / 2), q: see(x * 0.9, (w.z0 + w.z1) / 2) }),
      column = ({ text, world: w }) => ({ text, p: see((w.x0 + w.x1) / 2, z), q: see((w.x0 + w.x1) / 2, z * 0.9) });
    return [
      { role: 'row', rest: rest(sx, Math.cos(cam.yaw)), line: low < 0.165, ends: s.rows.map(row) },
      { role: 'column', rest: rest(cz, Math.sin(cam.yaw)), line: low < 0.165, ends: s.cols.map(column) },
    ];
  };
  const names = () => m.labels().filter((l) => l.role !== 'title');
  // how many there are, some of them, and how many at each tilt
  const some = (list, tiltOf) => {
    const tilts = {};
    for (const q of list) tilts[tiltOf(q)] = (tilts[tiltOf(q)] || 0) + 1;
    return [list.length, list.slice(0, 5), tilts];
  };
  const STEP = 16; // ms: a frame
  return { b, buttons, look, sides, names, some, STEP };
}

// Runs in the page: at every turn, tilt and zoom, which names are missing, cut or on something else.
function sweep(m, tilts, zooms) {
  const { b, buttons, look, sides, names, some } = reader(m),
    list = () => /** @type {any[][]} */ ([]);
  const res = { wanted: 0, wantedSmall: 0, missing: list(), small: list(), over: list(), cut: list() };
  const hit = (p, q) => p.x < q.x + q.w && q.x < p.x + p.w && p.y < q.y + q.h && q.y < p.y + p.h,
    inMap = (p) => p && p[0] >= 0 && p[1] >= 0 && p[0] <= b.width && p[1] <= b.height,
    whole = (q) => inMap([q.x, q.y]) && inMap([q.x + q.w, q.y + q.h]);
  const there = (labels, { role, rest, ends }, at) => {
    if (rest || at[0] < 1) return; // fewer names there: farOut
    const small = at[1] < 0;
    for (const e of ends.filter(({ p }) => inMap(p))) {
      res[small ? 'wantedSmall' : 'wanted']++;
      const l = labels.find((o) => o.role === role && o.text === e.text);
      if (!l) res[small ? 'small' : 'missing'].push([...at, e.text]);
    }
  };
  const alone = (labels, at) => {
    for (const l of labels) {
      const q = l.box;
      if (l.role === 'date') continue;
      for (const o of labels) if (o !== l && hit(q, o.box)) res.over.push([...at, l.text, o.text]);
      if (buttons.some((u) => hit(q, u))) res.over.push([...at, l.text, 'button']);
      if (!whole(q)) res.cut.push([...at, l.text]);
    }
  };
  for (const zoom of zooms)
    for (const tilt of tilts)
      for (let turn = 0; turn < 360; turn += 5) {
        look(turn, tilt, zoom);
        const labels = names();
        for (const side of sides()) there(labels, side, [zoom, tilt, turn]);
        alone(labels, [zoom, tilt, turn]);
      }
  m.fit(false);
  const of = (q) => 'zoom ' + q[0] + ' tilt ' + q[1];
  return {
    wanted: res.wanted,
    wantedSmall: res.wantedSmall,
    fitDist: Math.round(m.probe().fitDist),
    ...Object.fromEntries(['missing', 'small', 'over', 'cut'].map((k) => [k, some(res[k], of)])),
  };
}

// Runs in the page: the names and dates that stand half faded while the map rests, at every turn, tilt and zoom.
function halfFaded(m, tilts, zooms) {
  const { look, names, some } = reader(m),
    half = /** @type {any[][]} */ ([]),
    seen = { views: 0, names: 0 };
  for (const zoom of zooms)
    for (const tilt of tilts)
      for (let turn = 0; turn < 360; turn += 5) {
        look(turn, tilt, zoom);
        seen.views++;
        for (const l of names()) {
          seen.names++;
          if (l.alpha < 1) half.push([zoom, tilt, turn, l.role, l.text, +l.alpha.toFixed(2)]);
        }
      }
  m.fit(false);
  return { ...seen, half: some(half, (q) => 'zoom ' + q[0]) };
}

// Runs in the page: a turn in thirds of a degree, and every name that is seen in two steps running, those gone out past
// marks too. One jumps that moves more than 4 px, and more than 2 px further than the end of its row does: at the widest
// window the turn itself moves a name further than 4.
function inThirds(m, tilts) {
  const { look, sides, names, some, STEP } = reader(m),
    jumps = /** @type {any[][]} */ ([]);
  let steps = 0,
    past = 0;
  const read = (labels, role, { text, p }) => {
    const l = labels.find((o) => o.role === role && o.text === text);
    return l && p && l.alpha >= 0.3 ? { x: l.box.x, y: l.box.y, p, past: l.past, side: l.anchor[role === 'row' ? 0 : 2] } : null;
  };
  const step = (was, now, at) => {
    if (!was || !now || was.side !== now.side) return;
    steps++;
    if (was.past || now.past) past++;
    const moved = Math.hypot(now.x - was.x, now.y - was.y),
      row = Math.hypot(now.p[0] - was.p[0], now.p[1] - was.p[1]);
    if (moved > Math.max(4, row + 2)) jumps.push([+moved.toFixed(1), ...at]);
  };
  for (const tilt of tilts) {
    const last = new Map();
    for (let i = 0; i <= 1080; i++) {
      look(i / 3, tilt, 1, STEP);
      const labels = names();
      for (const { role, ends } of sides())
        for (const end of ends) {
          const key = role + ' ' + end.text,
            now = read(labels, role, end);
          step(last.get(key), now, [tilt, i / 3, key]);
          last.set(key, now);
        }
    }
  }
  m.fit(false);
  jumps.sort((p, q) => q[0] - p[0]);
  return { steps, past, jumps: some(jumps, (q) => 'tilt ' + q[1]) };
}

// Runs in the page: the map comes to rest by itself where names are half faded, and moves again. Reads every frame; `jump`
// is the most that one name changes in a frame while the map stands still or hardly moves, so not by the view.
async function comesToRest(m) {
  const { names } = reader(m),
    DRAWN_MOST = 200, // far more than a fade takes
    frame = () => new Promise((r) => requestAnimationFrame(r)),
    read = () => new Map(names().map((l) => [l.role + ' ' + l.text, l.alpha])),
    res = { stops: 0, half: 0, faded: 0, again: 0, jump: 0, frames: 0, after: 0 };
  let last = new Map();
  const step = () => {
    const now = read();
    for (const k of new Set([...last.keys(), ...now.keys()]))
      res.jump = Math.max(res.jump, Math.abs((now.get(k) || 0) - (last.get(k) || 0)));
    last = now;
    return [...now.values()].some((a) => a > 0 && a < 1);
  };
  // a turn and a zoom by a hand, a frame at a time
  const move = async (closer) => {
    for (let i = 0; i < 25; i++) {
      m.orbit(0.004, i % 2 ? 0.001 : 0);
      m.zoomBy(closer ? 1.002 : 1 / 1.002);
      await frame();
    }
    last = read();
    if (step()) res.faded++;
  };
  // so little that the view tells the same: only what the names do as the map starts to move is read
  const nudge = async () => {
    for (let i = 0; i < 15; i++) {
      m.orbit(1e-5, 0);
      await frame();
      step();
    }
    if (step()) res.again++;
  };
  const rest = async () => {
    // the map says itself when it is done; one that goes on drawing never does
    const from = m.probe().frames;
    while (!m.probe().idle && m.probe().frames - from < DRAWN_MOST) {
      await frame();
      res.frames++;
      step();
    }
    res.stops++;
    if (step() || !m.probe().idle) res.half++;
    const { frames, rafCalls } = m.probe();
    for (let i = 0; i < 20; i++) await frame();
    res.after += m.probe().frames - frames + m.probe().rafCalls - rafCalls;
  };
  for (const zoom of [1, 0.75, 0.6, 0.45]) {
    m.fit(false);
    if (zoom !== 1) m.zoomBy(zoom);
    for (let stop = 0; stop < 6; stop++) {
      await move(stop % 2 === 1);
      await rest();
      await nudge();
    }
  }
  m.fit(false);
  return { ...res, jump: +res.jump.toFixed(2) };
}

// Runs in the page: how a name of a kind or a shelf stands to the ends of the rows or columns on its side of the floor:
// `nearer` how many px nearer to another's end than to its own, `row` which of them it names and `along` how far along
// that side its middle stands. `out` is whether its own ends out of the map, `apart` whether they are as far apart as
// the names need.
function byItsRow(m, l) {
  const { b } = reader(m),
    { nearerTo } = measures(),
    i = l.role === 'row' ? 2 : 0;
  const ends = m.strips()[l.role === 'row' ? 'rows' : 'cols'].map(({ text, world: w }) => {
    const a = l.anchor.slice();
    a[i] = i ? (w.z0 + w.z1) / 2 : (w.x0 + w.x1) / 2;
    const q = m.screenOf(...a);
    return { text, p: [q.x - b.left, q.y - b.top] };
  });
  const row = ends.findIndex((o) => o.text === l.text),
    { p } = ends[row],
    [first, last] = [ends[0].p, ends[ends.length - 1].p],
    c = [l.box.x + l.box.w / 2, l.box.y + l.box.h / 2];
  return {
    l,
    row,
    side: l.role + Math.sign(l.anchor[2 - i]),
    nearer: nearerTo(ends, ends[row], l.box, c),
    along: (c[0] * (last[0] - first[0]) + c[1] * (last[1] - first[1])) / (Math.hypot(last[0] - first[0], last[1] - first[1]) || 1),
    out: p[0] < 0 || p[1] < 0 || p[0] > b.width || p[1] > b.height,
    apart: ends.every((o, k) => !k || Math.abs(o.p[0] - ends[k - 1].p[0]) > 72 || Math.abs(o.p[1] - ends[k - 1].p[1]) > 15),
  };
}

// Runs in the page: does the name `of` stand out of its rows' order with the one before or after it among `all`?
function outOfOrder(all, of) {
  const beside = all.filter((o) => o.side === of.side && !o.out).sort((p, q) => p.row - q.row),
    before = beside.findLast((o) => o.row < of.row),
    after = beside.find((o) => o.row > of.row);
  return (!!before && of.along <= before.along) || (!!after && of.along >= after.along);
}

// Runs in the page: the names of the two axes at every turn and tilt. Those that lie on a mark of a note, `loose` the
// ones among them that are not at their own row on a plate; of those gone out past marks, `astray` stand nearer to
// another row and `disorder` out of the rows' order.
function onMarks(m, tilts) {
  const { look, names, some } = reader(m),
    NEAR = 2, // px: a name this close to a draw is at both rows
    list = () => /** @type {any[][]} */ ([]),
    res = { on: list(), loose: list(), astray: list(), disorder: list() };
  let seen = 0,
    past = 0,
    judged = 0; // of those gone out, the ones whose rows are far enough apart to tell whose they are
  const judge = (all, q, at, marks) => {
    const { l } = q,
      box = l.box,
      found = [...at, l.text, Math.round(q.nearer)];
    // the room about a mark is the one the map keeps its names off, told by the map
    if (marks.some(({ x, y, half: [w, h] }) => box.x < x + w && box.x + box.w > x - w && box.y < y + h && box.y + box.h > y - h)) {
      res.on.push(found);
      if (q.nearer > NEAR || !l.plate) res.loose.push([...found, l.plate]);
    }
    if (!l.past) return;
    past++;
    judged += q.apart ? 1 : 0;
    if (q.apart && q.nearer > NEAR) res.astray.push(found);
    if (outOfOrder(all, q)) res.disorder.push(found);
  };
  for (const tilt of tilts)
    for (let turn = 0; turn < 360; turn += 5) {
      look(turn, tilt, 1);
      const marks = m.marks(),
        all = names()
          .filter((l) => l.role !== 'date' && l.alpha)
          .map((l) => byItsRow(m, l));
      seen += all.length;
      for (const q of all) judge(all, q, [tilt < 0 ? 'under' : 'over', tilt, turn], marks);
    }
  m.fit(false);
  const of = (q) => 'tilt ' + q[1],
    on = (from) =>
      some(
        res.on.filter((q) => q[0] === from),
        of,
      );
  return {
    seen,
    past,
    judged,
    over: on('over'),
    under: on('under'),
    ...Object.fromEntries(['loose', 'astray', 'disorder'].map((k) => [k, some(res[k], of)])),
  };
}

// Runs in the page: how points, the boxes of names and the lines of rows lie to each other.
function measures() {
  const toBox = (q, p) => Math.hypot(Math.max(q.x - p[0], 0, p[0] - q.x - q.w), Math.max(q.y - p[1], 0, p[1] - q.y - q.h)),
    apart = (p, q) => Math.hypot(q[0] - p[0], q[1] - p[1]),
    offLine = (c, p, q) => Math.abs((q[0] - p[0]) * (c[1] - p[1]) - (q[1] - p[1]) * (c[0] - p[0])) / (apart(p, q) || 1);
  // does a name stand behind the one before it on their side
  const behind = (c, before, e) => before && (c[0] - before.c[0]) * e[0] + (c[1] - before.c[1]) * e[1] <= 0;
  // how much nearer a name is to another row's end than to its own, by its middle or by its nearest side: a long name level
  // with its row has its middle further out
  const nearerTo = (ends, own, q, c) => {
    const far = (of) => of(own.p) - Math.min(...ends.filter((o) => o !== own).map((o) => of(o.p)));
    return Math.min(
      far((p) => toBox(q, p)),
      far((p) => apart(c, p)),
    );
  };
  return { apart, offLine, behind, nearerTo };
}

// Runs in the page: how each name lies to the edge of the floor, to its own row and to the others. Farther out than the
// fit a side has fewer names: `few` lists the sides that show less than two, or none where there is room for one only.
// `pushed` are those judged by their order only that yet stand nearer to another row: on a phone, whose rows are closer
// than their names, only those where the floor is seen as a line.
function beside(m, tilts, zoom, wide) {
  const { b, look, sides, names } = reader(m),
    { apart, offLine, behind, nearerTo } = measures(),
    NEAR = 2, // px: a name this close to a draw is at both
    res = { sides: 0, names: 0, spread: 0 },
    few = /** @type {any[][]} */ ([]),
    stray = /** @type {any[][]} */ ([]),
    order = /** @type {any[][]} */ ([]),
    edge = /** @type {any[][]} */ ([]),
    level = /** @type {any[][]} */ ([]),
    pushed = /** @type {any[][]} */ ([]);
  const inMap = (p) => p[0] >= 0 && p[1] >= 0 && p[0] <= b.width && p[1] <= b.height;
  const judged = (line, p) => (wide || line) && inMap(p);
  const side = ({ role, rest, line, ends }, at) => {
    if (zoom < 1 && rest) return;
    const A = ends[0].p,
      B = ends[ends.length - 1].p,
      e = [(B[0] - A[0]) / (apart(A, B) || 1), (B[1] - A[1]) / (apart(A, B) || 1)];
    const seen = ends.flatMap((own, i) => {
      const l = names().find((o) => o.role === role && o.text === own.text);
      // one that went out past marks is judged by onMarks()
      return l && !l.past && (zoom === 1 || l.alpha >= 0.5)
        ? [{ own, i, q: l.box, c: [l.box.x + l.box.w / 2, l.box.y + l.box.h / 2] }]
        : [];
    });
    // rows closer together than their names, or names brought in from the map's border, are judged by their order only
    const need = (q) => Math.min(q.w / (Math.abs(e[0]) || 1e-9), q.h / (Math.abs(e[1]) || 1e-9)) + 1,
      tight = seen.some(({ own, q }, k) => k && apart(own.p, seen[k - 1].own.p) < need(q)),
      border = seen.some(({ q }) => Math.min(q.x, q.y, b.width - q.x - q.w, b.height - q.y - q.h) < 2);
    res.sides++;
    // a side with room for two names, one at its first row and one at its fifth with half a name between them, shows two
    const room = apart(A, ends[4].p) > 1.5 * Math.max(...seen.map(({ q }) => need(q)));
    if (seen.length < (room ? 2 : 1)) few.push([...at, role, seen.length]);
    if (zoom < 1 && at[0] < 0) return; // from under the floor only whether they are there
    seen.forEach(({ own, q, c }, k) => {
      res.names++;
      if (behind(c, seen[k - 1], e)) order.push([...at, own.text]);
      edge.push([Math.round(offLine(c, A, B) - (Math.abs(e[1]) * q.w + Math.abs(e[0]) * q.h) / 2), ...at, own.text]);
      const nearer = nearerTo(ends, own, q, c);
      if (tight || border) {
        res.spread++;
        if (judged(line, own.p) && nearer > NEAR) pushed.push([...at, own.text, Math.round(nearer)]);
        return;
      }
      // where the floor is that small, also by the line of its row, on which the name stands
      const offRow = (o) => offLine(c, o.p, o.q),
        farther = zoom < 1 ? offRow(own) - Math.min(...ends.filter((o) => o !== own).map(offRow)) : Infinity;
      const more = Math.min(nearer, farther);
      if (more > NEAR) stray.push([...at, own.text, Math.round(more)]);
      if (Math.abs(e[1]) > 0.6) level.push([Math.round(offLine(c, own.p, own.q)), ...at, own.text]);
    });
  };
  for (const tilt of tilts)
    for (let turn = 0; turn < 360; turn += 5) {
      look(turn, tilt, zoom);
      for (const s of sides()) side(s, [tilt, turn]);
    }
  m.fit(false);
  const worst = (list) => list.sort((p, q) => q[0] - p[0]).slice(0, 3),
    some = (list) => [list.length, list.sort((p, q) => q[0] - p[0]).slice(0, 5)];
  return { ...res, few: some(few), stray: some(stray), pushed: some(pushed), order: some(order), edge: worst(edge), level: worst(level) };
}

// Runs in the page: a slow turn at each tilt, a degree at a time, and the step of every name against that of its row.
function slowTurn(m, tilts) {
  const { look, sides, names, some, STEP } = reader(m),
    FAINT = 0.3, // a name this faint is on its way out or in
    jumps = /** @type {any[][]} */ ([]),
    blinks = /** @type {any[][]} */ ([]);
  // what a name does in the step from `was` to `now`, each a name as read or undefined
  const step = (key, was, now, at) => {
    if (!was || !now || was.side !== now.side || Math.min(was.alpha, now.alpha) < FAINT) return;
    const more = Math.hypot(now.x - was.x, now.y - was.y) - Math.hypot(now.p[0] - was.p[0], now.p[1] - was.p[1]);
    // one gone out past marks is judged in thirds of a degree (inThirds)
    if (!(was.past || now.past)) jumps.push([+more.toFixed(1), ...at, key]);
  };
  const read = (l, p, role) =>
    l && p ? { x: l.box.x, y: l.box.y, p, alpha: l.alpha, past: l.past, side: l.anchor[role === 'row' ? 0 : 2] } : undefined;
  // The names of one side at one turn. `last` holds of every name what it was a degree before, and since which turn it
  // is away though its side did not change: one that is back then went and came, however long it was away.
  const walk = (last, labels, { role, rest, ends }, at) => {
    for (const { text, p } of ends) {
      const key = role + ' ' + text,
        { was, gone } = last.get(key) || {},
        now = read(
          labels.find((o) => o.role === role && o.text === text),
          p,
          role,
        );
      step(key, was, now, at);
      if (rest) last.delete(key);
      else if (now) {
        if (gone) blinks.push([at[1] - gone, ...at, key]);
        last.set(key, { was: now });
      } else if (was || gone) last.set(key, { gone: gone || at[1] });
    }
  };
  for (const tilt of tilts) {
    const last = new Map();
    for (let turn = 0; turn <= 360; turn++) {
      look(turn, tilt, 1, STEP);
      const labels = names();
      for (const side of sides()) walk(last, labels, side, [tilt, turn]);
    }
  }
  m.fit(false);
  jumps.sort((p, q) => q[0] - p[0]);
  return {
    steps: jumps.length,
    worst: Object.fromEntries(tilts.map((k) => ['tilt ' + k, jumps.find((j) => j[1] === k)])),
    blinks: some(blinks, (q) => 'tilt ' + q[1]),
    blinksFlat: blinks.filter((q) => q[1] < 0).length,
  };
}

// Runs in the page: the corner of a floor that is furthest left as seen, by the camera's own sums, and the dates.
function corners(m) {
  const { b } = reader(m),
    inMap = (p) => !!p && p[0] >= 0 && p[1] >= 0 && p[0] <= b.width && p[1] <= b.height,
    CHANGE = 6, // degrees
    START = 5.5, // degrees: this near to the start view, or to the one from behind it, all dates are held at one corner
    HELD = 10, // degrees: the furthest from being the outermost one that corner is there
    home = (m.fit(false), m.view),
    f = m.floor(),
    all = [f.x0, f.x1].flatMap((x) => [f.zB, f.zF].map((z) => /** @type {[number, number]} */ ([x, z])));
  // how far right the point is seen from a camera turned to `yaw`, on a scale of its own; not one behind it
  const across = ({ pitch, dist }, yaw, y, [x, z]) => {
    const near = x * Math.sin(yaw) + z * Math.cos(yaw);
    const deep = dist - near * Math.cos(pitch) - y * Math.sin(pitch);
    return deep < 4 ? Infinity : (x * Math.cos(yaw) - z * Math.sin(yaw)) / deep;
  };
  const left = (cam, y, turn = 0) => {
    const xs = all.map((c) => across(cam, cam.yaw + (turn * Math.PI) / 180, y, c));
    return xs.indexOf(Math.min(...xs));
  };
  const see = (y, [x, z]) => {
    const p = m.screenOf(x, y, z);
    return p && [p.x - b.left, p.y - b.top];
  };
  // the corners that are the furthest left one within so many degrees of a turn
  const nearly = (cam, y, turns) => {
    const ks = new Set();
    for (let turn = -turns; turn <= turns; turn++) ks.add(left(cam, y, turn));
    return ks;
  };
  // of every floor: its corner furthest left, where that is seen, the ones a date of it may stand at (`ks`: one, but
  // where another is about to be the furthest left) and where all four are seen
  const floors = () => {
    const { cam } = m.probe(),
      texts = m.floors();
    return m.levels().map((y, i) => {
      const k = left(cam, y),
        ks = nearly(cam, y, atStart() ? HELD : CHANGE);
      return { text: texts[i], y, k, ks, p: see(y, all[k]), ends: all.map((c) => see(y, c)), rest: ks.size > 1 };
    });
  };
  // which corner of its floor the map says a date stands at
  const cornerOf = ({ anchor }) => all.findIndex(([x, z]) => Math.hypot(x - anchor[0], z - anchor[2]) < 1);
  const atStart = () => {
    const { yaw, pitch } = m.view,
      turn = Math.asin(Math.sin(yaw - home.yaw));
    return Math.max(Math.abs(turn), Math.abs(pitch - home.pitch)) < (START * Math.PI) / 180;
  };
  return { floors, inMap, cornerOf, dates: () => m.labels().filter((l) => l.role === 'date') };
}

// Runs in the page: the lines of the box, whether one runs through the box `o`, and whether one comes out further to the
// left than a corner, at the height of its date, `half` of it each way.
function boxLines(m, half) {
  const NEAR = 8, // px
    OUT = 10; // px: a line this much further out than a corner takes the room of its date
  // does the line from p to q run through the box
  const through = (o, p, q) => {
    let from = 0,
      to = 1;
    for (const [a, v, lo, hi] of [
      [p[0], q[0] - p[0], o.x, o.x + o.w],
      [p[1], q[1] - p[1], o.y, o.y + o.h],
    ]) {
      if (!v && (a <= lo || a >= hi)) return false;
      if (!v) continue;
      from = Math.max(from, Math.min((lo - a) / v, (hi - a) / v));
      to = Math.min(to, Math.max((lo - a) / v, (hi - a) / v));
    }
    return from < to;
  };
  // the twelve edges of the box and the outlines of the strips before it
  const lines = () => {
    const c = m.frame().corners,
      edges = c.flatMap((_, i) => [1, 2, 4].filter((bit) => !(i & bit)).map((bit) => [c[i], c[i | bit]])),
      strips = m.strips().cols.flatMap(({ p }) => p.map((q, i) => [q, p[(i + 1) % 4]]));
    return [...edges, ...strips].filter(([p, q]) => p && q);
  };
  // does a line of the box come out further to the left than the corner p, at the height of its date or close to it
  const passed = (edges, [x, y]) => {
    const beside = { x: -1e4, y: y - half - NEAR, w: x - OUT + 1e4, h: 2 * (half + NEAR) };
    return edges.some(([a, b]) => through(beside, a, b));
  };
  return { through, lines, passed };
}

// Runs in the page: counts into `res` the views in which the newest date and the others are there or missing.
function datesThere(m, res, half) {
  const { inMap } = corners(m),
    { lines, passed } = boxLines(m, half),
    ROOM = 14.4; // px: dates closer than this do not all fit, or are about not to
  const newest = (fs, ds, at) => {
    const { text, p, ends, rest } = fs[fs.length - 1];
    if (rest) res.rest++;
    if (at[0] > 1) return;
    res.fitted++;
    if (!ds.some((l) => l.text === text) && ends.some(inMap)) res.bare.push(at);
    if (!inMap(p)) return;
    res.wanted++;
    if (!ds.some((l) => l.text === text && l.alpha >= 0.5)) res.missing.push([...at, Math.round(p[0]), Math.round(p[1])]);
  };
  // the other dates: at the fitted size every floor is named where the floors are a date apart, else every second one ...
  const others = (fs, ds, at) => {
    const top = fs.length - 1;
    if (at[0] !== 1 || at[1] < 0 || fs[top].rest) return;
    const ys = fs.map((o) => (inMap(o.p) ? o.p[1] : null)),
      named = (step) => ys.map((_, i) => i).filter((i) => (top - i) % step === 0 && ys[i] !== null),
      fit = (step) => named(step).every((i, j, l) => !j || Math.abs(ys[i] - ys[l[j - 1]]) >= ROOM);
    let step = 1;
    while (step < fs.length && !fit(step)) step++;
    const edges = lines();
    for (const i of named(step).filter((o) => o !== top && !passed(edges, fs[o].p))) {
      res.others++;
      if (!ds.some((l) => l.text === fs[i].text && l.alpha >= 0.5)) res.away.push([...at, fs[i].text]);
    }
  };
  return { newest, others };
}

// Runs in the page: where every date stands to the corner of its floor and what it lies on, put into `res` and `off`.
function datesStand(m, res, off, half) {
  const { buttons } = reader(m),
    { inMap, cornerOf } = corners(m),
    { through, lines } = boxLines(m, half),
    MARGIN = 4; // px
  const hit = (p, q) => p.x < q.x + q.w && q.x < p.x + p.w && p.y < q.y + q.h && q.y < p.y + p.h;
  // The newest date over the box, at another corner: only where the one furthest left is out of the map.
  const inner = (fs, l) => {
    const { text, k, p } = fs[fs.length - 1];
    return l.text === text && cornerOf(l) !== k && !inMap(p);
  };
  // Where a date stands to the corner of its floor it is said to stand at. Not one whose corner is out of the map or
  // leaves it no room there: that one stands at the border.
  const own = (fs, l, at) => {
    const k = cornerOf(l),
      floor = fs.find((o) => o.text === l.text),
      p = floor.ends[k],
      end = [l.box.x + l.box.w, l.box.y + l.box.h / 2];
    if (!p || p[0] < l.box.w + 12) return false;
    res.dates++;
    if (!floor.ks.has(k) && !inner(fs, l)) off.corner.push([...at, l.text]);
    const far = (q) => Math.hypot(end[0] - q[0], end[1] - q[1]),
      high = Math.abs(end[1] - p[1]),
      more = far(p) - Math.min(...fs.filter((o) => o !== floor && o.ends[k]).map((o) => far(o.ends[k])));
    if (high > half) off.level.push([...at, l.text, Math.round(high)]);
    if (more > half) off.stray.push([...at, l.text, Math.round(more)]);
    return true;
  };
  const newestOf = (all) => all.findLast((l) => l.role === 'date' && l.anchor[1] === Math.max(...m.levels()))?.text;
  // What a date lies on. `beside` is whether it has its place at its corner; the two cases left out are said at the top.
  const under = (all, l, at, beside, kept) => {
    // one kept at its corner while the next is a little further out touches that one's line with its margin
    const box = kept ? { ...l.box, w: l.box.w - MARGIN } : l.box;
    for (const o of all) if (o !== l && hit(l.box, o.box)) res.over.push([...at, l.text, o.text]);
    if (buttons.some((u) => hit(l.box, u))) res.over.push([...at, l.text, 'button']);
    if (beside && !(at[1] < 0 && l.text === newestOf(all)) && lines().some(([p, q]) => through(box, p, q))) res.lines.push([...at, l.text]);
  };
  return { inner, own, under };
}

// Runs in the page: at every turn, tilt and zoom, whether the newest date is there and where every date stands.
function datePlaces(m, tilts, zooms, half) {
  const { look, names, some } = reader(m),
    { floors } = corners(m),
    list = () => /** @type {any[][]} */ ([]),
    res = {
      views: 0,
      fitted: 0, // of them not closer than the fit
      wanted: 0,
      others: 0,
      dates: 0,
      rest: 0,
      inner: 0,
      bare: list(),
      missing: list(),
      away: list(),
      over: list(),
      lines: list(),
    },
    off = { level: list(), stray: list(), corner: list() };
  const { newest, others } = datesThere(m, res, half),
    { inner, own, under } = datesStand(m, res, off, half);
  for (const zoom of zooms)
    for (const tilt of tilts)
      for (let turn = 0; turn < 360; turn += 5) {
        look(turn, tilt, zoom);
        const at = [zoom, tilt, turn],
          fs = floors(),
          all = names(),
          ds = all.filter((l) => l.role === 'date');
        res.views++;
        newest(fs, ds, at);
        others(fs, ds, at);
        for (const l of ds) {
          const over = inner(fs, l);
          if (over) res.inner++;
          under(all, l, at, own(fs, l, at) && !over, fs[fs.length - 1].rest);
        }
      }
  m.fit(false);
  const of = (q) => 'zoom ' + q[0] + ' tilt ' + q[1];
  const { bare, missing, away, over, lines: crossed } = res;
  return {
    ...res,
    ...Object.fromEntries(Object.entries({ bare, missing, away, over, lines: crossed, ...off }).map(([k, l]) => [k, some(l, of)])),
  };
}

// Runs in the page: puts into `cuts` the dates that come or go in one step of a turn without a fade.
function dateCuts(m, cuts, n) {
  const { inMap, cornerOf } = corners(m);
  const alphaOf = (l) => (l ? l.alpha : 0);
  // the dates that come or go in one step of the hand, without a fade, but for those whose corner comes into the map or
  // goes out of it: the outermost one, or the one the date still stands at while it fades
  const cut = (was, now, fs, i, tilt) => {
    for (const [f, { text, p, ends }] of fs.entries()) {
      const [had, has] = [was.all, now].map((l) => l.find((o) => o.text === text)),
        [a, b] = [had, has].map(alphaOf);
      if (Math.min(a, b) > 0 || Math.max(a, b) < 0.5) continue;
      const k = cornerOf(had || has);
      if ([p, was.fs[f].p, ends[k], was.fs[f].ends[k]].every(inMap)) cuts.push([+(b - a).toFixed(1), tilt, +(i / n).toFixed(1), text]);
    }
  };
  return cut;
}

// Runs in the page: a turn at each tilt in the steps of a hand, `n` of them to a degree: the way of every date on the
// screen, added up over a degree, and the dates that go to another corner without fading.
function dateTurn(m, tilts, n) {
  const { look, some, STEP } = reader(m),
    { floors, dates, cornerOf, inMap } = corners(m),
    moves = /** @type {any[][]} */ ([]),
    pops = /** @type {any[][]} */ ([]),
    cuts = /** @type {any[][]} */ ([]);
  let gone = Infinity, // the fewest steps a date is away for while it changes its corner
    away = 0; // the most steps the newest is away for
  const cut = dateCuts(m, cuts, n);
  // the way of the date in the last degree, as seen
  const move = (was, now, tilt, text) => {
    const went = Math.hypot(now.x - was.x, now.y - was.y);
    moves.push([+went.toFixed(1), tilt, +(now.i / n).toFixed(1), text]);
  };
  // one date at one step; `track` holds of every date its steps since it was last away, and where and when it stood last
  const follow = (track, fs, l, i, tilt) => {
    const k = cornerOf(l),
      { steps, last } = track.get(l.text) || { steps: [], last: undefined },
      now = { i, k, x: l.box.x, y: l.box.y };
    if (last && last.k !== k) gone = Math.min(gone, i - last.i - 1);
    if (last && l.text === fs[fs.length - 1].text) away = Math.max(away, i - last.i - 1);
    if (steps.length >= n) move(steps[steps.length - n], now, tilt, l.text);
    if (steps.length && steps[steps.length - 1].k !== k) pops.push([0, tilt, +(i / n).toFixed(1), l.text]);
    track.set(l.text, { steps: [...steps.slice(-n), now], last: now });
  };
  for (const tilt of tilts) {
    const track = new Map();
    let before = /** @type {{ all: any[], fs: any[] } | null} */ (null);
    look(0, tilt, 1);
    for (let i = 0; i <= 360 * n; i++) {
      m.redraw(STEP);
      const fs = floors(),
        all = dates(),
        seen = all.filter((l) => l.alpha >= 0.3);
      if (before) cut(before, all, fs, i, tilt);
      before = { all, fs };
      for (const l of seen) follow(track, fs, l, i, tilt);
      for (const [text, t] of track) {
        if (!seen.some((l) => l.text === text)) t.steps = [];
        if (!inMap(fs.find((o) => o.text === text).p)) t.last = undefined;
      }
      m.orbit(Math.PI / 180 / n, 0);
    }
  }
  m.fit(false);
  moves.sort((p, q) => q[0] - p[0]);
  return {
    steps: moves.length,
    gone,
    away: +(away / n).toFixed(1),
    worst: Object.fromEntries(tilts.map((k) => ['tilt ' + k, moves.find((j) => j[1] === k)])),
    pops: some(pops, (q) => 'tilt ' + q[1]),
    cuts: some(cuts, (q) => 'tilt ' + q[1]),
  };
}

// Runs in the page: near each turn where another corner becomes the outermost one the map rests on either side of the
// change by turns, a degree off it, then `clear` degrees past it. Tells at which corners the dates stood.
function cornerStays(m, tilts, zooms, clear) {
  const { look } = reader(m),
    { floors, dates, cornerOf } = corners(m),
    res = { changes: 0, bare: 0, swapped: /** @type {any[][]} */ ([]), stuck: /** @type {any[][]} */ ([]) };
  const outermost = (turn, tilt, zoom) => {
    look(turn, tilt, zoom);
    return floors().at(-1)?.k;
  };
  const stands = (turn, tilt, zoom) => {
    look(turn, tilt, zoom);
    const ks = new Set(dates().map(cornerOf));
    if (ks.size !== 1) res.bare++;
    return [...ks][0];
  };
  // the turns at which the outermost corner changes, to a hundredth of a degree
  const changes = (tilt, zoom) => {
    const at = (turn) => outermost(turn, tilt, zoom),
      ks = Array.from({ length: 73 }, (_, i) => at(5 * i));
    return ks.flatMap((k, i) => {
      if (!i || k === ks[i - 1]) return [];
      let [from, to] = [5 * (i - 1), 5 * i];
      while (to - from > 0.01) {
        const mid = (from + to) / 2;
        if (at(mid) === ks[i - 1]) from = mid;
        else to = mid;
      }
      return [to];
    });
  };
  // how often the dates go to another corner; once is right where the newest floor's is in the map at the other only
  const swaps = (turn, tilt, zoom, first) => {
    const ks = [first, ...[-1, 1, -1, 1, -1, 1].map((off) => stands(turn + off, tilt, zoom))];
    return ks.filter((k, i) => i && k !== ks[i - 1]).length;
  };
  for (const zoom of zooms)
    for (const tilt of tilts)
      for (const turn of changes(tilt, zoom)) {
        const first = stands(turn - clear, tilt, zoom),
          n = swaps(turn, tilt, zoom, first);
        res.changes++;
        if (n > 1) res.swapped.push([zoom, tilt, turn, n]);
        if (stands(turn + clear, tilt, zoom) === first) res.stuck.push([zoom, tilt, turn]);
      }
  m.fit(false);
  return { ...res, swapped: [res.swapped.length, res.swapped.slice(0, 4)], stuck: [res.stuck.length, res.stuck.slice(0, 4)] };
}

// Runs in the page, for who wants no motion: a turn by a hand, a frame at a time. While it lasts the names fade as the
// view tells; then they are whole or away in one frame, `drawn` the most frames that took.
async function withoutMotion(m) {
  const { names } = reader(m),
    frame = () => new Promise((r) => requestAnimationFrame(r)),
    half = () => names().filter((l) => l.alpha > 0 && l.alpha < 1).length,
    res = { reduced: matchMedia('(prefers-reduced-motion: reduce)').matches, moved: 0, fading: 0, half: 0, drawn: 0 };
  for (let stop = 0; stop < 8; stop++) {
    m.fit(false);
    for (let i = 0; i < 40; i++) {
      m.orbit(0.02 + stop * 0.001, 0);
      await frame();
      res.moved++;
      if (half()) res.fading++;
    }
    const { frames } = m.probe();
    while (!m.probe().idle && m.probe().frames - frames < 50) await frame();
    res.half += half();
    res.drawn = Math.max(res.drawn, m.probe().frames - frames);
  }
  m.fit(false);
  return res;
}

// Runs in the page: a second map, moved so that a name is on its way, then destroyed. What it asked the page to tell it
// and did not take back, and what it still draws after.
async function takenAway() {
  const script = '/v3/memory/map3d.js',
    { createMap3D } = await import(script),
    { nodes, edges } = await (await fetch('/api/v3/memory/graph')).json(),
    held = new Set(),
    asked = /** @type {string[]} */ ([]),
    pages = [document, document.fonts];
  for (const page of pages) {
    const { addEventListener: add, removeEventListener: drop } = EventTarget.prototype;
    Object.assign(page, {
      addEventListener(type, fn, ...rest) {
        held.add(fn);
        asked.push(type);
        add.call(this, type, fn, ...rest);
      },
      removeEventListener(type, fn, ...rest) {
        held.delete(fn);
        drop.call(this, type, fn, ...rest);
      },
    });
  }
  const m = createMap3D({ onSelect() {}, onBack() {} }),
    wait = (ms) => new Promise((r) => setTimeout(r, ms));
  Object.assign(m.root.style, { position: 'fixed', left: '0', top: '0', width: '900px', height: '700px' });
  document.body.append(m.root);
  m.setData(nodes, edges || []);
  await wait(100);
  let due = false;
  for (let i = 0; i < 200 && !due; i++) {
    m.orbit(0.02, 0);
    m.redraw(16);
    due = m.labels().some((l) => l.alpha > 0 && l.alpha < 1);
  }
  // the frame the turn asked for comes first: then only the timer is left
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const waits = !m.probe().idle;
  m.destroy();
  const { frames } = m.probe();
  await wait(400);
  const after = m.probe().frames - frames;
  m.root.remove();
  for (const page of pages) for (const name of ['addEventListener', 'removeEventListener']) delete page[name];
  return { asked: [...new Set(asked)].sort(), held: held.size, waits, after };
}

// Runs in the page: invented notes, one chosen that eight others are linked to, chosen; invented-99 replaces it, and the
// title of invented-15 is too long for two lines. In a `dense` set those are of one kind and confidence, so that their
// marks crowd together; the linked ones whose numbers `together` holds are of one day too.
function linkedSet(m, dense, together) {
  const kinds = ['decision', 'lesson', 'result', 'artefact', 'state'],
    confidences = ['measured', 'estimated', 'stated', 'unsourced'],
    words = 'Invented note about the shape of a rather long title that goes on'.split(' '),
    newest = Date.now();
  // every twelfth shares the chosen one's namespace
  const notes = Array.from({ length: 108 }, (_, i) => {
    const linked = i % 12 === 3;
    return {
      id: 'invented-' + i,
      title: words.slice(0, 2 + ((i * 7) % 11)).join(' ') + ' ' + i,
      kind: dense && linked ? 'lesson' : kinds[(i * 3) % 5],
      namespace: linked ? 'topics/invented' : 'agents/invented-' + i,
      owner: ['Alder', 'Birch', 'Cedar'][i % 3],
      date: new Date(newest - (linked && together?.includes(i) ? 1 : (i / 12) | 0) * 86400000).toISOString().slice(0, 10),
      confidence: dense && linked ? 'estimated' : confidences[(i * 5) % 4],
      status: 'active',
    };
  });
  notes[15].title = `${Array.from({ length: 6 }, () => words.join(' ')).join(' ')} 15`;
  m.setData(notes, [{ from: 'invented-99', to: 'invented-3', type: 'supersedes' }]);
  m.fit(false);
  m.select('invented-3');
  return notes;
}

// Runs in the page: the sizes a title may have, whole on one line or two, and the boxes right beside a mark for one, at
// the middle of each of its sides.
function titlePlaces() {
  const BESIDE = 5,
    OVER = 4,
    LINE = 13,
    WIDTHS = [230, 160, 120],
    pen = /** @type {CanvasRenderingContext2D} */ (document.createElement('canvas').getContext('2d'));
  pen.font = `500 11.5px ${getComputedStyle(/** @type {Element} */ (document.querySelector('.mem-c3'))).fontFamily}`;
  const wide = (t) => pen.measureText(t).width;
  const shapes = (title) =>
    WIDTHS.flatMap((width) => {
      const lines = [];
      for (const word of title.split(' '))
        if (lines.length && wide(lines.at(-1) + ' ' + word) <= width) lines[lines.length - 1] += ' ' + word;
        else lines.push(word);
      return lines.length <= 2 && lines.every((l) => wide(l) <= width)
        ? [{ w: Math.max(...lines.map(wide)) + 4, h: 16.5 + (lines.length - 1) * LINE, n: lines.length }]
        : [];
    });
  const places = (k, { w, h, n }) => {
    const y = k.y - 7.5 - ((n - 1) * LINE) / 2,
      sides = [k.x + k.reach + BESIDE, k.x - k.reach - BESIDE - w];
    return [
      ...sides.map((x) => ({ x, y, w, h })),
      { x: k.x - w / 2, y: k.y - k.r - OVER - h, w, h },
      { x: k.x - w / 2, y: k.y + k.r + OVER, w, h },
    ];
  };
  return { shapes, places };
}

// Runs in the page: where the linked notes' titles and marks are, by the check's own sums. The chosen note's title is the
// first and is not among them.
function titleSums(m) {
  const { b, buttons } = reader(m),
    { shapes, places } = titlePlaces(),
    KEPT_ROOM = 1.43; // of the chosen mark's room, which nothing lies on
  const meet = (p, q) => p.x < q.x + q.w && q.x < p.x + p.w && p.y < q.y + q.h && q.y < p.y + p.h,
    about = (k, rx, ry) => ({ x: k.x - rx, y: k.y - ry, w: 2 * rx, h: 2 * ry }),
    face = (k) => about(k, k.reach, k.r),
    off = (p, q) => Math.hypot(Math.max(q.x - p.x - p.w, p.x - q.x - q.w, 0), Math.max(q.y - p.y - p.h, p.y - q.y - q.h, 0)),
    nameOf = (k) => (k.crowd ? k.cell : k.id);
  const at = (anchor) => {
    const p = m.screenOf(...anchor);
    return [p.x - b.left, p.y - b.top];
  };
  // the chosen note is invented-3: its title ends in 3, and is there only while its mark is in the map
  const titles = () => m.labels().filter((l) => l.role === 'title' && !l.text.endsWith(' 3'));
  // the marks of the chosen note and of the linked ones, a number box once
  const litMarks = (marks) => {
    const ids = new Set([m.probe().selected, ...m.probe().linked]);
    return [...new Map(marks.filter((k) => ids.has(k.id)).map((k) => [nameOf(k), k])).values()];
  };
  // on no lit mark, and how far it is from its own mark and from the nearest other lit one
  const stand = (box, own, lit) => ({
    on: lit.some((k) => meet(box, about(k, ...k.half))),
    own: off(box, face(own)),
    other: Math.min(Infinity, ...lit.filter((k) => nameOf(k) !== nameOf(own)).map((k) => off(box, face(k)))),
  });
  // right beside its mark and level with it, a title is read as that one's, whatever else is near
  const level = (box, own) => off(box, face(own)) <= 5.5 && Math.abs(box.y + box.h / 2 - own.y) <= 1;
  // is there a place beside the note's mark that is free by a px to spare, with all that is drawn?
  // With `first` the other linked notes' titles are not counted: what the one that is placed before them has
  const placeFor = (note, own, marks, first) => {
    // none for a mark under the chosen note's title
    const chosenTitle = m.labels().find((l) => l.role === 'title' && l.text.endsWith(' 3'));
    if (chosenTitle && meet(chosenTitle.box, face(own))) return undefined;
    const lit = litMarks(marks),
      chosen = marks.find((k) => k.id === m.probe().selected),
      texts = [...m.labels().filter((l) => !(first && titles().some((t) => t.text === l.text))), ...m.fading()].map((l) => l.box),
      taken = [...texts, ...marks.flatMap((k) => (k.more ? [k.more.box] : [])), ...buttons];
    if (chosen) taken.push(about(chosen, chosen.reach * KEPT_ROOM, chosen.r * KEPT_ROOM));
    const free = (box) => {
      const wider = { x: box.x - 1, y: box.y - 1, w: box.w + 2, h: box.h + 2 },
        to = stand(wider, own, lit),
        inside = wider.x >= 0 && wider.y >= 0 && wider.x + wider.w <= b.width && wider.y + wider.h <= b.height;
      return inside && !taken.some((t) => meet(wider, t)) && !to.on && to.other > stand(box, own, lit).own + 1;
    };
    return shapes(note.title)
      .flatMap((shape) => places(own, shape))
      .find(free);
  };
  return { b, at, titles, litMarks, stand, level, placeFor };
}

// Runs in the page: judges the chosen note's title as it stands into `res`.
function judgeChosen(m, res, where) {
  const { litMarks, stand, level } = titleSums(m),
    marks = m.marks(),
    own = marks.find((k) => k.id === 'invented-3'),
    l = m.labels().find((t) => t.role === 'title' && t.text.endsWith(' 3'));
  if (!own || !l) return;
  res.views++;
  const nameOf = (k) => (k.crowd ? k.cell : k.id),
    { own: far } = stand(l.box, own, []),
    others = litMarks(marks).filter((k) => nameOf(k) !== nameOf(own)),
    // the gap to its face is none where it lies on it
    under = others.filter((k) => stand(l.box, k, []).own === 0),
    replaces = marks.find((k) => k.id === 'invented-99');
  if (under.length) res.on.push([...where, under.length]);
  if (replaces && under.some((k) => nameOf(k) === nameOf(replaces))) res.chain.push(where);
  if (!level(l.box, own) && others.some((k) => !under.includes(k) && stand(l.box, k, []).own <= far)) res.astray.push(where);
  if (far > 65) res.far.push([...where, +far.toFixed(1)]);
}

// Runs in the page: at turns and tilts, at rest. Of the linked notes whose marks are in the map: the titles that stand off
// their marks, on a lit one or nearer to another, that are cut though they fit whole on two lines, that have a plate, or
// that lie on a name, a date or another title; the notes that are left without one though there is a free place beside
// the mark. Of the chosen note's title: the views where it lies on a lit mark, on the replacing note's, has one it does
// not cover as near as its own, or stands further than 65 px from its own.
function linkedTitles(m, tilts, dense) {
  const { some } = reader(m),
    { b, at, titles, litMarks, stand, placeFor } = titleSums(m),
    list = () => /** @type {any[][]} */ ([]),
    res = { far: list(), onLit: list(), astray: list(), cut: list(), plate: list(), over: list(), free: list() },
    chosenOn = { views: 0, on: list(), chain: list(), astray: list(), far: list() },
    notes = linkedSet(m, dense),
    meet = (p, q) => p.x < q.x + q.w - 0.5 && q.x < p.x + p.w - 0.5 && p.y < q.y + q.h - 0.5 && q.y < p.y + p.h - 0.5;
  let judged = 0,
    shown = 0,
    furthest = 0,
    long = 0;
  const judgeTitle = (where, own, l, marks, labels) => {
    const { on, own: far, other } = stand(l.box, own, litMarks(marks));
    shown++;
    furthest = Math.max(furthest, far);
    if (far > 5.5) res.far.push([...where, own.id, +far.toFixed(1)]);
    if (on) res.onLit.push([...where, own.id]);
    if (other <= far) res.astray.push([...where, own.id, +far.toFixed(1), +other.toFixed(1)]);
    const { title } = /** @type {{ title: string }} */ (notes.find((n) => n.id === own.id));
    if (l.text !== title && titlePlaces().shapes(title).length) res.cut.push([...where, own.id]);
    if (l.text !== title && l.text.endsWith('…')) long++;
    if (l.plate) res.plate.push([...where, own.id]);
    if (labels.some((o) => !(o.role === 'title' && o.text === l.text) && meet(l.box, o.box))) res.over.push([...where, own.id]);
  };
  const judge = (where) => {
    const marks = m.marks(),
      labels = m.labels(),
      all = titles();
    for (const id of m.probe().linked) {
      const own = marks.find((o) => o.id === id);
      if (!own || own.x < 0 || own.x > b.width || own.y < 0 || own.y > b.height) continue;
      judged++;
      const note = /** @type {{ id: string, title: string }} */ (notes.find((n) => n.id === id)),
        said = (t) => t.text === note.title || (t.text.endsWith('…') && note.title.startsWith(t.text.slice(0, -1))),
        l = all.find((t) => said(t) && Math.hypot(at(t.anchor)[0] - own.x, at(t.anchor)[1] - own.y) < 1);
      if (l) judgeTitle(where, own, l, marks, labels);
      else if (placeFor(note, own, marks)) res.free.push([...where, id]);
    }
  };
  for (const tilt of tilts)
    for (let turn = 0; turn < 360; turn += 30) {
      m.fit(false);
      m.orbit((turn * Math.PI) / 180, (tilt * Math.PI) / 180);
      m.redraw();
      m.redraw();
      judge([tilt, turn]);
      judgeChosen(m, chosenOn, [tilt, turn]);
    }
  m.select(null);
  m.fit(false);
  const found = Object.fromEntries(Object.entries(res).map(([k, v]) => [k, some(v, (q) => 'tilt ' + q[0])]));
  const chosen = Object.fromEntries(Object.entries(chosenOn).map(([k, v]) => [k, Array.isArray(v) ? some(v, (q) => 'tilt ' + q[0]) : v]));
  return { judged, shown, long, furthest: +furthest.toFixed(1), ...found, chosen };
}

// Runs in the page: three linked notes of one day, their marks side by side, invented-27 the replacing one here. Chosen
// anew at turns and tilts: the views where it is in the map without a title, and of those the ones where there is a place
// for it beside its mark with the others' titles not counted.
function replacingFirst(m) {
  const { b, titles, placeFor } = titleSums(m),
    notes = linkedSet(m, true, [27, 39, 99]),
    res = { views: 0, without: 0, late: /** @type {number[][]} */ ([]) };
  m.setData(notes, [{ from: 'invented-27', to: 'invented-3', type: 'supersedes' }]);
  for (const tilt of [-10, 0, 10, 20, 30, 40])
    for (let turn = 0; turn < 360; turn += 5) {
      m.fit(false);
      m.orbit((turn * Math.PI) / 180, (tilt * Math.PI) / 180);
      m.redraw();
      m.select(null);
      m.redraw();
      m.select('invented-3');
      m.redraw();
      const marks = m.marks(),
        own = marks.find((o) => o.id === 'invented-27');
      if (!own || own.x < 0 || own.x > b.width || own.y < 0 || own.y > b.height) continue;
      res.views++;
      if (titles().some((t) => t.text === notes[27].title)) continue;
      res.without++;
      if (placeFor(notes[27], own, marks, true)) res.late.push([tilt, turn]);
    }
  m.select(null);
  m.fit(false);
  return { ...res, late: [res.late.length, res.late.slice(0, 4)] };
}

// Runs in the page: the page's frames and clock taken into the check's hands, until `back`.
function ownClock() {
  const raf = window.requestAnimationFrame,
    cancel = window.cancelAnimationFrame,
    clock = performance.now;
  let due = new Map(),
    id = 0,
    now = clock.call(performance);
  window.requestAnimationFrame = (fn) => (due.set(++id, fn), id);
  window.cancelAnimationFrame = (n) => due.delete(n);
  performance.now = () => now;
  const tick = () => {
    now += 16.7;
  };
  // the frames that were asked for, at the time it is
  const run = () => {
    const frames = [...due.values()];
    due = new Map();
    for (const fn of frames) fn(now);
  };
  const back = () => {
    window.requestAnimationFrame = raf;
    window.cancelAnimationFrame = cancel;
    performance.now = clock;
    for (const fn of due.values()) raf.call(window, fn);
  };
  return { tick, run, back };
}

// Runs in the page: invented notes of one line, so that the chosen note's plate has one size. All of them are linked to
// the chosen invented-3, too many for titles of their own; invented-63, of its kind, confidence and day, replaces it.
function crowdedSet(m) {
  const kinds = ['decision', 'lesson', 'result', 'artefact', 'state'],
    confidences = ['measured', 'estimated', 'stated', 'unsourced'],
    newest = Date.now();
  const notes = Array.from({ length: 96 }, (_, i) => ({
    id: 'invented-' + i,
    title: 'Invented ' + i,
    kind: kinds[((i === 63 ? 3 : i) * 3) % 5],
    namespace: 'topics/invented',
    owner: ['Alder', 'Birch', 'Cedar'][i % 3],
    date: new Date(newest - (((i === 63 ? 3 : i) / 12) | 0) * 86400000).toISOString().slice(0, 10),
    confidence: confidences[((i === 63 ? 3 : i) * 5) % 4],
    status: 'active',
  }));
  m.setData(notes, [{ from: 'invented-63', to: 'invented-3', type: 'supersedes' }]);
  m.fit(false);
  m.select('invented-3');
}

// Runs in the page: the 104 places the chosen note's title may take about its mark `k`, for a plate of `w` by `h` in a
// map `wide` wide: beside the mark, up to four steps of 16 px up or down, and over or under it, as many steps away; and
// all of these 4, 8 and 12 px further out. Nearest to the mark first.
function nearPlaces(k, { w, h }, wide, off) {
  const mid = Math.min(Math.max(k.x - w / 2, 2), Math.max(2, wide - 2 - w)),
    face = { x: k.x - k.reach, y: k.y - k.r, w: 2 * k.reach, h: 2 * k.r };
  const places = [0, 4, 8, 12].flatMap((out) => [
    ...[0, -1, 1, -2, 2, -3, 3, -4, 4].flatMap((n) =>
      [k.x + k.reach + 5 + out, k.x - k.reach - 5 - out - w].map((x) => ({ x, y: k.y - h / 2 + n * 16, w, h })),
    ),
    ...[0, 1, 2, 3]
      .flatMap((n) => [
        { x: mid, y: k.y - k.r - 4 - out - h - n * 16, w, h },
        { x: mid, y: k.y + k.r + 4 + out + n * 16, w, h },
      ])
      // one that the map's side pushes along is not over or under the mark
      .filter(() => Math.abs(mid + w / 2 - k.x) <= 12),
  ]);
  return places.sort((a, b) => off(a, face) - off(b, face));
}

// Runs in the page: what a place for the chosen note's title is worth, by the check's own sums: the less the better, the
// lit marks it covers, and more than all of them where one it leaves seen is as near as its own, but not right beside its
// own and level with it; Infinity for one on the mark of the replacing note.
function placeWorth(m, marks) {
  const { litMarks, stand, level } = titleSums(m),
    own = marks.find((k) => k.id === 'invented-3'),
    nameOf = (k) => (k.crowd ? k.cell : k.id),
    replaces = marks.find((k) => k.id === 'invented-63'),
    lit = own ? litMarks(marks).filter((k) => nameOf(k) !== nameOf(own)) : [];
  const worth = (box) => {
    const far = stand(box, own, []).own,
      to = lit.map((k) => [k, stand(box, k, []).own]),
      on = to.filter(([, d]) => d === 0).map(([k]) => k),
      nearest = level(box, own) || to.every(([, d]) => d === 0 || d > far);
    if (replaces && on.some((k) => nameOf(k) === nameOf(replaces))) return { rank: Infinity, on: on.length, far };
    return { rank: on.length + (nearest ? 0 : lit.length + 1), on: on.length, far };
  };
  return { own, replaces, worth };
}

// Runs in the page: judges the chosen note's title in one view of the crowded set into `res`. A place it may take is in
// the map with a px to spare and on nothing written, no button and not the room kept about its mark.
function judgePlace(m, res, where) {
  const { b, buttons } = reader(m),
    marks = m.marks(),
    { own, replaces, worth } = placeWorth(m, marks),
    l = m.labels().find((t) => t.role === 'title' && t.text === 'Invented 3'),
    { tries } = m.probe();
  if (!own || own.x < 0 || own.x > b.width || own.y < 0 || own.y > b.height) return judgeAway(m, res, where, own, replaces, l);
  if (!l) return res.missing.push(where);
  res.views++;
  res.tries = Math.max(res.tries, tries);
  const grow = (q, d) => ({ x: q.x - d, y: q.y - d, w: q.w + 2 * d, h: q.h + 2 * d }),
    meet = (p, q) => p.x < q.x + q.w && q.x < p.x + p.w && p.y < q.y + q.h && q.y < p.y + p.h,
    kept = { x: own.x - 1.43 * own.reach, y: own.y - 1.43 * own.r, w: 2.86 * own.reach, h: 2.86 * own.r },
    written = [...m.labels().filter((t) => t.role !== 'title'), ...m.fading()].map((t) => t.box),
    taken = [...written, ...marks.flatMap((k) => (k.more ? [k.more.box] : [])), ...buttons, kept];
  const legal = (p) =>
    p.x >= 3 && p.y >= 3 && p.x + p.w <= b.width - 3 && p.y + p.h <= b.height - 3 && !taken.some((t) => meet(grow(p, 1), t));
  const places = nearPlaces(own, l.box, b.width, (p, q) =>
    Math.hypot(Math.max(q.x - p.x - p.w, p.x - q.x - q.w, 0), Math.max(q.y - p.y - p.h, p.y - q.y - q.h, 0)),
  )
    .map((p, at) => ({ p, at }))
    .filter(({ p }) => legal(p))
    .map(({ p, at }) => {
      // on a mark's very edge a px decides what it covers: the worse of the two counts
      const [is, wider] = [worth(p), worth(grow(p, 0.5))];
      return { at, on: is.on, rank: Math.max(is.rank, wider.rank) };
    });
  return verdictPlace(res, where, worth(l.box), places);
}

// Runs in the page: judges what the title in one view is worth, `mine`, beside what the places it may take are.
function verdictPlace(res, where, mine, places) {
  const free = places.find((p) => !p.rank),
    least = Math.min(Infinity, ...places.map((p) => p.rank));
  res.furthest = Math.max(res.furthest, mine.far);
  if (mine.far > 65) res.far.push([...where, +mine.far.toFixed(1)]);
  if (free) {
    if (free.at >= 6) res.later++;
    if (mine.rank) res.on.push([...where, mine.rank, free.at]);
  } else if (least < Infinity) {
    if (places.every((p) => p.on)) res.crowded++;
    if (mine.rank > least) res.more.push([...where, mine.rank, least]);
  }
  return undefined;
}

// Runs in the page: a view with the chosen note's mark out of the map: no place is looked for, and the title covers no
// mark of the replacing note where it could stand on another side of its own.
function judgeAway(m, res, where, own, replaces, l) {
  res.away++;
  res.looked = Math.max(res.looked, m.probe().tries);
  if (!own || !l || !replaces) return undefined;
  const { b } = reader(m),
    { w, h } = l.box,
    face = { x: replaces.x - replaces.reach, y: replaces.y - replaces.r, w: 2 * replaces.reach, h: 2 * replaces.r },
    on = (p) => p.x < face.x + face.w && face.x < p.x + p.w && p.y < face.y + face.h && face.y < p.y + p.h;
  const into = (x, y) => ({ x: Math.min(Math.max(x, 2), b.width - 2 - w), y: Math.min(Math.max(y, 2), b.height - 2 - h), w, h }),
    beside = [own.x + own.reach + 5, own.x - own.reach - 5 - w].map((x) => into(x, own.y - h / 2)),
    sides = [...beside, into(own.x - w / 2, own.y - own.r - 4 - h), into(own.x - w / 2, own.y + own.r + 4)];
  if (sides.some(on) && !sides.every(on)) res.near++;
  if (on(l.box) && !sides.every(on)) res.chain.push(where);
  return undefined;
}

// Runs in the page: the crowded set from three tilts, all round, farther out than the fit, at it and much closer; then
// closer step by step, judging the views where the chosen note's mark is just out of the map.
function chosenPlaces(m) {
  const { some, b } = reader(m),
    res = { views: 0, later: 0, crowded: 0, away: 0, near: 0, tries: 0, looked: 0, furthest: 0 },
    found = { missing: [], on: [], more: [], far: [], chain: [] };
  Object.assign(res, found);
  crowdedSet(m);
  const view = (tilt, turn, zoom) => {
    m.fit(false);
    m.orbit((turn * Math.PI) / 180, (tilt * Math.PI) / 180);
    m.zoomBy(zoom);
    m.redraw();
  };
  const out = () => {
    const k = m.marks().find((o) => o.id === 'invented-3');
    return !!k && (k.x < 0 || k.x > b.width || k.y < 0 || k.y > b.height);
  };
  for (const tilt of [0, 20, 45])
    for (let turn = 0; turn < 360; turn += 10) {
      for (const zoom of [1, 0.6, 0.45, 0.38, 0.34, 2.5, 3.3]) {
        view(tilt, turn, zoom);
        judgePlace(m, res, [zoom, tilt, turn]);
      }
      view(tilt, turn, 1);
      for (let zoom = 1; zoom < 3.3; zoom *= 1.02) {
        m.zoomBy(1.02);
        m.redraw();
        if (out()) judgePlace(m, res, [+zoom.toFixed(2), tilt, turn]);
      }
    }
  m.select(null);
  m.fit(false);
  const listed = Object.fromEntries(Object.keys(found).map((k) => [k, some(res[k], (q) => 'zoom ' + q[0])]));
  return { ...res, ...listed, furthest: +res.furthest.toFixed(1) };
}

// Runs in the page: one note alone, chosen, at turns all round: the views where its title is not beside its mark.
function loneNote(m) {
  const res = { views: 0, off: /** @type {number[]} */ ([]) };
  const note = { id: 'invented-3', title: 'Invented 3', kind: 'lesson', namespace: 'topics/invented', owner: 'Alder' };
  m.setData([{ ...note, date: new Date().toISOString().slice(0, 10), confidence: 'stated', status: 'active' }], []);
  m.select('invented-3');
  for (let turn = 0; turn < 360; turn += 15) {
    m.fit(false);
    m.orbit((turn * Math.PI) / 180, 0);
    m.redraw();
    const l = m.labels().find((t) => t.role === 'title'),
      k = m.marks()[0];
    res.views++;
    const beside = !!l && (l.box.x > k.x + k.reach || l.box.x + l.box.w < k.x - k.reach);
    if (!beside || Math.abs(l.box.y + l.box.h / 2 - k.y) > 1) res.off.push(turn);
  }
  m.select(null);
  return res;
}

// The checks of the places of the chosen note's title, on the crowded set.
async function judgeChosenPlaces({ h, run }, tag) {
  const got = await run(chosenPlaces);
  console.log(`  ${tag}, the chosen note's places: ${JSON.stringify(got)}`);
  const check = (what, ok, of) => h.check(`${tag}, the chosen note's title: ${what}`, ok, JSON.stringify(of));
  const lone = await run(loneNote);
  check('beside its mark and level with it where nothing is near', lone.views > 20 && lone.off.length === 0, lone);
  check('it is there', got.views > 200 && got.missing[0] === 0, got.missing);
  check('off every lit mark where a place is, also where only a later one is', got.later > 10 && got.on[0] === 0, [got.later, got.on]);
  check('and on the fewest where every place covers some', got.crowded > 10 && got.more[0] === 0, [got.crowded, got.more]);
  check('within 65 px of its own mark', got.furthest > 0 && got.far[0] === 0, [got.furthest, got.far]);
  check('about a hundred places are tried at most', got.tries > 100 && got.tries <= 106, got.tries);
  check('none while its mark is outside the map', got.away > 30 && got.looked === 0, [got.away, got.looked]);
  check('and there on no mark of the replacing note where another side is free', got.near > 0 && got.chain[0] === 0, [got.near, got.chain]);
}

// The checks of what the chosen note's title keeps from frame to frame, on the crowded set, and of a long one on the
// linked set, which is wrapped to the room beside its mark.
async function judgeChosenKept({ h, run }, tag) {
  const rest = await run(chosenRests, false),
    long = await run(chosenRests, true),
    out = await run(chosenOutside);
  console.log(`  ${tag}, the chosen note's title kept: ${JSON.stringify([rest, long, out])}`);
  const wrapped = long.rests > 30 && long.sizes > 1 && long.wraps[0] === 0 && long.left[0] === 0;
  h.check(`${tag}, the chosen note's long title: at rest wrapped to the room there is, as one chosen anew`, wrapped, JSON.stringify(long));
  const near = rest.rests > 30 && rest.moved > 3 && rest.left[0] === 0;
  h.check(`${tag}, the chosen note's title: at rest as near its mark as one chosen anew`, near, JSON.stringify(rest));
  const whole = out.outside > 20 && out.dim[0] === 0 && out.jumps[0] === 0;
  h.check(`${tag}, the chosen note's title: seen whole while its mark is outside the map`, whole, JSON.stringify(out));
}

// Runs in the page: the crowded set, or the linked one, drawn frame by frame in the check's own time, and what the chosen
// note's title and its mark are there.
function chosenByFrame(m, linked = false) {
  const { b } = reader(m),
    clock = ownClock(),
    { stand } = titleSums(m);
  if (linked) linkedSet(m);
  else crowdedSet(m);
  const frames = (n, turn = 0) => {
    for (let i = 0; i < n; i++) {
      clock.tick();
      if (turn) m.orbit((turn * Math.PI) / 180, 0);
      // a frame drawn at once is drawn as at rest, with nothing on its way
      else m.redraw();
      clock.run();
    }
  };
  const read = () => {
    const k = m.marks().find((o) => o.id === 'invented-3'),
      l = m.labels().find((t) => t.role === 'title' && t.text.endsWith(' 3')),
      seen = !!k && k.x >= 0 && k.x <= b.width && k.y >= 0 && k.y <= b.height;
    const [dx, dy] = k && l ? [l.box.x - k.x, l.box.y + l.box.h / 2 - k.y] : [0, 0];
    return { seen, l, dx, dy, far: k && l ? stand(l.box, k, []).own : 0 };
  };
  const back = () => {
    clock.back();
    m.select(null);
    m.fit(false);
  };
  return { frames, read, back };
}

// Runs in the page: the map turns and rests by turns. `left` are the rests at which the title is more than a few px
// further from its mark than one chosen anew there, `wraps` those at which it stands where that one does, wrapped another
// way, and `sizes` the sizes it has.
function chosenRests(m, linked) {
  const { some } = reader(m),
    { frames, read, back } = chosenByFrame(m, linked),
    res = { rests: 0, moved: 0 },
    sizes = new Set(),
    wraps = /** @type {any[][]} */ ([]),
    left = /** @type {any[][]} */ ([]);
  const rest = (where) => {
    const kept = read();
    if (!kept.seen || !kept.l) return;
    res.rests++;
    if (kept.far > 6) res.moved++;
    m.select(null);
    frames(2);
    m.select('invented-3');
    frames(40);
    const fresh = read();
    if (kept.far > fresh.far + 6.5) left.push([...where, +kept.far.toFixed(1), +fresh.far.toFixed(1)]);
    const [a, b] = [kept, fresh].map(({ l }) => (l ? [Math.round(l.box.w), Math.round(l.box.h)].join('x') : ''));
    sizes.add(a);
    if (a !== b && kept.dx < 0 === fresh.dx < 0 && Math.abs(kept.dy - fresh.dy) < 2) wraps.push([...where, a, b]);
  };
  const views = linked
    ? [1, 1.15, 1.3, 1.5, 1.7].flatMap((zoom) => [
        [zoom, 0],
        [zoom, 20],
      ])
    : [
        [1, 0],
        [1, 20],
        [0.6, 20],
        [0.45, 45],
      ];
  for (const [zoom, tilt] of views) {
    m.fit(false);
    m.orbit(0, (tilt * Math.PI) / 180);
    m.zoomBy(zoom);
    for (let at = 0; at < 360; at += 24) {
      frames(8, 3);
      frames(40);
      rest([zoom, tilt, at]);
    }
  }
  back();
  const told = (l) => some(l, (q) => 'zoom ' + q[0]);
  return { ...res, sizes: sizes.size, wraps: told(wraps), left: told(left) };
}

// Runs in the page: close up, the map turns fast. `dim` are the frames with the mark outside the map, as in the one
// before, in which no more of the title is seen than there, up to the whole of it; `jumps` the frames in which the mark goes
// out and the title goes more than 12 px against it, seen all the same.
function chosenOutside(m) {
  const { some } = reader(m),
    { frames, read, back } = chosenByFrame(m),
    list = () => /** @type {any[][]} */ ([]),
    res = { outside: 0, left: 0, dim: list(), jumps: list() };
  const judge = (was, is, where) => {
    if (is.seen || !is.l || !was.l) return;
    const { alpha } = is.l;
    if (was.seen) {
      res.left++;
      if (alpha > 0.5 && Math.hypot(is.dx - was.dx, is.dy - was.dy) > 12) res.jumps.push([...where, alpha]);
    } else {
      res.outside++;
      if (alpha < Math.min(1, was.l.alpha + 0.05)) res.dim.push([...where, alpha]);
    }
  };
  const views = [0, 20, 45].flatMap((tilt) => [1.4, 1.7, 2, 2.4, 2.8, 3.3].map((zoom) => [zoom, tilt]));
  for (const [zoom, tilt] of views) {
    m.fit(false);
    m.orbit(0, (tilt * Math.PI) / 180);
    m.zoomBy(zoom);
    frames(40);
    let was = read();
    for (let turn = 0; turn < 360; turn += 4) {
      frames(1, 4);
      const is = read();
      judge(was, is, [zoom, tilt, turn]);
      was = is;
    }
  }
  back();
  const told = (l) => some(l, (q) => 'zoom ' + q[0]);
  return { ...res, dim: told(res.dim), jumps: told(res.jumps) };
}

// Runs in the page: judges what became of one title from the frame before, `o`, to this one, `q` (either may be none),
// into `res`. One that goes with its mark out of the map of the size `room`, or under the reader, is not judged, nor one
// that goes where something written is `over` it now.
function judgeFrame(res, o, q, room, over, where, { HOP, FADE }) {
  const [from, to] = [o, q].map((t) => t || { alpha: 0 }),
    m = q || o,
    inMap = [m.x, room.w - m.x, m.y, room.h - m.y].every((d) => d >= 0);
  if (to.alpha > 0) res.frames++;
  if (Math.min(from.alpha, to.alpha) > FADE) {
    res.steps++;
    if (Math.hypot(to.dx - from.dx, to.dy - from.dy) > HOP) res.hops.push(where);
  }
  if (inMap && Math.abs(to.alpha - from.alpha) > FADE) res[over ? 'covered' : 'pops'].push(where);
  if (to.alpha > 0 && to.alpha < 1) res.faded++;
}

// Runs in the page: is something written where the title `text`, that was `o`, would stand now? A name of which nothing is
// seen covers nothing.
function writtenOver(m, o, text) {
  const [x, y] = titleSums(m).at(o.anchor),
    box = { ...o.box, x: x + o.dx, y: y + o.dy - o.box.h / 2 },
    meets = ({ box: q }) => box.x < q.x + q.w && q.x < box.x + box.w && box.y < q.y + q.h && q.y < box.y + box.h;
  return [...m.labels().filter((l) => l.text !== text && l.alpha !== 0), ...m.fading()].some(meets);
}

// Runs in the page: the chosen note's title against its mark, a frame at a time, into `res`: how often it goes more than
// `HOP` px while more than `FADE` of it is seen before and after, how often it goes so far at all, the frames it is on its
// way, and how far it stands from its mark. A view with the mark out of the map of the size `room` is not judged.
function chosenMotion(m, room, { HOP, FADE }) {
  const res = { steps: 0, faded: 0, moved: 0, furthest: 0, hops: /** @type {any[][]} */ ([]) };
  let was = /** @type {{ dx: number, dy: number, alpha: number } | null} */ (null);
  const read = () => {
    const l = m.labels().find((t) => t.role === 'title' && t.text.endsWith(' 3')),
      k = m.marks().find((o) => o.id === 'invented-3');
    if (!l || !k || k.x < 0 || k.x > room.w || k.y < 0 || k.y > room.h) return null;
    const [x, y] = titleSums(m).at(l.anchor),
      far = Math.hypot(
        Math.max(x - k.reach - l.box.x - l.box.w, l.box.x - x - k.reach, 0),
        Math.max(y - k.r - l.box.y - l.box.h, l.box.y - y - k.r, 0),
      );
    return { dx: l.box.x - x, dy: l.box.y + l.box.h / 2 - y, alpha: l.alpha, far };
  };
  const frame = (where) => {
    const is = read();
    if (is) {
      res.furthest = Math.max(res.furthest, is.far);
      if (is.alpha < 1) res.faded++;
    }
    if (was && is) {
      res.steps++;
      if (Math.hypot(is.dx - was.dx, is.dy - was.dy) > HOP) {
        res.moved++;
        if (Math.min(is.alpha, was.alpha) > FADE) res.hops.push(where);
      }
    }
    was = is;
  };
  const anew = () => (was = read());
  return { res, frame, anew };
}

// Runs in the page: the map turns, is zoomed, and the reader comes and goes over it, frame by frame. A title that is seen
// hops when it moves more than HOP px against its mark in a frame, and pops when more than FADE of it comes or goes in
// one; `faded` counts the frames of a title on its way, `covered` the titles gone at once from under something written.
function titlesInMotion(m, cover, dense, limits) {
  const { some } = reader(m),
    { b, at, titles } = titleSums(m),
    res = { steps: 0, frames: 0, faded: 0, covered: [], hops: /** @type {any[][]} */ ([]), pops: /** @type {any[][]} */ ([]) },
    room = { w: b.width, h: b.height };
  let was = new Map();
  const read = () =>
    new Map(
      titles().map((l) => {
        const [x, y] = at(l.anchor);
        return [l.text, { x, y, dx: l.box.x - x, dy: l.box.y + l.box.h / 2 - y, alpha: l.alpha, box: l.box, anchor: l.anchor }];
      }),
    );
  const [clock, chosen] = [ownClock(), chosenMotion(m, room, limits)];
  const frame = (where, move) => {
    clock.tick();
    move();
    chosen.frame(where);
    const is = read();
    for (const key of new Set([...was.keys(), ...is.keys()])) {
      const [o, q] = [was.get(key), is.get(key)];
      judgeFrame(res, o, q, room, o && !(q?.alpha >= o.alpha) && writtenOver(m, o, key), [...where, key], limits);
    }
    was = is;
  };
  linkedSet(m, dense);
  const start = (turn, tilt) => {
    m.fit(false);
    m.orbit((turn * Math.PI) / 180, (tilt * Math.PI) / 180);
    m.redraw();
    was = read();
    chosen.anew();
  };
  for (const tilt of [0, 20]) {
    start(0, tilt);
    for (let i = 0; i < 400; i++) frame(['turn', tilt, i], () => (m.orbit(Math.PI / 200, 0), m.redraw(16)));
    for (let i = 0; i < 100; i++) frame(['zoom', tilt, i], () => (m.zoomBy(i < 50 ? 1.012 : 1 / 1.012), m.redraw(16)));
  }
  for (let turn = 0; turn < 360; turn += 45) {
    start(turn, 0);
    for (const to of [cover, 0]) {
      room.w = b.width - to;
      m.cover(to);
      for (let i = 0; i < 30; i++) frame(['glide', turn, to, i], clock.run);
    }
  }
  clock.back();
  m.select(null);
  m.fit(false);
  const of = (q) => q[0];
  return {
    steps: res.steps,
    frames: res.frames,
    faded: res.faded,
    covered: res.covered.length,
    hops: some(res.hops, of),
    pops: some(res.pops, of),
    chosen: { ...chosen.res, furthest: +chosen.res.furthest.toFixed(1), hops: some(chosen.res.hops, of) },
  };
}

// Runs in the page: a turn by hand, a frame at a time, then the map left alone: every title comes to be whole by itself.
async function titlesAtRest(m, dense) {
  const { titles } = titleSums(m),
    frame = () => new Promise((r) => requestAnimationFrame(r)),
    res = { stops: 0, shown: 0, half: 0, busy: 0 };
  linkedSet(m, dense);
  for (let stop = 0; stop < 8; stop++) {
    for (let i = 0; i < 25; i++) {
      m.orbit(0.03, 0);
      await frame();
    }
    const { frames } = m.probe();
    while (!m.probe().idle && m.probe().frames - frames < 200) await frame();
    res.stops++;
    res.busy += m.probe().idle ? 0 : 1;
    res.shown += titles().length;
    res.half += m.labels().filter((l) => l.role === 'title' && l.alpha < 1).length; // the chosen note's too
  }
  m.select(null);
  m.fit(false);
  return res;
}

// The checks of the cut title and the chosen note's.
function judgeNewer(h, tag, got) {
  h.check(`${tag}: and the one too long for them is there, cut`, got.long > 0, String(got.long));
  h.check(
    `${tag}: the chosen note's title covers no mark of the replacing note, and no lit mark is as near as its own`,
    got.chosen.views > 30 && got.chosen.chain[0] + got.chosen.astray[0] === 0,
    JSON.stringify(got.chosen),
  );
  h.check(
    `${tag}: and it stands within 65 px of its own mark`,
    got.chosen.views > 30 && got.chosen.far[0] === 0,
    JSON.stringify(got.chosen.far),
  );
}

// How many of the frames of a title end with it gone at once: 105 of 9598 are read, and 66 of 9953 with the marks close.
function judgeAtOnce(h, tag, moving) {
  h.check(
    `${tag}: few are gone at once from under something written, 1.5 % of the frames of a title at most`,
    moving.frames > 500 && moving.covered <= 0.015 * moving.frames,
    `${moving.covered} of ${moving.frames}`,
  );
}

// The checks of the chosen note's title as the map moves.
function judgeOwnMotion(h, tag, own) {
  h.check(
    `${tag}: the chosen note's title goes more than 12 px against its mark only as it fades`,
    own.steps > 500 && own.moved > 0 && own.faded > 0 && own.hops[0] === 0,
    JSON.stringify(own),
  );
  h.check(`${tag}: and stays within 65 px of it as the map moves`, own.furthest > 0 && own.furthest <= 65, String(own.furthest));
}

async function judgeTitles({ h, run }, open) {
  const [w, t] = MARK_SIZES[0];
  await h.viewport(w, t);
  h.check(`${w}x${t}, a note chosen that others are linked to: the map is shown`, await open(true));
  await judgeChosenPlaces({ h, run }, `${w}x${t}`);
  await judgeChosenKept({ h, run }, `${w}x${t}`);
  const first = await run(replacingFirst);
  console.log(`  ${w}x${t}, linked notes side by side: ${JSON.stringify(first)}`);
  h.check(
    `${w}x${t}, linked notes side by side: the replacing one is left without a title only where no place is its own`,
    first.views > 300 && first.without > 0 && first.late[0] === 0,
    JSON.stringify(first),
  );
  for (const dense of [false, true]) {
    const tag = `${w}x${t}, a note chosen that others are linked to${dense ? ', their marks close together' : ''}`;
    const got = await run(linkedTitles, [-10, 0, 20], dense);
    console.log(`  ${tag}: ${JSON.stringify(got)}`);
    h.check(`${tag}: titles are there`, got.judged > 200 && got.shown > (dense ? 0.1 : 0.5) * got.judged, `${got.shown} of ${got.judged}`);
    h.check(`${tag}: every title stands right beside its own mark`, got.far[0] === 0, JSON.stringify(got.far));
    h.check(`${tag}: none lies on a lit mark`, got.onLit[0] === 0, JSON.stringify(got.onLit));
    h.check(`${tag}: no other lit mark is as near to one as its own`, got.astray[0] === 0, JSON.stringify(got.astray));
    h.check(`${tag}: a note left without one has no free place beside its mark`, got.free[0] === 0, JSON.stringify(got.free));
    h.check(`${tag}: no title that fits whole on two lines is cut`, got.cut[0] === 0, JSON.stringify(got.cut));
    judgeNewer(h, tag, got);
    h.check(`${tag}: and none has a plate`, got.plate[0] === 0, JSON.stringify(got.plate));
    h.check(`${tag}: none lies on a name, a date or another title`, got.over[0] === 0, JSON.stringify(got.over));
    const moving = await run(titlesInMotion, 300, dense, { HOP: 12, FADE: FADE_MOST });
    console.log(`  ${tag}, in motion: ${JSON.stringify(moving)}`);
    h.check(
      `${tag}: as the map turns, zooms and glides, no title moves more than 12 px against its mark while seen`,
      moving.steps > 500 && moving.hops[0] === 0,
      JSON.stringify(moving),
    );
    h.check(
      `${tag}: and one comes or goes only by fading, or from under something written`,
      moving.faded > 0 && moving.pops[0] === 0,
      JSON.stringify(moving.pops),
    );
    judgeAtOnce(h, tag, moving);
    judgeOwnMotion(h, tag, moving.chosen);
    const rest = await run(titlesAtRest, dense);
    console.log(`  ${tag}, coming to rest: ${JSON.stringify(rest)}`);
    h.check(
      `${tag}: at rest every title is whole, and nothing is drawn on`,
      rest.shown > 0 && rest.half + rest.busy === 0,
      JSON.stringify(rest),
    );
  }
}

// The checks of one window and its panels: every name starts with `tag`, and the detail is the value read.
const checksOf = (h, tag) => (what, ok, of) => h.check(`${tag}: ${what}`, ok, JSON.stringify(of));

// The names of the two axes, held to the limits `most` of the size of the window.
async function judgeNames({ h, run }, tag, size, most) {
  const check = checksOf(h, tag);
  const s = await run(sweep, TILTS, [...ZOOMS, ...FAR.filter((z) => !ZOOMS.includes(z))]);
  console.log(`  ${tag}, sweep: ${JSON.stringify(s)}`);
  check(
    'every name is there while its row or column ends in the map',
    s.wanted > 5000 &&
      s.missing[0] <= most.missing * s.wanted &&
      s.small[0] <= Math.max(UNDER_LEAST[size] || 0, most.small * s.wantedSmall),
    [s.wanted, s.missing, s.wantedSmall, s.small],
  );
  check('no name lies on another, a date or a button, and all are whole in the map', s.over[0] + s.cut[0] === 0, [s.over, s.cut]);
  const r = await run(beside, TILTS, 1, most === DESK),
    low = await run(beside, LOW, 1, most === DESK);
  console.log(`  ${tag}, fitted: ${JSON.stringify(r)}`);
  console.log(`  ${tag}, fitted, at the tilts between: ${JSON.stringify(low)}`);
  check('fitted, the names of a side stand in the order of its rows', r.order[0] + low.order[0] === 0, [r.order, low.order]);
  check(
    'fitted, each name is nearest to the end of its own row, from the lowest tilt too',
    r.names - r.spread > 900 && r.stray[0] + low.stray[0] === 0,
    [r.stray, low.stray],
  );
  check('and none that is pushed along is nearer to another', r.pushed[0] + low.pushed[0] === 0, [r.pushed, low.pushed]);
  check(`fitted, each name stands within ${most.edge} px of the floor's edge`, r.edge[0][0] <= most.edge, r.edge);
  check('fitted, a name beside the floor is level with its row, as seen', r.level[0][0] <= most.level, r.level);
  for (const zoom of FAR) {
    const o = await run(beside, TILTS, zoom);
    console.log(`  ${tag}, at zoom ${zoom}: ${JSON.stringify(o)}`);
    check(
      `at zoom ${zoom} two names of a side are there, one where it is too short for two`,
      o.sides > 600 && o.few[0] <= most.alone,
      o.few,
    );
    check('each nearest to its own row and in order', o.stray[0] <= most.astray && o.order[0] === 0, [o.stray, o.order]);
    check('and few so close together that they stand beside it', o.spread <= most.spread * o.names, [o.names, o.spread]);
  }
  const t = await run(slowTurn, TILTS);
  console.log(`  ${tag}, slow turn: ${JSON.stringify(t)}`);
  const steps = TILTS.filter((k) => k > 0).map((k) => t.worst['tilt ' + k][0]);
  check(`in a slow turn no name moves more than its row and ${most.step} px`, t.steps > 5000 && Math.max(...steps) <= most.step, t.worst);
  check('in a slow turn no name goes and comes back', t.blinks[0] - t.blinksFlat <= most.gone, t.blinks);
}

// A turn in thirds of a degree, on a desk's map, where names go out past marks.
async function judgeThirds({ h, run }, tag) {
  const check = checksOf(h, tag);
  const j = await run(inThirds, [10, 28]);
  console.log(`  ${tag}, in thirds of a degree: ${JSON.stringify(j)}`);
  check('in a third of a degree of turn no name jumps, gone out or not', j.steps > 5000 && j.past > 100 && j.jumps[0] === 0, j.jumps);
}

async function judgeRest({ h, run }, tag) {
  const check = checksOf(h, tag);
  const r = await run(halfFaded, TILTS, REST_ZOOMS);
  console.log(`  ${tag}, at rest: ${JSON.stringify(r)}`);
  check('at rest every name and date is whole or away', r.names > 20000 && r.half[0] === 0, r.half);
  const c = await run(comesToRest);
  console.log(`  ${tag}, coming to rest: ${JSON.stringify(c)}`);
  check('one half faded in a moving map goes on to that by itself', c.faded > 0 && c.half === 0, c);
  check('and none jumps, on the way there or as the map moves again', c.again > 0 && c.jump > 0 && c.jump <= FADE_MOST, c);
  check('then nothing is drawn any more', c.after === 0, c.after);
  const media = (value) => h.page('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value }] });
  await media('reduce');
  const q = await run(withoutMotion);
  await media('no-preference');
  console.log(`  ${tag}, without motion: ${JSON.stringify(q)}`);
  check('who wants no motion sees the names fade as the map turns too', q.reduced && q.fading > 0.05 * q.moved, q);
  check('and whole or away in one frame when it rests', q.half === 0 && q.drawn <= 1, q);
}

// `size` names the window's width and panels, as DATE_STEP does.
async function judgeDates({ h, run }, tag, size) {
  const check = checksOf(h, tag);
  const d = await run(datePlaces, TILTS, ZOOMS, HALF_LINE);
  console.log(`  ${tag}, dates: ${JSON.stringify(d)}`);
  check("the newest date is there while its floor's left corner is in the map", d.wanted > 300 && d.missing[0] === 0, d.missing);
  check('and at another corner where that is out of the map and the other in it', d.bare[0] <= BARE_SHARE * d.fitted, [d.fitted, d.bare]);
  check('and the others where the floors leave them room', d.others > 2000 && d.away[0] <= AWAY_SHARE * d.others, [d.others, d.away]);
  check('no date lies on a name or a button', d.over[0] === 0, d.over);
  check('no line of the box runs through a date that has its place beside it', d.lines[0] === 0, d.lines);
  check('each date stands at the corner of its floor furthest left', d.dates > 5000 && d.corner[0] === 0, d.corner);
  check('and level with it', d.level[0] === 0, d.level);
  check("each date is nearer to its own floor's corner than to another's", d.stray[0] === 0, d.stray);
  check('a corner is about to change in few of the views', d.rest <= REST_SHARE * d.views, [d.rest, d.views]);
  const k = await run(cornerStays, [10, 28, 45], [1, 0.7], 8);
  console.log(`  ${tag}, dates near a change of their corner: ${JSON.stringify(k)}`);
  check('resting on either side of a change of corner by turns, the dates stay at theirs', k.changes >= 16 && k.swapped[0] === 0, k);
  check('and go to the other once it is clearly further out', k.stuck[0] === 0, k.stuck);
  const g = await run(dateTurn, TILTS, 3);
  console.log(`  ${tag}, dates in a slow turn: ${JSON.stringify(g)}`);
  const most = DATE_STEP[size],
    furthest = Math.max(...Object.values(g.worst).map((j) => (j ? j[0] : 0)));
  check(`in a degree of a turn no date moves more than ${most} px on the screen`, g.steps > 5000 && furthest <= most, g.worst);
  check('no date comes or goes in one step', g.cuts[0] <= (CUTS_KNOWN[size] ?? 0), g.cuts);
  check('a date that goes to another corner fades out and in', g.pops[0] === 0 && g.gone > 0, [g.gone, g.pops]);
  check(`and the newest is away for ${AWAY_MOST} degrees at most`, g.away > 0 && g.away <= AWAY_MOST, g.away);
}

// No name on a mark, at the windows of MARK_SIZES with the panels open and closed.
async function judgeMarks({ h, run }, open, only) {
  for (const [w, t] of MARK_SIZES.filter(([v]) => !only || v === only)) {
    await h.viewport(w, t);
    for (const panels of ['open', 'closed']) {
      const tag = `${w}x${t}, panels ${panels}`;
      h.check(`${tag}: the map is shown, for its marks`, await open(panels === 'closed'));
      const got = await run(onMarks, MARK_TILTS),
        stays = STAYS_KNOWN[`${w} ${panels}`] ?? 0;
      console.log(`  ${tag}, names on marks: ${JSON.stringify(got)}`);
      h.check(
        `${tag}: no name lies on a mark, from the floor's level up${stays ? `, but ${stays} at most that stay at their rows` : ''}`,
        got.seen > 3000 && got.over[0] <= stays,
        JSON.stringify(got.over),
      );
      h.check(`${tag}: a name on a mark stands at its own row, on its plate`, got.loose[0] === 0, JSON.stringify(got.loose));
      h.check(
        `${tag}: a name gone out past marks is nearest to its own row, from every tilt`,
        got.judged > 0 && got.astray[0] === 0,
        JSON.stringify([got.past, got.judged, got.astray]),
      );
      h.check(`${tag}: and stands in the order of its rows`, got.disorder[0] === 0, JSON.stringify(got.disorder));
      h.check(
        `${tag}: and from under the floor on hardly any`,
        got.under[0] <= UNDER_MARKS * got.seen,
        JSON.stringify([got.under, got.seen]),
      );
    }
  }
}

Harness.main(async (h) => {
  const E = (x) => h.evaluate(x);
  const bin = h.build();
  const srv = await h.serve(bin, ['-example', 'studio', '-no-containers']);
  await h.browser({ ready: false });
  await onFixedDay(h);
  const M = `document.querySelector('.mem-c3')._mem3`;
  const run = (fn, ...args) =>
    E(
      `(() => { ${[reader, corners, measures, boxLines, datesThere, datesStand, dateCuts, byItsRow, outOfOrder, linkedSet, titlePlaces, titleSums, ownClock, judgeFrame, judgeChosen, writtenOver, chosenMotion, crowdedSet, nearPlaces, placeWorth, judgePlace, verdictPlace, loneNote, judgeAway, chosenByFrame].join('; ')}; return (${fn})(${[M, ...args.map((a) => JSON.stringify(a))].join(', ')}); })()`,
    );
  const open = async (closed) => {
    await h.page('Page.navigate', { url: srv.base + '#/memory' });
    await E(`(localStorage.clear(), location.reload())`);
    const on = await h.until(
      `!document.documentElement.hasAttribute('data-veil') && !!document.querySelector('.mem-c3') && ${M}.probe().notes > 0`,
      20000,
    );
    if (closed)
      await E(
        `(document.querySelector('.mem-collapse').click(), [...document.querySelectorAll('.mem-sidebar-btn')].find((b) => !b.hidden && b.title === 'Hide the reader').click())`,
      );
    await sleep(700);
    return on && (await h.until(`${M}.probe().idle`, 5000));
  };
  const ctx = { h, run };
  const only = Number(h.opts.only) || 0;
  for (const [w, t] of SIZES.filter(([v]) => !only || v === only)) {
    await h.viewport(w, t);
    for (const panels of (w < 900 ? ['none'] : ['open', 'closed']).filter((p) => !h.opts.panels || p === h.opts.panels)) {
      const tag = `${w}x${t}, panels ${panels}`;
      h.check(`${tag}: the map is shown`, await open(panels === 'closed'));
      await judgeNames(ctx, tag, `${w} ${panels}`, w < 900 ? PHONE : DESK);
      if (w >= 900) await judgeThirds(ctx, tag);
      await judgeRest(ctx, tag);
      await judgeDates(ctx, tag, `${w} ${panels}`);
    }
  }
  await judgeMarks(ctx, open, only);
  await judgeTitles(ctx, open);
  const gone = await run(takenAway);
  h.check(
    'a map that is destroyed takes back all it asked of the page',
    gone.asked.includes('loadingdone') && gone.asked.includes('pointerdown') && gone.held === 0,
    JSON.stringify(gone),
  );
  h.check('and draws no name that was still on its way', gone.waits && gone.after === 0, JSON.stringify(gone));
  await checkFixedDay(h);
  h.check('no console error, exception or CSP violation on the page', h.problems.length === 0, JSON.stringify(h.problems.slice(0, 3)));
});
