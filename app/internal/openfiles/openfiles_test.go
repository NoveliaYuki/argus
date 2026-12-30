package openfiles

import (
	"slices"
	"strings"
	"testing"
)

func TestCheck(t *testing.T) {
	run := Run{
		Home:   "/u/someone/p/run/home",
		Folder: "/u/someone/p/run",
		Bundle: "/u/someone/p/App.app",
		Person: "/u/someone",
	}
	good := []string{
		"p10", "fcwd", "n/u/someone/p/run", "ftxt", "n/u/someone/p/App.app/Contents/MacOS/app", "n/usr/lib/dyld",
		"p20", "ftxt", "n/System/Library/x", "f3", "n/u/someone/p/run/home/Library/cache", "n->0x1", "n*:80",
	}
	check := func(web int, lines ...string) Report {
		return Check(strings.Join(lines, "\n"), web, run)
	}
	r := check(20, good...)
	if r.Open != 5 || len(r.Problems) != 0 || !slices.Equal(r.InHome, []string{"/home/Library/cache"}) {
		t.Errorf("a clean run: %+v", r)
	}
	for name, c := range map[string]struct {
		web   int
		lines []string
		want  string
	}{
		"no content process":     {0, good, "is not known"},
		"a failed lookup":        {-1, good, "is not known"},
		"not listed":             {30, good, "listed nothing of the web view"},
		"listed without a path":  {30, append(slices.Clone(good), "p30"), "listed nothing of the web view"},
		"nothing at all":         {20, nil, "listed nothing of the web view"},
		"the home unused":        {10, good[:6], "nothing is open in the run's home"},
		"a file of the person's": {20, append(slices.Clone(good), "n/u/someone/Library/x"), "outside the run: /u/someone/Library/x"},
		"a name beside the run's": {20, append(slices.Clone(good), "n/u/someone/p/runner"),
			"outside the run: /u/someone/p/runner"},
	} {
		if got := strings.Join(check(c.web, c.lines...).Problems, "; "); !strings.Contains(got, c.want) {
			t.Errorf("%s: %q", name, got)
		}
	}
	// The run's home sits in the person's home or above it: nothing of the
	// person's would be outside the run's folder.
	for _, folder := range []string{"/u/someone", "/u", "/"} {
		wide := run
		wide.Home, wide.Folder = strings.TrimSuffix(folder, "/")+"/run", folder
		lines := []string{"p20", "n" + wide.Home + "/cache", "n/u/someone/Library/x"}
		got := strings.Join(Check(strings.Join(lines, "\n"), 20, wide).Problems, "; ")
		if !strings.Contains(got, "is or holds the person's home") {
			t.Errorf("a run's folder of %s: %q", folder, got)
		}
	}
}
