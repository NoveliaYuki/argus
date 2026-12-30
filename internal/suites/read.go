package suites

import (
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"

	"agentmonitor/internal/redact"
)

// Reading the queue folder's two files into the view.

// read reads queue.json of the folder and makes the view and the table of
// the entries' log paths.
func read(set Settings, now time.Time) (View, map[string]string) {
	v := View{Kind: "folder", Name: nameOf(set), WatchOnly: set.Command == ""}
	v.Power = readPower(set.Dir)
	q, problem := load(set.Dir)
	if problem != "" {
		v.Problem = problem
		return fill(v), map[string]string{}
	}
	v.MaxParallel = q.MaxParallel
	if v.MaxParallel < 0 || v.MaxParallel > MaxMaxParallel {
		v.MaxParallel = 0
	}
	l := listing{seen: map[string]bool{}, logs: map[string]string{}}
	v.Running = l.take(q.Running, MaxRunning)
	v.Waiting = l.take(q.Waiting, MaxWaiting)
	// The history, newest finished first; all of what is read decides which
	// projects are red, the newest few are shown.
	hist, histLogs := l.history(q.History)
	v.Red, v.Reds = reds(hist)
	v.Projects = projects(q.Projects, v.Running, v.Waiting, hist)
	v.History = newestPerProject(hist)
	for _, e := range v.History {
		if p, ok := histLogs[e.ID]; ok {
			l.logs[e.ID] = p
		}
	}
	return fill(v), l.logs
}

// load reads and parses queue.json of the folder. problem says in words why it
// cannot be shown ("" when it can).
func load(dir string) (q rawQueue, problem string) {
	path := filepath.Join(dir, QueueFile)
	fi, err := os.Stat(path)
	switch {
	case err != nil && errors.Is(err, fs.ErrNotExist):
		if _, derr := os.Stat(dir); derr != nil {
			return q, "The queue folder was not found. It may not exist yet, or its drive is not mounted; it is read as soon as it appears."
		}
		return q, "The queue folder has no queue.json yet; it is read as soon as the queue tool writes it."
	case err != nil:
		return q, "The queue cannot be read: " + redact.Line(reason(err), 160)
	case !fi.Mode().IsRegular():
		return q, "queue.json is not a regular file."
	case fi.Size() > MaxQueueBytes:
		return q, "queue.json is larger than 4 MiB, so it is not read."
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return q, "The queue cannot be read: " + redact.Line(reason(err), 160)
	}
	if err := json.Unmarshal(data, &q); err != nil {
		return q, "queue.json cannot be read as a queue (" + redact.Line(err.Error(), 120) + "); the last good one is not kept, so the queue is empty until it is fixed."
	}
	if q.Version != 1 {
		return q, "queue.json has a version this program does not know (it reads version 1)."
	}
	return q, ""
}

// listing takes the queue's entries for the view, each id once.
type listing struct {
	seen map[string]bool
	logs map[string]string // entry id -> its log path
}

// take builds the usable entries of a list of the file, at most max.
func (l listing) take(raw []rawEntry, max int) (list []Entry) {
	for _, r := range raw {
		if len(list) >= max {
			break
		}
		e, ok := build(r)
		if !ok || l.seen[e.ID] {
			continue
		}
		l.seen[e.ID] = true
		if r.Log != "" {
			l.logs[e.ID] = r.Log
			e.HasLog = true
		}
		list = append(list, e)
	}
	return list
}

// history builds the finished runs, newest first, and the table of their log
// paths.
func (l listing) history(raw []rawEntry) (hist []Entry, logs map[string]string) {
	logs = map[string]string{}
	for i, r := range raw {
		if i >= MaxHistoryRead {
			break
		}
		if strings.EqualFold(r.Kind, "power") {
			continue // a power switch, not a run
		}
		e, ok := build(r)
		if !ok || l.seen[e.ID] {
			continue
		}
		l.seen[e.ID] = true
		if r.Log != "" {
			e.HasLog = true
			logs[e.ID] = r.Log
		}
		hist = append(hist, e)
	}
	sort.SliceStable(hist, func(i, j int) bool { return doneAt(hist[i]).After(doneAt(hist[j])) })
	return hist, logs
}

// reds lists the projects whose latest run in hist (newest first) is red, and
// which run that is.
func reds(hist []Entry) (names []string, runs []Red) {
	told := map[string]bool{}
	for _, e := range hist {
		if e.Result != "green" && e.Result != "red" {
			continue // a cancelled run says nothing about the project's health
		}
		k := strings.ToLower(e.Project)
		if told[k] {
			continue
		}
		told[k] = true
		if e.Result == "red" {
			names = append(names, e.Project)
			runs = append(runs, Red{Project: e.Project, ID: e.ID, Commit: e.Commit, Card: e.Card})
		}
	}
	return names, runs
}

