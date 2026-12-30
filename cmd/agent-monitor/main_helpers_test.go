package main

import (
	"bytes"
	"context"
	"log"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"agentmonitor/internal/collector"
	"agentmonitor/internal/config"
	"agentmonitor/internal/model"
	"agentmonitor/internal/source"
)

type emptySource struct{}

func (emptySource) Name() string { return "empty" }
func (emptySource) Read(context.Context, source.Request) (*model.Observation, error) {
	return &model.Observation{At: time.Now(), Bots: map[string]model.BotObservation{}}, nil
}

func logInto(buf *bytes.Buffer) *log.Logger { return log.New(buf, "", 0) }

func TestContainersEnvOnlyForAnAbsoluteInventedRoot(t *testing.T) {
	var buf bytes.Buffer
	t.Setenv("AGENT_MONITOR_CONTAINERS_ROOT", "")
	if containersEnv(logInto(&buf), "") != nil || buf.Len() != 0 {
		t.Fatalf("without the variable this computer is used, silently: %q", buf.String())
	}
	t.Setenv("AGENT_MONITOR_CONTAINERS_ROOT", "relative/dir")
	if containersEnv(logInto(&buf), "") != nil || !strings.Contains(buf.String(), "absolute") {
		t.Fatalf("a relative root must be ignored with a word about it: %q", buf.String())
	}
	buf.Reset()
	root := t.TempDir()
	t.Setenv("AGENT_MONITOR_CONTAINERS_ROOT", root)
	if containersEnv(logInto(&buf), "") == nil || !strings.Contains(buf.String(), root) {
		t.Fatalf("an absolute root must give the invented computer and say so: %q", buf.String())
	}
}

func TestOlderHandlerAnswersJSONAndRefusesABadTime(t *testing.T) {
	coll := collector.New(collector.Options{Source: emptySource{}, Config: &config.Config{Version: 1}, Version: "test", Now: time.Now})
	h := olderHandler(coll)

	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/activity/older?before=yesterday", nil))
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), "before must be a time") {
		t.Fatalf("a bad time: %d %s", rec.Code, rec.Body)
	}

	for _, hostile := range []string{strings.Repeat("9", 5000), "<script>", "../../etc/passwd", "2026-03-03T09:40:00Z\x00"} {
		rec = httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/activity/older?before="+url.QueryEscape(hostile), nil))
		if rec.Code != http.StatusBadRequest || strings.Contains(rec.Body.String(), "<script>") {
			t.Fatalf("a hostile time %.20q: %d %.60s", hostile, rec.Code, rec.Body)
		}
	}

	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/activity/older?before=2026-03-03T09:40:00Z", nil))
	if rec.Code != http.StatusOK || rec.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("a good time: %d %v", rec.Code, rec.Header())
	}
	if !strings.Contains(rec.Body.String(), `"events":[]`) {
		t.Fatalf("an empty record answers an empty list, not null: %s", rec.Body)
	}
}

func TestWeatherMoodIsOffUnlessConfigured(t *testing.T) {
	var buf bytes.Buffer
	t.Setenv("AGENT_MONITOR_WEATHER_ENDPOINT", "http://example.invalid/forecast")
	if weatherMood(&config.Config{}, config.Origin{}, logInto(&buf)) != nil {
		t.Fatal("the weather mood is off by default, whatever the test variable says")
	}
	if buf.Len() != 0 {
		t.Fatalf("a switched-off mood says nothing: %q", buf.String())
	}

	cfg := &config.Config{}
	cfg.Weather.Enabled = true
	dir := t.TempDir()
	origin := config.Origin{Path: filepath.Join(dir, "config.json")}
	if weatherMood(cfg, origin, logInto(&buf)) == nil {
		t.Fatal("an enabled mood must be made")
	}
	if !strings.Contains(buf.String(), "ignoring AGENT_MONITOR_WEATHER_ENDPOINT") {
		t.Fatalf("an endpoint off this computer must be refused aloud: %q", buf.String())
	}

	buf.Reset()
	t.Setenv("AGENT_MONITOR_WEATHER_ENDPOINT", "http://127.0.0.1:9/forecast")
	if weatherMood(cfg, origin, logInto(&buf)) == nil || !strings.Contains(buf.String(), "stand-in weather service") {
		t.Fatalf("a loopback stand-in is used and said so: %q", buf.String())
	}
}

func TestWeatherStatePathSitsBesideTheConfiguration(t *testing.T) {
	if weatherStatePath("") != "" {
		t.Fatal("without a configuration file nothing is kept")
	}
	if got := weatherStatePath(filepath.Join("x", "y", "config.json")); got != filepath.Join("x", "y", "weather-state.json") {
		t.Fatalf("got %q", got)
	}
}

func TestShownWithoutPrefersTheConfiguredName(t *testing.T) {
	if got := shownWithout(config.Bot{ID: "kid", Name: "  Kid\n"}); got != "Kid" {
		t.Fatalf("got %q", got)
	}
	if got := shownWithout(config.Bot{ID: "kid", Name: " "}); got != "kid" {
		t.Fatalf("got %q", got)
	}
}

// Anything but the two words leaves the pages on, and anything but a duration
// leaves the history's own step.
func TestMalformedSwitchesAreNotTaken(t *testing.T) {
	for _, v := range []string{"", "0", "yes", "TRUE", "1 ", "1;true", "../1", strings.Repeat("1", 4096)} {
		t.Setenv(noWebEnv, v)
		if noWebOn(false) {
			t.Errorf("%.20q switched the pages off", v)
		}
	}
	for v, want := range map[string]time.Duration{
		"": 0, "soon": 0, "20": 0, "-5s": 0, "1s;id": 0, "999999999999999999h": 0, "20ms": 20 * time.Millisecond,
	} {
		t.Setenv("AGENT_MONITOR_CONTAINERS_HISTORY_STEP", v)
		if got := containersHistoryStep(); got != want {
			t.Errorf("%q: %v, want %v", v, got, want)
		}
	}
}
