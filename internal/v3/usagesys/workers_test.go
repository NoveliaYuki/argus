//go:build !windows

package usagesys

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"agentmonitor/internal/redact"
)

// The work system's home of these tests, below an invented user's home.
const (
	workerUser = "/Users/sam"
	workerHome = workerUser + "/pond/worksys"
	// A ledger name arrives in full below the work folder: what such a name
	// starts with there, and above it.
	fullHome = "-Users-sam-pond-worksys"
	fullWork = fullHome + "-work-"
)

// workerKnown are a bot with a folder of its own, a coordinator whose folder is
// below the work folder and a bot that happens to be called like the workers.
var workerKnown = []Known{
	{ID: "north", Name: "North", Folder: "/srv/bots/north"},
	{ID: "lead", Name: "Lead", Folder: workerHome + "/work/atlas/lead"},
	{ID: "crew", Name: "Workers", Folder: "/srv/bots/crew"},
}

// workerLedger is one day of each of these names; each has its own numbers.
func workerLedger(day string) []string {
	var out []string
	for i, name := range []string{
		"north", "crew", "worker:J-3",
		fullWork + "atlas-a1", fullWork + "atlas-a2", fullWork + "atlas-b1",
		fullWork + "ledger-c1--claude-worktrees-x",
		fullWork + "atlas-" + strings.Repeat("long", 30), // too long for a name
		fullWork + "atlas-lead",                          // the coordinator
		fullHome + "-workshop-x", fullHome + "-work", "-srv-other-work-d1",
		"pond-worksys-work-stray", // below the bots' folder: its prefix is off
		fullWork + "atlas-lead--claude-worktrees-x",
	} {
		n := []int{1, 2, 3, 5, 7, 11, 13, 17, 19, 23, 29, 31, 37, 41}[i]
		b, _ := json.Marshal(map[string]any{"day": day, "bot": name, "input": n, "cache_write": 10 * n, "cache_read": 100 * n, "output": 1000 * n, "calls": 1})
		out = append(out, string(b))
	}
	return out
}

func dayTotals(rows []Row) map[string]Tokens {
	out := map[string]Tokens{}
	for _, r := range rows {
		t := out[r.Day]
		t.Input, t.CacheWrite, t.CacheRead, t.Output, t.Calls =
			t.Input+r.Input, t.CacheWrite+r.CacheWrite, t.CacheRead+r.CacheRead, t.Output+r.Output, t.Calls+r.Calls
		out[r.Day] = t
	}
	return out
}

func workerUsage(t *testing.T, home string) UsageView {
	t.Helper()
	rows := append(workerLedger("2026-12-20"), workerLedger("2026-12-12")...)
	bin, dir := fakeAsys(t, map[string]string{
		"status.json":               `{}`,
		"usage-report-day,bot.json": `{"schema":1,"rows":[` + strings.Join(rows, ",") + `]}`,
		"usage-report-task.json":    `{"rows":[]}`,
		"usage-report-job.json":     `{"rows":[]}`,
		"auto-quota.json":           `{"week_used":123}`,
	})
	s := New(Options{Bin: bin, Env: map[string]string{"ASYS_HOME": dir}, Timeout: 3 * time.Second, Home: home,
		Now: func() time.Time { return t0 }, Known: func() []Known { return workerKnown }})
	u := s.Usage(context.Background())
	if u.Error != "" || len(u.Errors) != 0 {
		t.Fatalf("%q %v", u.Error, u.Errors)
	}
	return u
}

func TestWorkersAreOneRowADay(t *testing.T) {
	t.Setenv("HOME", workerUser)
	without, with := workerUsage(t, ""), workerUsage(t, workerHome)

	if a, b := dayTotals(without.Rows), dayTotals(with.Rows); !reflect.DeepEqual(a, b) {
		t.Errorf("the days' totals changed: %+v, %+v", a, b)
	}
	if a, b := WeekUsed(without.Rows, without.Days), WeekUsed(with.Rows, with.Days); a != b || a == 0 {
		t.Errorf("the week's total changed: %d, %d", a, b)
	}

	// The bot called "Workers" and the workers are two rows of one name.
	got := map[string]int64{}
	for _, r := range with.Rows {
		if r.Day == "2026-12-20" {
			got[r.Kind+"/"+r.Bot] += r.Input
		}
	}
	want := map[string]int64{"workers/Workers": 5 + 7 + 11 + 13 + 17, "/Workers": 2, "/North": 1, "bot/Lead": 19 + 41, "/worker:J-3": 3,
		"/pond-worksys-workshop-x": 23, "/pond-worksys-work": 29, "/srv-other-work-d1": 31,
		"/pond-worksys-work-stray": 37}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("rows = %v, want %v", got, want)
	}
	if f := with.Folders["Lead"]; f != workerHome+"/work/atlas/lead" && f != "~/pond/worksys/work/atlas/lead" {
		t.Errorf("the coordinator's folder = %q", f)
	}
	for name, folder := range with.Folders {
		if strings.Contains(folder, "atlas-a") {
			t.Errorf("a worker's folder is given: %s %s", name, folder)
		}
	}

	// With no home configured nothing is a worker's.
	for _, r := range without.Rows {
		if r.Kind != "" {
			t.Errorf("without a home: %+v", r)
		}
	}
}

