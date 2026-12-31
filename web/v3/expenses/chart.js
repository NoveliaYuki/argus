// Crisp vector SVG dual-axis chart for the Expenses tab: stacked bars for
// per-period spend (left Y-axis, colored via theme CSS tokens only) overlaid
// with a smooth monotonic cumulative spend line (right Y-axis), interactive
// crosshair hover tooltip, and keyboard focus accessibility.

import { el, svgEl } from '../../app/util.js';
import { formatMoney, formatCompactMoney, formatBucketLabel, formatBucketSpan, niceMoneyScale } from './model.js';

const CHART_H = 236;
const MARGIN = { l: 60, r: 66, t: 18, b: 32 };

function svg(tag, attrs, ...children) {
  const node = svgEl(tag, attrs);
  for (const c of children) {
    if (c != null && c !== false) node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

// Monotone cubic Hermite curve (Fritsch-Carlson) so the cumulative line stays
// smooth and never overshoots or dips downward between non-decreasing points.
function monotonePath(pts) {
  if (!pts.length) return '';
  if (pts.length === 1) return `M${pts[0].x.toFixed(1)},${pts[0].y.toFixed(1)}`;
  const n = pts.length;
  const d = [];
  for (let i = 0; i < n - 1; i++) {
    const dx = pts[i + 1].x - pts[i].x || 1;
    d.push((pts[i + 1].y - pts[i].y) / dx);
  }
  const m = [d[0]];
  for (let i = 1; i < n - 1; i++) m.push(d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2);
  m.push(d[n - 2]);
  clampTangents(d, m);
  let path = `M${pts[0].x.toFixed(1)},${pts[0].y.toFixed(1)}`;
  for (let i = 0; i < n - 1; i++) {
    const dx = (pts[i + 1].x - pts[i].x) / 3;
    const c1x = pts[i].x + dx;
    const c1y = pts[i].y + m[i] * dx;
    const c2x = pts[i + 1].x - dx;
    const c2y = pts[i + 1].y - m[i + 1] * dx;
    path += ` C${c1x.toFixed(1)},${c1y.toFixed(1)} ${c2x.toFixed(1)},${c2y.toFixed(1)} ${pts[i + 1].x.toFixed(1)},${pts[i + 1].y.toFixed(1)}`;
  }
  return path;
}

function clampTangents(d, m) {
  for (let i = 0; i < d.length; i++) {
    if (d[i] === 0) {
      m[i] = 0;
      m[i + 1] = 0;
      continue;
    }
    const a = m[i] / d[i];
    const b = m[i + 1] / d[i];
    const s = a * a + b * b;
    if (s > 9) {
      const t = 3 / Math.sqrt(s);
      m[i] = t * a * d[i];
      m[i + 1] = t * b * d[i];
    }
  }
}

function drawAxes(out, { W, H, ph, leftScale, rightScale, currency }) {
  const yL = (v) => MARGIN.t + ph - (v / leftScale.max) * ph;
  for (const t of leftScale.ticks) {
    const py = yL(t);
    out.append(svg('line', { class: 'exp-grid', x1: MARGIN.l, x2: W - MARGIN.r, y1: py, y2: py }));
    out.append(
      svg('text', { class: 'exp-axis exp-axis-l', x: MARGIN.l - 8, y: py + 4, 'text-anchor': 'end' }, formatCompactMoney(t, currency)),
    );
  }
  const yR = (v) => MARGIN.t + ph - (v / rightScale.max) * ph;
  for (const t of rightScale.ticks) {
    const py = yR(t);
    out.append(
      svg(
        'text',
        { class: 'exp-axis exp-axis-r', x: W - MARGIN.r + 8, y: py + 4, 'text-anchor': 'start' },
        formatCompactMoney(t, currency),
      ),
    );
  }
  out.append(svg('line', { class: 'exp-baseline', x1: MARGIN.l, x2: W - MARGIN.r, y1: H - MARGIN.b, y2: H - MARGIN.b }));
}

function drawXLabels(out, { buckets, granularity, slot, H }) {
  const maxLabels = Math.max(2, Math.floor((buckets.length * slot) / 62));
  const step = Math.max(1, Math.ceil(buckets.length / maxLabels));
  buckets.forEach((b, i) => {
    const isLast = i === buckets.length - 1;
    if (!isLast && (buckets.length - 1 - i) % step !== 0) return;
    const cx = MARGIN.l + i * slot + slot / 2;
    out.append(
      svg('text', { class: 'exp-axis exp-axis-x', x: cx, y: H - 10, 'text-anchor': 'middle' }, formatBucketLabel(b.key, granularity)),
    );
  });
}

function drawBars(out, { buckets, series, slot, yL }) {
  const bw = Math.max(3, Math.min(38, slot * 0.68));
  const g = svg('g', { class: 'exp-bars' });
  buckets.forEach((b, i) => {
    const x0 = MARGIN.l + i * slot + (slot - bw) / 2;
    let acc = 0;
    for (const s of series) {
      const v = b.values[s.key] || 0;
      if (v <= 0) continue;
      const yTop = yL(acc + v);
      const yBot = yL(acc);
      acc += v;
      g.append(
        svg('rect', {
          class: `exp-bar exp-c-${s.color}`,
          x: x0,
          y: yTop,
          width: bw,
          height: Math.max(1, yBot - yTop),
          rx: 1.5,
        }),
      );
    }
  });
  out.append(g);
}

function drawCumulative(out, { buckets, slot, yR }) {
  const pts = buckets.map((b, i) => ({ x: MARGIN.l + i * slot + slot / 2, y: yR(b.cumulative) }));
  if (!pts.length) return;
  const g = svg('g', { class: 'exp-cum-group' });
  g.append(svg('path', { class: 'exp-cum-line', d: monotonePath(pts), fill: 'none' }));
  if (pts.length <= 45) {
    for (const p of pts) {
      g.append(svg('circle', { class: 'exp-cum-dot', cx: p.x, cy: p.y, r: 2.6 }));
    }
  }
  out.append(g);
}

function bucketSummaryLabel(b, model) {
  const span = formatBucketSpan(b.key, model.granularity);
  const cnt = b.count === 1 ? '1 entry' : `${b.count} entries`;
  return `${span}: ${formatMoney(b.total, model.currency)} (${cnt}), cumulative ${formatMoney(b.cumulative, model.currency)}`;
}

function drawHits(out, { buckets, model, slot, ph, onHover, onLeave }) {
  const g = svg('g', { class: 'exp-hits' });
  buckets.forEach((b, i) => {
    const cx = MARGIN.l + i * slot + slot / 2;
    const hit = svg('rect', {
      class: 'exp-hit',
      x: MARGIN.l + i * slot,
      y: MARGIN.t,
      width: slot,
      height: ph,
      tabindex: '0',
      role: 'img',
      'data-bucket': b.key,
      'aria-label': bucketSummaryLabel(b, model),
    });
    hit.addEventListener('pointerenter', () => onHover(b, cx, i));
    hit.addEventListener('pointermove', () => onHover(b, cx, i));
    hit.addEventListener('focus', () => onHover(b, cx, i));
    hit.addEventListener('pointerleave', onLeave);
    hit.addEventListener('blur', onLeave);
    g.append(hit);
  });
  out.append(g);
}

function renderLegend(legendEl, series) {
  const items = series.map((s) =>
    el('li.exp-legend-item', null, el(`span.exp-swatch.exp-bg-${s.color}`, { 'aria-hidden': 'true' }), el('span', { text: s.label })),
  );
  items.push(
    el(
      'li.exp-legend-item.exp-legend-cum',
      null,
      el('span.exp-line-swatch', { 'aria-hidden': 'true' }),
      el('span', { text: 'Cumulative' }),
    ),
  );
  legendEl.replaceChildren(...items);
}

function fillTooltip(tip, b, model) {
  const cnt = b.count === 1 ? '1 entry' : `${b.count} entries`;
  const rows = [
    el('div.exp-tip-title', { text: formatBucketSpan(b.key, model.granularity) }),
    el(
      'div.exp-tip-row',
      null,
      el('span.exp-tip-k', { text: `Period (${cnt})` }),
      el('strong.exp-tip-v', { text: formatMoney(b.total, model.currency) }),
    ),
  ];
  for (const s of model.series) {
    const v = b.values[s.key] || 0;
    if (v <= 0) continue;
    rows.push(
      el(
        'div.exp-tip-row.exp-tip-sub',
        null,
        el('span.exp-tip-k', null, el(`span.exp-dot.exp-bg-${s.color}`, { 'aria-hidden': 'true' }), s.label),
        el('span.exp-tip-v', { text: formatMoney(v, model.currency) }),
      ),
    );
  }
  rows.push(
    el(
      'div.exp-tip-row.exp-tip-cum',
      null,
      el('span.exp-tip-k', { text: 'Cumulative' }),
      el('strong.exp-tip-v', { text: formatMoney(b.cumulative, model.currency) }),
    ),
  );
  tip.replaceChildren(...rows);
}

function positionTooltip(tip, wrap, cx) {
  const w = wrap.clientWidth || 640;
  const tw = tip.offsetWidth || 200;
  const left = cx + 14 + tw <= w ? cx + 14 : Math.max(8, cx - tw - 14);
  tip.style.left = Math.round(left) + 'px';
  tip.style.top = '10px';
}

function buildSvg(model, width, handlers) {
  const W = Math.max(320, Math.round(width));
  const H = CHART_H;
  const pw = Math.max(120, W - MARGIN.l - MARGIN.r);
  const ph = H - MARGIN.t - MARGIN.b;
  const leftScale = niceMoneyScale(Math.max(model.maxPeriod * 1.12, 1), 4);
  const rightScale = niceMoneyScale(Math.max(model.maxCumulative * 1.08, 1), 4);
  const yL = (v) => MARGIN.t + ph - (v / leftScale.max) * ph;
  const yR = (v) => MARGIN.t + ph - (v / rightScale.max) * ph;
  const slot = pw / Math.max(1, model.buckets.length);

  const out = svg('svg', {
    class: 'exp-svg',
    width: W,
    height: H,
    viewBox: `0 0 ${W} ${H}`,
    role: 'group',
    'aria-label': `Spend and cumulative total over time in ${model.currency}`,
  });
  drawAxes(out, { W, H, ph, leftScale, rightScale, currency: model.currency });
  drawXLabels(out, { buckets: model.buckets, granularity: model.granularity, slot, H });
  drawBars(out, { buckets: model.buckets, series: model.series, slot, yL });
  drawCumulative(out, { buckets: model.buckets, slot, yR });
  const crosshair = svg('line', { class: 'exp-crosshair', x1: 0, x2: 0, y1: MARGIN.t, y2: H - MARGIN.b, visibility: 'hidden' });
  out.append(crosshair);
  drawHits(out, {
    buckets: model.buckets,
    model,
    slot,
    ph,
    onHover: (b, cx) => {
      crosshair.setAttribute('x1', String(cx));
      crosshair.setAttribute('x2', String(cx));
      crosshair.setAttribute('visibility', 'visible');
      handlers.onHover(b, cx);
    },
    onLeave: () => {
      crosshair.setAttribute('visibility', 'hidden');
      handlers.onLeave();
    },
  });
  return out;
}

/**
 * Creates a responsive dual-axis spend + cumulative SVG chart.
 * @returns {{ root: HTMLElement, update: (model: any) => void, destroy: () => void }}
 */
export function createSpendChart() {
  const legend = el('ul.exp-legend', { 'aria-label': 'Chart legend' });
  const stage = el('div.exp-chart-stage');
  const tip = el('div.exp-tip', { role: 'tooltip', hidden: true });
  const wrap = el('div.exp-chart-wrap', null, stage, tip);
  const root = el('div.exp-chart', null, legend, wrap);
  let current = /** @type {ReturnType<typeof import('./model.js').buildChartSeries> | null} */ (null);
  let lastWidth = 0;

  const paint = () => {
    if (!current) return;
    if (!current.buckets.length || current.totalSpend <= 0) {
      legend.replaceChildren();
      stage.replaceChildren(el('div.exp-chart-empty', { text: 'No spending in the selected range' }));
      tip.hidden = true;
      return;
    }
    renderLegend(legend, current.series);
    const width = stage.clientWidth || 720;
    lastWidth = width;
    const node = buildSvg(current, width, {
      onHover: (b, cx) => {
        fillTooltip(tip, b, current);
        tip.hidden = false;
        positionTooltip(tip, wrap, cx);
      },
      onLeave: () => {
        tip.hidden = true;
      },
    });
    stage.replaceChildren(node);
  };

  const ro = new ResizeObserver(() => {
    const w = stage.clientWidth;
    if (w > 0 && Math.abs(w - lastWidth) > 2) paint();
  });
  ro.observe(stage);

  return {
    root,
    update(model) {
      current = model;
      paint();
    },
    destroy() {
      ro.disconnect();
    },
  };
}
