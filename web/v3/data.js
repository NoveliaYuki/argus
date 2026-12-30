// The Pipeline's data: GET /api/v3/pipeline, read while somebody listens and
// the page is visible: when the server says it changed, and on a timer as the
// fallback. Nothing is invented: before the
// first answer `pipe.data` is null; a failed request keeps the last data and
// sets `pipe.error` (and the status the server sent).

import { fetchJSON, follow, readResult } from '../app/store.js';
import { el, now, shortDuration, dateWords, excerptWords, asRecord } from '../app/util.js';
import { answersRead, asOf } from './answers.js';
import { shaped, PIPELINE, DOCS, GRAPH, REPORTS } from './shapes.js';
import { cutHeight, rowsHeight } from '../app/rows.js';

export const pipe = {
  data: /** @type {Pipeline | null} */ (null),
  error: '',
  status: 0,
  source: '',
  at: 0,
  loaded: false,
  cause: /** @type {unknown} */ (null),
};

const subs = new Set();
const EVERY = 5000;
const CLOCKS = /"(generated_at|now|\w*(age|fresh)_s)":("[^"]*"|[0-9.]+|null),?/g;
let drawn = '';
let drawnAt = 0;
let frame = 0;

function emit() {
  for (const fn of [...subs]) {
    try {
      fn(pipe);
    } catch (err) {
      console.error(err);
    }
  }
}

// The status of a reading that failed: the one the server sent, 0 when nothing
// answered (fetchJSON says so with `lost`), 200 for an answer of no use.
const statusOf = (err) => (err && err.status) || (err && err.lost ? 0 : 200);

// Tells the listeners, at most once per frame, and only when the answer says
// something else (or long enough ago that the ages drawn from it have moved).
function publish() {
  const next = JSON.stringify([pipe.data, pipe.error, pipe.status, pipe.source]).replace(CLOCKS, '');
  if (next === drawn && now() - drawnAt < 30000) return;
  drawn = next;
  const tell = () => {
    frame = 0;
    drawnAt = now();
    emit();
  };
  if (document.hidden) tell();
  else if (!frame) frame = requestAnimationFrame(tell);
}

let under = /** @type {Promise<void> | null} */ (null);
/** The reading under way, or null. It resolves when that one is in, whatever is asked for behind it. */
export const reading = () => under;

function load() {
  const began = now();
  pipe.asked = performance.now();
  under = fetchJSON('/api/v3/pipeline' + (pipe.query || ''))
    .then((d) => {
      if (!d || typeof d !== 'object' || !Array.isArray(d.lanes)) throw new Error('The answer is not a pipeline.');
      shaped(d, PIPELINE);
      pipe.data = d;
      pipe.error = '';
      pipe.status = 200;
      pipe.cause = null;
      pipe.source = d.source || '';
      pipe.at = now();
      answersRead(
        d.lanes.flatMap((l) => l.tasks || []),
        asOf(began, d),
      );
    })
    .catch((err) => {
      pipe.error = String((err && err.message) || err || 'no answer');
      pipe.status = statusOf(err);
      pipe.cause = err;
      if (err && err.body && err.body.source) pipe.source = err.body.source;
    })
    .then(() => {
      under = null;
      pipe.loaded = true;
      // An answer can be good and still hold an old reading: the bar says that too.
      const age = (pipe.data && pipe.data.fresh_s) || 0;
      readResult(
        'agents/pipeline',
        pipe.error || (age >= 60 ? 'The agent system has not reported for ' + shortDuration(age * 1000) + '.' : ''),
      );
      publish();
    });
  return under;
}

const loop = follow('pipeline', load, EVERY, { eager: true });

/** Reads the pipeline anew and returns the store. */
export function refresh() {
  return loop.reread().then(() => pipe);
}

/**
 * Calls fn(pipe) now when something was read, and after every reading.
 * @param {(store: typeof pipe) => void} fn
 * @returns {() => void} stops listening
 */
