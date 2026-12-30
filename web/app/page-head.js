// The head a section has in the one bar: what the section says there (title,
// kind, count, Back, its controls) and what gives way where there is no room.

import { el } from './util.js';
import { refresh as refreshTip, drop as dropTip } from './tooltip.js';

/** @typedef {{ root: HTMLElement, title: HTMLElement, quiet: HTMLElement[], controls: HTMLElement, live: HTMLElement, words: Range, gone: Element[], named: HTMLElement[], short: HTMLElement | null }} Head what fitting one head keeps from one fit to the next */

// A text over its box by less than a pixel is drawn with an ellipsis while
// scrollWidth and clientWidth round alike, so the words are measured too.
function isCut(/** @type {Range} */ words, /** @type {Element} */ n) {
  if (!n.getClientRects().length) return false;
  if (n.scrollWidth > n.clientWidth) return true;
  words.selectNodeContents(n);
  return words.getBoundingClientRect().width > n.getBoundingClientRect().width + 0.05;
}

const runsOver = (/** @type {Element} */ n) => n.scrollWidth > n.clientWidth;

// A page may put its own row in the head: that must not run over either.
const overflows = (/** @type {HTMLElement} */ root) => runsOver(root) || [...root.children].some(runsOver);

// The title and the buttons stay whole; the sub-line takes what is left,
// unless that is under 12 characters' width or so.
function shorten(/** @type {Head} */ head, /** @type {HTMLElement} */ n) {
  const { root, title } = head;
  title.style.flexShrink = '0';
  const past = root.scrollWidth - root.clientWidth;
  title.style.flexShrink = '';
  const room = n.getBoundingClientRect().width - past - 1;
  if (past <= 0 || room < 12 * parseFloat(getComputedStyle(n).fontSize)) return false;
  n.style.maxWidth = room + 'px';
  n.title = /** @type {string} */ (n.textContent);
  head.short = n;
  return true;
}

// Back to the head as it is drawn with room for everything.
function undoFit(/** @type {Head} */ head) {
  for (const n of head.gone) n.classList.remove('tb-gone');
  head.gone = [];
  head.root.classList.remove('is-tight', 'is-tighter');
  for (const n of head.named) n.removeAttribute('title');
  head.named = [];
  if (head.short) {
    head.short.style.maxWidth = '';
    head.short.removeAttribute('title');
    head.short = null;
  }
}

function dropQuiet(/** @type {Head} */ head) {
  const { root, title, words } = head;
  // An id is not a quiet text: it stays. The word before it is one, where it
  // shares the title's line.
  const list = [...head.quiet.filter((n) => !n.classList.contains('is-id')), ...head.controls.querySelectorAll('.gh-pagehead-sub')];
  const word = root.querySelector('.kind-word');
  if (word && word.getBoundingClientRect().top < title.getBoundingClientRect().bottom) list.push(word);
  const cut = (/** @type {Element} */ n) => isCut(words, n);
  for (const n of /** @type {HTMLElement[]} */ (list)) {
    if (!cut(title) && !list.some(cut) && !overflows(root)) break;
    if (!n.getClientRects().length) continue;
    if (n.classList.contains('gh-pagehead-sub') && shorten(head, n)) continue;
    n.classList.add('tb-gone');
    head.gone.push(n);
  }
}

function floorTitle(/** @type {Head} */ { title, words }) {
  words.selectNodeContents(title);
  // Rounded up: a floor a fraction short of the words would cut them.
  title.style.minWidth = 'min(4em, ' + Math.max(title.scrollWidth, Math.ceil(words.getBoundingClientRect().width)) + 'px)';
}

// A title short of a little room is made whole by the night's word and the freshness's, where
// those are enough and the status has no warning to say; a longer one leaves them be.
function spareTitle(/** @type {Head} */ { title, words }, /** @type {HTMLElement} */ bar) {
  const had = bar.dataset.tight;
  for (const n of ['1', '2']) {
    const given = (bar.dataset.tight || '').split(' ').filter(Boolean);
    if (isCut(words, title) && !given.includes(n)) bar.dataset.tight = [...given, n].join(' ');
  }
  if (!isCut(words, title)) return;
  if (had) bar.dataset.tight = had;
  else delete bar.dataset.tight;
}

// The bar's own states give up their words, one after another (app.css, data-tight).
function tightenBar(/** @type {Head} */ head, /** @type {HTMLElement} */ bar) {
  const { root, title, words, live } = head;
  // (Not for a long title: its own ellipsis is no lack of room for the rest.)
  const spills = () => [root, ...root.children].some((n) => n !== title && runsOver(n));
  for (let n = 1; n <= 3 && spills(); n++) bar.dataset.tight = n === 1 ? '1' : bar.dataset.tight + ' ' + n;
  if (isCut(words, title) && live.dataset.mode === 'live') spareTitle(head, bar);
}

function fit(/** @type {Head} */ head) {
  const { root, title, controls } = head;
  undoFit(head);
  // The floor under a shortened title must not widen a short one.
  title.style.minWidth = '0';
  if (!root.clientWidth) return;
  // (After that: the bar is the shown page's, not a hidden one's.)
  const bar = /** @type {HTMLElement} */ (document.getElementById('topbar'));
  delete bar.dataset.tight;
  dropQuiet(head);
  floorTitle(head);
  tightenBar(head, bar);
  if (!overflows(root)) return;
  root.classList.add('is-tight');
  // A button that may lose its word says it on hover.
  head.named = /** @type {HTMLElement[]} */ ([...controls.querySelectorAll('.gh-pagehead-actions > .gh-btn:not([title]):not([data-tip])')]);
  for (const n of head.named) n.title = /** @type {string} */ (n.textContent);
  if (overflows(root)) root.classList.add('is-tighter');
}

