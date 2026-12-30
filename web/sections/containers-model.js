// What the Containers page says of a container: its state in words and signs,
// its numbers as text, what counts as running or as a problem, and the orders
// and filters of the list. No DOM here.

import { ms } from '../app/util.js';

/**
 * A container, as internal/containers sends it.
 * @typedef {object} Container
 * @property {string} id
 * @property {string} name
 * @property {string} image
 * @property {string} state
 * @property {string} rawState
 * @property {string} health
 * @property {string} status
 * @property {number | null} exitCode
 * @property {string | null} startedAt
 * @property {string[]} ports
 * @property {number[]} [links]
 * @property {number} [restarts]
 * @property {string} [restartedAt]
 * @property {string} [imageBuilt]
 * @property {string} [project]
 * @property {string} [projectKey] stands for a project name that is not told as it is
 * @property {number | null} cpu
 * @property {number | null} memory
 * @property {number | null} memoryLimit
 * @property {number[]} [cpuHistory]
 * @property {number[]} [memHistory]
 */

/**
 * The list the stream sends.
 * @typedef {object} View
 * @property {string} status
 * @property {string} [runtime]
 * @property {string} [runtimeKey]
 * @property {string[]} [runtimes]
 * @property {{ title?: string }} [advice]
 * @property {Container[]} [containers]
 */

/**
 * What tells one compose project from another, of a container or of an added
 * repository. Two names that are redacted read alike, so their key goes before
 * the text.
 *
 * @param {{ project?: string, projectKey?: string }} c
 */
export const projectOf = (c) => c.projectKey || c.project || '';

const STATE_WORDS = {
  running: 'Running',
  starting: 'Starting',
  stopped: 'Stopped',
  done: 'Done',
  failed: 'Failed',
  paused: 'Paused',
  restarting: 'Restarting',
  unhealthy: 'Unhealthy',
};

/** The filter chips over the list. */
export const FILTERS = [
  { key: 'all', label: 'All', tip: 'All' },
  { key: 'running', label: 'Running', tip: 'Running' },
  { key: 'problems', label: 'Problems', tip: 'Problems' },
  { key: 'done', label: 'Done', tip: 'Done' },
  { key: 'stopped', label: 'Stopped', tip: 'Stopped' },
];

/** The orders the list can stand in. */
export const SORTS = [
  { key: 'name', label: 'Name', tip: 'Name' },
  { key: 'state', label: 'State', tip: 'State' },
  { key: 'cpu', label: 'CPU', tip: 'CPU' },
  { key: 'memory', label: 'Memory', tip: 'Memory' },
];

const STATE_RANK = { failed: 0, unhealthy: 1, restarting: 2, starting: 3, running: 4, paused: 5, done: 6, stopped: 7 };

/** What an action under way is called, by its verb. */
export const BUSY_WORDS = { start: 'Starting…', stop: 'Stopping…', restart: 'Restarting…' };

/**
 * The query that asks for a runtime.
 *
 * @param {string} [key]
 * @returns {string}
 */
export const rtQuery = (key) => (key ? '?runtime=' + encodeURIComponent(key) : '');

const pad = (n) => String(n).padStart(2, '0');

/**
 * A log line's local time of day, to the second.
 *
 * @param {string} t an instant
 * @returns {string}
 */
export function clockSeconds(t) {
  const d = new Date(ms(t));
  if (isNaN(d.getTime())) return '';
  return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
}

/**
 * A share of a core: "25%", "2.5%", "0%".
 *
 * @param {number | null | undefined} v
 * @returns {string}
 */
export function percent(v) {
  if (typeof v !== 'number' || !isFinite(v)) return '–';
  if (v === 0) return '0%';
  return (v < 10 ? v.toFixed(1) : String(Math.round(v))) + '%';
}

/**
 * A size in binary units: "48 MiB", "1.2 GiB", "512 KiB".
 *
 * @param {number | null | undefined} v
 * @returns {string}
 */
export function bytes(v) {
  if (typeof v !== 'number' || !isFinite(v) || v < 0) return '–';
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return (i === 0 || v >= 10 ? String(Math.round(v)) : v.toFixed(1)) + ' ' + units[i];
}

/**
 * An image without its registry and path: "invented/web:2.4" is "web:2.4",
 * "registry.example:5000/team/api@sha256:abcd…" is "api@sha256:abcd…".
 *
 * @param {string} img
 * @returns {string}
 */
export function shortImage(img) {
  const s = String(img || '');
  if (s.startsWith('sha256:')) return s;
  const at = s.indexOf('@');
  const name = at >= 0 ? s.slice(0, at) : s;
  const digest = at >= 0 ? s.slice(at, at + 15) : '';
  const slash = name.lastIndexOf('/');
  return (slash >= 0 ? name.slice(slash + 1) : name) + digest;
}

