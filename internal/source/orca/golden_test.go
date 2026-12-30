package orca

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"testing"
	"time"

	"agentmonitor/internal/model"
	"agentmonitor/internal/source"
)

// The golden files hold the exact answers of this source to invented input.
// go test -run Golden -update writes them anew; read the difference before
// committing it.
var update = flag.Bool("update", false, "write the golden files anew")

func golden(t *testing.T, name, got string) {
	t.Helper()
	path := filepath.Join("testdata", name)
	if *update {
		if err := os.WriteFile(path, []byte(got), 0o600); err != nil {
			t.Fatal(err)
		}
		return
	}
	want, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	gl, wl := strings.Split(got, "\n"), strings.Split(string(want), "\n")
	for i := 0; i < len(gl) || i < len(wl); i++ {
		if i >= len(gl) || i >= len(wl) || gl[i] != wl[i] {
			t.Fatalf("%s: line %d differs\n got: %.300s\nwant: %.300s", name, i+1, line(gl, i), line(wl, i))
		}
	}
}

func line(lines []string, i int) string {
	if i < len(lines) {
		return lines[i]
	}
	return "(no line)"
}

// seen words an observation without its time, one line per bot and mail, so
// that a difference is easy to read. Runs come out of a map, so they are put
// in the order of their ids.
func seen(o *model.Observation) string {
	var b strings.Builder
	ids := make([]string, 0, len(o.Bots))
	for id := range o.Bots {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	put := func(label string, v any) {
		j, err := json.Marshal(v)
		if err != nil {
			panic(err)
		}
		fmt.Fprintf(&b, "  %s %s\n", label, j)
	}
	for _, id := range ids {
		bo := o.Bots[id]
		runs := slices.Clone(bo.Runs)
		sort.Slice(runs, func(i, j int) bool { return runs[i].ID < runs[j].ID })
		bo.Runs = runs
		put("bot "+id, bo)
	}
	for _, m := range o.Mails {
		put("mail", m)
	}
	for _, h := range o.Happenings {
		put("happening", h)
	}
	return b.String()
}

// story plays readings on a fake clock and writes down what each one ran,
// answered and asked for next. A bot's line is written only when it changed.
type story struct {
	p    *poller
	out  strings.Builder
	last map[string]bool // the lines of the observation before
	next string          // when Due last asked to be asked again
}

func (st *story) reading(resume bool) bool {
	p := st.p
	n := len(p.f.Calls())
	obs, err := p.s.Read(context.Background(), source.Request{Now: p.now, Config: p.cfg, Resume: resume})
	calls := p.f.Calls()[n:]
	sort.Strings(calls)
	fmt.Fprintf(&st.out, "%v read resume=%v: %s\n", p.now.Sub(p.start), resume, strings.Join(calls, " | "))
	if err != nil {
		fmt.Fprintf(&st.out, "  error %v\n", err)
		return false
	}
	cur := map[string]bool{}
	for _, l := range strings.Split(seen(obs), "\n") {
		cur[l] = true
		if l != "" && (!st.last[l] || strings.HasPrefix(l, "  happening")) {
			st.out.WriteString(l + "\n")
		}
	}
	gone := 0
	for l := range st.last {
		if !cur[l] {
			gone++
		}
	}
	if gone > 0 {
		fmt.Fprintf(&st.out, "  (%d lines of before gone)\n", gone)
	}
	st.last = cur
	return true
}

func (st *story) run(d time.Duration) {
	p := st.p
	end := p.now.Add(d)
	for p.now.Before(end) {
		for i := 0; i < 10; i++ {
			due, next := p.s.Due(p.now)
			if !due {
				word := "never"
				if !next.IsZero() {
					word = next.Sub(p.start).String()
				}
				if word != st.next {
					fmt.Fprintf(&st.out, "%v ask again at %s\n", p.now.Sub(p.start), word)
					st.next = word
				}
				break
			}
			if !st.reading(false) {
				// As the collector backs off after a failed reading.
				p.now = p.now.Add(2 * time.Second)
				break
			}
		}
		p.now = p.now.Add(PollEvery)
	}
}

func (st *story) event(what string) {
	fmt.Fprintf(&st.out, "== %v %s\n", st.p.now.Sub(st.p.start), what)
}

// status changes the recorded status answer.
func (st *story) status(change func(string) string) {
	st.p.f.set(func(f *fakeRunner) {
		k := "worktree ps --json --since 2d"
		f.answers[k] = []byte(change(string(f.answers[k])))
	})
}

func (st *story) fail(prefix string, err error) {
	st.p.f.set(func(f *fakeRunner) {
		if err == nil {
			delete(f.fail, prefix)
			return
		}
		f.fail[prefix] = err
	})
}

func (st *story) answer(cmd, data string) {
	st.p.f.set(func(f *fakeRunner) { f.answers[cmd] = []byte(data) })
}

// note writes a file of a bot's folder, with the fake clock's time.
func (st *story) note(folder, name, text string) {
	p := filepath.Join(st.p.cfg.Source.BotsDir, folder, name)
	f, err := os.OpenFile(p, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err == nil {
		_, err = f.WriteString(text)
		err = errors.Join(err, f.Close(), os.Chtimes(p, st.p.now, st.p.now))
	}
	if err != nil {
		st.p.t.Fatal(err)
	}
}

// gap is an inbox answer of n messages nobody has seen before.
func gap(n int) string {
	var msgs []string
	for i := range n {
		msgs = append(msgs, fmt.Sprintf(`{"id":"msg_new_%02d","from_handle":"bot:Tide","to_handle":"bot:Lumen","subject":"TASK: number %d","body":"verdict: approved","type":"Question","thread_id":"msg_new_%02d","created_at":"2026-03-02T10:0%d:00Z"}`, i, i, i, i%10))
	}
	return `{"ok":true,"result":{"messages":[` + strings.Join(msgs, ",") + `]}}`
}

const (
	job1    = "22222222-2222-4222-8222-000000000001"
	runsCmd = "automations runs --id " + job1 + " --json"
)

func newStory(t *testing.T) (*story, string) {
	t.Helper()
	dir := fakeData(t)
	profile := filepath.Join(dir, profilesDir, "one")
	if err := os.MkdirAll(profile, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(profile, "profile-state.db"), []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	p := newPoller(t, dir, false)
	p.s.data.findProfiles()
	return &story{p: p, last: map[string]bool{}}, dir
}

// firstPictures plays the start: paged run history, the bots' notes.
func (st *story) firstPictures() {
	st.note("tide-folder", "digest.md", "## 2026-03-01 Cleared the queue\n- deleted the old branch `spike-7`\n")
	runs := string(st.p.f.answers[runsCmd])
	st.answer(runsCmd, strings.Replace(runs, `"runs": [`, `"nextCursor": "page-2", "runs": [`, 1))
	st.answer("automations runs --id "+job1+" --cursor page-2 --json",
		`{"ok":true,"result":{"runs":[{"runNumber":7,"status":"failed","errorMessage":" broke ","finishedAt":1772100000000},{"id":"r-cancel","status":"canceled","endedAt":1772000000000},{"id":"r-slow","status":"timeout","completedAt":1771900000000},{"status":"success","createdAt":1771800000000}]}}`)
	st.run(20 * time.Second)
}

func TestGoldenReadings(t *testing.T) {
	st, dir := newStory(t)
	p := st.p
	full := string(p.f.answers["worktree ps --json --since 2d"])
	st.firstPictures()

	st.event("the status changes")
	touch(t, dir, "agent-session-domain.db", p.now)
	st.run(5 * time.Second)

	st.event("notes and lists change")
	st.note("tide-folder", "digest.md", "## 2026-03-02\n- removed file notes.txt\n## Shipped it\ndeleted \"draft one\"\n")
	st.note("tide-folder", "tasks.md", "- a task\n")
	st.note("lumen", "bugs.md", "- a bug\n")
	st.run(5 * time.Second)

	st.event("mail arrives")
	touch(t, dir, "orchestration.db", p.now)
	st.run(5 * time.Second)

	st.event("a helper and a session vanish from the list")
	st.status(func(s string) string {
		s = strings.Replace(s, `{ "id": "sub-1", "state": "working", "startedAt": 1772445560000, "agentType": "example-helper", "description": "Review the draft" },`, "", 1)
		return strings.Replace(s, `"orcaSessionId": "ses-builder-1",`, `"orcaSessionId": "ses-builder-1", "parentPaneKey": "nobody", "prompt": "Look around the repository",`, 1)
	})
	touch(t, dir, "agent-session-domain.db", p.now)
	st.run(45 * time.Second)

	st.event("they come back")
	st.status(func(string) string { return full })
	touch(t, dir, "agent-session-domain.db", p.now)
	st.run(15 * time.Second)

	st.event("more mail at once than a small reading takes")
	st.answer("orchestration inbox --json --full --limit 60", gap(12))
	touch(t, dir, "orchestration.db", p.now)
	st.run(10 * time.Second)

	st.event("the status command fails")
	st.fail("worktree ps", errors.New("exit status 1: broke"))
	touch(t, dir, "agent-session-domain.db", p.now)
	st.run(10 * time.Second)
	st.reading(false)
	st.fail("worktree ps", nil)
	st.run(10 * time.Second)

	st.event("the inbox command fails")
	st.fail("orchestration", context.DeadlineExceeded)
	touch(t, dir, "orchestration.db", p.now)
	st.run(10 * time.Second)
	st.fail("orchestration", nil)
	st.run(10 * time.Second)

	st.event("a scheduled job ran")
	list := string(p.f.answers["automations list --json"])
	st.answer("automations list --json", strings.Replace(list, `"lastRunAt": 1772368200000
      },`, `"lastRunAt": 1772445700000
      },`, 1))
	st.answer(runsCmd, `{"ok":true,"result":{"runs":[{"id":"r-new","status":"dispatched","startedAt":1772445700000}]}}`)
	touch(t, dir, filepath.Join(profilesDir, "one", "profile-state.db"), p.now)
	st.run(20 * time.Second)
	st.answer(runsCmd, `{"ok":true,"result":{"runs":[{"id":"r-new","status":"completed","startedAt":1772445700000,"finishedAt":1772445760000}]}}`)
	st.run(3 * time.Minute)

	st.event("nobody watched for an hour")
	p.now = p.now.Add(time.Hour)
	st.status(func(s string) string { return strings.ReplaceAll(s, `"working"`, `"done"`) })
	st.reading(true)
	st.run(30 * time.Second)

	st.event("bots leave the configuration")
	p.cfg.Bots = p.cfg.Bots[:3]
	st.run(20 * time.Second)

	golden(t, "readings.golden", st.out.String())
}

// Without the bots listed by worktree ps, the bot list is read.
func TestGoldenReadingsByBotList(t *testing.T) {
	st, _ := newStory(t)
	full := string(st.p.f.answers["worktree ps --json --since 2d"])
	i := strings.Index(full, `"otherBots"`)
	j := strings.Index(full, `"totalCount"`)
	st.status(func(string) string { return full[:i] + full[j:] })
	st.run(3 * time.Minute)
	golden(t, "readings-botlist.golden", st.out.String())
}

// answers are malformed and hostile command outputs, each in place of one
// command's recorded answer at a first reading.
var answers = map[string][]string{
	"worktree ps --json --since 2d": {
		``, `nonsense`, `[]`, `{}`, `{"ok":false}`, `{"ok":false,"error":"no runtime"}`, `{"ok":false,"error":{"message":"m","code":"c"}}`,
		`{"ok":false,"error":{"code":"c"}}`, `{"ok":false,"error":7}`, `{"ok":false,"error":""}`, `{"ok":true,"result":null}`, `{"ok":true}`,
		`{"ok":true,"result":[]}`, `{"ok":true,"result":{"worktrees":{}}}`, `{"ok":true,"result":{"worktrees":[1]}}`,
		`{"ok":true,"result":{"worktrees":[{"bot":{"name":"Tide"},"lastActivityAt":"soon","agents":[{"state":7,"updatedAt":-5,"stateStartedAt":"2026-03-02 09:00:00","orcaSessionId":["x"]}]}]}}`,
		`{"ok":true,"result":{"worktrees":[{"bot":5,"agents":[{}]},{"bot":"tide","worktreeId":"w","agents":[{"paneKey":"p","state":"WORKING","updatedAt":"2026-03-02T09:00:00.5Z","toolName":" T ","toolInput":"\n a \n b","subagentObservation":"gone","subagents":[{"id":" s ","state":"working","agentType":" kind "}],"children":[{"kind":"agent","id":"s"},{"kind":"agent","id":"c1","membership":"settled","name":"n","settledAt":1772440000000},{"kind":"agent","membership":"live","agentType":"ty","stateStartedAt":1772440000000},{"kind":"command","id":"c2"},{"id":"row","state":"done","displayName":"D","paneKey":"k"}]},{"paneKey":"q","parentPaneKey":"p","state":"idle","activity":{"status":"working"}},{"parentPaneKey":"p","orcaSessionId":"only","activity":{"status":"Working","title":"t"}}]},{"parentWorktreeId":"w","worktreeId":"child","agents":[{"orcaSessionId":"h","taskTitle":" x ","state":"busy"},{}]}]}}`,
		`{"ok":true,"result":{"otherBots":[{"id":"11111111-1111-4111-8111-000000000005","name":"Renamed"},{"id":"nobody","name":"../../etc"},{"name":"Ghost"}],"worktrees":[{"bot":"Renamed","lastActivityAt":null,"agents":[{"state":"","activity":{"status":"working"},"taskTitle":"going"}]}]}}`,
	},
	"orchestration inbox --json --full --limit 60": {
		`{"ok":true,"result":{"messages":{}}}`, `{"ok":true,"result":{}}`,
		`{"ok":true,"result":{"messages":[{}, {"id":"a","from_handle":"bot:nobody","to_handle":"bot:Tide","created_at":1772445000000}, {"id":"b","from_handle":"bot:Tide","to_handle":"bot:Tide","created_at":1772445000000}, {"id":"c","from_handle":"orca_session_id:","to_handle":"x","payload":"not json","created_at":true}, {"id":"d","from_handle":"  bot:Tide ","to_handle":"bot:Lumen","thread_id":"d","type":" FYI ","payload":7,"body":"**Verdict**: send back then verdict=approve","created_at":1772445000000}, {"id":"e","from_handle":"gone","payload":{"botRequest":{"from":"Lumen"}},"to_handle":"nobody","thread_id":"d","created_at":1772445100000}, {"id":5,"from_handle":"bot:Tide","to_handle":"bot:Lumen","created_at":1772445000000}]}}`,
	},
	"automations list --json": {
		`{"ok":true,"result":{"automations":7}}`,
		`{"ok":true,"result":{"automations":[{"id":"../x","name":" n ","bot":{"botId":"11111111-1111-4111-8111-000000000005"},"schedule":"FREQ=DAILY;BYHOUR=99","lastRunAt":1772368200000},{"id":"--id","bot":{"botId":"11111111-1111-4111-8111-000000000005"},"rrule":" ","schedule":"FREQ=MINUTELY","lastRunAt":1772368200000}],"items":[{"automationId":"../x","usageSummary":{"lastRunStatus":"IN_PROGRESS"}}]}}`,
	},
	runsCmd: {
		`{"ok":true,"result":{"runs":{}}}`,
		`{"ok":true,"result":{"nextCursor":"--force","runs":[{"runNumber":"3","status":"error","error":"  text  ","endedAt":1772000000000},{"runNumber":null,"status":"timed_out","error":{"message":" m "},"createdAt":1772000000001},{"status":"cancelled","reason":" r ","startedAt":1772000000002},{"status":"cancelled","startedAt":1772000000003},{"id":"w","status":"waiting","startedAt":1772000000004},{"id":"z","status":"completed"},{"id":"k","status":"SKIPPED_PRECHECK","createdAt":1772000000005}]}}`,
	},
	"bot chats --bot Tide --json": {
		`{"ok":true,"result":{"chats":7}}`,
		`{"ok":true,"result":{"chats":[{"id":" ","lastActivityAt":1772445000000,"lastSaid":"blank id"},{"id":"ses-tide-9","lastActivityAt":"2030-01-01T00:00:00Z","lastSaid":"from the future"}]}}`,
	},
}

func TestGoldenAnswers(t *testing.T) {
	var out strings.Builder
	cmds := make([]string, 0, len(answers))
	for c := range answers {
		cmds = append(cmds, c)
	}
	sort.Strings(cmds)
	cfg := testSetup(t)
	for _, cmd := range cmds {
		for _, answer := range answers[cmd] {
			f := newFake(t)
			f.answers[cmd] = []byte(answer)
			s := newSource("orca", f)
			fmt.Fprintf(&out, "== %s <- %s\n", cmd, answer)
			obs, err := s.Read(context.Background(), source.Request{Now: base, Config: cfg})
			if err != nil {
				fmt.Fprintf(&out, "  error %v\n", err)
				continue
			}
			out.WriteString(seen(obs))
		}
	}
	golden(t, "answers.golden", out.String())
}

func TestGoldenScheduleWords(t *testing.T) {
	var out strings.Builder
	rules := []string{"", "  ", "30 12 * * *", "FREQ=DAILY", "freq=daily;byhour=7", "RRULE:FREQ=DAILY;BYHOUR=7;BYMINUTE=5", "DTSTART:x\nRRULE:FREQ=MINUTELY",
		"FREQ=MINUTELY;INTERVAL=1", "FREQ=MINUTELY;INTERVAL=15", "FREQ=HOURLY", "FREQ=HOURLY;INTERVAL=3;BYMINUTE=20", "FREQ=HOURLY;BYMINUTE=60", "FREQ=HOURLY;BYMINUTE=x",
		"FREQ=DAILY;INTERVAL=2;BYHOUR=1", "FREQ=DAILY;BYHOUR=-1", "FREQ=DAILY;BYHOUR=9;BYDAY=SA,SU", "FREQ=WEEKLY;BYHOUR=9", "FREQ=WEEKLY;BYDAY=XX;BYHOUR=9",
		"FREQ=WEEKLY; BYDAY = MO , TU ;BYHOUR=9;junk", "FREQ=MONTHLY;BYHOUR=9", "FREQ="}
	for _, r := range rules {
		fmt.Fprintf(&out, "%q -> %q\n", r, plainSchedule(r))
	}
	for _, s := range []string{"", " OK ", "complete", "succeeded", "failure", "errored", "launched", "started", "in_progress", "Queued", "some_new_word", "timeout"} {
		fmt.Fprintf(&out, "%q = %q final %v\n", s, plainResult(s), finalStatus(s))
	}
	golden(t, "schedules.golden", out.String())
}

// must fails the test when a step of its setting up did not work.
func must(t testing.TB, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}
