// Memory: the table the map shows, in the world and with no camera: what a column, a row and a floor are, how large each
// is, and the places of a cell's marks inside the box its floor has room for.

import { dateWords, dayNumber, todayNumber, KINDS, shelvesOf, columnOf, rowOf } from './common.js';
import { DEFAULT_VIEW, clamp } from './map-camera.js';

// A mark's place on the screen at the start view: its outline reaches MARK_REACH radii from the centre, and
// neighbours keep MIN_GAP_PX clear. Every mark has the radius MARK_PX (size says nothing about a note): a cell
// without the room for them side by side draws them in one run along its column, overlapping at most down to
// TIGHT_PX between centres; two or three notes always do. Only four or more that do not fit that way show one
// crowd mark with their number instead.
export const MARK_REACH = 1.43;
export const MARK_PX = 5,
  MIN_GAP_PX = 1.5;
export const SLOT = 2 * MARK_PX * MARK_REACH + MIN_GAP_PX; // centre to centre of two marks
export const TIGHT_PX = 6,
  TIGHT_MOST = 6; // closest centres of two overlapping marks (40 % of a mark), the longest such run
const ACROSS_CAP = 8; // a column grows by the room of this many marks across, at most
const EXTRA_SHARE = 0.4; // all the columns together grow by this share of their base widths, at most
const ROW_DEPTH_SHARE = 0.46 / 3; // a row is at least this deep, as a share of the floor's width (the same for any number of rows)
const LEVEL_STEP_SHARE = 0.55; // a level's height as a share of three rows' depth seen at the start pitch
const HDR_HEIGHT_SHARE = 0.062; // the column names' strips are at least this deep, as a share of the table's height
const LEVEL_STEP_ROWS = 3; // a level's height does not grow with the number of rows
const APART_SHARE = 0.07; // "Earlier" and "Later" stand at least this share of the table's height off the dates
const TALL_SHARE = 0.68; // the table is at most this tall for its width (many levels stand closer), so it fits by both
const NARROW_TALL_SHARE = 1.15; // on a narrow map the table stands taller
const dayStr = (n) => new Date(n * 86400000).toISOString().slice(0, 10);
// The date axis holds the ordinary dates: from the newest that is at most AHEAD_DAYS from today, back to the first gap
// over a year that has fewer notes before it than after it (a long pause alone does not end it). It goes up to today,
// or to the newest ordinary date when that is later than today or over a year old.
// A floor is a day under DAYS_UNDER days of axis, a week up to two years, a month beyond; FLOORS_MOST in all. A date
// outside the axis is never put on a dated floor: "Earlier" under it holds the older and the unreadable ones, "Later"
// over it the later ones, each floor only when a note needs it.
const GAP_DAYS = 366,
  AHEAD_DAYS = 31,
  DAYS_UNDER = 14,
  WEEKS_UP_TO = 2 * GAP_DAYS,
  FLOORS_MOST = 120;
// The number of the day's month, and the number of its week (weeks begin on Monday).
const monthOf = (d) => {
  if (!Number.isFinite(d)) return NaN;
  const t = new Date(d * 86400000);
  return t.getUTCFullYear() * 12 + t.getUTCMonth();
};
const weekOf = (d) => Math.floor((d + 3) / 7);
const UNITS = { day: (d) => d, week: weekOf, month: monthOf };
// What one floor of the axis is called, `k` its day, week or month: a week's year is said only when it is not today's.
// `now` marks the floor that holds today.
function floorName(k, unit, today) {
  const now = k === UNITS[unit](today);
  if (unit === 'month') {
    const y = String(Math.floor(k / 12)).padStart(4, '0'),
      m = String((((k % 12) + 12) % 12) + 1).padStart(2, '0');
    return { text: now ? 'This month' : dateWords(`${y}-${m}-01`).slice(2), now };
  }
  const from = unit === 'week' ? k * 7 - 3 : k,
    date = dateWords(dayStr(from));
  if (unit === 'day') return { text: now ? date + ' · today' : date, now };
  const year = dayStr(from).slice(0, 4) === dayStr(today).slice(0, 4);
  return { text: now ? 'This week' : 'Week of ' + (year ? date.slice(0, -5) : date), now };
}

