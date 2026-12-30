// Brings the System page to a state where it has nothing to list: every list in the answer of the
// page is empty, so that it draws its small sad slimes in the lines of text and in the cards.
// Invented numbers only: the answer is the run's own demo data with its lists emptied.
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const real = window.fetch;
const emptied = async (url, options) => {
  const answer = await real(url, options);
  if (!String(url).includes('/api/v3/system')) return answer;
  const body = await answer.json();
  body.notifications = [];
  body.denials = [];
  body.cadences = [];
  body.vault = { pending: [], passes: [], revoke_failed: [] };
  body.deaths = { ...(body.deaths || {}), items: [], by_class: {}, total: 0, window_days: (body.deaths && body.deaths.window_days) || 14 };
  return new Response(JSON.stringify(body), { status: answer.status, headers: { 'content-type': 'application/json' } });
};
Reflect.set(window, 'fetch', emptied);
location.hash = '#/system';
for (let i = 0; i < 60 && document.querySelectorAll('.v3s .empty-slime.mascot').length < 3; i++) await sleep(500);
await sleep(1500);
const all = [...document.querySelectorAll('.v3s .empty-slime.mascot')];
return {
  look: document.documentElement.dataset.look,
  section: document.body.dataset.section,
  sad: all.length,
  sizes: all.map((m) => Math.round(m.getBoundingClientRect().width)),
  painted: all.filter((m) => m.classList.contains('m-gl')).length,
};
