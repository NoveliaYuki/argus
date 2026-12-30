#!/usr/bin/env node
// Headless browser checks of the logo's outfits, on the monitor
// page itself (the program serves no review page), driven with
// real mouse input over the DevTools protocol.
//
//   node test/browser/outfits.mjs [--out DIR] [--chrome PATH] [--only PART]
//
// --only clicks: the two clicks alone; --only bar: the jump of the bar's
// slime alone; --only app: the app's own logo alone; --only default: the
// outfits' rules with the default pack alone; --only example: with the
// example pack alone; --only packs: the plain pack and the drinks alone.
//
// It builds the program and starts it on a free 127.0.0.1 port with an
// invented team, the demo source and a configuration file of its own, and
// checks every rule below twice: with the built-in example pack (four
// outfits, clickable props, a prop that is a switch, the pack's own
// transitions for some changes and plain fades for the others) and with
// the built-in default pack, the app's own logo (its night, rain, cloudy
// and sunny outfits, the lemonade and the cocoa it drinks, the lamp and
// the umbrella as switches, the kite, and a scene of its own for every
// change):
//   - the setting: with logo.outfits off (the default) the live logo
//     wears nothing and nothing of the outfits is in the page, by day and
//     at night, in any weather; switched on in the file it applies on the
//     reload (no restart, no restart notice), and switched off again it
//     takes everything away;
//   - with it on, the outfit follows the night and the weather
//     (the weather as the program sends it, made up by the check): the
//     night outfit from 21:00 to 08:00 whatever the weather (the switch
//     exactly at 08:00 and 21:00), by day sunny when clear, cloudy when
//     cloudy or foggy, rain in rain, snow or a storm, none without a
//     reading; a lost connection changes only the face;
//   - every outfit at rest inside the logo's area at 1470x900,
//     1180x800, 800x900 and 390x844, through the breathing: every part the
//     pack gives the outfit drawn, every drawn shape inside the logo's
//     slot, on screen (within half a pixel; within a pixel while a prop's
//     click plays), clear of the program's name and the counters (a wash
//     that fades out measured where it shows);
//   - all twelve transitions, each started by the page's own rules
//     (a change of the clock or the weather), run and end in the right
//     outfit with the right face, nothing left moving or showing of the old
//     one; the pack's own scenes play their own steps (each part at its
//     moment for its time, the body too), the other changes are plain fades
//     (the old parts fade out, the new ones in, each moving by its
//     plainDrop); only transform and opacity move; under reduced motion a
//     change is a plain cross-fade (opacity only, under half a second) and
//     the props hold still;
//   - slow motion on the live logo (MascotOutfits.setRate): a change
//     started by the page's rules at 0.25x and 0.5x, a prop's click at
//     0.25x;
//   - the two clicks, with the real mouse: over each clickable prop the
//     hand and its tooltip, the slime not hovered; a click on the prop
//     (also on its edge nearest the slime) plays only the prop (no jump, no
//     hearts); a click on the slime (also on its edge nearest the prop, and
//     on a worn part beyond the body) only jumps (no prop); a prop that is
//     a switch turns to its other state (its tooltip and state change, the
//     part of its first state is hidden, one of the other shown) and back,
//     stays so while its outfit stays and comes back in its first state
//     with the outfit; a prop answers Enter from the keyboard; each prop's
//     reaction moves only by transform and opacity, about its own turning
//     points, inside the logo's area;
//   - THEMES.md, a part of one state of a switch ("switch", "when"): with
//     the switch off the props' layer says so (data-switch-<prop>="off"),
//     the pack's stylesheet hides the part, and a change of outfit leaving
//     that outfit (the pack's own scene with a step for the part, and a
//     plain fade where the pack has one) leaves the part alone while the
//     other parts move;
//   - the app's own logo (the default pack): the
//     lemonade and the cocoa clicked with the real mouse at the top bar's real 36 px, on a 2x and a 4x
//     screen, frozen every 20 ms: the straw's tip / the rim's point exactly
//     on the mouth's middle (under 0.05 units) the whole time they touch,
//     and only then; the drinking face only round that time; the level
//     dropping only while they touch, still on the way back, refilled once
//     home; the slime leaning toward the drink without leaving the floor
//     (no jump, no hearts); everything inside the logo's area; a click on
//     the slime meanwhile only jumps; reduced motion: at the mouth at once,
//     no lean, no swallow; "A last sip, then bed" (rain to night) drinks
//     the same way; the kite's string attached at both ends in every
//     sampled frame (at rest, the hover hop, the jump, every transition
//     into and out of the cloudy outfit) and the kite without a click; the
//     umbrella (closed when the outfit comes, the hand and its tooltip, a
//     click opens it over the head clear of the face and inside the area,
//     it rides the jump, a click or Enter folds and opens it, it folds when
//     the outfit changes, reduced motion); and the eight scenes to and from
//     no outfit;
//   - a pack without outfits (one of the check's own) with the setting on:
//     the logo stays plain (nothing drawn, no prop), its face still follows
//     the night and the weather and a click still jumps;
//   - and THEMES.md "Drinks", with a pack of its own that extends the
//     example (a juice box with a straw on the slime's left, a cup drunk
//     from its rim on its right, a scene with a last sip, the candle as a
//     switch that comes off): a real click on each brings the straw's tip
//     or the rim exactly to the mouth's middle while it touches (frozen
//     every 20 ms) and away from it otherwise, with the drinking face only
//     then (a whole-face cross-fade), the slime leaning toward it without
//     leaving the floor or jumping, inside the logo's area; a click on the
//     slime meanwhile only jumps; the scene drinks the same way; reduced
//     motion touches at once with no lean or swallow; "initial": "off" and
//     "hitOff"; slow motion slows a drink.
// The page's clock is set for each step, so it passes at any time of day.
// Needs Node 22+ and Chrome.

import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { Harness, sleep } from './lib/harness.mjs';

const STORE = `const S = await import('/app/store.js');`;
const SIZES = [
  [1470, 900],
  [1180, 800],
  [800, 900],
  [390, 844],
];
const OUTFITS = ['night', 'rain', 'cloudy', 'sunny'];
const PAIRS = [];
for (const a of OUTFITS) for (const b of OUTFITS) if (a !== b) PAIRS.push([a, b]);
// The page's clock and weather for each outfit (by the page's own rules).
const AT = { night: [23, 'clear'], rain: [12, 'rain'], cloudy: [12, 'cloudy'], sunny: [12, 'clear'], none: [12, ''] };
const FACE = { night: 'sleep', rain: 'sad', cloudy: 'bright', sunny: 'happy', none: 'bright' };

// An invented team and the setting; theme: the pack (default: the
// built-in example pack; null: none named, the built-in default pack).
function config(file, outfits, /** @type {{ builtin?: string, dir?: string } | null} */ theme = { builtin: 'example' }) {
  writeFileSync(
    file,
    JSON.stringify(
      Object.assign(
        {
          version: 1,
          source: { kind: 'demo' },
          logo: { outfits },
          bots: [
            { id: 'keeper', name: 'Keeper' },
            { id: 'scribe', name: 'Scribe', parent: 'keeper' },
            { id: 'runner', name: 'Runner', parent: 'scribe' },
          ],
        },
        theme ? { theme } : {},
      ),
    ),
  );
}

// Sets the page's clock to h:m:s local time (frozen) and its weather (a
// condition, or none), as the server would send it, and lets the page
// apply its rules at once.
const setScene = (h, m, s, cond, finish = true) => `(async () => {
  ${STORE}
  const d = new Date(); d.setHours(${h}, ${m}, ${s}, 0); window.__amFrozen = d.getTime();
  const st = JSON.parse(JSON.stringify(S.store.state));
  ${cond ? `st.weather = { label: 'Harbourtown', condition: '${cond}', mood: '', day: true, at: new Date().toISOString() };` : 'delete st.weather;'}
  S.inject('state', st);
  document.dispatchEvent(new Event('visibilitychange'));
  const logo = document.querySelector('.logo');
  const playing = logo.dataset.outfitPlaying || '';
  ${finish ? 'if (window.MascotOutfits) MascotOutfits.finish(logo);' : ''}
  return { outfit: logo.dataset.outfit || '', playing, mood: logo.dataset.logoMood, face: logo.dataset.face };
})()`;
const at = (name, finish = true) => setScene(AT[name][0], 0, 0, AT[name][1], finish);

// Everything of the outfits in the page.
const PRESENCE = `(() => { const logo = document.querySelector('.logo'); return {
  props: document.querySelectorAll('.mo-props').length, worn: logo.querySelectorAll('.mo-worn').length, act: logo.querySelectorAll('.mo-act').length,
  attr: logo.hasAttribute('data-outfit'), buttons: document.querySelectorAll('.mo-btn').length, scripts: !!window.MascotOutfits }; })()`;

// The pack's logo as the page has it.
const LOGO = `(() => { const t = Mascots.themeData(); return t && t.logo ? t.logo : {}; })()`;

// The parts of an outfit the pack draws at rest (a part that shows only in
// one state of a switch, only in the state the switch is in now).
const WANT = (o) => `(() => { const L = ${LOGO}, x = (L.outfits || {})[${JSON.stringify(o)}] || {}, logo = document.querySelector('.logo');
  return [...(x.worn || []), ...(x.props || [])].filter((q) => !q.switch || !q.when || (logo.getAttribute('data-switch-' + q.switch) || 'on') === q.when)
    .map((q) => ${JSON.stringify(o)} + '.' + q.name).sort(); })()`;

// How much of a node shows: its opacity times its ancestors' up to the
// mascot or the props' layer (0 when one of them is not displayed).
const SHOWN = `((n) => { let o = 1; for (let x = n; x && x.nodeType === 1; x = x.parentNode) { const cs = getComputedStyle(x);
  if (cs.display === 'none' || cs.visibility === 'hidden') return 0; o *= Number(cs.opacity); if (x.classList.contains('mo-props') || x.classList.contains('mascot')) break; } return o; })`;

// The drawn parts of the outfit at rest: every shape that shows (not
// hidden, not see-through), with its stroke, against the logo's slot, the
// window's top and the program's name and counters; and which parts of
// the outfit have a shape drawn.
const AREA = `(() => {
  const logo = document.querySelector('.logo');
  const outfit = logo.dataset.outfit;
  const slot = document.getElementById('logo-slot').getBoundingClientRect();
  const keep = ['.app-name', '.counters'].map((s) => document.querySelector(s)).filter(Boolean).map((n) => n.getBoundingClientRect()).filter((r) => r.width > 0);
  const k = logo.getBoundingClientRect().width / 120;
  const shown = ${SHOWN};
  const nodes = [...logo.querySelectorAll('.mo-worn .mo-o-' + outfit + ' *'), ...document.querySelectorAll('.mo-props .mo-o-' + outfit + ' *')].filter((n) => n instanceof SVGGeometryElement && shown(n) >= 0.02);
  // A shape filled with a radial gradient that fades out to nothing (a
  // wash, like a lamp's dim shade) is seen only within the circle of its
  // last stop that still shows: it is measured there.
  const seen = (n) => {
    const m = /^url\\(#([^)]+)\\)$/.exec(n.getAttribute('fill') || ''), g = m && n.ownerSVGElement && n.ownerSVGElement.getElementById(m[1]);
    if (!g || g.tagName !== 'radialGradient' || g.getAttribute('gradientUnits') !== 'userSpaceOnUse') return n.getBoundingClientRect();
    const op = (x) => (x.getAttribute('stop-opacity') == null ? 1 : Number(x.getAttribute('stop-opacity')));
    const off = (x) => { const v = x.getAttribute('offset') || '0'; return v.endsWith('%') ? parseFloat(v) / 100 : Number(v); };
    const stops = [...g.querySelectorAll('stop')], last = stops[stops.length - 1], lit = stops.filter((x) => op(x) > 0).pop();
    if (!last || op(last) !== 0 || !lit) return n.getBoundingClientRect();
    const rr = Number(g.getAttribute('r')) * off(lit), cx = Number(g.getAttribute('cx')), cy = Number(g.getAttribute('cy')), bb = n.getBBox();
    const x0 = Math.max(bb.x, cx - rr), y0 = Math.max(bb.y, cy - rr), x1 = Math.min(bb.x + bb.width, cx + rr), y1 = Math.min(bb.y + bb.height, cy + rr);
    const ctm = n.getScreenCTM(), pts = [[x0, y0], [x1, y0], [x0, y1], [x1, y1]].map(([x, y]) => new DOMPoint(x, y).matrixTransform(ctm));
    const xs = pts.map((q) => q.x), ys = pts.map((q) => q.y);
    return { left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys), width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) };
  };
  const bad = [], parts = new Set();
  let shapes = 0;
  for (const n of nodes) {
    const r = seen(n);
    if (!r.width && !r.height) continue;
    shapes++;
    const sw = (parseFloat(n.getAttribute('stroke-width')) || 0) / 2 * k;
    const b = { l: r.left - sw, t: r.top - sw, r: r.right + sw, b: r.bottom + sw };
    const part = n.closest('[data-part]').getAttribute('data-part');
    parts.add(part);
    if (b.l < slot.left - 0.5 || b.r > slot.right + 0.5 || b.t < slot.top - 0.5 || b.b > slot.bottom + 0.5) bad.push(part + ' outside the slot ' + JSON.stringify([b.l, b.t, b.r, b.b].map((v) => Math.round(v * 10) / 10)));
    // (On screen within half a pixel, and within a pixel while a prop's
    // click plays (PROP_FRAMES): the app's own umbrella, held open over the
    // head, has the knob of its tip about 0.3 px above the top edge at the
    // top bar's size, and as it springs open about 0.3 px more.)
    if (b.t < -(window.__moAboveTol || 0.5)) bad.push(part + ' above the window ' + (Math.round(b.t * 100) / 100) + ' px');
    for (const q of keep) if (b.l < q.right && b.r > q.left && b.t < q.bottom && b.b > q.top) bad.push(part + ' over the top bar text');
  }
  return { outfit, shapes, parts: [...parts].sort(), bad: [...new Set(bad)].slice(0, 6), slot: [slot.left, slot.top, slot.width, slot.height] };
})()`;

// Where to click: the prop's button (its middle, and its edge nearest the
// slime), the slime's body edge nearest the prop and the middle of the
// body (both found with the mascot's own hit test); and, for an outfit
// with worn parts, a point of what it wears beyond the body (searched on
// the whole box).
const SPOTS = (prop) => `(() => {
  const logo = document.querySelector('.logo');
  const m = logo.getBoundingClientRect(), k = m.width / 120;
  const body = [m.left + 58.8 * k, m.top + 72 * k];
  let mid = null, edge = null, slime = null;
  const btn = ${JSON.stringify(prop)} ? document.querySelector('.mo-btn-' + ${JSON.stringify(prop)}) : null;
  if (btn) {
    const b = btn.getBoundingClientRect();
    mid = [b.left + b.width / 2, b.top + b.height / 2];
    // From the button's middle toward the body's middle: the last point in
    // the button, then the first point on the slime.
    const inBtn = (x, y) => x > b.left + 0.6 && x < b.right - 0.6 && y > b.top + 0.6 && y < b.bottom - 0.6 && document.elementFromPoint(x, y) === btn;
    for (let t = 0; t <= 1; t += 0.002) {
      const x = mid[0] + (body[0] - mid[0]) * t, y = mid[1] + (body[1] - mid[1]) * t;
      if (inBtn(x, y)) edge = [x, y];
      else if (!slime && Mascots.hitTest(logo, x, y, 0) && document.elementFromPoint(x, y) && logo.contains(document.elementFromPoint(x, y))) { slime = [x, y]; break; }
    }
    if (slime) { const dx = body[0] - mid[0], dy = body[1] - mid[1], l = Math.hypot(dx, dy); slime = [slime[0] + dx / l * 0.8, slime[1] + dy / l * 0.8]; }
  }
  // A worn part beyond the body: a point of its resting shape (the slime's
  // hit test uses the resting shapes, so that it never flickers while the
  // slime breathes) that is on no part of the body or of the logo's item,
  // 2.5 units clear, which the slime's own hit test counts.
  const svg = logo.querySelector('svg'), sr = svg.getBoundingClientRect(), u = sr.width / 120;
  const shapes = (sel) => [...logo.querySelectorAll(sel)].filter((n) => n instanceof SVGGeometryElement).map((n) => {
    let mtx = new DOMMatrix();
    const chain = [];
    for (let x = n; x && x !== svg; x = x.parentNode) chain.unshift(x);
    for (const c of chain) { const t = c.transform && c.transform.baseVal; const one = t && t.numberOfItems ? t.consolidate() : null; if (one) mtx = mtx.multiply(DOMMatrix.fromMatrix(one.matrix)); }
    return { n, inv: mtx.inverse() };
  });
  const worn = shapes('.mo-worn .m-worn *'), solid = shapes('.m-jelly > path:first-child, .m-item *, .m-float *');
  const inAny = (list, ux, uy) => list.some((s) => { const p = new DOMPoint(ux, uy).matrixTransform(s.inv); return s.n.isPointInFill(p) || s.n.isPointInStroke(p); });
  let wornAt = null;
  if (worn.length) {
    search: for (let uy = -10; uy <= 125; uy += 1) for (let ux = -15; ux <= 135; ux += 1) {
      if (!inAny(worn, ux, uy)) continue;
      if (![[0, 0], [2.5, 0], [-2.5, 0], [0, 2.5], [0, -2.5]].every(([dx, dy]) => !inAny(solid, ux + dx, uy + dy))) continue;
      const x = sr.left + ux * u, y = sr.top + uy * u, hit = document.elementFromPoint(x, y);
      if (Mascots.hitTest(logo, x, y, 0) && hit && logo.contains(hit)) { wornAt = [x, y]; break search; }
    }
  }
  return { mid, edge, slime, body, worn: wornAt, wornParts: worn.length, gap: edge && slime ? Math.hypot(slime[0] - edge[0], slime[1] - edge[1]) : null };
})()`;

