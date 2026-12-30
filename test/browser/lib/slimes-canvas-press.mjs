// Checks of the canvas of the Slimes right after a change of theme or a return, and of presses
// of the mouse with something happening before the release. Run by slimes-canvas.mjs, whose context
// (the harness and the shared moves) every step takes.
import { sleep } from './harness.mjs';

// The cross-fade of a change of theme is over.
const faded = (h) =>
  h.until(`!document.getAnimations().some((a) => a.effect && String(a.effect.pseudoElement || '').startsWith('::view-transition'))`, 5000);
// What the diagram's canvas holds, read in the task or the frame that drew it.
const held = `(() => { const c = document.querySelector('.ag-cv > .m-gl-canvas'), d = document.createElement('canvas'); d.width = c.width; d.height = c.height; const x = d.getContext('2d'); x.drawImage(c, 0, 0); return x.getImageData(0, 0, d.width, d.height).data; })()`;
const nextFrame = (E, x) => E(`new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(${x}))))`);
const apart = `((a, b) => { let n = 0; for (let i = 0; i < a.length; i += 4) if (Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2]), Math.abs(a[i + 3] - b[i + 3])) > 8) n++; return n; })`;
// In the same task as a change of theme, before anything of it is shown.
const atChange = async (c, to, x) =>
  c.E(`new Promise((done) => {
    new MutationObserver((_, o) => { o.disconnect(); done(${x}); }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    ${c.choose(to)};
  })`);
// In the first frame of the diagram on the way back.
const onReturn = (E, x) =>
  E(`new Promise((done) => {
    const look = () => { if (document.querySelector('.ag-cv').closest('[hidden]')) return requestAnimationFrame(look); done(${x}); };
    location.hash = '#/agents';
    requestAnimationFrame(look);
  })`);
// Two slimes to point at: one on its body, one on a part drawn outside its box. The last
// ones made, which are the last to have their drawings back.
const targets = (E) =>
  E(`(() => {
    const v = document.querySelector('.ag-cv').getBoundingClientRect();
    const found = {};
    for (const box of [...document.querySelectorAll('.ag-box')].reverse()) {
      const m = box.querySelector('.mascot.m-gl:not([data-bench])');
      if (!m) continue;
      const r = m.getBoundingClientRect();
      for (const n of m.querySelectorAll(':scope > svg path, :scope > svg circle, :scope > svg ellipse')) {
        if (!(n instanceof SVGGeometryElement) || n.closest('defs, clipPath, mask, [data-hit="no"], .m-var')) continue;
        const body = n.matches('.m-jelly > path:first-child');
        const b = n.getBoundingClientRect(), x = b.left + b.width / 2, y = b.top + b.height * (body ? 0.8 : 0.5);
        const off = Math.max(r.left - x, x - r.right, r.top - y, y - r.bottom);
        const on = document.elementFromPoint(x, y);
        if (b.width < 3 || x < v.left || x > v.right || y < v.top || y > v.bottom || !m.contains(on) || !(body || off > 1)) continue;
        // One the engine answers to while the drawing is laid out.
        const where = body ? 'body' : 'outside';
        if (found[where]) continue;
        on.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse', clientX: x, clientY: y }));
        if (m.classList.contains('m-over')) found[where] = { id: box.dataset.id, x, y };
        m.dispatchEvent(new PointerEvent('pointerleave', { pointerType: 'mouse' }));
      }
    }
    return found;
  })()`);
const shownAt = (c, id) => `getComputedStyle(${c.box(id)}.querySelector(':scope > svg')).display`;
const move = (t) =>
  `document.elementFromPoint(${t.x}, ${t.y}).dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse', clientX: ${t.x}, clientY: ${t.y} }))`;
