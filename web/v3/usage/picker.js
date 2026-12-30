// Picking a week on Usage and on System: the control (a step back, the dates,
// which open the list of all weeks, a step forward), the week in the address,
// and the reading of its reports.

import { el, svg, stateNote } from './ui.js';

/**
 * The chosen week takes the page's own place in the history. Where something
 * open holds an extra entry over the page (history.state.layer), the address is
 * written once that entry is gone, or the step off it would undo the choice.
 * @param {string} hash
 */
function writeAddress(hash) {
  const write = () => history.replaceState(history.state, '', hash);
  if (history.state && history.state.layer) window.addEventListener('popstate', write, { once: true });
  else write();
}

// The week a step back leads to, or null. items are newest first, the first the
// present view (key '').
function olderKey(items, key) {
  const list = items.slice(1);
  const next = key ? list.find((x) => x.key < key) : list[0];
  return next ? next.key : null;
}

// The week a step forward leads to, '' for the present view, or null.
function newerKey(items, key) {
  if (!key) return null;
  const after = items.slice(1).filter((x) => x.key > key);
  return after.length ? after[after.length - 1].key : '';
}

function stepButton(act, key, name, path) {
  const b = el('button.v3w-step', { type: 'button', 'data-week-act': act, 'aria-label': name, disabled: key === null });
  b.append(
    svg(
      'svg',
      {
        viewBox: '0 0 16 16',
        width: 14,
        height: 14,
        fill: 'none',
        stroke: 'currentColor',
        'stroke-width': 1.8,
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round',
        'aria-hidden': 'true',
      },
      svg('path', { d: path }),
    ),
  );
  return b;
}

// The dates, which open the list of all weeks. title: what the chosen week
// spans in local time.
function datesButton(text, expanded, title) {
  return el(
    'button.v3w-dates',
    {
      type: 'button',
      'data-week-act': 'list',
      'aria-haspopup': 'listbox',
      'aria-expanded': String(expanded),
      title: title || null,
    },
    el('span.v3w-label', { text }),
    el('span.v3w-chev', { 'aria-hidden': 'true' }),
  );
}

function weekRow(it, key) {
  return el(
    'div.lb-opt.v3w-opt',
    { role: 'option', 'aria-selected': String(it.key === key), 'data-week': it.key, tabindex: '-1', title: it.title || null },
    el('span.lb-check', { 'aria-hidden': 'true' }),
    el('span.lb-opt-text', { text: it.label }),
    ...it.cells.map((c) => el('span.v3w-cell', { text: c })),
  );
}

// The keys that move through the rows or choose one; false for any other.
function moveInList(rows, key) {
  const at = rows.indexOf(/** @type {HTMLElement} */ (document.activeElement));
  if (key === 'ArrowDown' || key === 'ArrowUp') rows[Math.max(0, Math.min(rows.length - 1, at + (key === 'ArrowDown' ? 1 : -1)))].focus();
  else if (key === 'Home' || key === 'End') rows[key === 'Home' ? 0 : rows.length - 1].focus();
  else if (key === 'Enter' || key === ' ') /** @type {HTMLElement} */ (document.activeElement).click();
  else return false;
  return true;
}

function listKey(k, pop, close) {
  if (k.key === 'Tab') return close(false);
  if (k.key === 'Escape') {
    k.stopPropagation();
    close(true);
  } else if (!moveInList(/** @type {HTMLElement[]} */ ([...pop.children]), k.key)) return;
  k.preventDefault();
}

// Below the control; above where only that has the room; else below and scrolling.
function placeList(pop, button) {
  const r = button.getBoundingClientRect();
  const h = pop.offsetHeight;
  const room = window.innerHeight - 8 - (r.bottom + 4);
  const above = h > room && r.top - 4 - h >= 8;
  if (!above && h > room) pop.style.maxHeight = Math.max(140, Math.floor(room)) + 'px';
  pop.style.top = Math.round(above ? r.top - 4 - h : r.bottom + 4) + 'px';
  pop.style.left = Math.max(8, Math.min(Math.round(r.left), window.innerWidth - pop.offsetWidth - 8)) + 'px';
}

// The list of all weeks that opens under the dates.
function weekList(root, { items, chosen, onPick, label }) {
  let pop = /** @type {HTMLElement | null} */ (null);
  let opener = /** @type {HTMLElement | null} */ (null);

  function close(focus) {
    if (!pop) return;
    pop.remove();
    pop = null;
    document.removeEventListener('pointerdown', outside, true);
    window.removeEventListener('resize', onResize);
    const b = root.querySelector('[data-week-act="list"]');
    if (b) {
      b.setAttribute('aria-expanded', 'false');
      if (focus) b.focus({ preventScroll: true });
    }
  }
  const outside = (e) => {
    const at = /** @type {Node} */ (e.target);
    if (pop && !pop.contains(at) && !(opener && opener.contains(at))) close(false);
  };
  const onResize = () => close(false);

  function open(button) {
    opener = button;
    const key = chosen();
    const made = (pop = el('div.lb-pop.v3w-pop', { role: 'listbox', 'aria-label': label }));
    for (const it of items()) {
      const row = weekRow(it, key);
      row.addEventListener('click', () => {
        close(true);
        if (it.key !== chosen()) onPick(it.key);
      });
      made.append(row);
    }
    made.addEventListener('keydown', (k) => listKey(k, made, close));
    document.body.append(made);
    button.setAttribute('aria-expanded', 'true');
    document.addEventListener('pointerdown', outside, true);
    window.addEventListener('resize', onResize);
    placeList(made, button);
    /** @type {HTMLElement} */ (made.querySelector('[aria-selected="true"]') || made.firstChild).focus({ preventScroll: true });
  }

  return { open, close, isOpen: () => !!pop };
}

