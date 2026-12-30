// What several cards of the System page are built from: links to tasks and
// jobs, the time in a cell, the box of a long list, the block of a part that is
// not there, and what stays opened across drawings.

import { when, fullWhen } from '../../app/util.js';
import { el, emptyBlock } from '../usage/ui.js';

const ID = { task: /^T-[0-9]{1,9}$/, job: /^J-[0-9]{1,9}$/ };

// Only a well-formed id is a link: any other text would lead to nothing and
// stays text. A title is a text: map() hands a number where one would stand.
const documentLink = (kind, id, title) =>
  ID[kind].test(id)
    ? el('a.v3s-link.v3o-mono', {
        href: '#/agents/' + kind + '/' + encodeURIComponent(id),
        text: id,
        title: typeof title === 'string' && title ? title : null,
      })
    : el('span.v3o-mono', { text: id });

/**
 * A link to a task's document on the Agents page, for a well-formed id.
 * @param {string} id
 * @param {unknown} [title] its tooltip, where it is known
 */
export const taskLink = (id, title) => documentLink('task', id, title);

/**
 * A link to a job's document on the Agents page, for a well-formed id.
 * @param {string} id
 * @param {unknown} [title] its tooltip, where it is known
 */
export const jobLink = (id, title) => documentLink('job', id, title);

/**
 * An instant in local time, in full in the tooltip. Date and time each stay
 * whole: a narrow column breaks only between them.
 * @param {string | null | undefined} iso
 * @returns {HTMLElement | string} "–" where there is no time
 */
export function timeCell(iso) {
  const said = when(iso); // '' where there is no stamp or none that can be read
  if (!said) return '–';
  const cut = said.lastIndexOf(' ');
  const whole = (text) => el('span.v3s-whole', { text });
  return el('time', { title: fullWhen(iso) }, cut < 0 ? whole(said) : [whole(said.slice(0, cut)), ' ', whole(said.slice(cut + 1))]);
}

/**
 * A long list scrolls in a box of its own where two columns stand side by side.
 * @template {Element} T
 * @param {T} node
 * @param {boolean} is whether the list is long
 * @param {string} cls
 * @returns {T}
 */
export function boxed(node, is, cls) {
  if (is) node.classList.add(cls);
  return node;
}

/**
 * The block of a part agent-sys does not answer for.
 * @param {string} title
 * @param {string} [why]
 */
export function unavailable(title, why) {
  return emptyBlock(title, why || 'agent-sys did not answer.');
}

/**
 * Keeps what is opened on the page (the causes, the unjudged reviews, each
 * failure) across its drawings: a cause opens its jobs and its example, and a
 * death's cause, cut at two lines, is whole once it is opened.
 * @param {HTMLElement} root
 * @param {Set<string>} open
 */
export function watchOpened(root, open) {
  root.addEventListener(
    'toggle',
    (e) => {
      const node = /** @type {HTMLDetailsElement} */ (e.target);
      const key = node.dataset && node.dataset.cause;
      if (key === undefined) return;
      if (node.open) open.add(key);
      else open.delete(key);
    },
    true,
  );
  const openCause = (/** @type {Element} */ node) => {
    const key = 'death ' + /** @type {HTMLElement} */ (node.closest('tr')).dataset.job;
    if (!open.delete(key)) open.add(key);
    node.setAttribute('aria-expanded', String(open.has(key)));
  };
  root.addEventListener('click', (e) => {
    const hit = /** @type {HTMLElement} */ (e.target);
    const clamp = hit.closest && hit.closest('.v3s-clamp');
    if (clamp && !String(window.getSelection())) return openCause(clamp);
    const row = hit.closest && hit.closest('tr.v3s-cause-row');
    if (!row || hit.closest('a, details') || String(window.getSelection())) return;
    const d = /** @type {HTMLDetailsElement} */ (row.querySelector('details'));
    d.open = !d.open;
  });
  root.addEventListener('keydown', (e) => {
    const hit = /** @type {HTMLElement} */ (e.target);
    if ((e.key !== 'Enter' && e.key !== ' ') || !hit.classList.contains('v3s-clamp')) return;
    e.preventDefault();
    openCause(hit);
  });
}
