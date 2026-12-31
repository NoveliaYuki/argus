// The cards of the Agents diagram in both looks: what each says, its slime, its badge
// and its spinner (canvas.js).

import { el, ms, now, shortDuration, plural, agoWords } from '../app/util.js';
import { isQuiet, isSolo } from './layout.js';
import { proTitle } from './pro-title.js';
import { v3icons, routeOf, glyphs, glyphOf, stateMark, modelFamily, yesText, workerIco, workerMark, workerSvg } from './common.js';
import { plainMarkdown } from './markdown.js';
import { slimes } from '../app/slimes.js';
import { openWords } from './facts.js';
import { facts, hideTip, paintHot, rests, select, showTip, shutFacts } from './canvas-hover.js';

/** @typedef {import('./canvas.js').Diagram} Diagram */
/** @typedef {import('./canvas.js').Lay} Lay */

const STATE_WORD = { running: 'Running', idle: 'Idle', waiting: 'Waiting', finished: 'Finished', failed: 'Failed', died: 'Died' };

/** The diagram's clock: while the server is away it stands at the last reading. */
export const clock = (/** @type {Diagram} */ cv) => cv.awayAt || now();
/** How long a card's agent runs, or since when a worker has ended. */
export function elapsed(/** @type {Diagram} */ cv, b) {
  const st = ms(b.started);
  if (b.state === 'running' && !isNaN(st)) return shortDuration(Math.max(0, clock(cv) - st));
  if (b.state !== 'running' && b.type === 'worker') {
    const en = ms(b.ended);
    if (!isNaN(en)) return (cv.skin === 'professional' ? shortDuration : agoWords)(Math.max(0, clock(cv) - en));
  }
  return '';
}

function sigOf(b) {
  return JSON.stringify([
    b.name,
    b.role,
    b.agent,
    b.model,
    b.state,
    b.task,
    b.note,
    b.causeClass,
    b.projects,
    b.workers,
    b.openTasks,
    b.stack,
    b.avatars,
    b.progress,
    b.vaultOpen,
    b.orderCount,
    !!b.started,
    (b.needs || []).map((n) => [n.task, n.question]),
  ]);
}

function boxEl(b) {
  const a = el('a.ag-open', { href: '#/agents/' + b.href, 'data-id': b.id });
  const root = el('div.ag-box', { 'data-type': b.type, 'data-id': b.id });
  root.append(a);
  return root;
}

const span = (cls, kids, attrs) => el('span' + (cls ? '.' + cls : ''), attrs || null, ...(kids || []));
const html = (node, h) => {
  node.innerHTML = h;
  return node;
};

// The glyph of an agent with the ring of its state and the shape in the corner.
function glyphEl(b) {
  const kind = b.type === 'worker' ? b.role : b.type;
  const g = span('ag-glyph', [], { 'data-kind': String(kind || 'job') });
  html(g, glyphOf(kind));
  g.append(el('i.ag-ring'), html(span('ag-mark'), stateMark(b.state)));
  return g;
}

function modelChip(model) {
  if (!model) return null;
  const fam = modelFamily(model);
  return span('ag-model', [el('i.ag-fam'), span('', [], { text: model })], { 'data-family': fam, title: 'Model ' + model });
}

const frac = (p) => {
  if (!p) return null;
  if (p.total) return Math.min(1, (p.met || 0) / p.total);
  if (p.cap) return Math.min(1, (p.spent || 0) / p.cap);
  return null;
};

function progressEl(b) {
  const f = frac(b.progress);
  if (f == null) return null;
  const bar = span('ag-bar', [el('i')], { 'data-hot': !b.progress.total && f > 0.85 ? '1' : null, 'aria-hidden': 'true' });
  /** @type {HTMLElement} */ (bar.firstChild).style.width = (f * 100).toFixed(1) + '%';
  return bar;
}

// How many of a coordinator's open tasks are in each state.
const stackWords = (stack) =>
  STACK.filter(([k]) => stack[k]).map(([k, w]) => stack[k] + ' ' + (k === 'needs_owner' && stack[k] === 1 ? 'needs you' : w));

const STACK = [
  ['needs_owner', 'need you'],
  ['stalled', 'stalled'],
  ['active', 'active'],
  ['waiting', 'waiting'],
  ['planned', 'planned'],
];

