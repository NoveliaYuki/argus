package page

// Server is the bound service (mygo.Bind) exposed on Android so the page can
// read and update the monitor server URL live without restarting the app.
// Desktop macOS does not bind this service.

import (
	"net/url"
	"strings"
)

// Server reads, validates, persists and applies the monitor server URL.
type Server struct {
	Handler *Handler
	Path    string // settings.json inside mygo.PathUserData
	Default string // fallback URL when unset or cleared
	Changed func(string)
}

// Get returns the active monitor server URL, or "" when no valid server is set.
func (s *Server) Get() string {
	u := s.Handler.upstream.Load()
	if u == nil || u.Port() == "0" {
		return ""
	}
	return u.String()
}

// Set validates raw, persists it to Path, switches the handler's upstream live
// (ending active SSE streams), and returns the normalized URL string.
// An empty string resets to Default and removes the saved override.
func (s *Server) Set(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	var (
		target  *url.URL
		persist string
		err     error
	)
	if trimmed == "" {
		target, err = normalizeSetting(s.Default)
	} else {
		target, err = ParseServerURL(trimmed)
		if err == nil {
			persist = target.String()
		}
	}
	if err != nil {
		return "", err
	}
	if s.Path != "" {
		if err := saveMonitorURL(s.Path, persist); err != nil {
			return "", err
		}
	}
	s.Handler.SetURL(target)
	if s.Changed != nil {
		s.Changed(target.String())
	}
	return target.String(), nil
}
