// The full-screen documents of the Agents page, opened by clicking a box:
//   a worker       its task's Markdown file rendered, with the job's own spec,
//                  journal, result, log tail and cause alongside (right);
//   a coordinator  its projects, its tasks by state and its running workers;
//   the Orchestrator  its open vault requests and the orders it gave;
//   a task         the same document without a worker beside it (a link);
//   a report       a Markdown file that a job or a task names (a link).
// A task that needs the owner shows the question with its options, the
// recommendation and an Answer box. A "Raw" toggle shows the source. Esc or
// Back (in agents.js) returns to the canvas, to the same place.
// This module reads the open document and puts it in the page; docs-task.js,
// docs-job.js, docs-lanes.js and docs-report.js draw the kinds of document.

import { el, prefs } from '../app/util.js';
import { follow, openThing, readResult, roundUnderWay, awaitingRefresh } from '../app/store.js';
import { fetchDoc, pipe, findTask, refresh as refreshPipe, createLessons, patchAttributes } from './data.js';
import { workStore, onWork } from './work-store.js';
import { createResizer } from '../app/resize.js';
import { taskState } from './common.js';
import { none, skeleton, isTop, topName, errorParts } from './docs-parts.js';
import { taskView } from './docs-task.js';
import { createFold } from './docs-fold.js';
import { reportOf, reportView, readReports, noReports, createSoon } from './docs-report.js';
import { jobView, workerOfTask, patchLog } from './docs-job.js';
import { coordinatorView, orchestratorView, retimePasses } from './docs-lanes.js';
import { keep, former, forget, taskOf, partialView } from './docs-known.js';

export { specShown } from './docs-job.js';

const POLL = 5000;

/** @typedef {import('./docs-parts.js').DocParts} DocParts */
/** @typedef {Partial<DocParts> & { error?: boolean }} View the parts of the document drawn now */

/**
 * The documents of one page: what the views read, and what is open.
 * @typedef {import('./docs-parts.js').DocsState & {
 *   bar: (what: { title: any, kind: string, controls: HTMLElement[] }) => void,
 *   cur: { kind: string, id: string } | null,
 *   asked: number,
 *   refreshAsked: number,
 *   drawn: number,
 *   former: boolean,
 *   token: number,
 *   lastJSON: string,
 *   stamp: string,
 *   view: View | null,
 *   seek: boolean,
 *   kept: Map<string, number>,
 *   resume: number,
 *   shownTask: string,
 *   soon: ReturnType<typeof createSoon>,
 *   asking: number,
 *   rawBtn: HTMLElement,
 *   railEdge: HTMLElement,
 *   jobEdge: HTMLElement,
 *   fold: ReturnType<typeof createFold>,
 *   loop: ReturnType<typeof follow>,
 *   jobLoop: ReturnType<typeof follow>,
 * }} Docs
 */
// Of its counters, `asked` numbers the reads of a task or a job, `drawn` is the
// number of the newest one drawn and `token` makes the answers for an earlier
// show() stale. `former` is set while what is drawn was read at an earlier
// visit. `seek` is set while the page opening is to take the focus once drawn;
// `kept` is how far down each document opened before was, for Back, and
// `resume` where the one now opening starts. `shownTask` is the task drawn now,
// `soon` asks again for its reports while the list is not whole and `asking` is
// the timer of the open report or list.

const isLane = (kind) => kind === 'coordinator' || kind === 'orchestrator';

// In one column (the width of agents.css) the opened job stands between its
// task's question and the task's document: moved there, not only drawn there,
// so that the keyboard and a screen reader meet it in that order.
const ONE_COLUMN = matchMedia('(max-width: 1100px)');
function seatPane(page) {
  const pane = page.querySelector('.dc-jobpane');
  if (!pane) return;
  if (ONE_COLUMN.matches) page.querySelector('.dc-md').before(pane);
  else page.querySelector('.dc-rail > .dc-fold').after(pane);
}

// The focus that opening a page lost goes to its head, so that the keys start
// there; a head with nothing in it is not shown, and the page takes it. A page
// drawn only in part is about to be drawn anew: the focus waits for that.
function takeFocus(/** @type {Docs} */ docs) {
  const page = docs.seek && docs.root.querySelector('.dc-scroll:not(.is-part)');
  if (!page) return;
  docs.seek = false;
  if (document.activeElement && document.activeElement !== document.body) return;
  /** @type {HTMLElement} */ (page.classList.contains('is-bare') ? page : page.querySelector('.dc-head')).focus({ preventScroll: true });
}

