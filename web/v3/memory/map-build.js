// Memory: the map's table as it stands for the notes there are: built from all of them, the camera's distance found where
// all of it is seen, the marks laid out in their cells, and which of them a filter leaves.

import { authorStyle, registerAuthors, relatedOf, retired } from './common.js';
import { DEFAULT_VIEW, at, clamp, floorPoint, narrow, project, startScale, updateCam } from './map-camera.js';
import { MARK_PX, SLOT, TIGHT_MOST, TIGHT_PX, cellLayout, tableGeo, tableModel } from './map-table.js';
import { dateWidth, hits, layDates, layNames, meets, slidOx } from './map-places.js';

/**
 * @typedef {import('./map3d.js').Cell} Cell
 * @typedef {import('./map3d.js').Item} Item
 */

const FIT_TURNS = 12,
  FIT_TILT = 0.6; // the turns and the tilt Fit leaves room for
const NARROW_TOP = 56; // the room of the two buttons over the table of a narrow map

// The notes linked to one: its related ones, and after them any other a line joins it to.
function linkedTo(S, id) {
  const related = relatedOf(id, S.nodes, S.rawEdges),
    have = new Set([id, ...related.map((l) => l.id)]);
  for (const e of S.links) {
    const other = e.from === id ? e.to : e.to === id ? e.from : null;
    if (other && !have.has(other)) {
      have.add(other);
      related.push({ id: other, type: e.type });
    }
  }
  return related.filter((l) => S.items.has(l.id));
}
/** Finds the notes linked to the chosen one. */
export function paintSelection(S) {
  S.linked = S.selected ? linkedTo(S, S.selected) : [];
  S.linkedSet = new Set(S.linked.map((l) => l.id));
  S.fade.titles.clear(); // other notes are linked: their titles find their places anew
  S.fade.chosen = null;
  S.fade.fresh = true;
}
/** The notes linked to the chosen one that a filter leaves. */
export const linkedShown = (S) => S.linked.filter((l) => !(/** @type {Item} */ (S.items.get(l.id)).out));
/** Do two sets hold the same? */
export const sameSet = (a, b) => a === b || (!!a && !!b && a.size === b.size && [...a].every((x) => b.has(x)));
// The authors of a crowd's notes, the one with most first, and of equals the first by name.
function authorsOf(items) {
  const count = new Map();
  for (const { data } of items) count.set(data.owner, (count.get(data.owner) || 0) + 1);
  return [...count].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([owner]) => owner);
}
const FACES = 3; // how many of its authors a crowd shows
// One of them as a crowd shows it: in outline only when none of this author's notes in it is in force.
const faceOf = (owner, shown) => ({
  owner,
  hollow: !shown.some(({ data }) => data.owner === owner && !retired(data)),
  ...authorStyle(owner),
});
/** Marks which notes the filters leave. */
export function paintVisibility(S) {
  const v = S.visible;
  for (const [id, it] of S.items) it.out = !!v && !v.has(id);
  // the floor tiles shaded as used: those where a note stands (a filter leaves the shading alone)
  S.used = new Set(S.list.map((it) => it.cell.slice(0, it.cell.lastIndexOf('|'))));
  // each cell's shown notes stand apart, or, past its room, all at one place as a crowd mark
  for (const cell of S.cells) {
    const shown = cell.items.filter((it) => !it.out),
      crowd = shown.length > cell.fits ? shown.length : 0,
      authors = crowd ? authorsOf(shown) : [],
      faces = authors.slice(0, FACES).map((owner) => faceOf(owner, shown));
    shown.forEach((it, i) => {
      const [x, z] = crowd ? cell.mid : cell.grids[shown.length - 1][i];
      it.x = x;
      it.z = z;
      it.crowd = crowd;
      it.alone = authors.length === 1;
      it.faces = faces;
      it.authors = authors.length;
    });
  }
}
/** Takes the map's size as it stands; false when it has none, or the one already taken. */
export function measure(S) {
  const r = S.root.getBoundingClientRect();
  S.shown = r.width > 0 && r.height > 0;
  if (!S.shown) return false;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  if (S.set && r.width === S.w && r.height === S.h && dpr === S.dpr) return false;
  S.w = r.width;
  S.h = r.height;
  S.dpr = dpr;
  S.canvas.width = Math.round(S.w * S.dpr);
  S.canvas.height = Math.round(S.h * S.dpr);
  S.canvas.style.width = S.w + 'px';
  S.canvas.style.height = S.h + 'px';
  const c = S.controls.getBoundingClientRect();
  S.ctl = c.width ? { x: c.left - r.left, y: c.top - r.top, w: c.width, h: c.height } : null;
  S.set = true;
  return true;
}

