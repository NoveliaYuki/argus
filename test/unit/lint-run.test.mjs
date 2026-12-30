// `make lint` and `make lint-prune` themselves, run with the Makefile, the rules
// and the gate of devtools/ on a small made-up tree: what fails, what the
// records let pass and how it ends without the tools. ESLint and golangci-lint
// come from `make devtools`.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const modules = join(repo, 'devtools', 'node_modules');
/** @param {...string} args */
const goSays = (...args) => spawnSync('go', args, { cwd: repo, encoding: 'utf8', env: { ...process.env, GOPROXY: 'off' } });
const skip =
  existsSync(join(modules, 'eslint', 'bin', 'eslint.js')) &&
  goSays('tool', '-modfile=devtools/tools.mod', '-n', 'golangci-lint').status === 0
    ? false
    : 'the linters are not installed: run make devtools';

const made = /** @type {string[]} */ ([]);
after(() => made.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

// Nothing of a make or a git hook that runs these tests, of the real home or of
// this machine's settings for the checks is read. Go keeps its caches, so that
// the linter is not downloaded and built again.
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(MAKE|MFLAGS$|GIT_|AGENT_MONITOR_)/.test(name)));
if (!skip) {
  for (const name of ['GOCACHE', 'GOMODCACHE', 'GOPATH']) env[name] = goSays('env', name).stdout.trim();
}
env.HOME = mkdtempSync(join(tmpdir(), 'lint-home-'));
made.push(env.HOME);

/** A function with `n` decision paths, in each language. @param {number} n */
const jsPaths = (n) => `function pick(a) {\n${'  if (a) a--;\n'.repeat(n - 1)}  return a;\n}\n\npick(1);\n`;
/** @param {number} n */
const goPaths = (n) =>
  `package main\n\nfunc main() { println(pick(1)) }\n\nfunc pick(a int) int {\n${'\tif a > 0 {\n\t\ta--\n\t}\n'.repeat(n - 1)}\treturn a\n}\n`;

/** A function of `n` lines. @param {number} n */
const jsLines = (n) => `function long(a) {\n${'  a++;\n'.repeat(n - 3)}  return a;\n}\n`;
/** A function with a body of `n` lines. @param {number} n */
const goLines = (n) =>
  `package main\n\nfunc main() { println(long(1)) }\n\nfunc long(a int) int {\n${'\ta++\n'.repeat(n - 1)}\treturn a\n}\n`;
/** A package whose one export has this comment above it. @param {string} [comment] */
const goExport = (comment = '') => `// Package lib is made up.\npackage lib\n\n${comment}func Said() {}\n`;

const sound = { 'web/a.js': jsPaths(10), 'main.go': goPaths(15) };
const faulty = { 'web/a.js': jsPaths(11), 'main.go': goPaths(16) };

/**
 * A module with the Makefile, the rules and these files, and empty records.
 * @param {Record<string, string>} files
 */
function tree(files, { eslint = true } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'lint-')));
  made.push(root);
  mkdirSync(join(root, 'devtools'));
  mkdirSync(join(root, 'web'));
  for (const file of [
    'Makefile',
    ...['eslint.config.mjs', 'eslint-rules.mjs', 'golangci.yml', 'lint.mjs', 'funclit.go', 'tools.mod', 'tools.sum', 'go.mod'].map(
      (name) => `devtools/${name}`,
    ),
  ]) {
    copyFileSync(join(repo, file), join(root, file));
  }
  if (eslint) symlinkSync(modules, join(root, 'devtools', 'node_modules'));
  write(root, {
    'go.mod': 'module agentmonitor\n\ngo 1.24\n',
    'devtools/eslint-suppressions.json': '{}\n',
    'devtools/go-lint-record.json': '{}\n',
    ...files,
  });
  return root;
}

/** @param {string} root @param {Record<string, string>} files */
function write(root, files) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
}

/** @param {string} root @param {string} target @param {Record<string, string>} [more] */
function make(root, target, more = {}) {
  const run = spawnSync('make', [target, `NODE=${process.execPath}`], {
    cwd: root,
    env: { ...env, ...more },
    encoding: 'utf8',
  });
  assert.ifError(run.error);
  return { status: run.status, output: run.stdout + run.stderr };
}

