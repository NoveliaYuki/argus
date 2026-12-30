package prdrafts

// The read-only git reader of the PR previews: with a local
// clone of a draft's repository configured (prDrafts.repos), the page can
// compare other branches, tags or commits and list the commits.
//
// Every git command is one of a few fixed shapes (gitAllowed refuses
// anything else before a process starts), run directly (never through a
// shell) with a timeout and an output limit, in an environment built from
// nothing: no user or system git configuration, no inherited GIT_*
// variable, no pager, no terminal prompt, no optional locks, no lazy fetch
// of missing objects. The clone's own configuration is still read by git,
// so every setting that could run a program or change the output format is
// overridden on the command line (gitOverrides), and only commands that
// read commits and trees are used: never the index or the work tree (so no
// fsmonitor, no filters, no hooks), never one that writes or reaches the
// network. Proven by TestCloneUnchanged and TestHostileCloneRunsNothing.

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"agentmonitor/internal/redact"
)

// Limits of the git reader.
const (
	gitTimeout     = 15 * time.Second // one command
	gitParallel    = 2                // git processes at a time
	maxRefs        = 1000             // branches, remote branches and tags listed
	maxRecent      = 30               // recent commits offered in the pickers
	MaxCommits     = 500              // commits listed for base..compare
	maxWorktrees   = 200              // linked worktrees listed for one clone
	maxBodyRunes   = 8000             // of one commit message
	maxPatchOutput = 8 << 20          // bytes of a diff read from git
	maxListOutput  = 4 << 20          // bytes of a list (refs, log, numstat)
	maxRefText     = 255              // a branch, tag or commit typed or picked
)

// gitSlots bounds the git processes of the whole program.
var gitSlots = make(chan struct{}, gitParallel)

var (
	hashRe    = regexp.MustCompile(`^[0-9a-f]{40}(?:[0-9a-f]{24})?$`)
	hashArgRe = regexp.MustCompile(`^\^?[0-9a-f]{40}(?:[0-9a-f]{24})?$`)
)

// RefOK reports whether s may be handed to git as a branch, tag or commit:
// at most 255 bytes of printable UTF-8 without spaces, never starting with
// "-" (no option), and without git's revision syntax ("..", "@{", "~",
// "^", ":", "?", "*", "[", "\"), so it names exactly one branch, tag or
// commit id.
func RefOK(s string) bool {
	if s == "" || len(s) > maxRefText || !utf8.ValidString(s) || s[0] == '-' || s[0] == '/' {
		return false
	}
	if strings.Contains(s, "..") || strings.Contains(s, "@{") || strings.Contains(s, "//") || strings.HasSuffix(s, "/") || strings.HasSuffix(s, ".") {
		return false
	}
	for _, r := range s {
		if r <= ' ' || r == 0x7f || strings.ContainsRune("~^:?*[\\", r) {
			return false
		}
	}
	return true
}

// The format strings of the commands (fixed; gitAllowed checks them).
const (
	refsFormat   = "--format=%(refname)%00%(objecttype)%00%(objectname)%00%(*objecttype)%00%(*objectname)%00%(creatordate:unix)"
	recentFormat = "--format=%H%x1f%ct%x1f%s"
	commitFormat = "--format=%H%x1f%P%x1f%an%x1f%aI%x1f%B"
	// remoteURLKeys selects the addresses of the clone's remotes.
	remoteURLKeys = `^remote\..*\.url$`
	// filterKeys detects clean/smudge/process filters before reading status.
	filterKeys = `^filter\..*\.(clean|smudge|process)$`
)

