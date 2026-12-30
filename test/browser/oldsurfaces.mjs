#!/usr/bin/env node
// Headless browser check that the old surfaces are gone and the Agents page is only the work feed, on the
// program's INVENTED demo data (the demo configuration also holds an invented roster of bots: it must
// never be drawn):
//   - nothing reachable shows a board, kanban, cards, the old Activity or Tests panels, the bot counters
//     or the roster of bots, on any page of the left bar or at any old address;
//   - the Slimes mode draws exactly the agents of the Professional canvas, which are the agents of the
//     work feed (/api/v3/pipeline), never a roster from the bots configuration;
//   - a click on a slime's box opens the same task document and worker details as a Professional box;
//   - the slime designs and animations are a library in web/slimes/ (the engine is served), and the
//     page does not link to the old tree or to the catalogue; the old files are not served.
//
//   node test/browser/oldsurfaces.mjs [--out DIR] [--chrome PATH] [--theme light]

import { Harness, sleep } from './lib/harness.mjs';

async function theRosterOfBots(c) {
  const { h, getJSON } = c;
  const snap = await getJSON('/api/snapshot');
  const roster = [...new Set((snap.bots || []).flatMap((b) => [b.name, b.id]).filter((n) => typeof n === 'string' && n.length >= 3))];
  const pipe = await getJSON('/api/v3/pipeline');
  const feedNames = new Set(
    [...(pipe.lanes || []).map((l) => l.name), ...(JSON.stringify(pipe).match(/"(?:job|id)":"[A-Za-z0-9:_-]+"/g) || [])].map((n) =>
      String(n).toLowerCase(),
    ),
  );
  const onlyRoster = roster.filter(
    (n) =>
      !feedNames.has(n.toLowerCase()) &&
      !JSON.stringify(pipe)
        .toLowerCase()
        .includes('"' + n.toLowerCase() + '"'),
  );
  h.check(
    'the demo configuration holds a roster of bots that the work feed does not mention (the thing that must not be drawn)',
    onlyRoster.length >= 4,
    JSON.stringify({ roster: roster.length, onlyRoster: onlyRoster.slice(0, 6) }),
  );
  const mentions = (text) =>
    onlyRoster.filter((n) =>
      new RegExp('(^|[^A-Za-z0-9])' + n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '([^A-Za-z0-9]|$)', 'i').test(text),
    );
  Object.assign(c, { mentions });
}

