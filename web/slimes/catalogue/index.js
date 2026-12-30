// The slimes catalogue: every slime design and animation of the engine and of
// the theme pack in use, side by side and live, on one page. It is not in the
// rail; open it at #/slimes-catalogue. It exists so that nothing of the
// slimes is lost when the Slimes view changes: whatever the engine can draw
// is drawn here, from the same code. The page shows and does not explain;
// web/slimes/README.md says what is where.

import { el } from '../../app/util.js';
import { isProfessional } from '../../app/look.js';

const KINDS = [
  ['worn', 'Worn'],
  ['held', 'Held'],
  ['ground', 'On the floor'],
  ['companion', 'Companions'],
  ['independent', 'Independent'],
];
const COMBOS = [
  ['mushroom', 'pinwheel'],
  ['cloud', 'bell'],
  ['lantern', 'pinwheel'],
];

/** What the blocks of the page are made with: the engine and every slime made so far. */
/** @typedef {{ Mascots: Mascots, slimes: HTMLElement[] }} Catalogue */

// One live slime with its caption.
function tile(
  /** @type {Catalogue} */ cat,
  /** @type {string} */ item,
  /** @type {string} */ mood,
  /** @type {number} */ size,
  /** @type {string} */ caption,
  note = '',
  create = {},
) {
  const m = cat.Mascots.create(
    Object.assign({ item, mood, size, seed: 'cat-' + item + '-' + mood + '-' + caption, label: caption + ' slime' }, create),
  );
  cat.slimes.push(m);
  const slot = el('div.cat-slot', null, m);
  slot.style.setProperty('--cat-size', size + 'px');
  return el('figure.cat-tile', null, slot, el('figcaption', null, el('b', { text: caption }), note ? el('span', { text: note }) : null));
}

function block(/** @type {string} */ title, ...tiles) {
  return el('section.cat-block', null, el('h2', { text: title }), el('div.cat-grid', null, ...tiles.flat().filter(Boolean)));
}

// The pack's name and the button that makes every slime jump.
function intro(/** @type {Catalogue} */ cat, /** @type {number} */ count) {
  const info = cat.Mascots.theme();
  const jump = el('button.cat-btn', { type: 'button', text: 'Jump all' });
  jump.addEventListener('click', () => cat.slimes.forEach((m) => cat.Mascots.celebrate(m)));
  return [
    el('p.cat-intro', { text: 'Pack: ' + (info ? info.name : 'not loaded') + ' · ' + count + ' items' }),
    el('div.cat-actions', null, jump),
  ];
}

// The moods, in both bodies.
function moodBlock(/** @type {Catalogue} */ cat) {
  return block(
    'Moods',
    cat.Mascots.moods.map((m) => tile(cat, 'none', m, 88, m)),
    tile(cat, 'none', 'calm', 88, 'flat body', '', { shape: 'flat' }),
  );
}

// The items, a block for each kind the pack has.
function kindBlocks(/** @type {Catalogue} */ cat, items) {
  const blocks = [];
  for (const [kind, label] of KINDS) {
    const of = items.filter((i) => i.kind === kind);
    if (!of.length) continue;
    blocks.push(
      block(
        label + ' (items)',
        of.map((i) => tile(cat, i.name, 'awake', 96, i.label || i.name)),
      ),
    );
  }
  return blocks;
}

// The looks of several items together, those whose items the pack has.
function comboBlocks(/** @type {Catalogue} */ cat, items) {
  const have = new Set(items.map((i) => i.name));
  const combos = COMBOS.filter((c) => c.every((x) => have.has(x)));
  if (!combos.length) return [];
  return [
    block(
      'Looks: items together',
      combos.map((c) => tile(cat, c.join('+'), 'working', 96, c.join(' + '))),
    ),
  ];
}

// One item asleep and working.
function restBlocks(/** @type {Catalogue} */ cat, items) {
  if (!items.length) return [];
  return [
    block(
      'The same item asleep and working',
      ['sleeping', 'working'].map((m) => tile(cat, items[0].name, m, 96, items[0].label || items[0].name, m)),
    ),
  ];
}

// Small slimes, as the workers of the Agents page are.
function smallBlock(/** @type {Catalogue} */ cat) {
  return block(
    'Small slimes',
    ['working', 'waiting', 'sleeping', 'happy'].map((m) => tile(cat, 'none', m, 54, 'worker', m)),
  );
}

// The logo in each outfit the pack has; dress() puts them on.
function outfitBlocks(/** @type {Catalogue} */ cat) {
  const O = window.MascotOutfits;
  const outfits = O && O.available ? O.available() : [];
  if (!outfits.length) return [];
  const tiles = outfits.map((o) => {
    const t = tile(cat, cat.Mascots.logoItem(), 'calm', 96, o, '', { shape: 'flat', jump: 'logo' });
    t.dataset.outfit = o;
    return t;
  });
  return [block("The logo's outfits", tiles)];
}

function build(/** @type {Catalogue} */ cat, /** @type {HTMLElement} */ page) {
  const items = cat.Mascots.items().filter((i) => i.name !== 'none');
  page.append(...intro(cat, items.length));
  page.append(moodBlock(cat));
  page.append(...kindBlocks(cat, items));
  page.append(...comboBlocks(cat, items));
  page.append(...restBlocks(cat, items));
  page.append(smallBlock(cat));
  page.append(...outfitBlocks(cat));
}

function dress(/** @type {HTMLElement} */ page) {
  const O = window.MascotOutfits;
  if (!O) return;
  for (const t of page.querySelectorAll('.cat-tile[data-outfit]')) {
    const m = t.querySelector('.mascot');
    if (!m || O.attached(m)) continue;
    try {
      O.attach(m, { tips: 'data' });
      O.wear(m, /** @type {string} */ (/** @type {HTMLElement} */ (t).dataset.outfit), { animate: false });
    } catch (err) {
      console.error(err);
    }
  }
}

// Takes every slime of the page out of it.
function clear(/** @type {Mascots} */ Mascots, /** @type {HTMLElement[]} */ slimes, /** @type {HTMLElement} */ page) {
  for (const m of slimes) {
    if (window.MascotOutfits && window.MascotOutfits.attached(m)) window.MascotOutfits.detach(m);
    Mascots.destroy(m);
  }
  page.textContent = '';
  slimes.length = 0;
}

/**
 * The library in `page`: draw() builds it once, clear() takes every slime out.
 * The page it stands in is app/slimes-library.js's.
 */
export function createLibrary(ctx, /** @type {HTMLElement} */ page) {
  let built = false;
  const slimes = /** @type {HTMLElement[]} */ ([]);
  return {
    clear() {
      clear(/** @type {Mascots} */ (ctx.app.Mascots), slimes, page);
      built = false;
    },
    draw() {
      if (built) return;
      const Mascots = ctx.app.Mascots; // the engine, there once the look is Slimes
      Mascots.ready.then(() => {
        if (!built && !isProfessional()) {
          built = true;
          build({ Mascots, slimes }, page);
          requestAnimationFrame(() => dress(page));
        }
      });
    },
  };
}
