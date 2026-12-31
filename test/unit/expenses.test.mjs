// Pure unit tests for the Expenses tab data model (web/v3/expenses/model.js).
// Run with: node --test test/unit

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  colorClass,
  otherCurrency,
  amountIn,
  formatMoney,
  formatCompactMoney,
  fxSourceLabel,
  formatFxRate,
  formatDateTime,
  formatFullDateTime,
  normalizeView,
  indexById,
  filterByRange,
  filterEntries,
  sortEntries,
  collectAgents,
  pickGranularity,
  bucketKey,
  formatBucketLabel,
  formatBucketSpan,
  buildChartSeries,
  computeSummary,
  niceMoneyScale,
} from '../../web/v3/expenses/model.js';

const NOW = Date.UTC(2026, 11, 31, 12, 0, 0);

const ORGS = [
  { id: 'alpha', name: 'Alpha Lab', color: 'cyan' },
  { id: 'beta', name: 'Beta Demos', color: 'gold' },
];

const KINDS = [
  { id: 'api', label: 'API usage', color: 'cyan' },
  { id: 'cloud', label: 'Cloud', color: 'gold' },
  { id: 'contractor', label: 'Contractor', color: 'pink' },
];

const ENTRIES = [
  {
    id: 'e1',
    timestamp: '2026-12-01T10:00:00Z',
    title: 'Old cloud run',
    amountOriginal: 50,
    currency: 'USD',
    fxRate: 0.92,
    fxSource: 'ecb',
    amountUsd: 50,
    amountEur: 46,
    organizationId: 'alpha',
    kindId: 'cloud',
    agent: 'runner',
    provider: 'ComputeCo',
    model: 'gpu-small',
    reason: 'Nightly benchmark',
    how: 'Ran container batch',
    tags: ['bench', 'gpu'],
  },
  {
    id: 'e2',
    timestamp: '2026-12-20T14:30:00Z',
    title: 'Voice demo API',
    amountOriginal: 100,
    currency: 'EUR',
    fxRate: 0.92,
    fxSource: 'manual',
    amountUsd: 108.6957,
    amountEur: 100,
    organizationId: 'beta',
    kindId: 'api',
    agent: 'producer',
    provider: 'SpeechAPI',
    model: 'voice-v3',
    reason: 'Record deepfake call showcase',
    how: 'Batched 12 TTS prompts',
    reference: 'DEMO-42',
    tags: ['demo', 'voice'],
  },
  {
    id: 'e3',
    timestamp: '2026-12-30T09:15:00Z',
    title: 'Contractor mastering',
    amountOriginal: 80,
    currency: 'USD',
    fxRate: 0.91,
    fxSource: 'fallback',
    amountUsd: 80,
    amountEur: 72.8,
    organizationId: 'beta',
    kindId: 'contractor',
    agent: 'producer',
    provider: 'AudioWorks',
    reason: 'Balance narration audio',
    how: 'Fixed-fee invoice',
    tags: ['audio'],
  },
];

const orgMap = indexById(ORGS);
const kindMap = indexById(KINDS);

test('currency helpers format USD and EUR accurately', () => {
  assert.equal(otherCurrency('USD'), 'EUR');
  assert.equal(otherCurrency('EUR'), 'USD');
  assert.equal(amountIn(ENTRIES[1], 'EUR'), 100);
  assert.equal(amountIn(ENTRIES[1], 'USD'), 108.6957);
  assert.equal(formatMoney(1234.5, 'USD'), '$1,234.50');
  assert.equal(formatMoney(-42.1, 'EUR'), '-€42.10');
  assert.equal(formatCompactMoney(0, 'USD'), '$0');
  assert.equal(formatCompactMoney(1500, 'USD'), '$1.5k');
  assert.equal(formatCompactMoney(250, 'EUR'), '€250');
  assert.equal(fxSourceLabel('ecb'), 'ECB');
  assert.equal(fxSourceLabel('manual'), 'Manual');
  assert.equal(fxSourceLabel('fallback'), 'Fallback');
  assert.equal(formatFxRate(0.9165), '1 USD = 0.9165 EUR');
  assert.equal(formatFxRate(0), '–');
});

test('colorClass and normalizeView handle unknown or empty values safely', () => {
  assert.equal(colorClass('cyan'), 'cyan');
  assert.equal(colorClass('PINK'), 'pink');
  assert.equal(colorClass('unknown-shade'), 'muted');
  const empty = normalizeView(null);
  assert.equal(empty.configured, false);
  assert.equal(empty.exists, false);
  assert.deepEqual(empty.entries, []);
  assert.deepEqual(empty.organizations, []);
  assert.deepEqual(empty.kinds, []);
  assert.equal(empty.fallbackFxRate, 0.92);
});

test('date formatting outputs stable UTC labels', () => {
  assert.equal(formatDateTime('2026-12-30T09:15:00Z'), 'Dec 30, 09:15');
  assert.equal(formatFullDateTime('2026-12-30T09:15:00Z'), '2026-12-30 09:15 UTC');
  assert.equal(formatDateTime('invalid'), 'invalid');
  assert.equal(formatDateTime(''), '–');
});

