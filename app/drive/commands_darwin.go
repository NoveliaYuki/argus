//go:build drive

package drive

/*
#cgo CFLAGS: -x objective-c
#include "drive_darwin.h"
*/
import "C"

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"
	"unsafe"

	"github.com/egoist/mygo"
)

// The commands of a scenario file, one method each (scenarios/README.md).

// verbs finds a command's method by its name. It is filled at start: "play"
// runs commands itself.
var verbs map[string]func(r *Run, verb, rest string) error

func init() {
	verbs = map[string]func(r *Run, verb, rest string) error{
		"sleep": (*Run).sleepStep, "say": (*Run).sayStep, "place": (*Run).placeStep, "hide": (*Run).hideStep,
		"unhide": (*Run).unhideStep, "focusweb": (*Run).focuswebStep, "responder": (*Run).responderStep,
		"keyview": (*Run).keyviewStep, "key": (*Run).keyStep, "type": (*Run).typeStep, "report": (*Run).reportStep,
		"js": (*Run).jsStep, "jsfile": (*Run).jsStep, "wait": (*Run).waitStep, "load": (*Run).loadStep,
		"expect": (*Run).expectStep, "expectopened": (*Run).expectopenedStep, "expectkey": (*Run).expectkeyStep,
		"bounds": (*Run).boundsStep, "resize": (*Run).resizeStep, "asked": (*Run).askedStep, "drags": (*Run).dragsStep,
		"zoomguard": (*Run).zoomguardStep, "zooms": (*Run).zoomsStep, "saved": (*Run).savedStep,
		"unseen": (*Run).unseenStep, "shot": (*Run).shotStep, "layers": (*Run).layersStep,
		"density": (*Run).densityStep, "click": (*Run).clickStep, "dblclick": (*Run).clickStep,
		"press": (*Run).pressStep, "dblpress": (*Run).pressStep, "dblat": (*Run).dblatStep, "menu": (*Run).menuStep,
		"opened": (*Run).openedStep, "pids": (*Run).pidsStep, "memory": (*Run).memoryStep, "hidden": (*Run).hiddenStep,
		"shown": (*Run).shownStep, "close": (*Run).closeStep, "again": (*Run).againStep, "dock": (*Run).dockStep,
		"files": (*Run).filesStep, "sockets": (*Run).socketsStep, "windows": (*Run).windowsStep,
		"measure": (*Run).measureStep, "sample": (*Run).sampleStep, "server": (*Run).serverStep,
		"play": (*Run).playStep, "publish": (*Run).publishStep, "unpublish": (*Run).unpublishStep, "quit": (*Run).quitStep, "quitdownloading": (*Run).quitdownloadingStep,
	}
}

// step runs one line of a scenario: a command and what follows it.
func (r *Run) step(line string) error {
	verb, rest, _ := strings.Cut(line, " ")
	run, ok := verbs[verb]
	if !ok {
		return fmt.Errorf("unknown command %q", verb)
	}
	return run(r, verb, strings.TrimSpace(rest))
}

func (r *Run) sleepStep(_, rest string) error {
	s, err := strconv.ParseFloat(rest, 64)
	if err != nil {
		return err
	}
	time.Sleep(time.Duration(s * float64(time.Second)))
	return nil
}

func (r *Run) sayStep(_, rest string) error {
	say("-- %s", rest)
	return nil
}

// Never without the watch on it.
func (r *Run) placeStep(_, _ string) error {
	if !r.told.Load() || C.drivePlace(r.win()) == 0 {
		say("FAIL the window could not be placed where nobody sees it")
		stopServer()
		os.Exit(3)
	}
	r.placed.Store(true)
	say("placed")
	return nil
}

func (r *Run) hideStep(_, _ string) error {
	C.driveHidden(r.win(), 1)
	say("hidden")
	return nil
}

func (r *Run) unhideStep(_, _ string) error {
	C.driveHidden(r.win(), 0)
	say("no longer hidden")
	return nil
}

func (r *Run) focuswebStep(_, _ string) error {
	C.driveFocusWeb(r.win())
	say("the web view was named first responder")
	return nil
}

