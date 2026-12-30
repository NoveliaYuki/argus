// Brings the diagram to 14 moving slimes: running jobs are left out of the
// page's answer for the diagram until only that many remain.
const data = await import('/v3/data.js');
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const moving = () => window.MascotGL.state().painted;
const real = window.fetch;
let keepRunning = 100;
/** The page's fetch, with no more than `keepRunning` running jobs in the diagram's answer. */
window.fetch = async (url, options) => {
  const answer = await real(url, options);
  if (!String(url).includes('/api/v3/pipeline')) return answer;
  const body = await answer.json();
  let n = 0;
  for (const lane of body.lanes) {
    if (lane.kind === 'orchestrator') continue;
    for (const task of lane.tasks || [])
      task.steps = (task.steps || []).filter((s) => !(s.job && s.started && !s.ended) || n++ < keepRunning);
  }
  return new Response(JSON.stringify(body), { status: answer.status, headers: { 'content-type': 'application/json' } });
};
const show = async () => {
  await data.refresh();
  await data.refresh();
  await sleep(2500);
  return moving();
};
keepRunning = 8;
let now = await show();
for (let i = 0; i < 4 && now !== 14; i++) {
  keepRunning = Math.max(0, keepRunning + 14 - now);
  now = await show();
}
return { onCanvas: now, runningKept: keepRunning };
