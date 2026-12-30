// The dot grid behind the diagram keeps its distance: far out, below half size,
// only every second dot is drawn. The view is fitted again at the end.

import { sleep } from './harness.mjs';

/**
 * Checks that the dot grid thins out when the view is zoomed far out.
 * @param {import('./harness.mjs').Harness} h
 */
export async function checkDotGrid(h) {
  const E = (x) => h.evaluate(x);
  const press = async (sel, n) => {
    for (let i = 0; i < n; i++) {
      await E(`document.querySelector('${sel}').click()`);
      await sleep(380);
    }
  };
  const read = () =>
    E(
      `(() => { const m = /scale\\(([\\d.]+)\\)/.exec(document.querySelector('.ag-world').style.transform); return [+m[1], parseFloat(document.querySelector('.ag-dots').style.backgroundSize)]; })()`,
    );
  await press('.ag-zoomword', 1);
  const full = await read();
  await press('.ag-btn[aria-label="Zoom out"]', 8);
  const far = await read();
  await h.shot('agents-dots-far-' + (h.opts.theme || 'dark'));
  h.check(
    'far out the grid’s dots stay apart: 28 px at full size, not under 14 px at a quarter',
    Math.abs(full[1] - 28) < 0.1 && far[0] <= 0.26 && far[1] >= 13.9 && Math.abs(far[1] - 56 * far[0]) < 0.1,
    JSON.stringify({ full, far }),
  );
  await press('.ag-btn[aria-label^="Fit"]', 1);
  await sleep(300);
}
