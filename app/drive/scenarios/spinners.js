// Brings the diagram to exactly window.__spinners running workers: running
// jobs are left out of the page's answer for the diagram, or copied in it.
const data = await import('/v3/data.js');
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const count = () => document.querySelectorAll('.ag-box[data-type="worker"][data-state="running"]').length;
const want = window.__spinners,
  real = window.fetch;
/** The page's fetch, with exactly `want` running jobs in the diagram's answer. */
window.fetch = async (url, options) => {
  const answer = await real(url, options);
  if (!String(url).includes('/api/v3/pipeline')) return answer;
  const body = await answer.json();
  const live = (s) => s.job && s.started && !s.ended;
  let n = 0,
    first = /** @type {any} */ (null); // a task of the answer
  for (const lane of body.lanes)
    for (const task of lane.tasks || []) {
      task.steps = (task.steps || []).filter((s) => !live(s) || n++ < want);
      if (!first && lane.kind !== 'orchestrator' && task.steps.some(live)) first = task;
    }
  const step = first.steps.find(live);
  for (; n < want; n++) first.steps.push({ ...step, job: 'J-' + (9000 + n) });
  return new Response(JSON.stringify(body), { status: answer.status, headers: { 'content-type': 'application/json' } });
};
await data.refresh();
await data.refresh();
await sleep(1500);
document.querySelector('[aria-label="Fit all agents"]').click();
await sleep(1500);
return { running: count(), zoom: document.querySelector('.ag-zoomword').textContent };
