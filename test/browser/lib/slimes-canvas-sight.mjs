// Checks of the canvas of the Slimes where it is not looked at: another page or a document open,
// the way back, a card far out of view, and the followers of a slime that stands still. Run by
// slimes-canvas.mjs, whose context (the harness and the shared moves) every step takes.
import { sleep } from './harness.mjs';

const look = (E, v) =>
  E(
    `(localStorage.setItem('agent-monitor.look', '"${v}"'), window.dispatchEvent(new StorageEvent('storage', { key: 'agent-monitor.look' })))`,
  );
const AWAY = [
  ['another page open', '#/memory'],
  ['a document open', '#/agents/job/J-91'],
];

// Whether the canvas still holds slimes. A headless browser may drop the picture of a canvas moved
// out of sight and another may keep it, so the canvas's own calls are judged: the last one has to
// be a clear, not a drawing of slimes (or the canvas is gone).
const watchCanvas = (E) =>
  E(`(() => { for (const c of document.querySelectorAll('.ag-cv > .m-gl-canvas')) {
    const gl = c.getContext('webgl2'); c.__holds = true;
    for (const [name, holds] of [['clear', false], ['drawArraysInstanced', true]]) { const real = gl[name].bind(gl); gl[name] = (...a) => { c.__holds = holds; if (!holds) c.__passes = (c.__passes || 0) + 1; return real(...a); }; }
  } })()`);
const leftOver = (E) => E(`[...document.querySelectorAll('.ag-cv > .m-gl-canvas')].some((c) => c.__holds)`);

/** Checks that no old slime stays painted after it is let go while the diagram is out of sight. */
export async function away(c) {
  const { h, E, open, settled, go } = c;
  for (const [where, hash] of AWAY) {
    for (const [how, gone] of /** @type {[string, () => unknown][]} */ ([
      ['Professional is chosen', () => look(E, 'professional')],
      [
        'every slime is let go',
        () => E(`(() => { for (const m of document.querySelectorAll('.ag-box .mascot')) { m.remove(); window.MascotGL.forget(m); } })()`),
      ],
    ])) {
      await open();
      await settled();
      await E(`window.MascotGL.tune({ turns: false })`); // what is drawn is slimes alone
      await watchCanvas(E);
      await go(hash);
      await gone();
      await sleep(400);
      const held = await leftOver(E);
      await go('#/agents');
      h.check(
        'away: with ' + where + ', ' + how + ' and no old slime stays painted',
        !held && !(await leftOver(E)),
        'held while out of sight: ' + held,
      );
      await look(E, 'slimes');
    }
  }
}

/**
 * Checks that a hidden page, or the diagram under a document, takes no focus (not from a script, not
 * from the Tab key, also after the look has changed), and takes it again once it shows.
 */
export async function reach(c) {
  const { h, E, open, go } = c;
  for (const [where, hash] of AWAY) {
    const part = hash === '#/memory' ? '.section-agents3' : '.ag-canvas';
    await open();
    await go(hash);
    await look(E, 'professional');
    await sleep(300);
    await look(E, 'slimes');
    await sleep(500);
    const took = await E(`(() => { const root = document.querySelector('${part}'); const out = [];
        if (root.contains(document.activeElement)) out.push('had focus: ' + document.activeElement.className);
        for (const n of root.querySelectorAll('a[href], button, input, [tabindex]')) { n.focus(); if (document.activeElement === n) { out.push(n.className); n.blur(); } }
        return out; })()`);
    let tabbed = 0;
    for (let i = 0; i < 25; i++) {
      await h.key('Tab');
      if (await E(`!!document.activeElement.closest('${part}')`)) tabbed++;
    }
    h.check(
      'away: with ' + where + ' nothing of the hidden diagram takes focus',
      !took.length && !tabbed,
      took.length + ' by script, ' + tabbed + ' by Tab: ' + JSON.stringify(took.slice(0, 4)),
    );
    await go('#/agents');
    h.check(
      'away: back from ' + where + ' the cards take focus again',
      await E(`(() => { const a = document.querySelector('.ag-open'); a.focus(); return document.activeElement === a; })()`),
    );
  }
}

