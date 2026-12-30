package config

import "testing"

// The problems of a file come out in the same order every time, also those
// about the entries of a table.
func TestProblemsComeInOneOrder(t *testing.T) {
	const file = `{"version":1,"bots":[{"id":"top"}],"work":{"asys":{"bin":"/asys","env":{"A":"","B":"","C":"","D":"","E":""},"watch":{"f":[],"g":[],"h":[],"i":[]}}}}`
	_, first := Parse([]byte(file))
	if first == nil {
		t.Fatal("accepted")
	}
	for range 50 {
		if _, err := Parse([]byte(file)); err == nil || err.Error() != first.Error() {
			t.Fatalf("got %v\nfirst %v", err, first)
		}
	}
}
