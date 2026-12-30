package usagesys

import (
	"cmp"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"

	"agentmonitor/internal/redact"
)

// Known is one bot as the pages know it: the name they show and the folder it
// lives in.
type Known struct {
	ID, Name, Folder string
	// also are the other names the ledger may give the folder in full.
	also []string
}

// The ledger names a source after its transcript folder: the folder's path
// with every other character than a letter or digit written as "-" (a prefix
// common to the bots' folders is left off).
var notPlain = regexp.MustCompile(`[^A-Za-z0-9]`)

func encodePath(p string) string { return notPlain.ReplaceAllString(p, "-") }

// source is what one or more ledger names stand for.
type source struct {
	key   string   // what may be summed: one bot, or one ledger name
	names []string // the name to show, then longer ones to fall back on
	tip   string   // its folder
	rank  int      // who keeps a name both want: a bot, a plain name, a folder
}

const (
	isBot = iota
	isPlain
	isFolder
)

// The kinds agent-sys gives a row, beside the "workers" the pages add.
const (
	kindBot     = "bot"
	kindProject = "project"
	kindOther   = "other"
)

// The one name of the folders of no known bot or project.
const otherFolders = "Other folders"

// others is the source of those folders, and of names that may not be shown.
var others = source{key: "other folders", names: []string{otherFolders}, rank: isPlain}

// written is a name as the pages write it: agent-sys writes the one for the
// folders of no known bot or project small.
func written(name string) string {
	if strings.EqualFold(name, otherFolders) {
		return otherFolders
	}
	return name
}

// findBot finds the bot a ledger name stands for, or -1. A full path is a
// bot's folder. A plain name is looked for among the folder names of all bots,
// then among the ids, then among the shown names.
func findBot(raw string, known []Known) int {
	matches := []func(Known) bool{
		func(k Known) bool { return k.Folder != "" && encodePath(k.Folder) == raw },
		func(k Known) bool { return slices.Contains(k.also, raw) },
	}
	if !strings.HasPrefix(raw, "-") {
		matches = []func(Known) bool{
			func(k Known) bool {
				return k.Folder != "" && strings.EqualFold(encodePath(filepath.Base(k.Folder)), raw)
			},
			func(k Known) bool { return strings.EqualFold(raw, k.ID) },
			func(k Known) bool { return raw == k.Name },
		}
	}
	for _, match := range matches {
		if i := slices.IndexFunc(known, match); i >= 0 {
			return i
		}
	}
	return -1
}

// findOwner finds the bot whose folder a ledger name in full is, or that of a
// worktree created in it, or -1.
func findOwner(raw string, known []Known) int {
	if i := findBot(raw, known); i >= 0 {
		return i
	}
	if base, _, worktree := strings.Cut(raw, "--claude-worktrees-"); worktree {
		return findBot(base, known)
	}
	return -1
}

// botSource is the source of a known bot; raw is a ledger name of it.
func botSource(i int, raw string, known []Known) source {
	k := known[i]
	tip := shownLedger(raw)
	if k.Folder != "" {
		tip = shownPath(k.Folder)
	}
	return source{key: "bot " + strconv.Itoa(i), names: []string{k.Name, k.Name + " (" + k.ID + ")"}, tip: tip, rank: isBot}
}

// findSource finds what a ledger name stands for: a bot, else a folder.
func findSource(raw string, known []Known) source {
	if i := findBot(raw, known); i >= 0 {
		return botSource(i, raw, known)
	}
	if !strings.HasPrefix(raw, "-") {
		return source{key: "raw " + raw, names: []string{written(raw)}, tip: written(shownLedger(raw)), rank: isPlain}
	}
	short, long := shortFolder(raw)
	tip := shownLedger(raw) // also the last name to fall back on: the home part is "~"
	return source{key: "raw " + raw, names: []string{short, long, tip}, tip: tip, rank: isFolder}
}

// rowSource tells whom a row, or a top bot, of agent-sys belongs to, by the
// rules the running week and a saved one share. A job's session and a folder
// below the work folder are the workers'. A bot's own folder, or a worktree of
// it, is the bot's. Any other is what agent-sys says: a bot's (under its
// configured name), a project's, or one of the other folders, where a name that
// may not be shown goes too.
//
// kind is "" where the row has none the pages know (an older or a newer work
// system) and is not below the work folder: then there is no source, and each
// view reads the row by itself.
func rowSource(row map[string]any, known []Known, work workFolder) (s source, kind string) {
	raw, _ := row["bot"].(string)
	said := str(row, "kind", 20)
	if said != kindBot && said != kindProject && said != kindOther {
		said = "" // also "workers", which only the rules below give
	}
	if strings.HasPrefix(raw, "worker:") {
		return source{}, kindWorkers
	}
	owner := -1
	if work.holds(raw) {
		if owner = findOwner(raw, known); owner < 0 {
			return source{}, kindWorkers
		}
	} else if said != "" {
		owner = findOwner(raw, known)
	}
	switch {
	case owner >= 0:
		return botSource(owner, raw, known), kindBot
	case said == "":
		return source{}, ""
	case said == kindOther:
		return others, kindOther
	}
	return saidSource(row, raw, said, known)
}

