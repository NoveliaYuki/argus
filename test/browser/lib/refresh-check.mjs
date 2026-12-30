// One press of Refresh, with the server's answer held back for a while: each
// source is read once, after the answer, whatever the stream says meanwhile; a
// change that no reading covers is read once; a press that fails holds nothing.
// Runs in the bar's check, or alone: bar.mjs --press.

import { sleep } from './harness.mjs';

// The invented team moves with the clock, so the server tells of the pipeline
// every two seconds by itself. Such a word, newer than the answer, is a change
// of its own and is kept from the page here; all others come through, but for
// the one source ("deaf") whose words a check takes away.
const EARS = `(() => {
  const listen = EventSource.prototype.addEventListener;
  EventSource.prototype.addEventListener = function (name, fn) {
    return listen.call(this, name, !['pipeline', 'usage'].includes(name) ? fn : (e) => {
      const t = window.__press;
      if (t && (t.deaf === name || name === 'pipeline' && t.answered && t.answer && JSON.parse(e.data).rev > t.answer.rev)) return;
      fn(e);
    });
  };
})();`;

// What the steps share: the page, the moves to each thing read, and one press
// of Refresh with its answer held back.
function context(h, { base, go, doc, section, atList }) {
  const E = (x) => h.evaluate(x);
  const load = async () => {
    await h.page('Page.navigate', { url: 'about:blank' });
    h.check('the page loads for the presses', await h.load(base), h.problems.join(' / '));
  };
  const pressed = (delay, /** @type {string | { before?: string, after?: string }} */ during = '', { fail = false, wait = 800 } = {}) =>
    E(`(async () => {
    const t = window.__press, nap = (ms) => new Promise((r) => setTimeout(r, ms));
    Object.assign(t, { seen: [], delay: ${delay}, fail: ${fail}, answered: 0 });
    ${/** @type {{ before?: string }} */ (during).before || ''}
    document.getElementById('tb-refresh').click();
    ${/** @type {{ after?: string }} */ (during).after || (typeof during === 'string' ? during : '')}
    while (!t.answered) await nap(10);
    await nap(${wait});
    return t.seen.map((x) => ({ url: x.url, late: x.at >= t.answered }));
  })()`);
  const lookOf = (name) => E(`import('/app/look.js').then((m) => m.setLook('${name}'))`);
  const drawerOpen = `!document.querySelector('.ag-drawer').hidden && !!document.querySelector('.ag-drawer .ag-dr-sec')`;
  const openWorker = `document.querySelector('.ag-box[data-id="w:J-91"] .ag-open').click();`;
  const openPanel = async () => {
    await go('#/agents', atList('agents'));
    await sleep(500);
    await E(openWorker);
    await h.until(drawerOpen, 8000);
  };
  const at = (hash, ready) => () => go(hash, ready);
  return { h, E, go, doc, section, atList, load, pressed, lookOf, openWorker, openPanel, at };
}

// One read per source per press, though the server also tells the stream of
// every source it read. The answer is held back for a while, and everything
// asked from the press until well after the answer counts.
async function holdAnswer(E) {
  await E(`(() => {
    const real = window.fetch;
    const t = window.__press = { seen: [], delay: 0, slow: '', answer: null, answered: 0, fail: false };
    window.fetch = async (u, o) => {
      const url = String(u), at = performance.now();
      if (url === '/api/refresh') {
        if (t.fail) { await new Promise((r) => setTimeout(r, t.delay)); t.answered = performance.now(); throw new Error('invented failure'); }
        const res = await real(u, o);
        t.answer = await res.clone().json();
        await new Promise((r) => setTimeout(r, t.delay));
        t.answered = performance.now();
        return res;
      }
      if (!(o && o.method) && url !== '/api/session') t.seen.push({ at, url: url.startsWith('/') ? url : '/' + url });
      if (t.slow && url === t.slow) { t.slow = ''; await new Promise((r) => setTimeout(r, 600)); }
      return real(u, o);
    };
    window.__restore = () => { window.fetch = real; };
  })()`);
}

