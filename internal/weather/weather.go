// Package weather is the optional weather mood of the logo.
//
// It is off by default. When the configuration switches it on and gives a
// place (label, latitude, longitude, time zone), the collector pokes it on
// its readings, which happen only while a page is open. A poke starts at
// most one request every 15 minutes (a failed one is retried after 1, 2 and 5 minutes, and the last good reading stays in use for 3 hours) to a free
// public weather service, in the background, so a slow service never
// delays a reading. This is the only connection the program ever makes to
// the internet; with the mood off nothing here runs.
package weather

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"sync"
	"time"

	"agentmonitor/internal/config"
	"agentmonitor/internal/model"
	"agentmonitor/internal/redact"
)

// DefaultEndpoint is Open-Meteo's forecast API: free, no key, no account.
const DefaultEndpoint = "https://api.open-meteo.com/v1/forecast"

// Every is the shortest time between two requests.
const Every = 15 * time.Minute

// Timeout bounds one request.
const Timeout = 10 * time.Second

// maxBody bounds the answer that is read.
const maxBody = 64 << 10

// Options configure a Service.
type Options struct {
	Config   config.Weather
	Endpoint string       // "" : DefaultEndpoint (tests point it at a local server)
	Client   *http.Client // nil: a client with Timeout
	Now      func() time.Time
	Log      *log.Logger
	// StatePath is a file in the program's state folder where the last good
	// reading is kept, so a restart starts with it. "" keeps nothing.
	StatePath string
}

// Service keeps the latest weather of one place.
type Service struct {
	opts Options

	mu       sync.Mutex
	last     time.Time // start of the last request (also failed ones)
	inFlight bool
	current  *model.Weather
	requests int

	failures      int  // failed tries in a row
	droppedLogged bool // the fall back to the calm look was logged
}

// retryAfter is the wait before the next try after n failures in a row.
var retryAfter = []time.Duration{time.Minute, 2 * time.Minute, 5 * time.Minute}

// wait is the shortest time from the last request to the next one.
func (s *Service) wait() time.Duration {
	if s.failures > 0 && s.failures <= len(retryAfter) {
		return retryAfter[s.failures-1]
	}
	return Every
}

// New returns a Service, or nil when the mood is off.
func New(o Options) *Service {
	if !o.Config.Enabled {
		return nil
	}
	if o.Endpoint == "" {
		o.Endpoint = DefaultEndpoint
	}
	if o.Client == nil {
		o.Client = &http.Client{Timeout: Timeout}
	}
	if o.Now == nil {
		o.Now = time.Now
	}
	if o.Log == nil {
		o.Log = log.New(io.Discard, "", 0)
	}
	s := &Service{opts: o}
	s.load()
	return s
}

// load takes up a persisted reading when it is still young enough.
func (s *Service) load() {
	if s.opts.StatePath == "" {
		return
	}
	b, err := os.ReadFile(s.opts.StatePath)
	if err != nil {
		return
	}
	var w model.Weather
	if json.Unmarshal(b, &w) != nil {
		return
	}
	now := s.opts.Now()
	if w.At.IsZero() || w.At.After(now.Add(time.Minute)) || now.Sub(w.At) > MaxAge {
		return
	}
	w.Label = redact.Line(s.opts.Config.Label, 40)
	w.Mood = Mood(w.Condition)
	s.current = &w
}

// save keeps a good reading for the next start (best effort).
func (s *Service) save(w *model.Weather) {
	if s.opts.StatePath == "" {
		return
	}
	b, err := json.Marshal(w)
	if err != nil {
		return
	}
	tmp := s.opts.StatePath + ".tmp"
	if os.WriteFile(tmp, b, 0o600) != nil || os.Rename(tmp, s.opts.StatePath) != nil {
		_ = os.Remove(tmp)
	}
}

// Poke starts a request in the background when the last one is at least
// 15 minutes old and none is running. Call it only while a page is open.
func (s *Service) Poke(ctx context.Context) {
	if s == nil {
		return
	}
	s.mu.Lock()
	now := s.opts.Now()
	if s.inFlight || (!s.last.IsZero() && now.Sub(s.last) < s.wait()) {
		s.mu.Unlock()
		return
	}
	s.inFlight = true
	s.last = now
	s.requests++
	s.mu.Unlock()
	go s.fetch(ctx)
}

// MaxAge is how long a good reading counts. Older weather is dropped and
// the logo goes back to its look without weather (busy or calm).
const MaxAge = 3 * time.Hour

