// The machine-wide limit of heavy runs (browser checks, full test suites); other tools may share it by locking the same
// files: a folder of lock files, `limit` (a number, default 6, read at every try) and
// slot-1 ... slot-<limit>. A slot is held with an exclusive non-blocking flock(2) on its file, for as long as the holder lives.
// Node cannot flock, so a tiny child does: /usr/bin/lockf -k -t 0 slot-N sh -c '...; read _' holds the lock until its stdin
// closes, and the pipe closes when this process ends in ANY way (exit, crash, signal, SIGKILL): a dead run frees its slot
// at once, nothing stale is left. HEAVY_SLOTS_OFF=1 disables the limit; HEAVY_SLOTS_DIR moves the folder (tests);
// HEAVY_SLOTS_POLL (seconds) changes the 2 s retry (tests). Windows has no lockf: there the limit is not enforced.
//
// The rules a taker follows (every tool that takes slots of the same folder follows the same ones):
// - The limit in force is the `limit` file, lowered to SAVER_CAP while the battery saver is effective: `effective` is
//   "saver" in mode.json of the queue folder (SUITES_DIR, docs/SUITES.md); without that variable there is no saver.
//   Holders above a lowered limit are never stopped, they count, and a new run waits until fewer than the limit are left.
// - A run may name the task it serves (HEAVY_SLOTS_CARD, shaped like TASK-12); the slot file then carries it as "card".
// - A priority reserve: <slots>/code-red.json is {"version", "open": [task ids], "heavy_slots": n, "updated"}. While `open`
//   lists a task, `heavy_slots` of the normal limit are kept for runs serving a listed task and the other runs share the
//   rest (see caps()). A holder counts as priority work only while its task id is in `open`. A missing, unreadable or
//   malformed file, or an empty `open`, means no reserve. The reserve only decides who is admitted to a free slot: a
//   holder is never stopped or paused.
// - Counting and taking happen under an exclusive flock on <slots>/.take.lock, so two takers cannot both pass a cap.

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import path from 'node:path';

const DEFAULT_LIMIT = 6;
const SAVER_CAP = 2;
const LOCKF = '/usr/bin/lockf';
const TAKE_WAIT = 60; // seconds a taker waits for .take.lock; then it takes nothing this round and asks again at its next poll
const TASK_ID = /^[A-Z]+-[0-9]+$/;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Where the lock files are.
 * @returns {string}
 */
const slotsDir = () => process.env.HEAVY_SLOTS_DIR || path.join(homedir(), 'Library', 'Application Support', 'heavy-slots');
/**
 * Says whether the limit is off, by the environment or for want of lockf.
 * @returns {boolean}
 */
export const disabled = () => process.env.HEAVY_SLOTS_OFF === '1' || platform() === 'win32' || !existsSync(LOCKF);

/**
 * Reads the `limit` file: "3" is 3, "0" or "-2" is 1, and anything that is not
 * a whole number, or no file, is DEFAULT_LIMIT.
 * @returns {number}
 */
function fileLimit() {
  try {
    const text = readFileSync(path.join(slotsDir(), 'limit'), 'utf8').trim();
    return /^[+-]?\d+$/.test(text) ? Math.max(1, parseInt(text, 10)) : DEFAULT_LIMIT;
  } catch {
    return DEFAULT_LIMIT;
  }
}

/**
 * True while the battery saver is effective: mode.json of the queue folder
 * SUITES_DIR says so.
 * @returns {boolean}
 */
function saverEffective() {
  const dir = process.env.SUITES_DIR;
  if (!dir) return false;
  try {
    const home = dir === '~' || dir.startsWith('~/') ? path.join(homedir(), dir.slice(1)) : dir;
    return JSON.parse(readFileSync(path.join(home, 'mode.json'), 'utf8')).effective === 'saver';
  } catch {
    return false;
  }
}

/**
 * The limit in force now: the `limit` file, lowered to the saver's cap while the
 * saver is effective.
 * @returns {number}
 */
export function limit() {
  return saverEffective() ? Math.min(fileLimit(), SAVER_CAP) : fileLimit();
}

