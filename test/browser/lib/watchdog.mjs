// The watchdog of a check: a small process of its own (started detached by
// the Guard of harness.mjs) that waits until the check is gone and then
// sweeps what the check's record names (see sweep.mjs): the servers and
// Chrome it started and its temporary folders. It is what stops them when
// the check is killed with SIGKILL, which nothing in the check can catch.
// It ends by itself when the record is removed (the check ended properly).
//
//   node watchdog.mjs RECORD-FILE
import { existsSync, readFileSync } from 'node:fs';
import { runnerAlive, sweepRecord } from './sweep.mjs';

const file = process.argv[2];
const read = () => {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
};

const first = read();
if (!file || !first || !first.runner) process.exit(0);
const timer = setInterval(() => {
  if (!existsSync(file)) process.exit(0);
  const rec = read() || first;
  if (runnerAlive(first)) return;
  clearInterval(timer);
  sweepRecord(read() || rec);
  process.exit(0);
}, 1000);