// saidSource is the source agent-sys itself names for a row no folder places:
// said is its kind, a bot's or a project's.
func saidSource(row map[string]any, raw, said string, known []Known) (source, string) {
	full, _ := row["name"].(string)
	name, ok := cleanName(redact.Line(full, maxName))
	if !ok {
		return others, kindOther
	}
	if said == kindBot {
		if i := findBot(name, known); i >= 0 {
			return botSource(i, raw, known), kindBot
		}
	}
	s := findSource(name, nil) // shortens a name that is a folder's
	s.key = "said " + said + " " + name
	s.tip = findSource(raw, nil).tip
	if strings.HasPrefix(raw, "project:") {
		// A reader who is told no folders gets the whole name in its place.
		if s.tip = redact.Line(full, 0); !showable(s.tip) {
			s.tip = ""
		}
	}
	return s, said
}

// afterHome is what follows the home folder in a ledger name ("" for the home
// folder itself).
func afterHome(raw string) (string, bool) {
	home, _ := os.UserHomeDir()
	if len(home) <= 1 {
		return raw, false
	}
	enc := encodePath(home)
	if raw == enc {
		return "", true
	}
	if rest, ok := strings.CutPrefix(raw, enc+"-"); ok {
		return rest, true
	}
	return raw, false
}

// Folders most people keep their projects in: at most one of each group is
// left off the front of a name, in this order.
var shelves = [][]string{{"Documents", "Desktop"}, {"Projects", "Developer"}}

// shortFolder gives an encoded path's short name and its longer one (all that
// follows the home folder). Only the home folder and those shelves are left
// off: any other "-" may belong to a folder's own name. The disk is never
// asked: reading such a folder only for its name could make the system ask the
// person for permission.
func shortFolder(raw string) (short, long string) {
	rest, own := afterHome(raw)
	if own && rest == "" {
		return "~", "~"
	}
	long = strings.Trim(rest, "-")
	if long == "" { // a name in letters the ledger writes as "-" only
		name := shownLedger(raw) // not "~", which is the home folder's own
		return name, name
	}
	short = long
	for _, group := range shelves {
		for _, shelf := range group {
			if after, ok := strings.CutPrefix(short, shelf+"-"); own && ok {
				short = strings.TrimLeft(after, "-")
				break
			}
		}
	}
	return short, long
}

// shownLedger is a ledger name as a tooltip shows it: the home part as "~",
// redacted.
func shownLedger(raw string) string {
	if rest, own := afterHome(raw); own {
		raw = "~"
		if rest != "" {
			raw += "-" + rest
		}
	}
	return redact.Line(raw, 0)
}

// shownPath is a path as a tooltip shows it: the home folder as "~", redacted.
func shownPath(p string) string {
	if home, _ := os.UserHomeDir(); len(home) > 1 && (p == home || strings.HasPrefix(p, home+string(filepath.Separator))) {
		p = "~" + p[len(home):]
	}
	return redact.Line(p, 0)
}

// The project was renamed: what still comes under its old name is counted and
// shown under the one it has. Paths and ids keep the old one.
const (
	projectName    = "Argus"
	oldProjectName = "agent-monitor"
)

func isProject(name string) bool {
	return name == projectName || strings.EqualFold(name, oldProjectName)
}

// projectBot is the source of the bot that has the project's name, where one of
// the entries is its own; of several, the one with the first key.
func projectBot(all []filing) (bot source, found bool) {
	for _, f := range all {
		if f.s.rank == isBot && f.s.names[0] == projectName && (!found || f.s.key < bot.key) {
			bot, found = f.s, true
		}
	}
	return
}

// filing is a row, or a top bot, and whom it belongs to read by itself.
type filing struct {
	folder string // its "bot": a ledger name
	s      source
	kind   string
}

// kindOrder is the order in which kinds win where one series is said several.
func kindOrder(kind string) int {
	return slices.Index([]string{kindBot, kindProject, kindOther, ""}, kind)
}

