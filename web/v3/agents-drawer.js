// The details drawer of the Agents canvas: click a card and a panel slides in
// from the right (Escape or the close button closes it).
//   worker      its task (id, title, what "done" means and how far it is), the job
//               kind, state, running time, model and the latest note
//   coordinator what it needs from the owner (each open question with its options,
//               answerable), its open tasks, the orders it was given, vault requests
//   top box     the questions of tasks no coordinator has, its open tasks and the
//               orders it gave
// The data is what the task and job documents read: /api/v3/task/{id} and
// /api/v3/job/{id}, plus the pipeline the canvas is drawn from.

import { el, now, ms, longDuration } from '../app/util.js';
import { follow, openThing, readResult } from '../app/store.js';
import { createResizer } from '../app/resize.js';
import { fetchDoc, pipe, findTask, refresh } from './data.js';
import { routeOf, statusKey, yesText } from './common.js';
import { renderMarkdown } from './markdown.js';
import { answerTakesWords } from './work-store.js';
import { answerable, askedOf } from './answers.js';

const OPEN_STATES = new Set(['planned', 'active', 'waiting', 'needs_owner']);
const STATE_WORD = { running: 'Running', idle: 'Idle', waiting: 'Waiting', finished: 'Finished', failed: 'Failed', died: 'Died' };
const ENDED = { succeeded: 'finished', failed: 'failed', died: 'died' };
const POLL = 5000;

// A running time to the second, also after an hour, so that it is seen to count.
const runFor = (d) => longDuration(d) + (d >= 3600000 ? ' ' + (Math.floor(d / 1000) % 60) + 's' : '');

// A question whose answer is on its way stays until the server has said.
// So does the section it stands in.
const sending = (n) => n.nodeType === 1 && (!!n.dataset.sending || !!n.querySelector('[data-sending]'));

/** An element as the panel holds it; a question keeps what it was drawn from.
 *  @typedef {HTMLElement & { said?: string }} Kept */

/** @returns {[string, Kept][]} */
function keyed(node) {
  const seen = new Map();
  return [...node.childNodes].map((c) => {
    const k = c.nodeType === 1 ? c.nodeName + ' ' + c.className + ' ' + (c.dataset.key || '') : '#text';
    seen.set(k, (seen.get(k) || 0) + 1);
    return [k + ' ' + seen.get(k), c];
  });
}

const isQuestion = (c) => c.nodeType === 1 && c.classList.contains('ag-dr-q');

// Makes one node that stays read like `n`: its text, or its attributes and what is in it.
function bring(c, n) {
  if (c.nodeType === 3) {
    if (c.nodeValue !== n.nodeValue) c.nodeValue = n.nodeValue;
    return;
  }
  for (const a of [...c.attributes]) if (!n.hasAttribute(a.name)) c.removeAttribute(a.name);
  for (const a of n.attributes) if (c.getAttribute(a.name) !== a.value) c.setAttribute(a.name, a.value);
  patch(c, n);
}

function dropGone(/** @type {Map<string, Kept>} */ have, /** @type {[string, Kept][]} */ want) {
  const wanted = new Set(want.map(([k]) => k));
  for (const [k, c] of have) if (!wanted.has(k) && !sending(c)) c.remove();
}

// Makes `old` read like `next`, keeping every node that can stay (matched by
// data-key, else by tag and class in turn), so selection, scroll and focus
// stay. A question is taken whole: its listeners belong to its own task.
function patch(old, next) {
  const want = keyed(next);
  const have = new Map(keyed(old));
  dropGone(have, want);
  let at = old.firstChild;
  for (const [k, n] of want) {
    let c = have.get(k) || n;
    if (isQuestion(c)) {
      if (c.said !== n.said && !sending(c)) {
        if (at === c) at = n;
        c.replaceWith(n);
        c = n;
      }
    } else if (c !== n) bring(c, n);
    if (c === at) at = at.nextSibling;
    else old.insertBefore(c, at);
  }
}

