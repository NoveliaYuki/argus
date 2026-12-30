// The two waits for a small check (lib/cleanup-child.mjs) that takes a heavy-run
// slot like every check: first for its SLOT line, which it prints once it holds
// the slot (as long as the machine keeps the slots from it, up to the slot
// budget), then for its READY line, whose budget counts from the moment the
// SLOT line was seen and not from the start of the check.
//
// `p` is anything with `out` (what the check printed so far) and `exited`
// (null while it runs). Resolves to { state, slotMs, readyMs } where state is
// 'ready', 'no-ready' (the slot was held, READY did not come in time),
// 'no-slot' (still waiting for a slot after the slot budget) or 'ended' (it
// ended before it held a slot); slotMs and readyMs are how long each wait took.

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SLOT = /^SLOT /m;
const READY = /READY (\{.*\})/;

async function until(cond, ms, poll) {
  const end = Date.now() + ms;
  while (Date.now() < end && !cond()) await sleep(poll);
  return cond();
}

/**
 * Waits for a child of the slot test to hold its slot and then to be ready.
 * @param {{ out: string, exited: any }} p the child and what it printed
 * @param {number} readyBudgetMs
 * @param {number} slotBudgetMs
 * @param {number} [poll]
 * @returns {Promise<{ state: string, slotMs: number, readyMs: number }>} state is
 *   'ready', 'ended', 'no-slot' or 'no-ready'
 */
export async function waitAfterSlot(p, readyBudgetMs, slotBudgetMs, poll = 100) {
  const t0 = Date.now();
  await until(() => SLOT.test(p.out) || p.exited !== null, slotBudgetMs, poll);
  const slotMs = Date.now() - t0;
  if (!SLOT.test(p.out)) return { state: p.exited !== null ? 'ended' : 'no-slot', slotMs, readyMs: 0 };
  const t1 = Date.now();
  const ready = await until(() => READY.test(p.out), readyBudgetMs, poll);
  return { state: ready ? 'ready' : 'no-ready', slotMs, readyMs: Date.now() - t1 };
}
