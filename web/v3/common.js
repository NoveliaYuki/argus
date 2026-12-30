// Shared words, icons and small formatters of the v3 pages (the Agents canvas
// and its documents). Colour is never the only signal: every state
// has a word and a shape.

import { el, ms, now, shortDuration } from '../app/util.js';

const svg = (body, cls = '') =>
  '<svg class="v3i ' +
  cls +
  '" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">' +
  body +
  '</svg>';

// 16 x 16 line icons, by name.
export const v3icons = {
  running: svg('<path d="M8 2.2a5.8 5.8 0 1 0 5.8 5.8"/><path d="M8 5.2v3l2 1.2"/>'),
  succeeded: svg('<circle cx="8" cy="8" r="5.8"/><path d="m5.4 8.2 1.8 1.8 3.4-3.8"/>'),
  failed: svg('<circle cx="8" cy="8" r="5.8"/><path d="m5.9 5.9 4.2 4.2M10.1 5.9 5.9 10.1"/>'),
  died: svg(
    '<path d="M8 2.2c-2.6 0-4.4 1.9-4.4 4.4 0 1.3.5 2.2 1.3 2.9V12h6.2V9.5c.8-.7 1.3-1.6 1.3-2.9 0-2.5-1.8-4.4-4.4-4.4Z"/><path d="M6.4 7.2h.01M9.6 7.2h.01M7 12v1.5M9 12v1.5"/>',
  ),
  queued: svg('<circle cx="8" cy="8" r="5.8" stroke-dasharray="2.2 2.2"/>'),
  cancelled: svg('<circle cx="8" cy="8" r="5.8"/><path d="M4.6 11.4 11.4 4.6"/>'),
  question: svg('<circle cx="8" cy="8" r="5.8"/><path d="M6.2 6.4a1.8 1.8 0 1 1 2.6 1.6c-.5.3-.8.6-.8 1.2M8 11.2h.01"/>'),
  clock: svg('<circle cx="8" cy="8" r="5.8"/><path d="M8 4.8V8l2.2 1.4"/>'),
  alert: svg('<path d="M8 2.6 14 13H2Z"/><path d="M8 6.6v3M8 11.4h.01"/>'),
  flame: svg(
    '<path d="M8 14c-2.6 0-4.2-1.7-4.2-3.9 0-1.9 1.3-3 2.1-4.3.4-.7.5-1.5.4-2.4 1.9.8 3.2 2.5 3.4 4.1.5-.4.7-1 .8-1.6 1.1 1.1 1.7 2.4 1.7 3.7 0 2.4-1.7 4.4-4.2 4.4Z"/>',
  ),
  shield: svg('<path d="M8 2 13 4v3.6c0 3-2 4.9-5 6.4-3-1.5-5-3.4-5-6.4V4Z"/><path d="m5.8 8 1.6 1.6 2.8-3"/>'),
  back: svg('<path d="M9.5 3.5 5 8l4.5 4.5"/>'),
  link: svg(
    '<path d="M6.8 9.2a2.6 2.6 0 0 0 3.7 0l2-2a2.6 2.6 0 0 0-3.7-3.7l-.6.6M9.2 6.8a2.6 2.6 0 0 0-3.7 0l-2 2a2.6 2.6 0 0 0 3.7 3.7l.6-.6"/>',
  ),
  fit: svg('<path d="M5.5 5.5h5v5h-5ZM8 1.8v2M8 12.2v2M1.8 8h2M12.2 8h2"/>'),
  fullscreen: svg('<path d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10"/>'),
  fullscreenExit: svg('<path d="M6 2.5V6H2.5M13.5 6H10V2.5M10 13.5V10h3.5M2.5 10H6v3.5"/>'),
  plus: svg('<path d="M8 3.5v9M3.5 8h9"/>'),
  minus: svg('<path d="M3.5 8h9"/>'),
  search: svg('<circle cx="7" cy="7" r="4.2"/><path d="m10.2 10.2 3.3 3.3"/>'),
  doc: svg('<path d="M4 2h5.5L12.5 5v9H4Z"/><path d="M9.5 2v3h3M6 8h4.5M6 10.5h4.5"/>'),
};

