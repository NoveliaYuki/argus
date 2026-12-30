package usagesys

import (
	"context"
	"encoding/json"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"

	"agentmonitor/internal/runlimit"
)

const (
	statusWithPass = `{"vault":{"passes":[{"pass":"P-1","role":"deploy","expires_in_s":600}]},
	 "notifications":[{"ts":"2026-12-20T08:00:00Z","kind":"status","text":"from status"}]}`
	autoWithNote = `{"schema":1,"notifications":[{"ts":"2026-12-20T09:00:00Z","kind":"auto","text":"from auto"}],
	 "deaths_7d":[{"job":"J-1","cause_class":"env","ended_at":"2026-12-20T09:00:00Z"}]}`
)

// A command that fails leaves what it gave before, says why, and the view is as
// old as that.
func TestAFailedReadingKeepsTheLastAnswer(t *testing.T) {
	for name, c := range map[string]struct{ fails, stays []string }{
		"status":      {[]string{"status"}, []string{"P-1", "from auto", "J-1"}},
		"auto status": {[]string{"auto-status"}, []string{"P-1", "from auto", "J-1"}},
		"both":        {[]string{"status", "auto-status"}, []string{"P-1", "from auto", "J-1"}},
	} {
		t.Run(name, func(t *testing.T) {
			r := newRig(t, map[string]string{"status.json": statusWithPass, "auto-status.json": autoWithNote})
			good := r.SystemSources(context.Background())
			for _, f := range c.fails {
				r.remove(f + ".json")
				r.put(f+".err", "the ledger is locked\n")
			}
			r.wait(10 * time.Second)
			v := r.SystemSources(context.Background())
			wantIn(t, asJSON(t, v), c.stays...)
			if v.GeneratedAt != good.GeneratedAt || !strings.Contains(v.Error, "the ledger is locked") {
				t.Errorf("generated_at %s (was %s), error %q", v.GeneratedAt, good.GeneratedAt, v.Error)
			}
			// It stays through the next failure too, and goes with the next good answer.
			r.wait(10 * time.Second)
			wantIn(t, asJSON(t, r.SystemSources(context.Background())), c.stays...)
			r.put("status.json", `{}`)
			r.put("auto-status.json", `{"schema":1}`)
			r.wait(10 * time.Second)
			after := r.SystemSources(context.Background())
			if s := asJSON(t, after); strings.Contains(s, "P-1") || strings.Contains(s, "J-1") || after.Error != "" || after.GeneratedAt == good.GeneratedAt {
				t.Errorf("after a good reading: %s", s)
			}
		})
	}
}

// An asys that never answered `auto status` shows what status says, as before.
func TestAnAsysWithoutAutoStatusIsNotAFailedReading(t *testing.T) {
	r := newRig(t, map[string]string{"status.json": statusWithPass})
	first := r.SystemSources(context.Background())
	r.wait(10 * time.Second)
	v := r.SystemSources(context.Background())
	wantIn(t, asJSON(t, v), "from status", "P-1")
	if v.Error != "" || v.Errors["automation"] == "" || v.GeneratedAt == first.GeneratedAt {
		t.Errorf("%s", asJSON(t, v))
	}
}

// knownPage is a page's service with a system that has been read once.
func knownPage(t *testing.T) (*systemPage, SystemView) {
	t.Helper()
	p := newSystemPage(t, map[string]string{"status.json": statusWithPass, "auto-status.json": autoWithNote,
		"report-failures.json": report933})
	v := p.get()
	wantIn(t, asJSON(t, v), "from auto", "P-1")
	return p, v
}

// get is what GET /api/v3/system answers, given within ten seconds.
func (p *systemPage) get() SystemView {
	p.t.Helper()
	got := make(chan SystemView, 1)
	go func() { got <- p.shownSystem(context.Background()) }()
	select {
	case v := <-got:
		return v
	case <-time.After(10 * time.Second):
		p.t.Error("the answer waited")
		return SystemView{}
	}
}

// idle waits for the readings that are going.
func (p *systemPage) idle() {
	p.SystemSources(context.Background())
	p.Failures()
}

// served is what GET /api/v3/system sends: get with the server's clock.
func (p *systemPage) served() SystemView {
	p.t.Helper()
	w := httptest.NewRecorder()
	p.handleSystem(w, httptest.NewRequest("GET", "/api/v3/system", nil))
	var v SystemView
	if err := json.Unmarshal(w.Body.Bytes(), &v); err != nil {
		p.t.Fatal(err)
	}
	return v
}

