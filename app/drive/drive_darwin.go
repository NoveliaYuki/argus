//go:build drive

// Package drive is the test build of the app: it runs a scenario file and
// quits. It is in no other build. The window is never seen (no Dock icon, no
// focus, fully clear, outside every screen, and the run ends at once if it has
// a screen);
// pictures are taken from the web view itself. See scenarios/README.md for the
// commands.
package drive

/*
#cgo CFLAGS: -x objective-c
#cgo LDFLAGS: -framework Cocoa -framework WebKit -framework QuartzCore
#include "drive_darwin.h"
*/
import "C"

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unsafe"

	"agentmonitor/app/internal/openfiles"

	"github.com/egoist/mygo"
)

// Environment of the test build.
const (
	scenarioEnv = "ARGUS_SCENARIO"    // the scenario file
	outEnv      = "ARGUS_OUT"         // where pictures go
	serverEnv   = "ARGUS_OWN_SERVER"  // a server program to start for this run
	argsEnv     = "ARGUS_OWN_ARGS"    // its arguments (space separated)
	homeEnv     = "ARGUS_OWN_HOME"    // an empty folder as its home
	compareEnv  = "ARGUS_COMPARE_PID" // another process to measure alongside
	savedEnv    = "ARGUS_DOWNLOADS"   // the folder that stands in for Downloads
)

// Handler is what a run changes about the app's page handler.
type Handler interface {
	SetReadOnly(bool)
	SetPort(int)
}

// deadline ends a run that hangs.
const deadline = 285 * time.Second

// watchEvery is how often the window is looked at besides each time AppKit
// says that it moved or changed its screen (driveWatch). Every look wakes the
// main thread: fifty a second cost 1.5 % of a core, many times what the app
// itself does at rest, and were measured as the app's.
const watchEvery = 500 * time.Millisecond

// watched is the run whose window AppKit tells of. Main thread only.
var watched *Run

// tellOf asks AppKit to tell of a window, onAScreen and endSeen are what a look
// at it asks and does; the tests of the watch put their own in their place.
var (
	tellOf    = func(win unsafe.Pointer) { C.driveWatch(win) }
	onAScreen = func(r *Run) bool {
		// Ordered out for a change of the displays it is seen by nobody,
		// wherever AppKit puts it.
		return !r.window.IsDestroyed() && !(r.away && C.driveShown(r.handle) == 0) && C.driveOnAScreen(r.handle) != 0
	}
	endSeen = func() {
		say("FAIL the window is on a screen")
		stopServer()
		os.Exit(3)
	}
)

// settled is how long the displays have to stay as they are before the window
// is ordered in again. AppKit moves windows for a while after a change.
const settled = time.Second

// leave, comeBack and later are what a change of the displays does; the tests
// put their own in their place.
var (
	leave    = func(r *Run) bool { return C.driveLeave(r.handle) != 0 }
	comeBack = func(r *Run) bool { return C.driveReturn(r.handle) != 0 }
	later    = func(f func()) { time.AfterFunc(settled, func() { mygo.RunOnMain(f) }) }
)

// standIn, observe and tell are for that test, which has no window and may not
// use cgo itself: an object in the window's place, the watch on it, and a
// notice of it as AppKit posts one.
func standIn() unsafe.Pointer    { return C.driveStandIn() }
func observe(win unsafe.Pointer) { C.driveObserve(win) }
func tell(win unsafe.Pointer, name string) {
	n := C.CString(name)
	defer C.free(unsafe.Pointer(n))
	C.driveTell(win, n)
}

// refuseFullScreen is what keeps a page from element full screen, which would
// open a window on the person's screen. standInPreferences and
// fullScreenAllowed are for its test.
func refuseFullScreen(preferences unsafe.Pointer) bool {
	return C.driveRefuseFullScreen(preferences) != 0
}
func standInPreferences() unsafe.Pointer      { return C.driveStandInPreferences() }
func fullScreenAllowed(p unsafe.Pointer) bool { return C.driveFullScreenAllowed(p) != 0 }

