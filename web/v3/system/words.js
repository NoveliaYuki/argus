// What the sweeps, the deaths and the notification log say, in plain words.
// No DOM here: web/words_test.go runs it in Node.

// Counted keys of a sweep's summary: one, more than one.
const COUNTS = {
  died: ['worker died', 'workers died'],
  silent: ['worker silent', 'workers silent'],
  reap_failed: ['ended job not checked', 'ended jobs not checked'],
  expired: ['vault pass expired', 'vault passes expired'],
  usage_rows: ['usage record read', 'usage records read'],
  woken: ['task woken', 'tasks woken'],
  wake_invalid: ['broken wake-up', 'broken wake-ups'],
  notified: ['notification sent', 'notifications sent'],
  notify_held: ['notification held back', 'notifications held back'],
  review_changes: ['review changed', 'reviews changed'],
  review_unchecked: ['review not checked', 'reviews not checked'],
  flagged: ['task flagged', 'tasks flagged'],
  standard_unchecked: ['task not checked', 'tasks not checked'],
  memories_expired: ['memory note expired', 'memory notes expired'],
  litter_folders: ['old run folder', 'old run folders'],
  litter_not_checked: ['work folder not checked', 'work folders not checked'],
  cleanup_folders: ['folder cleaned up', 'folders cleaned up'],
  cleanup_freed_mb: ['MB freed', 'MB freed'],
  bytecode: ['Python file compiled', 'Python files compiled'],
  trim_freed_mb: ['MB freed', 'MB freed'],
  trim_work_folders: ['work folder removed', 'work folders removed'],
  trim_errors: ['file or folder not removed', 'files or folders not removed'],
  trim_failed: ['cleanup step failed', 'cleanup steps failed'],
  trim_caches_in_use: ['cache in use and kept', 'caches in use and kept'],
  trim_caches_use_unknown: ['cache kept (use unknown)', 'caches kept (use unknown)'],
  trim_temp_use_unknown: ['temporary folder kept (use unknown)', 'temporary folders kept (use unknown)'],
  trim_folders_use_unknown: ['work folder kept (use unknown)', 'work folders kept (use unknown)'],
  report_notes_expired: ['old report note expired', 'old report notes expired'],
  report_notes_moved: ['old report note moved', 'old report notes moved'],
  report_notes_left: ['old report note left', 'old report notes left'],
  usage_weeks_waiting: ['usage week waiting', 'usage weeks waiting'],
  janitor_tasks: ['cleanup task added', 'cleanup tasks added'],
  failures: ['failure counted', 'failures counted'],
  live_probe_open: ['memory probe open', 'memory probes open'],
  live_probe_started: ['memory probe started', 'memory probes started'],
};

// Keys that only say that something is so.
const FLAGS = {
  usage_report: 'usage report written',
  disk_low: 'disk space low',
  cleanup_waiting: 'cleanup waiting',
  trim_temp_incomplete: 'temporary folders not all seen',
  live_probe_incomplete: 'memory probe incomplete',
  live_probe_gave_up: 'memory probe result not reported',
  live_probe_untold: 'memory probe failure not reported',
};

// Keys that measure something: what stands before the number and after it.
const SIZES = {
  disk_free_gb: ['', ' GB free on the disk'],
  event_service_gb: ['file service at ', ' GB'],
};

const QUOTA = { ok: '', off: '', warn: 'usage warning', brake: 'usage brake on' };

const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

/** The classes a failure's cause is counted under, as the page names them. */
export const CLASS_NAMES = { env: 'Environment', model: 'Model', tool: 'Tool', grader: 'Grader', other: 'Other', unknown: 'Unknown' };

// "died (env)" and "failed (model)", as a line of the log says how a job ended:
// there the class reads in lower case, inside its sentence.
const ENDED = new RegExp('\\b(died|failed) \\((' + Object.keys(CLASS_NAMES).join('|') + ')\\)', 'g');

/**
 * A key nobody has worded: "new_thing" -> "new thing".
 * @param {unknown} key
 */
