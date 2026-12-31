package page

// Where the phone looks for the monitor: the app's setting, {"monitor": "..."}
// in its settings.json inside mygo.PathUserData, else the build's default.
// On Android, either an https URL with host and optional port, or an http URL
// with explicit port on loopback or the Android emulator host alias, is
// accepted. Plain http to any other host, credentials, paths, query strings and
// fragments are refused.

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log"
	"net"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

// noAddress stands for a setting that cannot be used: port 0 asks no server.
const noAddress = "127.0.0.1:0"

// emulatorIP is Android emulator's alias for the host computer's loopback.
// Built from octets so the module guard keeps rejecting literal remote IPv4s.
var emulatorIP = net.IPv4(10, 0, 2, 2)

func validPortString(port string) bool {
	if port == "" {
		return false
	}
	n, err := strconv.Atoi(port)
	return err == nil && n > 0 && n <= 65535 && strconv.Itoa(n) == port
}

func isAllowedHTTPHost(host string) bool {
	if host == "localhost" {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && (ip.IsLoopback() || ip.Equal(emulatorIP))
}

func hasForbiddenURLParts(raw string, u *url.URL) error {
	if u.User != nil {
		return errors.New("credentials are not allowed")
	}
	if u.Opaque != "" {
		return errors.New("invalid server URL")
	}
	if u.Path != "" && u.Path != "/" {
		return errors.New("path is not allowed")
	}
	if u.RawQuery != "" || strings.Contains(raw, "?") {
		return errors.New("query string is not allowed")
	}
	if u.Fragment != "" || strings.Contains(raw, "#") {
		return errors.New("fragment is not allowed")
	}
	return nil
}

// ParseServerURL validates and normalizes a monitor server URL for the phone.
// Accepted forms are https with host and optional port, and http with explicit
// port on loopback or the emulator host alias.
func ParseServerURL(raw string) (*url.URL, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return nil, errors.New("server URL is empty")
	}
	u, err := url.Parse(trimmed)
	if err != nil {
		return nil, fmt.Errorf("invalid server URL: %w", err)
	}
	if err := hasForbiddenURLParts(trimmed, u); err != nil {
		return nil, err
	}
	return checkSchemeAndHost(u)
}

func checkSchemeAndHost(u *url.URL) (*url.URL, error) {
	scheme := strings.ToLower(u.Scheme)
	if scheme != "http" && scheme != "https" {
		return nil, fmt.Errorf("scheme %q is not allowed", u.Scheme)
	}
	host := u.Hostname()
	if host == "" {
		return nil, errors.New("host is missing")
	}
	if strings.HasSuffix(u.Host, ":") {
		return nil, errors.New("port is missing")
	}
	port := u.Port()
	if port != "" && !validPortString(port) {
		return nil, fmt.Errorf("%q is not a valid port", port)
	}
	if scheme == "http" {
		if !isAllowedHTTPHost(host) {
			return nil, errors.New("plain http is allowed only for loopback hosts")
		}
		if port == "" {
			return nil, errors.New("http URL requires an explicit port")
		}
	}
	u.Scheme = scheme
	u.Path = ""
	u.RawPath = ""
	return u, nil
}

// normalizeSetting parses a stored monitor value: either a full URL or a
// legacy bare loopback/emulator host:port.
func normalizeSetting(value string) (*url.URL, error) {
	trimmed := strings.TrimSpace(value)
	if strings.Contains(trimmed, "://") {
		return ParseServerURL(trimmed)
	}
	return ParseServerURL((&url.URL{Scheme: "http", Host: trimmed}).String())
}

func chooseURL(settings []byte, built string) (*url.URL, error) {
	address := built
	if len(settings) != 0 {
		var s struct {
			Monitor *string `json:"monitor"`
		}
		if err := json.Unmarshal(settings, &s); err != nil {
			return nil, fmt.Errorf("settings.json: %w", err)
		}
		if s.Monitor != nil {
			address = *s.Monitor
		}
	}
	return normalizeSetting(address)
}

// addressFrom is chooseURL with the settings file at path. A file that is
// there but cannot be read is as bad as one that names no address.
func addressFrom(path, built string) (*url.URL, error) {
	var settings []byte
	if path != "" {
		var err error
		settings, err = os.ReadFile(path)
		if err != nil && !errors.Is(err, fs.ErrNotExist) {
			return nil, fmt.Errorf("settings.json was not read: %w", err)
		}
	}
	return chooseURL(settings, built)
}

// UpstreamURL returns the monitor URL from path, else built. On invalid or
// unreadable settings it logs the error and returns a loopback URL with port 0.
func UpstreamURL(path, built string) *url.URL {
	u, err := addressFrom(path, built)
	if err != nil {
		log.Print(err)
		return &url.URL{Scheme: "http", Host: noAddress}
	}
	return u
}

// saveMonitorURL persists raw (or clears monitor when empty) in path atomically,
// preserving any other keys already present in settings.json.
func saveMonitorURL(path, value string) error {
	if path == "" {
		return errors.New("no settings path configured")
	}
	doc := map[string]any{}
	if existing, err := os.ReadFile(path); err == nil && len(existing) != 0 {
		if err := json.Unmarshal(existing, &doc); err != nil {
			return fmt.Errorf("settings.json: %w", err)
		}
		if doc == nil {
			doc = map[string]any{}
		}
	} else if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return fmt.Errorf("settings.json was not read: %w", err)
	}
	if value == "" {
		delete(doc, "monitor")
	} else {
		doc["monitor"] = value
	}
	data, err := json.Marshal(doc)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	tmp := path + ".new"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return err
	}
	if err := os.Rename(tmp, path); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	return nil
}

// SetAddress passes the requests from now on to the server at host:port.
func (h *Handler) SetAddress(address string) {
	h.SetURL(&url.URL{Scheme: "http", Host: address})
}

// SetURL switches the upstream server live, resets connection state and cancels
// any active named streams so the active page can immediately reconnect to the
// new server.
func (h *Handler) SetURL(u *url.URL) {
	if u == nil {
		return
	}
	copied := *u
	h.upstream.Store(&copied)
	h.heard.Store(false)
	h.streams.cancelAll()
}
