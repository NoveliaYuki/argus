// The description of a draft, the first comment of its conversation: rendered
// like GitHub (prrender.js), or copied through an allowlist when that cannot
// be; beside it what the draft is about.

import { sadNote } from '../app/shell.js';
import { el, ms, lightVariant, fullWhen } from '../app/util.js';
import { createResizer } from '../app/resize.js';
import { mountGithub } from './prrender.js';
import { authorOf, authorAvatar, ageText } from './prparts.js';
import { projectGroups } from './prlist.js';

/** @typedef {import('./prpreviews.js').Draft} Draft */
/** @typedef {import('./prpreviews.js').DraftReply} DraftReply */
/** @typedef {import('./prpreviews.js').Listing} Listing */
/** @typedef {ReturnType<typeof mountGithub>} Mounted */
/**
 * @typedef {object} Description
 * @property {any} app
 * @property {() => Listing | null} listing
 * @property {string} theme
 * @property {Mounted | null} mounted the GitHub-rendered description shown now
 */

// The plain safe renderer (bodyHtml) is only the automatic fallback, with a
// one-line notice, when the rich version is missing, too large or cannot be
// drawn.
const GITHUB_MAX_HTML = 6 * 1024 * 1024;

const ALLOWED = new Set([
  'P',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'STRONG',
  'EM',
  'DEL',
  'CODE',
  'PRE',
  'BLOCKQUOTE',
  'UL',
  'OL',
  'LI',
  'TABLE',
  'THEAD',
  'TBODY',
  'TR',
  'TH',
  'TD',
  'HR',
  'BR',
  'A',
  'SPAN',
  'INPUT',
]);
const SAFE_HREF = /^(?:https?:\/\/[^\s"<>]+|mailto:[^\s"<>]+)$/i;

/**
 * The only input the server writes: a task list's disabled checkbox.
 * @param {Element} n
 * @param {ParentNode} to
 */
function copyCheckbox(n, to) {
  if (n.getAttribute('type') !== 'checkbox') return;
  const box = document.createElement('input');
  box.type = 'checkbox';
  box.disabled = true;
  box.checked = n.hasAttribute('checked');
  box.className = 'task-list-item-checkbox';
  box.tabIndex = -1;
  to.append(box);
}

/**
 * @param {Element} n
 * @param {Element} out
 */
function linkAttributes(n, out) {
  out.setAttribute('href', n.getAttribute('href') || '');
  out.setAttribute('target', '_blank');
  out.setAttribute('rel', 'noopener noreferrer nofollow');
  out.setAttribute('referrerpolicy', 'no-referrer');
  const title = n.getAttribute('title');
  if (title) out.setAttribute('title', title);
}

/**
 * Whether a class the server writes is kept on this element.
 * @param {string} tag
 * @param {string} cls
 */
function classKept(tag, cls) {
  if (tag === 'UL' || tag === 'OL') return cls === 'contains-task-list';
  if (tag === 'LI') return cls === 'task-list-item';
  if (tag === 'TH' || tag === 'TD') return /^md-align-(?:left|center|right)$/.test(cls);
  if (tag === 'SPAN') return cls === 'md-image';
  return tag === 'P' && cls === 'md-cut';
}

/**
 * What an element other than a link keeps: its class, and where a list starts.
 * @param {Element} n
 * @param {HTMLElement} out
 * @param {string} tag
 */
function otherAttributes(n, out, tag) {
  const cls = n.getAttribute('class') || '';
  if (classKept(tag, cls)) {
    out.className = cls;
    if (tag === 'SPAN') {
      out.setAttribute('role', 'img');
      out.setAttribute('aria-label', 'Image (not loaded): ' + n.textContent);
      out.title = 'Image not loaded';
    }
  }
  if (tag === 'OL' && /^[0-9]{1,9}$/.test(n.getAttribute('start') || ''))
    out.setAttribute('start', /** @type {string} */ (n.getAttribute('start')));
}

/**
 * A node the server never writes leaves only its text, as does a link to
 * anything but a web or mail address its contents.
 * @param {ChildNode} node
 * @param {ParentNode} to
 * @param {number} depth
 */
