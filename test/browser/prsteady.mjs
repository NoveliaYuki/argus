#!/usr/bin/env node
// Headless browser check of how the PR previews hold up while they are read:
// what the bar and the rows say, a draft that changes under the reader, a
// server that goes away and comes back, narrow lines, long files and the end
// of the file tree.
//
//   node test/browser/prsteady.mjs [--out DIR] [--chrome PATH] [--theme light|dark]
//
// Writes invented drafts and a small local clone into a temporary folder,
// starts the program on a free 127.0.0.1 port and drives Chrome headless.
// Needs Node 22+, Chrome and git; no packages.

import { mkdirSync, readFileSync, rmSync, writeFileSync, renameSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { devNull } from 'node:os';
import path from 'node:path';
import { Harness, sleep } from './lib/harness.mjs';

let h;
const check = (name, ok, detail) => h.check(name, ok, detail);
const evaluate = (expr) => h.evaluate(expr);
const until = (expr, ms = 10000) => h.until(expr, ms);

const iso = (agoMs) => new Date(Date.now() - agoMs).toISOString().replace(/\.\d+Z$/, 'Z');
const LONG_BRANCH = 'topic/a-branch-name-that-goes-on-for-a-very-long-time-so-that-it-cannot-fit';

let drafts, clone, bin, args, server;

function git(...args) {
  return execFileSync(
    'git',
    ['-c', 'user.name=Example Author', '-c', 'user.email=author@example.com', '-c', 'commit.gpgsign=false', ...args],
    { cwd: clone, env: { PATH: process.env.PATH, HOME: devNull, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: devNull }, encoding: 'utf8' },
  ).trim();
}

function makeClone() {
  mkdirSync(clone, { recursive: true });
  git('init', '-q', '-b', 'main');
  writeFileSync(path.join(clone, 'a.txt'), 'one\n');
  git('add', '.');
  git('commit', '-q', '-m', 'First page');
  git('checkout', '-q', '-b', 'feature');
  writeFileSync(path.join(clone, 'a.txt'), 'two\n');
  git('commit', '-q', '-a', '-m', 'Change the page');
  git('branch', LONG_BRANCH);
  git('checkout', '-q', '-b', 'many', 'main');
  for (let i = 1; i <= 30; i++) commit(i);
}

const commit = (i) => git('commit', '-q', '--allow-empty', '-m', 'Step ' + i, '-m', 'What step ' + i + ' does.');

const longFile =
  'diff --git a/docs/long.md b/docs/long.md\nnew file mode 100644\n--- /dev/null\n+++ b/docs/long.md\n@@ -0,0 +1,200 @@\n' +
  Array.from({ length: 200 }, (_, i) => '+Line ' + (i + 1) + ' of an invented file.\n').join('');

const paragraphs = Array.from(
  { length: 40 },
  (_, i) => 'Paragraph ' + (i + 1) + ': ' + 'an invented sentence that fills the line. '.repeat(4),
).join('\n\n');

function writeDraft(id, meta, body = 'An invented change.\n', diff = longFile) {
  const tmp = path.join(drafts, '.' + id + '.tmp');
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { recursive: true });
  writeFileSync(path.join(tmp, 'body.md'), body);
  writeFileSync(path.join(tmp, 'diff.patch'), diff);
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
          commit: 'abc1234def5678abc1234def5678abc1234def56',
          state: 'ready',
          created: iso(5 * 3600e3),
          updated: iso(3600e3),
        },
        meta,
      ),
    ),
  );
  // File by file into its folder: a draft that changes is never gone meanwhile.
  mkdirSync(path.join(drafts, id), { recursive: true });
  for (const name of ['body.md', 'diff.patch', 'draft.json']) renameSync(path.join(tmp, name), path.join(drafts, id, name));
  rmSync(tmp, { recursive: true });
}

const go = (hash) => evaluate(`location.hash = ${JSON.stringify(hash)}`);
const barCount = `document.querySelector('#topbar [data-page="pr-previews"] .section-extra').textContent`;
const drawn = `!!document.querySelector('.pr-tabs') && !document.querySelector('.pr-loading')`;

// (A table row with no cell, as a description may hold one.)
const EMPTY_ROW = '<table><tr></tr></table>\n\n';

// What the bar and the rows say.

async function words() {
  await go('#/pr-previews');
  await until(`document.querySelectorAll('.pr-row').length === 5`, 15000);
  const row = await evaluate(`document.querySelector('.pr-row-bad .gh-row-meta').textContent`);
  check('an unreadable draft reads "updated … ago": when it was made is not known', /·\supdated\s\d+[smhd]\sago$/.test(row), row);
  const onList = await evaluate(barCount);
  await go('#/pr-previews/reading');
  await until(drawn);
  const onDraft = await evaluate(barCount);
  const side = await evaluate(`[...document.querySelectorAll('.pr-sidebar .gh-section-label')].map((n) => n.textContent).join()`);
  check('the side panel does not say again when the draft was made and changed', side === 'Repository,Commit,Pull request', side);
  await h.shot('side-panel');
  await go('#/pr-previews/reading/commits');
  await until(`!!document.querySelector('.pr-commit-row')`);
  await h.shot('commits');
  const commits = await evaluate(`document.querySelector('.pr-commits').textContent`);
  check('the commits have no sentence that explains them', !/From the|does not have/.test(commits), commits.slice(0, 200));
  const places = `JSON.stringify([...document.querySelector('.pr-commit-side').querySelectorAll('.pr-commit-sha, .pr-copy-wrap, .pr-copy, .pr-commit-browse')].map((n) => { const r = n.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.width)]; }))`;
  const before = await evaluate(places);
  await evaluate(`document.querySelector('.pr-commit-row .pr-copy').click()`);
  await until(`!!document.querySelector('.pr-copy[data-copied]')`);
  const after = await evaluate(places);
  await h.shot('commit-copied');
  const told = await evaluate(
    `(() => { const b = document.querySelector('.pr-copy[data-copied]'); const s = b.parentElement.querySelector('.pr-copied'); return [b.getAttribute('data-tip'), s.textContent, s.getBoundingClientRect().width <= 1]; })()`,
  );
  check(
    'a copy is told by the icon and the tooltip and nothing moves',
    before === after && /^Cop(ied|y not possible here)$/.test(told[0]) && told[1] === told[0] && told[2],
    JSON.stringify([before, after, told]),
  );
  check(
    'the copy button comes back',
    await until(
      `!document.querySelector('.pr-copy[data-copied]') && document.querySelector('.pr-commit-row .pr-copy').getAttribute('data-tip') === 'Copy the full commit id'`,
      4000,
    ),
  );
  await go('#/pr-previews/no-such-draft');
  await until(`/This draft is gone/.test(document.querySelector('.pr-view').textContent)`);
  check(
    "the count of waiting drafts stands in the list's bar only",
    onList === '2 waiting' && onDraft === '' && (await evaluate(barCount)) === '',
    JSON.stringify([onList, onDraft]),
  );
  await go('#/pr-previews');
}

// Diagrams take the app's colours.

async function diagrams(frames) {
  await go('#/pr-previews/diagram');
  await until(`!!document.querySelector('.gh-mermaid[data-gh-state="drawn"]')`, 30000);
  // The colour a token stands for, as three numbers.
  const want =
    await evaluate(`(() => { const p = document.createElement('span'); p.style.color = 'var(--muted)'; document.body.append(p); const v = getComputedStyle(p).color; p.remove();
    const n = v.match(/[\\d.]+/g).slice(0, 3).map(Number); return v.startsWith('color(') ? n.map((x) => Math.round(x * 255)) : n; })()`);
  let drawnLine = '';
  for (let i = 0; i < 100 && !drawnLine; i++) {
    for (const session of frames) {
      const r = await h.cdp
        .send(
          'Runtime.evaluate',
          {
            expression: `(() => { const p = document.querySelector('#diagram svg .flowchart-link'); return p ? getComputedStyle(p).stroke : ''; })()`,
            returnByValue: true,
          },
          session,
        )
        .catch(() => null);
      if (r && r.result && r.result.value) drawnLine = r.result.value;
    }
    if (!drawnLine) await sleep(100);
  }
  const got = (drawnLine.match(/[\d.]+/g) || []).map(Number);
  check(
    "a diagram's arrows are drawn in the app's own colour",
    got.length >= 3 && want.every((x, i) => Math.abs(x - got[i]) <= 1),
    JSON.stringify([want, drawnLine]),
  );
}

// A long file keeps its name.

