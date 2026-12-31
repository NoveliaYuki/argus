// The safe Markdown renderer of the documents (web/v3/markdown.js) on a small
// stand-in for the page's document, on invented text. Run with:
// node --test test/unit

import test from 'node:test';
import assert from 'node:assert/strict';
import { renderMarkdown, plainMarkdown, splitFrontMatter } from '../../web/v3/markdown.js';
import { shownFile } from '../../web/v3/taskfile.js';

const escape = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const textNode = (text) => ({ nodeType: 3, text: String(text), textContent: String(text) });

// What the renderer asks of an element, and nothing else: markup given as
// text (innerHTML and its like) fails the test that tried it.
class Element {
  constructor(tag) {
    this.tag = tag;
    this.className = '';
    this.attributes = {};
    this.dataset = {};
    this.style = {};
    this.listeners = {};
    this.childNodes = [];
    this.value = '';
    this.classList = {
      add: (c) => {
        this.className += (this.className ? ' ' : '') + c;
      },
    };
    for (const name of ['innerHTML', 'outerHTML'])
      Object.defineProperty(this, name, {
        set() {
          throw new Error(name + ' was set');
        },
      });
  }
  addEventListener(type, fn) {
    (this.listeners[type] ||= []).push(fn);
  }
  click() {
    for (const fn of this.listeners.click || []) fn();
  }
  select() {}
  remove() {
    this.removed = true;
  }
  append(...nodes) {
    this.childNodes.push(...nodes);
  }
  replaceChildren(...nodes) {
    this.childNodes = nodes;
  }
  insertAdjacentHTML() {
    throw new Error('insertAdjacentHTML was called');
  }
  setAttribute(name, value) {
    this.attributes[name] = String(value);
  }
  get textContent() {
    return this.childNodes.map((n) => (n.text !== undefined ? n.text : n.textContent)).join('');
  }
  set textContent(text) {
    this.childNodes = [textNode(text)];
  }
}

const bodyNodes = [];
globalThis.document = /** @type {any} */ ({
  createElement: (tag) => new Element(tag),
  createTextNode: (text) => textNode(text),
  body: { append: (...nodes) => bodyNodes.push(...nodes) },
  execCommand: () => false,
});

// The tree as markup: class, attributes, data, then the properties set.
function show(n) {
  if (n.text !== undefined) return escape(n.text);
  const attrs = [
    ...(n.className ? [['class', n.className]] : []),
    ...Object.entries(n.attributes),
    ...Object.entries(n.dataset).map(([k, v]) => ['data-' + k, v]),
    ...(n.disabled ? [['disabled', '']] : []),
    ...(n.checked ? [['checked', '']] : []),
  ]
    .map(([k, v]) => (v === '' ? ` ${k}` : ` ${k}="${escape(v)}"`))
    .join('');
  return `<${n.tag}${attrs}>${n.childNodes.map(show).join('')}</${n.tag}>`;
}

const md = (src) => show(renderMarkdown(src)).replace(/^<div class="md">|<\/div>$/g, '');

const all = (n) => (n.text !== undefined ? [] : [n, ...n.childNodes.flatMap(all)]);
const links = (src) =>
  all(renderMarkdown(src))
    .filter((n) => n.tag === 'a')
    .map((n) => n.attributes.href);
const out = (href, label = href) => `<a class="md-ext" href="${href}" target="_blank" rel="noopener noreferrer">${label}</a>`;
const no = (label) => `<span class="md-nolink">${label}</span>`;

test('bold, italic, struck-through and code', () => {
  assert.equal(
    md('**one** __two__ *three* _four_ ~~five~~ `six`'),
    '<p><strong>one</strong> <strong>two</strong> <em>three</em> <em>four</em> <del>five</del> <code>six</code></p>',
  );
  assert.equal(md('**a ~~b~~ c** and `` a ` b ``'), '<p><strong>a <del>b</del> c</strong> and <code>a ` b</code></p>');
  assert.equal(md('2 * 3 * 4, snake_case_name and a ** b'), '<p>2 * 3 * 4, snake_case_name and a ** b</p>');
});