// The ledger names a folder as the run saw it: behind the links of a configured
// home too.
func TestWorkFolderBehindALink(t *testing.T) {
	real, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(t.TempDir(), "home")
	if err := os.Symlink(real, link); err != nil {
		t.Fatal(err)
	}
	w := newWorkFolder(link)
	for _, home := range []string{link, real} {
		if !w.holds(encodePath(filepath.Join(home, "work", "atlas", "a1"))) {
			t.Errorf("a folder below %s is not held by %v", home, w)
		}
		if w.holds(encodePath(filepath.Join(home, "workshop"))) || w.holds(encodePath(filepath.Join(home, "work"))) {
			t.Errorf("only what is below the work folder is held: %v", w)
		}
	}
	if w := newWorkFolder(""); w.holds("-work-a1") || w.holds("") {
		t.Error("without a home nothing is held")
	}
}

// A saved week files a folder below the work folder under its project or as
// other: only the row's folder tells a worker's, or a bot's own.
func TestASavedWeekSumsItsWorkers(t *testing.T) {
	t.Setenv("HOME", workerUser)
	row := func(day, bot, name, kind string, n int) map[string]any {
		return map[string]any{"day": day, "bot": bot, "name": name, "kind": kind, "input": 0, "cache_write": 0, "cache_read": 7, "output": n, "calls": 1}
	}
	top := func(bot, name, kind string, n int) map[string]any {
		return map[string]any{"bot": bot, "name": name, "kind": kind, "tokens": n}
	}
	d := asDoc(doc{"weeks": []doc{{"week": "2026-12-07", "week_end": "2026-12-14T00:00:00Z", "usage": doc{
		"week_used": 1000, "other_bots_tokens": 1000 - 400 - 300 - 100,
		"top_bots": []any{top(fullWork+"atlas-a1", "atlas", "project", 400), top("north", "North", "bot", 300), top("atlas-main", "atlas", "project", 100)},
		"rows": []any{
			row("2026-12-08", fullWork+"atlas-a1", "atlas", "project", 400),
			row("2026-12-08", "atlas-main", "atlas", "project", 100),
			row("2026-12-08", "north", "North", "bot", 300),
			row("2026-12-09", fullWork+"ledger-b1", "other folders", "other", 150),
			row("2026-12-09", fullWork+"atlas-lead", "atlas", "project", 30),
			row("2026-12-09", "stray", "other folders", "other", 20),
		}}}}})
	read := func(w workFolder) *WeekUsage {
		weeks, _ := parseWeeks(d, t0, true, crew{workerKnown, w})
		return weeks[0].Usage
	}
	without, with := read(nil), read(newWorkFolder(workerHome))

	perDay := func(u *WeekUsage) map[string]int64 {
		out := map[string]int64{}
		for _, r := range u.Rows {
			out[r.Day] += r.Output
			out[r.Day+" cached"] += r.CacheRead
		}
		return out
	}
	if a, b := perDay(without), perDay(with); !reflect.DeepEqual(a, b) {
		t.Errorf("the days' totals changed: %v, %v", a, b)
	}
	if *without.WeekUsed != *with.WeekUsed {
		t.Errorf("the week's total changed: %d, %d", *without.WeekUsed, *with.WeekUsed)
	}
	got := map[string]int64{}
	for _, r := range with.Rows {
		got[r.Day+" "+r.Kind+" "+r.Name] += r.Output
	}
	want := map[string]int64{"2026-12-08 workers Workers": 400, "2026-12-08 project atlas": 100, "2026-12-08 bot North": 300,
		"2026-12-09 workers Workers": 150, "2026-12-09 bot Lead": 30, "2026-12-09 other Other folders": 20}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("rows = %v, want %v", got, want)
	}

	// The top bots: the workers once, with all their tokens, and the whole is
	// the same.
	whole := func(u *WeekUsage) int64 {
		n := *u.OtherBotsTokens
		for _, b := range u.TopBots {
			n += *b.Tokens
		}
		return n
	}
	wantIn(t, asJSON(t, with.TopBots), `[{"name":"Workers","kind":"workers","tokens":550},{"name":"North","kind":"bot","tokens":300},{"name":"atlas","kind":"project","tokens":100}]`)
	if *with.OtherBotsTokens != 50 || whole(with) != whole(without) {
		t.Errorf("others %d, whole %d, was %d", *with.OtherBotsTokens, whole(with), whole(without))
	}
	if len(without.TopBots) != 3 || strings.Contains(asJSON(t, without), kindWorkers) {
		t.Errorf("without a home: %s", asJSON(t, without))
	}

	// Where the saved list holds workers only, the bots take the places freed.
	usage := d["weeks"].([]any)[0].(map[string]any)["usage"].(map[string]any)
	usage["top_bots"] = asDoc(doc{"l": []any{top(fullWork+"atlas-a1", "atlas", "project", 400), top(fullWork+"ledger-b1", "other folders", "other", 150),
		top(fullWork+"atlas-a2", "atlas", "project", 1)}})["l"]
	usage["other_bots_tokens"] = float64(449)
	with = read(newWorkFolder(workerHome))
	wantIn(t, asJSON(t, with.TopBots), `[{"name":"Workers","kind":"workers","tokens":550},{"name":"North","kind":"bot","tokens":300},{"name":"atlas","kind":"project","tokens":100}]`)
	if *with.OtherBotsTokens != 50 {
		t.Errorf("others %d, want 50", *with.OtherBotsTokens)
	}
}

