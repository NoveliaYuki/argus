// From the pipeline data to what the Agents canvas draws: one box per agent
// that is running now and the connections between them. A pure function (no
// DOM), so it is easy to test.
//
// Boxes
//   the Orchestrator (the lane of kind "orchestrator"),
//   each coordinator (one lane each),
//   each worker: a running job of any kind (build, fix, review, research,
//   test ... are just workers). A job that ended in the last few minutes
//   stays as a faded box for a short while.
//
// Connections
//   coordinator -> each worker it started (the jobs of its tasks);
//   Orchestrator -> a coordinator it gave an order (an open mission of the
//     Orchestrator whose child task sits in that coordinator's lane);
//   coordinator -> Orchestrator while its vault request is open (the
//     requester is read from the work feed: GET /api/work, vault.pending);
//   Orchestrator -> its own running jobs.
//
// Nothing is invented: a connection is drawn only when the data names it.

import { statusKey, taskState } from './common.js';
import { ms } from '../app/util.js';

// How long a finished job stays on the canvas as a faded box.
const RECENT_MS = 4 * 60 * 1000;

const num = (id) => {
  const n = parseInt(String(id).replace(/\D+/g, ''), 10);
  return isNaN(n) ? 0 : n;
};

const OPEN = new Set(['active', 'waiting', 'needs_owner', 'planned', 'stalled']);

// The state of a worker box: running, or (faded) finished, failed, died.
function workerState(s) {
  const k = statusKey(s.status);
  if (k === 'running') return 'running';
  if (k === 'succeeded') return 'finished';
  if (k === 'failed') return 'failed';
  if (k === 'died') return 'died';
  return '';
}

// Done-means met out of total, and tokens used against the cap, from what the
// pipeline already carries (nothing is fetched; null when it is not there).
const counted = (c) => !!c && typeof c.total === 'number' && c.total > 0;
const capped = (t) => typeof t.cap_tokens === 'number' && t.cap_tokens > 0 && typeof t.spent_tokens === 'number';
function progressOf(t) {
  if (!t) return null;
  const hasC = counted(t.criteria),
    hasT = capped(t);
  if (!hasC && !hasT) return null;
  return {
    met: hasC ? t.criteria.met || 0 : null,
    total: hasC ? t.criteria.total : null,
    spent: hasT ? t.spent_tokens : null,
    cap: hasT ? t.cap_tokens : null,
  };
}

function oneLine(t) {
  return t ? t.task + ' ' + (t.title || '') : '';
}

/**
 * How many agents are running: the boxes whose shown state is Running, of any
 * role. Idle, waiting, finished, failed and died ones are not. Every place
 * that says how many run takes this number.
 */
export function runningCount(boxes) {
  return (boxes || []).filter((b) => b.state === 'running').length;
}

/** A step of a task that has a box: the step, its task and the state of the box.
 *  @typedef {{ s: PipeStep, t: PipeTask, st: string }} Work */

// Whether a job that ended still has its (faded) box.
function isRecent(/** @type {PipeStep} */ s, /** @type {number} */ nowMs) {
  const ended = ms(s.ended);
  return !isNaN(ended) && nowMs - ended <= RECENT_MS && nowMs >= ended - 60000;
}

// The jobs of a lane that have a box, the oldest first.
function workOf(/** @type {PipeTask[]} */ tasks, /** @type {number} */ nowMs) {
  const work = /** @type {Work[]} */ ([]);
  for (const t of tasks) {
    for (const s of t.steps || []) {
      const st = workerState(s);
      if (st === 'running' || (st && isRecent(s, nowMs))) work.push({ s, t, st });
    }
  }
  return work.sort((a, b) => num(a.s.job) - num(b.s.job));
}

// The task the agent is on: one that has a running job first, then an active
// one, then one that needs the owner.
function currentTask(/** @type {PipeTask[]} */ tasks, /** @type {Work[]} */ running) {
  if (running.length) return running[0].t;
  for (const state of ['active', 'needs_owner', 'waiting']) {
    const task = tasks.find((t) => taskState(t) === state);
    if (task) return task;
  }
  return null;
}

/**
 * The questions a diagram's lanes hold, as the work feed lists its own.
 * @param {PipeLane[]} lanes
 * @returns {WaitingQuestion[]}
 */
export const questionsOf = (lanes) =>
  lanes.flatMap((l) =>
    (l.tasks || [])
      .filter(/** @returns {t is PipeAsking} */ (t) => !!t.needs_owner)
      .map((t) => ({ ...t.needs_owner, task: t.task, title: t.title || '', coordinator: l.name })),
  );

