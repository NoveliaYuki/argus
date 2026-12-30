#!/usr/bin/env node
// Headless browser checks of the PR previews section.
//
//   node test/browser/prpreviews.mjs [--out DIR] [--chrome PATH]
//
// Builds the program into a temporary folder, writes invented drafts and a
// configuration (demo data source, a drafts folder) there, starts the
// program on a free 127.0.0.1 port with every configuration location
// pointed at the temporary folder, and drives Chrome headless (its own
// throw-away profile) over the DevTools protocol: the list, live updates
// when drafts appear, change and vanish, the draft view with both tabs,
// the page's light appearance (no toggle of its own), hostile markdown, phone width, the
// built-in sample shown while no folder is set up, list
// rows (#38), file labels, large files collapsed and a truncated diff
// (#39), keyboard use (#40), that the section's stream closes when hidden,
// and no console errors or CSP violations. With --out it saves
// screenshots there. Everything it started is stopped by process id and
// the temporary folder is removed. Needs Node 22+ and Chrome; no packages.

import { mkdirSync, readFileSync, rmSync, writeFileSync, renameSync, utimesSync } from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { Harness, options, sleep, setAppearance, VISIBLE_EXPR, VISIBLE_CHECK, PAGE_STATE_EXPR } from './lib/harness.mjs';

const { theme: THEME } = options();

// The harness of this run (set by Harness.main at the end of the file) and
// its helpers under the short names this file's checks use.
let h;
const check = (name, ok, detail) => h.check(name, ok, detail);
const page = (method, params) => h.page(method, params);
const evaluate = (expr) => h.evaluate(expr);
const until = (expr, ms = 10000, step = 150) => h.until(expr, ms, step);
const viewport = (width, height) => h.viewport(width, height);
const shot = (name) => h.shot(name);

