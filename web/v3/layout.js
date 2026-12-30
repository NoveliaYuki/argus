// The Agents canvas geometry: a pure function from the boxes and links of
// agents-model.js to positions. Calm and stable: the Orchestrator on top,
// the coordinators in a row below it in the order of the data, each
// coordinator's workers in a column under it (by job number). A box's place
// depends only on which agents exist (and, in the Professional look, on how many
// lines their task titles take), never on their state or on the time, so
// nothing jumps when the data refreshes.

import { titleGrowth } from './pro-title.js';

/** The sizes and gaps of the Slimes diagram, in px at zoom 100%. */
export const G = {
  orch: { w: 336, h: 128 },
  coord: { w: 312, h: 132 },
  worker: { w: 264, h: 92 },
  gapX: 24, // between two coordinator groups
  gapY: 112, // between the Orchestrator row and the coordinator row
  below: 20, // between a coordinator and its first worker
  workerGap: 10,
  indent: 36, // the workers' column is indented under the coordinator
  tuck: true, // the Orchestrator moves left so that its jobs end over the coordinators
  pad: 48,
  bus: 44, // the horizontal run of an order line, below the Orchestrator
  vaultBus: 26, // and of a request line, above it
  // Where the two lines of one card come down, from its left edge: far enough
  // apart for either chip, and both clear of the "Needs you" tag.
  orderAt: 28,
  vaultAt: 160,
  // How far from the Orchestrator's sides a line may start: clear of the card's
  // round corners, also the arrow of a request, `aside` to the left of it.
  lead: 48,
  // The chips' centres above the card's top edge: the request's over the order's.
  chipClear: 26,
  vaultClear: 52,
  chipW: 210, // the widest a chip is drawn (agents.css)
};

// A card with nothing to say (no task) is one row; one with a task is two, and
// grows by the further lines of its title (pro-title.js).
const PRO_H = { solo: 28, busy: 54, orch: 80, quiet: 46 };
/** Whether a box has no task to show. */
export const isSolo = (b) => b.type !== 'orchestrator' && !b.task && !b.taskId;
/** Whether the Orchestrator has nothing to show between its name and its counts. */
export const isQuiet = (b) => b.type === 'orchestrator' && !b.task && !b.taskId && !b.started;
/** The sizes of the Professional skin: generous cards and text that stay readable when zoomed out. */
export const G_PRO = {
  orch: { w: 240, h: PRO_H.orch },
  coord: { w: 210, h: PRO_H.busy },
  worker: { w: 196, h: PRO_H.busy },
  /** A card's height by what it has to say. */
  heightOf: (b, kind) => {
    if (kind === 'orch') return isQuiet(b) ? PRO_H.quiet : PRO_H.orch + titleGrowth(b, G_PRO.orch.w);
    return isSolo(b) ? PRO_H.solo : PRO_H.busy + titleGrowth(b, G_PRO[kind].w);
  },
  gapX: 18,
  gapY: 104, // room for both chips above a card, clear of the "Needs you" tag
  below: 16,
  workerGap: 6,
  indent: 14,
  pad: 32,
  bus: 26,
  vaultBus: 18, // its corner begins behind the arrow
  orderAt: 84, // left of the "Needs you" tag, and the request's line right of it
  aloneAt: 84,
  vaultAt: 202,
  lead: 42,
  chipClear: 32,
  vaultClear: 60,
  chipW: 156,
};

/**
 * G_PRO under a finger: a one-line card is taller, 44 px at the zoom a phone's
 * first view starts at (canvas-fit.js). Its words stay in its middle.
 */
export const G_PRO_TOUCH = {
  ...G_PRO,
  /** A one-line card is 44 px high. */
  heightOf: (b, kind) => (isSolo(b) ? 44 : G_PRO.heightOf(b, kind)),
};

const CORNER = 14; // the radius of a line's corners
const ASIDE = 22; // a request arrives so far left of where an order would start
const TURN = 16; // the shortest step to the side: a smaller one would look like a kink

