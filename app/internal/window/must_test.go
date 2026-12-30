package window

import "testing"

// must ends the test when a step it cannot go on without fails.
func must(t testing.TB, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}
