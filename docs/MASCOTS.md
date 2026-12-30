# Mascots

The slime character, its faces, its moods and all its motion, drawn as SVG
by a small dependency-free script. The slime is a soft, wide dome of white
jelly resting on the floor, with a thin bluish outline, a glossy highlight
up left, bluish lower shading and a dark contact shadow. Its look and
motion are matched to reference renders of the original application with
a pixel-difference check (see "Matching the reference" below).

Everything a slime **wears or has around it** (items on the head, things
it holds, things on the floor beside it, companions, things floating on
their own, the logo's look and its outfits) comes from the **theme pack**
in use, which the program serves read-only at `/theme/` (see
[THEMES.md](THEMES.md) for the format). This engine only
reads the pack's data and its cleaned drawings, places every part by its
kind and layer and makes the declared motion itself; no code ever comes
from a pack.

The files are in `web/slimes/engine/` and are served by the program at
`/slimes/engine/` (the product: nothing else is there; the Slimes view and
its catalogue of every design are in `web/slimes/`, see its README):

| File | What it is |
| --- | --- |
| `mascots.js` | The engine's live elements and public face. Defines the global `Mascots`; loads after the files below. |
| `mascot-art.js` | The slime's own drawing: moods, body and faces. |
| `mascot-pack.js` | The theme pack in use, the style rules of its motion, the looks its items make. |
| `mascot-markup.js` | A slime's SVG: its items layer by layer, and how far they reach out of the box. |
| `mascot-motion.js` | The face's cross-fade, turning parts, companions on their springs. |
| `mascot-pointer.js` | Hover and click hit tests, and the eyes that follow the pointer. |
| `mascot-jump.js` | The path of a click's jump: plain, the logo's, and an item's assisted one. |
| `mascot-click.js` | The press, the jump it starts and the hearts. |
| `mascot-drink.js` | A drink brought to the mouth. |
| `mascots.css` | Mood switching and all motion of the slime (transform and opacity only). |
| `outfits.js`, `outfits.css` | The logo's outfits from the pack (below): `attach`, `detach` and the public face; loads after the four files below. |
| `outfit-pack.js` | What the pack says the logo wears, and the scenes of its changes. |
| `outfit-dress.js` | A dressed mascot: its worn parts, the props' buttons and switches. |
| `outfit-props.js` | A prop's click and its drink. |
| `outfit-play.js` | The change from one outfit to another. |

## Loading

```html
<link rel="stylesheet" href="slimes/engine/mascots.css">
<script src="slimes/engine/mascot-art.js"></script>
<script src="slimes/engine/mascot-pack.js"></script>
<script src="slimes/engine/mascot-markup.js"></script>
<script src="slimes/engine/mascot-motion.js"></script>
<script src="slimes/engine/mascot-pointer.js"></script>
<script src="slimes/engine/mascot-jump.js"></script>
<script src="slimes/engine/mascot-click.js"></script>
<script src="slimes/engine/mascot-drink.js"></script>
<script src="slimes/engine/mascots.js"></script>
```

and, for the logo's outfits (see [below](#the-logos-outfits)), after them:

```html
<link rel="stylesheet" href="slimes/engine/outfits.css">
<script src="slimes/engine/outfit-pack.js"></script>
<script src="slimes/engine/outfit-dress.js"></script>
<script src="slimes/engine/outfit-props.js"></script>
<script src="slimes/engine/outfit-play.js"></script>
<script src="slimes/engine/outfits.js"></script>
```

They are classic scripts, loaded in this order (`app/theme-boot.js` holds it
for the page, with the picture items and the canvas of the standing slimes,
which are optional), so it also works when your own code is an ES module
(use `window.Mascots`). As it loads it fetches the pack from `/theme/`
(`bundle.json`; an absolute path, so the engine may live in any folder) and adds the pack's stylesheet (`theme.css`) to
the page; `Mascots.ready` is a promise that settles once that was tried
(true when a pack arrived). Slimes created before simply show no items and
are drawn anew when the pack arrives; a page opened from disk gets no pack.
The generated markup has no inline `style` attributes and no scripts; it
sets styles only through `element.style.setProperty` (CSS custom
properties, the place of a hidden drawing it measures items in, the
spring offset of the companions) and keeps the motion the pack declares
as data in a style sheet of its own (CSSOM), so it runs under a strict
Content-Security-Policy (`script-src 'self'; style-src 'self'`). Only
`Mascots.dataURL()` needs `img-src data:` if you use it for the tab icon.

```js
await Mascots.ready;                  // the pack has been tried
Mascots.theme();                      // {id, name, about, builtin, logo, items} or null
Mascots.logoItem();                   // the logo's item ('none' without a pack)
Mascots.loadTheme(url);               // fetch another bundle and take it into use
Mascots.useTheme(bundle);             // take a bundle object into use
document.addEventListener('mascotstheme', (e) => { /* a new pack: e.detail.id */ });
```

A new pack draws every slime on the page anew (`mascotstheme` is fired
afterwards, so a container can measure again).

## Creating a mascot

```js
const el = Mascots.create({
  item: 'hat',         // an item of the pack or an alias, or up to three joined by '+'
                       // ('hat+pinwheel'); unknown -> 'none'
  mood: 'working',     // see moods below; unknown -> 'awake'
  size: 72,            // px number or any CSS length; the whole 120x120 drawing box
  seed: 'bot-id',      // optional: fixes this mascot's breathing speed and phase
  label: 'Ada, working', // optional aria-label (default: "<Item> mascot, <mood>")
  interactive: true,   // happy face on hover, jump on click (default true)
  keepsFace: false,    // hover and click move it as ever and leave its mood's face (the sad slimes)
  followPointer: true, // open eyes follow the pointer, quickly (about 100 ms to nine tenths of the
                       // way, no overshoot; without animated travel under reduced motion);
                       // shut or undrawn eyes do not. The slimes of the agents canvas set false (default true)
  lean: false,         // the whole body leans toward the pointer (the logo)
  shape: 'flat',       // optional: the logo's flatter body ('round' or 'flat'; default: the item's)
  jump: 'logo',        // optional: the logo's own, lower jump (default: the card's leap)
  color: '#39c5bb',    // optional: the project's colour (var(--project) in the pack's drawings)
  orbit: [{ key: 'p1', color: '#39c5bb' }], // optional: one dot per project for an item with an orbit
  onClick: (e) => {}   // optional: the slime itself was clicked
});
card.appendChild(el);
```

The element is a `div.mascot` with `role="img"`. The body fills most of
the box (x 9..108, top at y 25, floor at y 106 of the 120 box; the logo's
body is flatter, see "The logo's body"); items may reach out of the box
and the "z" letters float up to its top right. Give each bot a stable
`seed` (its id) so the mascots never breathe in step and keep their
rhythm across re-renders.

**Room for tall items.** Every mascot element carries `--m-reach`: how
many units of its 120 box its items reach above the box (outline
included; measured once per item in a hidden drawing, set on each render),
and `--m-crest`: the highest drawn point of the slime with its items, in
the box's units (negative above the box; outline, the drawings a part has
for other states and the rise of parts that bob included; parts on the
ground and independent ones are left out, they do not rise with the hop).
A container that has little room above the box sets `--m-room` (units of
room above the box) on the element; the rise of the hover hop and of the
happy bounce is then made smaller (`--m-hop` and `--m-bounce` in
`mascots.css`), so the item never leaves the container; the squashes,
which only lower the slime, always play in full.

