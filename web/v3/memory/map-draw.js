// Memory: how a frame of the map is drawn on its canvas, and when: only when something changed (one animation frame per
// change, a short tween for Fit, a shorter one where a name is half faded as the map comes to rest); an idle map runs
// no loop.

import { AUTHOR_SHAPES, retired } from './common.js';
import { clamp, depthAlpha, project, updateCam } from './map-camera.js';
import { MARK_PX, MARK_REACH } from './map-table.js';
import { KEPT, hits, layDates, layNames, meets, namedEdges, textWidth } from './map-places.js';
import { place } from './map-centre.js';
import { linkedShown } from './map-build.js';

/**
 * @typedef {import('./map3d.js').Box} Box
 * @typedef {import('./map3d.js').Palette} Palette
 * @typedef {import('./map3d.js').Item} Item
 */

const reduced = () => window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
export const CROWD_H = 14; // the height of a crowd mark
const MARK_MIN_PX = 4.5;
const CROWD_SHAPE = 12; // the room of the author's shape in one
// The width of the mark of `n` notes; one of a single author has that author's shape before the number.
const crowdWidth = (n, alone) => Math.max(18, 8 + 6.5 * String(n).length) + (alone ? CROWD_SHAPE : 0);
// Of several authors the box stays that small: a small mark of each of the first ones stands on its top edge.
const FACE_R = 2.2,
  FACE_UP = 5.4, // px from the box's middle to theirs
  FACE_STEP = 6.8,
  FACE_UNDER = 1.6; // how much lower the number stands under them
// Zoomed out the number is as high as ever and the box smaller: then they go up to leave it clear.
const DIGITS_UP = 7.3, // how high the number's digits stand over its baseline
  FACE_LOW = 1.3, // how far the lowest of the shapes reach under their middle, in radii
  FACE_CLEAR = 0.8, // px between them and the digits, so that one pixel of the screen stays clear
  OUTLINE_LOW = 0.9; // px an outline's stroke reaches below the lowest point of its shape
const NUMBER_DOWN = 3.5; // the number's baseline under the box's middle
const PLATE_W = [340, 230, 160, 120],
  LINE_H = 15; // the widths the chosen note's title is tried at, widest first
// A crowd of more authors than it has marks says how many more there are, "+n", at one size whatever the zoom.
const MORE_PX = 8.5,
  MORE_H = 8, // its box, about its middle
  MORE_GAP = 1.5, // px between it and the marks or the box it stands beside
  MORE_OUT = 6; // px further out it goes where no place beside the mark is free
// The rim of the ground's colour about the letters of a date or a name: thin where they stand on a plate over a mark.
const HALO = 3.6,
  THIN_HALO = 2;
const OVER = 0.3,
  OVER_NEAR = 8; // px from a chosen mark at which a name begins to go faint
// The view tells how much of a date or a name is seen (map-places.js): it fades where the next one comes near, or before
// its place changes. So it is drawn while the map moves. At rest it is whole or away: once the view has stood still for
// REST_MS, one of which the view tells KEPT or more comes out whole (it has its room as long as it is seen at all) and
// any other goes, and as the map moves again it goes back to what the view tells. From none to whole takes SETTLE_MS;
// for who wants no motion it is done in one frame. Only one that comes near a chosen, hovered or walked-to mark is
// fainter than that, at rest too, down to OVER (offKept). A date that goes, or comes far from where it stood (its floor's
// line or corner changes), is left behind: it fades out where it was, with its floor, as the new one comes in (fadeOut).
const REST_MS = 120,
  SETTLE_MS = 250,
  JUMP_PX = 60, // a date that stands further than this from where it was is one that comes anew
  FRAME_MOST = 40; // ms: the first frame after a rest counts no more than this
// A name of a kind or a shelf goes NAME_JUMP_PX at the most with a third of a degree of turn or tilt, and so much more as
// the view moves further; a zoom counts ZOOM_DEG degrees for each e-fold. One that would go further, more than half of
// that away from the point it names, fades out where it stood and in where it stands now. While the reader comes, goes or
// is dragged, one does that goes more than GLIDE_JUMP_PX in a frame, itself and from that point, however far the point
// goes in it: one that stays where it is while its point moves stays seen.
const NAME_JUMP_PX = 4,
  ZOOM_DEG = 60,
  GLIDE_JUMP_PX = 12;
const clip = (s, n) => {
  s = String(s || '');
  return s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s;
};
// each shape's outline, prepared once
const PATHS = new Map(AUTHOR_SHAPES.map((sh) => [sh.name, new Path2D(sh.d)]));
// Where the marks lie, for the names to keep off them: each mark under every square it reaches.
const SQUARE = 32;