// Each thing that can be open reads each of its sources once for one press.
async function eachReadsOnce(c) {
  const { doc, section, note, openPanel, at } = c;
  for (const [name, open, own] of /** @type {[string, () => Promise<unknown>, string][]} */ ([
    ['a task', at('#/agents/task/T-41', doc('task')), '/api/v3/task/T-41'],
    ['a worker', at('#/agents/job/J-91', doc('job')), '/api/v3/job/J-91'],
    ['a coordinator', at('#/agents/coordinator/North', doc('coordinator')), '/api/v3/memory/graph'],
    ['the worker panel', openPanel, '/api/v3/job/J-91'],
    ['Memory', at('#/memory/' + encodeURIComponent(note), section('memory')), '/api/v3/memory/graph'],
    ['Usage', at('#/usage', section('usage')), '/api/v3/usage'],
    ['System', at('#/system', section('system')), '/api/v3/system'],
  ])) {
    await readsOnce(c, name, open, own);
  }
}

async function readsOnce(c, name, open, own) {
  const { h, E, pressed } = c;
  for (const delay of [0, 400, 1500]) {
    await open();
    await sleep(1000);
    const gets = await pressed(delay);
    const urls = gets.map((x) => x.url);
    const twice = urls.filter((u, i) => urls.indexOf(u) !== i),
      early = gets.filter((x) => !x.late).map((x) => x.url);
    h.check(
      `${name}, answer after ${delay} ms: one press of Refresh reads each thing once, after the answer`,
      twice.length === 0 &&
        early.length === 0 &&
        urls.includes(own) &&
        urls.includes('/api/v3/pipeline') &&
        (name !== 'Memory' || urls.some((u) => u.startsWith('/api/v3/memory/note'))),
      JSON.stringify({ twice, early, urls }),
    );
  }
  if (name === 'the worker panel') await E(`document.querySelector('.ag-dr-close, .ag-drawer button').click()`);
}

// A reading under way at the press, and a panel opened during one.
async function readingsUnderWay(c) {
  const { h, E, go, section, atList, pressed, openWorker } = c;
  // A reading under way at the press is old: one more follows the answer, also
  // when the stream says nothing of it.
  await go('#/usage', section('usage'));
  await sleep(1000);
  const under = (
    await pressed(0, { before: `t.slow = '/api/v3/usage'; t.deaf = 'usage'; document.dispatchEvent(new Event('visibilitychange'));` })
  ).filter((x) => x.url === '/api/v3/usage');
  await E(`window.__press.deaf = ''`);
  h.check(
    'a reading begun before the press is followed by one after the answer',
    under.length === 2 && !under[0].late && under[1].late,
    JSON.stringify(under),
  );

  // The panel's own first reading does not wait for the answer.
  await go('#/agents', atList('agents'));
  await sleep(1500);
  // The panel's first reading is marked as clicked ("?click").
  const panel = (await pressed(1500, `await nap(200); ${openWorker}`)).filter((x) => x.url.split('?')[0] === '/api/v3/job/J-91');
  h.check(
    'a worker panel opened during a Refresh reads at once, and once more after the answer',
    panel.length === 2 && !panel[0].late && panel[1].late,
    JSON.stringify(panel),
  );
  await E(`document.querySelector('.ag-dr-close, .ag-drawer button').click()`);
}

// A source of its own that only the stream tells of, and what was read of it.
function ownSource(c) {
  const { E, pressed } = c;
  const told = (delay, o) =>
    pressed(delay, `window.__mine.reads.length = 0; await nap(50); window.__mine.tell({}); window.__mine.tell({});`, o);
  const mine = () => E(`window.__mine.reads.map((x) => x >= window.__press.answered)`);
  const next = (data) =>
    E(
      `(async () => { const m = window.__mine, a = window.__press.answer; m.reads.length = 0; m.tell(${data}); await new Promise((r) => setTimeout(r, 600)); return m.reads.length; })()`,
    );
  return { told, mine, next };
}