//export driveLook
func driveLook() {
	if watched != nil {
		watched.watch()
	}
}

//export driveDisplays
func driveDisplays() {
	if watched != nil {
		watched.displaysChange()
	}
}

var (
	calls   sync.Map // int -> chan answer
	nextID  int
	child   *exec.Cmd
	started = time.Now()
)

type answer struct{ value, problem string }

//export driveDone
func driveDone(call C.int, value, problem *C.char) {
	if ch, ok := calls.LoadAndDelete(int(call)); ok {
		a := answer{}
		if value != nil {
			a.value = C.GoString(value)
		}
		if problem != nil {
			a.problem = C.GoString(problem)
		}
		ch.(chan answer) <- a
	}
}

func say(format string, args ...any) {
	fmt.Printf("%7.2f "+format+"\n", append([]any{time.Since(started).Seconds()}, args...)...)
}

var running = regexp.MustCompile(`is running at http://127\.0\.0\.1:([0-9]+)/`)

// startServer starts the run's own server on the port (0: a free one) and
// returns the port it listens on.
func startServer(program string, port int) (int, error) {
	args := append(strings.Fields(os.Getenv(argsEnv)), "-port", strconv.Itoa(port), "-no-web")
	child = exec.Command(program, args...)
	if home := os.Getenv(homeEnv); home != "" {
		// Nothing of this computer's own settings or state is read.
		child.Env = append(os.Environ(), "HOME="+home, "ASYS_HOME="+filepath.Join(home, "asys"))
	}
	out, err := child.StdoutPipe()
	if err != nil {
		return 0, err
	}
	child.Stderr = os.Stderr
	if err := child.Start(); err != nil {
		return 0, err
	}
	found := make(chan int, 1)
	go func() {
		lines := bufio.NewScanner(out)
		for lines.Scan() {
			if m := running.FindStringSubmatch(lines.Text()); m != nil {
				n, _ := strconv.Atoi(m[1])
				found <- n
			}
		}
	}()
	select {
	case n := <-found:
		return n, nil
	case <-time.After(20 * time.Second):
		return 0, errors.New("the server did not say where it listens")
	}
}

// Stop ends the run's own server, for an exit outside the scenario.
func Stop() { stopServer() }

func stopServer() {
	if child != nil && child.Process != nil {
		_ = child.Process.Signal(os.Interrupt) // a server that is gone takes none
		done := make(chan struct{})
		go func(c *exec.Cmd) { _ = c.Wait(); close(done) }(child) // how it ended does not matter
		select {
		case <-done:
		case <-time.After(5 * time.Second):
			_ = child.Process.Kill() // it may have ended just now
			<-done
		}
		child = nil
	}
}

// Run is one test run. Its methods stand in for what the app a person uses
// does outside its window.
type Run struct {
	file     string // the scenario
	readOnly bool
	window   *mygo.Window
	// handle is the window's NSWindow.
	handle unsafe.Pointer
	out    string
	server string
	port   int
	// quitting keeps the watch from a window that is going away.
	quitting atomic.Bool
	mu       sync.Mutex
	opened   []string
	// shows counts how often the app asked for its window to be shown.
	shows int
	// screen stands in for the screens, from the first time it is asked for.
	screen mygo.Rectangle
	// kept is the remembered window, which the run puts in place itself.
	kept *places
	// placed says that the window is where nobody sees it, ready to draw.
	placed atomic.Bool
	told   atomic.Bool // AppKit tells of the window (beWatched)
	// away is whether the window is ordered out while the displays change,
	// changes counts what is told of them. Main thread only.
	away    bool
	changes int
	// failed counts the expectations that did not hold.
	failed int
	// left, when set, is what the stand-in for Downloads is to hold after a
	// quit during a download.
	left *string
}

// fail notes an expectation that did not hold: the run then ends with 1.
func (r *Run) fail(format string, args ...any) {
	r.failed++
	say("FAIL "+format, args...)
}