const zoomAndPan = `(() => { const cv = document.querySelector('.ag-cv'), r = cv.getBoundingClientRect(), at = { clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, bubbles: true, cancelable: true };
    cv.dispatchEvent(new WheelEvent('wheel', { ...at, metaKey: true, deltaY: -120 })); cv.dispatchEvent(new WheelEvent('wheel', { ...at, deltaY: 60, shiftKey: true })); })()`;

// Every slime in view is sharp and there: painted at its own size, or a drawing that is laid out.
async function sound(c, what) {
  const { h, E, settled } = c;
  const done = await settled();
  // The canvas is read in a frame of this check's choosing: every frame is drawn for that.
  await E(`window.MascotGL.tune({ rest: false })`);
  const bad = await nextFrame(
    E,
    `(() => {
      const v = document.querySelector('.ag-cv').getBoundingClientRect(), c = document.querySelector('.ag-cv > .m-gl-canvas'), f = c.getBoundingClientRect(), k = c.width / f.width;
      const data = ${held}, out = [];
      let seen = 0;
      for (const m of document.querySelectorAll('.ag-box .mascot:not([data-bench])')) {
        const r = m.getBoundingClientRect();
        if (r.left < v.left || r.right > v.right || r.top < v.top || r.bottom > v.bottom) continue;
        const o = window.MascotGL.of(m), id = m.closest('.ag-box').dataset.id;
        seen++;
        if (o.state !== 'gl') { if (getComputedStyle(m.querySelector(':scope > svg')).display === 'none') out.push(id + ' empty'); continue; }
        if (Math.abs(o.res * 120 / (r.width * devicePixelRatio) - 1) > 0.001) out.push(id + ' soft');
        let inked = 0, all = 0;
        for (let y = Math.round((r.top - f.top) * k); y < (r.bottom - f.top) * k; y++) for (let x = Math.round((r.left - f.left) * k); x < (r.right - f.left) * k; x++, all++) if (data[(y * c.width + x) * 4 + 3] > 128) inked++;
        if (inked < 0.1 * all) out.push(id + ' not painted');
      }
      return { seen, out };
    })()`,
  );
  h.check(
    'swap: a zoom and pan right after ' + what + ' leave every slime sharp and none empty',
    done && bad.seen > 3 && !bad.out.length,
    JSON.stringify(bad),
  );
}

/**
 * Checks what holds right after a change of theme or a return: the new colours in the same frame, a
 * pointer and a click answered at once, and every slime sharp after a zoom and pan.
 */
export async function swap(c) {
  const { E } = c;
  await paintsInTheNewColours(c);
  for (const where of ['body', 'outside']) if (await hoveredAt(c, where)) await clickedAt(c, where);
  await soundAfterAChange(c);
  await soundAfterAReturn(c);
  await E(`localStorage.removeItem('agent-monitor.theme')`);
}

async function paintsInTheNewColours(c) {
  const { h, E, open, settled, ahead, otherTheme } = c;
  await open();
  await E(`window.MascotGL.tune({ time: 0 })`);
  await settled();
  await ahead();
  await E(`window.__before = null`);
  await nextFrame(E, `(window.__before = ${held}, 1)`);
  const at = await atChange(
    c,
    await otherTheme(),
    `(window.__swap = ${held}, { painted: document.querySelectorAll('.ag-box .mascot.m-gl:not([data-bench])').length, styled: [...document.querySelectorAll('.ag-box .mascot.m-gl:not([data-bench]) > svg')].filter((s) => getComputedStyle(s).display !== 'none').length })`,
  );
  await faded(h);
  await settled();
  const got = await nextFrame(
    E,
    `(() => { const later = ${held}; return { changed: ${apart}(window.__before, later), late: ${apart}(window.__swap, later) }; })()`,
  );
  h.check(
    'swap: in the frame that changes the theme the canvas already holds the slimes in the new colours',
    at.painted > 5 && !at.styled && got.changed > 500 && got.late < 50,
    JSON.stringify({ ...at, ...got }),
  );
}

