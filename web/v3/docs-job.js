// The parts of one worker (a job): why it died, its spec, its result, its log
// tail and its journal. They stand beside the task's document, or make a
// document of their own when the job has no task that can be read.

import { el, when, isRecord } from '../app/util.js';
import { renderMarkdown } from './markdown.js';
import { outline, sectionEnd } from './taskfile.js';
import { pipe, findStep } from './data.js';
import { isWords, rowsOf } from './shapes.js';
import { v3icons, badge, statusInfo, statusKey, dur, routeOf, stepSeconds, classWords } from './common.js';
import { linkReports } from './docs-report.js';
import { none, sourceText, ran, fact, link, timeline, section, stepItem } from './docs-parts.js';

// The spec as the panel shows it. Left out: the title the bar holds, a line that says only what the head says
// and, beside the task's document, a section that is wholly the same as the
// document's section of the same meaning. Everything else stays as written,
// what is in doubt too; Raw shows it whole.
const MEANING = { 'done when': 'done means', 'owner words': 'intent', "owner's words": 'intent' };
const meaning = (name) => {
  const n = name
    .toLowerCase()
    .replace(/[\s#:]+$/, '')
    .replace(/’/g, "'");
  return MEANING[n] || n;
};
// The lines of a text without their list and quote marks, blank ones left out.
const bare = (lines) =>
  lines
    .map((l) => l.trim().replace(/^(?:>\s*)?(?:[-*]\s+(?:\[[ xX]\]\s*)?|\d+[.)]\s+)?/, ''))
    .filter(Boolean)
    .join('\n');
const linesOf = (rows, from, to) => rows.slice(from, to).map((x) => x.line);

// What each section of the document says, by its meaning. The proof under a
// criterion is not one of its lines.
function sectionsOf(md) {
  const rows = outline(md);
  const out = new Map();
  rows.forEach((r, i) => {
    if (!r.level) return;
    const lines = linesOf(rows, i + 1, sectionEnd(rows, i, r.level));
    const key = meaning(r.name);
    out.set(key, (out.get(key) || []).concat(bare(lines.filter((l) => !/^\s+(?:[-*]\s+)?evidence:/.test(l)))));
  });
  return out;
}

// Whether a line of the spec says only what the head of the document says.
function headSays(/** @type {JobDocument} */ d, /** @type {string | null | undefined} */ title, /** @type {string} */ line) {
  const task = /^Task:\s*(?:\[(T-\d+)\]\([^)]*\)|(T-\d+))(?::\s*(.*))?$/.exec(line);
  if (task) return (task[1] || task[2]) === d.task && (!task[3] || task[3] === title);
  const agent = 'Agent: `' + d.agent + '`';
  const model = agent + ', model `' + d.model + '`';
  const said = ['Job: ' + d.job, 'Job: ' + d.job + ' (' + d.kind + ', ' + d.agent + ')', 'Kind: ' + d.kind];
  if (d.branch) said.push('Branch: ' + d.branch);
  if (d.agent) for (const a of d.model ? [agent, model] : [agent]) said.push(a, a + ', attempt ' + d.attempt);
  return said.includes(line);
}

// Where the block that starts at row i ends, when the task's document says it
// already: a section, or the owner's words before the first one. 0 when it
// says something of its own.
function repeatEnd(rows, i, outer, same) {
  const r = rows[i];
  if (r.level) {
    const end = sectionEnd(rows, i, r.level);
    return same(r.name, bare(linesOf(rows, i + 1, end))) ? end : 0;
  }
  if (outer || r.code || !/^Owner words:/.test(r.line)) return 0;
  const end = sectionEnd(rows, i, 6);
  const said = bare([r.line.slice('Owner words:'.length), ...linesOf(rows, i + 1, end)]);
  return !said || same('intent', said) ? end : 0;
}

// Whether a spec's first heading repeats what the bar says.
const barSays = (name, d, title) => name === title || name === d.job + ' · ' + d.kind;

