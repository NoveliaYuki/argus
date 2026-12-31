// `make lint`: ESLint on the scripts and golangci-lint on the Go of this module
// and of app/. What each found when it came in is recorded
// (eslint-suppressions.json, go-lint-record.json): a finding more than is
// recorded fails, and so does a recorded one that is gone. `--prune`
// (`make lint-prune`) takes the gone ones out and adds nothing; `--record`
// writes the Go record anew, for code that moved to another file, and
// `--suppress=RULE` (`make lint-suppress`) ESLint's of one rule. No finding of
// Go is silenced in the code but one of gosec, with its reason. No rule may be
// recorded more often than at the merge base with main, where git has one.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

/** @typedef {{ FromLinter: string, Text: string, Pos: { Filename: string, Line: number, Column: number } }} Issue */
/** @typedef {Record<string, Record<string, number>>} Counts findings of each file, by rule and text */

const here = dirname(fileURLToPath(import.meta.url));
const root = dirname(here);
const go = process.env.GO || 'go';
const prune = process.argv.includes('--prune');
const record = process.argv.includes('--record');
const suppress = process.argv.find((arg) => arg.startsWith('--suppress='))?.slice('--suppress='.length);
const eslintRecord = join(here, 'eslint-suppressions.json');
const goRecord = join(here, 'go-lint-record.json');
const mac = process.platform === 'darwin';

/** @typedef {{ dir: string, system: string, arch?: string, tags: string, ships: boolean, read: string[] }} Run */

// The systems this module has files for, and for app/ both sides of its build
// tag. The driver behind that tag compiles on a Mac only. Whether a name is
// unused is judged by one build alone (`ships`, the darwin one without the
// tag): another rightly leaves out what calls it.
const all = ['./...'];
/** @type {Run[]} */
const runs = [
  { dir: '.', system: 'darwin', tags: '', ships: true, read: all },
  { dir: '.', system: 'linux', tags: '', ships: false, read: all },
  { dir: '.', system: 'windows', tags: '', ships: false, read: all },
  { dir: 'app', system: 'darwin', tags: '', ships: true, read: all },
  ...(mac ? [{ dir: 'app', system: 'darwin', tags: 'drive', ships: false, read: all }] : []),
  // What those leave out: the BSD watcher, the tests of a race build, the lock
  // of the other systems and the example's generator, which is built by name.
  { dir: '.', system: 'freebsd', tags: '', ships: false, read: ['./internal/filewatch'] },
  { dir: '.', system: 'darwin', tags: 'race', ships: false, read: ['./internal/collector', './internal/prdrafts'] },
  { dir: '.', system: 'solaris', arch: 'amd64', tags: '', ships: false, read: ['./internal/activity'] },
  { dir: 'examples/glowfin', system: 'darwin', tags: '', ships: false, read: ['gen.go'] },
  { dir: 'devtools', system: 'darwin', tags: '', ships: false, read: ['funclit.go'] },
];

/** @param {Run} run @returns {boolean} whether this tree has what the run reads */
const there = ({ dir, read }) => read.every((what) => existsSync(join(root, dir, what === './...' ? 'go.mod' : what)));

/** @param {Run} run @returns {NodeJS.ProcessEnv} */
const envOf = ({ system, arch }) => ({ ...process.env, GOOS: system, ...(arch && { GOARCH: arch }) });

/** @param {string} path @returns {any} */
const readJSON = (path) => (existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {});