// oneSeries makes one series of the entries of one folder that want one name,
// whatever kind each says: all go to a known bot's source, else to the one said
// to be a bot, a project or other, in this order. Each source then has one kind,
// so that no name reads as two. The project, under either of its names, is one
// too: its bot's, where that is among them. It tells whom each entry belongs to
// among all.
func oneSeries(all []filing) func(filing) (source, string) {
	bot, hasBot := projectBot(all)
	// The folders of no known bot or project have one name: whatever else is
	// called so is one of them.
	plain := func(f filing) filing {
		switch {
		case f.s.rank == isBot:
		case f.s.names[0] == otherFolders:
			f.s, f.kind = others, kindOther
		case isProject(f.s.names[0]) && hasBot:
			f.s, f.kind = bot, kindBot
		case isProject(f.s.names[0]):
			f.s = source{key: "project " + projectName, names: []string{projectName}, tip: f.s.tip, rank: isPlain}
		}
		return f
	}
	wants := func(f filing) [2]string { return [2]string{f.folder, redact.Line(f.s.names[0], maxName)} }
	order := func(f filing) int {
		if f.s.rank == isBot {
			return -1
		}
		return kindOrder(f.kind)
	}
	first := map[[2]string]filing{}
	for _, f := range all {
		f = plain(f)
		had, seen := first[wants(f)]
		if !seen || cmp.Or(cmp.Compare(order(f), order(had)), cmp.Compare(f.s.key, had.s.key)) < 0 {
			first[wants(f)] = f
		}
	}
	filed := func(f filing) filing {
		f = plain(f)
		// Without a folder nothing tells that two entries are of one.
		if had, seen := first[wants(f)]; seen && f.folder != "" {
			f.s = had.s
		}
		return f
	}
	kinds := map[string]string{}
	for _, f := range all {
		f = filed(f)
		if had, seen := kinds[f.s.key]; !seen || kindOrder(f.kind) < kindOrder(had) {
			kinds[f.s.key] = f.kind
		}
	}
	return func(f filing) (source, string) {
		f = filed(f)
		return f.s, kinds[f.s.key]
	}
}

// shownNames gives each source a name no other source has: where two want the
// same one, folders (and bots that share a name) take their longer names. A
// source whose name may not be shown gets "".
func shownNames(srcs map[string]source) map[string]string {
	keys := make([]string, 0, len(srcs))
	choices := map[string][]string{} // the names a source can be shown under
	for key, s := range srcs {
		keys = append(keys, key)
		if c := showableNames(s.names); c != nil {
			choices[key] = c
		}
	}
	sort.Slice(keys, func(i, j int) bool {
		if a, b := srcs[keys[i]].rank, srcs[keys[j]].rank; a != b {
			return a < b
		}
		return keys[i] < keys[j]
	})
	at := map[string]int{}
	name := func(key string) string {
		if c := choices[key]; len(c) > 0 {
			return c[at[key]]
		}
		return ""
	}
	for lengthen(keys, srcs, choices, at) {
	}
	// Names still equal (two long ones cut alike) are numbered.
	out, taken := map[string]string{}, map[string]bool{}
	for _, key := range keys {
		if len(choices[key]) == 0 {
			out[key] = ""
			continue
		}
		n := name(key)
		for i := 2; taken[n]; i++ {
			end := " (" + strconv.Itoa(i) + ")"
			n = redact.Line(name(key), maxName-len(end)) + end
		}
		out[key], taken[n] = n, true
	}
	return out
}

// showableNames are those of a source's names that may be shown; none when the
// first one may not: a refused name stays refused.
func showableNames(names []string) []string {
	var out []string
	for i, n := range names {
		n, ok := cleanName(redact.Line(n, maxName))
		if ok {
			out = append(out, n)
		} else if i == 0 {
			break
		}
	}
	return out
}

// lengthen moves every source that shares its name, and may give way, to its
// next one; at holds the place of each in its choices. It says whether any
// moved.
func lengthen(keys []string, srcs map[string]source, choices map[string][]string, at map[string]int) (moved bool) {
	wanted, bots := map[string][]string{}, map[string]int{}
	for _, key := range keys {
		n := ""
		if c := choices[key]; len(c) > 0 {
			n = c[at[key]]
		}
		wanted[n] = append(wanted[n], key)
		if srcs[key].rank == isBot {
			bots[n]++
		}
	}
	for n, who := range wanted {
		for _, key := range who {
			rank := srcs[key].rank
			if len(who) > 1 && (rank == isFolder || rank == isBot && bots[n] > 1) && at[key]+1 < len(choices[key]) {
				at[key]++
				moved = true
			}
		}
	}
	return moved
}