/**
 * The priority reserve's two caps. The other runs always keep at least one slot:
 * max(1, limit - ceil(limit * min(reserved, full) / full)).
 * @param {number} lim the limit in force
 * @param {number} full the normal limit
 * @param {any} reserved anything but an integer gives no reserve
 * @returns {number[] | null} [cap of priority runs, cap of the others], or null when
 *   there is no reserve (reserved <= 0, a limit below 2 cannot be shared, full < 1)
 */
export function caps(lim, full, reserved) {
  if (![lim, full, reserved].every(Number.isInteger)) return null;
  if (reserved <= 0 || lim < 2 || full < 1) return null;
  const others = Math.max(1, lim - Math.ceil((lim * Math.min(reserved, full)) / full));
  return [lim - others, others];
}

/**
 * Reads <slots>/code-red.json (see the header).
 * @returns {{ open: string[], reserved: number } | null} null when there is none
 */
function readReserve() {
  try {
    const doc = JSON.parse(readFileSync(path.join(slotsDir(), 'code-red.json'), 'utf8'));
    if (!doc || !Array.isArray(doc.open) || !Number.isInteger(doc.heavy_slots)) return null;
    const open = doc.open.filter((id) => typeof id === 'string');
    return open.length ? { open, reserved: doc.heavy_slots } : null;
  } catch {
    return null;
  }
}

/**
 * The task a run serves: HEAVY_SLOTS_CARD when it has the shape of a task id.
 * @returns {string | null | undefined}
 */
const envTask = () => (TASK_ID.test(process.env.HEAVY_SLOTS_CARD || '') ? process.env.HEAVY_SLOTS_CARD : null);

function ensure() {
  const d = slotsDir();
  mkdirSync(d, { recursive: true });
  try {
    writeFileSync(path.join(d, 'limit'), DEFAULT_LIMIT + '\n', { flag: 'wx' });
  } catch {
    /* there already */
  }
  return d;
}

// Every slot that exists or may exist: 1 .. the highest of the limit file and the slot files on disk.
function slotNumbers() {
  let top = fileLimit();
  try {
    for (const f of readdirSync(slotsDir())) {
      const m = /^slot-(\d+)$/.exec(f);
      if (m) top = Math.max(top, parseInt(m[1], 10));
    }
  } catch {
    /* no folder yet */
  }
  return Array.from({ length: top }, (_, i) => i + 1);
}

// Starts a child that holds an exclusive flock on `file` (kept, never removed) while `cmd` runs, and resolves with
// { child, code }: code is null once it says it holds the lock (`held`), else the exit code of lockf (75: held by another).
function lockChild(file, wait, cmd, env = {}) {
  return new Promise((resolve) => {
    const child = spawn(LOCKF, ['-k', '-t', String(wait), file, '/bin/sh', '-c', cmd], {
      detached: true,
      stdio: ['pipe', 'pipe', 'ignore'],
      env: { PATH: process.env.PATH, ...env },
    });
    let done = false;
    const end = (v) => {
      if (!done) {
        done = true;
        resolve(v);
      }
    };
    child.stdout.on('data', (d) => {
      if (String(d).includes('held')) end({ child, code: null });
    });
    child.on('close', (code) => end({ child: null, code: code ?? 1 }));
    child.on('error', () => end({ child: null, code: 1 }));
  });
}

// Tries slot n once: resolves with the holder child, or null when it is held by somebody else.
async function tryLock(n, info) {
  const file = path.join(slotsDir(), 'slot-' + n);
  const { child } = await lockChild(file, 0, 'printf "%s\\n" "$HS_INFO" > "$HS_FILE"; echo held; read _', {
    HS_INFO: JSON.stringify(info),
    HS_FILE: file,
  });
  return child;
}

// null when slot n is free, else what its holder wrote ({} when unreadable). The text of a slot nobody holds does not count.
async function holder(n) {
  const file = path.join(slotsDir(), 'slot-' + n);
  const { code } = await new Promise((resolve) => {
    const p = spawn(LOCKF, ['-k', '-t', '0', file, '/usr/bin/true'], { stdio: 'ignore', env: { PATH: process.env.PATH } });
    p.on('close', (c) => resolve({ code: c ?? 1 }));
    p.on('error', () => resolve({ code: 1 }));
  });
  if (code !== 75) return null;
  try {
    const doc = JSON.parse(readFileSync(file, 'utf8').trim() || '{}');
    return doc && typeof doc === 'object' && !Array.isArray(doc) ? doc : {};
  } catch {
    return {};
  }
}

