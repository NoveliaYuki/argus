// The two lines of a coordinator's card, an order and an open vault request,
// on invented data: each takes its chip's colour (blue and solid, violet and
// dashed), ends in an arrow that says who gets it, says itself in one
// sentence, opens what its chip opens on a click, and every chip stands on its
// own line only. Measured on the page for 1 to 12 coordinators in both looks.

import { sleep } from './harness.mjs';

const NAMES = ['Alder', 'Birch', 'Cedar', 'Dogwood', 'Elm', 'Fir', 'Gum', 'Hazel', 'Ivy', 'Juniper', 'Kapok', 'Larch'];
const ROLE = 'deploy-staging-database-admin';

// How many tasks the i-th coordinator has.
function tasksOf(i, last, owner, kind) {
  if (owner) return last ? 2 : 0;
  return kind(i) === 'vault' ? 0 : 1;
}

/**
 * Invents the data of n coordinators and the lines between them and the top. Each
 * has an order and a request, or what `kind` says of the i-th.
 * @param {any} pipeline the invented answer to start from
 * @param {any} work
 * @param {number} n at most 12
 * @param {boolean} [owner] only the last coordinator has any, with two orders
 * @param {(i: number) => string} [kind] 'order', 'vault' or 'both'
 */
export function linesData(pipeline, work, n, owner = false, kind = () => 'both') {
  const names = NAMES.slice(0, n);
  const missions = [],
    lanes = [],
    pending = [];
  let id = 70;
  for (const [i, name] of names.entries()) {
    const tasks = [];
    const last = i === n - 1;
    for (let k = 0; k < tasksOf(i, last, owner, kind); k++) {
      const m = 'T-' + id++,
        t = 'T-' + (id++ + 100);
      missions.push({ task: m, title: 'Mission for ' + name, state: 'active', children: [t], steps: [] });
      // the first of a card's tasks asks the owner: its "Needs you" tag is in the way of nothing
      tasks.push({
        task: t,
        title: 'Work of ' + name,
        state: 'active',
        parent: m,
        steps: [],
        ...(last && k === 0 ? { needs_owner: { question: 'Go on?' } } : {}),
      });
    }
    lanes.push({ name, kind: 'coordinator', tasks });
    if (owner ? last : kind(i) !== 'order')
      pending.push({ request: 'VR-' + (i + 1), requester: name, role: i % 2 ? 'read-logs' : ROLE, tier: 1 });
  }
  return {
    pipeline: { ...pipeline, lanes: [{ name: 'Orchestrator', kind: 'orchestrator', tasks: missions }, ...lanes] },
    work: { ...work, vault: { ...work.vault, pending } },
  };
}

