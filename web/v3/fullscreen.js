// Full screen for one view. The Fullscreen API when the browser allows it, and
// a CSS fallback (the view fills the window) when it refuses or is missing.
// Escape leaves either way: the browser handles it for the API where it binds
// the key, and a key handler covers both the fallback and engines that deliver
// Escape to the page. It also ends by itself once the view is out of sight: its
// page hidden or moved away, or the view taken out of the document.

const FS_CLASS = 'v3-fs';
const FS_FALLBACK_CLASS = 'v3-fs-fallback';
// On the body while a view fills the window by the fallback: its page lies above the bar and the rail (rail.css).
const FS_OVER_CLASS = 'v3-fs-over';

// Icon path data, 24 x 24 box: corners out to enter, corners in to leave, and
// the (different) icon of "Fit", which only re-centres the view.

/** The path of the icon that enters full screen. */
export const FS_ICON_ENTER = 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5';
/** The path of the icon that leaves it. */
export const FS_ICON_EXIT = 'M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5';
/** The path of the "Fit" icon. */
export const FIT_ICON = 'M8.5 8.5h7v7h-7ZM12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3';

const toggleListener = (target, type, fn, on) => target[on ? 'addEventListener' : 'removeEventListener'](type, fn);

async function requestNative(container) {
  try {
    await container.requestFullscreen();
    return document.fullscreenElement === container;
  } catch {
    return false;
  }
}

async function tryNative(container, listenNative, isNative) {
  if (typeof container.requestFullscreen !== 'function') return false;
  listenNative(true);
  const native = await requestNative(container);
  if (!native && !isNative()) listenNative(false);
  return native;
}

function exitNative() {
  const p = document.exitFullscreen();
  if (p && p.catch) p.catch(() => {});
}

/**
 * Full screen of `container`, which has the class "v3-fs" while it is full:
 * fs.toggle(), fs.enter(), fs.exit(), fs.isOn().
 *
 * @param {HTMLElement} container
 * @param {{ onChange?: (on: boolean) => void }} [opts]
 */
export function createFullscreen(container, opts = {}) {
  let fallback = false;
  let enteredNative = false;
  let entering = false;
  const isNative = () => document.fullscreenElement === container;
  const isOn = () => fallback || isNative();
  const listenNative = (/** @type {boolean} */ on) => toggleListener(document, 'fullscreenchange', changed, on);
  const listenKey = (/** @type {boolean} */ on) => toggleListener(document.body, 'keydown', key, on);

  function changed() {
    const on = isOn();
    if (isNative()) enteredNative = true;
    container.classList.toggle(FS_CLASS, on);
    container.classList.toggle(FS_FALLBACK_CLASS, fallback);
    document.body.classList.toggle(FS_OVER_CLASS, fallback);
    if (!on) {
      listenNative(false);
      listenKey(false);
    }
    if (on) sight.observe(container);
    else sight.disconnect();
    if (opts.onChange) opts.onChange(on);
    // Let the layout settle, then tell the view its size changed.
    requestAnimationFrame(() => window.dispatchEvent(new Event('resize')));
  }

  // Watched while it is full only. The first word comes at once, also of a view hidden before it was full.
  const sight = new IntersectionObserver((seen) => {
    if (!seen[seen.length - 1].isIntersecting) exit();
  });

  // Escape leaves either way: after what is open inside the view, before the page's own Escape on the document.
  /** @param {KeyboardEvent} e */
  function key(e) {
    if (e.key === 'Escape' && isOn() && !e.defaultPrevented) {
      e.preventDefault();
      exit();
    }
  }

  async function enter() {
    if (isOn() || entering) return;
    entering = true;
    try {
      enteredNative = false;
      listenKey(true);
      const native = await tryNative(container, listenNative, isNative);
      if (!native && !enteredNative) {
        fallback = true;
        changed();
      }
    } finally {
      entering = false;
    }
  }
  function exit() {
    if (fallback) {
      fallback = false;
      changed();
      return;
    }
    if (isNative()) exitNative();
  }
  const toggle = () => (isOn() ? exit() : enter());

  return { toggle, enter, exit, isOn };
}