## Hover, click and the hit test

Reactions start only over the slime's drawn **resting** shape (body and
items, with about 2 px tolerance; also the parts drawn outside the box,
such as a companion beside the head or something standing on the floor),
never over the empty parts of its box, so they never flicker while the
slime moves. A part that trails the hop can move away from under a still
pointer: the hover then holds while the pointer stays over its resting
place, and every move of the pointer elsewhere on the page judges it
again; leaving the window ends it:

- pointer over the slime: the happy face (closed "∩ ∩" eyes, small open
  smile) and the original's hover hop, held for as long as the pointer
  stays; the element gets the classes `m-over` (and the hand cursor),
  `m-hover` and, as the pointer arrives, `m-hop` meanwhile (below). The
  hover starts on the resting shape; once on, it also holds off that shape
  where something of the slime is painted under the pointer, within the
  click's own 2 px, or was up to half a second before, so a part the hop
  lifts can be followed and clicked. The near misses a page may give a click
  do not count: beside what is painted the hover ends, also on a card's
  words, a line, a badge or a control. Such a hold is looked at again every
  tenth of a second, so it ends under a resting pointer too once the part has
  gone. A click with near misses still counts where the hop had the slime
  when the hover ended, for half a second, so a press close beside a raised
  part jumps;
- click on the slime: the jump with hearts (below), then a bubbling
  `mascotclick` event on the element (`event.detail.originalEvent` is the
  click) and the `onClick` callback. The click itself still bubbles on
  unless `onClick` stops it. The Agents canvas stops it: there a click on
  the slime only jumps with hearts, and a click elsewhere on its box opens
  the task document, with no reaction.

```js
Mascots.hitTest(el, clientX, clientY);       // true over the slime (2 px tolerance)
Mascots.hitTest(el, clientX, clientY, 0);    // exact
Mascots.isOver(el);                          // the pointer is over the slime now
card.addEventListener('mascotclick', (e) => { /* the slime was clicked */ });
```

A container can use `hitTest` to decide its own cursor or to tell a click
on the slime from a click elsewhere.

