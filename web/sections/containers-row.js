// One row of the Containers list: its status sign, names, links, restarts, CPU
// sparkline, CPU and memory meters, uptime and menu, and how a live update
// changes them in place.

import { el, longDuration, ms, plural } from '../app/util.js';
import { copyText } from '../app/clipboard.js';
import { ghIcon, relative, boxRow, statusIcon, selectMenu, iconButton, flash } from '../app/gh.js';
import { bytes, percent, shortImage, stateWord, statusOf, sideWord, isEnded, projectOf } from './containers-model.js';

/** @typedef {import('./containers.js').Page} Page */
/** @typedef {import('./containers-model.js').Container} Container */
/** @typedef {any} Row one container's parts, as makeRow made them */

const SPARK_W = 120,
  SPARK_H = 22,
  SPARK_POINTS = 120; // the sparkline's drawing space
const MAX_LINKS = 2; // what the full row's column and the two-line row's meta line have room for
const SVGNS = 'http://www.w3.org/2000/svg';

/**
 * Writes a node's text without touching one that already says it.
 *
 * @param {Node} node
 * @param {string} text
 */
export function setText(node, text) {
  if (node.textContent !== text) node.textContent = text;
}

/**
 * Replaces a status icon only when it changes (a live update never rebuilds it).
 * @param {Record<string, any>} holder keeps the icon under `key`
 * @param {string} key
 * @param {import('./containers-model.js').Status} st
 * @returns the icon now
 */
export function setStatus(holder, key, st) {
  const sig = st.kind + '|' + !!st.spin + '|' + st.title;
  if (holder[key + 'Sig'] === sig) return holder[key];
  const next = statusIcon(st.kind, { title: st.title, spin: st.spin });
  if (holder[key] && holder[key].isConnected) holder[key].replaceWith(next);
  holder[key + 'Sig'] = sig;
  holder[key] = next;
  return next;
}

/**
 * A menu's pop-up sits on the screen, not in the list: a scrolled list never
 * clips it and never grows a scroll bar for it. It opens below the button,
 * above it when there is no room, and stays inside the window.
 * @param {Page} page remembers the menu, which a scroll of the list closes
 * @param {any} m the menu that opened
 */
export function placeMenu(page, m) {
  const pop = m.root.querySelector('.gh-menu-pop');
  Object.assign(pop.style, { position: 'fixed', top: '0px', left: '0px', right: 'auto', bottom: 'auto' });
  const origin = pop.getBoundingClientRect(); // where the containing block starts
  const b = m.button.getBoundingClientRect();
  const w = pop.offsetWidth;
  const h = pop.offsetHeight;
  let top = b.bottom + 4;
  if (top + h > innerHeight - 8 && b.top - 4 - h > 8) top = b.top - 4 - h;
  let left = m.root.classList.contains('is-right') ? b.right - w : b.left;
  left = Math.max(8, Math.min(left, innerWidth - w - 8));
  pop.style.top = Math.round(top - origin.top) + 'px';
  pop.style.left = Math.round(left - origin.left) + 'px';
  page.openedMenu = m;
}

/**
 * The menu of a row or a group: a plain list of actions behind "...".
 * @param {Page} page
 * @param {string} labelText
 * @param {(verb: string) => void} onSelect
 */
export function actionMenu(page, labelText, onSelect) {
  const kebab = iconButton('kebab', labelText, { small: true, kind: 'invisible' });
  kebab.classList.add('ctr-kebab');
  const menu = selectMenu({
    plain: true,
    align: 'right',
    button: kebab,
    items: [],
    onSelect,
    onOpen: (m) => placeMenu(page, m),
  });
  menu.root.classList.add('ctr-menu');
  return { menu, kebab };
}

/** CPU or memory: the number (right-aligned) with a thin 2 px meter under it. */
function meter(cls, label) {
  const fill = el('i.ctr-bar-fill');
  const value = el('span.ctr-u-value');
  const limit = el('span.ctr-u-limit');
  const node = el(
    'span.' + cls,
    null,
    el('span.ctr-u-label', { text: label + ' ' }),
    value,
    limit,
    el('span.ctr-bar', { 'aria-hidden': 'true' }, fill),
  );
  return { node, fill, value, limit };
}

/**
 * The sparkline of a row: CPU over the last hour as a thin green line (flat
 * when idle, a peak when busy; scaled to the container's own peak but never
 * below 10% of a core, so noise stays flat), on a faint baseline. Memory is in
 * its tooltip.
 */