// What runs and what is drawn on the diagram over 900 ms.
function restNow(E) {
  return E(`(async () => {
      // Only the diagram's canvas: the bar's slime has one of its own and is in sight.
      const canvases = [...document.querySelectorAll('.ag-cv > .m-gl-canvas')];
      for (const c of canvases) c.__passes = 0;
      await new Promise((done) => setTimeout(done, 900));
      const running = document.getAnimations().filter((a) => a.playState === 'running' && a.effect && a.effect.target && a.effect.target.closest('.ag-cv .mascot'));
      return { running: running.length, names: [...new Set(running.map((a) => a.animationName || a.constructor.name))].slice(0, 5), drawn: canvases.reduce((n, c) => n + c.__passes, 0) };
    })()`);
}

// What may change while the diagram is out of sight, each as [what is said, the change].
function changesWhileAway(c, theme) {
  const { E } = c;
  return /** @type {[string, () => unknown][]} */ ([
    ['nothing changes', () => {}],
    ['the theme changes', () => E(`document.documentElement.dataset.theme = '${theme === 'light' ? 'dark' : 'light'}'`)],
    [
      'the look changes twice',
      async () => {
        await look(E, 'professional');
        await sleep(200);
        await look(E, 'slimes');
      },
    ],
    [
      'every mood changes',
      () =>
        E(
          `(() => { for (const m of document.querySelectorAll('.ag-box .mascot:not(.m-paused)')) window.Mascots.setMood(m, m.dataset.mood === 'happy' ? 'waiting' : 'happy'); })()`,
        ),
    ],
  ]);
}

/**
 * Checks that out of sight nothing animates and nothing is drawn, whatever changes meanwhile, and that
 * on the way back no slime shows both as a drawing and in the old picture.
 */
export async function resting(c) {
  const { E } = c;
  const theme = await E(`document.documentElement.dataset.theme || ''`);
  for (const [where, hash] of AWAY) {
    for (const [how, change] of changesWhileAway(c, theme)) await restsAway(c, { where, hash, how, change, theme });
  }
}

async function restsAway(c, { where, hash, how, change, theme }) {
  const { h, E, open, settled, go } = c;
  await open();
  await settled();
  await watchCanvas(E);
  await E(`window.__painted = [...document.querySelectorAll('.ag-box .mascot.m-gl')].map((m) => m.closest('.ag-box').dataset.id)`);
  await go(hash);
  await change();
  await sleep(900);
  const got = await restNow(E);
  h.check('away: with ' + where + ', ' + how + ': nothing animates and nothing is drawn', !got.running && !got.drawn, JSON.stringify(got));
  // Read in the frame that shows the diagram again, after the page's own work of that frame.
  const back = await E(`new Promise((done) => {
          const read = () => {
            const c = document.querySelector('.ag-cv > .m-gl-canvas'), cv = document.querySelector('.ag-cv');
            if (cv.closest('[hidden]')) return requestAnimationFrame(read);
            // Twice over: a slime the old picture still holds that is a drawing again.
            const old = !!c && c.__holds && !c.__passes;
            const both = old ? window.__painted.filter((id) => document.querySelector('.ag-box[data-id="' + id + '"] .mascot:not(.m-gl)')) : [];
            done({ painted: window.__painted.length, both: both.slice(0, 5), redrawn: !!c && c.__passes > 0 });
          };
          for (const c of document.querySelectorAll('.ag-cv > .m-gl-canvas')) c.__passes = 0;
          location.hash = '#/agents';
          requestAnimationFrame(() => requestAnimationFrame(read));
        })`);
  h.check(
    'away: with ' + where + ', ' + how + ': no slime shows both as a drawing and in the old picture',
    back.painted > 0 && !back.both.length,
    JSON.stringify(back),
  );
  if (how !== 'nothing changes' && how !== 'the look changes twice')
    h.check(
      'away: with ' + where + ', ' + how + ': the way back draws the canvas anew in its first frame',
      back.redrawn,
      JSON.stringify(back),
    );
  await E(`document.documentElement.dataset.theme = '${theme || 'dark'}'`);
  h.check('away: with ' + where + ', ' + how + ': back in sight the slimes are painted and move', await settled());
}

/**
 * Checks a diagram left before its slimes are painted, the drawings out of the view while away and
 * back, and that a page slow to lay out still hands its slimes over.
 */
export async function wayBack(c) {
  const { h } = c;
  await leftBeforeTaken(c);
  // A small window, so that some slimes stand beside the view.
  await h.viewport(700, 500);
  await outOfViewIsLeftOut(c);
  await pannedIntoViewIsThere(c);
  await h.viewport(1512, 982);
  await slowPageTakesOn(c);
}

