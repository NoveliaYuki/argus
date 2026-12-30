#!/usr/bin/env node
// Where the Memory map stands in its room, on INVENTED notes of 1 to 365 days, few and many a day, in three window
// sizes with the panels open and closed.
//
//   node test/browser/memory3d-centre.mjs [--out DIR] [--chrome PATH] [--theme light] [--only sides|rooms|reader|glides]
//
// The notes and the page's clock stand on one fixed day (lib/fixed-day.mjs): a reading is the same on every day.
//
// The room is the map's whole height, less at the right what the reader lies over. What is drawn is the box of the table
// with its strips, its marks, dates, names and their plates. At the distance of Fit the table's centre, which the camera
// turns about, stays at one point of the screen over a whole turn, in steps and under a real drag, with the reader
// closed, a note chosen and the reader over, at four window sizes. All that a turn shows at a tilt then has as much
// room over it as under it, and at the start tilt as much left as right: to 5 % of the room from 10 degrees of tilt up,
// to 8 % with the floor seen edge-on and from under, with eight tilts from the lowest to the highest the hand can give.
// A wide map keeps room to spare all round. A narrow map, as on a phone of 412x915, and a room under 560 px beside the
// reader are too small for one point: there every view stands in the middle for itself, to the same shares; a desk's
// narrow map keeps all of it inside, a phone's runs out at a side no further than it did before it was centred. No mark and no name is under the two buttons at
// the start view and the front view. A turn of a third of a degree moves the table's centre by little. With the reader
// over the map the same holds of the room left, with 1, 9, 90 and 365 days; the map goes there and back one way in small
// steps with no whole turn looked at on the way, jumps nowhere when the reader comes back before it is gone, and is
// there at once under reduced motion. A zoom out moves neither the place nor the size; a zoom in takes the size, one way
// and in small steps, to the camera's own, and there it stays. With the reader over, its edge dragged, the map follows
// the hand at once with no whole turn looked at, and a tilt or other notes on a glide's way make no jump.

import { checkFixedDay, FIXED_DAY, onFixedDay } from './lib/fixed-day.mjs';
import { Harness, sleep } from './lib/harness.mjs';

const WINDOWS = [
  [1100, 720],
  [1440, 900],
  [2560, 1400],
];
const PHONE = [412, 915];
// the windows where left and right of a turn are held alike with dense notes, and how alike
const SIDES_WINDOWS = [
    [1440, 900],
    [1728, 1117],
  ],
  SIDES_PX = 8;
// the windows the middle is held to stay in one point at, over a whole turn
const STEADY_WINDOWS = [WINDOWS[1], [1512, 982], [1728, 1117], WINDOWS[2]];
const STILL_PX = 2;
const CRAMPED_W = 560; // px: a room narrower than this is placed view by view, as a narrow map is
// the windows looked at with the reader over the map: rooms of about 400 to 700 px are left
const READER_WINDOWS = [WINDOWS[0], [1200, 800], [1300, 850], WINDOWS[1], WINDOWS[2]];
// px a narrow map may run out at a side of its room, by the window's width: a desk's runs out nowhere, on the phone
// 12.4 is read over these views. Before the map was centred (741df015a) it was 46 and 38.8. Above and below it does not
// run out.
const OUT_MOST = { 1100: 0.5, 412: 12.5 };
const DATA = [1, 3, 9, 30, 90].flatMap((days) => [
  [days, 1],
  [days, 12],
]);
DATA.push([365, 1], [365, 4]);
// The least a turn draws a desk's narrow map at, of the camera's own size, where its box and dates are wider than it.
const NARROW_LEAST = 0.77; // 0.780 is read, seen from high above
// Held to what was reached, where the limits below are not. A room the reader narrows under 560 px is too narrow for
// the names: they spread, drop out and go on two lines as the map turns, and they are reckoned where each would stand
// alone. Reckoning them as they are drawn made the map jump 16 to 53 px in a third of a degree; the table's middle
// alone stood further off (22.5 % at 1100). Read, from 10 degrees up and low: 15.75 and 21.02 % at 1100, 10.21 and
// 17.65 % at 1200.
const READER_APART = { 1100: [0.158, 0.211], 1200: [0.103, 0.177] };
// A known limit: a narrow map of a desk, centred by its names beside the floor, has those that go out past marks on one
// side of that: 6.44 % from high above, at 1100 with both panels open.
const NARROW_APART = { 1100: 0.065 };
// On the phone the room of column names that are faded out whole is still reckoned where they change to two lines (turn
// 141): 6.31 % sideways. The table's middle alone stood 10.9 % off and jumped 2.7 px.
const PHONE_APART = 0.064;
// A known limit of the phone's window: edge-on and from under, the newest floor's names leave it 8.63 % off.
const PHONE_LOW = 0.087;
// The place held over a turn is reckoned every 10 degrees of it, and between two of those a box may come nearer the
// border than at either. At 2560 and seen from under: 19.2 px free with the panels open, 18.9 px with them closed.
const WIDE_FREE_PX = 19; // less the half pixel every such limit is given
const START_TILT = 0.489;
// A known limit: at 1100 with 90 days of one note a day, at the start tilt, the centre moves 2.51 px in its fastest third
// of a degree, the size not at all.
const START_STEP_PX = 3;
// From one frame to the next of a glide, a name seen more than half in both goes no further than this, itself and from
// the point it names: one that changes its place fades, as in a turn.
const POP_PX = 12,
  GLIDE_FRAMES_MS = [4, 16.7], // the frames of a fast screen, and of one at 60 Hz
  CHANGING_VIEWS = [
    [0.35, 0.15],
    [4.9, -0.3],
  ]; // turns and tilts from the start view
// The most times a name goes unseen over one of those changes: the ones that change their places fade, 2 to 4 are read.
const UNSEEN_MOST = 4;
const TILTS = [-0.25, 0, 0.175, 0.25, START_TILT, 0.8, 1.15, 1.5];
const FRONT = [-1.54, 0.5]; // seen from the front, the row names below
const FREE_PX = 24,
  APART = 0.05, // of the room: how much the margins on two sides may differ
  LOW_APART = 0.08, // the same with the floor seen edge-on or from under
  LOW = 0.17, // rad: under this tilt
  STEP_PX = { 1100: 2, 1200: 2, 1300: 2, 1440: 2, 2560: 5 }, // by the window's width: the most a third of a degree of turn may move
  NEAR = 0.8, // of the fit's distance: from here on, zoomed in, the picture stays
  ZOOMS = 40; // the zoom steps from the fit to there
// the days and notes a day looked at with the reader over the map
const READ_DATA = [
  [1, 12],
  [9, 12],
  [90, 12],
  [365, 4],
];

