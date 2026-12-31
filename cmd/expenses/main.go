// Command expenses manages a local JSON expense ledger (organizations, custom
// kinds, and entries with locked EUR/USD FX rates).
package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"math"
	"os"
	"path/filepath"
	"strings"
	"time"

	"agentmonitor/internal/v3/expenses"
)

const (
	envExpensesFile = "ARGUS_EXPENSES_FILE"
	maxFXRate       = 100.0
)

var (
	nowFunc   = time.Now
	fxBaseURL = ""
)

type globalFlags struct {
	file       string
	fallbackFX float64
}

func (g *globalFlags) bind(fs *flag.FlagSet) {
	fs.StringVar(&g.file, "file", g.file, "ledger JSON file (or "+envExpensesFile+")")
	fs.Float64Var(&g.fallbackFX, "fallback-fx", g.fallbackFX, "EUR per 1 USD fallback rate")
}

func (g *globalFlags) resolveFile() (string, error) {
	p := strings.TrimSpace(g.file)
	if p == "" {
		p = strings.TrimSpace(os.Getenv(envExpensesFile))
	}
	if p == "" {
		return "", fmt.Errorf("--file or %s is required", envExpensesFile)
	}
	if p == "~" || strings.HasPrefix(p, "~/") {
		if home, err := os.UserHomeDir(); err == nil && home != "" {
			return filepath.Join(home, p[1:]), nil
		}
	}
	return p, nil
}

type tagList struct {
	items []string
	set   bool
}

func (t *tagList) String() string { return strings.Join(t.items, ",") }
func (t *tagList) Set(v string) error {
	t.set = true
	if v = strings.TrimSpace(v); v != "" {
		t.items = append(t.items, v)
	}
	return nil
}

func main() {
	os.Exit(run(context.Background(), os.Args[1:], os.Stdout, os.Stderr))
}

func run(ctx context.Context, args []string, stdout, stderr io.Writer) int {
	g := globalFlags{fallbackFX: expenses.DefaultFallbackFXRate}
	root := flag.NewFlagSet("expenses", flag.ContinueOnError)
	root.SetOutput(stderr)
	g.bind(root)
	if err := root.Parse(args); err != nil {
		return 2
	}
	rest := root.Args()
	if len(rest) == 0 {
		printUsage(stderr)
		return 2
	}
	switch rest[0] {
	case "org":
		return runOrg(rest[1:], g, stdout, stderr)
	case "kind":
		return runKind(rest[1:], g, stdout, stderr)
	case "add":
		return runAdd(ctx, rest[1:], g, stdout, stderr)
	case "edit":
		return runEdit(ctx, rest[1:], g, stdout, stderr)
	case "delete":
		return runDelete(rest[1:], g, stdout, stderr)
	case "list":
		return runList(rest[1:], g, stdout, stderr)
	case "help", "-h", "--help":
		printUsage(stdout)
		return 0
	default:
		fmt.Fprintf(stderr, "expenses: unknown command %q\n", rest[0])
		return 2
	}
}

func printUsage(w io.Writer) {
	fmt.Fprintln(w, "Usage: expenses [--file path] [--fallback-fx rate] <command> [flags]")
	fmt.Fprintln(w, "Commands: org (add|update|list), kind (add|list), add, edit, delete, list")
}

func writeJSON(w io.Writer, v any) int {
	enc := json.NewEncoder(w)
	enc.SetIndent("", "  ")
	if err := enc.Encode(v); err != nil {
		return 1
	}
	return 0
}

func fail(stderr io.Writer, err error) int {
	fmt.Fprintf(stderr, "expenses: %v\n", err)
	return 1
}

func visited(fs *flag.FlagSet) map[string]bool {
	seen := map[string]bool{}
	fs.Visit(func(f *flag.Flag) { seen[f.Name] = true })
	return seen
}

func runOrg(args []string, g globalFlags, stdout, stderr io.Writer) int {
	if len(args) == 0 {
		fmt.Fprintln(stderr, "expenses: org requires subcommand add, update, or list")
		return 2
	}
	switch args[0] {
	case "add":
		return runOrgAdd(args[1:], g, stdout, stderr)
	case "update":
		return runOrgUpdate(args[1:], g, stdout, stderr)
	case "list":
		return runOrgList(args[1:], g, stdout, stderr)
	default:
		fmt.Fprintf(stderr, "expenses: unknown org subcommand %q\n", args[0])
		return 2
	}
}

