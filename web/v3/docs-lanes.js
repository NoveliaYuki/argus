// The documents of the agents that lead others, drawn from the pipeline: a
// coordinator's projects, tasks by state, running workers and lessons, and the
// Orchestrator's open vault requests, orders and passes.

import { el, until, plural } from '../app/util.js';
import { capital } from './taskfile.js';
import { pipe, findTask } from './data.js';
import { workStore } from './work-store.js';
import { badge, statusKey, taskState, STATE_WORD, STATE_TONE, REVIEW, reviewKey, routeOf } from './common.js';
import { none, sourceText, agoOf, fact, link, timeline, section, stepItem, needsPanel } from './docs-parts.js';

const lanes = () => (pipe.data && pipe.data.lanes) || [];
const isOpen = (t) => !['done', 'cancelled'].includes(taskState(t));

// Every question put to the owner in these tasks.
const questions = (docs, tasks) => tasks.filter((t) => t.needs_owner).map((t) => needsPanel(docs, t.needs_owner, t.task));

// The running jobs of these tasks, each under its task's id.
function runningSection(docs, label, tasks, nothing) {
  const running = [];
  for (const t of tasks) for (const s of t.steps || []) if (statusKey(s.status) === 'running') running.push({ t, s });
  const items = running.map(({ t, s }) => {
    const it = stepItem(docs, s);
    it.body.prepend(el('span.dc-stepof', { text: t.task }));
    return it;
  });
  return section(label + ' · ' + running.length, running.length ? timeline(items) : none(nothing));
}

function projectsSection(projects, tasks) {
  const ul = el('ul.dc-tasks');
  for (const p of projects) {
    const mine = tasks.filter((t) => t.project === p);
    const open = mine.filter(isOpen).length;
    const row = el(
      'span.dc-taskrow',
      null,
      el('b.dc-id', { text: p }),
      el('span.dc-tt', { text: open + ' open · ' + mine.length + ' in all' }),
    );
    ul.append(el('li', null, row));
  }
  return section('Projects · ' + projects.length, ul);
}

function stateSection(state, list) {
  const ul = el('ul.dc-tasks');
  for (const t of list) {
    const a = el('a.dc-taskrow', { href: routeOf('task', t.task), 'data-tone': STATE_TONE[state] });
    a.append(
      el('b.dc-id', { text: t.task }),
      el('span.dc-tt', { text: t.title || '' }),
      el('span.dc-muted', { text: capital(t.priority || '') }),
    );
    const rk = reviewKey(t.review);
    if (rk && REVIEW[rk]) a.append(badge(REVIEW[rk].word, REVIEW[rk].tone, REVIEW[rk].icon));
    ul.append(el('li', null, a));
  }
  return section(STATE_WORD[state] + ' · ' + list.length, ul);
}

function fillCoordinator(docs, body, lane, byState) {
  body.replaceChildren();
  if (docs.raw) {
    body.append(sourceText(JSON.stringify(lane, null, 2)));
    return;
  }
  const tasks = lane.tasks || [];
  const projects = lane.projects || [];
  body.append(...questions(docs, tasks));
  if (projects.length) body.append(projectsSection(projects, tasks));
  for (const s of ['needs_owner', 'stalled', 'active', 'waiting', 'planned', 'done', 'cancelled']) {
    if (byState[s]) body.append(stateSection(s, byState[s]));
  }
  if (!tasks.length) body.append(none('This coordinator has no tasks right now.'));
}

function coordinatorHead(lane) {
  const head = el('header.dc-head');
  // Projects, tasks and workers are named and counted by their sections.
  head.append(
    el(
      'div.dc-title',
      null,
      el('span.dc-id', { text: lane.kind === 'orchestrator' ? 'Agent' : 'Coordinator' }),
      el('h1', { text: lane.name }),
    ),
  );
  if (lane.vault)
    head.append(
      el('div.dc-facts', null, fact('Vault', (lane.vault.pending || 0) + ' pending · ' + plural(lane.vault.passes || 0, 'pass', 'passes'))),
    );
  return head;
}

