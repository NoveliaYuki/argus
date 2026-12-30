#!/usr/bin/env node
// Headless browser checks of the PR previews' GitHub rendering (always on, no toggle, plain only as a fallback).
//
//   node test/browser/prrender.mjs [--out DIR] [--chrome PATH]
//
// Builds the program, writes invented drafts into a temporary folder (the
// feature corpus internal/prdrafts/testdata/github-corpus.md, one mermaid
// diagram of every kind the bundled mermaid supports, hostile input, a long
// document and a draft without math or diagrams), starts the program on a
// free 127.0.0.1 port and drives Chrome headless: every feature in both
// the GitHub rendering in both colour schemes at 1470x900 and 390x844, no
// toggle and no remembered setting, the automatic plain fallback with its
// one-line notice, the libraries loaded only
// when a draft needs them, the sandboxed diagram frames, hostile input
// that must run nothing and fetch nothing, the time a long document takes,
// keyboard use, and no console errors or CSP violations. With --out it
// saves screenshots there. Needs Node 22+ and Chrome; no packages.

import { mkdirSync, writeFileSync, readFileSync, renameSync } from 'node:fs';
import path from 'node:path';
import { Harness, repo, sleep, setAppearance } from './lib/harness.mjs';

// Every diagram kind of the bundled mermaid, with an invented example.
const DIAGRAMS = {
  flowchart: 'flowchart LR\n  A[Start] --> B{Ready?}\n  B -->|yes| C[Ship]\n  B -->|no| D[Fix]',
  sequence: 'sequenceDiagram\n  participant A as Writer\n  participant B as Reviewer\n  A->>B: Please review\n  B-->>A: Looks good',
  class: 'classDiagram\n  class Draft {\n    +String title\n    +open()\n  }\n  Draft <|-- Sample',
  state: 'stateDiagram-v2\n  [*] --> Ready\n  Ready --> Approved: review\n  Approved --> Opened\n  Opened --> [*]',
  entityRelationship: 'erDiagram\n  REPO ||--o{ DRAFT : holds\n  DRAFT ||--|{ FILE : changes',
  userJourney: 'journey\n  title A review\n  section Morning\n    Read the draft: 4: Owner\n    Ask a question: 3: Owner',
  gantt: 'gantt\n  title Plan\n  dateFormat YYYY-MM-DD\n  section Build\n  Write :a1, 2026-01-05, 3d\n  Check :after a1, 2d',
  pie: 'pie title Files\n  "Docs" : 40\n  "Code" : 45\n  "Tests" : 15',
  quadrantChart:
    'quadrantChart\n  title Effort and value\n  x-axis Low effort --> High effort\n  y-axis Low value --> High value\n  quadrant-1 Plan\n  quadrant-2 Do now\n  quadrant-3 Skip\n  quadrant-4 Later\n  Docs: [0.3, 0.6]\n  Tests: [0.45, 0.23]',
  requirement:
    'requirementDiagram\n  requirement fast_start {\n    id: 1\n    text: starts quickly.\n    risk: low\n    verifymethod: test\n  }\n  element launcher {\n    type: program\n  }\n  launcher - satisfies -> fast_start',
  gitGraph: 'gitGraph\n  commit\n  branch feature\n  checkout feature\n  commit\n  checkout main\n  merge feature',
  c4: 'C4Context\n  title A small system\n  Person(owner, "Owner", "Reads drafts")\n  System(monitor, "Monitor", "Shows drafts")\n  Rel(owner, monitor, "Uses")',
  mindmap: 'mindmap\n  root((Release))\n    Docs\n      Guide\n    Code',
  timeline: 'timeline\n  title Milestones\n  2025 : First draft\n  2026 : Review : Release',
  sankey: 'sankey-beta\nDrafts,Approved,10\nDrafts,Discarded,5\nApproved,Opened,7',
  xychart:
    'xychart-beta\n  title "Drafts per month"\n  x-axis [jan, feb, mar]\n  y-axis "Drafts" 0 --> 100\n  bar [20, 50, 80]\n  line [20, 50, 80]',
  block: 'block-beta\n  columns 3\n  a b c\n  d["Wide block"]:3',
  packet: 'packet-beta\n  0-15: "Source port"\n  16-31: "Destination port"',
  kanban: 'kanban\n  todo[To do]\n    t1[Write the docs]\n  doing[Doing]\n    t2[Build]',
  architecture:
    'architecture-beta\n  group api(cloud)[API]\n  service db(database)[Database] in api\n  service server(server)[Server] in api\n  db:L -- R:server',
  radar: 'radar-beta\n  axis a["Speed"], b["Care"], c["Reach"]\n  curve x["One"]{4, 3, 5}\n  curve y["Two"]{2, 5, 3}',
  treemap: 'treemap-beta\n"Repository"\n    "Docs": 10\n    "Code": 20',
  info: 'info',
  agentflow: 'agentflow\n  start --> plan\n  plan --> act',
  swimlane: 'swimlane-beta\n  subgraph Writer\n    a1[Draft]\n  end\n  subgraph Reviewer\n    b1[Review]\n  end\n  a1 --> b1',
  treeView: 'treeView-beta\n  repository\n    docs\n    internal',
  eventModeling: 'eventmodeling\n  tf 01 cmd AddItem',
  ishikawa: 'ishikawa-beta\n  Slow start\n    Big binary\n    Cold cache',
  venn: 'venn-beta\n  set A["Docs"]\n  set B["Code"]\n  union A,B["Both"]',
  useCase: 'usecase-beta\n  actor Owner\n  Owner --> Review',
  wardley: 'wardley-beta\n  title Map\n  component Monitor [0.9, 0.2]\n  component Orca [0.5, 0.6]\n  Monitor -> Orca',
  cynefin: 'cynefin-beta\n  clear "Best practice"\n  complicated "Good practice"',
  railroad: 'railroad-beta\n  rule = sequence(terminal("a"), nonterminal("b"));',
  railroadEbnf: 'railroad-ebnf-beta\n  digit = "0" | "1" ;',
  railroadAbnf: 'railroad-abnf-beta\n  rule = "a" / "b" ;',
  railroadPeg: "railroad-peg-beta\n  rule <- 'a' / 'b' ;",
};

const corpus = readFileSync(path.join(repo, 'internal/prdrafts/testdata/github-corpus.md'), 'utf8');

const diagramsBody =
  '# Every diagram kind\n\n' +
  Object.entries(DIAGRAMS)
    .map(([k, v]) => `## ${k}\n\n\`\`\`mermaid\n${v}\n\`\`\`\n`)
    .join('\n');

const plainBody = `## No diagram and no math here

A description with **code** and a table, but neither a diagram nor a formula,
so neither library may be loaded. It costs $5, not $10.

\`\`\`go
func main() {}
\`\`\`

| a | b |
| - | - |
| 1 | 2 |
`;

