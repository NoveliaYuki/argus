#!/usr/bin/env node
// Headless browser checks of PR previews direct project/repository/worktree
// and branch browsing with zero draft files.
//
//   node test/browser/prworktrees.mjs [--theme dark|light] [--out DIR] [--chrome PATH]

import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { devNull } from 'node:os';
import path from 'node:path';
import { Harness, options, setAppearance, VISIBLE_EXPR, VISIBLE_CHECK } from './lib/harness.mjs';

const { theme: THEME } = options();

let h;
const check = (name, ok, detail) => h.check(name, ok, detail);
const evaluate = (expr) => h.evaluate(expr);
const until = (expr, ms = 10000, step = 150) => h.until(expr, ms, step);
const viewport = (w, ht) => h.viewport(w, ht);
const shot = (name) => h.shot(name);

let tick = 0;
function gitEnv() {
  tick++;
  const when = Date.UTC(2026, 11, 1, 9) / 1000 + tick * 3600 + ' +0000';
  const env = {
    PATH: process.env.PATH,
    HOME: devNull,
    XDG_CONFIG_HOME: devNull,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: devNull,
    GIT_CONFIG_SYSTEM: devNull,
    GIT_TERMINAL_PROMPT: '0',
    LC_ALL: 'C',
    GIT_AUTHOR_NAME: 'Example Author',
    GIT_AUTHOR_EMAIL: 'author@example.com',
    GIT_AUTHOR_DATE: when,
    GIT_COMMITTER_NAME: 'Example Author',
    GIT_COMMITTER_EMAIL: 'author@example.com',
    GIT_COMMITTER_DATE: when,
  };
  if (process.env.SystemRoot) env.SystemRoot = process.env.SystemRoot;
  return env;
}

function git(cwd, args) {
  return execFileSync('git', args, { cwd, env: gitEnv(), stdio: ['ignore', 'pipe', 'pipe'] })
    .toString()
    .trim();
}

function makeRepos(work) {
  const alphaMain = path.join(work, 'alpha');
  const alphaFeat = path.join(work, 'alpha-feat');
  const alphaLive = path.join(work, 'alpha-live');
  mkdirSync(alphaMain, { recursive: true });
  git(alphaMain, ['init', '-q', '-b', 'main', '--template=']);
  writeFileSync(path.join(alphaMain, 'README.md'), '# Alpha\n');
  git(alphaMain, ['add', '-A']);
  git(alphaMain, ['commit', '-q', '--no-verify', '-m', 'Initial alpha commit']);
  const alphaBase = git(alphaMain, ['rev-parse', 'HEAD']);
  git(alphaMain, ['update-ref', 'refs/remotes/origin/main', alphaBase]);
  git(alphaMain, ['worktree', 'add', '-q', '-b', 'feat/worktree-ui', alphaFeat]);
  mkdirSync(path.join(alphaFeat, 'ui'), { recursive: true });
  writeFileSync(path.join(alphaFeat, 'ui', 'picker.js'), 'export const picker = true;\n');
  writeFileSync(path.join(alphaFeat, 'shared.txt'), 'same change\n');
  git(alphaFeat, ['add', '-A']);
  git(alphaFeat, ['commit', '-q', '--no-verify', '-m', 'Add worktree selector']);
  const alphaHead = git(alphaFeat, ['rev-parse', 'HEAD']);
  git(alphaMain, ['worktree', 'add', '-q', '--detach', alphaLive, alphaHead]);
  writeFileSync(path.join(alphaFeat, 'scratch.tmp'), 'uncommitted\n');

  const betaMain = path.join(work, 'beta');
  mkdirSync(betaMain, { recursive: true });
  git(betaMain, ['init', '-q', '-b', 'main', '--template=']);
  writeFileSync(path.join(betaMain, 'go.mod'), 'module example.com/beta\n');
  git(betaMain, ['add', '-A']);
  git(betaMain, ['commit', '-q', '--no-verify', '-m', 'Initial beta commit']);
  git(betaMain, ['checkout', '-q', '-b', 'feat/cli-flag']);
  writeFileSync(path.join(betaMain, 'cli.go'), 'package main\n\nfunc flag() bool { return true }\n');
  writeFileSync(path.join(betaMain, 'shared.txt'), 'same change\n');
  git(betaMain, ['add', '-A']);
  git(betaMain, ['commit', '-q', '--no-verify', '-m', 'Add cli flag']);
  return { alphaFeat, betaMain };
}