// Read only by draw(), so only while the map is shown: WebKit answers for an element that is not
// with the style from before a change of theme.
function palette(S) {
  if (S.pal) return S.pal;
  const cs = (token) => {
    S.probeEl.style.color = `var(--v3-${token})`;
    const c = getComputedStyle(S.probeEl).color;
    const m = /rgba?\(\s*([\d.]+)[ ,]+([\d.]+)[ ,]+([\d.]+)/.exec(c);
    return m ? [Math.round(Number(m[1])), Math.round(Number(m[2])), Math.round(Number(m[3]))] : [128, 128, 128];
  };
  const p = /** @type {Palette} */ ({});
  for (const t of ['canvas', 'panel', 'border', 'text', 'text-2', 'muted', 'accent', 'ok', 'warn', 'bad', 'violet', 'cyan', 'pink'])
    p[t] = cs(t);
  const solid = Object.fromEntries(Object.entries(p).map(([t, c]) => [t, `rgb(${c[0]} ${c[1]} ${c[2]})`]));
  p.css = (name, a) => {
    const c = p[name];
    return a == null || a >= 1 ? solid[name] : `rgb(${c[0]} ${c[1]} ${c[2]} / ${a.toFixed(3)})`;
  };
  p.font = getComputedStyle(S.root).fontFamily || 'sans-serif';
  S.pal = p;
  return p;
}
/** Asks for a frame: one per change, however often it is asked. */
export function invalidate(S) {
  S.dirty = true;
  if (S.raf || S.anim) return;
  S.rafCalls++;
  S.raf = requestAnimationFrame(() => {
    S.raf = 0;
    if (S.dirty) draw(S);
  });
}
/** Moves the camera to a view, at once or in a short tween. */
export function flyTo(S, target, ms = 380) {
  cancelAnimationFrame(S.anim);
  S.anim = 0;
  const from = { ...S.cam };
  const to = { ...from, ...target };
  if (reduced() || ms <= 0 || !S.set) {
    Object.assign(S.cam, to);
    invalidate(S);
    return;
  }
  const t0 = performance.now();
  const step = (now) => {
    // the time of the frame may lie before t0: no step the other way first
    const p = Math.max(0, Math.min(1, (now - t0) / ms));
    const e = 1 - Math.pow(1 - p, 3);
    for (const k of ['yaw', 'pitch', 'dist']) S.cam[k] = from[k] + (to[k] - from[k]) * e;
    draw(S);
    if (p < 1) {
      S.rafCalls++;
      S.anim = requestAnimationFrame(step);
    } else S.anim = 0;
  };
  S.rafCalls++;
  S.anim = requestAnimationFrame(step);
}
/** Ends the tween of the camera where it is. */
export const stopFlight = (S) => {
  if (S.anim) {
    cancelAnimationFrame(S.anim);
    S.anim = 0;
  }
};
// The words of `text` on lines no wider than `width`; a word wider than that is broken. Kept from frame to frame until
// another font comes: whoever takes the lines leaves them as they are.
function wrap(S, font, text, width) {
  const key = `${font}|${width}|${text}`;
  let lines = S.wraps.get(key);
  if (!lines) {
    if (S.wraps.size > 2000) S.wraps.clear();
    S.wraps.set(key, (lines = wrapNew(S, font, text, width)));
  }
  return lines;
}
function wrapNew(S, font, text, width) {
  const lines = [];
  let line = '';
  for (const word of String(text).split(/\s+/).filter(Boolean)) {
    const next = line ? line + ' ' + word : word;
    if (textWidth(S, font, next) <= width) {
      line = next;
      continue;
    }
    if (line) lines.push(line);
    line = word;
    while (line.length > 1 && textWidth(S, font, line) > width) {
      let n = line.length - 1;
      while (n > 1 && textWidth(S, font, line.slice(0, n)) > width) n--;
      lines.push(line.slice(0, n));
      line = line.slice(n);
    }
  }
  if (line) lines.push(line);
  return lines;
}
/** The font of a text by its size and weight. */
const fontOf = (S, o) => `${o.weight || 500} ${o.size || 11.5}px ${palette(S).font}`;
/** Does the rectangle meet one that is taken already? */
const taken = (S, box) => hits(S.labelBoxes, box) || hits(S.keep, box);
// How much is seen of a date or name in `box` (1, down to OVER): it goes faint as it comes over a mark that is chosen,
// pointed at or walked to, which shows through it then.
function offKept(S, box) {
  let gap = OVER_NEAR;
  for (const k of S.keep) gap = Math.min(gap, Math.max(k.x - box.x - box.w, box.x - k.x - k.w, k.y - box.y - box.h, box.y - k.y - k.h));
  return OVER + (1 - OVER) * clamp(gap / OVER_NEAR, 0, 1);
}
// a mark's name from frame to frame: its note's, a crowd mark's cell's
const nameOf = (it) => (it.crowd ? it.cell : it.data.id);
function addSquare(squares, m) {
  for (let i = Math.floor(m.x / SQUARE); i <= Math.floor((m.x + m.w) / SQUARE); i++)
    for (let j = Math.floor(m.y / SQUARE); j <= Math.floor((m.y + m.h) / SQUARE); j++) {
      const key = i * 4096 + j;
      if (!squares.has(key)) squares.set(key, []);
      squares.get(key).push(m);
    }
}
function markSquares(S) {
  const squares = new Map(),
    crowds = new Set();
  for (const it of S.vis) {
    it.more = null;
    if (it.crowd && crowds.has(it.cell)) continue;
    if (it.crowd) crowds.add(it.cell);
    const [hw, hh] = markHalf(it);
    addSquare(squares, { name: nameOf(it), crowd: !!it.crowd, x: it.sx - hw, y: it.sy - hh, w: 2 * hw, h: 2 * hh });
  }
  return squares;
}
// The counts of further authors are laid after the names, which stand as they would without them; a linked note's title
// then keeps off a count as off a mark.
function layMore(S, squares) {
  const done = new Set();
  for (const it of S.vis) {
    if (!it.crowd || done.has(it.cell)) continue;
    done.add(it.cell);
    if (it.authors <= it.faces.length) continue;
    it.more = moreAuthors(S, it, squares);
    if (!it.more) continue;
    addSquare(squares, { name: it.cell + '+', ...it.more.box });
    S.labelBoxes.push(it.more.box);
  }
}
// Where "+n" may stand about a crowd mark, its box `w` wide, as the middle of its left edge: after the marks of the
// authors, before them, beside the box, then under it and over the marks, and then all of these a little further out.
function* moreSpots(it, w) {
  const k = it.pr / MARK_PX,
    box = (crowdWidth(it.crowd, it.alone) / 2) * k,
    marks = (((it.faces.length - 1) / 2) * FACE_STEP + FACE_R) * k + 1,
    // a box of three digits and more reaches out past the authors' marks: then beside the box
    faces = it.crowd < 100 ? marks : Math.max(marks, box),
    top = it.sy + facesDy(it, k),
    low = (CROWD_H / 2) * k + MORE_H / 2 + MORE_GAP;
  const right = it.sx + faces + MORE_GAP;
  yield [right, top];
  const left = it.sx - faces - MORE_GAP - w,
    over = top - FACE_R * k - MORE_H / 2 - MORE_GAP,
    near = [
      [right, top],
      [left, top],
      [it.sx + box + MORE_GAP, it.sy],
      [it.sx - box - MORE_GAP - w, it.sy],
      [it.sx - w / 2, it.sy + low],
      [it.sx - w / 2, over],
      [right, over],
      [left, over],
      [it.sx + box, it.sy + low],
      [it.sx - box - w, it.sy + low],
    ];
  yield* near.slice(1);
  for (const [x, y] of near) yield [x + Math.sign(x + w / 2 - it.sx) * MORE_OUT, y + Math.sign(y - it.sy) * MORE_OUT];
}
// The count of the authors a crowd has no mark for, at the first of those places that is in the map, over no other mark,
// on no name, date or button, and nearer to its own crowd than to any other; null where there is none such.
function moreAuthors(S, it, squares) {
  const text = '+' + (it.authors - it.faces.length),
    w = textWidth(S, `700 ${MORE_PX}px ${palette(S).font}`, text) + 1;
  for (const [x, middle] of moreSpots(it, w)) {
    const box = { x, y: middle - MORE_H / 2, w, h: MORE_H };
    if (!written(S, box) && clearOfMarks(S, it, box, squares) && byItsCrowd(it, box, squares)) return { text, box };
  }
  return null;
}
// Is a count's box nearer to its own crowd's mark than to any other crowd's?
function byItsCrowd(it, box, squares) {
  const off = offMark(box, about(it, ...markHalf(it))),
    reach = { x: box.x - off - 1, y: box.y - off - 1, w: box.w + 2 * off + 2, h: box.h + 2 * off + 2 };
  return Array.from(marksOn(squares, reach, Infinity)).every((m) => !m.crowd || m.name === it.cell || offMark(box, m) > off);
}
// Is a count's box in the map and over no mark but its own crowd's?
function clearOfMarks(S, it, box, squares) {
  // the marks of a crowd under it stand a little over that one's box
  const about = { x: box.x - 1, y: box.y - 1, w: box.w + 2, h: box.h + 3 },
    inside = box.x >= 0 && box.y >= 0 && box.x + box.w <= S.w && box.y + box.h <= S.h;
  return inside && Array.from(marksOn(squares, about, 1)).every((m) => m.name === it.cell);
}
// the marks the box covers, found up to just past `most`
function marksOn(squares, box, most) {
  const found = new Set();
  for (let i = Math.floor(box.x / SQUARE); i <= Math.floor((box.x + box.w) / SQUARE); i++)
    for (let j = Math.floor(box.y / SQUARE); j <= Math.floor((box.y + box.h) / SQUARE); j++) {
      for (const m of squares.get(i * 4096 + j) || [])
        if (meets(box, m)) {
          found.add(m);
          if (found.size > most) return found;
        }
    }
  return found;
}
const marksUnder = (squares, box, most) => marksOn(squares, box, most).size;
const namesUnder = (squares, box) => Array.from(marksOn(squares, box, Infinity), ({ name }) => name);
/** Fills a shape of points on the screen. */
const poly = (S, pts) => {
  S.ctx.beginPath();
  S.ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) S.ctx.lineTo(pts[i][0], pts[i][1]);
  S.ctx.closePath();
};
function quad(S, corners) {
  // a flat rectangle of the table, or null when a corner is behind the camera
  const q = [];
  for (const [x, y, z] of corners) {
    if (!project(S, x, y, z)) return false;
    q.push([S.out[0], S.out[1]]);
  }
  poly(S, q);
  return true;
}
// project the notes to the screen and size their marks; returns those on screen
function placeMarks(S) {
  const { w, h } = S;
  const vis = [];
  for (const it of S.list) {
    if (it.out) {
      it.ok = false;
      continue;
    }
    it.ok = project(S, it.x, it.y, it.z);
    if (!it.ok) continue;
    it.sx = S.out[0];
    it.sy = S.out[1];
    it.k = S.out[2];
    it.zc = S.out[3];
    it.pr = markPx(S); // one size for all: depth does not shrink marks
    it.alpha = depthAlpha(S, it.zc);
    if (it.sx < -30 || it.sx > w + 30 || it.sy < -30 || it.sy > h + 30) {
      it.ok = false;
      continue;
    }
    vis.push(it);
  }
  return vis;
}
// MARK_PX at 100% zoom (the fit distance), scaled by the user's zoom, never under MARK_MIN_PX
function markPx(S) {
  return clamp(MARK_PX * (S.fitDist / S.cam.dist), MARK_MIN_PX, (MARK_PX * 5) / 3);
}
/** half the width and the height of the room about a mark that a name keeps off */
export const markHalf = (it) => (it.crowd ? [reachOf(it), (CROWD_H / 2) * (it.pr / MARK_PX)] : [it.pr * 1.3, it.pr * 1.3]);
/** how far a mark reaches to its sides: its radius, or half a crowd mark */
export const reachOf = (it) => (it.crowd ? (crowdWidth(it.crowd, it.alone) / 2) * (it.pr / MARK_PX) : it.pr);