async function longRead() {
  const at = () =>
    evaluate(`(() => { const bar = document.querySelector('.pr-files-bar').getBoundingClientRect(), head = document.querySelector('.pr-file-head'), r = head.getBoundingClientRect();
    return { off: Math.round(r.top - bar.bottom), seen: head.contains(document.elementFromPoint(r.left + 60, r.top + r.height / 2)), name: head.querySelector('.pr-path').textContent, box: Math.round(head.parentElement.getBoundingClientRect().top - bar.bottom) }; })()`);
  for (const [w, height] of [
    [1440, 900],
    [1100, 720],
    [412, 915],
  ]) {
    await h.viewport(w, height);
    await go('#/pr-previews/reading/files');
    await until(`!!document.querySelector('.pr-file .pr-diff')`);
    await sleep(200);
    await evaluate(`document.querySelector('#section-pr-previews .section-body').scrollTop = 1800`);
    await sleep(200);
    const got = await at();
    check(
      w + ' wide: deep in a long file its head stays under the toolbar',
      got.box < -500 && Math.abs(got.off) <= 1 && got.seen && got.name === 'docs/long.md',
      JSON.stringify(got),
    );
    await h.shot('long-file-' + w);
  }
  await evaluate(`document.querySelector('.pr-file .pr-caret').click()`);
  await sleep(200);
  const shut = await at();
  check('closing the file from that head keeps it in view', shut.off >= 0 && shut.off < 40 && shut.seen, JSON.stringify(shut));
  await h.viewport(1440, 900);
}

async function rows() {
  for (const w of [1440, 760, 412]) {
    await h.viewport(w, 900);
    await go('#/pr-previews');
    await until(`!!document.querySelector('.pr-row[data-id="long-branch"] .pr-branch')`);
    await sleep(200);
    // How far each row's pill text sits from the text of the line it is on.
    const off = await evaluate(`[...document.querySelectorAll('.pr-row:not(.pr-row-bad)')].map((r) => {
      const box = (n) => { const g = document.createRange(); g.selectNodeContents(n); return g.getClientRects()[0]; };
      const repo = r.querySelector('.pr-repo'), meta = repo.parentElement, pill = r.querySelector('.pr-branch');
      // The text before the pills: the separator after the author.
      const last = box(meta.querySelector('.pr-meta-dot')), p = box(pill);
      return Math.abs(last.top - p.top) < 12 ? Math.round((p.top + p.bottom - last.top - last.bottom) / 2 * 10) / 10 : null;
    }).filter((x) => x !== null)`);
    if (w === 1440)
      check(
        'the branch pills of a row stand on the line of its text',
        off.length >= 2 && off.every((x) => Math.abs(x) <= 2),
        JSON.stringify(off),
      );
    // Each row: do the branches start a line of their own, and is the dot shown?
    const dots = await evaluate(`[...document.querySelectorAll('.pr-row:not(.pr-row-bad)')].map((r) => {
      const d = r.querySelector('.pr-meta-dot').getBoundingClientRect(), b = r.querySelector('.pr-branches').getBoundingClientRect();
      return [b.top + b.height / 2 > d.bottom, getComputedStyle(r.querySelector('.pr-meta-dot')).visibility !== 'hidden'];
    })`);
    if (w !== 760)
      check(
        w + ' wide: no line of a row ends on the dot before its branches',
        dots.every(([wrapped, seen]) => wrapped !== seen) && dots.some(([wrapped]) => wrapped) === (w === 412),
        JSON.stringify(dots),
      );
    await h.shot('list-' + w);
  }
  await h.viewport(1440, 900);
}

async function narrow() {
  const bad = [];
  let own = 0;
  for (const w of [1440, 1100, 760, 412]) {
    await h.viewport(w, 900);
    // No line of a row starts with a separator, and the arrow shares its
    // line with both names.
    await go('#/pr-previews');
    await until(`!!document.querySelector('.pr-row[data-id="long-branch"] .pr-branch')`);
    await sleep(200);
    const rowsBad = await evaluate(`(() => { const out = [];
      for (const meta of document.querySelectorAll('.pr-row .gh-row-meta')) {
        const walk = document.createTreeWalker(meta, NodeFilter.SHOW_TEXT);
        let last = null, node;
        while ((node = walk.nextNode())) for (let i = 0; i < node.length; i++) {
          const g = document.createRange(); g.setStart(node, i); g.setEnd(node, i + 1);
          const r = g.getClientRects()[0];
          if (!r || !r.width) continue;
          if (node.data[i] === '·' && last && r.top > last.top + 8) out.push('dot starts a line');
          last = r;
        }
        const pair = meta.querySelector('.pr-branches');
        if (pair) { const mid = [...pair.children].map((n) => { const r = n.getBoundingClientRect(); return (r.top + r.bottom) / 2; }); if (Math.max(...mid) - Math.min(...mid) > 6) out.push('the branches are on two lines'); }
      }
      return out; })()`);
    bad.push(...rowsBad.map((x) => w + ' ' + x));
    // The sentence of a draft, with and without the way back beside it.
    for (const id of ['long-branch', 'reading', 'reading?base=main&compare=feature']) {
      await go('#/pr-previews/' + id);
      await until(
        `!!document.querySelector('.pr-pick') && !!document.querySelector('.pr-updated') && !!document.querySelector('.pr-source-name')`,
        8000,
      );
      await sleep(200);
      const line =
        await evaluate(`(() => { const u = document.querySelector('.pr-updated'), m = document.querySelector('.pr-merge'), dot = u.querySelector('.pr-updated-dot');
        const mid = (n) => { const r = n.getBoundingClientRect(); return (r.top + r.bottom) / 2; };
        const into = document.querySelector('.pr-into');
        const base = document.querySelector('#pr-pick-base .pr-pick-value');
        return { cut: base.scrollWidth > base.clientWidth || base.clientWidth < 20, own: u.getBoundingClientRect().top >= m.getBoundingClientRect().bottom - 1, dot: dot.getClientRects().length > 0, apart: Math.abs(mid(into.firstChild.nodeType === 3 ? into : into.firstChild) - mid(into.lastChild)) > 6, sideways: document.documentElement.scrollWidth > innerWidth + 1 }; })()`);
      if (line.own) own++;
      if (line.own === line.dot || line.apart || line.sideways || line.cut) bad.push(w + ' ' + id + ' ' + JSON.stringify(line));
      await h.shot('head-' + w + '-' + id.replace(/\W+/g, '-'));
    }
  }
  check(
    'narrow lines: no separator starts one, the dot goes when "updated" has its own, "into" and the arrow keep their names, a long head is cut before the base',
    bad.length === 0 && own > 0,
    JSON.stringify([own, bad]),
  );
  await h.viewport(1440, 900);
}

// The line of the unreadable draft, at every width: where "updated … ago" goes
// to the next line no dot is left at the end of the one before, and it goes whole.
async function unreadableLine() {
  await go('#/pr-previews');
  await until(`!!document.querySelector('.pr-row-bad')`);
  const bad = [];
  let wrapped = 0;
  for (let w = 900; w >= 360; w -= 6) {
    await h.viewport(w, 900);
    await sleep(80);
    const line =
      await evaluate(`(() => { const walk = document.createTreeWalker(document.querySelector('.pr-row-bad .gh-row-meta'), NodeFilter.SHOW_TEXT);
      const chars = []; let node;
      while ((node = walk.nextNode())) for (let i = 0; i < node.length; i++) {
        const g = document.createRange(); g.setStart(node, i); g.setEnd(node, i + 1);
        const r = g.getClientRects()[0];
        if (r && r.width && node.data[i].trim()) chars.push({ c: node.data[i], top: r.top, seen: getComputedStyle(node.parentElement).visibility !== 'hidden' });
      }
      const next = (a, b) => b.top > a.top + 8;
      const last = chars.map((x) => x.c).lastIndexOf('·'), rest = chars.slice(last + 1);
      return { wraps: next(chars[last], rest[0]), ends: next(chars[last], rest[0]) && chars[last].seen, broken: next(rest[0], rest[rest.length - 1]), lost: !next(chars[last], rest[0]) && !chars[last].seen }; })()`);
    if (line.wraps) wrapped++;
    if (line.ends || line.broken || line.lost) bad.push(w + ' ' + JSON.stringify(line));
    if (w === 756) await h.shot('unreadable-756');
  }
  check(
    "the unreadable draft's line never ends on a dot, at any width",
    bad.length === 0 && wrapped > 0,
    JSON.stringify([wrapped, bad.slice(0, 4)]),
  );
  await h.viewport(1440, 900);
}

// A failure is said once, a lost server not at all.

// How often the draft's page says each of these.
const times = (re) => evaluate(`(document.querySelector('.pr-view').innerText.match(${re}) || []).length`);

// Answers the reads of the clone with this status until mended.
const refuse = (status) =>
  evaluate(`(() => { window.__fetch = window.__fetch || window.fetch;
  window.fetch = (u, o) => /\\/(refs|compare|source|commit)(\\/|\\?|$)/.test(String(u)) ? Promise.resolve(new Response('', { status: ${status}, statusText: 'Invented' })) : window.__fetch(u, o); })()`);
const mend = () => evaluate(`window.fetch = window.__fetch || window.fetch`);

