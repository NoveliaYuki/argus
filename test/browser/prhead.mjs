#!/usr/bin/env node
// Headless browser check that what the PR previews say of a draft is whole and
// true, on invented drafts.
//
//   node test/browser/prhead.mjs [--out DIR] [--chrome PATH] [--theme light]
//
// The head of a file in "Files changed", for every kind of change, long and
// short paths and names with markup and spaces: at every width from 600 to 1600
// px, with the tree shown, hidden and at its widest, nothing of it is cut or
// lies over anything else; where it has no room the squares go first, then the
// words of the kind (to an icon with a tooltip), then the two numbers, and then
// it wraps: two lines, the path on one of its own with its folders elided, a
// name cut only where the names alone are wider than that line. It wraps only
// where one line has no room. A copied path is one line, wherever the selection
// starts and ends.
// The ages of the list and of a draft's page, alike in every state: "drafted" by
// the creation, "updated" for a change since, and no time of opening, which is
// not known.

import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { Harness, sleep } from './lib/harness.mjs';

const HOUR = 3600e3;
const iso = (ago) => new Date(Date.now() - ago).toISOString().replace(/\.\d+Z$/, 'Z');

const DEEP = 'packages/web-components/src/navigation/breadcrumbs/responsive/internal/helpers';
const MARK = "docs/<b>&amp;/two  spaces 'q' <i>.md";
// [old path or "", path, extra header lines]
const FILES = [
  ['', DEEP + '/measure-available-width.ts', 'new'],
  [DEEP + '/legacy/collapse-middle-items.sh', DEEP + '/modern/collapse-middle-items.sh', ''],
  [DEEP + '/legacy/measure-every-item.sh', DEEP + '/modern/measure-every-item.sh', 'mode'],
  ['', DEEP + '/remove-the-old-measure.ts', 'deleted'],
  ['', 'src/x.ts', 'new'],
  ['', 'ab/y.ts', 'deleted'],
  ['a.txt', 'b.txt', ''],
  ['', 'Makefile', 'new'],
  ['', MARK, 'new'],
  ['run.sh', 'go.sh', 'mode'],
  // A long name in a short folder, renamed to a short name in a long one.
  ['src/collapse-the-middle-items-of-a-long-trail.ts', DEEP + '/index.ts', ''],
  // A name wider than the line of a narrow box.
  ['', 'lib/' + 'measure-'.repeat(9) + 'width.ts', 'new'],
];
const WIDER = FILES.length - 1;
// A head of two lines: 12 px of padding, lines of 28 and 26, twice 3 between
// them (the spacer that starts the second stands between), 1 of border.
const TWO_LINES = 73;
const whole = FILES.map(([old, p]) => (old ? old + ' → ' + p : p));

/** @param {string[]} file of FILES */
function patch([old, p, kind]) {
  const from = old || p;
  const head = `diff --git a/${from} b/${p}\n`;
  if (old)
    return (
      head + (kind === 'mode' ? 'old mode 100644\nnew mode 100755\n' : '') + `similarity index 100%\nrename from ${from}\nrename to ${p}\n`
    );
  const tab = p.includes(' ') ? '\t' : '';
  if (kind === 'deleted')
    return head + `deleted file mode 100644\n--- a/${p}${tab}\n+++ /dev/null\n@@ -1 +0,0 @@\n-export const gone = 1;\n`;
  return head + `new file mode 100644\n--- /dev/null\n+++ b/${p}${tab}\n@@ -0,0 +1 @@\n+export const room = 1;\n`;
}

function writeDraft(dir, id, over, diff) {
  const draft = path.join(dir, id);
  mkdirSync(draft, { recursive: true });
  writeFileSync(path.join(draft, 'body.md'), 'An invented change.\n');
  writeFileSync(path.join(draft, 'diff.patch'), diff);
  const meta = {
    format: 'pr-draft/1',
    title: 'web: ' + id,
    repo: 'example/sample',
    base: 'main',
    head: 'web/' + id,
    commit: 'abc1234def5678abc1234def5678abc1234def56',
    state: 'ready',
    ...over,
  };
  writeFileSync(path.join(draft, 'draft.json'), JSON.stringify(meta));
}

