#!/usr/bin/env node
// Pictures of the Memory page to look at: 160 invented notes (served by a
// stand-in asys written into the check's temporary folder), five kinds, five
// authors, all six reliabilities, some notes superseded. Default, turned,
// selected and crowded, at 1440x900 and 1100x720.
//
//   node test/browser/memory-look.mjs --out DIR [--theme light] [--chrome PATH]
//
// It also checks that the checkboxes are drawn by the page (--boxes: only that),
// and that a long title in the table takes a second line (--titles: only that).
//
// It also says which column and row names stand nearer another strip or row than
// their own in each picture.

import { writeFileSync, mkdirSync, chmodSync } from 'node:fs';
import path from 'node:path';
import { Harness, sleep } from './lib/harness.mjs';
import { checkCheckboxes } from './lib/checkbox-check.mjs';
import { checkTitles, withLongTitles, TITLED } from './lib/titles-check.mjs';

const NOTES = 160;

function inventedNote(i, rnd, today) {
  const kinds = ['decision', 'lesson', 'result', 'artefact', 'state'];
  const owners = ['Alder', 'Birch', 'Cedar', 'Dogwood', 'Elm'];
  const extra = i >= NOTES;
  const owner = owners[rnd(owners.length)],
    ns = i % 3 === 0 ? 'common/policy' : i % 3 === 1 ? 'topics/topic-' + rnd(5) : 'agents/' + owner.toLowerCase();
  const day = new Date((today - (extra ? 14 : rnd(70))) * 86400000).toISOString().slice(0, 10);
  const roll = extra ? 9 : rnd(20);
  return {
    id: 'invented-' + String(i).padStart(4, '0'),
    title: 'Invented note ' + i + ' about a made-up matter',
    kind: extra ? 'lesson' : kinds[rnd(5)],
    namespace: ns,
    scope: ns,
    owner,
    date: day,
    confidence: extra ? 'estimated' : ['measured', 'estimated', 'stated', 'unsourced'][rnd(4)],
    status: roll < 3 ? 'superseded' : roll < 5 ? 'expired' : 'active',
    excerpt: 'Invented.',
    task: null,
    topic: null,
  };
}

// Invented notes over ten weeks; `crowd` puts that many more into one cell.
function invented(crowd) {
  let s = 23;
  const rnd = (n) => (s = (s * 16807) % 2147483647) % n;
  const today = Math.floor((Date.now() - new Date().getTimezoneOffset() * 60000) / 86400000);
  const nodes = [];
  for (let i = 0; i < NOTES + crowd; i++) nodes.push(inventedNote(i, rnd, today));
  const edges = nodes
    .filter((n) => n.status === 'superseded')
    .map((n, i) => ({ from: nodes[(i * 7 + 1) % NOTES].id, to: n.id, type: 'supersedes' }))
    .filter((e) => e.from !== e.to);
  // a note that replaces another is the newer of the two
  for (const e of edges) {
    const a = nodes.find((n) => n.id === e.from),
      b = nodes.find((n) => n.id === e.to);
    if (a.date < b.date) [a.date, b.date] = [b.date, a.date];
  }
  const names = [...new Set(nodes.map((n) => n.namespace))];
  return {
    schema: 1,
    generated_at: new Date().toISOString(),
    namespaces: names.map((name) => ({ name, count: nodes.filter((n) => n.namespace === name).length })),
    nodes,
    edges,
  };
}

const M = `document.querySelector('.mem-c3')._mem3`;

// The names that stand nearer another row or column than their own, and with `all` those not said.
const strayNames = (
  all,
) => `(() => { const m = ${M}, r = document.querySelector('.mem-c3-canvas').getBoundingClientRect(), s = m.strips(), labels = m.labels();
    return [['column', s.cols], ['row', s.rows]].flatMap(([role, list]) => list.filter((c) => {
      const l = labels.find((q) => q.role === role && q.text === c.text);
      if (!l) return ${!!all};
      const x = r.left + l.box.x + l.box.w / 2, y = r.top + l.box.y + l.box.h / 2;
      const away = ({ world: w }) => { const p = role === 'row' ? m.screenOf(l.anchor[0], l.anchor[1], (w.z0 + w.z1) / 2) : m.screenOf((w.x0 + w.x1) / 2, l.anchor[1], l.anchor[2]); return Math.hypot(x - p.x, y - p.y); };
      return !l.plate && list.some((q) => q !== c && away(q) <= away(c));
    })).map((c) => c.text); })()`;

