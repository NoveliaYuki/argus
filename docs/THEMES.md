# Make your own theme

Argus draws every bot as the same slime: its body, faces, moods,
breathing, hover hop and click jump, and every interaction belong to
the program. Everything a slime **wears or has
around it** comes from a **theme pack**: the items on the head, things it
holds, things standing on the floor beside it, little companions that
follow it, things floating on their own, the logo's look and its outfits
for the night and the weather. A theme pack is a folder of SVG drawings
and one theme file that says, as data, what each drawing is and how it
behaves. No program code is ever loaded from a pack.

The program comes with two packs, both embedded in it:

| Pack | What is in it |
| --- | --- |
| `default` | An empty built-in pack with no slime designs (only the blank `plain` placeholder item). When no external pack supplies slime designs (`hasSlimes: false`), Argus defaults to the **Professional** look and hides the **Slimes** option in Settings. Its files are in [`themes/default/`](../themes/default/). |
| `example` | An empty example placeholder pack with no built-in slime designs. Supply your own external pack folder via `theme.dir` to enable the **Slimes** look. Its files are in [`themes/example/`](../themes/example/). |

## Selecting a theme

In the configuration file (see [CONFIGURATION.md](CONFIGURATION.md)):

```json
"theme": { "dir": "~/my-theme" }
```

or one of the built-in packs:

```json
"theme": { "builtin": "example" }
```

Without a `theme` setting the built-in `default` pack is used. A pack in a
folder is read only from that folder, never from the network. While a
page is open the program notices when a file of the pack changes and
loads it again; a pack that stops being valid keeps the last good version
in use and the page shows a notice saying why. `agent-monitor check`
validates the configured pack together with the configuration and prints
every problem in plain words.

## The folder

```
my-theme/
  theme.json        the theme file (required)
  theme.css         one optional stylesheet of animations
  items/hat.svg     drawings, in any sub-folders
  logo/hood.svg
```

- Only the files `theme.json` names are read; nothing else in the folder
  is read or served.
- Names: relative paths of lower-case letters, digits, `.`, `_` and `-`
  separated by `/`, ending in `.svg` (drawings) or `.css` (the
  stylesheet). No hidden names, no `..`, nothing that looks like a secret
  (`.env`, `*.key`, `*.pem`, names containing "secret", "credential",
  "password", "passwd", "token" or "private-key", ...). A link that leads out of
  the folder is refused.
- Limits: `theme.json` at most 256 KiB, each drawing at most 256 KiB,
  4000 elements and 32 levels of nesting, the stylesheet at most 128 KiB, at most 300 files and
  8 MiB in all, at most 200 items.

## Coordinates

Every drawing is made in the slime's own box, `viewBox="0 0 120 120"`.
The body is a wide dome of jelly: its middle line at x 58.8, its top at
y 25.3, its widest (x 9.4 .. 108.2) near y 74 and its floor at y 106
(the floor's middle, **(58.8, 106)**, is the body's anchor). The face
spans about x 20 .. 97, y 58 .. 97; keep it clear. The logo's body
(`"body": "flat"`) is flatter: its top at y 27.8 and its floor at y 101.
A drawing may reach outside the box (a tall hat, a companion beside the
head); keep it within about 20 units around it.

## The theme file

`theme.json` is strict JSON: every field below is checked, and an
unknown field is an error.

```json
{
  "format": "agent-monitor-theme/1",
  "name": "My theme",
  "about": "Hats and little friends for my team.",
  "stylesheet": "theme.css",
  "projectColor": "#8b949e",
  "items": { "hat": { "kind": "worn", "parts": [ { "drawing": "items/hat.svg" } ] } },
  "aliases": { "cap": "hat" },
  "looks": {
    "roles": [ { "words": ["lead", "manager"], "item": "hat" } ],
    "markers": [],
    "top": "",
    "emblems": []
  },
  "logo": { "item": "hat" }
}
```

| Field | Required | Meaning |
| --- | --- | --- |
| `format` | yes | `"agent-monitor-theme/1"`. |
| `name` | yes | The pack's name (one line, at most 60 characters). |
| `about` | no | One line about it (at most 300 characters). |
| `extends` | no | A built-in pack (`"default"` or `"example"`) this pack builds on (below). |
| `stylesheet` | no | The pack's one stylesheet (see [The stylesheet](#the-stylesheet)). |
| `projectColor` | no | The colour `var(--project)` takes for a bot without a project colour (default `"#8b949e"`). |
| `items` | yes (unless `extends`) | The items, by name (below). |
| `aliases` | no | Other names for items: `{ "old-name": "item" }`, so a configuration that uses an earlier name keeps working. |
| `looks` | no | Which item a bot wears when its configuration names none (below). |
| `logo` | yes (unless `extends`) | The logo: its item and its outfits (below). |

### Building on a built-in pack: `extends`

With `"extends": "default"` a pack inherits everything it does not set
itself from that built-in pack: its items (an item of the same name in
your pack wins), its aliases, each field of `looks` you leave out,
`projectColor`, and in `logo` the item, each outfit you leave out, and the
effects, props, transitions and `act` when you give none. Its stylesheet
comes first, yours after it. Your pack may also use one of its drawings
itself, by the name `@<builtin>/<file>` (for example
`"drawing": "@default/items/star.svg"`).

The app's logo is a plain slime: the built-in packs' logo item
is `plain`, which draws nothing and only gives the logo its flatter body.
The satellite dish of earlier versions is gone from both built-in packs,
name and drawings: a pack or a configuration that still names `dish` (an
item, the logo's item, or a drawing such as `@default/items/dish.svg`) is
refused with a message naming it; use `plain` or an item of your own.

So a pack that only adds a few items keeps the app's own logo (the
plain slime, its outfits, their props and scenes) without copying it:

```json
{ "format": "agent-monitor-theme/1", "name": "Hats", "extends": "default",
  "items": { "top-hat": { "kind": "worn", "parts": [ { "drawing": "top-hat.svg" } ] } },
  "logo": {} }
```

Names of items, aliases, parts, outfits' parts and props: a lower-case
letter, then lower-case letters, digits and `-`, at most 40 characters.
`none` is reserved (no item).

### Items

```json
"lantern": {
  "label": "Lantern",
  "kind": "held",
  "parts": [ { "drawing": "items/lantern.svg", "layer": "back",
               "states": { "working": "items/lantern-lit.svg" } } ],
  "place": { "anchor": [60, 108], "at": [30, 0], "scale": 0.8 }
}
```

