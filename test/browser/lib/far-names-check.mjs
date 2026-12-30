// Across zoomed-out, normal and zoomed-in views in both looks, with a one-line
// card and long names among the others: no semantic zoom hides or reveals
// elements, cards of each kind keep one consistent font size, names stay inside
// their cards with no card overlapping another, and a lowered window rests where
// a fresh load of that window rests.

import { sleep } from './harness.mjs';

const ZOOM = (/** @type {number} */ want) => `(() => {
  const c = document.querySelector('.ag-cv'), r = c.getBoundingClientRect();
  const k = new DOMMatrix(document.querySelector('.ag-world').style.transform).a;
  c.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: true, deltaY: -Math.log(${want} / k) * 100, clientX: r.left + r.width / 2, clientY: r.top + r.height / 3 }));
})()`;

const LONG_COORDS = ['Lantern Works', 'Harbor and Lantern Works'];
const LONG_JOBS = ['docs-sweep', 'index-verify', 'nightly-index-rebuild'];

const TEAM = (/** @type {string} */ look) => `(() => {
  try {
    localStorage.setItem('agent-monitor.look', '"${look}"');
    localStorage.removeItem('agent-monitor.agents.view3');
  } catch {}
  const real = window.fetch.bind(window);
  window.fetch = async (u, o) => {
    const r = await real(u, o);
    if (!String(u.url || u).includes('api/v3/pipeline') || !r.ok) return r;
    const d = await r.json();
    const lanes = d.lanes.filter((l) => l.kind !== 'orchestrator');
    d.lanes.push({ ...lanes[0], name: 'Lumen', tasks: [] });
    if (${look === 'professional'}) {
      const jobs = ${JSON.stringify(LONG_JOBS)};
      const running = lanes.flatMap((l) => l.tasks || []).flatMap((t) => t.steps || []).filter((s) => s.status === 'running');
      running.slice(0, jobs.length).forEach((s, i) => { s.job = jobs[i]; });
      ${JSON.stringify(LONG_COORDS)}.forEach((name, i) => { if (lanes[i]) lanes[i].name = name; });
      d.lanes.push({ ...lanes[0], name: 'Gateway Six', tasks: [] });
    }
    return new Response(JSON.stringify(d), { status: 200, headers: r.headers });
  };
})();`;

const NAMES = `(() => {
  const k = new DOMMatrix(document.querySelector('.ag-world').style.transform).a, cv = document.querySelector('.ag-cv');
  const slimes = cv.dataset.skin === 'slimes';
  const shown = (n) => !!n && n.getClientRects().length > 0 && getComputedStyle(n).display !== 'none';
  const cards = [...document.querySelectorAll('.ag-box')].map((b) => {
    const n = b.querySelector(slimes ? '.sl-name' : '.ag-name'), r = n.getBoundingClientRect(), c = b.getBoundingClientRect();
    const solo = !!b.querySelector('.pr-solo');
    const hid = [];
    if (slimes) {
      if (!shown(b.querySelector('.sl-when'))) hid.push('sl-when');
      if (b.dataset.type === 'worker' && !shown(b.querySelector('.sl-rn'))) hid.push('sl-rn');
      const t = b.querySelector('.sl-task');
      if (t && t.textContent.trim() && !shown(t)) hid.push('sl-task');
    } else {
      if (!shown(b.querySelector('.pr-ico'))) hid.push('pr-ico');
      if (!shown(b.querySelector('.pr-status > span:last-child'))) hid.push('pr-status');
      if (b.querySelector('.pr-body') && !shown(b.querySelector('.pr-tx'))) hid.push('pr-tx');
      if (b.dataset.type === 'orchestrator' && !shown(b.querySelector('.ag-extra-orch'))) hid.push('ag-extra-orch');
    }
    const revealed = [...b.querySelectorAll('.ag-note, .ag-role')].filter(shown).map((x) => x.className);
    return {
      id: b.dataset.id, type: b.dataset.type, c, size: parseFloat(getComputedStyle(n).fontSize), solo, hid, revealed,
      out: r.left < c.left - 0.5 || r.right > c.right + 0.5 || r.top < c.top - 0.5 || r.bottom > c.bottom + 0.5,
    };
  });
  const of = (type) => cards.filter((c) => c.type === type);
  const uneven = ['orchestrator', 'coordinator', 'worker'].filter((t) => new Set(of(t).map((c) => c.size)).size > 1);
  const pillsHid = [...document.querySelectorAll('.ag-llabel span')].filter((n) => !shown(n)).length;
  return {
    k: +k.toFixed(3),
    zoom: cv.dataset.zoom || '',
    mixed: cards.some((c) => c.id === 'c:Lumen') && (slimes || (of('coordinator').some((c) => c.solo) && of('coordinator').some((c) => !c.solo))),
    uneven,
    pillsHid,
    hid: cards.filter((c) => c.hid.length).map((c) => c.id + ':' + c.hid.join()),
    revealed: cards.filter((c) => c.revealed.length).map((c) => c.id + ':' + c.revealed.join()),
    bad: cards.filter((c) => c.out).map((c) => c.id + ' out of its card'),
    over: cards.filter((a, i) => cards.slice(i + 1).some((b) => a.c.left < b.c.right && b.c.left < a.c.right && a.c.top < b.c.bottom && b.c.top < a.c.bottom)).map((c) => c.id),
  };
})()`;

