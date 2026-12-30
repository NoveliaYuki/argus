// The document of one task: its head, the owner's question, its file rendered,
// and beside it the run timeline, the review receipt, the criteria, the linked
// tasks, what it waits on and its history.

import { el, when } from '../app/util.js';
import { renderMarkdown, splitFrontMatter } from './markdown.js';
import { shownFile, capital, changeWords, wakeWords, verdictWords } from './taskfile.js';
import { pipe, findTask } from './data.js';
import { rowsOf } from './shapes.js';
import { badge, taskState, STATE_WORD, STATE_TONE, PRIORITY_TONE, REVIEW, reviewKey, tokens, routeOf, findingWords } from './common.js';
import { linkReports, reportsSection } from './docs-report.js';
import { none, sourceText, agoOf, fact, link, timeline, section, isTop, stepItem, needsPanel } from './docs-parts.js';

// The badge of a review, or nothing for one without a known word.
const reviewBadge = (key, extra) => (key && REVIEW[key] ? badge(REVIEW[key].word, REVIEW[key].tone, REVIEW[key].icon, extra) : null);

function priorityChip(t) {
  if (!t.priority) return null;
  return el(
    'span.dc-prio',
    { 'data-tone': PRIORITY_TONE[t.priority] || 'muted' },
    el('i'),
    el('b', { text: t.priority }),
    t.priority_reason ? el('span', { text: t.priority_reason }) : null,
  );
}

// The state, "Code red", the priority with its reason and the review.
function stateChips(t, fm) {
  const st = taskState(t);
  const chips = el('div.dc-chips');
  // With a question, its box says what the state is.
  if (!t.needs_owner)
    chips.append(badge(STATE_WORD[st] || st, STATE_TONE[st] || 'muted', st === 'needs_owner' ? 'question' : null, 'is-strong'));
  if (t.code_red || fm.code_red === 'true') chips.append(badge('Code red', 'bad', 'flame', 'is-solid'));
  const priority = priorityChip(t);
  if (priority) chips.append(priority);
  const review = reviewBadge(reviewKey(t.review));
  if (review) chips.append(review);
  return chips;
}

// The tokens spent of the cap, or nothing without a cap.
function tokenMeter(cap, spent) {
  if (!(typeof cap === 'number' && cap > 0)) return null;
  const frac = Math.min(1, (spent || 0) / cap);
  const meter = el(
    'span.dc-meter',
    { 'data-hot': frac > 0.85 ? '1' : null, title: tokens(spent || 0) + ' of ' + tokens(cap) + ' tokens' },
    el('span.dc-track', null, el('i')),
    el('span', { text: tokens(spent || 0) + ' / ' + tokens(cap) }),
  );
  /** @type {HTMLElement} */ (meter.querySelector('i')).style.width = (frac * 100).toFixed(1) + '%';
  return meter;
}

// Who leads the task, and what its record and file say of it.
function taskFacts(t, fm, lane) {
  const meter = tokenMeter(t.cap_tokens, t.spent_tokens);
  const leads = isTop(lane);
  const facts = el('div.dc-facts');
  for (const f of [
    // The Orchestrator is no coordinator, and has a page of its own.
    lane ? fact(leads ? 'Agent' : 'Coordinator', link(routeOf(leads ? 'orchestrator' : 'coordinator', lane), lane)) : null,
    fact('Project', t.project || fm.project),
    fact('Effort', t.effort || fm.effort),
    fact('Kind', fm.kind),
    meter ? fact('Tokens', meter) : null,
    fact('Created', fm.created ? when(fm.created) : ''),
    fact('Updated', agoOf(fm.updated)),
  ])
    if (f) facts.append(f);
  return facts;
}

/** A task's head: its id and title, its chips and facts. */
export function taskHead(t, fm, id, lane) {
  const title = el('div.dc-title', null, el('span.dc-id', { text: t.task || id }), el('h1', { text: t.title || fm.title || id }));
  const chips = stateChips(t, fm);
  const head = el('header.dc-head');
  head.append(title, ...(chips.childElementCount ? [chips] : []), taskFacts(t, fm, lane));
  return head;
}

