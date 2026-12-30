package stacks

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"strings"
	"sync"
	"time"

	"agentmonitor/internal/redact"
)

// op is one running (or just finished) operation: a bounded buffer of
// output lines that streams to the page.
type op struct {
	id, stack, kind string
	cancel          context.CancelFunc
	secrets         []string

	mu       sync.Mutex
	lines    []string
	base     int // the number of lines dropped from the front
	done     bool
	ok       bool
	text     string
	canceled bool
	notify   chan struct{} // closed and replaced on every change
}

func (o *op) changed() {
	close(o.notify)
	o.notify = make(chan struct{})
}

func (o *op) markCanceled() {
	o.mu.Lock()
	o.canceled = true
	o.mu.Unlock()
}

func (o *op) wasCanceled() bool {
	o.mu.Lock()
	defer o.mu.Unlock()
	return o.canceled
}

func (o *op) resultText() string {
	o.mu.Lock()
	defer o.mu.Unlock()
	return o.text
}

// clean hides secrets and shortens the line.
func (o *op) clean(line string) string {
	for _, sec := range o.secrets {
		line = strings.ReplaceAll(line, sec, "[hidden]")
	}
	line = redact.String(line)
	if len(line) > maxLineBytes {
		line = line[:maxLineBytes] + "…"
	}
	return strings.ToValidUTF8(line, "?")
}

// say adds a line of our own.
func (o *op) say(line string) {
	line = o.clean(line)
	o.mu.Lock()
	defer o.mu.Unlock()
	o.lines = append(o.lines, line)
	if over := len(o.lines) - maxOpLines; over > 0 {
		o.lines = append([]string(nil), o.lines[over:]...)
		o.base += over
	}
	o.changed()
}

func (o *op) finish(ok bool, text string) {
	text = o.clean(text)
	o.mu.Lock()
	defer o.mu.Unlock()
	o.done, o.ok, o.text = true, ok, text
	o.changed()
}

// splitLines splits on \n and \r (build tools redraw progress with \r).
func splitLines(data []byte, atEOF bool) (int, []byte, error) {
	if i := bytes.IndexAny(data, "\r\n"); i >= 0 {
		return i + 1, data[:i], nil
	}
	if atEOF && len(data) > 0 {
		return len(data), data, nil
	}
	return 0, nil, nil
}

// run runs a program with fixed arguments, never through a shell, and
// streams what it prints.
func (o *op) run(ctx context.Context, program, dir string, args ...string) error {
	path, err := exec.LookPath(program)
	if err != nil {
		return fmt.Errorf("%s is not installed (or not on the PATH of this program).", program)
	}
	o.say("$ " + program + " " + strings.Join(args, " "))
	cmd := exec.CommandContext(ctx, path, args...)
	cmd.Dir = dir
	cmd.Env = append(os.Environ(), "GIT_TERMINAL_PROMPT=0", "GIT_ALLOW_PROTOCOL=https", "NO_COLOR=1", "COMPOSE_ANSI=never", "BUILDKIT_PROGRESS=plain")
	cmd.Stdin = nil
	pr, pw := io.Pipe()
	cmd.Stdout, cmd.Stderr = pw, pw
	cmd.WaitDelay = 5 * time.Second
	if err := cmd.Start(); err != nil {
		return fmt.Errorf("cannot start %s: %v", program, err)
	}
	done := make(chan struct{})
	go func() {
		defer close(done)
		sc := bufio.NewScanner(pr)
		sc.Buffer(make([]byte, 0, 64<<10), 1<<20)
		sc.Split(splitLines)
		for sc.Scan() {
			if t := strings.TrimRight(sc.Text(), " \t"); t != "" {
				o.say(t)
			}
		}
		_, _ = io.Copy(io.Discard, pr) // what follows a line too long to scan
	}()
	werr := cmd.Wait()
	_ = pw.Close() // a pipe in memory: closing cannot fail
	<-done
	if werr != nil {
		var ee *exec.ExitError
		if errors.As(werr, &ee) {
			return fmt.Errorf("%s stopped with exit code %d.", program, ee.ExitCode())
		}
		return werr
	}
	return nil
}

// handleStream streams an operation's output as Server-Sent Events: the
// lines so far, then new ones, then "done".
func (s *Service) handleStream(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("op")
	s.mu.Lock()
	o := s.ops[id]
	s.mu.Unlock()
	if o == nil || !opIDRe.MatchString(id) {
		errJSON(w, http.StatusNotFound, "That operation is not known (any more).")
		return
	}
	h := w.Header()
	h.Set("Content-Type", "text/event-stream; charset=utf-8")
	h.Set("Cache-Control", "no-store")
	h.Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)
	rc := http.NewResponseController(w)
	send := func(event string, v any) bool {
		b, _ := json.Marshal(v)
		_ = rc.SetWriteDeadline(time.Now().Add(10 * time.Second))
		if _, err := fmt.Fprintf(w, "event: %s\ndata: %s\n\n", event, b); err != nil {
			return false
		}
		return rc.Flush() == nil
	}
	if _, err := io.WriteString(w, "retry: 600000\n\n"); err != nil {
		return
	}
	cursor := 0
	keep := time.NewTicker(20 * time.Second)
	defer keep.Stop()
	beat := func() bool {
		_, err := io.WriteString(w, ": keep-alive\n\n")
		return err == nil && rc.Flush() == nil
	}
	for {
		now := o.since(cursor)
		cursor = now.next
		if len(now.lines) > 0 && !send("output", map[string]any{"lines": now.lines}) {
			return
		}
		if now.done {
			send("done", map[string]any{"ok": now.ok, "text": now.text, "canceled": now.canceled, "stack": o.stack, "kind": o.kind})
			return
		}
		if !await(r.Context(), now.changed, keep.C, beat) {
			return
		}
	}
}

// opNow is what a stream has not sent yet and how the operation stands.
type opNow struct {
	lines              []string
	next               int // the cursor after lines
	done, ok, canceled bool
	text               string
	changed            <-chan struct{} // closed at the next change
}

// since returns the lines from cursor on (or from the oldest that is kept).
func (o *op) since(cursor int) opNow {
	o.mu.Lock()
	defer o.mu.Unlock()
	cursor = max(cursor, o.base)
	return opNow{
		lines: append([]string(nil), o.lines[cursor-o.base:]...),
		next:  o.base + len(o.lines),
		done:  o.done, ok: o.ok, canceled: o.canceled, text: o.text,
		changed: o.notify,
	}
}

// await waits for the next change, sending a sign of life when it is due.
// false: the page is gone.
func await(ctx context.Context, changed <-chan struct{}, keep <-chan time.Time, beat func() bool) bool {
	select {
	case <-ctx.Done():
		return false
	case <-changed:
		// Let a burst of lines gather into one frame.
		select {
		case <-time.After(80 * time.Millisecond):
		case <-ctx.Done():
			return false
		}
	case <-keep:
		return beat()
	}
	return true
}
