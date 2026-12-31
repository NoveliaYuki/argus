package config

import (
	"fmt"
	"maps"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strings"
	"time"
	_ "time/tzdata" // time zones must validate the same way on every system
	"unicode/utf8"

	"agentmonitor/internal/theme"
)

var (
	idRe         = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`)
	tokenRe      = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,39}$`)
	teamKeyRe    = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,31}$`)
	colorRe      = regexp.MustCompile(`^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$`)
	phraseKeyRe  = regexp.MustCompile(PhraseKeyPattern)
	placeholder  = regexp.MustCompile(`\{[^{}]*\}`)
	commandRe    = regexp.MustCompile(`^[A-Za-z0-9._+-]+$`)
	shellMetaSet = "\"'`$;&|<>\n\r\t\x00"
)

// Limits for free text.
const (
	maxName        = 64
	maxRole        = 40
	maxDescription = 300
	maxModel       = 80
	maxLabel       = 40
	maxAbout       = 80 // a project's own name or purpose (a tooltip)
	maxPhrase      = 80
	maxPhraseKey   = 64 // characters of a mail subject prefix
	maxPhraseWords = 6  // words of a mail subject prefix
	maxBots        = 500
)

// Validate checks a decoded configuration. raw is the generic JSON value the
// configuration was decoded from (used to tell "left out" from "set to 0");
// it may be nil for configurations built in code.
func Validate(c *Config, raw any) Problems {
	var ps Problems
	top, _ := raw.(map[string]any)
	validateVersion(c, top, &ps)
	validatePort(c, top, &ps)
	validateSource(c, &ps)
	validateRefresh(c, top, &ps)
	validateActivityLog(c, top, &ps)
	if c.Updates.Dir != "" {
		checkPath("updates.dir", c.Updates.Dir, &ps)
	}
	validateContainers(c.Containers, &ps)
	validatePRDrafts(c.PRDrafts, &ps)
	if c.Roster.File != "" {
		checkPath("roster.file", c.Roster.File, &ps)
	}
	validateBoard(c.Board, &ps)
	validateSuites(c.Suites, &ps)
	validateExpenses(c.Expenses, top, &ps)
	validateWork(c.Work, &ps)
	validateAccess(c.Access, &ps)
	validateWeather(&c.Weather, &ps)
	validateTheme(c.Theme, &ps)
	validateUI(c.UI, &ps)
	validatePhrases(c.MailPhrases, &ps)
	validateAuthorAliases(c.AuthorAliases, &ps)
	validateAuthorMarks(c.AuthorMarks, &ps)
	validateBots(c, &ps)
	validateTeams(c, &ps)
	validateProjects(c, &ps)
	return ps
}

// validateVersion checks version, which a file may not leave out.
func validateVersion(c *Config, top map[string]any, ps *Problems) {
	if top != nil {
		if _, ok := top["version"]; !ok {
			ps.add("version", fmt.Sprintf("is missing; add \"version\": %d at the top of the file", Version))
			return
		}
	}
	if c.Version != Version {
		ps.add("version", fmt.Sprintf("is %d, but this program reads version %d", c.Version, Version))
	}
}

func validatePort(c *Config, top map[string]any, ps *Problems) {
	if _, set := top["port"]; !set && c.Port == 0 {
		return
	}
	if c.Port < 1 || c.Port > 65535 {
		ps.add("port", fmt.Sprintf("is %d; it must be between 1 and 65535 (leave it out for %d)", c.Port, DefaultPort))
	}
}

// validateRefresh checks source.refreshSeconds (0 when left out; given as 0
// it is wrong too).
func validateRefresh(c *Config, top map[string]any, ps *Problems) {
	src, _ := top["source"].(map[string]any)
	r := c.Source.RefreshSeconds
	if _, set := src["refreshSeconds"]; !set && r == 0 {
		return
	}
	if r < MinRefreshSeconds || r > MaxRefreshSeconds {
		ps.add("source.refreshSeconds", fmt.Sprintf("is %d; it must be a whole number of seconds from %d to %d (leave it out for %d): how often everything is re-read from Orca while a page is open, besides the change notifications",
			r, MinRefreshSeconds, MaxRefreshSeconds, DefaultRefreshSeconds))
	}
}