async function saidOnce() {
  // A name the clone does not have, on every tab.
  await go('#/pr-previews/long-branch');
  await until(drawn);
  const seen = [];
  for (const tab of ['', '/commits', '/files']) {
    await go('#/pr-previews/reading' + tab + '?compare=nowhere');
    await until(`/no branch, tag or commit/.test(document.querySelector('.pr-view').innerText) && ${drawn}`);
    await sleep(300);
    seen.push(await times('/no branch, tag or commit/g'));
  }
  check('a name the clone does not have is said once on each tab', seen.join() === '1,1,1', seen.join());
  // The clone cannot be asked: a lost server is the bar's to say, else the page says it once.
  const counts = [];
  for (const status of [502, 500]) {
    await go('#/pr-previews/long-branch');
    await until(drawn);
    await refuse(status);
    await go('#/pr-previews/reading/commits');
    await until(`!!document.querySelector('.pr-lost, .pr-compare-problem') && !document.querySelector('.pr-loading')`);
    await sleep(300);
    counts.push(await times('/could not be loaded/g'));
    await h.shot('failed-' + status);
    await mend();
  }
  check('a lost server is not said in the page, another failure once', counts.join() === '0,1', counts.join());
}

// The server goes away and comes back.

async function awayAndBack() {
  const stop = () => h.stopChild(server.child);
  const start = async () => {
    server = await h.serve(bin, args, server.port);
  };
  // Another draft first: opening "reading" then asks its clone afresh.
  await go('#/pr-previews/long-branch');
  await until(drawn);
  await go('#/pr-previews/reading/commits');
  await until(`!!document.querySelector('a.pr-commit-title')`);
  await sleep(300);
  await stop();
  await evaluate(`document.querySelector('a.pr-commit-title').click()`);
  const emptied = await until(`!!document.querySelector('.pr-commit-page .pr-lost')`);
  const words = await times('/could not be loaded/g');
  await start();
  check(
    'a commit asked for while the server was away comes when it is back',
    emptied && words === 0 && (await until(`!!document.querySelector('.pr-commit-card')`, 20000)),
    JSON.stringify([emptied, words]),
  );

  // It comes back refusing: the emptied page says so, the bar no longer "lost".
  await go('#/pr-previews/reading/commits?compare=many');
  await until(`document.querySelectorAll('a.pr-commit-title').length === 30`);
  await sleep(300);
  await stop();
  await evaluate(`document.querySelector('a.pr-commit-title').click()`);
  await until(`!!document.querySelector('.pr-commit-page .pr-lost')`);
  await refuse(500);
  await start();
  const told = await until(
    `/could not be loaded/.test((document.querySelector('.pr-commit-page .is-lost') || {}).textContent || '')`,
    20000,
  );
  const bar = await evaluate(`import('/app/status.js').then((m) => m.readFailures('pr-previews'))`);
  check(
    'a retry that fails another way is drawn, and the bar tells the last answer',
    told && bar.length === 0,
    JSON.stringify([told, bar]),
  );
  await mend();

  await stop();
  await go('#/pr-previews/unread');
  // (The same look stands before the read has failed: judged once it has.)
  await until(`import('/app/status.js').then((m) => m.readFailures('pr-previews').length > 0)`);
  await until(`document.getElementById('live-text').textContent === 'Disconnected'`, 20000);
  await sleep(300);
  // (The page's own way back is not shown: the bar has one.)
  const said = await evaluate(
    `JSON.stringify([document.querySelector('.pr-view').innerText.trim(), !!document.querySelector('#topbar [data-page="pr-previews"] .page-back')?.getClientRects().length])`,
  );
  await h.shot('unread-away');
  await start();
  check(
    'a draft never read, opened while the server is away, shows its loading look and the way back',
    said === '["Loading the draft…",true]',
    said,
  );
  check(
    'a draft opened while the server was away is shown when it is back, by itself',
    await until(`!!document.querySelector('.pr-tabs') && !/cannot be shown/.test(document.querySelector('.pr-view').innerText)`, 20000),
    await evaluate(`document.querySelector('.pr-view').innerText.slice(0, 200)`),
  );
}

// A draft that changes while it is read.

async function changes() {
  const para = `[...document.querySelectorAll('.markdown-body p')].find((p) => p.textContent.startsWith('Paragraph 12:'))`;
  const at = () =>
    evaluate(
      `(() => { const p = ${para}; return { y: Math.round(p.getBoundingClientRect().top), sel: String(getSelection()).slice(0, 13), added: document.querySelector('.markdown-body').textContent.includes('Added above') }; })()`,
    );
  const above = (n) =>
    '## Summary\n\n' +
    Array.from({ length: n }, (_, i) => 'Added above, ' + (i + 1) + '.').join('\n\n') +
    '\n\n```mermaid\nflowchart TD\n  A --> B --> C --> D --> E\n```\n\n' +
    EMPTY_ROW +
    paragraphs +
    '\n';
  await go('#/pr-previews/long-branch');
  await until(drawn);
  await go('#/pr-previews/reading');
  await until(`!!document.querySelector('.pr-source-name') && !!(${para})`);
  await evaluate(
    `(() => { const p = ${para}; p.scrollIntoView({ block: 'center' }); const r = document.createRange(); r.selectNodeContents(p); getSelection().removeAllRanges(); getSelection().addRange(r); })()`,
  );
  await sleep(300);
  const before = await at();
  const old = await version();
  writeDraft('reading', { title: 'feat: a draft that is read' }, above(3));
  for (let i = 0; i < 60 && (await version()) === old; i++) await sleep(200);
  await sleep(1500);
  const held = await at();
  check(
    'a draft that changes leaves text that is selected',
    held.sel === before.sel && held.sel.startsWith('Paragraph 12') && !held.added && held.y === before.y,
    JSON.stringify([before, held]),
  );
  await evaluate(`getSelection().removeAllRanges()`);
  const came = await until(`document.querySelector('.markdown-body').textContent.includes('Added above')`, 5000);
  await until(`!!document.querySelector('.gh-mermaid[data-gh-state="drawn"]') && !!document.querySelector('.pr-source-name')`, 15000);
  await sleep(800);
  const after = await at();
  check(
    'once it is let go the new text comes, and the block being read stays where it was',
    came && Math.abs(after.y - before.y) <= 2,
    JSON.stringify([before, after]),
  );
  // With nothing selected it comes at once, and the place is kept too.
  writeDraft('reading', { title: 'feat: a draft that is read' }, above(6));
  await until(`document.querySelector('.markdown-body').textContent.includes('Added above, 6.')`, 12000);
  await sleep(2000);
  const again = await at();
  check('a change above the block being read does not move it', Math.abs(again.y - after.y) <= 2, JSON.stringify([after, again]));
}

// What the reader opened, and the place in it.

const series = (n, f) => Array.from({ length: n }, (_, i) => f(i + 1));
const added = (name, lines) =>
  `diff --git a/${name} b/${name}\nnew file mode 100644\n--- /dev/null\n+++ b/${name}\n@@ -0,0 +1,${lines.length} @@\n` +
  lines.map((l) => '+' + l + '\n').join('');
const threeFiles = (above, inside) =>
  added('docs/long.md', [
    ...series(above, (i) => 'Added to the long file, ' + i + '.'),
    ...series(200, (i) => 'Line ' + i + ' of an invented file.'),
  ]) +
  added('docs/large.md', [
    ...series(inside, (i) => 'Added to the large file, ' + i + '.'),
    ...series(500, (i) => 'Row ' + i + ' of a large file.'),
  ]) +
  added('docs/small.md', ['Small.']);
const folded = (above, changed, summary = 'More of it') =>
  series(above, (i) => 'Added on top, ' + i + '.').join('\n\n') +
  '\n\n<table><tr></tr></table>\n\n<details>\n<summary>' +
  summary +
  '</summary>\n\n' +
  series(30, (i) => 'Inside ' + i + (i === 2 ? changed : '') + ': ' + 'an invented sentence that fills the line. '.repeat(3)).join('\n\n') +
  '\n\n</details>\n\n' +
  paragraphs +
  '\n';

const version = () =>
  evaluate(
    `new Promise((done) => { const es = new EventSource('/api/prdrafts/stream'); es.addEventListener('drafts', (e) => { es.close(); done(JSON.parse(e.data).drafts.find((d) => d.id === 'reading').version); }); })`,
  );

// Writes the draft anew and waits until the page has had time to take it.
async function rewrite(title, body, diff) {
  const old = await version();
  writeDraft('reading', { title }, body, diff);
  for (let i = 0; i < 60 && (await version()) === old; i++) await sleep(200);
  await sleep(1500);
}

// (A wheel event ends the holding of an earlier place.)
const centre = async (find) => {
  await evaluate(`(() => { window.dispatchEvent(new Event('wheel')); (${find}).scrollIntoView({ block: 'center' }); })()`);
  await sleep(300);
};
const click = async (find) => {
  await evaluate(`(() => { window.dispatchEvent(new Event('wheel')); (${find}).click(); })()`);
  await sleep(300);
};
const top = (find) =>
  evaluate(`(() => { const n = ${find}; return n && n.checkVisibility() ? Math.round(n.getBoundingClientRect().top) : null; })()`);
const near = (a, b) => a !== null && b !== null && Math.abs(a - b) <= 2;
const has = (text) => evaluate(`document.querySelector('.pr-panel').textContent.includes(${JSON.stringify(text)})`);