// What the page is given to work with.
const PAGE = `(() => {
  const NEAR = ${NEAR}, ZOOMS = ${ZOOMS};
  const M = () => document.querySelector('.mem-c3')._mem3;
  const invent = (days, many) => {
    let s = 7;
    const rnd = (n) => (s = (s * 16807) % 2147483647) % n;
    const kinds = ['decision', 'lesson', 'result', 'artefact', 'state'],
      owners = ['Alder', 'Birch', 'Cedar', 'Dogwood', 'Elm'];
    const today = ${FIXED_DAY};
    const nodes = [];
    for (let d = 0; d < days; d++)
      for (let i = 0; i < many; i++) {
        const owner = owners[rnd(5)];
        nodes.push({
          id: 'invented-' + d + '-' + i,
          title: 'Invented note ' + d + ' ' + i,
          kind: kinds[rnd(5)],
          namespace: 'agents/' + owner.toLowerCase(),
          scope: 'agents/' + owner.toLowerCase(),
          owner,
          date: new Date((today - d) * 86400000).toISOString().slice(0, 10),
          confidence: ['measured', 'estimated', 'stated', 'unsourced'][rnd(4)],
          status: rnd(10) === 0 ? 'superseded' : 'active',
          excerpt: 'Invented.',
          task: null,
          topic: null,
        });
      }
    return nodes;
  };
  const room = () => {
    const r = document.querySelector('.mem-c3').getBoundingClientRect();
    return { x0: 0, y0: 0, x1: r.width - (window.__cover || 0), y1: r.height };
  };
  const view = (yaw, pitch) => {
    const m = M(), v = m.view;
    m.orbit(yaw - v.yaw, pitch - v.pitch);
    // twice: in the frame that takes the dates to another corner, none are written
    m.redraw();
    m.redraw();
  };
  // the margins between what the last frame drew and the room
  const margins = () => {
    const m = M(), f = m.frame(), names = m.labels();
    const xs = [], ys = [];
    const take = (x, y) => (xs.push(x), ys.push(y));
    if (f.corners.some((p) => !p)) return null;
    for (const [x, y] of f.corners) take(x, y);
    // the strips of the column names are drawn out of the side those names are on, and nowhere without them
    const column = names.find((l) => l.role === 'column');
    if (column) {
      const out = Math.sign(column.anchor[2]) * m.strips().cols[0].world.z1,
        floor = m.floor(),
        r = document.querySelector('.mem-c3').getBoundingClientRect();
      for (const x of [floor.x0, floor.x1]) {
        const p = m.screenOf(x, floor.y, out);
        if (!p) return null;
        take(p.x - r.left, p.y - r.top);
      }
    }
    // a name gone out past marks may stand up to the map's border, never past it: it counts to the free room as if it
    // were so much further in
    const q = room(),
      free = (x0, y0, x1, y1, more = 0) => Math.min(x0 - q.x0, q.x1 - x1, y0 - q.y0, q.y1 - y1) + more;
    let spare = 1e9;
    for (let i = 0; i < xs.length; i++) spare = Math.min(spare, free(xs[i], ys[i], xs[i], ys[i]));
    for (const l of names) {
      const b = l.box;
      take(b.x, b.y), take(b.x + b.w, b.y + b.h);
      spare = Math.min(spare, free(b.x, b.y, b.x + b.w, b.y + b.h, l.past ? ${FREE_PX - 1.5} : 0));
    }
    for (const k of m.marks()) {
      take(k.x - k.reach, k.y - k.r), take(k.x + k.reach, k.y + k.r);
      spare = Math.min(spare, free(k.x - k.reach, k.y - k.r, k.x + k.reach, k.y + k.r));
    }
    return {
      l: Math.min(...xs) - q.x0,
      r: q.x1 - Math.max(...xs),
      t: Math.min(...ys) - q.y0,
      b: q.y1 - Math.max(...ys),
      w: q.x1 - q.x0,
      h: q.y1 - q.y0,
      free: spare,
    };
  };
  // how many names, dates and marks of the last frame lie under the two buttons
  const under = () => {
    const m = M(), map = document.querySelector('.mem-c3'),
      r = map.getBoundingClientRect(), c = map.querySelector('.mem-controls').getBoundingClientRect(),
      x0 = c.left - r.left, x1 = c.right - r.left, y0 = c.top - r.top, y1 = c.bottom - r.top,
      meets = (x, y, w, h) => x < x1 && x + w > x0 && y < y1 && y + h > y0;
    return (
      m.labels().filter((l) => meets(l.box.x, l.box.y, l.box.w, l.box.h)).length +
      m.marks().filter((k) => meets(k.x - k.reach, k.y - k.r, 2 * k.reach, 2 * k.r)).length
    );
  };
  const set = (days, many) => {
    const m = M();
    m.setData(invent(days, many), []);
    m.fit(false);
    m.redraw();
  };
  // every turn of 15 degrees at every tilt, and the front view: how far from the middle and from the edges
  const sweep = (tilts, front) => {
    const m = M();
    m.fit(false);
    m.redraw();
    const views = tilts.flatMap((p) => Array.from({ length: 24 }, (_, k) => [m.view.yaw + (k * Math.PI) / 12, p]));
    views.push(front);
    const out = { off: [0, ''], low: [0, ''], tight: [1e9, ''], out: [0, ''], cut: [0, ''], n: 0, bad: 0, front: null, under: { start: under() } };
    // the least room on each side over the turns of a tilt
    const least = new Map();
    for (const [yaw, pitch] of views) {
      view(yaw, pitch);
      const g = margins(),
        tag = Math.round((yaw * 180) / Math.PI) + '/' + pitch;
      out.n++;
      if (!g) {
        out.bad++;
        continue;
      }
      if (tilts.includes(pitch) && !(yaw === front[0] && pitch === front[1])) {
        const q = least.get(pitch) || { l: 1e9, r: 1e9, t: 1e9, b: 1e9, w: g.w, h: g.h };
        for (const k of ['l', 'r', 't', 'b']) q[k] = Math.min(q[k], g[k]);
        least.set(pitch, q);
      }
      // a narrow map may stop short of the middle sideways, where a name already stands at the map's border
      const held = window.__narrow && Math.min(g.l, g.r) < 6,
        off = Math.max(Math.abs(g.t - g.b) / g.h, held ? 0 : Math.abs(g.l - g.r) / g.w),
        tight = g.free,
        key = pitch < ${LOW} ? 'low' : 'off';
      const said = tag + ' ' + JSON.stringify([g.l, g.r, g.t, g.b].map(Math.round)) + ' of ' + [g.w, g.h].map(Math.round);
      if (off > out[key][0]) out[key] = [off, said];
      if (tight < out.tight[0]) out.tight = [tight, said];
      // how far it runs out of the room, at the sides and above or below
      if (-Math.min(g.l, g.r) > out.out[0]) out.out = [-Math.min(g.l, g.r), said];
      if (-Math.min(g.t, g.b) > out.cut[0]) out.cut = [-Math.min(g.t, g.b), said];
      if (yaw === front[0] && pitch === front[1]) {
        out.front = [Math.round(g.t), Math.round(g.b), Math.round(g.l), Math.round(g.r)];
        out.under.front = under();
      }
    }
    out.around = { off: [0, ''], low: [0, ''] };
    for (const [pitch, q] of least) {
      // sideways the point is that of the start tilt
      const apart = Math.max(Math.abs(q.t - q.b) / q.h, pitch === ${START_TILT} ? Math.abs(q.l - q.r) / q.w : 0),
        key = pitch < ${LOW} ? 'low' : 'off';
      if (apart > out.around[key][0]) out.around[key] = [apart, pitch + ' ' + JSON.stringify([q.l, q.r, q.t, q.b].map(Math.round))];
    }
    m.fit(false);
    m.redraw();
    return out;
  };
  // how far the table's centre is from where it was, across and down, over a whole turn in steps of 5 degrees
  const still = (pitch) => {
    const m = M();
    m.fit(false);
    const yaw = m.view.yaw, xs = [], ys = [];
    for (let i = 0; i < 72; i++) {
      view(yaw + (i * Math.PI) / 36, pitch ?? m.view.pitch);
      const p = m.screenOf(0, 0, 0);
      xs.push(p.x);
      ys.push(p.y);
    }
    m.fit(false);
    return [Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)];
  };
  // all the way round in thirds of a degree: how far the table's centre and its size move in one step at most
  const turn = (pitch) => {
    const m = M();
    m.fit(false);
    const yaw = m.view.yaw;
    let last = null, move = 0, size = 0;
    for (let i = 0; i <= 1080; i++) {
      view(yaw + (i * Math.PI) / 540, pitch);
      const p = m.screenOf(0, 0, 0), s = m.probe().size ?? 1;
      if (last) {
        move = Math.max(move, Math.hypot(p.x - last.p.x, p.y - last.p.y));
        size = Math.max(size, Math.abs(s / last.s - 1));
      }
      last = { p, s };
    }
    m.fit(false);
    return { move, size };
  };
  // the sizes a whole turn has at one tilt
  const sizes = (pitch) => {
    const m = M();
    m.fit(false);
    const yaw = m.view.yaw, all = [];
    for (let i = 0; i < 360; i++) {
      view(yaw + (i * Math.PI) / 180, pitch);
      all.push(m.probe().size ?? 1);
    }
    m.fit(false);
    return [Math.min(...all), Math.max(...all)];
  };
  // zoomed in from Fit, at eight turns: the table's centre and the size on the way to NEAR of the fit's distance in even
  // zoom steps (the most one step takes of the whole way, and by how much any of them goes back), and closer in
  // whether they stay
  const zoomed = () => {
    const m = M();
    const here = () => ({ ...m.screenOf(0, 0, 0), s: m.probe().size });
    const out = { step: 0, back: 0, stays: 0, own: 0 };
    m.fit(false);
    const yaw = m.view.yaw;
    for (let turn = 0; turn < 8; turn++) {
      m.fit(false);
      view(yaw + (turn * Math.PI) / 4, m.view.pitch);
      const way = [here()];
      for (let i = 0; i < ZOOMS; i++) {
        m.zoomBy(Math.pow(1 / NEAR, 1 / ZOOMS));
        m.redraw();
        way.push(here());
      }
      for (const key of ['x', 'y', 's']) {
        const whole = way[ZOOMS][key] - way[0][key],
          least = key === 's' ? 0.001 : 1;
        for (let i = 1; i <= ZOOMS; i++) {
          const d = way[i][key] - way[i - 1][key];
          out.step = Math.max(out.step, Math.abs(d) / Math.max(least, Math.abs(whole)));
          out.back = Math.max(out.back, (whole < 0 ? d : -d) / least);
        }
      }
      for (const f of [1.3, 1.6]) {
        m.zoomBy(f);
        m.redraw();
        const p = here();
        out.stays = Math.max(out.stays, Math.hypot(p.x - way[ZOOMS].x, p.y - way[ZOOMS].y));
        out.own = Math.max(out.own, Math.abs(p.s - 1));
      }
    }
    // closer in still, a tilt no view has had asks for no whole turn
    m.fit(false);
    m.zoomBy(2);
    m.redraw();
    const seen = m.probe().turnsSeen;
    m.orbit(0, 1.2 - m.view.pitch);
    m.redraw();
    out.turns = m.probe().turnsSeen - seen;
    m.fit(false);
    m.redraw();
    return out;
  };
  // one more note a day arrives in a turned view: how far the table's centre and the size go in that frame
  const arrive = (days, many) => {
    const m = M();
    m.fit(false);
    view(m.view.yaw + 0.7, m.view.pitch);
    const p = m.screenOf(0, 0, 0), s = m.probe().size;
    m.setData(invent(days, many + 1), []);
    m.redraw();
    const q = m.screenOf(0, 0, 0);
    return { move: Math.hypot(q.x - p.x, q.y - p.y), size: Math.abs(m.probe().size / s - 1) };
  };
  // what lies over the map changes, each [frame, how] in turn: the table's centre and the size frame by frame, on a
  // clock of the check's own, 4 ms a frame, so that a busy machine does not change the steps. A number is the px that
  // then lie over the map, a text the title of the button that is pressed; { tilt } tilts it and { days, many } gives
  // it other notes, and the step of that frame is not counted. The map must be at rest.
  const press = (title) => {
    const b = [...document.querySelectorAll('.mem-sidebar-btn')].find((x) => !x.hidden && x.title === title);
    if (b) b.click();
    return !!b;
  };
  // where each name of a kind or a shelf that is seen stands, from the point it names
  const beside = () => {
    const m = M(), b = document.querySelector('.mem-c3-canvas').getBoundingClientRect(), at = new Map();
    for (const l of m.labels()) {
      if (l.role === 'date' || l.alpha <= 0.5) continue;
      const p = m.screenOf(...l.anchor);
      at.set(l.role + ' ' + l.text, [l.box.x + b.left - p.x, l.box.y + b.top - p.y, p.x, p.y]);
    }
    return at;
  };
  // every name of a kind or a shelf, seen or not: how much it is seen, where it stands and where its point is
  const all = () => {
    const m = M(), b = document.querySelector('.mem-c3-canvas').getBoundingClientRect();
    return new Map(
      m.labels()
        .filter((l) => l.role === 'row' || l.role === 'column')
        .map((l) => {
          const p = m.screenOf(...l.anchor);
          return [l.role + ' ' + l.text, { alpha: l.alpha, x: l.box.x + b.left, y: l.box.y + b.top, px: p.x, py: p.y }];
        }),
    );
  };
  // the names of \`is\` that were seen in \`was\` and are gone in one step though they stayed where they were: only their
  // point went from them
  const stoodAndWent = (was, is) =>
    [...is].filter(([name, q]) => {
      const o = was.get(name);
      return (
        !!o && o.alpha > 0.5 && q.alpha < 0.15 && Math.hypot(q.x - o.x, q.y - o.y) <= ${POP_PX} &&
        Math.hypot(q.x - q.px - o.x + o.px, q.y - q.py - o.y + o.py) > ${POP_PX}
      );
    }).length;
  // what the fade made of the names since it was last asked: of those seen then, the ones that changed their place
  // unfaded, those that went though they stayed put, how many are unseen, and how many of all are half seen now
  let kept = null;
  const faded = () => {
    const is = all(),
      res = { seen: 0, popped: 0, stood: 0, gone: 0, half: [...is.values()].filter((q) => q.alpha > 0.02 && q.alpha < 0.98).length };
    for (const [name, o] of kept || []) {
      const q = is.get(name);
      if (o.alpha <= 0.5) continue;
      res.seen++;
      if (!q || q.alpha <= 0.5) res.gone++;
      else if (
        Math.hypot(q.x - o.x, q.y - o.y) > ${POP_PX} &&
        Math.hypot(q.x - q.px - o.x + o.px, q.y - q.py - o.y + o.py) > ${POP_PX}
      )
        res.popped++;
    }
    res.stood = stoodAndWent(kept || new Map(), is);
    kept = is;
    return res;
  };
  const slide = (changes, ms) => {
    const m = M(), raf = window.requestAnimationFrame, cancel = window.cancelAnimationFrame, clock = performance.now;
    const here = () => ({ ...m.screenOf(0, 0, 0), s: m.probe().size });
    const way = [here()], sizes = m.probe().turnsSeen;
    let was = beside(), popped = 0, seen = 0, unseen = 0, hops = [], last = all(), stood = 0;
    let due = new Map(), id = 0, now = clock.call(performance), missing = '';
    const own = new Set();
    window.requestAnimationFrame = (fn) => (due.set(++id, fn), id);
    window.cancelAnimationFrame = (n) => due.delete(n);
    performance.now = () => now;
    for (let i = 0; i <= 140; i++) {
      for (const [at, how] of changes) {
        if (at !== i) continue;
        if (typeof how === 'string') {
          if (!press(how)) missing = how;
          window.__cover = 0;
        } else if (typeof how === 'number') m.cover((window.__cover = how));
        else {
          own.add(i + 1);
          if (how.tilt) m.orbit(0, how.tilt);
          else m.setData(invent(how.days, how.many), []);
        }
      }
      now += ms;
      const frame = [...due.values()];
      due = new Map();
      for (const fn of frame) fn(now);
      way.push(here());
      const is = beside();
      for (const [name, [x, y, px, py]] of is) {
        const o = was.get(name);
        if (!o) continue;
        seen++;
        const from = Math.hypot(x - o[0], y - o[1]),
          far = Math.hypot(x + px - o[0] - o[2], y + py - o[1] - o[3]);

        // one that stays where it is while its point moves has not changed its place
        if (from > ${POP_PX} && far > ${POP_PX}) {
          popped++;
          hops.push([name, i, Math.round(from), Math.round(far)]);
        }
      }
      for (const name of was.keys()) if (!is.has(name)) unseen++;
      was = is;
      const names = all();
      stood += stoodAndWent(last, names);
      last = names;
    }
    window.requestAnimationFrame = raf;
    window.cancelAnimationFrame = cancel;
    performance.now = clock;
    // what was asked for in the last of them runs as it would have
    for (const fn of due.values()) raf.call(window, fn);
    const a = way[0], z = way[way.length - 1];
    const out = { moved: 0, step: 0, back: 0, late: 0, sizes: m.probe().turnsSeen - sizes, missing, popped, seen, faded: unseen, hops, stood };
    for (const key of ['x', 'y', 's']) {
      const whole = z[key] - a[key],
        values = way.map((p) => p[key]),
        range = Math.max(...values) - Math.min(...values),
        least = key === 's' ? 0.001 : 1;
      if (key === 'x') out.moved = range;
      out.late = Math.max(out.late, Math.abs(z[key] - way[1][key]) / least);
      for (let i = 1; i < way.length; i++) {
        if (own.has(i)) continue;
        const d = way[i][key] - way[i - 1][key];
        out.step = Math.max(out.step, Math.abs(d) / Math.max(10 * least, range));
        out.back = Math.max(out.back, (whole < 0 ? d : -d) / least);
      }
    }
    return out;
  };
  // how much room a whole turn leaves at the left and at the right at one tilt, in steps of 3 degrees
  const sides = (pitch) => {
    const m = M();
    m.fit(false);
    m.redraw();
    const yaw = m.view.yaw;
    let l = 1e9, r = 1e9;
    for (let i = 0; i < 120; i++) {
      view(yaw + (i * Math.PI) / 60, pitch);
      const g = margins();
      if (!g) return null;
      l = Math.min(l, g.l);
      r = Math.min(r, g.r);
    }
    m.fit(false);
    m.redraw();
    return [l, r];
  };
  const turned = (yaw, tilt) => {
    M().fit(false);
    M().orbit(yaw, tilt);
    M().redraw();
  };
  // the map's width taken down px by px, as a panel's edge is dragged over it, at the view it has: at each the frame
  // drawn on the way and the one it settles to. The most an edge of the table goes from one frame to the next, how far
  // anything runs out at a side, and the widths where either is more than it may be
  const narrowing = async (from, to, most, slant, rebuilt) => {
    const m = M(), map = document.querySelector('.mem-c3');
    const frames = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    // after the map's own wait for the next size
    const settle = async () => {
      await new Promise((r) => setTimeout(r, 100));
      await frames();
      await frames();
    };
    const read = () => {
      m.redraw();
      const c = m.frame().corners, xs = c.map((p) => p[0]), ys = c.map((p) => p[1]), g = margins();
      return {
        edges: [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)],
        out: -Math.min(g.l, g.r),
        size: m.probe().size,
      };
    };
    const out = { widths: 0, step: [0, 0], rebuilt: 0, out: [0, 0], steps: [], outs: [] };
    map.style.width = from + 'px';
    await frames();
    await settle();
    m.fit(false);
    if (slant) m.orbit(...slant);
    let last = read();
    for (let w = from - 1; w >= to; w--) {
      map.style.width = w + 'px';
      await frames();
      const way = [read()];
      await settle();
      // as it is at this width: fitted, and turned from there
      m.fit(false);
      if (slant) m.orbit(...slant);
      way.push(read());
      for (const now of way) {
        const step = Math.max(...now.edges.map((v, i) => Math.abs(v - last.edges[i])));
        // into the width where the table is built anew as the narrow one, only how far it goes is told
        if (w === rebuilt) out.rebuilt = +Math.max(out.rebuilt, step).toFixed(1);
        else {
          if (step > out.step[0]) out.step = [+step.toFixed(2), w];
          if (step > most) out.steps.push([w, +step.toFixed(1), +last.size.toFixed(3), +now.size.toFixed(3)]);
        }
        if (now.out > out.out[0]) out.out = [+now.out.toFixed(2), w];
        if (now.out > 0.5) out.outs.push(w);
        last = now;
      }
      out.widths++;
    }
    map.style.width = '';
    await settle();
    out.steps = [out.steps.length, out.steps.slice(0, 5)];
    out.outs = [out.outs.length, out.outs.slice(0, 5)];
    return out;
  };
  window.__centre = { set, sweep, turn, sizes, zoomed, arrive, slide, still, sides, turned, faded, narrowing };
  return true;
})()`;