// A bot's own folder below the work folder, or a worktree of it, is the bot's
// in a week without a worker too, in the rows and in the top bots of both answers.
func TestASavedWeekNamesABotsFolderAfterTheBot(t *testing.T) {
	t.Setenv("HOME", workerUser)
	for _, saved := range [][3]string{{"atlas-lead", "atlas", "project"}, {"atlas-lead", "other folders", "other"},
		{"atlas-lead--claude-worktrees-x", "atlas", "project"}} {
		entry := map[string]any{"bot": fullWork + saved[0], "name": saved[1], "kind": saved[2], "day": "2026-12-08", "output": 40, "tokens": 40}
		d := asDoc(doc{"weeks": []doc{{"week": "2026-12-07", "week_end": "2026-12-14T00:00:00Z", "usage": doc{
			"week_used": 40, "other_bots_tokens": 0, "top_bots": []any{entry}, "rows": []any{entry}}}}})
		for _, detail := range []bool{false, true} {
			weeks, _ := parseWeeks(d, t0, detail, crew{workerKnown, newWorkFolder(workerHome)})
			u := weeks[0].Usage
			wantIn(t, asJSON(t, u.TopBots), `[{"name":"Lead","kind":"bot","tokens":40}]`)
			if detail && (len(u.Rows) != 1 || u.Rows[0].Name != "Lead" || u.Rows[0].Kind != "bot" || u.Rows[0].Output != 40) {
				t.Errorf("rows = %+v", u.Rows)
			}
		}
	}
}

// The workers come into the top bots at the place their tokens give them and
// push no larger bot out.
func TestWorkersAreRankedByTokensInTheTopBots(t *testing.T) {
	t.Setenv("HOME", workerUser)
	row := func(bot, name, kind string, n int) map[string]any {
		return map[string]any{"bot": bot, "name": name, "kind": kind, "day": "2026-12-08", "output": n, "tokens": n}
	}
	north, atlas := row("north", "North", "bot", 300), row("atlas-main", "atlas", "project", 100)
	for _, c := range []struct {
		workers, others int
		top             string
	}{
		{60, 60, `[{"name":"North","kind":"bot","tokens":300},{"name":"atlas","kind":"project","tokens":100}]`},
		{200, 100, `[{"name":"North","kind":"bot","tokens":300},{"name":"Workers","kind":"workers","tokens":200}]`},
	} {
		d := asDoc(doc{"weeks": []doc{{"week": "2026-12-07", "week_end": "2026-12-14T00:00:00Z", "usage": doc{
			"week_used": 400 + c.workers, "other_bots_tokens": c.workers, "top_bots": []any{north, atlas},
			"rows": []any{north, atlas, row(fullWork+"atlas-a1", "atlas", "project", c.workers)}}}}})
		weeks, _ := parseWeeks(d, t0, true, crew{workerKnown, newWorkFolder(workerHome)})
		u := weeks[0].Usage
		wantIn(t, asJSON(t, u.TopBots), c.top)
		if *u.OtherBotsTokens != int64(c.others) {
			t.Errorf("workers of %d: others %d, want %d", c.workers, *u.OtherBotsTokens, c.others)
		}
	}
}

