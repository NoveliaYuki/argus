// The failures card ("Failed workers"): worker deaths by cause class, as a bar
// chart, by cause and one by one, for the last 7 days or a saved week.

import { el, card, table, note, noneNote, chip, fmtPct, stateNote, chartBox } from '../usage/ui.js';
import { pastWeeksNote } from '../usage/picker.js';
import { hbars } from '../usage/charts.js';
import { taskLink, jobLink, timeCell, boxed, unavailable } from './cards.js';
import { causeWords, sharedCauseWords, wholeCauseWords, wholeSharedCauseWords, readable, CLASS_NAMES } from './words.js';
import { agedSince } from './health.js';

/** @typedef {import('./system.js').View} View */
/** @typedef {import('./system.js').Deaths} Deaths */

// The colour of each class's bar; any other has the last.
const COLOURS = { env: 's3', model: 's0', tool: 's2', grader: 's1' };

const CLASS_ORDER = ['env', 'model', 'tool', 'grader', 'other'];

// atLeast: the counts may be too low, which each number says.
function classChart(charts, by, window_, atLeast) {
  const at = (c) => (CLASS_ORDER.includes(c) ? CLASS_ORDER.indexOf(c) : CLASS_ORDER.length);
  const classes = Object.keys(by).sort((a, b) => at(a) - at(b) || a.localeCompare(b));
  const total = classes.reduce((n, c) => n + by[c], 0);
  const items = classes.map((c) => {
    const word = classWord(c);
    const cls = COLOURS[c] || 's5';
    const n = by[c];
    const many = n + (atLeast ? '+' : '');
    return {
      label: word,
      value: n,
      cls,
      text: many,
      tip: word + ' (' + c + ')\n' + many + ' failed ' + window_ + '\n' + fmtPct(total ? (n / total) * 100 : 0, 0) + ' of all',
    };
  });
  return chartBox(charts, 'v3s-deaths-chart', (w) =>
    hbars({
      width: w,
      items,
      rowH: 30,
      labelW: 110,
      max: Math.max(...items.map((i) => i.value), 3),
      label: 'Failed workers by cause',
    }),
  );
}

const classWord = (c) => CLASS_NAMES[c] || readable(c);
const classTone = (c) => (c === 'other' || c === 'unknown' ? 'muted' : 'bad');

// The tooltip of a cause: the whole of it, where the shown words leave some out.
const rest = (/** @type {string} */ shown, /** @type {string} */ whole) => (shown === whole ? null : whole);

// The cells of one cause.
function causeRow(open, c) {
  const key = c.class + '\n' + c.cause;
  return [
    chip(classTone(c.class), classWord(c.class)),
    el(
      'details.v3s-why',
      { 'data-cause': key, open: open.has(key) },
      el('summary', {
        text: sharedCauseWords(c.cause) || 'No cause recorded',
        title: rest(sharedCauseWords(c.cause), wholeSharedCauseWords(c.cause)),
      }),
      el('div.v3s-jobs', null, ...(c.jobs || []).map(jobLink), c.jobs ? null : 'Jobs not known'),
      c.example
        ? el('p.v3s-example', { text: causeWords(c.example), title: rest(causeWords(c.example), wholeCauseWords(c.example)) })
        : null,
    ),
    c.count == null ? '–' : String(c.count),
    timeCell(c.first),
    timeCell(c.last),
    c.repair_task ? taskLink(c.repair_task) : '–',
  ];
}

function causesTable(open, f) {
  return table(
    'Failures by cause',
    [
      { label: 'Class' },
      { label: 'Cause', cls: 'v3s-cause' },
      { label: 'Times', num: true },
      { label: 'First', cls: 'v3s-when' },
      { label: 'Last', cls: 'v3s-when' },
      { label: 'Repair' },
    ],
    f.causes.map((c) => causeRow(open, c)),
    {
      attrs: { class: 'v3o-table v3s-causes' },
      rowAttrs: (r) => ({ class: 'v3s-cause-row', 'data-class': r[0].textContent.replace(/^\S\s?/, '') }),
    },
  );
}

// A death's cause, cut at two lines until it is opened.
function causeCell(open, x) {
  if (!causeWords(x.cause)) return '–';
  return el('span.v3s-clamp', {
    text: causeWords(x.cause),
    'data-chart-tip': x.job + '\n' + wholeCauseWords(x.cause),
    tabindex: '0',
    role: 'button',
    'aria-expanded': String(open.has('death ' + x.job)),
  });
}

// report: the same deaths as the failure report names their classes.
function deathsTable(view, d, report) {
  const raw = new Map((report || []).map((x) => [x.job, x.cause_class]));
  const cls = (x) => raw.get(x.job) || x.cause_class;
  return table(
    'Failed workers of the last 7 days',
    [{ label: 'Ended' }, { label: 'Job' }, { label: 'Task' }, { label: 'Agent' }, { label: 'Class' }, { label: 'Cause', cls: 'v3s-cause' }],
    d.items.map((x) => [
      x.ended_at ? agedSince(view, x.ended_at, 'v3s-ago') : '–',
      el('span.v3o-mono', { text: x.job }),
      el('span.v3o-mono', { text: x.task }),
      x.agent,
      chip(classTone(cls(x)), classWord(cls(x))),
      causeCell(view.open, x),
    ]),
    { attrs: { class: 'v3o-table v3s-deaths-table' }, rowAttrs: (r) => ({ 'data-job': r[1].textContent }) },
  );
}

