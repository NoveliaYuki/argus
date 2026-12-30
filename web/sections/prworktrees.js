// PR previews: direct project, repository, worktree, and branch browsing.
// Reuses the branch pickers (prcompare.js), Files changed view (prfiles.js),
// and Commits tab (prcommits.js) so configured repositories can be reviewed
// even when no draft files exist.

import { el, arrange, asRecord, prefs } from '../app/util.js';
import { ghIcon, button, selectMenu, tabs as navTabs, blankslate } from '../app/gh.js';
import { picker, failureView, lostServer, problem, stateWord, switchOffer } from './prcompare.js';
import { createCommitsTab, commitsFailure } from './prcommits.js';

/** @typedef {import('./prpreviews.js').Page} Page */
/** @typedef {import('./prpreviews.js').Diff} Diff */
/** @typedef {import('./prcompare.js').Refs} Refs */
/** @typedef {import('./prcompare.js').Comparison} Comparison */
/** @typedef {import('./prcompare.js').Source} Source */
/** @typedef {{ id: string, name: string, branch?: string, head?: string, short?: string, detached?: boolean, bare?: boolean, locked?: boolean, prunable?: boolean, dirty?: boolean | null, current?: boolean }} Worktree */
/** @typedef {{ repo: string, name: string, clone: boolean, problem?: string, defaultBase?: string, worktrees: Worktree[], sample?: boolean }} RepoInfo */
/** @typedef {{ repo: string, worktree: string, base: string, compare: string }} RepoQuery */
/** @typedef {{ loading?: boolean, failed?: boolean, error?: string, data?: any, sig?: string, stale?: boolean }} CacheEntry */
/** @typedef {{ repo: string, worktree: string, base: string, compare: string, tab: 'files' | 'commits', sha: string }} Selection */
/** @typedef {{ app: any, rerender: () => void, filesView: (diff: Diff, scope: string) => Node, go: (path: string) => void, store: ReturnType<typeof createRepoStore>, sel: Selection, failure: ReturnType<typeof failureView>, lastKey: string }} WorktreeState */

/** Route segment used for direct repository/worktree reviews (never a valid draft id). */
export const REPO_ROUTE = '_repo';

/**
 * Parses repo, worktree, base, and compare query parameters from the hash.
 * @param {string} [hash]
 * @returns {RepoQuery}
 */
export function parseRepoQuery(hash) {
  const raw = String(hash == null ? location.hash : hash);
  const i = raw.indexOf('?');
  const q = new URLSearchParams(i >= 0 ? raw.slice(i + 1) : '');
  return {
    repo: q.get('repo') || '',
    worktree: q.get('worktree') || '',
    base: q.get('base') || '',
    compare: q.get('compare') || '',
  };
}

/**
 * Serializes a repository query to a hash query string.
 * @param {Partial<RepoQuery>} q
 */
export function repoQueryString(q) {
  const p = new URLSearchParams();
  if (q.repo) p.set('repo', q.repo);
  if (q.worktree) p.set('worktree', q.worktree);
  if (q.base) p.set('base', q.base);
  if (q.compare) p.set('compare', q.compare);
  const s = p.toString();
  return s ? '?' + s : '';
}

const lower = (/** @type {string} */ s) => String(s || '').toLowerCase();

/**
 * Groups repositories under configured projects (from the snapshot's teams).
 * @param {any} app
 * @param {RepoInfo[]} repos
 */
function repoMenuItems(app, repos) {
  const snap = app.store && app.store.snapshot;
  const teams = /** @type {any[]} */ ((snap && snap.teams) || []).filter((t) => t.project);
  const byRepo = new Map();
  for (const t of teams) for (const r of t.repos || []) byRepo.set(lower(r), t);
  const hasProject = repos.some((r) => byRepo.has(lower(r.repo)));
  return repos.map((r) => {
    const t = byRepo.get(lower(r.repo));
    const n = (r.worktrees || []).length;
    return {
      value: r.repo,
      text: r.repo,
      detail: r.clone ? (n === 1 ? '1 worktree' : n + ' worktrees') : 'unreadable',
      group: hasProject ? (t ? t.label || t.key : 'Other') : '',
      icon: 'repo',
    };
  });
}