/** Writes what the gate would record of `files`. @param {string} root */
function recordAll(root) {
  spawnSync(
    process.execPath,
    [
      join(modules, 'eslint', 'bin', 'eslint.js'),
      '--config',
      'devtools/eslint.config.mjs',
      '--suppressions-location',
      'devtools/eslint-suppressions.json',
      '--suppress-all',
      '.',
    ],
    { cwd: root, env },
  );
  spawnSync(process.execPath, ['devtools/lint.mjs', '--record'], { cwd: root, env });
}

/** @param {string} root @param {string} name */
const recorded = (root, name) => JSON.parse(readFileSync(join(root, 'devtools', name), 'utf8'));

test('`make lint` passes a function at each limit and fails one over it', { skip }, () => {
  const root = tree(sound);
  const passed = make(root, 'lint');
  assert.equal(passed.status, 0, passed.output);
  write(root, faulty);
  const failed = make(root, 'lint');
  assert.notEqual(failed.status, 0, failed.output);
  assert.match(failed.output, /complexity of 11\. Maximum allowed is 10/);
  assert.match(failed.output, /^main\.go:\d+:\d+: cyclomatic complexity 16 of func `pick`/m);
});

test('a function of 60 lines passes and a longer one fails', { skip }, () => {
  const root = tree({ 'web/a.js': `${jsLines(60)}\nlong(1);\n`, 'main.go': goLines(60) });
  const passed = make(root, 'lint');
  assert.equal(passed.status, 0, passed.output);
  write(root, { 'web/a.js': `${jsLines(61)}\nlong(1);\n`, 'main.go': goLines(61) });
  const failed = make(root, 'lint');
  assert.notEqual(failed.status, 0, failed.output);
  assert.match(failed.output, /Function 'long' has too many lines \(61\)\. Maximum allowed is 60/);
  assert.match(failed.output, /^main\.go:\d+:\d+: Function 'long' is too long \(61 > 60\) \(funlen\)/m);
});

/** A literal in a table of the package, with a body of `n` lines and a comment. @param {number} n */
const goLiteral = (n) =>
  `package main\n\nvar _ = map[string]func(int) int{"a": func(a int) int {\n\t// Not counted.\n${'\ta++\n'.repeat(n - 1)}\treturn a\n}}\n`;

test('a Go function literal at package level has the length limit of a function', { skip }, () => {
  const root = tree({ ...sound, 'table.go': goLiteral(60), 'table_test.go': goLiteral(61) });
  const passed = make(root, 'lint');
  assert.equal(passed.status, 0, passed.output);
  write(root, { 'table.go': goLiteral(61) });
  const failed = make(root, 'lint');
  assert.notEqual(failed.status, 0, failed.output);
  assert.match(failed.output, /^table\.go:3:\d+: Function literal is too long \(61 > 60\)/m);
});

/** A function of `n` lines that is called where it stands. @param {number} n */
const jsCalled = (n) => `(${jsLines(n).trimEnd()})(1);\n`;

/** A scenario's script: a body of `n` lines with no function around them. @param {number} n */
const scenarioBody = (n) => `let a = 0;\n${'a++;\n'.repeat(n - 2)}return a;\n`;

/** A scenario's script with 11 paths and no function around them. */
const scenarioPaths = `let a = 0;\n${'if (a) a++;\n'.repeat(10)}return a;\n`;