function makeSpark() {
  const svg = document.createElementNS(SVGNS, 'svg');
  svg.setAttribute('class', 'ctr-spark');
  svg.setAttribute('viewBox', '0 0 ' + SPARK_W + ' ' + SPARK_H);
  svg.setAttribute('role', 'img');
  svg.setAttribute('preserveAspectRatio', 'none');
  const base = document.createElementNS(SVGNS, 'line');
  base.setAttribute('class', 'ctr-spark-base');
  base.setAttribute('x1', '0');
  base.setAttribute('x2', String(SPARK_W));
  base.setAttribute('y1', String(SPARK_H - 1));
  base.setAttribute('y2', String(SPARK_H - 1));
  const line = document.createElementNS(SVGNS, 'path');
  line.setAttribute('class', 'ctr-spark-line');
  svg.append(base, line);
  return { svg, line };
}

/**
 * The path of a row's sparkline.
 *
 * @param {number[]} cpu the readings, the newest at the right edge
 * @returns {string}
 */
function sparkPath(cpu) {
  const n = cpu.length;
  const max = Math.max(10, ...cpu);
  const step = SPARK_W / (SPARK_POINTS - 1);
  const pts = cpu.map((v, i) => [SPARK_W - (n - 1 - i) * step, SPARK_H - 2 - (v / max) * (SPARK_H - 4)]);
  if (n === 1) pts.unshift([pts[0][0] - step, pts[0][1]]);
  return pts.map((p, i) => (i ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join(' ');
}

/**
 * What the sparkline's tooltip says.
 *
 * @param {number[]} cpu
 * @param {number[]} mem in MiB
 * @returns {string}
 */
function sparkTip(cpu, mem) {
  const said = 'CPU, last hour: peak ' + percent(Math.max(...cpu)) + ', now ' + percent(cpu[cpu.length - 1]);
  if (!mem.length) return said;
  const lo = Math.min(...mem),
    hi = Math.max(...mem);
  const range = (lo === hi ? '' : lo.toFixed(0) + ' to ') + hi.toFixed(0);
  return said + ' · memory ' + range + ' MiB, now ' + mem[mem.length - 1].toFixed(0) + ' MiB';
}

/** @param {Row} r */
function updateSpark(r) {
  const c = r.c;
  const cpu = c.cpuHistory || [];
  const mem = c.memHistory || [];
  const sig = cpu.join(',') + '|' + mem[mem.length - 1];
  r.spark.svg.classList.toggle('is-off', cpu.length === 0 || isEnded(c));
  if (r.sparkSig === sig) return;
  r.sparkSig = sig;
  if (!cpu.length) {
    r.spark.line.setAttribute('d', '');
    r.spark.svg.removeAttribute('data-tip');
    return;
  }
  r.spark.line.setAttribute('d', sparkPath(cpu));
  const tip = sparkTip(cpu, mem);
  r.spark.svg.setAttribute('data-tip', tip);
  r.spark.svg.setAttribute('aria-label', tip);
}

async function copyUrl(text, btn) {
  const ok = await copyText(text, btn);
  btn.dataset.copied = ok ? 'Copied' : 'Copy failed';
  btn.setAttribute('aria-label', btn.dataset.copied);
  clearTimeout(btn.copyTimer);
  btn.copyTimer = setTimeout(() => {
    delete btn.dataset.copied;
    btn.setAttribute('aria-label', 'Copy ' + text);
  }, 1500);
}

function linkItem(port) {
  const url = 'http://localhost:' + port;
  const a = el('a.ctr-link', { href: url, target: '_blank', rel: 'noopener noreferrer', text: 'localhost:' + port });
  const b = el('button.ctr-copy-url', { type: 'button', 'aria-label': 'Copy ' + url, title: 'Copy ' + url });
  b.append(ghIcon('copy'));
  b.addEventListener('click', (e) => {
    e.stopPropagation();
    copyUrl(url, b);
  });
  return el('span.ctr-link-item', null, a, b);
}

/**
 * Two copies of the cell exist per row: a column of the full row, and a part of
 * the meta line in the two-line row; the style shows one.
 */
function makeLinks(cls, max) {
  const main = el('span.ctr-links-main');
  const extra = el('span.ctr-links-extra');
  return { node: el('span.ctr-links.' + cls, null, main, extra), main, extra, max };
}

/** "+n": how many of the ports have no link in sight, their addresses on hover. */
function sayMore(cell, seen) {
  const rest = cell.ports.filter((_, i) => !seen.includes(cell.items[i]));
  const title = rest.map((p) => 'localhost:' + p).join(', ');
  cell.more.hidden = !rest.length;
  setText(cell.more, '+' + rest.length);
  if (cell.more.title !== title) cell.more.title = title;
}

/** Whether a node went to a further line, below the one that shows. */
const wraps = (node, line) => node.getBoundingClientRect().top >= line.getBoundingClientRect().bottom - 1;

/** Takes the links that wrap out of their rows, one a row at a time, until each line holds what it shows. */
function dropWrapped(fits) {
  let left = fits.filter((f) => f.cell.more);
  while (left.length) {
    left = left.filter(({ line, cell, seen }) => seen.length && wraps(cell.more.hidden ? seen[seen.length - 1] : cell.more, line));
    for (const { cell, seen } of left) {
      seen.pop().hidden = true;
      sayMore(cell, seen);
    }
  }
}

/**
 * In the two-line row the links share line 2 with the image and the uptime. One
 * that does not fit there is left out whole, so it cannot be focused either,
 * and "+n" counts it. All rows are measured together, then changed together: a
 * long list is laid out a few times, not once a row.
 * @param {Map<string, Row>} rows
 */
export function fitLinks(rows) {
  const fits = [];
  for (const { line, shares, linksInline: cell } of rows.values()) if (line.clientWidth) fits.push({ line, shares, cell });
  for (const { line, cell } of fits) {
    line.classList.remove('is-tight');
    for (const item of cell.items) if (item.hidden) item.hidden = false;
  }
  // (A narrow list shows one link at most: its style hides the others.)
  for (const f of fits) f.seen = f.cell.items.filter((i) => i.getClientRects().length);
  for (const { cell, seen } of fits) if (cell.more) sayMore(cell, seen);
  dropWrapped(fits);
  // No room for the count either, or for the uptime: what shares the line gives way.
  const tight = fits.filter(({ line, shares, cell }) =>
    [cell.more, ...shares].some((node) => node && !node.hidden && node.getClientRects().length && wraps(node, line)),
  );
  for (const { line } of tight) line.classList.add('is-tight');
}

/** The links of a cell, built anew only for other ports. */
function fillPorts(cell, ports) {
  const sig = ports.join(',');
  if (cell.sig === sig) return;
  cell.sig = sig;
  cell.ports = ports;
  cell.main.textContent = '';
  cell.items = ports.slice(0, cell.max).map((port) => linkItem(port));
  cell.main.append(...cell.items);
  // The links that are measured (fitLinks) may lose some at any width.
  cell.more = ports.length > cell.max || (cell.measured && ports.length) ? el('span.ctr-link-more') : null;
  if (cell.more) {
    cell.main.append(cell.more);
    sayMore(cell, cell.items);
  }
}

/** @param {Container} c */
function restartsNode(c) {
  const t = el('span.ctr-restarts', {
    title:
      'Restarted ' +
      plural(/** @type {number} */ (c.restarts), 'time', 'times') +
      (c.restartedAt ? '; last restart ' + relative(ms(c.restartedAt)) : ''),
  });
  t.append(ghIcon('sync'), el('span', { text: String(c.restarts) }), el('span.ctr-u-label', { text: ' restarts' }));
  return t;
}

/** The restarts and the image's age beside the links. */
function fillExtra(cell, c, rs, age) {
  const sig = rs + '#' + age;
  if (cell.esig === sig) return;
  cell.esig = sig;
  cell.extra.textContent = '';
  if (rs) cell.extra.append(restartsNode(c));
  if (age) cell.extra.append(el('span.ctr-age', { text: age, title: age }));
}

function fillLinks(cell, c) {
  const ports = c.links || [];
  fillPorts(cell, ports);
  const rs = c.restarts > 0 ? c.restarts + '|' + (c.restartedAt || '') : '';
  const age = c.imageBuilt ? 'image built ' + relative(ms(c.imageBuilt)) : '';
  fillExtra(cell, c, rs, age);
  // The inline copy hides the image's age, so it counts only links and restarts.
  cell.node.classList.toggle('is-empty', !ports.length && !rs && (!age || cell.node.classList.contains('ctr-links-inline')));
}

/** A click anywhere on the row (not on a control or a selection of text) opens its log, as does a click on its name. */
function onRowClick(page, parts, e) {
  if (/** @type {Element} */ (e.target).closest('button, a, input, .gh-menu')) return;
  const sel = window.getSelection && window.getSelection();
  if (sel && !sel.isCollapsed && parts.li.contains(sel.anchorNode)) return;
  page.app.navigate('containers/' + parts.c.id);
}

function rowAction(page, r, verb) {
  if (verb === 'logs') {
    if (page.logId === r.c.id) page.app.back('#/containers');
    else page.app.navigate('containers/' + r.c.id);
    return;
  }
  page.ask(r.c, verb, r.kebab);
}

/** The pieces a row is made of, before they are placed in it. */
function rowPieces(page, parts) {
  const { menu, kebab } = actionMenu(page, 'Actions', (verb) => rowAction(page, parts, verb));
  return {
    name: el('button.ctr-name', { type: 'button' }),
    project: el('span.ctr-project'),
    image: el('span.ctr-image'),
    links: makeLinks('ctr-links-grid', MAX_LINKS),
    linksInline: makeLinks('ctr-links-inline', MAX_LINKS),
    uptime: el('span.ctr-uptime'),
    word: el('span.ctr-word'),
    spark: makeSpark(),
    cpu: meter('ctr-cpu', 'CPU'),
    mem: meter('ctr-mem', 'Mem'),
    menu,
    kebab,
    note: el('div.ctr-note', { hidden: true }),
    statusNode: el('span.ctr-status-slot'),
  };
}

/**
 * Makes the row of one container.
 * @param {Page} page
 * @param {Container} c
 * @returns {Row}
 */
export function makeRow(page, c) {
  const parts = /** @type {Row} */ ({ c });
  const p = rowPieces(page, parts);
  const li = boxRow({
    tag: 'li',
    attrs: { 'data-id': c.id },
    status: p.statusNode,
    title: [p.name],
    meta: el('span.ctr-meta', null, p.project, p.image, p.uptime, p.linksInline.node),
    side: [p.links.node, p.word, p.spark.svg, p.cpu.node, p.mem.node],
  });
  li.classList.add('ctr-row');
  li.append(p.menu.root, p.note);
  p.linksInline.measured = true;
  Object.assign(parts, p, {
    li,
    line: li.querySelector('.ctr-meta'),
    shares: [p.project, p.image, p.uptime],
    status: p.statusNode,
  });
  p.name.addEventListener('click', () => page.app.navigate('containers/' + parts.c.id));
  li.addEventListener('click', (e) => onRowClick(page, parts, e));
  return parts;
}

/** The largest memory in the list: the scale of a memory bar without a limit. */
function memScale(rows) {
  let max = 0;
  for (const r of rows.values()) if (typeof r.c.memory === 'number' && r.c.memory > max) max = r.c.memory;
  return max;
}

function setBar(fill, frac) {
  const f = Math.max(0, Math.min(1, isFinite(frac) ? frac : 0));
  const t = 'scaleX(' + f.toFixed(3) + ')';
  if (fill.style.transform !== t) fill.style.transform = t;
}

/** The status sign, the word beside the numbers and the name. */
function updateState(page, r, c, verb) {
  r.li.dataset.state = c.state;
  r.li.classList.toggle('is-selected', page.logId === c.id);
  const icon = setStatus(r, 'status', statusOf(c, verb));
  if (!icon.isConnected) r.statusNode.replaceWith(icon);
  r.word.dataset.state = c.state;
  setText(r.word, sideWord(c, verb));
  r.word.title = (c.status || c.rawState || '') + (c.health ? ' · health: ' + c.health : '');
  setText(r.name, c.name);
  r.name.title = c.name;
  r.name.setAttribute('aria-label', c.name + ', ' + stateWord(c) + (c.health ? ', ' + c.health : '') + ': show its log');
  r.name.setAttribute('aria-current', page.logId === c.id ? 'true' : 'false');
}

/** The project, the image, the links and the uptime. */
function updateMeta(page, r, c) {
  setText(r.image, shortImage(c.image));
  setText(r.project, c.project || '');
  const added = !!c.project && page.stacks.projects().has(projectOf(c));
  r.project.title = c.project ? 'Compose project ' + c.project + (added ? ' (added from a repository)' : '') : '';
  r.li.classList.toggle('is-added', added);
  r.project.hidden = !c.project || page.grouped || !page.multiProject;
  fillLinks(r.links, c);
  fillLinks(r.linksInline, c);
  r.image.title = c.image + (c.imageBuilt ? ' (image built ' + relative(ms(c.imageBuilt)) + ')' : '');
  updateUptime(page.app, r);
}

function updateMemory(page, r, c) {
  const memKnown = typeof c.memory === 'number';
  const limKnown = typeof c.memoryLimit === 'number' && c.memoryLimit > 0;
  setText(r.mem.value, memKnown ? bytes(c.memory) : '–');
  setText(r.mem.limit, memKnown && limKnown ? ' / ' + bytes(c.memoryLimit) : '');
  const scale = limKnown ? c.memoryLimit : memScale(page.rows) || 1;
  setBar(r.mem.fill, memKnown ? c.memory / /** @type {number} */ (scale) : 0);
  r.mem.node.title = memKnown
    ? 'Memory in use: ' + bytes(c.memory) + (limKnown ? ' of ' + bytes(c.memoryLimit) : ' (no limit)')
    : 'Memory in use: measuring…';
}

/** CPU and memory of running containers, as small bars with numbers. */
function updateMeters(page, r, c) {
  const off = isEnded(c) || c.state === 'restarting';
  r.cpu.node.classList.toggle('is-off', off);
  r.mem.node.classList.toggle('is-off', off);
  updateSpark(r);
  const cpuKnown = typeof c.cpu === 'number';
  setText(r.cpu.value, percent(c.cpu));
  setBar(r.cpu.fill, cpuKnown ? c.cpu / 100 : 0);
  r.cpu.node.title = cpuKnown ? 'CPU use: ' + percent(c.cpu) + ' of one core' : 'CPU use: measuring…';
  updateMemory(page, r, c);
}

/** Only the actions that fit the state; all wait while one runs. */
function updateMenu(r, c, verb) {
  r.li.toggleAttribute('data-busy', !!verb);
  const items = [];
  if (isEnded(c)) items.push({ value: 'start', text: 'Start', icon: 'play', disabled: !!verb });
  else
    items.push(
      { value: 'stop', text: 'Stop', icon: 'stop', danger: true, disabled: !!verb },
      { value: 'restart', text: 'Restart', icon: 'sync', disabled: !!verb },
    );
  items.push({ value: 'logs', text: 'Logs', icon: 'terminal' });
  const itemsSig = items.map((i) => i.value + (i.disabled ? '-' : '+')).join(' ');
  if (r.itemsSig !== itemsSig) {
    r.itemsSig = itemsSig;
    r.menu.setItems(items);
  }
  r.kebab.setAttribute('aria-label', 'Actions for ' + c.name);
  r.kebab.dataset.tip = 'Actions for ' + c.name;
}

/** The message of the last action that failed. */
function updateNote(r, err) {
  if (r.noteText === err) return;
  r.noteText = err;
  r.note.replaceChildren(err ? flash({ kind: 'error', text: err }) : '');
  r.note.hidden = !err;
}

/**
 * Changes a row in place to what was read of its container.
 * @param {Page} page
 * @param {Row} r
 */
export function updateRow(page, r) {
  const c = r.c;
  const verb = page.busy.get(c.id);
  updateState(page, r, c, verb);
  updateMeta(page, r, c);
  updateMeters(page, r, c);
  updateMenu(r, c, verb);
  updateNote(r, page.errors.get(c.id) || '');
}

/** The figures are all of one width, so only another pattern of them changes the width. */
const shape = (t) => t.replace(/\d/g, '0');

/**
 * Says how long the container runs, or its status once it does not.
 * @param {AppContext} app
 * @param {Row} r
 * @returns {boolean} whether its width may have changed: seconds that count on do not fit the list anew
 */
export function updateUptime(app, r) {
  const c = r.c;
  let text;
  if (!isEnded(c) && c.state !== 'restarting' && c.startedAt) {
    text = 'Up ' + longDuration(app.now() - ms(c.startedAt));
  } else {
    text = c.status || '';
  }
  const changed = shape(r.uptime.textContent) !== shape(text);
  setText(r.uptime, text);
  if (r.uptime.title !== text) r.uptime.title = text;
  return changed;
}
