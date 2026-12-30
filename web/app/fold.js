// A side panel that folds: the small arrow button in the panel that folds it,
// the slim strip that stands in its place and opens it again, and the key that
// does either ("[" the left panel, "]" the right one). The panel's page keeps
// whether it is folded and moves the focus: to the strip when the button folded
// it, to the button when the strip opened it, nowhere for the key. The look is
// in app.css (.side-fold, .side-strip).

import { el } from './util.js';

const SVG = 'http://www.w3.org/2000/svg';
const PATHS = { left: 'M15 5l-7 7 7 7', right: 'M9 5l7 7-7 7', back: 'M20 12H4.5M11 5.5 4.5 12l6.5 6.5' };

/**
 * The arrow of the button and the strip, and of a way back.
 * @param {string} dir where it points: left or right; "back" is the arrow of a
 *   way back, not the chevron that folds a panel
 */
export function chevron(dir) {
  const s = document.createElementNS(SVG, 'svg');
  for (const [k, v] of Object.entries({
    viewBox: '0 0 24 24',
    width: 14,
    height: 14,
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': 2.2,
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
    'aria-hidden': 'true',
    focusable: 'false',
  }))
    s.setAttribute(k, String(v));
  const p = document.createElementNS(SVG, 'path');
  p.setAttribute('d', PATHS[dir]);
  s.append(p);
  return s;
}

/**
 * The button that folds a panel away.
 * @param {{ side: string, name: string, cls: string, fold: () => void }} of the
 *   side the panel is on, its name in "Hide the ...", more classes (".a.b")
 */
export function foldButton({ side, name, cls, fold }) {
  const words = 'Hide the ' + name;
  const b = el('button.side-fold' + cls, { type: 'button', title: words, 'aria-label': words }, chevron(side));
  b.addEventListener('click', fold);
  return b;
}

/**
 * The strip that stands for a folded panel and opens it.
 * @param {{ side: string, word: string, cls: string, open: () => void }} of the
 *   side the panel is on, the word on the strip, a class for it and, with an
 *   ending, for its word
 */
export function foldStrip({ side, word, cls, open }) {
  const words = 'Show ' + word.toLowerCase();
  const b = el(
    'button.side-strip.' + cls,
    { type: 'button', 'data-side': side, 'aria-expanded': 'false', title: words, 'aria-label': words },
    chevron(side === 'left' ? 'right' : 'left'),
    el('span.side-strip-word.' + cls + '-word', { text: word }),
  );
  b.addEventListener('click', open);
  return b;
}

/**
 * The side whose panel a key folds or opens, "" when it is no such key or is
 * typed into a field.
 * @param {KeyboardEvent} e
 */
export function foldKey(e) {
  if ((e.key !== '[' && e.key !== ']') || e.metaKey || e.ctrlKey || e.altKey) return '';
  const a = /** @type {HTMLElement | null} */ (document.activeElement);
  if (a && (/^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) || a.isContentEditable)) return '';
  return e.key === '[' ? 'left' : 'right';
}
