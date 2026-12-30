// The small holder that heavyslots.mjs starts many times: takes a slot of the folder HEAVY_SLOTS_DIR (naming the task
// of HEAVY_SLOTS_CARD when it is set), says so, marks itself in HOLD_MARKS (a file named after its pid), holds for
// HOLD_MS (or until killed) and ends.
import { writeFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { acquireSlot } from './heavyslot.mjs';

const slot = await acquireSlot('heavyslots child ' + process.pid, (s) => console.log('SAID ' + s));
const mark = path.join(/** @type {string} */ (process.env.HOLD_MARKS), String(process.pid));
writeFileSync(mark, '');
console.log(`GOT ${slot.n} ${slot.waited}`);
await new Promise((r) => setTimeout(r, Number(process.env.HOLD_MS || 1500)));
rmSync(mark, { force: true });
slot.release();
