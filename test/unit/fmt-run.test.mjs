// `make fmt` and `make format` themselves, run with the Makefile and Prettier's
// settings on a small made-up tree: what fails, what is left as it is, what is
// written and how it ends without the tool. Prettier comes from `make devtools`.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const modules = join(repo, 'devtools', 'node_modules');
const skip = existsSync(join(modules, 'prettier', 'bin', 'prettier.cjs')) ? false : 'Prettier is not installed: run make devtools';

const made = /** @type {string[]} */ ([]);
after(() => made.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

// Nothing of a make that runs these tests, of the real home or of this
// machine's settings for the checks is read.
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(MAKE|MFLAGS$|AGENT_MONITOR_)/.test(name)));
env.HOME = mkdtempSync(join(tmpdir(), 'fmt-home-'));
made.push(env.HOME);

const unformatted = { 'a.js': 'export const a = "one"\n', 'a.css': "a::after{content:'one'}\n" };
const formatted = { 'a.js': "export const a = 'one';\n", 'a.css': 'a::after {\n  content: "one";\n}\n' };

/**
 * A folder with the Makefile, Prettier's settings and these files.
 * @param {Record<string, string>} files
 */
function tree(files, { tool = true } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'fmt-')));
  made.push(root);
  for (const file of ['Makefile', '.prettierrc.json', '.prettierignore']) copyFileSync(join(repo, file), join(root, file));
  if (tool) {
    mkdirSync(join(root, 'devtools'));
    symlinkSync(modules, join(root, 'devtools', 'node_modules'));
  }
  for (const [path, text] of Object.entries(files)) writeFileSync(join(root, path), text);
  return root;
}

/** @param {string} root @param {string} target */
function make(root, target) {
  const run = spawnSync('make', [target, `NODE=${process.execPath}`], { cwd: root, env, encoding: 'utf8' });
  assert.ifError(run.error);
  return { status: run.status, output: run.stdout + run.stderr };
}

/** @param {string} root @param {Record<string, string>} files */
function holds(root, files) {
  for (const [path, text] of Object.entries(files)) assert.equal(readFileSync(join(root, path), 'utf8'), text, path);
}

for (const name of /** @type {const} */ (['a.js', 'a.css'])) {
  test(`\`make fmt\` fails on an unformatted ${name} and leaves it as it is`, { skip }, () => {
    // The other file is formatted, so this one alone fails the check.
    const files = { ...formatted, [name]: unformatted[name] };
    const root = tree(files);
    const { status, output } = make(root, 'fmt');
    assert.notEqual(status, 0, output);
    assert.ok(output.includes(`[warn] ${name}\n`), output);
    assert.match(output, /^prettier: make format writes these files$/m);
    holds(root, files);
  });
}

test('without Prettier `make fmt` and `make format` say so and fail', { skip }, () => {
  const root = tree(unformatted, { tool: false });
  for (const target of ['fmt', 'format']) {
    const { status, output } = make(root, target);
    assert.notEqual(status, 0, output);
    assert.match(output, new RegExp(`^make ${target}: Prettier is not installed: run make devtools$`, 'm'));
  }
  holds(root, unformatted);
});

test('`make format` writes both files and `make fmt` then passes', { skip }, () => {
  const root = tree(unformatted);
  const written = make(root, 'format');
  assert.equal(written.status, 0, written.output);
  holds(root, formatted);
  const checked = make(root, 'fmt');
  assert.equal(checked.status, 0, checked.output);
  assert.match(checked.output, /^prettier: clean$/m);
});
