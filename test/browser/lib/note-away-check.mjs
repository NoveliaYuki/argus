// A note while the server is away: the reader has no words of its own for that,
// the bar says it. A note already open stays; one never read waits with its
// loading look and is read by itself when the server is back. A note alone that
// a server that is there does not give (a time out, a bare gateway answer) is
// asked again soon, then said, with Try again. An error the monitor words is told
// at once.

import { sleep } from './harness.mjs';

const READER = `(() => { const r = document.querySelector('.mem-reader'); return { title: r.querySelector('.mem-r-title')?.textContent || '', loading: !!r.querySelector('.mem-reader-loading'), error: r.querySelector('.mem-reader-error')?.innerText || '' }; })()`;
const GONE = `document.getElementById('live-text').textContent === 'Disconnected'`;
// Answers the reads of a note with this status and text until mended, or so
// many times; status 0 is no answer at all.
const answer = (status, text, times = 1e9) => `(() => { window.__fetch = window.__fetch || window.fetch; window.__asked = 0;
  window.fetch = (u, o) => String(u).includes('api/v3/memory/note/') && ++window.__asked <= ${times}
    ? (${status} ? Promise.resolve(new Response(${JSON.stringify(text)}, { status: ${status} })) : Promise.reject(new TypeError('invented')))
    : window.__fetch(u, o); })()`;
const MEND = `window.fetch = window.__fetch || window.fetch`;

// A reading that fails twice is said, and taken back when the server goes.
async function checkSecondFailure(h, alone, { go, titled, stop, start }) {
  const E = (x) => h.evaluate(x);
  const waits = (r) => r.loading && !r.error;
  // a reading that gets no answer at all, as after its time out
  await E(answer(0, ''));
  await go(alone);
  await sleep(1000);
  const quiet = await E(READER);
  const said = await h.until(`!!document.querySelector('.mem-reader-error')`, 10000);
  const twice = await E(READER);
  const asked = await E(`window.__asked`);
  await h.shot(`memory-note-unread-${h.opts.theme || 'dark'}`);
  h.check(
    'after a second failure the reader says so, with Try again and nothing more',
    waits(quiet) && said && /^This note could not be read\s+Try again$/.test(twice.error) && asked >= 2,
    JSON.stringify([quiet, twice, asked]),
  );
  await stop();
  await h.until(GONE, 20000);
  await sleep(300);
  const gone = await E(READER);
  await E(MEND);
  await start();
  h.check(
    'and takes that back when the server goes, and reads the note when it is back',
    waits(gone) && (await titled(alone, 30000)),
    JSON.stringify([gone, await E(READER)]),
  );
}

// What the steps on one note share: the server, its eight notes, and the moves.
function noteContext(h, { url, notes, stop, start }) {
  const E = (x) => h.evaluate(x);
  const [open, unread, refreshed, bare, worded, alone, again, late] = notes;
  const go = (n) => E(`(location.hash = '#/memory/${n.id}', true)`);
  const titled = (n, ms = 8000) => h.until(`document.querySelector('.mem-r-title')?.textContent === ${JSON.stringify(n.title)}`, ms);
  const waits = (r) => r.loading && !r.error;
  return { h, E, url, stop, start, open, unread, refreshed, bare, worded, alone, again, late, go, titled, waits };
}

// The server goes with a note open: it stays, another waits and is read when it is back.
async function serverGoes(c) {
  const { h, E, stop, start, open, unread, refreshed, go, titled, waits } = c;
  await stop();
  const away = await h.until(GONE, 20000);
  await sleep(500);
  const kept = await E(READER);
  h.check('a note open as the server goes stays as it was', away && kept.title === open.title && !kept.error, JSON.stringify([away, kept]));
  await go(unread);
  await sleep(1500);
  const first = await E(READER);
  await h.shot(`memory-note-away-${h.opts.theme || 'dark'}`);
  h.check(
    'a note asked for while the server is away waits with its loading look and says nothing of its own',
    waits(first),
    JSON.stringify(first),
  );
  await start();
  h.check('that note is read by itself when the server is back', await titled(unread, 30000), JSON.stringify(await E(READER)));

  await stop();
  await h.until(GONE, 20000);
  await go(refreshed);
  await sleep(500);
  await E(`document.getElementById('tb-refresh').click()`);
  await sleep(2500); // the reading is tried twice, a second apart
  const second = await E(READER);
  h.check('Refresh with the server still away leaves it waiting', waits(second), JSON.stringify(second));
  await start();
  await titled(refreshed, 30000);
}

