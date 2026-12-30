// The page's look: "slimes" (the slime mascots are drawn where the page has
// them) or "professional" (no slime appears anywhere). One choice for the
// whole page, made in Preferences > Appearance and remembered in this
// browser ("agent-monitor.look" in localStorage, as JSON, like every setting).
//
// app/theme-boot.js has already put it on the root element before the first
// paint as data-look="slimes|professional" (CSS reads it as
// html[data-look="professional"]); this module keeps it right afterwards and
// tells the pages that draw slimes in script (the Agents canvas, the library)
// when it changes. Default: "professional" when no theme pack supplies slime
// designs (hasSlimes !== true); "slimes" when one does.

import { prefs } from './util.js';
import { fetchSlimes, slimes } from './slimes.js';

/** The looks to choose from. */
export const LOOKS = ['professional', 'slimes'];
const KEY = 'look';
const root = document.documentElement;
const listeners = new Set();
let slimesAvailable = !!(window.AgentMonitorBoot && window.AgentMonitorBoot.theme && window.AgentMonitorBoot.theme.hasSlimes === true);

function valid(v) {
  return LOOKS.includes(v) ? v : '';
}

/** Whether the loaded theme pack supplies slime designs. */
export function hasSlimes() {
  return slimesAvailable;
}

function notifyLook(next) {
  for (const fn of [...listeners]) {
    try {
      fn(next);
    } catch (err) {
      console.error(err);
    }
  }
}

/** Updates whether the loaded theme pack supplies slime designs. */
export function setHasSlimes(v) {
  const next = !!v;
  if (next === slimesAvailable) return;
  slimesAvailable = next;
  if (!next) wanted = '';
  apply();
  notifyLook(look());
}

/** The look on the page: "professional" or "slimes". */
export function look() {
  return isProfessional() ? 'professional' : 'slimes';
}

// A choice made here that is not on the page yet: it is kept only once it is.
let wanted = '';

/** What Preferences marks: the choice on its way, else the one kept for a start without Slimes, else the look on the page. */
export function chosen() {
  return wanted || (startedWithout() ? 'slimes' : look());
}

/** Whether the page was to start in Slimes and stands without them, that choice still kept and none on its way. */
export function startedWithout() {
  return slimesAvailable && missed && !wanted && isProfessional() && remembered() === 'slimes';
}

function remembered() {
  if (!slimesAvailable) return 'professional';
  // The old Agents switch ("agents.mode") counts until a choice is made here (see theme-boot.js).
  return valid(prefs.get(KEY, '')) || (prefs.get('agents.mode', '') === 'professional' ? 'professional' : 'slimes');
}

/** Whether no slime may be drawn: the look on the page, not a choice still on its way. */
export function isProfessional() {
  return root.getAttribute('data-look') === 'professional';
}

/**
 * Calls fn at each change of the look, until the returned function is called.
 *
 * @param {(look: string) => unknown} fn
 */
export function onLookChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

// The slime engine and what draws with it: there when the page started in Slimes
// (app/theme-boot.js wrote their files); else fetched on the first change to Slimes.
let engine = !!window.Mascots && !!slimes.skin;
let loading = /** @type {Promise<boolean> | null} */ (null);
let tries = 0; // tries for the modules that failed: the next asks at other addresses

// A page that was to start in Slimes and could not have them (app/slimes-start.js
// has run by now, or failed to): it shows the Professional look, the choice kept,
// until Slimes are asked for again or the page is loaded anew.
let missed = !!window.AgentMonitorEngine?.written && !slimes.skin;
if (missed) {
  tries = 1;
  engine = false;
  root.setAttribute('data-look', 'professional');
}

/** The try for the engine that is on its way, else null. */
export function trying() {
  return engine ? null : loading;
}

// Resolves true when the engine can draw, false when a file did not come. The sheets added here go
// again then; the scripts that ran stay, and the next change goes on with those that did not.
function loadEngine() {
  if (loading) return loading;
  const files = /** @type {NonNullable<Window['AgentMonitorEngine']>} */ (window.AgentMonitorEngine);
  /** @type {Element[]} */
  const sheets = [];
  /** @type {Element[]} */
  const hints = [];
  const put = (/** @type {Node | null} */ before, /** @type {string} */ tag, /** @type {Record<string, string>} */ props) =>
    document.head.insertBefore(Object.assign(document.createElement(tag), props), before);
  const came = (/** @type {HTMLElement} */ node) =>
    new Promise((ok, no) => {
      node.onload = ok;
      node.onerror = () => {
        node.remove();
        no();
      };
    });
  // The sheets ahead of the page's own, as in a start in Slimes.
  const own = document.head.querySelector('link[rel="stylesheet"]');
  const added = files.styles.filter((href) => !document.head.querySelector(`link[rel="stylesheet"][href="${href}"]`));
  const styles = added.map((href) => {
    const sheet = put(own, 'link', { rel: 'stylesheet', href });
    sheets.push(sheet);
    return came(sheet);
  });
  // The scripts are asked for all at once and run one by one, so none runs without those before it.
  const left = files.scripts.filter((src) => !files.ran[src]);
  for (const href of left) hints.push(put(null, 'link', { rel: 'preload', as: 'script', href }));
  if (!tries) for (const href of files.modules) hints.push(put(null, 'link', { rel: 'modulepreload', href }));
  const scripts = async () => {
    for (const src of left) {
      await came(put(null, 'script', { src }));
      files.ran[src] = true;
    }
    await (tries ? fetchSlimes('?again=' + tries) : import('./slimes-start.js')).catch((err) => {
      tries++;
      throw err;
    });
  };
  loading = Promise.allSettled([...styles, scripts()]).then(async (all) => {
    for (const node of hints) node.remove();
    if (all.some((x) => x.status === 'rejected')) {
      for (const node of sheets) node.remove();
      loading = null;
      return false;
    }
    await Promise.race([/** @type {Mascots} */ (window.Mascots).ready, new Promise((r) => setTimeout(r, 4000))]);
    engine = true;
    return true;
  });
  return loading;
}

// Puts the chosen look on the page. Resolves false when that is Slimes and they could not be had.
function apply() {
  const next = slimesAvailable ? wanted || remembered() : 'professional';
  const changes = root.getAttribute('data-look') !== next;
  // The page stays as it is until the slimes can be drawn, then changes at once.
  if (changes && next === 'slimes' && !engine) {
    return loadEngine().then((ok) => {
      if (ok) return apply();
      const still = (wanted || remembered()) === 'slimes';
      if (still) wanted = '';
      return !still;
    });
  }
  if (wanted && slimesAvailable) prefs.set(KEY, wanted);
  wanted = '';
  if (changes) {
    root.setAttribute('data-look', next);
    notifyLook(next);
  }
  return Promise.resolve(true);
}

/** Preferences: the look of the page. Resolves as apply() does. */
export function setLook(v) {
  if (!valid(v)) return Promise.resolve(true);
  if (v === 'slimes' && !slimesAvailable) return Promise.resolve(false);
  if (v === 'professional') missed = false; // chosen here: also where it cannot be stored
  wanted = v;
  return apply();
}

// Another window of the page changed the choice.
window.addEventListener('storage', (e) => {
  if (e.key !== 'agent-monitor.' + KEY) return;
  wanted = ''; // the later choice counts
  apply();
});

if (!missed) apply();
