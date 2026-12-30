// The daily check's card: what it flagged by kind, the reviews it did not
// judge, and what it found on each of the last 14 days.

import { since, fullWhen, dateOf } from '../../app/util.js';
import { el, card, note, chip, dayLabel, dayNum, stateNote, now } from '../usage/ui.js';
import { taskLink } from './cards.js';
import { readable } from './words.js';
import { answeredAt } from './week.js';

// What the daily check flags, in plain words; another kind is shown by its text.
const FINDINGS = {
  no_criteria: 'No acceptance criteria',
  no_owner_words: 'Your words are missing',
  waiting_on_owner: 'Waiting for you over 24 h',
  waiting_too_long: 'Waiting too long',
  bad_wake: 'Broken wake-up',
  expired_wake: 'Wake-up time passed',
  stalled: 'Stalled',
  blocked_by_cancelled: 'Blocked by a cancelled task',
  done_without_verified_review: 'Done without a verified review',
  task_file_changed: 'Task file changed',
  task_file_unreadable: 'Task file unreadable',
};

const DAY_MS = 86400000;

// A heading for each kind of finding, with its tasks under it. sinceThen(iso) is
// an age that keeps counting.
function findingGroups(findings, sinceThen) {
  const kids = [];
  const groups = new Map();
  for (const f of findings) groups.set(f.kind, [...(groups.get(f.kind) || []), f]);
  for (const [kind, list] of groups) {
    kids.push(
      el('h3.v3s-sub', {
        'data-kind': kind,
        text: (Object.prototype.hasOwnProperty.call(FINDINGS, kind) ? FINDINGS[kind] : readable(kind)) + ' (' + list.length + ')',
      }),
    );
    kids.push(
      el(
        'ul.v3s-finds',
        null,
        ...list.map((f) =>
          el(
            'li',
            { 'data-task': f.task },
            taskLink(f.task),
            el('span.v3s-find-title', { text: f.title || '', title: f.detail || null }),
            el('span.v3s-find-who', { text: f.coordinator || '–' }),
            el('span.v3s-find-since', null, f.since ? el('span', { title: fullWhen(f.since) }, sinceThen(f.since), ' ago') : '–'),
          ),
        ),
      ),
    );
  }
  return kids;
}

// What was flagged, or that nothing was, or that it is not known.
function findingParts(c, sinceThen) {
  const findings = c.findings;
  if (c.total === 0 && findings && !findings.length) return [el('p.v3s-clear', null, chip('ok', 'Nothing flagged'))];
  if (!findings) return [note('Findings not known', 'v3o-state')];
  const kids = findingGroups(findings, sinceThen);
  if (c.findings_not_shown) kids.push(note(c.findings_not_shown + ' more not shown'));
  return kids;
}

function unjudged(c, open) {
  const key = 'unjudged';
  return el(
    'details.v3s-unknown',
    { 'data-cause': key, open: open.has(key) },
    el('summary', { text: c.unknown_total + (c.unknown_total === 1 ? ' review' : ' reviews') + ' not judged' }),
    el(
      'ul.v3s-finds',
      null,
      ...(c.unknown || []).map((u) =>
        el(
          'li',
          { 'data-task': u.task },
          taskLink(u.task),
          el('span.v3s-find-title', { text: u.title || '' }),
          el('span.v3s-find-who', { text: u.coordinator || '–' }),
          el('span.v3s-find-since', { text: u.why }),
        ),
      ),
    ),
  );
}

// One column of the 14 days. d: what the check kept of that day.
function dayColumn(day, d) {
  const word = !d ? 'not run' : d.flagged == null ? '–' : String(d.flagged);
  return el(
    'li',
    {
      'data-day': day,
      class: d ? '' : 'none',
      title: dayLabel(day) + ': ' + (!d ? 'not run' : d.flagged == null ? 'not known' : d.flagged + ' found'),
    },
    el('span.v3s-day', { text: dayNum(day) }),
    el('span.v3s-day-n', { text: word }),
  );
}

// The 14 days up to at, the time of the check's answer.
function dayRow(kept, at) {
  const by = new Map(kept.map((d) => [d.day, d]));
  const days = [];
  for (let back = 13; back >= 0; back--) days.push(new Date(at - back * DAY_MS).toISOString().slice(0, 10));
  return el('ol.v3s-days', { 'aria-label': 'Found by the check, last 14 days' }, ...days.map((day) => dayColumn(day, by.get(day))));
}

// The test runs once a day: one that is older than this did not run as planned.
const MEMORY_DUE_MS = 2 * DAY_MS;

// The day of an instant on this Mac, with the year when it is another.
function memoryDay(/** @type {string} */ at) {
  const day = dateOf(at);
  const thisYear = ' ' + new Date(now()).getFullYear();
  return day.endsWith(thisYear) ? day.slice(0, -thisYear.length) : day;
}

// What is said of the last run, as [tone, words]. An overdue one is never green.
function memorySaid(/** @type {{ ok: boolean, at: string }} */ test) {
  const overdue = now() - Date.parse(test.at) > MEMORY_DUE_MS;
  const state = overdue ? (test.ok ? 'not run since ' : 'failed, not run since ') : test.ok ? 'passed, ' : 'failed, ';
  return [test.ok ? (overdue ? 'warn' : 'ok') : 'bad', 'Memory test: ' + state + memoryDay(test.at)];
}

// The last run of the daily memory test: nothing where none is on record.
function memoryLine(/** @type {import('./system.js').View} */ view) {
  const test = view.data?.memory_probe;
  if (!test) return [];
  const [tone, words] = memorySaid(test);
  return [el('p.v3s-memory', null, chip(tone, words))];
}

/**
 * Brings the memory test's line up to the page's clock: it grows overdue, and
 * its date gets a year, while the page stands open.
 * @param {HTMLElement} root
 * @param {import('./system.js').View} view
 */
export function tickMemory(root, view) {
  const line = root.querySelector('.v3s-memory');
  const test = view.data?.memory_probe;
  if (!line || !test) return;
  const [tone, words] = memorySaid(test);
  if (!line.textContent.endsWith(words)) line.replaceChildren(chip(tone, words));
}

// What the check's report holds, part by part.
function checkParts(c, view) {
  const at = Date.parse(answeredAt(/** @type {ReportAnswer} */ (view.checks)));
  // Times that keep counting from what the check's own answer said.
  const sinceThen = (/** @type {string} */ iso) => since(view.checksAt - (at - Date.parse(iso)), 'span', { class: 'v3s-live' }, 'time');
  const kids = /** @type {Node[]} */ (findingParts(c, sinceThen));
  if (c.unknown_total) kids.push(unjudged(c, view.open));
  // The strip counts what each run flagged, the heading what is found now.
  if (c.days) kids.push(dayRow(c.days, at));
  return kids;
}

/**
 * The daily check's card. While the report is being read, and where the server
 * has none, it holds only the last memory test, and without one there is no
 * card.
 * @param {import('./system.js').View} view
 * @returns {HTMLElement | null}
 */
export function checksCard(view) {
  const { checks } = view;
  const c = checks?.state === 'ok' ? checks.checks : null;
  const framed = (/** @type {Node[]} */ kids, /** @type {string | null} */ sub) =>
    card({ id: 'v3s-checks', title: 'Daily check', sub, cols: 12, children: kids });
  const memory = memoryLine(view);
  if (!checks || checks.state === 'unavailable') return memory.length ? framed(memory, null) : null;
  if (!c) return framed([stateNote('Daily check', checks), ...memory], null);
  return framed([...checkParts(c, view), ...memory], c.total ? c.total + ' found now' : null);
}
