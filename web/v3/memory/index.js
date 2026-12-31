// Memory: the section. The shelves (one column per kind, one row per reliability from
// front to back, the date as height), or with the toggle a sortable table, in the
// middle, the reader with the newest notes on the right.
// Data: GET /api/v3/memory/graph (all notes without bodies), .../note/<id>
// (one whole note), .../search?q= (full-text, or by meaning when asked).
// The address #/memory/<note id> opens a note. Every note is shown, those no
// longer in force fainter; the ticked statuses end the address (…/status=active).
// What was last ticked is kept, also over a restart: an address's ticks are read
// when the page is first opened and from a link followed, never from an entry of
// the history it returns to. A task's offer in the reader sets the ticks aside to
// show all its notes; they come back once no task is filtered.

import { registerSection, sadSlime, sadNote, lostState, saysLost } from '../../app/shell.js';
import { prefs } from '../../app/util.js';
import { foldKey } from '../../app/fold.js';
import { openThing } from '../../app/store.js';
import { KIND, STATUSES, retired, authorMark, dateWords, agoWords, plural, TASK_RE, relatedOf, newestFirst, h } from './common.js';
import { createMap3D } from './map3d.js';
import { createReader } from './reader.js';
import { createFacets, emptyFilters, cloneFilters, activeCount, passes, presetFrom } from './facets.js';
import { createTable } from './table.js';
import { createReading } from './reading.js';
import { createPanels } from './panels.js';
import { createSearch } from './search.js';
import { LINK_MODES } from './links.js';
import { storedSettings, chainIds, addressOf, addressParts, ticksOf } from './notes.js';

const ICON =
  '<svg class="icon" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><circle cx="6" cy="7" r="2.3"/><circle cx="17.5" cy="6" r="2.3"/><circle cx="12" cy="17.5" r="2.6"/><circle cx="19" cy="15" r="1.6"/><path d="M8 8l2.7 6.8M15.5 7.4 13.4 15M8.2 6.6l7 -.4M14.4 17l3.2-1.4"/></svg>';

// Everything the page holds between two paints.
function freshState() {
  const kept = storedSettings();
  return {
    status: 'loading',
    error: '',
    answer: /** @type {import('../../app/shell.js').Failure | null} */ (null),
    notes: /** @type {MemNote[]} */ ([]),
    byId: /** @type {Map<string, MemNote>} */ (new Map()),
    edges: /** @type {MemEdge[]} */ ([]),
    adj: /** @type {Map<string, { to: string, type: string, dir: string }[]>} */ (new Map()),
    fetchedAt: 0,
    sig: '',
    filters: Object.assign(emptyFilters(), { status: new Set(kept.status) }),
    aside: /** @type {Set<string> | null} */ (null), // the ticked statuses a task's offer set aside
    view: /** @type {string} */ (kept.view),
    linkMode: /** @type {string} */ (kept.links), // which connections the map draws at rest
    sort: { key: 'date', dir: 'desc' },
    userSorted: false,
    selected: /** @type {string | null} */ (null),
    history: /** @type {string[]} */ ([]),
    notes_cache: new Map(),
    noteTok: 0,
    stale: false, // the open note is to be read again
    gone: /** @type {string | null | undefined} */ (undefined), // the open note the server has not any more
    pendingRoute: /** @type {string | null | undefined} */ (undefined), // a note asked for before the notes came
    search: {
      q: '',
      semantic: kept.semantic,
      mode: '',
      found: /** @type {import('./notes.js').Found[] | null} */ (null),
      ids: /** @type {Set<string> | null} */ (null),
      scores: /** @type {Map<string, number> | null} */ (null),
      results: /** @type {import('./notes.js').Found[]} */ ([]),
      full: false,
      loading: false,
      error: '',
      lost: false,
      waits: false,
      tok: 0,
    },
    left: kept.left,
    right: kept.right,
    peek: false,
    // On a phone held upright the two panels are sheets over the map, one at a
    // time, closed on arrival: '', 'filters' or 'reader'. Nothing is kept of it.
    sheet: '',
    // what was opened by hand on a narrow page, where both panels start folded
    tightLeft: false,
    tightRight: false,
    readerUp: false, // the reader shows: docked, over the map or as a sheet
  };
}

