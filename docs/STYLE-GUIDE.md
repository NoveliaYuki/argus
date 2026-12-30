# Style guide: the look the sections share

Taken from the running page (`web/app/app.css`, `web/app/gh.css`,
`web/app/tokens.css`). The Containers and PR previews sections take their
look from this and change only layout, placement and features.

- **Surfaces**: page `--bg` (near-black, soft grey in light), bars and
  panels `--bar`/`--panel`, cards `--card`, hover `--hover-bg`/`--row-hover`,
  wells `--inset-bg`, fields `--input-bg`, menus and dialogs `--dialog-bg`.
  Colours come only from tokens.css, never from a literal.
- **Lines**: 1 px `--border` (quiet) or `--border-strong` (cards, chips,
  buttons); `--border-hover` on hover and for a pressed chip.
- **Radii**: cards 10 px, buttons and icon buttons 8 px, chips and pills
  fully round (14 px at 28 px height), dots and meters 50% or 3 px.
- **Type**: `--font` system stack, `--mono` for ids, paths and code. Body
  14 px, secondary 13 to 13.5 px, small 12 to 12.5 px, tiny 10 to 11 px
  small-caps section labels with letter spacing (as "MEMORY"). Names are
  semi-bold `--text`; secondary text `--muted`, tertiary `--faint`.
- **Chips**: 1 px `--border-strong`, transparent; on or pressed:
  `--chip-on-bg`.
- **Buttons**: icon buttons 32 px square, transparent, `--muted` turning
  `--text` on `--hover-bg`; bordered buttons with 1 px `--border-strong`; danger uses `--danger-btn-*`; pressed or warning uses
  the gold pair.
- **Accents**: gold for working or attention, blue (`--blue`, `--accent-*`)
  for selection and links, green, red, violet for states.
- **Spacing**: 6 px gaps between chips, 8 to 14 px inside controls, 16 to
  24 px page gutters.
- **Icons**: 16 px outline strokes about 1.6 px, round caps and joins,
  `currentColor`, as in `web/app/icons.js`.
- **Motion**: opacity and colour transitions of .12 to .2 s ease; transform
  and opacity only; nothing under reduced motion.
- **Focus**: visible `--focus` ring with a small offset.
- **Mascots**: the white slime stays the mascot of empty states and avatars.

Reference screenshots (invented data) are produced by the Agents page
check and the two sections' checks (`test/browser/agents3.mjs`,
`test/browser/containers.mjs`, `test/browser/prpreviews.mjs`).
