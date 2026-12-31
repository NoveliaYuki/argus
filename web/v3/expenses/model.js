// Pure data transforms for the read-only Expenses tab: currency formatting,
// range/org/kind/agent/search filtering, sorting, automatic time bucketing,
// stacked series construction, cumulative totals, and KPI aggregation.

/** Time range options shown in the Expenses top bar. */
export const RANGES = Object.freeze([
  { key: '14d', label: '14d', days: 14 },
  { key: '30d', label: '30d', days: 30 },
  { key: '90d', label: '90d', days: 90 },
  { key: 'ytd', label: 'YTD', days: 0 },
  { key: 'all', label: 'All', days: 0 },
]);

/** Supported display currencies (USD is the default). */
export const CURRENCIES = Object.freeze(['USD', 'EUR']);

const DAY_MS = 86400000;
const ALLOWED_COLORS = new Set(['cyan', 'gold', 'orange', 'violet', 'pink', 'green', 'blue', 'sky', 'red', 'slate', 'muted']);
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const FULL_MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

/**
 * Normalizes a color token name from the ledger to a known CSS class suffix.
 * @param {string | null | undefined} name
 * @returns {string}
 */
export function colorClass(name) {
  const k = String(name || '')
    .trim()
    .toLowerCase();
  return ALLOWED_COLORS.has(k) ? k : 'muted';
}

/**
 * Returns the paired display currency opposite `currency`.
 * @param {string} currency
 * @returns {'USD' | 'EUR'}
 */
export function otherCurrency(currency) {
  return currency === 'EUR' ? 'USD' : 'EUR';
}

/**
 * Returns the entry's converted amount in `currency`.
 * @param {ExpenseEntry} entry
 * @param {string} currency
 * @returns {number}
 */
export function amountIn(entry, currency) {
  const raw = currency === 'EUR' ? entry.amountEur : entry.amountUsd;
  return Number.isFinite(raw) ? raw : 0;
}

/**
 * Returns the currency symbol for USD or EUR.
 * @param {string} currency
 * @returns {string}
 */
export function currencySymbol(currency) {
  return currency === 'EUR' ? '€' : '$';
}

/**
 * Formats an exact monetary amount in USD or EUR (e.g. "$1,234.56" or "€98.40").
 * @param {number} value
 * @param {string} currency
 * @returns {string}
 */
export function formatMoney(value, currency) {
  const num = Number.isFinite(value) ? value : 0;
  const sign = num < 0 ? '-' : '';
  const abs = Math.abs(num);
  const formatted = abs.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return sign + currencySymbol(currency) + formatted;
}

/**
 * Formats a compact monetary value for chart axes and tight labels.
 * @param {number} value
 * @param {string} currency
 * @returns {string}
 */
export function formatCompactMoney(value, currency) {
  const num = Number.isFinite(value) ? value : 0;
  const sym = currencySymbol(currency);
  const sign = num < 0 ? '-' : '';
  const abs = Math.abs(num);
  if (abs === 0) return sym + '0';
  if (abs >= 1e6) return sign + sym + trimZeros((abs / 1e6).toFixed(1)) + 'M';
  if (abs >= 1e3) return sign + sym + trimZeros((abs / 1e3).toFixed(1)) + 'k';
  if (abs >= 100) return sign + sym + Math.round(abs);
  return sign + sym + trimZeros(abs.toFixed(abs >= 10 ? 1 : 2));
}

function trimZeros(s) {
  return s.replace(/\.0+$|(\.\d*[1-9])0+$/, '$1');
}

/**
 * Maps an FX source code from the ledger to a human-readable badge label.
 * @param {string | null | undefined} source
 * @returns {string}
 */
export function fxSourceLabel(source) {
  const k = String(source || '').toLowerCase();
  if (k === 'ecb') return 'ECB';
  if (k === 'manual') return 'Manual';
  if (k === 'fallback') return 'Fallback';
  return source ? String(source) : 'Unknown';
}

/**
 * Formats a locked FX rate as "1 USD = 0.9165 EUR".
 * @param {number} rate
 * @returns {string}
 */
export function formatFxRate(rate) {
  const val = Number.isFinite(rate) && rate > 0 ? rate : 0;
  return val ? `1 USD = ${val.toFixed(4)} EUR` : '–';
}