/**
 * Formats a concise human label for a worktree selector option.
 * @param {Worktree} wt
 */
function worktreeLabel(wt) {
  if (wt.branch) return wt.name + ' (' + wt.branch + ')';
  if (wt.detached) return wt.name + ' (detached' + (wt.short ? ' @' + wt.short : '') + ')';
  if (wt.bare) return wt.name + ' (bare)';
  return wt.name;
}

/**
 * Formats the secondary detail shown beside a worktree option.
 * @param {Worktree} wt
 */
function worktreeDetail(wt) {
  const parts = [];
  if (wt.dirty === true) parts.push('dirty');
  if (wt.locked) parts.push('locked');
  if (wt.prunable) parts.push('prunable');
  if (wt.current) parts.push('current');
  if (!parts.length && wt.short) parts.push(wt.short);
  return parts.join(' · ');
}

/**
 * Picks the best default worktree for a repository.
 * @param {RepoInfo} info
 * @param {string} preferred
 */
function chooseWorktree(info, preferred) {
  const list = info.worktrees || [];
  if (!list.length) return null;
  return list.find((w) => w.id === preferred) || list.find((w) => w.current && !w.bare) || list.find((w) => !w.bare) || list[0];
}

/**
 * Returns the compare ref corresponding to a worktree.
 * @param {Worktree | null} wt
 * @param {string} fallback
 */
function compareRefOf(wt, fallback) {
  return wt ? wt.branch || wt.head || fallback : fallback;
}

/**
 * Fetches JSON into a bounded map cache and triggers rerender on settle.
 * @param {any} app
 * @param {() => void} rerender
 * @param {Map<string, CacheEntry>} map
 * @param {string} key
 * @param {string} url
 * @returns {CacheEntry}
 */
function cachedFetch(app, rerender, map, key, url) {
  const had = map.get(key);
  if (had && !had.stale) return had;
  const entry = had ? Object.assign(had, { stale: false }) : { loading: true };
  if (!had) {
    map.set(key, entry);
    while (map.size > 32) map.delete(/** @type {string} */ (map.keys().next().value));
  }
  app
    .fetchJSON(url)
    .then(asRecord)
    .then(
      (data) => {
        const next = data && data.error ? { failed: true, error: data.error, sig: 'e' + data.error } : { data, sig: JSON.stringify(data) };
        map.set(key, next);
      },
      (err) => {
        const msg = lostServer(err) ? 'Could not reach the server.' : err.message || 'Could not load repository data.';
        map.set(key, { failed: true, error: msg, sig: 'e' + msg });
      },
    )
    .then(rerender);
  return entry;
}

/**
 * Manages cached read-only queries for direct repo/worktree browsing.
 * @param {{ app: any, rerender: () => void }} ctx
 */
function createRepoStore({ app, rerender }) {
  /** @type {Map<string, CacheEntry>} */
  const reposMap = new Map();
  /** @type {Map<string, CacheEntry>} */
  const refs = new Map();
  /** @type {Map<string, CacheEntry>} */
  const compares = new Map();
  /** @type {Map<string, CacheEntry>} */
  const commits = new Map();
  /** @type {Map<string, CacheEntry>} */
  const sources = new Map();
  const load = (/** @type {Map<string, CacheEntry>} */ m, /** @type {string} */ k, /** @type {string} */ u) =>
    cachedFetch(app, rerender, m, k, u);
  return {
    repos: () => load(reposMap, 'list', '/api/prdrafts/repos'),
    refs: (/** @type {string} */ repo) => load(refs, repo, '/api/prdrafts/repo/refs?repo=' + encodeURIComponent(repo)),
    compare: (/** @type {string} */ repo, /** @type {string} */ base, /** @type {string} */ compare) => {
      const qs = new URLSearchParams({ repo, base, compare }).toString();
      return load(compares, qs, '/api/prdrafts/repo/compare?' + qs);
    },
    source: (/** @type {string} */ repo, /** @type {string} */ compare) => {
      const qs = new URLSearchParams({ repo, compare }).toString();
      return load(sources, qs, '/api/prdrafts/repo/source?' + qs);
    },
    commit: (/** @type {string} */ repo, /** @type {string} */ sha) => {
      const qs = new URLSearchParams({ repo }).toString();
      return load(commits, repo + '@' + sha, '/api/prdrafts/repo/commit/' + encodeURIComponent(sha) + '?' + qs);
    },
    stale() {
      for (const m of [reposMap, refs, compares, commits, sources]) for (const e of m.values()) e.stale = true;
    },
  };
}

