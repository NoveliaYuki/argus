// The answer to a task's question, wherever the question is shown: on the
// task's page, on the lane pages and in the side panel. A task may wait with
// several questions; each has its own box, draft and answer. What was typed and
// chosen is kept until it is sent and is the same in all of them; it outlasts
// leaving the page, a reload and a restart.
//
// Kept are the task, a digest of the question with the time it was asked, the
// words, the option chosen and the time; never the question itself. Drawing a
// question only reads what is kept. It goes when the answer was sent, when a
// newer reading of the task has no question or another one (answersRead) and
// the work feed does not list it either (feedRead), and at the first start
// after 14 days. An answer that was taken is remembered
// while the page lives: an older reading may still show its question.

import { now, prefs, asRecord } from '../app/util.js';
import { action } from '../app/store.js';

const KEPT = 'agents.draft.';
const DAYS_14 = 14 * 24 * 3600 * 1000;

// 53 bits of a text, as a short word (cyrb53): enough to tell questions apart.
function digest(text) {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}

/**
 * What tells one question from another: the same words asked again later are
 * another question.
 * @param {{ question?: string, since?: string | null }} q
 */
export const askedOf = (q) => digest(JSON.stringify([q.question || '', q.since || '']));

const keyOf = (task, asked) => KEPT + task + '.' + asked;

// The questions of each task as the work feed last listed them; null before it did.
let listed = /** @type {Map<string, Set<string>> | null} */ (null);
const several = (/** @type {string} */ task) => (listed?.get(task)?.size || 0) > 1;

const RUN_S = 120;

/**
 * The time an answer surely speaks of: what it tells was read no earlier. Its
 * age counts from the end of the server's run, in whole seconds and so up to
 * one more, and a run may have taken as long as its limit can be set to
 * (work.asys.timeout, 120 s); the server does not say how long it took.
 * @param {number} began when it was asked for
 * @param {{ fresh_s?: unknown }} d the answer
 */
export function asOf(began, d) {
  return began - ((Number(d.fresh_s) || 0) + 1 + RUN_S) * 1000;
}

for (const key of prefs.keys(KEPT)) {
  const d = prefs.get(key, null);
  if (!d || typeof d.at !== 'number' || now() - d.at > DAYS_14) prefs.remove(key);
}

// The answers taken, by the key they were kept under: { at, words, option,
// message }. Every box of such a question stands as sent.
const taken = new Map();

// Every box of a task's question in the page.
/** @typedef {HTMLElement & { again(): void, said?: string }} AnswerBox  what `answerable` was given */
const boxesOf = (/** @type {string} */ task, /** @type {string} */ asked) =>
  [.../** @type {NodeListOf<AnswerBox>} */ (document.querySelectorAll('[data-asked="' + asked + '"]'))].filter(
    (n) => n.dataset.task === task,
  );

// A question still asked although it was answered before the reading can be
// answered again. One no longer asked stays taken, for a page still drawn from
// an older reading.
function reopen(tasks, at) {
  for (const t of taken.size ? tasks : []) {
    if (!t.needs_owner) continue;
    const asked = askedOf(t.needs_owner);
    const key = keyOf(t.task, asked);
    if (!taken.has(key) || taken.get(key).at >= at) continue;
    taken.delete(key);
    for (const n of boxesOf(t.task, asked)) n.again();
  }
}

// Whether the question of a kept answer is asked no more, by the feed or by this
// reading of its task, `q`. Of a task's several questions such a reading holds
// one, so before the feed has spoken an answer to one of several stays.
function gone(d, q) {
  if (listed?.get(d.task)?.has(d.asked)) return false;
  return !q || (askedOf(q) !== d.asked && !(d.more && !listed));
}

// What was kept before the reading for a question no longer asked goes.
function forget(tasks, at) {
  const kept = prefs
    .keys(KEPT)
    .map((key) => [key, prefs.get(key, null)])
    .filter(([, d]) => d && d.at < at);
  if (!kept.length) return;
  const read = new Map(tasks.map((t) => [t.task, t.needs_owner]));
  for (const [key, d] of kept) {
    if (read.has(d.task) && gone(d, read.get(d.task))) prefs.remove(key);
  }
}

/**
 * Takes a reading of tasks into the kept and taken answers.
 * @param {Pick<PipeTask, 'task' | 'needs_owner'>[]} tasks as they were read
 * @param {number} at the time they were so
 */
export function answersRead(tasks, at) {
  reopen(tasks, at);
  forget(tasks, at);
}

/**
 * Takes the work feed's questions, the only reading that holds more than one of a task.
 * @param {{ task?: string, question?: string, since?: string | null }[]} questions
 * @param {number} at the time they were so
 */
export function feedRead(questions, at) {
  listed = new Map();
  for (const q of questions) {
    const task = q.task || '';
    listed.set(task, (listed.get(task) || new Set()).add(askedOf(q)));
  }
  reopen(
    questions.map((q) => /** @type {any} */ ({ task: q.task, needs_owner: q })),
    at,
  );
}

// The answers on their way, by the key they are kept under.
const flying = new Set();

