// Package openfiles judges what lsof lists for the processes of a test run of
// the app (app/drive, command files).
package openfiles

import (
	"fmt"
	"strconv"
	"strings"
)

// Run is where a test run may and may not have files open.
type Run struct {
	Home   string // the run's home
	Folder string // the run's folder
	Bundle string // the app that runs
	Person string // the home of who runs it
}

// Report is what was open when lsof looked. A file written and closed before
// is not in it.
type Report struct {
	Open     int      // paths
	InHome   []string // those in the run's home, from the run's folder
	Problems []string // why the run does not pass
}

func under(path, dir string) bool {
	return path == dir || strings.HasPrefix(path, strings.TrimSuffix(dir, "/")+"/")
}

// Check reads the output of lsof -F n. web is the web view's content process
// (0 or less when it is not known). It passes only when that process was
// looked at, something is open in the run's home and nothing is open under
// the person's home but the run's folder and the app. A run's folder that is
// or holds the person's home would let every file of it pass, so it does not.
func Check(listing string, web int, r Run) Report {
	var out Report
	var pid string
	seenWeb := false
	for line := range strings.SplitSeq(listing, "\n") {
		if p, ok := strings.CutPrefix(line, "p"); ok {
			pid = p
			continue
		}
		path, ok := strings.CutPrefix(line, "n/")
		if !ok {
			continue
		}
		path = "/" + path
		out.Open++
		seenWeb = seenWeb || pid == strconv.Itoa(web)
		switch {
		case under(path, r.Home):
			out.InHome = append(out.InHome, strings.TrimPrefix(path, r.Folder))
		case under(path, r.Person) && !under(path, r.Folder) && !under(path, r.Bundle):
			out.Problems = append(out.Problems, "open outside the run: "+path)
		}
	}
	if under(r.Person, r.Folder) {
		out.Problems = append(out.Problems, "the run's folder is or holds the person's home: "+r.Folder)
	}
	switch {
	case web <= 0:
		out.Problems = append(out.Problems, "the web view's content process is not known")
	case !seenWeb:
		out.Problems = append(out.Problems, fmt.Sprintf("lsof listed nothing of the web view's content process %d", web))
	}
	if len(out.InHome) == 0 {
		out.Problems = append(out.Problems, "nothing is open in the run's home: was it used?")
	}
	return out
}
