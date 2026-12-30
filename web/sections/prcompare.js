// PR previews: change a draft's base and compare, in GitHub's
// layout and the app's look. Used by prpreviews.js, which owns the draft
// page. The Commits tab is prcommits.js.
//
// The pickers are the two branch names in the sentence under the draft's
// title ("<author> wants to merge <compare> into <base>", as on GitHub's
// pull request pages): select menus with a filter field. They list the
// branches, remote-tracking branches, tags and recent commits of the
// draft's local clone, in groups, and accept a typed name or commit id. A
// pick lives only in the address
// (#/pr-previews/<id>/<tab>?base=...&compare=...), never anywhere else;
// "Reset to the draft's" removes it. Without a clone the names are plain,
// with a one-line explanation, Files changed shows the draft's
// own diff.patch and the Commits tab shows the draft's commits.json.
//
// Data (all read only, see docs/ARCHITECTURE.md):
//   GET /api/prdrafts/draft/<id>/refs            what the pickers offer
//   GET /api/prdrafts/draft/<id>/compare?base=&compare=
//                                               merge base, diff, commits
//   GET /api/prdrafts/draft/<id>/commit/<sha>    one commit and its files
//   GET /api/prdrafts/draft/<id>/source          where the content comes from
//
// Every text from the clone (names, subjects, messages, authors) is set
// as text, never as HTML.

import { el, arrange, same, asRecord, moreMatches } from '../app/util.js';
import { ghIcon, button, selectMenu, flash } from '../app/gh.js';
import { readResult } from '../app/store.js';
import { createCommitsTab, commitsFailure } from './prcommits.js';

const MAX_SHOWN = 60; // options shown per group while searching

// What the server answers (internal/prdrafts) and what the draft page passes.
/** @typedef {{ kind: string, name: string, value: string, id: string }} Ref */
/** @typedef {{ id: string, short: string, subject: string, author?: string, date?: string | null, body?: string, parents?: string[] }} Commit */
/** @typedef {{ configured: boolean, clone: boolean, problem: string, refs: Ref[], recent: Commit[] }} Refs */
/** @typedef {{ name: string, kind?: string, note?: string }} Side */
/** @typedef {import('./prpreviews.js').Diff} Diff */
/** @typedef {{ configured: boolean, problem: string, unrelated?: boolean, switch?: { which: 'base' | 'compare', from: string, to: string }, base: Side, compare: Side, diff: Diff | null, commits: Commit[], total: number, capped: boolean, commitsFrom: string, commitsNote?: string }} Comparison */
/** @typedef {{ configured: boolean, clone: boolean, problem?: string, name?: string, tip?: string, warnings?: { kind: string, text: string }[] }} Source */
/** @typedef {{ id: string, version: string | number, base: string, head: string }} Draft */
/** @typedef {{ base: string, compare: string }} Query */
/** @typedef {{ tab: string, query: Query, sha?: string }} Route */
/** @typedef {{ current: string, text?: string, suffix?: string, tip?: string, refs: Refs }} Pick_ */
/** @typedef {HTMLElement & { show(next: Pick_): void, said?: string }} Picker */
/** @typedef {HTMLElement & { show?(next: Comparison, fromClone: boolean): void }} CommitList */
/** @typedef {ReturnType<typeof createAnswers>} Answers */
/** @typedef {{ answers: Answers, go: (path: string) => void, branch: (name: string) => Node | string, focusPick: string }} Page */
/**
 * @template T
 * @typedef {(
 *   { loading: true, failed?: undefined, data?: undefined, sig?: undefined }
 *   | { loading?: undefined, failed: true, error: string, message: string, data?: undefined, sig: string }
 *   | { loading?: undefined, failed?: undefined, data: T, sig: string }
 * ) & { stale?: boolean, again?: boolean, answer?: import('../app/shell.js').Failure | null }} Entry
 */

/**
 * The pick in the address: the part after "?" of the raw hash (the shell
 * decodes the hash before splitting it, which would break names with "/").
 * @param {string} [hash]
 */
export function parseQuery(hash) {
  const raw = String(hash == null ? location.hash : hash);
  const i = raw.indexOf('?');
  const q = new URLSearchParams(i >= 0 ? raw.slice(i + 1) : '');
  return { base: q.get('base') || '', compare: q.get('compare') || '' };
}

