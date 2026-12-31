#!/usr/bin/env node
// Headless browser checks of the read-only Expenses tab on demo data.
//
//   node test/browser/expenses.mjs [--theme dark|light] [--out DIR] [--chrome PATH]

import { Harness, options, setAppearance, sleep } from './lib/harness.mjs';

const { theme: THEME } = options();
const isLight = THEME === 'light';

let h;
const check = (name, ok, detail) => h.check(name, ok, detail);
const E = (expr) => h.evaluate(expr);
const until = (expr, ms = 10000) => h.until(expr, ms);
const shot = (name) => h.shot(name);

async function checkInitialRender() {
  check('rail link points to #/expenses', await E(`!!document.querySelector('#rail-list a[href="#/expenses"]')`));
  check(
    'demo chart renders stacked bars and cumulative line',
    (await E(`document.querySelectorAll('.exp-bar').length`)) >= 5 && (await E(`!!document.querySelector('.exp-cum-line')`)),
  );
  check(
    '4 KPI cards rendered with USD default',
    (await E(`document.querySelectorAll('.exp-kpi').length`)) === 4 &&
      (await E(`document.querySelector('.exp-kpi-val').textContent`)).startsWith('$'),
  );
  check(
    'custom kind Contractor chip rendered dynamically',
    await E(`[...document.querySelectorAll('.exp-chip')].some((b) => b.textContent.includes('Contractor'))`),
  );
  check(
    'detail view is 100% read-only with zero write controls',
    !(await E(`!!document.querySelector('.exp-page form, .exp-page textarea')`)) &&
      !(await E(
        `[...document.querySelectorAll('.exp-page button')].some((b) => /^(add|edit|delete|save|new expense)/i.test(b.textContent.trim()))`,
      )),
  );
  const rows = await E(`document.querySelectorAll('.exp-tr').length`);
  check('ledger table renders demo rows', rows >= 8, `rows=${rows}`);
}

async function checkCurrencyAndGroup() {
  const usdText = await E(`document.querySelector('.exp-kpi-val').textContent`);
  await E(`document.querySelector('.exp-seg[aria-label="Display currency"] button[data-value="EUR"]').click()`);
  await sleep(150);
  const eurText = await E(`document.querySelector('.exp-kpi-val').textContent`);
  check('USD to EUR toggle updates KPIs and table', eurText.startsWith('€') && eurText !== usdText, `${usdText} -> ${eurText}`);
  check('table rows reflect EUR currency', (await E(`document.querySelector('.exp-amt-main').textContent`)).startsWith('€'));

  await E(`document.querySelector('.exp-seg[aria-label="Stack chart by"] button[data-value="kind"]').click()`);
  await sleep(150);
  check(
    'By Kind switch updates chart legend',
    await E(`[...document.querySelectorAll('.exp-legend-item')].some((li) => li.textContent.includes('API usage'))`),
  );
  if (!isLight) await shot('expenses-eur-dark');

  await E(`document.querySelector('.exp-seg[aria-label="Display currency"] button[data-value="USD"]').click()`);
  await E(`document.querySelector('.exp-seg[aria-label="Stack chart by"] button[data-value="org"]').click()`);
  await sleep(150);
}

async function checkFiltersAndSearch() {
  const totalRows = await E(`document.querySelectorAll('.exp-tr').length`);
  await E(
    `[...document.querySelectorAll('.exp-filter-group[aria-label="Filter by organization"] .exp-chip')].find((b) => b.textContent.includes('Client Demos')).click()`,
  );
  await sleep(120);
  const orgRows = await E(`document.querySelectorAll('.exp-tr').length`);
  check('organization chip filters rows', orgRows > 0 && orgRows < totalRows, `${orgRows} < ${totalRows}`);

  await E(`document.querySelector('.exp-reset').click()`);
  await sleep(120);
  await E(
    `[...document.querySelectorAll('.exp-filter-group[aria-label="Filter by kind"] .exp-chip')].find((b) => b.textContent.includes('Contractor')).click()`,
  );
  await sleep(120);
  check('kind chip filters to custom Contractor kind', (await E(`document.querySelectorAll('.exp-tr').length`)) === 1);

  await E(`document.querySelector('.exp-reset').click()`);
  await sleep(120);
  await E(`(() => { const i = document.querySelector('.exp-search'); i.value = 'deepfake'; i.dispatchEvent(new Event('input')); })()`);
  await sleep(120);
  check('search filters matching entries', (await E(`document.querySelectorAll('.exp-tr').length`)) === 1);

  await E(`document.querySelector('.exp-reset').click()`);
  await sleep(120);
  check('reset restores all rows', (await E(`document.querySelectorAll('.exp-tr').length`)) === totalRows);
}

