// Starts 30 s of panning and zooming the diagram (3 s of each in turn), one
// input per frame, and records the time of every frame. The events are made in
// the page. Read the result with perf-result.js.
const cv = document.querySelector('.ag-cv');
const node = cv.querySelector('.ag-box');
const box = cv.getBoundingClientRect();
const cx = box.x + box.width / 2;
const cy = box.y + box.height / 2;
/** @type {{ what: string, times: number[], done: boolean, seen: Set<string>, moved?: string }} */
const run = { what: 'diagram', times: [], done: false, seen: new Set() };
window.__run = run;
cv.setPointerCapture = () => {}; // there is no real pointer to capture
const point = (type, x, y) =>
  cv.dispatchEvent(
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      pointerId: 1,
      button: 0,
      buttons: type === 'pointerup' ? 0 : 1,
      clientX: x,
      clientY: y,
    }),
  );
let began = 0;
let down = false;
let i = 0;
const step = (t) => {
  if (!began) began = t;
  run.times.push(t);
  const s = (t - began) / 1000;
  if (Math.floor(s / 3) % 2 === 1) {
    if (down) {
      point('pointerup', cx, cy);
      down = false;
    }
    cv.dispatchEvent(
      new WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: cx, clientY: cy, metaKey: true, deltaY: Math.sin(s * 4) * 14 }),
    );
  } else {
    if (!down) {
      point('pointerdown', cx, cy);
      down = true;
      i = 0;
    }
    i += 1;
    point('pointermove', cx + Math.sin(i / 30) * 220, cy + (1 - Math.cos(i / 30)) * 90);
  }
  // Where the first card is, now and then: it shows that the diagram moved.
  if (run.times.length % 29 === 0) {
    const b = node.getBoundingClientRect();
    run.seen.add(`${Math.round(b.x)},${Math.round(b.y)},${Math.round(b.width)}`);
  }
  if (s < 30) requestAnimationFrame(step);
  else {
    if (down) point('pointerup', cx, cy);
    run.moved = `${run.seen.size} different places or sizes of one card`;
    run.done = true;
  }
};
requestAnimationFrame(step);
return 'started';
