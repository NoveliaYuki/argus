// The frames of a pan and of a zoom of the diagram, one input a frame, and the
// first frame of each: at the whole team's zoom and at the largest.
const cv = document.querySelector('.ag-cv');
cv.setPointerCapture = () => {}; // there is no real pointer to capture
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const fit = async () => {
  document.querySelector('[aria-label="Fit all agents"]').click();
  await sleep(900);
};
const { mid, point } = window.__cv;
const wheel = (dy) => window.__cv.wheel({ ctrlKey: true, deltaY: dy });
async function frames(n, step) {
  const times = [await new Promise(requestAnimationFrame)];
  for (let i = 0; i < n; i++) {
    step(i);
    times.push(await new Promise(requestAnimationFrame));
  }
  const gaps = times.slice(1).map((t, i) => t - times[i]),
    s = [...gaps].sort((a, b) => a - b);
  const r = (v) => +v.toFixed(1);
  return `${r((n * 1000) / (times[n] - times[0]))} fps, first ${r(gaps[0])} ${r(gaps[1])}, p95 ${r(s[Math.floor(n * 0.95)])}, worst ${r(s[n - 1])}, over 20 ms ${gaps.filter((g) => g > 20).length} of ${n}`;
}
const pan = async () => {
  const [x, y] = mid();
  point('pointerdown', x, y, { isPrimary: true });
  const got = await frames(150, (i) =>
    point('pointermove', x + Math.sin((i + 1) / 24) * 300, y + (1 - Math.cos((i + 1) / 24)) * 120, { isPrimary: true }),
  );
  point('pointerup', x, y, { isPrimary: true });
  await sleep(500);
  return got;
};
const { setLook } = await import('/app/look.js');
const out = [document.querySelectorAll('.ag-box').length + ' cards'];
for (const look of ['professional', 'slimes']) {
  setLook(look);
  await sleep(look === 'slimes' ? 4000 : 1200);
  await fit();
  out.push(`${look}, pan at ${cv.querySelector('.ag-zoomword').textContent}: ` + (await pan()));
  out.push(`${look}, slow zoom in: ` + (await frames(120, () => wheel(-2))));
  await sleep(500);
  out.push(`${look}, pan at ${cv.querySelector('.ag-zoomword').textContent}: ` + (await pan()));
  out.push(`${look}, fast zoom out: ` + (await frames(30, () => wheel(8))));
  await sleep(500);
  out.push(`${look}, in and out: ` + (await frames(120, (i) => wheel(-Math.cos(i / 15) * 9))));
  await sleep(500);
}
return out;