async function thePagesAndOldAddresses(c) {
  const { h, E, mentions } = c;
  const surface = () =>
    E(`(() => {
    const vis = (n) => n.getClientRects().length > 0 && getComputedStyle(n).visibility !== 'hidden';
    const sel = ['.board', '.board-panel', '.board-col', '.board-card', '.kanban', '.tree-area', '.card-slot', '.card[data-id]', '.helper', '.detail-card', '.dock', '.activity-dock', '.ticker', '.sq-panel', '.suites-chip', '.power-chip', '.counters', '#suites-chip', '#power-chip', '.board-sheet', '.board-obj', '.sys-bubble', '.bot-select'];
    const found = sel.filter((s) => [...document.querySelectorAll(s)].length);
    const tabs = [...document.querySelectorAll('[role="tab"], .seg-btn, .rail-link, button, a')].map((n) => (n.textContent || '').trim()).filter((t) => /^(Board|Kanban|Activity|Tests|Log|Tasks board|Backlog)$/i.test(t));
    const anchors = [...document.querySelectorAll('a[href]')].map((a) => a.getAttribute('href')).filter((u) => /slimes-(archive|catalogue)|catalogue|archive/i.test(u));
    const text = document.body.innerText;
    return { found, tabs, anchors, text: text.slice(0, 20000), section: document.body.dataset.section, rail: [...document.querySelectorAll('.rail-link')].map((a) => a.getAttribute('href')).filter(Boolean) };
  })()`);
  const rail = (await surface()).rail;
  h.check(
    'the left bar has the new pages only (Agents, Memory, Usage, System, no board, no log, no tree)',
    rail.length >= 4 &&
      rail.every((r) => /^#\/(agents|memory|usage|system|containers|pr-previews|prs?|previews)/.test(r)) &&
      rail.includes('#/agents') &&
      rail.includes('#/memory') &&
      rail.includes('#/usage') &&
      rail.includes('#/system'),
    JSON.stringify(rail),
  );
  const places = [
    ...new Set([
      ...rail,
      '#/bots',
      '#/board',
      '#/tests',
      '#/activity',
      '#/log',
      '#/tree',
      '#/detail',
      '#/slimes-archive',
      '#/slimes',
      '#/workers',
      '#/pipeline',
      '#/tasks',
    ]),
  ];
  const results = {};
  for (const p of places) {
    await E(`location.hash = ${JSON.stringify(p)}`);
    await sleep(900);
    results[p] = await surface();
  }
  const bad = Object.entries(results).filter(([, r]) => r.found.length || r.tabs.length || r.anchors.length || mentions(r.text).length);
  h.check(
    'no page and no old address shows a board, kanban, cards, the Activity or Tests panels, the bot counters, a link to the old tree or the catalogue, or a bot of the old roster',
    bad.length === 0,
    JSON.stringify(bad.map(([p, r]) => ({ p, found: r.found, tabs: r.tabs, anchors: r.anchors, roster: mentions(r.text) }))),
  );
  h.check(
    'the old addresses lead to the new pages (not found falls back to Agents)',
    ['#/bots', '#/board', '#/tests', '#/activity', '#/log', '#/tree', '#/slimes-archive'].every((p) =>
      ['agents'].includes(results[p].section),
    ),
    JSON.stringify(Object.fromEntries(Object.entries(results).map(([p, r]) => [p, r.section]))),
  );
}

async function theTopBar(c) {
  const { h, E } = c;
  h.check(
    'the top bar has no counters, no tests chip and no power chip',
    await E(
      `!document.querySelector('.counters, #suites-chip, #power-chip') && !/\\d+ (working|idle|helpers?)/.test(document.getElementById('topbar').innerText)`,
    ),
  );
}

async function theRequests(c) {
  const { h, requests } = c;
  const oldReq = requests.filter((u) =>
    /\/api\/(board|suites|activity)|\/app\/(board|suites|activity|agent-feed)|\/slimes\/view\//.test(u),
  );
  h.check(
    'the page never asks for the old board, test queue, activity log or slime tree',
    oldReq.length === 0,
    JSON.stringify(oldReq.slice(0, 5)),
  );
}

async function theServedFiles(c) {
  const { h, get } = c;
  const lib = await Promise.all(
    [
      '/slimes/engine/mascot-art.js',
      '/slimes/engine/mascot-pack.js',
      '/slimes/engine/mascot-markup.js',
      '/slimes/engine/mascot-motion.js',
      '/slimes/engine/mascot-pointer.js',
      '/slimes/engine/mascot-jump.js',
      '/slimes/engine/mascot-click.js',
      '/slimes/engine/mascot-drink.js',
      '/slimes/engine/mascots.js',
      '/slimes/engine/mascots.css',
      '/slimes/engine/pictures.js',
      '/slimes/engine/outfit-pack.js',
      '/slimes/engine/outfit-dress.js',
      '/slimes/engine/outfit-props.js',
      '/slimes/engine/outfit-play.js',
      '/slimes/engine/outfits.js',
      '/slimes/catalogue/index.js',
    ].map(async (p) => [p, (await get(p)).status]),
  );
  h.check(
    'the slime engine and the catalogue are still served (the library)',
    lib.every(([, s]) => s === 200),
    JSON.stringify(lib),
  );
  const gone = await Promise.all(
    [
      '/slimes/view/index.js',
      '/slimes/view/tree.js',
      '/slimes/view/archive.js',
      '/app/board.js',
      '/app/board.css',
      '/app/activity.js',
      '/app/suites.js',
      '/app/agent-feed.js',
    ].map(async (p) => [p, (await get(p)).status]),
  );
  h.check(
    'the old tree, board, Activity and Tests files are not served',
    gone.every(([, s]) => s !== 200),
    JSON.stringify(gone),
  );
}

async function thePagesOwnHtml(c) {
  const { h, E } = c;
  const html = await E(`fetch('/').then((r) => r.text())`);
  // What the page itself loads and names (its links, scripts, ids and classes), not the data the program puts into it.
  const named = [...html.matchAll(/<(?:link|script|a|button|ul|li|div|span|nav|main|header)\b[^>]*>/g)]
    .map((m) => m[0])
    .filter((t) => !/application\/json|am-boot/.test(t))
    .join('\n');
  h.check(
    "the page's own html loads and names nothing of the old board, tree, Activity or Tests",
    !/(?<!clip)board|suites|activity|slimes\/view|agent-feed|counters/i.test(named),
    (named.match(/.{20}((?<!clip)board|suites|activity|slimes\/view|agent-feed|counters).{20}/i) || [''])[0],
  );
}

async function theSlimesOfTheWorkFeed(c) {
  const { h, E, canvasReady, click, mentions } = c;
  await E(`location.hash = '#/agents'`);
  h.check('back on the Agents canvas', await h.until(canvasReady, 15000));
  const feedAgents = await E(`(async () => {
    const p = await fetch('/api/v3/pipeline').then((r) => r.json());
    const lanes = (p.lanes || []).map((l) => l.name);
    return { lanes, text: JSON.stringify(p) };
  })()`);
  const proIds = await E(`[...document.querySelectorAll('.ag-box')].map((b) => b.dataset.id).sort()`);
  await click('slimes');
  h.check(
    'Slimes mode is on',
    await h.until(
      `document.querySelector('.ag-cv').dataset.skin === 'slimes' && document.querySelectorAll('.ag-box .mascot').length >= 10`,
      8000,
    ),
  );
  await sleep(500);
  const slIds = await E(`[...document.querySelectorAll('.ag-box')].map((b) => b.dataset.id).sort()`);
  // The canvas reads a slime on a hidden copy beside it, taken away when the reading is done: the count is
  // taken in a moment without one, so a copy left behind, or a slime drawn twice, is one slime too many.
  await h.until(
    `(() => {
    window.__slimeCount = document.querySelectorAll('.ag-box .sl-body .mascot').length;
    return !document.querySelector('.ag-box [data-bench]');
  })()`,
    8000,
  );
  const slimeCount = await E('window.__slimeCount');
  h.check(
    'the Slimes mode draws exactly the agents of the professional canvas',
    JSON.stringify(slIds) === JSON.stringify(proIds) && slIds.length > 10 && slimeCount === slIds.length,
    JSON.stringify({ pro: proIds.length, slimes: slIds.length, slimeCount }),
  );
  const kinds = slIds.map((id) => id.split(':')[0]);
  const lanesDrawn = slIds.filter((id) => id.startsWith('c:')).map((id) => id.slice(2));
  h.check(
    '...an Orchestrator, one coordinator for each lane of the work feed and one worker for each job of it',
    kinds.includes('orchestrator') &&
      JSON.stringify(lanesDrawn.sort()) === JSON.stringify(feedAgents.lanes.filter((n) => n !== 'Orchestrator').sort()) &&
      slIds.filter((id) => id.startsWith('w:')).every((id) => feedAgents.text.includes('"' + id.slice(2) + '"')),
    JSON.stringify({ lanesDrawn, lanes: feedAgents.lanes }),
  );
  const slText = await E(
    `document.querySelector('.ag-cv').innerText + ' ' + [...document.querySelectorAll('.ag-box')].map((b) => b.getAttribute('aria-label') || '').join(' ')`,
  );
  h.check('no bot of the configured roster is drawn in the Slimes mode', mentions(slText).length === 0, JSON.stringify(mentions(slText)));
  Object.assign(c, { slIds });
}

async function theSlimeSkin(c) {
  const { h, E, get } = c;
  // The slimes do not read the configuration's bots at all: the skin gets nothing but the agent.
  const src = (await get('/v3/slime-skin.js')).status === 200 ? await E(`fetch('/v3/slime-skin.js').then((r) => r.text())`) : '';
  h.check(
    "the slime skin never reads the snapshot's bots",
    src.length > 1000 && !/snapshot|\.bots\b|bots\)/.test(src.replace(/\/\/.*$/gm, '')),
  );
}

