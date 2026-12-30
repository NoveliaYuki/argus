// test/mascots/compare.mjs refuses what it does not know before it starts
// anything: what is asked for and not done would pass for compared.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const compare = join(dirname(fileURLToPath(import.meta.url)), '..', 'mascots', 'compare.mjs');
// The folder of temporary files of the runs: the comparison makes its own
// there before it starts a program or Chrome.
const temp = mkdtempSync(join(tmpdir(), 'compare-refusal-'));
after(() => rmSync(temp, { recursive: true, force: true }));

const refused = [
  { args: ['--befor', 'x'], named: '--befor' },
  { args: ['--parts', 'statics,spinn'], named: 'part spinn' },
  { args: ['--bogus', '--parts', 'jumps'], named: '--bogus, part jumps' },
];

for (const { args, named } of refused) {
  test(`compare.mjs ${args.join(' ')} ends with 2 and starts nothing`, () => {
    const run = spawnSync(process.execPath, [compare, ...args], {
      env: { ...process.env, TMPDIR: temp },
      encoding: 'utf8',
      timeout: 30000,
    });
    assert.equal(run.status, 2, run.stderr);
    assert.equal(run.stderr, `error: unknown option or part: ${named}\n`);
    assert.equal(run.stdout, '');
    assert.deepEqual(readdirSync(temp), []);
  });
}
