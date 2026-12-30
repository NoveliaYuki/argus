// The elements of the log viewer and its toolbar: what the buttons, the filter
// and the empty viewer say, and Copy and Download of the whole log.

import { el, prefs } from '../app/util.js';
import { copyText } from '../app/clipboard.js';
import { sadSlime } from '../app/shell.js';
import { ghIcon, searchInput, statusIcon, button } from '../app/gh.js';
import { drop as dropTip } from '../app/tooltip.js';
import { setText } from './containers-row.js';
import * as buffer from './containers-lines.js';

/** @typedef {import('./containers-log.js').Log} Log */
/** @typedef {ReturnType<typeof createLogView>} LogView */

const COPY_LIMIT = 5 * 1024 * 1024;

/** A tool of the log's bar, its icon alone in sight. */
function tool(name, parts) {
  const b = /** @type {HTMLButtonElement} */ (button({ small: true, ...parts }));
  b.classList.add('ctr-tool', 'ctr-' + name, 'gh-btn-icon');
  return b;
}

function toolButtons(logTime, logWrap) {
  const timeBtn = tool('time', { icon: 'clock', text: 'Timestamps', label: 'Timestamps', pressed: logTime, tip: 'Timestamps' });
  const wrapBtn = tool('wrap', { icon: 'wrap', text: 'Wrap', label: 'Wrap long lines', pressed: logWrap, tip: 'Wrap long lines' });
  const followBtn = tool('follow', {
    icon: 'ctrArrowDown',
    text: 'Follow',
    label: 'Follow the newest line',
    pressed: true,
    tip: 'Follow',
  });
  const pauseBtn = tool('pause', {});
  const copyBtn = tool('copy', { icon: 'copy', label: 'Copy the whole log', tip: 'Copy the whole log' });
  const copyWord = el('span', { text: 'Copy' });
  copyBtn.append(copyWord);
  const downloadBtn = tool('download', {
    icon: 'download',
    text: 'Download',
    label: 'Download the whole log',
    tip: 'Download the whole log',
  });
  const clearBtn = tool('clear', { icon: 'ctrTrash', text: 'Clear', label: 'Clear the lines shown', tip: 'Clear' });
  return { timeBtn, wrapBtn, followBtn, pauseBtn, copyBtn, copyWord, downloadBtn, clearBtn };
}

/** The lines' box, what it says while empty, and the way back to the newest line. */
function logBodyParts(logTime, logWrap) {
  const logLines = el('ol.ctr-log-lines', { 'aria-labelledby': 'ctr-log-title', tabindex: '0' });
  logLines.classList.toggle('no-time', !logTime);
  logLines.classList.toggle('is-nowrap', !logWrap);
  const logEmptyText = el('span');
  const logEmpty = el('p.ctr-log-empty', { hidden: true }, sadSlime({ size: 48, seed: 'log' }), logEmptyText);
  const jumpBtn = el('button.ctr-jump', { type: 'button', hidden: true });
  jumpBtn.append(ghIcon('ctrArrowDown'));
  const jumpWord = el('span', { text: 'Jump to latest' });
  jumpBtn.append(jumpWord);
  const logBody = el('div.ctr-log-body', null, logLines, logEmpty, jumpBtn);
  return { logLines, logEmptyText, logEmpty, jumpBtn, jumpWord, logBody };
}

/** The filter and how many lines match it. */
function filterParts() {
  const logSearch = /** @type {HTMLElement & { input: HTMLInputElement }} */ (
    searchInput({ placeholder: 'Filter log lines', label: 'Filter log lines' })
  );
  const logFilter = logSearch.input;
  logFilter.classList.add('ctr-log-filter');
  logSearch.classList.add('ctr-log-search');
  const matchCount = el('span.ctr-log-count', { 'aria-live': 'polite' });
  const copyNote = el('span.ctr-copy-note', { role: 'status', 'aria-live': 'polite' });
  return { logSearch, logFilter, matchCount, copyNote };
}

/** The viewer: its head, its tools and its lines. */
export function createLogView() {
  const logTime = prefs.get('containers.log.time', true) !== false;
  const logWrap = prefs.get('containers.log.wrap', true) !== false;
  const logTitle = el('h2.ctr-log-title.gh-log-title', { id: 'ctr-log-title' });
  const logState = el('span.ctr-log-state', { role: 'status' });
  const icon = statusIcon('success');
  const logIconSlot = el('span.ctr-log-icon', null, icon);
  const f = filterParts();
  const t = toolButtons(logTime, logWrap);
  const body = logBodyParts(logTime, logWrap);
  const logPanel = el(
    'section.ctr-log.gh-log',
    { hidden: true, 'aria-labelledby': 'ctr-log-title' },
    el('header.gh-log-bar.ctr-log-head', null, logIconSlot, logTitle, logState),
    el(
      'div.ctr-log-tools',
      null,
      f.logSearch,
      f.matchCount,
      f.copyNote,
      el('span.ctr-spacer'),
      t.timeBtn,
      t.wrapBtn,
      t.followBtn,
      t.pauseBtn,
      t.copyBtn,
      t.downloadBtn,
      t.clearBtn,
    ),
    body.logBody,
  );
  const logSide = el('div.ctr-logside', null, logPanel);
  const sig = 'success|false|Running';
  return { ...f, ...t, ...body, logTitle, logState, icon, iconSig: sig, logPanel, logSide, logTime, logWrap };
}

