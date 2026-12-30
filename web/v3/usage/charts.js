// Hand-made SVG charts for the Usage and System pages (no library). Each chart
// takes the width it may use and returns one <svg>. Every mark that stands for a
// number carries data-chart-tip (the exact figure; the page's chart tip shows
// it on hover and on keyboard focus), tabindex and an aria-label with the same
// words, so a chart can be read by keyboard and by screen reader. Colours come
// only from the classes in usage.css (which read the --v3 tokens).

import { svg, fmtExact, fmtTokens, fmtPct, dayLabel, dayNum, niceScale } from './ui.js';
import { daySpan } from '../../app/util.js';

const SERIES = 6; // classes s0..s5

/**
 * The class of the colour of the i-th series.
 * @param {number} i
 */
export const seriesClass = (i) => 's' + (i % SERIES);

function mark(node, text) {
  node.setAttribute('data-chart-tip', text);
  node.setAttribute('tabindex', '0');
  node.setAttribute('role', 'img');
  node.setAttribute('aria-label', text.replace(/\n/g, ', '));
  return node;
}

function root(w, h, label) {
  return svg('svg', { class: 'v3u-svg', width: w, height: h, viewBox: `0 0 ${w} ${h}`, role: 'group', 'aria-label': label });
}

// The grid lines of a y axis and their values, from left to right.
function gridLines(out, ticks, y, left, right) {
  for (const t of ticks) {
    out.append(svg('line', { class: 'v3u-grid', x1: left, x2: right, y1: y(t), y2: y(t) }));
    out.append(svg('text', { class: 'v3u-axis', x: left - 8, y: y(t) + 4, 'text-anchor': 'end' }, t === 0 ? '0' : fmtTokens(t)));
  }
}

// The band behind the days of this week, with its words where it holds them.
function weekBand(out, { W, m, ph, slot, days, weekFrom }) {
  const wide = (days.length - weekFrom) * slot;
  out.append(svg('rect', { class: 'v3u-weekband', x: m.l + weekFrom * slot, y: 0, width: wide, height: m.t + ph }));
  // The words as .v3u-axis-label draws them: capitals, spaced by 0.04em. A week
  // of a day or two can be narrower than they are; its days are marked all the same.
  const words = 'This week';
  if (wide < labelRuler('600 11.5px')(words.toUpperCase()) + words.length * 0.04 * 11.5) return;
  // With little room to spare they end with the band.
  const narrow = wide < 84;
  out.append(
    svg(
      'text',
      { class: 'v3u-axis-label', x: narrow ? W - m.r : m.l + weekFrom * slot + 8, y: 15, 'text-anchor': narrow ? 'end' : 'start' },
      words,
    ),
  );
}

// How the days are named under their bars. Every day is named, as fully as the
// names fit: with the weekday, without it, or by the number. Only where not even
// the numbers fit does every second day go unnamed, the last one never.
function dayNames(days, slot) {
  const wide = labelRuler();
  const fits = (name, gap) => days.every((d) => wide(name(d)) + gap <= slot);
  const name = [dayLabel, (d) => dayLabel(d, true)].find((f) => fits(f, 6)) || dayNum;
  const step = fits(name, 3) ? 1 : 2; // numbers may stand closer than words
  return { name, step };
}

// The whole column of a day, which a bar leaves open above it: its total and
// every series of it.
function dayHit({ series, value, unseen, unit, m, ph, slot, totals }, d, i) {
  const lines = [dayLabel(d), daySpan(d), unseen && unseen.has(d) ? 'Not known' : 'Total ' + fmtExact(totals[i]) + ' ' + unit];
  for (const s of series) {
    const v = value(d, s.key);
    if (v > 0) lines.push(s.label + ': ' + fmtExact(v));
  }
  return mark(
    svg('rect', { class: 'v3u-hit', x: m.l + i * slot, y: m.t - 8, width: slot, height: ph + 8, 'data-day': d, 'data-kind': 'day' }),
    lines.join('\n'),
  );
}