export const readable = (key) => String(key).replace(/[_-]+/g, ' ').trim();

// A flag says its phrase only where it is set. Any other value is shown with
// it: the error that kept a failure from being told, or a word like "failed".
// The usage report's value counts what was written, so any number sets it.
function flag(key, value) {
  if (/^(1|true)$/i.test(value) || (key === 'usage_report' && /^\d+$/.test(value))) return FLAGS[key];
  if (/^false$/i.test(value)) return '';
  return (key === 'live_probe_untold' ? FLAGS[key] : readable(key)) + ': ' + value;
}

// The phrase of a key that has one for this value, else null.
function phrase(key, value) {
  if (own(FLAGS, key)) return flag(key, value);
  if (own(COUNTS, key) && /^\d+$/.test(value)) return value + ' ' + COUNTS[key][value === '1' ? 0 : 1];
  if (own(SIZES, key) && /^\d+(\.\d+)?$/.test(value)) return SIZES[key].join(value);
  return null;
}

function part(key, value) {
  if (value === '0' || value === '') return '';
  if (key === 'quota') return own(QUOTA, value) ? QUOTA[value] : 'usage budget: ' + readable(value);
  const said = phrase(key, value);
  if (said !== null) return said;
  if (key.endsWith('_skipped')) return readable(key);
  return readable(key) + ': ' + value;
}

/**
 * What the status says of a part it cannot answer for, in plain words: without
 * the command it names to see more, the numbers of the checks and backticks.
 * @param {unknown} text
 */
export function partWords(text) {
  return String(text || '')
    .replace(/(?:;\s*)?`[^`]*`\s+(?:shows|lists|prints)\b[^;]*/g, '')
    .replace(/\s*\((?:checks? [0-9]+(?:, [0-9]+)*|no check named)\)/g, '')
    .replace(/`/g, '')
    .replace(/^;\s*/, '')
    .trim();
}

/**
 * A sweep's summary is "key=value key=value ..." in the live system, cut with
 * "…" where it is long. Anything else is shown as it is. "" for no summary.
 * @param {unknown} summary
 */
export function sweepWords(summary) {
  const text = String(summary || '').trim();
  if (!/^[a-z][a-z0-9_-]*=/.test(text)) return text;
  const tokens = text.split(/\s+/);
  const cut = /(…|\.\.\.|\[\.\.\.\])$/.test(text);
  if (cut) tokens.pop();
  const pairs = [];
  for (const t of tokens) {
    const m = /^([a-z][a-z0-9_-]*)=(.*)$/.exec(t);
    if (m) pairs.push([m[1], m[2]]);
    else if (pairs.length) pairs[pairs.length - 1][1] += ' ' + t;
  }
  const said = pairs
    .map(([k, v]) => part(k, v))
    .filter(Boolean)
    .join(', ');
  return (said || 'Quiet') + (cut ? ' …' : '');
}

// The keys that are worded in another text: those of our own summaries, and an
// exit status, whose 0 says something.
const known = (k) => own(COUNTS, k) || own(FLAGS, k) || k === 'exit';

// A bracketed list of "key=number", or one "key=value" standing by itself (not
// part of an address or an option); "…" stands for a number that differs.
const PAIRS = /(\s*)\(([a-z_]+=(?:\d+|…)(?:,\s*[a-z_]+=(?:\d+|…))*)\)|(^|[\s;,([])([a-z][a-z_]*)=([a-z0-9]+|…)(?=$|[\s;,)\]…]|\.(?:\s|$))/g;

function pairWords(zeros, all, space, list, lead, key, value) {
  if (list === undefined) {
    if (key === 'quota') return own(QUOTA, value) && QUOTA[value] ? lead + QUOTA[value] : all;
    return known(key) && /^(\d+|…)$/.test(value) ? lead + readable(key) + ': ' + value : all;
  }
  const pairs = list.split(',').map((x) => x.trim().split('='));
  if (!pairs.every(([k]) => known(k))) return all;
  const some = pairs.filter(([k, n]) => zeros || n !== '0' || k === 'exit');
  return some.length ? space + '(' + some.map(([k, n]) => readable(k) + ': ' + n).join(', ') + ')' : '';
}

