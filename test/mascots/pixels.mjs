#!/usr/bin/env node
// Pixel comparison of the mascots and the logo with reference renders.
//
//   node test/mascots/pixels.mjs --reference DIR --map FILE [--only NAME]
//        [--parts statics,jump,logo,faces,faceparts,logojump,jump25]
//        [--theme PACK]
//        [--out DIR] [--limit N] [--chrome PATH] [--probe EXPR]
//
// DIR is a reference pack (outside this repository) with
//   static/<name>--<state>.png  one mascot on its card at rest, 4x density,
//                               the card plus 4 px on the sides and 30 px
//                               above it;
//   jump/jump-<ms>ms.png        the click reaction at <ms> after the click,
//                               the card plus 10 px on the sides and 90 px
//                               above it;
//   logo/logo--<state>.png      the logo at rest in the top bar at 4x
//                               density: the logo's slot, 76 px high, with
//                               the top bar's lower border across it;
//   transitions/face-working-to-happy-<ms>ms.png
//                               a change of face (working to happy) frozen
//                               at <ms> after it started, close up;
//   transitions/logo-jump-frame-<n>.png
//                               the page's top left corner at 2x density,
//                               frames of the logo's jump after a click,
//                               in order (their exact times are unknown);
//   transitions/jump-frames-25ms/old-<ms>.png
//                               a bot's jump every 25 ms after a real
//                               click, 3x density, a card about 164 px
//                               wide with the card above it.
// PACK is the theme pack folder whose items the references wear (default:
// the built-in default pack); it is served to the page as the program
// would, unchecked (test/mascots/pack.mjs).
// FILE is a JSON file, also kept outside the repository, that says which
// item each reference name wears and where the jump, the 25 ms jump and
// the change of face were recorded ("face" and "jump25" default to "jump"):
//   { "mascots": { "<name>": "<item>", ... }, "jump": "<name>", "jump25": "<name>", "face": "<name>" }
//
// statics, jump: the script serves this repository's web/ folder and the
// reference folder on a free 127.0.0.1 port, rebuilds the same clip (card
// colours, size and position of the mascot box) in headless Chrome at the
// same density and pose, takes a screenshot and compares it with the
// reference inside the card (the name and status text below the mascot,
// and whatever is drawn outside the card, are left out). For each image it
// prints the mean colour difference (0..255 per channel) and the share of
// pixels that differ clearly (more than 48 in some channel). For the
// statics it also compares the worn item alone: the pixels where the item
// changes the picture (in the reference or in the render, found against a
// render of the same slime without an item), with the share of them that
// differ clearly and the overlap of the two items' areas (100% = the same
// shape at the same place); a summary per reference name follows.
//
// logo: the logo in each mood, placed by the page's own style sheet in a
// top bar lined up on the bar's border, compared over the whole clip and
// for its item alone (as for the items; the app's own logo has none since
// so the references' dish is expected to differ).
//
// faces: the same change of face on our slime, frozen at the same times
// (the idle motion held at rest), drawn at the reference's size; each
// frame's body is lined up with the reference's first frame (the
// original's slime bounces while its face changes), then compared inside
// the body. It also prints how far the change has come in each frame
// (0 = the old face, 1 = the new one), estimated from the pixels in the
// same way for the reference and for ours.
//
// faceparts: every face part of every static reference against our render
// of it (rendered as for the statics, each face measured on its own body:
// from the body's lower edge and the middle of its bright span). The
// parts are found from the pixels in the same way in both pictures: the
// eyes, lids or "∩" (the largest dark blobs at eye height), the worried
// brows (dark blobs above the eyes), the mouth (dark blobs in the middle
// below them, an open mouth with its inside), the cheeks (pink blobs at
// the sides), the tear (light blue), and inside each open eye its
// highlights (bright blobs within the eye's rows, largest first) and its
// lighter bluish shade. For each state it prints the median over every
// reference name of each part's place and size (units of the 120 box), of
// ours and the reference's, and the median differences, and compares the
// face areas pixel by pixel; it marks a part OFF when its centre is more
// than 1.2 units away (0.6 CSS px on a card), its size more than 12% off,
// a highlight more than 1.2 units or 20% off, or the face area has more
// than 6% clearly different pixels. Any OFF part makes the script exit 1.
//
// logojump: the logo's jump in the top bar, rendered every 10 ms and lined
// up on the reference's logo at rest (its last frame); for each reference
// frame it prints the time of ours that matches it best and how well.
//
// jump25: the bots' jump at the times of the 25 ms frames, on a card of
// their size with the slime scaled and placed so that its body at rest
// lines up with the reference's; each frame is compared over the card and
// the space above it, and the body's floor (its lowest light row, to a
// fraction of a pixel) is measured in both pictures in the same way and
// printed as its rise in resting body widths, beside the floor path
// derived from these frames.
//
// With --out it writes the renders next to their references. With --probe
// it evaluates EXPR in the comparison page instead (its helpers load(),
// pixels() and the reference images under /ref/ are there) and prints the
// result, for measuring. It changes nothing.

import { Guard, startGroup } from '../browser/lib/harness.mjs';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { tmpdir, platform } from 'node:os';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RESERVED_PORTS } from '../browser/lib/harness.mjs';
import { packBundle } from './pack.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf('--' + name);
  return i >= 0 && args[i + 1] ? args[i + 1] : def;
};
const refDir = opt('reference', '');
const mapFile = opt('map', '');
const only = opt('only', '');
const outDir = opt('out', '');
const limit = Number(opt('limit', '0')) || 0;
const probe = opt('probe', '');
const parts = new Set(opt('parts', 'statics,jump,logo,faces,faceparts,logojump,jump25').split(','));
const pack = packBundle(opt('theme', '') || path.join(repo, 'themes', 'default'));
const chromePath = opt(
  'chrome',
  process.env.CHROME || (platform() === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : 'google-chrome'),
);

if (!refDir || !mapFile || !existsSync(refDir) || !existsSync(mapFile)) {
  console.log('mascot-pixels: needs --reference DIR and --map FILE (both outside the repository); nothing to compare.');
  process.exit(0);
}
const map = JSON.parse(readFileSync(mapFile, 'utf8'));
const STATE_MOOD = {
  working: 'working',
  sleeping: 'sleeping',
  sad: 'waiting',
  calm: 'calm',
  happy: 'happy',
  delighted: 'delighted',
  joyful: 'joyful',
};

// The reference clip, in CSS pixels (README of the pack).
const CARD = { w: 100.4, h: 116.6, box: 59.2, bx: 20.6, by: 13.3 };
// The logo as the page creates it (app/logo.js).
const LOGO = { item: 'plain', size: 54, seed: 'logo', shape: 'flat', jump: 'logo' };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const work = mkdtempSync(path.join(tmpdir(), 'mascot-pixels-'));
const guard = new Guard(work);

// A small read-only file server: web/ of the repository and the pack.

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' };
function serveFile(res, root, rel) {
  const file = path.resolve(root, '.' + path.posix.normalize('/' + rel));
  if (!file.startsWith(path.resolve(root) + path.sep) || !existsSync(file) || !statSync(file).isFile()) {
    res.writeHead(404);
    res.end();
    return;
  }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
  res.end(readFileSync(file));
}

const HARNESS = `<!doctype html><html><head><meta charset="utf-8">
<link rel="stylesheet" href="/web/slimes/engine/mascots.css">
<style>
html, body { margin: 0; overflow: hidden; }
#card { position: absolute; box-sizing: border-box; border: 1px solid; border-radius: 10px; }
#card > .mascot { position: absolute; }
</style></head><body><div id="card"></div>
<script src="/web/slimes/engine/mascot-art.js"></script>
<script src="/web/slimes/engine/mascot-pack.js"></script>
<script src="/web/slimes/engine/mascot-markup.js"></script>
<script src="/web/slimes/engine/mascot-motion.js"></script>
<script src="/web/slimes/engine/mascot-pointer.js"></script>
<script src="/web/slimes/engine/mascot-jump.js"></script>
<script src="/web/slimes/engine/mascot-click.js"></script>
<script src="/web/slimes/engine/mascot-drink.js"></script>
<script src="/web/slimes/engine/mascots.js"></script>
<script src="/harness.js"></script></body></html>`;

// The logo in a top bar built from the page's own style sheet; the bar is
// moved down so that its border can sit where the reference has it.
const LOGO_HARNESS = `<!doctype html><html><head><meta charset="utf-8">
<link rel="stylesheet" href="/web/slimes/engine/mascots.css">
<link rel="stylesheet" href="/web/app/app.css">
<style>
html, body { margin: 0; overflow: hidden; }
#shift { position: absolute; left: 0; top: 0; width: 100%; height: 100%; }
</style></head><body><div id="shift"><header class="topbar" id="topbar"><div class="brand"><span class="logo-slot" id="logo-slot"></span></div></header></div>
<script src="/web/slimes/engine/mascot-art.js"></script>
<script src="/web/slimes/engine/mascot-pack.js"></script>
<script src="/web/slimes/engine/mascot-markup.js"></script>
<script src="/web/slimes/engine/mascot-motion.js"></script>
<script src="/web/slimes/engine/mascot-pointer.js"></script>
<script src="/web/slimes/engine/mascot-jump.js"></script>
<script src="/web/slimes/engine/mascot-click.js"></script>
<script src="/web/slimes/engine/mascot-drink.js"></script>
<script src="/web/slimes/engine/mascots.js"></script>
<script src="/harness.js"></script></body></html>`;

