package prdrafts

// The exact answers of the reader of drafts and clones: what it makes of a
// draft.json, a drafts folder and what git prints, which commands it refuses
// and in which order it finds fault. They are kept in testdata/answers.golden.
// After a change of an answer that is wanted, write them anew:
//
//	go test -run TestSameAnswers ./internal/prdrafts/ -write-answers

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
	"time"
)

const answersFile = "testdata/answers.golden"

var writeAnswers = flag.Bool("write-answers", false, "write "+answersFile+" anew instead of comparing with it")

// answers collects one line per case.
type answers struct{ strings.Builder }

func (a *answers) add(name string, v ...any) {
	a.WriteString(name + ":")
	for _, x := range v {
		if err, ok := x.(error); ok {
			fmt.Fprintf(a, " error %q", err.Error())
			continue
		}
		a.WriteString(" " + asJSON(x))
	}
	a.WriteByte('\n')
}

func TestSameAnswers(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("the stand-in for git is a shell script")
	}
	a := &answers{}
	metaAnswers(a)
	allowedAnswers(a)
	runAnswers(t, a)
	refsAnswers(t, a)
	getAnswers(t, a)
	sourceAnswers(t, a)
	got := a.String()
	if *writeAnswers {
		if err := os.WriteFile(answersFile, []byte(got), 0o600); err != nil {
			t.Fatal(err)
		}
		return
	}
	data, err := os.ReadFile(answersFile)
	if err != nil {
		t.Fatal(err)
	}
	want, have := strings.Split(string(data), "\n"), strings.Split(got, "\n")
	for i := range min(len(want), len(have)) {
		if want[i] != have[i] {
			t.Fatalf("answer %d\n got %.600s\nwant %.600s", i+1, have[i], want[i])
		}
	}
	if len(want) != len(have) {
		t.Errorf("%d answers, %s has %d", len(have), answersFile, len(want))
	}
}

func metaAnswers(a *answers) {
	fields := []string{"format", "title", "repo", "base", "head", "commit", "state", "created", "updated", "pr_url"}
	good := map[string]string{"format": `"pr-draft/1"`, "title": `"a title"`, "repo": `"example/sample"`, "base": `"main"`,
		"head": `"docs/x"`, "commit": `"ABC1234DEF"`, "state": `"ready"`, "created": `"2026-12-01T10:00:00+01:00"`,
		"updated": `"2026-12-02T10:00:00Z"`, "pr_url": `" https://github.com/example/sample/pull/3 "`}
	bad := map[string]string{"format": `"pr-draft/000000000000000000000000000000000000000000000000000000002"`, "title": `"a\nb"`,
		"repo": `"nobody"`, "base": `"has space"`, "head": `"x\u007f"`, "commit": `"nope"`,
		"state": `"merged-000000000000000000000000000000000000000000000000000000"`, "created": `"yesterday"`,
		"updated": `"soon"`, "pr_url": `"javascript:alert(1)"`}
	object := func(pick func(i int, field string) string) []byte {
		var parts []string
		for i, f := range fields {
			if v := pick(i, f); v != "" {
				parts = append(parts, `"`+f+`":`+v)
			}
		}
		return []byte("{" + strings.Join(parts, ",") + "}")
	}
	parse := func(name string, data []byte) {
		s, err := parseMeta("x", data)
		a.add("meta "+name, s, Problem(err))
	}
	for n := range len(fields) + 1 {
		parse(fmt.Sprintf("first %d fields", n), object(func(i int, f string) string {
			if i < n {
				return good[f]
			}
			return ""
		}))
		parse(fmt.Sprintf("bad from field %d", n), object(func(i int, f string) string {
			if i < n {
				return good[f]
			}
			return bad[f]
		}))
	}
	for _, f := range fields {
		for _, v := range []string{`""`, `"  "`, `4`, `null`, bad[f]} {
			parse(f+" as "+v, object(func(_ int, g string) string {
				if g == f {
					return v
				}
				return good[g]
			}))
		}
	}
	metaTextAnswers(parse, object, good)
}