/**
 * Says whether the log follows, is paused or ended.
 * @param {Log} log
 */
export function renderLogState(log) {
  if (!log.page.logId) return;
  const paused = log.buf.paused;
  log.ui.logPanel.dataset.state = log.ended ? 'ended' : paused ? 'paused' : 'live';
  setText(log.ui.logState, log.ended ? 'Ended' : paused ? 'Paused' : 'Following');
}

/** The Pause button, which says how many lines wait while paused. */
function renderPause({ pauseBtn }, paused, waiting, news) {
  const pausedWord = waiting ? 'Resume (' + news + ' new)' : 'Resume';
  // Built anew only for another icon: a click whose pressed part goes away is
  // lost, and this runs with every batch of lines.
  if (pauseBtn.dataset.icon !== String(paused)) {
    pauseBtn.dataset.icon = String(paused);
    pauseBtn.replaceChildren(ghIcon(paused ? 'play' : 'pause'), el('span'));
  }
  setText(pauseBtn.querySelector('span'), paused ? pausedWord : 'Pause');
  pauseBtn.setAttribute('aria-pressed', String(paused));
  pauseBtn.setAttribute('aria-label', paused ? pausedWord : 'Pause');
  pauseBtn.title = paused ? pausedWord : 'Pause';
  // The button keeps its width: how many lines wait sits on its corner.
  if (paused && waiting) pauseBtn.dataset.new = String(news);
  else delete pauseBtn.dataset.new;
}

/**
 * What the empty viewer says.
 *
 * @returns {string}
 */
function emptyWords({ ui, buf, ended }, found, matching) {
  if (!buf.drawn) return buf.cleared ? 'Cleared' : ended ? '' : 'Waiting for log lines…';
  if (!buf.query || buf.lines.slice(0, buf.drawn).some((l) => buffer.lineMatches(buf, l))) return '';
  return found ? matching + ' waiting' : 'No lines match “' + ui.logFilter.value.trim() + '”.';
}

/**
 * The toolbar, the count of matching lines, the empty viewer and Jump to latest.
 * @param {Log} log
 */
export function renderTools(log) {
  const { ui, buf } = log;
  const waiting = buf.lines.length - buf.drawn;
  const news = waiting + buf.dropped;
  renderPause(ui, buf.paused, waiting, news);
  // The filter looks at all lines kept, those that wait too.
  const found = buf.query ? buf.lines.filter((l) => buffer.lineMatches(buf, l)).length : 0;
  const matching = found === 1 ? '1 matching line' : found + ' matching lines';
  setText(ui.matchCount, buf.query ? matching : '');
  // The whole log is fetched on demand: both work for any open log.
  ui.copyBtn.disabled = log.copying;
  ui.downloadBtn.disabled = false;
  ui.followBtn.setAttribute('aria-pressed', String(buf.stick));
  ui.clearBtn.disabled = buf.lines.length === 0;
  const empty = emptyWords(log, found, matching);
  setText(ui.logEmptyText, empty);
  ui.logEmpty.hidden = !empty;
  ui.jumpBtn.hidden = buf.stick || !buf.drawn;
  const fresh = buf.unseen + (buf.paused ? 0 : news);
  setText(ui.jumpWord, fresh ? 'Jump to latest · ' + fresh + ' new' : 'Jump to latest');
  renderLogState(log);
}

/** Copy and Download take the whole log from the server, not the lines shown: GET /api/containers/<id>/log.txt streams it redacted. */
function logFileUrl({ page, runtime }) {
  const c = page.view && (page.view.containers || []).find((x) => x.id === page.logId);
  const q = new URLSearchParams();
  if (runtime) q.set('runtime', runtime);
  q.set('name', String((c && c.name) || page.logId || 'container'));
  return '/api/containers/' + encodeURIComponent(page.logId) + '/log.txt?' + q.toString();
}

/**
 * Reads the last chunks of the log, at least 5 MB of them.
 *
 * @returns {Promise<{ chunks: Uint8Array[], size: number, cut: boolean }>}
 */
async function readTail(url) {
  const resp = await fetch(url, { credentials: 'same-origin' });
  if (!resp.ok) throw new Error('log ' + resp.status);
  const chunks = [];
  let size = 0;
  let cut = false;
  const reader = /** @type {ReadableStream<Uint8Array>} */ (resp.body).getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.length;
    while (size - chunks[0].length >= COPY_LIMIT) {
      size -= chunks.shift().length;
      cut = true;
    }
  }
  return { chunks, size, cut };
}

