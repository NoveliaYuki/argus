#!/usr/bin/env node
// The dates of the Memory map zoomed in, on the program's INVENTED demo notes: where the corner of a floor is out of the
// map, its date stands where the edge of that floor comes into it, level with the floor's own line.
//
//   node test/browser/memory3d-near.mjs [--out DIR] [--chrome PATH] [--theme light] [--only WIDTH] [--panels open]
//
// At three zooms, up to the greatest, from 24 directions and at five tilts, with the panels open and closed, it works out
// for itself where each floor meets the left side of the map, with its far side and its near one, or has its corner beside
// it, and how many dates have room there in one column that reads from the newest at the top to the oldest. In every view,
// in small steps too, the dates are in that order and none stands at another border. The newest is among them but where
// that would cost more than half of the others, and together they are the share said in LEAST of the most there is room for:
// where floors are closer than a date is high every second one goes, and so on, and a corner has its date only where the box
// and the names leave it a place. No date lies on another, a name or a button, and none is nearer to the line of another
// floor than to its own. Then the map is turned and zoomed in small steps: no date jumps.

import { checkFixedDay, onFixedDay } from './lib/fixed-day.mjs';
import { Harness, sleep } from './lib/harness.mjs';

const SIZES = [
  [1440, 900],
  [2560, 1440],
  [412, 915],
];
const ZOOMS = [1.6, 2.5, 4], // the last is past the greatest, where the map stops
  TILTS = [-14, 10, 28, 60, 90],
  STEP_TILTS = [-14, 10, 28, 60, 90],
  CORNER_ZOOMS = [1.02, 1.1, 1.25, 1.6]; // closer than the fit by so little the newest floor may still be whole
// the least share of the dates there is room for in the column, at each tilt
const LEAST = { '-14': 0.9, 10: 0.9, 28: 0.85, 60: 0.75, 90: 0.6 };
const JUMP_MOST = 70, // px a date may go in a third of a degree, or in a step of one per cent closer
  RESTARTS = 450, // times in all these steps one may come anew further off than that, fading in as its copy fades out
  LOW_ORDER = 4, // steps at tilt -14, zoom 1.01 and 1.02, in which the newest may stand under older dates
  CORNERS = 100, // views at the least in which the newest floor's corner is in the map
  LEFT_OUT = 4, // and at the most in which it is there and its date is left out
  STEPS = 100000, // small steps of a date at the least that are judged
  UNDER_ZOOMS = [1.1, 1.3, 1.6], // in the column, with the corner still in the map in many views
  UNDER_TILTS = [-14, -8, -3],
  LOW_TILTS = [-1, -2, -3, -4, -5, -6], // just under the floor, where it is judged at rest and as the map tilts
  UNDER_VIEWS = 40, // views at the least in which the newest date is judged under the floor, in each way
  UNDER_STEPS = 1000, // and small steps in which its glide is
  GLIDE_MOST = 4.5, // px it may go off or to its corner in a third of a degree, also while the map comes from its middle
  HELD_MOST = 4, // resting views at the most with it held in off its corner's height, nearer to another line
  COPY_ZOOMS = [1, 1.6, 2.6],
  COPY_TILTS = [10, 28, 60],
  COPIES = 200, // copies left at the least
  ANEW = 20, // dates at the least that come anew while their copy fades
  CROWDED = 100, // frames at the least with two copies or more, and with a title beside one
  // of the dates that go, those with something in their place, so no copy: a quarter to 36 in 100 over the five maps
  TAKEN_MOST = 0.4;

// Runs in the page: the edges of the floors as seen, in the pixels of the map whose box on the page is `b`.
function floorEdges(m, b) {
  // the point `t` of the way from one corner to the next as seen, null behind the eye
  const seenAt = (y, /** @type {number[]} */ [x, z], /** @type {number[]} */ [u, v], t) => {
    const p = m.screenOf(x + (u - x) * t, y, z + (v - z) * t);
    return p && [p.x - b.left, p.y - b.top];
  };
  // The edge of the floor at the height y, straight on each of its sides: the ends of each as seen, or where it runs
  // past the eye the last point before it.
  const pieces = (y) => {
    const f = m.floor(),
      ring = [
        [f.x0, f.zB],
        [f.x1, f.zB],
        [f.x1, f.zF],
        [f.x0, f.zF],
      ];
    return ring.flatMap((a, k) => {
      const c = ring[(k + 1) % 4],
        ends = [seenAt(y, a, c, 0), seenAt(y, a, c, 1)];
      if (!ends[0] && !ends[1]) return [];
      if (ends[0] && ends[1]) return [ends];
      let [front, behind] = ends[0] ? [0, 1] : [1, 0];
      for (let i = 0; i < 30; i++) {
        const mid = (front + behind) / 2;
        if (seenAt(y, a, c, mid)) front = mid;
        else behind = mid;
      }
      return [[ends[0] || ends[1], seenAt(y, a, c, front)]];
    });
  };
  return pieces;
}