/**
 * The control: a step back, the weeks' dates (they open the list of all weeks)
 * and a step forward. items() gives the weeks, newest first, the first one
 * being the present view (key ''). The node is drawn anew with its card; the
 * clicks are taken at the page's root.
 * @param {HTMLElement} root
 * @param {{ items: () => { key: string, label: string, cells: string[], title?: string }[],
 *   chosen: () => string, onPick: (key: string) => void, label: string }} o
 * @returns {{ node: (text: string) => HTMLElement, close: (focus: boolean) => void }}
 */
export function weekControl(root, { items, chosen, onPick, label }) {
  const list = weekList(root, { items, chosen, onPick, label });
  const older = () => olderKey(items(), chosen());
  const newer = () => newerKey(items(), chosen());
  const node = (text) =>
    el(
      'span.v3w',
      null,
      stepButton('older', older(), 'Week before', 'M10 3 5 8l5 5'),
      datesButton(text, list.isOpen(), (items().find((it) => it.key === chosen()) || {}).title),
      stepButton('newer', newer(), 'Week after', 'm6 3 5 5-5 5'),
    );

  root.addEventListener('click', (e) => {
    const hit = /** @type {HTMLElement} */ (e.target);
    const b = /** @type {HTMLButtonElement | null} */ (hit.closest && hit.closest('[data-week-act]'));
    if (!b || b.disabled) return;
    const act = b.dataset.weekAct;
    if (act === 'list') return list.isOpen() ? list.close(true) : list.open(b);
    const key = act === 'older' ? older() : newer();
    list.close(false);
    if (key !== null) onPick(key);
  });

  return { node, close: list.close };
}

/**
 * Picks the week a page shows: it takes the other's place in the address, so
 * that Back leaves the page. Until it is read the cards keep their places and
 * say nothing.
 * @param {{ root: HTMLElement, page: string, view: { data: unknown, chosen: string, past: unknown },
 *   weeks: { kept: (key: string) => ReportAnswer | null }, labelOf: (key: string) => string,
 *   forget: () => void, draw: () => void, read: () => void, changed: () => void }} o
 *   forget(): drops what tells the page that nothing changed; changed(): tells the poll.
 * @returns {(key: string, write: boolean) => void} write: put the week in the address.
 */
export function weekPicker({ root, page, view, weeks, labelOf, forget, draw, read, changed }) {
  function showPicked(key) {
    const have = key ? weeks.kept(key) : null;
    if (have) view.past = { key, ...have };
    if (!key || have) return draw();
    root.dataset.busy = 'true';
    const label = root.querySelector('.v3w-label');
    if (label) label.textContent = labelOf(key);
  }
  return (key, write) => {
    if (key === view.chosen) return;
    view.chosen = key;
    view.past = null;
    forget();
    if (write) writeAddress('#/' + page + (key ? '/' + key : ''));
    if (!view.data) return;
    showPicked(key);
    read();
    changed();
  };
}

/**
 * Reads the reports of the chosen week, on their own: a slow one holds back
 * neither the page's numbers nor its next poll. One reading of a week is under
 * way at a time; asked for again meanwhile, they are read once more after it.
 * @template T
 * @param {() => string} chosen the week shown
 * @param {(key: string) => Promise<T>} ask
 * @param {(key: string, answers: T) => void} take called only while that week is still the chosen one
 * @returns {{ read: () => void, under: () => ({ done?: Promise<void> } | null) }}
 */
export function reportReading(chosen, ask, take) {
  let reading = /** @type {{ key: string, starting: boolean, again?: boolean, done?: Promise<void> } | null} */ (null);
  function read() {
    const key = chosen();
    if (reading && reading.key === key) {
      if (!reading.starting) reading.again = true;
      return;
    }
    // What asks in the same turn is answered by this reading itself.
    const mine = (reading = /** @type {NonNullable<typeof reading>} */ ({ key, starting: true }));
    queueMicrotask(() => {
      mine.starting = false;
    });
    mine.done = ask(key)
      .then((answers) => {
        if (reading !== mine) return; // another week was chosen meanwhile
        reading = null;
        if (key !== chosen()) return;
        take(key, answers);
        if (mine.again) read();
      })
      .catch((err) => console.error(err));
  }
  return { read, under: () => reading };
}

/**
 * Takes the list of saved weeks into the page. A list that cannot be read now
 * leaves the one read before; a server without the reports has no weeks at all,
 * so a page that shows one goes back to the present.
 * @param {string} page the page's address
 * @param {{ list: unknown, listAnswer: unknown, chosen: string }} view
 * @param {ReportAnswer & { weeks?: Week[] }} answer
 * @param {() => void} left called when the chosen week is dropped
 */
export function takeWeekList(page, view, answer, left) {
  if (answer.state === 'ok') view.list = { ...answer, weeks: answer.weeks || [] };
  else if (answer.state === 'unavailable') view.list = null;
  if (view.chosen && answer.state === 'unavailable') {
    history.replaceState(history.state, '', '#/' + page);
    view.chosen = '';
    left();
  }
  view.listAnswer = answer;
}

/**
 * The line that says why there are no past weeks, where they should be there.
 * @param {ReportAnswer | null} answer the last answer of the list of weeks
 * @returns {HTMLElement | null}
 */
export function pastWeeksNote(answer) {
  return answer && answer.state !== 'ok' && answer.state !== 'unavailable' ? stateNote('Past weeks', answer) : null;
}