// Fixed flags of each command. Every argument a command is run with is one
// of these, a full commit id (optionally with a leading "^"), for rev-parse
// one checked name followed by "^{commit}", and for config the fixed words
// that read the remotes' addresses or detect configured filters.
var gitFlags = map[string]map[string]bool{
	"rev-parse": set("--verify", "--quiet", "--end-of-options"),
	"for-each-ref": set(refsFormat, "--sort=-creatordate", "--count="+strconv.Itoa(maxRefs+1),
		"refs/heads", "refs/remotes", "refs/tags"),
	"log": set("--no-show-signature", "--no-decorate", "--no-color", "--no-notes", "--no-mailmap", "-z",
		"--date-order", "--branches", "--tags", "--remotes", recentFormat, commitFormat,
		"--max-count="+strconv.Itoa(maxRecent), "--max-count="+strconv.Itoa(MaxCommits+1), "--max-count=1"),
	"merge-base": set(),
	"config":     set(),
	"worktree":   set("list", "--porcelain"),
	"status":     set("--porcelain=v1", "-z", "--untracked-files=normal"),
	"rev-list":   set("--count"),
	"diff-tree": set("-r", "-p", "-M", "-z", "--numstat", "--root", "--no-commit-id", "--no-ext-diff", "--no-textconv",
		"--no-color", "-U3", "--src-prefix=a/", "--dst-prefix=b/", "-O"+os.DevNull),
}

func set(items ...string) map[string]bool {
	m := make(map[string]bool, len(items))
	for _, s := range items {
		m[s] = true
	}
	return m
}

// gitAllowed reports whether args (after "git" and the fixed global
// options) are one of the read-only commands of this reader.
func gitAllowed(args []string) error {
	if len(args) > 0 && argsAllowed(args[0], args[1:]) {
		return nil
	}
	return fmt.Errorf("refused to run git %s: not one of the read-only commands of the PR previews", redact.Line(strings.Join(args, " "), 80))
}

// argsAllowed reports whether rest are arguments the command may have.
func argsAllowed(command string, rest []string) bool {
	flags, ok := gitFlags[command]
	switch {
	case !ok:
		return false
	case command == "config":
		// Only the remotes' addresses and filter driver detection, which read and nothing else.
		return slices.Equal(rest, []string{"--null", "--get-regexp", remoteURLKeys}) ||
			slices.Equal(rest, []string{"--null", "--get-regexp", filterKeys})
	case command == "worktree":
		return slices.Equal(rest, []string{"list", "--porcelain"})
	case command == "status":
		return slices.Equal(rest, []string{"--porcelain=v1", "-z", "--untracked-files=normal"})
	case command == "rev-parse":
		return oneCommitName(rest)
	}
	return !slices.ContainsFunc(rest, func(a string) bool { return !flags[a] && !hashArgRe.MatchString(a) })
}

// oneCommitName reports whether rest asks rev-parse for the commit of one
// checked name.
func oneCommitName(rest []string) bool {
	if len(rest) != 4 || !slices.Equal(rest[:3], []string{"--verify", "--quiet", "--end-of-options"}) {
		return false
	}
	name, found := strings.CutSuffix(rest[3], "^{commit}")
	return found && RefOK(name)
}

// gitOverrides are set on the command line (they win over the clone's own
// configuration): nothing may run a program, page, prompt, colour or
// change the shape of the output, and no transport may be used.
var gitOverrides = []string{
	"core.fsmonitor=false",
	"core.hooksPath=" + os.DevNull,
	"core.attributesFile=" + os.DevNull,
	"core.pager=cat",
	"core.untrackedCache=false",
	"core.quotePath=true",
	"color.ui=false",
	"color.diff=false",
	"diff.noprefix=false",
	"diff.mnemonicPrefix=false",
	"diff.relative=false",
	"diff.renames=true",
	"diff.context=3",
	"diff.interHunkContext=0",
	"diff.suppressBlankEmpty=false",
	"diff.submodule=short",
	"log.showSignature=false",
	"log.decorate=false",
	"log.mailmap=false",
	"log.showRoot=true",
	"i18n.logOutputEncoding=UTF-8",
	"protocol.allow=never",
	"gc.auto=0",
	"maintenance.auto=false",
	"fetch.writeCommitGraph=false",
}

