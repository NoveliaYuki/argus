package config

import (
	"encoding/json"
	"fmt"

	"agentmonitor/internal/theme"
)

type obj = map[string]any

// The patterns several sections share: a name of the theme pack, alone and as
// the key of a project, a part or a team, and a colour.
const (
	schemaName         = `[a-z0-9][a-z0-9-]{0,39}`
	schemaToken        = "^" + schemaName + "$"
	schemaKeyPattern   = `^[a-z0-9][a-z0-9_-]{0,31}$`
	schemaColorPattern = `^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$`
)

func str(desc string) obj { return obj{"type": "string", "description": desc} }

func pathProp(desc string) obj {
	return obj{"type": "string", "description": desc + " A full path (starting with / or ~/)."}
}

func object(desc string, props obj, required ...string) obj {
	o := obj{"type": "object", "description": desc, "additionalProperties": false, "properties": props}
	if len(required) > 0 {
		o["required"] = required
	}
	return o
}

// Schema returns a JSON Schema (draft 2020-12) of the configuration format.
// The program's own validation is stricter in places (for example the tree
// must have exactly one top bot); "agent-monitor check" reports those.
func Schema() obj {
	return obj{
		"$schema":              "https://json-schema.org/draft/2020-12/schema",
		"$id":                  "agent-monitor-config-v1",
		"title":                "Argus configuration",
		"type":                 "object",
		"additionalProperties": false,
		"required":             []string{"version", "bots"},
		"properties": obj{
			"version":       obj{"const": Version, "description": "Format version; must be 1."},
			"port":          obj{"type": "integer", "minimum": 1, "maximum": 65535, "default": DefaultPort, "description": "Port on 127.0.0.1. Changing it needs a restart."},
			"source":        sourceSchema(),
			"containers":    containersSchema(),
			"prDrafts":      prDraftsSchema(),
			"board":         boardSchema(),
			"suites":        suitesSchema(),
			"expenses":      expensesSchema(),
			"work":          workSchema(),
			"access":        accessSchema(),
			"roster":        rosterSchema(),
			"weather":       weatherSchema(),
			"logo":          logoSchema(),
			"ui":            uiSchema(),
			"activityLog":   activityLogSchema(),
			"updates":       updatesSchema(),
			"theme":         themeSchema(),
			"mailPhrases":   mailPhrasesSchema(),
			"authorAliases": authorAliasesSchema(),
			"authorMarks":   authorMarksSchema(),
			"teams":         teamsSchema(),
			"projects":      projectsSchema(),
			"bots":          botsSchema(),
		},
	}
}

// SchemaJSON returns the schema as indented JSON.
func SchemaJSON() []byte {
	b, err := json.MarshalIndent(Schema(), "", "  ")
	if err != nil {
		panic(err) // the schema is a constant; this cannot fail
	}
	return append(b, '\n')
}

func sourceSchema() obj {
	return object("Where the data comes from. Changing it needs a restart, except refreshSeconds.", obj{
		"kind":              obj{"enum": []string{SourceOrca, SourceDemo}, "default": SourceOrca, "description": "\"orca\" for live data, \"demo\" for invented activity."},
		"botsDir":           pathProp("Orca's bots folder. Default ~/.orca/bots."),
		"orcaCommand":       obj{"type": "string", "default": DefaultOrcaCommand, "description": "The orca command name or full path."},
		"dataDir":           pathProp("Orca's own data folder; only the size and time of a few of its files are looked at, to read again when something changed. Default: the platform's Orca folder."),
		"seed":              obj{"type": "integer", "minimum": 0, "description": "Seed for the demo source. Default 1."},
		"staleAfterMinutes": obj{"type": "integer", "minimum": 1, "maximum": 10080, "default": DefaultStaleAfterMinutes, "description": "A session silent for this long counts as stale, not working."},
		"refreshSeconds":    obj{"type": "integer", "minimum": MinRefreshSeconds, "maximum": MaxRefreshSeconds, "default": DefaultRefreshSeconds, "description": "While a page is open, how often (in seconds) one orca command re-reads a part of Orca's data as a safety net besides the change notifications (the status and the mail by turns); each costs about 0.24 s of CPU, so 15 costs about 2% of one core and 2 about 12%. Applies at once on a reload."},
	})
}

