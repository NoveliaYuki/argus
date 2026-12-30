#!/usr/bin/env node
// Headless browser check of where the PR previews' content comes from and
// how fresh it is: the list's "Drafts folder · Checked 3s ago" line, the
// draft page's "From your local clone <name> at <sha>" line, the amber
// warnings (the clone's branch moved, the clone not fetched for a long
// time, the draft's commit missing), the bar's one Refresh (a real re-read),
// a clone that cannot be read said in the status, and the status table's
// rows for the drafts and the clones.
//
//   node test/browser/prsource.mjs [--out DIR] [--chrome PATH] [--theme light|dark]
//
// Makes a small invented git repository in a temporary folder, writes
// invented drafts, starts the program on a free 127.0.0.1 port and drives
// Chrome headless at 1470x900 and 390x844. Needs Node 22+, Chrome and git.

import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, writeFileSync, renameSync, utimesSync } from 'node:fs';
import { devNull } from 'node:os';
import path from 'node:path';
import { Harness, options, sleep } from './lib/harness.mjs';

const h = new Harness(options());
const check = h.check.bind(h);
const evaluate = (e) => h.evaluate(e);
const until = (e, ms) => h.until(e, ms);

const clone = path.join(h.work, 'invented-clone');
const drafts = path.join(h.work, 'drafts');
let tick = 0;
const ids = {};
const BOTS = [{ id: 'lead', name: 'Lead', role: 'coordinator' }];

function git(args) {
  tick++;
  const when = Date.UTC(2026, 10, 1, 9) / 1000 + tick * 3600 + ' +0000';
  return execFileSync('git', args, {
    cwd: clone,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      PATH: process.env.PATH,
      HOME: devNull,
      XDG_CONFIG_HOME: devNull,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: devNull,
      GIT_TERMINAL_PROMPT: '0',
      GIT_AUTHOR_NAME: 'Example Author',
      GIT_AUTHOR_EMAIL: 'author@example.com',
      GIT_AUTHOR_DATE: when,
      GIT_COMMITTER_NAME: 'Example Author',
      GIT_COMMITTER_EMAIL: 'author@example.com',
      GIT_COMMITTER_DATE: when,
    },
  })
    .toString()
    .trim();
}

function commit(name, file, data) {
  writeFileSync(path.join(clone, file), data);
  git(['add', '-A']);
  git(['commit', '-q', '--no-verify', '-m', name]);
  ids[name] = git(['rev-parse', 'HEAD']);
}

function setFetched(agoMs) {
  const p = path.join(clone, '.git', 'FETCH_HEAD');
  writeFileSync(p, ids.c2 + '\t\tbranch feature of example\n');
  const t = new Date(Date.now() - agoMs);
  utimesSync(p, t, t);
}

function writeDraft(id, meta) {
  const tmp = path.join(drafts, '.' + id + '.tmp');
  mkdirSync(tmp, { recursive: true });
  writeFileSync(path.join(tmp, 'body.md'), 'An invented draft.\n');
  writeFileSync(path.join(tmp, 'diff.patch'), 'diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-old\n+new\n');
  writeFileSync(
    path.join(tmp, 'draft.json'),
    JSON.stringify(
      Object.assign(
        {
          format: 'pr-draft/1',
          title: 'feat: ' + id,
          repo: 'example/sample',
          base: 'main',
          head: 'feature',
          commit: ids.c2,
          state: 'ready',
          created: new Date(Date.now() - 60e3).toISOString().replace(/\.\d+Z$/, 'Z'),
        },
        meta,
      ),
      null,
      2,
    ),
  );
  renameSync(tmp, path.join(drafts, id));
}

const SRC = `(document.querySelector('.pr-source-text') || {}).textContent || ''`;
const WARNS = `[...document.querySelectorAll('.pr-source-warn')].map((n) => n.textContent)`;
const go = (hash) => evaluate(`location.hash = ${JSON.stringify(hash)}`);

function writeTheDrafts() {
  mkdirSync(clone, { recursive: true });
  git(['init', '-q', '-b', 'main', '--template=']);
  commit('c1', 'a.txt', 'one\n');
  git(['checkout', '-q', '-b', 'feature']);
  commit('c2', 'a.txt', 'two\n');
  git(['checkout', '-q', 'main']);
  git(['update-ref', 'refs/remotes/origin/feature', ids.c2]);
  setFetched(2 * 3600e3);
  mkdirSync(drafts, { recursive: true });
  writeDraft('fresh-one', {});
  writeDraft('moved-one', {});
  writeDraft('stale-one', { head: 'stale-branch' });
  writeDraft('missing-one', { commit: 'abcdef0123456789' });
  writeDraft('broken-commits', { repo: 'example/other' });
  writeFileSync(path.join(drafts, 'broken-commits', 'commits.json'), '{');
  git(['update-ref', 'refs/remotes/origin/stale-branch', ids.c2]);
}

