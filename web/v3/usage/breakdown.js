// Where the tokens went: the four kinds, the tokens per finished task, and the
// ranked tasks, jobs and bots, of the running week and of a saved one.

import { fullWhen, countedDay, when, moreJobs } from '../../app/util.js';
import { el, card, table, note, emptyBlock, fmtExact, fmtTokens, fmtPct, dayLabel, chartBox, unknownCard } from './ui.js';
import { hbars, dots } from './charts.js';
import { WORKER } from './spend.js';
import { budgeted, sum, rowsLost } from './week.js';
import { taskLink, jobLink } from '../system/cards.js';
import { pipe, findTask, findStep } from '../data.js';

const KINDS = ['input', 'cache_write', 'cache_read', 'output', 'calls'];

const kindsOf = (rows) => ({
  input: sum(rows, (r) => r.input),
  cache_write: sum(rows, (r) => r.cache_write),
  cache_read: sum(rows, (r) => r.cache_read),
  output: sum(rows, (r) => r.output),
  calls: sum(rows, (r) => r.calls),
});

const allFour = (k) => k.input + k.cache_write + k.cache_read + k.output;

// The bars of the four kinds, each with its tooltip.
function kindItems(k, all, when) {
  const items = [
    { key: 'input', label: 'Input', value: k.input, cls: 's0', counted: true },
    { key: 'cache_write', label: 'Cache write', value: k.cache_write, cls: 's1', counted: true },
    { key: 'output', label: 'Output', value: k.output, cls: 's2', counted: true },
    { key: 'cache_read', label: 'Cache read', value: k.cache_read, cls: 's5', counted: false, hatch: true },
  ];
  return items.map((it) => ({
    ...it,
    tip:
      it.label +
      ' · ' +
      when +
      '\n' +
      fmtExact(it.value) +
      ' tokens\n' +
      fmtPct(all ? (it.value / all) * 100 : 0, 1) +
      ' of all four kinds\n' +
      (it.counted ? 'counts against the budget' : 'not counted against the budget'),
  }));
}

/**
 * The four kinds of tokens of the given rows.
 * @param {import('./ui.js').PageCharts} charts
 * @param {Parameters<typeof kindsOf>[0]} weekRows
 * @param {Parameters<typeof kindsOf>[0] | null} all14 the 14 days they are part of, shown beside them
 * @param {string} when the words for the time of the rows
 */
export function kindsCard(charts, weekRows, all14, when) {
  const k = kindsOf(weekRows);
  const k14 = all14 && kindsOf(all14);
  const all = allFour(k);
  const items = kindItems(k, all, when);
  const host = chartBox(charts, 'v3u-kinds', (w) => hbars({ width: w, items, rowH: 34, label: 'The four kinds of tokens ' + when }));
  const longer = (cell) => (k14 ? [cell] : []);
  const tbl = table(
    'Tokens by kind',
    [
      { label: 'Kind' },
      { label: k14 ? 'This week' : 'Week', num: true },
      { label: 'Share', num: true },
      ...longer({ label: '14 days', num: true }),
      { label: 'Budget' },
    ],
    items.map((it) => [
      it.label,
      fmtExact(it.value),
      fmtPct(all ? (it.value / all) * 100 : 0, 1),
      ...longer(k14 && fmtExact(k14[it.key])),
      it.counted ? 'counted' : 'not counted',
    ]),
    {
      rowAttrs: (r) => ({ 'data-kind': r[0] }),
      foot: ['All four', fmtExact(all), '100 %', ...longer(k14 && fmtExact(allFour(k14))), ''],
    },
  );
  return card({ id: 'v3u-kinds-card', title: 'The four kinds of tokens', sub: when, cols: 5, children: [host, tbl] });
}

const finishedPoint = (t) => ({
  t: t.t,
  v: t.v,
  id: t.task,
  tip:
    t.task +
    ' · ' +
    dayLabel(/** @type {string} */ (countedDay(t.done_at))) +
    '\nfinished ' +
    fullWhen(t.done_at) +
    '\n' +
    fmtExact(t.v) +
    ' tokens (input + cache write + output)\n' +
    fmtExact(t.calls) +
    ' calls',
});