/** @returns {boolean} whether ESLint found nothing that is not recorded */
function eslint() {
  const run = spawnSync(
    process.execPath,
    [
      join(here, 'node_modules', 'eslint', 'bin', 'eslint.js'),
      '--config',
      join('devtools', 'eslint.config.mjs'),
      '--suppressions-location',
      relative(root, eslintRecord),
      ...(prune ? ['--prune-suppressions'] : []),
      // The old place of what moved is still recorded: lint-prune takes it out.
      ...(suppress ? ['--suppress-rule', suppress, '--pass-on-unpruned-suppressions'] : []),
      '.',
    ],
    { cwd: root, stdio: 'inherit' },
  );
  // ESLint itself does not look for the files of its record.
  const lost = Object.keys(readJSON(eslintRecord)).filter((file) => !existsSync(join(root, file)));
  for (const file of lost) console.log(`eslint: ${file} is recorded and is gone: make lint-prune`);
  return run.status === 0 && (suppress !== undefined || lost.length === 0);
}

/** @returns {string} the linter's program, built from devtools/tools.mod without a download */
function golangci() {
  const built = spawnSync(go, ['tool', '-modfile=devtools/tools.mod', '-n', 'golangci-lint'], {
    cwd: root,
    env: { ...process.env, GOPROXY: 'off' },
    encoding: 'utf8',
  });
  if (built.status === 0) return built.stdout.trim();
  if (/GOPROXY=off/.test(built.stderr)) console.log('make lint: golangci-lint is not installed: run make devtools');
  else console.log(built.error?.message || built.stderr.trim());
  process.exit(2);
}

/**
 * The findings of one run, or the end of this one when the linter could not work.
 * @param {string} program
 * @param {Run} of
 * @returns {Issue[]} with the file's path from the root
 */
function issues(program, of) {
  const { dir, system, tags, ships, read } = of;
  const run = spawnSync(
    program,
    [
      'run',
      '--config',
      join(here, 'golangci.yml'),
      '--output.json.path',
      'stdout',
      '--show-stats=false',
      '--issues-exit-code=0',
      '--allow-parallel-runners',
      `--build-tags=${tags}`,
      ...read,
    ],
    { cwd: join(root, dir), env: envOf(of), encoding: 'utf8', maxBuffer: 1 << 26 },
  );
  const found = /** @type {Issue[]} */ (run.status === 0 ? JSON.parse(run.stdout.split('\n')[0]).Issues || [] : []);
  const broken = found.filter((issue) => issue.FromLinter === 'typecheck');
  if (run.status !== 0 || broken.length) {
    console.log(`golangci-lint could not read ${dir} for ${system}:`);
    console.log(broken.map((issue) => issue.Text).join('\n') || run.stderr || run.error?.message);
    process.exit(2);
  }
  return found
    .filter((issue) => ships || issue.FromLinter !== 'unused')
    .map((issue) => ({
      ...issue,
      Pos: { ...issue.Pos, Filename: join(dir, issue.Pos.Filename).split(sep).join('/') },
    }));
}

// A finding is known by its file, its rule and its text without the measure, so
// that a line added above it or to it does not make it a new one.
/** @param {Issue} issue */
const keyOf = (issue) => `${issue.FromLinter}: ${issue.Text.replace(/complexity \d+ /, 'complexity ').replace(/ \(\d+ > \d+\)/, '')}`;

/**
 * Every finding of all the runs once: a file two runs read is not counted twice.
 * @param {Issue[][]} all
 * @returns {Issue[]}
 */
function once(all) {
  const most = /** @type {Map<string, Issue[]>} */ (new Map());
  for (const found of all) {
    const here = /** @type {Map<string, Issue[]>} */ (new Map());
    for (const issue of found) {
      const { Filename, Line, Column } = issue.Pos;
      const place = `${Filename}:${Line}:${Column}:${keyOf(issue)}`;
      here.set(place, [...(here.get(place) || []), issue]);
    }
    for (const [place, same] of here) if (same.length > (most.get(place)?.length || 0)) most.set(place, same);
  }
  return [...most.values()].flat();
}