/**
 * The pick as the address writes it, '' when there is none.
 * @param {Partial<Query>} [q]
 */
export function queryString(q) {
  const p = new URLSearchParams();
  if (q && q.base) p.set('base', q.base);
  if (q && q.compare) p.set('compare', q.compare);
  const s = p.toString();
  return s ? '?' + s : '';
}

/**
 * A name the server accepts (the same rules as prdrafts.RefOK).
 * @param {string} s
 */
function refOK(s) {
  if (!s || s.length > 255 || s[0] === '-' || s[0] === '/') return false;
  if (s.includes('..') || s.includes('@{') || s.includes('//') || s.endsWith('/') || s.endsWith('.')) return false;
  // Nothing below "!" (controls and the space), no DEL, none of git's marks.
  return ![...s].some((c) => c <= ' ' || c === '\x7f' || '~^:?*[\\'.includes(c));
}

/**
 * The server could not be reached (no answer, or a gateway's word for it):
 * the bar says that, so the page does not say it again. An answer that cannot
 * be read is an answer.
 * @param {{ status?: number }} err
 */
export function lostServer(err) {
  return err instanceof TypeError || (!!err.status && err.status >= 502 && err.status <= 504);
}

/**
 * The items of a picker for what was typed: remote-tracking branches
 * first (what GitHub compares against), then the clone's local branches,
 * tags and recent commits, each group labelled; what was typed can be
 * used as it is (a commit id, or a name the lists do not show).
 * @param {Refs} refs
 * @param {string} current
 * @param {string} text
 */
function pickerItems(refs, current, text) {
  const needle = text.toLowerCase();
  const groups = [
    ['remote', 'Remote-tracking branches', 'branch'],
    ['branch', 'Local branches', 'branch'],
    ['tag', 'Tags', 'tag'],
  ];
  /** @type {{ value: string, text: string, detail?: string, group: string, icon?: string, disabled?: boolean }[]} */
  const out = [];
  let exact = false;
  const add = (
    /** @type {string} */ title,
    /** @type {string} */ icon,
    /** @type {{ value: string, name: string, hint: string }[]} */ items,
  ) => {
    const hits = items.filter(
      (it) =>
        !needle ||
        it.name.toLowerCase().includes(needle) ||
        it.hint.toLowerCase().includes(needle) ||
        (it.value.length >= 40 && it.value.startsWith(needle)),
    );
    for (const it of hits.slice(0, MAX_SHOWN)) {
      if (it.name === text || it.value === text) exact = true;
      out.push({ value: it.value, text: it.name, detail: it.hint, group: title, icon });
    }
    const more = moreMatches(hits.length - MAX_SHOWN);
    if (hits.length > MAX_SHOWN) out.push({ value: '', text: more, group: title, disabled: true });
  };
  for (const [kind, title, icon] of groups) {
    add(
      title,
      icon,
      refs.refs.filter((r) => r.kind === kind).map((r) => ({ value: r.value, name: r.name, hint: r.id.slice(0, 7) })),
    );
  }
  add(
    'Recent commits',
    'commit',
    refs.recent.map((c) => ({ value: c.id, name: c.short, hint: c.subject })),
  );
  if (text && !exact) {
    if (refOK(text)) {
      out.push({
        value: text,
        text: 'Use “' + text + '”',
        detail: /^[0-9a-f]{7,64}$/i.test(text) ? 'a commit id' : 'a branch, tag or commit',
        group: 'Typed',
        icon: 'search',
      });
    } else {
      out.push({ value: '', text: '“' + text + '” is not a branch, tag or commit name', group: 'Typed', disabled: true });
    }
  }
  return out;
}

/**
 * A button with its menu (a combobox with a listbox);
 * show({ current, text, suffix, tip, refs }) says what it names and offers,
 * and leaves an open menu open.
 * @param {'base' | 'compare'} which
 * @param {(value: string) => void} onPick
 */
