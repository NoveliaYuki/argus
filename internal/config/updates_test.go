package config

import (
	"slices"
	"strings"
	"testing"
)

// updates.dir is a full path, and a new one needs a restart.
func TestTheReleasesFolderIsAFullPath(t *testing.T) {
	for _, dir := range []string{"releases", "../releases", "./releases"} {
		c, err := Parse([]byte(with(`"updates":{"dir":"` + dir + `"}`)))
		if err == nil || !strings.Contains(err.Error(), "updates.dir") {
			t.Errorf("%q was taken: %v %v", dir, c, err)
		}
	}
	parsed := func(rest string) *Config {
		c, err := Parse([]byte(with(rest)))
		must(t, err)
		return c
	}
	none, home, full := parsed(`"updates":{}`), parsed(`"updates":{"dir":"~/releases"}`), parsed(`"updates":{"dir":"/srv/releases"}`)
	for _, change := range [][2]*Config{{none, home}, {home, full}, {full, none}} {
		if _, restart := Merge(change[0], change[1]); !slices.Equal(restart, []string{"updates"}) {
			t.Errorf("from %q to %q: restart %q", change[0].Updates.Dir, change[1].Updates.Dir, restart)
		}
	}
	if _, restart := Merge(home, home); len(restart) != 0 {
		t.Errorf("nothing changed: restart %q", restart)
	}
}
