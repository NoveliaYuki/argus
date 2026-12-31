// Package config defines the agent-monitor configuration file: its format,
// defaults, strict validation with plain-language messages, built-in
// examples, the default location and live reloading.
//
// The file is JSON, versioned by a top-level "version" field (currently 1).
// Unknown settings are errors.
package config

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"agentmonitor/internal/theme"
)

// Version is the configuration format version this program reads.
const Version = 1

// DefaultPort is the port used when neither the file, a flag nor the
// environment sets one.
const DefaultPort = 7842

// Source kinds.
const (
	SourceOrca = "orca"
	SourceDemo = "demo"
)

// Defaults for the source section.
const (
	DefaultBotsDir           = "~/.orca/bots"
	DefaultOrcaCommand       = "orca"
	DefaultStaleAfterMinutes = 30
	// DefaultRefreshSeconds is how often the live source re-reads
	// everything while a page is open, besides the change notifications.
	DefaultRefreshSeconds = 15
	// MinRefreshSeconds and MaxRefreshSeconds bound source.refreshSeconds.
	MinRefreshSeconds = 1
	MaxRefreshSeconds = 600
	DefaultCharacter  = "slime"
)

// Config is one setup. Zero values mean "use the default"; the accessor
// methods return effective values.
type Config struct {
	// Version of the format; must be 1.
	Version int `json:"version"`
	// Port to listen on (127.0.0.1 only). Omit for 7842.
	Port int `json:"port,omitempty"`
	// Source of the data.
	Source Source `json:"source"`
	// Containers section switch and optional socket.
	Containers Containers `json:"containers"`
	// PRDrafts names the PR-drafts folder.
	PRDrafts PRDrafts `json:"prDrafts"`
	// Weather is the optional weather mood of the logo.
	Weather Weather `json:"weather"`
	// Logo holds the logo's own options (its outfits).
	Logo Logo `json:"logo"`
	// Theme chooses the theme pack every design comes from.
	Theme ThemeSetting `json:"theme,omitzero"`
	// UI holds the page's own defaults (its appearance).
	UI UI `json:"ui,omitzero"`
	// ActivityLog sets how the program keeps its history file (on by
	// default; see ActivityLog).
	ActivityLog ActivityLog `json:"activityLog,omitzero"`
	// Updates names the folder the app updates itself from (see Updates).
	Updates Updates `json:"updates,omitzero"`
	// Board is the task board: its folder (read only) and the board tool
	// the owner's changes run through (see Board).
	Board Board `json:"board,omitzero"`
	// Suites is the queue of full test suites (see Suites).
	Suites Suites `json:"suites,omitzero"`
	// Expenses configures the read-only spend tracker ledger (see ExpensesConfig).
	Expenses ExpensesConfig `json:"expenses,omitzero"`
	// Work is the work feed of the agent system (see Work).
	Work Work `json:"work,omitzero"`
	// Access says who besides this computer may open the page (see Access).
	Access Access `json:"access,omitzero"`
	// Roster says where the bot list of a roster file is read from (see
	// RosterSetting).
	Roster RosterSetting `json:"roster,omitzero"`
	// MailPhrases maps upper-case mail subject prefixes to short phrases,
	// for example "TASK": "delivered a task to {to}". Entries are merged
	// over the built-in table.
	MailPhrases map[string]string `json:"mailPhrases,omitempty"`
	// AuthorAliases maps legacy Memory author names to their current names so
	// renamed authors keep their shape and colour on the Memory map. Read at
	// start; empty keys and values are ignored.
	AuthorAliases map[string]string `json:"authorAliases,omitempty"`
	// AuthorMarks pins the shape and colour tone of Memory author marks by
	// author name. Read at start.
	AuthorMarks map[string]AuthorMark `json:"authorMarks,omitempty"`
	// Teams gives optional labels and colours to team keys used by bots.
	Teams []Team `json:"teams,omitempty"`
	// Projects group bots under the top bot; each bot of a project names
	// it. A project is also a team.
	Projects []Project `json:"projects,omitempty"`
	// Bots in display order. Exactly one has no parent.
	Bots []Bot `json:"bots"`
}

// Source says where the data comes from.
type Source struct {
	// Kind is "orca" (live, the default) or "demo" (invented activity).
	Kind string `json:"kind,omitempty"`
	// BotsDir is Orca's bots folder. Default "~/.orca/bots".
	BotsDir string `json:"botsDir,omitempty"`
	// OrcaCommand is the orca command name or full path. Default "orca".
	OrcaCommand string `json:"orcaCommand,omitempty"`
	// DataDir is Orca's own data folder. The orca source looks only at the
	// size and modification time of a few of its files (never their
	// contents) to read again as soon as something changed. Default: the
	// platform's Orca folder (see DefaultDataDir).
	DataDir string `json:"dataDir,omitempty"`
	// Seed makes the demo source repeatable. Default 1.
	Seed int64 `json:"seed,omitempty"`
	// StaleAfterMinutes: a session that claims to run but has not reported
	// for this long is treated as stale, not working. Default 30.
	StaleAfterMinutes int `json:"staleAfterMinutes,omitempty"`
	// RefreshSeconds: while a page is open, the live source re-reads
	// Orca on this interval in addition to the change notifications (the
	// safety net). Default 15; 1-600. It applies at once on a reload.
	RefreshSeconds int `json:"refreshSeconds,omitempty"`
}