const filtered = (page) => page.S.notes.filter((n) => passes(n, page.S.filters));
const recentList = (page, n) => filtered(page).sort(newestFirst).slice(0, n);

// The filters that now hold. The ticked statuses are kept for another time, also while they are set aside:
// they come back once no task is filtered, unless others were ticked meanwhile.
function holdFilters(page, f) {
  const { S } = page;
  if (f.status.size) S.aside = null;
  else if (S.aside && !f.task.size) {
    f.status = S.aside;
    S.aside = null;
  }
  S.filters = f;
  prefs.set('v3.memory.status', [...(S.aside || f.status)]);
}

function setFilters(page, f) {
  holdFilters(page, f);
  writeAddress(page);
  page.paintAll();
}

// The map is given every note and told which the filters leave.
function paintMap(page) {
  const { S, map } = page;
  map.setVisible(activeCount(S.filters) ? new Set(filtered(page).map((n) => n.id)) : null);
}

// What is ticked or open takes the place of the current address, adding no history entry.
function writeAddress(page) {
  const { S, ctx } = page;
  if (ctx.root.hidden || !/^#\/memory(\/|$)/.test(location.hash)) return;
  const want = addressOf(S.selected || S.pendingRoute, S.filters.status);
  if (location.hash !== want) history.replaceState(history.state, '', want);
}

// The ticks of an address that has a part for them; one without it keeps them.
function readShow(page, part) {
  const { S } = page;
  const want = ticksOf(part);
  if (want.length === S.filters.status.size && want.every((k) => S.filters.status.has(k))) return;
  const f = cloneFilters(S.filters);
  f.status = new Set(want);
  holdFilters(page, f);
  page.paintAll();
}

function setHash(page, id) {
  const want = addressOf(id, page.S.filters.status);
  if (location.hash !== want) page.app.navigate(want.slice(2));
}

// No note is open any more.
function deselect(page, o) {
  const { S, map, table, reader, panels } = page;
  S.history.length = 0;
  map.select(null);
  table.setSelected(null);
  reader.showEmpty(page.recent);
  paintRecent(page);
  panels.setPeek(false);
  paintBack(page);
  if (o.from !== 'route') setHash(page, null);
}

// The note left joins the way back.
function remember(S, id, o) {
  if (id && S.selected && o.push !== false) S.history.push(S.selected);
  if (S.history.length > 50) S.history.shift();
}

// The note's marks on the map, the table and the list, and its reading.
function openNote(page, id, o) {
  const { map, table } = page;
  map.select(id);
  table.setSelected(id);
  paintRecent(page);
  paintBack(page);
  if (o.from !== 'route' && o.from !== 'back') setHash(page, id);
  page.reading.loadNote(id);
}

// Whether a chosen note opens the reader over the map. A note the history leads back to leaves the sheet
// shut on a phone.
function reveals({ panels, app }, o) {
  return panels.upright() ? !(o.from === 'route' && app.returned()) : !panels.rightOpen();
}

function select(page, id, o = {}) {
  const { S, panels } = page;
  const show = reveals(page, o);
  if (id === S.selected && id) {
    if (show) panels.setPeek(true); // choosing the open note again reopens a closed overlay
    return;
  }
  page.reading.misses.forget('note/' + S.selected);
  remember(S, id, o);
  S.selected = id || null;
  S.gone = null;
  openThing('memory/note', id || '');
  if (!id) {
    deselect(page, o);
    return;
  }
  // A note chosen while the right panel is hidden opens it as an overlay (the map keeps its size and place).
  if (show) panels.setPeek(true);
  openNote(page, id, o);
}

function paintBack(page) {
  const { S } = page;
  const { backBtn } = page.panels;
  backBtn.hidden = !S.selected;
  const name = S.history.length ? 'Back to the note before' : 'Close the note';
  backBtn.title = name;
  backBtn.setAttribute('aria-label', name);
}

// The note before, where the history goes back to it (the map's Backspace too).
function back(page) {
  const prev = page.S.history.pop();
  if (!prev) return;
  select(page, prev, { from: 'back', push: false });
  stepBack(page.app, addressOf(prev, page.S.filters.status));
}

// Back to the address `to`, adding no entry. The entry behind may name other
// ticks than are set now: it is the same place, so the step goes back to it.
function stepBack(app, to) {
  const bare = (hash) => hash.replace(/\/(status|show)=[^/]*$/, '');
  const behind = app.from();
  app.back(bare(behind) === bare(to) ? behind : to);
}

// The open note is closed, as Escape and Back do.
function close(page) {
  const { S, app, map, table, panels } = page;
  // the focus leaves the reader (a press on its text leaves it on the page) for the view the note was opened in
  const a = document.activeElement;
  if (panels.sidePanel.contains(a) || a === document.body) {
    if (S.view === 'table') table.focusFirst();
    else map.root.focus({ preventScroll: true });
  }
  stepBack(app, addressOf(null, S.filters.status));
}

// Back (the menu, its key and the reader's button): the note before, else the open note closes.
function goBack(page) {
  if (page.S.history.length) back(page);
  else close(page);
}

function taskHref(task) {
  return document.querySelector('#rail-list a[href="#/pipeline"]') ? '#/pipeline/task/' + task : null;
}

// The tasks a note names: its own, its source's and those in its words.
function tasksNamed(note) {
  const named = [note.task, note.source, ...Array.from(String(note.body || '').matchAll(TASK_RE), (m) => m[0])];
  return [...new Set(named.filter((x) => x && /^T-[0-9]+$/.test(x)))];
}

// All the notes of one task: nothing else narrows them, and the ticked statuses are only set aside.
function showTask(page, task) {
  const { S } = page;
  if (S.filters.status.size) S.aside = S.filters.status;
  const f = emptyFilters();
  f.task.add(task);
  setFilters(page, f);
}

// Every filter off because the owner says so: a choice set aside goes with the others.
function clearFilters(page) {
  page.S.aside = null;
  setFilters(page, emptyFilters());
}

function hiddenByFilters(page, id) {
  const own = page.noteOf(id);
  return !!own && !passes(own, page.S.filters);
}

// What the reader is told about the page around a note.
function readerCtx(page, note) {
  const { S, noteOf } = page;
  return {
    node: noteOf,
    onNote: (id) => select(page, id, { from: 'reader' }),
    taskHref,
    tasks: tasksNamed(note),
    // how many notes the task has, when one of them is not the open note
    taskCount: (task) => {
      const list = S.notes.filter((n) => n.task === task);
      return list.some((n) => n.id !== note.id) ? list.length : 0;
    },
    onTaskNotes: (task) => showTask(page, task),
    onClearFilters: () => clearFilters(page),
    chain: chainIds(note.id, S.adj).map(noteOf).filter(Boolean),
    links: relatedOf(note.id, S.notes, S.edges).map((l) => ({ to: l.id, type: l.type })),
    hiddenByFilters: hiddenByFilters(page, note.id),
  };
}

function paintView(page) {
  const { S, map, table, root } = page;
  map.root.hidden = S.view !== 'map';
  table.root.hidden = S.view !== 'table';
  for (const [k, b] of Object.entries(page.viewBtns)) b.setAttribute('aria-pressed', String(S.view === k));
  page.linkSwitch.hidden = S.view !== 'map';
  root.dataset.view = S.view;
}

function setView(page, v) {
  page.S.view = v;
  prefs.set('v3.memory.view', v);
  paintView(page);
  if (v === 'table') page.paintTable();
  page.search.status();
}

function setLinks(page, mode) {
  page.S.linkMode = mode;
  prefs.set('v3.memory.links', mode);
  page.map.setLinks(mode);
  for (const [k, b] of Object.entries(page.linkBtns)) b.setAttribute('aria-pressed', String(mode === k));
}

function paintTable(page) {
  const { S, table } = page;
  if (S.view !== 'table') return;
  const found = S.search.ids;
  let list = filtered(page);
  if (found) list = list.filter((n) => found.has(n.id));
  const sort = found && !S.userSorted ? { key: 'match', dir: 'desc' } : S.sort;
  table.update(list, sort, S.search.scores, found);
}

function recentChip(page, n) {
  const b = h(
    'button',
    'mem-recent-chip' + (n.id === page.S.selected ? ' is-selected' : '') + (retired(n) ? ' is-old' : ''),
    { type: 'button', title: `${n.title} — ${n.namespace}, ${dateWords(n.date)}`, 'data-id': n.id },
    authorMark(n.owner, 11, retired(n)),
    h('span', 'mem-recent-t', null, n.title),
    h('span', 'mem-recent-d', null, agoWords(n.date)),
  );
  b.addEventListener('click', () => select(page, n.id, { from: 'recent' }));
  return b;
}

function paintRecent(page) {
  const list = recentList(page, 10);
  page.recentBox.replaceChildren(...list.map((n) => recentChip(page, n)));
  if (!list.length) page.recentBox.replaceChildren(sadNote(h('span', 'mem-muted', null, 'Nothing matches the filters'), 24));
}

function filterChip(label, remove) {
  const b = h(
    'button',
    'mem-fchip',
    { type: 'button', title: 'Remove this filter' },
    label,
    h('span', null, { 'aria-hidden': 'true' }, ' ×'),
  );
  b.addEventListener('click', remove);
  return b;
}

// The chip of one chosen value.
function valueChip(page, k, v) {
  const remove = () => {
    const g = cloneFilters(page.S.filters);
    g[k].delete(v);
    setFilters(page, g);
  };
  const known = k === 'kind' ? KIND[v] : k === 'status' ? STATUSES.find((s) => s.key === v) : null;
  return filterChip((k === 'task' ? 'Task ' : '') + (known ? known.label : v), remove);
}

// The chip of one end of the date range.
function dateChip(page, end, word) {
  return filterChip(word + ' ' + dateWords(page.S.filters[end]), () => {
    const g = cloneFilters(page.S.filters);
    g[end] = '';
    setFilters(page, g);
  });
}

function paintChips(page) {
  const f = page.S.filters;
  const chips = ['kind', 'namespace', 'owner', 'confidence', 'status', 'task'].flatMap((k) => [...f[k]].map((v) => valueChip(page, k, v)));
  if (f.from) chips.push(dateChip(page, 'from', 'From'));
  if (f.to) chips.push(dateChip(page, 'to', 'To'));
  page.chipRow.replaceChildren(...chips);
  page.chipRow.hidden = !chips.length;
}

// Where the notes come from (demo or live) and how fresh they are is said once, in the top bar.
function paintHeader(page) {
  const count = page.S.notes.length ? plural(page.S.notes.length, 'note') : '';
  page.ctx.header.set({ count });
}

// The card in the page's place while there is no map to show.
function stateCard(page, title, retry) {
  const { S } = page;
  const kids = [S.status === 'loading' ? null : sadSlime({ size: 72, seed: title }), h('h2', null, null, title)];
  if (retry) {
    const b = h('button', 'mem-btn', { type: 'button' }, 'Try again');
    b.addEventListener('click', () => page.reading.again());
    kids.push(b);
  }
  return h('div', 'mem-state-card', { role: S.status === 'error' ? 'alert' : 'status' }, ...kids);
}

// A reading that failed: a setup without the agent system says so, anything else is the lost state.
function paintRefused(page) {
  const { S } = page;
  const { state } = page.panels;
  if (/not set up|work\.asys/.test(S.error)) {
    state.replaceChildren(stateCard(page, 'The notes are not connected', true));
    return;
  }
  // One that already says it stays as it is.
  if (!saysLost(state, S.answer)) state.replaceChildren(lostState(() => page.reading.again(), S.answer));
}

function paintState(page) {
  const { S } = page;
  const { main, state } = page.panels;
  const bad = S.status === 'error' || S.status === 'empty' || S.status === 'loading';
  state.hidden = !bad;
  main.classList.toggle('is-stateful', bad);
  if (!bad) return;
  if (S.status === 'error') paintRefused(page);
  else state.replaceChildren(stateCard(page, S.status === 'loading' ? 'Reading the notes…' : 'No notes yet', false));
}

function paintLists(page) {
  page.listed = true;
  page.listsDue = false;
  page.facets.update(page.S.notes, page.S.filters);
  paintRecent(page);
}

// The panels' lists: the filters and the newest notes. The first time, they come a
// frame after the map, so that the frame that brings the page stays short.
function paintListsLater(page) {
  if (page.listsDue) return;
  page.listsDue = true;
  // Once the map is on the screen: a frame's own callbacks run before it is drawn.
  requestAnimationFrame(() =>
    setTimeout(() => {
      if (page.listsDue && !page.ctx.root.hidden) paintLists(page);
    }),
  );
}

// The open note again, or the newest ones where none is open.
function paintReader(page) {
  const c = page.reader.current();
  if (page.S.selected) {
    if (c && c.note.id === page.S.selected) page.showNote(c.note);
  } else if (!c) page.reader.showEmpty(page.recent);
}

function paintAll(page) {
  const { S } = page;
  paintHeader(page);
  paintState(page);
  // also before the notes come, for the ticks of the address: the map gets its size before it is first built
  paintChips(page);
  if (S.status === 'error' || (S.status === 'loading' && !S.notes.length)) return;
  if (page.listed) paintLists(page);
  else paintListsLater(page);
  paintMap(page);
  page.search.repaint();
  paintTable(page);
  paintView(page);
  page.panels.paint();
  paintReader(page);
}

// A field has the keyboard: a letter typed there is its own.
function typing() {
  const a = /** @type {HTMLElement | null} */ (document.activeElement);
  return !!a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.tagName === 'SELECT' || a.isContentEditable);
}