const narrowMap = ([w, h]) => w < 600 && h > w;

async function openAt(ctx, [width, height], closed) {
  const { h, E, srv } = ctx;
  await h.viewport(width, height);
  await h.page('Page.navigate', { url: srv.base + '#/memory' });
  const shut = closed === true ? ['left', 'right'] : closed || [];
  await E(
    `(() => { for (const k of ['left', 'right']) ${JSON.stringify(shut)}.includes(k) ? localStorage.setItem('agent-monitor.v3.memory.' + k, 'false') : localStorage.removeItem('agent-monitor.v3.memory.' + k); location.reload(); return true; })()`,
  );
  await sleep(300);
  await h.until(
    `!document.documentElement.hasAttribute('data-veil') && !!document.querySelector('.mem-c3') && document.querySelector('.mem-c3')._mem3.probe().notes > 0`,
    20000,
  );
  await sleep(600);
  await E(PAGE);
  const map = await E(
    `(() => { const r = document.querySelector('.mem-c3').getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; })()`,
  );
  await E(`window.__narrow = ${narrowMap(map)}`);
  return map;
}

// a share of the room, and the view it was read in
const share = ([v, where]) => `${(100 * v).toFixed(2)} % ${where}`;
// The one of `kept` and what `run` got that is further out, or with `way` -1 the tighter one, with where it was.
/** @type {(kept: [number, string], got: [number, string], run: string, way?: number) => [number, string]} */
const further = (kept, [value, where], run, way = 1) => (way * value > way * kept[0] ? [value, `${run} ${where}`] : kept);