async function theDocumentsContent(c, id, a) {
  const { h, mentions } = c;
  if (id.startsWith('w:')) {
    h.check(
      `${id}: a worker's document shows its job, its task document and its details`,
      /J-\d+/.test(a.doc.text) && /T-\d+/.test(a.doc.text) && a.doc.md,
      a.doc.text.slice(0, 200),
    );
  }
  h.check(
    `${id}: the document shows no board, card or roster either`,
    mentions(a.doc.text).length === 0 && !/\bkanban\b|\bboard\b/i.test(a.doc.text.replace(/dashboard/gi, '')),
    a.doc.text.slice(0, 160),
  );
}

async function aClickedBox(c, id, open) {
  const { h } = c;
  const a = await open(id, 'slimes');
  await h.key('Escape');
  const b = await open(id, 'professional');
  h.check(
    `${id}: in Professional a box opens the details drawer, on the canvas, with a link to the document`,
    !!b.drawer && b.drawer.shown && b.drawer.hash === '#/agents' && /Open document/.test(b.drawer.link) && b.drawer.href === a.doc.hash,
    JSON.stringify(b.drawer),
  );
  h.check(
    `${id}: a slime and a box (through its drawer) open the same address`,
    a.ok && b.ok && a.doc.hash === b.doc.hash,
    a.doc.hash + ' / ' + b.doc.hash,
  );
  h.check(
    `${id}: ...the same document (title, text, worker details)`,
    a.doc.head === b.doc.head && a.doc.text === b.doc.text && a.doc.blocks === b.doc.blocks && a.doc.text.length > 80,
    JSON.stringify({ a: a.doc.text.slice(0, 120), b: b.doc.text.slice(0, 120) }),
  );
  await theDocumentsContent(c, id, a);
  await h.key('Escape');
  await sleep(300);
}