// The page's title, kind and Raw switch go to the one bar; Back is the bar's.
function toBar(/** @type {Docs} */ docs, title, kind, raws) {
  docs.bar({ title, kind, controls: raws ? [docs.rawBtn] : [] });
}

function rawSwitch(/** @type {Docs} */ docs) {
  const btn = el('button.dc-raw', { type: 'button', 'aria-pressed': String(docs.raw), text: 'Raw' });
  btn.title = 'Markdown source';
  btn.addEventListener('click', () => {
    docs.raw = !docs.raw;
    prefs.set('agents.raw', docs.raw);
    btn.setAttribute('aria-pressed', String(docs.raw));
    if (docs.view && docs.view.redraw) docs.view.redraw();
  });
  return btn;
}

// A document read again is patched, not rebuilt: a part that reads the same
// stays in the page, with its selection and scroll, and an answer being
// written stays as it is.
const PARTS = /(^| )dc-(scroll|head|cols|main|rail|jobpane|jobbody|needs-host|worker)( |$)/;

/** @returns {[string, HTMLElement][]} */
function keyed(/** @type {Docs} */ docs, node) {
  const seen = new Map();
  // The right column's drag handle is not part of the document: it stays where it is.
  return [...node.childNodes]
    .filter((c) => c !== docs.railEdge && c !== docs.jobEdge)
    .map((c) => {
      const h = c.querySelector && c.querySelector(':scope > h3, :scope > h2');
      let k =
        c.nodeName + ' ' + (c.className || '') + ' ' + ((c.dataset && c.dataset.task) || '') + (h ? h.textContent.split(' · ')[0] : '');
      seen.set(k, (seen.get(k) || 0) + 1);
      k += ' ' + seen.get(k);
      return [k, c];
    });
}

// What stands for `old` and `next` without looking inside them, if one can.
function keptWhole(old, next) {
  const is = (cls) => old.nodeType === 1 && old.classList.contains(cls);
  // The same question stays as it is, with the choice, the words and an answer sent.
  // One drawn anew has taken up what was kept for its question.
  if (is('dc-needs')) return old.said === next.said || old.dataset.sending ? old : next;
  // Before the comparison: the tab not shown may have changed and read the same.
  if (is('dc-logsec') && patchLog(old, next)) return old;
  return old.isEqualNode(next) ? old : null;
}

function patchChildren(/** @type {Docs} */ docs, old, next) {
  const have = new Map(keyed(docs, old));
  let at = old.firstChild;
  for (const [k, child] of keyed(docs, next)) {
    const prev = have.get(k);
    have.delete(k);
    const use = prev ? patch(docs, prev, child) : child;
    if (use !== prev && prev) {
      if (at === prev) at = use;
      prev.replaceWith(use);
    }
    if (use === at) at = at.nextSibling;
    else old.insertBefore(use, at);
  }
  for (const gone of have.values()) if (!(gone.dataset && gone.dataset.sending)) gone.remove();
}

// Makes `old` read like `next`; returns the node that is to stand in the page.
function patch(/** @type {Docs} */ docs, old, next) {
  const whole = keptWhole(old, next);
  if (whole) return whole;
  if (next.nodeType !== 1 || !PARTS.test(next.className)) return next;
  patchAttributes(old, next);
  patchChildren(docs, old, next);
  return old;
}

// What the reader opened in the shown document is opened in the new one too.
function carry(old, next) {
  const tab = old.querySelector('.dc-tab[aria-selected="true"]');
  const same = tab && next.querySelector('.dc-tab[data-k="' + tab.dataset.k + '"]');
  if (same) same.click();
  const opened = [...old.querySelectorAll('details')].map((d) => d.open);
  next.querySelectorAll('details').forEach((d, i) => {
    if (i < opened.length) d.open = opened[i];
  });
}

// The right column's left edge widens and narrows it. The column lies in a grid
// that is drawn anew with each document, so the handle is in a box of its own
// over that column, and the width is set on the documents' root. A worker's
// column, which holds its job, has a width of its own.
function railHandle(root, { key, prop, cls, min, usual }) {
  const box = el('div.dc-railbox');
  // Both columns: the grid (1560px at most) without its padding and gap.
  const room = () => {
    const both = Math.min(1560, root.clientWidth) - 116;
    return { room: both, rest: 480, own: Math.min(usual, both) };
  };
  box.append(
    createResizer({
      main: root,
      panel: box,
      side: 'right',
      key,
      name: 'details',
      min,
      max: 760,
      prop,
      cls,
      handle: '.dc-resize',
      room,
      follow: true,
    }).root,
  );
  return box;
}

