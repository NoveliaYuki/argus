package expenses

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"time"
)

// FXCache stores the last fetched ECB/Frankfurter EUR-per-USD rate.
type FXCache struct {
	Rate      float64 `json:"rate"`
	Date      string  `json:"date"`
	Source    string  `json:"source"`
	FetchedAt string  `json:"fetchedAt"`
}

// FXOptions configures FX rate resolution.
type FXOptions struct {
	LedgerPath   string
	FallbackRate float64
	ManualRate   float64
	Offline      bool
	BaseURL      string
	Client       *http.Client
	Now          func() time.Time
}

// FXResult is the resolved EUR-per-USD rate and its provenance.
type FXResult struct {
	Rate   float64 `json:"rate"`
	Source string  `json:"source"`
	Date   string  `json:"date,omitempty"`
	Cached bool    `json:"cached,omitempty"`
}

// FXCachePath returns the cache file location beside the ledger.
func FXCachePath(ledgerPath string) string {
	return filepath.Join(filepath.Dir(ledgerPath), FXCacheFilename)
}

// ResolveFX determines the EUR-per-USD rate: manual override, valid 24h cache,
// live ECB/Frankfurter fetch (unless offline), or configured fallback.
func ResolveFX(ctx context.Context, opts FXOptions) FXResult {
	fallback := opts.FallbackRate
	if !finitePos(fallback) {
		fallback = DefaultFallbackFXRate
	}
	if finitePos(opts.ManualRate) {
		return FXResult{Rate: opts.ManualRate, Source: FXSourceManual}
	}
	now := time.Now
	if opts.Now != nil {
		now = opts.Now
	}
	cachePath := ""
	if opts.LedgerPath != "" {
		cachePath = FXCachePath(opts.LedgerPath)
		if c, ok := readFreshFXCache(cachePath, now()); ok {
			return FXResult{Rate: c.Rate, Source: FXSourceECB, Date: c.Date, Cached: true}
		}
	}
	if !opts.Offline {
		if res, ok := fetchFrankfurter(ctx, opts); ok {
			if cachePath != "" {
				_ = writeFXCache(cachePath, FXCache{
					Rate:      res.Rate,
					Date:      res.Date,
					Source:    FXSourceECB,
					FetchedAt: now().UTC().Format(time.RFC3339),
				})
			}
			return res
		}
	}
	return FXResult{Rate: fallback, Source: FXSourceFallback}
}

func readFreshFXCache(path string, now time.Time) (FXCache, bool) {
	data, err := os.ReadFile(path)
	if err != nil {
		return FXCache{}, false
	}
	var c FXCache
	if err := json.Unmarshal(data, &c); err != nil || !finitePos(c.Rate) {
		return FXCache{}, false
	}
	ts, err := time.Parse(time.RFC3339Nano, c.FetchedAt)
	if err != nil || now.Sub(ts) >= FXCacheTTL || ts.Sub(now) > time.Hour {
		return FXCache{}, false
	}
	return c, true
}

func writeFXCache(path string, c FXCache) error {
	data, err := json.MarshalIndent(c, "", "  ")
	if err != nil {
		return err
	}
	data = append(data, '\n')
	return writeFileAtomic(path, data)
}

func fetchFrankfurter(ctx context.Context, opts FXOptions) (FXResult, bool) {
	url := opts.BaseURL
	if url == "" {
		url = DefaultFXURL
	}
	client := opts.Client
	if client == nil {
		client = &http.Client{Timeout: 5 * time.Second}
	}
	rctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(rctx, http.MethodGet, url, nil)
	if err != nil {
		return FXResult{}, false
	}
	resp, err := client.Do(req)
	if err != nil {
		return FXResult{}, false
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		return FXResult{}, false
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 1<<16))
	if err != nil {
		return FXResult{}, false
	}
	var parsed struct {
		Date  string             `json:"date"`
		Rates map[string]float64 `json:"rates"`
	}
	if err := json.Unmarshal(body, &parsed); err != nil {
		return FXResult{}, false
	}
	rate := parsed.Rates[CurrencyEUR]
	if !finitePos(rate) {
		return FXResult{}, false
	}
	return FXResult{Rate: rate, Source: FXSourceECB, Date: parsed.Date}, true
}
