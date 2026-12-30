#!/usr/bin/env node
// Headless browser check of the PR previews' project chips when a project
// holds several repositories: one chip per repository, never one chip for
// the whole project next to a chip for one of its repositories.
//
//   node test/browser/prchips.mjs [--out DIR] [--chrome PATH] [--theme light|dark]
//
// Writes invented drafts and an invented configuration (a project "studio"
// with the repositories studio-site, studio-brain and studio-manual, a
// project "orchard" with one repository, a project "market" with two
// repositories that asks for its chips with no drafts) into a temporary
// folder, starts the program on a free 127.0.0.1 port and drives Chrome
// headless. Needs Node 22+ and Chrome; no packages.

import { mkdirSync, rmSync, writeFileSync, renameSync } from 'node:fs';
import path from 'node:path';
import { Harness } from './lib/harness.mjs';

let h;
const check = (name, ok, detail) => h.check(name, ok, detail);
const evaluate = (expr) => h.evaluate(expr);
const until = (expr, ms = 10000) => h.until(expr, ms);

const iso = (agoMs) => new Date(Date.now() - agoMs).toISOString().replace(/\.\d+Z$/, 'Z');

let drafts;

function writeDraft(id, repo) {
  const tmp = path.join(drafts, '.' + id + '.tmp');
  mkdirSync(tmp, { recursive: true });
  writeFileSync(path.join(tmp, 'body.md'), 'An invented change.\n');
  writeFileSync(path.join(tmp, 'diff.patch'), 'diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-old\n+new\n');
  writeFileSync(
    path.join(tmp, 'draft.json'),
    JSON.stringify({
      format: 'pr-draft/1',
      title: 'change in ' + repo + ' (' + id + ')',
      repo,
      base: 'main',
      head: 'feat/' + id,
      commit: 'abc1234def5678abc1234def5678abc1234def56',
      state: 'ready',
      created: iso(60e3),
    }),
  );
  renameSync(tmp, path.join(drafts, id));
}

// Replaces the drafts by one per entry: [id, repo].
function fill(list) {
  rmSync(drafts, { recursive: true, force: true });
  mkdirSync(drafts, { recursive: true });
  for (const [id, repo] of list) writeDraft(id, repo);
}

// The chips as [project key, label, count] (the "All projects" chip has the key "").
const chips = () =>
  evaluate(
    `[...document.querySelectorAll('.pr-chip')].map((c) => [c.dataset.project, c.querySelector('.gh-trunc').textContent, (c.querySelector('.gh-counter') || { textContent: '' }).textContent])`,
  );
const labels = async () => (await chips()).map((c) => c[1]);

// Invented drafts in five repositories, the program on its projects and the list in the browser.
async function startOnTheList(ctx) {
  drafts = path.join(h.work, 'drafts');
  mkdirSync(drafts, { recursive: true });
  fill([
    ['s1', 'acme/studio-site'],
    ['s2', 'acme/studio-site'],
    ['b1', 'acme/studio-brain'],
    ['o1', 'acme/orchard-app'],
    ['x1', 'acme/elsewhere'],
  ]);

  const bin = h.build();
  const cfg = h.writeConfig('config', {
    version: 1,
    source: { kind: 'demo' },
    prDrafts: { dir: drafts },
    projects: [
      { key: 'orchard', label: 'Orchard', color: '#e0af68', repos: ['acme/orchard-app'] },
      { key: 'studio', label: 'Studio', color: '#4fd1c5', repos: ['acme/studio-site', 'acme/studio-brain', 'acme/studio-manual'] },
      {
        key: 'market',
        label: 'Market',
        color: '#c4a7e7',
        prPreviews: true,
        parts: [
          { key: 'app', repos: ['acme/market-app'] },
          { key: 'api', repos: ['acme/market-api'] },
        ],
      },
    ],
    bots: [
      { id: 'top', name: 'Top', role: 'coordinator' },
      { id: 'b1', name: 'B1', parent: 'top', project: 'orchard', role: 'builder' },
      { id: 'b2', name: 'B2', parent: 'top', project: 'studio', role: 'builder' },
      { id: 'b3', name: 'B3', parent: 'top', project: 'market', part: 'app', role: 'builder' },
      { id: 'b4', name: 'B4', parent: 'top', project: 'market', part: 'api', role: 'builder' },
    ],
  });
  const { base } = await h.serve(bin, ['-config', cfg]);
  console.log('program: ' + base);
  await h.browser({ ready: false });
  await h.viewport(1470, 900);
  await h.page('Page.navigate', { url: base + '#/pr-previews' });

  Object.assign(ctx, { base });
}

