// What the bar says of the data: how fresh it is, which source stalled, what
// could not be read, where the numbers come from, and the popover's table.

import { store, readFailures, unreadSince } from './store.js';
import { el, now, ms, shortDuration } from './util.js';
import { workChip, workStore } from '../v3/work-store.js';

const loadedAt = Date.now();

/** Whether the live stream is gone: lost after it was up, or not up 5 s after the load. */
export function connectionDown() {
  return !store.connected && (store.everConnected || Date.now() - loadedAt > 5000);
}

// How fresh the page is: one status button. It reads "Updated 3s ago"
// (how long ago what the page shows was last read and found right, not when it
// last changed); a source whose checks
// stopped, or a heartbeat that stopped, turns the dot amber and it reads
// "Delayed · N" (N sources). A quiet team never does: only a missing check
// counts, never a missing event. Its popover holds the table of every
// source (last checked, last change) with the delayed ones marked.
const HEARTBEAT_LOST = 30000; // no heartbeat or state for this long: stalled
const MISSED_CHECKS = 3; // a source not checked for this many of its own intervals: stalled

function ageWords(/** @type {number} */ d) {
  return shortDuration(Math.max(d, 1000));
}

// The table the server last sent, aged on this page's clock: per source,
// how long ago it was last checked and last changed, and whether it is
// stalled (judged at the moment the table was made, in the server's own
// time, so the gap between two heartbeats is no stall).
// The server still checks the task board and the test queue when they are configured, but no page shows
// them any more, so they are not named in the freshness label or its table either.
const HIDDEN_SOURCES = new Set(['board', 'suites']);
const shownSource = (/** @type {{ id?: string } | null | undefined} */ x) => !(x && HIDDEN_SOURCES.has(/** @type {string} */ (x.id)));

function freshRows() {
  const f = store.fresh;
  if (!f || !f.sources) return [];
  const server = ms(f.serverTime);
  const wait = now() - f.at;
  // One never read that nobody is reading has nothing to say: it gets no row.
  return f.sources
    .filter((x) => shownSource(x) && (x.checkedAt || !x.idle))
    .map((x) => {
      const checked = x.checkedAt ? ms(x.checkedAt) : NaN;
      const every = Math.max(1, x.everySeconds || 1) * 1000;
      const known = !isNaN(checked);
      return {
        id: x.id,
        name: x.name,
        checkedAge: known ? server - checked + wait : NaN,
        changedAge: x.changedAt ? server - ms(x.changedAt) + wait : NaN,
        idle: !!x.idle,
        stalled: known && !x.idle && server - checked > MISSED_CHECKS * every,
      };
    });
}

// The sources each page shows, by section; an opened page belongs to its
// section and is made from the same ones. The agents' canvas and documents and
// the System page come from the files the work feed reads.
// Usage, Expenses, and Memory have no line in the table: the server reads them
// when the page asks, which it does when told that their files changed (on its
// own timer where they are not watched). The newest check of any source stands
// for them: it shows that the monitor is there to tell of a change.
/** @type {Record<string, string[]>} */
const PAGE_SOURCES = { agents: ['work'], containers: ['containers'], 'pr-previews': ['drafts'], system: ['work'] };

// When what the shown page holds was last read and found right, on this
// page's clock (or 0): the last check of its own source (with several, of the
// one checked longest ago), else the newest check of any source. A source that
// stopped and a reading that failed have words of their own.
function lastReadAt(/** @type {string} */ section) {
  const rows = freshRows().filter((r) => !r.idle && !isNaN(r.checkedAge));
  const own = PAGE_SOURCES[section] || [];
  const mine = rows.filter((r) => own.includes(r.id)).map((r) => r.checkedAge);
  if (mine.length) return now() - Math.max(...mine);
  return rows.length ? now() - Math.min(...rows.map((r) => r.checkedAge)) : 0;
}

const serverSources = () => (store.state && store.state.sources) || [];
const refreshMs = () => Math.max(1, (store.state && store.state.live && store.state.live.refreshSeconds) || 15) * 1000;

/** @typedef {{ name: string, verb: string, age: number, failing?: boolean }} Stall */

// A command that keeps failing for 3 intervals is as good as stalled.
function failingSources() {
  const every = refreshMs();
  /** @type {Stall[]} */
  const out = [];
  for (const x of serverSources().filter(shownSource)) {
    const since = x && !x.ok && x.failingSince ? ms(x.failingSince) : NaN;
    if (!isNaN(since) && now() - since > MISSED_CHECKS * every)
      out.push({ name: x.name, verb: 'answering', age: now() - since, failing: true });
  }
  return out;
}

