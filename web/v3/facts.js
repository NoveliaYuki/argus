// What both looks of the Agents diagram say of a card, and when it holds a crowd:
// none of it draws a slime, so the Professional look takes it from here.

import { ms } from '../app/util.js';
import { tokens, yesText } from './common.js';
import { plainMarkdown } from './markdown.js';

/** Whether a diagram of so many cards is a crowd, which is built and painted with more care. */
export const isCrowd = (cards) => cards > 40;

/** How each state of a box is written. */
export const STATE_WORD = { running: 'Running', idle: 'Idle', waiting: 'Waiting', finished: 'Finished', failed: 'Failed', died: 'Died' };

/** How many tasks are open, in the same words in both looks. */
export const openWords = (n) => (n ? n + ' open ' + (n === 1 ? 'task' : 'tasks') : 'No open task');

function metaOf(b) {
  if (b.type === 'worker') return [b.agent, b.model].filter(Boolean).join(' · ');
  const parts = [];
  if (b.model) parts.push(b.model);
  if (b.type === 'coordinator' && b.projects && b.projects.length) parts.push(b.projects.join(', '));
  if (b.type === 'orchestrator') parts.push('all coordinators');
  return parts.join(' · ');
}

// The state, and how long it has run or since a worker ended.
function stateLine(b) {
  const word = STATE_WORD[b.state] || b.state;
  const running = b.state === 'running';
  const at = ms(running ? b.started : b.type === 'worker' ? b.ended : '');
  if (isNaN(at)) return word;
  return running ? [word + ' · ', { since: at, words: 'for' }] : [word, { since: at, words: 'ended' }];
}

// What is done of the task and what it cost, '' where the box says neither.
function progressLine(pr) {
  if (!pr) return '';
  return [
    pr.total ? (pr.met || 0) + ' of ' + pr.total + (pr.total === 1 ? ' goal met' : ' goals met') : '',
    pr.cap ? tokens(pr.spent || 0) + ' of ' + tokens(pr.cap) + ' tokens' : '',
  ]
    .filter(Boolean)
    .join(' · ');
}

// How many workers and open tasks; a worker's box has neither.
function countLine(b) {
  if (b.type === 'worker') return '';
  const workers = b.workers ? b.workers + (b.workers === 1 ? ' worker' : ' workers') : '';
  return [workers, openWords(b.openTasks)].filter(Boolean).join(' · ');
}

/** What the pointer over a slime says: the facts of a Professional box. */
export function factsOf(b) {
  const needs = b.needs && b.needs.length ? 'Needs you: ' + plainMarkdown(yesText(b.needs[0].question, b.needs[0].reason)) : '';
  const note = b.note ? '“' + b.note + '”' : '';
  const lines = [stateLine(b), metaOf(b), b.task, progressLine(b.progress), note, countLine(b), needs].filter(Boolean);
  return { title: b.name === b.role ? b.name : b.name + ' · ' + b.role, lines };
}
