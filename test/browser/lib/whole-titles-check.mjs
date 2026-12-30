// Task titles of many lengths and scripts, all invented, on teams of one, six
// and nine coordinators with twelve workers under the first. In the Professional
// look a title stands whole on up to three lines of a coordinator's card and two
// of a worker's, and only a longer one ends in "..."; no text leaves its card,
// no card lies over another, cards and line ends sit on whole pixels, and a
// live title change updates card height and lines cleanly. In the Slimes look
// the names of the cards in one row stand at one height, and the box about a
// clicked coordinator stays away while its slime jumps and stays away if the
// pointer leaves before the jump ends.

import { sleep } from './harness.mjs';

// Invented titles covering plain words, digits/dates/versions, an overlong
// single word, unspaced CJK, RTL Arabic, ZWJ/flag/combining emoji, and HTML.
const MIXED = [
  'Release 2.11.14 on 2031-11-29 with 10111 checks and 11101 steps before closing',
  'https://example.invalid/very/long/unspaced/identifier/segment/path',
  '秋の市の前に予備のランタンを色別に仕分けて木箱に札を貼る作業を完了する',
  'ترتيب الفوانيس الاحتياطية حسب اللون قبل افتتاح المعرض الخريفي القادم',
  'Check 👨\u200d👩\u200d👧\u200d👦 🇫🇷 cafe\u0301 🏮 lanterns before opening the autumn fair',
  'Keep <b>bold</b> and <script>tags</script> plain in every title of the card',
  'Sort the spare lanterns by colour before the autumn fair opens and label every crate with care',
  'Patch 9.0.12 for 2031-08-15',
  'Sort the spare lanterns by colour before the autumn fair opens',
];

const TEAM = (/** @type {number} */ coords, /** @type {number} */ workers) => `(() => {
  const mixed = ${JSON.stringify(MIXED)};
  window.__titles = {};
  window.__overrideTitle = null;
  const OrigES = window.EventSource;
  if (OrigES) {
    window.EventSource = class extends OrigES {
      addEventListener(type, fn, opts) {
        if (type === 'work' || type === 'pipeline') return;
        return super.addEventListener(type, fn, opts);
      }
    };
  }
  const real = window.fetch.bind(window);
  window.fetch = async (u, o) => {
    const r = await real(u, o);
    const url = String(u.url || u);
    if (new URL(url, location.href).pathname === '/api/work' && r.ok) {
      const w = await r.json();
      w.needs_owner = [{ task: 'T-12', coordinator: 'Lumen', question: 'Approve the 2031-11-29 lantern schedule?' }];
      return new Response(JSON.stringify(w), { status: 200, headers: r.headers });
    }
    if (!url.includes('api/v3/pipeline') || !r.ok) return r;
    const d = await r.json();
    const top = d.lanes.filter((l) => l.kind === 'orchestrator');
    const some = d.lanes.filter((l) => l.kind !== 'orchestrator');
    const step = some.flatMap((l) => l.tasks || []).flatMap((t) => t.steps || []).find((s) => s.job && s.started && !s.ended);
    const task = some.flatMap((l) => l.tasks || []).find((t) => !t.needs_owner);
    const names = ['Lumen', 'Orchard', 'Juniper', 'Lantern', 'Meadow', 'Harbor', 'Willow', 'Pebble', 'Comet'];
    const lanes = names.slice(0, ${coords}).map((name, i) => {
      const t = JSON.parse(JSON.stringify(task));
      t.task = 'T-' + (12 + i * 7);
      t.title = (i === 0 && window.__overrideTitle) || mixed[i % mixed.length];
      // First coordinator carries a 3-line title with both "Needs you" and a progress bar.
      t.needs_owner = i === 0 ? { question: 'Approve the 2031-11-29 lantern schedule?' } : null;
      t.criteria = i === 0 ? { met: 3, total: 5 } : t.criteria;
      const many = i ? i % 3 : ${workers};
      t.steps = Array.from({ length: many }, (_, n) => ({ ...step, job: 'J-' + (7000 + 100 * i + n) }));
      window.__titles[t.task] = t.title;
      return { ...some[i % some.length], name, tasks: [t] };
    });
    for (const l of top) for (const t of l.tasks || []) window.__titles[t.task] = t.title || '';
    d.lanes = [...top, ...lanes];
    return new Response(JSON.stringify(d), { status: 200, headers: r.headers });
  };
})();`;

