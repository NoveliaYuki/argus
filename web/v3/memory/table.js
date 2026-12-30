// Memory: the Table view of the same notes (the filters and the search apply):
// a sortable database. Headers are buttons (aria-sort), rows can be walked
// with the arrow keys, Enter or a click reads the note.

import { look, onLookChange } from '../../app/look.js';
import { sadSlime } from '../../app/shell.js';
import { KIND, CONFIDENCE, STATUSES, retired, statusOf, authorMark, authorStyle, dateWords, h, svgEl, newestFirst } from './common.js';

// a value not known here sorts after the known ones, by its own text
const known = (v) => CONFIDENCE.findIndex((c) => c.key === v);
const confidenceRank = (v) => (known(v) < 0 ? CONFIDENCE.length + v : String(known(v)));

const COLUMNS = [
  { key: 'title', label: 'Title', get: (n) => n.title.toLowerCase() },
  { key: 'kind', label: 'Kind', get: (n) => n.kind },
  { key: 'namespace', label: 'Namespace', get: (n) => n.namespace },
  { key: 'owner', label: 'Owner', get: (n) => n.owner },
  { key: 'date', label: 'Date', get: (n) => n.date },
  { key: 'confidence', label: 'Confidence', get: (n) => confidenceRank(n.confidence) },
  { key: 'status', label: 'Status', get: (n) => STATUSES.findIndex((s) => s.key === statusOf(n)) },
];

// Where room is short a word gives way to a sign (it stays for screen readers and in the tooltip).
const SIGNS = {
  'head:kind': 'M3 3h8l10 10-8 8L3 11ZM7.5 7.5h.01',
  'head:owner': 'M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM4.5 21a7.5 7.5 0 0 1 15 0',
  'head:confidence': 'M3 18a9 9 0 0 1 18 0M12 18l4-6',
  'head:status': 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18ZM12 3v18',
  'kind:decision': 'M5 21V4h11l-2 4 2 4H5',
  'kind:lesson': 'M9 18h6M10 21h4M12 3a6 6 0 0 0-3.500 10.900V15h7v-1.100A6 6 0 0 0 12 3Z',
  'kind:result': 'M5 21v-8M12 21V4M19 21V9',
  'kind:artefact': 'M12 3l8 4.500v9L12 21l-8-4.500v-9ZM4 7.500l8 4.500 8-4.500M12 12v9',
  'kind:state': 'M3 12h4l3-7 4 14 3-7h4',
  'confidence:measured': 'M3 15L15 3l6 6L9 21ZM7 11l2.500 2.500M11 7l2.500 2.500',
  'confidence:estimated': 'M4 9q4-4 8 0t8 0M4 16q4-4 8 0t8 0',
  'confidence:stated': 'M4 5h16v11h-9l-5 4v-4H4Z',
  'confidence:unsourced': 'M8.500 8.500a3.500 3.500 0 1 1 5 3.200c-1 .600-1.500 1.200-1.500 2.600M12 19.500h.010',
  'status:active': 'M4 12.500l5 5L20 6.500',
  'status:superseded': 'M12 21V8M6 13l6-6 6 6M5 3h14',
  'status:expired': 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18ZM12 7v5l3.500 2',
};
function sign(name) {
  const d = SIGNS[name];
  if (!d) return null;
  const svg = svgEl('svg', {
    class: 'mem-sign',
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
  });
  svg.append(svgEl('path', { d }));
  return svg;
}
const word = (text) => h('span', 'mem-td-word', null, text);
// "20 Dec 2026" with the year apart, which a little table leaves out (it stays in the tooltip)
const dayFirst = (words) => {
  const m = /^(.+)( \d{4})$/.exec(words);
  return m ? [m[1], h('span', 'mem-year', null, m[2])] : [words];
};
// a value with a sign: the word may give way to it; one without keeps its word
const signed = (name, text) => {
  const s = sign(name);
  return s ? [s, word(text)] : [h('span', null, null, text)];
};

