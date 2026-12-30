// The small pieces the draft pages share: a draft's state, author, branches
// and ages.

import { el, now, ms, shortDuration, fullWhen } from '../app/util.js';
import { avatar, statePill, branchPill, label } from '../app/gh.js';

/** @typedef {import('./prpreviews.js').Draft} Draft */

/** Our word for each state. */
export const STATE_WORDS = { ready: 'Ready', approved: 'Approved', opened: 'Opened', discarded: 'Discarded' };
/** GitHub's pill for each state. */
export const STATE_KIND = { ready: 'draft', approved: 'open', opened: 'opened', discarded: 'closed' };
/** What the state pill of a draft says when pointed at. */
export const STATE_TIPS = { ready: 'Ready', approved: 'Approved', opened: 'Opened as a pull request', discarded: 'Discarded' };

// The author of a draft is the owner's GitHub login (prDrafts.author), else the
// owner part of its repository; never a bot. The page's CSP allows no remote
// images, so the avatar is the neutral initial one.
let authorSetting = '';
let authorPicture = false;
/**
 * The initial avatar, with the owner's picture over it when the server has one.
 * The picture has the same address for every draft (the page's CSP allows no
 * other); a failed load leaves the initials.
 * @param {Draft} d
 * @param {number} size
 */
export function authorAvatar(d, size) {
  const a = avatar({ name: authorOf(d), size });
  if (authorPicture) {
    const img = el('img.pr-avatar-img', { src: '/api/avatar/author.png', alt: '', width: size, height: size, loading: 'eager' });
    img.hidden = true;
    img.addEventListener('load', () => {
      img.hidden = false;
      a.classList.add('has-picture');
    });
    img.addEventListener('error', () => img.remove());
    a.append(img);
  }
  return a;
}

/** The name a draft is shown under. */
export const authorOf = (/** @type {Draft} */ d) => authorSetting || String((d && d.repo) || '').split('/')[0] || 'unknown';

/**
 * Takes the author the list names.
 * @param {string} name
 * @param {boolean} picture
 */
export function setAuthor(name, picture) {
  authorSetting = name;
  authorPicture = picture;
}

/**
 * Adds what a draft's reply says of its author: it takes nothing back.
 * @param {{ author?: string, authorAvatar?: boolean } | undefined} data
 */
export function addAuthor(data) {
  authorSetting = String((data && data.author) || authorSetting);
  authorPicture = authorPicture || !!(data && data.authorAvatar);
}
/**
 * The state pill of a draft: GitHub's pill (icon and colour) with our word.
 * @param {string} state
 * @param {string} [tip]
 */
export function badge(state, tip) {
  if (!STATE_WORDS[state]) {
    const l = label('Unreadable', { color: 'red', icon: 'alert' });
    l.classList.add('pr-badge');
    l.dataset.state = 'unreadable';
    return l;
  }
  const p = statePill(STATE_KIND[state]);
  p.title = tip || 'This draft is ' + STATE_WORDS[state].toLowerCase();
  p.classList.add('pr-badge');
  p.dataset.state = state;
  return p;
}

/**
 * A branch name as a pill.
 * @param {string} name
 */
export function branch(name) {
  const b = branchPill(name);
  b.classList.add('pr-branch');
  return b;
}

/**
 * When a draft last changed, or NaN.
 * @param {Draft} d
 */
export function timeOf(d) {
  for (const v of [d.updated, d.created, d.changed]) {
    const t = ms(v);
    if (t > 0) return t;
  }
  return NaN;
}

/**
 * How long ago a time was.
 * @param {number} t
 */
export function ageText(t) {
  return isNaN(t) ? '' : shortDuration(now() - t);
}

/**
 * A time in full, in the reader's zone.
 * @param {number} t
 */
export function localTime(t) {
  return isNaN(t) ? '' : fullWhen(t);
}

/**
 * An age that keeps counting ("5m"), the full time on hover.
 * @param {number} t
 */
export function age(t) {
  return el('span.pr-age', { 'data-age': t, title: localTime(t), text: ageText(t) });
}