function stackEl(b) {
  const total = STACK.reduce((n, [k]) => n + (b.stack[k] || 0), 0);
  // A task whose question is no longer listed has no part of the bar, but is open.
  if (!total) return span('ag-stack is-none', [], { title: b.openTasks ? openWords(b.openTasks) : 'No open task' });
  const bar = span('ag-stack', [], {
    role: 'img',
    'aria-label': stackWords(b.stack).join(', '),
  });
  bar.title = stackWords(b.stack).join(' · ');
  for (const [k] of STACK) {
    if (!b.stack[k]) continue;
    const seg = el('i', { 'data-s': k });
    seg.style.flex = String(b.stack[k]);
    bar.append(seg);
  }
  return bar;
}

function dotsEl(b) {
  const list = b.projects || [];
  const wrap = span('ag-dots-proj', [], { title: list.length ? 'Projects: ' + list.join(', ') : 'No project' });
  list.slice(0, 6).forEach((name) => {
    const d = el('i', { 'data-c': String(hash(name) % 6) });
    wrap.append(d);
  });
  return wrap;
}

function avatarsEl(b) {
  const list = b.avatars || [];
  const wrap = span('ag-avatars', [], {
    title: list.length
      ? list.length + (list.length === 1 ? ' worker running: ' : ' workers running: ') + list.map((a) => a.job + ' ' + a.kind).join(', ')
      : 'No worker running',
  });
  list.slice(0, 5).forEach((a) => wrap.append(html(span('ag-av', [], { 'data-kind': a.kind }), glyphOf(a.kind))));
  if (list.length > 5) wrap.append(span('ag-av ag-av-more', [], { text: '+' + (list.length - 5) }));
  return wrap;
}

const hash = (str) => {
  let h = 7;
  for (const c of String(str)) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return h;
};

// What turns by itself lies beside the drawing (sheet), in both looks: the card
// of a running worker keeps the place of its spinner free, and it lies over that.
// It turns as a whole element: a transform on the element is moved by the
// compositor, one on a part inside the SVG is repainted every frame.
function setTurn(/** @type {Diagram} */ cv, entry) {
  const slot = entry.el.querySelector('[data-ico="spin"]');
  if (entry.watched && cv.slotSize) cv.slotSize.unobserve(entry.watched);
  entry.slot = slot;
  // The status of a Professional card hangs from the right: as wide as it is, so far in is the place.
  entry.watched = slot && (slot.closest('.pr-status') || slot);
  if (!slot) {
    dropTurn(cv, entry);
    return;
  }
  if (cv.slotSize) cv.slotSize.observe(entry.watched);
  if (entry.turn) return;
  entry.turn = html(span('pr-turn', [], { 'data-of': entry.box.id }), workerSvg('running'));
  if (cv.turning) cv.turning.observe(entry.turn);
  cv.turns.append(entry.turn);
}

function dropTurn(/** @type {Diagram} */ cv, entry) {
  if (entry.watched && cv.slotSize) cv.slotSize.unobserve(entry.watched);
  entry.watched = null;
  if (!entry.turn) return;
  if (cv.turning) cv.turning.unobserve(entry.turn);
  entry.turn.remove();
  entry.turn = null;
}

/**
 * Each spinner to the middle of its place and as large as it (a Professional
 * mark has a margin in its), in px of the diagram.
 */
export function placeTurns(/** @type {Diagram} */ cv) {
  const all = [...cv.boxEls.values()].filter((e) => e.turn);
  const spots = new Float32Array(cv.skin === 'slimes' ? all.length * 3 : 0);
  if (all.length) place(cv, all, spots);
  // The canvas the slimes are painted on runs anyway: it turns them there.
  if (spots.length || cv.spins.spots.length) {
    cv.spins.spots = spots;
    if (window.MascotGL) window.MascotGL.spin(cv.root, cv.spins);
  }
}

function place(/** @type {Diagram} */ cv, all, spots) {
  const o = cv.drawing.getBoundingClientRect();
  const at = all.map((e) => e.slot.getBoundingClientRect());
  const part = cv.skin === 'slimes' ? 1 : 12 / 14;
  all.forEach((e, i) => {
    const r = at[i];
    const spot = [
      ((r.left + r.right) / 2 - o.left) / cv.view.k,
      ((r.top + r.bottom) / 2 - o.top) / cv.view.k,
      (r.width / cv.view.k) * part,
    ];
    ['--x', '--y', '--d'].forEach((v, n) => e.turn.style.setProperty(v, spot[n].toFixed(2)));
    if (spots.length) spots.set(spot, i * 3);
  });
}