// A day's bar: one part for each series that counted, the first at the foot.
function daySegments(out, { series, value, unit, bw, y }, d, x0) {
  let acc = 0;
  series.forEach((s, k) => {
    const v = value(d, s.key);
    if (v <= 0) return;
    const yTop = y(acc + v),
      yBot = y(acc);
    acc += v;
    out.append(
      mark(
        svg('rect', {
          class: 'v3u-seg ' + (s.cls || seriesClass(k)),
          x: x0,
          y: yTop,
          width: bw,
          height: Math.max(0.5, yBot - yTop),
          'data-day': d,
          'data-series': s.key,
          'data-kind': 'segment',
          'data-value': v,
        }),
        s.label + ' · ' + dayLabel(d) + '\n' + daySpan(d) + '\n' + fmtExact(v) + ' ' + unit,
      ),
    );
  });
}

// The number over a day's bar, on a ground of its own (the stylesheet's), that
// of this week's band where it stands on one. One the even-pace line would cross
// stands above the line.
function dayTotal({ y, pace }, total, x, now) {
  let at = y(total) - 5;
  if (pace && y(pace) > at - 12 && y(pace) < at + 4) at = y(pace) - 4;
  return svg('text', { class: 'v3u-total' + (now ? ' now' : ''), x, y: at, 'text-anchor': 'middle' }, fmtTokens(total));
}

// A day's column, its number and its name.
function drawDay(out, plot, d, i) {
  const { days, m, H, slot, bw, totals, weekFrom, name, step } = plot;
  const x0 = m.l + i * slot + (slot - bw) / 2;
  out.append(dayHit(plot, d, i));
  daySegments(out, plot, d, x0);
  // A week's seven columns name their totals only where the words do not touch.
  if (slot >= (days.length > 7 ? 30 : 44) && totals[i] > 0)
    plot.numbers.push(dayTotal(plot, totals[i], x0 + bw / 2, i >= (weekFrom ?? days.length)));
  if ((days.length - 1 - i) % step === 0) {
    out.append(
      svg(
        'text',
        { class: 'v3u-axis v3u-day' + (i >= (weekFrom ?? 99) ? ' now' : ''), x: x0 + bw / 2, y: H - 14, 'text-anchor': 'middle' },
        name(d),
      ),
    );
  }
}

/**
 * Tokens per day, stacked by series. weekFrom: the index of the first day of
 * this week; pace: the tokens per day of an even spend of the budget (a dashed
 * line, named in the page's legend), or null; unseen: the days nothing is known
 * about (no bar, and no 0).
 * @param {{ width: number, height?: number, days: string[], series: { key: string, label: string, cls: string }[],
 *   value: (day: string, key: string) => number, weekFrom: number | null, pace: number | null,
 *   unseen?: Set<string>, unit?: string, label: string }} o
 */
export function stackedDays({ width, height = 320, days, series, value, weekFrom, pace, unseen, unit = 'tokens', label }) {
  // The top strip holds the words of this week's band, above the highest bar's number.
  const m = { l: 58, r: 14, t: 40, b: 34 };
  const W = width,
    H = height;
  const pw = W - m.l - m.r,
    ph = H - m.t - m.b;
  const totals = days.map((d) => series.reduce((n, s) => n + value(d, s.key), 0));
  const top = Math.max(...totals, pace || 0, 1);
  const sc = niceScale(top * 1.04, 4);
  const y = (v) => m.t + ph - (v / sc.max) * ph;
  const slot = pw / days.length;
  const bw = Math.min(54, slot * 0.64);
  const out = root(W, H, label || 'Tokens per day');
  if (weekFrom != null && weekFrom >= 0 && weekFrom < days.length) weekBand(out, { W, m, ph, slot, days, weekFrom });
  gridLines(out, sc.ticks, y, m.l, W - m.r);
  const names = dayNames(days, slot);
  const numbers = /** @type {Node[]} */ ([]);
  const plot = { days, series, value, weekFrom, pace, unseen, unit, m, H, ph, slot, bw, y, totals, numbers, ...names };
  days.forEach((d, i) => drawDay(out, plot, d, i));
  // The even-pace line of the budget: no words in the plot, where a bar may stand.
  if (pace) out.append(svg('line', { class: 'v3u-pace', x1: m.l, x2: W - m.r, y1: y(pace), y2: y(pace) }));
  // The numbers last: no line runs over them.
  out.append(...numbers);
  return out;
}

