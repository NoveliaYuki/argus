// The edges of the Professional cards at 100 %: no line sticks out of a worker's
// card at its left, and the workers end where their coordinator ends.

const EDGES = `(() => {
  const at = (n) => ({ x: parseFloat(n.style.left), y: parseFloat(n.style.top), w: parseFloat(n.style.width), h: parseFloat(n.style.height) });
  const cards = [...document.querySelectorAll('.ag-box')].map((n) => ({ type: n.dataset.type, ...at(n) }));
  const coords = cards.filter((c) => c.type === 'coordinator');
  // a coordinator's workers stand under it, indented (the Orchestrator's own stand in its row)
  const under = cards.filter((c) => c.type === 'worker' && coords.some((o) => c.y > o.y));
  const ends = under.flatMap((w) => {
    const boss = coords.find((c) => w.y > c.y && w.x > c.x && w.x < c.x + c.w);
    return boss ? [[w.x + w.w, boss.x + boss.w]] : [];
  });
  const off = ends.filter(([w, boss]) => Math.abs(w - boss) > 0.5);
  // How far each worker's line reaches left of where it ends, by its cap.
  const caps = [...document.querySelectorAll('.ag-link[data-type="worker"]')].map((p) => getComputedStyle(p).strokeLinecap);
  return { under: under.length, compared: ends.length, off, caps: [...new Set(caps)] };
})()`;

/**
 * Checks the lines and the right edges of the workers' cards.
 * @param {import('./harness.mjs').Harness} h the Professional diagram is shown
 */
export async function checkProEdges(h) {
  const s = await h.evaluate(EDGES);
  h.check('no worker line has an end that sticks out of its card', s.caps.join() === 'butt', JSON.stringify(s.caps));
  h.check(
    'the workers end where their coordinator ends',
    s.under > 0 && s.compared === s.under && !s.off.length,
    JSON.stringify({ under: s.under, compared: s.compared, off: s.off.slice(0, 3) }),
  );
}

// The Orchestrator with no task of its own, taken from it in the page.
const NO_WORK = `(() => {
  try { // not allowed on the empty page in between
    localStorage.setItem('agent-monitor.look', '"professional"');
    localStorage.removeItem('agent-monitor.agents.view3');
  } catch {}
  const real = window.fetch.bind(window);
  window.fetch = async (u, o) => {
    const r = await real(u, o);
    if (!String(u.url || u).includes('api/v3/pipeline') || !r.ok) return r;
    const d = await r.json();
    for (const l of d.lanes) if (l.kind === 'orchestrator') l.tasks = [];
    return new Response(JSON.stringify(d), { status: 200, headers: r.headers });
  };
})();`;

const TOP = `(() => {
  const card = document.querySelector('.ag-box[data-type="orchestrator"]');
  if (!card) return null;
  const rows = [...card.querySelector('.ag-open').children].filter((n) => n.offsetHeight && getComputedStyle(n).position !== 'absolute');
  return { h: card.offsetHeight, used: rows.reduce((sum, n) => sum + n.offsetHeight, 0), empty: rows.filter((n) => !n.textContent.trim()).map((n) => n.className) };
})()`;

/**
 * Checks the card of an Orchestrator without work.
 * @param {import('./harness.mjs').Harness} h
 * @param {string} base the server's address; the page is loaded again, in the Professional look
 */
export async function checkQuietTop(h, base) {
  const set = await h.page('Page.addScriptToEvaluateOnNewDocument', { source: NO_WORK });
  await h.page('Page.navigate', { url: 'about:blank' });
  await h.page('Page.navigate', { url: base });
  await h.until(
    `!document.documentElement.hasAttribute('data-veil') && !!document.querySelector('.ag-box[data-type="orchestrator"] .pr-head')`,
    8000,
  );
  const s = await h.evaluate(TOP);
  h.check('the Orchestrator without work has no empty line', !!s && !s.empty.length && Math.abs(s.h - s.used) <= 4, JSON.stringify(s));
  if (h.opts.out) await h.shot('agents-pro-quiet-top-' + (h.opts.theme || 'dark'));
  await h.page('Page.removeScriptToEvaluateOnNewDocument', { identifier: set.identifier });
}