// [ and ] fold a panel, / goes to the search.
function onLetter(page, e) {
  if (page.ctx.root.hidden) return;
  const side = foldKey(e);
  const find = e.key === '/' && !e.metaKey && !e.ctrlKey && !e.altKey && !typing();
  if (!side && !find) return;
  e.preventDefault();
  if (side === 'left') page.panels.toggleLeft();
  else if (side === 'right') page.panels.toggleRight();
  else page.search.open();
}

// Command-F is the page's search.
function onShortcut(page, e) {
  if (e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'f' && !page.ctx.root.hidden) {
    e.preventDefault();
    page.search.open();
    return;
  }
  onLetter(page, e);
}

// Escape belongs to the field it is pressed in, but for a tick box and the search.
function fieldsOwn(page, a) {
  if (!a) return false;
  if (a.tagName === 'TEXTAREA' || a.tagName === 'SELECT') return true;
  return a.tagName === 'INPUT' && a.type !== 'checkbox' && a !== page.search.input;
}

// Escape closes the open note, as Back does. What lies above it (a menu, the full view, a list, a
// field) takes the key first and marks it used; the browser leaves its own full screen itself.
function onEscape(page, e) {
  if (e.key !== 'Escape' || e.defaultPrevented || page.ctx.root.hidden || !page.S.selected) return;
  if (document.fullscreenElement || document.querySelector('dialog[open]')) return;
  if (fieldsOwn(page, /** @type {HTMLInputElement | null} */ (e.target))) return;
  e.preventDefault();
  close(page);
}