// A flat piece of the table: filled, outlined, or both.
function flat(S, corners, fill, fillAlpha, stroke, strokeAlpha, width = 1) {
  if (!quad(S, corners)) return;
  const { ctx, pal } = S;
  ctx.fillStyle = pal.css(fill, fillAlpha);
  ctx.fill();
  ctx.strokeStyle = pal.css(stroke, strokeAlpha);
  ctx.lineWidth = width;
  ctx.stroke();
}
// A piece of the floor from xa to xb and from za back to zb.
const tile = (y, xa, xb, za, zb) => [
  [xa, y, za],
  [xb, y, za],
  [xb, y, zb],
  [xa, y, zb],
];
// The back wall, the left side wall (the reliability rows) and the floor tiles.
function drawWalls(S, G) {
  const wall = (/** @type {number[]} */ a, /** @type {number[]} */ b) => [
    [a[0], G.yF, a[1]],
    [b[0], G.yF, b[1]],
    [b[0], G.yTop, b[1]],
    [a[0], G.yTop, a[1]],
  ];
  flat(S, wall([G.x0, G.zB], [G.x1, G.zB]), 'panel', 0.34, 'border', 0.9);
  flat(S, wall([G.x0, G.zF], [G.x0, G.zB]), 'panel', 0.3, 'border', 0.9);
  for (let r = G.rows.length - 1; r >= 0; r--)
    for (let c = 0; c < G.N; c++) {
      const za = G.zF - r * G.RD,
        xa = G.x0 + G.colX[c],
        used = S.used.has(c + '|' + r);
      flat(S, tile(G.yF, xa, xa + G.colW[c], za, za - G.RD), 'text', used ? 0.08 : 0.035, 'muted', used ? 0.6 : 0.3);
      if (used) S.shaded.push(c + '|' + r);
    }
}
// The header strips in front of the floor, one per column, on the side whose names are said; and one see-through level
// per floor of the date axis, newest on top (the one that holds today in the accent).
function drawLevels(S, G) {
  const edge = namedEdges(S, G);
  if (edge.columns)
    for (let c = 0; c < G.N; c++) {
      const xa = G.x0 + G.colX[c];
      flat(S, tile(G.yF, xa, xa + G.colW[c], edge.z + edge.out * G.HDR, edge.z), 'text', 0.16 * edge.columns, 'muted', 0.7 * edge.columns);
    }
  // many of them are each fainter, or they would add up to a solid block
  const thin = Math.min(1, 18 / G.bands.length);
  for (const { y, now } of G.bands)
    if (now) flat(S, tile(y, G.x0, G.x1, G.zF, G.zB), 'accent', 0.09, 'accent', 0.95, 2);
    else flat(S, tile(y, G.x0, G.x1, G.zF, G.zB), 'text', 0.06 * thin, 'muted', 0.6 * thin);
}
// The boxes of the chosen, hovered and key-cursor marks.
function keptBoxes(S) {
  const kept = [];
  for (const id of new Set([S.selected, S.hover, S.cursor])) {
    const it = id && S.items.get(id);
    if (!it || !it.ok) continue;
    const rx = reachOf(it) * MARK_REACH,
      ry = it.pr * MARK_REACH;
    kept.push({ x: it.sx - rx, y: it.sy - ry, w: 2 * rx, h: 2 * ry });
  }
  return kept;
}
// Is the note the chosen one or related to it?
const isLit = (S, id) => id === S.selected || S.linkedSet.has(id);
// link lines: only for the selected note
function drawLinks(S, from) {
  const { ctx, pal, out } = S;
  ctx.lineCap = 'round';
  for (const l of S.linked) {
    const o = S.items.get(l.id);
    if (!o || !o.ok) continue;
    const chain = l.type !== 'same_topic';
    const mx = (from.x + o.x) / 2,
      my = (from.y + o.y) / 2 + Math.hypot(from.x - o.x, from.z - o.z) * 0.1,
      mz = (from.z + o.z) / 2;
    if (!project(S, mx, my, mz)) continue;
    const qx = out[0] * 2 - (from.sx + o.sx) / 2,
      qy = out[1] * 2 - (from.sy + o.sy) / 2;
    ctx.globalAlpha = chain ? 0.95 : 0.6;
    ctx.strokeStyle = pal.css(chain ? 'warn' : 'text-2');
    ctx.lineWidth = chain ? 1.8 : 1.2;
    ctx.setLineDash(chain ? [] : [3, 4]);
    ctx.beginPath();
    ctx.moveTo(from.sx, from.sy);
    ctx.quadraticCurveTo(qx, qy, o.sx, o.sy);
    ctx.stroke();
  }
  ctx.setLineDash([]);
  ctx.globalAlpha = 1;
}
// one crowd mark per crowded cell, lit when one of its notes is
function crowdsOf(S) {
  const crowds = new Map();
  for (const it of S.vis) {
    if (!it.crowd) continue;
    let c = crowds.get(it.cell);
    if (!c) crowds.set(it.cell, (c = { it, lit: false, match: false }));
    c.lit = c.lit || isLit(S, it.data.id);
    c.match = c.match || (!!S.matches && S.matches.has(it.data.id));
  }
  return crowds;
}
// drop lines to the floor with a small shadow
function drawDrops(S, G, crowds, hasSel) {
  const { ctx, pal, out } = S;
  for (const it of S.vis) {
    const crowd = it.crowd ? crowds.get(it.cell) : null;
    if ((crowd && crowd.it !== it) || !project(S, it.x, G.yF, it.z)) continue;
    const dimmed = hasSel && !(crowd ? crowd.lit : isLit(S, it.data.id));
    ctx.globalAlpha = dimmed ? 0.1 : 0.5 * it.alpha;
    ctx.strokeStyle = pal.css('muted');
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(it.sx, it.sy);
    ctx.lineTo(out[0], out[1]);
    ctx.stroke();
    ctx.fillStyle = pal.css('text', 0.5);
    ctx.beginPath();
    ctx.ellipse(out[0], out[1], it.pr * 0.55, it.pr * 0.2, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.lineWidth = 1;
}
// A faint link from a superseded note to its replacement: of the chosen note's chain, or of the note the pointer or
// the keys are on. All of them at once would hide the marks.
function drawSupersedes(S) {
  const { ctx, pal } = S;
  const at = [S.hover, S.cursor];
  const shown = (e) => at.includes(e.from) || at.includes(e.to) || (!!S.selected && isLit(S, e.from) && isLit(S, e.to));
  for (const e of S.rawEdges) {
    if (e.type !== 'supersedes' || !shown(e)) continue;
    const a = S.items.get(e.from),
      b = S.items.get(e.to);
    if (!a?.ok || !b?.ok) continue;
    ctx.globalAlpha = 0.5;
    ctx.strokeStyle = pal.css('warn');
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.moveTo(a.sx, a.sy);
    ctx.lineTo(b.sx, b.sy);
    ctx.stroke();
    ctx.setLineDash([]);
  }
  ctx.globalAlpha = 1;
}
// How bright a mark is beside the chosen note, or else beside the found ones.
function dimOf(S, hasSel, lit, match) {
  if (hasSel && !lit) return 0.12;
  return S.matches && !match ? 0.25 : 1;
}
// One note's mark. Superseded or expired: the same shape in outline, fainter when superseded.
function drawMark(S, it, alpha) {
  const { ctx, pal, dpr } = S,
    { status } = it.data,
    path = /** @type {Path2D} */ (PATHS.get(it.shape.name)),
    s = it.pr;
  ctx.setTransform(dpr * s, 0, 0, dpr * s, dpr * it.sx, dpr * it.sy);
  if (retired(it.data)) {
    ctx.globalAlpha = alpha * (status === 'superseded' ? 0.5 : 0.8);
    ctx.lineWidth = 1.5 / s;
    ctx.strokeStyle = pal.css(it.tone);
    ctx.stroke(path);
  } else {
    ctx.globalAlpha = alpha;
    ctx.fillStyle = pal.css(it.tone);
    ctx.fill(path);
    ctx.lineWidth = 1.4 / s;
    ctx.strokeStyle = pal.css('canvas', 0.9);
    ctx.stroke(path);
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  S.drawn++;
}
// The author's shape in a crowd mark, about x: in outline when none of the notes is in force, like their own marks.
function crowdShape(S, it, x) {
  const { ctx, dpr } = S,
    s = 0.8 * it.pr,
    path = /** @type {Path2D} */ (PATHS.get(it.shape.name));
  ctx.setTransform(dpr * s, 0, 0, dpr * s, dpr * x, dpr * it.sy);
  if (!it.faces[0].hollow) {
    ctx.fillStyle = S.pal.css(it.tone);
    ctx.fill(path);
  } else {
    ctx.lineWidth = 1.5 / s;
    ctx.stroke(path);
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}
// A small author's mark with a rim that sets it off what it stands on; in outline where the face is hollow.
function drawFace(S, face, x, y, s) {
  const { ctx, dpr, pal } = S,
    path = /** @type {Path2D} */ (PATHS.get(face.shape.name));
  ctx.setTransform(dpr * s, 0, 0, dpr * s, dpr * x, dpr * y);
  ctx.lineWidth = 2 / s;
  ctx.strokeStyle = pal.css('canvas');
  ctx.stroke(path);
  if (!face.hollow) {
    ctx.fillStyle = pal.css(face.tone);
    ctx.fill(path);
  } else {
    ctx.lineWidth = 1.2 / s;
    ctx.strokeStyle = pal.css(face.tone);
    ctx.stroke(path);
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}
// How far under the middle of a crowd mark the marks of its authors stand: less than 0, they are over it.
function facesDy(it, k) {
  const digits = NUMBER_DOWN + FACE_UNDER * k - DIGITS_UP, // their upper edge
    low = FACE_LOW * FACE_R * k + (it.faces.some((face) => face.hollow) ? OUTLINE_LOW : 0);
  return Math.min(-FACE_UP * k, digits - FACE_CLEAR - low);
}
// The marks of a crowd's authors, the one with most notes first.
function crowdFaces(S, it, k) {
  const left = it.sx - ((it.faces.length - 1) / 2) * FACE_STEP * k,
    y = it.sy + facesDy(it, k);
  it.faces.forEach((face, i) => drawFace(S, face, left + i * FACE_STEP * k, y, FACE_R * k));
}
// The counts of further authors, over the rings, each as bright as its mark and on whole pixels of the screen.
function writeMore(S, crowds, hasSel) {
  const { ctx, dpr } = S,
    sharp = (v) => Math.round(v * dpr) / dpr,
    look = { size: MORE_PX, weight: 700, align: 'left', halo: THIN_HALO };
  for (const { it, lit, match } of crowds.values()) {
    if (!it.more) continue;
    const { text, box } = it.more;
    ctx.globalAlpha = it.alpha * dimOf(S, hasSel, lit, match);
    writeText(S, text, sharp(box.x + 0.5), sharp(box.y + MORE_H - 1), look);
  }
  ctx.globalAlpha = 1;
}
// A crowd mark: a box with the number of notes, in the colour and with the shape of their author where all are of one,
// else plain with the marks of the authors who have most.
function drawCrowd(S, it, alpha) {
  const { ctx, pal } = S,
    k = it.pr / MARK_PX,
    w = crowdWidth(it.crowd, it.alone) * k,
    h = CROWD_H * k;
  ctx.globalAlpha = alpha;
  ctx.beginPath();
  ctx.roundRect(it.sx - w / 2, it.sy - h / 2, w, h, 3);
  ctx.fillStyle = pal.css('canvas');
  ctx.fill();
  ctx.lineWidth = 1.4;
  ctx.strokeStyle = pal.css(it.alone ? it.tone : 'text');
  ctx.stroke();
  if (it.alone) crowdShape(S, it, it.sx - w / 2 + 10 * k);
  ctx.fillStyle = pal.css('text');
  ctx.fillText(String(it.crowd), it.sx + (it.alone ? (CROWD_SHAPE / 2) * k : 0), it.sy + NUMBER_DOWN + (it.alone ? 0 : FACE_UNDER * k));
  if (!it.alone) crowdFaces(S, it, k);
  S.drawn++;
}
// the marks, far to near, and the crowd marks over them
function drawMarks(S, crowds, hasSel) {
  const { ctx } = S;
  ctx.lineJoin = 'miter'; // round joins cost more, and these outlines are tiny
  for (const it of S.vis) {
    if (it.crowd) continue;
    const { id } = it.data;
    drawMark(S, it, it.alpha * dimOf(S, hasSel, isLit(S, id), !!S.matches && S.matches.has(id)));
  }
  ctx.textAlign = 'center';
  ctx.font = `700 10px ${S.pal.font}`;
  for (const { it, lit, match } of crowds.values()) drawCrowd(S, it, it.alpha * dimOf(S, hasSel, lit, match));
  ctx.globalAlpha = 1;
}
function ring(S, it, color, width, pad) {
  const { ctx } = S;
  ctx.beginPath();
  ctx.arc(it.sx, it.sy, reachOf(it) + pad, 0, Math.PI * 2);
  ctx.strokeStyle = S.pal.css(color);
  ctx.lineWidth = width;
  ctx.stroke();
}
// The mark of a note as it is seen, or null.
function seenItem(S, id) {
  const it = id && S.items.get(id);
  return it && it.ok ? it : null;
}
// rings: matches, the selected note, the hovered one, the one the keys walk to
function drawRings(S, chosen, hovered) {
  if (S.matches) for (const it of S.vis) if (S.matches.has(it.data.id)) ring(S, it, 'warn', 2.3, 4);
  if (chosen) ring(S, chosen, 'text', 1.8, 4);
  if (hovered && hovered !== chosen) ring(S, hovered, 'text', 1.6, 3);
  const walked = seenItem(S, S.cursor);
  if (walked) ring(S, walked, 'accent', 2.4, 5);
}
/** @typedef {{ text: string, anchor: number[], box: Box, x: number, size: number, dx: number, dy: number, over?: Set<unknown> }}
 * Copy  a date as it was written: `dx`, `dy` from the point of its floor it names, once it is left behind `over` the marks
 * it lay on there */
/** @typedef {{ seen: number, alpha: number, x: number, y: number, copy?: Copy | null, at?: Copy | null, kept?: boolean }}
 * Seen  how much of a name was seen, how much the view told of it, where; of a date also what was written, and whether one
 * goes on from it; of a name of a kind or a shelf what was written `at` its place, left behind only if it jumps from there */
/** The names' way between moving and rest: what was seen of each in the `last` frame. */
export const newFade = () => ({
  view: /** @type {unknown[]} */ ([]), // what the last frame was drawn for
  rest: true,
  step: 0, // how far a name may go in this frame
  rested: true, // did it stand at rest in the last frame
  from: true, // does a name go on from what was seen last, not from what the view tells
  last: /** @type {Map<string, Seen>} */ (new Map()),
  next: /** @type {Map<string, Seen>} */ (new Map()), // the same for the frame after
  due: false, // is one still on its way
  gone: /** @type {Set<Seen>} */ (new Set()), // the dates left behind, fading out
  titles: /** @type {Map<string, Titled>} */ (new Map()), // the places of the related notes' titles, by note
  away: /** @type {Set<Box>} */ (new Set()), // the room of the dates and names of this frame of which nothing is seen
  fresh: true, // are they the first since other notes or another table: then they are whole at once
  out: /** @type {{ text: string, alpha: number, box: Box }[]} */ ([]), // what the last frame showed of them
  squares: /** @type {Map<number, any[]>} */ (new Map()), // where the marks stood in the last frame
  most: Infinity, // px a name may go in this frame and still be the same one
  glides: false, // does the reader move over the map in this frame
  chosen: /** @type {Chosen | null} */ (null), // where the chosen note's title stood
  tries: 0, // the places the last frame tried for it
  timer: /** @type {ReturnType<typeof setTimeout> | number} */ (0), // until the map counts as at rest
});
// Before the names of a frame: whether the map moved since the last one, `ms` ago; Infinity is the map as it rests.
function beginFade(S, ms) {
  const { fade, cam } = S,
    view = [cam.yaw, cam.pitch, cam.dist, S.lies, S.w, S.h, S.geo];
  const still = ms === Infinity,
    moved = view.some((v, i) => v !== fade.view[i]),
    { rested } = fade;
  // on another table or in a map of another size nothing is where it was
  const anew = view.some((v, i) => i > 3 && v !== fade.view[i]);
  if (anew) {
    fade.titles.clear();
    fade.chosen = null;
    fade.fresh = true;
    fade.gone.clear();
    for (const o of fade.next.values()) o.copy = o.at = null;
  }
  fade.most = anew ? Infinity : mostFor(fade.view, view);
  fade.glides = !anew && view[3] !== fade.view[3];
  if (still || moved) {
    fade.rest = still;
    clearTimeout(fade.timer);
    fade.timer = 0;
  }
  Object.assign(fade, { view, step: reduced() ? Infinity : ms / SETTLE_MS, last: fade.next, next: new Map(), due: false });
  fade.away.clear();
  Object.assign(fade, { from: fade.rest || rested, rested: fade.rest });
}
const farFrom = (o, box) => Math.hypot(o.x - box.x, o.y - box.y) > JUMP_PX;
// How far a name may go from the view `was` to `view` (yaw, pitch, distance) and be the same one.
function mostFor(was, view) {
  const [yaw, pitch, dist] = /** @type {number[]} */ (was),
    [y, p, d] = /** @type {number[]} */ (view),
    deg = ((Math.abs(y - yaw) + Math.abs(p - pitch)) * 180) / Math.PI + Math.abs(Math.log(d / dist)) * ZOOM_DEG;
  return deg ? NAME_JUMP_PX * Math.max(1, 3 * deg) : Infinity;
}
// Has the name l jumped from where it stood as `o`: further than the view's motion takes it, and not along with the point
// it names? While the reader moves, a step of GLIDE_JUMP_PX is as far as it goes and is still the same one.
function jumped(S, o, l) {
  const { most, glides } = S.fade;
  if (!o?.at || Math.hypot(l.box.x - o.x, l.box.y - o.y) <= (glides ? GLIDE_JUMP_PX : most)) return false;
  if (!project(S, l.anchor[0], l.anchor[1], l.anchor[2])) return false;
  return Math.hypot(l.box.x - S.out[0] - o.at.dx, l.box.y - S.out[1] - o.at.dy) > (glides ? GLIDE_JUMP_PX : most / 2);
}
// Leaves a name behind that has jumped from where it stood as `o`: it fades out there, and begins at none where it is now.
function leftBehind(fade, o, l) {
  o.kept = true;
  if (o.seen > 0) {
    o.copy = o.at;
    o.copy.over = new Set(namesUnder(fade.squares, o.copy.box));
    fade.gone.add(o);
  }
  return { seen: 0, alpha: l.alpha };
}
// What a date of the text `text` goes on from that has no namesake of its own in the last frame: the date of its floor
// that stood here, on another line or fading out. With one still seen elsewhere it begins at none, as that one fades
// out; else the view tells.
function seenNear(fade, { text, border, alpha, box }) {
  let elsewhere = false;
  for (const o of [...fade.last.values(), ...fade.gone]) {
    if (o.kept || o.copy?.text !== text) continue;
    if (!farFrom(o, box)) {
      o.kept = true;
      fade.gone.delete(o);
      return { seen: o.seen, alpha };
    }
    elsewhere = elsewhere || o.seen > 0;
  }
  return { seen: fade.rest || border || elsewhere ? 0 : alpha, alpha };
}
// What was seen of a name in the last frame. A date at the map's border goes on from the one beside its corner (`was`),
// and the other way round, but not where it has gone far: its floor's edge then comes in elsewhere. A name of a kind or a
// shelf that has jumped begins at none where it stands now.
function seenLast(S, l) {
  const { fade } = S,
    same = fade.last.get(l.key),
    known = same || fade.last.get(l.was);
  if (jumped(S, known, l)) return leftBehind(fade, known, l);
  if (known && !((l.border || (!same && l.role === 'date')) && farFrom(known, l.box))) {
    known.kept = true;
    return known;
  }
  return l.role === 'date' ? seenNear(fade, l) : { seen: fade.rest ? 0 : l.alpha, alpha: l.alpha };
}
// How much of a name is seen now that the view tells `alpha` of. Near none of it there is little to go, so it still goes
// with the view, however fast that turns. One that is new at rest, a date at another corner, begins at none. At rest, and as
// the map moves again, it goes on from what was seen `last`: the view may tell more of a date there than on the way.
function settled(S, l) {
  const { fade } = S;
  const { alpha, box } = l,
    end = alpha < KEPT ? 0 : 1,
    to = fade.rest ? end : alpha,
    last = seenLast(S, l),
    was = clamp(fade.from ? last.seen : last.seen + alpha - last.alpha, 0, Math.min(1, alpha / KEPT)),
    near = Math.abs(to - was) <= fade.step ? to : was + Math.sign(to - was) * fade.step,
    // closer than the fit, where the dates change their order, one goes no faster than it fades, whatever the view tells
    seen = l.role === 'date' && S.cam.dist < S.fitDist * 0.99 ? Math.max(near, Math.min(1, last.seen) - fade.step) : near;
  fade.next.set(l.key, { seen, alpha, x: box.x, y: box.y });
  if (seen !== end) fade.due = true;
  return seen;
}
// After them: a name on its way asks for the next frame, or in a moving map for one when it has come to rest.
function endFade(S) {
  const { fade } = S;
  if (!fade.due) return;
  if (fade.rest) invalidate(S);
  else if (!fade.timer)
    fade.timer = setTimeout(() => {
      fade.timer = 0;
      fade.rest = true;
      invalidate(S);
    }, REST_MS);
}
// What a date is left behind as when it goes from here.
function copyOf(S, l) {
  if (!project(S, l.anchor[0], l.anchor[1], l.anchor[2])) return null;
  return { ...l, dx: l.box.x - S.out[0], dy: l.box.y - S.out[1] };
}
// Keeps a date or a name for the painting of the frame; over a mark its words have a thin halo, as far as its plate is
// seen: wholly, unless it says how much.
function lay(S, l, squares) {
  const thin = l.plate && marksUnder(squares, l.box, 0) > 0 ? (l.plateSeen ?? 1) : 0;
  S.laid.push({ ...l, halo: HALO + (THIN_HALO - HALO) * thin });
}
// Takes a date or a name where it was laid: its plate is painted under the marks and its words over them, so it hides
// none. One that is away keeps its room: the others stand where the view tells.
function say(S, l, squares) {
  const { box } = l,
    seen = offKept(S, box),
    alpha = settled(S, l) * seen,
    plate = l.plate && seen > OVER,
    y = box.y + l.size;
  fadeEntry(S, l)[l.role === 'date' ? 'copy' : 'at'] = copyOf(S, l);
  S.labelBoxes.push(box);
  if (!alpha) S.fade.away.add(box);
  if (!alpha && S.fade.rest) return;
  lay(S, { ...l, alpha, plate, y }, squares);
  const plateSeen = plate ? (l.plateSeen ?? 1) : 0;
  S.labels.push({ text: l.text, role: l.role, anchor: l.anchor, ax: l.ax, x: l.x, y, box, plate, plateSeen, alpha, past: l.past });
}
// The plates of the dates and names that have one.
function drawPlates(S) {
  const { ctx, pal } = S;
  for (const { box, alpha, plate, plateSeen = 1 } of S.laid) {
    if (!plate) continue;
    ctx.globalAlpha = alpha * plateSeen;
    ctx.beginPath();
    ctx.roundRect(box.x, box.y, box.w, box.h, 4);
    ctx.fillStyle = pal.css('canvas', 0.92);
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = pal.css('border');
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
}
// Their words.
function writeNames(S) {
  for (const l of S.laid) {
    S.ctx.globalAlpha = l.alpha;
    writeText(S, l.text, l.x, l.y, l);
  }
  S.ctx.globalAlpha = 1;
}
const fadeEntry = (S, l) => /** @type {Seen} */ (S.fade.next.get(l.key));
// Where a date or a name left behind stands now, whole in the map; null when there is no room for it: its floor went behind
// the eye, or it would lie on a name, a date or a mark it did not lie on where it was written. A name may lie on its own new
// place, where it comes in as this one goes.
function roomFor(S, l, squares) {
  if (!project(S, l.anchor[0], l.anchor[1], l.anchor[2])) return null;
  const { w, h } = l.box,
    box = { x: clamp(S.out[0] + l.dx, 0, S.w - w), y: clamp(S.out[1] + l.dy, 0, S.h - h), w, h },
    own = l.role === 'date' ? null : S.fade.next.get(l.key);
  if (S.labelBoxes.some((b) => meets(box, b) && !(b.x === own?.x && b.y === own.y))) return null;
  return namesUnder(squares, box).every((id) => l.over?.has(id)) ? box : null;
}
// The dates that are no longer where they were, after all that stands was laid: each fades out, unless something is
// in its way.
function fadeOut(S, squares) {
  const { fade } = S;
  for (const o of fade.last.values())
    if (o.copy && !o.kept && o.seen > 0) {
      // gathered only now, from the marks as they stood when it was written
      o.copy.over = new Set(namesUnder(fade.squares, o.copy.box));
      fade.gone.add(o);
    }
  fade.squares = squares;
  fade.out = [];
  for (const o of fade.gone) {
    const l = /** @type {Copy & { plate?: boolean }} */ (o.copy);
    o.seen -= fade.step;
    const box = o.seen > 0 && roomFor(S, l, squares);
    if (!box) {
      fade.gone.delete(o);
      continue;
    }
    o.x = box.x;
    o.y = box.y;
    const off = offKept(S, box),
      alpha = o.seen * off;
    lay(S, { ...l, box, x: l.x - l.box.x + box.x, y: box.y + l.size, alpha, plate: l.plate && off > OVER }, squares);
    fade.out.push({ text: l.text, alpha, box });
    S.labelBoxes.push(box); // no later copy lies on it, nor a title
    fade.due = true;
  }
}
// the dates and names, each projected from the point it names; none covers another
function layDatesAndNames(S, G) {
  const squares = markSquares(S),
    env = {
      fit: false,
      right: S.w - S.lies,
      held: S.held,
      rest: S.fade.rest,
      marks: (box) => marksUnder(squares, box, 0) > 0,
      near: (box) => marksOn(squares, box, Infinity),
      boxes: () => S.labelBoxes,
      taken: (box) => hits(S.labelBoxes, box),
      put: (l) => say(S, l, squares),
    };
  const late = layDates(S, G, env);
  layNames(S, G, env);
  for (const l of late) if (!env.taken(l.box)) say(S, l, squares);
  if (env.spare && !S.labels.some((l) => l.role === 'date')) for (const l of env.spare()) if (!env.taken(l.box)) say(S, l, squares);
  fadeOut(S, squares);
  layMore(S, squares);
}
function writeText(S, text, x, y, o) {
  const { ctx, pal } = S;
  ctx.font = fontOf(S, o);
  ctx.textAlign = o.align;
  ctx.lineJoin = 'round';
  ctx.lineWidth = o.halo || HALO;
  ctx.strokeStyle = pal.css('canvas', 0.92);
  ctx.strokeText(text, x, y);
  ctx.fillStyle = pal.css(o.color || 'text');
  ctx.fillText(text, x, y);
}
// How much room there is right and left of a mark for a title `gap` off it.
const roomBeside = (S, it, gap) => ({ gap, right: S.w - S.cover - 6 - (it.sx + gap), left: it.sx - gap - 6 });
// Does a title of this width stand on the right?
const onRight = ({ right, left }, width) => width <= right || (width > left && right >= left);
const titled = (S, it, text, x, y, box, alpha) =>
  S.labels.push({ text, role: 'title', anchor: [it.x, it.y, it.z], ax: it.sx, x, y, box, alpha, plate: true });
// A related note's title stands only right beside its own mark, the chosen title's gap off the middle of one of its
// sides, on two lines at the most, on no lit mark, name or title, and nearer to its mark than to any other lit one. It
// has no plate. Where there is no such place it is left out. It keeps its place while that is one for it; a place it
// loses it fades out of, unless something written has come onto it, and it fades in where it finds the next.
const TITLE = { size: 11.5, weight: 500 },
  TITLE_W = [230, 160, 120], // the widths it is tried at, widest first
  TITLE_LINE = 13,
  TITLE_BESIDE = 5, // px from a mark's side, as the chosen note's title
  TITLE_OVER = 4; // and from over or under it
/** @typedef {{ lines: string[], w: number, cut: number }} Shape  a title as it is said, `cut` of its letters left out */
/** @typedef {'r' | 'l' | 'o' | 'u'} Side  right or left of its mark, over or under it */
/** @typedef {{ shape: number, side: Side, seen: number }} Titled  the place a title has, and how much of it is seen
 *  there */

// `text`, cut until it is no wider than `width`.
function cutTo(S, font, text, width) {
  let out = text;
  for (let n = text.length; n > 2 && textWidth(S, font, out) > width;) out = clip(text, --n);
  return out;
}
// The title on two lines of `width` at the most.
function shapeAt(S, font, title, width) {
  const all = wrap(S, font, title, width),
    rest = title.slice(all[0]?.length).trim(),
    lines = all.length > 2 ? [all[0], cutTo(S, font, rest, width)] : all,
    cut = all.length > 2 && lines[1] !== rest ? rest.length - lines[1].length + 1 : 0;
  return { lines, cut, w: Math.max(0, ...lines.map((l) => textWidth(S, font, l))) };
}
// The ways a title is said: whole on one line, and on two.
function titleShapes(S, font, title) {
  const text = String(title || '')
      .split(/\s+/)
      .filter(Boolean)
      .join(' '),
    w = textWidth(S, font, text),
    one = w <= TITLE_W[0] ? [{ lines: [text], cut: 0, w }] : [];
  return text ? [...one, ...TITLE_W.map((width) => shapeAt(S, font, text, width))] : one;
}
const titleHeight = (shape) => 16.5 + (shape.lines.length - 1) * TITLE_LINE;
// The ways a title is tried: those that leave out least.
function shapesOf(S, font, title) {
  const all = titleShapes(S, font, title),
    least = Math.min(...all.map((s) => s.cut));
  return all.filter((s) => s.cut === least);
}
// The sides of its mark a title may stand at: beside it, the side with the room first, then over and under it.
function titleSides(S, it, shape) {
  const right = onRight(roomBeside(S, it, reachOf(it) + TITLE_BESIDE), shape.w);
  return /** @type {Side[]} */ ([right ? 'r' : 'l', right ? 'l' : 'r', 'o', 'u']);
}
function titleBox(S, it, shape, /** @type {Side} */ side) {
  const w = shape.w + 4,
    h = titleHeight(shape);
  if (side === 'o' || side === 'u') {
    const y = side === 'o' ? it.sy - it.pr - TITLE_OVER - h : it.sy + it.pr + TITLE_OVER;
    return { x: it.sx - w / 2, y, w, h };
  }
  const gap = reachOf(it) + TITLE_BESIDE,
    middle = it.sy - 7.5 - ((shape.lines.length - 1) * TITLE_LINE) / 2;
  return { x: side === 'r' ? it.sx + gap : it.sx - gap - w, y: middle, w, h };
}
/** @typedef {{ name: string, room: Box, face: Box }} Lit  a lit mark: the room a title keeps off, and the mark itself */
const about = (it, rx, ry) => ({ x: it.sx - rx, y: it.sy - ry, w: 2 * rx, h: 2 * ry });
const faceOfMark = (it) => about(it, reachOf(it), it.pr);
// The marks of the chosen note and of its related ones, a number box once.
function litMarks(S) {
  if (!S.linked.length) return []; // nothing is linked without a chosen note: no mark is looked at
  const lit = new Map();
  for (const it of S.vis) if (isLit(S, it.data.id)) lit.set(nameOf(it), it);
  return Array.from(lit, ([name, it]) => ({ name, room: about(it, ...markHalf(it)), face: faceOfMark(it) }));
}
// How far a box is from a mark.
const offMark = (box, m) =>
  Math.hypot(Math.max(m.x - box.x - box.w, box.x - m.x - m.w, 0), Math.max(m.y - box.y - box.h, box.y - m.y - m.h, 0));
// Is the title in `box` on no lit mark, and nearer to its own, `it`, than to any other of them?
function byItsMark(/** @type {Lit[]} */ lit, it, box) {
  const name = nameOf(it),
    own = offMark(box, faceOfMark(it));
  return lit.every((m) => !meets(box, m.room) && (m.name === name || offMark(box, m.face) > own));
}
// Is a seen name or date, a title or the buttons on the box?
const written = (S, box) => S.labelBoxes.some((b) => !S.fade.away.has(b) && meets(b, box));
// In the map left of `right`, and on nothing written and no chosen mark?
const titleFits = (S, box, right = S.w - S.cover) =>
  box.x >= 0 && box.y >= 0 && box.x + box.w <= right && box.y + box.h <= S.h && !hits(S.keep, box) && !written(S, box);
// Is the place it has still one for it? Half a pixel of a name or a mark on its edge does not take it from it, but any of
// a date left behind does, and the reader only as it gets there.
function stillItsPlace(S, it, shape, side, lit) {
  const box = titleBox(S, it, shape, side),
    inner = { x: box.x + 0.5, y: box.y + 0.5, w: box.w - 1, h: box.h - 1 },
    right = S.w - Math.min(S.lies, S.cover);
  return it.sx <= right && titleFits(S, inner, right) && !S.fade.out.some((c) => meets(c.box, box)) && byItsMark(lit, it, box);
}
// The first side of its mark that has a place for it, on the widest lines that have one.
function newTitle(S, it, shapes, lit) {
  for (const [shape, said] of shapes.entries())
    for (const side of titleSides(S, it, said)) {
      const box = titleBox(S, it, said, side);
      if (titleFits(S, box) && byItsMark(lit, it, box)) return { shape, side, seen: 0 };
    }
  return null;
}
// Takes a title to its place about the mark: its words are painted with the names'.
function layTitle(S, { it, shapes }, /** @type {Titled} */ at) {
  const shape = shapes[at.shape],
    box = titleBox(S, it, shape, at.side),
    align = { r: 'left', l: 'right' }[at.side] || 'center',
    x = { left: box.x + 2, right: box.x + box.w - 2 }[align] ?? box.x + box.w / 2,
    y = box.y + 11.5,
    alpha = at.seen;
  S.fade.titles.set(it.data.id, at);
  if (alpha < 1) S.fade.due = true;
  S.labelBoxes.push(box);
  shape.lines.forEach((text, i) => S.laid.push({ ...TITLE, text, align, x, y: y + i * TITLE_LINE, box, alpha }));
  S.labels.push({ text: shape.lines.join(' '), role: 'title', anchor: [it.x, it.y, it.z], ax: it.sx, x, y, box, alpha, plate: false });
}

/** @typedef {Box & { lines: string[], toRight?: boolean | null, pushed?: boolean }} Plate  a title on as many lines as it
 *  needs */
/** @typedef {{ owner?: string, shape: { name: string }, tone: string, hollow: boolean }} Face  an author's small mark
 *  @typedef {{ head?: string, by: { face: Face, text: string }[] }} Said
 *  what the pointer on a mark is told beside or instead of its title: whose it is */
const BY_MARK = 12; // the room of the author's mark before the name
// The plate of a title beside its mark, `dy` under its middle.
function plateBeside(S, it, { gap, font, title, by }, toRight, width, dy) {
  const lines = wrap(S, font, title, width - 8),
    names = by.map((b) => textWidth(S, fontOf(S, {}), b.text) + BY_MARK),
    w = Math.max(...lines.map((l) => textWidth(S, font, l)), ...names) + 8,
    h = (lines.length + by.length) * LINE_H + 3;
  const x = toRight ? it.sx + gap - 4 : it.sx - gap + 4 - w;
  return /** @type {Plate} */ ({ lines, toRight, x, y: it.sy - h / 2 + dy, w, h });
}
// Beside a covered map's mark neither side may have the room: over or under it, `up` steps away.
function plateOverUnder(S, it, look, width, up) {
  const wide = S.w - S.cover,
    p = plateBeside(S, it, look, true, Math.min(width, wide - 4), 0),
    off = 4 + (look.out || 0),
    y = up < 0 ? it.sy - it.pr - off - p.h + (up + 1) * 16 : it.sy + it.pr + off + (up - 1) * 16;
  return { ...p, x: clamp(it.sx - p.w / 2, 2, Math.max(2, wide - 2 - p.w)), y };
}
const wideEnough = (width, room) => Math.min(width, Math.max(PLATE_W[PLATE_W.length - 1], room));
// The plates tried at the k-th step from the mark, best first: every width on each side.
function* platesAt(S, it, look, k) {
  const dy = (k % 2 ? -1 : 1) * Math.ceil(k / 2) * 16,
    up = k % 2 ? -Math.ceil((k + 1) / 2) : k / 2 + 1;
  for (const width of PLATE_W) {
    for (const toRight of [look.first, !look.first])
      yield plateBeside(S, it, look, toRight, wideEnough(width, toRight ? look.right : look.left), dy);
    if (S.cover) yield plateOverUnder(S, it, look, width, up);
  }
}
// Is a plate in the map, left of the reader?
const inMap = (S, p) => p.x >= 2 && p.y >= 2 && p.x + p.w <= S.w - S.cover - 2 && p.y + p.h <= S.h - 2;
// The chosen note's title stands only near its own mark: beside it, up to CHOSEN_STEPS line steps up or down, or over or
// under it, as many steps away; and at all these places again further out, by so many px. That is 104 places.
const CHOSEN_OUT = [0, 4, 8, 12],
  CHOSEN_STEPS = 4,
  CHOSEN_NEARER = 6, // px a place as good must be nearer for the title to leave the one it has: it would go to and fro
  CHOSEN_HOP = 12, // px it may go against its mark in a frame; to go further it fades out first
  OVER_GIVES = 1.5, // px a place over or under the mark counts as further off: of two as near, beside comes first
  CHOSEN_FIRST = 0.05; // of it is seen at the least where it comes in: a plate that takes room is never wholly unseen
const STEP_PX = 16;
/** @typedef {{ side: Side, step: number, out: number, width: number }} Spot  one of those places */
/** @typedef {{ own: Box, lit: Lit[], chain: Set<string> }} Marks  the chosen note's mark, the other lit ones, and the names
 *  of those of the note that replaces it or is replaced by it */
// Beside the mark the widest of the plate's widths that has the room there, over and under it the widest of all.
function widthAt(look, /** @type {Side} */ side, out) {
  if (side === 'o' || side === 'u') return PLATE_W[0];
  const room = (side === 'r' ? look.right : look.left) - out;
  return PLATE_W.find((w) => w <= room) ?? PLATE_W[PLATE_W.length - 1];
}
function* nearSpots(look) {
  const sides = /** @type {Side[]} */ (look.first ? ['r', 'l'] : ['l', 'r']),
    steps = Array.from({ length: 2 * CHOSEN_STEPS + 1 }, (_, k) => (k % 2 ? -1 : 1) * Math.ceil(k / 2));
  for (const out of CHOSEN_OUT) {
    for (const step of steps) for (const side of sides) yield { side, step, out, width: widthAt(look, side, out) };
    for (let step = 1; step <= CHOSEN_STEPS; step++)
      for (const side of /** @type {Side[]} */ (['o', 'u'])) yield { side, step, out, width: widthAt(look, side, out) };
  }
}
/** @returns {Plate} */
function plateAt(S, it, look, /** @type {Spot} */ { side, step, out, width }) {
  const further = { ...look, out, gap: look.gap + out };
  S.fade.tries++;
  if (side !== 'o' && side !== 'u') return plateBeside(S, it, further, side === 'r', width, step * STEP_PX);
  const p = plateOverUnder(S, it, further, width, side === 'o' ? -step : step);
  // one that the map's edge or the reader pushes along is not over or under its mark
  p.pushed = Math.abs(p.x + p.w / 2 - it.sx) > CHOSEN_HOP;
  return p;
}
function chosenMarks(S, it) {
  const chain = S.linked.filter((l) => l.type !== 'same_topic').map((l) => nameOf(S.items.get(l.id)));
  return /** @type {Marks} */ ({
    own: faceOfMark(it),
    lit: litMarks(S).filter((m) => m.name !== nameOf(it)),
    chain: new Set(chain),
  });
}
// Right beside its mark and level with it.
const isLevel = (/** @type {Spot} */ { side, step, out }) => !step && !out && (side === 'r' || side === 'l');
// How a plate fares, the less the better: the lit marks it covers, and more than all of them where one it leaves seen is as
// near as its own, but right beside its own, level with it, it is read as that one's. Infinity where it may not stand: out of
// the map, on a name, or on a mark of the chain.
function rankOf(S, /** @type {Plate} */ p, /** @type {Marks} */ { own, lit, chain }, /** @type {Spot} */ spot) {
  if (p.pushed || !inMap(S, p) || written(S, p) || hits(S.keep, p)) return Infinity;
  const on = lit.filter((m) => meets(p, m.face)),
    far = offMark(p, own),
    nearest = isLevel(spot) || lit.every((m) => on.includes(m) || offMark(p, m.face) > far);
  if (on.some((m) => chain.has(m.name))) return Infinity;
  return on.length + (nearest ? 0 : lit.length + 1);
}
// How far a place is off the mark.
const farOf = ({ spot, p }, marks) => offMark(p, marks.own) + (spot?.side === 'o' || spot?.side === 'u' ? OVER_GIVES : 0);
// Of all the places, nearest to the mark first, the first that is off every lit mark with its own the nearest; with none
// such, the one of the least rank. Null when the plate may stand at none.
function searchNear(S, it, look, marks) {
  const places = Array.from(nearSpots(look), (spot) => {
    const p = plateAt(S, it, look, spot);
    return { spot, p, far: farOf({ spot, p }, marks) };
  }).sort((a, b) => a.far - b.far);
  let best = /** @type {(typeof places)[number] | null} */ (null),
    least = Infinity;
  for (const place of places) {
    const rank = rankOf(S, place.p, marks, place.spot);
    if (rank < least) [best, least] = [place, rank];
    if (!rank) break;
  }
  return best && { ...best, rank: least };
}
/** @typedef {{ id: string, frame: number, spot: Spot | null, seen: number, dx: number, dy: number }} Chosen  where the
 *  chosen note's title stood in the last frame, against its mark, and how much of it was seen; no spot: the last resort */
// Whether the plate of a place would be another one at the width there is room for now.
function isStale(S, it, look, /** @type {Spot} */ spot, /** @type {Plate} */ p) {
  const width = widthAt(look, spot.side, spot.out);
  if (width === spot.width) return false;
  const now = plateAt(S, it, look, { ...spot, width });
  return now.w !== p.w || now.h !== p.h;
}
// How the title fares at a place of the last frame: `best` where no search can find a better one.
function fareAt(S, it, look, marks, /** @type {Spot} */ spot) {
  const p = plateAt(S, it, look, spot),
    rank = rankOf(S, p, marks, spot),
    stale = isStale(S, it, look, spot, p);
  return { spot, p, rank, stale, best: !rank && !stale && isLevel(spot) };
}
// The place it had in the last frame as it is now. It `stays` seen where the mark was outside the map and still is: it is
// held in the map, whatever way the mark goes. The reader that comes has a frame drawn twice, the first of the two without
// the title where the mark is still where the reader will lie: one draw may be left out.
function heldPlace(S, it, look, marks, inView) {
  const held = /** @type {Chosen | null} */ (S.fade.chosen);
  if (!held || held.id !== it.data.id || held.frame < S.frames - 2) return null;
  if (inView && held.spot) return { ...held, ...fareAt(S, it, look, marks, held.spot) };
  return { ...held, spot: null, p: lastPlate(S, it, look, marks), rank: Infinity, stays: !inView && !held.spot };
}
// A place of a less rank is better, and one of the same rank where it is nearer by CHOSEN_NEARER or the one it has is stale;
// with none found, the last resort only where the one it has is no place any more.
function isBetter(best, had, marks) {
  if (!best) return had.rank === Infinity;
  if (best.rank !== had.rank) return best.rank < had.rank;
  return had.stale || best.far <= farOf(had, marks) - CHOSEN_NEARER;
}
// Where the title would stand in this frame: the place it has while none is better; while its mark is outside the map
// none is looked for.
function wantedPlace(S, it, look, marks, had, inView) {
  if (had?.best) return had;
  const best = inView ? searchNear(S, it, look, marks) : null;
  if (had && !isBetter(best, had, marks)) return had;
  return best || { spot: /** @type {Spot | null} */ (null), p: lastPlate(S, it, look, marks) };
}
const againstMark = (it, p) => ({ dx: p.x - it.sx, dy: p.y + p.h / 2 - it.sy });
// Whether there is still some of it to fade out where it is, and it may stand there.
const staysToFade = (S, had, to) =>
  had.seen - S.fade.step > 0 && inMap(S, had.p) && (had.rank < Infinity || (!had.spot && !!to.spot && !written(S, had.p)));
// What the title shows in this frame, and how much of it. It goes to another place at once where that is CHOSEN_HOP at
// the most from where it stood against its mark; further, it fades out where it is, while it may stand there, and in there.
function movedPlace(S, it, had, to) {
  if (!had) return { to, seen: 1 };
  const { step } = S.fade,
    at = againstMark(it, to.p);
  if (to === had || had.stays || Math.hypot(at.dx - had.dx, at.dy - had.dy) <= CHOSEN_HOP)
    return { to, seen: Math.min(1, had.seen + step) };
  return staysToFade(S, had, to) ? { to: had, seen: had.seen - step } : { to, seen: clamp(step, CHOSEN_FIRST, 1) };
}
// The chosen note's plate and how much of it is seen.
function chosenPlate(S, it, look) {
  const marks = chosenMarks(S, it),
    inView = it.sx >= 0 && it.sy >= 0 && it.sx <= S.w - S.cover && it.sy <= S.h,
    had = heldPlace(S, it, look, marks, inView),
    { to, seen } = movedPlace(S, it, had, wantedPlace(S, it, look, marks, had, inView));
  if (seen < 1) S.fade.due = true;
  S.fade.chosen = { id: it.data.id, frame: S.frames, spot: to.spot, seen, ...againstMark(it, to.p) };
  return { p: to.p, alpha: seen };
}
// The first free place for the plate: close to its mark where it covers no name and no lit mark, else at the nearest
// place that covers no name. Null when there is none. The chosen note's has a search of its own, chosenPlate.
function freePlate(S, it, look) {
  const hasSel = !!S.selected && S.items.has(S.selected),
    // only the lit marks push it away: a dimmed one may lie under the plate
    lit = S.vis.filter((q) => q !== it && (!hasSel || isLit(S, q.data.id))),
    marks = lit.map((q) => ({ x: q.sx - reachOf(q), y: q.sy - q.pr, w: 2 * reachOf(q), h: 2 * q.pr }));
  for (const onMarks of [false, true])
    for (let k = 0; k <= (onMarks ? 24 : 4); k++)
      for (const p of platesAt(S, it, look, k)) if (inMap(S, p) && !taken(S, p) && (onMarks || !hits(marks, p))) return p;
  return null;
}
// No place is free: inside the map beside its mark, off the buttons and off the marks that are never covered. The chosen
// note's covers no mark of the note that replaces it or is replaced by it where another side of its mark is free of them.
function lastPlate(S, it, look, /** @type {Marks | null} */ marks = null) {
  const chain = marks ? marks.lit.filter((m) => marks.chain.has(m.name)) : [];
  let first = /** @type {Plate | null} */ (null);
  for (const p of lastPlates(S, it, look, !!marks)) {
    if (!chain.some((m) => meets(p, m.face))) return p;
    first = first || p;
  }
  return /** @type {Plate} */ (first);
}
// Beside its mark, first on the side with the room, then over and under it, each brought into the map.
function* lastPlates(S, it, look, chosen = false) {
  for (const toRight of [look.first, !look.first]) {
    const width = chosen ? widthAt(look, toRight ? 'r' : 'l', 0) : wideEnough(PLATE_W[0], toRight ? look.right : look.left);
    yield intoMap(S, plateBeside(S, it, look, toRight, width, 0));
  }
  for (const up of [-1, 1]) yield intoMap(S, plateOverUnder(S, it, look, PLATE_W[0], up));
}
function intoMap(S, /** @type {Plate} */ p) {
  const wide = S.w - S.cover;
  p.x = clamp(p.x, 2, Math.max(2, wide - 2 - p.w));
  p.y = clamp(p.y, 2, Math.max(2, S.h - 2 - p.h));
  if (S.ctl && meets(S.ctl, p)) p.y = S.ctl.y + S.ctl.h + 2;
  // over or under a mark that is never covered, whichever stays in the map
  for (const k of S.keep) if (meets(k, p)) p.y = k.y + k.h + 2 + p.h <= S.h ? k.y + k.h + 2 : Math.max(2, k.y - p.h - 2);
  return p;
}
// The lines under the plate's words: each author's mark and name, from the plate's left or right edge.
function writeBy(S, p, by) {
  const { ctx } = S;
  ctx.font = fontOf(S, {});
  ctx.fillStyle = S.pal.css('text-2');
  by.forEach(({ face, text }, i) => {
    const y = p.y + 12.5 + (p.lines.length + i) * LINE_H,
      left = p.toRight ? p.x + 4 : p.x + p.w - 4 - textWidth(S, ctx.font, text) - BY_MARK;
    drawFace(S, face, left + 4, y - 4, 3.2);
    ctx.textAlign = 'left';
    ctx.fillStyle = S.pal.css('text-2');
    ctx.fillText(text, left + BY_MARK, y);
  });
}
// The pointer on a mark is told whose it is, under its title; on a crowd mark how many notes are there, and whose.
function saidAt(S, it) {
  if (it.crowd) {
    const more = it.authors > it.faces.length ? ' · ' + it.authors + ' authors' : '';
    return /** @type {Said} */ ({ head: it.crowd + ' notes here' + more, by: it.faces.map((face) => ({ face, text: face.owner })) });
  }
  const here = S.here > 1 ? ' · ' + S.here + ' notes here' : '';
  const face = { shape: it.shape, tone: it.tone, hollow: retired(it.data) };
  return /** @type {Said} */ ({ by: [{ face, text: it.data.owner + here }] });
}
// What a plate holds and where it is tried first.
function lookOfPlate(S, it, font, said) {
  const room = roomBeside(S, it, reachOf(it) + 9),
    { head: title = it.data.title, by = [] } = said || {};
  return { ...room, font, title, by, first: onRight(room, Math.min(PLATE_W[0], textWidth(S, font, title))) };
}
// The title of the chosen or hovered note is said whole, on as many lines as it needs, on a plate of its own, so nothing
// under it mixes with its letters. It always has its place, and never lies under the two buttons. With `said` the plate
// also tells what the pointer is told.
function placePlate(S, it, said) {
  const font = `700 11.5px ${S.pal.font}`,
    look = lookOfPlate(S, it, font, said),
    // not a number box's own plate, though the chosen note may be in it
    chosen = it.data.id === S.selected && !said?.head,
    { p, alpha } = chosen ? chosenPlate(S, it, look) : { p: freePlate(S, it, look) || lastPlate(S, it, look), alpha: 1 },
    x = p.toRight ? p.x + 4 : p.x + p.w - 4;
  S.labelBoxes.push(p);
  keepPlate(S, it, { p, x, alpha }, said);
  return { p, x, alpha, font, by: look.by };
}
function paintPlate(S, { p, x, alpha, font, by }) {
  const { ctx, pal } = S;
  ctx.globalAlpha = alpha;
  ctx.beginPath();
  ctx.roundRect(p.x, p.y, p.w, p.h, 4);
  ctx.fillStyle = pal.css('canvas', 0.95);
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = pal.css('border');
  ctx.stroke();
  ctx.font = font;
  ctx.textAlign = p.toRight ? 'left' : 'right';
  ctx.fillStyle = pal.css('text');
  p.lines.forEach((line, i) => ctx.fillText(line, x, p.y + 12.5 + i * LINE_H));
  writeBy(S, p, by);
  ctx.globalAlpha = 1;
}
// What the frame keeps of a plate: what it told the pointer and, unless it is a crowd's and so names no note, the title.
function keepPlate(S, it, { p, x, alpha }, said) {
  const words = p.lines.join(' '),
    box = { x: p.x, y: p.y, w: p.w, h: p.h };
  if (said) {
    S.said = { words, by: said.by.map((b) => b.text), box };
    if (said.head) return;
  }
  titled(S, it, words, x, p.y + 12.5, box, alpha);
}
// Has the note a title on the map? A covered mark has none; the pointer is on the part of it that is seen.
const hasTitle = (S, it, pointed) => it && it.ok && (it === pointed || !(S.cover && it.sx > S.w - S.cover));
// What the title's plate of `it` tells the pointer too. The chosen note of a number box keeps its title alone: the box
// is told on a plate of its own.
const toldWith = (S, it, pointed) => (it === pointed && !it.crowd ? saidAt(S, it) : null);
// The places of the titles of the hovered and the selected note, then of its related ones. Returns the plates of the
// first two, which are painted over everything.
function placeTitles(S, chosen, hovered) {
  const pointed = S.pile.hidden ? hovered : null, // the open list of the notes at a place speaks for it
    seen = new Set(),
    onMap = (it) => hasTitle(S, it, pointed),
    fresh = (it) => onMap(it) && !seen.has(it),
    plates = [];
  // a number box stands for many notes: no one title
  for (const it of [chosen, hovered?.crowd ? null : hovered])
    if (fresh(it)) {
      seen.add(it);
      plates.push(placePlate(S, it, toldWith(S, it, pointed)));
    }
  if (pointed?.crowd && onMap(pointed)) plates.push(placePlate(S, pointed, saidAt(S, pointed)));
  placeRelated(S, seen, pointed, plates);
  return plates;
}
// The titles of the chosen note's related ones, while they are few, but for those `seen` on a plate already, and for a
// note whose mark is under one of those `plates`: a title beside what is not seen would name another. First the
// ones that keep their places, then those that fade out of theirs, then the ones that look for one; in each the notes of
// the chosen one's chain first, then the nearest to the viewer.
function placeRelated(S, seen, pointed, plates) {
  const related = linkedShown(S);
  if (related.length > 12) return;
  const { fade } = S,
    font = fontOf(S, TITLE),
    lit = litMarks(S),
    step = fade.fresh ? 1 : fade.step;
  const notes = [];
  for (const { id, type } of related) {
    const it = S.items.get(id);
    if (!it.ok) fade.titles.delete(id);
    else if (!seen.has(it)) {
      const hidden = plates.some(({ p }) => meets(p, faceOfMark(it)));
      notes.push({ it, hidden, chain: type !== 'same_topic', shapes: shapesOf(S, font, it.data.title) });
    }
  }
  notes.sort((a, b) => Number(b.chain) - Number(a.chain) || a.it.zc - b.it.zc);
  const without = keptTitles(S, notes, lit, step);
  for (const note of fadingTitles(S, without)) {
    const at = !note.hidden && hasTitle(S, note.it, pointed) ? newTitle(S, note.it, note.shapes, lit) : null;
    if (at) layTitle(S, note, { ...at, seen: Math.min(1, step) });
  }
  fade.fresh = false;
}
// Lays those whose places are still theirs, a `step` more of each seen; returns the others.
function keptTitles(S, notes, lit, step) {
  return notes.filter((note) => {
    const held = S.fade.titles.get(note.it.data.id),
      shape = held && note.shapes[held.shape];
    if (!shape || note.hidden || !stillItsPlace(S, note.it, shape, held.side, lit)) return true;
    layTitle(S, note, { ...held, seen: Math.min(1, held.seen + step) });
    return false;
  });
}
// Lays those that have lost their places, a step less of each seen; returns the ones that are gone or had none. One that
// something written has come onto is gone at once: two texts are never laid on each other.
function fadingTitles(S, notes) {
  return notes.filter((note) => {
    const { id } = note.it.data,
      held = S.fade.titles.get(id),
      seen = held ? held.seen - S.fade.step : 0,
      shape = held && note.shapes[held.shape];
    if (seen > 0 && shape && !written(S, titleBox(S, note.it, shape, held.side))) {
      layTitle(S, note, { ...held, seen });
      return false;
    }
    S.fade.titles.delete(id);
    return true;
  });
}
// The time since the last frame, for the names on their way; the first one shows the map as it rests.
const sinceLast = (S, now) => (S.drawnAt ? clamp(now - S.drawnAt, 0, FRAME_MOST) : Infinity);
/**
 * Draws the map as it is now. One that is not shown stays dirty: it is drawn when it is shown again.
 * @param {any} S
 * @param {number} [ms] the time since the last frame, for the checks: Infinity draws the map as it rests in this view
 */
export function draw(S, ms) {
  if (!S.set || !S.shown) return;
  S.dirty = false;
  const t0 = performance.now(),
    { ctx, w, h, dpr, geo: G } = S;
  palette(S);
  updateCam(S);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  ctx.globalAlpha = 1;
  ctx.textBaseline = 'alphabetic';
  S.labelBoxes = S.ctl ? [S.ctl] : []; // no name stands under the buttons
  S.labels = [];
  S.laid = [];
  S.said = null;
  S.shaded = [];
  S.drawn = 0;
  S.fade.tries = 0;
  S.frames++;
  if (!G) {
    S.vis = []; // no notes, no marks: what the pointer was told goes with the last of them
    S.placed();
    return;
  }
  place(S);
  drawWalls(S, G);
  drawLevels(S, G);
  S.vis = placeMarks(S).sort((a, b) => b.zc - a.zc);
  S.placed();
  S.keep = keptBoxes(S);
  const hasSel = !!S.selected && S.items.has(S.selected),
    chosen = seenItem(S, S.selected),
    hovered = seenItem(S, S.hover),
    crowds = crowdsOf(S);
  if (chosen) drawLinks(S, chosen);
  drawDrops(S, G, crowds, hasSel);
  drawSupersedes(S);
  beginFade(S, ms ?? sinceLast(S, t0));
  layDatesAndNames(S, G);
  const plates = placeTitles(S, chosen, hovered);
  endFade(S); // after all that may be on its way
  drawPlates(S);
  drawMarks(S, crowds, hasSel);
  drawRings(S, chosen, hovered);
  writeMore(S, crowds, hasSel);
  writeNames(S);
  for (const plate of plates) paintPlate(S, plate);
  S.drawnAt = t0;
  S.lastMs = performance.now() - t0;
}