// Runs in the page: turns the map and reads its dates and the edges of its floors, in map pixels.
function nearReader(m) {
  const b = /** @type {Element} */ (document.querySelector('.mem-c3-canvas')).getBoundingClientRect(),
    buttons = [...document.querySelectorAll('.mem-c3 .mem-ctl')].map((e) => {
      const r = e.getBoundingClientRect();
      return { x: r.left - b.left, y: r.top - b.top, w: r.width, h: r.height };
    }),
    HALF = { w: 46, h: 7 }; // half of a date, at the least
  const look = (turn, tilt, zoom, ms) => {
    m.fit(false);
    const v = m.view;
    m.orbit((turn * Math.PI) / 180 - v.yaw, (tilt * Math.PI) / 180 - v.pitch);
    m.zoomBy(zoom);
    m.redraw(ms);
  };
  // The heights at which the middle of a date may stand at the left side for the floor with this edge: where that comes in,
  // at the one furthest left of its points or, with that out of the map, on either line there. A date has its middle
  // up to 16 px further left or 4 right, as long as it is: a floor that is not met there too has no sure place.
  const heights = (edge, left) => {
    const met = (x) => edge.flatMap(([p, q]) => (p[0] < x !== q[0] < x ? [p[1] + ((q[1] - p[1]) * (x - p[0])) / (q[0] - p[0])] : [])),
      corner = left && left[0] <= b.width ? [left[1]] : [],
      inside = (x) => (left && left[0] < x ? met(x) : corner).filter((y) => y >= HALF.h && y <= b.height - HALF.h);
    return inside(HALF.w - 16).length && inside(HALF.w + 4).length ? inside(HALF.w) : [];
  };
  const pieces = floorEdges(m, b);
  // every floor: its name, its edge, its point furthest left, and the heights for its date
  const floors = () => {
    const texts = m.floors();
    return m.levels().map((y, i) => {
      const edge = pieces(y),
        left = edge.flat().reduce((a, p) => (a && a[0] <= p[0] ? a : p), null);
      return { text: texts[i], edge, left, at: heights(edge, left), cut: !!left && left[0] < HALF.w };
    });
  };
  // the dates seen, from the newest to the oldest
  const dates = () => {
    const texts = m.floors();
    return m
      .labels()
      .filter((l) => l.role === 'date')
      .sort((p, q) => texts.indexOf(q.text) - texts.indexOf(p.text));
  };
  // the first date that does not stand under the one before it, of those seen at least so much
  const broken = (ds, least) => {
    const seen = ds.filter((l) => l.alpha >= least),
      k = seen.findIndex((l, i) => i && l.box.y <= seen[i - 1].box.y);
    return k < 0 ? null : [seen[k - 1].text, seen[k].text];
  };
  return { b, buttons, look, floors, dates, broken };
}

// Runs in the page: how many dates have room in one column, a date being `high` px.
function columnRoom(high) {
  // the most dates that have room in the order from the floor `from` on to older ones, that one's among them if `held`
  const longest = (fs, from, held) => {
    let most = 0;
    const under = (i, low, n) => {
      most = Math.max(most, n);
      for (let k = i; k >= 0; k--) {
        // the first height with room is as good as any lower one, and a floor left out is made up for by none but an older one
        const y = Math.min(...fs[k].at.filter((v) => v >= low + high));
        if (y < Infinity) known(k, y, n + 1);
      }
    };
    const best = new Map(),
      known = (k, y, n) => {
        const key = k + ' ' + y;
        if ((best.get(key) || 0) >= n) return;
        best.set(key, n);
        under(k - 1, y, n);
      };
    if (held) for (const y of fs[from].at) known(from, y, 1);
    else under(from, -high, 0);
    return most;
  };
  // The dates that have their place for sure in the order with the newest: at a corner in the map a name may stand in the way.
  const sureWith = (fs, newest) =>
    fs[newest].cut
      ? longest(
          fs.map((f) => (f.cut ? f : { ...f, at: [] })),
          newest,
          true,
        )
      : 0;
  return { longest, sureWith };
}

// Runs in the page: how far the point is from the edge of a floor.
function toLine(/** @type {number[]} */ [x, y], edge) {
  return Math.min(
    Infinity,
    ...edge.map(([p, q]) => {
      const v = [q[0] - p[0], q[1] - p[1]],
        t = ((x - p[0]) * v[0] + (y - p[1]) * v[1]) / (v[0] ** 2 + v[1] ** 2 || 1),
        k = Math.min(1, Math.max(0, t));
      return Math.hypot(x - p[0] - k * v[0], y - p[1] - k * v[1]);
    }),
  );
}