async function theClickedBoxes(c) {
  const { h, E, canvasReady, click, slIds } = c;
  // Clicking a slime's box (beside the slime, which has its own reaction) opens the same document as a Professional box.
  const open = async (id, mode) => {
    await E(`location.hash = '#/agents'`);
    await h.until(canvasReady, 10000);
    if ((await E(`document.querySelector('.ag-cv').dataset.skin`)) !== mode) await click(mode);
    await h.until(`document.querySelector('.ag-cv').dataset.skin === '${mode}'`, 5000);
    await sleep(300);
    await E(`document.querySelector('.ag-box[data-id="${id}"]').scrollIntoView({ block: 'center' })`);
    const [x, y] = await E(
      `(() => { const b = document.querySelector('.ag-box[data-id="${id}"]'); const t = ${mode === 'slimes'} ? b.querySelector('.sl-text') : b.querySelector('.ag-name, .ag-top') || b; const r = t.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height * 0.55]; })()`,
    );
    await h.click(x, y);
    // A Professional box opens the details drawer (the canvas stays); the document is one link further.
    // A slime's box opens the document directly.
    let drawer = /** @type {{ shown: boolean, hash: string, link: string, href: string } | null} */ (null);
    if (mode === 'professional') {
      const shown = await h.until(
        `!document.querySelector('.ag-drawer').hidden && !!document.querySelector('.ag-drawer .ag-dr-doc')`,
        8000,
      );
      drawer = {
        shown,
        hash: await E(`location.hash`),
        link: await E(`(document.querySelector('.ag-drawer .ag-dr-doc') || {}).textContent || ''`),
        href: await E(`(document.querySelector('.ag-drawer .ag-dr-doc') || {}).getAttribute?.('href') || ''`),
      };
      if (shown) await E(`document.querySelector('.ag-drawer .ag-dr-doc').click()`);
    }
    const ok = await h.until(
      `location.hash.startsWith('#/agents/') && !!document.querySelector('.ag-doc') && !document.querySelector('.ag-doc').hidden && document.querySelector('.ag-doc').innerText.length > 80`,
      12000,
    );
    await sleep(600);
    const doc = await E(
      `(() => { const d = document.querySelector('.ag-doc'); const ago = (s) => s.replace(/\\b\\d+\\s?(s|m|min|h|d)\\b( ago)?/g, '#').replace(/\\d{1,2}:\\d\\d(:\\d\\d)?/g, '#'); return { hash: location.hash, head: (d.querySelector('h1, h2, .dc-title') || {}).textContent || '', text: ago(d.innerText.replace(/\\s+/g, ' ')), md: !!d.querySelector('.dc-md'), blocks: d.querySelectorAll('section, .dc-card, .dc-block').length }; })()`,
    );
    return { ok, doc, drawer };
  };
  const workers = slIds.filter((id) => id.startsWith('w:')).slice(0, 2);
  const coordinator = slIds.find((id) => id.startsWith('c:'));
  const targets = [...workers, coordinator, 'orchestrator'].filter(Boolean);
  h.check('there is a worker, a coordinator and the Orchestrator to click', targets.length >= 3, JSON.stringify(targets));
  for (const id of targets) {
    await aClickedBox(c, id, open);
  }
}

