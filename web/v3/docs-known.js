// What the page can show of a job or a task before the server's answer is in:
// what was read of it before, else the title and the steps that are on the page
// already.

import { el } from '../app/util.js';
import { pipe, findTask, findStep } from './data.js';
import { section, timeline, stepItem, skeleton } from './docs-parts.js';
import { taskHead } from './docs-task.js';
import { workerStrip } from './docs-job.js';

/** @typedef {{ data: any, tr: DocAnswer<TaskDocument> | null }} Read one reading of a document */

// The documents read last, the oldest first.
const KEPT = 20;
const read = /** @type {Map<string, Read>} */ (new Map());

/** Keeps the reading of a job or task, for when it is opened again. */
export function keep(/** @type {string} */ kind, /** @type {string} */ id, /** @type {Read} */ got) {
  if (kind !== 'job' && kind !== 'task') return;
  const key = kind + '/' + id;
  read.delete(key);
  read.set(key, got);
  if (read.size > KEPT) read.delete(/** @type {string} */ (read.keys().next().value));
}

/** The reading kept of a document, or null. */
export const former = (/** @type {string} */ kind, /** @type {string} */ id) => read.get(kind + '/' + id) || null;

/** Drops the reading of a document that is there no more. */
export const forget = (/** @type {string} */ kind, /** @type {string} */ id) => void read.delete(kind + '/' + id);

// What a link to the document says of it, on the page that was left: the
// tooltip is the task's title, and beside a job's link stands the task's.
function linked(kind, id) {
  const href = CSS.escape('#/agents/' + kind + '/' + encodeURIComponent(id));
  const a = /** @type {HTMLElement | null} */ (document.querySelector('a.v3s-link[title][href="' + href + '"]'));
  const near = a && kind === 'job' ? a.closest('.v3u-job, tr') : null;
  const other = near?.querySelector('a[href^="#/agents/task/"]')?.textContent || '';
  return { title: a?.title || '', task: kind === 'task' ? id : /^T-\d+$/.test(other) ? other : '' };
}

/** The task of a job as far as the page knows it before the job is read, "" when it does not. */
export function taskOf(/** @type {string} */ job) {
  const task = former('job', job)?.tr?.data?.task || findStep(pipe.data, job)?.task.task || linked('job', job).task;
  return task ? String(task) : '';
}

// The head of a document of which only the title is known.
const titleHead = (id, title) =>
  el('header.dc-head', null, el('div.dc-title', null, el('span.dc-id', { text: id }), el('h1', { text: title })));

// The head the pipeline's record of the task gives, with the worker's line for
// a job; without a record, the title alone.
function headOf(found, kind, id, link) {
  if (!found) return titleHead(link.task || id, link.title);
  const head = taskHead(found.task, {}, id, found.lane.name);
  if (kind === 'job') head.append(workerStrip(found.step));
  return head;
}

/**
 * The head and the run timeline of a job or task from what the page holds, with
 * the line of a reading under the head; null when it holds no title.
 * @param {import('./docs-parts.js').DocsState} docs
 * @param {string} kind
 * @param {string} id
 * @returns {import('./docs-parts.js').DocParts | null}
 */
export function partialView(docs, kind, id) {
  const found = kind === 'task' ? findTask(pipe.data, id) : findStep(pipe.data, id);
  const link = linked(kind, id);
  if (!(found?.task.title || link.title)) return null;
  const head = headOf(found, kind, id, link);
  const rail = el('aside.dc-rail', { 'aria-label': kind === 'job' ? 'Step details' : 'Task details' });
  const steps = found?.task.steps || [];
  if (steps.length) rail.append(section('Run timeline', timeline(steps.map((s) => stepItem(docs, s)))));
  const main = el('div.dc-main', null, skeleton('Opening ' + id + '…'));
  return { head, main, rail, key: kind, part: true };
}
