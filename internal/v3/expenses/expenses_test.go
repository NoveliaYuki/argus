package expenses

import (
	"context"
	"encoding/json"
	"math"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

func almostEqual(a, b float64) bool {
	return math.Abs(a-b) < 0.0001
}

func TestOrgAndKindCRUD(t *testing.T) {
	path := filepath.Join(t.TempDir(), "nested", "ledger.json")
	l, exists, err := ReadLedger(path)
	if err != nil || exists || l.Version != Version || len(l.Kinds) != len(DefaultKinds()) {
		t.Fatalf("missing ReadLedger: exists=%v err=%v kinds=%d", exists, err, len(l.Kinds))
	}
	assertOrgCRUD(t, path)
	assertKindCRUD(t, path)
}

func assertOrgCRUD(t *testing.T, path string) {
	t.Helper()
	org, err := AddOrganization(path, Organization{ID: "lab", Name: "Studio Lab", MonthlyBudgetUSD: 500, Notes: "R&D"})
	if err != nil || org.Color != "cyan" {
		t.Fatalf("AddOrganization: %+v %v", org, err)
	}
	for _, bad := range []Organization{
		{ID: "lab", Name: "Dup"},
		{ID: "../bad", Name: "Bad"},
		{ID: "noname"},
		{ID: "neg", Name: "Neg", MonthlyBudgetUSD: -1},
	} {
		if _, err := AddOrganization(path, bad); err == nil {
			t.Errorf("expected error for org %+v", bad)
		}
	}
	name, color, notes, budget := "Lab Renamed", "gold", "Updated", 750.0
	updated, err := UpdateOrganization(path, "lab", OrgPatch{
		Name: &name, Color: &color, MonthlyBudgetUSD: &budget, Notes: &notes,
	})
	if err != nil || updated.Name != name || updated.Color != color || updated.MonthlyBudgetUSD != budget {
		t.Fatalf("UpdateOrganization: %+v %v", updated, err)
	}
	empty, neg := "  ", -5.0
	if _, err := UpdateOrganization(path, "missing", OrgPatch{Name: &name}); err == nil {
		t.Error("expected missing org error")
	}
	if _, err := UpdateOrganization(path, "lab", OrgPatch{Name: &empty}); err == nil {
		t.Error("expected empty name update error")
	}
	if _, err := UpdateOrganization(path, "lab", OrgPatch{MonthlyBudgetUSD: &neg}); err == nil {
		t.Error("expected negative budget update error")
	}
}

func assertKindCRUD(t *testing.T, path string) {
	t.Helper()
	k, err := AddKind(path, Kind{ID: "contractor", Label: "Contractor"})
	if err != nil || k.Color != "muted" {
		t.Fatalf("AddKind: %+v %v", k, err)
	}
	for _, bad := range []Kind{
		{ID: "contractor", Label: "Dup"},
		{ID: "bad/id", Label: "Bad"},
		{ID: "nolabel"},
	} {
		if _, err := AddKind(path, bad); err == nil {
			t.Errorf("expected error for kind %+v", bad)
		}
	}
}

func TestEntryCRUDAndConcurrency(t *testing.T) {
	path := filepath.Join(t.TempDir(), "ledger.json")
	now := time.Date(2026, 6, 15, 12, 0, 0, 0, time.UTC)
	if _, err := AddOrganization(path, Organization{ID: "lab", Name: "Lab"}); err != nil {
		t.Fatal(err)
	}
	if _, err := AddKind(path, Kind{ID: "contractor", Label: "Contractor"}); err != nil {
		t.Fatal(err)
	}

	eUSD, err := AddEntry(path, Entry{
		Title: "API call", AmountOriginal: 100, Currency: "usd", FXRate: 0.92, FXSource: FXSourceECB,
		OrganizationID: "lab", KindID: "api", Agent: "runner", Reason: "demo", How: "POST",
		Billing: BillingOneOff, Tags: []string{"demo"},
	}, now)
	if err != nil || !almostEqual(eUSD.AmountUSD, 100) || !almostEqual(eUSD.AmountEUR, 92) {
		t.Fatalf("AddEntry USD: %+v %v", eUSD, err)
	}
	if _, err := AddEntry(path, Entry{
		ID: eUSD.ID, Title: "Dup", AmountOriginal: 1, Currency: "USD", FXRate: 0.92, FXSource: FXSourceECB,
		OrganizationID: "lab", KindID: "api",
	}, now); err == nil {
		t.Error("expected duplicate entry id error")
	}

	eEUR, err := AddEntry(path, Entry{
		ID: "eur-entry-1", Title: "GPU node", AmountOriginal: 92, Currency: "EUR", FXRate: 0.92, FXSource: FXSourceManual,
		Timestamp:      now.Add(time.Hour).Format(time.RFC3339),
		OrganizationID: "lab", KindID: "contractor", Agent: "worker", Reason: "render", How: "CLI",
		Provider: "Cloud", Model: "a100", Reference: "INV-1", Billing: BillingRecurring,
	}, now)
	if err != nil || !almostEqual(eEUR.AmountEUR, 92) || !almostEqual(eEUR.AmountUSD, 100) {
		t.Fatalf("AddEntry EUR: %+v %v", eEUR, err)
	}
	assertFileMode0600(t, path)
	assertEditEntry(t, path, eEUR.ID, now)
	assertConcurrentAdds(t, path, now)

	if err := DeleteEntry(path, eEUR.ID); err != nil {
		t.Fatalf("DeleteEntry: %v", err)
	}
	if err := DeleteEntry(path, eEUR.ID); err == nil {
		t.Error("expected missing delete error")
	}
}

func assertFileMode0600(t *testing.T, path string) {
	t.Helper()
	st, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if st.Mode().Perm() != 0o600 {
		t.Errorf("ledger perms = %o, want 0600", st.Mode().Perm())
	}
}

func assertEditEntry(t *testing.T, path, id string, now time.Time) {
	t.Helper()
	amt, fx := 184.0, 0.92
	curr, src, title := CurrencyEUR, FXSourceFallback, "Updated GPU"
	ts, org, kind, agent := now.Add(2*time.Hour).Format(time.RFC3339), "lab", "cloud", "agent-2"
	prov, model, reason, how, ref, bill := "Prov2", "m2", "r2", "h2", "REF-2", BillingOneOff
	edited, err := EditEntry(path, id, EntryPatch{
		Title: &title, AmountOriginal: &amt, Currency: &curr, FXRate: &fx, FXSource: &src,
		Timestamp: &ts, OrganizationID: &org, KindID: &kind, Agent: &agent,
		Provider: &prov, Model: &model, Reason: &reason, How: &how, Reference: &ref,
		Billing: &bill, Tags: []string{"t1", "t2"}, SetTags: true,
	}, now)
	if err != nil || edited.Title != title || !almostEqual(edited.AmountUSD, 200) || len(edited.Tags) != 2 {
		t.Fatalf("edited entry mismatch: %+v %v", edited, err)
	}
	badCurr := "GBP"
	if _, err := EditEntry(path, "missing", EntryPatch{Title: &title}, now); err == nil {
		t.Error("expected missing edit error")
	}
	if _, err := EditEntry(path, id, EntryPatch{Currency: &badCurr}, now); err == nil {
		t.Error("expected bad currency error on edit")
	}
}

func assertConcurrentAdds(t *testing.T, path string, now time.Time) {
	t.Helper()
	var wg sync.WaitGroup
	errs := make(chan error, 8)
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, e := AddEntry(path, Entry{
				Title: "Concurrent", AmountOriginal: 5, Currency: CurrencyUSD, FXRate: 0.92, FXSource: FXSourceECB,
				OrganizationID: "lab", KindID: "api",
			}, now)
			if e != nil {
				errs <- e
			}
		}()
	}
	wg.Wait()
	close(errs)
	for e := range errs {
		t.Errorf("concurrent AddEntry failed: %v", e)
	}
	l, exists, err := ReadLedger(path)
	if err != nil || !exists || len(l.Entries) != 10 {
		t.Fatalf("after concurrent writes: exists=%v err=%v len=%d", exists, err, len(l.Entries))
	}
}