/**
 * Where the head lacks room, the kind and then the quiet texts go away whole,
 * one at a time, before anything is cut; only then does the title shorten. A
 * sub-line is shortened instead while a useful part of it fits. A head that
 * still runs over takes words that have a mark beside them, those of the bar's
 * own states first, one after another (app.css, data-tight); then it is marked
 * "is-tight" (buttons keep their icons), and then "is-tighter".
 *
 * @param {HTMLElement} root
 * @param {HTMLElement} title
 * @param {HTMLElement[]} quiet
 * @param {HTMLElement} controls
 */
function fitHead(root, title, quiet, controls) {
  const live = /** @type {HTMLElement} */ (document.querySelector('#topbar .live'));
  /** @type {Head} */
  const head = { root, title, quiet, controls, live, words: document.createRange(), gone: [], named: [], short: null };
  const refit = () => fit(head);
  new ResizeObserver(refit).observe(root);
  // A warning that comes takes its words back.
  new MutationObserver(refit).observe(live, { attributes: true, attributeFilter: ['data-mode'] });
  // Not the class attribute: fit writes it.
  new MutationObserver(refit).observe(root, {
    childList: true,
    characterData: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['hidden'],
  });
}

/** @typedef {{ def: SectionDef, title: HTMLElement, kind: HTMLElement, extra: HTMLElement, back: HTMLButtonElement, backWord: HTMLElement, controls: HTMLElement, go: (() => void) | null }} BarPart */

function write(/** @type {Node} */ node, /** @type {string} */ text) {
  if (node.textContent !== text) node.textContent = text;
}

function setTitle(/** @type {BarPart} */ { def, title }, /** @type {string | undefined} */ text) {
  write(title, text || def.title || def.id);
  title.title = /** @type {string} */ (title.textContent);
}

function setKind(/** @type {HTMLElement} */ kind, /** @type {HeaderState} */ o) {
  // "Task T-41": the word stands apart, so that the id can stay without it.
  const named = o.keepKind && /^(\D+ )(\S*\d\S*)$/.exec(o.kind || '');
  if (!named) write(kind, o.kind || '');
  else if (kind.textContent !== o.kind || !kind.firstElementChild) kind.replaceChildren(el('span.kind-word', { text: named[1] }), named[2]);
  kind.hidden = !o.kind;
  kind.classList.toggle('is-id', !!o.keepKind);
}

function setBack(/** @type {BarPart} */ part, /** @type {HeaderState['back']} */ to) {
  const { back, backWord } = part;
  part.go = to ? to.go : null;
  back.hidden = !to;
  write(backWord, to ? to.label : '');
  back.className = 'page-back' + (to && to.className ? ' ' + to.className : '');
  if (!to) dropTip(back);
  else if (back.getAttribute('data-tip') !== 'Back to ' + to.label) {
    back.setAttribute('aria-label', 'Back to ' + to.label);
    back.setAttribute('data-tip', 'Back to ' + to.label);
    refreshTip(back);
  }
}

function setControls(/** @type {HTMLElement} */ controls, /** @type {HeaderState['controls']} */ nodes) {
  const list = /** @type {Node[]} */ ([nodes].flat().filter(Boolean));
  if (list.length !== controls.childNodes.length || list.some((n, i) => controls.childNodes[i] !== n)) controls.replaceChildren(...list);
}

// Changes what `o` names, and nothing else.
function setHead(/** @type {BarPart} */ part, /** @type {HeaderState} */ o) {
  if ('title' in o) setTitle(part, o.title);
  if ('kind' in o) setKind(part.kind, o);
  if ('count' in o) write(part.extra, /** @type {string} */ (o.count || ''));
  if ('back' in o) setBack(part, o.back);
  if ('controls' in o) setControls(part.controls, o.controls);
}

/**
 * One section's part of the bar: title, kind, one quiet count and, on the
 * right, the page's own controls. The back button belongs here too, but on a
 * window wider than a phone it stands on the page, left of the content
 * (app.css): a chevron and the word on a phone, a round arrow elsewhere.
 * @param {SectionDef} def
 * @returns {SectionHeader}
 */
export function barPart(def) {
  const back = /** @type {HTMLButtonElement} */ (el('button.page-back', { type: 'button', hidden: true }));
  back.innerHTML =
    '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path class="pb-chevron" d="M10 3 5 8l5 5"/><path class="pb-arrow" d="M13.5 8H3M7.5 3.5 3 8l4.5 4.5"/></svg>';
  const backWord = el('span');
  back.append(backWord);
  const title = el('h1.section-title', { text: def.title || def.id });
  const kind = el('span.page-kind', { hidden: true });
  const extra = el('span.section-extra');
  const controls = el('div.page-controls');
  const actions = el('div.section-actions', null, controls);
  const root = el('header.section-head', { 'data-page': def.id, hidden: true }, back, title, kind, extra, actions);
  /** @type {BarPart} */
  const part = { def, title, kind, extra, back, backWord, controls, go: null };
  fitHead(root, title, [kind, extra], controls);
  back.addEventListener('click', () => {
    dropTip(back);
    if (part.go) part.go();
  });
  return { root, title, extra, actions, set: (o) => setHead(part, o), back: () => part.go };
}
