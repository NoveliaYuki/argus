/**
 * Keeps a part of the page that is laid out but out of sight out of reach: no
 * Tab stops on it, no script's focus stays on it and it is not read out, also
 * what is drawn into it meanwhile. Only attributes no style hangs on change:
 * `inert`, `visibility` and `content-visibility` would each have every node in
 * it styled again in the frame that brings it back.
 */
const STOPS =
  'a[href], button, input, select, textarea, summary, iframe, audio[controls], video[controls], [contenteditable], [tabindex]:not([tabindex="-1"])';

/** @type {WeakMap<HTMLElement, () => void>} */
const away = new WeakMap();
// A stop's own tabindex and the parts that hold it: one may lie in the other.
/** @type {WeakMap<Element, { own: string | null, by: Set<HTMLElement> }>} */
const held = new WeakMap();

function hold(/** @type {Element} */ stop, /** @type {HTMLElement} */ node) {
  const had = held.get(stop);
  if (had) had.by.add(node);
  else {
    held.set(stop, { own: stop.getAttribute('tabindex'), by: new Set([node]) });
    stop.setAttribute('tabindex', '-1');
  }
}
function free(/** @type {Element} */ stop, /** @type {HTMLElement} */ node) {
  const had = held.get(stop);
  if (!had || !had.by.delete(node) || had.by.size) return;
  held.delete(stop);
  if (had.own === null) stop.removeAttribute('tabindex');
  else stop.setAttribute('tabindex', had.own);
}

/** Puts `node` out of reach; its data-behind says so. */
export function putAway(/** @type {HTMLElement} */ node) {
  if (away.has(node)) return;
  const stops = /** @type {Set<Element>} */ (new Set());
  const pass = (/** @type {Element} */ stop) => {
    stops.add(stop);
    hold(stop, node);
  };
  const leave = () => {
    const at = document.activeElement;
    // (the lines' labels are links in an SVG)
    if ((at instanceof HTMLElement || at instanceof SVGElement) && node.contains(at)) at.blur();
  };
  leave();
  node.querySelectorAll(STOPS).forEach(pass);
  const drawn = new MutationObserver((records) => {
    for (const { addedNodes } of records) {
      for (const n of addedNodes) {
        if (!(n instanceof Element)) continue;
        if (n.matches(STOPS)) pass(n);
        n.querySelectorAll(STOPS).forEach(pass);
      }
    }
  });
  drawn.observe(node, { childList: true, subtree: true });
  node.addEventListener('focusin', leave);
  node.setAttribute('aria-hidden', 'true');
  node.dataset.behind = '';
  away.set(node, () => {
    drawn.disconnect();
    node.removeEventListener('focusin', leave);
    for (const stop of stops) free(stop, node);
    node.removeAttribute('aria-hidden');
    delete node.dataset.behind;
  });
}

/** Puts it in reach again, as it was. */
export function putBack(/** @type {HTMLElement} */ node) {
  away.get(node)?.();
  away.delete(node);
}
