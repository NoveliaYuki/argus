//go:build !windows

package v3

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	"agentmonitor/internal/config"
	"agentmonitor/internal/entities"
	"agentmonitor/internal/push"
)

func TestASlowReadingDoesNotDelayTheNextEvent(t *testing.T) {
	bin, _, _ := fakeAsys(t, `sleep 2
echo '{"schema":1}'`)
	file := filepath.Join(t.TempDir(), "db")
	if err := os.WriteFile(file, []byte("0"), 0o600); err != nil {
		t.Fatal(err)
	}
	s := New(Options{Asys: config.Asys{Bin: bin, Timeout: 10}})
	w := s.Pipeline().OnEntities(func([]string, map[entities.Key]entities.Item) {}).Files(&push.Files{Paths: []string{file}})
	got := make(chan struct{}, 16)
	stop := w.Start(func(string, any) { got <- struct{}{} })
	defer stop()
	for i, text := range []string{"1", "22"} {
		time.Sleep(200 * time.Millisecond)
		if err := os.WriteFile(file, []byte(text), 0o600); err != nil {
			t.Error(err)
		}
		select {
		case <-got:
		case <-time.After(time.Second):
			t.Fatalf("change %d: the event waited for the reading", i+1)
		}
	}
}
