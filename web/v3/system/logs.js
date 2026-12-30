// What agent-sys keeps a record of: the notification log and what the guard
// hook blocked recently.

import { when, fullWhen } from '../../app/util.js';
import { el, card, table, chip, emptyBlock } from '../usage/ui.js';
import { timeCell, boxed, unavailable, taskLink, jobLink } from './cards.js';
import { lineWords, idParts } from './words.js';
import { pipe, findTask, findStep } from '../data.js';

/** @typedef {import('./system.js').View} View */
/** @typedef {import('./system.js').SystemData} SystemData */

const KIND_CHIP = {
  question: 'violet',
  vault: 'violet',
  death: 'bad',
  stalled: 'bad',
  done: 'ok',
  usage: 'warn',
  review: 'accent',
};

// The kinds whose own name is not the page's word.
const KIND_WORD = { death: 'failed' };

// A pill only for a kind that has an icon and a word of its own.
function kindPill(kind) {
  const tone = Object.prototype.hasOwnProperty.call(KIND_CHIP, kind) ? KIND_CHIP[kind] : 'muted';
  return tone === 'muted' ? null : chip(tone, KIND_WORD[kind] || kind);
}

// A link's tooltip: the title as the page's own answer says it, else as the
// Agents page has read it.
const titleOf = (id, titles) => titles?.[id] || (id.startsWith('T-') ? findTask(pipe.data, id) : findStep(pipe.data, id))?.task.title;

// Every id of a task or a job that stands alone as a link, everything else as
// text. What is gone says so where it is opened.
function linked(text, titles) {
  return idParts(text).map((part, i) => {
    if (!(i % 2)) return part;
    return (part.startsWith('T-') ? taskLink : jobLink)(part, titleOf(part, titles));
  });
}

// A line of the log; its tooltip has the line as it was written where that is
// not what is shown.
function logLine(n, titles) {
  const shown = lineWords(n.text);
  const whole = String(n.text || '');
  return el(
    'li',
    { 'data-kind': n.kind },
    el('time.v3s-log-time', { title: fullWhen(n.ts), text: when(n.ts) || '–' }),
    el(
      'div.v3s-log-body',
      null,
      kindPill(n.kind),
      el('span.v3s-log-text', { title: shown === whole ? null : whole }, ...linked(shown, titles)),
    ),
  );
}

/**
 * The notification log, newest first.
 * @param {View} view
 */
export function notificationsCard(view) {
  const answer = /** @type {SystemData} */ (view.data);
  const list = answer.notifications;
  const kids = [];
  if (!list.length) {
    kids.push(
      answer.errors.automation ? unavailable('Not available from agent-sys', answer.errors.automation) : emptyBlock('No notification yet'),
    );
  } else {
    kids.push(el('ol.v3s-log', { id: 'v3s-log' }, ...list.map((n) => logLine(n, answer.titles))));
  }
  return card({
    id: 'v3s-notifications',
    title: 'Notification log',
    cols: 12,
    children: kids,
  });
}

// A name or a rule of up to 14 characters stands whole. A longer one breaks, as
// what was blocked does, rather than widening the card.
const named = (tag, text) => el(tag + (String(text || '').length > 14 ? '.v3s-long' : '.v3s-short'), { text });

function denialsTable(list) {
  return boxed(
    table(
      'Actions the guard hook blocked recently',
      [{ label: 'When' }, { label: 'Who' }, { label: 'Rule' }, { label: 'What' }],
      list.map((x) => [timeCell(x.ts), named('span.v3o-mono', x.actor), named('span', x.rule), x.detail]),
      { attrs: { class: 'v3o-table v3s-denials-table' } },
    ),
    list.length > 8,
    'v3s-tall',
  );
}

/**
 * What the guard hook blocked recently. No card where agent-sys has no record to give.
 * @param {View} view
 */
export function denialsCard(view) {
  const answer = /** @type {SystemData} */ (view.data);
  const list = answer.denials;
  if (list == null) return null;
  const kids = [list.length ? denialsTable(list) : emptyBlock('Nothing blocked recently')];
  return card({ id: 'v3s-denials', title: 'Blocked actions', cols: 12, children: kids });
}