// The ages of the deaths and of the requests count from the time of the answer,
// whatever the age of the reading.
func TestTheAnswerSaysItsOwnTime(t *testing.T) {
	const status = `{"vault":{"pending":[{"request":"V-1","since":"2026-12-20T09:50:00Z"}]}}`
	for name, fails := range map[string]string{"status fails for an hour": "status", "auto status fails": "auto-status",
		"a known answer after a gap, then a newer reading that says the same": ""} {
		t.Run(name, func(t *testing.T) {
			p := newSystemPage(t, map[string]string{"status.json": status, "report-failures.json": report933})
			first := p.served()
			if fails != "" {
				p.remove(fails + ".json")
				p.put(fails+".err", "the ledger is locked\n")
			}
			p.wait(time.Hour)
			known := p.served() // the first reading still, read again behind it
			p.idle()
			p.wait(time.Second)
			next := p.served()
			p.idle()
			for _, v := range []SystemView{known, next} {
				if v.Now == first.Now || len(v.Vault.Pending) != 1 {
					t.Errorf("now %s, %d requests", v.Now, len(v.Vault.Pending))
				}
			}
			if known.Now != "2026-12-20T11:00:00Z" || known.GeneratedAt != first.GeneratedAt || next.Now != "2026-12-20T11:00:01Z" {
				t.Errorf("known: now %s, reading of %s; next: now %s", known.Now, known.GeneratedAt, next.Now)
			}
			if old := next.GeneratedAt == first.GeneratedAt; old != (fails != "") {
				t.Errorf("the next reading is of %s", next.GeneratedAt)
			}
		})
	}
}

// The daily check's ages count from the time of its answer too.
func TestTheChecksSayTheirAnswersTime(t *testing.T) {
	r := newRig(t, map[string]string{})
	w := httptest.NewRecorder()
	r.handleChecks(w, httptest.NewRequest("GET", "/api/v3/reports/checks", nil))
	wantIn(t, w.Body.String(), `"now":"2026-12-20T10:00:00Z"`)
}

const autoChanged = `{"schema":1,"notifications":[{"ts":"2026-12-20T09:30:00Z","kind":"auto","text":"changed since"}]}`

func TestASlowSourceDoesNotHoldAKnownAnswer(t *testing.T) {
	p, first := knownPage(t)
	p.put("status.gate", "")
	p.put("report-failures.gate", "")
	p.put("auto-status.json", autoChanged)
	p.wait(10 * time.Second)
	v := p.get()
	wantIn(t, asJSON(t, v), "from auto", "P-1")
	if v.GeneratedAt != first.GeneratedAt {
		t.Errorf("generated_at %s for a reading of %s", v.GeneratedAt, first.GeneratedAt)
	}
	p.remove("status.gate")
	p.remove("report-failures.gate")
	p.signals(1)
	v = p.get()
	wantIn(t, asJSON(t, v), "changed since")
	if v.GeneratedAt == first.GeneratedAt {
		t.Error("the new reading keeps the old time")
	}
}

func TestTwoReadersOfAnOldAnswerCauseOneReading(t *testing.T) {
	p, _ := knownPage(t)
	p.put("status.gate", "")
	p.put("auto-status.json", autoChanged)
	p.wait(10 * time.Second)
	p.get()
	p.get()
	p.remove("status.gate")
	p.signals(1) // one reading, told once
	p.idle()
	if n := p.ran("status --json"); n != 2 {
		t.Errorf("status ran %d times, want the first reading and one more", n)
	}
}

func TestAChangedSourceReachesTheNextAnswer(t *testing.T) {
	p, _ := knownPage(t)
	p.put("auto-status.json", autoChanged)
	p.InvalidateSystem() // a watched file changed, inside the TTL
	runlimit.Hurry()
	wantIn(t, asJSON(t, p.get()), "from auto")
	p.signals(1)
	wantIn(t, asJSON(t, p.get()), "changed since")
}

func TestAReadingThatSaysTheSameIsNotTold(t *testing.T) {
	p := newSystemPage(t, map[string]string{"auto-status.json": autoWithNote, "report-failures.json": report933})
	p.get()
	p.wait(10 * time.Second)
	p.get()
	p.idle()
	p.signals(0)
	if n := p.ran("status --json"); n != 2 {
		t.Errorf("status ran %d times: the second reading did not happen", n)
	}
}