// The controls of one box: what they hold and how they stand.
function controlsOf({ group, words, send, result }) {
  const inputs = [...group.querySelectorAll('input')];
  const chosen = () => inputs.find((i) => i.checked);
  const typed = () => (words ? words.value.trim() : '');
  // Answer is on when an option is chosen or the words box has text.
  const ready = () => !!chosen() || !!typed();
  const say = (text, tone = '') => {
    result.textContent = text;
    result.dataset.tone = tone;
  };
  const fill = (d) => {
    if (words) words.value = typeof d.words === 'string' ? d.words : '';
    for (const i of inputs) i.checked = i.value === d.option;
  };
  return { inputs, words, send, chosen, typed, ready, say, fill };
}

// How a box stands: 'sending' and 'sent' hold it, '' lets it go again.
function stand(box, c, state, text, tone) {
  delete box.dataset.sending;
  delete box.dataset.sent;
  if (state) box.dataset[state] = '1';
  for (const i of c.inputs) i.disabled = !!state;
  if (c.words) {
    c.words.readOnly = state === 'sending';
    c.words.disabled = state === 'sent';
  }
  c.send.disabled = !!state || !c.ready();
  c.say(text, tone);
}

function keepDraft(box, c, { task, asked, key }) {
  if (box.dataset.sending || box.dataset.sent) return;
  const option = c.chosen() ? c.chosen().value : '';
  // Without a words box the words kept before stay kept.
  const text = c.words ? c.words.value : (prefs.get(key, null) || {}).words || '';
  if (option || text) prefs.set(key, { task, asked, words: text, option, at: now(), ...(several(task) ? { more: true } : {}) });
  else prefs.remove(key);
  c.send.disabled = !c.ready();
  c.say('');
}

// A double-click on an option row selects it and answers, like the button.
function answerOnDoubleClick(e, send) {
  const label = e.target.closest && e.target.closest('label');
  const input = label && label.querySelector('input');
  if (!input || input.disabled) return;
  if (!input.checked) {
    input.checked = true;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }
  if (!send.disabled) send.click();
}

/**
 * The server's word on an answer; one that did not arrive, or cannot be read,
 * says why.
 *
 * @param {Record<string, unknown>} body
 */
export async function post(body) {
  try {
    return asRecord(await action('/api/work/answer', { body }));
  } catch (err) {
    return { ok: false, message: (err && err.body && err.body.message) || String((err && err.message) || err) };
  }
}

// What the box holds, with the words of the question it answers: the server
// refuses it once the task asks that one no more.
function answerOf({ task, question }, c) {
  const body = /** @type {Record<string, string>} */ (question ? { task, question } : { task });
  if (c.chosen()) body.option = c.chosen().value;
  if (c.typed()) body.words = c.typed();
  return body;
}

// Remembers an answer that was taken, and says on every box what became of it.
function settle(boxes, key, body, r) {
  if (r.ok) {
    taken.set(key, { at: now(), words: body.words || '', option: body.option || '', message: r.message || 'Answered.' });
    prefs.remove(key);
  }
  for (const n of boxes) {
    if (r.ok) n.stand('sent', taken.get(key).message, 'ok');
    else n.stand('', r.message || 'The answer was not accepted.', 'bad');
  }
}

// Sends what the box holds; `all` gives every box of the question.
async function sendAnswer(c, of, all, sent) {
  const { key } = of;
  if (c.send.disabled || flying.has(key) || taken.has(key)) return;
  const body = answerOf(of, c);
  flying.add(key);
  for (const n of all()) n.stand('sending', 'Sending…');
  const r = await post(body);
  flying.delete(key);
  settle(all(), key, body, r);
  if (r.ok) sent();
}

// Puts back what was taken or kept for the question.
function restore(box, c, key) {
  const was = taken.get(key);
  const had = was || prefs.get(key, null);
  if (had) c.fill(had);
  c.send.disabled = !c.ready();
  if (was) box.stand('sent', was.message, 'ok');
  else if (flying.has(key)) box.stand('sending', 'Sending…');
}

/**
 * Makes the box of a question answerable.
 * @param {any} box the question's element
 * @param {object} of
 * @param {string} of.task
 * @param {NeedsOwner} of.q
 * @param {HTMLElement} of.group holds the options
 * @param {any} of.words the text box; null when the answer command has no place for words
 * @param {any} of.send the button
 * @param {HTMLElement} of.result the line that says what became of the answer
 * @param {() => unknown} of.sent called after an answer was taken
 * @returns {() => Promise<void>} sends the answer
 */
export function answerable(box, { task, q, group, words, send, result, sent }) {
  const asked = askedOf(q);
  const question = typeof q.question === 'string' ? q.question : '';
  const of = { task, asked, key: keyOf(task, asked), question };
  const c = controlsOf({ group, words, send, result });

  box.dataset.task = task;
  box.dataset.asked = asked;
  box.stand = (state, text, tone) => stand(box, c, state, text, tone);
  // Empty, to be answered again.
  box.again = () => {
    c.fill({ words: '', option: '' });
    box.stand('', '');
  };
  // Every box of this question, this one too when the page left it.
  const all = () => new Set([box, ...boxesOf(task, asked)]);

  const changed = () => keepDraft(box, c, of);
  group.addEventListener('change', changed);
  if (words) words.addEventListener('input', changed);
  group.addEventListener('dblclick', (e) => answerOnDoubleClick(e, send));
  restore(box, c, of.key);

  return () => sendAnswer(c, of, all, sent);
}
