// The full-screen button of one view must DO something: a click fills the
// window with the view (the Fullscreen API or the CSS fallback), the icon and
// label switch, a second click leaves, and Escape leaves the fallback too.
// Fails when a click changes nothing.

// Counts the full view's listeners (fullscreenchange on the document, keydown on the body);
// run before the page's own code.
export const LISTENED = `(() => {
  const held = new Set(), doc = new Set();
  window.__fsHeld = () => held.size;
  window.__fsDocHeld = () => doc.size;
  window.__fsReal = Element.prototype.requestFullscreen;
  const add = EventTarget.prototype.addEventListener, off = EventTarget.prototype.removeEventListener;
  // The full view's: its change on the document, its key on the body.
  const onDoc = (on, t) => on === document && t === 'fullscreenchange';
  const its = (on, t) => onDoc(on, t) || (on === document.body && t === 'keydown');
  EventTarget.prototype.addEventListener = function (t, f, o) { if (its(this, t)) held.add(f); if (onDoc(this, t)) doc.add(f); return add.call(this, t, f, o); };
  EventTarget.prototype.removeEventListener = function (t, f, o) { if (its(this, t)) held.delete(f); if (onDoc(this, t)) doc.delete(f); return off.call(this, t, f, o); };
})();`;

// What a press on the four corners, the bar's middle and every button of the full view finds.
const IN_REACH = (rootSel) => `(() => {
  const r = document.querySelector(${JSON.stringify(rootSel)}), W = innerWidth, H = innerHeight, bad = [];
  for (const [x, y] of [[4, 4], [W - 4, 4], [4, H - 4], [W - 4, H - 4], [W / 2, 20], [20, H / 2]]) {
    const at = document.elementFromPoint(x, y);
    if (!at || !r.contains(at)) bad.push([Math.round(x), Math.round(y), at && (at.id || at.className.baseVal || at.className)]);
  }
  let buttons = 0;
  for (const b of r.querySelectorAll('button')) {
    const q = b.getBoundingClientRect();
    if (!q.width || !q.height || !b.checkVisibility({ visibilityProperty: true, opacityProperty: true }) || b.disabled) continue;
    if (!b.closest('.ag-controls, .mem-controls')) continue;
    buttons++;
    const at = document.elementFromPoint(q.left + q.width / 2, q.top + q.height / 2);
    if (!at || !b.contains(at)) bad.push([b.getAttribute('aria-label'), at && (at.id || at.className)]);
  }
  return { bad, buttons };
})()`;

async function drag(h, x, y, dx, dy, sleep) {
  await h.move(x, y, 2);
  await h.mouse('mousePressed', x, y);
  for (let i = 1; i <= 4; i++) {
    await h.mouse('mouseMoved', x + (dx * i) / 4, y + (dy * i) / 4, { buttons: 1 });
    await sleep(20);
  }
  await h.mouse('mouseReleased', x + dx, y + dy);
  await sleep(300);
}

// The view's place and zoom, to see that a wheel, a pinch and a drag still move it.
async function moves(h, E, sleep, read, rootSel) {
  const [x, y] = await h.center(rootSel);
  const out = {};
  for (const [what, deltaX, deltaY, modifiers] of [
    ['wheel', 30, -120, 0],
    ['pinch', 0, 60, 2],
  ]) {
    const a = await E(read);
    await h.mouse('mouseWheel', x, y, { deltaX, deltaY, modifiers });
    await sleep(500);
    out[what] = a !== (await E(read));
  }
  const before = await E(read);
  await drag(h, x, y, 70, 50, sleep);
  out.drag = before !== (await E(read));
  return out;
}

const isLeft = (s, s0) => !s.full && !s.cls && s.flag === 'off' && s.d === s0.d;
const allMoved = (m) => m.wheel && m.pinch && m.drag;