// Runs in the page: whether a date of the floor `own` stands in the column and, at the border, on its own floor's line.
// What does not is put into `res`. `b` is the box of the map on the page, `high` the px of a date.
function borderPlaces(b, res, high) {
  const GONE = 48, // px a corner is out of the map for the date to stand on the line
    OFF = 3; // px from the middle of a date to a line, as good as on it
  // At the left side, or beside the corner of its floor: at no other border. Where the floor's point furthest left is over
  // or under the map, that is its point furthest left in it; from under the floor the newest may stand on that corner.
  const inColumn = ({ edge, left }, l, onCorner) => {
    const inMap = edge.flat().filter(([, y]) => y >= 0 && y <= b.height),
      [x, y] = inMap.reduce((a, p) => (a[0] <= p[0] ? a : p), inMap[0] || left),
      reach = onCorner ? l.box.w / 2 : l.box.w;
    return l.box.x < 6 || (x <= b.width && Math.abs(l.box.y + l.box.h / 2 - y) <= high && l.box.x + reach <= x + 2);
  };
  const place = (fs, l, at) => {
    const own = fs.find((f) => f.text === l.text),
      out = Math.max(-own.left[0], -own.left[1], own.left[1] - b.height),
      middle = [l.box.x + l.box.w / 2, l.box.y + l.box.h / 2];
    if (!inColumn(own, l, at[1] < 0 && own === fs[fs.length - 1])) res.alone.push([...at, l.text]);
    if (out < GONE) return; // beside its corner: memory3d-names.mjs
    const far = toLine(middle, own.edge),
      other = Math.min(...fs.filter((f) => f !== own).map((f) => toLine(middle, f.edge)));
    if (far > OFF && far > other) res.stray.push([...at, l.text, Math.round(far), Math.round(other)]);
  };
  return place;
}

// Runs in the page: how many a list holds, and its first few.
function some(list) {
  return [list.length, list.slice(0, 5)];
}

// Runs in the page: at every zoom, tilt and direction the dates against the floors whose edge is in the map.
function inSight(m, zooms, tilts) {
  const { b, buttons, look, floors, dates, broken } = nearReader(m),
    HIGH = 14, // px of a date
    list = () => /** @type {any[][]} */ ([]),
    res = {
      views: 0,
      table: /** @type {Record<string, { room: number, dates: number }>} */ ({}),
      order: list(),
      alone: list(),
      bare: list(),
      over: list(),
      stray: list(),
      cut: list(),
    };
  const hit = (p, q) => p.x < q.x + q.w && q.x < p.x + p.w && p.y < q.y + q.h && q.y < p.y + p.h;
  const { longest, sureWith } = columnRoom(HIGH),
    place = borderPlaces(b, res, HIGH),
    whole = ({ x, y, w, h }) => x >= 0 && y >= 0 && x + w <= b.width && y + h <= b.height;
  const count = (fs, ds, at) => {
    const newest = fs.findLastIndex((f) => f.at.length > 0);
    if (newest < 0) return;
    const others = longest(fs, newest - 1, false),
      held = longest(fs, newest, true),
      sure = sureWith(fs, newest),
      row = (res.table[at[0] + ' ' + at[1]] ||= { room: 0, dates: 0 }),
      room = held - 1 >= others / 2 ? held : others;
    row.room += room;
    row.dates += Math.min(ds.length, room); // one view's surplus makes up for no other's shortfall
    // two more than half: a date there is just no room for may tip it; a newer one that is just coming in is as good
    if (sure > others / 2 + 2 && !ds.some((l) => fs.findIndex((f) => f.text === l.text) >= newest))
      res.bare.push([...at, fs[newest].text, sure, others]);
  };
  for (const zoom of zooms)
    for (const tilt of tilts)
      for (let turn = 0; turn < 360; turn += 15) {
        look(turn, tilt, zoom);
        const at = [zoom, tilt, turn],
          fs = floors(),
          ds = dates();
        res.views++;
        count(fs, ds, at);
        res.cut.push(...ds.filter((l) => !whole(l.box)).map((l) => [...at, l.text]));
        const wrong = broken(ds, 0);
        if (wrong) res.order.push([...at, ...wrong]);
        for (const l of ds) {
          place(fs, l, at);
          for (const o of m.labels()) if (o.text !== l.text && hit(l.box, o.box)) res.over.push([...at, l.text, o.text]);
          if (buttons.some((u) => hit(l.box, u))) res.over.push([...at, l.text, 'button']);
        }
      }
  m.fit(false);
  return {
    ...res,
    order: some(res.order),
    alone: some(res.alone),
    bare: some(res.bare),
    over: some(res.over),
    stray: some(res.stray),
    cut: some(res.cut),
  };
}

