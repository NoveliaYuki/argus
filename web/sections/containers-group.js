// The header of a compose project in the Containers list: its running count,
// health roll-up, fold, and Start all / Stop all / Restart all.

import { el, prefs, plural } from '../app/util.js';
import { ghIcon, label, counter } from '../app/gh.js';
import { isEnded, isRunning } from './containers-model.js';
import { actionMenu, setText } from './containers-row.js';

/** @typedef {import('./containers.js').Page} Page */
/** @typedef {import('./containers-model.js').Container} Container */
/** @typedef {any} Group one project's header and members, as makeGroup made it */

const GROUP_PARALLEL = 4; // actions of "Start all" and so on at once

const ROLL_COLORS = {
  healthy: 'green',
  unhealthy: 'red',
  failed: 'red',
  restarting: 'gold',
  starting: 'gold',
  paused: 'blue',
  done: 'grey',
  stopped: 'grey',
};

/**
 * What the roll-up counts, in the order it says it.
 * @type {[string, (c: Container) => boolean][]}
 */
const ROLLS = [
  ['unhealthy', (c) => c.state === 'unhealthy'],
  ['failed', (c) => c.state === 'failed'],
  ['restarting', (c) => c.state === 'restarting'],
  ['starting', (c) => c.state === 'starting' || (!isEnded(c) && c.health === 'starting')],
  ['paused', (c) => c.state === 'paused'],
  ['done', (c) => c.state === 'done'],
  ['stopped', (c) => c.state === 'stopped'],
];

/**
 * Makes the header of one project.
 * @param {Page} page
 * @param {string} key what tells the project apart, '' for the containers without one
 * @param {string} name the project as told
 * @returns {Group}
 */
export function makeGroup(page, key, name) {
  const toggle = el('button.ctr-group-toggle', { type: 'button', 'aria-expanded': 'true' });
  toggle.append(ghIcon('chevronDown', 'ctr-chevron'));
  const nameNode = el('span.ctr-group-name', { text: name || 'No project' });
  toggle.append(nameNode);
  const count = counter('');
  count.classList.add('ctr-group-count');
  const rollup = el('span.ctr-rollup');
  const added = label('added', { color: 'blue', icon: 'stkRepo', tip: 'Added from a repository' });
  added.classList.add('ctr-added');
  added.hidden = true;
  const g = /** @type {Group} */ ({ key, name, members: [] });
  const { menu, kebab } = actionMenu(page, 'Actions', (verb) => askGroup(page, g, verb, kebab));
  const li = el('li.ctr-group.gh-box-header', null, toggle, added, count, rollup, el('span.gh-spacer'), menu.root);
  li.dataset.project = name;
  Object.assign(g, { li, toggle, nameNode, count, rollup, menu, kebab, added });
  toggle.addEventListener('click', () => {
    if (page.collapsed.has(key)) page.collapsed.delete(key);
    else page.collapsed.add(key);
    prefs.set('containers.collapsed', [...page.collapsed]);
    updateGroup(page, g);
    page.applyFilter();
  });
  return g;
}

/**
 * The containers of a group an action of the group acts on: Start all starts
 * the stopped and failed ones (finished jobs stay done); Stop all and Restart
 * all every one that has not ended, so also the paused and the restarting ones,
 * which the head does not count as running (Stop all is how a container that
 * keeps restarting is ended).
 */
function groupTargets(g, verb) {
  return g.members.filter((c) => (verb === 'start' ? c.state === 'stopped' || c.state === 'failed' : !isEnded(c)));
}

/**
 * The health labels of a project's roll-up, each a kind and its words.
 *
 * @param {Container[]} cs
 * @returns {string[][]}
 */
function rollupOf(cs) {
  const parts = ROLLS.map(([kind, is]) => ({ kind, n: cs.filter(is).length }))
    .filter(({ n }) => n)
    .map(({ kind, n }) => [kind, n + ' ' + kind]);
  // "all healthy" speaks of the health checks: every one that answers passes.
  const failing = parts.some(([kind]) => kind === 'unhealthy' || kind === 'starting');
  if (!failing && cs.some((c) => c.health === 'healthy')) parts.unshift(['healthy', 'all healthy']);
  return parts;
}

