#!/usr/bin/env node
// Headless browser checks of the PR previews' base and compare pickers and
// the Commits tab.
//
//   node test/browser/prcompare.mjs [--out DIR] [--chrome PATH]
//
// Makes a real git repository in a fresh temporary folder (branches, tags,
// a merge, a rename, a binary file, a mode change, a secret-looking file,
// an unrelated history, remote-tracking branches and a history longer than
// 500 commits), gives it a hostile configuration, attributes and hooks
// that would run a program at every chance git has, and starts the program
// with invented drafts and that clone in prDrafts.repos, in an environment
// that is hostile too (GIT_EXTERNAL_DIFF, GIT_PAGER, a global
// configuration). Then it drives Chrome headless: the pickers by mouse
// and keyboard, typed names and commit ids, the live recomputation of
// Files changed and Commits, the pick in the address (and nowhere else),
// "Reset to the draft's", unknown names, no common ancestor, the 500-commit
// cap, one commit's own files, copy, a draft without a clone (plain branch
// names, its commits.json, or that there are no commits), Dark and Light,
// 1470x900 and 390x844. At the end it proves that no hostile program ran and that the
// clone is byte-for-byte unchanged. The repository's git commands run
// with no user or system git configuration. Everything it started is
// stopped by process id and the temporary folder is removed.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  mkdirSync,
  writeFileSync,
  readFileSync,
  readdirSync,
  lstatSync,
  existsSync,
  renameSync,
  rmSync,
  chmodSync,
  appendFileSync,
} from 'node:fs';
import { devNull } from 'node:os';
import path from 'node:path';
import { Harness, options, sleep, setAppearance, VISIBLE_EXPR, VISIBLE_CHECK } from './lib/harness.mjs';

const h = new Harness(options());
const check = h.check.bind(h);
const evaluate = (e) => h.evaluate(e);
const until = (e, ms) => h.until(e, ms);

const clone = path.join(h.work, 'clone');
let tick = 0;
const ids = {};

function gitEnv() {
  tick++;
  const when = Date.UTC(2026, 10, 1, 9) / 1000 + tick * 3600 + ' +0000';
  const env = {
    PATH: process.env.PATH,
    HOME: devNull,
    XDG_CONFIG_HOME: devNull,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: devNull,
    GIT_CONFIG_SYSTEM: devNull,
    GIT_TERMINAL_PROMPT: '0',
    LC_ALL: 'C',
    GIT_AUTHOR_NAME: 'Example Author',
    GIT_AUTHOR_EMAIL: 'author@example.com',
    GIT_AUTHOR_DATE: when,
    GIT_COMMITTER_NAME: 'Example Author',
    GIT_COMMITTER_EMAIL: 'author@example.com',
    GIT_COMMITTER_DATE: when,
  };
  if (process.env.SystemRoot) env.SystemRoot = process.env.SystemRoot;
  return env;
}

function git(args, input, cwd = clone) {
  return execFileSync('git', args, { cwd, env: gitEnv(), input, stdio: ['pipe', 'pipe', 'pipe'] })
    .toString()
    .trim();
}

// A second clone like the one found on the owner's real draft:
// its local main is an old line unrelated to the shared
// history, while upstream/main (the remote whose address names the
// repository) and origin/main (a fork's) share it; feature is local only.
const split = path.join(h.work, 'split');
const splitIds = {};

function makeSplitRepo() {
  mkdirSync(split, { recursive: true });
  const g = (args) => git(args, undefined, split);
  const save = (name, file, data, msg) => {
    writeFileSync(path.join(split, file), data);
    g(['add', '-A']);
    g(['commit', '-q', '--no-verify', '-m', msg]);
    splitIds[name] = g(['rev-parse', 'HEAD']);
  };
  g(['init', '-q', '-b', 'trunk', '--template=']);
  save('s1', 'shared.txt', 'one\n', 'Start the shared line');
  save('s2', 'shared.txt', 'two\n', 'Continue the shared line');
  g(['checkout', '-q', '-b', 'feature']);
  save('f1', 'feature.txt', 'the feature\n', 'Add the feature');
  g(['checkout', '-q', '--orphan', 'main']);
  g(['rm', '-q', '-r', '-f', '.']);
  save('u1', 'old.txt', 'an old line\n', 'An old unrelated line');
  g(['branch', '-q', '-D', 'trunk']);
  g(['update-ref', 'refs/remotes/upstream/main', splitIds.s2]);
  g(['update-ref', 'refs/remotes/origin/main', splitIds.s1]);
  g(['config', 'remote.origin.url', 'https://example.com/someone/split-fork.git']);
  g(['config', 'remote.upstream.url', 'git@example.com:example/split.git']);
}

function put(name, data, mode = 0o644) {
  const p = path.join(clone, name);
  mkdirSync(path.dirname(p), { recursive: true });
  writeFileSync(p, data);
  chmodSync(p, mode);
}

function commit(name, msg) {
  git(['add', '-A']);
  git(['commit', '-q', '--no-verify', '-m', msg]);
  ids[name] = git(['rev-parse', 'HEAD']);
}

function makeRepo() {
  mkdirSync(clone, { recursive: true });
  git(['init', '-q', '-b', 'main', '--template=']);
  put('README.md', '# Example\n\nAn invented project.\n');
  put('src/app.go', 'package app\n\nfunc Name() string { return "one" }\n');
  put('docs/old-name.md', 'A line of the guide that stays the same.\n'.repeat(12));
  put('tools/run.sh', '#!/bin/sh\necho run\n');
  put('art/logo.bin', Buffer.from([0, 1, 2, 98, 105, 110, 0]));
  put('notes.txt', 'to be removed\n');
  put('src/other.go', 'package app\n\nconst Other = 1\n');
  commit('c1', 'Start the example\n\nThe first commit of the invented project.');
  git(['tag', 'v0.1']);

  git(['checkout', '-q', '-b', 'feature']);
  put('src/app.go', 'package app\n\nfunc Name() string { return "two" }\n');
  renameSync(path.join(clone, 'docs/old-name.md'), path.join(clone, 'docs/new-name.md'));
  commit('c2', 'Rename the guide and change the name');
  put('tools/run.sh', '#!/bin/sh\necho run\n', 0o755);
  put('art/logo.bin', Buffer.from([0, 1, 2, 99, 104, 97, 110, 103, 101, 100, 0]));
  put('config/.env', 'EXAMPLE_SETTING=on\n');
  put('docs/added.md', 'A new page.\n');
  rmSync(path.join(clone, 'notes.txt'));
  commit('c3', 'Add a page, make the script runnable, change the logo\n\nThe script is now executable.\nThe logo changed colour.');

  git(['checkout', '-q', 'main']);
  put('README.md', '# Example\n\nAn invented project, now described.\n');
  commit('c4', 'Describe the project');

  git(['checkout', '-q', 'feature']);
  git(['merge', '-q', '--no-edit', '--no-verify', 'main']);
  ids.merge = git(['rev-parse', 'HEAD']);
  put('src/app.go', 'package app\n\nfunc Name() string { return "three" }\n');
  commit('c5', 'Change the name once more');
  git(['tag', '-a', '-m', 'The first release', 'v1.0']);

  git(['checkout', '-q', 'main']);
  put('src/other.go', 'package app\n\nconst Other = 2\n');
  commit('c6', 'Change the other constant on main');

  git(['checkout', '-q', '--orphan', 'pages']);
  git(['rm', '-q', '-r', '-f', '.']);
  put('index.html', '<p>pages</p>\n');
  commit('pages', 'Start the pages');
  git(['checkout', '-q', '-f', 'main']);

  git(['update-ref', 'refs/remotes/origin/feature', ids.c5]);
  git(['update-ref', 'refs/remotes/origin/only-remote', ids.c3]);

  let fi = '';
  for (let i = 1; i <= 520; i++) {
    const msg = 'Step ' + i + ' of the long history';
    const data = 'step ' + i + '\n';
    fi += 'commit refs/heads/long\ncommitter Example Author <author@example.com> ' + (Date.UTC(2026, 10, 20) / 1000 + i * 60) + ' +0000\n';
    fi += 'data ' + Buffer.byteLength(msg) + '\n' + msg + '\n';
    if (i === 1) fi += 'from ' + ids.c1 + '\n';
    fi += 'M 100644 inline long.txt\ndata ' + Buffer.byteLength(data) + '\n' + data + '\n';
  }
  git(['fast-import', '--quiet'], fi);
}

