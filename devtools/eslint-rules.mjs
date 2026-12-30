// The rules of our own that devtools/eslint.config.mjs adds to ESLint's.
import { builtinRules } from 'eslint/use-at-your-own-risk';

/** @typedef {import('eslint').Rule.RuleModule} Rule */
/** @typedef {import('estree').Node & { parent?: any }} Node */

const lines = /** @type {Rule} */ (builtinRules.get('max-lines-per-function'));

/** @param {Node} node @returns {boolean} whether the function is called where it stands */
const calledWhereItStands = (node) => node.parent?.type === 'CallExpression' && node.parent.callee === node;

/**
 * @param {Node} node
 * @param {import('estree').Program} program
 * @returns {boolean} whether the function is called where it stands and that call is the whole script,
 * but for `'use strict'` and its like
 */
function wholeScript(node, program) {
  const body = program.body.filter((statement) => !('directive' in statement));
  return body.length === 1 && body[0] === node.parent?.parent && calledWhereItStands(node);
}

// ESLint's max-lines-per-function takes all the functions called where they
// stand or none. It runs with "none", so this one reports the long ones of
// that kind, and only those. With `wrapper: 'module'` the one function around a
// whole script is its module scope and is left out: the script's own, in a
// classic script, or the one added to read a scenario of the app's driver.
/** @type {Rule} */
const maxLinesIIFE = {
  meta: {
    type: 'suggestion',
    messages: lines.meta?.messages,
    schema: [
      {
        type: 'object',
        properties: {
          max: { type: 'integer' },
          skipComments: { type: 'boolean' },
          skipBlankLines: { type: 'boolean' },
          wrapper: { enum: ['module'] },
        },
        additionalProperties: false,
      },
    ],
  },
  /** Runs the core rule, keeping what it reports of this kind. */
  create(context) {
    const { wrapper, ...limits } = context.options[0];
    /** @param {any} problem */
    const report = (problem) => {
      if (!calledWhereItStands(problem.node)) return;
      if (wrapper === 'module' && wholeScript(problem.node, context.sourceCode.ast)) return;
      context.report(problem);
    };
    return lines.create(Object.create(context, { options: { value: [{ ...limits, IIFEs: true }] }, report: { value: report } }));
  },
};

const globalObjects = ['window', 'globalThis', 'self'];
const functions = ['FunctionExpression', 'ArrowFunctionExpression', 'FunctionDeclaration'];

/** @param {import('eslint').SourceCode} source @param {any} name an identifier @returns {any} its variable */
function variableOf(source, name) {
  for (let scope = /** @type {any} */ (source.getScope(name)); scope; scope = scope.upper) {
    const variable = scope.set.get(name.name);
    if (variable) return variable;
  }
  return undefined;
}

/** @param {any} value @returns {boolean} whether it is the global object, however the script picks it */
function isGlobalObject(value) {
  if (value?.type === 'ThisExpression') return true;
  if (value?.type === 'Identifier') return globalObjects.includes(value.name);
  return [value?.consequent, value?.alternate, value?.left, value?.right].some((side) => side && isGlobalObject(side));
}

/** @param {any} def a parameter @returns {boolean} whether the function is called where it stands with the global object for it */
function takesGlobal(def) {
  if (!calledWhereItStands(def.node)) return false;
  return isGlobalObject(def.node.parent.arguments[def.node.params.indexOf(def.name)]);
}

/**
 * Whether a property of `object` is a name other scripts read: of the global
 * object, of a parameter a wrapper takes it as, or of a variable that is such
 * a name (`var P = root.Parts`) or is set together with one
 * (`var P = (root.Parts = ...)`).
 * @param {import('eslint').SourceCode} source
 * @param {any} object
 * @param {Set<any>} [seen] the variables already looked into
 * @returns {boolean}
 */
function shared(source, object, seen = new Set()) {
  if (object.type === 'MemberExpression') return shared(source, object.object, seen);
  if (object.type !== 'Identifier') return false;
  const def = variableOf(source, object)?.defs[0];
  if (!def) return globalObjects.includes(object.name);
  if (def.type === 'Parameter') return takesGlobal(def);
  // `var a = a.b` leads back to itself.
  if (seen.has(def.node)) return false;
  seen.add(def.node);
  return sharedValue(source, def.node, seen);
}

/**
 * @param {import('eslint').SourceCode} source
 * @param {any} declarator of a variable
 * @param {Set<any>} seen
 * @returns {boolean} whether the variable is given a shared name
 */
function sharedValue(source, { id, init }, seen) {
  if (init?.type === 'MemberExpression') return id.type === 'Identifier' && shared(source, init, seen);
  return init?.type === 'AssignmentExpression' && init.left.type === 'MemberExpression' && shared(source, init.left.object, seen);
}

/**
 * @param {import('eslint').SourceCode} source
 * @param {any} value
 * @returns {boolean} whether it is a name of a shared object, said here or by a variable (`var wear = P.wear`)
 */
