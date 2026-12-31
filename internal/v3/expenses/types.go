// Package expenses implements the read-only spend tracker service, JSON
// ledger storage, FX rate caching/fetching, redaction, and demo dataset.
package expenses

import (
	"time"
)

// Ledger schema version and FX defaults.
const (
	Version               = 1
	DefaultFallbackFXRate = 0.92
	DefaultFXURL          = "https://api.frankfurter.dev/v1/latest?base=USD&symbols=EUR"
	FXCacheFilename       = "expenses-fx-cache.json"
	FXCacheTTL            = 24 * time.Hour
	MaxLedgerBytes        = 16 << 20
	MaxEntryTags          = 16
)

// Currencies, FX sources, and billing cadences.
const (
	CurrencyUSD = "USD"
	CurrencyEUR = "EUR"

	FXSourceECB      = "ecb"
	FXSourceManual   = "manual"
	FXSourceFallback = "fallback"

	BillingOneOff    = "one-off"
	BillingRecurring = "recurring"
)

// Organization represents a spending group or budget bucket.
type Organization struct {
	ID               string  `json:"id"`
	Name             string  `json:"name"`
	Color            string  `json:"color"`
	MonthlyBudgetUSD float64 `json:"monthlyBudgetUsd,omitempty"`
	Notes            string  `json:"notes,omitempty"`
}

// Kind represents a user-customizable expense category.
type Kind struct {
	ID    string `json:"id"`
	Label string `json:"label"`
	Color string `json:"color"`
}

// Entry records a single expense with its locked FX conversion.
type Entry struct {
	ID             string   `json:"id"`
	Timestamp      string   `json:"timestamp"`
	Title          string   `json:"title"`
	AmountOriginal float64  `json:"amountOriginal"`
	Currency       string   `json:"currency"`
	FXRate         float64  `json:"fxRate"`
	FXSource       string   `json:"fxSource"`
	AmountUSD      float64  `json:"amountUsd"`
	AmountEUR      float64  `json:"amountEur"`
	OrganizationID string   `json:"organizationId"`
	KindID         string   `json:"kindId"`
	Agent          string   `json:"agent"`
	Provider       string   `json:"provider,omitempty"`
	Model          string   `json:"model,omitempty"`
	Reason         string   `json:"reason"`
	How            string   `json:"how"`
	Reference      string   `json:"reference,omitempty"`
	Billing        string   `json:"billing,omitempty"`
	Tags           []string `json:"tags,omitempty"`
}

// Ledger is the persisted JSON document (version 1).
type Ledger struct {
	Version       int            `json:"version"`
	Organizations []Organization `json:"organizations"`
	Kinds         []Kind         `json:"kinds"`
	Entries       []Entry        `json:"entries"`
}

// View is the read-only HTTP response payload for GET /api/v3/expenses.
type View struct {
	Version        int            `json:"version"`
	Origin         string         `json:"origin"`
	Configured     bool           `json:"configured"`
	Exists         bool           `json:"exists"`
	FallbackFXRate float64        `json:"fallbackFxRate"`
	Organizations  []Organization `json:"organizations"`
	Kinds          []Kind         `json:"kinds"`
	Entries        []Entry        `json:"entries"`
	Error          string         `json:"error,omitempty"`
}

// DefaultKinds returns a fresh slice of the built-in expense categories.
func DefaultKinds() []Kind {
	return []Kind{
		{ID: "api", Label: "API usage", Color: "cyan"},
		{ID: "cloud", Label: "Cloud", Color: "gold"},
		{ID: "subscription", Label: "Subscription", Color: "orange"},
		{ID: "hardware", Label: "Hardware/Infra", Color: "violet"},
		{ID: "other", Label: "Other", Color: "muted"},
	}
}

// NewLedger returns an empty initialized ledger seeded with default kinds.
func NewLedger() *Ledger {
	return &Ledger{
		Version:       Version,
		Organizations: []Organization{},
		Kinds:         DefaultKinds(),
		Entries:       []Entry{},
	}
}

// EnsureDefaultKinds appends any missing built-in kinds while preserving
// existing and user-created kinds.
func EnsureDefaultKinds(l *Ledger) {
	seen := make(map[string]bool, len(l.Kinds))
	for _, k := range l.Kinds {
		seen[k.ID] = true
	}
	for _, def := range DefaultKinds() {
		if !seen[def.ID] {
			l.Kinds = append(l.Kinds, def)
		}
	}
}

// EnsureSlices replaces nil slices with non-nil empty slices for clean JSON.
func EnsureSlices(l *Ledger) {
	if l.Organizations == nil {
		l.Organizations = []Organization{}
	}
	if l.Kinds == nil {
		l.Kinds = []Kind{}
	}
	if l.Entries == nil {
		l.Entries = []Entry{}
	}
}
