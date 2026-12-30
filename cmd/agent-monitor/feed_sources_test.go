//go:build !windows

package main

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// The feed shows more than the tasks: a change of one of those sources alone
// reaches the page at once.
func TestAChangeOfOneSourceOfTheFeedIsPushed(t *testing.T) {
	r := newHomeRig(t)
	putFile(t, filepath.Join(r.dir, "asys"), "#!/bin/sh\nd=\"$(dirname \"$0\")/home\"\nprintf '{\"schema\":1,\"seen\":\"'\ncat \"$d/state/quota.json\" \"$d/state/usage.sqlite\" \"$d/org.json\" 2>/dev/null\nprintf '\"}'\n")
	r.settle(700 * time.Millisecond)
	for _, f := range []string{"state/quota.json", "state/usage.sqlite", "org.json"} {
		start := r.touch(f, "new-"+filepath.Base(f))
		if d := r.await("work", start, 3*time.Second); d > maxDelay {
			tooSlow(t, "%s: the feed came after %v", f, d)
		}
	}
}

// Only the status command of agent-sys has files that are all known, so only
// it follows their changes and the short safety time while they are watched;
// any other command keeps the interval.
func TestAnotherCommandKeepsItsInterval(t *testing.T) {
	every := func(r *homeRig) int {
		r.settle(700 * time.Millisecond)
		resp, err := http.Get(r.base + "api/work")
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		var v struct {
			Every int `json:"interval_s"`
		}
		if err := json.NewDecoder(resp.Body).Decode(&v); err != nil {
			t.Fatal(err)
		}
		return v.Every
	}
	t.Run("status", func(t *testing.T) {
		if n := every(newHomeRig(t)); n != 5 {
			t.Errorf("interval_s %d for the status command, want 5", n)
		}
	})
	t.Run("other", func(t *testing.T) {
		if n := every(newHomeRigWith(t, "workcmd")); n != 30 {
			t.Errorf("interval_s %d for another command, want 30", n)
		}
	})
}

// The command reads the home of the program's own ASYS_HOME: watches on
// another home do not cover it.
func TestTheStatusCommandOfAnotherHomeKeepsItsInterval(t *testing.T) {
	r := newHomeRigWith(t, "elsewhere")
	r.settle(700 * time.Millisecond)
	resp, err := http.Get(r.base + "api/work")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var v struct {
		Every int `json:"interval_s"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&v); err != nil || v.Every != 30 {
		t.Errorf("interval_s %d (%v), want 30; ASYS_HOME %q", v.Every, err, os.Getenv("ASYS_HOME"))
	}
}