// The bar holds the title, so a first heading that repeats it goes.
function dropTitle(host) {
  const h = host.querySelector('h1');
  if (h && !h.previousElementSibling) h.remove();
}

// The task's file: whole as source, else without what the cards show.
function taskFile(d, body, raw, cards) {
  const host = el('article.dc-md');
  if (raw) host.append(sourceText(d.md || ''));
  else if (d.md) {
    // the front matter is in the header already
    host.append(renderMarkdown(shownFile(body, cards)));
    dropTitle(host);
  } else host.append(none('This task has no Markdown file yet.'));
  return host;
}

// A command in backticks is drawn as code, and a flag such as --base is not
// split between its hyphens. All of it is text.
function unseenNote(note) {
  if (!note) return null;
  const flagged = (text) => text.split(/(?<!\S)(--[\w-]+)/).map((s, i) => (i % 2 ? el('span.dc-flag', { text: s }) : s));
  return el(
    'p.dc-unseen',
    null,
    ...String(note)
      .split(/`([^`]+)`/)
      .flatMap((s, i) => (i % 2 ? [el('code', null, ...flagged(s))] : flagged(s))),
  );
}

// When the review was made, with how long ago when its time can be read.
function reviewedAt(iso) {
  if (!iso) return '';
  return agoOf(iso) ? [when(iso) + ' (', agoOf(iso), ')'] : when(iso);
}

// The receipt's lines that have something to say.
function receiptList(rr, review) {
  const rows = [
    ['Review', review],
    ['Verdict', verdictWords(rr.verdict)],
    ['Reviewer', [rr.reviewer_family, rr.reviewer_model].filter(Boolean).join(' · ')],
    ['When', reviewedAt(rr.created_at)],
    ['Findings', rr.counts ? findingWords(rr.counts) : ''],
  ].filter((r) => r[1]);
  const dl = el('dl.dc-kv');
  for (const [a, b] of rows) dl.append(el('dt', { text: a }), el('dd', null, b));
  return dl;
}

// The receipt, or without one the task's badge and what the review did not see.
function receiptSection(t, rr, note) {
  // What the review did not see, in the agent system's own words.
  const unseen = unseenNote(note);
  if (rr) {
    const box = el('div.dc-receipt');
    const verdict = reviewBadge(reviewKey(rr), 'is-strong');
    if (verdict) box.append(verdict);
    box.append(receiptList(rr, (t.review && t.review.review) || ''));
    if (rr.same_family) box.append(el('p.dc-warn', { text: 'Same model family: weaker evidence' }));
    if (unseen) box.append(unseen);
    return section('Review receipt', box);
  }
  const known = reviewBadge(reviewKey(t.review), 'is-strong');
  return known || unseen ? section('Review receipt', known, unseen) : null;
}

// The criteria with their proof, and how many are met.
function criteriaSection(means) {
  if (!means.length) return null;
  const met = means.filter((x) => x.met).length;
  const ul = el('ul.dc-dm');
  for (const x of means) {
    const li = el('li.dc-dmi', { 'data-met': x.met ? '1' : '0' });
    li.append(
      el('span.dc-dmmark', { 'aria-label': x.met ? 'met' : 'not met', text: x.met ? '✓' : '○' }),
      el('span.dc-dmt', { text: x.text || '' }),
    );
    if (x.evidence) li.append(el('span.dc-dme', { text: x.evidence }));
    ul.append(li);
  }
  return section('Done means · ' + met + ' of ' + means.length, ul);
}

// One line of linked tasks, each with its title and tone when the pipeline has it.
function linkRow(label, ids) {
  if (!ids || !ids.length) return null;
  const row = el('div.dc-linkrow', null, el('span.dc-linklabel', { text: label }));
  for (const x of ids) {
    const other = findTask(pipe.data, x);
    const a = el('a.dc-chiplink', { href: routeOf('task', x) }, el('b', { text: x }));
    if (other) {
      a.append(el('span', { text: other.task.title || '' }));
      a.dataset.tone = STATE_TONE[taskState(other.task)] || 'muted';
    }
    row.append(a);
  }
  return row;
}

function linksSection(t) {
  const links = el('div.dc-links');
  for (const row of [linkRow('After', t.after), linkRow('Parent', t.parent ? [t.parent] : []), linkRow('Children', t.children)])
    if (row) links.append(row);
  return links.childElementCount ? section('Links', links) : null;
}

function waitingSection(waiting) {
  if (!waiting) return null;
  return section(
    'Waiting',
    el('p', { text: [capital(waiting.kind), waiting.detail].filter(Boolean).join(': ') }),
    waiting.wake ? el('p.dc-muted', { text: 'Wakes: ' + wakeWords(waiting.wake) }) : null,
    when(waiting.since) ? el('p.dc-muted', { text: 'Since ' + when(waiting.since) }) : null,
  );
}

// The newest entry first.
function historySection(history) {
  if (!history.length) return null;
  return section(
    'History',
    timeline(
      [...history].reverse().map((x) => ({
        tone: 'muted',
        body: el(
          'div.dc-tlb',
          null,
          el('b', { text: changeWords(x.change) }),
          el('span.dc-muted', { text: [x.actor, x.ts ? when(x.ts) : ''].filter(Boolean).join(' · ') }),
        ),
      })),
    ),
  );
}

// The record's steps, else the ones the pipeline has.
function stepsOf(t, found) {
  if (t.steps && t.steps.length) return t.steps;
  return found ? found.task.steps || [] : [];
}

// What the cards beside the file and above it are drawn from.
function cardsOf(d, t, steps) {
  const receipt = d.review_receipt;
  return {
    question: t.needs_owner,
    waiting: t.waiting,
    steps,
    receipt,
    review: (t.review && t.review.review) || '',
    note: (receipt && receipt.note) || (t.review && t.review.note) || '',
    means: rowsOf(d.done_means, (text) => ({ text })),
    history: (d.history || []).slice(-6),
  };
}

function taskRail(docs, t, cards) {
  const rail = el('aside.dc-rail', { 'aria-label': 'Task details' });
  const runs = cards.steps.length ? timeline(cards.steps.map((s) => stepItem(docs, s))) : none('Nothing has run for this task yet.');
  const means = criteriaSection(cards.means);
  const sections = [
    section('Run timeline', runs),
    docs.reports.task === t.task ? reportsSection(docs.reports) : null,
    receiptSection(t, cards.receipt, cards.note),
    means && linkReports(means, t.task, t.documents),
    linksSection(t),
    waitingSection(cards.waiting),
    historySection(cards.history),
  ];
  rail.append(...sections.filter((s) => s !== null));
  return rail;
}

/**
 * The columns of a task's document.
 * @param {import('./docs-parts.js').DocsState} docs
 * @param {TaskDocument} d
 * @param {string} id
 * @returns {import('./docs-parts.js').DocParts & { rail: HTMLElement }}
 */
export function taskView(docs, d, id) {
  const found = findTask(pipe.data, id);
  const t = Object.assign({}, found ? found.task : {}, d);
  const split = splitFrontMatter(d.md || '');
  const lane = found ? found.lane.name : d.coordinator || split.front.coordinator || '';
  const head = taskHead(t, split.front, id, lane);
  const cards = cardsOf(d, t, stepsOf(t, found));
  const needsHost = el('div.dc-needs-host');
  if (t.needs_owner) needsHost.append(needsPanel(docs, t.needs_owner, id));
  const file = linkReports(taskFile(d, split.body, docs.raw, cards), id, d.documents);
  const main = el('div.dc-main', null, needsHost, file);
  return { head, main, rail: taskRail(docs, t, cards), needsHost, key: 'task', lane, leads: isTop(lane) };
}
