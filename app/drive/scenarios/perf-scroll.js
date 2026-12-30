const { sleep, act, all, reachable, mid, press, go, scroller } = window.__m;
async function* scroll(name) {
  const s = scroller();
  if (!s) {
    yield { say: name + ': nothing to scroll' };
    return;
  }
  const r = s.getBoundingClientRect();
  const at = [r.left + Math.min(r.width, innerWidth) / 2, Math.max(r.top, 0) + Math.min(r.height, innerHeight) / 2];
  yield { say: name + ': ' + (s.scrollHeight - s.clientHeight) + ' px to scroll' };
  for (let n = 0; n < 3; n++) {
    s.scrollTop = 0;
    await sleep(500);
    yield* act('scroll ' + name, { wheel: [...at, 0, -16, 40] }, () => String(s.scrollTop), 750);
  }
}
async function* steps() {
  await go('#/usage', () => all('table.v3o-table').length > 0);
  await sleep(1000);
  for (let n = 0; n < 3; n++) {
    const row = reachable('table.v3o-table tbody tr');
    if (!row) {
      yield { say: 'no table row in view' };
      break;
    }
    const b = row.getBoundingClientRect();
    const cell = row.firstElementChild;
    yield* act(
      'hover a table row',
      { move: [b.left + 20, b.top - 120, ...mid(cell), 1] },
      () => String(row.matches(':hover')) + getComputedStyle(row).backgroundColor + getComputedStyle(cell).backgroundColor,
      500,
      row,
    );
    yield { move: [...mid(cell), 3, 3, 1] };
    await sleep(500);
  }
  yield* scroll('Usage');
  await go('#/system', () => all('table.v3o-table').length > 0);
  await sleep(1000);
  yield* scroll('System');
  await go('#/pr-previews', () => all('a.pr-row-link').length > 0);
  for (let n = 0; n < 3; n++) {
    const link = reachable('a.pr-row-link');
    const sig = () => location.hash + document.querySelector('main').getElementsByTagName('*').length;
    yield* act('open a pull request', press(link), sig, 1200);
    await sleep(800);
    if (n < 2) {
      yield { menu: 'Back' };
      await go('#/pr-previews', () => all('a.pr-row-link').length > 0);
    }
  }
  yield* scroll('a pull request (long document)');
}
window.__play = steps();
return 'ready';