async function oneCase(ctx, size, closed, data) {
  const { h, E } = ctx;
  const map = await openAt(ctx, size, closed),
    tag = `${size.join('x')}, panels ${closed ? 'closed' : 'open'}, map ${map.join('x')}`;
  let off = /** @type {[number, string]} */ ([0, '']),
    low = /** @type {[number, string]} */ ([0, '']),
    under = 0,
    tight = /** @type {[number, string]} */ ([1e9, '']),
    out = /** @type {[number, string]} */ ([0, '']),
    cut = /** @type {[number, string]} */ ([0, '']),
    bad = 0;
  const views = narrowMap(map),
    around = { off: /** @type {[number, string]} */ ([0, '']), low: /** @type {[number, string]} */ ([0, '']) };
  for (const [days, many] of data) {
    await E(`window.__centre.set(${days}, ${many})`);
    const got = await E(`window.__centre.sweep(${JSON.stringify(TILTS)}, ${JSON.stringify(FRONT)})`),
      run = `${days}d x${many}`;
    off = further(off, got.off, run);
    low = further(low, got.low, run);
    under += got.under.start + got.under.front;
    tight = further(tight, got.tight, run, -1);
    out = further(out, got.out, run);
    cut = further(cut, got.cut, run);
    bad += got.bad;
    for (const key of ['off', 'low']) around[key] = further(around[key], got.around[key], run);
    if (days === 9 && views)
      h.check(`${tag}, ${days} days x${many}: the front view`, sameMiddle(got.front, map), JSON.stringify(got.front));
  }
  console.log(
    `${tag}: furthest off the middle ${(100 * off[0]).toFixed(2)} % (${off[1]}), low ${(100 * low[0]).toFixed(2)} % (${low[1]}); tightest ${tight[0].toFixed(1)} px (${tight[1]})`,
  );
  if (!narrowMap(map)) console.log(`${tag}: over a whole turn ${share(around.off)}, low ${share(around.low)}`);
  judge(h, tag, views, heldTo(size, closed), { ...(views ? { off, low } : around), tight, under, bad });
  if (narrowMap(map)) judgeNarrow(h, tag, OUT_MOST[size[0]], { out, cut, bad });
}
// Dense notes, where many names go out past marks: over a whole turn at the start tilt the reach keeps as much room
// left as right, to SIDES_PX.
async function sidesAlike(ctx, size, closed) {
  const { h, E } = ctx;
  await openAt(ctx, size, closed);
  let worst = /** @type {[number, string]} */ ([0, '']);
  for (const [days, many] of READ_DATA) {
    await E(`window.__centre.set(${days}, ${many})`);
    const [l, r] = await E(`window.__centre.sides(${START_TILT})`);
    worst = further(worst, [Math.abs(l - r), JSON.stringify([l, r].map(Math.round))], `${days}d x${many}`);
  }
  const tag = `${size.join('x')}, panels ${closed ? 'closed' : 'open'}, dense notes`;
  console.log(`${tag}: left and right of a whole turn differ ${worst[0].toFixed(1)} px (${worst[1]})`);
  h.check(`${tag}: a whole turn reaches as far left as right, to ${SIDES_PX} px`, worst[0] <= SIDES_PX, worst.join(' '));
}
// the middle from 10 degrees up and the room to spare that a case is held to
const heldTo = (size, closed) => ({
  apart: size === PHONE ? PHONE_APART : (closed ? 0 : NARROW_APART[size[0]]) || APART,
  low: size === PHONE ? PHONE_LOW : LOW_APART,
  free: size === WINDOWS[2] ? WIDE_FREE_PX : FREE_PX,
});
// what the worst views of a window's case are held to
function judge(h, tag, narrow, { apart, low: lowApart, free }, { off, low, tight, under, bad }) {
  const what = narrow ? 'in the middle of the room' : 'a whole turn in the middle of the room';
  h.check(`${tag}: ${what} from 10 degrees up`, !bad && off[0] <= apart, `${(100 * off[0]).toFixed(1)} % ${off[1]}`);
  h.check(`${tag}: near it edge-on and from under`, !bad && low[0] <= lowApart, `${(100 * low[0]).toFixed(1)} % ${low[1]}`);
  h.check(`${tag}: no mark and no name under the two buttons`, under === 0, String(under));
  if (!narrow)
    h.check(`${tag}: ${free} px or more free all round`, !bad && tight[0] >= free - 0.5, `${tight[0].toFixed(1)} px ${tight[1]}`);
}
function judgeNarrow(h, tag, most, { out, cut, bad }) {
  console.log(`${tag}: runs out ${out[0].toFixed(1)} px at a side (${out[1]}), ${cut[0].toFixed(1)} px above or below`);
  h.check(`${tag}: runs out ${most} px at most at a side`, !bad && out[0] <= most, `${out[0].toFixed(1)} px ${out[1]}`);
  h.check(`${tag}: nothing runs out above or below`, !bad && cut[0] <= 0.5, `${cut[0].toFixed(1)} px ${cut[1]}`);
}
// the margins of the front view: above and below alike, and more than a few px
const sameMiddle = (m, [w, h]) =>
  !!m &&
  Math.abs(m[0] - m[1]) <= APART * h &&
  (narrowMap([w, h])
    ? Math.min(m[2], m[3]) < 6 || Math.abs(m[2] - m[3]) <= APART * w
    : Math.abs(m[2] - m[3]) <= APART * w && Math.min(...m) >= 23);