// This week's average beside the week before, where both have finished tasks.
function weekAverages(fin, weekStart) {
  const half = (xs) => (xs.length ? sum(xs, (t) => t.v) / xs.length : null);
  const cut = weekStart ? Date.parse(weekStart) : NaN;
  const a = half(fin.filter((t) => t.t >= cut)),
    b = half(fin.filter((t) => t.t < cut && t.t >= cut - 7 * 86400000));
  if (a == null || b == null) return null;
  return note(
    'Average this week ' +
      fmtTokens(a) +
      ', the week before ' +
      fmtTokens(b) +
      ' (' +
      (a <= b ? '' : '+') +
      Math.round((a / b - 1) * 100) +
      ' %).',
  );
}

function finishedTable(fin) {
  return table(
    'Finished tasks and their tokens',
    [{ label: 'Task' }, { label: 'Finished' }, { label: 'Tokens', num: true }, { label: 'Calls', num: true }],
    [...fin]
      .sort((x, y) => y.t - x.t)
      .map((t) => [
        taskLink(t.task),
        el('span', { title: fullWhen(t.done_at), text: dayLabel(/** @type {string} */ (countedDay(t.done_at))) }),
        fmtExact(t.v),
        fmtExact(t.calls),
      ]),
    { tall: true, rowAttrs: (r) => ({ 'data-task': r[0].textContent }) },
  );
}

// The finished tasks over time, the two weeks' averages and the table.
function finishedParts(charts, fin, days, weekStart) {
  const points = fin.map(finishedPoint);
  const from = Date.parse(days[0] + 'T00:00:00Z'),
    to = Date.parse(days[days.length - 1] + 'T23:59:59Z');
  const host = chartBox(charts, 'v3u-finished', (w) =>
    dots({ width: w, points, from, to, days, label: 'Tokens per finished task over time' }),
  );
  return [host, weekAverages(fin, weekStart), finishedTable(fin)];
}

/**
 * The tokens of each task finished within the days.
 * @param {import('./ui.js').PageCharts} charts
 * @param {{ tasks: TaskUsage[], days: string[], cols: number, when: string, weekStart?: string, unread?: boolean }} of
 *   weekStart: when "this week" began, to compare it with the week before;
 *   unread: the tasks were not read, so none is not known.
 */
export function finishedCard(charts, { tasks, days, cols, when, weekStart, unread }) {
  const fin = tasks
    .filter((t) => t.done_at && days.includes(/** @type {string} */ (countedDay(t.done_at))))
    .map((t) => ({ ...t, t: Date.parse(/** @type {string} */ (t.done_at)), v: budgeted(t) }));
  const none = emptyBlock(unread ? 'The finished tasks could not be read' : 'No finished tasks yet');
  const kids = fin.length ? finishedParts(charts, fin, days, weekStart) : [none];
  return card({ id: 'v3u-finished-card', title: 'Tokens per finished task', sub: when, cols, children: kids });
}

// Those that counted tokens, the most first, each with its counted sum as b.
const ranked = (list) =>
  list
    .map((t) => ({ ...t, b: budgeted(t) }))
    .filter((t) => t.b > 0)
    .sort((a, b) => b.b - a.b);

const topTip = (name, t) =>
  name +
  '\n' +
  fmtExact(t.b) +
  ' tokens (input + cache write + output)\ninput ' +
  fmtExact(t.input) +
  ', cache write ' +
  fmtExact(t.cache_write) +
  ', output ' +
  fmtExact(t.output) +
  '\ncache read ' +
  fmtExact(t.cache_read) +
  ' (not counted)';

// A link's tooltip: the task's title as the page's own answer says it, else as the Agents page has read it.
const taskTitle = (id, titles) => titles?.[id] || findTask(pipe.data, id)?.task.title;
const jobTitle = (id) => findStep(pipe.data, id)?.task.title;

function topTable(title, kindWord, top, cellOf) {
  return table(
    title,
    [
      { label: kindWord },
      { label: 'Input', num: true },
      { label: 'Cache write', num: true },
      { label: 'Output', num: true },
      { label: 'Cache read', num: true },
      { label: 'Calls', num: true },
      { label: 'Counted', num: true },
    ],
    top.map((t) => [
      cellOf(t),
      fmtExact(t.input),
      fmtExact(t.cache_write),
      fmtExact(t.output),
      fmtExact(t.cache_read),
      fmtExact(t.calls),
      fmtExact(t.b),
    ]),
    { rowAttrs: (r) => ({ 'data-name': r[0].textContent }) },
  );
}

