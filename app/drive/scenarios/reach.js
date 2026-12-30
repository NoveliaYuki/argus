// What the gestures of the drive reach: each is sent over the diagram, and the
// page says which events came, whether they were trusted and what moved.
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
async function* steps() {
  const seen = {};
  for (const type of ['pointermove', 'mouseover', 'pointerdown', 'pointerup', 'wheel', 'gesturestart', 'gesturechange', 'gestureend']) {
    addEventListener(
      type,
      (/** @type {any} */ e) => {
        const k = type + (e.ctrlKey ? ' with Control' : '') + (e.isTrusted ? '' : ' (made in the page)');
        if (e.scale !== undefined) seen.scale = Math.round(e.scale * 1000) / 1000;
        seen[k] = (seen[k] || 0) + 1;
        if (e.isTrusted) seen.late = Math.round(performance.now() - e.timeStamp);
      },
      { capture: true, passive: true },
    );
  }
  const card = document.querySelector('.ag-box[data-type="worker"]');
  const c = card.getBoundingClientRect();
  const v = document.querySelector('.ag-cv').getBoundingClientRect();
  const x = v.left + v.width / 2,
    y = v.top + v.height / 2;
  const world = () =>
    getComputedStyle(card.closest('[style*="transform"]') || card.parentElement).transform +
    ' ' +
    Math.round(card.getBoundingClientRect().x) +
    ',' +
    Math.round(card.getBoundingClientRect().y) +
    ' ' +
    document.querySelector('.ag-zoomword').textContent;
  const report = async function* (name) {
    await sleep(900);
    yield { say: name + ': ' + JSON.stringify(seen) + ' | ' + world() + ' | hovered card: ' + card.matches(':hover') };
    for (const k of Object.keys(seen)) delete seen[k];
  };
  yield { say: 'start | ' + world() };
  yield { move: [x, y, c.left + c.width / 2, c.top + c.height / 2, 10] };
  yield* report('move');
  yield { drag: [v.left + 6, v.bottom - 20, v.left + 120, v.bottom - 60, 20] };
  yield* report('drag');
  yield { wheel: [x, y, 0, 6, 20] };
  yield* report('wheel');
  yield { pinch: [x, y, 0.02, 20] };
  yield* report('pinch');
  // And over the Memory map.
  location.hash = '#/memory';
  for (let i = 0; i < 100 && !document.querySelector('.mem-c3-canvas'); i++) await sleep(100);
  const map = document.querySelector('.mem-c3-canvas');
  await sleep(1500);
  if (!map) {
    yield { say: 'memory: no map' };
    return;
  }
  const m = map.getBoundingClientRect();
  yield { wheel: [m.left + m.width / 2, m.top + m.height / 2, 0, 6, 20] };
  await sleep(900);
  yield { say: 'memory wheel: ' + JSON.stringify(seen) };
  yield { shot: 'reach-map-wheel' };
  for (const k of Object.keys(seen)) delete seen[k];
  yield { pinch: [m.left + m.width / 2, m.top + m.height / 2, 0.02, 20] };
  await sleep(900);
  yield { say: 'memory pinch: ' + JSON.stringify(seen) };
  yield { shot: 'reach-map-pinch' };
}
window.__play = steps();
return 'ready';