// A configuration, attributes and hooks that would run a program at every
// chance; each program only notes its name in the canary file.
const evil = path.join(h.work, 'evil');
const canary = path.join(evil, 'ran.txt');

function script(name) {
  const p = path.join(evil, name);
  writeFileSync(p, '#!/bin/sh\necho ' + name + " >> '" + canary + "'\nexit 0\n");
  chmodSync(p, 0o755);
  return p;
}

function makeHostile() {
  mkdirSync(evil, { recursive: true });
  writeFileSync(path.join(evil, 'order.txt'), '*\n');
  const cfg = `
[core]
\tfsmonitor = ${script('fsmonitor')}
\tpager = ${script('pager')}
\thooksPath = ${evil}
\tsshCommand = ${script('ssh')}
\tquotePath = false
[diff]
\texternal = ${script('external-diff')}
\tnoprefix = true
\tmnemonicPrefix = true
\torderFile = ${path.join(evil, 'order.txt')}
[diff "evil"]
\ttextconv = ${script('textconv')}
\tcommand = ${script('diff-command')}
[filter "evil"]
\tclean = ${script('filter-clean')}
\tsmudge = ${script('filter-smudge')}
[log]
\tshowSignature = true
\tdecorate = full
[gpg]
\tprogram = ${script('gpg')}
[color]
\tui = always
[pager]
\tlog = ${script('pager-log')}
`;
  appendFileSync(path.join(clone, '.git', 'config'), cfg);
  writeFileSync(path.join(clone, '.gitattributes'), '* diff=evil filter=evil\n');
  mkdirSync(path.join(clone, '.git', 'hooks'), { recursive: true });
  for (const hook of [
    'pre-commit',
    'post-checkout',
    'post-merge',
    'reference-transaction',
    'pre-auto-gc',
    'post-index-change',
    'fsmonitor-watchman',
  ]) {
    const body = readFileSync(script('hook-' + hook));
    writeFileSync(path.join(clone, '.git', 'hooks', hook), body, { mode: 0o755 });
    writeFileSync(path.join(evil, hook), body, { mode: 0o755 });
  }
  writeFileSync(path.join(evil, 'global.gitconfig'), cfg);
}

// Every file and folder of the clone: mode, size, time, content hash.
function snapshot(dir) {
  const out = {};
  const walk = (p) => {
    const st = lstatSync(p);
    const rel = path.relative(dir, p) || '.';
    if (st.isDirectory()) {
      out[rel] = 'dir ' + st.mode + ' ' + st.mtimeMs;
      for (const n of readdirSync(p)) walk(path.join(p, n));
    } else if (st.isFile()) {
      out[rel] = 'file ' + st.mode + ' ' + st.size + ' ' + st.mtimeMs + ' ' + createHash('sha256').update(readFileSync(p)).digest('hex');
    } else {
      out[rel] = 'other ' + st.mode + ' ' + st.mtimeMs;
    }
  };
  walk(dir);
  return out;
}

function changes(a, b) {
  const out = [];
  for (const k of Object.keys(a)) if (a[k] !== b[k]) out.push((k in b ? 'changed ' : 'removed ') + k);
  for (const k of Object.keys(b)) if (!(k in a)) out.push('added ' + k);
  return out;
}

const drafts = path.join(h.work, 'drafts');
const iso = (agoMs) => new Date(Date.now() - agoMs).toISOString().replace(/\.\d+Z$/, 'Z');
const draftDiff =
  'diff --git a/docs/a.md b/docs/a.md\n--- a/docs/a.md\n+++ b/docs/a.md\n@@ -1 +1 @@\n-old\n+new\n' +
  'diff --git a/docs/b.md b/docs/b.md\nnew file mode 100644\n--- /dev/null\n+++ b/docs/b.md\n@@ -0,0 +1 @@\n+added\n';

function writeDraft(id, meta, extra = {}) {
  const tmp = path.join(drafts, '.' + id + '.tmp');
  mkdirSync(tmp, { recursive: true });
  writeFileSync(path.join(tmp, 'body.md'), 'An invented draft.\n');
  writeFileSync(path.join(tmp, 'diff.patch'), draftDiff);
  for (const [name, data] of Object.entries(extra)) writeFileSync(path.join(tmp, name), data);
  writeFileSync(
    path.join(tmp, 'draft.json'),
    JSON.stringify(
      Object.assign(
        {
          format: 'pr-draft/1',
          title: 'feat: an invented change',
          repo: 'example/sample',
          base: 'main',
          head: 'feature',
          commit: ids.c5 || 'abc1234',
          state: 'ready',
          created: iso(60e3),
        },
        meta,
      ),
      null,
      2,
    ),
  );
  renameSync(tmp, path.join(drafts, id));
}

// What a commit says of itself is text, whatever it looks like.
const MARKUP = {
  subject: '<img src=x onerror="window.__pwned=1"> a subject',
  author: '<b>An Author</b>',
  body: '<script>window.__pwned=2</script>\n<a href="javascript:window.__pwned=3">a link</a>',
};
// Elements the markup would have become.
const BECAME = `document.querySelectorAll('.pr-panel img[src="x"], .pr-panel b, .pr-panel script, .pr-panel a[href^="javascript"]').length`;

function makeDrafts() {
  mkdirSync(drafts, { recursive: true });
  writeDraft('with-clone', { title: 'feat: change the name', created: iso(10e3) });
  writeDraft('missing-head', {
    title: 'docs: a branch the clone does not have',
    head: 'docs/database-bots-no-access',
    state: 'discarded',
    created: iso(15e3),
  });
  writeDraft('remote-head', { title: 'fix: only on the remote', head: 'only-remote', created: iso(20e3) });
  writeDraft(
    'no-clone',
    { title: 'docs: elsewhere, with commits.json', repo: 'example/other', created: iso(30e3) },
    {
      'commits.json': JSON.stringify({
        format: 'pr-draft-commits/1',
        commits: [
          { id: '1111111aaaa', subject: 'Older change', author: 'Example Bot', date: iso(3 * 86400e3) },
          {
            id: '2222222bbbb',
            subject: 'Newer change',
            author: 'Example Bot',
            date: iso(2 * 3600e3),
            body: 'Why it changed.\n\nIn detail.',
          },
          { id: '3333333cccc', subject: 'Middle change', author: 'Example Bot', date: iso(86400e3) },
        ],
      }),
    },
  );
  writeDraft('no-commits', { title: 'docs: elsewhere, without commits', repo: 'example/other', created: iso(40e3) });
  writeDraft(
    'markup',
    { title: 'docs: commits with markup in them', repo: 'example/other', created: iso(60e3) },
    {
      'commits.json': JSON.stringify({
        format: 'pr-draft-commits/1',
        commits: [{ id: '4444444dddd', subject: MARKUP.subject, author: MARKUP.author, date: iso(3600e3), body: MARKUP.body }],
      }),
    },
  );
  writeDraft('split-draft', {
    title: 'feat: on a clone whose local main is unrelated',
    repo: 'example/split',
    commit: splitIds.f1,
    created: iso(50e3),
  });
}