/** A box with the open vault requests made for it.
 *  @typedef {AgentBox & { vaultFor?: VaultRequest[] }} Shown */
/** The panel: its elements and what it shows.
 *  @typedef {ReturnType<typeof newDrawer>} Drawer */

// The left edge widens and narrows it. It lies over the diagram, which keeps its
// place; 380px of it stay free (200px in a window under 900px), else the usual width.
const room = (/** @type {Drawer} */ dr) => {
  const both = dr.host.getBoundingClientRect().width;
  return { room: both, rest: window.innerWidth < 900 ? 200 : 380, own: Math.min(400, both * 0.92) };
};

const handleOf = (/** @type {Drawer} */ dr) =>
  createResizer({
    main: dr.host,
    target: dr.root,
    panel: dr.root,
    side: 'right',
    key: 'v3.agents.drawerW',
    name: 'details',
    min: 300,
    max: 760,
    prop: '--ag-dw',
    cls: 'has-dw',
    handle: '.ag-dr-resize',
    room: () => room(dr),
    follow: true,
  });

const clock = (/** @type {Drawer} */ dr) => dr.awayAt || now();

const row = (k, v) =>
  v == null || v === '' ? null : el('div.ag-dr-row', { 'data-key': k }, el('span.ag-dr-k', { text: k }), el('span.ag-dr-v', null, v));
const sec = (title, ...kids) =>
  el('section.ag-dr-sec', { 'data-key': title.replace(/ \(\d+\)$/, '') }, el('h3', { text: title }), ...kids.filter(Boolean));
const none = (t) => el('p.ag-dr-none', { text: t });

const taskLink = (id, title) =>
  el('a.ag-dr-task', { href: routeOf('task', id), 'data-key': id }, el('b', { text: id }), el('span', { text: title || '' }));
const doneMeans = (t) => {
  const c = t && t.criteria;
  if (!c || !c.total) return null;
  return (c.met || 0) + ' of ' + c.total + (c.total === 1 ? ' goal met' : ' goals met');
};

function question(n) {
  // Its own box, radios and ids: a task may wait with more than one question.
  const own = n.task + '-' + askedOf(n.q);
  const box = /** @type {Kept} */ (el('div.ag-dr-q', { 'data-task': n.task, 'data-key': own }));
  box.said = JSON.stringify([n.question, n.options, n.q.since, answerTakesWords()]);
  const body = el('div.ag-dr-question.md');
  body.append(...renderMarkdown(yesText(n.question, n.reason)).childNodes);
  box.append(el('div.ag-dr-qhead', null, el('b', { text: n.task }), el('span', { text: n.title || '' })), body);
  const name = 'dq-' + own;
  const group = el('div.ag-dr-options', { role: 'radiogroup', 'aria-label': 'Options for ' + n.task });
  (n.options || []).forEach((o, i) => {
    const input = el('input', { type: 'radio', name, value: o, id: name + '-' + i });
    group.append(el('label.ag-dr-opt', { for: name + '-' + i }, input, el('span', { text: String(o) })));
  });
  const send = el('button.ag-dr-send', { type: 'button', text: 'Answer', disabled: true });
  const result = el('span.ag-dr-result', { role: 'status', 'aria-live': 'polite' });
  // No words box when the answer command has no place for the words: they
  // would be dropped, so an answer is an option alone.
  const words = answerTakesWords()
    ? el('textarea.ag-dr-words', { rows: '2', maxlength: '2000', placeholder: 'Your words', 'aria-label': 'Your words for ' + n.task })
    : null;
  send.addEventListener(
    'click',
    answerable(box, { task: n.task, q: n.q, group, words, send, result, sent: () => setTimeout(refresh, 400) }),
  );
  box.append(group, ...(words ? [words] : []), el('div.ag-dr-answer', null, send, result));
  return box;
}

