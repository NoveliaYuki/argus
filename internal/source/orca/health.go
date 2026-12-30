package orca

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"sort"
	"strings"
	"time"

	"agentmonitor/internal/model"
)

// The parts of the source, as the bar's popover names them. Each
// part is one kind of orca command; the slower parts run several commands
// (one per bot, one per job), and a part fails while any of its commands
// failed the last time it ran.
const (
	partWorkspaces = "workspaces"
	partMail       = "mail"
	partRoster     = "roster"
	partChats      = "chats"
	partJobs       = "jobs"
)

type partInfo struct {
	id, name, command, affects string
}

var parts = []partInfo{
	{partWorkspaces, "Workspaces and sessions", "orca worktree ps", "who is working, their helpers and what each bot is doing"},
	{partMail, "Mail between bots", "orca orchestration inbox", "messages between bots and who is waiting"},
	{partRoster, "Bot list", "orca bot list", "which bots Orca knows"},
	{partChats, "Chats", "orca bot chats", "what bots last said and when"},
	{partJobs, "Scheduled jobs", "orca automations", "the scheduled jobs"},
}

// healthForget drops the outcome of a command that has not run for this
// long (a bot or job that is gone). Failing commands are retried at least
// every retryMax, so a live one is never forgotten.
const healthForget = 2*retryMax + 5*time.Minute

type outcome struct {
	part         string
	ok           bool
	at           time.Time // last run
	failingSince time.Time
	lastGood     time.Time
	reason       string
}

// note records the outcome of one command run. Called with s.mu held.
func (s *Source) note(part, key string, now time.Time, err error) {
	if s.health == nil {
		s.health = map[string]*outcome{}
	}
	o := s.health[key]
	if o == nil {
		o = &outcome{part: part}
		s.health[key] = o
	}
	o.at = now
	if err == nil {
		o.ok, o.failingSince, o.reason, o.lastGood = true, time.Time{}, "", now
		return
	}
	if o.ok || o.failingSince.IsZero() {
		o.failingSince = now
	}
	o.ok = false
	o.reason = reasonOf(err)
}

// Status implements source.Reporter: one entry per part that has run,
// in a fixed order. Times are set only while a part fails.
func (s *Source) Status() []model.SourceStatus {
	s.mu.Lock()
	defer s.mu.Unlock()
	type agg struct {
		seen   bool
		worst  *outcome
		failed int
	}
	byPart := map[string]*agg{}
	var newest time.Time
	for _, o := range s.health {
		if o.at.After(newest) {
			newest = o.at
		}
	}
	keys := make([]string, 0, len(s.health))
	for k := range s.health {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		o := s.health[k]
		if newest.Sub(o.at) > healthForget {
			delete(s.health, k)
			continue
		}
		a := byPart[o.part]
		if a == nil {
			a = &agg{}
			byPart[o.part] = a
		}
		a.seen = true
		if !o.ok {
			a.failed++
			if a.worst == nil || o.failingSince.Before(a.worst.failingSince) {
				a.worst = o
			}
		}
	}
	out := []model.SourceStatus{}
	for _, p := range parts {
		a := byPart[p.id]
		if a == nil || !a.seen {
			continue
		}
		st := model.SourceStatus{ID: p.id, Name: p.name, Command: p.command, Affects: p.affects, OK: a.worst == nil}
		if w := a.worst; w != nil {
			st.FailingSince = timePtr(w.failingSince)
			st.LastGood = timePtr(w.lastGood)
			st.Reason = w.reason
			if a.failed > 1 {
				st.Reason = fmt.Sprintf("%s (and %d more of these commands)", w.reason, a.failed-1)
			}
		}
		out = append(out, st)
	}
	return out
}

func timePtr(t time.Time) *time.Time {
	if t.IsZero() {
		return nil
	}
	u := t.UTC()
	return &u
}

var exitRe = regexp.MustCompile(`exit status (-?\d+)(?::\s*(.*))?`)

// reasonOf words why a command failed, briefly: "no answer within 8 s",
// "exit code 2 · not signed in", "the orca command was not found",
// "unexpected output (not JSON)". The collector redacts it.
func reasonOf(err error) string {
	var te *timeoutError
	switch {
	case errors.As(err, &te):
		return fmt.Sprintf("no answer within %d s", int(te.after/time.Second))
	case errors.Is(err, errNotFound):
		return "the orca command was not found"
	case errors.Is(err, context.DeadlineExceeded):
		return "the reading ran out of time"
	case errors.Is(err, context.Canceled):
		return "the reading was cancelled"
	}
	msg := err.Error()
	if m := exitRe.FindStringSubmatch(msg); m != nil {
		r := "exit code " + m[1]
		if tail := strings.TrimSpace(m[2]); tail != "" {
			r += " · " + tail
		}
		return r
	}
	// "orca worktree ps: unexpected output ..." -> "unexpected output ..."
	if i := strings.Index(msg, ": "); i >= 0 && strings.HasPrefix(msg, "orca ") {
		msg = msg[i+2:]
	}
	return msg
}

// timeoutError is a command that did not answer in time.
type timeoutError struct {
	what  string
	after time.Duration
}

// Error names the command and how long it was waited for.
func (e *timeoutError) Error() string {
	return fmt.Sprintf("%s did not answer within %s", e.what, e.after)
}