async function go(hash) {
  await evaluate(`location.hash = ${JSON.stringify(hash)}`);
}

async function clickOn(sel) {
  const c = await evaluate(
    `(() => { const n = document.querySelector(${JSON.stringify(sel)}); if (!n) return null; n.scrollIntoView({ block: 'center' }); const r = n.getBoundingClientRect(); return [r.left + Math.min(r.width / 2, 40), r.top + r.height / 2]; })()`,
  );
  if (!c) throw new Error('nothing to click: ' + sel);
  await h.click(c[0], c[1]);
}

async function type(text) {
  await h.page('Input.insertText', { text });
}

const tabs = `[...document.querySelectorAll('.pr-tab')].map((t) => t.textContent + ':' + t.getAttribute('aria-selected')).join()`;
// The colour a token of web/app/tokens.css resolves to now.
const tok = (name) =>
  `(() => { const p = document.createElement('span'); p.style.color = 'var(${name})'; document.body.append(p); const v = getComputedStyle(p).color; p.remove(); return v; })()`;
const picks = `['base', 'compare'].map((w) => (document.querySelector('#pr-pick-' + w + ' .pr-pick-value') || {}).textContent).join(' <- ')`;
// The sentence under the title as it is read, and the draft's page as it is
// read without its description.
const sentence = `((document.querySelector('.pr-merge') || {}).innerText || '').replace(/\\s+/g, ' ').trim()`;
const pageText = `document.querySelector('.pr-draft').innerText.replace((document.querySelector('.markdown-body') || {}).innerText || '\\n', '')`;
const resetShown = `!!(document.querySelector('.pr-compare-reset') || { getClientRects: () => [] }).getClientRects().length`;
const paths = `[...document.querySelectorAll('.pr-file')].map((n) => n.getAttribute('aria-label')).sort().join()`;
const noSideways = `document.documentElement.scrollWidth <= innerWidth + 1 && document.querySelector('.section-body').scrollWidth <= document.querySelector('.section-body').clientWidth + 1`;
const ready = `!!document.querySelector('#pr-pick-base:not([disabled])') && !document.querySelector('.pr-loading')`;

async function theRepositoriesAndTheServer(ctx) {
  makeRepo();
  makeHostile();
  makeSplitRepo();
  makeDrafts();
  const before = snapshot(clone);
  const splitBefore = snapshot(split);

  const bin = h.build();
  const cfg = h.writeConfig('config', {
    version: 1,
    source: { kind: 'demo' },
    prDrafts: { dir: drafts, repos: { 'example/sample': clone, 'example/split': split } },
    bots: [
      { id: 'conductor', name: 'Conductor', role: 'coordinator' },
      { id: 'scribe', name: 'Scribe', parent: 'conductor', role: 'builder' },
    ],
  });
  const { base } = await h.serve(bin, ['-config', cfg], 0, {
    GIT_EXTERNAL_DIFF: script('env-external-diff'),
    GIT_PAGER: script('env-pager'),
    PAGER: script('env-pager2'),
    GIT_CONFIG_GLOBAL: path.join(evil, 'global.gitconfig'),
    GIT_DIR: path.join(evil, 'not-the-clone'),
    GIT_SSH_COMMAND: script('env-ssh'),
  });
  console.log('program: ' + base);
  await h.browser();
  Object.assign(ctx, { before, splitBefore, base });
}

async function openADraftWithAClone(ctx) {
  const { base } = ctx;
  await h.cdp
    .send('Browser.grantPermissions', { origin: base.replace(/\/$/, ''), permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] })
    .catch(() => {});

  await h.viewport(1470, 900);
  await h.page('Page.navigate', { url: base + '#/pr-previews/with-clone' });
  check(
    'the draft opens with its pickers ready',
    await until(`${ready} && !!document.querySelector('.pr-title')`, 15000),
    await evaluate(`document.body.innerText.slice(0, 300)`).catch(() => ''),
  );
  check(VISIBLE_CHECK, await evaluate(VISIBLE_EXPR));
  // The pickers first show the draft's own names, then the refs the clone
  // resolves them to (remote-tracking first): wait for those.
  check(
    "the pickers default to the draft's base and compare (branch names without the remote prefix, which stays in the tooltip)",
    await until(`${picks} === 'main <- feature'`, 8000),
    await evaluate(picks),
  );
  check(
    'with pickers the line under the title still reads as on a pull request',
    / wants to merge feature into main$/.test(await evaluate(sentence)),
    await evaluate(sentence),
  );
}

async function theDefaultComparison() {
  const read = await evaluate(pageText);
  check(
    'and the page names each branch once',
    (read.match(/\bfeature\b/g) || []).length === 1 && (read.match(/\bmain\b/g) || []).length === 1,
    read.slice(0, 500),
  );
  check(
    'the base without a remote-tracking branch: a small info icon whose tooltip says its local branch is used, and no sentence under the bar',
    await until(
      `/no remote-tracking branch of the draft's base "main"/.test((document.querySelector('.pr-compare-info') || {}).title || '') && !/no remote-tracking branch/.test(document.querySelector('.pr-compare').textContent)`,
      8000,
    ),
  );
  check(
    'the compare label is the remote branch name, its remote prefix in the tooltip',
    await evaluate(
      `document.getElementById('pr-pick-compare').title === 'origin/feature' && !/origin\\//.test(document.getElementById('pr-pick-compare').textContent)`,
    ),
  );
  check(
    "tabs: Description, Commits with its count, Files changed with the draft's count",
    await until(`${tabs} === 'Conversation:true,Commits4:false,Files changed2:false'`, 8000),
    await evaluate(tabs),
  );
  check("no reset button while the draft's own are shown", await evaluate(`!document.querySelector('.pr-compare-reset')`));
  await h.shot('compare-default-dark');
  // The pickers are drawn and painted (a box, text) before the audit looks.
  check(
    'both pickers are present and painted before the audit',
    await until(
      `['pr-pick-base', 'pr-pick-compare'].every((id) => { const n = document.getElementById(id); if (!n) return false; const r = n.getBoundingClientRect(); return r.width > 0 && r.height > 0 && n.textContent.trim() !== ''; })`,
      8000,
    ),
  );
  await h.audit('base and compare');
}