async function click(x, y) {
  await page('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', pointerType: 'mouse' });
  await page('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1, pointerType: 'mouse' });
  await page('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1, pointerType: 'mouse' });
}

// The contrast audit (lib/harness.mjs) of what is on screen.
async function audit(state) {
  await h.audit(state);
}

async function clickOn(sel) {
  const c = await evaluate(
    `(() => { const n = document.querySelector(${JSON.stringify(sel)}); if (!n) return null; n.scrollIntoView({ block: 'center' }); const r = n.getBoundingClientRect(); return [r.left + Math.min(r.width / 2, 40), r.top + r.height / 2]; })()`,
  );
  if (!c) throw new Error('nothing to click: ' + sel);
  await click(c[0], c[1]);
}

// A real key press; Enter also types its character (that is what activates
// links and buttons), modifiers: 8 = Shift.
async function key(k, code, keyCode, modifiers = 0) {
  const text = k === 'Enter' ? '\r' : undefined;
  await page('Input.dispatchKeyEvent', {
    type: text ? 'keyDown' : 'rawKeyDown',
    key: k,
    code,
    windowsVirtualKeyCode: keyCode,
    modifiers,
    text,
  });
  await page('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: keyCode, modifiers });
}

let drafts; // the folder of the invented drafts (in the harness's temporary folder)
const iso = (agoMs) => new Date(Date.now() - agoMs).toISOString().replace(/\.\d+Z$/, 'Z');

const exampleBody = `## Summary

An invented **sample** change with \`inline code\`, a [reference](https://example.com/docs) and these items:

- [x] unit tests pass
- [ ] docs reviewed

| Step | State |
| --- | --- |
| build | done |

> A short remark.

\`\`\`go
return nil
\`\`\`
`;

const exampleDiff = `diff --git a/docs/example.md b/docs/example.md
index 1111111..2222222 100644
--- a/docs/example.md
+++ b/docs/example.md
@@ -1,3 +1,3 @@
 # Notes
-first draft
+second draft
 closing words
diff --git a/docs/wide.txt b/docs/wide.txt
new file mode 100644
--- /dev/null
+++ b/docs/wide.txt
@@ -0,0 +1,2 @@
+${'a very long line that must scroll inside the panel, '.repeat(8)}
+short
`;

const hostileBody = `# Hostile input

<script>window.__pwned = 1</script>
<img src="https://example.com/track.png" onerror="window.__pwned = 2">
<a href="javascript:window.__pwned=3">raw link</a>

[click me](javascript:window.__pwned=4) and [data](data:text/html,hi) and [ok](https://example.com/ok)

![a picture](https://example.com/picture.png)

<iframe src="https://example.com"></iframe>

\`<b onmouseover="x">\` and **<i>bold html</i>**

${'*'.repeat(500)}[${'['.repeat(300)}
`;

function writeDraft(id, meta, body, diff, { built = true } = {}) {
  const tmp = path.join(drafts, '.' + id + '.tmp');
  mkdirSync(tmp, { recursive: true });
  writeFileSync(path.join(tmp, 'body.md'), body);
  writeFileSync(path.join(tmp, 'diff.patch'), diff);
  writeFileSync(path.join(tmp, 'draft.json'), typeof meta === 'string' ? meta : JSON.stringify(meta, null, 2));
  if (built) renameSync(tmp, path.join(drafts, id));
}

function meta(over) {
  return Object.assign(
    {
      format: 'pr-draft/1',
      title: 'docs: explain the example settings',
      repo: 'example/sample',
      base: 'main',
      head: 'docs/example-settings',
      commit: 'abc1234def5678abc1234def5678abc1234def56',
      state: 'ready',
      created: iso(60e3),
    },
    over,
  );
}

function setupDrafts() {
  mkdirSync(drafts, { recursive: true });
  writeDraft('example-settings', meta(), exampleBody, exampleDiff);
  writeDraft(
    'tidy-notes',
    meta({
      title: 'chore: tidy the release notes',
      repo: 'example/tools',
      head: 'chore/tidy-notes',
      state: 'discarded',
      created: iso(19 * 3600e3),
      pr_url: 'https://example.org/example/sample/pull/9',
    }),
    'Tidy.\n',
    exampleDiff,
  );
  writeDraft(
    'approved-one',
    meta({
      title: 'fix: keep the cache small',
      head: 'fix/cache-size',
      state: 'approved',
      created: iso(3 * 3600e3),
      updated: iso(2 * 3600e3),
    }),
    'Fixes the cache.\n',
    exampleDiff,
  );
  writeDraft(
    'opened-one',
    meta({
      title: 'feat: add a gentle retry',
      head: 'feat/retry',
      state: 'opened',
      created: iso(26 * 3600e3),
      pr_url: 'https://github.com/example/sample/pull/7',
    }),
    'Retry.\n',
    exampleDiff,
  );
  writeDraft(
    'hostile-input',
    meta({ title: '<img src=x onerror="window.__pwned=9"> title as text', head: 'test/hostile', created: iso(4 * 3600e3) }),
    hostileBody,
    exampleDiff,
  );
  writeDraft('broken-json', '{"format": "pr-draft/1", "title": ', 'x', 'x');
  writeDraft('still-building', meta(), 'x', 'x', { built: false });
  mkdirSync(path.join(drafts, 'Not A Valid Id'));
}

// The colour a token of web/app/tokens.css resolves to now (in the page's theme).
const tok = (name) =>
  `(() => { const p = document.createElement('span'); p.style.color = 'var(${name})'; document.body.append(p); const v = getComputedStyle(p).color; p.remove(); return v; })()`;
const rgb = (sel, prop) => `getComputedStyle(document.querySelector(${JSON.stringify(sel)}))[${JSON.stringify(prop)}]`;

async function start(bin, env, cfgArgs) {
  const { child, base } = await h.serve(bin, cfgArgs, 0, env || {});
  return { server: child, base };
}

// The project filter (invented projects and drafts, 12 configured)

const hex = (i) => {
  const h = (i * 29) % 360,
    f = (n) => {
      const k = (n + h / 30) % 12;
      return Math.round(255 * (0.6 - 0.25 * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
    };
  return '#' + [f(0), f(8), f(4)].map((v) => v.toString(16).padStart(2, '0')).join('');
};
const pk = (i) => 'proj' + String(i).padStart(2, '0');
const barExpr = `(() => {
  const bar = document.querySelector('.pr-bar'), br = bar.getBoundingClientRect();
  const kids = [...bar.children].filter((n) => !n.hidden && n.getBoundingClientRect().width > 0 && getComputedStyle(n).display !== 'none');
  const rs = kids.map((n) => n.getBoundingClientRect());
  let overlap = false;
  for (let i = 0; i < rs.length; i++) for (let j = i + 1; j < rs.length; j++) { const a = rs[i], b = rs[j]; if (a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5) overlap = true; }
  const mid = rs.length ? (rs[0].top + rs[0].bottom) / 2 : 0;
  const chips = [...bar.querySelectorAll('.pr-chip')];
  const cr = bar.querySelector('.pr-chips').getBoundingClientRect();
  const vis = chips.filter((c) => !c.hidden && getComputedStyle(bar.querySelector('.pr-chips')).display !== 'none');
  const more = bar.querySelector('.pr-chipmore');
  return {
    oneRow: rs.every((r) => Math.abs((r.top + r.bottom) / 2 - mid) < 20) && br.height < 60,
    overlap, inside: rs.every((r) => r.left >= br.left - 0.5 && r.right <= br.right + 0.5),
    scrollX: document.scrollingElement.scrollWidth <= document.scrollingElement.clientWidth,
    chipsClipped: vis.some((c) => c.getBoundingClientRect().right > cr.right + 0.5),
    shown: vis.map((c) => c.dataset.project), folded: chips.filter((c) => c.hidden).map((c) => c.dataset.project),
    moreText: more && !more.hidden ? more.querySelector('button').textContent : '',
    moreItems: more && more.dataset.folded ? more.dataset.folded.split(' ') : [],
    seg: !!bar.querySelector('.pr-seg') && getComputedStyle(bar.querySelector('.pr-seg')).display !== 'none',
    menus: [...bar.querySelectorAll('.pr-menu2')].filter((m) => getComputedStyle(m).display !== 'none').map((m) => m.querySelector('button').textContent.trim())
  };
})()`;

async function aSecondProgramOfProjects(ctx) {
  const { bin } = ctx;
  const dir = path.join(h.work, 'drafts2');
  mkdirSync(dir, { recursive: true });
  const projects = [],
    bots = [{ id: 'top', name: 'Top', role: 'coordinator' }];
  for (let i = 0; i < 12; i++) {
    projects.push({
      key: pk(i),
      label: 'Project ' + String(i + 1).padStart(2, '0') + (i === 3 ? ' with a long name' : ''),
      color: hex(i),
      repos: ['acme/' + pk(i)],
    });
    bots.push({ id: 'bot' + i, name: 'Bot ' + (i + 1), parent: 'top', project: pk(i), role: 'builder' });
  }
  const cfg = path.join(h.work, 'config-projects.json');
  writeFileSync(
    cfg,
    JSON.stringify({ version: 1, source: { kind: 'demo' }, prDrafts: { dir, author: 'example-owner' }, projects, bots }, null, 2),
  );
  // A stand-in for github.com that serves a 1x1 PNG for the configured login
  // (the program fetches it itself and serves it from its own address).
  const tinyPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  const fake = http.createServer((req, res) => {
    if (/** @type {string} */ (req.url).startsWith('/example-owner.png?size=80')) {
      res.writeHead(200, { 'Content-Type': 'image/png', ETag: '"t1"' });
      res.end(tinyPng);
    } else {
      res.writeHead(404);
      res.end();
    }
  });
  await /** @type {Promise<void>} */ (new Promise((r) => fake.listen(0, '127.0.0.1', r)));
  const second = await start(
    bin,
    Object.assign(
      {},
      { AGENT_MONITOR_AVATAR_ENDPOINT: 'http://127.0.0.1:' + /** @type {import('node:net').AddressInfo} */ (fake.address()).port },
    ),
    ['-config', cfg],
  );
  const saved = drafts;
  drafts = dir;
  Object.assign(ctx, { dir, fake, second, saved });
}

async function theProjectHelpers(ctx) {
  const { dir, second } = ctx;
  const fill = (withDrafts, { other = false } = {}) => {
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    const states = ['ready', 'approved', 'opened', 'discarded'];
    withDrafts.forEach((p, n) => {
      for (let k = 0; k < 1 + (n % 2); k++)
        writeDraft(
          `d${p}-${k}`,
          meta({
            title: `change ${p} number ${k}`,
            repo: 'acme/' + pk(p),
            head: `feat/p${p}-${k}`,
            state: states[(n + k) % 4],
            created: iso((n * 3 + k + 1) * 3600e3),
          }),
          'x\n',
          exampleDiff,
        );
    });
    if (other)
      writeDraft(
        'loose-one',
        meta({ title: 'change in a repository no project names', repo: 'acme/elsewhere', head: 'feat/loose' }),
        'x\n',
        exampleDiff,
      );
  };
  const rowsNow = () => evaluate(`document.querySelectorAll('.pr-row').length`);
  const go = async (nRows) => {
    await page('Page.navigate', { url: second.base + '#/pr-previews' });
    return until(`document.querySelectorAll('.pr-row').length === ${nRows}`, 12000);
  };
  const chipTexts = () => evaluate(`[...document.querySelectorAll('.pr-chip')].map((c) => c.textContent)`);
  await viewport(1470, 900);
  Object.assign(ctx, { fill, rowsNow, go, chipTexts });
}

// 0 projects with drafts: every draft is in no project: no filter at all.
async function noneAndOneProject(ctx) {
  const { fill, go, chipTexts } = ctx;
  fill([], { other: true });
  check(
    'drafts only of unknown repositories: no project filter',
    (await go(1)) &&
      (await evaluate(`!document.querySelector('.pr-chip') && getComputedStyle(document.querySelector('.pr-chips')).display === 'none'`)),
  );
  fill([5]);
  check(
    'only one project has drafts: no project filter (and not the 11 projects without)',
    (await go(1)) &&
      (await evaluate(
        `!document.querySelector('.pr-chip') && getComputedStyle(document.querySelector('.pr-chips')).display === 'none' && getComputedStyle(document.querySelector('.pr-bar .pr-seg')).display !== 'none'`,
      )),
  );
  fill([5], { other: true });
  await until(`document.querySelectorAll('.pr-row').length === 2`, 9000);
  const t1 = await chipTexts();
  check(
    'one project plus drafts matching none: "All projects", the project and "Other"',
    t1.length === 3 && /^All projects/.test(t1[0]) && /^Project 06/.test(t1[1]) && /^Other/.test(t1[2]),
    JSON.stringify(t1),
  );
}

// 2 projects, 6th and 2nd configured: chips in the tree's order, counts only when not zero.
async function twoProjects(ctx) {
  const { fill, go, chipTexts } = ctx;
  fill([5, 1]);
  check('two projects with drafts', await go(3));
  const t2 = await chipTexts();
  check(
    'chips: All projects, then only the projects with drafts, in the configured order, with counts',
    t2.length === 3 &&
      /^All projects3$/.test(t2[0]) &&
      /^Project 022$/.test(t2[1]) &&
      /^Project 061$/.test(t2[2]) &&
      !t2.some((t) => /Project (01|03|04)/.test(t)),
    JSON.stringify(t2),
  );
  check(
    "a colour dot per project chip, the project's own colour",
    await evaluate(
      `[...document.querySelectorAll('.pr-chip[data-project]')].filter((c) => c.dataset.project).every((c) => { const d = c.querySelector('.pr-pdot'); return d && getComputedStyle(d).backgroundColor !== 'rgba(0, 0, 0, 0)'; })`,
    ),
  );
  await shot('pr-list-two-projects');
  check(
    'the count says how many are open',
    await evaluate(
      `/^\\d+ waiting$|^No drafts waiting$/.test(document.querySelector('#topbar [data-page="pr-previews"] .section-extra').textContent)`,
    ),
  );
  await clickOn('.pr-chip[data-project="' + pk(5) + '"]');
  check(
    'choosing a project lists its drafts only',
    await until(
      `document.querySelectorAll('.pr-row').length === 1 && document.querySelector('.pr-row .pr-repo').textContent === 'acme/${pk(5)}'`,
      3000,
    ),
  );
}

async function aPickKeptOverAReload(ctx) {
  const { rowsNow } = ctx;
  await clickOn('.pr-seg [data-seg="closed"]');
  const combo = await until(
    `[...document.querySelectorAll('.pr-row')].every((r) => r.dataset.state === 'discarded' && r.querySelector('.pr-repo').textContent === 'acme/${pk(5)}')`,
    3000,
  );
  check('the project and state filters combine', combo, await rowsNow());
  await page('Page.reload');
  await until(`!!document.querySelector('.pr-chip')`, 10000);
  check(
    'both filters are remembered per viewer',
    await evaluate(
      `document.querySelector('.pr-chip[aria-pressed="true"]').dataset.project === '${pk(5)}' && document.querySelector('.pr-seg [aria-checked="true"]').dataset.seg === 'closed'`,
    ),
    await evaluate(
      `[...document.querySelectorAll('.pr-chip[aria-pressed=true]')].map((c) => c.dataset.project).join() + '/' + localStorage.length`,
    ),
  );
  await clickOn('.pr-chip[data-project=""]');
  await clickOn('.pr-seg [data-seg="all"]');
}

async function eightProjects(ctx) {
  const { fill, go, chipTexts } = ctx;
  fill([0, 2, 3, 4, 6, 7, 9, 11]);
  const total = 8 + 4;
  check('eight projects with drafts: a list of their drafts', await go(total));
  const allChips = await chipTexts();
  check('eight project chips plus "All projects", none for the four without drafts', allChips.length === 9, JSON.stringify(allChips));
  Object.assign(ctx, { total });
}

const allOnOneRow = (b) => b.oneRow && !b.overlap && b.inside && b.scrollX && !b.chipsClipped;

async function theChipsAt(w) {
  await viewport(w, 900);
  await sleep(350);
  const b = await evaluate(barExpr);
  const compact = w < 600;
  const good = allOnOneRow(b);
  check(`at ${w} px: one row, no overlap, nothing clipped or scrolling sideways`, good, JSON.stringify(b));
  let folded = false;
  if (compact) await theTwoCompactMenus(w, b);
  else folded = await theChipsThatFit(w, b);
  await shot('pr-list-eight-' + w);
  if (w === 1470 || w === 700 || w === 390) await audit(`the list with eight project chips at ${w}`);
  return folded;
}

async function theTwoCompactMenus(w, b) {
  check(
    `at ${w} px: two compact menus (Project, State), no chips`,
    b.menus.length === 2 && /^Project/.test(b.menus[0]) && /^State/.test(b.menus[1]) && b.shown.length === 0 && !b.seg,
    JSON.stringify(b),
  );
}

// Says whether some chips were folded away.
async function theChipsThatFit(w, b) {
  const foldedOk =
    b.folded.length === 0
      ? b.moreText === ''
      : b.moreText === '+' + b.folded.length && JSON.stringify(b.moreItems) === JSON.stringify(b.folded);
  check(
    `at ${w} px: the chips that do not fit are in the "+n" menu, the others show`,
    foldedOk && b.shown.length + b.folded.length === 9 && (b.shown.length === 0 || b.shown[0] === '') && b.seg && b.menus.length === 0,
    JSON.stringify(b),
  );
  return b.folded.length > 0;
}

async function theChipsAtEveryWidth() {
  let sawFold = false;
  for (const w of [1470, 1280, 1100, 960, 820, 700, 600, 480, 390]) if (await theChipsAt(w)) sawFold = true;
  check('the narrower widths fold chips into the "+n" menu', sawFold);
}

// A reading of the drafts (a title changed in the folder) that leaves the items
// of an open menu as they are does not draw them anew: they stay the same nodes.
function aReadingUnderAMenu(ctx) {
  const { dir } = ctx;
  let retold = 0;
  const readingUnderMenu = async (menu) => {
    await clickOn(menu + ' button');
    await evaluate(`(window.__items = [...document.querySelectorAll('${menu} .gh-menu-item')], true)`);
    const file = path.join(dir, 'd0-0', 'draft.json'),
      title = 'told again ' + ++retold;
    writeFileSync(file + '.tmp', JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), title }));
    renameSync(file + '.tmp', file);
    const read = await until(`[...document.querySelectorAll('.pr-row-title')].some((n) => n.textContent === '${title}')`, 9000);
    const got = await evaluate(
      `({ open: !document.querySelector('${menu} .gh-menu-pop').hidden, items: __items.length, kept: __items.filter((n) => n.isConnected).length })`,
    );
    await clickOn(menu + ' button');
    return { read, ...got, ok: read && got.open && got.items > 0 && got.kept === got.items };
  };
  Object.assign(ctx, { readingUnderMenu });
}

// The fold menu picks a project; the compact menus pick project and state.
async function theFoldMenu(ctx) {
  const { readingUnderMenu } = ctx;
  await viewport(700, 900);
  await sleep(350);
  const foldKey = await evaluate(`(() => { const m = document.querySelector('.pr-chipmore'); return m && !m.hidden ? 'yes' : ''; })()`);
  check('at 700 px the "+n" menu is there to choose from', foldKey === 'yes');
  if (foldKey) {
    const kept = await readingUnderMenu('.pr-chipmore');
    check('a reading of the drafts leaves the items of the open "+n" menu alone', kept.ok, JSON.stringify(kept));
    await clickOn('.pr-chipmore button');
    const first = await evaluate(
      `(() => { const i = document.querySelector('.pr-chipmore .gh-menu-item:not([data-value=""])'); return i ? i.dataset.value : ''; })()`,
    );
    await clickOn('.pr-chipmore .gh-menu-item:not([data-value=""])');
    check(
      'a project chosen in the "+n" menu filters the list',
      await until(
        `document.querySelectorAll('.pr-row').length > 0 && [...document.querySelectorAll('.pr-row')].every((r) => r.querySelector('.pr-repo').textContent === 'acme/${first}')`,
        3000,
      ),
      first,
    );
    await clickOn('.pr-chip[data-project=""]');
  }
}

async function theMenusOnAPhone(ctx) {
  const { total, readingUnderMenu } = ctx;
  await viewport(390, 844);
  await sleep(350);
  const kept = await readingUnderMenu('.pr-menu2[data-menu="project"]');
  check('a reading of the drafts leaves the items of the open Project menu alone', kept.ok, JSON.stringify(kept));
  await clickOn('.pr-menu2[data-menu="project"] button');
  await clickOn(`.pr-menu2 .gh-menu-item[data-value="${pk(2)}"]`);
  await until(`document.querySelectorAll('.pr-row').length > 0 && document.querySelectorAll('.pr-row').length < ${total}`, 3000);
  await clickOn('.pr-menu2[data-menu="state"] button');
  await clickOn('.pr-menu2[data-menu="state"] .gh-menu-item[data-value="open"]');
  check(
    'below 600 px the Project and State menus combine',
    await until(
      `[...document.querySelectorAll('.pr-row')].every((r) => r.querySelector('.pr-repo').textContent === 'acme/${pk(2)}' && ['ready', 'approved'].includes(r.dataset.state))`,
      3000,
    ),
  );
  await shot('pr-list-menus-390');
  await clickOn('.pr-menu2[data-menu="project"] button');
  await clickOn('.pr-menu2 .gh-menu-item[data-value=""]');
  await clickOn('.pr-menu2[data-menu="state"] button');
  await clickOn('.pr-menu2[data-menu="state"] .gh-menu-item[data-value="all"]');
  await viewport(1470, 900);
}

// The author is the GitHub account, never a bot.
async function theAuthorOnTheRow(ctx) {
  const { fill, go } = ctx;
  fill([5]);
  await go(1);
  check(
    'the list row names the configured GitHub login as the author, never a bot',
    await evaluate(
      `(() => { const m = document.querySelector('.pr-row .gh-row-meta').textContent; return /ago by example-owner/.test(m) && !/bot/i.test(m); })()`,
    ),
    await evaluate(`document.querySelector('.pr-row .gh-row-meta').textContent`),
  );
  await clickOn('.pr-row .pr-row-link');
  await until(`!!document.querySelector('.pr-desc-head')`, 8000);
  check(
    'the page timeline shows the login with an initial avatar (no remote image: the CSP stays)',
    await evaluate(
      `document.querySelector('.pr-desc-head strong').textContent === 'example-owner' && document.querySelector('.pr-conversation .gh-avatar').textContent === 'EO' && !/Drafting bot/.test(document.body.textContent)`,
    ),
  );
  check(
    "the avatar is the picture the server fetched, served from the page's own address (the CSP is unchanged)",
    await until(
      `(() => { const i = document.querySelector('.pr-conversation .pr-avatar-img'); return !!i && !i.hidden && i.naturalWidth > 0 && new URL(i.src).origin === location.origin && i.getAttribute('src') === '/api/avatar/author.png' && document.querySelector('.pr-conversation .gh-avatar').classList.contains('has-picture'); })()`,
      8000,
    ),
  );
  check(
    'the picture is served as a PNG by the program',
    await evaluate(`fetch('/api/avatar/author.png').then((r) => r.headers.get('content-type') === 'image/png' && r.ok)`),
  );
  check(
    'the sidebar shows the project colour dot beside the repository',
    await evaluate(`!!document.querySelector('.pr-sidebar .pr-pdot')`),
  );
}

// Leave the page before the server stops: its two event streams would
// otherwise retry against the dead port and log a refused connection.
async function leaveTheSecondProgram(ctx) {
  const { fake, second } = ctx;
  await page('Page.navigate', { url: 'about:blank' });
  await h.stopChild(second.server);
  fake.close();
}

// A project (or part) marked prPreviews keeps a chip with no drafts; a
// part's repos count for its project.
async function aProjectFlaggedByTheSetting(ctx) {
  const { bin, dir, saved, chipTexts } = ctx;
  const cfg3 = path.join(h.work, 'config-flag.json');
  writeFileSync(
    cfg3,
    JSON.stringify(
      {
        version: 1,
        source: { kind: 'demo' },
        prDrafts: { dir },
        projects: [
          { key: 'alpha', label: 'Alpha', color: '#4fd1c5', prPreviews: true },
          {
            key: 'beta',
            label: 'Beta',
            color: '#e0af68',
            parts: [
              { key: 'web', label: 'Web', repos: ['acme/' + pk(5)] },
              { key: 'app', label: 'App' },
            ],
          },
          { key: 'gamma', label: 'Gamma', color: '#c4a7e7' },
        ],
        bots: [
          { id: 'top', name: 'Top', role: 'coordinator' },
          { id: 'b1', name: 'B1', parent: 'top', project: 'alpha', role: 'builder' },
          { id: 'b2', name: 'B2', parent: 'top', project: 'beta', part: 'web', role: 'builder' },
          { id: 'b3', name: 'B3', parent: 'top', project: 'beta', part: 'app', role: 'builder' },
          { id: 'b4', name: 'B4', parent: 'top', project: 'gamma', role: 'builder' },
        ],
      },
      null,
      2,
    ),
  );
  const third = await start(bin, null, ['-config', cfg3]);
  await page('Page.navigate', { url: third.base + '#/pr-previews' });
  await until(`document.querySelectorAll('.pr-row').length === 1`, 12000);
  const t3 = await chipTexts();
  check(
    "a project marked prPreviews has a chip without drafts; a part's repos belong to its project; an unflagged project without drafts has none; no author set shows the repository owner",
    t3.length === 3 &&
      /^All projects/.test(t3[0]) &&
      t3[1] === 'Alpha' &&
      /^Beta1$/.test(t3[2]) &&
      (await evaluate(`/ago by acme/.test(document.querySelector('.pr-row .gh-row-meta').textContent)`)),
    JSON.stringify(t3),
  );
  await shot('pr-list-flagged-project');
  drafts = saved;
}

async function projectFilterChecks(bin) {
  const ctx = { bin };
  await aSecondProgramOfProjects(ctx);
  await theProjectHelpers(ctx);
  await noneAndOneProject(ctx);
  await twoProjects(ctx);
  await aPickKeptOverAReload(ctx);
  await eightProjects(ctx);
  await theChipsAtEveryWidth();
  aReadingUnderAMenu(ctx);
  await theFoldMenu(ctx);
  await theMenusOnAPhone(ctx);
  await theAuthorOnTheRow(ctx);
  await leaveTheSecondProgram(ctx);
  await aProjectFlaggedByTheSetting(ctx);
}

async function startWithTheDrafts(ctx) {
  drafts = path.join(h.work, 'drafts');
  setupDrafts();
  const bin = h.build();
  const cfgFile = path.join(h.work, 'config.json');
  writeFileSync(
    cfgFile,
    JSON.stringify(
      {
        version: 1,
        source: { kind: 'demo' },
        prDrafts: { dir: drafts },
        bots: [
          { id: 'conductor', name: 'Conductor', role: 'coordinator' },
          { id: 'scribe', name: 'Scribe', parent: 'conductor', role: 'builder' },
        ],
      },
      null,
      2,
    ),
  );
  const { base } = await h.serve(bin, ['-config', cfgFile]);
  console.log('program: ' + base);

  const requests = [];
  await h.browser({
    ready: false,
    onMessage: (msg) => {
      if (msg.method === 'Network.requestWillBeSent') requests.push(msg.params.request.url);
    },
  });
  const problems = h.problems;
  // Test hook: while sessionStorage.__blankRich is '1' the rich version of a
  // description is blanked, so the page uses its plain fallback (the plain
  // renderer's own checks below look at that).
  await page('Page.addScriptToEvaluateOnNewDocument', {
    source: `(() => {
  const real = window.fetch.bind(window);
  window.fetch = async (...a) => {
    const r = await real(...a);
    let blank = false;
    try { blank = sessionStorage.getItem('__blankRich') === '1'; } catch (e) { /* none */ }
    if (!blank || !String(a[0] && a[0].url || a[0]).includes('/api/prdrafts/draft/')) return r;
    try {
      const j = await r.clone().json();
      if (j && typeof j === 'object' && 'bodyGithub' in j) { j.bodyGithub = ''; return new Response(JSON.stringify(j), { status: r.status, headers: r.headers }); }
    } catch (e) { /* as it is */ }
    return r;
  };
})()`,
  });
  await page('Network.enable');
  Object.assign(ctx, { bin, base, requests, problems });
}

// A record of every EventSource the page opens.
async function recordTheStreams() {
  await page('Page.addScriptToEvaluateOnNewDocument', {
    source: `(() => {
      const Real = window.EventSource;
      window.__amStreams = [];
      window.EventSource = function (url, init) {
        const es = new Real(url, init);
        window.__amStreams.push(es);
        return es;
      };
      window.EventSource.prototype = Real.prototype;
      Object.assign(window.EventSource, { CONNECTING: 0, OPEN: 1, CLOSED: 2 });
    })();`,
  });
}

async function openTheList(ctx) {
  const { base } = ctx;
  await viewport(1470, 900);
  await page('Page.navigate', { url: base + '#/pr-previews' });
  check(
    'the list appears',
    await until(`document.querySelectorAll('.pr-row').length === 7`, 15000),
    await evaluate(`document.querySelectorAll('.pr-row').length`).catch(() => ''),
  );
  check(VISIBLE_CHECK, await evaluate(VISIBLE_EXPR), JSON.stringify(await evaluate(PAGE_STATE_EXPR)));
  const list = await evaluate(`(() => {
    const rows = [...document.querySelectorAll('.pr-row')];
    return {
      ids: rows.map((r) => r.dataset.id),
      titles: rows.map((r) => (r.querySelector('.pr-row-title') || {}).textContent),
      badges: rows.map((r) => r.querySelector('.pr-badge').textContent),
      chips: rows.map((r) => (r.querySelector('.pr-branch') || {}).textContent || ''),
      extra: document.querySelector('#topbar [data-page="pr-previews"] .section-extra').textContent,
      rail: document.querySelector('.rail-link[href="#/pr-previews"]').getAttribute('aria-current'),
      bad: (document.querySelector('.pr-row[data-id="broken-json"] .pr-problem') || {}).textContent || '',
      toggle: [...[...document.querySelectorAll('#topbar [data-page="pr-previews"] button')].filter((b) => /dark|light|theme/i.test(b.textContent + ' ' + b.getAttribute('aria-label'))), ...document.querySelectorAll('.pr-theme, .pr-theme-btn')].map((b) => b.textContent)
    };
  })()`);
  Object.assign(ctx, { list });
}

function eachRowOfTheList(ctx) {
  const { list } = ctx;
  check(
    'newest first, with state badges and branch chips',
    list.ids.indexOf('example-settings') < list.ids.indexOf('approved-one') &&
      list.ids.indexOf('approved-one') < list.ids.indexOf('tidy-notes') &&
      list.badges.includes('Draft') &&
      list.badges.includes('Closed') &&
      list.badges.includes('Approved') &&
      list.badges.includes('Opened') &&
      !list.badges.includes('Merged') &&
      list.chips.includes('docs/example-settings'),
    JSON.stringify(list),
  );
  check(
    'header says how many drafts wait (ready or approved), the total in the tooltip, and the rail marks the section',
    list.extra === '3 waiting' && list.rail === 'page',
    list.extra + ' ' + list.rail,
  );
  check('an unreadable draft is listed with its reason', list.badges.includes('Unreadable') && /not valid JSON/.test(list.bad), list.bad);
}

async function unreadableDraftsAndAges(ctx) {
  const { list } = ctx;
  const badAge = await evaluate(`(document.querySelector('.pr-row[data-id="Not A Valid Id"] .pr-age') || {}).textContent`);
  check('a badly named folder is listed as unreadable with a sensible age', /^\d+[sm]$/.test(badAge || ''), String(badAge));
  check('a draft still being built (dot-folder) is not listed', !list.ids.some((id) => id.startsWith('.')));
  check(
    'a hostile title is shown as text',
    list.titles.includes('<img src=x onerror="window.__pwned=9"> title as text') &&
      !(await evaluate(`!!document.querySelector('.pr-row img')`)),
  );
  check(
    'a row: meta line with repository, age, author and the branch pair; only the state pill at the right',
    await evaluate(
      `(() => { const r = document.querySelector('.pr-row[data-id="example-settings"]'); return r.querySelectorAll('.gh-row-meta .pr-branch').length === 2 && r.querySelectorAll('.gh-row-side > *').length === 1 && r.querySelector('.gh-row-side .pr-badge') !== null; })()`,
    ),
  );
  const verbs = await evaluate(
    `[...document.querySelectorAll('.pr-row[data-state]')].map((r) => r.dataset.id + ':' + (/· (drafted|opened) \\d+[smhd] ago/.exec(r.querySelector('.gh-row-meta').textContent) || [])[1])`,
  );
  check(
    'a draft says when it was drafted, in every state: when it was opened is not known',
    verbs.sort().join() === 'approved-one:drafted,example-settings:drafted,hostile-input:drafted,opened-one:drafted,tidy-notes:drafted',
    JSON.stringify(verbs),
  );
  check(
    'the list shares the page gutter (no centred column): full width with 48px on both sides, on the left where the back button of a draft stands',
    await evaluate(
      `(() => { const p = document.querySelector('.pr-list-page'), c = getComputedStyle(p), bx = document.querySelector('.pr-listbox').getBoundingClientRect(), b = document.querySelector('#section-pr-previews .section-body').getBoundingClientRect(); return c.paddingLeft === '48px' && Math.round(bx.left - b.left) === 48 && Math.round(b.right - bx.right) === 48; })()`,
    ),
  );
  check('the section has no Dark/Light toggle of its own', list.toggle.length === 0, list.toggle.join());
  if (!THEME)
    check(
      'Dark is the default theme',
      (await evaluate(`document.documentElement.dataset.theme !== 'light'`)) && (await evaluate(tok('--bg-main'))) === 'rgb(28, 33, 40)',
    );
  await shot('pr-list-dark');
  await audit('the list');
}

// Every row has title, repository, head branch, state badge and age.
async function theRowsAsGitHubs() {
  const rowFields = await evaluate(`[...document.querySelectorAll('.pr-row:not(.pr-row-bad)')].map((r) => [
    r.querySelector('.pr-row-title').textContent, r.querySelector('.pr-repo').textContent, r.querySelector('.pr-branch').textContent,
    r.querySelector('.pr-badge').textContent, r.querySelector('.pr-age').textContent])`);
  check(
    'each row: title, repository, head branch, state badge and age',
    rowFields.length === 5 &&
      rowFields.every(
        (f) =>
          f[0] &&
          /^example\/(sample|tools)$/.test(f[1]) &&
          f[2].includes('/') &&
          ['Draft', 'Approved', 'Opened', 'Closed'].includes(f[3]) &&
          /^\d+[smhd]$/.test(f[4]),
      ),
    JSON.stringify(rowFields),
  );

  const pills = await evaluate(
    `Object.fromEntries([...document.querySelectorAll('.pr-row:not(.pr-row-bad)')].map((r) => [r.dataset.id, r.querySelector('.pr-badge').className.match(/is-(draft|open|opened|merged|closed)(?![a-z])/)[1]]))`,
  );
  check(
    'state pills: ready = Draft grey, approved = Approved green, opened = Opened purple (nothing says it was merged), discarded = Closed red',
    pills['example-settings'] === 'draft' &&
      pills['approved-one'] === 'open' &&
      pills['opened-one'] === 'opened' &&
      pills['tidy-notes'] === 'closed',
    JSON.stringify(pills),
  );
  const tabsNow = await evaluate(`[...document.querySelectorAll('.pr-seg [data-seg]')].map((b) => b.textContent).join()`);
  check(
    'the state filter is one compact segmented control (All, Waiting = ready and approved, On GitHub = opened, Closed = discarded)',
    tabsNow === 'All,Waiting,On GitHub,Closed',
    tabsNow,
  );
  check(
    'the header tooltip carries the total',
    (await evaluate(`document.querySelector('#topbar [data-page="pr-previews"] .section-extra').title`)) === '7 drafts in all',
  );
  check(
    'the title stands alone in the bar: "PR previews", shown, with no subtitle',
    await evaluate(
      `(() => { const p = document.querySelector('#topbar [data-page="pr-previews"]'), t = p.querySelector('.section-title'); return t.textContent === 'PR previews' && t.getClientRects().length > 0 && !p.querySelector('.gh-pagehead-sub') && !/Prepared by the bots/.test(document.body.textContent); })()`,
    ),
  );
  check(
    'no project filter while the configuration has no project with repositories',
    await evaluate(`!document.querySelector('.pr-chip') && getComputedStyle(document.querySelector('.pr-chips')).display === 'none'`),
  );
}

async function stateTabsAndSorting() {
  await clickOn('.pr-seg [data-seg="open"]');
  check(
    'the Waiting tab lists ready and approved drafts only',
    await until(
      `document.querySelectorAll('.pr-row').length === 3 && [...document.querySelectorAll('.pr-row')].every((r) => ['ready', 'approved'].includes(r.dataset.state))`,
      3000,
    ),
  );
  await clickOn('.pr-seg [data-seg="all"]');
  await evaluate(
    `(() => { const i = document.querySelector('.pr-list-page input[type=search]'); i.focus(); i.value = 'cache'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`,
  );
  check(
    'the search field filters the list',
    await until(
      `document.querySelectorAll('.pr-row').length === 1 && document.querySelector('.pr-row').dataset.id === 'approved-one'`,
      3000,
    ),
  );
  await evaluate(
    `(() => { const i = document.querySelector('.pr-list-page input[type=search]'); i.value = 'zzzz-no-such-draft'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`,
  );
  const emptyList = await h.sadSlimes('.pr-empty');
  check('a list with nothing to show draws the sad face, at rest, under the pointer and after a click', emptyList.ok, emptyList.detail);
  await shot('pr-empty-state');
  await evaluate(
    `(() => { const i = document.querySelector('.pr-list-page input[type=search]'); i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); i.blur(); })()`,
  );
  await until(`document.querySelectorAll('.pr-row').length === 7`, 3000);
  await clickOn('.pr-sort');
  await clickOn('.gh-menu-item[data-value="title"]');
  check(
    'Sort by title reorders the list',
    await until(
      `(() => { const t = [...document.querySelectorAll('.pr-row:not(.pr-row-bad) .pr-row-title')].map((n) => n.textContent); return t.join() === [...t].sort((a, b) => a.localeCompare(b)).join(); })()`,
      3000,
    ),
  );
  await clickOn('.pr-sort');
  await clickOn('.gh-menu-item[data-value="newest"]');
}

// The same listing pushed again: each row stays the element it was, with what
// is selected in it. (The page is left and shown again for a stream in hand.)
async function theSameListingAgain() {
  await evaluate(`(() => {
    const Real = window.__EventSource = window.EventSource;
    window.EventSource = class extends Real {
      constructor(url, init) {
        super(url, init);
        if (!String(url).includes('/api/prdrafts/stream')) return;
        window.__drafts = this;
        this.addEventListener('drafts', (e) => { window.__listing = e.data; });
      }
    };
    location.hash = '#/agents';
  })()`);
  await until(`document.body.dataset.section === 'agents'`, 3000);
  await evaluate(`location.hash = '#/pr-previews'`);
  await until(`!!window.__listing && document.querySelectorAll('.pr-row').length === 7`, 8000);
  await sleep(300);
  const retaken = await evaluate(`(() => {
    const row = document.querySelector('.pr-row[data-id="example-settings"]');
    getSelection().selectAllChildren(row.querySelector('.pr-row-title'));
    const words = String(getSelection());
    window.__drafts.dispatchEvent(new MessageEvent('drafts', { data: window.__listing }));
    return new Promise((done) => requestAnimationFrame(() => setTimeout(() => {
      done({ words, now: String(getSelection()), same: row === document.querySelector('.pr-row[data-id="example-settings"]') });
      getSelection().removeAllRanges();
      window.EventSource = window.__EventSource;
    })));
  })()`);
  check(
    'the same listing pushed again leaves the row and what is selected in it',
    retaken.words.length > 0 && retaken.now === retaken.words && retaken.same,
    JSON.stringify(retaken),
  );
}

async function theListsKeys() {
  await evaluate(`document.activeElement.blur()`);
  await key('/', 'Slash', 191);
  check(
    '"/" focuses the search field',
    await evaluate(`document.activeElement === document.querySelector('.pr-list-page input[type=search]')`),
  );
  await evaluate(`document.activeElement.blur()`);
  await key('j', 'KeyJ', 74);
  await key('j', 'KeyJ', 74);
  check(
    '"j" moves down the rows, "k" back up',
    (await evaluate(`document.activeElement.classList.contains('pr-row-link')`)) &&
      (await (async () => {
        const a = await evaluate(`document.activeElement.closest('.pr-row').dataset.id`);
        await key('k', 'KeyK', 75);
        return a !== (await evaluate(`document.activeElement.closest('.pr-row').dataset.id`));
      })()),
  );
  await evaluate(`document.activeElement.blur()`);
  await key('?', 'Slash', 191, 8);
  check(
    '"?" opens no shortcut list and the files bar has no "?" button',
    await evaluate(
      `!document.querySelector('dialog.pr-shortcuts') && !document.querySelector('dialog[open]') && ![...document.querySelectorAll('.pr-files-bar button')].some((b) => b.textContent === '?')`,
    ),
  );
}

async function liveUpdates() {
  writeDraft(
    'fresh-draft',
    meta({ title: 'feat: a draft that just arrived', head: 'feat/fresh', created: iso(1000) }),
    'New.\n',
    exampleDiff,
  );
  check(
    'a new draft appears by itself',
    await until(
      `(() => { const ids = [...document.querySelectorAll('.pr-row')].map((r) => r.dataset.id); return ids.includes('fresh-draft') && ids.indexOf('fresh-draft') < ids.indexOf('example-settings'); })()`,
      9000,
    ),
  );
  const freshMeta = path.join(drafts, 'fresh-draft', 'draft.json');
  writeFileSync(
    freshMeta,
    JSON.stringify(meta({ title: 'feat: a draft that just arrived', head: 'feat/fresh', created: iso(1000), state: 'approved' })),
  );
  const later = new Date(Date.now() + 5000);
  utimesSync(freshMeta, later, later);
  check(
    'a changed draft updates by itself',
    await until(`(document.querySelector('.pr-row[data-id="fresh-draft"] .pr-badge') || {}).textContent === 'Approved'`, 9000),
  );
  rmSync(path.join(drafts, 'fresh-draft'), { recursive: true, force: true });
  check(
    'a removed draft disappears by itself',
    await until(`!document.querySelector('.pr-row[data-id="fresh-draft"]') && document.querySelectorAll('.pr-row').length === 7`, 9000),
  );
}

// The description is always rendered like GitHub (no
// toggle); test/browser/prrender.mjs checks the rendering in depth.
async function openingADraft() {
  await clickOn('.pr-row[data-id="example-settings"] .pr-row-link');
  check(
    'a click opens the draft',
    await until(`location.hash === '#/pr-previews/example-settings' && !!document.querySelector('.markdown-body h2')`, 8000),
    await evaluate('location.hash'),
  );
  check(
    'after a mouse click nothing shows a focus ring (focus is moved by script only after the keyboard)',
    await evaluate(
      `!(document.activeElement && document.activeElement !== document.body && document.activeElement.matches(':focus-visible'))`,
    ),
  );
  check(
    'the conversation has a sidebar of what the draft has (repository, commit, pull request)',
    (await evaluate(`[...document.querySelectorAll('.pr-sidebar .gh-section-label')].map((n) => n.textContent).join()`)) ===
      'Repository,Commit,Pull request',
  );
  check(
    'the sidebar sits beside the comment on wide screens',
    await evaluate(
      `(() => { const a = document.querySelector('.pr-desc').getBoundingClientRect(), b = document.querySelector('.pr-sidebar').getBoundingClientRect(); return b.left >= a.right - 1 && Math.abs(b.top - a.top) < 40; })()`,
    ),
  );
}

const pullRequestSide = () =>
  `(() => { const it = [...document.querySelectorAll('.pr-sidebar .pr-side-item')].find((n) => n.querySelector('.gh-section-label').textContent === 'Pull request'); const a = it && it.querySelector('a'); const t = it && it.querySelector('.pr-side-value'); return { text: t && t.textContent, href: a && a.getAttribute('href'), target: a && a.target, rel: a && a.rel, title: a && a.title, link: !!a, muted: !!(it && it.querySelector('.gh-muted')), head: !!document.querySelector('.pr-state-line a.pr-link, .pr-state-line .pr-link-text'), order: [...document.querySelectorAll('.pr-sidebar .gh-section-label')].map((n) => n.textContent).join() }; })()`;
const goToDraft = async (id) => {
  await evaluate(`location.hash = '#/pr-previews/${id}'`);
  await until(`(document.querySelector('.pr-title') || {}).textContent && !!document.querySelector('.pr-sidebar')`, 8000);
  await until(`!!document.querySelector('.markdown-body')`, 8000);
};

async function theDescriptionsHead() {
  const none = await evaluate(pullRequestSide());
  check(
    'Pull request, not opened: a muted "Not opened yet", no link, none in the header',
    none.text === 'Not opened' && none.muted && !none.link && !none.head,
    JSON.stringify(none),
  );
}

async function anOpenedPullRequest() {
  await goToDraft('opened-one');
  const op = await evaluate(pullRequestSide());
  const links = await evaluate(
    `[...document.querySelectorAll('.pr-draft a[href*="/pull/"]')].filter((a) => !a.closest('.markdown-body')).map((a) => ({ where: a.closest('.pr-state-line, .pr-sidebar').className, text: a.textContent, href: a.getAttribute('href'), target: a.target, rel: a.rel, title: a.title }))`,
  );
  const [link] = links;
  check(
    'Pull request, opened: one "#7" link to the URL, under the title, new tab, noopener noreferrer, URL in the tooltip, and not again beside',
    links.length === 1 &&
      link.where === 'pr-state-line' &&
      link.text === '#7' &&
      link.href === 'https://github.com/example/sample/pull/7' &&
      link.target === '_blank' &&
      /noopener/.test(link.rel) &&
      /noreferrer/.test(link.rel) &&
      link.title === link.href &&
      /Commit$/.test(op.order),
    JSON.stringify([op, links]),
  );
  await sameWords('made 26 hours ago');
  await goToDraft('approved-one');
  await sameWords('changed 2 hours ago');
}

// The line under the title and the head of the description say one moment alike.
async function sameWords(what) {
  const said = await evaluate(
    `[document.querySelector('.pr-updated').textContent, document.querySelector('.pr-desc-head').textContent].map((t) => t.replace(/\\s+/g, ' ').trim())`,
  );
  const top = /(?:drafted|updated) (\S+ ago)$/.exec(said[0])?.[1];
  check(
    `a draft ${what}: the same words under the title and at the description`,
    !!top && said[1].endsWith(' ' + top),
    JSON.stringify(said),
  );
  // "26h ago" stands as two words of a line, not as two things of the head.
  const apart = await evaluate(
    `[...document.querySelectorAll('.pr-desc-head time')].map((t) => { const r = document.createRange(); const after = t.nextSibling || t.parentNode.nextSibling; if (!after) return 99; r.selectNodeContents(after); return Math.round(r.getBoundingClientRect().left - t.getBoundingClientRect().right); })`,
  );
  check(`a draft ${what}: no gap before "ago"`, apart.length > 0 && apart.every((v) => v <= 1), JSON.stringify(apart));
}

async function aPullRequestElsewhere() {
  await goToDraft('tidy-notes');
  const other = await evaluate(pullRequestSide());
  check(
    'Pull request, a non-GitHub address: plain text, never a link',
    other.text === 'https://example.org/example/sample/pull/9' &&
      !other.link &&
      !(await evaluate(`!!document.querySelector('.pr-sidebar a[href*="example.org"], .pr-state-line a[href*="example.org"]')`)),
    JSON.stringify(other),
  );
  await goToDraft('example-settings');
  check(
    'the draft page is GitHub-rendered, with no toggle',
    await evaluate(
      `!!document.querySelector('.markdown-body.gh-render') && !document.querySelector('.pr-render-toggle') && document.querySelector('.pr-render-notice').hidden`,
    ),
  );
  // The checks below look at the plain renderer (the automatic fallback).
  await evaluate(`sessionStorage.setItem('__blankRich', '1')`);
  await page('Page.reload');
  await until(`!!document.querySelector('.markdown-body h2') && !document.querySelector('.markdown-body.gh-render')`, 10000);
}

async function theDescriptionsBody(ctx) {
  const dv = await evaluate(`(() => {
    const q = (s) => document.querySelector(s);
    const md = q('.markdown-body');
    const a = md.querySelector('a');
    return {
      back: q('.pr-back').textContent.trim(),
      title: q('.pr-title').textContent,
      badge: q('.pr-state-line .pr-badge').textContent,
      merge: q('.pr-merge').textContent.replace(/\\s+/g, ' ').trim(),
      line: q('.pr-state-line').textContent.replace(/\\s+/g, ' ').trim(),
      updatedTip: q('.pr-updated').title,
      lineH: q('.pr-state-line').getBoundingClientRect().height,
      gone: !!(q('.pr-meta') || q('.pr-note')) || /Preview:|Draft wants|Discarded/.test(document.querySelector('.pr-draft').textContent.slice(0, 600)),
      side: [...document.querySelectorAll('.pr-sidebar .pr-side-item')].map((n) => n.textContent).join('|'),
      tabs: [...document.querySelectorAll('.pr-tab')].map((t) => t.textContent + ':' + t.getAttribute('aria-selected')),
      h2: md.querySelector('h2').textContent,
      h2Rule: getComputedStyle(md.querySelector('h2')).borderBottomStyle,
      code: md.querySelector('p code').textContent,
      link: a && [a.getAttribute('href'), a.target, a.rel, a.getAttribute('referrerpolicy')],
      boxes: [...md.querySelectorAll('input[type=checkbox]')].map((b) => b.disabled + '/' + b.checked),
      table: md.querySelectorAll('table th, table td').length,
      quote: !!md.querySelector('blockquote'),
      pre: (md.querySelector('pre code') || {}).textContent,
      fg: getComputedStyle(md).color,
      linkColor: a && getComputedStyle(a).color,
      preBg: getComputedStyle(md.querySelector('pre')).backgroundColor,
      textWidth: md.getBoundingClientRect().width
    };
  })()`);
  check(
    'the draft header reads like a pull request',
    dv.back === 'All drafts' &&
      dv.title === 'docs: explain the example settings' &&
      dv.badge === 'Draft' &&
      dv.merge === 'example wants to merge docs/example-settings into main' &&
      /^Draftexample wants to merge docs\/example-settings into main· drafted \S+ ago$/.test(dv.line) &&
      /Created/.test(dv.updatedTip) &&
      !dv.gone &&
      /Pull request(Not opened)/.test(dv.side) &&
      dv.lineH < 48,
    JSON.stringify(dv),
  );
  check(
    'tabs: Description selected, Files changed with its count',
    dv.tabs.join() === 'Conversation:true,Commits:false,Files changed2:false',
    dv.tabs.join(),
  );
  Object.assign(ctx, { dv });
}

const safeLink = (link) =>
  link && link[0] === 'https://example.com/docs' && link[1] === '_blank' && /noopener/.test(link[2]) && /noreferrer/.test(link[2]);

const markdownDrawn = (dv) =>
  dv.h2 === 'Summary' &&
  dv.h2Rule === 'solid' &&
  dv.code === 'inline code' &&
  safeLink(dv.link) &&
  dv.boxes.join() === 'true/true,true/false' &&
  dv.table === 4 &&
  dv.quote &&
  dv.pre === 'return nil\n';

function theDescriptionsMarkdown(ctx) {
  const { dv } = ctx;
  check('markdown: heading with rule, code, link, task list, table, quote, code block', markdownDrawn(dv), JSON.stringify(dv));
}

async function theDescriptionsColours(ctx) {
  const { dv } = ctx;
  if (THEME === 'light')
    check(
      'the page is light: the description uses the app tokens (text, link, code block)',
      dv.fg === (await evaluate(tok('--text'))) &&
        dv.linkColor === (await evaluate(tok('--accent-fg'))) &&
        dv.preBg === (await evaluate(tok('--meter-track'))) &&
        dv.fg === 'rgb(31, 35, 40)',
      [dv.fg, dv.linkColor, dv.preBg].join(' '),
    );
  else
    check(
      'the description uses the app tokens (text, link, code block), dark',
      dv.fg === (await evaluate(tok('--text'))) &&
        dv.linkColor === (await evaluate(tok('--accent-fg'))) &&
        dv.preBg === (await evaluate(tok('--inset-bg'))) &&
        dv.fg === 'rgb(205, 217, 229)',
      [dv.fg, dv.linkColor, dv.preBg].join(' '),
    );
  check('the description keeps a readable width', dv.textWidth > 600 && dv.textWidth <= 982, String(dv.textWidth));
  await shot('pr-description-dark');
  await audit('a description');
}

async function theTabsByArrowKeys() {
  await evaluate(`document.querySelector('.pr-tab[aria-selected="true"]').focus()`);
  await key('ArrowLeft', 'ArrowLeft', 37);
  check(
    'arrow keys switch to Files changed',
    await until(
      `location.hash === '#/pr-previews/example-settings/files' && !!document.querySelector('.pr-file') && document.activeElement && document.activeElement.id === 'pr-tab-files'`,
      4000,
    ),
  );
}

async function theFilesChanged() {
  const fv = await evaluate(`(() => {
    const files = [...document.querySelectorAll('.pr-file')];
    const first = files[0];
    const rows = [...first.querySelectorAll('tr')].map((r) => [r.className, ...[...r.cells].map((c) => c.textContent)].join('|'));
    const del = first.querySelector('.pr-l-del td.pr-code');
    const add = first.querySelector('.pr-l-add td.pr-code');
    return {
      summary: document.querySelector('.pr-files-summary').textContent,
      paths: files.map((f) => f.querySelector('.pr-path').textContent),
      counts: first.querySelector('.pr-file-counts').textContent,
      rows,
      delBg: getComputedStyle(del).backgroundColor,
      addBg: getComputedStyle(add).backgroundColor,
      hunkBg: getComputedStyle(first.querySelector('.pr-hunk td')).backgroundColor
    };
  })()`);
  check(
    'files changed: summary, paths and counts',
    fv.summary === '2 files changed, +3 −1' && fv.paths.join() === 'docs/example.md,docs/wide.txt' && fv.counts === '+1−1',
    JSON.stringify(fv),
  );
  check(
    'diff rows with line numbers',
    fv.rows.join('\n') ===
      [
        'pr-hunk|@@ -1,3 +1,3 @@',
        'pr-line pr-l-ctx|1|1| # Notes',
        'pr-line pr-l-del|2||−first draft',
        'pr-line pr-l-add||2|+second draft',
        'pr-line pr-l-ctx|3|3| closing words',
      ].join('\n'),
    fv.rows.join(' / '),
  );
  check(
    'the diff uses the app diff tokens (removed, added, hunk)',
    fv.delBg === (await evaluate(tok('--diff-del-bg'))) &&
      fv.addBg === (await evaluate(tok('--diff-add-bg'))) &&
      fv.hunkBg === (await evaluate(tok('--diff-hunk-bg'))),
    [fv.delBg, fv.addBg, fv.hunkBg].join(' '),
  );

  await shot('pr-files-dark');
  await audit('the files changed');
  await clickOn('.pr-file .pr-caret');
  check(
    'a file can be collapsed',
    await evaluate(
      `document.querySelector('.pr-file-body').hidden && document.querySelector('.pr-caret').getAttribute('aria-expanded') === 'false'`,
    ),
  );
  await clickOn('.pr-file .pr-caret');
}

async function theFileTree() {
  const tr = await evaluate(`[...document.querySelectorAll('.pr-tree-file')].map((b) => b.dataset.path).join()`);
  check(
    'the file tree lists the changed files under their folders',
    tr === 'docs/example.md,docs/wide.txt' && (await evaluate(`document.querySelectorAll('.pr-tree-dir').length`)) === 1,
    tr,
  );
  await evaluate(
    `(() => { const i = document.querySelector('.pr-tree input'); i.focus(); i.value = 'wide'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`,
  );
  check('the tree filter narrows the files', await until(`document.querySelectorAll('.pr-tree-file').length === 1`, 3000));
  await evaluate(
    `(() => { const i = document.querySelector('.pr-tree input'); i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); i.blur(); })()`,
  );
  await clickOn('.pr-tree-file[data-path="docs/wide.txt"]');
  check(
    'a click in the tree jumps to the file and marks it',
    await until(
      `document.querySelector('.pr-tree-file[data-path="docs/wide.txt"]').classList.contains('is-active') && document.querySelectorAll('.pr-file')[1].getBoundingClientRect().top < innerHeight`,
      3000,
    ),
  );
  await clickOn('.pr-file .pr-copy-path');
  check('the copy button of a path says so', await until(`!!document.querySelector('.pr-copy-path[data-copied]')`, 3000));
  await clickOn('.pr-file:first-of-type .pr-viewed input');
  check(
    '"Viewed" collapses the file and counts it',
    await until(
      `document.querySelector('.pr-file').classList.contains('is-collapsed') && /1 [/] 2 viewed/.test(document.querySelector('.pr-viewed-count').textContent)`,
      3000,
    ),
    await evaluate(`document.querySelector(".pr-file").className + " " + document.querySelector(".pr-viewed-count").textContent`),
  );
}

async function viewedKeptAndSplitView() {
  await page('Page.reload');
  check(
    'Viewed is remembered in the browser for this draft',
    await until(
      `!!document.querySelector('.pr-file') && document.querySelector('.pr-file .pr-viewed input').checked && document.querySelector('.pr-file').classList.contains('is-collapsed')`,
      10000,
    ),
  );
  await clickOn('.pr-file:first-of-type .pr-viewed input');
  await until(`!document.querySelector('.pr-file').classList.contains('is-collapsed')`, 3000);
  await clickOn('[data-seg="split"]');
  const sp = await evaluate(
    `(() => { const t = document.querySelector('.pr-file .pr-split'); return { split: !!t && !!t.querySelector('table.is-split'), del: !!t.querySelector('td.pr-c-del'), add: !!document.querySelector('.pr-file td.pr-c-add'), word: !!t.querySelector('.pr-word') }; })()`,
  );
  check(
    'Split puts removed and added lines side by side, with the changed words marked',
    sp.split && sp.del && sp.add && sp.word,
    JSON.stringify(sp),
  );
  await shot('pr-files-split-dark');
  await audit('the files changed, split');
  await clickOn('[data-seg="unified"]');
  check('Unified returns', await until(`!document.querySelector('.pr-file table.pr-diff.is-split')`, 3000));
}

async function whitespaceAndTheFinder() {
  await clickOn('.pr-ws');
  check(
    'Hide whitespace toggles and keeps the diff',
    await until(
      `document.querySelector('.pr-ws').getAttribute('aria-pressed') === 'true' && document.querySelectorAll('.pr-file tr.pr-line').length >= 4`,
      3000,
    ),
  );
  await clickOn('.pr-ws');
  await evaluate(`document.activeElement.blur()`);
  await key('t', 'KeyT', 84);
  check(
    '"t" opens the file finder with its filter focused',
    await until(
      `document.querySelector('.pr-finder').getAttribute('aria-expanded') === 'true' && document.activeElement.matches('.gh-menu-filter input')`,
      3000,
    ),
  );
  await shot('pr-files-finder-dark');
  await key('Escape', 'Escape', 27);
  await evaluate(`document.activeElement.blur()`);
  await key('/', 'Slash', 191);
  check(
    '"/" focuses the tree filter in Files changed',
    await evaluate(`document.activeElement === document.querySelector('.pr-tree input')`),
  );
  await evaluate(`document.activeElement.blur()`);
}

async function whatStaysInView() {
  await viewport(1470, 500);
  await evaluate(
    `(() => { const b = document.querySelector('#section-pr-previews .section-body'); const f = document.querySelector('.pr-files-list'); f.style.minHeight = '2400px'; b.scrollTop = 700; })()`,
  );
  await sleep(200);
  const stuck = await evaluate(
    `(() => { const b = document.querySelector('#section-pr-previews .section-body').getBoundingClientRect(); const bar = document.querySelector('.pr-files-bar').getBoundingClientRect(); const tr = document.querySelector('.pr-tree').getBoundingClientRect(); return { bar: Math.round(bar.top - b.top), tree: Math.round(tr.top - b.top), treeBelow: tr.top >= bar.bottom - 1, st: document.querySelector('#section-pr-previews .section-body').scrollTop, sh: document.querySelector('#section-pr-previews .section-body').scrollHeight, ch: document.querySelector('#section-pr-previews .section-body').clientHeight, win: scrollY, de: document.documentElement.scrollHeight }; })()`,
  );
  check(
    'the toolbar and the file tree stay in view (sticky) while scrolling',
    stuck.bar >= 0 && stuck.bar <= 2 && stuck.tree > 0 && stuck.tree < 120 && stuck.treeBelow,
    JSON.stringify(stuck),
  );
  await evaluate(
    `(() => { document.querySelector('.pr-files-list').style.minHeight = ''; document.querySelector('#section-pr-previews .section-body').scrollTop = 0; })()`,
  );
  await viewport(1470, 900);
}

async function theFilesByKeyboard() {
  await evaluate(`document.querySelector('.pr-file .pr-caret').focus()`);
  await key('Enter', 'Enter', 13);
  check('a file heading collapses with the keyboard', await until(`document.querySelector('.pr-file-body').hidden`, 2000));
  await key('Enter', 'Enter', 13);
  check('opens again', await until(`!document.querySelector('.pr-file-body').hidden`, 2000));
  for (let i = 0; i < 3; i++) await key('Tab', 'Tab', 9);
  check(
    'three Tabs reach the diff area (past the copy button and the Viewed box)',
    await evaluate(
      `document.activeElement === document.querySelector('.pr-diff-scroll') && document.activeElement.getAttribute('aria-label') === 'Diff of docs/example.md'`,
    ),
    await evaluate(`document.activeElement && document.activeElement.className`),
  );
  for (let i = 0; i < 4; i++) await key('Tab', 'Tab', 9);
  const wideFocused = await evaluate(`document.activeElement === document.querySelectorAll('.pr-diff-scroll')[1]`);
  await viewport(800, 900);
  await sleep(200);
  for (let i = 0; i < 6; i++) await key('ArrowRight', 'ArrowRight', 39);
  check(
    'arrow keys scroll a long diff line sideways',
    wideFocused && (await until(`document.querySelectorAll('.pr-diff-scroll')[1].scrollLeft > 0`, 2000)),
    String(await evaluate(`document.querySelectorAll('.pr-diff-scroll')[1].scrollLeft`)),
  );
}

async function backToAllDraftsByKeyboard() {
  await viewport(1470, 900);
  const barBack = `document.querySelector('#topbar [data-page="pr-previews"] .page-back')`; // "All drafts" is the bar's back link
  await evaluate(`${barBack}.focus()`);
  await key('Enter', 'Enter', 13);
  check(
    'Enter on "All drafts" goes back, focus on the draft\'s row',
    await until(
      `location.hash === '#/pr-previews' && document.activeElement && document.activeElement.closest('.pr-row') && document.activeElement.closest('.pr-row').dataset.id === 'example-settings'`,
      4000,
    ),
    await evaluate(`location.hash + ' ' + (document.activeElement && document.activeElement.className)`),
  );
  await key('Tab', 'Tab', 9);
  check(
    'Tab moves from row to row',
    await evaluate(
      `document.activeElement.classList.contains('pr-row-link') && document.activeElement.closest('.pr-row').dataset.id !== 'example-settings'`,
    ),
  );
  await key('Tab', 'Tab', 9, 8);
  await key('Enter', 'Enter', 13);
  check(
    'Enter on a row opens the draft, visible focus on its state line',
    await until(
      `location.hash === '#/pr-previews/example-settings' && document.activeElement === document.querySelector('.pr-state-line') && getComputedStyle(document.activeElement).outlineStyle !== 'none'`,
      5000,
    ),
    await evaluate(`location.hash + ' ' + (document.activeElement && document.activeElement.className)`),
  );
  // The tabs come next: the back link is in the bar now, so only the draft's own controls are between.
  await key('Tab', 'Tab', 9);
  check(
    'one Tab more reaches the selected tab',
    await evaluate(`document.activeElement && document.activeElement.id === 'pr-tab-description'`),
    await evaluate(`document.activeElement && document.activeElement.className`),
  );
  for (let i = 0; i < 10; i++) await key('Tab', 'Tab', 9, 8);
  check(
    'ten Shift+Tabs reach the back link',
    await evaluate(`document.activeElement === ${barBack}`),
    await evaluate(`document.activeElement && document.activeElement.className`),
  );
}

// A large file and a truncated diff.
const onlySmallOnesOpen = (big) =>
  big.length === 3 &&
  big[0].path === 'README.md' &&
  !big[0].collapsed &&
  big[0].rows === 3 &&
  big[1].collapsed &&
  big[1].rows === 0 &&
  big[1].large === 'Large diff: 450 lines are collapsed.Show the diff' &&
  big[2].collapsed &&
  big[2].rows === 0 &&
  /^Large diff: [\d,]+ lines are collapsed\.Show the diff$/.test(big[2].large);

async function aVeryLargeDiff() {
  let huge = 'diff --git a/README.md b/README.md\n--- a/README.md\n+++ b/README.md\n@@ -1 +1 @@\n-old\n+new\n';
  huge += 'diff --git a/data/medium.txt b/data/medium.txt\nnew file mode 100644\n--- /dev/null\n+++ b/data/medium.txt\n@@ -0,0 +1,450 @@\n';
  for (let i = 1; i <= 450; i++) huge += '+line ' + i + '\n';
  huge += 'diff --git a/data/huge.txt b/data/huge.txt\nnew file mode 100644\n--- /dev/null\n+++ b/data/huge.txt\n@@ -0,0 +1,20500 @@\n';
  for (let i = 1; i <= 20500; i++) huge += '+row ' + i + '\n';
  writeDraft('huge-diff', meta({ title: 'chore: a very large change', head: 'chore/huge', created: iso(5000) }), 'Large.\n', huge);
  await until(`!!document.querySelector('.pr-row[data-id="huge-diff"]')`, 9000);
  await evaluate(`location.hash = '#/pr-previews/huge-diff/files'`);
  check(
    'a truncated diff says so',
    await until(`/too large to show completely/.test((document.querySelector('.pr-truncated') || {}).textContent || '')`, 8000),
    await evaluate(`(document.querySelector('.pr-truncated') || {}).textContent`),
  );
  const big =
    await evaluate(`(() => { const f = [...document.querySelectorAll('.pr-file')]; return f.map((x) => ({ path: x.querySelector('.pr-path').textContent, collapsed: x.classList.contains('is-collapsed'),
    rows: x.querySelectorAll('tr').length, large: (x.querySelector('.pr-file-large:not([hidden])') || {}).textContent || '' })); })()`);
  check('very large files are collapsed (and not built) until opened; small ones are open', onlySmallOnesOpen(big), JSON.stringify(big));
  check(
    'the summary counts the whole diff',
    (await evaluate(`document.querySelector('.pr-files-summary').textContent`)) === '3 files changed, +20951 −1',
    await evaluate(`document.querySelector('.pr-files-summary').textContent`),
  );
  await shot('pr-large-collapsed');
  await clickOn('.pr-file[aria-label="data/medium.txt"] .pr-load');
  check(
    '"Show the diff" opens a large file',
    await until(
      `(() => { const f = document.querySelectorAll('.pr-file')[1]; return !f.classList.contains('is-collapsed') && f.querySelectorAll('tr.pr-line').length === 450 && document.activeElement === f.querySelector('.pr-diff-scroll'); })()`,
      4000,
    ),
    await evaluate(`document.querySelectorAll('.pr-file')[1].querySelectorAll('tr.pr-line').length`),
  );
  rmSync(path.join(drafts, 'huge-diff'), { recursive: true, force: true });
  await evaluate(`location.hash = '#/pr-previews/example-settings/files'`);
  await until(`document.querySelectorAll('.pr-file').length === 2`, 5000);
}

// Every other empty state of this page draws the sad face.
// The file tree filter and the file finder, with a word no file has.
async function theOtherEmptyStates() {
  await evaluate(
    `(() => { const i = document.querySelector('[data-pr-filter]'); i.focus(); i.value = 'zzzz-no-such-file'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`,
  );
  await until(`!!document.querySelector('.pr-tree-body .sad-note')`, 3000);
  const treeSad = await h.sadSlimes('.pr-tree-body');
  check('the file tree with no file matching draws the sad face, at rest, under the pointer and after a click', treeSad.ok, treeSad.detail);
  await evaluate(
    `(() => { const i = document.querySelector('[data-pr-filter]'); i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); })()`,
  );
  await clickOn('.pr-finder');
  await evaluate(
    `(() => { const i = document.querySelector('.gh-menu-filter input'); i.focus(); i.value = 'zzzz-no-such-file'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`,
  );
  await until(`!!document.querySelector('.gh-menu-empty .empty-slime')`, 3000);
  const finderSad = await h.sadSlimes('.gh-menu-empty');
  check(
    'the "Jump to file" menu with nothing matching draws the sad face, at rest, under the pointer and after a click',
    finderSad.ok,
    finderSad.detail,
  );
  await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
  writeDraft('bare-draft', meta({ title: 'chore: nothing in it', head: 'chore/bare', created: iso(4000) }), '', '');
  await until(`!!document.querySelector('.pr-row[data-id="bare-draft"]')`, 9000);
  await evaluate(`location.hash = '#/pr-previews/bare-draft'`);
  await until(`/No description provided/.test(document.body.textContent)`, 6000);
  const noDesc = await h.sadSlimes('.pr-draft .pr-none');
  check('"No description provided" draws the sad face, at rest, under the pointer and after a click', noDesc.ok, noDesc.detail);
  await evaluate(`location.hash = '#/pr-previews/bare-draft/files'`);
  await until(`/The diff is empty/.test(document.body.textContent)`, 6000);
  const noDiff = await h.sadSlimes('.pr-draft .pr-none');
  check('"The diff is empty" draws the sad face, at rest, under the pointer and after a click', noDiff.ok, noDiff.detail);
  rmSync(path.join(drafts, 'bare-draft'), { recursive: true, force: true });
  await evaluate(`location.hash = '#/pr-previews/example-settings/files'`);
  await until(`document.querySelectorAll('.pr-file').length === 2`, 5000);
}

async function theLightDescription() {
  await evaluate(setAppearance('light'));
  await until(`document.documentElement.dataset.theme === 'light'`, 4000);
  await sleep(300);
  await clickOn('.pr-tab#pr-tab-description');
  const described = `!!document.querySelector('.markdown-body pre') && !!document.querySelector('.markdown-body a')`;
  if (!(await until(described, 6000))) {
    // A click that came while the page redrew for the new theme: once more.
    await evaluate(`location.hash = '#/pr-previews/example-settings'`);
    await until(described, 12000);
  }
  const light = await evaluate(`({
    bg: ${rgb('#section-pr-previews', 'backgroundColor')},
    head: ${rgb('#topbar [data-page="pr-previews"]', 'backgroundColor')},
    top: ${rgb('.topbar', 'backgroundColor')},
    fg: ${rgb('.markdown-body', 'color')},
    link: ${rgb('.markdown-body a', 'color')},
    pre: ${rgb('.markdown-body pre', 'backgroundColor')}
  })`);
  check(
    'Light uses the light tokens everywhere, and the top bar is light too (the whole page follows)',
    light.top === (await evaluate(tok('--bar'))) &&
      light.fg === (await evaluate(tok('--text'))) &&
      light.link === (await evaluate(tok('--accent-fg'))) &&
      light.pre === (await evaluate(tok('--meter-track'))) &&
      light.pre !== (await evaluate(tok('--card'))) &&
      light.fg === 'rgb(31, 35, 40)',
    JSON.stringify(light),
  );
  await shot('pr-description-light');
  await audit('a description (light)');
  await page('Page.reload');
  check(
    'Light is remembered after a reload',
    await until(`!!document.querySelector('.markdown-body') && document.documentElement.dataset.theme === 'light'`, 10000),
    JSON.stringify(
      await evaluate(
        `({ stored: localStorage.getItem('agent-monitor.theme'), theme: document.documentElement.dataset.theme, from: document.documentElement.dataset.themeFrom, md: !!document.querySelector('.markdown-body'), bg: ${rgb('#section-pr-previews', 'backgroundColor')} })`,
      ),
    ),
  );
}

async function theLightFilesAndList() {
  await evaluate(`location.hash = '#/pr-previews/example-settings/files'`);
  await until(`!!document.querySelector('.pr-l-del')`, 5000);
  const lightDiff = await evaluate(
    `[${rgb('.pr-l-del td.pr-code', 'backgroundColor')}, ${rgb('.pr-l-add td.pr-code', 'backgroundColor')}]`,
  );
  check(
    'light diff colours are the light diff tokens',
    lightDiff.join() === [await evaluate(tok('--diff-del-bg')), await evaluate(tok('--diff-add-bg'))].join() &&
      lightDiff[0] !== 'rgba(248, 81, 73, 0.13)',
    lightDiff.join(),
  );
  await shot('pr-files-light');
  await audit('the files changed (light)');
  await evaluate(`location.hash = '#/pr-previews'`);
  await until(`document.querySelectorAll('.pr-row').length === 7`, 5000);
  await shot('pr-list-light');
  await audit('the list (light)');
  await evaluate(setAppearance(THEME || 'dark'));
  if (THEME !== 'light') check('back to Dark', await until(`document.documentElement.dataset.theme !== 'light'`, 2000));
}

async function aHostileDraft(ctx) {
  const { base, requests } = ctx;
  await evaluate(`location.hash = '#/pr-previews/hostile-input'`);
  await until(`!!document.querySelector('.markdown-body h1')`, 8000);
  await sleep(500);
  const hv = await evaluate(`(() => {
    const md = document.querySelector('.markdown-body');
    const all = [...md.querySelectorAll('*')];
    return {
      pwned: window.__pwned === undefined ? 'no' : String(window.__pwned),
      bad: all.filter((n) => ['SCRIPT', 'IMG', 'IFRAME', 'OBJECT', 'EMBED', 'STYLE', 'SVG', 'FORM'].includes(n.tagName.toUpperCase())).length,
      events: all.filter((n) => [...n.attributes].some((a) => /^on/i.test(a.name))).length,
      hrefs: [...md.querySelectorAll('a')].map((a) => a.getAttribute('href') + ' ' + a.target + ' ' + a.rel),
      images: [...md.querySelectorAll('.md-image')].map((s) => s.textContent),
      text: md.textContent
    };
  })()`);
  check(
    'hostile markdown runs nothing and loads nothing',
    hv.pwned === 'no' && hv.bad === 0 && hv.events === 0,
    JSON.stringify(hv).slice(0, 400),
  );
  check(
    'only http(s) links, opened in a new tab without referrer',
    hv.hrefs.length === 1 && hv.hrefs[0] === 'https://example.com/ok _blank noopener noreferrer nofollow',
    hv.hrefs.join(' | '),
  );
  check('images show a placeholder with their alt text', hv.images.join() === 'a picture', hv.images.join());
  check(
    'raw HTML is shown as text',
    hv.text.includes('<script>window.__pwned = 1</script>') && hv.text.includes('<iframe src="https://example.com"></iframe>'),
  );
  // A blob of the page's own origin is a picture the page made itself (the bar's mascot), not a fetch.
  const elsewhere = requests.filter((u) => !u.startsWith(base) && !u.startsWith('blob:' + base) && !u.startsWith('data:'));
  check('nothing was fetched from elsewhere', !elsewhere.length, elsewhere.join(' '));
  await shot('pr-hostile');
}

async function onAPhone() {
  await viewport(390, 844);
  await evaluate(`location.hash = '#/pr-previews'`);
  await until(`document.querySelectorAll('.pr-row').length === 7`, 5000);
  await sleep(300);
  const noScroll = `(() => {
    const body = document.querySelector('#section-pr-previews .section-body');
    return document.documentElement.scrollWidth <= innerWidth + 1 && body.scrollWidth <= body.clientWidth + 1;
  })()`;
  check('phone: the list fits without sideways scrolling', await evaluate(noScroll));
  await shot('pr-phone-list');
  await audit('the list, phone');
  await evaluate(`location.hash = '#/pr-previews/example-settings'`);
  await until(`!!document.querySelector('.markdown-body h2')`, 5000);
  await sleep(300);
  check('phone: the description fits', await evaluate(noScroll));
  await shot('pr-phone-description');
  await audit('a description, phone');
  await evaluate(`location.hash = '#/pr-previews/example-settings/files'`);
  await until(`document.querySelectorAll('.pr-diff-scroll').length === 2`, 5000);
  const phoneDiff = await evaluate(`(() => {
    const s = document.querySelectorAll('.pr-diff-scroll')[1];
    return { fits: ${noScroll}, scrolls: s.scrollWidth > s.clientWidth + 50, overflow: getComputedStyle(s).overflowX };
  })()`);
  check(
    'phone: long diff lines scroll inside the panel',
    phoneDiff.fits && phoneDiff.scrolls && phoneDiff.overflow === 'auto',
    JSON.stringify(phoneDiff),
  );
  await shot('pr-phone-files');
  await audit('the files changed, phone');
  await viewport(1470, 900);
}

async function draftsGoneOrUnreadable() {
  await evaluate(`location.hash = '#/pr-previews/approved-one'`);
  await until(`(document.querySelector('.pr-title') || {}).textContent === 'fix: keep the cache small'`, 5000);
  rmSync(path.join(drafts, 'approved-one'), { recursive: true, force: true });
  check(
    'an open draft that is removed says so calmly',
    await until(`/This draft is gone/.test((document.querySelector('.pr-draft') || {}).textContent || '')`, 9000),
  );
  const goneDraft = await h.sadSlimes('.pr-draft');
  check(
    'the "This draft is gone" empty state draws the sad face, at rest, under the pointer and after a click',
    goneDraft.ok,
    goneDraft.detail,
  );
  await shot('pr-gone-state');
  await evaluate(`location.hash = '#/pr-previews/broken-json'`);
  check(
    'an unreadable draft says it cannot be shown',
    await until(`/This draft cannot be shown/.test((document.querySelector('.pr-draft') || {}).textContent || '')`, 9000),
  );
  const badDraft = await h.sadSlimes('.pr-draft');
  check(
    'the "This draft cannot be shown" empty state draws the sad face, at rest, under the pointer and after a click',
    badDraft.ok,
    badDraft.detail,
  );
  await shot('pr-unreadable-state');
}

async function readingStopsWithThePage(ctx) {
  const { requests, problems } = ctx;
  const streams = `window.__amStreams.filter((s) => s.url.includes('/api/prdrafts/stream')).map((s) => s.readyState)`;
  const before = await evaluate(streams);
  await evaluate(`location.hash = '#/agents'`);
  await sleep(400);
  const after = await evaluate(streams);
  check(
    'the drafts stream is open while shown and closed when hidden',
    before.includes(1) && after.every((s) => s === 2),
    JSON.stringify({ before, after }),
  );
  await evaluate(`location.hash = '#/pr-previews'`);
  check('it opens again when the section is shown', await until(`${streams}.some((s) => s === 1 || s === 0)`, 3000));

  const draftFetches = requests.filter((u) => /\/api\/prdrafts\/draft\/[^/?]+$/.test(u)).length;
  check('drafts are fetched only when opened or changed (no loop)', draftFetches > 0 && draftFetches <= 20, String(draftFetches));
  // Base and compare data (prcompare.js): asked once each per opening.
  const cloneFetches = requests.filter((u) => /\/api\/prdrafts\/draft\/[^/?]+\/(?:refs|compare)/.test(u)).length;
  check(
    'base and compare data are fetched only when a draft is opened (no loop)',
    cloneFetches <= 2 * draftFetches + 6,
    cloneFetches + ' for ' + draftFetches,
  );
  check('no console errors, exceptions or CSP violations', problems.length === 0, problems.slice(0, 5).join(' | '));
}

// No folder: the built-in sample.
async function theSampleList(ctx) {
  const { bin } = ctx;
  const other = await h.serve(bin, ['-example', 'solo']);
  await page('Page.navigate', { url: other.base + '#/pr-previews' });
  check(
    'without a drafts folder the built-in sample is listed and marked',
    await until(
      `(() => document.querySelectorAll('.pr-row').length === 1 && !document.querySelector('.pr-sample-note, #topbar [data-page="pr-previews"] .fresh-line, #topbar [data-page="pr-previews"] .fresh-refresh') && document.body.innerText.split('Built-in sample').length === 2)()`,
      10000,
    ),
  );
  const sl =
    await evaluate(`(() => { const r = document.querySelector('.pr-row'); return { title: r.querySelector('.pr-row-title').textContent, repo: r.querySelector('.pr-repo').textContent,
    branch: r.querySelector('.pr-branch').textContent, badge: r.querySelector('.pr-badge').textContent, age: r.querySelector('.pr-age').textContent, extra: document.querySelector('#topbar [data-page="pr-previews"] .section-extra').textContent }; })()`);
  check(
    'the sample row is marked, with no set-up instructions',
    sl.title === 'docs: [v0.1.0] - example pull request preview' &&
      sl.repo === 'example/sample' &&
      sl.branch === 'docs/example' &&
      sl.badge === 'Draft' &&
      /^\d+[smhd]$/.test(sl.age) &&
      sl.extra === 'Built-in sample',
    JSON.stringify(sl),
  );
  await shot('pr-sample-list');
  await clickOn('.pr-row .pr-row-link');
  check(
    'the sample opens like a draft, marked in the bar only',
    await until(
      `!!document.querySelector('.markdown-body h2') && document.querySelector('.pr-merge').textContent.replace(/\\s+/g, ' ').trim() === 'example wants to merge docs/example into main'`,
      8000,
    ),
  );
  await shot('pr-sample-description');
  await clickOn('#pr-tab-files');
  await until(`document.querySelectorAll('.pr-file').length === 7`, 5000);
  Object.assign(ctx, { other });
}

async function theSampleFiles() {
  const sf =
    await evaluate(`(() => ({ summary: document.querySelector('.pr-files-summary').textContent, tab: document.querySelector('#pr-tab-files').textContent,
    files: [...document.querySelectorAll('.pr-file')].map((f) => ({ path: f.querySelector('.pr-path').textContent, labels: [...f.querySelectorAll('.pr-file-status')].map((l) => l.textContent).join('+'),
      hunks: f.querySelectorAll('.pr-hunk').length, collapsed: f.classList.contains('is-collapsed'), wide: [...f.querySelectorAll('.pr-diff-scroll')].some((d) => d.scrollWidth > d.clientWidth + 20) })) }))()`);
  const byPath = Object.fromEntries(sf.files.map((f) => [f.path, f]));
  check(
    'files changed: "N files changed, +A −D"',
    sf.summary === '7 files changed, +487 −5' && sf.tab === 'Files changed7',
    JSON.stringify([sf.summary, sf.tab]),
  );
  check(
    'per file: new, deleted, renamed, binary and mode change are labelled',
    byPath['docs/new-page.md'].labels === 'New file' &&
      byPath['docs/old-page.md'].labels === 'Deleted' &&
      byPath['notes/draft.md → notes/final.md'].labels === 'Renamed' &&
      byPath['assets/logo.png'].labels === 'Binary' &&
      byPath['scripts/check.sh'].labels === 'Mode 100644 → 100755',
    JSON.stringify(sf.files),
  );
  const counts = await evaluate(`Object.fromEntries(['assets/logo.png', 'scripts/check.sh'].map((path) => {
    const tree = document.querySelector('.pr-tree-file[data-path="' + path + '"]');
    const box = [...document.querySelectorAll('.pr-file')].find((f) => f.querySelector('.pr-path').textContent === path);
    return [path, [tree.querySelector('.pr-tree-counts').textContent, tree.title, box.querySelector('.pr-file-counts').textContent]];
  }))`);
  check(
    'a binary or mode-only file says so where the counts of changed lines would stand',
    JSON.stringify(counts) ===
      JSON.stringify({
        'assets/logo.png': ['binary', 'assets/logo.png  binary', 'binary'],
        'scripts/check.sh': ['mode changed', 'scripts/check.sh  mode changed', 'mode changed'],
      }),
    JSON.stringify(counts),
  );
  check(
    'hunk headers and long lines that scroll inside the panel',
    byPath['docs/example.md'].hunks === 2 && byPath['docs/example.md'].wide,
    JSON.stringify(byPath['docs/example.md']),
  );
  check(
    "the sample's very large file is collapsed until opened",
    byPath['testdata/sample-table.csv'].collapsed && byPath['testdata/sample-table.csv'].hunks === 0,
    JSON.stringify(byPath['testdata/sample-table.csv']),
  );
  await shot('pr-sample-files');
}

// The files toolbar leaves no button alone on a line of its own: one line at
// 800, and where it does wrap, its tools go to the next line together.
async function theSampleBarAtEveryWidth() {
  const barLines = `(() => { const bar = document.querySelector('.pr-files-bar');
    const mids = [...bar.querySelectorAll('button, .pr-files-summary, .pr-viewed-count')].filter((n) => n.getClientRects().length && getComputedStyle(n).visibility !== 'hidden')
      .map((n) => { const r = n.getBoundingClientRect(); return [(r.top + r.bottom) / 2, n.getAttribute('aria-label') || n.textContent]; }).sort((a, b) => a[0] - b[0]);
    const lines = [];
    mids.forEach(([y, name], i) => { if (!i || y - mids[i - 1][0] > 12) lines.push([]); lines[lines.length - 1].push(name); });
    return lines; })()`;
  for (const w of [1100, 800, 760, 700, 640]) {
    await viewport(w, 900);
    await sleep(200);
    const lines = await evaluate(barLines);
    check(
      'the files toolbar at ' + w + (w >= 800 ? ' is one line' : ' has no button alone on a line'),
      w >= 800 ? lines.length === 1 : lines.every((l) => l.length > 1),
      JSON.stringify(lines),
    );
    await shot('pr-sample-files-' + w);
  }
  await viewport(1470, 900);
}

// The page gives the state line the focus itself (no key or pointer used yet): outlined only after a key.
async function thePagesFocusBeforeAKey(ctx) {
  const { problems, other } = ctx;
  await page('Page.navigate', { url: 'about:blank' });
  await page('Page.navigate', { url: other.base + '#/pr-previews' });
  await until(`!!document.querySelector('.pr-row-link')`, 10000);
  await evaluate(`document.querySelector('.pr-row-link').click()`);
  const stateLine = `(() => { const n = document.querySelector('.pr-state-line'); return n && document.activeElement === n ? getComputedStyle(n).outlineStyle : 'not focused'; })()`;
  await until(`${stateLine} !== 'not focused'`, 5000);
  const untouched = await evaluate(stateLine);
  await key('Shift', 'ShiftLeft', 16);
  const modifier = await evaluate(stateLine);
  await key('ArrowDown', 'ArrowDown', 40);
  const keyed = await evaluate(stateLine);
  check(
    'an opened draft has the focus on its state line with no outline until a key is pressed',
    untouched === 'none' && modifier === 'none' && keyed === 'solid',
    JSON.stringify({ untouched, modifier, keyed }),
  );
  await shot('pr-sample-after-key');
  check('no console errors in the sample', problems.length === 0, problems.slice(0, 5).join(' | '));
}

async function theProjectFilter(ctx) {
  const { bin, problems } = ctx;
  await projectFilterChecks(bin);
  check('no console errors with the project filter', problems.length === 0, problems.slice(0, 5).join(' | '));
}

async function run() {
  const ctx = {};
  await startWithTheDrafts(ctx);
  await recordTheStreams();
  await openTheList(ctx);
  eachRowOfTheList(ctx);
  await unreadableDraftsAndAges(ctx);
  await theRowsAsGitHubs();
  await stateTabsAndSorting();
  await theSameListingAgain();
  await theListsKeys();
  await liveUpdates();
  await openingADraft();
  await theDescriptionsHead();
  await anOpenedPullRequest();
  await aPullRequestElsewhere();
  await theDescriptionsBody(ctx);
  theDescriptionsMarkdown(ctx);
  await theDescriptionsColours(ctx);
  await theTabsByArrowKeys();
  await theFilesChanged();
  await theFileTree();
  await viewedKeptAndSplitView();
  await whitespaceAndTheFinder();
  await whatStaysInView();
  await theFilesByKeyboard();
  await backToAllDraftsByKeyboard();
  await aVeryLargeDiff();
  await theOtherEmptyStates();
  await theLightDescription();
  await theLightFilesAndList();
  await aHostileDraft(ctx);
  await onAPhone();
  await draftsGoneOrUnreadable();
  await readingStopsWithThePage(ctx);
  await theSampleList(ctx);
  await theSampleFiles();
  await theSampleBarAtEveryWidth();
  await thePagesFocusBeforeAKey(ctx);
  await theProjectFilter(ctx);
}

Harness.main(async (harness) => {
  h = harness;
  await run();
});