/** Points the camera from `yaw` and `pitch` at the table's centre, `dist` off. */
function lookFrom(S, yaw, pitch, dist) {
  Object.assign(S.cam, { yaw, pitch, dist, tx: 0, ty: 0, tz: 0 });
  updateCam(S);
}
// The points that have to be seen: the corners of the table's box and of the strips the column names stand on.
function drawnPoints(G) {
  const pts = [];
  for (const x of [G.x0, G.x1]) {
    for (const y of [G.yF, G.yTop]) for (const z of [G.zF, G.zB]) pts.push([x, y, z]);
    pts.push([x, G.yF, G.zF + G.HDR]);
  }
  return pts;
}
// Is all of the table with its dates and names inside the map, at the start view from the distance d, and under neither
// button? Keeps in `room` how far from the map's middle the table's centre then stands.
function fitsFrom(S, G, room, d) {
  const mx = 9,
    my = 16,
    myTop = narrow(S) ? NARROW_TOP : my;
  S.ox = 0;
  S.oy = 0;
  lookFrom(S, DEFAULT_VIEW.yaw, DEFAULT_VIEW.pitch, d);
  let l = Infinity,
    r = -Infinity,
    t = Infinity,
    b = -Infinity;
  const seen = [];
  const take = (x, y, w, h) => {
    l = Math.min(l, x - mx);
    r = Math.max(r, x + w + mx);
    t = Math.min(t, y);
    b = Math.max(b, y + h);
    seen.push({ x, y, w, h });
  };
  for (const q of room.pts) {
    if (!project(S, q[0], q[1], q[2])) return false;
    take(S.out[0], S.out[1], 0, 0);
  }
  const boxes = [];
  const env = {
    fit: true,
    dist: d,
    marks: () => false,
    boxes: () => boxes,
    taken: (bx) => hits(boxes, bx),
    put: (p) => boxes.push(p.box),
  };
  layDates(S, G, env);
  layNames(S, G, env);
  for (const bx of boxes) take(bx.x, bx.y, bx.w, bx.h);
  room.shift = (S.w - l - r) / 2;
  room.drop = (myTop + S.h - my - t - b) / 2;
  // what is seen is kept a few pixels off the buttons
  const covered = (q) => S.ctl && meets(S.ctl, { x: q.x + room.shift - 4, y: q.y + room.drop - 4, w: q.w + 8, h: q.h + 8 });
  return r - l <= S.w && b - t <= S.h - myTop - my && !seen.some(covered);
}
// Has every date (and name) its place outside the table and inside the map when the table, seen from `d`, is turned
// all the way round and tilted as far again toward a look from above?
function clearFrom(S, G, room, d, names) {
  fitsFrom(S, G, room, d);
  S.fitOx = room.shift;
  const { yaw, pitch } = DEFAULT_VIEW,
    views = [pitch, pitch + FIT_TILT].flatMap((p) => Array.from({ length: FIT_TURNS }, (_, k) => [yaw + (k * 2 * Math.PI) / FIT_TURNS, p]));
  return views.every(([y, p]) => {
    S.ox = 0;
    S.oy = room.drop;
    lookFrom(S, y, p, d);
    S.ox = slidOx(S, G, d);
    const env = { fit: false, dist: d, cut: false, marks: () => false, boxes: () => [], taken: () => false, put: () => {} };
    layDates(S, G, env);
    if (names && !env.cut) layNames(S, G, env);
    return !env.cut;
  });
}
// From `far` the nearest distance where every turn is clear, in steps of 4 %; further off only while the floor still holds
// its names. Null where there is none.
function clearDist(S, G, room, far, names) {
  let lo = 0,
    hi = 20;
  if (!clearFrom(S, G, room, far * 1.8, names)) return null;
  while (lo < hi) {
    const k = (lo + hi) >> 1;
    if (clearFrom(S, G, room, far * (1 + k * 0.04), names)) hi = k;
    else lo = k + 1;
  }
  return far * (1 + hi * 0.04);
}
/**
 * The smallest distance at which the whole table, its dates and its names are inside the map at the start view and
 * under neither button, and in S.fitOx and S.fitOy how far from the map's middle the table's centre then stands so
 * that all that is seen is in the middle. The dates and names are laid out as a frame lays them, at each distance
 * tried. With `turns`, far enough to leave them their room all the way round.
 */