// metaTextAnswers are the files that are no draft.json at all, and the ones
// whose texts are cut or redacted.
func metaTextAnswers(parse func(string, []byte), object func(func(int, string) string) []byte, good map[string]string) {
	long := strings.Repeat("é", 401)
	token := "ghp_" + "inventedvalue"
	for i, data := range []string{"", "{", "[1]", "7", `"x"`, "null", "{} {}", "{}{", "{\n\n \"format\" 1}", "{\"title\": \"\xff\"}",
		string(object(func(_ int, f string) string {
			if f == "title" {
				return `"` + long + `"`
			}
			return good[f]
		})),
		string(object(func(_ int, f string) string {
			switch f {
			case "title":
				return `"the token ` + token + `"`
			case "base", "head":
				return `"` + token + `"`
			case "repo":
				return `"example/` + token + `"`
			case "pr_url":
				return `"https://example.com/?token=` + token + `"`
			case "commit":
				return `"abc1234"`
			}
			return good[f]
		})),
	} {
		parse(fmt.Sprintf("text %d", i), []byte(data))
	}
}

func allowedAnswers(a *answers) {
	h, h64 := strings.Repeat("a", 40), strings.Repeat("b", 64)
	allowed := func(args ...string) {
		err := gitAllowed(args)
		if err == nil {
			a.add("allowed "+asJSON(args), "yes")
			return
		}
		a.add("allowed "+asJSON(args), err)
	}
	allowed()
	for _, cmd := range []string{"rev-parse", "for-each-ref", "log", "merge-base", "config", "rev-list", "diff-tree", "push", "-c", ""} {
		allowed(cmd)
		allowed(cmd, h)
		allowed(cmd, "^"+h64, h)
		allowed(cmd, "--count", "-r", "--verify")
		allowed(cmd, "--output=/tmp/x")
		allowed(cmd, "main")
	}
	for _, rest := range [][]string{
		{"--verify", "--quiet", "--end-of-options", "main^{commit}"},
		{"--verify", "--quiet", "--end-of-options", "main"},
		{"--verify", "--quiet", "--end-of-options", "-x^{commit}"},
		{"--verify", "--quiet", "--end-of-options", "a b^{commit}"},
		{"--verify", "--quiet", "--end-of-options", "main^{commit}", "x"},
		{"--quiet", "--verify", "--end-of-options", "main^{commit}"},
		{"--verify", "--verify", "--end-of-options", "main^{commit}"},
		{"--verify", "--quiet", "--quiet", "main^{commit}"},
	} {
		allowed(append([]string{"rev-parse"}, rest...)...)
	}
	for _, rest := range [][]string{
		{"--null", "--get-regexp", remoteURLKeys}, {"--null", "--get-regexp", "core"}, {"--null", "--get", remoteURLKeys},
		{"-z", "--get-regexp", remoteURLKeys}, {"--null", "--get-regexp", remoteURLKeys, "x"},
	} {
		allowed(append([]string{"config"}, rest...)...)
	}
	allowed("for-each-ref", refsFormat, "--sort=-creatordate", "--count=1001", "refs/heads")
	allowed("log", "--format=%G?", h)
	allowed("diff-tree", "-r", "--", "path")
	allowed("status", strings.Repeat("x", 200), "ghp_"+"inventedvalue")
}

// The stand-in for git: it skips the fixed options and prints what the clone
// folder holds for the command it was given.
const standIn = `#!/bin/sh
while [ "$#" -gt 0 ]; do
  case "$1" in
    -c) shift 2 ;;
    --*) shift ;;
    *) break ;;
  esac
done
cmd=$1
if [ -f "say/$cmd.fail" ]; then
  cat "say/$cmd.fail" >&2
  exit "$(cat "say/$cmd.code")"
fi
case "$cmd" in
  rev-parse) for last; do :; done; name=${last%'^{commit}'}; file="say/rev/$(printf %s "$name" | tr / %)" ;;
  merge-base) file="say/base/$2.$3" ;;
  *) file="say/$cmd" ;;
esac
if [ -f "say/$cmd.broken" ]; then
  case "$file" in say/rev/*) [ "$name" = "$(cat "say/$cmd.broken")" ] && { echo broken >&2; exit 128; } ;; esac
fi
[ -f "$file" ] || exit 1
cat "$file"
`

