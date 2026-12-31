// The Settings panel: a gear at the bottom of the left rail
// opens a modal dialog, a list of groups. The first group is Appearance:
// three cards, Light, Dark and Sync with system, each with a small preview,
// as radio buttons (arrow keys move between them, the choice applies at
// once and is remembered in this browser). Escape, the close button or a
// click beside the panel closes it, and the focus goes back to the gear.
// Labels and values only: no help text, no key list.
// Further preferences become further groups.

import { el } from './util.js';
import { icons } from './icons.js';
import { CHOICES, choice, storedChoice, setChoice, clearChoice, onThemeChange } from './appearance.js';
import { refresh as refreshTip } from './tooltip.js';
import { LOOKS, hasSlimes, chosen, startedWithout, trying, setLook, onLookChange } from './look.js';
import { powerGroup, watchPower } from './power.js';

const LABELS = { light: 'Light', dark: 'Dark', system: 'Sync with system' };

let dialog = /** @type {HTMLDialogElement | null} */ (null);
let gear = /** @type {HTMLElement | null} */ (null);
/** @type {Record<string, HTMLInputElement>} */
let radios = {};
/** @type {Record<string, HTMLElement>} */
let lookBtns = {};
let lookFailed = false; // a switch made here did not come, and nothing has changed since
// lookErr, lookWrap, resetBtn and power are made with the dialog, before anything reads them.
/** @type {HTMLElement} */ let lookErr;
/** @type {HTMLElement} */ let lookWrap;
/** @type {HTMLElement} */ let resetBtn;
/** @type {ReturnType<typeof powerGroup>} */ let power;
/** @type {HTMLElement} */ let serverWrap;
/** @type {HTMLInputElement} */ let serverInput;
/** @type {HTMLElement} */ let serverErr;
let serverSupported = false;

/** Returns the app bridge's call function when exposed (e.g. inside the phone app). */
function bridgeCall() {
  const b = /** @type {{ call?: (name: string, ...args: unknown[]) => Promise<unknown> } | undefined} */ (
    /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (window)).mygo
  );
  return typeof b?.call === 'function' ? b.call.bind(b) : null;
}

function serverGroup() {
  serverInput = /** @type {HTMLInputElement} */ (
    el('input.prefs-server-input', {
      type: 'url',
      id: 'prefs-server-input',
      autocomplete: 'off',
      autocapitalize: 'off',
      spellcheck: 'false',
      inputmode: 'url',
      'aria-labelledby': 'prefs-server-title',
    })
  );
  const save = el('button.gh-btn.gh-btn-sm.gh-btn-primary', { type: 'submit', text: 'Save' });
  serverErr = el('p.prefs-server-err', { role: 'alert', hidden: true });
  const form = el('form.prefs-server-form', null, serverInput, save);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const call = bridgeCall();
    if (!call) return;
    serverErr.hidden = true;
    serverErr.textContent = '';
    call('Server.Set', serverInput.value).then(
      (saved) => {
        if (typeof saved === 'string') serverInput.value = saved;
        window.dispatchEvent(new CustomEvent('argus:server-changed'));
        window.dispatchEvent(new CustomEvent('argus:refresh'));
      },
      (err) => {
        serverErr.textContent = err instanceof Error ? err.message : String(err);
        serverErr.hidden = false;
      },
    );
  });
  serverWrap = el(
    'section.prefs-group.prefs-server',
    { 'aria-labelledby': 'prefs-server-title', hidden: true },
    el('h3.prefs-group-title', { id: 'prefs-server-title', text: 'Monitor server' }),
    form,
    serverErr,
  );
  return serverWrap;
}

function syncServer() {
  const call = bridgeCall();
  if (!call) {
    serverWrap.hidden = true;
    return;
  }
  call('Server.Get').then(
    (url) => {
      serverSupported = true;
      serverWrap.hidden = false;
      serverErr.hidden = true;
      serverErr.textContent = '';
      if (typeof url === 'string' && document.activeElement !== serverInput) serverInput.value = url;
    },
    () => {
      if (!serverSupported) serverWrap.hidden = true;
    },
  );
}