const PRO = `(() => {
  const rect = (n) => n.getBoundingClientRect();
  const hit = (a, b) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
  const cards = [...document.querySelectorAll('.ag-cv[data-skin="professional"] .ag-box')];
  const cut = [], out = [], over = [], crossed = [], steps = [], htmlLeak = [], halfPx = [], lines = {};
  for (const b of cards) {
    const r = rect(b), type = b.dataset.type, id = b.dataset.id;
    for (const prop of ['left', 'top', 'width', 'height']) {
      const v = parseFloat(b.style[prop]);
      if (!Number.isInteger(v)) halfPx.push(id + '.' + prop + '=' + v);
    }
    const tx = [...b.querySelectorAll('.pr-tx')];
    if (tx.length) {
      const most = type === 'worker' ? 2 : 3;
      const tid = b.querySelector('.pr-tid')?.textContent || '';
      const said = tx.map((n) => n.textContent).join('').replace(/\\s+/g, ' ').trim();
      const long = tx.some((n) => n.scrollWidth > n.clientWidth + 0.5);
      const full = window.__titles?.[tid] || said;
      const whole = !long && said === full;
      const spent = tx.length === most && tx.slice(0, -1).every((n) => n.scrollWidth <= n.clientWidth + 0.5);
      if (!whole && !(spent && said === full)) cut.push(id + ' ' + tx.length + ' lines of ' + most);
      if (tx.some((n) => n.querySelector('*'))) htmlLeak.push(id);
      if (!tx[0].textContent.trim() && full) cut.push(id + ' empty first line');
      lines[tx.length] = (lines[tx.length] || 0) + 1;
      const base = type === 'orchestrator' ? 80 : 54;
      if (b.offsetHeight !== base + 18 * (tx.length - 1)) steps.push(id + ' ' + b.offsetHeight + 'px with ' + tx.length);
    }
    const texts = [...b.querySelectorAll('.ag-name, .pr-status, .pr-tid, .pr-tx, .ag-time')].filter((n) => n.textContent && n.getClientRects().length);
    for (const n of texts) {
      const q = rect(n);
      if (q.left < r.left - 0.5 || q.right > r.right + 0.5 || q.top < r.top - 0.5 || q.bottom > r.bottom + 0.5) out.push(id + ' ' + n.className);
    }
    texts.forEach((a, i) => texts.slice(i + 1).forEach((c) => { if (!a.contains(c) && !c.contains(a) && hit(rect(a), rect(c))) crossed.push(id + ' ' + a.className + ' x ' + c.className); }));
  }
  cards.forEach((a, i) => cards.slice(i + 1).forEach((b) => { if (hit(rect(a), rect(b))) over.push(a.dataset.id + ' x ' + b.dataset.id); }));
  const first = cards.find((b) => b.dataset.id === 'c:Lumen');
  const firstNeed = first?.querySelector('.ag-need'), firstBar = first?.querySelector('.ag-bar');
  const needClear = !firstNeed || !cards.some((b) => b !== first && hit(rect(firstNeed), rect(b)));
  const threeWithNeed = !!first && first.querySelectorAll('.pr-tx').length === 3 && !!firstNeed && !!firstBar && needClear;
  return { cards: cards.length, zoom: document.querySelector('.ag-cv').dataset.zoom || '', lines, cut, out, over, crossed, steps, htmlLeak, halfPx, threeWithNeed };
})()`;

const LEVEL = `(() => {
  const rows = {};
  for (const b of document.querySelectorAll('.ag-cv[data-skin="slimes"] .ag-box')) {
    const key = b.dataset.type + ' at ' + b.style.top;
    const name = b.querySelector('.sl-name').getBoundingClientRect();
    (rows[key] ||= []).push(name.top);
  }
  const apart = Object.entries(rows).filter(([, r]) => r.length > 1).map(([key, r]) => [key, r.length, +(Math.max(...r) - Math.min(...r)).toFixed(2)]);
  const tasks = new Set([...document.querySelectorAll('.ag-box[data-type="coordinator"] .sl-task')].map((n) => n.offsetHeight));
  return { apart, texts: tasks.size, zoom: document.querySelector('.ag-cv').dataset.zoom || '' };
})()`;