const VIEW = `(() => {
  const cv = document.querySelector('.ag-cv'), world = document.querySelector('.ag-world').style, m = new DOMMatrix(world.transform);
  return { x: m.e, y: m.f, k: m.a, room: [cv.clientWidth, cv.clientHeight], drawn: [parseFloat(world.width), parseFloat(world.height)] };
})()`;

async function loaded(/** @type {import('./harness.mjs').Harness} */ h, /** @type {string} */ base) {
  await h.page('Page.navigate', { url: 'about:blank' });
  await h.page('Page.navigate', { url: base });
  await h.until(
    `!document.documentElement.hasAttribute('data-veil') && !!document.querySelector('.ag-cv[data-skin] .ag-box[data-id="c:Lumen"]')`,
    25000,
  );
  await sleep(1500);
}

async function lowerWindow(/** @type {import('./harness.mjs').Harness} */ h, /** @type {string} */ base) {
  await h.viewport(1512, 982);
  await loaded(h, base);
  const at = await h.evaluate(VIEW);
  const [wide, tall] = at.drawn;
  const width = Math.round(wide * 0.775 + 56 + 1512 - at.room[0]);
  const lines = (/** @type {number} */ k) => Math.round(tall * k + 56 + 982 - at.room[1]);
  await h.viewport(width, lines(1.3) + 200);
  await loaded(h, base);
  await h.viewport(width, lines(0.58));
  await sleep(900);
  const lower = await h.evaluate(VIEW);
  await loaded(h, base);
  const fresh = await h.evaluate(VIEW);
  const said = JSON.stringify({ lower, fresh });
  h.check(
    'professional: a view in a window made lower rests as a fresh load of that window',
    Math.abs(lower.k - fresh.k) < 0.0005 && Math.abs(lower.x - fresh.x) < 0.5 && Math.abs(lower.y - fresh.y) < 0.5,
    said,
  );
  await h.viewport(1512, 982);
}

const intact = (s, k) => Math.abs(s.k - k) < 0.008 && !s.zoom && s.mixed && !s.hid.length && !s.revealed.length && !s.pillsHid;

async function inLook(h, look) {
  for (const k of [0.35, 0.45, 0.62, 1, 1.5]) {
    await h.evaluate(ZOOM(k));
    await sleep(600);
    const s = await h.evaluate(NAMES);
    const at = `${look}, at ${Math.round(k * 100)} %`;
    const said = JSON.stringify(s);
    h.check(`${at}: no semantic zoom switch, nothing hidden and nothing revealed`, intact(s, k), said);
    h.check(
      `${at}: consistent name sizes per kind, every name inside its card, no card overlapping another`,
      !s.uneven.length && !s.bad.length && !s.over.length,
      said,
    );
    if (h.opts.out) await h.shot(`far-names-${look}-${h.opts.theme || 'dark'}-${Math.round(k * 100)}`);
  }
}

/**
 * Checks cards and names across zoom levels, in both looks.
 * @param {import('./harness.mjs').Harness} h
 * @param {string} base the server's address; the page is loaded again for each look
 */
export async function checkFarNames(h, base) {
  for (const look of ['professional', 'slimes']) {
    const set = await h.page('Page.addScriptToEvaluateOnNewDocument', { source: TEAM(look) });
    await h.page('Page.navigate', { url: 'about:blank' });
    await h.page('Page.navigate', { url: base });
    await h.until(
      `!document.documentElement.hasAttribute('data-veil') && !!document.querySelector('.ag-cv[data-skin="${look}"] .ag-box[data-id="c:Lumen"]')`,
      25000,
    );
    await sleep(800);
    await inLook(h, look);
    if (look === 'professional') await lowerWindow(h, base);
    await h.page('Page.removeScriptToEvaluateOnNewDocument', { identifier: set.identifier });
  }
}
