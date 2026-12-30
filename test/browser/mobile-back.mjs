#!/usr/bin/env node
// The system's back on a phone (412x839 and 863x360 CSS px with touch), dark
// and light, on invented data and an invented container runtime, and that a
// mouse desktop is left as it was.
//
//   node test/browser/mobile-back.mjs [--out DIR] [--chrome PATH]
//                                     [--only [SIZE][/THEME][/WORDS]]
//
// --only narrows a run while repairing: SIZE 412 or 863, THEME dark or light,
// WORDS sheets, layers, panel, notes, mouse or a part of the name of a row of
// lib/back-check.mjs. Any of them may be left empty (--only /light/drawer).
//
// It checks: the rail, a sheet, a panel, a drawer, a menu and a dialog close
// first on back and leave no history entry behind, however they are closed
// (lib/back-check.mjs); and a mouse walks the pages as before
// (lib/mouse-trace.mjs).

import path from 'node:path';
import { Harness, setAppearance } from './lib/harness.mjs';
import { FakeRuntime } from './lib/fake-runtime.mjs';
import { phonePage } from './lib/phone-page.mjs';
import { backChecks, fakeStacks } from './lib/back-check.mjs';
import { mouseTrace, EXPECTED } from './lib/mouse-trace.mjs';
import { PHONES } from './lib/touch.mjs';

async function thePhones(c, theme, size, words) {
  const { E, srv, ctr, device, open, backs } = c;
  // Each of the two servers keeps its own choice of appearance.
  await device(...PHONES[0]);
  for (const s of [ctr, srv]) {
    await open('#/usage', s.base);
    await E(setAppearance(theme));
  }
  for (const [w, hgt] of PHONES.filter(([x]) => !size || String(x) === size)) {
    await device(w, hgt);
    if (words !== 'mouse') await backs(w, hgt, theme, words);
  }
}

async function aMouseDesktop(c, theme) {
  const { h, E, srv, ctr, phone, device, open } = c;
  await device(1440, 900, false);
  await open('#/memory');
  await h.until(`!!document.querySelector('.mem-facets')`, 8000);
  const before = await E('history.length');
  await h.click(...(await phone.at('#prefs-button')));
  await phone.rest();
  h.check(
    `1440 ${theme}: three columns, no sheets, and a dialog adds no history entry`,
    (await E(
      `!!document.querySelector('dialog[open]') && !document.querySelector('.mem-main.is-sheets') && document.querySelector('.mem-facets').getClientRects().length > 0 && document.querySelector('.mem-sidepanel').getClientRects().length > 0`,
    )) &&
      (await E('history.length')) === before &&
      !(await E('!!(history.state && history.state.layer)')),
  );
  await h.key('Escape');
  const walked = await mouseTrace({ h, E, open, srv, ctr });
  const differs = walked.findIndex((line, i) => line !== EXPECTED[i]);
  const short = differs < 0 ? Math.min(walked.length, EXPECTED.length) : differs;
  h.check(
    `1440 ${theme}: links, Back, Escape, browser back and forward, tooltips and the Add panel leave the history and addresses as they were`,
    differs < 0 && walked.length === EXPECTED.length,
    `${walked.length} steps, wanted ${EXPECTED.length}; step ${short}: ${walked[short] || 'none'}, wanted ${EXPECTED[short] || 'none'}`,
  );
}

Harness.main(async (h) => {
  const E = (x) => h.evaluate(x);
  const bin = h.build();
  const sock = path.join(h.tempDir('ammp-'), 'colima.sock');
  const fake = new FakeRuntime(sock);
  await fake.start();
  const srv = await h.serve(bin, ['-example', 'studio', '-no-containers']);
  const stacks = fakeStacks(h);
  const cfg = h.writeConfig('phone', {
    version: 1,
    source: { kind: 'demo' },
    containers: { socket: sock, stacks: stacks.config },
    bots: [{ id: 'a', name: 'A', role: 'coordinator' }],
  });
  const ctr = await h.serve(bin, ['-config', cfg], 0, Object.assign({ DOCKER_HOST: '' }, stacks.env));
  await h.browser({ ready: false });
  const phone = await phonePage(h, srv.base);
  const { device, open } = phone;
  const backs = backChecks({ h, E, srv, ctr, ...phone });

  const c = { h, E, srv, ctr, phone, device, open, backs };
  const [size = '', one = '', words = ''] = h.opts.only.split('/');
  for (const theme of ['dark', 'light'].filter((x) => !one || x === one)) {
    await thePhones(c, theme, size, words);

    if (words && words !== 'mouse') continue;
    await aMouseDesktop(c, theme);
  }
  h.check('no console error', h.problems.length === 0, JSON.stringify(h.problems.slice(0, 4)));
  await fake.stop();
});