function theReadingHelpers(ctx) {
  const fileOf = (name) => `document.querySelector('.pr-file[aria-label="docs/${name}"]')`;
  const rowOf = (name, text) =>
    `[...(${fileOf(name)}).querySelectorAll('tr.pr-line')].find((r) => r.lastElementChild.textContent === ${JSON.stringify('+' + text)})`;
  const state = () =>
    evaluate(
      `['large', 'small'].map((n) => document.querySelector('.pr-file[aria-label="docs/' + n + '.md"] .pr-caret').getAttribute('aria-expanded')).join()`,
    );
  Object.assign(ctx, { fileOf, rowOf, state });
}

async function aRowOnFilesChanged(ctx) {
  const { rowOf } = ctx;
  await go('#/pr-previews/long-branch');
  await until(drawn);
  await rewrite('feat: a draft that is read', folded(0, ''), threeFiles(0, 0));
  await go('#/pr-previews/reading/files');
  await until(`!!document.querySelector('.pr-file[aria-label="docs/small.md"]')`);
  const long = rowOf('long.md', 'Line 120 of an invented file.');
  await centre(long);
  ctx.was = await top(long);
  await rewrite('feat: a draft that is read', folded(0, ''), threeFiles(3, 0));
  ctx.is = await top(long);
  check(
    'a row on Files changed stays where it was',
    (await has('Added to the long file, 3.')) && near(ctx.was, ctx.is),
    JSON.stringify([ctx.was, ctx.is]),
  );
}

async function largeFiles(ctx) {
  const { fileOf, rowOf, state } = ctx;
  await click(`${fileOf('large.md')}.querySelector('.pr-load')`);
  await click(`${fileOf('small.md')}.querySelector('.pr-caret')`);
  const row = rowOf('large.md', 'Row 300 of a large file.');
  await centre(row);
  ctx.was = await top(row);
  await rewrite('feat: a draft that is read', folded(0, ''), threeFiles(7, 0));
  ctx.is = await top(row);
  check(
    'a large file that was opened and a file that was closed stay so',
    (await has('Added to the long file, 7.')) && (await state()) === 'true,false' && near(ctx.was, ctx.is),
    JSON.stringify([await state(), ctx.was, ctx.is]),
  );
  await rewrite('feat: a draft that is read', folded(0, ''), threeFiles(7, 4));
  ctx.is = await top(row);
  await h.shot('large-file-kept');
  check(
    'a row inside a large opened file stays where it was',
    (await has('Added to the large file, 4.')) && (await state()) === 'true,false' && near(ctx.was, ctx.is),
    JSON.stringify([await state(), ctx.was, ctx.is]),
  );
  Object.assign(ctx, { row });
}

async function theFilesElement() {
  await evaluate(`window.__files = document.querySelector('.pr-files')`);
  await rewrite('feat: a draft with a new title', folded(0, ''), threeFiles(7, 4));
  check(
    'a change that leaves the files alone does not draw them again',
    await evaluate(
      `window.__files.isConnected && document.querySelector('.pr-title').textContent === 'feat: a draft with a new title' && document.querySelector('#topbar').textContent.includes('feat: a draft with a new title')`,
    ),
  );
}

async function aPressWhileItChanges(ctx) {
  const { rowOf, row } = ctx;
  await evaluate(
    `(() => { const r = document.createRange(); r.selectNodeContents((${row}).lastElementChild); getSelection().removeAllRanges(); getSelection().addRange(r); })()`,
  );
  await rewrite('feat: a draft that is read', folded(0, ''), threeFiles(9, 4));
  const held = !(await has('Added to the long file, 9.')) && /Row 300/.test(await evaluate(`String(getSelection())`));
  const next = await evaluate(
    `(() => { const r = (${rowOf('large.md', 'Row 303 of a large file.')}).lastElementChild.getBoundingClientRect(); return [r.left + 80, r.top + r.height / 2]; })()`,
  );
  await h.mouse('mousePressed', next[0], next[1]);
  await sleep(500);
  const pressed = !(await has('Added to the long file, 9.')) && (await evaluate(`getSelection().isCollapsed`));
  ctx.was = await top(row);
  await h.mouse('mouseReleased', next[0], next[1]);
  const came = await until(`document.querySelector('.pr-panel').textContent.includes('Added to the long file, 9.')`, 5000);
  await sleep(500);
  ctx.is = await top(row);
  check(
    'a selected row holds the new text, a held button too, and the release brings it in place',
    held && pressed && came && near(ctx.was, ctx.is),
    JSON.stringify([held, pressed, came, ctx.was, ctx.is]),
  );
}

async function theListOfCommits(ctx) {
  const step = `[...document.querySelectorAll('.pr-commit-row')].find((r) => r.querySelector('.pr-commit-title').textContent === 'Step 12')`;
  await go('#/pr-previews/reading/commits?compare=many');
  await until(`document.querySelectorAll('.pr-commit-row').length === 30`);
  await click(`(${step}).querySelector('.pr-commit-more')`);
  await centre(step);
  ctx.was = await top(step);
  commit(31);
  await rewrite('feat: a draft with one more step', folded(0, ''), threeFiles(9, 4));
  await until(`document.querySelectorAll('.pr-commit-row').length === 31`, 8000);
  await sleep(500);
  ctx.is = await top(step);
  const open = await evaluate(`(${step}).querySelector('.pr-commit-body').hidden === false`);
  await h.shot('commits-kept');
  check(
    'the list of commits keeps the row being read and the message opened',
    open && near(ctx.was, ctx.is),
    JSON.stringify([open, ctx.was, ctx.is]),
  );
}

async function aFoldedSection(ctx) {
  const inside = `[...document.querySelectorAll('.markdown-body details p')].find((p) => p.textContent.startsWith('Inside 20:'))`;
  const unfolded = () => evaluate(`document.querySelector('.markdown-body details').open`);
  await go('#/pr-previews/reading');
  await until(`!!document.querySelector('.markdown-body details') && !!document.querySelector('.pr-source-name')`);
  check(
    'an empty table row is in the description',
    await evaluate(`[...document.querySelectorAll('.markdown-body tr')].some((r) => !r.firstElementChild)`),
  );
  await click(`document.querySelector('.markdown-body summary')`);
  await centre(inside);
  ctx.was = await top(inside);
  await evaluate(`window.__fold = document.querySelector('.markdown-body details')`);
  await rewrite('feat: a draft that is read', folded(3, ''), threeFiles(9, 4));
  ctx.is = await top(inside);
  check(
    'inside opened details: a change above keeps them open, untouched, and the place',
    (await has('Added on top, 3.')) && (await unfolded()) && (await evaluate(`window.__fold.isConnected`)) && near(ctx.was, ctx.is),
    JSON.stringify([await unfolded(), ctx.was, ctx.is]),
  );
  await rewrite('feat: a draft that is read', folded(3, ' changed'), threeFiles(9, 4));
  ctx.is = await top(inside);
  await h.shot('details-kept');
  check(
    'inside opened details: a change in them keeps them open and the place',
    (await has('Inside 2 changed')) && (await unfolded()) && near(ctx.was, ctx.is),
    JSON.stringify([await unfolded(), ctx.was, ctx.is]),
  );
  Object.assign(ctx, { inside, unfolded });
}

// Under another summary they are new ones, closed: what was read has no place.
async function underAnotherTitle(ctx) {
  const { inside, unfolded } = ctx;
  const scrolled = `document.querySelector('#section-pr-previews .section-body').scrollTop`;
  await centre(inside);
  ctx.was = await evaluate(scrolled);
  await rewrite('feat: a draft that is read', folded(3, ' changed', 'Yet more of it'), threeFiles(9, 4));
  ctx.is = await evaluate(scrolled);
  check(
    'a block folded away by a change is not scrolled to',
    (await has('Yet more of it')) && !(await unfolded()) && near(ctx.was, ctx.is),
    JSON.stringify([await unfolded(), ctx.was, ctx.is]),
  );
}

async function opened() {
  const ctx = {};
  theReadingHelpers(ctx);
  await aRowOnFilesChanged(ctx);
  await largeFiles(ctx);
  await theFilesElement();
  await aPressWhileItChanges(ctx);
  await theListOfCommits(ctx);
  await aFoldedSection(ctx);
  await underAnotherTitle(ctx);
}

// What did not change is the same element.

// Files of an invented tree, two folders of which have the same name.
const wide = (word) => word + ' wide'.repeat(400);
const folders = (b, more = '', times = 2) =>
  added('docs/wide.md', [wide('A')]) +
  added('docs/wider.md', [wide(b)]) +
  added('src/a.js', ['const a = 1;']) +
  added('src/test/t.js', ['t();']) +
  more +
  added(
    'web/b.js',
    series(times, () => b),
  ) +
  added('web/test/u.js', ['u();']);

