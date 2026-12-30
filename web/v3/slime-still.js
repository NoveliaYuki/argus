// The still picture of a card of a crowd whose slime is not built (slime-skin.js):
// the slime itself at rest, as this page styles it. A picture takes no style of
// the page, so what the page computes for each element of the built drawing is
// written into it: the theme's outline and shadow, the orbit's colours, the
// pack's own styles. One is made of each design in each theme and painted to
// pixels once, so that many cost no more than pictures do.

/**
 * It is framed with room about the drawing's box for what reaches out of it:
 * units of the box, of 120, on every side. Half the box, so that the frame of
 * every size of picture (slime-skin.js PIC) starts and ends on whole pixels.
 */
export const ROOM = 60;
const EDGE = 120 + 2 * ROOM;

// What the page's styles can decide of how an element looks.
const PROPS = [
  'clip-path',
  'color',
  'fill',
  'fill-opacity',
  'filter',
  'isolation',
  'mask',
  'mix-blend-mode',
  'opacity',
  'paint-order',
  'stop-color',
  'stop-opacity',
  'stroke',
  'stroke-dasharray',
  'stroke-linecap',
  'stroke-linejoin',
  'stroke-opacity',
  'stroke-width',
  'vector-effect',
  'visibility',
];

// What shows nothing is left out, unless something is defined there that others use by name.
function unused(/** @type {Element} */ node, /** @type {CSSStyleDeclaration} */ style) {
  if (style.display !== 'none' && style.opacity !== '0') return false;
  if (/Gradient$|^(stop|clipPath|mask|pattern|filter|defs|marker|symbol|style)$/.test(node.localName)) return false;
  return !node.closest('defs') && !node.id && !node.querySelector('[id]');
}

function written(/** @type {CSSStyleDeclaration} */ style) {
  let css = PROPS.map((p) => p + ':' + style.getPropertyValue(p)).join(';');
  if (style.display === 'none') css += ';display:none';
  if (style.transform !== 'none') {
    css += ';transform:' + style.transform + ';transform-origin:' + style.transformOrigin + ';transform-box:' + style.transformBox;
  }
  return css;
}

/**
 * A copy of a drawing that is in the page, standing on its own: every element
 * carries what the page computed for it.
 * @param {Element} svg
 */
export function atRest(svg) {
  const copy = /** @type {Element} */ (svg.cloneNode(true));
  const dress = (/** @type {Element} */ node, /** @type {Element} */ to, inner = true) => {
    const style = getComputedStyle(node);
    if (inner && unused(node, style)) return to.remove();
    to.setAttribute('style', written(style));
    to.removeAttribute('class');
    // From the last, so that one removed leaves the places of those before it.
    for (let i = node.children.length - 1; i >= 0; i--) dress(node.children[i], to.children[i]);
  };
  dress(svg, copy, false);
  copy.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  copy.setAttribute('viewBox', [-ROOM, -ROOM, EDGE, EDGE].join(' '));
  copy.setAttribute('width', String(EDGE));
  copy.setAttribute('height', String(EDGE));
  return copy;
}

// A picture loads nothing from outside itself: the sheets of the pack's picture
// parts go into it. By address: the data: URL once fetched, till then its promise.
const sheets = /** @type {Map<string, string | Promise<string>>} */ (new Map());

const dataURL = (/** @type {Blob} */ blob) =>
  new Promise((done, fail) => {
    const reader = new FileReader();
    reader.onload = () => done(String(reader.result));
    reader.onerror = () => fail(reader.error);
    reader.readAsDataURL(blob);
  });

function sheet(/** @type {string} */ href) {
  let coming = sheets.get(href);
  if (coming) return coming;
  coming = fetch(href)
    .then((r) => (r.ok ? r.blob() : Promise.reject(new Error(href + ': ' + r.status))))
    .then(dataURL)
    .then((url) => (sheets.set(href, url), url));
  coming.catch(() => sheets.delete(href));
  sheets.set(href, coming);
  return coming;
}

// Puts a picture part's sheet into the drawing if it is there; says whether nothing is left to fetch for it.
function inlined(/** @type {Element} */ image) {
  const href = image.getAttribute('href') || '';
  if (!href || href.startsWith('data:')) return true;
  const have = sheets.get(href);
  if (typeof have !== 'string') return false;
  image.setAttribute('href', have);
  return true;
}

// A sheet that could not be fetched: it may be there another time.
class NoSheet extends Error {}

const inline = (/** @type {Element} */ image) =>
  Promise.resolve(sheet(image.getAttribute('href') || '')).then(
    (url) => image.setAttribute('href', url),
    (err) => Promise.reject(new NoSheet(String(err), { cause: err })),
  );