// The saved list counts every folder by itself: a week's top bots are one line
// for each name and kind, ranked by the sum, as its days have them.
func TestASavedWeekListsEachNameOnceInTheTopBots(t *testing.T) {
	t.Setenv("HOME", workerUser)
	row := func(bot, name, kind string, n int) map[string]any {
		return map[string]any{"bot": bot, "name": name, "kind": kind, "day": "2026-12-08", "output": n, "tokens": n}
	}
	all := []any{
		row("north", "North", "bot", 300),
		row("harbor", "Harbor", "bot", 250),
		row("north--claude-worktrees-x", "North", "bot", 40),
		row("harbor-old", "Harbor", "bot", 200),
		row("stray-a", "other folders", "other", 30),
		row("stray-b", "other folders", "other", 20),
		row("pond-app", "pond-app", "project", 10),
	}
	d := asDoc(doc{"weeks": []doc{{"week": "2026-12-07", "week_end": "2026-12-14T00:00:00Z", "usage": doc{
		"week_used": 850, "other_bots_tokens": 0, "top_bots": all, "rows": all}}}})
	for _, detail := range []bool{false, true} {
		weeks, _ := parseWeeks(d, t0, detail, crew{})
		u := weeks[0].Usage
		var got []string
		whole := *u.OtherBotsTokens
		for _, b := range u.TopBots {
			got = append(got, fmt.Sprintf("%s/%s %d", strings.ToLower(b.Name), b.Kind, *b.Tokens))
			whole += *b.Tokens
		}
		want := []string{"harbor/bot 450", "north/bot 340", "other folders/other 50", "pond-app/project 10"}
		if !reflect.DeepEqual(got, want) || whole != 850 {
			t.Errorf("detail %v: top bots %q, whole %d, want %q of 850", detail, got, whole, want)
		}
	}
}

// agent-sys writes "other folders" small; the pages write it as they write the
// other names, in a saved week and in the running one.
func TestOtherFoldersIsWrittenLikeTheOtherNames(t *testing.T) {
	entry := map[string]any{"bot": "-srv-stray", "name": "other folders", "kind": "other", "day": "2026-12-08", "output": 5, "tokens": 5}
	d := asDoc(doc{"weeks": []doc{{"week": "2026-12-07", "week_end": "2026-12-14T00:00:00Z", "usage": doc{
		"week_used": 5, "top_bots": []any{entry}, "rows": []any{entry}}}}})
	for _, detail := range []bool{false, true} {
		weeks, _ := parseWeeks(d, t0, detail, crew{})
		u := weeks[0].Usage
		wantIn(t, asJSON(t, u.TopBots), `[{"name":"Other folders","kind":"other","tokens":5}]`)
		if detail && (len(u.Rows) != 1 || u.Rows[0].Name != "Other folders" || u.Rows[0].Kind != "other") {
			t.Errorf("rows = %+v", u.Rows)
		}
	}
	// A reader agent-sys tells no folders gets the words in the folder's place.
	named, folders := nameSources(asDoc(doc{"rows": []any{entry, map[string]any{"day": "2026-12-20", "bot": "other folders", "name": "other folders", "kind": "other", "output": 5}}}), nil, nil)
	rows, _ := ParseRows(named, []string{"2026-12-20"})
	if len(rows) != 1 || rows[0].Bot != "Other folders" || folders["Other folders"] != "" {
		t.Errorf("rows = %+v, folders %v", rows, folders)
	}
}

// agent-sys names the project of a folder on the running week's rows too: the
// week shows that name, as a saved week does, and the project's folders are one.
func TestTheRunningWeekNamesAProjectAsASavedWeekDoes(t *testing.T) {
	t.Setenv("HOME", workerUser)
	const repo = "-Users-sam-Documents-work-pond-app"
	row := func(bot, name, kind string, n int) map[string]any {
		return map[string]any{"day": "2026-12-20", "bot": bot, "name": name, "kind": kind, "output": n}
	}
	ledger := asDoc(doc{"rows": []any{
		row(repo+"--claude-worktrees-x", "pond-app", "project", 1),
		row(repo, "pond-app", "project", 2),
		row("-Users-sam-code-pond-app-two", "pond-app", "project", 4),
		row("project:reed", "reed", "project", 8),
		// Of no bot or project, below the work folder, a bot's own.
		row("-Users-sam-Documents-work-reed-tool", "other folders", "other", 16),
		row(fullWork+"atlas-a1", "pond-app", "project", 32),
		row("-srv-bots-north", "pond-app", "project", 64),
	}})
	named, folders := nameSources(ledger, workerKnown, newWorkFolder(workerHome))
	rows, _ := ParseRows(named, []string{"2026-12-20"})
	got := map[string]int64{}
	for _, r := range rows {
		if _, seen := got[r.Bot]; seen {
			t.Errorf("two rows of %q: %+v", r.Bot, rows)
		}
		got[r.Bot] += r.Output
	}
	want := map[string]int64{"pond-app": 7, "reed": 8, "Other folders": 16, "Workers": 32, "North": 64}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("rows = %v, want %v", got, want)
	}
	// The tooltip gives the shortest of the project's folders, and none where the
	// reader is told no folder.
	if f := folders["pond-app"]; f != "~-code-pond-app-two" {
		t.Errorf("the project's folder = %q", f)
	}
	if f, ok := folders["reed"]; ok {
		t.Errorf("reed's folder = %q", f)
	}
}