// The events since the last look (and clears them), and the slime's and
// the props' state now.
const EVENTS = `(() => { const out = window.__moEvents || []; window.__moEvents = []; const logo = document.querySelector('.logo'); const layer = document.querySelector('.mo-props');
  const moving = layer ? [...layer.querySelectorAll('*'), ...logo.querySelectorAll('.mo-worn *')].flatMap((n) => n.getAnimations()).filter((a) => !(a instanceof CSSAnimation) && a.playState === 'running'
    && (!(a instanceof CSSTransition) || ['transform', 'opacity'].includes(a.transitionProperty))).length : 0;
  const sw = (n) => Object.fromEntries([...n.attributes].filter((a) => a.name.startsWith('data-switch-')).map((a) => [a.name.slice(12), a.value]));
  return { events: out, joy: logo.classList.contains('m-joy'), hearts: logo.querySelectorAll('.m-hearts > *').length, switches: sw(logo), layerSwitches: layer ? sw(layer) : {},
    over: logo.classList.contains('m-over'), prop: layer ? layer.getAttribute('data-prop-playing') || '' : '', moving }; })()`;

// The property names the outfits' own animations (Web Animations, not the
// CSS idle motion) change, on the logo and its props.
const KEYS = `(() => {
  const all = [...document.querySelector('.logo').querySelectorAll('*'), ...document.querySelectorAll('.mo-props *')].flatMap((n) => n.getAnimations())
    .filter((a) => !(a instanceof CSSAnimation) && !(a instanceof CSSTransition) && a.effect && a.effect.target && a.effect.target.closest('.mo-worn, .mo-act, .mo-props'));
  return [...new Set(all.flatMap((a) => a.effect.getKeyframes().flatMap((f) => Object.keys(f))))].filter((k) => !['offset', 'easing', 'composite', 'computedOffset'].includes(k)).sort();
})()`;

// A prop's reaction (its click), frozen at twelve moments: what it
// animates, whether every part stays inside the logo's area, and how far
// the turning point of each part that only turns or scales moves (it must
// stay where the pack puts it).
const PROP_FRAMES = (prop) => `(async () => {
  const logo = document.querySelector('.logo'), layer = document.querySelector('.mo-props');
  const def = (${LOGO}.props || {})[${JSON.stringify(prop)}] || {};
  const k = logo.getBoundingClientRect().width / 120;
  const waapi = () => [...layer.querySelectorAll('*')].flatMap((n) => n.getAnimations()).filter((a) => !(a instanceof CSSAnimation) && !(a instanceof CSSTransition));
  // (The steps that only turn or scale, about a turning point of the pack;
  // not inside a drink, which is carried to the mouth as a whole.)
  const turning = (def.steps || []).filter((s) => def.origins && def.origins[s.target] && (s.keyframes || []).every((f) => !f.transform || !/translate/.test(f.transform)))
    .map((s) => ({ node: layer.querySelector('.mo-o-' + def.outfit + ' .' + s.target), at: def.origins[s.target] }))
    .filter((p) => !(p.node && def.drink && p.node.closest('.' + def.drink.carry)));
  const pivots = turning.filter((p) => p.node);
  const where = (p) => { const q = new DOMPoint(p.at[0], p.at[1]).matrixTransform(p.node.getScreenCTM()); return [q.x, q.y]; };
  const rest = pivots.map(where);
  window.__moAboveTol = 1;
  MascotOutfits.poke(logo, ${JSON.stringify(prop)});
  // (A switch without steps moves by its stylesheet's transitions, in the
  // props' layer and on the worn parts.)
  let anims = waapi();
  if (!anims.length && !(def.steps || []).length) anims = [...layer.querySelectorAll('*'), ...logo.querySelectorAll('.mo-worn *')].flatMap((n) => n.getAnimations()).filter((a) => a instanceof CSSTransition);
  const keys = [...new Set(anims.flatMap((a) => a.effect.getKeyframes().flatMap((f) => Object.keys(f))))].filter((x) => !['offset', 'easing', 'composite', 'computedOffset'].includes(x)).sort();
  const end = Math.max(...anims.map((a) => a.effect.getComputedTiming().endTime));
  anims.forEach((a) => a.pause());
  const bad = [];
  let drift = 0, turned = 0;
  for (let i = 1; i <= 12; i++) {
    anims.forEach((a) => { a.currentTime = end * i / 13; });
    await new Promise((r) => requestAnimationFrame(r));
    bad.push(...${AREA}.bad);
    pivots.forEach((p, j) => {
      const q = where(p);
      drift = Math.max(drift, Math.hypot(q[0] - rest[j][0], q[1] - rest[j][1]) / k);
      const m = p.node.getScreenCTM();
      turned = Math.max(turned, Math.abs(Math.atan2(m.b, m.a)) * 180 / Math.PI);
    });
  }
  anims.forEach((a) => a.cancel());
  delete window.__moAboveTol;
  return { n: anims.length, keys, end: Math.round(end), bad: [...new Set(bad)].slice(0, 4), turning: turning.length, pivots: pivots.length, drift: Math.round(drift * 100) / 100, turned: Math.round(turned) };
})()`;
const LISTEN = `(() => { if (window.__moListening) return true; window.__moListening = true; window.__moEvents = [];
  document.addEventListener('mascotclick', () => window.__moEvents.push('jump'));
  document.addEventListener('outfitprop', (e) => window.__moEvents.push('prop:' + e.detail.prop));
  return true; })()`;

const drop = (t) => {
  const m = /translate\(\s*0(?:px)?\s*,\s*(-?[\d.]+)px\s*\)/.exec(t || '');
  return m ? Number(m[1]) : null;
};

async function offByDefault(ctx) {
  const { h, E, P } = ctx;
  const offRows = [];
  for (const name of ['sunny', 'rain', 'night']) {
    const r = await E(at(name));
    offRows.push(Object.assign(r, await E(PRESENCE)));
  }
  h.check(
    P +
      'with logo.outfits off the live logo wears no outfit and nothing of it is in the page (by day in any weather and at night); its mood still follows',
    offRows.every((r) => !r.props && !r.worn && !r.act && !r.attr && !r.buttons && r.scripts) &&
      offRows[0].mood === 'happy' &&
      offRows[1].mood === 'sad' &&
      offRows[2].mood === 'sleeping',
    JSON.stringify(offRows),
  );
}

async function switchedOnByTheFile(ctx) {
  const { h, E, P, cfg, theme } = ctx;
  await E(
    `window.__amFrozen = null; window.__amShift = 0; (async () => { ${STORE} const d = new Date(); d.setHours(23, 0, 0, 0); window.__amFrozen = d.getTime(); document.dispatchEvent(new Event('visibilitychange')); })()`,
  );
  config(cfg, true, theme);
  const loads0 = await E(`Number(sessionStorage.getItem('check.loads'))`);
  const onAfterReload = await h.until(
    `(async () => { ${STORE} return !!S.store.snapshot.app.features.logoOutfits && document.querySelector('.logo').dataset.outfit === 'night'; })()`,
    30000,
    200,
  );
  const onState = await E(
    `(async () => { ${STORE} return { notices: (S.store.state.notices || []).map((n) => n.id), loads: Number(sessionStorage.getItem('check.loads')), presence: ${PRESENCE} }; })()`,
  );
  h.check(
    P +
      'switching logo.outfits on in the configuration applies on the reload (no restart, the page not reloaded): the logo wears the night outfit at 23:00',
    onAfterReload &&
      !onState.notices.includes('restart') &&
      onState.loads === loads0 &&
      onState.presence.props === 1 &&
      onState.presence.worn === 1,
    JSON.stringify(onState),
  );
}

async function dressesTheLogo(ctx) {
  const { h, E, P } = ctx;
  const logoDef = await E(LOGO);
  const props = await E(`MascotOutfits.props`);
  const available = await E(`MascotOutfits.available()`);
  const propOf = Object.fromEntries(props.map((p) => [p.outfit, p]));
  const switches = props.filter((p) => p.switch);
  h.check(
    P +
      `it dresses the logo: ${available.length} outfits, ${props.length} clickable props (${switches.length} a switch), ${Object.keys(logoDef.transitions || {}).length} transitions of its own`,
    available.join() === OUTFITS.join() && props.length >= 2 && switches.length >= 1 && Object.keys(logoDef.transitions || {}).length >= 1,
    JSON.stringify({ available, props }),
  );

  Object.assign(ctx, { logoDef, props, propOf, switches });
}

async function followsNightAndWeather(ctx) {
  const { h, E, P } = ctx;
  const rules = [
    [[12, 0, 0, 'clear'], 'sunny'],
    [[12, 0, 0, 'cloudy'], 'cloudy'],
    [[12, 0, 0, 'fog'], 'cloudy'],
    [[12, 0, 0, 'rain'], 'rain'],
    [[12, 0, 0, 'snow'], 'rain'],
    [[12, 0, 0, 'storm'], 'rain'],
    [[23, 0, 0, 'clear'], 'night'],
    [[3, 0, 0, 'rain'], 'night'],
    [[7, 59, 59, 'clear'], 'night'],
    [[8, 0, 0, 'clear'], 'sunny'],
    [[20, 59, 59, 'cloudy'], 'cloudy'],
    [[21, 0, 0, 'cloudy'], 'night'],
    [[12, 0, 0, ''], 'none'],
    [[22, 0, 0, ''], 'night'],
  ];
  const got = [];
  for (const [[hh, mm, ss, cond], want] of rules) {
    const r = await E(setScene(hh, mm, ss, cond));
    got.push({ when: hh + ':' + mm + ':' + ss + ' ' + (cond || 'no reading'), want, outfit: r.outfit, face: r.face });
  }
  h.check(
    P +
      'with outfits on, the outfit follows the night (21:00 to 08:00, whatever the weather, switching exactly at 08:00 and 21:00) and the weather by day (clear: sunny; cloudy or fog: cloudy; rain, snow or storm: rain; no reading: none)',
    got.every((g) => g.outfit === g.want),
    JSON.stringify(got.filter((g) => g.outfit !== g.want)),
  );
  h.check(
    P + "each outfit shows its weather's face (night asleep, rain sad, cloudy the working face, sunny happy)",
    got.every((g) => g.face === FACE[g.want] || g.want === 'none'),
    JSON.stringify(got.map((g) => g.want + ':' + g.face)),
  );
}

async function partsReader(ctx) {
  const { logoDef } = ctx;
  // Every part a pack gives an outfit.
  const partsOf = (o) => [...(logoDef.outfits[o].worn || []), ...(logoDef.outfits[o].props || [])];

  Object.assign(ctx, { partsOf });
}

async function restsInsideTheArea(ctx) {
  const { h, E, P } = ctx;
  for (const [w, hgt] of SIZES) {
    await h.viewport(w, hgt);
    await sleep(400);
    const rows = [];
    for (const name of OUTFITS) {
      await E(at(name));
      const want = await E(WANT(name));
      let bad = [],
        parts = [];
      for (let i = 0; i < 5; i++) {
        const r = await E(AREA);
        if (r.parts.length > parts.length) parts = r.parts;
        bad = bad.concat(r.bad);
        await sleep(450);
      }
      rows.push({ name, want, parts, bad: [...new Set(bad)].slice(0, 4) });
    }
    h.check(
      P +
        `at ${w}x${hgt} every outfit at rest (sampled through its breathing) draws every part the pack gives it, all inside the logo's area, on screen, clear of the top bar's text`,
      rows.every((r) => r.want.length > 0 && JSON.stringify(r.parts) === JSON.stringify(r.want) && !r.bad.length),
      JSON.stringify(rows.filter((r) => r.bad.length || JSON.stringify(r.parts) !== JSON.stringify(r.want) || !r.want.length)),
    );
    if (w === 1470) await h.shot('outfits-1470');
  }
  await h.viewport(1470, 900);
  await sleep(300);
}

async function switchedPartsInArea(ctx) {
  const { h, E, P, logoDef, switches } = ctx;
  // A switch in its other state, drawn: what shows then stays inside the
  // area too.
  for (const p of switches) {
    await E(at(p.outfit));
    await E(`MascotOutfits.poke(document.querySelector('.logo'), ${JSON.stringify(p.name)})`);
    await sleep(700);
    const want = await E(WANT(p.outfit));
    const offArea = await E(AREA);
    await E(`MascotOutfits.poke(document.querySelector('.logo'), ${JSON.stringify(p.name)})`);
    await sleep(500);
    h.check(
      P +
        `with the ${p.name} switched ${flip(initialOf(logoDef.props[p.name]))}, the ${p.outfit} outfit draws the parts it shows then (${want.join(', ')}), inside the logo's area`,
      JSON.stringify(offArea.parts) === JSON.stringify(want) && !offArea.bad.length,
      JSON.stringify(offArea),
    );
  }
}

async function twelveTransitions(ctx) {
  const { h, E, P, logoDef, partsOf } = ctx;
  const list = await E(`MascotOutfits.transitions()`);
  // (The pack's scenes between two of the four outfits; those from and to
  // no outfit, "none", are checked with the app's own logo below.)
  const own = Object.keys(logoDef.transitions || {})
    .filter((k) => k.split('>').every((o) => OUTFITS.includes(o)))
    .sort();
  const labels = await E(`MascotOutfits.labels`);
  // The parts that show in a switch's state ("switch" and "when"): every
  // part but those of the switch's other state.
  const shownIn = (o, states = {}) =>
    partsOf(o).filter((q) => !q.switch || !q.when || (states[q.switch] || initialOf(logoDef.props[q.switch])) === q.when);
  const listBad = list.filter((t) => {
    const key = t.from + '>' + t.to,
      def = (logoDef.transitions || {})[key];
    if (t.own !== !!def) return true;
    if (def) return t.name !== def.name || t.ms !== def.ms || JSON.stringify(t.parts) !== JSON.stringify(def.steps.map((s) => s.part));
    // A plain fade: every part of both outfits, named "<From> to <to>".
    const both = [...partsOf(t.from).map((q) => t.from + '.' + q.name), ...partsOf(t.to).map((q) => t.to + '.' + q.name)];
    return (
      t.name !== labels[t.from] + ' to ' + labels[t.to].toLowerCase() || JSON.stringify([...t.parts].sort()) !== JSON.stringify(both.sort())
    );
  });
  h.check(
    P +
      `there are twelve transitions, each with its own name, each 0.8 to 1.6 s long: the pack's own scenes (${own.join(', ')}) with their steps, and a plain fade of every part of both outfits for the others`,
    list.length === 12 &&
      new Set(list.map((t) => t.name)).size === 12 &&
      list.every((t) => t.ms >= 800 && t.ms <= 1600) &&
      JSON.stringify(
        list
          .filter((t) => t.own)
          .map((t) => t.from + '>' + t.to)
          .sort(),
      ) === JSON.stringify(own) &&
      !listBad.length,
    JSON.stringify(listBad.length ? listBad : list.map((t) => [t.from + '>' + t.to, t.name, t.ms, t.own])),
  );
  Object.assign(ctx, { list, own, shownIn });
}

async function packStepsMissing(ctx, from, to, begun, def, scene) {
  const { shownIn } = ctx;
  const showing = [...shownIn(from), ...shownIn(to)].map((q) => q.name);
  for (const s of def.steps) {
    // (A part of a switch's state that does not show is left alone.)
    if (s.part !== 'act' && !s.part.startsWith('fx.') && !showing.includes(s.part.split('.')[1])) continue;
    if (!begun.anims.some((a) => a.part === s.part && a.at === s.at && a.ms === s.ms && a.n === s.keyframes.length))
      scene.push('no step of ' + s.part + ' at ' + s.at + ' ms for ' + s.ms + ' ms');
  }
}

async function oldPartsNotFadingOut(ctx, from, begun, scene) {
  const { shownIn } = ctx;
  for (const q of shownIn(from)) {
    const a = begun.anims.find((x) => x.part === from + '.' + q.name),
      d = q.plainDrop == null ? -12 : q.plainDrop;
    if (!a || Number(a.first[0]) !== 1 || Number(a.last[0]) !== 0 || drop(a.last[1]) !== d)
      scene.push(from + '.' + q.name + ' does not fade out by ' + d + ': ' + JSON.stringify(a));
  }
}

async function newPartsNotFadingIn(ctx, to, begun, scene) {
  const { shownIn } = ctx;
  for (const q of shownIn(to)) {
    const a = begun.anims.find((x) => x.part === to + '.' + q.name),
      d = q.plainDrop == null ? -12 : q.plainDrop;
    if (!a || Number(a.first[0]) !== 0 || Number(a.last[0]) !== 1 || drop(a.first[1]) !== d)
      scene.push(to + '.' + q.name + ' does not fade in from ' + d + ': ' + JSON.stringify(a));
  }
}

async function stepsNotPlayed(ctx, from, to, begun, def) {
  // What the scene must play: the pack's steps, or every part fading.
  const scene = [];
  if (def) {
    await packStepsMissing(ctx, from, to, begun, def, scene);
  } else {
    await oldPartsNotFadingOut(ctx, from, begun, scene);
    await newPartsNotFadingIn(ctx, to, begun, scene);
  }
  return scene;
}