test('an image is shown as its name and never loaded', () => {
  assert.equal(md('![a red square](https://example.org/square.png)'), '<p><span class="md-image">[image: a red square]</span></p>');
  assert.equal(md('![](data:image/png;base64,AAAA "title")'), '<p><span class="md-image">[image]</span></p>');
});

test('a bare https address and a task or job id become links', () => {
  assert.equal(md('See https://example.org/a.'), `<p>See ${out('https://example.org/a')}.</p>`);
  assert.equal(md('(https://example.org)'), `<p>(${out('https://example.org/', 'https://example.org')})</p>`);
  assert.equal(
    md('T-7 and J-9'),
    '<p><a class="md-int" href="#/agents/task/T-7">T-7</a> and <a class="md-int" href="#/agents/job/J-9">J-9</a></p>',
  );
  assert.equal(
    md('[the job](#/task/T-7) [app](#/usage)'),
    '<p><a class="md-int" href="#/agents/task/T-7">the job</a> <a class="md-int" href="#/usage">app</a></p>',
  );
});

test('a link with an address that cannot be parsed stays text, with why', () => {
  assert.equal(md('[here](https://[)'), `<p>${no('here')}</p>`);
  const span = all(renderMarkdown('[here](https://[)')).find((n) => n.tag === 'span');
  assert.match(/** @type {any} */ (span).title, /only app routes and https/);
});

test('script, data, file, plain http and relative links are never links', () => {
  const bad = [
    'javascript:alert(1)',
    'JavaScript:alert(1)',
    'data:text/html;base64,AAAA',
    'vbscript:x',
    'file:///etc/hosts',
    'http://example.org',
    '//example.org',
    '../secret',
    'https://user:word@example.org',
    'https://a.example\\@b.example',
    '#/x?<y>',
  ];
  for (const url of bad) assert.deepEqual(links(`[go](${url})`), [], url);
  assert.equal(md('[go](javascript:alert(1))'), `<p>${no('go')})</p>`);
});

test('raw HTML is shown as text and makes no element of its own', () => {
  const src =
    '<script>alert(1)</script>\n\n<img src=x onerror="alert(2)">\n\n# <b>head</b>\n\n> <iframe></iframe>\n\n- <a href="javascript:x">a</a>\n\n| <style> |\n|---|\n| <svg onload=x> |';
  const tags = new Set(all(renderMarkdown(src)).map((n) => n.tag));
  assert.deepEqual([...tags].sort(), ['blockquote', 'div', 'h1', 'li', 'p', 'span', 'table', 'tbody', 'td', 'th', 'thead', 'tr', 'ul']);
  assert.deepEqual(
    all(renderMarkdown(src)).flatMap((n) => Object.keys(n.attributes)),
    [],
  );
  assert.match(md(src), /^<p>&lt;script&gt;alert\(1\)&lt;\/script&gt;<\/p><p>&lt;img src=x onerror=&quot;alert\(2\)&quot;&gt;<\/p>/);
});

test('a table, also with a pipe inside a cell and short rows', () => {
  assert.equal(
    md('| name | rule |\n|:---|---:|\n| a \\| b | **c** |\n| d |\n\nafter'),
    '<div class="md-table"><table><thead><tr><th>name</th><th>rule</th></tr></thead><tbody>' +
      '<tr><td>a | b</td><td><strong>c</strong></td></tr><tr><td>d</td><td></td></tr></tbody></table></div><p>after</p>',
  );
  assert.equal(
    md('text\nx | y\n--|--\n1 | 2'),
    '<p>text</p><div class="md-table"><table><thead><tr><th>x</th><th>y</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table></div>',
  );
});

test('a list item goes on in the next unindented line', () => {
  assert.equal(
    md('- first part\nsecond **part**\n- next'),
    '<ul><li><span class="md-li">first part second <strong>part</strong></span></li><li><span class="md-li">next</span></li></ul>',
  );
});