function fitDistFor(S, G, turns) {
  if (turns) S.searches++;
  const save = { ...S.cam },
    { ox, oy } = S,
    room = { pts: drawnPoints(G), shift: 0, drop: 0 };
  let near = G.radius * 0.2,
    far = G.radius * 12;
  for (let i = 0; i < 32; i++) {
    const d = (near + far) / 2;
    if (fitsFrom(S, G, room, d)) far = d;
    else near = d;
  }
  // Where no distance clears the names too, the dates come first: they are never put on the box.
  if (turns && !narrow(S)) far = clearDist(S, G, room, far, true) || clearDist(S, G, room, far, false) || far;
  fitsFrom(S, G, room, far);
  S.fitOx = room.shift;
  S.fitOy = room.drop;
  Object.assign(S.cam, save);
  S.ox = ox;
  S.oy = oy;
  updateCam(S);
  return far;
}

// The table's geometry for these notes, and the distance and place of the fit.
function sizedGeo(S, M) {
  const slot = SLOT * 1.04;
  // The widest table the columns can have (every column's extra room at its cap) has the smallest scale at the
  // start view; the step of the grid in world units that puts neighbouring marks `slot` px apart there follows
  // directly from that scale, and a narrower table is seen bigger, so its marks stand at least `slot` apart.
  // Two direct steps, no iteration. The step only sizes the columns; the marks are placed per cell. For it the
  // distance where the start view alone fits is enough; the one that also leaves every turn its room is looked for
  // once, for the table that is built, and Fit goes back to it.
  const small = narrow(S),
    most = tableGeo(M, 1e9, small),
    widest = startScale(S, most, fitDistFor(S, most, false));
  const G = tableGeo(M, slot / (Math.hypot(widest.ux[0], widest.ux[1]) * widest.kmin), small);
  S.fitDist = fitDistFor(S, G, true);
  S.ox = S.fitOx;
  S.oy = S.fitOy;
  S.dateW = dateWidth(S, G);
  return G;
}
// The places of a cell's marks, laid out on the screen as seen at the start view and put back on the floor.
function newCell(S, G, key, count) {
  const [c, r, layer] = key.split('|').map(Number),
    w = G.colW[c],
    cx = G.x0 + G.colX[c] + w / 2,
    cz = G.zF - r * G.RD - G.RD / 2,
    y = G.bands[layer].y,
    x0 = cx - w / 2,
    x1 = cx + w / 2,
    z0 = cz - G.RD / 2,
    z1 = cz + G.RD / 2,
    seen = (/** @type {number[]} */ [x, z]) => at(S, x, y, z) || [0, 0];
  const lay = cellLayout(
    count,
    [
      [x0, z0],
      [x1, z0],
      [x1, z1],
      [x0, z1],
    ].map(seen),
  );
  const world = (p) => floorPoint(S, p[0], p[1], y);
  // the run along the column through the cell's middle, as long on the screen as it is seen
  const a = seen([x0, cz]),
    b = seen([x1, cz]),
    run = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  const fits = Math.max(lay.fits, Math.min(TIGHT_MOST, Math.max(3, Math.floor((run - 2 * MARK_PX) / TIGHT_PX) + 1)));
  const inRun = (k) => {
    const step = (clamp((run - 2 * MARK_PX) / (k - 1), TIGHT_PX, SLOT) * w) / run;
    return Array.from({ length: k }, (_, i) => [cx + (i - (k - 1) / 2) * step, cz]);
  };
  // the places for every number of notes a filter may leave, and the place of the crowd mark
  const places = (k) => (k <= lay.fits ? lay.grid(k).map(world) : inRun(k));
  const cell = /** @type {Cell} */ ({
    n: count,
    cap: lay.cap,
    fits,
    mid: world(lay.mid),
    grids: Array.from({ length: Math.min(count, fits) }, (_, k) => places(k + 1)),
    items: [],
  });
  return { cell, y, bx: [x0, x1], bz: [z0, z1], room: lay.box };
}
// The keys stand on no note any more: their tip would name one that is gone.
function noCursor(S) {
  S.cursor = null;
  S.tip.hidden = true;
}
// One note's mark, in the middle of its cell until paintVisibility gives it its place.
const newItem = (n, key, { cell, ...place }) =>
  /** @type {Item} */ ({
    data: n,
    cell: key,
    of: cell,
    x: cell.mid[0],
    z: cell.mid[1],
    crowd: 0,
    alone: false,
    faces: /** @type {Item['faces']} */ ([]),
    authors: 0,
    ...place,
    ...authorStyle(n.owner),
    sx: 0,
    sy: 0,
    k: 1,
    zc: 1,
    ok: false,
    pr: MARK_PX,
    alpha: 1,
    out: false,
  });
