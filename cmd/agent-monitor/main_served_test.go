package main

import (
	"context"
	"io"
	"io/fs"
	"net/http"
	"path"
	"regexp"
	"sort"
	"strings"
	"testing"
	"time"

	"agentmonitor/internal/server"
)

// The product: the monitor page and its sections, their
// assets, the API and the theme pack. Nothing else may be served: no
// gallery, no review page, no probe, demo-only or check helper page, no
// notes. A new file of the interface is added here on purpose.
var productRoutes = []string{
	"GET /api/snapshot", "GET /api/stream", "GET /api/state", "POST /api/refresh", "GET /api/session", "GET /api/health", "GET /api/",
	"GET /theme/bundle.json", "GET /theme/theme.css", "GET /theme/pics/{name...}", "GET /theme/",
	"GET /",
	"GET /api/prdrafts", "GET /api/prdrafts/draft/{id}", "GET /api/prdrafts/stream",
	"GET /frames/mermaid.html",
	"GET /api/prdrafts/draft/{id}/refs", "GET /api/prdrafts/draft/{id}/compare", "GET /api/prdrafts/draft/{id}/commit/{sha}", "GET /api/prdrafts/draft/{id}/source", "GET /api/prdrafts/repos", "GET /api/prdrafts/repo/refs", "GET /api/prdrafts/repo/compare", "GET /api/prdrafts/repo/commit/{sha}", "GET /api/prdrafts/repo/source", "POST /api/prdrafts/refresh",
	"GET /api/containers", "GET /api/containers/stream", "GET /api/containers/{id}/logs", "GET /api/containers/{id}/log.txt",
	"POST /api/containers/{id}/{verb}", "POST /api/containers/refresh", "GET /api/stacks",
	// The task board.
	"GET /api/board/card", "POST /api/board/action",
	// The test queue.
	"GET /api/suites/log", "POST /api/suites/action", "POST /api/suites/mode",
	// The work feed of the agent system.
	"GET /api/work", "POST /api/work/answer",
	// The data of the v3 pages (internal/v3).
	"GET /api/v3/pipeline", "GET /api/v3/task/{id}", "GET /api/v3/job/{id}",
	"GET /api/v3/document/{id}", "GET /api/v3/documents/{id}",
	// The v3 Memory page.
	"GET /api/v3/memory/graph", "GET /api/v3/memory/note/{id}", "GET /api/v3/memory/search",
	// The v3 Usage and System pages.
	"GET /api/v3/usage", "GET /api/v3/system",
	// The v3 Expenses page (read-only).
	"GET /api/v3/expenses",
	// The reports: past weeks, failures and the daily check.
	"GET /api/v3/reports/weeks", "GET /api/v3/reports/weeks/{week}", "GET /api/v3/reports/failures", "GET /api/v3/reports/checks",
	// The releases the desktop app updates itself from.
	"GET /updates/{name...}",
}