// Newest first, as the list is sorted: by the last change.
const DRAFTS = {
  changed: { created: iso(72 * HOUR), updated: iso(1 * HOUR) },
  approved: { state: 'approved', created: iso(5 * HOUR), updated: iso(2 * HOUR) },
  dropped: { state: 'discarded', created: iso(30 * HOUR), updated: iso(3 * HOUR) },
  opened: { state: 'opened', created: iso(40 * HOUR), updated: iso(4 * HOUR), pr_url: 'https://github.com/example/sample/pull/7' },
  plain: { created: iso(48 * HOUR) },
  heads: { created: iso(96 * HOUR), updated: iso(96 * HOUR) },
};

function writeTheDrafts(ctx) {
  const dir = path.join(ctx.h.work, 'drafts');
  const one = patch(['', 'one.txt', 'new']);
  for (const [id, over] of Object.entries(DRAFTS)) writeDraft(dir, id, over, id === 'heads' ? FILES.map(patch).join('') : one);
  mkdirSync(path.join(dir, 'broken'), { recursive: true });
  writeFileSync(path.join(dir, 'broken', 'draft.json'), '{"format": ');
  ctx.dir = dir;
}

async function start(ctx) {
  const { h, dir } = ctx;
  const cfg = h.writeConfig('head', {
    version: 1,
    source: { kind: 'demo' },
    prDrafts: { dir, author: 'example' },
    bots: [{ id: 'a', name: 'A' }],
  });
  const srv = await h.serve(h.build(), ['-config', cfg, '-no-containers']);
  await h.browser({ ready: false });
  await h.viewport(1440, 900);
  ctx.base = srv.base;
}

async function theAges(ctx) {
  const { h, base } = ctx;
  await h.page('Page.navigate', { url: base + '#/pr-previews' });
  await h.until(`document.querySelectorAll('.pr-row').length === 7`, 15000);
  const rows = await h.evaluate(`[...document.querySelectorAll('.pr-row')].map((r) => ({
    id: r.dataset.id,
    said: (r.querySelector('.gh-row-meta').textContent.replace(/\\s+/g, ' ').match(/(drafted|opened|updated) \\d+[smhd] ago/g) || []).join(', '),
    at: [...r.querySelectorAll('.pr-age')].map((n) => +n.dataset.age) }))`);
  const by = Object.fromEntries(rows.map((r) => [r.id, r]));
  const want = {
    changed: /^drafted 3d ago, updated 1h ago$/,
    approved: /^drafted 5h ago, updated 2h ago$/,
    dropped: /^drafted 30h ago, updated 3h ago$/,
    opened: /^drafted 40h ago, updated 4h ago$/,
    plain: /^drafted 2d ago$/,
    heads: /^drafted 4d ago$/,
    broken: /^updated \d+[sm] ago$/,
  };
  for (const [id, re] of Object.entries(want))
    h.check(`the row of "${id}" says its age truly`, re.test(by[id]?.said || ''), JSON.stringify(by[id]));
  const order = rows.map((r) => r.id).filter((id) => id !== 'broken');
  h.check('the list sorts by the last change, as before', order.join() === Object.keys(DRAFTS).join(), order.join());
  for (const id of ['changed', 'approved', 'dropped', 'opened', 'plain', 'heads']) {
    await h.evaluate(`location.hash = '#/pr-previews/${id}'`);
    await h.until(`!!document.querySelector('.pr-desc-head') && location.hash.endsWith('${id}')`, 9000);
    await sleep(200);
    const page = await h.evaluate(`({ head: [...document.querySelectorAll('.pr-desc-head [data-age]')].map((n) => +n.dataset.age),
      line: [...document.querySelectorAll('.pr-updated [data-age]')].map((n) => +n.dataset.age),
      said: document.querySelector('.pr-updated').textContent })`);
    const times = JSON.stringify(by[id].at);
    h.check(
      `the page of "${id}" says the times and the words of its row`,
      JSON.stringify(page.line) === times && JSON.stringify(page.head) === times && page.said === `· ${by[id].said}`,
      JSON.stringify([by[id], page]),
    );
  }
}