async function leftBeforeTaken(c) {
  const { h, E, open, settled } = c;
  // Left before the canvas has taken any slime: every drawing is set aside all the same, nothing of
  // them runs there, and back in sight they come a few a frame until the canvas has them all.
  await open();
  await h.until(`document.querySelectorAll('.ag-box .mascot').length > 5`, 5000, 10);
  const early = await E(`new Promise((done) => {
      const all = () => [...document.querySelectorAll('.ag-box .mascot:not([data-bench])')], drawn = () => all().filter((m) => getComputedStyle(m.querySelector(':scope > svg')).display !== 'none').length;
      const got = { taken: all().filter((m) => m.classList.contains('m-gl')).length };
      location.hash = '#/memory';
      setTimeout(() => {
        got.slimes = all().length;
        got.drawn = drawn();
        got.run = document.querySelector('.ag-boxes').getAnimations({ subtree: true }).filter((a) => a.playState === 'running').length;
        addEventListener('hashchange', () => requestAnimationFrame(() => { got.first = drawn(); done(got); }), { once: true });
        location.hash = '#/agents';
      }, 600);
    })`);
  h.check(
    'canvas: left before the canvas has taken them, the drawings are set aside too and nothing of them runs',
    early.taken < early.slimes && early.slimes > 5 && early.drawn === 0 && early.run === 0,
    JSON.stringify(early),
  );
  h.check('canvas: ...and back in sight they come a few a frame', early.first <= 8, JSON.stringify(early));
  h.check('canvas: ...until every one is painted', await settled());
}

async function outOfViewIsLeftOut(c) {
  const { h, E, open, settled } = c;
  await open();
  await E(`document.querySelector('.ag-zoomword').click()`);
  await sleep(400);
  // The drawings out of the view (the canvas has none of them) are left out while away too, those in it are not.
  const outside = `[...document.querySelectorAll('.ag-box .mascot:not(.m-gl)')].reduce((n, m) => { n[m.closest('.sl-off') ? 'off' : 'in'].push(getComputedStyle(m.querySelector(':scope > svg')).display); return n; }, { off: [], in: [] })`;
  await settled();
  const here = await E(outside);
  await E(`location.hash = '#/memory'`);
  await sleep(700);
  const left = await E(outside);
  h.check(
    "canvas: out of sight the drawings that were out of the view are left out of the page's layout",
    here.off.length > 2 && here.off.every((d) => d !== 'none') && left.off.filter((d) => d === 'none').length >= here.off.length,
    JSON.stringify({ here, left }),
  );
}

async function pannedIntoViewIsThere(c) {
  const { h, E } = c;
  // Back, and in the frame that shows the diagram the view is moved to the farthest of them, which is read
  // as soon as the page marks it as in the view. The canvas's own frames are held until then: they bring a few back
  // each time, whichever these are.
  const come = await E(`new Promise((done) => {
      const cv = document.querySelector('.ag-cv'), out = { frames: 0 };
      const gone = [...document.querySelectorAll('.ag-box .mascot.m-gl-rest:not(.m-gl)')].filter((m) => m.closest('.sl-off'));
      const v0 = cv.getBoundingClientRect(), far = (n) => { const r = n.getBoundingClientRect(); return Math.hypot(r.left - v0.left, r.top - v0.top); };
      const m = gone.sort((a, b) => far(a) - far(b)).at(-1), pic = m && m.closest('.sl-off'), shown = () => getComputedStyle(m.querySelector(':scope > svg')).display;
      if (!m) return done({ waiting: 0 });
      const raf = window.requestAnimationFrame, held = [];
      window.requestAnimationFrame = (g) => (g.name === 'tick' ? held.push(g) : raf(g));
      const end = (got) => { window.requestAnimationFrame = raf; held.forEach((g) => raf(g)); done({ ...out, ...got }); };
      out.id = m.closest('.ag-box').dataset.id; out.waiting = gone.length;
      new MutationObserver((_, o) => {
        if (pic.classList.contains('sl-off')) return;
        o.disconnect();
        end({ now: shown() });
      }).observe(pic, { attributes: true, attributeFilter: ['class'] });
      const step = () => {
        if (cv.closest('[hidden]')) return requestAnimationFrame(step);
        if (out.frames++ === 0) {
          const v = cv.getBoundingClientRect(), r = m.getBoundingClientRect();
          out.was = shown(); out.outside = r.right < v.left || r.left > v.right || r.bottom < v.top || r.top > v.bottom;
          cv.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, shiftKey: true, deltaX: (r.left + r.width / 2 - v.left - v.width / 2) || 1, deltaY: r.top + r.height / 2 - v.top - v.height / 2 }));
          const at = m.getBoundingClientRect();
          out.inside = at.left >= v.left && at.right <= v.right && at.top >= v.top && at.bottom <= v.bottom;
        }
        if (out.frames > 60) return end({ now: 'never in view' });
        requestAnimationFrame(step);
      };
      location.hash = '#/agents';
      requestAnimationFrame(step);
    })`);
  h.check(
    'canvas: back in sight, one that a pan brings into the view is there in the frame it comes in',
    come.waiting > 2 && come.outside && come.inside && come.was === 'none' && !['none', 'never in view'].includes(come.now),
    JSON.stringify(come),
  );
  h.check('canvas: and all of them come back', await h.until(`!document.querySelector('.m-gl-rest')`, 4000));
}