function makeConfig(drafts, repos) {
  return {
    version: 1,
    source: { kind: 'demo' },
    projects: [
      { key: 'alpha', label: 'Alpha App', repos: ['example/alpha'], prPreviews: true },
      { key: 'beta', label: 'Beta Tools', repos: ['example/beta'], prPreviews: true },
    ],
    prDrafts: { dir: drafts, repos: { 'example/alpha': repos.alphaFeat, 'example/beta': repos.betaMain } },
    bots: [
      { id: 'lead', name: 'Lead', role: 'coordinator' },
      { id: 'a1', name: 'Alpha Bot', role: 'builder', parent: 'lead', project: 'alpha' },
      { id: 'b1', name: 'Beta Bot', role: 'builder', parent: 'lead', project: 'beta' },
    ],
  };
}

async function click(sel) {
  const ok = await evaluate(
    `(() => { const n = document.querySelector(${JSON.stringify(sel)}); if (!n) return false; n.click(); return true; })()`,
  );
  check('clicked ' + sel, ok);
}

async function selectMenuItem(buttonSel, textMatch) {
  await click(buttonSel);
  const picked = await until(
    `(() => { const items = [...document.querySelectorAll('.gh-menu-pop [role="option"], .gh-menu-pop button, .gh-menu-pop [data-value]')]; const hit = items.find((el) => el.textContent.includes(${JSON.stringify(textMatch)})); if (!hit) return false; hit.click(); return true; })()`,
    8000,
  );
  check('picked ' + textMatch, picked);
}

async function checkInitialViewer() {
  const loaded = await until(
    `!!document.querySelector('[data-pr-worktree-viewer]') && !/No drafts yet/.test(document.body.innerText) && [...document.querySelectorAll('.pr-path')].some((n) => n.textContent.includes('ui/picker.js'))`,
    12000,
  );
  check('zero drafts shows worktree viewer and auto-loads diff', loaded);

  const initial = await evaluate(`(() => ({
    repo: (document.querySelector('[data-pr-repo-picker]') || {}).textContent || '',
    wt: (document.querySelector('[data-pr-worktree-picker]') || {}).textContent || '',
    dirty: !!document.querySelector('.pr-wt-dirty'),
    leaked: document.body.innerText.includes(${JSON.stringify(h.work)}),
  }))()`);
  check(
    'initial repo and worktree selected cleanly without path leak',
    initial.repo.includes('example/alpha') && initial.wt.includes('alpha-feat') && initial.dirty && !initial.leaked,
    JSON.stringify(initial),
  );

  const apiCheck = await evaluate(
    `(async () => { const r = await fetch('/api/prdrafts/repos'); const t = await r.text(); return { status: r.status, leaked: t.includes(${JSON.stringify(h.work)}), text: t.slice(0, 200) }; })()`,
  );
  check('API /api/prdrafts/repos returns 200 without raw paths', apiCheck.status === 200 && !apiCheck.leaked, JSON.stringify(apiCheck));
}

async function checkRefreshKeepsPanel() {
  // Regression QA-1: a same-key SSE/drafts refresh must keep #pr-panel mounted and non-empty.
  const gotStream = await until(`!!window.__drafts && !!window.__listing`, 8000);
  check('captured /api/prdrafts/stream EventSource', gotStream);
  const keepPanel = await evaluate(`(async () => {
    const before = document.querySelector('#pr-panel .pr-file');
    if (!before) return { ok: false, reason: 'missing before' };
    window.__drafts.dispatchEvent(new MessageEvent('drafts', { data: window.__listing }));
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const panel = document.querySelector('#pr-panel');
    const after = panel && panel.querySelector('.pr-file');
    const hasPicker = panel && [...panel.querySelectorAll('.pr-path')].some((n) => n.textContent.includes('ui/picker.js'));
    return { ok: !!after && after === before && !!hasPicker, sameNode: after === before, hasPicker: !!hasPicker };
  })()`);
  check('SSE refresh with same key keeps Files changed diff mounted in #pr-panel', keepPanel.ok, JSON.stringify(keepPanel));
}

