// The small check that cleanup.mjs runs and stops in different ways: it
// starts the program and Chrome through the harness, says what it started
// (one READY line with the folder and the process groups), then ends or
// waits as its mode says: normal, throw, uncaught, linger (ends after
// AM_LINGER_MS), hang (waits for a signal) or parent (starts itself in hang
// mode and waits to be killed).
// The harness prints one SLOT line as soon as the small check holds its
// heavy-run slot (or at once when the slots are switched off), so that
// cleanup.mjs can start its clocks there and not count the time spent waiting
// for a slot.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Harness } from './harness.mjs';

const mode = process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : process.env.AM_CLEANUP_MODE || 'hang';

async function endAs(mode) {
  // Long enough for cleanup.mjs to see what is running before it ends.
  if (mode === 'linger') await new Promise((r) => setTimeout(r, Number(process.env.AM_LINGER_MS || 12000)));
  if (mode === 'normal' || mode === 'throw') await new Promise((r) => setTimeout(r, 2500));
  if (mode === 'throw') throw new Error('on purpose');
  if (mode === 'uncaught')
    setTimeout(() => {
      throw new Error('uncaught on purpose');
    }, 200);
  if (mode === 'hang' || mode === 'uncaught') await new Promise(() => {});
}

if (mode === 'parent') {
  spawn(process.execPath, [fileURLToPath(import.meta.url), 'hang', ...process.argv.slice(3)], { stdio: ['ignore', 'inherit', 'inherit'] });
  // Waits to be killed; if whoever started it dies first, it ends too.
  const up = process.ppid;
  setInterval(() => {
    if (process.ppid !== up) process.exit(1);
  }, 1000);
} else {
  await Harness.main(async (h) => {
    /** @type {{ child: import('node:child_process').ChildProcess, base: string, port: number } | null} */
    let server = null;
    if (!process.env.AM_NO_SERVER) server = await h.serve(h.build(), ['-example', 'studio']);
    await h.browser({ ready: false });
    const chrome = h.children[h.children.length - 1];
    console.log(
      'READY ' +
        JSON.stringify({
          work: h.work,
          groups: server ? [server.child.pid, chrome.pid] : [chrome.pid],
          pid: process.pid,
          watchdog: h.watchdog ? h.watchdog.pid : 0,
        }),
    );
    h.check('started a server and Chrome', true);
    await endAs(mode);
  });
}