test('task, numbered and nested lists', () => {
  assert.equal(
    md('3. [x] done\n4. [ ] open'),
    '<ol start="3"><li class="md-task"><input class="md-check" type="checkbox" disabled checked></input><span class="md-li">done</span></li>' +
      '<li class="md-task"><input class="md-check" type="checkbox" disabled></input><span class="md-li">open</span></li></ol>',
  );
  assert.equal(
    md('- a\n  - b\n\n  more\n- c'),
    '<ul><li><span class="md-li">a</span><ul><li><span class="md-li">b</span></li></ul><p>more</p></li><li><span class="md-li">c</span></li></ul>',
  );
});

const wrapCode = (inner, lang = '') =>
  `<div class="md-code-wrap"><pre class="md-code"${lang ? ` data-lang="${lang}"` : ''}><code>${inner}</code></pre><button class="md-copy" type="button" aria-label="Copy code">Copy</button></div>`;

test('headings, rules, quotes, fences and front matter', () => {
  assert.equal(
    md('## Two ##\n---\n> said\n> again\n\n~~~js\n<b>\n~~~'),
    '<h2>Two</h2><hr></hr><blockquote><p>said again</p></blockquote>' + wrapCode('&lt;b&gt;', 'js'),
  );
  assert.deepEqual(splitFrontMatter('---\r\ntitle: "A note"\r\nby: Someone\r\n---\r\ntext'), {
    front: { title: 'A note', by: 'Someone' },
    body: 'text',
  });
  assert.deepEqual(splitFrontMatter('text'), { front: {}, body: 'text' });
  assert.equal(md(null), '');
});

test('a link holds no other link', () => {
  assert.equal(md('[T-12](https://example.org)'), `<p>${out('https://example.org/', 'T-12')}</p>`);
  assert.equal(
    md('[**see** https://a.example/x](#/usage)'),
    '<p><a class="md-int" href="#/usage"><strong>see</strong> https://a.example/x</a></p>',
  );
  assert.equal(md('[**J-9**](#/usage)'), '<p><a class="md-int" href="#/usage"><strong>J-9</strong></a></p>');
  assert.deepEqual(links('[](https://example.org/x)'), ['https://example.org/x']);
  // A label whose own address is refused stays text, and an id in it a link.
  assert.deepEqual(links('[T-12](tasks/T-12.md)'), ['#/agents/task/T-12']);
});

test('a list nested with a tab stays a list', () => {
  const nested = (tag) => `<ul><li><span class="md-li">a</span><${tag}><li><span class="md-li">b</span></li></${tag}></li></ul>`;
  assert.equal(md('- a\n\t- b'), nested('ul'));
  assert.equal(md('- a\n\t1. b'), nested('ol'));
});

test('a heading loses a closing run of # only after a space', () => {
  assert.equal(md('## Notes on C#'), '<h2>Notes on C#</h2>');
  assert.equal(md('# F# and C# ##'), '<h1>F# and C#</h1>');
  assert.equal(md('### ###'), '<h3></h3>');
});

test('a row may end in a pipe of its last cell', () => {
  const cell = (src) => md(src).match(/<tbody><tr><td>(.*?)<\/td>/)?.[1];
  assert.equal(cell('a | b\n--|--\nx | y\\|'), 'x');
  assert.equal(cell('| a |\n|---|\n| y \\|'), 'y |');
  assert.match(md('a | b\n--|--\nx | y\\|'), /<td>y\|<\/td><\/tr>/);
});

test('a rule, a quote or a table under a list item is not its text', () => {
  const list = '<ul><li><span class="md-li">item</span></li></ul>';
  for (const rule of ['***', '___', '---']) assert.equal(md('- item\n' + rule), list + '<hr></hr>', rule);
  assert.equal(md('- item\n> said'), list + '<blockquote><p>said</p></blockquote>');
  assert.equal(
    md('- item\n| a |\n|---|'),
    list + '<div class="md-table"><table><thead><tr><th>a</th></tr></thead><tbody></tbody></table></div>',
  );
});

