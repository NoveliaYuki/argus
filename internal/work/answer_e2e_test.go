package work

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"os/exec"
	"strings"
	"testing"
)

// scratchEnv is the environment the monitor itself runs the command in: the
// caller's, without the settings that mark an agent session (the work system
// gives the owner's name only to a plain process, which the monitor is), and
// with the scratch home. Only the scratch home is ever written to.
func scratchEnv(home string) []string {
	var env []string
	for _, kv := range os.Environ() {
		if !strings.HasPrefix(kv, "ASYS_") && !strings.HasPrefix(kv, "ORCA_") && !strings.HasPrefix(kv, "CLAUDECODE") {
			env = append(env, kv)
		}
	}
	return append(env, "ASYS_HOME="+home)
}

// asysIn runs the real work-system command in a given home and returns what it
// printed; a failure stops the test with the command's own words.
func asysIn(t *testing.T, home string, args ...string) string {
	t.Helper()
	cmd := exec.Command("asys", args...)
	cmd.Env = scratchEnv(home)
	var out, errb bytes.Buffer
	cmd.Stdout, cmd.Stderr = &out, &errb
	if err := cmd.Run(); err != nil {
		t.Fatalf("asys %s: %v\n%s%s", strings.Join(args, " "), err, out.String(), errb.String())
	}
	return out.String()
}

// The real command end to end: a scratch task in a fresh home asks a question,
// the answer goes through this server's answer path with words only, and the
// stored answer is an own-words answer with no option.
func TestAnswerWordsOnlyReachesTheRealCommand(t *testing.T) {
	if _, err := exec.LookPath("asys"); err != nil {
		t.Skipf("skipped: the work-system command (asys) is not on the PATH (%v)", err)
	}
	home := t.TempDir()
	task := strings.TrimSpace(asysIn(t, home, "task", "add", "--as", "Forge", "--title", "scratch", "--coordinator", "Forge", "--check", "true"))
	if !taskRe.MatchString(task) {
		t.Fatalf("the scratch task id: %q", task)
	}
	asysIn(t, home, "task", "ask", "--as", "Forge", task, "--reason", "unspecified", "--about", "the design does not say",
		"--question", "Q?", "--option", "A", "--option", "B", "--recommend", "A")

	// The default answer command, with the home the scratch task lives in.
	s := New(Options{File: home + "/none.json", Env: scratchEnv(home)})
	words := "Neither: use C, please"
	res, code := s.Answer(context.Background(), Answer{Task: task, Words: words})
	if code != 200 || !res.OK {
		t.Fatalf("answer with words only: %d %+v", code, res)
	}

	var shown struct {
		State  string `json:"state"`
		Answer struct {
			Option   string `json:"option"`
			OwnWords bool   `json:"own_words"`
			Words    string `json:"words"`
		} `json:"answer"`
	}
	if err := json.Unmarshal([]byte(asysIn(t, home, "task", "show", task, "--json")), &shown); err != nil {
		t.Fatal(err)
	}
	if !shown.Answer.OwnWords || shown.Answer.Option != "" || strings.TrimSpace(shown.Answer.Words) != words || shown.State == "needs_owner" {
		t.Errorf("stored answer: %+v (state %s)", shown.Answer, shown.State)
	}
}
