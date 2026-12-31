// Memory: what the map tells of itself: where its things stand and what the last frame drew. Read by the checks.

import { KINDS } from './common.js';
import { at, project, updateCam } from './map-camera.js';
import { draw, markHalf, reachOf } from './map-draw.js';
import { brightness, focusOf } from './links.js';
import { screenOf } from './map-hands.js';

/**
 * @typedef {import('./map3d.js').Item} Item
 */

// is the note's spot inside its own cell
function inCell(S, id) {
  const it = S.items.get(id);
  return !!it && it.x >= it.bx[0] - 1e-6 && it.x <= it.bx[1] + 1e-6 && it.z >= it.bz[0] - 1e-6 && it.z <= it.bz[1] + 1e-6;
}
function itemPoint(S, id) {
  const it = S.items.get(id);
  return it ? [it.x, it.y, it.z] : null;
}
// the opacity a note's mark is drawn with now (1 lit, low when dimmed by a selection, the pointer or a search)
function markAlpha(S, id) {
  if (!S.items.get(id)) return -1;
  const focus = focusOf(S);
  return brightness(focus.dim, focus.lit(id), !!S.matches && !(/** @type {Set<string>} */ (S.matches).has(id)));
}
// the lines the last frame drew between marks
function lines(S) {
  return S.lines.map((l) => ({ ...l }));
}
// the height of each day's level, oldest first
function levels(S) {
  return S.geo ? S.geo.bands.map((b) => b.y) : [];
}
// and their names, whether or not there is room to draw them
function floors(S) {
  return S.geo ? S.geo.bands.map((b) => b.text) : [];
}
function floor(S) {
  const G = S.geo;
  return G ? { x0: G.x0, x1: G.x1, y: G.yF, zF: G.zF, zB: G.zB } : null;
}
// where the whole map stands now, in map pixels: the corners of the table box (the top plane is its
// upper face), the point each row name and each column name stands at, and the map's size; a point behind the camera is null
function frame(S) {
  const G = S.geo;
  if (!G || !S.set) return null;
  updateCam(S);
  const corners = [];
  for (const x of [G.x0, G.x1]) for (const y of [G.yF, G.yTop]) for (const z of [G.zB, G.zF]) corners.push(at(S, x, y, z));
  return {
    w: S.w,
    h: S.h,
    corners,
    top: [
      [G.x0, G.zB],
      [G.x1, G.zB],
      [G.x1, G.zF],
      [G.x0, G.zF],
    ].map(([x, z]) => at(S, x, G.yTop, z)),
    rows: G.rows.map((k, r) => ({ text: k.label, p: at(S, G.x0, G.yF + G.STEP * 0.18, G.zF - (r + 0.5) * G.RD) })),
    cols: KINDS.map((k, i) => ({ text: k.label, p: at(S, G.x0 + G.colX[i] + G.colW[i] / 2, G.yF, G.zF + G.HDR * 0.5) })),
  };
}
// each column's header strip and each row's band of the floor: the four corners in map pixels, and in the world
function strips(S) {
  const G = S.geo;
  if (!G || !S.set) return null;
  updateCam(S);
  const quad4 = (xa, xb, za, zb) => ({
    world: { x0: xa, x1: xb, z0: zb, z1: za },
    p: [
      [xa, za],
      [xb, za],
      [xb, zb],
      [xa, zb],
    ].map(([x, z]) => (project(S, x, G.yF, z) ? [S.out[0], S.out[1]] : null)),
  });
  return {
    cols: KINDS.map((k, i) => ({ text: k.label, ...quad4(G.x0 + G.colX[i], G.x0 + G.colX[i] + G.colW[i], G.zF + G.HDR, G.zF) })),
    rows: G.rows.map((k, r) => ({ text: k.label, ...quad4(G.x0, G.x1, G.zF - r * G.RD, G.zF - (r + 1) * G.RD) })),
  };
}
// the names drawn in the last frame: text, role, the 3D point each names, and where it stands (client pixels)
function labels(S) {
  const r = S.canvas.getBoundingClientRect();
  return S.labels.map((l) => ({
    text: l.text,
    role: l.role,
    anchor: l.anchor,
    ax: r.left + l.ax,
    x: r.left + l.x,
    y: r.top + l.y,
    box: { x: l.box.x, y: l.box.y, w: l.box.w, h: l.box.h },
    plate: !!l.plate,
    past: !!l.past, // it stands out along its row, past marks
    plateSeen: l.plateSeen ?? 0,
    alpha: l.alpha ?? 1,
  }));
}
// the dates the last frame showed fading out where they stood
function fading(S) {
  return S.fade.out.map((o) => ({ text: o.text, alpha: o.alpha, box: { ...o.box } }));
}
// each mark as drawn in the last frame, in map pixels, with its cell (column, level, day) for the overlap check
function marks(S) {
  return S.vis.map((it) => ({
    id: it.data.id,
    cell: it.cell,
    x: it.sx,
    y: it.sy,
    r: it.pr,
    kind: it.data.kind,
    owner: it.data.owner,
    status: it.data.status,
    shape: it.shape.name,
    outline: it.shape.pts,
    tone: it.tone,
    n: it.of.n,
    cap: it.of.cap,
    crowd: it.crowd,
    alone: it.alone,
    authors: it.authors,
    more: it.more ? { text: it.more.text, box: { ...it.more.box } } : null, // of the authors it has no mark for
    reach: reachOf(it),
    half: markHalf(it), // of the room a name keeps off
  }));
}
// where the selected ring and the ends of the links stand in the last frame, in map pixels
function rings(S) {
  const sel = S.selected && S.items.get(S.selected);
  if (!sel || !sel.ok) return { selected: null, links: [] };
  return {
    selected: { id: S.selected, x: sel.sx, y: sel.sy, r: reachOf(sel) + 4 },
    links: S.linked
      .map((l) => ({ l, o: /** @type {Item} */ (S.items.get(l.id)) }))
      .filter((q) => q.o && q.o.ok)
      .map((q) => ({ id: q.l.id, type: q.l.type, x: q.o.sx, y: q.o.sy })),
  };
}
// each cell's floor on the shelf, in world units, and the room its marks were laid out in, carried to where the map
// shows it now: they are laid out at the camera's own size, at the place Fit gives the table
function cellBoxes(S) {
  const o = {},
    now = (at, mid, was) => mid + S.size * (at - was);
  for (const it of S.list) {
    const r = /** @type {{ x0: number, y0: number, w: number, h: number } | null} */ (it.room),
      room = r && {
        x0: now(r.x0, S.w / 2 + S.ox, S.w / 2 + S.fitOx),
        y0: now(r.y0, S.h / 2 + S.oy, S.h / 2 + S.fitOy),
        w: r.w * S.size,
        h: r.h * S.size,
      };
    o[it.cell] = { x0: it.bx[0], x1: it.bx[1], z0: it.bz[0], z1: it.bz[1], y: it.y, room };
  }
  return o;
}
function probe(S) {
  return {
    frames: S.frames,
    builds: S.builds,
    searches: S.searches,
    fitDist: S.fitDist,
    size: S.size, // of the picture, beside the camera's own
    turnsSeen: S.turnsSeen,
    moved: S.userMoved,
    rafCalls: S.rafCalls,
    lastMs: S.lastMs,
    drawn: S.drawn,
    tries: S.fade.tries,
    notes: S.list.length,
    selected: S.selected,
    cursor: S.cursor,
    tipShown: !S.tip.hidden,
    shown: S.list
      .filter((it) => !it.out)
      .map((it) => it.data.id)
      .sort(),
    kinds: [...new Set(S.list.map((it) => it.data.kind))].sort(),
    matches: S.matches ? [...S.matches] : null,
    linked: S.linked.map((l) => l.id),
    linkMode: S.linkMode,
    shaded: [...S.shaded].sort(), // the floor tiles the last frame shaded as used, "column|row"
    idle: !S.raf && !S.anim && !S.glide && !S.fade.timer,
    hover: S.hover,
    said: S.said,
    cam: { ...S.cam },
    centre: [S.cam.tx, S.cam.ty, S.cam.tz],
  };
}
function bench(S, n) {
  const t0 = performance.now();
  const keep = { ...S.cam };
  for (let i = 0; i < n; i++) {
    S.cam.yaw = keep.yaw + i * 0.05;
    draw(S);
  }
  Object.assign(S.cam, keep);
  draw(S);
  S.ctx.getImageData(0, 0, 1, 1); // forces the queued drawing to finish, so the time is the real one
  return (performance.now() - t0) / n;
}
function pixels(S) {
  const d = S.ctx.getImageData(0, 0, S.canvas.width, S.canvas.height).data;
  let n = 0;
  for (let i = 3; i < d.length; i += 4 * 7) if (d[i] > 0) n++;
  return n;
}
// draws the map now, as it rests in this view or, with `ms`, as it is so long after the frame before
function redraw(S, ms = Infinity) {
  draw(S, ms);
}
/** Where a note's mark stands, in client pixels. */
function nodeScreenRect(S, id) {
  const it = S.items.get(id);
  return it ? screenOf(S, it.x, it.y, it.z) : null;
}
const PROBES = {
  inCell,
  itemPoint,
  screenOf,
  markAlpha,
  lines,
  levels,
  floors,
  floor,
  frame,
  strips,
  labels,
  fading,
  marks,
  rings,
  cellBoxes,
  probe,
  bench,
  pixels,
  redraw,
  nodeScreenRect,
};
/** What the checks read of the map: each function of PROBES, bound to this map. */
export function probesOf(S) {
  return Object.fromEntries(Object.entries(PROBES).map(([name, fn]) => [name, (...args) => fn(S, ...args)]));
}
