// Usage (v3): the owner's real token use, read from agent-sys's usage ledger
// (which reads the bots' own transcripts). Tokens per day for 14 days stacked by
// bot, the week against the weekly budget with the marks of that week's alert
// levels (else 50, 75, 90 and 100 %) and of every level sent, the four kinds of
// tokens, tokens per finished task over time, and the top tasks and jobs, of
// the running week or a saved one. Every chart has the exact numbers on hover,
// and a table under it that holds the same numbers, but for the budget's gauge:
// its pins hold its marks' numbers.
// The budget counts input + cache write + output; cache reads are drawn (a
// switch adds them to the daily chart) but are not counted against the budget.
//
// Data: GET /api/v3/usage (how it bounds the running week is in
// docs/v3/REPORTS-API.md). Live mode shows what
// agent-sys answered and, where it did not answer, says so; it never makes a
// number up. Demo mode is labelled.

import { registerSection, onRefresh, answerOf } from '../../app/shell.js';
import { fetchJSON, follow, readResult } from '../../app/store.js';
import { prefs, asRecord } from '../../app/util.js';
import {
  el,
  card,
  note,
  emptyBlock,
  attachTip,
  weekDays,
  savedBounds,
  pageCharts,
  pageDrawing,
  keptGrid,
  showWaiting,
  saidWhy,
  unknownCard,
} from './ui.js';
import { usageWeeks, weekLabel, runningWeek, runningDays, rowsLost } from './week.js';
import { buildSeries, pastSeries, weekCard, dailyCard, pastBudget, pastDaysCard, pastWeekCard, missingWeekCard } from './spend.js';
import { kindsCard, finishedCard, tasksCard, jobsCard, botsCard, pastJobsCard, pastTasksCard } from './breakdown.js';

const ICON =
  '<svg class="icon" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M4.5 19.5v-5.5M10 19.5V6M15.5 19.5v-8.5M20.5 19.5H3.5"/><path d="M13 5.2 16 3l3.5 4"/></svg>';

const POLL_MS = 20000;
// How long the first drawing waits for the list of weeks, so that the week's
// card is drawn once, with its control: a slow report holds the numbers no longer.
const LIST_WAIT_MS = 100;
const WEEK_KEY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * What one bot or job used on one day, and the running week's budget, as
 * /api/v3/usage gives them (docs/v3/REPORTS-API.md).
 * @typedef {{ bot: string, kind?: string, day: string, input: number, cache_write: number, cache_read: number, output: number, calls: number }} Row
 * @typedef {{ week_start: string, week_end: string, week_used: number, weekly_tokens?: number | null,
 *   alerts_sent?: number[] | null, alert_marks?: number[] | null, brake?: boolean }} Quota
 * @typedef {{ mode?: string, error?: string, generated_at?: string, days: string[], rows?: Row[] | null,
 *   quota?: Quota | null, tasks?: TaskUsage[] | null, titles?: Record<string, string> | null, folders?: Record<string, string>,
 *   errors?: { quota?: string, tasks?: string, status?: string, usage?: string, jobs_week?: string },
 *   jobs_today?: ({ job: string } & Tokens)[], jobs_week?: JobsWeek | null, jobs_pending?: boolean }} UsageData
 * @typedef {{ input: number, cache_write: number, cache_read: number, output: number, calls: number }} Tokens
 * @typedef {{ jobs: ({ job: string, task: string, coordinator: string } & Tokens)[], rest: Tokens, as_of?: string }} JobsWeek
 * @typedef {ReportAnswer & { key: string }} Past
 */

/**
 * What the page knows and shows. chosen: the week shown, '' the running one;
 * listAnswer: the last answer of the list of weeks, list: the last good one;
 * past: the answer for the chosen week; signature: what the drawn answers read;
 * series: the running week's, of the last rows read, for a saved week's colours.
 * @typedef {{ data: UsageData | null, loadError: string, answer: import('../../app/shell.js').Failure | null, signature: string, includeCache: boolean, chosen: string,
 *   listAnswer: ReportAnswer | null, list: (ReportAnswer & { weeks: Week[] }) | null, past: Past | null, series?: import('./spend.js').Series[] }} View
 */

/**
 * What the cards of one drawing are built from. rows: those of the answer,
 * week: the days of the running week, weekRows: the rows of those days.
 * @typedef {{ view: View, charts: import('./ui.js').PageCharts, head: () => Node | null, draw: () => void,
 *   rows: Row[], week: string[], weekRows: Row[] }} Cards
 */