function seatHandle(/** @type {Docs} */ docs) {
  const cols = docs.root.querySelector('.dc-cols');
  const column = cols && cols.querySelector(':scope > .dc-rail');
  const want = column ? (docs.root.dataset.kind === 'job' ? docs.jobEdge : docs.railEdge) : null;
  for (const box of [docs.railEdge, docs.jobEdge]) if (box !== want) box.remove();
  if (want && want.parentNode !== cols) /** @type {Element} */ (cols).append(want);
}

// The document's columns in a box of their own that scrolls.
function pageOf(/** @type {DocParts} */ parts) {
  const scroll = el('div.dc-scroll');
  // The bar holds the title. What else the head says is the first of the
  // column's own content; a head with nothing else in it is not shown.
  if (!parts.head.querySelector(':scope > :not(.dc-title)')) scroll.classList.add('is-bare');
  if (parts.part) scroll.classList.add('is-part');
  parts.main.prepend(parts.head);
  scroll.append(el('div' + (parts.single ? '.dc-cols.is-single' : '.dc-cols'), null, parts.main, parts.rail || null));
  seatPane(scroll);
  scroll.tabIndex = parts.head.tabIndex = -1;
  return scroll;
}

// What the bar says of the document after its title.
function barKind(parts, kindWord, id, tag) {
  if (parts.retryBtn) return '';
  if (kindWord === 'job') return 'Worker ' + id;
  if (kindWord === 'task') return 'Task ' + tag;
  return tag === 'Agent' ? '' : tag;
}

function nameInBar(/** @type {Docs} */ docs, /** @type {DocParts} */ parts, kindWord) {
  const heading = parts.head.querySelector('h1');
  const idWord = parts.head.querySelector('.dc-id');
  const open = /** @type {{ kind: string, id: string }} */ (docs.cur);
  const title = heading ? heading.textContent : open.id;
  const word = idWord ? idWord.textContent : '';
  const tag = parts.count ? word + ' · ' + parts.count : word;
  toBar(docs, title, barKind(parts, kindWord, open.id, tag), !parts.noRaw);
}

// Another document takes the place of what was shown.
function replacePage(/** @type {Docs} */ docs, was, scroll) {
  const top = was && !was.classList.contains('is-part') ? was.scrollTop : docs.resume;
  docs.root.replaceChildren(scroll);
  seatHandle(docs);
  // Writing a scroll position lays the page out, even to say the top.
  if (top) scroll.scrollTop = top;
  takeFocus(docs);
}

// The same document read again: a log followed to its end stays at its end.
function patchPage(/** @type {Docs} */ docs, was, scroll) {
  carry(was, scroll);
  const log = was.querySelector('.dc-log');
  const pinned = !log || log.scrollTop + log.clientHeight >= log.scrollHeight - 4;
  const at = log ? log.scrollTop : 0;
  patch(docs, was, scroll);
  seatHandle(docs);
  const now = was.querySelector('.dc-log');
  if (now && (pinned || now !== log)) now.scrollTop = pinned ? now.scrollHeight : at;
}

/**
 * Puts a document in the page: patched when `doc` is the one shown already.
 * @param {Docs} docs
 * @param {DocParts} parts
 * @param {string} kindWord
 * @param {string} [doc] which document it is; none for the error card
 */
function frame(docs, parts, kindWord, doc) {
  const was = docs.root.querySelector('.dc-scroll');
  if (parts.rail) parts.rail.prepend(docs.fold.button());
  const scroll = pageOf(parts);
  parts.doc = doc;
  docs.root.dataset.kind = kindWord;
  const same = was && doc && docs.view && docs.view.doc === doc;
  docs.view = parts;
  nameInBar(docs, parts, kindWord);
  if (same) patchPage(docs, was, scroll);
  else replacePage(docs, was, scroll);
  docs.fold.paint();
}

