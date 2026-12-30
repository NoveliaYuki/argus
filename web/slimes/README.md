# Slimes

The slimes are a **library**: the engine that draws and animates them, the
designs they wear, and one page that shows all of them. Nothing here is a
view of the app's own, and the app does not show every design: it takes what
it needs.

- The **Slimes mode of the Agents page** uses this library. It is the Agents
  canvas itself drawn with the engine (`web/v3/slime-skin.js`,
  `web/v3/canvas.js`): the same agents, layout and connections as the
  Professional boxes, every agent its slime. Which agents there are comes from
  the work feed and nothing else; the looks come from the theme pack (a role's
  look, the logo's item for the top lane). A click on a slime makes it
  jump with hearts and opens nothing; a click elsewhere on its box opens the
  task document and worker details, the same as a Professional box.
- The **library page** shows every design and animation side by side, live,
  from the same engine. It is not in the left bar and nothing links to it; open
  it by its address, `#/slimes-catalogue`.
- Not here any more: the old tree of bots (one slime per bot of the
  configuration), with everything that belonged to that view alone. The history
  of the repository has it.

```
web/slimes/
  engine/     what a slime IS: the drawing, the faces, the motion
    mascots.js        live elements and the public face (global `Mascots`)
    mascot-art.js       moods, body and faces
    mascot-pack.js      the theme pack in use
    mascot-markup.js    a slime's SVG
    mascot-motion.js    face fade, turning parts, springs
    mascot-pointer.js   hit tests and eyes
    mascot-jump.js      the path of a jump
    mascot-click.js     a click and its hearts
    mascot-drink.js     drinking
    mascots.css       mood switching and the motion keyframes
    pictures.js       items made of sprite-sheet pictures
    gl.js             standing slimes painted on one canvas (global `MascotGL`)
    gl-sample.js        their movements, sampled into tables
    gl-parts.js         a drawing taken apart into what moves and what is painted
    gl-read.js          both, read on a hidden copy
    gl-paint.js         the parts painted into a texture
    gl-shaders.js       the programs and buffers of a canvas
    gl-compose.js       one slime put together at a moment
    gl-draw.js          a frame: slimes, spinners, badges
    gl-canvas.js        the canvases and their places
    gl-take.js          which slime is read or painted next
    outfit-pack.js    what the pack says the logo wears, and its scenes
    outfit-dress.js   a dressed mascot: worn parts, props' buttons, switches
    outfit-props.js   a prop's click and its drink
    outfit-play.js    the change from one outfit to another
    outfits.js, .css  attach, detach and the public face (global `MascotOutfits`)
  catalogue/  the library page (every design and animation)
    index.js, catalogue.css (fetched only when the page is opened under
    the Slimes look; its address is app/slimes-library.js)
  README.md   this file
```

The **designs** (what a slime wears or holds, the logo and its outfits) are
theme packs, kept in `themes/` at the root of the repository and served at
`/theme/`; they are their own folder and the engine reads them. They are
listed below with the files that hold them.

The longer reference of the engine is [docs/MASCOTS.md](../../docs/MASCOTS.md);
the pack format is [docs/THEMES.md](../../docs/THEMES.md).

## The engine, by design and animation

All in `engine/mascots.js` and the `mascot-*.js` beside it unless another
file is named. Line numbers are not
given (they move); search for the function.

### Body and faces

| What | Where |
| --- | --- |
| Body shapes `round` (cards) and `flat` (the logo): the outline points, the gradient, the shadow | `OUTLINE`, `BODY`, `FLAT_BODY`, `body()`, `defs()` |
| The eight moods `working`, `awake`, `sleeping`, `waiting`, `calm`, `happy`, `delighted`, `joyful`, and which face each uses | `MOODS`, `MOOD_FACE`, `FACES`, `normMood()`; faces drawn by `FACE_DRAW` (`eyes()`, `sadEye()`, `happyEyes()`, `openMouth()`, `blush()`, `zzz()`, the tear) |
| Face cross-fade (300 ms) and the motion tempo of each mood | `applyFace()`; `mascots.css` `.m-face-*`, `m-breathe`, `m-breathe-work`, `m-breathe-sad`, `m-breathe-happy` |
| The "z" of sleep and the waiting tear | `mascots.css` `m-z`, `m-tear`; `zPath()`, `zzz()` |
| Eyes that follow the pointer, the face that leans, idle look | `updateEyes()`, `lookTick()`, `leanFace()`; `mascots.css` `--m-lx`, `--m-ly` |
| Breathing speed and phase per slime (the seed) | `hash()`, `create()` (`--m-phase`) |

### Hover, click, hearts

| What | Where |
| --- | --- |
| Hit test: only the drawn slime reacts | `hitTest()`, `hitShapes()`, `HIT_SEL`, `isOver()` |
| Hover: happy face and the hover hop (`m-hop`), the happy bounce that goes on while the pointer stays | `setOver()`, `hovers()`, `ensureListener()`; `mascots.css` `m-hop` |
| Click: the jump (squash, leap, tilt, second hop, rocking), measured from the original | `celebrate()`, `JUMP_ROWS`, `CLICK_ROWS`, `FLOOR_PATH`, `jumpFrames()`, `shadowFrames()`, `posesOfJump()` |
| The logo's own, lower jump with two hearts and two sparkles | `LOGO_*` tables, `logoJumpFrames()`, `popLogo()` |
| The four hearts of a click, along the body's top | `popHearts()`, `HEART*`, `jumpEdge()` (kept inside the page) |
| Item-assisted jumps (higher, with beats and a glide) | `assistOf()`, `assistPlan()`, `launchAssist()` |
| Drinking (a prop's drink: lean, pursed mouth, swallows) | `drink()`, `stopDrink()`, `setSip()` |
| Reduced motion: a short squash and still hearts | every function above checks `prefers-reduced-motion`; `mascots.css` |

### Items, companions, spring

| What | Where |
| --- | --- |
| Item kinds `worn`, `held`, `ground`, `companion`, `independent` and their layers | `layersOf()`, `SLOTS`, `placeOf()`, `partMarkup()` |
| Several items at once (`hat+pinwheel`), aliases, role looks | `partsOf()`, `itemOf()`, `resolveItem()`; the pack's `aliases` and `looks` |
| A companion's spring: it follows the head with a lag and a settle | `springSpec()`, `springOf()`, `springStep()` |
| Floating parts (`float`, `follow`, `states`), spinning (`spin`), orbit (`orbit`, the dots of a project) | `themeRules()`, `spinParts()`, `orbitMarkup()`, `setOrbit()`; `mascots.css` `m-float`, `m-spin-turn`, `m-orbit` |
| Picture items: a sprite-sheet clip per state (`sleep`, `wake`, `idle`, `fly`, `land`) | `pictures.js`: `markup()`, `attach()`, `step()`, `tick()`, `staticFrame()`; `mascots.css` `m-pic-breathe` |
| Room for tall items (`--m-reach`, `--m-crest`) | `reachOf()`, `crestOf()`, `measureReach()` |
| The tab icon and static pictures | `svg()`, `dataURL()` |

### The logo's outfits

`engine/outfits.js` and the `outfit-*.js` beside it (+ `outfits.css`): the night, rain, cloudy and sunny outfits,
the props beside the logo that react to a click, and the transitions between
outfits. `attach()`, `wear()`, `play()`, `outfitFor()`, `poke()`, `info()`.
`app/logo-outfits.js` `dressLogo()` applies them on the page by the night
and the weather. The page asks for the engine's files under the Slimes look
alone (`app/theme-boot.js`, and `app/look.js` on a change to it), and so
`v3/slime-skin.js`, `v3/slime-still.js`, `app/logo-outfits.js` and the library
(`app/slimes-start.js`). Their drawings are the pack's `logo/` folder.

## The designs, in the theme packs (`themes/`)

Served at `/theme/`; each folder is a pack (`theme.json`, `items/*.svg`,
`logo/*.svg`, `theme.css`).

The public repository ships **empty** built-in packs (`themes/default/` and
`themes/example/`): no slime items, no SVG drawings, no logo outfits, no
roles, and no emblems (`hasSlimes: false`). With a built-in pack active, the
app stays in the Professional look, hides the Slimes option in Settings, and
does not load the slime engine.

Custom packs loaded via `theme.dir` supply their own slime items (`items/*.svg`),
logo outfits (`logo/*.svg`), sprite-sheet clips (`pics/*.png`), and stylesheet
rules (`theme.css`). Once a custom pack defines at least one non-`plain` item
or logo outfit, the server sets `hasSlimes: true` in `/theme/bundle.json` and
enables the Slimes look and library page.

The sprite sheets' checks and the tool that builds them are
`internal/pics` and `cmd/themetool`.

## Special clicks

When a custom theme pack is loaded, every click on a slime or logo prop goes
through the engine's hit-testing and action handlers. A prop's button also
takes Tab and Enter, which do what a click on it does. Items made of pictures
are never painted by the canvas: they are clicked as their own drawings. A
slime takes no keyboard focus of its own: Enter on its focused card opens the
details. `web/clicks_test.go` verifies that any design, worn part, or prop
shipped in a built-in pack is documented in this section with a row of the form
``| `<pack>/<name>` | ... |``. Because the built-in `default` and `example`
packs ship empty in the public repository, there are no built-in entries to
list here.

## Tests that guard them

`test/mascots/` compares the engine picture by picture with reference
renders and builds against each other. `test/browser/library.mjs` opens the
library page and checks every tile, hover, click, the logo's outfits and
reduced motion; `slimes.mjs` checks the Slimes mode of the Agents page.
`make browser-check AREA=library,slimes`.