// A card's line of a question. The words are the task's own where it asks the
// same ones: the feed may hold them without what the task says of them.
function needOf(/** @type {WaitingQuestion} */ q, /** @type {Partial<PipeTask>} */ task) {
  const own = task.needs_owner;
  const said = own && (own.question || '') === (q.question || '') ? own : q;
  const { question = '', options = [] } = said;
  const [title, reason, since] = [task.title || q.title, said.reason, said.since].map((words) => words || '');
  return { task: q.task || '', title, question, reason, options, since, q: said };
}

// Where each task stands: its lane and its place in it.
const placesIn = (/** @type {PipeLane[]} */ lanes) =>
  new Map(lanes.flatMap((l) => (l.tasks || []).map((task, at) => [task.task, { lane: l.name, task, at }])));

// Each question to the card of the lane that has its task; one of a task no lane
// has, to the coordinator it names, else to the top card. A card's own are in
// the order of its lane's tasks.
function shareOut(/** @type {AgentsDiagram} */ d, /** @type {PipeLane[]} */ lanes, asked = questionsOf(lanes)) {
  const held = placesIn(lanes);
  const cards = new Map(d.boxes.filter((b) => b.type !== 'worker').map((b) => [b.lane, b]));
  const top = d.boxes.find((b) => b.type === 'orchestrator') || d.boxes[0];
  const none = { lane: '', task: {}, at: lanes.length + asked.length };
  const placed = asked.map((q) => ({ q, ...(held.get(q.task || '') || none) }));
  for (const { q, lane, task } of placed.sort((a, b) => a.at - b.at)) {
    (cards.get(lane) || cards.get(q.coordinator || '') || top)?.needs?.push(needOf(q, task));
  }
}

// A coordinator's bar counts as "need you" what the tags of its card count: the
// questions shared out to it, not the tasks in that state.
function countAsked(/** @type {AgentsDiagram} */ d) {
  for (const { type, stack, needs } of d.boxes) {
    if (type !== 'coordinator' || !stack) continue;
    if (needs?.length) stack.needs_owner = needs.length;
    else delete stack.needs_owner;
  }
}

function laneState(/** @type {Work[]} */ running, /** @type {PipeTask[]} */ open) {
  if (running.length) return 'running';
  if (open.length && open.every((t) => ['waiting', 'needs_owner'].includes(taskState(t)))) return 'waiting';
  return open.some((t) => taskState(t) === 'active') ? 'running' : 'idle';
}

// Open tasks by state, for the tiny stacked bar of a coordinator.
function stackOf(/** @type {PipeTask[]} */ open) {
  const stack = {};
  for (const t of open) stack[taskState(t)] = (stack[taskState(t)] || 0) + 1;
  return stack;
}

// What a lane's agent works on: its task, and the note and the start of the running
// job that started last. With no job running it is the active task that runs: since it began.
function workingOn(/** @type {PipeTask | null} */ task, /** @type {Work[]} */ running, /** @type {string} */ state) {
  const [latest] = running.slice().sort((a, b) => ms(b.s.started) - ms(a.s.started));
  const since = state === 'running' ? task?.since : '';
  return {
    task: oneLine(task),
    taskId: task ? task.task : '',
    progress: progressOf(task),
    note: latest?.s.last_note || '',
    started: (latest ? latest.s.started : since) || '',
    latestModel: latest?.s.model || '',
  };
}

const topLane = (/** @type {string} */ name) => {
  const label = name || 'Orchestrator';
  return /** @type {const} */ ({
    id: 'orchestrator',
    type: 'orchestrator',
    name: label,
    role: label,
    href: 'orchestrator',
  });
};
const coordinator = (/** @type {string} */ name) =>
  /** @type {const} */ ({
    id: 'c:' + name,
    type: 'coordinator',
    name,
    role: 'Coordinator',
    href: 'coordinator/' + encodeURIComponent(name),
  });

/** @returns {AgentBox} */
function laneBox(/** @type {PipeLane} */ lane, /** @type {boolean} */ top, /** @type {Work[]} */ work) {
  const tasks = lane.tasks || [];
  const running = work.filter((w) => w.st === 'running');
  const open = tasks.filter((t) => OPEN.has(taskState(t)));
  const state = laneState(running, open);
  const { latestModel, ...on } = workingOn(currentTask(tasks, running), running, state);
  return {
    ...(top ? topLane(lane.name) : coordinator(lane.name)),
    ...on,
    model: lane.model || latestModel,
    state,
    projects: lane.projects || [],
    openTasks: open.length,
    stack: stackOf(open),
    avatars: running.map((w) => ({ job: w.s.job, kind: w.s.kind || 'job' })),
    needs: [], // shared out once every card is there
    vault: lane.vault || null,
    lane: lane.name,
    workers: running.length,
  };
}