func TestValidationErrorsAndCorruptLedger(t *testing.T) {
	l := NewLedger()
	l.Organizations = append(l.Organizations, Organization{ID: "o1", Name: "Org"})
	now := time.Now().UTC()

	badEntries := []Entry{
		{ID: "bad/id", Title: "x", AmountOriginal: 1, Currency: "USD", FXRate: 0.9, FXSource: FXSourceECB, OrganizationID: "o1", KindID: "api"},
		{Title: "", AmountOriginal: 1, Currency: "USD", FXRate: 0.9, FXSource: FXSourceECB, OrganizationID: "o1", KindID: "api"},
		{Title: "x", AmountOriginal: 1, Currency: "JPY", FXRate: 0.9, FXSource: FXSourceECB, OrganizationID: "o1", KindID: "api"},
		{Title: "x", AmountOriginal: -1, Currency: "USD", FXRate: 0.9, FXSource: FXSourceECB, OrganizationID: "o1", KindID: "api"},
		{Title: "x", AmountOriginal: 1, Currency: "USD", FXRate: 0, FXSource: FXSourceECB, OrganizationID: "o1", KindID: "api"},
		{Title: "x", AmountOriginal: 1, Currency: "USD", FXRate: 0.9, FXSource: "bogus", OrganizationID: "o1", KindID: "api"},
		{Title: "x", AmountOriginal: 1, Currency: "USD", FXRate: 0.9, FXSource: FXSourceECB, Timestamp: "nope", OrganizationID: "o1", KindID: "api"},
		{Title: "x", AmountOriginal: 1, Currency: "USD", FXRate: 0.9, FXSource: FXSourceECB, Billing: "yearly", OrganizationID: "o1", KindID: "api"},
		{Title: "x", AmountOriginal: 1, Currency: "USD", FXRate: 0.9, FXSource: FXSourceECB, OrganizationID: "missing", KindID: "api"},
		{Title: "x", AmountOriginal: 1, Currency: "USD", FXRate: 0.9, FXSource: FXSourceECB, OrganizationID: "o1", KindID: "missing"},
		{Title: "x", AmountOriginal: 1, Currency: "USD", FXRate: 0.9, FXSource: FXSourceECB, OrganizationID: "o1", KindID: "api", Tags: make([]string, MaxEntryTags+1)},
	}
	dir := t.TempDir()
	path := filepath.Join(dir, "l.json")
	if err := WriteLedgerAtomic(path, l); err != nil {
		t.Fatal(err)
	}
	for i, e := range badEntries {
		if _, err := AddEntry(path, e, now); err == nil {
			t.Errorf("case %d: expected error for %+v", i, e)
		}
	}
	assertCorruptAndSort(t, dir)
}

