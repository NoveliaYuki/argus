// The address of the slimes' library (#/slimes-catalogue), there under both
// looks: under the Professional one it says the slimes are off, and only under
// the Slimes one is the library (slimes/catalogue/index.js) fetched and drawn.

import { lostState, registerSection } from './shell.js';
import { icons } from './icons.js';
import { el } from './util.js';
import { hasSlimes, isProfessional, onLookChange } from './look.js';
import { loadLibrary } from './slimes.js';

function create(ctx) {
  ctx.root.classList.add('section-catalogue');
  const page = el('div.cat');
  ctx.body.append(page);
  let shown = false;
  let library = /** @type {{ draw: () => void, clear: () => void } | null} */ (null);
  const note = el('p.cat-intro', { text: 'Slimes are off' });
  const offText = () => (hasSlimes() ? 'Slimes are off' : 'No slime designs loaded');
  const showNote = () => {
    note.textContent = offText();
    if (!note.isConnected) page.append(note);
  };
  let lost = /** @type {HTMLElement | null} */ (null); // said while the library cannot be had
  const found = () => {
    lost?.remove();
    lost = null;
  };
  const draw = () =>
    loadLibrary().then(
      (module) => {
        found();
        library ||= module.createLibrary(ctx, page);
        if (!isProfessional() && hasSlimes()) library.draw();
      },
      (err) => {
        console.warn(err);
        if (isProfessional() || !hasSlimes() || lost) return;
        lost = lostState(tryAgain, { title: 'This page could not be loaded', reason: '' });
        page.append(lost);
      },
    );
  // The button waits for its try, and long enough to be seen: another failure leaves the same line.
  const tryAgain = (/** @type {Event} */ e) => {
    const button = /** @type {HTMLElement} */ (e.currentTarget);
    if (button.ariaDisabled === 'true') return;
    button.ariaDisabled = 'true'; // not `disabled`, which would drop the focus
    const seen = new Promise((r) => setTimeout(r, 400));
    Promise.all([draw(), seen]).then(() => (button.ariaDisabled = null));
  };
  onLookChange(() => {
    if (isProfessional() || !hasSlimes()) {
      found();
      library?.clear();
      if (shown) showNote();
    } else {
      note.remove(); // also from a library that is not open just now
      if (shown) draw();
    }
  });
  return {
    show() {
      shown = true;
      if (!isProfessional() && hasSlimes()) draw();
      else showNote();
    },
    hide() {
      shown = false;
    },
  };
}

registerSection({
  id: 'slimes-catalogue',
  title: 'Slimes catalogue',
  icon: icons.tree,
  order: 900,
  rail: false,
  skin: 'library',
  create,
});
