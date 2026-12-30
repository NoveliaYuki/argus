#!/usr/bin/env node
// Headless browser check of the power choice in the Settings dialog:
// three buttons (Full, Saver, Auto) showing the current mode, the mode set
// through the queue tool with the fixed arguments (`mode saver`, in the queue
// folder), a refusal shown inline under the choice, the keyboard, Auto on
// battery and plugged in, also with Settings closed, the dialog on a phone,
// nothing about power in the top bar. Without a queue command or a queue folder there are Full and Saver
// alone, which set the page itself: kept over a reload, followed by another
// window, the slimes drawn and unpushed data asked for less often while saving.
// Dark and light, 1470x900 and 390x844, with the contrast audit.
//
//   node test/browser/power.mjs [--out DIR] [--chrome PATH] [--theme light]
//
// Everything is invented: a queue folder with queue.json and a small queue
// tool that logs its arguments and writes mode.json. Needs Node 22+, Chrome.

import { writeFileSync, mkdirSync, chmodSync, readFileSync, existsSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { Harness, sleep } from './lib/harness.mjs';

const iso = (ms) => new Date(Date.now() + ms).toISOString();
const MIN = 60000;
// The finished runs' slime cards are measured by their own checks (agents-visual), not here.
const SLIME_TEXT = ['.sl-name', '.sl-line'];

const CONFIG = (dir, command) => ({
  version: 1,
  source: { kind: 'demo', seed: 4 },
  theme: { builtin: 'example' },
  suites: Object.assign({ dir }, command ? { command } : {}),
  teams: [{ key: 'hub', label: 'Hub', color: '#c4a7e7' }],
  projects: [{ key: 'pond', label: 'Pond', about: 'lily pad tracker', color: '#4fd1c5', emblem: 'mushroom' }],
  bots: [
    { id: 'hub', name: 'Hub', role: 'coordinator', team: 'hub' },
    { id: 'ferret', name: 'Ferret', parent: 'hub', project: 'pond', role: 'builder' },
  ],
});

// The invented queue tool: logs its folder and arguments, keeps mode.json.
const TOOL = (node) => `#!${node}
const fs = require('fs'), path = require('path');
const a = process.argv.slice(2);
fs.appendFileSync(path.join(process.cwd(), '..', 'tool-calls.jsonl'), JSON.stringify({ cwd: process.cwd(), args: a }) + '\\n');
const file = path.join(process.cwd(), 'mode.json');
const read = () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return { mode: 'normal', effective: 'normal' }; } };
if (a[0] !== 'mode') { console.error('unknown command'); process.exit(2); }
if (a[1]) {
  if (fs.existsSync(path.join(process.cwd(), '..', 'refuse'))) { console.error('the power source cannot be read right now'); process.exit(3); }
  const m = { mode: a[1], effective: a[1] === 'saver' ? 'saver' : 'normal', since: new Date().toISOString(), by: 'owner', reason: a[1] === 'saver' ? 'on battery' : 'asked' };
  fs.writeFileSync(file, JSON.stringify(m));
}
process.stdout.write(JSON.stringify(read()));
`;

// The run at hand, its queue folder, the server program and the two servers.
let h, dir, modeFile, bin, base, base2;

const E = (x) => h.evaluate(x);
const calls = () =>
  existsSync(path.join(h.work, 'tool-calls.jsonl'))
    ? readFileSync(path.join(h.work, 'tool-calls.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : [];
const putMode = (m) => writeFileSync(modeFile, JSON.stringify(m));
const openPrefs = async () => {
  await E(
    `(() => { const d = document.getElementById('preferences'); if (!d || !d.open) document.getElementById('prefs-button').click(); })()`,
  );
  await h.until(`(() => { const d = document.getElementById('preferences'); return !!d && d.open; })()`, 5000, 50);
};
const closePrefs = async () => {
  await E(`(() => { const d = document.getElementById('preferences'); if (d && d.open) d.close(); })()`);
};
const sw = () =>
  E(
    `(() => { const g = document.querySelector('#preferences .power-switch'); if (!g) return null; return { hidden: g.closest('.prefs-power').hidden, state: document.querySelector('.power-state').textContent, checked: [...g.querySelectorAll('[role="radio"]')].filter((b) => b.getAttribute('aria-checked') === 'true').map((b) => b.dataset.mode).join(), n: g.querySelectorAll('[role="radio"]').length, effective: g.dataset.effective, auto: g.querySelector('[data-mode="auto"]').getAttribute('aria-label'), err: document.querySelector('.power-err').hidden ? '' : document.querySelector('.power-err').textContent }; })()`,
  );
const focused = () =>
  E(`document.activeElement && (document.activeElement.dataset.mode || document.activeElement.id || document.activeElement.tagName)`);
const theme = () => E(`document.documentElement.dataset.theme`);
const opt = (m) => `#preferences .power-switch [data-mode="${m}"]`;
// The page shows a choice at once; this waits until the queue has answered it.
const settled = () => h.until(`!document.querySelector('#preferences .power-switch').hasAttribute('aria-busy')`, 5000, 20);
const marked = () => E(`document.documentElement.getAttribute('data-power')`);
const offered = () =>
  E(
    `[...document.querySelectorAll('#preferences .prefs-power:not([hidden]) .power-opt')].filter((b) => b.getClientRects().length).map((b) => b.dataset.mode).join()`,
  );
// How many frames of the slimes the canvas draws, and how often a feed the server does not push is read, in 2 s.
const rates = async () => {
  const frames = () => E(`window.MascotGL.state().frames`);
  const from = await frames();
  await E(`import('/app/store.js').then((S) => {
    window.__reads = 0;
    window.__feed = S.follow('unpushed-check', async () => { window.__reads++; }, 200);
    window.__feed.start();
  })`);
  await sleep(2000);
  const reads = await E(`window.__reads`);
  await E(`window.__feed.stop()`);
  return { frames: (await frames()) - from, reads };
};
// Slimes drawn as page elements (not on the canvas, as the one of an empty state):
// one per outfit, asleep, sad and at work, then how the movements of each are
// timed, and how many places a sad one's body takes in 2 s.
const elements = () =>
  E(`(async () => {
    const box = document.createElement('div');
    box.style.cssText = 'position:fixed;left:0;bottom:0;display:flex;flex-wrap:wrap;width:900px;z-index:99';
    document.body.append(box);
    const moods = ['sad', 'sleeping', 'working'];
    for (const item of window.Mascots.items())
      for (const mood of moods) {
        const wrap = document.createElement('div');
        wrap.append(window.Mascots.create({ item: item.name, mood, size: 60, seed: item.name + mood, label: '' }));
        box.append(wrap);
      }
    await new Promise((done) => setTimeout(done, 600));
    const timing = (a) => {
      const style = getComputedStyle(a.effect.target);
      const names = style.animationName.split(', ');
      const all = style.animationTimingFunction.match(/[a-z-]+([(][^)]*[)])?/g);
      return all[names.indexOf(a.animationName) % all.length];
    };
    // Read at once: a slime draws parts of itself anew.
    const moving = box.getAnimations({ subtree: true }).filter((a) => a.animationName)
      .map((a) => ({ name: a.animationName, stepped: timing(a).startsWith('steps') }));
    const sad = box.querySelector('.mascot[data-mood="sad"]');
    const bob = sad.querySelector('.m-bob');
    const seen = new Set();
    const from = performance.now();
    while (performance.now() - from < 2000) {
      await new Promise((done) => requestAnimationFrame(done));
      seen.add(getComputedStyle(bob).transform);
    }
    const out = {
      canvas: box.querySelectorAll('.mascot.m-gl').length,
      names: [...new Set(moving.map((a) => a.name))].sort(),
      smooth: [...new Set(moving.filter((a) => !a.stepped).map((a) => a.name))],
      stepped: moving.filter((a) => a.stepped).length,
      places: seen.size,
    };
    sad.classList.add('m-hover');
    out.hovered = getComputedStyle(bob).animationTimingFunction;
    sad.classList.remove('m-hover');
    sad.setAttribute('data-bench', '');
    out.sampled = getComputedStyle(bob).animationTimingFunction;
    box.remove();
    return out;
  })()`);
// How each thing that turns or pulses without end is timed (app.css), the
// Professional look's spinners and rings among them.
const spinners = () =>
  E(`(() => {
    const box = document.createElement('div');
    box.innerHTML = '<span class="pr-turn"></span><span class="dc-spin"></span><span class="gh-status is-spin"><svg class="icon"></svg></span>'
      + '<button class="tb-refresh" aria-busy="true"><svg></svg></button><span class="ag-box" data-state="running"><span class="ag-ring"></span></span>'
      + '<span class="ptr" data-state="busy"><span class="ptr-dot"></span></span><span class="ctr-badge" data-state="starting"></span>';
    document.body.append(box);
    const of = (sel, pseudo) => getComputedStyle(box.querySelector(sel), pseudo).animationTimingFunction;
    const out = ['.pr-turn', '.dc-spin', '.gh-status .icon', '.tb-refresh svg', '.ag-ring', '.ptr-dot'].map((s) => of(s))
      .concat(of('.ctr-badge', '::before'));
    box.remove();
    return out;
  })()`);
const shown = `(() => { const s = document.querySelector('#preferences .prefs-power'); return !!s && !s.hidden; })()`;
const showing = (m) => `document.querySelector('${opt(m)}') && document.querySelector('${opt(m)}').getAttribute('aria-checked') === 'true'`;

// A snapshot again, as the server's next one.
const snapshot = () => E(`import('/app/store.js').then((S) => S.inject('snapshot', S.store.snapshot))`);
const closedOn = async (effective) => {
  putMode({ mode: 'auto', effective, since: iso(0), by: 'auto', reason: 'power source' });
  return h.until(`document.documentElement.getAttribute('data-power') === ${effective === 'saver' ? `'saver'` : 'null'}`, 3000, 50);
};

// The queue folder and its tool; returns the tool.
function queueFolder() {
  dir = path.join(h.work, 'queue');
  mkdirSync(dir, { recursive: true });
  modeFile = path.join(dir, 'mode.json');
  writeFileSync(
    path.join(dir, 'queue.json'),
    JSON.stringify({ version: 1, max_parallel: 2, projects: ['pond'], running: [], waiting: [], history: [] }),
  );
  const tool = path.join(h.work, 'queue-tool');
  writeFileSync(tool, TOOL(process.execPath));
  chmodSync(tool, 0o755);
  return tool;
}

async function firstOpening() {
  await h.browser();
  await h.viewport(1470, 900);
  await h.load(base);
  await h.until(`(async () => !!(await import('/app/store.js')).store.snapshot)()`, 8000, 50);
  await snapshot();
  await sleep(700);
  h.check('power: while Settings was never opened the queue was not asked', calls().length === 0, JSON.stringify(calls()));
  await openPrefs();
  await h.until(shown, 8000, 50);
}

async function fullPower() {
  let c;
  // Full power (no mode.json).
  c = await sw();
  h.check(
    'power: without mode.json the switch shows three choices with "Full power" selected and no error',
    !c.hidden && c.n === 3 && c.checked === 'normal' && c.effective === 'normal' && !c.err,
    JSON.stringify(c),
  );
}

async function icons() {
  const iconOf = (m) =>
    E(
      `(() => { const s = document.querySelector('${opt(m)} .power-icon svg'); if (!s) return null; const r = s.getBoundingClientRect(); return { w: r.width, h: r.height, shapes: s.querySelectorAll('path,circle,rect').length }; })()`,
    );
  const full = await iconOf('normal'),
    saver = await iconOf('saver');
  h.check(
    'power: the Full and Saver options each show their icon (drawn, with a size)',
    !!full && !!saver && full.shapes > 0 && saver.shapes > 0 && full.w > 4 && full.h > 4 && saver.w > 4 && saver.h > 4,
    JSON.stringify({ full, saver }),
  );
  h.check(
    'power: the Full and Saver icons differ',
    await E(
      `document.querySelector('${opt('normal')} .power-icon').innerHTML !== document.querySelector('${opt('saver')} .power-icon').innerHTML`,
    ),
  );
}

async function powerGroup() {
  h.check(
    'power: the choice sits in the Settings dialog, in its own Power group, and the top bar has none of it',
    await E(
      `(() => { const g = document.querySelector('#preferences .prefs-power .power-switch'); const bar = document.getElementById('topbar'); return !!g && !bar.querySelector('.power-switch, .power-opt, .power-err') && !/Full|Saver|Auto|power/i.test(bar.innerText); })()`,
    ),
  );
  h.check(
    'power: the Power group has a title and no help text',
    await E(
      `(() => { const s = document.querySelector('#preferences .prefs-power'); return s.querySelector('.prefs-group-title').textContent === 'Power' && !s.querySelector('p:not(.power-err), .prefs-text, .prefs-default'); })()`,
    ),
  );
}

async function sameGapAsLook() {
  const gaps = await E(
    `[['.prefs-look', '.seg'], ['.prefs-power', '.power-switch']].map(([group, at]) => { const g = document.querySelector('#preferences ' + group); return g.querySelector(at).getBoundingClientRect().top - g.querySelector('.prefs-group-title').getBoundingClientRect().bottom; })`,
  );
  h.check('power: the switch is as far below its title as Look is', Math.abs(gaps[0] - gaps[1]) < 0.5, JSON.stringify(gaps));
}

async function askedOnce() {
  const readAt = Date.now() + 5000;
  while (!calls().length && Date.now() < readAt) await sleep(50);
  h.check(
    'power: it asked the queue tool once for the mode, without setting it',
    calls().length >= 1 && calls().every((x) => x.args.join(' ') === 'mode'),
    JSON.stringify(calls()),
  );
  await h.shot('power-' + (await theme()) + '-full-1470');
  await h.audit('the power switch', SLIME_TEXT);
}

async function onlyWhileOpen() {
  // Only while Settings is open.
  const asks = async () => {
    const from = calls().length;
    await snapshot();
    await sleep(700);
    return calls().length - from;
  };
  const open = await asks();
  await closePrefs();
  await sleep(200);
  const shut = await asks();
  await openPrefs();
  await sleep(700);
  h.check(
    'power: an open Settings reads the mode on a snapshot, a closed one does not',
    open === 1 && shut === 0,
    JSON.stringify({ open, shut }),
  );
}

async function byTheMouse() {
  let c;
  const before = calls().length;
  await h.click(...(await h.center(opt('saver'))));
  await h.until(showing('saver'), 5000, 50);
  await settled();
  const saved = calls().slice(before);
  h.check(
    'power: choosing Saver ran the queue tool once with `mode saver` in the queue folder',
    saved.length === 1 && saved[0].args.join(' ') === 'mode saver' && saved[0].cwd.endsWith('queue'),
    JSON.stringify(saved),
  );
  c = await sw();
  h.check(
    'power: Saver is selected and marked as saving, the others are not',
    c.checked === 'saver' && c.effective === 'saver',
    JSON.stringify(c),
  );
  h.check('power: ... and the same choice sets the page to save', (await marked()) === 'saver', String(await marked()));
  await h.shot('power-' + (await theme()) + '-saver-1470');
  await h.audit('the power switch while saving', SLIME_TEXT);
}

async function byTheKeyboard() {
  await E(`document.querySelector('${opt('saver')}').focus()`);
  await h.key('ArrowRight');
  h.check('power: the arrow keys move between the choices (wrapping)', (await focused()) === 'auto');
  await h.key('ArrowRight');
  h.check('power: ... wrapping to the first', (await focused()) === 'normal');
  await h.key('Enter');
  await h.until(showing('normal'), 5000, 50);
  await settled();
  const kb = calls();
  h.check(
    'power: Enter on a choice sets it through the tool (`mode normal`)',
    kb[kb.length - 1].args.join(' ') === 'mode normal' && (await sw()).effective === 'normal',
  );
}

async function refusalShown() {
  let c;
  // A refusal is shown inline, and the page keeps the choice.
  writeFileSync(path.join(h.work, 'refuse'), '1');
  await h.click(...(await h.center(opt('saver'))));
  await h.until(`!document.querySelector('.power-err').hidden`, 5000, 50);
  c = await sw();
  h.check(
    'power: a refusal of the tool is shown next to the switch, and the page saves as chosen all the same',
    c.err === 'the power source cannot be read right now' && c.checked === 'saver' && (await marked()) === 'saver',
    JSON.stringify(c),
  );
  await h.shot('power-' + (await theme()) + '-refused-1470');
  await h.audit('the power switch with a refusal', SLIME_TEXT);
  // The queue still says normal: reading it does not take the choice away.
  const asked = calls().length;
  await h.load(base);
  h.check('power: ... the choice the queue refused is kept over a reload', (await marked()) === 'saver');
  await openPrefs();
  await h.until(shown, 8000, 50);
  const read = Date.now() + 5000;
  while (calls().length === asked && Date.now() < read) await sleep(50);
  await sleep(300);
  c = await sw();
  h.check(
    'power: ... and after the queue was read again, with its other mode',
    calls().length > asked && c.checked === 'saver' && (await marked()) === 'saver' && !c.err,
    JSON.stringify(c),
  );
  unlinkSync(path.join(h.work, 'refuse'));
  await h.click(...(await h.center(opt('saver'))));
  await h.until(`!JSON.parse(localStorage.getItem('agent-monitor.power')).own`, 5000, 50);
  h.check(
    "power: a choice the queue takes is no longer only the page's own",
    !(await sw()).err && !(await E(`JSON.parse(localStorage.getItem('agent-monitor.power')).own`)),
  );
}

async function autoBothWays() {
  let c;
  // Auto, both effective states (read again when Settings opens).
  // What was remembered shows at once; the reading changes it.
  const effective = (e) => `document.querySelector('#preferences .power-switch')?.dataset.effective === '${e}'`;
  putMode({ mode: 'auto', effective: 'saver', since: iso(-2 * MIN), by: 'auto', reason: 'on battery' });
  await h.load(base);
  await openPrefs();
  await h.until(showing('auto') + ' && ' + effective('saver'), 8000, 50);
  c = await sw();
  h.check(
    'power: Auto on battery: Auto selected, marked as saving, named "on battery"',
    c.checked === 'auto' && c.effective === 'saver' && /on battery/.test(c.auto) && c.state === 'On battery',
    JSON.stringify(c),
  );
  putMode({ mode: 'auto', effective: 'normal', since: iso(-1 * MIN), by: 'auto', reason: 'plugged in' });
  await h.load(base);
  await openPrefs();
  await h.until(showing('auto') + ' && ' + effective('normal'), 8000, 50);
  c = await sw();
  h.check(
    'power: Auto plugged in: Auto selected, not marked as saving, named "plugged in"',
    c.checked === 'auto' && c.effective === 'normal' && /plugged in/.test(c.auto) && c.state === 'Plugged in',
    JSON.stringify(c),
  );
  await h.shot('power-' + (await theme()) + '-auto-1470');
}

async function closedAuto() {
  // With Settings closed, Auto follows what the queue's mode.json says.
  await closePrefs();
  await h.load(base);
  await sleep(1500);
  const askedBefore = calls().length;
  const onBattery = await closedOn('saver');
  const onMains = await closedOn('normal');
  h.check(
    'power: with Settings closed, Auto saves when the Mac goes on battery and stops on mains',
    onBattery && onMains,
    JSON.stringify({ onBattery, onMains }),
  );
  // Then nothing changes: nothing is written and the queue is not asked.
  await E(`(() => { window.__writes = 0; const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (k, v) { if (k === 'agent-monitor.power') window.__writes++; return set.call(this, k, v); }; })()`);
  await sleep(1000);
  // The same view again, as a server's next snapshot: heard, and still nothing to write.
  await snapshot();
  await sleep(1500);
  const idle = await E(
    `({ writes: window.__writes, requests: performance.getEntriesByType('resource').filter((e) => e.name.includes('/api/suites/mode')).length })`,
  );
  h.check(
    'power: ... without running the queue tool or asking for the mode, and writing nothing while it stays',
    calls().length === askedBefore && idle.writes === 0 && idle.requests === 0,
    JSON.stringify({ ran: calls().length - askedBefore, ...idle }),
  );
}

async function closedSaysNothing() {
  // Still closed: a load while the queue saves, and a mode.json that says nothing.
  await closedOn('saver');
  await E(`localStorage.removeItem('agent-monitor.power')`);
  await h.load(base);
  const loaded = await h.until(`document.documentElement.getAttribute('data-power') === 'saver'`, 5000, 50);
  h.check(
    'power: a page that loads with Settings closed while the queue is saving saves at once',
    loaded && !(await E(`!!document.getElementById('preferences')?.open`)),
    JSON.stringify({ loaded }),
  );
  // Whether the page, once it has heard of the file in that state, still saves as before.
  const stays = async (state) => {
    const heard = await h.until(`(async () => !!(await import('/app/store.js')).store.snapshot.suites.power.${state})()`, 5000, 50);
    await sleep(300);
    return { heard, marked: await marked(), mode: await E(`JSON.parse(localStorage.getItem('agent-monitor.power')).mode`) };
  };
  const still = (r) => r.heard && r.marked === 'saver' && r.mode === 'auto';
  unlinkSync(modeFile);
  const gone = await stays('absent');
  h.check('power: with Settings closed, a mode.json that is gone changes nothing', still(gone), JSON.stringify(gone));
  writeFileSync(modeFile, 'not a mode');
  const unusable = await stays('problem');
  h.check('power: ... and neither does one that cannot be used', still(unusable), JSON.stringify(unusable));
  await closedOn('normal');
  await openPrefs();
  await h.until(shown, 8000, 50);
}

async function onAPhone() {
  // A phone: the choice is in the dialog.
  await h.viewport(390, 844);
  await sleep(600);
  await openPrefs();
  const phone = await E(
    `(() => { const r = document.querySelector('#preferences .power-switch').getBoundingClientRect(); return { page: document.documentElement.scrollWidth <= innerWidth + 1, on: r.width > 10 && r.right <= innerWidth && r.left >= 0 }; })()`,
  );
  h.check(
    'power: on a phone the choice is on screen (in the dialog) and the page does not scroll sideways',
    phone.page && phone.on,
    JSON.stringify(phone),
  );
  await h.shot('power-' + (await theme()) + '-390');
  await h.audit('the power choice on a phone');
  await closePrefs();
  await h.viewport(1470, 900);
}

async function readsAtOnce() {
  // Another window asks at the same time.
  const both = await E(
    `import('/app/store.js').then((S) => Promise.all([0, 1, 2].map(() => S.action('/api/suites/mode', { body: { mode: '' } }).then((r) => (r.ok && r.power ? 'mode' : 'none'), (e) => e.status))))`,
  );
  h.check('power: reads made at once are all answered with the mode', both.join() === 'mode,mode,mode', JSON.stringify(both));
}

// In the page, for the asks about the power mode: as many of the next as
// window.__busy says are answered 409, and each is answered 403 while
// window.__deny is set.
const BUSY_SERVER = `(() => {
    const real = window.fetch.bind(window);
    window.__busy = Number(sessionStorage.getItem('busy') || 0);
    window.__refused = 0;
    window.fetch = (u, o) => {
      if (String(u).includes('/api/suites/mode') && window.__deny)
        return Promise.resolve(new Response('{"ok":false,"message":"Not from here."}', { status: 403, headers: { 'Content-Type': 'application/json' } }));
      if (String(u).includes('/api/suites/mode') && window.__busy > 0) {
        window.__busy--;
        window.__refused++;
        return Promise.resolve(new Response('{"ok":false,"message":"Another change is still running; try again in a moment."}', { status: 409, headers: { 'Content-Type': 'application/json' } }));
      }
      return real(u, o);
    };
  })()`;

async function busyServer() {
  let c;
  // A server that is busy keeps what was known.
  const busy = await h.page('Page.addScriptToEvaluateOnNewDocument', {
    source: BUSY_SERVER,
  });
  await h.load(base);
  await openPrefs();
  await h.until(shown, 8000, 50);
  await closePrefs();
  const known = await sw();
  await E(`window.__busy = 1; window.__refused = 0`);
  await openPrefs();
  await h.until(`window.__refused === 1`, 5000, 20);
  await sleep(100);
  c = await sw();
  h.check(
    'power: a busy server takes nothing away: the group and its choice stay, with no error',
    !c.hidden && c.checked === known.checked && !c.err,
    JSON.stringify({ known, c }),
  );
  // A click that meets a busy server is not turned away: it is asked again.
  await sleep(1500);
  const clicked = calls().length;
  await E(`window.__busy = 1; window.__refused = 0`);
  await h.click(...(await h.center(opt('saver'))));
  await h.until(`window.__refused === 1`, 5000, 20);
  await settled();
  c = await sw();
  h.check(
    'power: a choice that meets a busy server reaches the queue, with no error',
    calls()
      .slice(clicked)
      .some((x) => x.args.join(' ') === 'mode saver') &&
      c.checked === 'saver' &&
      !c.err,
    JSON.stringify({ c, sent: calls().slice(clicked) }),
  );
  await h.click(...(await h.center(opt('normal'))));
  await settled();
  await closePrefs();
  // Busy at the very first ask: the page asks again by itself.
  await E(`sessionStorage.setItem('busy', '2')`);
  await h.load(base);
  await openPrefs();
  h.check(
    'power: busy at the first asks, the group comes shortly after without anything else',
    await h.until(shown, 5000, 50),
    JSON.stringify(await E(`window.__refused`)),
  );
  await E(`sessionStorage.removeItem('busy')`);
  await closePrefs();
  return busy;
}

async function refusingServer(busy) {
  let c;
  // Refused outright, as a remote device is: the page's battery saver still works.
  putMode({ mode: 'normal', effective: 'normal', since: iso(-1 * MIN), by: 'owner', reason: 'asked' });
  await openPrefs();
  await sleep(500);
  await E(`window.__deny = true`);
  await h.click(...(await h.center(opt('saver'))));
  await h.until(`!document.querySelector('.power-err').hidden`, 5000, 50);
  c = await sw();
  h.check(
    'power: where the server refuses the device, the choice still sets the page and is marked',
    c.checked === 'saver' && c.effective === 'saver' && (await marked()) === 'saver' && c.err === 'Not from here.',
    JSON.stringify(c),
  );
  await h.click(...(await h.center(opt('auto'))));
  await sleep(500);
  c = await sw();
  h.check(
    'power: ... Auto there is chosen but claims no power source',
    c.checked === 'auto' && c.state === '' && c.auto === 'Auto',
    JSON.stringify(c),
  );
  await h.click(...(await h.center(opt('normal'))));
  await sleep(500);
  c = await sw();
  h.check('power: ... and full power too', c.checked === 'normal' && (await marked()) === null, JSON.stringify(c));
  await E(`window.__deny = false`);
  await closePrefs();
  await h.page('Page.removeScriptToEvaluateOnNewDocument', { identifier: busy.identifier });
}

async function watchOnly() {
  // Watch-only: no command, no switch.
  const dir2 = path.join(h.work, 'queue2');
  mkdirSync(dir2, { recursive: true });
  writeFileSync(path.join(dir2, 'queue.json'), readFileSync(path.join(dir, 'queue.json')));
  writeFileSync(
    path.join(dir2, 'mode.json'),
    JSON.stringify({ mode: 'saver', effective: 'saver', since: iso(-4 * MIN), by: 'owner', reason: 'on battery' }),
  );
  const quietFrom = h.problems.length;
  const srv2 = await h.serve(bin, ['-config', h.writeConfig('power-watch', CONFIG(dir2, null))]);
  base2 = srv2.base;
  await h.load(base2);
  await sleep(1500);
  await openPrefs();
  h.check('power: without a queue command there are Full and Saver alone', (await offered()) === 'normal,saver', await offered());
  h.check(
    'power: ... the server says so up front (features.powerMode off) and the page made no failing request',
    (await E(`(async () => (await import('/app/store.js')).store.snapshot.app.features.powerMode === false)()`)) &&
      h.problems.length === quietFrom,
    JSON.stringify(h.problems.slice(quietFrom, quietFrom + 3)),
  );
  const refused = await E(
    `import('/app/store.js').then((S) => S.action('/api/suites/mode', { body: { mode: 'normal' } }).then(() => 'ok', (e) => e.status))`,
  );
  h.check('power: ... and the server refuses a change even with the token', refused === 409, String(refused));
}

async function savingPage() {
  let c;
  // Without a queue the choice is the page's own.
  h.check('power: full power marks nothing on the page', (await marked()) === null && (await sw()).checked === 'normal');
  await closePrefs();
  await sleep(2500);
  const atFull = await rates();
  const fullElements = await elements();
  const fullSpinners = await spinners();
  await openPrefs();
  await h.click(...(await h.center(opt('saver'))));
  c = await sw();
  h.check('power: Saver is chosen at once', c.checked === 'saver' && (await marked()) === 'saver' && !c.err, JSON.stringify(c));
  await closePrefs();
  await sleep(500);
  const saved2 = await rates();
  const savedElements = await elements();
  const savedSpinners = await spinners();
  h.check(
    'power: saving, every spinner and pulsing ring turns in 8 steps, and smoothly at full power',
    savedSpinners.every((t) => t === 'steps(8)') && fullSpinners.every((t) => !t.startsWith('steps')),
    JSON.stringify({ full: fullSpinners, saver: savedSpinners }),
  );
  h.check(
    'power: saving, every movement of a slime drawn as a page element goes in steps, none at full power',
    !savedElements.canvas && !savedElements.smooth.length && savedElements.stepped > 20 && !fullElements.stepped,
    JSON.stringify({ full: fullElements, saver: savedElements }),
  );
  return { atFull, saved: saved2, fullElements, savedElements };
}

async function savingMovements({ atFull, saved: saved2, fullElements, savedElements }) {
  h.check(
    'power: saving, such a slime still moves, a few steps a second',
    savedElements.places >= 4 && savedElements.places <= 16 && fullElements.places > 3 * savedElements.places,
    JSON.stringify({ full: fullElements.places, saver: savedElements.places }),
  );
  h.check(
    'power: saving, the bounce under the pointer and the movements the canvas reads stay smooth',
    savedElements.hovered === 'ease-in-out' && savedElements.sampled === 'ease-in-out',
    JSON.stringify({ hovered: savedElements.hovered, sampled: savedElements.sampled }),
  );
  h.check(
    'power: saving, the slimes are still drawn, at most half as often as at full power',
    saved2.frames >= 5 && saved2.frames <= atFull.frames / 2,
    JSON.stringify({ full: atFull, saver: saved2 }),
  );
  h.check(
    'power: saving, data the server does not push is asked for less often',
    saved2.reads >= 1 && saved2.reads <= atFull.reads / 2,
    JSON.stringify({ full: atFull, saver: saved2 }),
  );
}

async function keptAndFollowed() {
  let c;
  await h.load(base2);
  h.check('power: the choice is kept over a reload', (await marked()) === 'saver');
  // What another window of the page does: it writes the choice, and this one hears of it.
  await openPrefs();
  await E(
    `localStorage.setItem('agent-monitor.power', JSON.stringify({ mode: 'normal', saving: false })); window.dispatchEvent(new StorageEvent('storage', { key: 'agent-monitor.power' }))`,
  );
  c = await sw();
  h.check(
    'power: a choice made in another window is followed at once',
    (await marked()) === null && c.checked === 'normal',
    JSON.stringify(c),
  );
  await closePrefs();
}

async function strictServer() {
  // The server is strict.
  await h.load(base);
  await openPrefs();
  await h.until(shown, 6000, 50);
  h.check(
    'power: with the queue command the snapshot says powerMode is on',
    await E(`import('/app/store.js').then((S) => S.store.snapshot.app.features.powerMode === true)`),
  );
  const bad = await E(
    `import('/app/store.js').then((S) => Promise.all(['turbo', 'normal; id', 'Saver'].map((m) => S.action('/api/suites/mode', { body: { mode: m } }).then(() => 'ok', (e) => e.status))))`,
  );
  const noToken = await E(
    `fetch('/api/suites/mode', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"mode":"normal"}' }).then((r) => r.status)`,
  );
  h.check(
    'power: only normal, saver or auto run (anything else is refused with 400), and a request without the token is refused',
    bad.join() === '400,400,400' && noToken >= 400,
    JSON.stringify({ bad, noToken }),
  );
}

async function noQueueFolder() {
  // Without a queue folder there is no switch.
  const srv3 = await h.serve(bin, ['-example', 'studio']);
  await h.load(srv3.base);
  await sleep(1500);
  await openPrefs();
  h.check('power: without suites.dir there are Full and Saver alone', (await offered()) === 'normal,saver', await offered());
  const problems = h.problems.filter((p) => !/api\/suites\/mode/.test(p));
  h.check('no console errors, exceptions or CSP violations', problems.length === 0, problems.slice(0, 3).join(' | '));
}

Harness.main(async (harness) => {
  h = harness;
  const tool = queueFolder();
  bin = h.build();
  const srv = await h.serve(bin, ['-config', h.writeConfig('power', CONFIG(dir, tool))]);
  base = srv.base;
  await firstOpening();
  await fullPower();
  await icons();
  await powerGroup();
  await sameGapAsLook();
  await askedOnce();
  await onlyWhileOpen();
  await byTheMouse();
  await byTheKeyboard();
  await refusalShown();
  await autoBothWays();
  await closedAuto();
  await closedSaysNothing();
  await onAPhone();
  await readsAtOnce();
  await refusingServer(await busyServer());
  await watchOnly();
  await savingMovements(await savingPage());
  await keptAndFollowed();
  await strictServer();
  await noQueueFolder();
});
