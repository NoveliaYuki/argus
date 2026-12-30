// Waiting and finding, for the scripts whose steps the drive plays
// (window.__play), as window.__t.
/** Lets the page go on for that long. */
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
/** Resolves at the next frame the page draws. */
const frame = () => new Promise((done) => requestAnimationFrame(done));
/** Waits until test() holds, at most `ms`, and says whether it did. */
const until = async (test, ms) => {
  const end = performance.now() + ms;
  while (!test()) {
    if (performance.now() > end) return false;
    await sleep(40);
  }
  return true;
};
/** A point of the first element of the selector that is on top there, or null. */
const pointOf = (sel) => {
  for (const n of document.querySelectorAll(sel)) {
    const r = n.getBoundingClientRect(),
      x = r.left + r.width / 2,
      y = r.top + r.height / 2;
    const top = document.elementFromPoint(x, y);
    if (top && (top === n || n.contains(top))) return [x, y];
  }
  return null;
};
window.__t = { sleep, frame, until, pointOf };
return 'waits ready';
