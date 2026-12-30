// A long title in Memory's table takes a second line instead of ending in
// "...". One longer than two lines is cut there, and its cell's tip says it
// whole.

import { sleep } from './harness.mjs';

export const TITLED = 1000;
const WORDS = 'the made-up matter of a spare lantern kept for a second look in the autumn';

// Short titles, some of about two lines and some far longer, by the note's number.
const titleOf = (i) => {
  const short = 'Invented note ' + i;
  if (i % 5 === 0) return `${short}: ${WORDS}, ${WORDS}, ${WORDS}, ${WORDS}`;
  return [short, `${short}: a spare lantern for the autumn`, `${short}: ${WORDS}`][i % 3];
};

/**
 * The graph's notes with titles of many lengths.
 *
 * @param {{ nodes: { title: string }[] }} graph
 */
export function withLongTitles(graph) {
  graph.nodes.forEach((n, i) => (n.title = titleOf(i)));
  return graph;
}

// Every row's title: how many lines it takes, whether it is cut and at which edge, and what its tip says.
const ROWS = `(() => {
  const spans = [...document.querySelectorAll('.mem-table tbody .mem-td-t')];
  const line = Math.min(...spans.map((t) => t.clientHeight));
  return spans.map((t) => ({
    lines: Math.round(t.clientHeight / line),
    wide: t.scrollWidth > t.clientWidth + 1,
    cut: t.scrollHeight > t.clientHeight + 1,
    told: t.closest('td').title === t.textContent,
  }));
})()`;

/**
 * Checks the titles of Memory's table with both panels as they first open.
 *
 * @param {import('./harness.mjs').Harness} h with its browser open
 * @param {string} base a server with TITLED notes, titled by withLongTitles
 */
export async function checkTitles(h, base) {
  const E = (x) => h.evaluate(x);
  const theme = h.opts.theme || 'dark';
  for (const [w, ht] of [
    [1100, 720],
    [1440, 900],
    [1512, 850],
  ]) {
    await h.viewport(w, ht);
    // as first opened, but for the view
    await h.page('Page.navigate', { url: base + '#/memory' });
    await E(`localStorage.clear(); localStorage.setItem('agent-monitor.v3.memory.view', '"table"')`);
    await E(`location.reload()`);
    await sleep(300);
    const there = await h.until(
      `!document.documentElement.hasAttribute('data-veil') && document.querySelectorAll('.mem-table tbody tr').length === ${TITLED}`,
      60000,
    );
    // a note is read, so both panels stand open
    await E(`document.querySelector('.mem-table tbody tr').click()`);
    await h.until(`!!document.querySelector('.mem-r-title')`, 10000);
    await sleep(500);
    const rows = there ? await E(ROWS) : [];
    const two = rows.filter((r) => r.lines === 2);
    const bad = rows.filter((r) => r.wide || r.lines > 2 || (r.cut && (r.lines !== 2 || !r.told)));
    h.check(
      `${w}x${ht}: a long title takes a second line, and only one longer than two is cut, whole in its tip`,
      rows.length === TITLED && !bad.length && two.some((r) => !r.cut) && two.some((r) => r.cut) && rows.some((r) => r.lines === 1),
      JSON.stringify([rows.length, 'two lines', two.length, 'cut', rows.filter((r) => r.cut || r.wide).length, bad.slice(0, 3)]),
    );
    await h.shot(`memory-titles-${theme}-${w}x${ht}`);
  }
}