async function oneTransition(ctx, from, to, runs) {
  const { E, logoDef, shownIn } = ctx;
  await E(at(from));
  await sleep(150);
  const start = await E(at(to, false));
  // Right after the change every part of both outfits has its move (the
  // old ones out, the new ones in), as the pack's scene or the plain
  // fade says; half way something still moves.
  const begun = await E(`(() => {
      const logo = document.querySelector('.logo');
      // (The parts that show: a part of a switch's other state is left alone.)
      const showing = ${JSON.stringify([...shownIn(from), ...shownIn(to)].map((q) => q.name))};
      const parts = (o) => [...logo.querySelectorAll('.mo-o-' + o + ' > [data-part]'), ...document.querySelectorAll('.mo-props .mo-o-' + o + ' > [data-part]')]
        .filter((n) => showing.includes(n.getAttribute('data-part').split('.')[1]));
      const moved = (o) => parts(o).filter((n) => n.getAnimations().length > 0).length;
      const anims = [...logo.querySelectorAll('[data-part]'), ...document.querySelectorAll('.mo-props [data-part]')].flatMap((n) => n.getAnimations()
        .filter((a) => !(a instanceof CSSAnimation) && !(a instanceof CSSTransition)).map((a) => {
          const t = a.effect.getTiming(), f = a.effect.getKeyframes();
          return { part: n.getAttribute('data-part'), at: t.delay, ms: t.duration, n: f.length, first: [f[0].opacity, f[0].transform || ''], last: [f[f.length - 1].opacity, f[f.length - 1].transform || ''] };
        }));
      return { from: moved('${from}'), fromAll: parts('${from}').length, to: moved('${to}'), toAll: parts('${to}').length, info: MascotOutfits.info(logo), anims };
    })()`);
  const keys = await E(KEYS);
  const ms = begun.info.playing ? begun.info.playing.ms : 0;
  const def = (logoDef.transitions || {})[from + '>' + to];
  const scene = await stepsNotPlayed(ctx, from, to, begun, def);
  await sleep(ms / 2);
  const mid = await E(`(() => {
      const logo = document.querySelector('.logo');
      const running = [...logo.querySelectorAll('[data-part]'), ...document.querySelectorAll('.mo-props [data-part]')]
        .filter((n) => n.getAnimations().some((a) => a.playState === 'running')).length;
      return { running, prev: logo.dataset.outfitPrev || '' };
    })()`);
  mid.from = begun.from === begun.fromAll ? begun.from : 0;
  mid.to = begun.to === begun.toAll ? begun.to : 0;
  await sleep(ms / 2 + 350);
  const end = await E(`(() => {
      const logo = document.querySelector('.logo'), layer = document.querySelector('.mo-props');
      const shown = (o) => [...logo.querySelectorAll('.mo-worn .mo-o-' + o), ...layer.querySelectorAll('.mo-o-' + o)].every((g) => getComputedStyle(g).display !== 'none');
      const hidden = (o) => [...logo.querySelectorAll('.mo-worn .mo-o-' + o), ...layer.querySelectorAll('.mo-o-' + o)].every((g) => getComputedStyle(g).display === 'none');
      const still = [...logo.querySelectorAll('[data-part]'), ...layer.querySelectorAll('[data-part]')].every((n) => n.getAnimations().length === 0);
      const opaque = [...logo.querySelectorAll('.mo-worn .mo-o-${to} > [data-part]'), ...layer.querySelectorAll('.mo-o-${to} > [data-part]')].every((n) => getComputedStyle(n).opacity === '1');
      return { outfit: logo.dataset.outfit, layer: layer.dataset.outfit, prev: logo.dataset.outfitPrev || '', playing: logo.dataset.outfitPlaying || '', shownTo: shown('${to}'), hiddenFrom: hidden('${from}'), still, opaque, face: logo.dataset.face, worn: logo.querySelectorAll('.m-worn').length };
    })()`);
  runs.push({ pair: from + '>' + to, own: !!def, started: start.playing, ms, mid, end, keys, scene });
}

async function runEveryTransition(ctx) {
  const runs = [];
  for (const [from, to] of PAIRS) {
    await oneTransition(ctx, from, to, runs);
  }
  return runs;
}

function startedAndMoved(r) {
  return (
    r.started === r.pair &&
    r.ms >= 800 &&
    r.ms <= 1600 &&
    r.mid.from > 0 &&
    r.mid.to > 0 &&
    r.mid.running > 0 &&
    r.mid.prev === r.pair.split('>')[0]
  );
}

function endedClean(r) {
  return (
    r.end.outfit === r.pair.split('>')[1] &&
    r.end.layer === r.end.outfit &&
    !r.end.prev &&
    !r.end.playing &&
    r.end.shownTo &&
    r.end.hiddenFrom &&
    r.end.still &&
    r.end.opaque &&
    r.end.face === FACE[r.end.outfit] &&
    r.end.worn === 1
  );
}

async function judgeTheRuns(ctx, runs) {
  const { h, P, own } = ctx;
  const otherKeys = runs.filter((r) => !r.keys.length || r.keys.some((x) => x !== 'opacity' && x !== 'transform'));
  h.check(
    P + 'the twelve transitions animate nothing but transform and opacity',
    runs.length === 12 && !otherKeys.length,
    JSON.stringify(otherKeys.map((r) => [r.pair, r.keys])),
  );
  const badRuns = runs.filter((r) => !(startedAndMoved(r) && endedClean(r)));
  h.check(
    P +
      'each of the twelve transitions starts when the night or the weather changes, moves parts of both outfits half way, and ends in the right outfit with its face, nothing of the old one left',
    runs.length === 12 && !badRuns.length,
    JSON.stringify(badRuns.slice(0, 3)),
  );
  const ownRuns = runs.filter((r) => r.own),
    plainRuns = runs.filter((r) => !r.own);
  h.check(
    P +
      `the pack's own scenes (${ownRuns.map((r) => r.pair).join(', ')}) play each of their steps: its part at its moment, for its time, through its keyframes`,
    ownRuns.length === own.length && ownRuns.every((r) => !r.scene.length),
    JSON.stringify(ownRuns.filter((r) => r.scene.length).map((r) => [r.pair, r.scene.slice(0, 3)])),
  );
  h.check(
    P +
      `the other ${plainRuns.length} changes are plain fades: every part of the old outfit fades out and every part of the new one in, each moving by its plainDrop`,
    plainRuns.length === 12 - own.length && plainRuns.every((r) => !r.scene.length),
    JSON.stringify(plainRuns.filter((r) => r.scene.length).map((r) => [r.pair, r.scene.slice(0, 3)])),
  );
}

async function faceChangesOnTheWay(ctx) {
  const { h, E, P } = ctx;
  // The face is changed by the transition, with the mascot's cross-fade.
  await E(at('sunny'));
  const faceTiming = await E(`document.querySelector('.logo').dataset.face`);
  await E(setScene(23, 0, 0, 'clear', false));
  const early = await E(`document.querySelector('.logo').dataset.face`);
  await sleep(1900);
  const late = await E(`document.querySelector('.logo').dataset.face`);
  h.check(
    P + 'the face changes during the transition (sunny to night: still happy at its start, asleep at its end)',
    faceTiming === 'happy' && early === 'happy' && late === 'sleep',
    JSON.stringify({ faceTiming, early, late }),
  );
}

async function slowMotionHeld(ctx, pair, slowMs, slowProp, q25, q50, qp) {
  const { h, P } = ctx;
  h.check(
    P +
      `slow motion: on the live logo a change (${pair}, ${(slowMs / 1000).toFixed(2)} s) started by the page's rules plays at 0.25x (still running after ${((slowMs * 1.5) / 1000).toFixed(1)} s) and at 0.5x, and the ${slowProp.name}'s click at 0.25x`,
    q25.playing === pair &&
      q25.rates.join() === '0.25' &&
      q25.later === pair &&
      q50.playing === pair &&
      q50.rates.join() === '0.5' &&
      q50.later === pair &&
      qp.prop === slowProp.name &&
      qp.rates.join() === '0.25',
    JSON.stringify({ q25, q50, qp }),
  );
}

async function slowMotion(ctx) {
  const { E, logoDef, props, list, own } = ctx;
  // Slow motion on the live logo (MascotOutfits.setRate, as tools that
  // show the outfits outside the live page use it): a change started by the page's own rules, slowed as
  // it starts, plays at 0.25x, then at 0.5x, and a prop's click at 0.25x.
  const slowPair = (own[0] || PAIRS.map((q) => q.join('>'))[0]).split('>');
  const slowMs = (list.find((t) => t.from === slowPair[0] && t.to === slowPair[1]) || {}).ms || 1000;
  const rateRun = async (rate, wait) => {
    await E(`MascotOutfits.setRate(document.querySelector('.logo'), 1); true`);
    await E(at(slowPair[0]));
    await E(at(slowPair[1], false));
    await E(`MascotOutfits.setRate(document.querySelector('.logo'), ${rate}); true`);
    await sleep(200);
    const r = await E(`(() => { const logo = document.querySelector('.logo'), i = MascotOutfits.info(logo);
      const rates = [...new Set([...logo.querySelectorAll('[data-part]'), ...document.querySelectorAll('.mo-props [data-part]')].flatMap((n) => n.getAnimations()
        .filter((a) => !(a instanceof CSSAnimation) && !(a instanceof CSSTransition)).map((a) => a.playbackRate)))];
      return { playing: i.playing ? i.playing.from + '>' + i.playing.to : '', rates }; })()`);
    await sleep(wait);
    r.later = await E(
      `(() => { const i = MascotOutfits.info(document.querySelector('.logo')); return i.playing ? i.playing.from + '>' + i.playing.to : ''; })()`,
    );
    return r;
  };
  const q25 = await rateRun(0.25, slowMs * 1.5);
  await sleep(slowMs * 2.5 + 400);
  const q50 = await rateRun(0.5, slowMs * 1.2);
  await sleep(slowMs * 0.8 + 400);
  const pair = slowPair.join('>');
  const slowProp = props.find((q) => !q.switch) || props[0];
  await E(at(slowProp.outfit));
  await E(`MascotOutfits.setRate(document.querySelector('.logo'), 0.25); true`);
  await sleep(200);
  await E(`MascotOutfits.poke(document.querySelector('.logo'), ${JSON.stringify(slowProp.name)}); true`);
  await sleep(150);
  const qp =
    await E(`(() => { const m = document.querySelector('.logo'); const rates = [...new Set([...m.nextElementSibling.querySelectorAll('*'), ...m.querySelectorAll('*')].flatMap((n) => n.getAnimations())
    .filter((a) => !(a instanceof CSSAnimation) && !(a instanceof CSSTransition)).map((a) => a.playbackRate))]; return { rates, prop: MascotOutfits.info(m).prop }; })()`);
  await sleep(((logoDef.props[slowProp.name] || {}).ms || 1000) * 4 + 300);
  await E(`MascotOutfits.setRate(document.querySelector('.logo'), 1); true`);
  await slowMotionHeld(ctx, pair, slowMs, slowProp, q25, q50, qp);
}

async function changesAndAreas(ctx) {
  await restsInsideTheArea(ctx);
  await switchedPartsInArea(ctx);
  await twelveTransitions(ctx);
  const runs = await runEveryTransition(ctx);
  await judgeTheRuns(ctx, runs);
  await faceChangesOnTheWay(ctx);
  await slowMotion(ctx);
}

async function pointingAtProp(ctx, outfit, prop, p, spots) {
  const { h, E, P, logoDef } = ctx;
  await E(EVENTS);
  // Pointing at the prop: the hand, its tooltip, the slime not hovered.
  await h.move(700, 500, 2);
  await sleep(150);
  await h.move(spots.mid[0], spots.mid[1], 5);
  await sleep(650);
  const hover =
    await E(`(() => { const b = document.querySelector('.mo-btn-${prop}'); const t = document.getElementById('tooltip'); const logo = document.querySelector('.logo');
        return { cursor: getComputedStyle(b).cursor, tip: b.getAttribute('data-tip') || '', label: b.getAttribute('aria-label') || '', shown: !!(t && !t.hidden && t.classList.contains('show')), text: t ? t.textContent : '', over: logo.classList.contains('m-over'), hit: document.elementFromPoint(${spots.mid[0]}, ${spots.mid[1]}) === b }; })()`);
  // (A switch that comes off says what a click does then: its tipOff.)
  const tip0 = p.switch && initialOf(logoDef.props[prop]) === 'off' ? logoDef.props[prop].tipOff : p.tip;
  // The pointer is told the thing's name alone; the whole text is its label.
  const name0 = String(tip0).split(':')[0];
  h.check(
    P + `${outfit}: pointing at the ${prop} shows the hand and its tooltip ("${name0}"), the slime is not hovered`,
    hover.cursor === 'pointer' &&
      hover.tip === name0 &&
      hover.label === tip0 &&
      hover.shown &&
      hover.text === name0 &&
      !hover.over &&
      hover.hit,
    JSON.stringify(hover),
  );
}

async function clickPropTwice(ctx, prop, p, spots, def, wait) {
  const { h, E } = ctx;
  const sw0 = (await E(EVENTS)).switches[prop];
  await h.click(spots.mid[0], spots.mid[1]);
  await sleep(120);
  const c1 = await E(EVENTS);
  await sleep(wait);
  const spots2 = p.switch && def.hitOff ? await E(SPOTS(prop)) : spots;
  await h.click(spots2.edge[0], spots2.edge[1]);
  await sleep(120);
  const c2 = await E(EVENTS);
  await sleep(wait);
  return { sw0, c1, c2, spots2 };
}

async function onlyThePropPlayed(ctx, outfit, prop, spots, c1, c2) {
  const { h, P } = ctx;
  h.check(
    P +
      `${outfit}: a click on the ${prop} (in its middle and on its edge nearest the slime) plays only the ${prop} (its own parts move): no jump, no hearts`,
    c1.events.join() === 'prop:' + prop &&
      c2.events.join() === 'prop:' + prop &&
      !c1.joy &&
      !c2.joy &&
      !c1.hearts &&
      !c2.hearts &&
      c1.prop === prop &&
      c1.moving > 0 &&
      c2.moving > 0,
    JSON.stringify({ c1, c2, gap: spots.gap }),
  );
}

async function switchTurnsAndBack(ctx, prop, p, init, sw0, c1, c2, spots2) {
  const { h, P } = ctx;
  if (p.switch) {
    h.check(
      P +
        `the ${prop} is a switch that comes ${init}: a click turns it ${flip(init)} and the next ${init} again (on the logo and on its props' layer)`,
      sw0 === init &&
        c1.switches[prop] === flip(init) &&
        c1.layerSwitches[prop] === flip(init) &&
        c2.switches[prop] === init &&
        c2.layerSwitches[prop] === init,
      JSON.stringify({ sw0, c1, c2, spots2 }),
    );
  }
}

async function slimeOnlyJumps(ctx, outfit, prop, p, spots, init) {
  const { h, E, P } = ctx;
  // A click on the slime's edge nearest the prop, and on its middle: the jump only.
  await h.click(spots.slime[0], spots.slime[1]);
  await sleep(120);
  const j1 = await E(EVENTS);
  await sleep(1300);
  await h.click(spots.body[0], spots.body[1]);
  await sleep(120);
  const j2 = await E(EVENTS);
  await sleep(1300);
  h.check(
    P +
      `${outfit}: a click on the slime (on its edge nearest the ${prop}, ${spots.gap.toFixed(1)} px from the prop's, and in its middle) only jumps; the ${prop} does nothing`,
    j1.events.join() === 'jump' &&
      j2.events.join() === 'jump' &&
      j1.joy &&
      j2.joy &&
      !j1.prop &&
      !j2.prop &&
      (!p.switch || (j1.switches[prop] === init && j2.switches[prop] === init)),
    JSON.stringify({ j1, j2, spots }),
  );
}

async function clickPropAndSlime(ctx, outfit, p, spots) {
  const { h, P, logoDef } = ctx;
  const prop = p.name;
  if (!spots.edge || !spots.slime) {
    h.check(P + `${outfit}: the ${prop} and the slime can be told apart along the line between them`, false, JSON.stringify(spots));
    return false;
  }
  await pointingAtProp(ctx, outfit, prop, p, spots);
  // A click on the prop, then on its edge nearest the slime: the prop only.
  // (A switch whose button is elsewhere in its other state, "hitOff",
  // is clicked there the second time.)
  const def = logoDef.props[prop],
    init = initialOf(def),
    wait = Math.max(1600, (def.ms || 0) + 250);
  const { sw0, c1, c2, spots2 } = await clickPropTwice(ctx, prop, p, spots, def, wait);
  await onlyThePropPlayed(ctx, outfit, prop, spots, c1, c2);
  await switchTurnsAndBack(ctx, prop, p, init, sw0, c1, c2, spots2);
  await slimeOnlyJumps(ctx, outfit, prop, p, spots, init);
  return true;
}

async function clickWhatItWears(ctx, outfit, spots) {
  const { h, E, P } = ctx;
  // A click on what it wears, beyond the body: the slime's (the jump).
  if (spots.wornParts && spots.worn) {
    ctx.wornTried++;
    await E(EVENTS);
    await h.click(spots.worn[0], spots.worn[1]);
    await sleep(120);
    const w1 = await E(EVENTS);
    await sleep(1300);
    h.check(
      P + `${outfit}: a click on what it wears, beyond the body, counts as the slime (the jump)`,
      w1.events.join() === 'jump' && w1.joy && !w1.prop,
      JSON.stringify({ w1, at: spots.worn }),
    );
  } else if (spots.wornParts) {
    console.log(`      ${outfit}: what it wears lies inside the body's outline (no point beyond it to click)`);
  }
}

async function clickOutfit(ctx, outfit) {
  const { h, E, propOf } = ctx;
  const p = propOf[outfit];
  await E(at(outfit));
  await sleep(300);
  const spots = await E(SPOTS(p ? p.name : ''));
  if (p && !(await clickPropAndSlime(ctx, outfit, p, spots))) return;
  await clickWhatItWears(ctx, outfit, spots);
  await h.move(700, 500, 3);
}

async function theTwoClicks(ctx) {
  const { h, P } = ctx;
  ctx.wornTried = 0;
  for (const outfit of ['sunny', 'cloudy', 'rain', 'night']) {
    await clickOutfit(ctx, outfit);
  }
  h.check(P + 'a click beyond the body on what the logo wears was tried in at least one outfit', ctx.wornTried >= 1, String(ctx.wornTried));
}

