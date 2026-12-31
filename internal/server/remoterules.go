package server

// remoteRules says, for every route of the server, whether a request that
// came in on the remote listener may use it. The same list, with the
// reasons, is in docs/REMOTE.md. A test fails when a route in the source is
// missing here or in that document. A route that is missing at run time is
// refused, so a new route is closed to remote requests until it is listed.
//
// true: read-only data, or the one write the remote side is for (the answer
// to a task question). false: it changes something, runs a command, checks
// a port, reads a log file, hands over report files or is for developers.
var remoteRules = map[string]bool{
	// The page itself and its data (reads).
	"GET /":                      true, // the web files, except remoteDeniedFiles
	"GET /api/":                  true, // the 404 for an unknown API path
	"GET /api/snapshot":          true,
	"GET /api/stream":            true,  // entities=1 is refused, see handleStream
	"GET /api/state":             false, // entity records, for the owner's own programs
	"GET /api/health":            true,
	"GET /api/session":           true, // the token the answer needs; it opens nothing else here
	"GET /api/activity/older":    true,
	"GET /api/avatar/author.png": true,
	"GET /frames/mermaid.html":   true,
	"GET /theme/bundle.json":     true,
	"GET /theme/theme.css":       true,
	"GET /theme/pics/{name...}":  true,
	"GET /theme/":                true,

	"GET /api/dev/version": false, // the web folder's version, development mode only

	"GET /api/board/card":     true,
	"POST /api/board/action":  false, // moves cards, runs the board tool
	"GET /api/suites/log":     false, // reads a log file
	"POST /api/suites/action": false,
	"POST /api/suites/mode":   false,

	"GET /api/work":         true,
	"POST /api/work/answer": true, // the one write remote requests may make
	"GET /api/v3/pipeline":  true,
	"GET /api/v3/task/{id}": true, // task documents
	"GET /api/v3/job/{id}":  true,
	// The Markdown reports that a job or a task names: whole files, of any
	// project, also a confidential one, which the server cannot tell apart.
	"GET /api/v3/document/{id}":  false,
	"GET /api/v3/documents/{id}": false,
	"GET /api/v3/usage":          true,
	"GET /api/v3/system":         true,
	"GET /api/v3/expenses":       true,
	// The reports: past weeks, failures and the daily check, read only.
	"GET /api/v3/reports/weeks":        true,
	"GET /api/v3/reports/weeks/{week}": true,
	"GET /api/v3/reports/failures":     true,
	"GET /api/v3/reports/checks":       true,
	"GET /api/v3/memory/graph":         true,
	"GET /api/v3/memory/note/{id}":     true,
	"GET /api/v3/memory/search":        true,

	"POST /api/refresh": false, // runs every source's commands

	"GET /updates/{name...}": false, // the app's releases, for the app on this computer

	"GET /api/prdrafts":                         true,
	"GET /api/prdrafts/draft/{id}":              true,
	"GET /api/prdrafts/stream":                  true,
	"GET /api/prdrafts/draft/{id}/refs":         true,
	"GET /api/prdrafts/draft/{id}/compare":      true,
	"GET /api/prdrafts/draft/{id}/commit/{sha}": true,
	"GET /api/prdrafts/draft/{id}/source":       true,
	"GET /api/prdrafts/repos":                   true,
	"GET /api/prdrafts/repo/refs":               true,
	"GET /api/prdrafts/repo/compare":            true,
	"GET /api/prdrafts/repo/commit/{sha}":       true,
	"GET /api/prdrafts/repo/source":             true,
	"POST /api/prdrafts/refresh":                false, // fetches the clones

	"GET /api/containers":              true,
	"GET /api/containers/stream":       true,
	"GET /api/containers/{id}/logs":    false, // reads container logs
	"GET /api/containers/{id}/log.txt": false, // reads container logs
	"POST /api/containers/refresh":     false,
	"POST /api/containers/{id}/{verb}": false, // start, stop, restart...
	// Stacks (add from repository).
	"GET /api/stacks":                  true,  // is the feature on, and the list (no folder path)
	"GET /api/stacks/ports":            false, // checks ports
	"GET /api/stacks/{name}/detect":    false, // checks ports, reads the clone
	"GET /api/stacks/ops/{op}/stream":  false, // the output of an operation
	"POST /api/stacks/add":             false,
	"POST /api/stacks/ops/{op}/cancel": false,
	"POST /api/stacks/{name}/{verb}":   false,
}

// remoteDeniedFiles are the web files "GET /" does not serve to a remote
// request (path prefixes without the leading slash): the hidden catalogue
// of designs and the development reload script.
var remoteDeniedFiles = []string{"slimes/catalogue/", "dev/"}