// Runs in the page: closer than the fit, the newest floor of all with its corner still in the map, not cut at the left side:
// its date, which is said even over a mark, is there unless the column's order would cost most of the others. Tells the
// views so judged too.
function atCorner(m, zooms, tilts) {
  const { b, look, floors, dates } = nearReader(m),
    HALF_HIGH = 7,
    res = { judged: 0, left: 0, lost: /** @type {any[][]} */ ([]) };
  const whole = ({ cut, left }) => !!left && !cut && left[0] <= b.width && left[1] >= HALF_HIGH && left[1] <= b.height - HALF_HIGH;
  for (const zoom of zooms)
    for (const tilt of tilts)
      for (let turn = 0; turn < 360; turn += 15) {
        look(turn, tilt, zoom);
        const newest = floors().at(-1);
        if (!whole(newest)) continue;
        // not where its corner is so low that the column could have it only by leaving out most of the others
        const ds = dates(),
          there = ds.some((l) => l.text === newest.text),
          above = ds.filter((l) => l.box.y + HALF_HIGH < newest.left[1]).length;
        if (!there && above > ds.length / 2) {
          res.left++;
          continue;
        }
        res.judged++;
        if (!there) res.lost.push([zoom, tilt, turn]);
      }
  m.fit(false);
  return { judged: res.judged, left: res.left, lost: some(res.lost) };
}

// Runs in the page: judges each small step against the one before it, into `res`. `most` is how far a date goes in one.
function stepJudge(m, res, most) {
  const { dates, broken } = nearReader(m),
    SEEN = 0.3,
    NONE = 0.07; // the strength of a date in its first step
  const off = (p, q) => Math.hypot(p.box.x - q.box.x, p.box.y - q.box.y),
    LOW_ZOOMS = [1.01, 1.02];
  // From under the floor, just closer than the fit, the newest may stand under an older date, the older ones in their
  // order among themselves: its corner is out of the map there and the one it stands at is low, and only leaving out the
  // older dates would set it right.
  const outOfOrder = (ds, /** @type {string[]} */ wrong, which, at) => {
    const [zoom, tilt] = at,
      newest = m.floors().at(-1),
      low = which === 'closer' && tilt === -14 && LOW_ZOOMS.includes(zoom) && wrong[0] === newest;
    const olderInOrder = () =>
      !broken(
        ds.filter((l) => l.text !== newest),
        SEEN,
      );
    res[low && olderInOrder() ? 'low' : 'order'].push([which, ...at, ...wrong]);
  };
  let last = new Map(),
    fading = /** @type {any[]} */ ([]); // the copies of the step before
  const step = (which, at) => {
    const ds = dates(),
      wrong = broken(ds, SEEN),
      now = new Map(ds.map((l) => [l.text, l]));
    if (wrong) outOfOrder(ds, wrong, which, at);
    for (const [text, l] of now) {
      const was = last.get(text);
      if (!was || was.alpha < 0.05) continue;
      res.steps++;
      const went = off(l, was);
      if (went <= most) {
        if (went > res[which][0]) res[which] = [+went.toFixed(1), ...at, text];
        continue;
      }
      // however strong it is where it comes, it starts anew only at none, with its copy left to fade where it was, or as
      // the copy that was still fading there
      const near = (copies, p) => copies.some((o) => o.text === text && off(o, p) <= most),
        anew = l.alpha <= NONE || near(m.fading(), was) || near(fading, l);
      res[anew ? 'restarts' : 'leaps'].push([+went.toFixed(1), ...at, text]);
    }
    last = now;
    fading = m.fading();
  };
  const forget = () => {
    last = new Map();
  };
  return { step, forget };
}

// Runs in the page: the map turned by thirds of a degree, half way round as the box is the same from behind, and brought
// closer by one per cent at a time. Of the dates seen before and after a step: the furthest any goes in one within `most`,
// those that come anew further off (`restarts`) and those that jump there (`leaps`); and the steps out of order, those
// of the newest at the lowest tilt apart (`low`).
function smallSteps(m, zooms, tilts, most) {
  const { look } = nearReader(m),
    STEP = 16, // ms: a frame
    res = {
      steps: 0,
      order: /** @type {any[][]} */ ([]),
      low: /** @type {any[][]} */ ([]),
      turned: /** @type {any[]} */ ([0]),
      closer: /** @type {any[]} */ ([0]),
      restarts: /** @type {any[][]} */ ([]),
      leaps: /** @type {any[][]} */ ([]),
    };
  const { step, forget } = stepJudge(m, res, most);
  for (const tilt of tilts) {
    for (const zoom of zooms) {
      look(0, tilt, zoom);
      forget();
      for (let i = 0; i < 540; i++) {
        m.orbit(Math.PI / 540, 0);
        m.redraw(STEP);
        step('turned', [zoom, tilt, +(i / 3).toFixed(1)]);
      }
    }
    for (let turn = 0; turn < 180; turn += 45) {
      look(turn, tilt, 1);
      forget();
      for (let i = 0; i < 125; i++) {
        m.zoomBy(1.01);
        m.redraw(STEP);
        step('closer', [+(1.01 ** (i + 1)).toFixed(2), tilt, turn]);
      }
    }
  }
  m.fit(false);
  return { ...res, order: some(res.order), low: some(res.low), restarts: some(res.restarts), leaps: some(res.leaps) };
}

