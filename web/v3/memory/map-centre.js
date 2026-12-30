// Memory: where the map stands in its room, and how large. The room is the whole height of the map, less at the right
// what the reader lies over. At the distance of Fit the table's centre, which the camera turns about, is drawn at one
// point of the screen at every turn, and the picture has one size: the point and the size follow from the room, the data
// and the tilt alone. They are worked out from all that a whole turn shows at a tilt, the points of the table and the
// room its dates and names need beside them, on whichever side they stand. Of the page only one thing is read, and only
// for a map under 480 px: whether it is a phone held upright (onPhone). Sideways the point is that of the start view's
// tilt and stays; up and down it follows the tilt, with as much room over all of that as under it. A drag moves neither,
// and a zoom out neither. Zoomed in, the picture goes back to the camera's own size at the place Fit gives the table
// (slidOx), wholly so from NEAR_FIT of the fit's distance on.
// Two maps are too small for that, the box would be far smaller: a narrow one, under 480 px, and a room under 560 px
// beside the reader. There each view is put in the middle for itself, as it stands. A narrow map keeps the size Fit gave
// it on a phone held upright; on a desk it is drawn smaller in the views whose box and dates are wider than it.

import { KINDS } from './common.js';
import { DEFAULT_VIEW, PHONE_W, at, clamp, narrow, project, updateCam } from './map-camera.js';
import {
  DATE_GAP,
  LEAD,
  NAME_GAP,
  NAME_H,
  TWO_LINES,
  axisWidth,
  dateStep,
  dateTextWidth,
  levelWith,
  seenSide,
  slidOx,
} from './map-places.js';

const PAD = 28; // px left free all round, at the least 24 whatever the dates and names do
const EDGE = 24; // px inside the map a name is kept at the fit, where it would be pushed out of it
const NARROW_EDGE = 4; // the same for a narrow map, which has less room to give
// A narrow map writes fewer dates: its widest is reckoned this much narrower, between it being written and not.
const NARROW_SPARE = 13;
const dateGap = (S) => DATE_GAP - (narrow(S) ? NARROW_SPARE : 0);
// The names of a side come to the other one within a few degrees of turn: their room goes over more (sine of the turn),
// so the picture does not step with them.
const SOFT = 0.12;
// From this share of the fit's distance on, zoomed in, nothing is moved to the middle and no name is kept off the map's
// border; between it and the fit, in part.
const NEAR_FIT = 0.8;
const LEAST = 0.95, // of the camera's own size: the most a view put in the middle for itself is drawn at
  TURNS = 36, // the turns that stand for a whole one
  TILT_STEP = 0.1, // rad between the tilts they are looked at, counted from the start view's
  TILTS = [-0.25, 1.5], // as far as the hand tilts
  GUESS = 0.85, // about the size of a fitted picture
  ABOVE = [0.55, 1], // the tilts over which a map placed view by view comes to keep room for names that go out
  ABOVE_ROOM = 0.07; // of its size

/** @typedef {{ ox: number, oy: number, size: number }} Place  where the table's centre is drawn, px right of and under
 * the map's middle, and the size of the picture beside the camera's own */
/** @typedef {{ G: unknown, h: number, dist: number, thin: boolean, all: Map<number, number[][]>,
 *   fit: Map<string, any> }} Around
 * what a whole turn shows at a tilt, and how that fits a room */

const smooth = (t) => {
  const c = clamp(t, 0, 1);
  return c * c * (3 - 2 * c);
};
// How cramped the room beside the reader is: wholly up to 512 px, not from 560 px on, and not with nothing over the map.
const cramped = (S, room) => smooth((560 - room.w) / 48) * smooth((S.w - room.w) / 120);
const mix = (a, b, share) => a + (b - a) * share;
/** @type {(a: Place, b: Place, share: number) => Place} */
const between = (a, b, share) => ({ ox: mix(a.ox, b.ox, share), oy: mix(a.oy, b.oy, share), size: mix(a.size, b.size, share) });

// What has to be in the room, each a point seen from the camera (px from the point the camera looks at) with what
// stands about it (px): left and right, up and down.
function thing(S, out, x, y, z, l = 0, r = 0, t = 0, b = 0) {
  if (!project(S, x, y, z)) return;
  out.push([S.out[0] - S.w / 2, S.out[1] - S.h / 2, l, r, t, b]);
}