async function soundAfterAChange(c) {
  const { open, settled, ahead, otherTheme } = c;
  await open();
  await settled();
  await ahead();
  await atChange(c, await otherTheme(), zoomAndPan);
  await sound(c, 'a change of theme');
}

async function soundAfterAReturn(c) {
  const { h, E, open, settled, ahead, go, otherTheme, choose } = c;
  await open();
  await settled();
  await ahead();
  await go('#/memory');
  const to = await otherTheme();
  await E(choose(to));
  await h.until(`document.documentElement.dataset.theme === '${to}'`, 5000);
  await faded(h);
  const away = await onReturn(
    E,
    `(() => { const all = [...document.querySelectorAll('.ag-box .mascot:not([data-bench])')], out = { painted: all.filter((m) => m.classList.contains('m-gl')).length, left: document.querySelectorAll('.m-gl-rest').length }; ${zoomAndPan}; return out; })()`,
  );
  h.check(
    'swap: after a change of theme while away the covered drawings are still left out on the way back',
    away.painted > 5 && away.left >= away.painted - 8,
    JSON.stringify(away),
  );
  await sound(c, 'a return');
}

async function hoveredAt(c, where) {
  const { h, E, open, settled, ahead, otherTheme, box } = c;
  await open();
  await settled();
  const t = (await targets(E))[where];
  // Pointing at it handed drawings back: all of them on the canvas again first.
  await settled();
  await ahead();
  if (!t) {
    h.check('swap: a slime to point at on its ' + where, false);
    return false;
  }
  // Without the cross-fade, under which the browser gives the pointer to nothing but the page.
  const hover = await E(`new Promise((done) => {
        new MutationObserver((_, o) => { o.disconnect(); const was = ${shownAt(c, t.id)}; ${move(t)}; const now = ${shownAt(c, t.id)}; ${move(t)}; done({ was, now, over: ${box(t.id)}.classList.contains('m-over') }); }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
        document.documentElement.dataset.theme = '${await otherTheme()}';
      })`);
  h.check(
    'swap: right after a change of theme the pointer on a ' +
      (where === 'body' ? 'slime' : 'part outside its box') +
      ' is answered at once',
    hover.was === 'none' && hover.now !== 'none' && hover.over,
    JSON.stringify(hover),
  );
  return true;
}

async function clickedAt(c, where) {
  const { h, E, open, settled, go, box } = c;
  await open();
  await settled();
  const p = (await targets(E))[where];
  if (!p) {
    h.check('swap: a slime to click on its ' + where, false);
    return;
  }
  await settled();
  await go('#/memory');
  // A real press, before the diagram is in reach again.
  await E(
    `(() => { const raf = window.requestAnimationFrame; window.__let = () => { window.requestAnimationFrame = raf; }; window.requestAnimationFrame = (f) => (f.name === 'shown' ? 0 : raf.call(window, f)); })()`,
  );
  const click = await onReturn(E, `({ was: ${shownAt(c, p.id)}, out: !!document.querySelector('.ag-cv').closest('[data-behind]') })`);
  await h.click(p.x, p.y);
  click.joy = await h.until(`${box(p.id)}.classList.contains('m-joy')`, 1000, 20);
  click.hash = await E(`location.hash`);
  await E(`__let()`);
  h.check(
    'swap: right after a return a click on a ' +
      (where === 'body' ? 'slime' : 'part outside its box') +
      ', its drawing still left out, counts for the slime',
    click.was === 'none' && click.out && click.joy && click.hash === '#/agents',
    JSON.stringify(click),
  );
}

// A change to the other theme, as Settings makes it.
async function changeTheme(c) {
  const { E, choose, otherTheme } = c;
  await E(choose(await otherTheme()));
}

/**
 * Checks presses of the mouse with something happening before the release, in a page kept busy by
 * long tasks: a press on a slime ends in its jump, once, and one on the card opens it, once.
 */