function theKeptElements(ctx) {
  const file = (name) => `document.querySelector('.pr-file[aria-label="${name}"]')`;
  const caret = (name) => file(name) + `.querySelector('.pr-caret')`;
  const viewed = (name) => file(name) + `.querySelector('.pr-viewed input')`;
  const entry = (name) => `document.querySelector('.pr-tree-file[data-path="${name}"]')`;
  const dir = (name) => entry(name) + `.closest('ul').closest('li').querySelector('.pr-tree-dir')`;
  const isShut = (name) => entry(name) + `.closest('ul').closest('li').getAttribute('aria-expanded') === 'false'`;
  const filter = `document.querySelector('.pr-tree input')`;
  const type = (text) => h.page('Input.insertText', { text });
  // Writes the draft and waits until its new title, one for each writing, is drawn.
  let writes = 0;
  const write = async (diff) => {
    const title = 'feat: a draft written ' + ++writes + ' times';
    writeDraft('reading', { title }, folded(0, ''), diff);
    await until(`document.querySelector('.pr-title').textContent === ${JSON.stringify(title)}`, 15000);
    await sleep(300);
  };
  const open = async (diff, tab = '/files') => {
    await go('#/pr-previews/reading');
    await until(drawn);
    await write(diff);
    await go('#/pr-previews/long-branch');
    await until(drawn + ` && !document.querySelector('.pr-tab[href*="reading"]')`);
    await go('#/pr-previews/reading' + tab);
    await until(drawn + ` && !!document.querySelector('.pr-source-name') && !!document.querySelector('.pr-file, .pr-commit-row')`);
    await sleep(500);
  };
  // Remembers elements, then tells which of them are no longer in the page.
  const remember = (nodes) =>
    evaluate(
      `window.__kept = { ${Object.entries(nodes)
        .map(([k, v]) => JSON.stringify(k) + ': ' + v)
        .join(', ')} }, 0`,
    );
  const lost = () => evaluate(`Object.entries(window.__kept).filter(([, n]) => !n.isConnected).map(([k]) => k).join()`);
  const focused = (name) => evaluate(`document.activeElement === window.__kept[${JSON.stringify(name)}]`);
  Object.assign(ctx, { file, caret, viewed, entry, dir, isShut, filter, type, write, open, remember, lost, focused });
}

async function filesMarkedAndScrolled(ctx) {
  const { file, caret, viewed, entry, dir, open, remember } = ctx;
  await open(folders('one'));
  // Marked Viewed and opened again; marked and about to change.
  await click(viewed('src/a.js'));
  await click(caret('src/a.js'));
  await click(viewed('web/b.js'));
  await click(entry('src/test/t.js'));
  await click(dir('src/test/t.js'));
  await click(`document.querySelector('.pr-ws')`);
  await evaluate(`for (const n of document.querySelectorAll('.pr-diff-scroll')) n.scrollLeft = 300`);
  await remember({
    a: file('src/a.js'),
    wide: file('docs/wide.md'),
    t: file('src/test/t.js'),
    entry: entry('src/test/t.js'),
    other: dir('web/test/u.js'),
    bar: `document.querySelector('.pr-files-bar')`,
  });
}

async function afterOneFileChanges(ctx) {
  const { caret, viewed, entry, isShut, write, lost } = ctx;
  await evaluate(`${caret('docs/wider.md')}.focus()`);
  await write(folders('two', added('src/test/v.js', ['v();'])) + added('web/z.js', ['z();', 'z();']));
  ctx.gone = await lost();
  check('a change of one file leaves the elements of the others', (await has('two')) && ctx.gone === '', ctx.gone);
  ctx.got = await evaluate(`[${viewed('src/a.js')}.checked, ${caret('src/a.js')}.getAttribute('aria-expanded')].join()`);
  check('a file marked Viewed and opened again stays open when another changes', ctx.got === 'true,true', ctx.got);
  await write(folders('two', added('src/test/v.js', ['v();']), 3));
  ctx.got = await evaluate(
    `[${viewed('web/b.js')}.checked, ${caret('web/b.js')}.getAttribute('aria-expanded'), ${viewed('src/a.js')}.checked].join()`,
  );
  check('a file marked Viewed that changed is shown anew', ctx.got === 'false,true,true', ctx.got);
  ctx.got = await evaluate(
    `[${isShut('src/test/t.js')}, ${isShut('web/test/u.js')}, !!${entry('src/test/v.js')}, ${entry('src/test/t.js')}.classList.contains('is-active'), document.querySelector('.pr-ws').getAttribute('aria-pressed')].join()`,
  );
  check(
    'of two folders of one name the closed one stays closed, with a file more in it; the marked entry and Hide whitespace stay',
    ctx.got === 'true,false,true,true,true',
    ctx.got,
  );
  ctx.got = await evaluate(
    `['docs/wide.md', 'docs/wider.md'].map((n) => document.querySelector('.pr-file[aria-label="' + n + '"] .pr-diff-scroll').scrollLeft).join()`,
  );
  check('a file scrolled sideways stays so, a changed one too', ctx.got === '300,300', ctx.got);
  check(
    'the keyboard stays on the head of a file that changes',
    await evaluate(`document.activeElement === ${caret('docs/wider.md')}`),
    await evaluate(`document.activeElement.outerHTML.slice(0, 120)`),
  );
  await h.shot('files-kept');
}

async function typingInTheTreeFilter(ctx) {
  const { filter, type, write, remember, focused } = ctx;
  await evaluate(`${filter}.focus()`);
  await type('te');
  await remember({ filter });
  await write(folders('three'));
  await type('st');
  ctx.got = await evaluate(
    `[${filter}.value, [...document.querySelectorAll('.pr-tree-file')].map((b) => b.dataset.path).join(' ')].join()`,
  );
  check(
    "typing in the tree's filter goes on over a change",
    (await has('three')) && (await focused('filter')) && ctx.got === 'test,src/test/t.js web/test/u.js',
    ctx.got,
  );
  await h.shot('filter-kept');
}

// A button held with nothing selected.
async function aButtonHeldDown() {
  await evaluate(`(document.activeElement.blur(), getSelection().removeAllRanges())`);
  const spot = await evaluate(
    `(() => { const r = document.querySelector('.pr-files-summary').getBoundingClientRect(); return [r.left + 5, r.top + r.height / 2]; })()`,
  );
  await h.mouse('mousePressed', spot[0], spot[1]);
  await rewrite('feat: a draft written under a button', folded(0, ''), folders('four'));
  const still = !(await has('four'));
  await h.mouse('mouseReleased', spot[0], spot[1]);
  check(
    'nothing is drawn while a button is down, and all of it after',
    still && (await until(`document.querySelector('.pr-panel').textContent.includes('four')`, 5000)),
    String(still),
  );
}

async function inSplitView(ctx) {
  const { file, caret, write, open, remember, lost } = ctx;
  await open(folders('one'));
  await click(`document.querySelector('.pr-files-bar [data-seg="split"]')`);
  await evaluate(
    `for (const n of document.querySelectorAll('.pr-diff-scroll')) n.scrollLeft = n.getAttribute('aria-label').endsWith('(after)') ? 250 : 0`,
  );
  await click(caret('src/test/t.js'));
  await remember({ t: file('src/test/t.js'), wide: file('docs/wide.md') });
  await evaluate(`${file('docs/wider.md')}.querySelectorAll('.pr-diff-scroll')[1].focus()`);
  await write(folders('two'));
  ctx.gone = await lost();
  ctx.got = await evaluate(
    `[...['docs/wide.md', 'docs/wider.md'].map((n) => [...document.querySelectorAll('.pr-file[aria-label="' + n + '"] .pr-split .pr-diff-scroll')].map((x) => x.scrollLeft).join('/')), ${caret('src/test/t.js')}.getAttribute('aria-expanded'), document.activeElement.getAttribute('aria-label')].join()`,
  );
  check(
    'split view: the sides stay scrolled, a closed file closed, the keyboard on its side',
    (await has('two')) && ctx.gone === '' && ctx.got === '0/250,0/250,false,Diff of docs/wider.md (after)',
    ctx.gone + ' ' + ctx.got,
  );
}

async function theRowBeingRead(ctx) {
  const { file, write } = ctx;
  const mid = `[...${file('docs/long.md')}.querySelectorAll('.pr-split .pr-diff-scroll:last-child tr.pr-line')].find((r) => r.lastElementChild.textContent === 'Line 120 of an invented file.')`;
  await write(threeFiles(0, 0));
  await centre(mid);
  let was = await top(mid);
  await write(threeFiles(4, 0));
  let is = await top(mid);
  check(
    'split view: the row being read stays where it was',
    (await has('Added to the long file, 4.')) && near(was, is),
    JSON.stringify([was, is]),
  );
  await h.shot('split-kept-1440');
  await h.viewport(1100, 720);
  await h.shot('split-kept-1100');
  await h.viewport(1440, 900);
  await click(`document.querySelector('.pr-files-bar [data-seg="unified"]')`);
}

async function theTreeOnNarrowWindows(ctx) {
  const { filter, type, write, open, remember, focused } = ctx;
  for (const w of [760, 412]) {
    await h.viewport(w, 900);
    await open(folders('one'));
    await click(`document.querySelector('.pr-files-bar [aria-controls="pr-tree"]')`);
    await type('te');
    await remember({ filter });
    await write(folders('two'));
    await type('st');
    ctx.got = await evaluate(
      `[!!document.querySelector('.is-drawer-open .pr-tree') && !document.querySelector('.pr-tree').inert && !document.querySelector('.pr-tree-backdrop').hidden, ${filter}.value].join()`,
    );
    check(
      w + ' wide: the open file tree stays open over a change, with what is typed in it',
      (await has('two')) && (await focused('filter')) && ctx.got === 'true,test',
      ctx.got,
    );
    await h.shot('tree-kept-' + w);
    await h.key('Escape');
  }
  await h.viewport(1440, 900);
}