// Containers configures the containers section.
type Containers struct {
	// Enabled switches the section on or off. Default on.
	Enabled *bool `json:"enabled,omitempty"`
	// Socket is an optional container runtime socket path.
	Socket string `json:"socket,omitempty"`
	// Stacks configures "Add from repository"; off by default.
	Stacks Stacks `json:"stacks,omitempty"`
}

// DefaultStacksDir is where repositories are cloned when containers.stacks.dir is not set.
const DefaultStacksDir = "~/agent-monitor-stacks"

// Stacks configures adding containers from a repository link.
type Stacks struct {
	// Enabled switches the feature on. Default off.
	Enabled bool `json:"enabled,omitempty"`
	// Dir is the folder the repositories are cloned into.
	Dir string `json:"dir,omitempty"`
	// Hosts are git hosts besides github.com that may be cloned from.
	Hosts []string `json:"hosts,omitempty"`
}

// StacksDir is the folder for added repositories, with ~ expanded.
func (c *Config) StacksDir() string {
	if c.Containers.Stacks.Dir != "" {
		return ExpandHome(c.Containers.Stacks.Dir)
	}
	return ExpandHome(DefaultStacksDir)
}

// PRDrafts configures the PR previews section.
type PRDrafts struct {
	// Dir is the folder holding the drafts; empty means not set up.
	Dir string `json:"dir,omitempty"`
	// Repos maps a draft's repository ("owner/name") to the folder of a
	// local clone (a full path). The PR previews read a clone only with
	// read-only git commands, to compare other branches and list commits.
	Repos map[string]string `json:"repos,omitempty"`
	// Author is the GitHub login the pull requests are opened under; the
	// PR previews show it as the author of every draft. Empty: the owner
	// part of the draft's repository.
	Author string `json:"author,omitempty"`
	// AuthorAvatar is a local picture file (a full path) that is shown as
	// the author's avatar instead of the GitHub picture.
	AuthorAvatar string `json:"authorAvatar,omitempty"`
	// StaleFetchHours: a clone whose last fetch (FETCH_HEAD) is older than
	// this many hours gets a warning on the draft page. 0: the default.
	StaleFetchHours int `json:"staleFetchHours,omitempty"`
}

// Board configures the task board (see docs/BOARD.md). Both settings apply at
// once on a reload.
type Board struct {
	// Dir is the board's folder: one markdown card per file
	// <dir>/<project>/<ID>.md and the append-only <dir>/events.jsonl. It is
	// only read. Empty: no board is shown (the built-in demo examples show
	// an invented one).
	Dir string `json:"dir,omitempty"`
	// Command is the full path of the board tool the owner's changes (reorder,
	// hold, release, move, reject) run through, with a fixed list of arguments
	// and never through a shell. Empty: the board is watch-only.
	Command string `json:"command,omitempty"`
	// ReviewerRoles lists the role words (a bot's `role`, an event's
	// `role`; compared without regard to case, as part of the role) that
	// count as the reviewer of a card. Default ["reviewer"].
	ReviewerRoles []string `json:"reviewerRoles,omitempty"`
}

// Defaults and limits of the work feed.
const (
	DefaultWorkInterval = 5
	MaxWorkInterval     = 3600
	DefaultWorkTimeout  = 10
	MaxWorkTimeout      = 120
	MaxWorkArgs         = 32
	MaxWorkArgLen       = 1024
)

// DefaultWorkAnswer is the answer command used when work.answer_command is
// not set: the placeholders {task}, {option} and {words} are replaced by
// the validated values, each as one argument. A command of its own may also
// take {question}.
var DefaultWorkAnswer = []string{"asys", "task", "answer", "{task}", "--option", "{option}", "--words", "{words}", "--as", "owner"}

// Work configures the work feed (see docs/v2/ARCH-NOTES.md): the agent
// system's state snapshot (schema 1). Without
// command and file the monitor serves an invented demo snapshot. The
// section is read at start (a change needs a restart).
type Work struct {
	// Command is an argument list (never run through a shell) whose output
	// is the snapshot as JSON, for example ["asys", "status", "--json"].
	// A bare program name is looked up in PATH.
	Command []string `json:"command,omitempty"`
	// File is a full path of a file that holds the snapshot as JSON; it is
	// read again when it changes. Command and File are exclusive.
	File string `json:"file,omitempty"`
	// Interval is the seconds between two readings while a page is open.
	// Default 5.
	Interval int `json:"interval,omitempty"`
	// Timeout is the seconds a run of Command may take. Default 10.
	Timeout int `json:"timeout,omitempty"`
	// AnswerCommand is the argument list the owner's answer to a question
	// runs: {task}, {question}, {option} and {words} are replaced by the
	// checked values. Without {question} the answer to a task with several
	// questions is refused. Default DefaultWorkAnswer.
	AnswerCommand []string `json:"answer_command,omitempty"`
	// Asys is how the v3 pages call agent-sys (see Asys).
	Asys Asys `json:"asys,omitzero"`
}

// Limits of work.asys.
const (
	DefaultAsysTimeout = 15
	MaxAsysTimeout     = 120
	MaxAsysEnv         = 8
	MaxAsysEnvValue    = 1024
)