// A press that fails, and one that gets no answer at all.
async function failedPress(c, { told, mine, next }) {
  const { h, E } = c;
  await told(400, { fail: true });
  h.check(
    'a press that fails lets go of what it held',
    JSON.stringify(await mine()) === '[true]' && (await next('{}')) === 1,
    JSON.stringify(await mine()),
  );
  await h.until(`document.getElementById('tb-refresh').getAttribute('aria-busy') === 'false'`, 16000);
  // No answer at all: the round ends after 15 s.
  await E(
    `(() => { window.__press.fail = true; window.__press.delay = 17000; window.__mine.reads.length = 0; document.getElementById('tb-refresh').click(); setTimeout(() => window.__mine.tell({}), 50); })()`,
  );
  await sleep(2000);
  const heldBack = await E('window.__mine.reads.length');
  h.check(
    'a press without an answer lets go of what it held when its time is over',
    heldBack === 0 && (await h.until('window.__mine.reads.length === 1', 15000)) && (await next('{}')) === 1,
    String(heldBack),
  );
}

// What the stream tells during and after a press, of that source.
async function streamSource(c) {
  const { h, E } = c;
  // A source no reading of the round covers, told of by the stream.
  await E(`import('/app/store.js').then((S) => {
    const mine = window.__mine = { reads: [], tell: (d) => S.inject('invented', d) };
    mine.loop = S.follow('invented', () => { mine.reads.push(performance.now()); }, 60000);
    return mine.loop.start();
  })`);
  const { told, mine, next } = ownSource(c);
  await told(400);
  h.check(
    'a change told during a press that no reading of the round covers is read once, after the answer',
    JSON.stringify(await mine()) === '[true]',
    JSON.stringify(await mine()),
  );
  h.check('a word from before the answer that comes late is not read again', (await next('{ epoch: a.epoch, rev: a.rev }')) === 0);
  h.check('a change after the answer is read', (await next('{ epoch: a.epoch, rev: a.rev + 1 }')) === 1);
  // The same for a source the round reads, in the first moments after it did.
  await E(
    `import('/app/shell.js').then((S) => { const l = window.__mine.loop; window.__mine.leave = S.onRefresh('invented/data', () => (l.reread || l.now)()); })`,
  );
  await told(400, { wait: 60 });
  h.check('the round read it once', JSON.stringify(await mine()) === '[true]', JSON.stringify(await mine()));
  h.check('a change told just after the round read is read once more', (await next('{ epoch: a.epoch, rev: a.rev + 1 }')) === 1);
  await E('void window.__mine.leave()');
  await failedPress(c, { told, mine, next });
}

/**
 * Checks one press of Refresh while the server's answer is held back: each
 * source is read once, after the answer, also for what the stream says
 * meanwhile, and a press that fails or gets no answer lets go of what it held.
 * @param {import('./harness.mjs').Harness} h
 * @param {{ base: string, go: any, doc: any, section: any, atList: any }} page where
 *   it is and how bar.mjs moves through it
 */
export async function checkPress(h, { base, go, doc, section, atList }) {
  const c = context(h, { base, go, doc, section, atList });
  const { E, lookOf, load } = c;
  const ears = await h.page('Page.addScriptToEvaluateOnNewDocument', { source: EARS });
  await load();
  await holdAnswer(E);
  Object.assign(c, { note: await E(`fetch('/api/v3/memory/graph').then((r) => r.json()).then((g) => g.nodes[0].id)`) });
  await lookOf('professional');
  await eachReadsOnce(c);
  await readingsUnderWay(c);

  await streamSource(c);
  await sleep(3000);
  await E(`window.__mine.loop.stop(), window.__restore(), document.getElementById('tb-refresh').click()`);
  await h.until(
    `document.getElementById('tb-refresh').getAttribute('aria-busy') === 'false' && document.getElementById('tb-refresh').dataset.failed === 'false'`,
    16000,
  );
  await lookOf('slimes');
  await sleep(600);
  await h.page('Page.removeScriptToEvaluateOnNewDocument', { identifier: ears.identifier });
  await load();
}
