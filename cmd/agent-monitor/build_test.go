package main

import (
	"regexp"
	"testing"
)

func TestBuildID(t *testing.T) {
	a, b := buildID(webFS()), buildID(webFS())
	if !regexp.MustCompile(`^[0-9a-f]{16}$`).MatchString(a) || a != b {
		t.Errorf("build id %q, again %q", a, b)
	}
	old := version
	version = "other"
	defer func() { version = old }()
	if c := buildID(webFS()); c == a {
		t.Error("a different version gives the same build id")
	}
}
