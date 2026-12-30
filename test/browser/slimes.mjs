#!/usr/bin/env node
// Headless browser check of the Slimes mode of the Agents page and of the slim top bar, on the
// program's INVENTED demo data:
//   - Slimes is a skin of the same canvas: the same agents and the same connections as the
//     Professional boxes (each look has its own stable layout; the switch re-fits an untouched view once and
//     keeps a view the owner moved), every agent drawn as its slime (the engine and the
//     theme pack's looks), workers as small slimes next to their coordinator, moods following the
//     state, soft curves, finished workers faded, the hover shows the facts of a box, a click on the slime plays its
//     reaction and a click elsewhere in the box opens the full-screen document, and the toggle switches at once and keeps pan and zoom;
//   - it stays light: nothing runs under prefers-reduced-motion;
//   - the top bar is one slim bar on every page of the left bar and on an opened document: the
//     neutral product mark and no slime under Professional, the slime at the left under Slimes,
//     one demo-or-live label, one freshness indicator, no bot counters.
//
//   node test/browser/slimes.mjs [--out DIR] [--chrome PATH] [--theme light]

import { Harness, sleep, setAppearance, classicTree } from './lib/harness.mjs';
import { checkWorkerWords } from './lib/worker-words-check.mjs';
import { checkWorkerMarks } from './lib/worker-mark-check.mjs';
import { checkBeside } from './lib/beside-check.mjs';
import { checkFirstView } from './lib/first-view-check.mjs';
import { checkTrunk } from './lib/trunk-check.mjs';
import { checkJumpTip, checkLevelNames } from './lib/whole-titles-check.mjs';
import { canvasChecks } from './lib/slimes-canvas.mjs';

// Every design: real pointer clicks on the body, the face, each thing worn, and just outside.
// Targets come from the drawn shapes themselves, never from the engine's own hit test. With `part`,
// as in the whole run, only those designs at 100 %, which between them wear every kind of thing.
const PART = ['mushroom+banner+bell', 'cloud+pinwheel', 'lantern+bell', 'cloud+moons', 'beret', 'fins', 'moth', 'glowfin'];

/** The page as the clicks need it, under Slimes on a canvas that paints; gives the second pack. */
async function openForClicks(h, srv) {
  const E = (x) => h.evaluate(x);
  const other = await h.serve(h.bin, ['-config', h.writeConfig('plain-pack', classicTree(15))]);
  const plainPack = await (await fetch(other.base + 'theme/bundle.json')).json();
  await h.viewport(1512, 982);
  await h.page('Page.navigate', { url: srv.base });
  await h.until(`!document.documentElement.hasAttribute('data-veil') && document.querySelectorAll('.ag-box').length > 3`, 25000);
  await E(
    `(localStorage.setItem('agent-monitor.look', '"slimes"'), window.dispatchEvent(new StorageEvent('storage', { key: 'agent-monitor.look' })))`,
  );
  await h.until(`document.querySelectorAll('.ag-box .mascot').length > 20`, 8000);
  await sleep(600);
  // (The whole run comes here with a canvas that has painted before: it is waited for.)
  const webgl = !!(await h.until(`!!document.createElement('canvas').getContext('webgl2') && window.MascotGL.state().painted > 0`, 8000));
  h.check('clicks: this headless browser has WebGL2 and the canvas draws the diagram', webgl);
  return plainPack;
}

// In the page, as window.__sweep: the three slimes, their targets and what a click did.
const SWEEP = `(() => {
    const M = window.Mascots, keep = { setItem: M.setItem, setMood: M.setMood };
    // The page repaints its slimes every second: the ones under test keep what the check gave them.
    M.setItem = (el, v) => { if (!el.dataset.probe) keep.setItem(el, v); };
    M.setMood = (el, v) => { if (!el.dataset.probe) keep.setMood(el, v); };
    const box = (s) => document.querySelector('.ag-box' + s);
    const picked = { working: box('[data-type="worker"][data-state="running"]'), finished: box('[data-type="worker"][data-state="finished"]') };
    picked.sleeping = box('[data-state="idle"]') || [...document.querySelectorAll('.ag-box[data-type="worker"][data-state="running"]')][1];
    const mood = { working: 'working', sleeping: 'sleeping', finished: 'happy' };
    const mascot = (s) => picked[s].querySelector('.mascot');
    for (const s in picked) mascot(s).dataset.probe = s;
    const shown = (n, stop, least = 0.3) => { let o = 1; for (let x = n; x && x !== stop; x = x.parentElement) { const c = getComputedStyle(x); if (c.display === 'none' || c.visibility === 'hidden') return false; if (!x.classList.contains('mascot') && !x.matches('svg.m-svg')) o *= Number(c.opacity); } return o > least; };
    const shapes = (root, m) => [...root.querySelectorAll('path,circle,ellipse,rect,polygon,polyline,line,image,use')].filter((n) => !n.closest('[data-hit="no"],defs,clipPath,mask,.m-hearts,.m-shadow') && shown(n, m));
    // Each shape's matrix and paint are read once per look at the drawing.
    let seen = new Map();
    const about = (n) => { let v = seen.get(n); if (v === undefined) { const t = n.getScreenCTM && n.getScreenCTM(), c = getComputedStyle(n); v = t && t.a * t.d - t.b * t.c ? { inv: t.inverse(), fill: c.fill !== 'none', stroke: c.stroke !== 'none', r: n.getBoundingClientRect() } : null; seen.set(n, v); } return v; };
    const has = (n, x, y) => {
      const v = about(n); if (!v || x < v.r.left - 3 || x > v.r.right + 3 || y < v.r.top - 3 || y > v.r.bottom + 3) return false;
      const p = new DOMPoint(x, y).matrixTransform(v.inv);
      if (!(n instanceof SVGGeometryElement)) { const b = n.getBBox(); return p.x >= b.x && p.x <= b.x + b.width && p.y >= b.y && p.y <= b.y + b.height; }
      return (v.fill && n.isPointInFill(p)) || (v.stroke && n.isPointInStroke(p));
    };
    const name = (n) => !n ? 'nothing' : (n.getAttribute('class') || n.tagName) + (n.closest('[data-item]') ? ' of ' + n.closest('[data-item]').getAttribute('data-item') : '');
    const pointIn = (list, m, prefer) => {
      let best = null;
      const rs = list.map((n) => n.getBoundingClientRect()).filter((r) => r.width && r.height);
      if (!rs.length) return null;
      const x0 = Math.min(...rs.map((r) => r.left)), x1 = Math.max(...rs.map((r) => r.right)), y0 = Math.min(...rs.map((r) => r.top)), y1 = Math.max(...rs.map((r) => r.bottom));
      for (let i = 1; i < 24; i++) for (let j = 1; j < 24; j++) {
        const x = x0 + (x1 - x0) * i / 24, y = y0 + (y1 - y0) * j / 24;
        if (!list.some((n) => has(n, x, y))) continue;
        const top = document.elementFromPoint(x, y);
        // A point well inside the shape, on top of everything else if there is one.
        const deep = [[-3, 0], [3, 0], [0, -3], [0, 3]].filter(([a, b]) => list.some((n) => has(n, x + a, y + b))).length;
        const score = (top && prefer(top) ? 1000 : 0) + deep * 100 - Math.hypot(i - 12, j - 12);
        if (!best || score > best.score) best = { x, y, score, top: name(top) };
      }
      return best;
    };
    const GROUPS = '.m-item,.m-item-back,.m-ground,.m-ground-back,.m-float,.m-apart,.m-free';
    const nameOf = (g) => 'worn ' + (g.getAttribute('data-part') || (g.closest('[data-item]') || g).getAttribute('data-item') || '') + ' ' + g.getAttribute('class');
    // What the page asked of the slimes, for the trace of a click that went wrong.
    const claims = M.claims;
    M.claims = (el, x, y, near) => { const its = claims(el, x, y, near); if (window.__trace && el.dataset.probe) window.__trace.claims.push([near, its]); return its; };
    window.__sweep = {
      picked: Object.fromEntries(Object.entries(picked).map(([s, b]) => [s, b.dataset.id + ' ' + b.dataset.state])),
      mascot,
      mood(m, v) { keep.setMood(m, v); },
      // (Marked each time: a slime out of the view for a while is built anew by the page, which would dress it as its own.)
      dress(s, design) { const m = mascot(s), M2 = keep; m.dataset.probe = s; M2.setItem(m, design === 'plain' ? 'none' : 'plain'); M2.setItem(m, design); M2.setMood(m, mood[s]); m.classList.remove('m-joy'); },
      undo() { Object.assign(M, keep, { claims }); for (const s in picked) delete mascot(s).dataset.probe; },
      // The middle of what is aimed at, as it is drawn at this moment; null when it is not there.
      middle(s, on) {
        const m = mascot(s), svg = m.querySelector('svg');
        const list = on === 'body' ? [svg.querySelector('.m-jelly > path')] : on === 'face' ? shapes(svg, m).filter((n) => n.closest('[class*="m-face"]'))
          : [...svg.querySelectorAll(GROUPS)].filter((g) => nameOf(g) === on).flatMap((g) => shapes(g, m));
        const rs = list.map((n) => n.getBoundingClientRect()).filter((r) => r.width && r.height);
        return rs.length ? [(Math.min(...rs.map((r) => r.left)) + Math.max(...rs.map((r) => r.right))) / 2, (Math.min(...rs.map((r) => r.top)) + Math.max(...rs.map((r) => r.bottom))) / 2] : null;
      },
      targets(s) {
        seen = new Map();
        const m = mascot(s), svg = m.querySelector('svg'), out = [];
        const jelly = [svg.querySelector('.m-jelly > path')];
        const inJelly = (t) => !!t.closest('.m-jelly') && m.contains(t);
        out.push({ on: 'body', at: pointIn(jelly, m, inJelly) });
        const face = shapes(svg, m).filter((n) => n.closest('[class*="m-face"]'));
        out.push({ on: 'face', at: pointIn(face, m, (t) => m.contains(t)) });
        const groups = [...svg.querySelectorAll(GROUPS)];
        for (const g of groups) {
          const list = shapes(g, m);
          if (!list.length) continue;
          const at = pointIn(list, m, (t) => g.contains(t));
          if (at) out.push({ on: nameOf(g), at });
        }
        const ring = svg.querySelector('[data-item="moons"] ellipse[stroke-dasharray]');
        if (ring) out.push({ on: 'ring', at: this.ringAt(s) });
        if (svg.querySelector('.m-odot')) out.push({ on: 'moon now', at: this.moonAt(s) });
        // Everything painted, also what a drawing keeps out of the hover: glows, rings, hearts, the shadow.
        const all = [...svg.querySelectorAll('path,circle,ellipse,rect,polygon,polyline,line,image,use')].filter((n) => !n.closest('defs,clipPath,mask') && shown(n, m, 0.04) && about(n) && (!(n instanceof SVGGeometryElement) || about(n).fill || about(n).stroke));
        const br = picked[s].getBoundingClientRect(), jr = jelly[0].getBoundingClientRect();
        // Clear by more than the engine's near miss (4 px) and than the slime moves as it breathes and
        // bounces, which grows with the zoom.
        const R = Math.max(8, Math.round(jr.width / 8)), around = [];
        for (let a = -4; a <= 4; a++) for (let b = -4; b <= 4; b++) if (a * a + b * b <= 16) around.push([a * R / 4, b * R / 4]);
        const near = (x, y) => around.some(([a, b]) => all.some((n) => has(n, x + a, y + b)));
        const spots = [];
        for (let x = br.left + 4; x < br.right - 4; x += 3) for (let y = br.top + 4; y < br.bottom - 4; y += 3) spots.push([x, y, Math.hypot(x - (jr.left + jr.width / 2), y - (jr.top + jr.height / 2))]);
        spots.sort((a, b) => a[2] - b[2]);
        const spot = spots.find(([x, y]) => { const t = document.elementFromPoint(x, y); return t && picked[s].contains(t) && !t.closest('.ag-need') && !near(x, y); });
        out.push({ on: 'outside', at: spot ? { x: spot[0], y: spot[1], top: '' } : null });
        const now = performance.now();
        for (const t of out) if (t.at) Object.assign(t.at, { middle: this.middle(s, t.on), when: now });
        return out;
      },
      // A point on the thin ring, as far from every moon as it gets.
      ringAt(s) {
        const n = mascot(s).querySelector('[data-item="moons"] ellipse[stroke-dasharray]'), t = n.getScreenCTM();
        const moons = [...mascot(s).querySelectorAll('.m-odot')].map((d) => d.getBoundingClientRect());
        let best = null;
        for (let a = 0; a < 360; a += 4) {
          const p = new DOMPoint(n.cx.baseVal.value + n.rx.baseVal.value * Math.cos(a * Math.PI / 180), n.cy.baseVal.value + n.ry.baseVal.value * Math.sin(a * Math.PI / 180)).matrixTransform(t);
          const far = Math.min(...moons.map((r) => Math.hypot(p.x - r.left - r.width / 2, p.y - r.top - r.height / 2)));
          if (!best || far > best.far) best = { x: p.x, y: p.y, far, top: 'ring' };
        }
        return best;
      },
      // The middle of the moon lowest on the screen, where it is at this moment.
      moonAt(s) {
        const at = [...mascot(s).querySelectorAll('.m-odot')].map((d) => { const r = d.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, top: 'moon' }; });
        return at.sort((a, b) => b.y - a.y)[0];
      },
      // Whether anything of the slime is painted within 3px of a point, at this moment.
      paintedNear(s, x, y) {
        seen = new Map();
        const m = mascot(s), all = [...m.querySelectorAll('svg path, svg circle, svg ellipse, svg rect, svg polygon, svg polyline, svg line, svg image, svg use')].filter((n) => !n.closest('defs,clipPath,mask') && shown(n, m, 0.04) && about(n) && (!(n instanceof SVGGeometryElement) || about(n).fill || about(n).stroke));
        for (let a = -3; a <= 3; a++) for (let b = -3; b <= 3; b++) if (a * a + b * b <= 9 && all.some((n) => has(n, x + a, y + b))) return true;
        return false;
      },
      arm(s, on, at) {
        const m = mascot(s);
        // What lay where at the press and the release, and what the slime said: shown with a click that went wrong.
        const trace = window.__trace = { claims: [] };
        for (const type of ['mousedown', 'mouseup']) window.addEventListener(type, (e) => {
          const middle = this.middle(s, on), was = at && at.middle, gl = window.MascotGL.of(m);
          trace[type] = { under: name(document.elementFromPoint(e.clientX, e.clientY)), painted: this.paintedNear(s, e.clientX, e.clientY), left: was && middle && middle.map((v, i) => +(v - was[i]).toFixed(1)),
            ago: at && Math.round(performance.now() - at.when), shown: gl && gl.state, marked: !!m.dataset.probe, wears: m.dataset.item, classes: m.className };
        }, { capture: true, once: true });
        window.__arrived = null;
        window.__near = false;
        document.addEventListener('click', (e) => { window.__near = this.paintedNear(s, e.clientX, e.clientY); window.__hit = name(document.elementFromPoint(e.clientX, e.clientY)); }, { capture: true, once: true });
        // Whether the slime took the click: the jump is over before a box has had its time to open.
        window.__jumped = false;
        m.addEventListener('mascotclick', window.__onSlime = () => { window.__jumped = true; }, { once: true });
        // Whether the click went on to the box, which would open it.
        window.__reached = false;
        // Heard after the box's own listener: the box opens unless the slime took the click.
        picked[s].addEventListener('click', window.__onBox = (e) => { window.__reached = !e.defaultPrevented; }, { once: true });
        document.addEventListener('pointerover', () => { window.__arrived = window.MascotGL.of(m) ? window.MascotGL.of(m).state : 'untended'; }, { capture: true, once: true });
      },
      // What is seen after the click: the body leaves its place and hearts show, in a drawing that is not hidden.
      async seen(s) {
        const m = mascot(s), j = m.querySelector('.m-jump');
        picked[s].removeEventListener('click', window.__onBox);
        let moved = false, hearts = false;
        for (let i = 0; i < 40 && !(moved && hearts); i++) {
          await new Promise((r) => requestAnimationFrame(r));
          const t = getComputedStyle(j).transform;
          if (t !== 'none' && t !== 'matrix(1, 0, 0, 1, 0, 0)') moved = true;
          if ([...m.querySelectorAll('.m-heart')].some((n) => Number(getComputedStyle(n).opacity) > 0.2)) hearts = true;
        }
        return { moved, hearts, visible: getComputedStyle(m.querySelector('svg')).opacity === '1', hash: location.hash, reached: window.__reached };
      }
    };
  })()`;

