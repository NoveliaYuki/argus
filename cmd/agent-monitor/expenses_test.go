package main

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"time"

	"agentmonitor/internal/v3/expenses"
)

func TestExpensesEndpointDemoAndReadOnly(t *testing.T) {
	isolate(t)
	ready := make(chan string, 1)
	onReady = func(u string) { ready <- u }
	defer func() { onReady = func(string) {} }()

	ctx, cancel := context.WithCancel(context.Background())
	var out, errb syncBuffer
	done := make(chan int, 1)
	go func() { done <- run(ctx, []string{"-example", "studio", "-port", "0"}, &out, &errb) }()
	base := <-ready
	defer func() {
		http.DefaultClient.CloseIdleConnections()
		cancel()
		<-done
	}()

	resp, err := http.Get(base + "api/v3/expenses")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("GET /api/v3/expenses: %d", resp.StatusCode)
	}
	var v expenses.View
	if err := json.NewDecoder(resp.Body).Decode(&v); err != nil {
		t.Fatal(err)
	}
	if v.Origin != "demo" || len(v.Organizations) != 3 || len(v.Entries) < 8 {
		t.Fatalf("unexpected demo expenses view: %+v", v)
	}

	// Server must stay 100% read-only.
	req, _ := http.NewRequest(http.MethodPost, base+"api/v3/expenses", nil)
	postResp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	postResp.Body.Close()
	if postResp.StatusCode == http.StatusOK || postResp.StatusCode == http.StatusCreated {
		t.Fatalf("POST /api/v3/expenses should be rejected, got %d", postResp.StatusCode)
	}
}

func TestExpensesEndpointLiveFromConfig(t *testing.T) {
	isolate(t)
	dir := t.TempDir()
	ledger := filepath.Join(dir, "ledger.json")
	cfgPath := filepath.Join(dir, "config.json")
	if _, err := expenses.AddOrganization(ledger, expenses.Organization{ID: "org1", Name: "Alpha"}); err != nil {
		t.Fatal(err)
	}
	if _, err := expenses.AddEntry(ledger, expenses.Entry{
		Title: "Cloud run", AmountOriginal: 10, Currency: "USD", FXRate: 0.92, FXSource: "ecb",
		OrganizationID: "org1", KindID: "cloud", Agent: "runner", Reason: "test", How: "cli",
	}, time.Now().UTC()); err != nil {
		t.Fatal(err)
	}
	cfgJSON := `{"version":1,"source":{"kind":"orca","botsDir":"` + filepath.ToSlash(dir) + `"},"expenses":{"file":"` + filepath.ToSlash(ledger) + `","fallbackFxRate":0.94},"bots":[{"id":"top","name":"Top"}]}`
	if err := os.WriteFile(cfgPath, []byte(cfgJSON), 0o600); err != nil {
		t.Fatal(err)
	}

	ready := make(chan string, 1)
	onReady = func(u string) { ready <- u }
	defer func() { onReady = func(string) {} }()

	ctx, cancel := context.WithCancel(context.Background())
	var out, errb syncBuffer
	done := make(chan int, 1)
	go func() { done <- run(ctx, []string{"-config", cfgPath, "-port", "0"}, &out, &errb) }()
	base := <-ready
	defer func() {
		http.DefaultClient.CloseIdleConnections()
		cancel()
		<-done
	}()

	resp, err := http.Get(base + "api/v3/expenses")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var v expenses.View
	if err := json.NewDecoder(resp.Body).Decode(&v); err != nil {
		t.Fatal(err)
	}
	if v.Origin != "live" || !v.Configured || !v.Exists || len(v.Entries) != 1 || v.FallbackFXRate != 0.94 {
		t.Fatalf("unexpected live expenses view: %+v", v)
	}
}