async function propReactions(ctx) {
  const { h, E, P, packName, props } = ctx;
  // Each prop's reaction, frozen at twelve moments: transform and opacity
  // only, every part inside the logo's area and on screen throughout, the
  // parts that turn doing so about the pack's turning points.
  const reactions = [];
  for (const p of props) {
    await E(at(p.outfit));
    await sleep(200);
    reactions.push(Object.assign({ prop: p.name }, await E(PROP_FRAMES(p.name))));
    await sleep(200);
    // (A switch is back as it was.)
    if (p.switch) await E(`MascotOutfits.poke(document.querySelector('.logo'), ${JSON.stringify(p.name)})`);
    await sleep(p.switch ? 500 : 0);
  }
  const pivots = reactions.filter((r) => r.pivots > 0);
  for (const r of reactions)
    console.log(
      `      ${r.prop}: ${r.n} animation(s) of ${r.keys.join(', ')}, ${r.end} ms; ${r.pivots} turning part(s), turned up to ${r.turned} deg, its turning point moved ${r.drift} units`,
    );
  h.check(
    P +
      "each prop's reaction moves only by transform and opacity and stays inside the logo's area and on screen throughout; a part that turns does so about its own turning point",
    reactions.length === props.length &&
      reactions.every((r) => r.n > 0 && r.keys.every((x) => x === 'opacity' || x === 'transform') && !r.bad.length) &&
      reactions.every((r) => r.pivots === r.turning) &&
      (packName !== 'example' || pivots.length >= 1) &&
      pivots.every((r) => r.drift < 0.3 && r.turned > 3),
    JSON.stringify(reactions),
  );
}

function saysItsState(off, name, state, tip) {
  return (
    off.sw === state &&
    off.layer === state &&
    off.info[name] === state &&
    off.tip === String(tip).split(':')[0] &&
    off.label === tip &&
    off.pressed === String(state === 'on')
  );
}

function partsSwapped(shownFirst, shownOff, otherFirst, otherOff) {
  return (
    shownFirst.every((v) => v > 0.5) &&
    shownOff.every((v) => v < 0.02) &&
    otherFirst.every((v) => v < 0.02) &&
    otherOff.every((v) => v > 0.5)
  );
}

async function oneSwitchStays(ctx, p) {
  const { h, E, P, logoDef } = ctx;
  const def = logoDef.props[p.name],
    init = initialOf(def),
    other = flip(init);
  const partsIn = (st) =>
    (logoDef.outfits[p.outfit].props || [])
      .concat(logoDef.outfits[p.outfit].worn || [])
      .filter((q) => q.switch === p.name && q.when === st)
      .map((q) => p.outfit + '.' + q.name);
  const onlyInit = partsIn(init),
    onlyOther = partsIn(other);
  const tipOf = (st) => (st === 'on' ? def.tip : def.tipOff);
  const sh = (part) => `(() => { const n = document.querySelector('[data-part="${part}"]'); if (!n) return -1; const shown = ${SHOWN};
      return Math.max(0, ...[...n.querySelectorAll('*')].filter((x) => x instanceof SVGGeometryElement).map(shown)); })()`;
  const shownOf = async (list) => {
    const out = [];
    for (const part of list) out.push(await E(sh(part)));
    return out;
  };
  await E(at(p.outfit));
  await sleep(300);
  await E(EVENTS);
  const sp = await E(SPOTS(p.name));
  const shownFirst = await shownOf(onlyInit),
    otherFirst = await shownOf(onlyOther);
  await h.click(sp.mid[0], sp.mid[1]);
  await sleep(900);
  const off = await E(`(() => { const L = document.querySelector('.mo-props'), b = L.querySelector('.mo-btn-${p.name}');
      return { sw: document.querySelector('.logo').getAttribute('data-switch-${p.name}'), layer: L.getAttribute('data-switch-${p.name}'), info: MascotOutfits.info(document.querySelector('.logo')).switches,
        tip: b.getAttribute('data-tip'), label: b.getAttribute('aria-label'), pressed: b.getAttribute('aria-pressed') }; })()`);
  const shownOff = await shownOf(onlyInit),
    otherOff = await shownOf(onlyOther);
  await E(setScene(...AGAIN[p.outfit]));
  const stillOff = await E(`document.querySelector('.logo').getAttribute('data-switch-${p.name}')`);
  await E(at(p.outfit === 'sunny' ? 'cloudy' : 'sunny'));
  await E(at(p.outfit));
  const next = await E(`document.querySelector('.logo').getAttribute('data-switch-${p.name}')`);
  // (The pack's own stylesheet may fade it back in.)
  await sleep(900);
  const shownNext = await shownOf(onlyInit);
  h.check(
    P +
      `the ${p.name} switched ${other}: its label says "${tipOf(other)}", the props' layer carries data-switch-${p.name}="${other}" and the pack's stylesheet hides the ${onlyInit.join(', ')} that belongs to its "${init}" state${onlyOther.length ? ' and shows the ' + onlyOther.join(', ') : ''}; it stays ${other} while its outfit stays (${AGAIN[p.outfit].join(':')}) and comes back ${init} with the outfit`,
    onlyInit.length >= 1 &&
      saysItsState(off, p.name, other, tipOf(other)) &&
      partsSwapped(shownFirst, shownOff, otherFirst, otherOff) &&
      stillOff === other &&
      next === init &&
      shownNext.every((v) => v > 0.5),
    JSON.stringify({ onlyInit, onlyOther, shownFirst, otherFirst, off, shownOff, otherOff, stillOff, next, shownNext }),
  );
}

async function switchesStayUntilClicked(ctx) {
  const { switches } = ctx;
  // A switch stays in its other state until clicked again or its outfit
  // ends (the night ends, the weather changes the outfit); meanwhile its
  // tooltip says so and the part that shows only in its first state is
  // hidden (and one of the other state shown); its outfit comes back in its
  // first state.
  for (const p of switches) {
    await oneSwitchStays(ctx, p);
  }
}

async function oneSwitchLeftAlone(ctx, p) {
  const { h, E, P, logoDef, partsOf } = ctx;
  const init = initialOf(logoDef.props[p.name]);
  const sh = (part) => `(() => { const n = document.querySelector('[data-part="${part}"]'); if (!n) return -1; const shown = ${SHOWN};
      return Math.max(0, ...[...n.querySelectorAll('*')].filter((x) => x instanceof SVGGeometryElement).map(shown)); })()`;
  const own = partsOf(p.outfit)
    .filter((q) => q.switch === p.name && q.when === 'on')
    .map((q) => p.outfit + '.' + q.name);
  const rest = partsOf(p.outfit)
    .filter((q) => !(q.switch === p.name && q.when === 'on'))
    .map((q) => p.outfit + '.' + q.name);
  const ownScene = Object.keys(logoDef.transitions || {}).find(
    (k) =>
      k.startsWith(p.outfit + '>') && OUTFITS.includes(k.split('>')[1]) && logoDef.transitions[k].steps.some((s) => own.includes(s.part)),
  );
  const plainFade = OUTFITS.filter((o) => o !== p.outfit)
    .map((o) => p.outfit + '>' + o)
    .find((k) => !(logoDef.transitions || {})[k]);
  const rows = [];
  for (const key of [ownScene, plainFade].filter(Boolean)) {
    const to = /** @type {string} */ (key).split('>')[1];
    await E(at(p.outfit));
    if (init === 'on') await E(`MascotOutfits.poke(document.querySelector('.logo'), ${JSON.stringify(p.name)})`);
    await sleep(600);
    await E(at(to, false));
    const begun =
      await E(`(() => { const logo = document.querySelector('.logo'), L = document.querySelector('.mo-props'), n = (k) => document.querySelector('[data-part="' + k + '"]');
        return { playing: logo.dataset.outfitPlaying || '', sw: L.getAttribute('data-switch-${p.name}'), own: ${JSON.stringify(own)}.map((k) => n(k).getAnimations().length),
          rest: ${JSON.stringify(rest)}.map((k) => n(k).getAnimations().length), ms: (MascotOutfits.info(logo).playing || {}).ms || 0 }; })()`);
    await sleep(begun.ms / 2);
    const mid = {
      sw: await E(`document.querySelector('.mo-props').getAttribute('data-switch-${p.name}')`),
      shown: /** @type {unknown[]} */ ([]),
    };
    for (const k of own) mid.shown.push(await E(sh(k)));
    await sleep(begun.ms / 2 + 300);
    rows.push(Object.assign({ key }, begun, { mid }));
  }
  h.check(
    P +
      `(THEMES.md: "switch" and "when") with the ${p.name} off, leaving the ${p.outfit} by the pack's own scene (${ownScene || 'none'}, which has a step for the ${own.join(', ')}) and by a plain fade (${plainFade || 'none'}) leaves the ${own.join(', ')} alone while the ${rest.join(', ')} move; the layer keeps data-switch-${p.name}="off" and the part stays hidden throughout`,
    rows.length >= 1 &&
      rows.length === [ownScene, plainFade].filter(Boolean).length &&
      rows.every(
        (r) =>
          r.playing === r.key &&
          r.sw === 'off' &&
          r.own.every((n) => n === 0) &&
          r.rest.length >= 1 &&
          r.rest.every((n) => n > 0) &&
          r.mid.sw === 'off' &&
          r.mid.shown.every((v) => v >= 0 && v < 0.02),
      ),
    JSON.stringify(rows),
  );
}

async function switchedOffPartsLeftAlone(ctx) {
  const { switches } = ctx;
  // THEMES.md: a part of one state of a switch belongs to that state. With
  // the switch off, a change of outfit leaving its outfit (the pack's own
  // scene, which has a step for that part, and a plain fade) leaves the
  // part alone while every other part of the outfit moves, and the part
  // stays hidden throughout. (With the switch on, the twelve transitions
  // above moved every part of the old outfit, this one too.) A switch that
  // comes off is left off; the pack's own scene and the plain fade are
  // each tried where the pack has one.
  for (const p of switches) {
    await oneSwitchLeftAlone(ctx, p);
  }
}

async function keyboardAnswers(ctx) {
  const { h, E, P, logoDef, props } = ctx;
  const kbProp = props.find((p) => !p.switch) || props[0];
  await E(at(kbProp.outfit));
  await E(EVENTS);
  await E(`document.querySelector('.mo-btn-${kbProp.name}').focus()`);
  await h.key('Enter');
  await sleep(120);
  const kb = await E(EVENTS);
  await sleep(Math.max(0, (logoDef.props[kbProp.name].ms || 0) - 1400));
  h.check(
    P + `a prop can be reached and clicked with the keyboard (Enter on the ${kbProp.name}: its reaction, no jump)`,
    kb.events.join() === 'prop:' + kbProp.name && !kb.joy,
    JSON.stringify(kb),
  );
  await sleep(1400);
}

async function lostConnection(ctx) {
  const { h, E, P } = ctx;
  await E(at('rain'));
  const down = await E(
    `(async () => { ${STORE} S.dropForTest(); await new Promise((r) => setTimeout(r, 100)); const logo = document.querySelector('.logo'); return { outfit: logo.dataset.outfit, playing: logo.dataset.outfitPlaying || '', mood: logo.dataset.logoMood }; })()`,
  );
  h.check(
    P + 'with the live connection down the logo looks worried and keeps its outfit',
    down.outfit === 'rain' && !down.playing && down.mood === 'waiting',
    JSON.stringify(down),
  );
  // Connected again, then held again.
  await E(`(async () => { ${STORE} S.holdForTest(false); return true; })()`);
  await h.until(`(async () => { ${STORE} return !!S.store.connected; })()`, 15000, 100);
  await E(`(async () => { ${STORE} S.holdForTest(true); return true; })()`);
}

