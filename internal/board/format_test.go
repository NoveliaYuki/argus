package board

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// The card format changed its headings: the monitor reads both.

const newFormatCard = `---
id: PND-010
project: pond
title: Fix the failing suite
status: todo
raised_by: ferret via heron
---

## Owner's requirements (verbatim)

## Summary
The pond suite fails on the water test.

## First step
Run the water test alone.

## Where it ran
The nightly full run on the build machine.

## Failures
- water_test: expected green got blue
- reeds_test: timeout token=sk-abcdefghijklmnopqrstuvwxyz123456

## Commits since last green
- 3f1c9ab Greener pads
- 9ab2c4d Softer water

## Log excerpt
FAIL water_test
  expected: green
  got: blue

## Context
Raised by the sentinel after two red nights.

## Acceptance criteria (each needs proof)
- [ ] C1 (rev 1): The suite is green.
`

const newFormatOwnerCard = `---
id: PND-011
project: pond
title: Make it green
status: todo
raised_by: owner
---

## Owner's requirements (verbatim)
### 2026-12-13T10:00:00Z | sha256:3f1c9ab2aa11bb22
> make the pads green
> and keep the water blue

## Summary
Pads green, water blue.
`

const oldFormatNotOwnerCard = `---
id: PND-012
project: pond
title: Old card by a sentinel
status: todo
---

## Owner's words (verbatim, never edited)
(not from the owner: raised by Heron)

## What it means (the orchestrator's summary, not the owner's words)
An old summary.
`

const oldFormatOriginCard = `---
id: PND-013
project: pond
title: Old card with origin
status: todo
origin: Ferret
---

## Owner's words (verbatim, never edited)

## What it means (the summary)
Another old summary.
`

func build(t *testing.T, id, text string) (*Card, *parsed) {
	t.Helper()
	p, err := parseCard(text)
	if err != nil {
		t.Fatal(err)
	}
	c, err := buildCard(p, "pond", id, time.Now())
	if err != nil {
		t.Fatal(err)
	}
	return c, p
}

func TestNewFormatSections(t *testing.T) {
	c, p := build(t, "PND-010", newFormatCard)
	if len(p.words()) != 0 {
		t.Fatalf("an empty requirements section means the owner did not ask: %+v", p.words())
	}
	if p.summary() != "The pond suite fails on the water test." {
		t.Fatalf("summary: %q", p.summary())
	}
	if c.RaisedBy != "ferret via heron" {
		t.Fatalf("raised by: %q", c.RaisedBy)
	}
	got := []string{}
	for _, s := range p.optional() {
		got = append(got, s.ID)
	}
	if strings.Join(got, ",") != "first-step,where-it-ran,failures,commits,log,context" {
		t.Fatalf("the optional sections come in the fixed order: %v", got)
	}
	secs := p.optional()
	if strings.Contains(secs[2].Text, "sk-abcdef") || !strings.Contains(secs[2].Text, "water_test") {
		t.Fatalf("failures are redacted: %q", secs[2].Text)
	}
	if !strings.Contains(secs[4].Text, "\n  expected: green") || secs[4].Title != "Log excerpt" {
		t.Fatalf("the log keeps its line breaks and indents: %q", secs[4].Text)
	}
	if c.Criteria.Total != 1 {
		t.Fatalf("the criteria still follow the optional sections: %+v", c.Criteria)
	}
}

func TestNewFormatOwnerRequirements(t *testing.T) {
	c, p := build(t, "PND-011", newFormatOwnerCard)
	w := p.words()
	if len(w) != 1 || w[0].Text != "make the pads green\nand keep the water blue" || w[0].Hash != "3f1c9ab2aa11" {
		t.Fatalf("requirements are the verbatim prompt: %+v", w)
	}
	if c.RaisedBy != "owner" || len(p.optional()) != 0 {
		t.Fatalf("%+v %v", c.RaisedBy, p.optional())
	}
}

func TestOldFormatStillRead(t *testing.T) {
	c, p := build(t, "PND-012", oldFormatNotOwnerCard)
	if len(p.words()) != 0 || p.summary() != "An old summary." {
		t.Fatalf("old headings: words %v summary %q", p.words(), p.summary())
	}
	if c.RaisedBy != "Heron" {
		t.Fatalf("an old \"not from the owner: raised by X\" line maps to raised by X: %q", c.RaisedBy)
	}
	c, p = build(t, "PND-013", oldFormatOriginCard)
	if c.RaisedBy != "Ferret" || len(p.words()) != 0 || p.summary() != "Another old summary." {
		t.Fatalf("origin maps to raised by: %+v", c.RaisedBy)
	}
	c, _ = build(t, "PND-001", goodCard)
	if c.RaisedBy != "" {
		t.Fatalf("an old card the owner raised has no raiser: %q", c.RaisedBy)
	}
}

