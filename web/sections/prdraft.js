// A draft's page: the way back, its title and state line, the tabs and the
// selected tab's panel, drawn again in place when the draft changes; and what
// stands in its place when it cannot be shown.

import { el, ms, arrange, same } from '../app/util.js';
import { ghIcon, button, blankslate, tabs as navTabs } from '../app/gh.js';
import { STATE_TIPS, badge, ageText, localTime, authorOf } from './prparts.js';
import { showDescription, prLink } from './prdesc.js';
import { createFilesView } from './prfiles.js';
import { readingPlace, keepPlace, selecting } from './prplace.js';
import { AGAIN_MS, summaryFor, listed, lookAgain, fetchDraft } from './prdata.js';
import { queryString } from './prcompare.js';

/** @typedef {import('./prpreviews.js').Page} Page */
/** @typedef {import('./prpreviews.js').Draft} Draft */
/** @typedef {import('./prpreviews.js').DraftReply} DraftReply */
/** @typedef {import('./prpreviews.js').Detail} Detail */
/** @typedef {import('./prdiff.js').Diff} Diff */

function backLink() {
  const a = el('a.pr-back', { href: '#/pr-previews' }, ghIcon('chevronLeft'));
  a.append(el('span', { text: 'All drafts' }));
  return a;
}

/** @param {...Node} nodes */
function draftShell(...nodes) {
  return el('div.gh-page.pr-draft', null, ...nodes);
}

const draftLoading = () => el('p.pr-loading', { role: 'status', text: 'Loading the draft…' });

const diffOf = (/** @type {DraftReply} */ data) => data.diff || { files: [], additions: 0, deletions: 0, moreFiles: 0 };

/**
 * The view shown now, if any, takes the new diff (prfiles.js).
 * @param {Page} P
 * @param {Diff} diff
 * @param {string} scope the draft's id
 */
export function filesView(P, diff, scope) {
  if (P.files) P.files.show(diff);
  else P.files = createFilesView(diff, scope);
  return P.files.view;
}

/**
 * The dot before "updated" joins it to the sentence: on a line of its own there
 * is nothing to join.
 * @param {HTMLElement} line
 */
function dropWrappedDot(line) {
  if (typeof ResizeObserver !== 'function') return;
  const merge = /** @type {HTMLElement} */ (line.querySelector('.pr-merge'));
  const updated = /** @type {HTMLElement} */ (line.querySelector('.pr-updated'));
  const watch = new ResizeObserver(() => {
    updated.classList.remove('is-own-line');
    if (updated.offsetTop >= merge.offsetTop + merge.offsetHeight) updated.classList.add('is-own-line');
  });
  watch.observe(line);
  watch.observe(merge);
}

function newStateLine() {
  const line = el(
    'div.pr-state-line',
    { tabindex: '-1' },
    el('span.pr-merge', { role: 'group', 'aria-label': 'Base and compare' }),
    el('span.pr-updated'),
  );
  dropWrappedDot(line);
  return line;
}

/**
 * When the draft was drafted and, if it changed since, updated, as the state
 * line says it: the words of the list's row.
 * @param {Draft} d
 * @param {HTMLElement} when
 */
function sayUpdated(d, when) {
  const created = ms(d.created);
  const updated = ms(d.updated);
  const age = (/** @type {number} */ t) => el('span', { 'data-age': t, text: ageText(t) });
  when.title = 'Created ' + localTime(created) + (isNaN(updated) ? '' : '\nUpdated ' + localTime(updated));
  const parts = /** @type {(Node | string)[]} */ ([el('span.pr-updated-dot', { text: '· ' })]);
  if (created > 0) {
    parts.push('drafted ', age(created), ' ago');
    if (updated > created) parts.push(', updated ', age(updated), ' ago');
  } else parts.push('updated ', isNaN(updated) ? el('span', { text: 'unknown' }) : age(updated), ' ago');
  when.replaceChildren(...parts);
}