function lane(/** @type {Shown} */ b) {
  return ((pipe.data && pipe.data.lanes) || []).find((l) => l.name === b.lane) || null;
}

function openTasks(/** @type {Shown} */ b) {
  return ((lane(b) || {}).tasks || []).filter((t) => OPEN_STATES.has(t.state) || t.needs_owner);
}

function head(/** @type {Shown} */ b) {
  const word = STATE_WORD[b.state] || b.state;
  return el(
    'header.ag-dr-head',
    { 'data-state': b.state, 'data-type': b.type },
    el('span.ag-dr-role', { text: b.type === 'worker' ? 'Worker' : b.type === 'orchestrator' ? 'Top' : 'Coordinator' }),
    el('h2', { text: b.name }),
    el('span.ag-dr-state', { text: word }),
    el('a.ag-dr-doc', { href: '#/agents/' + b.href, text: 'Open document' }),
  );
}

// The panel takes its new reading in place: what reads the same stays.
function show(/** @type {Drawer} */ dr, ...kids) {
  const next = el('div');
  next.append(...kids.filter(Boolean));
  const had = /** @type {HTMLElement} */ (document.activeElement);
  const inside = dr.body.contains(had);
  patch(dr.body, next);
  if (inside && document.activeElement !== had) (had.isConnected ? had : dr.close).focus({ preventScroll: true });
}

// A failed reading keeps what is shown, said to be old, and the running time
// stops; only a panel with nothing yet says why.
function tellFailed(/** @type {Drawer} */ dr, /** @type {string} */ what, /** @type {string | undefined} */ why) {
  const { body } = dr;
  if (!body.querySelector('.ag-dr-sec')) {
    show(
      dr,
      head(/** @type {Shown} */ (dr.cur)),
      el('p.ag-dr-error', { role: 'alert', text: 'Could not load ' + what + (why ? ': ' + why : '') }),
    );
    return;
  }
  dr.unread = true;
  if (body.querySelector('.ag-dr-error')) return;
  /** @type {Element} */ (body.querySelector('.ag-dr-head')).after(
    el('p.ag-dr-error', { role: 'status', 'data-key': 'unread', text: 'Could not read ' + what + ' again' }),
  );
}

// The job and the task of the shown worker. The first reading after the click on the
// box is the one the reader waits for; leaving the panel ends them.
function readBoth(/** @type {Drawer} */ dr, /** @type {string} */ jobId, /** @type {string | undefined} */ taskId) {
  const click = dr.first;
  dr.first = false;
  const signal = dr.abort ? dr.abort.signal : undefined;
  return Promise.all([fetchDoc('job', jobId, '', click, signal), taskId ? fetchDoc('task', taskId, '', click, signal) : null]);
}

// Reads the shown worker's job and task.
async function paintWorker(/** @type {Drawer} */ dr) {
  const b = dr.cur;
  if (!b || b.type !== 'worker' || dr.root.hidden) return;
  const mine = dr.seq;
  const jobId = b.id.slice(2);
  const [job, task] = await readBoth(dr, jobId, b.taskId);
  if (mine !== dr.seq || !dr.cur) return;
  const failed = [job, task].find((d) => d && !d.ok);
  if (failed) {
    readResult('agents/panel', failed.error || 'not read', b.id);
    tellFailed(dr, failed === job ? 'the job ' + jobId : 'the task ' + b.taskId, failed.error);
    return;
  }
  readResult('agents/panel', '', b.id);
  dr.unread = false;
  dr.got = { job, task };
  drawWorker(dr); // the box may be newer than when the reading began
}

// The task of a worker, when it has one, and how far that is.
function taskOf(/** @type {Shown} */ c, /** @type {Partial<PipeTask>} */ t, /** @type {string | null} */ met) {
  if (!c.taskId) return null;
  const link = taskLink(c.taskId, t.title || c.task.replace(c.taskId, '').trim());
  return sec('Task', link, met ? el('p.ag-dr-prog', { text: met }) : null);
}

