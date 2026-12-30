// What keeps counting on the System page between two readings: the regular
// runs, the work feed's freshness and the ages of the other cards, on this
// page's clock.

import { freshOf, store, SLOW_MS } from '../../app/store.js';
import { addWording, paintTimes, since, when, fullWhen } from '../../app/util.js';
import { el, card, chip, span, now } from '../usage/ui.js';
import { unavailable } from './cards.js';
import { sweepWords, readable, partWords } from './words.js';
import { tickMemory } from './checks.js';

/** @typedef {import('./system.js').View} View */

addWording('span', (d) => span(d / 1000));

/**
 * An age that keeps counting, from what the reading said when it came.
 * @param {View} view
 * @param {number} seconds the age in the reading
 * @param {string} [cls]
 */
function aged({ fetchedAt }, seconds, cls) {
  return since(fetchedAt - seconds * 1000, 'span', { class: cls ? 'v3s-live ' + cls : 'v3s-live' }, 'time');
}

/**
 * How old what happened at iso was at the answer's time, counting on.
 * @param {View} view
 * @param {string} iso
 * @param {string} [cls]
 */
export function agedSince(view, iso, cls) {
  const answer = /** @type {import('./system.js').SystemData} */ (view.data);
  return aged(view, Math.max(0, (Date.parse(answer.now || answer.generated_at) - Date.parse(iso)) / 1000), cls);
}

const CADENCE_WORDS = {
  minute: ['Every minute', 'Minute'],
  hourly: ['Every hour', 'Hourly'],
  daily: ['Every day', 'Daily'],
  weekly: ['Every week', 'Weekly'],
};

function cadenceRow(view, c) {
  const [every, name] = CADENCE_WORDS[c.name] || ['', c.name];
  return el(
    'li.v3s-cad',
    {
      'data-cadence': c.name,
      'data-due': c.due_after_s || '',
      'data-ran': c.age_s == null ? '' : Math.round(view.fetchedAt - c.age_s * 1000),
      'data-stale': String(c.stale),
    },
    el('div.v3s-cad-name', null, el('strong', { text: name }), el('span.v3o-meta', { text: every })),
    el('div.v3s-cad-state', null, el('span.v3s-badge')),
    el(
      'div.v3s-cad-when',
      null,
      c.age_s == null ? el('span', { text: 'never ran' }) : el('span', null, 'ran ', aged(view, c.age_s), ' ago'),
      c.last_run ? el('span.v3o-meta', { title: fullWhen(c.last_run), text: ' · ' + when(c.last_run) }) : null,
    ),
    el('div.v3s-meter', { 'aria-hidden': 'true' }, el('i.v3s-meter-fill')),
    el('div.v3s-cad-sum', { text: sweepWords(c.summary) || 'No summary.' }),
  );
}

/**
 * The regular runs (sweep cadences): when each last ran and what it did.
 * @param {View} view
 */
export function cadenceCard(view) {
  const answer = /** @type {import('./system.js').SystemData} */ (view.data);
  const kids = [];
  if (!answer.cadences.length) {
    kids.push(unavailable('Not available from agent-sys', answer.errors.automation || 'agent-sys reports no regular runs.'));
  } else {
    kids.push(el('ul.v3s-cadences', null, ...answer.cadences.map((c) => cadenceRow(view, c))));
  }
  return card({ id: 'v3s-cadences', title: 'Regular runs', cols: 12, children: kids });
}

// The feed was read when this page's answer says, or later when a freshness
// table that came after it says so (it comes with every heartbeat).
function feedAt({ data, feedRead }) {
  const own = feedRead - ((data?.feed && data.feed.fresh_s) || 0) * 1000;
  const read = freshOf('work');
  if (!read || isNaN(read.checkedAge) || !store.connected || /** @type {FreshTable} */ (store.fresh).at <= feedRead) return own;
  return Math.max(own, now() - read.checkedAge);
}

// The age in seconds past which the feed's last reading is stale.
function feedLimit(f, pushing) {
  const tabled = store.connected && !!freshOf('work');
  return Math.max(30, (f.interval_s || 5) * 4) + (!tabled && pushing() ? SLOW_MS / 1000 : 0);
}

// The feed's state as [tone, word]. pushing(): the server tells of changes.
function feedStatus(view, pushing) {
  const f = /** @type {Feed} */ (view.data?.feed || {});
  const limit = feedLimit(f, pushing);
  if (f.source === 'off') return ['muted', 'Not connected'];
  if (f.error) return ['bad', 'Failing'];
  if (f.fresh_s == null) return ['warn', 'No reading yet'];
  return (now() - feedAt(view)) / 1000 > limit ? ['warn', 'Stale'] : ['ok', 'Fresh'];
}