// Runs in the page: reads the newest date where it is free of the map's border, with how far its middle is right of its
// corner, and judges whether it stands nearer to another floor's line than to its own.
function newestDate(m, res) {
  const { b, floors, dates } = nearReader(m),
    OFF = 3; // px from the middle of a date to a line, as good as on it
  const newest = () => {
    const text = m.floors().at(-1),
      l = dates().find((d) => d.text === text);
    if (!l || l.box.x < 6 || l.box.x + l.box.w > b.width - 4) return null;
    return { l, at: l.anchor.join(), off: l.box.x + l.box.w / 2 - (m.screenOf(...l.anchor).x - b.left) };
  };
  const judgeLine = (/** @type {ReturnType<typeof newest>} */ now, at, into) => {
    if (!now) return;
    const { box, text } = now.l,
      middle = [box.x + box.w / 2, box.y + box.h / 2],
      fs = floors(),
      far = toLine(middle, fs.at(-1).edge),
      other = Math.min(...fs.slice(0, -1).map((f) => toLine(middle, f.edge)));
    res[into]++;
    const onCorner = Math.abs(now.off) < 1;
    if (onCorner) res.onCorner++;
    if (far <= OFF || far <= other) return;
    // wholly at a corner all but out of the map, it is held in at the top or the bottom, off that corner's height
    if (onCorner && (box.y < 0.5 || box.y + box.h > b.height - 0.5)) res.held++;
    else res.stray.push([...at, text, Math.round(far), Math.round(other)]);
  };
  return { newest, judgeLine };
}

// Runs in the page: under the floor the newest date stands beside its corner or on it, no nearer to another floor's line
// than to its own, and as the map turns or tilts in small steps it glides from the one place to the other, its plate
// with it. `glide` and `tilted` are the furthest it goes in a third of a degree, `part` the steps in which its plate is
// partly seen.
function ownLines(m, zooms, tilts) {
  const { look } = nearReader(m),
    res = {
      steps: 0,
      views: 0,
      low: 0,
      held: 0,
      onCorner: 0,
      part: 0,
      glide: /** @type {any[]} */ ([0]),
      tilted: /** @type {any[]} */ ([0]),
      stray: /** @type {any[][]} */ ([]),
    },
    { newest, judgeLine } = newestDate(m, res);
  let last = /** @type {ReturnType<typeof newest>} */ (null);
  // `third` turns the px of this step into px for a third of a degree
  const step = (into, third, at) => {
    m.redraw(16);
    const now = newest();
    if (now && last && now.at === last.at) {
      res.steps++;
      const went = Math.abs(now.off - last.off);
      if (went * third > res[into][0]) res[into] = [+(went * third).toFixed(1), ...at];
      if (now.l.plateSeen > 0 && now.l.plateSeen < 1) res.part++;
    }
    last = now;
  };
  const walk = (zoom, turn, tilt, n, dyaw, dpitch) => {
    look(turn, tilt, zoom);
    last = null;
    for (let i = 0; i < n; i++) {
      m.orbit(dyaw, dpitch);
      const down = -tilt - (i + 1) / 4; // degrees under the floor, in a walk up through it
      step(dpitch ? 'tilted' : 'glide', dpitch ? 4 / 3 : 1, [zoom, turn, tilt, i]);
      if (!dpitch && i % 15 === 14) judgeLine(last, [zoom, tilt, (i + 1) / 3], 'views');
      if (dpitch && down >= 1 && down <= 6) judgeLine(last, [zoom, -down, turn], 'low');
    }
  };
  for (const zoom of zooms) {
    for (const tilt of tilts) walk(zoom, 0, tilt, 540, Math.PI / 540, 0);
    for (let turn = 0; turn < 180; turn += 15) walk(zoom, turn, -14, 80, 0, Math.PI / 720); // up through the floor
  }
  m.fit(false);
  return { ...res, stray: some(res.stray) };
}

// Runs in the page: the same of the map at rest, at tilts just under the floor.
function restingLines(m, zooms, tilts) {
  const { look } = nearReader(m),
    res = { views: 0, held: 0, onCorner: 0, stray: /** @type {any[][]} */ ([]) },
    { newest, judgeLine } = newestDate(m, res);
  for (const zoom of zooms)
    for (const tilt of tilts)
      for (let turn = 0; turn < 360; turn += 3) {
        look(turn, tilt, zoom);
        m.redraw();
        judgeLine(newest(), [zoom, tilt, turn], 'views');
      }
  m.fit(false);
  return { ...res, stray: some(res.stray) };
}