/** What does not depend on the size of the grid: the columns, the cells, the levels. */
export function tableModel(nodes) {
  const cols = KINDS.map((k) => k.key),
    N = cols.length,
    rows = shelvesOf(nodes);
  const CW0 = clamp(900 / N, 40, 120),
    RD0 = clamp(CW0 * 1.15, 56, 120);
  const today = todayNumber(),
    dates = nodes.map((n) => dayNumber(n.date)),
    { bands, floorOf } = dateAxis(dates, today);
  const nL = bands.length;
  const cells = new Map(),
    most = cols.map(() => 0),
    inRow = new Map();
  for (const [i, n] of nodes.entries()) {
    const c = columnOf(n),
      r = rowOf(n, rows),
      layer = floorOf(dates[i]);
    const key = [c, r, layer].join('|');
    if (!cells.has(key)) cells.set(key, []);
    cells.get(key).push(n);
    // a column is as wide as if every note were in force: one that expires or is replaced moves no column
    const wide = [c, rowOf({ confidence: n.confidence }, rows), layer].join('|');
    inRow.set(wide, (inRow.get(wide) || 0) + 1);
    most[c] = Math.max(most[c], inRow.get(wide));
  }
  // a level's height follows the base depth of a row, not the busiest cell: rows deepen, levels stay
  const STEP = LEVEL_STEP_ROWS * RD0 * Math.tan(DEFAULT_VIEW.pitch) * LEVEL_STEP_SHARE;
  return { cols, rows, N, CW0, RD0, nL, cells, most, bands, STEP, today };
}
/**
 * The table when one step of the grid is gx wide, for a `small` map or not: a column is its base width plus the room of its busiest
 * cell's marks across (at most ACROSS_CAP), the rows are as deep as the floor needs to be.
 */
export function tableGeo(M, gx, small) {
  const room = M.most.map((m) => Math.min(m, ACROSS_CAP) * gx),
    grow = Math.min(
      1,
      (EXTRA_SHARE * M.N * M.CW0) /
        Math.max(
          1e-9,
          room.reduce((a, b) => a + b, 0),
        ),
    );
  const colW = room.map((r) => M.CW0 + r * grow),
    colX = [];
  let W = 0;
  M.cols.forEach((key, i) => {
    colX.push(W);
    W += colW[i];
  });
  const RD = Math.max(M.RD0, ROW_DEPTH_SHARE * W);
  // the room over or under "Earlier" and "Later", so their names are not crowded out however close the floors stand:
  // `more` of a floor's step each. The height bound counts them.
  const apart = M.bands.map((b, i) => !!i && (b.apart || M.bands[i - 1].apart)),
    more = Math.max(0, APART_SHARE * M.nL - 1);
  const STEP = Math.min(M.STEP, ((small ? NARROW_TALL_SHARE : TALL_SHARE) * W) / (M.nL + more * apart.filter(Boolean).length));
  const gaps = apart.map((a) => (a ? more * STEP : 0));
  const H = gaps.reduce((a, b) => a + b, STEP * M.nL),
    yF = -H / 2;
  // the strips the column names stand on: deeper under a tall table, which is seen smaller, so a name still fits on it
  const HDR = Math.max(clamp(RD * 0.3, 16, 28), H * HDR_HEIGHT_SHARE);
  const zF = (M.rows.length / 2) * RD,
    zB = -zF;
  let y = yF;
  const bands = M.bands.map((b, i) => ({ y: (y += STEP + gaps[i]), ...b }));
  return {
    today: M.today,
    cols: M.cols,
    rows: M.rows,
    N: M.N,
    colW,
    RD,
    HDR,
    colX,
    x0: -W / 2,
    x1: W / 2,
    zF,
    zB,
    yF,
    yTop: H / 2,
    STEP,
    bands,
    W,
    H,
    radius: Math.max(120, Math.hypot(W, H, zF - zB) / 2),
  };
}
// [left, right] of the convex polygon on the horizontal line at y, or null.
const spanY = (/** @type {number[][]} */ poly, /** @type {number} */ y) => {
  let lo = Infinity,
    hi = -Infinity;
  for (let i = 0; i < poly.length; i++) {
    const [x1, y1] = poly[i],
      [x2, y2] = poly[(i + 1) % poly.length];
    if (y < Math.min(y1, y2) - 1e-9 || y > Math.max(y1, y2) + 1e-9) continue;
    for (const x of y2 === y1 ? [x1, x2] : [x1 + ((x2 - x1) * (y - y1)) / (y2 - y1)]) {
      lo = Math.min(lo, x);
      hi = Math.max(hi, x);
    }
  }
  return lo <= hi ? [lo, hi] : null;
};
// The box between the heights t < b, inside the quad.
const boxBetween = (poly, t, b) => {
  const st = spanY(poly, t),
    sb = spanY(poly, b);
  if (!st || !sb) return null;
  const x0 = Math.max(st[0], sb[0]),
    w = Math.min(st[1], sb[1]) - x0;
  return w > 0 && b > t ? { x0, y0: t, w, h: b - t } : null;
};
// [top, bottom] of the convex polygon on the vertical line at x, or null.
const spanX = (poly, x) =>
  spanY(
    poly.map(([px, py]) => [py, px]),
    x,
  );
