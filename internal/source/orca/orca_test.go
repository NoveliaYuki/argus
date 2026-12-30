package orca

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"agentmonitor/internal/config"
	"agentmonitor/internal/model"
	"agentmonitor/internal/source"
)

// All test data is invented: bot names, ids, sessions and text. The JSON
// files in testdata/ have the shape of real orca output (see
// docs/DATA-SOURCES.md) with nothing from a real setup.

// base is the time of the recorded outputs.
var base = time.Date(2026, 3, 2, 10, 0, 0, 0, time.UTC)

// fakeRunner answers allowed commands from testdata and records every call.
type fakeRunner struct {
	mu      sync.Mutex
	calls   []string
	answers map[string][]byte
	fail    map[string]error         // by command prefix ("worktree ps")
	block   bool                     // wait for the context instead of answering
	gate    map[string]chan struct{} // by command prefix: answer only once it is closed
}

func newFake(t testing.TB) *fakeRunner {
	t.Helper()
	f := &fakeRunner{answers: map[string][]byte{}, fail: map[string]error{}}
	for key, file := range map[string]string{
		"worktree ps --json --since 2d":                                     "worktree-ps.json",
		"orchestration inbox --json --full --limit 60":                      "inbox.json",
		"automations list --json":                                           "automations-list.json",
		"automations runs --id 22222222-2222-4222-8222-000000000001 --json": "automations-runs.json",
		"bot chats --bot Tide --json":                                       "bot-chats-tide.json",
		"bot chats --bot Lumen-Builder --json":                              "bot-chats-lumen-builder.json",
		"bot list --json":                                                   "bot-list.json",
	} {
		data, err := os.ReadFile(filepath.Join("testdata", file))
		if err != nil {
			t.Fatal(err)
		}
		f.answers[key] = data
	}
	return f
}

func (f *fakeRunner) Run(ctx context.Context, program string, args []string) ([]byte, error) {
	key := strings.Join(args, " ")
	f.mu.Lock()
	f.calls = append(f.calls, key)
	block := f.block
	gate, failErr := f.held(key)
	ans, ok := f.recorded(key, args)
	f.mu.Unlock()
	if err := waitOut(ctx, block, gate); err != nil {
		return nil, err
	}
	if failErr != nil {
		return nil, failErr
	}
	if !ok {
		if len(args) == 5 && args[0] == "bot" && args[1] == "chats" {
			return []byte(`{"ok":true,"result":{"bot":"` + args[3] + `","chats":[]}}`), nil
		}
		return nil, fmt.Errorf("no recorded answer for %q", key)
	}
	return ans, nil
}

// held reports what the test holds a command back with, or fails it with. The
// caller has the lock.
func (f *fakeRunner) held(key string) (gate chan struct{}, failErr error) {
	for prefix, g := range f.gate {
		if strings.HasPrefix(key, prefix) {
			gate = g
		}
	}
	for prefix, err := range f.fail {
		if strings.HasPrefix(key, prefix) {
			failErr = err
		}
	}
	return gate, failErr
}

// recorded is the answer to a command, when there is one. The caller has the
// lock.
func (f *fakeRunner) recorded(key string, args []string) ([]byte, bool) {
	ans, ok := f.answers[key]
	if !ok && len(args) == 5 && args[0] == "worktree" && args[1] == "ps" {
		// A narrow window answers like the recorded full one unless the
		// test recorded something else for it.
		if a, has := f.answers["worktree ps --json --since narrow"]; has {
			ans, ok = a, true
		} else {
			ans, ok = f.answers["worktree ps --json --since 2d"]
		}
	}
	if !ok && len(args) == 6 && args[0] == "orchestration" && args[1] == "inbox" {
		// A smaller limit answers the newest of the recorded 60.
		if a, has := f.answers["orchestration inbox --json --full --limit 60"]; has {
			ans, ok = limitInbox(a, args[5]), true
		}
	}
	return ans, ok
}