// The eight that used the most, with their kinds: top tasks and top jobs.
function topCard(charts, { id, title, sub, list, nameOf, cellOf, emptyText = '', kindWord, cols = 6 }) {
  if (!list.length) return card({ id: id + '-card', title, sub, cols, children: [emptyBlock('Nothing to rank', emptyText)] });
  const top = list.slice(0, 8);
  const items = top.map((t) => ({ label: nameOf(t), value: t.b, cls: 's0', tip: topTip(nameOf(t), t) }));
  const host = chartBox(charts, id, (w) => hbars({ width: w, items, label: title }));
  return card({
    id: id + '-card',
    title,
    sub: sub + (list.length > 8 ? ' · top 8 of ' + list.length : ''),
    cols,
    children: [host, topTable(title, kindWord, top, cellOf)],
  });
}

const topTasks = (charts, tasks, { sub, emptyText, cols, titles = {} }) =>
  topCard(charts, {
    cols,
    id: 'v3u-tasks',
    title: 'Top tasks by tokens',
    sub,
    list: ranked(tasks),
    nameOf: (t) => t.task,
    cellOf: (t) => taskLink(t.task, taskTitle(t.task, titles)),
    emptyText,
    kindWord: 'Task',
  });

/**
 * The top tasks of the last 14 days.
 * @param {import('./usage.js').Cards} cards
 * @param {number} cols
 */
export function tasksCard({ view, charts }, cols) {
  const { tasks, titles, errors } = /** @type {import('./usage.js').UsageData} */ (view.data);
  const empty =
    errors && errors.tasks ? 'agent-sys did not answer for tasks: ' + errors.tasks : 'No tokens are attributed to a task in these days.';
  return topTasks(charts, tasks || [], { sub: 'last 14 days', emptyText: empty, cols, titles: titles || {} });
}

// Why today's jobs cannot be told, "" where agent-sys said what it has.
function jobsUnknown(errors) {
  if (errors && errors.status) return 'agent-sys did not answer for today’s jobs: ' + errors.status;
  if (errors && errors.usage) return 'agent-sys could not read today’s usage: ' + errors.usage;
  return '';
}

// How many of one coordinator's jobs have a row of their own; the rest of them
// share one, so that the rows still add up.
const JOB_ROWS = 40;

const COLUMNS = ['Input', 'Cache write', 'Output', 'Cache read', 'Calls', 'Counted'];

const numberCells = (k) => [
  fmtExact(k.input),
  fmtExact(k.cache_write),
  fmtExact(k.output),
  fmtExact(k.cache_read),
  fmtExact(k.calls),
  fmtExact(budgeted(k)),
];

const jobsWord = (n) => n + (n === 1 ? ' job' : ' jobs');

// The jobs of each coordinator, both the most counted first. jobs come so.
function byCoordinator(jobs) {
  const by = new Map();
  for (const j of jobs) by.set(j.coordinator, [...(by.get(j.coordinator) || []), j]);
  return [...by]
    .map(([name, list]) => ({ name: name || 'Coordinator not known', list, total: kindsOf(list) }))
    .sort((a, b) => budgeted(b.total) - budgeted(a.total));
}

// A job and the task it worked on.
function jobCell(j, titles) {
  const title = (j.task && taskTitle(j.task, titles)) || jobTitle(j.job);
  const task = j.task ? [' · ', taskLink(j.task, title)] : [];
  return el('span.v3u-job', null, jobLink(j.job, title), ...task);
}

// One coordinator's row, holding what its jobs add up to, then those jobs.
function coordinatorRows({ name, list, total }, titles) {
  const named = list.length > JOB_ROWS + 1 ? list.slice(0, JOB_ROWS) : list;
  const out = [
    {
      attrs: { class: 'v3u-group', 'data-coordinator': name },
      cells: [name + ' · ' + jobsWord(list.length), ...numberCells(total)],
    },
    ...named.map((j) => ({
      attrs: { 'data-job': j.job },
      cells: [jobCell(j, titles), ...numberCells(j)],
    })),
  ];
  const more = list.slice(named.length);
  if (more.length)
    out.push({
      attrs: { 'data-more': name },
      cells: [el('span.v3u-job', { text: moreJobs(more.length) }), ...numberCells(kindsOf(more))],
    });
  return out;
}