// With no agent system there is nothing to draw: said once, in place of the cards.
function showNotConnected(root) {
  root.dataset.state = 'off';
  root.append(el('div.v3o-grid', null, card({ children: [emptyBlock('Not connected')] })));
}

// The days of a saved week: those it spans, and those its rows name.
function pastDays(w, rows) {
  const days = weekDays(...savedBounds(w));
  for (const r of rows) if (!days.includes(r.day)) days.push(r.day);
  return days.sort();
}

// The tasks and beside them the jobs; with no card of jobs, or one that takes
// the width, the tasks take it too.
function besideJobs(tasks, jobs) {
  if (jobs && jobs.dataset.cols === '6') return [tasks(6), jobs];
  return jobs ? [tasks(12), jobs] : [tasks(12)];
}

// The same cards with the same drawing, from the saved week: no pace, nothing
// about now. A part nobody knows is said to be not known, never 0.
function pastCards(/** @type {Cards} */ cards) {
  const { view, charts } = cards;
  const answer = /** @type {Past} */ (view.past);
  const head = cards.head();
  const dates = () => weekLabel(view, view.chosen);
  const w = /** @type {Week} */ (answer.state === 'ok' ? answer.week : null);
  const u = /** @type {WeekUsage} */ (w && w.usage);
  if (!u) return [missingWeekCard(head, head ? '' : dates(), answer)];
  const rows = u.rows;
  const days = pastDays(w, rows || []);
  const { series, keyOf, classOf } = pastSeries(rows || [], view.series);
  return [
    pastWeekCard(head, head ? '' : dates(), pastBudget(cards, w, u)),
    pastDaysCard(cards, u, { days, series, keyOf }),
    rows ? kindsCard(charts, rows, null, 'that week') : unknownCard('v3u-kinds-card', 'The four kinds of tokens', 5),
    botsCard(charts, u, classOf),
    u.tasks
      ? finishedCard(charts, { tasks: u.tasks, days, cols: 12, when: 'that week' })
      : unknownCard('v3u-finished-card', 'Tokens per finished task', 12),
    ...besideJobs((cols) => pastTasksCard(charts, u, cols), pastJobsCard(charts, u)),
  ];
}

// The cards under the week and its days.
function belowCards(/** @type {Cards} */ cards) {
  const { view, charts, rows, weekRows } = cards;
  const data = /** @type {UsageData} */ (view.data);
  const { days } = data;
  return [
    rowsLost(data) ? unknownCard('v3u-kinds-card', 'The four kinds of tokens', 5) : kindsCard(charts, weekRows, rows, 'this week'),
    finishedCard(charts, {
      tasks: data.tasks || [],
      unread: !!data.errors?.tasks,
      days,
      cols: 7,
      when: 'over the last 14 days',
      weekStart: runningWeek(view)[0],
    }),
    ...besideJobs((cols) => tasksCard(cards, cols), jobsCard(cards)),
  ];
}

// On a page that showed none, the cards past the window's foot come in the next
// frame: nobody sees them come, and neither frame is a long one.
function bringRest(root, grid, more, current) {
  const foot = grid.getBoundingClientRect().bottom;
  if (!foot || foot < window.innerHeight) return more();
  root.dataset.state = 'loading'; // ready once every card is there
  // Once the first cards are on the screen: a frame's own callbacks run before it is drawn.
  requestAnimationFrame(() =>
    setTimeout(() => {
      if (current()) more();
    }),
  );
}

// The running week's cards, into the grid. shown: the grid they take the place of.
function runningCards(root, cards, { grid, shown, current }) {
  const { view, charts } = cards;
  if (!cards.rows.length && !rowsLost(/** @type {UsageData} */ (view.data))) {
    grid.append(card({ id: 'v3u-daily-card', title: 'Tokens per day', children: [emptyBlock('No usage in the last 14 days', '')] }));
    if (view.list) grid.prepend(weekCard(cards));
    charts.swap(shown, grid);
    return;
  }
  grid.append(weekCard(cards), dailyCard(cards));
  if (shown) grid.append(...belowCards(cards));
  charts.swap(shown, grid);
  if (shown) return;
  const more = () => {
    const first = charts.list;
    charts.list = [];
    grid.append(...belowCards(cards));
    charts.swap(null, grid);
    charts.list = [...first, ...charts.list];
    root.dataset.state = 'ready';
  };
  bringRest(root, grid, more, current);
}