test('a function called where it stands counts, unless it is the whole of a script', { skip }, () => {
  // web/dev/ holds classic scripts, app/drive/scenarios/ the bodies of functions.
  const root = tree({
    ...sound,
    'web/b.js': `export {};\n${jsCalled(60)}`,
    'web/dev/c.js': jsCalled(70),
    'web/dev/strict.js': `'use strict';\n${jsCalled(70)}`,
    // A scenario is its own module scope: no limit on its length or its paths.
    'app/drive/scenarios/d.js': scenarioBody(70),
    'app/drive/scenarios/e.js': scenarioPaths,
  });
  const passed = make(root, 'lint');
  assert.equal(passed.status, 0, passed.output);
  write(root, {
    'web/b.js': `export {};\n${jsCalled(61)}`,
    'web/dev/c.js': `(function () {\n${jsCalled(61)}})();\n`,
    'web/dev/two.js': `${jsCalled(61)}${jsCalled(1 + 2)}`,
    'app/drive/scenarios/d.js': `${jsLines(61)}\nlong(1);\n`,
    // Inside a scenario a function still has both limits.
    'app/drive/scenarios/e.js': `let a = 0;\nfunction wide() {\n${'if (a) a++;\n'.repeat(10)}}\nwide();\nreturn a;\n`,
    'app/drive/scenarios/f.js': `let a = 0;\n${jsCalled(61)}return a;\n`,
  });
  const failed = make(root, 'lint');
  assert.notEqual(failed.status, 0, failed.output);
  const long = failed.output
    .split(/^(?=\/)/m)
    .filter((part) => part.includes('argus/max-lines-iife'))
    .map((part) => part.slice(root.length + 1, part.indexOf('\n')));
  assert.deepEqual(long.sort(), ['app/drive/scenarios/f.js', 'web/b.js', 'web/dev/c.js', 'web/dev/two.js'], failed.output);
  assert.equal(failed.output.match(/argus\/max-lines-iife/g)?.length, 4, failed.output);
  assert.match(failed.output, /Function 'long' has too many lines \(61\)/);
  assert.match(failed.output, /Function 'wide' has a complexity of 11/);
});

test('an export passes with its doc comment and fails without one', { skip }, () => {
  const root = tree({
    ...sound,
    'web/b.js': '/** Says it. */\nexport function said() {}\n',
    'lib/lib.go': goExport('// Said says it.\n'),
  });
  const passed = make(root, 'lint');
  assert.equal(passed.status, 0, passed.output);
  write(root, { 'web/b.js': 'export function said() {}\n', 'lib/lib.go': goExport() });
  const failed = make(root, 'lint');
  assert.notEqual(failed.status, 0, failed.output);
  assert.match(failed.output, /Missing JSDoc comment +jsdoc\/require-jsdoc/);
  assert.match(failed.output, /^lib\/lib\.go:\d+:\d+: exported: exported function Said should have comment/m);
});

test('in Go nothing but a reasoned //nolint:gosec silences a finding, and no record takes the rest', { skip }, () => {
  const allowed = '//nolint:gosec // the made-up reason';
  const forms = [
    '//nolint',
    '// nolint:gosec // spaced',
    '//nolint:gocyclo // long',
    '//nolint:gosec,funlen // two',
    '//nolint:all // all',
    '//nolint:gosec',
    '//gocyclo:ignore',
    '//revive:disable',
    '// #nosec G115',
    '//gosec:disable',
    '//gosec:disable G115',
  ];
  const root = tree({ ...sound, 'lib/lib.go': `// Package lib is made up.\npackage lib\n\n${allowed}\n` });
  const passed = make(root, 'lint');
  assert.equal(passed.status, 0, passed.output);
  write(root, { 'lib/lib.go': `// Package lib is made up.\npackage lib\n\n${allowed}\n${forms.join('\n')}\n` });
  recordAll(root);
  for (const target of ['lint', 'lint-prune']) {
    const { status, output } = make(root, target);
    assert.notEqual(status, 0, output);
    const named = [...output.matchAll(/^lib\/lib\.go:(\d+): only \/\/nolint:gosec/gm)].map((found) => Number(found[1]));
    assert.deepEqual(
      named,
      forms.map((_, i) => i + 5),
      output,
    );
  }
});

test('a generated Go file is held to the rules', { skip }, () => {
  const root = tree({ ...sound, 'main.go': `// Code generated by hand. DO NOT EDIT.\n\n${goPaths(16)}` });
  const { status, output } = make(root, 'lint');
  assert.notEqual(status, 0, output);
  assert.match(output, /cyclomatic complexity 16 of func `pick`/);
});

