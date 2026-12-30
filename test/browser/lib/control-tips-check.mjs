// The diagram's buttons have the page's tooltip, as the other icon buttons do:
// each says its own name and no other words, in full screen too, and none has
// the browser's own title besides.

import { sleep } from './harness.mjs';

const BUTTONS = '.ag-controls button';
const SHOWN = `(() => { const t = document.getElementById('tooltip'); if (!t || t.hidden || !t.classList.contains('show')) return ''; const r = t.getBoundingClientRect(); const layer = document.fullscreenElement || document.querySelector('.v3-fs-fallback'); const seen = !layer || layer.contains(t); return seen && r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight ? t.textContent : 'out of sight: ' + t.textContent; })()`;

/**
 * Checks the tooltip of each of the diagram's buttons.
 * @param {import('./harness.mjs').Harness} h
 */
export async function checkControlTips(h) {
  const E = (x) => h.evaluate(x);
  const centre = (i) =>
    E(
      `(() => { const r = document.querySelectorAll('${BUTTONS}')[${i}].getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`,
    );
  const over = async (i) => {
    await h.move(400, 200);
    await sleep(100);
    const c = await centre(i);
    await h.move(c[0], c[1]);
    await h.until(SHOWN, 1500, 50);
    return E(SHOWN);
  };
  const names = await E(`[...document.querySelectorAll('${BUTTONS}')].map((b) => b.getAttribute('aria-label'))`);
  const said = [];
  for (let i = 0; i < names.length; i++) said.push(await over(i));
  h.check(
    'each diagram button has a tooltip that is its name',
    names.length === 5 && said.join() === names.join(),
    JSON.stringify({ names, said }),
  );
  h.check('no diagram button has a browser title besides', (await E(`document.querySelectorAll('.ag-controls [title]').length`)) === 0);
  await h.shot('agents-control-tip-' + (h.opts.theme || 'dark'));
  const c = await centre(names.length - 1);
  await h.click(c[0], c[1]);
  const full = await h.until(`!!document.fullscreenElement`, 4000);
  await sleep(500);
  const inside = await over(1);
  await h.shot('agents-control-tip-full-' + (h.opts.theme || 'dark'));
  h.check('in full screen the tooltip is drawn too', full && inside === names[1], JSON.stringify([full, inside]));
  await E(`document.exitFullscreen().then(() => true)`);
  await sleep(500);
  const after = await over(names.length - 1);
  h.check('and after full screen the last button says Full screen again', after === 'Full screen', after);
  // a browser that refuses: the view only covers the window
  await E(`(document.querySelector('.ag-cv').requestFullscreen = () => Promise.reject(new Error('refused')), true)`);
  await h.click(...(await centre(names.length - 1)));
  await sleep(500);
  const covered = await over(1);
  h.check(
    'over a view that only fills the window the tooltip is drawn too',
    covered === names[1] && (await E(`!!document.querySelector('.v3-fs-fallback')`)),
    covered,
  );
  await h.click(...(await centre(names.length - 1)));
  await E(`(delete document.querySelector('.ag-cv').requestFullscreen, true)`);
  await sleep(300);
  await h.move(400, 200);
  await sleep(100);
}
