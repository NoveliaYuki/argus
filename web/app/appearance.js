// The page's appearance: dark, light or "sync with system", for
// the whole page. app/theme-boot.js has already set the theme before the
// first paint; this module keeps it right afterwards:
//
// - a choice made in Preferences (remembered in the browser as
//   "agent-monitor.theme") wins;
// - else the configuration's ui.theme (from the page's root element at
//   load, then from every snapshot, so a reloaded configuration applies to
//   an open page at once);
// - "system" follows prefers-color-scheme live.
//
// A change of theme cross-fades the old picture into the new one (a view
// transition, 0.25 s, app.css: only opacity moves); none at load and none
// under reduced motion. Listeners get the resolved theme ("dark" or
// "light"); the new theme is on the root element when they run.

import { onPress } from './release.js';
import { prefs, reducedMotion } from './util.js';

/** The themes to choose from; "system" follows the device. */
export const CHOICES = ['light', 'dark', 'system'];
const KEY = 'theme';
const root = document.documentElement;
const systemLight = window.matchMedia ? window.matchMedia('(prefers-color-scheme: light)') : { matches: false, addEventListener() {} };

let configDefault = valid(root.getAttribute('data-ui-theme')) || 'dark';
const listeners = new Set();

function valid(c) {
  return CHOICES.includes(c) ? c : '';
}

/** The browser's own choice, or '' when it has made none. */
export function storedChoice() {
  return valid(prefs.get(KEY, ''));
}

/** What is in effect: the browser's choice, else the configuration's. */
export function choice() {
  return storedChoice() || configDefault;
}

/** The theme shown now: "dark" or "light". */
export function theme() {
  return root.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
}

function resolve(c) {
  if (c === 'system') return systemLight.matches ? 'light' : 'dark';
  return c === 'light' ? 'light' : 'dark';
}

/** Calls fn with the resolved theme after each change. Returns what stops the calls. */
export function onThemeChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

// The browser's own bars (the status bar of an installed app, the address
// bar of a phone) take the colour of the page's top bar, in the page's
// theme and not the system's: <meta name="theme-color" id="am-theme-color">,
// first in <head> so it wins over the two static ones in index.html (which
// only serve until this script runs).
function syncThemeColor() {
  const bar = getComputedStyle(root).getPropertyValue('--bar').trim();
  if (!bar) return;
  let meta = document.getElementById('am-theme-color');
  if (!meta) {
    meta = document.createElement('meta');
    /** @type {HTMLMetaElement} */ (meta).name = 'theme-color';
    meta.id = 'am-theme-color';
    document.head.prepend(meta);
  }
  if (meta.getAttribute('content') !== bar) meta.setAttribute('content', bar);
}

let fading = /** @type {ViewTransition | null} */ (null);

// Puts the choice in effect; cross-fades when the theme changes.
function apply() {
  const c = choice();
  const next = resolve(c);
  root.setAttribute('data-theme-choice', c);
  root.setAttribute('data-theme-from', storedChoice() ? 'browser' : 'config');
  if (next === theme()) return;
  const swap = () => {
    // The slimes the canvas shows take the new colours in the same frame (gl.js).
    window.MascotGL?.turn?.(next);
    root.setAttribute('data-theme', next);
    const meta = document.querySelector('meta[name="color-scheme"]');
    if (meta) meta.setAttribute('content', next);
    syncThemeColor();
    for (const fn of [...listeners]) {
      try {
        fn(next);
      } catch (err) {
        console.error(err);
      }
    }
  };
  if (!reducedMotion.matches && typeof document.startViewTransition === 'function' && document.visibilityState === 'visible') {
    if (fading) fading.skipTransition();
    const t = document.startViewTransition(swap);
    fading = t;
    t.finished
      .catch(() => {})
      .then(() => {
        if (fading === t) fading = null;
      });
    t.updateCallbackDone.catch(() => {});
  } else {
    swap();
  }
}

// During the cross-fade the browser gives the mouse to the page itself, not to what
// is under it. A press ends the fade, and its click goes to what lay there when the
// button went down, if that lies there still; a release in the fade is the click of
// what was pressed before it.
const THING = 'a, button, input, select, textarea, label, summary, .mascot';
// (Null only where n is: what is compared with it may be, what is clicked is not.)
const thing = /** @type {(n: Element | null) => Element} */ ((n) => n && (n.closest(THING) || n));
let under = /** @type {Element | null} */ (null); // what a press in the fade is on
// On the window: before a menu that closes at a press outside it hears of this one.
window.addEventListener(
  'pointerdown',
  (e) => {
    under = null;
    if (!fading || e.target !== root) return;
    fading.skipTransition();
    under = document.elementFromPoint(e.clientX, e.clientY);
  },
  true,
);
document.addEventListener(
  'mousedown',
  (e) => {
    const covered = e.target === root;
    const el = covered ? under : /** @type {Element | null} */ (e.target);
    under = null;
    if (e.button !== 0 || !el || el === root) return;
    const was = thing(el);
    onPress(
      e,
      (/** @type {MouseEvent} */ up) => up.target !== root && thing(/** @type {Element} */ (up.target)) === was,
      (/** @type {MouseEvent} */ up, /** @type {boolean} */ good) => {
        // Without a fade the browser sends the click.
        if (!good || !(covered || (fading && up.target === root))) return;
        setTimeout(() => {
          if (!covered) {
            const to = el.isConnected ? el : was;
            if (to.isConnected) click(to, e, up);
            return;
          }
          const now = document.elementFromPoint(e.clientX, e.clientY);
          if (thing(now) === was) click(/** @type {Element} */ (now), e, up);
          // A slime is never still: it lies there while a click there would be its own.
          else if (
            was.matches('.mascot') &&
            was.isConnected &&
            /** @type {Mascots} */ (window.Mascots).claims(was, e.clientX, e.clientY, true)
          )
            /** @type {Mascots} */ (window.Mascots).press(was, up, false, true);
        });
      },
    );
  },
  true,
);
/**
 * @param {Element} to
 * @param {MouseEvent} down
 * @param {MouseEvent} up
 */
function click(to, down, up) {
  to.dispatchEvent(
    new MouseEvent('click', {
      bubbles: true,
      cancelable: true,
      view: window,
      detail: 1,
      clientX: down.clientX,
      clientY: down.clientY,
      ctrlKey: up.ctrlKey,
      metaKey: up.metaKey,
      shiftKey: up.shiftKey,
      altKey: up.altKey,
    }),
  );
}

/** Preferences: the browser's own choice ("light", "dark" or "system"). */
export function setChoice(c) {
  if (!valid(c)) return;
  prefs.set(KEY, c);
  apply();
}

/** Forgets the browser's choice: the configuration's default applies. */
export function clearChoice() {
  prefs.set(KEY, '');
  apply();
}

/** Takes the configuration's default, from a snapshot's app.ui.theme. */
export function setConfigDefault(c) {
  c = valid(c);
  if (!c || c === configDefault) return;
  configDefault = c;
  apply();
}

systemLight.addEventListener('change', () => {
  if (choice() === 'system') apply();
});
// Another window of the page changed the choice.
window.addEventListener('storage', (e) => {
  if (e.key === 'agent-monitor.' + KEY) apply();
});

// The first colour of the bars, in the theme theme-boot.js chose.
syncThemeColor();
