// `make types` itself (devtools/types.mjs), run on a small made-up tree: which
// projects it runs, what it reads from their settings, the scripts in none of
// them, a git that fails and how it ends. TypeScript comes from `make
// devtools`; `make check` stops at `make types` without it.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const devtools = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'devtools');
const skip = existsSync(join(devtools, 'node_modules', 'typescript', 'bin', 'tsc'))
  ? false
  : 'TypeScript is not installed: run make devtools';

const made = /** @type {string[]} */ ([]);
after(() => made.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

// What git says about this tree only, also when the tests run from a git hook,
// and nothing of the real home or of the machine's git settings is read.
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')));
env.GIT_CEILING_DIRECTORIES = realpathSync(tmpdir());
env.HOME = mkdtempSync(join(tmpdir(), 'types-home-'));
made.push(env.HOME);
env.GIT_CONFIG_NOSYSTEM = '1';
env.GIT_CONFIG_GLOBAL = '/dev/null';

const options = {
  noEmit: true,
  allowJs: true,
  checkJs: true,
  target: 'es2024',
  module: 'esnext',
  moduleResolution: 'bundler',
  moduleDetection: 'force',
  lib: ['es2024'],
  types: [],
};
/** One project's settings file, with the keys the check reads from it. */
const settings = (folder, more) =>
  JSON.stringify({
    compilerOptions: options,
    include: [`../${folder}/**/*.js`],
    owns: [`${folder}/`],
    ...more,
  });

const good = 'export const n = 1;\n';
const wrong = "/** @type {number} */\nexport const n = 'one';\n";
const returns = 'return;\n';

/** The scripts a tree starts with, one for each project. */
const clean = { 'web/a.js': good, 'test/a.js': good, 'shell/a.js': good, 'drive/a.js': returns };

/**
 * A checkout with the check in it, these scripts, and all of them tracked.
 * @param {Record<string, string>} [scripts]
 */
function tree(scripts = {}, { repository = true } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'types-')));
  made.push(root);
  const write = (path, text) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  mkdirSync(join(root, 'devtools'));
  for (const file of ['types.mjs', 'types-sort.mjs']) copyFileSync(join(devtools, file), join(root, 'devtools', file));
  symlinkSync(join(devtools, 'node_modules'), join(root, 'devtools', 'node_modules'));
  write('devtools/tsconfig.pages.json', settings('web', { exclude: ['../web/vendor'] }));
  write('devtools/tsconfig.test.json', settings('test'));
  write('devtools/tsconfig.embedded.json', settings('shell'));
  write('devtools/tsconfig.scenarios.json', settings('drive', { functionBodies: true }));
  const all = { ...clean, ...scripts };
  for (const [path, text] of Object.entries(all)) write(path, text);
  if (repository) {
    for (const args of [
      ['init', '-q'],
      ['add', '-f', '--', ...Object.keys(all)],
    ]) {
      const git = spawnSync('git', args, { cwd: root, env, encoding: 'utf8' });
      assert.equal(git.status, 0, git.stderr || String(git.error));
    }
  }
  return root;
}

/** @param {string} root @param {string[]} [args] @param {NodeJS.ProcessEnv} [environment] */
function check(root, args = [], environment = env) {
  const run = spawnSync(process.execPath, [join(root, 'devtools', 'types.mjs'), ...args], { env: environment, encoding: 'utf8' });
  assert.equal(run.stderr, '');
  return { status: run.status, lines: run.stdout.trimEnd().split('\n') };
}

test('a tree without errors passes, a `return` in a script run as a function body too', { skip }, () => {
  const scripts = { 'web/vendor/lib.js': wrong, 'internal/prdrafts/thirdparty/lib.js': wrong };
  assert.deepEqual(check(tree(scripts)), { status: 0, lines: ['types: no errors'] });
});

test('each of the four projects is run, and an error of any fails', { skip }, () => {
  const { status, lines } = check(tree({ 'web/b.js': wrong, 'test/b.js': wrong, 'shell/b.js': wrong, 'drive/b.js': wrong }));
  assert.equal(status, 1);
  assert.deepEqual(
    lines.slice(0, -1).map((line) => line.split('(')[0]),
    ['web/b.js', 'test/b.js', 'shell/b.js', 'drive/b.js'],
  );
  assert.equal(lines.at(-1), 'types: 4 errors');
});

test('a `return` outside a function fails in the other projects', { skip }, () => {
  const { status, lines } = check(tree({ 'web/b.js': returns, 'shell/b.js': returns }));
  assert.equal(status, 1);
  assert.match(lines[0], /^web\/b\.js\(1,1\): error TS1108:/);
  assert.match(lines[1], /^shell\/b\.js\(1,1\): error TS1108:/);
  assert.equal(lines.at(-1), 'types: 2 errors');
});

test('a tracked script in no project is named and fails', { skip }, () => {
  // One no project reads, and one a project reads without answering for it.
  const { status, lines } = check(tree({ 'tools/b.js': good, 'lib/c.js': good, 'web/b.js': "import '../lib/c.js';\n" }));
  assert.equal(status, 1);
  assert.deepEqual(lines, [
    'lib/c.js: in no TypeScript project (devtools/tsconfig.*.json)',
    'tools/b.js: in no TypeScript project (devtools/tsconfig.*.json)',
    'types: 2 errors',
  ]);
});

test('`--counts` prints the errors per folder and passes', { skip }, () => {
  assert.deepEqual(check(tree({ 'web/x/b.js': wrong, 'web/y/b.js': wrong, 'test/b.js': wrong }), ['--counts']), {
    status: 0,
    lines: ['test 1', 'web/x 1', 'web/y 1'],
  });
});

test('a git that fails fails the check', { skip }, () => {
  const { status, lines } = check(tree({}, { repository: false }));
  assert.equal(status, 1);
  assert.match(lines[0], /^types: git ls-files failed: .*not a git repository/);
  assert.equal(lines.at(-1), 'types: 1 errors');
});

test('a git that is not there fails the check', { skip }, () => {
  const root = tree();
  const { status, lines } = check(root, [], { ...env, PATH: join(root, 'web') });
  assert.equal(status, 1);
  assert.match(lines[0], /^types: git ls-files failed: .*ENOENT/);
  assert.equal(lines.at(-1), 'types: 1 errors');
});

test('settings that cannot be read fail the check', { skip }, () => {
  const root = tree();
  writeFileSync(join(root, 'devtools', 'tsconfig.test.json'), '{ // not the JSON it reads\n}\n');
  const run = spawnSync(process.execPath, [join(root, 'devtools', 'types.mjs')], { env, encoding: 'utf8' });
  assert.notEqual(run.status, 0);
  assert.match(run.stderr, /JSON/);
});
