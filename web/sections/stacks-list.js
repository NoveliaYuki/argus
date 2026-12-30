// The added repositories in the panel of "Add from repository"
// (web/sections/stacks.js): each with Update, Stop, Start and Remove.

import { el, asRecord } from '../app/util.js';
import { button, iconButton, flash, label, confirmDialog } from '../app/gh.js';
import { projectOf } from './containers-model.js';

/** @typedef {import('./stacks.js').Panel} Panel */
/** @typedef {import('./stacks.js').Stack} Stack */
/** @typedef {'update' | 'stop' | 'start' | 'remove'} Verb */
/** @typedef {{ removeFolder: boolean, volumes: boolean } | null} Removal */

const TITLES = { update: 'Updating', stop: 'Stopping', start: 'Starting', remove: 'Removing' };

/**
 * What the list of containers says of the stack's project.
 *
 * @param {Panel} p
 * @param {Stack} s
 */
const seenOf = (p, s) => (p.containersOf && s.project ? p.containersOf(projectOf(s)) : null);

/**
 * Everything the list reads of the containers, to compare with what is drawn.
 *
 * @param {Panel} p
 */
const marks = (p) => JSON.stringify((p.info.stacks || []).map((s) => seenOf(p, s)));

/**
 * Draws the list anew from what was read.
 * @param {Panel} p
 */
export function drawList(p) {
  const list = p.list;
  if (!list) return;
  p.drawnMarks = marks(p);
  const stacks = p.info.stacks || [];
  list.hidden = !stacks.length;
  list.textContent = '';
  if (!stacks.length) return;
  list.append(el('h3.stk-sub', { text: 'Added repositories' }));
  const ul = el('ul.stk-stacks');
  for (const s of stacks) ul.append(stackRow(p, s));
  list.append(ul);
}

/**
 * The containers were read: the list is drawn anew where its lines or its
 * buttons would differ, and the focus in it stays where it was.
 * @param {Panel} p
 */
export function syncList(p) {
  const list = p.list;
  if (!list || marks(p) === p.drawnMarks) return;
  const on = /** @type {HTMLElement | null} */ (list.contains(document.activeElement) ? document.activeElement : null);
  const row = /** @type {HTMLElement | null} */ (on && on.closest('.stk-stack'));
  drawList(p);
  if (on && row) focusAgain(list, on, row.dataset.name || '');
}

/**
 * Focuses the same button, or name, of the same stack in the list drawn anew.
 * Where that button went with the redraw, the stack's name takes the focus: it
 * is in the same row and pressing it changes nothing.
 * @param {HTMLElement} list
 * @param {HTMLElement} was
 * @param {string} name
 */
function focusAgain(list, was, name) {
  const row = list.querySelector('.stk-stack[data-name="' + CSS.escape(name) + '"]');
  const kind = [...was.classList].find((c) => c.startsWith('stk-act-') || c === 'stk-stack-name');
  if (!row || !kind) return;
  const to = /** @type {HTMLElement | null} */ (row.querySelector('.' + kind + ':not(:disabled)') || row.querySelector('.stk-stack-name'));
  if (to) to.focus({ preventScroll: true });
}

/**
 * The stack's buttons: where the containers are known, only what has something
 * to do is offered.
 * @param {Panel} p
 * @param {Stack} s
 * @returns {HTMLElement[]}
 */
function stackActions(p, s) {
  const seen = seenOf(p, s);
  const built = s.ran || (!!seen && seen.any);
  /**
   * @param {Verb} verb
   * @param {string} text
   * @param {string} icon
   * @param {{ danger?: boolean, needsBuilt?: boolean, tip?: string }} [o]
   */
  const mk = (verb, text, icon, o = {}) => {
    const b = button({
      icon,
      text,
      small: true,
      kind: o.danger ? 'danger' : 'invisible',
      disabled: !!s.op || (o.needsBuilt && !built),
      tip: o.tip,
    });
    b.classList.add('stk-act', 'stk-act-' + verb);
    b.addEventListener('click', () => act(p, s, verb, b));
    return b;
  };
  const btns = [mk('update', 'Update', 'sync', { tip: 'Update' })];
  if (!seen || seen.running) btns.push(mk('stop', 'Stop', 'stop', { needsBuilt: true }));
  if (!seen || seen.stopped) btns.push(mk('start', 'Start', 'play', { needsBuilt: true }));
  btns.push(mk('remove', 'Remove', 'ctrTrash', { danger: true }));
  return btns;
}

/**
 * @param {Panel} p
 * @param {Stack} s
 */