// What gives way while the table is wider than its place, or its title gets too little of it, in
// this order: the words of Kind and Owner (their headings keep theirs, the ones of the map and
// the filters), those of Confidence and Status, the words of these four headings, the spacing, long namespaces are cut, the Namespace column leaves, the date loses its year,
// Confidence and Status leave, then Kind and Owner. The column the rows are sorted by never leaves
// (memory.css): the next steps give way in its place. In a place narrower still the table scrolls
// sideways, the title staying.
const STEPS = ['is-icons', 'is-shapes', 'is-signs', 'is-tight', 'is-short', 'is-nons', 'is-day', 'is-nomarks', 'is-bare'];
// With ENOUGH px hardly a title is cut: the Namespace column and the words come back only beside a
// title that wide. Without that column the title does with about half of its place (SHARE) where that
// is less. A step is taken back only when there is SLACK to spare, so an edge dragged to and fro does
// not make the columns flicker.
const ENOUGH = 360,
  SHARE = 0.48,
  SLACK = 16;

// the best match first when sorted by it, else by the column and among equals the newest
function sortNotes(list, sort, scores) {
  if (sort.key === 'match' && scores)
    return list.slice().sort((a, b) => (scores.get(b.id) || 0) - (scores.get(a.id) || 0) || (a.id < b.id ? -1 : 1));
  const col = COLUMNS.find((c) => c.key === sort.key) || COLUMNS[4];
  const dir = sort.dir === 'asc' ? 1 : -1;
  return list.slice().sort((a, b) => {
    const x = col.get(a),
      y = col.get(b);
    return x < y ? -dir : x > y ? dir : newestFirst(a, b);
  });
}

// A header pressed again turns its direction round; another column starts with the newest or from A.
function nextSort(sort, key) {
  if (sort.key === key) return { key, dir: sort.dir === 'asc' ? 'desc' : 'asc' };
  return { key, dir: key === 'date' ? 'desc' : 'asc' };
}

// The header's row of buttons and each column's cell by its key.
function headRow(pressed) {
  const row = h('tr');
  const ths = new Map();
  for (const c of COLUMNS) {
    const b = h(
      'button',
      'mem-th',
      { type: 'button', title: c.label },
      sign('head:' + c.key),
      word(c.label),
      h('span', 'mem-sortmark', { 'aria-hidden': 'true' }),
    );
    b.addEventListener('click', () => pressed(c.key));
    const th = h('th', null, { scope: 'col', 'aria-sort': 'none', 'data-key': c.key }, b);
    ths.set(c.key, th);
    row.append(th);
  }
  return { row, ths };
}

// The title at `w` px, or with null what the other columns leave; where it is held they share what is over.
function holdTitle(table, title, w) {
  table.toggleAttribute('data-held', w !== null);
  title.style.width = w === null ? '' : w + 'px';
}
// From the columns beside the title as they stand after `n` steps: the least room they do with, and the
// title's width in that room.
function roomFor(table, title, n) {
  holdTitle(table, title, null);
  const others = table.offsetWidth - title.offsetWidth;
  const fits = others + (table.classList.contains('is-tight') ? 120 : 170);
  const half = n > STEPS.indexOf('is-nons') ? Math.ceil(others / (1 - SHARE)) : Infinity;
  const need = Math.max(fits, Math.min(others + ENOUGH, half));
  return [need, need - others];
}

// Fits the table again when its room or the words' font changes (the panels dragged and folded, the window
// resized), at another look, and when a font comes.
function follow(root, ruler, { fit, forget, moved }) {
  const seen = new ResizeObserver(() => {
    if (moved()) fit();
  });
  seen.observe(root);
  seen.observe(ruler);
  onLookChange(fit);
  // a face may change bold or monospaced words and not the ruler's
  document.fonts?.addEventListener('loadingdone', () => {
    forget();
    fit();
  });
}

// How many steps this room takes. `kept` holds what each step was seen to do with and the level that stands.
function stepsFor(table, title, kept, room) {
  const take = (n) => STEPS.forEach((step, i) => table.classList.toggle(step, i < n));
  const wants = (n) => kept.need[n] + (n < kept.level ? SLACK : 0);
  let n = 0;
  while (n < STEPS.length && wants(n) > room) n++;
  table.classList.remove('is-scroll');
  for (take(n); ; take(++n)) {
    if (kept.need[n] === undefined) [kept.need[n], kept.gets[n]] = roomFor(table, title, n);
    if (n === STEPS.length || wants(n) <= room) return n;
  }
}

