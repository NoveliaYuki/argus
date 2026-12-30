// What a week used: its card against the budget and its tokens per day stacked
// by bot, for the running week and for a saved one.

import { prefs, when as stamp, localSpan } from '../../app/util.js';
import {
  el,
  card,
  table,
  note,
  chip,
  stateNote,
  fmtExact,
  fmtTokens,
  fmtPct,
  dayLabel,
  weekSpan,
  savedBounds,
  chartBox,
  unknownCard,
  emptyBlock,
} from './ui.js';
import { pastWeeksNote } from './picker.js';
import { stackedDays, gauge, seriesClass } from './charts.js';
import { runningWeek, budgeted, sum, rowsLost } from './week.js';

/**
 * How the name of a job's row begins ("worker:J-12").
 */
export const WORKER = 'worker:';
const OTHER = 'Other folders';
const WORKERS_CLS = 's4';
const workersSeries = () => ({ key: '__workers', label: 'Workers', cls: WORKERS_CLS });
// The workers: their folders summed into one row, and the agent-sys jobs.
const isWorker = (r) => r.kind === 'workers' || String(r.bot).startsWith(WORKER);

/** @typedef {{ key: string, label: string, cls: string }} Series */

/**
 * The series of the daily chart: five by name, the rest as one. The workers,
 * where there are any, have one of the five places and always the same colour;
 * the biggest bots have the others. "Other folders" is grey and takes no place,
 * where the rows say their kind.
 * @param {import('./usage.js').Row[]} rows
 * @returns {{ series: Series[], keyOf: (row: import('./usage.js').Row) => string }}
 */
export function buildSeries(rows) {
  const totals = new Map();
  let workers = false;
  for (const r of rows) {
    if (isWorker(r)) workers = true;
    else totals.set(r.bot, (totals.get(r.bot) || 0) + budgeted(r));
  }
  const other = new Set(rows.filter((r) => r.kind === 'other').map((r) => r.bot));
  const named = [...totals.entries()].filter(([k]) => !other.has(k)).sort((a, b) => b[1] - a[1]);
  const top = named.slice(0, workers ? 4 : 5).map(([k]) => k);
  const series = top.map((k, i) => ({ key: k, label: k, cls: k === OTHER ? 's5' : seriesClass(i) }));
  if (workers) series.push(workersSeries());
  if (named.length > top.length) series.push({ key: '__other', label: 'Other bots', cls: other.size ? 's6' : 's5' });
  for (const k of other) series.push({ key: k, label: k, cls: 's5' });
  const keyOf = (r) => (isWorker(r) ? '__workers' : other.has(r.bot) || top.includes(r.bot) ? r.bot : '__other');
  return { series, keyOf };
}

/**
 * The series of a past week, coloured as the live chart colours the same name:
 * "Other folders" is grey, the workers have their place and colour, the biggest
 * other names have a colour, the rest is one.
 * @param {NonNullable<WeekUsage['rows']>} rows
 * @param {Series[]} [live] the series of the running week, none where its rows were never read
 */
export function pastSeries(rows, live = []) {
  const totals = new Map();
  let workers = false;
  for (const r of rows) {
    if (r.kind === 'workers') workers = true;
    else totals.set(r.name, (totals.get(r.name) || 0) + budgeted(r));
  }
  const other = new Set(rows.filter((r) => r.kind === 'other').map((r) => r.name));
  const named = [...totals.entries()]
    .filter(([k]) => !other.has(k))
    .sort((a, b) => b[1] - a[1])
    .map(([k]) => k);
  const top = named.slice(0, workers ? 4 : 5);
  const free = (c) => !(workers && c === WORKERS_CLS);
  const colour = new Map(live.filter((s) => !s.key.startsWith('__') && free(s.cls)).map((s) => [s.key, s.cls]));
  const taken = new Set(top.map((k) => colour.get(k)).filter(Boolean));
  const spare = ['s0', 's1', 's2', 's3', 's4'].filter((c) => !taken.has(c) && free(c));
  const series = top.map((k) => ({ key: k, label: k, cls: colour.get(k) || spare.shift() || 's5' }));
  if (workers) series.push(workersSeries());
  if (named.length > top.length) series.push({ key: '__other', label: 'Other bots', cls: other.size ? 's6' : 's5' });
  for (const k of other) series.push({ key: k, label: k, cls: 's5' });
  // The colour of a top bot of that week.
  const classOf = (/** @type {{ name: string, kind?: string }} */ { name, kind }) =>
    kind === 'workers'
      ? WORKERS_CLS
      : kind === 'other' || other.has(name)
        ? 's5'
        : (series.find((s) => s.key === name) || series.find((s) => s.key === '__other') || {}).cls || colour.get(name) || 's5';
  const keyOf = (r) => (r.kind === 'workers' ? '__workers' : other.has(r.name) || top.includes(r.name) ? r.name : '__other');
  return { series, keyOf, classOf };
}

