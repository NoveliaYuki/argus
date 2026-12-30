// Package usagesys serves the v3 Usage and System pages: GET /api/v3/usage and
// GET /api/v3/system, and the reports under /api/v3/reports/
// (docs/v3/REPORTS-API.md). In live mode the numbers come from agent-sys commands the
// monitor runs itself (a fixed argument list, never a shell, a timeout, capped
// output); in demo mode from invented fixtures that follow
// docs/v3/PIPELINE-API.md. A part that agent-sys cannot answer is reported as
// not available, never made up.
package usagesys

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"

	"agentmonitor/internal/redact"
	"agentmonitor/internal/runlimit"
)

// MaxOutput is the most bytes one command may print.
const MaxOutput = 8 << 20

// DefaultTimeout is how long one command may run.
const DefaultTimeout = 15 * time.Second

var envName = regexp.MustCompile(`^[A-Z][A-Z0-9_]{0,63}$`)

// baseEnv are the variables taken over from this process; work.asys.env adds
// to (and may replace) them.
var baseEnv = []string{"PATH", "HOME", "LANG", "LC_ALL", "TMPDIR", "USER", "LOGNAME"}

// Runner runs asys with fixed argument lists.
type Runner struct {
	Bin     string
	Env     []string
	Timeout time.Duration
	// life ends when the runner is closed; open counts the calls and the
	// commands that Close then waits for.
	life context.Context
	end  context.CancelFunc
	mu   sync.Mutex
	open sync.WaitGroup
}

// NewRunner checks the configured program and builds the environment. It
// returns an error that says what is wrong with work.asys.
func NewRunner(bin string, env map[string]string, timeout time.Duration) (*Runner, error) {
	if bin == "" {
		return nil, errors.New("work.asys.bin is not set")
	}
	if !filepath.IsAbs(bin) || strings.ContainsRune(bin, 0) {
		return nil, errors.New("work.asys.bin must be an absolute path")
	}
	if timeout <= 0 {
		timeout = DefaultTimeout
	}
	vars := map[string]string{}
	for _, k := range baseEnv {
		if v, ok := os.LookupEnv(k); ok {
			vars[k] = v
		}
	}
	for k, v := range env {
		if !envName.MatchString(k) || strings.ContainsRune(v, 0) {
			return nil, fmt.Errorf("work.asys.env: %q is not a plain variable", k)
		}
		vars[k] = v
	}
	r := &Runner{Bin: bin, Timeout: timeout}
	r.life, r.end = context.WithCancel(context.Background())
	for k, v := range vars {
		r.Env = append(r.Env, k+"="+v)
	}
	return r, nil
}

type capped struct {
	buf  bytes.Buffer
	max  int
	over bool
}

func (c *capped) Write(p []byte) (int, error) {
	if room := c.max - c.buf.Len(); len(p) > room {
		c.over = true
		if room > 0 {
			c.buf.Write(p[:room])
		}
		return len(p), nil
	}
	return c.buf.Write(p)
}

func firstLine(b []byte) string {
	for _, l := range strings.Split(string(b), "\n") {
		if l = strings.TrimSpace(l); l != "" {
			return redact.Line(l, 300)
		}
	}
	return ""
}

// ExitError is asys ending with a code other than 0.
type ExitError struct {
	Code int
	Msg  string // the first line of standard error, redacted
	// Missing: this asys does not have the command. Refused: it has it and
	// does not answer this caller.
	Missing, Refused bool
}

func (e *ExitError) Error() string {
	return fmt.Sprintf("asys exited with code %d: %s", e.Code, e.Msg)
}

// errTooBig marks an answer that was cut at MaxOutput.
var errTooBig = fmt.Errorf("asys printed more than %d MB", MaxOutput>>20)

// errNotJSON marks an answer that is not one whole JSON object.
var errNotJSON = errors.New("asys did not print a JSON object")

// maxErrors is how much of standard error is kept: a usage text comes before
// the line that names what is wrong.
const maxErrors = 64 << 10

// Close ends the commands that run and lets none start. It returns when they
// and those who wait for them are gone, or when ctx ends.
func (r *Runner) Close(ctx context.Context) error {
	r.mu.Lock()
	r.end()
	r.mu.Unlock()
	gone := make(chan struct{})
	go func() {
		r.open.Wait()
		close(gone)
	}()
	select {
	case <-gone:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

// enter counts one more for Close to wait for; an error once it is closed.
func (r *Runner) enter() error {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.life.Err() != nil {
		return errClosed
	}
	r.open.Add(1)
	return nil
}

var errClosed = errors.New("the monitor is stopping")

// Run runs asys with args and returns its standard output.
func (r *Runner) Run(parent context.Context, args ...string) ([]byte, error) {
	if err := r.enter(); err != nil {
		return nil, err
	}
	defer r.open.Done()
	// Who waits, also for a command that rests, leaves when the runner closes.
	ctx, cancel := context.WithCancel(parent)
	defer cancel()
	defer context.AfterFunc(r.life, cancel)()
	return runlimit.DoContext(ctx, runlimit.Key(r.Env, append([]string{r.Bin}, args...)...), 0, func(rctx context.Context) ([]byte, error) {
		return r.run1(rctx, args)
	})
}

// run1 is one run of the program.
func (r *Runner) run1(parent context.Context, args []string) ([]byte, error) {
	if err := r.enter(); err != nil {
		return nil, err
	}
	defer r.open.Done()
	ctx, cancel := context.WithTimeout(parent, r.Timeout)
	defer cancel()
	defer context.AfterFunc(r.life, cancel)()
	cmd := exec.CommandContext(ctx, r.Bin, args...)
	cmd.Env = r.Env
	cmd.Dir = os.TempDir()
	out, errb := &capped{max: MaxOutput}, &capped{max: maxErrors}
	cmd.Stdout, cmd.Stderr = out, errb
	cmd.WaitDelay = 2 * time.Second
	err := cmd.Run()
	if ctx.Err() == context.DeadlineExceeded {
		return nil, fmt.Errorf("asys did not answer within %s", r.Timeout)
	}
	if parent.Err() != nil {
		return nil, parent.Err()
	}
	var ee *exec.ExitError
	if err != nil && !errors.As(err, &ee) {
		return nil, fmt.Errorf("asys could not be started: %s", redact.Line(err.Error(), 200))
	}
	if ee != nil {
		msg := firstLine(errb.buf.Bytes())
		if msg == "" {
			msg = "no message"
		}
		all := errb.buf.String()
		return nil, &ExitError{Code: ee.ExitCode(), Msg: msg,
			Missing: ee.ExitCode() == 2 && strings.Contains(all, "invalid choice"),
			Refused: ee.ExitCode() == 2 && strings.HasPrefix(all, "REFUSED: ")}
	}
	if out.over {
		return nil, errTooBig
	}
	return out.buf.Bytes(), nil
}

// JSON runs asys and decodes its output (one JSON object).
func (r *Runner) JSON(ctx context.Context, args ...string) (map[string]any, error) {
	b, err := r.Run(ctx, args...)
	if err != nil {
		return nil, err
	}
	var v map[string]any
	dec := json.NewDecoder(bytes.NewReader(b))
	if err := dec.Decode(&v); err != nil || v == nil {
		return nil, errNotJSON
	}
	return v, nil
}