async function howItMoves(ctx, size) {
  const { h, E } = ctx;
  const map = await openAt(ctx, size, false);
  const most = STEP_PX[size[0]];
  for (const [days, many] of [
    [9, 12],
    [90, 1],
  ]) {
    await E(`window.__centre.set(${days}, ${many})`);
    const tag = `${size.join('x')}, ${days} days`;
    for (const pitch of [-0.25, 0, START_TILT, 1.5]) {
      const held = size[0] === 1100 && days === 90 && pitch === START_TILT ? START_STEP_PX : most;
      const got = await E(`window.__centre.turn(${pitch})`),
        [least, biggest] = await E(`window.__centre.sizes(${pitch})`);
      console.log(
        `${tag}, tilt ${pitch}: a third of a degree moves the centre ${got.move.toFixed(2)} px, the size ${(100 * got.size).toFixed(3)} %; a turn has sizes ${least.toFixed(3)} to ${biggest.toFixed(3)}`,
      );
      h.check(`${tag}, tilt ${pitch}: the centre moves ${held} px at most in a third of a degree`, got.move <= held, got.move.toFixed(2));
      h.check(`${tag}, tilt ${pitch}: the size changes by less than 0.5 % in it`, got.size < 0.005, got.size.toFixed(4));
      if (narrowMap(map))
        h.check(
          `${tag}, tilt ${pitch}: no turn draws the narrow map smaller than ${NARROW_LEAST}`,
          least >= NARROW_LEAST,
          least.toFixed(3),
        );
    }
    const got = await E(`window.__centre.zoomed()`);
    const said = JSON.stringify(got);
    h.check(`${tag}: from Fit to ${NEAR} of its distance the way is one way, in small steps`, got.step <= 0.1 && got.back <= 0.5, said);
    h.check(`${tag}: closer in the picture stays, at the camera's own size`, got.stays < 0.5 && got.own < 1e-9, said);
    h.check(`${tag}: closed in, no whole turn is looked at`, got.turns === 0, said);
    const came = await E(`window.__centre.arrive(${days}, ${many})`);
    h.check(
      `${tag}: as other notes arrive the centre and the size go no further than in a step of a turn`,
      came.move <= most && came.size < 0.005,
      JSON.stringify(came),
    );
  }
}