// Where an order for a card at cx leaves the Orchestrator's card `a`.
function start(cx, a, lead) {
  const at = clamp(cx, a.x + lead, a.x + a.w - lead);
  return Math.abs(at - cx) < TURN ? cx : at;
}
// Where a request that comes up at vx arrives under the Orchestrator's card `b`:
// a little left of the order lines, or straight above when there is no room for that.
function arrival(vx, b, lead) {
  const least = b.x + lead - ASIDE;
  const at = Math.min(vx, b.x + b.w - lead) - ASIDE;
  if (at >= least) return at;
  if (vx >= least) return vx;
  return Math.max(least, vx + TURN);
}

/** @typedef {Omit<typeof G, 'tuck'> & { tuck?: boolean, aloneAt?: number, heightOf?: typeof G_PRO.heightOf }} Geometry */
/** @typedef {{ x: number, y: number, w: number, h: number }} Place */

const heightOf = (b, kind, g) => (g.heightOf ? g.heightOf(b, kind) : g[kind].h);
const workersOf = (boxes, id) => boxes.filter((b) => b.type === 'worker' && b.parent === id);

// The coordinators in a row, each with its workers in a column under it. Says
// where the row ends and how low the columns reach (maxY comes in as the least).
function placeColumns(pos, boxes, coords, rowY, maxY, g) {
  let x = g.pad;
  for (const c of coords) {
    const ch = heightOf(c, 'coord', g);
    pos.set(c.id, { x, y: rowY, w: g.coord.w, h: ch });
    let y = rowY + ch + g.below;
    for (const w of workersOf(boxes, c.id)) {
      const wh = heightOf(w, 'worker', g);
      pos.set(w.id, { x: x + g.indent, y, w: g.worker.w, h: wh });
      y += wh + g.workerGap;
    }
    maxY = Math.max(maxY, y - g.workerGap, rowY + ch);
    x += Math.max(g.coord.w, g.indent + g.worker.w) + g.gapX;
  }
  return { rowEnd: coords.length ? x - g.gapX : g.pad, maxY };
}

// The Orchestrator over the middle of the row, its own jobs to its right, in
// its row. Says where the last of them ends.
function placeTop(pos, orch, jobs, rowEnd, orchH, g) {
  const span = Math.max(rowEnd - g.pad, g.orch.w);
  let ox = g.pad + Math.round((span - g.orch.w) / 2);
  // The row of the Orchestrator and its jobs makes the diagram no wider than
  // the coordinators do, where it fits.
  if (g.tuck && jobs.length) {
    const row = g.orch.w + g.gapX + jobs.length * (g.worker.w + g.workerGap * 2) - g.workerGap * 2;
    ox = Math.max(g.pad, Math.min(ox, rowEnd - row));
  }
  pos.set(orch.id, { x: ox, y: g.pad, w: g.orch.w, h: orchH });
  let wx = ox + g.orch.w + g.gapX;
  for (const w of jobs) {
    const wh = heightOf(w, 'worker', g);
    pos.set(w.id, { x: wx, y: g.pad + Math.round((orchH - wh) / 2), w: g.worker.w, h: wh });
    wx += g.worker.w + g.workerGap * 2;
  }
  return wx - g.workerGap * 2;
}

// An order comes down from the Orchestrator (a) to a card (b). Alone it comes
// down the card's middle, unless the "Needs you" tag reaches there.
function orderLine(a, b, asked, g) {
  const cx = Math.round(b.x + (asked ? g.orderAt : g.aloneAt || b.w / 2));
  const ax = Math.round(start(cx, a, g.lead));
  const busY = a.y + a.h + g.bus;
  return {
    path: [
      [ax, a.y + a.h],
      [ax, busY],
      [cx, busY],
      [cx, b.y],
    ],
    // the chip sits on the line, on its last vertical run, clear above the
    // card's top edge, where the "Needs you" tag hangs
    label: { x: cx, y: b.y - g.chipClear },
    run: [cx, busY + CORNER, b.y],
  };
}

// A request goes from the coordinator (a) up to the Orchestrator (b), a little
// left of the order lines.
function vaultLine(a, b, g) {
  const vx = Math.round(a.x + g.vaultAt);
  const ax = Math.round(arrival(vx, b, g.lead));
  const busY = b.y + b.h + g.vaultBus;
  return {
    path: [
      [vx, a.y],
      [vx, busY],
      [ax, busY],
      [ax, b.y + b.h],
    ],
    label: { x: vx, y: a.y - g.vaultClear },
    run: [vx, b.y + b.h + g.bus + CORNER, a.y],
  };
}