// filed says whose a row is: the key of its source, or nothing for a job's and
// the workers'.
type filed struct{ key, kind string }

// ledgerRows are the rows of the ledger's answer, the older keyed form turned
// into the list.
func ledgerRows(doc map[string]any) []any {
	list, ok := doc["rows"].([]any)
	if ok {
		return list
	}
	for k, v := range doc {
		m, _ := v.(map[string]any)
		if i := strings.LastIndex(k, "|"); m != nil && i >= 0 {
			row := map[string]any{"bot": k[:i], "day": k[i+1:]}
			for f, n := range m {
				row[f] = n
			}
			list = append(list, row)
		}
	}
	return list
}

// readRows reads each row as a saved week reads its rows: of says whose the
// workers' rows are, read holds the rows of a bot or folder by their place.
func readRows(list []any, known []Known, work workFolder) (of []filed, read map[int]filing) {
	of, read = make([]filed, len(list)), map[int]filing{}
	for i, it := range list {
		m, _ := it.(map[string]any)
		raw, _ := m["bot"].(string)
		if m == nil {
			continue
		}
		if strings.HasPrefix(raw, "worker:") {
			if _, ok := cleanName(raw); !ok {
				of[i].kind = kindWorkers
			}
			continue
		}
		s, kind := rowSource(m, known, work)
		switch kind {
		case kindWorkers:
			of[i].kind = kind
			continue
		case "":
			s = findSource(raw, known)
		}
		read[i] = filing{raw, s, kind}
	}
	return of, read
}

// sourcesOf files each row read under its series and returns the sources, each
// with the shortest of its folders.
func sourcesOf(of []filed, read map[int]filing) map[string]source {
	var all []filing
	for i := range of {
		if f, ok := read[i]; ok {
			all = append(all, f)
		}
	}
	whom := oneSeries(all)
	srcs := map[string]source{}
	for i := range of {
		f, ok := read[i]
		if !ok {
			continue
		}
		s, kind := whom(f)
		if had, seen := srcs[s.key]; seen && had.tip != "" &&
			(s.tip == "" || cmp.Or(cmp.Compare(len(had.tip), len(s.tip)), cmp.Compare(had.tip, s.tip)) < 0) {
			s.tip = had.tip
		}
		of[i], srcs[s.key] = filed{s.key, kind}, s
	}
	return srcs
}

// sumRows adds up the rows of one name, day and kind.
func sumRows(list []any, of []filed, shown map[string]string) []any {
	sums := map[[3]string]map[string]any{}
	out := []any{}
	for i, it := range list {
		m, _ := it.(map[string]any)
		if m == nil {
			continue
		}
		day, _ := m["day"].(string)
		name, _ := m["bot"].(string)
		kind := of[i].kind
		switch {
		case kind == kindWorkers:
			name = workersName
		case of[i].key != "":
			if name = shown[of[i].key]; name == "" {
				name, kind = otherFolders, kindOther
			}
		}
		key := [3]string{day, name, kind}
		if sums[key] == nil {
			sums[key] = map[string]any{"day": day, "bot": name, "kind": kind}
			out = append(out, sums[key])
		}
		for _, f := range []string{"input", "cache_write", "cache_read", "output", "calls"} {
			had, _ := sums[key][f].(float64)
			sums[key][f] = had + float64(num(m[f]))
		}
	}
	return out
}

// nameSources gives every source of the ledger's rows one short name of its
// own, sums the rows of one name, day and kind, and returns the folder of each
// name. Jobs keep their ids. Every other row is read as a saved week reads its
// rows (rowSource, then oneSeries): the workers' are summed into one row a day,
// as are jobs whose id may not be shown, and the rows whose name may not be
// shown join the other folders. Of the several folders of one source the
// shortest is returned.
func nameSources(doc map[string]any, known []Known, work workFolder) (map[string]any, map[string]string) {
	list := ledgerRows(doc)
	of, read := readRows(list, known, work)
	srcs := sourcesOf(of, read)
	shown := shownNames(srcs)
	paths := map[string]string{}
	for key, s := range srcs {
		// A tooltip that only repeats its label is left out.
		if name := shown[key]; name != "" && s.tip != "" && s.tip != name {
			paths[name] = s.tip
		}
	}
	return map[string]any{"rows": sumRows(list, of, shown), "skipped": doc["skipped"]}, paths
}
