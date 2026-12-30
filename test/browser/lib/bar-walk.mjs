// The one bar at every width from 601 to 1440 px, on every page and every kind
// of opened page: nothing in it lies over anything else or leaves it, no word
// is cut in the middle of a letter, and at 1100 and 1440 none is hidden for
// lack of room; and a width looks the same from both sides and
// after another page. (bar.mjs runs it; --walk alone.)

import { sleep } from './harness.mjs';

// Steps of 40, and both sides of each width where a stylesheet or a script of
// the pages changes its mind.
const BREAKS = [700, 701, 760, 761, 800, 801, 899, 900, 999, 1000, 1100, 1101, 1300, 1301, 1360, 1361, 1440];
const WIDTHS = [...new Set([...Array.from({ length: 21 }, (_, i) => 601 + 40 * i), ...BREAKS])].sort((a, b) => a - b);

// What is wrong with the bar as drawn now (an empty list is good). Every control
// and every run of text is a box of its own, cut to what its clipping ancestors
// let show.
const PROBE = `(() => {
  const top = document.getElementById('topbar'), bar = top.getBoundingClientRect();
  const seen = (n) => {
    for (let p = n; p && p !== top; p = p.parentElement) {
      const s = getComputedStyle(p);
      if (s.visibility === 'hidden' || s.display === 'none' || Number(s.opacity) === 0) return false;
    }
    return true;
  };
  const name = (n) => n.id || String(n.getAttribute('class') || '').split(' ')[0] || n.tagName;
  const bad = [], boxes = [];
  // What shows of a box inside the ancestors that clip, and the one that cut it.
  const clip = (n, r) => {
    let left = r.left, right = r.right, by = null;
    for (let p = n; p && p !== top; p = p.parentElement) {
      if (!/hidden|clip|auto|scroll/.test(getComputedStyle(p).overflowX)) continue;
      const q = p.getBoundingClientRect();
      if (left < q.left - 1 || right > q.right + 1) by = by || p;
      left = Math.max(left, q.left);
      right = Math.min(right, q.right);
    }
    return { left, right, top: r.top, bottom: r.bottom, by };
  };
  for (const n of top.querySelectorAll('button, a[href], input, .logo-slot, .brand-mark, .mem-seg')) {
    // (Wider than a phone the back button is on the page, not in the bar.)
    if (innerWidth > 600 && n.matches('.page-back')) continue;
    const r = n.getBoundingClientRect();
    if (r.width && r.height && seen(n)) boxes.push({ n, what: name(n), ...clip(n.parentElement, r) });
  }
  const walk = document.createTreeWalker(top, NodeFilter.SHOW_TEXT);
  for (let t = walk.nextNode(); t; t = walk.nextNode()) {
    const n = t.parentElement, words = t.data.trim();
    if (!words || !seen(n)) continue;
    const range = document.createRange();
    range.selectNodeContents(t);
    const r = range.getBoundingClientRect();
    if (r.width <= 1 || r.height <= 1) continue;
    const b = clip(n, r);
    // (Said to a screen reader only.)
    if (b.by && b.by.getBoundingClientRect().width <= 1) continue;
    if (b.right - b.left <= 0.5) continue;
    // With an ellipsis the cut falls between letters and is told.
    if (b.by && getComputedStyle(b.by).textOverflow !== 'ellipsis') bad.push('"' + words + '" is cut by ' + name(b.by));
    boxes.push({ n, what: '"' + words + '"', ...b });
  }
  for (const b of boxes) if (b.left < -0.5 || b.right > innerWidth + 0.5 || b.top < bar.top - 0.5 || b.bottom > bar.bottom + 0.5) bad.push(b.what + ' leaves the bar');
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
    const a = boxes[i], b = boxes[j];
    if (a.n.contains(b.n) || b.n.contains(a.n)) continue;
    if (a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5) bad.push(a.what + ' lies over ' + b.what);
  }
  return bad;
})()`;

