# Mascot comparison tools

Two development tools that compare pictures; neither is part of
`make check` or `make browser-check`. Needs Node 22+ and Chrome. Both take
their inputs from outside the repository (reference renders, two built
binaries) and say so when they are missing.

- `pixels.mjs`: compares the mascots and the logo with a folder of
  reference renders (`--reference DIR --map FILE`, `--theme`
  names the pack the references wear).
- `compare.mjs`: compares two builds frame by frame on a virtual clock
  (`--before BIN --before-config FILE ...`), to show that a change of the
  engine, or a move of art into a pack, changes nothing a person can see.
- `pack.mjs`: reads a theme pack folder the way the program would, for
  both tools.

Both start Chrome and the programs through the browser checks' `Guard`, so
they follow the same cleanup rules: whatever the way they end, what they
started is stopped and their temporary folder removed, and the next start
sweeps what a SIGKILL left (see [test/browser/README.md](../browser/README.md)).

See [docs/MASCOTS.md](../../docs/MASCOTS.md) and
[docs/ARCHITECTURE.md](../../docs/ARCHITECTURE.md#browser-checks).