func containersSchema() obj {
	return object("The containers section.", obj{
		"enabled": obj{"type": "boolean", "default": true},
		"socket":  pathProp("Optional container runtime socket."),
		"stacks":  stacksSchema(),
	})
}

func stacksSchema() obj {
	return object("Add containers from a repository link (the panel \"Add from repository\" in the Containers section). Off by default; it is the only place the program changes containers besides Start, Stop and Restart. Needs a restart.", obj{
		"enabled": obj{"type": "boolean", "default": false, "description": "Shows the panel and accepts its requests."},
		"dir":     pathProp("The folder repositories are cloned into, one folder <owner>-<repo> each. Default " + DefaultStacksDir + "."),
		"hosts": obj{"type": "array", "maxItems": 10, "items": obj{"type": "string", "pattern": `^[A-Za-z0-9.-]{1,253}$`}, "default": []string{},
			"description": "Git hosts besides github.com that may be cloned from (https only), for example \"gitlab.com\"."},
	})
}

func prDraftsSchema() obj {
	return object("The PR previews section.", obj{
		"dir":             pathProp("Folder holding the PR drafts. Empty: not set up."),
		"authorAvatar":    pathProp("A picture file (PNG, JPEG or GIF, at most 1 MB) shown as the author's avatar; it wins over the GitHub picture."),
		"author":          obj{"type": "string", "pattern": `^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$`, "description": "The GitHub login the pull requests are opened under; shown as the author of every draft. Default: the owner part of the draft's repository."},
		"staleFetchHours": obj{"type": "integer", "minimum": 1, "maximum": 8760, "default": DefaultStaleFetchHours, "description": "A clone whose last fetch is older than this many hours gets a warning on the draft page (the program never fetches by itself)."},
		"repos": obj{"type": "object", "maxProperties": MaxRepos,
			"description":          "Local clones of the drafts' repositories: \"owner/name\" (as in a draft's repo) to the clone's folder, a full path (starting with / or ~/). With a clone, a draft's base and compare can be changed and its commits listed; the clone is only read, with read-only git commands. Needs a restart.",
			"propertyNames":        obj{"pattern": `^[A-Za-z0-9_.-]{1,100}/[A-Za-z0-9_.-]{1,100}$`},
			"additionalProperties": obj{"type": "string", "minLength": 1}},
	})
}

func boardSchema() obj {
	return object("The task board the server reads; no page draws it. Both settings apply at once on a reload.", obj{
		"dir":           pathProp("The board's folder: one markdown card per file <dir>/<project>/<ID>.md and the append-only <dir>/events.jsonl. Only read. Empty: no board (the built-in demo examples have an invented one)."),
		"reviewerRoles": obj{"type": "array", "maxItems": 12, "items": obj{"type": "string", "minLength": 1, "maxLength": 40}, "default": DefaultReviewerRoles, "description": "Role words that count as the reviewer of a card: a bot whose role contains one is the project's reviewer, and a move whose role contains one marks who reviewed. Compared without regard to case."},
		"command":       pathProp("The board tool the owner's changes (reorder, hold, release, move, reject) run through, with a fixed list of arguments and never through a shell. Empty: the board is watch-only."),
	})
}

func suitesSchema() obj {
	return object("The machine-wide queue of full test suites. Both settings apply at once on a reload.", obj{
		"dir":     pathProp("The folder that holds queue.json (version, max_parallel, running, waiting, history). Only read. Empty: no queue."),
		"command": pathProp("The queue tool the owner's three actions (reorder, cancel, power mode) run through, with a fixed list of arguments and never through a shell. Empty: the queue is watch-only."),
	})
}