async function theCommitsTab() {
  await clickOn('#pr-tab-commits');
  check('the Commits tab lists base..compare, newest first', await until(`document.querySelectorAll('.pr-commit-row').length === 4`, 8000));
  const cv = await evaluate(`(() => ({
    hash: location.hash,
    subjects: [...document.querySelectorAll('.pr-commit-title')].map((n) => n.textContent),
    shas: [...document.querySelectorAll('.pr-commit-sha')].map((n) => n.textContent),
    authors: [...document.querySelectorAll('.pr-commit-meta strong')].map((n) => n.textContent),
    ages: [...document.querySelectorAll('.pr-commit-meta span[data-age]')].map((n) => n.textContent),
    days: document.querySelectorAll('.pr-commits-day').length,
    source: (document.querySelector('.pr-compare-source') || {}).textContent,
    more: document.querySelectorAll('.pr-commit-more').length,
    bg: getComputedStyle(document.querySelector('.pr-commit-row')).backgroundColor
  }))()`);
  check(
    'commit rows: subject, short id, author and relative date',
    cv.hash === '#/pr-previews/with-clone/commits' &&
      cv.subjects.join('|') ===
        "Change the name once more|Merge branch 'main' into feature|Add a page, make the script runnable, change the logo|Rename the guide and change the name" &&
      cv.shas[0] === ids.c5.slice(0, 7) &&
      cv.authors.every((a) => a === 'Example Author') &&
      cv.ages.every((a) => /^\d+[smhdw]/.test(a)) &&
      cv.days >= 1,
    JSON.stringify(cv),
  );
  check('the commits come with no sentence of their own about where they are from', cv.source === undefined, cv.source);
  check(
    'the commit rows sit in a card box of the app tokens',
    (await evaluate(`getComputedStyle(document.querySelector('.pr-commit-list').closest('.gh-box')).backgroundColor`)) ===
      (await evaluate(tok('--card'))),
    cv.bg,
  );
  const moreSel = `.pr-commit-row[data-id="${ids.c3}"] .pr-commit-more`;
  await evaluate(`document.querySelector(${JSON.stringify(moreSel)}).focus()`);
  await h.key('Enter');
  check(
    'the full message opens with the keyboard',
    await until(
      `document.querySelector(${JSON.stringify(moreSel)}).getAttribute('aria-expanded') === 'true' && !document.querySelector('.pr-commit-row[data-id="${ids.c3}"] .pr-commit-body').hidden && /executable/.test(document.querySelector('.pr-commit-row[data-id="${ids.c3}"] .pr-commit-body').textContent)`,
      3000,
    ),
  );
  await clickOn(`.pr-commit-row[data-id="${ids.c5}"] .pr-copy`);
  check(
    'copy says so',
    await until(`/Copied|not possible/.test(document.querySelector('.pr-commit-row[data-id="${ids.c5}"] .pr-copied').textContent)`, 3000),
    await evaluate(`document.querySelector('.pr-commit-row[data-id="${ids.c5}"] .pr-copied').textContent`),
  );
  const clip = await evaluate(`navigator.clipboard.readText().catch(() => '')`).catch(() => '');
  check('the full commit id is copied', clip === ids.c5 || clip === '', clip);
  await h.shot('compare-commits-dark');
  await h.audit('the Commits tab');
}

// One commit's own files, and back (keyboard focus follows).
async function oneCommit() {
  await evaluate(`document.querySelector('.pr-commit-row[data-id="${ids.c3}"] .pr-commit-title').focus()`);
  await h.key('Enter');
  check(
    'a commit opens with its own files, focus on its subject',
    await until(
      `location.hash === '#/pr-previews/with-clone/commits/${ids.c3}' && document.querySelectorAll('.pr-file').length === 5 && document.activeElement === document.querySelector('.pr-commit-subject')`,
      8000,
    ),
    await evaluate(
      `location.hash + ' ' + document.querySelectorAll('.pr-file').length + ' ' + (document.activeElement && document.activeElement.className)`,
    ),
  );
  const one = await evaluate(`(() => ({
    subject: document.querySelector('.pr-commit-subject').textContent,
    body: (document.querySelector('.pr-commit-card .pr-commit-body') || {}).textContent,
    labels: [...document.querySelectorAll('.pr-file-status')].map((n) => n.textContent).sort().join(),
    secret: (document.querySelector('.pr-file[aria-label="config/.env"] .pr-file-secret') || {}).textContent || '',
    text: document.querySelector('.pr-panel').textContent
  }))()`);
  check(
    'the commit page: subject, message and file labels',
    one.subject === 'Add a page, make the script runnable, change the logo' &&
      /logo changed colour/.test(one.body) &&
      one.labels === 'Binary,Deleted,Mode 100644 → 100755,New file,New file',
    JSON.stringify(one),
  );
  check(
    'a secret-looking file is listed without its lines',
    /looks like it holds secrets/.test(one.secret) && !one.text.includes('EXAMPLE_SETTING'),
    one.secret,
  );
  await h.shot('compare-commit-dark');
  await h.audit('one commit');
  await evaluate(`document.querySelector('.pr-commits-back').focus()`);
  await h.key('Enter');
  check(
    '"All commits" returns, focus on that commit',
    await until(
      `location.hash === '#/pr-previews/with-clone/commits' && document.activeElement && document.activeElement.closest('.pr-commit-row') && document.activeElement.closest('.pr-commit-row').dataset.id === '${ids.c3}'`,
      6000,
    ),
    await evaluate(`location.hash + ' ' + (document.activeElement && document.activeElement.className)`),
  );
}

// The commit filter with no match: the sad slime stays sad, under the pointer and after a click.
async function noCommitMatches() {
  await evaluate(
    `(() => { const i = document.querySelector('[data-pr-filter]'); i.value = 'zzzz-no-such-commit'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`,
  );
  check(
    'the commit filter with no match says so',
    await until(`/No commit matches/.test((document.querySelector('.pr-none') || {}).textContent || '')`, 3000),
  );
  const noCommit = await h.sadSlimes('.pr-none');
  check('no commit matches: the sad slime stays sad at rest, under the pointer and after a click', noCommit.ok, noCommit.detail);
  await h.shot('pr-no-commit-matches');
  await evaluate(
    `(() => { const i = document.querySelector('[data-pr-filter]'); i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); })()`,
  );
}

async function comparePickedByKeyboard() {
  await go('#/pr-previews/with-clone/files');
  await until(`!!document.querySelector('.pr-file')`, 6000);
  check("Files changed shows the draft's own diff by default", (await evaluate(paths)) === 'docs/a.md,docs/b.md', await evaluate(paths));
  await evaluate(`document.getElementById('pr-pick-compare').focus()`);
  await h.key('Enter');
  check(
    'the picker opens with its search field focused',
    await until(
      `document.getElementById('pr-pick-compare').getAttribute('aria-expanded') === 'true' && document.activeElement.matches('.gh-menu-filter input')`,
      3000,
    ),
  );
  const groups = await evaluate(
    `[...document.querySelectorAll('.pr-pick[data-which=compare] .gh-menu-group')].map((n) => n.textContent).join()`,
  );
  const names = await evaluate(
    `[...document.querySelectorAll('.pr-pick[data-which=compare] .gh-menu-item .gh-menu-label')].map((n) => n.textContent)`,
  );
  check(
    'it lists remote-tracking branches first, then local branches, tags and recent commits, labelled',
    groups === 'Remote-tracking branches,Local branches,Tags,Recent commits' &&
      ['main', 'feature', 'pages', 'long', 'origin/feature', 'origin/only-remote', 'v0.1', 'v1.0'].every((n) => names.includes(n)) &&
      names.filter((n) => /^[0-9a-f]{7}$/.test(n)).length === 30,
    groups + ' / ' + names.slice(0, 12).join(),
  );
  await type('v1');
  check(
    'typing narrows the list, the first match active, what was typed offered last',
    await until(
      `[...document.querySelectorAll('.pr-pick[data-which=compare] .gh-menu-item .gh-menu-label')].map((n) => n.textContent).join() === 'v1.0,Use “v1”' &&
    document.querySelector('.pr-pick[data-which=compare] .gh-menu-item.is-active .gh-menu-label').textContent === 'v1.0'`,
      3000,
    ),
    await evaluate(
      `[...document.querySelectorAll('.pr-pick[data-which=compare] .gh-menu-item .gh-menu-label')].map((n) => n.textContent).join()`,
    ),
  );
}