test('a spaced rule under a list item is a rule', () => {
  const list = (text) => `<ul><li><span class="md-li">${text}</span></li></ul>`;
  for (const rule of ['* * *', '- - -', '- --']) {
    assert.equal(md('- item\n' + rule), list('item') + '<hr></hr>', rule);
    assert.equal(md('- item\n' + rule + '\n- next'), list('item') + '<hr></hr>' + list('next'), rule);
  }
  assert.equal(md('1. item\n- - -'), '<ol><li><span class="md-li">item</span></li></ol><hr></hr>');
  // Indented to the item's text, it is part of the item.
  assert.equal(md('- item\n  * * *'), '<ul><li><span class="md-li">item</span><hr></hr></li></ul>');
});

test('a code block inside a list item keeps its tabs', () => {
  const code = (src) => /<code>([\s\S]*?)<\/code>/.exec(md(src))?.[1];
  // Only the item's own indent goes, written with spaces or with a tab.
  assert.equal(code('- a\n  ```\n  \tx\n  y\tz\n  ```'), '\tx\ny\tz');
  assert.equal(code('- a\n\t```\n\t\tx\n\ty\tz\n\t```'), '\tx\ny\tz');
  assert.equal(code('- a\n  - b\n\t\t```\n\t\t\tx\n\t\t```'), '\tx');
  // One tab that reaches past the outer item's indent holds the block together.
  assert.equal(
    md('- a\n  - b\n\t```\n\tx\n\t```'),
    '<ul><li><span class="md-li">a</span><ul><li><span class="md-li">b</span>' + wrapCode('x') + '</li></ul></li></ul>',
  );
  // What the fence itself is indented by is not part of the code.
  assert.equal(code('  ```\n  x\n    y\n z\n  ```'), 'x\n  y\nz');
  assert.equal(code('\t```\n\tx\n\t```'), 'x');
  // Outside a block, tabs past the indent still count: no rule and no quote.
  for (const [line, text] of [
    ['---', '---'],
    ['> q', '&gt; q'],
  ]) {
    assert.equal(md('- a\n\t\t' + line), `<ul><li><span class="md-li">a</span><p>${text}</p></li></ul>`);
  }
  // After the block, a list nested with a tab is nested as before.
  assert.equal(
    md('- a\n\t~~~\n\t~~~\n\t- b\n\t\t- c'),
    '<ul><li><span class="md-li">a</span><pre class="md-code"><code></code></pre><ul><li><span class="md-li">b</span><ul><li><span class="md-li">c</span></li></ul></li></ul></li></ul>',
  );
});

test('in a table a long id or path is marked apart from the words', () => {
  const rows = (cell) => md('| a |\n|---|\n| ' + cell + ' |').replace(/^.*<tbody><tr><td>|<\/td><\/tr>.*$/g, '');
  const long = (text) => `<span class="md-long">${text}</span>`;
  assert.equal(rows('Recommendation, infrastructure.'), 'Recommendation, infrastructure.');
  assert.equal(rows('in harbour/north/quay.md now'), `in ${long('harbour/north/quay.md')} now`);
  assert.equal(rows('**lanternkeeperledger**'), `<strong>${long('lanternkeeperledger')}</strong>`);
  assert.equal(rows('`meadow_lantern_ledger`'), `<code>${long('meadow_lantern_ledger')}</code>`);
  assert.equal(md('harbour/north/quay.md'), '<p>harbour/north/quay.md</p>');
  // What stands between the long runs stays one text, to be searched as before.
  const cell = all(renderMarkdown('| a |\n|---|\n| see the harbour/north/quay.md now and then |')).find((n) => n.tag === 'td');
  assert.equal(cell.childNodes.length, 3);
});