func TestOriginOf(t *testing.T) {
	for in, want := range map[string]string{
		"":                           "false owner You",
		"owner":                      "false owner You",
		"conductor for the owner":    "false owner You",
		"orchestrator for the owner": "false owner You",
		"suites":                     "true suites Tests",
		"ferret via heron":           "true bot Heron",
		"heron":                      "true bot Heron",
		"lumen via janitor":          "true bot Janitor",
		"stranger":                   "true bot Stranger",
	} {
		auto, kind, name := originOf(in, testBots, "pond")
		got := strings.TrimSpace(strings.Join([]string{map[bool]string{true: "true", false: "false"}[auto], kind, name}, " "))
		if got != want {
			t.Errorf("%q: got %q want %q", in, got, want)
		}
	}
}

func TestOldCardsDeriveTheirOrigin(t *testing.T) {
	s := newScanner(t.TempDir())
	for id, want := range map[string]struct {
		text string
		auto bool
		name string
	}{
		"PND-012": {oldFormatNotOwnerCard, true, "Heron"},
		"PND-013": {oldFormatOriginCard, true, "Ferret"},
		"PND-001": {goodCard, false, "You"},
		"PND-011": {newFormatOwnerCard, false, "You"},
		"PND-010": {newFormatCard, true, "Heron"},
	} {
		c, p := build(t, id, want.text)
		s.decorate(c, p, testBots)
		if c.Auto != want.auto || c.OriginName != want.name {
			t.Errorf("%s: auto %v name %q, want %v %q", id, c.Auto, c.OriginName, want.auto, want.name)
		}
	}
}

func TestWorkflowRefusal(t *testing.T) {
	want := map[string]string{
		"todo>todo": "already", "todo>in-progress": "", "todo>on-hold": "Put a To do card in progress first.", "todo>done": "Put a To do card in progress first.",
		"in-progress>todo": "", "in-progress>on-hold": "", "in-progress>done": "", "in-progress>in-progress": "already",
		"on-hold>todo": "", "on-hold>in-progress": "", "on-hold>done": "A card goes to Done only from In progress.",
		"done>todo": "Done is final.", "done>in-progress": "Done is final.", "done>on-hold": "Done is final.", "done>done": "Done is final.",
	}
	for k, w := range want {
		from, to, _ := strings.Cut(k, ">")
		got := WorkflowRefusal(from, to)
		if (w == "") != (got == "") || (w != "" && w != "already" && got != w) || (w == "already" && !strings.Contains(got, "already") && from != "done") {
			t.Errorf("%s: got %q want %q", k, got, w)
		}
	}
	if WorkflowRefusal("todo", "canceled") == "" || WorkflowRefusal("todo", "x") == "" {
		t.Fatal("only the four columns are places to move to")
	}
}

func TestMoveArgsAndChecks(t *testing.T) {
	if got := strings.Join(Args("/b", Action{Action: "move", Card: "A-1", Status: "done", Reason: "all merged"}), " "); got != "--board /b --as owner --json move A-1 done --reason=all merged" {
		t.Fatal(got)
	}
	if got := strings.Join(Args("/b", Action{Action: "move", Card: "A-1", Status: "todo"}), " "); got != "--board /b --as owner --json move A-1 todo" {
		t.Fatal(got)
	}
	s, out := toolService(t, "")
	writeFile(t, filepath.Join(s.set.Dir, "pond", "PND-001.md"), "---\nid: PND-001\ntitle: Busy\nstatus: in-progress\n---\n")
	s.scanNow(false)
	for name, a := range map[string]Action{
		"to do to hold":         {Action: "move", Card: "PND-002", Status: "on-hold", Reason: "x"},
		"to do to done":         {Action: "move", Card: "PND-002", Status: "done"},
		"hold needs a reason":   {Action: "move", Card: "PND-001", Status: "on-hold"},
		"not a column":          {Action: "move", Card: "PND-001", Status: "canceled"},
		"same column":           {Action: "move", Card: "PND-001", Status: "in-progress"},
		"unknown card":          {Action: "move", Card: "NOPE-1", Status: "done"},
		"status is an option":   {Action: "move", Card: "PND-001", Status: "--force"},
		"reason too long":       {Action: "move", Card: "PND-001", Status: "on-hold", Reason: strings.Repeat("x", MaxHoldRunes+1)},
		"the card is not an id": {Action: "move", Card: "../x", Status: "done"},
	} {
		if res, code := s.Run(context.Background(), a); code == 200 || res.OK {
			t.Errorf("%s was run: %d %+v", name, code, res)
		}
	}
	if _, err := os.Stat(out); err == nil {
		t.Fatal("the tool was started for a refused move")
	}
	res, code := s.Run(context.Background(), Action{Action: "move", Project: "pond", Card: "PND-001", Status: "on-hold", Reason: "waiting\nfor $(id)"})
	if code != 200 || !res.OK {
		t.Fatalf("%d %+v", code, res)
	}
	b, _ := os.ReadFile(out)
	var got struct{ Args []string }
	unmarshal(t, b, &got)
	if strings.Join(got.Args[5:], "|") != "move|PND-001|on-hold|--reason=waiting for $(id)" {
		t.Fatalf("%q", got.Args)
	}
}

