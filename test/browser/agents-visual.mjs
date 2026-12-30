#!/usr/bin/env node
// Headless browser check of the visual Agents canvas on the program's INVENTED
// demo data: a glyph, a state ring and a model chip on every box, progress as a
// thin bar, a coordinator's projects, task bar and worker avatars, constant
// card detail across zoom levels (every card keeps its full look; no box
// changes size), the lines that explain themselves (a key
// chip on the vault request, a flag chip on the order, their hover sentences,
// also on the line itself), the document
// error card with Retry and the Raw toggle only when there are words, the
// cards of a missing, silent or empty feed, the top bar on a document page, no
// console error, no request to any host but the app. Dark and light.
//
//   node test/browser/agents-visual.mjs [--out DIR] [--chrome PATH] [--theme light]
//
// With --out it also writes the screenshots (the canvas at 1512x982 and
// 2560x1440 in dimmed dark and light, a hover, the zoom levels, a
// job document, the error card, the empty and missing feed, the Slimes mode).
// Needs Node 22+ and Chrome.

import { Harness, sleep, setAppearance } from './lib/harness.mjs';
import { checkCards } from './lib/card-check.mjs';
import { checkLines } from './lib/lines-check.mjs';
import { checkLeftLine } from './lib/left-line-check.mjs';
import { checkProEdges, checkQuietTop } from './lib/pro-edges-check.mjs';
import { checkFarNames } from './lib/far-names-check.mjs';
import { checkStillView } from './lib/still-view-check.mjs';
import { checkSpareRoom } from './lib/spare-room-check.mjs';
import { checkWholeTitles } from './lib/whole-titles-check.mjs';

/** A document the mode breaks: [code, body] for this path, or null. */
function brokenDocument(mode, path) {
  if (mode === 'job502' && path.startsWith('/api/v3/job/'))
    return [502, { error: 'agent-sys answered badly: the step could not be read: no "schema" field', source: 'live' }];
  if (mode === 'task404' && path.startsWith('/api/v3/task/')) return [404, { error: 'task T-41 not found', source: 'live' }];
  return null;
}

/** The feed of agents the mode puts in place of the server's, or null. */
function otherFeed({ mode, smallTeam }, path) {
  if (mode === 'p503' && path === '/api/v3/pipeline')
    return [503, { error: 'agent-sys is not configured: set work.asys.bin', source: 'off' }];
  if (mode === 'p502' && path === '/api/v3/pipeline') return [502, { error: 'agent-sys timed out after 15s', source: 'live' }];
  if (mode === 'pempty' && path === '/api/v3/pipeline')
    return [200, { schema: 1, source: 'live', fresh_s: 0, counts: {}, lanes: [], edges: [] }];
  if (mode === 'small' && path === '/api/v3/pipeline' && smallTeam) return [200, smallTeam];
  return null;
}

/** The data as after the vault request is answered, or null. */
function answeredVault({ mode, work }, path) {
  // As after a request is answered: the line it had is not in the data any more.
  if (mode === 'novault' && path === '/api/work') return [200, { ...work, vault: { ...work.vault, pending: [] } }];
  if (mode === 'novault' && path === '/api/stream') return [503, {}];
  return null;
}

/** The invented pipeline and work of the two lines of one card, or null. */
function inventedLines({ mode, lines }, path) {
  if (mode === 'lines' && path === '/api/v3/pipeline') return [200, /** @type {NonNullable<typeof lines>} */ (lines).pipeline];
  if (mode === 'lines' && path === '/api/work') return [200, /** @type {NonNullable<typeof lines>} */ (lines).work];
  if (mode === 'lines' && path === '/api/stream') return [503, {}]; // the stream would push the demo's own feed over it
  return null;
}

/** Notes every request and answers the paused ones: with the server's answer, or the one the mode puts in its place. */
function hook(ctx, msg) {
  const { h, requests, mode } = ctx;
  if (msg.method === 'Network.requestWillBeSent') requests.push(msg.params.request.url);
  if (msg.method !== 'Fetch.requestPaused') return;
  const { requestId, request } = msg.params;
  const path = new URL(request.url).pathname;
  const fake = brokenDocument(mode, path) || otherFeed(ctx, path) || answeredVault(ctx, path) || inventedLines(ctx, path);
  if (fake) {
    h.page('Fetch.fulfillRequest', {
      requestId,
      responseCode: fake[0],
      responseHeaders: [
        { name: 'Content-Type', value: 'application/json' },
        { name: 'Cache-Control', value: 'no-store' },
      ],
      body: Buffer.from(JSON.stringify(fake[1])).toString('base64'),
    }).catch(() => {});
  } else {
    h.page('Fetch.continueRequest', { requestId }).catch(() => {});
  }
}

async function makeSmallTeam(ctx) {
  const { pipeline } = ctx;
  const lanes = pipeline.lanes.filter((l) => l.kind !== 'orchestrator');
  const keep = new Set([...new Set(lanes.filter((l) => l.tasks.some((t) => t.needs_owner)).concat(lanes))].slice(0, 6));
  let budget = 2;
  const lanesOut = pipeline.lanes
    .filter((l) => l.kind === 'orchestrator' || keep.has(l))
    .map((l) => ({
      ...l,
      // only two running jobs in all (a finished one would stay as a faded box)
      tasks: l.tasks.map((t) => ({
        ...t,
        steps: (t.steps || []).filter((s) => s.status === 'running' && l.kind !== 'orchestrator' && budget-- > 0),
      })),
    }));
  // the demo has fewer than six coordinators: add quiet ones with no tasks
  for (const extra of ['East', 'West', 'South']) {
    if (lanesOut.filter((l) => l.kind !== 'orchestrator').length >= 6) break;
    lanesOut.push({ ...lanes[0], name: extra, tasks: [] });
  }
  ctx.smallTeam = { ...pipeline, lanes: lanesOut };
}

async function openBrowser(ctx) {
  const { h } = ctx;
  await h.browser({
    ready: false,
    onMessage: (msg) => hook(ctx, msg),
    // the intercepted answers are failures on purpose
    ignoreLog: (t) =>
      t.includes('/api/v3/memory/graph') ||
      t.includes('/api/v3/') ||
      t.includes('status of 50') ||
      t.includes('status of 404') ||
      t.includes('ERR_CONNECTION_REFUSED'),
  });
  await h.page('Network.enable');
  await h.page('Fetch.enable', { patterns: [{ urlPattern: '*/api/v3/*' }, { urlPattern: '*/api/work' }, { urlPattern: '*/api/stream' }] });
  const theme = h.opts.theme === 'light' ? 'light' : 'dark';
  await h.page('Page.addScriptToEvaluateOnNewDocument', {
    source: `try { if (!sessionStorage.getItem('av-init')) { sessionStorage.setItem('av-init', '1'); localStorage.removeItem('agent-monitor.agents.mode'); localStorage.setItem('agent-monitor.look', '"professional"'); localStorage.removeItem('agent-monitor.agents.view3'); } localStorage.setItem('agent-monitor.slimes.system', 'false'); } catch (e) {}`,
  });
  await h.viewport(1512, 982);
  Object.assign(ctx, { theme });
}