// The error card; the poll does not rebuild it while nothing changed (so
// Retry keeps its focus), and Retry draws a fresh one.
function showError(/** @type {Docs} */ docs, kind, id, r, force, retry) {
  const parts = errorParts(kind, kind === 'report' ? reportOf(id).name : id, r, retry);
  if (docs.view && docs.view.error && docs.view.key === parts.key && !force) return;
  const hadFocus = document.activeElement && document.activeElement.classList && document.activeElement.classList.contains('dc-retry');
  frame(docs, parts, kind);
  docs.view = { error: true, key: parts.key };
  docs.lastJSON = '';
  if (hadFocus) parts.retryBtn.focus({ preventScroll: true });
}

// The pipeline has no such agent, or has not been read.
function missingLane(/** @type {Docs} */ docs, kind, id, first) {
  if (!pipe.loaded) {
    if (first) docs.root.replaceChildren(skeleton('Reading the agents…'));
    return;
  }
  // No data at all: say why in the feed's own words, not "no such agent".
  const r = pipe.error && !pipe.data ? { status: pipe.status, error: pipe.error } : { status: 404, error: 'No agent has this name.' };
  showError(docs, kind, id, r, first, () => {
    refreshPipe().then(() => load(docs, kind, id, docs.token, true));
  });
}

// Where each task an order made stands, and its state: the Orchestrator's
// chips show tasks of the other lanes.
const ordersOf = (lane) =>
  (lane.tasks || [])
    .flatMap((o) => o.children || [])
    .map((c) => {
      const f = findTask(pipe.data, c);
      return f && [c, f.lane.name, taskState(f.task)];
    });

// What a lane's document is drawn from, the running clocks left out.
function laneSignature(kind, id) {
  const top = kind === 'orchestrator';
  const lane = ((pipe.data && pipe.data.lanes) || []).find((l) => (top ? l.kind === 'orchestrator' : l.name === id));
  const orders = top && lane ? ordersOf(lane) : null;
  const vault = top ? workStore.data && workStore.data.vault : null;
  return JSON.stringify([lane, orders, vault], (k, v) =>
    k === 'beat_age_s' || k === 'duration_s' || k === 'expires_in_s' ? undefined : v,
  );
}

async function loadLane(/** @type {Docs} */ docs, kind, id, first) {
  const parts = kind === 'orchestrator' ? orchestratorView(docs) : coordinatorView(docs, id);
  if (!parts) {
    missingLane(docs, kind, id, first);
    return;
  }
  const sig = laneSignature(kind, id);
  if (sig === docs.lastJSON && !first) {
    if (kind === 'orchestrator') retimePasses(docs.root);
    return;
  }
  docs.lastJSON = sig;
  parts.redraw = () => load(docs, kind, id, docs.token, true);
  frame(docs, parts, kind, kind + ' ' + id);
}

// A page that is refused the reports names them in plain words.
const named = (/** @type {Docs} */ docs, d) => (docs.refused ? { ...d, documents: undefined } : d);

// The kind asked for says which document came; a worker's document is its
// task's document with the worker beside it.
function documentParts(/** @type {Docs} */ docs, kind, id, read, beside) {
  const data = named(docs, read);
  if (kind === 'task') return taskView(docs, data, id);
  if (kind === 'report') return reportView(docs, data, id);
  if (!beside) return jobView(docs, data, id);
  const task = /** @type {TaskDocument} */ (named(docs, beside.data));
  const parts = taskView(docs, task, String(data.task));
  workerOfTask(docs, parts, data, id, task);
  return parts;
}

// Draws what was read, and again from the same when the Raw switch asks.
function drawDocument(/** @type {Docs} */ docs, kind, id, data, tr) {
  const draw = () => {
    const parts = documentParts(docs, kind, id, data, tr);
    parts.redraw = draw;
    frame(docs, parts, kind, kind + ' ' + id);
  };
  draw();
}

// The task of a job that was read; null when it has none or cannot be read.
const taskIdOf = (kind, r) => (kind === 'job' && r.data && /^T-\d+$/.test(String(r.data.task || '')) ? String(r.data.task) : '');

// Whether the report's file is gone, or no longer one that is handed over.
const withdrawn = (kind, status) => kind === 'report' && (status === 404 || status === 413);

// Whether a document stands in the page that a reading of this status leaves
// there: not a part of one, and not one of an earlier visit that is gone now.
const holds = (/** @type {Docs} */ docs, status) => !!docs.view && !docs.view.error && !docs.view.part && !(docs.former && status === 404);