// The Professional card: a header (icon, name, status; no role word, the icon and the place in the chart say it), then
// the current task (id and title, on as many lines as pro-title.js gives it) and the running time.
// A colour stripe on the left edge carries the status. No circle, no ring.
function proParts(b, word, time, w) {
  const worker = b.type === 'worker';
  const ico = html(span('pr-ico', [], { 'aria-hidden': 'true' }), glyphOf(worker ? b.role : b.type));
  const dot = html(span('pr-dot', [], worker ? { 'data-ico': workerIco(b.state) } : {}), worker ? workerMark(b.state) : stateMark(b.state));
  const status = span('pr-status', [dot, span('', [], { text: word })]);
  // Header row: role icon, name, status. An idle card is this row only.
  const head = span('pr-head', [ico, el('b.ag-name', { text: b.name }), status]);
  if (isSolo(b)) {
    head.classList.add('pr-solo');
    return [head];
  }
  if (isQuiet(b)) return [head];
  return [head, span('pr-body', [proTask(b, time, w), span('ag-note', [], { text: b.note || '' })])];
}

// The task: id, the title's first line and the time, then the title's other lines.
function proTask(b, time, w) {
  const { tid, lines } = proTitle(b, w);
  const [head, ...more] = lines;
  return span('ag-task.pr-task', [
    span('pr-first', [
      tid ? span('pr-tid', [], { text: tid }) : null,
      span('pr-ttl', [span('pr-tx', [], { text: head })]),
      time.textContent ? span('pr-meta', [time]) : null,
    ]),
    ...more.map((text) => span('pr-tx.pr-more', [], { text })),
  ]);
}

// Where a card is and how large.
function placeBox(entry, p) {
  const { style } = entry.el;
  style.left = p.x + 'px';
  style.top = p.y + 'px';
  style.width = p.w + 'px';
  style.height = p.h + 'px';
}

// What a card says of itself to who does not see it.
function labelOf(b, word) {
  if (b.type === 'worker') return 'Worker ' + b.name + ', ' + b.role + ', ' + word + (b.task ? ', on ' + b.task : '');
  return (b.role === b.name ? '' : b.role + ' ') + b.name + ', ' + word;
}

// The fallback card body (under Slimes, .sl-body replaces it in CSS).
const plainParts = (b, word, time) => [
  span('ag-top', [
    glyphEl(b),
    span('ag-ident', [span('ag-l1', [el('b.ag-name', { text: b.name })]), span('ag-l2', [modelChip(b.model), time])]),
    span('ag-state', [], { text: word }),
  ]),
  span('ag-task', [], { text: b.task || (b.type === 'worker' ? '' : openWords(b.openTasks)) }),
  span('ag-note', [], { text: b.note ? b.note : '' }),
];

const countChip = (t, n, icon, title) => html(span('ag-count-chip', [], { 'data-t': t, title }), icon + '<span>' + n + '</span>');
const countsEl = (/** @type {Diagram} */ cv, b) =>
  span(cv.skin === 'professional' ? 'ag-extra.ag-extra-orch' : 'ag-extra ag-extra-orch', [
    countChip('vault', b.vaultOpen || 0, glyphs.key, plural(b.vaultOpen || 0, 'open vault request', 'open vault requests')),
    countChip('order', b.orderCount || 0, glyphs.flag, plural(b.orderCount || 0, 'open order given', 'open orders given')),
    span('ag-spacer'),
    span('ag-count-text', [], { text: openWords(b.openTasks) }),
  ]);
function partsOf(/** @type {Diagram} */ cv, b, word, time, w) {
  const parts = cv.skin === 'professional' ? proParts(b, word, time, w) : plainParts(b, word, time);
  if (b.type === 'coordinator') parts.push(span('ag-extra', [dotsEl(b), stackEl(b), avatarsEl(b)]));
  if (b.type === 'orchestrator') parts.push(countsEl(cv, b));
  const bar = progressEl(b);
  if (bar) parts.push(bar);
  return parts;
}

// The slime of the box (Slimes skin): made once, then only repainted. Under
// Professional no slime node exists at all: it is dropped here and built again
// when the skin goes back to Slimes.
function paintSlime(/** @type {Diagram} */ cv, entry, b) {
  try {
    if (cv.skin !== 'slimes') {
      const was = entry.slime;
      entry.slime = null;
      was?.destroy();
    } else if (window.Mascots) {
      if (!entry.slime) entry.slime = /** @type {NonNullable<typeof slimes.skin>} */ (slimes.skin).createSlime(window.Mascots, b);
      entry.slime.paint(b, clock(cv));
    }
  } catch (err) {
    console.error(err);
  }
}