| Field | Meaning |
| --- | --- |
| `label` | A short name for people (tooltips). Default: the item's name. |
| `kind` | **What it is and how it moves** (required): `"worn"` (on the head or body) and `"held"` (in a hand, at a side) move with the body exactly: they breathe, hop, jump, tilt and squash with it. `"ground"`: it lies or stands on the floor; it does not move with the body at all (the slime jumps out of it and lands back in it). `"companion"`: it floats near the slime and follows it like a pet, on a spring of its own (`spring`, required). `"independent"`: it floats on its own and shares nothing of the body's motion. |
| `parts` | The drawings, 1 to 8, drawn in order (below). |
| `place` | **Anchor and size relative to the body.** Without it a drawing is in the box's own units, exactly where it is drawn. With it, the drawing's point `anchor` (default `[60, 108]`) is put at the body's anchor (58.8, 106) moved by `at` (default `[0, 0]`), and the drawing is scaled by `scale` (default 1; 0.1 to 4) about that point. |
| `body` | `"flat"` gives the slime the logo's flatter body while it wears this item (the logo's own item); default `"round"`. |
| `spring` | Companions only (required for them): how it follows the body. `anchor` [x, y] is the point of the body it floats by (where the body's motion carries that point is where the companion wants to be); it moves there as a damped spring with `frequency` (times a second, 0.2 to 10) and `damping` (0.05 to 2; below 1 it overshoots). `keepAbove` (optional) `{ "lowest": y, "gap": n }`: the drawing's lowest point at rest is at `lowest`; the spring never lets that point come closer than `gap` units to the top of the head, so the head pushes it up instead (a ring that floats above the head). |
| `float` | Companions and independent items: their own gentle float. `period` (seconds, 0.5 to 60), `delay` (seconds, -60 to 60; every slime adds its own phase), `easing` (default `"ease-in-out"`), and `path`: points `{ "at": 0..1, "x": n, "y": n }` (units; the float starts and ends at 0, 0). Keep `y` at 0 or more (down), so the drawing at rest is as high as it gets. |
| `spin` | **A part that turns with the bot's state.** Every element of the item's drawings marked `data-spin` turns about `origin` [x, y] once in `period` seconds (0.2 to 120) times its speed. `speeds`: `{ "working": n, "waiting": n, "sleeping": n, "calm": n, "happy": n }` (0 to 20; a state left out is 0, still). `hover` (0 to 20): the least speed while the pointer is over the slime or the item and during the click reaction. Every change of speed eases over `ramp` seconds (default 0.7), so the angle never jumps. Under reduced motion it never turns. |
| `jump` | **The item helps the slime jump** (below): `{ "lift": 1.6, "ms": 2700, "climb": [0.15, 0.25], "hover": [0.38] }`. A slime that wears it jumps higher and longer when clicked, and the item's own animation gets the moments of its beats. |
| `roam` | **A roaming companion** (below), drawn at rest: `{ "center": [19, 97], "radius": 18, "zone": { "left": 0.9, "right": 0.9, "above": 0.8, "below": 0 }, "away": 0.4 }`. Independent items only. |
| `follow` | **Pointer behaviour**: the item looks toward the pointer. The engine measures from the middle of the element marked `data-follow` and sets `--m-ex` and `--m-ey` on the slime (units, at most `range`, 0 to 20; full once the pointer is `reach` times the element's size away, default 1.6); the stylesheet moves the parts with them (see the example's little cloud). While the pointer is out of the window the slime has the class `m-away`. |
| `flash` | **Approval and send-back flashes**: `{ "approve": flash, "sendBack": flash }` (below). Accepted and checked; no page plays them. |
| `brighten` | A flash of one orbit dot (below). Accepted and checked; no page plays it. |
| `states` | **Per-state settings**: `{ "<state>": { "vars": { "--t-name": number } } }`: while the slime is in that state its item's drawings get these custom properties (the stylesheet uses them; register them with `@property` there to make them change smoothly). States: `working`, `waiting`, `sleeping`, `calm`, `happy`, `click` (the click reaction) and `hover` (the pointer over the slime), applied in that order. |

A **part**:

| Field | Meaning |
| --- | --- |
| `drawing` | An SVG file of the pack. |
| `layer` | `"front"` (default, in front of the body) or `"back"` (behind it). |
| `bob` | Worn and held parts: `true` floats the part gently up and down with the breathing (a star that hovers above the head). |
| `rise` | Units its own animation (in the stylesheet) lifts it above its drawn place, so a card keeps room for it (default 0). |
| `states` | Different drawings per state: `{ "working": "items/x-lit.svg", "sleeping": "items/x-dark.svg" }` (states as above); the plain `drawing` shows in the others. |
| `still` | Drawings per state used only for still pictures (the browser tab's icon), when the live look comes from the stylesheet (a part that turns with the mood). |
| `orbit` | Instead of `drawing`: a ring of dots, one per project in its colour (below). |

A **flash** (also `brighten`):

```json
"approve": { "ms": 1000, "animate": [
  { "target": "t-bell-ok", "ms": 950, "easing": "ease-out",
    "keyframes": [ { "opacity": 0 }, { "offset": 0.15, "opacity": 0.7 }, { "opacity": 0 } ] } ] }
```

`ms` (100 to 5000) is how long it lasts. No page plays a flash, so a
stylesheet's rules for `m-flash-ok`, `m-flash-no` and `m-lit` (and their
`-still` forms) are accepted and never match. `animate`
lists elements by one of their classes (`target`) and their keyframes:
each keyframe has `offset` (0 to 1, optional), `opacity` (0 to 1) and
`transform` (see [Transforms](#transforms)); `easing` and `ms` as for a
CSS animation, `delay` in ms (optional).

An **orbit** (a part):

```json
{ "orbit": { "cx": 58.8, "cy": 12, "r": 24, "squash": 0.25, "turn": 30, "max": 12,
             "dot": "items/moon.svg", "trail": [ { "behind": 11, "drawing": "items/moon-speck.svg" } ],
             "sample": ["#c4a7e7", "#4fd1c5", "#f6a560"] } }
```

The dots sit on an ellipse (middle `cx`, `cy`, half width `r`, height
`r × squash`) and turn once round it in `turn` seconds (0 to stop); each
dot is the drawing `dot` with its middle at 0, 0 and `var(--project)` as
its project's colour. Each `trail` drawing follows its dot `behind`
degrees later. One dot per project of the setup, in configuration order
(at most `max`, at most 12); a slime drawn without projects (for
example by a tool of your own) shows the `sample`
colours. Because the ring is squashed, draw the dot and the
specks `1 / squash` times taller than wide so they look round.

### The jump assist: an item that makes the slime jump higher

A worn or held item may declare `jump` (a part of a look, such as
`fins+star`, counts too: the first of its items that has one is used). A
click then plays the assisted jump instead of the plain one. Without such
an item the click jump is exactly the plain one.

```json
"fins": {
  "kind": "worn",
  "parts": [ { "drawing": "items/fins.svg", "layer": "back" } ],
  "jump": { "lift": 1.6, "ms": 2700, "climb": [0.15, 0.25], "hover": [0.38] }
}
```

| Field | Meaning |
| --- | --- |
| `lift` | How much higher it goes, as a factor of the plain jump's rise (1.05 to 3; 1.6 is about 60 percent higher). The rise is capped so the top of the body (stretched, in the air) never goes above 6 px under the bottom of the page's top bar or the area that clips it (with about a third of a body width left above the head for what the item wears there), even if that leaves only a small hop (at least 0.12 of a body width of rise is kept). |
| `ms` | How long the whole jump lasts, in milliseconds (1300 to 4000; the plain one lasts 1100). |
| `climb` | The beats on the way up, 1 to 5 moments as fractions of `ms` (0.1 to 0.75, the first at least 200 ms in). Each gives the body a visible boost: it rises a little more, then sags a little before the next beat. The last one brings it to the top. |
| `hover` | Optional, up to 6 more moments: slow beats at the top, each a small bob. |

Beats are listed in order, at least 150 ms apart (climb first, then hover),
and the last one must leave at least 1600 ms of `ms` for the glide down and
the landing.

The path of the body: the plain crouch and take-off (the first 175 ms are
the plain jump's own), the climb with its boosts, a brief hover at the top,
a gentle glide down, then the plain jump's own landing squash and settling,
so it ends on the floor as every jump does. The hearts (they follow the body's top through the assisted path, above everything the item draws, and the engine keeps the body's top far enough below the page's top edge for the item's crest and for them), the happy face, the
shadow and the item's lag work as in any jump; it may leave the card.

**What the item's animation uses.** While the assisted jump runs the slime
has the class `m-assist`, and the program animates four numbers on it
(registered, so they change smoothly; every other time they are 0). Use
them in the pack's stylesheet, for example as
`rotate(calc(var(--m-air) * (24 - var(--m-beat) * 54) * 1deg))`:

| Number | Meaning |
| --- | --- |
| `--m-air` | 0 to 1: the jump is on. It goes up over the crouch (the item can open or spread then) and down again over the landing. |
| `--m-beat` | 0 to 1: 0 just before each beat (the item is cocked), 1 at the end of its downstroke, back to 0 by the next beat. The downstroke is quick (150 ms in the climb, 260 ms at the top) and the recovery slow. |
| `--m-glide` | 0 to 1: 1 during the glide down. |
| `--m-land` | 0 to 1: a pulse around the touch-down (the item can fold softly). |

Rules of the pack's own animation for the same item (such as one that
plays while the face is `joyful`) should be switched off under
`.mascot.m-assist`, so they do not fight with these numbers. A second
click during the jump starts the joyful face's other one-shot animations
over.

Under reduced motion there is one plain hop of the same height, without
squash or beats; the slime has the class `m-assist-still` and the four
numbers stay 0, so an item that moves only by them stays still; the
companions of the slime (which stay at their place under reduced motion)
make the same hop, so a ring above its head stays above it. The
`example` pack's `fins` is a small worked example (`items/fins.svg`, the
`t-fin` rules of `theme.css`).

### A roaming companion: `roam`

An independent item may declare `roam`, with its parts marked
`"roams": true`. No page starts a flight, so the item is drawn at rest: the
marked parts form one group, in the layer the part says, that never takes
the pointer, and the others stay where they are drawn. The `m-roam-*`
classes and `--m-roam-*` properties are never set; a stylesheet's rules for
them are accepted and never match. The fields are accepted and checked:

```json
"moth": {
  "kind": "independent",
  "parts": [ { "drawing": "items/moth-rest.svg", "layer": "back" },
             { "drawing": "items/moth.svg", "roams": true } ],
  "roam": { "center": [19, 97], "radius": 18,
            "zone": { "left": 0.9, "right": 0.9, "above": 0.8, "below": 0 },
            "away": 0.4, "speed": [0.25, 0.6], "pause": [0.4, 1.6],
            "when": ["working", "click"], "launch": 0.4, "land": 0.5 }
}
```

| Field | Accepted values |
| --- | --- |
| `center` | [x, y] in the box's units. |
| `radius` | Units, 2 to 300. |
| `zone` | `left`, `above` and `below` 0 to 3, `right` 0 to 6, as fractions of a card. |
| `away` | 0.1 to 1.5. |
| `speed` | [least, most], 0.05 to 2. |
| `pause` | [least, most] seconds, 0 to 10. |
| `when` | `"working"`, `"click"`. |
| `linger` | 0 to 20 seconds. |
| `layer` | `"tree"`, for a flier made of pictures. |
| `shrink` | 0.1 to 1. |
| `face` | `"left"` or `"right"`. |
| `launch`, `land` | 0 to 3 seconds. |

The `example` pack's `moth` is a small worked example (`items/moth.svg`
and `items/moth-rest.svg`, the `t-moth` rules of `theme.css`).

### Items made of pictures

A part may be **pictures** (real art, for example from an image generator)
instead of an SVG drawing: `"pictures"` takes the place of `"drawing"`.
Pictures are sprite sheets, PNG (or still WebP) files laid out in a grid,
one per clip. The `example` pack's `glowfin` (an invented creature; its frames
are drawn by `examples/glowfin/gen.go`) is the worked example.

