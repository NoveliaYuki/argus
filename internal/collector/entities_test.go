package collector

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"log"
	"strings"
	"sync"
	"testing"
	"time"

	"agentmonitor/internal/config"
	"agentmonitor/internal/entities"
	"agentmonitor/internal/model"
)

// bigCollector is a collector with n bots, each with a status of a working
// bot (jobs, notes, helpers), for the budgets of one publish.
func bigCollector(t testing.TB, n int, log *log.Logger) *Collector {
	t.Helper()
	cfg := &config.Config{Version: 1, Teams: []config.Team{{Key: "alpha", Label: "Alpha", Color: "#f6a560"}}}
	for i := 0; i < n; i++ {
		cfg.Bots = append(cfg.Bots, config.Bot{ID: fmt.Sprintf("bot%04d", i), Name: fmt.Sprintf("Bot %d", i), Team: "alpha"})
	}
	clk := &clock{t: start}
	o := Options{Source: &fakeSource{obs: idleObs(start)}, Config: cfg, Version: "test", Heartbeat: time.Second, Now: clk.Now, MaxSubscribers: 4}
	if log != nil {
		o.Log = log
	}
	c := New(o)
	c.mu.Lock()
	for i, b := range cfg.Bots {
		since := start.Add(-time.Duration(i) * time.Minute)
		c.status[b.ID] = model.BotStatus{
			State: model.StateWorking, Since: &since, WaitingFor: []string{}, Helpers: 1,
			HelperInfo: []string{"one helper"}, HelperList: []model.HelperView{{ID: "h" + b.ID, Kind: "worker", What: "helper worker", Started: &since, State: "running"}},
			Activity: "Working on the build of the shelves page", LastSaid: "The build passes; I start the review now.",
			Notes: []string{"note one of this bot", "note two of this bot"}, Jobs: []model.JobView{{}},
		}
	}
	c.mu.Unlock()
	return c
}

func publish(c *Collector) {
	c.mu.Lock()
	c.publishLocked(c.opts.Now(), nil)
	c.mu.Unlock()
}

func TestStateBytesEqualMarshal(t *testing.T) {
	c := bigCollector(t, 60, nil)
	c.mu.Lock()
	defer c.mu.Unlock()
	st := c.stateLocked(c.opts.Now())
	c.followBotsLocked(st.Status)
	want, _ := json.Marshal(st)
	if got := c.stateBytes(st); !bytes.Equal(got, want) {
		t.Fatalf("assembled state differs from json.Marshal:\n got %.200s\nwant %.200s", got, want)
	}
}

func TestUnchangedBotsAreNotEncodedAgain(t *testing.T) {
	c := bigCollector(t, 20, nil)
	sub, err := c.SubscribeEntities()
	if err != nil {
		t.Fatal(err)
	}
	defer sub.Close()
	publish(c)
	first := drain(sub)
	publish(c)
	if again := drain(sub); len(again) != 0 {
		t.Fatalf("an unchanged picture sent %d messages", len(again))
	}
	c.mu.Lock()
	st := c.status["bot0003"]
	st.Activity = "Reviewing"
	c.status["bot0003"] = st
	c.mu.Unlock()
	publish(c)
	var got []entities.Record
	for _, m := range drain(sub) {
		if m.Event == EventState {
			t.Fatal("a client of entities got the whole state")
		}
		if m.Event == EventEntities {
			var d entities.Delta
			if err := json.Unmarshal(m.Data, &d); err != nil {
				t.Fatal(err)
			}
			got = append(got, d.Upsert...)
		}
	}
	if len(got) != 1 || got[0].ID != "bot0003" || got[0].Kind != entities.KindBot || !strings.Contains(string(got[0].Data), "Reviewing") {
		t.Fatalf("one bot changed, the delta was %+v (first publish: %d messages)", got, len(first))
	}
}

func TestLegacyClientKeepsWholeState(t *testing.T) {
	c := bigCollector(t, 5, nil)
	old, _ := c.Subscribe()
	defer old.Close()
	lean, _ := c.SubscribeEntities()
	defer lean.Close()
	publish(c)
	for _, m := range drain(old) {
		if m.Event == EventEntities {
			t.Fatal("an old client got entities")
		}
	}
	c.mu.Lock()
	st := c.status["bot0001"]
	st.Activity = "Other"
	c.status["bot0001"] = st
	c.mu.Unlock()
	publish(c)
	var states int
	for _, m := range drain(old) {
		if m.Event == EventState {
			states++
			var s model.State
			if json.Unmarshal(m.Data, &s) != nil || s.Status["bot0001"].Activity != "Other" {
				t.Fatalf("state is wrong: %.120s", m.Data)
			}
		}
	}
	if states != 1 {
		t.Fatalf("old client got %d state events, want 1", states)
	}
}

type lockedBuf struct {
	mu sync.Mutex
	b  strings.Builder
}

func (l *lockedBuf) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.b.Write(p)
}

func TestSlowSubscriberIsCountedAndLoggedOnce(t *testing.T) {
	var buf lockedBuf
	c := bigCollector(t, 3, log.New(&buf, "", 0))
	if _, err := c.Subscribe(); err != nil { // a client that never reads
		t.Fatal(err)
	}
	fast, _ := c.Subscribe()
	defer fast.Close()
	for i := 0; i < subscriberBuffer+8; i++ {
		c.mu.Lock()
		st := c.status["bot0000"]
		st.Activity = fmt.Sprint("step ", i)
		c.status["bot0000"] = st
		c.mu.Unlock()
		publish(c)
		drain(fast) // only the fast one keeps up
	}
	if got := c.Dropped(); got != 1 {
		t.Fatalf("dropped = %d, want 1", got)
	}
	buf.mu.Lock()
	logged := strings.Count(buf.b.String(), "dropped: too slow")
	buf.mu.Unlock()
	if logged != 1 {
		t.Fatalf("logged %d times, want once per client", logged)
	}
	if c.Subscribers() != 1 {
		t.Fatalf("subscribers = %d, want the fast one", c.Subscribers())
	}
}

func TestPublishEntitiesIsAWatcherOfKinds(t *testing.T) {
	c := bigCollector(t, 2, nil)
	lean, _ := c.SubscribeEntities()
	defer lean.Close()
	mk := func(s string) entities.Item {
		return entities.Item{FP: uint64(len(s)), Make: func() json.RawMessage { return json.RawMessage(`"` + s + `"`) }}
	}
	c.PublishEntities([]string{entities.KindJob}, map[entities.Key]entities.Item{{Kind: entities.KindJob, ID: "J-1"}: mk("a")})
	c.PublishEntities([]string{entities.KindJob}, map[entities.Key]entities.Item{{Kind: entities.KindJob, ID: "J-1"}: mk("a")})
	msgs := drain(lean)
	if len(msgs) != 1 || msgs[0].Event != EventEntities || msgs[0].Rev != ledgerRev(c) {
		t.Fatalf("messages: %+v", msgs)
	}
	if d, _ := c.Entities(context.Background(), 0, ""); !d.Full || len(d.Upsert) != 1 {
		t.Fatalf("full table: %+v", d)
	}
}