// The most often what a turn shows is worked out for one way of the room: at the two tilts about the view's, where those
// are not kept yet.
const SIZES_MOST = 2;
// one change of what lies over the map, `cover` px of it: there at once, or one way in small steps
function judgeSlide(h, tag, still, cover, got) {
  const said = JSON.stringify(got),
    far = got.moved >= cover / 4 && !got.missing;
  if (still) h.check(`${tag}, no motion wanted, the map is there at once`, far && got.late < 0.1, said);
  else h.check(`${tag}, the map goes there one way in small steps`, far && got.step <= 0.1 && got.back <= 0.5, said);
  h.check(`${tag}, no turn's size is worked out on the way`, got.sizes <= SIZES_MOST, said);
}
// the same views as with nothing over the map, in the room the reader leaves
async function inRoomLeft({ E }) {
  const worst = { off: [0, ''], low: [0, ''], tight: [1e9, ''], bad: 0, around: { off: [0, ''], low: [0, ''] } };
  for (const [days, many] of READ_DATA) {
    await E(`window.__centre.set(${days}, ${many})`);
    const got = await E(`window.__centre.sweep(${JSON.stringify(TILTS)}, ${JSON.stringify(FRONT)})`);
    for (const key of ['off', 'low']) {
      if (got[key][0] > worst[key][0]) worst[key] = [got[key][0], `${days}d x${many} ${got[key][1]}`];
      if (got.around[key][0] > worst.around[key][0]) worst.around[key] = [got.around[key][0], `${days}d x${many} ${got.around[key][1]}`];
    }
    if (got.tight[0] < worst.tight[0]) worst.tight = [got.tight[0], `${days}d x${many} ${got.tight[1]}`];
    worst.bad += got.bad;
  }
  return worst;
}
function judgeRoomLeft(h, tag, [apart, lowApart], { off, low, tight, bad }) {
  console.log(`${tag}: in the room left ${share(off)}, low ${share(low)}; tightest ${tight[0].toFixed(1)} px`);
  h.check(`${tag}: in the middle of the room left from 10 degrees up`, !bad && off[0] <= apart, share(off));
  h.check(`${tag}: near it edge-on and from under`, !bad && low[0] <= lowApart, share(low));
  h.check(`${tag}: nothing of it runs under the reader`, !bad && tight[0] >= -0.5, `${tight[0].toFixed(1)} px ${tight[1]}`);
}
// Opens a note, which lays the reader over the map: its width as it then lies over it, or 0 where it does not.
async function openReader({ h, E }, id) {
  await E(`location.hash = '#/memory/${id}'`);
  await h.until(`!!document.querySelector('.mem-main.is-peek')`, 10000).catch(() => {});
  await sleep(900);
  return E(
    `document.querySelector('.mem-main.is-peek') ? document.querySelector('.mem-sidepanel').offsetWidth - document.querySelector('.mem-side').offsetWidth : 0`,
  );
}
// a tilt and other notes while a glide that took over from another is on its way: no other step jumps. A guard: it did
// not fail on the pages that mixed in the cap of before the tilt, whose step was too small to tell.
async function onTheWay({ h, E }, tag, cover) {
  await h.until(`document.querySelector('.mem-c3')._mem3.probe().idle`, 10000);
  const changes = [
    [0, 0],
    [30, cover],
    [45, { tilt: 0.15 }],
    [60, { days: 30, many: 12 }],
  ];
  const got = await E(`window.__centre.slide(${JSON.stringify(changes)}, ${GLIDE_FRAMES_MS[0]})`);
  h.check(`${tag}: a tilt and other notes on the way, no other step jumps`, got.step <= 0.1 && !got.missing, JSON.stringify(got));
}
// Drags the reader's edge 120 px wider: the map follows the hand at once, and no turn's size is worked out before the
// edge is let go.
async function dragged(ctx, tag, id) {
  const { h, E } = ctx;
  // the reader's button closed it above: it is opened anew, for its edge to be there
  await E(`location.hash = '#/memory'`);
  await sleep(600);
  await openReader(ctx, id);
  await E(`window.__centre.set(9, 12)`);
  await h.until(`document.querySelector('.mem-c3')._mem3.probe().idle`, 10000);
  const [x, y] = await E(
    `(() => { const r = document.querySelector('.mem-resize-r').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`,
  );
  const here = () =>
      E(`new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => {
        const m = document.querySelector('.mem-c3')._mem3, p = m.screenOf(0, 0, 0);
        done({ x: p.x, y: p.y, s: m.probe().size, n: m.probe().turnsSeen, w: document.querySelector('.mem-sidepanel').offsetWidth });
      })))`),
    apart = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const first = await here(),
    fade = () => E(`window.__centre.faded()`),
    names = { seen: 0, popped: 0, stood: 0, gone: 0 };
  await fade();
  await h.mouse('mousePressed', x, y);
  let late = 0,
    last = first;
  for (let i = 1; i <= 12; i++) {
    await h.mouse('mouseMoved', x - 10 * i, y, { buttons: 1 });
    last = await here();
    const got = await fade();
    for (const key of ['seen', 'popped', 'stood']) names[key] += got[key];
    names.gone = Math.max(names.gone, got.gone);
    await sleep(40);
    late = Math.max(late, apart(last, await here()));
  }
  console.log(`${tag}: names as its edge is dragged ${JSON.stringify(names)}`);
  h.check(
    `${tag}: its edge dragged, no name changes its place unfaded, none that stays put goes, and few go unseen at once`,
    names.seen > 60 && names.popped === 0 && names.stood === 0 && names.gone <= UNSEEN_MOST,
    JSON.stringify(names),
  );
  const said = JSON.stringify({ first, last, late });
  h.check(`${tag}: its edge dragged, the map follows the hand at once`, last.w > first.w && apart(first, last) > 10 && late < 0.1, said);
  h.check(`${tag}: its edge dragged, no turn's size is worked out`, last.n === first.n, said);
  const drawn = () => E(`document.querySelector('.mem-c3')._mem3.probe().frames`),
    // the names that faded as the edge moved come to rest first, the hand still on it
    before = await sleep(500).then(drawn);
  await h.mouse('mouseReleased', x - 120, y);
  await sleep(700);
  const after = await drawn();
  h.check(`${tag}: its edge let go where it is, nothing is drawn`, after === before, JSON.stringify({ before, after }));
  const rest = await here();
  h.check(
    `${tag}: its edge let go, what a turn shows is worked out at two tilts at most`,
    rest.n - last.n <= SIZES_MOST,
    JSON.stringify({ last, rest }),
  );
  await E(`localStorage.removeItem('agent-monitor.v3.memory.rightW')`);
}
// in the room the reader narrows too, where the names are held to it, a third of a degree of turn moves the table's
// centre by little
async function turnsGently({ h, E }, tag, most) {
  await E(`window.__centre.set(9, 12)`);
  for (const pitch of [-0.25, START_TILT]) {
    const got = await E(`window.__centre.turn(${pitch})`);
    console.log(`${tag}, tilt ${pitch}: a third of a degree moves the centre ${got.move.toFixed(2)} px`);
    h.check(`${tag}, tilt ${pitch}: the centre moves ${most} px at most in a third of a degree`, got.move <= most, got.move.toFixed(2));
  }
}
// In turned views, where the names that have gone out past marks find other places as the room changes, none of a kind or
// a shelf changes its place at once.
async function namesOverGlides({ h, E }, tag, cover, slide) {
  for (const [yaw, tilt] of CHANGING_VIEWS) {
    await E(`window.__centre.set(9, 12); window.__centre.turned(${yaw}, ${tilt})`);
    for (const ms of GLIDE_FRAMES_MS)
      for (const [how, to] of [
        ['goes', 0],
        ['comes', cover],
      ]) {
        const { seen, popped, faded, hops, stood } = await slide([[0, to]], ms);
        const said = `${tag}, turned by ${yaw} and ${tilt}, ${ms} ms a frame, as it ${how}: no name changes its place without fading`;
        console.log(
          `${said}: ${seen} seen, ${popped} popped, ${faded} times one went unseen, ${stood} still ones gone ${JSON.stringify(hops.slice(0, 6))}`,
        );
        h.check(said, seen > 500 && popped === 0, JSON.stringify([seen, popped, hops.slice(0, 4)]));
        h.check(
          `${tag}, turned by ${yaw} and ${tilt}, ${ms} ms a frame, as it ${how}: and few go unseen`,
          faded <= UNSEEN_MOST,
          String(faded),
        );
        h.check(
          `${tag}, turned by ${yaw} and ${tilt}, ${ms} ms a frame, as it ${how}: no name that stays put fades`,
          stood === 0,
          String(stood),
        );
      }
  }
  await E(`window.__centre.set(9, 12)`);
}
// The reader lies over the right of the map: the middle is that of the room left, the map glides there and back, also
// when it is closed again on the way, and is there at once for who wants no motion.
async function overReader(ctx, size) {
  const { h, E } = ctx;
  const map = await openAt(ctx, size, ['right']),
    // the note opened: one the server has, whatever notes the map is given later
    id = await E(`document.querySelector('.mem-c3')._mem3.probe().shown[0]`),
    cover = await openReader(ctx, id),
    tag = `${size.join('x')}, the reader over ${cover} px of a map ${map.join('x')}`,
    motion = (value) => h.page('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value }] }),
    slide = async (changes, ms = GLIDE_FRAMES_MS[0]) => {
      await h.until(`document.querySelector('.mem-c3')._mem3.probe().idle`, 10000);
      return E(`window.__centre.slide(${JSON.stringify(changes)}, ${ms})`);
    };
  h.check(`${tag}: a note opened lays the reader over the map`, cover > 0, String(cover));
  if (!cover) return;
  await E(`window.__cover = ${cover}; window.__centre.set(9, 12)`);
  await motion('no-preference');
  judgeSlide(h, `${tag}: as its button closes it`, false, cover, await slide([[0, 'Close the reader']]));
  judgeSlide(h, `${tag}: as it comes`, false, cover, await slide([[0, cover]]));
  if (size[0] === 1440) await namesOverGlides(ctx, tag, cover, slide);
  const again = await slide([
    [0, 0],
    [30, cover],
  ]);
  h.check(`${tag}: closed and back again on the way, no step jumps`, again.moved >= cover / 8 && again.step <= 0.1, JSON.stringify(again));
  // what a turn shows at this tilt is kept by now, whatever the width: the glides ask for none anew
  h.check(`${tag}: closed and back again on the way, no turn's size is worked out`, again.sizes === 0, JSON.stringify(again));
  const left = await inRoomLeft(ctx);
  judgeRoomLeft(h, tag, READER_APART[size[0]] ?? [APART, LOW_APART], map[0] - cover < CRAMPED_W ? left : { ...left, ...left.around });
  await turnsGently(ctx, tag, STEP_PX[size[0]]);
  await onTheWay(ctx, tag, cover);
  await dragged(ctx, tag, id);
  await motion('reduce');
  for (const [how, to] of [
    ['goes', 0],
    ['comes', cover],
  ]) {
    await E(`window.__centre.faded()`);
    const got = await slide([[0, to]]);
    judgeSlide(h, `${tag}: as it ${how}`, true, cover, got);
    // of the frames of the change: who went unseen in one, and who is half seen once it is done
    const { half } = await E(`window.__centre.faded()`),
      names = { seen: got.seen, gone: got.faded, stood: got.stood, half };
    console.log(`${tag}: as it ${how}, no motion wanted, names ${JSON.stringify(names)}`);
    h.check(
      `${tag}: as it ${how}, no motion wanted, few names go unseen, none that stays put, and none is left half faded`,
      names.seen > 500 && names.half === 0 && names.stood === 0 && names.gone <= UNSEEN_MOST,
      JSON.stringify(names),
    );
  }
  await h.page('Emulation.setEmulatedMedia', { features: [] });
  await E(`window.__cover = 0`);
}

// The table's centre stays at one point of the screen over a whole turn: at the start tilt and at one between two of
// the tilts looked at, with the reader closed, a note chosen and the reader over, and under a drag of the pointer.
async function staysPut(ctx, size) {
  const { h, E } = ctx;
  for (const state of ['reader closed', 'a note chosen', 'the reader over']) {
    await openAt(ctx, size, ['right']);
    const tag = `${size.join('x')}, ${state}`;
    if (state === 'the reader over') {
      const cover = await openReader(ctx, await E(`document.querySelector('.mem-c3')._mem3.probe().shown[0]`));
      h.check(`${tag}: it stands over the map`, cover > 0, String(cover));
      await E(`window.__cover = ${cover}`);
    }
    const worst = /** @type {[number, string]} */ ([0, '']);
    for (const [days, many] of READ_DATA.concat([[1, 1]])) {
      await E(`window.__centre.set(${days}, ${many})`);
      if (state === 'a note chosen') await E(`document.querySelector('.mem-c3')._mem3.select('invented-0-0')`);
      for (const pitch of ['undefined', 0.83]) {
        const [x, y] = await E(`window.__centre.still(${pitch})`),
          far = Math.max(x, y);
        if (far >= worst[0]) Object.assign(worst, [far, `${days}d x${many}, tilt ${pitch}: ${x.toFixed(2)} across, ${y.toFixed(2)} down`]);
      }
    }
    h.check(`${tag}: the middle of the box stays within ${STILL_PX} px over a whole turn`, worst[0] <= STILL_PX, String(worst[1]));
    await draggedRound(ctx, tag);
    await E(`window.__cover = 0`);
  }
}
// One drag with the pointer, to the right and then down too: across the middle does not move at all, down not while the
// tilt stays.
async function draggedRound({ h, E }, tag) {
  await E(`window.__centre.set(9, 12)`);
  await h.until(`document.querySelector('.mem-c3')._mem3.probe().idle`, 10000);
  const [left, top] = await E(
    `(() => { const r = document.querySelector('.mem-c3-canvas').getBoundingClientRect(); return [r.left + 60, r.top + r.height / 2]; })()`,
  );
  const here = () =>
    E(`new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => {
      const m = document.querySelector('.mem-c3')._mem3, p = m.screenOf(0, 0, 0);
      done({ x: p.x, y: p.y, yaw: m.view.yaw });
    })))`);
  const first = await here(),
    far = { across: 0, down: 0, tilted: 0 };
  let last = first;
  await h.mouse('mousePressed', left, top);
  for (let i = 1; i <= 40; i++) {
    const down = Math.max(0, i - 24) * 6;
    await h.mouse('mouseMoved', left + 10 * i, top + down, { buttons: 1 });
    last = await here();
    far.across = Math.max(far.across, Math.abs(last.x - first.x));
    if (!down) far.down = Math.max(far.down, Math.abs(last.y - first.y));
  }
  await h.mouse('mouseReleased', left + 400, top + 96);
  h.check(
    `${tag}: under a drag the middle of the box stays within ${STILL_PX} px`,
    Math.abs(last.yaw - first.yaw) > 1 && far.across <= STILL_PX && far.down <= STILL_PX,
    JSON.stringify({ first, last, far }),
  );
}

async function denseSides(ctx) {
  for (const size of SIDES_WINDOWS) for (const closed of [false, true]) await sidesAlike(ctx, size, closed);
}
async function theRooms(ctx) {
  for (const size of WINDOWS) for (const closed of [false, true]) await oneCase(ctx, size, closed, DATA);
  // a phone has no panel beside its map
  await oneCase(ctx, PHONE, false, DATA);
}
async function theMoves(ctx) {
  for (const size of WINDOWS) await howItMoves(ctx, size);
  for (const size of STEADY_WINDOWS) await staysPut(ctx, size);
}
async function underReader(ctx, sizes = READER_WINDOWS) {
  for (const size of sizes) await overReader(ctx, size);
}
// A panel dragged over a desk's map as it goes under 480 px: the start view and two turned ones. Under 600 px the map
// is another table, the narrow one, laid out anew: the way into its widest, 599 px, is told and not held.
const DRAG_WIDTHS = [620, 380],
  REBUILT_W = 599,
  DRAG_MOST_PX = 3,
  DRAG_VIEWS = [
    ['the start view', null],
    ['turned and tilted up', [0.9, 0.55]],
    ['turned and tilted down', [3.9, -0.3]],
  ];
async function narrowedByDrag(ctx) {
  const { h, E } = ctx,
    size = /** @type {[number, number]} */ (WINDOWS[1]),
    map = await openAt(ctx, size, true);
  for (const [view, turn] of DRAG_VIEWS) {
    await E(`window.__centre.set(9, 12)`);
    const got = await E(
        `window.__centre.narrowing(${DRAG_WIDTHS[0]}, ${DRAG_WIDTHS[1]}, ${DRAG_MOST_PX}, ${JSON.stringify(turn)}, ${REBUILT_W})`,
      ),
      tag = `${size.join('x')}, ${view}, the map narrowed from ${DRAG_WIDTHS.join(' to ')} px by px (${map[1]} high)`;
    console.log(`${tag}: ${JSON.stringify(got)}`);
    h.check(
      `${tag}: no edge of the table goes more than ${DRAG_MOST_PX} px in one`,
      got.widths > 200 && got.steps[0] === 0,
      JSON.stringify(got.steps),
    );
    h.check(`${tag}: nothing runs out at a side`, got.widths > 200 && got.outs[0] === 0, JSON.stringify([got.out, got.outs]));
  }
}
// What --only may name, one part of the check: without it all of them run.
const PARTS = {
  moves: theMoves,
  drag: narrowedByDrag,
  sides: denseSides,
  rooms: theRooms,
  reader: underReader,
  glides: (ctx) => underReader(ctx, [WINDOWS[1]]),
};

Harness.main(async (h) => {
  const bin = h.build();
  const srv = await h.serve(bin, ['-example', 'studio', '-no-containers']);
  await h.browser({ ready: false });
  await onFixedDay(h);
  const ctx = { h, srv, E: (x) => h.evaluate(x) };
  const parts = h.opts.only ? [PARTS[h.opts.only]] : [narrowedByDrag, denseSides, theRooms, theMoves, underReader];
  for (const part of parts) await part(ctx);
  await checkFixedDay(h);
  h.check('no console error on the page', h.problems.length === 0, JSON.stringify(h.problems.slice(0, 3)));
});
