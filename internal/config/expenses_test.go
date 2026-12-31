package config

import (
	"slices"
	"strings"
	"testing"
)

func expensesConfig(s string) string {
	return `{"version":1,"source":{"kind":"demo"},"expenses":` + s + `,"bots":[{"id":"a","name":"A"}]}`
}

func TestExpensesSettingsAndDefaults(t *testing.T) {
	bare, err := Parse([]byte(`{"version":1,"source":{"kind":"demo"},"bots":[{"id":"a","name":"A"}]}`))
	if err != nil {
		t.Fatalf("Parse bare: %v", err)
	}
	if bare.ExpensesFile() != "" {
		t.Errorf("ExpensesFile = %q, want empty", bare.ExpensesFile())
	}
	if bare.ExpensesFallbackFXRate() != DefaultFallbackFXRate {
		t.Errorf("ExpensesFallbackFXRate = %v, want %v", bare.ExpensesFallbackFXRate(), DefaultFallbackFXRate)
	}

	c, err := Parse([]byte(expensesConfig(`{"file":"~/spend/ledger.json","fallbackFxRate":0.89}`)))
	if err != nil {
		t.Fatalf("Parse expenses: %v", err)
	}
	if c.ExpensesFile() == "~/spend/ledger.json" || !strings.HasSuffix(c.ExpensesFile(), "spend/ledger.json") {
		t.Errorf("ExpensesFile did not expand ~: %q", c.ExpensesFile())
	}
	if c.ExpensesFallbackFXRate() != 0.89 {
		t.Errorf("ExpensesFallbackFXRate = %v, want 0.89", c.ExpensesFallbackFXRate())
	}
}

func TestExpensesValidationErrors(t *testing.T) {
	cases := map[string]struct {
		body string
		want string
	}{
		"relative file": {`{"file":"ledger.json"}`, "expenses.file"},
		"zero fx":       {`{"fallbackFxRate":0}`, "expenses.fallbackFxRate"},
		"negative fx":   {`{"fallbackFxRate":-0.5}`, "expenses.fallbackFxRate"},
		"too large fx":  {`{"fallbackFxRate":100.1}`, "expenses.fallbackFxRate"},
		"unknown field": {`{"extra":true}`, `unknown setting "extra"`},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			_, err := Parse([]byte(expensesConfig(tc.body)))
			if err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("want error containing %q, got %v", tc.want, err)
			}
		})
	}
}

func TestExpensesHotReloadAndEffective(t *testing.T) {
	run, err := Parse([]byte(expensesConfig(`{}`)))
	if err != nil {
		t.Fatal(err)
	}
	re, err := Parse([]byte(expensesConfig(`{"file":"/srv/spend/ledger.json","fallbackFxRate":0.95}`)))
	if err != nil {
		t.Fatal(err)
	}
	merged, restart := Merge(run, re)
	if slices.Contains(restart, "expenses") || len(restart) != 0 {
		t.Errorf("expenses should hot-reload without restart, got %v", restart)
	}
	if merged.Expenses.File != "/srv/spend/ledger.json" || merged.Expenses.FallbackFXRate != 0.95 {
		t.Errorf("merged Expenses = %+v", merged.Expenses)
	}

	eff := Effective(run, nil)
	if eff.Expenses.FallbackFXRate != DefaultFallbackFXRate {
		t.Errorf("Effective fallbackFxRate = %v, want %v", eff.Expenses.FallbackFXRate, DefaultFallbackFXRate)
	}
}
