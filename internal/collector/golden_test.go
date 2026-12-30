package collector

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"math/rand"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"agentmonitor/internal/activity"
	"agentmonitor/internal/board"
	"agentmonitor/internal/model"
)

// updateGolden writes testdata/history.golden anew. The file holds what the
// collector answered before its functions were cut: write it again only for
// a change of behaviour that is meant.
var updateGolden = flag.Bool("update-golden", false, "write testdata/history.golden anew")

// The history runs between 10:00 and 13:00 UTC, so that the day of a summary
// line, which is taken in local time, is the same in every usual time zone.
var goldenStart = time.Date(2026, 5, 4, 11, 0, 0, 0, time.UTC)

// goldenRun feeds one collector and keeps everything it answers.
type goldenRun struct {
	t           *testing.T
	c           *Collector
	src         *fakeSource
	clk         *clock
	rec         *activity.Record
	whole, lean *Subscription
	out         bytes.Buffer
	digest      bool // keep a hash of each answer instead of its bytes
}

func newGoldenRun(t *testing.T) *goldenRun {
	t.Helper()
	clk := &clock{t: goldenStart}
	src := &fakeSource{obs: idleObs(goldenStart)}
	rec, lines := activity.OpenRecord(activity.RecordOptions{Path: filepath.Join(t.TempDir(), "log.jsonl"), Days: 30, Now: clk.Now, Location: time.UTC})
	t.Cleanup(rec.Close)
	c := New(Options{Source: src, Config: testConfig(), Version: "test", Interval: time.Second, Heartbeat: time.Second,
		Now: clk.Now, Epoch: "golden", Record: rec, Restored: lines})
	return &goldenRun{t: t, c: c, src: src, clk: clk, rec: rec}
}

func (g *goldenRun) now() time.Time { return g.clk.Now() }

func (g *goldenRun) watch() {
	g.t.Helper()
	var err error
	if g.whole, err = g.c.Subscribe(); err != nil {
		g.t.Fatal(err)
	}
	g.keep("whole", g.whole.Snapshot)
	if g.lean, err = g.c.SubscribeEntities(); err != nil {
		g.t.Fatal(err)
	}
	g.keep("lean", g.lean.Snapshot)
}

func (g *goldenRun) leave() {
	g.whole.Close()
	g.lean.Close()
	g.whole, g.lean = nil, nil
}

func (g *goldenRun) text(what string, data []byte) {
	if g.digest {
		fmt.Fprintf(&g.out, "%s %x\n", what, sha256.Sum256(data))
		return
	}
	fmt.Fprintf(&g.out, "%s %s\n", what, data)
}

func (g *goldenRun) json(what string, v any) {
	g.t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		g.t.Fatal(err)
	}
	g.text(what, b)
}

func (g *goldenRun) keep(who string, m Message) {
	g.text(fmt.Sprintf("%s %s rev=%d at=%s only=%d", who, m.Event, m.Rev, m.At.Format(time.RFC3339Nano), m.only), m.Data)
}

func (g *goldenRun) collect() {
	if g.whole != nil {
		for _, m := range drain(g.whole) {
			g.keep("whole", m)
		}
		for _, m := range drain(g.lean) {
			g.keep("lean", m)
		}
	}
	g.json("snapshot", g.c.Peek())
}

// step moves the clock, lets change set up the observation, takes a reading
// and keeps the answers.
func (g *goldenRun) step(name string, after time.Duration, change func(o *model.Observation, now time.Time)) {
	g.clk.Add(after)
	fmt.Fprintf(&g.out, "## %s\n", name)
	if change != nil {
		now := g.now()
		g.src.set(func(o *model.Observation) { change(o, now) })
	}
	delay := g.c.tick(context.Background())
	fmt.Fprintf(&g.out, "delay %s\n", delay)
	g.collect()
}

// edit changes one bot's observation in place.
func edit(o *model.Observation, id string, f func(b *model.BotObservation)) {
	b := o.Bots[id]
	f(&b)
	o.Bots[id] = b
}

