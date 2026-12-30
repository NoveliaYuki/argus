// The stand-in for a check that runcap.mjs runs under run.mjs (--script). It
// plays what a real check prints around its heavy-run slot, with times from
// the environment, and starts no program and no Chrome:
//
//   AM_CAP_WAIT_MS  how long it waits for its slot first (0: it holds it at once);
//                   while waiting it says `waiting for a heavy-run slot`
//   AM_CAP_RUN_MS   how long it runs after that, then it ends with `1 passed, 0 failed`
//   AM_CAP_STUCK=1  it never ends
//   AM_CAP_NO_SLOT=1 it waits for no slot and prints no SLOT line (a check that takes none)
//
// When the runner stops it (SIGTERM) it says how long it had run, counted from
// the slot (or from its start when it holds none), and ends.
const wait = Number(process.env.AM_CAP_WAIT_MS || 0);
const run = Number(process.env.AM_CAP_RUN_MS || 0);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let since = Date.now();
let waiting = false;

process.on('SIGTERM', () => {
  console.log(
    waiting
      ? `STOPPED while still waiting for the slot, after ${Date.now() - since} ms`
      : `STOPPED after ${Date.now() - since} ms of running`,
  );
  process.exit(143);
});

if (!process.env.AM_CAP_NO_SLOT) {
  if (wait > 0) {
    console.log('waiting for a heavy-run slot (6 in use)');
    waiting = true;
    await sleep(wait);
    waiting = false;
    console.log(`heavy-slot: waited ${(wait / 1000).toFixed(1)} s for slot 1`);
  }
  console.log('SLOT held');
  since = Date.now();
}
if (process.env.AM_CAP_STUCK === '1') setInterval(() => {}, 1000);
else {
  await sleep(run);
  console.log('\n1 passed, 0 failed');
}
