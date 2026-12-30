const run = window.__run;
const gaps = run.times.slice(1).map((t, i) => t - run.times[i]);
const sorted = [...gaps].sort((a, b) => a - b);
const at = (p) => +sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))].toFixed(1);
const seconds = (run.times[run.times.length - 1] - run.times[0]) / 1000;
return {
  what: run.what,
  seconds: +seconds.toFixed(1),
  frames: run.times.length,
  framesPerSecond: +(gaps.length / seconds).toFixed(1),
  medianMs: at(0.5),
  p95Ms: at(0.95),
  p99Ms: at(0.99),
  worstMs: at(1),
  over20Ms: gaps.filter((g) => g > 20).length,
  over34Ms: gaps.filter((g) => g > 34).length,
  moved: run.moved,
};