// Asys says how the v3 pages (Agents, Memory, Usage, System) reach the
// agent system: the monitor builds every argument list itself (fixed
// subcommands, checked ids and queries, never a shell) and runs Bin with it.
type Asys struct {
	// Bin is the full path of the asys program ("~/" works).
	Bin string `json:"bin,omitempty"`
	// Env is added to the small environment the program runs in: only
	// ASYS_* names, for example ASYS_HOME and ASYS_PYTHON.
	Env map[string]string `json:"env,omitempty"`
	// Timeout is the seconds one run may take. Default 15.
	Timeout int `json:"timeout,omitempty"`
	// Watch names the files the pages read, per stream event ("memory",
	// "usage" or "system"): when one changes, the stream sends that event
	// and the page fetches again at once. A path is a file, or a folder for
	// the files in it ("~/" works).
	Watch map[string][]string `json:"watch,omitempty"`
}

// WatchEvents are the names work.asys.watch accepts.
var WatchEvents = []string{"memory", "usage", "system"}

// MaxAsysWatch bounds the paths of one event in work.asys.watch.
const MaxAsysWatch = 16

// AsysConfigured reports whether work.asys.bin is set.
func (c *Config) AsysConfigured() bool { return c.Work.Asys.Bin != "" }

// AsysTimeout is work.asys.timeout in seconds (default 15).
func (c *Config) AsysTimeout() int {
	if c.Work.Asys.Timeout > 0 {
		return c.Work.Asys.Timeout
	}
	return DefaultAsysTimeout
}

// AsysEnv returns work.asys.env with "~/" expanded in the values.
func (c *Config) AsysEnv() map[string]string {
	out := make(map[string]string, len(c.Work.Asys.Env))
	for k, v := range c.Work.Asys.Env {
		out[k] = ExpandHome(v)
	}
	return out
}

// Access configures the one way the page can be reached from another
// device: through `tailscale serve` inside the owner's own tailnet (see
// docs/v2/MOBILE.md). The program still listens on 127.0.0.1 only; this only
// decides which forwarded requests it accepts. Off by default; read at start
// (a change needs a restart).
type Access struct {
	// Tailnet accepts requests that `tailscale serve` forwards, and only
	// those that carry the identity of a login in TailnetLogins.
	Tailnet bool `json:"tailnet,omitempty"`
	// TailnetLogins are the Tailscale logins (for example
	// "owner@example.com") allowed in. Needed when Tailnet is on.
	TailnetLogins []string `json:"tailnet_logins,omitempty"`
	// TailnetHost is the exact name `tailscale serve` shows for this
	// computer (for example "studio.example-tailnet.ts.net"). Needed when
	// Tailnet is on: a forwarded request for any other host is refused.
	TailnetHost string `json:"tailnet_host,omitempty"`
	// TailnetPort is the local port (127.0.0.1) of the remote listener, the
	// one `tailscale serve` points at. Needed when Tailnet is on; it must
	// differ from the main port. Requests that come in there may only read
	// and answer task questions (docs/REMOTE.md). The -tailnet-port flag
	// overrides it.
	TailnetPort int `json:"tailnet_port,omitempty"`
}

// RemotePort resolves the remote listener's port: the flag when given, else
// access.tailnet_port. It is 0 while access.tailnet is off.
func (c *Config) RemotePort(flagValue int) int {
	if !c.Access.Tailnet {
		return 0
	}
	if flagValue > 0 {
		return flagValue
	}
	return c.Access.TailnetPort
}

// ResolveRemote is RemotePort with the checks the program makes before it
// starts: a port given by flag while access.tailnet is off is refused (it
// would be ignored), the port must lie between 1024 and 65535, and it must
// differ from the main port. It returns 0 and no error while the mode is off
// and no flag was given.
func (c *Config) ResolveRemote(flagValue, mainPort int) (int, error) {
	if !c.Access.Tailnet {
		if flagValue != 0 {
			return 0, fmt.Errorf("-tailnet-port %d has no effect while access.tailnet is off; set access.tailnet to true in the settings file, or leave -tailnet-port out", flagValue)
		}
		return 0, nil
	}
	rp := c.RemotePort(flagValue)
	if rp < 1024 || rp > 65535 {
		return 0, fmt.Errorf("the remote port %d is not usable; set access.tailnet_port or -tailnet-port to a port between 1024 and 65535", rp)
	}
	if rp == mainPort {
		return 0, fmt.Errorf("the remote port %d is the main port; give the remote listener a port of its own", rp)
	}
	return rp, nil
}

// WorkInterval is work.interval in seconds (default 5).
func (c *Config) WorkInterval() int {
	if c.Work.Interval > 0 {
		return c.Work.Interval
	}
	return DefaultWorkInterval
}

// WorkTimeout is work.timeout in seconds (default 10).
func (c *Config) WorkTimeout() int {
	if c.Work.Timeout > 0 {
		return c.Work.Timeout
	}
	return DefaultWorkTimeout
}

// Suites configures the queue of full test suites (see docs/SUITES.md).
// Both settings apply at once on a reload.
type Suites struct {
	// Dir is the folder that holds queue.json, the machine-wide queue of
	// full test suites. It is only read. Empty: no queue.
	Dir string `json:"dir,omitempty"`
	// Command is the full path of the queue tool the owner's reorder and
	// cancel actions run through, with a fixed list of arguments and never
	// through a shell. Empty: the queue is watch-only.
	Command string `json:"command,omitempty"`
}

