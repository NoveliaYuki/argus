// The Commits tab of a PR preview: the commits of the comparison
// by day, with a filter, and one commit with its files. Used by prcompare.js,
// which asks for what is drawn here. Every text from the clone is set as
// text, never as HTML.

import { copyText } from '../app/clipboard.js';
import { el, ms, dateOf, fullWhen, arrange, keeper, plural } from '../app/util.js';
import { ghIcon, iconButton, searchInput, avatar, box } from '../app/gh.js';
import { sadNote } from '../app/shell.js';
import { refresh as refreshTip } from '../app/tooltip.js';
import { ageText } from './prparts.js';

/** @typedef {import('./prcompare.js').Commit} Commit */
/** @typedef {import('./prcompare.js').Comparison} Comparison */
/** @typedef {import('./prcompare.js').CommitList} CommitList */
/** @typedef {import('./prcompare.js').Draft} Draft */
/** @typedef {import('./prcompare.js').Route} Route */
/** @typedef {import('./prpreviews.js').Diff} Diff */
/** @typedef {<T>(name: string, make: () => T) => T} Keep */
/**
 * What the tab draws with.
 * @typedef {{
 *   answers: import('./prcompare.js').Answers,
 *   filesView: (diff: Diff, scope: string) => Node,
 *   suffix: (route: Route) => string,
 *   failure: (e: { error: string }) => HTMLElement,
 * }} Tab
 */
/** @typedef {{ sha: string, back: string }} Focus the commit whose page took focus, and the one to focus back in the list */

/**
 * @param {string} id
 * @param {string} labelText
 */
function copyButton(id, labelText) {
  const b = iconButton('copy', labelText, { small: true });
  b.classList.add('pr-copy');
  b.setAttribute('data-tip', 'Copy the full commit id');
  // What happened is shown by the icon and the tooltip, so nothing beside the
  // button moves; the words are only for a screen reader.
  const said = el('span.pr-copied', { role: 'status', 'aria-live': 'polite' });
  const show = (/** @type {string} */ icon, /** @type {string} */ tip) => {
    b.replaceChildren(ghIcon(icon));
    b.setAttribute('data-tip', tip);
    refreshTip(b);
  };
  let timer = 0;
  b.addEventListener('click', async (e) => {
    e.preventDefault();
    e.stopPropagation();
    const ok = await copyText(id);
    said.textContent = ok ? 'Copied' : 'Copy not possible here';
    b.dataset.copied = ok ? 'yes' : 'no';
    show(ok ? 'check' : 'alert', said.textContent);
    clearTimeout(timer);
    timer = setTimeout(() => {
      said.textContent = '';
      delete b.dataset.copied;
      show('copy', 'Copy the full commit id');
    }, 1600);
  });
  return el('span.pr-copy-wrap', null, b, said);
}

/**
 * Why the commits cannot be shown, or '': what failed, as the server says it.
 * @param {Comparison} data
 */
export function commitsFailure(data) {
  const note = String(data.commitsNote || '');
  const failed = note.startsWith('The commits cannot be shown') ? note : (data.configured && data.problem) || '';
  if (!failed) return '';
  return failed === note ? failed : 'The commits cannot be shown: ' + failed;
}

/**
 * Focus moves only while it is in the page's content (never stolen from
 * elsewhere).
 * @param {() => Element | null} find
 */
function focusLater(find) {
  setTimeout(() => {
    const a = document.activeElement;
    const n = /** @type {HTMLElement | null} */ (find());
    if (n && document.documentElement.dataset.prInput !== 'pointer' && (!a || a === document.body || a.closest('.pr-section')))
      n.focus({ preventScroll: false });
  }, 0);
}

/** @param {Commit} c */
function authorLine(c) {
  const t = ms(c.date);
  const name = c.author || 'Unknown author';
  return el(
    'div.pr-commit-meta',
    null,
    avatar({ name, size: 18 }),
    el(
      'span',
      null,
      el('strong', { text: name }),
      ' committed ',
      el('span', { 'data-age': t, title: isNaN(t) ? '' : fullWhen(t), text: ageText(t) }),
      isNaN(t) ? '' : ' ago',
    ),
  );
}

/**
 * @param {Draft} d
 * @param {string} id
 * @param {string} suffix
 */
function commitHref(d, id, suffix) {
  return '#/pr-previews/' + encodeURIComponent(d.id) + '/commits/' + id + suffix;
}

/**
 * The "…" that opens the rest of a commit's message, and that message.
 * @param {Commit} c
 */
function message(c) {
  const bodyId = 'pr-commit-body-' + c.id;
  const more = el('button.pr-commit-more', {
    type: 'button',
    'aria-expanded': 'false',
    'aria-controls': bodyId,
    'aria-label': 'Show the full message of ' + c.short,
    title: 'Show the full message',
    text: '…',
  });
  const body = el('pre.pr-commit-body', { id: bodyId, hidden: true, text: c.body });
  more.addEventListener('click', () => {
    const open = body.hidden;
    body.hidden = !open;
    more.setAttribute('aria-expanded', String(open));
    more.setAttribute('aria-label', (open ? 'Hide' : 'Show') + ' the full message of ' + c.short);
  });
  return { more, body };
}