// holds waits up to the given time for the expression to be true in the page.
func (r *Run) holds(limit time.Duration, expr string) (bool, string) {
	began := time.Now()
	for {
		a := r.eval("return !!(" + expr + ");")
		if a.value == "true" || a.value == "1" {
			return true, ""
		}
		if time.Since(began) > limit {
			return false, a.problem
		}
		time.Sleep(100 * time.Millisecond)
	}
}

// bounds is the window's size and place, kept and compared under a name.
func (r *Run) bounds(rest string) error {
	f := strings.Fields(rest)
	b := r.window.Bounds()
	now := [4]int{b.X, b.Y, b.Width, b.Height}
	switch {
	case len(f) == 3 && f[0] == "size":
		if got := fmt.Sprintf("%d %d", b.Width, b.Height); got != f[1]+" "+f[2] {
			r.fail("bounds size: %s, want %s %s", got, f[1], f[2])
		} else {
			say("ok bounds size %s", got)
		}
	case len(f) == 2 && f[0] == "keep":
		data, err := json.Marshal(now)
		if err != nil {
			return err
		}
		return os.WriteFile(filepath.Join(r.out, "bounds-"+f[1]+".json"), data, 0o600)
	case len(f) == 2 && f[0] == "is":
		data, err := os.ReadFile(filepath.Join(r.out, "bounds-"+f[1]+".json"))
		var kept [4]int
		if err == nil {
			err = json.Unmarshal(data, &kept)
		}
		if err != nil {
			r.fail("bounds is %s: %v", f[1], err)
		} else if kept != now {
			r.fail("bounds is %s: %v, kept %v", f[1], now, kept)
		} else {
			say("ok bounds are %s %v", f[1], now)
		}
	case len(f) == 1 && f[0] == "filed":
		return r.filed(now)
	default:
		return errors.New("bounds keep <name>, bounds is <name>, bounds size <w> <h> or bounds filed")
	}
	return nil
}

// filed compares the window's remembered place with where it is now.
func (r *Run) filed(now [4]int) error {
	states, err := r.kept.WindowStateStore.LoadWindowStates()
	if err != nil {
		return err
	}
	for _, st := range states { // the app's one window
		if kept := [4]int{st.X, st.Y, st.Width, st.Height}; kept == now {
			say("ok bounds filed %v", now)
			return nil
		}
	}
	r.fail("bounds filed: %v, the window is %v", states, now)
	return nil
}

// files checks what the app, its WebKit processes and its server hold open at
// this moment (openfiles.Check). What was written and closed is not seen.
func (r *Run) files() error {
	u, err := user.Current()
	if err != nil {
		return err
	}
	program, err := os.Executable()
	if err != nil {
		return err
	}
	pids := r.pids()
	if child != nil && child.Process != nil {
		pids = append(pids, strconv.Itoa(child.Process.Pid))
	}
	web := 0
	if m := webContentPattern.FindStringSubmatch(cText(C.drivePids(r.win()))); m != nil {
		web, _ = strconv.Atoi(m[1])
	}
	report := openfiles.Check(command("lsof", "-nP", "-F", "n", "-p", strings.Join(pids, ",")), web, openfiles.Run{
		Home:   os.Getenv("HOME"),
		Folder: filepath.Dir(os.Getenv("HOME")),
		Bundle: filepath.Dir(filepath.Dir(filepath.Dir(program))),
		Person: u.HomeDir,
	})
	for _, path := range report.InHome {
		say("  in the run's home: %s", path)
	}
	for _, problem := range report.Problems {
		r.fail("files: %s", problem)
	}
	if len(report.Problems) == 0 {
		say("ok files: %d processes, %d open paths, %d in the run's home, none elsewhere under the person's", len(pids), report.Open, len(report.InHome))
	}
	return nil
}