async function checkViewedIsolation() {
  const markedAlpha = await evaluate(`(() => {
    const box = document.querySelector('input[type="checkbox"][aria-label="Viewed: shared.txt"]');
    if (!box) return null;
    box.click();
    return { checked: box.checked, alphaKey: localStorage.getItem('agent-monitor.prViewed._repo:example/alpha') };
  })()`);
  const alphaOk = !!(markedAlpha && markedAlpha.checked && markedAlpha.alphaKey && markedAlpha.alphaKey.includes('shared.txt'));
  check('marked shared.txt viewed in example/alpha', alphaOk, JSON.stringify(markedAlpha));
}

async function checkCommitsFlow() {
  await click('[data-tab="commits"]');
  const commitShown = await until(`/Add worktree selector/.test(document.body.innerText)`, 10000);
  check('commits tab lists branch commit', commitShown);
  await shot('prworktrees-commits');
  await click('.pr-commit-title');
  const oneCommit = await until(
    `[...document.querySelectorAll('.pr-path')].some((n) => n.textContent.includes('ui/picker.js')) && /All commits/.test(document.body.innerText)`,
    10000,
  );
  check('clicking commit opens commit diff view', oneCommit);
}

async function checkBetaSwitch() {
  await selectMenuItem('[data-pr-repo-picker]', 'example/beta');
  await until(`document.querySelector('[data-pr-repo-picker]')?.textContent.includes('example/beta')`, 8000);
  await click('[data-tab="files"]');
  const betaDiff = await until(`/cli\\.go/.test(document.body.innerText)`, 10000);
  check('switching repo loads example/beta worktree diff', betaDiff);

  // Regression QA-2: viewed state from example/alpha must not bleed into example/beta.
  const betaViewed = await evaluate(`(() => {
    const box = document.querySelector('input[type="checkbox"][aria-label="Viewed: shared.txt"]');
    if (!box) return null;
    return {
      checked: box.checked,
      alphaKey: localStorage.getItem('agent-monitor.prViewed._repo:example/alpha'),
      betaKey: localStorage.getItem('agent-monitor.prViewed._repo:example/beta'),
    };
  })()`);
  const betaOk = !!(betaViewed && !betaViewed.checked && (!betaViewed.betaKey || !betaViewed.betaKey.includes('shared.txt')));
  check('viewed-file state does not bleed from example/alpha to example/beta', betaOk, JSON.stringify(betaViewed));
  await shot('prworktrees-beta');
}

async function run(harness) {
  h = harness;
  const drafts = path.join(h.work, 'empty-drafts');
  mkdirSync(drafts, { recursive: true });
  const repos = makeRepos(h.work);
  const bin = h.build();
  const cfg = h.writeConfig('config', makeConfig(drafts, repos));
  const { base } = await h.serve(bin, ['-config', cfg]);
  await h.browser();
  await h.page('Page.addScriptToEvaluateOnNewDocument', {
    source: `(() => {
      const Real = window.EventSource;
      window.EventSource = class extends Real {
        constructor(url, init) {
          super(url, init);
          if (!String(url).includes('/api/prdrafts/stream')) return;
          window.__drafts = this;
          this.addEventListener('drafts', (e) => { window.__listing = e.data; });
        }
      };
    })();`,
  });
  await viewport(1470, 900);
  await h.page('Page.navigate', { url: base + '#/pr-previews' });
  await evaluate(setAppearance(THEME || 'dark'));
  check(VISIBLE_CHECK, await evaluate(VISIBLE_EXPR));

  await checkInitialViewer();
  await checkRefreshKeepsPanel();
  await checkViewedIsolation();
  await shot('prworktrees-files');
  await checkCommitsFlow();
  await checkBetaSwitch();

  await selectMenuItem('#pr-pick-compare', 'main');
  const noDiff = await until(`/No differences/.test(document.body.innerText)`, 10000);
  check('comparing identical refs shows No differences', noDiff);

  await viewport(390, 844);
  const phone = await evaluate(`document.documentElement.scrollWidth <= window.innerWidth + 1`);
  check('phone width has no horizontal overflow', phone);
  await shot('prworktrees-phone');
}

Harness.main(run);