// The dates stand left of the box, each beside a corner of its floor, and each floor that is dated as the map is seen is
// reckoned as wide as its date is: one the step leaves out may be wider than all that are written. The date of the lowest
// floor also keeps off a strip before the box, as far as that is at its height.
function datesOf(S, G, out, strips) {
  const gap = dateGap(S),
    tops = G.bands.map((b) => (project(S, G.x0, b.y, G.zF) ? S.out[1] : null)),
    named = dateStep(G, tops, 0);
  let low = 0;
  G.bands.forEach((b, i) => {
    const w = (b.now ? DATE_GAP : gap) + dateTextWidth(S, b);
    if (!b.now && i <= (G.bands.length - 1) >> 1) low = Math.max(low, w);
    if (named(i)) for (const x of [G.x0, G.x1]) for (const z of [G.zB, G.zF]) thing(S, out, x, b.y, z, -w, 0, -NAME_H / 2, NAME_H / 2);
  });
  for (const [x, z, edge, part] of strips) {
    if (!project(S, x, G.bands[0].y, edge)) continue;
    const at = S.out[1];
    if (!project(S, x, G.yF, z)) continue;
    const near = part * smooth(2 - Math.abs(S.out[1] - at) / NAME_H);
    out.push([S.out[0] - S.w / 2, S.out[1] - S.h / 2, -low * near, 0, (-NAME_H / 2) * near, (NAME_H / 2) * near]);
  }
}

// The names along one edge of the floor, `part` of the way out to where they stand: each beside the point of the floor it
// names and level with its row, as they are laid (layNames), before any makes way for another.
function namesOf(S, G, out, { guess, flat }, part, texts, pointOf) {
  const side = part ? seenSide(S, G, texts.length, pointOf) : null;
  if (!side) return;
  const { e, n } = side,
    ends = side.ends.map((p) => p && [guess * p[0], guess * p[1]]),
    a = ends[0],
    b = ends[ends.length - 1],
    long = a && b ? Math.hypot(b[0] - a[0], b[1] - a[1]) : 0,
    pitch = long / (texts.length - 1),
    slope = Math.abs(e[1]),
    widths = texts.map((text) => axisWidth(S, text)),
    wide = widths.reduce((s, w) => s + w, 0) / widths.length,
    // where they are closer than they are wide on an edge that lies nearly level, every other one stands further out
    // (their room grows over more of a turn than the names take to move, so the picture does not step with them)
    second = long ? smooth((wide / pitch - 0.9) / 0.6) * smooth((2 * TWO_LINES - slope) / TWO_LINES) * (NAME_H + 10) * (1 - flat) : 0;
  const laid = texts.map((text, i) => {
    const end = side.ends[i],
      inner = end && at(S, ...pointOf(i, 0.9));
    if (!inner) return null;
    const w = widths[i],
      off = NAME_GAP + (Math.abs(n[0]) * w + Math.abs(n[1]) * NAME_H) / 2,
      slide = levelWith({ ends, e, n }, i, [end[0] - inner[0], end[1] - inner[1]], w, off, 0),
      cx = n[0] * (off + (i % 2) * second) + e[0] * slide,
      cy = n[1] * (off + (i % 2) * second) + e[1] * slide;
    return { end, w, cx, cy };
  });
  if (flat) pushedOut(laid, flat);
  for (const l of laid)
    if (l)
      out.push([
        l.end[0] - S.w / 2,
        l.end[1] - S.h / 2,
        part * (l.cx - l.w / 2),
        part * (l.cx + l.w / 2),
        part * (l.cy - NAME_H / 2),
        part * (l.cy + NAME_H / 2),
      ]);
}

// On a floor seen edge-on the outermost name and the next lie on each other, and the outermost is pushed out by what
// they share (layNames). `flat` is how much the floor is seen so.
function pushedOut(laid, flat) {
  const last = laid.length - 1;
  for (const [a, b] of [
    [laid[0], laid[1]],
    [laid[last], laid[last - 1]],
  ]) {
    if (!a || !b) continue;
    const apart = a.end[0] + a.cx - (b.end[0] + b.cx),
      // which way is out goes over from one side to the other where the two ends stand above each other
      way = clamp((a.end[0] - b.end[0]) / NAME_H, -1, 1);
    a.cx += flat * way * Math.max(0, (a.w + b.w) / 2 - Math.abs(apart));
  }
}