export function picker(which, onPick) {
  const wrap = /** @type {Picker} */ (el('div.pr-pick', { 'data-which': which }));
  const btn = button({ icon: 'branch', caret: true });
  btn.id = 'pr-pick-' + which;
  btn.classList.add('pr-pick-btn');
  const value = el('span.pr-pick-value');
  /** @type {HTMLElement} */ (btn.querySelector('.gh-caret')).before(el('span.pr-pick-label', { text: which + ':' }), value);
  // Not typed as null: show() sets it before the menu can offer anything.
  /** @type {Pick_} */ let o;
  /** @param {boolean} [byReader] */
  const offer = (byReader) =>
    menu.setItems(pickerItems(o.refs, o.current, /** @type {HTMLInputElement} */ (menu.filterInput).value.trim()), { byReader });
  const menu = selectMenu({
    // The base is the last name of its sentence: its menu opens leftwards.
    align: which === 'base' ? 'right' : '',
    button: btn,
    title: 'Change the ' + which,
    filter: true,
    filterPlaceholder: 'Find a branch, tag or commit, or type a commit id',
    emptyText: 'Nothing found',
    onOpen: () => offer(true),
    onSelect: onPick,
  });
  /** @type {HTMLInputElement} */ (menu.filterInput).addEventListener('input', () => offer(true));
  /** @type {HTMLInputElement} */ (menu.filterInput).setAttribute('aria-label', 'Find a ' + which + ' branch, tag or commit');
  wrap.append(menu.root);
  wrap.show = (/** @type {Pick_} */ next) => {
    const said = JSON.stringify(next);
    if (wrap.said === said) return;
    wrap.said = said;
    o = next;
    btn.setAttribute(
      'aria-label',
      which + ': ' + (o.text || 'none') + (o.suffix ? ' (at ' + o.suffix.slice(1) + ')' : '') + '. Change the ' + which,
    );
    value.replaceChildren(o.text || '…', ...(o.suffix ? [el('span.pr-pick-at', { text: o.suffix })] : []));
    // The whole name, should a narrow line have to cut it.
    btn.title = o.tip || o.text || '';
    const hit = o.refs.refs.find((r) => r.name === o.current || r.value === o.current);
    menu.setValue(hit ? hit.value : o.current);
    offer();
  };
  return wrap;
}

/**
 * @template T
 * @param {Map<string, Entry<T>>} map
 * @param {string} key
 * @param {Entry<T>} value
 */
function remember(map, key, value) {
  map.set(key, value);
  while (map.size > 24) map.delete(/** @type {string} */ (map.keys().next().value));
}

/**
 * The good answer to the same question about an earlier version of the draft.
 * @template T
 * @param {Map<string, Entry<T>>} map
 * @param {string} key
 * @returns {Entry<T> | undefined}
 */
function olderOf(map, key) {
  const asked = (/** @type {string} */ k) =>
    k
      .split('@')
      .filter((_, i) => i !== 1)
      .join('@');
  const hit = [...map].reverse().find(([k, e]) => e.data && asked(k) === asked(key));
  return hit && { data: /** @type {T} */ (hit[1].data), sig: /** @type {string} */ (hit[1].sig) };
}

/**
 * @template T
 * @param {any} data
 * @returns {Entry<T>}
 */
function answered(data) {
  return data && data.error
    ? { failed: true, error: data.error, message: data.error, sig: 'e' + data.error }
    : { data, sig: JSON.stringify(data) };
}

/**
 * No answer: error is empty when the server was lost. An answer that is an
 * error is kept as every page says one (answerOf), with no status code.
 * @template T
 * @param {AppContext} app
 * @param {{ status?: number, message: string }} err
 * @param {string} notFound
 * @returns {{ lost: boolean, entry: Entry<T> }}
 */
function unanswered(app, err, notFound) {
  const gone = err.status === 404;
  const lost = !gone && lostServer(err);
  const answer = gone || lost ? null : app.answerOf(err, 'It could not be loaded');
  const said = answer ? [answer.title, answer.reason].filter(Boolean).join(': ') : '';
  const error = gone ? notFound : said;
  return { lost, entry: { failed: true, again: !gone, message: err.message, error, answer, sig: 'e' + err.message + '\n' + error } };
}

/**
 * An entry is { loading }, { data } or { failed, error, message }; sig is what
 * was answered, so that any other answer is drawn.
 * @template T
 * @param {{ app: AppContext, rerender: () => void }} server
 * @param {Map<string, Entry<T>>} map
 * @param {{ id: string, key: string, url: string, notFound: string }} question
 * @returns {Entry<T>}
 */
