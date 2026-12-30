// The Markdown reports that a job's result, or a task's delivered line or
// evidence, names: the name as a link, the list beside a task, and the report
// as a document of its own. The server says which names can be opened; any
// other name stays text.

import { el, when } from '../app/util.js';
import { renderMarkdown, splitFrontMatter } from './markdown.js';
import { fetchReports } from './data.js';
import { routeOf } from './common.js';
import { sourceText, fact, link, section, none } from './docs-parts.js';

const plainText = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The job or task a report is opened from, and its name as written there.
 * @param {string} id as in the address: "J-31/specs/some-report.md"
 */
export function reportOf(id) {
  const at = id.indexOf('/');
  return { of: id.slice(0, at), name: id.slice(at + 1) };
}

/**
 * The address of a report's document.
 * @param {string} of the job or task whose text names it
 * @param {string} name
 */
const reportRoute = (of, name) => '#/agents/report/' + of + '/' + encodeURIComponent(name);

// The text of one node with the names in it as links; null when it has none.
function linked(text, find, of) {
  const parts = text.split(find);
  if (parts.length < 2) return null;
  return parts.map((s, i) => (i % 2 ? link(reportRoute(of, s), s, 'dc-report') : s)).filter(Boolean);
}

/**
 * Makes the names in what was drawn links to the reports they name.
 * @param {HTMLElement} host
 * @param {string} of the job or task whose text it is
 * @param {string[] | undefined} names those that can be opened
 */
export function linkReports(host, of, names) {
  if (!names || !names.length) return host;
  // The longest first: a name may be the end of another. Only a whole one counts.
  const any = [...names].sort((a, b) => b.length - a.length).map(plainText);
  const find = new RegExp('(?<![\\w./~-])(' + any.join('|') + ')(?![\\w/-]|\\.\\w)');
  const walk = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
  const texts = /** @type {Text[]} */ ([]);
  while (walk.nextNode()) texts.push(/** @type {Text} */ (walk.currentNode));
  for (const n of texts) {
    if (/** @type {Element} */ (n.parentElement).closest('a, pre')) continue;
    const parts = linked(n.data, new RegExp(find, 'g'), of);
    if (parts) n.replaceWith(...parts);
  }
  return host;
}

/**
 * The reports of a task, those its jobs name and those its own delivered line
 * and result name, as the server sorts them; nothing without any, unless not
 * every job was read or older ones were left out.
 * @param {{ list: ListedReport[], partial: boolean, last: number }} reports
 */
export function reportsSection({ list, partial, last }) {
  if (!list.length && !partial && !last) return null;
  const rows = list.map((r) =>
    el(
      'a.dc-lesson',
      { href: reportRoute(r.job, r.name), title: r.name },
      el('b', { text: r.title }),
      el('span.dc-muted', { text: [when(r.date), r.job].filter(Boolean).join(' · ') }),
    ),
  );
  return section(
    list.length ? 'Reports · ' + list.length : 'Reports',
    list.length ? el('div.dc-lessons', null, ...rows) : null,
    partial ? none('Not every job was read yet.') : null,
    last ? none('From the last ' + last + ' jobs only.') : null,
  );
}

const drawnOf = (r) => JSON.stringify([r.list, r.partial, r.last]);

/** What is held of a task's reports before any was asked for. */
export const noReports = () => ({
  task: '',
  asking: false,
  came: false,
  list: /** @type {ListedReport[]} */ ([]),
  partial: false,
  unread: 0,
  last: 0,
  stamp: '',
});

// What the answer makes of the list held in `mine`, which was `had`.
function taken(mine, had, got) {
  if (got === false) return { changed: false, more: false, fresh: false, refused: true };
  if (got === 'same') return { changed: false, more: had.partial, fresh: false };
  if (!got) return { changed: false, more: !mine.came || mine.partial, fresh: false };
  Object.assign(mine, got, { came: true });
  const changed = drawnOf(mine) !== drawnOf(had);
  return { changed, more: got.partial, fresh: changed || got.unread < had.unread };
}

/**
 * Asks for the reports of a task's jobs: a job that could not be read is asked
 * for again, and a file that is gone leaves the list. One that could not be
 * asked for leaves what was listed. Says whether the list reads other than
 * before (`changed`), whether it is worth asking again soon (`more`) and
 * whether this answer brought anything (`fresh`); null when another reading
 * answers for this one, and `refused` when this device may not have the list.
 * @param {import('./docs-parts.js').DocsState} docs
 * @param {string} task
 * @returns {Promise<{ changed: boolean, more: boolean, fresh: boolean, refused?: boolean } | null>}
 */
export async function readReports(docs, task) {
  const was = docs.reports;
  // The answer on its way is enough, unless the page that asked has been left since: that request is ended.
  if (was.task === task && was.asking && !(was.signal && was.signal.aborted)) return null;
  const had = was.task === task ? was : noReports();
  const signal = docs.abort ? docs.abort.signal : undefined;
  /** @type {typeof was} */
  const mine = { ...had, task, asking: true, signal };
  docs.reports = mine;
  // The first list of a task is the one the reader has just opened; the page that is left ends the request.
  const got = await fetchReports(task, had.came ? had.stamp : '', !had.came, signal);
  if (docs.reports !== mine) return null;
  if (got === 'aborted') {
    docs.reports = had;
    return null;
  }
  mine.asking = false;
  return taken(mine, had, got);
}

const SOON_MS = 2000;

/**
 * When to ask again for a list of reports that is not whole: soon, then twice as
 * long each time that nothing new came, and not at all once that is as long as
 * the page's usual rate, which goes on from there.
 * @param {() => number} usual ms between the readings of the task
 */
export function createSoon(usual) {
  let timer = 0;
  let wait = 0;
  return {
    stop() {
      clearTimeout(timer);
      wait = 0;
    },
    /** @param {boolean} fresh the last answer brought something */
    plan(fresh, ask) {
      clearTimeout(timer);
      wait = fresh || !wait ? SOON_MS : wait * 2;
      if (wait < usual()) timer = setTimeout(ask, wait);
    },
  };
}

/**
 * The columns of a report's document.
 * @param {import('./docs-parts.js').DocsState} docs
 * @param {ReportDocument} d
 * @param {string} id
 * @returns {import('./docs-parts.js').DocParts}
 */
export function reportView(docs, d, id) {
  const { of, name } = reportOf(id);
  const kind = of.startsWith('T-') ? 'task' : 'job';
  const head = el(
    'header.dc-head',
    null,
    el('div.dc-title', null, el('span.dc-id', { text: 'Report · ' + of }), el('h1', { text: d.title || name })),
    el(
      'div.dc-facts',
      null,
      fact(kind === 'task' ? 'Task' : 'Worker', link(routeOf(kind, of), of)),
      fact('Written', d.date ? when(d.date) : ''),
      fact('File', name),
    ),
  );
  const host = el('article.dc-md');
  if (docs.raw) host.append(sourceText(d.md || ''));
  else {
    host.append(renderMarkdown(splitFrontMatter(d.md || '').body));
    // The bar holds the title.
    const h = host.querySelector('h1');
    if (h && !h.previousElementSibling) h.remove();
  }
  return { head, main: el('div.dc-main', null, host), rail: null, single: true, key: 'report' };
}