// responder [class]: says the class, or fails unless it is that one
func (r *Run) responderStep(_, rest string) error {
	got := cText(C.driveResponder(r.win()))
	if rest != "" && got != rest {
		r.fail("first responder: %s, want %s", got, rest)
	} else {
		say("first responder: %s", got)
	}
	return nil
}

func (r *Run) keyviewStep(_, _ string) error {
	if C.driveKeyView(r.win()) == 0 {
		r.fail("keyview: the web view did not take the keyboard")
	} else {
		say("the key view loop gave the web view the keyboard")
	}
	return nil
}

// key on, key off: the window comes to the front, and leaves it
func (r *Run) keyStep(_, rest string) error {
	if rest != "off" && rest != "on" {
		return errors.New("key on|off")
	}
	on := 0
	if rest == "on" {
		on = 1
	}
	C.driveKey(r.win(), C.int(on))
	say("key %s", rest)
	return nil
}

// type tab, backtab, enter, esc, down or cmd-comma: one key, sent to the web view
// (NSEventModifierFlagShift and NSEventModifierFlagCommand)
func (r *Run) typeStep(_, rest string) error {
	k, ok := map[string][3]int{"tab": {48, '\t', 0}, "backtab": {48, 0x19, 1 << 17}, "enter": {36, '\r', 0}, "esc": {53, 0x1b, 0}, "down": {125, 0xF701, 1<<21 | 1<<23}, "cmd-comma": {43, ',', 1 << 20}}[rest]
	if !ok {
		return errors.New("type tab, backtab, enter, esc, down or cmd-comma")
	}
	C.driveType(r.win(), C.int(k[0]), C.int(k[1]), C.int(k[2]))
	say("type %s", rest)
	return nil
}

func (r *Run) reportStep(_, _ string) error {
	say("%s", cText(C.driveReport(r.win())))
	for _, s := range mygo.Screen.Displays() {
		say("work area of the app's screen: %+v", s.WorkArea)
	}
	say("window bounds: %+v", r.window.Bounds())
	return nil
}

func (r *Run) jsStep(verb, rest string) error {
	body := rest
	if verb == "jsfile" {
		b, err := os.ReadFile(filepath.Join(filepath.Dir(os.Getenv(scenarioEnv)), rest))
		if err != nil {
			return err
		}
		body = string(b)
	}
	a := r.eval(body)
	if a.problem != "" {
		say("%s %s: ERROR %s", verb, rest, a.problem)
		return nil
	}
	if verb == "jsfile" {
		say("%s: %s", rest, a.value)
	} else {
		say("js: %s", a.value)
	}
	return nil
}

