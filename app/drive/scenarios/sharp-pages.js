// The other pages, and what opens over the diagram: no layer of theirs holds
// fewer or more pixels than it covers on the screen.
const { sleep, drawn, unsharp } = window.__sharp;
const { setLook } = await import('/app/look.js');
const press = (e) => {
  const r = e.getBoundingClientRect();
  return { press: [r.x + r.width / 2, r.y + r.height / 2] };
};
async function* look(what) {
  await sleep(900);
  yield { layers: true };
  const bad = unsharp(),
    n = drawn().length;
  yield bad.length || !n
    ? { fail: `${what}: not drawn at its size (holds, needs): ${JSON.stringify(bad.slice(0, 6))}` }
    : { ok: `${what}: sharp, ${n} layers` };
}
async function* steps() {
  const pages = [...document.querySelectorAll('#rail a[href^="#/"]')].map((a) => /** @type {string} */ (a.getAttribute('href')));
  for (const skin of ['professional', 'slimes']) {
    await setLook(skin);
    for (const page of pages) {
      location.hash = page;
      await sleep(1200);
      yield* look(`${skin}, ${page}`);
      const map = page.includes('memory') && document.querySelector('.section:not([hidden]) canvas, main canvas:not(.m-gl-canvas)');
      if (map) {
        const r = map.getBoundingClientRect(),
          mid = [r.x + r.width / 2, r.y + r.height / 2];
        yield { wheel: [...mid, 0, -20, 20] };
        await sleep(400);
        yield* look(`${skin}, the map zoomed in`);
        yield { wheel: [...mid, 0, 30, 30] };
        await sleep(400);
        yield* look(`${skin}, the map zoomed out`);
      }
    }
    for (const page of ['#/agents/job/J-91', '#/agents/task/T-41', '#/agents/orchestrator']) {
      location.hash = page;
      await sleep(700);
      yield* look(`${skin}, ${page}`);
    }
    location.hash = '#/agents';
    await sleep(700);
  }
  await setLook('professional');
  await sleep(900);
  for (let i = 0; i < 2; i++) {
    yield press(document.querySelector('.ag-controls [aria-label="Zoom in"]'));
    await sleep(500);
  }
  document.querySelector('.ag-box[data-type="worker"] .ag-open').click();
  yield* look('the drawer over the zoomed diagram');
  yield document.querySelector('.ag-drawer:not([hidden])') ? { ok: 'the drawer is open' } : { fail: 'no drawer opened' };
  document.querySelector('.ag-dr-close')?.click();
  yield press(document.querySelector('[data-fullscreen]'));
  yield* look('the diagram over the whole window');
}
window.__play = steps();
return 'ready';