// The rail icon (24 x 24, like icons.js): a box that holds two others.
export const agentsRailIcon =
  '<svg class="icon" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">' +
  '<rect x="8" y="3" width="8" height="5.4" rx="1.6"/><rect x="2.8" y="15.6" width="7.6" height="5.4" rx="1.6"/>' +
  '<rect x="13.6" y="15.6" width="7.6" height="5.4" rx="1.6"/><path d="M12 8.4v3.4M6.6 15.6v-2.4a1.4 1.4 0 0 1 1.4-1.4h8a1.4 1.4 0 0 1 1.4 1.4v2.4"/></svg>';

const STATUS = {
  running: { word: 'Running', icon: 'running', tone: 'accent' },
  succeeded: { word: 'Succeeded', icon: 'succeeded', tone: 'ok' },
  failed: { word: 'Failed', icon: 'failed', tone: 'bad' },
  died: { word: 'Died', icon: 'died', tone: 'bad' },
  queued: { word: 'Queued', icon: 'queued', tone: 'muted' },
  cancelled: { word: 'Cancelled', icon: 'cancelled', tone: 'muted' },
};

/**
 * A job status of any spelling as one of the six above.
 * @param {string | null | undefined} s
 * @returns {keyof typeof STATUS}
 */
export function statusKey(s) {
  s = String(s || '').toLowerCase();
  if (STATUS[s]) return /** @type {keyof typeof STATUS} */ (s);
  if (['done', 'ok', 'success', 'passed', 'complete', 'completed', 'finished'].includes(s)) return 'succeeded';
  if (['error', 'errored', 'refused', 'timeout', 'timed_out'].includes(s)) return 'failed';
  if (['dead', 'killed', 'lost', 'stalled'].includes(s)) return 'died';
  if (['pending', 'planned', 'waiting', 'scheduled', 'blocked'].includes(s)) return 'queued';
  if (['canceled', 'skipped', 'aborted'].includes(s)) return 'cancelled';
  if (['active', 'working', 'started', 'in_progress'].includes(s)) return 'running';
  return 'queued';
}
/**
 * The word, icon and tone of a job status.
 * @param {string | null | undefined} s
 */
export const statusInfo = (s) => STATUS[statusKey(s)];

/**
 * What a task shows as, from its state and flags (a task needing the owner is
 * that before anything else).
 * @param {{ needs_owner?: unknown, stalled?: unknown, waiting?: unknown, state?: string }} t
 */
export function taskState(t) {
  if (t.needs_owner) return 'needs_owner';
  if (t.stalled || t.state === 'stalled') return 'stalled';
  const s = String(t.state || '').toLowerCase();
  if (t.waiting && (s === 'waiting' || s === 'active' || !s)) return 'waiting';
  return s || 'planned';
}

export const STATE_WORD = {
  needs_owner: 'Needs you',
  stalled: 'Stalled',
  active: 'Active',
  waiting: 'Waiting',
  planned: 'Planned',
  done: 'Done',
  cancelled: 'Cancelled',
};
export const STATE_TONE = {
  needs_owner: 'violet',
  stalled: 'bad',
  active: 'accent',
  waiting: 'warn',
  planned: 'muted',
  done: 'ok',
  cancelled: 'muted',
};
export const PRIORITY_TONE = { urgent: 'bad', important: 'warn', routine: 'muted' };

/**
 * A review badge of any spelling ("FIX_NEEDED", "Fix needed") as a key.
 * Verified is that word alone: a badge not known here must never read as it.
 * @param {any} r the badge, or the review that holds it
 */