// The picture at `url` painted to pixels; one that loads and cannot be painted stays the drawing.
const pixels = (/** @type {string} */ url) =>
  /** @type {Promise<string>} */ (
    new Promise((done, fail) => {
      const image = new Image();
      image.onload = () => {
        try {
          const canvas = document.createElement('canvas');
          canvas.width = canvas.height = EDGE * 2;
          const context = canvas.getContext('2d');
          if (!context) throw new Error('a still could not be painted');
          context.drawImage(image, 0, 0, canvas.width, canvas.height);
          done(canvas.toDataURL());
        } catch (err) {
          console.warn(err);
          done(url);
        }
      };
      image.onerror = () => fail(new Error('a still could not be loaded'));
      image.src = url;
    })
  );

/**
 * @typedef {object} Still
 * @property {string} url the picture there is, '' while there is none to show
 * @property {Promise<void>} ready when it is painted, or known not to come
 */

// A drawing as a still: a picture at once where it lacks no sheet, and pixels once painted.
function made(/** @type {Element} */ copy) {
  const address = () => 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(copy));
  const lacking = [...copy.querySelectorAll('image')].filter((image) => !inlined(image));
  const still = /** @type {Still} */ ({ url: lacking.length ? '' : address() });
  still.ready = Promise.all(lacking.map(inline)).then(async () => {
    still.url = await pixels(still.url || address());
  });
  return still;
}

// By name; null for one that cannot be made.
const stills = /** @type {Map<string, Still | null>} */ (new Map());
// Of those, the ones that lack a sheet only: from when each is made again.
const later = /** @type {Map<string, number>} */ (new Map());
const AGAIN_MS = 5000;
// Whether there is nothing to make under that name: it is made, or not to be for now.
const kept = (/** @type {string} */ key) => stills.has(key) && !(/** @type {number} */ (later.get(key)) <= performance.now());
// The still each picture is to show: one that comes for it no longer is dropped.
const wanted = /** @type {WeakMap<HTMLImageElement, Still | null>} */ (new WeakMap());

/**
 * Has `img` show the still: at once when it shows nothing yet, else when the new
 * picture is painted, the old one staying until then. What it was to show before
 * is not for it from here on; with no still that is all.
 * @param {HTMLImageElement} img
 * @param {Still | null} still
 */
export function show(img, still) {
  wanted.set(img, still);
  if (!still) return;
  const put = () => {
    if (wanted.get(img) === still && still.url && img.getAttribute('src') !== still.url) img.src = still.url;
  };
  if (!img.hasAttribute('src')) put();
  still.ready.then(put);
}

/**
 * The still of that name, made from `portray` (the drawing at rest) when there
 * is none yet. One that cannot be made is told and is null from then on: it is
 * tried again under another name, or when the pack's styles come anew. One whose
 * sheet could not be fetched is also made again when it is asked for AGAIN_MS
 * later or after.
 * @param {string} key
 * @param {() => Element} portray
 * @returns {Still | null}
 */
export function stillOf(key, portray) {
  let still = stills.get(key);
  if (kept(key)) return /** @type {Still | null} */ (still);
  later.delete(key);
  const began = performance.now();
  try {
    const mine = (still = made(portray()));
    mine.ready = mine.ready.catch((err) => {
      console.warn(err);
      mine.url = '';
      if (stills.get(key) !== mine) return;
      stills.set(key, null);
      if (err instanceof NoSheet) later.set(key, performance.now() + AGAIN_MS);
    });
  } catch (err) {
    console.error(err);
    still = null;
  }
  stills.set(key, still);
  spent += performance.now() - began;
  nextFrame();
  return still;
}

// A still is a slime built and its styles read: what a frame has for making them
// is bounded, and whoever asks past that is asked again in the next one.
const MAKE_MS = 6;
let spent = 0;
let frameAsked = false;
const waiting = /** @type {Set<() => void>} */ (new Set());

function nextFrame() {
  if (frameAsked) return;
  frameAsked = true;
  requestAnimationFrame(() => {
    frameAsked = false;
    spent = 0;
    const turn = [...waiting];
    waiting.clear();
    for (const again of turn) again();
  });
}

/**
 * Whether the still of that name may be had now: nothing is to be made, or this
 * frame has time to make it. If not, `again` is called in the next frame.
 * @param {string} key
 * @param {() => void} again
 */
export function mayHave(key, again) {
  if (kept(key) || spent < MAKE_MS) return true;
  waiting.add(again);
  nextFrame();
  return false;
}

/** Leaves this frame to the page's own change of looks: stills are made from the next one. */
export function fromNextFrame() {
  spent = MAKE_MS;
  nextFrame();
}

let watched = false;
/**
 * Says when the theme or the pack's styles change.
 * @param {() => void} changed
 */
export function onLooks(changed) {
  if (watched) return;
  watched = true;
  new MutationObserver(changed).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  document.addEventListener('mascotstheme', changed);
  // A new pack's sheet comes after the pack.
  document.head.addEventListener(
    'load',
    (e) => {
      if (/** @type {Element} */ (e.target).id !== 'mascots-theme-css') return;
      stills.clear(); // made with the styles the page had
      changed();
    },
    true,
  );
}
