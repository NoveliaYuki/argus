// The system's "back" on a touch screen closes what lies over the page before
// the page changes: the rail, a sheet, a panel, a menu or a dialog. While one
// is open the history holds one entry more than the pages; back takes that
// entry, and here the topmost of them is closed. Closed any other way, the
// entry is taken back out. A mouse and keyboard desktop is left as it is.
//
// The open ones are read off the page itself (the list below), so nothing has
// to tell this module that it opened.

const touch = window.matchMedia('(pointer: coarse)');
const phone = window.matchMedia('(max-width: 600px)');

const click = (/** @type {HTMLElement | null} */ n) => n && n.click();
const escape = (/** @type {Element | null} */ n) =>
  n && n.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));

// [selector of an open one, how to close it, whether it lies over the page now]
/** @typedef {[string, (node: HTMLElement) => unknown, (() => boolean)?]} Overlay */
/** @type {Overlay[]} */
const OVERLAYS = [
  ['body.rail-open > .rail', () => click(document.getElementById('rail-backdrop')), () => phone.matches],
  ['#tb-controls.open', () => click(document.getElementById('tb-more'))],
  ['.live-box.pinned .fresh-pop', (n) => /** @type {HTMLElement} */ (n.parentElement).classList.remove('pinned')],
  ['.mem-main[data-sheet]', (n) => n.dispatchEvent(new Event('mem:close-sheet'))],
  ['.mem-main.is-peek:not([data-sheet]) .mem-sidepanel', (n) => click(n.querySelector('.mem-sidebar-btn[title="Close the reader"]'))],
  ['.ag-drawer:not([hidden])', (n) => click(n.querySelector('.ag-dr-close'))],
  ['.is-drawer-open .pr-tree', escape],
  ['.stk-panel:not([hidden])', escape],
  ['.v3-fs-fallback', escape],
  [
    '.mem-pile:not([hidden])',
    (n) => {
      n.hidden = true;
    },
  ],
  ['.gh-menu-pop:not([hidden])', escape],
  ['.lb-pop', escape],
  [
    'dialog[open]',
    (n) => {
      if (n.dispatchEvent(new Event('cancel', { cancelable: true }))) /** @type {HTMLDialogElement} */ (n).close();
    },
  ],
];

/** @typedef {{ node: HTMLElement, close: (node: HTMLElement) => unknown }} Open */
/** @type {Open[]} */
let stack = []; // the open ones, in the order they opened
let traveling = false; // a step back of our own is on its way
/** @type {(() => unknown)[]} */
let after = []; // what waits for it

const held = () => !!(history.state && history.state.layer);

function openNow() {
  /** @type {Open[]} */
  const out = [];
  for (const [selector, close, only] of OVERLAYS) {
    if (only && !only()) continue;
    // What is in a hidden page is not open, even where that page is only moved
    // off the screen and its parts still have a size (agents.css).
    for (const node of document.querySelectorAll(selector))
      if (node.getClientRects().length && !node.closest('[hidden]')) out.push({ node, close });
  }
  return out;
}

// "from" is the shell's note of the address behind an entry; an entry that has
// it is one the shell leaves as it is.
const stateWith = (/** @type {Record<string, unknown>} */ extra) => Object.assign({ from: '' }, history.state, extra);

function sync() {
  if (traveling) return;
  if (!touch.matches) {
    stack = [];
    return;
  }
  const now = openNow();
  stack = stack.filter((s) => now.some((o) => o.node === s.node));
  for (const o of now) if (!stack.some((s) => s.node === o.node)) stack.push(o);
  if (stack.length && !held()) {
    history.replaceState(stateWith({ under: true }), '');
    const state = stateWith({ layer: true });
    delete state.under;
    history.pushState(state, '');
  } else if (!stack.length && held()) travel();
}

function travel(to = -1) {
  traveling = true;
  history.go(to);
}

/**
 * Runs fn once the extra entry is out of the way, so that a move to another
 * page never leaves it behind. False: there was none, fn has not been run.
 *
 * @param {() => unknown} fn
 */
export function whenClear(fn) {
  if (!traveling && !held()) return false;
  after.push(fn);
  if (!traveling) travel();
  return true;
}

window.addEventListener('popstate', (e) => {
  if (traveling) {
    traveling = false;
    // What waits was asked during a step forward: the extra entry is there
    // again, so it goes first.
    if (after.length && held()) return travel();
    const run = after;
    after = [];
    for (const fn of run) fn();
    // After the shell has drawn what the step led to.
    setTimeout(sync, 0);
    return;
  }
  // The person's own back, from the extra entry to the page under it.
  if (e.state && e.state.under && stack.length) {
    const top = /** @type {Open} */ (stack.pop());
    top.close(top.node);
    // More is open: step forward to the extra entry again. A new one, added
    // with no touch behind it, a phone's browser may skip at the next back.
    if (openNow().length) return travel(1);
  }
  setTimeout(sync, 0);
});

new MutationObserver(() => {
  if (touch.matches) sync();
}).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'hidden', 'open', 'data-sheet'] });