/**
 * The line under the title. shown: the one on the page; its branch picker may
 * be open.
 * @param {Page} P
 * @param {Draft} d
 * @param {HTMLElement | null} shown
 */
function stateLine(P, d, shown) {
  const line = shown || newStateLine();
  const merge = /** @type {HTMLElement} */ (line.querySelector('.pr-merge'));
  arrange(merge, [
    same(merge.querySelector('strong'), el('strong', { text: authorOf(d) })),
    P.compare.merge(d, P.route, merge.querySelector('.pr-merge-what') || el('span.pr-merge-what')),
  ]);
  const when = /** @type {HTMLElement} */ (line.querySelector('.pr-updated'));
  sayUpdated(d, when);
  arrange(line, [
    same(line.querySelector('.pr-badge'), badge(d.state, STATE_TIPS[d.state])),
    merge,
    when,
    same(line.querySelector('.pr-link-head'), d.state === 'opened' && d.prUrl ? prLink(d.prUrl, 'pr-link-head') : null),
  ]);
  return line;
}

/**
 * @param {Page} P
 * @param {DraftReply} data
 */
function tabsOf(P, data) {
  const d = data.draft;
  const diff = diffOf(data);
  const picked = P.compare.fileCount(d, P.route);
  const fileCount = picked != null ? picked : diff.files.length + (diff.moreFiles || 0);
  const draftHref = '#/pr-previews/' + encodeURIComponent(d.id);
  const pick = queryString(P.route.query);
  return [
    { id: 'description', text: 'Conversation', icon: 'comment', href: draftHref + pick },
    { id: 'commits', text: 'Commits', icon: 'commit', count: P.compare.commitCount(d, P.route), href: draftHref + '/commits' + pick },
    { id: 'files', text: 'Files changed', icon: 'file', count: fileCount, href: draftHref + '/files' + pick },
  ].map((t) => (t.count == null || t.count === '' ? Object.assign(t, { count: null }) : t));
}

/**
 * The tabs as real links with the tab roles, so the keyboard and the address
 * agree.
 * @param {Page} P
 * @param {DraftReply} data
 */
function draftTabs(P, data) {
  const tabDefs = tabsOf(P, data);
  const nav = navTabs(tabDefs, P.route.tab, { label: 'Draft', links: false });
  nav.classList.add('pr-tabs');
  nav.setAttribute('role', 'tablist');
  [...nav.children].forEach((b, i) => {
    const t = tabDefs[i];
    const selected = P.route.tab === t.id;
    const a = el('a.gh-tab.pr-tab', {
      href: t.href,
      role: 'tab',
      id: 'pr-tab-' + t.id,
      'aria-selected': String(selected),
      'aria-controls': 'pr-panel',
      tabindex: selected ? '0' : '-1',
      'data-tab': t.id,
    });
    a.append(...b.childNodes);
    a.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      e.preventDefault();
      e.stopPropagation();
      const other = tabDefs[(i + (e.key === 'ArrowRight' ? 1 : tabDefs.length - 1)) % tabDefs.length];
      P.focusTab = other.id;
      P.app.navigate(other.href.slice(2));
    });
    b.replaceWith(a);
  });
  return nav;
}

/**
 * The panel of the selected tab. shown: the one on the page, which takes what
 * is new.
 * @param {Page} P
 * @param {DraftReply} data
 * @param {(HTMLElement & { sig?: string }) | null} shown
 */
function draftPanel(P, data, shown) {
  const d = data.draft;
  const diff = diffOf(data);
  const old = /** @type {HTMLElement | null} */ (shown && shown.firstElementChild);
  const panel = /** @type {HTMLElement & { sig?: string }} */ (
    shown || el('div.pr-panel', { role: 'tabpanel', id: 'pr-panel', 'aria-labelledby': 'pr-tab-' + P.route.tab })
  );
  if (P.route.tab === 'description') {
    showDescription(P.desc, panel, old, data);
    return panel;
  }
  const sig = P.compare.panelKey(d, P.route) ?? JSON.stringify(diff);
  if (panel.sig === sig) return panel;
  panel.sig = sig;
  arrange(panel, [
    P.route.tab === 'files'
      ? P.compare.filesPanel(d, P.route) || filesView(P, diff, d.id)
      : P.compare.commitsPanel(d, P.route, /** @type {import('./prcompare.js').CommitList} */ (old)),
  ]);
  return panel;
}

