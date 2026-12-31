// A minimal synthetic theme pack for browser checks that exercise the Slimes
// look (hasSlimes: true) without relying on built-in slime art. Written into a
// temporary folder of the check and removed with it on exit.

import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const BADGE_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"><circle cx="60" cy="24" r="12" fill="#e3b341"/></svg>';

const THEME = {
  format: 'agent-monitor-theme/1',
  name: 'Synth',
  items: {
    badge: { label: 'Badge', kind: 'worn', parts: [{ drawing: 'items/badge.svg' }] },
  },
  looks: {
    roles: [{ words: ['builder', 'worker'], item: 'badge' }],
    markers: [],
  },
  logo: { item: 'badge' },
};

/**
 * Writes a minimal synthetic theme pack (one geometric placeholder SVG and its
 * theme.json) into dir so the server reports hasSlimes: true.
 * @param {string} dir
 * @returns {string} dir
 */
export function writeSynthPack(dir) {
  mkdirSync(path.join(dir, 'items'), { recursive: true });
  writeFileSync(path.join(dir, 'items', 'badge.svg'), BADGE_SVG);
  writeFileSync(path.join(dir, 'theme.json'), JSON.stringify(THEME, null, 2));
  return dir;
}
