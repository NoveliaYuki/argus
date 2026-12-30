package push

import (
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
)

// FindHome returns the work system's home: ASYS_HOME of work.asys.env, else
// ASYS_HOME of the program's own environment (the variable the work command
// itself reads). There is no default folder: when neither names a folder that
// exists the result is "" and nothing is probed or watched.
func FindHome(env map[string]string, getenv func(string) string, expand func(string) string) string {
	if expand == nil {
		expand = func(s string) string { return s }
	}
	for _, c := range []string{env["ASYS_HOME"], getenv("ASYS_HOME")} {
		if c = strings.TrimSpace(c); c != "" {
			c = expand(c)
			if st, err := os.Stat(c); err == nil && st.IsDir() {
				return c
			}
			return ""
		}
	}
	return ""
}

// database names a SQLite file and its -wal, the two that hold what it says.
// The -wal is named even when absent: it comes and goes with the writers, and
// a name that does not exist yet is followed from its creation.
func database(p string) []string { return []string{p, p + "-wal"} }

// HomeEvents are the events HomePaths gives paths for.
var HomeEvents = []string{"memory", "pipeline", "work", "usage", "system"}

// HomePaths lists the files of the work system's home that the endpoint behind
// an event reads (the layout of the program's home):
//
//	memory    memory/index.sqlite(+wal), every note file under memory/store
//	          (a body-only edit moves only the note file), config.json and
//	          org.json (who may see what)
//	pipeline  tasks/*.md, the job database state/agentsys.db(+wal), the usage
//	          ledger (cost per task), org.json, config.json and the roster
//	          state; the job folders in runs/ are not followed here (their
//	          logs grow all the time and the status they hold is in the
//	          database)
//	work      what the status command reads: the job database (tasks, jobs,
//	          reviews, vault), tasks/, the usage ledger
//	          state/usage.sqlite(+wal), the quota file, the memory index and
//	          its pending records, config.json, org.json, the roster state,
//	          the review receipts and their key
//	usage     the ledger, the quota file, the job database, config.json and
//	          receipts/
//	system    all of work, the cadence, notice and roster files of state/,
//	          the notification log and the vault's passes
//
// A review's badge also depends on the reviewed repository, which is outside
// the home and not listed, and some values only move with the clock.
//
// The list is computed now; a function that gives it again (Source of
// Files) sees notes, tasks and receipts that came later.
func HomePaths(home, event string) []string {
	if home == "" {
		return nil
	}
	at := func(n ...string) string { return filepath.Join(append([]string{home}, n...)...) }
	st := func(n string) string { return at("state", n) }
	jobs := database(st("agentsys.db"))
	ledger := database(st("usage.sqlite"))
	index := database(at("memory", "index.sqlite"))
	config, org := at("config.json"), at("org.json")
	status := func() []string {
		return slices.Concat([]string{at("tasks")}, jobs, ledger, index, Tree(at("memory", "pending")), Tree(at("receipts")),
			[]string{st("quota.json"), config, org, st("roster-state.json"), at("keys", "review.key")})
	}
	switch event {
	case "memory":
		return slices.Concat(index, noteFolders(at("memory", "store")), []string{config, org})
	case "pipeline":
		return slices.Concat([]string{at("tasks")}, jobs, ledger, []string{org, config, st("roster-state.json")})
	case "work":
		return status()
	case "usage":
		return slices.Concat(ledger, jobs, []string{st("quota.json"), config, at("receipts")})
	case "system":
		return slices.Concat(status(), []string{st("cadences.json"), st("notify.json"), st("notifications.log"),
			st("auto-last.json"), at("vault", "passes")})
	}
	return nil
}

// Tree lists dir and the folders below it, without .git; dir alone while it is
// not there yet.
func Tree(dir string) []string {
	if l := noteFolders(dir); len(l) > 0 {
		return l
	}
	return []string{dir}
}

// noteFolders lists dir and the folders below it (the store is a Git
// repository: its .git folder is left out). A folder stands for the files in
// it, so a new note is seen.
func noteFolders(dir string) []string {
	var out []string
	// The walk gives no error: what cannot be read is left out.
	_ = filepath.WalkDir(dir, func(p string, d fs.DirEntry, err error) error {
		if err != nil || !d.IsDir() {
			return nil
		}
		if d.Name() == ".git" {
			return filepath.SkipDir
		}
		out = append(out, p)
		return nil
	})
	return out
}