function passedOn(source, value) {
  if (value.type === 'MemberExpression') return shared(source, value);
  if (value.type !== 'Identifier') return false;
  const def = variableOf(source, value)?.defs[0];
  return def?.type === 'Variable' && def.node.init?.type === 'MemberExpression' && shared(source, def.node.init);
}

/**
 * The functions a value hands out, each with the node its doc comment stands on.
 * @param {import('eslint').SourceCode} source
 * @param {any} value
 * @param {any} place
 * @param {Set<any>} seen the values already looked into
 * @returns {{ place: any, value: any }[]}
 */
function handedOut(source, value, place, seen = new Set()) {
  if (!value || seen.has(value)) return [];
  seen.add(value);
  /** @param {any} next @param {any} [at] */
  const into = (next, at = place) => handedOut(source, next, at, seen);
  if (functions.includes(value.type)) return [{ place, value }];
  if (value.type === 'ObjectExpression')
    return value.properties.flatMap((/** @type {any} */ p) => {
      if (p.type !== 'Property' || p.kind === 'set') return [];
      // What another file made (`wear: P.wear`) is documented where it is handed out.
      return passedOn(source, p.value) ? [{ place: p, value: p.value }] : into(p.value, p);
    });
  if (value.type === 'Identifier') return declared(source, value).flatMap((d) => into(d.value, d.place));
  if (value.type === 'CallExpression' && source.getText(value.callee) === 'Object.assign') {
    return value.arguments.flatMap((/** @type {any} */ a) => into(a));
  }
  return [value.left, value.right, value.consequent, value.alternate].flatMap((side) => into(side));
}

/**
 * @param {import('eslint').SourceCode} source
 * @param {any} name an identifier
 * @returns {{ place: any, value: any }[]} what it names, when this file declares it
 */
function declared(source, name) {
  const def = variableOf(source, name)?.defs[0];
  if (def?.type === 'FunctionName') return [{ place: exported(def.node), value: def.node }];
  return def?.type === 'Variable' ? [{ place: exported(def.parent), value: def.node.init }] : [];
}

/** @param {any} declaration @returns {any} what its doc comment stands on: the `export` in front, if it has one */
const exported = (declaration) => (declaration.parent?.type.startsWith('Export') ? declaration.parent : declaration);

/** @param {any} node @returns {any} the statement or declaration `node` is part of */
const statementOf = (node) => (/(Statement|Declaration)$/.test(node.type) ? node : statementOf(node.parent));

/**
 * @param {import('eslint').SourceCode} source
 * @param {any} node
 * @returns {'missing' | 'bare' | undefined} what the doc comment above `node` lacks
 */
function lacking(source, node) {
  const comment = source.getCommentsBefore(node).findLast((c) => c.type === 'Block');
  if (!comment?.value.startsWith('*')) return 'missing';
  // The description is what stands above the first tag.
  const words = comment.value.split('\n').map((line) => line.replace(/^\s*\*+/, '').trim());
  const tag = words.findIndex((line) => line.startsWith('@'));
  return words.slice(0, tag < 0 ? words.length : tag).some(Boolean) ? undefined : 'bare';
}

/** @param {any} place where a doc comment stands @returns {any} the name of what it documents, when that has one */
function nameOf(place) {
  const declared = place.declaration ?? place;
  return place.key ?? declared.id ?? declared.declarations?.[0].id;
}

// jsdoc/require-jsdoc knows the exports of a module. This one is for what a
// script hands out by assigning it: `root.X = {...}`, `window.X = ...`,
// `Object.assign(P, {...})`; its getters too, and what it passes on from
// another file. Whether that is a function cannot be seen there: it needs its
// comment either way.
/** @type {Rule} */
const exportDoc = {
  meta: {
    type: 'suggestion',
    messages: {
      missing: 'Missing JSDoc comment on the exported `{{name}}`.',
      bare: 'The JSDoc comment on the exported `{{name}}` has no description.',
    },
    schema: [],
  },
  /** Looks into every assignment to a shared name and into what is assigned onto a shared object. */
  create(context) {
    const source = context.sourceCode;
    const reported = new Set();
    /** @param {any} value @param {any} node where it is handed out @param {any} name of what has none itself */
    const look = (value, node, name) => {
      for (const { place } of handedOut(source, value, statementOf(node))) {
        const problem = lacking(source, place);
        if (!problem || reported.has(place)) continue;
        reported.add(place);
        context.report({ node: place, messageId: problem, data: { name: source.getText(nameOf(place) ?? name) } });
      }
    };
    return {
      /** @param {any} node */
      AssignmentExpression(node) {
        if (node.left.type === 'MemberExpression' && shared(source, node.left.object)) look(node.right, node, node.left.property);
      },
      /** `Object.assign(P, {...})` as a statement: what it is given goes onto the shared object. @param {any} node */
      CallExpression(node) {
        const [to, ...from] = node.arguments;
        if (!to || source.getText(node.callee) !== 'Object.assign' || !shared(source, to)) return;
        for (const value of from) look(value, node, to);
      },
    };
  },
};

/** The plugin the configuration names `argus`. */
export default { rules: { 'export-doc': exportDoc, 'max-lines-iife': maxLinesIIFE } };