async function slowPageTakesOn(c) {
  const { h, E, open, settled } = c;
  // A page that takes longer to lay out than a look may last still hands its slimes over, one a look at
  // least, and those that share a picture several a look: the time to lay the page out is not theirs.
  await open();
  await settled();
  await E(`(() => { const real = Element.prototype.getBoundingClientRect; let frame = -1; window.__quick = () => { Element.prototype.getBoundingClientRect = real; };
      Element.prototype.getBoundingClientRect = function () { const now = document.timeline.currentTime; if (now !== frame && this.classList.contains('mascot')) { frame = now; const end = performance.now() + 8; while (performance.now() < end); } return real.call(this); };
      window.MascotGL.tune({ on: false }); window.MascotGL.tune({ on: true });
      window.__most = 0; let was = window.MascotGL.state().bakes;
      const count = () => { const is = window.MascotGL.state().bakes; window.__most = Math.max(window.__most, is - was); was = is; if (window.__quick) requestAnimationFrame(count); };
      count(); })()`);
  h.check(
    'canvas: in a page slow to lay out the slimes are still taken on',
    await h.until(`window.MascotGL.state().painted > 15`, 12000),
    String(await E(`window.MascotGL.state().painted`)),
  );
  const most = await E(`window.__most`);
  h.check('canvas: ...and those that share a picture several in one look', most > 2, String(most));
  await E(`window.__quick(); window.__quick = null`);
}

/**
 * Checks that the covered drawings are left out while away and laid out again on the way back, at once
 * for the one the pointer comes to.
 */
export async function awayAndBack(c) {
  const { h, E, open, settled } = c;
  await open();
  await settled();
  const drawings = `[...document.querySelectorAll('.ag-box .mascot.m-gl')].map((m) => getComputedStyle(m.querySelector(':scope > svg')).display)`;
  await E(`location.hash = '#/memory'`);
  await sleep(700);
  const gone = await E(drawings);
  h.check(
    "canvas: out of sight the covered drawings are left out of the page's layout",
    gone.length > 5 && gone.every((d) => d === 'none'),
    gone.filter((d) => d !== 'none').length + ' of ' + gone.length + ' still laid out',
  );
  const met = await E(
    `(() => { location.hash = '#/agents'; const m = document.querySelector('.ag-box .mascot.m-gl'); m.dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'mouse' })); return getComputedStyle(m.querySelector(':scope > svg')).display; })()`,
  );
  h.check('canvas: the pointer coming to a slime brings its drawing back at once', met !== 'none', met);
  const back = await h.until(`!document.querySelector('.m-gl-rest')`, 4000);
  const shown = await E(drawings);
  h.check(
    'canvas: back in sight every covered drawing is laid out again',
    back && shown.length > 5 && shown.every((d) => d !== 'none'),
    shown.filter((d) => d === 'none').length + ' of ' + shown.length + ' still left out',
  );
}

/**
 * Checks that a card or a chip far out of view, reached with Tab, is panned into view and nothing
 * scrolls.
 */
export async function focusFar(c) {
  const { h } = c;
  await h.viewport(700, 500);
  await tabToAFarCard(c);
  await focusDuringAPan(c);
  await focusOnAChip(c);
  await h.viewport(1512, 982);
}