/**
 * Parses an ISO timestamp into epoch ms (or NaN if invalid).
 * @param {string | null | undefined} iso
 * @returns {number}
 */
export function parseTime(iso) {
  if (!iso) return NaN;
  return Date.parse(String(iso));
}

const pad2 = (n) => String(n).padStart(2, '0');

/**
 * Formats an ISO timestamp concisely in UTC for table cells (e.g. "Dec 31, 09:00").
 * @param {string | null | undefined} iso
 * @returns {string}
 */
export function formatDateTime(iso) {
  const ms = parseTime(iso);
  if (!Number.isFinite(ms)) return iso ? String(iso) : '–';
  const d = new Date(ms);
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`;
}

/**
 * Formats an ISO timestamp with full year and UTC marker for the detail panel.
 * @param {string | null | undefined} iso
 * @returns {string}
 */
export function formatFullDateTime(iso) {
  const ms = parseTime(iso);
  if (!Number.isFinite(ms)) return iso ? String(iso) : '–';
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())} UTC`;
}

/**
 * Indexes an array of objects with `id` into a Map.
 * @template {{ id: string }} T
 * @param {T[] | null | undefined} items
 * @returns {Map<string, T>}
 */
export function indexById(items) {
  const map = new Map();
  for (const item of items || []) {
    if (item && item.id) map.set(item.id, item);
  }
  return map;
}

const asArray = (v) => (Array.isArray(v) ? v : []);
const posRate = (v) => (Number.isFinite(v) && v > 0 ? v : 0.92);

/**
 * Defensively normalizes the GET /api/v3/expenses JSON response.
 * @param {any} raw
 * @returns {ExpensesView}
 */
export function normalizeView(raw) {
  const data = raw && typeof raw === 'object' ? raw : {};
  return {
    version: Number(data.version) || 1,
    origin: String(data.origin || 'live'),
    configured: Boolean(data.configured),
    exists: Boolean(data.exists),
    fallbackFxRate: posRate(data.fallbackFxRate),
    organizations: asArray(data.organizations),
    kinds: asArray(data.kinds),
    entries: asArray(data.entries),
    error: data.error ? String(data.error) : '',
  };
}

/**
 * Returns the UTC start timestamp (inclusive, ms) for a named time range, or null for "all".
 * @param {string} range
 * @param {number} [nowMs]
 * @returns {number | null}
 */
export function rangeStartMs(range, nowMs = Date.now()) {
  const now = new Date(nowMs);
  const todayUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  if (range === 'ytd') return Date.UTC(now.getUTCFullYear(), 0, 1);
  const spec = RANGES.find((r) => r.key === range);
  if (spec && spec.days > 0) return todayUtc - (spec.days - 1) * DAY_MS;
  return null;
}

/**
 * Filters entries to those falling within the selected time range.
 * @param {ExpenseEntry[]} entries
 * @param {string} range
 * @param {number} [nowMs]
 * @returns {ExpenseEntry[]}
 */
export function filterByRange(entries, range, nowMs = Date.now()) {
  const start = rangeStartMs(range, nowMs);
  if (start == null) return entries.slice();
  return entries.filter((e) => {
    const ms = parseTime(e.timestamp);
    return Number.isFinite(ms) && ms >= start;
  });
}

