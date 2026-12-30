// Clicks in the far view, with a real pointer: a slime jumps with hearts and
// opens nothing, the name and the rest of the card open the details, in both
// looks.

import { sleep } from './harness.mjs';

const ZOOM = `(() => {
  const c = document.querySelector('.ag-cv'), r = c.getBoundingClientRect();
  const k = new DOMMatrix(document.querySelector('.ag-world').style.transform).a;
  c.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: true, deltaY: -Math.log(0.54 / k) * 100, clientX: r.left + r.width / 2, clientY: r.top + r.height / 3 }));
})()`;

// Whether the details are open, and putting them away again.
const OPENED = `(() => { const d = document.getElementById('ag-drawer'); return location.hash.startsWith('#/agents/') || (!!d && !d.hidden); })()`;
const AWAY = `(() => { const d = document.getElementById('ag-drawer'); if (d && !d.hidden) d.querySelector('.ag-dr-close').click(); else if (location.hash.startsWith('#/agents/')) history.back(); })()`;

// The places of a card of that type: of its name, of the card beside everything
// (where only the card answers), of its slime, and just left of the slime's body.
const PLACES = (/** @type {string} */ type) => `(() => {
  const host = document.querySelector('.ag-cv').getBoundingClientRect();
  const b = [...document.querySelectorAll('.ag-box[data-type="${type}"]')].find((n) => { const r = n.getBoundingClientRect(); return r.left > host.left && r.right < host.right && r.top > host.top && r.bottom < host.bottom; });
  if (!b) return null;
  const rect = (s) => b.querySelector(s)?.getBoundingClientRect(), c = b.getBoundingClientRect(), mid = (r) => [r.left + r.width / 2, r.top + r.height / 2];
  const name = rect('.sl-name') || rect('.ag-name'), pic = rect('.sl-pic'), body = rect('.m-jelly > path');
  const places = { name: mid(name), card: [c.right - 6, c.bottom - 6], slime: pic && mid(pic), beside: body && [body.left - 3, body.top + body.height * 0.7] };
  const out = Object.entries(places).filter(([, p]) => p && !b.contains(document.elementFromPoint(...p))).map(([n]) => n);
  return { id: b.dataset.id, out, places };
})()`;

// What a click on a slime comes to: its jump and hearts.
const JUMPED = (/** @type {string} */ id) => `(async () => {
  const m = document.querySelector('.ag-box[data-id="' + ${JSON.stringify(id)} + '"] .mascot');
  let joy = false, hearts = false;
  for (let i = 0; i < 60 && !(joy && hearts); i++) {
    await new Promise((r) => requestAnimationFrame(r));
    joy ||= m.classList.contains('m-joy');
    hearts ||= [...m.querySelectorAll('.m-heart')].some((n) => Number(getComputedStyle(n).opacity) > 0.2);
  }
  return { joy, hearts };
})()`;

/**
 * Clicks one place of a card and says what came of it, then puts the details away.
 * @param {import('./harness.mjs').Harness} h
 * @param {string} id
 * @param {number[]} at
 * @param {boolean} slime the place is the slime's
 */
async function press(h, id, at, slime) {
  await h.click(at[0], at[1]);
  const jump = slime ? await h.evaluate(JUMPED(id)) : null;
  await sleep(500);
  const opened = await h.evaluate(OPENED);
  if (opened) await h.evaluate(AWAY);
  await sleep(slime ? 1500 : 800);
  return { opened, ...jump };
}

/**
 * The clicks on one card far out.
 * @param {import('./harness.mjs').Harness} h the far view is shown
 * @param {string} look
 * @param {string} type of the card
 */
async function onCard(h, look, type) {
  const at = await h.evaluate(PLACES(type));
  const on = `${look}, far out, the ${type}`;
  if (!h.check(`${on}: a card to click, every place its own`, !!at && !at.out.length, JSON.stringify(at))) return;
  for (const place of ['name', 'card']) {
    const got = await press(h, at.id, at.places[place], false);
    h.check(`${on}: a click on ${place === 'name' ? 'its name' : 'the card'} opens the details`, got.opened, JSON.stringify(got));
  }
  if (look === 'slimes') await onSlime(h, on, type, at);
}

/**
 * The clicks on the slime of one card far out.
 * @param {import('./harness.mjs').Harness} h
 * @param {string} on what the checks are about
 * @param {string} type of the card
 * @param {any} at the card and its places
 */
async function onSlime(h, on, type, at) {
  // Also a near miss just beside it. On the body itself the slime's element takes
  // a click too, whatever the diagram says; beside it only the diagram does.
  const beside = 'just beside its slime';
  for (const place of ['slime', 'beside']) {
    const got = await press(h, at.id, at.places[place], true);
    h.check(
      `${on}: a click ${place === 'slime' ? 'on its slime' : beside} makes it jump with hearts and opens nothing`,
      got.joy && got.hearts && !got.opened,
      JSON.stringify(got),
    );
  }
}

/**
 * Checks the clicks in the far view, in both looks.
 * @param {import('./harness.mjs').Harness} h
 * @param {string} base the server's address; the page is loaded again for each look
 */
export async function checkFarClicks(h, base) {
  await h.viewport(1512, 982);
  for (const look of ['slimes', 'professional']) {
    const set = await h.page('Page.addScriptToEvaluateOnNewDocument', {
      source: `try { localStorage.setItem('agent-monitor.look', '"${look}"'); localStorage.removeItem('agent-monitor.agents.view3'); } catch (e) {}`,
    });
    await h.page('Page.navigate', { url: 'about:blank' });
    await h.load(base);
    await h.until(`!!document.querySelector('.ag-cv[data-skin="${look}"] .ag-box[data-type="worker"]')`, 25000);
    await sleep(800);
    await h.evaluate(ZOOM);
    await sleep(900);
    h.check(
      `${look}: zoomed out to 54 % with no semantic zoom switch`,
      await h.evaluate(
        `Math.abs(new DOMMatrix(document.querySelector('.ag-world').style.transform).a - 0.54) < 0.02 && !document.querySelector('.ag-cv').dataset.zoom`,
      ),
    );
    for (const type of ['orchestrator', 'coordinator', 'worker']) await onCard(h, look, type);
    await h.page('Page.removeScriptToEvaluateOnNewDocument', { identifier: set.identifier });
  }
}