// gitEnv is the whole environment of a git process: no variable of the
// program's own environment except the few the system needs to start a
// process (PATH to find git's helpers, the temporary folder and, on
// Windows, the system root).
func gitEnv(dir string) []string {
	env := []string{
		"GIT_CONFIG_NOSYSTEM=1",
		"GIT_CONFIG_SYSTEM=" + os.DevNull,
		"GIT_CONFIG_GLOBAL=" + os.DevNull,
		"GIT_ATTR_NOSYSTEM=1",
		"HOME=" + os.DevNull,
		"XDG_CONFIG_HOME=" + os.DevNull,
		"GIT_CEILING_DIRECTORIES=" + filepath.Dir(dir),
		"GIT_TERMINAL_PROMPT=0",
		"GIT_OPTIONAL_LOCKS=0",
		"GIT_NO_LAZY_FETCH=1",
		"GIT_NO_REPLACE_OBJECTS=1",
		"GIT_PROTOCOL_FROM_USER=0",
		"GIT_ALLOW_PROTOCOL=none",
		"GIT_PAGER=cat",
		"PAGER=cat",
		"LC_ALL=C",
		"LANG=C",
	}
	keep := []string{"PATH", "TMPDIR"}
	if runtime.GOOS == "windows" {
		keep = append(keep, "SystemRoot", "SYSTEMROOT", "TEMP", "TMP", "USERPROFILE")
	}
	for _, k := range keep {
		if v, ok := os.LookupEnv(k); ok {
			if k == "USERPROFILE" {
				v = os.DevNull
			}
			env = append(env, k+"="+v)
		}
	}
	return env
}

// gitProblem is a reason in plain words for the page (never git's own
// message, which may hold paths).
type gitProblem string

func (p gitProblem) Error() string { return string(p) }

const (
	problemNoGit     = gitProblem("git was not found on this computer; it is needed to read the clone")
	problemNoFolder  = gitProblem("the clone's folder does not exist or cannot be opened")
	problemNotClone  = gitProblem("the clone's folder is not a git repository")
	problemOwner     = gitProblem("git refuses to read the clone because it belongs to another user")
	problemSlow      = gitProblem("git took too long to read the clone")
	problemCannot    = gitProblem("git could not read the clone")
	errNoCommonStart = gitProblem("the two have no common ancestor")
)

// gitPath finds the git program (looked up each time: it may be installed
// while the program runs).
var gitPath = func() (string, error) { return exec.LookPath("git") }

// runGit runs one allowed git command in the clone dir and returns its
// standard output (at most limit bytes; overflow says more came). A git
// exit status of 1 with no error output is returned as errExitOne (merge-base
// and rev-parse --verify --quiet use it for "none").
func runGit(ctx context.Context, dir string, args []string, limit int) (out []byte, overflow bool, err error) {
	if err := gitAllowed(args); err != nil {
		return nil, false, err
	}
	git, err := gitPath()
	if err != nil {
		return nil, false, problemNoGit
	}
	if fi, err := os.Stat(dir); err != nil || !fi.IsDir() {
		return nil, false, problemNoFolder
	}
	select {
	case gitSlots <- struct{}{}:
	case <-ctx.Done():
		return nil, false, problemSlow
	}
	defer func() { <-gitSlots }()
	ctx, cancel := context.WithTimeout(ctx, gitTimeout)
	defer cancel()
	stdout := &capBuffer{max: limit}
	stderr := &capBuffer{max: 4 << 10}
	cmd := gitCommand(ctx, git, dir, args)
	cmd.Stdout = stdout
	cmd.Stderr = stderr
	runErr := cmd.Run()
	if ctx.Err() != nil {
		return nil, false, problemSlow
	}
	if runErr != nil {
		if err = gitFailure(runErr, stderr.String()); !errors.Is(err, errExitOne) {
			return nil, false, err
		}
	}
	return stdout.Bytes(), stdout.overflow, err
}