// SuitesDir returns suites.dir with "~" expanded ("" when not set).
func (c *Config) SuitesDir() string { return ExpandHome(c.Suites.Dir) }

// SuitesCommand returns suites.command with "~" expanded ("" when not
// set: the queue is then watch-only).
func (c *Config) SuitesCommand() string { return ExpandHome(c.Suites.Command) }

// Defaults and limits for the expenses ledger.
const (
	DefaultFallbackFXRate = 0.92
	MaxFallbackFXRate     = 100.0
)

// ExpensesConfig configures the read-only spend tracker ledger. Both settings
// apply at once on a reload.
type ExpensesConfig struct {
	// File is the path to the local JSON expense ledger (supports ~).
	// Empty means an empty ledger (demo mode serves invented data).
	File string `json:"file,omitempty"`
	// FallbackFXRate is EUR per 1 USD when the cached/live FX rate is
	// unavailable. Default 0.92.
	FallbackFXRate float64 `json:"fallbackFxRate,omitempty"`
}

// ExpensesFile returns expenses.file with "~" expanded ("" when unset).
func (c *Config) ExpensesFile() string { return ExpandHome(c.Expenses.File) }

// ExpensesFallbackFXRate returns expenses.fallbackFxRate, defaulting to
// DefaultFallbackFXRate when unset.
func (c *Config) ExpensesFallbackFXRate() float64 {
	if c.Expenses.FallbackFXRate > 0 {
		return c.Expenses.FallbackFXRate
	}
	return DefaultFallbackFXRate
}

// Weather configures the optional weather mood.
type Weather struct {
	Enabled   bool    `json:"enabled,omitempty"`
	Label     string  `json:"label,omitempty"`
	Latitude  float64 `json:"latitude,omitempty"`
	Longitude float64 `json:"longitude,omitempty"`
	TimeZone  string  `json:"timeZone,omitempty"`
}

// Logo configures the logo in the top bar.
type Logo struct {
	// Outfits dresses the logo for the night and the weather with the
	// theme's outfits, with a short animation at each change. Off by
	// default; it applies at once on a reload.
	Outfits bool `json:"outfits"`
}

// UI configures defaults of the page itself.
type UI struct {
	// Theme is the appearance a browser that has not chosen one in the
	// page's Settings gets: "dark" (the default), "light" or "system"
	// (follow the operating system). It applies at once on a reload.
	Theme string `json:"theme,omitempty"`
}

// The appearances of ui.theme.
const (
	UIThemeDark   = "dark"
	UIThemeLight  = "light"
	UIThemeSystem = "system"
)

// UIThemes lists the values ui.theme accepts.
var UIThemes = []string{UIThemeDark, UIThemeLight, UIThemeSystem}

// UITheme returns the effective ui.theme ("dark" when left out).
func (c *Config) UITheme() string {
	if c.UI.Theme == "" {
		return UIThemeDark
	}
	return c.UI.Theme
}

// Updates names where the releases of the app are.
type Updates struct {
	// Dir is the folder whose release files GET /updates/<name> serves
	// (empty: none). It is read at the start.
	Dir string `json:"dir,omitempty"`
}

// ActivityLog configures the history file: a file beside the
// configuration file (ActivityLogPath) that keeps every line of the
// history, so that it survives Orca pruning its own mail history and
// restarts of the program. On by default for the live source.
type ActivityLog struct {
	// Record switches the record on or off. Default on. Needs a restart.
	Record *bool `json:"record,omitempty"`
	// Days is how long a line is kept. Default 365; 0-3650, 0 keeps lines
	// by size only.
	Days *int `json:"days,omitempty"`
	// MaxMB bounds the record's size in megabytes; the oldest lines go
	// first. Default 20; 1-200.
	MaxMB int `json:"maxMB,omitempty"`
}

// ThemeSetting chooses the theme pack: a folder of SVG drawings and a theme
// file (Dir, a full path or "~/..."), or one of the packs built into the
// program (Builtin: "default" or "example"). Neither: the built-in
// default. A change applies on a reload, without a restart.
type ThemeSetting struct {
	Dir     string `json:"dir,omitempty"`
	Builtin string `json:"builtin,omitempty"`
}

// Team labels a team key.
type Team struct {
	Key   string `json:"key"`
	Label string `json:"label,omitempty"`
	Color string `json:"color,omitempty"`
}

// Project is a project whose bots (for example a builder and a reviewer)
// hang directly under the top bot. It has a colour, a name (Label), its
// own name or purpose (About) and one team. A project may be split into
// parts (a product's website, app and manual), each a box of its own (see
// BoxInfo). Emblem (optional, one the theme offers in its looks.emblems) is worn by
// every bot of the project together with its role marker (see
// Config.ItemOf).
type Project struct {
	Key    string `json:"key"`
	Label  string `json:"label,omitempty"`
	About  string `json:"about,omitempty"`
	Color  string `json:"color,omitempty"`
	Emblem string `json:"emblem,omitempty"`
	Parts  []Part `json:"parts,omitempty"`
	// Repos are the repositories ("owner/name") whose PR drafts belong to
	// this project (the PR previews' project filter).
	Repos []string `json:"repos,omitempty"`
	// PRPreviews: the project always has a chip in the PR previews, even
	// with no draft.
	PRPreviews bool `json:"prPreviews,omitempty"`
}

