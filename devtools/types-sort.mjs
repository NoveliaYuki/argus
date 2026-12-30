// How `make types` sorts what TypeScript printed: which lines fail the check.

/**
 * One TypeScript project and how its run ended. `owns` are the paths whose
 * errors it answers for. With `functionBodies` its files are each run as the
 * body of a function, where `return` belongs.
 * @typedef {object} Project
 * @property {string} config
 * @property {string[]} owns
 * @property {boolean} [functionBodies]
 * @property {{ stdout: string | null, stderr: string | null, status: number | null,
 *   signal: string | null, error?: Error }} run
 */

/** @param {string} file @param {string[]} paths */
const under = (file, paths) => paths.some((p) => file.startsWith(p));

/**
 * Whether one error line fails the check; one in a folder the project answers
 * for is counted there.
 * @param {string} line
 * @param {Project} project whose run printed it
 * @param {Project[]} projects
 * @param {Map<string, number>} folders
 * @returns {boolean}
 */
function fails(line, { owns, functionBodies }, projects, folders) {
  const [, file, code] = /^(.+?)\(\d+,\d+\): error (TS\d+)/.exec(line) || [];
  // "A 'return' statement can only be used within a function body".
  if (functionBodies && code === 'TS1108' && under(file, owns)) return false;
  if (file && under(file, owns)) {
    const folder = file.slice(0, file.lastIndexOf('/'));
    folders.set(folder, (folders.get(folder) || 0) + 1);
    return true;
  }
  // A file of another project is counted there; one of none (the
  // declarations, the settings) fails here.
  return !file || !projects.some((p) => under(file, p.owns));
}

/**
 * Adds what one run printed to the failures.
 * @param {Project} project
 * @param {Project[]} projects
 * @param {{ folders: Map<string, number>, failures: string[] }} into
 */
function sortRun(project, projects, { folders, failures }) {
  const { config, run } = project;
  let seen = 0;
  let kept = false;
  for (const line of `${run.stdout}${run.stderr}`.split('\n')) {
    if (line.startsWith(' ')) {
      if (kept) failures.push(line);
      continue;
    }
    if (!line) continue;
    seen++;
    // Projects share the declarations: an error in them is one error.
    kept = fails(line, project, projects, folders) && !failures.includes(line);
    if (kept) failures.push(line);
  }
  // A killed run may have printed only what does not count.
  if (run.signal) failures.push(`${config}: tsc was killed by ${run.signal}`);
  else if (run.status !== 0 && !seen) failures.push(`${config}: tsc ended with ${run.status}`);
}

/**
 * Gathers the lines of all runs that fail the check, and counts the errors of
 * each folder.
 * @param {Project[]} projects
 * @returns {{ failures: string[], folders: Map<string, number> }}
 */
export function sortErrors(projects) {
  const into = { failures: /** @type {string[]} */ ([]), folders: /** @type {Map<string, number>} */ (new Map()) };
  for (const project of projects) {
    const { config, run } = project;
    // Not started, or stopped for printing too much.
    if (run.error) into.failures.push(`${config}: tsc did not run to its end: ${run.error.message}`);
    else sortRun(project, projects, into);
  }
  return into;
}

/**
 * The tracked scripts no project checks: a project checks a file it both
 * reads and answers for.
 * @param {string[]} tracked
 * @param {{ owns: string[], files: Set<string> }[]} projects
 * @param {string[]} thirdParty
 */
export function unchecked(tracked, projects, thirdParty) {
  return tracked.filter((file) => !under(file, thirdParty) && !projects.some((p) => under(file, p.owns) && p.files.has(file)));
}