func mail(id, from, to, kind, subject string, at time.Time) model.Mail {
	return model.Mail{ID: id, From: from, To: to, Type: kind, Subject: subject, Time: at}
}

// scripted walks through every kind of thing a reading can hold.
func (g *goldenRun) scripted() {
	sec := time.Second
	g.watch()
	g.step("first reading", 0, func(o *model.Observation, now time.Time) {
		o.Mails = []model.Mail{mail("m1", "boss", "lead", "task", "Task: tidy the notes", now.Add(-time.Hour))}
		edit(o, "boss", func(b *model.BotObservation) {
			b.LastSaid, b.Notes = "All quiet.", []string{"one", "", "two", "three", "four"}
			b.Jobs = []model.Job{{Name: "sweep", Schedule: "30 12 * * *", Enabled: true, LastRun: now.Add(-time.Hour), LastResult: "ok", NextRun: now.Add(time.Hour)}}
		})
		edit(o, "rev", func(b *model.BotObservation) { b.LastActivePending, b.LastActive = true, time.Time{} })
		o.Bots["ghost"] = model.BotObservation{}
	})
	g.step("nothing new", 2*sec, nil)
	g.step("work begins with helpers", 2*sec, func(o *model.Observation, now time.Time) {
		edit(o, "dev", func(b *model.BotObservation) {
			b.Sessions = []model.Session{{ID: "s1", Running: true, Started: now.Add(-sec), Updated: now, Activity: "Running the tests",
				Helpers: []model.Helper{{ID: "h1", Description: "Collecting logs", Running: true, Started: now.Add(-sec)}, {ID: "h2", Type: "test runner", Running: true}}}}
		})
	})
	g.step("questions make two bots wait", 2*sec, func(o *model.Observation, now time.Time) {
		o.Mails = append(o.Mails,
			mail("q1", "lead", "dev", model.MailQuestion, "Which port?", now.Add(-sec)),
			mail("q2", "boss", "lead", model.MailQuestion, "Status?", now.Add(time.Hour)),
			mail("self", "dev", "dev", "task", "to itself", now),
			mail("out", "nobody", "dev", "task", "from outside", now),
			mail("in", "dev", "nobody", "task", "to outside", now),
			mail("", "dev", "lead", "task", "without an id", now),
			mail("old", "dev", "lead", "task", "two days old", now.Add(-48*time.Hour)))
		o.Happenings = []model.Happening{
			{Time: now.Add(-sec), Bot: "dev", Kind: model.HappenNote, Name: "a.md"},
			{Time: now.Add(-2 * sec), Bot: "lead", Kind: model.HappenDeleted, Name: "b.md"},
			{Time: now.Add(time.Hour), Bot: "rev", Kind: model.HappenTasks},
			{Time: now.Add(-48 * time.Hour), Bot: "rev", Kind: model.HappenBugs},
			{Time: now, Bot: "nobody", Kind: model.HappenBugs},
		}
	})
	g.step("the wait grows and a helper ends", 2*sec, func(o *model.Observation, now time.Time) {
		o.Mails = append(o.Mails, mail("q3", "lead", "rev", model.MailQuestion, "Ready?", now.Add(-sec)))
		edit(o, "dev", func(b *model.BotObservation) {
			b.Sessions[0].Updated = now
			b.Sessions[0].Helpers[0] = model.Helper{ID: "h1", Running: false, Ended: now.Add(-sec)}
		})
	})
	g.step("the other helper is gone and many come", 2*sec, func(o *model.Observation, now time.Time) {
		edit(o, "dev", func(b *model.BotObservation) {
			s := &b.Sessions[0]
			s.Updated, s.Helpers = now, nil
			for i := range model.MaxHelperList + 3 {
				s.Helpers = append(s.Helpers, model.Helper{ID: fmt.Sprintf("n%d", i), Description: "step", Running: true})
			}
		})
	})
	g.step("work ends", 2*sec, func(o *model.Observation, now time.Time) {
		edit(o, "dev", func(b *model.BotObservation) {
			b.Sessions = []model.Session{{ID: "s1", Ended: now.Add(-sec), Updated: now, LastMessage: "Done."}}
			b.LastActive = now.Add(-sec)
		})
		o.Mails = append(o.Mails, mail("a1", "dev", "lead", "", "Re: port", now))
		o.Mails[len(o.Mails)-1].ReplyTo = "q1"
	})
	g.step("work ends into waiting", 2*sec, func(o *model.Observation, now time.Time) {
		edit(o, "lead", func(b *model.BotObservation) {
			b.Sessions = []model.Session{{ID: "l1", Running: true, Started: now, Updated: now}}
		})
	})
	g.step("waiting again", 2*sec, func(o *model.Observation, now time.Time) {
		edit(o, "lead", func(b *model.BotObservation) {
			b.Sessions = []model.Session{{ID: "l1", Ended: now, Updated: now}}
		})
	})
	g.step("a stale session", 2*sec, func(o *model.Observation, now time.Time) {
		edit(o, "rev", func(b *model.BotObservation) {
			b.Sessions = []model.Session{{ID: "r1", Running: true, Started: now.Add(-5 * time.Hour), Updated: now.Add(-2 * time.Hour)}}
		})
	})
	g.rounds()
	g.pauses()
	g.boardMoves()
}