// gitCommand is the process of one command: the program itself (no shell) with
// the fixed options and the scrubbed environment.
func gitCommand(ctx context.Context, git, dir string, args []string) *exec.Cmd {
	full := []string{"--no-pager", "--no-replace-objects", "--literal-pathspecs"}
	for _, o := range gitOverrides {
		full = append(full, "-c", o)
	}
	full = append(full, args...)
	cmd := exec.CommandContext(ctx, git, full...)
	cmd.Dir = dir
	cmd.Env = gitEnv(dir)
	cmd.Stdin = nil
	cmd.WaitDelay = 2 * time.Second
	return cmd
}

// gitFailure tells why a run failed, from its error and what it wrote to
// standard error.
func gitFailure(runErr error, stderr string) error {
	var ee *exec.ExitError
	msg := strings.ToLower(stderr)
	switch {
	case errors.Is(runErr, exec.ErrNotFound), errors.Is(runErr, fs.ErrNotExist):
		return problemNoGit
	case strings.Contains(msg, "not a git repository"):
		return problemNotClone
	case strings.Contains(msg, "dubious ownership") || strings.Contains(msg, "safe.directory"):
		return problemOwner
	case errors.As(runErr, &ee) && ee.ExitCode() == 1 && strings.TrimSpace(msg) == "":
		return errExitOne
	}
	return problemCannot
}

var errExitOne = errors.New("git answered none")

// capBuffer keeps at most max bytes and remembers that more came.
type capBuffer struct {
	buf      bytes.Buffer
	max      int
	overflow bool
}

func (b *capBuffer) Write(p []byte) (int, error) {
	n := len(p)
	if room := b.max - b.buf.Len(); room < len(p) {
		b.overflow = true
		if room > 0 {
			b.buf.Write(p[:room])
		}
		return n, nil
	}
	b.buf.Write(p)
	return n, nil
}

func (b *capBuffer) Bytes() []byte  { return b.buf.Bytes() }
func (b *capBuffer) String() string { return b.buf.String() }

// GitRef is one branch, remote-tracking branch or tag of a clone.
type GitRef struct {
	// Name is the short name shown ("main", "origin/main", "v1.0"),
	// redacted.
	Name string `json:"name"`
	// Value is what the page sends back to pick it: the name, or the
	// commit id when redaction changed the name.
	Value string `json:"value"`
	// Kind: "branch", "remote" or "tag".
	Kind string     `json:"kind"`
	ID   string     `json:"id"`
	Date *time.Time `json:"date"`
}

// GitCommit is one commit. ID and Parents are full commit ids (checked to
// be hexadecimal, so they are never redacted); the texts are redacted.
type GitCommit struct {
	ID      string     `json:"id"`
	Short   string     `json:"short"`
	Subject string     `json:"subject"`
	Body    string     `json:"body,omitempty"`
	Author  string     `json:"author,omitempty"`
	Date    *time.Time `json:"date"`
	Parents []string   `json:"parents,omitempty"`
}

func shortID(id string) string {
	if len(id) > 7 {
		return id[:7]
	}
	return id
}

type clone struct {
	dir string
}

func (c clone) run(ctx context.Context, limit int, args ...string) ([]byte, bool, error) {
	return runGit(ctx, c.dir, args, limit)
}

// resolve turns a checked branch, tag or commit name into a full commit
// id. found is false when the clone has no such commit.
func (c clone) resolve(ctx context.Context, name string) (id string, found bool, err error) {
	if !RefOK(name) {
		return "", false, nil
	}
	out, _, err := c.run(ctx, 4<<10, "rev-parse", "--verify", "--quiet", "--end-of-options", name+"^{commit}")
	if errors.Is(err, errExitOne) {
		return "", false, nil
	}
	if err != nil {
		return "", false, err
	}
	id = strings.TrimSpace(string(out))
	if !hashRe.MatchString(id) {
		return "", false, problemCannot
	}
	return id, true, nil
}

