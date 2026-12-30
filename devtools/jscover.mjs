// Joins what V8 counted into the lines of the pages' scripts the tests run.
//
//   node devtools/jscover.mjs [--min PERCENT] [--missed] [--root DIR] DIR...
//   node devtools/jscover.mjs --stamp [--root DIR] DIR...
//
// Every *.json below each DIR is read: the takes of the browser checks
// (test/browser/lib/jscover.mjs) and the files of NODE_V8_COVERAGE. A take
// whose text is not the file's as it is now (of another commit, say) fails the
// run, unless the check that made it says that it edits that script. Node
// writes no hash of what it ran: --stamp, right after its run, writes the hash
// of each script's file into its takes. One without is judged by length only.
//
// Counted: the *.js that the program embeds (web/web.go) without web/vendor
// (web/dev is not embedded), and the shipped scripts outside web/ that the
// browser checks run (OUTSIDE). A file nothing loaded counts with none of its
// lines.
// A line counts when it holds code: not blank, not a comment, more than
// brackets, commas and words such as "else". It is run when any of that code
// ran; "partly" counts the run lines that hold code which did not.
//
//   --min     fail when the share of all lines run is under PERCENT
//   --missed  after the table, the lines not run of each file
//
// Own code and no package: c8 and v8-to-istanbul are made for files that Node
// loaded from disk and count every line of them, comments and blank ones too,
// which raises the figure; the addresses of served pages and the takes of many
// page loads would still need code of our own. What is needed is all here.

import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/**
 * Lists the scripts web/web.go embeds, but for those of other people.
 * @param {string} root the repository
 * @returns {string[]} from web/, sorted
 */