// The cards of what is read, into the page. shown: the grid that stays, if any.
function paintCards(root, shown, of, current) {
  const { view } = of;
  const data = /** @type {UsageData} */ (view.data);
  root.dataset.state = 'ready';
  root.dataset.week = view.chosen;
  const rows = data.rows || [];
  const week = runningDays(view);
  const cards = { ...of, rows, week, weekRows: rows.filter((r) => week.includes(r.day)) };
  const grid = el('div.v3o-grid');
  // With no rows the card of the days says the error; a saved week has its own numbers.
  if (!shown) root.append(...(data.error && !rowsLost(data) ? [note(data.error, 'bad')] : []), grid);
  if (!view.chosen) return runningCards(root, cards, { grid, shown, current });
  grid.append(...pastCards(cards));
  cards.charts.swap(shown, grid);
}

/** Reads the numbers, and beside them the reports of the saved weeks. */
export async function readUsage(/** @type {View} */ view, weeks, update, draw) {
  weeks.read();
  try {
    const d = asRecord(await fetchJSON('/api/v3/usage'));
    const reading = weeks.under();
    if (!view.data && !view.listAnswer && reading) await Promise.race([reading.done, new Promise((r) => setTimeout(r, LIST_WAIT_MS))]);
    view.loadError = '';
    readResult('usage/data', d.error);
    view.data = d;
    // Kept while the ledger does not answer: names and colours, no numbers.
    if (!rowsLost(d)) view.series = buildSeries(d.rows || []).series;
    update();
  } catch (err) {
    view.loadError = String((err && err.message) || err);
    view.answer = answerOf(err, 'Usage could not be read');
    readResult('usage/data', view.loadError);
    if (!view.data) draw();
  }
}

function create(/** @type {SectionContext} */ ctx) {
  const root = el('div.v3o-page.v3u', { 'data-state': 'loading' });
  ctx.body.append(root);
  attachTip(root);
  const view = /** @type {View} */ ({
    data: null,
    loadError: '',
    answer: null,
    signature: '',
    includeCache: prefs.get('v3.usage.cache', false) === true,
    chosen: '',
    listAnswer: null,
    list: null,
    past: null,
  });
  const charts = pageCharts();
  let painted = 0; // counts the drawings: what an older one still owes is dropped
  const weeks = usageWeeks({ root, view, draw: () => drawing.draw(), update, changed: () => poll.changed() });
  const drawing = pageDrawing({
    ctx,
    root,
    waiting: () => !!(view.data && view.chosen && (!view.past || view.past.key !== view.chosen)),
    paint,
  });

  /** Whether what was read is shown in cards. */
  const holdsCards = (/** @type {any} */ data) => data && data.mode !== 'off' && (rowsLost(data) || (!data.error && data.rows?.length));

  function paint() {
    const mine = ++painted;
    const { data, loadError } = view;
    if (saidWhy(root, view)) return;
    const shown = keptGrid(root, holdsCards(data), charts);
    if (!data)
      return showWaiting(root, { error: loadError, answer: view.answer, reading: 'Reading the usage ledger…', retry: () => poll.reread() });
    if (data.mode === 'off') return showNotConnected(root);
    paintCards(root, shown, { view, charts, head: weeks.head, draw: drawing.draw }, () => mine === painted);
  }

  // Draws when what the page shows reads differently.
  function update() {
    const { data, includeCache, chosen, listAnswer, past } = view;
    if (!data) return;
    const sig = JSON.stringify([data, includeCache, chosen, listAnswer, past]).replace(/"generated_at":"[^"]*"/g, '');
    if (sig === view.signature) return;
    view.signature = sig;
    drawing.redraw();
  }

  const load = () => readUsage(view, weeks, update, drawing.draw);

  drawing.draw();
  const poll = follow('usage', load, POLL_MS, { eager: true });
  onRefresh('usage/data', poll.reread);
  return {
    // The address names the week: #/usage/2026-12-14.
    show(/** @type {string} */ sub) {
      weeks.close();
      weeks.pick(WEEK_KEY.test(sub || '') ? sub : '', false);
      poll.start();
      drawing.catchUp();
    },
    hide() {
      weeks.close();
      poll.stop();
    },
  };
}

registerSection({ id: 'usage', title: 'Usage', icon: ICON, order: 30, create });