// The box, the strips the column names stand on, the dates and the names, as seen from the camera as it stands.
function things(S, G, guess) {
  const out = [],
    strips = /** @type {number[][]} */ ([]);
  for (const x of [G.x0, G.x1])
    for (const z of [G.zB, G.zF]) {
      thing(S, out, x, G.yF, z);
      thing(S, out, x, G.yTop, z);
    }
  const sx = Math.sin(S.cam.yaw + LEAD),
    cz = Math.cos(S.cam.yaw + LEAD),
    // seen from the height of the floor, the edge that runs into the depth is not named (layNames); its room goes
    // over more of a turn and a tilt than the names take to go, so the picture does not step with them
    // a narrow map moves sideways by all the names lose, so there it goes over half as much again
    flat = 1 - smooth((Math.abs(S.V.py - G.yF) / S.cam.dist - 0.05) / (narrow(S) ? 0.22 : 0.15)),
    named = (deep) => 1 - flat * smooth((Math.abs(deep) - 0.75) / 0.17),
    rowZ = (r) => G.zF - (r + 0.5) * G.RD,
    colX = (c) => G.x0 + G.colX[c] + G.colW[c] / 2;
  for (const side of [-1, 1]) {
    const x = side < 0 ? G.x0 : G.x1,
      z = side < 0 ? G.zB : G.zF,
      rows = smooth(0.5 + (side * sx) / (2 * SOFT)),
      columns = smooth(0.5 + (side * cz) / (2 * SOFT));
    namesOf(
      S,
      G,
      out,
      { guess, flat },
      rows * named(Math.cos(S.cam.yaw)),
      G.rows.map((r) => r.label),
      (r, far = 1) => [x * far, G.yF, rowZ(r)],
    );
    namesOf(
      S,
      G,
      out,
      { guess, flat },
      columns * named(Math.sin(S.cam.yaw)),
      KINDS.map((k) => k.label),
      (c, far = 1) => [colX(c), G.yF, z * far],
    );
    if (columns) for (const end of [G.x0, G.x1]) strips.push([end, z + side * G.HDR * columns, z, columns]);
  }
  for (const [x, z] of strips) thing(S, out, x, G.yF, z);
  datesOf(S, G, out, strips);
  return out;
}

// The least and the most of them along one axis (0 across, 1 down) at a size, and the ones that reach there.
function span(all, axis, size) {
  let lo = Infinity,
    hi = -Infinity,
    first = all[0],
    last = all[0];
  for (const p of all) {
    const a = size * p[axis] + p[2 + 2 * axis],
      b = size * p[axis] + p[3 + 2 * axis];
    if (a < lo) [lo, first] = [a, p];
    if (b > hi) [hi, last] = [b, p];
  }
  return { lo, hi, first, last };
}

// The largest size at which they fit into `room` px along one axis. The places grow with it, what stands about them does
// not: the width is the longest of many straight lines of the size, so from a large size each step goes down the line
// that is longest there, and a few steps reach it.
function fitsIn(all, axis, room) {
  let size = 20;
  for (let i = 0; i < 12; i++) {
    const { first, last } = span(all, axis, size),
      grows = last[axis] - first[axis];
    if (grows <= 0) break;
    const next = Math.max(0.05, (room - last[3 + 2 * axis] + first[2 + 2 * axis]) / grows);
    if (next >= size - 1e-9) break;
    size = next;
  }
  return size;
}

// What is seen from `yaw` and `pitch` at the distance of the fit, about the point the camera looks at. Whether the
// names along an edge are crowded depends on the size they are seen at: `guess` is about that.
function seenFrom(S, G, yaw, pitch, guess = GUESS) {
  Object.assign(S.cam, { yaw, pitch, dist: S.fitDist, tx: 0, ty: 0, tz: 0 });
  updateCam(S);
  return things(S, G, guess);
}
const sizeOf = (all, room) => Math.min(fitsIn(all, 0, room.w - 2 * PAD), fitsIn(all, 1, room.h - 2 * PAD));
const roomOf = (S, lies) => ({ w: Math.max(3 * PAD, S.w - lies), h: Math.max(3 * PAD, S.h) });

// What a whole turn shows at the i-th tilt from the start view's, kept for this table in a map of this height.
function around(S, G, i) {
  let kept = S.around;
  if (kept?.G !== G || kept.h !== S.h || kept.dist !== S.fitDist || kept.thin !== narrow(S))
    kept = S.around = { G, h: S.h, dist: S.fitDist, thin: narrow(S), all: new Map(), fit: new Map() };
  let all = kept.all.get(i);
  if (!all) {
    S.turnsSeen++;
    const cam = { ...S.cam },
      { ox, oy } = S,
      pitch = clamp(DEFAULT_VIEW.pitch + i * TILT_STEP, TILTS[0], TILTS[1]);
    Object.assign(S, { ox: 0, oy: 0 });
    all = [];
    for (let k = 0; k < TURNS; k++) all.push(...seenFrom(S, G, DEFAULT_VIEW.yaw + (k * 2 * Math.PI) / TURNS, pitch));
    kept.all.set(i, all);
    Object.assign(S.cam, cam);
    Object.assign(S, { ox, oy });
  }
  return all;
}