// The colour of a share of the budget, in percent.
const level = (pct) => (pct >= 90 ? 'bad' : pct >= 75 ? 'warn' : 'ok');

const bigNumber = (num, unit) =>
  el('div.v3u-big', null, el('span.v3u-big-num', { id: 'v3u-week-used', text: num }), el('span.v3u-big-unit', { text: unit }));

// The running week's numbers over its gauge, with a budget.
function budgetNumbers(used, budget, brake) {
  const ratio = (used / budget) * 100;
  return el(
    'div.v3u-bignums',
    null,
    bigNumber(fmtExact(used), ' of ' + fmtExact(budget) + ' tokens this week'),
    chip(level(ratio), fmtPct(ratio, 1) + ' of the budget'),
    el('span.v3u-left', { text: used <= budget ? fmtExact(budget - used) + ' left' : fmtExact(used - budget) + ' over' }),
    brake ? chip('bad', 'Usage brake on') : null,
  );
}

// The running week's number with no budget to hold it against: none is set, or
// the budget is not known; used is null where the tokens are not known either.
function plainNumbers(used, unread) {
  const number = used == null ? bigNumber('–', ' tokens not known') : bigNumber(fmtExact(used), ' tokens this week');
  return el('div.v3u-bignums', null, number, chip('muted', unread ? 'Budget not known' : 'No budget set'));
}

// What stands in the running week's card above its head's own line.
function weekParts({ view, charts, weekRows }) {
  const { quota: q, errors } = view.data;
  const summed = rowsLost(view.data) ? null : sum(weekRows, budgeted);
  const used = q ? q.week_used : summed;
  const budget = q && q.weekly_tokens;
  const kids = /** @type {Node[]} */ ([]);
  if (errors && errors.quota) kids.push(note('No budget state: ' + errors.quota, 'warn'));
  if (budget) {
    kids.push(budgetNumbers(used, budget, q?.brake));
    kids.push(
      chartBox(charts, 'v3u-gauge', (w) =>
        gauge({
          width: w,
          used,
          budget,
          alertsSent: q?.alerts_sent,
          alertMarks: q?.alert_marks,
          span: localSpan(...runningWeek(view)),
        }),
      ),
    );
  } else {
    kids.push(plainNumbers(used, !!errors?.quota));
  }
  return kids;
}

/**
 * The running week against the budget.
 * @param {import('./usage.js').Cards} cards
 */
export function weekCard(cards) {
  const { view } = cards;
  const kids = weekParts(cards);
  const noList = pastWeeksNote(view.listAnswer);
  if (noList) kids.push(noList);
  const head = cards.head();
  const out = card({
    id: 'v3u-week',
    title: 'This week against the budget',
    heading: head,
    sub: head ? null : weekSpan(...runningWeek(view)),
    cols: 12,
    children: kids,
  });
  if (!head) /** @type {HTMLElement} */ (out.querySelector('.v3o-card-sub')).title = localSpan(...runningWeek(view));
  return out;
}

