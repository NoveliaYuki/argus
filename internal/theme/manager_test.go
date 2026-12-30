package theme

import (
	"bytes"
	"log"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

// touch rewrites a file and moves its time on, so that a look notices it
// whatever the file system's time resolution.
func touch(t *testing.T, path, text string) {
	t.Helper()
	st, err := os.Stat(path)
	if err := os.WriteFile(path, []byte(text), 0o644); err != nil {
		t.Fatal(err)
	}
	mod := time.Now().Add(time.Hour)
	if err == nil && !st.ModTime().Before(mod) {
		mod = st.ModTime().Add(time.Second)
	}
	if err := os.Chtimes(path, mod, mod); err != nil {
		t.Fatal(err)
	}
}

type clock struct {
	mu sync.Mutex
	t  time.Time
}

func (c *clock) now() time.Time { c.mu.Lock(); defer c.mu.Unlock(); return c.t }
func (c *clock) add(d time.Duration) {
	c.mu.Lock()
	c.t = c.t.Add(d)
	c.mu.Unlock()
}

// A folder pack is loaded at once, and an unchanged one is left alone.
func TestManagerLoadsAFolderPack(t *testing.T) {
	dir := writePack(t, packFiles(baseTheme()))
	clk := &clock{t: time.Unix(1_800_000_000, 0)}
	m := NewManager(Source{Dir: dir, Shown: "~/my-pack"}, ManagerOptions{Now: clk.now})
	first := m.Info()
	if first.Problem != "" || first.Name != "Test pack" || first.Builtin != "" || first.ID == "" {
		t.Fatalf("info %+v", first)
	}
	if m.Check() {
		t.Error("nothing changed, but Check reports a change")
	}
}

// A folder pack is read again when a file changes; a broken change keeps the
// last good pack and reports the problem until the pack is whole again.
func TestManagerPicksUpChanges(t *testing.T) {
	dir := writePack(t, packFiles(baseTheme()))
	clk := &clock{t: time.Unix(1_800_000_000, 0)}
	var logs bytes.Buffer
	m := NewManager(Source{Dir: dir, Shown: "~/my-pack"}, ManagerOptions{Now: clk.now, Log: log.New(&logs, "", 0)})
	first := m.Info()

	// A valid change is picked up and the id changes.
	touch(t, filepath.Join(dir, "items", "hat.svg"), strings.Replace(hatSVG, "77.6", "70", 1))
	if m.Check() {
		t.Error("looked again within a second")
	}
	clk.add(time.Second)
	if !m.Check() {
		t.Fatal("the changed drawing was not picked up")
	}
	second := m.Info()
	if second.ID == first.ID || second.Problem != "" {
		t.Errorf("after a change: %+v", second)
	}
	if !strings.Contains(m.Current().Drawings["items/hat.svg"], "70 32 Z") {
		t.Error("the new drawing is not served")
	}

	// An invalid change keeps the last good pack and reports the problem.
	th := baseTheme()
	th["items"].(map[string]any)["hat"].(map[string]any)["parts"] = []any{map[string]any{"drawing": "items/missing.svg"}}
	touch(t, filepath.Join(dir, "theme.json"), packFiles(th)["theme.json"])
	clk.add(time.Second)
	if !m.Check() {
		t.Fatal("the broken pack went unnoticed")
	}
	third := m.Info()
	if third.ID != second.ID || !strings.Contains(third.Problem, `"items/missing.svg" is not in the pack`) {
		t.Errorf("broken: %+v", third)
	}
	if n := m.Notice(); !strings.HasPrefix(n, "The theme in ~/my-pack has a problem: theme.json: items.hat.parts[0].drawing:") || !strings.HasSuffix(n, "The last good version is shown.") {
		t.Errorf("notice %q", n)
	}
	if len(m.Problems()) != 1 {
		t.Errorf("problems %v", m.Problems())
	}

	// The missing file appears: the pack is whole again and the problem
	// clears (the file it named was watched while missing).
	checkRepair(t, m, clk, dir, second)
	if !strings.Contains(logs.String(), "has a problem") {
		t.Errorf("log: %s", logs.String())
	}
}

// checkRepair adds the file the broken pack named and expects the pack back.
func checkRepair(t *testing.T, m *Manager, clk *clock, dir string, broken Info) {
	t.Helper()
	writeFile(t, filepath.Join(dir, "items", "missing.svg"), hatSVG)
	clk.add(time.Second)
	if !m.Check() {
		t.Fatal("the fix went unnoticed")
	}
	fourth := m.Info()
	if fourth.Problem != "" || m.Notice() != "" || fourth.ID == broken.ID {
		t.Errorf("fixed: %+v", fourth)
	}
}

func TestManagerFallsBackAndSwitches(t *testing.T) {
	dir := writePack(t, map[string]string{"theme.json": "{"})
	m := NewManager(Source{Dir: dir}, ManagerOptions{})
	info := m.Info()
	if info.Builtin != BuiltinDefault || info.Name != "Default" || !strings.Contains(info.Problem, "theme.json: ends too early") {
		t.Fatalf("start with a broken pack: %+v", info)
	}
	if !strings.HasPrefix(m.Notice(), "The theme in "+dir+" has a problem") {
		t.Errorf("notice %q", m.Notice())
	}
	// The configuration chooses the example: loaded by the next Check.
	m.SetSource(Source{Builtin: BuiltinExample})
	if m.Info().Builtin != BuiltinDefault {
		t.Error("SetSource loaded at once")
	}
	if !m.Check() {
		t.Fatal("the new source was not loaded")
	}
	if info := m.Info(); info.Builtin != BuiltinExample || info.Problem != "" {
		t.Errorf("example: %+v", info)
	}
	// A folder that does not exist keeps the example in use.
	m.SetSource(Source{Dir: filepath.Join(dir, "nowhere"), Shown: "~/nowhere"})
	m.Check()
	if info := m.Info(); info.Builtin != BuiltinExample || !strings.Contains(info.Problem, "there is no theme folder") {
		t.Errorf("missing folder: %+v", info)
	}
	if !strings.HasPrefix(m.Notice(), "The theme in ~/nowhere has a problem") {
		t.Errorf("notice %q", m.Notice())
	}
	// Back to the default.
	m.SetSource(Source{})
	m.Check()
	if info := m.Info(); info.Builtin != BuiltinDefault || info.Problem != "" {
		t.Errorf("default: %+v", info)
	}
	// A built-in pack is never looked at again.
	if m.Check() {
		t.Error("a built-in pack changed")
	}
}

func TestManagerIsSafeForConcurrentUse(t *testing.T) {
	dir := writePack(t, packFiles(baseTheme()))
	m := NewManager(Source{Dir: dir}, ManagerOptions{MinInterval: time.Nanosecond})
	var wg sync.WaitGroup
	for i := 0; i < 4; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			for j := 0; j < 20; j++ {
				switch i {
				case 0:
					m.Check()
				case 1:
					_ = m.Current().Bundle()
				case 2:
					_ = m.Info()
				case 3:
					if j%5 == 0 {
						m.SetSource(Source{Dir: dir})
					}
				}
			}
		}(i)
	}
	wg.Wait()
}