/**
 * Checks the full-screen button of one view.
 * @param {import('./harness.mjs').Harness} h
 * @param {(x: string) => Promise<any>} E evaluates in the page
 * @param {(ms: number) => Promise<unknown>} sleep
 * @param {{ name: string, rootSel: string, btnSel: string, read?: string, sharp?: string }} view what
 *   to name the checks, where the view and its button are, what reads its place
 *   and zoom (given, a wheel, a pinch and a drag must move it in full screen and after),
 *   and what checks that the drawn picture is sharp at its size
 */
export async function checkFullscreen(h, E, sleep, { name, rootSel, btnSel, read, sharp }) {
  const state = () =>
    E(`(() => {
    const r = document.querySelector(${JSON.stringify(rootSel)}), b = document.querySelector(${JSON.stringify(btnSel)});
    const q = r.getBoundingClientRect();
    return { full: q.width >= window.innerWidth - 1 && q.height >= window.innerHeight - 1, cls: r.classList.contains('v3-fs'),
      native: document.fullscreenElement === r, flag: b.dataset.fullscreen, label: b.getAttribute('aria-label'), d: b.querySelector('path').getAttribute('d') };
  })()`);
  const press = async () => {
    await h.click(...(await h.center(btnSel)));
    await sleep(500);
  };
  const ctx = { E, sleep, read, sharp, rootSel, state, press };

  const s0 = await checkToggle(h, name, ctx);
  const held = `window.__fsHeld ? window.__fsHeld() : -1`;
  const left = await E(held);
  h.check(name + ': out of full screen nothing is left listening on the document', left === 0, String(left));
  await checkEscapeNative(h, name, ctx, s0);
  await checkNativeRemoved(h, E, sleep, name);

  // The Fullscreen API refused: the CSS fallback fills the window, and Escape leaves.
  await E(`Element.prototype.requestFullscreen = () => Promise.reject(new Error('refused'))`);
  await press();
  const s3 = await state();
  const docHeld = await E(`window.__fsDocHeld ? window.__fsDocHeld() : -1`);
  h.check(
    name + ': with the Fullscreen API refused the view still fills the window',
    s3.full && s3.cls && !s3.native && s3.flag === 'on' && docHeld === 0,
    JSON.stringify({ ...s3, docHeld }),
  );
  const reach = await E(IN_REACH(rootSel));
  h.check(
    name + ': that view lies above the bar and the rail, all its buttons in reach',
    !reach.bad.length && reach.buttons > 1,
    JSON.stringify(reach),
  );
  await h.shot('fullscreen-stand-in-' + (name.startsWith('Memory') ? 'memory' : 'agents'));
  await h.key('Escape');
  await sleep(400);
  const s4 = await state();
  const leftFallback = await E(held);
  h.check(name + ': Escape leaves the fallback full screen', isLeft(s4, s0) && leftFallback === 0, JSON.stringify({ ...s4, leftFallback }));
}

// A click fills the window and a second one leaves; returns the state before.
async function checkToggle(h, name, { E, sleep, read, sharp, rootSel, state, press }) {
  const s0 = await state();
  h.check(name + ': full-screen button starts off, view is not window-sized', !s0.full && s0.flag === 'off' && !s0.cls, JSON.stringify(s0));

  await press();
  const s1 = await state();
  h.check(name + ': a click fills the window with the view', s1.full && s1.cls && s1.flag === 'on', JSON.stringify(s1));
  h.check(
    name + ': the icon and label switch while full',
    s1.d !== s0.d && s1.label !== s0.label,
    JSON.stringify([s0.d, s1.d, s0.label, s1.label]),
  );

  h.check(name + ': this is the full screen of the browser itself', s1.native, JSON.stringify(s1));
  if (sharp) h.check(name + ': the picture is sharp in full screen', !!(await E(sharp)));
  if (read) {
    const inside = await moves(h, E, sleep, read, rootSel);
    h.check(
      name + ': in full screen a wheel, a pinch and a drag move the view',
      inside.wheel && inside.pinch && inside.drag,
      JSON.stringify(inside),
    );
  }

  await checkSecondClick(h, name, { E, sleep, read, sharp, rootSel, state, press }, s0);
  return s0;
}

