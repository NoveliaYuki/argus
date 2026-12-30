package config

import (
	"strings"
	"testing"
)

func boardConfig(board string) string {
	return `{"version":1,"source":{"kind":"demo"},"board":` + board + `,"bots":[{"id":"a","name":"A"}]}`
}

func TestBoardSettings(t *testing.T) {
	c, err := Parse([]byte(boardConfig(`{"dir":"~/boards/x","command":"/opt/tools/board"}`)))
	if err != nil {
		t.Fatal(err)
	}
	if c.BoardKind() != BoardFolder || c.BoardCommand() != "/opt/tools/board" || strings.HasPrefix(c.BoardDir(), "~") {
		t.Fatalf("%+v", c.Board)
	}
	c, err = Parse([]byte(boardConfig(`{}`)))
	if err != nil || c.BoardKind() != BoardDemo {
		t.Fatalf("demo source without a folder shows the invented board: %v %q", err, c.BoardKind())
	}
}

func TestBoardProblems(t *testing.T) {
	for name, board := range map[string]string{
		"relative dir":     `{"dir":"boards"}`,
		"relative command": `{"command":"board"}`,
		"shell symbols":    `{"command":"/opt/board; rm -rf /"}`,
		"unknown field":    `{"folder":"/x"}`,
		"a folder":         `{"command":"/opt/tools/"}`,
	} {
		if _, err := Parse([]byte(boardConfig(board))); err == nil {
			t.Errorf("%s: want a problem", name)
		}
	}
}

func TestBoardReloadsLive(t *testing.T) {
	run, _ := Parse([]byte(boardConfig(`{}`)))
	re, _ := Parse([]byte(boardConfig(`{"dir":"/x/y","command":"/x/tool"}`)))
	merged, restart := Merge(run, re)
	if merged.Board.Dir != "/x/y" || merged.Board.Command != "/x/tool" {
		t.Fatalf("%+v", merged.Board)
	}
	for _, r := range restart {
		if strings.Contains(r, "board") {
			t.Fatalf("board needs no restart: %v", restart)
		}
	}
}

func TestBoardReviewerRoles(t *testing.T) {
	c, err := Parse([]byte(boardConfig(`{"reviewerRoles":["Checker"," auditor "]}`)))
	if err != nil {
		t.Fatal(err)
	}
	if got := strings.Join(c.BoardReviewerRoles(), ","); got != "checker,auditor" {
		t.Fatal(got)
	}
	c, _ = Parse([]byte(boardConfig(`{}`)))
	if got := strings.Join(c.BoardReviewerRoles(), ","); got != "reviewer" {
		t.Fatal(got)
	}
	if _, err := Parse([]byte(boardConfig(`{"reviewerRoles":[""]}`))); err == nil {
		t.Fatal("an empty role word is a problem")
	}
}