const noteOf = (/** @type {Partial<JobDocument>} */ j, /** @type {Shown} */ c) => j.last_note || (j.journal || []).at(-1)?.note || c.note;

// The state is in the head, so it has no row here.
const jobOf = (/** @type {Partial<JobDocument>} */ j, /** @type {Shown} */ c, /** @type {string} */ time) =>
  sec(
    'This job',
    row('Kind', j.kind || c.role),
    row('Running time', time),
    row('Model', j.model || c.model),
    row('Agent', j.agent || c.agent),
  );

// How long the job runs, or ran.
function timeOf(
  /** @type {Drawer} */ dr,
  /** @type {Partial<JobDocument>} */ j,
  /** @type {boolean} */ running,
  /** @type {number} */ started,
) {
  if (!running) return j.duration_s ? runFor(j.duration_s * 1000) : '';
  return isNaN(started) ? '' : runFor(Math.max(0, clock(dr) - started));
}

// What was read of the job and its task, and how far that task is; what the pipeline says of it stands in.
function readOf(/** @type {Drawer} */ dr, /** @type {Shown} */ c) {
  const { job, task } = /** @type {NonNullable<Drawer['got']>} */ (dr.got);
  const j = /** @type {Partial<JobDocument>} */ ((job && job.data) || {});
  const found = (findTask(pipe.data, c.taskId) || {}).task;
  const t = /** @type {Partial<PipeTask>} */ ((task && task.data) || found || {});
  return { j, t, crit: doneMeans(t) || doneMeans(found) };
}

function drawWorker(/** @type {Drawer} */ dr) {
  const c = dr.cur;
  if (!c) return; // closed: nothing to draw on
  const { j, t, crit } = readOf(dr, c);
  const note = noteOf(j, c);
  const state = ENDED[statusKey(j.status)] || c.state;
  const started = ms(j.started || c.started);
  dr.since = state === 'running' ? started : NaN;
  show(
    dr,
    head(Object.assign({}, c, { state })),
    taskOf(c, t, crit),
    jobOf(j, c, timeOf(dr, j, state === 'running', started)),
    note ? sec('Latest note', el('p.ag-dr-note', { text: note })) : null,
  );
}

function tick(/** @type {Drawer} */ dr) {
  // Away, the time shown is the diagram's, also after a reading that failed.
  const v = !isNaN(dr.since) && (!dr.unread || dr.awayAt) && dr.body.querySelector('[data-key="Running time"] .ag-dr-v');
  if (!v) return;
  const text = runFor(Math.max(0, clock(dr) - dr.since));
  const node = /** @type {ChildNode} */ (v.firstChild);
  if (node.nodeValue !== text) node.nodeValue = text;
}

// A worker's panel reads and counts only while it is on screen.
function pause(/** @type {Drawer} */ dr) {
  dr.jobLoop.stop();
  clearInterval(dr.ticker);
  dr.ticker = 0;
}

function resume(/** @type {Drawer} */ dr) {
  if (dr.root.hidden || !dr.cur || dr.cur.type !== 'worker') return;
  clearInterval(dr.ticker);
  dr.ticker = setInterval(tick, 250, dr);
  dr.jobLoop.changed();
  dr.jobLoop.watch();
}

// The sections of a coordinator and of the top box; one with nothing in it is left out.
function asked(/** @type {Shown} */ b) {
  const needs = b.needs || [];
  return needs.length ? sec('What it needs from you', ...needs.map(question)) : null;
}

const listed = (/** @type {string} */ title, /** @type {HTMLElement[]} */ rows) =>
  rows.length ? sec(title + ' (' + rows.length + ')', el('div.ag-dr-list', null, ...rows)) : null;
const tasksOf = (/** @type {string} */ title, /** @type {PipeTask[]} */ tasks) =>
  listed(
    title,
    tasks.map((t) => taskLink(t.task, t.title)),
  );

