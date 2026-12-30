// Which questions wait for the owner: one list, which the rail counts on every
// page, the cards of the Agents diagram share out among the agents and the side
// panel shows. It is the work feed's (/api/work). The diagram's own reading
// (/api/v3/pipeline), which holds at most one question a task and no task
// without a lane, stands in only while the feed has not answered yet or its
// last reading failed; then the feed's last known keeps what the diagram cannot
// hold. Nothing is asked for here.

import { workStore, workState, hasSnapshot } from './work-store.js';
import { pipe, pipeWatched } from './data.js';
import { questionsOf } from './agents-model.js';
import { rowsOf, shaped, QUESTION } from './shapes.js';

const FAILED = new Set(['unreachable', 'error']);

// The feed's list, when a reading gave one; a failed or late one is only the last known.
function feedList() {
  const work = workStore.data;
  if (!hasSnapshot(work)) return null;
  const list = rowsOf(work.needs_owner, (words) => ({ question: words })).map((q) => shaped({ ...q }, QUESTION));
  const { kind } = workState();
  // When the feed's last good reading was made.
  const at = workStore.at - (Number(work.fresh_s) || 0) * 1000;
  return { list, at, old: FAILED.has(kind) || kind === 'stale', failed: FAILED.has(kind) };
}

// Of the feed's list what the diagram cannot hold: a question of a task that no
// lane has and no coordinator, and of a task with several that still asks every
// one but the one the diagram shows.
function beyond(/** @type {any[]} */ list, /** @type {any[]} */ drawn, /** @type {PipeLane[]} */ lanes) {
  const held = new Set(lanes.flatMap((l) => (l.tasks || []).map((t) => t.task)));
  const asks = new Map(drawn.map((q) => [q.task, q.question || '']));
  const seen = new Set();
  const several = new Set();
  for (const q of list) (seen.has(q.task) ? several : seen).add(q.task);
  return list.filter((q) => {
    if (!held.has(q.task)) return !q.coordinator;
    if (!several.has(q.task) || !asks.has(q.task)) return false;
    // The one the diagram shows is counted there, once.
    const shown = asks.get(q.task) === (q.question || '');
    if (shown) asks.set(q.task, null);
    return !shown;
  });
}

/**
 * The questions and whether they are only the last known; null while no reading
 * says them.
 * @returns {{ list: any[], old: boolean } | null}
 */
export function waiting() {
  const feed = feedList();
  if (feed && !feed.failed) return feed;
  const data = pipe.data;
  // Without a feed, only while the diagram is read.
  if (!feed) return data && pipeWatched() ? { list: questionsOf(data.lanes), old: !!pipe.error } : null;
  // Left, the diagram still counts when it is newer than the feed's last good
  // reading: the number stays the same on every page.
  if (!data || pipe.error || !(pipeWatched() || pipe.at >= feed.at)) return feed;
  const drawn = questionsOf(data.lanes);
  return { list: [...drawn, ...beyond(feed.list, drawn, data.lanes)], old: !pipeWatched() };
}
