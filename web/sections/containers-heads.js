// The two heads of the Containers page in the one top bar: the list's, with the
// runtime switch and "Add from repository", and the opened container's, with its
// state and buttons. Also the history entry of the panel.

import { el, prefs } from '../app/util.js';
import { pageHead, selectMenu, label, button } from '../app/gh.js';
import { placeMenu, setText } from './containers-row.js';

/** @typedef {import('./containers.js').Page} Page */
/** @typedef {ReturnType<typeof selectMenu>} Menu */
/**
 * @typedef {{ pagehead: HTMLElement, pageTitle: HTMLElement | null, runhead: HTMLElement, runTitle: HTMLElement,
 *   runSub: Element, runPill: HTMLElement, runBtns: Record<string, HTMLButtonElement>,
 *   runtimeMenu: Menu, runtimeWord: Element }} Heads
 */

/**
 * The runtime chosen in this browser, '' when none is.
 *
 * @returns {string}
 */
export const wantedRuntime = () => {
  const r = prefs.get('containers.runtime', '');
  return typeof r === 'string' ? r : '';
};

/**
 * The runtime, a menu shown when more than one runtime answers.
 * @param {Page} page
 */
export function createRuntimeMenu(page) {
  const menu = selectMenu({
    button: { icon: 'stack', text: 'Runtime', caret: true, small: true, tip: 'Runtime' },
    title: 'Runtime',
    items: [],
    align: 'right',
    onSelect: (key) => page.chooseRuntime(key),
    onOpen: (m) => placeMenu(page, m),
  });
  menu.root.classList.add('ctr-runtimes');
  menu.root.hidden = true;
  menu.button.classList.add('ctr-runtime-btn');
  return menu;
}

/** Start, Restart and Stop of the opened container. */
function runButtons(page) {
  /** @type {Record<string, HTMLButtonElement>} */
  const runBtns = {};
  for (const [verb, text, icon] of [
    ['start', 'Start', 'play'],
    ['restart', 'Restart', 'sync'],
    ['stop', 'Stop', 'stop'],
  ]) {
    const b = /** @type {HTMLButtonElement} */ (button({ icon, text, small: true, kind: verb === 'stop' ? 'danger' : undefined }));
    b.classList.add('ctr-run-' + verb);
    b.addEventListener('click', () => {
      const c = page.view && (page.view.containers || []).find((x) => x.id === page.logId);
      if (c) page.ask(c, verb, b);
    });
    runBtns[verb] = b;
  }
  return runBtns;
}

/** The head of the opened container, as an Actions run page. */
function runHead(page) {
  const backBtn = button({ icon: 'arrowLeft', text: 'All containers', small: true, kind: 'invisible', tip: 'Containers' });
  backBtn.classList.add('ctr-back');
  backBtn.addEventListener('click', () => page.app.back('#/containers'));
  const runBtns = runButtons(page);
  const runPage = pageHead({ title: 'x', sub: 'x', actions: [runBtns.start, runBtns.restart, runBtns.stop] });
  const runTitle = /** @type {HTMLElement} */ (runPage.querySelector('.gh-pagehead-title'));
  const runSub = /** @type {Element} */ (runPage.querySelector('.gh-pagehead-sub'));
  const runPill = label('', { dot: true });
  runPill.classList.add('ctr-badge', 'ctr-run-pill');
  runTitle.after(runPill);
  const runhead = el('div.ctr-runhead', { hidden: true }, backBtn, runPage);
  return { runhead, runTitle, runSub, runPill, runBtns };
}

/**
 * Makes both heads.
 * @param {Page} page
 * @param {Menu} runtimeMenu
 * @returns {Heads}
 */
export function createHeads(page, runtimeMenu) {
  const runtimeWord = /** @type {Element} */ (runtimeMenu.button.querySelector('span'));
  const pagehead = pageHead({ title: 'Containers', sub: 'x', actions: [runtimeMenu.root, page.stacks.trigger] });
  pagehead.classList.add('ctr-pagehead');
  const headSub = /** @type {HTMLElement} */ (pagehead.querySelector('.gh-pagehead-sub'));
  headSub.textContent = '';
  // No line under the title: the runtime's name is the title's tooltip.
  headSub.remove();
  const pageTitle = /** @type {HTMLElement | null} */ (pagehead.querySelector('.gh-pagehead-title'));
  return { pagehead, pageTitle, runtimeMenu, runtimeWord, ...runHead(page) };
}

/**
 * Keeps the runtime's name as the title's tooltip.
 * @param {Page} page
 */