// again starts the app a second time. That start is to end by itself, having
// told this one.
func (r *Run) again() error {
	program, err := os.Executable()
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	second := exec.CommandContext(ctx, program)
	// One that stays would run a scenario that is not there, and fail. It
	// gets no server and no window memory of its own.
	second.Env = append(os.Environ(), serverEnv+"=", "ARGUS_WINDOW_FILE=",
		scenarioEnv+"="+filepath.Join(r.out, "no-scenario"))
	if r.port != 0 {
		second.Env = append(second.Env, "ARGUS_UPSTREAM_PORT="+strconv.Itoa(r.port))
	}
	if out, err := second.CombinedOutput(); err != nil {
		r.fail("again: the second start did not end by itself: %v\n%s", err, out)
	} else {
		say("second start ended")
	}
	return nil
}

// saved compares the names in the stand-in for Downloads with the given ones.
func (r *Run) saved(want string) error {
	dir := os.Getenv(savedEnv)
	if dir == "" {
		return errors.New("no folder stands in for Downloads")
	}
	var got string
	for i := 0; i < 50; i++ { // a download is written after the click
		var err error
		if got, err = folder(dir); err != nil {
			return err
		}
		if got == want {
			say("ok saved %s", got)
			return nil
		}
		time.Sleep(100 * time.Millisecond)
	}
	r.fail("saved: %q, want %q", got, want)
	return nil
}

// folder is every name in dir, hidden ones too, with "|" between them.
func folder(dir string) (string, error) {
	entries, err := os.ReadDir(dir)
	var names []string
	for _, e := range entries {
		names = append(names, e.Name())
	}
	return strings.Join(names, "|"), err
}

// quitDownloading waits until a download is being written, then has the run
// quit: what the folder holds after that is looked at by ended.
func (r *Run) quitDownloading(want string) error {
	dir := os.Getenv(savedEnv)
	if dir == "" {
		return errors.New("no folder stands in for Downloads")
	}
	for began := time.Now(); !writing(dir); time.Sleep(100 * time.Millisecond) {
		if time.Since(began) > 5*time.Second {
			return errors.New("no download is being written")
		}
	}
	r.left = &want
	return errQuit
}

// writing reports whether dir holds a part of a download with something in it.
func writing(dir string) bool {
	parts, _ := filepath.Glob(filepath.Join(dir, ".*.part"))
	for _, part := range parts {
		if info, err := os.Stat(part); err == nil && info.Size() > 0 {
			return true
		}
	}
	return false
}

// ended is the run's last word as the app quits. MyGo asks it after the app's
// own OnQuit, which was set first: a download under way is given up by then.
// The run's server still answers, so that nothing else has ended it.
func (r *Run) ended() {
	if r.left == nil {
		// An update quits the app in the middle of its scenario.
		stopServer()
		return
	}
	got, err := folder(os.Getenv(savedEnv))
	stopServer()
	if err != nil || got != *r.left {
		say("FAIL quit during a download: %q, want %q %v", got, *r.left, err)
		os.Exit(1)
	}
	say("ok quit during a download left %s", got)
}

func (r *Run) win() unsafe.Pointer { return r.handle }

func (r *Run) wait(start func(id C.int)) answer {
	nextID++
	ch := make(chan answer, 1)
	calls.Store(nextID, ch)
	start(C.int(nextID))
	select {
	case a := <-ch:
		return a
	case <-time.After(150 * time.Second):
		return answer{problem: "no answer"}
	}
}

func (r *Run) eval(body string) answer {
	cs := C.CString(body)
	defer C.free(unsafe.Pointer(cs))
	return r.wait(func(id C.int) { C.driveEval(r.win(), cs, id) })
}

func cText(p *C.char) string {
	defer C.free(unsafe.Pointer(p))
	return C.GoString(p)
}

var (
	pidPattern        = regexp.MustCompile(`=([0-9]+)`)
	webContentPattern = regexp.MustCompile(`WebContent=([0-9]+)`)
)