// What each head shows and what of it is cut, lies outside or over something.
const HEADS = `[...document.querySelectorAll('.pr-file-head')].map((head) => {
  const box = head.getBoundingClientRect();
  const seen = (n) => !!n && n.getClientRects().length > 0 && n.getBoundingClientRect().width > 1.5;
  const bad = [];
  const parts = [...head.children].filter((n) => !n.classList.contains('gh-spacer') && seen(n));
  const rects = parts.map((n) => n.getBoundingClientRect());
  parts.forEach((n, i) => {
    const r = rects[i];
    if (r.left < box.left - 0.5 || r.right > box.right + 0.5 || r.top < box.top - 0.5 || r.bottom > box.bottom + 0.5) bad.push('outside: ' + n.className);
    for (let j = 0; j < i; j++) {
      const o = rects[j];
      if (r.left < o.right - 0.5 && o.left < r.right - 0.5 && r.top < o.bottom - 0.5 && o.top < r.bottom - 0.5) bad.push('over: ' + n.className + ' / ' + parts[j].className);
    }
  });
  // By fractions of a pixel: the least of them shows an ellipsis. Folders may be cut.
  const cut = (n) => { const r = document.createRange(); r.selectNodeContents(n); return r.getBoundingClientRect().width > n.getBoundingClientRect().width + 0.05; };
  const elided = (n) => seen(n) && getComputedStyle(n).textOverflow === 'ellipsis' && cut(n);
  // The words of a label and of "Viewed" are elements of their own inside them.
  for (const n of head.querySelectorAll('.pr-file-status, .pr-file-status *, .pr-file-counts, .pr-file-counts *, .pr-viewed, .pr-viewed *')) if (elided(n)) bad.push('cut: ' + n.textContent);
  for (const n of parts) if (!n.matches('.pr-path') && n.scrollWidth > n.clientWidth + 1 && getComputedStyle(n).overflow !== 'visible') bad.push('inner: ' + n.className);
  const path = head.querySelector('.pr-path');
  if (path.scrollWidth > path.clientWidth + 1) bad.push('path');
  const wrapped = head.hasAttribute('data-wrap');
  const names = [...path.querySelectorAll('.pr-base')];
  const full = (n) => { const r = document.createRange(); r.selectNodeContents(n); return r.getBoundingClientRect().width; };
  const arrow = path.querySelector('.pr-path-to')?.getBoundingClientRect().width || 0;
  const named = names.reduce((sum, n) => sum + full(n), arrow);
  for (const n of names) if (elided(n) && !(wrapped && named > path.getBoundingClientRect().width)) bad.push('cut: ' + n.textContent);
  if (names.some(elided) && [...path.querySelectorAll('.pr-dir')].some((d) => d.getBoundingClientRect().width > 0.5)) bad.push('a name cut beside a folder');
  // Would one line, with all given way, have had room for a head that wraps?
  let room = false;
  if (wrapped) {
    const less = head.dataset.less;
    head.removeAttribute('data-wrap');
    head.dataset.less = '3';
    const right = (n) => n.getBoundingClientRect().right;
    const end = right(head) - parseFloat(getComputedStyle(head).paddingRight);
    room = right(head.querySelector('.pr-viewed')) <= end + 0.5 && right(names.at(-1)) <= right(path) + 0.5 && !names.some(cut);
    head.setAttribute('data-wrap', '');
    if (less) head.dataset.less = less;
    else delete head.dataset.less;
  }
  const viewed = head.querySelector('.pr-viewed'), caret = head.querySelector('.pr-caret'), mid = (n) => { const r = n.getBoundingClientRect(); return r.top + r.height / 2; };
  const labels = [...head.querySelectorAll('.pr-file-status')].map((l) => {
    const word = l.querySelector('.pr-kind-word'), icon = l.querySelector('.icon');
    return { shown: seen(l), word: seen(word), icon: seen(icon), text: l.textContent, tip: l.title };
  });
  return { bad, wrapped, room, high: Math.round(box.height), wide: Math.round(box.width), one: Math.abs(mid(viewed) - mid(caret)) <= 1, viewed: seen(viewed),
    squares: seen(head.querySelector('.gh-diffstat')), counts: seen(head.querySelector('.pr-file-counts')), labels,
    title: path.title, path: path.textContent,
    thin: [...head.querySelectorAll('.pr-dir')].some((n) => n.textContent.length > 5 && n.clientWidth < 30) };
})`;