// wait <seconds> <expression>
func (r *Run) waitStep(_, rest string) error {
	sec, expr, _ := strings.Cut(rest, " ")
	s, err := strconv.ParseFloat(sec, 64)
	if err != nil {
		return err
	}
	began := time.Now()
	for {
		a := r.eval("return !!(" + expr + ");")
		if a.value == "true" || a.value == "1" {
			say("wait ok after %.2f s: %s", time.Since(began).Seconds(), expr)
			break
		}
		if time.Since(began) > time.Duration(s*float64(time.Second)) {
			say("wait TIMED OUT: %s %s", expr, a.problem)
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	return nil
}

// load <address>: a navigation the page did not start, as a dropped
// file or the app's own code would make one
func (r *Run) loadStep(_, rest string) error {
	cs := C.CString(rest)
	defer C.free(unsafe.Pointer(cs))
	C.driveLoad(r.win(), cs)
	say("load %s", rest)
	return nil
}

// expect <seconds> <expression>
func (r *Run) expectStep(_, rest string) error {
	sec, expr, _ := strings.Cut(rest, " ")
	s, err := strconv.ParseFloat(sec, 64)
	if err != nil {
		return err
	}
	if ok, problem := r.holds(time.Duration(s*float64(time.Second)), expr); ok {
		say("ok %s", expr)
	} else {
		r.fail("expect %s %s", expr, problem)
	}
	return nil
}

// expectopened <JSON list>: exactly what the browser was handed
func (r *Run) expectopenedStep(_, rest string) error {
	var list bytes.Buffer
	enc := json.NewEncoder(&list)
	enc.SetEscapeHTML(false) // so an address reads as it is
	if err := enc.Encode(r.addresses()); err != nil {
		return err
	}
	if got := strings.TrimSpace(list.String()); got != rest {
		r.fail("opened: %s, want %s", got, rest)
	} else {
		say("ok opened %s", got)
	}
	return nil
}

// expectkey <modifiers> <key> <title>: the item's key in the menu bar
func (r *Run) expectkeyStep(_, rest string) error {
	f := strings.SplitN(rest, " ", 3)
	if len(f) != 3 {
		return errors.New("expectkey needs modifiers, a key and a title")
	}
	cs := C.CString(f[2])
	defer C.free(unsafe.Pointer(cs))
	if got := cText(C.driveMenuKey(cs)); got != f[0]+" "+f[1] {
		r.fail("key of %s: %q, want %q", f[2], got, f[0]+" "+f[1])
	} else {
		say("ok key of %s: %s", f[2], got)
	}
	return nil
}

func (r *Run) boundsStep(_, rest string) error {
	return r.bounds(rest)
}

// resize <w> <h>: the window's size, where it is
func (r *Run) resizeStep(_, rest string) error {
	var w, h int
	if _, err := fmt.Sscanf(rest, "%d %d", &w, &h); err != nil {
		return errors.New("resize <w> <h>")
	}
	b := r.window.Bounds()
	r.window.SetBounds(mygo.Rectangle{X: b.X, Y: b.Y, Width: w, Height: h})
	say("resized to %d %d", w, h)
	return nil
}

// asked <n>: how often the app asked for its window to be shown, at
// its start and at a second one. The window is not shown for it.
func (r *Run) askedStep(_, rest string) error {
	want, err := strconv.Atoi(rest)
	if err != nil {
		return err
	}
	for began := time.Now(); r.asked() < want && time.Since(began) < 5*time.Second; time.Sleep(100 * time.Millisecond) {
	}
	if got := r.asked(); got != want {
		r.fail("asked to show: %d times, want %d", got, want)
	} else {
		say("ok asked to show %d times", got)
	}
	return nil
}

// drags <n>: how often a drag of the window was asked for since the last
func (r *Run) dragsStep(_, rest string) error {
	want, err := strconv.Atoi(rest)
	if err != nil {
		return err
	}
	if got := int(C.driveDrags()); got != want {
		r.fail("drags: %d, want %d", got, want)
	} else {
		say("ok drags %d", got)
	}
	return nil
}

// zoomguard off|on: whether a zoom or minimise asked of the window acts
func (r *Run) zoomguardStep(_, rest string) error {
	if rest != "off" && rest != "on" {
		return errors.New("zoomguard off|on")
	}
	on := 0
	if rest == "on" {
		on = 1
	}
	C.driveZoomGuard(C.int(on))
	say("zoom guard %s", rest)
	return nil
}

// zooms <n>: how often a zoom or minimise was asked for since the last
func (r *Run) zoomsStep(_, rest string) error {
	want, err := strconv.Atoi(rest)
	if err != nil {
		return err
	}
	if got := int(C.driveZooms()); got != want {
		r.fail("zooms: %d, want %d", got, want)
	} else {
		say("ok zooms %d", got)
	}
	return nil
}

// saved <name|name|...>: the files in the stand-in for Downloads
func (r *Run) savedStep(_, rest string) error {
	return r.saved(rest)
}

func (r *Run) unseenStep(_, _ string) error {
	report := cText(C.driveReport(r.win()))
	if !strings.Contains(report, "onAScreen=0") || !strings.Contains(report, "key=0") || !strings.Contains(report, "appActive=0") {
		r.fail("the window can be seen: %s", report)
	} else {
		say("ok unseen")
	}
	return nil
}

func (r *Run) shotStep(_, rest string) error {
	path := filepath.Join(r.out, rest+".png")
	cs := C.CString(path)
	defer C.free(unsafe.Pointer(cs))
	a := r.wait(func(id C.int) { C.driveShot(r.win(), cs, id) })
	say("shot %s %s %s", rest, a.value, a.problem)
	return nil
}

// layers: the web view's layers as the screen gets them, as window.__layers
func (r *Run) layersStep(_, _ string) error {
	if a := r.eval("window.__layers = " + cText(C.driveLayers(r.win())) + "; return null;"); a.problem != "" {
		r.fail("layers: %s", a.problem)
	}
	return nil
}

// density <1|2|0>: the pixels a point of the screen, 0 for the screen's own
func (r *Run) densityStep(_, rest string) error {
	n, err := strconv.ParseFloat(rest, 64)
	if err != nil {
		return err
	}
	if C.driveDensity(r.win(), C.double(n)) == 0 {
		r.fail("density: this system cannot set it")
	} else {
		say("density %s", rest)
	}
	return nil
}

// click <css selector>: a real mouse press at the element's middle
func (r *Run) clickStep(verb, rest string) error {
	n := 1
	if verb == "dblclick" {
		n = 2
	}
	r.press(rest, `const e = document.querySelector(`+strconv.Quote(rest)+`); if (!e) return null; const b = e.getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2];`, n)
	return nil
}

// press <file>: the file's script returns the point [x, y] to press
func (r *Run) pressStep(verb, rest string) error {
	b, err := os.ReadFile(filepath.Join(filepath.Dir(os.Getenv(scenarioEnv)), rest))
	if err != nil {
		return err
	}
	n := 1
	if verb == "dblpress" {
		n = 2
	}
	r.press(rest, string(b), n)
	return nil
}

// dblat <x> <y>: a double-click at that point of the page
func (r *Run) dblatStep(_, rest string) error {
	x, y, _ := strings.Cut(rest, " ")
	r.press(rest, "return ["+x+", "+y+"];", 2)
	return nil
}

// menu <title>: does what choosing that menu item does
// An item may show the window.
func (r *Run) menuStep(_, rest string) error {
	if !r.placed.Load() {
		return errors.New("menu needs place first")
	}
	cs := C.CString(rest)
	defer C.free(unsafe.Pointer(cs))
	if C.driveMenu(cs) == 0 {
		r.fail("menu %s: no such item", rest)
	} else {
		say("menu %s", rest)
	}
	return nil
}

func (r *Run) openedStep(_, _ string) error {
	say("opened: %q", r.addresses())
	return nil
}

func (r *Run) pidsStep(_, _ string) error {
	say("app=%d %s", os.Getpid(), cText(C.drivePids(r.win())))
	mine := int(C.driveResponsible(C.int(os.Getpid())))
	var same []string
	for line := range strings.SplitSeq(command("ps", "-axo", "pid=,comm="), "\n") {
		f := strings.Fields(line)
		if len(f) >= 2 && strings.Contains(line, "com.apple.WebKit") {
			pid, _ := strconv.Atoi(f[0])
			if int(C.driveResponsible(C.int(pid))) == mine {
				same = append(same, f[0]+":"+filepath.Base(f[len(f)-1]))
			}
		}
	}
	say("responsible pid of the app=%d; WebKit processes with the same: %s", mine, strings.Join(same, " "))
	return nil
}

// What each process's footprint is made of.
func (r *Run) memoryStep(_, _ string) error {
	for _, pid := range r.pids() {
		say("%s", command("footprint", pid))
	}
	return nil
}

func (r *Run) hiddenStep(_, _ string) error {
	if C.driveShown(r.win()) != 0 {
		r.fail("hidden: the window is shown")
	} else {
		say("ok hidden")
	}
	return nil
}

func (r *Run) shownStep(_, _ string) error {
	for began := time.Now(); C.driveShown(r.win()) == 0; time.Sleep(100 * time.Millisecond) {
		if time.Since(began) > 5*time.Second {
			r.fail("shown: the window is hidden")
			return nil
		}
	}
	say("ok shown")
	return nil
}

func (r *Run) closeStep(_, _ string) error {
	C.driveClose(r.win())
	say("close button")
	return nil
}

func (r *Run) againStep(_, _ string) error {
	return r.again()
}

func (r *Run) dockStep(_, _ string) error {
	C.driveReopen()
	say("dock icon clicked")
	return nil
}

func (r *Run) filesStep(_, _ string) error {
	return r.files()
}

func (r *Run) socketsStep(_, _ string) error {
	say("sockets of the app and its WebKit processes:\n%s", command("lsof", "-nP", "-a", "-i", "-p", strings.Join(r.pids(), ",")))
	return nil
}

func (r *Run) windowsStep(_, rest string) error {
	pid := os.Getpid()
	if rest == "other" {
		pid, _ = strconv.Atoi(os.Getenv(compareEnv))
	}
	say("windows of %s: %s", rest, cText(C.driveWindows(C.int(pid))))
	return nil
}

// measure <label> <seconds> [counting]
func (r *Run) measureStep(_, rest string) error {
	f := strings.Fields(rest)
	if len(f) < 2 {
		return errors.New("measure needs a label and seconds")
	}
	s, err := strconv.Atoi(f[1])
	if err != nil {
		return err
	}
	r.measure(f[0], s, len(f) > 2 && f[2] == "counting")
	return nil
}

// sample <seconds>: where the web view's processes spend their time.
func (r *Run) sampleStep(_, rest string) error {
	for _, pid := range r.pids()[1:] {
		path := filepath.Join(r.out, "sample-"+filepath.Base(processes([]string{pid})[pid].name)+".txt")
		command("sample", pid, rest, "-file", path)
		say("sampled %s", filepath.Base(path))
	}
	return nil
}

func (r *Run) serverStep(_, rest string) error {
	if r.server == "" {
		return errors.New("no server of this run")
	}
	if rest == "stop" {
		stopServer()
		say("server stopped")
	} else {
		if _, err := startServer(r.server, r.port); err != nil {
			return err
		}
		say("server started again on the same port")
	}
	return nil
}

func (r *Run) playStep(_, _ string) error {
	return r.play()
}

func (r *Run) quitStep(_, _ string) error {
	return errQuit
}

// quitdownloading <name|name|...>: quits while a download is being
// written; the stand-in for Downloads then holds these files only
func (r *Run) quitdownloadingStep(_, rest string) error {
	return r.quitDownloading(rest)
}

// publish <name>: puts the releases of that folder of ARGUS_RELEASES into
// ARGUS_FEED, the folder the run's server serves, the manifest last
func (r *Run) publishStep(_, rest string) error {
	from, to := os.Getenv("ARGUS_RELEASES"), os.Getenv("ARGUS_FEED")
	if from == "" || to == "" || rest == "" {
		return errors.New("publish <name> needs ARGUS_RELEASES and ARGUS_FEED")
	}
	files, err := filepath.Glob(filepath.Join(from, rest, "*"))
	if err != nil || len(files) == 0 {
		return fmt.Errorf("nothing to publish in %s: %v", rest, err)
	}
	manifest := func(f string) int {
		if filepath.Ext(f) == ".json" {
			return 1
		}
		return 0
	}
	slices.SortStableFunc(files, func(a, b string) int { return manifest(a) - manifest(b) })
	for _, file := range files {
		b, err := os.ReadFile(file)
		if err != nil {
			return err
		}
		if err := os.WriteFile(filepath.Join(to, filepath.Base(file)), b, 0o600); err != nil {
			return err
		}
	}
	say("published %s", rest)
	return nil
}

// unpublish: takes the manifests out of ARGUS_FEED, which leaves a folder
// with nothing released.
func (r *Run) unpublishStep(string, string) error {
	manifests, err := filepath.Glob(filepath.Join(os.Getenv("ARGUS_FEED"), "update-*.json"))
	if err != nil || os.Getenv("ARGUS_FEED") == "" || len(manifests) == 0 {
		return fmt.Errorf("no manifest to take out: %v", err)
	}
	for _, manifest := range manifests {
		if err := os.Remove(manifest); err != nil {
			return err
		}
	}
	return nil
}

// play runs the page's own list of steps (window.__play, an async generator):
// the page finds each spot and looks at what came of it, and the mouse events
// are sent from here, to the web view. A step is {press: [x, y]}, {shot: name},
// {say: text}, {ok: text} or {fail: text}, or one of those below.
func (r *Run) play() error {
	for {
		a := r.eval(`const s = await window.__play.next(); return s.done ? null : s.value;`)
		if a.problem != "" {
			return errors.New(a.problem)
		}
		if a.value == "null" {
			return nil
		}
		var step played
		if err := json.Unmarshal([]byte(a.value), &step); err != nil {
			return fmt.Errorf("step %s: %w", a.value, err)
		}
		if err := r.perform(step, a.value); err != nil {
			return err
		}
	}
}

// played is one step of the page's list.
type played struct {
	Press []float64
	// {down: [x, y]} and {up: [x, y]} are the halves of a press; with
	// {held: true} a button is down while the event is sent.
	Down, Up []float64
	Held     bool
	// Gestures, one event each 16 ms: {move: [x1, y1, x2, y2, steps]},
	// {drag: the same}, {wheel: [x, y, dx, dy, steps]} and
	// {pinch: [x, y, each, steps]}; {menu: title} is the menu command.
	Move, Drag, Wheel, Pinch []float64
	// {flick: [x, y, dx, dy, steps]} is two fingers that flick, with the run-out.
	Flick []float64
	Menu  string
	// {double: [x, y]} is a double-click; {row: text} prints a reading
	// with the machine's load beside it.
	Double []float64
	Row    string
	// {layers: true} is the layers command, {density: n} the density one,
	// {resize: [w, h]} the resize one.
	Layers              bool
	Density             *float64
	Resize              []int
	Shot, Say, Ok, Fail string
}

// perform does one step; value is its text, for the error of an unknown one.
func (r *Run) perform(step played, value string) error {
	if r.mouse(step) {
		return nil
	}
	if line := step.windowCommand(); line != "" {
		return r.step(line)
	}
	switch {
	case step.Row != "":
		say("ROW %s LOAD %s", step.Row, command("sysctl", "-n", "vm.loadavg"))
	case step.Menu != "":
		return r.step("menu " + step.Menu)
	case step.Shot != "":
		return r.step("shot " + step.Shot)
	case step.Say != "":
		say("-- %s", step.Say)
	case step.Ok != "":
		say("ok %s", step.Ok)
	case step.Fail != "":
		r.fail("%s", step.Fail)
	default:
		return fmt.Errorf("unknown step %s", value)
	}
	return nil
}

// windowCommand is the command line of a step that changes what the window
// shows; "" for another step.
func (s played) windowCommand() string {
	switch {
	case s.Layers:
		return "layers"
	case s.Density != nil:
		return fmt.Sprintf("density %g", *s.Density)
	case len(s.Resize) == 2:
		return fmt.Sprintf("resize %d %d", s.Resize[0], s.Resize[1])
	}
	return ""
}

// mouse sends the mouse events of a step that has them, and reports whether it
// had.
func (r *Run) mouse(step played) bool {
	switch {
	case len(step.Press) == 2:
		C.driveClick(r.win(), C.double(step.Press[0]), C.double(step.Press[1]), 1)
	case len(step.Down) == 2:
		C.driveButton(r.win(), C.double(step.Down[0]), C.double(step.Down[1]), 1, number(step.Held))
	case len(step.Up) == 2:
		C.driveButton(r.win(), C.double(step.Up[0]), C.double(step.Up[1]), 0, number(step.Held))
	case len(step.Move) == 5:
		m := step.Move
		C.drivePointer(r.win(), C.double(m[0]), C.double(m[1]), C.double(m[2]), C.double(m[3]), C.int(m[4]), 0)
	case len(step.Drag) == 5:
		m := step.Drag
		C.drivePointer(r.win(), C.double(m[0]), C.double(m[1]), C.double(m[2]), C.double(m[3]), C.int(m[4]), 1)
	case len(step.Wheel) == 5:
		m := step.Wheel
		C.driveWheel(r.win(), C.double(m[0]), C.double(m[1]), C.int(m[2]), C.int(m[3]), C.int(m[4]))
	case len(step.Flick) == 5:
		m := step.Flick
		C.driveFlick(r.win(), C.double(m[0]), C.double(m[1]), C.int(m[2]), C.int(m[3]), C.int(m[4]))
	case len(step.Pinch) == 4:
		m := step.Pinch
		C.drivePinch(r.win(), C.double(m[0]), C.double(m[1]), C.double(m[2]), C.int(m[3]))
	case len(step.Double) == 2:
		C.driveClick(r.win(), C.double(step.Double[0]), C.double(step.Double[1]), 2)
	default:
		return false
	}
	return true
}
