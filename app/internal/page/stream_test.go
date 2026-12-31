package page

import (
	"bufio"
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"testing"
	"time"
)

// A comment follows each event, however it arrives, and nothing else.
func TestPaddingFollowsEachEvent(t *testing.T) {
	pad := comment(3)
	if string(pad) != ":   \n\n" {
		t.Fatalf("comment %q", pad)
	}
	for _, c := range []struct {
		kind   string
		writes []string
		want   string
	}{
		{"text/event-stream; charset=utf-8", []string{"data: a\n\n", "data: b", "\n", "\n", "data: c\n", "\ndata: d", ""},
			"data: a\n\n" + string(pad) + "data: b\n\n" + string(pad) + "data: c\n\ndata: d"},
		{"application/json", []string{"{}\n\n"}, "{}\n\n"},
	} {
		for _, status := range []bool{true, false} {
			r := httptest.NewRecorder()
			w := &padded{ResponseWriter: r, pad: pad}
			w.Header().Set("Content-Type", c.kind)
			if status {
				w.WriteHeader(http.StatusOK)
			}
			for _, s := range c.writes {
				if n, err := w.Write([]byte(s)); err != nil || n != len(s) {
					t.Fatalf("wrote %d of %q: %v", n, s, err)
				}
			}
			if err := http.NewResponseController(w).Flush(); err != nil || !r.Flushed {
				t.Errorf("not flushed: %v", err)
			}
			if got := r.Body.String(); got != c.want {
				t.Errorf("%s: %q, want %q", c.kind, got, c.want)
			}
		}
	}
}

// open is one stream the page holds: ended is closed once the server sees it
// go.
type open struct {
	query string
	ended <-chan struct{}
}

// streaming is Android's handler in front of a server whose streams never end
// by themselves.
func streaming(t *testing.T) (h *Handler, start func(name string) open) {
	t.Helper()
	arrived := make(chan open, 1)
	h = handlerOf(t, androidSystem(), func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = io.WriteString(w, "data: first\n\n")
		w.(http.Flusher).Flush()
		ended := make(chan struct{})
		arrived <- open{r.URL.RawQuery, ended}
		<-r.Context().Done()
		close(ended)
	})
	front := httptest.NewServer(h)
	t.Cleanup(front.Close)
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel) // before the servers wait for their requests
	start = func(name string) open {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, front.URL+"/api/stream?runtime=x&"+streamParam+"="+name, nil)
		if err != nil {
			t.Fatal(err)
		}
		req.Host = Host
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { res.Body.Close() })
		lines := bufio.NewReader(res.Body)
		want := []string{"data: first\n", "\n", string(comment(eventPadding)[:eventPadding+2])}
		for _, w := range want {
			if line, err := lines.ReadString('\n'); err != nil || line != w {
				t.Fatalf("read %q: %v", line, err)
			}
		}
		return <-arrived
	}
	return h, start
}

func ends(t *testing.T, o open, what string) {
	t.Helper()
	select {
	case <-o.ended:
	case <-time.After(10 * time.Second):
		t.Fatalf("%s: the stream goes on", what)
	}
}

func goesOn(t *testing.T, o open, what string) {
	t.Helper()
	select {
	case <-o.ended:
		t.Fatalf("%s: the stream ended", what)
	case <-time.After(50 * time.Millisecond):
	}
}

func TestAClosedStreamEnds(t *testing.T) {
	h, start := streaming(t)
	service := &Streams{Handler: h}
	one, two := start("100-1"), start("100-2")
	if one.query != "runtime=x" {
		t.Errorf("the server got %q", one.query)
	}
	service.Close("100-1")
	ends(t, one, "closed")
	goesOn(t, two, "the other one")
	// The web view asks again for a stream the server ended: the newest one is
	// the page's.
	again := start("100-2")
	ends(t, two, "asked again")
	goesOn(t, again, "the newer one")
	// The system ended the page: all of its streams end, and the next page's
	// go on, even one the clock puts before it.
	three := start("100-3")
	h.CloseStreams()
	ends(t, again, "page gone")
	ends(t, three, "page gone")
	refused(t, h, "100-4")
	next := start("50-1")
	service.Page("100") // its late word
	goesOn(t, next, "the next page's")
}

