package containers

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"testing"
)

// readLogFile fetches the whole-log download and returns the answer.
func readLogFile(t *testing.T, h *harness, id, query string) (*http.Response, string) {
	t.Helper()
	resp, err := http.Get(h.url("/api/containers/" + id + "/log.txt" + query))
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	return resp, string(b)
}

func TestLogFileWholeLog(t *testing.T) {
	h := newHarness(t, true)
	h.svc.current(context.Background(), "")
	var tail []string
	for i := 0; i < 30000; i++ {
		tail = append(tail, fmt.Sprintf("line %05d of a long log", i))
	}
	n := len(tail)
	tail = append(tail, "token=ghp_"+strings.Repeat("Ab1", 12)+" loaded")
	h.f.mu.Lock()
	h.f.logTail = tail
	h.f.mu.Unlock()
	resp, body := readLogFile(t, h, strings.Repeat("a1", 6), "?name=web%20front/end")
	cd := resp.Header.Get("Content-Disposition")
	if resp.StatusCode != 200 || !strings.HasPrefix(cd, `attachment; filename="web_front_end-`) || !strings.HasSuffix(cd, `.log"`) {
		t.Fatalf("answer: %d %v", resp.StatusCode, resp.Header)
	}
	lines := strings.Split(strings.TrimRight(body, "\n"), "\n")
	if len(lines) != len(tail) {
		t.Fatalf("got %d lines, want %d", len(lines), len(tail))
	}
	for i := 0; i < n; i++ {
		if !strings.HasSuffix(lines[i], "  "+tail[i]) {
			t.Fatalf("line %d = %q", i, lines[i])
		}
	}
	if strings.Contains(body, "Ab1Ab1") || !strings.Contains(lines[n], "[redacted]") {
		t.Errorf("secret not redacted: %q", lines[n])
	}
}

func TestLogFileStoppedAndErrors(t *testing.T) {
	h := newHarness(t, true)
	v := h.svc.current(context.Background(), "")
	found := false
	for _, c := range v.Containers {
		if c.State == "stopped" {
			found = true
			resp, body := readLogFile(t, h, c.ID, "")
			if resp.StatusCode != 200 || !strings.Contains(body, "server listening on :80") {
				t.Errorf("stopped: %d %q", resp.StatusCode, body)
			}
			break
		}
	}
	if !found {
		t.Error("the fake has no stopped container")
	}
	if resp, _ := readLogFile(t, h, strings.Repeat("e5", 6), ""); resp.StatusCode != http.StatusNotFound {
		t.Errorf("unknown container: %d", resp.StatusCode)
	}
	h.f.mu.Lock()
	h.f.logFail = true
	h.f.mu.Unlock()
	if resp, body := readLogFile(t, h, strings.Repeat("a1", 6), ""); resp.StatusCode != http.StatusBadGateway || !strings.Contains(body, "broken") {
		t.Errorf("runtime error: %d %q", resp.StatusCode, body)
	}
}

// The page names the file in ?name=: whatever it holds, the header names one
// plain file of at most 80 characters before the time.
func TestLogFileNameIsAlwaysPlain(t *testing.T) {
	h := newHarness(t, true)
	h.svc.current(context.Background(), "")
	id := strings.Repeat("a1", 6)
	plain := regexp.MustCompile(`^attachment; filename="[A-Za-z0-9_-][A-Za-z0-9._-]{0,79}-\d{8}-\d{6}\.log"$`)
	for _, name := range []string{
		"", "...", "../../../etc/passwd", ".bashrc", "-rf",
		"a\"; filename=\"b.sh", "a\r\nSet-Cookie: x=1", "nul\x00byte", "名前", "%2e%2e%2f",
		strings.Repeat("a", 5000),
	} {
		resp, _ := readLogFile(t, h, id, "?name="+url.QueryEscape(name))
		cd := resp.Header.Get("Content-Disposition")
		if resp.StatusCode != 200 || !plain.MatchString(cd) || resp.Header.Get("Set-Cookie") != "" {
			t.Errorf("name %.40q: %d %q", name, resp.StatusCode, cd)
		}
	}
}