The **hover hop** is the original's, row for row (measured every 1/30 s
about the middle of the body's floor line; `m-hop` in `mascots.css`):
a quick squash (about 1.09 wide and 0.87 tall at 50–100 ms), a
stretch-hop up (0.88 wide, 1.18 tall, about 10 units up at 233 ms), a
small landing squash (about 400 ms), settled by about 630 ms; then, for
as long as the pointer stays, a soft happy bounce from rest (about 4
units up, 1.08 tall) every 1.1 s. There is no tilt. The face changes on
the same event, so its cross-fade runs during the squash and the change
reads as immediate. The hop plays once per arrival of the pointer; a
slime that stays hovered after a click jump bounces on from rest without a
second hop.

The **jump** is the original's, row for row: the pose of the body was
measured every 1/30 s about the middle of its floor line (`CLICK_ROWS`
in `mascot-jump.js`: sideways shift, width, height and tilt), and the path
of the body's floor every 25 ms (`FLOOR_PATH`: how far its lowest light
pixel row is above its resting floor, in body widths, measured on the
original's frames with the `jump25` part of the pixel check below; the
slow settling after the second hop was made non-increasing, smoothing a
rise of 0.003 there). Between the measured
rows the floor follows a monotone cubic, which adds no bump and no dip of
its own; the middle of the floor line is lifted by that rise plus the
depth the scaled, tilted body reaches below it (a tilted body touches the
ground with a corner), so the body's bottom follows the path exactly and
rolls on the ground while it rocks. Keyframes are 60 per second plus one
wherever the tilt passes through upright. In 1.1 s: a deep squash in
which the jelly sinks a little below its floor (1.35 wide, 0.61 tall
near 133 ms, its bottom about 0.06 body widths down), a leap with a strong
stretch (up to 1.46 tall) while tilting to one side (about −15 degrees
near 300 ms, the top to the left) and swinging the other way near the
top (about +11 degrees near 433 ms), with the body swaying a few units
sideways against the tilt, its floor rising in one smooth arc from about
165 ms to about 0.53 body widths near 450 ms, landing near 580 ms with a
squash that sinks it again (1.22 wide, 0.74 tall near 600 ms, about 0.03
down), a second hop of about 0.065 body widths near 750 ms, a slow
settling (about 0.013 up until near 975 ms) and a damped rocking (about
−3, +4, −1 degrees). Scale and tilt are about the middle of the floor
line and the worn item turns with the head; the parts on the floor stay
where they are and the companions follow on their springs (see "The
theme pack's items" below). (An earlier fit lifted the
floor so that the top of the drawing followed the reference's table of
the drawing's top edge, which made the body rise too fast, dip in mid air
and hop too high after landing; a second one followed a table that cut
the thin lowest rows of the body, without the sinks and with half the
second hop.) The breathing (or
the hover bounce) eases out at the start and holds still while the jump
owns the pose, then eases back in. The shadow follows the body sideways
and in width, and shrinks and fades while the slime is off the floor. The
face is happy throughout (a sleeping
or waiting slime wakes up for it and then returns to its face). Four
hearts follow the jump (below); never
more than four exist per slime, each is removed when done. A repeated click
restarts the jump from the current pose. It runs with the Web Animations
API (no CSS class to restart), and the mascot is raised (`z-index`) while
jumping so it draws over its neighbours. Under reduced motion there is no
jump: a short squash in place, the hearts and the happy face only.

### The click's hearts

Four hearts pop 110 ms apart and each lives 1250 ms. They are released from
the body's *current* top, not from where the head rests: the engine computes
the path of the body's highest point through the jump it plays (the plain
jump's poses, the assisted jump's plan, the hop of reduced motion; for a
click in the air it blends from the pose the body has), and each heart is one
Web Animation along that path, rising about 36 units and drifting a little
sideways from just above the head (above the highest thing the slime wears
on its head, measured from the item's crest), so the leaping body never
passes through them. They are the last thing in the slime's drawing, so they
are above the item, anything it wears behind or above the head, and companions; they stay above the body's
top edge and so never over the face; each is about a quarter of the body's
width (a tiny slime's are drawn up to 2.2 times larger so that
they read); they pop in over the first 6 % of their life, keep their full
colour (pink fill, darker pink outline) until 70 % and fade only after that.
They are made on the frame after the click, when the page has laid out what
the click opened, and their path is kept inside what the page shows: the top
bar (`data-jump-ceiling`), the edge of any clipping
ancestor and the viewport, so they are never clipped or
hidden. The assisted jump keeps its body further below the page's edge when
its item reaches high (`HEADROOM`, the item's crest and room for the hearts).
An ordinary jump is the original's and is not capped. Reduced motion: one
still cluster of hearts above the head for the same time (following the body's
hop when the item assists the jump). The logo's own pops (two hearts and two
sparkles) are unchanged. A frame-by-frame check measures every
25 ms of a real click's jump (see docs/ARCHITECTURE.md).

A worn item with a `jump` assist (docs/THEMES.md) replaces the leap by a
higher, longer one: the same crouch and take-off, one boost for each of
the item's beats on the way up, a hover and a glide, then the plain
landing (shifted in time). `assistPlan` in mascot-jump.js builds its keyframes
the same way as the plain jump's (a monotone path of the floor, the pose
of every frame, the pivot lifted by the posed body's reach); the plain
jump's keyframes are not touched by it (the browser check keeps their
hash). It animates `--m-air`, `--m-beat`, `--m-glide` and `--m-land` on
the slime for the item's own animation, and under reduced motion plays one
plain hop.