// Fits the columns into the table's place, taking the STEPS it needs. The title is never narrower for
// more room: before a column comes back it stops at the width it will have beside that column, and the
// other columns share what is over. `ruler` is an unseen word in the words' font.
function columnFit(root, ruler, table, ths) {
  // The least room each step was seen to do with, and the title's width in that room: a drag of a panel
  // beside the table then lays it out once a frame, not once for every step. Forgotten with other rows,
  // another window, look or font of the words, and when a font comes.
  const kept = { need: [], gets: [], level: 0 };
  let seenIn = 0,
    wordsWere = '',
    width = 0,
    ruled = 0;
  const title = ths.get('title');
  // Lays the table into `room`; says whether it is wider than that.
  function lay(room) {
    const level = (kept.level = stepsFor(table, title, kept, room));
    const most = level ? kept.gets[level - 1] : Infinity;
    holdTitle(table, title, room - kept.need[level] + kept.gets[level] > most ? most : null);
    return table.offsetWidth > room;
  }
  // The words measure something else: what was kept goes, and the table is laid out as for the first time.
  function forget() {
    kept.need = [];
    kept.level = 0;
  }
  function fit() {
    const room = root.clientWidth;
    width = room;
    ruled = ruler.offsetWidth;
    if (!room) return;
    const words = `${look()} ${ruled}`;
    if (wordsWere !== words) {
      wordsWere = words;
      forget();
    }
    if (seenIn !== window.innerWidth) {
      seenIn = window.innerWidth;
      kept.need = [];
    }
    let scroll = lay(room);
    // what was kept is too little for a reason not named above: measured anew
    if (scroll && kept.level < STEPS.length) {
      kept.need = [];
      scroll = lay(room);
    }
    table.classList.toggle('is-scroll', scroll);
    // a header reached by the keyboard is not left under the title
    root.style.scrollPaddingLeft = scroll ? title.offsetWidth + 'px' : '';
  }
  follow(root, ruler, { fit, forget, moved: () => root.clientWidth !== width || ruler.offsetWidth !== ruled });
  return {
    // other rows: what was measured no longer holds
    rows() {
      kept.need = [];
      fit();
    },
    // another column is kept from now on: the table is laid out as if for the first time
    anew() {
      kept.level = 0;
    },
  };
}

// The line under a table with no rows.
function emptyNotice() {
  const emptyText = h('span', null, null, 'No note matches the filters');
  const root = h('p', 'mem-table-empty', { role: 'status', hidden: true }, emptyText);
  // the slime of the empty table is made when first seen: the page is built without it
  let slime = /** @type {HTMLElement | null} */ (null);
  return {
    root,
    show(on) {
      if (on && !slime) {
        slime = sadSlime({ size: 40, seed: 'table' });
        root.prepend(slime);
      }
      root.hidden = !on;
    },
    say(none, searched) {
      if (none) emptyText.textContent = searched ? 'No note matches the search and the filters' : 'No note matches the filters';
    },
  };
}

const cell = (key, cls, title, ...kids) => h('td', cls, { 'data-key': key, title }, ...kids);
function noteCells(n) {
  const kind = KIND[n.kind] ? KIND[n.kind].label : n.kind;
  return [
    cell('title', 'mem-td-title', n.title, h('span', 'mem-td-t', null, n.title), h('code', 'mem-td-id', null, n.id)),
    cell('kind', null, kind, ...signed('kind:' + n.kind, kind)),
    cell('namespace', 'mem-td-ns', n.namespace, h('span', 'mem-td-nsv', null, n.namespace)),
    cell('owner', null, n.owner, h('span', 'mem-td-owner', null, authorMark(n.owner, 12, retired(n)), word(n.owner))),
    cell('date', 'mem-td-date', dateWords(n.date), ...dayFirst(dateWords(n.date))),
    cell(
      'confidence',
      null,
      n.confidence,
      h(
        'span',
        known(n.confidence) < 0 ? 'mem-pill' : 'mem-pill c-' + n.confidence,
        null,
        signed('confidence:' + n.confidence, n.confidence),
      ),
    ),
    cell('status', null, n.status, h('span', 'mem-pill s-' + n.status, null, signed('status:' + n.status, n.status))),
  ];
}

// The note's row: the row stays (and with it the focus), its cells are made again when the note says
// something else.
function noteRow(tr, n) {
  const row = tr || h('tr', null, { tabindex: '-1', 'data-id': n.id });
  const st = authorStyle(n.owner);
  const said = JSON.stringify([n.title, n.kind, n.namespace, n.owner, st.shape.name, st.tone, n.date, n.confidence, n.status]);
  if (row.memSaid !== said) {
    row.memSaid = said;
    row.replaceChildren(...noteCells(n));
  }
  return row;
}