// Runs in the page: the marks the box lies on, by name: `wide` with a little around each, else only well on it.
function marksAt(m, /** @type {{ x: number, y: number, w: number, h: number }} */ box, wide) {
  const on = (u) => {
    const w = u.crowd ? (wide ? u.reach + 1 : u.r) : u.r * 1.3 + (wide ? 1 : -1),
      h = u.crowd ? (wide ? u.reach + 1 : u.r / 2) : w;
    return box.x < u.x + w && u.x - w < box.x + box.w && box.y < u.y + h && u.y - h < box.y + box.h;
  };
  return m
    .marks()
    .filter(on)
    .map((u) => (u.crowd ? u.cell : u.id));
}

// Runs in the page: holds the map still until no copy is left fading, and tells what is wrong with their end.
function fadeEnds(m) {
  const FRAMES = 16; // of 16 ms: the fade takes 250
  const was = new Map(m.fading().map((o) => [o.text, o.alpha]));
  for (let i = 0; i < FRAMES && m.fading().length; i++) {
    m.redraw(16);
    for (const o of m.fading()) {
      if (!(o.alpha < was.get(o.text))) return [o.text, 'no fainter', o.alpha];
      was.set(o.text, o.alpha);
    }
  }
  return m.fading().length ? [m.fading()[0].text, 'still there'] : null;
}

// Runs in the page: judges one date that went as the map turned, against the copy of it that is left, into `res`.
// `was` is the date before, with its corner on the screen and the marks it lay on.
function judgeCopy(m, b, res, was, at) {
  const { l, corner, wide, tight } = was,
    now = m.screenOf(...l.anchor),
    copy = m.fading().find((o) => o.text === l.text),
    fit = (v, most) => Math.min(most, Math.max(0, v)),
    stand = now && {
      x: fit(l.box.x + now.x - b.left - corner.x, b.width - l.box.w),
      y: fit(l.box.y + now.y - b.top - corner.y, b.height - l.box.h),
      w: l.box.w,
      h: l.box.h,
    };
  if (copy) {
    res.left++;
    if (!stand || Math.hypot(copy.box.x - stand.x, copy.box.y - stand.y) > 1) res.astray.push([...at, l.text]);
    if (marksAt(m, copy.box, false).some((id) => !wide.includes(id))) res.onMarks.push([...at, l.text]);
  } else if (stand) {
    // none is left only where something is in its place
    const meets = (o) =>
      stand.x < o.box.x + o.box.w && o.box.x < stand.x + stand.w && stand.y < o.box.y + o.box.h && o.box.y < stand.y + stand.h;
    const taken = [...m.labels(), ...m.fading()].some(meets) || marksAt(m, stand, true).some((id) => !tight.includes(id));
    res[taken ? 'taken' : 'lost'].push([...at, l.text]);
  }
}

// Runs in the page: how many dates are shown beside a fading copy of their own, which are new where they stand, and of
// them, into `strong`, those seen more than a first step shows.
function newBeside(m, dates, res, at) {
  const NONE = 0.07, // the strength of a date in its first step
    old = new Set(m.fading().map((o) => o.text));
  for (const l of dates) {
    if (!old.has(l.text)) continue;
    res.anew++;
    if (l.alpha > NONE) res.strong.push([...at, l.text, +l.alpha.toFixed(2)]);
  }
}

// Runs in the page: with a note chosen, whose titles are said, the map is turned on and on, and no fading copy lies on
// another or on a title. The notes are taken from those furthest left, where the dates are.
function copiesApart(m, zooms, tilts) {
  const { look } = nearReader(m),
    meet = (p, q) => p.x < q.x + q.w && q.x < p.x + p.w && p.y < q.y + q.h && q.y < p.y + p.h,
    res = { frames: 0, two: 0, titled: 0, onCopy: /** @type {any[][]} */ ([]), onTitle: /** @type {any[][]} */ ([]) },
    b = /** @type {Element} */ (document.querySelector('.mem-c3-canvas')).getBoundingClientRect();
  // A plate is drawn even with no place free beside its mark, over what it must: with the mark out of the map, and where
  // dates, names and copies hold every nearby height (within 4 line steps) it could stand at.
  const lastResort = (t) => {
    const p = m.screenOf(...t.anchor),
      held = [...m.labels().filter((l) => l.role !== 'title'), ...m.fading()];
    const taken = (_, i) => {
      const box = { ...t.box, y: t.box.y + (i - 4) * 16 };
      return box.y < 2 || box.y + box.h > b.height - 2 || held.some((o) => meet(box, o.box));
    };
    return p.x < b.left || p.x > b.right || p.y < b.top || p.y > b.bottom || Array.from({ length: 9 }).every(taken);
  };
  const judge = (at) => {
    const copies = m.fading(),
      titles = m.labels().filter((l) => l.role === 'title' && !lastResort(l));
    if (!copies.length) return;
    res.frames++;
    if (copies.length > 1) res.two++;
    if (titles.length) res.titled++;
    copies.forEach((c, i) => {
      if (copies.slice(i + 1).some((o) => meet(c.box, o.box))) res.onCopy.push([...at, c.text]);
      if (titles.some((t) => meet(c.box, t.box))) res.onTitle.push([...at, c.text]);
    });
  };
  for (const zoom of zooms)
    for (const tilt of tilts)
      for (let turn = 0; turn < 360; turn += 30) {
        look(turn, tilt, zoom);
        const left = m.marks().filter((u) => u.x > 0 && u.y > 0);
        m.select(left.sort((p, q) => p.x - q.x)[turn / 30]?.id);
        m.redraw();
        for (let i = 0; i < 30; i++) {
          m.orbit(Math.PI / 90, 0);
          m.redraw(16);
          judge([zoom, tilt, turn, i]);
        }
        m.select(null);
      }
  m.fit(false);
  return { ...res, onCopy: some(res.onCopy), onTitle: some(res.onTitle) };
}