var productFiles = []string{
	"index.html", "favicon.svg",
	// The installable app (docs/v2/MOBILE.md): its manifest and icons.
	"manifest.webmanifest", "icons/icon-192.png", "icons/icon-512.png", "icons/icon-maskable-512.png", "icons/apple-touch-icon.png",
	"app/pull-refresh.js", "app/release.js", "app/mobile.css",
	"app/listbox.js", "app/look.js", "app/app.css", "app/appearance.js", "app/back.js",
	"app/gh.css", "app/gh.js", "app/clipboard.js", "v3/slime-skin.js", "v3/slime-still.js", "app/icons.js", "app/logo-outfits.js",
	"app/main.js", "app/power.js", "app/preferences.js", "app/shell.js", "app/status.js", "app/store.js",
	"app/theme-boot.js", "app/tokens.css", "app/tooltip.js",
	"app/util.js", "app/resize.js", "app/fold.js", "app/rows.js", "app/misses.js",
	"app/page-head.js", "app/logo.js", "app/freshness.js", "app/sad-rest.js",
	// What only the Slimes look draws with, its holder, the library's address, and what both looks say of a card.
	"app/slimes.js", "app/slimes-start.js", "app/slimes-library.js", "v3/facts.js",
	"slimes/engine/mascots.css", "slimes/engine/mascot-art.js", "slimes/engine/mascot-pack.js", "slimes/engine/mascot-markup.js", "slimes/engine/mascot-motion.js", "slimes/engine/mascot-pointer.js", "slimes/engine/mascot-jump.js", "slimes/engine/mascot-click.js", "slimes/engine/mascot-drink.js", "slimes/engine/mascots.js", "slimes/engine/outfits.css", "slimes/engine/outfit-pack.js", "slimes/engine/outfit-dress.js", "slimes/engine/outfit-props.js", "slimes/engine/outfit-play.js", "slimes/engine/outfits.js", "slimes/engine/pictures.js", "slimes/engine/gl-sample.js", "slimes/engine/gl-parts.js", "slimes/engine/gl-read.js", "slimes/engine/gl-paint.js", "slimes/engine/gl-shaders.js", "slimes/engine/gl-compose.js", "slimes/engine/gl-draw.js", "slimes/engine/gl-canvas.js", "slimes/engine/gl-take.js", "slimes/engine/gl.js",
	"sections/containers.css", "sections/containers.js", "sections/containers-model.js", "sections/containers-row.js", "sections/containers-group.js", "sections/containers-list.js", "sections/containers-bar.js", "sections/containers-heads.js", "sections/containers-lines.js", "sections/containers-logview.js", "sections/containers-log.js", "sections/stacks.css", "sections/stacks.js", "sections/stacks-form.js", "sections/stacks-list.js", "sections/prpreviews.css", "sections/prpreviews.js", "sections/prdata.js", "sections/prdesc.js", "sections/prdiff.js", "sections/prdraft.js", "sections/prfile.js", "sections/prfiles.js", "sections/prfit.js", "sections/prlist.js", "sections/prparts.js", "sections/prplace.js", "sections/prtree.js",
	// "Render like GitHub" of the PR previews, and its copy of KaTeX
	// (loaded only when a description has math; see docs/THIRD-PARTY.md).
	"sections/prrender.css", "sections/prrender.js", "sections/prdiagrams.js",
	"vendor/katex/katex.min.css", "vendor/katex/katex.min.js",
	"vendor/katex/fonts/KaTeX_AMS-Regular.woff2", "vendor/katex/fonts/KaTeX_Caligraphic-Bold.woff2",
	"vendor/katex/fonts/KaTeX_Caligraphic-Regular.woff2", "vendor/katex/fonts/KaTeX_Fraktur-Bold.woff2",
	"vendor/katex/fonts/KaTeX_Fraktur-Regular.woff2", "vendor/katex/fonts/KaTeX_Main-Bold.woff2",
	"vendor/katex/fonts/KaTeX_Main-BoldItalic.woff2", "vendor/katex/fonts/KaTeX_Main-Italic.woff2",
	"vendor/katex/fonts/KaTeX_Main-Regular.woff2", "vendor/katex/fonts/KaTeX_Math-BoldItalic.woff2",
	"vendor/katex/fonts/KaTeX_Math-Italic.woff2", "vendor/katex/fonts/KaTeX_SansSerif-Bold.woff2",
	"vendor/katex/fonts/KaTeX_SansSerif-Italic.woff2", "vendor/katex/fonts/KaTeX_SansSerif-Regular.woff2",
	"vendor/katex/fonts/KaTeX_Script-Regular.woff2", "vendor/katex/fonts/KaTeX_Size1-Regular.woff2",
	"vendor/katex/fonts/KaTeX_Size2-Regular.woff2", "vendor/katex/fonts/KaTeX_Size3-Regular.woff2",
	"vendor/katex/fonts/KaTeX_Size4-Regular.woff2", "vendor/katex/fonts/KaTeX_Typewriter-Regular.woff2",
	"sections/prcompare.css", "sections/prcompare.js", "sections/prcommits.js", "sections/prworktrees.js",
	// The hidden catalogue of every slime design and animation (a library page, not linked from the app).
	"slimes/catalogue/index.js", "slimes/catalogue/catalogue.css",
	// The v3 Agents page: the canvas of boxes and connections and the full-screen documents.
	"v3/agents.js", "v3/agents.css", "v3/agents-pro.css", "v3/agents-drawer.js", "v3/shown.js", "v3/reach.js", "v3/beside.js", "v3/rail.css", "v3/agents-model.js", "v3/layout.js", "v3/pro-title.js", "v3/canvas.js", "v3/canvas-view.js", "v3/canvas-fit.js", "v3/canvas-hands.js", "v3/canvas-press.js", "v3/canvas-hover.js", "v3/canvas-cards.js", "v3/canvas-links.js", "v3/docs.js",
	"v3/docs-parts.js", "v3/docs-task.js", "v3/docs-job.js", "v3/docs-lanes.js", "v3/docs-report.js", "v3/docs-fold.js", "v3/docs-known.js", "v3/error-words.js",
	"v3/markdown.js", "v3/taskfile.js", "v3/common.js", "v3/data.js", "v3/work-store.js", "v3/waiting.js", "v3/answers.js", "v3/shapes.js",
	// The full-screen helper shared by the Agents canvas and the Memory maps.
	"v3/fullscreen.js",
	// The v3 Memory page: the knowledge map, the reader, the facets and the table.
	"v3/memory/index.js", "v3/memory/memory.css", "v3/memory/common.js",
	"v3/memory/reader.js", "v3/memory/facets.js", "v3/memory/table.js", "v3/memory/map3d.js", "v3/memory/retry.js",
	"v3/memory/map-table.js", "v3/memory/map-camera.js", "v3/memory/map-places.js", "v3/memory/map-border.js", "v3/memory/map-build.js",
	"v3/memory/map-centre.js", "v3/memory/map-draw.js", "v3/memory/map-hands.js", "v3/memory/map-probe.js",
	"v3/memory/notes.js", "v3/memory/reading.js", "v3/memory/panels.js", "v3/memory/search.js",
	"v3/memory/links.js", "v3/memory/map-lines.js",
	// The v3 Usage and System pages (charts drawn by hand, no library).
	"v3/usage/usage.js", "v3/usage/usage.css", "v3/usage/charts.js", "v3/usage/ui.js",
	"v3/usage/week.js", "v3/usage/spend.js", "v3/usage/breakdown.js", "v3/usage/picker.js", "v3/system/system.js", "v3/system/system.css", "v3/system/words.js",
	"v3/system/week.js", "v3/system/health.js", "v3/system/checks.js", "v3/system/deaths.js", "v3/system/logs.js", "v3/system/cards.js", "v3/system/vault.js",
	// The v3 Expenses page (read-only).
	"v3/expenses/expenses.js", "v3/expenses/expenses.css", "v3/expenses/model.js",
	"v3/expenses/chart.js", "v3/expenses/detail.js",
}