// The cells under the head of a one-column table.
const cellOf = (text) => md('| a |\n|---|\n| ' + text + ' |').replace(/^.*<tbody><tr><td>|<\/td><\/tr>.*$/g, '');
const marked = (text) => `<span class="md-long">${text}</span>`;

test('a path that holds an id is one run, whatever nodes it is made of', () => {
  const job = `<a class="md-int" href="#/agents/job/J-91">${marked('J-91')}</a>`;
  assert.equal(cellOf('in runs/J-91/verdict.json now'), `in ${marked('runs/')}${job}${marked('/verdict.json')} now`);
  assert.equal(
    cellOf('**runs**/quay/`ledger.md`'),
    `<strong>${marked('runs')}</strong>${marked('/quay/')}<code>${marked('ledger.md')}</code>`,
  );
  assert.equal(
    cellOf('[see runs/J-91/verdict.json](#/usage)'),
    `<a class="md-int" href="#/usage">see ${marked('runs/')}${marked('J-91')}${marked('/verdict.json')}</a>`,
  );
  // A short run cut by a link is no long one.
  assert.doesNotMatch(cellOf('see J-91, then runs/J-91 and (J-92).'), /md-long/);
});

test('a word of 14 letters is whole before a comma, one of 15 is a long run', () => {
  assert.equal(cellOf('acknowledgment, then'), 'acknowledgment, then');
  assert.equal(cellOf('(acknowledgment),'), '(acknowledgment),');
  assert.equal(cellOf('acknowledgments, then'), `${marked('acknowledgments,')} then`);
});

function withClipboard(value, fn) {
  const prev = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { value, configurable: true });
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      if (prev) Object.defineProperty(globalThis, 'navigator', prev);
      else delete (/** @type {any} */ (globalThis).navigator);
    });
}

const FOUR_LINE_SNIPPET = 'git fetch origin\ngit checkout feat/demo\ngit rebase origin/main\ngit status -s';
const QUESTION_MD = [
  'Please run these **four commands** (`zsh`) and check [the docs](https://example.org/guide):',
  '',
  '```bash',
  FOUR_LINE_SNIPPET,
  '```',
  '',
  '- confirm `clean` status',
  '- reply with `<button>ok</button>`',
].join('\n');

test('multiline question renders safe markdown and no raw HTML button', () => {
  const root = renderMarkdown(QUESTION_MD);
  const nodes = all(root);
  const buttons = nodes.filter((n) => n.tag === 'button');
  assert.equal(buttons.length, 1);
  assert.equal(buttons[0].className, 'md-copy');
  assert.equal(buttons[0].attributes.type, 'button');
  assert.equal(buttons[0].attributes['aria-label'], 'Copy code');
  assert.equal(buttons[0].textContent, 'Copy');
  assert.equal(nodes.filter((n) => n.tag === 'strong').length, 1);
  assert.equal(nodes.filter((n) => n.tag === 'li').length, 2);
  assert.equal(nodes.filter((n) => n.tag === 'a' && n.attributes.href === 'https://example.org/guide').length, 1);
  const raw = renderMarkdown('<button onclick="alert(1)">evil</button>');
  assert.equal(all(raw).filter((n) => n.tag === 'button').length, 0);
  assert.equal(md('<button onclick="alert(1)">evil</button>'), '<p>&lt;button onclick=&quot;alert(1)&quot;&gt;evil&lt;/button&gt;</p>');
});