// The week's jobs under their coordinators, and what no job holds.
function weekJobsTable(title, jobs, rest, titles) {
  const lines = byCoordinator(jobs).flatMap((c) => coordinatorRows(c, titles));
  if (allFour(rest) || rest.calls)
    lines.push({ attrs: { class: 'v3u-group', 'data-rest': '' }, cells: ['Not from a job', ...numberCells(rest)] });
  const attrs = new Map(lines.map((l) => [l.cells, l.attrs]));
  return table(
    title,
    [{ label: 'Job' }, ...COLUMNS.map((label) => ({ label, num: true }))],
    lines.map((l) => l.cells),
    { tall: true, rowAttrs: (r) => attrs.get(r) },
  );
}

// The running week by job: the biggest drawn, all of them listed. Its table of
// weekly sums does not fit half a row, so the card takes the width. as_of: of
// when a list is that was kept from before a report that failed.
function weekJobsCard(charts, /** @type {import('./usage.js').JobsWeek} */ { jobs, rest, as_of }, titles) {
  const title = 'Top jobs by tokens';
  const list = ranked(jobs);
  const asOf = as_of ? ' · as of ' + when(as_of) : '';
  const card_ = (sub, children) => card({ id: 'v3u-jobs-card', title, sub: sub + asOf, cols: 12, children });
  if (!jobs.length && !allFour(rest)) return card_('this week', [emptyBlock('Nothing to rank', 'No tokens were used this week yet.')]);
  const items = list.slice(0, 8).map((j) => ({
    label: j.job,
    value: j.b,
    cls: 's0',
    tip: topTip(j.job + (j.task ? ' · ' + j.task : '') + (j.coordinator ? ' · ' + j.coordinator : ''), j),
  }));
  const host = items.length ? chartBox(charts, 'v3u-jobs', (width) => hbars({ width, items, label: title })) : null;
  const sub = 'this week, by coordinator' + (list.length > 8 ? ' · top 8 of ' + list.length + ' drawn' : '');
  return card_(sub, [host, weekJobsTable(title, jobs, rest, titles)]);
}

// With an agent-sys that has no report by job: the top jobs of the last 14 days
// where the rows name jobs, else of today.
function topJobsCard({ view, charts, rows }) {
  const data = /** @type {import('./usage.js').UsageData} */ (view.data);
  const { jobs_today, errors } = data;
  const by = new Map();
  for (const r of rows) {
    if (!r.bot.startsWith(WORKER)) continue;
    const j = by.get(r.bot) || { job: r.bot.slice(WORKER.length), input: 0, cache_write: 0, cache_read: 0, output: 0, calls: 0 };
    for (const k of KINDS) j[k] += r[k];
    by.set(r.bot, j);
  }
  let list = ranked([...by.values()]);
  let sub = 'last 14 days';
  if (!list.length) {
    list = ranked(jobs_today || []);
    sub = 'today';
  }
  const emptyText = jobsUnknown(errors);
  // With today's none, the jobs of the days before are in the rows that did not come.
  if (!list.length && !emptyText) return rowsLost(data) ? unknownCard('v3u-jobs-card', 'Top jobs by tokens', 6) : null;
  return topCard(charts, {
    id: 'v3u-jobs',
    title: 'Top jobs by tokens',
    sub,
    list,
    nameOf: (j) => j.job,
    cellOf: (j) => jobLink(j.job, jobTitle(j.job)),
    emptyText,
    kindWord: 'Job',
  });
}

/**
 * The jobs: of the running week under their coordinators, where agent-sys has
 * that report, else the top jobs it can tell. No card where it knows of none,
 * nor while the report is being read; where the jobs cannot be told, it says
 * why.
 * @param {import('./usage.js').Cards} cards
 */
export function jobsCard(cards) {
  const { jobs_week, jobs_pending, titles, errors } = /** @type {import('./usage.js').UsageData} */ (cards.view.data);
  if (jobs_week) return weekJobsCard(cards.charts, jobs_week, titles);
  // The week's jobs follow by themselves: today's do not stand in meanwhile.
  if (jobs_pending) return null;
  if (!errors || !errors.jobs_week) return topJobsCard(cards);
  const why = emptyBlock('Nothing to rank', 'agent-sys did not answer for this week’s jobs: ' + errors.jobs_week);
  return card({ id: 'v3u-jobs-card', title: 'Top jobs by tokens', sub: 'this week', cols: 6, children: [why] });
}