// Part is one box of a project that is split into several. About is the
// part's own name or purpose; without it the project's About is used. Emblem, when set, is worn by the part's bots
// instead of the project's.
type Part struct {
	Key    string `json:"key"`
	Label  string `json:"label,omitempty"`
	About  string `json:"about,omitempty"`
	Color  string `json:"color,omitempty"`
	Emblem string `json:"emblem,omitempty"`
	// Repos and PRPreviews: as on Project, for the part's repositories.
	Repos      []string `json:"repos,omitempty"`
	PRPreviews bool     `json:"prPreviews,omitempty"`
}

// Bot is one bot of the setup.
type Bot struct {
	ID          string `json:"id"`
	Name        string `json:"name,omitempty"`
	Parent      string `json:"parent,omitempty"`
	Role        string `json:"role,omitempty"`
	Description string `json:"description,omitempty"`
	Model       string `json:"model,omitempty"`
	Character   string `json:"character,omitempty"`
	Item        string `json:"item,omitempty"`
	Team        string `json:"team,omitempty"`
	Project     string `json:"project,omitempty"`
	Part        string `json:"part,omitempty"`
	// Side puts a staff bot (a bot of the top bot with no project and no
	// bots under it) beside the top bot: "left" or "right". Empty
	// is "right".
	Side   string `json:"side,omitempty"`
	Folder string `json:"folder,omitempty"`
}

// PhraseKeyPattern is the shape of a mail subject prefix in mailPhrases:
// one to six upper-case words with single spaces between them ("TASK",
// "NEEDS REVIEW"). At most 64 characters.
const PhraseKeyPattern = `^[A-Z][A-Z0-9_-]{0,31}(?: [A-Z0-9][A-Z0-9_-]{0,31}){0,5}$`

// DefaultMailPhrases is the built-in subject table. "{to}" is replaced by the
// receiver's name. When several prefixes match a subject, the longest wins.
var DefaultMailPhrases = map[string]string{
	"TASK":     "delivered a task to {to}",
	"ROUTE":    "routed a request to {to}",
	"REVIEW":   "asked {to} to review a change",
	"CLEANUP":  "asked {to} to clean up",
	"REPORT":   "reported back to {to}",
	"QUESTION": "asked {to} a question",
	"ANSWER":   "answered {to}",
	"FYI":      "sent a note to {to}",
}

// Defaults and limits of the history file.
const (
	DefaultActivityLogDays  = 365
	MaxActivityLogDays      = 3650
	DefaultActivityLogMaxMB = 20
	MaxActivityLogMaxMB     = 200
)

// teamPalette colours teams that have no colour of their own.
var teamPalette = []string{"#e3b341", "#3fb950", "#58a6ff", "#39c5bb", "#f0883e", "#db61a2", "#a371f7", "#8b949e"}

// ItemSeparator joins the items of a look that combines several
// ("hat+lantern").
const ItemSeparator = "+"

// MaxItems is how many items one look may combine.
const MaxItems = 3

// EffectivePort returns the configured port or DefaultPort.
func (c *Config) EffectivePort() int {
	if c.Port == 0 {
		return DefaultPort
	}
	return c.Port
}

// SourceKind returns the effective source kind.
func (c *Config) SourceKind() string {
	if c.Source.Kind == "" {
		return SourceOrca
	}
	return c.Source.Kind
}

// BotsDir returns the effective bots folder with "~" expanded.
func (c *Config) BotsDir() string {
	d := c.Source.BotsDir
	if d == "" {
		d = DefaultBotsDir
	}
	return ExpandHome(d)
}

// DataDir returns the effective Orca data folder with "~" expanded, or ""
// when there is none to look at.
func (c *Config) DataDir() string {
	if c.Source.DataDir != "" {
		return ExpandHome(c.Source.DataDir)
	}
	return DefaultDataDir()
}

// DefaultDataDir is Orca's own data folder on this platform: "Orca" in the
// user configuration folder (macOS ~/Library/Application Support/Orca,
// Linux ~/.config/Orca, Windows %AppData%\Orca), or "" when that folder
// is unknown.
func DefaultDataDir() string {
	dir, err := os.UserConfigDir()
	if err != nil || dir == "" {
		return ""
	}
	return filepath.Join(dir, "Orca")
}

// OrcaCommand returns the effective orca command.
func (c *Config) OrcaCommand() string {
	if c.Source.OrcaCommand == "" {
		return DefaultOrcaCommand
	}
	return ExpandHome(c.Source.OrcaCommand)
}

// Seed returns the demo seed (default 1).
func (c *Config) Seed() int64 {
	if c.Source.Seed == 0 {
		return 1
	}
	return c.Source.Seed
}

// DefaultStaleFetchHours is prDrafts.staleFetchHours when not set.
const DefaultStaleFetchHours = 24

// StaleFetchHours returns the effective age (hours) after which a clone's
// last fetch is called old.
func (c *Config) StaleFetchHours() int {
	if c.PRDrafts.StaleFetchHours == 0 {
		return DefaultStaleFetchHours
	}
	return c.PRDrafts.StaleFetchHours
}

