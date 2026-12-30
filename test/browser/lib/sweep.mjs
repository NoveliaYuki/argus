// What a check leaves behind when it cannot clean up after itself (it was
// killed with SIGKILL, and its watchdog with it), and what finds it again.
//
// Every script that starts a server or Chrome (the Guard of harness.mjs)
// keeps a small record of it in a registry folder: who runs it (pid and
// start time), its temporary folder and, for each process it started, the
// pid, the process group, the start time and a piece of the command line
// that has to be there. The record is rewritten whenever that changes and
// removed when the script ends. Two things use it:
//
//   - the watchdog (lib/watchdog.mjs), a detached process that waits for
//     the runner to end and then sweeps its record;
//   - the start of every later check, which sweeps the records of runners
//     that are gone (sweepStale).
//
// Sweeping a record only ever touches what the record names. A process is
// stopped only when its pid still has the recorded start time (a pid that
// was handed on to somebody else has another one) and its command line
// still carries the folder of that record (or, for a program that does not
// run from the folder, the recorded command), or when it carries the folder
// in its command line, which only what the check itself started does.
// Nothing is found by name or by a pattern over the machine. A record whose
// runner is alive is left alone, so two checks at once never touch each
// other. A folder named like a check's folder (agent-monitor-check-XXXXXX)
// that has no record is removed only when it is older than a day, belongs to
// this user and no process carries its path.

import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, writeFileSync, renameSync, rmSync, statSync } from 'node:fs';
import { tmpdir, platform } from 'node:os';
import path from 'node:path';

export const POSIX = platform() !== 'win32';
const DAY_MS = 24 * 3600 * 1000;
const SWEEP_GRACE_MS = 3000;

/**
 * One folder for all records. AM_CHECK_REGISTRY moves it (the test of the sweep
 * gives it one of its own).
 * @returns {string}
 */
export const registryDir = () => process.env.AM_CHECK_REGISTRY || path.join(tmpdir(), 'am-check-registry');
/**
 * Where a run's record is kept.
 * @param {CheckRecord} rec
 * @returns {string}
 */
export const recordFile = (rec) => path.join(registryDir(), rec.runner.pid + '-' + path.basename(rec.work) + '.json');

/**
 * Blocks the thread.
 * @param {number} ms
 */
function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

// ps prints start times in the zone of its caller. A check may set a TZ of its own,
// and the others must still know its processes by the time in its record.
function psEnv() {
  const env = { ...process.env };
  delete env.TZ;
  return env;
}

/**
 * Asks ps when a process started.
 * @param {any} pid anything but a positive integer finds nothing
 * @returns {string} as ps prints it, '' when there is no such process
 */
export function processStart(pid) {
  if (!POSIX || !Number.isInteger(pid) || pid <= 0) return '';
  try {
    return execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      env: psEnv(),
    })
      .trim()
      .replace(/\s+/g, ' ');
  } catch {
    return '';
  }
}

/**
 * Lists every process.
 * @returns {{ pid: number, pgid: number, start: string, command: string }[]}
 */
export function psRows() {
  let out;
  try {
    out = execFileSync('ps', ['-axo', 'pid=,pgid=,lstart=,command='], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: psEnv() });
  } catch {
    return [];
  }
  const rows = [];
  for (const line of out.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\w{3}\s+\w{3}\s+\d+\s+[\d:]+\s+\d{4})\s+(.*)$/.exec(line);
    if (m) rows.push({ pid: Number(m[1]), pgid: Number(m[2]), start: m[3].trim().replace(/\s+/g, ' '), command: m[4] });
  }
  return rows;
}

/**
 * Says whether a record's runner is the process it was.
 * @param {CheckRecord} rec
 * @returns {boolean}
 */
export function runnerAlive(rec) {
  const s = processStart(rec.runner && rec.runner.pid);
  return s !== '' && s === rec.runner.start;
}

/**
 * What a running check writes down of itself.
 * @typedef {object} CheckRecord
 * @property {number} version
 * @property {{ pid: number, start: string }} runner
 * @property {string} work
 * @property {string[]} extraDirs
 * @property {number} watchdog
 * @property {{ pid: number, pgid: number, start: string, needle: string }[]} children
 */

