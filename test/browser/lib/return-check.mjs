// The way back to the diagram, from an opened document and from another page
// (opened.mjs, on the Slimes look). The frame that shows it again only shows it:
// it is put in reach and takes the focus in the frame after, and none of that has
// its cards and slimes styled again. A key or a press that comes before that is not
// lost and lands where it would have.
import { sleep } from './harness.mjs';
import { fingers } from './touch.mjs';

// Out of sight the diagram is out of reach, by nothing its cards and slimes are styled again for.
async function keptAway(h, name, node) {
  const kept = await h.evaluate(`(async () => {
    const node = document.querySelector('${node}'), box = document.querySelector('.ag-boxes');
    const stops = () => [...node.querySelectorAll('a[href], button, input, textarea, select, [tabindex]')].filter((n) => n.tabIndex >= 0).length;
    const got = { stops: stops(), read: !node.closest('[aria-hidden="true"]'), inert: !!document.querySelector('.ag-cv').closest('[inert]') };
    const late = box.appendChild(document.createElement('a'));
    late.href = '#/agents';
    await Promise.resolve();
    got.late = late.tabIndex;
    late.remove();
    const cv = getComputedStyle(document.querySelector('.ag-cv'));
    got.style = [cv.visibility, cv.contentVisibility || 'visible'].join();
    return got;
  })()`);
  h.check(
    `behind ${name}: Tab stops nowhere on the diagram, nor on what is drawn into it, and it is not read out`,
    kept.stops === 0 && kept.late === -1 && !kept.read,
    JSON.stringify(kept),
  );
  h.check(
    `behind ${name}: nothing that has its nodes styled again keeps it out of reach`,
    !kept.inert && kept.style === 'visible,visible',
    JSON.stringify(kept),
  );
}

/**
 * What the steps of the way back share: the two ways, leaving by one, coming
 * back with the diagram held out of reach, and what is pressed on it.
 * @param {import('./harness.mjs').Harness} h
 */