export async function presses(c) {
  const { E, box } = c;
  const other = () => changeTheme(c);
  const kinds = {
    'a change of theme': async () => {
      await other();
      await sleep(60);
    },
    'the slime drawn anew': (id) =>
      E(
        `(() => { const m = ${box(id)}, was = m.dataset.item; window.Mascots.setItem(m, was === 'plain' ? 'none' : 'plain'); window.Mascots.setItem(m, was); })()`,
      ),
    'the card written anew': (id) =>
      E(`(() => { const a = document.querySelector('.ag-box[data-id="${id}"] .ag-open'); a.replaceChildren(...a.childNodes); })()`),
    'more than a second': () => sleep(1200),
    'the release before it told late': null,
    'the press in the fade': 'fade',
  };
  for (const [name, change] of Object.entries(kinds)) await busyPress(c, name, change);
  await E(`localStorage.removeItem('agent-monitor.theme')`);
}

// A slime and a card pressed in a busy page, with `change` before the release.
async function busyPress(c, name, change) {
  const { h, E, open, settled, ahead } = c;
  await open();
  await settled();
  await ahead();
  const found = await targets(E);
  await settled();
  const id = found.body && found.body.id;
  const words =
    id &&
    (await E(
      `(() => { const r = document.querySelector('.ag-box[data-id="${id}"] .sl-text').getBoundingClientRect(); return { id: '${id}', x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`,
    ));
  await E(`(() => {
        const toil = () => { const end = performance.now() + 50 + Math.random() * 250; while (performance.now() < end); window.__toil = setTimeout(toil, 60 + Math.random() * 200); };
        toil();
        window.__got = { jumps: [], hash: 0 };
        document.addEventListener('mascotclick', (e) => window.__got.jumps.push(e.target.closest('.ag-box').dataset.id));
        addEventListener('hashchange', () => window.__got.hash++);
      })()`);
  const out = {};
  for (const [where, t] of [
    ['body', found.body],
    ['outside', found.outside],
    ['card', words],
  ]) {
    const wrong = await pressOn(c, where, t, change);
    if (wrong) out[where] = wrong;
  }
  await E(`clearTimeout(window.__toil)`);
  h.check(
    'press: in a busy page, with ' + name + ', a press on a slime is its jump and one on its card opens it, once',
    !Object.keys(out).length,
    JSON.stringify(out),
  );
}

// What one press came to when it was not one jump, or one opening.
async function pressOn(c, where, t, change) {
  const { h, E, go, box } = c;
  if (!t) return 'no place to press';
  await E(`window.__got.jumps.length = 0, window.__got.hash = 0`);
  const spare = await E(
    `(() => { const v = document.querySelector('.ag-cv').getBoundingClientRect(); return [v.left + 6, v.top + 6]; })()`,
  );
  await pressWith(c, t, change, spare);
  await h.until(where === 'card' ? `window.__got.hash > 0` : `window.__got.jumps.length > 0`, 2500, 50);
  // A second answer to the same press would come right after.
  await sleep(300);
  const got = await E(`({ jumps: window.__got.jumps, opened: window.__got.hash, hash: location.hash })`);
  const wrong = rightAnswer(where, t, got) ? undefined : got;
  await h.move(spare[0], spare[1], 1);
  if (got.hash !== '#/agents') await go('#/agents');
  await faded(h);
  await h.until(`!document.querySelector('.ag-box .m-joy') && ${box(t.id)}.classList.contains('m-gl')`, 8000);
  return wrong;
}

function rightAnswer(where, t, got) {
  if (where === 'card') return !got.jumps.length && got.opened === 1 && got.hash.startsWith('#/agents/');
  return got.jumps.length === 1 && got.jumps[0] === t.id && !got.opened;
}

