// Expenses (v3): read-only spend tracker displaying a dual-axis stacked spend
// + cumulative SVG chart (USD default, EUR toggle), 4 KPI cards, org/kind/agent
// filter chips + search, sortable ledger table, and a resizable read-only
// detail drawer backed by GET /api/v3/expenses with live SSE refreshes.

import { registerSection, onRefresh, emptyState, lostState, answerOf } from '../../app/shell.js';
import { fetchJSON, follow, readResult } from '../../app/store.js';
import { el, prefs } from '../../app/util.js';
import {
  RANGES,
  CURRENCIES,
  colorClass,
  otherCurrency,
  amountIn,
  formatMoney,
  formatDateTime,
  normalizeView,
  indexById,
  filterEntries,
  sortEntries,
  collectAgents,
  buildChartSeries,
  computeSummary,
} from './model.js';
import { createSpendChart } from './chart.js';
import { createDetailPanel } from './detail.js';

const ICON =
  '<svg class="icon" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="M3 10h18M7 15h3M15 15h2"/></svg>';

const POLL_MS = 20000;
const COLUMNS = [
  { key: 'timestamp', label: 'Date & time' },
  { key: 'title', label: 'Expense' },
  { key: 'org', label: 'Organization' },
  { key: 'kind', label: 'Kind' },
  { key: 'agent', label: 'Agent' },
  { key: 'amount', label: 'Amount', num: true },
];

function freshState() {
  const savedCurr = prefs.get('v3.expenses.currency', 'USD');
  const savedRange = prefs.get('v3.expenses.range', '30d');
  const savedGroup = prefs.get('v3.expenses.groupBy', 'org');
  return {
    data: /** @type {ExpensesView | null} */ (null),
    loadError: '',
    answer: /** @type {import('../../app/shell.js').Failure | null} */ (null),
    sig: '',
    currency: CURRENCIES.includes(savedCurr) ? savedCurr : 'USD',
    range: RANGES.some((r) => r.key === savedRange) ? savedRange : '30d',
    groupBy: /** @type {'org' | 'kind'} */ (savedGroup === 'kind' ? 'kind' : 'org'),
    orgId: '',
    kindId: '',
    agent: '',
    query: '',
    sort: /** @type {{ key: string, dir: 'asc' | 'desc' }} */ ({ key: 'timestamp', dir: 'desc' }),
    selectedId: /** @type {string | null} */ (null),
  };
}

function makeSegmented(items, active, label, onPick) {
  const wrap = el('div.exp-seg', { role: 'group', 'aria-label': label });
  const btns = new Map();
  for (const item of items) {
    const b = el('button.exp-seg-btn', {
      type: 'button',
      'data-value': item.key,
      'aria-pressed': String(item.key === active),
      text: item.label,
    });
    b.addEventListener('click', () => onPick(item.key));
    btns.set(item.key, b);
    wrap.append(b);
  }
  return {
    root: wrap,
    set(val) {
      for (const [k, b] of btns) b.setAttribute('aria-pressed', String(k === val));
    },
  };
}

function kpiCard(label, value, sub, dotColor = '') {
  return el(
    'div.exp-kpi',
    null,
    el('div.exp-kpi-label', { text: label }),
    el(
      'div.exp-kpi-val',
      null,
      dotColor ? el(`span.exp-dot.exp-bg-${dotColor}`, { 'aria-hidden': 'true' }) : null,
      el('span', { text: value }),
    ),
    el('div.exp-kpi-sub', { text: sub }),
  );
}

function topKpiCard(label, item, currency) {
  const val = item ? item.name : '–';
  const sub = item ? `${formatMoney(item.total, currency)} · ${Math.round(item.share * 100)}%` : 'No data';
  return kpiCard(label, val, sub, item?.color || '');
}

function renderKpis(box, summary, currency) {
  const other = otherCurrency(currency);
  const fCount = summary.filteredCount === 1 ? '1 entry' : `${summary.filteredCount} entries`;
  const aCount = summary.allTimeCount === 1 ? '1 entry total' : `${summary.allTimeCount} entries total`;
  box.replaceChildren(
    kpiCard('Filtered spend', formatMoney(summary.filteredTotal, currency), `${formatMoney(summary.filteredOther, other)} · ${fCount}`),
    kpiCard('All-time cumulative', formatMoney(summary.allTimeTotal, currency), `${formatMoney(summary.allTimeOther, other)} · ${aCount}`),
    topKpiCard('Top organization', summary.topOrg, currency),
    topKpiCard('Top kind', summary.topKind, currency),
  );
}

