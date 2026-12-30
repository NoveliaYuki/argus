// The machine-wide limit of heavy runs (lib/heavyslot.mjs): seven checks started together never hold more than
// six slots at once, the seventh waits and says so once, a killed holder frees its slot at once, the limit file is
// read at every try and HEAVY_SLOTS_OFF=1 switches the limit off. Then the rules shared with the other takers of the
// folder: the priority reserve held (other runs wait at their share while the reserved slots stay free for priority
// runs), released (the other runs take the slots again), the other runs keeping their share, holders never stopped,
// a missing or malformed code-red.json meaning no reserve, the battery saver's cap, and the task id written into the
// slot file. Runs against slot folders of its own, invented in a temporary folder, never the machine's (no Chrome).
//
//   node test/browser/heavyslots.mjs

import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Harness, sleep } from './lib/harness.mjs';
import { caps } from './lib/heavyslot.mjs';

const child = path.join(path.dirname(fileURLToPath(import.meta.url)), 'lib', 'heavyslot-child.mjs');

// The slot this script itself takes (Harness.main) comes from a folder of its own too, and nothing of the caller's
// environment (a task id, a battery saver) reaches the runs below.
const own = mkdtempSync(path.join(tmpdir(), 'amhs-own-'));
process.env.HEAVY_SLOTS_DIR = own;
delete process.env.HEAVY_SLOTS_CARD;
delete process.env.SUITES_DIR;
process.on('exit', () => rmSync(own, { recursive: true, force: true }));

function theTakers(ctx) {
  const { h } = ctx;
  const root = h.tempDir('amhs-');
  const marks = path.join(root, 'marks');
  mkdirSync(marks);
  let seq = 0;
  const start = (env = {}, holdMs = 1500) => {
    const dir = path.join(root, 'slots' + (env.dir || ''));
    const p = /** @type {Run} */ (
      spawn(process.execPath, [child], {
        stdio: ['ignore', 'pipe', 'inherit'],
        env: { ...process.env, HEAVY_SLOTS_DIR: dir, HEAVY_SLOTS_POLL: '0.1', HOLD_MARKS: marks, HOLD_MS: String(holdMs), ...env.vars },
      })
    );
    p.lines = [];
    p.name = 'c' + ++seq;
    p.stdout.on('data', (d) => p.lines.push(...String(d).split('\n').filter(Boolean)));
    p.ended = new Promise((r) => p.on('close', r));
    return p;
  };
  const holders = () => readdirSync(marks).length;
  const until = async (f, ms = 15000) => {
    const t = Date.now();
    while (!f() && Date.now() - t < ms) await sleep(30);
    return f();
  };
  Object.assign(ctx, { root, marks, start, holders, until });
}

async function sevenAtOnce(ctx) {
  const { h, start, holders } = ctx;
  let max = 0;
  const sampler = setInterval(() => {
    max = Math.max(max, holders());
  }, 20);
  const seven = Array.from({ length: 7 }, () => start());
  await Promise.all(seven.map((p) => p.ended));
  clearInterval(sampler);
  const said = seven.map((p) => p.lines.filter((l) => l.startsWith('SAID')).length);
  h.check('seven parallel runs never exceed 6 holders', max <= 6 && max === 6, `most at once: ${max}`);
  h.check(
    'every one of the seven ran to its end',
    seven.every((p) => p.lines.some((l) => l.startsWith('GOT'))),
  );
  h.check(
    'exactly one waited, and said "waiting for a heavy-run slot (6 in use)" once',
    said.filter((n) => n === 1).length === 1 &&
      said.every((n) => n <= 1) &&
      seven.some((p) => p.lines.includes('SAID waiting for a heavy-run slot (6 in use)')),
    JSON.stringify(said),
  );
}

async function aKilledHolder(ctx) {
  const { h, start, holders, until } = ctx;
  const hold = Array.from({ length: 6 }, () => start({ dir: '-kill' }, 60000));
  await until(() => holders() === 6);
  const extra = start({ dir: '-kill' }, 500);
  await sleep(600);
  h.check('the seventh waits while six hold', !extra.lines.some((l) => l.startsWith('GOT')) && holders() === 6);
  hold[0].kill('SIGKILL');
  h.check(
    'a SIGKILLed holder frees its slot and the waiting one takes it',
    await until(() => extra.lines.some((l) => l.startsWith('GOT'))),
  );
  hold.slice(1).forEach((p) => p.kill('SIGKILL'));
  await Promise.all([...hold, extra].map((p) => p.ended));
}

