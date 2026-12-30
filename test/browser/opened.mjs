#!/usr/bin/env node
// Headless browser check of what opens from the diagram and the PR previews,
// on invented data: the tip of each kind of card says its name once, a
// running card shows how long whenever its start is known, a job's result
// reads in plain words and only what has a value, the opened job is in view
// first at every width and says each fact once, an opened draft names its
// branches once, the drafts folder is described by one sentence. An opened
// container, on an invented runtime: its row in view beside or above the
// log, each group's menu on the group's first line, nothing in the bar drawn
// cut while something quieter still stands, its start said once. And the way
// back to the diagram: shown first, in reach a frame later, no press lost.
// Dark and light.
//
//   node test/browser/opened.mjs [--out DIR] [--chrome PATH] [--theme light] [--only return]

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Harness, sleep } from './lib/harness.mjs';
import { FakeRuntime } from './lib/fake-runtime.mjs';
import { returnCheck } from './lib/return-check.mjs';

const settled = `!document.documentElement.hasAttribute('data-veil')`;
const canvasReady = `${settled} && document.querySelectorAll('.ag-box').length > 3`;

const twice = (s) => {
  const w = s
    .toLowerCase()
    .split(/[\s·]+/)
    .filter(Boolean);
  return new Set(w).size !== w.length;
};

// A coordinator with an active task and no job running: the task's start is
// all that is known.
const taskOnly = (started) => `(url, body) => { if (!url.includes('api/v3/pipeline')) return;
    const lane = body.lanes.find((l) => l.kind === 'coordinator');
    for (const t of lane.tasks) { t.steps = []; t.needs_owner = null; if (t.state === 'needs_owner') t.state = 'planned'; }
    for (const t of lane.tasks) if (t.state === 'active') t.since = ${started}; }`;

const result = {
  schema: 1,
  status: 'succeeded',
  summary: 'The export retries twice.',
  branch: null,
  commits: ['0123456789abcdef'],
  files_changed: [],
  checks: [{ cmd: 'make test', exit: 0, output_tail: 'first\nall passed' }],
  criteria: [],
  lessons: [],
  next: null,
};
const full = {
  ...result,
  files_changed: ['export/retry.go'],
  criteria: [{ n: 1, met: true, evidence: 'the retry test' }],
  lessons: ['Back off before the retry.'],
  next: 'Watch the queue.',
  retry_count: 2,
};
const resultText = `(() => [...document.querySelectorAll('.dc-jobbody .dc-sec')].find((s) => s.querySelector('h3').textContent === 'Result')?.innerText || '')()`;

const paneReady = `!!document.querySelector('.dc-jobpane .dc-sec') && !!document.querySelector('.dc-md h2, .dc-md p')`;

// With a question the task asks: question, job, task's document, rail, in the
// page's own order, which is the keyboard's and a screen reader's.
const asks = `(url, body) => { if (url.includes('api/v3/task/')) { body.needs_owner = { question: 'Ship it now?', options: ['Yes', 'Later'], reason: 'ambiguous', about: 'the release', since: '2026-01-02T03:04:05Z' };
    if (window.more) body.md += '\\n\\nRead again.'; } }`;

const order = `(() => { const n = ['.dc-needs', '.dc-jobpane', '.dc-md', 'aside.dc-rail'].map((s) => document.querySelector('.dc ' + s));
    if (n.some((x) => !x)) return null;
    const inTurn = (a) => a.every((x, i) => !i || !!(a[i - 1].compareDocumentPosition(x) & Node.DOCUMENT_POSITION_FOLLOWING));
    const top = n.map((x) => Math.round(x.getBoundingClientRect().top));
    const head = Math.round(document.querySelector('.dc .dc-head').getBoundingClientRect().top);
    return { inTurn: inTurn(n), head, top, rail: getComputedStyle(n[3]).display, label: n[3].getAttribute('aria-label'), inRail: n[3].contains(n[1]), panes: document.querySelectorAll('.dc-jobpane').length }; })()`;

const stubbed = `if (!window.__stub) { window.__stub = true; const through = window.fetch; window.fetch = (u, o) => String(u).includes('api/work/answer') && o && o.method === 'POST' ? Promise.resolve(new Response('{"ok":true,"message":"Answered."}', { status: 200, headers: { 'content-type': 'application/json' } })) : through(u, o); }`;
const filled = `JSON.stringify([document.querySelector('.dc-words')?.value, document.querySelector('.dc-needs input:checked')?.value || '', document.querySelector('.dc-send')?.disabled])`;
const askBox = `!!document.querySelector('.dc-needs .dc-words')`;

// A reading counts as newer than an answer by more than a run of the agent
// system may take: what is stored was typed that long ago, or the pipeline is
// read that much later.
const longAgo = `Object.keys(localStorage).filter((k) => k.includes('agents.draft.')).forEach((k) => { const d = JSON.parse(localStorage.getItem(k)); localStorage.setItem(k, JSON.stringify({ ...d, at: d.at - 130000 })); })`;
const readLater = `(async () => { const { refresh } = await import('/v3/data.js'); const real = Date.now; Date.now = () => real() + 130000; try { await refresh(); } finally { Date.now = real; } })()`;

// The work feed, which says what is asked, told the same change (of `body`, or of `t`), and both readings taken again.
const feedTold = (change) => `(async () => {
  (await import('/app/store.js')).holdForTest(true);
  const real = window.fetch;
  window.fetch = async (u, o) => {
    const answer = await real(u, o);
    if (!/api\\/work$/.test(String(u))) return answer;
    const work = await answer.json();
    work.needs_owner = work.needs_owner.flatMap((asked) => {
      const t = { needs_owner: asked }, body = t;
      if (asked.task === 'T-41') { ${change}; }
      return t.needs_owner ? [t.needs_owner] : [];
    });
    return new Response(JSON.stringify(work), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  await (await import('/v3/work-store.js')).refresh();
})()`;

const kept = JSON.stringify(['Ask again in spring.', 'Provider B', false]);
const none = JSON.stringify(['', '', true]);

const forget = `Object.keys(localStorage).filter((k) => k.includes('agents.draft.')).forEach((k) => localStorage.removeItem(k))`;

// The same answer wherever the question is shown: on the task's page, on its
// coordinator's and in the side panel. 'ask' is the box in view.
const ask = `[...document.querySelectorAll('[data-asked][data-task="T-41"]')].find((n) => n.getClientRects().length)`;
const state = `(() => { const n = ${ask}; if (!n) return ''; const inputs = [...n.querySelectorAll('input')]; const w = n.querySelector('textarea'); return JSON.stringify([w ? w.value : null, (inputs.find((i) => i.checked) || {}).value || '', inputs.every((i) => i.disabled) && (!w || w.readOnly || w.disabled) && n.querySelector('button').disabled ? 'held' : n.querySelector('button').disabled ? 'off' : 'on']); })()`;
const line = `(${ask})?.querySelector('[role=status]').textContent || ''`;
const mine = JSON.stringify(['Ask again in spring.', 'Provider B', 'on']);
const mineHeld = JSON.stringify(['Ask again in spring.', 'Provider B', 'held']);
const blankBox = JSON.stringify(['', '', 'off']);

const places = ['task', 'lane', 'panel'];
const stored = `Object.keys(localStorage).filter((k) => k.includes('agents.draft.')).map((k) => localStorage.getItem(k))`;
// What the server says of an answer: window.reply, or it waits for window.say().
const replies = `(() => { window.posts = 0; const real = window.fetch; window.fetch = (u, o) => { if (!String(u).includes('api/work/answer') || !o || o.method !== 'POST') return real(u, o); window.posts++; const as = (kind) => { if (kind === 'throw') throw new TypeError('Failed to fetch'); return new Response(JSON.stringify(kind === 'ok' ? { ok: true, message: 'Answered.' } : { ok: false, message: 'Not now.' }), { status: 200, headers: { 'content-type': 'application/json' } }); }; return window.reply ? Promise.resolve(window.reply).then(as) : new Promise((r) => { window.say = r; }).then(as); }; })()`;

// Under the bar stands the page itself: no second strip with a ground and a
// line of its own, no empty band, and the first row level with the back
// button beside it. What the head holds is the first content of the column,
// on its left edge, also in a window wider than the columns.
const coordinator = '#/agents/coordinator/North';
const under = `(() => { const bar = document.getElementById('topbar').getBoundingClientRect(), dc = document.querySelector('.dc').getBoundingClientRect();
    const box = (n) => n.getBoundingClientRect(), shown = (n) => n.getClientRects().length > 0;
    const strips = [...document.querySelectorAll('.dc *')].filter((n) => { const c = getComputedStyle(n), r = box(n); return shown(n) && r.width >= dc.width - 4 && r.height < dc.height - 4 && (c.backgroundColor !== 'rgba(0, 0, 0, 0)' || c.backgroundImage !== 'none' || parseFloat(c.borderBottomWidth) > 0); }).map((n) => n.className);
    const ground = [...document.querySelectorAll('.dc-scroll, .dc-head')].filter((n) => getComputedStyle(n).backgroundImage !== 'none' || getComputedStyle(n).position === 'sticky').map((n) => n.className);
    const head = document.querySelector('.dc-head'), main = document.querySelector('.dc-main');
    const first = [...main.children].find(shown);
    const row = head === first ? [...head.children].find(shown) : null;
    const line = row && [...row.children].find(shown);
    const back = document.querySelector('#topbar .section-head:not([hidden]) .page-back');
    const b = innerWidth > 600 && back ? box(back) : null;
    return { strips, ground, band: Math.round(box(line || first).top - bar.bottom), head: shown(head), first: first.className,
      level: b ? Math.round(line ? (box(line).top + box(line).bottom - b.top - b.bottom) / 2 : box(first).top - b.top) : 0,
      clear: b ? Math.round(Math.min(...[...main.children].filter(shown).map((n) => box(n).left)) - b.right) : 0,
      edges: head === first ? [Math.round(box(head).left), Math.round(box(main).left)] : null }; })()`;

const BAR_TITLE = `(() => { const t = document.querySelector('.section-head:not([hidden]) .section-title'); const words = document.createRange(); words.selectNodeContents(t);
    const live = document.getElementById('live-text');
    return { text: t.textContent, cut: words.getBoundingClientRect().width > t.getBoundingClientRect().width + 0.05 || t.scrollWidth > t.clientWidth, live: parseFloat(getComputedStyle(live).fontSize) > 0, tight: document.getElementById('topbar').dataset.tight || '' }; })()`;

const once = `(() => ({ head: document.querySelector('.dc-head').getClientRects().length, facts: [...document.querySelectorAll('.dc-head .dc-fact')].length, kind: document.querySelector('.section-head:not([hidden]) .page-kind').textContent, sections: [...document.querySelectorAll('.dc-sech')].map((n) => n.textContent), links: document.querySelector('.dc-links')?.innerText || '', needs: (document.querySelector('.dc').innerText.match(/Needs you(?=\\s)/g) || []).length }))()`;

const at = '2026-01-02T03:04:05Z';
const history = ['created planned', 'planned -> active', 'active -> needs_owner: Ship it now?'];
const facts = {
  state: 'needs_owner',
  waiting: null,
  needs_owner: {
    question: 'Ship it now?',
    options: ['Yes', 'Later'],
    recommendation: 'Later',
    reason: 'ambiguous',
    quote: 'ship it soon',
    since: at,
  },
  done_means: [
    { n: 1, text: 'The export retries twice', met: true, evidence: 'run one\nrun two' },
    { n: 2, text: 'The log names a full disk', met: false, evidence: null },
  ],
  steps: [
    {
      job: 'J-1',
      kind: 'build',
      agent: 'claude',
      model: 'sonnet',
      status: 'succeeded',
      started: at,
      last_note: 'wrote the result and ' + 'kept going '.repeat(20),
      cause: null,
    },
    {
      job: 'J-2',
      kind: 'test',
      agent: 'shell',
      model: null,
      status: 'failed',
      started: at,
      last_note: 'ran',
      cause: 'the disk was full',
    },
  ],
  review: { badge: 'STALE', review: 'R-3' },
  review_receipt: {
    badge: 'STALE',
    verdict: 'FIX_NEEDED',
    reviewer_family: 'openai',
    reviewer_model: 'gpt-large',
    counts: { must_fix: 1 },
    created_at: at,
  },
  history: history.map((change) => ({ ts: at, actor: 'North', change })),
};
const sections = {
  'Needs you': [
    '> Ship it now?',
    '- why you are asked: ambiguous (you said: "ship it soon")',
    '- option: Yes',
    '- option: Later',
    '- recommendation: Later',
  ],
  Runs: [
    '- J-1 build claude/sonnet succeeded ' + at + ': ' + facts.steps[0].last_note.slice(0, 159) + '…',
    '- J-2 test shell/- failed ' + at + ': the disk was full',
  ],
  Review: ['- badge: STALE', '- R-3: FIX_NEEDED by openai/gpt-large at ' + at],
  History: history.map((change) => '- ' + at + ' North: ' + change),
};
const written = (parts) =>
  [
    '---',
    'id: "T-41"',
    'state: "needs_owner"',
    '---',
    '# T-41 Retry the export',
    '',
    '## Intent',
    '    Make the export retry.',
    '',
    '## Done means',
    '- [x] The export retries twice',
    '  evidence: json:"run one\\nrun two"',
    '- [ ] The log names a full disk',
    ...(parts.more || []),
    '',
    '## Checks before code',
    '- make test',
    '',
    '## Plan',
    '    Touch the export last.',
    '',
    ...Object.entries(parts.sections).flatMap(([name, lines]) => ['## ' + name, ...lines, '']),
  ].join('\n');
const fileAs = (body) => `(url, b) => { if (url.includes('api/v3/task/')) Object.assign(b, ${JSON.stringify(body)}); }`;
const drawn = `(() => { const md = document.querySelector('.dc-md'), rail = document.querySelector('.dc-rail').innerText.replace(/\\s+/g, ' '); return { parts: [...md.querySelectorAll('h2')].map((x) => x.textContent), text: md.innerText, rail, shown: md.getClientRects().length }; })()`;

const own = ['Intent', 'Checks before code', 'Plan'];