func expensesSchema() obj {
	return object("The read-only spend tracker ledger. Both settings apply at once on a reload.", obj{
		"file":           pathProp("Local JSON expense ledger file. Empty: empty ledger (demo mode serves invented data)."),
		"fallbackFxRate": obj{"type": "number", "exclusiveMinimum": 0, "maximum": MaxFallbackFXRate, "default": DefaultFallbackFXRate, "description": "EUR per 1 USD fallback rate used when the cached/live FX rate is unavailable."},
	})
}

func workSchema() obj {
	return object("The work feed of the agent system: its state snapshot (schema 1). Set command or file, not both; without either the monitor serves an invented demo snapshot. Read at start (a change needs a restart).", obj{
		"command":        obj{"type": "array", "maxItems": MaxWorkArgs, "items": obj{"type": "string", "minLength": 1, "maxLength": MaxWorkArgLen}, "description": "An argument list (never run through a shell) whose output is the snapshot as JSON, for example [\"asys\", \"status\", \"--json\"]. A bare program name is looked up in PATH."},
		"file":           pathProp("A file that holds the snapshot as JSON; read again when it changes."),
		"interval":       obj{"type": "integer", "minimum": 1, "maximum": MaxWorkInterval, "default": DefaultWorkInterval, "description": "Seconds between two readings while a page is open."},
		"timeout":        obj{"type": "integer", "minimum": 1, "maximum": MaxWorkTimeout, "default": DefaultWorkTimeout, "description": "Seconds a run of the command may take."},
		"answer_command": obj{"type": "array", "maxItems": MaxWorkArgs, "items": obj{"type": "string", "minLength": 1, "maxLength": MaxWorkArgLen}, "default": DefaultWorkAnswer, "description": "The argument list the owner's answer to a question runs, never through a shell: {task}, {question} (the words of the question answered, as the page shows them), {option} and {words} are replaced by the checked values, each inside one argument. It must use {task} and {option}; without {question} the answer to a task with several questions is refused."},
		"asys":           asysSchema(),
	})
}

func asysSchema() obj {
	return object("How the v3 pages (Agents, Memory, Usage, System) call agent-sys: the monitor builds every argument list itself, never through a shell. Without bin the pages show a clear \"not configured\" state (demo mode serves invented data).", obj{
		"bin":     pathProp("The full path of the asys program."),
		"env":     obj{"type": "object", "maxProperties": MaxAsysEnv, "propertyNames": obj{"pattern": `^ASYS_[A-Z0-9_]{1,56}$`}, "additionalProperties": obj{"type": "string", "maxLength": MaxAsysEnvValue}, "description": "Environment added to the program's small one: only ASYS_* names, for example ASYS_HOME and ASYS_PYTHON."},
		"timeout": obj{"type": "integer", "minimum": 1, "maximum": MaxAsysTimeout, "default": DefaultAsysTimeout, "description": "Seconds one run of asys may take."},
		"watch":   obj{"type": "object", "propertyNames": obj{"enum": WatchEvents}, "additionalProperties": obj{"type": "array", "maxItems": MaxAsysWatch, "items": pathProp("A file, or a folder for the files in it.")}, "description": "Files the pages read, per stream event (memory, usage, system): when one changes, the stream sends that event and the page fetches again at once."},
	})
}

