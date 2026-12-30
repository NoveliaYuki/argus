package board

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// muxRouter is the program's server in small: it keeps what was registered.
type muxRouter struct{ mux *http.ServeMux }

func (m muxRouter) Handle(p string, h http.Handler)       { m.mux.Handle(p, h) }
func (m muxRouter) HandleAction(p string, h http.Handler) { m.mux.Handle(p, h) }

func boardServer(t *testing.T, s *Service) http.Handler {
	t.Helper()
	m := muxRouter{http.NewServeMux()}
	s.Register(m)
	return m.mux
}

func call(h http.Handler, method, url, body string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, url, strings.NewReader(body))
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func TestCardEndpoint(t *testing.T) {
	s, _ := toolService(t, "")
	h := boardServer(t, s)

	rec := call(h, "GET", "/api/board/card?project=pond&id=PND-002", "")
	if rec.Code != 200 {
		t.Fatalf("code %d: %s", rec.Code, rec.Body)
	}
	if ct := rec.Header().Get("Content-Type"); !strings.HasPrefix(ct, "application/json") {
		t.Fatalf("content type %q", ct)
	}
	if rec.Header().Get("Cache-Control") != "no-store" {
		t.Fatal("a card answer must not be cached")
	}
	var d Detail
	if err := json.Unmarshal(rec.Body.Bytes(), &d); err != nil || d.Card.ID != "PND-002" {
		t.Fatalf("card answer %v: %s", err, rec.Body)
	}

	for _, c := range []struct {
		url  string
		code int
	}{
		{"/api/board/card?project=pond&id=PND-999", 404},
		{"/api/board/card?project=pond", 400},
		{"/api/board/card?project=../x&id=PND-002", 400},
		{"/api/board/card?project=pond&id=--help", 400},
	} {
		if rec := call(h, "GET", c.url, ""); rec.Code != c.code || !strings.Contains(rec.Body.String(), `"error"`) {
			t.Errorf("%s: code %d (want %d): %s", c.url, rec.Code, c.code, rec.Body)
		}
	}
}

func TestActionEndpoint(t *testing.T) {
	s, _ := toolService(t, "")
	addCard(t, s, "PND-004", "in-progress")
	h := boardServer(t, s)

	rec := call(h, "POST", "/api/board/action", `{"action":"hold","project":"pond","card":"PND-004","reason":"waiting"}`)
	var res Result
	if err := json.Unmarshal(rec.Body.Bytes(), &res); err != nil || rec.Code != 200 || !res.OK || res.Message != "held" {
		t.Fatalf("code %d, %v: %s", rec.Code, err, rec.Body)
	}

	// A refused request keeps its status and says why.
	rec = call(h, "POST", "/api/board/action", `{"action":"hold","project":"pond","card":"PND-002"}`)
	if rec.Code == 200 || strings.TrimSpace(rec.Body.String()) == "" {
		t.Fatalf("a hold without a reason must be refused with a message: %d %s", rec.Code, rec.Body)
	}

	for name, body := range map[string]string{
		"not json":      `hold it`,
		"unknown field": `{"action":"hold","card":"PND-002","reason":"x","shell":"rm -rf /"}`,
	} {
		if rec := call(h, "POST", "/api/board/action", body); rec.Code != 400 {
			t.Errorf("%s: code %d, want 400", name, rec.Code)
		}
	}
}

type brokenBody struct{}

func (brokenBody) Read([]byte) (int, error) { return 0, errors.New("request body too large") }

func TestActionEndpointTooLarge(t *testing.T) {
	s, _ := toolService(t, "")
	req := httptest.NewRequest("POST", "/api/board/action", brokenBody{})
	rec := httptest.NewRecorder()
	s.handleAction(rec, req)
	if rec.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("code %d", rec.Code)
	}
}

func TestWriteJSONFailureIsAnInternalError(t *testing.T) {
	rec := httptest.NewRecorder()
	writeJSON(rec, 200, map[string]any{"bad": make(chan int)})
	if rec.Code != http.StatusInternalServerError {
		t.Fatalf("code %d", rec.Code)
	}
}
