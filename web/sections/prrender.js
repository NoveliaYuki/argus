// The GitHub rendering of the PR previews.
//
// The server renders a description twice: with the plain safe renderer
// (bodyHtml) and in the GitHub mode (bodyGithub: GitHub's HTML allowlist,
// alerts, footnotes, emoji, highlighted code, and math and diagrams as
// marked-up source). This module shows the GitHub version:
//
//   - the HTML is parsed in an inert document and copied through an
//     allowlist (GitHub's elements, a short list of attributes, this app's
//     own class names, ids only with the "user-content-" prefix, links only
//     to http, https, mailto and "#" anchors);
//   - icons (heading anchors, alerts, copy buttons) are this app's own SVG;
//   - math is drawn with the program's copy of KaTeX, loaded only when the
//     description has math (vendor/katex);
//   - each diagram is drawn in its own sandboxed frame (prdiagrams.js);
//   - "#anchor" links scroll inside the description and never change the
//     page's address (which holds the route).
//
// Nothing here fetches anything from the network: the page's own policy
// allows only the app itself, and images are placeholders from the server.

import { el } from '../app/util.js';
import { drawDiagrams, redrawDiagrams } from './prdiagrams.js';

const KATEX_JS = 'vendor/katex/katex.min.js';
const KATEX_CSS = 'vendor/katex/katex.min.css';
const MAX_MATH = 2000;

const ICON_PATHS = {
  link: 'M6.6 9.4a2.6 2.6 0 0 0 3.7 0l2.4-2.4a2.6 2.6 0 0 0-3.7-3.7L8.3 4M9.4 6.6a2.6 2.6 0 0 0-3.7 0L3.3 9a2.6 2.6 0 0 0 3.7 3.7l.7-.7',
  note: 'M8 1.75a6.25 6.25 0 1 0 0 12.5 6.25 6.25 0 0 0 0-12.5zM8 7.25v4M8 4.9v.1',
  tip: 'M8 1.75a4.25 4.25 0 0 0-2.6 7.6c.4.3.6.8.6 1.3v.6h4v-.6c0-.5.2-1 .6-1.3A4.25 4.25 0 0 0 8 1.75zM6.25 13.25h3.5M6.9 14.75h2.2',
  important:
    'M2.75 2.25h10.5c.55 0 1 .45 1 1v7c0 .55-.45 1-1 1H7.6l-3.1 2.6v-2.6H2.75c-.55 0-1-.45-1-1v-7c0-.55.45-1 1-1zM8 4.6v3.1M8 9.4v.1',
  warning: 'M7.13 2.2a1 1 0 0 1 1.74 0l5.8 10.3a1 1 0 0 1-.87 1.5H2.2a1 1 0 0 1-.87-1.5zM8 6v3.4M8 11.4v.1',
  caution: 'M5.3 1.75h5.4l3.55 3.55v5.4l-3.55 3.55H5.3L1.75 10.7V5.3zM8 4.9v3.6M8 10.9v.1',
  copy: 'M5.75 5.75h7.5v7.5h-7.5zM3.25 10.25h-.5v-7.5h7.5v.5',
  check: 'M3 8.5l3.2 3.2L13 4.8',
};

function icon(name, size) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('width', String(size || 16));
  svg.setAttribute('height', String(size || 16));
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  svg.setAttribute('class', 'gh-svg gh-svg-' + name);
  const p = document.createElementNS(ns, 'path');
  p.setAttribute('d', ICON_PATHS[name] || '');
  p.setAttribute('fill', 'none');
  p.setAttribute('stroke', 'currentColor');
  p.setAttribute('stroke-width', '1.5');
  p.setAttribute('stroke-linecap', 'round');
  p.setAttribute('stroke-linejoin', 'round');
  svg.append(p);
  return svg;
}

