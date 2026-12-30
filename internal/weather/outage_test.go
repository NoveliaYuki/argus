package weather

import (
	"bytes"
	"context"
	"log"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

const rainBody = `{"current":{"weather_code":61,"is_day":1}}`

func poke(s *Service) { s.Poke(context.Background()); s.Wait() }

func TestOneFailureKeepsOutfit(t *testing.T) {
	body, status := rainBody, 200
	srv, _ := fakeService(t, &body, &status)
	clk := &clock{t: time.Date(2026, 5, 4, 8, 45, 0, 0, time.UTC)}
	var logs bytes.Buffer
	s := New(Options{Config: place, Endpoint: srv.URL, Now: clk.Now, Log: log.New(&logs, "", 0)})
	poke(s)
	status = 503
	clk.Add(Every)
	poke(s)
	if s.Current() == nil || s.Current().Mood != "sad" {
		t.Fatal("the outfit vanished after one 503")
	}
	// Retry after 1 minute, not 15.
	clk.Add(59 * time.Second)
	poke(s)
	if s.Requests() != 2 {
		t.Fatalf("retried too early: %d", s.Requests())
	}
	status = 200
	clk.Add(2 * time.Second)
	poke(s)
	if s.Requests() != 3 || s.Current() == nil {
		t.Fatalf("no retry after a minute: %d", s.Requests())
	}
	if strings.Count(logs.String(), "answers again") != 1 {
		t.Fatalf("recovery log: %q", logs.String())
	}
}

func TestBackoffSteps(t *testing.T) {
	body, status := `x`, 503
	srv, _ := fakeService(t, &body, &status)
	clk := &clock{t: time.Date(2026, 5, 4, 8, 0, 0, 0, time.UTC)}
	s := New(Options{Config: place, Endpoint: srv.URL, Now: clk.Now})
	poke(s)
	for i, d := range []time.Duration{time.Minute, 2 * time.Minute, 5 * time.Minute, Every} {
		clk.Add(d - time.Second)
		poke(s)
		if s.Requests() != i+1 {
			t.Fatalf("step %d retried early", i)
		}
		clk.Add(time.Second)
		poke(s)
		if s.Requests() != i+2 {
			t.Fatalf("step %d did not retry after %s", i, d)
		}
	}
}

func TestLongOutageFallsBackOnceAfterThreeHours(t *testing.T) {
	body, status := rainBody, 200
	srv, _ := fakeService(t, &body, &status)
	clk := &clock{t: time.Date(2026, 5, 4, 9, 0, 0, 0, time.UTC)}
	var logs bytes.Buffer
	s := New(Options{Config: place, Endpoint: srv.URL, Now: clk.Now, Log: log.New(&logs, "", 0)})
	poke(s)
	status = 503
	for i := 0; i < 17; i++ { // 2h50m of outage, polled every 10 minutes
		clk.Add(10 * time.Minute)
		poke(s)
		if s.Current() == nil {
			t.Fatalf("outfit lost after %d minutes", (i+1)*10)
		}
	}
	for i := 0; i < 4; i++ {
		clk.Add(10 * time.Minute)
		poke(s)
		s.Current()
	}
	if s.Current() != nil {
		t.Fatal("still dressed after three hours without a reading")
	}
	if n := strings.Count(logs.String(), "calm look"); n != 1 {
		t.Fatalf("fall-back logged %d times", n)
	}
}

func TestPersistedReading(t *testing.T) {
	body, status := rainBody, 200
	srv, _ := fakeService(t, &body, &status)
	path := filepath.Join(t.TempDir(), "weather-state.json")
	clk := &clock{t: time.Date(2026, 5, 4, 9, 0, 0, 0, time.UTC)}
	first := New(Options{Config: place, Endpoint: srv.URL, Now: clk.Now, StatePath: path})
	poke(first)
	if _, err := os.Stat(path); err != nil {
		t.Fatal(err)
	}

	clk.Add(2 * time.Hour)
	fresh := New(Options{Config: place, Endpoint: srv.URL, Now: clk.Now, StatePath: path})
	if w := fresh.Current(); w == nil || w.Mood != "sad" || w.Condition != "rain" {
		t.Fatalf("restart without the outfit: %+v", w)
	}

	clk.Add(61 * time.Minute)
	stale := New(Options{Config: place, Endpoint: srv.URL, Now: clk.Now, StatePath: path})
	if stale.Current() != nil {
		t.Fatal("a stale persisted reading was used")
	}
	if err := os.WriteFile(path, []byte("junk"), 0o600); err != nil {
		t.Fatal(err)
	}
	if New(Options{Config: place, Now: clk.Now, StatePath: path}).Current() != nil {
		t.Fatal("junk accepted")
	}
}
