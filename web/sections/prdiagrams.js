// The diagrams of a PR description: each is drawn by the
// program's copy of mermaid inside its own sandboxed frame
// (/frames/mermaid.html, an opaque origin that can fetch nothing), created
// only when the description has a diagram and only once it comes near the
// screen; the frame answers with its height. Used by prrender.js.

import { el } from '../app/util.js';

const FRAME_SRC = '/frames/mermaid.html';
const FRAME_TIMEOUT = 20000; // a diagram that takes longer is shown as source
const FRAME_MAX_HEIGHT = 8000;

/**
 * @typedef {object} Diagram
 * @property {HTMLIFrameElement} frame
 * @property {HTMLElement} box
 * @property {string | null} code
 * @property {string} scheme
 * @property {boolean} ready
 * @property {boolean} finished
 * @property {number} timer
 * @property {() => void} send
 * @property {() => void} done
 * @property {(message: string) => void} fail
 */

/** @type {Map<unknown, Diagram>} */
const frames = new Map(); // frame window -> record

window.addEventListener('message', (e) => {
  const rec = frames.get(e.source);
  if (!rec) return;
  const m = e.data;
  if (!m || typeof m !== 'object') return;
  if (m.type === 'ready') {
    rec.ready = true;
    rec.send();
  } else if (m.type === 'size') {
    const h = Math.max(40, Math.min(FRAME_MAX_HEIGHT, Math.round(Number(m.height) || 0)));
    rec.frame.style.height = h + 'px';
    rec.done();
  } else if (m.type === 'error') {
    rec.fail(String(m.message || '').slice(0, 600));
  }
});

/** @param {Diagram} rec */
function forget(rec) {
  clearTimeout(rec.timer);
  for (const [win, r] of frames) if (r === rec || !r.frame.isConnected) frames.delete(win);
}

// The colours of the app's own tokens as #rrggbb, for the diagram frame
// (which cannot read the page's stylesheet): resolved in the page now.
const PALETTE_TOKENS = {
  bg: '--card',
  text: '--text',
  muted: '--muted',
  line: '--border-hover',
  fill: '--inset-bg',
  fillAlt: '--accent-bg',
  accentBorder: '--accent-border',
  danger: '--red',
};

function hex2(n) {
  return Math.max(0, Math.min(255, Math.round(n)))
    .toString(16)
    .padStart(2, '0');
}

function palette() {
  const probe = document.createElement('span');
  probe.style.cssText = 'position:absolute;visibility:hidden;pointer-events:none';
  document.body.append(probe);
  // A computed colour comes in whatever form its token was written
  // ("rgb(...)", "color(srgb ...)" for a color-mix), so each one is painted on
  // one pixel, over the card for a see-through one, and read back.
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const pen = /** @type {CanvasRenderingContext2D} */ (canvas.getContext('2d', { willReadFrequently: true }));
  const resolve = (/** @type {string} */ token) => {
    probe.style.color = 'var(' + token + ')';
    return getComputedStyle(probe).color;
  };
  const card = resolve(PALETTE_TOKENS.bg);
  /** @type {Record<string, string>} */
  const out = {};
  for (const [key, token] of Object.entries(PALETTE_TOKENS)) {
    pen.fillStyle = card;
    pen.fillRect(0, 0, 1, 1);
    pen.fillStyle = resolve(token);
    pen.fillRect(0, 0, 1, 1);
    const [r, g, b] = pen.getImageData(0, 0, 1, 1).data;
    out[key] = '#' + hex2(r) + hex2(g) + hex2(b);
  }
  probe.remove();
  return out;
}

/**
 * @param {HTMLElement} box
 * @param {string} scheme
 */
function startDiagram(box, scheme) {
  if (box.dataset.ghState) return;
  const src = box.querySelector('.gh-mermaid-src');
  if (!src) return;
  const code = src.textContent;
  box.dataset.ghState = 'drawing';
  const status = el('p.gh-mermaid-status', { role: 'status', text: 'Drawing the diagram…' });
  const frame = /** @type {HTMLIFrameElement} */ (
    el('iframe.gh-mermaid-frame', {
      sandbox: 'allow-scripts',
      src: FRAME_SRC,
      title: 'Diagram',
      referrerpolicy: 'no-referrer',
      loading: 'eager',
      tabindex: '-1',
    })
  );
  /** @type {Diagram} */
  const rec = {
    frame,
    box,
    code,
    scheme,
    ready: false,
    finished: false,
    timer: 0,
    send() {
      if (!rec.ready || !frame.contentWindow) return;
      clearTimeout(rec.timer);
      rec.timer = setTimeout(() => rec.fail('Drawing took too long.'), FRAME_TIMEOUT);
      frame.contentWindow.postMessage({ type: 'render', code: rec.code, scheme: rec.scheme, palette: palette() }, '*');
    },
    done() {
      clearTimeout(rec.timer);
      rec.finished = true;
      box.dataset.ghState = 'drawn';
      status.remove();
    },
    fail(message) {
      forget(rec);
      frame.remove();
      status.remove();
      box.dataset.ghState = 'error';
      const err = el(
        'div.gh-mermaid-error',
        { role: 'note' },
        el('p.gh-mermaid-error-title', { text: 'Unable to render rich display' }),
        el('p.gh-mermaid-error-text', { text: message || 'The diagram could not be drawn.' }),
      );
      box.prepend(err);
    },
  };
  box.append(status, frame);
  // The frame's window exists once it is in the document.
  frames.set(frame.contentWindow, rec);
  rec.timer = setTimeout(() => rec.fail('The diagram frame did not start.'), FRAME_TIMEOUT);
}

/**
 * Draws each box once it comes near what the reader sees; returns the
 * observer that waits for that, if one is needed. root is the element that
 * scrolls the description: the observer's margin applies to it (the
 * viewport's margin would be clipped by it).
 * @param {HTMLElement[]} boxes
 * @param {string} scheme
 * @param {Element | null} root
 */
export function drawDiagrams(boxes, scheme, root) {
  // Frames of descriptions no longer shown are forgotten.
  for (const [win, r] of frames) {
    if (!r.frame.isConnected) {
      clearTimeout(r.timer);
      frames.delete(win);
    }
  }
  if (!boxes.length) return null;
  if (typeof IntersectionObserver !== 'function') {
    for (const b of boxes) startDiagram(b, scheme);
    return null;
  }
  const io = new IntersectionObserver(
    (entries) => {
      for (const en of entries) {
        if (!en.isIntersecting) continue;
        io.unobserve(en.target);
        startDiagram(/** @type {HTMLElement} */ (en.target), scheme);
      }
    },
    { root: root || null, rootMargin: '800px 0px' },
  );
  for (const b of boxes) io.observe(b);
  return io;
}

/**
 * The diagrams of md drawn again, each in a fresh frame: their colours are
 * those of the page at the time of drawing.
 * @param {Element} md
 * @param {string} scheme
 */
export function redrawDiagrams(md, scheme) {
  const redo = [];
  for (const [, rec] of [...frames]) {
    if (!md.contains(rec.frame)) continue;
    const boxEl = rec.box;
    forget(rec);
    rec.frame.remove();
    for (const n of boxEl.querySelectorAll('.gh-mermaid-status, .gh-mermaid-error')) n.remove();
    delete boxEl.dataset.ghState;
    redo.push(boxEl);
  }
  for (const b of redo) startDiagram(b, scheme);
}