export function onPipe(fn) {
  subs.add(fn);
  if (pipe.loaded) {
    try {
      fn(pipe);
    } catch (err) {
      console.error(err);
    }
  }
  if (subs.size === 1) {
    loop.watch();
    if (!pipe.loaded || (now() - pipe.at > EVERY && !loop.pushing())) loop.now();
  }
  return () => {
    subs.delete(fn);
    if (!subs.size) loop.stop();
  };
}

/** Whether the pipeline is being read: what is held of it is the server's newest. */
export const pipeWatched = () => subs.size > 0;

// Whether a read was ended by its page's AbortController: nothing went wrong.
const aborted = (/** @type {any} */ err) => !!err && err.name === 'AbortError';

// How what is held under the stamp `have` is asked for: the server may then answer 304 without asking its source.
const unless = (/** @type {string | undefined} */ have) => (have ? { headers: { 'If-None-Match': '"' + have + '"' } } : undefined);

// Where a document is read. A report's id is its job or task and its name. With
// `click` the server is told that the reader waits for this one.
function addressOf(kind, id, have, click) {
  if (kind !== 'report') return '/api/v3/' + kind + '/' + encodeURIComponent(id) + (click ? '?click' : '');
  const at = id.indexOf('/');
  const named = '/api/v3/document/' + encodeURIComponent(id.slice(0, at)) + '?name=' + encodeURIComponent(id.slice(at + 1));
  return have ? named + '&have=' + encodeURIComponent(have) : named;
}

/**
 * The reports of a task's jobs, the newest first; `partial` says that not every
 * job was read and `unread` how many were not, `last` how many jobs were looked through when older ones were
 * left out (else 0). False when this device may not have the list (403), null
 * when it could not be read. With `have`, the stamp of the list that is held,
 * one that reads the same is 'same'. With `click` the server is told that the reader waits for it; `signal`
 * ends the request when the page that asked is left ('aborted').
 * @param {string} task
 * @param {string} [have]
 * @param {boolean} [click]
 * @param {AbortSignal} [signal]
 * @returns {Promise<{ list: ListedReport[], partial: boolean, unread: number, last: number, stamp: string } | 'same' | 'aborted' | false | null>}
 */
export async function fetchReports(task, have, click, signal) {
  const at = '/api/v3/documents/' + encodeURIComponent(task);
  const query = [have ? 'have=' + encodeURIComponent(have) : '', click ? 'click' : ''].filter(Boolean).join('&');
  try {
    return listOf(await fetchJSON(query ? at + '?' + query : at, { ...unless(have), signal }));
  } catch (err) {
    return unlisted(err);
  }
}

// The list of reports an answer holds, null when it holds none.
function listOf({ documents, partial, unread, last, stamp }) {
  if (!Array.isArray(documents)) return null;
  return {
    list: shaped(documents, REPORTS),
    partial: partial === true,
    unread: Number(unread) || 0,
    last: Number(last) || 0,
    stamp: String(stamp || ''),
  };
}

// What a list that was not read comes to: the same, ended, refused or unread.
function unlisted(/** @type {any} */ err) {
  if (err.status === 304) return 'same';
  if (aborted(err)) return 'aborted';
  return err.status === 403 ? false : null;
}

/**
 * A document's data (a task, a job or a report): { ok, data, error, status }.
 * With `have`, the stamp of the report that is drawn, one that was not written
 * since is no data and status 304. `click`: the reader has just opened it. `signal` ends the request when
 * the page that asked is left: the answer is then `aborted`.
 * @template {keyof V3Documents} K
 * @param {K} kind
 * @param {string} id
 * @param {string} [have]
 * @param {boolean} [click]
 * @param {AbortSignal} [signal]
 * @returns {Promise<DocAnswer<V3Documents[K]>>}
 */