export function setSummary(page) {
  const { pageTitle } = page.heads;
  const t = page.view && page.view.runtime ? page.view.runtime : '';
  if (pageTitle && pageTitle.title !== t) pageTitle.title = t;
}

const onSheet = () => !!(history.state && history.state.sheet);
const isAdding = (page) => page.stacks.trigger.getAttribute('aria-expanded') === 'true';

/** Both heads live in the one bar; the title, kind and back link follow them. */
function paintBar(page) {
  const { header, app, view, stacks } = page;
  const opened = !page.split.hidden && !!page.logId;
  const adding = isAdding(page);
  const runTitle = page.heads.runTitle;
  header.set(
    adding
      ? {
          title: 'Add from repository',
          kind: 'Stack',
          back: { label: 'Containers', go: () => (onSheet() ? history.back() : stacks.close()) },
        }
      : {
          title: opened ? runTitle.textContent : 'Containers',
          kind: opened ? 'Container' : '',
          back: opened ? { label: 'Containers', go: () => app.back('#/containers') } : null,
        },
  );
  header.title.title = !opened && !adding && view && view.runtime ? view.runtime : header.title.textContent;
}

/**
 * Shows the head that fits what the page shows.
 * @param {Page} page
 */
export function syncHeads(page) {
  const listing = !page.split.hidden;
  page.heads.pagehead.hidden = !listing || !!page.logId;
  page.heads.runhead.hidden = !listing || !page.logId;
  paintBar(page);
}

/**
 * The Add from repository panel has its own history entry, so that the mouse's
 * back closes it too. A finger's screen has the one entry of app/back.js for
 * it, and none of the panel's own.
 */
function keepSheetEntry(page) {
  const { stacks } = page;
  const finger = window.matchMedia('(pointer: coarse)');
  new MutationObserver(() => {
    if (finger.matches) return;
    const open = isAdding(page);
    if (open && !onSheet()) history.pushState({ from: location.hash, sheet: true }, '');
    else if (!open && onSheet() && page.shown) history.back();
  }).observe(stacks.trigger, { attributes: true, attributeFilter: ['aria-expanded'] });
  window.addEventListener('popstate', () => {
    if (!page.shown || finger.matches) return;
    const open = isAdding(page);
    if (onSheet() && !open) stacks.open();
    else if (!onSheet() && open) stacks.close();
  });
}

/**
 * Puts the heads in the bar, and keeps the bar as they say.
 * @param {Page} page
 */
export function wireHeads(page) {
  const { pagehead, runhead, runTitle, pageTitle } = page.heads;
  const paint = () => paintBar(page);
  page.header.set({ controls: [pagehead, runhead] });
  new MutationObserver(paint).observe(runTitle, { childList: true, characterData: true, subtree: true });
  if (pageTitle) new MutationObserver(paint).observe(pageTitle, { attributes: true, attributeFilter: ['title'] });
  new MutationObserver(paint).observe(page.stacks.trigger, { attributes: true, attributeFilter: ['aria-expanded'] });
  keepSheetEntry(page);
}

/**
 * What the runtime button says to a screen reader.
 *
 * @returns {string}
 */
function runtimeLabel(on, loading, want, shownKey) {
  const note = loading ? ' (loading)' : want && want !== shownKey ? ' (' + want + ' does not answer)' : '';
  return 'Runtime: ' + on + note;
}

/**
 * The runtime switch: which runtimes answer, and which one is shown or loading.
 * @param {Page} page
 */
export function renderRuntimes(page) {
  const { runtimeMenu, runtimeWord } = page.heads;
  const view = page.view;
  const keys = (view && view.status === 'ok' && view.runtimes) || [];
  runtimeMenu.root.hidden = keys.length < 2;
  if (runtimeMenu.root.hidden) return;
  const shownKey = /** @type {import('./containers-model.js').View} */ (view).runtimeKey;
  const sig = keys.join('\n');
  if (runtimeMenu.root.dataset.v !== sig) {
    runtimeMenu.root.dataset.v = sig;
    runtimeMenu.setItems(keys.map((k) => ({ value: k, text: k })));
  }
  // Chosen: the one shown, or the one just chosen while it loads.
  const loading = !!(page.es && page.esRuntime && page.esRuntime !== shownKey && keys.includes(page.esRuntime));
  const on = loading ? page.esRuntime : shownKey;
  runtimeMenu.setValue(/** @type {string} */ (on));
  setText(runtimeWord, /** @type {string} */ (on));
  runtimeMenu.button.toggleAttribute('data-loading', loading);
  runtimeMenu.button.setAttribute('aria-label', runtimeLabel(on, loading, wantedRuntime(), shownKey));
}