// The second click leaves, and the view is as it was.
async function checkSecondClick(h, name, { E, sleep, read, sharp, rootSel, state, press }, s0) {
  await press();
  const s2 = await state();
  h.check(
    name + ': a second click leaves full screen and restores icon and label',
    !s2.full && !s2.cls && s2.flag === 'off' && s2.d === s0.d && s2.label === s0.label,
    JSON.stringify(s2),
  );
  if (sharp) h.check(name + ': the picture is sharp after leaving full screen', !!(await E(sharp)));

  if (read) {
    const after = await moves(h, E, sleep, read, rootSel);
    h.check(
      name + ': after full screen a wheel, a pinch and a drag move the view',
      after.wheel && after.pinch && after.drag,
      JSON.stringify(after),
    );
  }
}

// Enter native full screen, leave by Escape, and verify gestures, sharpness and listeners.
async function checkEscapeNative(h, name, { E, sleep, read, sharp, rootSel, state, press }, s0) {
  await press();
  const sIn = await state();
  await h.key('Escape');
  await sleep(500);
  const sOut = await state();
  const held = await E(`window.__fsHeld ? window.__fsHeld() : -1`);
  h.check(
    name + ': Escape leaves native full screen and drops its listeners',
    sIn.native && !sOut.native && isLeft(sOut, s0) && held === 0,
    JSON.stringify({ sIn, sOut, held }),
  );
  if (sharp) h.check(name + ': the picture is sharp after leaving by Escape', !!(await E(sharp)));
  if (read) {
    const after = await moves(h, E, sleep, read, rootSel);
    h.check(name + ': after Escape from full screen a wheel, a pinch and a drag move the view', allMoved(after), JSON.stringify(after));
  }
}

// An element taken out of the document while in native full screen leaves no state or listeners.
async function checkNativeRemoved(h, E, sleep, name) {
  await E(`(async () => {
    const { createFullscreen } = await import('/v3/fullscreen.js');
    const host = document.body.appendChild(document.createElement('div'));
    host.id = 'fs-native-removed';
    host.style.cssText = 'position:fixed;left:8px;top:8px;width:48px;height:48px;z-index:2147483001;';
    const b = host.appendChild(document.createElement('button'));
    b.id = 'fs-native-removed-btn';
    b.style.cssText = 'width:48px;height:48px;';
    window.__fsRem = { said: [], fs: null };
    window.__fsRem.fs = createFullscreen(host, { onChange: (on) => window.__fsRem.said.push(on) });
    b.addEventListener('click', () => window.__fsRem.fs.enter());
  })()`);
  await h.click(...(await h.center('#fs-native-removed-btn')));
  await sleep(400);
  const entered = await E(`document.fullscreenElement === document.getElementById('fs-native-removed')`);
  await E(`document.getElementById('fs-native-removed').remove()`);
  await sleep(400);
  const res = await E(`({
    el: !!document.fullscreenElement, on: window.__fsRem.fs.isOn(),
    said: window.__fsRem.said.join(' '), held: window.__fsHeld ? window.__fsHeld() : -1
  })`);
  h.check(
    name + ': removing an element while in native full screen leaves no state or listeners',
    entered && !res.el && !res.on && res.said === 'true false' && res.held === 0,
    JSON.stringify({ entered, ...res }),
  );
}

/**
 * Checks that a page opened from the full view leaves it: the view is put aside
 * with its full-window size, and what is drawn for the page (a tooltip) would go
 * with it. Run where the Fullscreen API is refused (checkFullscreen leaves it so).
 * @param {import('./harness.mjs').Harness} h
 * @param {(x: string) => Promise<any>} E
 * @param {(ms: number) => Promise<unknown>} sleep
 * @param {{ name: string, rootSel: string, btnSel: string, linkSel: string }} view
 */