export function reviewKey(r) {
  const b = String((r && (r.badge || r)) || '')
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  if (!b || b === 'none' || b === 'no_review') return '';
  if (b.startsWith('stale')) return 'stale';
  if (b.startsWith('fix')) return 'fix_needed';
  if (b.startsWith('prov')) return 'provisional';
  return b;
}
export const REVIEW = {
  verified: { word: 'Verified', tone: 'ok', icon: 'shield' },
  stale: { word: 'Stale', tone: 'warn', icon: 'clock' },
  fix_needed: { word: 'Fix needed', tone: 'bad', icon: 'alert' },
  provisional: { word: 'Provisional', tone: 'cyan', icon: 'shield' },
  partial: { word: 'Partial', tone: 'warn', icon: 'queued' },
  unchecked: { word: 'Unchecked', tone: 'warn', icon: 'question' },
};

/**
 * A duration in words; nothing for no number.
 * @param {unknown} seconds
 */
export function dur(seconds) {
  if (typeof seconds !== 'number' || !(seconds >= 0)) return '';
  return shortDuration(seconds * 1000);
}

/**
 * A token count, shortened to k or M.
 * @param {unknown} n
 */
export function tokens(n) {
  if (typeof n !== 'number' || !isFinite(n)) return '–';
  if (n >= 1e6) return (n / 1e6).toFixed(n >= 1e7 ? 0 : 1).replace(/\.0$/, '') + 'M';
  if (n >= 1e3) return (n / 1e3).toFixed(n >= 1e5 ? 0 : 1).replace(/\.0$/, '') + 'k';
  return String(Math.round(n));
}

/**
 * A step's duration in seconds, live for a running step.
 * @param {{ status?: string, started?: string | null, duration_s?: number | null }} s
 */
export function stepSeconds(s) {
  if (statusKey(s.status) === 'running') {
    const t = ms(s.started);
    if (!isNaN(t)) return Math.max(0, (now() - t) / 1000);
  }
  return typeof s.duration_s === 'number' ? s.duration_s : NaN;
}

/**
 * A badge element.
 * @param {string} word
 * @param {string} tone
 * @param {string | null} [icon] a name of v3icons
 * @param {string} [extra] a class of its own
 */
export function badge(word, tone, icon, extra) {
  const b = el('span.v3-badge', { 'data-tone': tone, class: extra || null });
  if (icon && v3icons[icon]) b.insertAdjacentHTML('beforeend', v3icons[icon]);
  b.append(el('span', { text: word }));
  return b;
}

/**
 * The route of a document of the Agents page.
 * @param {string} kind task, job, coordinator or orchestrator
 * @param {any} [id]
 */
export function routeOf(kind, id) {
  if (kind === 'task') return '#/agents/task/' + encodeURIComponent(id);
  if (kind === 'job') return '#/agents/job/' + encodeURIComponent(id);
  if (kind === 'coordinator') return '#/agents/coordinator/' + encodeURIComponent(id);
  if (kind === 'orchestrator') return '#/agents/orchestrator';
  return '#/agents';
}

// One line glyph per kind of agent (the Orchestrator, a coordinator, and each
// kind of worker), plus the key and the flag of the connections. 16 x 16, the
// same line style as the icons above.

