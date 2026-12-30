#!/usr/bin/env node
// Headless browser check: with scroll bars that take room, the colours of
// every page and opened page go through to the window's edge, dark and light.
// (The other checks run with scroll bars that take no room.)
//
//   node test/browser/edges.mjs [--out DIR] [--chrome PATH]
//
// Needs Node 22+ and Chrome.

import http from 'node:http';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Harness, sleep, setAppearance } from './lib/harness.mjs';

// A container runtime with a long list of invented containers, on a socket.
function runtime(sock) {
  const list = Array.from({ length: 40 }, (_, i) => ({
    Id: String(i).padStart(2, '0').repeat(32),
    Names: ['/sample-' + i],
    Image: 'example/sample',
    ImageID: 'sha256:' + i,
    State: 'exited',
    Status: 'Exited (0) 2 hours ago',
    Created: 1700000000,
    Ports: [],
    Labels: {},
  }));
  const server = http.createServer((req, res) => {
    const found = /** @type {string} */ (req.url).startsWith('/containers/json');
    res.writeHead(found || req.url === '/_ping' ? 200 : 404, { 'Content-Type': 'application/json' });
    res.end(found ? JSON.stringify(list) : '{}');
  });
  return new Promise((done) => server.listen(sock, () => done(server)));
}

// In the page: for the picture's rows, the places where a scroller's bar
// stands and the colour there is not that of the page 30 px further in. The
// bar's thumb is made transparent first, so only what lies under it is seen.
const strips = (png) => `(async () => {
  const bytes = Uint8Array.from(atob('${png}'), (c) => c.charCodeAt(0));
  const img = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
  const c = new OffscreenCanvas(img.width, img.height).getContext('2d');
  c.drawImage(img, 0, 0);
  const scale = img.width / innerWidth; // the picture's pixels per page pixel
  const at = (x, y) => [...c.getImageData(Math.floor(x * scale), Math.floor(y * scale), 1, 1).data].slice(0, 3).join(',');
  // The scrollers at the window's right edge whose bar takes room.
  const bars = [...document.querySelectorAll('.section.is-current *')]
    .filter((s) => s.scrollHeight > s.clientHeight && s.offsetWidth - s.clientWidth > 4 && /auto|scroll/.test(getComputedStyle(s).overflowY) && s.getBoundingClientRect().right >= innerWidth - 2);
  const bad = [];
  for (const s of bars) {
    const r = s.getBoundingClientRect();
    // Every row near the head line, where a line may stop short of the edge.
    for (let y = Math.ceil(r.top); y < Math.min(r.bottom, innerHeight) - 3; y += y < r.top + 120 ? 1 : 6) {
      const edge = at(innerWidth - 3, y), inner = at(Math.floor(r.left + s.clientWidth) - 3, y);
      if (edge !== inner) bad.push([y, edge, inner]);
    }
  }
  const within = [...document.querySelectorAll('.section.is-current *')].filter((s) => s.scrollHeight > s.clientHeight && s.offsetWidth - s.clientWidth > 4 && /auto|scroll/.test(getComputedStyle(s).overflowY)).length;
  return { bars: bars.length, within, bad: bad.slice(0, 4), count: bad.length };
})()`;

/**
 * The Filters pane of Memory scrolls, and its scroll bar takes no room from the
 * ends of its lines.
 */
async function filtersPane(h, page, theme, width) {
  if (page !== 'memory' || width !== 1440) return;
  const pane = await h.evaluate(
    `(() => { const b = document.querySelector('.mem-f-body'); return b && [b.scrollHeight > b.clientHeight, b.offsetWidth - b.clientWidth]; })()`,
  );
  const fine = !!pane && pane[0] && pane[1] === 0;
  h.check(`memory, ${theme}: the Filters pane scrolls with no bar that takes room`, fine, JSON.stringify(pane));
}

// The widths and themes each page is looked at in.
const SIZES = [
  [1100, 'dark'],
  [1100, 'light'],
  [1440, 'dark'],
  [1440, 'light'],
];

// Fourteen invented drafts, each with a description long enough to scroll.
function writeDrafts(drafts) {
  for (let i = 0; i < 14; i++) {
    const dir = path.join(drafts, 'change-' + i);
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      path.join(dir, 'draft.json'),
      JSON.stringify({
        format: 'pr-draft/1',
        title: 'An invented change ' + i,
        repo: 'example/sample',
        base: 'main',
        head: 'docs/change-' + i,
        commit: 'abc1234def5678abc1234def5678abc1234def56',
        state: 'ready',
        created: new Date().toISOString().replace(/\.\d+Z$/, 'Z'),
      }),
    );
    writeFileSync(path.join(dir, 'body.md'), 'An invented paragraph.\n\n'.repeat(30));
    writeFileSync(path.join(dir, 'diff.patch'), 'diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-one\n+two\n');
  }
}