const ALERT_MARKS = [50, 75, 90, 100];

/**
 * The marks of the budget's gauge and the state of each: sent, reached (no alert
 * recorded) or ahead. The marks are the levels of the week's alerts, else the
 * usual ones, and every level an alert was sent at; left to right.
 * @param {number} used
 * @param {number} budget
 * @param {number[] | null} [alertsSent]
 * @param {number[] | null} [levels]
 */
function markStates(used, budget, alertsSent, levels) {
  const own = levels && levels.length ? levels : ALERT_MARKS;
  return [...new Set([...own, ...(alertsSent || [])])]
    .sort((a, b) => a - b)
    .map((p) => {
      const at = (budget * p) / 100;
      const sent = (alertsSent || []).includes(p);
      return { percent: p, tokens: at, state: sent ? 'sent' : used >= at ? 'reached' : 'ahead' };
    });
}

// The pins' radius, and how far apart two centres stay (their strokes too).
const PIN_R = 7;
const PIN_STEP = 18;

// Where the pins stand: at their marks (given left to right) where there is room,
// else moved along, inside the chart.
function apart(at, W) {
  const out = [];
  for (const a of at) out.push(Math.max(a, out.length ? out[out.length - 1] + PIN_STEP : PIN_R + 1));
  let to = W - PIN_R - 1;
  for (let i = out.length - 1; i >= 0; i--) {
    out[i] = Math.min(out[i], to);
    to = out[i] - PIN_STEP;
  }
  return out;
}

// Says how wide a label of a chart is drawn, at the size given (.v3u-axis's by
// default) in the page's face. Measure with it before another one is asked for.
let ruler = /** @type {CanvasRenderingContext2D | null} */ (null);
function labelRuler(size = '12px') {
  const face = /** @type {CanvasRenderingContext2D} */ (ruler || document.createElement('canvas').getContext('2d'));
  ruler = face;
  face.font = size + ' ' + getComputedStyle(document.body).fontFamily;
  return (/** @type {string} */ text) => face.measureText(text).width;
}

const GAUGE_Y = 46,
  GAUGE_H = 22;

const fillTip = ({ used, budget, span, past }) =>
  (past ? 'That week' : 'This week') +
  '\n' +
  (span ? span + '\n' : '') +
  fmtExact(used) +
  ' of ' +
  fmtExact(budget) +
  ' tokens\n' +
  fmtPct((used / budget) * 100, 1) +
  ' of the budget';

function pinTip(mk, used, past) {
  const word =
    mk.state === 'sent' ? 'alert sent' : mk.state === 'reached' ? 'reached, no alert recorded' : past ? 'not reached' : 'not reached yet';
  const toGo = !past && mk.state === 'ahead' ? '\n' + fmtExact(mk.tokens - used) + ' still to go' : '';
  return mk.percent + ' % of the budget\n' + fmtExact(mk.tokens) + ' tokens\n' + word + toGo;
}

// Each mark's line and pin. Far over the budget the marks stand too close for
// their pins: the pins then spread out, higher up, each joined to its mark.
function gaugePins(out, { marks, x, W, used, past }) {
  const pins = apart(
    marks.map((mk) => x(mk.tokens)),
    W,
  );
  const spread = marks.some((mk, i) => Math.abs(pins[i] - x(mk.tokens)) > 0.5);
  const py = GAUGE_Y - (spread ? 30 : 16);
  marks.forEach((mk, i) => {
    const mx = x(mk.tokens),
      px = pins[i];
    out.append(svg('line', { class: 'v3u-mark ' + mk.state, x1: mx, x2: mx, y1: GAUGE_Y - 8, y2: GAUGE_Y + GAUGE_H + 8 }));
    if (spread) out.append(svg('line', { class: 'v3u-mark ' + mk.state, x1: px, x2: mx, y1: py + PIN_R, y2: GAUGE_Y - 8 }));
    out.append(mark(svg('circle', { class: 'v3u-pin ' + mk.state, cx: px, cy: py, r: PIN_R }), pinTip(mk, used, past)));
    if (mk.state === 'sent') out.append(svg('path', { class: 'v3u-check', d: `M${px - 3} ${py} l2.2 2.4 l4 -4.6`, fill: 'none' }));
  });
}