// The largest size at which all of them stay `left` px at the most left of the point and `right` px right of it.
function fitsBeside(all, left, right) {
  let size = 20;
  for (const [x, , l, r] of all) {
    if (x < 0) size = Math.min(size, (left + l) / -x);
    if (x > 0) size = Math.min(size, (right - r) / x);
  }
  return Math.max(0.05, size);
}

// What was worked out before for the table and map that are kept, by `key`, else what `work` tells now.
function keptFit(S, key, work) {
  const { fit } = S.around;
  let known = fit.get(key);
  if (known === undefined) {
    if (fit.size > 200) fit.clear();
    fit.set(key, (known = work()));
  }
  return known;
}

// The place in a room `lies` px narrower than the map that does for every turn. Sideways the point stands where the
// start view's tilt has all of a turn in the middle; at another tilt the size keeps all of it inside from there.
function steadyPlace(S, G, lies, pitch) {
  const room = roomOf(S, lies),
    level = around(S, G, 0),
    ox = keptFit(S, `x ${S.w} ${lies}`, () => {
      const whole = span(level, 0, sizeOf(level, room));
      return (S.w - lies - S.w - whole.lo - whole.hi) / 2;
    }),
    node = (i) => {
      const all = around(S, G, i);
      return keptFit(S, `${i} ${S.w} ${lies}`, () => {
        const size = Math.min(fitsBeside(all, S.w / 2 + ox - PAD, S.w - lies - S.w / 2 - ox - PAD), fitsIn(all, 1, room.h - 2 * PAD)),
          down = span(all, 1, size);
        return { size, oy: -(down.lo + down.hi) / 2 };
      });
    },
    at = (pitch - DEFAULT_VIEW.pitch) / TILT_STEP,
    i = Math.floor(at),
    low = node(i),
    high = at > i ? node(i + 1) : low;
  return { ox, oy: mix(low.oy, high.oy, at - i), size: mix(low.size, high.size, at - i) };
}

// A narrow map's ox on the way from where its dates put it to the middle, stopped where a date or a name would leave.
function toward(from, middle, across, S, lies) {
  const least = NARROW_EDGE - S.w / 2 - across.lo,
    most = S.w - lies - NARROW_EDGE - S.w / 2 - across.hi;
  return middle > from ? Math.min(middle, Math.max(from, most)) : Math.max(middle, Math.min(from, least));
}

// Of all that is seen, the box of the table, the strips before it and the dates left of it, without which they would
// stand on the box: what reaches no further right than the point it is at. A name makes its own way into the map.
const solid = (all) => all.filter((p) => !p[3]);
// The largest of the camera's own size, 1 at the most, at which all of them are inside a narrow map's room sideways.
const within = (all, room) => Math.min(1, fitsIn(all, 0, room.w - 2 * NARROW_EDGE));
// `ox` held where they are inside the room at both sides.
const inside = (ox, across, S, lies) => clamp(ox, NARROW_EDGE - S.w / 2 - across.lo, S.w - lies - NARROW_EDGE - S.w / 2 - across.hi);

// Is it the map of a phone held upright, as the panels tell one? A desk's map is not, however narrow a panel drags it.
const onPhone = (S) => S.w < PHONE_W && !!window.matchMedia?.('(max-width: 600px) and (orientation: portrait)').matches;

// How far a view this steep is one from above (0 to 1): the picture then grows smaller, but not on a phone.
const fromAbove = (S, desk, pitch) => (S.w < PHONE_W && !desk ? 0 : smooth((pitch - ABOVE[0]) / (ABOVE[1] - ABOVE[0])));

// The place that puts this view, as it stands, in the middle. A map that is narrow and taller than wide, as on a phone,
// keeps the size Fit gave it, and moves sideways only as far as its names allow; a desk's keeps its box, strips and
// dates inside, and where a view has them wider than its room at that size it is drawn as much smaller there.
function viewPlace(S, G, lies) {
  const cam = { ...S.cam },
    thin = narrow(S);
  const kept = thin ? slidOx(S, G, S.fitDist) : 0;
  Object.assign(S, { ox: 0, oy: 0 });
  const room = roomOf(S, lies),
    // one rule at every width a panel may drag it to
    desk = thin && !onPhone(S),
    // seen from above the marks reach over the floor's edges and the names go out past them: the picture grows smaller
    above = fromAbove(S, desk, cam.pitch),
    all = seenFrom(S, G, cam.yaw, cam.pitch, thin ? 1 : LEAST),
    own = thin ? 1 : Math.min(LEAST, sizeOf(all, room)),
    box = desk ? solid(all) : all,
    size = (desk ? within(box, room) : own) * (1 - ABOVE_ROOM * above),
    across = span(all, 0, size),
    down = span(all, 1, size),
    middle = (S.w - lies - S.w - across.lo - across.hi) / 2;
  Object.assign(S.cam, cam);
  const ox = thin ? toward(kept, middle, across, S, lies) : middle;
  return { ox: desk ? inside(ox, span(box, 0, size), S, lies) : ox, oy: -(down.lo + down.hi) / 2, size };
}

