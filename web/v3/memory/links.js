// Memory: which notes the map shows as connected, how strongly, and which of the connections a
// frame draws. Nothing here draws or reads the page.
//
// Strongest first: a note that replaces another, one that names another, two of one task. Notes of
// one topic are no line on the map; the reader's related notes list them.

/** @typedef {'supersedes' | 'mentions' | 'same_task'} Tier */

/** What the map draws at rest, as the switch offers it. */
export const LINK_MODES = [
  { key: 'off', label: 'Off' },
  { key: 'chains', label: 'Chains' },
  { key: 'strong', label: 'Strong' },
];
const RESTING = { off: /** @type {string[]} */ ([]), chains: ['supersedes'], strong: ['supersedes', 'mentions'] };

/** The types a line is drawn for, the strongest first. */
const TIERS = ['supersedes', 'mentions', 'same_task'];

/** How bright a note is that the chosen one, or the one the pointer is on, leaves unlit. */
export const UNLIT = { selected: 0.12, preview: 0.25 };

/**
 * The mode a kept or given value stands for.
 * @param {unknown} v
 * @returns {'off' | 'chains' | 'strong'}
 */
export const linksMode = (v) => (v === 'off' || v === 'strong' ? v : 'chains');

/**
 * The connections the map can draw, the strongest first and one for each two notes.
 * @param {MemEdge[]} edges
 */
export function mapEdges(edges) {
  const seen = new Set();
  return TIERS.flatMap((type) =>
    edges.filter((e) => {
      const pair = e.type === type && JSON.stringify([e.from, e.to].sort());
      if (!pair || seen.has(pair)) return false;
      seen.add(pair);
      return true;
    }),
  );
}

/**
 * Those drawn while nothing is chosen or pointed at.
 * @param {MemEdge[]} links what mapEdges gave
 * @param {string} mode
 */
export const restingEdges = (links, mode) => links.filter((e) => RESTING[linksMode(mode)].includes(e.type));

// The notes that replace `id` (from 'to' to 'from'), or those it replaces, however far.
function chainOf(id, links, near, far) {
  const out = [];
  const seen = new Set([id]);
  let front = [id];
  while (front.length) {
    front = links.filter((e) => e.type === 'supersedes' && front.includes(e[near]) && !seen.has(e[far])).map((e) => e[far]);
    for (const x of front) seen.add(x);
    out.push(...front);
  }
  return out;
}

/**
 * The notes connected with one: its chain of replacements both ways, and those it names, is named
 * by or shares a task with.
 * @param {string} id
 * @param {MemEdge[]} links what mapEdges gave
 * @returns {Set<string>}
 */
export function neighbours(id, links) {
  const near = new Set([...chainOf(id, links, 'to', 'from'), ...chainOf(id, links, 'from', 'to')]);
  for (const e of links) {
    if (e.from === id) near.add(e.to);
    if (e.to === id) near.add(e.from);
  }
  near.delete(id);
  return near;
}

const touches = (e, ids) => ids.includes(e.from) || ids.includes(e.to);

/**
 * The connections shown for the note the pointer is on: its own and its chain's.
 * @param {string} id
 * @param {MemEdge[]} links what mapEdges gave
 */
export function previewEdges(id, links) {
  const chain = new Set([id, ...chainOf(id, links, 'to', 'from'), ...chainOf(id, links, 'from', 'to')]);
  return links.filter((e) => touches(e, [id]) || (e.type === 'supersedes' && chain.has(e.from) && chain.has(e.to)));
}

/**
 * The connections shown with a chosen note: its own, the replacements among the lit notes, and
 * those of the notes the pointer or the keys are on.
 * @param {string} id
 * @param {MemEdge[]} links what mapEdges gave
 * @param {(id: string) => boolean} lit
 * @param {(string | null)[]} at the hovered note and the keys' one
 */
export function selectionEdges(id, links, lit, at) {
  return links.filter((e) =>
    e.type === 'supersedes' ? (lit(e.from) && lit(e.to)) || at.includes(e.from) || at.includes(e.to) : touches(e, [id]),
  );
}

/**
 * The note a line starts at and the one its arrow points to: a replacement is pointed to from the
 * note it replaces.
 * @param {MemEdge} e
 */
export const ends = (e) => (e.type === 'supersedes' ? { tail: e.to, head: e.from } : { tail: e.from, head: e.to });

/**
 * What stands out on the map now: with a chosen note it and its linked ones, else the one the
 * pointer is on and those connected with it (a crowd mark is no one note), else nothing. `dim` is how
 * bright the others are, 0 where nothing stands out.
 * @param {{ selected: string | null, hover: string | null, items: Map<string, { crowd: number, out: boolean }>,
 *   linkedSet: Set<string>, links: MemEdge[] }} S
 */
export function focusOf(S) {
  const { selected, hover } = S;
  if (selected && S.items.has(selected)) return { dim: UNLIT.selected, lit: (id) => id === selected || S.linkedSet.has(id) };
  const at = hover ? S.items.get(hover) : null;
  if (!hover || !at || at.crowd || at.out) return { dim: 0, lit: () => false };
  const near = neighbours(hover, S.links);
  return { dim: UNLIT.preview, lit: (id) => id === hover || near.has(id) };
}

/**
 * How bright a mark is: beside what stands out, or else beside the notes a search found.
 * @param {number} dim of what stands out, 0 with nothing
 * @param {boolean} lit
 * @param {boolean} unfound is there a search this note is not among
 */
export const brightness = (dim, lit, unfound) => (dim && !lit ? dim : unfound ? 0.25 : 1);
