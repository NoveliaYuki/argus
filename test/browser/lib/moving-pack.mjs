// An invented theme pack for the clicks on what a slime has: things on the
// move and things that reach far from the body, which the built-in packs
// have less of. Written into the check's own folder and served as any pack
// folder is.

import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const svg = (inner) => '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120">' + inner + '</svg>';
const line = 'stroke="#2a2d3a" stroke-width="1.6"';

const FILES = {
  // A ball going round the whole slime, on a thin path.
  'items/path.svg': svg('<ellipse cx="60" cy="66" rx="62" ry="22" fill="none" stroke="#8b93b5" stroke-width="1"/>'),
  'items/ball.svg': svg(`<circle r="6" fill="#8fd8ff" ${line}/><circle cx="-2" cy="-2" r="1.6" fill="#ffffff"/>`),
  // A flying thing that wanders widely up and beside the head.
  'items/flyer.svg': svg(
    `<g><path d="M110,28 C100,14 92,22 104,32 C94,38 102,46 112,34 C122,46 130,38 120,32 C132,22 122,14 112,28 Z" fill="#f6a560" ${line}/><circle cx="112" cy="30" r="3" fill="#2a2d3a"/></g>`,
  ),
  // A wide thin ring about the middle.
  'items/ring.svg': svg('<ellipse cx="60" cy="72" rx="74" ry="16" fill="none" stroke="#f6c933" stroke-width="2"/>'),
  // A tall ornament, far above the box.
  'items/spire.svg': svg(
    `<path d="M56,34 L58,-14 L60,-30 L62,-14 L64,34 Z" fill="#c4a7e7" ${line}/><circle cx="60" cy="-34" r="4" fill="#f6c933" ${line}/>`,
  ),
};

const THEME = {
  format: 'agent-monitor-theme/1',
  name: 'Moving',
  extends: 'default',
  items: {
    orbiter: {
      label: 'Orbiting ball',
      kind: 'companion',
      spring: { anchor: [60, 66], frequency: 1.4, damping: 0.5 },
      parts: [
        { drawing: 'items/path.svg' },
        { orbit: { cx: 60, cy: 66, r: 62, squash: 0.35, turn: 0, max: 1, dot: 'items/ball.svg', sample: ['#8fd8ff'] } },
      ],
    },
    flyer: {
      label: 'Flying thing',
      kind: 'independent',
      parts: [{ drawing: 'items/flyer.svg' }],
      float: {
        period: 2.4,
        path: [
          { at: 0.33, x: -14, y: -16 },
          { at: 0.66, x: 12, y: 10 },
        ],
      },
    },
    dart: {
      label: 'Fast thing',
      kind: 'independent',
      parts: [{ drawing: 'items/flyer.svg' }],
      float: {
        period: 0.8,
        path: [
          { at: 0.33, x: -30, y: -12 },
          { at: 0.66, x: 16, y: 14 },
        ],
      },
    },
    ring: { label: 'Wide ring', kind: 'worn', parts: [{ drawing: 'items/ring.svg' }] },
    spire: { label: 'Tall ornament', kind: 'worn', parts: [{ drawing: 'items/spire.svg' }] },
  },
};

/**
 * Writes the pack, its theme.json and drawings, into a folder.
 * @param {string} dir
 * @returns {string} dir
 */
export function writeMovingPack(dir) {
  mkdirSync(path.join(dir, 'items'), { recursive: true });
  for (const [name, text] of Object.entries(FILES)) writeFileSync(path.join(dir, name), text);
  writeFileSync(path.join(dir, 'theme.json'), JSON.stringify(THEME, null, 2));
  return dir;
}