/**
 * Writes a record whole: a reader never sees half of one.
 * @param {any} rec a CheckRecord
 */
export function writeRecord(rec) {
  mkdirSync(registryDir(), { recursive: true, mode: 0o700 });
  const file = recordFile(rec);
  const tmp = file + '.' + process.pid + '.tmp';
  writeFileSync(tmp, JSON.stringify(rec));
  renameSync(tmp, file);
}

/**
 * Deletes a run's record; one that cannot be deleted stays.
 * @param {CheckRecord} rec
 */
export function removeRecord(rec) {
  try {
    rmSync(recordFile(rec), { force: true });
  } catch {
    /* best effort */
  }
}

function readRecord(file) {
  try {
    const rec = JSON.parse(readFileSync(file, 'utf8'));
    if (
      rec &&
      rec.version === 1 &&
      rec.runner &&
      Number.isInteger(rec.runner.pid) &&
      typeof rec.runner.start === 'string' &&
      typeof rec.work === 'string'
    )
      return rec;
  } catch {
    /* unreadable */
  }
  return null;
}

// A folder a record may name for removal: directly inside the temporary
// folder (or the one the registry lives in), never the folder itself.
function removable(dir) {
  if (typeof dir !== 'string' || !dir) return false;
  const d = path.resolve(dir);
  const parents = new Set([path.resolve(tmpdir()), path.dirname(path.resolve(registryDir()))]);
  return parents.has(path.dirname(d)) && path.basename(d).length >= 4;
}

const inside = (command, work) => command.includes(work + '/');

// A process id that names another process than this one and the first of all.
const another = (pid) => Number.isInteger(pid) && pid > 1 && pid !== process.pid;

function signal(pid, sig, group) {
  if (!another(pid)) return;
  try {
    process.kill(group ? -pid : pid, sig);
  } catch {
    /* gone */
  }
}

// The processes of a record that are still there and still its own.
function victimsOf(rec, rows) {
  const work = path.resolve(rec.work);
  const out = new Map();
  for (const r of rows) {
    if (r.pid <= 1 || r.pid === process.pid) continue;
    if (inside(r.command, work)) out.set(r.pid, { row: r, leader: false });
  }
  for (const c of rec.children || []) {
    const r = ownRow(c, rows, work);
    // The group it leads is its own (it was started in a group of its own).
    if (r) out.set(r.pid, { row: r, leader: c.pgid === c.pid && r.pgid === c.pid });
  }
  return out;
}

// A recorded child's row, while it is still that process and still ours.
function ownRow(c, rows, work) {
  if (!c || !another(c.pid)) return undefined;
  const r = rows.find((x) => x.pid === c.pid);
  if (!r || r.start !== c.start) return undefined; // gone, or the pid belongs to somebody else now
  return inside(r.command, work) || (c.needle && r.command.includes(c.needle)) ? r : undefined;
}

// SIGTERM, then SIGKILL after graceMs; those that are gone leave the map.
function stopVictims(victims, graceMs) {
  const send = (sig) => {
    for (const [pid, v] of victims) signal(pid, sig, v.leader);
  };
  const still = () => {
    const rows = psRows();
    for (const [pid, v] of [...victims]) {
      const r = rows.find((x) => x.pid === pid);
      if (!r || r.start !== v.row.start) victims.delete(pid);
    }
    return victims.size;
  };
  send('SIGTERM');
  for (let t = 0; t < graceMs && still(); t += 100) sleepSync(100);
  if (victims.size) {
    send('SIGKILL');
    for (let t = 0; t < 2000 && still(); t += 100) sleepSync(100);
  }
}

function removeTree(dir) {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    return true;
  } catch {
    return false; // best effort
  }
}

/**
 * Stops what a record names (SIGTERM, SIGKILL after graceMs), then removes its
 * folders and the record. Synchronous.
 * @param {CheckRecord} rec
 * @param {{ graceMs?: number }} [options]
 * @returns {{ stopped: number, removed: number }} processes stopped, folders removed
 */