/** Puts the check's own helper in the page: the three slimes it clicks, their targets and what a click did. */
async function installSweep(E) {
  await E(SWEEP);
}

/** One turn of the wheel at a point of the page. */
function wheel(h, x, y, dx, dy, modifiers = 0) {
  return h.page('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: dx, deltaY: dy, modifiers });
}

/** The zoom the canvas says it shows. */
function zoomWord(h) {
  return h.evaluate(`document.querySelector('.ag-zoomword').textContent`);
}

/** The wheel turned at the middle of the canvas until it shows 220%. */
async function turnToFar(h, cx, cy) {
  // The browser may take only a part of what one turn of the wheel asks: turned until it is there.
  for (let i = 0; i < 4 && (await zoomWord(h)) !== '220%'; i++) {
    await wheel(h, cx, cy, 0, -900, 4);
    await h.until(`document.querySelector('.ag-zoomword').textContent === '220%'`, 1000, 30);
  }
}

/** The canvas panned until the slime of `s` is near its middle; gives how far off it is. */
async function toTheMiddle(h, s, cx, cy) {
  const E = (x) => h.evaluate(x);
  let off = /** @type {{ inside: boolean, dx: number, dy: number } | null} */ (null);
  for (let i = 0; i < 5; i++) {
    await sleep(250);
    off = await E(
      `(() => { const r = window.__sweep.mascot('${s}').getBoundingClientRect(), v = document.querySelector('.ag-cv').getBoundingClientRect(); return { dx: r.left + r.width / 2 - (v.left + v.width / 2), dy: r.top + r.height / 2 - (v.top + v.height / 2), inside: r.left >= v.left && r.right <= v.right && r.top >= v.top && r.bottom <= v.bottom }; })()`,
    );
    if (
      /** @type {NonNullable<typeof off>} */ (off).inside &&
      Math.abs(/** @type {NonNullable<typeof off>} */ (off).dx) < 40 &&
      Math.abs(/** @type {NonNullable<typeof off>} */ (off).dy) < 40
    )
      break;
    // With Alt the wheel pans; a sideways amount of nothing would turn the other one sideways.
    await wheel(h, cx, cy, /** @type {NonNullable<typeof off>} */ (off).dx || 0.01, /** @type {NonNullable<typeof off>} */ (off).dy, 1);
  }
  return off;
}

/** The zoom first, then the slime to the middle: whole and in view, or a failure of its own. */
async function showSlime(h, s, zoom) {
  const E = (x) => h.evaluate(x);
  await E(`document.querySelector('.ag-zoomword').click()`);
  await h.until(`document.querySelector('.ag-zoomword').textContent === '100%'`, 3000, 30);
  await sleep(350);
  const [cx, cy] = await E(
    `(() => { const r = document.querySelector('.ag-cv').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`,
  );
  if (zoom === 220) await turnToFar(h, cx, cy);
  const off = await toTheMiddle(h, s, cx, cy);
  const now = await zoomWord(h);
  if (now !== zoom + '%') return 'zoom shows ' + now + ', not ' + zoom + '%';
  return /** @type {NonNullable<typeof off>} */ (off).inside ? '' : 'the slime is not in view';
}

/** The pointer put on bare canvas, off every box. */
async function park(h) {
  const E = (x) => h.evaluate(x);
  const p = await E(
    `(() => { const r = document.querySelector('.ag-cv').getBoundingClientRect(); for (let y = r.top + 8; y < r.bottom; y += 20) for (let x = r.left + 8; x < r.right; x += 20) { const t = document.elementFromPoint(x, y); if (t && t.closest('.ag-cv') && !t.closest('.ag-box, .ag-controls, .ag-llabel')) return [x, y]; } return [r.left + 2, r.top + 2]; })()`,
  );
  await h.move(p[0], p[1], 1);
}

/** Every design of a pack on each of the three slimes, at each zoom. */
async function sweep(c, pack, designs) {
  const { h, part, tally } = c;
  for (const zoom of part || h.opts.only === 'clicks-100' ? [100] : h.opts.only === 'clicks-220' ? [220] : [100, 220]) {
    for (const s of ['working', 'sleeping', 'finished']) await sweepSlime(c, { pack, s, zoom }, designs);
  }
  tally.designs += designs.length;
  console.log(pack + ' pack: ' + designs.join(' '));
}

/** One slime at one zoom: brought into view, then dressed in each design and clicked. */
async function sweepSlime(c, on, designs) {
  const { bad, tally } = c;
  const { pack, s, zoom } = on;
  const wrong = await c.show(s, zoom);
  if (wrong) {
    bad.push([pack, s, zoom + '%', wrong].join(' '));
    console.log('  NOT CLICKED: ' + bad.at(-1));
    return;
  }
  console.log(`  ${pack} ${zoom}% ${s}: ${tally.clicks} clicks, ${bad.length} wrong, ${Math.round(process.uptime())} s`);
  for (const design of designs) await clickDesign(c, { ...on, design });
}

/** Everything one design shows, clicked in turn, and the spot just outside it. */
async function clickDesign(c, on) {
  const { h, E } = c;
  const { s, design } = on;
  await park(h);
  await E(`window.__sweep.dress('${s}', '${design}')`);
  await sleep(30);
  await sleep(30);
  const targets = await E(`window.__sweep.targets('${s}')`);
  for (let i = 0, again = 0; i < targets.length; i++) {
    const ended = await clickTarget(c, on, targets[i], { i, again });
    if (ended === 'again') {
      again++;
      i--;
    } else if (ended === 'outside') again = 0;
  }
}

/** A target of the slime of `s`, looked for again by name. */
async function targetNow(E, s, on) {
  // Looked for again by name: the list is shorter when a part has no point at that moment.
  return (await E(`window.__sweep.targets('${s}')`)).find((x) => x.on === on) || { on, at: null };
}

/** The slime dressed anew for a target after the first, and the target where it is now. */
async function freshTarget(c, on, first, i) {
  const { h, E } = c;
  const { s, design } = on;
  if (i) {
    await park(h);
    await E(`window.__sweep.dress('${s}', '${design}')`);
  }
  // The first click on each design arrives while the canvas paints it (finished ones stand still in the drawing).
  else if (s !== 'finished') await h.until(`window.MascotGL.of(window.__sweep.mascot('${s}')).state === 'gl'`, 3000, 40);
  // Everything is looked for again right before its click: the slime was dressed anew since, so its
  // moving parts began their round again, and the spot outside must be clear at that moment.
  return i ? targetNow(E, s, first.on) : first;
}

/** The click on one target, as a person aims it; gives the target as it was when clicked. */
async function pressOn(c, on, seen) {
  const { h, E, tally } = c;
  const { s, design } = on;
  let t = seen;
  await E(`window.__sweep.arm('${s}', ${JSON.stringify(t.on)}, ${JSON.stringify(t.at)})`);
  // A moon goes on while the check looks: asked again right before the click.
  // A person aims with the pointer on it: the slime hops under it, and the click goes where the thing is then.
  if (t.at && design.includes('moons') && t.on !== 'outside' && t.on !== 'body') {
    await h.move(t.at.x, t.at.y);
    await sleep(120);
    if (t.on.startsWith('worn') || t.on === 'face') t = await targetNow(E, s, t.on);
  }
  if (t.on === 'moon now') t.at = await E(`window.__sweep.moonAt('${s}')`);
  if (t.on === 'ring') t.at = await E(`window.__sweep.ringAt('${s}')`);
  await h.click(t.at.x, t.at.y);
  tally.clicks++;
  if ((await E(`window.__arrived`)) === 'gl') tally.canvas++;
  return t;
}

/** One target of a design: clicked and judged; says when the spot outside is to be taken again. */
async function clickTarget(c, on, first, { i, again }) {
  const { bad } = c;
  const { pack, design, s, zoom } = on;
  const fresh = await freshTarget(c, on, first, i);
  const what = [pack, design, s, zoom + '%', fresh.on].join(' ');
  if (!fresh.at) {
    bad.push(what + ': no point to click');
    return '';
  }
  const t = await pressOn(c, on, fresh);
  if (t.on === 'outside') return clickedOutside(c, what, t, again);
  return clickedOnDrawing(c, what, t, s);
}

/** Back to the canvas, whatever a click has opened. */
async function backToCanvas({ h, E }) {
  await E(`location.hash = '#/agents'`);
  await h.until(`!document.querySelector('.ag-canvas').hidden`, 8000, 30);
}

/** A click just outside the drawing opens the box and the slime does not react. */
async function clickedOutside(c, what, t, again) {
  const { h, E, bad, tally } = c;
  const opened = await h.until(`location.hash.startsWith('#/agents/')`, 3000, 30);
  const react = await E(`window.__jumped`);
  // The slime moved under the pointer as it was clicked: that spot was not outside. Another one is taken.
  if ((await E(`window.__near`)) && again < 3) {
    tally.clicks--;
    await backToCanvas(c);
    return 'again';
  }
  if (!opened || react)
    bad.push(
      what +
        ': ' +
        JSON.stringify({
          opened,
          react,
          near: await E(`window.__near`),
          at: [Math.round(t.at.x), Math.round(t.at.y)],
          hit: await E(`window.__hit`),
        }),
    );
  await backToCanvas(c);
  return 'outside';
}

/** A click on the drawing: the jump and hearts, and nothing opens. */
async function clickedOnDrawing(c, what, t, s) {
  const { E, bad } = c;
  const r = await E(`window.__sweep.seen('${s}')`);
  if (!(r.moved && r.hearts && r.visible && r.hash === '#/agents' && !r.reached)) {
    bad.push(
      what +
        ' (on top: ' +
        t.at.top +
        '): ' +
        JSON.stringify(r) +
        ' ' +
        JSON.stringify(await E(`({ ...window.__trace, jumped: window.__jumped })`)),
    );
    await backToCanvas(c);
  }
  return '';
}

// --designs a,b clicks only those designs (to look into one), of the second pack with --pack default.
function fewDesigns(part) {
  return part ? PART : process.argv.indexOf('--designs') < 0 ? null : process.argv[process.argv.indexOf('--designs') + 1].split(',');
}

/** Both packs' designs clicked, with the clicks at the hard moments between them. */
async function clickThePacks(c, plainPack) {
  const { h, E, part, bad, show } = c;
  const few = fewDesigns(part);
  const second = process.argv.includes('--pack') && process.argv[process.argv.indexOf('--pack') + 1] === 'default';
  if (!second)
    await sweep(
      c,
      'example',
      few ||
        (await E(
          `[...Object.keys(window.Mascots.themeData().items), 'mushroom+banner+bell', 'mushroom+banner+pinwheel', 'cloud+bell', 'cloud+pinwheel', 'lantern+bell', 'lantern+pinwheel', 'cloud+moons']`,
        )),
    );
  if (h.opts.only !== 'clicks-220' && !second) await moments(h, show, bad);
  // The other pack's designs are of the same kinds: they stay with the sweep over every design.
  if (!few || second) await clickSecondPack(c, plainPack, few);
}

/** The second pack's designs, on a page kept to that pack. */
async function clickSecondPack(c, plainPack, few) {
  const { h, E } = c;
  // The page keeps to the server's pack and would take it back within seconds, under the clicks.
  await E(`(window.Mascots.loadTheme = () => Promise.resolve(false), window.Mascots.useTheme(${JSON.stringify(plainPack)}))`);
  const its = `Object.keys(window.Mascots.themeData().items).join()`,
    worn = await E(its);
  await sweep(c, 'default', few || worn.split(','));
  const left = await E(its);
  h.check('clicks: the second pack stays on to the last click', left === worn && left === Object.keys(plainPack.items).join(), left);
}

/** The one verdict of the sweep: every click that went wrong, and how many there were. */
function clickVerdict({ h, bad, tally }) {
  const kinds = [...new Set(bad.map((b) => b.replace(/ (working|sleeping|finished) (100|220)%/, '')))];
  h.check(
    'clicks: ' +
      tally.designs +
      ' designs, ' +
      tally.clicks +
      ' real clicks (' +
      tally.canvas +
      ' arriving on a canvas-painted slime): on the drawing the jump and hearts and nothing opens; just outside the box opens',
    bad.length === 0 && tally.canvas > 0,
    bad.length + ' wrong\n  ' + kinds.slice(0, 40).join('\n  '),
  );
}

async function everyDesign(h, srv, part) {
  const E = (x) => h.evaluate(x);
  const plainPack = await openForClicks(h, srv);
  await installSweep(E);
  const picked = await E(`window.__sweep.picked`);
  console.log('clicked boxes: ' + JSON.stringify(picked));
  const bad = [];
  const tally = { clicks: 0, canvas: 0, designs: 0 };
  const show = (s, zoom) => showSlime(h, s, zoom);
  const c = { h, E, part, bad, tally, show };
  // The click after a hop alone: --only clicks-hop.
  if (h.opts.only === 'clicks-hop') {
    await moments(h, show, bad);
    if (bad.length) h.check('clicks: the slime is in view to hop', false, bad.join('; '));
    return;
  }
  await clickThePacks(c, plainPack);
  await E(`window.__sweep.undo()`);
  console.log('clicked: ' + JSON.stringify(tally));
  clickVerdict(c);
}

// The pointer arrives near the edge, the slime hops, and the click follows on the spot it has left. The hop
// is held as it starts, in the same turn as the pointer's arrival, so no load can miss it; the spot is looked
// for with the slime held at its highest, and the press lets the hop go on.
async function hopped(h, painted, fresh) {
  const E = (x) => h.evaluate(x);
  await h.move(2, 2, 1);
  await fresh();
  await painted();
  const [ax, ay] = await E(`(() => {
    const m = window.__sweep.mascot('working'), r = m.querySelector('.m-jelly > path').getBoundingClientRect();
    window.__held = null;
    new MutationObserver((_, watch) => {
      if (!m.classList.contains('m-hop')) return;
      watch.disconnect();
      window.__held = m.getAnimations({ subtree: true }).filter((a) => a.playState === 'running');
      for (const a of window.__held) a.pause();
    }).observe(m, { attributeFilter: ['class'] });
    return [r.left + r.width * 0.1, r.top + r.height * 0.8];
  })()`);
  await h.move(ax, ay, 1);
  // A spot at the foot of the body as the hop starts, clear of everything painted at its highest (36.8 % of m-hop).
  const spot = await E(`(() => {
    const m = window.__sweep.mascot('working'), jelly = m.querySelector('.m-jelly > path');
    const hop = (window.__held || []).find((a) => a.animationName === 'm-hop');
    if (!hop) return { missing: 'no hop started' };
    const seek = (t) => window.__held.filter((a) => a.effect.target === hop.effect.target).forEach((a) => { a.currentTime = t; });
    seek(0);
    const r = jelly.getBoundingClientRect(), back = jelly.getScreenCTM().inverse(), foot = [];
    for (let y = r.bottom - 0.5; y > r.top + r.height * 0.7; y -= 1) for (let x = r.left + 0.5; x < r.right; x += 1) if (jelly.isPointInFill(new DOMPoint(x, y).matrixTransform(back))) foot.push([x, y]);
    seek(0.36809 * hop.effect.getComputedTiming().duration);
    const lift = +(r.bottom - jelly.getBoundingClientRect().bottom).toFixed(1);
    const at = foot.find(([x, y]) => m.closest('.ag-box').contains(document.elementFromPoint(x, y)) && !window.__sweep.paintedNear('working', x, y));
    return at ? { x: at[0], y: at[1], lift } : { missing: 'no spot was left by the hop', lift, tried: foot.length };
  })()`);
  let result = spot;
  if (!spot.missing) {
    await E(`(() => {
      window.__jumped = false;
      window.__sweep.mascot('working').addEventListener('mascotclick', () => { window.__jumped = true; }, { once: true });
      // In the very turn of the press, before the slime looks: the hop goes on from where it was held.
      document.addEventListener('mousedown', () => { for (const a of window.__held) a.play(); window.__near = window.__sweep.paintedNear('working', ${spot.x}, ${spot.y}); }, { capture: true, once: true });
    })()`);
    await h.click(spot.x, spot.y);
    await sleep(100);
    result = await E(`({ jumped: window.__jumped, painted: window.__near, hash: location.hash, lift: ${spot.lift} })`);
  }
  h.check(
    'clicks: a click on the spot a hop has just left counts for the slime',
    result.jumped === true && result.painted === false && result.hash === '#/agents',
    JSON.stringify(result),
  );
  await h.move(2, 2, 1);
  await E(`location.hash = '#/agents'`);
  await sleep(1200);
}

// The pointer comes to the lower edge of a part that follows the body on a spring, the slime hops and the part
// trails after it: the click, made in the page in the first frame the part is well off that spot, is the slime's.
async function trailed(h, show, bad) {
  const E = (x) => h.evaluate(x);
  const wrong = await show('working', 220);
  if (wrong) {
    bad.push('trailed: ' + wrong);
    return;
  }
  await h.move(2, 2, 1);
  await E(`window.__sweep.dress('working', 'cloud+pinwheel')`);
  await sleep(700);
  const at = await E(`(() => {
    const m = window.__sweep.mascot('working'), part = m.querySelector('.m-free[data-part="pinwheel"]'), shapes = [...part.querySelectorAll('path,circle')].filter((n) => getComputedStyle(n).fill !== 'none');
    const rs = shapes.map((n) => n.getBoundingClientRect()), x0 = Math.min(...rs.map((r) => r.left)), x1 = Math.max(...rs.map((r) => r.right)), y0 = Math.min(...rs.map((r) => r.top)), y1 = Math.max(...rs.map((r) => r.bottom));
    const on = (x, y) => part.contains(document.elementFromPoint(x, y)) && shapes.some((n) => n.isPointInFill(new DOMPoint(x, y).matrixTransform(n.getScreenCTM().inverse())));
    window.__trailed = null;
    for (let y = y1; y > y0; y -= 1) for (let x = x0; x < x1; x += 1) if (on(x, y)) {
      const end = performance.now() + 450;
      let jumped = false;
      m.addEventListener('mascotclick', () => { jumped = true; }, { once: true });
      const look = () => {
        const off = [[0, 0], [-3, 0], [3, 0], [0, -3], [0, 3]].every(([a, b]) => !window.__sweep.paintedNear('working', x + a, y + b));
        if (!off && performance.now() < end) return requestAnimationFrame(look);
        if (!off) return void (window.__trailed = { left: false });
        const under = document.elementFromPoint(x, y);
        for (const type of ['mousedown', 'mouseup', 'click']) under.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window, detail: 1, clientX: x, clientY: y }));
        setTimeout(() => { window.__trailed = { left: true, jumped, hash: location.hash }; }, 50);
      };
      requestAnimationFrame(look);
      return [x, y];
    }
    return null;
  })()`);
  if (at) {
    await h.move(at[0], at[1], 1);
    await h.until(`!!window.__trailed`, 3000, 30);
  }
  const r = at && (await E(`window.__trailed`));
  h.check(
    'clicks: a click where a part on a spring was just before, as it trails a hop, counts for the slime',
    !!r && r.left && r.jumped && r.hash === '#/agents',
    JSON.stringify(r),
  );
  await h.move(2, 2, 1);
  await E(`location.hash = '#/agents'`);
  await sleep(1200);
  const back = await show('working', 100);
  if (back) bad.push('trailed: ' + back);
}

// In the page, as window.__moment(when, start): clicks the slime as soon as when() holds.
const MOMENT = `window.__moment = (when, start) => new Promise((done) => {
    const m = window.__sweep.mascot('working'), j = m.querySelector('.m-jelly > path').getBoundingClientRect();
    const x = j.left + j.width / 2, y = j.top + j.height / 2, state = () => window.MascotGL.of(m).state;
    const port = new MessageChannel(), end = performance.now() + 6000;
    let before = state();
    const click = () => {
      const was = state();
      m.classList.remove('m-joy');
      const e = new MouseEvent('click', { bubbles: true, cancelable: true, clientX: x, clientY: y });
      document.elementFromPoint(x, y).dispatchEvent(e);
      done({ was, joy: m.classList.contains('m-joy'), kept: e.defaultPrevented, hash: location.hash });
    };
    port.port1.onmessage = () => {
      const now = state();
      if (when(now, before, m)) return click();
      before = now;
      if (performance.now() > end) return done({ was: 'never came: ' + now });
      setTimeout(() => port.port2.postMessage(0), 0);
    };
    if (start) start(m);
    port.port2.postMessage(0);
  })`;

/**
 * The moments to click in: a name, the state the slime is in then, what brings
 * it about, and in the page when it is there and what starts it.
 */
function momentCases(h, { fresh, painted }, theme) {
  const E = (x) => h.evaluate(x);
  const other = (t) => (t === 'light' ? 'dark' : 'light');
  /** @type {[string, string, () => Promise<unknown>, string, string?][]} */
  return [
    // The design was not read at this size yet: the click lands while it is.
    [
      'being read',
      'baking',
      async () => {
        await E(`window.__sweep.dress('working', 'mushroom+banner+moons')`);
      },
      `(now) => now === 'baking'`,
    ],
    [
      'moving to the canvas',
      'gl',
      async () => {
        await fresh();
      },
      `(now, before) => now === 'gl' && before !== 'gl'`,
    ],
    [
      'moving back to the drawing',
      'svg',
      async () => {
        await fresh();
        await painted();
      },
      `(now, before) => now === 'svg' && before === 'gl'`,
      `(m) => window.__sweep.mood(m, 'sleeping')`,
    ],
    // With the pictures of the other colours ready it stays on the canvas; without them it is
    // handed back.
    [
      'as the colours change',
      'gl',
      async () => {
        await fresh();
        await painted();
        await h.until(`window.MascotGL.of(window.__sweep.mascot('working')).ahead`, 5000, 40);
      },
      `() => true`,
      `() => { document.documentElement.dataset.theme = '${other(theme)}'; }`,
    ],
    // A drawing not read before: its pictures in the other colours are not there yet.
    [
      'as it is handed back for new colours',
      'svg',
      async () => {
        await E(`window.__sweep.dress('working', 'cloud+bell')`);
        await painted();
      },
      `(now, before) => now !== 'gl' && before === 'gl'`,
      `() => { document.documentElement.dataset.theme = '${theme || 'dark'}'; }`,
    ],
  ];
}

// A click in the very moment the slime changes hands, is being read or changes colours: it counts at
// once. The click is made in the page, in the same turn as the moment, at the middle of the body.
async function moments(h, show, bad) {
  const E = (x) => h.evaluate(x);
  const wrong = await show('working', 100);
  if (wrong) {
    bad.push('moments: ' + wrong);
    return;
  }
  await E(MOMENT);
  const fresh = () => E(`window.__sweep.dress('working', 'cloud+moons')`);
  const painted = () => h.until(`window.MascotGL.of(window.__sweep.mascot('working')).state === 'gl'`, 5000, 40);
  const theme = await E(`document.documentElement.dataset.theme || ''`);
  const cases = momentCases(h, { fresh, painted }, theme);
  await hopped(h, painted, fresh);
  await trailed(h, show, bad);
  if (h.opts.only === 'clicks-hop') return;
  for (const [name, state, ready, when, start] of cases) {
    await ready();
    const r = await E(`window.__moment(${when}, ${start || 'null'})`);
    const ok = r.was === state && r.joy && r.kept && r.hash === '#/agents';
    h.check('clicks: a click ' + name + ' counts at once', ok, JSON.stringify(r));
    await sleep(1200);
  }
  await E(`document.documentElement.dataset.theme = '${theme || 'dark'}'`);
}

async function cardsAlone(c) {
  const { h, E, srv } = c;
  await h.page('Page.navigate', { url: srv.base });
  await E(
    `(localStorage.setItem('agent-monitor.look', '"slimes"'), window.dispatchEvent(new StorageEvent('storage', { key: 'agent-monitor.look' })))`,
  );
  await h.until(`document.querySelectorAll('.ag-box .mascot').length > 20`, 25000);
  await sleep(800);
  await checkWorkerMarks(h);
  await checkBeside(h);
  return checkFirstView(h, srv);
}

async function canvasReaders(c) {
  const { E } = c;
  const settled = `!document.documentElement.hasAttribute('data-veil')`;
  const canvasReady = `${settled} && document.body.dataset.section === 'agents' && document.querySelectorAll('.ag-box').length > 3`;
  const view = () => E(`document.querySelector('.ag-world').style.transform`);
  const skin = () => E(`document.querySelector('.ag-cv').dataset.skin`);
  const click = (mode) =>
    E(
      `(localStorage.setItem('agent-monitor.look', '"${mode}"'), window.dispatchEvent(new StorageEvent('storage', { key: 'agent-monitor.look' })))`,
    );
  const model = () =>
    E(`(() => ({
    boxes: Object.fromEntries([...document.querySelectorAll('.ag-box')].map((b) => [b.dataset.id, [b.style.left, b.style.top, b.style.width, b.style.height].join(',')])),
    links: [...document.querySelectorAll('.ag-link')].map((p) => p.dataset.type + ':' + p.getAttribute('d').length).length,
    linkTypes: [...document.querySelectorAll('.ag-link')].map((p) => p.dataset.type).sort().join(),
    labels: [...document.querySelectorAll('.ag-llabel')].map((n) => n.textContent).sort().join('|')
  }))()`);
  Object.assign(c, { canvasReady, view, skin, click, model });
}

async function opensOnCanvas(c) {
  const { h, srv, canvasReady } = c;
  await h.page('Page.navigate', { url: srv.base });
  h.check('the page opens on the Agents canvas', await h.until(canvasReady, 25000));
  await sleep(600);
}

async function topBarReader(c) {
  const { E } = c;
  const bar = () =>
    E(`(() => {
    const vis = (s) => { const n = document.querySelector(s); return !!n && getComputedStyle(n).display !== 'none' && n.getClientRects().length > 0; };
    const t = document.getElementById('topbar');
    const mascots = [...t.querySelectorAll('.mascot:not([data-bench])')].filter(
      (n) => getComputedStyle(n).display !== 'none' && n.getClientRects().length > 0,
    );
    const title = [...t.querySelectorAll('.section-head:not([hidden]) .section-title')].find((n) => n.getClientRects().length > 0);
    return {
      look: document.documentElement.dataset.look, mascots: mascots.length,
      atLeft: !!title && mascots.every((n) => n.getBoundingClientRect().right <= title.getBoundingClientRect().left), mark: vis('#brand-mark'), logo: vis('#logo-slot'), counters: vis('.counters'),
      text: t.innerText.replace(/\\s+/g, ' ').trim(), source: vis('#work-chip') ? document.getElementById('work-chip').textContent : '',
      live: document.getElementById('live-text').textContent, freshInMain: [...document.querySelectorAll('#main .section:not([hidden]) *')].filter((n) => n.children.length === 0 && /^(Updated|Live ·|Demo data)/.test((n.textContent || '').trim()) && n.getClientRects().length).map((n) => n.textContent.trim()),
      height: Math.round(t.getBoundingClientRect().height)
    };
  })()`);
  // Professional shows no slime, only the neutral mark; Slimes shows the slime at the left of the bar.
  const noSlime = (x) => x.look === 'professional' && x.mark && !x.logo && x.mascots === 0;
  const slime = (x) => x.look === 'slimes' && !x.mark && x.logo && x.mascots === 1 && x.atLeft;
  Object.assign(c, { bar, noSlime, slime });
}

async function professionalBar(c) {
  const { h, bar, noSlime } = c;
  const b = await bar();
  h.check('professional top bar: a neutral mark, no slime logo', noSlime(b), JSON.stringify(b));
  h.check(
    'professional top bar: no bot counters ("working", "idle", "helper")',
    !b.counters && !/\d+ (working|idle|helpers?)/.test(b.text),
    b.text,
  );
  h.check(
    'one demo-or-live label: "Demo data" appears once',
    b.source === 'Demo data' && (b.text.match(/Demo data/g) || []).length === 1 && !/Work: demo/.test(b.text),
    b.text,
  );
  h.check(
    'one freshness indicator, in the top bar',
    /^Updated (just now|\d+s ago|\d+ ?m ago)/.test(b.live) &&
      (b.text.match(/Updated|Live ·/g) || []).length === 1 &&
      b.freshInMain.length === 0,
    JSON.stringify([b.live, b.text, b.freshInMain]),
  );
}

async function bothSkins(c) {
  const { h, E, view, click, model } = c;
  const pro = await model();
  const v0 = await view();
  await click('slimes');
  h.check(
    'Slimes is a skin of the same canvas (no second page)',
    await h.until(
      `document.querySelector('.ag-cv').dataset.skin === 'slimes' && document.querySelectorAll('.ag-box .mascot').length >= 20`,
      8000,
    ),
  );
  await sleep(400);
  const sl = await model();
  h.check(
    'the same agents',
    JSON.stringify(Object.keys(sl.boxes)) === JSON.stringify(Object.keys(pro.boxes)) && Object.keys(sl.boxes).length > 20,
    Object.keys(pro.boxes).length + ' / ' + Object.keys(sl.boxes).length,
  );
  // Each look has its own sizes and gaps, so the two layouts may differ; what must hold is that each one is stable.
  const slView = await view();
  await E(`document.querySelector('.ag-btn[aria-label^="Fit"]').click()`);
  await sleep(700);
  h.check(
    'the switch lands fitted: an untouched view re-fits once to the new look (same as the Fit button)',
    slView === (await view()),
    slView + ' / ' + (await view()),
  );
  await click('professional');
  await h.until(`document.querySelector('.ag-cv').dataset.skin === 'professional'`, 8000);
  await sleep(400);
  const pro2 = await model();
  h.check(
    'Professional keeps its own stable layout (the same after a round trip through Slimes)',
    JSON.stringify(pro2.boxes) === JSON.stringify(pro.boxes),
  );
  h.check('Professional lands fitted again on the switch back', (await view()) === v0, v0 + ' / ' + (await view()));
  await click('slimes');
  await h.until(`document.querySelector('.ag-cv').dataset.skin === 'slimes'`, 8000);
  await sleep(400);
  h.check(
    'Slimes keeps its own stable layout (the same after a round trip through Professional)',
    JSON.stringify((await model()).boxes) === JSON.stringify(sl.boxes),
  );
  h.check(
    'the same connections (workers, orders, vault requests) and labels',
    sl.linkTypes === pro.linkTypes && sl.labels === pro.labels && sl.linkTypes.split(',').length > 20,
    sl.linkTypes,
  );
  // (a view the owner moved is kept across the toggle: checked below with v1)
  Object.assign(c, { v0 });
}

async function slimesBar(c) {
  const { h, bar, slime } = c;
  const b = await bar();
  h.check(
    'slimes top bar: the slime logo is the mascot there, no counters, still one label and one freshness',
    slime(b) && !b.counters && b.source === 'Demo data' && (b.text.match(/Demo data/g) || []).length === 1,
    JSON.stringify(b),
  );
}

async function readTheSlimes(c) {
  const { h, E } = c;
  // every box is a slime of the engine, with a look from the theme pack
  // (built a few each frame: a busy machine takes longer than the wait above)
  await h.until(`[...document.querySelectorAll('.ag-box')].every((b) => b.querySelector('.sl-body .mascot'))`, 5000);
  const sk = await E(`(() => {
    const m = window.Mascots;
    const boxes = [...document.querySelectorAll('.ag-box')];
    const mood = (b) => b.querySelector('.mascot').dataset.mood;
    const byType = (t) => boxes.filter((x) => x.dataset.type === t);
    const worker = (id) => document.querySelector('.ag-box[data-id="' + id + '"]');
    const items = (t) => [...new Set(byType(t).map((x) => x.querySelector('.mascot').dataset.item || ''))];
    return {
      all: boxes.every((x) => !!x.querySelector('.sl-body .mascot')),
      sizes: ['orchestrator', 'coordinator', 'worker'].map((t) => Math.round(byType(t)[0].querySelector('.mascot').getBoundingClientRect().width)),
      workingRunning: byType('worker').filter((x) => x.dataset.state === 'running').every((x) => mood(x) === 'working'),
      finished: byType('worker').filter((x) => x.dataset.state === 'finished').map((x) => [mood(x), getComputedStyle(x, '::after').content !== 'none' && getComputedStyle(x).opacity === '1']),
      needs: byType('coordinator').filter((x) => x.querySelector('.ag-need')).map((x) => mood(x)),
      orchFlat: byType('orchestrator')[0].querySelector('.mascot').outerHTML.length > 100,
      logoItem: m.logoItem(), items: { orchestrator: items('orchestrator'), coordinator: items('coordinator'), worker: items('worker') },
      proHidden: boxes.every((x) => getComputedStyle(x.querySelector('.ag-top')).display === 'none'),
      names: boxes.map((x) => x.querySelector('.sl-name').textContent).slice(0, 3)
    };
  })()`);
  Object.assign(c, { sk });
}

async function cardBoxes(c) {
  const { h, E } = c;
  // every slime sits in its card box at rest (a visible border and a visible fill), while the jump and hearts may rise above it
  const cards = await E(`(() => {
    const alpha = (c) => { const m = /\\/\\s*([\\d.]+%?)\\s*\\)\\s*$/.exec(c); if (m) return m[1].endsWith('%') ? parseFloat(m[1]) / 100 : parseFloat(m[1]); return /^rgba\\(.*,\\s*0\\)$/.test(c) || c === 'transparent' ? 0 : 1; };
    const bare = [];
    const types = new Set();
    for (const b of document.querySelectorAll('.ag-box')) {
      const cs = getComputedStyle(b), r = b.getBoundingClientRect();
      types.add(b.dataset.type);
      const border = parseFloat(cs.borderLeftWidth) > 0 && alpha(cs.borderLeftColor) > 0.05;
      const fill = alpha(cs.backgroundColor) > 0.05;
      if (!border || !fill || r.width < 40 || r.height < 30 || cs.visibility === 'hidden') bare.push([b.dataset.id, cs.borderLeftColor, cs.backgroundColor]);
    }
    const open = document.querySelector('.ag-box .ag-open');
    return { bare, types: [...types].sort().join(), n: document.querySelectorAll('.ag-box').length, overflow: getComputedStyle(open).overflow };
  })()`);
  h.check(
    'every slime sits in its card box at rest: a worker, a coordinator and the top box all have a visible border and fill',
    cards.bare.length === 0 && cards.n > 20 && cards.types === 'coordinator,orchestrator,worker',
    JSON.stringify(cards.bare.slice(0, 3)) + ' ' + cards.types,
  );
  // nothing a slime wears or carries (its emblem, its marker, the crystal ball) may cover the card's name or text
  const clashes = () =>
    E(`(() => {
    const sel = '.m-item, .m-item-back, .m-ground, .m-ground-back, .m-float, .m-apart:not(.m-roam), .m-free';
    const bad = [];
    let seen = 0;
    for (const b of document.querySelectorAll('.ag-box')) {
      const txt = [];
      for (const n of b.querySelectorAll('.sl-name, .sl-line, .sl-task')) {
        if (!n.textContent) continue;
        const rg = document.createRange(); rg.selectNodeContents(n);
        for (const r of rg.getClientRects()) if (r.width > 0 && r.height > 0) txt.push(r);
      }
      for (const m of b.querySelectorAll('.mascot')) for (const it of m.querySelectorAll(sel)) {
        const r = it.getBoundingClientRect();
        if (r.width < 1 || r.height < 1) continue;
        seen++;
        const hit = txt.find((t) => r.left < t.right - 1 && r.right > t.left + 1 && r.top < t.bottom - 1 && r.bottom > t.top + 1);
        if (hit) bad.push([b.dataset.id, b.dataset.type, it.getAttribute('class'), Math.round(r.right - hit.left)]);
      }
    }
    return { bad, seen };
  })()`);
  const cl0 = await clashes();
  h.check(
    'no emblem, marker or item box covers the name or the text of its card',
    cl0.bad.length === 0 && cl0.seen > 20,
    JSON.stringify(cl0.bad.slice(0, 4)) + ' of ' + cl0.seen,
  );
  h.check('the card lets the jump and the hearts rise above it (overflow visible)', cards.overflow === 'visible', cards.overflow);
}

async function drawnAsSlimes(c) {
  const { h, sk } = c;
  h.check('every agent is drawn as a slime of the engine', sk.all && sk.proHidden, JSON.stringify(sk));
  h.check(
    'workers are small slimes, the coordinator bigger, the Orchestrator the biggest',
    sk.sizes[0] > sk.sizes[1] && sk.sizes[1] > sk.sizes[2] && sk.sizes[2] >= 36,
    JSON.stringify(sk.sizes),
  );
  h.check(
    'moods follow the state: a running worker works, a finished one is happy and faded, a coordinator that needs the owner waits',
    sk.workingRunning &&
      sk.finished.length >= 1 &&
      sk.finished.every(([m, veiled]) => m === 'happy' && veiled) &&
      sk.needs.length >= 1 &&
      sk.needs.every((m) => m === 'waiting'),
    JSON.stringify([sk.workingRunning, sk.finished, sk.needs]),
  );
}

async function theGear(c) {
  const { h, E } = c;
  // a worker has a gear next to it, not a hat: the gear turns while the job runs and stands still when it is over.
  // A turning gear is either on the canvas (engine/gl.js), its place there changing, or runs in the drawing.
  await E(`(async () => {
    const waiting = () => [...document.querySelectorAll('.ag-box[data-type="worker"][data-state="running"] .mascot')].some((m) => window.MascotGL.of(m) && window.MascotGL.of(m).state !== 'gl');
    for (let i = 0; i < 60 && waiting(); i++) await new Promise((done) => setTimeout(done, 100));
  })()`);
  const gear = await E(`(async () => {
    const workers = [...document.querySelectorAll('.ag-box[data-type="worker"]')].filter((w) => !/^review/i.test(w.querySelector('.sl-line').textContent));
    const spinOf = (w) => [...w.querySelectorAll('.mascot [data-spin]')];
    const onCanvas = (w) => { const o = window.MascotGL.of(w.querySelector('.mascot')); return (o && o.pose && o.pose['m-spin-turn']) || ''; };
    const inDrawing = (w) => spinOf(w).flatMap((n) => n.getAnimations()).filter((a) => a.playState === 'running' && a.effect.getComputedTiming().iterations === Infinity).length;
    const before = new Map(workers.map((w) => [w, onCanvas(w)]));
    await new Promise((done) => setTimeout(done, 500));
    const turns = (w) => inDrawing(w) > 0 || (!!onCanvas(w) && onCanvas(w) !== before.get(w));
    const hat = (w) => /hardhat|hat/i.test(w.querySelector('.mascot').dataset.item || '') || !!w.querySelector('.mascot [data-item*="hat"], .mascot path[fill="#f6c933"]');
    const run = workers.filter((w) => w.dataset.state === 'running');
    const done = workers.filter((w) => w.dataset.state === 'finished');
    return {
      workers: workers.length, hats: workers.filter(hat).length,
      noGear: workers.filter((w) => !spinOf(w).length).map((w) => w.dataset.id).slice(0, 3),
      running: run.length, runningTurning: run.filter((w) => turns(w) && !w.querySelector('.mascot').classList.contains('m-spin-rest')).length,
      finished: done.length, finishedStill: done.filter((w) => !turns(w)).length,
      items: [...new Set(workers.map((w) => w.querySelector('.mascot').dataset.item))]
    };
  })()`);
  h.check(
    'no worker wears a hard hat; each has a gear (a turning part) next to it',
    gear.workers >= 3 && gear.hats === 0 && gear.noGear.length === 0,
    JSON.stringify(gear),
  );
  h.check(
    'the gear turns while the worker runs and stands still once it has finished',
    gear.running >= 1 && gear.runningTurning === gear.running && gear.finished >= 1 && gear.finishedStill === gear.finished,
    JSON.stringify(gear),
  );
}

async function looksFromThePack(c) {
  const { h, sk } = c;
  h.check(
    'the looks come from the theme pack (the example pack: a beret for a lead, the logo item for the Orchestrator)',
    sk.items.orchestrator.join() !== '' || sk.logoItem !== 'none',
    JSON.stringify(sk.items) + ' logo ' + sk.logoItem,
  );
}

async function coordinatorDesigns(c) {
  const { h, E } = c;
  // the pack's designs: a design key per coordinator, its emblem with the marker of the role
  const dz = await E(`(() => {
    const item = (id) => document.querySelector('.ag-box[data-id="' + id + '"] .mascot').dataset.item;
    return { orch: item('orchestrator'), north: item('c:North'), harbor: item('c:Harbor'), quill: item('c:Quill'), ember: item('c:Ember') };
  })()`);
  h.check(
    'a coordinator wears its design: the pack’s emblem with the reviewer marker',
    dz.north === 'mushroom+banner+bell' && dz.harbor === 'cloud+bell' && dz.quill === 'lantern+bell',
    JSON.stringify(dz),
  );
  h.check('a coordinator the pack gives no design keeps the lead look', dz.ember === 'beret', JSON.stringify(dz));
  h.check('the Orchestrator wears the pack’s top look', dz.orch === 'cloud+moons', JSON.stringify(dz));
}

async function lookRules(c) {
  const { h, E } = c;
  const wd = await E(`(async () => {
    const skin = await import('/v3/slime-skin.js');
    const M = window.Mascots;
    const w = (lane, extra) => Object.assign({ type: 'worker', role: 'fix', lane, project: '' }, extra || {});
    const bare = { themeData: () => ({ looks: { roles: [{ words: ['lead'], item: 'beret' }, { words: ['worker'], item: 'pinwheel' }, { words: ['reviewer'], item: 'bell' }], markers: [] } }), aliases: {}, logoItem: () => 'plain', resolveItem: M.resolveItem };
    return {
      north: skin.lookFor(M, w('North')), harbor: skin.lookFor(M, w('Harbor')), spaced: skin.lookFor(M, w('Other', { project: 'quill' })), ember: skin.lookFor(M, w('Ember')),
      review: skin.lookFor(M, w('North', { role: 'review' })), key: skin.designKey(' Harbor  Web_2 '),
      bareC: skin.lookFor(bare, { type: 'coordinator', lane: 'North', name: 'North', projects: [] }), bareW: skin.lookFor(bare, w('North')), bareO: skin.lookFor(bare, { type: 'orchestrator' }), bareShape: skin.designFor(bare, { type: 'orchestrator' }).shape
    };
  })()`);
  h.check(
    'a worker wears the emblem of its coordinator with the worker marker (the gear of its pack)',
    wd.north === 'mushroom+banner+pinwheel' && wd.harbor === 'cloud+pinwheel' && wd.review === 'mushroom+banner+pinwheel',
    JSON.stringify(wd),
  );
  h.check(
    'a worker without a coordinator design looks for its project, then keeps the worker look',
    wd.spaced === 'lantern+pinwheel' && wd.ember === 'pinwheel',
    JSON.stringify(wd),
  );
  h.check('a design key is lower case with single dashes', wd.key === 'harbor-web-2', JSON.stringify(wd));
  h.check(
    'without designs and a top look every agent is drawn as before (role looks, the logo’s flat item)',
    wd.bareC === 'beret' && wd.bareW === 'pinwheel' && wd.bareO === 'plain' && wd.bareShape === 'flat',
    JSON.stringify(wd),
  );
}

async function softCurves(c) {
  const { h, E } = c;
  const curves = await E(
    `(() => { const d = (t) => [...document.querySelectorAll('.ag-link[data-type="' + t + '"]')].map((p) => p.getAttribute('d')); return { order: d('order'), worker: d('worker').slice(0, 3) }; })()`,
  );
  await checkTrunk(h);
  h.check(
    'connections are soft curves (cubic for orders, quadratic for workers)',
    curves.order.every((d) => /C/.test(d)) &&
      curves.worker.every((d) => (/Q/.test(d) && !/L/.test(d.slice(1))) || /^M[\d. ]+L[\d. ]+$/.test(d)),
    JSON.stringify(curves),
  );
}

async function hoverFacts(c) {
  const { h, E } = c;
  const [hx, hy] = await E(
    `(() => { const r = document.querySelector('.ag-box[data-id="w:J-91"] .mascot').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`,
  );
  await h.move(hx, hy);
  await sleep(250);
  const tip = await E(`(() => { const t = document.querySelector('.ag-tip'); return t && !t.hidden ? t.innerText : ''; })()`);
  h.check(
    'hovering a slime shows the facts of a Professional box (id, role, state, model, task, last note)',
    /J-91 · fix/.test(tip) && /Running/.test(tip) && /gpt-large/.test(tip) && /T-\d+/.test(tip) && tip.split('\n').length >= 5,
    tip,
  );
  h.check('hovering highlights its connection', await E(`document.querySelectorAll('.ag-link.on').length === 1`));
  await h.move(5, 5);
  await sleep(150);
  h.check('the facts go away with the pointer', await E(`document.querySelector('.ag-tip').hidden`));
}

async function standingSlimes(c) {
  const { h, E } = c;
  // Standing slimes are painted on a canvas (engine/gl.js), the drawing left in the page unpainted and
  // still; `advancing` says which of one slime's movements went on in the canvas's frames in `ms`.
  const advancing = (id, ms = 700) =>
    E(`(async () => {
    const m = document.querySelector('.ag-box[data-id="${id}"] .mascot');
    for (let i = 0; i < 60 && window.MascotGL.of(m).state !== 'gl'; i++) await new Promise((done) => setTimeout(done, 100));
    const before = window.MascotGL.of(m).pose || {};
    await new Promise((done) => setTimeout(done, ${ms}));
    const after = window.MascotGL.of(m).pose || {};
    return Object.keys(after).filter((n) => before[n] !== undefined && before[n] !== after[n]);
  })()`);
  const idleW = await advancing('w:J-91');
  h.check(
    'idle: a working slime breathes (painted on the canvas)',
    idleW.some((n) => /^m-breathe/.test(n)),
    JSON.stringify(idleW),
  );
  const idleO = await advancing('orchestrator');
  const all = await E(`(async () => {
    const seen = [...document.querySelectorAll('.ag-box .mascot:not(.m-paused)')].filter((m) => { const r = m.getBoundingClientRect(); return r.width && r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight; });
    for (let i = 0; i < 80 && seen.some((m) => window.MascotGL.of(m).state !== 'gl'); i++) await new Promise((done) => setTimeout(done, 100));
    const at = () => seen.map((m) => JSON.stringify(window.MascotGL.of(m).pose));
    const before = at();
    await new Promise((done) => setTimeout(done, 450));
    return { slimes: seen.length, painted: seen.filter((m) => window.MascotGL.of(m).state === 'gl').length, moving: at().filter((v, i) => v !== before[i]).length };
  })()`);
  h.check(
    'standing still, every slime in view is painted on the canvas and moves',
    all.slimes > 5 && all.painted === all.slimes && all.moving === all.slimes,
    JSON.stringify(all),
  );
  Object.assign(c, { idleO });
}

async function paintedRunsNothing(c) {
  const { h, E } = c;
  const atRest = await E(`(async () => {
    const running = document.getAnimations().filter((a) => a.animationName && a.playState === 'running' && a.effect.target.closest('.mascot.m-gl')).length;
    const real = window.requestAnimationFrame;
    let followers = 0;
    window.requestAnimationFrame = (f) => { if (f.name === 'springStep') followers++; return real.call(window, f); };
    const frames = window.MascotGL.state().frames;
    await new Promise((done) => setTimeout(done, 500));
    window.requestAnimationFrame = real;
    return { running, followers, frames: window.MascotGL.state().frames - frames };
  })()`);
  h.check(
    'standing still, a painted slime runs nothing in its drawing: the canvas draws every frame',
    atRest.running === 0 && atRest.frames >= 10,
    JSON.stringify(atRest),
  );
}

async function topHalo(c) {
  const { h, E, idleO } = c;
  // The halo marks of the top slime: one per project of the configuration, in configuration order, each in that project's own colour.
  const halo = await E(`import('/app/store.js').then((m) => {
    const hex = (c) => { const x = /rgba?\\((\\d+)[ ,]+(\\d+)[ ,]+(\\d+)/.exec(c || ''); return x ? '#' + [x[1], x[2], x[3]].map((n) => Number(n).toString(16).padStart(2, '0')).join('') : ''; };
    const configured = (m.store.snapshot.teams || []).filter((t) => t.project).map((t) => [t.key, t.color.toLowerCase()]);
    const marks = [...document.querySelectorAll('.ag-box[data-id="orchestrator"] .mascot .m-odot')].map((d) => {
      const shape = [...d.querySelectorAll('path, circle, ellipse, rect, polygon')].find((s) => { const f = getComputedStyle(s).fill; return f && f !== 'none' && f !== 'rgba(0, 0, 0, 0)'; });
      return [d.getAttribute('data-key'), shape ? hex(getComputedStyle(shape).fill) : ''];
    });
    return { configured, marks };
  })`);
  h.check(
    'the Orchestrator’s orbit goes round (m-orbit goes on)',
    idleO.some((n) => n === 'm-orbit'),
    JSON.stringify(idleO),
  );
  h.check(
    'the top slime’s halo has one mark per project of the configuration, in its order',
    halo.configured.length >= 3 && JSON.stringify(halo.marks.map((x) => x[0])) === JSON.stringify(halo.configured.map((x) => x[0])),
    JSON.stringify(halo),
  );
  h.check(
    'each halo mark is in its project’s configured colour (none in a fixed palette)',
    halo.marks.length === halo.configured.length && halo.marks.every((x, i) => x[1] === halo.configured[i][1]),
    JSON.stringify(halo),
  );
  await h.shot('top-slime-halo');
}

async function eyesAndHop(c) {
  const { h, E } = c;
  const eyes = (id) =>
    E(
      `(() => { const l = document.querySelector('.ag-box[data-id="${id}"] .mascot .m-look'); return l ? [parseFloat(l.style.getPropertyValue('--m-lx')) || 0, parseFloat(l.style.getPropertyValue('--m-ly')) || 0] : null; })()`,
    );
  const [ex, ey] = await E(
    `(() => { const r = document.querySelector('.ag-box[data-id="w:J-91"] .mascot').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`,
  );
  await h.move(Math.max(5, ex - 300), ey);
  await sleep(900);
  const eyesLeft = await eyes('w:J-91');
  await h.move(Math.min(1500, ex + 300), ey);
  await sleep(900);
  const eyesRight = await eyes('w:J-91');
  h.check(
    'the eyes of a canvas slime stay still, whichever side the pointer is on (eyes.mjs checks the slimes that follow)',
    !!eyesLeft &&
      !!eyesRight &&
      Math.abs(eyesLeft[0]) < 0.05 &&
      Math.abs(eyesRight[0]) < 0.05 &&
      Math.abs(eyesLeft[1]) < 0.05 &&
      Math.abs(eyesRight[1]) < 0.05,
    JSON.stringify([eyesLeft, eyesRight]),
  );
  await h.move(ex, ey);
  await sleep(300);
  const hop = await E(
    `(() => { const m = document.querySelector('.ag-box[data-id="w:J-91"] .mascot'); return { hover: m.classList.contains('m-hover'), hop: m.classList.contains('m-hop'), anim: m.getAnimations({ subtree: true }).some((a) => a.animationName === 'm-hop') }; })()`,
  );
  h.check(
    'hovering a slime makes it hop with the happy face (m-hover, m-hop and the m-hop animation)',
    hop.hover && hop.hop && hop.anim,
    JSON.stringify(hop),
  );
}

async function rateUnderThePointer(c) {
  const { h, E } = c;
  const live = () =>
    E(
      `document.querySelector('.ag-box[data-id="w:J-91"] .mascot').getAnimations({ subtree: true }).filter((a) => a.animationName && a.playState === 'running').map((a) => a.animationName)`,
    );
  await sleep(500);
  const over = await live();
  h.check(
    'under the pointer a slime runs at the browser’s own rate',
    over.includes('m-breathe-happy') && over.length >= 2,
    JSON.stringify(over),
  );
  await h.move(5, 5);
  await sleep(1200);
  const left = await live();
  h.check(
    'and is painted on the canvas again once the pointer has gone',
    left.length === 0 && (await E(`window.MascotGL.of(document.querySelector('.ag-box[data-id="w:J-91"] .mascot')).state === 'gl'`)),
    JSON.stringify(left),
  );
}

async function panZoomAndToggle(c) {
  const { h, E, view, skin, click, v0 } = c;
  const at = await E(
    `(() => { const r = document.querySelector('.ag-cv').getBoundingClientRect(); return [r.left + r.width * 0.5, r.top + r.height * 0.85]; })()`,
  );
  await h.page('Input.dispatchMouseEvent', { type: 'mouseWheel', x: at[0], y: at[1], deltaX: 0, deltaY: -300, modifiers: 4 });
  await sleep(150);
  await h.move(at[0], at[1]);
  await h.mouse('mousePressed', at[0], at[1]);
  await h.move(at[0] + 90, at[1] - 40, 6);
  await h.mouse('mouseReleased', at[0] + 90, at[1] - 40);
  await sleep(150);
  const v1 = await view();
  h.check('slimes pan and zoom like the boxes', v1 !== v0, v0 + ' -> ' + v1);
  await click('professional');
  await sleep(200);
  h.check('Professional at once: the boxes are back and the view is the same', (await skin()) === 'professional' && (await view()) === v1);
  await click('slimes');
  await sleep(200);
  h.check('Slimes at once: the same view again', (await skin()) === 'slimes' && (await view()) === v1);
  h.check('the choice is remembered in this browser', (await E(`localStorage.getItem('agent-monitor.look')`)) === '"slimes"');

  Object.assign(c, { v1 });
}

async function clickTheSlime(c) {
  const { h, E } = c;
  // A click on the drawn slime plays its reaction and opens nothing.
  await h.until(`!!document.querySelector('.ag-box[data-id="w:J-91"] .mascot')`, 5000);
  const [cx, cy] = await E(
    `(() => { const r = document.querySelector('.ag-box[data-id="w:J-91"] .mascot').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height * 0.6]; })()`,
  );
  // the click reaction (the jump, the hearts) starts at the click: recorded then
  await E(
    `(() => { window.__clk = null; document.addEventListener('mascotclick', (e) => { const m = e.target.closest('.mascot') || e.target; const jump = m.querySelector('.m-jump'); const anims = () => m.getAnimations({ subtree: true }).filter((a) => a.playState === 'running' && a.effect && a.effect.target === jump).length; window.__clk = { hearts: m.querySelectorAll('.m-heart').length, jumping: anims() }; setTimeout(() => { window.__clk.heartsLater = m.querySelectorAll('.m-heart').length; window.__clk.jumpingLater = anims(); }, 120); }, { once: true }); })()`,
  );
  await h.click(cx, cy);
  await sleep(300);
  const clk = await E(`window.__clk`);
  h.check(
    'clicking a slime plays the engine’s click reaction (the jump, with hearts) at once',
    !!clk && (clk.jumping > 0 || clk.jumpingLater > 0) && (clk.hearts > 0 || clk.heartsLater > 0),
    JSON.stringify(clk),
  );
  const joy = await E(
    `(() => { const m = document.querySelector('.ag-box[data-id="w:J-91"] .mascot'); return { joy: m.classList.contains('m-joy'), hearts: m.querySelectorAll('.m-hearts *').length, hash: location.hash, selected: document.querySelector('.ag-box[data-id="w:J-91"]').classList.contains('is-selected') }; })()`,
  );
  await h.shot('slimes-click-slime-' + (h.opts.theme || 'dark'));
  h.check(
    'clicking the slime plays its joyful reaction (face, hearts) and does not open the box',
    joy.joy && joy.hearts > 0 && joy.hash === '#/agents' && !joy.selected,
    JSON.stringify(joy),
  );
  await sleep(1800);
}

async function boxOpensTheDocument(c) {
  const { h, E, view, bar, slime, v1 } = c;
  // A click elsewhere in the box (its text) keeps opening the document.
  const [tx, ty] = await E(
    `(() => { const r = document.querySelector('.ag-box[data-id="w:J-91"] .sl-text').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`,
  );
  await h.click(tx, ty);
  h.check(
    'clicking a box outside its slime opens the same full-screen document',
    await h.until(`location.hash === '#/agents/job/J-91' && !!document.querySelector('.ag-doc .dc-md')`, 12000),
    await E(`location.hash`),
  );
  const docBar = await bar();
  h.check('an opened document keeps the slime at the left of the bar under Slimes', slime(docBar), JSON.stringify(docBar));
  await h.key('Escape');
  h.check(
    'Esc returns to the canvas, still Slimes, at the same position',
    (await h.until(
      `location.hash === '#/agents' && !document.querySelector('.ag-canvas').hidden && document.querySelector('.ag-cv').dataset.skin === 'slimes'`,
      8000,
    )) && (await view()) === v1,
  );
  h.check(
    'the opened slime stays selected',
    await E(`document.querySelector('.ag-box[data-id="w:J-91"]').classList.contains('is-selected')`),
  );
}

async function oneKindBeside(c, id) {
  const { h, E } = c;
  await E(`location.hash = '#/agents'`);
  await h.until(`!document.querySelector('.ag-canvas').hidden && document.querySelector('.ag-cv').dataset.skin === 'slimes'`, 8000);
  await sleep(300);
  // First the positive case: a click on the drawn slime plays the reaction and opens nothing.
  const on = await E(`(() => {
      const m = document.querySelector('.ag-box[data-id="${id}"] .mascot');
      const r = m.getBoundingClientRect();
      const N = 14, pts = [];
      for (let i = 0; i <= N; i++) for (let j = 0; j <= N; j++) {
        const x = r.left + 1 + (r.width - 2) * i / N, y = r.top + 1 + (r.height - 2) * j / N;
        const at = document.elementFromPoint(x, y);
        if (!at || !m.contains(at) || !window.Mascots.hitTest(m, x, y, 0)) continue;
        pts.push([x, y, Math.hypot(x - (r.left + r.width / 2), y - (r.top + r.height * 0.6))]);
      }
      pts.sort((a, b) => a[2] - b[2]);
      return pts.length ? [pts[0][0], pts[0][1]] : null;
    })()`);
  h.check(id + ': the mascot has a point on the drawn slime', !!on, JSON.stringify(on));
  if (on) {
    await h.click(on[0], on[1]);
    await sleep(300);
    const hit = await E(
      `(() => { const b = document.querySelector('.ag-box[data-id="${id}"]'); const m = b.querySelector('.mascot'); return { joy: m.classList.contains('m-joy'), hearts: m.querySelectorAll('.m-hearts *').length, hash: location.hash, selected: b.classList.contains('is-selected') }; })()`,
    );
    h.check(
      id + ': a click on the drawn slime plays its reaction and opens nothing',
      hit.joy && hit.hearts > 0 && hit.hash === '#/agents' && !hit.selected,
      JSON.stringify(hit),
    );
    await sleep(1800);
  }
  await aClickOffTheDrawnSlime(c, id);
}

async function aClickOffTheDrawnSlime({ h, E }, id) {
  // Off the drawn slime, with the engine's default tolerance (2 px), as a real click is judged.
  const pt = await E(`(() => {
      const box = document.querySelector('.ag-box[data-id="${id}"]');
      const m = box.querySelector('.mascot');
      const r = m.getBoundingClientRect();
      const N = 14;
      for (let i = 0; i <= N; i++) for (let j = 0; j <= N; j++) {
        const x = r.left + 1 + (r.width - 2) * i / N, y = r.top + 1 + (r.height - 2) * j / N;
        const at = document.elementFromPoint(x, y);
        if (!at || !m.contains(at) || window.Mascots.hitTest(m, x, y)) continue;
        return [x, y];
      }
      return null;
    })()`);
  h.check(id + ': the mascot rectangle has a point off the drawn slime', !!pt, JSON.stringify(pt));
  if (!pt) return;
  await h.click(pt[0], pt[1]);
  const opened = await h.until(
    `location.hash.startsWith('#/agents/') && !!document.querySelector('.ag-doc') && !document.querySelector('.ag-doc').hidden`,
    12000,
  );
  const react = await E(
    `(() => { const m = document.querySelector('.ag-box[data-id="${id}"] .mascot'); return m.classList.contains('m-joy') || m.querySelectorAll('.m-hearts *').length > 0; })()`,
  );
  h.check(
    id + ': a click inside the mascot rectangle but off the drawn slime opens the box and plays no reaction',
    opened && !react,
    JSON.stringify({ opened, react, hash: await E(`location.hash`) }),
  );
  await h.key('Escape');
  await h.until(`location.hash === '#/agents' && !document.querySelector('.ag-canvas').hidden`, 8000);
}

async function besideTheSlime(c) {
  const { h, E } = c;
  // A click inside the .mascot rectangle but off the drawn slime (a corner of the picture) is a click on the
  // box: it opens the document and plays no reaction. For a worker, a coordinator and the Orchestrator.
  await E(`document.querySelector('.ag-btn[aria-label^="Fit"]').click()`);
  await sleep(700);
  const kinds = await E(
    `(() => { const b = (t) => { const x = document.querySelector('.ag-box[data-type="' + t + '"]'); return x && x.dataset.id; }; return [b('worker'), b('coordinator'), b('orchestrator')].filter(Boolean); })()`,
  );
  h.check(
    'there is a worker, a coordinator and the Orchestrator to click beside their drawn slime',
    kinds.length === 3,
    JSON.stringify(kinds),
  );
  for (const id of kinds) {
    await oneKindBeside(c, id);
  }
}

async function reducedMotion(c) {
  const { h, E } = c;
  await sleep(2500);
  await h.page('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await sleep(500);
  const anim = await E(
    `document.getAnimations().filter((a) => a.playState === 'running' && a.effect && a.effect.target && a.effect.target.closest && a.effect.target.closest('.ag-cv')).length`,
  );
  const which = anim
    ? await E(
        `document.getAnimations().filter((a) => a.playState === 'running' && a.effect && a.effect.target && a.effect.target.closest && a.effect.target.closest('.ag-cv')).map((a) => a.animationName || a.constructor.name + ':' + (a.effect.target.getAttribute('class') || a.effect.target.tagName)).join(' | ')`,
      )
    : '';
  h.check('prefers-reduced-motion: no animation runs on the slimes canvas', anim === 0, anim + ' ' + which);
  const spinning = await E(
    `document.querySelectorAll('.ag-cv .mascot [data-spin]').length > 0 ? document.querySelectorAll('.ag-cv .mascot [data-spin]').length - [...document.querySelectorAll('.ag-cv .mascot [data-spin]')].filter((n) => n.getAnimations().every((a) => a.playState !== 'running')).length : -1`,
  );
  h.check('prefers-reduced-motion: no gear turns', spinning === 0, String(spinning));
  await h.page('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
  const loops = await E(
    `(() => { const a = document.getAnimations().filter((x) => x.effect && x.effect.target && x.effect.target.closest && x.effect.target.closest('.ag-cv') && (x.playState === 'running' || (x.animationName && getComputedStyle(x.effect.target).animationPlayState === 'running'))); return { running: a.length, infinite: a.filter((x) => x.effect.getComputedTiming().iterations === Infinity).length, slimes: document.querySelectorAll('.ag-box .mascot').length, still: document.querySelectorAll('.ag-box .mascot.m-paused').length }; })()`,
  );
  h.check(
    'light: only the slimes own breathing loops (CSS, no script loop), a few per slime at most',
    loops.still >= 3 && loops.infinite <= (loops.slimes - loops.still) * 7,
    JSON.stringify(loops),
  );
}

async function oneBarPage(c, look, is, what, p, hash, ready) {
  const { h, E, bar } = c;
  await E(`location.hash = '${hash}'`);
  await h.until(ready, 8000);
  await sleep(look === 'professional' ? 2200 : 600);
  const x = await bar();
  h.check(
    `${p}, ${look}: ${what}, no bot counters`,
    is(x) && !x.counters && !/\d+ (working|idle|helpers?)/.test(x.text),
    JSON.stringify(x),
  );
  if (look !== 'professional') return;
  // A document has an "Updated" field of its own.
  if (p !== 'document')
    h.check(
      p + ': the label is said once, in the top bar, and the page repeats neither it nor a second freshness',
      (x.text.match(/Demo data/g) || []).length === 1 && x.freshInMain.length === 0 && !/Work: /.test(x.text),
      JSON.stringify([x.text, x.freshInMain]),
    );
  h.check(p + ': the bar is slim and on one line', x.height <= 72, String(x.height));
}

async function everyLeftBarPage(c) {
  const { h, E, click, noSlime, slime } = c;
  const pages = ['agents', 'memory', 'usage', 'system', 'containers', 'pr-previews'];
  const rail = await E(`[...document.querySelectorAll('.rail-link')].map((a) => a.getAttribute('href'))`);
  h.check(
    'the left bar has these pages',
    pages.every((p) => rail.includes('#/' + p)),
    JSON.stringify(rail),
  );
  const opened = [
    ['document', '#/agents/job/J-91', `!!document.querySelector('.ag-doc .dc-md')`],
    ...['memory', 'usage', 'system', 'containers', 'pr-previews'].map((p) => [p, '#/' + p, `document.body.dataset.section === '${p}'`]),
  ];
  for (const [
    look,
    is,
    what,
  ] of /** @type {[string, (x: { look: string, mark: boolean, logo: boolean, mascots: number, atLeft: boolean }) => unknown, string][]} */ ([
    ['professional', noSlime, 'the neutral mark, no slime'],
    ['slimes', slime, 'the slime at the left'],
  ])) {
    await click(look);
    await h.until(`document.documentElement.dataset.look === '${look}'`, 5000);
    for (const [p, hash, ready] of opened) {
      await oneBarPage(c, look, is, what, p, hash, ready);
    }
  }
}

async function topBarPictures(c) {
  const { h, E, canvasReady, click } = c;
  if (h.opts.out) {
    for (const theme of ['dark', 'light']) {
      await E(setAppearance(theme));
      for (const p of ['memory', 'usage', 'system']) {
        await E(`location.hash = '#/${p}'`);
        await sleep(1500);
        await h.shot(`topbar-${p}-${theme}`);
      }
      await E(`location.hash = '#/agents'`);
      await h.until(canvasReady, 8000);
      for (const [w, hh] of [
        [1280, 800],
        [1512, 982],
        [2560, 1440],
      ]) {
        await h.viewport(w, hh);
        await sleep(500);
        await E(`document.querySelector('.ag-btn[aria-label^="Fit"]').click()`);
        await sleep(700);
        await h.shot(`agents-slimes-${theme}-${w}x${hh}`);
      }
      await click('professional');
      await sleep(300);
      await h.shot(`agents-topbar-pro-${theme}-${1512}x${982}`);
      await click('slimes');
      await h.viewport(1512, 982);
    }
  }
}

async function hygiene(c) {
  const { h, srv, requests } = c;
  const foreign = requests.filter((u) => !u.startsWith(srv.base) && !u.startsWith('data:') && !u.startsWith('blob:'));
  h.check('no request to any host but the app', foreign.length === 0, JSON.stringify(foreign.slice(0, 5)));
  h.check('no console error', h.problems.length === 0, JSON.stringify(h.problems.slice(0, 5)));
}

// The values of --only that run one part of the canvas checks by itself.
const CANVAS_PARTS = [
  'canvas',
  'sharp',
  'zoom',
  'away',
  'focus',
  'broken',
  'many',
  'swap',
  'press',
  'press-kinds',
  'press-not',
  'press-left',
  'back',
  'followers',
  'no-gl',
  'empty-back',
  'sad-rest',
  'still-clip',
];

// The browser on the Professional look, at noon, with every request noted.
async function openTheBrowser(h, requests) {
  await h.browser({
    ready: false,
    onMessage: (m) => {
      if (m.method === 'Network.requestWillBeSent') requests.push(m.params.request.url);
    },
    ignoreLog: (t) => t.includes('ERR_CONNECTION_REFUSED') || t.includes('/api/stacks') || t.includes('/api/v3/memory/graph'),
  });
  await h.page('Network.enable');
  await h.page('Page.addScriptToEvaluateOnNewDocument', {
    source: `try { localStorage.removeItem('agent-monitor.agents.mode'); localStorage.setItem('agent-monitor.look', '"professional"'); localStorage.setItem('agent-monitor.slimes.system', 'false'); } catch (e) {}`,
  });
  await h.viewport(1512, 982);
  // The logo sleeps at night: the page's time zone makes it about noon whenever the check runs.
  const off = 12 - new Date().getUTCHours();
  await h.page('Emulation.setTimezoneOverride', { timezoneId: 'Etc/GMT' + (off > 0 ? '-' : '+') + Math.abs(off) });
}

Harness.main(async (h) => {
  const E = (x) => h.evaluate(x);
  const bin = h.build();
  h.bin = bin;
  const requests = [];
  const srv = await h.serve(bin, ['-example', 'studio', '-no-containers']);
  await openTheBrowser(h, requests);
  const c = { h, E, srv, requests };
  // The sweep over every design takes minutes of its own, so it runs alone (a part of it is in the
  // whole run): --only clicks-100, then
  // --only clicks-220 (or --only clicks for both, over five minutes).
  // The part alone: --only clicks-part; the click after a hop alone: --only clicks-hop.
  if (h.opts.only.startsWith('clicks')) return everyDesign(h, srv, h.opts.only === 'clicks-part');
  // The canvas alone (part of the whole run as well): --only canvas; what it does out of sight: --only away;
  // what it does right after a change of theme or a return: --only swap; presses with something happening before the release, and those that are not answered: --only press (its halves: press-kinds, press-not);
  // a press on a drawing left out: --only press-left; the followers of a slime that stands still: --only followers; a page without WebGL2: --only no-gl;
  // a clip over what stands still: --only still-clip.
  // The worker's state marks and the readable first view alone: --only cards. The whole run without the canvas,
  // the designs and the first view: --only page; with canvas, clicks-part and cards beside it, the whole run in parts.
  if (h.opts.only === 'cards') {
    return cardsAlone(c);
  }
  if (CANVAS_PARTS.includes(h.opts.only)) return canvasChecks(h, srv);
  await canvasReaders(c);

  await opensOnCanvas(c);

  await topBarReader(c);
  await professionalBar(c);

  await bothSkins(c);
  await slimesBar(c);

  await readTheSlimes(c);
  await cardBoxes(c);
  await checkWorkerWords(h);
  await checkWorkerMarks(h);
  await drawnAsSlimes(c);
  await theGear(c);
  await looksFromThePack(c);
  await coordinatorDesigns(c);
  await lookRules(c);
  await softCurves(c);

  await hoverFacts(c);

  await standingSlimes(c);
  await paintedRunsNothing(c);
  await topHalo(c);
  await eyesAndHop(c);
  await rateUnderThePointer(c);

  await panZoomAndToggle(c);
  await clickTheSlime(c);
  await boxOpensTheDocument(c);
  await besideTheSlime(c);
  await reducedMotion(c);
  await everyLeftBarPage(c);
  await topBarPictures(c);
  if (h.opts.only !== 'page') {
    await canvasChecks(h, srv);
    // Clicks that must not count, and clicks at the moments the slime changes hands.
    await everyDesign(h, srv, true);
    await checkBeside(h);
    await checkFirstView(h, srv);
    await checkLevelNames(h, srv.base);
    await checkJumpTip(h, srv.base);
  }

  await hygiene(c);
});
