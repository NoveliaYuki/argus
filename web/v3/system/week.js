// The weeks of the System page's failures: the last 7 days or a saved week, the
// control that picks one, and the reading of the reports (failures by cause, the
// daily check, the saved weeks).

import { createWeeks, readReport } from '../data.js';
import { localSpan } from '../../app/util.js';
import { now, savedSpan, savedBounds } from '../usage/ui.js';
import { weekControl, weekPicker, reportReading, takeWeekList } from '../usage/picker.js';

/** @typedef {import('./system.js').View} View */

/**
 * The times that move on their own (ages, countdowns, the report's window) are
 * not a change: they keep counting on this page's clock, so a reading that
 * differs in nothing else changes nothing. A time that is still missing stays
 * in: its first value is a change. A new day is one too (the check's row of
 * days).
 */
export const CLOCKS = /"(generated_at|now|age_s|expires_in_s|fresh_s|from|to|reviews_seen_at)":("[^"]*"|[0-9.]+)/g;

// The weeks as the control lists them, the last 7 days first.
function weekItems({ failures, list }) {
  const total = failures && failures.state === 'ok' && failures.failures ? failures.failures.total : null;
  const cells = (/** @type {number | null | undefined} */ n, /** @type {boolean | null | undefined} */ partial) => [
    n == null ? '–' : n + ' failed',
    partial ? 'partial' : '',
  ];
  const items = [{ key: '', label: 'Last 7 days', cells: cells(total, false) }];
  for (const w of (list && list.weeks) || []) {
    items.push({
      key: w.week,
      label: savedSpan(w),
      title: localSpan(...savedBounds(w)),
      cells: cells(w.failures && w.failures.total, w.usage && w.usage.complete === false),
    });
  }
  return items;
}

/**
 * The words for a week: the dates of the saved one named by key.
 * @param {View} view
 * @param {string} key
 */
function weekLabel(view, key) {
  if (!key) return 'Last 7 days';
  const w = view.list && view.list.weeks.find((x) => x.week === key);
  return savedSpan(w || { week: key });
}

/**
 * The server's clock at an answer of the daily check, else its report's time.
 * @param {ReportAnswer} check
 */
export const answeredAt = (check) => String(check.now || check.generated_at);

// The reports' answers, taken into the page and drawn where they read differently.
function takeReports(view, key, [fail, check, weekList, one], redraw) {
  takeWeekList('system', view, weekList, () => {});
  const sig = JSON.stringify([fail, check, weekList, one, view.chosen]).replace(CLOCKS, '') + answeredAt(check).slice(0, 10);
  // A kept answer comes again with its own time: it counts from when it first
  // came.
  if (!view.checks || answeredAt(view.checks) !== answeredAt(check)) view.checksAt = now();
  view.failures = fail;
  view.checks = check;
  view.past = view.chosen ? /** @type {import('./system.js').Past} */ ({ key, ...one }) : null;
  if (sig === view.reportSig) return;
  view.reportSig = sig;
  if (view.data) redraw();
}

/**
 * The week control of the failures and the reading of the reports behind it.
 * @param {{ root: HTMLElement, view: View, draw: () => void, redraw: () => void, changed: () => void }} page
 *   changed(): another week was picked.
 */
export function systemWeeks({ root, view, draw, redraw, changed }) {
  const weeks = createWeeks();
  const control = weekControl(root, {
    items: () => weekItems(view),
    chosen: () => view.chosen,
    onPick: (key) => pick(key, true),
    label: 'Weeks',
  });
  const reading = reportReading(
    () => view.chosen,
    (key) => Promise.all([readReport('failures'), readReport('checks'), weeks.list(), key ? weeks.week(key) : null]),
    (key, answers) => takeReports(view, key, answers, redraw),
  );
  const pick = weekPicker({
    root,
    page: 'system',
    view,
    weeks,
    labelOf: (key) => weekLabel(view, key),
    forget: () => (view.reportSig = ''),
    draw,
    read: reading.read,
    changed,
  });
  // The control for the failures' card; the card decides whether it stands there.
  const head = () => control.node(weekLabel(view, view.chosen));
  return { pick, head, read: reading.read, close: () => control.close(false) };
}
