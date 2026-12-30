// Ten event streams at once beside the page's own, then a plain request while
// they are all open. A browser allows 6 connections to one host.
const names = ['snapshot', 'state', 'activity', 'heartbeat', 'drafts', 'containers'];
const urls = Array(9).fill('/api/stream').concat(['/api/prdrafts/stream']);
const sources = [];
const results = urls.map((url) => {
  const r = {
    url,
    open: /** @type {number | null} */ (null),
    first: /** @type {number | null} */ (null),
    events: 0,
    lag: /** @type {number[]} */ ([]),
  };
  const began = performance.now();
  const es = new EventSource(url);
  es.onopen = () => {
    r.open = Math.round(performance.now() - began);
  };
  for (const name of names) {
    es.addEventListener(name, (e) => {
      r.events++;
      if (r.first === null) r.first = Math.round(performance.now() - began);
      // How long ago the server stamped a message that carries its clock.
      if (name === 'state' || name === 'heartbeat') r.lag.push(Date.now() - Date.parse(JSON.parse(e.data).serverTime));
    });
  }
  sources.push(es);
  return r;
});
await new Promise((done) => setTimeout(done, 40000));
const t = performance.now();
const health = await (await fetch('/api/health')).json();
const healthMs = Math.round(performance.now() - t);
const openNow = sources.filter((s) => s.readyState === EventSource.OPEN).length;
sources.forEach((s) => s.close());
const span = (list) => (list.length ? [Math.min(...list), Math.max(...list)].join('..') : 'none');
return {
  openAtOnce: openNow,
  healthOk: health.ok,
  healthMs,
  streams: results.map((r) => `${r.url} open=${r.open}ms first=${r.first}ms events=${r.events} lag=${span(r.lag)}ms`),
};