// A tiny picture of the page in one theme: top bar, rail and two cards
// with a slime each, drawn with that theme's own tokens (data-theme on the
// preview itself).
function preview(/** @type {string} */ theme) {
  const card = () => el('span.pv-card', null, el('span.pv-slime'), el('span.pv-line'));
  return el(
    'span.pv-page',
    { 'data-theme': theme, 'aria-hidden': 'true' },
    el('span.pv-bar', null, el('span.pv-logo'), el('span.pv-name')),
    el('span.pv-rail', null, el('span.pv-dot'), el('span.pv-dot'), el('span.pv-dot')),
    el('span.pv-main', null, card(), card()),
  );
}

function themeCard(/** @type {string} */ c) {
  const input = /** @type {HTMLInputElement} */ (el('input.theme-radio', { type: 'radio', name: 'am-theme', value: c, id: 'theme-' + c }));
  input.addEventListener('change', () => {
    if (input.checked) setChoice(c);
    sync();
  });
  radios[c] = input;
  const pic = c === 'system' ? el('span.pv-split', null, preview('light'), preview('dark')) : preview(c);
  return el(
    'label.theme-card',
    { for: 'theme-' + c, 'data-choice': c },
    el('span.theme-pic', null, pic),
    el(
      'span.theme-text',
      null,
      el(
        'span.theme-foot',
        null,
        input,
        el('span.theme-mark', { 'aria-hidden': 'true' }),
        el('span.theme-name', { text: LABELS[/** @type {keyof typeof LABELS} */ (c)] }),
      ),
    ),
  );
}

/** @type {Record<string, string>} */
const LOOK_LABELS = { professional: 'Professional', slimes: 'Slimes' };

// Professional or Slimes: one choice for every page.
function lookGroup() {
  const seg = el('div.seg.look-seg', { role: 'radiogroup', 'aria-labelledby': 'prefs-look-title' });
  lookErr = el('p.look-err', { role: 'alert', hidden: true, text: 'Not loaded' });
  const choose = (/** @type {string} */ id) => {
    lookFailed = false;
    // Marked again once it is settled: another window may have had the last word.
    setLook(id).then((ok) => {
      if (!ok) lookFailed = true;
      syncLook();
      if (!ok && seg.contains(document.activeElement)) lookBtns[chosen()].focus();
    });
    syncLook();
  };
  for (const id of LOOKS) {
    const b = el('button.seg-btn', { type: 'button', role: 'radio', id: 'look-' + id, 'data-look': id, text: LOOK_LABELS[id] });
    b.addEventListener('click', () => choose(id));
    b.addEventListener('keydown', (e) => {
      if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
      e.preventDefault();
      const other = LOOKS[(LOOKS.indexOf(id) + 1) % LOOKS.length];
      choose(other);
      lookBtns[other].focus();
    });
    lookBtns[id] = b;
    seg.append(b);
  }
  lookWrap = el('div.prefs-look', null, el('h3.prefs-group-title', { id: 'prefs-look-title', text: 'Look' }), seg, lookErr);
  return lookWrap;
}

function syncLook() {
  lookWrap.hidden = !hasSlimes();
  const c = chosen();
  for (const [k, b] of Object.entries(lookBtns)) {
    b.setAttribute('aria-checked', String(k === c));
    b.tabIndex = k === c ? 0 : -1;
  }
  // Not said while the slimes are tried, also at another window's choice: told again when that try ends.
  const pending = trying();
  lookErr.hidden = !!pending || !(lookFailed || startedWithout());
  pending?.then((came) => {
    // Also a try that another window started: nothing failed any more.
    if (came) lookFailed = false;
    syncLook();
  });
}