async function openThePreviews(ctx) {
  const bin = h.build();
  const cfg = h.writeConfig('config', {
    version: 1,
    source: { kind: 'demo' },
    prDrafts: { dir: drafts, repos: { 'example/sample': clone } },
    bots: BOTS,
  });
  const { base } = await h.serve(bin, ['-config', cfg]);
  console.log('program: ' + base);
  await h.browser();
  await h.viewport(1470, 900);
  await h.page('Page.navigate', { url: base + '#/pr-previews' });
  Object.assign(ctx, { bin });
}

// One connection status: the bar has no second "checked" line, and the one Refresh.
async function theList(ctx) {
  const REFRESH = `(() => ({
    refresh: [...document.querySelectorAll('button')].filter((b) => b.getClientRects().length && getComputedStyle(b).visibility !== 'hidden' && /refresh/i.test(b.id + ' ' + b.getAttribute('aria-label') + ' ' + b.textContent)).map((b) => b.id || b.className),
    line: !!document.querySelector('#topbar .fresh-line, #section-pr-previews .fresh-line') || /Drafts folder|Checked (just now|\\d)/.test(document.getElementById('topbar').innerText + document.getElementById('section-pr-previews').innerText),
    noScroll: document.documentElement.scrollWidth <= innerWidth + 1
  }))()`;
  const one = (x) => x.refresh.join() === 'tb-refresh' && !x.line && x.noScroll;
  await until(`document.querySelectorAll('.pr-row').length > 0`, 15000);
  const wide = await evaluate(REFRESH);
  check('the list with a drafts folder: one Refresh, in the bar, and no drafts folder line', one(wide), JSON.stringify(wide));
  await evaluate(
    `window.__posts = []; (() => { const f = window.fetch; window.fetch = function (u, o) { window.__posts.push(((o && o.method) || 'GET') + ' ' + String(u)); return f.apply(this, arguments); }; })()`,
  );
  await h.shot('prsource-list');
  await evaluate(`document.getElementById('tb-refresh').click()`);
  check(
    'the Refresh of the bar makes the server scan the folder',
    await until(`window.__posts.includes('POST /api/prdrafts/refresh')`, 4000),
    await evaluate(`window.__posts.join()`),
  );
  Object.assign(ctx, { REFRESH, one });
}

async function aFreshDraft(ctx) {
  const { REFRESH, one } = ctx;
  await go('#/pr-previews/fresh-one');
  check(
    'the draft page says where it comes from: the clone and the commit',
    await until(`/^From your local clone invented-clone at [0-9a-f]{7}$/.test(${SRC})`, 10000),
    await evaluate(SRC),
  );
  check('the clone is shown by its folder name, never its path', !(await evaluate(SRC)).includes('/'), await evaluate(SRC));
  check(
    'a clone fetched 2 hours ago with the draft at the branch tip: no warning',
    (await evaluate(WARNS)).length === 0,
    JSON.stringify(await evaluate(WARNS)),
  );
  const onDraft = await evaluate(REFRESH);
  const own = await evaluate(
    `({ buttons: document.querySelectorAll('.pr-source button').length, read: /read \\d+\\w* ago/.test(document.getElementById('section-pr-previews').innerText) })`,
  );
  check(
    'the draft page has the one Refresh, in the bar, and no read age of its own',
    one(onDraft) && own.buttons === 0 && !own.read,
    JSON.stringify([onDraft, own]),
  );
  await h.shot('prsource-fresh');
}