test('copy button copies exact code text without button label and resets feedback', async () => {
  const copied = [];
  const cleared = [];
  const timers = [];
  const origSet = globalThis.setTimeout;
  const origClear = globalThis.clearTimeout;
  globalThis.setTimeout = /** @type {any} */ ((fn) => (timers.push(fn), timers.length));
  globalThis.clearTimeout = /** @type {any} */ ((id) => cleared.push(id));
  try {
    await withClipboard({ clipboard: { writeText: async (t) => copied.push(t) } }, async () => {
      const btn = all(renderMarkdown(QUESTION_MD)).find((n) => n.tag === 'button');
      btn.click();
      await new Promise((r) => origSet(r, 0));
      assert.deepEqual(copied, [FOUR_LINE_SNIPPET]);
      assert.equal(btn.textContent, 'Copied');
      assert.equal(btn.dataset.copied, '1');
      assert.equal(btn.attributes['aria-label'], 'Copied');
      btn.click();
      await new Promise((r) => origSet(r, 0));
      assert.deepEqual(cleared, [0, 1]);
      timers.at(-1)();
      assert.equal(btn.textContent, 'Copy');
      assert.equal(btn.dataset.copied, undefined);
      assert.equal(btn.attributes['aria-label'], 'Copy code');
    });
  } finally {
    globalThis.setTimeout = origSet;
    globalThis.clearTimeout = origClear;
  }
});

test('copy button falls back to textarea copy when clipboard API is absent', async () => {
  bodyNodes.length = 0;
  let fallbackText = '';
  const origExec = globalThis.document.execCommand;
  globalThis.document.execCommand = (cmd) => {
    assert.equal(cmd, 'copy');
    fallbackText = bodyNodes.at(-1)?.value || '';
    return true;
  };
  try {
    await withClipboard({}, async () => {
      const btn = all(renderMarkdown(QUESTION_MD)).find((n) => n.tag === 'button');
      btn.click();
      await new Promise((r) => setTimeout(r, 0));
      assert.equal(fallbackText, FOUR_LINE_SNIPPET);
      assert.equal(bodyNodes.at(-1)?.removed, true);
      assert.equal(btn.textContent, 'Copied');
    });
  } finally {
    globalThis.document.execCommand = origExec;
  }
});

test('empty and whitespace-only code blocks have no copy button', () => {
  for (const src of ['```\n```', '```sh\n   \n```']) {
    assert.equal(all(renderMarkdown(src)).filter((n) => n.tag === 'button').length, 0, src);
  }
});

test('plainMarkdown strips fences and markers to clean single-line text', () => {
  assert.equal(
    plainMarkdown(QUESTION_MD),
    'Please run these four commands (zsh) and check the docs: git fetch origin git checkout feat/demo git rebase origin/main git status -s confirm clean status reply with <button>ok</button>',
  );
  assert.equal(plainMarkdown('# Title ##\n> Quote\n---\n- [x] Done\n- [ ] Next\n| a |\n|---|\n| b |'), 'Title Quote Done Next | a | | b |');
  assert.equal(
    plainMarkdown('Check **bold**, ~~old~~, *em*, `**raw**`, snake_case_name, 2 * 3 * 4'),
    'Check bold, old, em, **raw**, snake_case_name, 2 * 3 * 4',
  );
  assert.equal(plainMarkdown('![chart](https://example.org/a.png) ![](https://example.org/b.png)'), 'chart');
  assert.equal(plainMarkdown('## Notes on C#'), 'Notes on C#');
  assert.equal(plainMarkdown('```sh\necho one\necho two'), 'echo one echo two');
  assert.equal(plainMarkdown('Major version: May the invented number go up?'), 'Major version: May the invented number go up?');
  assert.equal(plainMarkdown(null), '');
  assert.equal(plainMarkdown(''), '');
});

test('shownFile deduplicates multiline markdown Needs you section flattened by taskfile', () => {
  const flattened = QUESTION_MD.replace(/\s+/g, ' ').trim();
  const body = `## Needs you\n> ${flattened}\n- option: Done\n- option: Skip\n\n## Notes\nKeep me.`;
  const cards = {
    question: { question: QUESTION_MD, options: ['Done', 'Skip'] },
    waiting: null,
    steps: [],
    receipt: null,
    review: '',
    note: '',
    means: [],
    history: [],
  };
  assert.equal(shownFile(body, cards), '## Notes\nKeep me.');
  const truncated = `## Needs you\n> ${flattened.slice(0, 48)}…\n- option: Done\n\n## Notes\nKeep me.`;
  assert.equal(shownFile(truncated, cards), '## Notes\nKeep me.');
});