/**
 * Whether a container has ended: the row then offers Start, else Stop and Restart.
 *
 * @param {Container} c
 * @returns {boolean}
 */
export const isEnded = (c) => c.state === 'stopped' || c.state === 'done' || c.state === 'failed';

/**
 * Whether the Problems filter shows a container.
 *
 * @param {Container} c
 * @returns {boolean}
 */
export const isProblem = (c) => c.state === 'unhealthy' || c.state === 'failed' || c.state === 'restarting';

/**
 * Whether a container counts as running: a paused or restarting one has not ended, but does not run.
 *
 * @param {Container} c
 * @returns {boolean}
 */
export const isRunning = (c) => !isEnded(c) && c.state !== 'paused' && c.state !== 'restarting';

/**
 * A key that sorts as an instant does: the server cuts the fraction's trailing
 * zeros, so it is filled up to the nanosecond.
 *
 * @param {string} [t] an instant
 * @returns {string}
 */
export function timeKey(t) {
  const m = /^(.+?)(?:\.(\d+))?Z$/.exec(t || '');
  return m ? m[1] + '.' + (m[2] || '').padEnd(9, '0') : '';
}

/**
 * The state in words, as shown, with a failure's exit code.
 *
 * @param {Container} c
 * @returns {string}
 */
export function stateWord(c) {
  if (c.state === 'failed' && typeof c.exitCode === 'number') return 'Failed (' + c.exitCode + ')';
  return STATE_WORDS[c.state] || c.state;
}

function byName(a, b) {
  return String(a.name).localeCompare(String(b.name));
}

const num = (v) => (typeof v === 'number' ? v : -1);

const COMPARE = {
  name: (a, b) => Number(isEnded(a)) - Number(isEnded(b)) || byName(a, b),
  state: (a, b) => (STATE_RANK[a.state] ?? 9) - (STATE_RANK[b.state] ?? 9) || byName(a, b),
  cpu: (a, b) => num(b.cpu) - num(a.cpu) || byName(a, b),
  memory: (a, b) => num(b.memory) - num(a.memory) || byName(a, b),
};

/**
 * The comparison of an order; by name, containers that ended come last.
 * @param {string} key of the order
 * @returns {(a: Container, b: Container) => number}
 */
export function sorterOf(key) {
  return COMPARE[key] || COMPARE.name;
}

/**
 * Whether a filter chip shows a container.
 *
 * @param {Container} c
 * @param {string} mode a filter's key
 * @returns {boolean}
 */
export function inMode(c, mode) {
  switch (mode) {
    case 'running':
      return isRunning(c);
    case 'problems':
      return isProblem(c);
    case 'done':
      return c.state === 'done';
    case 'stopped':
      return c.state === 'stopped';
  }
  return true;
}

/** @typedef {{ kind: string, spin?: boolean, title: string }} Status */

const STATUS_OF_STATE = {
  starting: { kind: 'pending', spin: true, title: 'Starting' },
  restarting: { kind: 'pending', spin: true, title: 'Restarting' },
  unhealthy: { kind: 'failure', title: 'Running, unhealthy' },
  paused: { kind: 'paused', title: 'Paused' },
  done: { kind: 'done', title: 'Done (exited with code 0)' },
};

/**
 * The status sign of a running container.
 *
 * @param {string} health
 */
function runningStatus(health) {
  if (health === 'healthy') return { kind: 'success', title: 'Running, healthy' };
  if (health === 'starting') return { kind: 'pending', spin: true, title: 'Running, health check starting' };
  return { kind: 'running', title: 'Running, no health check' };
}

/**
 * What a container's single status sign is now: green check (running and
 * healthy), green dot (running, no health check), amber spinner (starting), red
 * cross (unhealthy or failed), grey check (done), grey square (stopped). Its
 * full meaning is the tooltip and the label.
 * @param {Container} c
 * @param {string} [verb] of the action under way
 * @returns {Status}
 */
export function statusOf(c, verb) {
  if (verb) return { kind: 'pending', spin: true, title: BUSY_WORDS[verb].replace('…', '') };
  if (c.state === 'running') return runningStatus(c.health);
  if (c.state === 'failed') return { kind: 'failure', title: stateWord(c) };
  return STATUS_OF_STATE[c.state] || { kind: 'off', title: 'Stopped' };
}

/**
 * The small muted word beside the numbers: nothing for a plain running
 * container, else what the icon alone cannot say ("starting", "exited 2").
 * @param {Container} c
 * @param {string} [verb] of the action under way
 * @returns {string}
 */
export function sideWord(c, verb) {
  if (verb) return BUSY_WORDS[verb];
  switch (c.state) {
    case 'running':
      return c.health === 'starting' ? 'starting' : '';
    case 'failed':
      return typeof c.exitCode === 'number' ? 'exited ' + c.exitCode : 'failed';
    default:
      return (STATE_WORDS[c.state] || c.state).toLowerCase();
  }
}