// Where the words under the marks stand, beside the "0" at the left end: with
// the tokens where they fit; else without them (each pin's tip holds them).
function markLabels({ marks, x, W }, left) {
  const labelWidth = labelRuler();
  const zero = [left, left + labelWidth('0')];
  const spots = (words) => marks.map((mk) => ({ words: words(mk), at: x(mk.tokens), w: labelWidth(words(mk)) + 3 }));
  const short = (mk) => mk.percent + ' %';
  return (
    underMarks(
      spots((mk) => short(mk) + ' · ' + fmtTokens(mk.tokens)),
      W,
      zero,
    ) ||
    underMarks(spots(short), W, zero) ||
    alongRows(spots(short), W, zero)
  );
}

/**
 * The week against the budget, with the alert marks. past: a saved week, of
 * which nothing is "this week" or still to come.
 * @param {{ width: number, used: number, budget: number, alertsSent?: number[] | null,
 *   alertMarks?: number[] | null, span: string, past?: boolean }} o
 */
export function gauge({ width, used, budget, alertsSent, alertMarks, span, past }) {
  const W = width;
  let H = 104;
  const m = { l: 12, r: 18 };
  const pw = W - m.l - m.r;
  const marks = markStates(used, budget, alertsSent, alertMarks);
  const maxV = Math.max(budget * 1.08, used * 1.04, marks[marks.length - 1].tokens * 1.04);
  const x = (v) => m.l + (v / maxV) * pw;
  const ratio = used / budget;
  const level = ratio >= 0.9 ? 'bad' : ratio >= 0.75 ? 'warn' : 'ok';
  const out = root(W, H, 'The week against the weekly budget');
  out.append(svg('rect', { class: 'v3u-track', x: m.l, y: GAUGE_Y, width: pw, height: GAUGE_H, rx: 6 }));
  const fill = svg('rect', { class: 'v3u-fill ' + level, x: m.l, y: GAUGE_Y, width: Math.max(2, x(used) - m.l), height: GAUGE_H, rx: 6 });
  out.append(mark(fill, fillTip({ used, budget, span, past })));
  // Overrun stripe past 100 %.
  if (used > budget) out.append(svg('rect', { class: 'v3u-over', x: x(budget), y: GAUGE_Y, width: x(used) - x(budget), height: GAUGE_H }));
  gaugePins(out, { marks, x, W, used, past });
  const under = GAUGE_Y + GAUGE_H + 24;
  const labels = markLabels({ marks, x, W }, m.l);
  for (const l of labels) {
    out.append(
      svg('text', { class: 'v3u-axis v3u-mark-label', x: l.left + l.w / 2, y: under + 16 * l.row, 'text-anchor': 'middle' }, l.words),
    );
  }
  out.append(svg('text', { class: 'v3u-axis v3u-mark-label', x: m.l, y: under }, '0'));
  if (labels.some((l) => l.row)) {
    H += 16;
    out.setAttribute('height', String(H));
    out.setAttribute('viewBox', `0 0 ${W} ${H}`);
  }
  return out;
}

// The marks' labels take two rows at most. spots: {words, at, w}, left to right.
const GAP = 6;

// Each label under its mark (inside the chart), in the first row with room; null
// where two rows are not enough.
function underMarks(spots, W, zero) {
  const rows = [[zero], []];
  for (const l of spots) {
    l.left = Math.max(0, Math.min(W - l.w, l.at - l.w / 2));
    l.row = rows.findIndex((taken) => taken.every(([a, b]) => l.left + l.w + GAP <= a || l.left >= b + GAP));
    if (l.row < 0) return null;
    rows[l.row].push([l.left, l.left + l.w]);
  }
  return spots;
}

// Marks too close for that: the rows take turns, and a label moves along its row.
function alongRows(spots, W, zero) {
  [0, 1].forEach((row) => {
    const line = spots.filter((_, i) => i % 2 === row);
    let from = row ? 0 : zero[1] + GAP;
    for (const l of line) {
      l.row = row;
      l.left = Math.max(from, l.at - l.w / 2);
      from = l.left + l.w + GAP;
    }
    let to = W;
    for (const l of line.reverse()) {
      l.left = Math.min(l.left, to - l.w);
      to = l.left - GAP;
    }
  });
  return spots;
}