// The card for a document that could not be read; one that was read before
// stays on screen, but for a report that is withdrawn.
function unread(/** @type {Docs} */ docs, kind, id, r, first) {
  if (kind === 'report' && r.status === 403) refuse(docs);
  if (holds(docs, r.status) && !withdrawn(kind, r.status)) return;
  forget(kind, id);
  showError(docs, kind === 'job' ? 'step' : kind, id, r, first, () => load(docs, kind, id, docs.token, true, true));
}

// What a job or task is drawn from, the running clocks left out.
const signature = (data, tr) => JSON.stringify([data, tr && tr.data], (k, v) => (k === 'beat_age_s' || k === 'duration_s' ? undefined : v));

// Draws the document when it reads other than the one shown.
function drawIfChanged(/** @type {Docs} */ docs, kind, id, data, tr, first) {
  const sig = signature(data, tr);
  if (sig === docs.lastJSON && !first) return;
  docs.lastJSON = sig;
  docs.stamp = (kind === 'report' && data.stamp) || '';
  drawDocument(docs, kind, id, data, tr);
}

// The stamp of the report that is drawn, "" when none is: it is not sent again
// while its file is the same.
function drawnStamp(/** @type {Docs} */ docs, kind, first) {
  return !first && kind === 'report' && docs.view && !docs.view.error ? docs.stamp : '';
}

// Where the page knows a job's task already, it is asked for beside the job.
function askBeside(kind, id, click, signal) {
  const task = click && kind === 'job' ? taskOf(id) : '';
  return { task, read: task ? fetchDoc('task', task, '', true, signal) : null };
}

// The reading of the task beside a job that was read; null when it has none.
// `early` is what was asked beside the job.
async function taskBeside(kind, r, early, click, signal) {
  const task = taskIdOf(kind, r);
  if (!task) return null;
  return /** @type {DocAnswer<TaskDocument>} */ (await (task === early.task ? early.read : fetchDoc('task', task, '', click, signal)));
}

// Tells the bar how a reading went. A report that was not written since it was
// drawn (304) is read; a document that does not exist is no unread data, unless
// it is still shown, and a withdrawn report is not.
function noteReading(/** @type {Docs} */ docs, r, kind, id) {
  const missing = (r.status === 404 && !holds(docs, r.status)) || withdrawn(kind, r.status);
  readResult('agents/document', r.ok || r.status === 304 || missing ? '' : r.error, kind + '/' + id);
}

async function loadDocument(/** @type {Docs} */ docs, kind, id, t, first, click) {
  const my = ++docs.asked;
  const signal = docs.abort ? docs.abort.signal : undefined;
  // An answer older than the one drawn is dropped. One that is not is drawn
  // though another reading has begun since: on a busy machine there is always a
  // newer one.
  const stale = () => t !== docs.token || my < docs.drawn;
  // A background poll that finishes while a Refresh waits for its answer or
  // has queued its own reread leaves follow-up reads to that round.
  const superseded = () => !click && (awaitingRefresh() || my <= docs.refreshAsked);
  const early = askBeside(kind, id, click, signal);
  const r = await fetchDoc(kind, id, drawnStamp(docs, kind, first), click, signal);
  if (stale() || r.aborted) return;
  if (!settled(docs, kind, id, r, my, first)) return;
  if (superseded()) return;
  const tr = await taskBeside(kind, r, early, click, signal);
  if (stale() || (tr && tr.aborted)) return;
  if (superseded()) return;
  docs.drawn = my;
  drawRead(docs, kind, id, r, tr, first);
}

// Tells the bar how a reading went; true when it brought a document to draw.
function settled(/** @type {Docs} */ docs, kind, id, r, /** @type {number} */ my, first) {
  noteReading(docs, r, kind, id);
  if (r.status === 304) docs.drawn = my;
  else if (!r.ok) {
    docs.drawn = my;
    unread(docs, kind, id, r, first);
  }
  return r.ok;
}

// Draws what was read of a document and of the task beside it, and follows the task's reports.
function drawRead(/** @type {Docs} */ docs, kind, id, r, tr, first) {
  const beside = tr && tr.ok ? tr : null;
  keep(kind, id, { data: r.data, tr: beside });
  drawIfChanged(docs, kind, id, r.data, beside, first);
  docs.former = false;
  const shown = /** @type {TaskDocument | null} */ (kind === 'task' ? r.data : tr && tr.data);
  if (!shown) return;
  docs.shownTask = String(shown.task);
  followReports(docs, docs.shownTask);
}

