package weather

import (
	"context"
	"strings"
	"testing"
)

// An answer longer than what is read is refused, not cut and believed.
func TestAHugeAnswerIsRefused(t *testing.T) {
	body, status := `{"padding":"`+strings.Repeat("a", maxBody)+`","current":{"weather_code":0,"is_day":1}}`, 200
	srv, _ := fakeService(t, &body, &status)
	s := New(Options{Config: place, Endpoint: srv.URL})
	s.Poke(context.Background())
	s.Wait()
	if s.Current() != nil || s.Requests() != 1 {
		t.Errorf("weather from an answer of %d bytes: %+v", len(body), s.Current())
	}
}
