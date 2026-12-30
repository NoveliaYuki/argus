// The logo's outfits on the live page: switched on by the
// configuration's logo.outfits (it arrives in the snapshot's features and
// changes on a reload of the configuration, without a restart). While it
// is off nothing is added to the page. While it is on, the outfit follows
// the night and the weather: the night outfit from 21:00 to
// 08:00 at the weather place, whatever the weather; by day the weather's
// (rain, drizzle, snow or a storm: rain; cloudy, overcast or fog: cloudy;
// clear: sunny); by day without a weather reading none. A lost connection
// changes only the face. A change plays its transition (slimes/engine/outfits.js),
// which also times the change of face; the first outfit simply appears.

import { store } from './store.js';

function enabled() {
  const f = store.snapshot && store.snapshot.app && store.snapshot.app.features;
  return !!(f && f.logoOutfits);
}

/**
 * Dresses the logo for the moment. Returns true when the outfits are on
 * (the face is then changed by the outfit's transition), false when the
 * caller changes the face itself.
 *
 * @param {Element | null | undefined} logo
 * @param {MascotMood} mood
 * @param {boolean} night
 * @param {Weather | null} weather
 */
export function dressLogo(logo, mood, night, weather) {
  const O = window.MascotOutfits;
  if (!O || !logo) return false;
  if (!enabled()) {
    if (O.attached(logo)) {
      O.detach(logo);
      /** @type {Mascots} */ (window.Mascots).setMood(logo, mood);
    }
    return false;
  }
  const outfit = O.outfitFor(night, weather && weather.condition);
  if (!O.attached(logo)) {
    O.attach(logo, { tips: 'data' });
    O.wear(logo, outfit, { animate: false, mood });
    return true;
  }
  O.wear(logo, outfit, { mood });
  return true;
}