// Focus is outlined only after the keyboard: a press of the pointer takes the outlines off, a key brings them back.
function bindKeys(page) {
  document.addEventListener('keydown', (e) => onShortcut(page, e));
  document.addEventListener('keydown', (e) => onEscape(page, e));
  const PLAIN = new Set(['Shift', 'Control', 'Alt', 'Meta']);
  document.addEventListener('pointerdown', () => document.documentElement.setAttribute('data-mem-pointer', ''), true);
  document.addEventListener(
    'keydown',
    (e) => {
      if (!PLAIN.has(e.key)) document.documentElement.removeAttribute('data-mem-pointer');
    },
    true,
  );
}

// One map of the notes, one reader, one table: every state (data, filters, search, selection) goes to
// each. Selecting never moves the map's camera.
function createViews(page) {
  page.map = createMap3D({
    links: page.S.linkMode,
    onSelect: (id, o) => select(page, id, o || {}),
    onBack: () => back(page),
    firstNote: () => {
      const l = recentList(page, 1);
      return l.length ? l[0].id : null;
    },
  });
  page.reader = createReader();
  page.table = createTable({
    onSelect: (id) => select(page, id, { from: 'table' }),
    onSort: (s) => {
      page.S.sort = s;
      page.S.userSorted = true;
      paintTable(page);
    },
  });
}