/** @typedef {import('./system.js').Feed} Feed */

const SOURCES = {
  demo: 'demo (invented)',
  command: "the agent system's status command",
  file: 'a snapshot file',
  off: 'nothing configured',
};

// The card stands only while there is something to tell: a fresh feed is what
// the bar says already. It is kept, hidden, so it comes by the clock alone.
const troubled = (word) => word === 'Stale' || word === 'Failing';

// What the status says it cannot answer for, or a check of its own that fails,
// in plain words: while there is any, the card stands. The memory test is said
// once on the page: where its last run is on record, the daily check's card
// says it.
function unavailableOf(view) {
  const data = /** @type {import('./system.js').SystemData | null} */ (view.data);
  return (data?.unavailable || []).flatMap((u) => {
    const probe = u.name === 'memory_probe';
    if (probe && data?.memory_probe) return [];
    return [{ name: probe ? 'memory test' : readable(u.name), text: partWords(u.text) }];
  });
}

function unavailableParts(list) {
  if (!list.length) return [];
  return [
    el('h3.v3s-sub.v3s-part', { text: 'Unavailable' }),
    el('dl.v3s-kv', { id: 'v3s-unavailable' }, ...list.flatMap((u) => [el('dt', { text: u.name }), el('dd', { text: u.text })])),
  ];
}

/**
 * The work feed's freshness and last error.
 * @param {View} view
 * @param {() => boolean} pushing whether the server tells of changes
 */
export function feedCard(view, pushing) {
  const f = /** @type {Feed} */ (view.data?.feed || {});
  const fresh = f.fresh_s;
  const failing = !!f.error;
  const [tone, word] = feedStatus(view, pushing);
  const status = chip(tone, word);
  const rows = el(
    'dl.v3s-kv',
    null,
    el('dt', { text: 'Status' }),
    el('dd', { id: 'v3s-feed-status' }, status),
    el('dt', { text: 'Source' }),
    el('dd', { text: SOURCES[f.source] || f.source || '–' }),
    el('dt', { text: 'Last good reading' }),
    el(
      'dd',
      null,
      fresh == null ? 'none yet' : el('span', null, since(feedAt(view), 'span', { class: 'v3s-live v3s-feedage' }, 'time'), ' ago'),
    ),
    el('dt', { text: 'Reads every' }),
    el('dd', { text: f.interval_s ? f.interval_s + ' s' : '–' }),
    el('dt', { text: 'Last error' }),
    el('dd', { id: 'v3s-feed-error', class: failing ? 'bad' : '', text: failing ? f.error : 'none' }),
  );
  const listed = unavailableOf(view);
  const out = card({ id: 'v3s-feed', title: 'Work feed', cols: 12, children: [rows, ...unavailableParts(listed)] });
  out.hidden = !troubled(word) && !listed.length;
  return out;
}

function tickFeed(root, view, pushing) {
  const read = root.querySelector('.v3s-feedage');
  if (read) read.dataset.since = String(Math.round(feedAt(view)));
  const status = root.querySelector('#v3s-feed-status');
  const [tone, word] = feedStatus(view, pushing);
  if (status && !status.textContent.endsWith(word)) status.replaceChildren(chip(tone, word));
  if (status) /** @type {HTMLElement} */ (status.closest('.v3o-card')).hidden = !troubled(word) && !unavailableOf(view).length;
}

function tickCadence(row) {
  const due = Number(row.dataset.due);
  const age = row.dataset.ran === '' ? Infinity : (now() - Number(row.dataset.ran)) / 1000;
  const stale = due > 0 && age > due;
  const b = /** @type {HTMLElement} */ (row.querySelector('.v3s-badge'));
  // The badge is written when it changes, not at every tick or visit.
  if (row.dataset.stale !== String(stale) || !b.firstChild) {
    row.dataset.stale = String(stale);
    b.replaceChildren(stale ? chip('bad', 'Stale', 'Overdue: it should have run within ' + span(due)) : chip('ok', 'On time'));
  }
  /** @type {HTMLElement} */ (row.querySelector('.v3s-meter-fill')).style.width =
    (due > 0 && isFinite(age) ? Math.min(100, (age / due) * 100) : 100).toFixed(1) + '%';
}

/**
 * Brings the shown ages, states and meters up to the page's clock.
 * @param {HTMLElement} root
 * @param {View} view
 * @param {() => boolean} pushing whether the server tells of changes
 */
export function tick(root, view, pushing) {
  if (!view.data) return;
  tickFeed(root, view, pushing);
  tickMemory(root, view);
  paintTimes(root);
  for (const row of root.querySelectorAll('.v3s-cad')) tickCadence(row);
}