test('a function a script hands out by assigning it needs its doc comment', { skip }, () => {
  const script = `(function (root) {
  /** Says it. */
  function said() {}
  function unsaid() {}
  function part() {}
  root.Made = {
    said: said,
    unsaid: unsaid,
    /** Says it here. */
    here: function () {},
    bare: () => 0,
    count: 1,
  };
  var Parts = (root.MadeParts = root.MadeParts || {});
  Parts.part = part;
  var Named = root.Made;
  Named.late = late;
  function late() {}
})(window);
`;
  const root = tree({
    ...sound,
    // Neither an element called root nor a value that is not a function is an export.
    'web/b.js': 'export {};\nconst root = document.body;\nroot.onclick = () => 0;\nwindow.madeCount = 1;\n',
    'web/dev/h.js': 'var own = own.made;\nown.done = function () {};\n',
    'web/dev/c.js': script
      .replace(/ +(function (unsaid|part|late)|unsaid: unsaid|bare: ).*\n/g, '')
      .replace('Parts.part = part;', 'Parts.part = said;')
      .replace('Named.late = late;', 'Named.late = said;'),
  });
  const passed = make(root, 'lint');
  assert.equal(passed.status, 0, passed.output);
  // A wrapper that names it otherwise, behind a first statement, hands out too.
  write(root, {
    'web/dev/g.js': "'use strict';\n(function (g) {\n  g.Other = { other: () => 0 };\n})(window);\n",
    'web/dev/c.js': script,
    'web/b.js': 'export {};\nwindow.Made = function () {};\n',
  });
  const failed = make(root, 'lint');
  assert.notEqual(failed.status, 0, failed.output);
  const named = [...failed.output.matchAll(/comment on the exported `(\w+)`/g)].map((found) => found[1]);
  assert.deepEqual(named.sort(), ['Made', 'bare', 'late', 'other', 'part', 'unsaid'], failed.output);
});

test('what a script passes on, assigns onto a shared object or computes in a getter needs its doc comment', { skip }, () => {
  const comment = '/** Says it. */';
  /** @param {string} doc */
  const script = (doc) => `(function (root) {
  var P = (root.MadeParts = root.MadeParts || {});
  var wear = P.wear;
  var own = document.body;
  root.Made = {
    ${doc}
    play: P.play,
    ${doc}
    wear: wear,
    ${doc}
    get labels() {
      return [];
    },
    ${comment}
    set labels(to) {},
    // Not from another file, and no function.
    own: own.id,
    count: 1,
  };
  ${doc}
  function part() {}
  Object.assign(P, { part: part, size: 2 });
  Object.assign({}, { alone: () => 0 });
})(window);
`;
  const root = tree({ ...sound, 'web/dev/c.js': script(comment) });
  const passed = make(root, 'lint');
  assert.equal(passed.status, 0, passed.output);
  write(root, { 'web/dev/c.js': script('') });
  const failed = make(root, 'lint');
  assert.notEqual(failed.status, 0, failed.output);
  const named = [...failed.output.matchAll(/comment on the exported `(\w+)`/g)].map((found) => found[1]);
  assert.deepEqual(named.sort(), ['labels', 'part', 'play', 'wear'], failed.output);
});

test('a module export that is also assigned to a global is documented above `export`', { skip }, () => {
  const module =
    '/** Says it. */\nexport function said() {}\n/** Tells it. */\nexport const told = () => 0;\nwindow.Made = { said, told };\n';
  const root = tree({ ...sound, 'web/b.js': module });
  const passed = make(root, 'lint');
  assert.equal(passed.status, 0, passed.output);
  write(root, { 'web/b.js': module.replace(/\/\*\*.*\n/g, '') });
  const failed = make(root, 'lint');
  assert.notEqual(failed.status, 0, failed.output);
  const named = [...failed.output.matchAll(/comment on the exported `(\w+)`/g)].map((found) => found[1]);
  assert.deepEqual(named.sort(), ['said', 'told'], failed.output);
});

