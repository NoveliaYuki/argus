// Entry point: the shell and the built-in Agents section. Other
// sections are separate modules listed in index.html after this one; they
// register themselves (see shell.js and docs/ARCHITECTURE.md).

import { startShell } from './shell.js';
import { store, on } from './store.js';
import '../v3/agents.js';

// The page stays behind its veil (index.html) until the first
// view is drawn whole: the picture is in, every slime wears its items, the
// pictures of picture items are decoded. Then the veil
// goes (it fades when a frame was painted behind it). theme-boot.js lifts it anyway when this never comes.
function picturesReady() {
  const imgs = Array.from(document.querySelectorAll('image.m-pic-sheet[href]'));
  const urls = Array.from(new Set(imgs.map((i) => i.getAttribute('href'))));
  const one = (/** @type {string | null} */ u) =>
    new Promise((/** @type {(value?: unknown) => void} */ done) => {
      const im = new Image();
      im.onload = im.onerror = () => done();
      im.src = /** @type {string} */ (u);
      if (im.complete) done();
    });
  return Promise.race([Promise.all(urls.map(one)), new Promise((r) => setTimeout(r, 1500))]);
}

/**
 * Resolves when nothing in `root` has changed for `ms` (or after `cap`): the
 * other sections fetch their data after they open (their own streams), and
 * the page stays behind the veil until what they show has settled.
 *
 * @param {Node} root
 * @param {number} ms
 * @param {number} cap
 */
function quiet(root, ms, cap) {
  return new Promise((/** @type {(value?: unknown) => void} */ resolve) => {
    let t = 0;
    const done = () => {
      mo.disconnect();
      clearTimeout(t);
      clearTimeout(c);
      resolve();
    };
    const arm = () => {
      clearTimeout(t);
      t = setTimeout(done, ms);
    };
    // Only what is added or removed counts, and not inside a drawing: the
    // slimes' own motion and the clocks never settle.
    const mo = new MutationObserver((list) => {
      for (const r of list) {
        const t = /** @type {Element | null} */ (r.target.nodeType === 1 ? r.target : r.target.parentElement);
        if (t && !t.closest('svg')) {
          arm();
          return;
        }
      }
    });
    mo.observe(root, { subtree: true, childList: true, characterData: true });
    const c = setTimeout(done, cap);
    arm();
  });
}

async function unveilWhenComplete() {
  performance.mark('am:shell');
  if (!store.snapshot) await new Promise((r) => on('snapshot', r));
  performance.mark('am:picture');
  await picturesReady();
  performance.mark('am:pictures');
  if (document.fonts && document.fonts.ready) await Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, 300))]);
  performance.mark('am:fonts');
  await quiet(/** @type {HTMLElement} */ (document.getElementById('main')), 60, 1200);
  performance.mark('am:settled');
  // Lifted in the same turn when no frame was painted yet: the first frame
  // is then the whole page and nothing fades. After a painted veil it fades.
  performance.mark('am:unveil');
  if (window.AgentMonitorUnveil) window.AgentMonitorUnveil();
}

// The theme pack first (the first response carries it, mascots.js takes it
// as it loads; otherwise it is fetched): every slime is drawn with its items
// from the start, and an item's size shapes its card. A pack that does not
// come within a few seconds is taken when it comes.
const ready = window.Mascots && window.Mascots.ready ? window.Mascots.ready : Promise.resolve(false);
// (Every section is a module script listed in index.html: they have all run when the page's
// DOMContentLoaded fires, so the first route finds its section, and a deep link such as
// #/memory does not open the Agents page for a moment first.)
const parsed = new Promise((/** @type {(value?: unknown) => void} */ r) => {
  if (document.readyState === 'complete') return r();
  document.addEventListener('DOMContentLoaded', r, { once: true });
  window.addEventListener('load', r, { once: true });
  setTimeout(r, 3000);
});
Promise.all([Promise.race([ready, new Promise((r) => setTimeout(r, 4000))]), parsed]).then(() => {
  startShell();
  unveilWhenComplete();
});
