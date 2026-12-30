//go:build !windows

package main

import (
	"bufio"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"
)

// reading stands for what a program does that only reads its databases: it
// sets their mode again, opens them and, as SQLite in WAL mode does, makes an
// empty -wal that is gone when it closes. Every run is counted.
const reading = `d="$(dirname "$0")"
echo "$*" >> "$d/runs"
for db in "$d/home/state/agentsys.db" "$d/home/state/usage.sqlite" "$d/home/memory/index.sqlite"; do
  chmod 600 "$db"
  cat "$db" >/dev/null
  made=
  [ -e "$db-wal" ] || made=1
  : >> "$db-wal"
  : >> "$db-shm"
  chmod 600 "$db-wal" "$db-shm"
  sleep 0.03
  if [ -n "$made" ]; then rm -f "$db-wal"; fi
done
`

// Reading raises nothing: a page that reads again on every pushed event, and
// a feed that reads again on every change, stay at rest; only the feed's
// safety timer runs its command.
func TestReadingRaisesNoEvent(t *testing.T) {
	r := newHomeRig(t)
	putFile(t, filepath.Join(r.dir, "asys"), "#!/bin/sh\n"+reading+`cat "$d/$1.json" 2>/dev/null || echo '{"schema":1}'`+"\n")
	putFile(t, filepath.Join(r.dir, "workcmd"), "#!/bin/sh\n"+reading+`cat "$d/status.json"`+"\n")
	paths := map[string]string{"work": "api/work", "pipeline": "api/v3/pipeline", "memory": "api/v3/memory/graph", "usage": "api/v3/usage", "system": "api/v3/system"}
	p := &openPage{r: r, paths: paths}
	for kind := range paths {
		p.fetch(kind)
	}
	p.awaitRest(t)
	p.every = p.interval()
	start := time.Now()
	before, beforeFeed := p.runs()
	seen := p.watch(30 * time.Second)
	all, feed := p.runs()
	others, timed := all-before-(feed-beforeFeed), feed-beforeFeed
	// Every 5 s: seven readings at most in 30 s, more only if more time passed.
	passed := time.Since(start)
	if most := int(passed/(5*time.Second)) + 1; others != 0 || timed > most || len(seen) != 0 {
		t.Fatalf("in %v of quiet: %d runs, %d of the feed, %d events %v", passed, others, timed, len(seen), seen[:min(len(seen), 12)])
	}
}

// openPage is what an open page does on a rig: it reads again on every pushed
// event of one of its kinds.
type openPage struct {
	r     *homeRig
	paths map[string]string
	// every is the time between the feed's readings as last told; "" where
	// a change of it is not looked for.
	every string
}

var intervalRe = regexp.MustCompile(`"interval_s":(\d+)`)

