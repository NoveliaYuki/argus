package collector

import (
	"context"
	"fmt"
	"testing"
	"time"

	"agentmonitor/internal/model"
)

// changeOne makes one bot of n report new activity, then publishes.
func changeOne(c *Collector, i int) {
	c.mu.Lock()
	id := fmt.Sprintf("bot%04d", i%len(c.cfg.Bots))
	st := c.status[id]
	st.Activity = fmt.Sprint("Working on step ", i)
	c.status[id] = st
	c.publishLocked(c.opts.Now(), nil)
	c.mu.Unlock()
}

func benchPublish(b *testing.B, lean bool) {
	c := bigCollector(b, 1000, nil)
	var sub *Subscription
	if lean {
		sub, _ = c.SubscribeEntities()
	} else {
		sub, _ = c.Subscribe()
	}
	defer sub.Close()
	publish(c)
	drain(sub)
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		changeOne(c, i)
		b.StopTimer()
		drain(sub)
		b.StartTimer()
	}
}

// BenchmarkPublishEntities1000: one changed bot of 1,000, a client that
// follows entities.
func BenchmarkPublishEntities1000(b *testing.B) { benchPublish(b, true) }

// BenchmarkPublishState1000: the same for a client of the whole state, which
// is encoded once per publish.
func BenchmarkPublishState1000(b *testing.B) { benchPublish(b, false) }

// Budgets (docs/ARCHITECTURE.md): one publish at 1,000 bots with one change
// takes under 1.5 ms and allocates under 340 KB for a client of entities
// (measured 0.5 ms and 260 KB). The whole state is 750 KB of JSON, so a
// publish for an old client allocates that once (about 0.8 MB).
func TestPublishBudgets(t *testing.T) {
	if testing.Short() {
		t.Skip("budget run")
	}
	for _, tc := range []struct {
		name  string
		lean  bool
		ms    float64
		bytes int64
	}{
		{"entities", true, 1.5, 340 << 10},
		{"state", false, 2, 850 << 10},
	} {
		r := testing.Benchmark(func(b *testing.B) { benchPublish(b, tc.lean) })
		ms := float64(r.NsPerOp()) / 1e6
		t.Logf("%s: %.2f ms, %d KB, %d allocs per publish", tc.name, ms, r.AllocedBytesPerOp()>>10, r.AllocsPerOp())
		if (ms > tc.ms && !raceOn) || r.AllocedBytesPerOp() > tc.bytes {
			t.Errorf("%s: %.2f ms and %d bytes per publish are over the budget (%.0f ms, %d bytes)", tc.name, ms, r.AllocedBytesPerOp(), tc.ms, tc.bytes)
		}
	}
}

// BenchmarkReading200: one whole reading of 200 bots with sessions, helpers,
// runs and a new mail, watched by one client.
func BenchmarkReading200(b *testing.B) {
	c := bigCollector(b, 200, nil)
	obs := &model.Observation{Bots: map[string]model.BotObservation{}}
	for i, bot := range c.cfg.Bots {
		obs.Bots[bot.ID] = model.BotObservation{Known: true, LastActive: start.Add(-time.Hour),
			Sessions: []model.Session{{ID: "s", Running: i%2 == 0, Started: start, Updated: start, Activity: "Working",
				Helpers: []model.Helper{{ID: "h", Running: true, Description: "help"}}}},
			Runs: []model.JobRun{{ID: "r" + bot.ID, Job: "sweep", Status: model.RunSkipped, Time: start}}}
	}
	c.opts.Source.(*fakeSource).obs = obs
	sub, err := c.Subscribe()
	if err != nil {
		b.Fatal(err)
	}
	defer sub.Close()
	c.tick(context.Background())
	drain(sub)
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		obs.Mails = []model.Mail{{ID: fmt.Sprint("m", i), From: "bot0001", To: "bot0002", Type: model.MailQuestion, Time: start}}
		c.tick(context.Background())
		b.StopTimer()
		drain(sub)
		b.StartTimer()
	}
}