async function openTheFiles(ctx) {
  const { h, base } = ctx;
  await h.page('Page.navigate', { url: base + '#/pr-previews/heads/files' });
  await h.evaluate(`location.reload()`);
  await sleep(300);
  await h.until(
    `document.querySelectorAll('.pr-file-head').length === ${FILES.length} && !document.documentElement.hasAttribute('data-veil')`,
    15000,
  );
  await sleep(300);
}

/** What a label of a kind gets wrong: it shows its words or their icon, and says them when pointed at. */
const badLabel = (l) => !l.shown || l.tip !== l.text || l.word === l.icon;

/** The order in which the parts of a head of one line give way, and its size. */
function outOfOrder(f) {
  const icons = f.labels.filter((l) => !l.word).length;
  return [
    [icons && f.squares, 'words gone before the squares'],
    [!f.counts && (f.squares || icons !== f.labels.length), 'numbers gone too early'],
    [f.high > 42, 'height ' + f.high],
    [f.thin, 'a folder cut to nothing'],
  ]
    .filter(([wrong]) => wrong)
    .map(([, what]) => what);
}

/** What a head of two lines gets wrong. */
function wrongWrap(f) {
  return [
    [f.high > TWO_LINES, 'two lines of height ' + f.high],
    [f.room, 'wraps though one line has room'],
  ]
    .filter(([wrong]) => wrong)
    .map(([, what]) => what);
}

/** What one head breaks of the rules, at this width. */
function headFaults(f, path, width) {
  return [
    ...f.bad,
    ...(f.viewed ? [] : ['no Viewed']),
    ...(f.title === path && f.path === path ? [] : ['path or tooltip: ' + f.path]),
    ...f.labels.filter(badLabel).map((l) => 'label ' + JSON.stringify(l)),
    ...(width > 600 ? (f.one && !f.wrapped ? outOfOrder(f) : wrongWrap(f)) : []),
  ];
}

/** The rules every head obeys, whatever the width. */
const faults = (heads, width) =>
  heads.flatMap((f, i) => headFaults(f, whole[i], width).map((what) => `${whole[i].slice(-40)} (${f.wide}px): ${what}`));

const WIDTHS = [
  600, 601, 620, 650, 700, 750, 800, 801, 825, 850, 875, 899, 900, 901, 950, 1000, 1050, 1100, 1101, 1150, 1200, 1300, 1440, 1600,
];

