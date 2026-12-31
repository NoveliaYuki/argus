// The parts more than one document of the Agents page is drawn with: lines and
// sections, the step of a timeline, the owner's question with its Answer box,
// and the card shown when a document could not be read.

import { el, ms, since, when } from '../app/util.js';
import { errorWords } from './error-words.js';
import { pipe } from './data.js';
import { sadNote } from '../app/shell.js';
import { answerTakesWords } from './work-store.js';
import { answerable, askedOf } from './answers.js';
import { v3icons, badge, statusInfo, statusKey, dur, routeOf, stepSeconds, reasonWords, yesText, classWords } from './common.js';
import { renderMarkdown } from './markdown.js';

/**
 * What the views read of the open documents.
 * @typedef {object} DocsState
 * @property {HTMLElement} root
 * @property {boolean} raw whether the source is shown instead
 * @property {string} curJob the worker whose document is open, marked in the timelines
 * @property {{ task: string, asking: boolean, signal?: AbortSignal, came: boolean, list: ListedReport[], partial: boolean, unread: number, last: number, stamp: string }} reports those of the open task's jobs
 * @property {boolean} refused this device may not have the reports
 * @property {AbortController | null} abort of the page being viewed: leaving it ends what it still reads
 * @property {() => void} answered reads anew after an answer was taken
 * @property {ReturnType<typeof import('./data.js').createLessons>} follower the lessons of an open coordinator
 */

/**
 * The columns of one document, before the frame puts them in the page.
 * @typedef {object} DocParts
 * @property {HTMLElement} head
 * @property {HTMLElement} main
 * @property {HTMLElement | null} rail
 * @property {string} key which view drew it
 * @property {boolean} [single] one column only
 * @property {boolean} [noRaw] it has no source to show
 * @property {boolean} [part] only what was on the page already; the reading is under way
 * @property {HTMLButtonElement} [retryBtn]
 * @property {string} [count] said with the kind in the bar
 * @property {HTMLElement} [needsHost]
 * @property {string} [lane]
 * @property {boolean} [leads] whether the lane was the Orchestrator's when drawn
 * @property {string} [doc] which document it is, set by the frame
 * @property {() => unknown} [redraw] draws it again, from what was read
 */

/**
 * A line that says a part of a document has nothing in it, with the sad slime.
 * @param {string} text
 */
export const none = (text) => sadNote(el('p.dc-none', { text }), 26);

/**
 * The source of something, as text.
 * @param {string} text
 */
export function sourceText(text) {
  const pre = el('pre.dc-rawtext');
  pre.textContent = text;
  return pre;
}

/**
 * "3m ago" of an ISO time, counting on; nothing when it is not one.
 * @param {string | null | undefined} iso
 */
export const agoOf = (iso) => (isNaN(ms(iso)) ? null : since(ms(iso)));

/**
 * A step's time: a running one counts from its start.
 * @param {PipeStep | JobDocument} s
 * @param {string} [cls]
 */
export const ran = (s, cls) =>
  statusKey(s.status) === 'running' && !isNaN(ms(s.started))
    ? since(ms(s.started), 'for', { class: cls })
    : el('span', { class: cls, text: dur(stepSeconds(s)) });

/**
 * A labelled value of a document's head; nothing when there is no value.
 * @param {string} label
 * @param {string | number | Node | null | undefined} value
 */
export function fact(label, value) {
  if (value == null || value === '') return null;
  const v = value instanceof Node ? value : el('span.dc-fv', { text: String(value) });
  if (value instanceof Node) /** @type {Element} */ (v).classList.add('dc-fv');
  return el('span.dc-fact', null, el('span.dc-fl', { text: label }), v);
}

/**
 * A link to an app route.
 * @param {string} href
 * @param {string} text
 * @param {string} [cls]
 */
export function link(href, text, cls) {
  return el('a' + (cls ? '.' + cls : ''), { href, text });
}

/**
 * A list of entries along a line, each marked in its tone.
 * @param {{ tone?: string, body: Node }[]} items
 */
export function timeline(items) {
  const ul = el('ol.dc-tl');
  for (const it of items) {
    const li = el('li.dc-tli', { 'data-tone': it.tone || 'muted' });
    li.append(el('span.dc-tlmark'), it.body);
    ul.append(li);
  }
  return ul;
}

/**
 * A titled section; an empty kid is left out.
 * @param {string} title
 * @param {...(Node | string | null)} kids
 */