func assertCorruptAndSort(t *testing.T, dir string) {
	t.Helper()
	badJSON := filepath.Join(dir, "bad.json")
	if err := os.WriteFile(badJSON, []byte("{bad"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, _, err := ReadLedger(badJSON); err == nil {
		t.Error("expected invalid JSON error")
	}
	badVer := filepath.Join(dir, "ver.json")
	if err := os.WriteFile(badVer, []byte(`{"version":99}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, _, err := ReadLedger(badVer); err == nil {
		t.Error("expected unsupported version error")
	}
	noVer := filepath.Join(dir, "nover.json")
	if err := os.WriteFile(noVer, []byte(`{}`), 0o600); err != nil {
		t.Fatal(err)
	}
	gotNoVer, _, err := ReadLedger(noVer)
	if err != nil || gotNoVer.Version != Version || len(gotNoVer.Kinds) != len(DefaultKinds()) {
		t.Fatalf("version-0 ledger: %v %+v", err, gotNoVer)
	}
	s := []Entry{{ID: "b", Timestamp: "not-a-date"}, {ID: "a", Timestamp: "not-a-date"}, {ID: "c", Timestamp: "z-later"}}
	SortEntries(s)
	if s[0].ID != "c" || s[1].ID != "a" || s[2].ID != "b" {
		t.Errorf("unexpected sort order: %+v", s)
	}
}

func TestFXManualAndOfflineFallback(t *testing.T) {
	ledgerPath := filepath.Join(t.TempDir(), "ledger.json")
	m := ResolveFX(context.Background(), FXOptions{LedgerPath: ledgerPath, ManualRate: 0.88})
	if m.Rate != 0.88 || m.Source != FXSourceManual {
		t.Fatalf("manual: %+v", m)
	}
	fb := ResolveFX(context.Background(), FXOptions{LedgerPath: ledgerPath, FallbackRate: 0.95, Offline: true})
	if fb.Rate != 0.95 || fb.Source != FXSourceFallback {
		t.Fatalf("offline fallback: %+v", fb)
	}
}

func TestFXLiveCacheAndErrors(t *testing.T) {
	ledgerPath := filepath.Join(t.TempDir(), "ledger.json")
	baseTime := time.Date(2026, 6, 15, 12, 0, 0, 0, time.UTC)
	hits := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits++
		_, _ = w.Write([]byte(`{"amount":1,"base":"USD","date":"2026-06-15","rates":{"EUR":0.9123}}`))
	}))
	defer srv.Close()

	live := ResolveFX(context.Background(), FXOptions{
		LedgerPath: ledgerPath, BaseURL: srv.URL, Client: srv.Client(), Now: func() time.Time { return baseTime },
	})
	if live.Rate != 0.9123 || live.Source != FXSourceECB || live.Cached || hits != 1 {
		t.Fatalf("live: %+v hits=%d", live, hits)
	}
	cached := ResolveFX(context.Background(), FXOptions{
		LedgerPath: ledgerPath, Offline: true, BaseURL: srv.URL, Now: func() time.Time { return baseTime.Add(2 * time.Hour) },
	})
	if cached.Rate != 0.9123 || !cached.Cached || hits != 1 {
		t.Fatalf("cached: %+v hits=%d", cached, hits)
	}
	assertFXErrorFallback(t, ledgerPath, baseTime)
}

func assertFXErrorFallback(t *testing.T, ledgerPath string, baseTime time.Time) {
	t.Helper()
	errSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusInternalServerError)
	}))
	defer errSrv.Close()
	expired := ResolveFX(context.Background(), FXOptions{
		LedgerPath: ledgerPath, BaseURL: errSrv.URL, Client: errSrv.Client(), Now: func() time.Time { return baseTime.Add(25 * time.Hour) },
	})
	if expired.Rate != DefaultFallbackFXRate || expired.Source != FXSourceFallback {
		t.Fatalf("expired fallback: %+v", expired)
	}
	badSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"rates":{}}`))
	}))
	defer badSrv.Close()
	badRes := ResolveFX(context.Background(), FXOptions{
		LedgerPath: filepath.Join(t.TempDir(), "l.json"), BaseURL: badSrv.URL, Client: badSrv.Client(), FallbackRate: 0.93,
	})
	if badRes.Rate != 0.93 || badRes.Source != FXSourceFallback {
		t.Fatalf("bad server fallback: %+v", badRes)
	}
}