// refs lists branches, remote-tracking branches and tags (newest first)
// and the most recent commits of all of them.
func (c clone) refs(ctx context.Context) (refs []GitRef, more int, recent []GitCommit, err error) {
	out, _, err := c.run(ctx, maxListOutput, "for-each-ref", refsFormat, "--sort=-creatordate", "--count="+strconv.Itoa(maxRefs+1),
		"refs/heads", "refs/remotes", "refs/tags")
	if err != nil {
		return nil, 0, nil, err
	}
	refs, more = parseRefs(out)
	return refs, more, c.recent(ctx), nil
}

// parseRefs reads the lines of refsFormat: at most maxRefs of them, and how
// many were left out.
func parseRefs(out []byte) (refs []GitRef, more int) {
	refs = []GitRef{}
	for _, line := range strings.Split(string(out), "\n") {
		r, ok := parseRef(line)
		switch {
		case !ok:
		case len(refs) >= maxRefs:
			more++
		default:
			refs = append(refs, r)
		}
	}
	return refs, more
}

// parseRef reads one line: a branch or tag that leads to a commit.
func parseRef(line string) (GitRef, bool) {
	f := strings.Split(line, "\x00")
	if len(f) != 6 {
		return GitRef{}, false
	}
	full, typ, id, ptyp, pid := f[0], f[1], f[2], f[3], f[4]
	if typ == "tag" && ptyp != "" {
		typ, id = ptyp, pid
	}
	if typ != "commit" || !hashRe.MatchString(id) || !utf8.ValidString(full) {
		return GitRef{}, false
	}
	kind, name, ok := refKind(full)
	if !ok {
		return GitRef{}, false
	}
	r := GitRef{Name: redact.Line(name, maxRefText), Value: name, Kind: kind, ID: id, Date: unixTime(f[5])}
	if r.Name != name || !RefOK(name) {
		r.Value = id
	}
	return r, true
}

// refKind tells what a full ref name is and its short name; a remote's HEAD
// is not listed.
func refKind(full string) (kind, name string, ok bool) {
	if name, ok = strings.CutPrefix(full, "refs/heads/"); ok {
		return "branch", name, true
	}
	if name, ok = strings.CutPrefix(full, "refs/remotes/"); ok {
		return "remote", name, !strings.HasSuffix(name, "/HEAD")
	}
	name, ok = strings.CutPrefix(full, "refs/tags/")
	return "tag", name, ok
}

// recent lists the newest commits of all branches and tags: none for a clone
// without commits or one git cannot walk, which still offers its branches and
// tags.
func (c clone) recent(ctx context.Context) []GitCommit {
	recent := []GitCommit{}
	out, _, err := c.run(ctx, maxListOutput, "log", "--no-show-signature", "--no-decorate", "--no-color", "--no-notes", "-z",
		"--date-order", "--branches", "--tags", "--remotes", "--max-count="+strconv.Itoa(maxRecent), recentFormat)
	if err != nil {
		return recent
	}
	for _, rec := range strings.Split(string(out), "\x00") {
		f := strings.SplitN(strings.TrimLeft(rec, "\n"), "\x1f", 3)
		if len(f) != 3 || !hashRe.MatchString(f[0]) {
			continue
		}
		recent = append(recent, GitCommit{ID: f[0], Short: shortID(f[0]), Subject: redact.Line(f[2], 300), Date: unixTime(f[1])})
	}
	return recent
}

func unixTime(s string) *time.Time {
	n, err := strconv.ParseInt(strings.TrimSpace(s), 10, 64)
	if err != nil || n <= 0 {
		return nil
	}
	t := time.Unix(n, 0).UTC()
	return &t
}

