//go:build !windows

package main

import (
	"regexp"
	"strings"
	"testing"
	"time"
)

// A page is told at once which kinds the server follows.
func TestAStreamSaysWhatIsPushed(t *testing.T) {
	r := newHomeRig(t)
	end := time.After(5 * time.Second)
	for {
		select {
		case e := <-r.events:
			if e.name != "pushes" {
				continue
			}
			if !strings.Contains(e.data, `"names":["work","pipeline","memory","usage","system","job"]`) || !strings.Contains(e.data, `"epoch":`) {
				t.Fatalf("pushes: %s", e.data)
			}
			return
		case <-end:
			t.Fatal(`no "pushes" event`)
		}
	}
}

// A work command of which not every file is known keeps its interval, but the
// server reads it on that interval while a stream is held: the pages are told
// not to ask for it themselves.
func TestAnotherCommandBesideAWatchedHomeIsNotPolledByPages(t *testing.T) {
	r := newHomeRigWith(t, "workcmd")
	end := time.After(5 * time.Second)
	for {
		select {
		case e := <-r.events:
			if e.name != "pushes" {
				continue
			}
			if !strings.Contains(e.data, `"names":["work",`) {
				t.Fatalf("pushes: %s", e.data)
			}
			return
		case <-end:
			t.Fatal(`no "pushes" event`)
		}
	}
}

// The freshness table says when the work feed was last read, also when the
// feed did not change.
func TestTheStreamSaysWhenTheFeedWasRead(t *testing.T) {
	r := newHomeRig(t)
	r.ask("api/work")
	read := regexp.MustCompile(`\{"id":"work"[^}]*"checkedAt":"2`)
	end := time.After(12 * time.Second)
	for {
		select {
		case e := <-r.events:
			if (e.name == "heartbeat" || e.name == "state") && read.MatchString(e.data) {
				return
			}
		case <-end:
			t.Fatal("no time of the last reading of the work feed")
		}
	}
}