async function everyWidth(ctx, tree) {
  const { h, theme } = ctx;
  await h.evaluate(
    `localStorage.removeItem('agent-monitor.prTreeW'); localStorage.removeItem('agent-monitor.prTreeOpen');` +
      (tree === 'widest'
        ? `localStorage.setItem('agent-monitor.prTreeW', '560')`
        : tree === 'hidden'
          ? `localStorage.setItem('agent-monitor.prTreeOpen', 'false')`
          : ''),
  );
  await h.viewport(1600, 900);
  await openTheFiles(ctx);
  const off = await h.evaluate(`document.querySelector('.pr-files').classList.contains('is-tree-off')`);
  h.check(`the tree is ${tree}`, off === (tree === 'hidden'), String(off));
  const all = [];
  const shapes = {};
  // Of the long added file and the long rename: the widths at which they wrap, and how high.
  const two = {};
  // Down and up again: a head comes back to what it showed.
  for (const w of [...WIDTHS].reverse().concat(WIDTHS)) {
    await h.viewport(w, 900);
    await sleep(120);
    const heads = await h.evaluate(HEADS);
    all.push(...faults(heads, w).map((f) => `${w}: ${f}`));
    const shape = JSON.stringify(heads.map((f) => [f.high, f.one, f.squares, f.counts, f.labels.map((l) => l.word)]));
    if (shapes[w] && shapes[w] !== shape) all.push(`${w}: not the same coming back`);
    if ([620, 801, 900, 1100].includes(w)) two[w] = [0, 1].map((i) => (heads[i].wrapped ? heads[i].high : 0));
    shapes[w] = shape;
    if ([801, 900, 1100, 1440].includes(w)) await h.shot(`prhead-${tree}-${theme}-${w}`);
    if (w === 1600)
      h.check(
        `tree ${tree}: at 1600 px every head is one line with all its parts`,
        heads.every((f, i) => {
          const wide = tree === 'widest';
          return (
            f.one && (wide && i === WIDER ? true : f.counts && ((f.squares && f.labels.every((l) => l.word)) || (wide && !!FILES[i][0])))
          );
        }),
        JSON.stringify(heads),
      );
  }
  h.check(
    `tree ${tree}: from 600 to 1600 px nothing of a head is cut, and the parts give way in order`,
    all.length === 0,
    all.length + ' faults: ' + all.slice(0, 6).join(' | '),
  );
  console.log(`tree ${tree}: heights of the wrapped long added file and long rename (0: one line) ${JSON.stringify(two)}`);
  h.check(`tree ${tree}: the long rename wraps at 620 px, so its two lines are measured`, two[620][1] > 0, JSON.stringify(two));
}

async function theTreeByHand(ctx) {
  const { h } = ctx;
  await h.evaluate(`localStorage.removeItem('agent-monitor.prTreeW'); localStorage.removeItem('agent-monitor.prTreeOpen')`);
  await h.viewport(1440, 900);
  await openTheFiles(ctx);
  const before = await h.evaluate(HEADS);
  await h.evaluate(`document.querySelector('.pr-tree-resize').focus({ preventScroll: true })`);
  await h.key('End');
  await sleep(200);
  const wide = await h.evaluate(HEADS);
  await h.key('Enter');
  await sleep(200);
  const after = await h.evaluate(HEADS);
  const bad = faults(wide, 1440);
  h.check(
    'the tree widened and reset by hand: the heads follow, nothing cut',
    bad.length === 0 && wide[0].wide < before[0].wide && JSON.stringify(after) === JSON.stringify(before),
    JSON.stringify(bad.slice(0, 4)),
  );
}

// What a copy of a selection from one point to another holds. Points: [part, "start" | "end" | offset].
const COPY = `(i, from, to) => {
  const head = document.querySelectorAll('.pr-file-head')[i];
  const point = ([sel, at]) => {
    if (!sel) return [head, 0];
    const n = head.closest('.pr-file').querySelector(sel);
    const texts = document.createTreeWalker(n, NodeFilter.SHOW_TEXT);
    const all = [];
    while (texts.nextNode()) if (texts.currentNode.data) all.push(texts.currentNode);
    if (at === 'start') return [all[0], 0];
    if (at === 'end') return [all.at(-1), all.at(-1).data.length];
    return [all[0], at];
  };
  getSelection().setBaseAndExtent(...point(from), ...point(to));
  let copied = '';
  const read = (e) => (copied = e.defaultPrevented ? e.clipboardData.getData('text/plain') : String(getSelection()));
  addEventListener('copy', read);
  document.execCommand('copy');
  removeEventListener('copy', read);
  getSelection().removeAllRanges();
  return copied;
}`;