// StaleAfterMinutes returns the effective staleness limit.
func (c *Config) StaleAfterMinutes() int {
	if c.Source.StaleAfterMinutes == 0 {
		return DefaultStaleAfterMinutes
	}
	return c.Source.StaleAfterMinutes
}

// RefreshSeconds returns the effective interval of the safety-net
// re-reading, in seconds.
func (c *Config) RefreshSeconds() int {
	if c.Source.RefreshSeconds == 0 {
		return DefaultRefreshSeconds
	}
	return c.Source.RefreshSeconds
}

// Refresh returns RefreshSeconds as a duration.
func (c *Config) Refresh() time.Duration {
	return time.Duration(c.RefreshSeconds()) * time.Second
}

// ActivityLogRecord reports whether the history file is on.
func (c *Config) ActivityLogRecord() bool {
	return c.ActivityLog.Record == nil || *c.ActivityLog.Record
}

// ActivityLogDays returns how many days a line of the record is kept (0:
// by size only).
func (c *Config) ActivityLogDays() int {
	if c.ActivityLog.Days == nil {
		return DefaultActivityLogDays
	}
	return *c.ActivityLog.Days
}

// ActivityLogMaxMB returns the record's size limit in megabytes.
func (c *Config) ActivityLogMaxMB() int {
	if c.ActivityLog.MaxMB == 0 {
		return DefaultActivityLogMaxMB
	}
	return c.ActivityLog.MaxMB
}

// ActivityLogPath is where the history file is kept for the
// configuration file at configPath: beside it, in the same folder,
// "activity-log.jsonl" for a file named config.json, else
// "<name>.activity-log.jsonl" ("team.json": "team.activity-log.jsonl"),
// so that two configurations in one folder keep records of their own.
func ActivityLogPath(configPath string) string {
	dir, base := filepath.Split(configPath)
	if strings.EqualFold(base, "config.json") {
		return filepath.Join(dir, "activity-log.jsonl")
	}
	stem := strings.TrimSuffix(base, filepath.Ext(base))
	return filepath.Join(dir, stem+".activity-log.jsonl")
}

// ContainersEnabled reports whether the containers section is on.
func (c *Config) ContainersEnabled() bool {
	return c.Containers.Enabled == nil || *c.Containers.Enabled
}

// BotFolder returns where a bot's files live: its folder setting (a name
// under the bots folder, or a full path) or a folder named after its id.
func (c *Config) BotFolder(b Bot) string {
	f := b.Folder
	if f == "" {
		f = b.ID
	}
	f = ExpandHome(f)
	if filepath.IsAbs(f) {
		return filepath.Clean(f)
	}
	return filepath.Join(c.BotsDir(), f)
}

// Phrases returns the effective mail subject table (defaults merged with the
// file's entries).
func (c *Config) Phrases() map[string]string {
	out := make(map[string]string, len(DefaultMailPhrases)+len(c.MailPhrases))
	for k, v := range DefaultMailPhrases {
		out[k] = v
	}
	for k, v := range c.MailPhrases {
		out[k] = v
	}
	return out
}

// NormalizedAuthorAliases returns AuthorAliases with surrounding spaces
// trimmed and empty keys, empty values and self-mappings dropped; nil when
// nothing remains.
func (c *Config) NormalizedAuthorAliases() map[string]string {
	var out map[string]string
	for k, v := range c.AuthorAliases {
		k, v = strings.TrimSpace(k), strings.TrimSpace(v)
		if k == "" || v == "" || k == v {
			continue
		}
		if out == nil {
			out = make(map[string]string)
		}
		out[k] = v
	}
	return out
}

// AuthorMark pins the shape and colour tone of a Memory author's mark.
type AuthorMark struct {
	Shape string `json:"shape"`
	Tone  string `json:"tone"`
}

// AuthorMarkShapes lists the valid shape names for authorMarks.
var AuthorMarkShapes = []string{"circle", "diamond", "triangle", "square", "pentagon", "star", "down-triangle", "plus", "hourglass", "cross"}

// AuthorMarkTones lists the valid colour tone names for authorMarks.
var AuthorMarkTones = []string{"accent", "warn", "violet", "ok", "text-2", "cyan", "pink", "bad", "muted"}

// NormalizedAuthorMarks returns AuthorMarks with surrounding spaces trimmed
// from author keys, shapes and tones; nil when empty.
func (c *Config) NormalizedAuthorMarks() map[string]AuthorMark {
	if len(c.AuthorMarks) == 0 {
		return nil
	}
	out := make(map[string]AuthorMark, len(c.AuthorMarks))
	for k, v := range c.AuthorMarks {
		out[strings.TrimSpace(k)] = AuthorMark{
			Shape: strings.TrimSpace(v.Shape),
			Tone:  strings.TrimSpace(v.Tone),
		}
	}
	return out
}

// Bot returns the bot with the given id.
func (c *Config) Bot(id string) (Bot, bool) {
	for _, b := range c.Bots {
		if b.ID == id {
			return b, true
		}
	}
	return Bot{}, false
}

// Root returns the id of the bot at the top of the tree.
func (c *Config) Root() string {
	for _, b := range c.Bots {
		if b.Parent == "" {
			return b.ID
		}
	}
	return ""
}

