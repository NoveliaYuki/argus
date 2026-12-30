// Memory: where the dates and the names of the map stand.
// The dates: left of the box, each level with the corner of its own floor that is furthest left as seen. Closer than the fit,
// where that is out of the map, on the line of the floor where it meets the map's left side (map-border.js): one column that
// reads from the newest at the top to the oldest (columnOf). The names of the kinds and the shelves: beside two edges of the
// floor, each at the end of its own row or column and level with it.
// Every place, and how much of each is seen as the map moves, is one continuous function of the view, so in a turn, a
// tilt or a zoom all of them move with the box; a name is pushed on along its edge by what stands in its way. Four
// things are remembered: the corner the dates stand at and the one the last frame showed (dateCorner), the one where the
// newest stands alone (innerDate) and the order of their column (takeOrder). At rest none stays half faded: map-draw.js
// sees to that. Both are laid by the same code for a frame and for Fit, so Fit leaves exactly the room they take.

import { KINDS } from './common.js';
import { DEFAULT_VIEW, PHONE_W, at, clamp, narrow, project, updateCam } from './map-camera.js';
import { metAtLeft } from './map-border.js';

const NARROW_SPILL = 48; // turned on a narrow map, the far side of the box may run this far out so that its dates stay off it
export const DATE_GAP = 8; // px from the box to a date
const OWN_GLIDE = 36; // px another floor's line is farther than a date's own as the date begins to glide to its corner
const OWN_TILT = 0.1; // rad over the floor from which that eases in, whole at the floor's level and under it
const OWN_WAY = [0, 0.25, 0.5, 0.75, 0.875, 1]; // the places on the way to the corner that are looked at
const AXIS_PX = 11.5,
  DATE_PX = 11; // every name of a kind or a shelf has one size
export const NAME_H = 14; // the height of a date or a name: close floors and rows are all named
// Where another side of the box or a wider floor reaches further out than the dates' own corners and the strips do,
// there is no side to stand at: a date fades out while that comes out by OVER_FADE of the map's height, pushed out
// with it (by less where the corners' line leans, see LEAN_PX).
const OVER_FADE = 0.015,
  UNDER_FADE = 6;
// The floors' corners lie on one line. Where it leans, as from high up, a date is this many px off its corner's height,
// away from the wider floors, so that it stays nearest to its own.
// There one that the strips push further out than STRIP_PX would come nearer to the next floor's corner: it fades out.
const LEAN_PX = 6.5,
  STRIP_PX = 4,
  LINE_PX = 8; // and so does one that the line itself, nearly level, pushes further out than this
// The names that run into the depth stand on the right until the table is turned LEAD past a side-on look: before
// the dates come to the near end of the left side. A name cannot go from one side to the other, nor a date from one
// corner to the next, without crossing the box or passing other floors: it fades out before the change and in after it
// (sine of the turn: nothing within GONE, whole past WHOLE).
export const LEAD = 0.36;
const GONE = 0.01,
  WHOLE = 0.04,
  ASIDE = 0.04; // and the dates make way for the names of a side this much before it is named
// The dates stay at their corner until another is this much further left (a sine): there they have faded out, and BETWEEN
// on they come in at the other one. So two corners as far left as each other never take turns.
const KEEP = 0.04,
  BETWEEN = 0.02;
/** The least of a name the view has to tell for it to stand whole when the map rests; under it the name is away. */
export const KEPT = 0.1;
const INNER_FADE = 40; // px the newest date's corner is out of the map for the date to stand wholly at another
const NEAR_FROM = 0.05, // the share the map is closer than the fit from which on the dates stand in the column wholly
  CORNER_OUT = 40; // px a floor's corner is out of the map for its date to stand wholly on the line of the floor
const STEP_FADE = 0.25; // px of room for each floor of a step, over which a date fades that has no room with the next step
// The start view of a wide map is just at the turn where two corners are equally far left, and the names of the shelves
// leave the dates no room at the nearer one. So in the start view all dates stand at the further one, counted HOLD more
// ahead (a sine), beside whatever of the box reaches out there: whole within START of it, no longer past START_END. The
// view from straight behind is the same (atStart).
const HOLD = 0.17,
  START = 0.02,
  START_END = 0.092;
export const NAME_GAP = 5; // px from an edge of the floor to its names
const ORDER_PX = 2; // two names on two lines stand this much apart along the edge at least, in the order of their rows
export const TWO_LINES = 0.2; // the slope of a crowded edge (its sine) under which its names stand on two lines
const OUT_FROM = 0.1; // the names of a side may grow fewer from the fit's distance on, wholly this share further out
const NEAREST = 2; // px: a name this much nearer to its own row than to any other is wholly seen, one at a draw is away
const ALONG = 0.7; // a row that ends out of the map is named at the border it meets at 45 degrees or more
const GRAZE = 8; // px two names may share for the later one to step aside, not to be left out