test('a block of types alone is not a doc comment, and the exports of test/ need one too', { skip }, () => {
  const types = '/** @param {number} n */\n';
  const said = '/**\n * Says it.\n * @param {number} n\n */\n';
  /** @param {string} comment */
  const files = (comment) => ({
    'web/b.js': `${comment}export function said(n) {\n  return n;\n}\n`,
    'web/dev/c.js': `${comment}function said(n) {\n  return n;\n}\nwindow.said = said;\n`,
    'test/d.mjs': `${comment}export ${jsLines(60)}`,
  });
  const root = tree({ ...sound, ...files(said) });
  const passed = make(root, 'lint');
  assert.equal(passed.status, 0, passed.output);
  write(root, files(types));
  const failed = make(root, 'lint');
  assert.notEqual(failed.status, 0, failed.output);
  assert.equal(failed.output.match(/Missing JSDoc block description/g)?.length, 2, failed.output);
  assert.match(failed.output, /comment on the exported `said` has no description/);
  write(root, { ...files(said), 'test/d.mjs': 'export function said() {}\n' });
  const bare = make(root, 'lint');
  assert.match(bare.output, /Missing JSDoc comment +jsdoc\/require-jsdoc/);
  write(root, { 'test/d.mjs': `${said}export ${jsLines(61)}` });
  const long = make(root, 'lint');
  assert.match(long.output, /test\/d\.mjs\n.*too many lines \(61\)/);
});

test('a script no block names is held to the limits, and every Go file has a run that reads it', { skip }, () => {
  const watcher = '// Package filewatch is made up.\npackage filewatch\n';
  // What `./...` leaves out is no file of the build.
  const root = tree({
    ...sound,
    'internal/filewatch/watch.go': watcher,
    'internal/filewatch/testdata/made.go': 'package made\n',
    '_scratch/made.go': 'package made\n',
  });
  const passed = make(root, 'lint');
  assert.equal(passed.status, 0, passed.output);
  const pick = goPaths(16).slice(goPaths(16).indexOf('func pick')).replace('func pick', '// Pick picks.\nfunc Pick');
  write(root, {
    'scripts/x.js': jsPaths(11),
    'test/y.js': jsPaths(11),
    'tool.cjs': jsPaths(11),
    'internal/filewatch/watch_bsd.go': `//go:build freebsd\n\npackage filewatch\n\n${pick}`,
    'odd.go': '//go:build neverset\n\npackage main\n',
  });
  const failed = make(root, 'lint');
  assert.notEqual(failed.status, 0, failed.output);
  for (const script of ['scripts/x.js', 'test/y.js', 'tool.cjs']) assert.ok(failed.output.includes(`${root}/${script}`), failed.output);
  assert.match(failed.output, /^internal\/filewatch\/watch_bsd\.go:\d+:\d+: cyclomatic complexity 16/m);
  assert.match(failed.output, /^odd\.go: no run of make lint reads this file/m);
  assert.doesNotMatch(failed.output, /watch\.go: no run/);
});

test('a recorded finding passes, a second one of its kind fails', { skip }, () => {
  const root = tree(faulty);
  recordAll(root);
  const passed = make(root, 'lint');
  assert.equal(passed.status, 0, passed.output);
  write(root, {
    'web/a.js': `${faulty['web/a.js']}\n${jsPaths(11).replaceAll('pick', 'other')}`,
    'other.go': goPaths(16).replace('func main() { println(pick(1)) }\n\n', 'var _ = other\n\n').replaceAll('func pick', 'func other'),
  });
  const failed = make(root, 'lint');
  assert.notEqual(failed.status, 0, failed.output);
  assert.match(failed.output, /complexity of 11/);
  assert.match(failed.output, /^other\.go:\d+:\d+: cyclomatic complexity 16 of func `other`/m);
  assert.doesNotMatch(failed.output, /^main\.go:/m);
});

test('a recorded finding that is gone fails until `make lint-prune` takes it out', { skip }, () => {
  const root = tree(faulty);
  recordAll(root);
  write(root, sound);
  const failed = make(root, 'lint');
  assert.notEqual(failed.status, 0, failed.output);
  assert.match(failed.output, /suppressions left that do not occur anymore/);
  assert.match(failed.output, /^main\.go: recorded and gone, make lint-prune: gocyclo: /m);
  const pruned = make(root, 'lint-prune');
  assert.equal(pruned.status, 0, pruned.output);
  assert.deepEqual(recorded(root, 'eslint-suppressions.json'), {});
  assert.deepEqual(recorded(root, 'go-lint-record.json'), {});
  assert.equal(make(root, 'lint').status, 0);
});

test('a recorded file that is gone fails', { skip }, () => {
  const root = tree(faulty);
  recordAll(root);
  rmSync(join(root, 'web/a.js'));
  write(root, { 'web/b.js': 'export {};\n' });
  const failed = make(root, 'lint');
  assert.notEqual(failed.status, 0, failed.output);
  assert.match(failed.output, /^eslint: web\/a\.js is recorded and is gone/m);
});