The **logo's jump** (`jump: 'logo'`) is its own, as on the original: the
same squash and stretch, but about the body's floor and almost without
leaving it, so the logo stays mostly on screen. The top of its head rises
about 25 px on the 54 px logo, near 380 ms (the card's leap would lift it
about 53 px, out of the window). It
takes off a little later than a card's slime (`LOGO_TIME`) and wobbles
while stretched (`LOGO_TILT`: the top leans left, then right), fitted to
frames of the original's logo jump with the pixel check below. Its floor
follows the bots' floor path at its own height (`LOGO_ARC`, 0.08 of the
bots' rise, at the card's time of each frame): the same one smooth arc,
about 2 px at its top near 470 ms, a tiny sink into the bar in the
squashes and a tiny second hop. It has the bots'
sideways character at its own height: its body sways against the tilt in
the air (`LOGO_SWAY`) and it rocks about −3, +4, −1 degrees after
landing, at the bots' times mapped by `LOGO_TIME`. Its hover hop and
bounce hold still while it jumps, so the jump is the same height wherever
the bounce was at the click. Instead of four hearts it pops two
small hearts and two sparkles around its head, which hardly rise and are
gone within about 700 ms, so they stay near the top bar.

## Face changes

Every change of face (any mood to any mood, hover in and out, the click
reaction and its return, the logo's mood changes) cross-fades the whole old
face out and the whole new face in at the same time, as one unit each,
over **300 ms** with `cubic-bezier(0.2, 0.7, 0.2, 1)` (fast start, soft
end), as the original does: about half of the change shows after 40 ms,
most of it after 100 ms, and the old face is gone by 300 ms. Each face is
one group (`.m-face-<face>`) holding its cheeks, its eyes with their
pointer-following pupils, lids, brows, mouth and tear, so no part changes
on its own; the sleeping "z" (outside the body, beside the head) fade with
their face on the same curve, and the tear and the "z" hold still while
their face fades out instead of jumping back. The faces are added to each
other inside one isolated group (`mix-blend-mode: plus-lighter`), so what
two faces share (the cheeks, the closed eyes of the happy faces) stays
exactly as it is during the change instead of dimming halfway, and the
rest dissolves evenly. The body's motion changes to the new mood's at the
same moment. Under reduced motion faces change at once.

## Changing it later

```js
Mascots.setMood(el, 'sleeping'); // faces cross-fade; motion tempo follows the mood
Mascots.setItem(el, 'hat');      // redraws with another item
Mascots.setSize(el, 48);
Mascots.celebrate(el);           // the jump with hearts (what a click on the slime does)
Mascots.getMood(el);             // -> 'sleeping'
Mascots.destroy(el);             // optional: stop tracking before removing it
Mascots.setOrbit(el, [{ key: 'p1', color: '#39c5bb' }]); // the dots of an item with an orbit
Mascots.wears(el, 'hat');        // whether the mascot (or a look: 'hat+pinwheel') wears an item
Mascots.drink(el, { at: 0, reach: 400, hold: 900, back: 400, lean: 5, swallows: [600], rate: 1 });
                                 // its part of a drink (below); returns {touch, leave, end, mouth, seek, setRate}
Mascots.stopDrink(el);           // ends it at once (stopDrink(el, true): the lean eases back)
Mascots.sipping(el);             // whether the drinking face shows
Mascots.mouth(el, 5);            // the pursed mouth's middle under a lean of 5 degrees, box units
```

**Drinking** (a theme pack's prop asks for it through
`outfits.js`). Times are ms from the call: the drink sets off at `at`,
touches the mouth at `at + reach`, leaves it after `hold` and is back
after `back`. Meanwhile the slime leans `lean` degrees toward +x (negative:
toward -x) as a shear of the body about the middle of its floor, in the
group `.m-drink` around the jump group, so the floor never moves; its
breathing eases to rest by the touch and back in after the leave (one Web
Animation on `.m-bob` with implicit first and last keyframes); each
swallow is a 240 ms pulse, a little wider about the body's middle line,
so the mouth stays put; the pointer's lean is set aside (`m-drinking`
on the mascot). The drinking face (`.m-face-drink`: eyes softly closed,
the cheeks, a small round pursed mouth, its middle at (58.8, 86.8)) shows
while the mascot carries `m-sip`, from 150 ms before the touch until the
leave, over any face but the click's, and changes with the usual 300 ms
cross-fade; the "z" fade with it. Under reduced motion it touches at once
for `hold` ms, with no lean and no swallow.