async function reducedMotionCrossFade(ctx) {
  const { h, E, P, logoDef, switches } = ctx;
  const sw = switches[0];
  await h.page('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await sleep(200);
  await E(at(sw.outfit === 'sunny' ? 'night' : 'sunny'));
  await E(at(sw.outfit, false));
  const still = await E(`(() => {
    const logo = document.querySelector('.logo'), layer = document.querySelector('.mo-props');
    const anims = [...logo.querySelectorAll('[data-part]'), ...layer.querySelectorAll('[data-part]')].flatMap((n) => n.getAnimations());
    const props = anims.flatMap((a) => a.effect.getKeyframes().flatMap((f) => Object.keys(f).filter((k) => !['offset', 'easing', 'composite', 'computedOffset'].includes(k))));
    const idle = [...layer.querySelectorAll('*'), ...logo.querySelectorAll('.mo-worn *')].flatMap((n) => n.getAnimations()).filter((a) => a instanceof CSSAnimation).length;
    const info = MascotOutfits.info(logo);
    return { n: anims.length, props: [...new Set(props)], ms: info.playing ? info.playing.ms : 0, name: info.playing ? info.playing.name : '', idle, face: logo.dataset.face };
  })()`);
  await sleep(600);
  const stillEnd = await E(
    `({ outfit: document.querySelector('.logo').dataset.outfit, playing: document.querySelector('.logo').dataset.outfitPlaying || '' })`,
  );
  await E(EVENTS);
  const swSp = await E(SPOTS(sw.name));
  await h.click(swSp.mid[0], swSp.mid[1]);
  await sleep(100);
  const stillClick = await E(
    `(() => ({ anims: [...document.querySelectorAll('.mo-props *')].flatMap((n) => n.getAnimations()).length, sw: document.querySelector('.logo').getAttribute('data-switch-${sw.name}') }))()`,
  );
  await E(EVENTS);
  await h.click(swSp.mid[0], swSp.mid[1]);
  await h.page('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
  h.check(
    P +
      `under reduced motion a change of outfit is a simple cross-fade (opacity only, under half a second, the face at once) and the props hold still (no idle motion, a click switches the ${sw.name} without motion)`,
    still.n > 0 &&
      still.props.join() === 'opacity' &&
      still.ms <= 500 &&
      still.idle === 0 &&
      still.face === FACE[sw.outfit] &&
      stillEnd.outfit === sw.outfit &&
      !stillEnd.playing &&
      stillClick.anims === 0 &&
      stillClick.sw === flip(initialOf(logoDef.props[sw.name])),
    JSON.stringify({ still, stillEnd, stillClick }),
  );
}

async function switchedOffAgain(ctx) {
  const { h, E, P, cfg, theme } = ctx;
  await E(`(async () => { ${STORE} S.holdForTest(false); return true; })()`);
  config(cfg, false, theme);
  const gone = await h.until(
    `(async () => { ${STORE} return !S.store.snapshot.app.features.logoOutfits && !document.querySelector('.mo-props'); })()`,
    30000,
    200,
  );
  const after = await E(
    `(() => Object.assign(${PRESENCE}, { mood: document.querySelector('.logo').dataset.logoMood, face: document.querySelector('.logo').dataset.face }))()`,
  );
  h.check(
    P + 'switching logo.outfits off again on a reload takes the outfit away (nothing left in the page) and the logo keeps its mood',
    gone && !after.props && !after.worn && !after.act && !after.attr && !!after.mood,
    JSON.stringify(after),
  );
  await E(`window.__amFrozen = null; window.__amShift = 0`);
}

async function filmTheDrink(ctx, sel, prop) {
  const { h, E, L } = ctx;
  const def = L.props[prop],
    d = def.drink;
  const at0 = d.at || 0,
    touch = at0 + d.reach,
    leave = touch + d.hold,
    end = leave + d.back;
  await sleep(400);
  await E(`window.__ev.splice(0); true`);
  const btn = await E(
    `(() => { const m = document.querySelector('${sel}'), b = m.nextElementSibling.querySelector('.mo-btn-${prop}').getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2]; })()`,
  );
  await h.move(btn[0], btn[1], 4);
  await sleep(250);
  await h.click(btn[0], btn[1]);
  await sleep(60);
  const ev = await E(PK_EVENTS(sel));
  const lv = prop === 'glass' ? 't-level' : 't-cocoa-level';
  const rows = [];
  for (let t = 0; t <= def.ms; t += 20) {
    await E(PK_FREEZE(sel, t));
    rows.push(
      Object.assign(
        { t },
        await E(`(() => { const m = document.querySelector('${sel}');
        return { gap: __pk.touch(m, '${prop}'), sip: Mascots.sipping(m), face: Number(getComputedStyle(m.querySelector('.m-face-drink')).opacity), level: __pk.level(m, '${lv}'),
          floor: __pk.floor(m), top: __pk.top(m), area: __pk.area(m), joy: m.classList.contains('m-joy') }; })()`),
      ),
    );
  }
  await E(
    `(() => { MascotOutfits.seekProp(document.querySelector('${sel}'), 99999, false); document.getAnimations().forEach((a) => a.play && a instanceof CSSAnimation && a.play()); return true; })()`,
  );
  const touching = rows.filter((r) => r.t >= touch && r.t <= leave);
  return { def, ev, rows, touch, leave, end, touching };
}

async function rimOnTheMouth(ctx, prop, label, rows, touching, touch, leave) {
  const { h, P } = ctx;
  const away = rows.filter((r) => r.t < touch - 40 || r.t > leave + 40);
  const maxGap = Math.max(...touching.map((r) => r.gap));
  h.check(
    P +
      `${label}: the ${prop}'s ${prop === 'glass' ? 'straw tip' : 'rim'} is exactly on the mouth's middle the whole time it touches (${touch} to ${leave} ms, every 20 ms: at most ${maxGap.toFixed(3)} units) and away from it before and after`,
    touching.length >= 10 && maxGap < 0.05 && away.every((r) => r.gap > 2),
    JSON.stringify(
      rows
        .filter((r) => (r.t >= touch && r.t <= leave && r.gap >= 0.05) || ((r.t < touch - 40 || r.t > leave + 40) && r.gap <= 2))
        .slice(0, 4),
    ),
  );
}

async function drinkingFaceShows(ctx, label, rows, touch, leave) {
  const { h, P } = ctx;
  const faceOk = rows.every((r) =>
    r.t >= touch && r.t < leave ? r.sip && r.face > 0.99 : r.t < touch - 160 || r.t >= leave ? !r.sip : true,
  );
  h.check(
    P + `${label}: the drinking face (eyes closed, a small round pursed mouth) shows while it touches and only round that time`,
    faceOk,
    JSON.stringify(rows.map((r) => [r.t, r.sip])),
  );
}

async function levelDropsAndRefills(ctx, label, rows, touch, leave, end) {
  const { h, P } = ctx;
  const lv0 = rows[0].level,
    atTouch = rows.find((r) => r.t >= touch).level,
    atLeave = rows.filter((r) => r.t <= leave).pop().level;
  const before = rows.filter((r) => r.t <= touch).every((r) => Math.abs(r.level - lv0) < 0.01);
  const backStill = rows.filter((r) => r.t >= leave && r.t <= end).every((r) => Math.abs(r.level - atLeave) < 0.05);
  const refilled = Math.abs(rows[rows.length - 1].level - lv0) < 0.05;
  h.check(
    P +
      `${label}: the level drops only while it touches (still before, ${(atLeave - atTouch).toFixed(1)} px of the drawing lower when it leaves, still on the way back) and refills once home`,
    before && atLeave - atTouch > 1.5 && backStill && refilled,
    JSON.stringify({ lv0, atTouch, atLeave, last: rows[rows.length - 1].level }),
  );
}

async function leansWithoutLeaving(ctx, prop, label, def, rows, touching, ev) {
  const { h, P } = ctx;
  // (Against the first frame: the breathing and the pointer's lean are
  // frozen the same way in every frame.)
  // The floor: at rest (the breathing eased away) the whole time it
  // leans, and never above where the breathing alone had it.
  const restFloor = touching[0].floor;
  const floorMoved = Math.max(
    ...touching.map((r) => Math.abs(r.floor - restFloor)),
    ...rows.map((r) => Math.min(rows[0].floor, restFloor) - r.floor),
  );
  const side = def.drink.touch[0] > 58.8 ? 1 : -1;
  const leant = Math.max(...touching.map((r) => (r.top[0] - rows[0].top[0]) * side));
  h.check(
    P +
      `${label}: the slime leans toward the ${prop} (its head ${leant.toFixed(1)} units its way) without leaving the floor (moved ${floorMoved.toFixed(2)} units) and without its jump (no jump, no hearts)`,
    floorMoved < 0.15 && leant > 1.5 && ev.events.join() === 'prop:' + prop && !ev.joy && !ev.hearts && rows.every((r) => !r.joy),
    JSON.stringify({ floorMoved, leant, ev }),
  );
}

async function drinkStaysInArea(ctx, prop, label, rows) {
  const { h, P } = ctx;
  const bad = [...new Set(rows.flatMap((r) => r.area))];
  h.check(
    P + `${label}: everything stays inside the logo's area, on screen and clear of the program's name through the ${prop}'s click`,
    !bad.length,
    bad.join(', '),
  );
}

// A drink, frame by frame on one mascot (selector), clicked with the real
// mouse on its button.
async function drinkOnLogo(ctx, sel, prop, outfit, label) {
  const { h } = ctx;
  const { def, ev, rows, touch, leave, end, touching } = await filmTheDrink(ctx, sel, prop);
  await rimOnTheMouth(ctx, prop, label, rows, touching, touch, leave);
  await drinkingFaceShows(ctx, label, rows, touch, leave);
  await levelDropsAndRefills(ctx, label, rows, touch, leave, end);
  await leansWithoutLeaving(ctx, prop, label, def, rows, touching, ev);
  await drinkStaysInArea(ctx, prop, label, rows);
  await h.move(700, 600, 3);
  await sleep(Math.max(0, def.ms - 0) + 200);
}

async function lemonadeAndCocoa(ctx) {
  const { E } = ctx;
  await E(at('sunny'));
  await drinkOnLogo(ctx, '.logo', 'glass', 'sunny', 'the live logo (36 px), the lemonade');
  await E(at('rain'));
  await drinkOnLogo(ctx, '.logo', 'mug', 'rain', 'the live logo (36 px), the cocoa');
}

async function clickWhileSipping(ctx) {
  const { h, E, P } = ctx;
  await E(at('sunny'));
  await sleep(300);
  await E(`MascotOutfits.poke(document.querySelector('.logo'), 'glass'); window.__ev.splice(0); true`);
  await sleep(500);
  const body = await E(
    `(() => { const r = document.querySelector('.logo').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height * 0.45]; })()`,
  );
  await h.click(body[0], body[1]);
  await sleep(100);
  const cut = await E(
    `(() => { const m = document.querySelector('.logo'); return { ev: window.__ev.splice(0), prop: MascotOutfits.info(m).prop, sip: Mascots.sipping(m), joy: m.classList.contains('m-joy') }; })()`,
  );
  h.check(
    P + 'a click on the slime while it sips only jumps (the drink is put back, no prop click)',
    cut.ev.join() === 'jump' && cut.joy && !cut.prop && !cut.sip,
    JSON.stringify(cut),
  );
  await sleep(1300);
}

async function drinkHeldStill(ctx) {
  const { h, E, P } = ctx;
  await E(at('rain'));
  await h.page('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await sleep(200);
  const still =
    await E(`(async () => { const m = document.querySelector('.logo'); MascotOutfits.poke(m, 'mug'); await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const anims = [...m.querySelectorAll('.m-drink, .m-bob')].flatMap((n) => n.getAnimations()).filter((a) => !(a instanceof CSSAnimation) && !(a instanceof CSSTransition));
    const r = { gap: __pk.touch(m, 'mug'), sip: Mascots.sipping(m), lean: getComputedStyle(m.querySelector('.m-drink')).transform, anims: anims.length, level: __pk.level(m, 't-cocoa-level') };
    MascotOutfits.seekProp(m, 99999, false); return r; })()`);
  await E(at('rain'));
  h.check(
    P + 'under reduced motion the mug touches the mouth at once and its level shows dropped, with the drinking face and no lean or swallow',
    still.gap < 0.05 &&
      still.sip &&
      (still.lean === 'none' || still.lean === 'matrix(1, 0, 0, 1, 0, 0)') &&
      still.anims === 0 &&
      still.level > 1,
    JSON.stringify(still),
  );
  await h.page('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
}

async function lastSipScene(ctx) {
  const { h, E, P, L } = ctx;
  await E(at('rain'));
  await sleep(300);
  await E(at('night', false));
  const sc = L.transitions['rain>night'],
    md = L.props.mug.drink;
  const sTouch = sc.drink.at + (md.at || 0) + md.reach,
    sLeave = sTouch + md.hold;
  const sRows = [];
  for (let t = 0; t <= sc.ms; t += 20) {
    await E(
      `(() => { MascotOutfits.seek(document.querySelector('.logo'), ${t}, true); document.getAnimations().forEach((a) => { if (a instanceof CSSTransition) a.finish(); }); return true; })()`,
    );
    sRows.push(
      Object.assign(
        { t },
        await E(
          `(() => { const m = document.querySelector('.logo'); return { gap: __pk.touch(m, 'mug'), sip: Mascots.sipping(m), level: __pk.level(m, 't-cocoa-level'), playing: m.dataset.outfitPlaying || '' }; })()`,
        ),
      ),
    );
  }
  await E(`MascotOutfits.finish(document.querySelector('.logo')); true`);
  const sTouching = sRows.filter((r) => r.t >= sTouch && r.t <= sLeave);
  h.check(
    P +
      `"${sc.name}" (rain to night) drinks the same way: the rim on the mouth from ${sTouch} to ${sLeave} ms (at most ${Math.max(...sTouching.map((r) => r.gap)).toFixed(3)} units), the drinking face, the level dropping then`,
    sTouching.length >= 10 &&
      sTouching.every((r) => r.gap < 0.05 && (r.sip || r.t >= sLeave) && r.playing === 'rain>night') &&
      sTouching[sTouching.length - 1].level - sTouching[0].level > 1.5 &&
      sRows.filter((r) => r.t < sTouch - 160).every((r) => !r.sip),
    JSON.stringify(sRows.filter((r) => r.t >= sTouch && r.t <= sLeave && r.gap >= 0.05).slice(0, 3)),
  );
}

async function kiteThroughTheTransitions(E, kiteNow) {
  // Every transition into and out of the cloudy outfit, every 40 ms.
  for (const [a, b] of [
    ['night', 'cloudy'],
    ['rain', 'cloudy'],
    ['sunny', 'cloudy'],
    ['cloudy', 'night'],
    ['cloudy', 'rain'],
    ['cloudy', 'sunny'],
  ]) {
    await E(at(a));
    await sleep(150);
    await E(at(b, false));
    const ms = await E(`(MascotOutfits.info(document.querySelector('.logo')).playing || {}).ms || 0`);
    for (let t = 0; t <= ms; t += 40) {
      await E(`MascotOutfits.seek(document.querySelector('.logo'), ${t}, true)`);
      await kiteNow(a + '>' + b + ' ' + t);
    }
    await E(`MascotOutfits.finish(document.querySelector('.logo')); true`);
  }
}

async function kiteStaysAttached(ctx) {
  const { h, E, P } = ctx;
  const kiteRows = [];
  const kiteNow = async (what) => kiteRows.push(Object.assign({ what }, await E(`__pk.kite(document.querySelector('.logo'))`)));
  await E(at('cloudy'));
  await sleep(300);
  for (let i = 0; i < 12; i++) {
    // The breathing and the sway at twelve points of their cycles.
    await E(
      `(() => { document.querySelector('.logo').getAnimations({ subtree: true }).forEach((a) => { if (a instanceof CSSAnimation) { a.pause(); a.currentTime = a.effect.getComputedTiming().duration * ${i} / 12; } }); return true; })()`,
    );
    await kiteNow('rest ' + i);
  }
  await E(
    `(() => { document.querySelector('.logo').getAnimations({ subtree: true }).forEach((a) => a instanceof CSSAnimation && a.play()); return true; })()`,
  );
  // The hover hop, with the real pointer, sampled as it plays.
  const lc = await E(
    `(() => { const r = document.querySelector('.logo').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height * 0.6]; })()`,
  );
  await h.move(lc[0] + 200, lc[1] + 200, 2);
  await h.move(lc[0], lc[1], 3);
  for (let i = 0; i < 10; i++) {
    await kiteNow('hover ' + i);
    await sleep(60);
  }
  // The jump, frozen every 25 ms.
  await h.click(lc[0], lc[1]);
  const jumpAnims = `document.querySelector('.logo').getAnimations({ subtree: true }).filter((a) => !(a instanceof CSSAnimation) && !(a instanceof CSSTransition))`;
  await E(`(() => { ${jumpAnims}.forEach((a) => a.pause()); return true; })()`);
  for (let t = 0; t <= 950; t += 25) {
    await E(`(() => { ${jumpAnims}.forEach((a) => { a.currentTime = ${t}; }); return true; })()`);
    await kiteNow('jump ' + t);
  }
  await E(`(() => { ${jumpAnims}.forEach((a) => a.finish()); return true; })()`);
  await h.move(700, 600, 3);
  await sleep(900);
  await kiteThroughTheTransitions(E, kiteNow);
  const loose = kiteRows.filter((r) => r.missing || r.slime < 0 || !r.kite);
  h.check(
    P +
      `the kite's string is attached at both ends (the slime end on the slime's outline, the kite end on the kite) in all ${kiteRows.length} frames: at rest through the breathing and the sway, the hover hop, the jump and every transition into and out of the cloudy outfit`,
    kiteRows.length > 150 && !loose.length,
    JSON.stringify(loose.slice(0, 5)),
  );
  Object.assign(ctx, { lc, jumpAnims });
}

async function kiteHasNoClick(ctx) {
  const { h, E, P } = ctx;
  const kiteClick = await E(
    `(() => Object.keys(Mascots.themeData().logo.props).filter((p) => Mascots.themeData().logo.props[p].part === 'kite'))()`,
  );
  h.check(
    P + 'the kite has no click of its own any more (no prop, no button)',
    !kiteClick.length && !(await E(`!!document.querySelector('.mo-btn-kite')`)),
    JSON.stringify(kiteClick),
  );
}

async function umbrellaReader(ctx) {
  const { E } = ctx;
  await E(at('cloudy'));
  await sleep(1300);
  await E(`window.__ev.splice(0); true`);
  const um = () =>
    E(`(() => { const m = document.querySelector('.logo'), b = document.querySelector('.mo-btn-umbrella'), r = b.getBoundingClientRect(), t = document.getElementById('tooltip');
    const open = m.querySelector('.t-umb-open'), canopy = m.querySelector('.t-umb-canopy > path');
    const cb = canopy.getBoundingClientRect(), face = m.querySelector('.m-face-bright').getBoundingClientRect();
    return { sw: m.getAttribute('data-switch-umbrella'), pressed: b.getAttribute('aria-pressed'), label: b.getAttribute('aria-label'), btn: [r.left + r.width / 2, r.top + r.height / 2],
      cursor: getComputedStyle(b).cursor, tip: t && !t.hidden && t.classList.contains('show') ? t.textContent : '', openShown: Number(getComputedStyle(open).opacity),
      canopyBottom: __pk.toUnits(m, 0, cb.bottom)[1], canopyTop: __pk.toUnits(m, 0, cb.top)[1], faceTop: __pk.toUnits(m, 0, face.top)[1], bodyTop: __pk.top(m)[1], area: __pk.area(m),
      ev: window.__ev.splice(0), joy: m.classList.contains('m-joy'), hearts: m.querySelectorAll('.m-hearts > *').length }; })()`);
  Object.assign(ctx, { um });
}

function comesClosed(u0, u1) {
  return (
    u0.sw === 'off' &&
    u0.pressed === 'false' &&
    u0.openShown < 0.02 &&
    u1.cursor === 'pointer' &&
    u1.label.startsWith(u1.tip + ':') &&
    /open/.test(u1.label)
  );
}

function openedByTheClick(u1, u2) {
  return (
    u2.sw === 'on' && u2.pressed === 'true' && u2.openShown > 0.98 && u2.ev.join() === 'prop:umbrella' && !u2.joy && u2.hearts <= u1.hearts
  );
}

async function umbrellaOpens(ctx) {
  const { h, P, um } = ctx;
  const u0 = await um();
  await h.move(u0.btn[0], u0.btn[1], 4);
  await sleep(500);
  const u1 = await um();
  await h.click(u0.btn[0], u0.btn[1]);
  await sleep(900);
  const u2 = await um();
  h.check(
    P +
      'the umbrella comes closed with the outfit; over it the hand and its tooltip ("' +
      u1.tip +
      '"), its label saying what a click does; a click opens it over the head (no jump, no hearts)',
    comesClosed(u0, u1) && openedByTheClick(u1, u2),
    JSON.stringify({ u0, u1, u2 }),
  );
  h.check(
    P +
      `open, the canopy is held over the head (its lower edge ${u2.canopyBottom.toFixed(1)} units, above the head's top at ${u2.bodyTop.toFixed(1)} and the face at ${u2.faceTop.toFixed(1)}), inside the logo's area, on screen and clear of the program's name`,
    u2.canopyBottom < u2.bodyTop && u2.canopyBottom < u2.faceTop && !u2.area.length,
    JSON.stringify(u2.area),
  );
  Object.assign(ctx, { u2 });
}

async function umbrellaRidesTheJump(ctx) {
  const { h, E, P, u2, lc, jumpAnims } = ctx;
  // Open, it moves with the slime: the jump takes it up and back.
  await E(`window.__ev.splice(0); true`);
  await h.move(lc[0], lc[1], 3);
  await h.click(lc[0], lc[1]);
  await E(`(() => { ${jumpAnims}.forEach((a) => a.pause()); return true; })()`);
  const ride = [];
  for (const t of [0, 200, 340, 450, 560, 950]) {
    await E(`(() => { ${jumpAnims}.forEach((a) => { a.currentTime = ${t}; }); return true; })()`);
    ride.push(
      await E(`(() => { const m = document.querySelector('.logo'); const c = m.querySelector('.t-umb-canopy > path').getBoundingClientRect(); const top = __pk.top(m);
      return { t: ${t}, gap: Math.round((top[1] - __pk.toUnits(m, 0, c.bottom)[1]) * 100) / 100, top: Math.round(top[1] * 10) / 10 }; })()`),
    );
  }
  await E(`(() => { ${jumpAnims}.forEach((a) => a.finish()); return true; })()`);
  const jev = await E(PK_EVENTS());
  const rise = ride[0].top - Math.min(...ride.map((r) => r.top));
  const gaps = ride.map((r) => r.gap);
  h.check(
    P +
      `open, the umbrella moves with the slime: in the jump (the head rising ${rise.toFixed(1)} units) the canopy keeps above the head (its gap ${Math.min(...gaps).toFixed(1)} to ${Math.max(...gaps).toFixed(1)} units) and a click on the slime only jumps`,
    rise > 10 &&
      Math.min(...gaps) > 0 &&
      Math.max(...gaps) - Math.min(...gaps) < 0.35 * rise &&
      jev.events.join() === 'jump' &&
      u2.sw === 'on',
    JSON.stringify({ ride, jev }),
  );
  await sleep(1100);
  await h.move(700, 600, 3);
}

async function umbrellaFoldsAndReopens(ctx) {
  const { h, E, P, um } = ctx;
  // A click on the open umbrella closes it; Enter opens it again.
  const u3a = await um();
  await h.move(u3a.btn[0], u3a.btn[1], 4);
  await sleep(200);
  await h.click(u3a.btn[0], u3a.btn[1]);
  await sleep(900);
  const u3 = await um();
  await E(`document.querySelector('.mo-btn-umbrella').focus()`);
  await h.key('Enter');
  await sleep(900);
  const u4 = await um();
  h.check(
    P +
      'a click on the open umbrella (its button over the canopy) folds it back at the side, and Enter on the focused button opens it again; neither jumps',
    u3.sw === 'off' &&
      u3.openShown < 0.02 &&
      u3.ev.join() === 'prop:umbrella' &&
      !u3.joy &&
      u4.sw === 'on' &&
      u4.openShown > 0.98 &&
      u4.ev.join() === 'prop:umbrella' &&
      !u4.joy,
    JSON.stringify({ u3, u4 }),
  );
}

async function umbrellaFoldsWithTheOutfit(ctx) {
  const { h, E, P, um } = ctx;
  // It stays open until the outfit changes, then folds in the transition,
  // and comes back closed.
  await E(at('rain', false));
  const fold = await E(
    `(() => { const n = document.querySelector('[data-part="cloudy.umbrella-open"]'); return { anims: n.getAnimations().length, sw: document.querySelector('.logo').getAttribute('data-switch-umbrella') }; })()`,
  );
  await sleep(1700);
  await E(at('cloudy'));
  await sleep(900);
  const u5 = await um();
  h.check(
    P + 'open until the outfit changes: leaving the cloudy outfit folds it in the transition, and the umbrella comes back closed',
    fold.anims > 0 && fold.sw === 'on' && u5.sw === 'off' && u5.openShown < 0.02,
    JSON.stringify({ fold, u5 }),
  );
}

async function umbrellaHeldStill(ctx) {
  const { h, E, P } = ctx;
  // Reduced motion: it simply shows open or closed.
  await h.page('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await sleep(200);
  await E(`MascotOutfits.poke(document.querySelector('.logo'), 'umbrella'); true`);
  await sleep(50);
  const rm = await E(
    `(() => { const m = document.querySelector('.logo'); return { sw: m.getAttribute('data-switch-umbrella'), shown: Number(getComputedStyle(m.querySelector('.t-umb-open')).opacity), running: m.getAnimations({ subtree: true }).filter((a) => a instanceof CSSTransition).length }; })()`,
  );
  await E(`MascotOutfits.poke(document.querySelector('.logo'), 'umbrella'); true`);
  await h.page('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
  h.check(
    P + 'under reduced motion the umbrella simply shows open (no motion)',
    rm.sw === 'on' && rm.shown > 0.98 && rm.running === 0,
    JSON.stringify(rm),
  );
}

async function umbrellaGeometry(ctx) {
  const { E } = ctx;
  const geo = () =>
    E(
      `(() => { const m = document.querySelector('.logo'), r = m.querySelector('svg').getBoundingClientRect(), k = r.width / 120; return { left: r.left, top: r.top, k, size: r.width, sw: m.getAttribute('data-switch-umbrella'), shown: Number(getComputedStyle(m.querySelector('.t-umb-open')).opacity) }; })()`,
    );
  const state = () =>
    E(
      `(() => { const m = document.querySelector('.logo'); return { sw: m.getAttribute('data-switch-umbrella'), shown: Number(getComputedStyle(m.querySelector('.t-umb-open')).opacity), ev: window.__ev.splice(0), joy: m.classList.contains('m-joy') }; })()`,
    );
  Object.assign(ctx, { geo, state });
}

async function canopyPoint(ctx, ux, uy, bad) {
  const { h, E, geo, state } = ctx;
  // closed -> open with a click on the folded umbrella at the side
  let st = await state();
  if (st.sw !== 'on') {
    const b = await E(
      `(() => { const r = document.querySelector('.mo-btn-umbrella').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`,
    );
    await h.move(b[0], b[1], 3);
    await h.click(b[0], b[1]);
    await sleep(800);
    st = await state();
    if (st.sw !== 'on' || st.shown < 0.98) {
      bad.push({ open: [ux, uy], st });
      return;
    }
  }
  const g = (ctx.g = await geo());
  await E(`window.__ev.splice(0); true`);
  const x = g.left + ux * g.k,
    y = g.top + uy * g.k;
  await h.move(x, y, 3);
  await sleep(80);
  await h.click(x, y);
  await sleep(800);
  st = await state();
  if (st.sw !== 'off' || st.shown > 0.02 || st.ev.join() !== 'prop:umbrella' || st.joy) bad.push({ at: [ux, uy], st });
}

async function canopyFolds(ctx, scale, THEME) {
  const { h, P, geo } = ctx;
  const pts = [
    [22, 12],
    [30, -8],
    [40, 10],
    [58.8, -13],
    [58.8, 6],
    [75, -2],
    [86, 10],
    [94, 13],
    [58.8, 22],
    [58.8, 29],
  ];
  const bad = [];
  ctx.g = await geo();
  for (const [ux, uy] of pts) {
    await canopyPoint(ctx, ux, uy, bad);
  }
  h.check(
    P +
      `(${THEME}, ${scale}x, logo ${ctx.g.size.toFixed(0)} px) a real click at ${pts.length} points of the open canopy and handle folds the umbrella (no jump); a click on the folded one opens it again`,
    !bad.length,
    JSON.stringify(bad.slice(0, 4)),
  );
}

async function bodyStillJumps(ctx, scale, THEME) {
  const { h, E, P, state } = ctx;
  // the body still only jumps, with the umbrella open
  let st = await state();
  if (st.sw !== 'on') {
    const b = await E(
      `(() => { const r = document.querySelector('.mo-btn-umbrella').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`,
    );
    await h.move(b[0], b[1], 3);
    await h.click(b[0], b[1]);
    await sleep(800);
  }
  const bodyBad = [];
  for (const [fx, fy] of [
    [0.5, 0.7],
    [0.35, 0.65],
    [0.65, 0.65],
    [0.5, 0.55],
  ]) {
    await sleep(1200);
    await E(`window.__ev.splice(0); true`);
    const bx = ctx.g.left + fx * ctx.g.size,
      by = ctx.g.top + fy * ctx.g.size;
    await h.move(bx, by, 3);
    await h.click(bx, by);
    await sleep(250);
    const r = await state();
    if (r.sw !== 'on' || r.ev.join() !== 'jump') bodyBad.push({ at: [fx, fy], r });
  }
  h.check(
    P + `(${THEME}, ${scale}x) with the umbrella open, clicks on the slime's body only jump and leave it open`,
    !bodyBad.length,
    JSON.stringify(bodyBad.slice(0, 3)),
  );
}

async function umbrellaAtScale(ctx, scale, THEME) {
  const { h, E, srv } = ctx;
  await h.page('Emulation.setDeviceMetricsOverride', { width: 1470, height: 900, deviceScaleFactor: scale, mobile: false });
  await h.load(srv.base);
  await E(`(async () => { ${STORE} S.holdForTest(true); return true; })()`);
  await E(PK_HELPERS);
  await E(PK_LISTEN);
  await E(at('cloudy'));
  await sleep(1300);
  await umbrellaGeometry(ctx);
  await canopyFolds(ctx, scale, THEME);
  await bodyStillJumps(ctx, scale, THEME);
}

async function umbrellaClickedAnywhere(ctx) {
  const { E } = ctx;
  // The open umbrella is clicked closed anywhere on its canopy and
  // its handle, with real clicks, at the real logo size on a 1x and a 2x
  // screen; a click on the body still only jumps.
  const THEME = await E(`document.documentElement.dataset.theme || 'dark'`);
  for (const scale of [1, 2]) {
    await umbrellaAtScale(ctx, scale, THEME);
  }
}

async function buttonsCoverTheirProps(ctx) {
  const { h, E, P } = ctx;
  // Every clickable prop's button covers the whole drawn prop (none is
  // sized around a part that is gone), measured in each prop's resting state.
  for (const [outfit, prop] of [
    ['sunny', 'glass'],
    ['rain', 'mug'],
    ['night', 'lamp'],
  ]) {
    await E(at(outfit));
    await sleep(1400);
    const cov =
      await E(`(() => { const m = document.querySelector('.logo'), r = m.querySelector('svg').getBoundingClientRect(), k = r.width / 120;
      const part = document.querySelector('.mo-props [data-part="${outfit}.${prop}"]'), b = document.querySelector('.mo-btn-${prop}').getBoundingClientRect();
      let L = 1e9, T = 1e9, R = -1e9, B = -1e9;
      for (const n of part.querySelectorAll('path, rect, ellipse, circle')) { if (n.closest('[data-hit="no"]') || n.closest('clipPath') || getComputedStyle(n).display === 'none') continue; const q = n.getBoundingClientRect(); if (!q.width && !q.height) continue; L = Math.min(L, q.left); T = Math.min(T, q.top); R = Math.max(R, q.right); B = Math.max(B, q.bottom); }
      return { art: [L, T, R, B].map((v, i) => Math.round(((i % 2 ? v - r.top : v - r.left) / k) * 10) / 10), btn: [b.left, b.top, b.right, b.bottom].map((v, i) => Math.round(((i % 2 ? v - r.top : v - r.left) / k) * 10) / 10) }; })()`);
    h.check(
      P + `the ${prop}'s button ${JSON.stringify(cov.btn)} covers the whole drawn ${prop} ${JSON.stringify(cov.art)}`,
      cov.btn[0] <= cov.art[0] + 0.6 && cov.btn[1] <= cov.art[1] + 0.6 && cov.btn[2] >= cov.art[2] - 0.6 && cov.btn[3] >= cov.art[3] - 0.6,
      JSON.stringify(cov),
    );
  }
}

async function drinksOnA4xScreen(ctx) {
  const { h, E, srv } = ctx;
  await h.viewport(1470, 900);
  await h.load(srv.base);
  await E(`(async () => { ${STORE} S.holdForTest(true); return true; })()`);
  await E(PK_HELPERS);
  await E(PK_LISTEN);

  // The same drinks drawn on a 4x screen (the logo at its real size,
  // every pixel four device pixels).
  await h.page('Emulation.setDeviceMetricsOverride', { width: 1470, height: 900, deviceScaleFactor: 4, mobile: false });
  await h.load(srv.base);
  await E(`(async () => { ${STORE} S.holdForTest(true); return true; })()`);
  await E(PK_HELPERS);
  await E(PK_LISTEN);
  await E(at('sunny'));
  await drinkOnLogo(ctx, '.logo', 'glass', 'sunny', 'the live logo on a 4x screen, the lemonade');
  await E(at('rain'));
  await drinkOnLogo(ctx, '.logo', 'mug', 'rain', 'the live logo on a 4x screen, the cocoa');
  await h.viewport(1470, 900);
  await sleep(300);
}

async function scenesToAndFromNone(ctx) {
  const { h, E, P, L } = ctx;
  // The scenes to and from no outfit (by day without a weather
  // reading), each started by the page's own rules: its own name and
  // steps, transform and opacity only, ending in the right outfit.
  const noneRows = [];
  for (const o of ['night', 'rain', 'cloudy', 'sunny']) {
    for (const [from, to] of [
      ['none', o],
      [o, 'none'],
    ]) {
      const key = from + '>' + to,
        def = L.transitions[key];
      await E(at(from));
      await sleep(150);
      await E(at(to, false));
      const begun = await E(`(() => { const logo = document.querySelector('.logo'), i = MascotOutfits.info(logo);
        const anims = [...logo.querySelectorAll('[data-part], .mo-act'), ...document.querySelectorAll('.mo-props [data-part]')].flatMap((n) => n.getAnimations()
          .filter((a) => !(a instanceof CSSAnimation) && !(a instanceof CSSTransition)));
        const keys = [...new Set(anims.flatMap((a) => a.effect.getKeyframes().flatMap((f) => Object.keys(f))))].filter((k) => !['offset', 'easing', 'composite', 'computedOffset'].includes(k));
        return { playing: i.playing ? i.playing.from + '>' + i.playing.to : '', name: i.playing ? i.playing.name : '', ms: i.playing ? i.playing.ms : 0, keys,
          steps: anims.map((a) => { const t = a.effect.getTiming(); const n = a.effect.target; return (n.getAttribute('data-part') || 'act') + '@' + t.delay + '+' + t.duration; }) }; })()`);
      await sleep((begun.ms || 900) + 350);
      const end = await E(
        `(() => { const logo = document.querySelector('.logo'); return { outfit: logo.dataset.outfit || '', playing: logo.dataset.outfitPlaying || '', face: logo.dataset.face }; })()`,
      );
      // (A part of a switch's state that does not show is left alone.)
      const hidden = [from, to]
        .filter((x) => x !== 'none')
        .flatMap((x) =>
          [...(L.outfits[x].worn || []), ...(L.outfits[x].props || [])]
            .filter((q) => q.switch && q.when && q.when !== initialOf(L.props[q.switch]))
            .map((q) => x + '.' + q.name),
        );
      const missing = def
        ? def.steps
            .filter((st) => !hidden.includes(st.part) && !begun.steps.includes(st.part + '@' + st.at + '+' + st.ms))
            .map((st) => st.part + '@' + st.at)
        : ['no scene'];
      noneRows.push({ key, begun: { playing: begun.playing, name: begun.name, ms: begun.ms, keys: begun.keys }, missing, end });
    }
  }
  const noneBad = noneRows.filter(
    (r) =>
      !(
        r.begun.playing === r.key &&
        r.begun.name === L.transitions[r.key].name &&
        r.begun.ms === L.transitions[r.key].ms &&
        r.begun.keys.every((k) => k === 'opacity' || k === 'transform') &&
        !r.missing.length &&
        r.end.outfit === r.key.split('>')[1] &&
        !r.end.playing &&
        r.end.face === FACE[r.end.outfit]
      ),
  );
  h.check(
    P +
      `the ${noneRows.length} scenes to and from no outfit (${noneRows.map((r) => r.key).join(', ')}) start by the page's own rules, play their own steps by transform and opacity and end in the right outfit with its face`,
    noneRows.length === 8 && !noneBad.length,
    JSON.stringify(noneBad.slice(0, 3)),
  );
}

async function drinkTouchesTheMouth(ctx, prop, r) {
  const { h } = ctx;
  h.check(
    `(THEMES.md, drinks) a click on the ${prop} (real mouse) brings its ${prop === 'juice' ? 'straw tip' : 'rim'} exactly to the mouth's middle while it touches (${r.touch} to ${r.leave} ms, every 20 ms: at most ${r.maxGap.toFixed(3)} units), and away before and after`,
    r.on.length >= 10 && r.maxGap < 0.05 && r.off.every((x) => x.gap > 2),
    JSON.stringify(r.rows.filter((x) => x.t >= r.touch && x.t <= r.leave && x.gap >= 0.05).slice(0, 3)),
  );
}

async function drinkKeepsToTheFloor(ctx, prop, r) {
  const { h } = ctx;
  h.check(
    `the ${prop}: the drinking face only round the touch, the slime leaning toward it (its head ${r.lean.toFixed(1)} units) without leaving the floor (${r.floor.toFixed(2)} units) and without the jump, inside the logo's area`,
    r.face && r.lean > 1.2 && r.floor < 0.15 && r.ev.events.join() === 'prop:' + prop && !r.ev.joy && !r.ev.hearts && !r.area.length,
    JSON.stringify({ face: r.face, lean: r.lean, floor: r.floor, ev: r.ev, area: r.area }),
  );
}

async function drinksReachTheMouth(ctx) {
  const { E, drinkRun } = ctx;
  await E(at('cloudy'));
  await sleep(300);
  for (const prop of ['juice', 'cup']) {
    const r = await drinkRun(prop);
    await drinkTouchesTheMouth(ctx, prop, r);
    await drinkKeepsToTheFloor(ctx, prop, r);
  }
}

async function drinkingFaceCrossFades(ctx) {
  const { h, E } = ctx;
  // The drinking face is a cross-fade like every change of face.
  await E(`MascotOutfits.poke(document.querySelector('.logo'), 'juice')`);
  const fadeIn =
    await E(`new Promise((res) => { const m = document.querySelector('.logo'); const ob = new MutationObserver(() => { if (!m.classList.contains('m-sip')) return; ob.disconnect();
    requestAnimationFrame(() => { const t = m.getAnimations({ subtree: true }).filter((a) => a instanceof CSSTransition && a.transitionProperty === 'opacity' && a.effect.target.matches('.m-face'));
      res({ n: t.length, timing: [...new Set(t.map((a) => getComputedStyle(a.effect.target).transitionDuration + ' ' + getComputedStyle(a.effect.target).transitionTimingFunction))] }); }); });
    ob.observe(m, { attributes: true, attributeFilter: ['class'] }); })`);
  await sleep(1700);
  h.check(
    'the face changes into the drinking face with the usual whole-face cross-fade (300 ms, cubic-bezier(0.2, 0.7, 0.2, 1))',
    fadeIn.n >= 2 && fadeIn.timing.join() === '0.3s cubic-bezier(0.2, 0.7, 0.2, 1)',
    JSON.stringify(fadeIn),
  );
}

async function clickWhileDrinking(ctx) {
  const { h, E } = ctx;
  // A click on the slime while it drinks: only the jump, the drink back.
  await E(`MascotOutfits.poke(document.querySelector('.logo'), 'cup'); window.__moEvents = []; true`);
  await sleep(450);
  const dsp = await E(SPOTS('cup'));
  await h.click(dsp.body[0], dsp.body[1]);
  await sleep(100);
  const cut = await E(
    `(() => { const m = document.querySelector('.logo'); return { ev: window.__moEvents.splice(0), prop: MascotOutfits.info(m).prop, sip: Mascots.sipping(m), joy: m.classList.contains('m-joy') }; })()`,
  );
  h.check(
    'a click on the slime while it drinks only jumps; the drink goes back',
    cut.ev.join() === 'jump' && cut.joy && !cut.prop && !cut.sip,
    JSON.stringify(cut),
  );
  await sleep(1300);
}

async function sceneWithASip(ctx) {
  const { h, E, DL } = ctx;
  // A transition with a last sip drinks the same way.
  await E(at('cloudy'));
  await sleep(200);
  await E(at('night', false));
  const ds = DL.transitions['cloudy>night'],
    dcup = DL.props.cup.drink,
    sT = ds.drink.at + (dcup.at || 0) + dcup.reach,
    sL = sT + dcup.hold;
  const sRows = [];
  for (let t = 0; t <= ds.ms; t += 25) {
    // (The pointer's lean is set aside in 200 ms of real time, as it is
    // before the touch when the scene plays.)
    await E(
      `(() => { MascotOutfits.seek(document.querySelector('.logo'), ${t}, true); document.getAnimations().forEach((a) => { if (a instanceof CSSTransition) a.finish(); }); return true; })()`,
    );
    sRows.push(
      Object.assign(
        { t },
        await E(`(() => { const m = document.querySelector('.logo'); return { gap: __dk.gap(m, 'cup'), sip: Mascots.sipping(m) }; })()`),
      ),
    );
  }
  await E(`MascotOutfits.finish(document.querySelector('.logo')); true`);
  const sOn = sRows.filter((r) => r.t >= sT && r.t <= sL);
  h.check(
    `a transition with a drink ("${ds.name}") drinks the same way: the rim on the mouth from ${sT} to ${sL} ms (at most ${Math.max(...sOn.map((r) => r.gap)).toFixed(3)} units) with the drinking face`,
    sOn.length >= 8 &&
      sOn.every((r) => r.gap < 0.05 && (r.sip || r.t >= sL)) &&
      sRows.filter((r) => r.t < sT - 160 || r.t > sL + 25).every((r) => !r.sip),
    JSON.stringify(sOn.filter((r) => r.gap >= 0.05 || (!r.sip && r.t < sL)).slice(0, 3)),
  );
}

async function drinkUnderReducedMotion(ctx) {
  const { h, E } = ctx;
  await E(at('cloudy'));
  await h.page('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await sleep(200);
  const rmd =
    await E(`(async () => { const m = document.querySelector('.logo'); MascotOutfits.poke(m, 'juice'); await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const anims = [...m.querySelectorAll('.m-drink, .m-bob')].flatMap((n) => n.getAnimations()).filter((a) => !(a instanceof CSSAnimation) && !(a instanceof CSSTransition)).length;
    const r = { gap: __dk.gap(m, 'juice'), sip: Mascots.sipping(m), anims }; MascotOutfits.seekProp(m, 99999, false); return r; })()`);
  await h.page('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
  h.check(
    'under reduced motion a drink is at the mouth at once, with the drinking face and no lean or swallow',
    rmd.gap < 0.05 && rmd.sip && rmd.anims === 0,
    JSON.stringify(rmd),
  );
}

async function switchThatComesOff(ctx) {
  const { h, E, DL } = ctx;
  // A switch that comes off, its button elsewhere while off.
  await E(at('night'));
  await sleep(300);
  const swOff =
    await E(`(() => { const m = document.querySelector('.logo'), b = document.querySelector('.mo-btn-candle'), r = b.getBoundingClientRect(), k = m.getBoundingClientRect().width / 120;
    return { sw: m.getAttribute('data-switch-candle'), pressed: b.getAttribute('aria-pressed'), tip: b.getAttribute('aria-label'), box: [(r.left - m.getBoundingClientRect().left) / k, (r.top - m.getBoundingClientRect().top) / k].map((v) => Math.round(v)) }; })()`);
  const cs = await E(SPOTS('candle'));
  await E(EVENTS);
  await h.click(cs.mid[0], cs.mid[1]);
  await sleep(200);
  const swOn =
    await E(`(() => { const m = document.querySelector('.logo'), b = document.querySelector('.mo-btn-candle'), r = b.getBoundingClientRect(), k = m.getBoundingClientRect().width / 120;
    return { sw: m.getAttribute('data-switch-candle'), pressed: b.getAttribute('aria-pressed'), tip: b.getAttribute('aria-label'), box: [(r.left - m.getBoundingClientRect().left) / k, (r.top - m.getBoundingClientRect().top) / k].map((v) => Math.round(v)) }; })()`);
  const swEv = await E(EVENTS);
  const cdef = DL.props.candle;
  h.check(
    'THEMES.md: a switch with "initial": "off" comes off (its tooltip and aria-pressed say so), its button at "hitOff"; a click turns it on and moves the button to "hit"',
    swOff.sw === 'off' &&
      swOff.pressed === 'false' &&
      swOff.tip === cdef.tipOff &&
      swOff.box.join() === cdef.hitOff.slice(0, 2).join() &&
      swOn.sw === 'on' &&
      swOn.pressed === 'true' &&
      swOn.tip === cdef.tip &&
      swOn.box.join() === cdef.hit.slice(0, 2).join() &&
      swEv.events.join() === 'prop:candle' &&
      !swEv.joy,
    JSON.stringify({ swOff, swOn, swEv }),
  );
}

async function slowMotionSlowsADrink(ctx) {
  const { h, E } = ctx;
  // Slow motion slows a drink too (MascotOutfits.setRate on the live logo).
  await E(at('cloudy'));
  await sleep(300);
  await E(`MascotOutfits.setRate(document.querySelector('.logo'), 0.25); true`);
  const bc = (await E(SPOTS('juice'))).mid;
  await h.click(bc[0], bc[1]);
  await sleep(150);
  const slowProp =
    await E(`(() => { const m = document.querySelector('.logo'); const rates = [...new Set([...m.nextElementSibling.querySelectorAll('*'), ...m.querySelectorAll('*')].flatMap((n) => n.getAnimations())
    .filter((a) => !(a instanceof CSSAnimation) && !(a instanceof CSSTransition)).map((a) => a.playbackRate))]; return { rates, prop: MascotOutfits.info(m).prop }; })()`);
  await E(
    `(() => { const m = document.querySelector('.logo'); MascotOutfits.seekProp(m, 99999, false); MascotOutfits.setRate(m, 1); return true; })()`,
  );
  h.check(
    "slow motion (0.25x on the live logo) slows a prop's click too (the drink at 0.25x, clicked with the real mouse)",
    slowProp.prop === 'juice' && slowProp.rates.join() === '0.25',
    JSON.stringify(slowProp),
  );
}

Harness.main(async (h) => {
  const bin = h.build();
  await h.browser();
  // The logo and its outfits are the Slimes mode's mark (the Professional bar has a neutral one): open in Slimes mode.
  await h.page('Page.addScriptToEvaluateOnNewDocument', {
    source: `try { localStorage.setItem('agent-monitor.agents.mode', '"slimes"'); } catch (e) {}`,
  });
  // These checks read the drawing's own movements, so no canvas paints the logo here (engine/gl.js).
  await h.page('Page.addScriptToEvaluateOnNewDocument', { source: 'window.MascotGLOff = true' });
  if (h.opts.only === 'bar') return barJump(h, bin);
  if (h.opts.only === 'app') return appLogo(h, bin);
  if (h.opts.only === 'default') return suite(h, bin, 'default', null);
  if (h.opts.only === 'example') return suite(h, bin, 'example', { builtin: 'example' });
  if (h.opts.only === 'packs') {
    await plainPack(h, bin);
    return drinks(h, bin);
  }
  // The same rules for the documented example pack and for the app's own
  // logo, the built-in default pack (no theme named in the configuration).
  await suite(h, bin, 'example', { builtin: 'example' });
  await suite(h, bin, 'default', null);
  if (h.opts.only === 'clicks') return;
  await appLogo(h, bin);
  await barJump(h, bin);
  await plainPack(h, bin);
  await drinks(h, bin);
});

// A switch's two states: the one it comes in with its outfit ("initial",
// "on" unless the pack says "off") and the other.
const initialOf = (def) => (def && def.initial === 'off' ? 'off' : 'on');
const flip = (state) => (state === 'on' ? 'off' : 'on');
// The page's clock and weather for the same outfit by another reading
// (the night: later and raining; by day: another weather of the outfit).
const AGAIN = { night: [2, 0, 0, 'rain'], rain: [12, 0, 0, 'snow'], cloudy: [12, 0, 0, 'fog'], sunny: [9, 0, 0, 'clear'] };

// The outfits on the monitor page, with the given pack (null: none
// named in the configuration, the built-in default pack).
async function suite(h, bin, packName, theme) {
  const E = (x) => h.evaluate(x);
  const cfg = path.join(h.work, packName + '.json');
  config(cfg, false, theme);
  const srv = await h.serve(bin, ['-config', cfg, '-no-containers']);
  await h.viewport(1470, 900);
  await h.load(srv.base);
  const P = `the ${packName} pack: `;

  const ctx = { h, E, P, cfg, theme, packName };
  await offByDefault(ctx);
  await switchedOnByTheFile(ctx);
  await dressesTheLogo(ctx);
  // From here the stream is held, so the made-up weather stays.
  await E(`(async () => { ${STORE} S.holdForTest(true); return true; })()`);
  await E(LISTEN);

  await followsNightAndWeather(ctx);
  await partsReader(ctx);
  // --only clicks runs the setup above and the two clicks, nothing else.
  const clicksOnly = h.opts.only === 'clicks';
  if (!clicksOnly) {
    await changesAndAreas(ctx);
  }

  await theTwoClicks(ctx);
  if (clicksOnly) return;

  await propReactions(ctx);
  await switchesStayUntilClicked(ctx);
  await switchedOffPartsLeftAlone(ctx);
  await keyboardAnswers(ctx);
  await lostConnection(ctx);
  await reducedMotionCrossFade(ctx);
  await switchedOffAgain(ctx);
  h.check(P + 'no console errors or CSP violations on the live page', h.problems.length === 0, h.problems.slice(0, 3).join(' | '));
  await h.page('Page.navigate', { url: 'about:blank' });
  await h.stopChild(srv.child);
}

// The app's own logo (the built-in default pack): its drinks,
// the last sip, the kite's string and the umbrella, at
// the top bar's real size on a 2x and on a 4x screen, and its scenes to
// and from no outfit, all on the monitor page.
const PK_LISTEN = `(() => { if (!window.__ev) { window.__ev = []; document.addEventListener('mascotclick', () => window.__ev.push('jump')); document.addEventListener('outfitprop', (e) => window.__ev.push('prop:' + e.detail.prop)); } return true; })()`;
const PK_EVENTS = (sel = '.logo') => `(() => { const e = window.__ev.splice(0); const logo = document.querySelector('${sel}');
  return { events: e, joy: logo.classList.contains('m-joy'), hearts: logo.querySelectorAll('.m-hearts > *').length }; })()`;

// Page helpers: a mascot's body, mouth, floor and the logo's area.
const PK_HELPERS = `window.__pk = {
  units(m) { return m.getBoundingClientRect().width / 120; },
  toUnits(m, x, y) { const r = m.querySelector('svg').getBoundingClientRect(), k = r.width / 120; return [(x - r.left) / k, (y - r.top) / k]; },
  // The drink's point that meets the mouth, and the mouth's middle (screen).
  touch(m, prop) {
    const def = Mascots.themeData().logo.props[prop];
    const node = m.nextElementSibling.querySelector('.mo-o-' + def.outfit + ' .' + def.drink.carry);
    // The straw's own tip where there is a straw (the end of its drawn
    // path, wherever it has turned), else the drink's point.
    const straw = node.querySelector('.t-straw path');
    let p;
    if (straw) { const e = straw.getPointAtLength(straw.getTotalLength()); p = new DOMPoint(e.x, e.y).matrixTransform(straw.getScreenCTM()); }
    else p = new DOMPoint(def.drink.touch[0], def.drink.touch[1]).matrixTransform(node.getScreenCTM());
    const mouth = m.querySelector('.m-face-drink .m-pursed');
    const c = new DOMPoint(Number(mouth.getAttribute('cx')), Number(mouth.getAttribute('cy'))).matrixTransform(mouth.getScreenCTM());
    return Math.hypot(p.x - c.x, p.y - c.y) / this.units(m);
  },
  // The lowest point of the body (its floor), in units of the box.
  floor(m) { const b = m.querySelector('.m-jelly > path').getBoundingClientRect(); return this.toUnits(m, 0, b.bottom)[1]; },
  top(m) { const b = m.querySelector('.m-jelly > path').getBoundingClientRect(); return this.toUnits(m, b.left + b.width / 2, b.top); },
  level(m, cls) { const n = m.nextElementSibling.querySelector('.' + cls); return new DOMMatrix(getComputedStyle(n).transform).f; },
  // Every drawn shape of the outfit (props and worn) inside the slot and
  // on screen, clear of the program's name.
  area(m) {
    const slot = m.parentNode.getBoundingClientRect(), name = document.querySelector('.app-name');
    const nb = name ? name.getBoundingClientRect() : null, bad = [];
    const nodes = [...m.querySelectorAll('.mo-worn *'), ...m.nextElementSibling.querySelectorAll('*')].filter((n) => n instanceof SVGGeometryElement);
    for (const n of nodes) {
      let o = 1;
      for (let x = n; x && x.nodeType === 1 && x !== m.parentNode; x = x.parentNode) { const cs = getComputedStyle(x); if (cs.display === 'none') { o = 0; break; } o *= Number(cs.opacity); }
      if (o < 0.02) continue;
      const r = n.getBoundingClientRect();
      if (!r.width && !r.height) continue;
      if (r.left < slot.left - 0.5 || r.right > slot.right + 0.5 || r.top < slot.top - 0.5 || r.bottom > slot.bottom + 0.5) bad.push('outside ' + (n.closest('[data-part]') || {}).dataset?.part);
      if (r.top < -0.5) bad.push('above the window');
      if (nb && r.left < nb.right && r.right > nb.left && r.top < nb.bottom && r.bottom > nb.top) bad.push('over the name');
    }
    return [...new Set(bad)];
  },
  // The kite's string: its slime end on the body's outline (inside the
  // body or within half a unit of its edge), its kite end on the kite.
  kite(m) {
    const s = m.querySelector('.t-kite-string');
    if (!s) return { missing: true };
    const len = s.getTotalLength(), a = s.getPointAtLength(len), b = s.getPointAtLength(0);
    const sc = s.getScreenCTM(), A = new DOMPoint(a.x, a.y).matrixTransform(sc), B = new DOMPoint(b.x, b.y).matrixTransform(sc);
    const body = m.querySelector('.m-jelly > path'), bi = body.getScreenCTM().inverse();
    const k = this.units(m);
    let slime = Infinity;
    for (let dx = -0.6; dx <= 0.61; dx += 0.15) for (let dy = -0.6; dy <= 0.61; dy += 0.15) {
      if (Math.hypot(dx, dy) > 0.6) continue;
      const q = new DOMPoint(A.x + dx * k, A.y + dy * k).matrixTransform(bi);
      if (body.isPointInFill(q)) slime = Math.min(slime, Math.hypot(dx, dy));
    }
    const sails = [...m.querySelectorAll('.t-kite-art > path')].filter((p) => p.getAttribute('fill') && p.getAttribute('fill') !== 'none');
    const onKite = sails.some((p) => p.isPointInFill(new DOMPoint(B.x, B.y).matrixTransform(p.getScreenCTM().inverse())) || p.isPointInStroke(new DOMPoint(B.x, B.y).matrixTransform(p.getScreenCTM().inverse())));
    return { slime: slime === Infinity ? -1 : Math.round(slime * 100) / 100, kite: onKite };
  }
};
true`;

// The animations of a mascot and its props' layer (not the CSS idle
// motion), frozen at t ms of a prop's click.
const PK_FREEZE = (sel, t) => `(() => { const m = document.querySelector('${sel}'); MascotOutfits.seekProp(m, ${t}, true);
  document.getAnimations().forEach((a) => { if (a instanceof CSSTransition) a.finish(); if (a instanceof CSSAnimation) { a.pause(); a.currentTime = 0; } }); return true; })()`;

async function appLogo(h, bin) {
  const P = "the app's own logo: ";
  const E = (x) => h.evaluate(x);
  const cfg = path.join(h.work, 'app-logo.json');
  config(cfg, true, null);
  const srv = await h.serve(bin, ['-config', cfg, '-no-containers']);
  await h.viewport(1470, 900);
  await h.load(srv.base);
  await E(`(async () => { ${STORE} S.holdForTest(true); return true; })()`);
  await E(PK_HELPERS);
  await E(PK_LISTEN);
  const L = await E(`Mascots.themeData().logo`);
  const ctx = { h, E, P, srv, L };

  await lemonadeAndCocoa(ctx);
  await clickWhileSipping(ctx);
  await drinkHeldStill(ctx);
  await lastSipScene(ctx);
  await kiteStaysAttached(ctx);
  await kiteHasNoClick(ctx);
  await umbrellaReader(ctx);
  await umbrellaOpens(ctx);
  await umbrellaRidesTheJump(ctx);
  await umbrellaFoldsAndReopens(ctx);
  await umbrellaFoldsWithTheOutfit(ctx);
  await umbrellaHeldStill(ctx);
  await umbrellaClickedAnywhere(ctx);
  await buttonsCoverTheirProps(ctx);
  await drinksOnA4xScreen(ctx);
  await scenesToAndFromNone(ctx);
  h.check(P + 'no console errors or CSP violations', h.problems.length === 0, h.problems.slice(0, 3).join(' | '));
  await h.page('Page.navigate', { url: 'about:blank' });
  await h.stopChild(srv.child);
}

// In the page: the jump's own animations, held and stepped through; its end is
// the body at rest.
const JUMP_FRAMES = `(() => { const logo = document.querySelector('.logo'), body = logo.querySelector('.m-jelly > path');
        const anims = [logo, ...document.querySelectorAll('.mo-props')].flatMap((n) => n.getAnimations({ subtree: true }))
          .filter((a) => !(a instanceof CSSAnimation) && !(a instanceof CSSTransition));
        anims.forEach((a) => a.pause());
        const topAt = (t) => { anims.forEach((a) => { a.currentTime = t; }); return body.getBoundingClientRect().top; };
        // The highest the body and each drawn part of the outfit come.
        const shown = ${SHOWN}, tops = {};
        const drawn = [...logo.querySelectorAll('.mo-worn *'), ...document.querySelectorAll('.mo-props *')].filter((n) => n instanceof SVGGeometryElement);
        const see = (name, top) => { tops[name] = Math.min(tops[name] ?? Infinity, Math.round(top * 10) / 10); };
        // A turned shape's box reaches higher than the shape: past the edge,
        // the points of its outline are asked.
        const topOf = (n) => {
          const box = n.getBoundingClientRect().top;
          if (box >= 0) return box;
          const m = n.getScreenCTM(), length = n.getTotalLength();
          return Math.min(...Array.from({ length: 101 }, (_, i) => n.getPointAtLength(length * i / 100).matrixTransform(m).y));
        };
        const rest = topAt(950);
        let high = rest;
        for (let t = 0; t < 950; t += 10) {
          const top = topAt(t);
          high = Math.min(high, top);
          see('body', top);
          for (const n of drawn) if (shown(n) >= 0.02) see((n.closest('[data-part]') || n).getAttribute('data-part') || n.getAttribute('class') || n.tagName, topOf(n));
        }
        anims.forEach((a) => { a.currentTime = 0; a.play(); });
        return { size: parseFloat(getComputedStyle(logo).width), rise: Math.round((rest - high) * 10) / 10, tops }; })()`;

// One click on the bar's slime in one outfit, or with the umbrella open.
async function oneBarJump(h, name) {
  const E = (x) => h.evaluate(x);
  await h.move(300, 500, 2);
  await E(at(name === 'umbrella' ? 'cloudy' : name));
  if (name === 'umbrella') await E(`MascotOutfits.poke(document.querySelector('.logo'), 'umbrella'); true`);
  await sleep(1300);
  const spot = await E(
    `(() => { const r = document.querySelector('.logo').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height * 0.6]; })()`,
  );
  await E(EVENTS);
  await h.click(spot[0], spot[1]);
  const r = await E(JUMP_FRAMES);
  await sleep(150);
  const row = Object.assign({ name }, r, await E(EVENTS));
  await sleep(1200);
  return row;
}

/** What the jumps of one size of the bar showed: risen, hearts, its size, inside the window. */
function judgeTheJumps(h, rows, w) {
  console.log('      ' + rows.map((r) => r.name + ' ' + r.rise).join(', ') + ' (px at ' + rows[0].size + ' px)');
  const bad = rows.filter((r) => !(r.rise >= 5 && r.events.join() === 'jump' && r.hearts > 0));
  h.check(
    `a click on the bar's slime (${rows[0].size} px) raises its body by at least 5 px and brings hearts in every outfit, and with the umbrella open`,
    !bad.length,
    JSON.stringify(bad),
  );
  const size = w > 500 ? 36 : 32;
  h.check(
    `the bar's slime is ${size} px in a window ${w} px wide`,
    rows.every((r) => r.size === size),
    JSON.stringify(rows.map((r) => r.size)),
  );
  // Only the kite may leave the window, and the open umbrella by 5 px.
  const edge = (part) => (/kite/.test(part) ? -Infinity : part === 'cloudy.umbrella-open' ? -5 : 0);
  const out = rows.flatMap((r) =>
    Object.entries(r.tops)
      .filter(([part, top]) => top < edge(part))
      .map(([part, top]) => ({ outfit: r.name, part, top })),
  );
  const bare = rows.filter((r) => r.name !== 'none' && Object.keys(r.tops).length < 2).map((r) => r.name);
  console.log('      highest, px under the top edge: ' + rows.map((r) => r.name + ' ' + JSON.stringify(r.tops)).join('; '));
  h.check(
    `at the top of the bar's jump (${size} px) body, hat and drink stay in the window in every outfit`,
    !out.length && !bare.length,
    JSON.stringify({ out, bare }),
  );
}

// A click on the bar's slime shows: in every outfit of the app's own logo,
// and with its umbrella open, the body rises and hearts come, in both sizes
// of the bar (36 px, and 32 px on a narrow screen).
async function barJump(h, bin) {
  const E = (x) => h.evaluate(x);
  const cfg = path.join(h.work, 'bar-jump.json');
  config(cfg, true, null);
  const srv = await h.serve(bin, ['-config', cfg, '-no-containers']);
  for (const [w, hgt] of [
    [1470, 900],
    [390, 844],
  ]) {
    await h.viewport(w, hgt);
    await h.load(srv.base);
    await E(`(async () => { ${STORE} S.holdForTest(true); return true; })()`);
    await E(LISTEN);
    const rows = [];
    for (const name of ['night', 'rain', 'cloudy', 'sunny', 'none', 'umbrella']) rows.push(await oneBarJump(h, name));
    judgeTheJumps(h, rows, w);
  }
  h.check("no console errors while the bar's slime jumps", h.problems.length === 0, h.problems.slice(0, 3).join(' | '));
  await h.viewport(1470, 900);
  await h.page('Page.navigate', { url: 'about:blank' });
  await h.stopChild(srv.child);
}

// A pack without outfits, with the setting on: the logo stays plain.
async function plainPack(h, bin) {
  const E = (x) => h.evaluate(x);
  // A pack without outfits (one of the check's own: the built-in
  // packs both have outfits), the setting on.
  const plainCfg = path.join(h.work, 'plain.json');
  config(plainCfg, true, { dir: plainPackDir(path.join(h.work, 'plain')) });
  const plain = await h.serve(bin, ['-config', plainCfg, '-no-containers']);
  await h.load(plain.base);
  await E(`(async () => { ${STORE} S.holdForTest(true); return true; })()`);
  await E(LISTEN);
  const plainRows = [];
  for (const name of ['night', 'rain', 'cloudy', 'sunny']) {
    const r = await E(at(name));
    plainRows.push(
      Object.assign(
        r,
        await E(`(() => { const logo = document.querySelector('.logo');
      const drawn = [...logo.querySelectorAll('.mo-worn *'), ...document.querySelectorAll('.mo-props *')].filter((n) => n instanceof SVGGeometryElement).length;
      const buttons = [...document.querySelectorAll('.mo-btn')].filter((b) => getComputedStyle(b).display !== 'none').length;
      return { drawn, buttons, available: MascotOutfits.available().length, theme: Mascots.theme().name }; })()`),
      ),
    );
  }
  await E(EVENTS);
  const lm = await E(
    `(() => { const r = document.querySelector('.logo').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height * 0.6]; })()`,
  );
  await h.click(lm[0], lm[1]);
  await sleep(150);
  const plainJump = await E(EVENTS);
  h.check(
    'a pack without outfits with logo.outfits on: the logo stays plain (nothing drawn, no prop), its face still follows the night and the weather, and a click on it still jumps',
    plainRows.every(
      (r) => r.theme === 'Plain' && !r.drawn && !r.buttons && !r.available && r.face === FACE[r.outfit === 'none' ? 'none' : r.outfit],
    ) &&
      plainRows.map((r) => r.outfit).join() === 'night,rain,cloudy,sunny' &&
      plainJump.events.join() === 'jump' &&
      plainJump.joy &&
      h.problems.length === 0,
    JSON.stringify({ plainRows, plainJump, problems: h.problems.slice(0, 3) }),
  );
  await h.page('Page.navigate', { url: 'about:blank' });
  await h.stopChild(plain.child);
  h.check('no console errors with a pack without outfits either', h.problems.length === 0, h.problems.slice(0, 3).join(' | '));
}

// A pack of the check's own without outfits: a logo item (a little cap on
// the logo's flat body) and nothing else.
function plainPackDir(dir) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    path.join(dir, 'cap.svg'),
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120">' +
      '<path d="M40,34 Q58.8,14 77.6,34 Z" fill="#7aa2f7" stroke="#3b5ba5" stroke-width="1.4"/></svg>',
  );
  writeFileSync(
    path.join(dir, 'theme.json'),
    JSON.stringify({
      format: 'agent-monitor-theme/1',
      name: 'Plain',
      items: { cap: { label: 'Cap', kind: 'worn', body: 'flat', parts: [{ drawing: 'cap.svg' }] } },
      logo: { item: 'cap' },
    }),
  );
  return dir;
}

// A drink clicked with the real mouse, frozen every 20 ms of its click.
function drinkRunner(h, DL) {
  const E = (x) => h.evaluate(x);
  const drinkRun = async (prop) => {
    const def = DL.props[prop],
      d = def.drink,
      touch = (d.at || 0) + d.reach,
      leave = touch + d.hold;
    await E(EVENTS);
    const sp = await E(SPOTS(prop));
    await h.move(sp.mid[0], sp.mid[1], 4);
    await sleep(200);
    await h.click(sp.mid[0], sp.mid[1]);
    await sleep(60);
    const ev = await E(EVENTS);
    const rows = [];
    for (let t = 0; t <= def.ms; t += 20) {
      await E(
        `(() => { const m = document.querySelector('.logo'); MascotOutfits.seekProp(m, ${t}, true); document.getAnimations().forEach((a) => { if (a instanceof CSSTransition) a.finish(); if (a instanceof CSSAnimation) { a.pause(); a.currentTime = 0; } }); return true; })()`,
      );
      rows.push(
        Object.assign(
          { t },
          await E(
            `(() => { const m = document.querySelector('.logo'); return Object.assign(__dk.pose(m), { gap: __dk.gap(m, '${prop}'), sip: Mascots.sipping(m), area: ${AREA}.bad }); })()`,
          ),
        ),
      );
    }
    await E(
      `(() => { MascotOutfits.seekProp(document.querySelector('.logo'), 99999, false); document.getAnimations().forEach((a) => { if (a instanceof CSSAnimation) a.play(); }); return true; })()`,
    );
    await h.move(700, 500, 3);
    const on = rows.filter((r) => r.t >= touch && r.t <= leave),
      off = rows.filter((r) => r.t < touch - 40 || r.t > leave + 40);
    const side = d.touch[0] > 58.8 ? 1 : -1;
    // The floor at rest the whole time it leans (the breathing eased away
    // by the touch), and never above where the breathing alone had it; the
    // lean against the first frame (the same frozen breathing).
    const restFloor = on[0].floor;
    return {
      prop,
      ev,
      on,
      off,
      rows,
      touch,
      leave,
      maxGap: Math.max(...on.map((r) => r.gap)),
      floor: Math.max(...on.map((r) => Math.abs(r.floor - restFloor)), ...rows.map((r) => Math.min(rows[0].floor, restFloor) - r.floor)),
      lean: Math.max(...on.map((r) => (r.top - rows[0].top) * side)),
      face: rows.every((r) => (r.t >= touch && r.t < leave ? r.sip : r.t < touch - 160 || r.t >= leave ? !r.sip : true)),
      area: [...new Set(rows.flatMap((r) => r.area))],
    };
  };
  return drinkRun;
}

// Drinks, with a pack of the check's own that extends the example.
async function drinks(h, bin) {
  const E = (x) => h.evaluate(x);
  // Drinks (THEMES.md "Drinks"), and a switch that comes
  // off with its button elsewhere while off ("initial", "hitOff"), with a
  // pack of the check's own beside its configuration.
  const dpack = drinkPack(path.join(h.work, 'drinks'));
  const dcfg = path.join(h.work, 'drinks.json');
  config(dcfg, true, { dir: dpack });
  const dsrv = await h.serve(bin, ['-config', dcfg, '-no-containers']);
  await h.load(dsrv.base);
  await E(`(async () => { ${STORE} S.holdForTest(true); return true; })()`);
  await E(LISTEN);
  await E(DRINK_HELPERS);
  const DL = await E(LOGO);
  const ctx = { h, E, DL, drinkRun: drinkRunner(h, DL) };
  await drinksReachTheMouth(ctx);
  await drinkingFaceCrossFades(ctx);
  await clickWhileDrinking(ctx);
  await sceneWithASip(ctx);
  await drinkUnderReducedMotion(ctx);
  await switchThatComesOff(ctx);
  await slowMotionSlowsADrink(ctx);
  await h.page('Page.navigate', { url: 'about:blank' });
  await h.stopChild(dsrv.child);
  h.check('no console errors with a pack of drinks either', h.problems.length === 0, h.problems.slice(0, 3).join(' | '));
}

// The drink pack's helpers in the page: how far the drink's point is from
// the mouth's middle (units), and the body's floor and the top of its head.
const DRINK_HELPERS = `window.__dk = {
  gap(m, prop) {
    const def = Mascots.themeData().logo.props[prop], k = m.getBoundingClientRect().width / 120;
    const node = m.nextElementSibling.querySelector('.mo-o-' + def.outfit + ' .' + def.drink.carry);
    const p = new DOMPoint(def.drink.touch[0], def.drink.touch[1]).matrixTransform(node.getScreenCTM());
    const mouth = m.querySelector('.m-face-drink .m-pursed');
    const c = new DOMPoint(Number(mouth.getAttribute('cx')), Number(mouth.getAttribute('cy'))).matrixTransform(mouth.getScreenCTM());
    return Math.hypot(p.x - c.x, p.y - c.y) / k;
  },
  pose(m) {
    const r = m.querySelector('svg').getBoundingClientRect(), k = r.width / 120, b = m.querySelector('.m-jelly > path').getBoundingClientRect();
    return { floor: (b.bottom - r.top) / k, top: (b.left + b.width / 2 - r.left) / k };
  }
};
true`;

// The drawings of the two drinks: the juice box with its straw and the cup.
function writeDrinkDrawings(dir) {
  mkdirSync(path.join(dir, 'logo'), { recursive: true });
  writeFileSync(
    path.join(dir, 'logo', 'juice.svg'),
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"><g class="t-box">' +
      '<rect x="-12" y="78" width="14" height="22" rx="1.5" fill="#f6a560" stroke="#8a4b1c" stroke-width="1.4"/>' +
      '<rect class="t-juice" x="-10" y="84" width="10" height="4" fill="#fff3c4"/>' +
      '<path d="M-3,78 L-1,66 L4,62" fill="none" stroke="#e05a5a" stroke-width="1.6" stroke-linecap="round"/></g></svg>',
  );
  writeFileSync(
    path.join(dir, 'logo', 'cup.svg'),
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"><g class="t-cup">' +
      '<path d="M112,82 L126,82 L124.5,100 Q124.3,101.4 123,101.4 L115,101.4 Q113.7,101.4 113.5,100 Z" fill="#e8eef8" stroke="#56627a" stroke-width="1.4"/>' +
      '<rect class="t-tea" x="113.5" y="84" width="11" height="3" fill="#c9905a"/></g></svg>',
  );
}

// What the two drinks and the switch do; a drink's level falls and fills again.
function drinkProps() {
  const level = (target, at, ms, px) => ({
    target,
    at,
    ms,
    keyframes: [
      { transform: 'translateY(0px)' },
      { offset: 0.5, transform: `translateY(${px}px)` },
      { offset: 0.8, transform: `translateY(${px}px)` },
      { transform: 'translateY(0px)' },
    ],
  });
  return {
    juice: {
      outfit: 'cloudy',
      part: 'juice',
      tip: 'Juice: click for a sip',
      hit: [-15, 60, 21, 42],
      ms: 1500,
      drink: { carry: 't-box', touch: [4, 62], reach: 350, hold: 700, back: 350, lift: 4, lean: 5, swallows: [500, 780] },
      steps: [level('t-juice', 360, 1100, 3)],
    },
    cup: {
      outfit: 'cloudy',
      part: 'cup',
      tip: 'Cup: click for a sip',
      hit: [108, 74, 22, 30],
      ms: 1300,
      drink: { carry: 't-cup', touch: [112.4, 82.6], turn: -20, reach: 300, hold: 600, back: 300, lean: 4, swallows: [450] },
      steps: [level('t-tea', 320, 900, 2)],
    },
    candle: {
      outfit: 'night',
      part: 'candle',
      switch: true,
      initial: 'off',
      tip: 'Candle: click to blow it out',
      tipOff: 'Candle: click to light it',
      hit: [108, 66, 22, 37],
      hitOff: [104, 70, 26, 33],
      ms: 360,
    },
  };
}

// The pack's theme: what the two drinks, the switch and the scene are.
function drinkTheme() {
  const fade = (part, at) => ({ part, at, ms: 300, easing: 'ease-in', keyframes: [{ opacity: 1 }, { opacity: 0 }] });
  return {
    format: 'agent-monitor-theme/1',
    name: 'Drinks',
    extends: 'example',
    items: {},
    logo: {
      outfits: {
        cloudy: {
          label: 'Cloudy',
          props: [
            { name: 'juice', drawing: 'logo/juice.svg', origin: [-5, 100] },
            { name: 'cup', drawing: 'logo/cup.svg', origin: [119, 101] },
          ],
        },
      },
      props: drinkProps(),
      transitions: {
        'cloudy>night': {
          name: 'A sip, then sleep',
          ms: 1500,
          face: 880,
          drink: { prop: 'cup', at: 0 },
          steps: [fade('cloudy.juice', 0), fade('cloudy.cup', 950)],
        },
      },
    },
  };
}

// A pack of the check's own, extending the built-in example: in the
// cloudy outfit an invented juice box with a straw on the slime's left and
// a cup drunk from its rim on its right, both drinks; a scene from cloudy
// to night with a last sip from the cup; and the example's candle as a
// switch that comes off, its button elsewhere while off.
function drinkPack(dir) {
  writeDrinkDrawings(dir);
  writeFileSync(path.join(dir, 'theme.json'), JSON.stringify(drinkTheme()));
  return dir;
}