function load({ app, rerender }, map, { id, key, url, notFound }) {
  const had = map.get(key);
  if (had && !had.stale) return had;
  // What was answered is shown as it was until the new answer is in, of a
  // new version of the draft too.
  const entry = had || olderOf(map, key) || /** @type {Entry<T>} */ ({ loading: true });
  if (had) had.stale = false;
  else remember(map, key, entry);
  app
    .fetchJSON(url)
    .then(asRecord)
    .then(
      (data) => {
        remember(map, key, answered(data));
        readResult('pr-previews/compare', '', id);
      },
      (err) => {
        const { lost, entry: kept } = /** @type {{ lost: boolean, entry: Entry<T> }} */ (unanswered(app, err, notFound));
        remember(map, key, kept);
        // The bar tells of this answer: an earlier lost server is over.
        readResult('pr-previews/compare', lost ? err.message : '', id);
      },
    )
    .then(rerender);
  return entry;
}

/**
 * The pick of the address. (A name equal to the draft's own is kept: picked
 * by hand it means that very branch, the local one included, while the
 * draft's own default prefers its remote-tracking branch.)
 * @param {Query} query
 */
function pickOf(query) {
  return { base: query.base, compare: query.compare };
}

/** @param {Query} query */
function picked(query) {
  return !!(query.base || query.compare);
}

/**
 * What is asked about a draft's clone, each question once.
 * @param {{ app: AppContext, rerender: () => void }} server
 */
function createAnswers(server) {
  /** @type {Map<string, Entry<Refs>>} */
  const refs = new Map();
  /** @type {Map<string, Entry<Comparison>>} */
  const comparisons = new Map();
  /** @type {Map<string, Entry<{ commit: Commit, diff: Diff }>>} */
  const commits = new Map();
  /** @type {Map<string, Entry<Source>>} */
  const sources = new Map(); // where the content comes from
  /** @type {Map<string, Entry<any>>[]} */
  const all = [refs, comparisons, commits, sources];
  /**
   * Gives the answer held for a question, and asks it when there is none.
   *
   * @template T
   * @param {Map<string, Entry<T>>} map
   * @param {Draft} d
   * @param {string} asked what tells this question from the others of the map
   * @param {string} path
   * @param {string} [notFound] what is said when the server has none
   */
  const ask = (map, d, asked, path, notFound = 'The draft is gone.') => {
    const url = '/api/prdrafts/draft/' + encodeURIComponent(d.id) + path;
    return load(server, map, { id: d.id, key: d.id + '@' + d.version + asked, url, notFound });
  };
  return {
    refs: (/** @type {Draft} */ d) => ask(refs, d, '', '/refs'),
    compare(/** @type {Draft} */ d, /** @type {Query} */ query) {
      const qs = new URLSearchParams(pickOf(query)).toString();
      return ask(comparisons, d, '@' + qs, '/compare?' + qs);
    },
    source: (/** @type {Draft} */ d) => ask(sources, d, '', '/source'),
    commit: (/** @type {Draft} */ d, /** @type {string} */ sha) =>
      ask(commits, d, '@' + sha, '/commit/' + encodeURIComponent(sha), 'This commit is not in the clone.'),
    // The server answers again: what could not be had is asked once more.
    retry() {
      for (const map of all) {
        for (const e of map.values()) if (e.again) e.stale = true;
      }
    },
    /** Refresh asks again; what was answered stays until the answer is in. */
    stale(/** @type {string} */ id) {
      for (const map of all) {
        for (const [k, e] of map) if (k.startsWith(id + '@')) e.stale = true;
      }
    },
    /**
     * Opening a draft asks the clone again (a branch may have been fetched
     * into it, or git may have been slow the last time).
     */
    forget(/** @type {string} */ id) {
      for (const map of all) {
        for (const k of [...map.keys()]) if (k.startsWith(id + '@')) map.delete(k);
      }
    },
  };
}

/**
 * Returns the cache key word representing an entry's current state.
 * @param {Entry<unknown>} e
 */
export function stateWord(e) {
  return e.loading ? 'l' : e.sig;
}

/**
 * Why a configured clone cannot be read, or ''.
 * @param {Source | undefined} x
 */
