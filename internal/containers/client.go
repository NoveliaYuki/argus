package containers

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// client speaks the runtime's HTTP API (the Docker Engine API, which
// Docker Desktop, OrbStack, Colima and Podman all offer) over a unix socket.
// Paths carry no API version, so the runtime uses its own.
type client struct {
	socket string
	http   *http.Client
}

const (
	dialTimeout   = 2 * time.Second
	headerTimeout = 15 * time.Second
	maxJSONBody   = 8 << 20
)

func newClient(socket string) *client {
	tr := &http.Transport{
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			d := net.Dialer{Timeout: dialTimeout}
			return d.DialContext(ctx, "unix", socket)
		},
		// No client timeout: log streams follow for as long as they are
		// watched. Each call has its own context instead.
		ResponseHeaderTimeout: headerTimeout,
		MaxIdleConns:          4,
		IdleConnTimeout:       30 * time.Second,
		DisableCompression:    true,
		Proxy:                 nil,
	}
	return &client{socket: socket, http: &http.Client{Transport: tr}}
}

func (c *client) close() {
	if tr, ok := c.http.Transport.(*http.Transport); ok {
		tr.CloseIdleConnections()
	}
}

// apiError is an answer of the runtime that is not a success.
type apiError struct {
	Code    int
	Message string
}

func (e *apiError) Error() string {
	if e.Message != "" {
		return e.Message
	}
	return fmt.Sprintf("the runtime answered %d", e.Code)
}

func (c *client) do(ctx context.Context, method, path string, q url.Values) (*http.Response, error) {
	u := "http://localhost" + path
	if len(q) > 0 {
		u += "?" + q.Encode()
	}
	req, err := http.NewRequestWithContext(ctx, method, u, nil)
	if err != nil {
		return nil, err
	}
	return c.http.Do(req)
}

// readError turns a failed answer into an apiError (the runtime sends
// {"message": "..."}).
func readError(resp *http.Response) error {
	defer resp.Body.Close()
	var body struct {
		Message string `json:"message"`
	}
	data, _ := io.ReadAll(io.LimitReader(resp.Body, 64<<10))
	if json.Unmarshal(data, &body) != nil || body.Message == "" {
		body.Message = strings.TrimSpace(string(data))
	}
	return &apiError{Code: resp.StatusCode, Message: body.Message}
}

func (c *client) getJSON(ctx context.Context, path string, q url.Values, v any) error {
	resp, err := c.do(ctx, http.MethodGet, path, q)
	if err != nil {
		return err
	}
	if resp.StatusCode != http.StatusOK {
		return readError(resp)
	}
	defer resp.Body.Close()
	return json.NewDecoder(io.LimitReader(resp.Body, maxJSONBody)).Decode(v)
}

// ping checks that a runtime answers on the socket.
func (c *client) ping(ctx context.Context) error {
	resp, err := c.do(ctx, http.MethodGet, "/_ping", nil)
	if err != nil {
		return err
	}
	if resp.StatusCode != http.StatusOK {
		return readError(resp)
	}
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096)) // read to reuse the connection
	resp.Body.Close()
	return nil
}

// apiPort is one entry of a container's port list.
type apiPort struct {
	IP          string `json:"IP"`
	PrivatePort int    `json:"PrivatePort"`
	PublicPort  int    `json:"PublicPort"`
	Type        string `json:"Type"`
}

// apiContainer is one entry of GET /containers/json. Only the fields used.
type apiContainer struct {
	ID      string            `json:"Id"`
	Names   []string          `json:"Names"`
	Image   string            `json:"Image"`
	ImageID string            `json:"ImageID"`
	State   string            `json:"State"`
	Status  string            `json:"Status"`
	Created int64             `json:"Created"`
	Ports   []apiPort         `json:"Ports"`
	Labels  map[string]string `json:"Labels"`
}

func (c *client) list(ctx context.Context) ([]apiContainer, error) {
	var out []apiContainer
	err := c.getJSON(ctx, "/containers/json", url.Values{"all": {"1"}}, &out)
	return out, err
}