/** The newest 5 MB of the whole log (cut at a line start), and whether it was cut. */
async function fetchLogText(url) {
  const tail = await readTail(url);
  let cut = tail.cut;
  let bytes = new Uint8Array(tail.size);
  let at = 0;
  for (const ch of tail.chunks) {
    bytes.set(ch, at);
    at += ch.length;
  }
  if (tail.size > COPY_LIMIT) {
    bytes = bytes.subarray(tail.size - COPY_LIMIT);
    cut = true;
  }
  if (cut) {
    const nl = bytes.indexOf(10);
    if (nl >= 0) bytes = bytes.subarray(nl + 1);
  }
  return { text: new TextDecoder().decode(bytes), cut };
}

/** The Copy button's answer, without a change of size: another icon and, under it, the words (the tooltip's place, so the tooltip waits). */
function sayCopied({ copyBtn, copyWord }, word, shownWords) {
  /** @type {SVGElement} */ (copyBtn.querySelector('svg')).replaceWith(ghIcon(word && word !== 'Copy failed' ? 'check' : 'copy'));
  copyWord.textContent = word || 'Copy';
  copyBtn.setAttribute('aria-label', word || 'Copy the whole log');
  if (word) {
    copyBtn.dataset.copied = shownWords;
    delete copyBtn.dataset.tip;
    dropTip(copyBtn);
  } else {
    delete copyBtn.dataset.copied;
    copyBtn.dataset.tip = 'Copy the whole log';
  }
}

/** @param {Log} log */
async function copyWholeLog(log) {
  const { ui, page } = log;
  if (!page.logId || log.copying) return;
  log.copying = true;
  ui.copyBtn.disabled = true;
  ui.copyNote.textContent = '';
  let ok = false;
  let cut = false;
  let n = 0;
  try {
    const got = await fetchLogText(logFileUrl(log));
    cut = got.cut;
    n = got.text ? got.text.replace(/\n$/, '').split('\n').length : 0;
    ok = await copyText(got.text, log.ui.copyBtn);
  } catch {
    /* shown as "Copy failed" */
  }
  log.copying = false;
  ui.copyBtn.disabled = false;
  const word = ok ? 'Copied ' + n + (n === 1 ? ' line' : ' lines') : 'Copy failed';
  answerCopy(log, word, ok && cut ? 'Copied the newest 5 MB; Download has the whole log' : '', cut);
}

/** Shows how Copy went, for a moment; longer where the log was cut. */
function answerCopy(log, word, note, cut) {
  const { ui } = log;
  ui.copyNote.textContent = note;
  sayCopied(ui, word, note || word);
  clearTimeout(log.copyTimer);
  log.copyTimer = setTimeout(
    () => {
      sayCopied(ui, '');
      ui.copyNote.textContent = '';
    },
    cut ? 6000 : 1800,
  );
}

function download(log) {
  if (!log.page.logId) return;
  const a = el('a', { href: logFileUrl(log), download: '' });
  log.page.root.append(a);
  a.click();
  a.remove();
}

/** Timestamps and Wrap, remembered in the browser. */
function wireLooks(log) {
  const { ui, buf } = log;
  ui.timeBtn.addEventListener('click', () => {
    ui.logTime = !ui.logTime;
    prefs.set('containers.log.time', ui.logTime);
    ui.timeBtn.setAttribute('aria-pressed', String(ui.logTime));
    ui.logLines.classList.toggle('no-time', !ui.logTime);
    buffer.relaid(buf);
  });
  ui.wrapBtn.addEventListener('click', () => {
    ui.logWrap = !ui.logWrap;
    prefs.set('containers.log.wrap', ui.logWrap);
    ui.wrapBtn.setAttribute('aria-pressed', String(ui.logWrap));
    ui.logLines.classList.toggle('is-nowrap', !ui.logWrap);
    buffer.relaid(buf);
  });
}

function wireFilter(log) {
  const { ui, buf } = log;
  ui.logFilter.addEventListener('input', () => {
    buffer.filterLines(buf, ui.logFilter.value.trim().toLowerCase());
    renderTools(log);
  });
  ui.logFilter.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && ui.logFilter.value) {
      // The first Escape empties the filter; the next one closes the log.
      e.preventDefault();
      ui.logFilter.value = '';
      ui.logFilter.dispatchEvent(new Event('input'));
    }
  });
}

/**
 * The events of the toolbar, the filter and Jump to latest.
 * @param {Log} log
 */
export function wireTools(log) {
  const { ui, buf } = log;
  ui.pauseBtn.addEventListener('click', () => {
    buf.paused = !buf.paused;
    buffer.settle(buf);
    renderTools(log);
  });
  ui.downloadBtn.addEventListener('click', () => download(log));
  wireLooks(log);
  // Follow: on keeps the newest line in view (scrolling up turns it off).
  ui.followBtn.addEventListener('click', () => {
    buffer.handOff(buf);
    if (buf.stick) buf.stick = false;
    else buffer.follow(buf);
    renderTools(log);
  });
  ui.copyBtn.addEventListener('click', () => copyWholeLog(log));
  ui.clearBtn.addEventListener('click', () => {
    buffer.clearLines(buf);
    renderTools(log);
  });
  wireFilter(log);
  ui.jumpBtn.addEventListener('click', () => {
    buffer.handOff(buf);
    buffer.follow(buf);
    renderTools(log);
    ui.logLines.focus({ preventScroll: true });
  });
}