func accessSchema() obj {
	return object("Reaching the page from another device of yours through `tailscale serve` (see docs/v2/MOBILE.md). The program still listens on 127.0.0.1 only. Off by default; read at start (a change needs a restart).", obj{
		"tailnet":        obj{"type": "boolean", "default": false, "description": "Accept requests that `tailscale serve` forwards, and only those that carry the Tailscale identity of a login in tailnet_logins."},
		"tailnet_logins": obj{"type": "array", "maxItems": MaxTailnetLogins, "items": obj{"type": "string", "minLength": 3, "maxLength": 320}, "description": "The Tailscale logins (for example owner@example.com) that may open the page. Needed when tailnet is on."},
		"tailnet_port":   obj{"type": "integer", "minimum": 1024, "maximum": 65535, "description": "The local port (127.0.0.1) of the remote listener that `tailscale serve` points at; it must differ from the main port. Needed when tailnet is on. Requests there may only read and answer task questions."},
		"tailnet_host":   obj{"type": "string", "pattern": `^[a-z0-9.-]+\.ts\.net$`, "description": "The exact name of this computer in the tailnet, as `tailscale serve` shows it (for example studio.example-tailnet.ts.net). Needed when tailnet is on."},
	})
}

func rosterSchema() obj {
	return object("A roster file whose bot list is read each time the program starts and whenever the file changes: the bots it lists that this file does not list are added to the setup (a bot listed here stays as written here; nothing is removed). Only read: the program never writes this file or the roster.", obj{
		"file":    pathProp("The roster file. Default: the file config.json in this file's own folder, when that is not this file itself and holds \"schema_version\": 1."),
		"enabled": obj{"type": "boolean", "default": true, "description": "Read a roster file. Set false to use only the bots listed here. Applies at once on a reload."},
	})
}

func weatherSchema() obj {
	return object("Optional weather mood of the logo (off by default).", obj{
		"enabled":   obj{"type": "boolean", "default": false},
		"label":     obj{"type": "string", "maxLength": maxLabel},
		"latitude":  obj{"type": "number", "minimum": -90, "maximum": 90},
		"longitude": obj{"type": "number", "minimum": -180, "maximum": 180},
		"timeZone":  obj{"type": "string", "description": "IANA time zone name, for example \"Europe/Berlin\"."},
	})
}

func logoSchema() obj {
	return object("The logo in the top bar.", obj{
		"outfits": obj{"type": "boolean", "default": false, "description": "Dress the logo for the night and the weather (night, sunny, cloudy, rain or snow) with the theme's outfits, with a short animation at each change; by day without a weather reading it wears none. Off by default; applies at once on a reload. The built-in default theme dresses the app's own logo; see docs/THEMES.md for a theme's own outfits."},
	})
}

func uiSchema() obj {
	return object("The page's own defaults.", obj{
		"theme": obj{"enum": UIThemes, "default": UIThemeDark, "description": "The page's appearance for a browser that has not chosen one in the page's Settings (the gear at the bottom of the left rail): dark, light or system (follow the computer's own light or dark setting, also while the page is open). A choice made in Settings is remembered by that browser and wins. Applies at once on a reload."},
	})
}

func activityLogSchema() obj {
	return object("The program's own history file, kept beside this file so that past activity survives Orca pruning its mail history and restarts of the program (live source only). No page shows it.", obj{
		"record": obj{"type": "boolean", "default": true, "description": "Keep the history file. Changing it needs a restart."},
		"days":   obj{"type": "integer", "minimum": 0, "maximum": MaxActivityLogDays, "default": DefaultActivityLogDays, "description": "How many days a line is kept; 0 keeps lines by size only. Applies at once on a reload."},
		"maxMB":  obj{"type": "integer", "minimum": 1, "maximum": MaxActivityLogMaxMB, "default": DefaultActivityLogMaxMB, "description": "How large the history file may grow (megabytes); the oldest lines go first. Applies at once on a reload."},
	})
}

func updatesSchema() obj {
	return object("The releases of the app. Changing it needs a restart.", obj{
		"dir": pathProp("The folder of the release files `app/scripts/release.sh` writes; the program serves them to the app at /updates/<file>. Leave it out to serve none."),
	})
}

