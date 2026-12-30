// The time limits of one area under run.mjs, in milliseconds.
//
// The cap (900 s by default) counts the time an area RUNS: from the moment
// it says `SLOT held`, not from its start, so that a long wait for a
// heavy-run slot leaves it the whole cap. The wait itself has a bound of its
// own, generous, and a failure that names it. An area that never says it
// waits for a slot (one that takes none) is counted from its start.

export const WAIT_LIMIT_MS = 120 * 60 * 1000;

const WAITING = /^waiting for a heavy-run slot/;
const HELD = /^SLOT held/;

/**
 * When an area must be stopped, and for which of the two limits.
 * @param {number} startedAt when the area was started, ms
 * @param {number | null} slotHeldAt when it said it holds its slot
 * @param {number} cap the most it may run, ms
 * @param {object} [wait]
 * @param {boolean} [wait.waiting] it said it waits for a slot and holds none yet
 * @param {number} [wait.waitLimit] the most it may wait for the slot, ms
 * @returns {{ at: number, phase: string }} phase is 'run' or 'slot'
 */
export function capDeadline(startedAt, slotHeldAt, cap, { waiting = false, waitLimit = WAIT_LIMIT_MS } = {}) {
  if (slotHeldAt != null) return { at: slotHeldAt + cap, phase: 'run' };
  if (waiting) return { at: startedAt + waitLimit, phase: 'slot' };
  return { at: startedAt + cap, phase: 'run' };
}

/**
 * Watches the output lines of one area and calls onExpire(phase, limit) once
 * when the deadline of capDeadline passes. stop() ends the watch.
 */
export class AreaCap {
  /**
   * Takes the limits and starts counting.
   * @param {{ cap: number, waitLimit?: number, onExpire: (phase: string, limit: number) => void, now?: () => number }} options
   */
  constructor({ cap, waitLimit = WAIT_LIMIT_MS, onExpire, now = Date.now }) {
    this.cap = cap;
    this.waitLimit = waitLimit;
    this.onExpire = onExpire;
    this.now = now;
    this.startedAt = now();
    /** @type {number | null} */
    this.slotHeldAt = null;
    this.waiting = false;
    this.done = false;
    /** @type {NodeJS.Timeout | null} */
    this.timer = null;
    this.arm();
  }

  /** Sets the timer anew for the deadline in force. */
  arm() {
    clearTimeout(/** @type {NodeJS.Timeout} */ (this.timer));
    const d = capDeadline(this.startedAt, this.slotHeldAt, this.cap, { waiting: this.waiting, waitLimit: this.waitLimit });
    this.timer = setTimeout(
      () => {
        this.done = true;
        this.onExpire(d.phase, d.phase === 'run' ? this.cap : this.waitLimit);
      },
      Math.max(0, d.at - this.now()),
    );
  }

  /**
   * Reads one line of the area's output for the two that move the deadline.
   * @param {string} text
   */
  line(text) {
    if (this.done || this.slotHeldAt != null) return;
    if (HELD.test(text)) this.slotHeldAt = this.now();
    else if (WAITING.test(text) && !this.waiting) this.waiting = true;
    else return;
    this.arm();
  }

  /** After this onExpire is not called. */
  stop() {
    this.done = true;
    clearTimeout(/** @type {NodeJS.Timeout} */ (this.timer));
  }
}
