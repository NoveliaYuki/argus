// Memory: the lines of a frame that connect the marks, under the marks and the names.

import { project } from './map-camera.js';
import { ends, previewEdges, restingEdges, selectionEdges } from './links.js';

/**
 * @typedef {import('./map3d.js').Item} Item
 * @typedef {{ type: string, tail: string, head: string, rest: boolean, alpha: number, arrow: boolean }} Line  one line
 *  as the last frame drew it
 */

// Each tier's stroke as it is shown for a note, and fainter at rest.
const STYLE = {
  supersedes: { tone: 'warn', width: 1.8, alpha: 0.95, dash: [], rest: { width: 1.3, alpha: 0.65 }, head: 6 },
  mentions: { tone: 'text-2', width: 1.2, alpha: 0.95, dash: [], rest: { width: 0.9, alpha: 0.5 }, head: 0 },
  same_task: { tone: 'text-2', width: 1.1, alpha: 0.8, dash: [3, 4], rest: { width: 0.9, alpha: 0.4 }, head: 0 },
};
const GAP = 1.5, // px between a mark and the end of its line
  SHORT = 8; // px of line below which two marks are too close for one

// The connections this frame shows, and whether they are the faint ones of the map at rest.
function frameEdges(S, focus) {
  const at = [S.hover, S.cursor];
  if (S.selected && S.items.has(S.selected))
    return { edges: selectionEdges(S.selected, S.links, focus.lit, at), rest: false, over: new Set() };
  if (focus.dim) return { edges: previewEdges(/** @type {string} */ (S.hover), S.links), rest: false, over: new Set() };
  const resting = restingEdges(S.links, S.linkMode);
  // the pointer on a crowd mark is told its first note's replacements, on top of what rests
  const over = S.links.filter((e) => e.type === 'supersedes' && (at.includes(e.from) || at.includes(e.to)));
  return { edges: [...over, ...resting.filter((e) => !over.includes(e))], rest: true, over: new Set(over) };
}

// `from` moved `by` px toward `to`.
function toward(from, to, by) {
  const d = Math.hypot(to[0] - from[0], to[1] - from[1]) || 1;
  return [from[0] + ((to[0] - from[0]) * by) / d, from[1] + ((to[1] - from[1]) * by) / d];
}

// The curve between two marks, lifted over the floor as far as they stand apart, from edge to edge of
// them; null where they are too close, or behind the eye.
function curve(S, a, b, reach) {
  const lift = Math.hypot(a.x - b.x, a.z - b.z) * 0.1;
  if (!project(S, (a.x + b.x) / 2, (a.y + b.y) / 2 + lift, (a.z + b.z) / 2)) return null;
  const q = [S.out[0] * 2 - (a.sx + b.sx) / 2, S.out[1] * 2 - (a.sy + b.sy) / 2],
    ra = reach(a) + GAP,
    rb = reach(b) + GAP;
  if (Math.hypot(a.sx - b.sx, a.sy - b.sy) < ra + rb + SHORT) return null;
  return { a: toward([a.sx, a.sy], q, ra), q, b: toward([b.sx, b.sy], q, rb) };
}

// A chevron at the end of the curve, pointing along it.
function chevron(ctx, { q, b }, size) {
  const back = toward(b, q, size),
    nx = (back[1] - b[1]) * 0.65,
    ny = (b[0] - back[0]) * 0.65;
  ctx.setLineDash([]);
  ctx.beginPath();
  ctx.moveTo(back[0] + nx, back[1] + ny);
  ctx.lineTo(b[0], b[1]);
  ctx.lineTo(back[0] - nx, back[1] - ny);
  ctx.stroke();
}

function stroke(S, path, type, rest, alpha) {
  const { ctx, pal } = S,
    style = STYLE[type],
    look = rest ? style.rest : style;
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = pal.css(style.tone);
  ctx.lineWidth = look.width;
  ctx.setLineDash(style.dash);
  ctx.beginPath();
  ctx.moveTo(path.a[0], path.a[1]);
  ctx.quadraticCurveTo(path.q[0], path.q[1], path.b[0], path.b[1]);
  ctx.stroke();
  if (style.head) chevron(ctx, path, rest ? style.head - 1 : style.head);
}

// The two marks a connection runs between, and the two places they stand at; null where it has no
// line: a note off the screen, or both on one crowd mark.
function marksOf(S, e) {
  const { tail, head } = ends(e),
    a = S.items.get(tail),
    b = S.items.get(head);
  if (!a?.ok || !b?.ok || (a.crowd && a.cell === b.cell)) return null;
  const pair = JSON.stringify([a.crowd ? a.cell : tail, b.crowd ? b.cell : head].sort());
  return { tail, head, a, b, pair };
}

// How one is drawn: faint where it rests, and fainter there beside a search that found neither end.
function lookOf(S, e, { rest, over }, { tail, head }) {
  const faint = rest && !over.has(e),
    style = STYLE[e.type],
    unfound = !!S.matches && !(S.matches.has(tail) && S.matches.has(head)),
    alpha = faint ? style.rest.alpha * (unfound ? 0.3 : 1) : style.alpha;
  return { faint, alpha, arrow: !!style.head };
}

// Draws one connection and says what was drawn; null where it has no line, its marks are too close,
// or its two places have their line already (the notes of a crowd mark share one).
function connect(S, e, frame, seen, reach) {
  const marks = marksOf(S, e),
    path = marks && !seen.has(marks.pair) ? curve(S, marks.a, marks.b, reach) : null;
  if (!marks || !path) return null;
  seen.add(marks.pair);
  const { faint, alpha, arrow } = lookOf(S, e, frame, marks);
  stroke(S, path, e.type, faint, alpha);
  return /** @type {Line} */ ({ type: e.type, tail: marks.tail, head: marks.head, rest: faint, alpha, arrow });
}

/**
 * Draws the frame's connections between the marks on screen, one line for each two marks, and keeps
 * in S.lines what was drawn.
 * @param {any} S
 * @param {{ dim: number, lit: (id: string) => boolean }} focus
 * @param {(it: Item) => number} reach how far a mark reaches to its sides
 */
export function drawConnections(S, focus, reach) {
  const frame = frameEdges(S, focus),
    seen = new Set();
  S.ctx.lineCap = 'round';
  S.ctx.lineJoin = 'round';
  S.lines = frame.edges.map((e) => connect(S, e, frame, seen, reach)).filter((l) => !!l);
  S.ctx.setLineDash([]);
  S.ctx.globalAlpha = 1;
}