// What is wrong with the chips and lines that are drawn now, in screen px.
const MEASURE = `(() => {
  const box = (n) => n.getBoundingClientRect();
  const meet = (a, b) => a.left < b.right - .5 && a.right > b.left + .5 && a.top < b.bottom - .5 && a.bottom > b.top + .5;
  const lines = [...document.querySelectorAll('.ag-link')].map((p) => {
    const m = p.getScreenCTM(), len = p.getTotalLength(), pts = [];
    for (let s = 0; s <= len + .5; s += .5) { const q = p.getPointAtLength(Math.min(s, len)); pts.push([q.x * m.a + m.e, q.y * m.d + m.f]); }
    return { type: p.dataset.type, pts };
  });
  const world = box(document.querySelector('.ag-world'));
  const chips = [...document.querySelectorAll('.ag-llabel')];
  const bad = [];
  chips.forEach((c, i) => {
    const r = box(c), mx = (r.left + r.right) / 2, my = (r.top + r.bottom) / 2;
    const who = c.getAttribute('aria-label');
    let own = null, near = 2;
    for (const l of lines) if (l.type === c.dataset.type) for (const [x, y] of l.pts) { const d = Math.hypot(x - mx, y - my); if (d < near) { near = d; own = l; } }
    if (!own) bad.push('off its line: ' + who);
    for (const l of lines) if (l !== own && l.pts.some(([x, y]) => x > r.left && x < r.right && y > r.top && y < r.bottom)) bad.push('on a ' + l.type + ' line: ' + who);
    chips.forEach((o, j) => { if (j > i && meet(r, box(o))) bad.push('on a chip: ' + who); });
    for (const n of document.querySelectorAll('.ag-box, .ag-need')) if (meet(r, box(n))) bad.push('on ' + (n.dataset.id || 'a Needs you tag') + ': ' + who);
    if (r.left < world.left - .5 || r.right > world.right + .5) bad.push('out of the diagram: ' + who);
  });
  for (const n of document.querySelectorAll('.ag-need')) {
    const r = box(n);
    for (const l of lines) if (l.type !== 'worker' && l.pts.some(([x, y]) => x > r.left && x < r.right && y > r.top && y < r.bottom)) bad.push('a ' + l.type + ' line under a Needs you tag');
  }
  const arrows = [...document.querySelectorAll('.ag-arrow')];
  for (const a of arrows) {
    const r = box(a), mx = (r.left + r.right) / 2;
    const down = a.dataset.type === 'order';
    const cards = [...document.querySelectorAll('.ag-box[data-type="' + (down ? 'coordinator' : 'orchestrator') + '"]')].map(box);
    if (!cards.some((b) => mx > b.left && mx < b.right && Math.abs(down ? r.bottom - b.top : r.top - b.bottom) < 1.5)) bad.push('arrow ' + a.dataset.type + ' does not point at its card');
    for (const n of document.querySelectorAll('.ag-need')) if (meet(r, box(n))) bad.push('arrow under a Needs you tag');
  }
  // the strokes that answer the pointer: each holds one line, its own, and no two meet
  const hits = [...document.querySelectorAll('.ag-hit')];
  const links = [...document.querySelectorAll('.ag-link')];
  if (hits.length !== chips.length) bad.push(hits.length + ' strokes for ' + chips.length + ' chips');
  const spans = hits.map((hit) => { const b = hit.getBBox(); return { left: b.x - 8, right: b.x + b.width + 8, top: b.y, bottom: b.y + b.height }; });
  hits.forEach((hit, i) => {
    const inside = links.filter((p) => { const len = p.getTotalLength(); for (let s = 0; s <= len; s += 2) if (hit.isPointInStroke(p.getPointAtLength(s))) return true; return false; });
    if (inside.length !== 1) bad.push('a stroke holds ' + inside.length + ' lines: ' + inside.map((p) => p.dataset.type).join());
    spans.forEach((o, j) => { if (j > i && meet(spans[i], o)) bad.push('two strokes meet'); });
  });
  return { bad, chips: chips.length, arrows: arrows.length };
})()`;

// The colours at rest and lit, of each kind's line, arrow and chip.
const PAINT = `(async () => {
  const out = {};
  for (const t of ['order', 'vault']) {
    const line = document.querySelector('.ag-link[data-type="' + t + '"]'), chip = document.querySelector('.ag-llabel[data-type="' + t + '"]'), arrow = document.querySelector('.ag-arrow[data-type="' + t + '"]');
    for (const n of [line, chip, arrow]) n.style.transition = 'none';
    const read = () => ({ line: getComputedStyle(line).stroke, chip: getComputedStyle(chip).borderTopColor, arrow: getComputedStyle(arrow).fill, dashed: getComputedStyle(line).strokeDasharray !== 'none' });
    const rest = read();
    chip.dispatchEvent(new PointerEvent('pointerenter'));
    const lit = read();
    chip.dispatchEvent(new PointerEvent('pointerleave'));
    for (const n of [line, chip, arrow]) n.style.transition = '';
    out[t] = { rest, lit };
  }
  return out;
})()`;

const rgb = (c) => (String(c).match(/[\d.]+/g) || []).slice(0, 3).map(Number);
const blue = (c) => {
  const [r, g, b] = rgb(c);
  return b > r && b >= g && b - r > (String(c).startsWith('color(') ? 0.2 : 50);
};
const violet = (c) => {
  const [r, g, b] = rgb(c);
  return b > r && r > g;
};

