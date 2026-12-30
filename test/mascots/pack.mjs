// A theme pack folder made into the bundle the program serves at
// /theme/bundle.json (and its stylesheet), for the development tools that
// serve web/ themselves (test/mascots/pixels.mjs) or try an engine before
// a program serves packs (test/mascots/compare.mjs). It follows a built-in
// pack that the folder extends, as the program does, but does NOT check or
// clean anything: only for packs you trust. The program's own loader
// (internal/theme) is the one that validates and cleans.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SVG = /"([a-z0-9@][a-z0-9._/-]*\.svg)"/g;

/**
 * Reads a theme folder into the bundle the pages take, with the theme it extends
 * under it.
 * @param {string} dir
 * @param {string} [prefix] before the drawings' names
 * @returns {{ bundle: any, css: string }}
 */
export function packBundle(dir, prefix = '') {
  const theme = JSON.parse(readFileSync(path.join(dir, 'theme.json'), 'utf8'));
  const own = (x) => JSON.parse(JSON.stringify(x).replace(SVG, (m, f) => JSON.stringify(f.startsWith('@') ? f : prefix + f)));
  const drawings = {};
  for (const m of JSON.stringify(theme).matchAll(SVG)) {
    if (m[1].startsWith('@')) continue;
    const svg = readFileSync(path.join(dir, m[1]), 'utf8');
    drawings[prefix + m[1]] = svg
      .slice(svg.indexOf('>', svg.indexOf('<svg')) + 1, svg.lastIndexOf('</svg>'))
      .replace(/<!--[\s\S]*?-->/g, '');
  }
  let css = theme.stylesheet ? readFileSync(path.join(dir, theme.stylesheet), 'utf8') : '';
  const b = Object.assign({}, own(theme), { id: 'local-' + path.basename(dir), builtin: '', drawings });
  if (theme.extends) {
    const base = packBundle(path.join(repo, 'themes', theme.extends), '@' + theme.extends + '/');
    css = base.css + css;
    const bb = base.bundle,
      bl = bb.logo || {},
      l = b.logo || {};
    b.items = Object.assign({}, bb.items, b.items);
    b.aliases = Object.assign({}, bb.aliases, b.aliases);
    b.looks = Object.assign({}, bb.looks, b.looks);
    b.projectColor = b.projectColor || bb.projectColor;
    b.logo = Object.assign({}, bl, l, { outfits: Object.assign({}, bl.outfits, l.outfits) });
    b.drawings = Object.assign({}, bb.drawings, b.drawings);
  }
  b.stylesheet = !!css;
  return { bundle: b, css };
}