function lostClone(x) {
  return x && x.configured && !x.clone ? 'Local clone ' + x.name + ' cannot be read: ' + String(x.problem || '').replace(/\.$/, '') : '';
}

// What a draft without a clone cannot show, said where the clone's line stands.
// The commits and files beside it are the draft's own.
const NO_CLONE = 'Other branches cannot be compared';

/**
 * @param {HTMLElement} text
 * @param {Source} source
 * @param {string} lost
 */
function fillSource(text, source, lost) {
  if (!source.configured) {
    text.textContent = NO_CLONE;
    text.classList.add('pr-compare-off');
  } else if (!source.clone) text.textContent = lost;
  else
    text.append(
      'From your local clone ',
      el('strong.pr-source-name', { text: source.name }),
      ...(source.tip ? [' at ', el('code.pr-source-sha', { text: source.tip })] : []),
    );
}

/** @param {{ kind: string, text: string }} w */
function sourceWarning(w) {
  return el(
    'p.pr-source-warn.pr-source-' + w.kind,
    { tabindex: '0', role: 'note', 'aria-label': w.text },
    ghIcon('alert'),
    el('span.pr-source-warn-text', { text: w.text }),
  );
}

/**
 * "From your local clone <name> at <sha>" and, in amber, what may make the
 * preview differ from the clone (one line each; the tooltip explains). A
 * source that cannot be read also says why in the bar's status.
 * @param {Entry<Source>} s
 * @param {string} id
 * @param {boolean | undefined} quiet
 */
function sourceBar(s, id, quiet) {
  const row = el('div.pr-source');
  const text = el('span.pr-source-text', { role: 'status' });
  const x = s.data;
  const lost = lostClone(x);
  if (s.loading) text.textContent = 'Reading the local clone…';
  else {
    readResult('pr-previews/source', s.failed ? s.message : lost, id);
    if (s.failed) text.textContent = quiet ? '' : s.error;
    else fillSource(text, /** @type {Source} */ (x), lost);
  }
  row.append(text);
  const out = el('div.pr-source-wrap', null, row);
  for (const w of (x && x.warnings) || []) out.append(sourceWarning(w));
  return out;
}

/**
 * Renders a styled comparison notice or error banner.
 * @param {string} text
 * @param {'info' | 'warn' | 'error' | 'success'} kind
 * @param {string} role
 */
export function problem(text, kind, role) {
  const f = flash({ kind, text });
  f.classList.add('pr-compare-problem');
  f.setAttribute('role', role);
  return f;
}

/**
 * The body's word on what could not be had; none when the server was lost.
 * retry asks for it again.
 * @param {AppContext} app
 * @param {() => void} retry
 * @returns {(e: { error: string, answer?: import('../app/shell.js').Failure | null }) => HTMLElement}
 */
export function failureView(app, retry) {
  return (e) => {
    if (e.answer) return app.lostState(retry, e.answer);
    return e.error ? problem(e.error, 'error', 'alert') : el('div.pr-lost');
  };
}

/**
 * Whether the tab's body says what could not be had; the lines above the tabs
 * then leave it to the body.
 * @param {Answers} answers
 * @param {Draft} d
 * @param {Route} route
 */
function bodySays(answers, d, route) {
  if (route.tab === 'description' || (route.tab === 'files' && !picked(route.query))) return false;
  if (route.sha) return !!answers.commit(d, route.sha).failed;
  const cmp = answers.compare(d, route.query);
  if (cmp.failed) return true;
  if (!cmp.data) return false;
  if (route.tab === 'files') return !cmp.data.diff;
  return !cmp.data.commits.length && !!commitsFailure(cmp.data);
}

/**
 * The draft's page in the address, without a pick.
 * @param {Draft} d
 * @param {Route} route
 */
function pathOf(d, route) {
  return encodeURIComponent(d.id) + (route.tab === 'description' ? '' : '/' + route.tab);
}

/**
 * Puts a picked name in the address.
 * @param {Page} page
 * @param {Draft} d
 * @param {Route} route
 */
function pickFor(page, d, route) {
  return (/** @type {'base' | 'compare'} */ which) => (/** @type {string} */ value) => {
    const next = pickOf(route.query);
    next[which] = value;
    page.focusPick = which;
    page.go(pathOf(d, route) + queryString(next));
  };
}