async function theLimitFile(ctx) {
  const { h, root, start, until } = ctx;
  const dirLimit = path.join(root, 'slots-limit');
  mkdirSync(dirLimit, { recursive: true });
  writeFileSync(path.join(dirLimit, 'limit'), '1\n');
  const first = start({ dir: '-limit' }, 60000);
  await until(() => first.lines.some((l) => l.startsWith('GOT')));
  const second = start({ dir: '-limit' }, 300);
  await sleep(500);
  h.check('with limit 1 the second waits', !second.lines.some((l) => l.startsWith('GOT')));
  writeFileSync(path.join(dirLimit, 'limit'), '2\n');
  h.check('raising the limit file lets it in without a restart', await until(() => second.lines.some((l) => l.startsWith('GOT'))));
  first.kill('SIGKILL');
  await Promise.all([first.ended, second.ended]);
}

async function theOffSwitch(ctx) {
  const { h, marks, start, holders } = ctx;
  for (const f of readdirSync(marks)) rmSync(path.join(marks, f), { force: true }); // marks of the killed ones
  const off = Array.from({ length: 7 }, () => start({ dir: '-off', vars: { HEAVY_SLOTS_OFF: '1' } }, 800));
  let maxOff = 0;
  const s2 = setInterval(() => {
    maxOff = Math.max(maxOff, holders());
  }, 20);
  await Promise.all(off.map((p) => p.ended));
  clearInterval(s2);
  h.check('HEAVY_SLOTS_OFF=1 lets all seven run at once', maxOff === 7, `most at once: ${maxOff}`);
}

// The rules shared with the other takers of the folder (header of lib/heavyslot.mjs).
function theSharedRules(ctx) {
  const { root } = ctx;
  const got = (p) => p.lines.some((l) => l.startsWith('GOT'));
  const said1 = (p, text) => p.lines.includes('SAID ' + text);
  const stop = async (...ps) => {
    const all = ps.flat();
    all.forEach((p) => p.kill('SIGKILL'));
    await Promise.all(all.map((p) => p.ended));
  };
  const folder = (name, limitValue = 6) => {
    const dir = path.join(root, 'slots-' + name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'limit'), limitValue + '\n');
    return dir;
  };
  const reserve = (name, open, heavy = 4) =>
    writeFileSync(
      path.join(root, 'slots-' + name, 'code-red.json'),
      JSON.stringify({ version: 1, open, heavy_slots: heavy, updated: '2026-01-01T00:00:00Z' }),
    );
  const task = (id) => ({ HEAVY_SLOTS_CARD: id });
  const holderFiles = (name) =>
    readdirSync(path.join(root, 'slots-' + name))
      .filter((f) => /^slot-\d+$/.test(f))
      .map((f) => {
        try {
          return JSON.parse(readFileSync(path.join(root, 'slots-' + name, f), 'utf8'));
        } catch {
          return null;
        }
      })
      .filter(Boolean);
  const ONE = 600; // how long a run that must keep waiting is watched
  Object.assign(ctx, { got, said1, stop, folder, reserve, task, holderFiles, ONE });
}

// the shares in numbers: six slots, four of them reserved; the saver's two slots, one of them reserved; no reserve
function theShares(ctx) {
  const { h } = ctx;
  h.check(
    'the shares are 4 reserved and 2 for the others of 6, 1 and 1 of 2, and none where nothing can be shared',
    JSON.stringify([
      caps(6, 6, 4),
      caps(2, 6, 4),
      caps(3, 6, 2),
      caps(6, 6, 9),
      caps(1, 6, 4),
      caps(6, 6, 0),
      caps(6, 0, 4),
      caps(6, 6, '4'),
    ]) === JSON.stringify([[4, 2], [1, 1], [1, 2], [5, 1], null, null, null, null]),
  );
}

