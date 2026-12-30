// Cleanup: whatever the way a check ends, no process it started and no
// temporary folder is left. A small check (lib/cleanup-child.mjs, which
// starts the program and Chrome through the harness) is run twelve ways:
// to its normal end, throwing, with an uncaught error, stopped with
// SIGTERM and SIGINT, killed with SIGKILL (nothing of its own can run: the
// harness's watchdog does the cleaning), detached for a long run and with
// its parent killed; and four times under the runner (run.mjs --script):
// the runner's timeout, and the runner stopped with SIGINT, SIGTERM and
// SIGKILL. Afterwards the check looks for any process whose command line
// holds the small check's temporary folder, any process in the process
// groups it reported, the small check itself, and the folder. (sweep.mjs
// proves what happens when the watchdog is gone too.)
//
// The small check takes a heavy-run slot like every check and prints SLOT
// once it holds it. The waits here start on that line: how long the machine
// keeps the slots from it is not what is checked (it is waited for, up to
// 30 minutes). Only the runner's timeout scenario switches the slots off for
// the small check, so that this scenario does not depend on the machine's slots
// (the runner's timeout counts from the SLOT line, which comes at once then).
//
//   node test/browser/cleanup.mjs [--chrome PATH]

import { spawn, execFileSync } from 'node:child_process';
import { existsSync, openSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { options, sleep } from './lib/harness.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const child = path.join(here, 'lib', 'cleanup-child.mjs');
const runner = path.join(here, 'run.mjs');
const opts = options();
const SLOT_WAIT_MS = 30 * 60 * 1000; // the most the small check may wait for a heavy-run slot
const TIMEOUT_RUN = 12; // seconds of the runner's timeout scenario
const READY_MS = 90000; // from the moment it holds the slot
const passes = [];
const failures = [];
const check = (name, ok, detail = '') => {
  (ok ? passes : failures).push(name);
  console.log((ok ? 'ok    ' : 'FAIL  ') + name + (ok || !detail ? '' : ' (' + detail + ')'));
};

// Processes (pid, process group, command line) matching a folder or groups.
function leftovers(work, groups) {
  const out = execFileSync('ps', ['-axo', 'pid=,pgid=,command='], { encoding: 'utf8' });
  const found = [];
  for (const line of out.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (!m) continue;
    if (Number(m[1]) === process.pid) continue;
    if (m[3].includes(work) || groups.includes(Number(m[2]))) found.push(`${m[1]} (group ${m[2]}) ${m[3].slice(0, 100)}`);
  }
  return found;
}

// The process group ps reports for a pid ('' when it is gone).
function pgidOf(pid) {
  try {
    return execFileSync('ps', ['-o', 'pgid=', '-p', String(pid)], { encoding: 'utf8' }).trim();
  } catch {
    return '';
  }
}

function startTheRun(ctx) {
  const { mode, detached, underRunner } = ctx;
  const chromeArgs = opts.chrome ? ['--chrome', opts.chrome] : [];
  const args = underRunner ? [runner, '--script', child, '--timeout', String(underRunner), ...chromeArgs] : [child, mode, ...chromeArgs];
  // The runner's own 12 s timeout counts from the SLOT line of the small check; with the slots off that line comes at once and the scenario waits for no slot.
  const runnerEnv = underRunner
    ? { AM_CLEANUP_MODE: mode, AM_NO_SERVER: '1', ...(underRunner === TIMEOUT_RUN ? { HEAVY_SLOTS_OFF: '1' } : {}) }
    : {};
  // detached: as the queue starts a run: a new session, no terminal, output to a file.
  const file = path.join(tmpdir(), 'am-cleanup-' + process.pid + '-' + Date.now() + '.log');
  const fd = detached ? openSync(file, 'w') : -1;
  const p = detached
    ? spawn(process.execPath, args, {
        detached: true,
        stdio: ['ignore', fd, fd],
        env: Object.assign({}, process.env, { AM_LINGER_MS: '20000' }),
      })
    : spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'inherit'], env: Object.assign({}, process.env, runnerEnv) });
  ctx.out = '';
  ctx.exited = /** @type {{ code: number | null, signal: NodeJS.Signals | null } | null} */ (null);
  p.on('exit', (code, signal) => {
    ctx.exited = { code, signal };
  });
  if (!detached)
    /** @type {import('node:stream').Readable} */ (p.stdout).on('data', (d) => {
      ctx.out += d.toString();
    });
  const reader = detached
    ? setInterval(() => {
        try {
          ctx.out = readFileSync(file, 'utf8');
        } catch {
          /* removed at the end */
        }
      }, 200)
    : null;
  const waitFor = async (cond, ms) => {
    const until = Date.now() + ms;
    while (Date.now() < until && !cond()) await sleep(100);
    return cond();
  };
  Object.assign(ctx, { file, p, reader, waitFor });
}

