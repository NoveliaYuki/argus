// The power choice in Settings: full power or battery saver, one choice for the
// whole page and every window of it, remembered in this browser
// ("agent-monitor.power"). While saving the root element has data-power="saver"
// (app/theme-boot.js sets it before the first paint): slimes and the diagram's
// spinners are drawn a few times a second (slimes/engine/gl.js, pictures.js,
// app.css) and data the server does not push is asked for less often
// (app/store.js). Full power marks nothing.
//
// Where a test queue is configured (features.powerMode) its tool keeps a mode
// too, with a third choice, Auto, which follows the Mac's power source: the
// choice is sent there (POST /api/suites/mode) and the page follows the queue's
// mode, open Settings or closed: the server reads the queue's mode.json and the
// stream brings it, without running the tool. The tool itself is asked
// (POST /api/suites/mode, "") only while Settings is open. A choice is the
// page's own whatever the queue answers: one it did not take (it refused or
// failed, as it does for every remote device) stays, marked own, until the
// queue takes one or has the same.

import { action, on, replanAll, store } from './store.js';
import { el, prefs } from './util.js';
import { icons } from './icons.js';

const KEY = 'power';
const MODES = ['normal', 'saver', 'auto'];
const CHOICES = [
  ['normal', 'Full power', 'Full', icons.bolt],
  ['saver', 'Battery saver', 'Saver', icons.battery],
  ['auto', 'Auto', 'Auto', null],
];
const EVERY = 60000;
// The waits before a busy server is asked again; after the last, EVERY does.
const AGAIN = [500, 1000, 2000, 4000, 8000];
const root = document.documentElement;

/** @typedef {{ group: HTMLElement, state: HTMLElement, err: HTMLElement, section: HTMLElement, buttons: Map<string, HTMLElement> }} Panel */

let panel = /** @type {Panel | null} */ (null); // the dialog's group, once made
let busy = false; // a change is on its way to the queue
let again = 0;
let tries = 0;
/** @type {null | (() => void)} */
let stop = null; // ends the readings, while Settings is open

/**
 * What is remembered of the choice; own says it is not the queue's.
 *
 * @returns {{ mode: string, saving: boolean, own: boolean }}
 */
function kept() {
  const v = /** @type {any} */ (prefs.get(KEY, null));
  return v && MODES.includes(v.mode) ? { mode: v.mode, saving: !!v.saving, own: !!v.own } : { mode: 'normal', saving: false, own: false };
}

// The server says up front (app.features.powerMode) whether a queue command
// exists; without it nothing is asked, so no request fails.
function queued() {
  const f = store.snapshot && store.snapshot.app && store.snapshot.app.features;
  return !!(f && f.powerMode);
}

// Puts the remembered choice on the page.
function apply() {
  const saving = kept().saving;
  if (saving !== (root.getAttribute('data-power') === 'saver')) {
    if (saving) root.setAttribute('data-power', 'saver');
    else root.removeAttribute('data-power');
    replanAll();
  }
  mark();
}

function keep(/** @type {string} */ mode, /** @type {boolean} */ saving, own = false) {
  prefs.set(KEY, { mode: MODES.includes(mode) ? mode : 'normal', saving, own });
  apply();
}

// Marks the choice in the dialog. Auto is offered only where a queue keeps the
// mode; without one a remembered Auto shows as what it last did.
function mark() {
  if (!panel) return;
  const { group, buttons, state } = panel;
  const { mode, saving, own } = kept();
  const auto = /** @type {HTMLElement} */ (buttons.get('auto'));
  auto.hidden = !queued();
  const chosen = mode === 'auto' && auto.hidden ? (saving ? 'saver' : 'normal') : mode;
  group.dataset.mode = chosen;
  group.dataset.effective = saving ? 'saver' : 'normal';
  for (const [m, b] of buttons) {
    b.setAttribute('aria-checked', String(m === chosen));
    b.tabIndex = m === chosen ? 0 : -1;
    b.classList.toggle('on', m === chosen);
  }
  // What the Mac's power source is, only a queue that took Auto knows.
  markAuto(auto, state, chosen === 'auto' && !own, saving);
}

// What Auto follows now, in the button's name and beside the choice.
function markAuto(
  /** @type {HTMLElement} */ auto,
  /** @type {HTMLElement} */ state,
  /** @type {boolean} */ on,
  /** @type {boolean} */ saving,
) {
  const [name, words] = saving ? ['Auto: on battery', 'On battery'] : ['Auto: plugged in', 'Plugged in'];
  auto.setAttribute('aria-label', on ? name : 'Auto');
  state.textContent = on ? words : '';
}

function fail(/** @type {string} */ msg) {
  if (!panel) return;
  panel.err.textContent = msg;
  panel.err.hidden = !msg;
}

async function ask(/** @type {string} */ mode) {
  try {
    const res = await action('/api/suites/mode', { body: { mode } });
    return res || { ok: false, message: 'The request failed.' };
  } catch (err) {
    const e = /** @type {any} */ (err);
    return {
      ok: false,
      status: e && e.status,
      message: (e && e.body && e.body.message) || (e && e.message) || 'The request failed.',
    };
  }
}