// A job's line: the Orchestrator's goes straight out of its right side, a
// coordinator's down its column.
function jobLine(a, b, fromTop) {
  const ay = a.y + Math.round(a.h / 2);
  const by = b.y + Math.round(b.h / 2);
  if (fromTop) {
    return [
      [a.x + a.w, ay],
      [b.x, by],
    ];
  }
  const sx = a.x + 18;
  return [
    [sx, a.y + a.h],
    [sx, by],
    [b.x, by],
  ];
}

// The paths of the links, the places of their chips, and in runs what of an
// order's or a request's line is its alone, as [x, from y, to y]: its upright
// run at the card, below the corner of the order it came by (the lower of the
// two runs across). Only there does the line answer the pointer.
function linkLines(links, pos, g) {
  const asks = new Set(links.filter((l) => l.type === 'vault').map((l) => l.from));
  const paths = new Map();
  const labels = new Map();
  const runs = new Map();
  for (const l of links) {
    const a = pos.get(l.from);
    const b = pos.get(l.to);
    if (!a || !b) continue;
    if (l.type === 'worker') {
      paths.set(l.id, jobLine(a, b, l.from === 'orchestrator'));
      continue;
    }
    if (l.type !== 'order' && l.type !== 'vault') continue;
    const line = l.type === 'order' ? orderLine(a, b, asks.has(l.to), g) : vaultLine(a, b, g);
    paths.set(l.id, line.path);
    labels.set(l.id, line.label);
    runs.set(l.id, line.run);
  }
  return { paths, labels, runs };
}

/**
 * Where every box stands and how every link runs, and the size of the whole.
 *
 * @param {Geometry} [g]
 */
export function layout(boxes, links, g = G) {
  /** @type {Map<string, Place>} */
  const pos = new Map();
  const orch = boxes.find((b) => b.type === 'orchestrator') || null;
  const coords = boxes.filter((b) => b.type === 'coordinator');
  const orchH = orch ? heightOf(orch, 'orch', g) : 0;
  const rowY = orch ? g.pad + orchH + g.gapY : g.pad;
  const { rowEnd, maxY } = placeColumns(pos, boxes, coords, rowY, orch ? g.pad + orchH : g.pad, g);
  let width = Math.max(rowEnd, g.pad + g.orch.w);
  // Room for a request's chip in the last column, asked or not, so that the fit
  // does not change when a request opens or closes.
  if (coords.length)
    width = Math.max(width, /** @type {Place} */ (pos.get(coords[coords.length - 1].id)).x + g.vaultAt + g.chipW / 2 + 4 - G.pad);
  if (orch) width = Math.max(width, placeTop(pos, orch, workersOf(boxes, orch.id), rowEnd, orchH, g));
  return { pos, ...linkLines(links, pos, g), width: Math.round(width + G.pad), height: Math.round(maxY + G.pad) };
}

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** A polyline with rounded corners as an SVG path. */
export function roundedPath(pts, r = CORNER) {
  if (pts.length < 2) return '';
  let d = 'M' + pts[0][0] + ' ' + pts[0][1];
  for (let i = 1; i < pts.length - 1; i++) {
    const [px, py] = pts[i - 1];
    const [cx, cy] = pts[i];
    const [nx, ny] = pts[i + 1];
    const l1 = Math.hypot(cx - px, cy - py);
    const l2 = Math.hypot(nx - cx, ny - cy);
    const rr = Math.min(r, l1 / 2, l2 / 2);
    if (rr < 1) {
      d += 'L' + cx + ' ' + cy;
      continue;
    }
    const ax = cx + ((px - cx) / l1) * rr;
    const ay = cy + ((py - cy) / l1) * rr;
    const bx = cx + ((nx - cx) / l2) * rr;
    const by = cy + ((ny - cy) / l2) * rr;
    d += 'L' + ax + ' ' + ay + 'Q' + cx + ' ' + cy + ' ' + bx + ' ' + by;
  }
  const last = pts[pts.length - 1];
  return d + 'L' + last[0] + ' ' + last[1];
}