// A click or Enter reads the note, the arrows walk the rows.
function bindRows(tbody, onSelect) {
  tbody.addEventListener('click', (e) => {
    const tr = e.target.closest('tr[data-id]');
    if (tr) onSelect(tr.dataset.id);
  });
  tbody.addEventListener('keydown', (e) => {
    const tr = e.target.closest('tr[data-id]');
    if (!tr) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onSelect(tr.dataset.id);
    } else if (e.key === 'ArrowDown' && tr.nextElementSibling) {
      e.preventDefault();
      tr.nextElementSibling.focus();
    } else if (e.key === 'ArrowUp' && tr.previousElementSibling) {
      e.preventDefault();
      tr.previousElementSibling.focus();
    }
  });
}

function paintSort(table, ths, sort, fit) {
  if (table.dataset.sort !== sort.key) fit.anew();
  table.dataset.sort = sort.key;
  for (const [k, th] of ths) {
    const on = k === sort.key;
    th.setAttribute('aria-sort', on ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none');
    th.querySelector('.mem-sortmark').textContent = on ? (sort.dir === 'asc' ? '▲' : '▼') : '';
  }
}

// The selected note's row says so.
function mark(tr, on) {
  tr.classList.toggle('is-selected', on);
  tr.setAttribute('aria-selected', String(on));
}

// The body's rows for these notes, in their order; returns them by id.
function fillBody(tbody, keep, sorted, selected, matches) {
  const rows = new Map();
  const frag = document.createDocumentFragment();
  for (const n of sorted) {
    const tr = noteRow(keep.get(n.id), n);
    mark(tr, n.id === selected);
    tr.classList.toggle('is-match', !!matches && matches.has(n.id));
    tr.classList.toggle('is-old', retired(n));
    rows.set(n.id, tr);
    frag.append(tr);
  }
  tbody.replaceChildren(frag);
  return rows;
}

/**
 * The notes as a sortable table.
 * @param {{ onSelect: (id: string) => void, onSort: (sort: { key: string, dir: string }) => void }} opts
 */
export function createTable(opts) {
  const root = h('div', 'mem-table-wrap');
  const table = h('table', 'mem-table', { 'aria-label': 'Notes' });
  const thead = h('thead');
  const tbody = h('tbody');
  table.append(h('caption', 'mem-sr', null, 'Notes'), thead, tbody);
  const empty = emptyNotice();
  const ruler = h('span', 'mem-table-ruler');
  root.append(table, h('span', 'mem-table-unseen', { 'aria-hidden': 'true' }, ruler), empty.root);
  let sort = { key: 'date', dir: 'desc' };
  let rows = new Map();
  let selected = null;
  // nothing is said about an empty table while something else says it over the table
  let quiet = false;
  let firstRow = /** @type {HTMLElement | null | undefined} */ (null);
  const head = headRow((key) => {
    sort = nextSort(sort, key);
    opts.onSort(sort);
  });
  thead.append(head.row);
  const fit = columnFit(root, ruler, table, head.ths);
  bindRows(tbody, (id) => opts.onSelect(id));

  // list: the notes to show, already filtered; scores: search scores (or null)
  function update(list, newSort, scores, matches) {
    if (newSort) sort = newSort;
    paintSort(table, head.ths, sort, fit);
    const sorted = sortNotes(list, sort, scores);
    rows = fillBody(tbody, rows, sorted, selected, matches);
    empty.show(!quiet && !sorted.length);
    empty.say(!sorted.length, !!scores);
    firstRow = sorted.length ? rows.get(sorted[0].id) : null;
    fit.rows();
  }

  return {
    root,
    update,
    setQuiet(on) {
      quiet = on;
      empty.show(!quiet && !rows.size);
    },
    get sort() {
      return sort;
    },
    setSelected(id) {
      selected = id;
      for (const [k, tr] of rows) mark(tr, k === id);
      const tr = id && rows.get(id);
      if (tr) tr.scrollIntoView({ block: 'nearest' });
    },
    focusFirst() {
      const t = (selected && rows.get(selected)) || firstRow;
      if (t) t.focus();
    },
    rowCount: () => rows.size,
  };
}