// The line over the list of each failure: how many it holds, of how many.
function eachWords(d, total) {
  const n = d.items.length;
  if (total != null && total > n) return n + ' of ' + total + ' failures';
  return n + (d.capped ? '+' : '') + (n === 1 ? ' failure' : ' failures');
}

// The causes left out, with the failures they hold where those can be told.
function notShown(f) {
  const known = f.total != null && f.causes && f.causes.every((c) => c.count != null);
  const rest = known ? f.total - f.causes.reduce((n, c) => n + c.count, 0) : 0;
  const many = f.causes_not_shown;
  return (
    many +
    (many === 1 ? ' more cause' : ' more causes') +
    (rest > 0 ? ' (' + rest + (rest === 1 ? ' failure)' : ' failures)') : '') +
    ' not shown'
  );
}

// The report's causes, or that there are none.
function causeParts(view, f, days) {
  if (f.total === 0)
    return [noneNote(view.chosen ? 'No worker died or failed in that week.' : 'No worker died or failed in the last ' + days + ' days.')];
  if (!f.causes) return [note('Causes not known', 'v3o-state')];
  return [el('h3.v3s-sub.v3s-part', { text: 'By cause' }), boxed(causesTable(view.open, f), f.causes.length > 6, 'v3s-scroll')];
}

// Under the causes each failure opens on demand: the causes say what each does.
function eachDeath(view, d, f) {
  const kids = [];
  if (d.partial) kids.push(note('Last 24 hours only', 'warn'));
  kids.push(
    el(
      'details.v3s-each',
      { 'data-cause': 'each', open: view.open.has('each') },
      el('summary', { text: eachWords(d, f.total) }),
      boxed(deathsTable(view, d, f.deaths), d.items.length > 8, 'v3s-tall'),
    ),
  );
  return kids;
}

// What the failure report holds. d: the deaths of the status answer.
function reportedParts({ view, charts }, d, f) {
  const kids = /** @type {Node[]} */ ([]);
  if (!f.by_class) kids.push(note('Counts not known', 'v3o-state'));
  else kids.push(classChart(charts, f.by_class, view.chosen ? 'in that week' : 'in ' + d.window_days + ' days', false));
  kids.push(...causeParts(view, f, d.window_days));
  if (f.causes_not_shown) kids.push(note(notShown(f)));
  if (!view.chosen && d.items.length) kids.push(...eachDeath(view, d, f));
  return { kids, total: f.total, atLeast: false };
}

// The deaths of the status answer as a chart and a list.
function listedDeaths({ view, charts }, d, atLeast) {
  const { errors } = /** @type {import('./system.js').SystemData} */ (view.data);
  if (errors.status && !d.items.length) return [unavailable('Not available from agent-sys', errors.status)];
  const kids = [classChart(charts, d.by_class, 'in ' + d.window_days + ' days', atLeast)];
  if (d.partial) kids.push(note('Last 24 hours only', 'warn'));
  if (!d.items.length) kids.push(noneNote('No worker died or failed in the last ' + d.window_days + ' days.'));
  else kids.push(boxed(deathsTable(view, d), d.items.length > 8, 'v3s-scroll'));
  return kids;
}

// Without the report: the listed deaths of the status answer.
function listedParts(cards, /** @type {Deaths} */ d) {
  const total = d.total != null ? d.total : Object.values(d.by_class).reduce((n, x) => n + x, 0);
  const atLeast = !!d.capped;
  const kids = listedDeaths(cards, d, atLeast);
  const answer = cards.view.failures;
  if (answer && answer.state !== 'ok' && answer.state !== 'unavailable') kids.push(stateNote('Failure report', answer));
  return { kids, total, atLeast };
}

// The failures of the chosen week, with what says why they are not there.
function weekFailures(/** @type {View} */ view) {
  const held = /** @type {import('./system.js').Past} */ (view.past);
  const f = held.state === 'ok' && held.week ? held.week.failures : null;
  const kids = /** @type {Node[]} */ ([]);
  if (held.state !== 'ok') kids.push(stateNote('That week', held));
  else if (!f) kids.push(note('Failures of that week are not known', 'v3o-state'));
  return { f, kids };
}

// The words beside the card's title: the days, and how many in all.
function subWords(chosen, d, f, { total, atLeast }) {
  const words = chosen ? [] : ['last ' + d.window_days + ' days'];
  if (f && f.total == null) words.push('total not known');
  else if (total) words.push(total + (atLeast ? '+' : '') + ' in all');
  return words.join(' · ') || null;
}

// The failures to show: the report's, the listed ones, or none of a past week.
function failureParts(cards, d, f) {
  if (f) return reportedParts(cards, d, f);
  if (cards.view.chosen) return { kids: [], total: null, atLeast: false };
  return listedParts(cards, d);
}

/**
 * The failures card.
 * @param {import('./system.js').Cards} cards
 */
export function deathsCard(cards) {
  const { view } = cards;
  const d = /** @type {import('./system.js').SystemData} */ (view.data).deaths;
  const report = view.failures && view.failures.state === 'ok' ? view.failures.failures : null;
  const week = view.chosen ? weekFailures(view) : { f: report, kids: [] };
  const shown = failureParts(cards, d, week.f);
  const kids = [...week.kids, ...shown.kids];
  const noList = view.chosen ? null : pastWeeksNote(view.listAnswer);
  if (noList) kids.push(noList);
  const sub = subWords(view.chosen, d, week.f, shown);
  return card({
    id: 'v3s-deaths',
    title: 'Failed workers',
    sub,
    cols: 12,
    actions: view.list && (report || view.chosen) ? cards.head() : null,
    children: kids,
  });
}