func runOrgAdd(args []string, g globalFlags, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet("org add", flag.ContinueOnError)
	fs.SetOutput(stderr)
	g.bind(fs)
	id := fs.String("id", "", "organization id")
	name := fs.String("name", "", "organization name")
	color := fs.String("color", "", "color token")
	budget := fs.Float64("budget-usd", 0, "monthly budget in USD")
	notes := fs.String("notes", "", "optional notes")
	asJSON := fs.Bool("json", false, "output JSON")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	path, err := g.resolveFile()
	if err != nil {
		return fail(stderr, err)
	}
	org, err := expenses.AddOrganization(path, expenses.Organization{
		ID: *id, Name: *name, Color: *color, MonthlyBudgetUSD: *budget, Notes: *notes,
	})
	if err != nil {
		return fail(stderr, err)
	}
	if *asJSON {
		return writeJSON(stdout, org)
	}
	fmt.Fprintf(stdout, "%s\t%s\n", org.ID, org.Name)
	return 0
}

func runOrgUpdate(args []string, g globalFlags, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet("org update", flag.ContinueOnError)
	fs.SetOutput(stderr)
	g.bind(fs)
	id := fs.String("id", "", "organization id")
	name := fs.String("name", "", "organization name")
	color := fs.String("color", "", "color token")
	budget := fs.Float64("budget-usd", 0, "monthly budget in USD")
	notes := fs.String("notes", "", "optional notes")
	asJSON := fs.Bool("json", false, "output JSON")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	path, err := g.resolveFile()
	if err != nil {
		return fail(stderr, err)
	}
	seen := visited(fs)
	var patch expenses.OrgPatch
	if seen["name"] {
		patch.Name = name
	}
	if seen["color"] {
		patch.Color = color
	}
	if seen["budget-usd"] {
		patch.MonthlyBudgetUSD = budget
	}
	if seen["notes"] {
		patch.Notes = notes
	}
	org, err := expenses.UpdateOrganization(path, *id, patch)
	if err != nil {
		return fail(stderr, err)
	}
	if *asJSON {
		return writeJSON(stdout, org)
	}
	fmt.Fprintf(stdout, "%s\t%s\n", org.ID, org.Name)
	return 0
}

func runOrgList(args []string, g globalFlags, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet("org list", flag.ContinueOnError)
	fs.SetOutput(stderr)
	g.bind(fs)
	asJSON := fs.Bool("json", false, "output JSON")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	path, err := g.resolveFile()
	if err != nil {
		return fail(stderr, err)
	}
	l, _, err := expenses.ReadLedger(path)
	if err != nil {
		return fail(stderr, err)
	}
	if *asJSON {
		return writeJSON(stdout, l.Organizations)
	}
	for _, o := range l.Organizations {
		fmt.Fprintf(stdout, "%s\t%s\t%s\n", o.ID, o.Name, o.Color)
	}
	return 0
}

func runKind(args []string, g globalFlags, stdout, stderr io.Writer) int {
	if len(args) == 0 {
		fmt.Fprintln(stderr, "expenses: kind requires subcommand add or list")
		return 2
	}
	switch args[0] {
	case "add":
		return runKindAdd(args[1:], g, stdout, stderr)
	case "list":
		return runKindList(args[1:], g, stdout, stderr)
	default:
		fmt.Fprintf(stderr, "expenses: unknown kind subcommand %q\n", args[0])
		return 2
	}
}

func runKindAdd(args []string, g globalFlags, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet("kind add", flag.ContinueOnError)
	fs.SetOutput(stderr)
	g.bind(fs)
	id := fs.String("id", "", "kind id")
	label := fs.String("label", "", "kind label")
	color := fs.String("color", "", "color token")
	asJSON := fs.Bool("json", false, "output JSON")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	path, err := g.resolveFile()
	if err != nil {
		return fail(stderr, err)
	}
	k, err := expenses.AddKind(path, expenses.Kind{ID: *id, Label: *label, Color: *color})
	if err != nil {
		return fail(stderr, err)
	}
	if *asJSON {
		return writeJSON(stdout, k)
	}
	fmt.Fprintf(stdout, "%s\t%s\n", k.ID, k.Label)
	return 0
}

