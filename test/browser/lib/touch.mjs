// Fingers for the checks of the phone: a tab of a phone's size with touch
// input, and taps, drags and pinches through Chrome's own input.
//
// Every size gets a tab of its own: Chrome sends no more emulated touches to a
// tab that has taken a pinch and then loaded another document.

import { sleep } from './harness.mjs';

export const PHONES = [
  [412, 839],
  [863, 360],
];

/**
 * Opens a new tab of that size on the Agents page and closes the one before it.
 * @param {any} h the check's Harness
 * @param {string} base
 * @param {number[]} size [width, height]
 * @param {object} [tab]
 * @param {string} [tab.look] 'slimes' or 'professional'
 * @param {string} [tab.script] run before the page's own
 * @param {boolean} [tab.touch] false: a tab under a mouse
 */
export async function phoneTab(h, base, /** @type {number[]} */ [width, height], { look = 'slimes', script = '', touch = true } = {}) {
  const { targetInfos } = await h.cdp.send('Target.getTargets');
  h.session = null; // what the closing tabs say is not this check's
  const { targetId } = await h.cdp.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await h.cdp.send('Target.attachToTarget', { targetId, flatten: true });
  for (const t of targetInfos) if (t.type === 'page') await h.cdp.send('Target.closeTarget', { targetId: t.targetId });
  h.session = sessionId;
  for (const m of ['Runtime.enable', 'Log.enable', 'Page.enable']) await h.page(m);
  await h.viewport(width, height);
  if (touch) await h.page('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await h.page('Page.addScriptToEvaluateOnNewDocument', {
    source: `try { localStorage.setItem('agent-monitor.look', ${JSON.stringify(JSON.stringify(look))}); localStorage.removeItem('agent-monitor.agents.view3'); } catch (e) {}\n${script}`,
  });
  await h.page('Page.navigate', { url: base + '#/agents' });
  await h.until(
    `!document.documentElement.hasAttribute('data-veil') && !!document.querySelector('.ag-box')${look === 'slimes' ? " && !!document.querySelector('.ag-box .mascot')" : ''}`,
    20000,
  );
  await sleep(1200);
}

/**
 * Makes the moves of up to several fingers on the page.
 * @param {import('./harness.mjs').Harness} h
 */
export function fingers(h) {
  const send = (type, points) =>
    h.page('Input.dispatchTouchEvent', { type, touchPoints: points.map((p) => ({ x: p.x, y: p.y, id: p.id })) });
  const down = new Map();
  const at = () => [...down].map(([id, [x, y]]) => ({ id, x, y }));
  const api = {
    async down(id, x, y) {
      down.set(id, [x, y]);
      await send('touchStart', at());
    },
    // Every finger named goes by its steps to its place: { id: [x, y] }.
    async move(to, steps = 8) {
      const from = new Map(down);
      for (let i = 1; i <= steps; i++) {
        for (const [id, [x, y]] of Object.entries(to)) {
          const [fx, fy] = from.get(Number(id));
          down.set(Number(id), [fx + ((x - fx) * i) / steps, fy + ((y - fy) * i) / steps]);
        }
        await send('touchMove', at());
        await sleep(16);
      }
    },
    // One finger lifts, the others stay.
    async lift(id) {
      const [x, y] = down.get(id);
      down.delete(id);
      // A touchEnd that names a point lifts that finger only.
      await send('touchEnd', down.size ? [{ x, y, id }] : []);
      await sleep(60);
    },
    async up() {
      down.clear();
      await send('touchEnd', []);
      await sleep(150);
    },
    async tap(x, y) {
      await api.down(0, x, y);
      await sleep(30);
      await api.up();
    },
  };
  return api;
}