/**
 * Builds the selector controls for project/repository and worktree.
 * @param {{ repos: RepoInfo[], active: RepoInfo, wt: Worktree | null, app: any, onRepo: (repo: string) => void, onWorktree: (wt: Worktree) => void }} ctx
 */
function buildSelectors({ repos, active, wt, app, onRepo, onWorktree }) {
  const repoMenu = selectMenu({
    button: { text: active.repo, icon: 'repo', caret: true, label: 'Select project or repository' },
    title: 'Project / repository',
    filter: repos.length > 6,
    filterPlaceholder: 'Filter repositories',
    items: repoMenuItems(app, repos),
    value: active.repo,
    onSelect: onRepo,
  });
  repoMenu.root.classList.add('pr-wt-menu', 'pr-wt-repo-menu');
  repoMenu.button.setAttribute('data-pr-repo-picker', '');

  const wtItems = (active.worktrees || []).map((w) => ({
    value: w.id,
    text: worktreeLabel(w),
    detail: worktreeDetail(w),
    icon: w.detached ? 'commit' : 'branch',
  }));
  const wtMenu = selectMenu({
    button: {
      text: wt ? worktreeLabel(wt) : 'No worktrees',
      icon: wt && wt.detached ? 'commit' : 'branch',
      caret: true,
      label: 'Select worktree',
      disabled: !wtItems.length,
    },
    title: 'Worktree',
    filter: wtItems.length > 6,
    filterPlaceholder: 'Filter worktrees',
    items: wtItems,
    value: wt ? wt.id : '',
    onSelect: (id) => {
      const next = (active.worktrees || []).find((w) => w.id === id);
      if (next) onWorktree(next);
    },
  });
  wtMenu.root.classList.add('pr-wt-menu', 'pr-wt-wt-menu');
  wtMenu.button.setAttribute('data-pr-worktree-picker', '');
  return { repoMenu, wtMenu };
}

/**
 * Renders the top selector bar for repository, worktree, and optional action.
 * @param {{ app: any, repos: RepoInfo[], active: RepoInfo, wt: Worktree | null, onRepo: (repo: string) => void, onWorktree: (wt: Worktree) => void, action?: HTMLElement | null }} ctx
 */
function selectorBar({ app, repos, active, wt, onRepo, onWorktree, action = null }) {
  const { repoMenu, wtMenu } = buildSelectors({ repos, active, wt, app, onRepo, onWorktree });
  const dirty = wt && wt.dirty === true ? el('span.pr-wt-dirty', { role: 'status', text: 'Uncommitted changes' }) : null;
  return el(
    'section.gh-box.pr-wt-bar',
    { 'aria-label': 'Browse repository worktree' },
    el(
      'div.pr-wt-controls',
      null,
      el('div.pr-wt-field', null, el('span.pr-wt-label', { text: 'Repository' }), repoMenu.root),
      el('div.pr-wt-field', null, el('span.pr-wt-label', { text: 'Worktree' }), wtMenu.root),
      dirty,
      action,
    ),
  );
}

/**
 * Builds the branch comparison sentence using prcompare's picker widgets.
 * @param {{ refsData: Refs, cmpData: Comparison | undefined, base: string, compare: string, onPick: (which: 'base' | 'compare', value: string) => void }} ctx
 */
function branchLine({ refsData, cmpData, base, compare, onPick }) {
  const cmpPick = picker('compare', (v) => onPick('compare', v));
  const basePick = picker('base', (v) => onPick('base', v));
  cmpPick.show({ current: compare, text: compare, refs: refsData });
  basePick.show({ current: base, text: base, refs: refsData });
  const line = el(
    'div.pr-state-line.pr-wt-branches',
    null,
    el('span.pr-merge', { role: 'group', 'aria-label': 'Base and compare' }, cmpPick, el('span.pr-into', null, 'into ', basePick)),
  );
  if (cmpData && cmpData.unrelated) {
    line.append(
      problem(base + ' and ' + compare + ' have no common ancestor: Files changed shows every difference between them.', 'warn', 'note'),
    );
    if (cmpData.switch) {
      const sw = cmpData.switch;
      line.append(switchOffer(sw, sw.which === 'base' ? compare : base, (v) => onPick(sw.which, v)));
    }
  }
  return line;
}