export async function fetchDoc(kind, id, have, click, signal) {
  const began = now();
  try {
    const d = await fetchJSON(addressOf(kind, id, have, click), { ...unless(have), signal });
    if (!d || typeof d !== 'object' || Array.isArray(d)) throw new Error('unexpected answer');
    shaped(d, DOCS[kind]);
    if (kind === 'task' && 'needs_owner' in d) answersRead([{ task: id, needs_owner: d.needs_owner }], asOf(began, d));
    return { ok: true, data: d, error: '', status: 200 };
  } catch (err) {
    return notRead(err);
  }
}

// What a document that was not read comes to.
/** @returns {{ ok: false, data: null, error: string, status: number, body?: unknown, aborted?: boolean }} */
function notRead(/** @type {any} */ err) {
  if (aborted(err)) return { ok: false, data: null, error: '', status: 0, aborted: true };
  return { ok: false, data: null, error: String((err && err.message) || err), status: statusOf(err), body: err && err.body };
}

/**
 * The task a pipeline holds, with its lane.
 * @param {Pipeline | null} data
 * @param {string} id
 */
export function findTask(data, id) {
  for (const lane of (data && data.lanes) || []) {
    for (const t of lane.tasks || []) if (t.task === id) return { task: t, lane };
  }
  return null;
}

/**
 * The task that owns a job, from the pipeline.
 * @param {Pipeline | null} data
 * @param {string} job
 */
export function findStep(data, job) {
  for (const lane of (data && data.lanes) || []) {
    for (const t of lane.tasks || []) {
      for (const s of t.steps || []) if (s.job === job) return { step: s, task: t, lane };
    }
  }
  return null;
}

// Two pages that ask for one report in the same turn share the answer.
const asking = /** @type {Map<string, Promise<ReportAnswer>>} */ (new Map());

/**
 * A report (docs/v3/REPORTS-API.md). The answer always says its state; a
 * server without the route is "unavailable", one that does not answer
 * "unknown".
 * @param {string} path
 */
export function readReport(path) {
  let answer = asking.get(path);
  if (!answer) {
    answer = askReport(path);
    asking.set(path, answer);
    setTimeout(() => asking.delete(path));
  }
  return answer;
}

/** @returns {Promise<ReportAnswer>} */
async function askReport(/** @type {string} */ path) {
  try {
    const d = await fetchJSON('/api/v3/reports/' + path);
    return d && typeof d.state === 'string' ? d : { state: 'unreadable', error: 'not a report answer' };
  } catch (err) {
    return { state: err && err.status === 404 ? 'unavailable' : 'unknown', error: String((err && err.message) || err) };
  }
}

/**
 * The saved weeks: the list is read each time, one week only until it is known
 * to be saved (that never changes).
 */
export function createWeeks() {
  const kept = /** @type {Map<string, ReportAnswer>} */ (new Map());
  return {
    list: () => readReport('weeks'),
    kept: (/** @type {string} */ key) => kept.get(key) || null,
    async week(/** @type {string} */ key) {
      const have = kept.get(key);
      if (have && have.week?.origin === 'saved') return have;
      const d = await readReport('weeks/' + key);
      if (d.state === 'ok' && d.week) kept.set(key, d);
      else kept.delete(key);
      return d;
    },
  };
}

// A box that scrolls inside a page ends after a whole row, not through one: its
// height comes down from the stylesheet's cap (--cap) to the last row that fits.
// One the stylesheet gives no scroll bar (--end: cut) ends through a row.
// With a part opened in it, it keeps the cap: the opened row needs the room.
const BOXES = '.v3o-table-wrap.tall, .v3s-scroll, .v3s-tall, .v3s-log';

function wholeRows(box) {
  if (!box.clientWidth) return; // not shown: it is measured when it is
  const style = getComputedStyle(box);
  const cap = parseFloat(style.getPropertyValue('--cap'));
  const ends = style.getPropertyValue('--end').trim() === 'cut' ? cutHeight : rowsHeight;
  const height =
    cap && !box.querySelector('details[open], [aria-expanded="true"]')
      ? ends(box, cap, box.querySelectorAll(':scope > li, tbody > tr'))
      : '';
  if (box.style.maxHeight !== height) box.style.maxHeight = height;
}