async function anOpenBranchPicker(ctx) {
  const { type, write, open, remember, lost, focused } = ctx;
  await open(folders('one'));
  await evaluate(`(() => { const p = ResizeObserver.prototype; window.__observe = p.observe; window.__watched = 0;
    p.observe = function (n, o) { if (n.matches('.pr-state-line, .pr-merge')) window.__watched++; return window.__observe.call(this, n, o); }; })()`);
  await click(`document.getElementById('pr-pick-base')`);
  await type('ma');
  await remember({
    field: `document.querySelector('.pr-pick[data-which="base"] .gh-menu-filter input')`,
    compare: `document.getElementById('pr-pick-compare')`,
  });
  git('branch', 'mark-new');
  await write(folders('two'));
  await until(
    `[...document.querySelectorAll('.pr-pick[data-which="base"] .gh-menu-label')].some((n) => n.textContent === 'mark-new')`,
    5000,
  );
  await h.shot('picker-kept');
  await type('rk');
  ctx.got = await evaluate(
    `(() => { const p = document.querySelector('.pr-pick[data-which="base"]'); return [!p.querySelector('.gh-menu-pop').hidden, p.querySelector('input').value, p.querySelector('.gh-menu-label').textContent].join(); })()`,
  );
  ctx.gone = await lost();
  check(
    'an open branch picker stays open over a change, with what is typed, and offers what is new',
    ctx.gone === '' && (await focused('field')) && ctx.got === 'true,mark,mark-new',
    ctx.gone + ' ' + ctx.got,
  );
  const watched = await evaluate(`(() => { ResizeObserver.prototype.observe = window.__observe; return window.__watched; })()`);
  check('nothing watches the line under the title twice', watched === 0, String(watched));
  await h.key('Escape');
}

// The keyboard on a tab, whose count changes.
async function theKeyboardOnATab(ctx) {
  const { write } = ctx;
  await evaluate(`document.getElementById('pr-tab-files').focus()`);
  await write(folders('two', added('src/test/v.js', ['v();'])));
  check(
    'the keyboard stays on a tab whose count changes',
    await evaluate(`document.activeElement.id === 'pr-tab-files' && document.activeElement.textContent.includes('7')`),
    await evaluate(`document.activeElement.outerHTML.slice(0, 200)`),
  );
}

async function theCommitFilter(ctx) {
  const { type, write, open, remember, lost, focused } = ctx;
  const step = `[...document.querySelectorAll('.pr-commit-row')].find((r) => r.querySelector('.pr-commit-title').textContent === 'Step 12')`;
  await open(folders('one'), '/commits?compare=many');
  await until(`document.querySelectorAll('.pr-commit-row').length === 31`);
  await click(`(${step}).querySelector('.pr-commit-more')`);
  await evaluate(`document.querySelector('.pr-commits-filter input').focus()`);
  await type('Step 1');
  await remember({ field: `document.querySelector('.pr-commits-filter input')`, row: step });
  commit(32);
  commit(100);
  await write(folders('one'));
  await until(`document.querySelectorAll('.pr-commit-row').length === 12`, 8000);
  await type('2');
  ctx.gone = await lost();
  ctx.got = await evaluate(
    `[[...document.querySelectorAll('.pr-commit-title')].map((n) => n.textContent).join(' '), !(${step}).querySelector('.pr-commit-body').hidden].join()`,
  );
  check(
    'the filter of the commits goes on over a change, a row and its opened message stay',
    ctx.gone === '' && (await focused('field')) && ctx.got === 'Step 12,true',
    ctx.gone + ' ' + ctx.got,
  );
  await h.shot('commits-filter-kept');
}

async function kept() {
  const ctx = {};
  theKeptElements(ctx);
  await filesMarkedAndScrolled(ctx);
  await afterOneFileChanges(ctx);
  await typingInTheTreeFilter(ctx);
  await aButtonHeldDown();
  await inSplitView(ctx);
  await theRowBeingRead(ctx);
  await theTreeOnNarrowWindows(ctx);
  await anOpenBranchPicker(ctx);
  await theKeyboardOnATab(ctx);
  await theCommitFilter(ctx);
}

// What the reader chose, over a change.

// Writes the draft "reading" anew, under a title that tells when the page has it.
function rewriter() {
  let writes = 0;
  return async (body, diff) => {
    const title = 'feat: a draft chosen over ' + ++writes + ' times';
    writeDraft('reading', { title }, body, diff);
    await until(`document.querySelector('.pr-title').textContent === ${JSON.stringify(title)}`, 15000);
    await sleep(300);
  };
}

const fold = (n) => '<details>\n<summary>Details</summary>\n\nFolded text ' + n + '.\n\n</details>';
const folds = (...names) => names.map(fold).join('\n\nBetween two folds.\n\n') + '\n';

async function foldsOfOneSummary(write) {
  await go('#/pr-previews/reading');
  await until(drawn);

  // Folds under one summary: one the reader closed, one they opened, and then
  // a new one above both.
  const node = (n) => `[...document.querySelectorAll('.markdown-body details')].find((d) => d.textContent.includes('Folded text ${n}.'))`;
  await write(folds('A', 'B'));
  await click(`(${node('A')}).querySelector('summary')`);
  await click(`(${node('A')}).querySelector('summary')`);
  await click(`(${node('B')}).querySelector('summary')`);
  await evaluate(`window.__folds = [${node('A')}, ${node('B')}]`);
  await write(folds('N', 'A', 'B'));
  let got = await evaluate(
    `[(${node('N')}).open, (${node('A')}).open, (${node('B')}).open, window.__folds.every((n) => n.isConnected)].join()`,
  );
  await h.shot('folds-kept');
  check('folds of one summary stay as they were, and a new one above them is closed', got === 'false,false,true,true', got);
}