// What stands after a past week's number where it had a budget.
function againstBudget(u, used, budget) {
  const out = [];
  const pct = u.percent;
  if (pct != null) out.push(chip(level(pct), fmtPct(pct, 1) + ' of the budget'));
  out.push(
    el('span.v3u-left', {
      id: 'v3u-reached',
      text: u.reached_100_at ? '100 % reached ' + stamp(u.reached_100_at) : '100 % not reached',
    }),
  );
  if (used != null && used > budget) out.push(el('span.v3u-left', { text: fmtExact(used - budget) + ' over' }));
  // The gauge's pins say which alerts were sent; in words only without it.
  if (u.alerts_sent && used == null)
    out.push(
      el('span.v3u-left', {
        id: 'v3u-alerts',
        text: u.alerts_sent.length ? 'Alerts sent: ' + u.alerts_sent.join(', ') + ' %' : 'No alert sent',
      }),
    );
  return out;
}

/**
 * What a past week's card against the budget holds.
 * @param {import('./usage.js').Cards} cards
 * @param {Week} w
 * @param {WeekUsage} u its usage
 * @returns {Node[]}
 */
export function pastBudget({ charts }, w, u) {
  const used = u.week_used;
  const budget = u.budget_state === 'set' ? u.weekly_tokens : null;
  const big = el(
    'div.v3u-bignums',
    null,
    bigNumber(
      used == null ? '–' : fmtExact(used),
      used == null ? ' tokens not known' : (budget ? ' of ' + fmtExact(budget) : '') + ' tokens in that week',
    ),
  );
  const kids = /** @type {Node[]} */ ([big]);
  if (!budget) big.append(chip('muted', u.budget_state === 'none' ? 'No budget set' : 'Budget not known'));
  else big.append(...againstBudget(u, used, budget));
  if (u.complete === false) big.append(chip('muted', 'partial'));
  if (budget && used != null) {
    kids.push(
      chartBox(charts, 'v3u-gauge', (width) =>
        gauge({
          width,
          used,
          budget,
          alertsSent: u.alerts_sent,
          alertMarks: u.alert_marks,
          span: localSpan(...savedBounds(w)),
          past: true,
        }),
      ),
    );
  }
  return kids;
}

// The switch that adds the cache reads to the tokens per day.
function cacheSwitch({ view, draw }) {
  const toggle = /** @type {HTMLInputElement} */ (el('input', { type: 'checkbox', id: 'v3u-cache-toggle' }));
  toggle.checked = view.includeCache;
  toggle.addEventListener('change', () => {
    view.includeCache = toggle.checked;
    prefs.set('v3.usage.cache', view.includeCache);
    draw();
  });
  return el('label.v3o-switch', null, toggle, ' Include cache reads');
}

// value(day, series key): the tokens of that day's part of a bar.
function dayValues(rows, keyOf, includeCache) {
  const cell = new Map();
  for (const r of rows) {
    const k = r.day + '|' + keyOf(r);
    cell.set(k, (cell.get(k) || 0) + budgeted(r) + (includeCache ? r.cache_read : 0));
  }
  return (d, k) => cell.get(d + '|' + k) || 0;
}

function legendOf(series, folderOf, pace) {
  const legend = el(
    'ul.v3u-legend',
    { 'aria-label': 'Series' },
    ...series.map((s) => el('li', { title: folderOf(s.key) }, el('i', { class: 'v3u-sw ' + s.cls, 'aria-hidden': 'true' }), s.label)),
  );
  if (pace)
    legend.append(
      el(
        'li.v3u-pace-label',
        null,
        el('i.v3u-sw-pace', { 'aria-hidden': 'true' }),
        'even pace of the budget: ' + fmtTokens(pace) + ' a day',
      ),
    );
  return legend;
}

// The table under the chart, the same numbers. A day nothing is known about
// (unseen) is "–", as is the total of days that are all unseen.
function dayTable({ days, series, value, folderOf, unseen, total }) {
  const exactOf = (d, n) => (unseen?.has(d) ? '–' : fmtExact(n));
  /** @type {import('./ui.js').Column[]} */
  const cols = [{ label: 'Day' }, ...series.map((s) => ({ label: s.label, num: true })), { label: 'Total', num: true }];
  const colTotals = series.map((s) => sum(days, (d) => value(d, s.key)));
  cols.forEach((c, i) => {
    if (i && series[i - 1]) c.title = folderOf(series[i - 1].key);
  });
  const lines = [...days].reverse().map((d) => [
    dayLabel(d),
    ...series.map((s) => exactOf(d, value(d, s.key))),
    exactOf(
      d,
      sum(series, (s) => value(d, s.key)),
    ),
  ]);
  const known = !unseen || unseen.size < days.length;
  return table('Tokens per day by bot', cols, lines, {
    rowAttrs: (r) => ({ 'data-day': days[days.length - 1 - lines.indexOf(r)] }),
    foot: [total, ...[...colTotals, sum(colTotals, (n) => n)].map((n) => (known ? fmtExact(n) : '–'))],
  });
}