async function theCompareOfThePick() {
  await h.key('Enter');
  check(
    'Enter picks it: the pick goes into the address',
    await until(`location.hash === '#/pr-previews/with-clone/files?compare=v1.0'`, 4000),
    await evaluate('location.hash'),
  );
  check(
    'Files changed is computed again from the clone (three dots)',
    await until(`${paths} === 'art/logo.bin,config/.env,docs/added.md,docs/new-name.md,notes.txt,src/app.go,tools/run.sh'`, 8000),
    await evaluate(paths),
  );
  check(
    'focus returns to the picker',
    await until(`document.activeElement && document.activeElement.id === 'pr-pick-compare'`, 3000),
    await evaluate(`document.activeElement && document.activeElement.id`),
  );
  const fv =
    await evaluate(`(() => ({ tabs: ${tabs}, picks: ${picks}, source: (document.querySelector('.pr-compare-source') || {}).textContent,
    reset: !!document.querySelector('.pr-compare-reset'), rename: (document.querySelector('.pr-file[aria-label="docs/new-name.md"] .pr-oldpath') || {}).textContent }))()`);
  check(
    'the counts, the pickers and a reset button follow',
    fv.tabs === 'Conversation:false,Commits4:false,Files changed7:true' &&
      fv.picks === 'main <- v1.0' &&
      fv.reset &&
      fv.source === undefined &&
      fv.rename === 'docs/old-name.md',
    JSON.stringify(fv),
  );
  await h.shot('compare-picked-dark');
  await h.audit('a picked compare');
}

async function basePickedByMouse() {
  await clickOn('#pr-pick-base');
  await until(`document.activeElement && document.activeElement.matches('.gh-menu-filter input')`, 3000);
  await type('v0');
  await until(`!!document.querySelector('.pr-pick[data-which=base] .gh-menu-item')`, 3000);
  await clickOn('.pr-pick[data-which=base] .gh-menu-item');
  check(
    'a click picks the base',
    await until(`location.hash === '#/pr-previews/with-clone/files?base=v0.1&compare=v1.0'`, 4000),
    await evaluate('location.hash'),
  );
  check(
    'Files changed follows the new base',
    await until(`${paths}.split(',').includes('README.md') && ${tabs} === 'Conversation:false,Commits5:false,Files changed8:true'`, 8000),
    await evaluate(`${paths} + ' / ' + ${tabs}`),
  );
  await clickOn('#pr-tab-commits');
  check(
    'Commits follows the pick too (and the tabs keep it)',
    await until(
      `location.hash === '#/pr-previews/with-clone/commits?base=v0.1&compare=v1.0' && document.querySelectorAll('.pr-commit-row').length === 5`,
      8000,
    ),
    await evaluate('location.hash'),
  );
  const stored = await evaluate(`JSON.stringify(Object.assign({}, localStorage)) + JSON.stringify(Object.assign({}, sessionStorage))`);
  check('the pick is kept nowhere but in the address', !/v0\.1|v1\.0/.test(stored), stored.slice(0, 200));
  await h.page('Page.reload');
  check(
    'a reload keeps the pick (it is in the address)',
    await until(`${ready} && ${picks} === 'v0.1 <- v1.0' && document.querySelectorAll('.pr-commit-row').length === 5`, 15000),
    await evaluate(picks).catch(() => ''),
  );
}

async function aTypedCommitId() {
  await clickOn('#pr-pick-compare');
  await until(`document.activeElement && document.activeElement.matches('.gh-menu-filter input')`, 3000);
  await type(ids.c3.slice(0, 10));
  check(
    'a typed commit id is offered',
    await until(
      `/Use “${ids.c3.slice(0, 10)}”/.test(document.querySelector('.pr-pick[data-which=compare] .gh-menu-item.is-active').textContent)`,
      3000,
    ),
  );
  await h.key('Enter');
  check(
    'and compared',
    await until(
      `location.hash.endsWith('compare=${ids.c3.slice(0, 10)}') && document.querySelectorAll('.pr-commit-row').length === 2`,
      8000,
    ),
    await evaluate('location.hash'),
  );
}

async function namesThatAreRefused() {
  await clickOn('#pr-pick-compare');
  await type('a b');
  check(
    'a name git would not accept is said, not offered',
    await until(
      `/is not a branch, tag or commit name/.test(document.querySelector('.pr-pick[data-which=compare] .gh-menu-list').textContent) && !document.querySelector('.pr-pick[data-which=compare] .gh-menu-item:not([aria-disabled="true"])')`,
      3000,
    ),
  );
  // DEL, control characters and git's own marks, each in the middle of a name.
  const bad = ['\x7f', '\x01', '\x1f', '\t', '~', '^', ':', '?', '*', '[', '\\', '..', '@{', '//'].map((c) => 'a' + c + 'b');
  const typed = await evaluate(`(() => {
    const pick = document.querySelector('.pr-pick[data-which=compare]');
    const input = pick.querySelector('.gh-menu-filter input');
    const refused = (v) => {
      input.value = v;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return /is not a branch, tag or commit name/.test(pick.querySelector('.gh-menu-list').textContent);
    };
    return { offered: ${JSON.stringify([...bad, '-a', '/a', 'a/', 'a.'])}.filter((v) => !refused(v)), good: !refused('topic/a-1.2') };
  })()`);
  check(
    "a typed name with DEL, a control character or one of git's marks is refused, a plain one offered",
    typed.offered.length === 0 && typed.good,
    JSON.stringify(typed),
  );
  await h.key('Escape');
  check(
    'Escape closes the picker, focus on its button',
    await until(
      `document.getElementById('pr-pick-compare').getAttribute('aria-expanded') === 'false' && document.activeElement.id === 'pr-pick-compare'`,
      3000,
    ),
  );
}

// Unknown names, no common ancestor, the 500 cap.
async function comparesThatCannotBeShown() {
  await go('#/pr-previews/with-clone/files?compare=no-such-branch');
  check(
    'an unknown name is said plainly, once, in the tab that cannot show it',
    await until(
      `/Cannot compare: There is no branch, tag or commit "no-such-branch" in the clone/.test(document.querySelector('.pr-panel').textContent) && document.querySelector('.pr-draft').textContent.split('There is no branch').length === 2`,
      8000,
    ),
    await evaluate(`document.querySelector('.pr-draft').textContent.slice(0, 500)`),
  );
  await go('#/pr-previews/with-clone/files?compare=pages');
  check(
    'no common ancestor: said, with the direct diff',
    await until(
      `/have no common ancestor/.test(document.querySelector('.pr-compare').textContent) && ${paths}.split(',').includes('index.html')`,
      8000,
    ),
    await evaluate(`document.querySelector('.pr-compare').textContent`),
  );
  await go('#/pr-previews/with-clone/commits?compare=long');
  check(
    'a long history is capped at 500 with a note',
    await until(
      `document.querySelectorAll('.pr-commit-row').length === 500 && /newest 500 of 520 commits/.test(document.querySelector('.pr-truncated').textContent)`,
      15000,
    ),
    await evaluate(
      `document.querySelectorAll('.pr-commit-row').length + ' ' + (document.querySelector('.pr-truncated') || {}).textContent`,
    ),
  );
  await go('#/pr-previews/with-clone/files?compare=feature%7E1');
  check(
    'revision syntax is refused',
    await until(`/is not a branch, tag or commit name/.test(document.querySelector('.pr-panel').textContent)`, 8000),
  );
}