async function openTeam(h, base, { look, coords, workers, w, hh }) {
  await h.viewport(w, hh);
  const set = await h.page('Page.addScriptToEvaluateOnNewDocument', {
    source: `try { localStorage.removeItem('agent-monitor.agents.view3'); localStorage.setItem('agent-monitor.look', '"${look}"'); } catch (e) {}
      ${TEAM(coords, workers)}`,
  });
  await h.page('Page.navigate', { url: 'about:blank' });
  await h.page('Page.navigate', { url: base });
  await h.until(
    `!document.documentElement.hasAttribute('data-veil') && !!document.querySelector('.ag-cv[data-skin="${look}"]') && document.querySelectorAll('.ag-box[data-type="coordinator"]').length === ${coords}` +
      (look === 'professional' ? ` && !!document.querySelector('.ag-box[data-id="c:Lumen"] .ag-need')` : ''),
    25000,
  );
  await sleep(900);
  await h.page('Page.removeScriptToEvaluateOnNewDocument', { identifier: set.identifier });
}

const SIZES = /** @type {const} */ ([
  [1440, 900],
  [1100, 720],
  [1920, 1080],
]);
const TEAMS = [1, 6, 9];

// Live title change while the diagram is open: height, lines and chips follow cleanly.
async function checkDynamicTitle(h) {
  const before = await h.evaluate(
    `({ h: document.querySelector('.ag-box[data-id="c:Lumen"]').offsetHeight, lines: document.querySelectorAll('.ag-box[data-id="c:Lumen"] .pr-tx').length })`,
  );
  await h.evaluate(
    `(async () => { window.__overrideTitle = 'Short lamp'; const d = await import('/v3/data.js'); await d.refresh(); return true; })()`,
  );
  await h.until(`document.querySelectorAll('.ag-box[data-id="c:Lumen"] .pr-tx').length === 1`, 8000);
  const shrunk = await h.evaluate(PRO);
  const shortH = await h.evaluate(`document.querySelector('.ag-box[data-id="c:Lumen"]').offsetHeight`);
  await h.evaluate(
    `(async () => { window.__overrideTitle = 'Release 2.11.14 on 2031-11-29 with 10111 checks and 11101 steps before closing'; const d = await import('/v3/data.js'); await d.refresh(); return true; })()`,
  );
  await h.until(`document.querySelectorAll('.ag-box[data-id="c:Lumen"] .pr-tx').length === 3`, 8000);
  const grown = await h.evaluate(PRO);
  const tallH = await h.evaluate(`document.querySelector('.ag-box[data-id="c:Lumen"]').offsetHeight`);
  h.check(
    'dynamic title change while open updates card height and lines with no overlap or clipping',
    before.lines === 3 &&
      shortH === 54 &&
      tallH === 90 &&
      !shrunk.cut.length &&
      !shrunk.over.length &&
      !shrunk.out.length &&
      !grown.cut.length &&
      !grown.over.length &&
      !grown.out.length,
    JSON.stringify({ before, shortH, tallH, shrunk: shrunk.over, grown: grown.over }),
  );
}

function judgePro(h, name, coords, s) {
  h.check(
    `${name}: a task title stands whole (digits, long words, CJK, RTL, emoji, markup), or takes every line before cutting`,
    s.cards > coords && !s.cut.length && !s.htmlLeak.length && !s.zoom,
    JSON.stringify([s.lines, s.cut.slice(0, 4), s.htmlLeak]),
  );
  h.check(
    `${name}: cards grow in 18 px steps on whole pixels, and a 3-line card holds Needs you and progress bar`,
    !s.steps.length && !s.halfPx.length && s.threeWithNeed,
    JSON.stringify([s.steps.slice(0, 4), s.halfPx.slice(0, 4), s.threeWithNeed]),
  );
  h.check(
    `${name}: no text leaves its card or lies over another, and no card over a card`,
    !s.out.length && !s.over.length && !s.crossed.length,
    JSON.stringify([s.out.slice(0, 3), s.over.slice(0, 3), s.crossed.slice(0, 3)]),
  );
}

/**
 * Checks the Professional cards' titles on each team at three window sizes.
 *
 * @param {import('./harness.mjs').Harness} h with its browser open
 * @param {string} base a server with the demo data
 */