async function pressWith(c, t, change, spare) {
  const { h } = c;
  if (change === null) {
    await h.move(spare[0], spare[1], 1);
    await h.mouse('mousePressed', spare[0], spare[1]);
    await h.lateRelease(spare[0], spare[1]);
  }
  if (change === 'fade') {
    await changeTheme(c);
    await h.until(
      `document.getAnimations().some((a) => a.effect && String(a.effect.pseudoElement || '').startsWith('::view-transition'))`,
      2000,
      5,
    );
  }
  await h.move(t.x, t.y, 1);
  await h.mouse('mousePressed', t.x, t.y);
  if (typeof change === 'function') await change(t.id);
  await h.mouse('mouseReleased', t.x, t.y);
}

/** @typedef {{ x: number, y: number, href?: string }} Target */

// One press of the left button, and what the page was told of it.
async function press(
  c,
  /** @type {Target} */ t,
  /** @type {{ up?: Target, extra?: object, between?: () => Promise<unknown> }} */ { up = t, extra = {}, between } = {},
) {
  const { h, E } = c;
  await E(`window.__got.jumps = 0, window.__got.opened = []`);
  await h.move(t.x, t.y, 1);
  await h.mouse('mousePressed', t.x, t.y, extra);
  if (between) await between();
  await h.mouse('mouseReleased', up.x, up.y, extra);
  await sleep(400);
  const got = await E(`window.__got`);
  await h.move(2, 2, 1);
  await h.until(`!document.querySelector('.ag-box .m-joy')`, 8000);
  return got;
}

const none = (g) => !g.jumps && !g.opened.length;
function say(c, what, out, right) {
  c.h.check('press: ' + what, Object.values(out).every(right), JSON.stringify(out));
}

// A slime, two cards, a chip and a badge to press; null when one of them is not there.
async function pressTargets(c) {
  const { h, E, open, settled } = c;
  await open();
  await settled();
  const slime = (await targets(E)).body;
  await settled();
  const at = (sel) =>
    E(
      `(() => { for (const n of document.querySelectorAll('${sel}')) { const r = n.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2; if (n.contains(document.elementFromPoint(x, y))) return { x, y, href: n.closest('a').getAttribute('href') }; } return null; })()`,
    );
  const card = await at('.ag-box .sl-text'),
    chip = await at('.ag-llabel'),
    badge = await at('.ag-need');
  const other = await E(
    `(() => { for (const n of [...document.querySelectorAll('.ag-box .sl-text')].reverse()) { const r = n.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2; if (n.contains(document.elementFromPoint(x, y)) && Math.hypot(x - ${card?.x}, y - ${card?.y}) > 60) return { x, y }; } return null; })()`,
  );
  const all = { slime, card, chip, badge, other };
  h.check('press: a slime, two cards, a chip and a badge to press', Object.values(all).every(Boolean), JSON.stringify(all));
  return Object.values(all).every(Boolean) ? all : null;
}

/**
 * Checks what a press comes to when it is not one (let go elsewhere, with Control or another button,
 * on what is gone), and that a chip or a badge drawn anew is still what was pressed.
 */
export async function unanswered(c) {
  const { E } = c;
  const at = await pressTargets(c);
  if (!at) return;
  await E(`window.__got = { jumps: 0, opened: [] }; document.addEventListener('mascotclick', () => window.__got.jumps++);
      document.addEventListener('click', (e) => { const a = e.target.closest('a'); if (a && !e.defaultPrevented) { window.__got.opened.push(a.getAttribute('href')); e.preventDefault(); } })`);
  await opensItsOwn(c, at);
  await letGoElsewhere(c, at);
  await otherButtons(c, at);
  await withControl(c, at);
  await afterAMenu(c, at);
  await releaseNeverCame(c, at);
  await drawnAnew(c, at);
}

async function opensItsOwn(c, { card, chip, badge }) {
  const { h } = c;
  const plain = { card: await press(c, card), chip: await press(c, chip), badge: await press(c, badge) };
  h.check(
    'press: a card, a chip and a badge open their own address, once',
    [
      [plain.card, card],
      [plain.chip, chip],
      [plain.badge, badge],
    ].every(([g, t]) => !g.jumps && g.opened.join() === t.href),
    JSON.stringify(plain),
  );
}