func TestServiceDemoAndUnconfigured(t *testing.T) {
	now := time.Date(2026, 6, 15, 12, 0, 0, 0, time.UTC)
	demoSvc := New(Options{Demo: true, Now: func() time.Time { return now }})
	mux := http.NewServeMux()
	demoSvc.Register(mux)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v3/expenses", nil))
	if rec.Code != http.StatusOK || rec.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("GET demo: code=%d cc=%q", rec.Code, rec.Header().Get("Cache-Control"))
	}
	var dv View
	if err := json.Unmarshal(rec.Body.Bytes(), &dv); err != nil {
		t.Fatal(err)
	}
	if dv.Origin != "demo" || len(dv.Organizations) != 3 || len(dv.Entries) < 8 || len(dv.Kinds) < 6 {
		t.Fatalf("demo view shape wrong: %+v", dv)
	}

	svc := New(Options{Now: func() time.Time { return now }})
	v := svc.View()
	if v.Configured || v.Exists || len(v.Kinds) != len(DefaultKinds()) {
		t.Fatalf("unconfigured view: %+v", v)
	}
}

func TestServiceReloadWatchAndRedaction(t *testing.T) {
	now := time.Date(2026, 6, 15, 12, 0, 0, 0, time.UTC)
	path := filepath.Join(t.TempDir(), "ledger.json")
	svc := New(Options{PollEvery: 50 * time.Millisecond, Now: func() time.Time { return now }})
	if !svc.UpdateConfig(path, 0.94) || svc.UpdateConfig(path, 0.94) {
		t.Fatal("UpdateConfig change detection mismatch")
	}
	if v := svc.View(); !v.Configured || v.Exists || v.FallbackFXRate != 0.94 {
		t.Fatalf("missing file view: %+v", v)
	}
	if err := os.WriteFile(path, []byte("{corrupt"), 0o600); err != nil {
		t.Fatal(err)
	}
	if v := svc.View(); !v.Exists || v.Error == "" {
		t.Fatalf("corrupt view should report exists+error: %+v", v)
	}
	events := make(chan string, 4)
	stop := svc.Start(func(event string, _ any) { events <- event })
	defer stop()

	secret := "sk-live-supersecret1234567890"
	if _, err := AddOrganization(path, Organization{ID: "org1", Name: "Org " + secret}); err == nil {
		t.Fatal("expected failure on corrupt ledger")
	}
	_ = os.Remove(path)
	seedSecretLedger(t, path, secret, now)
	select {
	case ev := <-events:
		if ev != "expenses" {
			t.Errorf("got event %q, want expenses", ev)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for expenses watch event")
	}
	b, _ := json.Marshal(svc.View())
	if strings.Contains(string(b), secret) || !strings.Contains(string(b), "[redacted]") {
		t.Fatalf("redaction failed in view JSON: %s", b)
	}
}

func seedSecretLedger(t *testing.T, path, secret string, now time.Time) {
	t.Helper()
	if _, err := AddOrganization(path, Organization{ID: "org1", Name: "Org " + secret, Notes: "note " + secret}); err != nil {
		t.Fatal(err)
	}
	if _, err := AddKind(path, Kind{ID: "custom", Label: "Kind " + secret}); err != nil {
		t.Fatal(err)
	}
	if _, err := AddEntry(path, Entry{
		Title: "Call " + secret, AmountOriginal: 10, Currency: CurrencyUSD, FXRate: 0.92, FXSource: FXSourceECB,
		OrganizationID: "org1", KindID: "custom", Agent: "bot-" + secret,
		Provider: "prov-" + secret, Model: "mod-" + secret, Reference: "ref-" + secret,
		Reason: "why " + secret, How: "how " + secret, Tags: []string{"tag-" + secret},
	}, now); err != nil {
		t.Fatal(err)
	}
}