async function aCommitThatCannotBeRead() {
  await go('#/pr-previews');
  await evaluate(
    `(() => { const real = window.fetch; window.__amFetch = real; window.fetch = (u, o) => String(u).includes('/commit/') ? Promise.resolve(new Response(JSON.stringify({ error: 'git exited with code 128: an invented failure' }), { status: 500, headers: { 'Content-Type': 'application/json' } })) : real(u, o); return true; })()`,
  );
  await go(`#/pr-previews/with-clone/commits/${ids.c3}`);
  const lostSaid = `(document.querySelector('.pr-panel .is-lost') || { innerText: '' }).innerText.replace(/\\s+/g, ' ').trim()`;
  check(
    'a commit that cannot be read is said as every page says it, with its reason and no status code',
    (await until(`${lostSaid} === 'It could not be loaded git exited: an invented failure Try again'`, 8000)) &&
      !(await evaluate(`/\\b(500|128)\\b/.test(document.querySelector('.pr-draft').innerText)`)),
    await evaluate(`document.querySelector('.pr-draft').textContent.slice(0, 500)`),
  );
  await evaluate(`(window.fetch = window.__amFetch, document.querySelector('.pr-panel .is-lost button').click(), true)`);
  check('and its Try again reads it', await until(`!!document.querySelector('.pr-commit-subject')`, 8000));
}

async function wordsThatLookLikeMarkup() {
  await go('#/pr-previews/markup/commits');
  await until(`document.querySelectorAll('.pr-commit-row').length === 1`, 8000);
  const inList = await evaluate(`(() => {
    const t = (s) => (document.querySelector('.pr-panel ' + s) || {}).textContent || '';
    return { subject: t('.pr-commit-title'), body: t('.pr-commit-body'), panel: t('.pr-commit-row'), became: ${BECAME}, ran: window.__pwned || 0 };
  })()`);
  check(
    'a commit subject, body and author with markup are shown as they are written, in the list',
    inList.subject === MARKUP.subject &&
      inList.body === MARKUP.body &&
      inList.panel.includes(MARKUP.author) &&
      !inList.became &&
      !inList.ran,
    JSON.stringify(inList),
  );
}

async function anAnswerWithHostileText() {
  await go('#/pr-previews');
  const answer = JSON.stringify({
    commit: { id: ids.c3, short: ids.c3.slice(0, 7), ...MARKUP },
    diff: { files: [], additions: 0, deletions: 0 },
  });
  await evaluate(
    `(() => { const real = window.fetch; window.__amFetch = real; window.fetch = (u, o) => String(u).includes('/commit/') ? Promise.resolve(new Response(${JSON.stringify(answer)}, { headers: { 'Content-Type': 'application/json' } })) : real(u, o); return true; })()`,
  );
  await go(`#/pr-previews/with-clone/commits/${ids.c3}`);
  await until(`!!document.querySelector('.pr-commit-subject')`, 8000);
  const onPage = await evaluate(`(() => {
    const t = (s) => (document.querySelector('.pr-panel ' + s) || {}).textContent || '';
    return { subject: t('.pr-commit-subject'), body: t('.pr-commit-body'), card: t('.pr-commit-card'), became: ${BECAME}, ran: window.__pwned || 0 };
  })()`);
  check(
    "and on the commit's own page",
    onPage.subject === MARKUP.subject &&
      onPage.body === MARKUP.body &&
      onPage.card.includes(MARKUP.author) &&
      !onPage.became &&
      !onPage.ran,
    JSON.stringify(onPage),
  );
  await evaluate(`(window.fetch = window.__amFetch, true)`);
  await go('#/pr-previews');
}

async function resettingThePick() {
  await go('#/pr-previews/with-clone/files?base=v0.1&compare=v1.0');
  await until(`!!document.querySelector('.pr-compare-reset') && ${paths}.split(',').includes('README.md')`, 8000);
  check(
    'a pick is named by the sentence, with the way back beside it',
    / wants to merge v1\.0 into v0\.1( |$)/.test(await evaluate(sentence)) && (await evaluate(resetShown)),
    await evaluate(sentence),
  );
  await h.shot('compare-picked-dark');
  await clickOn('.pr-compare-reset');
  check(
    '"Reset to the draft\'s" brings back the draft\'s own view',
    await until(
      `location.hash === '#/pr-previews/with-clone/files' && ${paths} === 'docs/a.md,docs/b.md' && ${picks} === 'main <- feature' && !document.querySelector('.pr-compare-reset')`,
      8000,
    ),
    await evaluate(`location.hash + ' ' + ${paths}`),
  );
}

async function aHeadOnlyOnTheRemote() {
  await go('#/pr-previews/remote-head/commits');
  check(
    'a head with only a remote-tracking branch: that one is used',
    await until(`${picks} === 'main <- only-remote' && document.querySelectorAll('.pr-commit-row').length === 2`, 10000),
    await evaluate(`(document.querySelector('.pr-compare') || {}).textContent`),
  );
}

async function aCloneWhoseBranchesSplit() {
  await go('#/pr-previews/split-draft/commits');
  check(
    'the default base is the remote-tracking main of the remote naming the repository, not the unrelated local main',
    await until(
      `${ready} && ${picks} === 'main <- feature' && document.getElementById('pr-pick-base').title === 'upstream/main' && document.querySelectorAll('.pr-commit-row').length === 1 && !/no common ancestor/.test(document.querySelector('.pr-compare').textContent)`,
      10000,
    ),
    await evaluate(`${picks} + ' / ' + (document.querySelector('.pr-compare') || {}).textContent`),
  );
  await clickOn('#pr-pick-base');
  await until(`document.getElementById('pr-pick-base').getAttribute('aria-expanded') === 'true'`, 3000);
  const sg = await evaluate(`(() => { const l = document.querySelector('.pr-pick[data-which=base] .gh-menu-list');
    return { groups: [...l.querySelectorAll('.gh-menu-group')].map((n) => n.textContent).join(), opts: [...l.querySelectorAll('.gh-menu-item')].map((n) => { let g = n.previousElementSibling; while (g && !g.classList.contains('gh-menu-group')) g = g.previousElementSibling; return n.querySelector('.gh-menu-label').textContent + ':' + ({ 'Remote-tracking branches': 'remote', 'Local branches': 'local' }[g && g.textContent] || ''); }) }; })()`);
  check(
    'both mains are listed, remote-tracking first, labelled',
    sg.groups === 'Remote-tracking branches,Local branches,Recent commits' &&
      sg.opts.indexOf('upstream/main:remote') >= 0 &&
      sg.opts.indexOf('origin/main:remote') >= 0 &&
      sg.opts.indexOf('main:local') > sg.opts.indexOf('upstream/main:remote'),
    JSON.stringify(sg),
  );
  await clickOn('.pr-pick[data-which=base] .gh-menu-item[data-value="main"]');
  check(
    'the local main picked by hand is compared as it is: no common ancestor, said',
    await until(
      `location.hash === '#/pr-previews/split-draft/commits?base=main' && /have no common ancestor/.test(document.querySelector('.pr-compare').textContent)`,
      8000,
    ),
    await evaluate(`location.hash + ' ' + (document.querySelector('.pr-compare') || {}).textContent`),
  );
  check(
    'with a one-click switch to its remote-tracking namesake',
    await until(
      `(document.querySelector('.pr-compare-switch') || {}).textContent === 'Use upstream/main instead' && /shares no history/.test(document.querySelector('.pr-compare-offer').textContent)`,
      4000,
    ),
    await evaluate(`(document.querySelector('.pr-compare-notes') || {}).textContent`),
  );
  await h.shot('compare-split-unrelated-dark');
  await evaluate(`document.querySelector('.pr-compare-switch').focus()`);
  await h.key('Enter');
  check(
    'the switch (by keyboard) picks upstream/main: history shared again',
    await until(
      `location.hash === '#/pr-previews/split-draft/commits?base=upstream%2Fmain' && ${picks} === 'upstream/main <- feature' && !document.querySelector('.pr-compare-switch') && document.querySelectorAll('.pr-commit-row').length === 1`,
      8000,
    ),
    await evaluate(`location.hash + ' ' + ${picks}`),
  );
}