export const glyphs = {
  orchestrator: svg('<path d="M2.6 12.2 2 5.6l3.4 2.9L8 3.4l2.6 5.1L14 5.6l-.6 6.6Z"/><path d="M3 14h10"/>'),
  coordinator: svg(
    '<circle cx="8" cy="8" r="1.9"/><circle cx="3.2" cy="3.8" r="1.3"/><circle cx="12.8" cy="3.8" r="1.3"/><circle cx="8" cy="13.2" r="1.3"/><path d="m4.3 4.8 2.3 2M11.7 4.8l-2.3 2M8 9.9v2"/>',
  ),
  build: svg('<path d="M8 2 13.5 5v6L8 14 2.5 11V5Z"/><path d="M2.5 5 8 8l5.5-3M8 8v6"/>'),
  fix: svg(
    '<path d="M10.4 2.4a3.3 3.3 0 0 0-3 4.4l-4.9 4.9a1.4 1.4 0 0 0 2 2l4.9-4.9a3.3 3.3 0 0 0 4.4-3l-2 1.9-1.8-.4-.4-1.8 1.9-2a3.3 3.3 0 0 0-1.1-.1Z"/>',
  ),
  review: svg('<path d="M1.8 8C3.3 5 5.5 3.6 8 3.6S12.7 5 14.2 8c-1.5 3-3.7 4.4-6.2 4.4S3.3 11 1.8 8Z"/><circle cx="8" cy="8" r="2"/>'),
  research: svg('<circle cx="7" cy="7" r="4.2"/><path d="m10.2 10.2 3.3 3.3"/>'),
  test: svg('<path d="M6.2 2.5h3.6M7 2.5v4L3.5 12.2a1.2 1.2 0 0 0 1 1.8h7a1.2 1.2 0 0 0 1-1.8L9 6.5v-4"/><path d="M5 10h6"/>'),
  docs: svg('<path d="M4 2h5.5L12.5 5v9H4Z"/><path d="M9.5 2v3h3M6 8h4.5M6 10.5h4.5"/>'),
  deploy: svg('<path d="M8 11V3M4.8 6.2 8 3l3.2 3.2M3 13.5h10"/>'),
  plan: svg('<path d="M3 4h1.6M3 8h1.6M3 12h1.6M7 4h6M7 8h6M7 12h4"/>'),
  job: svg('<circle cx="8" cy="8" r="5.6"/><circle cx="8" cy="8" r="1.6"/>'),
  key: svg('<circle cx="5.2" cy="10.8" r="2.6"/><path d="M7.2 8.8 13 3M11 5l1.7 1.7M9.4 6.6l1.4 1.4"/>'),
  flag: svg('<path d="M4 14.5V2.5M4 3h8.2l-2 3 2 3H4"/>'),
  chevron: svg('<path d="m4.5 6.5 3.5 3.5 3.5-3.5"/>'),
};
/**
 * The glyph of a kind of agent, the plain job's for one not known.
 * @param {string | null | undefined} kind
 */
export function glyphOf(kind) {
  const k = String(kind || '').toLowerCase();
  return glyphs[k] || glyphs.job;
}

// The shapes in the corner of a glyph, by state. The shape says it as much as
// the colour does.
const MARK = {
  running: '<circle cx="6" cy="6" r="3.2" fill="currentColor" stroke="none"/>',
  idle: '<circle cx="6" cy="6" r="2.8"/>',
  waiting: '<path d="M4.4 3.2v5.6M7.6 3.2v5.6"/>',
  finished: '<path d="m3 6.2 2 2 4-4.4"/>',
  failed: '<path d="m3.6 3.6 4.8 4.8M8.4 3.6 3.6 8.4"/>',
  died: '<path d="m3.6 3.6 4.8 4.8M8.4 3.6 3.6 8.4"/>',
};
/**
 * The mark in the corner of a glyph: a filled dot (running), a hollow circle
 * (idle), two bars (waiting), a check (finished), a cross (failed or died).
 * @param {string} state
 */
export function stateMark(state) {
  return (
    '<svg class="ag-mark-svg" viewBox="0 0 12 12" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">' +
    (MARK[state] || MARK.idle) +
    '</svg>'
  );
}

/**
 * A worker's state mark, the same in both looks: a turning spinner (running),
 * a check (finished), a cross (failed, died), a clock (queued, waiting, idle).
 * @param {string} s
 */
export const workerIco = (s) =>
  s === 'running' ? 'spin' : s === 'finished' ? 'check' : s === 'failed' || s === 'died' ? 'cross' : 'clock';
const WORKER_ICO = {
  spin: '<circle class="pr-ring" cx="6" cy="6" r="4.2" stroke-dasharray="19 8"/>',
  check: '<path d="m2.8 6.3 2.2 2.2 4.2-4.8"/>',
  cross: '<path d="m3.4 3.4 5.2 5.2M8.6 3.4 3.4 8.6"/>',
  clock: '<circle cx="6" cy="6" r="4.4"/><path d="M6 3.4V6l1.8 1.1"/>',
};
/**
 * The drawing of a worker's state mark.
 * @param {string} state
 */
