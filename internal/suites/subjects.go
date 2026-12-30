package suites

import (
	"bytes"
	"context"
	"os"
	"os/exec"
	"strings"
	"time"

	"agentmonitor/internal/redact"
)

// The limits of reading commit subjects.
const (
	subjectTimeout = 3 * time.Second
	subjectRunes   = 200
	maxSubjectLook = 40   // git runs per scan; the rest are read at the next scan
	maxSubjectKeep = 2000 // subjects (and misses) cached
)

// subjectOf reads a commit's subject line from a clone with fixed arguments
// (never a shell): git -C <clone> log -1 --format=%s <sha>. The sha is a
// validated hex string, so it can never be taken for an option.
func subjectOf(dir, sha string) (string, bool) {
	if dir == "" || !hexSHA.MatchString(sha) {
		return "", false
	}
	ctx, cancel := context.WithTimeout(context.Background(), subjectTimeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, "git", "-C", dir, "log", "-1", "--format=%s", sha)
	cmd.Env = []string{"GIT_TERMINAL_PROMPT=0", "GIT_OPTIONAL_LOCKS=0"}
	for _, k := range []string{"PATH", "HOME", "LANG", "LC_ALL", "TMPDIR", "SystemRoot", "USERPROFILE"} {
		if v, ok := os.LookupEnv(k); ok {
			cmd.Env = append(cmd.Env, k+"="+v)
		}
	}
	var out capped
	cmd.Stdout = &out
	cmd.WaitDelay = time.Second
	if err := cmd.Run(); err != nil {
		return "", false
	}
	line := strings.TrimSpace(string(bytes.SplitN(out.Bytes(), []byte("\n"), 2)[0]))
	if line == "" {
		return "", false
	}
	return redact.Line(line, subjectRunes), true // the subject is redacted, the hash is not
}

// addSubjects fills the subject of every entry whose project has a known
// clone, from the cache or (a few per scan) from git. A commit that cannot
// be read is remembered as having no subject.
func (s *Service) addSubjects(v *View, set Settings) {
	if len(set.Repos) == 0 {
		return
	}
	looked := 0
	get := func(project, sha string) string {
		dir := set.Repos[strings.ToLower(project)]
		if dir == "" || !hexSHA.MatchString(sha) {
			return ""
		}
		key := dir + "\x00" + sha
		s.mu.Lock()
		text, ok := s.subjects[key]
		s.mu.Unlock()
		if ok {
			return text
		}
		if looked >= maxSubjectLook {
			return ""
		}
		looked++
		text, _ = subjectOf(dir, sha)
		s.mu.Lock()
		if len(s.subjects) >= maxSubjectKeep {
			s.subjects = map[string]string{}
		}
		s.subjects[key] = text
		s.mu.Unlock()
		return text
	}
	for _, list := range [][]Entry{v.Running, v.Waiting, v.History} {
		for i := range list {
			list[i].Subject = get(list[i].Project, list[i].Commit)
		}
	}
	for i := range v.Reds {
		v.Reds[i].Subject = get(v.Reds[i].Project, v.Reds[i].Commit)
	}
}

func sameRepos(a, b map[string]string) bool {
	if len(a) != len(b) {
		return false
	}
	for k, v := range a {
		if b[k] != v {
			return false
		}
	}
	return true
}