/** One page: its scroll bar stands on the page's own colour. */
async function colourGoesToTheEdge(h, p, theme, width) {
  const E = (x) => h.evaluate(x);
  await E(`location.hash = '#/${p}'`);
  await sleep(900);
  await E(
    `(() => { if (!document.getElementById('no-thumb')) { const s = new CSSStyleSheet(); s.replaceSync('* { scrollbar-color: transparent transparent !important; }'); document.adoptedStyleSheets = [...document.adoptedStyleSheets, s]; document.documentElement.append(Object.assign(document.createElement('i'), { id: 'no-thumb', hidden: true })); } })()`,
  );
  await sleep(100);
  const shot = await h.page('Page.captureScreenshot', { format: 'png' });
  const got = await E(strips(shot.data));
  console.log(p + ' ' + theme + ' ' + width + ': scroll bars looked at ' + got.bars);
  // The Containers list scrolls inside its box, not at the window's edge:
  // no strip can stand beside it, only its bar is looked for.
  if (p === 'containers')
    h.check(`${p}, ${theme}, ${width}: the list has a scroll bar inside the page`, got.within > 0, JSON.stringify(got));
  else
    h.check(
      `${p}, ${theme}, ${width}: has a scroll bar, with no strip of another colour beside it`,
      got.bars > 0 && got.count === 0,
      JSON.stringify(got),
    );
  await h.shot('edges-' + p.replace(/[^\w-]+/g, '-') + '-' + theme + '-' + width);
  await filtersPane(h, p, theme, width);
}

/**
 * Every check here needs a browser whose scroll bars take room: with bars laid
 * over the page there is no strip to look at, and the Filters pane would pass
 * whatever its bar is.
 */
async function barsTakeRoom(h) {
  const width = await h.evaluate(
    `(() => { const box = document.createElement('div'); box.style.width = box.style.height = '100px'; box.style.overflowY = 'scroll'; document.body.append(box); const taken = box.offsetWidth - box.clientWidth; box.remove(); return taken; })()`,
  );
  h.check('the scroll bars of this browser take room', width > 4, 'a bar takes ' + width + ' px');
}

/** Every page of both programs, at each width and theme. */
async function everyPage(h, base, other) {
  const note = (await (await fetch(base + 'api/v3/memory/graph')).json()).nodes[0].id;
  const servers = [
    [
      base,
      [
        'agents/task/T-41',
        'agents/coordinator/North',
        'agents/orchestrator',
        'usage',
        'system',
        'memory',
        'memory/' + encodeURIComponent(note),
      ],
    ],
    [other, ['containers', 'pr-previews', 'pr-previews/change-0']],
  ];
  for (const [width, theme] of SIZES) {
    await h.viewport(width, 500);
    for (const [at, pages] of servers) {
      await h.load(at);
      await h.evaluate(setAppearance(theme));
      for (const p of pages) await colourGoesToTheEdge(h, p, theme, width);
    }
  }
}

Harness.main(async (h) => {
  const bin = h.build();
  const { base } = await h.serve(bin, ['-example', 'studio', '-no-containers']);
  // A second program with the pages the example has nothing for.
  const drafts = path.join(h.work, 'drafts');
  writeDrafts(drafts);
  let socks, fake;
  try {
    socks = mkdtempSync(path.join(os.tmpdir(), 'edges-'));
    fake = await runtime(path.join(socks, 'colima.sock'));
    const config = h.writeConfig('edges', {
      version: 1,
      source: { kind: 'demo' },
      bots: [{ id: 'a', name: 'A' }],
      prDrafts: { dir: drafts },
      containers: { socket: path.join(socks, 'colima.sock') },
    });
    const { base: other } = await h.serve(bin, ['-config', config], 0, { DOCKER_HOST: '' });
    await h.browser({ ready: false, scrollbars: true, ignoreLog: (t) => t.includes('/api/v3/') });
    await h.load(base);
    await barsTakeRoom(h);
    await everyPage(h, base, other);
  } finally {
    fake?.close();
    if (socks) rmSync(socks, { recursive: true, force: true });
  }
});
