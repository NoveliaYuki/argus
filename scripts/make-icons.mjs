#!/usr/bin/env node
// Draws the app's home-screen icons from the Professional Argus icon (web/favicon.svg)
// with headless Chrome: web/icons/icon-192.png, icon-512.png,
// icon-maskable-512.png (the mark inside the central 60%, the safe zone of
// a maskable icon) and apple-touch-icon.png (180 px, opaque).
//
//   node scripts/make-icons.mjs [--chrome PATH]
//
// The tile colour is --pro-bg of the dark theme in web/app/tokens.css.
// Needs Node 22+ and Chrome; nothing else, no network.

import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaultChrome } from '../test/browser/lib/harness.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const chrome = process.argv.includes('--chrome') ? process.argv[process.argv.indexOf('--chrome') + 1] : defaultChrome();
const tokens = readFileSync(path.join(root, 'web/app/tokens.css'), 'utf8');
const bg = /** @type {RegExpExecArray} */ (/--pro-bg:\s*(#[0-9a-f]{6})/i.exec(tokens))[1];
const svg = readFileSync(path.join(root, 'web/favicon.svg'), 'utf8');
const out = path.join(root, 'web/icons');
mkdirSync(out, { recursive: true });

// [file, pixels, share of the tile the icon takes]
/** @type {[string, number, number][]} */
const icons = [
  ['icon-192.png', 192, 0.74],
  ['icon-512.png', 512, 0.74],
  ['icon-maskable-512.png', 512, 0.56],
  ['apple-touch-icon.png', 180, 0.7],
];
const tmp = mkdtempSync(path.join(tmpdir(), 'am-icons-'));
try {
  for (const [file, px, share] of icons) {
    const size = Math.round(px * share);
    const html = `<!doctype html><meta charset="utf-8"><style>html,body{margin:0;width:${px}px;height:${px}px;background:${bg};overflow:hidden}
body{display:flex;align-items:center;justify-content:center}svg{width:${size}px;height:${size}px;display:block}</style>${svg}`;
    const page = path.join(tmp, file + '.html');
    writeFileSync(page, html);
    execFileSync(
      chrome,
      [
        '--headless=new',
        '--disable-gpu',
        '--hide-scrollbars',
        '--force-device-scale-factor=1',
        '--no-first-run',
        '--no-default-browser-check',
        `--user-data-dir=${path.join(tmp, 'profile-' + px)}`,
        `--window-size=${px},${px}`,
        `--screenshot=${path.join(out, file)}`,
        'file://' + page,
      ],
      { stdio: 'ignore', timeout: 60000 },
    );
    console.log('wrote web/icons/' + file + ' ' + px + 'x' + px);
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
