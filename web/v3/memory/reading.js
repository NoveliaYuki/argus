// Memory: reading the monitor. The notes and the one open note, again when they change, when
// Refresh is pressed and when a server that was away is back.

import { onRefresh, answerOf } from '../../app/shell.js';
import { follow, readResult } from '../../app/store.js';
import { createMisses } from '../../app/misses.js';
import { api, registerAuthors, underStatus } from './common.js';
import { twice } from './retry.js';
import { ingest, signatureOf, wholeNote } from './notes.js';

const POLL_MS = 20000;

// The open note changed, is gone, or its server does not say: it is read again and swapped in.
function openNoteMoved(S, byId) {
  if (!S.selected) return false;
  const was = S.byId.get(S.selected),
    is = byId.get(S.selected);
  return !was || !is || !is.stamp || was.stamp !== is.stamp;
}

// Puts other notes in the place of those shown.
function swapNotes(r, d, sig) {
  const { S, map } = r.page;
  S.sig = sig;
  S.notes_cache.clear();
  if (openNoteMoved(S, d.byId)) S.stale = true;
  S.notes = d.nodes;
  S.byId = d.byId;
  S.edges = d.edges;
  S.adj = d.adj;
  S.status = d.nodes.length ? 'ok' : 'empty';
  map.setData(underStatus(d.nodes), d.edges);
  if (S.selected) map.select(S.selected);
}

// Takes a reading of the graph; says whether it shows anything new.
function takeGraph(r, g, first) {
  const { S } = r.page;
  const d = ingest(g);
  registerAuthors(d.nodes, d.aliases, d.marks);
  const sig = signatureOf(d);
  S.fetchedAt = Date.now();
  readResult('memory/graph', '');
  r.misses.forget('graph');
  const changed = sig !== S.sig || first || S.status === 'error';
  if (changed) swapNotes(r, d, sig);
  else S.status = d.nodes.length ? 'ok' : 'empty';
  S.error = '';
  return changed;
}

// With notes on the page a failed reading leaves them; the first one is said, unless it is asked again.
function graphRefused(r, err, first) {
  const { S, app } = r.page;
  readResult('memory/graph', err.message);
  if (first && !(err.lost && app.store.connected && r.waits('graph'))) {
    S.status = 'error';
    S.error = err.message;
    S.answer = answerOf(err, 'The notes could not be read');
  }
}

// What waits is read again with each reading of the notes.
async function readWaiting(r) {
  const { S, search } = r.page;
  if (S.search.waits) search.run();
  if (S.stale) await rereadNote(r);
}

// Draws what a reading showed, and opens the note the address was waiting for.
async function draw(r, changed) {
  const { page } = r;
  const { S } = page;
  // A reading that changed nothing redraws nothing (the reader keeps its scroll, a table row its focus).
  if (!changed && S.status === 'ok') {
    page.paintHeader();
    await readWaiting(r);
    return;
  }
  page.paintAll();
  if (S.pendingRoute && S.status === 'ok') {
    const id = S.pendingRoute;
    S.pendingRoute = null;
    page.select(id, { from: 'route', reveal: true, push: false });
  }
  await readWaiting(r);
}

async function load(r) {
  const { S } = r.page;
  // "Try again" reads beside the followed loop: an answer a newer reading overtook is dropped.
  const mine = ++r.asked;
  const first = S.status === 'loading' || !S.notes.length;
  let changed = true;
  try {
    const g = await api.graph();
    if (mine !== r.asked) return;
    changed = takeGraph(r, g, first);
  } catch (err) {
    if (err.cancelled || mine !== r.asked) return;
    graphRefused(r, err, first);
  }
  await draw(r, changed);
}

// Shows the note that was read, and keeps it once it is shown.
function noteRead(r, id, n) {
  const { S } = r.page;
  r.misses.forget('note/' + id);
  readResult('memory/note', '', id);
  S.gone = null;
  const open = S.selected === id;
  if (open) r.page.showNote(n);
  S.notes_cache.set(id, n);
  return open;
}

// A lost server is the bar's to say: the reader keeps the note or its loading look, and the next reading
// of the notes asks again. One note alone that a server that is there does not give is said, in the end.
function noteLost(r, id) {
  const { S, reader } = r.page;
  S.stale = true;
  if (reader.current()?.note.id !== id && !r.waits('note/' + id) && !reader.failed()) {
    reader.showError('', () => {
      r.misses.forget('note/' + id);
      loadNote(r, id);
    });
  }
}