```json
"glowfin": {
  "kind": "independent",
  "parts": [{ "layer": "back", "roams": true, "pictures": {
    "frame": [88, 75], "size": [44, 37.5], "at": [4, 96], "anchor": [0.5, 0.55], "fps": 10,
    "clips": {
      "sleep": { "sheet": "pics/glowfin-sleep.png", "frames": 4, "loop": true, "pose": "curled" },
      "wake":  { "sheet": "pics/glowfin-wake.png",  "frames": 6, "from": "curled", "to": "open" },
      "fly":   { "sheet": "pics/glowfin-fly.png",   "frames": 6, "loop": true, "pose": "open" },
      "land":  { "sheet": "pics/glowfin-wake.png",  "frames": 6, "reverse": true, "from": "open", "to": "curled" }
    } } }],
  "roam": { "center": [4, 96], "radius": 22, "zone": { "left": 0.9, "right": 0.9, "above": 0.8, "below": 0 } }
}
```

| Field of `pictures` | Meaning |
| --- | --- |
| `frame` | `[w, h]` pixels of one frame in every sheet (at most 1024 each). |
| `size` | `[w, h]` it is drawn at, in the slime's box units, each 1 to 400 (usually half of `frame`, so screens with twice the pixels stay sharp). |
| `at`, `anchor` | The box point where the frame's anchor (fractions of the frame, default the middle) lands. |
| `fps` | Frames a second (1 to 60); a clip may give its own `fps`. |
| `clips` | Up to 12 named clips. Each: `sheet` (file, `.png` or `.webp`), `frames` (1 to 120), `cols` (frames to a row, default all in one row; sheets are at most 16384 pixels on a side), `loop`, `breathe` (the picture swells a hair, smoothly, about its bottom middle, while the clip plays: a held still frame that breathes), `reverse` (plays the sheet backwards: a landing may be the waking), and either `pose` (a loop) or `from` and `to` (a clip that plays once). A loop may list `exit` frames where it may be left (default `[0]`). |