// standInGit puts the stand-in in the place of git and returns a clone folder
// that makes it say the given things, by file name under "say".
func standInGit(t testing.TB, say map[string]string) string {
	t.Helper()
	script := filepath.Join(t.TempDir(), "git")
	if err := os.WriteFile(script, []byte(standIn), 0o700); err != nil {
		t.Fatal(err)
	}
	old := gitPath
	gitPath = func() (string, error) { return script, nil }
	t.Cleanup(func() { gitPath = old })
	dir := filepath.Join(t.TempDir(), "clone")
	writeFiles(t, filepath.Join(dir, "say"), say)
	return dir
}

func writeFiles(t testing.TB, root string, files map[string]string) {
	t.Helper()
	if err := os.MkdirAll(root, 0o750); err != nil {
		t.Fatal(err)
	}
	for name, data := range files {
		p := filepath.Join(root, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(p), 0o750); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(data), 0o600); err != nil {
			t.Fatal(err)
		}
	}
}

func runAnswers(t *testing.T, a *answers) {
	ctx := context.Background()
	args := []string{"rev-list", "--count", strings.Repeat("a", 40)}
	run := func(name, dir string, ctx context.Context, limit int, args []string) {
		out, over, err := runGit(ctx, dir, args, limit)
		if err == nil {
			a.add("run "+name, string(out), over)
			return
		}
		a.add("run "+name, string(out), over, err)
	}
	for _, c := range []struct{ name, say, code string }{
		{"no repository", "fatal: Not a git repository", "128"},
		{"dubious", "fatal: detected DUBIOUS ownership", "128"},
		{"safe directory", "add safe.directory", "1"},
		{"repository before owner", "not a git repository; safe.directory", "128"},
		{"none", "", "1"},
		{"none with blank lines", " \n\n", "1"},
		{"one with words", "something", "1"},
		{"silent failure", "", "2"},
		{"other", "fatal: broken", "128"},
	} {
		dir := standInGit(t, map[string]string{"rev-list.fail": c.say, "rev-list.code": c.code, "rev-list": "unused"})
		run(c.name, dir, ctx, 100, args)
	}
	dir := standInGit(t, map[string]string{"rev-list": "0123456789"})
	run("all", dir, ctx, 100, args)
	run("cut", dir, ctx, 4, args)
	run("refused", dir, ctx, 100, []string{"push"})
	run("refused without folder", dir+"-gone", ctx, 100, []string{"push"})
	run("no folder", dir+"-gone", ctx, 100, args)
	run("a file for a folder", filepath.Join(dir, "say", "rev-list"), ctx, 100, args)
	done, cancel := context.WithCancel(ctx)
	cancel()
	run("cancelled", dir, done, 100, args)
	gitPath = func() (string, error) { return "", errors.New("none") }
	run("no git", dir+"-gone", ctx, 100, args)
	run("refused without git", dir, ctx, 100, []string{"push"})
	gitPath = func() (string, error) { return filepath.Join(dir, "no-such-git"), nil }
	run("git gone", dir, ctx, 100, args)
}