// pids is the app's process and the WebKit processes of its web view.
func (r *Run) pids() []string {
	list := []string{strconv.Itoa(os.Getpid())}
	for _, m := range pidPattern.FindAllStringSubmatch(cText(C.drivePids(r.win())), -1) {
		if m[1] != "0" {
			list = append(list, m[1])
		}
	}
	return list
}

func command(name string, args ...string) string {
	b, err := exec.Command(name, args...).CombinedOutput()
	if err != nil {
		return strings.TrimSpace(string(b)) + " (" + err.Error() + ")"
	}
	return strings.TrimSpace(string(b))
}

// cpuSeconds reads ps's "time" column (minutes:seconds, or h:mm:ss).
func cpuSeconds(s string) float64 {
	total := 0.0
	for part := range strings.SplitSeq(s, ":") {
		n, _ := strconv.ParseFloat(part, 64)
		total = total*60 + n
	}
	return total
}

type usage struct {
	name     string
	cpu, rss float64
}

func processes(pids []string) map[string]usage {
	out := map[string]usage{}
	for line := range strings.SplitSeq(command("ps", "-o", "pid=,time=,rss=,comm=", "-p", strings.Join(pids, ",")), "\n") {
		f := strings.Fields(line)
		if len(f) < 4 {
			continue
		}
		rss, _ := strconv.ParseFloat(f[2], 64)
		out[f[0]] = usage{name: filepath.Base(strings.Join(f[3:], " ")), cpu: cpuSeconds(f[1]), rss: rss / 1024}
	}
	return out
}

var footprintLine = regexp.MustCompile(`Footprint: ([0-9.]+) (KB|MB|GB)`)

// footprint is footprint(1)'s number for one process, in MB.
func footprint(pid string) float64 {
	m := footprintLine.FindStringSubmatch(command("footprint", pid))
	if m == nil {
		return -1
	}
	n, _ := strconv.ParseFloat(m[1], 64)
	switch m[2] {
	case "KB":
		n /= 1024
	case "GB":
		n *= 1024
	}
	return n
}

// measure reads CPU time and memory of the app's processes and of the
// compared one over the same stretch. With counting, the page counts its
// animation frames during the stretch (which costs it a little); without, they
// are counted for five seconds afterwards, so the reading itself is left alone.
func (r *Run) measure(label string, seconds int, counting bool) {
	own := r.pids()
	all := own
	other := os.Getenv(compareEnv)
	if other != "" {
		all = append(append([]string{}, own...), other)
	}
	// The process that puts every window on the screen: not the app's, but
	// part of what drawing costs.
	screen := command("pgrep", "-x", "WindowServer")
	all = append(append([]string{}, all...), screen)
	frames := `window.__frames = 0; const step = () => { window.__frames++; window.__raf = requestAnimationFrame(step); }; step(); return document.visibilityState;`
	var visibility answer
	if counting {
		visibility = r.eval(frames)
	}
	load := command("sysctl", "-n", "vm.loadavg")
	before, start := processes(all), time.Now()
	time.Sleep(time.Duration(seconds) * time.Second)
	after, wall := processes(all), time.Since(start).Seconds()
	count := `cancelAnimationFrame(window.__raf); return window.__frames;`
	say("measure %s: %.1f s (load average before %s, after %s)", label, wall, load, command("sysctl", "-n", "vm.loadavg"))
	if counting {
		n := r.eval(count)
		say("  animation frames during the reading: %s (visibility %s)", n.value, visibility.value)
	}
	sum := func(group string, list []string) {
		var cpu, rss, foot float64
		for _, pid := range list {
			a, ok := after[pid]
			if !ok {
				say("  %s pid %s is gone", group, pid)
				continue
			}
			percent := 100 * (a.cpu - before[pid].cpu) / wall
			f := footprint(pid)
			say("  %s pid=%s %s cpu=%.2f%% rss=%.0fMB footprint=%.0fMB", group, pid, a.name, percent, a.rss, f)
			cpu, rss, foot = cpu+percent, rss+a.rss, foot+f
		}
		say("  %s TOTAL cpu=%.2f%% rss=%.0fMB footprint=%.0fMB", group, cpu, rss, foot)
	}
	sum("app", own)
	if other != "" {
		sum("other", []string{other})
	}
	if a, ok := after[screen]; ok {
		say("  WindowServer cpu=%.2f%%", 100*(a.cpu-before[screen].cpu)/wall)
	}
	if !counting {
		// Whether frames run at all while the window is where nobody sees it.
		v := r.eval(frames)
		time.Sleep(5 * time.Second)
		n := r.eval(count)
		say("  animation frames in the 5 s after: %s (visibility %s)", n.value, v.value)
	}
}