func validateContainers(c Containers, ps *Problems) {
	if c.Socket != "" {
		checkPath("containers.socket", c.Socket, ps)
	}
	if c.Stacks.Dir != "" {
		checkPath("containers.stacks.dir", c.Stacks.Dir, ps)
	}
	if len(c.Stacks.Hosts) > 10 {
		ps.add("containers.stacks.hosts", "lists more than 10 hosts")
	}
	for i, h := range c.Stacks.Hosts {
		if !validStackHost(h) {
			ps.add(fmt.Sprintf("containers.stacks.hosts[%d]", i), fmt.Sprintf("%q must be a plain host name such as gitlab.com (no scheme, port or path)", cutRunes(h, 60)))
		}
	}
}

func validatePRDrafts(d PRDrafts, ps *Problems) {
	if d.Dir != "" {
		checkPath("prDrafts.dir", d.Dir, ps)
	}
	validateRepos(d.Repos, ps)
	if d.AuthorAvatar != "" {
		checkPath("prDrafts.authorAvatar", d.AuthorAvatar, ps)
	}
	if a := d.Author; a != "" && !loginRe.MatchString(a) {
		ps.add("prDrafts.author", fmt.Sprintf("%q must be a GitHub login (letters, digits and \"-\", at most 39)", cutRunes(a, 60)))
	}
	if h := d.StaleFetchHours; h < 0 || h > 8760 {
		ps.add("prDrafts.staleFetchHours", fmt.Sprintf("is %d; it must be a whole number of hours from 1 to 8760 (leave it out for %d)", h, DefaultStaleFetchHours))
	}
}

// validateActivityLog checks activityLog.days (0 keeps lines by size only)
// and activityLog.maxMB (0 when left out; given as 0 it is wrong too).
func validateActivityLog(c *Config, top map[string]any, ps *Problems) {
	al, _ := top["activityLog"].(map[string]any)
	if c.ActivityLog.Days != nil {
		if d := *c.ActivityLog.Days; d < 0 || d > MaxActivityLogDays {
			ps.add("activityLog.days", fmt.Sprintf("is %d; it must be a whole number of days from 0 to %d (leave it out for %d; 0 keeps lines by size only): how long the history keeps a line",
				d, MaxActivityLogDays, DefaultActivityLogDays))
		}
	}
	if _, set := al["maxMB"]; set || c.ActivityLog.MaxMB != 0 {
		if m := c.ActivityLog.MaxMB; m < 1 || m > MaxActivityLogMaxMB {
			ps.add("activityLog.maxMB", fmt.Sprintf("is %d; it must be a whole number of megabytes from 1 to %d (leave it out for %d): how large the history file may grow before its oldest lines go",
				m, MaxActivityLogMaxMB, DefaultActivityLogMaxMB))
		}
	}
}

func validateSource(c *Config, ps *Problems) {
	s := c.Source
	switch s.Kind {
	case "", SourceOrca, SourceDemo:
	default:
		ps.add("source.kind", fmt.Sprintf("is %q; use \"orca\" for live data or \"demo\" for invented activity", s.Kind))
	}
	if s.BotsDir != "" {
		checkPath("source.botsDir", s.BotsDir, ps)
	}
	if s.DataDir != "" {
		checkPath("source.dataDir", s.DataDir, ps)
	}
	if s.OrcaCommand != "" {
		cmd := s.OrcaCommand
		if isFullPath(cmd) {
			if strings.ContainsAny(cmd, shellMetaSet) {
				ps.add("source.orcaCommand", "must be a plain command name or a full path, without quotes, line breaks or shell symbols")
			}
		} else if !commandRe.MatchString(cmd) {
			ps.add("source.orcaCommand", fmt.Sprintf("%q must be a plain command name (like \"orca\") or a full path", cmd))
		}
	}
	if s.StaleAfterMinutes < 0 || s.StaleAfterMinutes > 7*24*60 {
		ps.add("source.staleAfterMinutes", "must be between 1 and 10080 (one week)")
	}
	if s.Seed < 0 {
		ps.add("source.seed", "must be zero or a positive whole number")
	}
}