async function pageHelpers(ctx) {
  const { h, E, srv, theme } = ctx;
  const settled = `!document.documentElement.hasAttribute('data-veil')`;
  const canvasReady = `${settled} && document.body.dataset.section === 'agents' && document.querySelectorAll('.ag-box').length > 3`;
  const open = async (hash, m = 'pass') => {
    ctx.mode = m;
    await h.page('Page.navigate', { url: 'about:blank' });
    await sleep(250);
    await h.page('Page.navigate', { url: srv.base + hash });
    await sleep(400);
    await E(setAppearance(theme));
  };
  const fit = async () => {
    await E(`document.querySelector('.ag-btn[aria-label^="Fit"]').click()`);
    await sleep(550);
  };
  const zoomClick = async (which, n) => {
    for (let i = 0; i < n; i++) {
      await E(`document.querySelector('.ag-btn[aria-label^="${which}"]').click()`);
      await sleep(380);
    }
  };
  const centreOf = (sel) =>
    E(
      `(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`,
    );
  const tipText = () => E(`(() => { const t = document.querySelector('.ag-tip'); return t && !t.hidden ? t.innerText : ''; })()`);
  Object.assign(ctx, { canvasReady, open, fit, zoomClick, centreOf, tipText });
}

async function opensOnCanvas(ctx) {
  const { h, E, canvasReady, open } = ctx;
  await open('');
  h.check(
    'the page opens on the Agents canvas',
    await h.until(canvasReady, 25000),
    JSON.stringify(await E(`[document.body.dataset.section, document.querySelectorAll('.ag-box').length]`)),
  );
  await sleep(700);
}

async function cardsSayTheirState(ctx) {
  const { h, E } = ctx;
  const vis = await E(`(() => {
    const boxes = [...document.querySelectorAll('.ag-box')];
    const w = boxes.filter((b) => b.dataset.type === 'worker');
    const ico = (b) => b.querySelector('.pr-head .pr-ico');
    const kindIcons = {};
    const kindOf = (b) => b.querySelector('.ag-open').getAttribute('aria-label').split(', ')[1];
    for (const b of w) { const k = kindOf(b); (kindIcons[k] = kindIcons[k] || new Set()).add(ico(b).querySelector('svg').innerHTML); }
    return {
      all: boxes.length,
      glyphs: boxes.every((b) => ico(b) && ico(b).querySelector('svg.v3i')),
      roles: boxes.every((b) => b.querySelector('.pr-head .ag-name')) && w.every((b) => !ico(b).title),
      kinds: w.every((b) => !!kindOf(b)) && Object.values(kindIcons).every((s) => s.size === 1),
      rings: boxes.every((b) => (b.querySelector('.pr-status .pr-dot svg') || document.querySelector('.ag-turns .pr-turn[data-of="' + b.dataset.id + '"] svg')) && b.querySelector('.pr-status').textContent.trim().length > 0),
      glyphShapes: new Set(w.map((b) => ico(b).querySelector('svg').innerHTML)).size,
      noModelChip: boxes.every((b) => !b.querySelector('.ag-model') && !b.querySelector('.pr-fact')),
      noModelLines: boxes.every((b) => !b.querySelector('.ag-meta')),
      inBox: boxes.every((b) => { const t = b.querySelector('.ag-task'); return t.scrollHeight <= t.clientHeight + 2; }),
      bars: boxes.filter((b) => b.querySelector('.ag-bar')).length,
      barWidths: [...document.querySelectorAll('.ag-bar i')].every((i) => /%$/.test(i.style.width)),
      stateWord: w.filter((b) => b.dataset.state === 'running').every((b) => b.querySelector('.pr-status').textContent.trim() === 'Running')
    };
  })()`);
  h.check(
    'every card has a role header with an icon, and a status dot with its state word',
    vis.glyphs && vis.rings && vis.roles,
    JSON.stringify(vis),
  );
  h.check(
    'a worker’s icon is its kind (one icon per kind), and the kinds look different (at least 5 shapes)',
    vis.kinds && vis.glyphShapes >= 5,
    JSON.stringify([vis.kinds, vis.glyphShapes]),
  );
  h.check(
    'a Professional card carries no model chip and no worker count (the hover and the drawer have them), and no line of model text',
    vis.noModelChip && vis.noModelLines,
    JSON.stringify([vis.noModelChip, vis.noModelLines]),
  );
  h.check('the task title is whole in its box, and the state is said in words for readers', vis.inBox && vis.stateWord);
  h.check('progress is a thin bar (done means met, or tokens used)', vis.bars >= 10 && vis.barWidths, String(vis.bars));
}

async function coordinatorAndLinks(ctx) {
  const { h, E, work, runningJobs } = ctx;
  const coord = await E(`(() => {
    const b = document.querySelector('.ag-box[data-id="c:North"]');
    const av = b.querySelectorAll('.ag-av').length;
    return { dots: b.querySelectorAll('.ag-dots-proj i').length, segs: [...b.querySelectorAll('.ag-stack i')].map((i) => i.dataset.s), av, avTitle: b.querySelector('.ag-avatars').title, stackTitle: b.querySelector('.ag-stack').title };
  })()`);
  const northRunning = runningJobs.filter((j) => j.lane === 'North').length;
  h.check(
    'a coordinator shows its projects as dots, its open tasks as a stacked bar by state and its workers as avatars',
    coord.dots === 2 &&
      coord.segs.length >= 3 &&
      coord.av === Math.min(5, northRunning) &&
      coord.segs.includes('needs_owner') &&
      /needs? you|need you/.test(coord.stackTitle),
    JSON.stringify(coord),
  );
  const needs = await E(`[...document.querySelectorAll('.ag-need')].length`);
  h.check('the demo is calm: the needs-you badge on one agent at most (the owner’s violet is rare)', needs <= 1, String(needs));
  const links = await E(`[...document.querySelectorAll('.ag-link')].map((p) => p.dataset.type)`);
  h.check(
    'the demo has one order and one vault request',
    links.filter((t) => t === 'order').length === 1 &&
      links.filter((t) => t === 'vault').length === 1 &&
      (work.vault.pending || []).length === 1,
    JSON.stringify(links.filter((t) => t !== 'worker')),
  );
}

