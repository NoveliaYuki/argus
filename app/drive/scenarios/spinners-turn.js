// How the spinners turn during the next reading: window.__turn is 'as is',
// 'still' or 'steps' (12 a turn, of the page's own spinners). Says how many turn.
let s = document.getElementById('try-turn');
if (!s) {
  s = document.createElement('style');
  s.id = 'try-turn';
  document.head.append(s);
}
s.textContent = {
  'as is': '',
  still: '.pr-turn { animation: none !important; }',
  steps: '.pr-turn { animation-timing-function: steps(12) !important; }',
}[window.__turn];
window.MascotGL?.tune({ turns: window.__turn !== 'still' });
await new Promise((done) => setTimeout(done, 2000));
return {
  turn: window.__turn,
  onCanvas: window.MascotGL?.state().turns,
  turning: /** @type {(Animation & { effect: { target: Element } })[]} */ (document.getAnimations()).filter(
    (a) => a.playState === 'running' && a.effect.target?.matches?.('.pr-turn'),
  ).length,
};