// One note gets no answer from a server that is there.
async function bareGateway(c) {
  const { h, E, bare, go, titled, waits } = c;
  // one bare gateway answer for this note alone, then the server's own
  await E(answer(502, '', 1));
  await go(bare);
  await sleep(1000);
  const gateway = await E(READER);
  h.check(
    'a note alone that got no answer is asked again soon, by itself',
    waits(gateway) && (await titled(bare, 10000)),
    JSON.stringify([gateway, await E(READER)]),
  );
}

// Try again after a failure that was said.
async function tryAgain(c) {
  const { h, E, again, go, titled } = c;
  await E(answer(504, ''));
  await go(again);
  await h.until(`!!document.querySelector('.mem-reader-error .mem-btn')`, 10000);
  await E(MEND);
  await E(`(document.querySelector('.mem-reader-error .mem-btn')?.click(), true)`);
  h.check('Try again reads the note', await titled(again), JSON.stringify(await E(READER)));
}

// Asked for as the server goes, and an error the monitor words itself.
async function goneAndWorded(c) {
  const { h, E, stop, start, late, worded, go, titled, waits } = c;
  // Asked for as the server goes, before the bar says it: not said here.
  await stop();
  await go(late);
  await h.until(GONE, 20000);
  await sleep(2000);
  const before = await E(READER);
  await start();
  h.check(
    'a note asked for just before the bar says that the server is away only waits',
    waits(before) && (await titled(late, 30000)),
    JSON.stringify([before, await E(READER)]),
  );

  await E(answer(503, '{"error":"the agent system is busy; try again in a moment"}'));
  await go(worded);
  const told = await h.until(`/the agent system is busy/.test(document.querySelector('.mem-reader-error')?.innerText || '')`, 8000);
  h.check('an error the monitor words about a note is told', told, JSON.stringify(await E(READER)));
  await E(MEND);
  await E(`(document.querySelector('.mem-reader-error .mem-btn')?.click(), true)`);
  await titled(worded);
  await E(`(location.hash = '#/memory', true)`);
  await sleep(300);
}

/**
 * Checks what the Memory page says of a note it cannot read.
 * @param {import('./harness.mjs').Harness} h
 * @param {object} server
 * @param {string} server.url
 * @param {any[]} server.notes eight notes of the server
 * @param {() => Promise<unknown>} server.stop takes it away
 * @param {() => Promise<unknown>} server.start brings it back
 */
export async function checkNoteAway(h, { url, notes, stop, start }) {
  const c = noteContext(h, { url, notes, stop, start });
  const { E, open, alone, go, titled } = c;
  const problems = h.problems.length;
  // a page of its own: no note read before is kept
  await h.page('Page.navigate', { url: url + '#/memory' });
  await E(`(setTimeout(() => location.reload(), 50), true)`);
  await sleep(800);
  await h.until(`!document.documentElement.hasAttribute('data-veil') && !!document.querySelector('.mem-recent-chip')`, 20000);
  await go(open);
  await titled(open);

  await serverGoes(c);
  await bareGateway(c);

  await checkSecondFailure(h, alone, { go, titled, stop, start });

  await tryAgain(c);
  await goneAndWorded(c);
  // the refused requests of the time away are the point of the check
  const made = h.problems.splice(problems);
  h.problems.push(...made.filter((t) => !/net::ERR_|Failed to fetch|Failed to load resource/.test(t)));
}

const STATE = `(() => { const s = document.querySelector('.mem-state'); return { text: s && !s.hidden ? s.innerText.trim() : '', button: !!s?.querySelector('button') }; })()`;
const SEARCH = `({ status: document.querySelector('.mem-search-status').textContent, error: document.querySelector('.mem-results:not([hidden]) .mem-results-msg.is-error')?.textContent || '' })`;
const type = (q) =>
  `(() => { const i = document.getElementById('mem-search'); i.focus(); i.value = ${JSON.stringify(q)}; i.dispatchEvent(new Event('input', { bubbles: true })); })()`;