// Current returns the latest weather, or nil when none is known yet or the
// last good reading is older than MaxAge.
func (s *Service) Current() *model.Weather {
	if s == nil {
		return nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.current == nil {
		return nil
	}
	if s.opts.Now().Sub(s.current.At) > MaxAge {
		if !s.droppedLogged {
			s.droppedLogged = true
			s.opts.Log.Printf("weather: the last good reading is older than %s; the logo goes back to its calm look", MaxAge)
		}
		return nil
	}
	w := *s.current
	return &w
}

// Requests counts the requests started so far.
func (s *Service) Requests() int {
	if s == nil {
		return 0
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.requests
}

// Wait blocks until no request is running (tests).
func (s *Service) Wait() {
	for {
		s.mu.Lock()
		busy := s.inFlight
		s.mu.Unlock()
		if !busy {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func (s *Service) fetch(ctx context.Context) {
	w, err := s.get(ctx)
	s.mu.Lock()
	defer s.mu.Unlock()
	s.inFlight = false
	if err != nil {
		s.failures++
		s.opts.Log.Printf("weather: %s (the logo keeps the last good reading while it is younger than %s; next try in %s)", redact.Line(err.Error(), 200), MaxAge, s.wait())
		return
	}
	if s.failures > 0 {
		s.opts.Log.Printf("weather: the weather service answers again")
	}
	s.failures = 0
	s.droppedLogged = false
	s.current = w
	s.save(w)
}

// LoopbackEndpoint accepts a stand-in weather service for tests: a plain
// http address on 127.0.0.1 or localhost, without user info, query or
// fragment. It returns the cleaned address.
func LoopbackEndpoint(s string) (string, bool) {
	u, err := url.Parse(s)
	if err != nil || u.Scheme != "http" || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return "", false
	}
	if h := u.Hostname(); h != "127.0.0.1" && h != "localhost" {
		return "", false
	}
	return u.String(), true
}

// URL is the request address for the configured place.
func (s *Service) URL() string {
	c := s.opts.Config
	q := url.Values{}
	q.Set("latitude", strconv.FormatFloat(c.Latitude, 'f', 4, 64))
	q.Set("longitude", strconv.FormatFloat(c.Longitude, 'f', 4, 64))
	q.Set("current", "weather_code,is_day,temperature_2m")
	q.Set("timezone", c.TimeZone)
	return s.opts.Endpoint + "?" + q.Encode()
}

func (s *Service) get(ctx context.Context) (*model.Weather, error) {
	ctx, cancel := context.WithTimeout(ctx, Timeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, s.URL(), nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "agent-monitor")
	resp, err := s.opts.Client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("the weather service answered %s", resp.Status)
	}
	var body struct {
		Current struct {
			WeatherCode *int     `json:"weather_code"`
			IsDay       *int     `json:"is_day"`
			Temperature *float64 `json:"temperature_2m"`
		} `json:"current"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, maxBody)).Decode(&body); err != nil {
		return nil, fmt.Errorf("the weather service sent something unexpected")
	}
	if body.Current.WeatherCode == nil {
		return nil, fmt.Errorf("the weather service sent no current weather")
	}
	cond := Condition(*body.Current.WeatherCode)
	day := body.Current.IsDay == nil || *body.Current.IsDay == 1
	return &model.Weather{
		Label:     redact.Line(s.opts.Config.Label, 40),
		Condition: cond,
		Mood:      Mood(cond),
		Day:       day,
		Temp:      body.Current.Temperature,
		At:        s.opts.Now().UTC(),
	}, nil
}

// Condition turns a WMO weather code into one plain word.
func Condition(code int) string {
	switch {
	case code == 0 || code == 1:
		return "clear"
	case code == 2 || code == 3:
		return "cloudy"
	case code == 45 || code == 48:
		return "fog"
	case code >= 51 && code <= 67, code >= 80 && code <= 82:
		return "rain"
	case code >= 71 && code <= 77, code == 85 || code == 86:
		return "snow"
	case code >= 95 && code <= 99:
		return "storm"
	}
	return "unknown"
}

// Mood is the logo's daytime look for a condition: "happy" when clear or
// mainly clear, "sad" in rain, drizzle, snow or a thunderstorm, "awake"
// (the normal working face with open eyes) when cloudy, overcast or foggy,
// and "" for an unknown code (the logo then looks as without weather).
func Mood(cond string) string {
	switch cond {
	case "clear":
		return "happy"
	case "rain", "snow", "storm":
		return "sad"
	case "cloudy", "fog":
		return "awake"
	}
	return ""
}