async function tabToAFarCard(c) {
  const { h, E, open } = c;
  await open();
  await E(`document.querySelector('.ag-zoomword').click()`);
  await sleep(600);
  const id =
    await E(`(() => { const v = document.querySelector('.ag-cv').getBoundingClientRect(); const all = [...document.querySelectorAll('.ag-open')];
      const far = all.map((a, i) => { const r = a.getBoundingClientRect(); return [i, Math.hypot(r.left - v.left - v.width / 2, r.top - v.top - v.height / 2)]; }).sort((a, b) => b[1] - a[1])[0][0];
      (all[far - 1] || document.querySelector('.ag-cv')).focus({ preventScroll: true }); return all[far].dataset.id; })()`);
  await h.key('Tab');
  await sleep(1200);
  const got =
    await E(`(() => { const cv = document.querySelector('.ag-cv'), v = cv.getBoundingClientRect(), b = document.activeElement && document.activeElement.closest('.ag-box');
      if (!b) return { id: '' };
      const r = b.getBoundingClientRect(); let scrolled = 0;
      for (let n = cv; n; n = n.parentElement) scrolled += Math.abs(n.scrollLeft) + Math.abs(n.scrollTop);
      return { id: b.dataset.id, inside: r.left >= v.left - 1 && r.right <= v.right + 1 && r.top >= v.top - 1 && r.bottom <= v.bottom + 1, scrolled, slime: !!b.querySelector('.mascot') }; })()`);
  h.check(
    'focus: a card far out of view reached with Tab is panned into view with its slime, and nothing scrolls',
    got.id === id && got.inside && !got.scrolled && got.slime,
    id + ' ' + JSON.stringify(got),
  );
}

async function focusDuringAPan(c) {
  const { h, E, open } = c;
  // A second card focused while the first pan still runs: one in view at that moment that the
  // running pan would take out of it.
  await open();
  await E(`document.querySelector('.ag-zoomword').click()`);
  await sleep(600);
  await E(`(() => { const v = document.querySelector('.ag-cv').getBoundingClientRect(); const all = [...document.querySelectorAll('.ag-open')];
      const far = all.map((a, i) => { const r = a.closest('.ag-box').getBoundingClientRect(); return [i, Math.hypot(r.left - v.left - v.width / 2, r.top - v.top - v.height / 2)]; }).sort((a, b) => b[1] - a[1])[0][0];
      (all[far - 1] || document.querySelector('.ag-cv')).focus({ preventScroll: true }); window.__far = all[far]; })()`);
  await h.key('Tab');
  const second = await E(`new Promise((done) => requestAnimationFrame(() => {
      const v = document.querySelector('.ag-cv').getBoundingClientRect(), f = window.__far.closest('.ag-box').getBoundingClientRect();
      const dx = v.left + v.width / 2 - f.left - f.width / 2, dy = v.top + v.height / 2 - f.top - f.height / 2;
      const inside = (r, x, y) => r.left + x >= v.left && r.right + x <= v.right && r.top + y >= v.top && r.bottom + y <= v.bottom;
      const a = [...document.querySelectorAll('.ag-open')].find((a) => { const r = a.closest('.ag-box').getBoundingClientRect(); return a !== window.__far && inside(r, 0, 0) && !inside(r, dx, dy); });
      if (a) a.focus({ preventScroll: true });
      done(a ? a.dataset.id : '');
    }))`);
  await sleep(1200);
  const then =
    await E(`(() => { const v = document.querySelector('.ag-cv').getBoundingClientRect(), b = document.activeElement.closest('.ag-box');
      if (!b) return { id: '' };
      const r = b.getBoundingClientRect();
      return { id: b.dataset.id, inside: r.left >= v.left - 1 && r.right <= v.right + 1 && r.top >= v.top - 1 && r.bottom <= v.bottom + 1 }; })()`);
  h.check(
    'focus: a card focused while an earlier pan still runs ends in view',
    !!second && then.id === second && then.inside,
    second + ' ' + JSON.stringify(then),
  );
}