// The page does what was chosen at once, then tells the queue where there is
// one. Auto leaves the saving as it is until the queue says.
async function choose(/** @type {string} */ mode) {
  if (busy) return;
  fail('');
  const saving = mode === 'auto' ? kept().saving : mode === 'saver';
  const queue = queued();
  keep(mode, saving, queue);
  if (!queue) return;
  const group = /** @type {Panel} */ (panel).group;
  busy = true;
  group.setAttribute('aria-busy', 'true');
  // The server makes a change wait for a reading; one that says busy all the
  // same (another change, an older server) is asked again.
  let res = await ask(mode);
  for (let i = 0; res.status === 409 && i < AGAIN.length; i++) {
    await new Promise((done) => setTimeout(done, AGAIN[i]));
    res = await ask(mode);
  }
  busy = false;
  group.removeAttribute('aria-busy');
  if (!res.ok || !res.power) return fail(res.message || 'The queue tool refused.');
  const { mode: theirs, effective } = res.power;
  keep(mode, mode === 'auto' ? effective === 'saver' : saving, theirs !== mode);
}

// Takes the queue's mode, unless the page's own choice is another one it did not take.
function follow(/** @type {QueuePower} */ power) {
  const { mode, saving, own } = kept();
  if (own && power.mode !== mode) return;
  const theirs = power.effective === 'saver';
  if (own || power.mode !== mode || theirs !== saving) keep(power.mode, theirs);
}

// Takes what the stream says the queue's mode.json holds. Without a queue tool
// the choice is the page's alone, and a file that cannot be used, or is not
// there (nor is its folder), says nothing.
function heard(/** @type {QueueView | undefined} */ view) {
  const power = view && view.power;
  if (power && !power.problem && !power.absent && queued() && !busy) follow(power);
}

// Settings opens: the mode is read now, on every snapshot and every minute,
// until it closes.
function watch() {
  unwatch();
  const off = on('snapshot', read);
  const timer = setInterval(read, EVERY);
  stop = () => {
    off();
    clearInterval(timer);
  };
  read();
}

function unwatch() {
  if (stop) stop();
  stop = null;
  clearTimeout(again);
  tries = 0;
}

// Reads the queue's mode, where there is a queue; a busy server is asked again,
// sooner at first.
async function read() {
  clearTimeout(again);
  if (busy) return;
  mark();
  if (!queued()) return;
  const res = await ask('');
  if (res.status === 409) {
    // Another read or change is running: what is known stays.
    if (stop && tries < AGAIN.length) again = setTimeout(read, AGAIN[tries++]);
    return;
  }
  tries = 0;
  // A reading that fails changes nothing and says nothing: the choice stands.
  if (res.ok && res.power && !busy) follow(res.power);
}

/** Puts the remembered choice on the page, and follows another window's and the queue's. */
export function watchPower() {
  window.addEventListener('storage', (e) => {
    if (e.key === 'agent-monitor.' + KEY) apply();
  });
  on('snapshot', (s) => heard(s.suites));
  on('suites', heard);
  apply();
  if (store.snapshot) heard(store.snapshot.suites);
}

/**
 * @param {string} mode
 * @param {string} name
 * @param {string} text
 * @param {string | null} icon
 */
function choiceButton(mode, name, text, icon) {
  const b = el('button.seg-btn.power-opt', {
    type: 'button',
    role: 'radio',
    'aria-checked': 'false',
    'aria-label': name,
    'data-mode': mode,
  });
  if (icon) {
    const i = el('span.power-icon', { 'aria-hidden': 'true' });
    i.innerHTML = icon;
    b.append(i);
  }
  b.append(el('span.power-text', { 'aria-hidden': 'true', text }));
  return b;
}

function moveFocus(/** @type {Panel} */ { buttons }, /** @type {KeyboardEvent} */ e) {
  if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
  const all = [...buttons.values()].filter((b) => !b.hidden);
  const at = all.indexOf(/** @type {HTMLElement} */ (document.activeElement));
  if (at < 0) return;
  e.preventDefault();
  all[(at + (e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 1) + all.length) % all.length].focus();
}

/** Returns the group for the dialog (a section), with watch() and unwatch() for while it is open. */
export function powerGroup() {
  const group = el('div.seg.power-switch', { role: 'radiogroup', 'aria-labelledby': 'prefs-power-title' });
  const state = el('span.power-state', { 'aria-hidden': 'true' });
  const err = el('p.power-err', { role: 'alert', hidden: true });
  const section = el(
    'section.prefs-group.prefs-power',
    { 'aria-labelledby': 'prefs-power-title' },
    el('h3.prefs-group-title', { id: 'prefs-power-title', text: 'Power' }),
    el('div.power-row', null, group, state),
    err,
  );
  const made = { group, state, err, section, buttons: new Map() };
  for (const [mode, name, text, icon] of CHOICES) {
    const b = choiceButton(/** @type {string} */ (mode), /** @type {string} */ (name), /** @type {string} */ (text), icon);
    b.addEventListener('click', () => choose(/** @type {string} */ (mode)));
    made.buttons.set(/** @type {string} */ (mode), b);
    group.append(b);
  }
  group.addEventListener('keydown', (e) => moveFocus(made, e));
  panel = made;
  mark();
  return { section, watch, unwatch };
}