const stub = (part, status, text) => `(() => { window.__fetch = window.__fetch || window.fetch;
  window.fetch = (u, o) => String(u).includes('api/v3/memory/${part}') ? Promise.resolve(new Response(${JSON.stringify(text)}, { status: ${status} })) : window.__fetch(u, o); })()`;
// Longer than the page waits before it asks a silent server that is there once more.
const LONG = 7000;
// No answer to the reads whose address holds this, until mended.
const silence = (part) => `(() => { window.__fetch = window.__fetch || window.fetch;
  window.fetch = (u, o) => String(u).includes(${JSON.stringify(part)}) ? Promise.reject(new TypeError('invented')) : window.__fetch(u, o); })()`;

/**
 * Checks that a first miss counts no more once the reader, or the search, has
 * moved on: a much later miss of the same note or words is asked again before it
 * is said.
 * @param {import('./harness.mjs').Harness} h
 * @param {{ url: string, notes: any[] }} server with two notes that the page has not read
 */
export async function checkMovedOn(h, { url, notes: [left, other] }) {
  const E = (x) => h.evaluate(x);
  const problems = h.problems.length;
  await h.page('Page.navigate', { url: url + '#/memory' });
  await E(`(setTimeout(() => location.reload(), 50), true)`);
  await sleep(800);
  await h.until(`!document.documentElement.hasAttribute('data-veil') && !!document.querySelector('.mem-recent-chip')`, 20000);
  const go = async (n) => {
    await E(`(location.hash = '#/memory/${n.id}', true)`);
    await sleep(800);
  };
  await E(silence('api/v3/memory/note/' + encodeURIComponent(left.id)));
  await go(left);
  await go(other);
  await sleep(LONG);
  await go(left);
  const note = await E(READER);
  h.check('a note left before it was asked again is asked twice anew', note.loading && !note.error, JSON.stringify(note));
  const theme = h.opts.theme || 'dark';
  await h.shot('memory-moved-on-1440-' + theme);
  await h.viewport(760, 900);
  await sleep(300);
  await h.shot('memory-moved-on-760-' + theme);
  await h.viewport(1440, 900);
  // Nor after another page was shown in between.
  await E(`(location.hash = '#/agents', true)`);
  await sleep(LONG);
  await E(`(location.hash = '#/memory/${left.id}', true)`);
  await sleep(1500);
  const back = await E(READER);
  h.check('nor is it said at once after another page was shown', back.loading && !back.error, JSON.stringify(back));
  await E(MEND);
  await go(other);

  await E(silence('memory/search?q=another'));
  await E(type('another'));
  await sleep(1500);
  await E(type('the'));
  await sleep(LONG);
  await E(type('another'));
  await sleep(1500);
  const words = await E(SEARCH);
  h.check(
    'words searched, changed and searched again are asked twice anew',
    words.status === 'Searching…' && !words.error,
    JSON.stringify(words),
  );
  await E(MEND);
  await E(type(''));
  // the refused requests are the point of the check
  const made = h.problems.splice(problems);
  h.problems.push(...made.filter((t) => !/net::ERR_|Failed to fetch|Failed to load resource/.test(t)));
}

// What the steps of the first reading and the search share.
function listContext(h, { url, stop, start }) {
  const E = (x) => h.evaluate(x);
  const look = h.opts.theme || 'dark';
  const elsewhere = async () => {
    await h.page('Page.navigate', { url: url + '#/agents' });
    await E(`(setTimeout(() => location.reload(), 50), true)`);
    await sleep(800);
    await h.until(
      `!document.documentElement.hasAttribute('data-veil') && /^Updated /.test(document.getElementById('live-text').textContent)`,
      20000,
    );
  };
  const notes = () => h.until(`!!document.querySelector('.mem-recent-chip') && document.querySelector('.mem-state').hidden`, 30000);
  const searched = () => h.until(`/ match/.test(document.querySelector('.mem-search-status').textContent)`, 30000);
  const waiting = (s) => s.status === 'Searching…' && !s.error;
  return { h, E, stop, start, look, elsewhere, notes, searched, waiting };
}