export async function checkFullscreenLeft(h, E, sleep, { name, rootSel, btnSel, linkSel }) {
  const press = async () => {
    await h.click(...(await h.center(btnSel)));
    await sleep(500);
  };
  await press();
  const full = await E(`document.querySelector(${JSON.stringify(rootSel)}).classList.contains('v3-fs-fallback')`);
  await E(`document.querySelector(${JSON.stringify(linkSel)}).click()`);
  const opened = await h.until(`location.hash !== '#/agents' && !!document.querySelector('.ag-doc .dc-md')`, 12000);
  await sleep(300);
  // the words of a control of the page's bar, on screen
  await E(`document.querySelector('.rail-link').dispatchEvent(new PointerEvent('pointerover', { bubbles: true }))`);
  await sleep(600);
  const s = await E(`(() => { const t = document.querySelector('.tooltip'), r = t && t.getBoundingClientRect();
    return { still: !!document.querySelector('.v3-fs, .v3-fs-fallback'), flag: document.querySelector(${JSON.stringify(btnSel)}).dataset.fullscreen,
      tip: !!r && !t.hidden && t.parentNode === document.body && r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight }; })()`);
  h.check(
    name + ': a page opened from the full view leaves it, and its tooltips are on screen',
    full && opened && !s.still && s.flag === 'off' && s.tip,
    JSON.stringify({ full, opened, ...s }),
  );
  await E(`document.querySelector('.rail-link').dispatchEvent(new PointerEvent('pointerout', { bubbles: true }))`);
  await h.key('Escape');
  await h.until(`location.hash === '#/agents'`, 8000);
  await sleep(400);
  // Another section, while the view is full.
  await press();
  const again = await E(`!!document.querySelector('.v3-fs-fallback')`);
  await E(`location.hash = '#/usage'`);
  await h.until(`document.querySelector('.section.is-current')?.id === 'section-usage'`, 8000);
  await sleep(300);
  const left = await E(
    `!document.querySelector('.v3-fs, .v3-fs-fallback') && document.querySelector(${JSON.stringify(btnSel)}).dataset.fullscreen === 'off'`,
  );
  h.check(name + ': another section opened from the full view leaves it', again && left, JSON.stringify({ again, left }));
  await E(`location.hash = '#/agents'`);
  await h.until(`document.querySelector('.section.is-current')?.id === 'section-agents'`, 8000);
  await sleep(400);
}

// The helper alone: it lets go when its view is hidden or taken out, also before it was
// full, and watches its view no longer.
async function theHelperAlone(h, E, name) {
  const alone = await E(`(async () => {
    const { createFullscreen } = await import('/v3/fullscreen.js'), out = {};
    // Which observers have one of the views below under watch: the page has observers of its own.
    const views = new WeakSet(), watching = new Set(), P = IntersectionObserver.prototype, observe = P.observe, disconnect = P.disconnect;
    P.observe = function (n) { if (views.has(n)) watching.add(this); return observe.call(this, n); };
    P.disconnect = function () { watching.delete(this); return disconnect.call(this); };
    const rest = () => new Promise((done) => setTimeout(done, 300));
    const view = () => {
      const page = document.body.appendChild(document.createElement('div')), n = page.appendChild(document.createElement('div'));
      n.requestFullscreen = () => Promise.reject(new Error('refused'));
      views.add(n);
      const said = [];
      return { page, n, said, fs: createFullscreen(n, { onChange: (on) => said.push(on) }) };
    };
    const end = (how, v, full) => {
      out[how] = [full, v.said.join(' '), v.fs.isOn(), document.body.classList.contains('v3-fs-over'), watching.size].join();
      v.fs.exit();
      v.page.remove();
    };
    for (const [how, go] of [['hidden', (n) => { n.parentNode.hidden = true; }], ['moved', (n) => { n.parentNode.style.transform = 'translateX(-300vw)'; }], ['gone', (n) => n.remove()]]) {
      const v = view();
      await v.fs.enter();
      await rest();
      const full = watching.size;
      go(v.n);
      await rest();
      end(how, v, full);
    }
    // Hidden before the browser has answered: leaving finds nothing on yet.
    const v = view(), wish = v.fs.enter();
    v.fs.exit();
    v.page.hidden = true;
    await wish;
    await rest();
    end('hidden before it was full', v, '-');
    P.observe = observe;
    P.disconnect = disconnect;
    return out;
  })()`);
  h.check(
    name + ': a full view that is hidden, moved out of sight or taken out lets go by itself, and is watched no more',
    Object.entries(alone).every(([how, x]) => x === (how.includes('before') ? '-' : '1') + ',true false,false,false,0'),
    JSON.stringify(alone),
  );
}