// interval is the time between the feed's readings, as the pages are told it.
func (p *openPage) interval() string {
	resp, err := http.Get(p.r.base + "api/work")
	if err != nil {
		return ""
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	if m := intervalRe.FindSubmatch(b); m != nil {
		return string(m[1])
	}
	return ""
}

// news tells whether an event says that the time between the feed's readings
// moved. It is told in steps of 5 s and follows how long the command ran, so a
// busy machine moves it: the System page shows it and is rightly told. A time
// that cannot be read has not moved.
func (p *openPage) news(event string) bool {
	if event != "system" || p.every == "" {
		return false
	}
	now := p.interval()
	if now == "" || now == p.every {
		return false
	}
	p.every = now
	return true
}

func (p *openPage) fetch(kind string) {
	if resp, err := http.Get(p.r.base + p.paths[kind]); err == nil {
		resp.Body.Close()
	}
}

// watch is what the page does for d; it returns the pushed events it saw.
func (p *openPage) watch(d time.Duration) (seen []string) {
	end := time.After(d)
	for {
		select {
		case e := <-p.r.events:
			if p.paths[e.name] != "" {
				go p.fetch(e.name)
				if !p.news(e.name) {
					seen = append(seen, e.name)
				}
			}
		case <-end:
			return seen
		}
	}
}

// runs counts the commands that ran: all of them, and the feed's.
func (p *openPage) runs() (all, feed int) {
	b, _ := os.ReadFile(filepath.Join(p.r.dir, "runs"))
	return strings.Count(string(b), "\n"), strings.Count(string(b), "status --json\n")
}

// awaitRest reads as the page does until only the feed's timer runs.
func (p *openPage) awaitRest(t *testing.T) {
	t.Helper()
	// The first readings take as long as the machine makes them: wait for a
	// stretch, longer than the feed's interval, in which only the feed ran
	// and nothing was pushed.
	// Settling is bounded as a whole: a reading may follow an event, but no
	// chain of them. Measured: no run beside the feed's and two events.
	const mostRuns, mostEvents = 30, 15
	since := time.Now()
	first, firstFeed := p.runs()
	for deadline, window, pushed := time.Now().Add(90*time.Second), 1, 0; ; window++ {
		all, feed := p.runs()
		seen := p.watch(7 * time.Second)
		allNow, feedNow := p.runs()
		pushed += len(seen)
		others, timed := allNow-first-(feedNow-firstFeed), feedNow-firstFeed
		if most := int(time.Since(since)/(5*time.Second)) + 3; others > mostRuns || timed > most || pushed > mostEvents {
			t.Fatalf("settling took %d runs, %d of the feed, %d events, the last %v", others, timed, pushed, seen[:min(len(seen), 12)])
		}
		if feedNow > 0 && allNow-all == feedNow-feed && len(seen) == 0 {
			break
		}
		t.Logf("window %d discarded: %d runs, %d of the feed, events %v", window, allNow-all, feedNow-feed, seen)
		if time.Now().After(deadline) {
			t.Fatalf("never at rest: %d runs, %d of the feed, events %v", allNow-all, feedNow-feed, seen[:min(len(seen), 12)])
		}
	}
}

// The log of a job whose document was read shows at once; no other run folder
// is followed (see TestOtherFilesOfTheHomeRaiseNothing).
func TestTheLogOfAReadJobIsPushed(t *testing.T) {
	r := newHomeRig(t)
	r.settle(700 * time.Millisecond)
	resp, err := http.Get(r.base + "api/v3/job/J-1")
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	r.settle(700 * time.Millisecond)
	start := r.touch("runs/T-1/J-1/log.txt", "a line of output")
	if d := r.await("job", start, 2*time.Second); d > maxDelay {
		tooSlow(t, "the log came after %v", d)
	}
}

// A job read before its run folder is there (a queued step left open) is
// followed as soon as the folder comes, with no second read.
func TestAJobReadBeforeItsFolderIsFollowed(t *testing.T) {
	r := newHomeRig(t)
	putFile(t, filepath.Join(r.dir, "worker.json"), `{"schema":1,"job":"J-7","task":"T-1","status":"queued"}`)
	r.settle(700 * time.Millisecond)
	resp, err := http.Get(r.base + "api/v3/job/J-7")
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	r.settle(700 * time.Millisecond)
	if err := os.Mkdir(filepath.Join(r.dir, "home", "runs", "T-1", "J-7"), 0o755); err != nil {
		t.Fatal(err)
	}
	start := r.touch("runs/T-1/J-7/log.txt", "the first line")
	r.await("job", start, 3*time.Second)
	r.settle(700 * time.Millisecond)
	start = r.touch("runs/T-1/J-7/log.txt", "the second line")
	if d := r.await("job", start, 2*time.Second); d > maxDelay {
		tooSlow(t, "the log came after %v", d)
	}
}

// A job report that comes after the Usage answer has the page told. The server
// reads the report when it starts too, so the asys that holds it back is in
// place before that. The command's time limit is far past the wait for the
// event: a report cut off by it is pushed too.
func TestALateJobReportIsPushed(t *testing.T) {
	dir := isolate(t)
	asys := filepath.Join(dir, "asys")
	putFile(t, asys, "#!/bin/sh\n"+`case "$*" in
*"--by job"*) while [ ! -f "$(dirname "$0")/answer" ]; do sleep 0.05; done; echo '{"schema":1,"rows":[]}' ;;
*) echo '{"schema":1}' ;;
esac
`)
	must(t, os.Chmod(asys, 0o755))
	cfg := filepath.Join(dir, "live.json")
	putFile(t, cfg, `{"version":1,"source":{"orcaCommand":"`+filepath.Join(dir, "no-such-orca")+`","botsDir":"`+filepath.Join(dir, "bots")+`"},`+
		`"bots":[{"id":"a","name":"A"}],"work":{"timeout":60,"asys":{"bin":"`+asys+`","env":{"ASYS_HOME":"`+filepath.Join(dir, "home")+`"}}}}`)
	base, stop := startWith(t, "-config", cfg)
	stream, err := http.Get(base + "api/stream")
	if err != nil {
		stop()
		t.Fatal(err)
	}
	r := &rig{t: t, dir: dir, events: make(chan streamEvent, 256)}
	go r.read(bufio.NewScanner(stream.Body), stream)
	t.Cleanup(func() { stream.Body.Close(); stop() })
	resp, err := http.Get(base + "api/v3/usage")
	if err != nil {
		t.Fatal(err)
	}
	said, err := io.ReadAll(resp.Body)
	resp.Body.Close()
	if err != nil || !strings.Contains(string(said), `"jobs_pending":true`) {
		t.Fatalf("while the report is out: %v %s", err, said)
	}
	start := time.Now()
	putFile(t, filepath.Join(dir, "answer"), "")
	r.await("usage", start, 10*time.Second)
}