// press clicks where the script says, with mouse events sent to the web view.
func (r *Run) press(what, script string, clicks int) {
	a := r.eval(`const p = await (async () => { ` + script + ` })(); if (!p) return null; const top = document.elementFromPoint(p[0], p[1]); return { x: p[0], y: p[1], on: top ? top.tagName + '.' + (top.getAttribute('class') || '') : '' };`)
	var at struct {
		X, Y float64
		On   string
	}
	if err := json.Unmarshal([]byte(a.value), &at); err != nil || (at.X == 0 && at.Y == 0) {
		say("press %s: nothing to press (%s %s)", what, a.value, a.problem)
		return
	}
	C.driveClick(r.win(), C.double(at.X), C.double(at.Y), C.int(clicks))
	say("press %s at %.0f,%.0f on %s", what, at.X, at.Y, at.On)
}

func number(on bool) C.int {
	if on {
		return 1
	}
	return 0
}

var errQuit = errors.New("quit")

func (r *Run) scenario() {
	defer func() {
		// A quit during a download keeps the server until the app has ended
		// what was under way (ended).
		if r.failed > 0 || r.left == nil {
			stopServer()
		}
		if r.failed > 0 {
			say("%d expectation(s) FAILED", r.failed)
			os.Exit(1) // Quit would end with 0
		}
		r.quitting.Store(true)
		mygo.App.Quit()
	}()
	b, err := os.ReadFile(r.file)
	if err != nil {
		r.fail("%v", err)
		return
	}
	for line := range strings.SplitSeq(string(b), "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		if err := r.step(line); err != nil {
			if !errors.Is(err, errQuit) {
				r.fail("%s: %v", line, err)
			}
			return
		}
	}
}

// Prepare readies a test run before the app starts: no Dock icon, and the
// run's own server when it has one.
func Prepare(handler Handler) *Run {
	file := os.Getenv(scenarioEnv)
	if file == "" {
		log.Fatalf("this is the test build: set %s", scenarioEnv)
	}
	mygo.App.SetActivationPolicy(mygo.ActivationPolicyAccessory)
	r := &Run{file: file, out: os.Getenv(outEnv), server: os.Getenv(serverEnv)}
	// Without a server of its own a run only reads: it may be looking at the
	// server in daily use.
	r.readOnly = r.server == ""
	handler.SetReadOnly(r.readOnly)
	if dir := os.Getenv(savedEnv); dir != "" {
		mygo.App.SetPath(mygo.PathDownloads, dir)
	}
	if r.server != "" {
		port, err := startServer(r.server, 0)
		if err != nil {
			stopServer()
			log.Fatal(err)
		}
		r.port = port
		handler.SetPort(port)
	}
	time.AfterFunc(deadline, func() {
		say("the run took too long")
		if child != nil && child.Process != nil {
			_ = child.Process.Kill() // it may have ended just now
		}
		os.Exit(3)
	})
	return r
}

// Port is that of the run's own server, 0 without one.
func (r *Run) Port() int { return r.port }

// Options keeps the window from ever being seen.
func (r *Run) Options(o *mygo.WindowOptions) {
	o.Hidden = true
	o.DisableFocus = true
	o.IgnoreMouseEvents = true
	// The page runs and draws as one in front of someone would.
	o.Page.BackgroundThrottling = mygo.ThrottlingOff
	o.Position = &mygo.Point{X: -30000, Y: -30000}
}