const TAGS = new Set([
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'BR',
  'B',
  'I',
  'STRONG',
  'EM',
  'A',
  'PRE',
  'CODE',
  'TT',
  'DIV',
  'INS',
  'DEL',
  'SUP',
  'SUB',
  'P',
  'OL',
  'UL',
  'TABLE',
  'THEAD',
  'TBODY',
  'TFOOT',
  'BLOCKQUOTE',
  'DL',
  'DT',
  'DD',
  'KBD',
  'Q',
  'SAMP',
  'VAR',
  'HR',
  'RUBY',
  'RT',
  'RP',
  'LI',
  'TR',
  'TD',
  'TH',
  'S',
  'STRIKE',
  'SUMMARY',
  'DETAILS',
  'CAPTION',
  'FIGURE',
  'FIGCAPTION',
  'ABBR',
  'BDO',
  'CITE',
  'DFN',
  'MARK',
  'SMALL',
  'SPAN',
  'TIME',
  'WBR',
  'SECTION',
  'INPUT',
]);
// Elements removed together with their content.
const DROP = new Set([
  'SCRIPT',
  'STYLE',
  'TEMPLATE',
  'IFRAME',
  'OBJECT',
  'EMBED',
  'SVG',
  'MATH',
  'NOSCRIPT',
  'TEXTAREA',
  'SELECT',
  'FORM',
  'BUTTON',
  'AUDIO',
  'VIDEO',
  'CANVAS',
  'TITLE',
  'XMP',
  'NOEMBED',
  'NOFRAMES',
]);
const ATTRS = new Set([
  'abbr',
  'align',
  'aria-label',
  'aria-hidden',
  'axis',
  'border',
  'cellpadding',
  'cellspacing',
  'char',
  'charoff',
  'clear',
  'color',
  'cols',
  'colspan',
  'compact',
  'datetime',
  'dir',
  'headers',
  'height',
  'hspace',
  'lang',
  'noshade',
  'nowrap',
  'open',
  'reversed',
  'rows',
  'rowspan',
  'rules',
  'scope',
  'span',
  'start',
  'summary',
  'title',
  'type',
  'valign',
  'value',
  'vspace',
  'width',
  'itemprop',
]);
const CLASS_RE =
  /^(?:gh-[a-z0-9-]+|pl-[a-z0-9]+|markdown-alert(?:-(?:note|tip|important|warning|caution|title))?|markdown-heading|heading-element|anchor|highlight|highlight-[a-z0-9-]+|task-list-item|task-list-item-checkbox|contains-task-list|footnotes|data-footnote-backref|sr-only|md-align-(?:left|center|right)|md-cut)$/;