// The rows of the title and of the sections that are said elsewhere.
function repeatedRows(rows, d, title, beside) {
  const same = (name, said) => !!said && (beside.get(meaning(name)) || []).includes(said);
  const first = rows.findIndex((r) => r.line.trim());
  const gone = new Set();
  const drop = (from, to) => {
    while (to > from + 1 && !rows[to - 1].line.trim()) to--;
    for (let i = from; i < to; i++) gone.add(i);
  };
  // Only a section under no other heading than the title can be the document's.
  let outer = 0;
  rows.forEach((r, i) => {
    if (i === first && r.level === 1) {
      if (barSays(r.name, d, title)) gone.add(i);
      return;
    }
    const top = r.level && (!outer || r.level <= outer);
    if (r.level && !top) return;
    if (top) outer = r.level;
    const end = repeatEnd(rows, i, outer, same);
    if (end) drop(i, end);
  });
  return gone;
}

/**
 * A job's spec without what the page says already.
 * @param {JobDocument} d
 * @param {string | null | undefined} title
 * @param {string | null} [doc] the task's Markdown, when it stands beside
 */
export function specShown(d, title, doc) {
  const rows = outline(d.spec_md);
  const gone = repeatedRows(rows, d, title, sectionsOf(doc));
  rows.forEach((r, i) => {
    const line = r.line.trim();
    // A label with nothing under it says nothing at all.
    const bareLabel = line === 'Branch:' && !(rows[i + 1] && rows[i + 1].line.trim());
    if (!r.code && (bareLabel || headSays(d, title, line))) gone.add(i);
  });
  const out = [];
  rows.forEach((r, i) => {
    if (gone.has(i) || (!r.code && !r.line.trim() && !(out.length && out[out.length - 1].trim()))) return;
    out.push(r.line);
  });
  return out.join('\n').replace(/\s+$/, '');
}

// A job's result in plain words: only what has a value, and not what the
// panel says already (the status, the branch) or the number of its format.
const RESULT_LABELS = { branch: 'Branch', criteria: 'Done means', files_changed: 'Files changed', lessons: 'Lessons', next: 'Next' };
const SAID = new Set(['summary', 'commits', 'checks', 'schema', 'status']);
const empty = (v) => v == null || v === '' || (typeof v === 'object' && Object.values(v).every(empty));
const words = (k) =>
  RESULT_LABELS[k] ||
  String(k)
    .replace(/_/g, ' ')
    .replace(/^./, (c) => c.toUpperCase());
// One value as text: a yes or a no, or the named parts of an object.
const plain = (v) =>
  typeof v === 'boolean'
    ? v
      ? 'Yes'
      : 'No'
    : Array.isArray(v)
      ? v
          .filter((x) => !empty(x))
          .map(plain)
          .join(', ')
      : typeof v === 'object'
        ? Object.entries(v)
            .filter(([, x]) => !empty(x))
            .map(([k, x]) => words(k) + ': ' + plain(x))
            .join(' · ')
        : String(v);
const lastLine = (v) =>
  String(v || '')
    .trim()
    .split('\n')
    .pop();

// A commit written as words is its hash when it can be one: 40 hex signs, or 7
// to 39 with a digit and a letter among them. Other words stand whole, where a
// subject does.
const HASH = /^(?:[0-9a-f]{40}|(?=\d*[a-f])(?=[a-f]*\d)[0-9a-f]{7,39})$/i;
const commitOf = (words) => (HASH.test(words) ? { sha: words } : { subject: words });

function commitParts(commits) {
  // One commit is a record of its own as much as an entry of a list.
  const one = isRecord(commits) && (commits.sha || commits.subject);
  const rows = rowsOf(one ? [commits] : commits, commitOf);
  if (!rows.length) return [];
  const ul = el('ul.dc-commits');
  for (const { sha, subject } of rows) {
    const hash = sha ? el('code', { text: String(sha).slice(0, 10) }) : null;
    ul.append(el('li', null, hash, el('span', { text: subject || '' })));
  }
  return [el('h4.dc-subh', { text: 'Commits' }), ul];
}