/**
 * The parts of a draft. old: the article that shows it now, whose parts are
 * given again, the panel and the state line with what is new in them.
 * @param {Page} P
 * @param {DraftReply} data
 * @param {Element} [old]
 */
function draftParts(P, data, old) {
  const d = data.draft;
  const had = (/** @type {string} */ sel) => (old ? old.querySelector(':scope > ' + sel) : null);
  const title = had('.pr-title') || el('h2.pr-title', { tabindex: '-1' });
  if (title.textContent !== d.title) title.textContent = d.title;
  return [
    same(had('.pr-back'), backLink()),
    title,
    stateLine(P, d, had('.pr-state-line')),
    same(had('.pr-compare'), P.compare.bar(d, P.route)),
    same(had('.pr-tabs'), draftTabs(P, data)),
    draftPanel(P, data, had('.pr-panel')),
  ];
}

/**
 * @param {Page} P
 * @param {DraftReply} data
 */
function draftView(P, data) {
  const d = data.draft;
  return el(
    'article.gh-page.pr-draft',
    { 'aria-label': 'Draft pull request' },
    ...(d.readable
      ? draftParts(P, data)
      : [backLink(), blankslate({ title: 'This draft cannot be shown', text: d.problem || 'It is unreadable.' })]),
  );
}

/**
 * Draws the shown draft again in place: what did not change is not touched.
 * False when the view does not show a draft.
 * @param {Page} P
 * @param {DraftReply} data
 */
function redrawParts(P, data) {
  const old = P.view.querySelector(':scope > article.pr-draft');
  if (!old || !old.querySelector('.pr-tabs') || !data.draft.readable) return false;
  const a = /** @type {HTMLElement | null} */ (document.activeElement);
  const inView = a && P.view.contains(a);
  arrange(old, draftParts(P, data, old));
  if (P.files && !P.files.view.isConnected) P.files = null;
  P.paintBar(data.draft.title);
  if (inView) focusAgain(P, a);
  return true;
}

/**
 * The keyboard was on something that had to be replaced, or to move.
 * @param {Page} P
 * @param {HTMLElement} a what had the focus
 */
function focusAgain(P, a) {
  const at = a.isConnected ? a : a.id && document.getElementById(a.id);
  if (at && at !== document.activeElement && !P.view.contains(document.activeElement))
    /** @type {HTMLElement} */ (at).focus({ preventScroll: true });
}

/** What of a reading that brought no draft is said. */
const draftProblem = (/** @type {Detail} */ d) => JSON.stringify([d.error, !!d.unread, d.answer]);

/**
 * In a draft's place: why there is none, or that it is waited for.
 * @param {Page} P
 * @param {string} id
 * @param {Detail} cached
 */
function noDraft(P, id, cached) {
  const retry = () => {
    P.misses.forget('draft/' + id);
    P.details.delete(id);
    P.drawn = '';
    P.render();
  };
  if (cached.unread) return blankslate({ title: 'This draft could not be read', actions: button({ text: 'Try again', onClick: retry }) });
  if (cached.answer) return P.app.lostState(retry, cached.answer);
  return cached.error ? blankslate({ title: 'This draft cannot be shown', text: cached.error }) : draftLoading();
}

/**
 * @param {Page} P
 */
function showLoading(P) {
  P.drawn = '';
  P.replaceView(draftShell(backLink(), draftLoading()));
}

/**
 * Whether what was read of a draft can be shown.
 * @param {Page} P
 * @param {string} id
 */
function showsRead(P, id) {
  return !!P.details.get(id)?.data?.draft.readable;
}

