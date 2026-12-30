// docs-wait.js: opens window.__page ('job/J-91' or 'task/T-41') with its answer held back 2.5 s, and says what the page
// shows at 0.5 s (its head, its line of waiting, its timeline), then when it first shows and when it is whole.
const page = window.__page;
const real = window.fetch;
/** The page's fetch, holding job and task answers back 2.5 s. */
window.fetch = (u, o) =>
  /\/api\/v3\/(job|task)\//.test(String(u)) ? new Promise((r) => setTimeout(() => r(real(u, o)), 2500)) : real(u, o);
const t0 = performance.now();
const seen = {};
const look = setInterval(() => {
  const now = Math.round(performance.now() - t0);
  if (seen.head === undefined && document.querySelector('.dc .dc-head')) seen.head = now;
  if (seen.whole === undefined && !document.querySelector('.dc .dc-loading') && document.querySelector('.dc .dc-md, .dc .dc-jobpane')) {
    seen.whole = now;
    clearInterval(look);
    window.fetch = real;
  }
}, 10);
window.__seen = seen;
location.hash = '#/agents/' + page;
return page;