// No notes read and the server away.
async function neverRead(c) {
  const { h, E, stop, start, look, elsewhere, notes } = c;
  await elsewhere();
  await stop();
  await h.until(GONE, 20000);
  await E(`(location.hash = '#/memory', true)`);
  await sleep(LONG);
  const first = await E(STATE);
  await h.shot('memory-notes-away-' + look);
  h.check(
    'with no notes read and the server away the page says that the monitor did not answer, with Try again',
    /^The monitor did not answer\s+Try again$/.test(first.text) && first.button,
    JSON.stringify(first),
  );
  await start();
  h.check('and the notes come by themselves when it is back', await notes(), JSON.stringify(await E(STATE)));
}

// A search while the server is away, and one the server refuses in words.
async function searchAway(c) {
  const { h, E, stop, start, look, searched, waiting } = c;
  await stop();
  await h.until(GONE, 20000);
  await E(type('the'));
  await sleep(LONG);
  const away = await E(SEARCH);
  await h.shot('memory-search-away-' + look);
  h.check('a search with the server away goes on searching and says nothing of its own', waiting(away), JSON.stringify(away));
  await start();
  h.check('and is answered by itself when the server is back', await searched(), JSON.stringify(await E(SEARCH)));

  await E(stub('search', 400, '{"error":"these words cannot be searched"}'));
  await E(type('other'));
  await sleep(1500);
  const worded = await E(SEARCH);
  h.check(
    'an error about the search itself keeps its words, at once',
    worded.error === 'these words cannot be searched',
    JSON.stringify(worded),
  );
}

// A search alone left unanswered by a server that is there, which then goes.
async function searchUnanswered(c) {
  const { h, E, stop, start, searched, waiting } = c;
  await E(stub('search', 502, ''));
  await E(type('another'));
  await sleep(1500);
  const soon = await E(SEARCH);
  const said = await h.until(`(${SEARCH}).error !== ''`, 10000);
  h.check(
    'a search alone unanswered by a server that is there is asked again, then said',
    waiting(soon) && said,
    JSON.stringify([soon, await E(SEARCH)]),
  );
  await stop();
  await h.until(GONE, 20000);
  await sleep(300);
  const gone = await E(SEARCH);
  await E(MEND);
  await start();
  h.check(
    'what was said of it goes with the server, and the search goes on when it is back',
    waiting(gone) && (await searched()),
    JSON.stringify([gone, await E(SEARCH)]),
  );
  await E(type(''));
}

// The notes themselves not given by a server that is there.
async function graphUnanswered(c) {
  const { h, E, elsewhere, notes } = c;
  await elsewhere();
  await E(stub('graph', 502, ''));
  await E(`(location.hash = '#/memory', true)`);
  await sleep(1500);
  const silent = await E(STATE);
  const told = await h.until(`/The monitor did not answer/.test(document.querySelector('.mem-state').innerText)`, 10000);
  h.check(
    'notes a server that is there does not give are asked again, then said',
    silent.text === 'Reading the notes…' && told,
    JSON.stringify([silent, await E(STATE)]),
  );
  await E(MEND);
  await E(`(document.querySelector('.mem-state button')?.click(), true)`);
  await notes();
}

/**
 * Checks the first reading of the notes and a search while the server is away: with
 * no notes to show the page says that the monitor did not answer, the search keeps
 * its loading look, and both go on by themselves. A server that is there and gives
 * neither is asked twice, then it is said.
 * @param {import('./harness.mjs').Harness} h
 * @param {{ url: string, stop: () => Promise<unknown>, start: () => Promise<unknown> }} server
 */
export async function checkNotesAway(h, { url, stop, start }) {
  const c = listContext(h, { url, stop, start });
  const problems = h.problems.length;
  await neverRead(c);
  await searchAway(c);
  await searchUnanswered(c);
  await graphUnanswered(c);
  // the refused requests of the time away are the point of the check
  const made = h.problems.splice(problems);
  h.problems.push(...made.filter((t) => !/net::ERR_|Failed to fetch|Failed to load resource/.test(t)));
}