// A bot's own folder below the work folder is the bot's however it is spelled:
// listed through a link and named by the ledger behind it, or the other way.
func TestABotsFolderBehindALink(t *testing.T) {
	real, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	elsewhere, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	link, shortcut := filepath.Join(elsewhere, "home"), filepath.Join(elsewhere, "lead")
	own := filepath.Join("work", "atlas", "lead")
	if err := os.MkdirAll(filepath.Join(real, own), 0o755); err != nil {
		t.Fatal(err)
	}
	for from, to := range map[string]string{link: real, shortcut: filepath.Join(real, own)} {
		if err := os.Symlink(to, from); err != nil {
			t.Fatal(err)
		}
	}
	for _, c := range []struct{ home, folder, ledger string }{
		{link, filepath.Join(link, own), filepath.Join(real, own)},
		{link, filepath.Join(real, own), filepath.Join(link, own)},
		{real, filepath.Join(link, own), filepath.Join(real, own)},
		{real, shortcut, filepath.Join(real, own)},
	} {
		s := New(Options{Demo: true, Home: c.home, Known: func() []Known { return []Known{{ID: "lead", Name: "Lead", Folder: c.folder}} }})
		cr := s.crew()
		for _, raw := range []string{encodePath(c.ledger), encodePath(c.ledger) + "--claude-worktrees-x"} {
			named, _ := nameSources(usageRows(raw), cr.known, cr.work)
			rows, _ := ParseRows(named, []string{"2026-12-20"})
			if len(rows) != 1 || rows[0].Bot != "Lead" || rows[0].Kind != "bot" {
				t.Errorf("%+v: running week %+v", c, rows)
			}
			entry := map[string]any{"day": "2026-12-08", "bot": raw, "name": "atlas", "kind": "project"}
			name, kind := weekNames(map[string]any{"rows": []any{entry}}, cr)(entry)
			if name != "Lead" || kind != "bot" {
				t.Errorf("%+v: saved week %q %q", c, name, kind)
			}
		}
	}
}

// Where a saved week's top list and rows do not agree, the rows count: the top
// bots and the others add up to the week's days, whatever was saved.
func TestTheTopBotsAndTheOthersAddUpToTheWeek(t *testing.T) {
	t.Setenv("HOME", workerUser)
	row := func(bot, name, kind string, n int) map[string]any {
		return map[string]any{"bot": bot, "name": name, "kind": kind, "day": "2026-12-08", "output": n, "tokens": n}
	}
	rows := []any{row("north", "North", "bot", 300), row("harbor", "Harbor", "bot", 200), row(fullWork+"atlas-a1", "atlas", "project", 100)}
	const both = `[{"name":"North","kind":"bot","tokens":300},{"name":"Harbor","kind":"bot","tokens":200}]`
	for _, c := range []struct {
		name   string
		saved  doc
		top    string
		others int64
	}{
		{"the rows hold more than was saved", doc{"top_bots": []any{row("north", "North", "bot", 500), row("gone", "Gone", "bot", 10)}, "other_bots_tokens": 1}, both, 100},
		{"the rows hold less than was saved", doc{"top_bots": []any{row("north", "North", "bot", 900), row("harbor", "Harbor", "bot", 800)}, "other_bots_tokens": 700}, both, 100},
		{"no others were saved", doc{"top_bots": rows[:2]}, both, 100},
		{"an empty top list", doc{"top_bots": []any{}, "other_bots_tokens": 0},
			strings.TrimSuffix(both, "]") + `,{"name":"Workers","kind":"workers","tokens":100}]`, 0},
	} {
		c.saved["week_used"], c.saved["rows"] = 600, rows
		d := asDoc(doc{"weeks": []doc{{"week": "2026-12-07", "week_end": "2026-12-14T00:00:00Z", "usage": c.saved}}})
		weeks, _ := parseWeeks(d, t0, true, crew{workerKnown, newWorkFolder(workerHome)})
		u := weeks[0].Usage
		if got := asJSON(t, u.TopBots); got != c.top {
			t.Errorf("%s: top bots %s, want %s", c.name, got, c.top)
		}
		if u.OtherBotsTokens == nil || *u.OtherBotsTokens != c.others {
			t.Errorf("%s: others %s, want %d", c.name, asJSON(t, u.OtherBotsTokens), c.others)
		}
	}
}