const heartbeatLost = () => !!store.heardAt && now() - store.heardAt > HEARTBEAT_LOST;

// Every stalled source, the one silent longest first (a lost heartbeat too).
function stalledSources() {
  /** @type {Stall[]} */
  const out = [];
  if (heartbeatLost()) {
    out.push({ name: 'The heartbeat', verb: 'received', age: now() - store.heardAt });
  }
  for (const r of freshRows()) {
    if (r.stalled) out.push({ name: r.name, verb: 'checked', age: r.checkedAge });
  }
  out.push(...failingSources());
  return out.sort((x, y) => y.age - x.age);
}

function liveWords(/** @type {string} */ section) {
  const last = lastReadAt(section);
  const stalls = stalledSources();
  const rows = freshRows();
  let text, why;
  if (stalls.length) {
    text = 'Delayed · ' + stalls.length;
    why = stalls.map((x) => x.name + ' not ' + x.verb + ' for ' + ageWords(x.age)).join('; ') + '.';
  } else {
    // One freshness indicator: the pages say what was updated, the label beside it says live or demo.
    text = last ? 'Updated ' + ageWords(now() - last) + ' ago' : 'No updates yet';
    // Said only when it is so: not above a source still waiting for its first reading.
    why = rows.length && rows.every((r) => !isNaN(r.checkedAge)) ? 'Every source is being checked on time.' : '';
  }
  return { text, why, rows, stalled: stalls.length > 0, last };
}

/** @typedef {{ text: string, why: string, rows: ReturnType<typeof freshRows>, stalled: boolean, last?: number, down?: boolean, off?: boolean }} LiveWords */
/**
 * Draws the popover's explanation and table, where they changed.
 * @param {LiveWords} w
 * @param {(node: HTMLElement, size: number) => HTMLElement} sadNote draws the line that stands for no source
 */
export function renderFresh(w, sadNote) {
  const pop = /** @type {HTMLElement} */ (document.getElementById('fresh-pop'));
  const sec = (/** @type {number} */ d) => (isNaN(d) ? -1 : Math.floor(d / 1000));
  const failing = ((store.state && store.state.sources) || []).filter((x) => x && !x.ok && shownSource(x));
  const fails =
    failing.length && !w.down
      ? 'Not answering: ' + failing.map((x) => x.name + (x.reason ? ' (' + x.reason + ')' : '')).join('; ') + '.'
      : '';
  const sig = JSON.stringify([w.why, fails, w.rows.map((r) => [r.id, r.stalled, r.idle, sec(r.checkedAge), sec(r.changedAge)])]);
  if (pop.dataset.sig === sig) return;
  pop.dataset.sig = sig;
  pop.textContent = '';
  const ago = (/** @type {number} */ d) => (isNaN(d) ? 'never' : d < 3000 ? 'just now' : shortDuration(d) + ' ago');
  const table = el(
    'table.fresh-table',
    {},
    el(
      'thead',
      {},
      el(
        'tr',
        {},
        el('th', { text: 'Source', scope: 'col' }),
        el('th', { text: 'Last checked', scope: 'col' }),
        el('th', { text: 'Last change', scope: 'col' }),
      ),
    ),
    el(
      'tbody',
      {},
      ...w.rows.map((r) =>
        el(
          'tr' + (r.stalled ? '.stalled' : '') + (r.idle ? '.idle' : ''),
          { 'data-source': r.id },
          el('th', { text: r.name, scope: 'row' }),
          el('td', { text: ago(r.checkedAge) + (r.stalled ? ' (delayed)' : '') }),
          el('td', { text: ago(r.changedAge) }),
        ),
      ),
    ),
  );
  pop.append(
    ...(w.why ? [el('p.fresh-note.fresh-why' + (w.stalled ? '.delayed' : ''), { text: w.why })] : []),
    ...(fails ? [el('p.fresh-note.fresh-fails', { text: fails })] : []),
    w.rows.length ? table : sadNote(el('p.fresh-note', { text: 'No source has reported yet.' }), 22),
  );
}

// The pages that read the agent system and nothing else.
const AGENT_PAGES = ['agents', 'memory', 'usage', 'system'];

// Until the work feed has answered, such a page cannot tell a failed reading or
// a stalled source from there being no agent system: neither is a warning yet.
const undecided = (/** @type {string} */ section) => AGENT_PAGES.includes(section) && !workStore.loaded;

/**
 * The one list of what the shown page could not read; the status and the
 * Refresh button both say it.
 * @param {string} section the shown one, '' for none
 */
