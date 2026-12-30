// Pull down to refresh (web/app/pull-refresh.js) under a finger, for
// mobile-pages.mjs: what a pull shows and asks for when it is let go, a second
// pull while the data is read, a reading that fails, a reader that rejects,
// the touches that are no pull. The reader's request is held, so nothing here
// depends on how fast it is answered.

import { sleep } from './harness.mjs';
import { fingers, PHONES } from './touch.mjs';

/**
 * What the pulls share: the phone, the held requests of the two readers, what
 * the pill says, and the finger's moves.
 * @param {any} h
 * @param {Awaited<ReturnType<typeof import('./phone-page.mjs').phonePage>>} phone
 */
function context(h, phone) {
  const E = (x) => h.evaluate(x);
  const { open, touch } = phone;

  // The requests of the two readers, held while `hold.on`.
  const held = [];
  const hold = { on: false };
  const asked = () => held.map((r) => new URL(r.request.url).pathname).join(' ');
  const answer = async (status = 0) => {
    hold.on = false;
    for (const { requestId } of held.splice(0)) {
      if (status) await h.page('Fetch.fulfillRequest', { requestId, responseCode: status, body: '' });
      else await h.page('Fetch.continueRequest', { requestId });
    }
  };

  const pill = () =>
    E(
      `(() => { const p = document.querySelector('.ptr'); return p ? p.dataset.state + (p.textContent ? ': ' + p.textContent : '') : 'none'; })()`,
    );
  const hidden = async () => ['none', 'idle'].includes(await pill());
  const done = () => E('window.__refreshed');
  const at = async (hash) => {
    hold.on = false;
    await open(hash);
    await E(`window.__refreshed = 0; document.addEventListener('am:refreshed', () => window.__refreshed++); 0`);
    held.length = 0;
    hold.on = true;
  };
  const x = 200;
  const y = 200;
  // A pull counts only from the top. Waits for the page to be there and to
  // stay: a finger lifted while it moves can fling the page on for a moment.
  const still = () =>
    h.until(
      `new Promise((r) => { const b = document.querySelector('.section.is-current .section-body'); b.scrollTop = 0; setTimeout(() => r(b.scrollTop === 0), 300); })`,
      8000,
    );
  // A finger from (x, y) through each place; it stays down.
  const drag = async (...places) => {
    await still();
    await touch('touchStart', x, y);
    for (const [dx, dy] of places) {
      await touch('touchMove', x + dx, y + dy);
      await sleep(16);
    }
  };
  const lift = async (dy = 0) => {
    await sleep(150);
    await touch('touchEnd', x, y + dy);
    await sleep(100);
  };
  return { ...phone, h, E, held, hold, asked, answer, pill, hidden, done, at, x, y, still, drag, lift };
}

// A short pull, a whole one, a second one meanwhile and one after the answer.
async function pullsOn(c, hash, reader) {
  const { h, E, at, drag, pill, lift, hidden, held, asked, till, answer, done, rest, hold } = c;
  const tag = `pull to refresh on ${hash}`;
  await at(hash);

  await drag([0, 20], [0, 40]);
  h.check(`${tag}: a short pull says to pull`, (await pill()) === 'pull: Pull to refresh', await pill());
  await lift(40);
  h.check(
    `${tag}: let go short of the mark, it goes and nothing is read`,
    (await hidden()) && held.length === 0,
    (await pill()) + ' ' + asked(),
  );

  await drag([0, 40], [0, 90], [0, 140]);
  h.check(`${tag}: past the mark it says to let go`, (await pill()) === 'ready: Release to refresh', await pill());
  await lift(140);
  await till(() => held.length > 0);
  h.check(
    `${tag}: let go, it says Refreshing and the page's own reader is asked`,
    (await pill()) === 'busy: Refreshing' && asked() === reader,
    (await pill()) + ' ' + asked(),
  );
  await h.shot(`pull-busy-${hash.slice(2)}`);

  await drag([0, 40], [0, 140]);
  const during = await pill();
  await lift(140);
  await E(`import('/app/pull-refresh.js').then((m) => { m.pullRefresh(); })`);
  h.check(
    `${tag}: a second pull while it reads is ignored`,
    during === 'busy: Refreshing' && (await pill()) === 'busy: Refreshing' && asked() === reader,
    during + ' ' + asked(),
  );

  // The second reading fails, the first is answered.
  await answer(hash === '#/agents' ? 500 : 0);
  h.check(
    `${tag}: ${hash === '#/agents' ? 'a reading that fails' : 'the answer'} ends it, said once`,
    await till(async () => (await hidden()) && (await done()) === 1),
    (await pill()) + ' ' + (await done()),
  );
  await rest();
  hold.on = true;
  await drag([0, 40], [0, 140]);
  await lift(140);
  await till(() => held.length > 0);
  h.check(`${tag}: after that the next pull reads again`, asked() === reader, asked());
  await answer();
  await till(async () => (await hidden()) && (await done()) === 2);
}

