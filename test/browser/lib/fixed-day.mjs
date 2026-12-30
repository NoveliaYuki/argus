// A day for checks whose reading would follow the calendar, and a page whose clock is on it.

/** The day, as the count of days since 1970-01-01: a Monday. */
export const FIXED_DAY = Date.UTC(2026, 11, 28) / 86400000;

// The clock starts at noon UTC, which is this day where the local time is less than twelve hours ahead and at most
// twelve behind, and goes on from there. The program moves its invented notes so that the newest is of its own today:
// here they are moved on to the newest being of the fixed day.
const PAGE = `(() => {
  const Real = Date,
    real = Real.now,
    shift = ${(FIXED_DAY + 0.5) * 86400000} - real();
  Real.now = () => real() + shift;
  window.Date = new Proxy(Real, {
    construct: (of, args, as) => Reflect.construct(of, args.length ? args : [of.now()], as),
    apply: () => new Real(Real.now()).toString(),
  });
  const get = window.fetch.bind(window);
  window.fetch = async (url, init) => {
    const res = await get(url, init);
    if (!res.ok || !String(url).includes('api/v3/memory/graph')) return res;
    const graph = await res.json(),
      by = ${FIXED_DAY * 86400000} - Math.max(...graph.nodes.map((n) => Real.parse(n.date) || 0));
    for (const n of graph.nodes) if (Real.parse(n.date)) n.date = new Real(Real.parse(n.date) + by).toISOString().slice(0, 10);
    return new Response(JSON.stringify(graph), { status: res.status, headers: res.headers });
  };
})()`;

/**
 * Puts every page loaded from here on to the fixed day: its clock, and the dates of the notes the server gives it.
 * @param {import('./harness.mjs').Harness} h
 */
export const onFixedDay = (h) => h.page('Page.addScriptToEvaluateOnNewDocument', { source: PAGE });

/**
 * Checks that the page open now stands on that day, and the newest note it is given.
 * @param {import('./harness.mjs').Harness} h
 */
export async function checkFixedDay(h) {
  const got = await h.evaluate(
    `fetch('api/v3/memory/graph').then((r) => r.json()).then((g) => [new Date().toISOString(), g.nodes.map((n) => n.date).sort().pop()])`,
  );
  const day = new Date(FIXED_DAY * 86400000).toISOString().slice(0, 10);
  h.check('the page and the newest note it is given stand on the fixed day', got[0].startsWith(day) && got[1] === day, JSON.stringify(got));
}
