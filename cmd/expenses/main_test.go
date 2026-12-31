package main

import (
	"bytes"
	"context"
	"encoding/json"
	"math"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"agentmonitor/internal/v3/expenses"
)

func execCLI(t *testing.T, args ...string) (int, string, string) {
	t.Helper()
	var out, errb bytes.Buffer
	code := run(context.Background(), args, &out, &errb)
	return code, out.String(), errb.String()
}

func mustCLI(t *testing.T, args ...string) string {
	t.Helper()
	code, out, errb := execCLI(t, args...)
	if code != 0 {
		t.Fatalf("cli %v exit=%d stdout=%q stderr=%q", args, code, out, errb)
	}
	return out
}

func TestCLIUsageAndErrors(t *testing.T) {
	if code, _, _ := execCLI(t, "help"); code != 0 {
		t.Fatalf("help exit=%d", code)
	}
	for _, args := range [][]string{
		{},
		{"unknown"},
		{"org"},
		{"org", "nope"},
		{"kind"},
		{"kind", "nope"},
	} {
		if code, _, _ := execCLI(t, args...); code != 2 {
			t.Errorf("%v: exit=%d, want 2", args, code)
		}
	}
}

func TestCLIOrgAndKind(t *testing.T) {
	t.Setenv(envExpensesFile, filepath.Join(t.TempDir(), "ledger.json"))

	mustCLI(t, "org", "add", "--id", "lab", "--name", "Studio Lab", "--color", "gold", "--budget-usd", "500", "--notes", "shared", "--json")
	if out := mustCLI(t, "org", "add", "--id", "personal", "--name", "Personal"); !strings.Contains(out, "personal") {
		t.Fatalf("org add text: %s", out)
	}
	mustCLI(t, "org", "update", "--id", "lab", "--name", "Lab Two", "--color", "cyan", "--budget-usd", "600", "--notes", "new", "--json")
	if out := mustCLI(t, "org", "update", "--id", "lab", "--name", "Lab Three"); !strings.Contains(out, "Lab Three") {
		t.Fatalf("org update text: %s", out)
	}
	if out := mustCLI(t, "org", "list", "--json"); !strings.Contains(out, "Lab Three") {
		t.Fatalf("org list json: %s", out)
	}
	if out := mustCLI(t, "org", "list"); !strings.Contains(out, "personal") {
		t.Fatalf("org list text: %s", out)
	}

	mustCLI(t, "kind", "add", "--id", "contractor", "--label", "Contractor", "--color", "pink", "--json")
	if out := mustCLI(t, "kind", "add", "--id", "travel", "--label", "Travel"); !strings.Contains(out, "travel") {
		t.Fatalf("kind add text: %s", out)
	}
	if out := mustCLI(t, "kind", "list", "--json"); !strings.Contains(out, "contractor") {
		t.Fatalf("kind list json: %s", out)
	}
	if out := mustCLI(t, "kind", "list"); !strings.Contains(out, "travel") {
		t.Fatalf("kind list text: %s", out)
	}
}