// waitOut blocks a command until it is given up, or until its gate opens.
func waitOut(ctx context.Context, block bool, gate chan struct{}) error {
	if block {
		<-ctx.Done()
		return ctx.Err()
	}
	if gate != nil {
		select {
		case <-gate:
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	return nil
}

// limitInbox cuts a recorded inbox answer (newest first) to its newest n
// messages; an answer that is no inbox stays as it is.
func limitInbox(answer []byte, n string) []byte {
	limit, err := strconv.Atoi(n)
	var env map[string]any
	if err != nil || json.Unmarshal(answer, &env) != nil {
		return answer
	}
	res, _ := env["result"].(map[string]any)
	msgs, _ := res["messages"].([]any)
	if res == nil || len(msgs) <= limit {
		return answer
	}
	res["messages"] = msgs[:limit]
	res["count"] = limit
	out, err := json.Marshal(env)
	if err != nil {
		return answer
	}
	return out
}

func (f *fakeRunner) Calls() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string(nil), f.calls...)
}

func (f *fakeRunner) count(prefix string) int {
	n := 0
	for _, c := range f.Calls() {
		if strings.HasPrefix(c, prefix) {
			n++
		}
	}
	return n
}

func (f *fakeRunner) set(fn func(f *fakeRunner)) {
	f.mu.Lock()
	defer f.mu.Unlock()
	fn(f)
}