// rounds covers the scheduled rounds and the lines that change.
func (g *goldenRun) rounds() {
	sec := time.Second
	run := func(id, status string, at time.Time) model.JobRun {
		return model.JobRun{ID: id, Job: "sweep", Status: status, Time: at, Reason: "it timed out"}
	}
	g.step("rounds", 2*sec, func(o *model.Observation, now time.Time) {
		edit(o, "boss", func(b *model.BotObservation) {
			b.Runs = []model.JobRun{
				run("j3", model.RunFailed, now.Add(-sec)), run("j1", model.RunFinished, now.Add(-time.Minute)),
				run("k1", model.RunSkipped, now.Add(-30*sec)), run("j9", model.RunFinished, now.Add(-30*time.Minute)),
				run("j0", "other", now),
			}
		})
	})
	g.step("the summary counts on", 2*sec, func(o *model.Observation, now time.Time) {
		edit(o, "boss", func(b *model.BotObservation) {
			b.Runs = append(b.Runs, run("k2", model.RunSkipped, now.Add(time.Minute)), run("j4", model.RunFinished, now.Add(time.Minute)))
		})
	})
	g.step("last activity moves on", 2*time.Minute, func(o *model.Observation, now time.Time) {
		edit(o, "ghost", func(b *model.BotObservation) { b.Known, b.LastActive = true, now.Add(-10*sec) })
		edit(o, "rev", func(b *model.BotObservation) { b.LastActivePending, b.LastActive = false, now.Add(time.Hour) })
	})
	g.step("live last activity", 2*sec, func(o *model.Observation, now time.Time) {
		edit(o, "ghost", func(b *model.BotObservation) { b.LastActive = now })
	})
	g.step("a newer line replaces it", 2*sec, func(o *model.Observation, now time.Time) {
		o.Mails = append(o.Mails, mail("m7", "ghost", "boss", "", "hello", now))
	})
	g.step("old mail in a live reading", 2*sec, func(o *model.Observation, now time.Time) {
		o.Mails = append(o.Mails, mail("late", "dev", "rev", "task", "found late", now.Add(-30*time.Minute)))
		edit(o, "lead", func(b *model.BotObservation) {
			b.Runs = []model.JobRun{run("j7", model.RunFailed, now.Add(-20*time.Minute))}
		})
	})
	g.step("names from the source", 2*sec, func(o *model.Observation, now time.Time) {
		edit(o, "lead", func(b *model.BotObservation) { b.Name = "Lumen Prime" })
		o.Mails = append(o.Mails, mail("m8", "lead", "dev", "task", "Task: again", now))
	})
}