function entrySearchText(entry, orgMap, kindMap) {
  const org = orgMap.get(entry.organizationId);
  const kind = kindMap.get(entry.kindId);
  return [
    entry.title,
    entry.reason,
    entry.how,
    entry.provider,
    entry.model,
    entry.reference,
    entry.agent,
    entry.billing,
    entry.currency,
    entry.fxSource,
    org ? org.name : entry.organizationId,
    kind ? kind.label : entry.kindId,
    ...(Array.isArray(entry.tags) ? entry.tags : []),
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
}

/**
 * Applies range, org, kind, agent, and free-text search filters.
 * @param {ExpenseEntry[]} entries
 * @param {{ range?: string, orgId?: string, kindId?: string, agent?: string, query?: string }} filters
 * @param {Map<string, ExpenseOrg>} orgMap
 * @param {Map<string, ExpenseKind>} kindMap
 * @param {number} [nowMs]
 * @returns {ExpenseEntry[]}
 */
export function filterEntries(entries, filters, orgMap, kindMap, nowMs = Date.now()) {
  const f = filters || {};
  const q = String(f.query || '')
    .trim()
    .toLowerCase();
  const ranged = filterByRange(entries || [], f.range || 'all', nowMs);
  return ranged.filter((e) => {
    if (f.orgId && e.organizationId !== f.orgId) return false;
    if (f.kindId && e.kindId !== f.kindId) return false;
    if (f.agent && e.agent !== f.agent) return false;
    if (q && !entrySearchText(e, orgMap, kindMap).includes(q)) return false;
    return true;
  });
}

const SORT_GETTERS = {
  amount: (e, currency) => amountIn(e, currency),
  timestamp: (e) => parseTime(e.timestamp) || 0,
  org: (e, _c, orgMap) => (orgMap.get(e.organizationId)?.name || e.organizationId || '').toLowerCase(),
  kind: (e, _c, _o, kindMap) => (kindMap.get(e.kindId)?.label || e.kindId || '').toLowerCase(),
  agent: (e) => String(e.agent || '').toLowerCase(),
  title: (e) => String(e.title || '').toLowerCase(),
};

function sortValue(entry, key, currency, orgMap, kindMap) {
  const fn = SORT_GETTERS[key] || SORT_GETTERS.title;
  return fn(entry, currency, orgMap, kindMap);
}

/**
 * Returns a sorted copy of `entries` for the ledger table.
 * @param {ExpenseEntry[]} entries
 * @param {{ key: string, dir: 'asc' | 'desc' }} sort
 * @param {string} currency
 * @param {Map<string, ExpenseOrg>} orgMap
 * @param {Map<string, ExpenseKind>} kindMap
 * @returns {ExpenseEntry[]}
 */
export function sortEntries(entries, sort, currency, orgMap, kindMap) {
  const key = sort?.key || 'timestamp';
  const dir = sort?.dir === 'asc' ? 1 : -1;
  return entries.slice().sort((a, b) => {
    const va = sortValue(a, key, currency, orgMap, kindMap);
    const vb = sortValue(b, key, currency, orgMap, kindMap);
    if (va < vb) return -dir;
    if (va > vb) return dir;
    return (parseTime(b.timestamp) || 0) - (parseTime(a.timestamp) || 0) || a.id.localeCompare(b.id);
  });
}

/**
 * Returns sorted unique agent/bot names found in `entries`.
 * @param {ExpenseEntry[]} entries
 * @returns {string[]}
 */
export function collectAgents(entries) {
  const set = new Set();
  for (const e of entries || []) {
    if (e.agent) set.add(e.agent);
  }
  return [...set].sort((a, b) => a.localeCompare(b));
}

function utcDayStart(ms) {
  const d = new Date(ms);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

function utcWeekStart(ms) {
  const d = new Date(utcDayStart(ms));
  const dow = (d.getUTCDay() + 6) % 7; // Monday = 0
  return d.getTime() - dow * DAY_MS;
}

function utcMonthStart(ms) {
  const d = new Date(ms);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
}

/**
 * Picks an automatic time-bucket granularity ("day", "week", or "month").
 * @param {ExpenseEntry[]} entries
 * @param {string} range
 * @param {number} [nowMs]
 * @returns {'day' | 'week' | 'month'}
 */
export function pickGranularity(entries, range, nowMs = Date.now()) {
  if (range === '14d' || range === '30d') return 'day';
  if (range === '90d') return 'week';
  const times = entries.map((e) => parseTime(e.timestamp)).filter(Number.isFinite);
  if (!times.length) return range === 'all' ? 'month' : 'week';
  const minMs = Math.min(...times);
  const maxMs = Math.max(...times, utcDayStart(nowMs));
  const spanDays = (maxMs - minMs) / DAY_MS;
  if (spanDays <= 35) return 'day';
  if (spanDays <= 180) return 'week';
  return 'month';
}

/**
 * Returns the sortable UTC bucket key for `tsMs` under `granularity`.
 * @param {number} tsMs
 * @param {'day' | 'week' | 'month'} granularity
 * @returns {string}
 */
export function bucketKey(tsMs, granularity) {
  const start = granularity === 'month' ? utcMonthStart(tsMs) : granularity === 'week' ? utcWeekStart(tsMs) : utcDayStart(tsMs);
  const d = new Date(start);
  if (granularity === 'month') return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}`;
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

function stepBucketMs(ms, granularity) {
  if (granularity === 'day') return ms + DAY_MS;
  if (granularity === 'week') return ms + 7 * DAY_MS;
  const d = new Date(ms);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
}

/**
 * Generates ordered bucket keys covering the range or entry span.
 * @param {ExpenseEntry[]} entries
 * @param {string} range
 * @param {'day' | 'week' | 'month'} granularity
 * @param {number} [nowMs]
 * @returns {string[]}
 */
export function bucketKeys(entries, range, granularity, nowMs = Date.now()) {
  const times = entries.map((e) => parseTime(e.timestamp)).filter(Number.isFinite);
  const startRaw = rangeStartMs(range, nowMs);
  const endRaw = utcDayStart(times.length ? Math.max(...times, nowMs) : nowMs);
  const minRaw = startRaw != null ? startRaw : times.length ? Math.min(...times) : endRaw;
  const align = (ms) => (granularity === 'month' ? utcMonthStart(ms) : granularity === 'week' ? utcWeekStart(ms) : utcDayStart(ms));
  const keys = [];
  for (let cur = align(minRaw), end = align(endRaw); cur <= end && keys.length < 240; cur = stepBucketMs(cur, granularity)) {
    keys.push(bucketKey(cur, granularity));
  }
  return keys;
}

/**
 * Formats a short X-axis label for a bucket key.
 * @param {string} key
 * @param {'day' | 'week' | 'month'} granularity
 * @returns {string}
 */
export function formatBucketLabel(key, granularity) {
  const parts = key.split('-').map(Number);
  if (granularity === 'month') return `${MONTHS[(parts[1] || 1) - 1]} ${String(parts[0]).slice(2)}`;
  return `${MONTHS[(parts[1] || 1) - 1]} ${parts[2]}`;
}

/**
 * Formats a human-readable date span for tooltips.
 * @param {string} key
 * @param {'day' | 'week' | 'month'} granularity
 * @returns {string}
 */
export function formatBucketSpan(key, granularity) {
  const parts = key.split('-').map(Number);
  if (granularity === 'month') return `${FULL_MONTHS[(parts[1] || 1) - 1]} ${parts[0]}`;
  if (granularity === 'day') return `${MONTHS[(parts[1] || 1) - 1]} ${parts[2]}, ${parts[0]}`;
  const start = new Date(Date.UTC(parts[0], (parts[1] || 1) - 1, parts[2] || 1));
  const end = new Date(start.getTime() + 6 * DAY_MS);
  return `${MONTHS[start.getUTCMonth()]} ${start.getUTCDate()} – ${MONTHS[end.getUTCMonth()]} ${end.getUTCDate()}, ${end.getUTCFullYear()}`;
}

function seriesMeta(groupBy, id, orgMap, kindMap) {
  if (groupBy === 'org') {
    const o = orgMap.get(id);
    return { key: id, label: o ? o.name : id || 'Unassigned', color: colorClass(o?.color) };
  }
  const k = kindMap.get(id);
  return { key: id, label: k ? k.label : id || 'Other', color: colorClass(k?.color) };
}

function accumulateEntry(bucket, seriesTotals, key, val) {
  bucket.total += val;
  bucket.count += 1;
  bucket.values[key] = (bucket.values[key] || 0) + val;
  seriesTotals.set(key, (seriesTotals.get(key) || 0) + val);
}

function populateBuckets(list, bucketMap, seriesTotals, granularity, groupBy, currency) {
  for (const e of list) {
    const ms = parseTime(e.timestamp);
    if (!Number.isFinite(ms)) continue;
    const bucket = bucketMap.get(bucketKey(ms, granularity));
    if (!bucket) continue;
    const gKey = groupBy === 'org' ? e.organizationId : e.kindId;
    accumulateEntry(bucket, seriesTotals, gKey, amountIn(e, currency));
  }
}

function finalizeBuckets(keys, bucketMap) {
  let running = 0;
  let maxPeriod = 0;
  const buckets = keys.map((k) => {
    const b = /** @type {NonNullable<ReturnType<typeof bucketMap.get>>} */ (bucketMap.get(k));
    running += b.total;
    b.cumulative = running;
    if (b.total > maxPeriod) maxPeriod = b.total;
    return b;
  });
  return { buckets, maxPeriod, maxCumulative: running };
}

/**
 * Builds the stacked bar + cumulative line chart dataset.
 * @param {ExpenseEntry[]} entries
 * @param {{ range?: string, groupBy?: 'org' | 'kind', currency?: string, orgs?: ExpenseOrg[], kinds?: ExpenseKind[], nowMs?: number }} opts
 */
export function buildChartSeries(entries, opts = {}) {
  const range = opts.range || '30d';
  const groupBy = opts.groupBy === 'kind' ? 'kind' : 'org';
  const currency = opts.currency === 'EUR' ? 'EUR' : 'USD';
  const nowMs = opts.nowMs ?? Date.now();
  const orgMap = indexById(opts.orgs);
  const kindMap = indexById(opts.kinds);
  const list = entries || [];
  const granularity = pickGranularity(list, range, nowMs);
  const keys = bucketKeys(list, range, granularity, nowMs);
  const bucketMap = new Map(
    keys.map((k) => [k, { key: k, total: 0, count: 0, values: /** @type {Record<string, number>} */ ({}), cumulative: 0 }]),
  );
  const seriesTotals = new Map();
  populateBuckets(list, bucketMap, seriesTotals, granularity, groupBy, currency);
  const { buckets, maxPeriod, maxCumulative } = finalizeBuckets(keys, bucketMap);
  const series = [...seriesTotals.entries()]
    .filter(([, total]) => total > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([id, total]) => ({ ...seriesMeta(groupBy, id, orgMap, kindMap), total }));

  return { granularity, buckets, series, maxPeriod, maxCumulative, totalSpend: maxCumulative, currency };
}

function topBucket(entries, currency, keyFn, metaFn) {
  const totals = new Map();
  let grand = 0;
  for (const e of entries) {
    const v = amountIn(e, currency);
    grand += v;
    const k = keyFn(e);
    totals.set(k, (totals.get(k) || 0) + v);
  }
  if (!totals.size) return null;
  const [id, total] = [...totals.entries()].sort((a, b) => b[1] - a[1])[0];
  return { ...metaFn(id), total, share: grand > 0 ? total / grand : 0 };
}

/**
 * Computes the four KPI summary values for the Expenses header cards.
 * @param {ExpenseEntry[]} filtered
 * @param {ExpenseEntry[]} all
 * @param {string} currency
 * @param {ExpenseOrg[]} orgs
 * @param {ExpenseKind[]} kinds
 */
export function computeSummary(filtered, all, currency, orgs, kinds) {
  const other = otherCurrency(currency);
  const orgMap = indexById(orgs);
  const kindMap = indexById(kinds);
  const sum = (list, c) => list.reduce((acc, e) => acc + amountIn(e, c), 0);
  return {
    filteredTotal: sum(filtered, currency),
    filteredOther: sum(filtered, other),
    filteredCount: filtered.length,
    allTimeTotal: sum(all, currency),
    allTimeOther: sum(all, other),
    allTimeCount: all.length,
    topOrg: topBucket(
      filtered,
      currency,
      (e) => e.organizationId,
      (id) => ({ id, name: orgMap.get(id)?.name || id || 'Unassigned', color: colorClass(orgMap.get(id)?.color) }),
    ),
    topKind: topBucket(
      filtered,
      currency,
      (e) => e.kindId,
      (id) => ({ id, name: kindMap.get(id)?.label || id || 'Other', color: colorClass(kindMap.get(id)?.color) }),
    ),
  };
}

/**
 * Computes a nice axis scale with clean rounded tick marks.
 * @param {number} maxVal
 * @param {number} [count]
 * @returns {{ max: number, ticks: number[] }}
 */
export function niceMoneyScale(maxVal, count = 4) {
  if (!(maxVal > 0)) return { max: 100, ticks: [0, 25, 50, 75, 100] };
  const raw = maxVal / count;
  const pow = Math.pow(10, Math.floor(Math.log10(raw)));
  const f = raw / pow;
  const step = (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * pow;
  const top = Math.ceil(maxVal / step - 1e-9) * step;
  const ticks = [];
  for (let v = 0; v <= top + step * 0.01; v += step) ticks.push(Math.round(v * 100) / 100);
  return { max: top, ticks };
}