const ICONS = new Set(['link', 'note', 'tip', 'important', 'warning', 'caution']);
const SAFE_HREF = /^(?:https?:\/\/[^\s"<>]+|mailto:[^\s"<>]+|#[^\s"<>]{1,300})$/i;
const NUMERIC = /^-?[0-9]{1,6}%?$/;
const NUMBERS = /^(?:colspan|rowspan|span|start|value|border|cellpadding|cellspacing|width|height|hspace|vspace|cols|rows)$/;
const USER_ID = /^user-content-[^\s"'<>&]{1,250}$/u;

// What is kept of the attributes that are read and not only copied: each
// gives the value to set, or null. A Map, so that no attribute name can find
// anything else.
/** @type {Map<string, (v: string, tag: string) => string | null>} */
const READ_ATTRS = new Map([
  [
    'class',
    (v) =>
      v
        .split(/\s+/)
        .filter((c) => CLASS_RE.test(c))
        .join(' ') || null,
  ],
  ['id', (v) => (USER_ID.test(v) ? v : null)],
  ['href', (v, tag) => (tag === 'A' && SAFE_HREF.test(v.trim()) ? v.trim() : null)],
  ['role', (v) => (v === 'img' ? v : null)],
  ['data-icon', (v) => (ICONS.has(v) ? v : null)],
]);

/**
 * @param {string} name
 * @param {string} v
 */
function copied(name, v) {
  if (!ATTRS.has(name) || v.length > 1000) return null;
  return NUMBERS.test(name) && !NUMERIC.test(v.trim()) ? null : v;
}

/**
 * @param {Element} n
 * @param {Element} out
 */
function copyAttributes(n, out) {
  for (const a of n.attributes) {
    const name = a.name.toLowerCase();
    const read = READ_ATTRS.get(name);
    const v = read ? read(a.value, n.tagName) : copied(name, a.value);
    if (v !== null) out.setAttribute(name, v);
  }
}

/** @param {Element} out */
function openOutside(out) {
  const href = out.getAttribute('href');
  if (href === null || href.startsWith('#')) return;
  out.setAttribute('target', '_blank');
  out.setAttribute('rel', 'noopener noreferrer nofollow');
  out.setAttribute('referrerpolicy', 'no-referrer');
}

/** @param {Element} n */
function taskBox(n) {
  const box = document.createElement('input');
  box.type = 'checkbox';
  box.disabled = true;
  box.checked = n.hasAttribute('checked');
  box.className = 'task-list-item-checkbox';
  box.tabIndex = -1;
  return box;
}

/**
 * @param {Element} n
 * @param {ParentNode} to
 * @param {number} depth
 */
function copyElement(n, to, depth) {
  const tag = n.tagName;
  if (DROP.has(tag)) return;
  if (!TAGS.has(tag) || depth > 200) {
    copyGithub(n, to, depth + 1);
    return;
  }
  if (tag === 'INPUT') {
    if (n.getAttribute('type') === 'checkbox') to.append(taskBox(n));
    return;
  }
  const out = document.createElement(tag.toLowerCase());
  copyAttributes(n, out);
  if (tag === 'A') openOutside(out);
  copyGithub(n, out, depth + 1);
  to.append(out);
}

/**
 * @param {Node} from
 * @param {ParentNode} to
 * @param {number} depth
 */
function copyGithub(from, to, depth) {
  for (const node of from.childNodes) {
    if (node.nodeType === Node.TEXT_NODE) to.append(document.createTextNode(/** @type {Text} */ (node).data));
    else if (node.nodeType === Node.ELEMENT_NODE) copyElement(/** @type {Element} */ (node), to, depth);
  }
}

/**
 * The server's GitHub-mode HTML, copied through the allowlist.
 * @param {string} html
 */
export function githubFragment(html) {
  const doc = new DOMParser().parseFromString('<!doctype html><html><body>' + String(html || ''), 'text/html');
  const frag = document.createDocumentFragment();
  copyGithub(doc.body, frag, 0);
  return frag;
}

/** @typedef {NonNullable<Window['katex']>} Katex */

/** @type {Promise<Katex> | null} */
let katexPromise = null;

function loadKatex() {
  if (window.katex) return Promise.resolve(window.katex);
  if (katexPromise) return katexPromise;
  katexPromise = new Promise((/** @type {(katex: Katex) => void} */ resolve, reject) => {
    if (!document.querySelector('link[data-gh-katex]')) {
      const css = document.createElement('link');
      css.rel = 'stylesheet';
      css.href = KATEX_CSS;
      css.dataset.ghKatex = '';
      document.head.append(css);
    }
    const s = document.createElement('script');
    s.src = KATEX_JS;
    s.async = true;
    s.addEventListener('load', () => (window.katex ? resolve(window.katex) : reject(new Error('KaTeX did not load'))));
    s.addEventListener('error', () => {
      katexPromise = null;
      reject(new Error('KaTeX could not be loaded'));
    });
    document.head.append(s);
  });
  return katexPromise;
}

function drawMath(box) {
  const codes = [...box.querySelectorAll('code.gh-math-tex')].slice(0, MAX_MATH);
  if (!codes.length) return;
  loadKatex().then(
    (katex) => {
      for (const code of codes) {
        if (!code.isConnected) continue;
        const tex = code.textContent;
        const holder = /** @type {HTMLElement} */ (code.parentElement);
        const display = holder.classList.contains('gh-math-block') || holder.classList.contains('gh-math-display');
        const out = document.createElement(display ? 'div' : 'span');
        out.className = 'gh-math-out';
        try {
          katex.render(/** @type {string} */ (tex), out, {
            displayMode: display,
            throwOnError: true,
            trust: false,
            strict: 'ignore',
            maxSize: 50,
            maxExpand: 1000,
            output: 'htmlAndMathml',
          });
          code.replaceWith(out);
        } catch (err) {
          holder.classList.add('gh-math-error');
          code.title = 'This formula could not be drawn: ' + String((err && /** @type {Error} */ (err).message) || err).slice(0, 300);
        }
      }
    },
    () => {
      for (const code of codes) /** @type {HTMLElement} */ (code.parentElement).classList.add('gh-math-error');
    },
  );
}

/** @param {ParentNode} box */
function addCopyButtons(box) {
  for (const wrap of box.querySelectorAll('.highlight, .gh-snippet')) {
    const pre = wrap.querySelector('pre');
    if (!pre) continue;
    const btn = el('button.gh-copy', { type: 'button', 'aria-label': 'Copy the code', title: 'Copy' });
    btn.append(icon('copy'));
    btn.addEventListener('click', () => {
      const text = /** @type {string} */ (pre.textContent);
      const ok = () => {
        btn.replaceChildren(icon('check'));
        btn.classList.add('is-done');
        setTimeout(() => {
          btn.replaceChildren(icon('copy'));
          btn.classList.remove('is-done');
        }, 1500);
      };
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(ok, () => {});
    });
    wrap.append(btn);
  }
}

function addIcons(box) {
  for (const s of box.querySelectorAll('span.gh-icon[data-icon]')) s.replaceChildren(icon(s.dataset.icon));
}

/**
 * The id an "#anchor" link means, as the description's ids are written.
 *
 * @param {string} href
 */
function anchorId(href) {
  let id = href.slice(1);
  try {
    id = decodeURIComponent(id);
  } catch {
    /* "#100%" and the like: the id as written */
  }
  return id.startsWith('user-content-') ? id : 'user-content-' + id;
}

/**
 * @param {Element} box
 * @param {Event} e
 */
function onAnchorClick(box, e) {
  const from = /** @type {Element} */ (e.target);
  const a = from.closest && from.closest('a[href^="#"]');
  if (!a || !box.contains(a)) return;
  e.preventDefault();
  const id = anchorId(/** @type {string} */ (a.getAttribute('href')));
  const target = [...box.querySelectorAll('[id]')].find((n) => n.id === id);
  if (!target) return;
  const heading = target.closest('.markdown-heading');
  (heading || target).scrollIntoView({ block: 'start', behavior: 'auto' });
  const focusable = heading ? heading.querySelector('.heading-element') : target;
  if (focusable) {
    if (!focusable.hasAttribute('tabindex')) focusable.setAttribute('tabindex', '-1');
    focusable.focus({ preventScroll: true });
  }
}

// The fragment of html, each block remembering what it came as (before icons,
// buttons, formulas and diagrams are added to it).
/** @typedef {Element & { ghSource?: string }} Block */

/** @param {string} html */
function sourced(html) {
  const frag = githubFragment(html);
  for (const n of /** @type {HTMLCollectionOf<Block>} */ (frag.children)) n.ghSource = n.outerHTML;
  return frag;
}

/**
 * The longest run of blocks that both lists have, in the order of both:
 * new block -> the shown one that stays.
 *
 * @param {Block[]} olds
 * @param {Block[]} news
 */
function unchanged(olds, news) {
  /** @type {Map<Node, Block>} */
  const keep = new Map();
  if (olds.length * news.length > 4e6) return keep;
  const len = Array.from({ length: olds.length + 1 }, () => new Uint16Array(news.length + 1));
  for (let i = olds.length - 1; i >= 0; i--) {
    for (let j = news.length - 1; j >= 0; j--) {
      len[i][j] = olds[i].ghSource === news[j].ghSource ? len[i + 1][j + 1] + 1 : Math.max(len[i + 1][j], len[i][j + 1]);
    }
  }
  for (let i = 0, j = 0; i < olds.length && j < news.length;) {
    if (olds[i].ghSource === news[j].ghSource) keep.set(news[j++], olds[i++]);
    else if (len[i + 1][j] >= len[i][j + 1]) i++;
    else j++;
  }
  return keep;
}

/**
 * Each <details> in the blocks, named by its summary.
 *
 * @param {Element[]} blocks
 */
function folds(blocks) {
  const count = new Map();
  return blocks
    .flatMap((b) => /** @type {HTMLDetailsElement[]} */ ([...(b.matches('details') ? [b] : []), ...b.querySelectorAll('details')]))
    .map((node) => {
      const summary = node.querySelector(':scope > summary');
      const text = summary ? summary.textContent : '';
      const nth = count.get(text) || 0;
      count.set(text, nth + 1);
      return { node, key: nth + '\n' + text };
    });
}

/**
 * Fills md (a .markdown-body) with the GitHub rendering of html and draws its
 * math and diagrams in the given colour scheme. The returned handle redraws
 * the diagrams when the scheme changes, and takes a new text by replacing only
 * the blocks that changed.
 * @param {Element} md
 * @param {string} html
 * @param {string} scheme
 */
export function mountGithub(md, html, scheme) {
  md.classList.add('gh-render');
  md.replaceChildren(sourced(html));
  addIcons(md);
  addCopyButtons(md);
  md.addEventListener('click', (e) => onAnchorClick(md, e));
  drawMath(md);
  // The description is put into the page right after this returns; the
  // diagrams are observed from then on, inside the element that scrolls.
  /** @type {IntersectionObserver | null} */
  let io = null;
  const scroller = () => md.closest('.section-body');
  const observe = () => {
    if (io) io.disconnect();
    if (md.isConnected) io = drawDiagrams([...md.querySelectorAll('.gh-mermaid:not([data-gh-state])')], scheme, scroller());
  };
  queueMicrotask(observe);
  return {
    // A block that stays is never moved: a diagram's frame would load anew,
    // and what is opened or selected in it would be lost.
    update(/** @type {string} */ text) {
      if (text === html) return;
      html = text;
      const next = sourced(html);
      const keep = unchanged([...md.children], [...next.children]);
      const stays = new Set(keep.values());
      // What is kept holds its own state; a new block takes that of the one it
      // replaces.
      const open = new Map(folds([...md.children].filter((n) => !stays.has(n))).map((f) => [f.key, f.node.open]));
      const fresh = [...next.children].filter((n) => !keep.has(n));
      for (const n of [...md.childNodes]) if (!stays.has(/** @type {Block} */ (n))) n.remove();
      addIcons(next);
      addCopyButtons(next);
      let at = md.firstChild;
      for (const n of [...next.childNodes]) {
        if (keep.has(n)) at = /** @type {Block} */ (keep.get(n)).nextSibling;
        else md.insertBefore(n, at);
      }
      for (const f of folds(fresh)) if (open.has(f.key)) f.node.open = /** @type {boolean} */ (open.get(f.key));
      drawMath(md);
      observe();
    },
    setScheme(/** @type {string} */ next) {
      if (next === scheme) return;
      scheme = next;
      // After the page has taken the new theme (the palette is read then):
      // each drawn diagram is drawn again in a fresh frame.
      setTimeout(() => {
        redrawDiagrams(md, scheme);
        observe();
      }, 50);
    },
  };
}