/**
 * @param {Draft} d
 * @param {'base' | 'compare'} which
 */
function ownName(d, which) {
  return which === 'base' ? d.base : d.head;
}

/**
 * The name of the base or compare as picked, else as compared.
 * @param {Draft} d
 * @param {Query} query
 * @param {'base' | 'compare'} which
 * @param {Entry<Comparison>} cmp
 */
function shownName(d, query, which, cmp) {
  if (query[which]) return query[which];
  const c = cmp.data && cmp.data[which];
  return c && c.name ? c.name : ownName(d, which);
}

/**
 * What a picker says: the branch's name, never a bare commit or a remote
 * prefix (kept in the tooltip); a draft branch missing from the clone is shown
 * pinned to its commit.
 * @param {Draft} d
 * @param {Query} query
 * @param {'base' | 'compare'} which
 * @param {Entry<Comparison>} cmp
 * @returns {{ text: string, suffix?: string, tip?: string }}
 */
function faceOf(d, query, which, cmp) {
  const c = cmp.data && cmp.data[which];
  if (query[which] || !c || !c.name) return { text: shownName(d, query, which, cmp) };
  const own = ownName(d, which);
  if (c.kind === 'remote') return { text: own, tip: c.name };
  if (c.kind !== 'commit') return { text: c.name };
  const sha = String(c.name).slice(0, 7);
  return { text: own, suffix: '@' + sha, tip: own + ' is not in the clone: pinned to commit ' + sha };
}

/**
 * What the server notes about the two sides, behind a small icon.
 * @param {Entry<Comparison>} cmp
 */
function noteIcon(cmp) {
  const said =
    (cmp.data &&
      [cmp.data.base, cmp.data.compare]
        .map((s) => s && s.note)
        .filter(Boolean)
        .join(' ')) ||
    '';
  return said ? el('span.pr-compare-info', { tabindex: '0', role: 'img', title: said, 'aria-label': said }, ghIcon('info')) : null;
}

/**
 * @param {Draft} d
 * @param {() => void} onClick
 */
function resetButton(d, onClick) {
  const reset = button({
    text: 'Reset to the draft’s',
    icon: 'history',
    small: true,
    kind: 'invisible',
    tip: 'Back to ' + d.base + ' ← ' + d.head,
  });
  reset.classList.add('pr-compare-reset');
  reset.setAttribute('title', 'Back to ' + d.base + ' ← ' + d.head);
  reset.addEventListener('click', onClick);
  return reset;
}

/**
 * The rest of the sentence "<author> wants to merge <compare> into <base>":
 * the one place that names the branches. With a clone the names are the
 * pickers. out is the sentence as shown, or a new element.
 * @param {Page} page
 * @param {Draft} d
 * @param {Route} route
 * @param {HTMLElement} out
 */
function mergeSentence(page, d, route, out) {
  const refs = page.answers.refs(d);
  const cmp = page.answers.compare(d, route.query);
  const ready = refs.data && refs.data.clone;
  // With no clone configured a pick is not compared: the draft's own are.
  const ignored = refs.data && !refs.data.configured;
  const pickTo = pickFor(page, d, route);
  const named = (/** @type {'base' | 'compare'} */ which) => {
    if (!ready) return page.branch(ignored ? ownName(d, which) : faceOf(d, route.query, which, cmp).text);
    const pick = /** @type {Picker} */ (out.querySelector('.pr-pick[data-which="' + which + '"]') || picker(which, pickTo(which)));
    const current = shownName(d, route.query, which, cmp);
    pick.show({ current, ...faceOf(d, route.query, which, cmp), refs: /** @type {Refs} */ (refs.data) });
    return pick;
  };
  // "into" goes to the next line together with the name it leads to.
  const into = out.querySelector('.pr-into') || el('span.pr-into');
  arrange(into, ['into ', named('base')]);
  const info = noteIcon(cmp);
  const reset = picked(route.query)
    ? resetButton(d, () => {
        page.focusPick = 'base';
        page.go(pathOf(d, route));
      })
    : null;
  arrange(out, [
    ' wants to merge ',
    named('compare'),
    ' ',
    into,
    same(out.querySelector('.pr-compare-info'), info),
    same(out.querySelector('.pr-compare-reset'), reset),
  ]);
  return out;
}