function chipButton(label, active, onClick, dotColor = '') {
  const b = el(
    'button.exp-chip' + (active ? '.is-active' : ''),
    { type: 'button', 'aria-pressed': String(active) },
    dotColor ? el(`span.exp-dot.exp-bg-${dotColor}`, { 'aria-hidden': 'true' }) : null,
    label,
  );
  b.addEventListener('click', onClick);
  return b;
}

function renderChipGroup(label, allLabel, items, activeId, onPick) {
  const row = el('div.exp-filter-group', { role: 'group', 'aria-label': label });
  row.append(chipButton(allLabel, !activeId, () => onPick('')));
  for (const it of items) {
    row.append(chipButton(it.label, activeId === it.id, () => onPick(activeId === it.id ? '' : it.id), it.color));
  }
  return row;
}

function renderFilterGroups(box, S, data, render) {
  const orgItems = data.organizations.map((o) => ({ id: o.id, label: o.name, color: colorClass(o.color) }));
  const kindItems = data.kinds.map((k) => ({ id: k.id, label: k.label, color: colorClass(k.color) }));
  const agentItems = collectAgents(data.entries).map((a) => ({ id: a, label: a, color: '' }));
  box.replaceChildren(
    renderChipGroup('Filter by organization', 'All orgs', orgItems, S.orgId, (id) => {
      S.orgId = id;
      render();
    }),
    renderChipGroup('Filter by kind', 'All kinds', kindItems, S.kindId, (id) => {
      S.kindId = id;
      render();
    }),
    agentItems.length
      ? renderChipGroup('Filter by agent', 'All agents', agentItems, S.agent, (id) => {
          S.agent = id;
          render();
        })
      : null,
  );
}

function rowOrgCell(org, fallbackId) {
  const color = colorClass(org?.color);
  const name = org?.name || fallbackId || 'Unassigned';
  return el('td.exp-td-org', null, el('span.exp-org-cell', null, el(`span.exp-dot.exp-bg-${color}`, { 'aria-hidden': 'true' }), name));
}

function rowKindCell(kind, fallbackId) {
  const color = colorClass(kind?.color);
  const label = kind?.label || fallbackId || 'Other';
  return el('td.exp-td-kind', null, el(`span.exp-kind-pill.exp-pill-${color}`, { text: label }));
}

function rowAmountCell(entry, currency) {
  const converted = entry.currency && entry.currency !== currency;
  const orig = converted ? el('div.exp-amt-orig', { text: `${formatMoney(entry.amountOriginal, entry.currency)} orig` }) : null;
  return el('td.exp-td-amt.num', null, el('div.exp-amt-main', { text: formatMoney(amountIn(entry, currency), currency) }), orig);
}

function renderRow(entry, { currency, orgMap, kindMap, selectedId, onSelect }) {
  const subParts = [entry.provider, entry.model].filter(Boolean).join(' · ');
  const sub = subParts ? el('div.exp-row-sub', { text: subParts }) : null;
  const tr = el(
    'tr.exp-tr' + (entry.id === selectedId ? '.is-selected' : ''),
    { tabindex: '0', 'data-id': entry.id, 'aria-selected': String(entry.id === selectedId) },
    el('td.exp-td-date', { text: formatDateTime(entry.timestamp) }),
    el('td.exp-td-title', null, el('div.exp-row-title', { text: entry.title }), sub),
    rowOrgCell(orgMap.get(entry.organizationId), entry.organizationId),
    rowKindCell(kindMap.get(entry.kindId), entry.kindId),
    el('td.exp-td-agent', { text: entry.agent || '–' }),
    rowAmountCell(entry, currency),
  );
  tr.addEventListener('click', () => onSelect(entry.id));
  tr.addEventListener('keydown', (e) => onRowKey(e, tr, entry.id, onSelect));
  return tr;
}

function onRowKey(e, tr, id, onSelect) {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    onSelect(id);
  } else if (e.key === 'ArrowDown' && tr.nextElementSibling) {
    e.preventDefault();
    tr.nextElementSibling.focus();
  } else if (e.key === 'ArrowUp' && tr.previousElementSibling) {
    e.preventDefault();
    tr.previousElementSibling.focus();
  }
}

function renderTableHead(thead, sort, onSort) {
  const row = el(
    'tr',
    null,
    ...COLUMNS.map((c) => {
      const active = sort.key === c.key;
      const aria = active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none';
      const mark = active ? (sort.dir === 'asc' ? ' ▲' : ' ▼') : '';
      const btn = el('button.exp-th-btn', { type: 'button', text: c.label + mark });
      btn.addEventListener('click', () => onSort(c.key));
      return el('th', { scope: 'col', class: c.num ? 'num' : '', 'aria-sort': aria }, btn);
    }),
  );
  thead.replaceChildren(row);
}