// Open stands in for the browser: it only writes the address down.
func (r *Run) Open(address string) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.opened = append(r.opened, address)
	return nil
}

func (r *Run) addresses() []string {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]string{}, r.opened...)
}

// Areas stands in for the screens: one around wherever the unseen window is
// when it is first asked for, so that filling never brings it onto a real one.
// Main thread only.
func (r *Run) Areas(w *mygo.Window) []mygo.Rectangle {
	if r.screen.Width == 0 {
		b := w.Bounds()
		r.screen = mygo.Rectangle{X: b.X - 100, Y: b.Y - 50, Width: 1900, Height: 1000}
	}
	return []mygo.Rectangle{r.screen}
}

// Show stands in for showing the window: it counts, and a window that was
// placed is ordered in again where it was, unseen. Nothing takes the focus.
func (r *Run) Show(*mygo.Window) {
	r.mu.Lock()
	r.shows++
	r.mu.Unlock()
	if r.placed.Load() && C.driveBack(r.handle) == 0 {
		say("FAIL the window could be seen when shown again")
		stopServer()
		os.Exit(3)
	}
}

func (r *Run) asked() int {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.shows
}

// places reads the remembered window for the run and keeps it from MyGo,
// which would centre a place outside every screen on the person's.
type places struct {
	mygo.WindowStateStore
	read []mygo.WindowState
}

func (p *places) LoadWindowStates() (map[string]mygo.WindowState, error) {
	states, err := p.WindowStateStore.LoadWindowStates()
	for _, st := range states {
		p.read = append(p.read, st)
	}
	return nil, err
}

// Places is the run's memory of the window, kept in store.
func (r *Run) Places(store mygo.WindowStateStore) mygo.WindowStateStore {
	r.kept = &places{WindowStateStore: store}
	return r.kept
}

// Made takes the window as soon as it is made: it is cleared, put where the
// run before left it, watched, and the scenario starts. It is called on the
// main thread.
func (r *Run) Made(w *mygo.Window) {
	r.window = w
	r.handle = C.driveWindow(C.uintptr_t(w.NativeHandle()))
	C.driveUnseen(r.handle)
	if !refuseFullScreen(C.drivePreferences(r.handle)) {
		say("FAIL element full screen cannot be turned off")
		stopServer()
		os.Exit(3)
	}
	say("element full screen: refused in the page")
	for _, st := range r.kept.read {
		w.SetBounds(mygo.Rectangle{X: st.X, Y: st.Y, Width: st.Width, Height: st.Height})
	}
	r.beWatched()
	// Set here, after the app's own OnQuit, so asked after it.
	mygo.App.OnQuit(r.ended)
	go func() {
		for !r.quitting.Load() {
			time.Sleep(watchEvery)
			mygo.RunOnMain(r.watch)
		}
	}()
	say("read only: %v", r.readOnly)
	go r.scenario()
}

// beWatched has AppKit tell of the run's own window from now on, and looks at
// it once. Main thread only.
func (r *Run) beWatched() {
	watched = r
	tellOf(r.handle)
	r.told.Store(true)
	r.watch()
}

// displaysChange orders the window out while a display comes or goes: AppKit
// brings every window that is ordered in and on no screen back to one then. It
// is ordered in again, outside every screen, once they stay as they are. Main
// thread only.
func (r *Run) displaysChange() {
	if r.quitting.Load() || !r.placed.Load() {
		return
	}
	if !r.away && !leave(r) {
		return
	}
	r.away = true
	r.changes++
	told := r.changes
	later(func() {
		if r.quitting.Load() || told != r.changes {
			return
		}
		back := comeBack(r)
		r.away = false
		if !back {
			endSeen()
			return
		}
		say("the displays changed: the window was ordered out meanwhile")
	})
}

// watch ends the run at once when the window has a screen. Main thread only.
func (r *Run) watch() {
	if r.quitting.Load() || !onAScreen(r) {
		return
	}
	endSeen()
}