/**
 * The source line says what no clone leaves out; it is said here only when that
 * line cannot. A configured clone that cannot be read is said by that line;
 * only when it reads it fine is the reason said here.
 * @param {Refs} refs
 * @param {Entry<Source>} src
 */
function noCloneNote(refs, src) {
  const s = src.data;
  if (!refs.configured) {
    if (src.loading || (s && !s.configured)) return null;
    return el('p.pr-compare-note.pr-compare-off', { text: NO_CLONE });
  }
  if (s && s.configured && !s.clone) return null;
  return el('p.pr-compare-note.pr-compare-off', { text: 'The local clone cannot be read: ' + refs.problem });
}

/**
 * What there is to say about the clone under the sentence, if anything.
 * @param {Entry<Refs>} refs
 * @param {Entry<Source>} src
 * @param {boolean} said by the tab's body
 */
function cloneNote(refs, src, said) {
  if (refs.loading) return el('p.pr-compare-note', { role: 'status', text: 'Reading the branches of the local clone…' });
  if (refs.failed) return refs.error && !said ? el('p.pr-compare-note', { text: refs.error }) : null;
  return refs.data.clone ? null : noCloneNote(refs.data, src);
}

/**
 * The switch the server offers to a branch that shares history.
 * @param {{ which: 'base' | 'compare', from: string, to: string }} sw
 * @param {string} other the name of the other side
 * @param {(value: string) => void} onPick
 */
export function switchOffer(sw, other, onPick) {
  const use = button({ text: 'Use ' + sw.to + ' instead', small: true });
  use.classList.add('pr-compare-switch');
  use.addEventListener('click', () => onPick(sw.to));
  const why = 'The local branch ' + sw.from + ' shares no history with ' + other + '; its remote-tracking branch ' + sw.to + ' does. ';
  return el('p.pr-compare-note.pr-compare-offer', null, why, use);
}

/**
 * Two sides with no common ancestor: said, with the switch if there is one.
 * @param {Comparison} data
 * @param {(which: 'base' | 'compare') => string} name
 * @param {(which: 'base' | 'compare') => (value: string) => void} pickTo
 */
function unrelatedNotes(data, name, pickTo) {
  const text = name('base') + ' and ' + name('compare') + ' have no common ancestor: Files changed shows every difference between them.';
  /** @type {HTMLElement[]} */
  const out = [problem(text, 'warn', 'note')];
  const sw = data.switch;
  if (sw && (sw.which === 'base' || sw.which === 'compare'))
    out.push(switchOffer(sw, name(sw.which === 'base' ? 'compare' : 'base'), pickTo(sw.which)));
  return out;
}

/**
 * After a pick or a reset the focus goes back to the picker; without a clone
 * there is none, and it goes to the sentence's place.
 * @param {Page} page
 */
function focusPicked(page) {
  const which = page.focusPick;
  if (!which) return;
  page.focusPick = '';
  setTimeout(() => {
    const b = document.getElementById('pr-pick-' + which) || /** @type {HTMLElement | null} */ (document.querySelector('.pr-state-line'));
    if (b) b.focus();
  }, 0);
}

/**
 * What goes under that sentence: the source of the content and what there is
 * to say about the comparison.
 * @param {Page} page
 * @param {Draft} d
 * @param {Route} route
 */
function compareBar(page, d, route) {
  const refs = page.answers.refs(d);
  const cmp = page.answers.compare(d, route.query);
  const said = bodySays(page.answers, d, route);
  const src = page.answers.source(d);
  // One failure is said once: by the body, else by the branches' note, else
  // by the source line.
  const bar = el('div.pr-compare', null, sourceBar(src, d.id, said || refs.failed));
  const notes = el('div.pr-compare-notes');
  const note = cloneNote(refs, src, said);
  if (note) notes.append(note);
  if (cmp.data) {
    if (cmp.data.problem && !said && refs.data && refs.data.clone) notes.append(problem(cmp.data.problem, 'error', 'alert'));
    const name = (/** @type {'base' | 'compare'} */ which) => shownName(d, route.query, which, cmp);
    if (cmp.data.unrelated) notes.append(...unrelatedNotes(cmp.data, name, pickFor(page, d, route)));
  }
  if (notes.childNodes.length) bar.append(notes);
  focusPicked(page);
  return bar;
}

