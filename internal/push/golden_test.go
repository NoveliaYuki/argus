package push

import (
	"bytes"
	"flag"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"agentmonitor/internal/filewatch"
)

// updateGolden writes the golden files anew. They hold what this package
// answered before its functions were cut: write them again only for a change
// of behaviour that is meant.
var updateGolden = flag.Bool("update-golden", false, "write the golden files anew")

func sameAsGolden(t *testing.T, name string, got []byte) {
	t.Helper()
	path := filepath.Join("testdata", name)
	if *updateGolden {
		must(t, os.MkdirAll("testdata", 0o755))
		must(t, os.WriteFile(path, got, 0o644))
		return
	}
	want, err := os.ReadFile(path)
	must(t, err)
	if !bytes.Equal(got, want) {
		t.Errorf("%s differs:\n%s", name, got)
	}
}

func must(t testing.TB, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

// invented makes a home of invented files under root.
func invented(t testing.TB, root string, files ...string) {
	t.Helper()
	for _, f := range files {
		p := filepath.Join(root, f)
		must(t, os.MkdirAll(filepath.Dir(p), 0o755))
		if !strings.HasSuffix(f, "/") {
			must(t, os.WriteFile(p, []byte("x"), 0o644))
		}
	}
}

// tellSeen tells what a look holds, without times and sizes.
func tellSeen(root string, s seen) string {
	var out []string
	for _, p := range slices.Sorted(maps.Keys(s.files)) {
		size := ""
		if f := strings.Fields(s.files[p]); len(f) == 2 {
			size = ":" + f[1]
		}
		rel := strings.TrimPrefix(p, root)
		out = append(out, rel+size)
	}
	var subs []string
	for _, p := range slices.Sorted(maps.Keys(s.subs)) {
		subs = append(subs, strings.TrimPrefix(p, root)+"="+s.subs[p])
	}
	return fmt.Sprintf("files %v subs %v", out, subs)
}

func TestNoticesAnswerTheSame(t *testing.T) {
	cases := []struct {
		name string
		do   func(t *testing.T, root string)
		said []notice // dirs relative to the root
	}{
		{"nothing said", nil, nil},
		{"an unknown folder", nil, []notice{{"elsewhere", "a"}}},
		{"a listed name, rewritten", func(t *testing.T, r string) { invented(t, r, "store/a.md") }, []notice{{"store", "a.md"}}},
		{"a listed name that went", func(t *testing.T, r string) { must(t, os.Remove(filepath.Join(r, "store/a.md"))) }, []notice{{"store", "a.md"}}},
		{"a new name", func(t *testing.T, r string) { invented(t, r, "store/c.md") }, []notice{{"store", "c.md"}}},
		{"a hidden name", func(t *testing.T, r string) { invented(t, r, "store/.lock") }, []notice{{"store", ".lock"}}},
		{"a folder under a name", func(t *testing.T, r string) { invented(t, r, "store/new/") }, []notice{{"store", "new"}}},
		{"a link", func(t *testing.T, r string) { must(t, os.Symlink("a.md", filepath.Join(r, "store/l.md"))) }, []notice{{"store", "l.md"}}},
		{"an empty wal", func(t *testing.T, r string) { must(t, os.WriteFile(filepath.Join(r, "db/i.db-wal"), nil, 0o644)) }, []notice{{"db", "i.db-wal"}}},
		{"an unlisted name of a named folder", nil, []notice{{"db", "other"}}},
		{"a named folder itself", nil, []notice{{"db", ""}}},
		{"a whole folder, nothing new", nil, []notice{{"store", ""}}},
		{"a whole folder, a file came", func(t *testing.T, r string) { invented(t, r, "store/d.md") }, []notice{{"store", ""}}},
		{"a whole folder, a file went", func(t *testing.T, r string) { must(t, os.Remove(filepath.Join(r, "store/b.md"))) }, []notice{{"store", ""}}},
		{"a whole folder, a folder came", func(t *testing.T, r string) { invented(t, r, "store/deeper/") }, []notice{{"store", ""}}},
		{"a whole folder that went", func(t *testing.T, r string) { must(t, os.RemoveAll(filepath.Join(r, "store"))) }, []notice{{"store", ""}}},
	}
	var out bytes.Buffer
	for _, tc := range cases {
		root := t.TempDir() + string(filepath.Separator)
		invented(t, root, "store/a.md", "store/b.md", "store/sub/n.md", "db/i.db")
		folders := listFolders([]string{filepath.Join(root, "store"), filepath.Join(root, "db/i.db"), filepath.Join(root, "db/i.db-wal")})
		s := lookAt(folders)
		if tc.do != nil {
			tc.do(t, root)
		}
		said := map[notice]bool{}
		for _, n := range tc.said {
			said[notice{filepath.Join(root, n.dir), n.name}] = true
		}
		relist, all := s.update(folders, said)
		fmt.Fprintf(&out, "## %s\nrelist %v all %v\n%s\n", tc.name, relist, all, tellSeen(root, s))
	}
	// Past the bound of one folder a file has no notice of its own.
	root := t.TempDir() + string(filepath.Separator)
	for i := range maxFiles + 2 {
		invented(t, root, fmt.Sprintf("big/f%03d", i))
	}
	dir := filepath.Join(root, "big")
	folders := []filewatch.Folder{listFolders([]string{dir})[0]}
	s := lookAt(folders)
	must(t, os.WriteFile(filepath.Join(dir, folders[0].Names[maxFiles]), []byte("longer"), 0o644))
	must(t, os.WriteFile(filepath.Join(dir, folders[0].Names[0]), []byte("longer"), 0o644))
	before := s.clone()
	relist, all := s.update(folders, map[notice]bool{{dir, ""}: true})
	var changed int
	for p, v := range s.files {
		if before.files[p] != v {
			changed++
		}
	}
	fmt.Fprintf(&out, "## past the bound\nrelist %v all %v changed %d\n", relist, all, changed)
	sameAsGolden(t, "notices.golden", out.Bytes())
}

// patience is how long an event that must come is waited for. It only ends a
// broken run: a slow machine takes what it takes.
const patience = time.Minute

// told is an event and what the watch had seen when it sent it.
type told struct {
	event string
	state seen
}

// watched is a watch under a script: what it sent is told after each step.
type watched struct {
	t      *testing.T
	out    *bytes.Buffer
	f      *Files
	got    chan told
	last   seen // what the watch last told, or took over without telling
	before atomic.Int32
}

// disk is what a look at the listed folders finds now.
func (w *watched) disk() seen { return lookAt(w.f.folders()) }

// take notes an event; one that tells of nothing new is an error.
func (w *watched) take(name string, e told) {
	w.t.Helper()
	if e.state.equal(w.last) {
		w.t.Errorf("%s: an event tells of nothing", name)
	}
	w.last = e.state
}

// loud does one change and waits for the events that tell of all of it: no
// more can come, as the watch only tells what differs from what it told.
func (w *watched) loud(name string, do func()) {
	w.t.Helper()
	do()
	want := w.disk()
	event := ""
	limit := time.After(patience)
	for !w.last.equal(want) {
		select {
		case e := <-w.got:
			event = e.event
			w.take(name, e)
		case <-limit:
			w.t.Fatalf("%s: no event", name)
		}
	}
	w.line(name, event)
}

// silent does one change that a look does not see, so the watch has nothing
// to tell of it. An event sent for it all the same is found here or, as one
// that tells of nothing new, by the next loud step.
func (w *watched) silent(name string, do func()) {
	w.t.Helper()
	do()
	if !w.disk().equal(w.last) {
		w.t.Errorf("%s: a look sees the change", name)
	}
	event := ""
	select {
	case e := <-w.got:
		event = e.event
	default:
	}
	w.line(name, event)
}

// relisted has the source give another list and waits until the watch has
// followed it, without an event.
func (w *watched) relisted(name string, again chan<- struct{}, do func()) {
	w.t.Helper()
	do()
	// The channel is unbuffered: the second send is taken once the first
	// request is done with.
	for range 2 {
		select {
		case again <- struct{}{}:
		case <-time.After(patience):
			w.t.Fatalf("%s: the watch does not ask", name)
		}
	}
	w.last = w.disk()
	w.silent(name, func() {})
}

func (w *watched) line(name, event string) {
	fmt.Fprintf(w.out, "%s: event %q before %v noticed %v covered %v live %v polling %v\n",
		name, event, w.before.Swap(0) > 0, event != "" && !w.f.Noticed().IsZero(), w.f.Covered(), w.f.Live(), w.f.Polling())
}

func (w *watched) run(script func()) {
	w.got = make(chan told, 64)
	w.f.Before = func() { w.before.Add(1) }
	lw := w.f.newWatch(nil)
	lw.emit = func(ev string, _ any) { w.got <- told{ev, lw.told.clone()} }
	w.last = lw.told.clone()
	stop := lw.start()
	w.silent("start", func() {})
	script()
	stop()
	stop()
	fmt.Fprintf(w.out, "stopped: covered %v live %v polling %v held %d\n", w.f.Covered(), w.f.Live(), w.f.Polling(), w.f.Budget.Used())
}

func write(t *testing.T, p, text string) func() {
	return func() { must(t, os.WriteFile(p, []byte(text), 0o644)) }
}

// needNotices skips where the system gives no file notices: the golden file
// tells of a watch that has them.
func needNotices(t *testing.T) {
	t.Helper()
	f := &Files{Event: "probe", Budget: NewBudget(10), Paths: []string{t.TempDir()}}
	stop := f.Start(func(string, any) {})
	defer stop()
	if !f.Live() {
		t.Skip("no file-change notices here")
	}
}

func TestWatchAnswersTheSame(t *testing.T) {
	needNotices(t)
	var out bytes.Buffer
	for _, tc := range []struct {
		name  string
		limit int
	}{{"notices", 100}, {"polling", 0}, {"one descriptor short", 4}} {
		fmt.Fprintf(&out, "## %s\n", tc.name)
		filesScript(t, &out, tc.limit)
	}
	fmt.Fprintf(&out, "## a source\n")
	sourceScript(t, &out)
	sameAsGolden(t, "watch.golden", out.Bytes())
}

// filesScript changes the files of a watch of a fixed list, step by step.
func filesScript(t *testing.T, out *bytes.Buffer, limit int) {
	t.Helper()
	root := t.TempDir()
	invented(t, root, "store/a.md", "store/b.md", "db/i.db")
	at := func(p string) string { return filepath.Join(root, p) }
	w := &watched{t: t, out: out, f: &Files{Event: "memory", Poll: 20 * time.Millisecond, Budget: NewBudget(limit),
		Paths: []string{at("store"), at("db/i.db"), at("db/i.db-wal"), at("late/x")}}}
	w.run(func() {
		w.silent("mode", func() { must(t, os.Chmod(at("store/a.md"), 0o600)) })
		w.silent("hidden file", write(t, at("store/.lock"), "1"))
		w.silent("empty wal", write(t, at("db/i.db-wal"), ""))
		w.loud("write", write(t, at("store/a.md"), "two"))
		w.loud("new file", write(t, at("store/c.md"), "new"))
		w.loud("write the new file", write(t, at("store/c.md"), "newer"))
		w.silent("new folder", func() { must(t, os.Mkdir(at("store/sub"), 0o755)) })
		w.loud("remove", func() { must(t, os.Remove(at("store/b.md"))) })
		w.loud("database", write(t, at("db/i.db"), "rows"))
		w.loud("a missing folder appears", func() { invented(t, root, "late/x") })
		w.loud("write there", write(t, at("late/x"), "more"))
		w.loud("folder goes", func() { must(t, os.RemoveAll(at("store"))) })
	})
}

// sourceScript changes the list a watch is given, and the files of it.
func sourceScript(t *testing.T, out *bytes.Buffer) {
	t.Helper()
	root := t.TempDir()
	invented(t, root, "one/a", "two/b")
	at := func(p string) string { return filepath.Join(root, p) }
	var paths atomic.Pointer[[]string]
	list := func(p ...string) {
		var l []string
		for _, x := range p {
			l = append(l, at(x))
		}
		paths.Store(&l)
	}
	list("one")
	again := make(chan struct{})
	w := &watched{t: t, out: out, f: &Files{Event: "job", Budget: NewBudget(100), Again: again,
		Source: func() []string { return *paths.Load() }}}
	w.run(func() {
		w.relisted("same list asked again", again, func() {})
		w.relisted("another list, no change", again, func() { list("one", "two") })
		w.loud("write in the new one", write(t, at("two/b"), "more"))
		w.relisted("empty list", again, func() { list() })
		w.silent("write outside", write(t, at("two/b"), "still more"))
	})
}

func BenchmarkUpdate(b *testing.B) {
	root := b.TempDir()
	for i := range 200 {
		invented(b, root, fmt.Sprintf("store/f%03d", i))
	}
	dir := filepath.Join(root, "store")
	folders := listFolders([]string{dir})
	s := lookAt(folders)
	said := map[notice]bool{{dir, ""}: true, {dir, "f007"}: true}
	b.ReportAllocs()
	for b.Loop() {
		s.update(folders, said)
	}
}

func BenchmarkStartStop(b *testing.B) {
	root := b.TempDir()
	for i := range 50 {
		invented(b, root, fmt.Sprintf("store/f%02d", i))
	}
	f := &Files{Event: "memory", Paths: []string{filepath.Join(root, "store")}, Budget: NewBudget(100)}
	b.ReportAllocs()
	for b.Loop() {
		f.Start(func(string, any) {})()
	}
}