const hostileBody = `# Hostile input in the GitHub mode

<script>window.__pwned = 1</script>
<img src="https://example.com/track.png" onerror="window.__pwned = 2">
<a href="javascript:window.__pwned=3">raw link</a>
<a href="https://example.com/ok" onclick="window.__pwned=4" style="position:fixed;inset:0">styled link</a>
<div class="rail-backdrop topbar" id="main" style="position:fixed;inset:0;z-index:9">borrowed classes</div>
<details ontoggle="window.__pwned=5" open><summary onclick="window.__pwned=6">summary</summary>inside</details>
<svg onload="window.__pwned=7"><circle r="5"/></svg>
<iframe src="https://example.com"></iframe>
<form action="https://example.com"><input name="q"><button>send</button></form>
<object data="https://example.com/x"></object>
<math><mi>x</mi></math>
<p title="&#x6A;avascript:x" onmouseover="window.__pwned=8">entity title</p>
<base href="https://example.com/">
<link rel="stylesheet" href="https://example.com/x.css">
<meta http-equiv="refresh" content="0;url=https://example.com">
<style>body { display: none }</style>

[click me](javascript:window.__pwned=9) and [data](data:text/html,hi) and [ok](https://example.com/ok)

![a picture](https://example.com/picture.png)

<picture><source srcset="https://example.com/a.png"><img src="https://example.com/b.png" alt="pic"></picture>

Math that tries links: $\\href{javascript:window.__pwned=10}{x}$ and $\\url{https://example.com}$ and $\\htmlClass{topbar}{y}$.

\`\`\`mermaid
%%{init: {"securityLevel": "loose"}}%%
flowchart LR
  A["<img src=x onerror=window.__pwned=11>"] --> B
  click A call alert(1)
  click B "javascript:window.__pwned=12"
\`\`\`

\`\`\`mermaid
this is not a diagram at all
\`\`\`

${'*'.repeat(500)}[${'['.repeat(300)}
`;

function longBody() {
  let s = '# A long description\n\n';
  for (let i = 1; s.length < 200 * 1024; i++) {
    s +=
      `## Part ${i}\n\nParagraph ${i} with **bold**, \`code\`, a :rocket: and a link to https://example.com/p/${i}.\n` +
      `It goes on${i % 10 === 0 ? ` with math $x_${i}^2 + y = ${i}$` : ''} for a while.\n\n` +
      `- item ${i}.1\n- [x] item ${i}.2\n\n| k | v |\n| :- | -: |\n| ${i} | ${i * 2} |\n\n` +
      (i % 5 === 0 ? '```js\nconst x = ' + i + '; // note\nfunction f(a) { return a * 2; }\n```\n\n' : '') +
      (i % 60 === 0 ? '```mermaid\nflowchart LR\n  A' + i + ' --> B' + i + '\n```\n\n' : '') +
      (i % 25 === 0 ? '> [!TIP]\n> A tip in part ' + i + '.\n\n' : '');
  }
  return s;
}

const iso = (agoMs) => new Date(Date.now() - agoMs).toISOString().replace(/\.\d+Z$/, 'Z');
const smallDiff = 'diff --git a/docs/a.md b/docs/a.md\n--- a/docs/a.md\n+++ b/docs/a.md\n@@ -1 +1 @@\n-old\n+new\n';

function writeDraft(dir, id, title, body, ago) {
  const tmp = path.join(dir, '.' + id + '.tmp');
  mkdirSync(tmp, { recursive: true });
  writeFileSync(path.join(tmp, 'body.md'), body);
  writeFileSync(path.join(tmp, 'diff.patch'), smallDiff);
  writeFileSync(
    path.join(tmp, 'draft.json'),
    JSON.stringify({
      format: 'pr-draft/1',
      title,
      repo: 'example/sample',
      base: 'main',
      head: 'docs/' + id,
      commit: 'abc1234',
      state: 'ready',
      created: iso(ago),
    }),
  );
  renameSync(tmp, path.join(dir, id));
}

const rgb = (sel, prop) => `getComputedStyle(document.querySelector(${JSON.stringify(sel)}))[${JSON.stringify(prop)}]`;
const NO_SCROLL = `(() => {
  const body = document.querySelector('#section-pr-previews .section-body');
  return document.documentElement.scrollWidth <= innerWidth + 1 && body.scrollWidth <= body.clientWidth + 1;
})()`;

/**
 * What the page takes from a diagram's frame: nothing from another sender,
 * nothing that is not a message, a height within 40 and 8000 px and at most 600
 * characters of an error.
 */
async function diagramMessages(h, open) {
  await open('diagrams', '.markdown-body.gh-render .gh-mermaid');
  await h.evaluate(`document.querySelector('.gh-mermaid').scrollIntoView({ block: 'center' })`);
  const drawn = await h.until(`!!document.querySelector('.gh-mermaid[data-gh-state="drawn"]')`, 20000);
  const got = await h.evaluate(`(() => {
    const box = document.querySelector('.gh-mermaid[data-gh-state="drawn"]');
    const frame = box.querySelector('.gh-mermaid-frame');
    const say = (data, source = frame.contentWindow) => window.dispatchEvent(new MessageEvent('message', { data, source }));
    const before = frame.style.height;
    say({ type: 'size', height: 5000 }, window);
    say({ type: 'error', message: 'forged' }, window);
    for (const bad of [null, 'size', 7, { type: 'other', height: 5000 }]) say(bad);
    const untouched = frame.style.height === before && frame.isConnected;
    say({ type: 'size', height: 1e9 });
    const most = frame.style.height;
    say({ type: 'size', height: 'none' });
    const least = frame.style.height;
    say({ type: 'error', message: 'x'.repeat(5000) });
    const text = box.querySelector('.gh-mermaid-error-text');
    return { before, untouched, most, least, said: text ? text.textContent.length : 0 };
  })()`);
  h.check('a diagram message from another sender, or no message at all, changes nothing', drawn && got.untouched, JSON.stringify(got));
  h.check(
    'a too large or malformed height is held within 40 and 8000 px, a too long error cut at 600 characters',
    got.most === '8000px' && got.least === '40px' && got.said === 600,
    JSON.stringify(got),
  );
}