// pauses covers failed readings and the readings after a pause.
func (g *goldenRun) pauses() {
	sec := time.Second
	g.src.err = errors.New("the source is away.")
	g.step("a failed reading", 2*sec, nil)
	g.step("a second failure", 2*sec, nil)
	g.src.err = context.DeadlineExceeded
	g.step("a slow reading", 90*sec, nil)
	g.src.err = nil
	g.step("it is back after a gap", 2*sec, func(o *model.Observation, now time.Time) {
		o.Mails = append(o.Mails, mail("g1", "rev", "dev", model.MailQuestion, "Still there?", now.Add(-time.Minute)))
		edit(o, "dev", func(b *model.BotObservation) {
			b.Sessions = []model.Session{{ID: "s9", Running: true, Started: now.Add(-time.Minute), Updated: now}}
		})
	})
	g.src.panic = true
	g.step("a source that panics", 2*sec, nil)
	g.src.panic = false
	g.step("after the panic", 2*sec, nil)
	g.leave()
	g.clk.Add(10 * time.Minute)
	g.watch()
	g.step("resumed", 0, func(o *model.Observation, now time.Time) {
		o.Mails = append(o.Mails, mail("p1", "boss", "dev", "task", "Task: while away", now.Add(-5*time.Minute)))
		edit(o, "dev", func(b *model.BotObservation) {
			b.Sessions = []model.Session{{ID: "s9", Ended: now.Add(-4 * time.Minute), Updated: now}}
		})
		edit(o, "boss", func(b *model.BotObservation) {
			b.Sessions = []model.Session{{ID: "b1", Running: true, Started: now.Add(-3 * time.Minute), Updated: now,
				Helpers: []model.Helper{{Description: "no id", Running: true}}}}
			b.Runs = append(b.Runs, model.JobRun{ID: "j8", Job: "sweep", Status: model.RunFinished, Time: now.Add(-2 * time.Minute)})
		})
	})
}

// boardMoves covers the board's lines, stars and pulses.
func (g *goldenRun) boardMoves() {
	change := func(name string, ch board.Change) {
		g.clk.Add(2 * time.Second)
		fmt.Fprintf(&g.out, "## %s\n", name)
		g.c.boardChanged(ch)
		g.collect()
	}
	now := g.now()
	move := func(id, bot, lead, text string) board.Move {
		return board.Move{ID: id, Time: now, Bot: bot, Lead: lead, Text: text, Subject: "Tidy the notes"}
	}
	late := move("b4", "dev", "", "Lumen-Builder finished PND-004")
	late.Time = now.Add(time.Hour)
	owner := move("b2", "", "lead", "The owner held PND-002")
	owner.Owner = true
	view := board.View{Kind: "folder", Name: "board", Rev: 3}
	change("moves", board.Change{View: view, ViewChanged: true, Moves: []board.Move{
		move("b1", "dev", "lead", "Lumen-Builder picked PND-001"), owner, move("b3", "nobody", "nobody", "Somebody added PND-003"), late}})
	change("acts and reads only", board.Change{View: view,
		Acts:  []board.Act{{Bot: "dev"}, {Bot: "nobody"}, {Owner: true}},
		Reads: []board.Read{{Bot: "lead"}, {Bot: "nobody"}}})
	change("acts of nobody known", board.Change{View: view, Acts: []board.Act{{Bot: "nobody"}}})
	change("the view changed", board.Change{View: view, ViewChanged: true})
	change("history", board.Change{View: view, Quiet: true, Moves: []board.Move{move("b5", "rev", "", "Lumen-Reviewer approved PND-005")}})
	fmt.Fprintf(&g.out, "## older lines\n")
	g.rec.Flush()
	g.json("older", g.c.Older(g.now().Add(-time.Minute)))
}