// Holds <slots>/.take.lock while fn runs: resolves with fn's result, or with `refused` when the lock did not come free
// within TAKE_WAIT seconds (nothing is counted or taken then: a take without the lock could pass a cap). Only when the
// lock file cannot be used at all (no slot file could be written either) does fn run without it.
async function underTakeLock(fn, refused) {
  const { child, code } = await lockChild(path.join(slotsDir(), '.take.lock'), TAKE_WAIT, 'echo held; read _');
  if (!child && code === 75) return refused;
  try {
    return await fn();
  } finally {
    try {
      child && child.stdin.end();
    } catch {
      /* gone */
    }
  }
}

// One try under the take lock: { child, n } when taken, else { blocked } with the reserve that stopped it (or null).
function attempt(info, task) {
  return underTakeLock(
    async () => {
      const lim = limit();
      const rows = await Promise.all(slotNumbers().map(async (n) => [n, await holder(n)]));
      const held = rows.filter(([, h]) => h !== null);
      const above = held.filter(([n]) => n > lim).length;
      const snapshot = readReserve();
      const cp = snapshot && caps(lim, fileLimit(), snapshot.reserved);
      if (cp) {
        const priority = (id) => typeof id === 'string' && snapshot.open.includes(id);
        const used = { priority: held.filter(([, h]) => priority(h.card)).length };
        used.other = held.length - used.priority;
        const mine = priority(task) ? 'priority' : 'other';
        const cap = mine === 'priority' ? cp[0] : cp[1];
        if (used[mine] >= cap) {
          // Only when the total would still allow a run is it the reserve that blocks.
          return { blocked: held.length < lim ? { mine, used: used[mine], cap } : null };
        }
      }
      for (let n = 1; n <= lim - above; n++) {
        const child = await tryLock(n, info);
        if (child) return { child, n };
      }
      return { blocked: null };
    },
    { blocked: null },
  );
}

// Only a well-shaped id is written into the slot file or counted as priority work.
const taskId = (id) => (typeof id === 'string' && TASK_ID.test(id) ? id : null);

// What the slot file says of the run that holds it.
function slotInfo(label, task) {
  const info = {
    pid: process.pid,
    command: label || process.argv.slice(1).join(' ').slice(0, 200),
    since: new Date().toISOString().slice(0, 19) + 'Z',
  };
  if (task) info.card = task;
  return info;
}

// The taken slot n; release() closes the holder's pipe.
function slotHeld(child, n, waited) {
  child.unref();
  child.stdout.destroy();
  child.stdin.unref && child.stdin.unref();
  return {
    n,
    waited,
    release() {
      try {
        child.stdin.end();
      } catch {
        /* gone */
      }
    },
  };
}

function waitingLine(blocked) {
  if (blocked) return `waiting for a heavy-run slot (priority reserve: ${blocked.used} of ${blocked.cap} for ${blocked.mine} runs in use)`;
  return `waiting for a heavy-run slot (${limit()} in use)` + (saverEffective() ? ' (battery saver)' : '');
}

/**
 * Waits for a free slot.
 * @param {string} label what runs, written into the slot file
 * @param {(line: string) => void} [say] gets the waiting line once
 * @param {object} [options]
 * @param {string | null} [options.task] the task this run serves (default HEAVY_SLOTS_CARD), written into the slot file
 * @returns {Promise<{ n: number, waited: number, release: () => void }>} waited is in ms
 */
export async function acquireSlot(label, say = (s) => console.log(s), { task = envTask() } = {}) {
  if (disabled()) return { n: 0, waited: 0, release() {} };
  ensure();
  const poll = Number(process.env.HEAVY_SLOTS_POLL || 2) * 1000;
  const card = taskId(task);
  const info = slotInfo(label, card);
  const t0 = Date.now();
  let said = false;
  for (;;) {
    const { child, n, blocked } = await attempt(info, card);
    if (child) return slotHeld(child, n, Date.now() - t0);
    if (!said) {
      said = true;
      say(waitingLine(blocked));
    }
    await sleep(poll);
  }
}