test('filterByRange and filterEntries filter by range, org, kind, agent, and search', () => {
  assert.equal(filterByRange(ENTRIES, '14d', NOW).length, 2);
  assert.equal(filterByRange(ENTRIES, '30d', NOW).length, 2);
  assert.equal(filterByRange(ENTRIES, '90d', NOW).length, 3);
  assert.equal(filterByRange(ENTRIES, 'ytd', NOW).length, 3);
  assert.equal(filterByRange(ENTRIES, 'all', NOW).length, 3);

  assert.deepEqual(
    filterEntries(ENTRIES, { range: 'all', orgId: 'beta' }, orgMap, kindMap, NOW).map((e) => e.id),
    ['e2', 'e3'],
  );
  assert.deepEqual(
    filterEntries(ENTRIES, { range: 'all', kindId: 'contractor' }, orgMap, kindMap, NOW).map((e) => e.id),
    ['e3'],
  );
  assert.deepEqual(
    filterEntries(ENTRIES, { range: 'all', agent: 'runner' }, orgMap, kindMap, NOW).map((e) => e.id),
    ['e1'],
  );
  assert.deepEqual(
    filterEntries(ENTRIES, { range: 'all', query: 'deepfake' }, orgMap, kindMap, NOW).map((e) => e.id),
    ['e2'],
  );
  assert.deepEqual(
    filterEntries(ENTRIES, { range: 'all', query: 'DEMO-42' }, orgMap, kindMap, NOW).map((e) => e.id),
    ['e2'],
  );
  assert.deepEqual(
    filterEntries(ENTRIES, { range: 'all', query: 'contractor' }, orgMap, kindMap, NOW).map((e) => e.id),
    ['e3'],
  );
});

test('sortEntries sorts by timestamp, amount, title, org, kind, and agent', () => {
  assert.deepEqual(
    sortEntries(ENTRIES, { key: 'timestamp', dir: 'desc' }, 'USD', orgMap, kindMap).map((e) => e.id),
    ['e3', 'e2', 'e1'],
  );
  assert.deepEqual(
    sortEntries(ENTRIES, { key: 'amount', dir: 'desc' }, 'USD', orgMap, kindMap).map((e) => e.id),
    ['e2', 'e3', 'e1'],
  );
  assert.deepEqual(
    sortEntries(ENTRIES, { key: 'amount', dir: 'asc' }, 'EUR', orgMap, kindMap).map((e) => e.id),
    ['e1', 'e3', 'e2'],
  );
  assert.deepEqual(
    sortEntries(ENTRIES, { key: 'title', dir: 'asc' }, 'USD', orgMap, kindMap).map((e) => e.id),
    ['e3', 'e1', 'e2'],
  );
  assert.deepEqual(sortEntries(ENTRIES, { key: 'org', dir: 'asc' }, 'USD', orgMap, kindMap)[0].id, 'e1');
  assert.deepEqual(collectAgents(ENTRIES), ['producer', 'runner']);
});

test('bucketing and chart series produce stacked buckets and monotonic cumulative totals', () => {
  assert.equal(pickGranularity(ENTRIES, '14d', NOW), 'day');
  assert.equal(pickGranularity(ENTRIES, '30d', NOW), 'day');
  assert.equal(pickGranularity(ENTRIES, '90d', NOW), 'week');
  assert.equal(pickGranularity(ENTRIES, 'all', NOW), 'day');
  const yearApart = [ENTRIES[0], { ...ENTRIES[2], timestamp: '2025-01-10T00:00:00Z' }];
  assert.equal(pickGranularity(yearApart, 'all', NOW), 'month');
  assert.equal(bucketKey(Date.UTC(2026, 11, 30), 'week'), '2026-12-28');
  assert.equal(formatBucketLabel('2026-12', 'month'), 'Dec 26');
  assert.match(formatBucketSpan('2026-12-28', 'week'), /Dec 28/);

  const chart = buildChartSeries(ENTRIES, { range: '30d', groupBy: 'org', currency: 'USD', orgs: ORGS, kinds: KINDS, nowMs: NOW });
  assert.equal(chart.granularity, 'day');
  assert.equal(chart.buckets.length, 30);
  assert.equal(chart.series.length, 1);
  assert.equal(chart.series[0].label, 'Beta Demos');
  assert.ok(Math.abs(chart.maxCumulative - 188.6957) < 0.001);
  for (let i = 1; i < chart.buckets.length; i++) {
    assert.ok(chart.buckets[i].cumulative >= chart.buckets[i - 1].cumulative);
  }

  const byKind = buildChartSeries(ENTRIES, { range: '30d', groupBy: 'kind', currency: 'EUR', orgs: ORGS, kinds: KINDS, nowMs: NOW });
  assert.equal(byKind.series.length, 2);
  assert.equal(byKind.series[0].label, 'API usage');
  assert.equal(byKind.series[1].label, 'Contractor');
  assert.ok(Math.abs(byKind.totalSpend - 172.8) < 0.001);
});

test('computeSummary handles populated and empty datasets', () => {
  const s = computeSummary(ENTRIES.slice(1), ENTRIES, 'USD', ORGS, KINDS);
  assert.equal(s.filteredCount, 2);
  assert.equal(s.allTimeCount, 3);
  assert.ok(Math.abs(s.filteredTotal - 188.6957) < 0.001);
  assert.ok(Math.abs(s.filteredOther - 172.8) < 0.001);
  assert.equal(s.topOrg?.name, 'Beta Demos');
  assert.equal(s.topKind?.name, 'API usage');

  const empty = computeSummary([], [], 'EUR', ORGS, KINDS);
  assert.equal(empty.filteredTotal, 0);
  assert.equal(empty.allTimeTotal, 0);
  assert.equal(empty.topOrg, null);
  assert.equal(empty.topKind, null);

  const sc = niceMoneyScale(0);
  assert.equal(sc.max, 100);
  const sc2 = niceMoneyScale(185, 4);
  assert.ok(sc2.max >= 185);
});