async function theReserveHeld(ctx) {
  const { h, start, until, got, said1, stop, folder, reserve, task, holderFiles, ONE } = ctx;
  const dir = '-reserve';
  folder('reserve');
  reserve('reserve', ['TASK-1']);
  const others = [start({ dir, vars: {} }, 60000), start({ dir, vars: {} }, 60000)];
  await until(() => others.every(got));
  const third = start({ dir }, 60000);
  await sleep(ONE);
  h.check(
    'with a priority reserve held two other runs are in and the third waits although four slots are free',
    others.every(got) && !got(third),
  );
  h.check(
    'it says that it is the reserve that holds it back',
    said1(third, 'waiting for a heavy-run slot (priority reserve: 2 of 2 for other runs in use)'),
    JSON.stringify(third.lines),
  );
  const urgent = Array.from({ length: 4 }, () => start({ dir, vars: task('TASK-1') }, 60000));
  h.check('the runs that serve the listed task take the reserved slots at once', await until(() => urgent.every(got)));
  const files = holderFiles('reserve');
  h.check(
    'the slot file names the task of a run that has one, and only of those',
    files.filter((f) => f.card === 'TASK-1').length === 4 && files.filter((f) => !('card' in f)).length === 2,
    JSON.stringify(files),
  );
  const fifth = start({ dir, vars: task('TASK-1') }, 60000);
  await sleep(ONE);
  h.check(
    'a fifth priority run waits for the limit of six (no reserve line: the total is what blocks)',
    !got(fifth) && said1(fifth, 'waiting for a heavy-run slot (6 in use)'),
    JSON.stringify(fifth.lines),
  );
  await stop(fifth);

  h.check(
    'no holder was stopped or paused by the reserve',
    [...others, ...urgent].every((p) => p.exitCode === null && p.signalCode === null),
  );
  urgent[0].kill('SIGKILL');
  await urgent[0].ended;
  await sleep(ONE);
  h.check('a slot freed by a priority run is kept for the priority runs: the other run still waits', !got(third));
  const again = start({ dir, vars: task('TASK-1') }, 60000);
  h.check('and the next priority run takes it', await until(() => got(again)));

  reserve('reserve', []);
  urgent[1].kill('SIGKILL');
  await urgent[1].ended;
  h.check('once no task is listed any more the waiting run takes the next free slot', await until(() => got(third)));
  await stop(others, urgent.slice(2), again, third);
}

async function listedTasksOnly(ctx) {
  const { h, start, until, got, stop, folder, reserve, task, ONE } = ctx;
  const dir = '-listed';
  folder('listed');
  reserve('listed', ['TASK-1']);
  const unlisted = [start({ dir, vars: task('TASK-9') }, 60000), start({ dir }, 60000)];
  await until(() => unlisted.every(got));
  const more = start({ dir, vars: task('TASK-9') }, 60000);
  await sleep(ONE);
  h.check("a run whose task is not listed shares the other runs' slots", unlisted.every(got) && !got(more));
  const listed = start({ dir, vars: task('TASK-1') }, 60000);
  h.check('a run whose task is listed is not held back by them', await until(() => got(listed)));
  await stop(unlisted, more, listed);
}

async function aReserveThatAppears(ctx) {
  const { h, start, until, got, said1, stop, folder, reserve, task, ONE } = ctx;
  const dir = '-appears';
  folder('appears');
  const held = Array.from({ length: 3 }, () => start({ dir }, 60000));
  await until(() => held.every(got));
  reserve('appears', ['TASK-1']);
  const waiting = start({ dir }, 60000);
  await sleep(ONE);
  h.check(
    'holders above their new share keep running; a new other run waits',
    held.every((p) => p.exitCode === null && got(p)) && !got(waiting),
  );
  h.check(
    'the waiting line counts them (3 of 2)',
    said1(waiting, 'waiting for a heavy-run slot (priority reserve: 3 of 2 for other runs in use)'),
    JSON.stringify(waiting.lines),
  );
  const urgent = start({ dir, vars: task('TASK-1') }, 60000);
  h.check('a priority run is admitted at once', await until(() => got(urgent)));
  await stop(held, waiting, urgent);
}

