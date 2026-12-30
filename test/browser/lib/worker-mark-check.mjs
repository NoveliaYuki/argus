// A worker's state is a mark in both looks: every worker card of the Slimes
// look has beside its state word the mark of its Professional card, a turning
// spinner while it runs, a check once finished, a cross when it failed or died.
// The slimes' canvas paints the spinners over the places their cards keep free and
// turns them; under reduced motion there is no canvas and the page's own stand
// still, and nothing runs while the window is hidden.

const MARKS = (pro) => `(() => {
  const bad = [], ico = {}, colours = new Set(), pro = ${JSON.stringify(pro)};
  const cards = [...document.querySelectorAll('.ag-box[data-type="worker"]')];
  for (const b of cards) {
    const state = b.dataset.state;
    const want = state === 'running' ? 'spin' : state === 'finished' ? 'check' : state === 'failed' || state === 'died' ? 'cross' : 'clock';
    const m = b.querySelector('.sl-mark'), w = b.querySelector('.sl-when');
    const turn = document.querySelector('.ag-turns .pr-turn[data-of="' + b.dataset.id + '"]');
    const svg = m && (want === 'spin' ? turn && turn.querySelector('svg') : m.querySelector('svg'));
    if (!svg || !w) { bad.push(b.dataset.id + ' has no mark'); continue; }
    const r = m.getBoundingClientRect(), t = w.getBoundingClientRect(), k = r.width / m.offsetWidth;
    ico[want] = (ico[want] || 0) + 1;
    if (want === 'spin') colours.add(getComputedStyle(turn).color);
    if (m.dataset.ico !== want || pro[b.dataset.id] !== svg.innerHTML) bad.push(b.dataset.id + ' ' + state + ' wears ' + m.dataset.ico);
    // Beside the word, on its line.
    else if (!r.width || r.right > t.left + 0.5 || t.left - r.right > 8 * k || Math.abs((r.top + r.bottom) / 2 - (t.top + t.bottom) / 2) > 3 * k) bad.push(b.dataset.id + ' mark at ' + [r.left, r.top, t.left, t.top].map(Math.round));
  }
  return { bad, ico, colours: [...colours], cards: cards.length };
})()`;

// The spinners that turn now, and those of them on a card in sight.
const TURNING = `(() => {
  const cv = document.querySelector('.ag-cv').getBoundingClientRect();
  const seen = (n) => { const r = n.getBoundingClientRect(); return r.width > 0 && r.right > cv.left && r.left < cv.right && r.bottom > cv.top && r.top < cv.bottom; };
  const turns = [...document.querySelectorAll('.ag-turns .pr-turn')], spun = window.MascotGL.spun(document.querySelector('.ag-cv'));
  if (spun) return (async () => {
    const from = window.MascotGL.state().frames;
    await new Promise((done) => setTimeout(done, 150));
    const n = spun.spots.length / 3, now = window.MascotGL.spun(document.querySelector('.ag-cv')), went = window.MascotGL.state().frames > from && now.angle !== spun.angle;
    return { canvas: true, turns: turns.length, seen: n, turning: went ? n : 0, seenTurning: went ? n : 0, page: turns.filter((t) => t.checkVisibility() || t.getAnimations().length).length };
  })();
  const on = (n) => n.getAnimations().some((a) => a.playState === 'running');
  return { canvas: false, turns: turns.length, seen: turns.filter(seen).length, turning: turns.filter(on).length, seenTurning: turns.filter((n) => seen(n) && on(n)).length };
})()`;

// The spinners stand under Reduce Motion and in a hidden window.
async function checkStillAndHidden(h) {
  const E = (x) => h.evaluate(x);
  await h.page('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await h.until(`!window.MascotGL.spun(document.querySelector('.ag-cv'))`, 3000);
  const still = await E(TURNING);
  h.check(
    'prefers-reduced-motion: the spinner is drawn and stands still',
    !still.canvas && still.turns > 3 && still.seen > 3 && still.turning === 0,
    JSON.stringify(still),
  );
  await h.page('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
  await h.until(`!!window.MascotGL.spun(document.querySelector('.ag-cv'))`, 8000);
  const hide = (v) =>
    E(
      `(Object.defineProperty(document, 'hidden', { configurable: true, get: () => ${v} }), document.dispatchEvent(new Event('visibilitychange')), ${v ? '' : 'delete document.hidden, '}new Promise((r) => setTimeout(r, 100)))`,
    );
  await hide(true);
  const away = await E(TURNING);
  await hide(false);
  const back = await E(TURNING);
  h.check(
    'a hidden window turns no spinner, a shown one turns them again',
    away.turns > 3 && away.turning === 0 && back.canvas && back.seenTurning === back.turns,
    JSON.stringify([away, back]),
  );
}

/**
 * Checks the running marks of the workers' cards. Run with the Slimes look on the
 * page and its first view at rest.
 * @param {import('./harness.mjs').Harness} h
 */
export async function checkWorkerMarks(h) {
  const E = (x) => h.evaluate(x);
  // The marks of the Professional cards of the same workers, then back.
  const look = async (name) => {
    await E(
      `(localStorage.setItem('agent-monitor.look', '"${name}"'), window.dispatchEvent(new StorageEvent('storage', { key: 'agent-monitor.look' })))`,
    );
    await h.until(
      `document.querySelector('.ag-cv').dataset.skin === '${name}' && !!document.querySelector('.ag-box[data-type="worker"] ${name === 'slimes' ? '.mascot' : '.pr-dot svg'}')`,
      8000,
    );
    await new Promise((done) => setTimeout(done, 600));
  };
  await look('professional');
  const pro = await E(
    `Object.fromEntries([...document.querySelectorAll('.ag-box[data-type="worker"]')].map((b) => [b.dataset.id, (b.querySelector('.pr-dot svg') || document.querySelector('.ag-turns .pr-turn[data-of="' + b.dataset.id + '"] svg') || {}).innerHTML || '']))`,
  );
  await look('slimes');
  const r = await E(MARKS(pro));
  h.check(
    'every worker card of the Slimes look has, beside its state word, the mark of its Professional card',
    r.cards > 5 && r.bad.length === 0 && r.ico.spin > 0 && r.ico.check > 0,
    JSON.stringify([r.cards, r.ico, r.bad.slice(0, 4)]),
  );
  h.check('the spinners share one neutral colour', r.colours.length === 1, JSON.stringify(r.colours));
  const other = await E(`(async () => {
    const skin = await import('/v3/slime-skin.js');
    return ['failed', 'died', 'waiting'].map((state) => {
      const s = skin.createSlime(window.Mascots, { type: 'worker', id: 'w:x', name: 'J-1', role: 'fix', lane: 'North', state });
      s.paint({ type: 'worker', id: 'w:x', name: 'J-1', role: 'fix', lane: 'North', state }, Date.now());
      const m = s.root.querySelector('.sl-mark');
      const out = state + ':' + (m && m.querySelector('svg') ? m.dataset.ico : 'none');
      s.destroy();
      return out;
    }).join();
  })()`);
  h.check('a failed or stopped worker has the cross, a waiting one the clock', other === 'failed:cross,died:cross,waiting:clock', other);
  const on = await E(TURNING);
  h.check(
    'the spinner of every running worker in sight turns',
    on.canvas && on.seen > 3 && on.seenTurning === on.turns,
    JSON.stringify(on),
  );
  h.check('the canvas turns them: no spinner of the page is shown or runs', on.page === 0, JSON.stringify(on));
  await checkStillAndHidden(h);
}