const saidOf = (c) => String(c.status || c.result || '');
const passed = (c) => c.ok === true || c.exit === 0 || /^(pass|passed|ok|green|succeeded)$/i.test(saidOf(c));
const failed = (c) => c.ok === false || (typeof c.exit === 'number' && c.exit !== 0) || /^(fail|failed|red|error)$/i.test(saidOf(c));
const VERDICTS = { ok: ['✓', 'passed'], bad: ['✗', 'failed'], muted: ['·', 'unknown'] };
const verdictOf = (c) => (passed(c) ? 'ok' : failed(c) ? 'bad' : 'muted');

function checkRow(c) {
  const tone = verdictOf(c);
  const [mark, label] = VERDICTS[tone];
  return el(
    'tr',
    { 'data-tone': tone },
    el('td.dc-chk', { text: mark, 'aria-label': label }),
    el('td', null, el('code', { text: String(c.name || c.command || c.cmd || '') })),
    el('td.dc-muted', { text: String(c.detail || c.output || lastLine(c.output_tail) || saidOf(c)) }),
  );
}

// The checks come as a list, or by name.
const named = (name, v) => (typeof v === 'object' ? Object.assign({ name }, v) : { name, status: v });

function checkParts(checks) {
  const list = isRecord(checks) ? Object.entries(checks).map(([k, v]) => named(k, v)) : checks;
  const rows = rowsOf(list, (name) => ({ name }));
  if (!rows.length) return [];
  const table = el('table.dc-checks');
  for (const c of rows) table.append(checkRow(c));
  return [el('h4.dc-subh', { text: 'Checks' }), table];
}

// Done means as the task says them: the number, whether met, the proof.
const itemWords = (key, x) =>
  key === 'criteria' && x && typeof x === 'object'
    ? [x.met ? '✓' : '○', x.n, x.evidence].filter((y) => y != null && y !== '').join(' ')
    : plain(x);

function resultValue(key, v) {
  if (!Array.isArray(v)) return plain(v);
  return el('ul.dc-commits', null, ...v.filter((x) => !empty(x)).map((x) => el('li', null, el('span', { text: itemWords(key, x) }))));
}

// What the result has beyond its summary, commits and checks.
function otherValues(r, branch) {
  // The entries of a list have no names to be labels.
  if (Array.isArray(r)) return empty(r) ? [] : [resultValue('', r)];
  const dl = el('dl.dc-kv');
  for (const [k, v] of Object.entries(r)) {
    if (SAID.has(k) || empty(v) || (k === 'branch' && v === branch)) continue;
    const shown = resultValue(k, v);
    dl.append(el('dt', { text: words(k) }), el('dd', null, shown));
  }
  return dl.childElementCount ? [dl] : [];
}

function resultSection(/** @type {JobDocument} */ d) {
  // A result that is one text or number is its summary.
  const r = isWords(d.result) ? { summary: String(d.result) } : d.result;
  if (!r) return section('Result', none('No result yet.'));
  const summary = r.summary ? [el('p.dc-summary', { text: r.summary })] : [];
  const kids = [...summary, ...commitParts(r.commits), ...checkParts(r.checks), ...otherValues(r, d.branch)];
  return linkReports(section('Result', ...(kids.length ? kids : [none('Nothing was reported.')])), d.job || '', d.documents);
}

// A closing newline ends the last line, it does not start another.
const lineCount = (text) => {
  const n = String(text).replace(/\n$/, '').split('\n').length;
  return n + (n === 1 ? ' line' : ' lines');
};

function logSection(/** @type {JobDocument['log_tail']} */ lt) {
  const sec = /** @type {HTMLElement & { tail?: Record<string, string>, shown?: () => string }} */ (el('section.dc-sec.dc-logsec'));
  sec.append(el('h3.dc-sech', { text: 'Log tail' }));
  if (!lt || (!lt.stdout && !lt.stderr)) {
    sec.append(none('No output was kept for this job.'));
    return sec;
  }
  const tabs = el('div.dc-tabs', { role: 'tablist' });
  const pre = el('pre.dc-log', { tabindex: '0' });
  const names = [
    ['stdout', 'Output'],
    ['stderr', 'Errors'],
  ].filter(([k]) => lt[k]);
  let on = lt.stderr && !lt.stdout ? 'stderr' : 'stdout';
  const paint = () => {
    pre.textContent = /** @type {Record<string, string>} */ (sec.tail)[on] || '';
    for (const b of /** @type {HTMLCollectionOf<HTMLElement>} */ (tabs.children))
      b.setAttribute('aria-selected', String(b.dataset.k === on));
    pre.scrollTop = pre.scrollHeight;
  };
  sec.tail = lt;
  sec.shown = () => on;
  for (const [k, label] of names) {
    const b = el('button.dc-tab', { type: 'button', role: 'tab', 'data-k': k, text: label + ' · ' + lineCount(lt[k]) });
    b.addEventListener('click', () => {
      on = k;
      paint();
    });
    tabs.append(b);
  }
  sec.append(tabs, pre);
  paint();
  return sec;
}