// How much of the place in a room `lies` px narrower than the map follows the view (0 to 1).
const byView = (S, lies) => (narrow(S) ? 1 : cramped(S, roomOf(S, lies)));

function placeIn(S, G, lies) {
  const share = byView(S, lies),
    steady = share < 1 ? steadyPlace(S, G, lies, S.cam.pitch) : null,
    view = share > 0 ? viewPlace(S, G, lies) : null;
  return steady && view ? between(steady, view, share) : /** @type {Place} */ (steady || view);
}

// The place for the room as it stands. While the room glides, it is the places of the two ends, mixed by how far the
// glide has come; one that takes over starts at the place last drawn, and how far that is from its end's place goes on
// the way, whatever the turn, the tilt and the data do meanwhile.
function placeNow(S, G) {
  if (!S.glide) return placeIn(S, G, S.lies);
  const to = placeIn(S, G, S.cover),
    off = (/** @type {Place} */ from) => ({ ox: from.ox - to.ox, oy: from.oy - to.oy, size: from.size - to.size });
  if (S.from) {
    S.off = off(S.from);
    S.from = null;
  }
  const by = S.off ?? off(placeIn(S, G, S.liesFrom)),
    left = 1 - S.way;
  return { ox: to.ox + by.ox * left, oy: to.oy + by.oy * left, size: to.size + by.size * left };
}

// The left and the right, px in the map, of what a whole turn reaches at the start tilt about the middle of the room, at
// the place `fixed`: a name gone out past marks is held between them, or the turn would reach further at one side than
// at the other. None where each view is placed for itself; where it is in part, they widen with that part.
function turnReach(S, G, { ox, size }) {
  const share = byView(S, S.lies);
  if (share >= 1) return null;
  const { lo, hi } = span(around(S, G, 0), 0, size),
    middle = (S.w - S.lies) / 2,
    point = S.w / 2 + ox,
    half = Math.min(middle - point - lo, point + hi - middle) + share * S.w;
  return [middle - half, middle + half];
}

/**
 * Puts the map where it stands for this view, before a frame: S.ox, S.oy, S.size and, for the names, S.edge and S.reach.
 * From the fit's distance out they are placeNow(), closer in they go over to the camera's own size at the place Fit gives
 * the table.
 */
export function place(S) {
  S.size = 1; // both places are reckoned at the camera's own size
  const share = smooth((S.cam.dist / S.fitDist - NEAR_FIT) / (1 - NEAR_FIT)),
    // fully closed in, nothing is worked out over a turn: the picture is at the camera's own size
    fixed = share ? placeNow(S, S.geo) : null,
    own = { ox: slidOx(S, S.geo, S.fitDist), oy: S.fitOy, size: 1 };
  S.last = fixed;
  Object.assign(S, fixed ? between(own, fixed, share) : own);
  S.edge = narrow(S) ? 0 : EDGE * share;
  S.reach = fixed && turnReach(S, S.geo, fixed);
  updateCam(S);
}

const GLIDE_MS = 380; // as long as Fit takes

/**
 * What lies over the map changed, or its edge was taken or let go: `hand` says the hand drags it. The room follows the
 * hand at once, else as Fit moves, and at once for who wants no motion.
 */
export function glide(S, hand, frame) {
  const took = S.glide || S.hand;
  cancelAnimationFrame(S.glide);
  S.glide = 0;
  if (hand) {
    S.hand = true;
    S.lies = S.cover;
    return;
  }
  Object.assign(S, { hand: false, from: took ? S.last : null, off: null, way: 0 });
  const from = (S.liesFrom = S.lies),
    still = !S.set || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  if (still) {
    S.lies = S.cover;
    return;
  }
  const t0 = performance.now();
  const step = (now) => {
    const p = clamp((now - t0) / GLIDE_MS, 0, 1);
    S.way = 1 - (1 - p) ** 3;
    S.lies = p < 1 ? from + (S.cover - from) * S.way : S.cover;
    S.glide = p < 1 ? requestAnimationFrame(step) : 0;
    frame();
  };
  S.glide = requestAnimationFrame(step);
}