// This device may not have the reports: they are not asked for again, a list
// read before goes, and what is drawn names them in plain words.
function refuse(/** @type {Docs} */ docs) {
  if (docs.refused) return;
  docs.refused = true;
  docs.reports = noReports();
  docs.soon.stop();
  if (docs.view && docs.view.redraw) docs.view.redraw();
}

// The list of the shown task's reports, drawn beside it when it is another than
// the one shown, and asked for again soon while it is not whole.
async function followReports(/** @type {Docs} */ docs, /** @type {string} */ task) {
  if (docs.refused) return;
  const said = await readReports(docs, task);
  if (!said) return;
  if (said.refused) {
    refuse(docs);
    return;
  }
  // Also after the task was left and opened again meanwhile: the reading that
  // asked is the only one that hears of the answer.
  if (said.changed && docs.view && docs.view.redraw) docs.view.redraw();
  if (docs.shownTask !== task) return;
  if (!said.more || document.hidden) docs.soon.stop();
  else docs.soon.plan(said.fresh, () => document.hidden || roundUnderWay() || followReports(docs, task));
}

// Nothing tells of a report file that was written or removed, so the open report
// and the list beside a task, an empty one too, are asked for every POLL, also
// while the stream is up. While it is down the document's own readings ask at
// that rate.
function askReports(/** @type {Docs} */ docs) {
  // A round of Refresh reads the list itself, after its answer.
  if (document.hidden || docs.refused || !docs.cur || !docs.loop.pushing() || roundUnderWay()) return;
  if (docs.cur.kind === 'report') docs.loop.now();
  else if (docs.shownTask) followReports(docs, docs.shownTask);
}

// Another document, or none: nothing more is asked for the task that was shown.
function leaveTask(/** @type {Docs} */ docs) {
  // What the page left still reads is ended, here and at the server.
  if (docs.abort) docs.abort.abort();
  docs.abort = null;
  clearInterval(docs.asking);
  docs.shownTask = '';
  docs.soon.stop();
}

// `t` is the show() the reading is for, `first` whether it is that one's first
// and `click` whether the reader has just asked for it.
function load(/** @type {Docs} */ docs, kind, id, t, first, click = false) {
  return isLane(kind) ? loadLane(docs, kind, id, first) : loadDocument(docs, kind, id, t, first, click);
}

// What the page holds of a job or a task already stands there at once. True
// when that is a whole document, read at an earlier visit.
function drawKnown(/** @type {Docs} */ docs, kind, id) {
  if (kind !== 'job' && kind !== 'task') return false;
  const had = former(kind, id);
  if (had) {
    docs.former = true;
    docs.lastJSON = signature(had.data, had.tr);
    drawDocument(docs, kind, id, had.data, had.tr);
    return true;
  }
  const parts = partialView(docs, kind, id);
  if (parts) frame(docs, parts, kind);
  return false;
}

const poll = (/** @type {Docs} */ docs) => (docs.cur ? load(docs, docs.cur.kind, docs.cur.id, docs.token, false) : undefined);

function watchSources(/** @type {Docs} */ docs) {
  // Read again when the server says the work changed, else on the timer.
  docs.loop = follow('pipeline', () => poll(docs), POLL, { eager: true });
  // A worker's log and journal are written without the pipeline changing.
  docs.jobLoop = follow('job', () => poll(docs), POLL, { eager: true });
  // The lessons of an open coordinator follow the memory.
  docs.follower = createLessons({
    box: (name) => docs.root.querySelector('.dc-lessons[data-name="' + CSS.escape(name) + '"]'),
    none,
    every: POLL,
  });
  onWork(() => {
    if (docs.cur && docs.cur.kind === 'orchestrator' && docs.view) poll(docs);
  });
}

// Keeps how far down the document left was, and finds where the next one starts.
function rememberPlace(/** @type {Docs} */ docs, kind, id, returning) {
  const left = docs.root.querySelector('.dc-scroll');
  if (docs.cur && left) docs.kept.set(docs.cur.kind + '/' + docs.cur.id, left.scrollTop);
  docs.resume = returning ? docs.kept.get(kind + '/' + id) || 0 : 0;
}