// What the steps share: the page, the words of the hover box, and the Agents
// page shown with this many coordinators of these kinds.
function context(h, { open, serve, pipeline, work, theme }) {
  const E = (x) => h.evaluate(x);
  const tip = () => E(`(() => { const t = document.querySelector('.ag-tip'); return t && !t.hidden ? t.innerText : ''; })()`);
  // how many lines n coordinators of these kinds have, the Orchestrator's aside
  const linesOf = (n, kind) =>
    Array.from({ length: n }, (_, i) => /** @type {number} */ (kind(i) === 'both' ? 2 : 1)).reduce((a, b) => a + b);
  /** @type {(look: string, n: number, owner?: boolean, kind?: (i: number) => string) => Promise<unknown>} */
  const show = async (look, n, owner, kind = () => 'both') => {
    serve(linesData(pipeline, work, n, owner, kind));
    await open(look);
    const drawn = await h.until(
      `document.querySelectorAll('.ag-box[data-type="coordinator"]').length === ${n} && document.querySelectorAll('.ag-llabel').length === ${owner ? 2 : linesOf(n, kind)} && !document.documentElement.hasAttribute('data-veil')`,
      15000,
    );
    await sleep(look === 'slimes' ? 700 : 250);
    return drawn;
  };
  return { h, E, theme, tip, linesOf, show };
}

// One to twelve coordinators, each with an order and a request.
async function everyCount(c, look) {
  const { h, E, show } = c;
  const wrong = [];
  for (let n = 1; n <= 12; n++) {
    if (!(await show(look, n))) {
      wrong.push(n + ': not drawn');
      continue;
    }
    const m = await E(MEASURE);
    if (m.bad.length || m.arrows !== 2 * n) wrong.push(n + ': ' + [...new Set(m.bad)].slice(0, 3).join('; ') + ' arrows ' + m.arrows);
  }
  h.check(
    look + ': 1 to 12 coordinators, each with order and request: every chip stands on its own line only, every arrow points at its card',
    wrong.length === 0,
    JSON.stringify(wrong.slice(0, 4)),
  );
}

async function everyKind(c, look) {
  const { h, E, show, linesOf } = c;
  // rows of cards with an order only, with a request only, and with all three side by side
  const odd = [];
  for (const [what, kind] of /** @type {[string, (i: number) => string][]} */ ([
    ['orders only', () => 'order'],
    ['requests only', () => 'vault'],
    ['mixed', (i) => ['order', 'vault', 'both'][i % 3]],
    ['mixed the other way', (i) => ['vault', 'order', 'both'][i % 3]],
  ])) {
    for (const n of [1, 3, 6, 12]) {
      if (!(await show(look, n, false, kind))) {
        odd.push(what + ' ' + n + ': not drawn');
        continue;
      }
      const m = await E(MEASURE);
      if (m.bad.length || m.arrows !== linesOf(n, kind))
        odd.push(what + ' ' + n + ': ' + [...new Set(m.bad)].slice(0, 3).join('; ') + ' arrows ' + m.arrows);
    }
  }
  h.check(
    look + ': orders only, requests only and both side by side: chips, arrows and strokes stand clear',
    odd.length === 0,
    JSON.stringify(odd.slice(0, 4)),
  );
}

async function ownersCase(c, look) {
  const { h, E, show, theme } = c;
  // the owner's case
  const drawn = await show(look, 6, true);
  const m = await E(MEASURE);
  h.check(
    look + ': six coordinators, the last with one request and two orders: chips and arrows clear',
    drawn && m.bad.length === 0 && m.chips === 2 && m.arrows === 2,
    JSON.stringify(m),
  );
  await h.shot(`agents-lines-${look}-${theme}`);
  const p = await E(PAINT);
  h.check(
    look + ': the order’s line, arrow and chip are one blue, solid; the request’s one violet, dashed; full when lit',
    ['order', 'vault'].every((t) => {
      const { rest, lit } = p[t],
        is = t === 'order' ? blue : violet;
      return (
        [rest, lit].every((s) => s.line === s.chip && s.line === s.arrow && is(s.line)) &&
        rest.line !== lit.line &&
        rest.dashed === (t === 'vault')
      );
    }),
    JSON.stringify(p),
  );
}