// themeSchema describes the theme section: at most one of its settings.
func themeSchema() obj {
	o := object("The theme pack every design comes from: a folder of yours (dir) or a pack of the program (builtin). Leave it out for the built-in default. Applies at once on a reload.", obj{
		"dir":     pathProp("The theme pack's folder (see docs/THEMES.md)."),
		"builtin": obj{"enum": theme.BuiltinNames(), "default": theme.BuiltinDefault, "description": "A theme pack built into the program."},
	})
	o["maxProperties"] = 1
	return o
}

func mailPhrasesSchema() obj {
	return obj{
		"type":        "object",
		"description": "How mail subjects are worded in the history file: upper-case subject prefix (one or more words, for example \"NEEDS REVIEW\"; the longest matching prefix wins) to a short phrase. {to} is the receiver's name. Merged over the built-in table.",
		"propertyNames": obj{
			"pattern":   PhraseKeyPattern,
			"maxLength": maxPhraseKey,
		},
		"additionalProperties": obj{"type": "string", "minLength": 1, "maxLength": maxPhrase},
	}
}

func authorAliasesSchema() obj {
	return obj{
		"type":                 "object",
		"description":          "Optional map of legacy Memory author names to their current names, so renamed authors keep their shape and colour on the Memory map. Empty keys and values are ignored. Changing it needs a restart.",
		"additionalProperties": obj{"type": "string", "maxLength": maxName},
	}
}

func authorMarksSchema() obj {
	return obj{
		"type":        "object",
		"description": "Optional map of Memory author names to pinned shape and colour tone pairs for the Memory map. Changing it needs a restart.",
		"propertyNames": obj{
			"minLength": 1,
			"maxLength": maxName,
		},
		"additionalProperties": object("A pinned Memory author mark.", obj{
			"shape": obj{"type": "string", "enum": AuthorMarkShapes},
			"tone":  obj{"type": "string", "enum": AuthorMarkTones},
		}, "shape", "tone"),
	}
}

func teamsSchema() obj {
	return obj{
		"type":        "array",
		"description": "Optional labels and colours for team keys used by bots. No page shows them.",
		"items": object("A team label.", obj{
			"key":   obj{"type": "string", "pattern": `^[a-z0-9][a-z0-9_-]{0,31}$`},
			"label": obj{"type": "string", "maxLength": maxLabel},
			"color": obj{"type": "string", "pattern": `^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$`},
		}, "key"),
	}
}

func projectsSchema() obj {
	return obj{
		"type":        "array",
		"description": "Optional projects (in the order the bots first name them): the project filter of the PR previews, and one dot each round the top slime.",
		"items":       projectSchema(),
	}
}

func projectSchema() obj {
	return object("A project and the bots that name it.", obj{
		"key":        obj{"type": "string", "pattern": schemaKeyPattern, "description": "Key used in bots[].project. Must not also be a team key."},
		"label":      obj{"type": "string", "maxLength": maxLabel, "description": "The chip label: the team's name. Default: the key."},
		"about":      obj{"type": "string", "maxLength": maxAbout, "description": "Optional: the project's own name or purpose. No page shows it."},
		"color":      obj{"type": "string", "pattern": schemaColorPattern, "description": "Colour of the project's chip dot and of its dot round the top slime. Default: from a built-in palette."},
		"emblem":     obj{"type": "string", "pattern": schemaToken, "description": "Optional emblem of the project's bots, worn with the role's marker: an item the theme offers as an emblem (its looks.emblems). No page draws it."},
		"repos":      obj{"type": "array", "maxItems": 50, "items": obj{"type": "string", "pattern": `^[A-Za-z0-9_.-]{1,100}/[A-Za-z0-9_.-]{1,100}$`}, "description": "Optional: the repositories (\"owner/name\", as in a PR draft's repo) whose PR drafts belong to this project; the PR previews' project filter uses them."},
		"prPreviews": obj{"type": "boolean", "default": false, "description": "Optional: the project always has a chip in the PR previews' project filter, even with no draft (a project with drafts always has one)."},
		"parts":      obj{"type": "array", "items": partSchema(), "description": "Optional: splits the project into parts (for example a product's website, app and manual). Each of its bots then names a part."},
	}, "key")
}