// wander makes a long history of random readings from a fixed seed, and
// keeps a hash of each answer.
func (g *goldenRun) wander(steps int) {
	g.digest = true
	r := rand.New(rand.NewSource(286))
	ids := []string{"boss", "lead", "dev", "rev", "ghost", "nobody"}
	n := 0
	for i := range steps {
		if r.Intn(40) == 0 {
			g.leave()
			g.clk.Add(time.Duration(r.Intn(120)) * time.Second)
			g.watch()
		}
		g.src.err = nil
		if r.Intn(20) == 0 {
			g.src.err = errors.New("the source is away")
		}
		after := time.Duration(1+r.Intn(4)) * time.Second
		g.step(fmt.Sprintf("step %d", i), after, func(o *model.Observation, now time.Time) {
			for range r.Intn(3) {
				n++
				m := mail(fmt.Sprintf("w%d", n), ids[r.Intn(len(ids))], ids[r.Intn(len(ids))], "task", "Task: wander", now.Add(-time.Duration(r.Intn(200))*time.Second))
				if r.Intn(2) == 0 {
					m.Type, m.Subject = model.MailQuestion, "Which one?"
				}
				o.Mails = append(o.Mails, m)
			}
			if len(o.Mails) > 30 {
				o.Mails = o.Mails[len(o.Mails)-30:]
			}
			o.Happenings = nil
			if r.Intn(4) == 0 {
				o.Happenings = []model.Happening{{Time: now.Add(-time.Duration(r.Intn(100)) * time.Second), Bot: ids[r.Intn(len(ids))], Kind: model.HappenNote, Name: "w.md"}}
			}
			id := ids[r.Intn(len(ids)-1)]
			edit(o, id, func(b *model.BotObservation) { n = wanderBot(r, b, now, n) })
		})
	}
}

// wanderBot gives one bot a new observation.
func wanderBot(r *rand.Rand, b *model.BotObservation, now time.Time, n int) int {
	ago := func() time.Time { return now.Add(-time.Duration(r.Intn(90)) * time.Second) }
	b.Known = r.Intn(10) != 0
	if r.Intn(3) == 0 {
		b.LastActive = ago()
	}
	b.LastActivePending = r.Intn(10) == 0
	b.Sessions = nil
	for i := range r.Intn(3) {
		s := model.Session{ID: fmt.Sprintf("s%d", i), Running: r.Intn(2) == 0, Started: ago(), Updated: ago(), Activity: "Working"}
		if r.Intn(2) == 0 {
			s.Ended = ago()
		}
		for range r.Intn(4) {
			h := model.Helper{ID: fmt.Sprintf("h%d", r.Intn(6)), Running: r.Intn(3) != 0, Started: ago(), Description: "help"}
			if !h.Running {
				h.Ended = ago()
			}
			s.Helpers = append(s.Helpers, h)
		}
		b.Sessions = append(b.Sessions, s)
	}
	if r.Intn(4) == 0 {
		n++
		status := []string{model.RunFinished, model.RunFailed, model.RunSkipped}[r.Intn(3)]
		b.Runs = append(b.Runs, model.JobRun{ID: fmt.Sprintf("x%d", n), Job: "sweep", Status: status, Time: ago()})
	}
	if len(b.Runs) > 6 {
		b.Runs = b.Runs[len(b.Runs)-6:]
	}
	return n
}

// TestHistoryAnswersTheSameBytes feeds a long invented history to the
// collector and compares every message and snapshot it answers with those
// kept in testdata/history.golden.
func TestHistoryAnswersTheSameBytes(t *testing.T) {
	g := newGoldenRun(t)
	g.scripted()
	g.wander(300)
	g.leave()
	path := filepath.Join("testdata", "history.golden")
	if *updateGolden {
		if err := os.MkdirAll("testdata", 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, g.out.Bytes(), 0o644); err != nil {
			t.Fatal(err)
		}
		return
	}
	want, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	sameLines(t, string(want), g.out.String())
}

// sameLines reports the first line two texts differ in.
func sameLines(t *testing.T, want, got string) {
	t.Helper()
	if want == got {
		return
	}
	w, h := strings.Split(want, "\n"), strings.Split(got, "\n")
	step := ""
	for i := 0; i < len(w) && i < len(h); i++ {
		if strings.HasPrefix(w[i], "## ") {
			step = w[i]
		}
		if w[i] != h[i] {
			t.Fatalf("line %d (%s) differs\nwant %.600s\ngot  %.600s", i+1, step, w[i], h[i])
		}
	}
	t.Fatalf("got %d lines, want %d", len(h), len(w))
}