// Runs in the page: the map at rest is turned five degrees. A date that is not where it was is left behind as a copy that
// fades: it stands where the date did, by its floor, over no mark the date did not lie on, and it ends with the fade.
function leftCopies(m, zooms, tilts, most) {
  const { b, look, dates } = nearReader(m),
    list = () => /** @type {any[][]} */ ([]),
    res = { left: 0, anew: 0, strong: list(), taken: list(), lost: list(), astray: list(), onMarks: list(), stays: list() };
  const seen = (l) => {
    const p = m.screenOf(...l.anchor);
    return { l, corner: { x: p.x - b.left, y: p.y - b.top }, wide: marksAt(m, l.box, true), tight: marksAt(m, l.box, false) };
  };
  for (const zoom of zooms)
    for (const tilt of tilts)
      for (let turn = 0; turn < 360; turn += 5) {
        look(turn, tilt, zoom);
        const before = dates()
          .filter((l) => l.alpha >= 0.5)
          .map(seen);
        m.orbit(Math.PI / 36, 0);
        m.redraw(16);
        const now = new Map(dates().map((l) => [l.text, l]));
        newBeside(m, now.values(), res, [zoom, tilt, turn]);
        // gone, or come anew further off, at none
        const gone = before.filter(({ l }) => {
          const n = now.get(l.text);
          return !n || (n.alpha < 0.1 && Math.hypot(n.box.x - l.box.x, n.box.y - l.box.y) > most);
        });
        for (const was of gone) judgeCopy(m, b, res, was, [zoom, tilt, turn]);
        const wrong = fadeEnds(m);
        if (wrong) res.stays.push([zoom, tilt, turn, ...wrong]);
      }
  m.fit(false);
  return {
    left: res.left,
    anew: res.anew,
    strong: some(res.strong),
    taken: res.taken.length,
    lost: some(res.lost),
    astray: some(res.astray),
    onMarks: some(res.onMarks),
    stays: some(res.stays),
  };
}

// The newest date under the floor.
async function judgeUnder(h, tag, run) {
  const check = (what, ok, of) => h.check(`${tag}: ${what}`, ok, JSON.stringify(of));
  const o = await run(ownLines, UNDER_ZOOMS, UNDER_TILTS);
  console.log(`  ${tag}, under the floor: ${JSON.stringify(o)}`);
  check(
    'under the floor the newest date is no nearer to another line than to its own, turned or tilted',
    o.views >= UNDER_VIEWS && o.low >= UNDER_VIEWS && o.onCorner > 0 && o.stray[0] === 0,
    o,
  );
  const r = await run(restingLines, UNDER_ZOOMS, LOW_TILTS);
  console.log(`  ${tag}, at rest just under the floor: ${JSON.stringify(r)}`);
  check(
    'nor at rest, from 1 to 6 degrees under it',
    r.views >= UNDER_VIEWS && r.onCorner > 0 && r.stray[0] === 0 && r.held <= HELD_MOST,
    r,
  );
  check(
    'and it glides to its corner and back, without a jump',
    o.steps >= UNDER_STEPS && o.glide[0] <= GLIDE_MOST && o.tilted[0] <= GLIDE_MOST,
    o,
  );
  check('its plate coming in with it, partly seen on the way', o.part >= UNDER_STEPS, o.part);
}

