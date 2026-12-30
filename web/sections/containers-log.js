// The log viewer of the opened container: its stream, which is resumed after a
// break and follows a restart, its opening and closing, and what the run head
// says of the container.

import { longDuration, ms, parseRecord } from '../app/util.js';
import * as buffer from './containers-lines.js';
import { rtQuery, shortImage, stateWord, statusOf, isEnded } from './containers-model.js';
import { setText, setStatus, updateRow } from './containers-row.js';
import { syncHeads } from './containers-heads.js';
import { createLogView, renderLogState, renderTools, wireTools } from './containers-logview.js';

/** @typedef {import('./containers.js').Page} Page */
/** @typedef {import('./containers-model.js').Container} Container */
/**
 * @typedef {object} Log
 * @property {Page} page
 * @property {import('./containers-logview.js').LogView} ui
 * @property {buffer.Lines} buf
 * @property {EventSource | null} es
 * @property {boolean} ended
 * @property {boolean} lost the stream broke off (not: the log ended)
 * @property {number} tries reopens since the list connected or new lines came
 * @property {string} lastState the container's state as last seen with the log open
 * @property {string} startedAt its start time when the log was opened
 * @property {string} retriedFor the start the log was last reopened for
 * @property {string} runtime the runtime the log belongs to
 * @property {boolean} copying the whole log is being fetched for Copy
 * @property {number} copyTimer
 */

/**
 * Makes the viewer, hidden until a log opens.
 * @param {Page} page
 * @returns {Log}
 */
export function createLog(page) {
  const ui = createLogView();
  /** @type {Log} */
  const log = {
    page,
    ui,
    buf: buffer.createLines(ui.logLines, () => renderTools(log)),
    es: null,
    ended: false,
    lost: false,
    tries: 0,
    lastState: '',
    startedAt: '',
    retriedFor: '',
    runtime: '',
    copying: false,
    copyTimer: 0,
  };
  return log;
}

/**
 * The container of an id in the last view.
 *
 * @param {Page} page
 * @returns {Container | undefined}
 */
const find = (page, id) => (page.view?.containers || []).find((x) => x.id === id);

/** What the log was opened on, to tell a restart from it later. */
function noteContainer(log, id) {
  const page = log.page;
  const c = find(page, id);
  log.lastState = c ? c.state : '';
  log.startedAt = (c && c.startedAt) || '';
  log.runtime = (page.view && page.view.status === 'ok' && page.view.runtimeKey) || '';
}

/**
 * Opens the log's stream and takes what it brings.
 *
 * @param {boolean} resumed whether the server is told that lines were received before
 */
function streamLog(log, id, resumed) {
  const query = rtQuery(log.runtime);
  const again = resumed ? (query ? '&' : '?') + 'resume=1' : '';
  const source = new EventSource('/api/containers/' + encodeURIComponent(id) + '/logs' + query + again);
  log.es = source;
  source.addEventListener('lines', (e) => {
    if (source !== log.es) return;
    const d = parseRecord(e.data);
    if (d) takeLines(log, d.lines || []);
  });
  source.addEventListener('end', (e) => {
    if (source !== log.es) return;
    // An end that cannot be read ends the log all the same, with the default words.
    const d = parseRecord(e.data) || {};
    endLog(log, d.text || 'The log ended.');
  });
  source.onerror = () => {
    if (source !== log.es || log.ended) return;
    endLog(log, 'The log stream was interrupted.', true);
  };
}

function takeLines(log, raw) {
  if (!buffer.addLines(log.buf, raw)) return;
  // New ones only: a tail passed over whole does not count.
  log.tries = 0;
  buffer.settle(log.buf);
  renderTools(log);
}

function resetLog(log) {
  buffer.resetLines(log.buf);
}

/**
 * Opens a container's log. A resume keeps the lines, the paused and cleared
 * state and the stick flag.
 * @param {Log} log
 * @param {string} id
 * @param {boolean} [resume]
 */
export function openLog(log, id, resume) {
  const page = log.page;
  if (page.logId === id && log.es) return;
  closeLog(log, true);
  const resumed = buffer.startStream(log.buf, resume);
  if (page.logId !== id) page.reveal = id;
  page.logId = id;
  log.ended = false;
  log.lost = false;
  if (!resume) {
    log.tries = 0;
    resetLog(log);
  }
  log.ui.logPanel.hidden = false;
  syncHeads(page);
  page.split.classList.add('has-log');
  noteContainer(log, id);
  streamLog(log, id, resumed);
  renderLogHead(log);
  renderTools(log);
  for (const r of page.rows.values()) updateRow(page, r);
  page.fit();
}

function endLog(log, text, lost) {
  log.ended = true;
  log.lost = !!lost;
  if (log.es) log.es.close();
  log.es = null;
  buffer.addEndNote(log.buf, text);
  // Lines held by Pause are shown before the note of a log that ended.
  if (!lost) log.buf.paused = false;
  buffer.settle(log.buf);
  if (log.buf.stick) buffer.scrollToEnd(log.buf);
  renderTools(log);
  renderLogHead(log);
}

