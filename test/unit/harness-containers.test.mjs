// A server of a browser check (test/browser/lib/harness.mjs) looks for container runtimes only in an
// empty computer of its own: it opens no socket that the environment of the check's process names, and
// knows of no program of this machine. That nothing outside such a computer exists, the fixed places
// (/var/run/docker.sock) with it, is proven in internal/containers (TestConfinedEnvNeverLeavesItsRoot).

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { Harness, socketRoot } from '../browser/lib/harness.mjs';

const skip = process.platform === 'win32' ? 'it listens on socket files, which Windows names as pipes' : false;

// A socket that writes down that it was opened.
async function decoy(file, opened) {
  mkdirSync(path.dirname(file), { recursive: true });
  const server = net.createServer((c) => {
    opened.push(file);
    c.destroy();
  });
  await new Promise((resolve) => server.listen(file, () => resolve(true)));
  return server;
}

test("a server of a check opens no socket of the machine that runs the check, and asks only a configured one's", { skip }, async (t) => {
  const outside = mkdtempSync(path.join(socketRoot(), 'amhc-'));
  const h = new Harness({ out: '' });
  const before = /** @type {const} */ (['DOCKER_HOST', 'COLIMA_HOME', 'TMPDIR']).map((name) => ({ name, value: process.env[name] }));
  const opened = [];
  const servers = [];
  t.after(async () => {
    // The harness finds its own record under TMPDIR: it is put back before the close.
    for (const { name, value } of before) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await h.close();
    for (const s of servers) s.close();
    rmSync(outside, { recursive: true, force: true });
  });
  const bin = h.build();
  for (const file of ['docker/d.sock', 'colima/default/docker.sock', 'tmp/podman/m-api.sock', 'set/s.sock'])
    servers.push(await decoy(path.join(outside, file), opened));
  Object.assign(process.env, {
    DOCKER_HOST: 'unix://' + path.join(outside, 'docker', 'd.sock'),
    COLIMA_HOME: path.join(outside, 'colima'),
    TMPDIR: path.join(outside, 'tmp'),
  });
  const view = async (args) => {
    const { child, base } = await h.serve(bin, args);
    const v = await (await fetch(base + 'api/containers')).json();
    await h.stopChild(child);
    return v;
  };

  const own = await view(['-example', 'studio']);
  assert.deepEqual(opened, []);
  assert.equal(own.status, 'down');
  assert.match(own.advice.text, /^No container runtime was found/);

  const set = path.join(outside, 'set', 's.sock');
  await view([
    '-config',
    h.writeConfig('set', { version: 1, source: { kind: 'demo' }, containers: { socket: set }, bots: [{ id: 'a', name: 'A' }] }),
  ]);
  assert.deepEqual([...new Set(opened)], [set]);
});