// Drafts in both repositories of studio, one in orchard's, one in no project's.
async function oneChipForEachRepository() {
  await until(`document.querySelectorAll('.pr-row').length === 5 && !!document.querySelector('.pr-chip')`, 15000);
  const first = await labels();
  check(
    'a project with two repositories: one chip per repository, no chip for the project itself',
    JSON.stringify(first) ===
      JSON.stringify(['All projects', 'Orchard', 'studio-site', 'studio-brain', 'market-app', 'market-api', 'Other']),
    JSON.stringify(first),
  );
  check('a project with a single repository keeps its chip and its name', first.includes('Orchard') && !first.includes('orchard-app'));
  check(
    'a repository of the project with no draft and no request for a chip has none',
    !first.includes('studio-manual'),
    JSON.stringify(first),
  );
  check(
    'the repositories of a project that asks for its chips have them without drafts',
    first.includes('market-app') && first.includes('market-api'),
  );
  check('a draft in a repository no project names goes under Other', first[first.length - 1] === 'Other');
  const counts = Object.fromEntries((await chips()).map((c) => [c[1], c[2]]));
  check(
    'each repository chip counts its own drafts',
    counts['studio-site'] === '2' && counts['studio-brain'] === '1' && counts['Orchard'] === '1' && counts['Other'] === '1',
    JSON.stringify(counts),
  );
  await h.shot('prchips-two-repositories');
}

// A chip lists the drafts of its repository only.
async function aChipListsItsDrafts() {
  await evaluate(`(document.querySelector('.pr-chip[data-project$="studio-brain"]') || { click() {} }).click()`);
  check(
    'the chip of one repository lists its drafts only',
    await until(
      `document.querySelectorAll('.pr-row').length === 1 && document.querySelector('.pr-row .pr-repo').textContent === 'acme/studio-brain'`,
      4000,
    ),
  );
  await evaluate(`(document.querySelector('.pr-chip[data-project$="studio-site"]') || { click() {} }).click()`);
  check(
    'the chip of the other repository lists its own',
    await until(
      `document.querySelectorAll('.pr-row').length === 2 && [...document.querySelectorAll('.pr-row .pr-repo')].every((n) => n.textContent === 'acme/studio-site')`,
      4000,
    ),
  );
  await evaluate(`document.querySelector('.pr-chip[data-project=""]').click()`);
}

// The drafts of one repository only: that repository keeps its own chip.
async function draftsOfOneRepository(ctx) {
  const { base } = ctx;
  fill([
    ['s1', 'acme/studio-site'],
    ['o1', 'acme/orchard-app'],
    ['x1', 'acme/elsewhere'],
  ]);
  await h.page('Page.navigate', { url: base + '#/pr-previews' });
  await until(`document.querySelectorAll('.pr-row').length === 3`, 12000);
  const second = await labels();
  check(
    'only one repository of the project has drafts: only its chip, named by the repository',
    JSON.stringify(second) === JSON.stringify(['All projects', 'Orchard', 'studio-site', 'market-app', 'market-api', 'Other']),
    JSON.stringify(second),
  );
}

// No draft of any known repository: a draft in no project's repository alone gets no filter.
async function draftsOfNoRepository(ctx) {
  const { base } = ctx;
  fill([['x1', 'acme/elsewhere']]);
  await h.page('Page.navigate', { url: base + '#/pr-previews' });
  await until(`document.querySelectorAll('.pr-row').length === 1`, 12000);
  check(
    'a draft that matches no repository goes under Other, next to the chips asked for',
    JSON.stringify(await labels()) === JSON.stringify(['All projects', 'market-app', 'market-api', 'Other']),
    JSON.stringify(await labels()),
  );
}

Harness.main(async (harness) => {
  h = harness;
  const ctx = {};
  await startOnTheList(ctx);
  await oneChipForEachRepository();
  await aChipListsItsDrafts();
  await draftsOfOneRepository(ctx);
  await draftsOfNoRepository(ctx);
  check('no page error, console error or CSP violation', h.problems.length === 0, h.problems.slice(0, 5).join(' | '));
});
