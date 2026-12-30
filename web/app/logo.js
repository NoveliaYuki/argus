// The mascot in the bar: the logo slime and its mood, the chip of the night
// and the weather, the tab's icon, and the theme pack they are drawn from.

import { store } from './store.js';
import { el, now } from './util.js';
import { icons } from './icons.js';
import { isProfessional, onLookChange, setHasSlimes } from './look.js';
import { slimes } from './slimes.js';
import { connectionDown } from './freshness.js';

let /** @type {HTMLElement | null} */ logo,
  /** @type {HTMLLinkElement} */ favicon,
  faviconItem = /** @type {string | null} */ (null),
  logoMood = /** @type {string | null} */ (''),
  boundaryTimer = 0;
/** @type {HTMLElement} */
let moodChip;

// The weather place's time zone (while the weather mood is on), else the
// browser's own: the logo sleeps from 21:00 to 08:00 there.
/** @type {Map<string, Intl.DateTimeFormat>} */
const zoneFormats = new Map();

function placeClock() {
  const d = new Date(now());
  const tz = store.snapshot && store.snapshot.app && store.snapshot.app.timeZone;
  if (tz) {
    try {
      let f = zoneFormats.get(tz);
      if (!f) {
        f = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: 'numeric', minute: 'numeric', second: 'numeric', hourCycle: 'h23' });
        zoneFormats.set(tz, f);
      }
      const p = Object.fromEntries(f.formatToParts(d).map((x) => [x.type, x.value]));
      return { h: Number(p.hour) % 24, m: Number(p.minute), s: Number(p.second), ms: d.getMilliseconds() };
    } catch {
      /* an unknown zone: the browser's own time */
    }
  }
  return { h: d.getHours(), m: d.getMinutes(), s: d.getSeconds(), ms: d.getMilliseconds() };
}

function isNight() {
  const { h } = placeClock();
  return h < 8 || h >= 21;
}

// The optional weather mood (off by default; the server fetches it while a
// page is open, at most every 15 minutes, and drops it after 3 hours
// without a good reading): null, or {condition, mood, label, ...}.
function currentWeather() {
  const w = store.state && store.state.weather;
  return w && w.condition && WEATHER_WORDS[w.condition] ? w : null;
}

/** @type {Record<string, string>} */
const WEATHER_WORDS = { clear: 'Clear', cloudy: 'Cloudy', fog: 'Fog', rain: 'Rain', snow: 'Snow', storm: 'Storm' };
/** @type {Record<string, string>} */
const WEATHER_MOODS = { clear: 'happy', cloudy: 'awake', fog: 'awake', rain: 'sad', snow: 'sad', storm: 'sad' };

// The logo's mood, in the owner's order of precedence:
//   1. the live connection is down: worried;
//   2. pointer reactions (the mascot module shows them over any mood);
//   3. night, 21:00 to 08:00 at the weather place: asleep, whatever the weather;
//   4. daytime with a weather reading: sad in rain, drizzle, snow or a
//      storm; the normal working face when cloudy, overcast or foggy;
//      happy when clear or mainly clear. Bots never change this look;
//   5. daytime without a weather reading: busy while any bot works, else calm.
function computeLogoMood() {
  if (connectionDown()) return 'waiting';
  if (isNight()) return 'sleeping';
  const w = currentWeather();
  if (w) return WEATHER_MOODS[w.condition];
  const c = store.state && store.state.counts;
  if (c && c.working > 0) return 'working';
  return 'calm';
}

const chipTemp = (/** @type {Weather | null} */ w) => (w && typeof w.temp === 'number' && isFinite(w.temp) ? Math.round(w.temp) + '°' : '');

/**
 * @param {boolean} night
 * @param {Weather | null} w
 * @param {string} temp
 */
function chipTitle(night, w, temp) {
  let title = '';
  if (w)
    title =
      'Weather' + (w.label ? ' in ' + w.label : '') + ': ' + WEATHER_WORDS[w.condition].toLowerCase() + (temp ? ', ' + temp + 'C' : '');
  if (night) title = 'Night (21:00 to 08:00)' + (title ? ' · ' + title : '');
  return title;
}

/**
 * @param {string} key
 * @param {string} text
 */
function drawChip(key, text) {
  moodChip.replaceChildren();
  if (!key) return;
  const icon = el('span.mood-icon', { 'aria-hidden': 'true' });
  icon.innerHTML = icons.weather[/** @type {keyof typeof icons.weather} */ (key)];
  moodChip.append(icon, el('span.mood-word', { text }));
}

// The chip: a tiny icon and the temperature ("10°"); the condition and the
// place are in its tooltip. Without a temperature in the reading the
// condition word shows instead (Clear, ..., or Night); hidden by day without
// a weather reading.
function updateMoodChip() {
  const night = isNight();
  document.body.classList.toggle('is-night', night);
  const w = currentWeather();
  const key = night ? 'night' : w ? w.condition : '';
  const word = night ? 'Night' : w ? WEATHER_WORDS[w.condition] : '';
  const temp = chipTemp(w);
  const placeKey = key + '|' + temp;
  if (moodChip.dataset.key !== placeKey) {
    moodChip.dataset.key = placeKey;
    drawChip(key, temp || word);
  }
  moodChip.classList.toggle('show', !!key);
  const title = chipTitle(night, w, temp);
  if (moodChip.title !== title) moodChip.title = title;
}

const PLAIN_FAVICON =
  'data:image/svg+xml,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="#2f3b52"/><g stroke="#e8ecf5" stroke-width="2" fill="none"><path d="M16 9v6M16 15l-6 7M16 15l6 7"/></g><g fill="#e8ecf5"><circle cx="16" cy="8" r="3"/><circle cx="9" cy="23" r="3"/><circle cx="23" cy="23" r="3"/></g></svg>',
  );

