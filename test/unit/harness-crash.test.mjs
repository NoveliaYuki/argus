// The end of a browser check whose page crashes, whose Chrome goes away or that
// stops before its end (test/browser/lib/harness.mjs), with a stand-in for
// Chrome and for the protocol connection. The check is a process of its own, as
// the harness ends it. Run with: node --test test/unit

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const harness = new URL('../browser/lib/harness.mjs', import.meta.url);
const skip = process.platform === 'win32' ? 'the stand-in for Chrome is a shell script' : false;

const dir = mkdtempSync(path.join(tmpdir(), 'crash-'));
after(() => rmSync(dir, { recursive: true, force: true }));

// Says what Chrome says of its address, and stays.
const CHROME = `#!/bin/sh
echo "DevTools listening on ws://stand-in" >&2
exec sleep 60
`;

// Answers every command but the last, which the page's crash follows: a crashed
// page answers no more.
const CHECK = `
import { Harness } from '${harness.href}';

globalThis.WebSocket = class extends EventTarget {
  constructor() {
    super();
    queueMicrotask(() => this.dispatchEvent(new Event('open')));
  }
  send(text) {
    const { id, method } = JSON.parse(text);
    const crash = method === 'DOM.getDocument';
    const said = crash
      ? { method: 'Inspector.targetCrashed', sessionId: 's', params: {} }
      : { id, result: { sessionId: 's', targetId: 't' } };
    setImmediate(() => this.dispatchEvent(Object.assign(new Event('message'), { data: JSON.stringify(said) })));
  }
};

const check = new Harness({ chrome: process.argv[2], out: '' });
await check.browser({ ready: false });
await check.page('DOM.getDocument');
`;

test('a check whose page crashes says so and ends at once with 2', { skip, timeout: 40000 }, () => {
  const chrome = path.join(dir, 'chrome');
  writeFileSync(chrome, CHROME);
  chmodSync(chrome, 0o755);
  const check = path.join(dir, 'check.mjs');
  writeFileSync(check, CHECK);
  // Its records and folders go where this test removes them; nothing is measured.
  const env = { ...process.env, TMPDIR: dir, JS_COVERAGE: '' };
  const run = spawnSync(process.execPath, [check, chrome], { env, encoding: 'utf8', timeout: 30000 });
  assert.ifError(run.error);
  assert.equal(run.status, 2, run.stdout + run.stderr);
  assert.match(run.stderr, /^error: the page under test crashed, so the check ends here$/m);
});

// As above, but Chrome itself goes on the last command: its process ends and the
// connection closes. With "idle" the check is between two commands.
const GONE = `
import { Harness } from '${harness.href}';

let check;
function gone(socket) {
  process.kill(-check.children[0].pid, 'SIGKILL');
  setImmediate(() => socket.dispatchEvent(new Event('close')));
}
let socket;
globalThis.WebSocket = class extends EventTarget {
  constructor() {
    super();
    socket = this;
    queueMicrotask(() => this.dispatchEvent(new Event('open')));
  }
  send(text) {
    const { id, method } = JSON.parse(text);
    if (method === 'DOM.getDocument') return gone(this);
    const said = { id, result: { sessionId: 's', targetId: 't' } };
    setImmediate(() => this.dispatchEvent(Object.assign(new Event('message'), { data: JSON.stringify(said) })));
  }
};

Harness.main(async (h) => {
  check = h;
  await h.browser({ ready: false });
  if (!process.argv.includes('idle')) return h.page('DOM.getDocument');
  gone(socket);
  await new Promise(() => {});
});
`;

// Runs a check of this source to its end; Chrome is the stand-in above.
function ended(name, source, ...args) {
  const standIn = path.join(dir, 'chrome');
  writeFileSync(standIn, CHROME);
  chmodSync(standIn, 0o755);
  const given = args.indexOf('--chrome');
  const chrome = given < 0 ? standIn : args.splice(given, 2)[1];
  const check = path.join(dir, name);
  writeFileSync(check, source);
  const env = { ...process.env, TMPDIR: dir, JS_COVERAGE: '', HEAVY_SLOTS_OFF: '1' };
  const run = spawnSync(process.execPath, [check, '--chrome', chrome, ...args], { env, encoding: 'utf8', timeout: 30000 });
  assert.ifError(run.error);
  return run;
}

test('a check whose Chrome is gone says so and ends with an error', { skip, timeout: 80000 }, () => {
  for (const when of ['asking', 'idle']) {
    const run = ended('gone.mjs', GONE, when);
    assert.equal(run.status, 2, when + ': ' + run.stdout + run.stderr);
    assert.match(run.stderr, /^error: Chrome is gone, so the check ends here$/m, when);
  }
});

test('a check whose Chrome is not there ends with an error that says so', { skip, timeout: 40000 }, () => {
  const run = ended('gone.mjs', GONE, '--chrome', path.join(dir, 'no-such-chrome'));
  assert.equal(run.status, 2, run.stdout + run.stderr);
  assert.match(run.stderr, /ENOENT/);
});

test('a check left with nothing to wait for says so and ends with an error', { skip, timeout: 40000 }, () => {
  const run = ended('stuck.mjs', `import { Harness } from '${harness.href}';\nHarness.main(() => new Promise(() => {}));\n`);
  assert.equal(run.status, 2, run.stdout + run.stderr);
  assert.match(run.stderr, /^error: the check stopped before its end/m);
});

test("no server of a check is started without a configuration of its own, or with this machine's folders", async () => {
  const { Harness, serverEnv } = await import(harness.href);
  // Refused before anything of the harness is used.
  await assert.rejects(Harness.prototype.serve.call({}, 'program', ['-no-containers']), /without a configuration/);
  const machine = ['ASYS_HOME', 'ORCA_DIR', 'SUITES_DIR', 'DOCKER_HOST', 'COLIMA_HOME', 'XDG_DATA_HOME', 'AGENT_MONITOR_CONFIG'];
  const was = machine.map((name) => process.env[name]);
  for (const name of machine) process.env[name] = '/machine';
  const env = serverEnv(dir);
  for (const [i, name] of machine.entries()) {
    if (was[i] === undefined) delete process.env[name];
    else process.env[name] = was[i];
  }
  assert.deepEqual(
    Object.entries(env).filter(([, value]) => value === '/machine'),
    [],
  );
  assert.equal(env.HOME, dir);
  assert.equal(env.PATH, process.env.PATH);
});