function copyNode(node, to, depth) {
  const n = /** @type {Element} */ (node);
  if (n.nodeType === Node.TEXT_NODE) {
    to.append(document.createTextNode(/** @type {Text} */ (node).data));
    return;
  }
  if (n.nodeType !== Node.ELEMENT_NODE) return;
  const tag = n.tagName;
  if (!ALLOWED.has(tag) || depth > 200) {
    to.append(document.createTextNode(/** @type {string} */ (n.textContent)));
    return;
  }
  if (tag === 'INPUT') {
    copyCheckbox(n, to);
    return;
  }
  if (tag === 'A' && !SAFE_HREF.test(n.getAttribute('href') || '')) {
    copySafe(n, to, depth + 1);
    return;
  }
  const out = document.createElement(tag.toLowerCase());
  if (tag === 'A') linkAttributes(n, out);
  else otherAttributes(n, out, tag);
  copySafe(n, out, depth + 1);
  to.append(out);
}

/**
 * Copies the allowed part of a node tree into the live document.
 * @param {Node} from
 * @param {ParentNode} to
 * @param {number} depth
 */
function copySafe(from, to, depth) {
  for (const node of from.childNodes) copyNode(node, to, depth);
}

/** @param {string} html */
function safeFragment(html) {
  const doc = new DOMParser().parseFromString('<!doctype html><html><body>' + String(html || ''), 'text/html');
  const frag = document.createDocumentFragment();
  copySafe(doc.body, frag, 0);
  return frag;
}

/**
 * The pull request the draft became: a link "#123" (the address in its
 * tooltip) only for an http(s) github.com address, else the address as
 * plain text.
 *
 * @param {string} url
 * @param {string} cls
 */
export function prLink(url, cls) {
  /** @type {URL | null} */
  let u = null;
  try {
    u = new URL(url);
  } catch {
    /* plain text below */
  }
  const ok =
    u && (u.protocol === 'https:' || u.protocol === 'http:') && /^(www\.)?github\.com$/i.test(u.hostname) && !u.username && !u.password;
  if (!ok) return el('span.pr-link-text.' + cls, { text: String(url).slice(0, 300), title: 'Not a GitHub address' });
  const m = /\/pull\/(\d+)(?:\/|$)/.exec(/** @type {URL} */ (u).pathname);
  return el('a.pr-link.' + cls, {
    href: /** @type {URL} */ (u).href,
    target: '_blank',
    rel: 'noopener noreferrer',
    referrerpolicy: 'no-referrer',
    title: /** @type {URL} */ (u).href,
    text: m ? '#' + m[1] : 'Pull request',
  });
}

/**
 * Why the rich view is not shown, or "" once it is.
 * @param {Description} D
 * @param {HTMLElement} md
 * @param {string | undefined} rich
 */
function drawRich(D, md, rich) {
  if (!rich || !rich.trim()) return 'the rich view is not available';
  if (rich.length > GITHUB_MAX_HTML) return 'it is too large for the rich view';
  try {
    D.mounted = mountGithub(md, rich, D.theme);
    return '';
  } catch {
    return 'the rich view could not draw it';
  }
}

/**
 * @param {Description} D
 * @param {DraftReply} data
 */
function bodyOf(D, data) {
  const md = el('div.markdown-body');
  const notice = el('p.pr-render-notice.gh-muted', { role: 'status', hidden: true });
  D.mounted = null;
  const rich = data.bodyGithub;
  const plain = data.bodyHtml;
  if ((!rich || !rich.trim()) && (!plain || !plain.trim())) {
    md.append(sadNote(el('p.pr-none', { text: 'No description provided.' }), 26));
    return [notice, md];
  }
  const reason = drawRich(D, md, rich);
  if (reason) {
    D.mounted = null;
    md.className = 'markdown-body';
    md.textContent = '';
    md.append(safeFragment(plain || ''));
    notice.textContent = 'Shown in plain form: ' + reason + '.';
    notice.hidden = false;
  }
  return [notice, md];
}

/**
 * How long ago, in the words and the counting of the line under the title: one
 * moment reads the same at both places.
 * @param {number} t
 */
function ago(t) {
  // One element: the head is a row with gaps, which would part the two words.
  return el(
    'span',
    null,
    el('time', { 'data-age': t, datetime: new Date(t).toISOString(), 'data-tip': fullWhen(t), text: ageText(t) }),
    ' ago',
  );
}

/** @param {Draft} d */
function commentHead(d) {
  const created = ms(d.created);
  const updated = ms(d.updated);
  const head = el(
    'header.gh-comment-head.pr-desc-head',
    null,
    el('strong', { text: authorOf(d) }),
    'commented ',
    isNaN(created) ? el('span', { text: 'earlier' }) : ago(created),
    updated > created ? el('span.gh-muted', null, ' · updated ', ago(updated)) : null,
  );
  /** @type {HTMLElement} */ (head.querySelector('strong')).after(' ');
  return head;
}