// Paths that once served review and test pages; they must stay gone.
var notProduct = []string{
	// The old board, the old Activity and Tests panels and the old tree of bots are gone.
	"app/board.js", "app/board.css", "app/activity.js", "app/suites.js", "app/agent-feed.js",
	"slimes/view/tree.js", "slimes/view/index.js", "slimes/view/archive.js", "slimes/view/boardobj.js",
	"mascots/gallery.html", "mascots/gallery.js", "mascots/gallery.css",
	"mascots/outfits.html", "mascots/outfits-review.js", "mascots/outfits-review.css",
	"mascots/README.md", "review/", "review/index.html", "probe.html", "demo.html",
	"theme/logo/night-cap.svg", "theme/items/dish.svg", "theme/theme.json",
}

// TestServedPathsAreTheProduct starts the program as it runs (the
// containers section on), lists every path it serves (its routes and the
// files "GET /" serves) and fails on anything that is not the product:
// a route or file not in the lists above, a file the monitor page does
// not load (from index.html through its scripts, modules and style
// sheets), or a former review or test page that still answers.
func TestServedPathsAreTheProduct(t *testing.T) {
	isolate(t)
	got := make(chan *server.Server, 1)
	ready := make(chan string, 1)
	onServer = func(s *server.Server) { got <- s }
	onReady = func(u string) { ready <- u }
	defer func() { onServer = func(*server.Server) {}; onReady = func(string) {} }()

	ctx, cancel := context.WithCancel(context.Background())
	var out, errb syncBuffer
	done := make(chan int, 1)
	go func() { done <- run(ctx, []string{"-port", "0"}, &out, &errb) }()
	var srv *server.Server
	var base string
	select {
	case srv = <-got:
		base = <-ready
	case code := <-done:
		t.Fatalf("serve exited early with %d: %s", code, errb.String())
	case <-time.After(5 * time.Second):
		t.Fatal("serve did not start")
	}
	defer func() {
		http.DefaultClient.CloseIdleConnections()
		cancel()
		select {
		case <-done:
		case <-time.After(5 * time.Second):
			t.Error("serve did not stop")
		}
	}()

	routes := srv.Routes()
	files, err := srv.StaticFiles()
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("served routes: %s", strings.Join(routes, ", "))
	t.Logf("served files (GET /): %s", strings.Join(files, ", "))

	checkIsTheProduct(t, routes, files)

	loaded := pageClosure(t, webFS())
	for _, f := range files {
		if !loaded[f] {
			t.Errorf("served file %q is not loaded by the monitor page", f)
		}
	}

	for _, f := range files {
		if code := status(t, base+f); code != http.StatusOK {
			t.Errorf("GET /%s: %d, want 200", f, code)
		}
	}
	for _, f := range notProduct {
		if code := status(t, base+f); code != http.StatusNotFound {
			t.Errorf("GET /%s: %d, want 404 (not the product)", f, code)
		}
	}
}

