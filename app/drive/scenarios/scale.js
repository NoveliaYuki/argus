// On a server of the run's own with the demo data: brings the diagram to 40
// worker cards. The page's answer for the diagram is the server's made-up one
// of four lanes, with copies of one running job added to it in the page.
const data = await import('/v3/data.js');
const workers = () => document.querySelectorAll('.ag-box[data-type="worker"]').length;
data.pipe.query = '?scale=4';
await data.refresh();
await new Promise((done) => setTimeout(done, 1500));
const more = (window.__cards || 40) - workers();
const real = window.fetch;
/** The page's fetch, with running jobs copied into the diagram's answer. */
window.fetch = async (url, options) => {
  const answer = await real(url, options);
  if (!String(url).includes('/api/v3/pipeline')) return answer;
  const body = await answer.json();
  const tasks = body.lanes.filter((l) => l.kind !== 'orchestrator').flatMap((l) => l.tasks || []);
  const busy = tasks.filter((t) => (t.steps || []).some((s) => s.job && s.started && !s.ended));
  for (let i = 0; i < more; i++) {
    const task = busy[i % busy.length];
    const step = task.steps.find((s) => s.job && s.started && !s.ended);
    task.steps.push({ ...step, job: 'J-' + (9000 + i) });
  }
  return new Response(JSON.stringify(body), { status: answer.status, headers: { 'content-type': 'application/json' } });
};
await data.refresh();
await data.refresh();
await new Promise((done) => setTimeout(done, 2000));
return { added: more, workers: workers(), slimes: document.querySelectorAll('.mascot').length };