async function theRequestsAndConsole(c) {
  const { h, srv, requests } = c;
  const foreign = requests.filter((u) => !u.startsWith(srv.base) && !u.startsWith('data:') && !u.startsWith('blob:'));
  h.check('no request to any host but the app', foreign.length === 0, JSON.stringify(foreign.slice(0, 5)));
  h.check('no console error', h.problems.length === 0, JSON.stringify(h.problems.slice(0, 5)));
}

Harness.main(async (h) => {
  const E = (x) => h.evaluate(x);
  const bin = h.build();
  const requests = [];
  const srv = await h.serve(bin, ['-example', 'studio', '-no-containers']);
  await h.browser({
    ready: false,
    onMessage: (m) => {
      if (m.method === 'Network.requestWillBeSent') requests.push(m.params.request.url);
    },
    ignoreLog: (t) =>
      t.includes('ERR_CONNECTION_REFUSED') || t.includes('/api/stacks') || t.includes('/api/v3/memory/graph') || t.includes('404'),
  });
  await h.page('Network.enable');
  await h.page('Page.addScriptToEvaluateOnNewDocument', {
    source: `try { localStorage.removeItem('agent-monitor.agents.mode'); localStorage.setItem('agent-monitor.look', '"professional"'); } catch (e) {}`,
  });
  await h.viewport(1512, 982);
  const settled = `!document.documentElement.hasAttribute('data-veil')`;
  const canvasReady = `${settled} && document.body.dataset.section === 'agents' && document.querySelectorAll('.ag-box').length > 3`;
  const click = (mode) =>
    E(
      `(localStorage.setItem('agent-monitor.look', '"${mode}"'), window.dispatchEvent(new StorageEvent('storage', { key: 'agent-monitor.look' })))`,
    );
  const get = (path) =>
    E(
      `fetch(${JSON.stringify(path)}).then(async (r) => ({ status: r.status, type: r.headers.get('content-type') || '', text: (await r.text()).slice(0, 400) }))`,
    );
  const getJSON = (path) => E(`fetch(${JSON.stringify(path)}).then((r) => r.json())`);

  const c = { h, E, srv, requests, canvasReady, click, get, getJSON };
  await h.page('Page.navigate', { url: srv.base });
  h.check('the page opens on the Agents canvas', await h.until(canvasReady, 25000));
  await sleep(600);

  await theRosterOfBots(c);

  await thePagesAndOldAddresses(c);
  await theTopBar(c);

  await theRequests(c);

  await theServedFiles(c);
  await thePagesOwnHtml(c);

  await theSlimesOfTheWorkFeed(c);

  await theSlimeSkin(c);

  await theClickedBoxes(c);

  await theRequestsAndConsole(c);
});