// The running week and a saved one read the same rows to the same series with
// the same numbers on each day: agent-sys names a bot's other folders after the
// bot, and a configured name wins in both. Each row is read by itself, also
// where a folder's rows say another name and kind, or no kind, on one day.
func TestTheRunningWeekAndASavedOneReadTheSameRowsAlike(t *testing.T) {
	t.Setenv("HOME", workerUser)
	known := []Known{
		{ID: "harbor", Name: "Harbor Master", Folder: "/srv/bots/harbor"},
		{ID: "north", Name: "North", Folder: "/srv/bots/north"},
		{ID: "lead", Name: "Lead", Folder: workerHome + "/work/atlas/lead"},
	}
	each := [][3]string{ // the ledger's folder, and what agent-sys says of it
		{"harbor", "Harbor", "bot"},
		{"Harbor-Watch", "Harbor", "bot"},
		{"-srv-elsewhere-harbor-notes", "Harbor", "bot"},
		{"-srv-bots-north--claude-worktrees-x", "North", "bot"},
		{"-srv-bots-north", "pond-app", "project"}, // a bot's own folder stays the bot's
		{"Quill", "Quill", "bot"},                  // a bot the monitor does not know
		{"Quill-worker", "Quill", "bot"},
		{"-Users-sam-code-pond-app", "pond-app", "project"},
		{"-Users-sam-code-pond-app-two", "pond-app", "project"},
		{"-Users-sam-code-stray", "other folders", "other"},
		{"stray", "other folders", "other"},
		{fullWork + "atlas-a1", "atlas", "project"},
		{fullWork + "ledger-b1", "other folders", "other"},
		{fullWork + "atlas-lead", "atlas", "project"},
		{"worker:J-3", "other folders", "other"},
	}
	days := []string{"2026-12-08", "2026-12-09"}
	var rows, top []any // the top bots are a saved week's: one for each folder
	raw := map[string]int64{}
	for d, day := range days {
		for i, e := range each {
			n := (d + 1) * (i + 1)
			rows = append(rows, map[string]any{"day": day, "bot": e[0], "name": e[1], "kind": e[2], "output": n, "tokens": n})
			raw[day] += int64(n)
		}
	}
	for i, e := range each {
		top = append(top, map[string]any{"bot": e[0], "name": e[1], "kind": e[2], "tokens": 3 * (i + 1)})
	}
	// Not in the top list: one folder that is a project's, then a bot's, and one
	// with no kind, then a project's.
	for _, e := range []struct {
		day, bot, name, kind string
		n                    int
	}{
		{days[0], "-Users-sam-code-mill", "mill-app", "project", 1000},
		{days[1], "-Users-sam-code-mill", "Loft", "bot", 2000},
		{days[0], "kite", "kite", "", 4000},
		{days[1], "kite", "kite-app", "project", 8000},
	} {
		row := map[string]any{"day": e.day, "bot": e.bot, "name": e.name, "output": e.n, "tokens": e.n}
		if e.kind != "" {
			row["kind"] = e.kind
		}
		rows = append(rows, row)
		raw[e.day] += int64(e.n)
	}
	work := newWorkFolder(workerHome)

	// The running week. A job keeps its row, and the page counts it with the workers.
	named, folders := nameSources(asDoc(doc{"rows": rows}), known, work)
	parsed, _ := ParseRows(named, days)
	running := map[string]int64{}
	for _, r := range parsed {
		name, kind := r.Bot, r.Kind
		if strings.HasPrefix(name, "worker:") {
			name, kind = workersName, kindWorkers
		}
		running[r.Day+" "+kind+" "+name] += r.Output
	}

	usage := doc{"week_used": raw[days[0]] + raw[days[1]], "top_bots": top, "rows": rows}
	d := asDoc(doc{"weeks": []doc{{"week": "2026-12-07", "week_end": "2026-12-14T00:00:00Z", "usage": usage}}})
	read := func(detail bool) *WeekUsage {
		weeks, _ := parseWeeks(d, t0, detail, crew{known, work})
		return weeks[0].Usage
	}
	saved := map[string]int64{}
	for _, r := range read(true).Rows {
		saved[r.Day+" "+r.Kind+" "+r.Name] += r.Output
	}

	want := map[string]int64{}
	for series, n := range map[string][2]int64{ // the rows of the first day, and how many
		"bot Harbor Master": {1 + 2 + 3, 3}, "bot North": {4 + 5, 2}, "bot Quill": {6 + 7, 2},
		"project pond-app": {8 + 9, 2}, "other Other folders": {10 + 11, 2},
		"workers Workers": {12 + 13 + 15, 3}, "bot Lead": {14, 1},
	} {
		want[days[0]+" "+series], want[days[1]+" "+series] = n[0], 2*n[0]
	}
	want[days[0]+" project mill-app"], want[days[1]+" bot Loft"] = 1000, 2000
	want[days[0]+"  kite"], want[days[1]+" project kite-app"] = 4000, 8000
	if !reflect.DeepEqual(running, want) {
		t.Errorf("running week = %v, want %v", running, want)
	}
	if !reflect.DeepEqual(saved, want) {
		t.Errorf("saved week = %v, want %v", saved, want)
	}
	checkFoldersAndTopBots(t, days, want, raw, folders, read(false))
}