async function stateStripes(ctx) {
  const { h, E } = ctx;
  // the Professional card has no ring: the status stripe on the left edge and the dot in the header carry the state
  const stripes = await E(`(() => {
    const out = {};
    for (const b of document.querySelectorAll('.ag-box:not([data-type="worker"])')) {
      const st = b.dataset.state; const cs = getComputedStyle(b);
      const dot = getComputedStyle(b.querySelector('.pr-status .pr-dot')).color;
      const o = out[st] = out[st] || { stripe: cs.borderLeftColor, width: cs.borderLeftWidth, dot, same: true };
      if (cs.borderLeftColor !== o.stripe || dot !== o.dot) o.same = false;
    }
    return out;
  })()`);
  const stripeKeys = Object.keys(stripes);
  const stripeColours = stripeKeys.map((k) => stripes[k].stripe);
  h.check(
    'each state has its own stripe colour, and the status dot in the header has the same colour',
    stripeKeys.includes('running') &&
      new Set(stripeColours).size === stripeKeys.length &&
      stripeKeys.every((k) => stripes[k].same && stripes[k].width === '4px' && stripes[k].stripe === stripes[k].dot),
    JSON.stringify(stripes),
  );
  const allStates = await E(`(() => {
    const b = document.querySelector('.ag-box[data-type="coordinator"]'); const keep = b.dataset.state; const out = {}; b.style.transition = 'none';
    for (const st of ['running', 'idle', 'waiting', 'finished', 'failed', 'died']) { b.dataset.state = st; out[st] = getComputedStyle(b).borderLeftColor; }
    b.dataset.state = keep; b.style.transition = '';
    return out;
  })()`);
  h.check(
    'the stripe tells the states apart: running, idle, waiting, finished and failed each have their own colour (died is failed’s)',
    new Set([allStates.running, allStates.idle, allStates.waiting, allStates.finished, allStates.failed]).size === 5 &&
      allStates.died === allStates.failed,
    JSON.stringify(allStates),
  );
  const ringAnim = await E(
    `(() => { const b = document.querySelector('.ag-box[data-state="running"]:not([data-type="worker"])'); return [...b.querySelectorAll('*')].concat(b).map((n) => getComputedStyle(n).animationName).filter((n) => n !== 'none'); })()`,
  );
  h.check(
    'a running coordinator card is calm: no ring, nothing on it pulses or spins',
    !(await E(`!!document.querySelector('.ag-ring')`)) && ringAnim.length === 0,
    JSON.stringify(ringAnim),
  );
}

async function workerCards(ctx) {
  const { h, E } = ctx;
  const wk = await E(`(() => {
    const ws = [...document.querySelectorAll('.ag-box[data-type="worker"]')];
    const edge = (b) => { const cs = getComputedStyle(b); return [cs.borderLeftWidth, cs.borderLeftColor, cs.borderTopColor]; };
    const ico = (b) => b.querySelector('.pr-status .pr-dot').dataset.ico;
    // a card's spinner turns beside the drawing, over its place on the card
    const turnOf = (b) => document.querySelector('.ag-turns .pr-turn[data-of="' + b.dataset.id + '"]');
    const want = { running: 'spin', finished: 'check', failed: 'cross', died: 'cross', waiting: 'clock', idle: 'clock' };
    const byState = {};
    for (const b of ws) byState[b.dataset.state] = ico(b);
    return {
      n: ws.length,
      neutral: ws.every((b) => { const e = edge(b); return e[0] === '1px' && e[1] === e[2]; }),
      icons: ws.every((b) => ico(b) === want[b.dataset.state]),
      byState,
      spinners: ws.filter((b) => b.dataset.state === 'running').every((b) => { const t = turnOf(b); return t && t.querySelector('.pr-ring') && getComputedStyle(t).animationName !== 'none'; }),
      noSpinOthers: ws.filter((b) => b.dataset.state !== 'running').every((b) => !turnOf(b) && !b.querySelector('.pr-ring')),
      word: ws.every((b) => b.querySelector('.pr-status').textContent.trim().length > 0)
    };
  })()`);
  h.check('a worker card is neutral: no coloured left edge', wk.n > 0 && wk.neutral, JSON.stringify(wk));
  h.check(
    'a worker’s state icon: spinner running, check finished, cross failed or died, clock queued or waiting; the word stays',
    wk.icons && wk.spinners && wk.noSpinOthers && wk.word && wk.byState.running === 'spin',
    JSON.stringify(wk.byState),
  );
}

async function spinnerOutOfView(ctx) {
  const { h, E } = ctx;
  // The working icon out of view stands still, and turns again in view.
  const spinner = () =>
    E(`(async () => {
    const n = document.querySelector('.ag-turns .pr-turn');
    const at = () => getComputedStyle(n).transform, a = at();
    await new Promise((r) => setTimeout(r, 230));
    const r = n.getBoundingClientRect(), v = document.querySelector('.ag-cv').getBoundingClientRect();
    return { inView: r.right > v.left && r.left < v.right && r.bottom > v.top && r.top < v.bottom, moved: at() !== a, state: getComputedStyle(n).animationPlayState };
  })()`);
  const pan = (dx) =>
    E(
      `(() => { const c = document.querySelector('.ag-cv'), r = c.getBoundingClientRect(); c.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaX: ${dx}, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 })); return true; })()`,
    );
  const seen = await spinner();
  // Just past the icon, to the side where that leaves another card in sight: no
  // scroll takes the last card out of view.
  const out = await E(`(() => {
    const r = document.querySelector('.ag-turns .pr-turn').getBoundingClientRect(), v = document.querySelector('.ag-cv').getBoundingClientRect();
    const cards = [...document.querySelectorAll('.ag-box')].map((n) => n.getBoundingClientRect()).filter((c) => c.bottom >= v.top + 60 && c.top <= v.bottom - 60);
    const left = Math.ceil(r.right - v.left) + 40, right = Math.ceil(v.right - r.left) + 40;
    return cards.some((c) => c.right - left >= v.left + 80) ? left : -right;
  })()`);
  await pan(out);
  await sleep(300);
  const away = await spinner();
  await pan(-out);
  await sleep(300);
  const again = await spinner();
  h.check(
    'a working icon out of view stands still, and turns again once it is back in view',
    seen.inView &&
      seen.moved &&
      !away.inView &&
      !away.moved &&
      away.state === 'paused' &&
      again.inView &&
      again.moved &&
      again.state === 'running',
    JSON.stringify({ seen, away, again }),
  );
}