// Each badge in words, never as verified, with what was not seen as one line
// of the review's card. A badge this page does not know is no verified one.
const unseen = {
  PARTIAL: '3 commits since the main branch were not seen: ask with --base 0123456789abcdef0123456789abcdef01234567',
  UNCHECKED: 'the code was not re-checked: git did not answer within 10 seconds',
};
// 'copy' is the note as the file has it, 'more' further lines of the file.
const reviewed = (
  badge,
  note,
  receipt = true,
  /** @type {{ more?: string[], copy?: string, lines?: boolean }} */ { more = [], copy = note, lines = true } = {},
) => {
  const said = note ? { note } : {};
  return {
    ...facts,
    state: 'active',
    needs_owner: null,
    review: { badge, review: 'R-3', ...said },
    review_receipt: receipt ? { ...facts.review_receipt, badge, verdict: 'APPROVE', ...said } : null,
    md: written({
      sections: {
        Review: [
          ...(lines ? ['- badge: ' + badge, '- R-3: APPROVE by openai/gpt-large at ' + at] : []),
          ...(copy ? ['- ' + copy] : []),
          ...more,
        ],
      },
    }),
  };
};
const reviewShown = `(() => { const chip = (n) => [n.textContent, n.dataset.tone, !!n.querySelector('svg'), n.innerHTML.includes('M8 2 13 4')];
    const card = [...document.querySelectorAll('.dc-sec')].find((s) => s.querySelector('h3').textContent === 'Review receipt');
    const line = card?.querySelector('.dc-unseen');
    return { head: [...document.querySelectorAll('.dc-chips .v3-badge')].map(chip).filter((c) => c[0] !== 'Active'), card: card ? [...card.querySelectorAll('.v3-badge')].map(chip) : null,
      lines: card ? card.querySelectorAll('.dc-unseen').length : 0, line: line ? line.textContent : '', fits: !line || line.scrollWidth <= line.clientWidth,
      code: line ? [...line.querySelectorAll('code')].map((x) => x.textContent) : [], images: document.querySelectorAll('.dc img').length,
      text: document.querySelector('.dc').innerText, parts: [...document.querySelectorAll('.dc-md h2')].map((x) => x.textContent) }; })()`;

const countOf = (text, part) => text.split(part).length - 1;

const unfinished = '- R-4 no verdict was written (`asys review show R-4`)';

const paths = 'the reviewer saw only the paths: web/, docs/';

const command = 'asys review status --task T-1';
const quoted = 'whether it reaches back cannot be told: not judged yet: `' + command + '` judges it';

async function pageLoaders(ctx) {
  const { h, srv } = ctx;
  // h.load waits for the app, which an empty page never is.
  const blank = async () => {
    await h.page('Page.navigate', { url: 'about:blank' });
    await h.until(`location.href === 'about:blank'`, 5000);
  };
  // Not h.load: it waits for a mark that only a check started with it installs.
  const go = async (url) => {
    await h.page('Page.navigate', { url });
    await h.until(
      'location.href === ' +
        JSON.stringify(url) +
        ' && !!document.body && !!document.body.dataset.section && !document.documentElement.hasAttribute("data-veil")',
      15000,
    );
    await sleep(500);
  };
  // The page in one look, with the answers of the server changed by 'alter'
  // (a function of the address and the answer's body, run in the page).
  const open = async (look, hash, alter = '') => {
    const source = `try { localStorage.setItem('agent-monitor.look', '"${look}"'); localStorage.setItem('agent-monitor.slimes.system', 'false'); } catch (e) {}
      const alter = ${alter || 'null'};
      if (alter) { const real = window.fetch; window.fetch = async (url, options) => {
        const answer = await real(url, options);
        if (!answer.ok || !String(url).includes('api/v3/')) return answer;
        const body = await answer.json();
        alter(String(url), body);
        return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
      }; }`;
    const { identifier } = await h.page('Page.addScriptToEvaluateOnNewDocument', { source });
    await blank();
    await go(srv.base + hash);
    return () => h.page('Page.removeScriptToEvaluateOnNewDocument', { identifier });
  };
  Object.assign(ctx, { blank, go, open });
}

async function wayBackAlone(ctx) {
  const { h, open } = ctx;
  const end = await open('slimes', '#/agents');
  await h.until(canvasReady, 15000);
  await sleep(600);
  await returnCheck(h);
  return end();
}

async function tipsSayNameOnce(ctx) {
  const { h, E } = ctx;
  const tips = [];
  for (const type of ['orchestrator', 'coordinator', 'worker']) {
    const title = await E(
      `(async () => { const n = document.querySelector('.ag-box[data-type="${type}"]'); n.dispatchEvent(new PointerEvent('pointerenter')); await new Promise((r) => requestAnimationFrame(r)); const t = document.querySelector('.ag-tip b').textContent; const label = n.querySelector('.ag-open').getAttribute('aria-label'); n.dispatchEvent(new PointerEvent('pointerleave')); return [t, label.split(', ')[0]]; })()`,
    );
    tips.push(...title);
  }
  h.check(
    'the tip and the spoken name of each kind of card say the name once',
    tips.length === 6 && tips.every((t) => t && !twice(t)),
    JSON.stringify(tips),
  );
}

async function vaultTipOnce(ctx) {
  const { h, E } = ctx;
  const vault = await E(
    `(() => { const c = document.querySelector('.ag-llabel[data-type="vault"]'); c.dispatchEvent(new PointerEvent('pointerenter')); const said = [c.textContent.trim(), document.querySelector('.ag-tip').innerText]; c.dispatchEvent(new PointerEvent('pointerleave')); return said; })()`,
  );
  h.check(
    'the tip of a vault request names what is asked once',
    vault[0].length > 2 && vault[1].split(vault[0]).length === 2 && /V-\d+/.test(vault[1]),
    JSON.stringify(vault),
  );
}

async function loneRequestTip(ctx) {
  const { h, E } = ctx;
  // A request that names no role, tier or task: its title says all there is,
  // so the tip adds only how long ago, and nothing when that is not known.
  const lone = await E(`(async () => {
    const { deriveAgents } = await import(new URL('v3/agents-model.js', location.href).href);
    const data = { lanes: [{ name: 'Orchestrator', kind: 'orchestrator', tasks: [] }, { name: 'Payments', kind: 'coordinator', tasks: [] }] };
    return ['2026-01-02T03:04:05Z', ''].map((since) => deriveAgents(data, { vault: { pending: [{ request: 'V-7', requester: 'Payments', since }] } }, Date.now()).links.find((l) => l.type === 'vault').lines);
  })()`);
  h.check(
    'the tip of a request without role, tier or task has no stray separator and no empty line',
    JSON.stringify(lone) === JSON.stringify([[[{ since: Date.parse('2026-01-02T03:04:05Z'), words: 'ago' }]], []]),
    JSON.stringify(lone),
  );
}

async function openingForcesNoLayout(ctx) {
  const { h, E } = ctx;
  // Opening a document lays the page out as few times as it can: no scroll
  // position is written to say the top, and the focus leaves the diagram (which
  // lays the page out) once the page is in the look it will keep.
  await E(`(() => { window.__laid = [];
    const blur = HTMLElement.prototype.blur;
    HTMLElement.prototype.blur = function () { if (this.closest('.ag-canvas')) __laid.push('left in ' + document.body.dataset.pageSkin); return blur.call(this); };
    const top = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop');
    Object.defineProperty(Element.prototype, 'scrollTop', { configurable: true, get: top.get, set(v) { if (!v && this.matches('.dc, .dc-scroll')) __laid.push('top of ' + this.className); top.set.call(this, v); } }); })()`);
  const box = await E(
    `(() => { const r = document.querySelector('.ag-box[data-type="coordinator"]').getBoundingClientRect(); return [r.right - 30, r.top + r.height / 2]; })()`,
  );
  await h.mouse('mouseMoved', box[0], box[1], { button: 'none' });
  await h.mouse('mousePressed', box[0], box[1], { button: 'left', clickCount: 1 });
  await h.mouse('mouseReleased', box[0], box[1], { button: 'left', clickCount: 1 });
  await h.until(`!!document.querySelector('.dc-scroll')`, 8000);
  const laid = await E(`__laid`);
  h.check(
    'opening a document from the diagram forces no layout it throws away',
    laid.join() === 'left in professional',
    JSON.stringify(laid),
  );
}

async function fromTheDiagram(ctx) {
  const { h, open } = ctx;
  let done = await open('slimes', '#/agents');
  await h.until(canvasReady, 15000);
  await sleep(600);
  await tipsSayNameOnce(ctx);
  await vaultTipOnce(ctx);

  await loneRequestTip(ctx);

  await openingForcesNoLayout(ctx);
  await done();
}

async function runningCardSaysHowLong(ctx) {
  const { h, E, open } = ctx;
  let done;
  for (const look of ['professional', 'slimes']) {
    done = await open(look, '#/agents', taskOnly('new Date(Date.now() - 3 * 3600000).toISOString()'));
    await h.until(canvasReady, 15000);
    await sleep(600);
    const card = await E(`document.querySelector('.ag-box[data-type="coordinator"]').textContent`);
    h.check('a card that runs by an active task alone says for how long (' + look + ')', /Running/.test(card) && /3h/.test(card), card);
    await done();
    done = await open(look, '#/agents', taskOnly(`''`));
    await h.until(canvasReady, 15000);
    await sleep(600);
    const bare = await E(`document.querySelector('.ag-box[data-type="coordinator"]').textContent`);
    h.check(
      'and shows no duration when its start is not known (' + look + ')',
      /Running/.test(bare) && !/Running\s*·|\d+\s?[smhd]\b/.test(bare),
      bare,
    );
    await done();
  }
}

async function draftsFolderSentence(ctx) {
  const { h, E, srv, blank, go } = ctx;
  // What the server says of a folder it cannot use, as the only sentence.
  for (const problem of [
    'The drafts folder does not exist (yet).',
    'The drafts folder cannot be read (permission denied).',
    'The drafts folder cannot be read.',
  ]) {
    const listing = JSON.stringify({ configured: true, available: false, problem, drafts: [], more: 0, sample: false });
    const { identifier } = await h.page('Page.addScriptToEvaluateOnNewDocument', {
      source: `window.EventSource = class { static CLOSED = 2; constructor(url) { this.readyState = 1; this.on = {}; if (String(url).includes('prdrafts')) setTimeout(() => this.on.drafts && this.on.drafts({ data: ${JSON.stringify(listing)} }), 100); } addEventListener(n, f) { this.on[n] = f; } close() {} };`,
    });
    await blank();
    await go(srv.base + '#/pr-previews');
    await h.until(`/drafts folder/.test(document.body.innerText)`, 10000);
    const said = await E(
      `(document.querySelector('.pr-view').innerText.match(/drafts folder/g) || []).length + '|' + document.querySelector('.pr-view').innerText.trim()`,
    );
    h.check('the drafts folder is described by one sentence: ' + problem, said === '1|' + problem.replace(/\.$/, ''), said);
    await h.page('Page.removeScriptToEvaluateOnNewDocument', { identifier });
  }
}

async function theJobs(ctx) {
  const { srv } = ctx;
  const pipeline = await (await fetch(srv.base + 'api/v3/pipeline')).json();
  const steps = pipeline.lanes.flatMap((l) => l.tasks.flatMap((t) => t.steps.map((s) => ({ ...s, task: t.task }))));
  const job = steps.find((s) => s.status === 'succeeded');
  Object.assign(ctx, { pipeline, steps, job });
}

