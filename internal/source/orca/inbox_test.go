package orca

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"
)

// A change of the mail database reads only the newest few messages,
// merged into the ones known; when none of them was known, more may have
// come at once, and the newest InboxLimit are read right after.
func TestMailChangesReadTheNewestFew(t *testing.T) {
	dir := fakeData(t)
	p := newPoller(t, dir, true)
	mail := func(i int, at time.Time) map[string]any {
		return map[string]any{"id": fmt.Sprintf("msg-new-%02d", i), "from_handle": "bot:Lumen", "to_handle": "bot:Tide",
			"subject": fmt.Sprintf("TASK: invented task %d", i), "body": "Verdict: APPROVE", "type": "question",
			"created_at": at.Format(time.RFC3339)}
	}
	var sent []map[string]any // newest first, as orca answers
	send := func(n int) {
		for i := 0; i < n; i++ {
			sent = append([]map[string]any{mail(len(sent), p.now)}, sent...)
		}
		p.f.set(func(f *fakeRunner) {
			f.answers["orchestration inbox --json --full --limit 60"] = inboxAnswer(t, sent...)
		})
		touch(t, dir, "orchestration.db-wal", p.now)
	}
	p.run(2 * time.Second)

	// One new mail: the newest ten are read, nothing more.
	send(1)
	n := len(p.f.Calls())
	p.run(time.Second)
	if got := strings.Join(p.f.Calls()[n:], " | "); got != "orchestration inbox --json --full --limit 10" {
		t.Errorf("one new mail ran %q", got)
	}
	// Twelve at once: none of the newest ten was known, so the newest 60
	// are read right after, at the next look.
	send(12)
	n = len(p.f.Calls())
	p.run(time.Second)
	if got := strings.Join(p.f.Calls()[n:], " | "); got != "orchestration inbox --json --full --limit 10 | orchestration inbox --json --full --limit 60" {
		t.Errorf("twelve new mails ran %q", got)
	}
	// Every mail is kept, with its verdict but without its body, also when
	// it is no longer among the newest ten.
	obs := read(t, p.s, p.cfg, p.now)
	got := mailByID(obs)
	for i := 0; i < 13; i++ {
		m, ok := got[fmt.Sprintf("msg-new-%02d", i)]
		if !ok || m.From != "lumen" || m.To != "tide" || m.Verdict == "" {
			t.Errorf("mail %d = %+v (found %v)", i, m, ok)
		}
	}
	for _, m := range p.s.inbox.Messages {
		if m.Body != "" {
			t.Fatalf("a mail body was kept: %q", m.ID)
		}
	}
}

// A failed status is retried before anything else: the reading after the
// back-off reads the status, not a mail that came meanwhile (which would
// fail again on the old error and only double the back-off).
func TestAFailedStatusIsRetriedFirst(t *testing.T) {
	dir := fakeData(t)
	p := newPoller(t, dir, true)
	p.run(2 * time.Second)
	readOnce := func() ([]string, error) {
		n := len(p.f.Calls())
		_, err := p.s.Read(context.Background(), sourceRequest(p, p.now, false))
		return p.f.Calls()[n:], err
	}
	p.f.set(func(f *fakeRunner) { f.fail["worktree ps"] = errors.New("exit status 1") })
	p.now = p.now.Add(time.Second)
	touch(t, dir, "agent-session-domain.db-wal", p.now)
	isDue(p.s, p.now)
	if _, err := readOnce(); err == nil {
		t.Fatal("the failing status did not fail the reading")
	}
	// A mail comes while the status still fails.
	p.now = p.now.Add(2 * time.Second)
	touch(t, dir, "orchestration.db-wal", p.now)
	isDue(p.s, p.now)
	ran, err := readOnce()
	if err == nil || len(ran) != 1 || !strings.HasPrefix(ran[0], "worktree ps") {
		t.Fatalf("the retry ran %q (%v), want the status first", ran, err)
	}
	// The status is back: it is read, then the mail.
	p.f.set(func(f *fakeRunner) { delete(f.fail, "worktree ps") })
	p.now = p.now.Add(2 * time.Second)
	if ran, err := readOnce(); err != nil || len(ran) != 1 || !strings.HasPrefix(ran[0], "worktree ps") {
		t.Fatalf("after the status came back: ran %q (%v)", ran, err)
	}
	if ran, err := readOnce(); err != nil || len(ran) != 1 || !strings.HasPrefix(ran[0], "orchestration inbox --json --full --limit 10") {
		t.Fatalf("the mail after the status: ran %q (%v)", ran, err)
	}
}