// returning: Back leads here, so the document is where it was left.
function show(/** @type {Docs} */ docs, kind, id, returning) {
  rememberPlace(docs, kind, id, returning);
  leaveTask(docs);
  docs.abort = new AbortController();
  docs.token++;
  docs.seek = false;
  docs.cur = { kind, id };
  docs.curJob = kind === 'job' ? id : '';
  docs.lastJSON = '';
  docs.view = null;
  docs.former = false;
  openThing('agents/document', kind + '/' + id);
  openThing('agents/lessons', kind === 'coordinator' ? id : '');
  docs.asking = setInterval(() => askReports(docs), POLL);
  const name = kind === 'report' ? reportOf(id).name : id;
  const shown = kind === 'orchestrator' ? topName() : name;
  docs.root.replaceChildren(skeleton('Opening ' + shown + '…'));
  toBar(docs, shown, '', false);
  docs.root.dataset.kind = kind;
  docs.fold.paint(true);
  if (kind === 'coordinator') docs.follower.watch();
  else docs.follower.stop();
  if (isLane(kind) && !pipe.loaded) {
    // wait for the pipeline: pipelineChanged() draws it
    docs.loop.watch();
    return;
  }
  load(docs, kind, id, docs.token, !drawKnown(docs, kind, id), true);
  docs.loop.watch();
  if (kind === 'job') docs.jobLoop.watch();
  else docs.jobLoop.stop();
}

function hide(/** @type {Docs} */ docs) {
  docs.loop.stop();
  docs.jobLoop.stop();
  docs.follower.stop();
  leaveTask(docs);
  docs.token++;
  docs.cur = null;
  docs.view = null;
  docs.kept.clear();
  openThing('agents/document', '');
  openThing('agents/lessons', '');
  docs.root.replaceChildren();
}

// The pipeline was read again: a coordinator document is drawn from it, and
// a task drawn before it learns whose lane it is in.
function pipelineChanged(/** @type {Docs} */ docs) {
  const view = docs.view;
  if (view && view.redraw && view.lane && view.leads !== isTop(view.lane)) view.redraw();
  if (docs.cur && isLane(docs.cur.kind)) load(docs, docs.cur.kind, docs.cur.id, docs.token, !docs.view);
}

/**
 * The documents of the Agents page, in a box of their own in `host`; `bar` is
 * told each document's title, kind and controls.
 * @param {{ host: Element, bar: Docs['bar'] }} options
 */
export function createDocs({ host, bar }) {
  const root = el('div.dc');
  host.append(root);
  const docs = /** @type {Docs} */ ({
    root,
    bar,
    raw: prefs.get('agents.raw', false),
    curJob: '',
    reports: noReports(),
    refused: false,
    abort: null,
    cur: null,
    asked: 0,
    refreshAsked: 0,
    drawn: 0,
    former: false,
    token: 0,
    lastJSON: '',
    stamp: '',
    view: null,
    seek: false,
    kept: new Map(),
    resume: 0,
    shownTask: '',
  });
  docs.answered = () =>
    setTimeout(() => {
      refreshPipe();
      poll(docs);
    }, 400);
  // Up to the rate at which a list on the screen is asked for anyway.
  docs.soon = createSoon(() => POLL);
  // A hidden page asks for nothing; coming back reads the task, and with it the list.
  document.addEventListener('visibilitychange', () => document.hidden && docs.soon.stop());
  docs.rawBtn = rawSwitch(docs);
  // The window crossed the width of one column: the job moves, the focus with it.
  ONE_COLUMN.addEventListener('change', () => {
    const at = /** @type {HTMLElement | null} */ (document.activeElement);
    seatPane(root);
    if (at && root.contains(at)) at.focus({ preventScroll: true });
  });
  docs.railEdge = railHandle(root, { key: 'v3.docs.railW', prop: '--dc-rw', cls: 'has-rw', min: 300, usual: 380 });
  docs.jobEdge = railHandle(root, { key: 'v3.docs.jobRailW', prop: '--dc-jw', cls: 'has-jw', min: 420, usual: 560 });
  docs.fold = createFold(root, ONE_COLUMN);
  watchSources(docs);

  return {
    focusPage() {
      docs.seek = true;
      takeFocus(docs);
    },
    show: (kind, id, returning) => show(docs, kind, id, returning),
    hide: () => hide(docs),
    // Refresh: the open document and its lessons are read again.
    reread() {
      if (!docs.cur) return undefined;
      docs.refreshAsked = docs.asked;
      return Promise.all([docs.loop.reread(), docs.cur.kind === 'coordinator' ? docs.follower.reread() : null]);
    },
    pipelineChanged: () => pipelineChanged(docs),
    foldColumn: () => docs.fold.toggle(),
  };
}
