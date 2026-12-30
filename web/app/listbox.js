// The app's own choice control (no native select): a button that shows the
// chosen text and opens a styled listbox (role listbox, options with the
// current one checked), by mouse or keyboard: ArrowDown or ArrowUp opens it
// on the current choice, the arrows, Home and End move, Enter or Space picks,
// Escape closes it and gives the focus back to the button, Tab and a click
// outside close it.
//
// listbox({ id, label, className }) returns the button. It keeps the
// parts of a select that its users read: `value` (get and set), `options` (a
// list of {value, text}), `selectedIndex`, `setOptions(list)` and a bubbling
// `change` event when the choice is changed by the user.

import { el } from './util.js';
import { icons } from './icons.js';

/** @typedef {{ value: string, text: string }} Option */
/** @typedef {HTMLElement & { value: string, readonly options: Option[], readonly selectedIndex: number, setOptions(list: Option[]): void, closeList(): void }} Listbox */
/** @typedef {{ btn: Listbox, label: string | undefined, options: Option[], value: string, pop: HTMLElement | null, outside: (e: Event) => void }} Choosing one control and what it holds now */

function textOf(/** @type {Choosing} */ { options, value }) {
  const o = options.find((x) => x.value === value);
  return o ? o.text : options.length ? options[0].text : '';
}

function paint(/** @type {Choosing} */ box) {
  const chev = el('span.lb-chev', { 'aria-hidden': 'true' });
  chev.innerHTML = icons.chevronDown;
  box.btn.replaceChildren(el('span.lb-text', { text: textOf(box) }), chev);
  box.btn.title = '';
}

/**
 * @param {Choosing} box
 * @param {boolean} focus whether the button takes the focus back
 */
function close(box, focus) {
  if (!box.pop) return;
  box.pop.remove();
  box.pop = null;
  box.btn.setAttribute('aria-expanded', 'false');
  document.removeEventListener('pointerdown', box.outside, true);
  if (focus) box.btn.focus({ preventScroll: true });
}

// The choice the reader made: told by a change event where it is another.
function pick(/** @type {Choosing} */ box, /** @type {string} */ value) {
  close(box, true);
  if (value === box.value) return;
  box.value = value;
  paint(box);
  box.btn.dispatchEvent(new Event('change', { bubbles: true }));
}

function optionRow(/** @type {Choosing} */ box, /** @type {Option} */ o) {
  const on = o.value === box.value;
  const row = el(
    'div.lb-opt',
    { role: 'option', 'aria-selected': String(on), 'data-value': o.value, tabindex: '-1' },
    el('span.lb-check', { 'aria-hidden': 'true' }),
    el('span.lb-opt-text', { text: o.text }),
  );
  row.addEventListener('click', () => pick(box, o.value));
  return row;
}

/**
 * Where an arrow, Home or End takes the focus among `count` options from the one at `at`, else null.
 *
 * @param {string} key
 * @param {number} at
 * @param {number} count
 */
function optionAfter(key, at, count) {
  if (key === 'ArrowDown') return Math.max(0, Math.min(count - 1, at + 1));
  if (key === 'ArrowUp') return Math.max(0, Math.min(count - 1, at - 1));
  if (key === 'Home') return 0;
  return key === 'End' ? count - 1 : null;
}

/**
 * @param {Choosing} box
 * @param {HTMLElement} list
 * @param {KeyboardEvent} k
 */
function onListKey(box, list, k) {
  const all = /** @type {HTMLElement[]} */ ([...list.children]);
  const to = optionAfter(k.key, all.indexOf(/** @type {HTMLElement} */ (document.activeElement)), all.length);
  if (to !== null) {
    k.preventDefault();
    all[to].focus();
  } else if (k.key === 'Enter' || k.key === ' ') {
    k.preventDefault();
    /** @type {HTMLElement} */ (document.activeElement).click();
  } else if (k.key === 'Escape') {
    k.preventDefault();
    k.stopPropagation();
    close(box, true);
  } else if (k.key === 'Tab') close(box, false);
}

// Below the button where it fits there, else above; never past the window's edges.
function placeList(/** @type {HTMLElement} */ btn, /** @type {HTMLElement} */ pop) {
  const r = btn.getBoundingClientRect();
  pop.style.minWidth = Math.round(r.width) + 'px';
  const w = pop.offsetWidth,
    h = pop.offsetHeight;
  const below = r.bottom + 4 + h <= window.innerHeight - 8;
  pop.style.top = Math.round(below ? r.bottom + 4 : Math.max(8, r.top - 4 - h)) + 'px';
  pop.style.left = Math.max(8, Math.min(Math.round(r.left), window.innerWidth - w - 8)) + 'px';
}

function open(/** @type {Choosing} */ box) {
  if (box.pop || !box.options.length) return;
  const pop = (box.pop = el('div.lb-pop', { role: 'listbox', 'aria-label': box.label }));
  for (const o of box.options) pop.append(optionRow(box, o));
  pop.addEventListener('keydown', (k) => onListKey(box, pop, k));
  document.body.append(pop);
  box.btn.setAttribute('aria-expanded', 'true');
  document.addEventListener('pointerdown', box.outside, true);
  placeList(box.btn, pop);
  /** @type {HTMLElement} */ (pop.querySelector('[aria-selected="true"]') || pop.firstChild).focus();
}

// A press that is neither on the open list nor on its own button closes it.
function onOutside(/** @type {Choosing} */ box, /** @type {Event} */ e) {
  const target = /** @type {Element} */ (e.target);
  if (box.pop && !(target.closest && (target.closest('.lb-pop') || target.closest('.lb-btn') === box.btn))) close(box, false);
}

// What a select's users read, on the button.
function likeSelect(/** @type {Choosing} */ box) {
  const { btn } = box;
  Object.defineProperty(btn, 'value', {
    get: () => box.value,
    set: (/** @type {unknown} */ v) => {
      box.value = String(v);
      paint(box);
    },
  });
  Object.defineProperty(btn, 'options', { get: () => box.options });
  Object.defineProperty(btn, 'selectedIndex', {
    get: () =>
      Math.max(
        0,
        box.options.findIndex((o) => o.value === box.value),
      ),
  });
  btn.setOptions = (/** @type {Option[]} */ list) => {
    box.options = list.map((o) => ({ value: String(o.value), text: String(o.text) }));
    if (!box.options.some((o) => o.value === box.value)) box.value = box.options.length ? box.options[0].value : '';
    close(box, false);
    paint(box);
  };
  btn.closeList = () => close(box, false);
}

/**
 * The button of a choice, empty until it is given its options.
 * @param {{ id?: string, label?: string, className?: string, width?: string }} [parts]
 * @returns {Listbox}
 */
export function listbox({ id, label, className, width } = {}) {
  const btn = /** @type {Listbox} */ (
    el('button' + (className ? '.' + className.split(/\s+/).join('.') : '') + '.lb-btn', {
      type: 'button',
      id,
      'aria-haspopup': 'listbox',
      'aria-expanded': 'false',
      'aria-label': label,
    })
  );
  if (width) btn.style.width = width;
  /** @type {Choosing} */
  const box = { btn, label, options: [], value: '', pop: null, outside: (e) => onOutside(box, e) };
  btn.addEventListener('click', () => (box.pop ? close(box, true) : open(box)));
  btn.addEventListener('keydown', (k) => {
    if ((k.key === 'ArrowDown' || k.key === 'ArrowUp') && !box.pop) {
      k.preventDefault();
      open(box);
    }
  });
  likeSelect(box);
  paint(box);
  return btn;
}