function granularityLabel(g) {
  if (g === 'day') return 'Daily';
  if (g === 'week') return 'Weekly';
  return 'Monthly';
}

function buildHeaderControls(S, render) {
  const rangeSeg = makeSegmented(RANGES, S.range, 'Time range', (val) => {
    S.range = val;
    prefs.set('v3.expenses.range', val);
    rangeSeg.set(val);
    render();
  });
  const currSeg = makeSegmented(
    [
      { key: 'USD', label: 'USD $' },
      { key: 'EUR', label: 'EUR €' },
    ],
    S.currency,
    'Display currency',
    (val) => {
      S.currency = val;
      prefs.set('v3.expenses.currency', val);
      currSeg.set(val);
      render();
    },
  );
  return { rangeSeg, currSeg, controls: [rangeSeg.root, currSeg.root] };
}

function buildChartCard(S, render) {
  const chartMeta = el('span.exp-chart-meta');
  const groupSeg = makeSegmented(
    [
      { key: 'org', label: 'By Org' },
      { key: 'kind', label: 'By Kind' },
    ],
    S.groupBy,
    'Stack chart by',
    (val) => {
      S.groupBy = val;
      prefs.set('v3.expenses.groupBy', val);
      groupSeg.set(val);
      render();
    },
  );
  const chart = createSpendChart();
  const chartCard = el(
    'section.exp-card.exp-chart-card',
    { 'aria-label': 'Spend over time' },
    el(
      'div.exp-card-head',
      null,
      el('h2.exp-card-title', { text: 'Spend over time' }),
      chartMeta,
      el('div.exp-card-actions', null, groupSeg.root),
    ),
    chart.root,
  );
  return { chart, chartMeta, chartCard };
}

function buildLayout(S, render) {
  const kpiRow = el('div.exp-kpis', { 'aria-label': 'Expense summary' });
  const { chart, chartMeta, chartCard } = buildChartCard(S, render);
  const searchInput = /** @type {HTMLInputElement} */ (
    el('input.exp-search', {
      type: 'search',
      placeholder: 'Search title, reason, provider, tag…',
      'aria-label': 'Search expenses',
    })
  );
  const resetBtn = el('button.exp-reset', { type: 'button', text: 'Reset filters', hidden: true });
  const filterGroups = el('div.exp-filter-groups');
  const filterBar = el('div.exp-filters', null, filterGroups, el('div.exp-search-row', null, searchInput, resetBtn));
  const thead = el('thead');
  const tbody = el('tbody');
  const tableEmpty = el('div.exp-table-empty', { hidden: true });
  const tableCard = el(
    'section.exp-card.exp-table-card',
    { 'aria-label': 'Expense ledger' },
    el('div.exp-table-wrap', null, el('table.exp-table', null, el('caption.exp-sr', { text: 'Expense ledger' }), thead, tbody)),
    tableEmpty,
  );
  const content = el('div.exp-content', null, kpiRow, chartCard, filterBar, tableCard);
  const stateBox = el('div.exp-state', { hidden: true });
  const main = el('div.exp-main', null, content, stateBox);
  const detail = createDetailPanel({
    main,
    onClose: () => {
      S.selectedId = null;
      render();
    },
  });
  main.append(detail.root);
  return { main, content, stateBox, kpiRow, chart, chartMeta, filterGroups, searchInput, resetBtn, thead, tbody, tableEmpty, detail };
}

function updateHeaderCount(ctx, filtered, total) {
  if (!total) return ctx.header.set({ count: '' });
  const count = filtered === total ? `${total} ${total === 1 ? 'entry' : 'entries'}` : `${filtered} of ${total} entries`;
  ctx.header.set({ count });
}

function renderEmptyOrError(ui, ctx, S, retry) {
  const { data } = S;
  if (!data) {
    ui.content.hidden = true;
    ui.stateBox.hidden = false;
    ui.detail.clear();
    ui.stateBox.replaceChildren(S.loadError ? lostState(retry, S.answer) : emptyState({ title: 'Reading expense ledger…' }));
    return true;
  }
  if (!data.configured || (!data.exists && !data.entries.length)) {
    ui.content.hidden = true;
    ui.stateBox.hidden = false;
    ui.detail.clear();
    ctx.header.set({ count: '' });
    ui.stateBox.replaceChildren(
      emptyState({
        title: data.configured ? 'No expenses recorded yet' : 'No expense ledger configured',
        text: data.configured
          ? 'Entries written to the ledger file will appear here live.'
          : 'Set expenses.file in config.json to display spend entries.',
      }),
    );
    return true;
  }
  if (data.error && !data.entries.length) {
    ui.content.hidden = true;
    ui.stateBox.hidden = false;
    ui.detail.clear();
    ui.stateBox.replaceChildren(lostState(retry, { title: 'Expense ledger could not be read', reason: data.error }));
    return true;
  }
  ui.content.hidden = false;
  ui.stateBox.hidden = true;
  return false;
}

