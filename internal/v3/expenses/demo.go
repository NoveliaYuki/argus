package expenses

import (
	"time"

	"agentmonitor/internal/redact"
)

// RedactView returns a deep copy of v with every free-text field passed
// through internal/redact.
func RedactView(v *View) *View {
	out := *v
	out.Error = redact.String(v.Error)
	out.Organizations = make([]Organization, len(v.Organizations))
	for i, o := range v.Organizations {
		o.Name = redact.String(o.Name)
		o.Notes = redact.String(o.Notes)
		out.Organizations[i] = o
	}
	out.Kinds = make([]Kind, len(v.Kinds))
	for i, k := range v.Kinds {
		k.Label = redact.String(k.Label)
		out.Kinds[i] = k
	}
	out.Entries = make([]Entry, len(v.Entries))
	for i, e := range v.Entries {
		e.Title = redact.String(e.Title)
		e.Reason = redact.String(e.Reason)
		e.How = redact.String(e.How)
		e.Provider = redact.String(e.Provider)
		e.Model = redact.String(e.Model)
		e.Reference = redact.String(e.Reference)
		e.Agent = redact.String(e.Agent)
		if len(e.Tags) > 0 {
			tags := make([]string, len(e.Tags))
			for j, t := range e.Tags {
				tags[j] = redact.String(t)
			}
			e.Tags = tags
		}
		out.Entries[i] = e
	}
	return &out
}

// DemoView builds rich synthetic expense data over the last 30 days for demo
// mode.
func DemoView(now time.Time, fallbackFX float64) *View {
	if !finitePos(fallbackFX) {
		fallbackFX = DefaultFallbackFXRate
	}
	orgs := []Organization{
		{ID: "personal", Name: "Personal", Color: "cyan", MonthlyBudgetUSD: 150, Notes: "Individual experiments and learning"},
		{ID: "studio-lab", Name: "Studio Lab", Color: "gold", MonthlyBudgetUSD: 600, Notes: "Shared R&D compute and tooling"},
		{ID: "client-demos", Name: "Client Demos", Color: "violet", MonthlyBudgetUSD: 400, Notes: "Recorded showcases and prototypes"},
	}
	kinds := append(DefaultKinds(), Kind{ID: "contractor", Label: "Contractor", Color: "pink"})
	entries := demoEntries(now.UTC())
	SortEntries(entries)
	return &View{
		Version:        Version,
		Origin:         "demo",
		Configured:     true,
		Exists:         true,
		FallbackFXRate: fallbackFX,
		Organizations:  orgs,
		Kinds:          kinds,
		Entries:        entries,
	}
}

func demoEntry(base time.Time, daysAgo, hour int, e Entry) Entry {
	e.Timestamp = base.AddDate(0, 0, -daysAgo).Truncate(24 * time.Hour).Add(time.Duration(hour) * time.Hour).Format(time.RFC3339)
	computeAmounts(&e)
	return e
}

func demoEntries(now time.Time) []Entry {
	return append(demoEntriesEarly(now), demoEntriesRecent(now)...)
}

func demoEntriesEarly(now time.Time) []Entry {
	return []Entry{
		demoEntry(now, 28, 10, Entry{
			ID: "exp-demo-01", Title: "Monthly workspace plan",
			AmountOriginal: 29, Currency: CurrencyUSD, FXRate: 0.9165, FXSource: FXSourceECB,
			OrganizationID: "personal", KindID: "subscription", Agent: "ops-helper",
			Provider: "CloudHost", Reason: "Keep staging dashboard and notes hosted",
			How: "Automated monthly invoice charge", Reference: "INV-2026-011",
			Billing: BillingRecurring, Tags: []string{"monthly", "staging"},
		}),
		demoEntry(now, 24, 14, Entry{
			ID: "exp-demo-02", Title: "GPU burst for video prototype",
			AmountOriginal: 68.5, Currency: CurrencyEUR, FXRate: 0.9182, FXSource: FXSourceECB,
			OrganizationID: "studio-lab", KindID: "cloud", Agent: "infra-runner",
			Provider: "GPUCloud", Model: "a100-40gb", Reason: "Benchmark real-time frame encoding throughput",
			How: "Spun up 2h on-demand GPU node and tore down after capture", Reference: "JOB-8821",
			Billing: BillingOneOff, Tags: []string{"gpu", "benchmark"},
		}),
		demoEntry(now, 20, 9, Entry{
			ID: "exp-demo-03", Title: "Object storage snapshot retention",
			AmountOriginal: 18.4, Currency: CurrencyUSD, FXRate: 0.9195, FXSource: FXSourceECB,
			OrganizationID: "studio-lab", KindID: "cloud", Agent: "ops-helper",
			Provider: "BucketStore", Reason: "Archive golden test artifacts and trace captures",
			How: "Monthly bucket metering across 840 GB cold tier", Reference: "INV-2026-019",
			Billing: BillingRecurring, Tags: []string{"storage"},
		}),
		demoEntry(now, 17, 16, Entry{
			ID: "exp-demo-04", Title: "Voice synthesis API for deepfake call demo",
			AmountOriginal: 42.8, Currency: CurrencyUSD, FXRate: 0.9210, FXSource: FXSourceECB,
			OrganizationID: "client-demos", KindID: "api", Agent: "demo-producer",
			Provider: "SpeechAPI", Model: "voice-v3-hq", Reason: "Record synthetic call clip to showcase live detection feature",
			How: "Ran batched TTS and lip-sync generation calls over 14 scripted prompts", Reference: "DEMO-407",
			Billing: BillingOneOff, Tags: []string{"demo", "voice", "deepfake"},
		}),
		demoEntry(now, 14, 11, Entry{
			ID: "exp-demo-05", Title: "NVMe scratch drive upgrade",
			AmountOriginal: 119, Currency: CurrencyEUR, FXRate: 0.9200, FXSource: FXSourceManual,
			OrganizationID: "studio-lab", KindID: "hardware", Agent: "build-worker",
			Provider: "TechParts", Reason: "Speed up local container builds and dataset staging",
			How: "Ordered 2 TB PCIe Gen4 SSD with express shipping", Reference: "ORD-5539",
			Billing: BillingOneOff, Tags: []string{"hardware", "ssd"},
		}),
	}
}