export function unreadNow(section) {
  const unread = section && !undecided(section) ? readFailures(section) : [];
  return !unread.length && feedFailure() ? [feedFailure()] : unread;
}

/**
 * The pages that read the agent system and nothing else: with none, their reads failing is no fault.
 * @param {string} section the shown one, '' for none
 */
export const unlinkedPage = (section) => AGENT_PAGES.includes(section) && !!offWords();

/**
 * The words over data kept from before: from a minute on they say how old it is,
 * in no more room than the bar holds for its usual text.
 *
 * @param {number} from when it was last as it should be, 0 when not known
 * @param {string} words what is said until then
 */
const keptWords = (from, words) => (from && now() - from >= 60000 ? 'Data ' + ageWords(now() - from) + ' old' : words);

/** @typedef {{ mode: string, text: string, words: LiveWords | null }} LiveState */

/** @returns {LiveState} */
function downState() {
  const text = keptWords(store.heardAt, 'Disconnected');
  // The last table the server sent still says when each source was read.
  const rows = freshRows();
  return { mode: 'down', text, words: rows.length ? { text, why: '', rows, stalled: false, down: true } : null };
}

/** @returns {LiveState} */
function readState(/** @type {string} */ section) {
  let words = /** @type {LiveWords} */ (liveWords(section));
  let mode = 'live';
  // What this page could not read again: its old numbers stay, this says why.
  const unread = unreadNow(section);
  if (undecided(section) && (words.stalled || readFailures(section).length)) return { mode: 'wait', text: 'Connecting', words: null };
  // With no agent system, a page that lives from it says just that, also while the bots' own sources
  // (which it does not show) are stalled; the reads that fail for want of it give the reason. Every
  // other page says how old its own data is, or what it could not read.
  const off = heartbeatLost() || !unlinkedPage(section) ? '' : offWords();
  if (off) {
    words = Object.assign(words, { text: off, why: unread.join('; '), off: true, stalled: false });
    mode = 'wait';
  } else if (unread.length)
    words = Object.assign(words, { text: keptWords(unreadSince(section), 'Not updated'), why: unread.join('; '), stalled: true });
  if (words.stalled) mode = 'stale';
  return { mode, text: words.text, words };
}

/**
 * What the one status says now: its mode, its text and what the popover holds.
 * @param {string} section the shown one, '' for none
 * @returns {LiveState}
 */
export function liveState(section) {
  const st = store.state;
  if (connectionDown()) return downState();
  if (!store.connected || !st) return { mode: 'wait', text: store.updating && st ? 'Updating…' : 'Connecting', words: null };
  if (store.updating) return { mode: 'wait', text: 'Updating…', words: null };
  return readState(section);
}

// Why the work feed cannot be read or is old, or ''. The one status says it, never a chip beside it.
function feedFailure() {
  const c = workChip();
  if (!c || !['waiting', 'unreachable', 'error', 'stale'].includes(c.kind)) return '';
  const why = workStore.fetchError || (workStore.data && workStore.data.error) || '';
  if (c.kind === 'waiting' && !why) return '';
  return why ? c.text + ': ' + why : c.text;
}

// "Work: not connected" when there is no agent system and nothing is invented, else ''.
function offWords() {
  const c = sourceLabel();
  return c && c.kind === 'off' ? c.text : '';
}

/**
 * The work feed's own word for invented data, or the bots' where that feed has none to give.
 *
 * @param {ReturnType<typeof workChip>} c
 * @param {boolean} failed
 */
function isDemo(c, failed) {
  if (c && c.kind === 'demo') return true;
  const demo = ((store.state && store.state.notices) || []).some((n) => n.id === 'demo');
  return demo && (!c || failed || ['off', 'waiting'].includes(c.kind));
}

/**
 * The one label of where the numbers come from: "Demo data" for invented data (the work feed's or the
 * bots'), else that the work feed is not connected or has no reading yet. A failure is not its matter.
 */
export function sourceLabel() {
  // One connection status: while the main stream is down the red pill says so,
  // and the work feed's own chip says nothing (it would read "Live data" beside it).
  // Same while connecting at the start or reconnecting: the chip shows only once the stream is open.
  if (connectionDown() || !store.connected) return null;
  const c = workChip();
  const failed = !!feedFailure();
  if (isDemo(c, failed)) return { kind: 'demo', text: 'Demo data', title: 'Invented data' };
  // A live feed is said by the status button alone.
  if ((c && c.kind === 'live') || failed) return null;
  return c;
}