const HARNESS_JS = `
const load = (src) => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = src; });
const pixels = (img) => { const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight; const x = c.getContext('2d'); x.drawImage(img, 0, 0); return x.getImageData(0, 0, c.width, c.height); };
// Colours of the reference: page background, card, border.
window.colours = async (url, cardX, cardY, k) => {
  const d = pixels(await load(url));
  const at = (x, y) => { const i = (Math.round(y * k) * d.width + Math.round(x * k)) * 4; return 'rgb(' + d.data[i] + ',' + d.data[i + 1] + ',' + d.data[i + 2] + ')'; };
  return { bg: at(1.5, 1.5), card: at(cardX + 8, cardY + 60), border: at(cardX + 50, cardY + 0.1) };
};
// Where the mascot box sits in a picture of a card: cards with two-line
// names hold it higher. The body rests on the floor at y 106 of the 120
// box; walk up the middle from the dark gap above the name to the body's
// lower edge.
window.boxTop = async (url, cardX, cardY, k, o) => {
  const d = pixels(await load(url));
  const u = o.box / 120, x = Math.round((cardX + o.bx + 58.8 * u) * k);
  for (let y = Math.round((cardY + 67) * k); y > (cardY + 20) * k; y--) {
    const i = (y * d.width + x) * 4;
    if ((d.data[i] + d.data[i + 1] + d.data[i + 2]) / 3 >= 120) return (y + 0.5) / k - cardY - 106 * u;
  }
  return o.by;
};
window.setup = (o) => {
  document.body.style.background = o.colours.bg;
  const card = document.getElementById('card');
  card.style.cssText = 'left:' + o.x + 'px;top:' + o.y + 'px;width:' + o.w + 'px;height:' + o.h + 'px;background:' + o.colours.card + ';border-color:' + o.colours.border;
  card.textContent = '';
  const m = Mascots.create({ item: o.item, mood: o.mood, size: o.box, seed: 'pixels', followPointer: false });
  m.style.left = (o.bx - 1) + 'px';
  m.style.top = (o.by - 1) + 'px';
  card.append(m);
  window.__m = m;
};
// The logo: the bar is shifted down by dy; returns where the slot and the
// bar's border are.
window.setupLogo = (o) => {
  document.getElementById('shift').style.transform = 'translate(' + (o.dx || 0) + 'px,' + o.dy + 'px)';
  const slot = document.getElementById('logo-slot');
  slot.textContent = '';
  const m = Mascots.create({ item: o.item, mood: o.mood, size: o.size, seed: o.seed, lean: true, shape: o.shape, jump: o.jump });
  m.classList.add('logo');
  slot.append(m);
  window.__m = m;
  const s = slot.getBoundingClientRect(), b = document.getElementById('topbar').getBoundingClientRect();
  return { slotX: s.left, slotY: s.top, border: b.bottom - 1 };
};
// The same slime without its item, in the same pose; and with it again.
window.bare = () => { Mascots.setItem(window.__m, 'none'); };
window.wear = (item) => { Mascots.setItem(window.__m, item); };
// The sideways shift (in image pixels) that best lines the slime of the
// render up with the reference's: the original's cards hold their slime a
// pixel or so left or right of the middle. Counts the clearly different
// pixels over the lower body for every shift of up to 3 CSS px. The
// pictures are shifted when compared (moving the mascot itself by a
// fraction of a pixel would snap to whole pixels in the screenshot).
window.shiftX = async (refUrl, mine, region, k) => {
  const a = pixels(await load(refUrl)), b = pixels(await load(mine));
  let best = 0, bestBad = Infinity;
  const r = Math.round(3 * k);
  for (let s = -r; s <= r; s++) {
    let bad = 0;
    for (let y = region.y0; y < region.y1; y += 2) {
      for (let x = region.x0; x < region.x1; x++) {
        const i = (y * a.width + x) * 4, j = (y * b.width + x - s) * 4;
        if (Math.max(Math.abs(a.data[i] - b.data[j]), Math.abs(a.data[i + 1] - b.data[j + 1]), Math.abs(a.data[i + 2] - b.data[j + 2])) > 48) bad++;
      }
    }
    if (bad < bestBad) { bestBad = bad; best = s; }
  }
  return best;
};
// Rest pose: every running animation paused at its own delay. (For the
// breathing, whose delay is negative, that is before its start, so the
// drawing shows its plain pose; the reference cards match that pose
// better than the first keyframe.)
window.freeze = () => {
  for (const a of document.getAnimations()) {
    if (a instanceof CSSTransition) { a.finish(); continue; }
    a.pause();
    a.currentTime = a.effect.getTiming().delay || 0;
  }
};
// The click reaction, paused at t ms.
window.react = () => { Mascots.celebrate(window.__m); window.__t0 = document.getAnimations().filter((a) => !(a instanceof CSSAnimation) && !(a instanceof CSSTransition)); };
window.seek = (t) => {
  for (const a of document.getAnimations()) {
    if (a instanceof CSSTransition) { a.finish(); continue; }
    a.pause();
    if (a instanceof CSSAnimation) a.currentTime = a.effect.getTiming().delay || 0;
    else a.currentTime = t;
  }
};
// Compares two pictures inside region, the render (and bare) moved
// sideways by shift image pixels. With bare (the render without its item)
// it also compares the item alone: the pixels where the reference or the
// render differ from the bare slime by more than 40.
window.compare = async (refUrl, mine, region, wantImage, bareUrl, shift = 0, shiftY = 0) => {
  const a = pixels(await load(refUrl)), b = pixels(await load(mine));
  const z = bareUrl ? pixels(await load(bareUrl)) : null;
  const w = Math.min(a.width, b.width), h = Math.min(a.height, b.height);
  let sum = 0, n = 0, bad = 0, itemN = 0, itemBad = 0, itemSum = 0, both = 0;
  const out = wantImage ? new ImageData(w, h) : null;
  const dist = (p, i, q, j) => Math.max(Math.abs(p.data[i] - q.data[j]), Math.abs(p.data[i + 1] - q.data[j + 1]), Math.abs(p.data[i + 2] - q.data[j + 2]));
  for (let y = Math.max(0, region.y0); y < Math.min(h, region.y1); y++) {
    for (let x = Math.max(0, region.x0); x < Math.min(w, region.x1); x++) {
      const xs = Math.min(w - 1, Math.max(0, x - shift)), ys = Math.min(h - 1, Math.max(0, y - shiftY));
      const i = (y * a.width + x) * 4, j = (ys * b.width + xs) * 4;
      const dr = Math.abs(a.data[i] - b.data[j]), dg = Math.abs(a.data[i + 1] - b.data[j + 1]), db = Math.abs(a.data[i + 2] - b.data[j + 2]);
      const m = (dr + dg + db) / 3;
      sum += m;
      n++;
      const differs = Math.max(dr, dg, db) > 48;
      if (differs) bad++;
      if (z) {
        const l = (ys * z.width + xs) * 4;
        const inRef = dist(a, i, z, l) > 40, inMine = dist(b, j, z, l) > 40;
        if (inRef || inMine) {
          itemN++;
          itemSum += m;
          if (differs) itemBad++;
          if (inRef && inMine) both++;
        }
      }
      if (out) { const o = (y * w + x) * 4; out.data[o] = Math.min(255, dr * 2); out.data[o + 1] = Math.min(255, dg * 2); out.data[o + 2] = Math.min(255, db * 2); out.data[o + 3] = 255; }
    }
  }
  let img = '';
  if (out) { const c = document.createElement('canvas'); c.width = w; c.height = h; c.getContext('2d').putImageData(out, 0, 0); img = c.toDataURL('image/png'); }
  const item = z ? { mean: itemN ? itemSum / itemN : 0, bad: itemN ? itemBad / itemN : 0, overlap: itemN ? both / itemN : 1 } : null;
  return { mean: n ? sum / n : 0, bad: n ? bad / n : 0, item, img };
};
// One slime, large, on a plain background (the change of face).
window.setupBig = (o) => {
  document.body.style.background = o.bg;
  const card = document.getElementById('card');
  card.style.cssText = 'left:0;top:0;width:0;height:0;border:0;background:none';
  card.textContent = '';
  const m = Mascots.create({ item: o.item, mood: o.mood, size: o.box, seed: 'pixels', followPointer: false });
  m.style.left = o.x + 'px';
  m.style.top = o.y + 'px';
  card.append(m);
  window.__m = m;
};
// A change of face frozen at t ms: the face transitions held at t, the
// idle motion at rest.
window.changeFace = (mood, t) => {
  Mascots.setMood(window.__m, mood);
  for (const a of document.getAnimations()) {
    a.pause();
    if (a instanceof CSSTransition) a.currentTime = t;
    else if (a instanceof CSSAnimation) a.currentTime = a.effect.getTiming().delay || 0;
  }
};
const cache = new Map();
const pixelsOf = async (url) => {
  if (url.startsWith('/ref/') && cache.has(url)) return cache.get(url);
  const d = pixels(await load(url));
  if (url.startsWith('/ref/')) cache.set(url, d);
  return d;
};
// The bright body in a picture, in image pixels: the rows and columns
// inside region that hold many near-white pixels (gold and purple items,
// hearts, sparkles and text are left out by the share).
window.bodyBox = async (url, region) => {
  const d = await pixelsOf(url);
  const rows = [], cols = [];
  for (let y = region.y0; y < region.y1; y++) {
    let n = 0;
    for (let x = region.x0; x < region.x1; x++) {
      const i = (y * d.width + x) * 4;
      if (Math.min(d.data[i], d.data[i + 1], d.data[i + 2]) > 170) { n++; cols[x] = (cols[x] || 0) + 1; }
    }
    rows[y] = n;
  }
  const mr = Math.max(0, ...rows.filter(Boolean)), mc = Math.max(0, ...cols.filter(Boolean));
  const box = { x0: -1, y0: -1, x1: -1, y1: -1 };
  for (let y = region.y0; y < region.y1; y++) if (rows[y] > mr * 0.2) { if (box.y0 < 0) box.y0 = y; box.y1 = y + 1; }
  for (let x = region.x0; x < region.x1; x++) if (cols[x] > mc * 0.2) { if (box.x0 < 0) box.x0 = x; box.x1 = x + 1; }
  return box;
};
// A picture with its box "from" stretched onto the box "to" (w x h, the
// rest filled with bg).
const warp = async (url, from, to, w, h, bg) => {
  const img = await load(url);
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const x = c.getContext('2d');
  x.fillStyle = bg;
  x.fillRect(0, 0, w, h);
  x.imageSmoothingQuality = 'high';
  x.drawImage(img, from.x0, from.y0, from.x1 - from.x0, from.y1 - from.y0, to.x0, to.y0, to.x1 - to.x0, to.y1 - to.y0);
  return x.getImageData(0, 0, w, h);
};
// How far a change has come in X, between A (before) and B (after): the
// least-squares share over the pixels inside region that clearly differ
// between A and B.
const progress = (X, A, B, region) => {
  let num = 0, den = 0;
  for (let y = region.y0; y < region.y1; y++) {
    for (let x = region.x0; x < region.x1; x++) {
      const i = (y * A.width + x) * 4;
      if (Math.max(Math.abs(B.data[i] - A.data[i]), Math.abs(B.data[i + 1] - A.data[i + 1]), Math.abs(B.data[i + 2] - A.data[i + 2])) <= 40) continue;
      for (let c = 0; c < 3; c++) {
        const d = B.data[i + c] - A.data[i + c];
        num += (X.data[i + c] - A.data[i + c]) * d;
        den += d * d;
      }
    }
  }
  return den ? num / den : 0;
};
// The change of face: every picture's body lined up on the box "to" (the
// reference's first frame), then each frame of ours compared with the
// reference's inside the body, and the progress of both.
window.compareFaces = async (refs, mine, to, w, h, bg, wantImage) => {
  const R = [], M = [];
  const all = { x0: 0, y0: 0, x1: w, y1: h };
  for (let i = 0; i < refs.length; i++) {
    R.push(await warp(refs[i], await bodyBox(refs[i], all), to, w, h, bg));
    M.push(await warp(mine[i], await bodyBox(mine[i], all), to, w, h, bg));
  }
  const inner = { x0: to.x0 + 2, y0: to.y0 + 2, x1: to.x1 - 2, y1: to.y1 - 2 };
  const last = refs.length - 1;
  const out = [];
  for (let i = 0; i < refs.length; i++) {
    const a = R[i], b = M[i];
    let sum = 0, n = 0, bad = 0;
    const img = wantImage ? new ImageData(w, h) : null;
    for (let y = inner.y0; y < inner.y1; y++) {
      for (let x = inner.x0; x < inner.x1; x++) {
        const j = (y * w + x) * 4;
        const dr = Math.abs(a.data[j] - b.data[j]), dg = Math.abs(a.data[j + 1] - b.data[j + 1]), db = Math.abs(a.data[j + 2] - b.data[j + 2]);
        sum += (dr + dg + db) / 3;
        n++;
        if (Math.max(dr, dg, db) > 48) bad++;
        if (img) { img.data[j] = Math.min(255, dr * 2); img.data[j + 1] = Math.min(255, dg * 2); img.data[j + 2] = Math.min(255, db * 2); img.data[j + 3] = 255; }
      }
    }
    let url = '';
    if (img) { const c = document.createElement('canvas'); c.width = w; c.height = h; c.getContext('2d').putImageData(img, 0, 0); url = c.toDataURL('image/png'); }
    out.push({ mean: sum / n, bad: bad / n, refProgress: progress(R[i], R[0], R[last], inner), progress: progress(M[i], M[0], M[last], inner), img: url });
  }
  return out;
};
// Mean difference and share of clearly different pixels of one picture of
// ours against several references, inside region.
window.against = async (refs, mine, region) => {
  const b = pixels(await load(mine));
  const out = [];
  for (const ref of refs) {
    const a = await pixelsOf(ref);
    let sum = 0, n = 0, bad = 0;
    for (let y = region.y0; y < region.y1; y++) {
      for (let x = region.x0; x < region.x1; x++) {
        const i = (y * a.width + x) * 4, j = (y * b.width + x) * 4;
        const dr = Math.abs(a.data[i] - b.data[j]), dg = Math.abs(a.data[i + 1] - b.data[j + 1]), db = Math.abs(a.data[i + 2] - b.data[j + 2]);
        sum += (dr + dg + db) / 3;
        n++;
        if (Math.max(dr, dg, db) > 48) bad++;
      }
    }
    out.push({ mean: sum / n, bad: bad / n });
  }
  return out;
};
// The parts of the face in a card picture (k image pixels per CSS px, the
// card at side, top; the mascot box, box CSS px wide, with its top at by
// below the card's top, so that the body rests at y 106 of the 120 box).
// The body's middle is found from the picture (the bright span of the
// lower body), so the parts are measured on the slime wherever it sits.
// Pixels are sorted into ink (eyes, lids, brows, mouth: dark), white
// (highlights: very bright inside an eye), pink (blush) and light blue
// (the tear); each class is split into connected blobs, and the blobs are
// named by where they are. Every size and place is in units of the 120
// box (x as drawn: 58.8 is the body's middle).
window.faceParts = async (url, k, side, top, by, box) => {
  const d = await pixelsOf(url);
  const u = box / 120 * k;
  const floor = (top + by + 106 * box / 120) * k;
  const W = d.width, H = d.height;
  const px = (x, y) => (Math.round(y) * W + Math.round(x)) * 4;
  // The body's middle: the bright span of rows 80..92 (below the eyes and
  // the mouth, above the blush's lower edge, the item well away).
  const mids = [];
  for (let uy = 78; uy <= 92; uy += 1) {
    const y = floor - (106 - uy) * u;
    let l = -1, r = -1;
    for (let x = Math.round(side * k); x < W - side * k; x++) {
      const i = px(x, y);
      if (Math.min(d.data[i], d.data[i + 1], d.data[i + 2]) > 165) { if (l < 0) l = x; r = x; }
    }
    if (l >= 0) mids.push((l + r + 1) / 2);
  }
  mids.sort((a, b) => a - b);
  const mid = mids[mids.length >> 1];
  const toX = (x) => 58.8 + (x + 0.5 - mid) / u, toY = (y) => 106 - (floor - y - 0.5) / u;
  // The face area: x 14..104, y 57..100 of the box (below the items).
  const x0 = Math.max(0, Math.round(mid - 44.8 * u)), x1 = Math.min(W, Math.round(mid + 45.2 * u));
  const y0 = Math.max(0, Math.round(floor - 49 * u)), y1 = Math.min(H, Math.round(floor - 6 * u));
  const w = x1 - x0, h = y1 - y0;
  const cls = new Uint8Array(w * h);
  const lum = (i) => 0.3 * d.data[i] + 0.59 * d.data[i + 1] + 0.11 * d.data[i + 2];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = px(x0 + x, y0 + y), r = d.data[i], g = d.data[i + 1], b = d.data[i + 2], L = lum(i);
      let c = 0;
      if (b - r > 50 && g - r > 25) c = 4;                                       // tear
      else if (r > 195 && r - g > 10 && r - b > 0 && L > 150) c = 3;            // blush (and a tongue)
      else if (L < 135 && !(r - g > 40 && g < 120 && r > 140)) c = 1;           // ink (eye, lid, brow, mouth)
      else if (r - g > 25 && r < 150) c = 1;                                     // the mouth's dark red inside
      cls[y * w + x] = c;
    }
  }
  // Connected blobs (8 neighbours) of one class, with their pixels.
  const seen = new Uint8Array(w * h);
  const blobs = (c) => {
    const out = [];
    for (let s = 0; s < w * h; s++) {
      if (cls[s] !== c || seen[s]) continue;
      const stack = [s];
      seen[s] = 1;
      const b = { n: 0, sx: 0, sy: 0, x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity, pts: [] };
      while (stack.length) {
        const q = stack.pop(), x = q % w, y = (q - x) / w;
        b.n++; b.sx += x; b.sy += y; b.pts.push(q);
        if (x < b.x0) b.x0 = x; if (x > b.x1) b.x1 = x; if (y < b.y0) b.y0 = y; if (y > b.y1) b.y1 = y;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx, ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
          const t = ny * w + nx;
          if (cls[t] === c && !seen[t]) { seen[t] = 1; stack.push(t); }
        }
      }
      if (b.n >= 6) out.push(b);
    }
    return out;
  };
  const part = (b) => b && ({ x: toX(x0 + b.sx / b.n), y: toY(y0 + b.sy / b.n), w: (b.x1 - b.x0 + 1) / u, h: (b.y1 - b.y0 + 1) / u, area: b.n / (u * u),
    top: toY(y0 + b.y0) , bottom: toY(y0 + b.y1 + 1), left: toX(x0 + b.x0), right: toX(x0 + b.x1 + 1) });
  const ink = blobs(1).filter((b) => b.n / (u * u) > 1.5);
  const ux = (b) => toX(x0 + b.sx / b.n), uy = (b) => toY(y0 + b.sy / b.n);
  const out = {};
  // Eyes: the largest ink blobs either side of the middle, at eye height.
  for (const [key, side] of [['eyeL', -1], ['eyeR', 1]]) {
    const c = ink.filter((b) => (ux(b) - 58.8) * side > 5 && Math.abs(ux(b) - 58.8) < 34 && uy(b) > 58 && uy(b) < 86).sort((a, b) => b.n - a.n);
    if (c[0]) { out[key] = c[0]; c[0].used = true; }
  }
  // Brows: ink above the eyes (worried faces).
  for (const [key, side] of [['browL', -1], ['browR', 1]]) {
    const eye = out[side < 0 ? 'eyeL' : 'eyeR'];
    const c = ink.filter((b) => !b.used && (ux(b) - 58.8) * side > 3 && Math.abs(ux(b) - 58.8) < 32 && uy(b) > 59 && eye && b.y1 < eye.y0 + 2 && (b.x1 - b.x0) / u > 8).sort((a, b) => b.n - a.n);
    if (c[0]) { out[key] = c[0]; c[0].used = true; }
  }
  // The mouth: every other ink blob near the middle below the eyes.
  const mouth = ink.filter((b) => !b.used && Math.abs(ux(b) - 58.8) < 14 && uy(b) > 76);
  if (mouth.length) {
    const m = { n: 0, sx: 0, sy: 0, x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
    for (const b of mouth) { m.n += b.n; m.sx += b.sx; m.sy += b.sy; m.x0 = Math.min(m.x0, b.x0); m.y0 = Math.min(m.y0, b.y0); m.x1 = Math.max(m.x1, b.x1); m.y1 = Math.max(m.y1, b.y1); }
    out.mouth = m;
  }
  // Blush: the largest pink blobs either side, away from the mouth (and
  // its tongue).
  const pink = blobs(3).filter((b) => Math.abs(ux(b) - 58.8) > 16);
  for (const [key, side] of [['blushL', -1], ['blushR', 1]]) {
    const c = pink.filter((b) => (ux(b) - 58.8) * side > 0).sort((a, b) => b.n - a.n);
    if (c[0]) out[key] = c[0];
  }
  // The tear: a small light blue drop on a cheek (a blue item is larger).
  const tear = blobs(4).filter((b) => (b.x1 - b.x0) / u < 12 && (b.y1 - b.y0) / u < 15 && Math.abs(ux(b) - 58.8) > 16 && uy(b) > 74).sort((a, b) => b.n - a.n)[0];
  if (tear && tear.n / (u * u) > 2) out.tear = tear;
  // Highlights: the bright holes in each eye (bright pixels inside its
  // box that cannot be reached from the box's edge without crossing ink),
  // largest first; the patch: the eye's lighter bluish shade (or the
  // lower part of a shaded eye); and the eye's mean colour.
  const res = {};
  for (const [key, b] of Object.entries(out)) res[key] = part(b);
  for (const key of ['eyeL', 'eyeR']) {
    const e = out[key];
    // (Closed eyes, a lid or a "∩", have no highlights.)
    if (!e || (e.y1 - e.y0 + 1) / u < 12.5) continue;
    const bx0 = e.x0 - 1, by0 = e.y0 - 1, bw = e.x1 - e.x0 + 3, bh = e.y1 - e.y0 + 3;
    const inEye = new Uint8Array(bw * bh);
    for (const q of e.pts) { const x = q % w, y = (q - x) / w; inEye[(y - by0) * bw + (x - bx0)] = 1; }
    const outside = new Uint8Array(bw * bh);
    const st = [];
    for (let x = 0; x < bw; x++) { st.push(x, (bh - 1) * bw + x); }
    for (let y = 0; y < bh; y++) { st.push(y * bw, y * bw + bw - 1); }
    while (st.length) {
      const q = st.pop();
      if (outside[q] || inEye[q]) continue;
      outside[q] = 1;
      const x = q % bw, y = (q - x) / bw;
      if (x > 0) st.push(q - 1); if (x < bw - 1) st.push(q + 1); if (y > 0) st.push(q - bw); if (y < bh - 1) st.push(q + bw);
    }
    const holeBlobs = (test) => {
      const done = new Uint8Array(bw * bh), list = [];
      for (let s0 = 0; s0 < bw * bh; s0++) {
        if (done[s0] || outside[s0] || !test(s0)) continue;
        const stack = [s0]; done[s0] = 1;
        const b = { n: 0, sx: 0, sy: 0, x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
        while (stack.length) {
          const q = stack.pop(), x = q % bw, y = (q - x) / bw;
          b.n++; b.sx += x + bx0; b.sy += y + by0;
          if (x + bx0 < b.x0) b.x0 = x + bx0; if (x + bx0 > b.x1) b.x1 = x + bx0; if (y + by0 < b.y0) b.y0 = y + by0; if (y + by0 > b.y1) b.y1 = y + by0;
          for (const t of [q - 1, q + 1, q - bw, q + bw]) if (t >= 0 && t < bw * bh && Math.abs((t % bw) - x) <= 1 && !done[t] && !outside[t] && test(t)) { done[t] = 1; stack.push(t); }
        }
        if (b.n >= 3) list.push(b);
      }
      return list.sort((a, b) => b.n - a.n);
    };
    const at = (q) => { const x = q % bw, y = (q - x) / bw; return px(x0 + bx0 + x, y0 + by0 + y); };
    // (A highlight may break the eye's outline: every bright pixel
    // between the eye's leftmost and rightmost ink of its row counts.)
    const span = new Uint8Array(bw * bh);
    for (let y = 0; y < bh; y++) {
      let l = -1, r = -1;
      for (let x = 0; x < bw; x++) if (inEye[y * bw + x]) { if (l < 0) l = x; r = x; }
      for (let x = l + 1; l >= 0 && x < r; x++) span[y * bw + x] = 1;
    }
    outside.fill(0);
    for (let q = 0; q < bw * bh; q++) if (!span[q] && !inEye[q]) outside[q] = 1;
    const hs = holeBlobs((q) => lum(at(q)) > 190);
    res[key].highlights = hs.slice(0, 2).map((b) => Object.assign(part(b), { d: 2 * Math.sqrt(b.n / Math.PI) / u }));
    const patch = holeBlobs((q) => { const i = at(q), L = lum(i); return inEye[q] && L > 52 && L < 150 && d.data[i + 2] - d.data[i] > 18; })[0];
    res[key].patch = patch && patch.n / (u * u) > 6 ? part(patch) : null;
    let sr = 0, sg = 0, sb = 0, n = 0;
    for (const q of e.pts) { const x = q % w, y = (q - x) / w, i = px(x0 + x, y0 + y); if (lum(i) > 150) continue; sr += d.data[i]; sg += d.data[i + 1]; sb += d.data[i + 2]; n++; }
    res[key].colour = [sr / n, sg / n, sb / n].map(Math.round);
  }
  for (const key of ['blushL', 'blushR']) {
    const b = out[key];
    if (!b) continue;
    let sr = 0, sg = 0, sb = 0;
    for (const q of b.pts) { const x = q % w, y = (q - x) / w, i = px(x0 + x, y0 + y); sr += d.data[i]; sg += d.data[i + 1]; sb += d.data[i + 2]; }
    res[key].colour = [sr / b.n, sg / b.n, sb / b.n].map(Math.round);
  }
  res.mid = mid / k;
  res.floor = floor / k;
  res.region = { x0, y0, x1, y1 };
  return res;
};
// The card in a picture of the 25 ms jump frames (k image pixels per CSS
// px): its left and right border columns on a row through its middle, and
// its top border row on a column inside it, in CSS px; searched below
// "from" (the card above it ends higher).
window.cardEdges = async (url, k, midY, from) => {
  const d = pixels(await load(url));
  const sum = (x, y) => { const i = (Math.round(y * k) * d.width + Math.round(x * k)) * 4; return d.data[i] + d.data[i + 1] + d.data[i + 2]; };
  const bg = sum(1, midY);
  let left = -1, right = -1, top = -1;
  for (let x = 1; x < d.width / k - 1; x += 1 / k) if (sum(x, midY) > bg + 30) { left = x; break; }
  for (let x = d.width / k - 2; x > 1; x -= 1 / k) if (sum(x, midY) > bg + 30) { right = x; break; }
  for (let y = from; y < midY; y += 1 / k) if (sum(left + 30, y) > bg + 30) { top = y; break; }
  return { left, right, top };
};
// The slime's body in a picture (image pixels), inside region: its floor
// (the lower edge of its lowest light row) and its width. A pixel's light
// is the mean of its channels (the hearts' pink and the selection ring's
// blue count as dark); a row's light is its third lightest pixel, so a
// lone bright pixel does not count. The floor is the lowest row whose
// light reaches 110 (between the dark card and the body's light outline),
// placed to a fraction of a pixel where the light falls through 110
// towards the row below. The width is taken over the rows that hold many
// near-white pixels (every channel above 140).
window.bodyFloor = async (url, region) => {
  const d = await pixelsOf(url);
  const T = 110;
  const rowLight = (y) => {
    const top = [0, 0, 0];
    for (let x = region.x0; x < region.x1; x++) {
      const i = (y * d.width + x) * 4, r = d.data[i], g = d.data[i + 1], b = d.data[i + 2];
      const v = r - g > 60 || b - r > 60 ? 0 : (r + g + b) / 3;
      if (v > top[2]) { top[2] = v; top.sort((p, q) => q - p); }
    }
    return top[2];
  };
  let low = -1;
  for (let y = region.y1 - 1; y >= region.y0; y--) {
    const a = rowLight(y);
    if (a >= T) {
      const b = y + 1 < d.height ? rowLight(y + 1) : 0;
      low = y + 0.5 + (a > b ? Math.min(1, (a - T) / (a - b)) : 0);
      break;
    }
  }
  let l = Infinity, r = -Infinity;
  for (let y = region.y0; y < region.y1; y++) {
    let n = 0, a = Infinity, b = -Infinity;
    for (let x = region.x0; x < region.x1; x++) {
      const i = (y * d.width + x) * 4;
      if (Math.min(d.data[i], d.data[i + 1], d.data[i + 2]) > 140) { n++; a = Math.min(a, x); b = Math.max(b, x); }
    }
    if (n >= 20) { l = Math.min(l, a); r = Math.max(r, b); }
  }
  return { low, width: r - l, mid: (l + r) / 2 };
};
// The row of the bar's border in a logo reference (a full-width line a
// little lighter than the background), in CSS px.
window.lineRow = async (url, k) => {
  const d = pixels(await load(url));
  const bg = d.data[0] + d.data[1] + d.data[2];
  for (let y = 0; y < d.height; y++) {
    const l = (y * d.width) * 4, r = (y * d.width + d.width - 1) * 4;
    if (d.data[l] + d.data[l + 1] + d.data[l + 2] > bg + 15 && d.data[r] + d.data[r + 1] + d.data[r + 2] > bg + 15) return y / k;
  }
  return -1;
};
`;