async function startWithTheDrafts(ctx) {
  const { h } = ctx;
  const drafts = path.join(h.work, 'drafts');
  mkdirSync(drafts, { recursive: true });
  writeDraft(drafts, 'corpus', 'docs: every GitHub feature', corpus, 60e3);
  writeDraft(drafts, 'diagrams', 'docs: every diagram kind', diagramsBody, 120e3);
  writeDraft(drafts, 'no-extras', 'docs: no diagram, no math', plainBody, 180e3);
  writeDraft(drafts, 'hostile', 'test: hostile input', hostileBody, 240e3);
  writeDraft(drafts, 'long', 'docs: a long description', longBody(), 300e3);

  const bin = h.build();
  const cfg = h.writeConfig('config', {
    version: 1,
    source: { kind: 'demo' },
    prDrafts: { dir: drafts },
    bots: [
      { id: 'conductor', name: 'Conductor', role: 'coordinator' },
      { id: 'scribe', name: 'Scribe', parent: 'conductor', role: 'builder' },
    ],
  });
  const { base } = await h.serve(bin, ['-config', cfg]);
  console.log('program: ' + base);
  await h.browser();
  Object.assign(ctx, { base });
}

// Every request of the page and of its frames (frames may run in their
// own process: attach to them too).
async function watchTheRequests(ctx) {
  const { h, base } = ctx;
  const requests = [];
  const frameProblems = [];
  ctx.frameSessions = 0;
  h.cdp.on((msg) => {
    if (msg.method === 'Network.requestWillBeSent') requests.push(msg.params.request.url);
    if (msg.method === 'Target.attachedToTarget' && msg.params.targetInfo.type === 'iframe') {
      ctx.frameSessions++;
      const s = msg.params.sessionId;
      h.cdp.send('Network.enable', {}, s).catch(() => {});
      h.cdp.send('Runtime.enable', {}, s).catch(() => {});
      h.cdp.send('Log.enable', {}, s).catch(() => {});
      h.cdp.send('Runtime.runIfWaitingForDebugger', {}, s).catch(() => {});
    }
    if (msg.sessionId && msg.sessionId !== h.session && msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') {
      frameProblems.push(msg.params.entry.text);
    }
  });
  await h.page('Network.enable');
  await h.page('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
  const offOrigin = () =>
    requests.filter((u) => !u.startsWith(base) && !u.startsWith('data:') && !u.startsWith('blob:') && u !== 'about:blank');

  await h.viewport(1470, 900);
  await h.load(base + '#/agents');

  const open = async (id, sel = '.markdown-body') => {
    await h.evaluate(`location.hash = '#/pr-previews/${id}'`);
    return h.until(`(document.querySelector('.pr-title') || {}).textContent && !!document.querySelector(${JSON.stringify(sel)})`, 10000);
  };
  Object.assign(ctx, { requests, offOrigin, open });
}

async function librariesOnlyWhenNeeded(ctx) {
  const { h, requests, open } = ctx;
  {
    await open('no-extras', '.markdown-body.gh-render h2');
    await sleep(1500);
    h.check(
      'the description is always GitHub-rendered, with no toggle and no fallback notice',
      await h.evaluate(
        `!!document.querySelector('.markdown-body.gh-render') && !document.querySelector('.pr-render-toggle') && !/Render like GitHub/.test(document.body.textContent) && !!document.querySelector('.pr-render-notice') && document.querySelector('.pr-render-notice').hidden`,
      ),
    );
    h.check(
      'a draft without a diagram never loads the diagram library',
      !requests.some((u) => u.includes('/frames/mermaid')),
      requests.filter((u) => u.includes('frames')).join(' '),
    );
    h.check(
      'a draft without math never loads KaTeX',
      !requests.some((u) => u.includes('/vendor/katex')),
      requests.filter((u) => u.includes('katex')).join(' '),
    );
    h.check(
      '"$5, not $10" stays text',
      await h.evaluate(`document.querySelector('.markdown-body').textContent.includes('It costs $5, not $10.')`),
    );
  }
}

async function theCorpusBeforeItsDiagram(ctx) {
  const { h, open } = ctx;
  await open('corpus', '.markdown-body.gh-render .markdown-heading');
  h.check(
    'KaTeX is loaded once the draft has math',
    await h.until(`document.querySelectorAll('.markdown-body .katex').length >= 4`, 10000),
    String(await h.evaluate(`document.querySelectorAll('.markdown-body .katex').length`)),
  );
  h.check(
    'the diagram is not started while far from the screen',
    (await h.evaluate(`document.querySelectorAll('.gh-mermaid-frame').length`)) === 0,
  );
}

// 400 px below the bottom of the scrolled area: started before it shows.
async function theDiagramAsItComesNear(ctx) {
  const { h } = ctx;
  await h.evaluate(`(() => { const b = document.querySelector('#section-pr-previews .section-body'); const m = document.querySelector('.gh-mermaid');
    b.scrollTop += m.getBoundingClientRect().top - b.getBoundingClientRect().bottom - 400; })()`);
  const below = await h.evaluate(
    `document.querySelector('.gh-mermaid').getBoundingClientRect().top - document.querySelector('#section-pr-previews .section-body').getBoundingClientRect().bottom`,
  );
  h.check(
    'a diagram starts drawing while it is still below the screen',
    await h.until(`!!document.querySelector('.gh-mermaid-frame')`, 3000),
    String(below),
  );
  await h.evaluate(`document.querySelector('.gh-mermaid').scrollIntoView({ block: 'center' })`);
  h.check(
    'the diagram is drawn in its sandboxed frame',
    await h.until(
      `document.querySelector('.gh-mermaid[data-gh-state="drawn"]') && document.querySelector('.gh-mermaid-frame').getBoundingClientRect().height > 100`,
      20000,
    ),
    await h.evaluate(
      `JSON.stringify([...document.querySelectorAll('.gh-mermaid')].map((m) => [m.dataset.ghState, m.textContent.slice(0, 120)]))`,
    ),
  );
}

// What the rendered description holds, read in the page.
const renderedFacts = () => `(() => {
  const md = document.querySelector('.markdown-body');
  const q = (s) => md.querySelector(s);
  const qa = (s) => [...md.querySelectorAll(s)];
  const frame = q('.gh-mermaid-frame');
  return {
    anchors: qa('.markdown-heading > a.anchor').map((a) => a.getAttribute('href')),
    ids: qa('.markdown-heading > a.anchor').map((a) => a.id),
    headingText: q('h2.heading-element').textContent,
    inline: ['kbd', 'sub', 'sup', 'ins', 'mark', 'abbr', 's', 'samp', 'var', 'q', 'del', 'strong', 'em', 'code', 'br'].filter((t) => !q(t)),
    links: qa('a[href^="http"], a[href^="mailto"]').map((a) => a.getAttribute('href') + '|' + a.target + '|' + a.rel),
    align: [${rgb('.markdown-body th.md-align-center', 'textAlign')}, ${rgb('.markdown-body td.md-align-right', 'textAlign')}],
    boxes: qa('input[type=checkbox]').map((b) => b.disabled + '/' + b.checked),
    alerts: qa('.markdown-alert').map((a) => a.className.replace('markdown-alert ', '') + ':' + a.querySelector('.markdown-alert-title').textContent + ':' + !!a.querySelector('.markdown-alert-title svg')),
    fnrefs: qa('sup a.gh-fnref').map((a) => a.textContent + '>' + a.getAttribute('href')),
    notes: qa('section.footnotes li').map((l) => l.id + ':' + !!l.querySelector('a.data-footnote-backref')),
    emoji: qa('.gh-emoji').map((e) => e.textContent),
    notEmoji: md.textContent.includes(':not_an_emoji:'),
    dollars: md.textContent.includes('It costs $5 and $10 (no math here).'),
    katexDisplay: qa('.katex-display').length,
    details: qa('details').map((d) => d.open + ':' + d.querySelector('summary').textContent),
    highlight: qa('.highlight').map((d) => d.className.replace('highlight ', '')),
    goKeyword: getComputedStyle(q('.highlight-source-go .pl-k')).color,
    copyButtons: qa('.highlight .gh-copy, .gh-snippet .gh-copy').length,
    codeBlocks: qa('.highlight, .gh-snippet').length,
    diff: [getComputedStyle(q('.highlight-source-diff .pl-mi1')).backgroundColor, getComputedStyle(q('.highlight-source-diff .pl-md')).backgroundColor],
    suggestion: (q('.gh-suggestion-head') || {}).textContent,
    frame: frame && [frame.getAttribute('sandbox'), frame.getAttribute('src')],
    images: qa('.gh-image').map((i) => i.querySelector('.gh-image-alt').textContent + '|' + i.querySelector('.gh-image-note').textContent),
    imgs: qa('img, picture, source').length,
    html: ['dl', 'dt', 'dd', 'ruby', 'rt'].filter((t) => !q(t)),
    centred: getComputedStyle(q('p[align="center"]')).textAlign,
    foreignClasses: qa('[class]').flatMap((n) => [...n.classList]).filter((c) => !/^(gh-|pl-|markdown-|heading-element|anchor|highlight|task-list|contains-task-list|footnotes|data-footnote-backref|sr-only|md-align-|katex|mord|mbin|mrel|mopen|mclose|mpunct|minner|mop|mspace|msupsub|vlist|pstrut|sizing|reset-size|size|base|strut|mfrac|frac-line|sqrt|hide-tail|svg-align|mtight|delimsizing|delimcenter|nulldelimiter|op-symbol|large-op|small-op|mathnormal|mathrm|mathit|mathbf|accent|overline|underline|col-align|arraycolsep|mtable|newline|text|mathdefault|enclosing|amsrm|textrm|halfarrow|stretchy|hide|is-|op-limits|vlist-|ord|mult|minner|boxpad|mathsf|textsf|tag|eqn-num|cancel|clap|llap|rlap|inner|fix|fbox|mover|munder|x-arrow|brace|katex-)/.test(c))
  };
})()`;

async function headingsInlineAndTables(ctx) {
  const { h } = ctx;
  const f = await h.evaluate(renderedFacts());
  h.check(
    'headings have anchors; a repeated heading gets "-1"',
    f.anchors.includes('#tables-with-alignment') &&
      f.anchors.includes('#a-repeated-heading') &&
      f.anchors.includes('#a-repeated-heading-1') &&
      f.ids.every((i) => i.startsWith('user-content-')),
    JSON.stringify(f.anchors),
  );
  h.check(
    'inline elements of the allowlist (kbd, sub, sup, ins, mark, abbr, s, samp, var, q, br...)',
    f.inline.length === 0,
    f.inline.join(),
  );
  h.check(
    'autolinks: https, www and e-mail, opened in a new tab without referrer',
    ['https://example.com/docs', 'http://www.example.org', 'mailto:someone@example.com', 'https://example.net/path'].every((u) =>
      f.links.some((l) => l.startsWith(u + '|_blank|') && /noreferrer/.test(l)),
    ),
    f.links.join(' '),
  );
  h.check('table alignment', f.align.join() === 'center,right', f.align.join());
  h.check('task lists (disabled boxes)', f.boxes.join() === 'true/true,true/false,true/false', f.boxes.join());
  Object.assign(ctx, { f });
}

function alertsFootnotesAndMath(ctx) {
  const { h, f } = ctx;
  h.check(
    'alerts: NOTE, TIP, IMPORTANT, WARNING, CAUTION with titles and icons',
    f.alerts.join() ===
      ['note:Note', 'tip:Tip', 'important:Important', 'warning:Warning', 'caution:Caution']
        .map((x) => 'markdown-alert-' + x + ':true')
        .join(),
    f.alerts.join(),
  );
  h.check(
    'footnotes: numbered references, notes with back links',
    f.fnrefs.join() === '1>#user-content-fn-1,2>#user-content-fn-note,1>#user-content-fn-1' &&
      f.notes.join() === 'user-content-fn-1:true,user-content-fn-note:true',
    JSON.stringify([f.fnrefs, f.notes]),
  );
  h.check('emoji shortcodes from the gemoji table; unknown ones stay text', f.emoji.join() === '🚀,🎉,👍' && f.notEmoji, f.emoji.join());
  h.check(
    'math: inline, $`...`$, $$...$$ and ```math drawn by KaTeX; dollars of prices stay text',
    f.katexDisplay === 2 && f.dollars,
    JSON.stringify([f.katexDisplay, f.dollars]),
  );
  h.check(
    'collapsible sections (<details>), closed and open',
    f.details.join() === 'false:Click to expand,true:Open by default',
    f.details.join(),
  );
}

async function codeBlocks(ctx) {
  const { h, f } = ctx;
  h.check(
    'syntax highlighting for the common languages, a plain fallback',
    [
      'highlight-source-go',
      'highlight-source-js',
      'highlight-source-python',
      'highlight-source-json',
      'highlight-source-yaml',
      'highlight-source-shell',
      'highlight-text-html-basic',
      'highlight-source-css',
      'highlight-source-sql',
      'highlight-source-diff',
    ].every((c) => f.highlight.includes(c)),
    f.highlight.join(),
  );
  const isLight = await h.evaluate(`document.documentElement.dataset.theme === 'light'`);
  const theme = isLight ? 'light' : 'dark';
  h.check(`GitHub ${theme} syntax colours`, f.goKeyword === (isLight ? 'rgb(207, 34, 46)' : 'rgb(255, 123, 114)'), f.goKeyword);
  h.check('every code block has a copy button', f.copyButtons === f.codeBlocks && f.codeBlocks >= 12, `${f.copyButtons}/${f.codeBlocks}`);
  h.check(
    `diff blocks in the app diff colours (${theme})`,
    f.diff.join() === (isLight ? 'rgb(218, 251, 225),rgb(255, 235, 233)' : 'rgb(15, 42, 24),rgb(61, 17, 20)'),
    f.diff.join(),
  );
  h.check('```suggestion blocks', f.suggestion === 'Suggested change', f.suggestion);
  Object.assign(ctx, { isLight, theme });
}

async function theFrameImagesAndOtherHtml(ctx) {
  const { h, f, isLight, theme } = ctx;
  h.check(
    "the diagram frame is sandboxed (scripts only) and the program's own",
    f.frame && f.frame[0] === 'allow-scripts' && f.frame[1] === '/frames/mermaid.html',
    JSON.stringify(f.frame),
  );
  h.check(
    'images are never fetched: placeholders with alt text and the note',
    f.imgs === 0 &&
      f.images.length === 3 &&
      f.images.every((i) => i.endsWith('|images load from the network; this preview never fetches')) &&
      f.images[0].startsWith('A remote image|'),
    f.images.join(' / '),
  );
  h.check(
    'other allowed HTML: definition lists, ruby, align',
    f.html.length === 0 && f.centred === 'center',
    f.html.join() + ' ' + f.centred,
  );
  h.check('no class name from outside the renderer reaches the page', f.foreignClasses.length === 0, f.foreignClasses.slice(0, 10).join());
  const alertDark = await h.evaluate(rgb('.markdown-alert-note', 'borderLeftColor'));
  h.check(`alerts in ${theme} app-token colours`, alertDark === (isLight ? 'rgb(9, 105, 218)' : 'rgb(88, 166, 255)'), alertDark);
  await h.shot('gh-corpus-dark-1470');
  await h.audit('the GitHub-rendered corpus, 1470x900');
}

// Anchors scroll inside the description and keep the address (the route).
async function anchorsAndFootnoteLinks(ctx) {
  const { h } = ctx;
  const hashBefore = await h.evaluate('location.hash');
  await h.evaluate(`document.querySelector('a[href="#tables-with-alignment"]').scrollIntoView({ block: 'center' })`);
  const c = await h.center('a[href="#tables-with-alignment"]');
  await h.click(c[0], c[1]);
  await sleep(300);
  const jump = await h.evaluate(
    `({ hash: location.hash, top: document.getElementById('user-content-tables-with-alignment').closest('.markdown-heading').getBoundingClientRect().top })`,
  );
  h.check(
    '"#anchor" links scroll to the heading and keep the address',
    jump.hash === hashBefore && jump.top >= 0 && jump.top < 250,
    JSON.stringify(jump),
  );
  await h.evaluate(`document.querySelector('a.gh-fnref').scrollIntoView({ block: 'center' })`);
  const fc = await h.center('a.gh-fnref');
  await h.click(fc[0], fc[1]);
  await sleep(300);
  const note =
    await h.evaluate(`(() => { const r = document.getElementById('user-content-fn-1').getBoundingClientRect(); const b = document.querySelector('#section-pr-previews .section-body');
    return { top: r.top, bottom: r.bottom, hash: location.hash, scroll: b.scrollTop, max: b.scrollHeight - b.clientHeight, focus: document.activeElement && document.activeElement.id }; })()`);
  h.check(
    'a footnote reference scrolls to its note',
    note.top >= 0 && note.bottom <= 900 && note.hash === hashBefore,
    JSON.stringify(note),
  );
}

// A badly encoded anchor ("#100%") means the id as written.
async function aBadlyEncodedAnchor(ctx) {
  const { h } = ctx;
  await h.evaluate(`(() => {
    const md = document.querySelector('.markdown-body');
    const a = md.querySelector('a[href="#tables-with-alignment"]');
    a.setAttribute('href', '#100%');
    md.append(Object.assign(document.createElement('p'), { id: 'user-content-100%', textContent: 'a hundred' }));
    a.scrollIntoView({ block: 'center' });
    return true;
  })()`);
  const bad = await h.center('a[href="#100%"]');
  await h.click(bad[0], bad[1]);
  await sleep(300);
  const reached = await h.evaluate(`document.activeElement.id`);
  h.check('a badly encoded anchor scrolls to the id as written', reached === 'user-content-100%', reached);
  await h.evaluate(`(() => {
    document.getElementById('user-content-100%').remove();
    document.querySelector('.markdown-body a[href="#100%"]').setAttribute('href', '#tables-with-alignment');
    return true;
  })()`);
}

async function aDetailsSection(ctx) {
  const { h } = ctx;
  await h.evaluate(`document.querySelector('details summary').scrollIntoView({ block: 'center' })`);
  const sc = await h.center('details summary');
  await h.click(sc[0], sc[1]);
  h.check('a <details> opens on a click', await h.until(`document.querySelector('details').open`, 2000));
  await h.evaluate(`document.querySelector('details summary').focus()`);
  await h.key('Enter');
  h.check('and closes with Enter', await h.until(`!document.querySelector('details').open`, 2000));
}

async function theLightLook(ctx) {
  const { h } = ctx;
  await h.evaluate(setAppearance('light'));
  await sleep(300);
  const light = await h.evaluate(`({
    key: ${rgb('.highlight-source-go .pl-k', 'color')},
    note: ${rgb('.markdown-alert-note', 'borderLeftColor')},
    caution: ${rgb('.markdown-alert-caution .markdown-alert-title', 'color')},
    added: ${rgb('.highlight-source-diff .pl-mi1', 'backgroundColor')},
    fg: ${rgb('.markdown-body', 'color')}
  })`);
  h.check(
    'light app-token colours: syntax, alerts, diff',
    light.key === 'rgb(207, 34, 46)' &&
      light.note === 'rgb(9, 105, 218)' &&
      light.caution === 'rgb(164, 14, 38)' &&
      light.added === 'rgb(218, 251, 225)' &&
      light.fg === 'rgb(31, 35, 40)',
    JSON.stringify(light),
  );
  // A block of code stands on a ground of its own, in either look of the page.
  const grounds =
    await h.evaluate(`(() => { const pre = [...document.querySelectorAll('.markdown-body .highlight pre')][0]; let n = pre.parentElement;
    while (n && getComputedStyle(n).backgroundColor === 'rgba(0, 0, 0, 0)') n = n.parentElement;
    return { block: getComputedStyle(pre).backgroundColor, around: getComputedStyle(n || document.body).backgroundColor }; })()`);
  h.check(
    'a block of code has a ground of its own in the light theme',
    grounds.block !== 'rgba(0, 0, 0, 0)' && grounds.block !== grounds.around,
    JSON.stringify(grounds),
  );
  h.check(
    'the diagram is drawn again in the light scheme',
    await h.until(`document.querySelector('.gh-mermaid[data-gh-state="drawn"]')`, 15000),
  );
  await sleep(1500);
  await h.evaluate(`document.querySelector('.markdown-body').closest('.section-body').scrollTop = 0`);
  await h.shot('gh-corpus-light-1470');
  await h.audit('the GitHub-rendered corpus (light), 1470x900');
  await h.evaluate(`document.querySelector('.gh-mermaid').scrollIntoView({ block: 'center' })`);
  await sleep(500);
  await h.shot('gh-corpus-light-1470-diagram');
}

async function noToggleNorRememberedSetting(ctx) {
  const { h } = ctx;
  h.check(
    'no "Render like GitHub" toggle exists',
    await h.evaluate(
      `!document.querySelector('.pr-render-toggle') && ![...document.querySelectorAll('button')].some((b) => /Render like GitHub|Plain/.test(b.textContent))`,
    ),
  );
  await h.evaluate(`localStorage.setItem('agent-monitor.prRenderGithub', 'false')`);
  await h.page('Page.reload');
  await h.until(`!!document.querySelector('.markdown-body')`, 10000);
  h.check(
    'an old remembered "off" setting is ignored: still GitHub-rendered',
    await h.until(`!!document.querySelector('.markdown-body.gh-render .markdown-alert')`, 5000),
  );
  await h.evaluate(`localStorage.removeItem('agent-monitor.prRenderGithub')`);
}

// The rich version missing (as when the draft is too large for it): the
// plain renderer takes over by itself, with a one-line notice.
async function thePlainFallback(ctx) {
  const { h } = ctx;
  await h.page('Page.addScriptToEvaluateOnNewDocument', {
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
  await h.evaluate(`sessionStorage.setItem('__blankRich', '1')`);
  await h.page('Page.reload');
  await h.until(`!!document.querySelector('.pr-title') || !!document.querySelector('.markdown-body')`, 10000);
  await h.evaluate(`location.hash = '#/pr-previews/corpus'`);
  h.check(
    'the plain fallback takes over by itself, with a one-line notice',
    await h.until(
      `!!document.querySelector('.markdown-body h2') && !document.querySelector('.markdown-body.gh-render') && !document.querySelector('.pr-render-notice').hidden && /^Shown in plain form: .+\\.$/.test(document.querySelector('.pr-render-notice').textContent)`,
      5000,
    ),
    await h.evaluate(`(document.querySelector('.pr-render-notice') || {}).textContent`),
  );
  const plain = await h.evaluate(`(() => {
    const md = document.querySelector('.markdown-body');
    return { kbdText: md.textContent.includes('<kbd>Ctrl</kbd>'), kbd: !!md.querySelector('kbd'), alerts: md.querySelectorAll('.markdown-alert').length, katex: md.querySelectorAll('.katex').length, frames: md.querySelectorAll('iframe').length };
  })()`);
  h.check(
    'the fallback is the safe renderer: raw HTML as text, no alerts, math or frames',
    plain.kbdText && !plain.kbd && plain.alerts === 0 && plain.katex === 0 && plain.frames === 0,
    JSON.stringify(plain),
  );
  await h.audit('the plain fallback (light), 1470x900');
  await h.evaluate(`sessionStorage.removeItem('__blankRich')`);
  await h.page('Page.reload');
  h.check(
    'after the fallback case, GitHub rendering is back',
    await h.until(
      `!!document.querySelector('.markdown-body.gh-render .markdown-alert') && document.querySelector('.pr-render-notice').hidden`,
      8000,
    ),
  );
}

async function atPhoneWidth(ctx) {
  const { h } = ctx;
  await h.viewport(390, 844);
  for (const scheme of ['dark', 'light']) {
    await h.evaluate(setAppearance(scheme));
    await h.until(`!!document.querySelector('.markdown-body.gh-render')`, 3000);
    await h.until(`!document.querySelector('.gh-mermaid[data-gh-state="drawing"]')`, 15000);
    await sleep(400);
    h.check(`phone (${scheme}, GitHub): the description fits without sideways scrolling`, await h.evaluate(NO_SCROLL));
    await h.evaluate(`document.querySelector('.markdown-body').closest('.section-body').scrollTop = 0`);
    await h.shot(`gh-corpus-${scheme}-390`);
    await h.audit(`the GitHub-rendered corpus (${scheme}), 390x844`);
  }
  await h.evaluate(`document.querySelector('.gh-mermaid').scrollIntoView({ block: 'center' })`);
  await sleep(600);
  const phoneFrame = await h.evaluate(
    `(() => { const fr = document.querySelector('.gh-mermaid-frame'); const r = fr.getBoundingClientRect(); return { w: r.width, h: r.height, inner: innerWidth }; })()`,
  );
  h.check(
    'phone: the diagram fits the width',
    phoneFrame.w > 200 && phoneFrame.w <= phoneFrame.inner && phoneFrame.h > 60,
    JSON.stringify(phoneFrame),
  );
  await h.shot('gh-corpus-light-390-diagram');
}

async function everyDiagramKind(ctx) {
  const { h, open } = ctx;
  for (const [w, hh] of [
    [1470, 900],
    [390, 844],
  ]) {
    await h.viewport(w, hh);
    for (const scheme of ['dark', 'light']) {
      await h.evaluate(setAppearance(scheme));
      await open('diagrams', '.markdown-body.gh-render .gh-mermaid');
      // Scroll through so that every frame starts.
      const n = await h.evaluate(`document.querySelectorAll('.gh-mermaid').length`);
      for (let i = 0; i < n; i++) {
        await h.evaluate(`document.querySelectorAll('.gh-mermaid')[${i}].scrollIntoView({ block: 'center' })`);
        await sleep(60);
      }
      await h.until(
        `![...document.querySelectorAll('.gh-mermaid')].some((m) => m.dataset.ghState !== 'drawn' && m.dataset.ghState !== 'error')`,
        60000,
      );
      const kinds = await h.evaluate(`[...document.querySelectorAll('.markdown-heading h2')].map((hd) => {
        const box = hd.closest('.markdown-heading').nextElementSibling;
        const fr = box.querySelector('.gh-mermaid-frame');
        return hd.textContent + ':' + box.dataset.ghState + ':' + (fr ? Math.round(fr.getBoundingClientRect().height) : 0) + ':' + ((box.querySelector('.gh-mermaid-error-text') || {}).textContent || '');
      })`);
      const bad = kinds.filter((k) => !/:drawn:\d+:$/.test(k) || Number(k.split(':')[2]) < 40);
      h.check(
        `every diagram kind is drawn (${Object.keys(DIAGRAMS).length} kinds, ${scheme}, ${w}x${hh})`,
        kinds.length === Object.keys(DIAGRAMS).length && bad.length === 0,
        bad.slice(0, 6).join(' | '),
      );
      if (w < 500) h.check(`phone (${scheme}): the diagrams fit without sideways scrolling`, await h.evaluate(NO_SCROLL));
      for (const k of ['flowchart', 'sequence', 'gantt', 'pie', 'mindmap', 'railroad']) {
        await h.evaluate(
          `[...document.querySelectorAll('.markdown-heading h2')].find((x) => x.textContent === ${JSON.stringify(k)}).scrollIntoView({ block: 'start' })`,
        );
        await sleep(150);
        await h.shot(`gh-diagrams-${k}-${scheme}-${w}`);
      }
    }
  }
  await h.viewport(1470, 900);
}

// The page's own allowlist, fed raw HTML directly.
// The server never writes event attributes; fed them here on purpose,
// Chrome reports each one as a CSP violation already while parsing into
// the inert document (the handler never runs). Those reports, and only
// those, are expected from this step.
async function thePagesOwnAllowlist(ctx) {
  const { h } = ctx;
  const before = h.problems.length;
  const direct = await h.evaluate(`(async () => {
    const m = await import('/sections/prrender.js');
    const box = document.createElement('div');
    box.append(m.githubFragment('<p onclick="window.__pwned=20" style="position:fixed" class="topbar pl-k" id="main">p</p>' +
      '<a href="javascript:window.__pwned=21">j</a><a href=" https://example.com/x">s</a><a href="https://example.com/ok" target="_self">ok</a>' +
      '<img src="https://example.com/x.png" onerror="window.__pwned=22"><script>window.__pwned=23</script><style>body{display:none}</style>' +
      '<iframe src="https://example.com"></iframe><svg onload="window.__pwned=24"></svg><form><input type="text"></form>' +
      '<span id="user-content-ok" data-icon="evil" role="button" title="t">x</span><input type="checkbox" checked onchange="x">' +
      '<td colspan="2 onmouseover=x">c</td><ol start="3x"><li>l</li></ol>'));
    const all = [...box.querySelectorAll('*')];
    return {
      tags: all.map((n) => n.tagName.toLowerCase()).join(),
      attrs: all.flatMap((n) => [...n.attributes].map((a) => n.tagName.toLowerCase() + '[' + a.name + '=' + a.value + ']')),
      text: box.textContent,
      pwned: window.__pwned === undefined ? 'no' : String(window.__pwned)
    };
  })()`);
  const okAttrs = new Set([
    'p[class=pl-k]',
    'a[href=https://example.com/ok]',
    'a[href=https://example.com/x]',
    'a[target=_blank]',
    'a[rel=noopener noreferrer nofollow]',
    'a[referrerpolicy=no-referrer]',
    'span[id=user-content-ok]',
    'span[title=t]',
    'input[type=checkbox]',
    'input[disabled=]',
    'input[class=task-list-item-checkbox]',
    'input[tabindex=-1]',
  ]);
  h.check(
    "the page's own allowlist removes everything the server would never write",
    direct.pwned === 'no' &&
      !/script|style|iframe|svg|form|img/.test(direct.tags) &&
      direct.attrs.every((a) => okAttrs.has(a)) &&
      !direct.text.includes('__pwned'),
    JSON.stringify(direct),
  );
  await sleep(300);
  const raised = h.problems.splice(before);
  h.check(
    'the raw event attributes were blocked by the page policy, not run',
    raised.every((p) => /Executing inline event handler|CSP violation: script-src(?:-attr)? inline$/.test(p)) && direct.pwned === 'no',
    raised
      .filter((p) => !/Executing inline event handler/.test(p))
      .slice(0, 3)
      .join(' | '),
  );
}

// What the page holds of a hostile draft, read in the page.
const HOSTILE_FACTS = `(() => {
  const md = document.querySelector('.markdown-body');
  const all = [...md.querySelectorAll('*')];
  return {
    pwned: window.__pwned === undefined ? 'no' : String(window.__pwned),
    bad: all.filter((n) => ['SCRIPT', 'IMG', 'IFRAME', 'OBJECT', 'EMBED', 'STYLE', 'FORM', 'BUTTON', 'BASE', 'LINK', 'META', 'SOURCE', 'PICTURE'].includes(n.tagName.toUpperCase()) && !n.classList.contains('gh-mermaid-frame') && !n.classList.contains('gh-copy')).length,
    svgOutsideKatex: all.filter((n) => n.tagName.toLowerCase() === 'svg' && !n.closest('.katex') && !n.classList.contains('gh-svg')).length,
    events: all.filter((n) => [...n.attributes].some((a) => /^on/i.test(a.name))).length,
    styles: all.filter((n) => n.hasAttribute('style') && !n.closest('.katex') && !n.classList.contains('gh-mermaid-frame')).length,
    hrefs: [...md.querySelectorAll('a[href]')].map((a) => a.getAttribute('href')),
    borrowed: md.querySelectorAll('.rail-backdrop, .topbar, #main').length,
    fixed: all.filter((n) => getComputedStyle(n).position === 'fixed').length,
    frames: [...md.querySelectorAll('iframe')].map((f) => f.getAttribute('sandbox') + ' ' + f.getAttribute('src')),
    errors: [...md.querySelectorAll('.gh-mermaid-error-title')].map((e) => e.textContent),
    bodyShown: getComputedStyle(document.body).display
  };
})()`;

async function hostileInputInDetail(ctx) {
  const { h, open } = ctx;
  const setScheme = (s) => h.evaluate(setAppearance(s));
  await setScheme('dark');
  await open('hostile', '.markdown-body.gh-render');
  await h.until(`!!document.querySelector('.markdown-body.gh-render h1')`, 5000);
  for (let i = 0; i < 2; i++) {
    await h.evaluate(`document.querySelectorAll('.gh-mermaid')[${i}].scrollIntoView({ block: 'center' })`);
    await sleep(100);
  }
  await h.until(
    `[...document.querySelectorAll('.gh-mermaid')].every((m) => m.dataset.ghState === 'drawn' || m.dataset.ghState === 'error')`,
    25000,
  );
  await h.until(`document.querySelectorAll('.markdown-body .katex, .markdown-body .gh-math-error').length >= 3`, 8000);
  await sleep(800);
  const hv = await h.evaluate(HOSTILE_FACTS);
  h.check('hostile input runs nothing (page and diagram frames)', hv.pwned === 'no', hv.pwned);
  h.check(
    'no script, image, frame, form, style, base, link or meta from the draft',
    hv.bad === 0 && hv.svgOutsideKatex === 0,
    JSON.stringify(hv),
  );
  h.check(
    'no event attributes and no style attributes from the draft',
    hv.events === 0 && hv.styles === 0,
    JSON.stringify([hv.events, hv.styles]),
  );
  h.check(
    'links only to http(s), mailto and anchors',
    hv.hrefs.every((u) => /^(https?:|mailto:|#)/.test(u)) && hv.hrefs.includes('https://example.com/ok'),
    hv.hrefs.join(' '),
  );
  h.check(
    "a draft cannot borrow the page's own classes or ids, nor cover the page",
    hv.borrowed === 0 && hv.fixed === 0 && hv.bodyShown !== 'none',
    JSON.stringify([hv.borrowed, hv.fixed, hv.bodyShown]),
  );
  h.check(
    'only the sandboxed diagram frames are frames',
    hv.frames.every((x) => x === 'allow-scripts /frames/mermaid.html'),
    hv.frames.join(' | '),
  );
  h.check('a broken diagram says so like GitHub', hv.errors.includes('Unable to render rich display'), hv.errors.join());
  h.check('math cannot make links', !(await h.evaluate(`!!document.querySelector('.markdown-body .katex a')`)));
  await h.shot('gh-hostile-dark-1470');
  Object.assign(ctx, { setScheme, hostileFacts: HOSTILE_FACTS });
}

const keptNothingForeign = (x) =>
  x.pwned === 'no' &&
  x.bad === 0 &&
  x.events === 0 &&
  x.styles === 0 &&
  x.fixed === 0 &&
  x.borrowed === 0 &&
  x.hrefs.every((u) => /^(https?:|mailto:|#)/.test(u));

async function theHostileDraft(ctx) {
  const { h, open, hostileFacts, w, hh, scheme, gh } = ctx;
  const label = `${gh ? 'GitHub' : 'Plain'}, ${scheme}, ${w}x${hh}`;
  await open('hostile', '.markdown-body.gh-render');
  if (gh) {
    await h.evaluate(`document.querySelectorAll('.gh-mermaid').forEach((m) => m.scrollIntoView({ block: 'center' }))`);
    await h.until(
      `[...document.querySelectorAll('.gh-mermaid')].every((m) => m.dataset.ghState === 'drawn' || m.dataset.ghState === 'error')`,
      25000,
    );
  }
  await sleep(500);
  const x = await h.evaluate(hostileFacts);
  h.check(`hostile input (${label}): nothing runs, nothing foreign is kept`, keptNothingForeign(x), JSON.stringify(x).slice(0, 300));
  if (w < 500) h.check(`phone (${label}): the hostile draft fits`, await h.evaluate(NO_SCROLL));
  await h.evaluate(`document.querySelector('#section-pr-previews .section-body').scrollTop = 0`);
  await h.shot(`${gh ? 'gh' : 'plain'}-hostile-${scheme}-${w}`);
  Object.assign(ctx, { label });
}

const longDraftKeptUp = ({ shown, ready, tick, info }, gh) =>
  shown < 10000 && ready < 20000 && tick < 2000 && info.headings > 300 && (!gh || info.math > 10);

async function theLongDescription(ctx) {
  const { h, open, longTimes, w, scheme, gh, label } = ctx;
  const t0 = Date.now();
  await open('long', gh ? '.markdown-body.gh-render .markdown-heading' : '.markdown-body h2');
  const shown = Date.now() - t0;
  if (gh) await h.until(`document.querySelectorAll('.markdown-body .katex').length > 10`, 20000);
  const ready = Date.now() - t0;
  const info =
    await h.evaluate(`({ headings: document.querySelectorAll('.markdown-body h2').length, math: document.querySelectorAll('.markdown-body .katex').length,
          frames: document.querySelectorAll('.markdown-body .gh-mermaid-frame').length, diagrams: document.querySelectorAll('.markdown-body .gh-mermaid').length })`);
  const tick = await h.evaluate(
    `new Promise((r) => { const t = performance.now(); requestAnimationFrame(() => requestAnimationFrame(() => r(performance.now() - t))); })`,
  );
  longTimes.push({ label, shown, ready, tick: Math.round(tick) });
  // Generous: check-times runs every check three times on machines
  // that may be throttled; a slow path is minutes, not seconds.
  h.check(
    `a long description (200 KiB, ${label}) is shown within 10 s, its math within 20 s, and the page stays responsive`,
    longDraftKeptUp({ shown, ready, tick, info }, gh),
    JSON.stringify({ shown, ready, tick, info }),
  );
  if (gh) h.check(`diagrams far from the screen are not started (${label})`, info.frames < info.diagrams, JSON.stringify(info));
  if (w < 500) h.check(`phone (${label}): the long description fits`, await h.evaluate(NO_SCROLL));
  await h.shot(`${gh ? 'gh' : 'plain'}-long-${scheme}-${w}`);
}

async function hostileAndLongAtEverySize(ctx) {
  const { h, open, setScheme, hostileFacts } = ctx;
  const longTimes = [];
  for (const [w, hh] of [
    [1470, 900],
    [390, 844],
  ]) {
    await h.viewport(w, hh);
    for (const scheme of ['dark', 'light']) {
      await setScheme(scheme);
      for (const gh of [true]) {
        const at = { h, open, hostileFacts, longTimes, w, hh, scheme, gh };
        await theHostileDraft(at);
        await theLongDescription(at);
      }
    }
  }
  console.log('long description times (ms): ' + JSON.stringify(longTimes));
  await h.viewport(1470, 900);
}

async function theDiagramFrames(ctx) {
  const { h, base, requests, offOrigin, open } = ctx;
  await diagramMessages(h, open);

  const frameRequests = requests.filter((u) => u.startsWith(base + 'frames/'));
  console.log(`diagram frames: ${frameRequests.length} loaded, ${ctx.frameSessions} attached as their own targets`);
  h.check(
    'the diagram frames ask for nothing but their own document',
    frameRequests.length > 0 && frameRequests.every((u) => u === base + 'frames/mermaid.html'),
    [...new Set(frameRequests)].join(' '),
  );
  h.check('nothing was fetched from anywhere but the program', offOrigin().length === 0, offOrigin().slice(0, 5).join(' '));
  h.check('no console errors, exceptions or CSP violations', h.problems.length === 0, h.problems.slice(0, 5).join(' | '));
}

await Harness.main(async (h) => {
  const ctx = { h };
  await startWithTheDrafts(ctx);
  await watchTheRequests(ctx);
  await librariesOnlyWhenNeeded(ctx);
  await theCorpusBeforeItsDiagram(ctx);
  await theDiagramAsItComesNear(ctx);
  await headingsInlineAndTables(ctx);
  alertsFootnotesAndMath(ctx);
  await codeBlocks(ctx);
  await theFrameImagesAndOtherHtml(ctx);
  await anchorsAndFootnoteLinks(ctx);
  await aBadlyEncodedAnchor(ctx);
  await aDetailsSection(ctx);
  await theLightLook(ctx);
  await noToggleNorRememberedSetting(ctx);
  await thePlainFallback(ctx);
  await atPhoneWidth(ctx);
  await everyDiagramKind(ctx);
  await thePagesOwnAllowlist(ctx);
  await hostileInputInDetail(ctx);
  await hostileAndLongAtEverySize(ctx);
  await theDiagramFrames(ctx);
});