/**
 * One cell's marks as spots on the screen (at the start view), from the cell's box (innerBox): a grid with the
 * marks apart, centred in the box. `cap` is how many the box holds; a single note is shown whatever the room.
 */
export function cellLayout(n, poly) {
  const box = innerBox(poly, n);
  const mid = box
    ? [box.x0 + box.w / 2, box.y0 + box.h / 2]
    : [poly.reduce((a, p) => a + p[0], 0) / poly.length, poly.reduce((a, p) => a + p[1], 0) / poly.length];
  const cap = box ? Math.floor(box.w / SLOT + 1e-9) * Math.floor(box.h / SLOT + 1e-9) : 0;
  const across = box ? Math.max(1, Math.floor(box.w / SLOT + 1e-9)) : 1;
  // k marks of the grid, k <= max(cap, 1): as few rows as the width asks, spread as far as the box allows
  const grid = (k) => {
    const c = Math.min(across, k),
      rows = Math.ceil(k / c),
      px = c > 1 ? Math.min(SLOT * 1.3, /** @type {Room} */ (box).w / c) : 0,
      py = rows > 1 ? Math.min(SLOT * 1.3, /** @type {Room} */ (box).h / rows) : 0;
    return Array.from({ length: k }, (_, i) => {
      const row = Math.floor(i / c),
        inRow = Math.min(c, k - row * c);
      return [mid[0] + (i - row * c - (inRow - 1) / 2) * px, mid[1] + (row - (rows - 1) / 2) * py];
    });
  };
  return { grid, mid, cap, fits: Math.max(cap, 1), box };
}

// The notes of a list of days (in order) that the axis begins with and ends at: from the first gap over a year that has
// fewer notes before it than after it.
function ordinaryDays(days, today) {
  let i = days.length - 1;
  while (i > 0 && !(days[i] - days[i - 1] > GAP_DAYS && i < days.length - i)) i--;
  return days.length ? { first: days[i], newest: days[days.length - 1] } : { first: today, newest: today };
}
const unitFor = (days) => (days < DAYS_UNDER ? 'day' : days <= WEEKS_UP_TO ? 'week' : 'month');
// The floors, bottom to top, and the floor a day stands on.
function dateAxis(dates, today) {
  const later = (d) => d > today + AHEAD_DAYS;
  const { first, newest } = ordinaryDays(
    dates.filter((d) => d <= today + AHEAD_DAYS).sort((a, b) => a - b),
    today,
  );
  const end = newest > today || today - newest > GAP_DAYS ? newest : today;
  const unit = unitFor(end - first),
    of = UNITS[unit];
  const top = of(end),
    over = dates.some(later);
  let low = of(first),
    under = dates.some((d) => !(of(d) >= low));
  if (top - low + 1 + under + over > FLOORS_MOST) {
    low = top + 1 - (FLOORS_MOST - 1 - over);
    under = true;
  }
  const bands = Array.from({ length: top - low + 1 }, (_, k) => floorName(low + k, unit, today));
  if (under) bands.unshift({ text: 'Earlier', now: false, apart: true });
  if (over) bands.push({ text: 'Later', now: false, apart: true });
  return { bands, floorOf: (d) => (later(d) ? bands.length - 1 : of(d) >= low ? of(d) - low + (under ? 1 : 0) : 0) };
}

