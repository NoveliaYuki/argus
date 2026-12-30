// `make types`: TypeScript reads the JSDoc types of the JavaScript and writes
// nothing. A tracked script no project checks fails too. `--counts` prints the
// errors per folder and nothing else.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sortErrors, unchecked } from './types-sort.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = dirname(here);
const counting = process.argv.includes('--counts');
// Other people's code, kept as it came.
const thirdParty = ['web/vendor/', 'internal/prdrafts/thirdparty/'];

/** @param {string} command @param {string[]} args */
const call = (command, args) => spawnSync(command, args, { cwd: root, encoding: 'utf8', maxBuffer: 1 << 26 });
/** @param {string} config @param {...string} flags */
const tsc = (config, ...flags) =>
  call(process.execPath, [
    join(here, 'node_modules', 'typescript', 'bin', 'tsc'),
    '--project',
    join('devtools', config),
    '--pretty',
    'false',
    ...flags,
  ]);

const projects = ['pages', 'test', 'embedded', 'scenarios']
  .map((name) => `tsconfig.${name}.json`)
  .map((config) => {
    const { owns, functionBodies } = JSON.parse(readFileSync(join(here, config), 'utf8'));
    return { config, owns, functionBodies, run: tsc(config) };
  });
const { failures, folders } = sortErrors(projects);

if (counting) {
  for (const [folder, n] of [...folders].sort()) console.log(`${folder} ${n}`);
  process.exit(0);
}

const tracked = call('git', ['ls-files', '-z', '--', '*.js', '*.mjs']);
if (tracked.status !== 0) {
  failures.push(`types: git ls-files failed: ${tracked.error?.message || tracked.stderr}`);
} else {
  const read = projects.map(({ config, owns }) => ({
    owns,
    files: new Set(
      (tsc(config, '--listFilesOnly').stdout || '')
        .split('\n')
        .filter(Boolean)
        .map((file) => relative(root, file)),
    ),
  }));
  for (const file of unchecked(tracked.stdout.split('\0').filter(Boolean), read, thirdParty)) {
    failures.push(`${file}: in no TypeScript project (devtools/tsconfig.*.json)`);
  }
}

for (const line of failures) console.log(line);
const errors = failures.filter((line) => !line.startsWith(' ')).length;
console.log(errors ? `types: ${errors} errors` : 'types: no errors');
process.exit(errors ? 1 : 0);