// What a job said last; of one that failed or died, why.
const noteOf = (/** @type {Work} */ { s, st }) => ((st === 'died' || st === 'failed') && s.cause) || s.last_note || '';

/** @returns {AgentBox} */
function workerBox(/** @type {Work} */ w, /** @type {AgentBox} */ boss) {
  const { s, t, st } = w;
  return {
    id: 'w:' + s.job,
    type: 'worker',
    name: s.job,
    role: s.kind || 'job',
    agent: s.agent || '',
    model: s.model || '',
    state: st,
    task: oneLine(t),
    taskId: t.task,
    project: t.project || '',
    progress: progressOf(t),
    note: noteOf(w),
    causeClass: s.cause_class || '',
    started: s.started || '',
    ended: st === 'running' ? '' : s.ended || '',
    beat: typeof s.beat_age_s === 'number' ? s.beat_age_s : null,
    href: 'job/' + encodeURIComponent(s.job),
    lane: boss.lane,
    parent: boss.id,
  };
}

// The box of a lane, those of its workers and the lines to them.
function addLane(/** @type {AgentsDiagram} */ d, /** @type {PipeLane} */ lane, /** @type {boolean} */ top, /** @type {number} */ nowMs) {
  const work = workOf(lane.tasks || [], nowMs);
  const box = laneBox(lane, top, work);
  d.boxes.push(box);
  for (const w of work) {
    const worker = workerBox(w, box);
    d.boxes.push(worker);
    d.links.push({ id: box.id + '>' + worker.id, from: box.id, to: worker.id, type: 'worker', faded: w.st !== 'running', label: '' });
  }
  return box;
}

const openOf = (/** @type {PipeLane} */ lane) => (lane.tasks || []).filter((t) => OPEN.has(taskState(t)));

// Says which coordinator's lane has a task that is not done or cancelled.
function holders(/** @type {PipeLane[]} */ lanes, /** @type {PipeLane} */ top, /** @type {PipeLane[]} */ others) {
  const laneOf = new Map(lanes.flatMap((l) => (l.tasks || []).map((t) => [t.task, l.name])));
  return (/** @type {string} */ id) => {
    const name = laneOf.get(id);
    if (!name || name === top.name) return null;
    const lane = others.find((l) => l.name === name);
    const task = ((lane && lane.tasks) || []).find((t) => t.task === id);
    return task && OPEN.has(taskState(task)) ? lane : null;
  };
}

// The missions given to each coordinator (by the id of its box): an open one of the
// Orchestrator with an open child task in that coordinator's lane.
function ordersOf(/** @type {PipeLane[]} */ lanes, /** @type {PipeLane} */ top, /** @type {PipeLane[]} */ others) {
  const orders = /** @type {Map<string, string[]>} */ (new Map());
  const give = (/** @type {string} */ name, /** @type {string} */ mission) => {
    const list = orders.get('c:' + name) || [];
    if (!list.includes(mission)) list.push(mission);
    orders.set('c:' + name, list);
  };
  const missions = new Map(openOf(top).map((t) => [t.task, t]));
  const holderOf = holders(lanes, top, others);
  for (const m of missions.values()) {
    for (const child of m.children || []) {
      const lane = holderOf(child);
      if (lane) give(lane.name, m.task);
    }
  }
  for (const l of others) {
    for (const t of openOf(l)) if (t.parent && missions.has(t.parent)) give(l.name, t.parent);
  }
  return orders;
}

/** @returns {AgentLink} */
function orderLink(
  /** @type {AgentBox} */ orch,
  /** @type {AgentBox} */ c,
  /** @type {string[]} */ missions,
  /** @type {Map<string, string>} */ titles,
) {
  const [only] = missions,
    one = missions.length === 1;
  const titled = (/** @type {string} */ id) => id + (titles.get(id) ? ': ' + titles.get(id) : '');
  return {
    id: orch.id + '>' + c.id,
    from: orch.id,
    to: c.id,
    type: 'order',
    label: missions.join(' · '),
    missions,
    title: (one ? 'Order ' + only : missions.length + ' orders') + ' given to ' + c.name,
    lines: one ? [titles.get(only) || ''].filter(Boolean) : missions.map(titled),
  };
}

// The open vault requests of each coordinator, by the id of its box.
function askedBy(/** @type {VaultRequest[]} */ pending, /** @type {AgentBox[]} */ coords) {
  const asked = /** @type {Map<string, VaultRequest[]>} */ (new Map());
  const known = new Set(coords.map((c) => c.id));
  for (const v of pending) {
    const id = 'c:' + v.requester;
    if (known.has(id)) asked.set(id, [...(asked.get(id) || []), v]);
  }
  return asked;
}