// apiInspect is the part of GET /containers/{id}/json that is used.
type apiInspect struct {
	ID           string `json:"Id"`
	RestartCount int    `json:"RestartCount"`
	State        struct {
		Status     string `json:"Status"`
		StartedAt  string `json:"StartedAt"`
		FinishedAt string `json:"FinishedAt"`
		ExitCode   int    `json:"ExitCode"`
		OOMKilled  bool   `json:"OOMKilled"`
		Health     *struct {
			Status string `json:"Status"`
		} `json:"Health"`
	} `json:"State"`
	Config struct {
		Tty bool `json:"Tty"`
	} `json:"Config"`
}

func (c *client) inspect(ctx context.Context, id string) (apiInspect, error) {
	var out apiInspect
	err := c.getJSON(ctx, "/containers/"+url.PathEscape(id)+"/json", nil, &out)
	return out, err
}

// Verbs the page may ask for.
var verbs = map[string]bool{"start": true, "stop": true, "restart": true}

// errNotFound is returned when the runtime does not know the container.
var errNotFound = errors.New("that container no longer exists")

// act starts, stops or restarts a container. "Already started" and
// "already stopped" (304) count as success.
func (c *client) act(ctx context.Context, id, verb string) error {
	if !verbs[verb] {
		return fmt.Errorf("unknown action %q", verb)
	}
	var q url.Values
	if verb != "start" {
		q = url.Values{"t": {"10"}} // seconds of grace before the runtime kills it
	}
	resp, err := c.do(ctx, http.MethodPost, "/containers/"+url.PathEscape(id)+"/"+verb, q)
	if err != nil {
		return err
	}
	switch resp.StatusCode {
	case http.StatusNoContent, http.StatusNotModified, http.StatusOK:
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096)) // read to reuse the connection
		resp.Body.Close()
		return nil
	case http.StatusNotFound:
		resp.Body.Close()
		return errNotFound
	}
	return readError(resp)
}

// logs opens the container's log stream: the last tail lines, then new
// lines as they come (follow), with timestamps.
func (c *client) logs(ctx context.Context, id string, tail int) (io.ReadCloser, error) {
	q := url.Values{
		"stdout":     {"1"},
		"stderr":     {"1"},
		"follow":     {"1"},
		"timestamps": {"1"},
		"tail":       {fmt.Sprint(tail)},
	}
	resp, err := c.do(ctx, http.MethodGet, "/containers/"+url.PathEscape(id)+"/logs", q)
	if err != nil {
		return nil, err
	}
	if resp.StatusCode == http.StatusNotFound {
		resp.Body.Close()
		return nil, errNotFound
	}
	if resp.StatusCode != http.StatusOK {
		return nil, readError(resp)
	}
	return resp.Body, nil
}

// logsAll opens the container's whole log, both streams with timestamps,
// that ends where the log ends (no following).
func (c *client) logsAll(ctx context.Context, id string) (io.ReadCloser, error) {
	q := url.Values{"stdout": {"1"}, "stderr": {"1"}, "timestamps": {"1"}, "tail": {"all"}}
	resp, err := c.do(ctx, http.MethodGet, "/containers/"+url.PathEscape(id)+"/logs", q)
	if err != nil {
		return nil, err
	}
	if resp.StatusCode == http.StatusNotFound {
		resp.Body.Close()
		return nil, errNotFound
	}
	if resp.StatusCode != http.StatusOK {
		return nil, readError(resp)
	}
	return resp.Body, nil
}

// imageBuilt asks when an image was built (GET /images/{id}/json, "Created").
func (c *client) imageBuilt(ctx context.Context, id string) (time.Time, error) {
	var out struct {
		Created string `json:"Created"`
	}
	if err := c.getJSON(ctx, "/images/"+url.PathEscape(id)+"/json", nil, &out); err != nil {
		return time.Time{}, err
	}
	t, err := time.Parse(time.RFC3339Nano, out.Created)
	if err != nil || t.Year() < 2 {
		return time.Time{}, errors.New("the image has no build time")
	}
	return t.UTC(), nil
}
