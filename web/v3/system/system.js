// System (v3): is the machinery behind the agents healthy? The health of the
// regular runs (when each last ran and what it did, "stale" when overdue), the
// notification log, what the daily check flagged, failed workers by cause over 7
// days or a saved week (a small bar chart and the list), vault requests and
// passes with expiry countdowns, the actions the guard hook blocked recently, and
// the work feed's freshness and last error.
//
// Data: GET /api/v3/system (its rule for deaths is in docs/v3/REPORTS-API.md).
// A part agent-sys does not answer is shown as "not available" with the reason,
// never made up. Ages and countdowns keep counting on this page's clock between
// two readings.

import { registerSection, onRefresh, answerOf } from '../../app/shell.js';
import { asRecord } from '../../app/util.js';
import { fetchJSON, follow, readResult } from '../../app/store.js';
import { el, card, note, emptyBlock, attachTip, now, pageCharts, pageDrawing, keptGrid, showWaiting, saidWhy } from '../usage/ui.js';
import { systemWeeks, CLOCKS } from './week.js';
import { cadenceCard, feedCard, tick } from './health.js';
import { checksCard } from './checks.js';
import { watchOpened } from './cards.js';
import { deathsCard } from './deaths.js';
import { vaultCard } from './vault.js';
import { notificationsCard, denialsCard } from './logs.js';

const ICON =
  '<svg class="icon" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M3 12.5h4l2.5-6 4 11 2.5-5H21"/></svg>';

const POLL_MS = 10000;
const WEEK_KEY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * What /api/v3/system answers, as far as this page reads it.
 * @typedef {{ job: string, task: string, agent: string, cause: string, cause_class: string, ended_at?: string | null }} Death
 * @typedef {{ items: Death[], total?: number | null, by_class: Record<string, number>, window_days: number,
 *   partial?: boolean, capped?: boolean }} Deaths
 * @typedef {{ name: string, due_after_s?: number, age_s?: number | null, stale?: boolean, last_run?: string | null,
 *   summary?: string }} Cadence
 * @typedef {{ pass: string, role: string, requester: string, expires_in_s: number, ttl_ends?: string | null }} Pass
 * @typedef {{ request: string, role: string, tier: number, requester: string, task?: string | null, since?: string | null }} Request
 * @typedef {{ source?: string, error?: string, fresh_s?: number | null, interval_s?: number }} Feed
 * @typedef {{ mode?: string, error?: string, generated_at: string, now?: string, errors: { automation?: string, status?: string },
 *   cadences: Cadence[], deaths: Deaths, vault: { pending: Request[], passes: Pass[], revoke_failed: Pass[] },
 *   notifications: { kind?: string, ts: string, text: string }[],
 *   denials?: { ts: string, actor: string, rule: string, detail: string }[] | null, feed?: Feed, titles?: Record<string, string> | null,
 *   unavailable?: { name: string, text: string }[], memory_probe?: { ok: boolean, at: string, failed: number[] } | null }} SystemData
 * @typedef {ReportAnswer & { key: string }} Past
 */

/**
 * What the page knows and shows. fetchedAt: when the reading shown came;
 * feedRead: when its feed's part came, with every reading; chosen: the failures
 * shown, '' the last 7 days, else a week; past: the answer for that week;
 * failures, checks: the last answers of the reports; checksAt: when the check's
 * answer first came; list: the last good list of weeks, listAnswer: the last
 * answer; open: what is opened on the page.
 * @typedef {{ data: SystemData | null, loadError: string, answer: import('../../app/shell.js').Failure | null, signature: string, fetchedAt: number, feedRead: number,
 *   chosen: string, past: Past | null, failures: ReportAnswer | null, checks: ReportAnswer | null, checksAt: number,
 *   reportSig: string, list: (ReportAnswer & { weeks: Week[] }) | null, listAnswer: ReportAnswer | null,
 *   open: Set<string> }} View
 */

/**
 * What the cards of one drawing are built from.
 * @typedef {{ view: View, charts: import('../usage/ui.js').PageCharts, head: () => Node,
 *   pushing: () => boolean }} Cards
 */

// The cards of what is read, into the page. shown: the grid that stays, if any.
function paintCards(root, shown, /** @type {Cards} */ cards) {
  const { view, charts, pushing } = cards;
  const data = /** @type {SystemData} */ (view.data);
  const ticked = () => tick(root, view, pushing);
  if (data.mode === 'off') {
    root.dataset.state = 'off';
    root.append(el('div.v3o-grid', null, feedCard(view, pushing), card({ children: [emptyBlock('Not connected')] })));
    ticked();
    return;
  }
  root.dataset.state = 'ready';
  root.dataset.week = view.chosen;
  const grid = el(
    'div.v3o-grid',
    null,
    el('div.v3o-col', { 'data-cols': 5 }, cadenceCard(view), vaultCard(view), feedCard(view, pushing)),
    el('div.v3o-col', { 'data-cols': 7 }, checksCard(view), deathsCard(cards), denialsCard(view)),
    notificationsCard(view),
  );
  if (!shown) root.append(...(data.error ? [note(data.error, 'bad')] : []), grid);
  charts.swap(shown, grid, ticked);
  ticked();
}