/**
 * The bots that used the most in a past week.
 * @param {import('./ui.js').PageCharts} charts
 * @param {WeekUsage} u the week's usage
 * @param {(bot: { name: string, kind?: string }) => string} classOf the colour of a bot
 */
export function botsCard(charts, u, classOf) {
  if (!u.top_bots) return unknownCard('v3u-bots-card', 'Top bots by tokens', 7);
  const list = u.top_bots.map((b) => ({ name: b.name, v: b.tokens, cls: classOf(b) }));
  if (u.other_bots_tokens) list.push({ name: 'Other bots', v: u.other_bots_tokens, cls: 's6' });
  if (!list.length) return card({ id: 'v3u-bots-card', title: 'Top bots by tokens', cols: 7, children: [emptyBlock('Nothing to rank')] });
  const host = chartBox(charts, 'v3u-bots', (width) =>
    hbars({
      width,
      label: 'Top bots by tokens',
      items: list.map((b) => ({
        label: b.name,
        value: b.v || 0,
        cls: b.cls,
        text: b.v == null ? '–' : null,
        tip: b.name + '\n' + fmtExact(b.v) + ' tokens (input + cache write + output)',
      })),
    }),
  );
  return card({
    id: 'v3u-bots-card',
    title: 'Top bots by tokens',
    cols: 7,
    children: [
      host,
      table(
        'Top bots by tokens',
        [{ label: 'Bot' }, { label: 'Counted', num: true }],
        list.map((b) => [b.name, fmtExact(b.v)]),
        { rowAttrs: (r) => ({ 'data-name': r[0] }) },
      ),
    ],
  });
}

/**
 * The top jobs of a past week. No card where the week ranks none.
 * @param {import('./ui.js').PageCharts} charts
 * @param {WeekUsage} u the week's usage
 */
export function pastJobsCard(charts, u) {
  const title = 'Top jobs by tokens';
  if (!u.top_jobs) return unknownCard('v3u-jobs-card', title, 6);
  if (!u.top_jobs.length) return null;
  const jobs = u.top_jobs;
  const host = chartBox(charts, 'v3u-jobs', (width) =>
    hbars({
      width,
      label: title,
      items: jobs.slice(0, 8).map((j) => ({
        label: j.job,
        value: j.tokens || 0,
        cls: 's0',
        text: j.tokens == null ? '–' : null,
        tip: j.job + ' · ' + j.task + '\n' + fmtExact(j.tokens) + ' tokens (input + cache write + output)',
      })),
    }),
  );
  return card({
    id: 'v3u-jobs-card',
    title,
    cols: 6,
    children: [
      host,
      table(
        title,
        [{ label: 'Job' }, { label: 'Task' }, { label: 'Counted', num: true }],
        jobs.slice(0, 8).map((j) => {
          const title = (j.task && taskTitle(j.task)) || jobTitle(j.job);
          return [jobLink(j.job, title), j.task ? taskLink(j.task, title) : '', fmtExact(j.tokens)];
        }),
        { rowAttrs: (r) => ({ 'data-name': r[0].textContent }) },
      ),
    ],
  });
}

/**
 * The top tasks of a past week: with their kinds where the week kept them, else
 * only what each counted.
 * @param {import('./ui.js').PageCharts} charts
 * @param {WeekUsage} u the week's usage
 * @param {number} cols
 */
export function pastTasksCard(charts, u, cols) {
  if (u.tasks) {
    // Only the week's ranking has titles; its tasks have the numbers.
    const titles = Object.fromEntries((u.top_tasks || []).map((t) => [t.task, t.title]));
    const emptyText = 'No tokens are attributed to a task in that week.';
    return topTasks(charts, u.tasks, { sub: 'that week', emptyText, cols, titles });
  }
  if (!u.top_tasks) return unknownCard('v3u-tasks-card', 'Top tasks by tokens', cols);
  return card({
    id: 'v3u-tasks-card',
    title: 'Top tasks by tokens',
    cols,
    children: [
      table(
        'Top tasks by tokens',
        [{ label: 'Task' }, { label: 'Counted', num: true }],
        u.top_tasks.map((t) => [taskLink(t.task, t.title || taskTitle(t.task)), fmtExact(t.tokens)]),
        { rowAttrs: (r) => ({ 'data-name': r[0].textContent }) },
      ),
    ],
  });
}