// testSetup makes a configuration with invented bots and their folders.
func testSetup(t testing.TB) *config.Config {
	t.Helper()
	dir := t.TempDir()
	cfg := &config.Config{
		Version: 1,
		Source:  config.Source{Kind: config.SourceOrca, BotsDir: dir, OrcaCommand: "orca"},
		Bots: []config.Bot{
			{ID: "conductor", Name: "Conductor", Role: "coordinator"},
			{ID: "lumen", Name: "Lumen", Parent: "conductor", Team: "lumen"},
			{ID: "lumen-builder", Name: "Lumen-Builder", Parent: "lumen", Team: "lumen"},
			// Configured under another display name: matched through bot.json.
			{ID: "lumen-reviewer", Name: "Reviewer of Lumen", Parent: "lumen", Team: "lumen"},
			{ID: "tide", Name: "Tide", Parent: "conductor", Folder: "tide-folder"},
			{ID: "ghost", Name: "Ghost", Parent: "conductor"},
		},
	}
	for folder, js := range map[string]string{
		"conductor":      `{"id":"11111111-1111-4111-8111-000000000001","name":"Conductor","agent":"example-agent","members":[]}`,
		"lumen":          `{"id":"11111111-1111-4111-8111-000000000002","name":"Lumen","agent":"example-agent","members":[]}`,
		"lumen-builder":  `{"id":"11111111-1111-4111-8111-000000000003","name":"Lumen-Builder","agent":"example-agent","members":[]}`,
		"lumen-reviewer": `{"id":"11111111-1111-4111-8111-000000000004","name":"Lumen-Reviewer","agent":"example-agent","members":[]}`,
		"tide-folder":    `{"id":"11111111-1111-4111-8111-000000000005","name":"Tide","agent":"example-agent","members":[]}`,
	} {
		if err := os.MkdirAll(filepath.Join(dir, folder), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, folder, "bot.json"), []byte(js), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	return cfg
}

func read(t *testing.T, s *Source, cfg *config.Config, now time.Time) *model.Observation {
	t.Helper()
	obs, err := s.Read(context.Background(), source.Request{Now: now, Config: cfg})
	if err != nil {
		t.Fatalf("Read: %v", err)
	}
	return obs
}

func mailByID(obs *model.Observation) map[string]model.Mail {
	m := map[string]model.Mail{}
	for _, x := range obs.Mails {
		m[x.ID] = x
	}
	return m
}

func TestRegistered(t *testing.T) {
	found := false
	for _, k := range source.Kinds() {
		found = found || k == config.SourceOrca
	}
	if !found {
		t.Fatal("orca source is not registered")
	}
	cfg := &config.Config{Version: 1, Source: config.Source{OrcaCommand: "/no/such/orca"}}
	s, err := source.Open(cfg)
	if err != nil || s.Name() != "orca" {
		t.Fatalf("Open: %v %v", s, err)
	}
}

func TestAllowed(t *testing.T) {
	ok := [][]string{
		argsWorktreePS(Since),
		argsInbox(InboxLimit),
		argsBotChats("Lumen-Builder"),
		argsBotChats("Bot With Space"),
		argsBotList(),
		argsAutomationsList(),
		argsAutomationRuns("22222222-2222-4222-8222-000000000001"),
	}
	for _, a := range ok {
		if err := Allowed(a); err != nil {
			t.Errorf("Allowed(%q) = %v", a, err)
		}
	}
	bad := [][]string{
		nil,
		{},
		{"worktree", "ps"},
		{"worktree", "ps", "--json"},
		{"worktree", "ps", "--json", "--since", "--all"},
		{"worktree", "ps", "--json", "--since", "1d", "--environment", "remote"},
		{"worktree", "rm", "--worktree", "x", "--json"},
		{"orchestration", "send", "--to", "bot:Lumen", "--json"},
		{"orchestration", "reply", "--id", "msg_1", "--body", "x"},
		{"orchestration", "inbox", "--json", "--full", "--limit", "0"},
		{"orchestration", "inbox", "--json", "--full", "--limit", "99999"},
		{"orchestration", "inbox", "--json", "--full", "--limit", "+5"},
		{"orchestration", "inbox", "--json", "--limit", "10"},
		{"orchestration", "inbox", "--json", "--full", "--limit", "10", "--pairing-code", "orca://pair?x"},
		{"bot", "reply", "--json"},
		{"bot", "chats", "--bot", "--all", "--json"},
		{"bot", "chats", "--bot", "-x", "--json"},
		{"bot", "chats", "--bot", "Lumen", "--all", "--json"},
		{"bot", "chats", "--bot", "Lumen;rm -rf x", "--json"},
		{"bot", "chats", "--bot", "Lumen", "--json", "--environment", "x"},
		{"automations", "run", "--id", "abc", "--json"},
		{"automations", "remove", "--id", "abc", "--json"},
		{"automations", "runs", "--id", "--cursor", "--json"},
		{"automations", "runs", "--id", "abc", "--json", "--limit", "5"},
		{"automations", "list"},
		{"search", "secret", "--json"},
		{"agent", "read", "--json"},
		{"terminal", "send", "--text", "x"},
	}
	for _, a := range bad {
		if err := Allowed(a); err == nil {
			t.Errorf("Allowed(%q) accepted a command that must be refused", a)
		}
	}
}

func TestRunRefusesBeforeStarting(t *testing.T) {
	f := newFake(t)
	s := newSource("orca", f)
	for _, a := range [][]string{
		{"orchestration", "send", "--to", "bot:Lumen", "--subject", "x"},
		{"automations", "run", "--id", "abc", "--json"},
		{"bot", "chats", "--bot", "Lumen", "--all", "--json"},
	} {
		if _, err := s.run(context.Background(), a); err == nil || !strings.Contains(err.Error(), "refused") {
			t.Errorf("run(%q) = %v, want a refusal", a, err)
		}
	}
	if n := len(f.Calls()); n != 0 {
		t.Fatalf("a refused command reached the runner %d times", n)
	}
}

func checkKnownBots(t *testing.T, obs *model.Observation) {
	t.Helper()
	// Known bots.
	for _, id := range []string{"conductor", "lumen", "lumen-builder", "lumen-reviewer", "tide"} {
		if !obs.Bots[id].Known {
			t.Errorf("%s should be known", id)
		}
	}
	if obs.Bots["ghost"].Known {
		t.Error("ghost is not an Orca bot and must be unknown")
	}
}

func checkLumenSession(t *testing.T, obs *model.Observation) model.Session {
	t.Helper()
	lumen := obs.Bots["lumen"]
	// Lumen works: tool activity, live subagent, helper worker workspace.
	if len(lumen.Sessions) != 2 {
		t.Fatalf("lumen sessions = %d", len(lumen.Sessions))
	}
	var cur model.Session
	for _, ss := range lumen.Sessions {
		if ss.ID == "ses-lumen-1" {
			cur = ss
		}
	}
	if !cur.Running || cur.Activity != "Bash: go test ./..." || !cur.Started.Equal(base.Add(-time.Minute)) || !cur.Updated.Equal(base.Add(-10*time.Second)) {
		t.Errorf("lumen session = %+v", cur)
	}
	return cur
}

func checkLumenHelpers(t *testing.T, lumen model.BotObservation, cur model.Session) {
	t.Helper()
	running := map[string]bool{}
	for _, h := range cur.Helpers {
		running[h.Description] = h.Running
	}
	if !running["Review the draft"] || running["Old helper"] || !running["Build worker"] {
		t.Errorf("lumen helpers = %+v", cur.Helpers)
	}
	for _, ss := range lumen.Sessions {
		for _, h := range ss.Helpers {
			if h.Description == "Unverifiable helper" && h.Running {
				t.Error("a subagent Orca cannot verify must not count as running")
			}
		}
	}
}

func checkWorkerAndReviewer(t *testing.T, obs *model.Observation) {
	t.Helper()
	// The stale worker still claims to run; the collector decides staleness.
	w := obs.Bots["lumen-builder"]
	if len(w.Sessions) != 1 || !w.Sessions[0].Running || !w.Sessions[0].Updated.Equal(base.Add(-2*time.Hour)) {
		t.Errorf("worker = %+v", w.Sessions)
	}

	// The reviewer: a pane helper and a child agent, matched via bot.json.
	sent := obs.Bots["lumen-reviewer"]
	if len(sent.Sessions) != 1 || sent.Sessions[0].Running {
		t.Fatalf("reviewer sessions = %+v", sent.Sessions)
	}
	names := map[string]bool{}
	for _, h := range sent.Sessions[0].Helpers {
		names[h.Description] = h.Running
	}
	if !names["Pane helper"] || !names["Child checker"] {
		t.Errorf("reviewer helpers = %+v", sent.Sessions[0].Helpers)
	}
}

func checkMappedMail(t *testing.T, obs *model.Observation) {
	t.Helper()
	// Mail: resolved by session id, by bot:<Name> and by the payload name;
	// replies threaded; verdicts found; the owner's own mail left out.
	m := mailByID(obs)
	want := map[string]model.Mail{
		"msg_000000000001": {From: "conductor", To: "lumen", Type: "question"},
		"msg_000000000002": {From: "tide", To: "conductor", Type: "question"},
		"msg_000000000003": {From: "lumen", To: "lumen-reviewer", Type: "question"},
		"msg_000000000004": {From: "lumen-reviewer", To: "lumen", Type: "status", ReplyTo: "msg_000000000003", Verdict: model.VerdictApprove},
		"msg_000000000005": {From: "lumen", To: "conductor", Type: "status", ReplyTo: "msg_000000000001"},
		"msg_000000000006": {From: "lumen-builder", To: "lumen", Type: "status", ReplyTo: "msg_00000000dead"},
		"msg_000000000009": {From: "lumen-reviewer", To: "lumen", Type: "status", ReplyTo: "msg_00000000beef", Verdict: model.VerdictSendBack},
	}
	for id, w := range want {
		got, ok := m[id]
		if !ok {
			t.Errorf("mail %s missing", id)
			continue
		}
		if got.From != w.From || got.To != w.To || got.Type != w.Type || got.ReplyTo != w.ReplyTo || got.Verdict != w.Verdict {
			t.Errorf("mail %s = %+v, want %+v", id, got, w)
		}
	}
	if !m["msg_000000000001"].Time.Equal(base.Add(-10*time.Minute)) || m["msg_000000000001"].Subject != "TASK: tidy the notes" {
		t.Errorf("mail 1 = %+v", m["msg_000000000001"])
	}
	if _, ok := m["msg_000000000008"]; ok {
		t.Error("mail from the owner's own session must be left out")
	}
	// Mail between sessions that only the chats name: the first reading
	// reads every bot's chats, so it is resolved at once (and left out
	// while they are not known, see TestChatsResolveOlderSessions).
	if got := m["msg_000000000007"]; got.From != "lumen-builder" || got.To != "tide" {
		t.Errorf("mail 7 = %+v, want from lumen-builder to tide", got)
	}
}

func checkNothingPrivate(t *testing.T, obs *model.Observation) {
	t.Helper()
	// Nothing of the owner's own workspace and no mail body leaves the source.
	raw, _ := json.Marshal(obs)
	for _, bad := range []string{"OWNER-PRIVATE", "BODY-TEXT", "INVENTED"} {
		if strings.Contains(string(raw), bad) {
			t.Errorf("observation contains %q", bad)
		}
	}
}

func checkMappedJobs(t *testing.T, obs *model.Observation) {
	t.Helper()
	// Jobs, matched through the id in bot.json; plain-words-ready schedules.
	lj := obs.Bots["lumen"].Jobs
	if len(lj) != 1 || lj[0].Name != "Morning sweep" || lj[0].Schedule != "30 12 * * *" || !lj[0].Enabled ||
		lj[0].LastResult != "skipped (nothing to do)" || !lj[0].LastRun.Equal(base.Add(-21*time.Hour-30*time.Minute)) ||
		!lj[0].NextRun.Equal(base.Add(150*time.Minute)) {
		t.Errorf("lumen jobs = %+v", lj)
	}
	tj := obs.Bots["tide"].Jobs
	if len(tj) != 1 || tj[0].Schedule != "15 9 * * 1,3,5" || tj[0].Enabled || !tj[0].LastRun.IsZero() || tj[0].LastResult != "" {
		t.Errorf("tide jobs = %+v", tj)
	}
	for _, id := range []string{"conductor", "lumen-builder", "lumen-reviewer", "ghost"} {
		if len(obs.Bots[id].Jobs) != 0 {
			t.Errorf("%s has jobs %+v", id, obs.Bots[id].Jobs)
		}
	}
}

func TestReadMapsOrcaData(t *testing.T) {
	cfg := testSetup(t)
	f := newFake(t)
	s := newSource("orca", f)
	obs := read(t, s, cfg, base)

	checkKnownBots(t, obs)
	cur := checkLumenSession(t, obs)
	checkLumenHelpers(t, obs.Bots["lumen"], cur)
	checkWorkerAndReviewer(t, obs)
	checkMappedMail(t, obs)
	checkNothingPrivate(t, obs)
	checkMappedJobs(t, obs)

	// Last activity: the conductor's last session or mail.
	if got := obs.Bots["conductor"].LastActive; !got.Equal(base.Add(-10 * time.Minute)) {
		t.Errorf("conductor last active = %v", got)
	}
	// Tide's last activity is its mail (the chats come later).
	if got := obs.Bots["tide"].LastActive; !got.Equal(base.Add(-5 * time.Minute)) {
		t.Errorf("tide last active = %v", got)
	}
	if f.count("bot list") != 0 {
		t.Error("bot list ran although worktree ps lists the bots")
	}
}

func TestChatsResolveOlderSessions(t *testing.T) {
	// The first reading asks every bot Orca knows for its chats, side by
	// side. Tide's fail at first: the mail between sessions that only its
	// chats name is left out until they answer, which they are asked again
	// for soon (unreadRetry), not after the usual back-off.
	cfg := testSetup(t)
	f := newFake(t)
	f.fail["bot chats --bot Tide "] = errors.New("exit status 1")
	s := newSource("orca", f)
	obs := read(t, s, cfg, base)
	for _, name := range []string{"Conductor", "Lumen", "Lumen-Builder", "Lumen-Reviewer", "Tide"} {
		if n := f.count("bot chats --bot " + name + " "); n != 1 {
			t.Errorf("chats of %s ran %d times in the first reading", name, n)
		}
	}
	if f.count("bot chats --bot Ghost") != 0 {
		t.Error("chats ran for a bot Orca does not know")
	}
	if _, ok := mailByID(obs)["msg_000000000007"]; ok {
		t.Error("mail between unknown sessions must wait until the sessions are known")
	}
	if !obs.Bots["tide"].LastActivePending || obs.Bots["conductor"].LastActivePending {
		t.Errorf("pending: tide %v (its chats failed), conductor %v (read)", obs.Bots["tide"].LastActivePending, obs.Bots["conductor"].LastActivePending)
	}
	f.set(func(f *fakeRunner) { delete(f.fail, "bot chats --bot Tide ") })
	read(t, s, cfg, base.Add(unreadRetry-time.Second))
	if n := f.count("bot chats --bot Tide "); n != 1 {
		t.Errorf("Tide's failed chats were asked again after %v, before the wait of %v", unreadRetry-time.Second, unreadRetry)
	}
	obs = read(t, s, cfg, base.Add(unreadRetry))
	m := mailByID(obs)
	if got := m["msg_000000000007"]; got.From != "lumen-builder" || got.To != "tide" {
		t.Errorf("mail 7 after chats = %+v", got)
	}
	if got := obs.Bots["tide"].LastSaid; got != "Asked about the branch." {
		t.Errorf("tide last said = %q", got)
	}
	if obs.Bots["tide"].LastActivePending {
		t.Error("tide still pending after its chats answered")
	}
	// Every configured Orca bot was asked once (Tide twice); never the
	// unknown one.
	for name, want := range map[string]int{"Conductor": 1, "Lumen": 1, "Lumen-Builder": 1, "Lumen-Reviewer": 1, "Tide": 2} {
		if n := f.count("bot chats --bot " + name + " "); n != want {
			t.Errorf("chats of %s ran %d times, want %d", name, n, want)
		}
	}
}

func TestCadence(t *testing.T) {
	cfg := testSetup(t)
	f := newFake(t)
	s := newSource("orca", f)
	now := base
	for i := 0; i < 40; i++ { // two minutes at one reading every three seconds
		read(t, s, cfg, now)
		now = now.Add(3 * time.Second)
	}
	if n := f.count("worktree ps"); n != 40 {
		t.Errorf("worktree ps ran %d times", n)
	}
	if n := f.count("orchestration inbox"); n != 40 {
		t.Errorf("inbox ran %d times", n)
	}
	if n := f.count("automations list"); n != 1 {
		t.Errorf("automations list ran %d times in under two minutes", n)
	}
	if n := f.count("automations runs"); n != 1 {
		t.Errorf("automations runs ran %d times for an unchanged job", n)
	}
	read(t, s, cfg, now.Add(time.Minute))
	if n := f.count("automations list"); n != 2 {
		t.Errorf("automations list after two minutes: %d", n)
	}
	if n := f.count("automations runs"); n != 1 {
		t.Errorf("automations runs ran again although the job did not run: %d", n)
	}
}

func TestEssentialFailureKeepsNothingButReports(t *testing.T) {
	cfg := testSetup(t)
	f := newFake(t)
	s := newSource("orca", f)
	f.set(func(f *fakeRunner) { f.fail["worktree ps"] = errors.New("exit status 1") })
	_, err := s.Read(context.Background(), source.Request{Now: base, Config: cfg})
	if err == nil || !strings.Contains(err.Error(), "worktree ps") {
		t.Fatalf("Read = %v", err)
	}
	// Nothing is kept: with the failure gone, the next reading takes the
	// status again.
	before := f.count("worktree ps")
	f.set(func(f *fakeRunner) {
		delete(f.fail, "worktree ps")
		f.answers["orchestration inbox --json --full --limit 60"] = []byte(`{"ok":false,"error":{"message":"runtime not reachable"}}`)
	})
	if _, err := s.Read(context.Background(), source.Request{Now: base, Config: cfg}); err == nil || !strings.Contains(err.Error(), "runtime not reachable") {
		t.Fatalf("Read with ok=false = %v", err)
	}
	if f.count("worktree ps") != before+1 {
		t.Error("the failed status was not read again")
	}
	f.set(func(f *fakeRunner) {
		f.answers["orchestration inbox --json --full --limit 60"] = []byte(`this is not json`)
	})
	if _, err := s.Read(context.Background(), source.Request{Now: base, Config: cfg}); err == nil || !strings.Contains(err.Error(), "unexpected output") {
		t.Fatalf("Read with bad output = %v", err)
	}
}

func TestSecondaryFailureKeepsLastGood(t *testing.T) {
	cfg := testSetup(t)
	f := newFake(t)
	s := newSource("orca", f)
	obs := read(t, s, cfg, base)
	if len(obs.Bots["lumen"].Jobs) != 1 {
		t.Fatal("no jobs at first")
	}
	f.set(func(f *fakeRunner) { f.fail["automations list"] = errors.New("exit status 2") })
	now := base.Add(3 * time.Minute)
	obs = read(t, s, cfg, now)
	if len(obs.Bots["lumen"].Jobs) != 1 {
		t.Error("jobs lost after automations list failed")
	}
	before := f.count("automations list")
	// Back-off: the failed command is not retried at once.
	obs = read(t, s, cfg, now.Add(3*time.Second))
	if f.count("automations list") != before {
		t.Error("failed secondary command retried without back-off")
	}
	if len(obs.Bots["lumen"].Jobs) != 1 {
		t.Error("jobs lost during back-off")
	}
	read(t, s, cfg, now.Add(retryFirst+time.Second))
	if f.count("automations list") != before+1 {
		t.Error("failed secondary command not retried after the back-off")
	}
}

func TestBotListWhenRosterMissing(t *testing.T) {
	cfg := testSetup(t)
	f := newFake(t)
	var ps map[string]any
	must(t, json.Unmarshal(f.answers["worktree ps --json --since 2d"], &ps))
	delete(ps["result"].(map[string]any), "otherBots")
	data, _ := json.Marshal(ps)
	f.answers["worktree ps --json --since 2d"] = data
	s := newSource("orca", f)
	obs := read(t, s, cfg, base)
	if f.count("bot list") != 1 {
		t.Fatalf("bot list ran %d times", f.count("bot list"))
	}
	if !obs.Bots["tide"].Known || obs.Bots["ghost"].Known {
		t.Errorf("known: tide %v ghost %v", obs.Bots["tide"].Known, obs.Bots["ghost"].Known)
	}
	read(t, s, cfg, base.Add(time.Minute))
	if f.count("bot list") != 1 {
		t.Error("bot list ran again within five minutes")
	}
}

// readWithBotList reads once when worktree ps names no bots, so that they
// come from this answer to bot list.
func readWithBotList(t *testing.T, answer string) (*fakeRunner, *Source, *model.Observation) {
	t.Helper()
	f := newFake(t)
	var ps map[string]any
	must(t, json.Unmarshal(f.answers["worktree ps --json --since 2d"], &ps))
	delete(ps["result"].(map[string]any), "otherBots")
	ps["result"].(map[string]any)["worktrees"] = []any{}
	data, err := json.Marshal(ps)
	must(t, err)
	f.answers["worktree ps --json --since 2d"] = data
	f.answers["bot list --json"] = []byte(answer)
	s := newSource("orca", f)
	obs := read(t, s, testSetup(t), base)
	if f.count("bot list") != 1 {
		t.Fatalf("%q: bot list ran %d times", answer, f.count("bot list"))
	}
	return f, s, obs
}

// A bot list that is no list is said to have failed.
func TestBotListMalformed(t *testing.T) {
	for _, answer := range []string{``, `nonsense`, `{"ok":false,"error":"no runtime"}`, `{"ok":true,"result":{"bots":7}}`} {
		_, s, _ := readWithBotList(t, answer)
		if p, ok := partOf(s.Status(), partRoster); !ok || p.OK || p.Reason == "" {
			t.Errorf("%q: the bot list is reported as %+v (listed %v)", answer, p, ok)
		}
	}
}

// A bot list that names bots as options and shell words: no command is built
// with such a name, not even one that would be refused later.
func TestBotListHostileNames(t *testing.T) {
	f, s, obs := readWithBotList(t, `{"ok":true,"result":{"bots":[
	  {"id":"11111111-1111-4111-8111-000000000001","name":"Conductor"},
	  {"id":"11111111-1111-4111-8111-000000000005","name":"--all"},
	  {"id":"11111111-1111-4111-8111-000000000002","name":"x;rm -rf x"},
	  {"id":"11111111-1111-4111-8111-000000000003","name":"../../etc"},{"name":"-x"},{"id":7}]}}`)
	if !obs.Bots["conductor"].Known || f.count("bot chats --bot Conductor") != 1 {
		t.Errorf("the good entry beside them was not used: %v", f.Calls())
	}
	for _, call := range f.Calls() {
		if strings.Contains(call, "--all") || strings.Contains(call, "--bot -") || strings.ContainsAny(call, ";/") {
			t.Errorf("ran %q", call)
		}
	}
	for _, p := range s.Status() {
		if !p.OK {
			t.Errorf("a command was tried and failed: %+v", p)
		}
	}
}

func TestMissingOrca(t *testing.T) {
	cfg := testSetup(t)
	cfg.Source.OrcaCommand = filepath.Join(t.TempDir(), "no-such-orca")
	s := New(cfg)
	_, err := s.Read(context.Background(), source.Request{Now: base, Config: cfg})
	if err == nil || !strings.Contains(err.Error(), "not found") {
		t.Fatalf("Read with a missing orca = %v", err)
	}
}

func TestCommandTimeout(t *testing.T) {
	cfg := testSetup(t)
	f := newFake(t)
	f.block = true
	s := newSource("orca", f)
	s.timeout = 50 * time.Millisecond
	start := time.Now()
	_, err := s.Read(context.Background(), source.Request{Now: base, Config: cfg})
	if err == nil || !strings.Contains(err.Error(), "did not answer") {
		t.Fatalf("Read = %v", err)
	}
	// The blocked command only ends with its context: any answer before 30 s
	// was the 50 ms timeout's doing.
	if time.Since(start) > 30*time.Second {
		t.Error("the timeout was not honoured")
	}
}

func TestPlainSchedule(t *testing.T) {
	for in, want := range map[string]string{
		"30 12 * * *":                               "30 12 * * *",
		"FREQ=DAILY;BYHOUR=9;BYMINUTE=5":            "5 9 * * *",
		"RRULE:FREQ=DAILY;BYHOUR=21":                "0 21 * * *",
		"FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=8": "0 8 * * 1,2,3,4,5",
		"FREQ=HOURLY;BYMINUTE=45":                   "45 * * * *",
		"FREQ=HOURLY;INTERVAL=3":                    "0 */3 * * *",
		"FREQ=MINUTELY;INTERVAL=15":                 "*/15 * * * *",
		"FREQ=MONTHLY;BYMONTHDAY=1":                 "FREQ=MONTHLY;BYMONTHDAY=1",
		"FREQ=DAILY;BYHOUR=9,17":                    "FREQ=DAILY;BYHOUR=9,17",
		"FREQ=WEEKLY;BYDAY=XX;BYHOUR=8":             "FREQ=WEEKLY;BYDAY=XX;BYHOUR=8",
		"every morning":                             "every morning",
	} {
		if got := plainSchedule(in); got != want {
			t.Errorf("plainSchedule(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestPlainResultAndVerdict(t *testing.T) {
	for in, want := range map[string]string{
		"completed": "completed", "FAILED": "failed", "skipped_precheck": "skipped (nothing to do)",
		"running": "running", "": "", "waiting_for_slot": "waiting for slot",
	} {
		if got := plainResult(in); got != want {
			t.Errorf("plainResult(%q) = %q", in, got)
		}
	}
	for in, want := range map[string]string{
		"Verdict: APPROVE":                          model.VerdictApprove,
		"text\n**Verdict:** SEND BACK\n":            model.VerdictSendBack,
		"verdict: approve, then Verdict: SEND BACK": model.VerdictSendBack,
		"Verdict - approved":                        "",
		"I approve of the verdict":                  "",
		"no verdict here":                           "",
	} {
		if got := verdictOf(in); got != want {
			t.Errorf("verdictOf(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestUnknownHandleDoesNotKeepChatsBusy(t *testing.T) {
	cfg := testSetup(t)
	f := newFake(t)
	s := newSource("orca", f)
	// The inbox always holds mail from a session of no bot (the owner's).
	now := base
	for i := 0; i < 720; i++ { // two hours, one reading every ten seconds
		read(t, s, cfg, now)
		now = now.Add(10 * time.Second)
	}
	if n := f.count("bot chats --bot Conductor "); n != 2 {
		t.Errorf("chats of one bot ran %d times in two hours, want every hour", n)
	}
}

func TestRunningJobIsAskedAgain(t *testing.T) {
	cfg := testSetup(t)
	f := newFake(t)
	runsKey := "automations runs --id 22222222-2222-4222-8222-000000000001 --json"
	f.answers[runsKey] = []byte(strings.Replace(string(f.answers[runsKey]), `"skipped_precheck"`, `"running"`, 1))
	s := newSource("orca", f)
	obs := read(t, s, cfg, base)
	if got := obs.Bots["lumen"].Jobs[0].LastResult; got != "running" {
		t.Fatalf("last result = %q", got)
	}
	read(t, s, cfg, base.Add(time.Minute))
	if n := f.count("automations runs"); n != 1 {
		t.Errorf("runs asked %d times within a minute", n)
	}
	f.set(func(f *fakeRunner) {
		f.answers[runsKey] = []byte(strings.Replace(string(f.answers[runsKey]), `"running"`, `"completed"`, 1))
	})
	obs = read(t, s, cfg, base.Add(automationsEvery+time.Second))
	if n := f.count("automations runs"); n != 2 {
		t.Errorf("a running job was not asked again: %d", n)
	}
	if got := obs.Bots["lumen"].Jobs[0].LastResult; got != "completed" {
		t.Errorf("last result after the run = %q", got)
	}
	read(t, s, cfg, base.Add(3*automationsEvery))
	if n := f.count("automations runs"); n != 2 {
		t.Errorf("a finished job was asked again: %d", n)
	}
}