async function letGoElsewhere(c, { slime, card, chip, other }) {
  const away = {};
  for (const [name, t] of [
    ['slime', slime],
    ['card', card],
    ['chip', chip],
  ]) {
    away[name + ' to the bar'] = await press(c, t, { up: { x: 5, y: 500 } });
    away[name + ' to another card'] = await press(c, t, { up: other });
  }
  say(c, 'one let go elsewhere, with no move told before, is answered by nothing', away, none);
}

async function otherButtons(c, { slime, card, chip }) {
  const { h, E } = c;
  const second = {};
  const right = (t) => async () => {
    await h.mouse('mousePressed', t.x, t.y, { button: 'right' });
    await h.mouse('mouseReleased', t.x, t.y, { button: 'right' });
  };
  for (const [name, t] of [
    ['slime', slime],
    ['card', card],
    ['chip', chip],
  ]) {
    second[name + ' with Control'] = await press(c, t, { extra: { modifiers: 2 } });
    second[name + ' with the right button'] = await press(c, t, { extra: { button: 'right' } });
    second[name + ' and the right button too'] = await press(c, t, { between: right(t) });
    second[name + ' and a context menu'] = await press(c, t, {
      between: () =>
        E(`document.elementFromPoint(${t.x}, ${t.y}).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })), 1`),
    });
  }
  say(c, 'one with Control or another button, or with a context menu, is answered by nothing', second, none);
}

async function withControl(c, { slime, card, chip, badge }) {
  const { h, E } = c;
  // With Control nothing of ours answers, but the click the browser sends to a link is left to it: seen
  // here before the page, which cancels it here so that nothing opens, and notes whether it was cancelled
  // again. Nothing is chosen in the diagram either. (On a Mac the browser sends no click with Control:
  // the one of other systems is sent here, with the release.)
  const chosen = () => E(`[...document.querySelectorAll('.ag-box.is-selected')].map((n) => n.dataset.id).join()`);
  await E(`window.__spy = (e) => { const a = e.ctrlKey && e.target.closest('a'); if (!a) return; const said = { href: a.getAttribute('href'), ours: false }; window.__left.push(said); e.preventDefault(); e.preventDefault = () => { said.ours = true; }; }, addEventListener('click', window.__spy, true),
      window.__tell = (e) => { if (e.ctrlKey && /Mac/.test(navigator.platform)) e.target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window, detail: 1, ctrlKey: true, clientX: e.clientX, clientY: e.clientY })); }, addEventListener('mouseup', window.__tell)`);
  const left = {};
  for (const [name, t] of [
    ['card', card],
    ['chip', chip],
    ['badge', badge],
  ]) {
    const was = await chosen();
    await E(`window.__left = []`);
    const got = await press(c, t, { extra: { modifiers: 2 } });
    left[name] = { jumps: got.jumps, left: await E(`window.__left`), right: !got.jumps && (await chosen()) === was };
    left[name].right &&= left[name].left.length === 1 && left[name].left[0].href === t.href && !left[name].left[0].ours;
  }
  await E(`window.__left = []`);
  const onSlime = await press(c, slime, { extra: { modifiers: 2 } });
  const its = await E(`window.__left`);
  h.check(
    'press: with Control, the click the browser sends to a slime does not open its card',
    !onSlime.jumps && !onSlime.opened.length && its.length === 1 && its[0].ours,
    JSON.stringify({ onSlime, its }),
  );
  await E(`removeEventListener('click', window.__spy, true), removeEventListener('mouseup', window.__tell)`);
  say(c, 'with Control, the click the browser sends to a card, a chip or a badge is left to its link', left, (g) => g.right);
}