// The shown tail takes a newer one in place: what left its start is cut from
// the text and what came is added to its end, so that a selection stays on
// its words, and the box scrolls up by the height cut, so that the line a
// reader is on stays where it is.
function follows(pre, next) {
  const text = pre.firstChild;
  const had = text.data;
  let cut = 0;
  while (cut < had.length && !next.startsWith(had.slice(cut))) cut = had.indexOf('\n', cut) + 1 || had.length;
  // Added first: the height cut is then measured on a box that stays full.
  if (next.length > had.length - cut) text.appendData(next.slice(had.length - cut));
  if (!cut) return;
  const top = pre.scrollTop;
  const height = pre.scrollHeight;
  text.deleteData(0, cut);
  pre.scrollTop = top - (height - pre.scrollHeight);
}

/**
 * A log section read again keeps its tabs and its text; false when it cannot.
 * @param {any} old the section in the page
 * @param {any} next the one just drawn
 */
export function patchLog(old, next) {
  const tabs = (s) => [...s.querySelectorAll('.dc-tab')];
  const a = tabs(old);
  const b = tabs(next);
  if (!a.length || a.length !== b.length || a.some((t, i) => t.dataset.k !== b[i].dataset.k)) return false;
  a.forEach((t, i) => {
    if (t.textContent !== b[i].textContent) t.textContent = b[i].textContent;
  });
  old.tail = next.tail;
  const pre = old.querySelector('.dc-log');
  const want = old.tail[old.shown()] || '';
  if (pre.firstChild && want) follows(pre, want);
  else pre.textContent = want;
  return true;
}

// Why it died or failed, when it did or a cause is written.
function causeSection(d) {
  const key = statusKey(d.status);
  if (!(d.cause || key === 'died' || key === 'failed')) return null;
  return el(
    'section.dc-cause',
    { role: 'note' },
    el('b', { text: key === 'died' ? 'Why it died' : 'Why it failed' }),
    el('p', { text: d.cause || 'No cause was recorded.' }),
    d.cause_class ? el('span.dc-muted', { text: 'Class: ' + classWords(d.cause_class) }) : null,
  );
}

// The spec and the result: their source when `raw`.
function specAndResult(d, raw, title, doc) {
  if (raw) {
    return [section('Spec (source)', sourceText(d.spec_md || '')), section('Result (JSON)', sourceText(JSON.stringify(d.result, null, 2)))];
  }
  if (!d.spec_md) return [section('Spec', none('No spec was stored for this job.')), resultSection(d)];
  const spec = specShown(d, title, doc);
  return [...(spec ? [section('Spec', renderMarkdown(spec))] : []), resultSection(d)];
}

// The job's own parts. `title` is the task's, and `doc` its document when that
// stands beside.
function jobBody(docs, d, body, title, doc) {
  const cause = causeSection(d);
  body.replaceChildren(...(cause ? [cause] : []), ...specAndResult(d, docs.raw, title, doc), logSection(d.log_tail));
}

// The newest entry first.
function journalSection(/** @type {JobDocument} */ d) {
  const journal = d.journal || [];
  return section(
    'Journal',
    journal.length
      ? timeline(
          journal
            .slice()
            .reverse()
            .map((j) => ({
              tone: 'muted',
              body: el('div.dc-tlb', null, el('span.dc-jt', { text: j.ts ? when(j.ts) : '' }), el('span', { text: j.note || '' })),
            })),
        )
      : none('No journal entries.'),
  );
}

