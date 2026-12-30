// A drag from anything on the diagram (a card, a slime, a text, a badge, a
// connection) pans it all the way and opens nothing. Both looks, real mouse
// input with the button held, which is what starts the browser's own drag of
// a link.

import { sleep } from './harness.mjs';

const TARGETS = {
  professional: ['.ag-box[data-type="worker"] .ag-open', '.ag-box .ag-name', '.ag-need', '.ag-llabel', '.ag-hit'],
  slimes: [
    '.ag-box[data-type="worker"] .ag-open',
    '.ag-box[data-type="worker"] .mascot',
    '.ag-box .sl-text',
    '.ag-need',
    '.ag-llabel',
    '.ag-hit',
  ],
};

// A point of the first element of the selector that is on top there.
const pointJs = (sel) => `(() => {
  for (const n of document.querySelectorAll(${JSON.stringify(sel)})) {
    const points = [];
    if (n.getTotalLength) for (let i = 1; i < 20; i++) { const p = n.getPointAtLength(n.getTotalLength() * i / 20).matrixTransform(n.getScreenCTM()); points.push([p.x, p.y]); }
    else { const r = n.getBoundingClientRect(); points.push([r.left + r.width / 2, r.top + r.height / 2]); }
    for (const [x, y] of points) { const top = document.elementFromPoint(x, y); if (top && (top === n || n.contains(top))) return [x, y]; }
  }
  return null;
})()`;

const AT = `(() => { const m = new DOMMatrix(document.querySelector('.ag-world').style.transform); return { x: m.e, y: m.f }; })()`;
const OPENED = `({ hash: location.hash, doc: !!document.querySelector('.ag-doc:not([hidden])'), drawer: !!document.querySelector('.ag-drawer:not([hidden])') })`;

/**
 * Checks, in both looks, that a drag from anything on the diagram pans it and
 * opens nothing, also when its click comes late, and that the press after a
 * drag with no click works.
 * @param {import('./harness.mjs').Harness} h
 * @param {(look: string) => Promise<unknown>} useLook loads a look and leaves the diagram drawn
 */
export async function checkDrag(h, useLook) {
  const E = (x) => h.evaluate(x);
  for (const look of ['professional', 'slimes']) {
    await useLook(look);
    // Not every engine sends a click when a drag ends (the app's web view does
    // not always): the next press is still its own.
    const zoomWord = `document.querySelector('.ag-zoomword').textContent`;
    await E(
      `(() => { const c = document.querySelector('.ag-cv'), ev = (type, x) => c.dispatchEvent(new PointerEvent(type, { pointerId: 9, button: 0, clientX: x, clientY: 300, bubbles: true })); ev('pointerdown', 300); ev('pointermove', 340); ev('pointerup', 340); return true; })()`,
    );
    await sleep(250);
    const was = await E(zoomWord);
    const plus = await h.center('.ag-btn[aria-label="Zoom in"]');
    await h.click(plus[0], plus[1]);
    await sleep(500);
    h.check(
      `${look}: after a drag that ended without a click, the first press on a button works`,
      (await E(zoomWord)) !== was,
      was + ' -> ' + (await E(zoomWord)),
    );
    // A finger's click may come a moment after the drag ended: it opens nothing.
    const late =
      await E(`(async () => { const a = document.querySelector('.ag-box[data-type="worker"] .ag-open'), hash = location.hash, r = a.getBoundingClientRect(), y = r.top + 5;
      const ev = (type, x) => a.dispatchEvent(new PointerEvent(type, { pointerId: 9, pointerType: 'touch', button: 0, clientX: x, clientY: y, bubbles: true }));
      ev('pointerdown', r.left + 5); ev('pointermove', r.left + 12); ev('pointerup', r.left + 12);
      await new Promise((done) => setTimeout(done, 20));
      a.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
      await new Promise((done) => setTimeout(done, 150));
      return { hash, now: location.hash, doc: !!document.querySelector('.ag-doc:not([hidden])') }; })()`);
    h.check(`${look}: a click that comes a moment after a drag opens nothing`, late.now === late.hash && !late.doc, JSON.stringify(late));
    for (const sel of TARGETS[look]) {
      await E(`document.querySelector('.ag-btn[aria-label^="Fit"]').click()`);
      await sleep(500);
      const p = await E(pointJs(sel));
      if (!p) {
        h.check(`${look}: there is a ${sel} to drag from`, false);
        continue;
      }
      const before = await E(AT),
        shut = await E(OPENED);
      await h.move(p[0], p[1], 2);
      await h.mouse('mousePressed', p[0], p[1]);
      for (let i = 1; i <= 10; i++) {
        await h.mouse('mouseMoved', p[0] + 12 * i, p[1] - 8 * i, { buttons: 1 });
        await sleep(16);
      }
      await h.mouse('mouseReleased', p[0] + 120, p[1] - 80);
      h.pointer = [p[0] + 120, p[1] - 80];
      await sleep(300);
      const after = await E(AT),
        now = await E(OPENED);
      const by = [after.x - before.x, after.y - before.y];
      h.check(
        `${look}: a drag from ${sel} pans all the way and opens nothing`,
        Math.abs(by[0] - 120) < 1.5 && Math.abs(by[1] + 80) < 1.5 && JSON.stringify(now) === JSON.stringify(shut),
        JSON.stringify({ by, shut, now }),
      );
    }
  }
}
