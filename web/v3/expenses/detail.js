// Resizable, collapsible read-only detail drawer for an expense entry.
// Matches the resize/fold conventions of the Agents and Memory side panels
// and renders free-text Reason and What was done via safe renderMarkdown.

import { el } from '../../app/util.js';
import { prefs } from '../../app/util.js';
import { createResizer } from '../../app/resize.js';
import { foldButton, foldStrip } from '../../app/fold.js';
import { renderMarkdown } from '../markdown.js';
import { colorClass, formatMoney, formatFxRate, fxSourceLabel, formatFullDateTime } from './model.js';

function factRow(label, valueNode) {
  return el('div.exp-d-fact', null, el('dt.exp-d-k', { text: label }), el('dd.exp-d-v', null, valueNode));
}

function renderAmounts(entry, currency) {
  const primary = currency === 'EUR' ? entry.amountEur : entry.amountUsd;
  const secondary = currency === 'EUR' ? entry.amountUsd : entry.amountEur;
  const other = currency === 'EUR' ? 'USD' : 'EUR';
  const origDiff = entry.currency !== currency;
  return el(
    'div.exp-d-amounts',
    null,
    el('div.exp-d-amt-main', { text: formatMoney(primary, currency) }),
    el('div.exp-d-amt-sub', { text: `${formatMoney(secondary, other)} ${other}` }),
    origDiff ? el('div.exp-d-amt-orig', { text: `Entered: ${formatMoney(entry.amountOriginal, entry.currency)} ${entry.currency}` }) : null,
    el(
      'div.exp-d-fx',
      null,
      el(`span.exp-fx-pill.exp-fx-${String(entry.fxSource || 'unknown').toLowerCase()}`, { text: fxSourceLabel(entry.fxSource) }),
      el('span.exp-d-fx-rate', { text: formatFxRate(entry.fxRate) }),
    ),
  );
}

function optionalMetaRows(entry) {
  const specs = [
    ['Provider', entry.provider, false],
    ['Model / Resource', entry.model, true],
    ['Billing', entry.billing, false],
    ['Reference', entry.reference, true],
  ];
  return specs
    .filter(([, val]) => Boolean(val))
    .map(([label, val, mono]) => factRow(label, mono ? el('code.exp-d-code', { text: val }) : val));
}

function renderMeta(entry, org, kind) {
  const orgNode = el(
    'span.exp-org-cell',
    null,
    el(`span.exp-dot.exp-bg-${colorClass(org?.color)}`, { 'aria-hidden': 'true' }),
    org?.name || entry.organizationId || 'Unassigned',
  );
  const rows = [
    factRow('Date & time', formatFullDateTime(entry.timestamp)),
    factRow('Organization', orgNode),
    factRow('Kind', kind?.label || entry.kindId || 'Other'),
    factRow('Agent', entry.agent || '–'),
    ...optionalMetaRows(entry),
  ];
  return el('dl.exp-d-facts', null, ...rows);
}

function renderMarkdownSection(title, text) {
  if (!text) return null;
  return el('section.exp-d-block', null, el('h3.exp-d-h', { text: title }), renderMarkdown(text));
}

function renderTags(tags) {
  if (!Array.isArray(tags) || !tags.length) return null;
  return el(
    'section.exp-d-block',
    null,
    el('h3.exp-d-h', { text: 'Tags' }),
    el('div.exp-d-tags', null, ...tags.map((t) => el('span.exp-tag', { text: t }))),
  );
}

function renderEntryContent(entry, { currency, orgMap, kindMap }) {
  const org = orgMap.get(entry.organizationId);
  const kind = kindMap.get(entry.kindId);
  const kindColor = colorClass(kind?.color);
  return el(
    'div.exp-d-content',
    null,
    el(
      'div.exp-d-top',
      null,
      el(`span.exp-kind-pill.exp-pill-${kindColor}`, { text: kind?.label || entry.kindId || 'Other' }),
      entry.id ? el('span.exp-d-id', { text: entry.id }) : null,
    ),
    el('h2.exp-d-title', { text: entry.title }),
    renderAmounts(entry, currency),
    renderMeta(entry, org, kind),
    renderMarkdownSection('Reason', entry.reason),
    renderMarkdownSection('What was done', entry.how),
    renderTags(entry.tags),
  );
}

function buildPanelChrome(onFold, onClose, onOpen) {
  const foldBtn = foldButton({ side: 'right', name: 'details', cls: '.exp-d-fold', fold: onFold });
  const closeBtn = el('button.exp-d-close', { type: 'button', title: 'Close details', 'aria-label': 'Close details', text: 'Close' });
  closeBtn.addEventListener('click', onClose);
  const head = el(
    'div.exp-d-head',
    null,
    el('span.exp-d-head-title', { text: 'Entry details' }),
    el('span.exp-d-spacer'),
    closeBtn,
    foldBtn,
  );
  const body = el('div.exp-d-body');
  const strip = foldStrip({ side: 'right', word: 'Details', cls: 'exp-strip', open: onOpen });
  return { head, body, strip, foldBtn, closeBtn };
}

function attachDetailResizer(main, panel, body) {
  const resizer = createResizer({
    main,
    panel,
    side: 'right',
    key: 'exp.width',
    name: 'details',
    min: 280,
    max: 640,
    maxShare: 0.55,
    prop: '--exp-dw',
    cls: 'has-dw',
    handle: '.exp-resize',
    room: () => ({ room: main.getBoundingClientRect().width, rest: 420 }),
    holds: body,
  });
  panel.append(resizer.root);
  return resizer;
}

/**
 * Builds the resizable right-hand read-only expense detail drawer.
 * @param {{ main: HTMLElement, onClose: () => void }} opts
 */
export function createDetailPanel({ main, onClose }) {
  let open = prefs.get('v3.expenses.detailOpen', true) !== false;
  let currentEntry = /** @type {ExpenseEntry | null} */ (null);
  const setOpen = (next, focus = false) => {
    open = Boolean(next);
    prefs.set('v3.expenses.detailOpen', open);
    applyState();
    if (focus) (open ? chrome.foldBtn : chrome.strip).focus({ preventScroll: true });
  };
  const chrome = buildPanelChrome(
    () => setOpen(false, true),
    () => {
      onClose();
      setOpen(false);
    },
    () => setOpen(true, true),
  );
  const panel = el('aside.exp-detail', { id: 'exp-detail', 'aria-label': 'Expense details' }, chrome.head, chrome.body);
  const side = el('div.exp-side', null, panel, chrome.strip);
  const resizer = attachDetailResizer(main, panel, chrome.body);

  const applyState = () => {
    const showPanel = open && Boolean(currentEntry);
    main.classList.toggle('is-detail-open', showPanel);
    main.classList.toggle('is-detail-closed', !open && Boolean(currentEntry));
    main.classList.toggle('is-detail-empty', !currentEntry);
    panel.inert = !showPanel;
    chrome.strip.tabIndex = !open && currentEntry ? 0 : -1;
    resizer.sync();
  };

  const ro = new ResizeObserver(() => resizer.sync());
  ro.observe(main);

  return {
    root: side,
    show(entry, ctx) {
      currentEntry = entry;
      if (entry) {
        chrome.body.replaceChildren(renderEntryContent(entry, ctx));
      } else {
        chrome.body.replaceChildren(el('div.exp-d-empty', { text: 'Select an entry to inspect details' }));
      }
      applyState();
    },
    clear() {
      currentEntry = null;
      chrome.body.replaceChildren();
      applyState();
    },
    setOpen,
    sync: () => resizer.sync(),
    destroy: () => ro.disconnect(),
  };
}