/**
 * Horizontal bars: the kinds, the top tasks, jobs and bots, the deaths by class.
 * @param {{ width: number, rowH?: number, labelW?: number, label: string, max?: number,
 *   items: { label: string, value: number, tip?: string, cls?: string, hatch?: boolean, text?: string | null }[] }} o
 */
export function hbars({ width, items, rowH = 30, labelW, label, max }) {
  const lw = labelW || Math.min(200, Math.max(96, width * 0.3));
  const m = { r: 92 };
  const W = width,
    H = items.length * rowH + 6;
  const top = max || Math.max(...items.map((i) => i.value), 1);
  const bw = W - lw - m.r;
  const out = root(W, H, label || 'Bars');
  items.forEach((it, i) => {
    const y = 3 + i * rowH;
    const w = it.value > 0 ? Math.max(2, (it.value / top) * bw) : 0;
    const g = svg('g', { class: 'v3u-row' });
    g.append(svg('rect', { class: 'v3u-rowbg', x: 0, y, width: W, height: rowH - 2, rx: 4 }));
    g.append(svg('text', { class: 'v3u-rowlabel', x: lw - 10, y: y + rowH / 2 + 3, 'text-anchor': 'end' }, it.label));
    g.append(
      svg('rect', {
        class: 'v3u-bar ' + (it.cls || 's0') + (it.hatch ? ' hatch' : ''),
        x: lw,
        y: y + 5,
        width: w,
        height: rowH - 12,
        rx: 3,
      }),
    );
    g.append(svg('text', { class: 'v3u-rowvalue', x: lw + w + 8, y: y + rowH / 2 + 3 }, it.text != null ? it.text : fmtTokens(it.value)));
    out.append(mark(g, it.tip));
  });
  return out;
}

/**
 * Points over time with a trend line: the tokens per finished task. from, to:
 * the window in ms; days: the dates of the axis.
 * @param {{ width: number, height?: number, points: { t: number, v: number, tip: string, id: string }[],
 *   from: number, to: number, days: string[], label: string }} o
 */
export function dots({ width, height = 280, points, from, to, days, label }) {
  const m = { l: 58, r: 16, t: 18, b: 34 };
  const W = width,
    H = height;
  const pw = W - m.l - m.r,
    ph = H - m.t - m.b;
  const sc = niceScale(Math.max(...points.map((p) => p.v), 1) * 1.08, 4);
  const x = (t) => m.l + ((t - from) / (to - from)) * pw;
  const y = (v) => m.t + ph - (v / sc.max) * ph;
  const out = root(W, H, label || 'Tokens per finished task');
  gridLines(out, sc.ticks, y, m.l, W - m.r);
  const step = days.length > 10 ? 2 : 1;
  days.forEach((d, i) => {
    if ((days.length - 1 - i) % step) return;
    const tx = x(Date.parse(d + 'T12:00:00Z'));
    out.append(
      svg(
        'text',
        { class: 'v3u-axis', x: tx, y: H - 12, 'text-anchor': 'middle' },
        dayNum(d) + (dayNum(d) === '1' || i === 0 ? ' ' + dayLabel(d, true).split(' ')[1] : ''),
      ),
    );
  });
  const pts = [...points].sort((a, b) => a.t - b.t);
  if (pts.length >= 3) {
    const trend = pts.map((p, i) => {
      const win = pts.slice(Math.max(0, i - 2), i + 3);
      return [x(p.t), y(win.reduce((n, q) => n + q.v, 0) / win.length)];
    });
    out.append(
      svg('polyline', { class: 'v3u-trend', points: trend.map((p) => p[0].toFixed(1) + ',' + p[1].toFixed(1)).join(' '), fill: 'none' }),
    );
  }
  for (const p of pts) {
    out.append(mark(svg('circle', { class: 'v3u-dot', cx: x(p.t), cy: y(p.v), r: 5.5, 'data-task': p.id, 'data-value': p.v }), p.tip));
  }
  return out;
}