// What is served from memory: the harness pages, and the theme pack as the
// program serves it (--theme, else the built-in default pack: the app's
// plain logo). The engine asks for /theme/ (an absolute path), whatever
// folder it is served from, so the pack is there under both names.
function inMemory(pathname) {
  const bundle = ['application/json', JSON.stringify(pack.bundle)];
  const css = ['text/css', pack.css];
  return new Map([
    ['/harness.html', ['text/html', HARNESS]],
    ['/logo.html', ['text/html', LOGO_HARNESS]],
    ['/harness.js', ['text/javascript', HARNESS_JS]],
    ['/theme/bundle.json', bundle],
    ['/theme/theme.css', css],
    ['/web/theme/bundle.json', bundle],
    ['/web/theme/theme.css', css],
  ]).get(pathname);
}

const server = http.createServer((req, res) => {
  const url = new URL(/** @type {string} */ (req.url), 'http://127.0.0.1');
  if (req.method !== 'GET') {
    res.writeHead(405);
    res.end();
    return;
  }
  const held = inMemory(url.pathname);
  if (held) {
    res.writeHead(200, { 'Content-Type': held[0] });
    res.end(held[1]);
    return;
  }
  if (url.pathname.startsWith('/web/')) return serveFile(res, path.join(repo, 'web'), url.pathname.slice(5));
  if (url.pathname.startsWith('/ref/') && url.pathname.endsWith('.png'))
    return serveFile(res, refDir, decodeURIComponent(url.pathname.slice(5)));
  res.writeHead(404);
  res.end();
});