// What the bar gave up for lack of room (a running time goes on meanwhile).
const GIVEN = `(() => { const head = document.querySelector('.section-head:not([hidden])'); return [document.getElementById('topbar').dataset.tight || '', head.className, ...[...head.querySelectorAll('*')].map((n) => n.classList.contains('tb-gone') ? n.textContent : '')].filter(Boolean).join(' | ').replace(/\\d+[smhd]\\b/g, '…'); })()`;

// The night word is there only at night, and the bar is fullest with it. It is held against the
// page's own clock, and the bar has two frames to fit itself to it before it is read. The age of the
// data is held too: its width decides at the edge of a step.
const NIGHT = `(() => { const m = document.getElementById('mood-chip');
  const put = () => { if (!m.classList.contains('show')) { m.classList.add('show'); m.innerHTML = '<span class="mood-icon"><svg class="icon-tiny" width="13" height="13"></svg></span><span class="mood-word">Night</span>'; } };
  const age = document.getElementById('live-text');
  const same = () => { if (/^Updated \\d+s ago$/.test(age.textContent) && age.textContent !== 'Updated 10s ago') age.textContent = 'Updated 10s ago'; };
  put();
  same();
  if (!m.__held) { m.__held = new MutationObserver(put); m.__held.observe(m, { attributes: true, childList: true }); new MutationObserver(same).observe(age, { childList: true, characterData: true, subtree: true }); }
  return new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 0)))); })()`;

const section = (id) => `document.body.dataset.section === '${id}' && !!document.querySelector('#section-${id} .section-body > *')`;

// Sizes the window and waits for the bar to have settled into its night look;
// `steady` is what a live status must hold meanwhile.
async function toWidth(h, w, steady) {
  const E = (x) => h.evaluate(x);
  await h.viewport(w, 800);
  await E(`new Promise((done) => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(done)), 60))`);
  await E(NIGHT);
  if (steady && !(await E(steady))) {
    await h.until(steady, 5000);
    await E(NIGHT);
  }
}

// Every width upwards, then some downwards: the faults, each with its widths.
async function walkWidths(h, to) {
  const E = (x) => h.evaluate(x);
  const faults = new Map();
  const given = new Map();
  for (const w of WIDTHS) {
    await to(w);
    given.set(w, await E(GIVEN));
    const found = await E(PROBE);
    // With room every word shows, also beside a title that has to be cut.
    if ((w === 1100 || w === 1440) && (await E(`document.getElementById('topbar').dataset.tight || ''`)))
      found.push('words are hidden where there is room');
    for (const f of found) faults.set(f, [...(faults.get(f) || []), w]);
  }
  // One width has one look, whether the window grew or shrank to it.
  for (const w of [1440, 1000, 900, 800, 760, 700, 601]) {
    await to(w);
    const now = await E(GIVEN);
    if (now !== given.get(w)) faults.set(`"${now}" is given up on the way down, "${given.get(w)}" on the way up`, [w]);
  }
  return faults;
}

async function walkPage(h, base, what, page) {
  await h.viewport(1440, 800);
  await h.page('Page.navigate', { url: 'about:blank' });
  await h.page('Page.navigate', { url: base + page.hash });
  const there = await h.until(`!document.documentElement.hasAttribute('data-veil') && ${page.ready}`, 15000);
  if (there && page.then) await page.then();
  await sleep(700);
  // A status that warns keeps its words, so a passing one would be read as another look.
  const steady = `document.querySelector('#topbar .live').dataset.mode === 'live'`;
  const lives = await h.until(steady, 5000);
  const faults = await walkWidths(h, (w) => toWidth(h, w, lives ? steady : ''));
  const told = [...faults].map(
    ([f, ws]) => `${f} at ${ws.length > 4 ? ws[0] + '…' + ws.at(-1) + ' (' + ws.length + ' widths)' : ws.join()}`,
  );
  h.check(
    `601 to 1440, ${what}: nothing in the bar lies over anything and no word is cut mid-letter`,
    there && !told.length,
    there ? told.join('; ') : 'the page did not open',
  );
}

