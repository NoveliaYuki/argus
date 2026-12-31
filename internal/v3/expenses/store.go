package expenses

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"
)

var idRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`)

// ValidID reports whether id is a safe identifier for orgs, kinds, or entries.
func ValidID(id string) bool { return idRe.MatchString(id) }

// OrgPatch updates selected fields of an existing organization.
type OrgPatch struct {
	Name             *string
	Color            *string
	MonthlyBudgetUSD *float64
	Notes            *string
}

// EntryPatch updates selected fields of an existing expense entry.
type EntryPatch struct {
	Title          *string
	AmountOriginal *float64
	Currency       *string
	FXRate         *float64
	FXSource       *string
	Timestamp      *string
	OrganizationID *string
	KindID         *string
	Agent          *string
	Provider       *string
	Model          *string
	Reason         *string
	How            *string
	Reference      *string
	Billing        *string
	Tags           []string
	SetTags        bool
}

// NewEntryID generates a unique entry identifier dated by now.
func NewEntryID(now time.Time) string {
	var b [4]byte
	_, _ = rand.Read(b[:])
	return fmt.Sprintf("exp-%s-%s", now.UTC().Format("20060102"), hex.EncodeToString(b[:]))
}

// round4 rounds v to four decimal places.
func round4(v float64) float64 {
	return math.Round(v*10000) / 10000
}

// ReadLedger loads path if it exists. A missing file returns an initialized
// empty ledger with exists=false and err=nil.
func ReadLedger(path string) (*Ledger, bool, error) {
	f, err := os.Open(path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return NewLedger(), false, nil
		}
		return nil, false, err
	}
	defer func() { _ = f.Close() }()
	data, err := io.ReadAll(io.LimitReader(f, MaxLedgerBytes+1))
	if err != nil {
		return nil, true, err
	}
	if len(data) > MaxLedgerBytes {
		return nil, true, fmt.Errorf("ledger exceeds %d bytes", MaxLedgerBytes)
	}
	var l Ledger
	if err := json.Unmarshal(data, &l); err != nil {
		return nil, true, fmt.Errorf("invalid ledger JSON: %w", err)
	}
	if l.Version == 0 {
		l.Version = Version
	}
	if l.Version != Version {
		return nil, true, fmt.Errorf("unsupported ledger version %d (expected %d)", l.Version, Version)
	}
	EnsureSlices(&l)
	EnsureDefaultKinds(&l)
	return &l, true, nil
}

// writeFileAtomic writes data to a temp file in the same directory, chmods it
// to 0600, fsyncs, and renames it over path.
func writeFileAtomic(path string, data []byte) error {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dir, ".expenses-*.tmp")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpName)
		}
	}()
	if err := tmp.Chmod(0o600); err != nil {
		_ = tmp.Close()
		return err
	}
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmpName, path); err != nil {
		return err
	}
	cleanup = false
	return nil
}

// WriteLedgerAtomic persists l with 0600 permissions using temp+fsync+rename.
func WriteLedgerAtomic(path string, l *Ledger) error {
	l.Version = Version
	EnsureSlices(l)
	data, err := json.MarshalIndent(l, "", "  ")
	if err != nil {
		return err
	}
	data = append(data, '\n')
	return writeFileAtomic(path, data)
}

// SortEntries orders entries newest-first, breaking ties by ID.
func SortEntries(entries []Entry) {
	sort.Slice(entries, func(i, j int) bool {
		ti, ei := time.Parse(time.RFC3339Nano, entries[i].Timestamp)
		tj, ej := time.Parse(time.RFC3339Nano, entries[j].Timestamp)
		if ei == nil && ej == nil && !ti.Equal(tj) {
			return ti.After(tj)
		}
		if entries[i].Timestamp != entries[j].Timestamp {
			return entries[i].Timestamp > entries[j].Timestamp
		}
		return entries[i].ID < entries[j].ID
	})
}

func hasOrg(l *Ledger, id string) bool {
	for _, o := range l.Organizations {
		if o.ID == id {
			return true
		}
	}
	return false
}

func hasKind(l *Ledger, id string) bool {
	for _, k := range l.Kinds {
		if k.ID == id {
			return true
		}
	}
	return false
}

func finiteNonNeg(v float64) bool {
	return !math.IsNaN(v) && !math.IsInf(v, 0) && v >= 0
}

func finitePos(v float64) bool {
	return !math.IsNaN(v) && !math.IsInf(v, 0) && v > 0
}

// ValidateAndComputeEntry checks entry fields against l and computes AmountUSD
// and AmountEUR from AmountOriginal, Currency, and FXRate.
func ValidateAndComputeEntry(l *Ledger, e *Entry, now time.Time) error {
	if err := validateEntryBasics(e, now); err != nil {
		return err
	}
	if !hasOrg(l, e.OrganizationID) {
		return fmt.Errorf("unknown organization %q", e.OrganizationID)
	}
	if !hasKind(l, e.KindID) {
		return fmt.Errorf("unknown kind %q", e.KindID)
	}
	computeAmounts(e)
	return nil
}

func validateEntryBasics(e *Entry, now time.Time) error {
	e.Title = strings.TrimSpace(e.Title)
	e.Currency = strings.ToUpper(strings.TrimSpace(e.Currency))
	e.Agent = strings.TrimSpace(e.Agent)
	e.Reason = strings.TrimSpace(e.Reason)
	e.How = strings.TrimSpace(e.How)
	e.Billing = strings.ToLower(strings.TrimSpace(e.Billing))
	if e.Currency != CurrencyUSD && e.Currency != CurrencyEUR {
		return fmt.Errorf("currency must be USD or EUR (got %q)", e.Currency)
	}
	if !finiteNonNeg(e.AmountOriginal) {
		return errors.New("amount must be a finite number >= 0")
	}
	if !finitePos(e.FXRate) {
		return errors.New("fxRate must be a finite number > 0")
	}
	if e.FXSource != FXSourceECB && e.FXSource != FXSourceManual && e.FXSource != FXSourceFallback {
		return fmt.Errorf("invalid fxSource %q", e.FXSource)
	}
	return validateEntryMeta(e, now)
}

func validateEntryMeta(e *Entry, now time.Time) error {
	if e.Title == "" {
		return errors.New("title is required")
	}
	if e.Timestamp == "" {
		e.Timestamp = now.UTC().Format(time.RFC3339)
	} else if _, err := time.Parse(time.RFC3339Nano, e.Timestamp); err != nil {
		return fmt.Errorf("timestamp must be valid RFC3339: %w", err)
	}
	if e.Billing != "" && e.Billing != BillingOneOff && e.Billing != BillingRecurring {
		return fmt.Errorf("billing must be %q or %q (got %q)", BillingOneOff, BillingRecurring, e.Billing)
	}
	if len(e.Tags) > MaxEntryTags {
		return fmt.Errorf("too many tags (max %d)", MaxEntryTags)
	}
	return nil
}

func computeAmounts(e *Entry) {
	if e.Currency == CurrencyUSD {
		e.AmountUSD = round4(e.AmountOriginal)
		e.AmountEUR = round4(e.AmountOriginal * e.FXRate)
		return
	}
	e.AmountEUR = round4(e.AmountOriginal)
	e.AmountUSD = round4(e.AmountOriginal / e.FXRate)
}

func mutateLedger(path string, fn func(l *Ledger) error) error {
	return WithLock(path, func() error {
		l, _, err := ReadLedger(path)
		if err != nil {
			return err
		}
		if err := fn(l); err != nil {
			return err
		}
		return WriteLedgerAtomic(path, l)
	})
}

// AddOrganization appends a new organization under flock.
func AddOrganization(path string, org Organization) (*Organization, error) {
	org.ID = strings.TrimSpace(org.ID)
	org.Name = strings.TrimSpace(org.Name)
	org.Color = strings.TrimSpace(org.Color)
	if !ValidID(org.ID) {
		return nil, fmt.Errorf("invalid organization id %q", org.ID)
	}
	if org.Name == "" {
		return nil, errors.New("organization name is required")
	}
	if !finiteNonNeg(org.MonthlyBudgetUSD) {
		return nil, errors.New("monthlyBudgetUsd must be >= 0")
	}
	if org.Color == "" {
		org.Color = "cyan"
	}
	err := mutateLedger(path, func(l *Ledger) error {
		if hasOrg(l, org.ID) {
			return fmt.Errorf("organization %q already exists", org.ID)
		}
		l.Organizations = append(l.Organizations, org)
		return nil
	})
	if err != nil {
		return nil, err
	}
	return &org, nil
}

// UpdateOrganization modifies an existing organization under flock.
func UpdateOrganization(path, id string, patch OrgPatch) (*Organization, error) {
	var updated Organization
	err := mutateLedger(path, func(l *Ledger) error {
		idx := -1
		for i, o := range l.Organizations {
			if o.ID == id {
				idx = i
				break
			}
		}
		if idx < 0 {
			return fmt.Errorf("organization %q not found", id)
		}
		org := l.Organizations[idx]
		if err := applyOrgPatch(&org, patch); err != nil {
			return err
		}
		l.Organizations[idx] = org
		updated = org
		return nil
	})
	if err != nil {
		return nil, err
	}
	return &updated, nil
}

func applyOrgPatch(org *Organization, p OrgPatch) error {
	if p.Name != nil {
		n := strings.TrimSpace(*p.Name)
		if n == "" {
			return errors.New("organization name cannot be empty")
		}
		org.Name = n
	}
	if p.Color != nil {
		org.Color = strings.TrimSpace(*p.Color)
	}
	if p.MonthlyBudgetUSD != nil {
		if !finiteNonNeg(*p.MonthlyBudgetUSD) {
			return errors.New("monthlyBudgetUsd must be >= 0")
		}
		org.MonthlyBudgetUSD = *p.MonthlyBudgetUSD
	}
	if p.Notes != nil {
		org.Notes = strings.TrimSpace(*p.Notes)
	}
	return nil
}

// AddKind appends a new custom kind under flock.
func AddKind(path string, k Kind) (*Kind, error) {
	k.ID = strings.TrimSpace(k.ID)
	k.Label = strings.TrimSpace(k.Label)
	k.Color = strings.TrimSpace(k.Color)
	if !ValidID(k.ID) {
		return nil, fmt.Errorf("invalid kind id %q", k.ID)
	}
	if k.Label == "" {
		return nil, errors.New("kind label is required")
	}
	if k.Color == "" {
		k.Color = "muted"
	}
	err := mutateLedger(path, func(l *Ledger) error {
		if hasKind(l, k.ID) {
			return fmt.Errorf("kind %q already exists", k.ID)
		}
		l.Kinds = append(l.Kinds, k)
		return nil
	})
	if err != nil {
		return nil, err
	}
	return &k, nil
}

// AddEntry validates and appends an entry under flock.
func AddEntry(path string, e Entry, now time.Time) (*Entry, error) {
	if e.ID == "" {
		e.ID = NewEntryID(now)
	} else if !ValidID(e.ID) {
		return nil, fmt.Errorf("invalid entry id %q", e.ID)
	}
	err := mutateLedger(path, func(l *Ledger) error {
		for _, existing := range l.Entries {
			if existing.ID == e.ID {
				return fmt.Errorf("entry %q already exists", e.ID)
			}
		}
		if err := ValidateAndComputeEntry(l, &e, now); err != nil {
			return err
		}
		l.Entries = append(l.Entries, e)
		SortEntries(l.Entries)
		return nil
	})
	if err != nil {
		return nil, err
	}
	return &e, nil
}

// EditEntry updates an existing entry and recalculates USD/EUR under flock.
func EditEntry(path, id string, patch EntryPatch, now time.Time) (*Entry, error) {
	var updated Entry
	err := mutateLedger(path, func(l *Ledger) error {
		idx := -1
		for i, e := range l.Entries {
			if e.ID == id {
				idx = i
				break
			}
		}
		if idx < 0 {
			return fmt.Errorf("entry %q not found", id)
		}
		e := l.Entries[idx]
		applyEntryPatch(&e, patch)
		if err := ValidateAndComputeEntry(l, &e, now); err != nil {
			return err
		}
		l.Entries[idx] = e
		SortEntries(l.Entries)
		updated = e
		return nil
	})
	if err != nil {
		return nil, err
	}
	return &updated, nil
}

func applyEntryPatch(e *Entry, p EntryPatch) {
	applyEntryCorePatch(e, p)
	applyEntryMetaPatch(e, p)
}

func applyEntryCorePatch(e *Entry, p EntryPatch) {
	if p.Title != nil {
		e.Title = *p.Title
	}
	if p.AmountOriginal != nil {
		e.AmountOriginal = *p.AmountOriginal
	}
	if p.Currency != nil {
		e.Currency = *p.Currency
	}
	if p.FXRate != nil {
		e.FXRate = *p.FXRate
	}
	if p.FXSource != nil {
		e.FXSource = *p.FXSource
	}
	if p.Timestamp != nil {
		e.Timestamp = *p.Timestamp
	}
	if p.OrganizationID != nil {
		e.OrganizationID = *p.OrganizationID
	}
	if p.KindID != nil {
		e.KindID = *p.KindID
	}
}

func applyEntryMetaPatch(e *Entry, p EntryPatch) {
	if p.Agent != nil {
		e.Agent = *p.Agent
	}
	if p.Provider != nil {
		e.Provider = *p.Provider
	}
	if p.Model != nil {
		e.Model = *p.Model
	}
	if p.Reason != nil {
		e.Reason = *p.Reason
	}
	if p.How != nil {
		e.How = *p.How
	}
	if p.Reference != nil {
		e.Reference = *p.Reference
	}
	if p.Billing != nil {
		e.Billing = *p.Billing
	}
	if p.SetTags {
		e.Tags = append([]string(nil), p.Tags...)
	}
}

// DeleteEntry removes an entry by id under flock.
func DeleteEntry(path, id string) error {
	return mutateLedger(path, func(l *Ledger) error {
		idx := -1
		for i, e := range l.Entries {
			if e.ID == id {
				idx = i
				break
			}
		}
		if idx < 0 {
			return fmt.Errorf("entry %q not found", id)
		}
		l.Entries = append(l.Entries[:idx], l.Entries[idx+1:]...)
		return nil
	})
}