/** The width of a text in a font, measured once. */
export function textWidth(S, font, text) {
  let known = S.widths.get(font);
  if (!known) S.widths.set(font, (known = new Map()));
  let w = known.get(text);
  if (w === undefined) {
    S.ctx.font = font;
    w = S.ctx.measureText(text).width;
    if (known.size > 2000) known.clear();
    known.set(text, w);
  }
  return w;
}
/** Do two rectangles meet? */
export const meets = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
/** Does the rectangle meet a line? */
export const hits = (list, box) => list.some((b) => meets(box, b));
/** The font of the dates and the names. */
const face = (S) => (S.pal ? S.pal.font : getComputedStyle(S.root).fontFamily || 'sans-serif');
/** the two edges of the floor that are named, and how much of their names is seen */
export function namedEdges(S, G) {
  const sx = Math.sin(S.cam.yaw + LEAD),
    cz = Math.cos(S.cam.yaw + LEAD),
    seen = (v) => clamp((Math.abs(v) - GONE) / (WHOLE - GONE), 0, 1);
  return { x: sx < 0 ? G.x0 : G.x1, rows: seen(sx), z: cz > 0 ? G.zF : G.zB, out: cz > 0 ? 1 : -1, columns: seen(cz) };
}
// The floor whose date is always among them: today's, else the newest.
function mainFloor(G) {
  const now = G.bands.findIndex((b) => b.now);
  return now >= 0 ? now : G.bands.findLastIndex((b) => !b.apart);
}
// How near this view is to the start view, or to the one from straight behind it, which shows the same box (0 to 1): in
// its turn and tilt, and not zoomed in from the distance `dist` of the fit.
function atStart(S, dist) {
  const turn = Math.asin(Math.sin(S.cam.yaw - DEFAULT_VIEW.yaw)),
    closer = Math.log(dist / S.cam.dist) / 2,
    off = Math.max(Math.abs(turn), Math.abs(S.cam.pitch - DEFAULT_VIEW.pitch), closer);
  return 1 - clamp((off - START) / (START_END - START), 0, 1);
}
// The corner k of the floor at the height y as seen, or null: counted round from the far one on the left.
function floorCorner(S, G, y, k) {
  const x = k === 1 || k === 2 ? G.x1 : G.x0,
    z = k > 1 ? G.zF : G.zB;
  return project(S, x, y, z) ? { x, y, z, p: [S.out[0], S.out[1]], k: S.out[2] } : null;
}
// How far the corner c is ahead of the others of its floor to the left (as the sine of the turn that would make them
// level). The further one of two counts as `hold` more ahead than it is.
function cornerLead(S, G, c, hold) {
  let ahead = 1;
  for (let i = 0; i < 4; i++) {
    const o = floorCorner(S, G, c.y, i);
    if (!o || (o.x === c.x && o.z === c.z)) continue;
    const lead = (o.p[0] - c.p[0]) / (Math.min(c.k, o.k) * Math.hypot(o.x - c.x, o.z - c.z));
    ahead = Math.min(ahead, lead + (c.k < o.k ? hold : -hold));
  }
  return ahead;
}
// How much of the dates at a corner is seen (0 to 1) that is `lead` ahead: none at `from`. As the start view is left the
// hold on its corner goes too, so the lead changes so much faster there and counts for less. In the start view itself
// they are whole however near the change is.
function dateSeen(lead, from, start) {
  if (start === 1) return 1;
  const faster = 1 + (Math.min(1, 4 * start * (1 - start)) * HOLD) / (START_END - START);
  return clamp(Math.max((lead - from) / ((WHOLE - GONE) * faster), 20 * start - 19), 0, 1);
}
// Is the corner k of the floor at the height y in the map?
function cornerInMap(S, G, y, k) {
  const c = floorCorner(S, G, y, k);
  return !!c && c.p[0] >= 0 && c.p[0] <= S.w && c.p[1] >= 0 && c.p[1] <= S.h;
}
// How far ahead each corner of the main floor is.
function cornerLeads(S, G, start) {
  const { y } = G.bands[mainFloor(G)];
  return [0, 1, 2, 3].map((k) => {
    const c = floorCorner(S, G, y, k);
    return c ? cornerLead(S, G, c, HOLD * start) : -Infinity;
  });
}
// How much of the dates is still seen at the corner they stood at: none once another is KEEP further left, nor at rest where
// only that other has the main floor's in the map, or closer than the fit any floor's.
function stillSeen(S, G, start, leads, best, { held, rest }) {
  if (start === 1 || !(leads[held.k] > -KEEP)) return 0;
  const floors = S.cam.dist < S.fitDist * 0.98 ? G.bands : [G.bands[mainFloor(G)]],
    inMap = (k) => floors.some(({ y }) => cornerInMap(S, G, y, k));
  if (rest && !inMap(held.k) && inMap(best)) return 0;
  return dateSeen(leads[held.k], -KEEP, start);
}
// The corner `k` the dates stand at, all at the same one of their floors, and how much of them is seen: `held.k`, where
// they stood, else the one furthest left of the main floor. At rest they are whole at one of the two; in a moving map
// one frame at least shows none between them.
function dateCorner(S, G, start, env) {
  const { held, rest } = env,
    leads = cornerLeads(S, G, start),
    best = leads.indexOf(Math.max(...leads));
  const still = stillSeen(S, G, start, leads, best, env),
    stays = still > (rest ? KEPT : 0),
    k = stays ? held.k : best;
  let seen = still;
  if (!stays) seen = rest ? 1 : dateSeen(leads[best], KEEP + BETWEEN, start);
  if (seen === 1) held.k = k;
  if (!rest && held.shown >= 0 && held.shown !== k) seen = 0;
  held.shown = seen ? k : -1;
  return { k, seen, leads };
}
// The same for Fit, which looks at one view alone: the one furthest left.
function firstCorner(S, G, start) {
  const leads = cornerLeads(S, G, start),
    lead = Math.max(...leads);
  return { k: leads.indexOf(lead), seen: dateSeen(lead, GONE, start), leads };
}
// How far out to the left the box reaches between the screen heights y0 and y1, or null.
function boxReach(edges, y0, y1) {
  let best = Infinity;
  for (const [[ax, ay], [bx, by]] of edges) {
    const lo = Math.max(y0, Math.min(ay, by)),
      hi = Math.min(y1, Math.max(ay, by));
    if (lo > hi) continue;
    const slope = ay === by ? 0 : (bx - ax) / (by - ay),
      x = ay === by ? Math.min(ax, bx) : Math.min(ax + slope * (lo - ay), ax + slope * (hi - ay));
    if (x < best) best = x;
  }
  return best < Infinity ? best : null;
}
// the outline of the strips before the box, as seen
function stripEdges(S, G) {
  const strip = [
    [G.x0, G.zF],
    [G.x0, G.zF + G.HDR],
    [G.x1, G.zF + G.HDR],
    [G.x1, G.zF],
  ].map(([x, z]) => at(S, x, G.yF, z));
  return strip
    .slice(1)
    .map((q, i) => [strip[i], q])
    .filter(([p, q]) => p && q);
}
// the twelve edges of the box, as seen
function boxEdges(S, G) {
  const c = [],
    edges = [];
  for (let i = 0; i < 8; i++) c.push(at(S, i & 1 ? G.x1 : G.x0, i & 2 ? G.yTop : G.yF, i & 4 ? G.zF : G.zB));
  for (let i = 0; i < 8; i++) for (const bit of [1, 2, 4]) if (!(i & bit) && c[i] && c[i | bit]) edges.push([c[i], c[i | bit]]);
  return edges;
}
/**
 * How far right of the map's middle the table stands in this view: where Fit put it, moved just as far as its dates
 * need when a turn has left them less room on the left than the start view has, and no further than the table keeps
 * its room on the right (on a narrow map, all but NARROW_SPILL of it). Measured at the distance of the fit, `d`: a
 * zoom draws the table larger or smaller where it stands. At the start view it is where Fit measured it.
 */
export function slidOx(S, G, d) {
  const now = { ...S.cam };
  S.cam.dist = d;
  S.ox = S.fitOx;
  const need = () => {
    updateCam(S);
    let l = Infinity,
      r = -Infinity;
    for (let i = 0; i < 8; i++) {
      const q = at(S, i & 1 ? G.x1 : G.x0, i & 2 ? G.yTop : G.yF, i & 4 ? G.zF : G.zB);
      if (q) {
        l = Math.min(l, q[0]);
        r = Math.max(r, q[0]);
      }
    }
    return Math.max(0, Math.min(widestDate(S, G) + DATE_GAP + 4 - l, S.w - 2 + (narrow(S) ? NARROW_SPILL : 0) - r));
  };
  const here = need();
  S.cam.yaw = DEFAULT_VIEW.yaw;
  S.cam.pitch = DEFAULT_VIEW.pitch;
  const atStart = need();
  Object.assign(S.cam, now);
  updateCam(S);
  return S.fitOx + Math.max(0, here - atStart) * Math.min(1, d / now.dist);
}
// The least distance on the screen between two dates that follow each other when every `step`-th floor is named.
// Only the floors whose date would lie in the map count: `tops` holds the upper edge of each, or null.
function dateRoom(G, tops, step) {
  const anchor = mainFloor(G);
  let least = Infinity,
    last = NaN;
  for (let i = anchor % step; i < tops.length; i += step) {
    if (G.bands[i].apart || tops[i] === null) continue;
    if (Math.abs(tops[i] - last) < least) least = Math.abs(tops[i] - last);
    last = tops[i];
  }
  return least;
}
/**
 * One step for all the dated floors that are named: every floor where they are seen a date's height apart, else
 * every second, third ... one, counted from the main floor, so it is always among them. Tells how much of the date of
 * floor i is seen (0 to 1): one that the step before or after leaves out is faint before that step comes.
 */