func refsAnswers(t *testing.T, a *answers) {
	id := func(c string) string { return strings.Repeat(c, 40) }
	line := func(f ...string) string { return strings.Join(f, "\x00") }
	refs := []string{
		line("refs/heads/main", "commit", id("1"), "", "", "1700000000"),
		line("refs/remotes/origin/HEAD", "commit", id("1"), "", "", "1700000000"),
		line("refs/remotes/origin/main", "commit", id("2"), "", "", "0"),
		line("refs/heads/HEAD", "commit", id("2"), "", "", "-5"),
		line("refs/tags/v1", "tag", id("3"), "commit", id("4"), " 1700000001 "),
		line("refs/tags/tree", "tag", id("3"), "tree", id("4"), "x"),
		line("refs/tags/bare", "tag", id("3"), "", "", "1"),
		line("refs/heads/blob", "blob", id("3"), "", "", "1"),
		line("refs/heads/short", "commit", "abc", "", "", "1"),
		line("refs/heads/\xff", "commit", id("5"), "", "", "1"),
		line("refs/notes/x", "commit", id("5"), "", "", "1"),
		line("refs/heads/ghp_"+"inventedvalue", "commit", id("6"), "", "", "1"),
		line("refs/heads/a..b", "commit", id("7"), "", "", "1"),
		line("refs/heads/five", "commit", id("8"), "", ""),
		line("refs/heads/seven", "commit", id("8"), "", "", "1", "x"),
		"", "junk",
	}
	log := []string{id("1") + "\x1f1700000000\x1fsubject \x1f with a separator", "\n\n" + id("2") + "\x1fx\x1ftoken=ghp_" + "inventedvalue",
		"abc\x1f1\x1fshort id", id("3") + "\x1f1", ""}
	read := func(name string, say map[string]string) {
		c := clone{dir: standInGit(t, say)}
		list, more, recent, err := c.refs(context.Background())
		if err != nil {
			a.add("refs "+name, list, more, recent, err)
			return
		}
		a.add("refs "+name, list, more, recent)
	}
	read("hostile", map[string]string{"for-each-ref": strings.Join(refs, "\n"), "log": strings.Join(log, "\x00")})
	read("no log", map[string]string{"for-each-ref": refs[0]})
	read("nothing", map[string]string{"for-each-ref": "", "log": ""})
	read("no refs", map[string]string{})
	read("broken", map[string]string{"for-each-ref.fail": "not a git repository", "for-each-ref.code": "128"})
	many := strings.Repeat(refs[0]+"\n", maxRefs+3) + refs[1] + "\n" + refs[7]
	c := clone{dir: standInGit(t, map[string]string{"for-each-ref": many})}
	list, more, _, err := c.refs(context.Background())
	a.add("refs many", len(list), more, err == nil)
}

func getAnswers(t *testing.T, a *answers) {
	root := t.TempDir()
	draft := func(id string, files map[string]string) {
		all := map[string]string{MetaName: goodMeta, BodyName: goodBody, PatchName: goodDiff}
		for name, data := range files {
			if data == "<none>" {
				delete(all, name)
				continue
			}
			all[name] = data
		}
		writeFiles(t, filepath.Join(root, id), all)
	}
	draft("good", nil)
	draft("no-meta", map[string]string{MetaName: "<none>"})
	draft("no-body", map[string]string{BodyName: "<none>"})
	draft("no-diff", map[string]string{PatchName: "<none>"})
	draft("bad-meta", map[string]string{MetaName: "{"})
	draft("bad-meta-no-body", map[string]string{MetaName: "{", BodyName: "<none>"})
	draft("big-body", map[string]string{BodyName: strings.Repeat("x", MaxBodySize+1)})
	draft("big-diff-no-body", map[string]string{BodyName: "<none>", PatchName: strings.Repeat("x", MaxDiffSize+1)})
	if err := os.MkdirAll(filepath.Join(root, "body-folder", BodyName), 0o750); err != nil {
		t.Fatal(err)
	}
	draft("body-folder", map[string]string{BodyName: "<none>"})
	writeFiles(t, root, map[string]string{"a-file": "x"})
	svc := New(Options{Dir: root, Author: "octo", AuthorAvatar: true})
	get := func(name string, svc *Service, id string) {
		d, err := svc.Get(id)
		d.Draft.Changed, d.Draft.Version = time.Time{}, map[bool]string{true: "set"}[d.Draft.Version != ""]
		if id == SampleID {
			d.Draft.Created, d.BodyHTML, d.BodyGitHub, d.Diff = nil, "", "", nil
		}
		if err != nil {
			a.add("get "+name, d, err)
			return
		}
		a.add("get "+name, d)
	}
	ids := []string{"good", "no-meta", "no-body", "no-diff", "bad-meta", "bad-meta-no-body", "big-body", "big-diff-no-body",
		"body-folder", "a-file", "gone", "../good", "Good", "", SampleID}
	for _, id := range ids {
		get(id, svc, id)
		get(id+" again", svc, id)
	}
	get("not set up", New(Options{Author: "octo"}), "good")
	get("sample", New(Options{}), SampleID)

	// Which drafts stay in the cache: the last eight used.
	svc = New(Options{Dir: root})
	for i := range detailCacheSize + 3 {
		draft(fmt.Sprintf("n%02d", i), nil)
	}
	for _, i := range []int{0, 1, 2, 3, 4, 5, 6, 7, 0, 8, 2, 9, 10, 1} {
		if _, err := svc.Get(fmt.Sprintf("n%02d", i)); err != nil {
			t.Fatal(err)
		}
	}
	var kept []string
	for id := range svc.details {
		kept = append(kept, id)
	}
	slices.Sort(kept)
	a.add("get cache", kept, svc.uses)
}