async function reducedMotion(ctx) {
  const { h, E } = ctx;
  await h.page('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await sleep(200);
  const ringStill = await E(
    `(() => { const b = document.querySelector('.ag-box[data-state="running"]'); return [...b.querySelectorAll('*')].concat(b).map((n) => getComputedStyle(n).animationName).filter((n) => n !== 'none'); })()`,
  );
  h.check('under reduced motion nothing pulses', ringStill.length === 0, JSON.stringify(ringStill));
  const spinStill = await E(`[...document.querySelectorAll('.pr-turn')].map((n) => getComputedStyle(n).animationName)`);
  h.check(
    'under reduced motion the spinner has no animation (a static ring)',
    spinStill.length > 0 && spinStill.every((n) => n === 'none'),
    JSON.stringify(spinStill),
  );
  await h.page('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
}

async function vaultChipHover(ctx) {
  const { h, work, theme, fit, centreOf, tipText } = ctx;
  await fit();
  const vault = (work.vault.pending || [])[0];
  const chipV = await centreOf('.ag-llabel[data-type="vault"]');
  await h.move(chipV[0], chipV[1]);
  await sleep(300);
  const tv = await tipText();
  h.check(
    'hovering the key chip: “<coordinator> asks for access: <role>, waiting for an answer”',
    tv.startsWith(vault.requester + ' asks for access: ' + vault.role + ', waiting for an answer') && tv.includes(vault.request),
    tv,
  );
  await h.shot('agents-visual-hover-vault-' + theme);
  await h.move(5, 5);
  await sleep(200);
  Object.assign(ctx, { vault });
}

async function orderChipHover(ctx) {
  const { h, pipeline, theme, centreOf, tipText } = ctx;
  const mission = pipeline.lanes
    .find((l) => l.kind === 'orchestrator')
    .tasks.find((t) => (t.children || []).length && !['done', 'cancelled'].includes(t.state));
  const orderTo = pipeline.lanes.find((l) => l.tasks.some((t) => t.parent === mission.task && !['done', 'cancelled'].includes(t.state)));
  const chipO = await centreOf('.ag-llabel[data-type="order"]');
  await h.move(chipO[0], chipO[1]);
  await sleep(300);
  const to = await tipText();
  h.check(
    'hovering the flag chip: “Order <T-n> given to <coordinator>”, its title under it',
    to.startsWith('Order ' + mission.task + ' given to ' + orderTo.name + '\n' + mission.title),
    to,
  );
  await h.shot('agents-visual-hover-order-' + theme);
  await h.move(5, 5);
  await sleep(200);
  await chipTipsStandClear(ctx);
}

// The tip of a Professional line's chip stands clear: over no other chip and no name.
async function chipTipsStandClear(ctx) {
  const { h, E, theme, fit } = ctx;
  await fit();
  const chips = await E(
    `[...document.querySelectorAll('.ag-llabel')].map((n) => { const r = n.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })`,
  );
  const covered = [];
  let said = 0;
  for (const [i, [x, y]] of chips.entries()) {
    await h.move(x, y);
    await sleep(300);
    const on = await E(`(() => {
      const tip = document.querySelector('.ag-tip');
      if (!tip || tip.hidden) return null;
      const a = tip.getBoundingClientRect(), own = document.elementFromPoint(${x}, ${y})?.closest('.ag-llabel');
      const hit = (b) => b.width && a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
      return [...document.querySelectorAll('.ag-llabel, .ag-name')].filter((n) => n !== own && hit(n.getBoundingClientRect())).map((n) => n.textContent);
    })()`);
    if (!on) continue;
    said++;
    if (on.length) covered.push([i, on]);
    if (said === 1) await h.shot('agents-visual-chip-tip-' + theme);
  }
  await h.move(5, 5);
  await sleep(200);
  h.check('the tip of a line’s chip covers no other chip and no name', said > 1 && !covered.length, JSON.stringify([said, covered]));
}

async function lineHover(ctx) {
  const { h, E, tipText, vault } = ctx;
  // the line itself can be pointed at, too: the run at its card, which is its own
  const onLine = await E(`(() => {
    const out = [];
    for (const p of document.querySelectorAll('.ag-link[data-type="vault"]')) {
      const len = p.getTotalLength(); const pt = p.getPointAtLength(len - 10); const m = p.getScreenCTM();
      out.push([pt.x * m.a + m.e, pt.y * m.d + m.f]);
    }
    return out[0] || null;
  })()`);
  await h.move(onLine[0], onLine[1]);
  await sleep(300);
  h.check(
    'pointing at the dashed line itself says the same',
    (await tipText()).startsWith(vault.requester + ' asks for access'),
    await tipText(),
  );
  Object.assign(ctx, { onLine });
}

async function restingPointer(ctx) {
  const { h, E, centreOf, tipText, vault, onLine } = ctx;
  // The demo's times move with each reading, so the next one writes the chip
  // anew: under a pointer that rests on the line, then on the chip.
  const anew = async () => {
    await E(`(window.__chip = document.querySelector('.ag-llabel[data-type="vault"]'), true)`);
    const written = await h.until(`!window.__chip.isConnected`, 20000);
    await sleep(200);
    const hot = await E(
      `[...document.querySelectorAll('.ag-link[data-type="vault"], .ag-llabel[data-type="vault"]')].every((n) => n.classList.contains('on'))`,
    );
    const said = await tipText();
    return {
      written,
      ok: written && hot && said.startsWith(vault.requester + ' asks for access'),
      seen: JSON.stringify({ written, hot, said }),
    };
  };
  const onTheLine = await anew();
  h.check('a pointer resting on the line is still answered when new data writes its chip anew', onTheLine.ok, onTheLine.seen);
  await h.move(5, 5);
  await sleep(150);
  h.check('and the tip goes when the pointer leaves that line', !(await tipText()), await tipText());
  await h.move(onLine[0], onLine[1]);
  await sleep(300);
  // The same pointer, and the keyboard on a card: the card's facts stay.
  await E(`document.querySelector('.ag-box[data-id="w:J-91"] .ag-open').focus()`);
  const meanwhile = await anew();
  const facts = await tipText();
  h.check(
    'the line under a resting pointer does not take over the facts of the card that has the focus',
    meanwhile.written && facts.startsWith('J-91'),
    JSON.stringify({ written: meanwhile.written, facts }),
  );
  await E(`document.activeElement.blur()`);
  await h.move(5, 5);
  await sleep(150);
  const chipNow = await centreOf('.ag-llabel[data-type="vault"]');
  await h.move(chipNow[0], chipNow[1]);
  await sleep(300);
  const onTheChip = await anew();
  h.check('and so is a pointer resting on the chip', onTheChip.ok, onTheChip.seen);
}

async function chipFocusAndLineGone(ctx) {
  const { h, E, tipText, vault, onLine } = ctx;
  await h.move(5, 5);
  await sleep(150);
  const chipsFocus = await E(
    `(() => { const a = document.querySelector('.ag-llabel[data-type="vault"]'); a.focus(); return document.querySelector('.ag-tip') && !document.querySelector('.ag-tip').hidden; })()`,
  );
  h.check('the chips are reachable by keyboard and say the same on focus', chipsFocus);
  await E(`document.activeElement.blur()`);
  // The pointed line leaves the data: its tip goes, with no pointer to take it away.
  await h.move(5, 5);
  await sleep(150);
  await h.move(onLine[0], onLine[1]);
  await sleep(300);
  const pointedAt = await tipText();
  const refresh = () =>
    E(`(async () => { await (await import(new URL('v3/work-store.js', location.href).href)).refresh(); return true; })()`);
  ctx.mode = 'novault';
  await refresh();
  const gone = await h.until(`!document.querySelector('.ag-llabel[data-type="vault"]')`, 20000);
  await sleep(150);
  const after = await tipText();
  h.check(
    'and the tip goes when the pointed line is gone from the data',
    pointedAt.startsWith(vault.requester + ' asks for access') && gone && !after,
    JSON.stringify({ pointedAt, gone, after }),
  );
  await h.move(5, 5);
  ctx.mode = 'pass';
  await refresh();
  await h.until(`!!document.querySelector('.ag-llabel[data-type="vault"]')`, 20000);
}

async function requestAndOrderLines(ctx) {
  const { h, E } = ctx;
  const hot = await E(
    `(() => ({ vaultKey: !!document.querySelector('.ag-llabel[data-type="vault"] svg'), orderFlag: !!document.querySelector('.ag-llabel[data-type="order"] svg'), dashed: getComputedStyle(document.querySelector('.ag-link[data-type="vault"]')).strokeDasharray !== 'none', solid: getComputedStyle(document.querySelector('.ag-link[data-type="order"]')).strokeDasharray === 'none' }))()`,
  );
  h.check(
    'a vault request is a dashed line with a key, an order a solid line with a flag',
    hot.vaultKey && hot.orderFlag && hot.dashed && hot.solid,
    JSON.stringify(hot),
  );
}

async function boxHover(ctx) {
  const { h, centreOf, tipText } = ctx;
  const hoverBox = await centreOf('.ag-box[data-id="w:J-91"]');
  await h.move(hoverBox[0], hoverBox[1]);
  await sleep(300);
  const tb = await tipText();
  h.check(
    'hovering a box shows everything it hides: state, model, task, progress and the last note',
    /J-91 · fix/.test(tb) &&
      /Running/.test(tb) &&
      /gpt-large/.test(tb) &&
      /\d+ of \d+ goals? met/.test(tb) &&
      /tokens/.test(tb) &&
      /“/.test(tb),
    tb,
  );
  await h.move(5, 5);
}

async function zoomReaders(ctx) {
  const { E } = ctx;
  const boxRects = () =>
    E(
      `Object.fromEntries([...document.querySelectorAll('.ag-box')].map((b) => [b.dataset.id, [b.style.left, b.style.top, b.style.width, b.style.height].join(',')]))`,
    );
  const levels = {};
  const probe = () =>
    E(`(() => {
    const vis = (root, s) => { const n = root?.querySelector(s); return !!n && n.getClientRects().length > 0 && getComputedStyle(n).display !== 'none'; };
    const w = document.querySelector('.ag-box[data-id="w:J-91"]');
    const orch = document.querySelector('.ag-box[data-type="orchestrator"]');
    const pill = document.querySelector('.ag-llabel');
    const need = document.querySelector('.ag-need');
    return {
      zoom: document.querySelector('.ag-cv').dataset.zoom || '',
      k: +new DOMMatrix(document.querySelector('.ag-world').style.transform).a.toFixed(3),
      ico: vis(w, '.pr-ico'),
      name: vis(w, '.ag-name'),
      statusWord: vis(w, '.pr-status > span:last-child'),
      task: vis(w, '.ag-task'),
      time: vis(w, '.ag-time'),
      note: vis(w, '.ag-note'),
      role: vis(w, '.ag-role'),
      counts: vis(orch, '.ag-extra-orch'),
      pillId: vis(pill, 'span'),
      needText: !need || vis(need, 'span'),
      kindTip: (() => { const tip = document.querySelector('.ag-tip'); if (tip) tip.textContent = ''; w.dispatchEvent(new PointerEvent('pointerenter')); const said = document.querySelector('.ag-tip:not([hidden]) b')?.textContent || ''; w.dispatchEvent(new PointerEvent('pointerleave')); return !!w.querySelector('.pr-ico') && said.endsWith(' · ' + w.querySelector('.ag-open').getAttribute('aria-label').split(', ')[1]); })(),
    };
  })()`);
  Object.assign(ctx, { boxRects, probe, levels });
}

const fullCard = (s) =>
  !s.zoom &&
  !s.note &&
  !s.role &&
  ['ico', 'name', 'statusWord', 'task', 'time', 'counts', 'pillId', 'needText', 'kindTip'].every((k) => s[k]);

async function middleZoom(ctx) {
  const { h, zoomClick, boxRects, probe, levels } = ctx;
  const rectsFit = await boxRects();
  await zoomClick('Zoom out', 1);
  levels.mid = await probe();
  h.check(
    'at normal zoom every card keeps its full look: icon, name, status word, task, time, pill IDs and orchestrator counts',
    fullCard(levels.mid),
    JSON.stringify(levels.mid),
  );
  Object.assign(ctx, { rectsFit });
}

async function farZoom(ctx) {
  const { h, theme, zoomClick, probe, levels } = ctx;
  await zoomClick('Zoom out', 4);
  levels.far = await probe();
  await h.shot('agents-visual-zoom-far-' + theme);
  h.check(
    'zooming out hides nothing: icon, name, status word, task, time, pill IDs, badges and orchestrator counts all stay visible',
    levels.far.k < 0.5 && fullCard(levels.far),
    JSON.stringify(levels.far),
  );
}

async function closestZoom(ctx) {
  const { h, E, theme, fit, zoomClick, boxRects, probe, levels, rectsFit } = ctx;
  await fit();
  await zoomClick('Zoom in', 3);
  levels.near = await probe();
  await h.shot('agents-visual-zoom-near-' + theme);
  h.check(
    'zooming in reveals no new elements and keeps the exact same card structure',
    levels.near.k > 1.3 && fullCard(levels.near),
    JSON.stringify(levels.near),
  );
  const cut = await E(
    `[...document.querySelectorAll('.ag-box')].filter((b) => { const o = b.querySelector('.ag-open'); return o.scrollHeight > o.clientHeight + 1; }).map((b) => b.dataset.id + ' ' + b.querySelector('.ag-open').scrollHeight + '>' + b.querySelector('.ag-open').clientHeight)`,
  );
  h.check('zoomed in every box holds all its parts with nothing cut off', cut.length === 0, JSON.stringify(cut));
  await fit();
  const rectsAfter = await boxRects();
  h.check('no box changes place or size with the zoom level', JSON.stringify(rectsFit) === JSON.stringify(rectsAfter));
}

async function canvasPictures(ctx) {
  const { h, E, theme, fit } = ctx;
  if (h.opts.out) {
    for (const t of ['dark', 'light']) {
      await E(setAppearance(t));
      for (const [w, hh] of [
        [1512, 982],
        [2560, 1440],
      ]) {
        await h.viewport(w, hh);
        await sleep(450);
        await fit();
        await h.shot(`agents-visual-${t}-${w}x${hh}`);
      }
    }
    await E(setAppearance(theme));
    await h.viewport(1512, 982);
    await sleep(300);
    await fit();
  }
}

async function aSmallTeam(ctx) {
  const { h, E, theme, canvasReady, open, fit } = ctx;
  const scaleOf = () =>
    E(`(() => { const m = /scale\\(([\\d.]+)\\)/.exec(document.querySelector('.ag-world').style.transform); return m ? +m[1] : 1; })()`);
  await open('', 'small');
  await h.until(canvasReady.replace('> 3', '> 6'), 25000);
  await sleep(700);
  await fit();
  const sm = await E(
    `(() => ({ coords: document.querySelectorAll('.ag-box[data-type="coordinator"]').length, workers: document.querySelectorAll('.ag-box[data-type="worker"]').length }))()`,
  );
  const k = await scaleOf();
  h.check(
    'a small team (one top box, a few coordinators, a few workers) is fitted to the window, at 150 % at most',
    sm.coords === 6 && sm.workers === 2 && k > 0.8 && k <= 1.5001,
    JSON.stringify([sm, k]),
  );
  const box = await E(`document.querySelector('.ag-box[data-id="c:North"]').getBoundingClientRect().width`);
  h.check('a Professional card on the small team is 210 px wide at that zoom', Math.abs(box / k - 210) < 1.5, String([box, k]));
  // the order chip and the Needs you tag have their own places
  const clash = await E(
    `(() => { const out = []; const hit = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top; const chips = [...document.querySelectorAll('.ag-llabel')].map((n) => n.getBoundingClientRect()); for (const n of document.querySelectorAll('.ag-need')) { const r = n.getBoundingClientRect(); chips.forEach((c, i) => { if (hit(r, c)) out.push('need over chip ' + i); }); } return out; })()`,
  );
  h.check(
    'the Needs you tag and the order chip never overlap',
    clash.length === 0 && (await E(`document.querySelectorAll('.ag-need').length`)) > 0,
    JSON.stringify(clash),
  );
  await checkCards(h, 'small team, fitted');
  await E(`document.querySelector('.ag-cv').focus(); true`);
  await h.key('+');
  await sleep(500);
  await checkCards(h, 'small team zoomed in', { top: false });
  await fit();
  await sleep(400);
  if (h.opts.out) await h.shot('agents-visual-small-team-' + theme);
  ctx.mode = 'pass';
  await open('');
  await h.until(canvasReady, 25000);
  await sleep(500);
  await fit();
}

async function slimesChips(ctx) {
  const { h, E, theme, centreOf, tipText, vault } = ctx;
  await E(
    `(localStorage.setItem('agent-monitor.look', '"slimes"'), window.dispatchEvent(new StorageEvent('storage', { key: 'agent-monitor.look' })))`,
  );
  await h.until(
    `document.querySelector('.ag-cv').dataset.skin === 'slimes' && document.querySelectorAll('.ag-box .mascot').length > 10`,
    12000,
  );
  await sleep(800);
  const sk = await E(
    `(() => ({ chips: [...document.querySelectorAll('.ag-llabel')].map((n) => n.dataset.type), legend: !!document.querySelector('.ag-legend') }))()`,
  );
  h.check(
    'the Slimes mode keeps the key and flag chips, and no legend',
    sk.chips.includes('vault') && sk.chips.includes('order') && !sk.legend,
    JSON.stringify(sk),
  );
  // only a worker has a role: its own line, above state and time, and nothing wraps
  const roles = await E(
    `[...document.querySelectorAll('.ag-box')].map((b) => { const q = (s) => b.querySelector(s), r = q('.sl-role').getBoundingClientRect(), w = q('.sl-when').getBoundingClientRect(), worker = b.dataset.type === 'worker'; return { worker, wrap: getComputedStyle(q('.sl-line')).flexWrap, fits: worker ? r.height > 0 && r.bottom <= w.top + .5 : r.width === 0 && Math.abs(r.left - w.left) < .5 }; })`,
  );
  h.check(
    'in the Slimes mode only a worker has a role, on a line above state and time, and no state line wraps',
    roles.some((r) => r.worker) && roles.some((r) => !r.worker) && roles.every((r) => r.wrap === 'nowrap' && r.fits),
    JSON.stringify(roles.filter((r) => r.wrap !== 'nowrap' || !r.fits).slice(0, 3)),
  );
  const cs = await centreOf('.ag-llabel[data-type="vault"]');
  await h.move(cs[0], cs[1]);
  await sleep(300);
  h.check(
    'in the Slimes mode the key chip says the same on hover',
    (await tipText()).startsWith(vault.requester + ' asks for access'),
    await tipText(),
  );
  await h.move(5, 5);
  await h.shot('agents-visual-slimes-' + theme);
  await E(
    `(localStorage.setItem('agent-monitor.look', '"professional"'), window.dispatchEvent(new StorageEvent('storage', { key: 'agent-monitor.look' })))`,
  );
  await sleep(300);
}

async function twoLinesOfOneCard(ctx) {
  const { h, E, pipeline, work, theme, canvasReady, open } = ctx;
  const invented = {
    pipeline,
    work,
    serve: (d) => {
      ctx.lines = d;
    },
    open: async (look) => {
      await E(
        `(localStorage.setItem('agent-monitor.look', ${JSON.stringify(JSON.stringify(look))}), localStorage.removeItem('agent-monitor.agents.view3'))`,
      );
      await open('', 'lines');
    },
  };
  await checkLines(h, { theme, ...invented });
  await checkLeftLine(h, invented);
  await E(`localStorage.setItem('agent-monitor.look', '"professional"')`);
  ctx.mode = 'pass';
  await open('');
  await h.until(canvasReady, 25000);
}

async function jobDocumentTopBar(ctx) {
  const { h, E, theme } = ctx;
  await E(`location.hash = '#/agents/job/J-91'`);
  h.check('a job document opens', await h.until(`!!document.querySelector('.ag-doc .dc-md')`, 12000));
  await sleep(400);
  const bar = await E(`(() => {
    const r = (s) => { const n = document.querySelector(s); return n ? n.getBoundingClientRect().toJSON() : null; };
    const mark = r('#brand-mark'), name = r('#topbar .section-head:not([hidden]) .section-title'), tog = r('#rail-toggle'), rail = r('#rail') || r('.rail'), logo = r('#logo-slot');
    return { mark, name, tog, rail, logo, vw: innerWidth };
  })()`);
  const inside = (b) => b && b.width > 4 && b.height > 4 && b.left >= 0 && b.top >= 0 && b.right <= bar.vw;
  const overlap = (a, b) => a && b && a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1;
  h.check(
    'on a document page the mark and the name are whole, inside the window and clear of the rail toggle',
    inside(bar.mark) && inside(bar.name) && !overlap(bar.mark, bar.tog) && !overlap(bar.name, bar.tog) && !overlap(bar.mark, bar.name),
    JSON.stringify(bar),
  );
  h.check(
    'the top bar does not run over the rail',
    !bar.rail || !overlap(bar.mark, bar.rail) || bar.mark.top < bar.rail.top,
    JSON.stringify([bar.mark, bar.rail]),
  );
  await h.shot('agents-visual-doc-' + theme);
}

async function errorCardOfJob(ctx) {
  const { h, E, theme, open } = ctx;
  await open('#/agents/job/J-91', 'job502');
  h.check(
    'a job that cannot be read shows a card',
    await h.until(`!!document.querySelector('.ag-doc .dc-error')`, 15000),
    await E(`document.querySelector('.ag-doc') && document.querySelector('.ag-doc').innerText.slice(0, 200)`),
  );
  const er = await E(`(() => {
    const doc = document.querySelector('.ag-doc');
    const card = doc.querySelector('.dc-error');
    return {
      inSticky: !!document.querySelector('#topbar .section-head:not([hidden]) .page-back:not([hidden])'), inLayout: !!doc.querySelector('.dc-cols .dc-error'), back: document.querySelector('#topbar .section-head:not([hidden]) .page-back').getAttribute('aria-label'),
      title: doc.querySelector('.dc-title h1').textContent, reason: doc.querySelector('.dc-error-reason').textContent, retry: !!card.querySelector('.dc-retry'),
      raw: !!card.querySelector('.dc-error-rawbtn'), barRaw: !!doc.querySelector('.dc-bar .dc-raw'), rawShown: !card.querySelector('.dc-error-raw').hidden,
      reasonLines: Math.round(doc.querySelector('.dc-error-reason').getBoundingClientRect().height / parseFloat(getComputedStyle(doc.querySelector('.dc-error-reason')).lineHeight || 18)),
      alone: !!document.querySelector('.ag-doc > .dc-error')
    };
  })()`);
  h.check(
    'the error card sits inside the document layout: the back link, a title, one plain line, Retry',
    er.inSticky &&
      er.inLayout &&
      /Agents/.test(er.back) &&
      /J-91/.test(er.title) &&
      er.retry &&
      !er.alone &&
      /could not be used/.test(er.reason) &&
      er.reasonLines <= 2,
    JSON.stringify(er),
  );
  h.check(
    'the reason is plain words (no “schema field” jargon), the server’s words are behind Raw',
    !/schema/.test(er.reason) && er.raw && !er.rawShown,
    JSON.stringify(er),
  );
  h.check(
    'the Markdown Raw toggle is not offered on a card (there is no Markdown to show)',
    await E(`![...document.querySelectorAll('.dc-bar .dc-raw, #topbar .dc-raw')].some((n) => n.getClientRects().length)`),
  );
  await E(`document.querySelector('.dc-error-rawbtn').click()`);
  h.check(
    'Raw shows the words the monitor sent',
    await E(`!document.querySelector('.dc-error-raw').hidden && /schema/.test(document.querySelector('.dc-error-raw').textContent)`),
  );
  await h.shot('agents-visual-error-' + theme);
  await E(`document.querySelector('.dc-retry').dataset.tag = 'same'`);
  await sleep(6500);
  h.check(
    'the poll does not rebuild the card while nothing changed (Retry keeps its place)',
    await E(`document.querySelector('.dc-retry') && document.querySelector('.dc-retry').dataset.tag === 'same'`),
  );
  await E(`document.querySelector('.dc-retry').focus()`);
  ctx.mode = 'pass';
  await E(`document.querySelector('.dc-retry').click()`);
  h.check(
    'Retry reads the document again and draws it',
    await h.until(`!!document.querySelector('.ag-doc .dc-md') && !document.querySelector('.dc-error')`, 12000),
  );
}

async function otherErrorCards(ctx) {
  const { h, E, open } = ctx;
  await open('#/agents/task/T-41', 'task404');
  await h.until(`!!document.querySelector('.ag-doc .dc-error')`, 15000);
  const nf = await E(
    `(() => ({ reason: !!document.querySelector('.dc-error-reason'), title: document.querySelector('.dc-error b').textContent, chips: document.querySelectorAll('.dc .v3-badge').length, retry: !!document.querySelector('.dc-retry') }))()`,
  );
  h.check(
    'a task that does not exist says so once, in the same card',
    !nf.reason && nf.title === 'Task T-41 was not found' && nf.chips === 0 && nf.retry,
    JSON.stringify(nf),
  );
  await open('#/agents/coordinator/North', 'p503');
  await h.until(`!!document.querySelector('.ag-doc .dc-error')`, 15000);
  const cr = await E(`document.querySelector('.dc-error-reason').textContent`);
  h.check('a coordinator document with no agent system says that, not “no such agent”', /not connected/.test(cr), cr);
}

async function missingFeed(ctx) {
  const { h, E, open } = ctx;
  await open('#/agents', 'p503');
  await h.until(`!!document.querySelector('.ag-sc') && !document.querySelector('.ag-sc').hidden`, 15000);
  const miss = await E(
    `(() => ({ text: document.querySelector('.ag-sc').innerText, retry: !!document.querySelector('.ag-sc .dc-retry'), raw: !!document.querySelector('.ag-sc .dc-raw') }))()`,
  );
  h.check(
    'a missing configuration is a compact card that says so, with Retry and Raw',
    /Not connected/.test(miss.text) &&
      !/work\.asys/.test(miss.text.replace(/agent-sys is not configured.*/s, '')) &&
      miss.retry &&
      miss.raw,
    JSON.stringify(miss),
  );
}

async function lookHelpers(ctx) {
  const { E } = ctx;
  // The sad slime is the Slimes look; under Professional the same place holds a plain icon.
  const setLook = async (look) => {
    await E(
      `(localStorage.setItem('agent-monitor.look', '"${look}"'), window.dispatchEvent(new StorageEvent('storage', { key: 'agent-monitor.look' })))`,
    );
    await sleep(300);
  };
  const emptyIcon = (scope) =>
    E(
      `(() => { const m = document.querySelector(${JSON.stringify(scope + ' .empty-slime')}); return !!m && m.classList.contains('is-icon') && !m.querySelector('.mascot') && !document.querySelector(${JSON.stringify(scope + ' .mascot')}); })()`,
    );
  Object.assign(ctx, { setLook, emptyIcon });
}

async function missingFeedSlime(ctx) {
  const { h, theme, setLook, emptyIcon } = ctx;
  await setLook('slimes');
  await h.until(`!!document.querySelector('.ag-sc .empty-slime .mascot')`, 8000);
  const missSad = await h.sadSlimes('.ag-sc');
  h.check(
    'the card with no agent system draws the sad slime under the Slimes look, at rest, under the pointer and after a click',
    missSad.ok,
    missSad.detail,
  );
  await h.shot('agents-visual-missing-' + theme);
  await setLook('professional');
  await h.until(`!!document.querySelector('.ag-sc .empty-slime.is-icon')`, 8000);
  h.check('the card with no agent system shows a plain icon, no slime, under the Professional look', await emptyIcon('.ag-sc'));
}

async function silentAndEmptyFeed(ctx) {
  const { h, E, theme, open, setLook, emptyIcon } = ctx;
  await open('#/agents', 'p502');
  await h.until(`!!document.querySelector('.ag-sc') && !document.querySelector('.ag-sc').hidden`, 15000);
  h.check('a silent feed is a card too', /did not answer/.test(await E(`document.querySelector('.ag-sc').innerText`)));
  await open('#/agents', 'pempty');
  await h.until(`!!document.querySelector('.ag-sc') && !document.querySelector('.ag-sc').hidden`, 15000);
  const emp = await E(`document.querySelector('.ag-sc').innerText`);
  h.check('an empty feed says “No agents are running” instead of a blank canvas', /No agents are running/.test(emp), emp);
  h.check(
    'nothing failed there: the empty card has no button, and no empty row for one',
    await E(`!document.querySelector('.ag-sc button, .ag-sc .ag-sc-actions, .ag-sc p:empty')`),
    emp,
  );
  h.check('the empty feed card shows a plain icon, no slime, under the Professional look', await emptyIcon('.ag-sc'));
  await setLook('slimes');
  await h.until(`!!document.querySelector('.ag-sc .empty-slime .mascot')`, 8000);
  const empSad = await h.sadSlimes('.ag-sc');
  h.check(
    'the empty feed card draws the sad slime under the Slimes look, at rest, under the pointer and after a click',
    empSad.ok,
    empSad.detail,
  );
  await h.shot('agents-visual-empty-' + theme);
  await setLook('professional');
}

async function feedFailsAfterItWorked(ctx) {
  const { h, E, theme, canvasReady, open } = ctx;
  await open('#/agents', 'pass');
  await h.until(canvasReady, 20000);
  ctx.mode = 'p502';
  await E(`import('/v3/data.js').then((m) => m.refresh())`);
  const failed = await h.until(
    `document.getElementById('live-text').textContent === 'Not updated' && document.querySelectorAll('.ag-box').length > 10`,
    12000,
  );
  const told = await E(
    `(() => ({ why: (document.querySelector('#fresh-pop .fresh-why') || {}).textContent || '', banner: !!document.querySelector('.ag-banner'), card: !!document.querySelector('.ag-sc:not([hidden])'), retry: [...document.querySelectorAll('.ag-stage button')].filter((b) => b.getClientRects().length && /retry/i.test(b.textContent)).length }))()`,
  );
  h.check(
    'a feed that fails after it worked keeps the canvas and only the bar’s status says so, with the reason',
    failed && !!told.why && !/checked on time/.test(told.why) && !told.banner && !told.card && told.retry === 0,
    JSON.stringify(told),
  );
  await h.shot('agents-visual-stale-' + theme);
  ctx.mode = 'pass';
  await E(`document.getElementById('tb-refresh').click()`);
  h.check(
    'the bar’s Refresh reads the feed again and takes the warning off',
    await h.until(`document.getElementById('live-text').textContent !== 'Not updated'`, 15000),
    await E(`document.getElementById('live-text').textContent`),
  );
}

async function slimesCardsOpaque(ctx) {
  const { h, E, theme, canvasReady, setLook } = ctx;
  await setLook('slimes');
  await h.until(canvasReady, 20000);
  await sleep(700);
  const cards = await E(`(() => {
    const alpha = (c) => { const m = /\\/\\s*([\\d.]+)\\)$/.exec(c) || /^rgba\\(.*,\\s*([\\d.]+)\\)$/.exec(c); return m ? Number(m[1]) : c === 'transparent' ? 0 : 1; };
    return [...document.querySelectorAll('.ag-box')].map((b) => { const s = getComputedStyle(b), v = getComputedStyle(b, '::after'); return { done: /finished|failed|died/.test(b.dataset.state), solid: Number(s.opacity) === 1 && alpha(s.backgroundColor) === 1, veil: v.content === 'none' ? 0 : alpha(v.backgroundColor) }; });
  })()`);
  const done = cards.filter((c) => c.done);
  h.check(
    'every Slimes card is opaque, and a finished one is pale by a veil over it',
    cards.length > 10 && cards.every((c) => c.solid) && done.length > 0 && done.every((c) => c.veil === 0.5),
    JSON.stringify({
      cards: cards.length,
      seeThrough: cards.filter((c) => !c.solid).length,
      done: done.length,
      veils: done.map((c) => c.veil),
    }),
  );
  await h.shot('agents-visual-slimes-cards-' + theme);
  await setLook('professional');
}

async function contrast(ctx) {
  const { h, canvasReady, open, fit } = ctx;
  await open('');
  await h.until(canvasReady, 20000);
  await sleep(500);
  await fit();
  await h.audit('the visual Agents canvas', [
    '.ag-box[data-state="finished"]',
    '.ag-box[data-state="failed"]',
    '.ag-box[data-state="died"]',
  ]);
}

async function hygiene(ctx) {
  const { h, requests, srv } = ctx;
  const foreign = requests.filter(
    (u) => !u.startsWith(srv.base) && !u.startsWith('data:') && !u.startsWith('blob:') && u !== 'about:blank',
  );
  h.check('no request to any host but the app', foreign.length === 0, JSON.stringify(foreign.slice(0, 5)));
  h.check('no console error', h.problems.length === 0, JSON.stringify(h.problems.slice(0, 5)));
}

// The checks that load the page anew by themselves, with a team of their own.
async function ownPages(h, srv) {
  await checkQuietTop(h, srv.base);
  await checkFarNames(h, srv.base);
  await checkStillView(h, srv);
  await checkSpareRoom(h, srv.base);
  await checkWholeTitles(h, srv.base);
}

Harness.main(async (h) => {
  const E = (x) => h.evaluate(x);
  const bin = h.build();
  const requests = [];
  const ctx = {
    h,
    E,
    requests,
    mode: 'pass',
    smallTeam: null, // a small team: one top box, a few coordinators, a few workers
    lines: /** @type {{ pipeline: object, work: object } | null} */ (null), // the invented pipeline and work of lib/lines-check.mjs
  };
  const srv = await h.serve(bin, ['-example', 'studio', '-no-containers']);
  const pipeline = await (await fetch(srv.base + 'api/v3/pipeline')).json();
  const work = await (await fetch(srv.base + 'api/work')).json();
  const runningJobs = [];
  for (const l of pipeline.lanes)
    for (const t of l.tasks)
      for (const s of t.steps) if (s.status === 'running') runningJobs.push({ job: s.job, kind: s.kind, model: s.model, lane: l.name });
  Object.assign(ctx, { srv, pipeline, work, runningJobs });

  await makeSmallTeam(ctx);

  await openBrowser(ctx);

  await pageHelpers(ctx);

  await opensOnCanvas(ctx);
  await cardsSayTheirState(ctx);
  await coordinatorAndLinks(ctx);
  await stateStripes(ctx);
  await workerCards(ctx);
  await checkProEdges(h);
  await spinnerOutOfView(ctx);
  await reducedMotion(ctx);
  await vaultChipHover(ctx);
  await orderChipHover(ctx);
  await lineHover(ctx);
  await restingPointer(ctx);
  await chipFocusAndLineGone(ctx);
  await requestAndOrderLines(ctx);
  await boxHover(ctx);
  await zoomReaders(ctx);
  await middleZoom(ctx);
  await farZoom(ctx);
  await closestZoom(ctx);
  await canvasPictures(ctx);

  await aSmallTeam(ctx);

  await slimesChips(ctx);

  await twoLinesOfOneCard(ctx);

  await jobDocumentTopBar(ctx);

  await errorCardOfJob(ctx);
  await otherErrorCards(ctx);
  await missingFeed(ctx);
  await lookHelpers(ctx);
  await missingFeedSlime(ctx);
  await silentAndEmptyFeed(ctx);
  await feedFailsAfterItWorked(ctx);
  await slimesCardsOpaque(ctx);

  await contrast(ctx);
  ctx.mode = 'pass';
  await ownPages(h, srv);
  await hygiene(ctx);
});