// Children returns the ids of a bot's children in display order.
func (c *Config) Children(id string) []string {
	var out []string
	for _, b := range c.Bots {
		if b.Parent == id && id != "" {
			out = append(out, b.ID)
		}
	}
	return out
}

// EffectiveCharacter returns the bot's character (default "slime").
func EffectiveCharacter(b Bot) string {
	if b.Character == "" {
		return DefaultCharacter
	}
	return b.Character
}

// ItemOf returns the whole look a bot wears: one item name, or several
// joined by ItemSeparator. The theme's looks decide (docs/THEMES.md,
// "Which item a bot wears"):
//  1. the bot's own item, when it has one (as written; the page resolves
//     the theme's aliases);
//  2. for a bot of a project: its part's emblem (else its project's),
//     resolved through the theme's aliases and only when the theme offers
//     it as an emblem, joined with the marker its role words pick from
//     looks.markers ("mushroom+pinwheel"), or whichever of the two there
//     is; with neither, step 4 decides;
//  3. for the top bot of a setup with projects: looks.top; when the
//     theme has none, step 4 decides;
//  4. otherwise the item its role words pick from looks.roles, or "".
//
// Role words match in any case, anywhere in the role. With no theme (nil)
// only the bot's own item counts.
func (c *Config) ItemOf(b Bot, t *theme.Theme) string {
	if b.Item != "" {
		return b.Item
	}
	switch {
	case b.Project != "":
		var look []string
		if e, ok := t.Emblem(c.EmblemOf(b)); ok {
			look = append(look, e)
		}
		if m := t.Marker(b.Role); m != "" && (len(look) == 0 || look[0] != m) {
			look = append(look, m)
		}
		if len(look) > 0 {
			return strings.Join(look, ItemSeparator)
		}
	case b.Parent == "" && len(c.Projects) > 0:
		if top := t.Top(); top != "" {
			return top
		}
	}
	return t.RoleItem(b.Role)
}

// EmblemOf returns the emblem a bot of a project is given in the
// configuration: its part's, else its project's, or "".
func (c *Config) EmblemOf(b Bot) string {
	p, ok := c.project(b.Project)
	if !ok {
		return ""
	}
	e := p.Emblem
	if b.Part != "" {
		for _, part := range p.Parts {
			if part.Key == b.Part && part.Emblem != "" {
				e = part.Emblem
			}
		}
	}
	return e
}

// ThemeSource is the theme pack the configuration chooses (see
// ThemeSetting): its folder with "~" expanded, or a built-in pack.
func (c *Config) ThemeSource() theme.Source {
	if c.Theme.Dir != "" {
		return theme.Source{Dir: ExpandHome(c.Theme.Dir), Shown: c.Theme.Dir}
	}
	return theme.Source{Builtin: c.ThemeBuiltin()}
}

// ThemeBuiltin is the built-in pack in use when no folder is chosen.
func (c *Config) ThemeBuiltin() string {
	if c.Theme.Builtin == "" {
		return theme.BuiltinDefault
	}
	return c.Theme.Builtin
}

// TeamInfo is an effective team: key, label and colour. Project is true
// for the team of a project (see Config.Projects); About is then the
// project's own name or purpose ("" when none is configured).
type TeamInfo struct {
	Key     string `json:"key"`
	Label   string `json:"label"`
	Color   string `json:"color"`
	Project bool   `json:"project,omitempty"`
	About   string `json:"about,omitempty"`
	// Repos: a project's repositories, to sort its PR drafts.
	Repos []string `json:"repos,omitempty"`
	// PRPreviews: the project (or a part) asks for a chip without drafts.
	PRPreviews bool `json:"prPreviews,omitempty"`
}

// TeamOf returns the team key of a bot: its project, else its team, else "".
func TeamOf(b Bot) string {
	if b.Project != "" {
		return b.Project
	}
	return b.Team
}

// BoxOf returns the key of a bot's project box: its project,
// or "<project>/<part>" for a project split into parts; "" for none.
func BoxOf(b Bot) string {
	if b.Project == "" {
		return ""
	}
	if b.Part != "" {
		return b.Project + "/" + b.Part
	}
	return b.Project
}

func (c *Config) project(key string) (Project, bool) {
	for _, p := range c.Projects {
		if p.Key == key {
			return p, true
		}
	}
	return Project{}, false
}

// EffectiveTeams lists the teams used by bots in order of first use, with
// labels and colours (from the file or defaults). Every project is a team
// too (one, also when it is split into parts).
func (c *Config) EffectiveTeams() []TeamInfo {
	labels := map[string]Team{}
	for _, t := range c.Teams {
		labels[t.Key] = t
	}
	var out []TeamInfo
	seen := map[string]bool{}
	for _, b := range c.Bots {
		key := TeamOf(b)
		if key == "" || seen[key] {
			continue
		}
		seen[key] = true
		var info TeamInfo
		if p, ok := c.project(key); ok && b.Project != "" {
			info = TeamInfo{Key: key, Label: p.Label, Color: p.Color, Project: true, About: projectAbout(p), Repos: projectRepos(p), PRPreviews: projectPRPreviews(p)}
		} else {
			t := labels[key]
			info = TeamInfo{Key: key, Label: t.Label, Color: t.Color}
		}
		if info.Label == "" {
			info.Label = key
		}
		if info.Color == "" {
			info.Color = teamPalette[len(out)%len(teamPalette)]
		}
		out = append(out, info)
	}
	return out
}