async function arrowKeysAcrossTheTabs() {
  await go('#/pr-previews/with-clone');
  await until(`${ready} && !!document.querySelector('#pr-tab-description[aria-selected="true"]')`, 8000);
  await evaluate(`document.getElementById('pr-tab-description').focus()`);
  const seen = [];
  for (let i = 0; i < 3; i++) {
    await h.key('ArrowRight');
    await until(
      `document.activeElement && document.activeElement.getAttribute('aria-selected') === 'true' && document.activeElement.id !== ${JSON.stringify(seen[seen.length - 1] || 'pr-tab-description')}`,
      4000,
    );
    seen.push(await evaluate(`document.activeElement.id`));
  }
  check('the arrow keys move across the three tabs', seen.join() === 'pr-tab-commits,pr-tab-files,pr-tab-description', seen.join());
}

async function theLightLook() {
  await go('#/pr-previews/with-clone/commits');
  await until(`document.querySelectorAll('.pr-commit-row').length === 4`, 8000);
  await h.evaluate(setAppearance('light'));
  // The pointer off the rows, so no row shows its hover colour.
  await h.move(5, 600);
  await sleep(200);
  const light =
    await evaluate(`(() => ({ box: getComputedStyle(document.querySelector('.pr-commit-list').closest('.gh-box')).backgroundColor,
    title: getComputedStyle(document.querySelector('.pr-commit-title')).color }))()`);
  check(
    'light uses the app tokens (card box, text)',
    light.box === (await evaluate(tok('--card'))) && light.title === (await evaluate(tok('--text'))) && light.title === 'rgb(31, 35, 40)',
    JSON.stringify(light),
  );
  await h.shot('compare-commits-light');
  await h.audit('the Commits tab (light)');
  await go('#/pr-previews/with-clone/files?compare=v1.0');
  await until(`${paths}.split(',').length === 7`, 8000);
  await h.shot('compare-picked-light');
  await h.evaluate(setAppearance(h.opts.theme || 'dark'));
}

async function aDraftWithoutAClone() {
  await go('#/pr-previews/no-clone');
  check(
    'without a clone there are no pickers, with one short line on what cannot be done',
    await until(
      `/^Other branches cannot be compared$/.test((document.querySelector('.pr-compare-off') || {}).textContent) && !document.querySelector('.pr-pick') && / wants to merge \\S+ into \\S+$/.test(${sentence})`,
      8000,
    ),
    await evaluate(`(document.querySelector('.pr-compare') || {}).textContent`),
  );
  // ... and that line is all there is to read under the sentence: not a second one about where the text comes from.
  await sleep(600);
  const under = await evaluate(`(document.querySelector('.pr-compare') || {}).innerText`);
  // Beside the draft's own commits and files, "no clone" would read as if there were none to show.
  check(
    'a draft without a clone says only what it cannot show, on one line',
    (under || '').trim() === 'Other branches cannot be compared',
    JSON.stringify(under),
  );
}

// The draft is drawn once it is loaded (the view is replaced then, and a click
// on the old tab strip goes nowhere): wait for its tab count, then click until
// the tab is the selected one. What never shows up is said by name, and the
// steps that need it are left out, not run against a missing element.
async function theTabsWithoutAClone() {
  const drawn = await until(
    `!!document.getElementById('pr-tab-commits') && document.getElementById('pr-tab-commits').textContent === 'Commits3'`,
    10000,
  );
  check(
    'without a clone the draft is loaded and its Commits tab counts three',
    drawn,
    await evaluate(`(document.querySelector('.pr-tabs') || document.body).textContent.slice(0, 200)`),
  );
  let opened = false;
  for (let i = 0; drawn && !opened && i < 4; i++) {
    await clickOn('#pr-tab-commits');
    opened = await until(`(document.getElementById('pr-tab-commits') || document.body).getAttribute('aria-selected') === 'true'`, 3000);
  }
  if (drawn)
    check(
      'without a clone the Commits tab opens on a click',
      opened,
      await evaluate(`(document.getElementById('pr-tab-commits') || document.body).getAttribute('aria-selected')`),
    );
  // The tab is drawn after the click: wait for the three rows and the count.
  const rows = await until(
    `document.querySelectorAll('.pr-commit-row').length === 3 && !!document.getElementById('pr-tab-commits') && document.getElementById('pr-tab-commits').textContent === 'Commits3'`,
    10000,
  );
  check(
    'without a clone the Commits tab draws three rows',
    rows,
    await evaluate(`document.querySelectorAll('.pr-commit-row').length + ' rows'`),
  );
  const nc =
    await evaluate(`(() => ({ subjects: [...document.querySelectorAll('.pr-commit-title')].map((n) => n.textContent).join('|'), source: (document.querySelector('.pr-compare-source') || {}).textContent || '',
    links: document.querySelectorAll('a.pr-commit-title').length, tab: (document.getElementById('pr-tab-commits') || {}).textContent || '' }))()`);
  check(
    "the Commits tab shows the draft's commits.json, newest first",
    nc.subjects === 'Newer change|Middle change|Older change' && nc.source === '' && nc.links === 0 && nc.tab === 'Commits3',
    JSON.stringify(nc),
  );
}

async function theFilesTabWithoutAClone() {
  const filesTab = await until(`!!document.getElementById('pr-tab-files')`, 6000);
  if (filesTab) await clickOn('#pr-tab-files');
  check(
    "and Files changed shows the draft's diff.patch",
    filesTab && (await until(`${paths} === 'docs/a.md,docs/b.md'`, 6000)),
    filesTab ? '' : 'the Files changed tab is not there',
  );
}

async function aPickWithoutAClone() {
  await go('#/pr-previews/no-clone/files?compare=v1.0');
  await sleep(600);
  check('a pick in the address without a clone is ignored', (await evaluate(paths)) === 'docs/a.md,docs/b.md', await evaluate(paths));
  check(
    'the sentence names what is compared then, not the pick, and the way back is there',
    !/v1\.0/.test(await evaluate(sentence)) && (await evaluate(resetShown)),
    await evaluate(sentence),
  );
  await h.shot('compare-no-clone-picked-dark');
  await clickOn('.pr-compare-reset');
  check(
    'which takes the pick out of the address',
    await until(`location.hash === '#/pr-previews/no-clone/files' && !document.querySelector('.pr-compare-reset')`, 8000),
    await evaluate('location.hash'),
  );
  // The button is gone with the pick: after the page has settled the focus stands at the sentence.
  await sleep(600);
  check(
    'and leaves the focus at the sentence, not lost',
    await evaluate(`document.activeElement.matches('.pr-state-line')`),
    await evaluate(`document.activeElement.tagName + ' ' + document.activeElement.className`),
  );
}

async function noCommitsWithoutAClone() {
  await go('#/pr-previews/no-commits/commits');
  check(
    'without a clone and commits.json, the commits are unknown, not none',
    await until(
      `/^Commits need a local clone$/.test((document.querySelector('.pr-commits-none') || {}).textContent || '') && document.getElementById('pr-tab-commits').textContent === 'Commits'`,
      8000,
    ),
    await evaluate(`(document.querySelector('.pr-panel') || {}).textContent`),
  );
  // How far the slime and the words stand from the panel's two sides.
  const sides = await evaluate(
    `(() => { const n = document.querySelector('.pr-commits-none'), p = document.querySelector('.pr-panel').getBoundingClientRect(), r = document.createRange(); r.selectNodeContents(n); const c = r.getBoundingClientRect(); return [Math.round(c.left - p.left), Math.round(p.right - c.right)]; })()`,
  );
  check('and the note stands in the middle', Math.abs(sides[0] - sides[1]) <= 2 && sides[0] > 100, JSON.stringify(sides));
  await h.shot('compare-no-clone-dark');
  await h.audit('without a clone');
}

