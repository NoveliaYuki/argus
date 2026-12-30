// A check that sets a time zone of its own reads the same start times as the others.
import assert from 'node:assert/strict';
import test from 'node:test';
import { processStart, psRows } from '../browser/lib/sweep.mjs';

test('the start of a process reads the same whatever zone the check has set', { skip: process.platform === 'win32' }, () => {
  const before = process.env.TZ;
  const own = () => [processStart(process.pid), psRows().find((r) => r.pid === process.pid)?.start];
  try {
    const plain = own();
    assert.ok(plain[0] && plain[0] === plain[1]);
    for (const zone of ['Etc/GMT-12', 'Etc/GMT+11']) {
      process.env.TZ = zone;
      assert.deepEqual(own(), plain, zone);
    }
  } finally {
    if (before === undefined) delete process.env.TZ;
    else process.env.TZ = before;
  }
});