// The filters with one change made to a copy of them.
function changeFilters(page, change) {
  const f = cloneFilters(page.S.filters);
  change(f);
  setFilters(page, f);
}

function createFilters(page) {
  const each = (facet, values, on) =>
    changeFilters(page, (f) => {
      for (const v of values) on ? f[facet].add(v) : f[facet].delete(v);
    });
  page.facets = createFacets({
    search: page.search.box,
    onToggle: (facet, value, on) => each(facet, [value], on),
    onToggleMany: each,
    onDates: (from, to) => changeFilters(page, (f) => Object.assign(f, { from, to })),
    onPreset: (days) => changeFilters(page, (f) => Object.assign(f, { from: presetFrom(days), to: '' })),
    onClear: () => clearFilters(page),
  });
}

// The Map | Table switch.
function viewSwitch(page) {
  const seg = h('div', 'mem-seg', { role: 'group', 'aria-label': 'View' });
  for (const [key, label] of [
    ['map', 'Map'],
    ['table', 'Table'],
  ]) {
    const b = h('button', 'mem-seg-btn', { type: 'button', 'aria-pressed': String(page.S.view === key) }, label);
    b.addEventListener('click', () => setView(page, key));
    page.viewBtns[key] = b;
    seg.append(b);
  }
  return seg;
}