func TestCLIEntryAddEditListDelete(t *testing.T) {
	ledger := filepath.Join(t.TempDir(), "ledger.json")
	t.Setenv(envExpensesFile, ledger)
	fixedNow := time.Date(2026, 6, 15, 10, 0, 0, 0, time.UTC)
	prevNow, prevURL := nowFunc, fxBaseURL
	nowFunc = func() time.Time { return fixedNow }
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"date":"2026-06-15","rates":{"EUR":0.91}}`))
	}))
	fxBaseURL = srv.URL
	defer func() {
		nowFunc, fxBaseURL = prevNow, prevURL
		srv.Close()
	}()

	mustCLI(t, "org", "add", "--id", "lab", "--name", "Studio Lab")
	mustCLI(t, "org", "add", "--id", "personal", "--name", "Personal")
	mustCLI(t, "kind", "add", "--id", "contractor", "--label", "Contractor")

	added := addSampleEntry(t)
	if out := mustCLI(t, "--file", ledger, "add",
		"--title", "Manual EUR", "--amount", "90", "--currency", "EUR",
		"--org", "personal", "--kind", "contractor", "--agent", "ops-helper",
		"--reason", "Polish", "--how", "Invoice", "--fx-rate", "0.90",
	); !strings.Contains(out, "manual") {
		t.Fatalf("add manual: %s", out)
	}
	editAndCheckEntry(t, added.ID)
	listAndDeleteEntry(t, added.ID)
}

func addSampleEntry(t *testing.T) expenses.Entry {
	t.Helper()
	out := mustCLI(t, "add",
		"--title", "API demo call", "--amount", "100", "--currency", "USD",
		"--org", "lab", "--kind", "api", "--agent", "demo-producer",
		"--provider", "SpeechAPI", "--model", "v3", "--ref", "INV-1",
		"--reason", "Record demo", "--how", "REST call",
		"--billing", "one-off", "--tag", "demo", "--tag", "voice", "--json",
	)
	var added expenses.Entry
	if err := json.Unmarshal([]byte(out), &added); err != nil {
		t.Fatalf("unmarshal added: %v (%s)", err, out)
	}
	if added.FXSource != expenses.FXSourceECB || math.Abs(added.AmountEUR-91) > 0.001 || len(added.Tags) != 2 {
		t.Fatalf("unexpected added entry: %+v", added)
	}
	return added
}

func editAndCheckEntry(t *testing.T, id string) {
	t.Helper()
	out := mustCLI(t, "edit", "--id", id,
		"--amount", "200", "--currency", "USD", "--fx-rate", "0.95",
		"--title", "API demo edited", "--tag", "updated", "--json",
	)
	var edited expenses.Entry
	if err := json.Unmarshal([]byte(out), &edited); err != nil {
		t.Fatal(err)
	}
	if edited.Title != "API demo edited" || math.Abs(edited.AmountEUR-190) > 0.001 || edited.FXSource != expenses.FXSourceManual {
		t.Fatalf("unexpected edited entry: %+v", edited)
	}
	if code, _, _ := execCLI(t, "edit", "--id", id, "--bad-flag"); code != 2 {
		t.Fatalf("expected bad flag exit 2, got %d", code)
	}
	if out := mustCLI(t, "edit", "--id", id, "--title", "Final Title"); !strings.Contains(out, id) {
		t.Fatalf("edit text: %s", out)
	}
}

func listAndDeleteEntry(t *testing.T, id string) {
	t.Helper()
	if out := mustCLI(t, "list", "--org", "lab", "--kind", "api", "--json"); !strings.Contains(out, "Final Title") || strings.Contains(out, "Manual EUR") {
		t.Fatalf("list filtered: %s", out)
	}
	if out := mustCLI(t, "list"); !strings.Contains(out, "Manual EUR") {
		t.Fatalf("list text: %s", out)
	}
	if out := mustCLI(t, "delete", "--id", id, "--json"); !strings.Contains(out, id) {
		t.Fatalf("delete json: %s", out)
	}
	if code, _, _ := execCLI(t, "delete", "--id", id); code != 1 {
		t.Fatalf("delete missing: want 1, got %d", code)
	}
}

func TestCLIMissingFileErrors(t *testing.T) {
	t.Setenv(envExpensesFile, "")
	for _, args := range [][]string{
		{"list"},
		{"org", "add", "--id", "x", "--name", "X"},
		{"org", "update", "--id", "x"},
		{"org", "list"},
		{"kind", "add", "--id", "x", "--label", "X"},
		{"kind", "list"},
		{"add", "--title", "x", "--amount", "1", "--currency", "USD", "--org", "x", "--kind", "api"},
		{"edit", "--id", "x"},
		{"delete", "--id", "x"},
	} {
		if code, _, _ := execCLI(t, args...); code != 1 {
			t.Errorf("%v: want exit 1, got %d", args, code)
		}
	}
}

func TestCLIInvalidFXRate(t *testing.T) {
	t.Setenv(envExpensesFile, filepath.Join(t.TempDir(), "ledger.json"))
	prevNow, prevURL := nowFunc, fxBaseURL
	nowFunc = func() time.Time { return time.Date(2026, 6, 15, 10, 0, 0, 0, time.UTC) }
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"date":"2026-06-15","rates":{"EUR":0.91}}`))
	}))
	fxBaseURL = srv.URL
	defer func() {
		nowFunc, fxBaseURL = prevNow, prevURL
		srv.Close()
	}()

	mustCLI(t, "org", "add", "--id", "lab", "--name", "Studio Lab")
	added := addSampleEntry(t)

	cases := []struct {
		name string
		rate string
	}{
		{"zero", "0"},
		{"negative", "-0.5"},
		{"nan", "NaN"},
		{"inf", "+Inf"},
		{"above_max", "100.1"},
	}
	for _, tc := range cases {
		code, _, errb := execCLI(t, "add",
			"--title", "Bad FX", "--amount", "10", "--currency", "USD",
			"--org", "lab", "--kind", "api", "--fx-rate", tc.rate,
		)
		if code != 1 || !strings.Contains(errb, "--fx-rate") {
			t.Errorf("add %s: code=%d stderr=%q, want exit 1 mentioning --fx-rate", tc.name, code, errb)
		}
		code, _, errb = execCLI(t, "edit", "--id", added.ID, "--fx-rate", tc.rate)
		if code != 1 || !strings.Contains(errb, "--fx-rate") {
			t.Errorf("edit %s: code=%d stderr=%q, want exit 1 mentioning --fx-rate", tc.name, code, errb)
		}
	}
}
