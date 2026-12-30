// The joining of coverage (devtools/jscover.mjs) on an invented web folder and
// made-up counts. Run with: node --test test/unit

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { codeMask, join, OUTSIDE, shippedFiles, spans, table } from '../../devtools/jscover.mjs';

const A = `// A comment.
export function used(x) {
  if (x) {
    return 'yes';
  } else {
    return 'no';
  }
}

export function unused() {
  return 0;
}
`;

// A range of A, from the start of one text to the end of another.
const range = (from, to, count) => ({ startOffset: A.indexOf(from), endOffset: A.indexOf(to) + to.length, count });
const whole = (count) => ({ functionName: '', ranges: [{ startOffset: 0, endOffset: A.length, count }] });
const used = (...more) => ({ functionName: 'used', ranges: [range('function used', "'no';\n  }\n}", 1), ...more] });
const unused = { functionName: 'unused', ranges: [range('function unused', 'return 0;\n}', 0)] };
const onlyYes = used(range("{\n    return 'no'", "'no';\n  }", 0));
const onlyNo = used(range("{\n    return 'yes'", "'yes';\n  }", 0));

/** @param {(dir: string) => void} body */
function inFolder(body) {
  const dir = mkdtempSync(path.join(tmpdir(), 'jscover-test-'));
  try {
    for (const [name, text] of Object.entries({
      'web/web.go': 'package web\n\n//go:embed app vendor index.html\nvar files embed.FS\n',
      'web/index.html': '<!doctype html>\n',
      'web/app/a.js': A,
      'web/app/never.js': '/* Loaded by nothing. */\nconst n = 1;\n',
      'web/vendor/v.js': 'const v = 1;\n',
      'web/dev/d.js': 'const d = 1;\n',
      // The scripts counted from outside web/, here with no code.
      ...Object.fromEntries(OUTSIDE.map((name) => [name, '// Nothing.\n'])),
    })) {
      mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
      writeFileSync(path.join(dir, name), text);
    }
    body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function takes(dir, files) {
  const out = path.join(dir, 'cov');
  mkdirSync(out, { recursive: true });
  for (const [name, result] of Object.entries(files)) writeFileSync(path.join(out, name), JSON.stringify({ result }));
  return out;
}
const hashOf = (text) => createHash('sha256').update(text).digest('hex');
const script = (url, ...functions) => ({ scriptId: '1', url, functions, hash: hashOf(A) });
const PAGE = 'http://127.0.0.1:1/app/a.js?v=2';
const of = (files, name) => files.find((f) => f.name === name);

test('counted are the embedded scripts, not vendor and not dev', () =>
  inFolder((dir) => {
    assert.deepEqual(shippedFiles(dir), ['app/a.js', 'app/never.js']);
  }));

test('an embed entry that is not resolved, or no script, fails; every embed line is read', () =>
  inFolder((dir) => {
    const embed = (...lines) =>
      writeFileSync(
        path.join(dir, 'web/web.go'),
        'package web\n\n' + lines.map((l) => `//go:embed ${l}\n`).join('') + 'var files embed.FS\n',
      );
    for (const entry of ['gone', 'app/*.js', 'all:app', '"app"']) {
      embed('app ' + entry);
      assert.throws(() => shippedFiles(dir), /not resolved/, entry);
    }
    embed('index.html');
    assert.throws(() => shippedFiles(dir), /no script/);
    embed();
    assert.throws(() => shippedFiles(dir), /no go:embed line/);
    embed('app/a.js', 'app/never.js');
    assert.deepEqual(shippedFiles(dir), ['app/a.js', 'app/never.js']);
    embed('app');
    for (const name of ['a.js', 'never.js']) writeFileSync(path.join(dir, 'web/app', name), '// Only a comment.\n');
    const tool = fileURLToPath(new URL('../../devtools/jscover.mjs', import.meta.url));
    const cov = takes(dir, { 'c-1-0.json': [] });
    const none = spawnSync(process.execPath, [tool, '--root', dir, cov], { encoding: 'utf8' });
    assert.equal(none.status, 2);
    assert.match(none.stderr, /no line of code/);
  }));

test('comments, blank lines, brackets and "else" are no lines of code', () => {
  const src =
    "/* one\n two */\n\n} else {\nconst r = /\\/*'/g; // a comment\nx = a / b; // another\ny = `${ { k: 1 }.k } // text\nmore`;\n";
  const mask = codeMask(src);
  let at = 0;
  const code = src.split('\n').map((line) => {
    const out = [...line].filter((_, i) => mask[at + i]).join('');
    at += line.length + 1;
    return out;
  });
  assert.deepEqual(code, ['', '', '', '', "constr=/\\/*'/g", 'x=a/b', 'y=`${k:1.k} // text', 'more`', '']);
});

test('an inner count overrules the outer one and the takes are joined', () =>
  inFolder((dir) => {
    const first = join(dir, [takes(dir, { 'check-7-0.json': [script(PAGE, whole(1), onlyYes, unused)] })]);
    const a = of(first.files, 'app/a.js');
    assert.deepEqual([a.lines, a.run, a.missed], [6, 3, [6, 10, 11]]);
    // A later take: the reset counts leave the top level out and add "no".
    const both = join(dir, [takes(dir, { 'check-7-1.json': [script(PAGE, onlyNo, unused)] })]);
    assert.deepEqual(of(both.files, 'app/a.js').missed, [10, 11]);
    const never = of(both.files, 'app/never.js');
    assert.deepEqual([never.lines, never.run], [1, 0]);
  }));

test('a line partly run is run and said to be partly', () =>
  inFolder((dir) => {
    const half = used({ startOffset: A.indexOf("'yes'"), endOffset: A.indexOf("'yes'") + 5, count: 0 });
    const a = of(join(dir, [takes(dir, { 'c-1-0.json': [script(PAGE, whole(1), half, unused)] })]).files, 'app/a.js');
    assert.deepEqual([a.run, a.partly], [4, 1]);
  }));

test("Node's files are read; other scripts are not", () =>
  inFolder((dir) => {
    const file = pathToFileURL(path.join(dir, 'web/app/a.js')).href;
    const out = join(dir, [
      takes(dir, {
        'coverage-1-2-0.json': [
          script(file, whole(1), unused),
          script('node:fs', whole(1)),
          script('http://127.0.0.1:1/theme/a.js', whole(1)),
        ],
      }),
    ]);
    assert.equal(out.stale.size, 0);
    assert.deepEqual(of(out.files, 'app/a.js').missed, [10, 11]);
  }));

test('a take of another text fails, but for a script its check says it edits', () =>
  inFolder((dir) => {
    // The same length: only the hash tells it from the file.
    const other = { ...script(PAGE, whole(1)), hash: hashOf(A.replace('yes', 'YES')) };
    const mine = takes(dir, { 'c-1-0.json': [script(PAGE, unused)] });
    const tool = fileURLToPath(new URL('../../devtools/jscover.mjs', import.meta.url));
    const run = () => spawnSync(process.execPath, [tool, '--root', dir, mine], { encoding: 'utf8' });
    for (const take of [[other], [{ ...other, hash: undefined }]]) {
      takes(dir, { 'c-2-0.json': take });
      assert.deepEqual([...join(dir, [mine]).stale.keys()], ['app/a.js']);
      const failed = run();
      assert.equal(failed.status, 1);
      assert.match(failed.stdout, /FAIL {2}app\/a\.js: a take of another text/);
    }
    writeFileSync(path.join(mine, 'c-2-0.json'), JSON.stringify({ result: [other], edited: ['app/a.js'] }));
    const out = join(dir, [mine]);
    assert.deepEqual([out.other, out.stale.size], [1, 0]);
    assert.deepEqual(of(out.files, 'app/a.js').missed, [2, 3, 4, 6, 10, 11]);
    assert.equal(run().status, 0);
  }));

test("a take of Node's of another text fails, also one of the same length", () =>
  inFolder((dir) => {
    const source = path.join(dir, 'web/app/a.js');
    // As Node writes it: the file's address and no hash.
    const cov = takes(dir, { 'coverage-1-2-0.json': [{ scriptId: '1', url: pathToFileURL(source).href, functions: [whole(1)] }] });
    const tool = fileURLToPath(new URL('../../devtools/jscover.mjs', import.meta.url));
    const run = (...args) => spawnSync(process.execPath, [tool, '--root', dir, ...args, cov], { encoding: 'utf8' });
    const fails = () => {
      const out = run();
      assert.equal(out.status, 1);
      assert.match(out.stdout, /FAIL {2}app\/a\.js: a take of another text/);
    };
    // Without a hash only the length can tell.
    writeFileSync(source, A + 'used();\n');
    fails();
    writeFileSync(source, A);
    assert.equal(run('--stamp').status, 0);
    assert.equal(run().status, 0);
    writeFileSync(source, A.replace('yes', 'YES'));
    fails();
    // A later stamp leaves the hash of the run.
    assert.equal(run('--stamp').status, 0);
    fails();
  }));

test('the table ends with the total, and line numbers are told in spans', () => {
  const { total, text } = table([
    { name: 'a', lines: 1000, run: 899, partly: 1 },
    { name: 'b', lines: 0, run: 0, partly: 0 },
  ]);
  assert.equal(total.run, 899);
  assert.match(text, /\| total \| 1000 \| 899 \| 101 \| 89\.9 \| 1 \|$/);
  assert.equal(spans([3, 4, 5, 9]), '3-5 9');
});

test('the command fails under --min and without coverage', () =>
  inFolder((dir) => {
    const cov = takes(dir, { 'c-1-0.json': [script(PAGE, whole(1), onlyYes, unused)] });
    const tool = fileURLToPath(new URL('../../devtools/jscover.mjs', import.meta.url));
    const run = (...args) => spawnSync(process.execPath, [tool, '--root', dir, ...args], { encoding: 'utf8' });
    // 3 of 7 lines: 42.8 %.
    assert.equal(run('--min', '42', cov).status, 0);
    const under = run('--min', '43', '--missed', cov);
    assert.equal(under.status, 1);
    assert.match(under.stdout, /app\/a\.js: 6 10-11\n/);
    assert.match(under.stdout, /42\.8 % of lines, at least 43 % wanted/);
    mkdirSync(path.join(dir, 'empty'));
    assert.equal(run(path.join(dir, 'empty')).status, 2);
  }));

test('the gate passes a share equal to --min and takes only a number', () =>
  inFolder((dir) => {
    writeFileSync(path.join(dir, 'web/app/never.js'), 'const n = 1;\nconst m = 2;\n');
    // 4 of 8 lines: 50 % exactly.
    const half = used({ startOffset: A.indexOf("'yes'"), endOffset: A.indexOf("'yes'") + 5, count: 0 });
    const cov = takes(dir, { 'c-1-0.json': [script(PAGE, whole(1), half, unused)] });
    const tool = fileURLToPath(new URL('../../devtools/jscover.mjs', import.meta.url));
    const run = (min) => spawnSync(process.execPath, [tool, '--root', dir, '--min', min, cov], { encoding: 'utf8' });
    assert.equal(run('50').status, 0);
    assert.equal(run('50.1').status, 1);
    for (const min of ['', 'ninety', '90%']) assert.equal(run(min).status, 2, JSON.stringify(min));
  }));

test('a script from outside web/ is counted when a take holds its text', () =>
  inFolder((dir) => {
    const name = OUTSIDE[0];
    const text = 'const k = 1;\n';
    writeFileSync(path.join(dir, name), text);
    const run = { functionName: '', ranges: [{ startOffset: 0, endOffset: text.length, count: 1 }] };
    const frame = (hash) =>
      takes(dir, { 'c-1-0.json': [{ scriptId: '3', url: 'http://127.0.0.1:1/frames/mermaid.html', functions: [run], hash }] });
    const count = (files) => [of(files, name).lines, of(files, name).run];
    assert.deepEqual(count(join(dir, [frame(hashOf('another text'))]).files), [1, 0]);
    assert.deepEqual(count(join(dir, [frame(hashOf(text))]).files), [1, 1]);
  }));