// The open orders of the top box, or those of them with a task in this coordinator's lane.
function ordersOf(/** @type {Shown} */ b) {
  const orders = ((pipe.data && pipe.data.lanes) || [])
    .filter((l) => l.kind === 'orchestrator')
    .flatMap((l) => l.tasks || [])
    .filter((t) => OPEN_STATES.has(t.state));
  if (b.type === 'orchestrator') return orders;
  const own = new Set(((lane(b) || {}).tasks || []).map((t) => t.task));
  return orders.filter((m) => (m.children || []).some((c) => own.has(c)));
}

const vaultRow = (/** @type {VaultRequest} */ v) =>
  el('p.ag-dr-vault', { text: [v.request, v.requester, v.role, v.task ? 'for ' + v.task : ''].filter(Boolean).join(' · ') });

function paintBoss(/** @type {Drawer} */ dr, /** @type {Shown} */ b) {
  const top = b.type === 'orchestrator';
  const tasks = openTasks(b);
  show(
    dr,
    head(b),
    asked(b),
    tasksOf('Open tasks', tasks),
    tasksOf(top ? 'Orders it gave' : 'Orders it was given', ordersOf(b)),
    listed('Vault requests', ((top ? b.vaultRequests : b.vaultFor) || []).map(vaultRow)),
  );
}

// The box with the open vault requests of a coordinator (from the canvas data).
const withVault = (/** @type {AgentBox} */ b, /** @type {AgentsDiagram | null} */ derived) =>
  Object.assign({}, b, {
    vaultFor: ((derived && derived.links) || []).filter((l) => l.type === 'vault' && l.from === b.id).flatMap((l) => l.requests || []),
  });
const said = (b) =>
  JSON.stringify([b, (findTask(pipe.data, b.taskId) || {}).task], (k, v) =>
    k === 'beat' || k === 'beat_age_s' || k === 'duration_s' ? undefined : v,
  );

// restoreFocus: the owner closed it (Escape, the close button), so focus goes back to the card
// that opened it; a close caused by the page (a document opens, the look changes) leaves focus alone.
// onClose(box, by the owner, whether the focus was the panel's, whether by a click of a pointer) is told of either.
function hide(/** @type {Drawer} */ dr, restoreFocus, byPointer = false) {
  if (dr.root.hidden) return false;
  const was = dr.cur;
  const a = document.activeElement;
  // Also the panel's: a focus on what holds it, where the app's web view puts it at a click on the cross.
  const inside = !a || dr.root.contains(a) || a.contains(dr.root);
  dr.root.hidden = true;
  pause(dr);
  openThing('agents/panel', '');
  dr.cur = null;
  dr.seq++;
  leave(dr);
  if (was) dr.onClose(was, restoreFocus === true, inside, byPointer);
  return true;
}

// What the panel that is left still reads is ended, here and at the server.
function leave(/** @type {Drawer} */ dr) {
  if (dr.abort) dr.abort.abort();
  dr.abort = null;
  dr.first = false;
}

function open(/** @type {Drawer} */ dr, /** @type {AgentBox} */ b, /** @type {AgentsDiagram | null} */ derived) {
  pause(dr);
  openThing('agents/panel', b.id);
  dr.seq++;
  leave(dr);
  dr.abort = new AbortController();
  dr.first = true;
  dr.cur = withVault(b, derived);
  dr.since = NaN;
  dr.unread = false;
  dr.sig = said(dr.cur);
  dr.got = null;
  dr.root.hidden = false;
  dr.root.dataset.type = b.type;
  dr.body.replaceChildren();
  if (b.type === 'worker') {
    dr.body.append(head(dr.cur), none('Loading…'));
    resume(dr);
  } else paintBoss(dr, dr.cur);
  dr.close.focus({ preventScroll: true });
}