export function shippedFiles(root) {
  const web = path.join(root, 'web');
  const entries = [...readFileSync(path.join(web, 'web.go'), 'utf8').matchAll(/^\/\/go:embed[ \t]+(.+)$/gm)].flatMap((m) =>
    m[1].trim().split(/\s+/),
  );
  if (!entries.length) throw new Error('web/web.go has no go:embed line');
  // An entry that is not the plain name of a file or folder (a pattern, all:,
  // a quoted name) would leave scripts out without a word: fail instead.
  const lost = entries.filter((e) => /[*?[\]"`:]/.test(e) || !existsSync(path.join(web, e)));
  if (lost.length) throw new Error('web/web.go embeds what is not resolved here: ' + lost.join(' '));
  const files = entries
    .filter((e) => e !== 'vendor')
    .flatMap((e) =>
      statSync(path.join(web, e)).isDirectory()
        ? readdirSync(path.join(web, e), { recursive: true, encoding: 'utf8' }).map((f) => path.posix.join(e, f.split(path.sep).join('/')))
        : [e],
    )
    .filter((f) => f.endsWith('.js'));
  if (!files.length) throw new Error('web/web.go embeds no script');
  return [...new Set(files)].sort();
}

// Shipped outside web/ and run in the checks' browser: the script of the
// sandboxed diagram frame (prrender.mjs) and the app window's keys, whose text
// bar.mjs runs. Neither has an address of its own, so a take's script is known
// by its hash. test/browser/README.md says what else is left out.
export const OUTSIDE = ['internal/prdrafts/frame/mermaid-frame.js', 'app/internal/page/shell/keys.js'];

/**
 * Hashes a script's text as V8's takes name it.
 * @type {(text: string) => string}
 */
export const sha256 = (text) => createHash('sha256').update(text).digest('hex');

const TOKEN = /\s+|\/\/[^\n]*|\/\*[\s\S]*?\*\/|'(?:\\[\s\S]|[^'\\\n])*'|"(?:\\[\s\S]|[^"\\\n])*"|[A-Za-z_$][\w$]*|\d[\w.]*|[\s\S]/y;
const TEMPLATE = /(?:\\[\s\S]|\$(?!\{)|[^`\\$])*(?:`|\$\{)?/y;
const REGEXP = /\/(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\[\n*])(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\[\n])*\/[a-z]*/y;
const NO_STATEMENT = new Set(['{', '}', '(', ')', '[', ']', ';', ',', 'else', 'try', 'finally', 'do', 'export', 'default', 'async']);
const BEFORE_REGEXP = /^(?:[-(,=:[!&|?{};+*%<>^~/]|return|typeof|case|in|of|delete|void|throw|new|else|do|yield|await|)$/;

/**
 * What a sticky expression matches at `at`.
 * @param {RegExp} re
 * @param {string} src
 * @param {number} at
 */
function matchAt(re, src, at) {
  re.lastIndex = at;
  return re.exec(src)?.[0];
}

/**
 * The token at `at`: a regular expression where one may stand, else TOKEN's.
 * @param {string} src
 * @param {number} at
 * @param {string} prev the token before
 */
function tokenAt(src, at, prev) {
  const regexp = src[at] === '/' && BEFORE_REGEXP.test(prev) ? matchAt(REGEXP, src, at) : undefined;
  return regexp ?? /** @type {string} */ (matchAt(TOKEN, src, at));
}

/** 1 at each character of src that is part of a statement. */
export function codeMask(src) {
  const mask = new Uint8Array(src.length);
  const braces = []; // for each open "{", whether it is the "${" of a template
  let prev = '';
  for (let i = 0; i < src.length;) {
    let text = tokenAt(src, i, prev);
    if (text === '`' || (text === '}' && braces.pop())) {
      text += matchAt(TEMPLATE, src, i + 1);
      if (text.endsWith('${')) braces.push(true);
      mask.fill(1, i, i + text.length);
      prev = text.endsWith('${') ? '{' : 'a';
    } else if (!/^(\s|\/[/*])/.test(text)) {
      if (text === '{') braces.push(false);
      if (!NO_STATEMENT.has(text)) mask.fill(1, i, i + text.length);
      prev = text;
    }
    i += text.length;
  }
  return mask;
}

/** Which shipped file a script of V8's is, if it is one. */
function fileOf(url, web, files) {
  if (!/^(file|https?):/.test(url)) return '';
  const u = new URL(url);
  const name =
    u.protocol === 'file:' ? path.relative(web, fileURLToPath(u)).split(path.sep).join('/') : decodeURIComponent(u.pathname.slice(1));
  return files.has(name) ? name : '';
}

/** The takes below a folder. */
const takesIn = (dir) =>
  readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith('.json'))
    .map((f) => path.join(dir, f));

/**
 * Writes into Node's takes below the folders the hash of each shipped script's
 * file: right after the run that is the text that ran. A hash there stays.
 */
export function stamp(root, dirs) {
  const web = path.resolve(root, 'web');
  const hashes = new Map(shippedFiles(root).map((name) => [name, sha256(readFileSync(path.join(web, name), 'utf8'))]));
  for (const take of dirs.flatMap(takesIn)) {
    const data = JSON.parse(readFileSync(take, 'utf8'));
    for (const s of data.result) {
      if (s.url.startsWith('file:')) s.hash ??= hashes.get(fileOf(s.url, web, hashes));
    }
    writeFileSync(take, JSON.stringify(data));
  }
}

/**
 * The text of each shipped file and of those outside web/, with nothing run
 * yet; the latter are also found by their hash.
 * @param {string} root
 * @param {string} web
 */
function sources(root, web) {
  const load = (name, at) => {
    const src = readFileSync(at, 'utf8');
    return { name, src, hash: sha256(src), ran: new Uint8Array(src.length) };
  };
  const files = new Map(shippedFiles(root).map((name) => [name, load(name, path.join(web, name))]));
  const byHash = new Map(
    OUTSIDE.map((name) => {
      const file = load(name, path.resolve(root, name));
      files.set(name, file);
      return [file.hash, file];
    }),
  );
  return { files, byHash };
}

// A take names the text that ran by its hash. A file of Node's that was not
// stamped has none; there the lengths must agree.
function otherText(s, file, ranges) {
  if (s.hash || !s.url.startsWith('file:')) return s.hash !== file.hash;
  return (
    ranges.some((r) => r.endOffset > file.src.length) ||
    s.functions.some((f) => !f.functionName && f.ranges[0].startOffset === 0 && f.ranges[0].endOffset !== file.src.length)
  );
}

function addTake(script, s, edited) {
  const { file } = script;
  const ranges = s.functions.flatMap((f) => f.ranges);
  script.other ||= otherText(s, file, ranges);
  script.edited ||= edited.includes(file.name);
  // Outer ranges first, so that the innermost has the last word; then what
  // ran in any take stays run.
  const now = new Uint8Array(file.src.length);
  for (const r of ranges.sort((a, b) => a.startOffset - b.startOffset || b.endOffset - a.endOffset))
    now.fill(r.count ? 1 : 0, r.startOffset, r.endOffset);
  now.forEach((v, i) => {
    script.ran[i] |= v;
  });
}

// One take file into the scripts, one of each process: what ran of it, unless
// its text is another.
function readTake(take, web, { files, byHash }, scripts) {
  const { result, edited = [] } = JSON.parse(readFileSync(take, 'utf8'));
  for (const s of result) {
    const file = byHash.get(s.hash) ?? files.get(fileOf(s.url, web, files));
    if (!file) continue;
    const key = `${take.replace(/-\d+\.json$/, '')} ${s.scriptId} ${s.url} ${file.name}`;
    let script = scripts.get(key);
    if (!script) scripts.set(key, (script = { file, take, ran: new Uint8Array(file.src.length), other: false, edited: false }));
    addTake(script, s, edited);
  }
}

// Puts what each script ran into its file. Those of another text are left out:
// the edited ones are counted, the others named as stale.
function settle(scripts) {
  let other = 0;
  /** @type {Map<string, string>} a file -> the first take of another text of it */
  const stale = new Map();
  for (const s of scripts) {
    if (s.other && s.edited) other++;
    else if (s.other) stale.get(s.file.name) ?? stale.set(s.file.name, s.take);
    else
      s.ran.forEach((v, i) => {
        s.file.ran[i] |= v;
      });
  }
  return { other, stale };
}

// The lines of one file that hold code, and how many of them ran.
function lineFigures({ name, src, ran }) {
  const mask = codeMask(src);
  const out = { name, lines: 0, run: 0, partly: 0, missed: /** @type {number[]} */ ([]) };
  let at = 0;
  src.split('\n').forEach((line, n) => {
    let yes = 0,
      no = 0;
    for (let i = at; i < at + line.length; i++) if (mask[i]) ran[i] ? yes++ : no++;
    at += line.length + 1;
    if (!yes && !no) return;
    out.lines++;
    if (!yes) out.missed.push(n + 1);
    else {
      out.run++;
      if (no) out.partly++;
    }
  });
  return out;
}

/** Each shipped file of root with its lines, joined from the folders. */
export function join(root, dirs) {
  const web = path.resolve(root, 'web');
  const known = sources(root, web);
  const scripts = new Map();
  const takes = dirs.flatMap(takesIn);
  if (!takes.length) throw new Error('no coverage files in ' + dirs.join(', '));
  for (const take of takes) readTake(take, web, known, scripts);
  const { other, stale } = settle(scripts.values());
  return { files: [...known.files.values()].map(lineFigures), other, stale };
}

const share = (run, lines) => (lines ? (100 * run) / lines : 100);
// Cut, not rounded: 89.96 must not read as 90.0.
const percent = (run, lines) => (Math.floor(share(run, lines) * 10) / 10).toFixed(1);

/**
 * Sets the figures of the files into a Markdown table with their total.
 * @param {{ name: string, lines: number, run: number, partly: number }[]} files
 * @returns {{ total: { name: string, lines: number, run: number, partly: number }, text: string }}
 */
export function table(files) {
  const total = { name: 'total', lines: 0, run: 0, partly: 0 };
  for (const f of files) for (const k of ['lines', 'run', 'partly']) total[k] += f[k];
  const rows = [...files, total].map(
    (f) => `| ${f.name} | ${f.lines} | ${f.run} | ${f.lines - f.run} | ${percent(f.run, f.lines)} | ${f.partly} |`,
  );
  return { total, text: ['| file | lines | run | not run | % | partly |', '|---|---:|---:|---:|---:|---:|', ...rows].join('\n') };
}

/**
 * Writes line numbers as ranges: 3, 4, 5, 9 as "3-5 9".
 * @type {(lines: number[]) => string}
 */
export const spans = (lines) =>
  lines
    .reduce((out, n, i) => {
      if (i && n === lines[i - 1] + 1) out[out.length - 1][1] = n;
      else out.push([n, n]);
      return out;
    }, /** @type {number[][]} */ ([]))
    .map(([a, b]) => (a === b ? `${a}` : `${a}-${b}`))
    .join(' ');

// What the command line asks for.
function parse(args) {
  const asked = {
    min: 0,
    missed: false,
    stamping: false,
    root: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'),
    dirs: /** @type {string[]} */ ([]),
  };
  for (let i = 0; i < args.length; i++) {
    // Number('') is 0, which every figure passes: an empty value is no number.
    if (args[i] === '--min') asked.min = Number(args[++i] || NaN);
    else if (args[i] === '--root') asked.root = args[++i];
    else if (args[i] === '--missed') asked.missed = true;
    else if (args[i] === '--stamp') asked.stamping = true;
    else asked.dirs.push(args[i]);
  }
  if (!asked.dirs.length || !Number.isFinite(asked.min))
    throw new Error('usage: jscover.mjs [--min PERCENT] [--missed] [--stamp] [--root DIR] DIR...');
  return asked;
}

// What follows the table: the lines not run, and what was left out.
function notes(files, other, missed) {
  if (missed) for (const f of files) if (f.missed.length) console.log(`\n${f.name}: ${spans(f.missed)}`);
  if (other) console.log(`\n${other} scripts left out: their text is not the file's (a copy a check edited)`);
}

function main(args) {
  const { min, missed, stamping, root, dirs } = parse(args);
  if (stamping) {
    stamp(root, dirs);
    return 0;
  }
  const { files, other, stale } = join(root, dirs);
  const { total, text } = table(files);
  if (!total.lines) throw new Error('the scripts have no line of code to count');
  console.log(text);
  notes(files, other, missed);
  console.log(`\njavascript coverage: ${percent(total.run, total.lines)} % of lines, at least ${min} % wanted`);
  for (const [name, take] of stale) console.log(`FAIL  ${name}: a take of another text, not counted (${take})`);
  return stale.size || share(total.run, total.lines) < min ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (err) {
    console.error('jscover: ' + err.message);
    process.exitCode = 2;
  }
}