/**
 * The commit's id and what to do with it; without a clone it has no page.
 * @param {Commit} c
 * @param {string} href
 * @param {boolean} clone
 */
function rowSide(c, href, clone) {
  const side = el('div.pr-commit-side', null);
  if (!clone) {
    side.append(el('code.pr-commit-sha.gh-btn.gh-btn-sm', { text: c.short }), copyButton(c.id, 'Copy the commit id of ' + c.short));
    return side;
  }
  const sha = el('a.pr-commit-sha.gh-btn.gh-btn-sm', { href, text: c.short, 'aria-label': 'Commit ' + c.short + ': show its files' });
  side.append(sha, copyButton(c.id, 'Copy the commit id of ' + c.short));
  const browse = el(
    'a.pr-commit-browse.gh-btn.gh-btn-sm.gh-btn-icon',
    { href, 'aria-label': 'Browse the files of ' + c.short, 'data-tip': 'Browse the files at this commit' },
    ghIcon('code'),
  );
  side.append(browse);
  return side;
}

/**
 * @param {Draft} d
 * @param {Commit} c
 * @param {boolean} clone
 * @param {string} suffix
 */
function commitRow(d, c, clone, suffix) {
  const href = commitHref(d, c.id, suffix);
  const title = clone
    ? el('a.pr-commit-title', { href, text: c.subject, title: 'Show the files this commit changed' })
    : el('span.pr-commit-title', { text: c.subject });
  const head = el('div.pr-commit-head', null, title);
  const full = c.body ? message(c) : null;
  if (full) head.append(full.more);
  const side = rowSide(c, href, clone);
  const main = el('div.pr-commit-main', null, head, authorLine(c), full && full.body);
  return el('li.pr-commit-row.gh-box-row', { 'data-id': c.id }, main, side);
}

/**
 * Whether the filter shows a commit.
 *
 * @param {Commit} c
 * @param {string} needle in lower case
 */
function matches(c, needle) {
  return (
    !needle ||
    [c.subject, c.author, c.short, c.id].some((v) =>
      String(v || '')
        .toLowerCase()
        .includes(needle),
    )
  );
}

/**
 * The rows that match, by day. Every commit's row is asked for, so that one
 * filtered out keeps it.
 * @param {Commit[]} commits
 * @param {string} needle
 * @param {(c: Commit) => Node} rowOf
 */
function byDay(commits, needle, rowOf) {
  /** @type {{ text: string, rows: Node[] }[]} */
  const days = [];
  for (const c of commits) {
    const row = rowOf(c);
    if (!matches(c, needle)) continue;
    const t = ms(c.date);
    const text = isNaN(t) ? 'Undated' : dateOf(t);
    if (!days.length || /** @type {{ text: string }} */ (days.at(-1)).text !== text) days.push({ text, rows: [] });
    /** @type {{ rows: Node[] }} */ (days.at(-1)).rows.push(row);
  }
  return days;
}

/**
 * A day's heading and the box of its commits.
 *
 * @param {Keep} keep
 * @param {string} text the day
 * @param {Node[]} rows
 */
function dayNodes(keep, text, rows) {
  const day = keep(text, () => {
    const list = el('ol.pr-commit-list');
    return { list, nodes: [el('h3.pr-commits-day.gh-timeline-head', { text: 'Commits on ' + text }), box(list)] };
  });
  arrange(day.list, rows);
  return day.nodes;
}

/**
 * The list of commits by day, with its filter. Each commit keeps its row.
 * @param {Draft} d
 * @param {string} suffix
 * @returns {CommitList}
 */
function commitList(d, suffix) {
  const section = /** @type {CommitList} */ (el('section.pr-commits', { 'aria-label': 'Commits' }));
  const days = el('div.gh-timeline.pr-commit-days');
  const round = keeper();
  /** @type {Comparison} */
  let data;
  /** @type {boolean} */
  let clone;
  const draw = () =>
    round((/** @type {Keep} */ keep) => {
      const needle = filter.input.value.trim().toLowerCase();
      const shown = byDay(data.commits, needle, (c) => keep(JSON.stringify([clone, c]), () => commitRow(d, c, clone, suffix)));
      arrange(
        days,
        shown.length
          ? shown.map(({ text, rows }) => dayNodes(keep, text, rows))
          : [sadNote(el('p.pr-none', { text: 'No commit matches.' }), 26)],
      );
    });
  const filter = /** @type {HTMLElement & { input: HTMLInputElement }} */ (
    searchInput({ placeholder: 'Filter commits', label: 'Filter commits', onInput: draw })
  );
  filter.input.setAttribute('data-pr-filter', '');
  filter.classList.add('pr-commits-filter');
  section.show = (/** @type {Comparison} */ next, /** @type {boolean} */ fromClone) => {
    data = next;
    clone = fromClone;
    arrange(section, [
      data.capped
        ? el('p.pr-truncated', {
            role: 'note',
            text: 'Showing the newest ' + data.commits.length + ' of ' + data.total.toLocaleString('en') + ' commits.',
          })
        : null,
      filter,
      days,
    ]);
    draw();
  };
  return section;
}

