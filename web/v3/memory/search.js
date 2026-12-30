// Memory: the search, its field in the Filters panel: full text or by meaning, and the list of what was
// found.

import { sadNote } from '../../app/shell.js';
import { prefs } from '../../app/util.js';
import { api, retired, authorMark, dateWords, plural, h } from './common.js';
import { foundIn, matchesIn, modeWords } from './notes.js';

function build(q) {
  q.input = h('input', 'mem-search-input', {
    type: 'search',
    id: 'mem-search',
    placeholder: 'Search',
    'aria-label': 'Search the notes',
    autocomplete: 'off',
    spellcheck: 'false',
    maxlength: '200',
  });
  q.semantic = h('input', null, { type: 'checkbox', id: 'mem-semantic' });
  q.semantic.checked = q.page.S.search.semantic;
  const semLabel = h('label', 'mem-semantic', { for: 'mem-semantic' }, q.semantic, h('span', null, null, 'By meaning'));
  q.status = h('span', 'mem-search-status', { role: 'status' });
  q.results = h('div', 'mem-results', { hidden: true, role: 'region', 'aria-label': 'Search results' });
  const field = h('div', 'mem-search-field', null, h('span', 'mem-search-ico', { 'aria-hidden': 'true' }), q.input);
  q.box = h('div', 'mem-search', null, field, semLabel, q.status, q.results);
}

// While the results list is open (or about to open again) the table under it says nothing of its own.
function showResults(q, open) {
  q.results.hidden = !open;
  q.page.table.setQuiet(open || (q.page.S.search.loading && document.activeElement === q.input));
  paintStatus(q);
}

// A search without a match is seen once: where the open list says it, or else the empty table that is seen (on a phone
// the sheet of the filters lies over that), the line of the count shows only how it was searched. Its count is still
// said to who hears the page: that line is the one told to them as it changes.
function saidBelow(q) {
  const { S } = q.page,
    s = S.search;
  if (!s.ids || s.ids.size) return false;
  return !q.results.hidden || (S.view === 'table' && !q.box.closest('.is-sheets'));
}

function paintStatus(q) {
  const s = q.page.S.search,
    text = statusText(s),
    seen = !s.loading && saidBelow(q) ? modeWords(s.mode) : text;
  q.status.replaceChildren(...(seen === text ? [] : [h('span', 'mem-sr', null, text.slice(0, -seen.length))]), seen);
}

function clear(q) {
  const { S, map, reading } = q.page;
  clearTimeout(q.timer);
  if (q.ctl) q.ctl.abort();
  reading.misses.forget(q.searched);
  Object.assign(S.search, { q: '', found: null, ids: null, scores: null, results: [], error: '' });
  S.search.loading = S.search.waits = false;
  S.userSorted = false;
  map.setMatches(null);
  paint(q);
  q.page.paintTable();
}

function apply(q) {
  const { S } = q.page;
  Object.assign(S.search, matchesIn(S.search.found, S.byId));
}

function statusText(s) {
  if (s.loading) return 'Searching…';
  if (s.error || !s.ids) return '';
  const many = s.full && s.ids.size ? s.ids.size + '+ matches' : plural(s.ids.size, 'match', 'matches');
  return `${many} · ${modeWords(s.mode)}`;
}

// There is something to list, and the field or the list is in use.
function listWanted(q) {
  const s = q.page.S.search;
  if (!s.q || s.loading || !(s.error || s.results.length || s.ids)) return false;
  return document.activeElement === q.input || q.results.matches(':hover') || q.results.contains(document.activeElement);
}

function resultItem(q, r) {
  const n = /** @type {MemNote} */ (q.page.S.byId.get(r.id));
  const top = h(
    'span',
    'mem-result-top',
    null,
    authorMark(n.owner, 12, retired(n)),
    h('span', 'mem-result-title', null, n.title),
    h('span', 'mem-result-meta', null, n.namespace + ' · ' + dateWords(n.date)),
  );
  const b = h(
    'button',
    'mem-result' + (retired(n) ? ' is-old' : ''),
    { type: 'button', 'data-id': r.id },
    top,
    h('span', 'mem-result-ex', null, r.excerpt || n.excerpt),
  );
  b.addEventListener('click', () => {
    q.page.select(r.id, { from: 'search' });
    showResults(q, false);
  });
  return h('li', null, null, b);
}

function tableButton(q, count) {
  const more = h('button', 'mem-link-btn', { type: 'button' }, `Show all ${count} in the table`);
  more.addEventListener('click', () => {
    q.page.setView('table');
    showResults(q, false);
  });
  return more;
}

// What the list holds.
function listOf(q) {
  const { S } = q.page;
  const s = S.search;
  if (s.error) return [h('p', 'mem-results-msg is-error', { role: 'alert' }, s.error)];
  const found = s.results.filter((r) => S.byId.has(r.id));
  if (!found.length) return [sadNote(h('p', 'mem-results-msg', null, 'No note matches “' + s.q + '”'), 24)];
  const ul = h(
    'ul',
    'mem-results-list',
    null,
    found.slice(0, 8).map((r) => resultItem(q, r)),
  );
  return found.length > 8 ? [ul, tableButton(q, found.length)] : [ul];
}

function paint(q) {
  const s = q.page.S.search;
  q.page.panels.paintStripCount();
  q.box.classList.toggle('has-q', !!s.q);
  showResults(q, listWanted(q));
  if (q.results.hidden) return;
  q.results.replaceChildren();
  q.results.append(...listOf(q));
}

