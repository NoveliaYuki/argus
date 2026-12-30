// ESLint's rules for every script of the repository, run from its root by
// `make lint`. What is found today is in eslint-suppressions.json.
import js from '@eslint/js';
import jsdoc from 'eslint-plugin-jsdoc';
import globals from 'globals';
import argus from './eslint-rules.mjs';

/** @type {import('eslint').Linter.RulesRecord} */
const recommended = {
  ...js.configs.recommended.rules,
  complexity: ['error', { max: 10 }],
};

// An export has a doc comment, and the comment says what it is: a block of
// types alone is not one.
const kinds = ['ArrowFunctionExpression', 'ClassDeclaration', 'FunctionDeclaration', 'FunctionExpression', 'MethodDefinition'];

/** @type {import('eslint').Linter.RulesRecord} */
const documented = {
  'jsdoc/require-jsdoc': ['error', { publicOnly: true, require: Object.fromEntries(kinds.map((kind) => [kind, true])) }],
  'jsdoc/require-description': ['error', { publicOnly: true, contexts: kinds }],
};

const length = { max: 60, skipComments: true, skipBlankLines: true };

/** @type {import('eslint').Linter.RulesRecord} */
const shipped = {
  ...recommended,
  'max-lines-per-function': ['error', length],
  'argus/max-lines-iife': ['error', length],
  'argus/export-doc': 'error',
  ...documented,
};

// The app's driver runs each scenario as the body of an async function
// (app/drive), so it is read as one; the line added above is taken off again.
// That function is the scenario's module scope: it has no length limit and no
// path limit (a path finding on the added line is its own), the functions in it
// have both.
const functionBody = {
  preprocess: (text) => [`(async function () {\n${text}\n})();\n`],
  postprocess: ([messages]) =>
    messages
      .filter((message) => message.ruleId !== 'complexity' || message.line > 1)
      .map((message) => ({
        ...message,
        line: Math.max(1, message.line - 1),
        ...(message.endLine && { endLine: Math.max(1, message.endLine - 1) }),
      })),
};

// Scripts a page loads with a plain <script>, which share their top-level names.
const classic = [
  'web/slimes/engine/**/*.js',
  'web/app/theme-boot.js',
  'web/dev/**/*.js',
  'app/internal/page/shell/**/*.js',
  'internal/prdrafts/frame/**/*.js',
];

/**
 * One block of the configuration: these files, read this way, held to these rules.
 * @param {string[]} files
 * @param {import('eslint').Linter.RulesRecord} rules
 * @param {import('eslint').Linter.LanguageOptions} languageOptions
 * @returns {import('eslint').Linter.Config}
 */
const block = (files, rules, languageOptions) => ({
  files,
  plugins: { jsdoc, argus },
  rules,
  languageOptions,
  linterOptions: { noInlineConfig: true },
});

const blocks = [
  block(['web/**/*.js'], shipped, { sourceType: 'module', globals: globals.browser }),
  // The one function around a whole classic script is its module scope.
  block(
    classic,
    { ...shipped, 'argus/max-lines-iife': ['error', { ...length, wrapper: 'module' }] },
    {
      sourceType: 'script',
      globals: globals.browser,
    },
  ),
  block(['devtools/**/*.mjs', 'scripts/**/*.mjs'], shipped, { sourceType: 'module', globals: globals.node }),
  {
    ...block(
      ['app/drive/scenarios/**/*.js'],
      { ...shipped, 'argus/max-lines-iife': ['error', { ...length, wrapper: 'module' }] },
      {
        sourceType: 'script',
        // What the scenarios call by its bare name in the page (drive.d.ts).
        globals: { ...globals.browser, Mascots: 'readonly', MascotGL: 'readonly', MascotOutfits: 'readonly' },
      },
    ),
    processor: functionBody,
  },
  // Check scripts: the limits of the pages, without the pages' own rule for the words of an export.
  block(
    ['test/**/*.mjs', 'app/internal/page/testdata/*.mjs'],
    { ...recommended, 'max-lines-per-function': ['error', length], 'argus/max-lines-iife': ['error', length], ...documented },
    {
      sourceType: 'module',
      globals: { ...globals.node, ...globals.browser },
    },
  ),
];

export default [
  // Other people's code, kept as it came.
  { ignores: ['web/vendor/', 'internal/prdrafts/thirdparty/', 'build/', 'devtools/node_modules/'] },
  ...blocks,
  // A script none of the blocks above names is held to the limits too.
  {
    ...block(['**/*.{js,mjs,cjs}'], shipped, { globals: { ...globals.browser, ...globals.node } }),
    ignores: blocks.flatMap(({ files }) => /** @type {string[]} */ (files)),
  },
];
