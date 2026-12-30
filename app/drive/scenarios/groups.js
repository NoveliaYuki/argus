// Switching the idle movements of the page off and on by group, for
// measurements.
const GROUPS = {
  breathe: /^m-breathe/,
  float: /^(m-float|m-float-.*)$/,
  spin: /^m-spin-turn$/,
  orbit: /^m-orbit$/,
  zzz: /^m-z$/,
  outfit: /^t-/,
  other: /^(m-tear|m-pic-breathe)$/,
};
const all = () => document.getAnimations().filter((a) => a.animationName);
/** With keep false the group stands still and the rest runs; with keep true only the group runs. */
window.__only = (group, keep) => {
  for (const a of all()) {
    const inIt = group === 'all' || GROUPS[group].test(a.animationName);
    if (inIt === !!keep) a.play();
    else a.pause();
  }
  return group + (keep ? ' alone' : ' off') + ': ' + all().filter((a) => a.playState === 'running').length + ' running';
};
/** Sets every movement going again. */
window.__play = () => {
  for (const a of all()) a.play();
  return all().length + ' running';
};
const count = {};
for (const a of all()) {
  const g = Object.keys(GROUPS).find((k) => GROUPS[k].test(a.animationName)) || 'unknown:' + a.animationName;
  count[g] = (count[g] || 0) + 1;
}
return count;