// Where the job stands: its task, who ran it, when and on what branch.
function jobFacts(d, taskId) {
  return el(
    'div.dc-facts',
    null,
    taskId ? fact('Task', link(routeOf('task', taskId), taskId)) : null,
    fact('Agent', d.agent),
    fact('Model', d.model),
    fact('Started', d.started ? when(d.started) : ''),
    fact('Duration', dur(stepSeconds(d)) ? ran(d) : ''),
    fact('Attempt', d.attempt != null ? String(d.attempt) : ''),
    fact('Branch', d.branch),
    d.parent_job ? fact('Parent job', link(routeOf('job', d.parent_job), d.parent_job)) : null,
  );
}

// The head of a job that stands alone.
function jobHead(d, id, found) {
  const info = statusInfo(d.status);
  const head = el('header.dc-head');
  const ic = el('span.dc-hic');
  ic.innerHTML = v3icons[info.icon];
  const title = (d.kind || 'step') + (found && found.task.title ? ' · ' + found.task.title : '');
  head.append(
    el('div.dc-title', null, el('span.dc-id', { text: d.job || id }), el('h1', { text: title })),
    el(
      'div.dc-chips',
      null,
      badge(info.word, info.tone, info.icon, 'is-strong'),
      d.cause_class ? badge(classWords(d.cause_class), 'bad', 'alert') : null,
    ),
    jobFacts(d, d.task || (found && found.task.task)),
  );
  return head;
}

/**
 * The columns of a job's own document.
 * @param {import('./docs-parts.js').DocsState} docs
 * @param {JobDocument} d
 * @param {string} id
 * @returns {import('./docs-parts.js').DocParts}
 */
export function jobView(docs, d, id) {
  const found = findStep(pipe.data, id);
  const head = jobHead(d, id, found);
  const rail = el('aside.dc-rail', { 'aria-label': 'Step details' });
  const body = el('div.dc-jobbody');
  const main = el('div.dc-main', null, body);
  jobBody(docs, d, body, found && found.task.title);
  rail.append(journalSection(d));
  if (found) {
    const siblings = found.task.steps || [];
    const items = siblings.map((s) => Object.assign(stepItem(docs, s), s.job === id ? { tone: 'accent' } : {}));
    rail.append(section('Steps of ' + found.task.task, timeline(items)));
  }
  return { head, main, rail, key: 'job' };
}

/** The worker in one line under the task's head. */
export function workerStrip(d) {
  const info = statusInfo(d.status);
  return el(
    'div.dc-worker',
    { 'data-tone': info.tone },
    badge(info.word, info.tone, info.icon, 'is-strong'),
    el('span.dc-muted', { text: [d.kind, [d.agent, d.model].filter(Boolean).join(' · ')].filter(Boolean).join(' · ') }),
    d.started ? el('span.dc-muted', { text: 'started ' + when(d.started) }) : null,
    dur(stepSeconds(d)) ? ran(d, 'dc-muted') : null,
    d.attempt != null ? el('span.dc-muted', { text: 'attempt ' + d.attempt }) : null,
    d.branch ? el('code.dc-branch', { text: d.branch }) : null,
    d.parent_job ? link(routeOf('job', d.parent_job), 'parent ' + d.parent_job, 'dc-chiplink') : null,
  );
}

/**
 * Puts a worker beside its task's document: the task's file on the left, the
 * worker's own parts on the right, above the task's run timeline.
 * @param {import('./docs-parts.js').DocsState} docs
 * @param {import('./docs-parts.js').DocParts & { rail: HTMLElement }} parts the task's document
 * @param {JobDocument} d
 * @param {string} id
 * @param {TaskDocument} task
 */
export function workerOfTask(docs, parts, d, id, task) {
  parts.head.append(workerStrip(d));
  const pane = el('section.dc-jobpane', { 'aria-label': 'Worker ' + (d.job || id) });
  const body = el('div.dc-jobbody');
  // The bar names the worker already.
  pane.append(el('h2.dc-panehead', { text: 'This worker' }), body, journalSection(d));
  const title = /** @type {HTMLElement} */ (parts.head.querySelector('h1')).textContent;
  jobBody(docs, d, body, title, task.md);
  parts.rail.prepend(pane);
  parts.key = 'worker';
}
