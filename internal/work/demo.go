package work

import (
	"bytes"
	_ "embed"
	"encoding/json"
	"fmt"
	"regexp"
	"strconv"
	"sync"
	"time"

	"agentmonitor/internal/demoteam"
)

// demoSnapshot is the invented snapshot of the demo mode: three
// coordinators (North, Harbor, Quill), their projects and tasks, and every
// section of the contract filled. "{{N}}" stands for the time N seconds from
// now (negative: in the past), "{{T-n}}" for that task's title in the team's
// one list and "{{asked}}" for when the question was asked; the file is made
// again at each reading.
//
//go:embed demo_snapshot.json
var demoSnapshot []byte

var (
	demoTime  = regexp.MustCompile(`\{\{([-+]?[0-9]+)\}\}`)
	demoTitle = regexp.MustCompile(`\{\{(T-[0-9]+)\}\}`)
)

// DemoSnapshot returns the demo snapshot as of now, of a server that started at
// since.
func DemoSnapshot(now, since time.Time) []byte {
	now = now.UTC()
	asked := since.UTC().Add(-demoteam.AskedBefore).Format("2006-01-02T15:04:05Z")
	named := demoTitle.ReplaceAllFunc(demoSnapshot, func(m []byte) []byte {
		b, _ := json.Marshal(demoteam.Find(string(demoTitle.FindSubmatch(m)[1])).Title)
		return b[1 : len(b)-1]
	})
	named = bytes.ReplaceAll(named, []byte("{{asked}}"), []byte(asked))
	return demoTime.ReplaceAllFunc(named, func(m []byte) []byte {
		n, _ := strconv.Atoi(string(demoTime.FindSubmatch(m)[1]))
		return []byte(now.Add(time.Duration(n) * time.Second).Format("2006-01-02T15:04:05Z"))
	})
}

// demoState is the demo snapshot plus what the owner answered in it: an
// answered question leaves needs_owner (the demo has no real system behind
// it, so nothing else changes).
type demoState struct {
	mu       sync.Mutex
	answered map[string]string // task -> option
	since    time.Time         // when the service started
}

func newDemoState(since time.Time) *demoState {
	return &demoState{answered: map[string]string{}, since: since.Truncate(time.Second)}
}

func (d *demoState) answer(task, option string) {
	d.mu.Lock()
	d.answered[task] = option
	d.mu.Unlock()
}

func (d *demoState) snapshot(now time.Time) ([]byte, error) {
	raw := DemoSnapshot(now, d.since)
	d.mu.Lock()
	defer d.mu.Unlock()
	if len(d.answered) == 0 {
		return raw, nil
	}
	var top map[string]any
	if err := json.Unmarshal(raw, &top); err != nil {
		return nil, fmt.Errorf("the demo snapshot is broken: %v", err)
	}
	var keep []any
	for _, n := range top["needs_owner"].([]any) {
		if _, gone := d.answered[n.(map[string]any)["task"].(string)]; !gone {
			keep = append(keep, n)
		}
	}
	top["needs_owner"] = keep
	if c, ok := top["counts"].(map[string]any); ok {
		c["needs_owner"] = len(keep)
	}
	return json.Marshal(top)
}