async function focusOnAChip(c) {
  const { h, E, open } = c;
  // A connection's chip far away: in view like a card, with its tip beside it.
  await open();
  await E(`document.querySelector('.ag-zoomword').click()`);
  await sleep(600);
  const far =
    await E(`(() => { const v = document.querySelector('.ag-cv').getBoundingClientRect(); const all = [...document.querySelectorAll('a.ag-llabel')];
      if (!all.length) return null;
      const [i, away] = all.map((a, i) => { const r = a.getBoundingClientRect(); return [i, Math.hypot(r.left - v.left - v.width / 2, r.top - v.top - v.height / 2), r.right < v.left || r.left > v.right || r.bottom < v.top || r.top > v.bottom]; }).sort((a, b) => b[1] - a[1])[0].filter((x, n) => n !== 1);
      (all[i - 1] || document.querySelector('.ag-cv')).focus({ preventScroll: true }); window.__far = all[i]; return { away }; })()`);
  await h.key('Tab');
  await sleep(1200);
  const chip =
    await E(`(() => { const cv = document.querySelector('.ag-cv'), v = cv.getBoundingClientRect(), a = document.activeElement, t = cv.querySelector('.ag-tip');
      const r = a.getBoundingClientRect(), q = t.getBoundingClientRect(); let scrolled = 0;
      for (let n = cv; n; n = n.parentElement) scrolled += Math.abs(n.scrollLeft) + Math.abs(n.scrollTop);
      const within = (r) => r.left >= v.left - 1 && r.right <= v.right + 1 && r.top >= v.top - 1 && r.bottom <= v.bottom + 1;
      return { same: a === window.__far, inside: within(r), scrolled, tip: !t.hidden && within(q), beside: q.left < r.right && q.right > r.left && (Math.abs(r.top - q.bottom - 8) < 3 || Math.abs(q.top - r.bottom - 8) < 3) }; })()`);
  h.check(
    'focus: a chip far out of view reached with Tab is panned into view with its tip beside it, and nothing scrolls',
    !!far && far.away && chip.same && chip.inside && chip.tip && chip.beside && !chip.scrolled,
    JSON.stringify({ far, chip }),
  );
}

// A slime that is over keeps its followers at rest: nothing runs for them, and a jump or a drink has them
// in the frame that moves the body. This puts three such slimes, invented, with a design that has a follower
// off the body's middle, in the diagram's section, and counts what the page asks for on their followers.
const THREE_FOLLOWERS = `(async () => {
      const skin = await import('/v3/slime-skin.js');
      const item = window.Mascots.items().map((i) => i.key || i.id || i.name || i).find((key) => {
        const m = window.Mascots.create({ item: key, mood: 'calm', size: 60, seed: 'x', label: '' });
        const far = [...m.querySelectorAll('.m-free')].some((n) => Math.abs(n.getAttribute('data-anchor').split(',')[0] - 60) > 8);
        window.Mascots.destroy(m);
        return far;
      });
      if (!item) return { item };
      const M = Object.assign({}, window.Mascots, { create: (o) => window.Mascots.create({ ...o, item }), setItem() {} });
      const host = document.createElement('div');
      host.style.cssText = 'position:absolute;left:80px;top:80px;display:flex;gap:80px';
      document.querySelector('.ag-canvas').append(host);
      const f = window.__f = { host, all: {}, frames: 0, steps: 0, clocks: 0, painted: 0, held: true, boxOf: (id, state) => ({ id, name: id, type: 'worker', role: 'fix', state, lane: 'North' }) };
      // A slime the canvas has taken on has its followers stepped by the canvas: those steps of the
      // one that goes on are counted beside the page's own.
      const paint = window.Mascots.paint;
      f.unpaint = () => { window.Mascots.paint = paint; };
      window.Mascots.paint = (el, hooks) => {
        const hand = paint(el, hooks);
        if (hand && host.contains(el)) { const follow = hand.follow; hand.follow = (...a) => { const parts = follow(...a); if (f.all.finished && el === f.all.finished.el) { f.painted++; f.spots?.add(parts.map((p) => p.x.toFixed(2) + ' ' + p.y.toFixed(2)).join()); } return parts; }; }
        return hand;
      };
      for (const state of ['finished', 'failed', 'died']) {
        const s = skin.createSlime(M, f.boxOf(state, state));
        s.root.style.display = 'block'; // a card shows its slime only in the diagram
        host.append(s.root);
        s.build();
        f.all[state] = { s, el: s.root.querySelector('.mascot') };
      }
      // Whatever is asked for on behalf of the followers; their clocks, should there be any, do not ring
      // while held, so that none can wake them in time by chance.
      const raf = window.requestAnimationFrame, later = window.setTimeout, every = window.setInterval, theirs = () => /spring/i.test(new Error().stack);
      window.requestAnimationFrame = (g) => { if (g.name !== 'springStep') return raf(g); f.frames++; return raf((t) => { f.steps++; g(t); }); };
      window.setTimeout = (...a) => { if (theirs()) { f.clocks++; if (f.held) return 0; } return later(...a); };
      window.setInterval = (...a) => { if (theirs()) { f.clocks++; if (f.held) return 0; } return every(...a); };
      return { item, parts: Object.values(f.all).map((x) => x.el.querySelectorAll('.m-free').length) };
    })()`;