/**
 * The colour dot of the draft's project, or null.
 * @param {Description} D
 * @param {Draft} d
 */
function projectDot(D, d) {
  const tm = projectGroups(D.app, D.listing());
  const tg = tm.groups.find((g) => g.key === tm.of.get(d.id));
  if (!tg || !tg.color) return null;
  const dot = el('span.pr-pdot', { title: tg.text });
  dot.style.setProperty('--pc', tg.color);
  dot.style.setProperty('--pc-light', lightVariant(tg.color));
  return dot;
}

/**
 * @param {Description} D
 * @param {Draft} d
 */
function aboutDraft(D, d) {
  const side = el('aside.pr-sidebar', { 'aria-label': 'About this draft' });
  const item = (/** @type {string} */ title, /** @type {(Node | string | null)[]} */ ...nodes) =>
    side.append(el('section.pr-side-item', null, el('h3.gh-section-label', { text: title }), el('div.pr-side-value', null, ...nodes)));
  const dot = projectDot(D, d);
  item('Repository', dot, dot ? ' ' : null, el('span', { text: d.repo }));
  item('Commit', el('code', { text: d.commit }));
  // An opened draft's link stands under the title, on every tab: not here again.
  if (d.state !== 'opened' || !d.prUrl)
    item('Pull request', d.prUrl ? prLink(d.prUrl, 'pr-link-side') : el('span.gh-muted.pr-link-none', { text: 'Not opened' }));
  return side;
}

/**
 * The sidebar's left edge widens and narrows it. The description beside it (and
 * the 24px between) keeps 600px, else the sidebar may have its usual width.
 * @param {HTMLElement} grid
 * @param {HTMLElement} sideCol
 */
function addSideResizer(grid, sideCol) {
  const room = () => {
    const both = grid.getBoundingClientRect().width - 24;
    return { room: both, rest: 600, own: Math.min(272, both) };
  };
  sideCol.append(
    createResizer({
      main: grid,
      panel: sideCol,
      side: 'right',
      key: 'prSideW',
      name: 'draft details',
      min: 220,
      max: 560,
      prop: '--pr-sw',
      cls: 'has-sw',
      handle: '.pr-side-resize',
      room,
      follow: true,
    }).root,
  );
}

/**
 * @param {Description} D
 * @param {DraftReply} data
 */
function descriptionView(D, data) {
  const d = data.draft;
  const head = commentHead(d);
  const body = bodyOf(D, data);
  const section = el('section.gh-comment-box.pr-desc', { 'aria-label': 'Description' }, head, ...body);
  // The handle is beside the sidebar, not in it: a redraw replaces the sidebar alone.
  const sideCol = el('div.pr-side-col', null, aboutDraft(D, d));
  const grid = el('div.pr-conv-grid', null, el('div.gh-comment.pr-conversation', null, authorAvatar(d, 40), section), sideCol);
  addSideResizer(grid, sideCol);
  return grid;
}

/**
 * The description in place; its rich text block by block (prrender.js).
 * @param {Description} D
 * @param {HTMLElement} old
 * @param {HTMLElement} next
 * @param {Mounted | null} was
 * @param {DraftReply} data
 */
function redrawDescription(D, old, next, was, data) {
  for (const sel of ['.pr-desc-head', '.pr-render-notice', '.pr-sidebar', '.markdown-body']) {
    const had = /** @type {HTMLElement} */ (old.querySelector(sel));
    const part = /** @type {HTMLElement} */ (next.querySelector(sel));
    if (sel === '.markdown-body' && was && D.mounted) {
      D.mounted = was;
      was.update(/** @type {string} */ (data.bodyGithub));
    } else if (had.outerHTML !== part.outerHTML) had.replaceWith(part);
    else if (sel === '.markdown-body') D.mounted = was;
  }
}

/**
 * Puts the description into the panel, or brings the shown one up to date.
 * @param {Description} D
 * @param {HTMLElement} panel
 * @param {HTMLElement | null} old what the panel shows now
 * @param {DraftReply} data
 */
export function showDescription(D, panel, old, data) {
  const was = D.mounted;
  const next = descriptionView(D, data);
  if (old) redrawDescription(D, panel, next, was, data);
  else panel.append(next);
}
