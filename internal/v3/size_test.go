//go:build !windows

package v3

import (
	"fmt"
	"strings"
	"testing"
)

// The same answer is served under the limit and refused over it, so it is the
// size that refuses it; it is not cut and parsed.
func TestLiveHugeOutputIsRefused(t *testing.T) {
	answer := func(n int) (int, map[string]any) {
		bin, _, _ := fakeAsys(t, fmt.Sprintf(`printf '{"schema":1,"x":"'; head -c %d /dev/zero | tr '\0' a; printf '"}'`, n))
		_, ts := newServer(t, liveOpts(bin))
		return get(t, ts.URL+"/api/v3/task/T-7")
	}
	if code, m := answer(1000); code != 200 || m["x"] != strings.Repeat("a", 1000) {
		t.Errorf("a small answer: %d %v", code, m["error"])
	}
	code, m := answer(maxOutput)
	msg, _ := m["error"].(string)
	if code != 502 || !strings.Contains(msg, "more than 8 MB") || m["x"] != nil {
		t.Errorf("a huge answer: %d %q", code, msg)
	}
}