function drawRollup(g, parts) {
  const sig = parts.map((p) => p.join(':')).join('|');
  if (g.rollup.dataset.v === sig) return;
  g.rollup.dataset.v = sig;
  g.rollup.textContent = '';
  for (const [kind, text] of parts) {
    const l = label(text, { color: ROLL_COLORS[kind], dot: true });
    l.classList.add('ctr-roll');
    l.dataset.kind = kind;
    g.rollup.append(l);
  }
}

/** The group's actions, behind "...": only those with something to act on. */
function updateGroupMenu(page, g, labelText) {
  const items = [];
  for (const [verb, word] of [
    ['stop', 'Stop all'],
    ['restart', 'Restart all'],
    ['start', 'Start all'],
  ]) {
    const targets = groupTargets(g, verb);
    if (!targets.length) continue;
    items.push({
      value: verb,
      text: word,
      detail: plural(targets.length, 'container', 'containers'),
      icon: { start: 'play', stop: 'stop', restart: 'sync' }[verb],
      danger: verb === 'stop',
      disabled: targets.some((c) => page.busy.has(c.id)),
    });
  }
  const itemsSig = JSON.stringify(items);
  if (g.itemsSig !== itemsSig) {
    g.itemsSig = itemsSig;
    g.menu.setItems(items);
  }
  g.menu.root.hidden = items.length === 0;
  g.kebab.setAttribute('aria-label', 'Actions of ' + labelText);
  g.kebab.dataset.tip = 'Actions of ' + labelText;
}

/**
 * Changes a group's header in place to what its members are now.
 * @param {Page} page
 * @param {Group} g
 */
export function updateGroup(page, g) {
  const cs = g.members;
  const open = !page.collapsed.has(g.key);
  g.toggle.setAttribute('aria-expanded', String(open));
  g.li.classList.toggle('is-collapsed', !open);
  const labelText = g.name || 'No project';
  g.toggle.setAttribute(
    'aria-label',
    labelText + ', ' + (open ? 'expanded' : 'collapsed') + ': ' + (open ? 'collapse' : 'expand') + ' the group',
  );
  g.toggle.title = (open ? 'Collapse ' : 'Expand ') + labelText;
  const running = cs.filter(isRunning).length;
  g.added.hidden = !(g.key && page.stacks.projects().has(g.key));
  setText(g.count, running + '/' + cs.length + ' running');
  drawRollup(g, rollupOf(cs));
  updateGroupMenu(page, g, labelText);
}

/** Runs one action on many containers, a few at a time (each through the same request, token and one-at-a-time rule as a single one). */
async function runMany(page, targets, verb) {
  const queue = targets.slice();
  const worker = async () => {
    while (queue.length) await page.run(queue.shift(), verb);
  };
  await Promise.all(Array.from({ length: Math.min(GROUP_PARALLEL, queue.length) }, worker));
}

function askGroup(page, g, verb, from) {
  const targets = groupTargets(g, verb).filter((c) => !page.busy.has(c.id));
  if (!targets.length) return;
  const name = g.key ? g.name : 'the containers without a project';
  const words = { start: 'Start', stop: 'Stop', restart: 'Restart' }[verb];
  const names = targets.map((c) => c.name);
  const shownNames = names.slice(0, 6).join(', ') + (names.length > 6 ? ' and ' + (names.length - 6) + ' more' : '');
  let text = shownNames + '.';
  if (verb === 'start') {
    const done = g.members.filter((c) => c.state === 'done').length;
    if (done) text += ' ' + plural(done, 'finished job stays', 'finished jobs stay') + ' done.';
  }
  page.openDialog(
    words + ' ' + plural(targets.length, 'container', 'containers') + ' of ' + name + '?',
    text,
    words + ' ' + targets.length,
    () => runMany(page, targets, verb),
    from,
  );
}
