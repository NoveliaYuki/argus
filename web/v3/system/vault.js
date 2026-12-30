// The vault's card: the requests that wait, the passes in use with the time
// each has left, and the revocations that failed.

import { addWording, until, when } from '../../app/util.js';
import { el, card, table, noneNote, clockSpan } from '../usage/ui.js';
import { unavailable, taskLink } from './cards.js';
import { agedSince } from './health.js';
import { topName } from '../docs-parts.js';

/** @typedef {import('./system.js').View} View */
/** @typedef {import('./system.js').SystemData} SystemData */

addWording('countdown', (ms, node) => {
  const left = ms / 1000;
  node.dataset.level = left < 300 ? 'bad' : left < 1800 ? 'warn' : 'ok';
  node.title = left > 0 ? 'Time left on the pass' : 'The pass has expired';
  return left > 0 ? clockSpan(left) : 'expired';
});

/**
 * The time left on a pass, counting down.
 * @param {View} view
 * @param {number} seconds what was left in the reading
 * @param {string} pass
 */
function countdown({ fetchedAt }, seconds, pass) {
  return until(fetchedAt + seconds * 1000, 'countdown', { class: 'v3s-live v3s-expiry', 'data-kind': 'left', 'data-end': pass }, 'time');
}

const taskCell = (/** @type {string | null | undefined} */ id) => (id ? taskLink(id) : '–');

// The card's tables stand under each other and share their first three columns.
const tableClass = (kind = '') => ({ class: ('v3o-table v3s-vault-table ' + kind).trim() });

function pendingRequests(view, pending) {
  return table(
    'Pending vault requests',
    [{ label: 'Request' }, { label: 'Role' }, { label: 'From' }, { label: 'Tier', num: true }, { label: 'Task' }, { label: 'Waiting' }],
    pending.map((p) => [
      el('span.v3o-mono', { text: p.request }),
      p.role,
      p.requester,
      p.tier ? String(p.tier) : '–',
      taskCell(p.task),
      p.since ? agedSince(view, p.since) : '–',
    ]),
    { attrs: tableClass('is-pending'), rowAttrs: (r) => ({ 'data-request': r[0].textContent }) },
  );
}

// What a request needs, by its tier (asys vault): the top lane grants every
// tier, tier 3 only after your approval. The status does not say whether that
// was given, so no heading says who is waited for now. A tier that is not known
// says nothing.
const needed = () => {
  const top = topName();
  return [
    { words: 'Tier 3: your approval, then ' + top, holds: (tier) => tier === 3 },
    { words: 'Tiers 1 and 2: ' + top, holds: (tier) => tier === 1 || tier === 2 },
    { words: 'Waiting', holds: (tier) => tier !== 1 && tier !== 2 && tier !== 3 },
  ];
};

const heading = (words, list) => el('h3.v3s-sub', { text: words + ' (' + list.length + ')' });

function waitingRequests(view, pending) {
  if (!pending.length) return [noneNote('No request is waiting.')];
  return needed().flatMap(({ words, holds }) => {
    const list = pending.filter((p) => holds(p.tier));
    return list.length ? [heading(words, list), pendingRequests(view, list)] : [];
  });
}

function activePasses(view, passes) {
  return table(
    'Vault passes with their time left',
    [{ label: 'Pass' }, { label: 'Role' }, { label: 'For' }, { label: 'Expires in', num: true }],
    passes.map((p) => [el('span.v3o-mono', { text: p.pass }), p.role, p.requester, countdown(view, p.expires_in_s, p.pass)]),
    { attrs: tableClass(), rowAttrs: (r) => ({ 'data-pass': r[0].textContent }) },
  );
}

function failedRevocations(failed) {
  return [
    el('h3.v3s-sub.bad', { text: 'Revocation not confirmed (' + failed.length + ')' }),
    table(
      'Passes whose revocation failed',
      [{ label: 'Pass' }, { label: 'Role' }, { label: 'For' }, { label: 'Token ends' }],
      failed.map((p) => [el('span.v3o-mono', { text: p.pass }), p.role, p.requester, p.ttl_ends ? when(p.ttl_ends) : 'unknown']),
      { attrs: tableClass(), rowAttrs: (r) => ({ 'data-pass': r[0].textContent, 'data-failed': 'true' }) },
    ),
  ];
}

// The passes in use under their count; none is said by its note alone.
function passParts(view, passes) {
  if (!passes.length) return [noneNote('No pass is active.')];
  return [el('h3.v3s-sub', { text: 'Passes in use (' + passes.length + ')' }), activePasses(view, passes)];
}

// The requests that wait, the passes in use and the revocations that failed.
function vaultParts(view) {
  const answer = /** @type {SystemData} */ (view.data);
  const v = answer.vault;
  if (answer.errors.status && !v.pending.length && !v.passes.length)
    return [unavailable('Not available from agent-sys', answer.errors.status)];
  const kids = [...waitingRequests(view, v.pending), ...passParts(view, v.passes)];
  if (v.revoke_failed.length) kids.push(...failedRevocations(v.revoke_failed));
  return kids;
}

/**
 * The vault's card: requests and passes.
 * @param {View} view
 */
export function vaultCard(view) {
  return card({ id: 'v3s-vault', title: 'Vault', cols: 12, children: vaultParts(view) });
}
