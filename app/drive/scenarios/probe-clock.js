// Further rough trials, after probe-ways.js.
/** Stops the loop of the followers. */
window.__noSprings = () => {
  const real = window.requestAnimationFrame;
  /** The real one, for every callback but the followers'. */
  window.requestAnimationFrame = (f) => (f.name === 'springStep' ? 0 : real.call(window, f));
  return 'followers stopped';
};
/** Adds the stylesheet of that id, or writes it anew; an empty one takes its rules away. */
window.__style = (id, css) => {
  let s = document.getElementById(id);
  if (!s) {
    s = document.createElement('style');
    s.id = id;
    document.head.append(s);
  }
  s.textContent = css;
  return id;
};
return 'ready';