// A minimal DevTools protocol client

class CDP {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    ws.addEventListener('message', (e) => {
      const msg = JSON.parse(e.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      }
    });
  }
  static connect(url) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      ws.addEventListener('open', () => resolve(new CDP(ws)));
      ws.addEventListener('error', () => reject(new Error('cannot connect to ' + url)));
    });
  }
  send(method, params = {}, sessionId) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params, sessionId }));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }
}

let cdp, session, port;
const page = (method, params) => cdp.send(method, params, session);
async function evaluate(expr) {
  const r = await page('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails)
    throw new Error('page: ' + ((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text));
  return r.result.value;
}
function waitForLine(stream, re, ms) {
  return new Promise((resolve, reject) => {
    let buf = '';
    const t = setTimeout(() => reject(new Error('timed out waiting for ' + re)), ms);
    stream.on('data', (d) => {
      buf += d.toString();
      const m = re.exec(buf);
      if (m) {
        clearTimeout(t);
        resolve(m);
      }
    });
  });
}
async function open(file) {
  await page('Page.navigate', { url: `http://127.0.0.1:${port}/${file}` });
  for (let i = 0; i < 50 && !(await evaluate('!!window.Mascots && !!window.compare').catch(() => false)); i++) await sleep(100);
}
async function capture(clip) {
  const shot = await page('Page.captureScreenshot', { format: 'png', clip: Object.assign({ scale: 1 }, clip) });
  return shot.data;
}
function save(rel, mine, img) {
  if (!outDir) return;
  const base = path.join(outDir, rel.replace(/[\\/]/g, '_').replace(/\.png$/, ''));
  writeFileSync(base + '.mine.png', Buffer.from(mine, 'base64'));
  if (img) writeFileSync(base + '.diff.png', Buffer.from(img.split(',')[1], 'base64'));
}
const pct = (v) => (v * 100).toFixed(1).padStart(5) + '%';
const num = (v) => v.toFixed(1).padStart(5);
function line(name, r) {
  let s = name.padEnd(34) + ' mean ' + num(r.mean) + '   differing ' + pct(r.bad);
  if (r.item) s += '   | item: differing ' + pct(r.item.bad) + '  overlap ' + pct(r.item.overlap);
  if (r.shift != null && !r.summary) s += '   shift ' + r.shift.toFixed(2) + ' px';
  if (r.progress != null) s += '   | change: reference ' + r.refProgress.toFixed(2) + ', ours ' + r.progress.toFixed(2);
  if (r.at != null) s += '   | best match: ours at ' + r.at + ' ms';
  if (r.floor)
    s +=
      '   | floor: original ' +
      r.floor.ref.toFixed(3) +
      ', ours ' +
      r.floor.mine.toFixed(3) +
      (r.floor.table != null ? ' (path ' + r.floor.table.toFixed(3) + ')' : '');
  return s;
}

// Lines the slime up sideways with the reference's (from the lower half of the body,
// without the item), as boxTop() does upright; returns the picture without the item and the shift.
async function lineUp(rel, item, { clip, by, k, region }, still) {
  await evaluate('bare()');
  let bare = await still();
  const u = CARD.box / 120;
  const body = {
    x0: region.x0 + Math.round(4 * k),
    x1: region.x1 - Math.round(4 * k),
    y0: Math.round((clip.top + by + 66 * u) * k),
    y1: Math.round((clip.top + by + 100 * u) * k),
  };
  const shift = await evaluate(`shiftX('/ref/${rel}', ${JSON.stringify(bare)}, ${JSON.stringify(body)}, ${k})`);
  await evaluate(`wear(${JSON.stringify(item)})`);
  if (item === 'none') bare = '';
  return { bare, shift };
}

// Renders one clip like the reference image `rel` and compares the two.
async function one(rel, item, mood, clip, t) {
  const size = await evaluate(`load('/ref/${rel}').then((i) => [i.naturalWidth, i.naturalHeight])`);
  const k = size[0] / (CARD.w + 2 * clip.side);
  const vw = size[0] / k,
    vh = size[1] / k;
  await page('Emulation.setDeviceMetricsOverride', { width: Math.ceil(vw), height: Math.ceil(vh), deviceScaleFactor: k, mobile: false });
  const colours = await evaluate(`colours('/ref/${rel}', ${clip.side}, ${clip.top}, ${k})`);
  const by = t == null ? await evaluate(`boxTop('/ref/${rel}', ${clip.side}, ${clip.top}, ${k}, ${JSON.stringify(CARD)})`) : CARD.by;
  await evaluate(
    `setup(${JSON.stringify({ item, mood, colours, x: clip.side, y: clip.top, w: CARD.w, h: CARD.h, box: CARD.box, bx: CARD.bx, by })})`,
  );
  await sleep(60);
  if (t == null) await evaluate('freeze()');
  else {
    await evaluate('react()');
    await evaluate(`seek(${t})`);
  }
  await sleep(40);
  const area = { x: 0, y: 0, width: vw, height: vh };
  // Inside the card, above the name: the mascot and its item.
  const region =
    t == null
      ? {
          x0: Math.round((clip.side + 2) * k),
          x1: Math.round((clip.side + CARD.w - 2) * k),
          y0: Math.round((clip.top + 2) * k),
          y1: Math.round((clip.top + by + CARD.box + 3) * k),
        }
      : {
          x0: Math.round((clip.side + 2) * k),
          x1: Math.round((clip.side + CARD.w - 2) * k),
          y0: 0,
          y1: Math.round((clip.top + CARD.by + CARD.box + 3) * k),
        };
  const still = async () => {
    await sleep(60);
    await evaluate('freeze()');
    await sleep(40);
    return 'data:image/png;base64,' + (await capture(area));
  };
  const { bare, shift } = t == null ? await lineUp(rel, item, { clip, by, k, region }, still) : { bare: '', shift: 0 };
  const mine = t == null ? await still() : 'data:image/png;base64,' + (await capture(area));
  const r = await evaluate(
    `compare('/ref/${rel}', ${JSON.stringify(mine)}, ${JSON.stringify(region)}, ${!!outDir}, ${bare ? JSON.stringify(bare) : 'null'}, ${shift})`,
  );
  r.shift = shift / k;
  save(rel, mine.split(',')[1], r.img);
  return Object.assign(r, { mine, by, k, clip });
}

// The logo in one mood, lined up on the top bar's border.
async function logoOne(rel, mood) {
  const size = await evaluate(`load('/ref/${rel}').then((i) => [i.naturalWidth, i.naturalHeight])`);
  // The slot is 72 px wide (app.css); the clip is the slot's width.
  const k = Math.round(size[0] / 72);
  const vw = size[0] / k,
    vh = size[1] / k;
  await page('Emulation.setDeviceMetricsOverride', { width: 1000, height: Math.ceil(vh) + 80, deviceScaleFactor: k, mobile: false });
  const line = await evaluate(`lineRow('/ref/${rel}', ${k})`);
  let at = await evaluate(`setupLogo(${JSON.stringify(Object.assign({ mood, dy: 0 }, LOGO))})`);
  const dy = Math.max(0, line - at.border);
  at = await evaluate(`setupLogo(${JSON.stringify(Object.assign({ mood, dy }, LOGO))})`);
  await sleep(80);
  await evaluate('freeze()');
  await sleep(40);
  const area = { x: at.slotX, y: at.border - line, width: vw, height: vh };
  const mine = 'data:image/png;base64,' + (await capture(area));
  await evaluate('bare()');
  await sleep(60);
  await evaluate('freeze()');
  await sleep(40);
  const bare = 'data:image/png;base64,' + (await capture(area));
  const region = { x0: 0, x1: size[0], y0: 0, y1: size[1] };
  const r = await evaluate(
    `compare('/ref/${rel}', ${JSON.stringify(mine)}, ${JSON.stringify(region)}, ${!!outDir}, ${JSON.stringify(bare)})`,
  );
  save(rel, mine.split(',')[1], r.img);
  return r;
}

// faceparts: every face part of one static reference and of our render
// of it (rendered and lined up as for the statics), and the face area of
// the two pictures compared pixel by pixel (lined up on the body's
// middle). Sizes and places in units of the 120 box.
const FACE_KEYS = ['eyeL', 'eyeR', 'browL', 'browR', 'mouth', 'blushL', 'blushR', 'tear'];
// What counts as matching, for the median over every reference name of a
// state (an item can touch a face part on one card): centres within 1.2
// units (0.6 CSS px on a card), sizes within 12%, highlights within 1.2
// units and 20%, the face area at most FACE_BAD clearly different pixels.
const FACE_TOL = { at: 1.2, size: 0.12, hiAt: 1.2, hiSize: 0.2 };
const FACE_BAD = 0.06;
async function faceOne(rel, item, mood) {
  const r = await one(rel, item, mood, { side: 4, top: 30 });
  // Each face on its own body: the body's lower edge found in each picture
  // (the two bodies may rest in slightly different poses).
  const byMine = await evaluate(`boxTop(${JSON.stringify(r.mine)}, 4, 30, ${r.k}, ${JSON.stringify(CARD)})`);
  const ref = await evaluate(`faceParts('/ref/${rel}', ${r.k}, 4, 30, ${r.by}, ${CARD.box})`);
  const mine = await evaluate(`faceParts(${JSON.stringify(r.mine)}, ${r.k}, 4, 30, ${byMine}, ${CARD.box})`);
  // The face areas lined up on the two bodies (middle and lower edge).
  const shift = Math.round((ref.mid - mine.mid) * r.k),
    shiftY = Math.round((ref.floor - mine.floor) * r.k);
  const crop = await evaluate(
    `compare('/ref/${rel}', ${JSON.stringify(r.mine)}, ${JSON.stringify(ref.region)}, false, null, ${shift}, ${shiftY})`,
  );
  return { ref, mine, crop };
}
// The differences of one face: per part [dx, dy, dw (share), dh (share)],
// per highlight [dx, dy, dd (share)], and the parts one face has and the
// other has not.
function faceDelta(ref, mine) {
  const out = { parts: {}, missing: /** @type {string[]} */ ([]), extra: /** @type {string[]} */ ([]) };
  for (const key of FACE_KEYS) {
    const a = ref[key],
      b = mine[key];
    if (a && b) out.parts[key] = partDelta(a, b);
    else if (a) out.missing.push(key);
    else if (b) out.extra.push(key);
  }
  return out;
}
// The differences of one part both faces have.
function partDelta(a, b) {
  const p = { dx: b.x - a.x, dy: b.y - a.y, dw: b.w / a.w - 1, dh: b.h / a.h - 1 };
  if (a.highlights && b.highlights) {
    p.hi = a.highlights.map((h, i) => {
      const g = b.highlights[i];
      return g ? { dx: g.x - h.x, dy: g.y - h.y, dd: g.d / h.d - 1 } : null;
    });
  }
  if (a.patch || b.patch) p.patch = patchDelta(a.patch, b.patch);
  return p;
}
// The differences of the shade patch, or which face has none.
function patchDelta(a, b) {
  if (!a || !b) return { missing: !b, extra: !a };
  return { dx: b.x - a.x, dy: b.y - a.y, dw: b.w / a.w - 1, dh: b.h / a.h - 1 };
}
const median = (list) => {
  const s = list.filter((v) => v != null && !isNaN(v)).sort((a, b) => a - b);
  if (!s.length) return null;
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const f1 = (v) => (v == null ? '   - ' : (v >= 0 ? '+' : '') + v.toFixed(1)).padStart(6);
const fp = (v) => (v == null ? '   - ' : (v >= 0 ? '+' : '') + (v * 100).toFixed(0) + '%').padStart(6);
const v1 = (v) => (v == null ? '-' : v.toFixed(1));
const colourOf = (r, key) => r[key] && r[key].colour && r[key].colour.join(',');
// The reference colour and ours, each the first that any name has.
const colours = (key, list) => [list.map((r) => colourOf(r.ref, key)).find(Boolean), list.map((r) => colourOf(r.mine, key)).find(Boolean)];
// The median row of one part: where and how large, then the difference.
function partLine(key, list, ps) {
  const m = (f) => median(ps.map(f));
  const rv = (f) => median(list.filter((r) => r.ref[key]).map((r) => f(r.ref[key])));
  const ov = (f) => median(list.filter((r) => r.mine[key]).map((r) => f(r.mine[key])));
  return (
    '    ' +
    key.padEnd(7) +
    ' at ' +
    (v1(rv((p) => p.x)) + ',' + v1(rv((p) => p.y))).padEnd(11) +
    '-> ' +
    (v1(ov((p) => p.x)) + ',' + v1(ov((p) => p.y))).padEnd(11) +
    ' size ' +
    (v1(rv((p) => p.w)) + 'x' + v1(rv((p) => p.h))).padEnd(10) +
    '-> ' +
    (v1(ov((p) => p.w)) + 'x' + v1(ov((p) => p.h))).padEnd(10) +
    ' | d ' +
    f1(m((p) => p.dx)) +
    f1(m((p) => p.dy)) +
    fp(m((p) => p.dw)) +
    fp(m((p) => p.dh))
  );
}
// What is wrong with a part as a whole: absent, extra, misplaced, missized.
function partOff(key, list, ps) {
  const half = list.length / 2;
  const m = (f) => median(ps.map(f));
  const off = [];
  if (list.filter((r) => r.delta.missing.includes(key)).length > half) off.push('missing');
  if (list.filter((r) => r.delta.extra.includes(key)).length > half) off.push('extra');
  if (!ps.length) return off;
  if (Math.abs(m((p) => p.dx)) > FACE_TOL.at || Math.abs(m((p) => p.dy)) > FACE_TOL.at) off.push('place');
  if (Math.abs(m((p) => p.dw)) > FACE_TOL.size || Math.abs(m((p) => p.dh)) > FACE_TOL.size) off.push('size');
  return off;
}
// The rows of the two highlights of one eye. Adds the ones that are off.
function highlightRows(key, list, ps, off) {
  let s = '';
  for (let i = 0; i < 2; i++) {
    const hs = ps.map((p) => p.hi && p.hi[i]).filter(Boolean);
    if (!hs.length) continue;
    const name = i ? 'small' : 'big  ';
    const width = (side) =>
      median(list.map((r) => r[side][key] && r[side][key].highlights && r[side][key].highlights[i] && r[side][key].highlights[i].d));
    const r0 = width('ref');
    const o0 = width('mine');
    const hd = (f) => median(hs.map(f));
    s +=
      '\n' +
      ' '.repeat(12) +
      name +
      ' highlight ' +
      v1(r0) +
      ' -> ' +
      v1(o0) +
      ' wide | d ' +
      f1(hd((h) => h.dx)) +
      f1(hd((h) => h.dy)) +
      fp(hd((h) => h.dd));
    if (
      Math.abs(hd((h) => h.dx)) > FACE_TOL.hiAt ||
      Math.abs(hd((h) => h.dy)) > FACE_TOL.hiAt ||
      Math.abs(hd((h) => h.dd)) > FACE_TOL.hiSize
    )
      off.push(name.trim() + ' highlight');
  }
  return s;
}
// The row of the shade patch of one eye. Adds it to off if it is wrong.
function shadeRows(key, list, ps, off) {
  const pa = ps.map((p) => p.patch).filter(Boolean);
  if (!pa.length) return '';
  const rp = (f) => median(list.map((r) => r.ref[key] && r.ref[key].patch && f(r.ref[key].patch)));
  const op = (f) => median(list.map((r) => r.mine[key] && r.mine[key].patch && f(r.mine[key].patch)));
  const s =
    '\n' +
    ' '.repeat(12) +
    'shade at ' +
    v1(rp((p) => p.x)) +
    ',' +
    v1(rp((p) => p.y)) +
    ' -> ' +
    v1(op((p) => p.x)) +
    ',' +
    v1(op((p) => p.y)) +
    ' size ' +
    v1(rp((p) => p.w)) +
    'x' +
    v1(rp((p) => p.h)) +
    ' -> ' +
    v1(op((p) => p.w)) +
    'x' +
    v1(op((p) => p.h));
  const wrong = shadeOff(pa, list.length / 2);
  if (wrong) off.push(wrong);
  return s;
}
// What is wrong with the shade patches, if anything.
function shadeOff(pa, half) {
  if (pa.filter((p) => p.missing).length > half) return 'shade missing';
  if (pa.filter((p) => p.extra).length > half) return 'shade extra';
  const both = pa.filter((p) => p.missing == null);
  if (!both.length) return '';
  const pm = (f) => Math.abs(median(both.map(f)));
  const moved = pm((p) => p.dx) > 2 * FACE_TOL.at || pm((p) => p.dy) > 2 * FACE_TOL.at;
  return moved || pm((p) => p.dw) > 2 * FACE_TOL.size || pm((p) => p.dh) > 2 * FACE_TOL.size ? 'shade' : '';
}
const EYES = new Set(['eyeL', 'eyeR']);
const COLOURED = new Set(['blushL', 'blushR', 'mouth']);
// What follows the median row of a part: for an eye its highlights and
// shade, for an eye, a blush or the mouth its colour.
function partDetail(key, list, ps, off) {
  const eye = EYES.has(key);
  if (!eye && !COLOURED.has(key)) return '';
  const [ref, mine] = colours(key, list);
  const shown = '   (colour ' + (ref || '-') + ' -> ' + (mine || '-') + ')';
  if (eye) return highlightRows(key, list, ps, off) + shadeRows(key, list, ps, off) + shown;
  return ref || mine ? shown : '';
}
// Prints the rows of one part of one state. Returns what is off, or "".
function reportPart(key, list) {
  if (!list.some((r) => r.ref[key] || r.mine[key])) return '';
  const ps = list.map((r) => r.delta.parts[key]).filter(Boolean);
  let s = partLine(key, list, ps);
  const off = partOff(key, list, ps);
  s += partDetail(key, list, ps, off);
  if (off.length) s += '   OFF: ' + off.join(', ');
  console.log(s);
  return off.length ? key + ' ' + off.join('/') : '';
}
// Prints how much the face areas of one state differ. Returns whether
// that is within FACE_BAD.
function reportArea(list) {
  const crop = median(list.map((r) => r.crop.bad));
  const cropMean = median(list.map((r) => r.crop.mean));
  const cropOK = crop <= FACE_BAD;
  console.log(
    '    face area: mean ' +
      cropMean.toFixed(1) +
      ', differing ' +
      (crop * 100).toFixed(1) +
      '% (at most ' +
      (FACE_BAD * 100).toFixed(0) +
      '%)' +
      (cropOK ? '' : '   OFF'),
  );
  return cropOK;
}
// Prints, per state, the median reference and own value of every part and
// the median differences, and says which parts are off. Returns the
// number of failures.
function faceReport(results) {
  const byState = new Map();
  for (const r of results) {
    if (!byState.has(r.state)) byState.set(r.state, []);
    byState.get(r.state).push(r);
  }
  let fails = 0;
  console.log(
    '\nface parts (units of the 120 box; median over ' +
      (results.length / Math.max(1, byState.size)).toFixed(0) +
      ' names per state; reference -> ours, then ours minus the reference)',
  );
  for (const [state, list] of byState) {
    console.log('  ' + state + ':');
    const bad = FACE_KEYS.map((key) => reportPart(key, list)).filter(Boolean);
    if (!reportArea(list)) bad.push('face area');
    console.log('    ' + (bad.length ? 'FAIL ' + bad.join('; ') : 'ok'));
    fails += bad.length ? 1 : 0;
  }
  return fails;
}

// The change of face (working to happy), frozen at the reference's times.
async function faces(item) {
  const dir = path.join(refDir, 'transitions');
  const files = readdirSync(dir)
    .filter((f) => /^face-working-to-happy-\d+ms\.png$/.test(f))
    .sort(
      (a, b) =>
        Number(/** @type {RegExpMatchArray} */ (a.match(/(\d+)ms/))[1]) - Number(/** @type {RegExpMatchArray} */ (b.match(/(\d+)ms/))[1]),
    );
  if (!files.length) return [];
  const refs = files.map((f) => '/ref/transitions/' + f);
  const size = await evaluate(`load(${JSON.stringify(refs[0])}).then((i) => [i.naturalWidth, i.naturalHeight])`);
  const [w, h] = size;
  await page('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
  const bg = (await evaluate(`colours(${JSON.stringify(refs[0])}, 1, 1, 1)`)).bg;
  const to = await evaluate(`bodyBox(${JSON.stringify(refs[0])}, { x0: 0, y0: 0, x1: ${w}, y1: ${h} })`);
  // Our body spans 98.8 of the 120 box, from x 9.4, resting at y 106.
  const box = ((to.x1 - to.x0) * 120) / 98.8;
  const at = { x: to.x0 - (9.4 * box) / 120, y: to.y1 - (106 * box) / 120 };
  const mine = [];
  for (const f of files) {
    const t = Number(/** @type {RegExpMatchArray} */ (f.match(/(\d+)ms/))[1]);
    await evaluate(`setupBig(${JSON.stringify({ item, mood: 'working', bg, box, x: at.x, y: at.y })})`);
    await sleep(60);
    await evaluate('freeze()');
    await evaluate(`changeFace('happy', ${t})`);
    await sleep(40);
    mine.push('data:image/png;base64,' + (await capture({ x: 0, y: 0, width: w, height: h })));
  }
  const res = await evaluate(
    `compareFaces(${JSON.stringify(refs)}, ${JSON.stringify(mine)}, ${JSON.stringify(to)}, ${w}, ${h}, ${JSON.stringify(bg)}, ${!!outDir})`,
  );
  return files.map((f, i) => {
    save('transitions/' + f, mine[i].split(',')[1], res[i].img);
    return ['face ' + /** @type {RegExpMatchArray} */ (f.match(/(\d+)ms/))[1].replace(/^0+(?=\d)/, '') + ' ms', res[i], 'faces'];
  });
}

// The logo's jump: ours every 10 ms against each reference frame.
async function logoJump() {
  const dir = path.join(refDir, 'transitions');
  const files = readdirSync(dir)
    .filter((f) => /^logo-jump-frame-\d+\.png$/.test(f))
    .sort(
      (a, b) =>
        Number(/** @type {RegExpMatchArray} */ (a.match(/(\d+)\.png/))[1]) -
        Number(/** @type {RegExpMatchArray} */ (b.match(/(\d+)\.png/))[1]),
    );
  if (!files.length) return [];
  const refs = files.map((f) => '/ref/transitions/' + f);
  const size = await evaluate(`load(${JSON.stringify(refs[0])}).then((i) => [i.naturalWidth, i.naturalHeight])`);
  const k = 2,
    vw = size[0] / k,
    vh = size[1] / k;
  await page('Emulation.setDeviceMetricsOverride', { width: vw, height: vh, deviceScaleFactor: k, mobile: false });
  // The logo and what floats over it; the rail's edge and the name are left out.
  const region = { x0: 50 * k, x1: 118 * k, y0: 0, y1: 58 * k };
  const area = { x: 0, y: 0, width: vw, height: vh };
  const shot = async () => 'data:image/png;base64,' + (await capture(area));
  // Line our logo at rest up with the reference's last frame (at rest).
  let o = Object.assign({ mood: 'working', dx: 0, dy: 0 }, LOGO);
  await evaluate(`setupLogo(${JSON.stringify(o)})`);
  await sleep(80);
  await evaluate('freeze()');
  const rest = await evaluate(`bodyBox(${JSON.stringify(await shot())}, ${JSON.stringify(region)})`);
  const ref = await evaluate(`bodyBox(${JSON.stringify(refs[refs.length - 1])}, ${JSON.stringify(region)})`);
  o = Object.assign(o, { dx: (ref.x0 + ref.x1 - (rest.x0 + rest.x1)) / 2 / k, dy: (ref.y1 - rest.y1) / k });
  const best = refs.map(() => ({ t: -1, mean: Infinity, bad: 1 }));
  const shots = new Map();
  for (let t = 0; t <= 1100; t += 10) {
    await evaluate(`setupLogo(${JSON.stringify(o)})`);
    await sleep(30);
    await evaluate('react()');
    await evaluate(`seek(${t})`);
    await sleep(20);
    const mine = await shot();
    save('transitions/logo-jump-' + String(t).padStart(4, '0') + 'ms.png', mine.split(',')[1], '');
    const res = await evaluate(`against(${JSON.stringify(refs)}, ${JSON.stringify(mine)}, ${JSON.stringify(region)})`);
    res.forEach((r, i) => {
      if (r.mean < best[i].mean) {
        best[i] = Object.assign({ t }, r);
        shots.set(i, mine);
      }
    });
  }
  return files.map((f, i) => {
    if (shots.has(i)) save('transitions/' + f, shots.get(i).split(',')[1], '');
    return [
      'logo jump frame ' + /** @type {RegExpMatchArray} */ (f.match(/(\d+)\.png/))[1],
      Object.assign(best[i], { at: best[i].t }),
      'logojump',
    ];
  });
}

// The jump every 25 ms after a real click on the original
// (transitions/jump-frames-25ms/old-<ms>.png, 3x density, a card about
// 164 px wide): ours at the same times on a card of the same size and
// colours, the slime scaled so that its body is as wide as the
// reference's at rest and placed so that both bodies rest on the same
// floor at the same middle. Each frame is compared over the card and the
// space above it, and the body's floor (its lowest light row, to a
// fraction of a pixel, bodyFloor) is measured in both pictures in the same
// way, as its rise above the resting floor in resting body widths, beside
// the floor path that mascot-jump.js follows (FLOOR_PATH there: these
// measurements of the original's frames, its settling made
// non-increasing).
const FLOOR_PATH = [
  0, -0.012, -0.026, -0.038, -0.049, -0.061, -0.039, 0.031, 0.14, 0.258, 0.352, 0.403, 0.414, 0.429, 0.465, 0.511, 0.517, 0.522, 0.526,
  0.498, 0.414, 0.283, 0.132, 0.018, -0.03, -0.026, -0.006, 0.027, 0.051, 0.06, 0.063, 0.057, 0.041, 0.022, 0.013, 0.013, 0.013, 0.013,
  0.013, 0.013, 0.012, 0.009, 0.007, 0.003, 0,
];
// Our slime at rest: scaled and moved until its body lines up with the reference's.
async function fitAtRest(start, { card, k, look, ref0 }, shot) {
  let o = start;
  for (let i = 0; i < 3; i++) {
    await evaluate(`setup(${JSON.stringify(o)})`);
    await sleep(60);
    await evaluate('freeze()');
    await sleep(40);
    const b = await evaluate(`bodyFloor(${JSON.stringify(await shot())}, ${JSON.stringify(look)})`);
    // (setup() puts the box at bx - 1, by - 1 inside the card.)
    const s = ref0.width / b.width,
      left = card.x + o.bx - 1,
      top = card.y + o.by - 1;
    o = Object.assign(o, {
      box: o.box * s,
      bx: ref0.mid / k - (b.mid / k - left) * s - card.x + 1,
      by: ref0.low / k - (b.low / k - top) * s - card.y + 1,
    });
  }
  return o;
}

// Each frame of the jump beside the reference's: the picture and the body's floor.
async function jumpFrames({ files, refs, o, region, look, ref0 }, shot) {
  const rows = [];
  /** @type {{ low: number, width: number } | null} */
  let rest = null;
  for (let i = 0; i < files.length; i++) {
    const t = Number(/** @type {RegExpMatchArray} */ (files[i].match(/(\d+)\.png/))[1]);
    await evaluate(`setup(${JSON.stringify(o)})`);
    await sleep(40);
    await evaluate('react()');
    await evaluate(`seek(${t})`);
    await sleep(20);
    const mine = await shot();
    if (!rest) {
      await evaluate('seek(5000)');
      await sleep(20);
      rest = await evaluate(`bodyFloor(${JSON.stringify(await shot())}, ${JSON.stringify(look)})`);
    }
    const r = await evaluate(`compare(${JSON.stringify(refs[i])}, ${JSON.stringify(mine)}, ${JSON.stringify(region)}, ${!!outDir})`);
    const a = await evaluate(`bodyFloor(${JSON.stringify(refs[i])}, ${JSON.stringify(look)})`);
    const b = await evaluate(`bodyFloor(${JSON.stringify(mine)}, ${JSON.stringify(look)})`);
    const settled = /** @type {{ low: number, width: number }} */ (rest);
    r.floor = { ref: (ref0.low - a.low) / ref0.width, mine: (settled.low - b.low) / settled.width, table: FLOOR_PATH[t / 25] };
    save('transitions/jump25-' + files[i], mine.split(',')[1], r.img);
    rows.push(['jump25 ' + String(t).padStart(4) + ' ms', r, 'jump25']);
  }
  return rows;
}

async function jump25(item) {
  const dir = path.join(refDir, 'transitions', 'jump-frames-25ms');
  if (!existsSync(dir)) return [];
  const files = readdirSync(dir)
    .filter((f) => /^old-\d+\.png$/.test(f))
    .sort();
  if (!files.length) return [];
  const refs = files.map((f) => '/ref/transitions/jump-frames-25ms/' + f);
  const size = await evaluate(`load(${JSON.stringify(refs[0])}).then((i) => [i.naturalWidth, i.naturalHeight])`);
  const k = 3,
    vw = size[0] / k,
    vh = size[1] / k;
  await page('Emulation.setDeviceMetricsOverride', { width: Math.ceil(vw), height: Math.ceil(vh), deviceScaleFactor: k, mobile: false });
  const area = { x: 0, y: 0, width: vw, height: vh };
  const shot = async () => 'data:image/png;base64,' + (await capture(area));
  const edge = await evaluate(`cardEdges(${JSON.stringify(refs[0])}, ${k}, ${vh - 30}, 40)`);
  const card = { x: edge.left, y: edge.top, w: edge.right - edge.left + 1 / k, h: vh - edge.top + 40 };
  const colours = await evaluate(`colours(${JSON.stringify(refs[0])}, ${card.x}, ${card.y}, ${k})`);
  // Where to look for the body: inside the card's columns, from the top
  // of the picture down to a little below the resting floor (above the
  // name).
  const cols = { x0: Math.round((card.x + 4) * k), x1: Math.round((card.x + card.w - 4) * k) };
  const ref0 = await evaluate(
    `bodyFloor(${JSON.stringify(refs[0])}, ${JSON.stringify(Object.assign({ y0: 0, y1: Math.round((card.y + 120) * k) }, cols))})`,
  );
  const look = Object.assign({ y0: 0, y1: Math.round(ref0.low + 12 * k) }, cols);
  const start = { item, mood: 'sleeping', colours, x: card.x, y: card.y, w: card.w, h: card.h, box: 96.7, bx: (card.w - 96.7) / 2, by: 20 };
  const o = await fitAtRest(start, { card, k, look, ref0 }, shot);
  const region = Object.assign(
    { y0: 0, y1: Math.round((card.y + (ref0.low / k - card.y) + 8) * k) },
    { x0: Math.round((card.x + 2) * k), x1: Math.round((card.x + card.w - 2) * k) },
  );
  const rows = await jumpFrames({ files, refs, o, region, look, ref0 }, shot);
  const worst = rows.reduce(
    (w, [name, r]) => (Math.abs(r.floor.mine - r.floor.ref) > w.d ? { name, d: Math.abs(r.floor.mine - r.floor.ref) } : w),
    { name: '', d: 0 },
  );
  console.log(
    `jump25: our box ${o.box.toFixed(1)} px on a ${card.w.toFixed(1)} px card; the body's floor (pixels, in body widths) differs from the original's by at most ${worst.d.toFixed(3)} (${worst.name.trim()})`,
  );
  return rows;
}

async function run() {
  if (outDir) mkdirSync(outDir, { recursive: true });
  await startBrowser();
  if (probe) {
    console.log(JSON.stringify(await evaluate(probe)));
    return;
  }
  const rows = [];
  if (parts.has('statics')) await staticRows(rows);
  const faceFails = parts.has('faceparts') ? await faceParts() : 0;
  await movingRows(rows);
  await logoRows(rows);
  await jump25Rows(rows);
  reportRows(rows);
  reportNames(rows);
  return faceFails;
}
// Serves the harness pages and opens the first of them in a new Chrome.
async function startBrowser() {
  await /** @type {Promise<void>} */ (new Promise((r) => server.listen(0, '127.0.0.1', r)));
  port = /** @type {import('node:net').AddressInfo} */ (server.address()).port;
  if (RESERVED_PORTS.has(port)) throw new Error('refusing a reserved port ' + port);
  const chrome = startGroup(
    chromePath,
    [
      '--headless=new',
      '--remote-debugging-port=0',
      '--remote-debugging-address=127.0.0.1',
      '--user-data-dir=' + path.join(work, 'chrome'),
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--disable-background-networking',
      '--disable-sync',
      '--disable-component-update',
      '--mute-audio',
      '--hide-scrollbars',
      '--no-pings',
      '--force-color-profile=srgb',
      'about:blank',
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] },
    guard,
  );
  const dm = await waitForLine(chrome.stderr, /DevTools listening on (ws:\/\/\S+)/, 20000);
  cdp = await CDP.connect(dm[1]);
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  ({ sessionId: session } = await cdp.send('Target.attachToTarget', { targetId, flatten: true }));
  await page('Runtime.enable');
  await open('harness.html');
}
// The reference names and states of the statics that are to be compared.
function staticFiles() {
  return readdirSync(path.join(refDir, 'static'))
    .filter((f) => /--[a-z]+\.png$/.test(f))
    .sort()
    .map((f) => {
      const [name, state] = f.replace(/\.png$/, '').split('--');
      return { f, name, state };
    })
    .filter(({ name, state }) => map.mascots[name] && STATE_MOOD[state] && (!only || name === only));
}
// One row for each static reference.
async function staticRows(rows) {
  for (const { f, name, state } of staticFiles()) {
    const r = await one('static/' + f, map.mascots[name], STATE_MOOD[state], { side: 4, top: 30 });
    rows.push([name + ' ' + state, r, name]);
    if (limit && rows.length >= limit) break;
  }
}
// Compares the faces of the statics part by part. Returns the number of
// states that are off.
async function faceParts() {
  const results = [];
  for (const { f, name, state } of staticFiles()) {
    const r = await faceOne('static/' + f, map.mascots[name], STATE_MOOD[state]);
    r.name = name;
    r.state = state;
    r.delta = faceDelta(r.ref, r.mine);
    results.push(r);
    if (limit && results.length >= limit) break;
  }
  if (outDir)
    writeFileSync(
      path.join(outDir, 'faceparts.json'),
      JSON.stringify(
        results.map((r) => ({ name: r.name, state: r.state, ref: r.ref, mine: r.mine, crop: { mean: r.crop.mean, bad: r.crop.bad } })),
        null,
        1,
      ),
    );
  const fails = faceReport(results);
  console.log('face parts: ' + (fails ? fails + ' state(s) off' : 'every state matches'));
  return fails;
}
// Whether the reference mascot of that name is to be compared in motion.
const wanted = (name) => Boolean(name && map.mascots[name]) && (!only || only === name);
// The reference frames of the jump.
async function jumpRows(rows) {
  const jumpDir = path.join(refDir, 'jump');
  if (!parts.has('jump') || !wanted(map.jump) || !existsSync(jumpDir)) return;
  for (const f of readdirSync(jumpDir)
    .filter((x) => /^jump-\d+ms\.png$/.test(x))
    .sort()) {
    const t = Number(/** @type {RegExpMatchArray} */ (f.match(/(\d+)ms/))[1]);
    const r = await one('jump/' + f, map.mascots[map.jump], 'sleeping', { side: 10, top: 90 }, t);
    rows.push(['jump ' + t + ' ms', r, 'jump']);
  }
}
// The jump and the changes of face.
async function movingRows(rows) {
  await jumpRows(rows);
  const transDir = path.join(refDir, 'transitions');
  const faceName = map.face || map.jump;
  if (parts.has('faces') && faceName && map.mascots[faceName] && existsSync(transDir) && (!only || only === 'faces')) {
    rows.push(...(await faces(map.mascots[faceName])));
  }
}
// The logo at rest and in its jump.
async function logoRows(rows) {
  if (only && only !== 'logo') return;
  const logoDir = path.join(refDir, 'logo');
  if (parts.has('logo') && existsSync(logoDir)) {
    await open('logo.html');
    for (const f of readdirSync(logoDir)
      .filter((x) => /^logo--[a-z]+\.png$/.test(x))
      .sort()) {
      const state = /** @type {RegExpMatchArray} */ (f.match(/--([a-z]+)/))[1];
      if (!STATE_MOOD[state]) continue;
      const r = await logoOne('logo/' + f, STATE_MOOD[state]);
      rows.push(['logo ' + state, r, 'logo']);
    }
  }
  if (parts.has('logojump') && existsSync(path.join(refDir, 'transitions'))) {
    await open('logo.html');
    rows.push(...(await logoJump()));
  }
}
// The jump at 25 frames a second.
async function jump25Rows(rows) {
  const j25 = map.jump25 || map.jump;
  if (parts.has('jump25') && wanted(j25) && existsSync(path.join(refDir, 'transitions'))) {
    await open('harness.html');
    rows.push(...(await jump25(map.mascots[j25])));
  }
}
// Prints every picture's figures and their means.
function reportRows(rows) {
  let sum = 0,
    bad = 0;
  for (const [name, r] of rows) {
    sum += r.mean;
    bad += r.bad;
    console.log(line(name, r));
  }
  if (rows.length)
    console.log(
      '\n' +
        rows.length +
        ' images: mean ' +
        (sum / rows.length).toFixed(2) +
        ', differing ' +
        ((bad / rows.length) * 100).toFixed(2) +
        '%',
    );
}
// Prints the figures averaged per reference name, when there are several.
function reportNames(rows) {
  // All the moods of a name together: the whole picture and the item.
  const groups = new Map();
  for (const [, r, g] of rows) {
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(r);
  }
  if (groups.size > 1) {
    // The shift is how far the reference's slime sits right (+) or left
    // (-) of the render's in its card, in CSS px (the pictures were lined
    // up by it before comparing).
    console.log('\nper name, averaged over its pictures:');
    for (const [g, list] of groups) {
      const avg = (f) => list.reduce((s, r) => s + f(r), 0) / list.length;
      const items = list.filter((r) => r.item);
      const it = items.length
        ? {
            bad: items.reduce((s, r) => s + r.item.bad, 0) / items.length,
            overlap: items.reduce((s, r) => s + r.item.overlap, 0) / items.length,
          }
        : null;
      const shifted = list.filter((r) => r.shift != null);
      const shift = shifted.length ? '   shift ' + (shifted.reduce((s, r) => s + r.shift, 0) / shifted.length).toFixed(2) + ' px' : '';
      console.log(
        line(g + ' (' + list.length + ')', { mean: avg((r) => r.mean), bad: avg((r) => r.bad), item: it, summary: true }) + shift,
      );
    }
  }
}

let code = 0;
try {
  if (await run()) code = 1;
} catch (err) {
  console.error('error: ' + ((err && err.stack) || err));
  code = 2;
} finally {
  try {
    if (cdp) await Promise.race([cdp.send('Browser.close'), sleep(2000)]);
  } catch {
    /* closing anyway */
  }
  server.close();
  await guard.close();
}
process.exit(code);