test('`make lint-suppress` records a moved finding of ESLint at its new place', { skip }, () => {
  const root = tree(faulty);
  recordAll(root);
  // The function leaves a file that stays.
  write(root, { 'web/a.js': sound['web/a.js'], 'web/moved.js': faulty['web/a.js'] });
  assert.notEqual(make(root, 'lint').status, 0);
  const unnamed = make(root, 'lint-suppress');
  assert.notEqual(unnamed.status, 0, unnamed.output);
  assert.match(unnamed.output, /^make lint-suppress: name the rule/m);
  const suppressed = make(root, 'lint-suppress', { RULE: 'complexity' });
  assert.equal(suppressed.status, 0, suppressed.output);
  const pruned = make(root, 'lint-prune');
  assert.equal(pruned.status, 0, pruned.output);
  assert.deepEqual(Object.keys(recorded(root, 'eslint-suppressions.json')), ['web/moved.js']);
  const passed = make(root, 'lint');
  assert.equal(passed.status, 0, passed.output);
});

test('`make lint-prune` adds nothing to the records', { skip }, () => {
  const root = tree(sound);
  recordAll(root);
  write(root, faulty);
  const pruned = make(root, 'lint-prune');
  assert.notEqual(pruned.status, 0, pruned.output);
  assert.deepEqual(recorded(root, 'eslint-suppressions.json'), {});
  assert.deepEqual(recorded(root, 'go-lint-record.json'), {});
});

test('no rule is recorded more often than at the merge base with main', { skip }, () => {
  const root = tree(faulty);
  recordAll(root);
  const git = (/** @type {string[]} */ ...args) => {
    const run = spawnSync('git', ['-c', 'user.name=Made', '-c', 'user.email=made@example.invalid', ...args], { cwd: root, env });
    assert.equal(run.status, 0, String(run.stderr));
  };
  const unknown = make(root, 'lint');
  assert.match(unknown.output, /^lint: no record at a merge base with main/m);
  git('init', '-q', '-b', 'main');
  git('add', 'web', 'main.go', 'devtools/eslint-suppressions.json', 'devtools/go-lint-record.json');
  git('commit', '-q', '-m', 'Made');
  git('checkout', '-q', '-b', 'work');
  // The same findings in other files, recorded again.
  const record = () => {
    write(root, { 'devtools/eslint-suppressions.json': '{}\n' });
    recordAll(root);
  };
  rmSync(join(root, 'web/a.js'));
  write(root, { 'web/moved.js': faulty['web/a.js'] });
  record();
  const moved = make(root, 'lint');
  assert.equal(moved.status, 0, moved.output);
  assert.match(moved.output, /^lint: the sums of the records are held to those at [0-9a-f]{8}/m);
  // One finding more of each, recorded.
  write(root, {
    'web/b.js': faulty['web/a.js'],
    'other.go': goPaths(16).replace('func main() { println(pick(1)) }\n\n', 'var _ = other\n\n').replaceAll('func pick', 'func other'),
  });
  record();
  const grown = make(root, 'lint');
  assert.notEqual(grown.status, 0, grown.output);
  assert.match(grown.output, /^devtools\/eslint-suppressions\.json: complexity is recorded 2 times, 1 at the merge base/m);
  assert.match(grown.output, /^devtools\/go-lint-record\.json: gocyclo is recorded 2 times, 1 at the merge base/m);
});

test('without ESLint `make lint` says so and fails', { skip }, () => {
  const { status, output } = make(tree(sound, { eslint: false }), 'lint');
  assert.notEqual(status, 0, output);
  assert.match(output, /^make lint: ESLint is not installed: run make devtools$/m);
});

test('without golangci-lint `make lint` says so and fails', { skip }, () => {
  const empty = mkdtempSync(join(tmpdir(), 'lint-modules-'));
  made.push(empty);
  const { status, output } = make(tree(sound), 'lint', { GOMODCACHE: empty, GOFLAGS: '-modcacherw' });
  assert.notEqual(status, 0, output);
  assert.match(output, /^make lint: golangci-lint is not installed: run make devtools$/m);
});