func runKindList(args []string, g globalFlags, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet("kind list", flag.ContinueOnError)
	fs.SetOutput(stderr)
	g.bind(fs)
	asJSON := fs.Bool("json", false, "output JSON")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	path, err := g.resolveFile()
	if err != nil {
		return fail(stderr, err)
	}
	l, _, err := expenses.ReadLedger(path)
	if err != nil {
		return fail(stderr, err)
	}
	if *asJSON {
		return writeJSON(stdout, l.Kinds)
	}
	for _, k := range l.Kinds {
		fmt.Fprintf(stdout, "%s\t%s\t%s\n", k.ID, k.Label, k.Color)
	}
	return 0
}

type entryFlags struct {
	id, title, currency, org, kind, agent      string
	provider, model, reason, how, ref, billing string
	at                                         string
	amount, fxRate                             float64
	offline, asJSON                            bool
	tags                                       tagList
}

func (e *entryFlags) bind(fs *flag.FlagSet, includeID bool) {
	if includeID {
		fs.StringVar(&e.id, "id", "", "entry id")
	}
	fs.StringVar(&e.title, "title", "", "expense title")
	fs.Float64Var(&e.amount, "amount", 0, "original amount")
	fs.StringVar(&e.currency, "currency", "", "USD or EUR")
	fs.StringVar(&e.org, "org", "", "organization id")
	fs.StringVar(&e.kind, "kind", "", "kind id")
	fs.StringVar(&e.agent, "agent", "", "agent name")
	fs.StringVar(&e.provider, "provider", "", "provider name")
	fs.StringVar(&e.model, "model", "", "model name")
	fs.StringVar(&e.reason, "reason", "", "reason for expense")
	fs.StringVar(&e.how, "how", "", "how it was spent")
	fs.StringVar(&e.ref, "ref", "", "external reference")
	fs.StringVar(&e.billing, "billing", "", "one-off or recurring")
	fs.StringVar(&e.at, "at", "", "RFC3339 timestamp")
	fs.Float64Var(&e.fxRate, "fx-rate", 0, "manual EUR per 1 USD override")
	fs.BoolVar(&e.offline, "offline", false, "skip live FX fetch")
	fs.BoolVar(&e.asJSON, "json", false, "output JSON")
	fs.Var(&e.tags, "tag", "tag (repeatable)")
}

func validateFXRate(rate float64, seen bool) error {
	if !seen {
		return nil
	}
	if math.IsNaN(rate) || math.IsInf(rate, 0) || rate <= 0 || rate > maxFXRate {
		return fmt.Errorf("--fx-rate must be a finite number > 0 and <= %g (got %v)", maxFXRate, rate)
	}
	return nil
}

func runAdd(ctx context.Context, args []string, g globalFlags, stdout, stderr io.Writer) int {
	var ef entryFlags
	fs := flag.NewFlagSet("add", flag.ContinueOnError)
	fs.SetOutput(stderr)
	g.bind(fs)
	ef.bind(fs, false)
	if err := fs.Parse(args); err != nil {
		return 2
	}
	path, err := g.resolveFile()
	if err != nil {
		return fail(stderr, err)
	}
	if err := validateFXRate(ef.fxRate, visited(fs)["fx-rate"]); err != nil {
		return fail(stderr, err)
	}
	fx := expenses.ResolveFX(ctx, expenses.FXOptions{
		LedgerPath:   path,
		FallbackRate: g.fallbackFX,
		ManualRate:   ef.fxRate,
		Offline:      ef.offline,
		BaseURL:      fxBaseURL,
		Now:          nowFunc,
	})
	entry, err := expenses.AddEntry(path, expenses.Entry{
		Timestamp: ef.at, Title: ef.title, AmountOriginal: ef.amount, Currency: ef.currency,
		FXRate: fx.Rate, FXSource: fx.Source, OrganizationID: ef.org, KindID: ef.kind,
		Agent: ef.agent, Provider: ef.provider, Model: ef.model, Reason: ef.reason,
		How: ef.how, Reference: ef.ref, Billing: ef.billing, Tags: ef.tags.items,
	}, nowFunc())
	if err != nil {
		return fail(stderr, err)
	}
	if ef.asJSON {
		return writeJSON(stdout, entry)
	}
	fmt.Fprintf(stdout, "%s\t%.2f %s\t($%.2f / €%.2f, %s)\n", entry.ID, entry.AmountOriginal, entry.Currency, entry.AmountUSD, entry.AmountEUR, entry.FXSource)
	return 0
}