async function theBarsRefresh() {
  commit('c3', 'a.txt', 'three\n'); // on main: harmless
  git(['checkout', '-q', 'feature']);
  commit('c4', 'a.txt', 'four\n');
  git(['update-ref', 'refs/remotes/origin/feature', ids.c4]);
  git(['checkout', '-q', 'main']);
  await evaluate(`window.__posts.length = 0`);
  await evaluate(`document.getElementById('tb-refresh').click()`);
  check(
    'the bar’s Refresh asks for the draft and the clone again',
    await until(
      `window.__posts.some((p) => /\\/api\\/prdrafts\\/draft\\/fresh-one$/.test(p)) && window.__posts.some((p) => /\\/fresh-one\\/source$/.test(p))`,
      6000,
    ),
    await evaluate(`window.__posts.join()`),
  );
  check(
    'the branch moved in the clone since the draft: an amber one-line warning says which is newer',
    (await until(`document.querySelectorAll('.pr-source-moved').length === 1`, 6000)) && /is newer \(/.test((await evaluate(WARNS))[0]),
    JSON.stringify(await evaluate(WARNS)),
  );
  const w =
    await evaluate(`(() => { const n = document.querySelector('.pr-source-warn'); const p = document.createElement('i'); p.style.color = 'var(--warn-fg)'; document.body.append(p); const c = getComputedStyle(p).color; p.remove();
    return { h: n.getBoundingClientRect().height, color: getComputedStyle(n).color, warn: c, tip: n.title, tab: n.tabIndex, one: getComputedStyle(n.querySelector('.pr-source-warn-text')).whiteSpace }; })()`);
  check(
    'the warning is amber, one line, with no explaining tooltip and keyboard focus',
    w.color === w.warn && w.h < 36 && w.tip === '' && w.tab === 0 && w.one === 'nowrap',
    JSON.stringify(w),
  );
  await h.shot('prsource-moved');
  await h.audit('PR source line, moved');
}

async function staleAndMissing() {
  setFetched(50 * 3600e3);
  await go('#/pr-previews/stale-one');
  check(
    'a clone not fetched for two days: an amber warning, nothing was fetched',
    (await until(`document.querySelectorAll('.pr-source-stale').length === 1`, 10000)) &&
      /last fetched 2 days ago/.test((await evaluate(WARNS))[0]),
    JSON.stringify(await evaluate(WARNS)),
  );
  await h.shot('prsource-stale');
  await go('#/pr-previews/missing-one');
  check(
    'a draft commit that is not in the clone: an amber warning, and the compare bar keeps its own note',
    (await until(`document.querySelectorAll('.pr-source-missing').length === 1`, 10000)) &&
      /abcdef0 is not in the clone/.test((await evaluate(WARNS)).join()),
    JSON.stringify(await evaluate(WARNS)),
  );
}

async function theStatusTable() {
  await go('#/agents');
  check(
    'the status table lists the PR drafts and the PR clones (idle, not stalled) with the section closed',
    await until(
      `!!document.querySelector('#fresh-pop tr.idle[data-source="drafts"]') && !!document.querySelector('#fresh-pop tr[data-source="clones"]') && !/Delayed/.test(document.getElementById('live-text').textContent)`,
      14000,
    ),
    await evaluate(`document.getElementById('fresh-pop').innerText`),
  );
  const rows = await evaluate(
    `[...document.querySelectorAll('#fresh-pop tbody tr')].filter((r) => /drafts|clones/.test(r.dataset.source)).map((r) => r.dataset.source + ':' + r.className + ':' + [...r.children].map((c) => c.textContent).join('|'))`,
  );
  check(
    'both rows are idle with a last-checked time, never stalled',
    rows.length === 2 &&
      rows.every((r) => /:idle:/.test(r) && !/stalled|delayed/.test(r) && !/never\|/.test(r.split(':').slice(2).join(':'))),
    JSON.stringify(rows),
  );
  await h.move(...(await h.center('.live')), 4);
  await sleep(400);
  await h.shot('prsource-table');
  await h.move(700, 600, 2);
}

async function onAPhone(ctx) {
  const { REFRESH, one } = ctx;
  await h.viewport(390, 844);
  await go('#/pr-previews/moved-one');
  await until(`document.querySelectorAll('.pr-source-moved').length === 1`, 10000);
  check(
    'phone: the line and its warning fit without sideways scrolling',
    await evaluate(
      `document.documentElement.scrollWidth <= innerWidth + 1 && document.querySelector('.section-body').scrollWidth <= document.querySelector('.section-body').clientWidth + 1`,
    ),
  );
  await h.shot('prsource-phone');
  await h.audit('PR source, phone');
  await go('#/pr-previews');
  await until(`document.querySelectorAll('.pr-row').length > 0`, 8000);
  for (const w of [390, 600]) {
    await h.viewport(w, 844);
    await sleep(300);
    // A narrow bar holds its controls behind More.
    const more = `(() => { const b = document.getElementById('tb-more'); if (b.getClientRects().length) b.click(); })()`;
    await h.shot('prsource-list-' + w);
    await evaluate(more);
    await sleep(300);
    const lay = await evaluate(REFRESH);
    check(w + ' px: one Refresh, no drafts folder line, no sideways scrolling', one(lay), JSON.stringify(lay));
    await evaluate(more);
    await sleep(200);
  }
  await h.viewport(1470, 900);
}

// A failure says what failed and why, never "none".
async function aFailureSaysWhatFailed(ctx) {
  const NONE = `(document.querySelector('.pr-commits-none') || {}).textContent || ''`;
  await go('#/pr-previews/broken-commits/commits');
  check(
    'an invalid commits.json: the commits tab gives the reason, not "No commits"',
    await until(`/^The commits cannot be shown: commits\\.json is not valid JSON/.test(${NONE})`, 10000),
    await evaluate(NONE),
  );
  Object.assign(ctx, { NONE });
}

async function aPathThatIsNoClone(ctx) {
  const { bin, NONE } = ctx;
  const bare = path.join(h.work, 'not-a-clone');
  mkdirSync(bare, { recursive: true });
  const noClone = await h.serve(bin, [
    '-config',
    h.writeConfig('config-clone', {
      version: 1,
      source: { kind: 'demo' },
      prDrafts: { dir: drafts, repos: { 'example/sample': bare } },
      bots: BOTS,
    }),
  ]);
  await h.page('Page.navigate', { url: noClone.base + '#/pr-previews/fresh-one/commits' });
  const SAID = `document.getElementById('live-text').textContent + ' | ' + ((document.querySelector('#fresh-pop .fresh-why') || {}).textContent || '')`;
  check(
    'a configured clone that cannot be read: the bar’s status says so, with the reason',
    await until(`/^Not updated \\| Local clone .*cannot be read: .*git repository/.test(${SAID})`, 10000),
    await evaluate(SAID),
  );
  check(
    'a configured clone that cannot be read: the commits tab gives the reason',
    await until(`/^The commits cannot be shown: .*git repository/.test(${NONE}) && !document.querySelector('.pr-compare-off')`, 10000),
    await evaluate(NONE),
  );
}

async function aFolderThatCannotBeRead(ctx) {
  const { bin } = ctx;
  const notFolder = path.join(h.work, 'not-a-folder');
  writeFileSync(notFolder, 'x');
  const locked = path.join(h.work, 'locked-folder');
  mkdirSync(locked);
  chmodSync(locked, 0o000);
  const VIEW = `((document.querySelector('#section-pr-previews .pr-view') || {}).innerText || '').trim()`;
  try {
    for (const [what, dir, sentence] of [
      ['a file in its place', notFolder, 'The drafts folder cannot be read'],
      ['not there', path.join(h.work, 'no-such-folder'), 'No drafts yet'],
      ['without permission', locked, 'The drafts folder cannot be read (permission denied)'],
    ]) {
      const srv = await h.serve(bin, [
        '-config',
        h.writeConfig('config-folder-' + path.basename(dir), { version: 1, source: { kind: 'demo' }, prDrafts: { dir }, bots: BOTS }),
      ]);
      await h.page('Page.navigate', { url: srv.base + '#/pr-previews' });
      check(
        'an unusable drafts folder (' + what + '): the page says so in one sentence',
        await until(`${VIEW} === ${JSON.stringify(sentence)}`, 10000),
        await evaluate(VIEW),
      );
    }
  } finally {
    chmodSync(locked, 0o700);
  }
}

async function noPageError() {
  check('no page error, console error or CSP violation', h.problems.length === 0, h.problems.slice(0, 5).join(' | '));
  await h.stayedVisible();
}

async function run() {
  const ctx = {};
  writeTheDrafts();
  await openThePreviews(ctx);
  await theList(ctx);
  await aFreshDraft(ctx);
  await theBarsRefresh();
  await staleAndMissing();
  await theStatusTable();
  await onAPhone(ctx);
  await aFailureSaysWhatFailed(ctx);
  await aPathThatIsNoClone(ctx);
  await aFolderThatCannotBeRead(ctx);
  await noPageError();
}

try {
  await run();
} catch (err) {
  h.check('the run finished', false, err.stack || String(err));
} finally {
  await h.close();
}
console.log(`\n${h.passes.length} passed, ${h.failures.length} failed`);
process.exit(h.failures.length ? 1 : 0);