// A pass may have been renewed since the reading shown: its countdown is moved.
function renewPasses(root, view, passes) {
  const shown = /** @type {SystemData} */ (view.data);
  for (const p of passes) {
    const old = shown.vault.passes.find((x) => x.pass === p.pass);
    const end = view.feedRead + p.expires_in_s * 1000;
    if (!old || Math.abs(view.fetchedAt + old.expires_in_s * 1000 - end) <= 2000) continue;
    old.expires_in_s = (end - view.fetchedAt) / 1000;
    const n = root.querySelector('[data-end="' + CSS.escape(p.pass) + '"]');
    if (n) n.dataset.until = String(Math.round(end));
  }
}

// A reading that reads the same as the one shown is not drawn: the one shown
// stays, with the time it came, from which its ages and countdowns count. So a
// later drawing (the reports may bring one) does not make anything younger.
// True where the reading is to be drawn.
function takeReading(root, /** @type {View} */ view, /** @type {SystemData} */ d) {
  const sig = JSON.stringify(d).replace(CLOCKS, '');
  const same = sig === view.signature && view.data;
  view.feedRead = now();
  if (!same) {
    view.signature = sig;
    view.data = d;
    view.fetchedAt = view.feedRead;
    return true;
  }
  // Nothing to draw anew, but a pass may have been renewed and the feed read again.
  /** @type {SystemData} */ (view.data).feed = d.feed;
  renewPasses(root, view, (d.vault && d.vault.passes) || []);
  return false;
}

// What the page knows before anything is read.
const emptyView = () =>
  /** @type {View} */ ({
    data: null,
    loadError: '',
    answer: null,
    signature: '',
    fetchedAt: 0,
    feedRead: 0,
    chosen: '',
    past: null,
    failures: null,
    checks: null,
    checksAt: 0,
    reportSig: '',
    list: null,
    listAnswer: null,
    open: new Set(),
  });

/** Reads the state, and beside it the reports. */
export async function readSystem(/** @type {View} */ view, weeks, take, draw) {
  weeks.read();
  try {
    const d = asRecord(await fetchJSON('/api/v3/system'));
    view.loadError = '';
    readResult('system/data', d.error);
    take(d);
  } catch (err) {
    view.loadError = String((err && err.message) || err);
    view.answer = answerOf(err, 'The system state could not be read');
    readResult('system/data', view.loadError);
    if (!view.data) draw();
  }
}

function create(/** @type {SectionContext} */ ctx) {
  const root = el('div.v3o-page.v3s', { 'data-state': 'loading' });
  ctx.body.append(root);
  attachTip(root);
  const view = emptyView();
  const charts = pageCharts();
  let untick = /** @type {(() => void) | null} */ (null);
  const pushing = () => !!poll.pushing();
  const weeks = systemWeeks({
    root,
    view,
    draw: () => drawing.draw(),
    redraw: () => drawing.redraw(),
    changed: () => poll.changed(),
  });
  watchOpened(root, view.open);
  const drawing = pageDrawing({
    ctx,
    root,
    waiting: () => !!(view.data && view.chosen && (!view.past || view.past.key !== view.chosen)),
    paint,
  });
  const ticked = () => tick(root, view, pushing);

  function paint() {
    const { data, loadError } = view;
    if (saidWhy(root, view)) return;
    const shown = keptGrid(root, data && data.mode !== 'off' && !data.error, charts);
    if (!data)
      return showWaiting(root, { error: loadError, answer: view.answer, reading: 'Reading the system state…', retry: () => poll.reread() });
    paintCards(root, shown, { view, charts, head: weeks.head, pushing });
  }

  function take(/** @type {SystemData} */ d) {
    if (takeReading(root, view, d)) drawing.redraw();
    else ticked();
  }

  const poll = follow('system', () => readSystem(view, weeks, take, drawing.draw), POLL_MS, { eager: true });
  drawing.draw();
  onRefresh('system/data', poll.reread);
  return {
    // The address names the week of the failures: #/system/2026-12-14.
    show(/** @type {string} */ sub) {
      weeks.close();
      weeks.pick(WEEK_KEY.test(sub || '') ? sub : '', false);
      poll.start();
      drawing.catchUp();
      if (untick) untick();
      untick = ctx.app.onTick(ticked);
    },
    hide() {
      weeks.close();
      poll.stop();
      if (untick) untick();
      untick = null;
    },
  };
}

registerSection({ id: 'system', title: 'System', icon: ICON, order: 40, create });
