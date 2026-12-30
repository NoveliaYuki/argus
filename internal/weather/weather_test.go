package weather

import (
	"agentmonitor/internal/model"
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"agentmonitor/internal/config"
)

type clock struct {
	mu sync.Mutex
	t  time.Time
}

func (c *clock) Now() time.Time      { c.mu.Lock(); defer c.mu.Unlock(); return c.t }
func (c *clock) Add(d time.Duration) { c.mu.Lock(); c.t = c.t.Add(d); c.mu.Unlock() }

var place = config.Weather{Enabled: true, Label: "Harbourtown", Latitude: 12.5, Longitude: -3.25, TimeZone: "UTC"}

// fakeService is an invented weather service on 127.0.0.1.
func fakeService(t *testing.T, body *string, status *int) (*httptest.Server, *[]string) {
	t.Helper()
	var mu sync.Mutex
	var seen []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		seen = append(seen, r.URL.RawQuery)
		b, st := *body, *status
		mu.Unlock()
		w.WriteHeader(st)
		w.Write([]byte(b))
	}))
	t.Cleanup(srv.Close)
	return srv, &seen
}

func TestOffByDefault(t *testing.T) {
	if s := New(Options{}); s != nil {
		t.Fatal("a service exists while the mood is off")
	}
	var s *Service
	s.Poke(context.Background()) // nil is safe
	if s.Current() != nil || s.Requests() != 0 {
		t.Fatal("nil service reports weather")
	}
}

func TestFetchAndRateLimit(t *testing.T) {
	body, status := `{"current":{"time":"2026-05-04T09:00","weather_code":61,"is_day":1,"temperature_2m":9.6}}`, 200
	srv, seen := fakeService(t, &body, &status)
	clk := &clock{t: time.Date(2026, 5, 4, 9, 0, 0, 0, time.UTC)}
	s := New(Options{Config: place, Endpoint: srv.URL, Now: clk.Now})

	s.Poke(context.Background())
	s.Wait()
	checkFirstReading(t, s.Current(), func() string { return (*seen)[0] })
	// Pokes within 15 minutes start nothing, however many there are.
	for i := 0; i < 50; i++ {
		clk.Add(17 * time.Second)
		s.Poke(context.Background())
	}
	s.Wait()
	if s.Requests() != 1 || len(*seen) != 1 {
		t.Fatalf("requests within 15 minutes: %d", s.Requests())
	}
	// After 15 minutes the next poke asks again.
	body = `{"current":{"weather_code":0,"is_day":0}}`
	clk.Add(Every)
	s.Poke(context.Background())
	s.Wait()
	if w := s.Current(); s.Requests() != 2 || w.Condition != "clear" || w.Mood != "happy" || w.Day {
		t.Fatalf("second reading: %d %+v", s.Requests(), w)
	}
}

func checkFirstReading(t *testing.T, w *model.Weather, query func() string) {
	t.Helper()
	if w == nil || w.Condition != "rain" || w.Mood != "sad" || !w.Day || w.Label != "Harbourtown" {
		t.Fatalf("weather = %+v", w)
	}
	if w.Temp == nil || *w.Temp != 9.6 {
		t.Fatalf("temperature = %v", w.Temp)
	}
	q := query()
	for _, want := range []string{"latitude=12.5000", "longitude=-3.2500", "current=weather_code%2Cis_day%2Ctemperature_2m", "timezone=UTC"} {
		if !strings.Contains(q, want) {
			t.Errorf("query %q lacks %q", q, want)
		}
	}
}

func TestFailuresCountAndKeepCalm(t *testing.T) {
	body, status := `nope`, 500
	srv, _ := fakeService(t, &body, &status)
	clk := &clock{t: time.Date(2026, 5, 4, 9, 0, 0, 0, time.UTC)}
	s := New(Options{Config: place, Endpoint: srv.URL, Now: clk.Now})
	s.Poke(context.Background())
	s.Wait()
	if s.Current() != nil {
		t.Fatal("a failed request gave weather")
	}
	clk.Add(30 * time.Second)
	s.Poke(context.Background())
	s.Wait()
	if s.Requests() != 1 {
		t.Fatalf("a failure was retried within a minute: %d requests", s.Requests())
	}
	// Garbage with status 200 is a failure too.
	status, body = 200, `{"current":{}}`
	clk.Add(Every)
	s.Poke(context.Background())
	s.Wait()
	if s.Current() != nil || s.Requests() != 2 {
		t.Fatal("an answer without weather was accepted")
	}
}

func TestOldWeatherIsDropped(t *testing.T) {
	body, status := `{"current":{"weather_code":71,"is_day":1}}`, 200
	srv, _ := fakeService(t, &body, &status)
	clk := &clock{t: time.Date(2026, 5, 4, 9, 0, 0, 0, time.UTC)}
	s := New(Options{Config: place, Endpoint: srv.URL, Now: clk.Now})
	s.Poke(context.Background())
	s.Wait()
	if w := s.Current(); w == nil || w.Condition != "snow" || w.Mood != "sad" {
		t.Fatalf("weather = %+v", w)
	}
	clk.Add(2*time.Hour + 59*time.Minute)
	if s.Current() == nil {
		t.Fatal("a reading younger than three hours was dropped")
	}
	clk.Add(2 * time.Minute)
	if s.Current() != nil {
		t.Fatal("weather older than three hours is still shown")
	}
}

func TestConditionsAndMoods(t *testing.T) {
	cases := map[int]string{0: "clear", 1: "clear", 2: "cloudy", 3: "cloudy", 45: "fog", 51: "rain", 65: "rain", 81: "rain",
		71: "snow", 77: "snow", 86: "snow", 95: "storm", 99: "storm", 4: "unknown", 100: "unknown"}
	for code, want := range cases {
		if got := Condition(code); got != want {
			t.Errorf("Condition(%d) = %q, want %q", code, got, want)
		}
	}
	for cond, want := range map[string]string{"clear": "happy", "rain": "sad", "snow": "sad", "storm": "sad", "cloudy": "awake", "fog": "awake", "unknown": ""} {
		if got := Mood(cond); got != want {
			t.Errorf("Mood(%q) = %q, want %q", cond, got, want)
		}
	}
}
