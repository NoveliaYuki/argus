// Memory: the facets on the left (kind, namespace, owner, confidence, status,
// date range, linked task). Nothing ticked shows every note, and a tick narrows
// to what is ticked. A facet's counts are the notes that pass every OTHER facet,
// so the numbers say what choosing a value would show.

import {
  KINDS,
  confidenceValues,
  STATUSES,
  statusOf,
  GROUPS,
  GROUP_ORDER,
  groupOf,
  shortNs,
  PROJECT,
  authorMark,
  authorStyle,
  plural,
  todayNumber,
  h,
} from './common.js';

/** What the task filter calls the notes without a task. */
const NO_TASK = '(no task)';
const SETS = ['kind', 'namespace', 'owner', 'confidence', 'status', 'task'];

/** Filters that narrow nothing. */
export function emptyFilters() {
  return {
    kind: new Set(),
    namespace: new Set(),
    owner: new Set(),
    confidence: new Set(),
    status: new Set(),
    task: new Set(),
    from: '',
    to: '',
  };
}
/**
 * A copy that can be changed.
 * @param {ReturnType<typeof emptyFilters>} f
 */
export function cloneFilters(f) {
  const o = emptyFilters();
  for (const k of SETS) o[k] = new Set(f[k]);
  o.from = f.from;
  o.to = f.to;
  return o;
}
/**
 * How many values and dates are chosen.
 * @param {ReturnType<typeof emptyFilters>} f
 */
export function activeCount(f) {
  return SETS.reduce((n, k) => n + f[k].size, 0) + (f.from ? 1 : 0) + (f.to ? 1 : 0);
}

const valueOf = {
  kind: (n) => n.kind,
  namespace: (n) => n.namespace,
  owner: (n) => n.owner,
  confidence: (n) => n.confidence,
  status: statusOf,
  task: (n) => n.task || NO_TASK,
};

// The rows of the namespaces, each with those it chooses: one for each, but for
// the project's, which read alike and share one row, where the first stands.
function nsRows(namespaces) {
  const all = [...namespaces].sort();
  const ours = all.filter((ns) => shortNs(ns) === PROJECT);
  return all.filter((ns) => !ours.includes(ns) || ns === ours[0]).map((ns) => (ns === ours[0] ? ours : [ns]));
}

const passesSet = (n, f, k) => !f[k].size || f[k].has(valueOf[k](n));
const inDates = (n, f) => !(f.from && n.date < f.from) && !(f.to && n.date > f.to);

/**
 * Does a note pass the filters, leaving out the facet `skip`?
 * @param {MemNote} n
 * @param {ReturnType<typeof emptyFilters>} f
 * @param {string} [skip]
 */
export function passes(n, f, skip) {
  return SETS.every((k) => k === skip || passesSet(n, f, k)) && (skip === 'date' || inDates(n, f));
}

// How many of the notes have each value `of` gives.
function countBy(notes, of) {
  const counts = new Map();
  for (const n of notes) counts.set(of(n), (counts.get(of(n)) || 0) + 1);
  return counts;
}

// One facet: a title that folds it, how many of its values are chosen, and its values.
function section(view, key, title, content) {
  const open = view.openState.has(key) ? view.openState.get(key) : true;
  const btn = h('button', 'mem-f-title', { type: 'button', 'aria-expanded': String(open), 'aria-controls': 'mem-f-' + key });
  const count = h('span', 'mem-f-n');
  btn.append(h('span', null, null, title), count);
  const box = h('div', 'mem-f-box', { id: 'mem-f-' + key }, content);
  box.hidden = !open;
  btn.addEventListener('click', () => {
    const o = btn.getAttribute('aria-expanded') !== 'true';
    btn.setAttribute('aria-expanded', String(o));
    box.hidden = !o;
    view.openState.set(key, o);
  });
  view.refs.counts.set('sec:' + key, count);
  return h('section', 'mem-f-sec', { 'data-facet': key }, btn, box);
}

// One row of a facet: its tick, its name and how many notes it would show. It is
// named by `value` and chooses all of `values`.
function valueRow(view, facet, value, label, mark, values = [value]) {
  let id = `mem-f-${facet}-${value.replace(/[^A-Za-z0-9]+/g, '_')}`;
  while (view.ids.has(id)) id += '_'; // two unknown values may spell one id
  view.ids.add(id);
  const cb = h('input', null, { type: 'checkbox', id, 'data-facet': facet, 'data-value': value });
  cb.addEventListener('change', () =>
    values.length > 1 ? view.opts.onToggleMany(facet, values, cb.checked) : view.opts.onToggle(facet, value, cb.checked),
  );
  const n = h('span', 'mem-f-count');
  const lab = h('label', 'mem-f-row', { for: id }, cb, mark || null, h('span', 'mem-f-label', null, label), n);
  const key = facet + '\n' + value;
  view.refs.checks.set(key, cb);
  view.refs.counts.set(key, n);
  view.refs.rows.set(key, lab);
  view.refs.values.set(key, values);
  return lab;
}

