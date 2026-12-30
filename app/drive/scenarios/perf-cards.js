// Readings of the diagram with 200 worker cards.
const { sleep, act, all, mid, press, hoverStep, go, rail, board, many } = window.__m;
const { canvas, view, world, empty } = board;
const { workers, count } = many();
const fit = () => board.fit(1500);
async function* steps() {
  yield* act('200 cards: first drawing', { menu: 'Refresh' }, () => String(workers()), 5000);
  await sleep(4000);
  await fit();
  yield count();
  for (let n = 0; n < 3; n++) {
    await go('#/memory');
    yield* act(
      '200 cards: page switch to the diagram',
      press(rail('agents')),
      () => location.hash + String(!!canvas() && canvas().getClientRects().length),
      2000,
    );
    await sleep(1000);
  }
  await fit();
  for (let n = 0; n < 3; n++) {
    const card = all('.ag-box[data-type="worker"]')[20 + n];
    yield* act(
      '200 cards: hover a card',
      hoverStep(card, empty()),
      () => String(card.matches(':hover')) + getComputedStyle(card).boxShadow + getComputedStyle(card).backgroundColor,
      600,
      card,
    );
  }
  for (let n = 0; n < 3; n++) {
    const v = view();
    await fit();
    yield* act('200 cards: pan (drag)', { drag: [...empty(), v.left + 300, v.bottom - 180, 40] }, world, 750);
    await fit();
    yield* act('200 cards: two fingers move', { wheel: [...mid(canvas()), 6, 4, 40] }, world, 750);
    await fit();
    yield* act('200 cards: pinch zoom', { pinch: [...mid(canvas()), 0.02, 40] }, world, 750);
  }
  await fit();
  yield count();
}
window.__play = steps();
return 'ready';