export function dateStep(G, tops, start) {
  const anchor = mainFloor(G);
  let step = 1,
    before = NAME_H,
    room = dateRoom(G, tops, 1);
  while (step < tops.length && room < NAME_H) {
    before = room;
    room = dateRoom(G, tops, ++step);
  }
  const fade = STEP_FADE * step,
    more = start === 1 ? 1 : Math.min(1, (room - NAME_H) / fade),
    fewer = step === 1 || start === 1 ? 1 : Math.min(1, (NAME_H - before) / fade);
  return (i) => {
    const off = Math.abs(i - anchor);
    if (G.bands[i].apart) return 1;
    if (off % step) return 0;
    return Math.min(off % (step + 1) ? more : 1, step > 1 && off % (step - 1) ? fewer : 1);
  };
}
// How far under the height of their corners the dates stand, by the line those lie on.
function dateLean(/** @type {any[][]} */ [line]) {
  if (!line) return 0;
  const [a, b] = line,
    len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  return LEAN_PX * clamp((Math.abs(b[0] - a[0]) / len - 0.5) / 0.2, 0, 1) * clamp((a[1] - b[1]) / len / 0.2, -1, 1);
}
// The upper edge of a date level with its corner, whole in the map while the corner is in it, else null.
function dateTop(S, spot, lean, fit) {
  if (!spot) return null;
  const y = spot.p[1] + 4 - DATE_PX + lean;
  if (fit) return y;
  return spot.p[1] < 0 || spot.p[1] > S.h ? null : clamp(y, 0, S.h - NAME_H);
}
// Where a date stands beside its corner, how far out the box reaches there and how far that is in its way (0 to 1).
// It stands beside the line of the corners and the strips; `edges` are all of the box.
function besideCorner(S, { p }, y, { line, strips, edges, lean, start, inner }) {
  if (inner) return { edge: -Infinity, beside: p[0], under: 0 };
  const reach = (lines) => Math.min(p[0], boxReach(lines, y, y + NAME_H) ?? p[0]),
    byLine = reach(line),
    beside = Math.min(byLine, reach(strips)),
    edge = Math.min(beside, reach(edges));
  if (start === 1) return { edge, beside, under: 0 };
  const over = (beside - edge) / (OVER_FADE * S.h - Math.abs(lean)),
    out = Math.max(((byLine - beside - STRIP_PX) / UNDER_FADE) * Math.min(1, Math.abs(lean)), (p[0] - byLine - LINE_PX) / UNDER_FADE);
  return { edge, beside, under: clamp(Math.max(over, out), 0, 1) * (1 - start) };
}
// The names of the shelves and of the kinds that run into the depth from the corner c: from which height to which each
// side of them stands, and how much it is in the way of the dates (0 to 1): as far as that side runs into the depth, c
// its near end (one that runs across the screen has its names under c), and wholly before its first name is seen.
function namesBeside(S, G, c) {
  const sin = Math.sin(S.cam.yaw),
    cos = Math.cos(S.cam.yaw),
    own = at(S, c.x, G.yF, c.z);
  const side = (/** @type {number} */ turn, /** @type {number} */ near, /** @type {number[] | null} */ far) => {
    const seen = clamp((turn + ASIDE) / (GONE + ASIDE), 0, 1) * clamp((near - 0.6) / 0.2, 0, 1);
    return seen && own && far ? [{ y0: Math.min(own[1], far[1]), y1: Math.max(own[1], far[1]), seen }] : [];
  };
  return [
    ...side(Math.sin(S.cam.yaw + LEAD) * Math.sign(c.x), cos * Math.sign(c.z), at(S, c.x, G.yF, -c.z)),
    ...side(Math.cos(S.cam.yaw + LEAD) * Math.sign(c.z), sin * Math.sign(c.x), at(S, -c.x, G.yF, c.z)),
  ];
}
// How much of a date with the upper edge y is left beside those names (0 to 1).
function besideNames(names, y) {
  let left = 1;
  for (const { y0, y1, seen } of names) {
    const off = Math.max(y0 - NAME_H - (y + NAME_H), y - y1 - NAME_H, 0);
    left *= 1 - seen * clamp(1 - off / NAME_H, 0, 1);
  }
  return left;
}
// The first point of the way from p to q that lies in the map: how far along (0 to 1), or null, also where the way
// runs so nearly along the map's border that the point would race on it.
function intoMap(S, p, q, right) {
  let from = 0,
    to = 1,
    slow = 1;
  const len = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
  for (const [i, most] of [
    [0, right],
    [1, S.h],
  ]) {
    const v = q[i] - p[i] || 1e-9,
      a = Math.min(-p[i] / v, (most - p[i]) / v);
    if (a > from) {
      from = a;
      slow = Math.abs(v) / len;
    }
    to = Math.min(to, Math.max(-p[i] / v, (most - p[i]) / v));
  }
  return from <= to && slow >= ALONG ? from : null;
}
/**
 * A side of the floor as seen: the ends of its rows, the way along it (e) and the way out of the floor (n). The point
 * of row i at `out` of the way from the middle of the floor to this side is pointOf(i, out). Looked at from under the
 * floor the way out stays the one it was from above, so no name changes sides as the eye goes through it.
 */
export function seenSide(S, G, count, pointOf) {
  const ends = Array.from({ length: count }, (_, i) => at(S, ...pointOf(i, 1))),
    [a, ...more] = ends.filter((p) => p !== null),
    b = more.pop(),
    middle = at(S, 0, G.yF, 0);
  if (!a || !b || !middle) return null;
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1,
    e = [(b[0] - a[0]) / len, (b[1] - a[1]) / len],
    above = S.V.py > G.yF,
    s = e[0] * (a[1] - middle[1]) - e[1] * (a[0] - middle[0]) < 0 === above ? -1 : 1;
  return { ends, e, n: [-e[1] * s, e[0] * s], middle: middle[0] * e[0] + middle[1] * e[1] };
}
// The right border the names keep to: the map's, or where a frame says the room left ends.
const rightOf = (S, env) => env.right ?? S.w;
// Brings the middle c of a box of half the size `half` into the map, along the way d as far as that leads in, then
// straight. Tells whether it lay outside.
function comeIn(S, c, d, half, right) {
  const len = Math.hypot(d[0], d[1]) || 1,
    most = [right, S.h],
    into = (k) => clamp(c[k], half[k], most[k] - half[k]);
  let moved = 0;
  for (const k of [0, 1]) {
    const v = d[k] / len,
      go = ((into(k) - c[k]) * v) / Math.max(0.25, v * v);
    moved += Math.abs(into(k) - c[k]);
    c[0] += (d[0] / len) * go;
    c[1] += (d[1] / len) * go;
  }
  c[0] = into(0);
  c[1] = into(1);
  return moved > 0.5;
}
// The point a row is named at: its end, or for a row that ends out of the map the place where it comes in, or null.
function namedAt(S, end, i, pointOf, right) {
  if (end[0] >= 0 && end[0] <= right && end[1] >= 0 && end[1] <= S.h) return end;
  const far = at(S, ...pointOf(i, -1)),
    t = far && intoMap(S, end, far, right);
  return far && t !== null ? [end[0] + (far[0] - end[0]) * t, end[1] + (far[1] - end[1]) * t] : null;
}
// Is the map seen from farther out than the fit (0 to 1)?
const farOut = (S, env) => (env.fit ? 0 : clamp((S.cam.dist / S.fitDist - 1) / OUT_FROM, 0, 1));
/**
 * How far along the edge a name of width w, `out` px off it, goes to be level with its row, which runs out along d: on
 * the row's own line carried on, but never so far that it would seem to stand at the next row: `far` out, where the rows
 * are closer than a name is wide, not even with its nearer side at its own.
 */