// projects lists the configured projects and those with a run, sorted.
func projects(configured []string, lists ...[]Entry) (out []string) {
	set := map[string]string{}
	for i, p := range configured {
		if p = redact.Line(p, MaxFieldRunes); p != "" && i < 64 {
			set[strings.ToLower(p)] = p
		}
	}
	for _, l := range lists {
		for _, e := range l {
			set[strings.ToLower(e.Project)] = e.Project
		}
	}
	for _, p := range set {
		out = append(out, p)
	}
	sort.Slice(out, func(i, j int) bool { return strings.ToLower(out[i]) < strings.ToLower(out[j]) })
	return out
}

// newestPerProject keeps the newest runs of every project (a quiet project
// keeps its last ones).
func newestPerProject(hist []Entry) (kept []Entry) {
	perProject := map[string]int{}
	for _, e := range hist {
		k := strings.ToLower(e.Project)
		if perProject[k] >= HistoryPerProject || len(kept) >= HistoryShown {
			continue
		}
		perProject[k]++
		kept = append(kept, e)
	}
	return kept
}

// readPower reads mode.json of the folder: bounded and validated. A missing
// file is normal and absent; one that cannot be used is normal with a problem.
func readPower(dir string) Power {
	p := Power{Mode: "normal", Effective: "normal"}
	path := filepath.Join(dir, ModeFile)
	fi, err := os.Stat(path)
	if errors.Is(err, fs.ErrNotExist) {
		p.Absent = true
		return p
	}
	if err != nil {
		p.Problem = "mode.json cannot be read: " + redact.Line(reason(err), 120)
		return p
	}
	if !fi.Mode().IsRegular() || fi.Size() > MaxModeBytes {
		p.Problem = "mode.json is not a regular file of a readable size."
		return p
	}
	data, err := os.ReadFile(path)
	if err != nil {
		p.Problem = "mode.json cannot be read: " + redact.Line(reason(err), 120)
		return p
	}
	q, perr := parsePower(data)
	if perr != "" {
		p.Problem = perr
		return p
	}
	return q
}

var modes = map[string]bool{"normal": true, "saver": true, "auto": true}

// parsePower validates the JSON {"mode","effective","since","by","reason"}
// (what mode.json holds and what `mode` prints).
func parsePower(data []byte) (Power, string) {
	var raw struct {
		Mode      string   `json:"mode"`
		Effective string   `json:"effective"`
		Since     flexTime `json:"since"`
		By        string   `json:"by"`
		Reason    string   `json:"reason"`
	}
	p := Power{Mode: "normal", Effective: "normal"}
	if err := json.Unmarshal(data, &raw); err != nil {
		return p, "mode.json cannot be read as a mode (" + redact.Line(err.Error(), 100) + "); normal is assumed."
	}
	m := strings.ToLower(strings.TrimSpace(raw.Mode))
	if !modes[m] {
		return p, "mode.json names a mode this program does not know (normal, saver or auto); normal is assumed."
	}
	p.Mode = m
	e := strings.ToLower(strings.TrimSpace(raw.Effective))
	switch {
	case e == "normal" || e == "saver":
		p.Effective = e
	case m == "saver":
		p.Effective = "saver"
	}
	p.Since = raw.Since.Time
	p.By = redact.Line(raw.By, 60)
	p.Reason = redact.Line(raw.Reason, MaxFieldRunes)
	return p, ""
}

func doneAt(e Entry) time.Time {
	if !e.Finished.IsZero() {
		return e.Finished
	}
	if !e.Started.IsZero() {
		return e.Started
	}
	return e.Queued
}

// build makes an entry of one of the file; an entry without a usable id is
// left out.
func build(r rawEntry) (Entry, bool) {
	if !idRe.MatchString(r.ID) {
		return Entry{}, false
	}
	e := Entry{ID: r.ID, Project: redact.Line(r.Project, MaxFieldRunes), Commit: redact.Line(r.Commit, MaxFieldRunes),
		Queued: r.Queued.Time, Started: r.Started.Time, Finished: r.Finished.Time}
	if c := strings.ToLower(strings.TrimSpace(r.Commit)); hexSHA.MatchString(c) {
		e.Commit = c // a validated SHA is no secret
	}
	e.Note = redact.Line(r.Note, MaxFieldRunes)
	if idRe.MatchString(r.Card) {
		e.Card = r.Card
	}
	e.Why = buildWhy(r.Why)
	if reasons[strings.ToLower(r.Reason)] {
		e.Reason = strings.ToLower(r.Reason)
	}
	if results[strings.ToLower(r.Result)] {
		e.Result = strings.ToLower(r.Result)
	}
	if !e.Started.IsZero() && !e.Finished.IsZero() && e.Finished.After(e.Started) {
		e.Seconds = int(e.Finished.Sub(e.Started) / time.Second)
	}
	return e, true
}

var hexSHA = regexp.MustCompile(`^[0-9a-f]{7,64}$`)