function context(h) {
  const E = (x) => h.evaluate(x);
  const ways = [
    ['an opened document', '#/agents/task/T-41', '.ag-canvas'],
    ['another page', '#/usage', '#section-agents'],
  ];
  const leave = async (to) => {
    await E(`location.hash = ${JSON.stringify(to)}`);
    await h.until(
      to === '#/usage'
        ? `document.querySelector('#section-agents').hasAttribute('data-behind')`
        : `document.querySelector('.ag-canvas').hasAttribute('data-behind') && !!document.querySelector('.dc-sec')`,
      10000,
    );
    await sleep(300);
  };
  // The frame that puts it in reach is held back, so that what is pressed comes before it.
  const held = async (back) => {
    await E(
      `(() => { const raf = window.requestAnimationFrame; window.__let = () => { window.requestAnimationFrame = raf; }; window.requestAnimationFrame = (f) => (f.name === 'shown' ? 0 : raf.call(window, f)); })()`,
    );
    await back();
    await h.until(`location.hash === '#/agents'`, 5000);
    await sleep(150);
    return E(`!!document.querySelector('.ag-canvas').closest('[data-behind]')`);
  };
  const middle = (x) => E(`(() => { const r = ${x}.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
  const zoom = `document.querySelector('.ag-zoomword').textContent`;
  const link = `document.querySelector('.ag-box[data-type="worker"] .ag-open')`;
  const slime = `document.querySelector('.ag-box[data-type="coordinator"] .mascot')`;
  const back = () => E(`location.hash = '#/agents'`);
  const look = (to) =>
    E(
      `(localStorage.setItem('agent-monitor.look', '"${to}"'), window.dispatchEvent(new StorageEvent('storage', { key: 'agent-monitor.look' })))`,
    );
  const out = `!!document.querySelector('.ag-canvas').closest('[data-behind]')`;
  // A link of the rail, outside the diagram, to hold the focus where it may.
  const rail = `document.querySelector('a[href="#/usage"]')`;
  const inReach = async () => {
    await back();
    return h.until(`location.hash === '#/agents' && !${out}`, 3000);
  };
  const plus = `document.querySelector('.ag-controls [aria-label="Zoom in"]')`;
  return { h, E, ways, leave, held, middle, zoom, link, slime, back, look, out, rail, inReach, plus };
}

// Back by each way: the diagram is shown first and put in reach a frame later.
async function shownThenReached(c) {
  const { h, E, ways, leave } = c;
  for (const [name, to, node] of ways) {
    await leave(to);
    h.check(
      `back from ${name}: until then no script can focus a card`,
      await E(`(() => { const a = document.querySelector('.ag-open'); a.focus(); return document.activeElement !== a; })()`),
    );
    await keptAway(h, name, node);
    const got = await E(`(async () => {
      // As if the same answer had been read again meanwhile.
      (await import(new URL('v3/data.js', location.href).href)).pipe.at++;
      const node = document.querySelector('${node}'), cv = document.querySelector('.ag-cv');
      const now = () => [node.hasAttribute('data-behind') ? 'out' : 'in', node.contains(document.activeElement) ? 'focus' : ''].join(' ').trim();
      const got = { measured: 0, heard: [], named: [] };
      const wide = Object.getOwnPropertyDescriptor(Element.prototype, 'clientWidth');
      Object.defineProperty(Element.prototype, 'clientWidth', { configurable: true, get() { if (this === cv) got.measured++; return wide.get.call(this); } });
      const add = window.addEventListener;
      window.addEventListener = function (type, ...rest) { got.heard.push(type); return add.call(window, type, ...rest); };
      const changed = new Set(), note = (list) => list.forEach((r) => changed.add(r.attributeName));
      const watch = new MutationObserver(note);
      for (let n = cv.parentElement; n; n = n.parentElement) watch.observe(n, { attributes: true });
      return new Promise((done) => {
        add.call(window, 'hashchange', () => {
          note(watch.takeRecords());
          watch.disconnect();
          Object.defineProperty(Element.prototype, 'clientWidth', wide);
          delete window.addEventListener;
          const rules = [...document.styleSheets].flatMap((s) => [...s.cssRules]).map((r) => r.cssText).join(' ');
          got.named = [...changed].filter((a) => new RegExp('\\\\.ag-cv[^ ,{]*\\\\[' + a + '\\\\b').test(rules));
          got.call = now();
          requestAnimationFrame(() => {
            got.shown = now();
            requestAnimationFrame(() => { got.after = now(); done(got); });
          });
        }, { once: true });
        location.hash = '#/agents';
      });
    })()`);
    h.check(
      `back from ${name}: the diagram is shown first, then in the next frame put in reach with the focus`,
      got.call === 'out' && got.shown === 'out' && got.after === 'in focus',
      JSON.stringify(got),
    );
    h.check(
      `back from ${name}: the same answer read again is not drawn before the diagram is shown`,
      got.measured === 0,
      JSON.stringify(got),
    );
    h.check(`back from ${name}: nothing changes above the diagram that its own rules hang on`, !got.named.length, JSON.stringify(got));
    // WebKit styles the whole page again for the first and the last of these.
    h.check(
      `back from ${name}: no wheel or touch is listened for on the window`,
      !got.heard.some((t) => /^(wheel|mousewheel|touch|gesture)/.test(t)),
      JSON.stringify(got),
    );
    await sleep(200);
  }
}

// A card, a button and a slime pressed before the diagram is in reach.
async function pressedEarly(c) {
  const { h, E, ways, leave, held, middle, zoom, link, slime, back } = c;
  for (const [name, to] of ways) {
    await leave(to);
    let early = await held(back);
    const [at, href] = await E(
      `(() => { const a = ${link}, r = a.getBoundingClientRect(); return [[r.right - 20, r.top + r.height / 2], a.getAttribute('href')]; })()`,
    );
    await h.click(at[0], at[1]);
    h.check(
      `back from ${name}: a card pressed before the diagram is in reach opens`,
      early && (await h.until(`location.hash === ${JSON.stringify(href)}`, 3000)),
      JSON.stringify([early, href, await E(`location.hash`)]),
    );
    await E(`__let()`);

    await leave(to);
    early = await held(back);
    const was = parseInt(await E(zoom), 10);
    const plus = await middle(`document.querySelector('.ag-controls [aria-label="Zoom in"]')`);
    await h.click(plus[0], plus[1]);
    await sleep(600);
    const is = parseInt(await E(zoom), 10);
    h.check(
      `back from ${name}: a button pressed before that is pressed once`,
      early && Math.abs(is - was * 1.3) <= 1.5,
      JSON.stringify([early, was, is]),
    );
    h.check(
      `back from ${name}: ...and the focus stays with the diagram`,
      await E(`document.querySelector('.ag-cv').contains(document.activeElement)`),
      await E(`document.activeElement.id || document.activeElement.className`),
    );
    await E(`__let()`);
    const minus = await middle(`document.querySelector('.ag-controls [aria-label="Zoom out"]')`);
    await h.click(minus[0], minus[1]);
    await sleep(600);

    await leave(to);
    early = await held(back);
    const body = await middle(slime);
    await h.click(body[0], body[1]);
    h.check(
      `back from ${name}: a slime pressed before that jumps and opens nothing`,
      early && (await h.until(`${slime}.classList.contains('m-joy')`, 1000, 20)) && (await E(`location.hash`)) === '#/agents',
      JSON.stringify([early, await E(`[${slime}.className, location.hash]`)]),
    );
    await E(`__let()`);
    await sleep(1500);
  }
}

// Opened with the keys, left with Escape, and Enter at once: the same card again.
async function enterAtOnce(c) {
  const { h, E, held, link } = c;
  await E(`${link}.focus()`);
  const own = await E(`${link}.getAttribute('href')`);
  await h.key('Tab');
  await h.key('Tab', { shift: true });
  await h.key('Enter');
  await h.until(`location.hash === ${JSON.stringify(own)} && !!document.querySelector('.dc-sec')`, 10000);
  await sleep(300);
  const early = await held(() => h.key('Escape'));
  await h.key('Enter');
  h.check(
    'Enter pressed before the diagram is in reach opens the card the focus goes back to',
    early && (await h.until(`location.hash === ${JSON.stringify(own)}`, 3000)),
    JSON.stringify([early, own, await E(`location.hash`)]),
  );
  await E(`__let()`);
  await h.key('Escape');
  await h.until(`location.hash === '#/agents' && !document.querySelector('.ag-canvas').closest('[data-behind]')`, 5000);
  await sleep(300);
}

// What the server says anew while the diagram is away is on it after the return.
async function cameMeanwhile(c) {
  const { h, E, ways, leave } = c;
  const names = `[...document.querySelectorAll('.ag-box[data-type="coordinator"] .ag-open')].map((a) => a.getAttribute('aria-label').split(', ')[0])`;
  for (const [name, to] of ways) {
    await leave(to);
    const got = await E(`(async () => {
      const data = await import(new URL('v3/data.js', location.href).href);
      const real = window.fetch;
      window.fetch = async (url, options) => {
        const answer = await real(url, options);
        if (!answer.ok || !String(url).includes('api/v3/pipeline')) return answer;
        const body = await answer.json();
        body.lanes.find((l) => l.name === 'North').name = 'Zenith';
        return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
      };
      window.__unchange = async () => { window.fetch = real; await data.refresh(); };
      const before = ${names};
      await data.refresh();
      return new Promise((done) => {
        window.addEventListener('hashchange', () => {
          // Shown, put in reach, then drawn: one frame each, and this is the one after.
          requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => done({ before, after: ${names} }))));
        }, { once: true });
        location.hash = '#/agents';
      });
    })()`);
    h.check(
      `back from ${name}: what came while away is on the diagram`,
      got.before.includes('Coordinator North') && got.after.includes('Coordinator Zenith') && !got.after.includes('Coordinator North'),
      JSON.stringify(got),
    );
    await E(`__unchange()`);
    await sleep(600);
  }
}

// Gone again before the diagram was in reach: nothing is left behind that waits.
async function leftBeforeInReach(c) {
  const { E } = c;
  // The listeners the way back has on the window at this moment.
  await E(`(() => { const add = window.addEventListener, off = window.removeEventListener, live = [];
    window.__live = () => live.map((x) => x[0]);
    window.__unwatch = () => { delete window.addEventListener; delete window.removeEventListener; };
    window.addEventListener = function (type, f, how) { if (how === true && /shown\\.js/.test(new Error().stack) && !live.some((x) => x[0] === type && x[1] === f)) live.push([type, f]); return add.call(window, type, f, how); };
    window.removeEventListener = function (type, f, how) { const i = live.findIndex((x) => x[0] === type && x[1] === f); if (i >= 0) live.splice(i, 1); return off.call(window, type, f, how); }; })()`);
  await goneBeforeInReach(c);
  await mousePresses(c);
  await fingerPresses(c);
  await E(`__unwatch()`);
  await sleep(300);
  await E(`document.querySelector('.ag-zoomword').click()`);
  await sleep(600);
}

// Left, another document opened or the look changed before the diagram is in reach.
async function goneBeforeInReach(c) {
  const { E, look, out, rail } = c;
  // What happens, how, and what holds once it has.
  /** @type {[string, () => Promise<unknown>, string][]} */
  const goes = [
    ['the page is left', () => E(`${rail}.focus(); location.hash = '#/usage'`), `document.activeElement === ${rail}`],
    [
      'a document is opened',
      () => E(`location.hash = '#/agents/task/T-41'`),
      `!!document.querySelector('.dc-sec') && !document.querySelector('.ag-cv').contains(document.activeElement)`,
    ],
    [
      'the look changes',
      async () => {
        await E(`__let(); ${rail}.focus()`);
        await look('professional');
      },
      `document.activeElement === ${rail} && !${out}`,
    ],
  ];
  for (const [name, then, settle] of goes) await goneEarly(c, name, then, settle);
}

async function goneEarly(c, name, then, settle) {
  const { h, E, look, leave, held, back, inReach } = c;
  await leave('#/usage');
  const early = await held(back);
  const waiting = await E(`__live()`);
  await then();
  await E(`window.__let()`);
  const ok = await h.until(settle, 3000);
  await sleep(100);
  const left = await E(`__live()`);
  h.check(
    `before the diagram is in reach ${name}: nothing waits on, and the focus is not taken`,
    early && waiting.length > 0 && ok && !left.length,
    JSON.stringify({ early, waiting, ok, left }),
  );
  if (name === 'the look changes') {
    await look('slimes');
    await sleep(600);
    await leave('#/usage');
  }
  h.check(`before the diagram is in reach ${name}: it is in reach at the next return`, await inReach(), await E(`location.hash`));
  await sleep(600);
}

// Left while a press that came early is not yet over, and presses that end with no click.
async function mousePresses(c) {
  const { h, E, leave, held, middle, back, plus } = c;
  await leave('#/usage');
  let early = await held(back);
  let at = await middle(plus);
  await h.mouse('mousePressed', at[0], at[1]);
  let waiting = await E(`__live()`);
  await E(`location.hash = '#/usage'`);
  await sleep(100);
  let left = await E(`__live()`);
  h.check(
    'left while an early press is held: nothing waits for its end',
    early && !waiting.length && !left.length,
    JSON.stringify({ early, waiting, left }),
  );
  await h.mouse('mouseReleased', at[0], at[1]);
  await E(`__let()`);

  await leave('#/usage');
  early = await held(back);
  at = await middle(plus);
  await h.mouse('mousePressed', at[0], at[1], { button: 'right' });
  waiting = await E(`__live()`);
  await h.mouse('mouseReleased', at[0], at[1], { button: 'right' });
  await sleep(100);
  left = await E(`__live()`);
  h.check(
    'an early press that ends with no click: nothing waits for one',
    early && !waiting.length && !left.length,
    JSON.stringify({ early, waiting, left }),
  );
  await E(`__let()`);
  await h.key('Escape');
}

// The Zoom in button under a finger: a tap, and a drag that ends in no click.
async function fingerPresses(c) {
  const { h, E, leave, held, middle, back, plus } = c;
  let early, at, left, waiting;
  await h.page('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  const finger = fingers(h);
  const zoomed = () => E(`parseInt(document.querySelector('.ag-zoomword').textContent, 10)`);
  await leave('#/usage');
  early = await held(back);
  const was = await zoomed();
  at = await middle(plus);
  await finger.tap(at[0], at[1]);
  await sleep(600);
  const is = await zoomed();
  left = await E(`__live()`);
  h.check(
    'a button tapped by a finger before the diagram is in reach is pressed once',
    early && Math.abs(is - was * 1.3) <= 1.5 && !left.length,
    JSON.stringify({ early, was, is, left }),
  );
  await E(`__let()`);
  await E(`document.querySelector('.ag-controls [aria-label="Zoom out"]').click()`);
  await leave('#/usage');
  early = await held(back);
  at = await middle(plus);
  await E(
    `(() => { window.__heard = []; const note = (e) => __heard.push(e.type), types = ['pointerup', 'pointercancel', 'mousedown', 'click']; for (const t of types) window.addEventListener(t, note, true); window.__deaf = () => { for (const t of types) window.removeEventListener(t, note, true); }; })()`,
  );
  await finger.down(0, at[0], at[1]);
  waiting = await E(`__live()`);
  await finger.move({ 0: [at[0] - 120, at[1] - 80] });
  await finger.up();
  left = await E(`__live()`);
  h.check(
    'an early press of a finger that drags: nothing waits for a click',
    early && !waiting.length && !left.length,
    JSON.stringify({ early, waiting, left, heard: await E(`__heard`) }),
  );
  await E(`__deaf()`);
  await E(`__let()`);
  await h.page('Emulation.setTouchEmulationEnabled', { enabled: false });
}

// The open drawer lies in the diagram: a press on what is in it is not lost either.
async function inTheDrawer(c) {
  const { h, E, leave, held, middle, back, look } = c;
  await look('professional');
  await sleep(600);
  // The coordinator that asks has a field and options in its drawer.
  const card = await E(
    `(() => { const a = document.querySelector('.ag-box[data-type="coordinator"] .ag-need').closest('.ag-box').querySelector('.ag-open'); const r = a.getBoundingClientRect(); return [r.right - 20, r.top + r.height / 2]; })()`,
  );
  await h.click(card[0], card[1]);
  await h.until(`!!document.querySelector('.ag-drawer:not([hidden]) textarea')`, 5000);
  await sleep(500);
  const radio = `document.querySelector('.ag-drawer .ag-dr-opt input')`;
  for (const [what, spot, done] of [
    [
      'a field',
      `document.querySelector('.ag-drawer textarea')`,
      `document.activeElement === document.querySelector('.ag-drawer textarea')`,
    ],
    ['the words of an option', `document.querySelector('.ag-drawer .ag-dr-opt span')`, `${radio}.checked`],
    ['a link', `document.querySelector('.ag-drawer .ag-dr-doc')`, `location.hash === window.__to && __clicks === 1`],
  ]) {
    await leave('#/usage');
    const early = await held(back);
    await E(
      `(() => { ${spot}.scrollIntoView({ block: 'nearest' }); window.__clicks = 0; const a = document.querySelector('.ag-drawer .ag-dr-doc'); window.__to = a.getAttribute('href'); if (!a.__counted) { a.__counted = true; a.addEventListener('click', () => __clicks++); } })()`,
    );
    const at = await middle(spot);
    await h.click(at[0], at[1]);
    const ok = await h.until(done, 2000);
    h.check(
      `${what} of the open drawer pressed before the diagram is in reach`,
      early && ok,
      JSON.stringify([early, await E(`[location.hash, __clicks, document.activeElement.className, ${radio} && ${radio}.checked]`)]),
    );
    await E(`__let()`);
    await sleep(300);
  }
  await leave('#/usage');
  await back();
  await look('slimes');
  await sleep(600);
}

/**
 * Checks the way back to the diagram, on the Slimes look.
 * @param {import('./harness.mjs').Harness} h
 */
export async function returnCheck(h) {
  const c = context(h);
  await shownThenReached(c);
  await pressedEarly(c);
  await enterAtOnce(c);
  await cameMeanwhile(c);
  await leftBeforeInReach(c);
  await inTheDrawer(c);
}