The page plays `sleep` (loop) at rest. While the pointer is on the slime or its bot works, the item wakes:
`wake` (once), then `idle` (optional, a loop in the flying pose) or, without one, `fly` (loop). Then `land`
(once) takes it back to rest. With a `peek` loop (below) the pointer alone wakes it, into `peek`. **Poses** join the clips so that
nothing jumps: a once-clip starts only when the item is in the pose it leads `from` and
ends in its `to` pose, a loop is left only at an `exit` frame, and every loop pose must lead to every
other through clips that play once (checked). A roaming item needs `sleep` and `fly` in different poses and
the part marked `"roams": true`; it stays on the `back` layer so it never covers the slime's face.
An optional `peek` loop (a pose of its own, for example the head lifted and the eyes open, reached from `curled` and left again by once-clips such as `rouse` and `settle`, and joined to the flying pose by others such as `rise` and `ease`) is the pose the pointer alone wakes it into (a one-frame loop with `breathe` holds it perfectly still; a once-clip that is turned back before its end plays backwards from where it is, by the clip that is its reverse, so a pointer that leaves and returns never restarts it); such an item never goes to the flying pose, and a working bot does not wake it. Clips other than the five named ones may be used as such connectors; every loop pose must lead to every other.
It plays only while on screen and the page is visible; under reduced motion it shows the first frame of `sleep`.

**Checks and safety.** The shape of `pictures` is checked with the theme file (a mistake refuses the pack).
The picture files are checked when the pack loads: real PNG/WebP signature (not the name), size inside the
bounds, no animation, the sheet's size equal to what `frame`, `frames` and `cols` say, at most 8 MiB of
pictures in all; metadata (text, Exif, XMP, colour profiles) is removed before serving.
**A bad file disables only its item**: the rest of the pack is used, `agent-monitor check` prints
`warning: theme: ...` with the file and the reason, and the item stays a known name (it draws nothing).
GIF files are never served; animated PNG and WebP are refused with a pointer to the tool.
The sheets are served from memory at `/theme/pics/<name>`; nothing else of the pack is.
A pack that `extends` a built-in pack inherits its pictures and may name them as `"@example/pics/x.png"`.

**The pack tool.** `go run ./cmd/themetool frames` (no other program needed) turns folders of frames
(.png, or .gif whose frames are taken in) into sheets and the item's entry:

```
go run ./cmd/themetool frames -name glowfin -out my-theme -width 44 -fps 10 -at 4,96 -anchor 0.5,0.55 -label Glowfin \
    sleep=frames/sleep wake=frames/wake fly=frames/fly land=@wake
```

It removes the solid key colour (`-key`, default `#00ff00`; `-tolerance` and `-softness`, each from 0 to 1 and not
both 0, shape the edge) with a soft edge, un-mixes the green from edge pixels and limits green spill, cuts **all frames of all clips to one common box**
(so clips never jump against each other), scales to `-width` box units at `-scale` (default 2) pixels a unit, writes
`my-theme/pics/glowfin-<clip>.png` and `my-theme/glowfin.item.json` (the entry for `items`; `-merge` puts it into
`theme.json`). `sleep`, `wake`, `fly`, `land` and `idle` get the poses `curled` and `open` unless a clip says
`pose=`, `from=`, `to=`; `land=@wake` plays the waking backwards. Frames of a clip must all have one size.
Animated WebP cannot be read (split it into PNG frames first).
An entry the pack reader would refuse is not written: among others, without `-no-roam` the item roams, so it
needs `sleep` and `fly` loops in different poses; with `-merge`, a `theme.json` that cannot take the item is
refused before any file is written.

### Which item a bot wears: `looks`

A bot's own `item` in the configuration always wins (an item name, or up
to three joined by `+`: `"hat+lantern"`; aliases work). Otherwise:

1. A bot of a project wears its project's emblem (`projects[].emblem`, or
   its part's) together with the marker its role words pick from
   `markers`: `"mushroom+firefly"`.
2. The top bot of a setup with projects wears `top`.
3. Any other bot, and a bot of a project that gets neither an emblem nor
   a marker, and the top bot when the pack has no `top`, wears the item
   its role words pick from `roles`.

| Field | Meaning |
| --- | --- |
| `roles` | `[ { "words": ["lead", "manager"], "item": "star" } ]`: the first entry with a word that appears in the bot's role (any case) gives its item. The Slimes canvas may deal several items to its coordinators (below). |
| `markers` | The same, for the bots of a project: their role marker. |
| `top` | The look of the top bot of a setup with projects (optional). One item, or up to three joined by `+` (`"wings+constellation"`), each an item of the pack and each named once. |
| `designs` | Design key to emblem for the Slimes canvas (optional, below). Every value must be one of `emblems`, or up to three of them joined by `+` (`"mushroom+cloud"`). |
| `emblems` | The item names a project may use as its `emblem`. A configuration that names another emblem, or a bot's `item` the pack does not have, gets a plain-language error naming the project or bot, the name and the names the pack has (`agent-monitor check`, and a reload is refused, keeping the last good settings). |

#### The Slimes canvas: `designs`

