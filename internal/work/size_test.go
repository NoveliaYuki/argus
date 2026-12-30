package work

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

// A snapshot file over the limit is refused, not cut and parsed.
func TestAHugeSnapshotFileIsRefused(t *testing.T) {
	path := filepath.Join(t.TempDir(), "status.json")
	if err := os.WriteFile(path, []byte(`{"schema":1,"x":"`+strings.Repeat("a", MaxSnapshotBytes)+`"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := readFile(path); err == nil || !strings.Contains(err.Error(), "larger than") {
		t.Errorf("a huge snapshot: %v", err)
	}
}

// A command's snapshot of exactly the limit is kept; one byte more is refused.
func TestAHugeCommandSnapshotIsRefused(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("the fake command is a shell script")
	}
	printing := func(size int) ([]byte, error) {
		body := fmt.Sprintf(`printf '{"schema":1,"x":"'; head -c %d /dev/zero | tr '\0' a; printf '"}'`, size-len(`{"schema":1,"x":""}`))
		return runCommand(context.Background(), []string{fakeTool(t, "feed", body)}, time.Minute, CommandEnv())
	}
	if b, err := printing(MaxSnapshotBytes); err != nil || len(b) != MaxSnapshotBytes || !json.Valid(b) {
		t.Errorf("a snapshot at the limit: %d bytes, %v", len(b), err)
	}
	if _, err := printing(MaxSnapshotBytes + 1); err == nil || !strings.Contains(err.Error(), "printed more than") {
		t.Errorf("a huge snapshot: %v", err)
	}
}