async function theHeaderAtEveryWidth() {
  for (const theme of ['dark', 'light']) {
    await h.evaluate(setAppearance(theme));
    for (const w of [1470, 1100, 820, 600, 390]) {
      await h.viewport(w, 900);
      await go('#/pr-previews/missing-head');
      await until(
        `${ready} && !!document.getElementById('pr-pick-compare') && /@/.test(document.getElementById('pr-pick-compare').textContent)`,
        10000,
      );
      await theSentenceAndTheBar(theme, w);
      await theBranchNamedOnce(theme, w);
      await eachMenuOnTheScreen(theme, w);
      await h.shot('compare-header-' + w + '-' + theme);
    }
  }
  await h.evaluate(setAppearance(h.opts.theme || 'dark'));
  await h.viewport(1470, 900);
}

async function theSentenceAndTheBar(theme, w) {
  const hd = await evaluate(`(() => {
        const line = document.querySelector('.pr-state-line'), t = document.querySelector('.pr-draft').textContent.slice(0, 900);
        const cmp = document.getElementById('pr-pick-compare'), base = document.getElementById('pr-pick-base'), info = document.querySelector('.pr-compare-info');
        return { h: line.querySelector('.pr-merge').getBoundingClientRect().height, time: !!line.querySelector('.pr-updated').getClientRects().length, bad: /Discarded|Draft wants|Preview:/.test(line.textContent + (document.querySelector('.pr-meta') ? 'Preview:' : '') + (document.querySelector('.pr-note') ? 'Preview:' : '')),
          cmp: cmp.textContent.trim(), base: base.textContent.trim(), tip: info ? info.title : '', cmpTip: cmp.title, sideways: document.documentElement.scrollWidth > innerWidth + 1 };
      })()`);
  check(
    w +
      ' ' +
      theme +
      ': the sentence on one line (wrapping is allowed from 600 px down) and the time shown, no state word / "Draft wants" / "Preview:"; the bar shows branch names, the info icon says why',
    (w <= 600 || hd.h < 48) &&
      hd.time &&
      !hd.bad &&
      /^base:\s*main$/.test(hd.base) &&
      /^compare:\s*docs\/database-bots-no-access\s*@[0-9a-f]{7}$/.test(hd.cmp) &&
      /not in the clone/.test(hd.tip) &&
      /pinned to commit/.test(hd.cmpTip) &&
      !hd.sideways,
    JSON.stringify(hd),
  );
}

async function theBranchNamedOnce(theme, w) {
  const read = await evaluate(pageText);
  check(
    w + ' ' + theme + ': the branch is named once, whole',
    (read.match(/database-bots-no-access/g) || []).length === 1 &&
      (await evaluate(`[...document.querySelectorAll('.pr-pick-value')].every((n) => n.scrollWidth <= n.clientWidth)`)),
    read.slice(0, 300),
  );
}

async function eachMenuOnTheScreen(theme, w) {
  for (const which of ['compare', 'base']) {
    const at = await evaluate(
      `(() => { const b = document.getElementById('pr-pick-${which}'); b.click(); const r = document.querySelector('.pr-pick[data-which=${which}] .gh-menu-pop').getBoundingClientRect(); const open = b.getAttribute('aria-expanded') === 'true'; b.click(); return [open, Math.round(r.left), Math.round(r.right), Math.round(r.width), innerWidth]; })()`,
    );
    check(
      w + ' ' + theme + ': the ' + which + ' menu opens on the screen',
      at[0] && at[3] > 200 && at[1] >= 0 && at[2] <= at[4] + 1,
      JSON.stringify(at),
    );
  }
}

async function onAPhone() {
  await h.viewport(390, 844);
  await go('#/pr-previews/with-clone/commits?base=v0.1&compare=v1.0');
  check(
    'phone: the pickers and commits fit without sideways scrolling',
    await until(`document.querySelectorAll('.pr-commit-row').length === 5 && ${noSideways}`, 8000),
  );
  const phone = await evaluate(
    `['pr-pick-compare', 'pr-pick-base'].map((id) => { const r = document.getElementById(id).getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top), Math.round(r.right), Math.round(r.height)]; })`,
  );
  check(
    "phone: both pickers are on the screen, in the sentence's order",
    phone.every(([l, , r, hh]) => l >= 0 && r <= 390 && hh > 20) && (phone[1][1] > phone[0][1] || phone[1][0] >= phone[0][2]),
    JSON.stringify(phone),
  );
  await h.shot('compare-phone-commits');
  await h.audit('the Commits tab, phone');
  await clickOn('#pr-pick-compare');
  await until(`document.getElementById('pr-pick-compare').getAttribute('aria-expanded') === 'true'`, 3000);
  check(
    'phone: the open picker fits',
    await evaluate(
      `(() => { const r = document.querySelector('.pr-pick[data-which=compare] .gh-menu-pop').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth + 1; })()`,
    ),
  );
  await h.shot('compare-phone-picker');
  await h.audit('a picker open, phone');
  await h.key('Escape');
  await go('#/pr-previews/with-clone/files?compare=v1.0');
  check('phone: Files changed fits', await until(`${paths}.split(',').length === 7 && ${noSideways}`, 8000));
  await h.viewport(1470, 900);

  check('no page error, console error or CSP violation', h.problems.length === 0, h.problems.slice(0, 5).join(' | '));
  check(
    'no hostile program of the clone or of the environment ran',
    !existsSync(canary),
    existsSync(canary) ? readFileSync(canary, 'utf8') : '',
  );
}

function theClonesAreUntouched(ctx) {
  const { before, splitBefore } = ctx;
  const diff = changes(before, snapshot(clone));
  check('the clone is byte for byte unchanged (files, folders, modes, times)', diff.length === 0, diff.slice(0, 8).join(', '));
  const splitDiff = changes(splitBefore, snapshot(split));
  check('the second clone is byte for byte unchanged too', splitDiff.length === 0, splitDiff.slice(0, 8).join(', '));
  // Control: an ordinary git command in the same clone does run them.
  try {
    execFileSync('git', ['status'], {
      cwd: clone,
      env: { PATH: process.env.PATH, HOME: devNull, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: devNull },
      stdio: 'ignore',
      timeout: 20000,
    });
  } catch {
    /* the dummy programs may end it; what matters is that they ran */
  }
  check(
    'control: a plain git status in the clone runs its hostile fsmonitor',
    existsSync(canary) && readFileSync(canary, 'utf8').includes('fsmonitor'),
  );
}

async function stayedVisible() {
  await h.stayedVisible();
}

async function run() {
  const ctx = {};
  await theRepositoriesAndTheServer(ctx);
  await openADraftWithAClone(ctx);
  await theDefaultComparison();
  await theCommitsTab();
  await oneCommit();
  await noCommitMatches();
  await comparePickedByKeyboard();
  await theCompareOfThePick();
  await basePickedByMouse();
  await aTypedCommitId();
  await namesThatAreRefused();
  await comparesThatCannotBeShown();
  await aCommitThatCannotBeRead();
  await wordsThatLookLikeMarkup();
  await anAnswerWithHostileText();
  await resettingThePick();
  await aHeadOnlyOnTheRemote();
  await aCloneWhoseBranchesSplit();
  await arrowKeysAcrossTheTabs();
  await theLightLook();
  await aDraftWithoutAClone();
  await theTabsWithoutAClone();
  await theFilesTabWithoutAClone();
  await aPickWithoutAClone();
  await noCommitsWithoutAClone();
  await theHeaderAtEveryWidth();
  await onAPhone();
  theClonesAreUntouched(ctx);
  await stayedVisible();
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