/**
 * The Files changed panel when a pick is made; null: show the draft's.
 * @param {Answers} answers
 * @param {{ filesView: (diff: Diff, scope: string) => Node, failure: ReturnType<typeof failureView> }} show
 * @param {Draft} d
 * @param {Route} route
 */
function filesPanel(answers, { filesView, failure }, d, route) {
  if (!picked(route.query)) return null;
  const refs = answers.refs(d);
  if (refs.data && !refs.data.configured) return null;
  const cmp = answers.compare(d, route.query);
  if (cmp.loading) return el('p.pr-loading', { role: 'status', text: 'Comparing in the local clone…' });
  if (cmp.failed) return failure(cmp);
  if (!cmp.data.diff) return problem('Cannot compare: ' + (cmp.data.problem || 'the clone cannot be read.'), 'error', 'alert');
  return filesView(cmp.data.diff, d.id);
}

/**
 * The pickers, the comparisons and single commits of the draft page: asks for
 * their data and draws them. rerender draws the open draft again (data
 * arrived), filesView is the Files changed view of a diff, go sets the address
 * to '#/pr-previews/' + path, branch is a branch's name as the page shows it.
 * @param {{
 *   app: AppContext,
 *   rerender: () => void,
 *   filesView: (diff: Diff, scope: string) => Node,
 *   go: (path: string) => void,
 *   branch: (name: string) => Node | string,
 * }} options
 */
export function createCompare({ app, rerender, filesView, go, branch }) {
  const answers = createAnswers({ app, rerender });
  const page = { answers, go, branch, focusPick: '' };
  const suffix = (/** @type {Route} */ route) => queryString(pickOf(route.query));
  const failure = failureView(app, () => {
    answers.retry();
    rerender();
  });
  return {
    retry: answers.retry,
    stale: answers.stale,
    forget: answers.forget,

    /**
     * What the Files changed or Commits panel shows of the clone; null when
     * it shows the draft's own files.
     */
    panelKey(/** @type {Draft} */ d, /** @type {Route} */ route) {
      if (route.tab === 'commits') return stateWord(route.sha ? answers.commit(d, route.sha) : answers.compare(d, route.query));
      const refs = answers.refs(d);
      if (!picked(route.query) || (refs.data && !refs.data.configured)) return null;
      return stateWord(answers.compare(d, route.query));
    },

    /**
     * What is loaded for the draft as shown (the page draws again when it
     * changes).
     */
    key(/** @type {Draft} */ d, /** @type {Route} */ route) {
      const parts = [stateWord(answers.refs(d)), stateWord(answers.compare(d, route.query)), stateWord(answers.source(d))];
      if (route.tab === 'commits' && route.sha) parts.push(stateWord(answers.commit(d, route.sha)));
      return parts.join('\n') + suffix(route);
    },

    merge: (/** @type {Draft} */ d, /** @type {Route} */ route, /** @type {HTMLElement} */ out) => mergeSentence(page, d, route, out),
    bar: (/** @type {Draft} */ d, /** @type {Route} */ route) => compareBar(page, d, route),
    filesPanel: (/** @type {Draft} */ d, /** @type {Route} */ route) => filesPanel(answers, { filesView, failure }, d, route),
    commitsPanel: createCommitsTab({ answers, filesView, suffix, failure }),

    /** The Files changed counter: the comparison's, or null for the draft's. */
    fileCount(/** @type {Draft} */ d, /** @type {Route} */ route) {
      if (!picked(route.query)) return null;
      const cmp = answers.compare(d, route.query);
      const diff = cmp.data && cmp.data.diff;
      return diff ? diff.files.length + (diff.moreFiles || 0) : '';
    },

    /** The Commits counter (null while unknown). */
    commitCount(/** @type {Draft} */ d, /** @type {Route} */ route) {
      const cmp = answers.compare(d, route.query);
      if (!cmp.data) return null;
      // Unknown (no clone, no commits.json): no number rather than a 0.
      return !cmp.data.commitsFrom || cmp.data.commitsFrom === 'none' ? null : cmp.data.total;
    },
  };
}