function answered(q, r, what) {
  const { S, reading } = q.page;
  const { full, found, mode } = foundIn(r, S.byId);
  S.search.full = full;
  S.search.found = found;
  apply(q);
  S.search.mode = mode;
  S.search.error = '';
  reading.misses.forget(what);
}

function refused(q, err) {
  const { S } = q.page;
  Object.assign(S.search, { found: null, results: [], ids: null, scores: null, error: err.message, lost: !!err.lost });
}

// Starts the search for `text`; what ran before is dropped.
function begin(q, text) {
  const { S, reading } = q.page;
  if (q.ctl) q.ctl.abort();
  q.ctl = new AbortController();
  const tok = ++S.search.tok;
  Object.assign(S.search, { q: text, loading: true, error: '', waits: false });
  paint(q);
  const what = 'search/' + S.search.semantic + '/' + text;
  if (what !== q.searched) reading.misses.forget(q.searched);
  q.searched = what;
  return { tok, what, signal: q.ctl.signal };
}

async function run(q) {
  const { S, map, reading } = q.page;
  const text = q.input.value.trim();
  if (!text) {
    clear(q);
    return;
  }
  const { tok, what, signal } = begin(q, text);
  try {
    const r = await api.search(text, S.search.semantic, signal);
    if (tok !== S.search.tok) return;
    answered(q, r, what);
  } catch (err) {
    if (err.cancelled || tok !== S.search.tok) return;
    // Still searching, as the status says.
    if (err.lost && reading.waits(what)) {
      S.search.waits = true;
      return;
    }
    refused(q, err);
  }
  S.search.loading = false;
  map.setMatches(S.search.ids);
  paint(q);
  q.page.paintTable();
}

function onInput(q) {
  clearTimeout(q.timer);
  if (!q.input.value.trim()) {
    clear(q);
    return;
  }
  q.timer = setTimeout(() => run(q), 220);
}

function enter(q) {
  const { S } = q.page;
  clearTimeout(q.timer);
  run(q).then(() => {
    const first = !S.search.loading && S.search.results[0];
    if (first) q.page.select(first.id, { from: 'search' });
  });
}

// Escape empties the field, then leaves it; with it empty the key is the page's.
function escape(q, e) {
  if (!q.input.value) {
    q.input.blur();
    return;
  }
  e.preventDefault();
  q.input.value = '';
  clear(q);
}

function fieldKey(q, e) {
  if (e.key === 'Enter') {
    e.preventDefault();
    enter(q);
  } else if (e.key === 'Escape') escape(q, e);
  else if (e.key === 'ArrowDown') {
    const b = q.results.querySelector('.mem-result');
    if (b) {
      e.preventDefault();
      b.focus();
    }
  }
}

// Up and down walk the list; up from its first line goes back to the field.
function walk(q, e) {
  const focused = /** @type {HTMLElement} */ (document.activeElement);
  const cur = focused.closest && focused.closest('li');
  const button = (li) => /** @type {HTMLElement} */ (li.querySelector('button'));
  if (e.key === 'ArrowDown' && cur && cur.nextElementSibling) {
    e.preventDefault();
    button(cur.nextElementSibling).focus();
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    if (cur && cur.previousElementSibling) button(cur.previousElementSibling).focus();
    else q.input.focus();
  }
}

function listKey(q, e) {
  if (e.key !== 'Escape') {
    walk(q, e);
    return;
  }
  e.preventDefault();
  q.input.focus();
  showResults(q, false);
}

function bind(q) {
  q.input.addEventListener('input', () => onInput(q));
  q.input.addEventListener('keydown', (e) => fieldKey(q, e));
  q.results.addEventListener('keydown', (e) => listKey(q, e));
  q.input.addEventListener('focus', () => paint(q));
  q.box.addEventListener('focusout', () =>
    setTimeout(() => {
      if (!q.box.contains(document.activeElement)) showResults(q, false);
    }, 120),
  );
  q.semantic.addEventListener('change', () => {
    q.page.S.search.semantic = q.semantic.checked;
    prefs.set('v3.memory.semantic', q.semantic.checked);
    if (q.input.value.trim()) run(q);
  });
}

/**
 * The search. `box` goes into the Filters panel.
 * @param {any} page the Memory page's parts (index.js)
 */
export function createSearch(page) {
  const q = /** @type {any} */ ({
    page,
    timer: 0,
    ctl: /** @type {AbortController | null} */ (null),
    searched: '', // the words last asked for, as the misses know them
  });
  build(q);
  return {
    box: q.box,
    input: q.input,
    bind: () => bind(q),
    run: () => run(q),
    paint: () => paint(q),
    /** The line of the count again: what else says that nothing was found has changed. */
    status: () => paintStatus(q),
    /** After the filters or the notes changed: the matches of the search again. */
    repaint() {
      if (!page.S.search.found) return;
      apply(q);
      page.map.setMatches(page.S.search.ids);
      const closed = q.results.hidden;
      paint(q);
      if (closed) showResults(q, false);
    },
    /** Opens the Filters panel, where the field is, and puts the cursor in it. */
    open() {
      page.map.leaveFullscreen();
      if (page.panels.leftHidden()) page.panels.setLeft(true, { focus: false });
      q.input.focus();
      q.input.select();
    },
  };
}