async function checkDetailDrawer() {
  await E(`[...document.querySelectorAll('.exp-tr')].find((tr) => tr.textContent.includes('Voice synthesis')).click()`);
  const opened = await until(`document.querySelector('.exp-main')?.classList.contains('is-detail-open')`, 5000);
  check('clicking a row opens the read-only detail drawer', opened);
  const text = await E(`document.querySelector('.exp-detail').textContent`);
  check(
    'detail drawer displays Reason, What was done, and locked FX rate',
    /Reason/i.test(text) && /What was done/i.test(text) && /1 USD =/.test(text) && /(ECB|Manual|Fallback)/.test(text),
    text.slice(0, 180),
  );
}

async function checkFoldAcrossCurrencyToggle() {
  await E(`document.querySelector('.exp-d-fold').click()`);
  const folded = await until(`document.querySelector('.exp-main')?.classList.contains('is-detail-closed')`, 5000);
  check('folding detail drawer collapses it', folded);
  await E(`document.querySelector('.exp-seg[aria-label="Display currency"] button[data-value="EUR"]').click()`);
  await sleep(150);
  const staysFolded = await E(
    `document.querySelector('.exp-main')?.classList.contains('is-detail-closed') && !document.querySelector('.exp-main')?.classList.contains('is-detail-open')`,
  );
  check('folded detail drawer stays folded across USD to EUR switch', staysFolded);
  await E(`document.querySelector('.exp-seg[aria-label="Display currency"] button[data-value="USD"]').click()`);
  await E(`document.querySelector('.exp-strip').click()`);
  const reopened = await until(`document.querySelector('.exp-main')?.classList.contains('is-detail-open')`, 5000);
  check('clicking folded strip reopens detail drawer', reopened);
}

async function checkHoverAndResponsive() {
  await E(`document.querySelector('.exp-hit[data-bucket]:last-of-type')?.dispatchEvent(new Event('focus'))`);
  await sleep(100);
  check('focusing a chart bucket reveals tooltip', !(await E(`document.querySelector('.exp-tip').hidden`)));
  await E(`document.querySelector('.exp-hit[data-bucket]:last-of-type')?.dispatchEvent(new Event('blur'))`);

  const overflowDesktop = await E(`document.documentElement.scrollWidth <= window.innerWidth + 1`);
  check('no horizontal overflow at desktop width', overflowDesktop);

  await h.viewport(390, 844);
  await E(`document.querySelector('.exp-d-close')?.click()`);
  await sleep(150);
  check('no horizontal overflow on phone width', await E(`document.documentElement.scrollWidth <= window.innerWidth + 1`));
}

async function run(harness) {
  h = harness;
  const bin = h.build();
  const { base } = await h.serve(bin, ['-example', 'studio']);
  await h.browser();
  await h.viewport(1440, 900);
  check('expenses page loaded and unveiled', await h.load(base + '#/expenses'));
  await E(setAppearance(isLight ? 'light' : 'dark'));
  await sleep(250);
  const ready = await until(
    `!document.documentElement.hasAttribute('data-veil') && document.querySelectorAll('.exp-tr').length > 0 && document.querySelectorAll('.exp-bar').length > 0`,
    15000,
  );
  check('expenses tab opens at #/expenses and loads demo data', ready);

  await checkInitialRender();
  await checkDetailDrawer();
  await shot(isLight ? 'expenses-light' : 'expenses-dark');
  await checkCurrencyAndGroup();
  await checkFoldAcrossCurrencyToggle();
  await checkFiltersAndSearch();
  await checkHoverAndResponsive();
}

Harness.main(run);