func TestAFailedReadingBehindAKnownAnswerIsSaid(t *testing.T) {
	p, first := knownPage(t)
	p.remove("status.json")
	p.put("status.err", "the ledger is locked\n")
	p.wait(10 * time.Second)
	if v := p.get(); v.Error != "" {
		t.Errorf("said before it was read: %q", v.Error)
	}
	p.signals(1)
	v := p.get()
	wantIn(t, asJSON(t, v), "from auto", "P-1", "the ledger is locked")
	if v.GeneratedAt != first.GeneratedAt {
		t.Errorf("generated_at %s for a reading of %s", v.GeneratedAt, first.GeneratedAt)
	}
}

// A reading is as old as its end: one that takes longer than the TTL leads to no
// second reading by itself, and a field that moves at every reading to one
// reading for each ask of a page, not to a loop.
func TestASlowMovingReadingMakesNoLoop(t *testing.T) {
	dir := t.TempDir()
	bin := filepath.Join(dir, "asys")
	script := "#!/bin/sh\necho \"$*\" >> '" + dir + `/args.log'
case "$*" in
"status --json") sleep 1.5; echo "{\"unavailable\":{\"probe\":\"run $$\"}}" ;;
"auto status --json") echo '{"schema":1}' ;;
*) exit 3 ;;
esac
`
	if err := os.WriteFile(bin, []byte(script), 0o700); err != nil {
		t.Fatal(err)
	}
	told := make(chan struct{}, 8)
	s := New(Options{Bin: bin, Timeout: 10 * time.Second, TTL: time.Second, Changed: func() { told <- struct{}{} }})
	r := &rig{Service: s, t: t, dir: dir}
	ask := func() {
		runlimit.Hurry()
		s.shownSystem(context.Background())
	}
	ask()
	for poll := 1; poll <= 2; poll++ {
		time.Sleep(1100 * time.Millisecond)
		ask()
		select {
		case <-told:
		case <-time.After(10 * time.Second):
			t.Fatal("the pages were not told of the moved field")
		}
		ask() // what the page does when it is told
		s.SystemSources(context.Background())
		if n := r.ran("status --json"); n != poll+1 || len(told) != 0 {
			t.Fatalf("after %d polls status ran %d times, %d events wait", poll, n, len(told))
		}
	}
}

// Closing ends the readings that go on behind no answer: their commands are
// gone when it returns, and no other starts.
func TestNoCommandOutlivesClose(t *testing.T) {
	dir := t.TempDir()
	bin := filepath.Join(dir, "asys")
	// exec: the command is the process that sleeps.
	script := "#!/bin/sh\necho $$ >> '" + dir + "/pids'\nexec sleep 60\n"
	if err := os.WriteFile(bin, []byte(script), 0o700); err != nil {
		t.Fatal(err)
	}
	s := New(Options{Bin: bin, Timeout: time.Minute})
	warm := make(chan struct{})
	go func() {
		s.Warm()
		close(warm)
	}()
	pids := func() []string {
		b, _ := os.ReadFile(filepath.Join(dir, "pids"))
		return strings.Fields(string(b))
	}
	for end := time.Now().Add(10 * time.Second); len(pids()) < 2; time.Sleep(10 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatal("the first reading did not start")
		}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := s.Close(ctx); err != nil {
		t.Fatal(err)
	}
	started := pids()
	for _, id := range started {
		n, _ := strconv.Atoi(id)
		if p, err := os.FindProcess(n); err == nil && p.Signal(syscall.Signal(0)) == nil {
			t.Errorf("command %s is still there", id)
		}
	}
	select {
	case <-warm:
	case <-time.After(5 * time.Second):
		t.Error("the first reading did not end")
	}
	s.InvalidateSystem()
	runlimit.Hurry()
	s.SystemSources(context.Background())
	if n := len(pids()); n != len(started) {
		t.Errorf("%d commands started after Close", n-len(started))
	}
	if err := New(Options{}).Close(ctx); err != nil {
		t.Error(err)
	}
}

// The titles are an object also where the status does not answer or nothing is
// connected.
func TestTitlesAreAlwaysAnObject(t *testing.T) {
	ctx := context.Background()
	unanswered := newRig(t, map[string]string{}).SystemSources(ctx)
	for name, v := range map[string]SystemView{"off": New(Options{}).System(ctx), "status fails": unanswered} {
		if s := asJSON(t, v); !strings.Contains(s, `"titles":{}`) {
			t.Errorf("%s: %s", name, s)
		}
	}
}