async function pointedAt(c, look, t) {
  const { h, E, tip, show } = c;
  // pointing at the line itself, near its card, and clicking it
  const at =
    await E(`(() => { const c = document.querySelector('.ag-llabel[data-type="${t}"]').getBoundingClientRect(); const x = c.left + c.width / 2;
      for (let y = c.bottom + 1; y < c.bottom + 80; y++) { const n = document.elementFromPoint(x, y); if (n && n.classList.contains('ag-hit')) return [x, y + 2]; } return null; })()`);
  const said = t === 'order' ? '2 orders given to Fir' : 'Fir asks for access: read-logs, waiting for an answer';
  if (!at) {
    h.check(look + ': the ' + t + ' line can be pointed at', false);
    return;
  }
  const pointers = await E(
    `[...document.querySelectorAll('.ag-llabel[data-type="${t}"]'), document.elementFromPoint(${at[0]}, ${at[1]})].map((n) => getComputedStyle(n).cursor)`,
  );
  h.check(
    look + ': the ' + t + ' line and its chip show the same pointer',
    pointers[0] === 'pointer' && pointers[1] === 'pointer',
    JSON.stringify(pointers),
  );
  await h.move(at[0], at[1]);
  await sleep(250);
  const words = await tip();
  h.check(
    look + ': the ' + t + ' line says “' + said + '” and lights alone',
    words.split('\n')[0] === said && (await E(`[...document.querySelectorAll('.ag-link.on')].map((n) => n.dataset.type).join()`)) === t,
    words,
  );
  const want = await E(`document.querySelector('.ag-llabel[data-type="${t}"]').getAttribute('href')`);
  await E(`(window.__went = [], window.addEventListener('hashchange', () => __went.push(location.hash)), true)`);
  await h.click(at[0], at[1]);
  await sleep(300);
  const went = await E(`__went`);
  h.check(
    look + ': a click on the ' + t + ' line opens what its chip opens',
    went.length === 1 && went[0] === want,
    JSON.stringify([went, want]),
  );
  await show(look, 6, true);
}

async function historyEntry(c, look, t) {
  const { h, E, show } = c;
  const took = [];
  for (const what of ['chip', 'line']) {
    await show(look, 6, true);
    const chip = await E(
      `(() => { const c = document.querySelector('.ag-llabel[data-type="${t}"]').getBoundingClientRect(); return [c.left + c.width / 2, c.top + c.height / 2, c.bottom]; })()`,
    );
    const at =
      what === 'chip'
        ? chip
        : await E(
            `(() => { const x = ${chip[0]}; for (let y = ${chip[2] + 1}; y < ${chip[2] + 80}; y++) { const n = document.elementFromPoint(x, y); if (n && n.classList.contains('ag-hit')) return [x, y + 2]; } return null; })()`,
          );
    if (!at) {
      took.push('not found');
      continue;
    }
    await E(
      `(history.replaceState({ ...history.state, under: true }, ''), history.pushState({ from: '', layer: true }, ''), window.__took = null, window.addEventListener('click', (e) => { window.__took = e.defaultPrevented; }, { once: true }), true)`,
    );
    await h.click(at[0], at[1]);
    const moved = await h.until(`location.hash !== '#/agents' && !(history.state && history.state.layer)`, 5000);
    took.push([await E(`__took`), moved]);
  }
  h.check(
    look + ': the ' + t + ' line takes the extra history entry out as its chip does',
    JSON.stringify(took) === '[[true,true],[true,true]]',
    JSON.stringify(took),
  );
}