// How many tasks in all, said with the kind in the bar unless one section or
// one project's row says it.
function countWords(lane, byState) {
  const tasks = lane.tasks || [];
  const projects = lane.projects || [];
  const said = Object.keys(byState).length < 2 || (projects.length === 1 && tasks.every((t) => t.project === projects[0]));
  return said ? '' : tasks.length + ' tasks';
}

// The lessons shown stay until they were read again.
function lessonsBox(docs, name) {
  const had = docs.root.querySelector('.dc-lessons[data-name="' + CSS.escape(name) + '"]');
  if (had) return had.cloneNode(true);
  // Loading is not empty: no slime.
  return el('div.dc-lessons', { 'data-name': name }, el('p.dc-none', { text: 'Reading memory…' }));
}

/**
 * The columns of a coordinator's document; nothing when no lane has the name.
 * @param {import('./docs-parts.js').DocsState} docs
 * @param {string} name
 * @returns {import('./docs-parts.js').DocParts | null}
 */
export function coordinatorView(docs, name) {
  const lane = lanes().find((l) => l.name === name);
  if (!lane) return null;
  const tasks = lane.tasks || [];
  const byState = {};
  for (const t of tasks) (byState[taskState(t)] = byState[taskState(t)] || []).push(t);
  const head = coordinatorHead(lane);
  const rail = el('aside.dc-rail', { 'aria-label': 'Coordinator details' });
  const body = el('div.dc-jobbody');
  fillCoordinator(docs, body, lane, byState);
  const main = el('div.dc-main', null, body);
  rail.append(runningSection(docs, 'Running workers', tasks, 'Nothing is running.'));
  rail.append(section('Recent lessons', lessonsBox(docs, name)));
  docs.follower.show(name, new Set(tasks.map((t) => t.task)));
  return { head, main, rail, key: 'coord', count: countWords(lane, byState) };
}

// When a pass ends, on the page's clock: its time left counts from the
// moment the server read the feed.
function passEnd(p) {
  /** @type {Partial<WorkFeed>} */
  const d = workStore.data || {};
  const age = typeof d.generated_age_s === 'number' ? d.generated_age_s : typeof d.fresh_s === 'number' ? d.fresh_s : 0;
  return workStore.at - age * 1000 + p.expires_in_s * 1000;
}

/**
 * A reading that draws nothing anew may still have renewed a pass.
 * @param {HTMLElement} root of the documents
 */
export function retimePasses(root) {
  for (const p of (workStore.data && workStore.data.vault && workStore.data.vault.passes) || []) {
    const n = /** @type {HTMLElement | null} */ (root.querySelector('[data-until][data-pass="' + CSS.escape(p.pass || '') + '"]'));
    if (n && typeof p.expires_in_s === 'number' && Math.abs(Number(n.dataset.until) - passEnd(p)) > 2000)
      n.dataset.until = String(Math.round(passEnd(p)));
  }
}

function vaultRequest(v) {
  const row = el('div.dc-taskrow', { 'data-tone': 'violet' });
  row.append(
    el('b.dc-id', { text: v.request || '' }),
    el(
      'span.dc-tt',
      null,
      link(routeOf('coordinator', v.requester), v.requester || ''),
      ' asks for ',
      el('b', { text: v.role || 'a role' }),
      v.tier ? ' (tier ' + v.tier + ')' : '',
    ),
    v.task ? link(routeOf('task', v.task), v.task, 'dc-chiplink') : '',
    agoOf(v.since) ? el('span.dc-muted', null, 'since ', agoOf(v.since)) : el('span.dc-muted'),
  );
  return el('li', null, row);
}

// What the pipeline counts but the work feed does not list is said so.
const unlisted = (title, count) => section(title + ' · ' + count, none('The work feed does not list them right now.'));

function vaultSection(lane, pending) {
  if (pending.length) return section('Open vault requests · ' + pending.length, el('ul.dc-tasks', null, ...pending.map(vaultRequest)));
  if (lane.vault && lane.vault.pending) return unlisted('Open vault requests', lane.vault.pending);
  return section('Open vault requests', none('No coordinator is waiting for a pass.'));
}