// The namespaces under their groups, each group with a tick for all of its own.
function namespaceGroups(view, notes) {
  const rows = nsRows(countBy(notes, (n) => n.namespace).keys());
  const groups = h('div', 'mem-f-groups');
  for (const g of GROUP_ORDER) {
    const mine = rows.filter((row) => groupOf(row[0]) === g);
    const list = mine.flat();
    if (!list.length) continue;
    const tick = h('input', null, { type: 'checkbox', 'aria-label': 'All of ' + GROUPS[g].label });
    tick.addEventListener('change', () => view.opts.onToggleMany('namespace', list, tick.checked));
    const head = h('label', 'mem-f-group', null, tick, h('span', null, null, GROUPS[g].label));
    view.refs.groupBoxes.set(g, { all: tick, list });
    const boxes = mine.map((row) => valueRow(view, 'namespace', row[0], shortNs(row[0]), null, row));
    groups.append(h('div', 'mem-f-grp', { 'data-group': g }, head, h('div', 'mem-f-indent', null, boxes)));
  }
  return groups;
}

// The owners, the one with the most notes first.
function ownerRows(view, notes) {
  const owners = countBy(notes, (n) => n.owner);
  return [...owners.keys()]
    .sort((a, b) => owners.get(b) - owners.get(a) || (a < b ? -1 : 1))
    .map((o) => valueRow(view, 'owner', o, o, authorMark(o, 12)));
}

// The tasks by their number, the notes without one last.
function taskRows(view, notes) {
  const tasks = [...countBy(notes, valueOf.task).keys()];
  return tasks
    .sort((a, b) => (a === NO_TASK ? 1 : b === NO_TASK ? -1 : Number(a.slice(2)) - Number(b.slice(2))))
    .map((t) => valueRow(view, 'task', t, t));
}

// The date range: its presets and the two days.
function dateRange(view) {
  const from = h('input', null, { type: 'date', id: 'mem-f-from', 'aria-label': 'From' });
  const to = h('input', null, { type: 'date', id: 'mem-f-to', 'aria-label': 'To' });
  const changed = () => view.opts.onDates(from.value, to.value);
  from.addEventListener('change', changed);
  to.addEventListener('change', changed);
  const presets = h('div', 'mem-f-presets');
  for (const [label, days] of [
    ['7 days', 7],
    ['30 days', 30],
    ['All', 0],
  ]) {
    const b = h('button', 'mem-chipbtn', { type: 'button' }, label);
    b.addEventListener('click', () => view.opts.onPreset(days));
    presets.append(b);
  }
  const dates = h(
    'div',
    'mem-f-dates',
    null,
    h('label', null, { for: 'mem-f-from' }, 'From'),
    from,
    h('label', null, { for: 'mem-f-to' }, 'To'),
    to,
  );
  return { from, to, content: [presets, dates] };
}

// Draws the facets anew for the values these notes have; returns the two date fields.
function build(view, body, notes) {
  for (const map of Object.values(view.refs)) map.clear();
  view.ids.clear();
  body.replaceChildren();
  const add = (key, title, content) => body.append(section(view, key, title, content));
  add(
    'kind',
    'Kind',
    KINDS.map((k) => valueRow(view, 'kind', k.key, k.label)),
  );
  add('namespace', 'Namespace', namespaceGroups(view, notes));
  add('owner', 'Owner', ownerRows(view, notes));
  add(
    'confidence',
    'Confidence',
    confidenceValues(notes).map((c) => valueRow(view, 'confidence', c.key, c.label)),
  );
  add(
    'status',
    'Status',
    STATUSES.map((s) => valueRow(view, 'status', s.key, s.label)),
  );
  add('task', 'Linked task', taskRows(view, notes));
  const dates = dateRange(view);
  add('date', 'Date range', dates.content);
  return dates;
}