// A request in words, with its age; what the title already names is left out.
function requestLine(/** @type {VaultRequest} */ v, /** @type {string} */ named) {
  const said = [v.request, v.role, v.tier ? 'tier ' + v.tier : '', v.task ? 'for ' + v.task : '']
    .filter((x) => x && x !== named)
    .join(' · ');
  const from = Date.parse(/** @type {string} */ (v.since));
  if (isNaN(from)) return said;
  const age = { since: from, words: 'ago' };
  return said ? [said + ' · ', age] : [age];
}

/** @returns {AgentLink} */
function vaultLink(/** @type {AgentBox} */ orch, /** @type {string} */ id, /** @type {VaultRequest[]} */ requests) {
  const [first] = requests,
    more = requests.length - 1,
    what = first.role || first.request;
  return {
    id: id + '>' + orch.id,
    from: id,
    to: orch.id,
    type: 'vault',
    label: first.request + (first.role ? ' · ' + first.role : '') + (more ? ' +' + more : ''),
    short: what + (more ? ' +' + more : ''),
    requests,
    title: first.requester + ' asks for access: ' + what + (more ? ' and ' + more + ' more' : '') + ', waiting for an answer',
    lines: requests.map((v) => requestLine(v, more ? '' : what)).filter((line) => line.length),
  };
}

// The lines of the vault requests, each from the coordinator that made them.
function addRequests(
  /** @type {AgentsDiagram} */ d,
  /** @type {AgentBox} */ orch,
  /** @type {AgentBox[]} */ coords,
  /** @type {Partial<WorkFeed> | null} */ work,
) {
  const vault = work ? work.vault : undefined;
  const pending = vault && Array.isArray(vault.pending) ? vault.pending : [];
  for (const [id, requests] of askedBy(pending, coords)) d.links.push(vaultLink(orch, id, requests));
  tellTop(orch, d.links, pending, vault);
}

// What the Orchestrator's own box says of its orders and of the vault.
function tellTop(
  /** @type {AgentBox} */ orch,
  /** @type {AgentLink[]} */ links,
  /** @type {VaultRequest[]} */ pending,
  /** @type {WorkFeed['vault']} */ vault,
) {
  orch.vaultOpen = pending.length;
  orch.orderCount = new Set(links.filter((l) => l.type === 'order').flatMap((l) => l.missions)).size;
  orch.vaultRequests = pending.map(({ request, requester, role, tier, task, since }) => ({ request, requester, role, tier, task, since }));
  orch.passes = (vault && vault.passes) || [];
}

const countsOf = (/** @type {AgentBox[]} */ boxes) => ({
  running: runningCount(boxes),
  orchestrators: boxes.filter((b) => b.type === 'orchestrator').length,
  coordinators: boxes.filter((b) => b.type === 'coordinator').length,
  workers: boxes.filter((b) => b.type === 'worker' && b.state === 'running').length,
  recent: boxes.filter((b) => b.type === 'worker' && b.state !== 'running').length,
  needs: boxes.reduce((n, b) => n + (b.needs ? b.needs.length : 0), 0),
});

/**
 * The boxes, the connections and the counts of what runs now.
 *   data: the /api/v3/pipeline answer (lanes ...)
 *   work: the /api/work snapshot or null (only its vault is read)
 *   asked: the questions that wait (waiting.js); without them the lanes' own
 *
 * @param {Pick<Pipeline, 'lanes'> | null} data
 * @param {Partial<WorkFeed> | null} work
 * @param {number} nowMs
 * @param {WaitingQuestion[]} [asked]
 */
export function deriveAgents(data, work, nowMs, asked) {
  const lanes = (data && Array.isArray(data.lanes) && data.lanes) || [];
  const d = /** @type {AgentsDiagram} */ ({ boxes: [], links: [] });
  const top = lanes.find((l) => l.kind === 'orchestrator');
  const others = lanes.filter((l) => l.kind !== 'orchestrator');
  const orch = top && addLane(d, top, true, nowMs);
  const coords = others.map((l) => addLane(d, l, false, nowMs));
  if (top && orch) {
    const titles = new Map((top.tasks || []).map((t) => [t.task, t.title || '']));
    const orders = ordersOf(lanes, top, others);
    for (const c of coords) {
      const missions = orders.get(c.id);
      if (missions) d.links.push(orderLink(orch, c, missions, titles));
    }
    addRequests(d, orch, coords, work);
  }
  shareOut(d, lanes, asked);
  countAsked(d);
  return { ...d, counts: countsOf(d.boxes) };
}