async function keyClicks(c, look, t) {
  const { h, E } = c;
  const chip = await E(
    `(() => { const c = document.querySelector('.ag-llabel[data-type="${t}"]').getBoundingClientRect(); return [c.left + c.width / 2, c.top + c.height / 2]; })()`,
  );
  const line = await E(
    `(() => { const x = ${chip[0]}; for (let y = ${chip[1]}; y < ${chip[1]} + 80; y++) { const n = document.elementFromPoint(x, y); if (n && n.classList.contains('ag-hit')) return [x, y + 2]; } return null; })()`,
  );
  // what a click would open, and with which keys; nothing is opened
  await E(
    `(window.__clicks = [], window.__see = (e) => { const a = e.target.closest('a'); __clicks.push([a && a.getAttribute('href'), e.metaKey, e.ctrlKey, e.shiftKey, e.defaultPrevented]); e.preventDefault(); }, ['click', 'contextmenu'].forEach((t) => window.addEventListener(t, __see)), true)`,
  );
  const got = [];
  for (const modifiers of [4, 2, 8]) {
    for (const [x, y] of [chip, line || chip]) {
      await E(`(window.__clicks = [], true)`);
      await h.move(x, y);
      await h.mouse('mousePressed', x, y, { modifiers });
      await h.mouse('mouseReleased', x, y, { modifiers });
      await sleep(120);
      got.push(JSON.stringify(await E(`__clicks`)));
    }
  }
  await E(`(['click', 'contextmenu'].forEach((t) => window.removeEventListener(t, __see)), true)`);
  await h.move(5, 5);
  // every one of the three arrived, with its own key held (control-click is the menu's on a Mac)
  const keys = [0, 2, 4].map((i) => (JSON.parse(got[i])[0] || []).slice(1, 4).join());
  h.check(
    look + ': command, control and shift clicks on the ' + t + ' line act as on its chip',
    !!line &&
      got.every((g, i) => i % 2 === 0 || g === got[i - 1]) &&
      keys.join(' ') === 'true,false,false false,true,false false,false,true',
    JSON.stringify(got),
  );
}

async function sharedRuns(c, look, t) {
  const { h, E, tip, show } = c;
  await show(look, 6, true); // a diagram of its own, whatever the clicks before opened
  const at =
    await E(`(() => { const p = document.querySelector('.ag-link[data-type="${t}"]'), m = p.getScreenCTM(), len = p.getTotalLength();
      return [0.3, 0.45].map((f) => { const q = p.getPointAtLength(len * f); return [q.x * m.a + m.e, q.y * m.d + m.f]; }); })()`);
  // every change of address from here on, a page that was opened and left again too
  await E(`(window.__went = [], window.onhashchange = () => __went.push(location.hash), true)`);
  const said = [];
  for (const [x, y] of at) {
    await h.move(x, y);
    await sleep(150);
    said.push(await tip());
    await h.click(x, y);
    await sleep(200);
  }
  const went = await E(`(window.onhashchange = null, __went)`);
  h.check(
    look + ': the ' + t + ' line says and opens nothing on the runs it shares',
    said.join('') === '' && went.length === 0,
    JSON.stringify([at, said, went]),
  );
  await h.move(5, 5);
}

/**
 * Checks the diagram's lines and their tips, in both looks.
 * @param {import('./harness.mjs').Harness} h
 * @param {object} page
 * @param {(look: string) => Promise<unknown>} page.open shows the Agents page with
 *   the data serve() was last given
 * @param {(data: any) => unknown} page.serve
 * @param {any} page.pipeline
 * @param {any} page.work
 * @param {string} page.theme
 */
export async function checkLines(h, { open, serve, pipeline, work, theme }) {
  const c = context(h, { open, serve, pipeline, work, theme });
  const { show } = c;
  for (const look of ['professional', 'slimes']) {
    await everyCount(c, look);
    await everyKind(c, look);
    await ownersCase(c, look);
    for (const t of ['order', 'vault']) await pointedAt(c, look, t);
    // With the extra entry of an open panel or full view in the history (what
    // app/back.js holds on a touch screen), line and chip both take it out
    // before they move: the shell takes the click over, as it does for a link.
    for (const t of ['order', 'vault']) await historyEntry(c, look, t);
    await show(look, 6, true);
    // a click with a key held is the same click on the line as on its chip
    for (const t of ['order', 'vault']) await keyClicks(c, look, t);
    // the runs the lines share answer nothing
    for (const t of ['order', 'vault']) await sharedRuns(c, look, t);
  }
}