/**
 * Renders the clone source status line (and stale fetch warning if any).
 * @param {CacheEntry} src
 */
function repoSourceLine(src) {
  if (src.loading) {
    return el(
      'div.pr-source-wrap',
      null,
      el('div.pr-source', null, el('span.pr-source-text', { role: 'status', text: 'Reading the local clone…' })),
    );
  }
  const x = /** @type {Source | undefined} */ (src.data);
  if (src.failed || !x || !x.clone) return null;
  const out = el(
    'div.pr-source-wrap',
    null,
    el(
      'div.pr-source',
      null,
      el(
        'span.pr-source-text',
        { role: 'status' },
        'From your local clone ',
        el('strong.pr-source-name', { text: x.name || '' }),
        ...(x.tip ? [' at ', el('code.pr-source-sha', { text: x.tip })] : []),
      ),
    ),
  );
  for (const w of x.warnings || []) {
    out.append(
      el(
        'p.pr-source-warn.pr-source-' + w.kind,
        { tabindex: '0', role: 'note', 'aria-label': w.text },
        ghIcon('alert'),
        el('span.pr-source-warn-text', { text: w.text }),
      ),
    );
  }
  return out;
}

/**
 * Builds the Files changed / Commits tab strip for a repo preview.
 * @param {{ tab: 'files' | 'commits', fileCount: number | null, commitCount: number | null, onTab: (tab: 'files' | 'commits') => void }} ctx
 */
function repoTabs({ tab, fileCount, commitCount, onTab }) {
  const defs = [
    { id: 'files', text: 'Files changed', icon: 'file', count: fileCount },
    { id: 'commits', text: 'Commits', icon: 'commit', count: commitCount },
  ];
  const nav = navTabs(defs, tab, { label: 'Repository preview', links: false });
  nav.classList.add('pr-tabs');
  nav.setAttribute('role', 'tablist');
  [...nav.children].forEach((b, i) => {
    const t = defs[i];
    b.setAttribute('role', 'tab');
    b.setAttribute('aria-selected', String(tab === t.id));
    b.setAttribute('data-tab', t.id);
    b.addEventListener('click', (e) => {
      e.preventDefault();
      onTab(/** @type {'files' | 'commits'} */ (t.id));
    });
  });
  return nav;
}

/**
 * Back link shown on standalone repo preview pages.
 * @param {boolean} show
 * @param {() => void} onBack
 */
function backToList(show, onBack) {
  if (!show) return null;
  const a = el('a.pr-back', { href: '#/pr-previews' }, ghIcon('chevronLeft'), el('span', { text: 'All drafts' }));
  a.addEventListener('click', (e) => {
    e.preventDefault();
    onBack();
  });
  return a;
}

/**
 * Resolves the effective selection (repo, worktree, base, compare).
 * @param {RepoInfo[]} repos
 * @param {Selection} sel
 */
function resolveSelection(repos, sel) {
  const active = repos.find((r) => r.repo === sel.repo) || repos[0];
  const wt = chooseWorktree(active, sel.worktree);
  const base = sel.base || active.defaultBase || 'main';
  const compare = sel.compare || compareRefOf(wt, base);
  return { active, wt, base, compare };
}

/**
 * Updates selection state, persists repo/worktree choice, and navigates or redraws.
 * @param {WorktreeState} S
 * @param {Partial<Selection>} next
 * @param {boolean} navigate
 */
function updateSelection(S, next, navigate) {
  Object.assign(S.sel, next);
  if (next.repo !== undefined) prefs.set('prBrowseRepo', S.sel.repo);
  if (next.worktree !== undefined) prefs.set('prBrowseWorktree', S.sel.worktree);
  if (!navigate) {
    S.rerender();
    return;
  }
  const qs = repoQueryString({ repo: S.sel.repo, worktree: S.sel.worktree, base: S.sel.base, compare: S.sel.compare });
  const tail = S.sel.tab === 'commits' && S.sel.sha ? '/commits/' + S.sel.sha : '/' + S.sel.tab;
  S.go(REPO_ROUTE + tail + qs);
}