async function checkNativeAway(h, E, sleep, on, { name, hash, rootSel, btnSel }) {
  if (!(await E(`typeof window.__fsReal === 'function'`))) return;
  const id = hash.split('/')[1];
  await E(`Element.prototype.requestFullscreen = window.__fsReal; delete document.querySelector('${rootSel}')?.requestFullscreen`);
  await E(`location.hash = '${hash}'`);
  await on(id);
  await sleep(400);
  await h.click(...(await h.center(btnSel)));
  const nat = await h.until(`document.fullscreenElement === document.querySelector('${rootSel}')`, 4000);
  await E(`location.hash = '#/usage'`);
  const gone = await on('usage');
  await sleep(400);
  const s = await E(`({ el: !!document.fullscreenElement, view: !!document.querySelector('.v3-fs, .v3-fs-fallback'),
    flag: document.querySelector('${btnSel}').dataset.fullscreen, held: window.__fsHeld ? window.__fsHeld() : -1 })`);
  h.check(
    `${name}: changing page from native full screen leaves no state or listeners`,
    nat && gone && !s.el && !s.view && s.flag === 'off' && s.held === 0,
    JSON.stringify({ nat, gone, ...s }),
  );
}

/**
 * The page is left while the full view is on, by the history's back and by the rail (from the
 * keyboard: the view covers it): nothing of the full view stays on the next page, and nothing is
 * listened to. Then the helper alone.
 * @param {import('./harness.mjs').Harness} h
 * @param {(x: string) => Promise<any>} E
 * @param {(ms: number) => Promise<unknown>} sleep
 * @param {{ name: string, hash: string, rootSel: string, btnSel: string }} view
 */
export async function checkFullscreenAway(h, E, sleep, view) {
  const { name, hash, rootSel, btnSel } = view;
  const on = (/** @type {string} */ id) => h.until(`document.querySelector('.section.is-current')?.id === 'section-${id}'`, 8000);
  const id = hash.split('/')[1];
  await checkNativeAway(h, E, sleep, on, view);
  const ways = {
    'the history': () => E(`history.back()`),
    'the rail': async () => {
      await E(`document.querySelector('.rail-link[href="#/usage"]').focus()`);
      await h.key('Enter');
    },
  };
  for (const [way, leave] of Object.entries(ways)) {
    await E(`location.hash = '#/usage'`);
    await on('usage');
    const usual = await E(`getComputedStyle(document.querySelector('.main')).zIndex`);
    await E(`location.hash = '${hash}'`);
    await on(id);
    await sleep(500);
    await E(`document.querySelector('${rootSel}').requestFullscreen = () => Promise.reject(new Error('refused'))`);
    await h.click(...(await h.center(btnSel)));
    const full = await h.until(`document.body.classList.contains('v3-fs-over') && !!document.querySelector('.v3-fs-fallback')`, 4000);
    await leave();
    const gone = await on('usage');
    await sleep(300);
    const s = await E(`({ over: document.body.classList.contains('v3-fs-over'), view: !!document.querySelector('.v3-fs, .v3-fs-fallback'),
      layer: getComputedStyle(document.querySelector('.main')).zIndex, flag: document.querySelector('${btnSel}').dataset.fullscreen, held: window.__fsHeld ? window.__fsHeld() : -1 })`);
    h.check(
      `${name}: left by ${way} from the full view, the next page has nothing of it`,
      full && gone && !s.over && !s.view && s.layer === usual && s.flag === 'off' && !s.held,
      JSON.stringify({ full, gone, usual, ...s }),
    );
  }
  await theHelperAlone(h, E, name);
  await E(`location.hash = '${hash}'`);
  await on(id);
  await sleep(400);
}