Removed elements are dropped from pointer tracking automatically; `destroy`
just does it at once. To pause all motion (for example while the page is
hidden) add the class `m-paused` to a mascot.

## Moods

| Mood | Face | Motion |
| --- | --- | --- |
| `working` | big round dark eyes (a bluish shade low in them, a big highlight up right, a small one down left), small smile | livelier breathing plus a small bounce |
| `awake` | same face | normal breathing |
| `sleeping` | closed curved eyes, calm smile, floating "z" | slow breathing |
| `waiting` | worried slanted brows, flatter eyes looking up, small frown, fainter and lower cheeks, a tear that runs down now and then | a bit slower |
| `calm` | the working face (as on the original) | normal |
| `happy` | closed smiling "∩ ∩" eyes, open smile with a flat upper edge (hover) | normal |
| `delighted` | the happy face with stronger cheeks | normal |
| `joyful` | the happy face with stronger cheeks (the jump) | normal |
| (drinking) | eyes softly closed, the cheeks, a small round pursed mouth: not a mood, shown over the mood's face while a drink touches the mouth (`Mascots.drink`) | rests, leans toward the drink, swallows |

Squeezed "> <" eyes are never drawn (the browser checks look for them).

Aliases: `busy` = working, `idle` = sleeping, `sad` / `worried` = waiting,
`unknown` = calm.

Suggested use: bot status Working -> `working`, Sleeping/idle -> `sleeping`,
Waiting -> `waiting`, Unknown -> `unknown`. The logo: `calm` when all is
quiet, `working` while any bot works, `waiting` (worried) while the live
connection is down, `sleeping` from 21:00 to 08:00; `happy` / `waiting` for
the optional weather mood. Hover over the slime always shows `happy`, a
click on it `joyful` with the jump and hearts, then the mascot returns to
its mood. The logo is created with `lean: true`: while awake its whole body
leans a few units toward the pointer and tilts by at most 4 degrees,
smoothly, and settles back when the pointer leaves the window.

## The theme pack's items

Every item comes from the pack (its `items`, see
[THEMES.md](THEMES.md)): a name, a label, a **kind**, one
to eight **parts** (drawings, or an orbit of dots), and optionally how it
is placed and how it moves. A look is one item, or up to three worn
together joined by `+` (a project's emblem and a role marker: what the
program's `looks` give a bot of a project); unknown names and repeats are
left out (`Mascots.resolveItem('hat+bogus')` is `'hat'`), aliases of the
pack work. Each part of an item is drawn in the box's own units, or placed
by the item's `place` (its anchor put at the body's anchor, the middle of
its floor (58.8, 106), moved by `at`, scaled by `scale`); every drawing
gets ids of its own for every slime, and `var(--project)` in it becomes
the slime's project colour (`color`, else the pack's `projectColor`).

How each part moves depends on its item's kind and the part's layer:

| Kind | Where its parts go | How they move |
| --- | --- | --- |
| `worn`, `held` | `back` (behind the body) or `front`; a part with `bob` in `float` | with the body exactly: the breathing, the hover hop, the jump's tilt and sway; a part with `bob` also floats up and down a little with the breathing |
| `ground` | `groundBack` or `ground`, outside the body's motion | not at all: the slime leaps out of it and lands back; the body may overlap it in the squash |
| `companion` | `freeBack` or `free`, each item in `m-free` (its spring's anchor) and `m-free-bob-<item>` (its own float) | like a pet: one loop of animation frames (the spring loop) finds every frame where the body's motion carries the item's anchor and moves the item toward it as a damped spring of the item's own frequency and damping; so in a hop or a jump it starts rising after the slime, trails below it, overshoots a little and settles. With `keepAbove` the spring never lets the item's lowest point come closer than its gap to the top of the head (the head pushes it up). Its own float plays on top. Under reduced motion it stays at its place. |
| `independent` | `apartBack` or `apart`, in `m-apart` and `m-apart-float-<item>` | on its own: only its float, nothing of the body's motion |

**Roaming.** The parts marked `roams` of an independent item with `roam`
(docs/THEMES.md) form the group `m-roam`, which never takes the pointer. No
page flies it: the item is drawn where its drawings put it.

**Spin.** Elements of an item's drawings marked `data-spin` turn about the
item's `spin.origin`, once in its period times its speed: the speed the
item gives the bot's state (the mood, not a reaction's face: `working`,
`waiting`, `sleeping`, `calm`, `happy`), at least its `hover` speed while
the pointer is over the slime or the item and during the click reaction.
The turn is one CSS animation of one turn in the item's period divided by
its speed: the slime carries the speed as the custom property
`--m-spin-<item>` (1 while the part stands still) and the animation's
duration reads it, so every animation the browser makes (an element drawn
for the first time, a section that was hidden and is shown again, a
changed motion setting) turns at the speed of the state from its first
frame, and an item turns at one speed in every view and at every size.
Every change of speed ramps the playback rate over the item's `ramp` (a
smoothstep) and the part goes on from its angle, so the angle never
jumps; while every turning part stands still the slime has the class
`m-spin-rest` (paused where it stopped). Under reduced motion it never
turns.