// The badge: only when the owner must act.
function needEl(/** @type {Diagram} */ cv, needs) {
  const n = needs[0],
    said = plainMarkdown(yesText(n.question, n.reason));
  const need = el('a.ag-need', {
    href: routeOf('task', n.task),
    'aria-label': needs.length + (needs.length === 1 ? ' question needs you: ' : ' questions need you, the first: ') + said,
  });
  need.innerHTML = v3icons.question;
  need.append(el('span', { text: needs.length === 1 ? 'Needs you' : needs.length + ' need you' }));
  const say = () => showTip(cv, need, n.task + ' needs you', said, 'violet');
  const unsay = () => hideTip(cv);
  need.addEventListener('pointerenter', say);
  need.addEventListener('pointerleave', unsay);
  need.addEventListener('focus', say);
  need.addEventListener('blur', unsay);
  return need;
}

function paintBox(/** @type {Diagram} */ cv, entry, b, w) {
  const node = entry.el;
  node.dataset.state = b.state;
  const sig = cv.skin + sigOf(b);
  if (sig === entry.sig) return;
  entry.sig = sig;
  const a = node.querySelector('.ag-open');
  const word = STATE_WORD[b.state] || b.state;
  a.setAttribute('aria-label', labelOf(b, word));
  const time = el('span.ag-time', { text: elapsed(cv, b) });
  if (cv.skin === 'professional' && b.state !== 'running' && b.type === 'worker') time.title = 'Time since it ended';
  entry.time = time;
  entry.box = b;
  a.replaceChildren(...partsOf(cv, b, word, time, w));
  paintSlime(cv, entry, b);
  if (entry.slime) a.append(entry.slime.root);
  setTurn(cv, entry);
  node.querySelector('.ag-need')?.remove();
  if (b.needs && b.needs.length) node.append(needEl(cv, b.needs));
}

/** The cards as the layout has them now; one that is gone takes what is its along. */
export function drawBoxes(/** @type {Diagram} */ cv, boxes) {
  const seen = new Set();
  const { pos } = /** @type {Lay} */ (cv.lay);
  for (const b of boxes) {
    const p = pos.get(b.id);
    if (!p) continue;
    seen.add(b.id);
    let entry = cv.boxEls.get(b.id);
    if (!entry) {
      const node = boxEl(b);
      entry = { el: node, sig: '', time: null, box: b };
      cv.boxEls.set(b.id, entry);
      wireBox(cv, node, b.id);
      cv.boxesLayer.append(node);
    }
    entry.box = b;
    placeBox(entry, p);
    paintBox(cv, entry, b, p.w);
  }
  for (const [id, entry] of cv.boxEls) {
    if (seen.has(id)) continue;
    entry.slime?.destroy();
    dropTurn(cv, entry);
    entry.el.remove();
    cv.boxEls.delete(id);
    if (cv.selected === id) cv.selected = '';
    if (cv.hovered === id) cv.hovered = '';
  }
}

function wireBox(/** @type {Diagram} */ cv, node, id) {
  const unfacts = () => hideTip(cv);
  node.addEventListener('pointerenter', (e) => {
    cv.hovered = id;
    paintHot(cv);
    // brought here by the diagram, the pointer has not come to it
    if (!rests(cv, e)) facts(cv, id);
  });
  node.addEventListener('pointerleave', () => {
    if (cv.hovered === id) {
      cv.hovered = '';
      paintHot(cv);
    }
    unfacts();
  });
  // A tap focuses the card after the finger has gone: no facts are left open
  // by it. The keyboard's focus still says them.
  node.addEventListener('focusin', (e) => {
    cv.hovered = id;
    paintHot(cv);
    if (!cv.hushed && (!cv.finger || e.target.matches(':focus-visible'))) facts(cv, id);
  });
  node.addEventListener('focusout', () => {
    if (cv.hovered === id) {
      cv.hovered = '';
      paintHot(cv);
    }
    unfacts();
  });
  node.addEventListener('click', (e) => {
    if (e.target.closest('.ag-need')) return;
    select(cv, id);
    if (cv.onOpen && cv.skin === 'professional') {
      // Professional only: a plain click opens the details drawer, a modified
      // click keeps the link. Slimes keep the link to the full document.
      if (!(e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) && e.target.closest('.ag-open')) e.preventDefault();
      shutFacts(cv, id, e);
      cv.onOpen(id);
    }
  });
}

/** Readies the spinners: they follow the size of their places, and one out of view stands still. */
export function watchTurns(/** @type {Diagram} */ cv) {
  cv.spins = { spots: new Float32Array(0), node: cv.turns, view: () => cv.view, still: () => !!cv.awayAt };
  cv.slotSize = typeof ResizeObserver === 'function' ? new ResizeObserver(() => placeTurns(cv)) : null;
  cv.turning =
    typeof IntersectionObserver === 'function'
      ? new IntersectionObserver((entries) => {
          for (const e of entries) e.target.classList.toggle('pr-off', !e.isIntersecting);
        })
      : null;
}