// Which values there are (and each owner's mark): the facets are drawn anew when this changes.
function signature(notes) {
  const owners = [...new Set(notes.map((n) => n.owner))].sort();
  return (
    notes
      .map((n) => n.namespace + '|' + n.owner + '|' + (n.task || ''))
      .sort()
      .filter((x, i, a) => a.indexOf(x) === i)
      .join(';') +
    '#' +
    confidenceValues(notes)
      .map((c) => c.key)
      .join(';') +
    '#' +
    owners
      .map((o) => {
        const st = authorStyle(o);
        return o + ':' + st.shape.name + ':' + st.tone;
      })
      .join(';')
  );
}

// The ticks and counts: per facet, the notes that pass every other facet.
function paintChecks(refs, notes, f) {
  const tally = {};
  for (const k of SETS)
    tally[k] = countBy(
      notes.filter((n) => passes(n, f, k)),
      valueOf[k],
    );
  for (const [key, cb] of refs.checks) {
    const [facet] = key.split('\n');
    const values = refs.values.get(key);
    const on = values.filter((v) => f[facet].has(v)).length;
    cb.checked = on === values.length;
    cb.indeterminate = on > 0 && on < values.length;
    const c = values.reduce((sum, v) => sum + (tally[facet].get(v) || 0), 0);
    refs.counts.get(key).textContent = String(c);
    refs.rows.get(key).classList.toggle('is-zero', c === 0 && !on);
  }
}

// A group's tick, and each facet's count of chosen values in its title.
function paintTitles(refs, f) {
  for (const { all, list } of refs.groupBoxes.values()) {
    const on = list.filter((ns) => f.namespace.has(ns)).length;
    all.checked = on === list.length;
    all.indeterminate = on > 0 && on < list.length;
  }
  const say = (key, text) => {
    const el = refs.counts.get('sec:' + key);
    if (el) el.textContent = text;
  };
  for (const k of SETS) say(k, f[k].size ? String(f[k].size) : '');
  say('date', f.from || f.to ? '1' : '');
}

// The date fields, but for the one being typed in.
function paintDates(dates, f) {
  if (!dates) return;
  if (document.activeElement !== dates.from) dates.from.value = f.from;
  if (document.activeElement !== dates.to) dates.to.value = f.to;
}

/**
 * The filters panel.
 * @param {{ search?: Node, onClear: () => void, onToggle: (facet: string, value: string, on: boolean) => void,
 *   onToggleMany: (facet: string, values: string[], on: boolean) => void,
 *   onDates: (from: string, to: string) => void, onPreset: (days: number) => void }} opts
 */
export function createFacets(opts) {
  const root = h('nav', 'mem-facets', { 'aria-label': 'Filters' });
  const head = h('div', 'mem-f-head');
  const summary = h('p', 'mem-f-summary', { role: 'status' });
  // hidden from the start: the first update can come a frame after the panel is seen
  const clear = h('button', 'mem-link-btn', { type: 'button', hidden: true }, 'Clear all');
  clear.addEventListener('click', () => opts.onClear());
  head.append(h('h2', null, null, 'Filters'), summary, clear);
  const body = h('div', 'mem-f-body');
  // the head and the search stay; only the facets under them scroll
  root.append(h('div', 'mem-f-top', null, head, opts.search || ''), body);

  const view = {
    opts,
    // values: what each row chooses
    refs: { checks: new Map(), counts: new Map(), rows: new Map(), groupBoxes: new Map(), values: new Map() },
    ids: new Set(),
    openState: new Map(),
  };
  let sig = '';
  let dates = /** @type {{ from: HTMLInputElement, to: HTMLInputElement } | null} */ (null);

  // notes: every note; f: the filters
  function update(notes, f) {
    const s = signature(notes);
    if (s !== sig) {
      sig = s;
      dates = build(view, body, notes);
    }
    const active = /** @type {HTMLElement | null} */ (document.activeElement);
    paintChecks(view.refs, notes, f);
    paintTitles(view.refs, f);
    paintDates(dates, f);
    const shown = notes.filter((n) => passes(n, f)).length;
    // the bar says how many notes there are; here only what the filters leave of them
    summary.textContent = activeCount(f) ? `${shown} of ${plural(notes.length, 'note')} ${shown === 1 ? 'matches' : 'match'}` : '';
    clear.hidden = !activeCount(f);
    if (active && root.contains(active) && document.activeElement !== active) active.focus({ preventScroll: true });
    return shown;
  }

  return { root, update };
}

/**
 * The start date of "the last N days", the last of them today; empty for all days.
 * @param {number} days
 */
export function presetFrom(days) {
  return days ? new Date((todayNumber() - days + 1) * 86400000).toISOString().slice(0, 10) : '';
}