func checkFoldersAndTopBots(t *testing.T, days []string, want, raw map[string]int64, folders map[string]string, listed *WeekUsage) {
	t.Helper()
	var sum int64
	for _, n := range want {
		sum += n
	}
	if sum != raw[days[0]]+raw[days[1]] {
		t.Errorf("the total changed: %d", sum)
	}
	// The other folders are many: no one folder is theirs.
	if f, ok := folders[otherFolders]; ok {
		t.Errorf("the other folders' folder = %q", f)
	}
	if f := folders["Harbor Master"]; f != "/srv/bots/harbor" {
		t.Errorf("the bot's folder = %q", f)
	}

	// The list of weeks, which has no rows, names the top bots the same way.
	list := map[string]int64{}
	for _, b := range listed.TopBots {
		list[b.Kind+" "+b.Name] = *b.Tokens
	}
	for series, n := range list {
		if n != want[days[0]+" "+series]+want[days[1]+" "+series] {
			t.Errorf("list of weeks: %s = %d", series, n)
		}
	}
	if len(list) != 7 {
		t.Errorf("list of weeks = %v", list)
	}
}

// The rows of one folder with one name are one series in both views, whatever
// kind each says, on one day and across days. Another folder of that name stays
// told apart.
func TestOneFolderOfOneNameIsOneSeries(t *testing.T) {
	t.Setenv("HOME", workerUser)
	row := func(day, bot, name, kind string, n int) map[string]any {
		m := map[string]any{"day": day, "bot": bot, "name": name, "output": n, "tokens": n}
		if kind != "" {
			m["kind"] = kind
		}
		return m
	}
	const mon, tue, api = "2026-12-08", "2026-12-09", "-Users-sam-Documents-api"
	rows := []any{
		row(mon, "kite", "kite", "", 1),
		row(mon, "kite", "kite", "project", 2),
		row(tue, "kite", "kite", "", 4),
		row(mon, "-srv-mill", "mill", "project", 8),
		row(mon, "-srv-mill", "mill", "bot", 16),
		row(tue, "-srv-mill", "mill", "project", 32),
		row(mon, api, "api", "", 64), // a folder's short name is the project's
		row(tue, api, "api", "project", 128),
		row(mon, "-srv-bots-north", "North", "", 256), // a bot the monitor knows
		row(tue, "-srv-bots-north", "North", "bot", 512),
		row(mon, "-srv-other-mill", "mill", "project", 1024),
	}
	cr := crew{workerKnown, nil}
	want := map[string]int64{
		mon + " project kite": 3, tue + " project kite": 4,
		mon + " bot mill": 24, tue + " bot mill": 32,
		mon + " project api": 64, tue + " project api": 128,
		mon + " bot North": 256, tue + " bot North": 512,
		mon + " project mill (2)": 1024,
	}
	backwards := slices.Clone(rows)
	slices.Reverse(backwards)
	for _, in := range [][]any{rows, backwards} {
		named, folders := nameSources(asDoc(doc{"rows": in}), cr.known, cr.work)
		parsed, _ := ParseRows(named, []string{mon, tue})
		usage := doc{"week_used": 2047, "top_bots": in, "rows": in}
		d := asDoc(doc{"weeks": []doc{{"week": "2026-12-07", "week_end": "2026-12-14T00:00:00Z", "usage": usage}}})
		weeks, _ := parseWeeks(d, t0, true, cr)
		var running, saved []string
		for _, r := range parsed {
			running = append(running, fmt.Sprintf("%s %s %s %d", r.Day, r.Kind, r.Bot, r.Output))
		}
		for _, r := range weeks[0].Usage.Rows {
			saved = append(saved, fmt.Sprintf("%s %s %s %d", r.Day, r.Kind, r.Name, r.Output))
		}
		var all []string
		for series, n := range want {
			all = append(all, fmt.Sprintf("%s %d", series, n))
		}
		slices.Sort(all)
		slices.Sort(running)
		slices.Sort(saved)
		if !reflect.DeepEqual(running, all) || !reflect.DeepEqual(saved, all) {
			t.Errorf("running %q, saved %q, want %q", running, saved, all)
		}
		if f := folders["api"]; f != "~-Documents-api" {
			t.Errorf("the folder of api = %q", f)
		}
		if f := folders["North"]; f != "/srv/bots/north" {
			t.Errorf("the folder of North = %q", f)
		}
		// The list of weeks, which shows no rows, has each series once too.
		for _, detail := range []bool{false, true} {
			weeks, _ = parseWeeks(d, t0, detail, cr)
			var top []string
			for _, b := range weeks[0].Usage.TopBots {
				top = append(top, fmt.Sprintf("%s %s %d", b.Kind, b.Name, *b.Tokens))
			}
			once := []string{"project mill (2) 1024", "bot North 768", "project api 192", "bot mill 56", "project kite 7"}
			if !reflect.DeepEqual(top, once) {
				t.Errorf("detail %v: top bots %q, want %q", detail, top, once)
			}
		}
	}
}

