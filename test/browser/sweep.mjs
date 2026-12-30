// Sweep: a check that was killed with SIGKILL, with its watchdog killed too
// (so nothing of its own can run), leaves its Chrome and its temporary folder
// behind; the next check to start finds them by the record the first one
// kept (lib/sweep.mjs) and removes them, and touches nothing else.
//
// Everything happens in a temporary folder of its own (TMPDIR and with it
// the registry point there), so it sees none of the machine's other folders:
//   1. a small check (lib/cleanup-child.mjs) starts Chrome (and the program),
//      then it and its watchdog are killed with SIGKILL; Chrome and the
//      folder are still there, so the sweep is what has to do it;
//   2. a second small check starts: its sweep stops that Chrome and removes
//      that folder and record, within a few seconds;
//   3. beside them, invented look-alikes that must all be left alone:
//      - a folder named like a check's and a process carrying a similar
//        path, with no record;
//      - a folder and a process of a record whose runner is alive;
//      - a record of a dead runner naming the pid of an unrelated process;
//        its folder goes, the unrelated process stays;
//      and an old folder with no record and nothing running in it, which goes,
//      and the same with a process running in it, which stays.
//
// The small check takes a heavy-run slot like every check and prints SLOT once
// it holds it. The 90 s wait for its READY line counts from that line (a wait
// for a slot is waited out, up to 30 minutes), as in cleanup.mjs. Before any
// of that, made-up small checks show that the wait for READY does not start
// before the SLOT line (lib/slotwait.mjs).
//
//   node test/browser/sweep.mjs [--chrome PATH]

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { options, sleep } from './lib/harness.mjs';
import { processStart, psRows, registryDir, writeRecord } from './lib/sweep.mjs';
import { waitAfterSlot } from './lib/slotwait.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const child = path.join(here, 'lib', 'cleanup-child.mjs');
const opts = options();
const SLOT_WAIT_MS = 30 * 60 * 1000; // the most a small check may wait for a heavy-run slot
const READY_MS = 90000; // from the moment it holds the slot
const passes = [];
const failures = [];
const check = (name, ok, detail = '') => {
  (ok ? passes : failures).push(name);
  console.log((ok ? 'ok    ' : 'FAIL  ') + name + (ok || !detail ? '' : ' (' + detail + ')'));
};

// Everything this check makes is under this folder; TMPDIR and so the registry are too.
const sandbox = mkdtempSync(path.join(tmpdir(), 'am-sweep-test-'));
process.env.TMPDIR = sandbox;
delete process.env.AM_CHECK_REGISTRY;
const started = []; // processes this check started: all stopped at the end

const waitFor = async (cond, ms) => {
  const until = Date.now() + ms;
  while (Date.now() < until && !cond()) await sleep(100);
  return cond();
};
const aliveWith = (pid, start) => processStart(pid) === start && start !== '';
const carrying = (dir) => psRows().filter((r) => r.pid !== process.pid && r.command.includes(dir));

// A process that does nothing for 45 minutes (longer than the second check may wait for a slot, and
// stopped at the end anyway) and has the text in its command line.
function dummy(...words) {
  const p = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 2700000)', '--', ...words], { stdio: 'ignore', detached: true });
  started.push(p);
  return p;
}

function startCheck(mode, env = {}) {
  const p = /** @type {Watched} */ (
    spawn(process.execPath, [child, mode, ...(opts.chrome ? ['--chrome', opts.chrome] : [])], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: Object.assign({}, process.env, { AM_NO_SERVER: '1' }, env),
    })
  );
  watch(p);
  // First the slot (waited for), then the 90 s for READY from the moment it holds it.
  p.info = async (name) => {
    const r = await waitAfterSlot(p, READY_MS, SLOT_WAIT_MS);
    if (r.state === 'no-slot' || r.state === 'ended') {
      check(
        `${name}: the small check held a heavy-run slot`,
        false,
        (r.state === 'ended' ? 'it ended before it held one: ' : `still waiting for a heavy-run slot after ${SLOT_WAIT_MS / 60000} min: `) +
          p.out.slice(-300) +
          p.err.slice(-300),
      );
      return null;
    }
    const m = /READY (\{.*\})/.exec(p.out);
    if (!m) p.why = `no READY line within ${READY_MS / 1000} s of holding the slot: `;
    return m ? JSON.parse(m[1]) : null;
  };
  return p;
}

// Keeps what a started process prints and whether it has ended; it is stopped at the end.
/**
 * @typedef {import('node:child_process').ChildProcessByStdio<null, import('node:stream').Readable, import('node:stream').Readable> & {
 *   out: string, err: string, why?: string, exited: { code: number | null, signal: NodeJS.Signals | null } | null,
 *   info: (name: string) => Promise<{ work: string, groups: number[], pid: number, watchdog: number } | null> }} Watched
 */

