// The small sad slimes of empty states (a line of text, a card) are drawings whose breath and tear
// are CSS animations. Each runs on every frame of the screen and repaints its drawing in all of
// them: a page with a dozen costs what no eye can tell from a movement at 10 to 30 steps a second.
// Here they are held and set to their time in the frames the slimes' canvas draws anyway (the top
// bar's slime is on it on every page), so the page presents no frame of its own for them: the same
// keyframes and easing, read at the same moments, so a pose is the one the free-running animation
// had, a few times a second at rest and every frame while anything answers the pointer. Where the
// canvas is not drawing (no WebGL, nothing on it) a timer does the same ten times a second.

/** The longest a pose is left, with the canvas not drawing: ten a second (ms). */
const SLOWEST = 100;

/**
 * @typedef {object} Held
 * @property {CSSAnimation} a
 * @property {number} base its time when held, and the clock then
 * @property {number} from
 * @property {number} gap the least time between two settings, ms
 * @property {number} at the clock at the last setting
 * @property {boolean} unseen whether the tear was out of sight at the last setting
 * @property {number} cycle the length of one run of it, ms
 */

// How long a pose may be left: the time the slime's picture takes to move by about half a device
// pixel at its fastest (read on the drawings at 24 to 28 px and 56 px, the sizes of the pages),
// so that nothing shows of the wait. A small slime (a line of text) moves less, in both.
const BREATH_GAP = [400, 200];
const TEAR_GAP = [100, 50];
const SMALL = 32;
// The tear is out of sight (opacity 0) from the start of its run to 23.5 % of it, and from 92.5 % to the end.
const TEAR_OUT = [0.235, 0.925];

// Every small sad slime of the page, and those of them in view. One that is out of view and runs
// still keeps the page presenting every frame, so all are held; only those in view are set.
const known = /** @type {Set<HTMLElement>} */ (new Set());
const seen = /** @type {Set<HTMLElement>} */ (new Set());
const held = /** @type {Map<HTMLElement, Held[]>} */ (new Map());
let watcher = /** @type {IntersectionObserver | null} */ (null);
let timer = 0;
let stopFrames = /** @type {(() => void) | null} */ (null);
let lastAt = 0;
let on = true;

/** Classes of a slime that something else moves: left to its own animations. */
const BUSY = ['m-hover', 'm-hop', 'm-joy', 'm-gl', 'm-paused'];

function heldFrom(/** @type {CSSAnimation} */ a, /** @type {HTMLElement} */ m, /** @type {number} */ now) {
  const tear = a.animationName.startsWith('m-tear');
  return {
    a,
    base: Number(a.currentTime) || 0,
    from: now,
    gap: (tear ? TEAR_GAP : BREATH_GAP)[m.offsetWidth <= SMALL ? 0 : 1],
    at: 0,
    unseen: false,
    cycle: tear ? Number(a.effect?.getTiming().duration) || 3400 : 0,
  };
}

function grab(/** @type {HTMLElement} */ m, /** @type {number} */ now, /** @type {Held[]} */ prev = []) {
  const kept = new Map(prev.map((h) => [h.a, h]));
  /** @type {Held[]} */
  const list = [];
  for (const a of m.getAnimations({ subtree: true })) {
    if (!(a instanceof CSSAnimation)) continue;
    if (a.playState === 'running') {
      list.push(heldFrom(a, m, now));
      a.pause();
    } else if (a.playState === 'paused' && kept.has(a)) {
      list.push(/** @type {Held} */ (kept.get(a)));
    }
  }
  return list;
}

function stale(/** @type {Held[]} */ list) {
  return !list.length || list.some((h) => h.a.playState !== 'paused');
}

function ensureHeld(/** @type {HTMLElement} */ m, /** @type {number} */ now) {
  let list = held.get(m);
  if (list && !stale(list)) return list;
  list = grab(m, now, list);
  if (list.length) held.set(m, list);
  else held.delete(m);
  return list;
}