// checkIsTheProduct compares what is served with the two lists.
func checkIsTheProduct(t *testing.T, routes, files []string) {
	t.Helper()
	extra, missing := diff(routes, productRoutes)
	for _, r := range extra {
		t.Errorf("served route %q is not the product", r)
	}
	for _, r := range missing {
		t.Errorf("product route %q is not served", r)
	}
	extra, missing = diff(files, productFiles)
	for _, f := range extra {
		t.Errorf("served file %q is not the product", f)
	}
	for _, f := range missing {
		t.Errorf("product file %q is not served", f)
	}
}

func status(t *testing.T, url string) int {
	t.Helper()
	resp, err := http.Get(url)
	if err != nil {
		t.Fatal(err)
	}
	_, err = io.Copy(io.Discard, resp.Body)
	must(t, err)
	resp.Body.Close()
	return resp.StatusCode
}

// diff returns what is in got but not in want, and what is in want but
// not in got.
func diff(got, want []string) (extra, missing []string) {
	in := func(list []string) map[string]bool {
		m := map[string]bool{}
		for _, x := range list {
			m[x] = true
		}
		return m
	}
	g, w := in(got), in(want)
	for _, x := range got {
		if !w[x] {
			extra = append(extra, x)
		}
	}
	for _, x := range want {
		if !g[x] {
			missing = append(missing, x)
		}
	}
	sort.Strings(extra)
	sort.Strings(missing)
	return extra, missing
}

var (
	htmlRef     = regexp.MustCompile(`(?i)\s(?:src|href)="([^"#?]+)"`)
	moduleRef   = regexp.MustCompile(`(?:\bfrom|\bimport\(?)\s*['"]([^'"]+)['"]`)
	manifestRef = regexp.MustCompile(`"src"\s*:\s*"([^"]+)"`)
	assetRef    = regexp.MustCompile(`['"]([a-z0-9_./-]+\.(?:css|js|svg))['"]`)
	cssRef      = regexp.MustCompile(`url\(\s*['"]?([^'")]+)`)
)

// pageClosure returns every file of the web folder the monitor page loads:
// index.html, what it names (src, href), and from there every module a
// script imports (relative to the module), every style sheet or drawing a
// script adds by name (relative to the page) and every url() of a style
// sheet (relative to the sheet). Names that are not files are ignored.
func pageClosure(t *testing.T, web fs.FS) map[string]bool {
	t.Helper()
	seen := map[string]bool{}
	queue := []string{"index.html"}
	add := func(dir, ref string) {
		if strings.Contains(ref, ":") || strings.HasPrefix(ref, "//") {
			return // data:, http: and the like
		}
		var p string
		switch {
		case strings.HasPrefix(ref, "/"):
			p = path.Clean(strings.TrimPrefix(ref, "/"))
		case strings.HasPrefix(ref, "./"), strings.HasPrefix(ref, "../"):
			p = path.Join(dir, ref)
		default:
			p = path.Clean(ref)
		}
		if _, err := fs.Stat(web, p); err == nil && !seen[p] {
			queue = append(queue, p)
		}
	}
	for len(queue) > 0 {
		f := queue[0]
		queue = queue[1:]
		if seen[f] {
			continue
		}
		seen[f] = true
		data, err := fs.ReadFile(web, f)
		if err != nil {
			t.Fatal(err)
		}
		addRefs(path.Ext(f), path.Dir(f), string(data), add)
	}
	return seen
}

// addRefs adds what a file of the kind ext, in the folder dir, refers to.
func addRefs(ext, dir, text string, add func(dir, ref string)) {
	switch ext {
	case ".html":
		for _, m := range htmlRef.FindAllStringSubmatch(text, -1) {
			add(dir, m[1])
		}
	case ".webmanifest":
		for _, m := range manifestRef.FindAllStringSubmatch(text, -1) {
			add(dir, m[1])
		}
	case ".js":
		for _, m := range moduleRef.FindAllStringSubmatch(text, -1) {
			add(dir, m[1])
		}
		for _, m := range assetRef.FindAllStringSubmatch(text, -1) {
			if !strings.HasPrefix(m[1], ".") {
				add(".", m[1]) // added to the page: relative to it
			}
		}
	case ".css":
		for _, m := range cssRef.FindAllStringSubmatch(text, -1) {
			ref := m[1]
			if !strings.HasPrefix(ref, "/") && !strings.HasPrefix(ref, ".") {
				ref = "./" + ref // url() is relative to the sheet
			}
			add(dir, ref)
		}
	}
}
