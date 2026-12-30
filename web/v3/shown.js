/**
 * What a page gets back once it is on the screen again waits until it is there:
 * onceShown runs `done` in the frame after the one that shows `root`. A key or a
 * press that comes before it runs `done` first and then goes where it would have
 * gone. Returns the function that calls it off.
 */
export function onceShown(root, done) {
  let frame = requestAnimationFrame(function shown() {
    frame = requestAnimationFrame(finish);
  });
  const stop = () => {
    cancelAnimationFrame(frame);
    for (const type of EARLY) window.removeEventListener(type, early, true);
  };
  function finish() {
    stop();
    done();
  }
  function early(e) {
    if (!e.isTrusted) return;
    finish();
    if (e.type === 'keydown') pressFocused(root, e);
  }
  for (const type of EARLY) window.addEventListener(type, early, true);
  return stop;
}
// Not the wheel: WebKit styles the whole page again for a listener of it on the window.
const EARLY = ['keydown', 'pointerdown'];

// Enter presses what took the focus just now: the browser sent the key to the page.
function pressFocused(root, e) {
  const at = document.activeElement;
  if (e.key !== 'Enter' || !at || at === e.target || !root.contains(at) || !at.matches('a[href], button')) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  at.dispatchEvent(
    new MouseEvent('click', {
      bubbles: true,
      cancelable: true,
      view: window,
      ctrlKey: e.ctrlKey,
      metaKey: e.metaKey,
      shiftKey: e.shiftKey,
      altKey: e.altKey,
    }),
  );
}