// projectRepos lists the repositories of a project and of its parts.
func projectRepos(p Project) []string {
	out := append([]string(nil), p.Repos...)
	for _, part := range p.Parts {
		out = append(out, part.Repos...)
	}
	return out
}

// projectPRPreviews: the project or one of its parts is marked prPreviews.
func projectPRPreviews(p Project) bool {
	if p.PRPreviews {
		return true
	}
	for _, part := range p.Parts {
		if part.PRPreviews {
			return true
		}
	}
	return false
}

// projectAbout is a project team's About: the project's own
// About, else the distinct Abouts of its parts, joined.
func projectAbout(p Project) string {
	if p.About != "" {
		return p.About
	}
	var parts []string
	seen := map[string]bool{}
	for _, part := range p.Parts {
		if part.About != "" && !seen[part.About] {
			seen[part.About] = true
			parts = append(parts, part.About)
		}
	}
	return strings.Join(parts, ", ")
}

// BoxInfo is an effective project box: its key (see BoxOf), the team (the
// project's key), its label (the team's name), its About (the part's or
// else the project's own name or purpose; "" for none) and its colour.
type BoxInfo struct {
	Key   string `json:"key"`
	Team  string `json:"team"`
	Label string `json:"label"`
	About string `json:"about,omitempty"`
	Color string `json:"color"`
}

// PartSeparator joins a project's label and a part's label in the label of
// a part's box ("Orchard · Web").
const PartSeparator = " · "

// EffectiveBoxes lists the project boxes in order: the projects in
// order of first use by a bot, the parts of a project together, in the
// order of its parts list. Only boxes with at least one bot are listed. A
// part takes its own colour, else its project's.
func (c *Config) EffectiveBoxes() []BoxInfo {
	if len(c.Projects) == 0 {
		return nil
	}
	colors := map[string]string{}
	for _, t := range c.EffectiveTeams() {
		colors[t.Key] = t.Color
	}
	used := map[string]bool{}
	for _, b := range c.Bots {
		if k := BoxOf(b); k != "" {
			used[k] = true
		}
	}
	var out []BoxInfo
	done := map[string]bool{}
	for _, b := range c.Bots {
		p, ok := c.project(b.Project)
		if b.Project == "" || !ok || done[p.Key] {
			continue
		}
		done[p.Key] = true
		out = addProjectBoxes(out, p, colors[p.Key], used)
	}
	return out
}

// addProjectBoxes appends the boxes of one project: one for each part that has
// a bot, or one for the whole project when it has no parts.
func addProjectBoxes(out []BoxInfo, p Project, teamColor string, used map[string]bool) []BoxInfo {
	label := p.Label
	if label == "" {
		label = p.Key
	}
	if len(p.Parts) == 0 {
		return append(out, BoxInfo{Key: p.Key, Team: p.Key, Label: label, About: p.About, Color: teamColor})
	}
	for _, part := range p.Parts {
		key := p.Key + "/" + part.Key
		if !used[key] {
			continue
		}
		pl := part.Label
		if pl == "" {
			pl = part.Key
		}
		color := part.Color
		if color == "" {
			color = teamColor
		}
		about := part.About
		if about == "" {
			about = p.About
		}
		out = append(out, BoxInfo{Key: key, Team: p.Key, Label: label + PartSeparator + pl, About: about, Color: color})
	}
	return out
}

// ExpandHome replaces a leading "~" with the user's home folder.
func ExpandHome(p string) string {
	if p != "~" && !strings.HasPrefix(p, "~/") && !strings.HasPrefix(p, `~\`) {
		return p
	}
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		return p
	}
	return filepath.Join(home, p[1:])
}

// The kinds of board (BoardKind).
const (
	BoardNone   = ""       // no board: the Board tab says how to set one up
	BoardFolder = "folder" // board.dir names the folder to read
	BoardDemo   = "demo"   // the demo source's invented board (no board.dir)
)

// BoardKind says which board is shown: the folder board.dir names, else,
// with the demo source, an invented one, else none.
func (c *Config) BoardKind() string {
	switch {
	case c.Board.Dir != "":
		return BoardFolder
	case c.SourceKind() == SourceDemo:
		return BoardDemo
	}
	return BoardNone
}

// BoardDir returns board.dir with "~" expanded ("" when not set).
func (c *Config) BoardDir() string { return ExpandHome(c.Board.Dir) }

// BoardCommand returns board.command with "~" expanded ("" when not set:
// the board is then watch-only; always so for the invented demo board).
func (c *Config) BoardCommand() string { return ExpandHome(c.Board.Command) }

// DefaultReviewerRoles is the reviewer vocabulary of a board.
var DefaultReviewerRoles = []string{"reviewer"}

// BoardReviewerRoles returns board.reviewerRoles (lower case), or the
// default.
func (c *Config) BoardReviewerRoles() []string {
	var out []string
	for _, r := range c.Board.ReviewerRoles {
		if r = strings.ToLower(strings.TrimSpace(r)); r != "" {
			out = append(out, r)
		}
	}
	if len(out) == 0 {
		return append([]string(nil), DefaultReviewerRoles...)
	}
	return out
}
