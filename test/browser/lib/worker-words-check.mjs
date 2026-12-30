// Every worker card of the Slimes look shows its kind, state and time whole, as
// they are and with the longest ones: a long kind, a run of hours.

const CUT = (kind, when) => `(() => {
  const bad = [];
  const cards = [...document.querySelectorAll('.ag-box[data-type="worker"]')];
  for (const b of cards) {
    const rn = b.querySelector('.sl-rn'), w = b.querySelector('.sl-when'), was = [rn.textContent, w.textContent];
    if (${JSON.stringify(kind)}) { rn.textContent = ${JSON.stringify(kind)}; w.textContent = ${JSON.stringify(when)}; }
    const card = b.getBoundingClientRect(), line = b.querySelector('.sl-line').getBoundingClientRect();
    for (const n of [rn, w]) {
      const r = n.getBoundingClientRect();
      if (!r.width || n.scrollWidth > n.clientWidth + 0.5 || r.top < line.top - 0.5 || r.bottom > line.bottom + 0.5 || r.right > line.right + 0.5 || r.bottom > card.bottom) { bad.push(b.dataset.id + ' ' + n.textContent); break; }
    }
    [rn.textContent, w.textContent] = was;
  }
  return { bad, cards: cards.length };
})()`;

/**
 * Checks that the words under a worker's card fit it.
 * @param {import('./harness.mjs').Harness} h
 */
export async function checkWorkerWords(h) {
  const hidden = await h.evaluate(
    `[...document.querySelectorAll('.ag-box[data-type="worker"] .sl-line *')].filter((n) => !n.getClientRects().length).map((n) => n.className)`,
  );
  h.check('a worker card holds no words that are never seen', hidden.length === 0, JSON.stringify(hidden.slice(0, 4)));
  for (const [kind, when, what] of [
    ['', '', 'as they are'],
    ['research', 'Running · 1h 59m', 'a research worker after 1h 59m'],
    ['deploy', 'Finished · 59s ago', 'a finished deploy worker'],
  ]) {
    const r = await h.evaluate(CUT(kind, when));
    h.check(
      'every worker card shows kind, state and time whole: ' + what,
      r.cards > 5 && r.bad.length === 0,
      JSON.stringify([r.cards, r.bad.length, r.bad.slice(0, 4)]),
    );
  }
}