The agents of the work canvas are not configured bots, so the canvas asks
the pack instead. `designs` maps a design key to one of the `emblems`:
`"designs": { "north": "mushroom", "harbor": "cloud" }`. The key is a
coordinator's name in lower case, every run of other characters made one
`-` ("Harbor Web" is `harbor-web`; the coordinator's projects are tried
too). Then, in the Slimes skin:

- a coordinator wears its emblem with the marker of the word `reviewer`
  (`"mushroom+bell"`), the design a project's reviewing bot had;
- a worker wears the emblem of the coordinator it belongs to with the
  marker of the word `worker`, or else `builder` (`"mushroom+pinwheel"`);
- The top lane wears `top` on a round body when the pack has one (a
  combination like `"cloud+moons"` is drawn with all its items at once).

An agent whose key is not listed, and a pack without `designs` (the
built-in default), keep the plain look: the role's item from `roles`, the
logo's item for the top lane.

#### The Slimes canvas: coordinators' looks

Where several `roles` entries have the same word list as the one that names
a coordinator first (the built-in default has four for `lead`, `manager`),
their items are dealt to the coordinators without an emblem. A pack whose
entries name different words (one for `lead`, one for `manager`) deals
nothing: every coordinator wears the first match, as `agent-monitor print`
says.

The choice depends on the coordinators' names alone, so every window and
every reload shows the same. In the order of the names (by character code),
each takes the item a fixed number made from its whole name picks, or, when
a name before it has that one, the next item nobody has. When all are worn a
new round begins: four items go once to four coordinators before one is
worn twice. A coordinator that joins or leaves therefore never changes the
look of one whose name sorts before it, but can change that of one whose
name sorts after it.

### The logo

```json
"logo": {
  "item": "hood",
  "outfits": { "night": { "label": "Night", "worn": [ ... ], "props": [ ... ] } },
  "effects": [ ... ],
  "act": [58.8, 101],
  "props": { ... },
  "transitions": { "sunny>rain": { ... } }
}
```

| Field | Meaning |
| --- | --- |
| `item` | The logo's item (required; it usually has `"body": "flat"`). The browser tab's icon is the logo in its mood. |
| `outfits` | What the logo wears with the configuration's `logo.outfits` on: `night` (21:00 to 08:00), `rain` (rain, drizzle, snow, storm), `cloudy` (cloudy, overcast, fog), `sunny` (clear). An outfit the pack leaves out is simply not worn. Each has a `label` and two lists of parts: `worn` (drawn on the body: they breathe, hop and jump with it) and `props` (standing beside it, outside its motion). A part: `name`, `drawing`, `origin` [x, y] (the point it turns and scales about in transitions), optional `switch` and `when` (the part belongs to one state, `"on"` or `"off"`, of the prop switch `switch`: transitions and plain fades leave it alone while that state is not on; hide or show it in the stylesheet with `.mo-props[data-switch-<prop>="off"]`, so it can fade its own way; see props), optional `plainDrop` (units it moves while fading in a plain transition, default -12). |
| `effects` | Drawings that only appear during transitions (a sparkle, a gust of wind): `name`, `layer` (`"worn"` or `"props"`), `drawing`, `origin`. |
| `act` | The point the whole slime turns and scales about when a transition moves it (default [58.8, 101]). |
| `props` | **Clickable props** (below). |
| `transitions` | The animations between outfits (below). |

A **prop** (clickable):

```json
"candle": { "outfit": "night", "part": "candle", "switch": true,
            "tip": "Candle: click to blow it out", "tipOff": "Candle: click to light it",
            "hit": [108, 66, 22, 37], "hover": { "transform": "translateY(-1.5px)", "origin": [119, 101] },
            "ms": 360, "origins": { "t-candle-body": [119, 98] },
            "steps": [ { "target": "t-candle-body", "at": 0, "ms": 300, "easing": "ease-out",
                         "keyframes": [ { "transform": "translateY(0px)" }, { "offset": 0.4, "transform": "translateY(1.5px)" }, { "transform": "translateY(0px)" } ] } ] }
```

| Field | Meaning |
| --- | --- |
| `outfit`, `part` | The outfit and its prop part this is. |
| `tip` | The accessible name of its button. The tooltip is the part before the first colon (above: "Candle"). |
| `hit` | Its button: [x, y, width, height] in box units, clear of the body, so a click there reaches only the prop and a click on the slime only the slime. |
| `hover` | Optional: how the part shows it can be clicked while the pointer is on it (a `transform` about `origin`). |
| `steps` | Its click animation: elements of the part by class (`target`), from `at` ms for `ms` ms, through `keyframes` (as for a flash). `origins` gives the point each class turns about. `ms` is how long the click takes. |
| `still` | A class the props' layer carries for a moment instead of the motion under reduced motion. |
| `switch`, `tipOff` | A switch: each click turns it off and on again (`data-switch-<prop>="on"` or `"off"` on the props' layer and on the slime; it is in its `initial` state whenever its outfit comes back). `tipOff` takes the place of `tip` while it is off, and is cut the same way. Its parts with `switch` and `when` (worn ones too) show in one state; the stylesheet can move them between the states with transitions, as the example's candle does. |
| `initial` | A switch's state when its outfit comes: `"on"` (default, a lamp that comes lit) or `"off"` (an umbrella that comes closed and opens on a click). |
| `hitOff` | A switch's button while it is off, [x, y, width, height] (default: `hit`), for a prop that is elsewhere in its two states (folded at the slime's side, opened over its head). |
| `hitShape` | An outline for the button's on state: a list of [x, y] points in box units inside `hit` (3 to 64), for a prop that is not a rectangle, such as an open umbrella (a canopy and a thin handle) that must not cover the slime's head. The off state is the plain `hitOff` rectangle. |
| `drink` | The click is a drink brought to the logo's mouth (below, [Drinks](#drinks)). |

A **transition** (`"<from>><to>"`, for example `"night>sunny"`; any of `night`, `rain`, `cloudy`,
`sunny` and `none`): `name`, `ms` (its length, 100 to 5000), `face` (ms
at which the face changes to the new mood) and `steps`: each moves one
part (`"night.cap"`), an effect (`"fx.spark"`) or the whole slime
(`"act"`) from `at` ms for `ms` ms through `keyframes`. Parts of either
outfit a transition leaves out simply fade; a part of one state of a
switch that is not shown is left alone. A change the pack does not
describe gets a plain fade. Under reduced motion every change is a plain
cross-fade.