export function levelWith({ ends, e, n }, i, d, w, out, far) {
  const next = Math.min(...[ends[i - 1], ends[i + 1]].map((q) => (q ? Math.hypot(q[0] - ends[i][0], q[1] - ends[i][1]) : Infinity))),
    across = d[0] / (Math.hypot(d[0], d[1]) || 1),
    most = Math.min(1, 2.5 * Math.abs(n[0])) * (0.45 * next + (n[0] * n[0] * across * across * Math.abs(e[0]) * w * (1 - far)) / 2),
    level = ((d[0] * e[0] + d[1] * e[1]) / Math.max(1e-6, Math.abs(d[0] * n[0] + d[1] * n[1]))) * out;
  return clamp(level, -most, most);
}
// Where the name of row i stands when it has the side to itself: its box NAME_GAP off the edge and level with the row.
// `u` is its place along the edge, `m` the one across it.
function besideRow(S, side, i, w, pointOf, env) {
  const { ends, e, n } = side,
    end = ends[i],
    right = rightOf(S, env),
    p = end && (env.fit ? end : namedAt(S, end, i, pointOf, right));
  if (p !== end) env.cut = true;
  if (!end || !p) return null;
  const inner = at(S, ...pointOf(i, 0.9)) || end,
    d = [end[0] - inner[0], end[1] - inner[1]],
    out = NAME_GAP + (Math.abs(n[0]) * w + Math.abs(n[1]) * NAME_H) / 2,
    slide = levelWith(side, i, d, w, out, farOut(S, env)),
    c = [p[0] + n[0] * out + e[0] * slide, p[1] + n[1] * out + e[1] * slide];
  if (!env.fit && comeIn(S, c, d, [w / 2 + 1 + (S.edge || 0), NAME_H / 2 + 1], right)) env.cut = true;
  return { i, w, end, stay: 1, out: p !== end, u: c[0] * e[0] + c[1] * e[1], m: c[0] * n[0] + c[1] * n[1] };
}
// The places along the edge nearest to `us` where each stands at least gaps[i] past the one before it.
function spread(us, gaps) {
  let sum = 0;
  const before = us.map((_, i) => (sum += i ? gaps[i] : 0)),
    runs = /** @type {{ mean: number, n: number }[]} */ ([]);
  us.forEach((u, i) => {
    let run = { mean: u - before[i], n: 1 };
    for (let last = runs.at(-1); last && last.mean > run.mean; last = runs.at(-1)) {
      run = { mean: (last.mean * last.n + run.mean * run.n) / (last.n + run.n), n: last.n + run.n };
      runs.pop();
    }
    runs.push(run);
  });
  return runs.flatMap((r) => Array(r.n).fill(r.mean)).map((v, i) => v + before[i]);
}
// Names wider than their rows are far apart, on a side that runs nearly level across the screen, stand on two lines:
// on one they would spread far from their rows. `two` is how far every other one is out on the second line (0 to 1):
// it follows how crowded the side is. Where the slope of the side asks for the other way they cannot get there
// without crossing each other: they fade out before and in after (`seen`), as at a change of side. Not (`off`) where the
// floor is seen as a line, whose slope swings with every step of the hand, nor far out, where there are fewer names.
function linesOf({ ends, e }, names, off) {
  const a = ends[0],
    b = ends[ends.length - 1],
    slope = Math.abs(e[1]);
  if (!a || !b) return { two: 0, seen: 1 };
  const pitch = Math.hypot(b[0] - a[0], b[1] - a[1]) / (ends.length - 1),
    wide = names.reduce((sum, l) => sum + l.w, 0) / Math.max(1, names.length),
    crowd = (1 - off) * clamp((wide / pitch - 1.1) / 0.3, 0, 1);
  return {
    two: slope < TWO_LINES ? crowd : 0,
    seen: 1 - Math.min(1, 10 * crowd) * (1 - clamp((Math.abs(slope - TWO_LINES) - 0.002) / 0.03, 0, 1)),
  };
}
// The places along the edge where a box about it would come within `half` of the point c, on both axes.
function within({ e, n }, m, c, half) {
  const ex = Math.abs(e[0]) < 1e-6 ? 1e-6 : e[0],
    ey = Math.abs(e[1]) < 1e-6 ? 1e-6 : e[1],
    x = (c[0] - n[0] * m) / ex,
    y = (c[1] - n[1] * m) / ey,
    w = half[0] / Math.abs(ex),
    h = half[1] / Math.abs(ey);
  return [Math.max(x - w, y - h), Math.min(x + w, y + h)];
}
// The boxes a name keeps off: the dates as one column, each reaching down to the next, so that it is the same whether
// every floor is dated or every second one.
function inTheWay(boxes) {
  const dates = boxes.filter((b) => b.date).sort((a, b) => a.y - b.y);
  const reach = dates.map((b, i) => ({ ...b, h: i + 1 < dates.length ? Math.max(b.h, dates[i + 1].y - b.y) : b.h }));
  return [...boxes.filter((b) => !b.date), ...reach];
}
// How far along the edge the name `l` stands from the one `o` before it, at the least.
function apartBy(side, l, o, slack) {
  return within(side, l.m, [side.n[0] * o.m, side.n[1] * o.m], [(l.w + o.w) / 2 + slack, NAME_H + 0.5])[1];
}
// Farther out than the fit the floor grows smaller than its names. Then there are fewer of them, so that each still
// stands at its own row: every second one goes, then every second one of the rest. Sets `stay` of each
// (0 to 1): above a half it is as much as the name is seen, under it how much of its room it still takes.
function thinOut(side, names, far) {
  if (!far) return;
  // how close the names at every `step`-th row stand to each other: over 1 there is no room for all of them
  const crowdAt = (step) => {
    const there = names.filter((l) => l.i % step === 0);
    return there.reduce(
      (most, l, k) => (k ? Math.max(most, apartBy(side, l, there[k - 1], 0.5) / Math.max(1e-6, l.u - there[k - 1].u)) : 0),
      0,
    );
  };
  const share = [1, 2, 4].map(crowdAt);
  for (const l of names) l.stay = l.i ? 1 - far * clamp((share[l.i % 2 ? 0 : l.i % 4 ? 1 : 2] - 0.8) / 0.2, 0, 1) : 1;
}
// The places of the names of one side: as if those that go were gone already, once they are no longer seen.
function placesOf(S, side, names, two, env) {
  const leaving = names.find((l) => l.stay < 1);
  if (!leaving) return alongSide(S, side, names, two, env);
  const left = names.filter((l) => l.stay === 1),
    freed = 1 - Math.min(1, 2 * leaving.stay),
    own = left.map((l) => ({ ...l })),
    us = alongSide(S, side, names, two, env),
    then = freed ? alongSide(S, side, own, two, env) : [];
  return us.map((u, i) => {
    const k = freed ? left.indexOf(names[i]) : -1;
    return k < 0 ? u : u + (then[k] - u) * freed;
  });
}
// The places along the edge of the names of one side, spread no more than they need to stand clear of each other;
// those on the second line are moved out to it.
function alongSide(S, side, names, two, env) {
  const home = clamp(2 * two - 1, 0, 1),
    second = Math.min(1, 2 * two) * (NAME_H + 0.5 + Math.abs(side.e[1]) * 100),
    slack = 0.5 + second * Math.abs(side.n[0]);
  // what name i needs from the one `back` before it
  const gap = (i, back) => (names[i - back] ? apartBy(side, names[i], names[i - back], slack) : 0);
  const gaps = [names.map((_, i) => gap(i, 1)), names.map((_, i) => gap(i, 2))];
  const place = (from, back) => {
    const own = names.map((_, i) => i).filter((i) => names[i].i % back === from);
    return spread(
      own.map((i) => names[i].u),
      own.map((i) => gaps[back - 1][i]),
    );
  };
  const one = spread(
      names.map((l) => l.u),
      gaps[0],
    ),
    apart = home ? [place(0, 2), place(1, 2)] : [];
  const us = one.map((u, i) => (home ? u + (apart[names[i].i % 2][i >> 1] - u) * home : u)),
    need = names.map((_, i) => [Math.max(ORDER_PX, gaps[0][i] * (1 - home)), gaps[1][i]]);
  for (const l of names) l.m += l.i % 2 ? second : 0;
  if (!env.fit) keepOff(S, side, names, us, need, inTheWay(env.boxes()), rightOf(S, env));
  return us;
}
// Pushes the names inward from the map's border and from what stands at either end of their side: a date, a button, a
// name round the corner. Each keeps need[i] from the one and the two before it.
function keepOff(S, side, names, us, need, boxes, right) {
  const count = us.length;
  // of the map's borders, the two the side runs toward
  const across = Math.abs(side.e[0]) > Math.abs(side.e[1]);
  const edge = S.edge || 0,
    range = names.map((l) =>
      within(side, l.m, [right / 2, S.h / 2], across ? [(right - l.w) / 2 - edge, 1e6] : [1e6, (S.h - NAME_H) / 2 - edge]),
    );
  // the stretches of its line that a name has to leave free, the same in every round
  const taken = names.map((l) => {
    const stretches = [];
    for (const b of boxes) {
      const w = (b.w + l.w) / 2 + 0.5,
        h = (b.h + NAME_H) / 2 + 0.5,
        s = within(side, l.m, [b.x + b.w / 2, b.y + b.h / 2], [w, h]);
      if (s[0] < s[1]) stretches.push(s);
    }
    return stretches;
  });
  const pushed = (/** @type {number[][]} */ stretches, /** @type {number} */ i) => {
    for (const [lo, hi] of stretches) {
      if (us[i] <= lo || us[i] >= hi) continue;
      if (lo + hi < 2 * side.middle) range[i][0] = Math.max(range[i][0], hi);
      else range[i][1] = Math.min(range[i][1], lo);
    }
  };
  const past = (i, k) => (k <= i ? us[i - k] + need[i][k - 1] : -Infinity),
    short = (i, k) => (i + k < count ? us[i + k] - need[i + k][k - 1] : Infinity);
  // a name pushed off one thing may come to stand on the next
  for (let round = 0; round < 3; round++) {
    taken.forEach(pushed);
    for (let i = 0; i < count; i++) us[i] = Math.max(us[i], range[i][0], past(i, 1), past(i, 2));
    for (let i = count - 1; i >= 0; i--) us[i] = Math.min(us[i], range[i][1], short(i, 1), short(i, 2));
  }
}
// How much of the name of row i in `box` is seen (0 to 1): none where another row's end is as near to it as its own, by
// its nearest side and by its middle. Pushed that far, it would name the other row.
function atOwnRow({ ends }, i, box) {
  const x = box.x + box.w / 2,
    y = box.y + box.h / 2,
    off = ([px, py]) => [Math.abs(px - x), Math.abs(py - y)],
    ways = [(p) => Math.hypot(...off(p)), (p) => Math.hypot(Math.max(0, off(p)[0] - box.w / 2), Math.max(0, off(p)[1] - box.h / 2))],
    nearer = ways.map((way) => Math.min(...ends.filter((p, k) => p && k !== i).map(way)) - way(ends[i]));
  return clamp(Math.max(...nearer) / NEAREST, 0, 1);
}
// With the rows close, a name at its place beside the floor may stand nearer to the next row's end than to its own.
// Then it comes toward its own end, close beside it (under or over it where the edge runs nearly level), no further than
// it takes to be nearest to it; the box it has where that does not do it.
function toOwnRow(side, i, box) {
  if (atOwnRow(side, i, box) >= 1) return box;
  const [x, y] = side.ends[i],
    { n } = side,
    across = clamp((Math.abs(n[0]) - 0.5) / 0.4, 0, 1),
    home = {
      x: x - box.w / 2 + across * Math.sign(n[0]) * (box.w / 2 + 1),
      y: y - NAME_H / 2 + (1 - across) * Math.sign(n[1]) * (NAME_H / 2 + 1),
    },
    on = (/** @type {number} */ t) => ({ ...box, x: box.x + (home.x - box.x) * t, y: box.y + (home.y - box.y) * t });
  if (atOwnRow(side, i, on(1)) < 1) return box;
  let [lo, hi] = [0, 1];
  for (let k = 0; k < 7; k++) {
    const mid = (lo + hi) / 2;
    if (atOwnRow(side, i, on(mid)) < 1) lo = mid;
    else hi = mid;
  }
  return on(hi);
}
// A name that only grazes one laid before it steps aside by what they share; the box it has where they share more.
function aside(box, others) {
  let out = box;
  for (const b of others) {
    if (!meets(out, b)) continue;
    const dx = out.x + out.w / 2 < b.x + b.w / 2 ? b.x - out.x - out.w : b.x + b.w - out.x,
      dy = out.y + out.h / 2 < b.y + b.h / 2 ? b.y - out.y - out.h : b.y + b.h - out.y;
    if (Math.min(Math.abs(dx), Math.abs(dy)) > GRAZE) return box;
    out = Math.abs(dx) < Math.abs(dy) ? { ...out, x: out.x + dx } : { ...out, y: out.y + dy };
  }
  return out;
}
// The box of a name about c, which is moved with it: toward its own row where it has to (`own`), aside from a name it
// grazes, and in the map after that.
function settled(S, side, l, c, env, own, others) {
  let box = nameBox(S, c, l.w, env);
  // one whose row ends out of the map has its place to itself
  if (own && !l.out) box = toOwnRow(side, l.i, box);
  if (!env.fit) box = aside(box, others);
  c[0] = box.x + box.w / 2;
  c[1] = box.y + NAME_H / 2;
  return nameBox(S, c, l.w, env);
}
// How far along the edge the middle of a box stands.
const alongBy = ({ e }, box) => e[0] * (box.x + box.w / 2) + e[1] * (box.y + box.h / 2);
// How much of a name in `box` is seen (0 to 1) after one that stands `before` along the edge: none where a crowd pushed
// from both ends brings it behind that one.
const inOrder = (side, box, before) => clamp((alongBy(side, box) - before) / ORDER_PX, 0, 1);
// The room of a name `w` wide about the point c, which on the map is moved to where all of it is in.
function nameBox(S, c, w, env, edge = S.edge || 0) {
  if (!env.fit) comeIn(S, c, [0, 0], [w / 2 + edge, NAME_H / 2], rightOf(S, env));
  return { x: c[0] - w / 2, y: c[1] - NAME_H / 2, w, h: NAME_H };
}
// At the distance of Fit a name keeps off the marks: it goes out along its own row or column, past every mark that
// stands in its way there, to CLEAR beyond the furthest, as long as it stays nearest to its own row (inPlace). A mark
// that only comes within CLEAR of the way counts in part, so that in a turn a name moves out and back and does not step
// as one comes into its way.
const CLEAR = 4,
  OUT_MOST_PX = 340,
  CLOSER_PX = 2; // px inside the map a name may stand that has gone out past marks
