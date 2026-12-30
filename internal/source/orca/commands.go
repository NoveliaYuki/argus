package orca

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
	"time"

	"agentmonitor/internal/redact"
)

// The orca commands this source may run. Each has a fixed argument shape;
// Allowed refuses everything else before anything is started. These are
// the read-only commands a reading runs, and the next
// page of a run history (the same command with the page token
// an answer named).
var (
	sinceRe   = regexp.MustCompile(`^[1-9][0-9]{0,3}[mhdw]$`)
	botNameRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$`)
	jobIDRe   = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$`)
	// cursorRe: the page token an answer of "automations runs" names for
	// its next page; never a flag.
	cursorRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._:=+/-]{0,255}$`)
)

// Limits for command output.
const (
	maxOutput = 32 << 20 // bytes of standard output
	maxStderr = 4 << 10  // bytes of standard error kept for messages
)

// Allowed reports whether args (the arguments after the orca command name)
// form one of the read-only commands this source may run. The value
// arguments are checked too, so no flag can be smuggled in through them.
func Allowed(args []string) error {
	if readOnly(args) {
		return nil
	}
	return fmt.Errorf("refused to run orca %s: not one of the read-only commands this monitor may use", redact.Line(strings.Join(args, " "), 80))
}

// readOnly matches args against each allowed command and checks its values.
func readOnly(args []string) bool {
	switch {
	case match(args, "worktree", "ps", "--json", "--since", "*"):
		return sinceRe.MatchString(args[4])
	case match(args, "orchestration", "inbox", "--json", "--full", "--limit", "*"):
		return isLimit(args[5])
	case match(args, "bot", "chats", "--bot", "*", "--json"):
		return botNameRe.MatchString(args[3])
	case match(args, "bot", "list", "--json"), match(args, "automations", "list", "--json"):
		return true
	case match(args, "automations", "runs", "--id", "*", "--json"):
		return jobIDRe.MatchString(args[3])
	case match(args, "automations", "runs", "--id", "*", "--cursor", "*", "--json"):
		// The next page of a run history, only with the token an answer
		// named.
		return jobIDRe.MatchString(args[3]) && cursorRe.MatchString(args[5])
	}
	return false
}

// isLimit: a number of messages from 1 to 1000, written plainly.
func isLimit(s string) bool {
	n, err := strconv.Atoi(s)
	return err == nil && n >= 1 && n <= 1000 && strconv.Itoa(n) == s
}

// match compares args with a pattern; "*" matches any single argument.
func match(args []string, pattern ...string) bool {
	if len(args) != len(pattern) {
		return false
	}
	for i, p := range pattern {
		if p != "*" && args[i] != p {
			return false
		}
	}
	return true
}

// Argument lists of the allowed commands.
func argsWorktreePS(since string) []string {
	return []string{"worktree", "ps", "--json", "--since", since}
}
func argsInbox(limit int) []string {
	return []string{"orchestration", "inbox", "--json", "--full", "--limit", strconv.Itoa(limit)}
}
func argsBotChats(name string) []string { return []string{"bot", "chats", "--bot", name, "--json"} }
func argsBotList() []string             { return []string{"bot", "list", "--json"} }
func argsAutomationsList() []string     { return []string{"automations", "list", "--json"} }
func argsAutomationRuns(id string) []string {
	return []string{"automations", "runs", "--id", id, "--json"}
}
func argsAutomationRunsPage(id, cursor string) []string {
	return []string{"automations", "runs", "--id", id, "--cursor", cursor, "--json"}
}

// Runner runs a program with arguments and returns its standard output. The
// source only calls it with arguments that passed Allowed.
type Runner interface {
	Run(ctx context.Context, program string, args []string) ([]byte, error)
}

// execRunner starts the program directly (never through a shell), with no
// standard input, bounded output and the context's deadline.
type execRunner struct{}

// errNotFound is returned when the orca program cannot be found.
var errNotFound = errors.New("the orca command was not found; is Orca installed? (or set source.orcaCommand)")

// Run starts the program and returns its standard output.
func (execRunner) Run(ctx context.Context, program string, args []string) ([]byte, error) {
	cmd := exec.CommandContext(ctx, program, args...)
	out := &capBuffer{max: maxOutput}
	errb := &capBuffer{max: maxStderr}
	cmd.Stdin = nil
	cmd.Stdout = out
	cmd.Stderr = errb
	cmd.WaitDelay = 2 * time.Second
	err := cmd.Run()
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	if err != nil {
		var pe *fs.PathError
		if errors.Is(err, exec.ErrNotFound) || (errors.As(err, &pe) && errors.Is(err, fs.ErrNotExist)) {
			return nil, errNotFound
		}
		msg := strings.TrimSpace(errb.String())
		if i := strings.IndexByte(msg, '\n'); i >= 0 {
			msg = msg[:i]
		}
		if msg != "" {
			return nil, fmt.Errorf("%v: %s", err, redact.Line(msg, 160))
		}
		return nil, err
	}
	if out.overflow {
		return nil, fmt.Errorf("the output was larger than %d MiB", maxOutput>>20)
	}
	return out.Bytes(), nil
}

// capBuffer keeps at most max bytes and remembers that more came. It
// deliberately has no ReadFrom method, so io.Copy goes through Write.
type capBuffer struct {
	buf      bytes.Buffer
	max      int
	overflow bool
}

// Write keeps what still fits and takes the rest as written.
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

// Bytes returns what was kept.
func (b *capBuffer) Bytes() []byte { return b.buf.Bytes() }

// String returns what was kept, as text.
func (b *capBuffer) String() string { return b.buf.String() }