// refused asks for a stream that must have ended before it began.
func refused(t *testing.T, h *Handler, name string) {
	t.Helper()
	ctx, done := h.streams.begin(context.Background(), name)
	defer done()
	if ctx.Err() == nil {
		t.Errorf("%s began", name)
	}
}

// A newer page ends what the one before left, by its word or by a stream of
// its, whichever arrives first.
func TestAReplacedPagesStreamsEnd(t *testing.T) {
	h, start := streaming(t)
	service := &Streams{Handler: h}
	service.Page("100")
	old := start("100-1")
	first := start("200-1")
	ends(t, old, "replaced")
	service.Page("200")
	goesOn(t, first, "the new page's")
	refused(t, h, "100-2")
	// A page with no stream takes the place too.
	service.Page("300")
	ends(t, first, "replaced by a word")
	refused(t, h, "200-2")
}

// The older page's name is handled only after the newer one's: it was never
// heard of, and it ends and bans nothing.
func TestALateOlderPageEndsNothing(t *testing.T) {
	h, start := streaming(t)
	service := &Streams{Handler: h}
	service.Page("200")
	mine := start("200-1")
	service.Page("100")
	refused(t, h, "100-1")
	goesOn(t, mine, "late word of the older page")
	service.Page("200")
	goesOn(t, start("200-2"), "asked after that word")
	// The same when the newer one was heard of only by its stream.
	newer := start("300-1")
	service.Page("250")
	goesOn(t, newer, "late word before the newer page's")
	service.Page("300")
	goesOn(t, newer, "its own word")
}

// Two reloads, whose words and requests arrive in any order: only the last
// page's streams go on.
func TestTwoReloads(t *testing.T) {
	h, start := streaming(t)
	service := &Streams{Handler: h}
	service.Page("100")
	first := start("100-1")
	third := start("300-1")
	ends(t, first, "two pages on")
	service.Page("200")
	refused(t, h, "200-1")
	service.Page("300")
	service.Page("100")
	refused(t, h, "100-2")
	goesOn(t, third, "the last page's")
	goesOn(t, start("300-2"), "the last page's next")
}

// A name that says no time ends and bans nothing.
func TestAnUnknownPageName(t *testing.T) {
	h, start := streaming(t)
	service := &Streams{Handler: h}
	// Heard of alone, it is a page as any other, until one that says its time.
	odd := start("odd-1")
	service.Page("100")
	ends(t, odd, "replaced")
	mine := start("100-1")
	for _, name := range []string{"odd", "", "99999999999999999999", "other"} {
		service.Page(name)
		refused(t, h, name+"-1")
	}
	goesOn(t, mine, "the page's")
	goesOn(t, start("100-2"), "the page's next")
}

// The close may overtake the request it is for.
func TestAStreamClosedBeforeItArrivesEnds(t *testing.T) {
	var s streams
	s.close("early")
	ctx, done := s.begin(context.Background(), "early")
	defer done()
	if ctx.Err() == nil {
		t.Error("it began")
	}
	for i := range remembered + 10 {
		s.close(strconv.Itoa(i))
	}
	first, last := "10", strconv.Itoa(remembered+9)
	if len(s.early) != remembered || s.early[0] != first || s.early[remembered-1] != last {
		t.Errorf("%d names are remembered, %q", len(s.early), s.early)
	}
	// Forgetting a stream that was replaced leaves the newer one known.
	_, oldDone := s.begin(context.Background(), "n")
	_, newDone := s.begin(context.Background(), "n")
	oldDone()
	if len(s.open) != 1 {
		t.Errorf("%d open", len(s.open))
	}
	newDone()
	if len(s.open) != 0 {
		t.Errorf("%d open", len(s.open))
	}
}