**Pointer.** An item with `follow` looks toward the pointer: from the
middle of its element marked `data-follow`, every frame the pointer
moves, the slime gets `--m-ex` and `--m-ey` (units, at most the item's
`range`, full once the pointer is `reach` times the element's size away);
the pack's stylesheet moves the parts with them. While the pointer is out
of the window the slime has `m-away` and they go back to 0; under reduced
motion they still face the pointer, without animated travel.

**Orbit.** A part with `orbit` draws one dot per project (the `orbit`
option, `{key, color}`; keys of letters, digits, `-` and `_`, colours
`#rgb` or `#rrggbb`, anything else grey; at most twelve, at most the
orbit's `max`) on a ring squashed into an ellipse, each dot the pack's
`dot` drawing in its colour with its `trail` behind it; the dots turn
along the ring (`m-orbit`, the orbit's `turn` seconds) and each turns back
so it stays round (`m-odot-spin`). Each dot is `.m-odot` with its
`data-key`. Without projects (a slime drawn outside a setup) it
shows the orbit's `sample` colours.

**States.** A part's `states` drawings show only in their state (the
others hide); an item's `states` set custom properties (`--t-…`) on its
drawings for a state, which the pack's stylesheet uses (and registers
with `@property` to make them change smoothly). The states are
`working` (`data-face="bright"`), `calm`, `waiting` (`sad`), `sleeping`
(`sleep`), `happy` (`happy`, `delighted`), `click` (`joyful`) and `hover`
(`m-hover`). For still pictures (the tab icon) a part may have `still`
drawings per state, used when its live look comes from the stylesheet.

**What the hit test leaves out.** Elements marked `data-hit="no"` (glows,
invisible bounds, hidden flashes) and the drawings of states not shown;
`data-radius` on a group says it is a circle of that radius (for checks).

`Mascots.items()` lists the pack's items with `{name, label, kind}`;
`Mascots.moods` the moods; `Mascots.resolveItem(name)` the look a name or
alias resolves to; `Mascots.aliases` the pack's aliases.

## The logo's body

A mascot whose item has `"body": "flat"` (the pack's logo item; or one
created with `shape: 'flat'`) has the logo's body: the same outline,
flatter (its top lower and its floor higher, as the original's logo), with
the same face.

## Static pictures and the tab icon

```js
const svgText = Mascots.svg(Mascots.logoItem(), 'calm');        // self-contained SVG, one face, no CSS needed
link.href = Mascots.dataURL(Mascots.logoItem(), 'waiting');     // data: URL for <link rel="icon">
```

Static pictures have no motion; a sleeping one shows its "z" still. A
part with `still` drawings shows the one of the face's state.

## Motion and accessibility

- Breathing is a squash and stretch of the body around its base; worn and
  held items ride along by the same amount, so they stay seated.
- Sleeping shows three small, thin, light grey-blue "z" letters up to the
  right of the head, each rising and fading over 3.8 s, started 1.2 s
  apart; the waiting tear runs a 3.4 s cycle.
- Cycle lengths follow the mood, as measured on the original: `calm`,
  `awake` and `sleeping` 6.864 s (rest, then a little taller and
  narrower), `working` 4.118 s (tall on the floor, then round and lifted
  a little), `waiting` 8.112 s (slumped low and wide), and the happy faces
  of hover and the reaction 1.1 s (a quick bounce). Each mascot gets its
  own phase from `seed`.
- Under `prefers-reduced-motion: reduce` every animation and transition
  stops (the pack's too: the rule is the engine's and a pack's stylesheet
  cannot override it), the eyes stop following the pointer and the logo
  does not lean; a click gives only a short squash in place, a still
  cluster of hearts above the head and the happy face; faces still change instantly; companions stay at
  their place.
- The SVG itself is `aria-hidden`; the element carries the label.

## Comparing two builds

`test/mascots/compare.mjs` proves that a change of the engine, or a move
of art into a pack, changes nothing a person can see: it runs two builds
with their configurations, opens the same page in one headless Chrome and
draws the same mascots in both through the page's own `Mascots` and
`MascotOutfits` (on the monitor page, its live stream held and the page
hidden behind the comparison's own stage), with time virtual in both (animation frames, timers,
`performance.now()` and every animation stepped by hand, 1/60 s at a time,
so the companions' springs too land on the same frames), and compares
every frame pixel by pixel: the looks at rest in every mood, the tab
icons, mood changes, spinning parts, an item following the
pointer, the jump and the hover hop every 25 ms, every outfit at rest,
every transition, every prop's click and the logo's jump in every
outfit. Two runs of the same build give 0 differences. `--before-theme DIR` / `--after-theme DIR`
take a pack folder into use in the page for trying an engine before the
program serves packs.

## Matching the reference

`test/mascots/pixels.mjs` compares the mascots with a folder of
reference renders kept outside the repository (and a small JSON file that
says which item each reference wears): it serves `web/` and that folder on
a free 127.0.0.1 port, rebuilds the same card clip in headless Chrome at
the same density and pose (and the click reaction at the same times),
lines the slime up with the reference's (upright from the body's lower
edge, sideways by the best match of the bare lower body; the pictures
are shifted, and the shift is printed: the original holds its slime up
to about a pixel left of ours), and prints, per
image, the mean colour difference and the share of clearly different
pixels inside the card, and for the worn item alone the share of its
pixels that differ and how well the two items' areas overlap; then a
summary per reference name. It also compares the logo in each mood
(placed by the page's own style sheet in a top bar lined up on the bar's
border). The `faces` part freezes a change of face (working to happy) at the
reference's times on our slime at the reference's size, lines each frame's
body up with the reference's (the original's slime bounces meanwhile),
compares them inside the body and prints how far the change has come in
each frame, estimated from the pixels in the same way for both (with the
300 ms curve: 0.46 at 40 ms, 0.83 at 100 ms against the original's 0.48
and 0.84). The `faceparts` part measures the face part by part in every
static reference and in our render of it (each face on its own body,
from the body's lower edge and the middle of its bright span): the eyes
(or lids, or "∩"), their two highlights and their lighter shade, the
worried brows, the mouth, the cheeks and the tear, found from the pixels
in the same way in both pictures; it prints per state the median over all
reference names of each part's place and size, ours beside the
reference's, compares the two face areas pixel by pixel, marks a part
OFF when its centre is more than 1.2 units of the 120 box away, its size
more than 12% off (a highlight: 1.2 units, 20%) or the face area differs
in more than 6% of its pixels, and then exits with status 1. The faces in
`mascot-art.js` were drawn to these measurements (the original's eyes are
wider apart, flat dark with a bluish shade low in them; its lids and "∩"
eyes are short and thick; its open smile is wide with a flat upper edge;
its worried face has flatter eyes, straight brows, fainter cheeks and a
tear that is hidden at rest) and every part is now within those limits
in every state. The `logojump` part renders the logo's jump every 10 ms in the
top bar, lined up on the reference's logo at rest, and prints for each
reference frame the time of ours that matches it best and how well.
The `jump25` part renders the bots' jump at the times of the reference's
frames taken every 25 ms after a real click (3x density, a card about
164 px wide), the slime scaled so that its body is as wide as the
reference's at rest and placed on the same floor; it compares each frame
over the card and the space above it and measures the body's floor (its
lowest light row, to a fraction of a pixel) in both pictures in the same
way, printed as its rise in resting body widths beside `FLOOR_PATH`,
which was derived from these readings of the original. Measured so, our
floor is within about 0.011 of the original's through the whole jump
(the readings after 1.1 s show the original breathing again).
`--parts` picks some of `statics,jump,logo,faces,faceparts,logojump,jump25`. Without a
reference folder it does nothing. `--probe` evaluates an expression in
its page, for measuring; `--out` saves the renders and difference
images.

## The logo's outfits

`outfits.js` and `outfits.css` dress the logo for the night and the
weather with the pack's `logo.outfits` (the built-in `default`
pack has the app's own). They need the mascots' files before them (see
[Loading](#loading)) and change nothing until `attach` is called on a mascot:

```js
const logo = Mascots.create({ item: Mascots.logoItem(), size: 54, lean: true, shape: 'flat', jump: 'logo' });
slot.appendChild(logo);                        // in the page first
MascotOutfits.attach(logo, { tips: 'data' });  // tooltips as data-tip ('title' otherwise)
MascotOutfits.wear(logo, 'night', { animate: false, mood: 'sleeping' }); // at once
MascotOutfits.wear(logo, 'sunny', { mood: 'happy' });   // plays night -> sunny
MascotOutfits.outfitFor(false, 'fog');         // -> 'cloudy' (night, weather condition)
MascotOutfits.play(logo, 'rain', 'night', { rate: 0.25, still: false }); // from `rain` at rest, slowed
MascotOutfits.seek(logo, 600, true);           // a running transition at 600 ms, paused
MascotOutfits.seekProp(logo, 600, true);       // a running prop's click at 600 ms, paused
MascotOutfits.setRate(logo, 0.5);              // what plays now and the next clicks (a transition: play's rate)
MascotOutfits.finish(logo);                    // end a transition at once
MascotOutfits.poke(logo, name);                // a prop's click (MascotOutfits.props lists them)
MascotOutfits.info(logo);                      // {outfit, playing, switches, prop, drink}
MascotOutfits.transitions();                   // the twelve: {from, to, name, ms, face, own, parts}
MascotOutfits.available();                     // the outfits the pack has
MascotOutfits.detach(logo);                    // take everything away again
```

The outfits are `night` (21:00 to 08:00), `rain` (rain, drizzle, snow or a
storm), `cloudy` (cloudy, overcast or fog) and `sunny` (clear), plus
`none`; an outfit the pack leaves out is simply not worn.

**Layers.** The worn parts (`.mo-worn`, one group per outfit) are drawn
inside the mascot's drawing right after the body and its faces, before
its item, so they breathe, hop, jump and lean with the body; the one worn
at rest carries `m-worn`, which the mascot's hit test counts as the slime
(a click on a hat jumps), and the mascot's cached shapes are dropped
(`Mascots.setSize`) when it changes. The mascot's jump group is wrapped in
a group of its own (`.mo-act`) that a transition may stretch, squash or
shiver without touching the mascot's own motion. The props are a sibling
element of the mascot (`.mo-props`, placed exactly over its box, drawing
beyond it, taking no pointer) with one `<button>` over each clickable
prop at the pack's `hit` box, clear of the body: the pointer over a prop
shows the hand and the prop's tooltip and leaves the slime (it is not
hovered), a click there reaches only the prop, never the mascot, and a
click on the slime never reaches a prop. Tab and Enter work on the
buttons. The visible outfit is the mascot's and the layer's `data-outfit`
(`data-outfit-prev` and `data-outfit-playing` while a transition runs), a
switch prop's state `data-switch-<prop>`. A mascot drawn anew gets its
worn parts back (a mutation observer); the layer follows the mascot's
place and size; a new pack dresses it anew in the outfit it wore.

**Transitions.** Each directed change is a scene of the pack's
(`logo.transitions`): steps that move one part (or the body, `act`, or an
effect, `fx.<name>`) from a time for a while through keyframes of
transform and opacity, each a Web Animation with `fill: both` on one
clock, so 0.25x, 0.5x, a seek and an interruption all stay in step; the
face changes at the scene's moment (`face`) through `Mascots.setMood` and
its usual 300 ms cross-fade. Parts a scene leaves out fade plainly, so
nothing of the old outfit stays and nothing of the new one pops in; a
change the pack does not describe is a plain fade (parts move by their
`plainDrop`). A new outfit while one plays ends the running one at once
in its final state first. Under reduced motion every change is one plain
opacity cross-fade of 420 ms with the face at once, the outfits' own idle
motion stops, and a prop's click shows its still moment instead.

**Props.** A prop's click plays its `steps` (classes of its part, about
their `origins`) for its `ms`, at the rate `setRate` last gave; a switch
turns off and on (its parts with `when`, worn ones too, show only in their
state; it is in its `initial` state whenever its outfit comes back, and
its button moves to `hitOff` while it is off). Each click fires a
bubbling `outfitprop` event on the mascot; transitions fire `outfitstart`
and `outfitchange`.

**Drinks.** A prop with `drink` (docs/THEMES.md) is carried to the mouth:
`Mascots.drink` plays the slime's part and says where the mouth is under
the lean; the carried element gets keyframes `translate(m - O) rotate(turn)
translate(O - t)` about its own turning point O, which put the drawing's
point t (`touch`) on the mouth m exactly, with `lift` as an arc on the way;
the props' layer carries `mo-drinking` (the hover lift is set aside). A
click on the slime meanwhile jumps and puts the drink back (200 ms). A
transition's `drink` plays the same from its moment, on the scene's clock
(seek, rate, finish). Under reduced motion the drink stands at the mouth
for its hold and the prop's `still` class shows.

The live page uses it only with `logo.outfits` on (`app/logo-outfits.js`;
see [FEATURES.md](FEATURES.md#the-logos-outfits)). `play`, `seek`,
`seekProp` and `setRate` are there for tools that show the outfits
outside the live page (the program serves none) and for the checks.