func TestRejectArgsKeepTheReasonInOneArgument(t *testing.T) {
	got := Args("/b", Action{Action: "reject", Card: "PND-002", Reason: "--force and more", Status: "done"})
	want := []string{"--board", "/b", "--as", "owner", "--json", "reject", "PND-002", "--reason=--force and more"}
	if strings.Join(got, "|") != strings.Join(want, "|") {
		t.Fatalf("got %q want %q", got, want)
	}
}

func TestRejectRefusalsDoNotStartTheTool(t *testing.T) {
	s, out := toolService(t, "")
	writeFile(t, filepath.Join(s.set.Dir, "pond", "PND-004.md"), "---\nid: PND-004\ntitle: Finished\nstatus: done\n---\n")
	s.scanNow(false)
	for name, c := range map[string]struct {
		a    Action
		code int
		msg  string
	}{
		"no reason":          {Action{Action: "reject", Card: "PND-002"}, 400, "A rejection needs a reason."},
		"blank reason":       {Action{Action: "reject", Card: "PND-002", Reason: " \n\t "}, 400, "A rejection needs a reason."},
		"reason too long":    {Action{Action: "reject", Card: "PND-002", Reason: strings.Repeat("x", MaxHoldRunes+1)}, 400, "longer than"},
		"done card":          {Action{Action: "reject", Card: "PND-004", Reason: "late"}, 409, "Done is final."},
		"done card no why":   {Action{Action: "reject", Card: "PND-004"}, 409, "Done is final."},
		"unknown card":       {Action{Action: "reject", Card: "NOPE-1", Reason: "late"}, 404, "does not hold"},
		"the card is no id":  {Action{Action: "reject", Card: "../x", Reason: "late"}, 400, "not a card id"},
		"action not allowed": {Action{Action: "remove", Card: "PND-002", Reason: "late"}, 400, "reject"},
	} {
		res, code := s.Run(context.Background(), c.a)
		if code != c.code || res.OK || !strings.Contains(res.Message, c.msg) {
			t.Errorf("%s: %d %+v, want %d with %q", name, code, res, c.code, c.msg)
		}
	}
	if _, err := os.Stat(out); err == nil {
		t.Fatal("the tool was started for a refused rejection")
	}
}

func TestRejectRunsTheToolWithTheReason(t *testing.T) {
	s, out := toolService(t, "")
	res, code := s.Run(context.Background(), Action{Action: "reject", Project: "pond", Card: "PND-002", Status: "done", Reason: "  not\nwanted: $(id) --force "})
	if code != 200 || !res.OK {
		t.Fatalf("%d %+v", code, res)
	}
	b, err := os.ReadFile(out)
	if err != nil {
		t.Fatal(err)
	}
	var got struct{ Args []string }
	if err := json.Unmarshal(b, &got); err != nil {
		t.Fatal(err)
	}
	want := []string{"--board", s.set.Dir, "--as", "owner", "--json", "reject", "PND-002", "--reason=not wanted: $(id) --force"}
	if strings.Join(got.Args, "|") != strings.Join(want, "|") {
		t.Fatalf("got %q want %q", got.Args, want)
	}
}

func TestRefusalDoesNotEchoASecret(t *testing.T) {
	s, _ := toolService(t, "")
	id := "sk-abcdefghijklmnopqrstuvwxyz123456"
	res, code := s.Run(context.Background(), Action{Action: "reject", Card: id, Reason: "late"})
	if code != 404 || strings.Contains(res.Message, id) {
		t.Fatalf("%d %q", code, res.Message)
	}
}

func TestHoldFollowsTheWorkflow(t *testing.T) {
	s, out := toolService(t, "")
	addCard(t, s, "PND-004", "on-hold")
	addCard(t, s, "PND-005", "done")
	for name, c := range map[string]struct {
		card string
		code int
		msg  string
	}{
		"to do card":   {"PND-002", 409, "Put a To do card in progress first."},
		"card on hold": {"PND-004", 409, "already"},
		"done card":    {"PND-005", 409, "Done is final."},
	} {
		res, code := s.Run(context.Background(), Action{Action: "hold", Card: c.card, Reason: "waiting"})
		if code != c.code || res.OK || !strings.Contains(res.Message, c.msg) {
			t.Errorf("%s: %d %+v, want %d with %q", name, code, res, c.code, c.msg)
		}
	}
	if _, err := os.Stat(out); err == nil {
		t.Fatal("the tool was started for a refused hold")
	}
}

func TestRaisedByBot(t *testing.T) {
	for in, want := range map[string]string{
		"ferret": "ferret", "Ferret": "ferret", "heron via sentinel": "heron", "mole via ferret": "mole", "owner": "",
		"conductor for the owner": "", "orchestrator for the owner": "", "suites": "", "stranger": "", "": "",
	} {
		if got := raisedByBot(in, testBots, "pond"); got != want {
			t.Errorf("%q: got %q want %q", in, got, want)
		}
	}
}