// A cause up to its exit code.
const EXIT = /^.*?\bexit(?: code| status)? (?:\d+|…)(?=:)/;

const OPENERS = '([{';
const CLOSERS = ')]}';

// Whether every bracket has its partner.
function paired(text) {
  const open = [];
  for (const c of text) {
    if (OPENERS.includes(c)) open.push(CLOSERS[OPENERS.indexOf(c)]);
    else if (CLOSERS.includes(c) && open.pop() !== c) return false;
  }
  return !open.length;
}

// Without the bracket at its end that has no partner: what a cut left behind.
function unbracketed(text) {
  const last = text.slice(-1);
  if (!last || !(OPENERS + CLOSERS).includes(last)) return text;
  const open = [];
  for (const c of text.slice(0, -1)) {
    if (OPENERS.includes(c)) open.push(CLOSERS[OPENERS.indexOf(c)]);
    else if (c === open[open.length - 1]) open.pop();
  }
  return open[open.length - 1] === last ? text : text.slice(0, -1).trimEnd();
}

// Where only "…" and punctuation follow an exit code, the exit part stands
// alone. A letter or a digit is never left out: two causes that differ in a
// word must not read the same.
function said(text) {
  const code = EXIT.exec(text)?.[0];
  if (!code || !paired(code)) return text;
  const rest = text.slice(code.length);
  return rest.includes('…') && !/[\p{L}\p{N}]/u.test(rest) ? code : text;
}

/**
 * The whole of a death's cause or a notification: a last note that was never
 * written is left out, and the keys of our own summaries written as "key=value"
 * read as words, their zeros gone from a list. Every other text stays as it is.
 * @param {unknown} text
 */
export function wholeCauseWords(text) {
  return String(text || '')
    .replace(/(?:;\s*)?\blast note:\s*(?:-\s*)?(?=;|$)/g, '')
    .replace(PAIRS, (...found) => pairWords(false, ...found))
    .replace(/^;\s*/, '')
    .trim();
}

/**
 * A text cut at the ids of tasks and jobs that stand alone: they are at the odd
 * places. One inside a path or a file name is part of that.
 * @param {unknown} text
 */
export const idParts = (text) => String(text || '').split(/(?<![\w\-/.])([TJ]-[0-9]{1,9})(?![\w\-/]|\.\w)/);

/**
 * A cause as it is shown: every word of it, without a colon or a lone bracket at
 * its end.
 * @param {unknown} text
 */
export function causeWords(text) {
  const whole = wholeCauseWords(text).replace(/[\s:]+$/, '');
  return said(unbracketed(whole).replace(/[\s:]+$/, ''));
}

/**
 * A line of the notification log as it is shown: every word of it, the keys of
 * our own summaries and the class of a cause read as words, but for a lone
 * bracket at its end.
 * @param {unknown} text
 */
export const lineWords = (text) =>
  unbracketed(
    String(text || '')
      .replace(PAIRS, (...found) => pairWords(true, ...found))
      .replace(ENDED, (_, how, code) => how + ' (' + CLASS_NAMES[code].toLowerCase() + ')')
      .trim(),
  );

// A cause many failures share has a mark ("<n>" for a number, "<hex>",
// "<path>", "<sys>") for what differs from one to the next. It reads as "…",
// once where only a dot, a comma or a colon parts two of them. Any other word in
// angle brackets is the text's own.
const unmarked = (/** @type {unknown} */ text) =>
  String(text || '')
    .replace(/<(?:n|hex|path|sys)>/g, '…')
    .replace(/…(?:[.,:]?…)+/g, '…');

/**
 * A cause many failures share, as it is shown.
 * @param {unknown} text
 */
export const sharedCauseWords = (text) => causeWords(unmarked(text));

/**
 * The whole of a cause many failures share.
 * @param {unknown} text
 */
export const wholeSharedCauseWords = (text) => wholeCauseWords(unmarked(text));