/** @param {Issue[]} found @returns {Counts} in the order the record is written in */
function count(found) {
  const counts = /** @type {Counts} */ ({});
  const sorted = [...found].sort((a, b) => (`${a.Pos.Filename}\n${keyOf(a)}` < `${b.Pos.Filename}\n${keyOf(b)}` ? -1 : 1));
  for (const issue of sorted) {
    const file = (counts[issue.Pos.Filename] ||= {});
    file[keyOf(issue)] = (file[keyOf(issue)] || 0) + 1;
  }
  return counts;
}

/**
 * The entries of one file's record that name more than was found.
 * @param {Record<string, number>} keys
 * @param {Record<string, number>} found
 */
const short = (keys, found) => Object.keys(keys).filter((key) => keys[key] > (found[key] || 0));

/**
 * Takes out of the record what is no longer found, and says what it names too often.
 * @param {Counts} recorded changed in place when pruning
 * @param {Counts} found
 * @returns {string[]} the lines that fail the check
 */
function gone(recorded, found) {
  const lines = [];
  for (const [file, keys] of Object.entries(recorded)) {
    // Elsewhere than on a Mac the driver is not read, so app/ cannot be told.
    if (!mac && file.startsWith('app/')) continue;
    for (const key of short(keys, found[file] || {})) {
      if (!prune) lines.push(`${file}: recorded and gone, make lint-prune: ${key}`);
      else if (found[file]?.[key]) keys[key] = found[file][key];
      else delete keys[key];
    }
    if (!Object.keys(keys).length) delete recorded[file];
  }
  return lines;
}

/** @param {Counts} counts */
const write = (counts) => writeFileSync(goRecord, `${JSON.stringify(counts, null, 2)}\n`);

/** @returns {boolean} whether the Go code and its record agree */
function golang() {
  const program = golangci();
  const found = once(runs.filter(there).map((of) => issues(program, of)));
  const counts = count(found);
  if (record) {
    write(counts);
    return true;
  }
  const recorded = /** @type {Counts} */ (readJSON(goRecord));
  const lines = found
    .filter((issue) => {
      const { Filename } = issue.Pos;
      return counts[Filename][keyOf(issue)] > (recorded[Filename]?.[keyOf(issue)] || 0);
    })
    .map(({ FromLinter, Text, Pos }) => `${Pos.Filename}:${Pos.Line}:${Pos.Column}: ${Text} (${FromLinter})`);
  lines.push(...gone(recorded, counts));
  if (prune) write(recorded);
  for (const line of lines) console.log(line);
  return lines.length === 0;
}

/**
 * As `./...` does, this leaves out testdata/ and the folders that start with
 * `_` or a dot.
 * @param {string} [dir] from the root
 * @returns {string[]} every Go file under `dir`
 */
function goFiles(dir = '') {
  return readdirSync(join(root, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = dir ? `${dir}/${entry.name}` : entry.name;
    if (entry.isDirectory()) return /^[._]|^(testdata|node_modules)$/.test(entry.name) ? [] : goFiles(path);
    return entry.name.endsWith('.go') ? [path] : [];
  });
}

/** @returns {boolean} whether no function literal at package level is too long: funlen reads declarations only */
function literals() {
  // As for funlen, a test is as long as its cases.
  const input = goFiles()
    .filter((file) => !file.endsWith('_test.go'))
    .join('\n');
  const run = spawnSync(go, ['run', join(here, 'funclit.go')], { cwd: root, input, stdio: ['pipe', 'inherit', 'inherit'] });
  if (run.error) console.log(run.error.message);
  return run.status === 0;
}

// What golangci-lint, gocyclo, revive or gosec would obey in a comment, and the
// one of those forms that may stand.
const directive = /\/\/[/ \t]*nolint\b|gocyclo:ignore|\/\/\s*revive:disable|#nosec|gosec:disable/;
const allowed = /^\/\/nolint:gosec \/\/ \S/;