export function sweepRecord(rec, { graceMs = SWEEP_GRACE_MS } = {}) {
  const res = { stopped: 0, removed: 0 };
  if (!POSIX) return res;
  const victims = victimsOf(rec, psRows());
  res.stopped = victims.size;
  stopVictims(victims, graceMs);
  if (victims.size) return res; // could not stop: the folder and the record stay for the next sweep
  for (const d of [rec.work, ...(rec.extraDirs || [])]) {
    if (removable(d) && removeTree(d)) res.removed++;
  }
  removeRecord(rec);
  return res;
}

/**
 * Kills at once, without waiting, every process whose command line carries the
 * folder: the last step of a check's own end.
 * @param {string} work
 */
export function killWork(work) {
  if (!POSIX) return;
  const w = path.resolve(work);
  for (const r of psRows()) if (r.pid > 1 && r.pid !== process.pid && inside(r.command, w)) signal(r.pid, 'SIGKILL', false);
}

function recordNames() {
  try {
    return readdirSync(registryDir()).filter((n) => n.endsWith('.json'));
  } catch {
    return []; // no registry yet
  }
}

// Not a record we can read: kept a day (it may be half written), then dropped.
function dropUnreadable(file) {
  try {
    if (Date.now() - statSync(file).mtimeMs > DAY_MS) rmSync(file, { force: true });
  } catch {
    /* gone */
  }
}

// Sweeps the records of runners that are gone, counting into `done`; returns
// the folders of those still alive.
function sweepRecords(done, graceMs) {
  const live = new Set();
  for (const n of recordNames()) {
    const file = path.join(registryDir(), n);
    const rec = readRecord(file);
    if (!rec) dropUnreadable(file);
    else if (rec.runner.pid === process.pid || runnerAlive(rec)) live.add(path.resolve(rec.work));
    else {
      const r = sweepRecord(rec, { graceMs });
      done.records++;
      done.stopped += r.stopped;
      done.removed += r.removed;
    }
  }
  return live;
}

// A day old and ours.
function leftBehind(dir, now, uid) {
  let st;
  try {
    st = statSync(dir);
  } catch {
    return false;
  }
  return st.isDirectory() && (uid < 0 || st.uid === uid) && now - st.mtimeMs >= DAY_MS;
}

// Folders with a check's name and no record: a day old, ours, and nothing runs in them.
function sweepFolders(done, live) {
  const now = Date.now();
  const uid = typeof process.getuid === 'function' ? process.getuid() : -1;
  /** @type {ReturnType<typeof psRows> | null} */
  let rows = null;
  for (const n of readdirSync(tmpdir())) {
    if (!/^agent-monitor-check-[A-Za-z0-9]{6}$/.test(n)) continue;
    const dir = path.join(tmpdir(), n);
    if (live.has(path.resolve(dir)) || !leftBehind(dir, now, uid)) continue;
    rows = rows || psRows();
    if (rows.some((r) => inside(r.command, dir) || r.command.endsWith(dir))) continue;
    if (removeTree(dir)) done.folders++;
  }
}

/**
 * The start of a check: sweeps what runners that are gone left behind. Never
 * throws.
 * @param {{ graceMs?: number, log?: boolean }} [options]
 * @returns {{ records: number, stopped: number, removed: number, folders: number }} what it did
 */
export function sweepStale({ graceMs = SWEEP_GRACE_MS, log = true } = {}) {
  const done = { records: 0, stopped: 0, removed: 0, folders: 0 };
  if (!POSIX) return done;
  try {
    sweepFolders(done, sweepRecords(done, graceMs));
  } catch {
    /* a sweep must never stop a check from starting */
  }
  if (log && (done.records || done.folders)) {
    console.error(
      `check sweep: ${done.records} earlier run(s) that ended without cleaning up: ${done.stopped} process(es) stopped, ${done.removed + done.folders} folder(s) removed`,
    );
  }
  return done;
}
