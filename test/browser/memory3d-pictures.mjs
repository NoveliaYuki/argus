#!/usr/bin/env node
// Pictures of the Memory map for a side-by-side comparison of two versions of the page. It is not one of the
// checks: it asserts nothing. Run the SAME file from each checkout (copy it into the other one) with --out
// build/evidence/<name>; every picture uses the demo notes plus invented ones made by fixed rules (no
// randomness, no clock beyond the days back from today), and the same steps, on both.
//
//   node test/browser/memory3d-pictures.mjs --out DIR [--theme light] [--chrome PATH]
//
// Pictures: default (the first view), turned (one drag), crowded (30 notes in one cell), selected (one note).

import { Harness, sleep } from './lib/harness.mjs';

// The picture of one selected note: one with a superseding link where there is one.
async function pictureTheSelected({ h, E, M, graph, idle, shot }) {
  const notes = [...graph.nodes].sort((a, b) => (a.id < b.id ? -1 : 1));
  const edges = graph.edges || [];
  const id = (notes.find((n) => edges.some((e) => e.type === 'supersedes' && (e.from === n.id || e.to === n.id))) || notes[0]).id;
  const p = await E(`${M}.nodeScreenRect(${JSON.stringify(id)})`);
  await h.move(p.x, p.y, 3);
  await h.click(p.x, p.y);
  await sleep(300);
  await idle();
  await shot('selected');
}

Harness.main(async (h) => {
  const E = (x) => h.evaluate(x);
  const bin = h.build();
  const themeName = h.opts.theme || 'dark';
  const srv = await h.serve(bin, ['-example', 'studio', '-no-containers']);
  const graph = await (await fetch(srv.base + 'api/v3/memory/graph')).json();
  await h.browser({ ready: false });
  await h.viewport(1512, 982);
  const M = `document.querySelector('.mem-c3')._mem3`;
  await h.page('Page.navigate', { url: srv.base + '#/memory' });
  await E(`location.reload()`);
  await h.until(
    `!document.documentElement.hasAttribute('data-veil') && document.body.dataset.section === 'memory' && !!document.querySelector('.mem-c3') && ${M}.probe().notes > 0`,
    20000,
  );
  await sleep(600);
  const idle = () => h.until(`${M}.probe().idle`, 5000);
  const settle = async () => {
    await E(`${M}.fit(false)`);
    await sleep(300);
    await idle();
  };
  const shot = (name) => h.shot(`memory-3d-${name}-${themeName}-1512x982`);
  const turn = async (dx, dy) => {
    const r = await E(
      `(() => { const r = document.querySelector('.mem-c3-canvas').getBoundingClientRect(); return [r.left + 40, r.bottom - 40]; })()`,
    );
    await h.move(r[0], r[1], 2);
    await h.mouse('mousePressed', r[0], r[1]);
    await h.mouse('mouseMoved', r[0] + dx / 2, r[1] + dy / 2, { buttons: 1 });
    await h.mouse('mouseMoved', r[0] + dx, r[1] + dy, { buttons: 1 });
    await h.mouse('mouseReleased', r[0] + dx, r[1] + dy);
    await sleep(150);
    await idle();
  };
  const setNotes = (extra) =>
    E(
      `(async () => { const g = await (await fetch('/api/v3/memory/graph')).json(); const base = g.nodes[0]; ${M}.setData([...g.nodes, ...(${extra})], g.edges || []); ${M}.fit(false); })()`,
    );

  await settle();
  await shot('default');
  await turn(160, -40);
  await shot('turned');
  await setNotes(
    `Array.from({ length: 30 }, (_, i) => ({ ...base, id: 'invented-crowd-' + i, title: 'Invented note ' + i, status: i % 3 ? 'active' : 'superseded' }))`,
  );
  await sleep(300);
  await idle();
  await shot('crowded');
  await setNotes('[]');
  await sleep(300);
  await idle();
  await pictureTheSelected({ h, E, M, graph, idle, shot });
});