// Says whether there is nothing left to read again.
function noteRefused(r, id, quiet, err) {
  const { S, reader } = r.page;
  // A note that is gone is read as that: said in its place once, and asked for again only when the
  // notes change.
  if (err.status === 404) {
    readResult('memory/note', '', id);
    if (S.gone !== id) reader.showGone();
    S.gone = id;
    return true;
  }
  readResult('memory/note', err.message, id);
  if (err.lost) {
    noteLost(r, id);
    return false;
  }
  // A note already shown stays; only one never read says so in its place.
  const shown = reader.current();
  if (!quiet || !shown || shown.note.id !== id) reader.showError(err.message, () => loadNote(r, id));
  return false;
}

// A note read before is shown from what was kept, unless it is read again.
const keptNote = (S, id, quiet) => !quiet && S.notes_cache.get(id);

// quiet: the note shown stays until the new reading of it is here.
async function loadNote(r, id, quiet = false) {
  const { S, reader, noteOf } = r.page;
  const tok = ++S.noteTok;
  const cached = keptNote(S, id, quiet);
  if (cached) {
    r.page.showNote(cached);
    return true;
  }
  if (!quiet) reader.showLoading(id, noteOf(id));
  try {
    const n = await (quiet ? twice(() => api.note(id)) : api.note(id));
    if (tok !== S.noteTok) return false; // overtaken: not shown, nor kept for later
    return noteRead(r, id, wholeNote(n, id));
  } catch (err) {
    const wanted = tok === S.noteTok && S.selected === id;
    if (!wanted || err.cancelled) return false;
    return noteRefused(r, id, quiet, err);
  }
}

// The open note after the notes changed: read without a loading state, and shown where it differs.
// When the reading fails the note stays as it was and the next reading of the notes tries again.
async function rereadNote(r) {
  const { S } = r.page;
  const id = S.selected;
  S.stale = false; // set again meanwhile, it stands for the next reading
  if (id && !(await loadNote(r, id, true))) S.stale = true;
}

// What was said of a reading goes as the server does.
function serverGone(r) {
  const { S, reader, noteOf, search } = r.page;
  r.misses.clear();
  if (reader.failed() && S.gone !== S.selected) {
    reader.showLoading(S.selected, noteOf(S.selected));
    S.stale = true;
  }
  // "Did not answer" stays true of a server that is away.
  if (S.status === 'error' && S.answer) {
    S.status = 'loading';
    r.page.paintAll();
  }
  if (S.search.error && S.search.lost) {
    S.search.error = '';
    S.search.loading = S.search.waits = true;
    search.paint();
  }
}

// Refresh: the notes, the open note and the search are read again.
async function refresh(r) {
  const { S, search } = r.page;
  S.notes_cache.clear();
  // The reading of the notes reads the open one: once.
  if (S.selected && S.gone !== S.selected) S.stale = true;
  await r.loop.reread();
  if (S.search.q) await search.run();
}

/**
 * The page's readings. With the server away the bar says it: what was asked waits in its loading look and
 * is asked again when the connection is back. The first reading of the notes is the exception: with none to
 * show, the page says that the monitor did not answer. A server that is there and did not give one thing is
 * asked once more soon, and only a second time is that said here (app/misses.js).
 * @param {any} page the Memory page's parts (index.js)
 */
export function createReading(page) {
  const r = {
    page,
    misses: createMisses(() => page.app.store.connected),
    waits: (/** @type {string} */ what) => r.misses.waits(what, () => r.loop.changed()),
    loop: /** @type {import('../../app/store.js').Loop} */ (/** @type {unknown} */ (null)), // from follow()
    asked: 0,
  };
  return {
    misses: r.misses,
    waits: r.waits,
    /** Hears of a server that goes away. */
    bind() {
      page.app.on('connection', (up) => {
        if (!up) serverGone(r);
      });
    },
    /** Follows the notes from now on, and reads them on Refresh. */
    follow() {
      r.loop = follow('memory', () => load(r), POLL_MS);
      onRefresh('memory/graph', () => refresh(r));
    },
    loadNote: (/** @type {string} */ id) => loadNote(r, id),
    watch: () => r.loop.watch(),
    now: () => r.loop.now(),
    stop() {
      r.misses.clear();
      r.loop.stop();
    },
    /** Reads the notes anew, as "Try again" asks. */
    again() {
      r.misses.forget('graph');
      page.S.status = 'loading';
      page.paintAll();
      load(r);
    },
  };
}