func runEdit(ctx context.Context, args []string, g globalFlags, stdout, stderr io.Writer) int {
	var ef entryFlags
	fs := flag.NewFlagSet("edit", flag.ContinueOnError)
	fs.SetOutput(stderr)
	g.bind(fs)
	ef.bind(fs, true)
	if err := fs.Parse(args); err != nil {
		return 2
	}
	path, err := g.resolveFile()
	if err != nil {
		return fail(stderr, err)
	}
	seen := visited(fs)
	if err := validateFXRate(ef.fxRate, seen["fx-rate"]); err != nil {
		return fail(stderr, err)
	}
	patch := buildEntryPatch(&ef, seen)
	if seen["fx-rate"] || seen["offline"] {
		fx := expenses.ResolveFX(ctx, expenses.FXOptions{
			LedgerPath: path, FallbackRate: g.fallbackFX, ManualRate: ef.fxRate,
			Offline: ef.offline, BaseURL: fxBaseURL, Now: nowFunc,
		})
		patch.FXRate = &fx.Rate
		patch.FXSource = &fx.Source
	}
	entry, err := expenses.EditEntry(path, ef.id, patch, nowFunc())
	if err != nil {
		return fail(stderr, err)
	}
	if ef.asJSON {
		return writeJSON(stdout, entry)
	}
	fmt.Fprintf(stdout, "%s\t%.2f %s\t($%.2f / €%.2f, %s)\n", entry.ID, entry.AmountOriginal, entry.Currency, entry.AmountUSD, entry.AmountEUR, entry.FXSource)
	return 0
}

func buildEntryPatch(ef *entryFlags, seen map[string]bool) expenses.EntryPatch {
	var p expenses.EntryPatch
	setStr := func(flagName string, dst **string, val *string) {
		if seen[flagName] {
			*dst = val
		}
	}
	setStr("title", &p.Title, &ef.title)
	setStr("currency", &p.Currency, &ef.currency)
	setStr("at", &p.Timestamp, &ef.at)
	setStr("org", &p.OrganizationID, &ef.org)
	setStr("kind", &p.KindID, &ef.kind)
	setStr("agent", &p.Agent, &ef.agent)
	setStr("provider", &p.Provider, &ef.provider)
	setStr("model", &p.Model, &ef.model)
	setStr("reason", &p.Reason, &ef.reason)
	setStr("how", &p.How, &ef.how)
	setStr("ref", &p.Reference, &ef.ref)
	setStr("billing", &p.Billing, &ef.billing)
	if seen["amount"] {
		p.AmountOriginal = &ef.amount
	}
	if ef.tags.set {
		p.SetTags = true
		p.Tags = ef.tags.items
	}
	return p
}

func runDelete(args []string, g globalFlags, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet("delete", flag.ContinueOnError)
	fs.SetOutput(stderr)
	g.bind(fs)
	id := fs.String("id", "", "entry id")
	asJSON := fs.Bool("json", false, "output JSON")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	path, err := g.resolveFile()
	if err != nil {
		return fail(stderr, err)
	}
	if err := expenses.DeleteEntry(path, *id); err != nil {
		return fail(stderr, err)
	}
	if *asJSON {
		return writeJSON(stdout, map[string]string{"deleted": *id})
	}
	fmt.Fprintf(stdout, "deleted %s\n", *id)
	return 0
}

func runList(args []string, g globalFlags, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet("list", flag.ContinueOnError)
	fs.SetOutput(stderr)
	g.bind(fs)
	orgFilter := fs.String("org", "", "filter by organization id")
	kindFilter := fs.String("kind", "", "filter by kind id")
	asJSON := fs.Bool("json", false, "output JSON")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	path, err := g.resolveFile()
	if err != nil {
		return fail(stderr, err)
	}
	l, _, err := expenses.ReadLedger(path)
	if err != nil {
		return fail(stderr, err)
	}
	expenses.SortEntries(l.Entries)
	out := make([]expenses.Entry, 0, len(l.Entries))
	for _, e := range l.Entries {
		if (*orgFilter != "" && e.OrganizationID != *orgFilter) || (*kindFilter != "" && e.KindID != *kindFilter) {
			continue
		}
		out = append(out, e)
	}
	if *asJSON {
		return writeJSON(stdout, out)
	}
	for _, e := range out {
		fmt.Fprintf(stdout, "%s\t%s\t%s\t$%.2f\t€%.2f\t%s\n", e.ID, e.Timestamp, e.Title, e.AmountUSD, e.AmountEUR, e.OrganizationID)
	}
	return 0
}
