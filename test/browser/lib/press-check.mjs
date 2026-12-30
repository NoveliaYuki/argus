// A press of the mouse on a slime outside the diagram, or on a button, with something happening before
// the release: it is still that thing's click, once. `at` gives its point, `el` its element (expressions),
// `count` the clicks it has had so far; `anew` draws it anew.
import { sleep } from './harness.mjs';

// What the steps share: the thing pressed and the change of theme that fades.
function context(h, /** @type {{ at: string, el: string, count: string, anew?: string }} */ thing) {
  const E = (x) => h.evaluate(x);
  const fading = `document.getAnimations().some((a) => a.effect && String(a.effect.pseudoElement || '').startsWith('::view-transition'))`;
  const turn = () =>
    E(
      `import('/app/appearance.js').then((a) => { a.setChoice(document.documentElement.dataset.theme === 'light' ? 'dark' : 'light'); return true; })`,
    );
  const fade = async () => {
    await turn();
    await h.until(fading, 2000, 5);
  };
  return { h, E, ...thing, fading, turn, fade };
}

// Presses of it with something happening before the release: those not answered once.
async function pressesOfIt(c) {
  const { E, el, anew } = c;
  const kinds = {
    'with nothing in between': async () => {},
    'drawn anew before the release': anew && (() => E(`(() => { const n = ${el}; ${anew}; return true; })()`)),
    'pressed in the fade of a change of theme': 'before',
    'released in the fade of a change of theme': c.fade,
  };
  const out = {};
  for (const [kind, change] of Object.entries(kinds)) {
    if (!change) continue;
    const got = await clicksAfter(c, change);
    if (got !== 1) out[kind] = got;
  }
  return out;
}

// Not presses of it: those that are answered.
async function noPressesOfIt(c) {
  const { E, at, fade } = c;
  const wrong = {};
  const cover = () =>
    E(`(() => { const [x, y] = ${at}, m = document.createElement('button'); m.style.cssText = 'position:fixed;z-index:9999;width:40px;height:40px;left:' + (x - 20) + 'px;top:' + (y - 20) + 'px';
    document.body.append(m); document.addEventListener('pointerdown', (e) => { if (e.target !== m) m.remove(); }, { capture: true, once: true }); return true; })()`);
  for (const [kind, { before, change, extra, off = 0 }] of Object.entries({
    'let go elsewhere in the fade': { change: fade, off: 60 },
    'with Control, let go in the fade': { change: fade, extra: { modifiers: 2 } },
    'with Control in the fade': { before: fade, extra: { modifiers: 2 } },
    'on a menu over it that closes, in the fade': {
      before: async () => {
        await cover();
        await fade();
      },
    },
  })) {
    const got = await clicksAfterNoPress(c, { before, change, extra, off });
    if (got) wrong[kind] = got;
  }
  return wrong;
}

// A release that never comes (the menu of a Control-press takes it) leaves nothing behind: the next
// press, in the fade, is one that only its click tells of. Returns the clicks it counts.
async function afterLostRelease(c) {
  const { h, E, at, el, count, fading, fade } = c;
  await h.move(5, 500, 1);
  await h.until(`!(${fading}) && !(${el}).classList.contains('m-joy')`, 8000, 50);
  const [lx, ly] = await E(at);
  await h.move(lx, ly, 1);
  await E(
    `window.__lose = (e) => { e.stopImmediatePropagation(); e.preventDefault(); }, ['pointerup', 'mouseup', 'click'].forEach((n) => addEventListener(n, window.__lose, true))`,
  );
  await h.mouse('mousePressed', lx, ly, { modifiers: 2 });
  await E(`document.elementFromPoint(${lx}, ${ly}).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })), 1`);
  await h.mouse('mouseReleased', lx, ly, { modifiers: 2 });
  await E(`['pointerup', 'mouseup', 'click'].forEach((n) => removeEventListener(n, window.__lose, true))`);
  const had = await E(count);
  await fade();
  await h.mouse('mousePressed', lx, ly);
  await h.mouse('mouseReleased', lx, ly);
  await h.until(`${count} > ${had}`, 2000, 30);
  await sleep(300);
  return (await E(count)) - had;
}

// The clicks it counts for one press with `change` between press and release.
async function clicksAfter(c, change) {
  const { h, E, at, el, count, fading, turn } = c;
  await h.move(5, 500, 1);
  await h.until(`!(${fading}) && !(${el}).classList.contains('m-joy')`, 8000, 50);
  const [x, y] = await E(at);
  const before = await E(count);
  await h.move(x, y, 1);
  if (change === 'before') {
    await turn();
    await h.until(fading, 2000, 5);
  }
  await h.mouse('mousePressed', x, y);
  if (change !== 'before') await /** @type {() => Promise<unknown>} */ (change)();
  await h.mouse('mouseReleased', x, y);
  await h.until(`${count} > ${before}`, 2000, 30);
  // A second answer to the same press would come right after.
  await sleep(300);
  return (await E(count)) - before;
}

// The clicks it counts for what is no press of it.
async function clicksAfterNoPress(c, { before, change, extra, off }) {
  const { h, E, at, el, count, fading } = c;
  await h.move(5, 500, 1);
  await h.until(`!(${fading}) && !(${el}).classList.contains('m-joy')`, 8000, 50);
  const [x, y] = await E(at);
  const was = await E(count);
  await h.move(x, y, 1);
  if (before) await before();
  await h.mouse('mousePressed', x, y, extra);
  if (change) await change();
  await h.mouse('mouseReleased', x + off, y + off, extra);
  await sleep(700);
  return (await E(count)) - was;
}

/**
 * Checks that a press of the mouse on a thing is still its click, once, whatever
 * happens before the release.
 * @param {import('./harness.mjs').Harness} h
 * @param {string} name for the checks
 * @param {{ at: string, el: string, count: string, anew?: string }} thing expressions:
 *   its point, its element, the clicks it has had, and what draws it anew
 */
export async function pressCheck(h, name, /** @type {{ at: string, el: string, count: string, anew?: string }} */ { at, el, count, anew }) {
  const c = context(h, { at, el, count, anew });
  const out = await pressesOfIt(c);
  // Not presses of it: none is answered.
  const wrong = await noPressesOfIt(c);
  const next = await afterLostRelease(c);
  h.check(
    'after a press on ' + name + ' whose release never came, the next one, in the fade of a change of theme, is its click',
    next === 1,
    String(next),
  );
  h.check(
    'a press on ' + name + ' that is let go elsewhere, has Control held or was on something else is not its click',
    !Object.keys(wrong).length,
    JSON.stringify(wrong),
  );
  await c.E(`localStorage.removeItem('agent-monitor.theme')`);
  h.check('a press on ' + name + ' is its click, once, whatever happens before the release', !Object.keys(out).length, JSON.stringify(out));
}