// The canvas data changed: the shown box is read from it again. A worker
// that left the canvas keeps its panel; its job says how it ended.
function follows(/** @type {Drawer} */ dr, /** @type {AgentsDiagram | null} */ derived) {
  if (!dr.cur || dr.root.hidden) return;
  const { id } = dr.cur;
  const b = ((derived && derived.boxes) || []).find((x) => x.id === id);
  if (b) dr.cur = withVault(b, derived);
  if (dr.cur.type === 'worker') followWorker(dr);
  else paintBoss(dr, dr.cur);
}

function followWorker(/** @type {Drawer} */ dr) {
  const next = said(dr.cur);
  if (next === dr.sig) return;
  dr.sig = next;
  // A Refresh reads the job beside the pipeline: that reading has it, and
  // is drawn again with the new box if it was here first.
  if (!dr.jobLoop.readSince(pipe.asked)) dr.jobLoop.changed();
  else if (dr.got && !dr.unread) drawWorker(dr);
}

const newDrawer = (/** @type {HTMLElement} */ host, /** @type {OnClose} */ onClose) => ({
  host,
  onClose,
  root: el('aside.ag-drawer', { id: 'ag-drawer', hidden: true, role: 'complementary', 'aria-label': 'Agent details' }),
  close: el('button.ag-dr-close', { type: 'button', 'aria-label': 'Close details', text: '×' }),
  body: el('div.ag-dr-body'),
  cur: /** @type {Shown | null} */ (null), // the box shown, as the newest data has it
  seq: 0, // a newer open() or hide() makes older answers stale
  abort: /** @type {AbortController | null} */ (null), // of the panel being shown: leaving it ends what it still reads
  first: false, // the next reading is the first one since the click on the box
  since: NaN, // when the shown worker started, while it runs
  unread: false, // the last reading of the job or task failed
  awayAt: 0, // the diagram's held moment while the server is away
  sig: '', // what the pipeline said of the shown worker
  // the shown worker's job and task, as last read
  got: /** @type {{ job: DocAnswer<JobDocument>, task: DocAnswer<TaskDocument> | null } | null} */ (null),
  ticker: 0,
  jobLoop: /** @type {ReturnType<typeof follow>} */ ({}),
});

/** Told of a close: the box, whether the owner closed it, whether the focus was the
 *  panel's, and whether it was by a click of a pointer.
 *  @typedef {(b: Shown, byOwner: boolean, focused: boolean, byPointer: boolean) => void} OnClose */

/**
 * Makes the details panel in `host`, shut.
 * @param {{ host: HTMLElement, onClose: OnClose }} on
 */
export function createDrawer({ host, onClose }) {
  const dr = newDrawer(host, onClose);
  // It scrolls inside, so that the handle on its edge stays put.
  dr.root.append(el('div.ag-dr-scroll', null, dr.close, dr.body));
  dr.root.append(handleOf(dr).root);
  host.append(dr.root);
  // The job's log and journal are written without the pipeline changing.
  dr.jobLoop = follow('job', () => paintWorker(dr), POLL, { eager: true });
  dr.close.addEventListener('click', (e) => hide(dr, true, e.detail > 0)); // a key's click counts 0

  return {
    root: dr.root,
    open: (/** @type {AgentBox} */ b, /** @type {AgentsDiagram | null} */ derived) => open(dr, b, derived),
    hide: (restoreFocus = false, byPointer = false) => hide(dr, restoreFocus, byPointer),
    pause: () => pause(dr),
    resume: () => resume(dr),
    isOpen: () => !dr.root.hidden,
    // The server went (at: the moment of the diagram's last reading) or is back (0).
    setAway(/** @type {number} */ at) {
      dr.awayAt = at;
      tick(dr);
      if (!at) dr.jobLoop.changed();
    },
    // Refresh: an open worker's job and task are read again.
    reread: () => dr.jobLoop.reread(),
    refresh: (/** @type {AgentsDiagram | null} */ derived) => follows(dr, derived),
  };
}