// Measured again when the box or its table changes size: another width wraps the
// rows otherwise, a part is opened, the page is shown again.
// Made with the first page of cards: the module is also read where there is no
// page to watch.
let watcher = /** @type {ResizeObserver | null} */ (null);
const sizes = () =>
  watcher ||
  (watcher = new ResizeObserver((seen) =>
    requestAnimationFrame(() => {
      for (const { target } of seen) {
        const box = target.closest(BOXES);
        if (box && box.isConnected) wholeRows(box);
        else /** @type {ResizeObserver} */ (watcher).unobserve(target);
      }
    }),
  ));

// Charts are painted at once, at the widths their hosts have in the new grid.
function paintCharts(grid, fits) {
  const here = fits.filter((f) => grid.contains(f.host));
  const widths = here.map((f) => f.width());
  here.forEach((f, i) => f.redraw(widths[i]));
}

// The shown grid takes what reads differently card by card; with other cards
// than before, the new grid takes its place.
function takeOver(shown, grid) {
  const cards = (g) => [...g.querySelectorAll('.v3o-card')];
  const old = new Map(cards(shown).map((c) => [c.id, c]));
  const fresh = cards(grid);
  if (fresh.length === old.size && fresh.every((c) => old.has(c.id))) {
    for (const c of fresh) patchNode(old.get(c.id), c);
    grid.remove();
  } else {
    grid.style.visibility = '';
    shown.remove();
  }
}

function watchBoxes(live) {
  for (const box of live.querySelectorAll(BOXES)) {
    sizes().observe(box);
    if (box.firstElementChild && box.firstElementChild.tagName === 'TABLE') sizes().observe(box.firstElementChild);
  }
}

/**
 * A new drawing of a page of cards takes the place of the shown one card by
 * card: a card stays in the page and only what reads differently in it changes,
 * so its selection, scroll and focus stay.
 * @param {any} shown the grid in the page; null when `grid` is already there and only its charts wait
 * @param {any} grid the new one
 * @param {any[]} fits the pages' charts, each with its `host`
 * @param {(() => void) | null} [finish] called once a new drawing has its charts
 * @returns {any[]} the charts still in the page
 */
export function swapCards(shown, grid, fits, finish) {
  if (shown) {
    grid.style.visibility = 'hidden';
    shown.after(grid);
  }
  paintCharts(grid, fits);
  if (shown && finish) finish();
  // Before the patching: what it copies has the heights already.
  grid.querySelectorAll(BOXES).forEach(wholeRows);
  if (shown) takeOver(shown, grid);
  watchBoxes(grid.isConnected ? grid : shown);
  return fits.filter((f) => f.host.isConnected || (f.stop(), false));
}

/**
 * Makes the attributes of `old` those of `next`.
 * @param {Element} old
 * @param {Element} next
 */
export function patchAttributes(old, next) {
  for (const a of [...old.attributes]) if (!next.hasAttribute(a.name)) old.removeAttribute(a.name);
  for (const a of next.attributes) if (old.getAttribute(a.name) !== a.value) old.setAttribute(a.name, a.value);
}

// Puts `next` where `old` stands; the focus goes to the same place in it.
function replaceNode(old, next) {
  const focusable = (n) => [...n.querySelectorAll('[tabindex]')];
  const at = old.nodeType === 1 ? focusable(old).indexOf(document.activeElement) : -1;
  old.replaceWith(next);
  const same = at >= 0 && focusable(next)[at];
  if (same) same.focus({ preventScroll: true });
}