// The invented notes behind a stand-in asys, served; `writeNotes` changes what it reads.
async function serveInventedNotes(ctx) {
  const { h } = ctx;
  const bin = h.build();
  const dir = h.tempDir('memory-look');
  const data = path.join(dir, 'graph.json'),
    asys = path.join(dir, 'asys'),
    bots = path.join(dir, 'bots');
  // each note reads as itself: the same title, date and state as in the graph
  const notesDir = path.join(dir, 'notes');
  mkdirSync(notesDir, { recursive: true });
  const writeNotes = (all) => {
    writeFileSync(data, JSON.stringify(all));
    for (const n of all.nodes)
      writeFileSync(
        path.join(notesDir, n.id),
        JSON.stringify({
          ...n,
          superseded_by: (all.edges.find((e) => e.to === n.id) || {}).from || null,
          body: 'An invented note about a made-up matter.',
        }),
      );
  };
  writeNotes(invented(0));
  writeFileSync(asys, `#!/bin/sh\ncase "$2" in graph) cat '${data}';; read) cat '${notesDir}'/"$3";; esac\n`);
  chmodSync(asys, 0o755);
  mkdirSync(bots, { recursive: true });
  const cfg = h.writeConfig('look', {
    version: 1,
    source: { orcaCommand: path.join(dir, 'no-such-orca'), botsDir: bots },
    bots: [{ id: 'a', name: 'A' }],
    work: { asys: { bin: asys } },
  });
  const srv = await h.serve(bin, ['-config', cfg, '-no-containers']);
  Object.assign(ctx, { srv, writeNotes, bin });
}

// The checkboxes are looked at on the demo's data, which has notes and a usage page.
async function boxes(ctx) {
  const { h, bin } = ctx;
  const cfg = h.writeConfig('boxes', { version: 1, source: { kind: 'demo' }, bots: [{ id: 'keeper', name: 'Keeper' }] });
  await checkCheckboxes(h, (await h.serve(bin, ['-config', cfg, '-no-containers'])).base);
}

// The titles are looked at on many more notes, titled at many lengths.
async function titles(ctx) {
  const { h, srv, writeNotes } = ctx;
  writeNotes(withLongTitles(invented(TITLED - NOTES)));
  // the server may hold the reading it has: the notes are asked for again
  await h.page('Page.navigate', { url: srv.base + '#/memory' });
  await h.until(`!document.documentElement.hasAttribute('data-veil') && !!document.querySelector('#tb-refresh')`, 20000);
  await h.click(...(await h.center('#tb-refresh')));
  await h.until(`${M}.probe().notes === ${TITLED}`, 45000);
  await checkTitles(h, srv.base);
}

async function theInventedNotesAtThisSize(ctx) {
  const { h, E, srv, writeNotes, w, ht } = ctx;
  writeNotes(invented(0));
  await h.viewport(w, ht);
  await h.page('Page.navigate', { url: srv.base + '#/memory' });
  await E(`location.reload()`);
  // The notes lie where no watch looks, so they are asked for. Not before the first reading is shown: the
  // count it puts in the bar moves the button, and a press aimed at where it was misses it.
  await h.until(
    `!document.documentElement.hasAttribute('data-veil') && document.querySelector('.mem-c3') && ${M}.probe().notes > 0`,
    20000,
  );
  await h.click(...(await h.center('#tb-refresh')));
  h.check(
    `${w}x${ht}: the map holds the invented notes`,
    await h.until(
      `!document.documentElement.hasAttribute('data-veil') && !!document.querySelector('.mem-c3') && ${M}.probe().notes === ${NOTES}`,
      45000,
    ),
  );
}

// Once the map rests: its names against their strips, and a picture.
async function shot(ctx, name) {
  const { h, E, theme, w, ht } = ctx;
  await sleep(350);
  await h.until(`${M}.probe().idle`, 5000);
  const stray = await E(strayNames(name !== 'turned'));
  h.check(`${name} ${w}x${ht}: every column and row name stands by its own strip`, stray.length === 0, JSON.stringify(stray));
  await h.shot(`${name}-${w}x${ht}-${theme}`);
}