function stackRow(p, s) {
  const name = el('button.stk-stack-name.gh-trunc', { type: 'button', title: 'Options', text: s.name });
  name.addEventListener('click', () => p.loadDetect(s.name));
  const seen = seenOf(p, s);
  const built = s.ran || (!!seen && seen.any);
  const meta = [s.project ? 'project ' + s.project : '', built ? '' : 'not built yet'].filter(Boolean).join(' · ');
  return el(
    'li.stk-stack',
    { 'data-name': s.name },
    el('div.stk-stack-main', null, name, el('span.stk-stack-meta.gh-trunc', { text: meta, title: s.url })),
    s.op ? label('working', { color: 'gold', dot: true }) : null,
    el('div.stk-stack-acts', null, stackActions(p, s)),
  );
}

/**
 * Runs one of the stack's buttons and follows its output; Remove asks first.
 * @param {Panel} p
 * @param {Stack} s
 * @param {Verb} verb
 * @param {HTMLElement} from
 */
export async function act(p, s, verb, from) {
  let body;
  if (verb === 'remove') {
    body = await askRemove(p, s);
    if (!body) {
      if (from.isConnected) from.focus();
      return;
    }
  }
  try {
    const r = asRecord(await p.app.action('/api/stacks/' + encodeURIComponent(s.name) + '/' + verb, body ? { body } : undefined));
    await p.refresh();
    p.watch({
      op: r.op,
      title: TITLES[verb],
      name: s.name,
      after: (ok) => {
        if (ok) p.showLink(flash({ kind: 'success', text: 'Done.' }));
      },
      back: () => p.showLink(),
    });
  } catch (x) {
    /** @type {HTMLElement} */ (p.stage).prepend(flash({ kind: 'error', text: x.message || 'That did not work.' }));
  }
}

/**
 * Remove: its containers; the volumes and the folder only when ticked, the
 * folder after a second question.
 * @param {Panel} p
 * @param {Stack} s
 * @returns {Promise<Removal>} what was chosen, or null when nothing is to be removed
 */
function askRemove(p, s) {
  return new Promise((/** @type {(chosen: Removal) => void} */ resolve) => {
    const d = /** @type {HTMLDialogElement} */ (el('dialog.gh-dialog.stk-remove', { 'aria-labelledby': p.id + '-rm-title' }));
    let settled = false;
    const done = (/** @type {Removal} */ v) => {
      if (settled) return;
      settled = true;
      d.close();
      d.remove();
      resolve(v);
    };
    const cancel = fillRemove(p, s, d, done);
    d.addEventListener('cancel', (e) => {
      e.preventDefault();
      done(null);
    });
    d.addEventListener('click', (e) => {
      if (e.target === d) done(null);
    });
    document.body.append(d);
    d.showModal();
    cancel.focus();
  });
}

/**
 * The dialog's words, its two ticks and its buttons.
 * @param {Panel} p
 * @param {Stack} s
 * @param {HTMLDialogElement} d
 * @param {(chosen: Removal) => void} done
 * @returns {HTMLElement} the Cancel button
 */
function fillRemove(p, s, d, done) {
  const id = p.id;
  const vol = /** @type {HTMLInputElement} */ (el('input', { type: 'checkbox', id: id + '-rm-vol' }));
  const fol = /** @type {HTMLInputElement} */ (el('input', { type: 'checkbox', id: id + '-rm-fol' }));
  const ok = button({
    text: 'Remove',
    kind: 'danger',
    onClick: async () => {
      if (fol.checked) {
        d.close();
        if (!(await askFolder(s))) {
          done(null);
          return;
        }
      }
      done({ removeFolder: fol.checked, volumes: vol.checked });
    },
  });
  ok.setAttribute('data-dialog-ok', '');
  const cancel = button({ text: 'Cancel', onClick: () => done(null) });
  cancel.setAttribute('data-dialog-cancel', '');
  d.append(
    el(
      'div.gh-dialog-head',
      null,
      el('h2.gh-dialog-title', { id: id + '-rm-title', text: 'Remove ' + s.name + '?' }),
      iconButton('x', 'Close', { small: true, kind: 'invisible', onClick: () => done(null) }),
    ),
    el(
      'div.gh-dialog-body',
      null,
      el('p', { text: 'Its containers are stopped and removed.' }),
      el('label.stk-check', { for: id + '-rm-vol' }, vol, el('span.stk-check-name', { text: 'Also remove its volumes (its data)' })),
      el('label.stk-check', { for: id + '-rm-fol' }, fol, el('span.stk-check-name', { text: 'Also delete its folder from disk' })),
    ),
    el('div.gh-dialog-actions', null, cancel, ok),
  );
  return cancel;
}

/**
 * The second question, before the stack's clone is deleted.
 *
 * @param {Stack} s
 */
const askFolder = (s) =>
  confirmDialog({
    title: 'Delete the folder too?',
    text: 'This deletes the clone of ' + s.name + ' from disk. It cannot be undone.',
    confirm: 'Delete the folder',
    danger: true,
  });