async function afterAMenu(c, { card }) {
  const { h, E, settled } = c;
  // The menu takes the release of a Control-press: the moves after it drag nothing, with the button told
  // as up or still as down; nor does a pan go on that a menu broke off (begun without Control: with it
  // the menu comes at once on a Mac).
  const view = () =>
    E(
      `document.querySelector('.ag-world').style.transform + (document.querySelector('.ag-cv').classList.contains('panning') ? ' panning' : '')`,
    );
  const menu = () =>
    E(
      `document.elementFromPoint(${card.x}, ${card.y}).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })), 1`,
    );
  const held = { button: 'left', buttons: 1 },
    up = { button: 'none', buttons: 0 };
  const drags = {};
  for (const [name, begun, told, after] of [
    ['a menu, the button up', false, true, up],
    ['a menu, the button down', false, true, held],
    ['no word of the menu', false, false, up],
    ['a menu in a pan', true, true, held],
  ]) {
    await h.move(card.x, card.y, 1);
    const rest = await view();
    await h.mouse('mousePressed', card.x, card.y, { modifiers: begun ? 0 : 2 });
    if (begun) for (const d of [10, 20]) await h.mouse('mouseMoved', card.x + d, card.y + d, held);
    const from = (await view()).replace(' panning', '');
    if (told) await menu();
    for (const d of [30, 60, 90]) await h.mouse('mouseMoved', card.x + d, card.y + d, after);
    drags[name] = { panned: from !== rest, still: (await view()) === from };
    await h.mouse('mouseReleased', card.x + 90, card.y + 90);
    await sleep(150);
    if (begun) {
      await E(`document.querySelector('.ag-btn[aria-label^="Fit"]').click()`);
      await sleep(500);
    }
    drags[name].right = drags[name].still && drags[name].panned === begun;
  }
  // Without Control such moves are a drag's, told late by a busy web view.
  await h.move(card.x, card.y, 1);
  const rest = await view();
  await h.mouse('mousePressed', card.x, card.y);
  for (const d of [10, 20, 30]) await h.mouse('mouseMoved', card.x + d, card.y + d, up);
  drags['moves told late'] = { right: (await view()) !== rest };
  await h.mouse('mouseReleased', card.x + 30, card.y + 30);
  await sleep(150);
  await E(`document.querySelector('.ag-btn[aria-label^="Fit"]').click()`);
  await sleep(500);
  await settled();
  say(
    c,
    'after a press whose release a context menu took, nothing goes on being dragged; moves told late still drag',
    drags,
    (d) => d.right,
  );
}

async function releaseNeverCame(c, { slime, card, chip }) {
  const { h, E, settled, choose, otherTheme } = c;
  // A release that never comes (the menu of a Control-press takes it) leaves nothing behind: the next press,
  // in the fade of a change of theme, is one that only its click tells of, and it is what was pressed then.
  for (const [name, t] of [
    ['slime', slime],
    ['chip', chip],
  ]) {
    await E(`window.__got.jumps = 0, window.__got.opened = []`);
    await h.move(t.x, t.y, 1);
    await E(
      `window.__lose = (e) => { e.stopImmediatePropagation(); e.preventDefault(); }, ['pointerup', 'mouseup', 'click'].forEach((n) => addEventListener(n, window.__lose, true))`,
    );
    await h.mouse('mousePressed', t.x, t.y, { modifiers: 2 });
    await E(
      `document.elementFromPoint(${t.x}, ${t.y}).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })), 1`,
    );
    await h.mouse('mouseReleased', t.x, t.y, { modifiers: 2 });
    await E(`['pointerup', 'mouseup', 'click'].forEach((n) => removeEventListener(n, window.__lose, true))`);
    await h.move(card.x, card.y, 1);
    await E(choose(await otherTheme()));
    await h.until(
      `document.getAnimations().some((a) => a.effect && String(a.effect.pseudoElement || '').startsWith('::view-transition'))`,
      2000,
      5,
    );
    await h.mouse('mousePressed', card.x, card.y);
    await h.mouse('mouseReleased', card.x, card.y);
    await sleep(400);
    const got = await E(`window.__got`);
    say(
      c,
      'after one on a ' + name + ' whose release never came, a press in the fade of a change of theme opens its card and nothing else',
      { got },
      (g) => !g.jumps && g.opened.join() === card.href,
    );
    await h.move(2, 2, 1);
    await faded(c.h);
    await h.until(`!document.querySelector('.ag-box .m-joy')`, 8000);
  }
  await E(`localStorage.removeItem('agent-monitor.theme')`);
  await settled();
}