// The room of a cell is measured where it is seen: at the start view its floor is a convex quadrilateral on the
// screen (near cells are bigger than far ones, the quad is skewed by the yaw). innerBox takes, directly from the
// four corners, an axis-aligned box inside it: between two corner heights (or the height where a box that ends at
// a corner height has the most area), left and right are the inner ones of the quad's edges at its top and bottom.
// No scan: a handful of candidate boxes, all computed from the corners.
/** @typedef {{ x0: number, y0: number, w: number, h: number, key?: number[] }} Room  a box inside a cell's floor */
// The heights of the boxes that end at the near (bottom) or far (top) middle height `ys[2]` or `ys[1]`: the width changes
// linearly with the height there, so the area u * (w + s * u) has its largest at u = -w / (2 s), directly.
function middleHeights(poly, ys) {
  const a = spanY(poly, ys[1]),
    b = spanY(poly, ys[2]),
    deep = ys[2] - ys[1];
  if (!a || !b || deep < 1e-9) return [];
  const from = (/** @type {number[]} */ p, /** @type {number[]} */ q) => {
    const w0 = p[1] - p[0],
      s = (q[1] - q[0] - w0) / deep; // width per unit of height moved away
    return s < 0 ? clamp(-w0 / (2 * s), 0, deep) : deep;
  };
  return [
    [ys[2] - from(b, a), ys[2]],
    [ys[1], ys[1] + from(a, b)],
  ];
}
function innerBoxY(/** @type {number[][]} */ poly) {
  const ys = poly.map((p) => p[1]).sort((a, b) => a - b),
    cand = [];
  for (let i = 0; i < 4; i++) for (let j = i + 1; j < 4; j++) cand.push([ys[i], ys[j]]);
  cand.push(...middleHeights(poly, ys));
  let best = /** @type {Room | null} */ (null);
  for (const [t, b] of cand) {
    const bx = boxBetween(poly, t, b);
    if (bx && (!best || bx.w * bx.h > best.w * best.h)) best = bx;
  }
  return best;
}
// The height of the quad is a concave piecewise-linear function of x, so a box of a given width stands tallest where
// one of its sides is at a corner: those are the candidates for a few widths (whole marks side by side).
function boxesByWidth(poly) {
  const cands = /** @type {Room[]} */ ([]);
  const add = (x0, w) => {
    const a = spanX(poly, x0),
      b = spanX(poly, x0 + w);
    if (!a || !b) return;
    const y0 = Math.max(a[0], b[0]),
      h = Math.min(a[1], b[1]) - y0;
    if (w > 0 && h > 0) cands.push({ x0, y0, w, h });
  };
  for (const w of [1, 2, 3, 4, 5, 6].map((k) => k * SLOT))
    for (const [x] of poly) {
      add(x, w);
      add(x - w, w);
    }
  return cands;
}
// The same by heights: the widest box of a whole number of marks' height, standing on a corner height (top or bottom).
const boxesByHeight = (poly) =>
  [1, 2, 3, 4]
    .map((k) => k * SLOT)
    .flatMap((h) => poly.flatMap(([, y]) => [boxBetween(poly, y, y + h), boxBetween(poly, y - h, y - h + h)]))
    .filter((bx) => bx !== null);
// In a shallow quad the widest box of a height may stand between two corners: its width is concave in its top.
function widestOf(poly, h) {
  const ys = poly.map((q) => q[1]),
    width = (t) => boxBetween(poly, t, t + h)?.w ?? -1;
  let lo = Math.min(...ys),
    hi = Math.max(...ys) - h;
  for (let i = 0; i < 24 && hi > lo; i++) {
    const a = lo + (hi - lo) / 3,
      b = hi - (hi - lo) / 3;
    if (width(a) < width(b)) lo = a;
    else hi = b;
  }
  return boxBetween(poly, lo, lo + h);
}
// The box that holds the most of the cell's marks, then has the largest area, of all these.
function innerBox(poly, n) {
  const xs = poly.map((q) => q[0]),
    left = Math.min(...xs),
    right = Math.max(...xs),
    turned = innerBoxY(poly.map(([x, y]) => [y, x]));
  const cands = [
    ...boxesByWidth(poly),
    ...boxesByHeight(poly),
    widestOf(poly, SLOT),
    widestOf(poly, 2 * SLOT),
    innerBoxY(poly),
    turned && { x0: turned.y0, y0: turned.x0, w: turned.h, h: turned.w },
  ];
  const cap = (b) => Math.floor(b.w / SLOT + 1e-9) * Math.floor(b.h / SLOT + 1e-9);
  let best = /** @type {(Room & { key: number[] }) | null} */ (null);
  for (const b of cands) {
    if (!b || b.x0 < left - 1e-6 || b.x0 + b.w > right + 1e-6) continue;
    // room for as many of this cell's notes as can be, then the largest
    const key = [Math.min(n, cap(b)), b.w * b.h];
    const d = best ? key.findIndex((v, i) => v !== best?.key[i]) : 0;
    if (!best || (d >= 0 && key[d] > best.key[d])) best = { ...b, key };
  }
  return best;
}