// Which connections the map draws at rest: the Links switch, shown with the map.
function linksSwitch(page) {
  const seg = h('div', 'mem-seg', { role: 'group', 'aria-label': 'Links' });
  for (const { key, label } of LINK_MODES) {
    const b = h('button', 'mem-seg-btn', { type: 'button', 'aria-pressed': String(page.S.linkMode === key) }, label);
    b.addEventListener('click', () => setLinks(page, key));
    page.linkBtns[key] = b;
    seg.append(b);
  }
  return h('div', 'mem-linkset', null, h('span', 'mem-linkset-k', { 'aria-hidden': 'true' }, 'Links'), seg);
}

// The switches stand in the bar; where the window is too narrow for both, the Links switch goes to
// the map's own buttons.
const NARROW_BAR = '(max-width: 1023px)';
function placeSwitches(page, narrow) {
  page.ctx.header.set({ controls: narrow ? [page.viewSeg] : [page.viewSeg, page.linkSwitch] });
  if (narrow) page.map.controls.prepend(page.linkSwitch);
}

// Builds the page's pieces into the section.
function assemble(page) {
  const { ctx, root } = page;
  createViews(page);
  page.search = createSearch(page);
  createFilters(page);
  page.viewSeg = viewSwitch(page);
  page.linkSwitch = linksSwitch(page);
  // hidden until there is a chip: an empty row would take height from the map until the notes came
  page.chipRow = h('div', 'mem-active', { 'aria-label': 'Active filters', hidden: true });
  const stage = h('div', 'mem-stage', null, page.map.root, page.table.root);
  page.recentBox = h('div', 'mem-recent-list');
  // The newest notes: a list in the summary of the right panel (it shows while no note is open).
  const title = h('h3', 'mem-recent-k', null, 'Newest');
  page.recent = h('div', 'mem-recent', { 'aria-label': 'Newest notes' }, title, page.recentBox);
  const center = h('div', 'mem-center', null, page.chipRow, stage);
  page.panels = createPanels(page, { center, also: [page.table.root, page.chipRow] });
  // The count and the view switch stand in the one bar (its own line would cost the map a row of height).
  ctx.header.root.classList.add('mem-hscope');
  const narrow = window.matchMedia(NARROW_BAR);
  placeSwitches(page, narrow.matches);
  narrow.addEventListener('change', (e) => placeSwitches(page, e.matches));
  root.append(page.panels.main);
}

