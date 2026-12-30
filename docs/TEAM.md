# Configure your team

> **Not drawn any more.** The Agents page shows the agents of the work feed, never the bots, teams and projects of this configuration; the settings below are still read and checked, but no page draws them.

Argus draws the team you describe in one configuration file: who
the bots are, who reports to whom, how they are grouped, and what each one
wears. This page walks through it step by step. Every setting is listed in
[CONFIGURATION.md](CONFIGURATION.md); how the looks themselves are made is
in [THEMES.md](THEMES.md).

Your file lives in your own configuration folder (on macOS
`~/Library/Application Support/agent-monitor/config.json`), never in this
repository. Try the built-in invented teams first if you like:

```sh
agent-monitor -example solo     # one bot on its own
agent-monitor -example studio   # a coordinator and three projects
```

## Bots

Each bot is one entry of `bots`:

```json
{ "id": "nova", "name": "Nova", "role": "builder",
  "description": "Builds the new pages.", "model": "Medium model, medium effort" }
```

- `id` is the bot's unique id (letters, digits, `.`, `-`, `_`). It is also
  the name of the bot's folder under Orca's bots folder unless `folder`
  says otherwise.
- `name` is the bot's display name; with the `orca` source the name Orca
  gives wins.
- `role`, `description` and `model` are free text; no page shows them.
  The role's words also choose the bot's look (see [Looks](#looks)).

## The tree: parents

Every bot but one names its `parent`, the bot it reports to. The one
without a parent is the top of the tree. The parents must not form a loop.

```json
"bots": [
  { "id": "helm", "name": "Helm", "role": "coordinator" },
  { "id": "nova", "name": "Nova", "parent": "helm", "role": "builder" }
]
```

No page draws this tree: the Agents page shows the agents of the work
feed.

## Teams

A team key (`team`, short and lower case) groups bots. Give a team a label
and a colour in `teams`; without an entry it is labelled with its key and
gets a colour from a built-in palette. No page shows them.

```json
"teams": [ { "key": "north", "label": "North", "color": "#f6a560" } ],
"bots": [
  { "id": "helm", "name": "Helm", "role": "coordinator" },
  { "id": "north", "name": "North", "parent": "helm", "role": "manager", "team": "north" },
  { "id": "north-hand", "name": "North Hand", "parent": "north", "role": "builder", "team": "north" }
]
```

## Projects

When the bots under the top bot work in projects, describe each project
once under `projects` and let its bots name it with `project`. A project is
a chip of the PR previews' project filter (for the drafts of its `repos`)
and, under the Slimes look, a dot in its colour round the top slime.

```json
"projects": [ { "key": "orchard", "label": "Orchard", "about": "fruit stand app", "color": "#4fd1c5" } ],
"bots": [
  { "id": "helm", "name": "Helm", "role": "coordinator" },
  { "id": "pippin", "name": "Pippin", "parent": "helm", "project": "orchard", "role": "builder" },
  { "id": "bramley", "name": "Bramley", "parent": "helm", "project": "orchard", "role": "reviewer" }
]
```

The rules: a bot of a project has the top bot as its parent and no bots
under it, and it has no `team` of its own (its project is its team); every
listed project is used by a bot; the top bot belongs to no project.

### Parts

A project may be split into parts, for example a product's website, app and
manual. Each bot of a split project names its `part`:

```json
"projects": [ { "key": "delta", "label": "Delta", "color": "#39c5bb",
                "parts": [ { "key": "web", "label": "Web" }, { "key": "app", "label": "App" }, { "key": "docs", "label": "Docs" } ] } ],
"bots": [
  { "id": "helm", "name": "Helm", "role": "coordinator" },
  { "id": "tail", "name": "Tail", "parent": "helm", "project": "delta", "part": "web", "role": "builder" },
  { "id": "spar", "name": "Spar", "parent": "helm", "project": "delta", "part": "app", "role": "builder" },
  { "id": "bridle", "name": "Bridle", "parent": "helm", "project": "delta", "part": "docs", "role": "reviewer" }
]
```

A part may have its own `about`, `color` and `emblem`; without them it takes
the project's.

### Bots outside projects

A bot directly under the top bot may belong to no project. Give it a `team`
if it should have one.

```json
{ "id": "keeper", "name": "Keeper", "parent": "helm", "role": "archivist", "team": "records" }
```

## Looks

What each bot's slime would wear comes from the theme pack the
configuration chooses (see [Selecting a theme](#selecting-a-theme)); no page
draws a configured bot now (the slimes of the Agents page are the agents of
the work feed), and `agent-monitor print` shows the looks. A bot may name its own
`item`: an item of the theme, or up to three joined by `+`
(`"hat+lantern"`). Usually you leave it out and let the theme's `looks`
choose, by the bot's place and its role words (any case, anywhere in the
role):

1. **A bot of a project** wears its project's **emblem** (or its part's)
   together with the **role marker** its role words pick, for example a
   mushroom with a pinwheel for a builder and the same mushroom with a bell
   for a reviewer. Set the emblem once per project (or part):

   ```json
   { "key": "orchard", "label": "Orchard", "emblem": "mushroom" }
   ```

   The emblem must be one the theme offers (its `looks.emblems`, or an
   alias of one); `agent-monitor check` lists them. Without an emblem the
   bot wears only its marker; with neither it wears what its role words
   pick from the theme's roles (as in 3).
2. **The top bot of a setup with projects** wears the theme's top look,
   for example a ring with a dot per project in the project's colour; when
   the theme has none, what its role words pick from the theme's roles.
3. **Any other bot** wears the item its role words pick from the theme's
   roles, for example a beret for a "lead" or a "manager".

The built-in `example` theme offers the emblems `mushroom`, `cloud` and
`lantern`, the markers `pinwheel` (worker, builder) and `bell` (reviewer),
the top look `moons` and the role look `beret` (lead, manager). The
built-in `default` theme has role looks only: `star` (lead, manager), `gear`
(builder, worker) and `glasses` (reviewer); the Agents diagram deals `star`,
`sprig`, `hardhat` and `glasses` to its coordinators. `agent-monitor print`
shows the look every bot ends up with.

## Selecting a theme

```json
"theme": { "builtin": "example" }
```

chooses a pack built into the program (`default` or `example`);

```json
"theme": { "dir": "~/my-theme" }
```

chooses your own pack in a folder (see [THEMES.md](THEMES.md) to make
one). Without a `theme` setting the built-in `default` is used. A change
applies while the monitor runs, without a restart; a pack with a problem
keeps the last good one in use and the page says why.

## A complete example

An invented team: a coordinator, two projects (one split into three parts),
a manager with one bot, and a bot of the top bot with no project, in the
built-in example theme.

```json
{
  "version": 1,
  "source": { "kind": "demo" },
  "theme": { "builtin": "example" },
  "teams": [
    { "key": "core", "label": "Coordination", "color": "#c4a7e7" },
    { "key": "north", "label": "North", "color": "#a371f7" },
    { "key": "records", "label": "Records", "color": "#8b949e" }
  ],
  "projects": [
    { "key": "orchard", "label": "Orchard", "about": "fruit stand app", "color": "#4fd1c5", "emblem": "mushroom" },
    { "key": "delta", "label": "Delta", "about": "boat shop", "color": "#39c5bb", "emblem": "cloud",
      "parts": [ { "key": "web", "label": "Web", "about": "boat shop website" },
                 { "key": "app", "label": "App", "about": "boat shop app", "emblem": "lantern" },
                 { "key": "docs", "label": "Docs", "about": "boat shop manual" } ] }
  ],
  "bots": [
    { "id": "helm", "name": "Helm", "role": "coordinator", "team": "core",
      "description": "Hands every request to the right place.", "model": "Large model, high effort" },
    { "id": "pippin", "name": "Pippin", "parent": "helm", "project": "orchard", "role": "builder" },
    { "id": "russet", "name": "Russet", "parent": "helm", "project": "orchard", "role": "builder" },
    { "id": "bramley", "name": "Bramley", "parent": "helm", "project": "orchard", "role": "reviewer" },
    { "id": "tail", "name": "Tail", "parent": "helm", "project": "delta", "part": "web", "role": "builder" },
    { "id": "spar", "name": "Spar", "parent": "helm", "project": "delta", "part": "app", "role": "reviewer" },
    { "id": "bridle", "name": "Bridle", "parent": "helm", "project": "delta", "part": "docs", "role": "builder" },
    { "id": "north", "name": "North", "parent": "helm", "role": "manager", "team": "north" },
    { "id": "north-hand", "name": "North Hand", "parent": "north", "role": "builder", "team": "north", "item": "lantern" },
    { "id": "keeper", "name": "Keeper", "parent": "helm", "role": "archivist", "team": "records" }
  ]
}
```

Here Helm wears `moons`, Pippin and Russet `mushroom+pinwheel`, Bramley
`mushroom+bell`, Tail and Bridle `cloud+pinwheel`, Spar `lantern+bell` (its
part's own emblem), North the `beret` of a manager and North Hand its own
`lantern`. Keeper wears nothing: no role look of the theme matches
"archivist".
Save it as a file and run `agent-monitor check -config <file>`, then
`agent-monitor -config <file>`.
