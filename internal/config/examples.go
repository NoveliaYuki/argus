package config

import (
	"sort"

	"agentmonitor/internal/theme"
)

// Built-in example setups. Every name in them is invented. They run with the
// demo source, so they need no files and no orca command.

// ExampleSolo is the name of the smallest example: one bot on its own, in
// the built-in default theme.
const ExampleSolo = "solo"

// ExampleStudio is the name of the example with projects, in the built-in
// example theme (also used in demo mode): a coordinator at the
// top and three projects of different sizes under it.
const ExampleStudio = "studio"

var examples = map[string]func() *Config{
	ExampleSolo:   soloExample,
	ExampleStudio: studioExample,
}

// ExampleNames lists the built-in examples.
func ExampleNames() []string {
	names := make([]string, 0, len(examples))
	for n := range examples {
		names = append(names, n)
	}
	sort.Strings(names)
	return names
}

// Example returns a fresh copy of a built-in example.
func Example(name string) (*Config, bool) {
	f, ok := examples[name]
	if !ok {
		return nil, false
	}
	return f(), true
}

func soloExample() *Config {
	return &Config{
		Version: Version,
		Source:  Source{Kind: SourceDemo, Seed: 3},
		Bots: []Bot{
			{ID: "scout", Name: "Scout", Role: "builder",
				Description: "Takes every job on its own, from the first idea to the last check.", Model: "Medium model, medium effort"},
		},
	}
}

// studioExample has a coordinator at the top and three projects under it,
// with three, two and one bots. No bot names an item: every bot of a
// project wears its project's emblem with its role's marker, and the
// coordinator the example theme's top look (see Config.ItemOf).
func studioExample() *Config {
	bot := func(id, name, project, role, desc string) Bot {
		return Bot{ID: id, Name: name, Parent: "coordinator", Project: project, Role: role, Description: desc,
			Model: "Medium model, medium effort"}
	}
	return &Config{
		Version: Version,
		Source:  Source{Kind: SourceDemo, Seed: 5},
		Theme:   ThemeSetting{Builtin: theme.BuiltinExample},
		Teams: []Team{
			{Key: "studio", Label: "Studio", Color: "#c4a7e7"},
		},
		Projects: []Project{
			{Key: "orchard", Label: "Orchard", About: "fruit stand app", Color: "#4fd1c5"},
			{Key: "atlas", Label: "Atlas", About: "map tiles", Color: "#f6a560"},
			{Key: "quill", Label: "Quill", About: "recipe notes", Color: "#db61a2"},
		},
		Bots: []Bot{
			{ID: "coordinator", Name: "Coordinator", Role: "coordinator", Team: "studio",
				Description: "Hands every request to the right project.", Model: "Large model, high effort"},
			bot("pippin", "Pippin", "orchard", "builder", "Builds the stand's order pages."),
			bot("russet", "Russet", "orchard", "builder", "Builds the stand's stock list."),
			bot("bramley", "Bramley", "orchard", "reviewer", "Reviews every change to the stand."),
			bot("mercator", "Mercator", "atlas", "builder", "Draws the map tiles."),
			bot("lambert", "Lambert", "atlas", "reviewer", "Checks the tiles before they ship."),
			bot("inkwell", "Inkwell", "quill", "builder", "Writes and files the recipe notes."),
		},
	}
}