/**
 * Builds the commits tab panel adapted to the repo store.
 * @param {WorktreeState} S
 * @param {RepoInfo} active
 * @param {string} base
 * @param {string} compare
 */
function buildCommitsPanel(S, active, base, compare) {
  const answers = {
    refs: () => S.store.refs(active.repo),
    compare: () => S.store.compare(active.repo, base, compare),
    source: () => S.store.source(active.repo, compare),
    commit: (/** @type {any} */ _d, /** @type {string} */ sha) => S.store.commit(active.repo, sha),
    retry: () => S.store.stale(),
    stale: () => S.store.stale(),
    forget: () => {},
  };
  const commitsTab = createCommitsTab({
    answers: /** @type {any} */ (answers),
    filesView: (diff) => S.filesView(diff, REPO_ROUTE + ':' + active.repo),
    suffix: () => repoQueryString({ repo: active.repo, worktree: S.sel.worktree, base, compare }),
    failure: S.failure,
  });
  const fakeDraft = { id: REPO_ROUTE, version: '1', base, head: compare };
  const fakeRoute = { tab: 'commits', query: { base, compare }, sha: S.sel.sha };
  return commitsTab(fakeDraft, fakeRoute, /** @type {any} */ (null));
}

/**
 * Appends the Files changed body (loading, error, diff, or empty state).
 * @param {WorktreeState} S
 * @param {HTMLElement} panel
 * @param {RepoInfo} active
 * @param {string} base
 * @param {string} compare
 * @param {CacheEntry} cmp
 */
function fillFilesPanel(S, panel, active, base, compare, cmp) {
  if (cmp.loading) {
    panel.append(el('p.pr-loading', { role: 'status', text: 'Comparing in the local clone…' }));
    return;
  }
  if (cmp.failed) {
    panel.append(S.failure(/** @type {any} */ (cmp)));
    return;
  }
  if (!cmp.data) return;
  if (cmp.data.problem) {
    panel.append(problem(cmp.data.problem, 'error', 'alert'));
    return;
  }
  if (!cmp.data.diff) return;
  const diff = /** @type {Diff} */ (cmp.data.diff);
  panel.append(
    diff.files.length
      ? S.filesView(diff, REPO_ROUTE + ':' + active.repo)
      : blankslate({ title: 'No differences', text: compare + ' matches ' + base + '.' }),
  );
}

/**
 * Builds the active tab panel (Files changed or Commits) for a comparison.
 * @param {WorktreeState} S
 * @param {RepoInfo} active
 * @param {string} base
 * @param {string} compare
 * @param {CacheEntry} cmp
 * @param {boolean} standalone
 */
function buildPanel(S, active, base, compare, cmp, standalone) {
  const panel = el('div.pr-panel', { role: 'tabpanel', id: 'pr-panel' });
  if (S.sel.tab === 'commits') {
    panel.append(buildCommitsPanel(S, active, base, compare));
    return panel;
  }
  fillFilesPanel(S, panel, active, base, compare, cmp);
  const why = standalone && cmp.data && cmp.data.commitsFrom === 'none' ? commitsFailure(cmp.data) : '';
  if (why) panel.append(el('p.pr-compare-note', { text: why }));
  return panel;
}

/**
 * Builds the render cache key for the loaded repo/worktree viewer.
 * @param {WorktreeState} S
 * @param {boolean} standalone
 * @param {RepoInfo} active
 * @param {string} wtId
 * @param {string} base
 * @param {string} compare
 * @param {{ entry: CacheEntry, refs: CacheEntry, cmp: CacheEntry, src: CacheEntry }} states
 */
function viewerKey(S, standalone, active, wtId, base, compare, { entry, refs, cmp, src }) {
  const commitWord = S.sel.tab === 'commits' && S.sel.sha ? stateWord(/** @type {any} */ (S.store.commit(active.repo, S.sel.sha))) : '';
  return [
    standalone,
    active.repo,
    wtId,
    base,
    compare,
    S.sel.tab,
    S.sel.sha,
    commitWord,
    stateWord(/** @type {any} */ (entry)),
    stateWord(/** @type {any} */ (refs)),
    stateWord(/** @type {any} */ (cmp)),
    stateWord(/** @type {any} */ (src)),
  ].join('\n');
}

