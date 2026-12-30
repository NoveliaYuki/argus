// Which runs the priority reserve of test/browser/lib/heavyslot.mjs counts as priority work, in a slot folder of its own.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { acquireSlot, disabled } from '../browser/lib/heavyslot.mjs';

test('a malformed task id listed as open gets no reserved slot', { skip: disabled() && 'no slot limit here' }, async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'slots-'));
  process.env.HEAVY_SLOTS_DIR = dir;
  process.env.HEAVY_SLOTS_POLL = '0.05';
  delete process.env.SUITES_DIR;
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(path.join(dir, 'limit'), '2\n');
  writeFileSync(path.join(dir, 'code-red.json'), JSON.stringify({ version: 1, open: ['not a task'], heavy_slots: 1 }));

  const other = await acquireSlot('first', () => {}, { task: null });
  let say;
  const said = new Promise((resolve) => (say = resolve));
  const second = acquireSlot('second', say, { task: 'not a task' });
  const first = await Promise.race([said, second.then(() => 'took a slot')]);
  other.release();
  (await second).release();
  assert.equal(first, 'waiting for a heavy-run slot (priority reserve: 1 of 1 for other runs in use)');
});