/** @returns {boolean} whether no Go file silences a finding in another way */
function directives() {
  const lines = goFiles().flatMap((file) =>
    readFileSync(join(root, file), 'utf8')
      .split('\n')
      .flatMap((line, i) => {
        const found = directive.exec(line);
        if (!found || allowed.test(line.slice(found.index))) return [];
        return [`${file}:${i + 1}: only //nolint:gosec // reason may silence a Go finding`];
      }),
  );
  for (const line of lines) console.log(line);
  return lines.length === 0;
}

const fields = ['GoFiles', 'CgoFiles', 'TestGoFiles', 'XTestGoFiles'];
const listed = `{{$d := .Dir}}${fields.map((field) => `{{range .${field}}}{{$d}}/{{.}}{{"\\n"}}{{end}}`).join('')}`;

/** @param {Run} of @returns {string[]} the Go files the run reads, from the root */
function filesOf(of) {
  const list = spawnSync(go, ['list', '-e', `-tags=${of.tags}`, '-f', listed, ...of.read], {
    cwd: join(root, of.dir),
    env: envOf(of),
    encoding: 'utf8',
  });
  return (list.stdout || '')
    .split('\n')
    .filter(Boolean)
    .map((file) => relative(root, file).split(sep).join('/'));
}

/** @returns {boolean} whether every Go file is read by one of the runs */
function everyFileRead() {
  const read = new Set(runs.filter(there).flatMap(filesOf));
  // Elsewhere than on a Mac the driver is not read; Android files require cgo
  // and the NDK, which are vetted separately with `go -C app vet`.
  const unread = goFiles().filter(
    (file) => !read.has(file) && (mac || !file.startsWith('app/')) && !(file.startsWith('app/') && file.endsWith('_android.go')),
  );
  for (const file of unread) console.log(`${file}: no run of make lint reads this file, give devtools/lint.mjs one that does`);
  return unread.length === 0;
}

/** @param {...string} args @returns {string | undefined} what git prints, or nothing when it fails */
function git(...args) {
  const run = spawnSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 1 << 26 });
  return run.status === 0 ? run.stdout.trim() : undefined;
}

/**
 * @param {Record<string, Record<string, number | { count: number }>>} counts a record, of ESLint or of Go
 * @returns {Record<string, number>} how often it names each rule, over all files
 */
function sums(counts) {
  const totals = /** @type {Record<string, number>} */ ({});
  for (const [key, value] of Object.values(counts).flatMap((keys) => Object.entries(keys))) {
    const rule = key.split(': ')[0];
    totals[rule] = (totals[rule] || 0) + (typeof value === 'number' ? value : value.count);
  }
  return totals;
}

/** @returns {boolean} whether no rule's sum is over the one at the merge base with main */
function notGrown() {
  const base = git('merge-base', 'HEAD', 'main');
  const records = [eslintRecord, goRecord].flatMap((path) => {
    const name = relative(root, path).split(sep).join('/');
    const then = base && git('show', `${base}:./${name}`);
    return then ? [{ name, before: sums(JSON.parse(then)), now: sums(readJSON(path)) }] : [];
  });
  const lines = records.flatMap(({ name, before, now }) =>
    Object.keys(now)
      .filter((rule) => now[rule] > (before[rule] || 0))
      .map((rule) => `${name}: ${rule} is recorded ${now[rule]} times, ${before[rule] || 0} at the merge base with main`),
  );
  for (const line of lines) console.log(line);
  if (records.length) console.log(`lint: the sums of the records are held to those at ${base?.slice(0, 8)}, the merge base with main`);
  else console.log('lint: no record at a merge base with main: the sums of the records are not compared');
  return lines.length === 0;
}

if (suppress !== undefined) process.exit(eslint() ? 0 : 1);

// All run, so that one call shows everything to mend.
// `--record` is how code moves to another file, so it compares no sums.
const passed = [eslint(), golang(), literals(), directives(), everyFileRead(), record || notGrown()].every(Boolean);
console.log(passed ? 'lint: nothing beyond what is recorded' : 'lint: failed');
process.exit(passed ? 0 : 1);