func demoEntriesRecent(now time.Time) []Entry {
	return []Entry{
		demoEntry(now, 11, 15, Entry{
			ID: "exp-demo-06", Title: "Code review batch API sweep",
			AmountOriginal: 34.25, Currency: CurrencyUSD, FXRate: 0.9178, FXSource: FXSourceECB,
			OrganizationID: "studio-lab", KindID: "api", Agent: "qa-sweeper",
			Provider: "InferenceHub", Model: "reason-pro", Reason: "Run automated diff review sweep across 12 pending PRs",
			How: "Chunked diffs via streaming completions endpoint with prompt caching", Reference: "RUN-1920",
			Billing: BillingOneOff, Tags: []string{"api", "review"},
		}),
		demoEntry(now, 8, 13, Entry{
			ID: "exp-demo-07", Title: "Audio mastering polish for showcase reel",
			AmountOriginal: 95, Currency: CurrencyEUR, FXRate: 0.9200, FXSource: FXSourceFallback,
			OrganizationID: "client-demos", KindID: "contractor", Agent: "demo-producer",
			Provider: "Freelance Audio", Reason: "Balance narration levels and remove background hum in demo video",
			How: "Fixed-fee deliverable invoiced after final stem approval", Reference: "CTR-204",
			Billing: BillingOneOff, Tags: []string{"audio", "contractor"},
		}),
		demoEntry(now, 5, 18, Entry{
			ID: "exp-demo-08", Title: "Synthetic scene render for client pitch",
			AmountOriginal: 56.1, Currency: CurrencyUSD, FXRate: 0.9154, FXSource: FXSourceECB,
			OrganizationID: "client-demos", KindID: "cloud", Agent: "demo-producer",
			Provider: "RenderGrid", Model: "gpu-l40s", Reason: "Render 1080p walkthrough clips for investor showcase",
			How: "Submitted 3 parallel render workers for 45 minutes", Reference: "RND-712",
			Billing: BillingOneOff, Tags: []string{"render", "showcase"},
		}),
		demoEntry(now, 2, 10, Entry{
			ID: "exp-demo-09", Title: "Domain renewal and DNS plan",
			AmountOriginal: 14.99, Currency: CurrencyEUR, FXRate: 0.9140, FXSource: FXSourceECB,
			OrganizationID: "personal", KindID: "other", Agent: "ops-helper",
			Provider: "RegistrarNet", Reason: "Keep sandbox callback domain active for webhook tests",
			How: "Annual renewal paid via card", Reference: "DOM-992",
			Billing: BillingRecurring, Tags: []string{"dns", "renewal"},
		}),
		demoEntry(now, 0, 9, Entry{
			ID: "exp-demo-10", Title: "Multimodal evaluation API calls",
			AmountOriginal: 22.6, Currency: CurrencyUSD, FXRate: 0.9135, FXSource: FXSourceECB,
			OrganizationID: "client-demos", KindID: "api", Agent: "qa-sweeper",
			Provider: "InferenceHub", Model: "vision-fast", Reason: "Verify false-positive rate on newly recorded demo frames",
			How: "Evaluated 640 sampled frames with structured JSON scoring", Reference: "EVAL-311",
			Billing: BillingOneOff, Tags: []string{"eval", "vision"},
		}),
	}
}
