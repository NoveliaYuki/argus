// The weeks of the Usage page: which one is shown (the running one, as the
// budget has it, or a saved one), the control that picks it, and the reading of
// the reports of the saved weeks. Also how the tokens of the ledger's rows are
// counted and added up.

import { createWeeks } from '../data.js';
import { localSpan } from '../../app/util.js';
import { fmtTokens, fmtPct, now, weekDays, weekSpan, savedSpan, savedBounds } from './ui.js';
import { weekControl, weekPicker, reportReading, takeWeekList } from './picker.js';

/** @typedef {import('./usage.js').View} View */

const WEEK_MS = 7 * 86400000;

/**
 * The tokens that count against the budget: input, cache write and output.
 * @param {{ input?: number, cache_write?: number, output?: number }} t
 */
export const budgeted = (t) => (t.input || 0) + (t.cache_write || 0) + (t.output || 0);

/**
 * Whether the ledger's rows are not known: it did not answer and none are held.
 * @param {import('./usage.js').UsageData} data
 */
export const rowsLost = (data) => !!data.error && !(data.rows || []).length;

/**
 * f of every row, added up.
 * @template T
 * @param {T[]} rows
 * @param {(row: T) => number} f
 */
export const sum = (rows, f) => rows.reduce((n, r) => n + f(r), 0);

/**
 * The running week's start and end. It is the budget's, as its answer says it.
 * Where it does not, the week starts where the newest saved one ended (it may
 * not be a Monday), else on the last UTC Monday.
 * @param {View} view
 * @returns {[string, string]}
 */
export function runningWeek({ data, list }) {
  const q = data && data.quota;
  if (q && Date.parse(q.week_start) < Date.parse(q.week_end)) return [q.week_start, q.week_end];
  const at = Date.parse((data && data.generated_at) || '') || now();
  const start = weekStartAt(at, list);
  return [new Date(start).toISOString(), new Date(start + WEEK_MS).toISOString()];
}

function weekStartAt(at, list) {
  const last = list && list.weeks.length ? Date.parse(/** @type {string} */ (list.weeks[0].week_end)) : NaN;
  if (last <= at && at < last + WEEK_MS) return last;
  const d = new Date(at);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
}

/**
 * The days of the answer that the running week touches.
 * @param {View} view
 */
export function runningDays(view) {
  const touched = weekDays(...runningWeek(view));
  return /** @type {import('./usage.js').UsageData} */ (view.data).days.filter((d) => touched.includes(d));
}

// The weeks as the control lists them, the running one first.
function weekItems(view) {
  const q = view.data && view.data.quota;
  const rowsRead = () => view.data.rows || [];
  const added = () =>
    rowsLost(view.data)
      ? null
      : sum(
          rowsRead().filter((r) => runningDays(view).includes(r.day)),
          budgeted,
        );
  const live = q ? q.week_used : added();
  const cells = (
    /** @type {number | null | undefined} */ used,
    /** @type {number | null | undefined} */ pct,
    /** @type {boolean} */ partial,
  ) => [used == null ? '–' : fmtTokens(used), pct == null ? '–' : fmtPct(pct, 1), partial ? 'partial' : ''];
  const items = [
    {
      key: '',
      label: weekSpan(...runningWeek(view)),
      title: localSpan(...runningWeek(view)),
      cells: cells(live, q && q.weekly_tokens ? (q.week_used / q.weekly_tokens) * 100 : null, false),
    },
  ];
  for (const w of (view.list && view.list.weeks) || []) {
    const u = /** @type {Partial<WeekUsage>} */ (w.usage || {});
    items.push({
      key: w.week,
      label: savedSpan(w),
      title: localSpan(...savedBounds(w)),
      cells: cells(u.week_used, u.percent, u.complete === false),
    });
  }
  return items;
}

/**
 * The dates of a week: the saved one named by key, or the running one for ''.
 * @param {View} view
 * @param {string} key
 */
export function weekLabel(view, key) {
  if (!key) return weekSpan(...runningWeek(view));
  const w = view.list && view.list.weeks.find((x) => x.week === key);
  return savedSpan(w || { week: key });
}

// The answers for the week asked for, taken into the page.
function takeReports(view, key, [answer, one]) {
  takeWeekList('usage', view, answer, () => (view.signature = ''));
  view.past = view.chosen ? /** @type {import('./usage.js').Past} */ ({ key, ...one }) : null;
}

/**
 * The week control of the Usage page and the reading of the reports behind it.
 * @param {{ root: HTMLElement, view: View, draw: () => void, update: () => void, changed: () => void }} page
 *   update(): draws what reads differently; changed(): another week was picked.
 */
export function usageWeeks({ root, view, draw, update, changed }) {
  const weeks = createWeeks();
  const control = weekControl(root, {
    items: () => weekItems(view),
    chosen: () => view.chosen,
    onPick: (key) => pick(key, true),
    label: 'Weeks',
  });
  const reading = reportReading(
    () => view.chosen,
    (key) => Promise.all([weeks.list(), key ? weeks.week(key) : null]),
    (key, answers) => {
      takeReports(view, key, answers);
      update();
    },
  );
  const pick = weekPicker({
    root,
    page: 'usage',
    view,
    weeks,
    labelOf: (key) => weekLabel(view, key),
    forget: () => (view.signature = ''),
    draw,
    read: reading.read,
    changed,
  });
  // The head of the week's card: the control, once there is a list of weeks.
  const head = () => (view.list ? control.node(weekLabel(view, view.chosen)) : null);
  return { pick, head, read: reading.read, under: reading.under, close: () => control.close(false) };
}