/**
 * The shelves: across = the kind (a column each), up = time (a level per day, week or month, see dateAxis),
 * front to back = reliability. Everything is built around the origin: the camera turns about it. One build.
 */
function build(S, nodes) {
  S.items = new Map();
  S.list = [];
  S.cells = [];
  S.builds++;
  // the distance of the fit is looked for with the camera's own size, and with names kept to the map's own border
  Object.assign(S, { size: 1, edge: 0 });
  if (!nodes.length) {
    S.geo = null;
    S.selected = null;
    noCursor(S);
    return;
  }
  const M = tableModel(nodes),
    G = sizedGeo(S, M),
    save = { ...S.cam };
  lookFrom(S, DEFAULT_VIEW.yaw, DEFAULT_VIEW.pitch, S.fitDist);
  registerAuthors(nodes);
  for (const [key, list] of M.cells) {
    list.sort((a, b) => (a.id < b.id ? -1 : 1));
    const place = newCell(S, G, key, list.length);
    for (const n of list) {
      const it = newItem(n, key, place);
      place.cell.items.push(it);
      S.items.set(n.id, it);
    }
    S.cells.push(place.cell);
  }
  Object.assign(S.cam, save);
  updateCam(S);
  S.list = nodes.map((n) => S.items.get(n.id)).filter(Boolean);
  S.geo = G;
  S.radius = G.radius;
  if (S.selected && !S.items.has(S.selected)) S.selected = null;
  if (S.cursor && !S.items.has(S.cursor)) noCursor(S);
}
/** Builds the table again for the notes there are, with what is chosen and what is left out. */
export function rebuild(S) {
  build(S, S.nodes);
  paintSelection(S);
  paintVisibility(S);
}