async function holdingASlot(ctx) {
  const { name, detached, file, p, reader, waitFor } = ctx;
  await waitFor(() => /^SLOT /m.test(ctx.out) || ctx.exited !== null, SLOT_WAIT_MS);
  if (!/^SLOT /m.test(ctx.out)) {
    check(
      `${name}: the small check held a heavy-run slot`,
      false,
      (ctx.exited ? 'it ended before it held one: ' : `still waiting for a heavy-run slot after ${SLOT_WAIT_MS / 60000} min: `) +
        ctx.out.slice(-300),
    );
    if (!ctx.exited) p.kill('SIGKILL');
    if (reader) clearInterval(reader);
    if (detached) rmSync(file, { force: true });
    return false;
  }
  return true;
}

async function theSmallCheckStarted(ctx) {
  const { name, p, waitFor } = ctx;
  const ready = await waitFor(() => /READY (\{.*\})/.test(ctx.out), READY_MS);
  const info = ready ? JSON.parse(/** @type {RegExpExecArray} */ (/READY (\{.*\})/.exec(ctx.out))[1]) : null;
  check(
    `${name}: the small check started a server and Chrome`,
    !!info && existsSync(info.work),
    ready ? '' : `no READY line within ${READY_MS / 1000} s of holding the slot: ` + ctx.out.slice(-300),
  );
  if (!info) {
    p.kill('SIGKILL');
    return false;
  }
  Object.assign(ctx, { info });
  return true;
}

function seenByTheSearch(ctx) {
  const { name, info } = ctx;
  const before = leftovers(info.work, info.groups);
  check(`${name}: they are visible to the search`, before.length >= 2, before.length + ' found');
  const own = info.groups.map(pgidOf);
  check(
    `${name}: the server and Chrome each lead a process group of their own, not the small check's`,
    own.every((g, i) => g === String(info.groups[i])) && own.every((g) => g !== pgidOf(info.pid)),
    own.join(',') + ' vs ' + pgidOf(info.pid),
  );
}

async function itsEnd(ctx) {
  const { name, end, detached, p, waitFor, info } = ctx;
  await end(p, info);
  if (detached) {
    await sleep(8000);
    check(
      `${name}: still running well past the first timers (grace, polls), not stopped by anything`,
      ctx.exited === null,
      JSON.stringify(ctx.exited),
    );
  }
  await waitFor(() => ctx.exited !== null, 30000);
  check(`${name}: the small check ended`, ctx.exited !== null, 'still running');
  if (detached) check(`${name}: it ended by itself with exit 0`, ctx.exited && ctx.exited.code === 0, JSON.stringify(ctx.exited));
}

// The harness may take up to 5 s per stage, the watchdog 1 s + 5 s.
async function nothingLeft(ctx) {
  const { name, detached, underRunner, file, p, reader, waitFor, info } = ctx;
  await waitFor(() => leftovers(info.work, info.groups).length === 0 && !existsSync(info.work), 20000);
  const left = leftovers(info.work, info.groups);
  check(`${name}: no process of it remains`, left.length === 0, left.join('; '));
  if (underRunner)
    check(`${name}: the small check itself is gone too`, await waitFor(() => pgidOf(info.pid) === '', 5000), 'pid ' + info.pid);
  check(`${name}: its temporary folder (with Chrome's profile) is removed`, !existsSync(info.work), info.work);
  if (ctx.exited === null) p.kill('SIGKILL');
  if (reader) clearInterval(reader);
  if (detached) rmSync(file, { force: true });
}

// underRunner: run.mjs starts the small check, with that timeout in seconds.
async function scenario(name, mode, end, detached = false, underRunner = 0) {
  const ctx = { name, mode, end, detached, underRunner };
  startTheRun(ctx);
  if (!(await holdingASlot(ctx))) return;
  if (!(await theSmallCheckStarted(ctx))) return;
  seenByTheSearch(ctx);
  await itsEnd(ctx);
  await nothingLeft(ctx);
}

await scenario('normal end', 'normal', async () => {});
await scenario('failure (throws)', 'throw', async () => {});
await scenario('uncaught error', 'uncaught', async () => {});
await scenario('SIGTERM', 'hang', async (p) => {
  p.kill('SIGTERM');
});
await scenario('SIGINT', 'hang', async (p) => {
  p.kill('SIGINT');
});
await scenario('SIGKILL of the check itself', 'hang', async (p) => {
  p.kill('SIGKILL');
});
await scenario('detached in a new session, no terminal, running long', 'linger', async () => {}, true);
await scenario('parent killed', 'parent', async (p) => {
  p.kill('SIGKILL');
});

await scenario('runner: timeout', 'hang', async () => {}, false, TIMEOUT_RUN);
await scenario(
  'runner: SIGINT',
  'hang',
  async (p) => {
    p.kill('SIGINT');
  },
  false,
  600,
);
await scenario(
  'runner: SIGTERM',
  'hang',
  async (p) => {
    p.kill('SIGTERM');
  },
  false,
  600,
);
await scenario(
  'runner: SIGKILL',
  'hang',
  async (p) => {
    p.kill('SIGKILL');
  },
  false,
  600,
);

console.log(`\n${passes.length} passed, ${failures.length} failed`);
process.exit(failures.length ? 1 : 0);