export function section(title, ...kids) {
  return el('section.dc-sec', null, el('h3.dc-sech', { text: title }), ...kids);
}

/**
 * The line shown while a document is read.
 * @param {string} title
 */
export function skeleton(title) {
  return el('div.dc-loading', { role: 'status' }, el('span.dc-spin'), el('span', { text: title }));
}

/**
 * Whether a lane is the top agent's: its kind says so, whatever its name.
 * @param {string} name
 */
export const isTop = (name) => ((pipe.data && pipe.data.lanes) || []).some((l) => l.name === name && l.kind === 'orchestrator');

/**
 * The display name of the top lane (kind "orchestrator"), or "Orchestrator".
 */
export const topName = () => {
  const lane = ((pipe.data && pipe.data.lanes) || []).find((l) => l.kind === 'orchestrator');
  return (lane && lane.name) || 'Orchestrator';
};

/**
 * One job as a timeline entry that opens its document.
 * @param {DocsState} docs
 * @param {PipeStep} s
 */
export function stepItem(docs, s) {
  const info = statusInfo(s.status);
  const key = statusKey(s.status);
  const a = el('a.dc-step', { href: routeOf('job', s.job), 'data-tone': info.tone, 'aria-current': s.job === docs.curJob ? 'true' : null });
  const ic = el('span.dc-stepic');
  ic.innerHTML = v3icons[info.icon];
  a.append(
    el('span.dc-steptop', null, ic, el('b', { text: s.kind || 'step' }), el('span.dc-stepid', { text: s.job }), ran(s, 'dc-stepdur')),
    el('span.dc-stepwho', { text: [s.model, s.agent].filter(Boolean).join(' · ') }),
    el(
      'span.dc-stepout',
      null,
      el('b', { text: info.word }),
      s.cause_class && (key === 'died' || key === 'failed') ? ' · ' + classWords(s.cause_class) : '',
      s.started ? el('span.dc-muted', { text: ' · ' + when(s.started) }) : '',
    ),
  );
  if (s.cause) a.append(el('span.dc-stepcause', { text: s.cause }));
  else if (s.last_note) a.append(el('span.dc-stepnote', { text: s.last_note }));
  return { tone: info.tone, body: a };
}

function mdNode(spec, src) {
  const node = el(spec);
  node.append(...renderMarkdown(src).childNodes);
  return node;
}

// The question as asked, under who waits and since when.
function questionParts(/** @type {NeedsOwner} */ q) {
  const head = el(
    'div.dc-needs-head',
    null,
    badge('Needs you', 'violet', 'question', 'is-strong'),
    q.reason ? el('span.dc-needs-reason', { text: reasonWords(q.reason) }) : null,
    agoOf(q.since) ? el('span.dc-muted', null, 'asked ', agoOf(q.since)) : null,
  );
  const quote = q.quote || q.about ? mdNode('blockquote.dc-quote.md', q.quote || yesText(q.about, q.reason)) : null;
  return [head, mdNode('div.dc-question.md', yesText(q.question, q.reason)), ...(quote ? [quote] : [])];
}

// The options as radio buttons, the recommended one marked.
function optionGroup(/** @type {NeedsOwner} */ q, /** @type {string} */ id) {
  const group = el('div.dc-options', { role: 'radiogroup', 'aria-label': 'Options' });
  const name = 'opt-' + id + '-' + askedOf(q);
  (q.options || []).forEach((o, i) => {
    const rec = q.recommendation && String(o) === String(q.recommendation);
    const input = el('input', { type: 'radio', name, value: o, id: name + '-' + i });
    const lab = el(
      'label.dc-option',
      { for: name + '-' + i, 'data-rec': rec ? '1' : null },
      input,
      el('span.dc-optmark'),
      el('span.dc-opttext', { text: String(o) }),
      rec ? el('span.dc-rec', { text: 'Recommended' }) : null,
    );
    group.append(lab);
  });
  return group;
}

// A recommendation that is none of the options is said on its own line.
const ownRecommendation = (/** @type {NeedsOwner} */ q) =>
  !!q.recommendation && !(q.options || []).some((o) => String(o) === String(q.recommendation));

/**
 * The owner's question and the Answer box (POST /api/work/answer).
 * @param {DocsState} docs
 * @param {NeedsOwner} q
 * @param {string} id the task's
 */