// Where on the way from c along `dir` a box of half the size `half` meets the box b grown by `more`: from and to (px),
// and how far to the side of its own edge the way goes through it. Null where it does not.
function meeting(c, dir, half, b, more) {
  const lo = [b.x - half[0] - more, b.y - half[1] - more],
    hi = [b.x + b.w + half[0] + more, b.y + b.h + half[1] + more];
  let from = -Infinity,
    to = Infinity;
  for (const k of [0, 1]) {
    const v = Math.abs(dir[k]) < 1e-6 ? 1e-6 : dir[k],
      a = (lo[k] - c[k]) / v,
      z = (hi[k] - c[k]) / v;
    from = Math.max(from, Math.min(a, z));
    to = Math.min(to, Math.max(a, z));
  }
  if (to <= Math.max(from, 0)) return null;
  const off = (x, y) => dir[0] * (y - c[1]) - dir[1] * (x - c[0]),
    sides = [off(lo[0], lo[1]), off(hi[0], lo[1]), off(lo[0], hi[1]), off(hi[0], hi[1])];
  return { from, to, deep: Math.min(Math.max(...sides), -Math.min(...sides)) };
}
// How far out along `dir` the name about c, w wide, has to go to stand on no mark.
function pastMarks(c, dir, w, env) {
  const half = [w / 2, NAME_H / 2],
    far = [c[0] + dir[0] * OUT_MOST_PX, c[1] + dir[1] * OUT_MOST_PX],
    way = {
      x: Math.min(c[0], far[0]) - half[0] - CLEAR,
      y: Math.min(c[1], far[1]) - half[1] - CLEAR,
      w: Math.abs(far[0] - c[0]) + w + 2 * CLEAR,
      h: Math.abs(far[1] - c[1]) + NAME_H + 2 * CLEAR,
    };
  let out = 0;
  for (const mark of env.near(way)) {
    const m = meeting(c, dir, half, mark, CLEAR);
    if (m) out = Math.max(out, m.to * clamp(m.deep / CLEAR, 0, 1));
  }
  return Math.min(out, OUT_MOST_PX);
}
/** @typedef {{ c: number[], box: import('./map3d.js').Box, past?: boolean }} Way  where a name gone out stands */
// How far out along `dir` the name has to go on from `out` to stand on none of the other names and dates.
function pastOthers(mid, dir, w, out, others) {
  // past one of those it may come onto another, listed before it
  for (let was = -1; was < out;) {
    was = out;
    for (const b of others) {
      const m = meeting(mid, dir, [w / 2, NAME_H / 2], b, 0.5);
      if (m && m.from < out && m.to > out) out = m.to;
    }
  }
  return out;
}
// A name gone out to `c`: where there is a reach of a whole turn (S.reach) it is held within that; null where that puts it
// on a mark.
function inReach(S, c, box, env) {
  if (!S.reach) return { c, box, past: true };
  const [left, right] = S.reach,
    held = { ...box, x: clamp(box.x, left, Math.max(left, right - box.w)) };
  return env.marks(held) ? null : { c: [c[0] + held.x - box.x, c[1]], box: held, past: true };
}
// The middle and the box of a name `w` wide gone out from `mid` along `dir` past the marks, and past a name or a date
// that stands there; null where that gets it off no mark, or only onto one of those.
/** @returns {Way | null} */
function gone(S, mid, dir, w, env, others) {
  let out = pastMarks(mid, dir, w, env);
  if (!out) return null;
  out = pastOthers(mid, dir, w, out, others);
  const c = [mid[0] + dir[0] * out, mid[1] + dir[1] * out],
    // to get past them it may stand closer to the map's border than the other names
    box = nameBox(S, c, w, env, Math.min(S.edge || 0, CLOSER_PX));
  const way = inReach(S, c, box, env);
  return !way || hits(others, way.box) || env.stays?.(way.box) === false ? null : way;
}
// The way a row leads out past its end, as a unit vector: where it says little of that, the edge's own way out helps.
function wayOut(S, n, l, pointOf) {
  const inner = at(S, ...pointOf(l.i, 0.9)) || l.end,
    d = [l.end[0] - inner[0], l.end[1] - inner[1]],
    len = Math.hypot(d[0], d[1]) || 1,
    // a row that runs nearly into the eye, or along its edge, says little of the way out: the edge's own way out helps.
    // Not from under the floor, where the names keep the side they had from above and the row alone leads out.
    over = clamp((S.V.py - S.geo.yF) / S.cam.dist / 0.05, 0, 1),
    lean = over * (Math.max(0, 0.5 - (d[0] * n[0] + d[1] * n[1]) / len) * 2 + Math.max(0, 1 - len / 6)),
    v = [d[0] / len + n[0] * lean, d[1] / len + n[1] * lean],
    size = Math.hypot(v[0], v[1]) || 1;
  return [v[0] / size, v[1] / size];
}
/** Where the name stands: at its place beside the floor, {c, box}, or out past the marks that lie on it there. */
export function offMarks(S, { e, n }, l, place, pointOf, env, others) {
  const { box } = place;
  if (S.w < PHONE_W) return place;
  const mid = [box.x + box.w / 2, box.y + box.h / 2],
    // a map's border may stop the way along the row: then out from the edge, else as far along the row as it got
    first = gone(S, mid, wayOut(S, n, l, pointOf), l.w, env, others);
  if (first && !env.marks(first.box)) return first;
  // clear of every mark where it is (only the room about one touches it), it stays rather than end on one
  if (!env.marks(box)) return place;
  return ontoFloor(S, { e, n }, mid, l.w, env, others) || first || place;
}
// Where a name that lies on a mark may go when its row does not lead it off: out from the edge, and with no room there
// either, to the nearest empty floor along the edge or in from it. Null where no way ends off the marks.
function ontoFloor(S, { e, n }, mid, w, env, others) {
  const free = (/** @type {number[]} */ dir) => {
      const way = gone(S, mid, dir, w, env, others);
      return way && !env.marks(way.box) ? way : null;
    },
    off = (way) => Math.hypot(way.c[0] - mid[0], way.c[1] - mid[1]);
  return (
    free(n) ??
    [e, [-e[0], -e[1]], [-n[0], -n[1]]]
      .map(free)
      .filter((way) => way !== null)
      .sort((a, b) => off(a) - off(b))[0]
  );
}
// May the name names[k] stand in `box`: nearest to its own row, and in order between the names beside it on its side?
function inPlace(names, k, box) {
  const { side, l } = names[k],
    u = alongBy(side, box),
    beside = (o) => (o && o.side === side && !o.l.out ? alongBy(side, o.box) : null),
    before = beside(names[k - 1]),
    after = beside(names[k + 1]);
  return (
    l.out || (atOwnRow(side, l.i, box) > 0 && (before === null || u - before >= ORDER_PX) && (after === null || after - u >= ORDER_PX))
  );
}
// Writes the names that have their places, each moved off the marks where the map is at the distance of Fit. One that
// could only get off them beside another row, or out of the rows' order, stays at its own.
function putNames(S, names, env) {
  const off = env.near && Math.abs(S.cam.dist / S.fitDist - 1) < 0.02;
  for (const [k, name] of names.entries()) {
    const { side, l, pointOf, label } = name;
    const others = off ? [...env.boxes(), ...names.filter((o) => o !== name).map((o) => o.box)] : [],
      stays = (/** @type {import('./map3d.js').Box} */ box) => inPlace(names, k, box),
      stands = off ? offMarks(S, side, l, name, pointOf, { ...env, stays }, others) : name;
    name.box = stands.box; // the names after it keep off where it stands now
    env.put({ ...label, box: stands.box, x: stands.c[0], plate: l.out || env.marks(stands.box), past: stands.past });
  }
}
// What the name of a kind or a shelf says and how.
const axisLabel = (text, role, l, anchor, alpha) => ({
  text,
  role,
  key: role + ' ' + text,
  anchor,
  ax: l.end[0],
  size: AXIS_PX,
  weight: 700,
  color: 'text',
  align: 'center',
  alpha,
});
/** How wide the name of a kind or a shelf is, with its margins. */
export const axisWidth = (S, text) => textWidth(S, `700 ${AXIS_PX}px ${face(S)}`, text) + 4;
/** Lays the names of the kinds and the shelves. */
export function layNames(S, G, env) {
  const edge = namedEdges(S, G),
    rowZ = (r) => G.zF - (r + 0.5) * G.RD,
    colX = (c) => G.x0 + G.colX[c] + G.colW[c] / 2;
  // an edge that runs into the depth is not named while the floor is seen from its own height, where its rows lie
  // on one line: its names go faint before
  const far = farOut(S, env),
    flat = 1 - clamp((Math.abs(S.V.py - G.yF) / S.cam.dist - 0.12) / 0.05, 0, 1),
    shown = (alpha, deep) => alpha * (1 - flat * clamp((Math.abs(deep) - 0.74) / 0.1, 0, 1)),
    // there the names of the other edge lie on that line too: one they push far from its row goes faint as well
    kept = (l, u, deep) => 1 - flat * clamp((Math.abs(deep) - 0.66) / 0.08, 0, 1) * clamp((Math.abs(u - l.u) - 20) / 20, 0, 1);
  // and none of either edge stands nearer to another row. Only on a phone, whose rows are closer than their names, does each
  // keep its place in their order until the floor comes to be seen as a line. Farther out there are fewer names
  const strict = env.fit ? 0 : (narrow(S) ? Math.min(1, 20 * flat) : 1) * (1 - far);
  // how much of a name that stands at `u` is left; one whose row ends out of the map has its place to itself
  const left = (side, l, u, deep, box, before) =>
    l.out ? 1 : kept(l, u, deep) * (1 - strict * (1 - atOwnRow(side, l.i, box))) * inOrder(side, box, before);
  const pending = /** @type {any[]} */ ([]),
    boxesOf = (names) => names.map((o) => o.box);
  const name = (role, texts, alpha, deep, pointOf) => {
    const side = alpha ? seenSide(S, G, texts.length, pointOf) : null;
    if (!side) return;
    const all = texts.map((text, i) => besideRow(S, side, i, axisWidth(S, text), pointOf, env)).filter((l) => l !== null),
      inside = all.filter((l) => !l.out),
      { two, seen } = linesOf(side, inside, Math.max(flat, far));
    thinOut(side, inside, far);
    const names = inside.filter((l) => l.stay > 0),
      us = names.length ? placesOf(S, side, names, two, { ...env, boxes: () => [...env.boxes(), ...boxesOf(pending)] }) : [];
    let before = -Infinity; // how far along the edge the last name stands; one whose row ends out of the map comes last
    for (const l of [...names, ...all.filter((o) => o.out)]) {
      const u = l.out ? l.u : us[names.indexOf(l)],
        c = [side.e[0] * u + side.n[0] * l.m, side.e[1] * u + side.n[1] * l.m];
      const box = settled(S, side, l, c, env, strict, boxesOf(pending));
      const own = left(side, l, u, deep, box, before);
      if (l.stay <= 0.5 || !own || env.taken(box) || hits(boxesOf(pending), box)) continue;
      before = alongBy(side, box);
      // where it stands among the others was told by its place beside the floor; only then does it make way for marks
      pending.push({
        side,
        l,
        pointOf,
        c,
        box,
        label: axisLabel(texts[l.i], role, l, pointOf(l.i, 1), alpha * seen * (2 * l.stay - 1) * own),
      });
    }
  };
  name(
    'row',
    G.rows.map((r) => r.label),
    shown(edge.rows, Math.cos(S.cam.yaw)),
    Math.cos(S.cam.yaw),
    (r, out) => [edge.x * out, G.yF, rowZ(r)],
  );
  name(
    'column',
    KINDS.map((k) => k.label),
    shown(edge.columns, Math.sin(S.cam.yaw)),
    Math.sin(S.cam.yaw),
    (c, out) => [colX(c), G.yF, edge.z * out],
  );
  putNames(S, pending, env);
}
// The date name the camera leaves room for.
const widestDate = (S, G) => Math.max(...G.bands.map((b) => textWidth(S, `700 ${DATE_PX}px ${face(S)}`, b.text))) + 4;
/** How wide the date of the floor b is, with its margins. */
export const dateTextWidth = (S, b) => textWidth(S, `${b.now ? 700 : 600} ${DATE_PX}px ${face(S)}`, b.text) + 4;
/** The widest date name (measured in bold, as today's is) with its margins, in the UI font. */
export function dateWidth(S, G) {
  S.ctx.font = `700 11px ${S.pal ? S.pal.font : getComputedStyle(S.root).fontFamily}`;
  return Math.max(...G.bands.map((b) => S.ctx.measureText(b.text).width)) + 7 + 8;
}

