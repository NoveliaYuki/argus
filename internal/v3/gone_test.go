//go:build !windows

package v3

import (
	"context"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

// pidWritten waits for the process that a fake command wrote its id for.
func pidWritten(t *testing.T, file string) int {
	t.Helper()
	var pid int
	if !waitFor(5*time.Second, func() bool {
		b, err := os.ReadFile(file)
		if err != nil {
			return false
		}
		pid, err = strconv.Atoi(strings.TrimSpace(string(b)))
		return err == nil
	}) {
		t.Fatal("the command did not start")
	}
	t.Cleanup(func() { _ = syscall.Kill(pid, syscall.SIGKILL) })
	return pid
}

func alive(pid int) bool { return syscall.Kill(pid, 0) == nil }

// reader asks for url until its context ends; done closes when it has left.
func reader(ctx context.Context, url string) (done chan struct{}, code chan int) {
	done, code = make(chan struct{}), make(chan int, 1)
	go func() {
		defer close(done)
		req, _ := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			return
		}
		defer res.Body.Close()
		_, _ = io.Copy(io.Discard, res.Body)
		code <- res.StatusCode
	}()
	return done, code
}

// What only a reader who has gone waits for stops at once, and does not run on
// to the end of the command's time.
func TestACommandOnlyAGoneReaderWaitsForStops(t *testing.T) {
	pidFile := filepath.Join(t.TempDir(), "pid")
	bin, _, _ := fakeAsys(t, "echo $$ > "+pidFile+"\nexec sleep 30")
	_, ts := newServer(t, liveOpts(bin))
	ctx, cancel := context.WithCancel(context.Background())
	done, _ := reader(ctx, ts.URL+"/api/v3/task/T-931")
	pid := pidWritten(t, pidFile)
	cancel()
	<-done
	if !waitFor(time.Second, func() bool { return !alive(pid) }) {
		t.Error("the command still runs a second after its only reader left")
	}
}

// A run that others wait for goes on when one leaves, and stops when the last
// leaves.
func TestASharedCommandGoesOnUntilTheLastReaderLeaves(t *testing.T) {
	pidFile := filepath.Join(t.TempDir(), "pid")
	bin, argvLog, _ := fakeAsys(t, "echo $$ > "+pidFile+"\nsleep 4\necho '"+okJSON+"'")
	_, ts := newServer(t, liveOpts(bin))
	first, cancelFirst := context.WithCancel(context.Background())
	second, cancelSecond := context.WithCancel(context.Background())
	firstDone, _ := reader(first, ts.URL+"/api/v3/task/T-932")
	pid := pidWritten(t, pidFile)
	secondDone, secondCode := reader(second, ts.URL+"/api/v3/task/T-932")
	time.Sleep(200 * time.Millisecond) // the second one has joined the run
	cancelFirst()
	<-firstDone
	time.Sleep(300 * time.Millisecond)
	if !alive(pid) {
		t.Fatal("the run stopped though a reader still waits for it")
	}
	cancelSecond()
	<-secondDone
	if !waitFor(time.Second, func() bool { return !alive(pid) }) {
		t.Error("the run goes on after its last reader left")
	}
	select {
	case c := <-secondCode:
		t.Errorf("the reader that left was answered %d", c)
	default:
	}
	if n := len(runs(t, argvLog)); n != 1 {
		t.Errorf("%d runs, want the one that was shared", n)
	}
}

// A reader that stays is answered by a run that another one left.
func TestAReaderWhoStaysIsAnsweredByTheRunAnotherLeft(t *testing.T) {
	bin, argvLog, _ := fakeAsys(t, "sleep 1\necho '"+okJSON+"'")
	_, ts := newServer(t, liveOpts(bin))
	gone, cancel := context.WithCancel(context.Background())
	goneDone, _ := reader(gone, ts.URL+"/api/v3/task/T-933")
	time.Sleep(200 * time.Millisecond)
	stayDone, stayCode := reader(context.Background(), ts.URL+"/api/v3/task/T-933")
	time.Sleep(200 * time.Millisecond)
	cancel()
	<-goneDone
	<-stayDone
	if c := <-stayCode; c != http.StatusOK {
		t.Errorf("the reader that stayed was answered %d", c)
	}
	if n := len(runs(t, argvLog)); n != 1 {
		t.Errorf("%d runs, want 1", n)
	}
}

// A list whose reader has gone stops the command it waits for.
func TestAReportListStopsItsCommandWhenItsReaderGoes(t *testing.T) {
	pidFile := filepath.Join(t.TempDir(), "pid")
	bin, _, _ := fakeAsys(t, `case "$1 $2" in
"task show") echo '{"schema":1,"task":"T-62","project":"atlas","steps":[{"job":"J-301","status":"succeeded"},{"job":"J-302","status":"succeeded"}]}' ;;
*) echo $$ > `+pidFile+`; exec sleep 30 ;;
esac`)
	o := liveOpts(bin)
	o.Home = reportHome(t)
	_, ts := newServer(t, o)
	ctx, cancel := context.WithCancel(context.Background())
	done, _ := reader(ctx, ts.URL+"/api/v3/documents/T-62")
	pid := pidWritten(t, pidFile)
	cancel()
	<-done
	if !waitFor(time.Second, func() bool { return !alive(pid) }) {
		t.Error("the list's command still runs a second after its reader left")
	}
}