// The tab icon: a plain mark under the Professional look, else the pack's logo.
function paintFavicon() {
  if (!favicon) return;
  if (isProfessional()) {
    if (favicon.getAttribute('href') !== PLAIN_FAVICON) favicon.setAttribute('href', PLAIN_FAVICON);
    faviconItem = null;
    return;
  }
  const fav = /** @type {Mascots} */ (window.Mascots).logoItem();
  if (fav !== faviconItem) {
    faviconItem = fav;
    favicon.href = /** @type {Mascots} */ (window.Mascots).dataURL(fav, 'working');
  }
}

// The logo slime exists only under the Slimes look: made when that look
// comes, and let go of whole (its outfit, its painting, the engine's own
// hold on it) when it goes.
function makeLogo() {
  const Mascots = /** @type {Mascots} */ (window.Mascots);
  logo = Mascots.create({
    item: Mascots.logoItem(),
    mood: 'calm',
    size: 36,
    seed: 'logo',
    label: 'Argus mascot',
    lean: true,
    shape: 'flat',
    jump: 'logo',
  });
  logo.classList.add('logo');
  /** @type {HTMLElement} */ (document.getElementById('logo-slot')).append(logo);
  /** @type {MascotGL} */ (window.MascotGL).tend(logo);
  logoMood = null;
}

function dropLogo() {
  if (!logo) return;
  const gone = logo;
  logo = null;
  if (window.MascotOutfits && window.MascotOutfits.attached(gone)) window.MascotOutfits.detach(gone);
  gone.remove();
  /** @type {MascotGL} */ (window.MascotGL).forget(gone);
  /** @type {Mascots} */ (window.Mascots).destroy(gone);
}

function placeLogo() {
  if (isProfessional()) {
    dropLogo();
    // Once every page has dropped its slimes (the rest of this look change).
    queueMicrotask(() => {
      if (isProfessional()) /** @type {MascotGL} */ (window.MascotGL).release();
    });
  } else if (!logo) {
    makeLogo();
    syncTheme(); // an engine that has just come may hold an older pack than the picture names
  }
  paintFavicon();
  if (!isProfessional()) updateLogo();
}

/** Brings the logo, its mood, the weather chip and the tab's icon to what holds now. */
export function updateLogo() {
  updateMoodChip();
  // The tab icon is always the pack's logo with open eyes, the working face, whatever the mood
  // (never the sleeping face); it only changes when the pack's logo item does.
  paintFavicon();
  if (!logo) return; // Professional
  const mood = computeLogoMood();
  // The outfits (logo.outfits, off by default) follow the night and the
  // weather even when the face stays; while on, they time the face too.
  const dressed = !!slimes.dressLogo?.(logo, mood, isNight(), currentWeather());
  if (mood === logoMood) return;
  logoMood = mood;
  if (!dressed) /** @type {Mascots} */ (window.Mascots).setMood(logo, mood);
  logo.dataset.logoMood = mood;
  /** @type {Record<string, string>} */
  const words = {
    waiting: 'worried: the live connection is down',
    sleeping: 'asleep',
    working: 'busy',
    calm: 'calm',
    happy: 'happy: clear weather',
    sad: 'sad: rain, snow or a storm',
    awake: 'awake: cloudy or foggy',
  };
  logo.setAttribute('aria-label', 'Argus mascot, ' + words[mood]);
}

/**
 * Wakes the logo at exactly 08:00 and puts it to sleep at 21:00 at the
 * weather place (or locally), even while the page is hidden and nothing
 * new arrives (the favicon follows).
 */
export function scheduleBoundary() {
  clearTimeout(boundaryTimer);
  const c = placeClock();
  const secs = c.h * 3600 + c.m * 60 + c.s;
  const target = c.h < 8 ? 8 * 3600 : c.h < 21 ? 21 * 3600 : 32 * 3600;
  const wait = (target - secs) * 1000 - c.ms + 50;
  boundaryTimer = setTimeout(
    () => {
      updateLogo();
      scheduleBoundary();
    },
    Math.max(250, Math.min(wait, 3600000)),
  );
}

let themeAsked = '';
function namedTheme() {
  const program = store.snapshot && store.snapshot.app;
  return program && program.theme && program.theme.id;
}

function syncHasSlimes() {
  const program = store.snapshot && store.snapshot.app;
  if (program && program.theme && typeof program.theme.hasSlimes === 'boolean') {
    setHasSlimes(program.theme.hasSlimes);
  }
}

/** The theme pack the program names is loaded, once, where the engine holds another. */
export function syncTheme() {
  syncHasSlimes();
  const Mascots = window.Mascots; // none under Professional
  if (!Mascots) return;
  const id = namedTheme();
  const have = Mascots.theme && Mascots.theme();
  if (!id || (have && have.id === id) || themeAsked === id || !Mascots.themeBase()) return;
  themeAsked = id;
  Mascots.loadTheme(Mascots.themeBase() + 'bundle.json?v=' + encodeURIComponent(id));
}

/** Takes the bar's places for the logo; the slime is made where the look has one, and follows the look. */
export function startLogo() {
  favicon = /** @type {HTMLLinkElement} */ (document.getElementById('favicon'));
  moodChip = /** @type {HTMLElement} */ (document.getElementById('mood-chip'));
  if (!isProfessional()) makeLogo(); // the first updateLogo paints the tab icon
  onLookChange(placeLogo);
}

/** Draws the logo anew with the theme pack that has just come. */
export function redrawLogo() {
  if (logo) /** @type {Mascots} */ (window.Mascots).setItem(logo, /** @type {Mascots} */ (window.Mascots).logoItem());
  logoMood = null;
  updateLogo();
}