A transition may include a prop's drink, `"drink": { "prop": "teacup", "at": 0 }`:
the prop's drink and its own steps play from `at` ms of the scene, exactly
as its click plays them ("a last sip, then bed"). The prop belongs to the
outfit the transition leaves (or comes to); the drink must have left the
mouth before the scene ends; neither the prop's part nor the whole slime
(`act`) may move from the moment the drink sets off until it has left the
mouth; and the scene needs a step for the prop's part that takes it away
(or brings it) outside that time. Put `face` before the drink leaves the
mouth, so the drinking face changes straight to the new mood's.

### Drinks

A prop's click can be a drink: the drink comes to the logo,
the logo leans a little toward it, the drink's straw tip or rim goes
exactly to its mouth, the logo shows its drinking face (eyes softly
closed, a small round pursed mouth) and swallows now and then, and
afterwards the drink goes back to its place. The drink is the pack's
drawing; the face, the lean, the swallows and the mouth's place are the
program's.

```json
"juice": { "outfit": "sunny", "part": "juice", "tip": "Juice: click for a sip",
  "hit": [108, 62, 24, 40], "ms": 1700,
  "origins": { "t-juice-box": [120, 101] },
  "drink": { "carry": "t-juice-box", "touch": [112.5, 63], "turn": -4,
             "at": 0, "reach": 380, "hold": 700, "back": 360, "lift": 5, "lean": 5,
             "swallows": [540, 820] },
  "steps": [ { "target": "t-juice-level", "at": 400, "ms": 640,
               "keyframes": [ { "transform": "translateY(0px)" }, { "transform": "translateY(5px)" } ] } ] }
```

| Field of `drink` | Meaning |
| --- | --- |
| `carry` | The class of the element of the prop's drawing that is brought to the mouth (the whole glass, straw and all). Its ancestors in the drawing stay still meanwhile; the prop's hover lift is set aside while it drinks. |
| `touch` | The point of that drawing, in box units at rest, that goes exactly to the middle of the mouth: the straw's tip, a cup's rim. If a step of the prop turns the straw toward the mouth first, give the point where the turned straw's tip is. |
| `turn` | Degrees the carried element is turned at the mouth, about `touch` (a cup tilts toward the mouth: negative when it comes from the right), -90 to 90 (default 0). |
| `at`, `reach`, `hold`, `back` | ms from the click: it sets off at `at` (default 0), takes `reach` to get to the mouth (200 to 3000, default 400), stays there `hold` ms (200 to 5000, default 900) and takes `back` to return to its place (100 to 3000, default 400). The prop's `ms` lasts at least until it is back. |
| `lift` | Units it rises at the middle of its way there and back, as if carried (0 to 40, default 0). |
| `easing` | Of the way there and back (default `ease-in-out`). |
| `lean` | Degrees the logo leans toward it (0 to 10, default 5): a shear of the body about the middle of its floor, so the floor stays where it is (never a hop, never the jump); toward the side the drink comes from. |
| `swallows` | ms from the click, up to four: a tiny pulse of the body (240 ms) each, one after the other, all while the drink touches the mouth. |

**Where the mouth is.** The pursed mouth's middle is at (58.8, 86.8) of
the box at rest, on both bodies. With a lean of L degrees it moves to
x = 58.8 + (F - 86.8) × tan L (F the floor: 101 on the logo's flat body,
106 on the round one); the program works this out and moves the carried
element so that `touch` lands exactly there, at every size.

**Times.** The drinking face cross-fades in (the usual 300 ms change)
150 ms before the drink touches the mouth and out when it leaves. Let the
pack's own steps make the level drop only between the touch
(`at + reach`) and the leave (`+ hold`), keep it while the drink goes back
and refill it once it is home. While it drinks the logo's breathing rests
and the pointer's lean is set aside; a click on the slime meanwhile jumps
and the drink goes back at once. Under reduced motion the drink is at the
mouth at once for `hold` ms, with the face and the prop's `still` class
(show the dropped level there) and no lean or swallow.

### Transforms

Keyframes and hover effects take a restricted transform: a list of
`translate(Xpx, Ypx)`, `translateX(Xpx)`, `translateY(Ypx)`,
`rotate(Ndeg)`, `scale(N)`, `scale(N, N)`, `scaleX(N)` and `scaleY(N)`
with plain numbers, for example `"translate(0px, -12px) rotate(30deg) scale(0.8, 1)"`.

## Drawings

Each drawing is an SVG file whose root is `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120">`;
everything inside the root is drawn. Allowed:

- elements `g`, `defs`, `path`, `circle`, `ellipse`, `rect`, `line`,
  `polyline`, `polygon`, `linearGradient`, `radialGradient`, `stop`,
  `clipPath`, `mask`, `use`;
- presentation attributes (`fill`, `stroke`, `stroke-width`, `opacity`,
  `transform`, `clip-path`, gradient and geometry attributes, ...), `id`,
  `class` and the engine's markers below;
- references only inside the same drawing: `url(#id)` and `href="#id"`.
  Ids stay private to one drawing (the program renames them for every
  slime).

Refused (the whole pack is refused, with the file and line): scripts,
event attributes (`onclick`, ...), `style` attributes and elements,
`foreignObject`, images, text, animation elements, links, external or
`javascript:` / `data:` references, DOCTYPE and entities.

**Classes** must start with `t-` (the pack's own names, for the
stylesheet). **Colour variable**: a `fill`, `stroke` or `stop-color` of
`var(--project)` takes the colour of the bot's project (an orbit dot: its
project), else `projectColor`.

**Markers for the engine** (attributes):

| Attribute | Meaning |
| --- | --- |
| `data-hit="no"` | Not part of the slime's shape for hover and click (glows, invisible bounds). Everything else drawn counts. |
| `data-radius="n"` | This round group's radius, outline included (for checks that measure it as the circle it is; the hit test always uses the drawn shapes). |
| `data-spin` | Turns by the item's `spin`. |
| `data-follow` | The element the item's `follow` measures from. |
| `data-flies` | Flies on its own (a kite on its string): takes no room from the logo's jump, so it may pass the window's top edge for a moment. |

## The stylesheet

One optional `.css` file for the pack's own small animations (a blink,
a glow that breathes, lids that close). It is checked as strictly as the
drawings:

- **Selectors**: the element styled (the last part of each selector) must
  have one of the pack's `t-` classes. Before it a selector may name the
  slime and its state: `.mascot`, `[data-face="…"]`, `[data-mood-face="…"]`,
  `[data-mood="…"]`, the classes `m-hover`, `m-away`, `m-spin-rest`,
  `m-flash-ok`, `m-flash-no`, `m-flash-ok-still`, `m-flash-no-still`,
  `m-paused`, `.m-odot`, `m-lit`, `m-lit-still`, `m-drinking`, `m-sip`,
  `m-assist`, `m-assist-still`;
  the logo's outfits: `.mo-props`, `.mo-worn`, `[data-outfit="…"]`,
  `[data-outfit-prev="…"]`, `[data-outfit-playing]`,
  `[data-prop-playing="…"]`, `[data-switch-<prop>="on|off"]`, `.mo-still`,
  `.mo-paused`, `.mo-drinking`; the page's appearance, `:root` and
  `[data-theme="light"]` or `[data-theme="dark"]` (see
  [Light and dark](#light-and-dark)); the pack's
  `t-` classes; `:not(…)`, `:first-child`, `:last-child`, `:nth-child(…)`;
  and the combinators space, `>`, `+`, `~`.
- **Rules**: style rules, `@keyframes t-name`, `@property --t-name` and
  `@media (prefers-reduced-motion: reduce)` or `(… no-preference)`.
- **Properties**: `transform`, `transform-origin`, `transform-box`,
  `opacity`, `fill`, `fill-opacity`, `stroke`, `stroke-opacity`,
  `stroke-width`, `stroke-dasharray`, `stroke-dashoffset`, `visibility`,
  `display` (`none` or `inline`), the `animation` and `transition`
  properties, and custom properties named `--t-…`.
- **Values**: numbers, lengths, angles, times, colours, keywords and the
  functions `calc`, `var`, `clamp`, `min`, `max`, `cubic-bezier`,
  `steps`, `rgb`, `rgba`, `hsl`, `hsla` and the transform functions.
  `var()` names the pack's `--t-…`, the engine's `--m-…`, `--project`
  or one of the page's [colour tokens](#colour-tokens).
  Never `url(…)`, `@import`, `!important`, escapes or expressions.

Under reduced motion the program stops every animation and transition of
a slime, whatever the stylesheet says.

The slime itself sets these, for the stylesheet to use:

| Hook | On | Meaning |
| --- | --- | --- |
| `data-face` | `.mascot` | The face shown: `bright` (working), `sleep`, `sad` (waiting), `calm`, `happy` (also the hover), `delighted`, `joyful` (the click reaction). |
| `data-mood-face` | `.mascot` | The face of the bot's state, which a hover or a click does not change. |
| `data-mood` | `.mascot` | The mood: `working`, `awake`, `sleeping`, `waiting`, `calm`, `happy`, ... |
| `m-hover` | `.mascot` | The pointer is over the slime. |
| `m-away` | `.mascot` | The pointer is outside the window (items that follow it look ahead). |
| `m-spin-rest` | `.mascot` | Its spinning parts stand still. |
| `m-assist` | `.mascot` | The assisted jump of an item with `jump` is running (above); `--m-air`, `--m-beat`, `--m-glide`, `--m-land` are animated on it. |
| `m-assist-still` | `.mascot` | The same click under reduced motion: one plain hop. |
| `m-drinking` | `.mascot` | A drink is on its way to the mouth, at it or going back. |
| `m-sip` | `.mascot` | The drinking face shows (the drink touches the mouth). |
| `mo-drinking` | `.mo-props` | A drink of a prop is being carried. |
| `--m-phase` | `.mascot` | 0 to 1: this slime's own phase, so slimes never move in step. |
| `--m-ex`, `--m-ey` | `.mascot` | Where a `follow` item looks (units). |

## Light and dark

The page has a dark and a light appearance (chosen in its Settings, or
by the configuration's `ui.theme`); the root element says which with
`data-theme="dark"` or `data-theme="light"`. Cards are near-black in
dark and white in light. The slime itself is the program's and already
follows: it stays white, with a stronger tinted outline and a soft
blue-grey ground shadow on light cards. A pack's drawings are the same
in both, so draw them to read on both:

- **Give every shape an outline** in a darker tone of its own colour (as
  the built-in drawings do). A white or pale shape with no outline (a
  cloud, a sheet of paper, steam, a string) disappears on a white card;
  one with only a light outline disappears on a dark card.
- **Avoid pure white and near-black fills for whole items.** Mid tones
  with highlights and shadows read on both.
- **Glows** (a lamp, a crystal ball, a halo): a translucent light fill
  glows on dark and only tints on light; give the glowing object itself a
  clear outline, and keep the glow as an extra.
- **Thin light lines** (strings, sparkles, steam, the "z" of sleep) need a
  darker tone on light. Use a rule for the light appearance:

  ```css
  /* thin pale line, darker on a light card */
  :root[data-theme="light"] .mascot .t-line { stroke: #6e7781; }
  ```

  `[data-theme="dark"]` works the same way; such a rule may only style
  the pack's own `t-` elements, like every rule of the stylesheet.
- **Or take the page's colours**: a fill or stroke of
  `var(--card)`, `var(--text)` and the other [colour tokens](#colour-tokens)
  follows the appearance by itself (a knot that should look like a hole in
  the card, a shadow in the card's own tone).
- **Project colours** (`var(--project)`) are the colours as configured,
  in both appearances: the page darkens a project's colour for its chip's
  dot on light (one rule for every colour), but a drawing keeps the colour itself. Give drawings in
  the project's colour a darker outline (`stroke` of a fixed darker tone,
  or the same colour with a dark tone over it) so a pale project colour
  (a light yellow, say) still has an edge on a white card.

Check a pack on both: open Settings (the gear at the bottom of the
rail), switch between Light and Dark and look at every item on the Agents
page (under the Slimes look) and on the logo, at rest and moving. The built-in
`default` and `example` packs are checked in both appearances by the
browser checks (`make browser-check`).

## Colour tokens

The page draws every colour from one set of custom properties per
appearance (`web/app/tokens.css`; nothing else on the page has a colour
written into it, `make check` makes sure). A pack's stylesheet may use
these with `var()`; each takes the value of the appearance in use:

| Token | Dark | Light | What it is |
| --- | --- | --- | --- |
| `--bg` | `var(--v3-bg)` | `var(--v3-bg)` | The page |
| `--bg-main` | `var(--v3-canvas)` | `var(--v3-canvas)` | The diagram's area |
| `--panel` | `var(--v3-bg)` | `var(--v3-bg)` | Panels |
| `--card` | `var(--v3-panel)` | `var(--v3-panel)` | A card |
| `--card-hover` | `var(--v3-raised)` | `var(--v3-raised)` | A card under the pointer |
| `--border` | `var(--v3-border)` | `var(--v3-border)` | Thin lines |
| `--border-strong` | `var(--v3-border)` | `var(--v3-border)` | A card's border |
| `--connector` | `var(--v3-border)` | `var(--v3-border)` | The connecting lines |
| `--text` | `var(--v3-text)` | `var(--v3-text)` | Text |
| `--text-2` | `var(--v3-text-2)` | `var(--v3-text-2)` | Secondary text |
| `--muted` | `color-mix(in srgb, var(--v3-muted) 40%, var(--v3-text-2))` | `color-mix(in srgb, var(--v3-muted) 40%, var(--v3-text-2))` | Muted text |
| `--faint` | `color-mix(in srgb, var(--v3-muted) 40%, var(--v3-text-2))` | `color-mix(in srgb, var(--v3-muted) 40%, var(--v3-text-2))` | Faint text |
| `--gold` | `#e3b341` | `#d4a017` | Working |
| `--orange` | `#f0883e` | `#e16f24` | Waiting |
| `--green` | `#3fb950` | `#1f9a44` | Live, approved |
| `--blue` | `#4493f8` | `#0969da` | Selected |
| `--sky` | `#58a6ff` | `#0969da` | Helpers, mail |
| `--red` | `#f85149` | `#cf222e` | Disconnected, sent back |
| `--violet` | `#a371f7` | `#8250df` | Questions |
| `--idle` | `#6e7681` | `#8c959f` | Sleeping |
| `--focus` | `#58a6ff` | `#0969da` | Focus rings |
| `--slime-body` | `#ffffff` | `#ffffff` | The slime's body |
| `--slime-outline` | `#aeb6d8` | `#8e98c4` | The slime's outline |
| `--slime-shadow` | `#000000` | `#2c3558` | The slime's ground shadow (drawn translucent) |
| `--slime-z` | `#a4aed0` | `#7c87b3` | The sleeping "z" |
| `--star-core` | `#ffffff` | `#2f6fe4` | Accepted; no page draws it |
| `--star-glow` | `#cfe0ff` | `#6f9cf5` | Accepted; no page draws it |

These names are stable; the page has more tokens of its own
(`tokens.css`), which packs cannot use. A value may change between
versions (the light set especially), so use a token for what it is, not
for its value.

## A walk-through: a pack of your own

This builds a small pack with one hat in the project's colour and one
little friend that follows the slime, used by a team with two projects.

1. **Make the folder** (anywhere outside the program, for example
   `~/my-theme`) with a `theme.json`:

   ```json
   {
     "format": "agent-monitor-theme/1",
     "name": "My theme",
     "extends": "default",
     "stylesheet": "theme.css",
     "items": {},
     "looks": {},
     "logo": {}
   }
   ```

2. **Draw the hat** in the slime's box. Open an empty drawing of 120 by
   120 in any vector editor, keep the body's place in mind (its top at
   y 25, its middle line at x 58.8, the face below y 58), draw the hat
   sitting on the head, and save it as plain SVG, `hat.svg`. Give the
   main shape `fill="var(--project)"` so it takes the project's colour.
   Remove anything the program refuses (an editor's metadata, `style`
   attributes: use presentation attributes such as `fill=` instead).

3. **Declare it** in `items`:

   ```json
   "hat": { "label": "Hat", "kind": "worn", "parts": [ { "drawing": "hat.svg" } ] }
   ```

   Drew it at another size or place? Add
   `"place": { "anchor": [x, y], "at": [dx, dy], "scale": s }`: the
   drawing's point (x, y) goes to the body's floor middle moved by
   (dx, dy), scaled by s.

4. **A friend that follows**: draw `firefly.svg` beside the head at the
   left (say around x -8, y 40), mark its wings group `data-spin` if they
   should turn, and declare it as a companion:

   ```json
   "firefly": { "label": "Firefly", "kind": "companion",
     "parts": [ { "drawing": "firefly.svg" } ],
     "spring": { "anchor": [-8, 44], "frequency": 1.8, "damping": 0.5 },
     "float": { "period": 3, "delay": -1, "path": [ { "at": 0.5, "x": 0, "y": 2 } ] },
     "spin": { "origin": [-8, 40], "period": 2, "speeds": { "working": 3, "waiting": 1, "calm": 1, "happy": 1 }, "hover": 1 } }
   ```

5. **Say who wears what** in `looks`: the hat as every project's emblem
   and the firefly for every bot whose role names "worker":

   ```json
   "looks": { "emblems": ["hat"], "markers": [ { "words": ["worker"], "item": "firefly" } ] }
   ```

6. **A little motion of its own** in `theme.css`, for example a glow that
   breathes on an element of the firefly with `class="t-glow"`:

   ```css
   .mascot .t-glow { animation: t-pulse 2s ease-in-out infinite; }
   @keyframes t-pulse { 0%, 100% { opacity: .4; } 50% { opacity: .9; } }
   ```

7. **Select it** in your configuration (`"theme": { "dir": "~/my-theme" }`),
   give your projects `"emblem": "hat"`, and run `agent-monitor check`:
   it validates the configuration and the pack together and explains
   every problem with its place. Then open the running program: your
   projects' bots wear the hat and the firefly (hover and click the
   slimes to see the parts move). Change a file and the open page picks
   up the new version by itself.

## How the program serves a pack

The program loads the pack when it starts and again when a file of it
changes (only while a page is open), validates every field, cleans every
drawing (keeping only the allowed elements and attributes) and the
stylesheet, and keeps the last good pack when a new one has a problem.
The page receives it read-only at two addresses of its own:

- `/theme/bundle.json`: the theme file's fields as validated, an `id`
  that changes with every new version, the pack's `builtin` name (empty
  for a folder), whether it has a stylesheet, and `drawings`: each
  drawing's cleaned content (the markup inside its root `<svg>`) by its
  file name;
- `/theme/theme.css`: the cleaned stylesheet (empty without one);
- `/theme/pics/<name>`: a picture sheet an item names (see "Items made of pictures"), checked and stripped of metadata, served with the type found in the file.

The page's live picture names the pack in use (`app.theme`: `id`,
`name`, `builtin`, and `problem` while a broken pack is held back), so an
open page picks up a new version at once.