// Touches that are no pull, and one the system takes away.
async function noPullsOn(c, hash) {
  const { h, at, drag, pill, lift, hidden, held, asked, answer } = c;
  const tag = `pull to refresh on ${hash}`;
  // Touches that are no pull: upwards or sideways first, then down.
  for (const [name, first] of [
    ['upwards', [0, -20]],
    ['sideways', [40, 8]],
  ]) {
    await at(hash);
    await drag(first, [first[0], 140]);
    const seen = await pill();
    await lift(140);
    h.check(
      `${tag}: a touch that first goes ${name} is let go of`,
      ['none', 'idle'].includes(seen) && (await hidden()) && held.length === 0,
      seen + ' ' + asked(),
    );
    await answer();
  }

  await at(hash);
  await drag([0, 40], [0, 140]);
  await h.page('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
  await sleep(100);
  h.check(`${tag}: a touch the system takes away reads nothing`, (await hidden()) && held.length === 0, (await pill()) + ' ' + asked());
  await answer();
}

// Both readers catch a failed request themselves. For one that rejects, the
// timer call that begins the reading is made to throw, once.
async function rejectingReader(c) {
  const { h, E, hold, at, drag, lift, till, hidden, done, pill } = c;
  await at('#/usage');
  hold.on = false;
  await E(
    `(() => { const clear = window.clearTimeout; window.__rejected = 0; window.clearTimeout = (t) => { if (!new Error().stack.includes('/v3/work-store.js')) return clear(t); window.clearTimeout = clear; window.__rejected++; throw new Error('the reader rejects'); }; })(); 0`,
  );
  await drag([0, 40], [0, 140]);
  await lift(140);
  const gone = await till(async () => (await hidden()) && (await done()) === 1);
  h.check(
    'pull to refresh: a reader that rejects ends it, said once',
    gone && (await E('window.__rejected')) === 1,
    (await pill()) + ' ' + (await done()) + ' ' + (await E('window.__rejected')),
  );
}

// A second finger ends the pull: its pill must not stay. No finger moves
// while two are down, and this comes last: Chrome sends no more touches to a
// tab that has pinched and then loaded another document.
async function secondFinger(c) {
  const { h, at, x, y, pill, hidden, held, asked } = c;
  await at('#/usage');
  const hands = fingers(h);
  await hands.down(0, x, y);
  await hands.move({ 0: [x, y + 140] }, 4);
  const before = await pill();
  await hands.down(1, x + 100, y);
  await hands.up();
  h.check(
    'pull to refresh: a second finger takes the pill away and reads nothing',
    before === 'ready: Release to refresh' && (await hidden()) && held.length === 0,
    before + ' then ' + (await pill()) + ' ' + asked(),
  );
}

/**
 * Checks pull to refresh under a finger.
 * @param {any} h the check's Harness, its browser started
 * @param {Awaited<ReturnType<typeof import('./phone-page.mjs').phonePage>>} phone
 */
export async function pulls(h, phone) {
  const c = context(h, phone);
  const problems = h.problems.length;
  await c.device(...PHONES[0]);

  h.cdp.on((msg) => {
    if (msg.sessionId !== h.session || msg.method !== 'Fetch.requestPaused') return;
    if (c.hold.on) c.held.push(msg.params);
    else h.page('Fetch.continueRequest', { requestId: msg.params.requestId }).catch(() => {});
  });
  await h.page('Fetch.enable', { patterns: [{ urlPattern: '*/api/work' }, { urlPattern: '*/api/v3/pipeline*' }] });

  for (const [hash, reader] of [
    ['#/usage', '/api/work'],
    ['#/agents', '/api/v3/pipeline'],
  ]) {
    await pullsOn(c, /** @type {string} */ (hash), reader);
    await noPullsOn(c, /** @type {string} */ (hash));
  }

  await rejectingReader(c);
  await secondFinger(c);
  await c.answer();
  await h.page('Fetch.disable');

  const unwanted = h.problems.slice(problems).filter((p) => !/status of 500/.test(p));
  h.check("pull to refresh: no console error but the failed reading's own", unwanted.length === 0, JSON.stringify(unwanted.slice(0, 4)));
}