export function needsPanel(docs, q, id) {
  const box = /** @type {import('./answers.js').AnswerBox} */ (
    el('section.dc-needs', { 'aria-label': 'This task needs you', 'data-task': id })
  );
  box.said = JSON.stringify([q.question, q.quote || q.about, q.options, q.recommendation, q.since, answerTakesWords()]);
  box.append(...questionParts(q));
  const form = el('form.dc-answer', { novalidate: true });
  const group = optionGroup(q, id);
  if (ownRecommendation(q)) {
    box.append(el('p.dc-recnote', null, el('b', { text: 'Recommendation: ' }), q.recommendation));
  }
  // No words box when the answer command has no place for the words: they
  // would be dropped, so an answer is an option alone.
  const words = answerTakesWords()
    ? el('textarea.dc-words', { rows: '2', maxlength: '2000', placeholder: 'Your words', 'aria-label': 'Your words' })
    : null;
  const send = el('button.dc-send', { type: 'submit', text: 'Answer', disabled: true });
  const result = el('p.dc-result', { role: 'status', 'aria-live': 'polite' });
  form.append(group, ...(words ? [words] : []), el('div.dc-answer-row', null, send), result);
  const answer = answerable(box, { task: id, q, group, words, send, result, sent: docs.answered });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    answer();
  });
  box.append(form);
  return box;
}

// What went wrong, in one plain line, from the status the monitor sent.
function reasonOf(r) {
  if (r.status === 503) return 'The agent system is not connected.';
  if (r.status === 502) {
    // The monitor's own words for a run without an answer (internal/v3/asys.go).
    if (/^agent-sys did not answer within /.test(r.error)) return 'The agent system did not answer in time.';
    if (/^agent-sys could not be started/.test(r.error)) return 'The agent system could not be started.';
    return 'The agent system’s answer could not be used.';
  }
  if (!r.status) return 'The monitor could not be reached.';
  if (r.status === 200) return 'The monitor’s answer could not be used.';
  return 'The monitor answered with status ' + r.status + '.';
}

// Retry, and the Raw toggle only when the server sent words to show (with no
// answer, or one of no use, there are only the page's own).
function errorActions(rawText, retry) {
  const rawBox = el('pre.dc-rawtext.dc-error-raw', { hidden: true, text: rawText });
  const retryBtn = /** @type {HTMLButtonElement} */ (el('button.dc-retry', { type: 'button', text: 'Retry' }));
  retryBtn.addEventListener('click', () => {
    retryBtn.disabled = true;
    retryBtn.textContent = 'Reading…';
    retry();
  });
  const rawBtn = el('button.dc-raw.dc-error-rawbtn', { type: 'button', 'aria-pressed': 'false', text: 'Raw' });
  rawBtn.title = 'Raw text';
  rawBtn.addEventListener('click', () => {
    const on = rawBtn.getAttribute('aria-pressed') !== 'true';
    rawBtn.setAttribute('aria-pressed', String(on));
    rawBox.hidden = !on;
  });
  const row = el('div.dc-error-actions', null, retryBtn, rawText ? rawBtn : null);
  return { retryBtn, row, rawBox: rawText ? rawBox : null };
}

/**
 * A compact card inside the normal document layout, under the bar that names
 * what was asked for: what failed, a one-line plain reason and what can be done.
 * @param {string} kind what was asked for
 * @param {string} id
 * @param {{ status?: number, error?: string }} r the reading that failed
 * @param {() => void} retry
 * @returns {DocParts & { retryBtn: HTMLButtonElement }}
 */
export function errorParts(kind, id, r, retry) {
  const { label, shown, title: said, gone } = errorWords(kind, id, r, topName());
  const rawText = r.status && r.status !== 200 ? String(r.error || '') : '';
  const card = el('div.dc-error', { role: 'alert', 'data-status': String(r.status || 0) });
  const mark = el('span.dc-error-mark');
  mark.innerHTML = gone ? v3icons.search : v3icons.alert;
  // The title says all there is to say of one that does not exist.
  const reason = gone ? null : el('p.dc-error-reason', { text: reasonOf(r) });
  const { retryBtn, row, rawBox } = errorActions(rawText, retry);
  const title = el('b', { text: said });
  card.append(mark, el('div.dc-error-body', null, title, reason, row, rawBox));
  const head = el('header.dc-head', null, el('div.dc-title', null, el('span.dc-id', { text: shown }), el('h1', { text: label })));
  const main = el('div.dc-main', null, card);
  const key = 'error:' + kind + id + ':' + r.status + ':' + rawText;
  return { head, main, rail: null, single: true, noRaw: true, key, retryBtn };
}