function build() {
  const close = el('button.icon-btn.prefs-close', { type: 'button', 'aria-label': 'Close Settings' });
  close.innerHTML = icons.close;
  close.addEventListener('click', () => closePanel());
  resetBtn = el('button.prefs-reset', { type: 'button', text: 'Default' });
  resetBtn.addEventListener('click', () => {
    clearChoice();
    sync();
    // The button hides itself: the focus goes to the choice now in effect.
    (radios[choice()] || radios.dark).focus();
  });
  const appearance = el(
    'section.prefs-group.prefs-appearance',
    { 'aria-labelledby': 'prefs-appearance' },
    el('h3.prefs-group-title', { id: 'prefs-appearance', text: 'Appearance' }),
    el('div.theme-cards', { role: 'radiogroup', 'aria-labelledby': 'prefs-appearance' }, CHOICES.map(themeCard)),
    // Beside the heading (app.css), so that it takes no room of its own.
    resetBtn,
    lookGroup(),
  );
  power = powerGroup();
  const server = serverGroup();
  const made = (dialog = /** @type {HTMLDialogElement} */ (
    el(
      'dialog.prefs',
      { id: 'preferences', 'aria-labelledby': 'prefs-title' },
      el(
        'div.prefs-box',
        null,
        el('header.prefs-head', null, el('h2.prefs-title', { id: 'prefs-title', text: 'Settings' }), close),
        el('div.prefs-body', null, appearance, server, power.section),
      ),
    )
  ));
  // A click on the backdrop (the dialog element itself, outside its box).
  dialog.addEventListener('click', (e) => {
    if (e.target === made) closePanel();
  });
  // Escape closes the panel and nothing else (the pages' own Escape
  // handlers on the document never see it).
  dialog.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      if (e.defaultPrevented) return; // a tooltip used the key
      e.preventDefault();
      closePanel();
    }
  });
  dialog.addEventListener('cancel', (e) => {
    e.preventDefault();
    closePanel();
  });
  dialog.addEventListener('close', () => {
    document.body.classList.remove('prefs-open');
    // The event comes late: not where the panel is open again already.
    if (!made.open) power.unwatch();
    if (gear) gear.setAttribute('aria-expanded', 'false');
  });
  document.body.append(dialog);
  onThemeChange(sync);
  onLookChange(() => {
    lookFailed = false;
    syncLook();
  });
  // Another window's choice, also one that leaves this page's look as it was.
  window.addEventListener('storage', syncLook);
}

// Marks the choice in effect.
function sync() {
  if (!dialog) return;
  syncLook();
  syncServer();
  const c = choice();
  for (const [k, r] of Object.entries(radios)) {
    r.checked = k === c;
    /** @type {HTMLElement} */ (r.closest('.theme-card')).classList.toggle('chosen', k === c);
  }
  resetBtn.hidden = !storedChoice();
}

/** Shows the dialog, made at its first opening, with the focus on the theme in effect. */
function openPanel() {
  if (!dialog) build();
  sync();
  if (/** @type {HTMLDialogElement} */ (dialog).open) return;
  power.watch();
  /** @type {HTMLDialogElement} */ (dialog).showModal();
  document.body.classList.add('prefs-open');
  if (gear) gear.setAttribute('aria-expanded', 'true');
  const r = radios[choice()] || radios.dark;
  r.focus();
}

function closePanel() {
  if (!dialog || !dialog.open) return;
  dialog.close();
  if (gear && !gear.closest('[inert]')) gear.focus();
}

/** The gear at the bottom of the rail. */
export function mountPreferences(/** @type {HTMLElement} */ rail) {
  gear = el('button.rail-link.rail-gear', {
    type: 'button',
    id: 'prefs-button',
    'aria-label': 'Settings',
    'data-tip': 'Settings',
    'aria-haspopup': 'dialog',
    'aria-expanded': 'false',
    'aria-controls': 'preferences',
  });
  gear.innerHTML = icons.gear;
  gear.addEventListener('click', () => openPanel());
  rail.append(el('div.rail-foot', null, gear));
  watchPower();
  // The window's menu (Command-comma) asks for the panel by this event.
  window.addEventListener('argus:preferences', openPanel);
  refreshTip(gear);
  return gear;
}

/** Keeps the panel's note right when the configuration's default changes. */
export function defaultChanged() {
  sync();
}