// The copies of the dates that go.
async function judgeCopies(h, tag, run) {
  const check = (what, ok, of) => h.check(`${tag}: ${what}`, ok, JSON.stringify(of));
  const c = await run(leftCopies, COPY_ZOOMS, COPY_TILTS, JUMP_MOST);
  console.log(`  ${tag}, dates left behind: ${JSON.stringify(c)}`);
  check('a date that goes is left behind as a copy, unless something is in its place', c.left >= COPIES && c.lost[0] === 0, c);
  check('which is so for two in five of those that go at the most', c.taken <= TAKEN_MOST * (c.left + c.taken), c);
  check('the copy stands where the date stood, by its floor', c.astray[0] === 0, c.astray);
  check('over no mark the date did not lie on', c.onMarks[0] === 0, c.onMarks);
  check('and it grows fainter and is gone with the fade', c.stays[0] === 0, c.stays);
  check('a date that comes anew beside its copy begins at none', c.anew >= ANEW && c.strong[0] === 0, [c.anew, c.strong]);
  const a = await run(copiesApart, COPY_ZOOMS, COPY_TILTS);
  console.log(`  ${tag}, copies with a note chosen: ${JSON.stringify(a)}`);
  check('no copy lies on another', a.two >= CROWDED && a.onCopy[0] === 0, a);
  check('nor on a title', a.titled >= CROWDED && a.onTitle[0] === 0, a);
}

async function judge(h, tag, run) {
  const check = (what, ok, of) => h.check(`${tag}: ${what}`, ok, JSON.stringify(of));
  const s = await run(inSight, ZOOMS, TILTS);
  for (const [at, { room, dates }] of Object.entries(s.table))
    console.log(`  ${tag}, zoom and tilt ${at}: ${dates} dates, room for ${room}`);
  check('from the top to the bottom the dates read from the newest to the oldest', s.views === 360 && s.order[0] === 0, s.order);
  check('they stand in one column, none at another border', s.alone[0] === 0, s.alone);
  check('the newest is among them, but where that costs more than half of the others', s.bare[0] === 0, s.bare);
  const c = await run(atCorner, CORNER_ZOOMS, TILTS);
  console.log(`  ${tag}, the newest floor's corner in the map: ${c.judged} views judged, ${c.left} left out`);
  check("and wherever its floor's corner is in the map", c.judged >= CORNERS && c.lost[0] === 0, c);
  check('but in few views, where it would stand under most of the others', c.left <= LEFT_OUT, c);
  for (const tilt of TILTS) {
    const rows = Object.entries(s.table).flatMap(([at, row]) => (at.endsWith(' ' + tilt) ? [row] : [])),
      sum = (key) => rows.reduce((n, row) => n + row[key], 0);
    check(
      `at tilt ${tilt} they are the most there is room for, but for those a crowd leaves out`,
      sum('dates') >= LEAST[tilt] * sum('room'),
      [sum('dates'), sum('room')],
    );
  }
  check('no date lies on another, a name or a button, and all are whole in the map', s.over[0] + s.cut[0] === 0, [s.over, s.cut]);
  check("a date at the border stands on its own floor's line, none nearer to another's", s.stray[0] === 0, s.stray);
  const t = await run(smallSteps, ZOOMS, STEP_TILTS, JUMP_MOST);
  console.log(`  ${tag}, small steps: ${JSON.stringify(t)}`);
  check('in small steps too they read from the newest to the oldest', t.order[0] === 0, t.order);
  check('turned and zoomed in small steps no date jumps', t.steps >= STEPS && t.leaps[0] === 0, t);
  check(`and one comes anew further off ${RESTARTS} times at the most`, t.restarts[0] <= RESTARTS, t.restarts);
  check('but for a few steps at tilt -14, zoom 1.01 and 1.02, where the newest stands under older ones', t.low[0] <= LOW_ORDER, t.low);
}

Harness.main(async (h) => {
  const E = (x) => h.evaluate(x);
  const srv = await h.serve(h.build(), ['-example', 'studio', '-no-containers']);
  await h.browser({ ready: false });
  await onFixedDay(h);
  const M = `document.querySelector('.mem-c3')._mem3`;
  const run = (fn, ...args) =>
    E(
      `(() => { ${[floorEdges, nearReader, columnRoom, toLine, borderPlaces, some, stepJudge, newestDate, marksAt, fadeEnds, judgeCopy, newBeside].join(';')}; return (${fn})(${[M, ...args.map((a) => JSON.stringify(a))].join(', ')}); })()`,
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
  const only = Number(h.opts.only) || 0;
  for (const [w, t] of SIZES.filter(([v]) => !only || v === only)) {
    await h.viewport(w, t);
    for (const panels of (w < 900 ? ['none'] : ['open', 'closed']).filter((p) => !h.opts.panels || p === h.opts.panels)) {
      const tag = `${w}x${t}, panels ${panels}`;
      h.check(`${tag}: the map is shown`, await open(panels === 'closed'));
      await judge(h, tag, run);
      await judgeUnder(h, tag, run);
      await judgeCopies(h, tag, run);
    }
  }
  await checkFixedDay(h);
  h.check('no console error, exception or CSP violation on the page', h.problems.length === 0, JSON.stringify(h.problems.slice(0, 3)));
});
