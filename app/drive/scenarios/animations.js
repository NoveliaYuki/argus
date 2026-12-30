// The animations that are running: how many of each name, on what, and how
// big the biggest thing animated is.
const seen = {};
for (const a of document.getAnimations()) {
  if (a.playState !== 'running') continue;
  const target = a.effect && a.effect.target;
  const key = `${a.animationName || a.transitionProperty || 'script'} on ${target ? target.tagName.toLowerCase() : '?'}`;
  const b = target ? target.getBoundingClientRect() : { width: 0, height: 0 };
  const s = (seen[key] = seen[key] || { n: 0, biggest: 0 });
  s.n += 1;
  s.biggest = Math.max(s.biggest, Math.round(b.width * b.height));
}
return Object.entries(seen)
  .sort((a, b) => b[1].n - a[1].n)
  .map(([k, v]) => `${v.n} x ${k} (up to ${v.biggest} px2)`);
