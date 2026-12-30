// The details column of an opened document folds to a strip at the page's right
// edge, as Memory's panels do (app/fold.js). A worker's column, which holds its
// job, is folded on its own, as it has a width of its own; both are kept. In one
// column there is nothing beside the text, so nothing folds.

import { prefs } from '../app/util.js';
import { foldButton, foldStrip } from '../app/fold.js';

const KEYS = { job: 'v3.docs.jobRail', other: 'v3.docs.rail' };

/**
 * The folding of the details column.
 * @param {HTMLElement} root of the documents; the strip is put beside it
 * @param {MediaQueryList} oneColumn whether the column stands under the text
 */
export function createFold(root, oneColumn) {
  const strip = foldStrip({ side: 'right', word: 'Details', cls: 'dc-strip', open: () => set(true, true) });
  strip.id = 'dc-strip';
  root.after(strip);
  const which = () => (root.dataset.kind === 'job' ? 'job' : 'other');
  const open = { job: prefs.get(KEYS.job, true) !== false, other: prefs.get(KEYS.other, true) !== false };
  const column = () => /** @type {HTMLElement | null} */ (root.querySelector('.dc-cols > .dc-rail'));
  let left = /** @type {Map<Element, number>} */ (new Map()); // how far down each log not at its end was

  // Out of the page a box forgets how far it was scrolled.
  function keepLogs() {
    left = new Map();
    for (const log of root.querySelectorAll('.dc-rail .dc-log'))
      if (log.scrollTop + log.clientHeight < log.scrollHeight - 4) left.set(log, log.scrollTop);
  }
  function placeLogs() {
    for (const log of root.querySelectorAll('.dc-rail .dc-log')) log.scrollTop = left.get(log) ?? log.scrollHeight;
  }

  // While a document opens the strip stands already: only a report has no column.
  function paint(opening = false) {
    const beside = opening ? root.dataset.kind !== 'report' : !!column();
    const folded = beside && !open[which()];
    root.classList.toggle('is-folded', folded);
    strip.hidden = !folded;
  }

  function set(/** @type {boolean} */ on, /** @type {boolean} */ focus) {
    if (!column() || oneColumn.matches) return;
    const at = which();
    if (!on) keepLogs();
    open[at] = on;
    prefs.set(KEYS[at], on);
    paint();
    if (on) placeLogs();
    const to = on ? /** @type {HTMLElement | null} */ (root.querySelector('.dc-fold')) : strip;
    if (focus && to) to.focus({ preventScroll: true });
  }

  return {
    paint,
    /** Folds the column, or opens it: the key's. */
    toggle: () => set(!open[which()], false),
    /** The button of a newly drawn column. */
    button: () => foldButton({ side: 'right', name: 'details', cls: '.dc-fold', fold: () => set(false, true) }),
  };
}
