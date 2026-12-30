// The time cap of run.mjs counts the time an area RUNS, not the time it waits
// for a heavy-run slot: from the moment the area says `SLOT held`. Proved with a
// stand-in for a check (lib/cap-child.mjs, no Chrome, no real slot) under the
// real runner, with the cap scaled down to 3 s (--timeout 3):
//   - the rule on its own (lib/cap.mjs capDeadline): the deadline is the slot
//     moment plus the cap, the start plus the wait bound while it waits, the
//     start plus the cap for an area that takes no slot;
//   - an area that waited 2.5 s (close to the cap) and then ran 2 s passes,
//     though its whole time is over the cap; so does one that waited 4 s, longer
//     than the cap, and ran 1 s;
//   - a stuck area that waited 2.5 s is stopped after its 3 s of running, not
//     earlier (it is told SIGTERM and says how long it had run) and the failure says so;
//   - an area that never gets its slot is stopped at the bound of the wait
//     (--slot-wait 2) with a failure that names the wait;
//   - an area that takes no slot is stopped 3 s after its start.
// Runs against a slot folder of its own, invented in a temporary folder.
//
//   node test/browser/runcap.mjs

import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Harness } from './lib/harness.mjs';
import { capDeadline, WAIT_LIMIT_MS } from './lib/cap.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const own = mkdtempSync(path.join(tmpdir(), 'amrc-own-'));
process.env.HEAVY_SLOTS_DIR = own;
delete process.env.HEAVY_SLOTS_CARD;
delete process.env.SUITES_DIR;
process.on('exit', () => rmSync(own, { recursive: true, force: true }));

// Runs the runner on the stand-in; resolves with its output, its exit code and the seconds it took.
function runner(env, extra = []) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const p = spawn(
      process.execPath,
      [path.join(here, 'run.mjs'), '--script', path.join(here, 'lib', 'cap-child.mjs'), '--timeout', '3', ...extra],
      {
        stdio: ['ignore', 'pipe', 'inherit'],
        env: { ...process.env, ...env },
      },
    );
    let out = '';
    p.stdout.on('data', (d) => {
      out += d;
    });
    p.on('close', (code) => resolve({ out, code, seconds: (Date.now() - t0) / 1000 }));
  });
}
const ranFor = (out) => {
  const m = /STOPPED after (\d+) ms of running/.exec(out);
  return m ? Number(m[1]) : null;
};

function theRuleAlone(ctx) {
  const { h } = ctx;
  const t = 1000000;
  h.check(
    'with the slot held at once the deadline is the start plus the cap',
    capDeadline(t, t, 3000).at === t + 3000 && capDeadline(t, t, 3000).phase === 'run',
  );
  h.check('after a wait of 2.5 s the deadline is 3 s from the slot, not from the start', capDeadline(t, t + 2500, 3000).at === t + 5500);
  h.check(
    'a wait longer than the cap does not move the deadline before the slot',
    capDeadline(t, t + 857700, 900000).at === t + 857700 + 900000,
  );
  h.check(
    'while it waits, the deadline is the start plus the wait bound, named as a wait',
    (() => {
      const d = capDeadline(t, null, 3000, { waiting: true, waitLimit: 7000 });
      return d.at === t + 7000 && d.phase === 'slot';
    })(),
  );
  h.check(
    'an area that says nothing of a slot is counted from its start',
    capDeadline(t, null, 3000).at === t + 3000 && capDeadline(t, null, 3000).phase === 'run',
  );
  h.check(
    'the wait bound is two hours by default',
    WAIT_LIMIT_MS === 120 * 60 * 1000 && capDeadline(t, null, 900000, { waiting: true }).at === t + 7200000,
  );
}

// The scenarios run side by side; each is told apart by its own numbers.
async function aWaitThenARun(ctx) {
  const { h } = ctx;
  const [near, longer, stuck, never, noslot] = await Promise.all([
    runner({ AM_CAP_WAIT_MS: '2500', AM_CAP_RUN_MS: '2000' }),
    runner({ AM_CAP_WAIT_MS: '4000', AM_CAP_RUN_MS: '1000' }),
    runner({ AM_CAP_WAIT_MS: '2500', AM_CAP_STUCK: '1' }),
    runner({ AM_CAP_WAIT_MS: '600000', AM_CAP_STUCK: '1' }, ['--slot-wait', '2']),
    runner({ AM_CAP_NO_SLOT: '1', AM_CAP_STUCK: '1' }),
  ]);

  h.check(
    'an area that waited 2.5 s and ran 2 s of a 3 s cap passes (its whole time is over the cap)',
    near.code === 0 && /ok\s+cap-child\s+1 passed, 0 failed/.test(near.out) && !/FAIL/.test(near.out) && near.seconds > 4.4,
    `exit ${near.code}, ${near.seconds.toFixed(1)} s\n${near.out}`,
  );
  h.check(
    'an area that waited 4 s, longer than the cap, and ran 1 s passes',
    longer.code === 0 && /ok\s+cap-child\s+1 passed, 0 failed/.test(longer.out) && !/FAIL/.test(longer.out),
    `exit ${longer.code}\n${longer.out}`,
  );
  Object.assign(ctx, { stuck, never, noslot });
}

function aStuckArea(ctx) {
  const { h, stuck } = ctx;
  const ran = ranFor(stuck.out);
  h.check(
    'a stuck area that waited 2.5 s is stopped, and the failure says it ran longer than 3 s after its slot',
    stuck.code === 1 && /FAIL\s+cap-child ran longer than 3 s after it held its heavy-run slot/.test(stuck.out),
    `exit ${stuck.code}\n${stuck.out}`,
  );
  h.check(
    'it had run for its full 3 s before it was stopped, and not much longer',
    ran !== null && ran >= 2950 && ran <= 4500,
    `ran ${ran} ms`,
  );
  h.check(
    'the stuck area was stopped after its wait and its running: over 5.4 s in all',
    stuck.seconds > 5.4,
    `${stuck.seconds.toFixed(1)} s`,
  );
}

function aSlotThatNeverComes(ctx) {
  const { h, never } = ctx;
  h.check(
    'an area that never gets its slot is stopped at the bound of the wait, and the failure names the wait',
    never.code === 1 &&
      /FAIL\s+cap-child waited longer than 2 s for a heavy-run slot/.test(never.out) &&
      /STOPPED while still waiting for the slot/.test(never.out) &&
      !/ran longer/.test(never.out) &&
      never.seconds >= 2,
    `exit ${never.code}\n${never.out}`,
  );
  h.check('the wait did not end at the 3 s cap', never.seconds < 60 && !/after it held/.test(never.out), `${never.seconds.toFixed(1)} s`);
}

function anAreaWithoutASlot(ctx) {
  const { h, noslot } = ctx;
  const noslotRan = /STOPPED after (\d+) ms of running/.exec(noslot.out);
  h.check(
    'an area that takes no slot is stopped 3 s after its start',
    noslot.code === 1 &&
      /FAIL\s+cap-child ran longer than 3 s:/.test(noslot.out) &&
      !/after it held/.test(noslot.out) &&
      noslotRan &&
      noslot.seconds >= 3,
    `exit ${noslot.code}\n${noslot.out}`,
  );
}

await Harness.main(async (h) => {
  const ctx = { h };
  theRuleAlone(ctx);
  await aWaitThenARun(ctx);
  aStuckArea(ctx);
  aSlotThatNeverComes(ctx);
  anAreaWithoutASlot(ctx);
});