// The page counts ages and time left from when it gets them.
func TestAKnownAnswerHasTheAgesOfNow(t *testing.T) {
	p := newSystemPage(t, map[string]string{"status.json": statusWithPass, "report-failures.json": report933,
		"auto-status.json": `{"schema":1,"cadences":[{"name":"minute","last_run":"2026-12-20T09:59:00Z"}]}`})
	first := p.get()
	p.put("status.gate", "")
	p.wait(150 * time.Second)
	v := p.get()
	c, pass := v.Cadences[0], v.Vault.Passes[0]
	if *c.AgeS != *first.Cadences[0].AgeS+150 || !c.Stale || pass.ExpiresIn != 450 || v.GeneratedAt != first.GeneratedAt {
		t.Errorf("age %d stale %v, %d s left, of %s", *c.AgeS, c.Stale, pass.ExpiresIn, v.GeneratedAt)
	}
	if first.Vault.Passes[0].ExpiresIn != 600 || first.Cadences[0].Stale {
		t.Errorf("the kept reading was changed: %s", asJSON(t, first))
	}
	p.remove("status.gate")
	p.idle()
}

func TestAPassRenewedIsAChange(t *testing.T) {
	at := t0
	view := func(at time.Time, left int64) SystemView {
		return SystemView{Vault: Vault{Passes: []VaultPass{{Pass: "P-1", ExpiresIn: left}}}, vaultAt: at}
	}
	if differs(view(at, 600), view(at.Add(100*time.Second), 500)) {
		t.Error("time passing is no change")
	}
	if !differs(view(at, 600), view(at.Add(100*time.Second), 900)) {
		t.Error("a renewed pass is a change")
	}
}

// A feed read a while ago is taken as it is; one the page would call stale is
// waited for.
func TestOnlyAnOldFeedIsWaitedFor(t *testing.T) {
	for _, c := range []struct {
		held  string
		waits bool
	}{{"3", false}, {"null", false}, {"3600", true}} {
		var waited bool
		s := New(Options{Feed: func(ctx context.Context) map[string]json.RawMessage {
			age := c.held
			if ctx.Err() == nil {
				waited, age = true, "0"
			}
			return map[string]json.RawMessage{"fresh_s": json.RawMessage(age)}
		}})
		s.heldFeed(context.Background())
		if waited != c.waits {
			t.Errorf("held for %s s: waited %v", c.held, waited)
		}
	}
}

// The reading made at start serves the first page, which then waits for nothing.
func TestTheFirstReadingIsMadeAtStart(t *testing.T) {
	p := newSystemPage(t, map[string]string{"auto-status.json": autoWithNote, "report-failures.json": report933})
	p.Warm()
	p.put("status.gate", "")
	p.put("report-failures.gate", "")
	wantIn(t, asJSON(t, p.get()), "from auto", `"total":933`)
	p.Warm() // read already
	if n := p.ran("status --json"); n != 1 {
		t.Errorf("status ran %d times", n)
	}
	New(Options{Demo: true}).Warm()
	New(Options{}).Warm()
}

// A watched file's change is read before the pages hear of it, so that one
// question finds it, while somebody follows the view and only then.
func TestAFollowedViewIsReadBeforeAFileChangeIsTold(t *testing.T) {
	p, _ := knownPage(t)
	p.put("auto-status.json", autoChanged)
	runlimit.Hurry()
	p.SystemFileChanged(time.Now())
	wantIn(t, asJSON(t, p.get()), "changed since")
	p.idle()
	p.signals(0)

	ran := p.ran("status --json")
	p.wait(2 * followedFor)
	p.SystemFileChanged(time.Now())
	if n := p.ran("status --json"); n != ran {
		t.Errorf("nobody follows the view, and status ran %d more times", n-ran)
	}
}

func TestASlowReadingDoesNotHoldAFileChangeBack(t *testing.T) {
	p, _ := knownPage(t)
	p.put("status.gate", "")
	p.put("auto-status.json", autoChanged)
	p.slow.Store(true) // the wait's bound has passed
	runlimit.Hurry()
	told := make(chan struct{})
	go func() {
		p.SystemFileChanged(time.Now())
		close(told)
	}()
	select {
	case <-told:
	case <-time.After(10 * time.Second):
		t.Error("the change waited for the reading")
	}
	wantIn(t, asJSON(t, p.get()), "from auto") // what the page is given meanwhile
	p.remove("status.gate")
	p.signals(1) // and it is told when the reading is there
	wantIn(t, asJSON(t, p.get()), "changed since")
	p.idle()
}