// At 601 the bar is the same after another page as when the page was opened first.
async function checkSameAfterAway(h, base, what, page) {
  const E = (x) => h.evaluate(x);
  await h.page('Page.navigate', { url: 'about:blank' });
  await h.viewport(601, 800);
  await h.page('Page.navigate', { url: base + page.hash });
  const shown = `!document.documentElement.hasAttribute('data-veil') && ${page.ready}`;
  await h.until(shown, 15000);
  await sleep(700);
  await E(NIGHT);
  await sleep(100);
  const fresh = await E(GIVEN);
  const tight = await E(`document.getElementById('topbar').dataset.tight || ''`);
  await E(`location.hash = '#/usage'`);
  const left = await h.until(section('usage'), 8000);
  await sleep(300);
  await E(`location.hash = ${JSON.stringify(page.hash)}`);
  const back = await h.until(shown, 8000);
  await sleep(700);
  const again = await E(GIVEN),
    found = await E(PROBE);
  h.check(
    `601, ${what}: the bar is the same after another page as when opened first`,
    left && back && tight && again === fresh && !found.length,
    JSON.stringify({ left, back, tight, fresh, again, found }),
  );
}

/**
 * Walks the top bar through the widths and states it can have and checks that
 * nothing overlaps, jumps or is cut off.
 * @param {import('./harness.mjs').Harness} h
 * @param {string} base where the program answers
 */
export async function walkBar(h, base) {
  const E = (x) => h.evaluate(x);
  const press = (sel) =>
    E(`(() => { const n = document.querySelector(${JSON.stringify(sel)}); if (!n) return false; n.click(); return true; })()`);
  const at = (hash, ready, then) => ({ hash, ready, then });
  const doc = (kind) => `!!document.querySelector('.dc[data-kind="${kind}"] .dc-scroll:not(.is-part)')`;
  const opened = (id) => `!!document.querySelector('.section-head[data-page="${id}"] .page-back:not([hidden])')`;
  const pages = {
    agents: at('#/agents', `!!document.querySelector('.ag-box')`),
    memory: at('#/memory', `!!document.querySelector('.mem-c3')`),
    'memory note': at('#/memory', `!!document.querySelector('.mem-recent-chip')`, async () => {
      await press('.mem-recent-chip');
      await h.until(`!!document.querySelector('.mem-r-title')`, 8000);
    }),
    usage: at('#/usage', section('usage')),
    system: at('#/system', section('system')),
    library: at('#/slimes-catalogue', `!!document.querySelector('.section.is-current .section-body > *')`),
    containers: at('#/containers', `!!document.querySelector('.ctr-row')`),
    'container log': at('#/containers', `!!document.querySelector('.ctr-row')`, async () => {
      await press('.ctr-row .ctr-name');
      await h.until(opened('containers'), 8000);
    }),
    'Add from repository': at('#/containers', `!!document.querySelector('.stk-trigger')`, async () => {
      await press('.stk-trigger');
      await h.until(opened('containers'), 8000);
    }),
    'PR previews': at('#/pr-previews', `!!document.querySelector('.pr-row')`),
    draft: at('#/pr-previews/built-in-sample', `!!document.querySelector('.pr-tabs')`),
    'draft files': at('#/pr-previews/built-in-sample/files', `!!document.querySelector('.pr-files')`),
    'long title': at('#/pr-previews/built-in-sample', `!!document.querySelector('.pr-tabs')`, () =>
      E(`document.querySelector('.section-head:not([hidden]) .section-title').textContent = 'a title that goes on '.repeat(8)`),
    ),
    'draft commits': at('#/pr-previews/built-in-sample/commits', `!!document.querySelector('.pr-tabs')`),
    coordinator: at('#/agents/coordinator/North', doc('coordinator')),
    task: at('#/agents/task/T-41', doc('task')),
    job: at('#/agents/job/J-91', doc('job')),
    orchestrator: at('#/agents/orchestrator', doc('orchestrator')),
    'missing task': at('#/agents/task/T-99999', `!!document.querySelector('.section-head:not([hidden]) .page-back:not([hidden])')`),
  };
  for (const [what, page] of Object.entries(pages)) await walkPage(h, base, what, page);
  // From page to page in a narrow window: the page left does not take back
  // what the one shown gave up.
  for (const what of ['task', 'job', 'memory']) await checkSameAfterAway(h, base, what, pages[what]);
}
