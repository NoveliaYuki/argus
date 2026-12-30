package collector

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"agentmonitor/internal/config"
	"agentmonitor/internal/model"
	"agentmonitor/internal/source/demo"
)

// TestEveryLogLineNamesItsBot runs the demo source for half an hour of
// invented activity and checks that every line of the history is a
// full sentence that starts with the name of the bot it is about: never a
// bare task phrase or subject.
func TestEveryLogLineNamesItsBot(t *testing.T) {
	for _, name := range config.ExampleNames() {
		cfg, _ := config.Example(name)
		all := demoEvents(t, cfg)
		names := map[string]string{}
		for _, b := range cfg.Bots {
			names[b.ID] = b.Name
		}
		if len(all) < 50 {
			t.Fatalf("%s: only %d events in half an hour", name, len(all))
		}
		kinds := map[string]bool{}
		for _, e := range all {
			kinds[e.Kind] = true
			who := names[e.Bot]
			if who == "" {
				t.Errorf("%s: event about an unknown bot: %+v", name, e)
				continue
			}
			checkSentence(t, name, e, names, who)
		}
		for _, k := range []string{model.KindTask, model.KindWorking, model.KindIdle} {
			if k == model.KindTask && len(cfg.Bots) == 1 {
				continue // a bot on its own sends no mail
			}
			if !kinds[k] {
				t.Errorf("%s: no %q event in half an hour of demo activity", name, k)
			}
		}
	}
}

// demoEvents reads half an hour of the demo and returns every line it sent.
func demoEvents(t *testing.T, cfg *config.Config) []model.Event {
	clk := &clock{t: start}
	c := New(Options{Source: demo.New(7, start.Add(-time.Hour)), Config: cfg, Version: "test",
		Interval: 2 * time.Second, Heartbeat: time.Second, Now: clk.Now})
	sub, err := c.Subscribe()
	if err != nil {
		t.Fatal(err)
	}
	var all []model.Event
	for i := 0; i < 240; i++ {
		c.tick(context.Background())
		for _, m := range drain(sub) {
			switch m.Event {
			case EventSnapshot:
				var s model.Snapshot
				if err := json.Unmarshal(m.Data, &s); err != nil {
					t.Fatal(err)
				}
				all = append(all, s.Events...)
			case EventActivity:
				all = append(all, events(t, []Message{m})...)
			}
		}
		clk.Add(7500 * time.Millisecond)
	}
	sub.Close()
	return all
}

// checkSentence checks that a log line is a sentence about its bot who.
func checkSentence(t *testing.T, name string, e model.Event, names map[string]string, who string) {
	// "<Bot> went idle", or the possessive "<Bot>'s helper finished".
	lead := who + " "
	if strings.HasPrefix(e.Text, who+"'s ") {
		lead = who + "'s "
	}
	if !strings.HasPrefix(e.Text, lead) || len(strings.Fields(strings.TrimPrefix(e.Text, lead))) < 2 {
		t.Errorf("%s: %q is not a sentence that starts with %q", name, e.Text, who)
	}
	// A review verdict is worded "<B> approved a change" / "<B> sent
	// a change back" without the receiver; its hover still
	// lights both bots.
	verdict := e.Kind == model.KindApprove || e.Kind == model.KindSendBack
	for _, to := range e.To {
		if e.Mail && !verdict && !strings.Contains(e.Text, names[to]) {
			t.Errorf("%s: mail sentence %q does not name its receiver %q", name, e.Text, names[to])
		}
	}
	if strings.Contains(e.Subject, "\n") {
		t.Errorf("%s: subject on more than one line: %q", name, e.Subject)
	}
}