// a missing, malformed or empty code-red.json is no reserve: three other runs are in at once (the share would be two)
async function aBadReserveFile(ctx) {
  const { h, start, until, got, stop, folder } = ctx;
  for (const [what, text] of /** @type {[string, string | null][]} */ ([
    ['missing', null],
    ['not JSON', '{not json'],
    ['"open" not a list', '{"version":1,"open":"TASK-1","heavy_slots":4}'],
    ['"heavy_slots" not a number', '{"version":1,"open":["TASK-1"],"heavy_slots":"4"}'],
    ['an empty "open"', '{"version":1,"open":[],"heavy_slots":4}'],
    ['an empty file', ''],
  ])) {
    const dir = '-bad-' + what.replace(/\W+/g, '');
    const fdir = folder('bad-' + what.replace(/\W+/g, ''));
    if (text !== null) writeFileSync(path.join(fdir, 'code-red.json'), text);
    const three = Array.from({ length: 3 }, () => start({ dir }, 60000));
    h.check(`code-red.json ${what}: no reserve, three other runs hold at once`, await until(() => three.every(got), 8000));
    await stop(three);
  }
}

// the battery saver: effective in mode.json of the queue folder, the limit is lowered to two while it lasts
async function theBatterySaver(ctx) {
  const { h, root, start, until, got, said1, stop, folder, reserve, task, ONE } = ctx;
  const dir = '-saver';
  folder('saver');
  const queue = path.join(root, 'queue');
  mkdirSync(queue);
  const mode = (effective) =>
    writeFileSync(path.join(queue, 'mode.json'), JSON.stringify({ mode: effective, effective, since: '2026-01-01T00:00:00Z' }));
  mode('saver');
  const normal = [start({ dir }, 60000), start({ dir }, 60000)];
  await until(() => normal.every(got));
  const saved = start({ dir, vars: { SUITES_DIR: queue } }, 60000);
  await sleep(ONE);
  h.check('a run started in saver mode waits while two heavy slots are taken', !got(saved));
  h.check('and says so', said1(saved, 'waiting for a heavy-run slot (2 in use) (battery saver)'), JSON.stringify(saved.lines));
  const free = start({ dir }, 60000);
  h.check('a run that is not in saver mode is still held only by the limit file', await until(() => got(free)));
  mode('normal');
  h.check('the saver ending is seen at the next try: the waiting run takes a slot', await until(() => got(saved)));
  await stop(normal, free, saved);

  folder('saver-reserve');
  reserve('saver-reserve', ['TASK-1']);
  mode('saver');
  const sv = { SUITES_DIR: queue };
  const sOther = start({ dir: '-saver-reserve', vars: sv }, 60000);
  await until(() => got(sOther));
  const sOther2 = start({ dir: '-saver-reserve', vars: sv }, 60000);
  await sleep(ONE);
  h.check('in saver mode with a reserve one slot is for the priority runs: a second other run waits', !got(sOther2));
  const sUrgent = start({ dir: '-saver-reserve', vars: { ...sv, ...task('TASK-1') } }, 60000);
  h.check('and the priority run takes the other one', await until(() => got(sUrgent)));
  const sUrgent2 = start({ dir: '-saver-reserve', vars: { ...sv, ...task('TASK-1') } }, 60000);
  await sleep(ONE);
  h.check('a second priority run waits: the saver limit of two is full', !got(sUrgent2));
  await stop(sOther, sOther2, sUrgent, sUrgent2);
}

async function aTaskIdOfTheWrongShape(ctx) {
  const { h, start, until, got, stop, folder, reserve, task, holderFiles } = ctx;
  const dir = '-shape';
  folder('shape');
  reserve('shape', ['TASK-1']);
  const odd = [start({ dir, vars: task('task-1') }, 60000), start({ dir, vars: task('TASK-1 x') }, 60000)];
  await until(() => odd.every(got));
  h.check(
    'HEAVY_SLOTS_CARD of a wrong shape is not written into the slot file',
    holderFiles('shape').length === 2 && holderFiles('shape').every((f) => !('card' in f)),
    JSON.stringify(holderFiles('shape')),
  );
  await stop(odd);
}

/** @typedef {import('node:child_process').ChildProcessByStdio<null, import('node:stream').Readable, null> & { lines: string[], name: string, ended: Promise<unknown> }} Run */

await Harness.main(async (h) => {
  const ctx = { h };
  theTakers(ctx);
  await sevenAtOnce(ctx);
  await aKilledHolder(ctx);
  await theLimitFile(ctx);
  await theOffSwitch(ctx);
  theSharedRules(ctx);
  theShares(ctx);
  await theReserveHeld(ctx);
  await listedTasksOnly(ctx);
  await aReserveThatAppears(ctx);
  await aBadReserveFile(ctx);
  await theBatterySaver(ctx);
  await aTaskIdOfTheWrongShape(ctx);
});