export async function checkWholeTitles(h, base) {
  for (const [w, hh] of SIZES) {
    for (const coords of TEAMS) {
      await openTeam(h, base, { look: 'professional', coords, workers: 12, w, hh });
      judgePro(h, `${w}x${hh}, ${coords} coordinators`, coords, await h.evaluate(PRO));
      await h.shot(`titles-${coords}-${w}x${hh}`);
      if (w === 1440 && coords === 6) await checkDynamicTitle(h);
    }
  }
}

/**
 * Checks the names of the Slimes cards in one row, at three window sizes.
 *
 * @param {import('./harness.mjs').Harness} h with its browser open
 * @param {string} base a server with the demo data
 */
export async function checkLevelNames(h, base) {
  for (const [w, hh] of SIZES) {
    for (const coords of [3, 6]) {
      await openTeam(h, base, { look: 'slimes', coords, workers: 4, w, hh });
      const s = await h.evaluate(LEVEL);
      h.check(
        `${w}x${hh}, ${coords} coordinators: the names of the cards in one row stand at one height (within 1px)`,
        s.apart.length > 0 && s.apart.every(([, , d]) => d <= 1) && s.texts > 1 && !s.zoom,
        JSON.stringify([s.texts, s.apart]),
      );
      await h.shot(`names-${coords}-${w}x${hh}`);
    }
  }
}

// Every frame of a jump, until the joy and the last heart are gone: whether the hover box shows.
const WATCH = `window.__jump = (async () => {
  const slime = document.querySelector('.ag-box[data-type="coordinator"] .mascot'), tip = document.querySelector('.ag-tip');
  const seen = { frames: 0, hearts: 0, shown: 0 };
  const end = performance.now() + 6000;
  while (performance.now() < end) {
    await new Promise((r) => requestAnimationFrame(r));
    const hearts = !!slime.querySelector('.m-heart');
    if (!hearts && !slime.classList.contains('m-joy')) { if (seen.frames) break; continue; }
    seen.frames++;
    if (hearts) seen.hearts++;
    if (!tip.hidden && getComputedStyle(tip).visibility !== 'hidden') seen.shown++;
  }
  return seen;
})(); true`;

const SHOWN = `!document.querySelector('.ag-tip').hidden`;

/**
 * Checks the hover box of a coordinator whose slime is clicked, both when the
 * pointer stays and when it leaves before the jump ends.
 *
 * @param {import('./harness.mjs').Harness} h with its browser open
 * @param {string} base a server with the demo data
 */
export async function checkJumpTip(h, base) {
  await openTeam(h, base, { look: 'slimes', coords: 3, workers: 2, w: 1440, hh: 900 });
  await h.until(`!!document.querySelector('.ag-box[data-type="coordinator"] .mascot')`, 8000);
  const at = await h.evaluate(
    `(() => { const r = document.querySelector('.ag-box[data-type="coordinator"] .sl-pic').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height * 0.6]; })()`,
  );
  await h.move(at[0], at[1]);
  const before = await h.until(SHOWN, 3000);
  await h.evaluate(WATCH);
  await h.click(at[0], at[1]);
  await sleep(450);
  // the pointer goes off the card and comes back while the slime is in the air
  await h.move(at[0], 40);
  await h.move(at[0], at[1]);
  await h.shot('jump-tip');
  const seen = await h.evaluate(`window.__jump`);
  const back = await h.until(SHOWN, 2000);
  h.check(
    'the hover box leaves a clicked coordinator until its jump and hearts are over, and comes back',
    before && seen.frames > 0 && seen.hearts > 0 && !seen.shown && back,
    JSON.stringify({ before, ...seen, back }),
  );
  // Negative case: pointer leaves before the jump ends and stays away -> no hover box appears.
  await h.evaluate(WATCH);
  await h.click(at[0], at[1]);
  await sleep(300);
  await h.move(at[0], 40);
  const away = await h.evaluate(`window.__jump`);
  await sleep(300);
  const stillHidden = await h.evaluate(`document.querySelector('.ag-tip').hidden`);
  h.check(
    'when the pointer leaves before the slime jump ends, no hover box appears after the jump',
    away.frames > 0 && !away.shown && stillHidden,
    JSON.stringify({ ...away, stillHidden }),
  );
}