func partSchema() obj {
	return object("One part of a project.", obj{
		"key":        obj{"type": "string", "pattern": schemaKeyPattern, "description": "Key used in bots[].part."},
		"label":      obj{"type": "string", "maxLength": maxLabel, "description": "The part's label. Default: the key. No page shows it."},
		"about":      obj{"type": "string", "maxLength": maxAbout, "description": "Optional: the part's own name or purpose. Default: the project's about. No page shows it."},
		"color":      obj{"type": "string", "pattern": schemaColorPattern, "description": "Colour of this part. Default: the project's colour. No page shows it."},
		"emblem":     obj{"type": "string", "pattern": schemaToken, "description": "Emblem of this part's bots: an item the theme offers as an emblem (its looks.emblems). Default: the project's emblem. No page draws it."},
		"repos":      obj{"type": "array", "maxItems": 50, "items": obj{"type": "string", "pattern": `^[A-Za-z0-9_.-]{1,100}/[A-Za-z0-9_.-]{1,100}$`}, "description": "Optional: repositories (\"owner/name\") whose PR drafts belong to this project, like the project's own repos."},
		"prPreviews": obj{"type": "boolean", "default": false, "description": "Optional: the project gets a chip in the PR previews' project filter even when it has no draft."},
	}, "key")
}

func botsSchema() obj {
	return obj{"type": "array", "minItems": 1, "maxItems": maxBots, "items": botSchema()}
}

func botSchema() obj {
	items := fmt.Sprintf(`^%s(?:\+%s){0,%d}$`, schemaName, schemaName, MaxItems-1)
	return object("One bot. The list order is the display order.", obj{
		"id":          obj{"type": "string", "pattern": `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`, "description": "Unique id; also the default folder name under the bots folder."},
		"name":        obj{"type": "string", "minLength": 1, "maxLength": maxName, "description": "Display name. Optional: with the orca source the page shows the name Orca gives the bot, and this is only a fallback."},
		"parent":      str("Id of the bot this one reports to. Exactly one bot has none: the top of the tree."),
		"role":        obj{"type": "string", "maxLength": maxRole, "description": "Optional free-text role, for example \"lead\" or \"reviewer\". The theme's looks pick a default item from role words, and for a bot of a project its role marker."},
		"description": obj{"type": "string", "maxLength": maxDescription, "description": "A short description. No page shows it."},
		"model":       obj{"type": "string", "maxLength": maxModel, "description": "Model text of the bot. No page shows it."},
		"character":   obj{"type": "string", "pattern": schemaToken, "description": "Mascot character. Default \"slime\"."},
		"item":        obj{"type": "string", "pattern": items, "description": "Item the mascot wears, a name from the theme pack (for example \"hat\"), or up to three joined by \"+\" (\"hat+lantern\"). Default: from the theme's looks (the project's emblem with the role's marker, the top bot's look in a setup with projects, else from the role). No page draws it."},
		"team":        obj{"type": "string", "pattern": `^[a-z0-9][a-z0-9_-]{0,31}$`, "description": "Optional team key. Not for bots of a project (the project is their team)."},
		"project":     obj{"type": "string", "pattern": `^[a-z0-9][a-z0-9_-]{0,31}$`, "description": "Key of the project (listed under projects) this bot works in; the top bot must be its parent."},
		"part":        obj{"type": "string", "pattern": `^[a-z0-9][a-z0-9_-]{0,31}$`, "description": "Key of the part of its project, when the project is split into parts."},
		"side":        obj{"type": "string", "enum": []string{"left", "right"}, "description": "For a bot of the top bot with no project and no bots under it: \"left\" or \"right\" (default \"right\"). No page shows it."},
		"folder":      str("Where the bot's files live: a folder name under the bots folder, or a full path. Default: the id."),
	}, "id")
}