// The card of the tokens per day: the legend, the chart and its table.
function daysCard(cards, of) {
  const { days, series, value, weekFrom, pace, unseen, sub, label } = of;
  const { view, charts } = cards;
  const actions = cacheSwitch(cards);
  const legend = legendOf(series, of.folderOf, pace);
  const host = chartBox(charts, 'v3u-daily', (w) =>
    stackedDays({
      width: w,
      height: w > 1500 ? 374 : 324,
      days,
      series,
      value,
      weekFrom,
      pace,
      unseen,
      unit: view.includeCache ? 'tokens (cache reads included)' : 'tokens',
      label,
    }),
  );
  return card({
    id: 'v3u-daily-card',
    title: 'Tokens per day',
    sub,
    cols: 12,
    actions,
    children: [legend, host, dayTable(of)],
  });
}

/**
 * The tokens per day of the last 14 days, the running week marked.
 * @param {import('./usage.js').Cards} cards
 */
export function dailyCard(cards) {
  const { view, rows, week } = cards;
  const data = /** @type {import('./usage.js').UsageData} */ (view.data);
  if (rowsLost(data))
    return card({ id: 'v3u-daily-card', title: 'Tokens per day', cols: 12, children: [emptyBlock('No numbers', data.error)] });
  const { days, quota: q, folders = {} } = data;
  const { series, keyOf } = buildSeries(rows);
  const budget = q && q.weekly_tokens;
  return daysCard(cards, {
    days,
    series,
    value: dayValues(rows, keyOf, view.includeCache),
    folderOf: (key) => (Object.prototype.hasOwnProperty.call(folders, key) ? folders[key] : null),
    weekFrom: week.length ? days.indexOf(week[0]) : null,
    pace: !view.includeCache && budget ? budget / 7 : null,
    total: '14 days',
    sub: 'last 14 days',
    label: 'Tokens per day for 14 days, stacked by bot',
  });
}

/**
 * The tokens per day of a past week.
 * @param {import('./usage.js').Cards} cards
 * @param {WeekUsage} u the week's usage
 * @param {{ days: string[], series: Series[], keyOf: (row: any) => string }} of
 */
export function pastDaysCard(cards, u, { days, series, keyOf }) {
  const { rows } = u;
  if (!rows) return unknownCard('v3u-daily-card', 'Tokens per day', 12);
  // A week only partly on disk: before its first record a day is not 0.
  const first = rows.reduce((a, r) => (!a || r.day < a ? r.day : a), '');
  const unseen = new Set(u.complete === false ? days.filter((d) => !first || d < first) : []);
  return daysCard(cards, {
    days,
    series,
    value: dayValues(rows, keyOf, cards.view.includeCache),
    folderOf: () => null,
    weekFrom: null,
    pace: null,
    unseen,
    total: 'Week',
    sub: null,
    label: 'Tokens per day of the week, stacked by bot',
  });
}

/**
 * A past week's card against the budget, or what stands there instead.
 * @param {Node | null} head the week control
 * @param {string} dates said where there is no control
 * @param {Node[]} kids
 */
export function pastWeekCard(head, dates, kids) {
  return card({
    id: 'v3u-week',
    title: 'The week against the budget',
    heading: head,
    sub: head ? null : dates,
    cols: 12,
    children: kids,
  });
}

/**
 * The card of a past week that has no numbers to show.
 * @param {Node | null} head
 * @param {string} dates
 * @param {import('./usage.js').Past} answer
 */
export function missingWeekCard(head, dates, answer) {
  const why = answer.state === 'ok' && answer.week ? note('Usage of that week is not known', 'v3o-state') : stateNote('That week', answer);
  return pastWeekCard(head, dates, [why]);
}