// remotes returns the names of the clone's remotes to look in for a
// draft's branches, best first: the remotes whose address names the
// draft's repository ("owner/name"; "origin" first among them), then
// "origin". The addresses are only compared, never passed on.
func (c clone) remotes(ctx context.Context, repo string) ([]string, error) {
	out, _, err := c.run(ctx, 64<<10, "config", "--null", "--get-regexp", remoteURLKeys)
	if err != nil && !errors.Is(err, errExitOne) {
		return nil, err
	}
	var match []string
	for _, rec := range strings.Split(string(out), "\x00") {
		key, url, ok := strings.Cut(strings.TrimLeft(rec, "\n"), "\n")
		name := strings.TrimSuffix(strings.TrimPrefix(key, "remote."), ".url")
		if !ok || name == key || !RefOK(name) || !urlNamesRepo(url, repo) || slices.Contains(match, name) {
			continue
		}
		if name == "origin" {
			match = append([]string{name}, match...)
		} else {
			match = append(match, name)
		}
	}
	if !slices.Contains(match, "origin") {
		match = append(match, "origin")
	}
	return match, nil
}

// urlNamesRepo reports whether a remote's address ends in the repository
// "owner/name" (https://host/owner/name(.git), git@host:owner/name.git).
func urlNamesRepo(url, repo string) bool {
	u := strings.ToLower(strings.TrimSpace(url))
	u = strings.TrimSuffix(strings.TrimSuffix(u, "/"), ".git")
	r := strings.ToLower(repo)
	return r != "" && (strings.HasSuffix(u, "/"+r) || strings.HasSuffix(u, ":"+r))
}

// mergeBase returns the best common ancestor of a and b (full ids), or
// errNoCommonStart.
func (c clone) mergeBase(ctx context.Context, a, b string) (string, error) {
	out, _, err := c.run(ctx, 4<<10, "merge-base", a, b)
	if errors.Is(err, errExitOne) {
		return "", errNoCommonStart
	}
	if err != nil {
		return "", err
	}
	id := strings.TrimSpace(string(out))
	if !hashRe.MatchString(id) {
		return "", problemCannot
	}
	return id, nil
}

// commits lists the commits reachable from compare but not from base,
// newest first, at most MaxCommits; total counts all of them.
func (c clone) commits(ctx context.Context, base, compare string) (list []GitCommit, total int, err error) {
	out, _, err := c.run(ctx, 64, "rev-list", "--count", compare, "^"+base)
	if err != nil {
		return nil, 0, err
	}
	total, err = strconv.Atoi(strings.TrimSpace(string(out)))
	if err != nil {
		return nil, 0, problemCannot
	}
	list = []GitCommit{}
	if total == 0 {
		return list, 0, nil
	}
	out, _, err = c.run(ctx, maxListOutput, "log", "--no-show-signature", "--no-decorate", "--no-color", "--no-notes", "-z",
		"--date-order", "--max-count="+strconv.Itoa(MaxCommits+1), commitFormat, compare, "^"+base)
	if err != nil {
		return nil, 0, err
	}
	list = parseCommits(out)
	if len(list) > MaxCommits {
		list = list[:MaxCommits]
	}
	return list, total, nil
}

// commit reads one commit (the id is a full id).
func (c clone) commit(ctx context.Context, id string) (GitCommit, error) {
	out, _, err := c.run(ctx, 1<<20, "log", "--no-show-signature", "--no-decorate", "--no-color", "--no-notes", "-z",
		"--max-count=1", commitFormat, id)
	if err != nil {
		return GitCommit{}, err
	}
	list := parseCommits(out)
	if len(list) != 1 {
		return GitCommit{}, problemCannot
	}
	return list[0], nil
}