async function drawnAnew(c, { chip, badge }) {
  const { h, E } = c;
  // The other look and back: every chip is made anew, at the same place.
  const look = (l) =>
    `localStorage.setItem('agent-monitor.look', '"${l}"'), window.dispatchEvent(new StorageEvent('storage', { key: 'agent-monitor.look' }))`;
  const anew = () =>
    E(
      `(() => { const was = document.elementFromPoint(${chip.x}, ${chip.y}).closest('.ag-llabel'); ${look('professional')}; ${look('slimes')}; window.__anew = !was.isConnected; })()`,
    );
  const redrawn = await press(c, chip, { between: anew });
  h.check(
    'press: a chip drawn anew before the release opens its address, once',
    (await E(`window.__anew`)) && !redrawn.jumps && redrawn.opened.join() === chip.href,
    JSON.stringify(redrawn),
  );
  const onChip = `[...document.querySelectorAll('.ag-llabel')].find((n) => n.getAttribute('href') === '${chip.href}')`;
  say(
    c,
    'a chip that opens something else by the release opens nothing',
    { chip: await press(c, chip, { between: () => E(`${onChip}.setAttribute('href', '#/agents/other'), 1`) }) },
    none,
  );
  say(
    c,
    'a badge gone before the release opens nothing',
    {
      badge: await press(c, badge, { between: () => E(`document.elementFromPoint(${badge.x}, ${badge.y}).closest('.ag-need').remove()`) }),
    },
    none,
  );
}

/**
 * Checks a press without a move of the pointer before it: the drawing left out by a change of theme is
 * back for it, off the list of those left out, and stays until the release. The engine's frames are
 * held, which would bring it back too.
 */
export async function pressLeftOut(c) {
  const { h, E, open, settled, ahead, box } = c;
  for (const where of ['body', 'outside']) {
    await open();
    await settled();
    const t = (await targets(E))[where];
    await settled();
    await ahead();
    if (!t) {
      h.check('press: a slime to press on its ' + where, false);
      continue;
    }
    const before = await E(`(async () => {
        const real = window.requestAnimationFrame, held = [], shown = () => ${shownAt(c, t.id)};
        window.requestAnimationFrame = (f) => held.push(f);
        window.__free = () => { window.requestAnimationFrame = real; held.forEach((f) => real(f)); };
        addEventListener('mousedown', () => { window.__seen = { after: shown() }; window.__seen.listed = window.MascotGL.state().shelved === document.querySelectorAll('.m-gl-rest').length; }, { capture: true, once: true });
        document.documentElement.dataset.theme = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
        await new Promise((done) => setTimeout(done));
        return shown();
      })()`);
    await h.mouse('mousePressed', t.x, t.y);
    await E(`window.__free()`);
    await sleep(1500);
    const kept = await E(`window.MascotGL.of(${box(t.id)}).state`);
    await h.mouse('mouseReleased', t.x, t.y);
    const seen = { before, ...(await E(`window.__seen`)), kept };
    h.check(
      'press: a drawing left out after a change of theme is there for a press on its ' + where + ' and stays until the release',
      seen.before === 'none' && seen.after !== 'none' && seen.listed && kept === 'svg',
      JSON.stringify(seen),
    );
  }
}
