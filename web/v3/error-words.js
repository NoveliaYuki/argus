// What the error card of a document calls what failed.

import { capital } from './taskfile.js';

/**
 * The top agent goes by its own name, never by its kind.
 * @param {string} kind
 * @param {string} id
 * @param {{ status?: number }} r the reading that failed
 * @param {string} top the display name of the top lane
 */
export function errorWords(kind, id, r, top) {
  const isTop = kind === 'orchestrator';
  const what = kind === 'job' || kind === 'step' ? 'worker' : kind;
  const gone = r.status === 404;
  const label = isTop ? top : capital(what) + ' ' + id;
  const title = gone ? label + ' was not found' : isTop ? label + ' could not be read' : 'The ' + what + ' could not be read';
  return { label, shown: isTop ? label : id, title, gone };
}