func sourceAnswers(t *testing.T, a *answers) {
	id := func(c string) string { return strings.Repeat(c, 40) }
	own, tip := id("c"), id("d")
	config := "remote.up.url\nhttps://github.com/example/sample.git\x00"
	type say = map[string]string
	source := func(name string, files say, fetched time.Duration, meta string) {
		dir := standInGit(t, files)
		if fetched > 0 {
			writeFiles(t, dir, say{"FETCH_HEAD": "x"})
			at := time.Now().Add(-fetched)
			if err := os.Chtimes(filepath.Join(dir, "FETCH_HEAD"), at, at); err != nil {
				t.Fatal(err)
			}
		}
		root := t.TempDir()
		writeFiles(t, filepath.Join(root, "x"), say{MetaName: meta, BodyName: goodBody, PatchName: goodDiff})
		var changed []bool
		svc := New(Options{Dir: root, Repos: say{"example/sample": dir}, OnClone: func(c bool) { changed = append(changed, c) }})
		var reply SourceReply
		var err error
		for range 2 {
			reply, err = svc.Source(context.Background(), "x")
		}
		at := reply.FetchedAt != nil
		reply.ReadAt, reply.FetchedAt = time.Time{}, nil
		if err != nil {
			a.add("source "+name, reply, err)
			return
		}
		a.add("source "+name, reply, at, changed, svc.srcSigs["x"])
	}
	meta := strings.Replace(goodMeta, `"docs/example"`, `"feature"`, 1)
	meta = strings.Replace(meta, "abc1234def5678abc1234def5678abc1234def56", own, 1)
	both := func(tipID string, more say) say {
		files := say{"config": config, "rev/refs%remotes%up%feature": tipID + "\n", "rev/" + own[:7]: own + "\n"}
		for k, v := range more {
			files[k] = v
		}
		return files
	}
	mb := "base/" + own + "." + tip
	source("fresh", both(own, nil), 0, meta)
	source("fetched lately", both(own, nil), time.Hour, meta)
	source("newer", both(tip, say{mb: own + "\n"}), 0, meta)
	source("older", both(tip, say{mb: tip + "\n"}), 0, meta)
	source("diverged", both(tip, say{mb: id("e") + "\n"}), 0, meta)
	source("no common start", both(tip, nil), 0, meta)
	source("moved and stale", both(tip, say{mb: own}), 50*time.Hour+time.Minute, meta)
	source("missing and stale", say{"config": config, "rev/refs%heads%feature": tip}, 30*time.Hour+time.Minute, meta)
	source("missing, no branch", say{}, 0, meta)
	source("only the commit", say{"rev/" + own[:7]: own}, 0, meta)
	source("origin second", say{"config": config, "rev/refs%remotes%origin%feature": tip, "rev/refs%heads%feature": own, "rev/" + own[:7]: own, mb: own}, 0, meta)
	source("bad tip", both("nothing", nil), 0, meta)
	source("config fails", say{"config.fail": "not a git repository", "config.code": "128"}, 0, meta)
	source("branch fails", both(tip, say{"rev-parse.broken": "refs/remotes/up/feature"}), 0, meta)
	source("commit fails", both(tip, say{"rev-parse.broken": own[:7]}), 0, meta)
	source("unreadable", say{}, 0, "{")
	source("no clone", say{}, 0, strings.Replace(meta, "example/sample", "example/other", 1))
	_, err := New(Options{Dir: t.TempDir()}).Source(context.Background(), "gone")
	a.add("source gone", err)
}