/** @returns {Watched} */
function watch(/** @type {Watched} */ p) {
  p.out = '';
  p.err = '';
  p.exited = null;
  p.stdout.on('data', (d) => {
    p.out += d.toString();
  });
  p.stderr.on('data', (d) => {
    p.err += d.toString();
  });
  p.on('exit', (code, signal) => {
    p.exited = { code, signal };
  });
  started.push(p);
  return p;
}

// A made-up small check: prints the lines the real one prints at the times it is given
// in ms (null: never), and ends after endAfter ms (null: it keeps running until stopped).
/** @param {number | null} slotAt @param {number | null} readyAt @param {number | null} [endAfter] */
function pretend(slotAt, readyAt, endAfter = null) {
  const code = `const at = (ms, f) => { if (ms !== null) setTimeout(f, ms); };
at(${slotAt}, () => console.log('SLOT held'));
at(${readyAt}, () => console.log('READY {"work":"x","groups":[],"pid":0,"watchdog":0}'));
at(${endAfter}, () => process.exit(0));
setTimeout(() => {}, 60000);`;
  return watch(/** @type {Watched} */ (spawn(process.execPath, ['-e', code], { stdio: ['ignore', 'pipe', 'pipe'] })));
}

try {
  // 0. The wait for READY starts at the SLOT line. Made-up small checks and a READY
  // budget of 1.5 s (the real one is 90 s): SLOT comes at 2.2 s, later than the
  // budget after the start, and READY 0.7 s after SLOT.
  {
    const budget = 1500;
    const late = await waitAfterSlot(pretend(2200, 2900), budget, 10000, 20);
    check(
      'the READY wait does not start before the SLOT line: READY came later than its budget after the start, within it after SLOT',
      late.state === 'ready' && late.slotMs >= budget && late.readyMs < budget,
      JSON.stringify(late),
    );
    const never = await waitAfterSlot(pretend(2200, null), budget, 10000, 20);
    check(
      'a READY that never comes fails after its budget counted from the SLOT line',
      never.state === 'no-ready' && never.slotMs >= budget && never.readyMs >= budget - 50,
      JSON.stringify(never),
    );
    const noSlot = await waitAfterSlot(pretend(null, null), budget, 2500, 20);
    check(
      'with no SLOT line the wait for a slot ends at its own limit, not at the READY budget',
      noSlot.state === 'no-slot' && noSlot.slotMs >= 2400 && noSlot.readyMs === 0,
      JSON.stringify(noSlot),
    );
    const gone = await waitAfterSlot(pretend(null, null, 300), budget, 10000, 20);
    check(
      'a check that ends before it holds a slot is reported as that',
      gone.state === 'ended' && gone.slotMs < 5000,
      JSON.stringify(gone),
    );
  }

  // 1. A check killed so that nothing of its own can run.
  const first = startCheck('hang');
  const a = await first.info('the first');
  check(
    'the first small check started Chrome',
    !!a && existsSync(a.work),
    (first.why || '') + first.out.slice(-300) + first.err.slice(-300),
  );
  if (!a) throw new Error('no READY line');
  const chromePid = a.groups[a.groups.length - 1];
  const chromeStart = processStart(chromePid);
  const registry = registryDir();
  check(
    'it wrote a record of itself in the registry',
    readdirSync(registry).some((n) => n.endsWith('.json') && n.includes(path.basename(a.work))),
    readdirSync(registry).join(','),
  );
  process.kill(a.watchdog, 'SIGKILL');
  process.kill(a.pid, 'SIGKILL');
  await waitFor(() => first.exited !== null, 10000);
  await sleep(4000);
  check('with the check and its watchdog killed, its Chrome is still running', aliveWith(chromePid, chromeStart));
  check('and its temporary folder is still there', existsSync(a.work));

  // 3. Invented look-alikes, made before the second check starts.
  const mk = (name, ageDays = 0) => {
    const d = path.join(sandbox, name);
    mkdirSync(path.join(d, 'chrome'), { recursive: true });
    writeFileSync(path.join(d, 'chrome', 'x'), 'x');
    if (ageDays) {
      const t = new Date(Date.now() - ageDays * 86400000);
      utimesSync(d, t, t);
    }
    return d;
  };
  // (a) a folder named like a check's and a process carrying a similar path, no record
  const lookFolder = mk('agent-monitor-check-look00');
  const lookProc = dummy(path.join(lookFolder, 'chrome'));
  // (b) a record whose runner is alive: its folder and its recorded process
  const liveFolder = mk('agent-monitor-check-live00');
  const liveRunner = dummy('runner');
  const liveChild = dummy(path.join(liveFolder, 'chrome'));
  await sleep(500);
  process.env.TMPDIR = sandbox;
  writeRecord({
    version: 1,
    runner: { pid: liveRunner.pid, start: processStart(liveRunner.pid) },
    work: liveFolder,
    extraDirs: [],
    watchdog: 0,
    children: [{ pid: liveChild.pid, pgid: liveChild.pid, start: processStart(liveChild.pid), needle: liveFolder + '/' }],
  });
  // (c) a record of a dead runner that names an unrelated process
  const deadFolder = mk('agent-monitor-check-dead00');
  const unrelated = dummy('an-unrelated-process', 'chrome');
  await sleep(500);
  writeRecord({
    version: 1,
    runner: { pid: 999999, start: 'Mon Jan 1 00:00:00 2001' },
    work: deadFolder,
    extraDirs: [],
    watchdog: 0,
    children: [{ pid: unrelated.pid, pgid: unrelated.pid, start: processStart(unrelated.pid), needle: deadFolder + '/' }],
  });
  // (d) old folders with no record: one with nothing in it, one with a process in it
  const oldEmpty = mk('agent-monitor-check-old111', 3);
  const oldBusy = mk('agent-monitor-check-old222', 3);
  const busyProc = dummy(path.join(oldBusy, 'chrome'));
  // (e) a young folder with no record (a check that has just made it)
  const young = mk('agent-monitor-check-new333');
  // (f) a folder that is not a check's, however old
  const other = mk('somebody-elses-folder', 3);
  await sleep(500);
  const unrelatedStart = processStart(unrelated.pid);

  // 2. The second check starts: its sweep does the work.
  const second = startCheck('normal');
  const b = await second.info('the second');
  check('the second small check started', !!b, (second.why || '') + second.out.slice(-300) + second.err.slice(-300));
  const swept = await waitFor(() => !aliveWith(chromePid, chromeStart) && !existsSync(a.work), 8000);
  check(
    "its start stopped the first one's Chrome and removed its folder, within a few seconds",
    swept,
    'chrome alive: ' + aliveWith(chromePid, chromeStart) + ', folder: ' + existsSync(a.work),
  );
  check(
    "no process with the first one's folder remains",
    carrying(a.work).length === 0,
    carrying(a.work)
      .map((r) => r.pid)
      .join(','),
  );
  check('its record is gone', !readdirSync(registry).some((n) => n.includes(path.basename(a.work))));
  check('it said what it swept', /check sweep: /.test(second.err), second.err.slice(0, 200));

  check('the folder of the record of a dead runner is removed', !existsSync(deadFolder));
  check('the unrelated process that record named is still running', aliveWith(unrelated.pid, unrelatedStart));
  check('an old folder with no record and nothing in it is removed', !existsSync(oldEmpty));
  check('an old folder with a process in it is kept', existsSync(oldBusy) && aliveWith(busyProc.pid, processStart(busyProc.pid)));
  check(
    "a folder named like a check's with a similar process and no record is kept",
    existsSync(lookFolder) && lookProc.exitCode === null && processStart(lookProc.pid) !== '',
  );
  check('a young folder with no record is kept', existsSync(young));
  check('a folder with another name is kept however old', existsSync(other));
  check(
    'a record whose runner is alive: its folder, its runner and its process are kept',
    existsSync(liveFolder) &&
      processStart(liveRunner.pid) !== '' &&
      processStart(liveChild.pid) !== '' &&
      readdirSync(registry).some((n) => n.includes('agent-monitor-check-live00')),
  );

  await waitFor(() => second.exited !== null, 30000);
  check(
    'the second check ended by itself and left nothing of its own',
    second.exited &&
      second.exited.code === 0 &&
      !existsSync(/** @type {NonNullable<typeof b>} */ (b).work) &&
      carrying(/** @type {NonNullable<typeof b>} */ (b).work).length === 0,
    JSON.stringify(second.exited),
  );
} catch (e) {
  check('the sweep check ran', false, (e && e.stack) || String(e));
} finally {
  for (const p of started) {
    try {
      process.kill(-p.pid, 'SIGKILL');
    } catch {
      /* gone */
    }
    try {
      process.kill(p.pid, 'SIGKILL');
    } catch {
      /* gone */
    }
  }
  await sleep(300);
  rmSync(sandbox, { recursive: true, force: true });
}

console.log(`\n${passes.length} passed, ${failures.length} failed`);
process.exit(failures.length ? 1 : 0);