/**
 * What of a view every date needs: the corner line and the edges of the box as seen, and the place of each floor's date.
 */
function dateSides(S, G, env) {
  const start = atStart(S, env.dist ?? S.fitDist),
    corner = env.held ? dateCorner(S, G, start, env) : firstCorner(S, G, start),
    spots = G.bands.map((b) => floorCorner(S, G, b.y, corner.k)),
    c = spots.find((s) => s !== null),
    ends = c ? [at(S, c.x, G.yF, c.z), at(S, c.x, G.yTop, c.z)] : [],
    line = ends[0] && ends[1] ? [ends] : [],
    lean = dateLean(line),
    tops = spots.map((s) => dateTop(S, s, lean, env.fit)),
    main = mainFloor(G);
  return {
    ...corner,
    held: env.held,
    line,
    lean,
    start,
    strips: stripEdges(S, G),
    edges: boxEdges(S, G),
    spots,
    tops,
    main,
    names: c ? namesBeside(S, G, c) : [],
    named: dateStep(G, tops, start),
  };
}
// Brings a date into the map: zoomed past the left side there is no place outside, and it is kept in, on a plate where it
// comes over the box. Only the main floor's date is said over a mark. Tells whether it is on a plate, null for no date.
function keepIn(S, box, edge, main, env) {
  const kept = clamp(box.x, Math.max(4, S.edge || 0), Math.max(4, S.w - box.w - 2));
  if (Math.abs(kept - box.x) > 0.5) env.cut = true;
  box.x = kept;
  const marked = env.marks(box);
  return marked && !main ? null : marked || kept + box.w > edge;
}
// How much of the date of floor i is seen as far as its floor goes: in a turn each comes to its corner a little
// before or after the main one, and one whose corner is behind another by then has no place.
function floorSeen(S, G, i, { spots, tops, named, k, leads, held, start, main }) {
  if (!spots[i] || tops[i] === null) return 0;
  return (
    named(i) *
    (i === main ? 1 : dateSeen(cornerLead(S, G, spots[i], HOLD * start), held ? Math.min(GONE, leads[k] - WHOLE + GONE) : GONE, start))
  );
}
// What the date of the floor b says and how, in the box about the place its corner or its edge gives it.
const dateLabel = (b, box, more) => ({
  text: b.text,
  role: 'date',
  box,
  size: DATE_PX,
  weight: b.now ? 700 : 600,
  color: b.now ? 'accent' : 'text',
  align: 'right',
  x: box.x + box.w - 2,
  ...more,
});
// The date of floor i beside its corner, or null.
function dateOf(S, G, i, sides, env) {
  const seen = floorSeen(S, G, i, sides);
  if (!seen) return null;
  const b = G.bands[i],
    spot = sides.spots[i],
    y = sides.tops[i],
    main = i === sides.main,
    w = dateTextWidth(S, b),
    { edge, beside, under } = besideCorner(S, spot, y, sides),
    alpha = seen * (main ? 1 : (1 - under) * besideNames(sides.names, y)),
    // the others go out as far as the box reaches
    box = { x: (main ? beside : edge) - DATE_GAP - w, y, w, h: NAME_H, date: true },
    plate = alpha && !env.fit ? keepIn(S, box, edge, main, env) : false;
  if (!alpha || plate === null) return null;
  return dateLabel(b, box, {
    key: sides.over ? `date over ${sides.k} ${b.text}` : cornerKey(b, sides.k),
    was: `date far ${b.text}`,
    anchor: [spot.x, b.y, spot.z],
    ax: spot.p[0],
    alpha,
    plate,
  });
}
// today's floor first, then "Earlier" and "Later", then the newest
const rank = (b) => (b.now ? 2 : b.apart ? 1 : 0);
// How much of the main floor's date is wanted at another corner (0 to 1): all while no date is seen at its own (`most`) or
// that is out of the map; as the map moves it goes before its own comes in at the border.
function innerWanted(S, { spots, main }, most, rest) {
  const p = spots[main]?.p,
    out = p ? Math.max(-p[1], p[1] - S.h, 0) : Infinity;
  return Math.max(1 - most / KEPT, Math.min(1, out / (rest ? 1e-3 : INNER_FADE)));
}
// From high up or low down the corner the dates stand at may have none in the map, or not the main floor's.
// Then, at rest, that one comes at another that is in it, over the box, and stays as long as that is in the map.
function innerDate(S, G, sides, most, env) {
  const { held, rest } = env,
    { y } = G.bands[sides.main],
    wanted = innerWanted(S, sides, most, rest),
    seen = [0, 1, 2, 3].filter((k) => cornerInMap(S, G, y, k));
  if (wanted <= 0 || !seen.includes(held.inner))
    held.inner = wanted > 0 && rest && seen.length ? seen.reduce((a, b) => (sides.leads[b] > sides.leads[a] ? b : a)) : -1;
  if (held.inner < 0) return null;
  const spots = G.bands.map((b) => floorCorner(S, G, b.y, held.inner)),
    tops = spots.map((s) => dateTop(S, s, 0, false)),
    date = dateOf(S, G, sides.main, { ...sides, k: held.inner, spots, tops, inner: true }, env);
  return date && { ...date, alpha: wanted };
}
// The name a date goes by for its fade: on another line of its floor it is another one, that fades in.
const cornerKey = (b, k) => `date ${k} ${b.text}`;
// How much closer than the fit the map is, as far as the dates stand in one column down its left side for that (0 to 1).
function closerIn(S, env) {
  const near = env.held ? clamp((S.fitDist / S.cam.dist - 1) / NEAR_FROM, 0, 1) : 0;
  return env.rest ? Math.round(near) : near;
}
// The date of floor i on the line where the floor `met` the left side of the map, on its `side` far off or near.
function borderDate(S, G, i, sides, met, side) {
  const b = G.bands[i],
    line = met[side];
  if (!line) return null;
  const w = dateTextWidth(S, b),
    // away where the line leaves the map at the top or the bottom, before it leaves the middle of the date
    alpha = clamp((Math.min(line.y, S.h - line.y) - 4) / 3, 0, 1),
    past = clamp(met.out / CORNER_OUT, 0, 1),
    // it goes on from its place beside the corner, which may be off the height of that
    box = { x: 4, y: clamp(line.y - NAME_H / 2 + sides.lean * (1 - past), 0, S.h - NAME_H), w, h: NAME_H, date: true };
  return dateLabel(b, box, {
    key: `date ${side} ${b.text}`,
    was: cornerKey(b, met.k),
    anchor: [line.at[0], b.y, line.at[1]],
    ax: 4 + w / 2,
    level: line.y,
    border: true,
    alpha: alpha * (sides.seen + (1 - sides.seen) * past),
    plate: true,
  });
}
// How far the screen point m is from the edge of a floor whose corners are seen at `ring`.
function offEdges(ring, m) {
  return Math.min(
    ...ring.map((from, i) => {
      const to = ring[(i + 1) % 4];
      if (!from || !to) return Infinity;
      const [ax, ay] = from.p,
        vx = to.p[0] - ax,
        vy = to.p[1] - ay,
        t = clamp(((m[0] - ax) * vx + (m[1] - ay) * vy) / (vx * vx + vy * vy || 1), 0, 1);
      return Math.hypot(m[0] - ax - t * vx, m[1] - ay - t * vy);
    }),
  );
}
// How much nearer to the line of floor i than to any other's the point m is, in px; less than 0, another's is nearer.
function ownLead(rings, i, m) {
  const off = rings.map((ring) => offEdges(ring, m)),
    [own] = off.splice(i, 1);
  return Math.min(...off) - own;
}
// From under the floor another floor's edge may pass where the main floor's date stands beside its corner, or on its way
// to that corner, nearer to it than its own: then it stands on the corner, on its own line. It glides there as such an
// edge comes near, and as the eye comes down to the floor's level, so that under it no date rests part of the way with
// another line nearer.
function ownLine(S, G, i, sides, date) {
  if (i !== sides.main || S.cam.pitch >= OWN_TILT) return date;
  const { box } = date,
    onCorner = clamp(sides.spots[i].p[0] - box.w / 2, 4, Math.max(4, S.w - box.w - 2)),
    at = (t) => [box.x + t * (onCorner - box.x) + box.w / 2, box.y + NAME_H / 2],
    rings = G.bands.map((b) => [0, 1, 2, 3].map((k) => floorCorner(S, G, b.y, k))),
    lead = Math.min(...OWN_WAY.map((t) => ownLead(rings, i, at(t)))),
    on = clamp(1 - lead / OWN_GLIDE, 0, 1) * clamp(1 - S.cam.pitch / OWN_TILT, 0, 1);
  if (!on) return date;
  const x = box.x + on * (onCorner - box.x);
  // a plate it did not have comes in as it goes
  return { ...date, box: { ...box, x }, x: x + box.w - 2, plate: true, plateSeen: date.plate ? 1 : on };
}
// The dates the floor i may have at the left side: beside its corner, or where that is out of the map there on either line.
function placesAt(S, G, i, sides, env) {
  const b = G.bands[i],
    met = metAtLeft(S, G, b.y, 4 + dateTextWidth(S, b) / 2);
  if (met) return { far: borderDate(S, G, i, sides, met, 'far'), near: borderDate(S, G, i, sides, met, 'near') };
  const beside = sides.spots[i]?.p[0] <= S.w ? dateOf(S, G, i, sides, env) : null,
    date = beside && ownLine(S, G, i, sides, beside);
  if (date) date.alpha *= sides.seen;
  return { far: date, near: date };
}
// How much of the date of floor i on its line is seen (0 to 1) as far as the floors leave it room: where two are closer than
// a date is high, every second one goes, then every second one of the rest, counted from the main floor. The newest that
// is seen stays; one in its way goes for it (orderFrom).
function lineRoom(G, places, main, i, side) {
  const off = Math.abs(i - main);
  if (!off || G.bands[i].apart) return 1;
  const level = (date) => date.level ?? date.box.y + NAME_H / 2,
    apart = (o) => (o?.[side] ? Math.abs(level(o[side]) - level(places[i][side])) : Infinity),
    gap = Math.min(apart(places[i - 1]), apart(places[i + 1])),
    newer = places.slice(i + 1).map((o) => o[side]?.alpha || 0);
  return Math.max(clamp((gap * (off & -off) - NAME_H) / STEP_FADE, 0, 1), 1 - Math.max(0, ...newer));
}
// One order of the dates: those from floor `from` on where the near side of their floor is met, the others where the far one
// is, and of them, from the newest on, each that stands under all before it. How much of each is seen, and of all.
function orderFrom(places, from) {
  const seen = places.map(() => 0),
    above = [];
  let sum = 0;
  for (let i = places.length - 1; i >= 0; i--) {
    const near = i >= from,
      date = places[i][near ? 'near' : 'far'];
    if (!date?.alpha) continue;
    let left = date.alpha;
    // one that is hardly seen takes no room; a far side and a near one run past each other, so there it comes and goes slower
    for (const o of above) {
      const room = (date.box.y - o.y - NAME_H) / (near === o.near ? STEP_FADE : NAME_H / 2);
      left = Math.min(left, clamp(Math.max(room, 1 - 4 * o.seen), 0, 1));
    }
    if (!left) continue;
    seen[i] = left;
    sum += left;
    above.push({ y: date.box.y, seen: left, near });
  }
  return { from, seen, sum };
}
// Of the orders the one to take: the one with the most dates, but one without the newest of them only where that would cost
// more than half of the others. The one taken last stays while it is as good, and in a moving map until it has a date less:
// by then the dates that only it has are gone. Tells how far behind it is (0 to 1).
function takeOrder(orders, newest, { held, rest }) {
  // with the newest among them the others count twice, and a little more for where they are just half
  const worth = ({ seen, sum }) => sum + (seen[newest] || 0) * (sum - 1.9),
    best = orders.reduce((a, b) => (worth(b) > worth(a) + 1e-6 ? b : a)),
    last = orders.find(({ from }) => from === held.from),
    behind = last ? clamp((worth(best) - worth(last)) / 2, 0, 1) : 1,
    stays = last && behind < (rest ? 1e-6 : 1);
  held.from = stays ? last.from : best.from;
  return stays ? { order: last, best, behind } : { order: best, best, behind: 0 };
}
// Where each floor's date may stand at the left side, with its floors' room.
function columnPlaces(S, G, sides, env) {
  const places = G.bands.map((_, i) => placesAt(S, G, i, sides, env));
  // from the oldest on, so that each is judged by what the newer ones are without this
  places.forEach((place, i) => {
    for (const side of ['far', 'near']) if (place[side]?.border) place[side].alpha *= lineRoom(G, places, sides.main, i, side);
  });
  return places;
}
// The dates at the left side of the map as one column that reads from the newest at the top to the oldest at the bottom. A
// floor cut by that side meets it twice, which leaves more orders than one.
function columnOf(S, G, sides, env) {
  const places = columnPlaces(S, G, sides, env);
  const newest = places.findLastIndex(({ far, near }) => far?.alpha || near?.alpha),
    orders = [...places, null].map((_, i) => orderFrom(places, places.length - i)),
    { order, best, behind } = takeOrder(orders, newest, env),
    dateIn = (o, i) => places[i][i >= o.from ? 'near' : 'far'],
    // as much of a date as the better order has of it stays
    kept = (i) => Math.max(1 - behind, dateIn(order, i) === dateIn(best, i) ? Math.min(1, best.seen[i] / order.seen[i]) : 0);
  return places
    .map((_, i) => ({ ...dateIn(order, i), alpha: order.seen[i] && order.seen[i] * kept(i) }))
    .filter(({ alpha }) => alpha)
    .reverse();
}
// Lays the column. The newest comes before the names on a narrow map, where they leave it no place.
function layColumn(S, G, sides, near, env) {
  const dates = columnOf(S, G, sides, env).map((date) => ({ ...date, alpha: date.alpha * near })),
    late = [];
  for (const date of dates) {
    if (date.border && !(date === dates[0] && narrow(S))) late.push(date);
    else if (!env.taken(date.box)) env.put(date);
  }
  // What stands where all of them give way, as where a wider floor reaches out past every corner, or the names lie where
  // a line meets the side: each beside its own corner, over the box. Asked for only when no date was written.
  env.spare = () =>
    columnOf(S, G, { ...sides, inner: true, over: true }, { ...env, held: { ...env.held } })
      .map((date) => ({
        ...date,
        alpha: date.alpha * near,
      }))
      .filter((date) => date.alpha);
  return late;
}
// Lays the dates where the map is not closer than the fit, each beside its corner; `far` is how much of them is seen.
function layCorners(S, G, sides, far, env) {
  const late = [],
    dates = G.bands
      .map((b, i) => i)
      .reverse()
      .sort((p, q) => rank(G.bands[q]) - rank(G.bands[p]))
      .map((i) => dateOf(S, G, i, sides, env))
      .filter((date) => date !== null),
    most = Math.max(0, ...dates.map((date) => date.alpha));
  for (const date of sides.seen ? dates : []) {
    date.alpha *= sides.seen * far;
    if (!env.fit && date.ax < 0) late.push(date);
    else if (!env.taken(date.box)) env.put(date);
  }
  const inner = env.held && innerDate(S, G, sides, most, env);
  if (inner) late.push({ ...inner, alpha: inner.alpha * far });
  return late;
}
/**
 * Lays the dates. Returns those that give way to the names, to be written after them where they are still free: the ones
 * on their floors' lines at the map's left side, and the one that stands alone over the box. Leaves in env.spare what may
 * stand where no date was written at all.
 */
export function layDates(S, G, env) {
  const sides = dateSides(S, G, env),
    near = closerIn(S, env);
  if (!env.held && !sides.seen) return []; // Fit leaves no room for what is not seen
  if (near < 0.5) {
    if (env.held) env.held.from = -1;
    return layCorners(S, G, sides, 1 - 2 * near, env);
  }
  env.held.inner = -1;
  return layColumn(S, G, sides, 2 * near - 1, env);
}