// A name the pages may not show joins the other folders in both views, with or
// without a kind. A long name is cut in the label and whole in the tooltip,
// which stands in the folder's place; there is no tooltip where what the cut
// left off holds a direction character, and another row's tooltip stays.
func TestARefusedOrLongNameOfAgentSys(t *testing.T) {
	long, turned := strings.Repeat("reed ", 30), strings.Repeat("moss ", 30)+"\u202e"
	row := func(bot, name, kind string, n int) map[string]any {
		return map[string]any{"day": "2026-12-08", "bot": bot, "name": name, "kind": kind, "output": n}
	}
	rows := []any{
		row("-srv-a", "token=abc12345", "project", 1),
		row("-srv-b", "other folders", "other", 2),
		row("sk-abcdefghijklmnop", "sk-abcdefghijklmnop", "", 4),
		row("project:"+long+"\u202e", long+"\u202e", "project", 8),
		row("project:"+long, long, "project", 16),
		row("project:"+long+"\u202e2", long+"\u202e2", "project", 32),
		row("project:"+turned, turned, "project", 64),
		row("other folders", "other folders", "", 128), // itself called so
	}
	named, folders := nameSources(asDoc(doc{"rows": rows}), nil, nil)
	parsed, _ := ParseRows(named, []string{"2026-12-08"})
	d := asDoc(doc{"weeks": []doc{{"week": "2026-12-07", "week_end": "2026-12-14T00:00:00Z", "usage": doc{"week_used": 255, "rows": rows}}}})
	weeks, _ := parseWeeks(d, t0, true, crew{})
	cut, cutTurned := redact.Line(long, maxName), redact.Line(turned, maxName)
	var running, saved []string
	for _, r := range parsed {
		running = append(running, fmt.Sprintf("%s %s %d", r.Kind, r.Bot, r.Output))
	}
	for _, r := range weeks[0].Usage.Rows {
		saved = append(saved, fmt.Sprintf("%s %s %d", r.Kind, r.Name, r.Output))
	}
	want := []string{"other Other folders 135", "project " + cutTurned + " 64", "project " + cut + " 56"}
	slices.Sort(running)
	slices.Sort(saved)
	if !reflect.DeepEqual(running, want) || !reflect.DeepEqual(saved, want) {
		t.Errorf("running %q, saved %q, want %q", running, saved, want)
	}
	if f := folders[cut]; f != redact.Line(long, 0) {
		t.Errorf("the folder of the long name = %q", f)
	}
	if f, ok := folders[cutTurned]; ok {
		t.Errorf("a tooltip with a direction character: %q", f)
	}
}

// A kind the pages do not know is no kind, and only the rule for the workers
// gives "workers": both views read such a row by its folder.
func TestAKindThePagesDoNotKnowIsNoKind(t *testing.T) {
	t.Setenv("HOME", workerUser)
	row := func(bot, name, kind string, n int) map[string]any {
		return map[string]any{"day": "2026-12-08", "bot": bot, "name": name, "kind": kind, "output": n}
	}
	rows := []any{
		row("kite", "kite", "team", 1),
		row("mill", "mill", "workers", 2),
		row("north", "North", "workers", 4),
		row(fullWork+"atlas-a1", "atlas", "team", 8),
		row(fullWork+"atlas-lead", "atlas", "team", 16),
	}
	cr := crew{workerKnown, newWorkFolder(workerHome)}
	named, _ := nameSources(asDoc(doc{"rows": rows}), cr.known, cr.work)
	parsed, _ := ParseRows(named, []string{"2026-12-08"})
	d := asDoc(doc{"weeks": []doc{{"week": "2026-12-07", "week_end": "2026-12-14T00:00:00Z", "usage": doc{"week_used": 31, "rows": rows}}}})
	weeks, _ := parseWeeks(d, t0, true, cr)
	running, saved := map[string]int64{}, map[string]int64{}
	for _, r := range parsed {
		running[r.Kind+" "+r.Bot] += r.Output
	}
	for _, r := range weeks[0].Usage.Rows {
		saved[r.Kind+" "+r.Name] += r.Output
	}
	want := map[string]int64{" kite": 1, " mill": 2, " North": 4, "workers Workers": 8, "bot Lead": 16}
	if !reflect.DeepEqual(running, want) || !reflect.DeepEqual(saved, want) {
		t.Errorf("running %v, saved %v, want %v", running, saved, want)
	}
}