// parseCommits reads records of commitFormat separated by NUL. A record
// that does not start with a commit id (a NUL inside a message) is
// skipped; extra field separators belong to the message.
func parseCommits(out []byte) []GitCommit {
	list := []GitCommit{}
	for _, rec := range strings.Split(string(out), "\x00") {
		f := strings.SplitN(strings.TrimLeft(rec, "\n"), "\x1f", 5)
		if len(f) != 5 || !hashRe.MatchString(f[0]) {
			continue
		}
		c := GitCommit{ID: f[0], Short: shortID(f[0]), Author: redact.Line(f[2], 200)}
		for _, p := range strings.Fields(f[1]) {
			if hashRe.MatchString(p) {
				c.Parents = append(c.Parents, p)
			}
		}
		if t, err := time.Parse(time.RFC3339, strings.TrimSpace(f[3])); err == nil {
			t = t.UTC()
			c.Date = &t
		}
		msg := strings.ToValidUTF8(strings.TrimSpace(strings.ReplaceAll(f[4], "\r\n", "\n")), "�")
		subject, body, _ := strings.Cut(msg, "\n")
		c.Subject = redact.Line(subject, 400)
		body = strings.TrimSpace(body)
		if utf8.RuneCountInString(body) > maxBodyRunes {
			body = string([]rune(body)[:maxBodyRunes-1]) + "…"
		}
		c.Body = redact.String(body)
		list = append(list, c)
	}
	return list
}

// diff returns the diff from the tree of a to the tree of b (full ids;
// a == "" means b against nothing, b's own root). Files that look like
// they hold secrets are listed without their lines. When git's answer is
// larger than the limit, the counts come from a second, smaller reading.
func (c clone) diff(ctx context.Context, a, b string) (Diff, error) {
	args := []string{"diff-tree", "-r", "-p", "-M", "--no-commit-id", "--no-ext-diff", "--no-textconv", "--no-color", "-U3",
		"--src-prefix=a/", "--dst-prefix=b/", "-O" + os.DevNull}
	if a == "" {
		args = append(args, "--root", b)
	} else {
		args = append(args, a, b)
	}
	out, overflow, err := c.run(ctx, maxPatchOutput, args...)
	if err != nil {
		return Diff{}, err
	}
	text := string(out)
	if overflow {
		// Cut at the last complete line.
		if i := strings.LastIndexByte(text, '\n'); i >= 0 {
			text = text[:i+1]
		}
	}
	d := ParseDiff(text)
	hideSecretFiles(&d)
	if overflow {
		d.Truncated = true
		if n := len(d.Files); n > 0 {
			d.Files[n-1].Truncated = true
		}
		nargs := []string{"diff-tree", "-r", "-M", "--numstat", "-z", "--no-ext-diff", "--no-textconv"}
		if a == "" {
			nargs = append(nargs, "--root", b)
		} else {
			nargs = append(nargs, a, b)
		}
		if out, over, err := c.run(ctx, maxListOutput, nargs...); err == nil && !over {
			files, add, del := numstatTotals(out)
			d.Additions, d.Deletions = add, del
			if more := files - len(d.Files); more > 0 {
				d.MoreFiles = more
			}
		}
	}
	return d, nil
}

// numstatTotals counts the files and lines of "diff-tree --numstat -z".
func numstatTotals(out []byte) (files, add, del int) {
	parts := strings.Split(string(out), "\x00")
	for i := 0; i < len(parts); i++ {
		f := strings.SplitN(strings.TrimLeft(parts[i], "\n"), "\t", 3)
		if len(f) != 3 {
			continue
		}
		files++
		if n, err := strconv.Atoi(f[0]); err == nil {
			add += n
		}
		if n, err := strconv.Atoi(f[1]); err == nil {
			del += n
		}
		if f[2] == "" {
			i += 2 // a rename: the old and the new path follow
		}
	}
	return files, add, del
}

// hideSecretFiles keeps files that look like they hold secrets in the
// list (with their counts) but drops their lines.
func hideSecretFiles(d *Diff) {
	for i := range d.Files {
		f := &d.Files[i]
		if redact.IsSecretFile(f.Path) || (f.OldPath != "" && redact.IsSecretFile(f.OldPath)) {
			f.Secret = true
			f.Hunks = []DiffHunk{}
		}
	}
}