export const workerSvg = (state) =>
  '<svg class="ag-mark-svg pr-ico-svg" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">' +
  WORKER_ICO[workerIco(state)] +
  '</svg>';
/**
 * What a card draws of the mark: nothing for the spinner, which the diagram
 * lays over the place kept free for it (canvas-cards.js, setTurn).
 * @param {string} state
 */
export const workerMark = (state) => (workerIco(state) === 'spin' ? '' : workerSvg(state));
// Every spinner stops while the page is hidden (a data attribute the CSS
// reads; no timers).
if (typeof document !== 'undefined')
  document.addEventListener('visibilitychange', () => {
    document.documentElement.toggleAttribute('data-page-hidden', document.hidden);
  });

/**
 * The family of a model name: its colour and shape on the chip.
 * @param {string | null | undefined} model
 */
export function modelFamily(model) {
  const m = String(model || '').toLowerCase();
  if (!m) return '';
  if (/(opus|sonnet|haiku|claude|fable)/.test(m)) return 'claude';
  if (/(gpt|codex|^o\d|openai)/.test(m)) return 'gpt';
  if (/(local|llama|qwen|gemma|mistral|\d+b$)/.test(m)) return 'local';
  return 'other';
}

// Why a question is put to the owner, and which kind of yes it asks for, in
// plain words. A code with no words here reads with spaces for its hyphens.
const REASON_WORDS = {
  ambiguous: 'Your words can be read two ways',
  unspecified: 'Something was left unspecified',
  'owner-yes': 'Your yes is needed',
};
const YES_WORDS = {
  'first-public-push': 'First public push',
  'major-version': 'Major version',
  'delete-unnamed-data': 'Deleting data',
  'money-legal': 'Money or legal',
  'orca-click': 'A click in Orca',
};
const spaced = (code) => String(code).replace(/[-_]+/g, ' ');

/**
 * Why a question is put to the owner, in words.
 * @param {string} code
 */
export const reasonWords = (code) => REASON_WORDS[code] || spaced(code);

// Why a job ended, by the class written for it; the System page's words.
const CLASS_WORDS = { env: 'Environment', model: 'Model', tool: 'Tool', grader: 'Grader', other: 'Other', unknown: 'Unknown' };
/**
 * The class of why a job ended, in words.
 * @param {string} code
 */
export const classWords = (code) => CLASS_WORDS[code] || spaced(code);

/**
 * A question's text, a kind of yes it starts with ("major-version: ...") put in
 * words.
 * @param {string | null | undefined} text
 * @param {string | null | undefined} [asked] the question's reason: only a
 *   reserved yes starts with a kind nobody knows yet
 */
export function yesText(text, asked) {
  return String(text || '').replace(/^([a-z0-9]+(?:-[a-z0-9]+)+):\s*/, (all, code) =>
    YES_WORDS[code] || asked === 'owner-yes' ? (YES_WORDS[code] || spaced(code)) + ': ' : all,
  );
}

/**
 * The counts of a review's findings, the zeros left out.
 * @param {Record<string, number> | null | undefined} counts
 */
export function findingWords(counts) {
  const found = Object.entries(counts || {}).filter(([, n]) => n > 0);
  return found.map(([kind, n]) => n + ' ' + spaced(kind) + (kind === 'nit' && n > 1 ? 's' : '')).join(', ') || 'Nothing found';
}

/**
 * A line of a task's file that repeats the reason of its question, in the same
 * words as the question's box.
 * @param {string | null | undefined} md
 */
export function noteWords(md) {
  return String(md || '').replace(
    /^- why you are asked: ([a-z0-9-]+)(.*)$/m,
    (all, code, rest) =>
      '- why you are asked: ' +
      reasonWords(code) +
      rest.replace(/(\(your yes for: )(.*)$/, (m, lead, about) => lead + yesText(about, code)),
  );
}