/**
 * Renders the body of the full repo/worktree viewer once repos have loaded.
 * @param {WorktreeState} S
 * @param {Page} P
 * @param {RepoInfo[]} repos
 * @param {CacheEntry} entry
 * @param {boolean} standalone
 */
function renderLoadedViewer(S, P, repos, entry, standalone) {
  const { active, wt, base, compare } = resolveSelection(repos, S.sel);
  const wtId = wt ? wt.id : '';
  const refs = S.store.refs(active.repo);
  const cmp = S.store.compare(active.repo, base, compare);
  const src = S.store.source(active.repo, compare);
  const key = viewerKey(S, standalone, active, wtId, base, compare, { entry, refs, cmp, src });
  if (key === S.lastKey && P.view.dataset.view === P.currentKey()) return;
  S.sel.repo = active.repo;
  S.sel.worktree = wtId;
  S.lastKey = key;
  // Reset cached FilesView whenever rebuilding the viewer so viewedKey/viewedStore
  // cannot leak across repositories, worktrees, or drafts (matches drawDraft).
  P.files = null;
  const panel = buildPanel(S, active, base, compare, cmp, standalone);
  const bar = selectorBar({
    app: S.app,
    repos,
    active,
    wt,
    onRepo: (repo) => updateSelection(S, { repo, worktree: '', base: '', compare: '', sha: '' }, standalone),
    onWorktree: (nextWt) => updateSelection(S, { worktree: nextWt.id, compare: compareRefOf(nextWt, base), sha: '' }, standalone),
  });
  const showBack = standalone && !!(P.listing && P.listing.drafts.length);
  const parts = [backToList(showBack, () => S.go('')), bar];
  appendComparisonParts(S, parts, active, { refs, cmp, src, base, compare, panel, standalone });
  const page = el('div.gh-page.pr-wt-page', { 'data-pr-worktree-viewer': '' });
  arrange(page, parts);
  P.replaceView(page);
  P.paintBar(showBack ? active.repo + (wt ? ' · ' + wt.name : '') : 'PR previews');
}

/**
 * Appends the branch pickers, source status, tabs, and active panel.
 * @param {WorktreeState} S
 * @param {(Node | null)[]} parts
 * @param {RepoInfo} active
 * @param {{ refs: CacheEntry, cmp: CacheEntry, src: CacheEntry, base: string, compare: string, panel: HTMLElement, standalone: boolean }} ctx
 */
function appendComparisonParts(S, parts, active, { refs, cmp, src, base, compare, panel, standalone }) {
  if (!active.clone) {
    parts.push(problem(active.problem || 'The repository cannot be read.', 'error', 'alert'));
    return;
  }
  const refsData = /** @type {Refs | undefined} */ (refs.data);
  const cmpData = /** @type {Comparison | undefined} */ (cmp.data);
  if (refsData && refsData.clone) {
    parts.push(
      branchLine({
        refsData,
        cmpData,
        base,
        compare,
        onPick: (which, value) =>
          updateSelection(
            S,
            { base: which === 'base' ? value : base, compare: which === 'compare' ? value : compare, sha: '' },
            standalone,
          ),
      }),
    );
  }
  parts.push(repoSourceLine(src));
  const fCount = cmpData && cmpData.diff ? cmpData.diff.files.length + (cmpData.diff.moreFiles || 0) : null;
  const cCount = cmpData && cmpData.commitsFrom === 'clone' ? cmpData.total : null;
  parts.push(
    repoTabs({ tab: S.sel.tab, fileCount: fCount, commitCount: cCount, onTab: (t) => updateSelection(S, { tab: t, sha: '' }, standalone) }),
  );
  parts.push(panel);
}

/**
 * Renders the full repo/worktree viewer (inline on empty drafts or standalone route).
 * @param {WorktreeState} S
 * @param {Page} P
 * @param {boolean} standalone
 */
