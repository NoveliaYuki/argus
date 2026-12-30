// How `make types` sorts what TypeScript printed (devtools/types-sort.mjs): an
// error of it that slipped through would pass the check.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { sortErrors, unchecked } from '../../devtools/types-sort.mjs';

/** How a run that printed these lines ends. */
const printed = (...lines) => ({ stdout: lines.map((l) => l + '\n').join(''), stderr: '', status: lines.length ? 2 : 0, signal: null });
const pages = (run) => ({ config: 'pages', owns: ['web/'], run });
const checks = (run) => ({ config: 'checks', owns: ['test/'], run });
const run = (args) => spawnSync(process.execPath, args, { encoding: 'utf8' });

const counted = 'web/app/a.js(1,2): error TS2322: wrong type';
const elsewhere = 'test/b.js(3,4): error TS2339: no such property';
const declared = 'devtools/shared.d.ts(5,6): error TS2304: no such name';

test('an error in a checked file fails, with the lines under it', () => {
  const { failures } = sortErrors([pages(printed(counted, '  because of this'))]);
  assert.deepEqual(failures, [counted, '  because of this']);
});

test("an error in another project's file is left to that project, with the lines under it", () => {
  const { failures } = sortErrors([pages(printed(elsewhere, '  because of this')), checks(printed())]);
  assert.deepEqual(failures, []);
});

test('an error in a declaration file fails, once for both projects', () => {
  const { failures } = sortErrors([pages(printed(declared)), checks(printed(declared))]);
  assert.deepEqual(failures, [declared]);
});

test('an error is counted by the project that answers for the file', () => {
  const { failures } = sortErrors([pages(printed()), checks(printed(counted))]);
  assert.deepEqual(failures, []);
});

test('a `return` outside a function counts, except in scripts run as function bodies', () => {
  const line = 'test/body.js(1,1): error TS1108: a return outside a function';
  assert.deepEqual(sortErrors([checks(printed(line))]).failures, [line]);
  assert.deepEqual(sortErrors([{ ...checks(printed(line)), functionBodies: true }]).failures, []);
});

test('a `return` in a file the project of function bodies does not own counts', () => {
  const line = 'devtools/body.d.ts(1,1): error TS1108: a return outside a function';
  assert.deepEqual(sortErrors([{ ...checks(printed(line)), functionBodies: true }]).failures, [line]);
});

test('a tool that does not start fails', () => {
  const gone = spawnSync('/no/such/tool', [], { encoding: 'utf8' });
  const { failures } = sortErrors([pages(gone)]);
  assert.equal(failures.length, 1);
  assert.match(failures[0], /^pages: tsc did not run to its end: .*ENOENT/);
});

test('a killed tool fails, though what it printed does not count', () => {
  const killed = run(['-e', `process.stdout.write(${JSON.stringify(elsewhere + '\n')}, () => process.kill(process.pid, 'SIGKILL'))`]);
  const { failures } = sortErrors([pages(killed), checks(printed())]);
  assert.deepEqual(failures, ['pages: tsc was killed by SIGKILL']);
});

test('a tool that fails without a word fails', () => {
  const { failures } = sortErrors([pages(run(['-e', 'process.exit(3)']))]);
  assert.deepEqual(failures, ['pages: tsc ended with 3']);
});

test('a tracked script no project reads and answers for is named', () => {
  const projects = [{ owns: ['web/'], files: new Set(['web/a.js', 'test/seen.mjs']) }];
  assert.deepEqual(unchecked(['web/a.js', 'web/b.js', 'test/seen.mjs', 'web/vendor/c.js'], projects, ['web/vendor/']), [
    'web/b.js',
    'test/seen.mjs',
  ]);
});
