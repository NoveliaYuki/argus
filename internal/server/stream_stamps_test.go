package server

import (
	"bufio"
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"agentmonitor/internal/collector"
	"agentmonitor/internal/config"
	"agentmonitor/internal/source/demo"
)

// quietServer is a server over a collector that sends nothing by itself
// (long interval and heartbeat) and whose clock is fixed.
func quietServer(t *testing.T, at time.Time) (*Server, *collector.Collector) {
	t.Helper()
	cfg, _ := config.Example("studio")
	coll := collector.New(collector.Options{
		Source: demo.New(1, at), Config: cfg, Version: "test",
		Interval: time.Hour, Heartbeat: time.Hour, Now: func() time.Time { return at },
	})
	collect(t, coll)
	s, err := New(Options{Port: 0, Web: webFS, Collector: coll, KeepAlive: time.Hour})
	if err != nil {
		t.Fatal(err)
	}
	serve(t, s)
	return s, coll
}

type frame struct {
	id    string
	event string
	data  map[string]any
	at    time.Time
}

// frames reads the stream's frames into a channel, each with its arrival time.
func frames(t *testing.T, url string) <-chan frame {
	t.Helper()
	resp, err := http.Get(url + "api/stream")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { resp.Body.Close() })
	out := make(chan frame, 64)
	go func() {
		sc := bufio.NewScanner(resp.Body)
		sc.Buffer(make([]byte, 1<<20), 1<<22)
		var f frame
		for sc.Scan() {
			line := sc.Text()
			switch {
			case strings.HasPrefix(line, "id: "):
				f.id = strings.TrimPrefix(line, "id: ")
			case strings.HasPrefix(line, "event: "):
				f.event = strings.TrimPrefix(line, "event: ")
			case strings.HasPrefix(line, "data: "):
				_ = json.Unmarshal([]byte(strings.TrimPrefix(line, "data: ")), &f.data)
				f.at = time.Now()
				out <- f
				f = frame{}
			}
		}
		close(out)
	}()
	return out
}

func next(t *testing.T, ch <-chan frame, want string) frame {
	t.Helper()
	deadline := time.After(10 * time.Second) // a hang guard, not a speed claim
	for {
		select {
		case f := <-ch:
			if f.event == want {
				return f
			}
			if f.event != "snapshot" && f.event != "state" && f.event != "heartbeat" {
				t.Fatalf("event %q, want %q", f.event, want)
			}
		case <-deadline:
			t.Fatalf("no %q event", want)
			return frame{}
		}
	}
}

// A pipeline stamp and a work stamp reach the stream one after the other with
// the injected clock's time and a growing rev. How soon the second goes out is
// proved with an explicit clock in batch_test.go (TestStampAfterAnotherKind-
// IsNotHeldBack), and measured on the wall clock only by make freshness.
func TestStampsReachTheStreamWithClockAndRev(t *testing.T) {
	at := time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)
	s, coll := quietServer(t, at)
	ch := frames(t, s.URL())
	next(t, ch, "snapshot")
	for coll.Subscribers() == 0 {
		time.Sleep(time.Millisecond)
	}
	coll.Publish("pipeline", nil)
	p := next(t, ch, "pipeline")
	coll.Publish("work", nil)
	w := next(t, ch, "work")
	for _, f := range []frame{p, w} {
		if f.data["server_time"] != at.Format(time.RFC3339Nano) {
			t.Errorf("%s server_time %v, want the injected clock %v", f.event, f.data["server_time"], at)
		}
		if _, ok := f.data["rev"].(float64); !ok {
			t.Errorf("%s has no rev: %v", f.event, f.data)
		}
	}
	if w.data["rev"].(float64) <= p.data["rev"].(float64) {
		t.Errorf("rev did not grow: %v then %v", p.data["rev"], w.data["rev"])
	}
}

// Every pushed kind reaches the stream as its own frame. That they share one
// write is proved in batch_test.go.
func TestEveryPushedKindReachesTheStream(t *testing.T) {
	s, coll := quietServer(t, time.Unix(1_700_000_000, 0).UTC())
	ch := frames(t, s.URL())
	next(t, ch, "snapshot")
	for coll.Subscribers() == 0 {
		time.Sleep(time.Millisecond)
	}
	for _, ev := range []string{"memory", "usage", "system", "work", "pipeline"} {
		coll.Publish(ev, nil)
	}
	got := map[string]bool{}
	for len(got) < 5 {
		select {
		case f := <-ch:
			if f.event == "snapshot" || f.event == "state" || f.event == "heartbeat" {
				continue
			}
			got[f.event] = true
		case <-time.After(10 * time.Second): // a hang guard, not a speed claim
			t.Fatalf("got only %v", got)
		}
	}
}

// The snapshot answer reads its time from the collector's clock.
func TestSnapshotServerTimeIsFromTheInjectedClock(t *testing.T) {
	at := time.Date(2030, 5, 6, 7, 8, 9, 0, time.UTC)
	s, _ := quietServer(t, at)
	w := req(s, "GET", "/api/snapshot", nil)
	var v map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &v); err != nil {
		t.Fatal(err)
	}
	if v["server_time"] != at.Format(time.RFC3339Nano) {
		t.Errorf("server_time %v, want %v", v["server_time"], at)
	}
}

// The coalescer tells when a stamp waits.
func TestCoalescerHasStamp(t *testing.T) {
	var c coalescer
	if c.hasStamp() {
		t.Fatal("empty")
	}
	c.add(msg("state", `{}`))
	if c.hasStamp() {
		t.Fatal("a state is no stamp")
	}
	c.add(msg("usage", `{}`))
	if !c.hasStamp() {
		t.Fatal("usage waits")
	}
}