// The tasks an order made, each with its lane and state.
function orderKids(t) {
  const kids = el('div.dc-orderkids');
  for (const c of t.children || []) {
    const f = findTask(pipe.data, c);
    if (!f) continue;
    const chip = el(
      'a.dc-chiplink',
      { href: routeOf('task', c), 'data-tone': STATE_TONE[taskState(f.task)] || 'muted' },
      el('b', { text: c }),
      el('span', { text: f.lane.name + ' · ' + (STATE_WORD[taskState(f.task)] || '') }),
    );
    kids.append(chip);
  }
  return kids;
}

function order(t) {
  const li = el('li.dc-order');
  const a = el('a.dc-taskrow', { href: routeOf('task', t.task), 'data-tone': STATE_TONE[taskState(t)] || 'muted' });
  a.append(
    el('b.dc-id', { text: t.task }),
    el('span.dc-tt', { text: t.title || '' }),
    el('span.dc-muted', { text: STATE_WORD[taskState(t)] || '' }),
  );
  li.append(a);
  const kids = orderKids(t);
  if (kids.childElementCount) li.append(kids);
  return li;
}

function passRow(p) {
  const left =
    typeof p.expires_in_s === 'number'
      ? until(passEnd(p), 'expires', { class: 'dc-muted', 'data-pass': p.pass || '' })
      : el('span.dc-muted');
  const row = el(
    'span.dc-taskrow',
    null,
    el('b.dc-id', { text: p.pass || '' }),
    el('span.dc-tt', { text: (p.requester || '') + ' · ' + (p.role || '') }),
    left,
  );
  return el('li', null, row);
}

function passesSection(lane, passes) {
  if (passes.length) return section('Passes in use · ' + passes.length, el('ul.dc-tasks', null, ...passes.map(passRow)));
  if (lane.vault && lane.vault.passes) return unlisted('Passes in use', lane.vault.passes);
  return section('Passes in use', none('No pass is in use.'));
}

// The vault of the work feed, with its two lists.
function feedVault() {
  /** @type {Partial<WorkFeed>} */
  const work = workStore.data || {};
  const vault = work.vault || {};
  const pending = Array.isArray(vault.pending) ? vault.pending : [];
  const passes = Array.isArray(vault.passes) ? vault.passes : [];
  return { vault, pending, passes };
}

function fillOrchestrator(docs, body, lane, feed) {
  body.replaceChildren();
  if (docs.raw) {
    body.append(sourceText(JSON.stringify({ lane, vault: feed.vault }, null, 2)));
    return;
  }
  const tasks = lane.tasks || [];
  const missions = tasks.filter(isOpen);
  body.append(...questions(docs, tasks));
  body.append(vaultSection(lane, feed.pending));
  const orders = missions.length ? el('ul.dc-tasks', null, ...missions.map(order)) : none('No open order.');
  body.append(section('Orders it gave · ' + missions.length, orders));
  body.append(passesSection(lane, feed.passes));
}

/**
 * The columns of the top lane's document; nothing when no lane is its.
 * @param {import('./docs-parts.js').DocsState} docs
 * @returns {import('./docs-parts.js').DocParts | null}
 */
export function orchestratorView(docs) {
  const lane = lanes().find((l) => l.kind === 'orchestrator');
  if (!lane) return null;
  const name = lane.name || 'Orchestrator';
  const head = el('header.dc-head');
  head.append(el('div.dc-title', null, el('span.dc-id', { text: 'Agent' }), el('h1', { text: name })));
  const rail = el('aside.dc-rail', { 'aria-label': name + ' details' });
  const body = el('div.dc-jobbody');
  fillOrchestrator(docs, body, lane, feedVault());
  const main = el('div.dc-main', null, body);
  rail.append(runningSection(docs, 'Running jobs', lane.tasks || [], name + ' has no job running.'));
  return { head, main, rail, key: 'orchestrator' };
}