const quiet = async (E, ms = 700) => {
  await E(`window.__f.frames = window.__f.clocks = 0`);
  await sleep(ms);
  return E(`({ frames: window.__f.frames, clocks: window.__f.clocks })`);
};
const still = (q) => !q.frames && !q.clocks;
async function rested(E) {
  for (let i = 0; i < 20; i++) if (still(await quiet(E, 300))) return true;
  return false;
}

// Each frame after `act`: whether the body and the follower are elsewhere, and the followers' steps until then.
// (On its spring a follower is seen to move a frame after the body at the earliest.)
const moved = (E, state, act, ms) =>
  E(`(async () => {
      const el = window.__f.all['${state}'].el, body = el.querySelector('${act.includes('drink') ? '.m-bob' : '.m-jump'}');
      const free = [...el.querySelectorAll('.m-free')].find((n) => Math.abs(n.getAttribute('data-anchor').split(',')[0] - 60) > 8);
      const at = () => [getComputedStyle(body).transform, free.style.transform], was = at(), out = [], began = performance.now(), steps = window.__f.steps;
      ${act};
      for (let i = 0; i < 5; i++) await null; // the frames asked for by now come before those asked for here
      await new Promise((done) => { const step = () => { const now = at(); out.push([performance.now() - began, now[0] !== was[0], now[1] !== was[1], now[1], window.__f.steps - steps]); if (performance.now() - began > ${ms}) done(); else requestAnimationFrame(step); }; requestAnimationFrame(step); });
      return out;
    })()`);

// Sets the state of the finished one, and says whether its slime then stands.
const goes = (E, state) =>
  E(
    `(() => { const x = window.__f.all.finished; x.s.paint(window.__f.boxOf('finished', '${state}')); return x.el.classList.contains('m-paused'); })()`,
  );

// Whether the followers step again once `back` has been done.
async function shows(c, back, stepping = 'window.__f.frames > 2') {
  const { h, E } = c;
  await E(`window.__f.frames = window.__f.painted = 0`);
  await back();
  return h.until(stepping, 1500, 20);
}

/**
 * Checks that the followers of a slime that stands still rest and have its jumps and drinks; and that
 * out of the view, out of sight or in a hidden window nothing runs for them until they show again.
 */
export async function followers(c) {
  const { h, E, open, settled } = c;
  await open();
  await settled();
  const made = await E(THREE_FOLLOWERS);
  h.check(
    'followers: there is a design with a follower off the middle to check',
    !!made.item && made.parts.length === 3 && made.parts.every((n) => n > 0),
    JSON.stringify(made),
  );
  if (!made.item) return;
  h.check(
    'followers: with every slime of the page painted or standing nothing runs for them',
    await rested(E),
    JSON.stringify(await quiet(E)),
  );
  await jumpsAndDrinks(c);
  await handedBack(c, made);
  await rested(E);
  // One that goes on while nothing of it is shown moves nothing until it shows.
  await E(`window.__f.held = false`);
  await restsOutOfSight(c);
  await restsInAHiddenWindow(c);
  await E(`(() => { for (const x of Object.values(window.__f.all)) x.s.destroy(); window.__f.host.remove(); window.__f.unpaint(); })()`);
}

async function jumpsAndDrinks(c) {
  const { h, E } = c;
  for (const state of ['finished', 'failed', 'died']) {
    const jump = await moved(E, state, 'window.Mascots.celebrate(el)', 500);
    const body = jump.findIndex((x) => x[1]),
      free = jump.findIndex((x) => x[2]),
      step = jump.findIndex((x) => x[4]);
    h.check(
      'followers: a jump of a ' + state + ' slime has its resting followers in the same frame',
      body >= 0 && step === 0 && free >= 0 && free <= body + 1,
      'the body in frame ' + body + ', their first step in ' + step + ', the follower elsewhere in ' + free,
    );
    h.check('followers: after the jump of a ' + state + ' slime they rest again', await rested(E));
    // A swallow at 2.4 s of the drink, long after its start.
    const sip = await moved(
      E,
      state,
      `window.Mascots.drink(el, { at: 0, reach: 200, hold: 2700, back: 200, lean: 0, swallows: [2400] })`,
      2750,
    );
    const spots = new Set(sip.filter((x) => x[0] > 2400 && x[0] < 2700).map((x) => x[3])).size,
      first = sip.findIndex((x) => x[4]);
    h.check(
      'followers: a drink of a ' + state + ' slime has its resting followers in the first frame, and at a late swallow',
      first === 0 && spots > 4,
      'their first step in frame ' + first + ', ' + spots + ' places during the swallow',
    );
    h.check('followers: after the drink of a ' + state + ' slime they rest again', await rested(E));
  }
}

