// What the Agents pages take of the server's answers: the lists and the parts of each.
// An entry that is not what its list is of, and a list or a part of another kind, are
// left out here, where an answer comes in (data.js, work-store.js): no use of one has
// to look, and what is good of an answer is still drawn. A job's result and a task's
// done-means are written by hand: of them only what would stop the page is left out.

import { isRecord } from '../app/util.js';

// A shape: of an object, the shapes of the keys that are looked at; of a list, [the
// shape of an entry]; else what gives the value, or undefined to leave it out.
const record = {};
const text = (v) => (typeof v === 'string' ? v : undefined);
/** An option is said in words, a number too; `null`, a list and a record have none. */
const option = (v) => (typeof v === 'object' ? undefined : String(v) || undefined);
/** A list written by hand loses its `null`s here; `rowsOf` says what else is no row. */
const written = (v) => (Array.isArray(v) ? v.filter((x) => x !== null) : v);
/** A record with a `length` is gone through as a list, which it is not. */
const lengthy = (v) => isRecord(v) && !!v.length;
/** A list written by hand that the page counts or goes through. */
const listed = (v) => (lengthy(v) ? undefined : written(v));
/** A result that is no record has no parts to look at. */
const result = (v) => (isRecord(v) ? shaped(v, { commits: listed, checks: written }) : v);

/** A text or a number written by hand, which says something by itself. */
export const isWords = (v) => (typeof v === 'string' && v !== '') || typeof v === 'number';

/**
 * A list written by hand as the records its rows are drawn from. A text or a number,
 * alone or as an entry, is the record `of` makes of it; anything else that is no
 * record is no row.
 * @param {unknown} v
 * @param {(words: string) => object} of
 * @returns {any[]}
 */
export const rowsOf = (v, of) =>
  (isWords(v) || Array.isArray(v) ? [v].flat() : []).map((x) => (isWords(x) ? of(String(x)) : x)).filter(isRecord);

/** A question put to the owner, as a task or the work feed holds it. */
export const QUESTION = { options: [option] };

const TASK = {
  steps: [record],
  children: [text],
  after: [text],
  watches: [record],
  needs_owner: QUESTION,
  waiting: record,
  criteria: record,
  review: record,
};

/** A lane is known by its name and a task by its id: without it there is none. */
const known = (key, shape) => (v) => (isRecord(v) && text(v[key]) ? shaped(v, shape) : undefined);

export const PIPELINE = { lanes: [known('name', { projects: [text], tasks: [known('task', TASK)], vault: record })] };
export const WORK = { vault: { pending: [record], passes: [record] } };
const TASK_DOC = {
  ...TASK,
  done_means: listed,
  history: [record],
  documents: [text],
  review_receipt: { counts: record },
};
const JOB_DOC = {
  documents: [text],
  journal: [record],
  result,
  log_tail: record,
};
export const DOCS = { task: TASK_DOC, job: JOB_DOC, report: record };
export const REPORTS = [record];
export const GRAPH = { nodes: [record] };

/**
 * The answer with only what has its shape; it is changed in place. `null` stays where
 * an object is looked for: it says there is none.
 * @param {any} value
 * @param {any} shape
 * @returns {any} undefined when the value itself is not of the shape
 */
export function shaped(value, shape) {
  if (typeof shape === 'function') return shape(value);
  if (Array.isArray(shape)) return Array.isArray(value) ? value.map((x) => shaped(x, shape[0])).filter((x) => x !== undefined) : undefined;
  if (!isRecord(value)) return undefined;
  for (const [key, of] of Object.entries(shape)) {
    if (!(key in value) || (value[key] === null && !Array.isArray(of))) continue;
    const got = shaped(value[key], of);
    if (got === undefined) delete value[key];
    else value[key] = got;
  }
  return value;
}