// The parts of the page reach one another through this.
function newPage(/** @type {SectionContext} */ ctx) {
  const S = freshState();
  const page = /** @type {any} */ ({
    ctx,
    app: ctx.app,
    S,
    root: h('div', 'mem'),
    viewBtns: {},
    linkBtns: {},
    listed: false, // the lists were drawn once
    listsDue: false, // and wait for a frame, or for the page to be shown again
    noteOf: (id) => S.byId.get(id) || null,
  });
  page.select = (id, o) => select(page, id, o);
  page.goBack = () => goBack(page);
  page.setFilters = (f) => setFilters(page, f);
  page.setView = (v) => setView(page, v);
  page.showNote = (n) => page.reader.showNote(n, readerCtx(page, n));
  page.paintAll = () => paintAll(page);
  page.paintHeader = () => paintHeader(page);
  page.paintTable = () => paintTable(page);
  return page;
}

// The note of the address is opened, or waits for the notes.
function openRoute(page, id, entered) {
  const { S, app } = page;
  if (id) {
    if (id === S.selected) return;
    // The history's own step back to the note before takes it off the list, not onto it.
    const stepped = app.returned() && S.history.at(-1) === id;
    if (stepped) S.history.pop();
    if (S.status === 'ok') select(page, id, { from: 'route', reveal: true, push: !!S.selected && !stepped });
    else S.pendingRoute = id;
  } else if (S.selected) {
    if (entered) history.replaceState(history.state, '', addressOf(S.selected, S.filters.status));
    else select(page, null, { from: 'route' });
  }
}

// The section as the shell shows, leaves and goes back in it.
function lifeOf(page) {
  const { S, ctx, panels, reading, map } = page;
  let ageTimer = 0;
  let opened = false; // show() has run
  // Follows the window only while the page is shown (a hidden page measures nothing).
  const onWindowResize = () => {
    if (!ctx.root.hidden) panels.sync();
  };
  const age = () => {
    paintHeader(page);
    if (map.newDay()) paintRecent(page);
  };
  return {
    show(sub, entered) {
      const { id, shows } = addressParts(sub);
      if (shows && !(opened && page.app.returned())) readShow(page, shows);
      opened = true;
      // The entry a load began on has no note of the address behind it, and the
      // shell takes a return to such an entry for a link followed: it gets one.
      if (history.state?.from === undefined) history.replaceState({ ...history.state, from: '' }, '');
      window.removeEventListener('resize', onWindowResize);
      window.addEventListener('resize', onWindowResize);
      // left before the lists' frame: they are still to be drawn
      if (page.listsDue) paintLists(page);
      reading.watch();
      clearInterval(ageTimer);
      ageTimer = setInterval(age, 5000);
      if (S.status === 'loading' || (entered && Date.now() - S.fetchedAt > 5000)) reading.now();
      openRoute(page, id, entered);
      writeAddress(page);
      paintView(page);
      panels.sync();
    },
    back() {
      if (!S.selected || document.fullscreenElement) return null;
      // The stand-in full view covers the note: Back leaves that first.
      return ctx.root.querySelector('.v3-fs-fallback') ? map.leaveFullscreen : page.goBack;
    },
    hide() {
      map.leaveFullscreen();
      panels.shutSheet();
      reading.stop();
      clearInterval(ageTimer);
      window.removeEventListener('resize', onWindowResize);
    },
  };
}

function create(/** @type {SectionContext} */ ctx) {
  const page = newPage(ctx);
  ctx.body.append(page.root);
  ctx.root.classList.add('section-mem');
  assemble(page);
  // Listeners in this order: the server going away, the panels, the search, the page's keys.
  page.reading = createReading(page);
  page.reading.bind();
  page.panels.bind();
  page.search.bind();
  bindKeys(page);
  page.reading.follow();
  paintView(page);
  page.panels.paint();
  page.reader.showEmpty(page.recent);
  paintState(page);
  return lifeOf(page);
}

registerSection({ id: 'memory', title: 'Memory', icon: ICON, order: 20, create });