function drop(/** @type {HTMLElement} */ m) {
  if (watcher) watcher.unobserve(m);
  known.delete(m);
  seen.delete(m);
  held.delete(m);
}

// A held slime takes its time from now on, from the pose it stands in.
function rebase(/** @type {Held[]} */ list, /** @type {number} */ now) {
  for (const h of list) {
    h.base = Number(h.a.currentTime) || 0;
    h.from = now;
    h.at = 0;
  }
}

function release(/** @type {HTMLElement} */ m) {
  const list = held.get(m);
  held.delete(m);
  // What this held goes on from where it was held; what the style replaced meanwhile is not touched.
  if (list) for (const { a } of list) if (a.playState === 'paused') a.play();
}

// Sets one held animation to its time, when a pose differs enough from the last one set.
function set(/** @type {Held} */ h, /** @type {number} */ now) {
  if (now - h.at < h.gap - 8) return;
  const time = h.base + now - h.from;
  if (h.cycle) {
    const p = (time % h.cycle) / h.cycle;
    const unseen = p < TEAR_OUT[0] || p > TEAR_OUT[1];
    // Out of sight at the last setting and out of sight now: the same picture.
    if (unseen && h.unseen) return;
    h.unseen = unseen;
  }
  h.at = now;
  h.a.currentTime = time;
}

function step(/** @type {HTMLElement} */ m, /** @type {number} */ now) {
  if (!on || BUSY.some((c) => m.classList.contains(c))) {
    if (held.has(m)) release(m);
    return;
  }
  const list = ensureHeld(m, now);
  if (list.length && seen.has(m)) for (const h of list) set(h, now);
}

function tick(/** @type {number} */ now) {
  lastAt = now;
  const before = known.size;
  for (const m of known) {
    if (!m.isConnected) drop(m);
    else step(m, now);
  }
  if (known.size < before) sync();
}

// In the canvas's frames when it draws, else on a timer that looks every so often.
function sync() {
  const go = known.size > 0 && document.visibilityState === 'visible';
  if (go && !timer) {
    // What was held keeps its pose through the time nothing was set.
    const now = performance.now();
    for (const list of held.values()) rebase(list, now);
    const gl = /** @type {MascotGL | undefined} */ (window.MascotGL);
    if (gl && typeof gl.frames === 'function') stopFrames = gl.frames(tick);
    timer = window.setInterval(() => {
      const t = performance.now();
      // A small vsync jitter margin above SLOWEST lets a resting canvas frame (~100-108 ms) run first.
      if (t - lastAt >= SLOWEST + 20) tick(t);
    }, SLOWEST / 2);
  }
  if (!go && timer) {
    window.clearInterval(timer);
    timer = 0;
    if (stopFrames) stopFrames();
    stopFrames = null;
  }
}

/**
 * Lets a small sad slime rest: its CSS animations are held, and set to their time in the frames of
 * the slimes' canvas, not by every frame of the screen, while it is in view. Without
 * IntersectionObserver or CSS animations in the script's reach it is left as it is.
 *
 * @param {HTMLElement} m
 */
export function restSad(m) {
  if (typeof IntersectionObserver !== 'function' || typeof CSSAnimation !== 'function') return;
  if (!watcher) {
    watcher = new IntersectionObserver((entries) => {
      for (const e of entries) {
        const m = /** @type {HTMLElement} */ (e.target);
        if (!m.isConnected) {
          drop(m);
          continue;
        }
        known.add(m);
        if (e.isIntersecting) {
          seen.add(m);
          const list = held.get(m);
          if (list && !stale(list)) rebase(list, performance.now());
        } else {
          seen.delete(m);
        }
      }
      sync();
    });
    document.addEventListener('visibilitychange', sync);
  }
  watcher.observe(m);
}

/**
 * Switches the resting off and on again, for readings that compare the two (the slimes go on
 * from where they stand in either case).
 *
 * @param {boolean} yes
 */
export function resting(yes) {
  on = yes;
  if (yes) tick(performance.now());
  else for (const m of [...held.keys()]) release(m);
}