// Open menus that get new items: the highlight stays on what it was on.
async function openMenusWithNewItems(write) {
  const picker = `document.querySelector('.pr-pick[data-which="base"]')`;
  const field = picker + `.querySelector('input')`;
  const lit = (menu) => evaluate(`(${menu}).querySelector('.gh-menu-item.is-active .gh-menu-label').textContent`);
  const listed = (menu) => evaluate(`[...(${menu}).querySelectorAll('.gh-menu-label')].map((n) => n.textContent)`);
  const offers = (name, on) =>
    until(`[...(${picker}).querySelectorAll('.gh-menu-label')].some((n) => n.textContent === '${name}') === ${on}`, 8000);
  const erase = () => h.page('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 });
  const seen = [];
  git('branch', 'pick-b');
  git('branch', 'pick-c');
  await write(folds('A'));
  await click(`document.getElementById('pr-pick-base')`);
  await h.page('Input.insertText', { text: 'pick-' });
  seen.push(await lit(picker)); // the first: pick-b
  git('branch', 'pick-a');
  await write(folds('B'));
  await offers('pick-a', true);
  seen.push((await listed(picker))[0], await lit(picker));
  git('branch', '-D', 'pick-b');
  await write(folds('A'));
  await offers('pick-b', false);
  seen.push(await lit(picker)); // the next one left: pick-c
  // Typing still goes to the first match.
  await h.page('Input.insertText', { text: 'c' });
  await erase();
  seen.push(await evaluate(`${field}.value`), await lit(picker));
  await h.shot('picker-highlight');
  // A tag of the same name is another row.
  git('tag', 'pick-a');
  await write(folds('B'));
  await until(`(${picker}).querySelectorAll('.gh-menu-item[data-value="pick-a"]').length === 2`, 8000);
  await h.key('ArrowDown');
  await h.key('ArrowDown');
  seen.push(await lit(picker));
  git('branch', '-D', 'pick-c');
  await write(folds('A'));
  await offers('pick-c', false);
  seen.push(
    await lit(picker),
    await evaluate(`[...(${picker}).querySelectorAll('.gh-menu-item')].findIndex((n) => n.classList.contains('is-active'))`),
  );
  await h.key('Escape');

  const finder = `document.querySelector('.pr-finder').parentElement`;
  const files = (...names) => names.map((n) => added('menu/' + n + '.js', ['x();'])).join('');
  await go('#/pr-previews/reading/files');
  await write(folds('A'), files('b', 'c', 'd'));
  await click(`document.querySelector('.pr-finder')`);
  await h.key('ArrowDown');
  seen.push(await lit(finder)); // menu/c.js
  await write(folds('A'), files('a', 'b', 'c', 'd'));
  seen.push(await lit(finder));
  await write(folds('A'), files('a', 'b', 'd'));
  seen.push(await lit(finder)); // the next one left: menu/d.js
  await write(folds('A'), files('a', 'b'));
  seen.push(await lit(finder)); // none after it: menu/b.js
  await h.shot('finder-highlight');
  await h.key('Escape');
  const want = 'pick-b,pick-a,pick-b,pick-c,pick-,pick-a,pick-a,pick-a,1,menu/c.js,menu/c.js,menu/d.js,menu/b.js';
  check('an open menu that gets new items keeps what is highlighted, or takes the nearest', seen.join() === want, seen.join());
}

// Large files that shrink: one left alone, one the reader closed, one they
// opened and marked Viewed and unmarked, which closes it for its size again.
async function largeFilesThatShrink(write) {
  const sized = (n, mark) =>
    ['left', 'closed', 'unmarked']
      .map((f) =>
        added(
          'size/' + f + '.md',
          series(n, (i) => mark + ' row ' + i + '.'),
        ),
      )
      .join('');
  const box = (f) => `document.querySelector('.pr-file[aria-label="size/${f}.md"]')`;
  const openness = () =>
    evaluate(
      `['left', 'closed', 'unmarked'].map((f) => document.querySelector('.pr-file[aria-label="size/' + f + '.md"] .pr-caret').getAttribute('aria-expanded')).join()`,
    );
  await write(folds('A'), sized(500, 'First'));
  await click(`${box('closed')}.querySelector('.pr-load')`);
  await click(`${box('closed')}.querySelector('.pr-caret')`);
  await click(`${box('unmarked')}.querySelector('.pr-load')`);
  await click(`${box('unmarked')}.querySelector('.pr-viewed input')`);
  await click(`${box('unmarked')}.querySelector('.pr-viewed input')`);
  const states = [await openness()];
  await write(folds('A'), sized(501, 'Second'));
  states.push(await openness());
  await write(folds('A'), sized(5, 'Third'));
  states.push(await openness(), String(await has('Third row 5.')));
  await h.shot('shrunk-files');
  check(
    'a file closed only for its size opens when it shrinks, one the reader closed stays closed',
    states.join(' ') === 'false,false,false false,false,false true,false,true true',
    states.join(' '),
  );
}

// A writer that takes a draft's folder away and writes it again: the page
// looks in between, and neither calls the draft gone nor forgets what was opened.
async function writtenAgain() {
  await go('#/pr-previews/reading/files');
  writeDraft('reading', { title: 'feat: a draft that is written again' });
  await until(
    `document.querySelector('.pr-title')?.textContent.includes('written again') && !!document.querySelector('.pr-file .pr-caret')`,
    15000,
  );
  await click(`document.querySelector('.pr-file .pr-caret')`);
  await evaluate(`(() => { const view = document.querySelector('.pr-view');
    window.__shown = view.querySelector('article.pr-draft'); window.__said = [];
    window.__watch = new MutationObserver(() => { if (/This draft is gone|cannot be shown/.test(view.textContent)) window.__said.push(view.textContent.slice(0, 80)); });
    window.__watch.observe(view, { childList: true, subtree: true }); })()`);
  const dir = path.join(drafts, 'reading'),
    aside = path.join(h.work, 'aside');
  renameSync(dir, aside);
  const absent = await evaluate(
    `new Promise((done) => { const es = new EventSource('/api/prdrafts/stream'); es.addEventListener('drafts', (e) => { if (JSON.parse(e.data).drafts.some((d) => d.id === 'reading')) return; es.close(); done(true); }); setTimeout(() => { es.close(); done(false); }, 8000); })`,
  );
  await sleep(200);
  // Whole again in one step, and newer.
  writeFileSync(path.join(aside, 'body.md'), 'Written again.\n');
  renameSync(aside, dir);
  await sleep(3000);
  const got = await evaluate(
    `(() => { window.__watch.disconnect(); return [window.__said, window.__shown.isConnected, document.querySelector('.pr-file .pr-caret').getAttribute('aria-expanded')]; })()`,
  );
  check(
    'a folder taken away and written again is not called gone and keeps what was opened',
    absent && JSON.stringify(got) === '[[],true,"false"]',
    JSON.stringify([absent, got]),
  );
  // Removed, then written file by file, as a plain writer does.
  const files = ['body.md', 'diff.patch', 'draft.json'].map((n) => /** @type {[string, Buffer]} */ ([n, readFileSync(path.join(dir, n))]));
  await evaluate(
    `(() => { window.__said = []; window.__watch.observe(document.querySelector('.pr-view'), { childList: true, subtree: true }); })()`,
  );
  rmSync(dir, { recursive: true });
  await sleep(150);
  mkdirSync(dir);
  for (const [name, data] of files) {
    await sleep(150);
    writeFileSync(path.join(dir, name), data);
  }
  await sleep(3000);
  const plain = await evaluate(
    `(() => { window.__watch.disconnect(); return [window.__said, window.__shown.isConnected, document.querySelector('.pr-file .pr-caret').getAttribute('aria-expanded')]; })()`,
  );
  check(
    'a folder removed and written file by file is neither gone nor unreadable meanwhile',
    JSON.stringify(plain) === '[[],true,"false"]',
    JSON.stringify(plain),
  );
  renameSync(dir, aside);
  check(
    'a folder that stays away is called gone',
    await until(`/This draft is gone/.test(document.querySelector('.pr-view').textContent)`, 9000),
  );
  renameSync(aside, dir);
  check('and is shown again when it is back', await until(`!!document.querySelector('.pr-file .pr-caret')`, 9000));
}

// The file tree ends after a whole row.

// What the tree's list shows: does it scroll, how far its lower edge is from
// the end of the nearest row, how far the tree goes past the window's end, and
// how far it stays under the room it has (its full height, or to that end).
const treeEnd = () =>
  evaluate(`(() => { const t = document.querySelector('.pr-tree'), b = t.querySelector('.pr-tree-body'), end = b.getBoundingClientRect().top + b.clientTop + b.clientHeight;
  const rows = [...b.querySelectorAll('.pr-tree-dir, .pr-tree-file')].filter((r) => r.getClientRects().length);
  const at = t.getBoundingClientRect(), full = parseFloat(getComputedStyle(t).maxHeight) || Infinity;
  return { more: b.scrollHeight > b.clientHeight + 1, off: Math.round(Math.min(...rows.map((r) => Math.abs(r.getBoundingClientRect().bottom - end))) * 10) / 10,
    past: Math.round(at.bottom - innerHeight), short: Math.round(Math.min(full, innerHeight - at.top) - at.height), width: Math.round(at.width) }; })()`);

function writeATallTree() {
  const files = ['one', 'two']
    .flatMap((dir) => series(20, (i) => added(dir + '/a-file-with-a-rather-long-name-' + String(i).padStart(2, '0') + '.js', ['x();'])))
    .join('');
  writeDraft(
    'tree-rows',
    { title: 'chore: many small files', state: 'discarded', created: iso(9 * 3600e3) },
    'An invented change.\n',
    files,
  );
}

async function openTheTree(ctx) {
  await h.viewport(1440, 900);
  await go('#/pr-previews/tree-rows/files');
  await until(`document.querySelectorAll('.pr-tree-file').length === 40`, 20000);
  const bad = [];
  const look = async (what) => {
    await sleep(250);
    const end = await treeEnd();
    // Whole, in the window, and no more than one row is given up for that.
    if (!end.more || end.off >= 1.5 || end.past > 0 || end.short > 29) bad.push(what + ' ' + JSON.stringify(end));
    return end;
  };
  const handle = (key) =>
    evaluate(
      `document.querySelector('.pr-tree-resize').dispatchEvent(new KeyboardEvent('keydown', { key: '${key}', bubbles: true, cancelable: true })), 0`,
    );
  const widths = new Set();
  Object.assign(ctx, { bad, look, handle, widths });
}

// Shorter and taller again, a few pixels apart, so rows would be cut anywhere.
async function shorterAndTallerByPixels(ctx) {
  const { look, handle, widths } = ctx;
  for (const [key, name] of [
    ['', 'usual'],
    ['Home', 'narrowest'],
    ['End', 'widest'],
  ]) {
    if (key) await handle(key);
    for (const hh of [900, 893, 640, 633, 500, 507, 886]) {
      await h.viewport(1440, hh);
      widths.add((await look(name + ' width, ' + hh + ' high')).width);
    }
  }
  await handle('Enter');
}

// As the page is scrolled the tree moves up and has more of the window.
async function whereverThePageIsScrolled(ctx) {
  const { look } = ctx;
  const page = (y) => evaluate(`document.querySelector('#section-pr-previews .section-body').scrollTop = ${y}, 0`);
  await h.viewport(1440, 900);
  for (const y of [0, 40, 93, 1500, 0]) {
    await page(y);
    await look('page scrolled to ' + y);
    if (!y) await h.shot('tree-rows-top');
  }
}

async function foldersClosedAndFiltered(ctx) {
  const { look } = ctx;
  await h.viewport(1440, 619);
  await evaluate(`document.querySelector('.pr-tree-dir').click()`);
  await look('a folder closed');
  await evaluate(`document.querySelector('.pr-tree-dir').click()`);
  await look('a folder open again');
  await evaluate(
    `(() => { const i = document.querySelector('.pr-tree input'); i.value = 'name-1'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`,
  );
  await look('filtered');
  await evaluate(
    `(() => { const i = document.querySelector('.pr-tree input'); i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); })()`,
  );
}

// Scrolled to the end, then measured again: the place is kept.
async function scrolledToTheEnd(ctx) {
  const { bad, look } = ctx;
  await evaluate(`document.querySelector('.pr-tree-body').scrollTop = 1e6`);
  const at = await evaluate(`document.querySelector('.pr-tree-body').scrollTop`);
  await h.viewport(1440, 626);
  await look('scrolled to the end');
  const now = await evaluate(`document.querySelector('.pr-tree-body').scrollTop`);
  if (!(at > 0 && Math.abs(now - at) <= 28)) bad.push('scroll place ' + at + ' ' + now);
  await h.shot('tree-rows-1440');
}

async function inTheNarrowDrawer(ctx) {
  const { look } = ctx;
  for (const hh of [900, 893, 611]) {
    await h.viewport(760, hh);
    await sleep(200);
    await evaluate(`document.querySelector('.pr-tree-body').scrollTop = 0`);
    if (hh === 900) await click(`document.querySelector('.pr-files-bar [aria-controls="pr-tree"]')`);
    await look('drawer ' + hh + ' high');
  }
  await h.shot('tree-rows-760');
  await h.key('Escape');
}

async function noRowOutOfPlace(ctx) {
  const { bad, widths } = ctx;
  check(
    'the file tree ends after a whole row at every height and width of it, and in the drawer',
    bad.length === 0 && widths.size === 3,
    JSON.stringify([[...widths], bad.slice(0, 6)]),
  );
  await h.viewport(1440, 900);
  await go('#/pr-previews');
}

async function treeRows() {
  const ctx = {};
  writeATallTree();
  await openTheTree(ctx);
  await shorterAndTallerByPixels(ctx);
  await whereverThePageIsScrolled(ctx);
  await foldersClosedAndFiltered(ctx);
  await scrolledToTheEnd(ctx);
  await inTheNarrowDrawer(ctx);
  await noRowOutOfPlace(ctx);
}

// A draft that a server that is there does not give.

// What the unread drafts' checks do to the page and read of it.
function unreadTools() {
  // No answer to the reads of this draft until mended, or so many times;
  // status 0 is no answer at all, as after a time out.
  const silent = (id, status, times = 1e9) =>
    evaluate(`(() => { window.__fetch = window.__fetch || window.fetch; window.__asked = 0;
    window.fetch = (u, o) => String(u).includes('api/prdrafts/draft/${id}') && ++window.__asked <= ${times}
      ? (${status} ? Promise.resolve(new Response('', { status: ${status} })) : Promise.reject(new TypeError('invented')))
      : window.__fetch(u, o); })()`);
  const view = () => evaluate(`document.querySelector('.pr-view').innerText.trim()`);
  const waiting = (text) => text === 'Loading the draft…';
  const read = (id, ms = 10000) =>
    until(`document.querySelector('.pr-title')?.textContent === 'chore: ${id}' && !!document.querySelector('.pr-tabs')`, ms);
  const SAID = `/This draft could not be read/.test(document.querySelector('.pr-view').textContent)`;
  return { silent, view, waiting, read, SAID };
}

// Drafts never read: one reading that gets no answer is followed by another
// soon; after a second the page says so, with Try again.
async function unanswered() {
  const theme = h.opts.theme || 'dark';
  for (const id of ['q-once', 'q-never', 'q-again', 'q-left']) writeDraft(id, { title: 'chore: ' + id, state: 'discarded' });
  await go('#/pr-previews');
  await until(`document.querySelectorAll('.pr-row[data-id^="q-"]').length === 4`, 15000);
  const { silent, view, waiting, read, SAID } = unreadTools();

  await silent('q-once', 502, 1);
  await go('#/pr-previews/q-once');
  await sleep(1000);
  const once = await view();
  check(
    'a draft never read whose one reading gets no answer is asked again soon, by itself',
    waiting(once) && (await read('q-once')),
    JSON.stringify([once, await view()]),
  );

  await silent('q-never', 0);
  await go('#/pr-previews/q-never');
  await sleep(1000);
  const quiet = await view();
  const said = await until(SAID);
  await sleep(1500);
  const twice = await view(),
    asked = await evaluate(`window.__asked`);
  await h.shot('draft-unread-1440-' + theme);
  await h.viewport(760, 900);
  await sleep(300);
  await h.shot('draft-unread-760-' + theme);
  await h.viewport(1440, 900);
  check(
    'after a second failure the page says so, with Try again and nothing more',
    waiting(quiet) && said && /^This draft could not be read\s+Try again$/.test(twice) && asked === 2,
    JSON.stringify([quiet, twice, asked]),
  );
  await h.stopChild(server.child);
  await until(`document.getElementById('live-text').textContent === 'Disconnected'`, 20000);
  await sleep(300);
  const gone = await view();
  await mend();
  server = await h.serve(bin, args, server.port);
  check(
    'it takes that back when the server goes, and reads the draft when it is back',
    waiting(gone) && (await read('q-never', 30000)),
    JSON.stringify([gone, await view()]),
  );
}

// On those drafts: Try again reads one; one left before it was asked again is asked twice anew.
async function askedAgainByHandOrAnew() {
  const { silent, view, waiting, read, SAID } = unreadTools();
  await silent('q-again', 504);
  await go('#/pr-previews/q-again');
  await until(SAID);
  await mend();
  await evaluate(`[...document.querySelectorAll('.pr-view button')].find((b) => b.textContent === 'Try again')?.click()`);
  check('Try again reads the draft', await read('q-again'), JSON.stringify(await view()));

  await silent('q-left', 0);
  await go('#/pr-previews/q-left');
  await sleep(1000);
  await go('#/pr-previews');
  await sleep(6500);
  await go('#/pr-previews/q-left');
  await sleep(1500);
  const back = await view();
  check('a draft left before it was asked again is asked twice anew', waiting(back), JSON.stringify(back));
  await mend();
  await go('#/pr-previews');
}

// Removes every draft: run last.
async function empty() {
  await go('#/pr-previews');
  await until(`!!document.querySelector('.pr-row')`);
  rmSync(drafts, { recursive: true, force: true });
  mkdirSync(drafts);
  const said = await until(`/No drafts yet/.test(document.querySelector('.pr-view').textContent)`);
  const count = await evaluate(barCount);
  await h.shot('no-drafts');
  check('with no drafts the page says so and the bar says no count', said && count === '', JSON.stringify([said, count]));
}

async function run() {
  drafts = path.join(h.work, 'drafts');
  clone = path.join(h.work, 'clone');
  mkdirSync(drafts, { recursive: true });
  makeClone();
  writeDraft('reading', { title: 'feat: a draft that is read' }, '## Summary\n\n' + EMPTY_ROW + paragraphs + '\n');
  writeDraft('long-branch', { title: 'fix: a long branch name', head: LONG_BRANCH, created: iso(6 * 3600e3) });
  writeDraft(
    'diagram',
    { title: 'docs: a diagram', state: 'opened', created: iso(7 * 3600e3) },
    '```mermaid\nflowchart LR\n  A[Start] --> B[End]\n```\n',
  );
  writeDraft('unread', { title: 'chore: not read yet', state: 'discarded', created: iso(8 * 3600e3) });
  mkdirSync(path.join(drafts, 'broken-one'), { recursive: true });
  writeFileSync(path.join(drafts, 'broken-one', 'draft.json'), '{"format": ');

  bin = h.build();
  const cfg = h.writeConfig('config', {
    version: 1,
    source: { kind: 'demo' },
    prDrafts: { dir: drafts, repos: { 'example/sample': clone } },
    bots: [{ id: 'top', name: 'Top', role: 'coordinator' }],
  });
  args = ['-config', cfg];
  server = await h.serve(bin, args);
  console.log('program: ' + server.base);
  // Refused requests while the server is stopped on purpose are not problems.
  await h.browser({
    ready: false,
    ignoreLog: (t) => /ERR_CONNECTION_REFUSED|ERR_EMPTY_RESPONSE|ERR_INCOMPLETE|ERR_CONNECTION_RESET/.test(t),
  });
  // The diagram frames run as targets of their own: keep their sessions.
  const frames = [];
  h.cdp.on((msg) => {
    if (msg.method === 'Target.attachedToTarget' && msg.params.targetInfo.type === 'iframe') frames.push(msg.params.sessionId);
  });
  await h.page('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
  await h.viewport(1440, 900);
  await h.page('Page.navigate', { url: server.base + '#/pr-previews' });
  // The page shows nothing before its first view is drawn whole: a capture
  // taken sooner comes out in one colour.
  await until(`!document.documentElement.hasAttribute('data-veil') && getComputedStyle(document.body).opacity === '1'`);

  await words();
  await diagrams(frames);
  await longRead();
  await rows();
  await narrow();
  await unreadableLine();
  await saidOnce();
  await awayAndBack();
  await changes();
  await opened();
  await kept();
  const write = rewriter();
  await foldsOfOneSummary(write);
  await openMenusWithNewItems(write);
  await largeFilesThatShrink(write);
  await writtenAgain();
  await treeRows();
  await unanswered();
  await askedAgainByHandOrAnew();
  await empty();

  check('no page error, console error or CSP violation', h.problems.length === 0, h.problems.slice(0, 5).join(' | '));
}

Harness.main(async (harness) => {
  h = harness;
  await run();
});