// validateBoard checks board.dir and board.command: full paths; the
// command also without quotes or shell symbols (it is never run through a
// shell, but a path that needs them is a mistake).
func validateBoard(b Board, ps *Problems) {
	if b.Dir != "" {
		checkPath("board.dir", b.Dir, ps)
	}
	if len(b.ReviewerRoles) > 12 {
		ps.add("board.reviewerRoles", "names more than 12 role words")
	}
	for i, r := range b.ReviewerRoles {
		if strings.TrimSpace(r) == "" || len(r) > 40 || strings.ContainsAny(r, "\x00\n\r") {
			ps.add(fmt.Sprintf("board.reviewerRoles[%d]", i), "must be a role word of 1 to 40 characters, such as \"reviewer\"")
		}
	}
	if b.Command != "" {
		checkPath("board.command", b.Command, ps)
		if strings.ContainsAny(b.Command, shellMetaSet) {
			ps.add("board.command", "must be the plain path of the board tool, without quotes, line breaks or shell symbols (it is run with a fixed list of arguments, never through a shell)")
		}
		if strings.HasSuffix(b.Command, "/") || strings.HasSuffix(b.Command, `\`) {
			ps.add("board.command", "is a folder; give the path of the board tool itself")
		}
	}
}

// validateSuites checks suites.dir and suites.command like the board's.
func validateSuites(b Suites, ps *Problems) {
	if b.Dir != "" {
		checkPath("suites.dir", b.Dir, ps)
	}
	if b.Command != "" {
		checkPath("suites.command", b.Command, ps)
		if strings.ContainsAny(b.Command, shellMetaSet) {
			ps.add("suites.command", "must be the plain path of the queue tool, without quotes, line breaks or shell symbols (it is run with a fixed list of arguments, never through a shell)")
		}
		if strings.HasSuffix(b.Command, "/") || strings.HasSuffix(b.Command, `\`) {
			ps.add("suites.command", "is a folder; give the path of the queue tool itself")
		}
	}
}

// validateExpenses checks expenses.file and expenses.fallbackFxRate.
func validateExpenses(e ExpensesConfig, top map[string]any, ps *Problems) {
	if e.File != "" {
		checkPath("expenses.file", e.File, ps)
	}
	ex, _ := top["expenses"].(map[string]any)
	_, set := ex["fallbackFxRate"]
	if !set && e.FallbackFXRate == 0 {
		return
	}
	if e.FallbackFXRate <= 0 || e.FallbackFXRate > MaxFallbackFXRate {
		ps.add("expenses.fallbackFxRate", fmt.Sprintf("is %v; it must be greater than 0 and at most %v (leave it out for %v)", e.FallbackFXRate, MaxFallbackFXRate, DefaultFallbackFXRate))
	}
}

// validateWork checks the work feed: exactly one of command and file, argument
// lists of plain non-empty words, the answer template names the task and the
// option, and the intervals are in range.
func validateWork(w Work, ps *Problems) {
	if len(w.Command) > 0 && w.File != "" {
		ps.add("work", "sets both command and file; give one of them")
	}
	if w.File != "" {
		checkPath("work.file", w.File, ps)
	}
	validateAsys(w.Asys, ps)
	checkArgs("work.command", w.Command, ps)
	checkArgs("work.answer_command", w.AnswerCommand, ps)
	checkPlaceholders(w.AnswerCommand, ps)
	if w.Interval < 0 || w.Interval > MaxWorkInterval {
		ps.add("work.interval", fmt.Sprintf("is %d; it must be a whole number of seconds from 1 to %d (leave it out for %d)", w.Interval, MaxWorkInterval, DefaultWorkInterval))
	}
	if w.Timeout < 0 || w.Timeout > MaxWorkTimeout {
		ps.add("work.timeout", fmt.Sprintf("is %d; it must be a whole number of seconds from 1 to %d (leave it out for %d)", w.Timeout, MaxWorkTimeout, DefaultWorkTimeout))
	}
}

// checkArgs checks the argument list of a command.
func checkArgs(where string, list []string, ps *Problems) {
	if len(list) > MaxWorkArgs {
		ps.add(where, fmt.Sprintf("has more than %d arguments", MaxWorkArgs))
		return
	}
	for i, a := range list {
		if strings.ContainsRune(a, 0) || len(a) > MaxWorkArgLen || strings.ContainsAny(a, "\n\r") {
			ps.add(fmt.Sprintf("%s[%d]", where, i), "must be one argument of at most 1024 characters without line breaks")
		}
	}
	if len(list) > 0 && strings.TrimSpace(list[0]) == "" {
		ps.add(where+"[0]", "must be the program to run")
	}
}

// checkPlaceholders checks that the answer command takes the task and the
// option.
func checkPlaceholders(command []string, ps *Problems) {
	if len(command) == 0 {
		return
	}
	joined := strings.Join(command, "\x00")
	for _, ph := range []string{"{task}", "{option}"} {
		if !strings.Contains(joined, ph) {
			ps.add("work.answer_command", "must use "+ph+" (it is replaced by the checked value; the command is never run through a shell)")
		}
	}
}

var asysEnvKeyRe = regexp.MustCompile(`^ASYS_[A-Z0-9_]{1,56}$`)

// validateAsys checks work.asys: a full path for the program, only ASYS_*
// environment names with plain values, a timeout in range.
func validateAsys(a Asys, ps *Problems) {
	for _, ev := range slices.Sorted(maps.Keys(a.Watch)) {
		paths := a.Watch[ev]
		if !slices.Contains(WatchEvents, ev) {
			ps.add("work.asys.watch."+ev, "is not an event: use memory, usage or system")
			continue
		}
		if len(paths) > MaxAsysWatch {
			ps.add("work.asys.watch."+ev, fmt.Sprintf("has more than %d paths", MaxAsysWatch))
		}
		for i, p := range paths {
			checkPath(fmt.Sprintf("work.asys.watch.%s[%d]", ev, i), p, ps)
		}
	}
	if a.Bin == "" {
		if len(a.Env) > 0 || a.Timeout != 0 {
			ps.add("work.asys.bin", "is needed when work.asys has other settings")
		}
		return
	}
	checkPath("work.asys.bin", a.Bin, ps)
	if len(a.Env) > MaxAsysEnv {
		ps.add("work.asys.env", fmt.Sprintf("has more than %d entries", MaxAsysEnv))
	}
	for _, k := range slices.Sorted(maps.Keys(a.Env)) {
		v := a.Env[k]
		if !asysEnvKeyRe.MatchString(k) {
			ps.add("work.asys.env."+k, "is not allowed: only names like ASYS_HOME or ASYS_PYTHON (ASYS_ and capital letters, digits, _)")
		}
		if strings.ContainsAny(v, "\x00\n\r") || len(v) > MaxAsysEnvValue {
			ps.add("work.asys.env."+k, "must be one line of at most 1024 characters")
		}
	}
	if a.Timeout < 0 || a.Timeout > MaxAsysTimeout {
		ps.add("work.asys.timeout", fmt.Sprintf("is %d; it must be a whole number of seconds from 1 to %d (leave it out for %d)", a.Timeout, MaxAsysTimeout, DefaultAsysTimeout))
	}
}

// MaxTailnetLogins limits access.tailnet_logins.
const MaxTailnetLogins = 16

var (
	tailnetLoginRe = regexp.MustCompile(`^[^\s@,;<>"']{1,64}@[A-Za-z0-9][A-Za-z0-9.-]{0,251}$`)
	tailnetHostRe  = regexp.MustCompile(`^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?)*\.ts\.net$`)
)

// validateAccess checks the tailnet access: with the mode on there must be
// at least one login (an address, never "tagged-devices") and the exact host
// name of the served page, a name ending in .ts.net in lower case.
func validateAccess(a Access, ps *Problems) {
	if len(a.TailnetLogins) > MaxTailnetLogins {
		ps.add("access.tailnet_logins", fmt.Sprintf("has more than %d logins", MaxTailnetLogins))
	}
	for i, l := range a.TailnetLogins {
		if !tailnetLoginRe.MatchString(l) || strings.EqualFold(l, "tagged-devices") {
			ps.add(fmt.Sprintf("access.tailnet_logins[%d]", i), fmt.Sprintf("%q must be a Tailscale login such as owner@example.com", cutRunes(l, 60)))
		}
	}
	if a.TailnetHost != "" && !tailnetHostRe.MatchString(a.TailnetHost) {
		ps.add("access.tailnet_host", fmt.Sprintf("%q must be the full lower-case name of this computer in the tailnet, ending in .ts.net, without https:// or a port", cutRunes(a.TailnetHost, 80)))
	}
	if a.TailnetPort != 0 && (a.TailnetPort < 1024 || a.TailnetPort > 65535) {
		ps.add("access.tailnet_port", fmt.Sprintf("%d must be a port between 1024 and 65535", a.TailnetPort))
	}
	if a.Tailnet {
		if a.TailnetPort == 0 {
			ps.add("access.tailnet_port", "is missing while access.tailnet is on; give the local port that `tailscale serve` points at (not the main port)")
		}
		if len(a.TailnetLogins) == 0 {
			ps.add("access.tailnet_logins", "is empty while access.tailnet is on; list the logins that may open the page")
		}
		if a.TailnetHost == "" {
			ps.add("access.tailnet_host", "is empty while access.tailnet is on; give the name `tailscale serve` shows, for example studio.example-tailnet.ts.net")
		}
	}
}

func isFullPath(p string) bool {
	return filepath.IsAbs(p) || strings.HasPrefix(p, "/") || p == "~" || strings.HasPrefix(p, "~/") || strings.HasPrefix(p, `~\`)
}

func checkPath(where, p string, ps *Problems) {
	switch {
	case strings.TrimSpace(p) != p:
		ps.add(where, "has spaces at the start or end")
	case strings.ContainsAny(p, "\x00\n\r"):
		ps.add(where, "contains a line break or a zero byte")
	case !isFullPath(p):
		ps.add(where, fmt.Sprintf("is %q; give a full path (starting with / or ~/)", p))
	}
}

func validateWeather(w *Weather, ps *Problems) {
	if !w.Enabled {
		return
	}
	if strings.TrimSpace(w.Label) == "" {
		ps.add("weather.label", "is needed when the weather mood is on (a short place name)")
	} else {
		checkText("weather.label", w.Label, maxLabel, ps)
	}
	if w.Latitude < -90 || w.Latitude > 90 {
		ps.add("weather.latitude", "must be between -90 and 90")
	}
	if w.Longitude < -180 || w.Longitude > 180 {
		ps.add("weather.longitude", "must be between -180 and 180")
	}
	if w.Latitude == 0 && w.Longitude == 0 {
		ps.add("weather", "needs latitude and longitude when the weather mood is on")
	}
	if w.TimeZone == "" {
		ps.add("weather.timeZone", "is needed when the weather mood is on, for example \"Europe/Berlin\"")
	} else if _, err := time.LoadLocation(w.TimeZone); err != nil || w.TimeZone == "Local" {
		ps.add("weather.timeZone", fmt.Sprintf("%q is not a known time zone (use a name like \"Europe/Berlin\" or \"UTC\")", w.TimeZone))
	}
}

// validateUI checks ui.theme: "dark", "light" or "system".
func validateUI(u UI, ps *Problems) {
	for _, t := range UIThemes {
		if u.Theme == "" || u.Theme == t {
			return
		}
	}
	ps.add("ui.theme", fmt.Sprintf("is %q; use \"dark\" (the default), \"light\" or \"system\" (follow the computer's own setting): the page's appearance for a browser that has not chosen one in Settings", u.Theme))
}

// validateTheme checks the theme setting: a folder or a built-in pack, not
// both. The pack itself is checked when it is loaded (see CheckTheme).
func validateTheme(s ThemeSetting, ps *Problems) {
	switch {
	case s.Dir != "" && s.Builtin != "":
		ps.add("theme", `give either "dir" (a pack in a folder of yours) or "builtin" (a pack of the program), not both`)
	case s.Dir != "":
		checkPath("theme.dir", s.Dir, ps)
	case s.Builtin != "" && !theme.IsBuiltin(s.Builtin):
		ps.add("theme.builtin", fmt.Sprintf("%q is not a built-in theme; choose one of: %s", s.Builtin, strings.Join(theme.BuiltinNames(), ", ")))
	}
}

func validatePhrases(m map[string]string, ps *Problems) {
	for _, k := range sortedStringKeys(m) {
		v := m[k]
		where := "mailPhrases." + k
		if !phraseKeyRe.MatchString(k) || len(k) > maxPhraseKey {
			ps.add(where, fmt.Sprintf("the subject prefix must be one to %d upper-case words (letters, digits, - or _) with single spaces between them, at most %d characters (for example \"TASK\" or \"NEEDS REVIEW\")", maxPhraseWords, maxPhraseKey))
		}
		if strings.TrimSpace(v) == "" {
			ps.add(where, "the phrase is empty")
			continue
		}
		checkText(where, v, maxPhrase, ps)
		for _, ph := range placeholder.FindAllString(v, -1) {
			if ph != "{to}" {
				ps.add(where, fmt.Sprintf("unknown placeholder %s; only {to} (the receiver's name) is available", ph))
			}
		}
		if strings.Count(v, "{to}") > 1 {
			ps.add(where, "uses {to} more than once")
		}
	}
}

func validateAuthorAliases(m map[string]string, ps *Problems) {
	for _, k := range sortedStringKeys(m) {
		from, to := strings.TrimSpace(k), strings.TrimSpace(m[k])
		if from == "" || to == "" || from == to {
			continue
		}
		where := "authorAliases." + from
		checkText(where, from, maxName, ps)
		checkText(where, to, maxName, ps)
	}
}

func validateAuthorMarks(m map[string]AuthorMark, ps *Problems) {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		author := strings.TrimSpace(k)
		if author == "" {
			ps.add("authorMarks", "has an empty author name")
			continue
		}
		where := "authorMarks." + author
		checkText(where, author, maxName, ps)
		v := m[k]
		shape := strings.TrimSpace(v.Shape)
		if !slices.Contains(AuthorMarkShapes, shape) {
			ps.add(where+".shape", fmt.Sprintf("must be one of %s (got %q)", strings.Join(AuthorMarkShapes, ", "), shape))
		}
		tone := strings.TrimSpace(v.Tone)
		if !slices.Contains(AuthorMarkTones, tone) {
			ps.add(where+".tone", fmt.Sprintf("must be one of %s (got %q)", strings.Join(AuthorMarkTones, ", "), tone))
		}
	}
}

func sortedStringKeys(m map[string]string) []string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}

func checkText(where, s string, max int, ps *Problems) {
	if !utf8.ValidString(s) {
		ps.add(where, "contains invalid characters")
		return
	}
	if strings.ContainsAny(s, "\n\r\t") {
		ps.add(where, "must be one line")
	}
	if n := utf8.RuneCountInString(s); n > max {
		ps.add(where, fmt.Sprintf("is %d characters long; keep it to %d", n, max))
	}
}

var stackHostRe = regexp.MustCompile(`^[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$`)

func validStackHost(h string) bool { return stackHostRe.MatchString(h) }
