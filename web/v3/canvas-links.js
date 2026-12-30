// The connections of the Agents diagram: their lines, ends and chips (canvas.js).

import { el, svgEl } from '../app/util.js';
import { roundedPath } from './layout.js';
import { glyphs, routeOf } from './common.js';
import { slimes } from '../app/slimes.js';
import { hideTip, paintHot, showTip } from './canvas-hover.js';

/** @typedef {import('./canvas.js').Diagram} Diagram */
/** @typedef {import('./canvas.js').Lay} Lay */

// A connection's chip: the key of a vault request, the flag of an order. It
// says what it is on hover (the sentence of the model), and opens the task
// or the Orchestrator's document.
function chipOf(/** @type {Diagram} */ cv, l) {
  const isVault = l.type === 'vault';
  const chip = el('a.ag-llabel', {
    href: isVault ? routeOf('orchestrator') : routeOf('task', (l.missions && l.missions[0]) || ''),
    'data-type': l.type,
    'aria-label': l.title + '.',
  });
  chip.innerHTML = isVault ? glyphs.key : glyphs.flag;
  chip.append(el('span', { text: isVault ? l.short : l.missions.length > 1 ? l.missions[0] + ' +' + (l.missions.length - 1) : l.label }));
  const open = () => {
    cv.linkHot = l.id;
    showTip(cv, chip, l.title, l.lines, isVault ? 'violet' : '');
    paintHot(cv);
  };
  const close = () => {
    if (cv.linkHot === l.id) cv.linkHot = '';
    hideTip(cv);
    paintHot(cv);
  };
  chip.addEventListener('pointerenter', open);
  chip.addEventListener('pointerleave', close);
  chip.addEventListener('focus', open);
  chip.addEventListener('blur', close);
  return { chip, open, close };
}

function newLink(/** @type {Diagram} */ cv, l) {
  const path = svgEl('path', { class: 'ag-link' });
  // An order and a request end in an arrow (who gets it); a worker's line in a dot.
  const dot =
    l.type === 'worker'
      ? svgEl('circle', { class: 'ag-linkdot', r: '3.5' })
      : svgEl('path', { class: 'ag-linkdot ag-arrow', d: 'M-4 -7H4L0 0Z' });
  // The stroke that answers is a link, so that a click with command,
  // control or shift does there what it does on the chip.
  const hit = svgEl('path', { class: 'ag-hit' });
  const link = svgEl('a', { tabindex: '-1' });
  link.append(hit);
  cv.svg.append(path, dot);
  return { path, dot, hit, link, label: null, from: l.from, to: l.to, sig: '' };
}

function drawEnd(/** @type {Diagram} */ cv, e, l, end) {
  if (l.type === 'worker') {
    // a slime's card is opaque up to its edge: the dot ends beside it
    e.dot.setAttribute('cx', end[0] - (cv.skin === 'slimes' ? 4 : 0));
    e.dot.setAttribute('cy', end[1]);
  } else {
    // down to the coordinator an order, up to the Orchestrator a request
    e.dot.setAttribute('transform', 'translate(' + end[0] + ' ' + end[1] + ')' + (l.type === 'vault' ? ' rotate(180)' : ''));
  }
  e.dot.setAttribute('data-type', l.type);
  e.dot.classList.toggle('faded', !!l.faded);
}

// The chip of a line that says something, and the stretch of it that answers.
function drawChip(/** @type {Diagram} */ cv, e, l) {
  e.label?.remove();
  e.label = e.chip = null;
  const { labels: places, runs } = /** @type {Lay} */ (cv.lay);
  const lb = places.get(l.id);
  if (!l.title || !lb) {
    e.link.remove();
    return;
  }
  // a wide invisible stroke, so the line itself can be pointed at
  const [x, from, to] = runs.get(l.id);
  e.hit.setAttribute('d', 'M' + x + ' ' + from + 'V' + to);
  if (!e.link.parentNode) cv.svg.append(e.link);
  e.hit.onpointerenter = () => e.chip && e.chip.open();
  e.hit.onpointerleave = () => e.chip && e.chip.close();
  e.chip = chipOf(cv, l);
  e.label = e.chip.chip;
  e.link.setAttribute('href', e.label.getAttribute('href'));
  cv.labels.append(e.label);
  e.label.style.left = lb.x + 'px';
  e.label.style.top = lb.y + 'px';
}

function drawLink(/** @type {Diagram} */ cv, l, pts) {
  let e = cv.linkEls.get(l.id);
  if (!e) cv.linkEls.set(l.id, (e = newLink(cv, l)));
  e.from = l.from;
  e.to = l.to;
  const sig = JSON.stringify([pts, l.type, l.faded, l.label, l.title, l.lines, cv.skin]);
  if (sig === e.sig) return;
  e.sig = sig;
  // A request is drawn from the Orchestrator's end, so that the dashes of
  // the ones that share a run fall together and do not fill its gaps.
  const drawn = l.type === 'vault' ? pts.slice().reverse() : pts;
  e.path.setAttribute(
    'd',
    cv.skin === 'slimes' ? /** @type {NonNullable<typeof slimes.skin>} */ (slimes.skin).softPath(drawn, l.type) : roundedPath(drawn),
  );
  e.path.setAttribute('data-type', l.type);
  e.path.classList.toggle('faded', !!l.faded);
  e.quiet = !!l.faded;
  if (e.quiet) cv.svg.prepend(e.path);
  drawEnd(cv, e, l, pts[pts.length - 1]);
  drawChip(cv, e, l);
}

/** The connections as the layout has them now. */
export function drawLinks(/** @type {Diagram} */ cv, links) {
  const seen = new Set();
  for (const l of links) {
    const pts = cv.lay?.paths.get(l.id);
    if (!pts) continue;
    seen.add(l.id);
    drawLink(cv, l, pts);
  }
  for (const [id, e] of cv.linkEls) {
    if (seen.has(id)) continue;
    for (const node of [e.path, e.dot, e.link, e.label]) node?.remove();
    cv.linkEls.delete(id);
  }
  noteLinks(cv);
}

// Which lines each card has.
function noteLinks(/** @type {Diagram} */ cv) {
  cv.linksOf = new Map();
  for (const e of cv.linkEls.values()) {
    for (const id of [e.from, e.to]) {
      const list = cv.linksOf.get(id);
      if (list) list.push(e);
      else cv.linksOf.set(id, [e]);
    }
  }
}