/**
 * What stands instead of the list, or null when there are commits. Where they
 * come from is said above the tabs, by the source line. With neither a clone
 * nor commits of its own, a draft's commits are unknown, not none.
 * @param {Comparison} data
 */
function noCommits(data) {
  const why = commitsFailure(data);
  /** @type {HTMLElement | null} */
  let note = null;
  if (data.commitsFrom === 'none' || (why && !data.commits.length)) {
    // (With a clone, commits from nowhere come with what failed.)
    note = el('p.pr-none.pr-commits-none', { text: why || 'Commits need a local clone' });
  } else if (!data.commits.length) {
    const text =
      data.commitsFrom === 'clone'
        ? data.compare.name + ' has no commits that ' + data.base.name + ' does not have.'
        : 'The draft lists no commits.';
    note = el('p.pr-none', { text });
  }
  note?.classList.add('pr-instead');
  return note && el('section.pr-commits', { 'aria-label': 'Commits' }, sadNote(note, 26));
}

/** @param {Commit} c */
function commitCard(c) {
  const card = el(
    'section.pr-commit-card.gh-box',
    { 'aria-label': 'Commit ' + c.short },
    el('div.gh-box-body', null, el('h3.pr-commit-subject', { text: c.subject, tabindex: '-1' })),
  );
  const inner = /** @type {HTMLElement} */ (card.querySelector('.gh-box-body'));
  if (c.body) inner.append(el('pre.pr-commit-body', { text: c.body }));
  const parents = (c.parents || []).map((/** @type {string} */ p) => p.slice(0, 7));
  const meta = authorLine(c);
  meta.classList.add('pr-commit-card-meta');
  meta.append(
    el(
      'span.pr-commit-ids.gh-spacer-left',
      null,
      parents.length ? plural(parents.length, 'parent', 'parents') + ' ' + parents.join(' + ') + ' · ' : 'no parent · ',
      'commit ',
      el('code', { text: c.short }),
      copyButton(c.id, 'Copy the commit id of ' + c.short),
    ),
  );
  inner.append(meta);
  return card;
}

/**
 * One commit with its files; its card takes the focus the first time it is
 * shown.
 * @param {Tab} tab
 * @param {Focus} focus
 * @param {Draft} d
 * @param {Route} route
 */
function commitPage(tab, focus, d, route) {
  const back = el(
    'a.pr-back.pr-commits-back',
    { href: '#/pr-previews/' + encodeURIComponent(d.id) + '/commits' + tab.suffix(route) },
    ghIcon('chevronLeft'),
    el('span', { text: 'All commits' }),
  );
  const out = el('div.pr-commit-page', null, back);
  const e = tab.answers.commit(d, /** @type {string} */ (route.sha));
  if (e.loading) {
    out.append(el('p.pr-loading', { role: 'status', text: 'Loading the commit…' }));
    return out;
  }
  if (e.failed) {
    out.append(tab.failure(e));
    return out;
  }
  const c = e.data.commit;
  out.append(commitCard(c), tab.filesView(e.data.diff, d.id));
  if (focus.sha !== c.id) {
    focus.sha = c.id;
    focusLater(() => document.querySelector('.pr-commit-subject'));
  }
  return out;
}

/**
 * The list; had is what the panel shows now, and a list takes the new commits.
 * @param {Tab} tab
 * @param {Focus} focus
 * @param {Draft} d
 * @param {Route} route
 * @param {CommitList} had
 */
function listPage(tab, focus, d, route, had) {
  if (focus.sha) {
    focus.back = focus.sha;
    focus.sha = '';
  }
  const cmp = tab.answers.compare(d, route.query);
  if (cmp.loading) return el('p.pr-loading', { role: 'status', text: 'Loading the commits…' });
  if (cmp.failed) return tab.failure(cmp);
  const none = noCommits(cmp.data);
  if (none) return none;
  const section = had && had.show ? had : commitList(d, tab.suffix(route));
  /** @type {Required<CommitList>} */ (section).show(cmp.data, cmp.data.commitsFrom === 'clone');
  if (focus.back) {
    const id = focus.back;
    focus.back = '';
    focusLater(() => document.querySelector('.pr-commit-row[data-id="' + id + '"] .pr-commit-title'));
  }
  return section;
}

/**
 * The Commits tab: the list, or one commit with its files, as the returned
 * function draws it. had is what the panel shows now.
 * @param {Tab} tab
 */
export function createCommitsTab(tab) {
  const focus = { sha: '', back: '' };
  return (/** @type {Draft} */ d, /** @type {Route} */ route, /** @type {CommitList} */ had) =>
    route.sha ? commitPage(tab, focus, d, route) : listPage(tab, focus, d, route, had);
}