async function resultInPlainWords(ctx) {
  const { h, E, open, job } = ctx;
  for (const [name, value] of [
    ['bare', result],
    ['full', full],
  ]) {
    const done = await open(
      'professional',
      '#/agents/job/' + job.job,
      `(url, body) => { if (url.includes('api/v3/job/')) body.result = ${JSON.stringify(value)}; }`,
    );
    await h.until(resultText + `.includes('retries')`, 10000);
    const said = await E(resultText);
    const raw = /null|\[|\{|schema|succeeded|status|_/i.test(said);
    if (name === 'bare')
      h.check(
        'a result with nothing more shows no empty field, code word or number of its format',
        !raw && !/branch|files|done means|lessons|next/i.test(said) && /all passed/.test(said),
        said,
      );
    else
      h.check(
        'what a result holds is shown with readable labels',
        !raw &&
          [
            'Files changed',
            'export/retry.go',
            'Done means',
            'the retry test',
            'Lessons',
            'Back off',
            'Next',
            'Watch the queue',
            'Retry count',
          ].every((w) => said.toLowerCase().includes(w.toLowerCase())),
        said,
      );
    await done();
  }
}

async function commitLines(ctx) {
  const { h, E, srv, open, steps } = ctx;
  // The commits of the server's own answer: each line with its subject.
  const built = steps.find((s) => s.status === 'succeeded' && ['build', 'fix', 'docs'].includes(s.kind));
  const [commit] = (await (await fetch(srv.base + 'api/v3/job/' + built.job)).json()).result.commits;
  const done = await open('professional', '#/agents/job/' + built.job);
  await h.until(`!!document.querySelector('.dc-commits li')`, 10000);
  const row = await E(`document.querySelector('.dc-commits li')?.innerText || ''`);
  h.check(
    'a commit’s line shows its hash and its subject',
    !!commit.subject && row.includes(commit.sha) && row.includes(commit.subject),
    row,
  );
  await done();
}

async function longCheckInside(ctx) {
  const { h, E, open, job } = ctx;
  // A check with a long command and a long last line of output.
  const long = {
    ...result,
    checks: [
      ...result.checks,
      { cmd: 'go test ./export/... -run Retry -count=20 -race -timeout 5m -v', exit: 1, output_tail: 'x'.repeat(300) },
    ],
  };
  const done = await open(
    'professional',
    '#/agents/job/' + job.job,
    `(url, body) => { if (url.includes('api/v3/job/')) body.result = ${JSON.stringify(long)}; }`,
  );
  for (const [w, hh] of [
    [1440, 900],
    [1100, 720],
    [412, 915],
  ]) {
    await h.viewport(w, hh);
    await h.until(`!!document.querySelector('.dc-checks')`, 10000);
    await sleep(300);
    const fit = await E(
      `(() => { const t = document.querySelector('.dc-checks'), s = t.closest('.dc-sec').getBoundingClientRect(); const over = Math.max(...[t, ...t.querySelectorAll('td')].map((n) => n.getBoundingClientRect().right - s.right)); const code = t.querySelectorAll('code')[1].getBoundingClientRect(); const r = document.createRange(); r.selectNodeContents(t.querySelectorAll('td.dc-muted')[1]); return { over: Math.round(Math.max(over, r.getBoundingClientRect().right - s.right)), command: Math.round(code.width), wide: Math.round(s.width) }; })()`,
    );
    h.check(
      'a long check stays inside the result, its command readable, at ' + w + 'x' + hh,
      fit.over <= 0 && fit.command >= Math.min(150, fit.wide * 0.4),
      JSON.stringify(fit),
    );
    if (h.opts.out) {
      await E(`document.querySelector('.dc-checks').scrollIntoView({ block: 'center' })`);
      await h.shot(`opened-result-${w}x${hh}-${h.opts.theme || 'dark'}`);
    }
  }
  await h.viewport(1440, 900);
  await done();
}

// A result and criteria written by hand: a text or a number, alone or as an
// entry, is a row of its words, only what can be a hash is drawn as one, the
// entries of a result that is a list have no labels, and one commit needs no list.
async function writtenByHand(ctx) {
  const { h, E, open, job } = ctx;
  const drawn = `(() => { const all = (s) => [...document.querySelectorAll(s)].map((n) => n.textContent);
    return JSON.stringify([all('.dc-jobbody .dc-summary'), all('.dc-jobbody .dc-commits li'), all('.dc-jobbody .dc-commits code'), all('.dc-checks code'), all('.dc-dmt'), all('.dc-jobbody dt')]); })()`;
  const long = 'fixed the parser for long titles';
  for (const [name, written, means, want] of [
    [
      'entries',
      { commits: ['0123456789abcdef', long], checks: ['vet ran clean', 7] },
      ['The page is written', 3],
      [[], ['0123456789', long], ['0123456789'], ['vet ran clean', '7'], ['The page is written', '3'], []],
    ],
    [
      'bare texts',
      { commits: long, checks: 'all green' },
      'The page is written',
      [[], [long], [], ['all green'], ['The page is written'], []],
    ],
    ['a result that is one text', 'Done: the page is written.', [], [['Done: the page is written.'], [], [], [], [], []]],
    ['a result that is a list', [long, 7], [], [[], [long, '7'], [], [], [], []]],
    [
      'one commit that is in no list',
      { commits: { sha: '0123456789abcdef', subject: long } },
      [],
      [[], ['0123456789' + long], ['0123456789'], [], [], []],
    ],
    [
      'words of hex letters or digits',
      { commits: ['added', 'defaced', '20261228', 'a1b2c3d', '1'.repeat(40), 'ab12'] },
      [],
      [[], ['added', 'defaced', '20261228', 'a1b2c3d', '1'.repeat(10), 'ab12'], ['a1b2c3d', '1'.repeat(10)], [], [], []],
    ],
  ]) {
    const done = await open(
      'professional',
      '#/agents/job/' + job.job,
      `(url, body) => { if (url.includes('api/v3/job/')) body.result = ${JSON.stringify(written)}; if (url.includes('api/v3/task/')) body.done_means = ${JSON.stringify(means)}; }`,
    );
    const came = await h.until(`${drawn} === ${JSON.stringify(JSON.stringify(want))}`, 10000);
    h.check('written by hand, ' + name + ': each is a row of its words', came, await E(drawn));
    await done();
  }
}

async function openedJobInView(ctx) {
  const { h, E, srv, blank, go, open, job } = ctx;
  // An invented spec: the title, the task, the job,
  // the owner's words and done means (both of which the task's document holds)
  // and, under a heading of their own, its fields and what it is told to do.
  const doc = await (await fetch(srv.base + 'api/v3/task/' + job.task)).json();
  const title = doc.title || doc.md.match(/^# (.*)$/m)[1];
  const intent = doc.md.match(/\n## Intent\n\n([\s\S]*?)\n\n## /)[1].replace(/^> ?/gm, '');
  const means = doc.done_means.map((x, i) => i + 1 + '. ' + x.text).join('\n');
  const spec = [
    '# ' + title,
    'Task: ' + job.task + '\nJob: ' + job.job + ' (' + job.kind + ', ' + job.agent + ')\nOwner words: ' + intent,
    '## Done means\n' + means,
    '## Your part',
    'Kind: ' + job.kind + '\nWorking directory: /srv/work/export',
    'Run the checks and report what they printed.',
  ].join('\n\n');
  const done = await open(
    'professional',
    '#/agents/job/' + job.job,
    `(url, body) => { if (url.includes('api/v3/job/')) body.spec_md = ${JSON.stringify(spec)}; }`,
  );
  for (const [w, hh] of [
    [1440, 900],
    [1100, 720],
    [412, 915],
  ]) {
    await h.viewport(w, hh);
    await blank();
    await go(srv.base + '#/agents/job/' + job.job);
    await h.until(paneReady, 10000);
    await sleep(400);
    const at = await E(
      `(() => { const p = document.querySelector('.dc-jobpane').getBoundingClientRect(), m = document.querySelector('.dc-md').getBoundingClientRect(); return { top: p.top, left: p.left, docTop: m.top, docLeft: m.left, h: innerHeight }; })()`,
    );
    h.check(
      'the opened job is in view first at ' + w + 'x' + hh,
      at.top < at.h - 120 && (at.top < at.docTop || (at.left > at.docLeft && at.top < at.docTop + 40)),
      JSON.stringify(at),
    );
    if (h.opts.out) await h.shot(`opened-job-${w}x${hh}-${h.opts.theme || 'dark'}`);
  }
  await h.viewport(1440, 900);
  const pane = await E(`document.querySelector('.dc-jobpane').innerText`);
  h.check(
    'the job’s panel says nothing the bar, the head or the document beside it says',
    ![title, intent.slice(0, 30), doc.done_means[0].text, job.task, job.job, 'Done means'].some((x) => pane.includes(x)) &&
      pane.includes('Run the checks and report'),
    pane.slice(0, 600),
  );
  await E(`document.querySelector('.dc-raw').click()`);
  h.check('Raw keeps the whole spec', (await E(`document.querySelector('.dc-jobpane pre').textContent`)) === spec);
  await E(`document.querySelector('.dc-raw').click()`);
  await done();
}

/** Which of the two arrangements this width has, and whether the parts stand right in it. */
async function columnsAt(at, w) {
  const one = w <= 1100;
  const stacked = !one || at.top.every((t, i) => !i || t > at.top[i - 1]);
  // In two columns the side one begins level with the head, the first of the other.
  const beside = one || (at.inRail && at.head <= at.top[1] && at.head < at.top[0]);
  return { one, stacked, beside };
}

async function orderAtWidth(ctx, w, hh) {
  const { h, E } = ctx;
  await h.viewport(w, hh);
  await sleep(400);
  const at = await E(order);
  const { one, stacked, beside } = await columnsAt(at, w);
  h.check(
    'the question, the job and the task read in that order at ' + w + 'x' + hh,
    at.panes === 1 && stacked && beside && (!one || (at.inTurn && !at.inRail)) && at.rail !== 'contents' && at.label === 'Task details',
    JSON.stringify(at),
  );
  if (h.opts.out) await h.shot(`opened-asks-${w}x${hh}-${h.opts.theme || 'dark'}`);
}

async function orderAtEachWidth(ctx) {
  const { h, open, job } = ctx;
  const thrown = h.problems.length;
  const done = await open('professional', '#/agents/job/' + job.job, asks);
  await h.until(order + ' !== null', 10000);
  // The last width comes back to two columns, without reading the page again.
  for (const [w, hh] of [
    [1440, 900],
    [1100, 720],
    [412, 915],
    [1440, 900],
  ]) {
    await orderAtWidth(ctx, w, hh);
  }
  await done();
  Object.assign(ctx, { thrown });
}

async function focusStays(ctx) {
  const { h, E } = ctx;
  await h.until(`!!document.querySelector('.dc-jobpane a[href]')`, 10000);
  await E(`document.querySelector('.dc-jobpane a[href]').focus()`);
  const held = [];
  for (const [w, hh] of [
    [1100, 720],
    [1440, 900],
  ]) {
    await h.viewport(w, hh);
    await sleep(400);
    held.push(await E(`[document.activeElement.textContent.trim().slice(0, 40), !!document.querySelector('aside.dc-rail .dc-jobpane')]`));
  }
  h.check(
    'the focus in the job panel stays there across the width of one column',
    JSON.stringify(held) === '[["handbook",false],["handbook",true]]',
    JSON.stringify(held),
  );
}

async function redrawnKeepsAnswer(ctx) {
  const { h, E } = ctx;
  // Drawn again in one column: what was chosen stays, and the order with it.
  await h.viewport(412, 915);
  await sleep(300);
  await E(`document.querySelector('.dc-needs input[value="Later"]').click()`);
  await E(`document.querySelector('.dc-raw').click()`);
  await sleep(300);
  const source = await E(order);
  h.check(
    'the same order with the task’s source shown',
    source.panes === 1 && source.inTurn && (await E(`!!document.querySelector('.dc-md .dc-rawtext')`)),
    JSON.stringify(source),
  );
  await E(`document.querySelector('.dc-raw').click()`);
  await sleep(300);
  const redrawn = await E(order);
  const chosen = await E(`document.querySelector('.dc-needs input:checked')?.value || ''`);
  h.check(
    'a document drawn again in one column keeps the answer chosen, one job panel and its place',
    redrawn.panes === 1 && redrawn.inTurn && chosen === 'Later',
    JSON.stringify([redrawn, chosen]),
  );
}

async function panelAcrossColumns(ctx) {
  const { open, job } = ctx;
  // What holds the focus in the job panel keeps it when the panel moves across.
  const done = await open(
    'professional',
    '#/agents/job/' + job.job,
    `(url, body) => { (${asks})(url, body); if (url.includes('api/v3/job/')) body.spec_md = 'Read the [handbook](https://example.com/handbook).'; }`,
  );
  await focusStays(ctx);
  await redrawnKeepsAnswer(ctx);
  await done();
}

async function readAgainByTimer(ctx) {
  const { h, E, open, job } = ctx;
  // Opened in one column, not narrowed to it, then read again by the timer.
  const done = await open('professional', '#/agents/job/' + job.job, asks);
  await h.until(order + ' !== null', 10000);
  const cold = await E(order);
  await E(`window.more = true`);
  await h.until(`document.querySelector('.dc-md').textContent.includes('Read again.')`, 20000);
  const again = await E(order);
  h.check(
    'opened in one column and read again by the timer, the job keeps its place',
    [cold, again].every((x) => x.panes === 1 && x.inTurn && !x.inRail),
    JSON.stringify([cold, again]),
  );
  await done();
}

async function noDocumentSameOrder(ctx) {
  const { h, E, open, job, thrown } = ctx;
  const done = await open(
    'professional',
    '#/agents/job/' + job.job,
    `(url, body) => { (${asks})(url, body); if (url.includes('api/v3/task/')) body.md = ''; }`,
  );
  await h.until(order + ' !== null', 10000);
  const bare = await E(order);
  h.check(
    'a task with no document keeps the same order',
    bare.panes === 1 && bare.inTurn && (await E(`document.querySelector('.dc-md').textContent.includes('no Markdown file')`)),
    JSON.stringify(bare),
  );
  h.check(
    'seating the job panel throws nothing',
    !h.problems.slice(thrown).some((p) => p.startsWith('exception')),
    JSON.stringify(h.problems.slice(thrown, thrown + 3)),
  );
  await h.viewport(1440, 900);
  await done();
}

async function panelLeavesOut(ctx) {
  const { h, E, open } = ctx;
  // Only a section that is wholly the document's section of the same meaning.
  const done = await open('professional', '#/agents');
  const cases = await E(`(async () => {
    const { specShown } = await import(new URL('v3/docs.js', location.href).href);
    const d = { job: 'J-1', task: 'T-1', kind: 'build', agent: 'runner', model: '', attempt: 1, branch: null };
    const title = 'Retry the export';
    const words = 'Make the export retry twice when the disk is full.';
    const criteria = ['The export retries twice', 'A full disk is named in the log', 'export/format.go stays as it is', 'The retry has a test', 'The wait doubles', 'No new setting', 'The handbook says so'];
    const list = (from) => from.map((x, i) => (i + 1) + '. ' + x).join('\\n');
    const doc = ['---', 'id: T-1', '---', '# T-1 ' + title, '', '## Intent', '    ' + words, '    ', '    Keep it small.', '', '## Done means', ...criteria.flatMap((x) => ['- [x] ' + x, '  evidence: seen']), '', '## Plan', '1. Touch export/format.go last'].join('\\n');
    const spec = (...parts) => ['# ' + title, 'Task: T-1\\nJob: J-1 (build, runner)', ...parts].join('\\n\\n');
    const all = '## Done means\\n' + list(criteria);
    const fields = 'Kind: build\\nWorking directory: /srv/work/export';
    const out = {};
    const keeps = (name, text, want, beside = doc) => { const got = specShown({ ...d, spec_md: text }, title, beside); out[name] = [got === want, got]; };
    const whole = (name, part, beside = doc) => keeps('stays: ' + name, spec(part), part, beside);
    whole('a list of what not to change that names a path of the document', '## Do not change\\n- export/format.go');
    whole('2 of the 7 criteria', '## Done means\\n' + list(criteria.slice(0, 2)));
    whole('7 criteria of which one reads a little differently', '## Done means\\n' + list(criteria.map((x, i) => (i ? x : x + ' or more'))));
    whole('a fragment of a longer sentence', 'Owner words: retry twice when the disk is full.\\n\\nKeep it small.');
    whole('only the first of the owner’s paragraphs', 'Owner words: ' + words);
    whole('the whole list under another heading', '## Review these\\n' + list(criteria));
    whole('a section of the same name under another heading', '## Notes\\n\\n### Done means\\n' + list(criteria));
    whole('a list with a sentence of its own after it', all + '\\n\\nOnly for the export.');
    whole('lines that say more than the head', 'Task: T-1 and the one after it\\n\\nJob: J-2 (review, runner)');
    whole('a list with a line after it that starts like a field', all + '\\n\\nKind: only for the export path.');
    whole('a branch label with its names on the next lines', 'Branch:\\nfeat/retry\\nfeat/wait');
    keeps('stays: a list with fields after it and no heading between', spec(all, fields, 'Keep the log short.'), all + '\\n\\nWorking directory: /srv/work/export\\n\\nKeep the log short.');
    keeps('stays: a title that differs, over sections that all go', spec(all).replace('# ' + title, '# Another name'), '# Another name');
    keeps('stays: the text under the heading after one that goes', spec(all, '## Then', 'Keep the log short.'), '## Then\\n\\nKeep the log short.');
    const own = 'Report in three lines.';
    const both = spec(fields, own, 'Owner words: ' + words + '\\n\\nKeep it small.', all);
    const rest = ['Working directory: /srv/work/export', own, 'Owner words: ' + words, 'Keep it small.', all].join('\\n\\n');
    for (const [name, md] of [['an empty one', ''], ['none', null]]) keeps('stays: all of it with no task document (' + name + ')', both, rest, md);
    keeps('goes: the owner’s words and every criterion', both, 'Working directory: /srv/work/export\\n\\n' + own);
    keeps('goes: a branch line that names no branch', spec(fields + '\\nBranch: ', 'Say what you did.'), 'Working directory: /srv/work/export\\n\\nSay what you did.');
    keeps('goes: the same under other names of those sections', spec('## Intent\\n> ' + words + '\\n\\n> Keep it small.', '## Done when\\n\\n' + criteria.map((x) => '- ' + x).join('\\n')), '');
    return out;
  })()`);
  for (const [name, [ok, got]] of Object.entries(cases)) h.check('the panel’s spec ' + name, ok, JSON.stringify(got));
  await done();
}

async function answerHelpers(ctx) {
  const { h, E, srv, blank, go } = ctx;
  // What was typed and chosen is there again after leaving the page, after a
  // reload and after a restart of the page (which keeps no session storage).
  // It goes once sent, or once the question is answered or changed.
  const fill = () =>
    E(
      `(() => { document.querySelector('.dc-needs input[value="Provider B"]').click(); const w = document.querySelector('.dc-words'); w.value = 'Ask again in spring.'; w.dispatchEvent(new Event('input', { bubbles: true })); })()`,
    );
  const back = async () => {
    await blank();
    await go(srv.base + '#/agents/task/T-41');
    await h.until(askBox, 10000);
  };
  Object.assign(ctx, { fill, back });
}

async function typedAnswerKept(ctx) {
  const { h, E, open, fill, back } = ctx;
  const done = await open('professional', '#/agents/task/T-41');
  await h.until(askBox, 10000);
  await E(forget);
  await back();
  await fill();
  await E(`location.hash = '#/usage'`);
  await h.until(`document.body.dataset.section === 'usage'`, 5000);
  await E(`location.hash = '#/agents/task/T-41'`);
  await h.until(askBox, 10000);
  h.check('a typed answer and its option are there after leaving the page', (await E(filled)) === kept, await E(filled));
  await E(`window.__old = true`);
  await h.page('Page.reload');
  await h.until(`!window.__old && ` + askBox, 15000);
  h.check('and after a reload', (await E(filled)) === kept, await E(filled));
  await E(`sessionStorage.clear()`);
  await back();
  h.check('and after a restart of the page', (await E(filled)) === kept, await E(filled));
  await E(stubbed);
  await E(`document.querySelector('.dc-send').click()`);
  await h.until(`!!document.querySelector('.dc-result[data-tone="ok"]')`, 8000);
  await back(); // a new start of the page remembers no answer
  h.check('an answer that was sent is not kept', (await E(filled)) === none, await E(filled));
  await done();
}

async function goesOnceAnswered(ctx) {
  const { h, E, open, fill } = ctx;
  let done;
  for (const [name, change] of [
    ['changed', `body.needs_owner.question = 'Which provider, after all?'`],
    ['asked again in the same words', `body.needs_owner.since = '2099-01-02T03:04:05Z'`],
    ['answered', `body.needs_owner = null`],
  ]) {
    done = await open('professional', '#/agents/task/T-41');
    await h.until(askBox, 10000);
    await fill();
    await E(longAgo);
    await done();
    done = await open(
      'professional',
      '#/agents/task/T-41',
      `(url, all) => { const told = url.includes('api/v3/task/') ? [all] : url.includes('api/v3/pipeline') ? all.lanes.flatMap((l) => l.tasks).filter((t) => t.task === 'T-41') : []; for (const body of told) { ${change}; } }`,
    );
    await h.until(`!!document.querySelector('.dc-md h2')`, 10000);
    await E(feedTold(change));
    await E(`import('/v3/data.js').then((m) => m.refresh()).then(() => 1)`);
    const then = await E(filled);
    await done();
    done = await open('professional', '#/agents/task/T-41');
    await h.until(askBox, 10000);
    h.check(
      'what was typed goes once the question is ' + name,
      then === (name === 'answered' ? JSON.stringify([undefined, '', undefined]) : none) && (await E(filled)) === none,
      then + ' then ' + (await E(filled)),
    );
    await done();
  }
}

async function answerBoxes(ctx) {
  const { h, E } = ctx;
  const write = (text = 'Ask again in spring.', option = 'Provider B') =>
    E(
      `(() => { const n = ${ask}; n.querySelector('input[value="${option}"]').click(); const w = n.querySelector('textarea'); if (!w) return; w.value = '${text}'; w.dispatchEvent(new Event('input', { bubbles: true })); })()`,
    );
  const press = () => E(`(${ask}).querySelector('button').click()`);
  const visit = {
    async page(hash) {
      await E(`location.hash = '${hash}'`);
      await h.until(`location.hash === '${hash}' && !!document.querySelector('.dc-head') && !document.querySelector('.dc-loading')`, 8000);
    },
    task: () => visit.page('#/agents/task/T-41'),
    lane: () => visit.page('#/agents/coordinator/North'),
    async panel() {
      await E(`location.hash = '#/agents'`);
      await h.until(`!!document.querySelector('.ag-box[data-id="c:North"] .ag-open')?.getClientRects().length`, 8000);
      await E(`document.querySelector('.ag-box[data-id="c:North"] .ag-open').click()`);
      await h.until(`!document.querySelector('.ag-drawer').hidden`, 5000);
    },
  };
  Object.assign(ctx, { write, press, visit });
}

async function typedIsEverywhere(ctx) {
  const { h, E, write, visit } = ctx;
  for (const from of places) {
    await E(forget);
    await visit[from]();
    await write();
    const seen = {};
    for (const to of places) {
      await visit[to]();
      seen[to] = await E(state);
      if (h.opts.out && from === 'task') {
        await sleep(300);
        await h.shot(`opened-kept-${to}-${h.opts.theme || 'dark'}`);
      }
    }
    h.check(
      'an answer typed in the ' + from + ' is in the task, the lane and the panel',
      places.every((p) => seen[p] === mine),
      JSON.stringify(seen),
    );
  }
}

async function whatIsStored(ctx) {
  const { h, E, pipeline } = ctx;
  const held41 = pipeline.lanes.flatMap((l) => l.tasks).find((t) => t.task === 'T-41').needs_owner;
  const records = await E(stored);
  h.check(
    'what is stored is the task, a short digest, the words, the option and the time, not the question',
    records.length === 1 &&
      Object.keys(JSON.parse(records[0])).sort().join() === 'asked,at,option,task,words' &&
      JSON.parse(records[0]).asked.length <= 12 &&
      ![held41.question, held41.about, 'Provider A'].some((x) => records[0].includes(x)),
    JSON.stringify(records),
  );
}

async function notTakenStays(ctx) {
  const { h, E, press, visit } = ctx;
  // An answer that was not taken stays, and can be sent again.
  await E(replies);
  for (const [reply, says] of [
    ['refuse', 'Not now.'],
    ['throw', 'Failed to fetch'],
  ]) {
    for (const from of places) {
      await visit[from]();
      await E(`window.reply = '${reply}'`);
      await press();
      await h.until(`(${line}) === '${says}'`, 5000);
      const here = await E(state);
      await visit[from === 'task' ? 'panel' : 'task']();
      h.check(
        'an answer that met "' + reply + '" in the ' + from + ' stays, there and elsewhere',
        here === mine && (await E(state)) === mine,
        here + ' ' + (await E(state)),
      );
    }
  }
}

async function drawnAfterTaken(ctx, from) {
  const { h, E, press, visit } = ctx;
  const drawn = [];
  for (const read of [false, true]) {
    if (read) await E(`import('/v3/data.js').then((m) => m.refresh()).then(() => 1)`);
    for (const to of places) {
      await visit[to]();
      drawn.push([await E(state), await E(line)].join(' '));
      await press();
      if (h.opts.out && from === 'task' && read) {
        await sleep(300);
        await h.shot(`opened-taken-${to}-${h.opts.theme || 'dark'}`);
      }
    }
  }
  return drawn;
}

async function takenStandsAsSent(ctx, from, drawn) {
  const { h, E, visit } = ctx;
  h.check(
    'an answer taken from the ' + from + ' stands as sent in every box drawn after it and is not sent again',
    drawn.every((s) => s === mineHeld + ' Answered.') && (await E(`window.posts`)) === 1,
    JSON.stringify([drawn, await E(`window.posts`)]),
  );
  await E(readLater);
  const again = [await E(state)];
  for (const to of places) {
    await visit[to]();
    again.push(await E(state));
  }
  h.check(
    'and can be answered again once a later reading still asks: from the ' + from,
    again.every((s) => s === blankBox),
    JSON.stringify(again),
  );
}

async function answerOnItsWay(ctx, from, reply, after, says) {
  const { h, E, write, press, visit } = ctx;
  await visit[from]();
  if ((await E(state)) !== mine) await write();
  await E(`window.reply = '', window.say = null, window.posts = 0`);
  await press();
  await h.until(`!!window.say`, 5000);
  const seen = [await E(state)];
  for (const to of places.filter((p) => p !== from)) {
    await visit[to]();
    seen.push(await E(state));
    await press();
  }
  const posts = await E(`window.posts`);
  await E(`window.say('${reply}')`);
  await h.until(`(${line}) === '${says}'`, 5000);
  const then = await E(state);
  h.check(
    'an answer on its way from the ' + from + ' holds every box and is sent once, then "' + reply + '" shows in the one open',
    seen.every((s) => s === mineHeld) && posts === 1 && then === after,
    JSON.stringify([seen, posts, then]),
  );
  h.check(
    'and what was kept ' + (reply === 'ok' ? 'goes' : 'stays'),
    (await E(stored)).length === (reply === 'ok' ? 0 : 1),
    JSON.stringify(await E(stored)),
  );
  if (reply !== 'ok') return;
  const drawn = await drawnAfterTaken(ctx, from);
  await takenStandsAsSent(ctx, from, drawn);
}

async function heldWhileOnItsWay(ctx) {
  // While one is on its way every box of the question is held, one drawn
  // meanwhile too; then each is let go or says it was answered. One that was
  // taken stands as sent wherever its question is still drawn, whatever was
  // read just after, until a reading that surely began later still asks it.
  for (const [reply, after, says] of [
    ['refuse', mine, 'Not now.'],
    ['ok', mineHeld, 'Answered.'],
  ]) {
    for (const from of places) {
      await answerOnItsWay(ctx, from, reply, after, says);
    }
  }
}

async function oneAnswerEverywhere(ctx) {
  const { h, E, open } = ctx;
  const done = await open('professional', '#/agents/task/T-41');
  await h.until(askBox, 10000);
  await E(forget);
  await typedIsEverywhere(ctx);
  await whatIsStored(ctx);
  await notTakenStays(ctx);
  await heldWhileOnItsWay(ctx);
  await done();
}

async function wordsKeptWithoutBox(ctx) {
  const { h, E, open, write, visit } = ctx;
  // With no place for words the ones typed before are not lost.
  const done = await open('professional', '#/agents/task/T-41');
  await h.until(askBox, 10000);
  await write();
  // The stream brings the work feed whole, past fetch: it is held, or the program's own
  // would take the made-up one's place.
  await E(`import('/app/store.js').then((s) => (s.holdForTest(true), true))`);
  await E(
    `(() => { const real = window.fetch; window.fetch = async (u, o) => { const r = await real(u, o); if (window.wordy || !/api\\/work$/.test(String(u))) return r; return new Response(JSON.stringify({ ...(await r.json()), answer_words: false }), { status: 200, headers: { 'content-type': 'application/json' } }); }; })()`,
  );
  const feed = (on) => E(`window.wordy = ${on}, import('/v3/work-store.js').then((m) => m.refresh()).then(() => 1)`);
  await feed(false);
  await visit.lane();
  const wordless = await E(state);
  await write('', 'Provider A');
  await feed(true);
  await visit.panel();
  h.check(
    'an option chosen where there is no words box keeps the words typed before',
    wordless === JSON.stringify([null, 'Provider B', 'on']) &&
      (await E(state)) === JSON.stringify(['Ask again in spring.', 'Provider A', 'on']),
    wordless + ' ' + (await E(state)),
  );
  await E(forget);
  await done();
}

async function olderReadingTakesNothing(ctx) {
  const { h, E, open, write, visit } = ctx;
  // A pipeline read before the answer was typed and not since says nothing of
  // it, whether it shows another question or none; one read after it does.
  for (const [name, change] of [
    ['another question', `t.needs_owner.question = 'Which provider was it?'`],
    ['no question', `t.needs_owner = null, t.state = 'active'`],
  ]) {
    const done = await open(
      'professional',
      '#/agents/task/T-41',
      `(url, body) => { if (!url.includes('api/v3/pipeline')) return; if (window.down) throw new TypeError('Failed to fetch'); for (const l of body.lanes) for (const t of l.tasks) if (t.task === 'T-41') { ${change}; } }`,
    );
    await h.until(askBox, 10000);
    await E(`window.down = true`);
    await write();
    const seen = [];
    for (const to of ['lane', 'panel', 'task']) {
      await visit[to]();
      seen.push(await E(state));
    }
    // The panel shows the work feed's question, which is as it was.
    const lane = name === 'no question' ? '' : blankBox;
    h.check(
      'a pipeline read earlier with ' + name + ' takes nothing',
      JSON.stringify(seen) === JSON.stringify([lane, mine, mine]) && (await E(stored)).length === 1,
      JSON.stringify(seen),
    );
    await sleep(1200);
    // Its run may have begun before the answer was typed: its age of 0 s says only when it ended.
    await E(`window.down = false, import('/v3/data.js').then((m) => m.refresh()).then(() => 1)`);
    h.check('nor does one asked for just after, with ' + name, (await E(stored)).length === 1, JSON.stringify(await E(stored)));
    await E(feedTold(change));
    await E(readLater);
    h.check('and one read later than a run may take takes it', (await E(stored)).length === 0, JSON.stringify(await E(stored)));
    await done();
  }
}

async function orchestratorPageAnswer(ctx) {
  const { h, E, open, visit } = ctx;
  // An order of the Orchestrator that asks: its page is a lane page too.
  const done = await open(
    'professional',
    '#/agents/orchestrator',
    `(url, body) => { const q = { question: 'Hold the order?', options: ['Yes', 'No'], since: '2026-01-02T03:04:05Z' }; for (const t of url.includes('api/v3/task/T-70') ? [body] : (body.lanes || []).flatMap((l) => l.tasks)) if (t.task === 'T-70') Object.assign(t, { state: 'needs_owner', needs_owner: q }); }`,
  );
  const ask70 = `document.querySelector('.dc-needs[data-task="T-70"]')`;
  await h.until(`!!${ask70}`, 10000);
  await E(
    `(() => { ${ask70}.querySelector('input[value="No"]').click(); const w = ${ask70}.querySelector('textarea'); w.value = 'Until Monday.'; w.dispatchEvent(new Event('input', { bubbles: true })); })()`,
  );
  const said70 = [];
  for (const hash of ['#/agents/task/T-70', '#/agents/orchestrator']) {
    await visit.page(hash);
    said70.push(await E(`${ask70}.querySelector('input:checked')?.value + ' ' + ${ask70}.querySelector('textarea').value`));
  }
  h.check(
    'an answer typed on the Orchestrator’s page is on the task’s page and there again',
    said70.every((x) => x === 'No Until Monday.'),
    JSON.stringify(said70),
  );
  await E(forget);
  await done();
}

async function oldAnswersAtStart(ctx) {
  const { h, E, open, back, write } = ctx;
  // At a start: 14 days, and what an earlier version kept with its question.
  const done = await open('professional', '#/agents/task/T-41');
  await h.until(askBox, 10000);
  for (const [days, want] of /** @type {[number, string][]} */ ([
    [13, mine],
    [15, blankBox],
  ])) {
    await write();
    await E(
      `(() => { for (const k of Object.keys(localStorage).filter((x) => x.includes('agents.draft.'))) localStorage.setItem(k, JSON.stringify({ ...JSON.parse(localStorage.getItem(k)), at: Date.now() - ${days} * 86400000 })); localStorage.setItem('agent-monitor.agents.draft.T-41', JSON.stringify({ asked: 'the question itself', option: 'Provider A', words: 'old' })); })()`,
    );
    await back();
    h.check(
      'an answer typed ' + days + ' days ago is ' + (days > 14 ? 'gone' : 'there') + ' at the next start',
      (await E(state)) === want && (await E(stored)).length === (days > 14 ? 0 : 1),
      (await E(state)) + ' ' + JSON.stringify(await E(stored)),
    );
  }
  await done();
}

async function oneBarAt(ctx, hash, w, hh) {
  const { h, E } = ctx;
  await h.viewport(w, hh);
  await sleep(300);
  const at = await E(under);
  h.check(
    'one bar over ' + hash + ' at ' + w + 'x' + hh + ': no strip under it, no band, the first row level with the back button',
    !at.strips.length &&
      !at.ground.length &&
      at.band >= 0 &&
      at.band <= 20 &&
      Math.abs(at.level) <= 3 &&
      (w <= 600 || at.clear >= 6) &&
      at.head === (hash !== coordinator) &&
      (!at.edges || at.edges[0] === at.edges[1]),
    JSON.stringify(at),
  );
}

async function oneBarOverEachPage(ctx) {
  const { h, E, open, job } = ctx;
  for (const hash of ['#/agents/task/T-41', '#/agents/job/' + job.job, coordinator]) {
    const done = await open('professional', hash);
    await h.until(`!!document.querySelector('.dc-main > :not(.dc-head)') && !document.querySelector('.dc-loading')`, 10000);
    const page = hash.split('/').slice(2).join('-');
    for (const [w, hh] of [
      [2560, 1440],
      [1440, 900],
      [1100, 720],
      [800, 900],
      [412, 915],
    ]) {
      await oneBarAt(ctx, hash, w, hh);
      if (h.opts.out) await h.shot(`opened-head-${page}-${w}x${hh}-${h.opts.theme || 'dark'}`);
    }
    // What the head holds is content: it goes up with the page.
    await h.viewport(1100, 500);
    await sleep(300);
    const gone = await E(
      `(async () => { const s = document.querySelector('.dc-scroll'), n = document.querySelector('.dc-main > ' + (document.querySelector('.dc-head').getClientRects().length ? '.dc-head' : ':not(.dc-head)')); const was = n.getBoundingClientRect().top; s.scrollTop = 80; await new Promise((r) => requestAnimationFrame(r)); const moved = was - n.getBoundingClientRect().top; s.scrollTop = 0; return Math.round(moved); })()`,
    );
    h.check('what stands first on ' + hash + ' goes up with the page', gone === 80, String(gone));
    await h.viewport(1440, 900);
    await done();
  }
}

async function questionBoxRoom(ctx) {
  const { h, E, open } = ctx;
  const done = await open('professional', '#/agents/task/T-41');
  await h.until(askBox, 10000);
  const room = await E(
    `(() => { const box = document.querySelector('.dc-needs').getBoundingClientRect(), r = (s) => document.querySelector('.dc-needs ' + s).getBoundingClientRect(); return { above: Math.round(r('.dc-needs-head').top - box.top), below: Math.round(box.bottom - r('.dc-send').bottom), said: getComputedStyle(document.querySelector('.dc-result')).display }; })()`,
  );
  h.check(
    'the question’s box ends under Answer as far as it starts above its first line, the status line still there',
    Math.abs(room.below - room.above) <= 2 && room.said !== 'none',
    JSON.stringify(room),
  );
  await done();
}

async function taskListWraps(ctx) {
  const { h, E, open } = ctx;
  // Both ways the evidence under a task is written: as an item and as a line.
  const wraps = 'a line that has to wrap in a narrow window '.repeat(6).trim();
  const done = await open(
    'professional',
    '#/agents/task/T-41',
    `(url, body) => { if (url.includes('api/v3/task/')) body.md = '## Steps\\n\\n- [x] ${wraps}\\n  - evidence: ${wraps}\\n- [ ] ${wraps}\\n  evidence: ${wraps}'; }`,
  );
  await h.viewport(412, 915);
  await h.until(`!!document.querySelector('.md-task')`, 10000);
  await sleep(300);
  const hang = await E(
    `[...document.querySelectorAll('.md-task')].map((li) => { const lines = (n) => { const r = document.createRange(); r.selectNodeContents(n); return [...r.getClientRects()].map((x) => Math.round(x.left)); }; const words = lines(li.querySelector('.md-li').firstChild), under = lines(li.querySelector('ul li .md-li, p').firstChild); return { words, under, box: Math.round(li.querySelector('.md-check').getBoundingClientRect().right) }; })`,
  );
  h.check(
    'the wrapped lines of a task hang under its words, and what is under it keeps its own edge',
    hang.length === 2 &&
      hang.every(
        (t) =>
          t.words.length > 1 &&
          t.under.length > 1 &&
          t.words.every((x) => Math.abs(x - t.words[0]) <= 1 && x > t.box) &&
          t.under.every((x) => Math.abs(x - t.under[0]) <= 1 && x >= t.words[0] - 1),
      ),
    JSON.stringify(hang),
  );
  if (h.opts.out) await h.shot(`opened-tasks-412x915-${h.opts.theme || 'dark'}`);
  await h.viewport(1440, 900);
  await done();
}

async function longTitleInBar(ctx) {
  const { h, E, open } = ctx;
  const done = await open('slimes', '#/agents/task/T-41');
  await h.viewport(800, 900);
  await sleep(600);
  const barely = await E(BAR_TITLE);
  h.check(
    'a task at 800: the title is whole in the bar, the status gives up its words for it',
    !barely.cut && !barely.live && !!(await E(`document.querySelector('.live').getAttribute('aria-label')`)),
    JSON.stringify(barely),
  );
  if (h.opts.out) await h.shot(`opened-title-800-${h.opts.theme || 'dark'}`);
  await E(`document.querySelector('.section-head:not([hidden]) .section-title').textContent = 'a title that goes on '.repeat(8)`);
  await sleep(600);
  const endless = await E(BAR_TITLE);
  h.check(
    'a title no words could make room for leaves the status its words',
    endless.cut && endless.live && !/2/.test(endless.tight),
    JSON.stringify(endless),
  );
  await h.viewport(1100, 800);
  await sleep(600);
  const wide = await E(BAR_TITLE);
  h.check('... also at 1100', wide.live && !wide.tight, JSON.stringify(wide));
  await done();
  await h.viewport(1440, 900);
}

async function serverAwayDocuments(ctx) {
  const { h, E, srv, blank, go } = ctx;
  const away = await h.page('Page.addScriptToEvaluateOnNewDocument', {
    source: `{ const real = window.fetch; window.fetch = (u, o) => /api\\/v3\\/(task|job)\\//.test(String(u)) ? Promise.reject(new TypeError('Failed to fetch')) : real(u, o); }`,
  });
  for (const [hash, name, what] of [
    ['#/agents/task/T-41', 'Task T-41', 'task'],
    ['#/agents/job/J-90', 'Worker J-90', 'worker'],
  ]) {
    await blank();
    await go(srv.base + hash);
    await h.until(`!!document.querySelector('.dc-error')`, 10000);
    const said = await E(
      `({ bar: document.querySelector('.section.is-current .section-title, .section-head:not([hidden]) .section-title').textContent, page: document.querySelector('.dc').innerText.replace(/\\s+/g, ' '), head: document.querySelector('.dc-head').getClientRects().length, raw: [...document.querySelectorAll('.dc-raw')].filter((n) => n.getClientRects().length).length })`,
    );
    h.check(
      'with the server away an opened ' + what + ' is named once and says once that it could not be read, with no Raw',
      said.bar === name &&
        said.page === 'The ' + what + ' could not be read The monitor could not be reached. Retry' &&
        said.head === 0 &&
        said.raw === 0,
      JSON.stringify(said),
    );
    if (h.opts.out) await h.shot(`opened-away-${what}-${h.opts.theme || 'dark'}`);
  }
  await h.page('Page.removeScriptToEvaluateOnNewDocument', { identifier: away.identifier });
}

async function unusableAnswer(ctx) {
  const { h, E, srv, blank, go } = ctx;
  // It answers, but with something that cannot be used: that is the cause said.
  for (const [hash, what, path, answer] of [
    ['#/agents/coordinator/North', 'coordinator', 'pipeline', '{"schema":1}'],
    ['#/agents/task/T-41', 'task', 'task', '{"schema":'],
  ]) {
    const odd = await h.page('Page.addScriptToEvaluateOnNewDocument', {
      source: `{ const real = window.fetch; window.fetch = (u, o) => String(u).includes('api/v3/${path}') ? Promise.resolve(new Response(${JSON.stringify(answer)}, { status: 200, headers: { 'content-type': 'application/json' } })) : real(u, o); }`,
    });
    await blank();
    await go(srv.base + hash);
    await h.until(`!!document.querySelector('.dc-error')`, 10000);
    const said = await E(`document.querySelector('.dc').innerText.replace(/\\s+/g, ' ')`);
    h.check(
      'an answer that cannot be used is said to be the cause on an opened ' + what,
      said === 'The ' + what + ' could not be read The monitor’s answer could not be used. Retry',
      said,
    );
    if (h.opts.out) await h.shot(`opened-odd-${what}-${h.opts.theme || 'dark'}`);
    await h.page('Page.removeScriptToEvaluateOnNewDocument', { identifier: odd.identifier });
  }
}

async function causeSaid(ctx) {
  const { h, E, srv, blank, go } = ctx;
  // The monitor could not ask the agent system, or got nothing of use: which.
  for (const [error, reason] of [
    ['agent-sys did not answer within 15s', 'The agent system did not answer in time.'],
    ['agent-sys could not be started: no such file', 'The agent system could not be started.'],
    ['agent-sys answered badly: not valid JSON', 'The agent system’s answer could not be used.'],
    ['the store said: agent-sys did not answer within 15s', 'The agent system’s answer could not be used.'],
  ]) {
    for (const [hash, what, path] of [
      ['#/agents/coordinator/North', 'coordinator', 'pipeline'],
      ['#/agents/task/T-41', 'task', 'task'],
    ]) {
      const failed = await h.page('Page.addScriptToEvaluateOnNewDocument', {
        source: `{ const real = window.fetch; window.fetch = (u, o) => String(u).includes('api/v3/${path}') ? Promise.resolve(new Response(${JSON.stringify(JSON.stringify({ error, source: 'live' }))}, { status: 502, headers: { 'content-type': 'application/json' } })) : real(u, o); }`,
      });
      await blank();
      await go(srv.base + hash);
      await h.until(`!!document.querySelector('.dc-error')`, 10000);
      const said = await E(`document.querySelector('.dc-error-reason').textContent`);
      h.check('an opened ' + what + ' says the plain cause of "' + error + '"', said === reason, said);
      if (h.opts.out && error.endsWith('15s') && reason.endsWith('time.')) await h.shot(`opened-late-${what}-${h.opts.theme || 'dark'}`);
      await h.page('Page.removeScriptToEvaluateOnNewDocument', { identifier: failed.identifier });
    }
  }
}

async function barSaysOnce(ctx) {
  const { h, E, open, pipeline } = ctx;
  // The total of a coordinator's tasks is said with its kind in the bar, and only
  // where neither one section nor one project's row says it.
  const north = pipeline.lanes.find((l) => l.name === 'North');
  const oneProject = `(url, body) => { if (url.includes('api/v3/pipeline')) { const l = body.lanes.find((x) => x.name === 'North'); l.projects = ['atlas-web']; for (const t of l.tasks) t.project = 'atlas-web'; } }`;
  const oneState = `(url, body) => { if (url.includes('api/v3/pipeline')) { const l = body.lanes.find((x) => x.name === 'North'); for (const t of l.tasks) Object.assign(t, { state: 'planned', stalled: false, needs_owner: null }); } }`;
  for (const [hash, name, alter, kind] of [
    ['#/agents/orchestrator', 'the Orchestrator', '', ''],
    [coordinator, 'a coordinator', '', 'Coordinator · ' + north.tasks.length + ' tasks'],
    [coordinator, 'a coordinator of one project', oneProject, 'Coordinator'],
    [coordinator, 'a coordinator with tasks of one state', oneState, 'Coordinator'],
  ]) {
    const done = await open('professional', hash, alter);
    await h.until(`!!document.querySelector('.dc-sech') && !document.querySelector('.dc-loading')`, 10000);
    const at = await E(once);
    h.check(
      'the bar over ' + name + ' says only what no section says, and no row stands under it',
      at.kind === kind && at.head === 0 && at.facts === 0 && at.sections.some((t) => /· \d+$/.test(t)),
      JSON.stringify(at),
    );
    if (h.opts.out) await h.shot(`opened-once-${name.replace(/ /g, '-')}-${h.opts.theme || 'dark'}`);
    await done();
  }
}

async function passesSaidOnce(ctx) {
  const { h, E, srv, blank, go } = ctx;
  for (const [passes, want] of /** @type {[{ pass: string, requester: string, role: string }[], string][]} */ ([
    [[], 'Passes in use|No pass is in use.'],
    [[{ pass: 'P-1', requester: 'North', role: 'deploy' }], 'Passes in use · 1|P-1'],
  ])) {
    const { identifier } = await h.page('Page.addScriptToEvaluateOnNewDocument', {
      source: `{ const real = window.fetch; window.fetch = async (u, o) => { const r = await real(u, o); if (!/api\\/(work|v3\\/pipeline)$/.test(String(u))) return r; const d = await r.json(); if (d.vault) d.vault.passes = ${JSON.stringify(passes)}; const top = (d.lanes || []).find((l) => l.kind === 'orchestrator'); if (top) top.vault.passes = ${passes.length}; return new Response(JSON.stringify(d), { status: 200, headers: { 'content-type': 'application/json' } }); }; }`,
    });
    await blank();
    await go(srv.base + '#/agents/orchestrator');
    // The stream may have brought the program's own feed past the made-up one: it is held,
    // and the feed read again.
    await E(
      `import('/app/store.js').then((s) => (s.holdForTest(true), import('/v3/work-store.js'))).then((w) => w.refresh()).then(() => true)`,
    );
    const inUse = `(() => { const s = [...document.querySelectorAll('.dc-sec')].filter((n) => n.querySelector('h3').textContent.startsWith('Passes in use')); return s.length + '|' + s.map((n) => n.querySelector('h3').textContent + '|' + n.textContent).join(); })()`;
    await h.until(inUse + `.startsWith('1|' + ${JSON.stringify(want.split('|')[0])} + '|')`, 10000);
    const got = await E(inUse);
    h.check(
      'the Orchestrator’s page says once how many passes are in use: ' + passes.length,
      got.startsWith('1|' + want.split('|')[0] + '|') && got.includes(want.split('|')[1]),
      got,
    );
    await h.page('Page.removeScriptToEvaluateOnNewDocument', { identifier });
  }
}

async function askingTaskSaysOnce(ctx) {
  const { h, E, open } = ctx;
  const done = await open('professional', '#/agents/task/T-41');
  await h.until(askBox, 10000);
  const task = await E(once);
  const headSaid = await E(`document.querySelector('.dc-head').innerText.replace(/\\s+/g, ' ').trim()`);
  h.check(
    'a task that asks says so in the question’s box alone, and names its coordinator in the head alone',
    !/Needs you/.test(headSaid) &&
      /Coordinator North/i.test(headSaid) &&
      !/Coordinator/.test(task.links) &&
      !task.sections.includes('Links'),
    headSaid + ' ' + JSON.stringify(task),
  );
  await done();
}

async function priorityAndStateWords(ctx) {
  const { h, E, open } = ctx;
  let done;
  done = await open('professional', '#/agents/coordinator/North');
  await h.until(`!!document.querySelector('.dc-tasks .dc-muted')`, 10000);
  const prios = await E(`[...document.querySelectorAll('.dc-taskrow .dc-muted')].map((n) => n.textContent).filter(Boolean)`);
  h.check(
    'a coordinator’s list writes each priority with a capital',
    prios.length > 3 && prios.every((p) => /^(Urgent|Important|Routine)$/.test(p)),
    JSON.stringify(prios),
  );
  await done();
  const changes = [
    'created planned',
    'planned -> active',
    'active -> needs_owner: Which -> where?',
    'priority important: the sale',
    'answered; state needs_owner to active',
    'created, state planned',
  ];
  done = await open(
    'professional',
    '#/agents/task/T-41',
    `(url, body) => { if (url.includes('api/v3/task/')) body.history = ${JSON.stringify(changes)}.map((change) => ({ ts: '2026-01-02T03:04:05Z', actor: 'North', change })); }`,
  );
  await h.until(`!!document.querySelector('.dc-rail .dc-tlb b')`, 10000);
  const read = await E(
    `[...document.querySelectorAll('.dc-rail .dc-sec')].find((s) => s.querySelector('h3').textContent === 'History').innerText`,
  );
  h.check(
    'the history says the states and the priority in words and leaves the rest',
    [
      'Created, planned',
      'Planned to active',
      'Active to needs you: Which -> where?',
      'Priority Important: the sale',
      'Answered; needs you to active',
    ].every((w) => read.includes(w)) && !/needs_owner|created state/.test(read),
    read,
  );
  await done();
}

async function readEastOfTheTimes(ctx) {
  const { h } = ctx;
  // A section leaves the drawn file only when a card shows all of it; one with
  // more stays, in words and local time. An invented file, written as the agent
  // system writes one, read nine hours east of where its times are written.
  await h.page('Emulation.setTimezoneOverride', { timezoneId: 'Asia/Tokyo' });
}

async function fileReader(ctx) {
  const { h, E, open } = ctx;
  const read41 = async (body) => {
    const off = await open('professional', '#/agents/task/T-41', fileAs(body));
    await h.until(`!!document.querySelector('.dc-md') && !!document.querySelector('.dc-rail .dc-sec')`, 10000);
    const got = await E(drawn);
    return { ...got, off };
  };
  Object.assign(ctx, { read41 });
}

async function fileLeavesShownSections(ctx) {
  const { h, read41 } = ctx;
  let file = await read41({ ...facts, md: written({ sections }) });
  h.check('a task’s file leaves out each section a card shows all of', file.parts.join() === own.join(), JSON.stringify(file.parts));
  h.check(
    'its review’s card names the review and says the verdict in words',
    /R-3/.test(file.rail) && /Fix needed/.test(file.rail) && !/FIX_NEEDED/.test(file.rail),
    file.rail,
  );
  if (h.opts.out) await h.shot(`opened-file-shown-1440x900-${h.opts.theme || 'dark'}`);
  await file.off();
}

async function fullerSectionsStay(ctx) {
  const { h, E, read41 } = ctx;
  let file;
  // One line more than each card has, or for the history a seventh.
  const older = ['a', 'b', 'c', 'd'].map((x) => 'noted ' + x);
  const more = {
    more: ['- [ ] A third one'],
    sections: {
      'Needs you': [...sections['Needs you'], '- option: Never'],
      Runs: [...sections.Runs, '- J-9 build shell/- died ' + at + ': lost'],
      Review: [...sections.Review, '- R-4 no verdict was written (`asys review show R-4`)'],
      History: [...older, ...history].map((change) => '- ' + at + ' North: ' + change),
    },
  };
  const fuller = { ...facts, md: written(more), history: [...older, ...history].map((change) => ({ ts: at, actor: 'North', change })) };
  file = await read41(fuller);
  h.check(
    'a section with more than its card shows stays',
    ['Done means', 'Needs you', 'Runs', 'Review', 'History'].every((x) => file.parts.includes(x)),
    JSON.stringify(file.parts),
  );
  h.check(
    'and reads in words and in local time',
    !/STALE|FIX_NEEDED|->|needs_owner|\/-|\d{4}-\d\d-\d\dT|json:|asys review/.test(file.text) &&
      /12:04/.test(file.text) &&
      ['Badge: Stale', 'Fix needed by openai', 'J-9 · build · shell · Died', 'Planned to active', 'Active to needs you'].every((x) =>
        file.text.includes(x),
      ),
    file.text,
  );
  if (h.opts.out) await h.shot(`opened-file-stays-1440x900-${h.opts.theme || 'dark'}`);
  await E(`document.querySelector('.dc-raw').click()`);
  await sleep(200);
  h.check('Raw shows the file as it is', (await E(`document.querySelector('.dc-md pre.dc-rawtext').textContent`)) === fuller.md);
  await E(`document.querySelector('.dc-raw').click()`);
  await file.off();
}

async function aWaitOnItsCard(ctx) {
  const { h, read41 } = ctx;
  let file;
  // A waiting task: its card says what wakes it and since when.
  const waiting = {
    ...facts,
    state: 'waiting',
    needs_owner: null,
    waiting: { kind: 'date', detail: 'the weekly run', wake: 'date:' + at, since: at },
  };
  file = await read41({
    ...waiting,
    md: written({ sections: { Waiting: ['- date: the weekly run', '- wakes on: date:' + at, '- since: ' + at] } }),
  });
  h.check(
    'a wait its card shows all of leaves the file, the card in words and local time',
    file.parts.join() === own.join() &&
      /Wakes: \d+ Jan 12:04/.test(file.rail) &&
      /Since \d+ Jan 12:04/.test(file.rail) &&
      !/date:|\d{4}-\d\d-\d\dT/.test(file.rail),
    JSON.stringify([file.parts, file.rail]),
  );
  await file.off();
  Object.assign(ctx, { waiting });
}

async function aLineThatDiffers(ctx) {
  const { h, read41, waiting } = ctx;
  let file;
  // A line that says something else than the card keeps its section, and only it.
  const waits = ['- date: the weekly run', '- wakes on: date:' + at, '- since: ' + at];
  const other = '2026-02-03T04:05:06Z';
  const wait = (i, line) => ({ ...waiting, md: written({ sections: { Waiting: waits.map((x, n) => (n === i ? line : x)) } }) });
  const run = (from, to) => ({ ...facts, md: written({ sections: { ...sections, Runs: sections.Runs.map((x) => x.replace(from, to)) } }) });
  for (const [name, section, body] of [
    ['a wait for something else', 'Waiting', wait(0, '- date: the monthly run')],
    ['a wait of another kind', 'Waiting', wait(0, '- job: the weekly run')],
    ['a wait that ends at another time', 'Waiting', wait(1, '- wakes on: date:' + other)],
    ['a wait since another time', 'Waiting', wait(2, '- since: ' + other)],
    [
      'a wait with a line more',
      'Waiting',
      { ...waiting, md: written({ sections: { Waiting: [...waits, '- asked of: the print shop'] } }) },
    ],
    [
      'a criterion with another evidence',
      'Done means',
      { ...facts, md: written({ sections }).replace('run one\\nrun two', 'run one\\nrun three') },
    ],
    ['a job with another note', 'Runs', run('the disk was full', 'the disk was slow')],
    ['a job with another status', 'Runs', run('shell/- failed', 'shell/- died')],
  ]) {
    file = await read41(body);
    h.check(
      'the file keeps the section with ' + name + ', and no other a card shows',
      file.parts.length === own.length + 1 && file.parts.includes(section) && own.every((x) => file.parts.includes(x)),
      JSON.stringify(file.parts),
    );
    await file.off();
  }
  file = await read41({ ...facts, md: ['# T-41 Retry the export', '', '## History', ...sections.History].join('\n') });
  h.check('a file that says nothing its cards do not takes no room', file.shown === 0, JSON.stringify(file));
  await file.off();
}

async function reviewReader(ctx) {
  const { E, read41 } = ctx;
  const reviewRead = async (body) => {
    const got = await read41(body);
    const seen = await E(reviewShown);
    await got.off();
    return seen;
  };
  Object.assign(ctx, { reviewRead });
}

async function badgeSaysWhatWasNotSeen(ctx, badge, word, one, name, receipt, note) {
  const { h, reviewRead } = ctx;
  const got = await reviewRead(reviewed(badge, note, receipt));
  h.check(
    'a ' + badge + ' review ' + name + ' says ' + word + ' in the head and the card, not as verified',
    JSON.stringify(got.head) === one &&
      JSON.stringify(got.card) === one &&
      !/verified|PARTIAL|UNCHECKED/i.test(got.text.replace(/\b(Partial|Unchecked)\b/g, '')),
    JSON.stringify(got),
  );
  // Without a receipt there is no card for the file's section to leave for.
  h.check(
    'and says once what was not seen: ' + badge + ' ' + name,
    got.lines === 1 &&
      got.line === note &&
      got.fits &&
      countOf(got.text, note) === 1 &&
      got.parts.join() === (receipt ? own : [...own, 'Review']).join(),
    JSON.stringify(got),
  );
}

async function reviewPictures(ctx, badge, note) {
  const { h, E, read41 } = ctx;
  if (h.opts.out) {
    for (const [w, hh] of [
      [1440, 900],
      [1100, 720],
    ]) {
      const shot = await read41(reviewed(badge, note));
      await h.viewport(w, hh);
      await sleep(300);
      await h.shot(`opened-review-${badge.toLowerCase()}-head-${w}x${hh}-${h.opts.theme || 'dark'}`);
      await E(`document.querySelector('.dc-receipt').scrollIntoView({ block: 'center' })`);
      await sleep(200);
      await h.shot(`opened-review-${badge.toLowerCase()}-card-${w}x${hh}-${h.opts.theme || 'dark'}`);
      await shot.off();
    }
    await h.viewport(1440, 900);
  }
}

async function partialAndUnchecked(ctx) {
  const { h, reviewRead } = ctx;
  for (const [badge, word] of [
    ['PARTIAL', 'Partial'],
    ['UNCHECKED', 'Unchecked'],
  ]) {
    const note = unseen[badge];
    const one = JSON.stringify([[word, 'warn', true, false]]);
    for (const [name, receipt] of /** @type {[string, boolean][]} */ ([
      ['with its receipt', true],
      ['with no receipt', false],
    ])) {
      await badgeSaysWhatWasNotSeen(ctx, badge, word, one, name, receipt, note);
    }
    const bare = await reviewRead(reviewed(badge, ''));
    h.check(
      'a ' + badge + ' review with no note has no line for one',
      bare.lines === 0 && JSON.stringify(bare.card) === one && bare.parts.join() === own.join(),
      JSON.stringify(bare),
    );
    await reviewPictures(ctx, badge, note);
  }
}

async function noteSaidOnce(ctx) {
  const { h, reviewRead } = ctx;
  // A section that stays for another line leaves the note to the card.
  const stays = await reviewRead(reviewed('PARTIAL', unseen.PARTIAL, true, { more: [unfinished] }));
  h.check(
    'a Review section that stays does not say the note a second time',
    stays.lines === 1 &&
      countOf(stays.text, unseen.PARTIAL) === 1 &&
      stays.parts.join() === [...own, 'Review'].join() &&
      stays.text.includes('no verdict was written') &&
      stays.text.includes('Badge: Partial'),
    JSON.stringify(stays),
  );
  const only = await reviewRead(reviewed('PARTIAL', unseen.PARTIAL, false, { lines: false }));
  h.check(
    'a Review section of the note alone is left out, heading and all',
    only.lines === 1 && countOf(only.text, unseen.PARTIAL) === 1 && only.parts.join() === own.join(),
    JSON.stringify(only),
  );
}

async function verifiedWithNote(ctx) {
  const { h, reviewRead } = ctx;

  // A verified review can have a note too. The file's copy of it does not name who reviewed.
  const verified = JSON.stringify([['Verified', 'ok', true, true]]);
  for (const [name, note, copy] of [
    ['of some paths', paths, paths],
    ['by a fresh session, of some paths', 'reviewed by a fresh openai session; ' + paths, paths],
  ]) {
    const got = await reviewRead(reviewed('VERIFIED', note, true, { copy }));
    h.check(
      'a Verified review ' + name + ' says Verified and its note once',
      JSON.stringify(got.head) === verified &&
        JSON.stringify(got.card) === verified &&
        got.lines === 1 &&
        got.line === note &&
        got.fits &&
        countOf(got.text, paths) === 1 &&
        got.parts.join() === own.join(),
      JSON.stringify(got),
    );
  }
}

async function codeNotMarkup(ctx) {
  const { h, reviewRead } = ctx;
  // A command in backticks is drawn as code, and no part of a note as markup.
  const coded = await reviewRead(reviewed('PARTIAL', quoted));
  h.check(
    'a command in a note is drawn as code, without its backticks',
    JSON.stringify(coded.code) === JSON.stringify([command]) &&
      coded.line === quoted.replace(/`/g, '') &&
      coded.fits &&
      coded.parts.join() === own.join(),
    JSON.stringify(coded),
  );
  const markup = '<img src=x onerror=alert(1)> and `<img src=y>` with one ` left, src/__init__.py, T-1';
  const unsafe = await reviewRead(reviewed('PARTIAL', markup));
  h.check(
    'a note’s markup stays text, a backtick without its pair too',
    unsafe.images === 0 &&
      JSON.stringify(unsafe.code) === '["<img src=y>"]' &&
      unsafe.line === markup.replace('`<img src=y>`', '<img src=y>') &&
      unsafe.fits,
    JSON.stringify(unsafe),
  );
}

async function reviewShots(ctx) {
  const { h, E, read41 } = ctx;
  if (h.opts.out) {
    for (const [w, hh] of [
      [1440, 900],
      [1100, 720],
      [800, 700],
      [390, 844],
    ]) {
      for (const [name, body] of [
        ['code', reviewed('PARTIAL', quoted)],
        ['stays', reviewed('PARTIAL', unseen.PARTIAL, true, { more: [unfinished] })],
        ['verified', reviewed('VERIFIED', paths)],
      ]) {
        const shot = await read41(body);
        await h.viewport(w, hh);
        await sleep(300);
        await E(`document.querySelector('.dc-receipt').scrollIntoView({ block: 'center' })`);
        await sleep(200);
        await h.shot(`opened-review-${name}-${w}x${hh}-${h.opts.theme || 'dark'}`);
        if (name === 'stays') {
          await E(`[...document.querySelectorAll('.dc-md h2')].at(-1).scrollIntoView({ block: 'center' })`);
          await sleep(200);
          await h.shot(`opened-review-stays-file-${w}x${hh}-${h.opts.theme || 'dark'}`);
        }
        await shot.off();
      }
    }
    await h.viewport(1440, 900);
  }
}

async function unknownBadges(ctx) {
  const { h, reviewRead } = ctx;
  for (const badge of ['VERIFIED_IN_PART', 'REOPENED']) {
    const got = await reviewRead(reviewed(badge, 'one folder was not seen'));
    h.check(
      'a badge not known here, ' + badge + ', is not shown as verified or in capitals',
      got.head.length === 0 &&
        got.card.length === 0 &&
        got.line === 'one folder was not seen' &&
        !/\bverified\b/i.test(got.text) &&
        !got.text.includes(badge),
      JSON.stringify(got),
    );
  }
}

async function listBadges(ctx) {
  const { h, E, open } = ctx;
  // The coordinator's list, one task to each badge.
  const listed = `(url, body) => { if (url.includes('api/v3/pipeline')) { const l = body.lanes.find((x) => x.name === 'North'); l.tasks.forEach((t, i) => { t.review = { badge: ['PARTIAL', 'UNCHECKED', 'VERIFIED_IN_PART'][i] || 'NONE', review: 'R-3' }; }); } }`;
  const rows = `[...document.querySelectorAll('.dc-taskrow .v3-badge')].map((n) => n.textContent + ' ' + n.dataset.tone).sort().join()`;
  const done = await open('professional', '#/agents/coordinator/North', listed);
  await h.until(`!!document.querySelector('.dc-taskrow .v3-badge')`, 10000);
  h.check(
    'a coordinator’s list says Partial and Unchecked and nothing for a badge it does not know',
    (await E(rows)) === 'Partial warn,Unchecked warn',
    await E(rows),
  );
  if (h.opts.out) {
    for (const [w, hh] of [
      [1440, 900],
      [1100, 720],
    ]) {
      await h.viewport(w, hh);
      await sleep(300);
      await E(`document.querySelector('.dc-taskrow .v3-badge').scrollIntoView({ block: 'center' })`);
      await sleep(200);
      await h.shot(`opened-review-list-${w}x${hh}-${h.opts.theme || 'dark'}`);
    }
    await h.viewport(1440, 900);
  }
  await done();
}

async function exampleReviews(ctx) {
  const { h, E, open } = ctx;
  // The example's own tasks with a review that did not see everything.
  for (const [id, word] of [
    ['T-38', 'Partial'],
    ['T-83', 'Unchecked'],
  ]) {
    const done = await open('professional', '#/agents/task/' + id);
    await h.until(`!!document.querySelector('.dc-receipt') && !!document.querySelector('.dc-md')`, 10000);
    const got = await E(reviewShown);
    h.check(
      'the example’s ' + id + ' says ' + word + ' and once what was not seen',
      got.lines === 1 &&
        got.fits &&
        countOf(got.text, got.line) === 1 &&
        JSON.stringify(got.card) === JSON.stringify([[word, 'warn', true, false]]) &&
        !got.parts.includes('Review'),
      JSON.stringify(got),
    );
    if (h.opts.out) {
      for (const [w, hh] of [
        [1440, 900],
        [1100, 720],
        [800, 700],
        [390, 844],
      ]) {
        await h.viewport(w, hh);
        await sleep(300);
        await E(`document.querySelector('.dc-receipt').scrollIntoView({ block: 'center' })`);
        await sleep(200);
        await h.shot(`opened-review-demo-${id}-${w}x${hh}-${h.opts.theme || 'dark'}`);
      }
      await h.viewport(1440, 900);
    }
    await done();
  }
}

async function exampleFilesAgree(ctx) {
  const { h, E, srv, open, pipeline } = ctx;
  // The example's own files and cards agree, task by task.
  const done = await open('professional', '#/agents/task/T-41');
  const ids = [...new Set(pipeline.lanes.flatMap((l) => l.tasks.map((t) => t.task)))].filter((id) => id !== 'T-99');
  const left = [];
  for (const id of ids) {
    const shown = await (await fetch(srv.base + 'api/v3/task/' + id)).json();
    await E(`location.hash = '#/agents/task/${id}'`);
    await h.until(`document.querySelector('.dc-head .dc-id')?.textContent === '${id}' && !!document.querySelector('.dc-md h2')`, 10000);
    const parts = await E(`[...document.querySelectorAll('.dc-md h2')].map((x) => x.textContent)`);
    const wrong = parts.filter(
      (x) =>
        ['Needs you', 'Waiting', 'Runs', 'Done means'].includes(x) ||
        (x === 'Review' && shown.review_receipt) ||
        (x === 'History' && shown.history.length <= 6),
    );
    if (wrong.length || !parts.includes('Intent')) left.push(id + ': ' + parts.join(', '));
  }
  h.check(
    'no task of the example says in its file what its cards show whole',
    ids.length > 10 && !left.length,
    ids.length + ' ' + left.join(' | '),
  );
  await done();
}

async function failureClassInWords(ctx) {
  const { h, E, open, steps } = ctx;
  // A failure's class in words, the cards' lines evenly apart, and the
  // Orchestrator named as what it is.
  const died = steps.find((s) => s.status === 'died' && s.cause_class === 'env');
  const done = await open('professional', '#/agents/job/' + died.job);
  await h.until(`!!document.querySelector('.dc-cause') && !!document.querySelector('.dc-stepout')`, 10000);
  const why = await E(
    `[document.querySelector('.dc-cause').innerText, document.querySelector('.dc-step[aria-current="true"] .dc-stepout').textContent]`,
  );
  h.check('a failure’s class reads as a word', /Class: Environment/.test(why[0]) && /· Environment ·/.test(why[1]), JSON.stringify(why));
  await done();
}

async function cardLinesEven(ctx) {
  const { h, E, open } = ctx;
  const done = await open('professional', '#/agents/task/T-44');
  await h.until(`!!document.querySelector('.dc-receipt .dc-kv')`, 10000);
  const apart = await E(
    `(() => { const r = (n) => n.getBoundingClientRect(); const badge = document.querySelector('.dc-receipt > :first-child'), list = document.querySelector('.dc-receipt .dc-kv'); const card = [...document.querySelectorAll('.dc-sec')].find((s) => s.querySelector('h3').textContent === 'Waiting'); const kids = [...card.children].map(r); return { badge: Math.round(r(list).top - r(badge).bottom), lines: kids.slice(1).map((k, i) => Math.round(k.top - kids[i].bottom)) }; })()`,
  );
  h.check(
    'the review’s badge stands clear of its rows, and a card’s lines are evenly apart',
    apart.badge >= 6 && apart.lines.length === 3 && apart.lines.every((g) => g === apart.lines[0] && g <= 10),
    JSON.stringify(apart),
  );
  await done();
}

async function orchestratorNamed(ctx) {
  const { h, E, open } = ctx;
  let done;
  done = await open('professional', '#/agents/task/T-70');
  await h.until(`!!document.querySelector('.dc-facts a')`, 10000);
  const leads = await E(
    `(() => { const a = document.querySelector('.dc-facts a'); return [a.closest('.dc-fact').textContent, a.getAttribute('href')]; })()`,
  );
  h.check(
    'an order of the Orchestrator does not call it a coordinator, and leads to its page',
    leads[0] === 'AgentOrchestrator' && leads[1] === '#/agents/orchestrator',
    JSON.stringify(leads),
  );
  await done();
  // Its lane is known by its kind: under another name, with the task out of the
  // pipeline's window, and when the pipeline is read after the task.
  done = await open(
    'professional',
    '#/agents/task/T-70',
    `(url, body) => {
    if (url.includes('api/v3/task/')) body.coordinator = 'Conductor';
    if (url.includes('api/v3/pipeline')) { const top = body.lanes.find((l) => l.kind === 'orchestrator'); top.name = 'Conductor'; top.tasks = top.tasks.filter((t) => t.task !== 'T-70'); if (!window.late) throw new Error('not yet'); }
  }`,
  );
  await h.until(`!!document.querySelector('.dc-facts a')`, 10000);
  await E(`window.late = true, import('/v3/data.js').then((m) => m.refresh())`);
  const byKind = `(() => { const a = document.querySelector('.dc-facts a'); return a.closest('.dc-fact').textContent + ' ' + a.getAttribute('href'); })()`;
  await h.until(byKind + ` === 'AgentConductor #/agents/orchestrator'`, 5000);
  h.check(
    'and is known by its lane’s kind under another name, out of the pipeline and read before it',
    (await E(byKind)) === 'AgentConductor #/agents/orchestrator',
    await E(byKind),
  );
  await done();
}

async function twoColumnsStartLevel(ctx) {
  const { h, E, open } = ctx;
  // In two columns both start on one line, also before anything scrolls.
  for (const hash of ['#/agents/task/T-41', '#/agents/coordinator/North']) {
    const done = await open('professional', hash);
    await h.until(`!!document.querySelector('.dc-rail .dc-sec') && !!document.querySelector('.dc-main > *')`, 10000);
    await sleep(300);
    const tops = await E(
      `['.dc-main > *', '.dc-rail > :not(.dc-fold)'].map((s) => [...document.querySelectorAll('.dc ' + s)].find((n) => n.getClientRects().length).getBoundingClientRect().top)`,
    );
    h.check('in two columns both start on one line: ' + hash, Math.abs(tops[0] - tops[1]) < 0.5, JSON.stringify(tops));
    await done();
  }
}

async function oneColumnEdges(ctx) {
  const { h, E, open } = ctx;
  // In one column the side cards follow the document's edges and its gaps.
  const done = await open('professional', '#/agents/task/T-41');
  await h.viewport(1100, 720);
  await h.until(`!!document.querySelector('.dc-rail .dc-sec') && !!document.querySelector('.dc-needs')`, 10000);
  await sleep(300);
  const column = await E(
    `(() => { const r = (s) => document.querySelector(s).getBoundingClientRect(); const md = r('.dc-md'), card = r('.dc-rail .dc-sec'), need = r('.dc-needs'); return { left: Math.round(card.left - md.left), right: Math.round(card.right - md.right), above: Math.round(md.top - need.bottom), below: Math.round(card.top - md.bottom) }; })()`,
  );
  h.check(
    'in one column the side cards are as wide as the document and as far under it as it is under the question',
    column.left === 0 && column.right === 0 && column.above === column.below,
    JSON.stringify(column),
  );
  await h.viewport(1440, 900);
  await done();
}

async function keyboardsPlace(ctx) {
  const { h, E, open } = ctx;
  // A card opened with the keys: the page's head has the focus, and Escape
  // gives it back to that card. A click leaves it to the diagram.
  const where = `(() => { const a = document.activeElement; return a.closest('.ag-box') ? 'card ' + a.closest('.ag-box').dataset.id : ['ag-cv', 'dc-head', 'dc-scroll'].find((c) => a.classList.contains(c)) || a.tagName; })()`;
  const done = await open('slimes', '#/agents');
  await h.until(canvasReady, 15000);
  await sleep(600);
  for (const [type, head] of [
    ['worker', 'dc-head'],
    ['coordinator', 'dc-scroll'],
    ['orchestrator', 'dc-scroll'],
  ]) {
    let at = '';
    for (
      let i = 0;
      i < 60 && !new RegExp('^card ' + { worker: 'w:', coordinator: 'c:', orchestrator: 'orchestrator' }[type]).test(at);
      i++
    ) {
      await h.key('Tab');
      at = await E(where);
    }
    await h.key('Enter');
    await h.until(`!!document.querySelector('.dc-sec')`, 10000);
    await sleep(400);
    const inside = await E(where);
    await h.key('Escape');
    await h.until(`location.hash === '#/agents'`, 5000);
    // It is given back in the diagram's next frame.
    await h.until(where + ` === ${JSON.stringify(at)}`, 5000);
    const after = await E(where);
    h.check(
      'a ' + type + '’s card opened with the keys: its page takes the focus and Escape gives it back to the card',
      at.startsWith('card ') && inside === head && after === at,
      JSON.stringify([at, inside, after]),
    );
  }
  await E(`document.activeElement.blur()`);
  const card = await E(
    `(() => { const r = document.querySelector('.ag-box[data-type="worker"] .ag-open').getBoundingClientRect(); return [r.right - 20, r.top + r.height / 2]; })()`,
  );
  await h.click(card[0], card[1]);
  await h.until(`!!document.querySelector('.dc-sec')`, 10000);
  await h.key('Escape');
  await h.until(`location.hash === '#/agents'`, 5000);
  await h.until(where + ` === 'ag-cv'`, 5000);
  h.check('a card opened by a click leaves the focus to the diagram', (await E(where)) === 'ag-cv', await E(where));
  await returnCheck(h);
  await done();
}

async function draftNamesBranches(ctx) {
  const { h, E, srv, blank, go } = ctx;
  // The built-in sample, which has no clone: the line under the title names the
  // branches, and there is nothing to pick.
  await blank();
  await go(srv.base + '#/pr-previews/built-in-sample');
  await h.until(`!!document.querySelector('.pr-sidebar') && !!document.querySelector('.pr-compare-off')`, 10000);
  await sleep(300);
  const shown = await E(`document.querySelector('.pr-view').innerText.replace(document.querySelector('.markdown-body').innerText, '')`);
  const times = (re) => (shown.match(re) || []).length;
  h.check(
    'an opened draft names each branch once and says Draft once',
    times(/docs\/example/g) === 1 && times(/\bmain\b/g) === 1 && times(/\bDraft\b/g) === 1,
    shown.slice(0, 400),
  );
  h.check(
    'its state is said once, by the pill, whose tip holds our word for it',
    times(/\b(ready|state)\b/gi) === 0 && (await E(`document.querySelector('.pr-state-line .pr-badge').title`)) === 'Ready',
    shown.slice(0, 400),
  );
  // A group drawn as "display: contents" may be left out of what a screen reader gets.
  const group = await E(
    `[...document.querySelectorAll('.pr-view [role="group"][aria-label="Base and compare"]')].map((n) => [getComputedStyle(n).display, /docs\\/example/.test(n.textContent)])`,
  );
  h.check(
    'the branch names are a named group that has its own box',
    group.length === 1 && group[0][0] !== 'contents' && group[0][1],
    JSON.stringify(group),
  );
  for (const [w, hh] of [
    [1440, 900],
    [1100, 720],
    [820, 720],
    [412, 915],
  ]) {
    await h.viewport(w, hh);
    await sleep(300);
    h.check(
      'an opened draft says when it was updated at ' + w + 'x' + hh,
      await E(`!!document.querySelector('.pr-updated').getClientRects().length`),
    );
    if (h.opts.out) await h.shot(`opened-draft-${w}x${hh}-${h.opts.theme || 'dark'}`);
  }
  await h.viewport(1440, 900);
}

async function draftWithUnreadableClone(ctx) {
  const { h, E, srv, blank, go } = ctx;
  // A clone that is configured but cannot be read: nothing can be picked, the
  // pick in the address is still what is compared, and the way back is there.
  const lost = await h.page('Page.addScriptToEvaluateOnNewDocument', {
    source: `{ const real = window.fetch; window.fetch = async (url, options) => {
    const say = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    if (String(url).endsWith('/refs')) return say({ configured: true, clone: false, problem: 'not a repository', refs: [] });
    if (String(url).includes('/compare?')) return say({ problem: 'not a repository' });
    return real(url, options); }; }`,
  });
  await blank();
  await go(srv.base + '#/pr-previews/built-in-sample?base=release%2Fold&compare=topic%2Fnew');
  await h.until(`!!document.querySelector('.pr-compare-off') && !!document.querySelector('.pr-compare-reset')`, 10000);
  const asked = await E(
    `[document.querySelector('.pr-merge').innerText.replace(/\\s+/g, ' '), document.querySelector('.pr-compare-reset').getClientRects().length, !!document.querySelector('.pr-pick')]`,
  );
  h.check(
    'with a clone that cannot be read the sentence names the pick, and the way back is there',
    /merge topic\/new into release\/old/.test(asked[0]) && asked[1] === 1 && !asked[2],
    JSON.stringify(asked),
  );
  await h.page('Page.removeScriptToEvaluateOnNewDocument', { identifier: lost.identifier });
}

async function oneOpenedContainer(ctx, name, id, w, hh) {
  const { h, E, openContainer } = ctx;
  await openContainer(id);
  const at = await E(
    `(() => { const s = document.querySelector('.ctr-scroll').getBoundingClientRect(), r = document.querySelector('.ctr-row.is-selected').getBoundingClientRect(); return { top: r.top - s.top, under: s.bottom - r.bottom, page: document.querySelector('#section-containers .section-body').scrollTop + document.scrollingElement.scrollTop }; })()`,
  );
  h.check(
    'the opened container’s row is in view in the list: ' + name + ' at ' + w + 'x' + hh,
    at.top > -1 && at.under > -1 && at.page === 0,
    JSON.stringify(at),
  );
  const heads = await E(
    `[...document.querySelectorAll('.ctr-group')].map((g) => { const c = (s) => { const r = g.querySelector(s).getBoundingClientRect(); return r.top + r.height / 2; }; return Math.round(c('.ctr-kebab') - c('.ctr-group-toggle')); })`,
  );
  h.check(
    'each group’s menu is on the group’s first line: ' + name + ' at ' + w + 'x' + hh,
    heads.length >= 3 && heads.every((d) => Math.abs(d) <= 3),
    JSON.stringify(heads),
  );
  if (name === 'stopped') {
    const clear = await E(
      `(() => { const r = document.createRange(); r.selectNodeContents(document.querySelector('.ctr-line-end .ctr-line-text')); return r.getBoundingClientRect().left - document.querySelector('.ctr-log-lines').getBoundingClientRect().left; })()`,
    );
    h.check('the note that ends a log stands clear of the box’s edge at ' + w + 'x' + hh, clear >= 8, String(clear));
  }
  if (h.opts.out) await h.shot(`opened-container-${name}-${w}x${hh}-${h.opts.theme || 'dark'}`);
}

async function barSaysRunTime(ctx) {
  const { h, E, openContainer } = ctx;
  await h.viewport(1440, 900);
  await openContainer('a1'.repeat(32));
  const sub = await E(`document.querySelector('.ctr-runhead .gh-pagehead-sub').textContent`);
  h.check('the bar says once how long the container runs', /Up 2h/.test(sub) && !/Started/.test(sub), sub);
}

async function longSubLine(ctx, longId) {
  const { h, E, openContainer } = ctx;
  await h.viewport(1920, 1000);
  await openContainer(longId);
  const part =
    await E(`(() => { const s = document.querySelector('.ctr-runhead .gh-pagehead-sub'), t = document.querySelector('.section-head[data-page="containers"] .section-title');
      return { width: Math.round(s.getBoundingClientRect().width), cut: s.scrollWidth > s.clientWidth, full: s.title === s.textContent, name: t.scrollWidth <= t.clientWidth }; })()`);
  h.check(
    'a long sub-line in the bar is shortened, not dropped, and the name stays whole',
    part.width >= 150 && part.cut && part.full && part.name,
    JSON.stringify(part),
  );
  if (h.opts.out) await h.shot(`opened-container-subline-1920x1000-${h.opts.theme || 'dark'}`);
}

async function barCutsNothing(ctx) {
  const { h, E, openContainer } = ctx;
  await h.viewport(1440, 900);
  await openContainer('a1'.repeat(32));
  // The bar half a pixel short of all it holds: a text over by a fraction
  // is already drawn with an ellipsis, so something quieter must go.
  const bar =
    await E(`(async () => { const head = document.querySelector('.section-head[data-page="containers"]'); const frames = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      head.style.flex = 'none'; head.style.width = '1400px'; await frames();
      head.style.width = 'max-content'; const all = head.getBoundingClientRect().width; head.style.width = (all - 0.5) + 'px'; await frames(); await frames();
      const range = document.createRange();
      const texts = [...head.querySelectorAll('.section-title, .page-kind, .gh-pagehead-sub')].filter((n) => n.getClientRects().length).map((n) => { range.selectNodeContents(n); return { is: n.className, over: +(range.getBoundingClientRect().width - n.getBoundingClientRect().width).toFixed(2) }; });
      head.style.flex = ''; head.style.width = ''; return texts; })()`);
  h.check(
    'nothing in the bar is drawn cut while something quieter still stands',
    bar.length >= 1 && bar.every((t) => t.over <= 0.05),
    JSON.stringify(bar),
  );
}

// A container with long names and many ports, up for three days at `now`.
function longContainer(longId, now) {
  return {
    Id: longId,
    name: 'storefront-recommendation-engine-background-reindexer-1',
    Image: 'registry.invented.example/platform-team/storefront-recommendation-engine:2026.12-rc.14',
    State: 'running',
    Status: 'Up 3 days',
    started: new Date(now - 3 * 86400000).toISOString(),
    restarts: 12,
    project: 'storefront-recommendations-and-search',
    Ports: [3000, 3001, 8080, 8443, 9090, 9091, 50051].map((p) => ({ IP: '0.0.0.0', PrivatePort: p, PublicPort: p + 10000, Type: 'tcp' })),
  };
}

async function openedContainer(ctx) {
  const { h, bin, blank } = ctx;
  // The invented runtime of the Containers checks and one more container with
  // long names and many ports, which sorts low in the list.
  const sockDir = mkdtempSync(path.join(tmpdir(), 'amo-'));
  const fake = new FakeRuntime(path.join(sockDir, 'colima.sock'));
  const longId = '9a'.repeat(32);
  const now = Date.now();
  fake.containers.push(longContainer(longId, now));
  try {
    await fake.start();
    const cfg = h.writeConfig('runtime', {
      version: 1,
      source: { kind: 'demo' },
      containers: { socket: fake.sock },
      bots: [{ id: 'keeper', name: 'Keeper' }],
    });
    const ctr = await h.serve(bin, ['-config', cfg], 0, { DOCKER_HOST: '' });
    const openContainer = async (id) => {
      await blank();
      await h.page('Page.navigate', { url: ctr.base + '#/containers/' + id.slice(0, 12) });
      await h.until(`!!document.querySelector('.ctr-row.is-selected') && document.querySelectorAll('.ctr-line').length >= 2`, 10000);
      for (const write of fake.writers.get(id) || []) {
        for (let i = 1; i <= 60; i++) write(i % 9 ? 1 : 2, 'request ' + i + ' handled in 12 ms');
        write(1, 'a long line: ' + 'key=value-without-any-break-'.repeat(8) + ' end');
      }
      await sleep(900);
    };
    Object.assign(ctx, { openContainer });
    for (const [w, hh] of [
      [1440, 900],
      [1100, 720],
      [412, 915],
    ]) {
      await h.viewport(w, hh);
      for (const [name, id] of [
        ['running', 'a1'.repeat(32)],
        ['stopped', 'b2'.repeat(32)],
        ['long', longId],
        ['last', 'f6'.repeat(32)],
      ]) {
        await oneOpenedContainer(ctx, name, id, w, hh);
      }
    }
    await barSaysRunTime(ctx);
    await longSubLine(ctx, longId);
    await barCutsNothing(ctx);
    await h.stopChild(ctr.child);
  } finally {
    await fake.stop();
    rmSync(sockDir, { recursive: true, force: true });
  }
}

/** What a card of the diagram opens: a job, its result and its view. */
async function theOpenedJobs(ctx) {
  await runningCardSaysHowLong(ctx);
  await draftsFolderSentence(ctx);
  await theJobs(ctx);
  await resultInPlainWords(ctx);
  await commitLines(ctx);
  await longCheckInside(ctx);
  await writtenByHand(ctx);
  await openedJobInView(ctx);
  await orderAtEachWidth(ctx);
  await panelAcrossColumns(ctx);
  await readAgainByTimer(ctx);
  await noDocumentSameOrder(ctx);
  await panelLeavesOut(ctx);
}

/** The answer box, wherever it stands: what it keeps and what it sends. */
async function theAnswers(ctx) {
  await answerHelpers(ctx);
  await typedAnswerKept(ctx);
  await goesOnceAnswered(ctx);
  await answerBoxes(ctx);
  await oneAnswerEverywhere(ctx);
  await wordsKeptWithoutBox(ctx);
  await olderReadingTakesNothing(ctx);
  await orchestratorPageAnswer(ctx);
  await oldAnswersAtStart(ctx);
}

/** The bar over each page, a server that is away and what is said only once. */
async function thePagesAndTheirBar(ctx) {
  await oneBarOverEachPage(ctx);
  await questionBoxRoom(ctx);
  await taskListWraps(ctx);
  await longTitleInBar(ctx);
  await serverAwayDocuments(ctx);
  await unusableAnswer(ctx);
  await causeSaid(ctx);
  await barSaysOnce(ctx);
  await passesSaidOnce(ctx);
  await askingTaskSaysOnce(ctx);
  await priorityAndStateWords(ctx);
  await readEastOfTheTimes(ctx);
}

/** The task files and the reviews read in full, with their notes and badges. */
async function theFilesAndReviews(ctx) {
  await fileReader(ctx);
  await fileLeavesShownSections(ctx);
  await fullerSectionsStay(ctx);
  await aWaitOnItsCard(ctx);
  await aLineThatDiffers(ctx);
  await reviewReader(ctx);
  await partialAndUnchecked(ctx);
  await noteSaidOnce(ctx);
  await verifiedWithNote(ctx);
  await codeNotMarkup(ctx);
  await reviewShots(ctx);
  await unknownBadges(ctx);
  await listBadges(ctx);
}

Harness.main(async (h) => {
  const E = (x) => h.evaluate(x);
  const bin = h.build();
  const srv = await h.serve(bin, ['-example', 'studio', '-no-containers']);
  await h.browser({ ready: false, ignoreLog: (t) => t.includes('ERR_CONNECTION_REFUSED') || t.includes('/api/v3/memory/graph') });
  const ctx = { h, E, bin, srv };
  await pageLoaders(ctx);

  await h.viewport(1440, 900);
  // The way back to the diagram alone: --only return.
  if (h.opts.only === 'return') {
    return wayBackAlone(ctx);
  }
  await fromTheDiagram(ctx);

  await theOpenedJobs(ctx);
  await theAnswers(ctx);
  await thePagesAndTheirBar(ctx);
  await theFilesAndReviews(ctx);
  await h.page('Emulation.setTimezoneOverride', { timezoneId: '' });
  await exampleReviews(ctx);
  await exampleFilesAgree(ctx);
  await failureClassInWords(ctx);
  await cardLinesEven(ctx);
  await orchestratorNamed(ctx);
  await twoColumnsStartLevel(ctx);
  await oneColumnEdges(ctx);
  await keyboardsPlace(ctx);
  await draftNamesBranches(ctx);
  await draftWithUnreadableClone(ctx);
  await openedContainer(ctx);
});