// Makes `old` read like `next`, keeping every node that can stay. A chart is
// taken whole (its redrawing belongs to its own element).
function patchNode(old, next) {
  if (old.isEqualNode(next)) return;
  if (old.nodeType === 3 && next.nodeType === 3) {
    old.nodeValue = next.nodeValue;
    return;
  }
  if (old.nodeName !== next.nodeName || old.nodeType !== 1 || old.classList.contains('v3u-chart')) {
    replaceNode(old, next);
    return;
  }
  patchAttributes(old, next);
  const have = [...old.childNodes];
  const want = [...next.childNodes];
  want.forEach((c, i) => (i < have.length ? patchNode(have[i], c) : old.append(c)));
  for (const gone of have.slice(want.length)) gone.remove();
}

// The lessons of a coordinator, or why there are none; `none` draws an empty line.
function lessonsBox({ name, ids }, answer, none) {
  const next = el('div.dc-lessons', { 'data-name': name });
  if (answer.err) {
    // The cause stands inside the sentence: without its own full stop.
    const cause = String(answer.err.message || '').replace(/\.$/, '');
    next.append(none('Memory is not available here' + (cause ? ' (' + cause + ')' : '') + '.'));
    return next;
  }
  const notes = answer.nodes
    .filter((n) => n.kind === 'lesson' && (n.owner === name || ids.has(n.task)))
    .sort((a, b) => String(b.date).localeCompare(String(a.date)))
    .slice(0, 6);
  if (!notes.length) next.append(none('No lessons are written down for this coordinator yet.'));
  for (const n of notes) {
    next.append(
      el(
        'a.dc-lesson',
        { href: '#/memory/' + encodeURIComponent(n.id) },
        el('b', { text: n.title }),
        el('span.dc-muted', { text: [n.namespace, dateWords(n.date)].filter(Boolean).join(' · ') }),
        n.excerpt ? el('span', { text: excerptWords(n.excerpt) }) : null,
      ),
    );
  }
  return next;
}

/**
 * The memory's notes. An answer that is no graph is a failed reading; a null
 * list is the server's word for no notes.
 *
 * @returns {Promise<LessonsAnswer>}
 */
export async function readLessons() {
  try {
    const graph = asRecord(await fetchJSON('/api/v3/memory/graph'));
    if (graph.nodes !== null && !Array.isArray(graph.nodes)) throw new Error("The monitor's answer is not readable.");
    shaped(graph, GRAPH);
    return { nodes: graph.nodes || [] };
  } catch (err) {
    return { err: err || {} };
  }
}

/**
 * The lessons of the open coordinator, read from the memory when it is opened
 * and again when the memory changes. The lessons shown stay until then.
 * @param {object} of
 * @param {(name: string) => Element | null} of.box the page's box of that coordinator
 * @param {(text: string) => Node} of.none a line that says it is empty
 * @param {number} of.every how often the memory is read without a push, in ms
 */
export function createLessons({ box, none, every }) {
  let shown = /** @type {{ name: string, ids: Set<string | null> } | null} */ (null); // a note of no task has null
  let answer = /** @type {LessonsAnswer | null} */ (null); // the last reading of the memory
  let asked = 0; // the newest reading; the answer of an older one is dropped

  function paint() {
    if (!shown || !answer) return;
    const next = lessonsBox(shown, answer, none);
    const into = box(shown.name);
    if (into && !into.isEqualNode(next)) into.replaceChildren(...next.childNodes);
  }

  async function read() {
    if (!shown) return;
    const mine = ++asked;
    const got = await readLessons();
    if (mine !== asked) return;
    readResult('agents/lessons', got.err && (got.err.message || 'failed'), shown.name);
    // The lessons shown before stay when a reading fails.
    if (!got.err || !answer || answer.err) answer = got;
    paint();
  }

  const loop = follow('memory', read, every, { eager: true });
  return {
    // The same coordinator drawn again is filled from the last reading, once
    // the new drawing is in the page.
    show(name, ids) {
      const opened = !shown || shown.name !== name;
      shown = { name, ids };
      if (!opened) return Promise.resolve().then(paint);
      answer = null;
      return read();
    },
    reread: () => loop.reread(),
    watch: () => loop.watch(),
    stop() {
      loop.stop();
      shown = null;
      answer = null;
      asked++;
    },
  };
}