/**
 * A draft the list does not have is gone only when a second reading says so
 * too; until then what was read stays, and nothing is asked of a folder that is
 * not there. Says whether that reading is waited for, or null when the view
 * says all there is to say.
 * @param {Page} P
 * @param {string} id
 */
function missingDraft(P, id) {
  if (!P.listing || listed(P, P.listing, id)) {
    P.away = null;
    return false;
  }
  if (P.away?.id !== id) {
    P.away = { id, said: false };
    setTimeout(lookAgain, AGAIN_MS, P, P.away);
  }
  const waits = !P.away.said;
  if (waits && !showsRead(P, id)) {
    if (P.view.dataset.view !== P.currentKey()) showLoading(P);
    return null;
  }
  if (!waits && !summaryFor(P, id)) {
    P.details.delete(id);
    P.drawn = '';
    P.replaceView(draftShell(backLink(), blankslate({ title: 'This draft is gone' })));
    return null;
  }
  return waits;
}

/**
 * Fetches again only when the list shows a version not asked for yet (never in
 * a loop when the draft is newer than the list).
 * @param {Page} P
 * @param {string} id
 * @param {boolean} waits
 */
function fetchIfDue(P, id, waits) {
  const sum = summaryFor(P, id);
  const cached = P.details.get(id);
  const version = sum && !waits ? sum.version : '';
  if (cached && (waits || !(cached.stale || (version && cached.asked !== version)))) return;
  if (cached) cached.stale = false;
  fetchDraft(P, id, version);
}

/**
 * What a view of a draft is made of, to tell whether it is to be drawn anew.
 * @param {Page} P
 * @param {Detail} cached
 */
function drawnKey(P, cached) {
  const { data } = cached;
  const read = data ? data.draft.version : 'error:' + draftProblem(cached) + ':' + cached.asked;
  return P.currentKey() + '@' + read + '@' + (data && data.draft.readable ? P.compare.key(data.draft, P.route) : '');
}

/**
 * Where the keyboard goes once a draft is drawn.
 * @param {Page} P
 */
function focusDrawn(P) {
  if (P.focusTab) {
    const tab = document.getElementById('pr-tab-' + P.focusTab);
    P.focusTab = '';
    if (tab) tab.focus();
  } else if (P.focusDraft) {
    // Opened from the list: keyboard focus moves into the draft.
    P.focusDraft = false;
    const first = P.view.querySelector('.pr-state-line');
    if (first && P.focusIsHere() && !P.byPointer()) first.focus({ preventScroll: true });
  }
}

/**
 * Puts a read draft on the page, keeping the reader's place.
 * @param {Page} P
 * @param {DraftReply} data
 * @param {boolean} again the view already shows this page
 */
function drawDraft(P, data, again) {
  const place = again ? readingPlace(P.place) : null;
  P.place.release();
  if (!(again && redrawParts(P, data))) {
    P.files = null;
    P.replaceView(draftView(P, data));
  }
  if (place) keepPlace(P.place, place);
  focusDrawn(P);
}

/**
 * Draws the draft of the route. A list update that does not touch this draft
 * leaves the view (and collapsed files, focus, scrolling) alone.
 * @param {Page} P
 */
export function renderDraft(P) {
  const { id } = P.route;
  const waits = missingDraft(P, id);
  if (waits === null) return;
  const cached = P.details.get(id);
  fetchIfDue(P, id, waits);
  if (!cached) {
    showLoading(P);
    return;
  }
  const key = drawnKey(P, cached);
  const again = P.view.dataset.view === P.currentKey();
  if (key === P.drawn && again) return;
  if (again && selecting(P.place)) {
    P.place.waiting = true;
    return;
  }
  P.place.waiting = false;
  P.drawn = key;
  // A lost server leaves no error: the draft is waited for, unless it alone stays unanswered.
  if (!cached.data) P.replaceView(draftShell(backLink(), noDraft(P, id, cached)));
  else drawDraft(P, cached.data, again);
}