async function handedBack(c, made) {
  const { h, E } = c;
  // Handed back by the canvas after a while, they go on from where they were left: a step of their spring
  // towards their place, not all of the way at once.
  const handed = await E(`(async () => {
      const M = window.Mascots, frame = () => new Promise((done) => requestAnimationFrame(done));
      const el = M.create({ item: ${JSON.stringify(made.item)}, mood: 'calm', size: 60, seed: 'y', label: '' });
      window.__f.host.append(el);
      const free = el.querySelector('.m-free'), up = () => Number(free.style.transform.split(',')[1].slice(0, -3));
      await frame(); await frame();
      const hand = M.paint(el, { wake() {} });
      hand.take();
      hand.follow([1, 0, 0, 1, 0, -40], 0); // well above their place
      await new Promise((done) => setTimeout(done, 600));
      const frames = window.__f.frames;
      await new Promise((done) => setTimeout(done, 200));
      const stood = window.__f.frames === frames;
      hand.give();
      const from = up();
      for (let i = 0; i < 5; i++) await null;
      await frame();
      const out = { stood, from, then: up() };
      M.paint(el, null);
      M.destroy(el);
      el.remove();
      return out;
    })()`);
  h.check(
    'followers: handed back by the canvas they go on from where they were left',
    handed.stood && handed.from < -25 && handed.then < handed.from / 2,
    JSON.stringify(handed),
  );
}

async function restsOutOfSight(c) {
  const { h, E, go } = c;
  // Out of the view its card's picture says so (slime-skin.js), and nothing else holds it.
  const outOfView = (on) => E(`window.__f.all.finished.el.parentElement.classList.toggle('sl-off', ${on})`);
  await outOfView(true);
  const free = !(await goes(E, 'running')) && (await rested(E));
  h.check('followers: of a slime out of the view they rest, though it is not over', free);
  h.check('followers: ...and go on once it is back in the view', free && (await shows(c, () => outOfView(false))));
  await goes(E, 'finished');
  await rested(E);
  for (const [where, hash] of AWAY) {
    await go(hash);
    await rested(E);
    const paused = await goes(E, 'running');
    const q = await quiet(E, 900);
    h.check(
      'followers: with ' + where + ' nothing runs for them, though a slime goes on meanwhile',
      !paused && still(q),
      JSON.stringify(q),
    );
    h.check('followers: with ' + where + ', they go on once the diagram shows', await shows(c, () => E(`location.hash = '#/agents'`)));
    await goes(E, 'finished');
    await rested(E);
  }
}

async function restsInAHiddenWindow(c) {
  const { h, E } = c;
  // A hidden window draws no frame: those asked for wait until it shows.
  await E(`(() => { const f = window.__f, raf = window.requestAnimationFrame, waits = [];
      const hide = (v) => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => v }); document.dispatchEvent(new Event('visibilitychange')); };
      window.requestAnimationFrame = (g) => { if (g.name === 'springStep') f.asked = (f.asked || 0) + 1; return waits.push(g); };
      f.show = () => { f.waited = waits.map((g) => g.name); window.requestAnimationFrame = raf; delete document.hidden; document.dispatchEvent(new Event('visibilitychange')); waits.forEach((g) => raf(g)); };
      hide(true); })()`);
  await goes(E, 'running');
  const dark = await quiet(E, 900),
    asked = await E(`window.__f.asked || 0`);
  h.check('followers: with the window hidden no clock runs for them', !dark.clocks && asked <= 1, JSON.stringify({ ...dark, asked }));
  // Either clock: which of the two has the slime by then is a matter of which frame the canvas takes it on in.
  // The page's loop writes the follower's transform; the canvas moves the spot it draws it at.
  const follower = `[...window.__f.all.finished.el.querySelectorAll('.m-free')].find((n) => Math.abs(n.getAttribute('data-anchor').split(',')[0] - 60) > 8).style.transform`;
  const stood = await E(follower);
  await E(`window.__f.spots = new Set()`);
  const on = await shows(c, () => E(`window.__f.show()`), `${follower} !== ${JSON.stringify(stood)} || window.__f.spots.size > 2`);
  h.check(
    'followers: they go on once the window shows',
    on,
    on
      ? ''
      : await E(
          `JSON.stringify({ frames: window.__f.frames, painted: window.__f.painted, spots: window.__f.spots.size, asked: window.__f.asked || 0, waited: window.__f.waited, slime: window.__f.all.finished.el.getAttribute('class') })`,
        ),
  );
}