function drawViewer(S, P, standalone) {
  const entry = S.store.repos();
  if (entry.loading) {
    if (S.lastKey !== 'loading') {
      S.lastKey = 'loading';
      P.replaceView(el('div.gh-page.pr-wt-page', null, el('p.pr-loading', { role: 'status', text: 'Loading repositories…' })));
    }
    return;
  }
  if (entry.failed || !entry.data || !(entry.data.repos || []).length) {
    S.lastKey = 'err';
    P.replaceView(
      el(
        'div.gh-page.pr-wt-page',
        null,
        backToList(standalone, () => S.go('')),
        blankslate({
          title: 'No repositories available',
          text: entry.error || 'Configure prDrafts.repos to browse worktrees and branches.',
        }),
      ),
    );
    return;
  }
  renderLoadedViewer(S, P, /** @type {RepoInfo[]} */ (entry.data.repos), entry, standalone);
}

/**
 * Renders the compact selector card shown above existing drafts.
 * @param {WorktreeState} S
 */
function compactBar(S) {
  const entry = S.store.repos();
  if (entry.loading || entry.failed || !entry.data || !(entry.data.repos || []).length) return null;
  const repos = /** @type {RepoInfo[]} */ (entry.data.repos);
  const { active, wt, base, compare } = resolveSelection(repos, S.sel);
  S.sel.repo = active.repo;
  S.sel.worktree = wt ? wt.id : '';
  const open = (next = {}) =>
    S.go(REPO_ROUTE + '/files' + repoQueryString({ repo: active.repo, worktree: S.sel.worktree, base, compare, ...next }));
  const review = button({ text: 'Review', icon: 'code', small: true, onClick: () => open() });
  review.classList.add('pr-wt-review');
  return selectorBar({
    app: S.app,
    repos,
    active,
    wt,
    onRepo: (repo) => {
      const nextRepo = repos.find((r) => r.repo === repo);
      const nextWt = nextRepo ? chooseWorktree(nextRepo, '') : null;
      const nextBase = nextRepo ? nextRepo.defaultBase || '' : '';
      const nextCmp = compareRefOf(nextWt, nextBase);
      Object.assign(S.sel, { repo, worktree: nextWt ? nextWt.id : '', base: nextBase, compare: nextCmp });
      prefs.set('prBrowseRepo', S.sel.repo);
      prefs.set('prBrowseWorktree', S.sel.worktree);
      open({ repo, worktree: S.sel.worktree, base: nextBase, compare: nextCmp });
    },
    onWorktree: (nextWt) => open({ worktree: nextWt.id, compare: compareRefOf(nextWt, base) }),
    action: review,
  });
}

/**
 * Creates the controller for direct project/repo/worktree/branch browsing.
 * @param {{ app: any, rerender: () => void, filesView: (diff: Diff, scope: string) => Node, go: (path: string) => void }} options
 */
export function createWorktrees({ app, rerender, filesView, go }) {
  const store = createRepoStore({ app, rerender });
  /** @type {Selection} */
  const sel = {
    repo: String(prefs.get('prBrowseRepo', '')),
    worktree: String(prefs.get('prBrowseWorktree', '')),
    base: '',
    compare: '',
    tab: 'files',
    sha: '',
  };
  const failure = failureView(app, () => {
    store.stale();
    rerender();
  });
  /** @type {WorktreeState} */
  const S = { app, rerender, filesView, go, store, sel, failure, lastKey: '' };
  return {
    stale: () => {
      S.lastKey = '';
      store.stale();
    },
    syncRoute(/** @type {{ tab: string, sha: string }} */ route) {
      const q = parseRepoQuery();
      if (q.repo) sel.repo = q.repo;
      if (q.worktree) sel.worktree = q.worktree;
      sel.base = q.base;
      sel.compare = q.compare;
      sel.tab = route.tab === 'commits' ? 'commits' : 'files';
      sel.sha = route.sha || '';
      S.lastKey = '';
    },
    bar: () => compactBar(S),
    renderInline: (/** @type {Page} */ P) => {
      sel.tab = sel.tab === 'commits' ? 'commits' : 'files';
      drawViewer(S, P, false);
    },
    renderPage: (/** @type {Page} */ P) => drawViewer(S, P, true),
    resetKey: () => {
      S.lastKey = '';
    },
  };
}
