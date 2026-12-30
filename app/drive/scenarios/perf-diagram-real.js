// Readings of the diagram with real events, for perf-diagram-real.txt: hover, a
// slime, documents, then pan and zoom.
const { sleep, act, all, reachable, mid, press, hoverStep, go, board } = window.__m;
const doc = () => document.querySelector('.ag-doc');
const docOpen = () => !!doc() && !doc().hidden;
const home = () => go('#/agents', () => !docOpen() && all('.ag-box').length > 0);
const docSig = () => location.hash + (docOpen() ? doc().getElementsByTagName('*').length : 'closed');

/** A card's own document and back, then one of each kind of link. */
async function* documents() {
  for (let n = 0; n < 3; n++) {
    const text = reachable('.ag-box[data-type="worker"] .sl-text');
    yield* act('click a box (open its document)', press(text), docSig, 900);
    await sleep(700);
    yield* act('Back', { menu: 'Back' }, docSig, 900);
    await home();
  }
  for (const kind of ['task', 'job', 'orchestrator']) {
    for (let n = 0; n < 3; n++) {
      await home();
      const want = 'a[href^="#/agents/' + kind + '"]';
      const link = reachable(want) || all('.ag-box').find((b) => b.querySelector(want));
      if (!link) {
        yield { say: 'no link to a ' + kind };
        break;
      }
      yield* act('open a ' + kind, press(link), docSig, 900);
    }
  }
  await home();
}

const { canvas, view, world, empty } = board;
const fit = () => board.fit(900);
async function* steps() {
  await fit();
  const workers = () => all('.ag-box[data-type="worker"]');
  for (let n = 0; n < 3; n++) {
    const card = workers()[n + 2];
    yield* act(
      'hover a card',
      hoverStep(card, empty()),
      () => {
        const s = getComputedStyle(card);
        return String(card.matches(':hover')) + s.boxShadow + s.transform + s.borderColor + s.backgroundColor;
      },
      500,
      card,
    );
  }
  for (let n = 0; n < 3; n++) {
    const m = reachable('.ag-box[data-type="worker"] .mascot');
    const jump = () => {
      const j = m.querySelector('.m-jump');
      return (j ? getComputedStyle(j).transform : '') + m.getAttribute('class');
    };
    yield* act('click a slime', press(m), jump, 900);
    await sleep(2500);
  }
  yield* documents();
  await fit();
  for (let n = 0; n < 3; n++) {
    const v = view();
    yield* act('pan the diagram (drag)', { drag: [...empty(), v.left + 300, v.bottom - 180, 40] }, world, 750);
    await fit();
    yield* act('two fingers move the diagram', { wheel: [...mid(canvas()), 6, 4, 40] }, world, 750);
    await fit();
    yield* act('pinch zoom the diagram', { pinch: [...mid(canvas()), 0.02, 40] }, world, 750);
    await fit();
  }
}
window.__play = steps();
return 'ready';
