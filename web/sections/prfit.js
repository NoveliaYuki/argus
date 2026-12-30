// What the head of a file's box leaves out where it has no room for all of it,
// so that nothing in it is cut: first the squares, then the words of the kind
// (an icon stays, its tooltip says them), then the two numbers; where even that
// is too wide, it takes two lines, the path on one of its own. Its folders are
// elided before all of that (prpreviews.css); "Viewed" stays, and so does the
// file's name unless it is wider than the line, or both of a rename together
// are. Measured, as the room hangs on the window, the file tree and the names.

// (A narrower window has two lines from the start, the path in as many as it needs.)
const PHONE = '(max-width: 600px)';
// data-less of a head: how many of the three are left out.
const LESS = 3;

/** @param {HTMLElement} head */
function fits(head) {
  const viewed = /** @type {HTMLElement} */ (head.querySelector('.pr-viewed'));
  const path = /** @type {HTMLElement} */ (head.querySelector('.pr-path'));
  const room = head.getBoundingClientRect().right - parseFloat(getComputedStyle(head).paddingRight);
  if (viewed.getBoundingClientRect().right > room + 0.5) return false;
  if (head.hasAttribute('data-wrap')) {
    // Two lines, not three: what follows the path stands beside "Viewed".
    const beside = head.querySelectorAll(':scope > .pr-file-status, :scope > .pr-file-counts, :scope > .gh-diffstat');
    return /** @type {HTMLElement[]} */ ([...beside]).every((n) => !n.offsetHeight || n.offsetTop + n.offsetHeight > viewed.offsetTop);
  }
  const right = (/** @type {Element | null} */ n) => (n ? n.getBoundingClientRect().right : 0);
  const names = [...path.querySelectorAll('.pr-base')];
  if (right(names[names.length - 1]) > right(path) + 0.5) return false;
  // By fractions of a pixel: the least of them shows an ellipsis.
  return names.every((n) => {
    const text = document.createRange();
    text.selectNodeContents(n);
    return text.getBoundingClientRect().width <= n.getBoundingClientRect().width + 0.05;
  });
}

/**
 * @param {HTMLElement} head
 * @param {number} less
 * @param {boolean} wrap
 */
function set(head, less, wrap) {
  if (less) head.dataset.less = String(less);
  else delete head.dataset.less;
  head.toggleAttribute('data-wrap', wrap);
}

/**
 * Lays out the heads under a list of files. All are read, then all written, step
 * by step, so that many files cost a handful of layouts, not one each.
 * @param {HTMLElement} list
 */
export function fitHeads(list) {
  if (!list.clientWidth) return; // not shown: it is fitted when it is
  let left = /** @type {HTMLElement[]} */ ([...list.querySelectorAll('.pr-file-head')]);
  for (const h of left) set(h, 0, false);
  if (window.matchMedia(PHONE).matches) return;
  for (const wrap of [false, true]) {
    for (let less = 0; less <= LESS && left.length; less++) {
      for (const h of left) set(h, less, wrap);
      left = left.filter((h) => !fits(h));
    }
  }
}

/**
 * Keeps the heads fitted as the list gets wider or narrower. The element it
 * returns goes into the list, first: it is as wide as the list and of no height,
 * so that a head that takes two lines is not told as a change of size.
 * @param {HTMLElement} list
 */
export function watchHeads(list) {
  const rule = document.createElement('div');
  rule.className = 'pr-fit-rule';
  if (typeof ResizeObserver === 'function') new ResizeObserver(() => fitHeads(list)).observe(rule);
  return rule;
}