function renderAll(ui, ctx, S, retry) {
  if (renderEmptyOrError(ui, ctx, S, retry)) return;
  const data = /** @type {ExpensesView} */ (S.data);
  const orgMap = indexById(data.organizations);
  const kindMap = indexById(data.kinds);
  const filtered = filterEntries(data.entries, S, orgMap, kindMap);
  const sorted = sortEntries(filtered, S.sort, S.currency, orgMap, kindMap);
  updateHeaderCount(ctx, filtered.length, data.entries.length);
  renderKpis(ui.kpiRow, computeSummary(filtered, data.entries, S.currency, data.organizations, data.kinds), S.currency);
  const chartModel = buildChartSeries(filtered, {
    range: S.range,
    groupBy: S.groupBy,
    currency: S.currency,
    orgs: data.organizations,
    kinds: data.kinds,
  });
  ui.chartMeta.textContent = granularityLabel(chartModel.granularity);
  ui.chart.update(chartModel);
  renderFilterGroups(ui.filterGroups, S, data, () => renderAll(ui, ctx, S, retry));
  ui.resetBtn.hidden = !(S.orgId || S.kindId || S.agent || S.query);
  renderTableHead(ui.thead, S.sort, (key) => {
    S.sort =
      S.sort.key === key
        ? { key, dir: S.sort.dir === 'asc' ? 'desc' : 'asc' }
        : { key, dir: key === 'timestamp' || key === 'amount' ? 'desc' : 'asc' };
    renderAll(ui, ctx, S, retry);
  });
  const onSelect = (id) => {
    S.selectedId = id;
    ui.detail.setOpen(true);
    renderAll(ui, ctx, S, retry);
  };
  ui.tbody.replaceChildren(
    ...sorted.map((e) => renderRow(e, { currency: S.currency, orgMap, kindMap, selectedId: S.selectedId, onSelect })),
  );
  ui.tableEmpty.hidden = sorted.length > 0;
  ui.tableEmpty.textContent = sorted.length ? '' : 'No expenses match the active filters.';
  const sel = S.selectedId ? data.entries.find((e) => e.id === S.selectedId) || null : null;
  if (S.selectedId && !sel) S.selectedId = null;
  ui.detail.show(sel, { currency: S.currency, orgMap, kindMap });
}

async function fetchExpenses(S, render) {
  try {
    const view = normalizeView(await fetchJSON('/api/v3/expenses'));
    S.loadError = '';
    S.answer = null;
    readResult('expenses/data', view.error || '');
    const sig = JSON.stringify(view);
    if (sig !== S.sig || !S.data) {
      S.sig = sig;
      S.data = view;
      render();
    }
  } catch (err) {
    S.loadError = String((err && err.message) || err);
    S.answer = answerOf(err, 'Expenses could not be read');
    readResult('expenses/data', S.loadError);
    if (!S.data) render();
  }
}

function create(/** @type {SectionContext} */ ctx) {
  const S = freshState();
  const root = el('div.exp-page');
  ctx.body.append(root);
  ctx.root.classList.add('section-exp');
  let poll = /** @type {ReturnType<typeof follow> | null} */ (null);
  const render = () => renderAll(ui, ctx, S, () => poll?.reread());
  const ui = buildLayout(S, render);
  const hdr = buildHeaderControls(S, render);
  ctx.header.set({ controls: hdr.controls });
  root.append(ui.main);

  ui.searchInput.addEventListener('input', () => {
    S.query = ui.searchInput.value;
    render();
  });
  ui.resetBtn.addEventListener('click', () => {
    S.orgId = S.kindId = S.agent = S.query = '';
    ui.searchInput.value = '';
    render();
  });
  poll = follow('expenses', () => fetchExpenses(S, render), POLL_MS, { eager: true });
  onRefresh('expenses/data', poll.reread);
  return {
    show() {
      poll.start();
      ui.detail.sync();
    },
    hide() {
      poll.stop();
    },
  };
}

registerSection({ id: 'expenses', title: 'Expenses', icon: ICON, order: 35, create });