async function asFirstShownAndTurned(ctx) {
  const { h, E } = ctx;
  await sleep(600);
  await E(`${M}.fit(false)`);
  await shot(ctx, 'default');
  const r = await E(
    `(() => { const r = document.querySelector('.mem-c3-canvas').getBoundingClientRect(); return [r.left + 40, r.bottom - 40]; })()`,
  );
  await h.move(r[0], r[1], 2);
  await h.mouse('mousePressed', r[0], r[1]);
  await h.mouse('mouseMoved', r[0] + 100, r[1] - 20, { buttons: 1 });
  await h.mouse('mouseReleased', r[0] + 100, r[1] - 20);
  await shot(ctx, 'turned');
}

async function withANoteOpen(ctx) {
  const { h, E, w, ht } = ctx;
  await E(`${M}.fit(false)`);
  const id = invented(0).edges[0].to;
  await E(`location.hash = '#/memory/' + ${JSON.stringify(id)}`);
  await sleep(500);
  await shot(ctx, 'selected');
  const said = await E(
    `[[...document.querySelectorAll('.mem-chip')].find((c) => c.querySelector('.mem-chip-k').textContent === 'Date').querySelector('.mem-chip-v').textContent, document.querySelector('.mem-chain .is-current .mem-chain-date').textContent]`,
  );
  h.check(`${w}x${ht}: the open note says the same date as its line in the chain`, said[0] === said[1], JSON.stringify(said));
  const cut = await E(
    `(() => { const r = document.querySelector('.mem-c3-canvas').getBoundingClientRect(), t = ${M}.labels().filter((l) => l.role === 'title'); return { n: t.length, out: t.filter((l) => l.box.x < 0 || l.box.x + l.box.w > r.width).map((l) => [l.text, l.box]) }; })()`,
  );
  h.check(`${w}x${ht}: the title beside the chosen note is whole inside the map`, cut.n > 0 && cut.out.length === 0, JSON.stringify(cut));
  await E(`location.hash = '#/memory'`);
  await h.until(`${M}.probe().selected === null`, 5000);
}

async function theCrowdedPlace(ctx) {
  const { h, E, writeNotes, w, ht } = ctx;
  // the crowded set is served as the notes themselves, so the header and the reader say what the map shows
  writeNotes(invented(60));
  await h.click(...(await h.center('#tb-refresh')));
  await h.until(`${M}.probe().notes === ${NOTES + 60}`, 20000);
  await E(`${M}.fit(false)`);
  h.check(
    `${w}x${ht}: no note is open on the crowded pictures`,
    await E(`${M}.probe().selected === null && !document.querySelector('.mem-r-title')`),
  );
  await shot(ctx, 'crowded');
  const at = await E(
    `(() => { const r = document.querySelector('.mem-c3-canvas').getBoundingClientRect(), ms = ${M}.marks(), m = ms.filter((q) => q.n > 40).pop(); return [r.left + m.x, r.top + m.y]; })()`,
  );
  await h.click(...at);
  h.check(
    `${w}x${ht}: a click on the crowded place lists its notes`,
    (await E(`document.querySelectorAll('.mem-pile-note').length`)) >= 60,
  );
  await shot(ctx, 'crowded-list');
}

Harness.main(async (h) => {
  const E = (x) => h.evaluate(x);
  const ctx = { h, E, theme: h.opts.theme || 'dark' };
  await serveInventedNotes(ctx);
  await h.browser({ ready: false });
  // --boxes runs only the check of the checkboxes.
  if (process.argv.includes('--boxes')) return await boxes(ctx);
  // --titles runs only the check of the table's titles.
  if (process.argv.includes('--titles')) return await titles(ctx);
  for (const [w, ht] of [
    [1440, 900],
    [1100, 720],
  ]) {
    const at = { ...ctx, w, ht };
    await theInventedNotesAtThisSize(at);
    await asFirstShownAndTurned(at);
    await withANoteOpen(at);
    await theCrowdedPlace(at);
  }
  await titles(ctx);
  await boxes(ctx);
  h.check('no console error on the page', h.problems.length === 0, JSON.stringify(h.problems.slice(0, 3)));
});