/**
 * The list was just read again: a log that broke off (the server was away) goes
 * on from the last line received; of a container that stopped meanwhile it gets
 * its last lines and its real ending. Three tries for each connection of the
 * list, and three again after new lines, so a log that cannot be read never
 * loops.
 * @param {Log} log
 */
export function followAgain(log) {
  if (!log.lost || log.tries >= 3 || document.hidden) return;
  const { view, logId } = log.page;
  const c = view && view.status === 'ok' && (view.containers || []).find((x) => x.id === logId);
  if (!c || c.state === 'restarting') return;
  log.tries++;
  openLog(log, logId, true);
}

/** Takes the panel away; keyboard focus returns to the container whose log it was. */
function closePanel(log) {
  const page = log.page;
  const hadFocus =
    log.ui.logPanel.contains(document.activeElement) ||
    page.header.root.contains(document.activeElement) ||
    document.activeElement === document.body;
  const wasId = page.logId;
  page.logId = '';
  page.reveal = '';
  page.seat = -1;
  log.ui.logPanel.hidden = true;
  syncHeads(page);
  page.split.classList.remove('has-log');
  resetLog(log);
  for (const r of page.rows.values()) updateRow(page, r);
  page.fit();
  const r = page.rows.get(wasId);
  if (hadFocus && r && !r.li.hidden && page.shown) r.name.focus({ preventScroll: true });
}

/**
 * Closes the stream, and the panel unless it is kept.
 * @param {Log} log
 * @param {boolean} [keepPanel]
 */
export function closeLog(log, keepPanel) {
  if (log.es) log.es.close();
  log.es = null;
  if (!keepPanel) closePanel(log);
}

/**
 * The run summary: the image, ports, project and how long it runs.
 *
 * @param {Page} page
 * @returns {string}
 */
function runSummary(page, c) {
  if (!c) return '';
  const bits = [shortImage(c.image)];
  if ((c.ports || []).length) bits.push(c.ports.join(', '));
  if (c.project) bits.push(c.project);
  const up = !isEnded(c) && c.state !== 'restarting' && c.startedAt;
  bits.push(up ? 'Up ' + longDuration(page.app.now() - ms(c.startedAt)) : c.status || '');
  return bits.filter(Boolean).join('\u00a0· '); // where the line breaks, the dot ends the upper one
}

function renderRunHead(page, c) {
  const { runTitle, runSub, runBtns, runPill } = page.heads;
  setText(runTitle, c ? c.name : page.logId);
  setText(runSub, runSummary(page, c));
  if (c) {
    const stoppedNow = isEnded(c);
    const wait = page.busy.has(c.id);
    runBtns.start.hidden = !stoppedNow;
    runBtns.stop.hidden = stoppedNow;
    runBtns.restart.hidden = stoppedNow;
    for (const b of Object.values(runBtns)) b.disabled = wait;
  }
  setText(runPill.querySelector('span'), c ? stateWord(c) : '');
  if (c) runPill.dataset.state = c.state;
}

/** Whether a state is one a container ended in. */
const ends = (s) => s === 'stopped' || s === 'done' || s === 'failed';

/** Whether the container runs, and either had ended or started anew since the log was opened. */
function runsAgain(log, state, started) {
  if (!state || ends(state) || state === 'restarting') return false;
  return ends(log.lastState) || (!!started && started !== log.startedAt);
}

/**
 * The log ended and the container runs again (it was seen stopped, or it
 * started anew, as after a restart): follows its new log, once per start so a
 * log that cannot be read never loops.
 */
function followRestart(log, c) {
  const state = c ? c.state : '';
  const started = (c && c.startedAt) || '';
  if (log.ended && c && runsAgain(log, state, started) && log.retriedFor !== started + '|' + log.lastState) {
    log.retriedFor = started + '|' + log.lastState;
    // A log that only broke off keeps its lines.
    openLog(log, log.page.logId, log.lost);
    return;
  }
  if (state) log.lastState = state;
}

/**
 * Says of the opened container what was read of it now.
 * @param {Log} log
 */
export function renderLogHead(log) {
  const page = log.page;
  if (!page.logId) return;
  const c = find(page, page.logId);
  setText(log.ui.logTitle, 'Logs');
  renderRunHead(page, c);
  const st = c ? statusOf(c, page.busy.get(c.id)) : { kind: 'stopped', title: 'Unknown' };
  setStatus(log.ui, 'icon', st);
  renderLogState(log);
  followRestart(log, c);
}

/** Escape closes the log (not while the question is open, and not when something else already used the key). */
function onEscape(log, e) {
  const page = log.page;
  if (e.key !== 'Escape' || !page.shown || page.dialogOpen || !page.logId || e.defaultPrevented) return;
  const a = document.activeElement;
  // Focus in the section or on the page around it (a click leaves it there)
  // counts; focus in another part (a popover) does not.
  if (a && a !== document.body && !page.root.contains(a) && !a.contains(page.root)) return;
  e.preventDefault();
  page.app.back('#/containers');
}

/**
 * The events of the viewer.
 * @param {Log} log
 */
export function wireLog(log) {
  wireTools(log);
  buffer.watchReader(log.buf);
  document.addEventListener('keydown', (e) => onEscape(log, e));
}