async function copiedPaths(ctx) {
  const { h } = ctx;
  // (At 801 px beside the tree the long heads are of two lines.)
  for (const w of [1440, 801, 600]) {
    await h.viewport(w, 900);
    await openTheFiles(ctx);
    if (w === 801)
      h.check(
        'at 801 px the long rename is of two lines',
        await h.evaluate(`document.querySelectorAll('.pr-file-head')[1].hasAttribute('data-wrap')`),
      );
    // (A copy needs the reader's own press; the protocol says there was one.)
    const copy = async (i, from, to) => {
      const expression = `(${COPY})(${i}, ${JSON.stringify(from)}, ${JSON.stringify(to)})`;
      return (await h.page('Runtime.evaluate', { expression, userGesture: true, returnByValue: true })).result.value;
    };
    const wholes = [];
    const across = [];
    for (let i = 0; i < FILES.length; i++) {
      wholes.push(await copy(i, ['.pr-path', 'start'], ['.pr-path', 'end']));
      // From before the path, into the numbers and from the caret's side.
      across.push(await copy(i, ['', 'start'], ['.pr-file-counts', 'end']));
    }
    h.check(
      `at ${w} px a selection of a path copies it whole: markup, double spaces and the top folder`,
      wholes.every((c, i) => c === whole[i]),
      JSON.stringify(wholes.filter((c, i) => c !== whole[i])),
    );
    h.check(
      `at ${w} px a selection that runs on past the path copies the path on one line`,
      across.every((c, i) => c.includes(whole[i])),
      JSON.stringify(across.filter((c, i) => !c.includes(whole[i])).slice(0, 3)),
    );
    const part = await copy(1, ['.pr-dir', 4], ['.pr-path > .pr-path-one:last-child .pr-base', 3]);
    const want = whole[1].slice(4, whole[1].lastIndexOf('/') + 3);
    h.check(
      `at ${w} px a selection from a folder into a name copies that stretch on one line`,
      part === want,
      JSON.stringify([part, want]),
    );
    // On into the lines of the diff: their numbers and signs stay out, as in a copy of the lines alone.
    const lines = await copy(0, ['', 'start'], ['.pr-code', 'end']);
    h.check(
      `at ${w} px a selection from a head into the diff leaves out the line numbers and signs`,
      lines.includes(whole[0]) && lines.includes('export const room = 1;') && !/\+export|^\s*1\s*$|\t1\t/m.test(lines),
      JSON.stringify(lines),
    );
    const counts = await copy(0, ['.pr-file-counts', 'start'], ['.pr-file-counts', 'end']);
    h.check(`at ${w} px a selection beside a path is copied as the browser gives it`, /\+1/.test(counts), JSON.stringify(counts));
  }
  const injected = await h.evaluate(`document.querySelectorAll('.pr-path b, .pr-path i, .pr-path [onerror]').length`);
  h.check('a path with markup is text, never markup', injected === 0, String(injected));
}

Harness.main(async (h) => {
  const ctx = { h, theme: h.opts.theme || 'dark' };
  writeTheDrafts(ctx);
  await start(ctx);
  await theAges(ctx);
  for (const tree of ['shown', 'hidden', 'widest']) await everyWidth(ctx, tree);
  await theTreeByHand(ctx);
  await copiedPaths(ctx);
  h.check('no console error, exception or CSP violation', h.problems.length === 0, JSON.stringify(h.problems.slice(0, 3)));
});
