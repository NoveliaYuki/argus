package v3

import (
	"slices"
	"time"

	"agentmonitor/internal/demoteam"
)

// The invented demo team: an Orchestrator and four coordinators with their
// tasks in every state; a task's title, coordinator, project and state are the
// team's one list (demoteam). Names, projects and numbers are made up. The ids of
// the running and dead jobs match the demo of the work feed (J-79 .. J-97).

const (
	cl = "claude"
	cx = "codex"
	lo = "local"
	sh = "shell"
)

var demoLanes = []laneSpec{
	{name: "Orchestrator", kind: "orchestrator", model: "opus", pending: 1, passes: 2},
	{name: "North", kind: "coordinator", model: "sonnet", projects: []string{"atlas-web", "docs-site"}},
	{name: "Harbor", kind: "coordinator", model: "sonnet", projects: []string{"ledger", "harbor-docs"}},
	{name: "Quill", kind: "coordinator", model: "gpt-large", projects: []string{"mobile-app", "quill-cli"}},
	{name: "Ember", kind: "coordinator", model: "sonnet", projects: []string{"infra-kit", "status-page"}},
}

// demoSpecs is the whole team's tasks, made anew on each call: the caller
// changes what a spec points at.
func demoSpecs() []taskSpec {
	return fromTeam(slices.Concat(demoMissions(), demoNorthSettled(), demoNorthOpen(), demoHarbor(), demoQuill(), demoEmber()))
}

// demoMissions are the Orchestrator's: split across coordinators.
func demoMissions() []taskSpec {
	return []taskSpec{
		{id: "T-70", mission: true,
			prio: "important", reason: "advances outcome: the 2.5 release is out before the quarter ends", effort: "large",
			owner:   "I want the 2.5 release notes out this week. Tell me only if something blocks it.",
			dm:      []dm{{"The 2.5 notes are published", false, ""}, {"The child task is done and verified", false, ""}, {"The release checklist has no open line", true, "docs/release/2.5-checklist.md: 14 of 14 lines ticked in the draft"}},
			checks:  []string{"asys task list --parent T-70 --json | jq '[.[] | select(.state != \"done\")] | length'"},
			plan:    []string{"Hand the notes to the docs coordinator", "Track the part and unblock it", "Close the release checklist when it is verified"},
			steps:   []stepSpec{ok("plan", cl, "opus", 380, "handed the notes to North"), ok("plan", cl, "opus", 190, "checked the notes against the checklist"), run("plan", cl, "sonnet", 140, 9, "tracking the notes task")},
			created: 90000, review: "R-21", badge: "NONE"},
		{id: "T-71", mission: true,
			prio: "routine", reason: "routine: hygiene", effort: "medium",
			owner:  "The handbooks are out of date. Go through all of them once.",
			dm:     []dm{{"Each project's handbook page was read and corrected", false, ""}, {"The changelog format is the same everywhere", false, ""}},
			checks: []string{"asys task list --parent T-71 --json"},
			plan:   []string{"One docs task per project", "Check the pages against the code"},
			steps:  []stepSpec{ok("plan", cl, "sonnet", 300, "three child tasks written")}, idle: 1800, created: 40000},
		{id: "T-72", mission: true,
			prio: "important", reason: "advances outcome: the old storage is switched off by the end of the month", effort: "large",
			owner:  "We pay for two stores. Move everything to the new one and tell me when the old one can go.",
			dm:     []dm{{"Every service reads and writes the new store", false, ""}, {"The old store is empty and a backup exists", false, ""}},
			checks: []string{"asys status --json | jq '.cadences'"},
			plan:   []string{"Image cache first (North)", "Alerts and metrics next (Ember)", "Switch the old store to read-only"},
			steps:  []stepSpec{ok("plan", cl, "opus", 500, "two parts, the image cache is the risky one")}, idle: 3600, created: 200000},
		{id: "T-73", mission: true,
			prio: "important", reason: "advances outcome: the team knows what to build next quarter", effort: "small",
			owner:  "Plan next quarter with me. I care about speed and fewer surprises.",
			dm:     []dm{{"One ordered list of three outcomes exists", false, ""}},
			checks: []string{"test -f plans/next-quarter.md"},
			plan:   []string{"List what the last quarter showed", "Ask which outcome comes first", "Write the plan"},
			steps:  []stepSpec{ok("research", cl, "sonnet", 260, "summarised last quarter's lessons from memory")}, idle: 2400, created: 5000},
		{id: "T-74", mission: true,
			prio: "routine", reason: "routine: hygiene", effort: "small",
			owner:   "Nobody uses v0 any more. Remove it.",
			dm:      []dm{{"No request to v0 in the last 30 days", true, "access log summary: 0 requests since the 2nd"}, {"The v0 routes and docs are removed", true, "commit 7b3a9e1 removes 3 routes and 2 pages"}},
			checks:  []string{"grep -rn '/v0/' src | wc -l"},
			plan:    []string{"Check the logs", "Remove routes and docs"},
			steps:   []stepSpec{ok("research", cl, "sonnet", 150, "no v0 traffic"), ok("build", cl, "sonnet", 410, "removed routes and docs"), ok("review", cx, "gpt-large", 200, "approved")},
			created: 60000, badge: "VERIFIED", review: "R-14", noReview: "",
			lessons: []string{"Check the access log before removing a route; one partner still called v0 once a month in the spring."}},
	}
}

// demoNorthSettled is North's work that is done, parked or cancelled.
func demoNorthSettled() []taskSpec {
	return []taskSpec{
		{id: "T-39",
			prio: "routine", reason: "routine: hygiene", effort: "small",
			owner:  "Write down how retries work, in plain words, for the new people.",
			dm:     []dm{{"A handbook page explains the retry rules", true, "docs/handbook/retries.md, 64 lines"}, {"Every command in the page was run", true, "docs job log: all 6 commands ran"}},
			checks: []string{"test -f docs/handbook/retries.md"}, plan: []string{"Read the code", "Write the page", "Run its commands"},
			steps:   []stepSpec{ok("research", cl, "sonnet", 180, "read the retry code"), ok("docs", cl, "sonnet", 520, "wrote the page")},
			created: 70000, noReview: "documentation only", delivered: "The retry page: docs/handbook/retries.md", lessons: []string{"Pages with commands are only done when the commands were run."}},
		{id: "T-40",
			prio: "important", reason: "advances outcome: the nightly build finishes before 6 am", effort: "medium",
			owner:  "The index build takes forty minutes. It should be ten.",
			dm:     []dm{{"The index build takes at most 10 minutes on the CI machine", true, "CI run 8841: 8m 12s"}, {"Search results are unchanged", true, "golden test: 120 queries, 0 differences"}, {"The build is documented", true, "docs/search.md updated"}},
			checks: []string{"make bench-index", "make test"}, plan: []string{"Profile the build", "Parallelise the slow stage", "Compare results with the golden set"},
			steps:   []stepSpec{ok("research", cl, "opus", 600, "the tokenizer stage takes 70 percent").R("reports/index-build-profile.md"), ok("build", cl, "sonnet", 2100, "four workers for the tokenizer"), ok("test", sh, "", 420, "golden test passed"), ok("review", cx, "gpt-large", 640, "approved with one note"), ok("docs", cl, "sonnet", 200, "updated docs/search.md").R("reports/index-build-result.md")},
			created: 190000, badge: "VERIFIED", review: "R-12", lessons: []string{"Profile first: the stage we wanted to optimise was 6 percent of the time."}},
		{id: "T-41",
			prio: "important", reason: "advances outcome: checkout accepts cards before the spring sale", effort: "large",
			owner:  "We need payments in the checkout. Pick whatever is cheapest and least annoying.",
			needs:  &needsSpec{question: "Which payment provider should the new checkout use?", options: []string{"Provider A", "Provider B", "Postpone until the pricing review"}, recommendation: "Provider A", reason: "unspecified", about: "the owner did not say which fees or countries matter", ago: int(demoteam.AskedBefore / time.Second)},
			dm:     []dm{{"A provider is chosen and the choice is recorded", false, ""}, {"Test payments succeed in the sandbox", false, ""}},
			checks: []string{"make test-payments"}, plan: []string{"Compare fees and the review of each provider", "Ask which one", "Build the integration"},
			steps: []stepSpec{ok("research", cl, "opus", 900, "three providers compared; A and B fit"), ok("research", lo, "local-27b", 420, "checked the sandbox terms of A and B")},
			idle:  5400, created: 20000},
		{id: "T-44", parent: "T-70",
			prio: "important", reason: "advances outcome: the 2.5 release is out before the quarter ends", effort: "small",
			owner:  "Publish the notes for 2.4 once the release is really out.",
			wait:   &waitSpec{kind: "third-party", detail: "waiting for the CI run of pull request 212", wake: "gh-pr:example/atlas-web#212:checks", watch: "gh-pr:example/atlas-web#212:checks", ago: 3600},
			dm:     []dm{{"The notes are published on the docs site", false, ""}, {"The notes list every user-facing change", true, "diff against the changelog: 18 of 18 entries"}},
			checks: []string{"make docs-build"}, plan: []string{"Draft from the changelog", "Wait for the release pipeline", "Publish"},
			steps: []stepSpec{ok("docs", cl, "sonnet", 480, "drafted from the changelog"), ok("review", cx, "gpt-large", 150, "approved")},
			idle:  3600, created: 30000, badge: "PROVISIONAL", review: "R-15", reviewFam: "openai"},
		{id: "T-45",
			prio: "routine", reason: "routine: hygiene", effort: "large", cancelWhy: "the owner dropped the idea; the current backend is fast enough after T-40",
			owner:  "Maybe try another search backend, just to see.",
			dm:     []dm{{"A second backend answers the 120 golden queries", false, ""}},
			checks: []string{"make test-search"}, plan: []string{"Spike the second backend"},
			steps: []stepSpec{ok("research", cl, "sonnet", 300, "two candidates"), died("build", cl, "sonnet", 2600, "indexing the corpus", "token cap reached (1,000,000)", "token_cap")},
			idle:  14000, created: 100000},
	}
}

// demoNorthOpen is North's work in hand and still planned.
func demoNorthOpen() []taskSpec {
	return []taskSpec{
		{id: "T-49", stalled: true,
			stalledWhy: "no live worker for 45 min; the last worker J-80 died: exit 1: out of disk space",
			prio:       "important", reason: "advances outcome: the old storage is switched off by the end of the month", effort: "large",
			owner:  "Move the image cache over. Do not lose images.",
			dm:     []dm{{"Every cached image is readable from the new store", false, ""}, {"The cache job uses the new store", false, ""}},
			checks: []string{"make cache-verify"}, plan: []string{"Copy in batches", "Verify checksums", "Switch the job"},
			steps: []stepSpec{ok("research", cl, "sonnet", 240, "1.2 TB, 41 million files"), ok("build", cl, "sonnet", 1500, "copy tool with checksums"), died("deploy", cl, "sonnet", 900, "copying the cache to the new store", "exit 1: out of disk space", "env").J("J-80")},
			idle:  2700, created: 150000},
		{id: "T-52", parent: "",
			prio: "important", reason: "advances outcome: exports stop failing on busy mornings", effort: "medium",
			owner:  "The export fails when the server is busy. It should try again later on its own.",
			dm:     []dm{{"A failed export is retried with growing delays", true, "TestRetryBackoff passes (0.42 s)"}, {"The delay has a ceiling of five minutes", true, "config max_delay=300 checked in TestCeiling"}, {"The settings page shows the retry count", false, ""}, {"The behaviour is described in the handbook", false, ""}},
			checks: []string{"make test", "make lint", "go test ./export/... -run Retry -count=20"},
			plan:   []string{"Find where exports fail", "Add back-off with a ceiling", "Show the count on the settings page", "Document it (see [the retry page](https://example.com/handbook/retries))"},
			steps: []stepSpec{ok("research", cl, "opus", 420, "the export client has no retry"),
				died("build", cl, "sonnet", 700, "installing the test dependencies", "killed by signal 9", "killed").J("J-79"),
				ok("build", cl, "sonnet", 1380, "back-off with ceiling, tests green"), ok("test", sh, "", 300, "make test passed"),
				ok("review", cx, "gpt-large", 540, "approved, one question about the ceiling"), ok("fix", cl, "sonnet", 260, "answered the ceiling question with a test"),
				ok("test", sh, "", 280, "make test passed"), ok("review", cx, "gpt-large", 420, "approved"), ok("docs", cl, "sonnet", 190, "handbook page drafted").P(),
				run("build", cl, "sonnet", 1200, 35, "retry tests pass locally, wiring the settings page").J("J-88"),
				run("review", cx, "gpt-large", 200, 9, "reading the diff of the retry change").J("J-170").P()},
			created: 40000, badge: "STALE", review: "R-6", reviewFam: "openai", builderFam: "anthropic",
			lessons: []string{"Retries need a ceiling."}},
		{id: "T-53",
			prio: "routine", reason: "routine: hygiene", effort: "medium",
			owner:  "The API names are inconsistent. Make them consistent, but do not break the old clients.",
			dm:     []dm{{"The new prefix works and the old one redirects", false, ""}},
			checks: []string{"make test-api"}, plan: []string{"List the inconsistent names", "Ask about the one breaking rename", "Rename with a redirect"},
			steps: []stepSpec{ok("research", cl, "sonnet", 330, "7 names differ; /v1/items is the only public one")},
			idle:  240, created: 9000},
		{id: "T-55", codeRed: true,
			prio: "urgent", reason: "urgent trigger: the release pipeline is blocked by a flaky test", effort: "medium",
			owner:  "The login test blocks every release now. Fix it today.",
			dm:     []dm{{"The login test passes 100 runs in a row", false, ""}, {"The cause is written down", false, ""}},
			checks: []string{"go test ./login/... -run TestLogin -count=100"},
			plan:   []string{"Reproduce the failure", "Find what the tests share", "Fix the race"},
			steps: []stepSpec{ok("research", lo, "local-27b", 240, "fails when two tests share the session store"), ok("test", sh, "", 180, "reproduced 19 of 100").P(),
				run("fix", cx, "gpt-large", 600, 12, "reproduced the race with a 40 ms delay").J("J-91"), run("research", lo, "local-27b", 300, 80, "listing every test that shares the session store").J("J-93").P(),
				run("test", sh, "", 90, 4, "running the login test twenty times").J("J-171").P()},
			created: 1800},
		{id: "T-62", after: []string{"T-55"},
			prio: "routine", reason: "routine: hygiene", effort: "medium",
			owner:  "The docs site hurts my eyes at night.",
			dm:     []dm{{"The docs site follows the system theme", false, ""}, {"Contrast of every colour pair is at least 4.5", false, ""}},
			checks: []string{"make docs-contrast"}, plan: []string{"Define the colour tokens", "Switch by system setting"}, created: 12000},
		{id: "T-63",
			prio: "routine", reason: "routine: hygiene", effort: "small",
			owner:  "Every changelog looks different. Make them match.",
			dm:     []dm{{"All changelogs use the same headings", false, ""}},
			checks: []string{"make changelog-lint"}, plan: []string{"Pick the format", "Convert the files"},
			steps: []stepSpec{queued("build", cx, "gpt-large", "waiting for a free slot").J("J-97")}, created: 3000},
	}
}

// demoHarbor is the ledger coordinator's work.
func demoHarbor() []taskSpec {
	return []taskSpec{
		{id: "T-38",
			prio: "urgent", reason: "urgent trigger: balances were off by a cent for some customers", effort: "small",
			owner:  "Some balances are off by one cent. Find out why and fix it.",
			dm:     []dm{{"Part payments add up to the invoice total", true, "TestSplit: 5000 random invoices, 0 differences"}, {"The cause is explained in the commit", true, "commit 9f8e7d6 body"}},
			checks: []string{"go test ./money/... -count=1"}, plan: []string{"Reproduce", "Use integer cents"},
			steps:   []stepSpec{ok("research", cl, "sonnet", 200, "float rounding in the split"), ok("build", cl, "sonnet", 640, "integer cents"), ok("review", cx, "gpt-large", 300, "approved")},
			created: 40000, badge: "PARTIAL", review: "R-11",
			note:    "the reviewer did not see 2 commits between main and the base b83f51c6d20e; ask for a review from the merge base: --base 4c1d9e0a7b52f3a86c2e5d19b7046fa8c31e9d20",
			lessons: []string{"Money is integer cents everywhere; floats only for display."}},
		{id: "T-46",
			prio: "important", reason: "advances outcome: the owner has the quarter's numbers on the 2nd", effort: "medium",
			owner:  "I need the quarterly figures on the second of the month.",
			wait:   &waitSpec{kind: "quota", detail: "the model quota is used up until the next reset", wakeIn: 7200, ago: 1500},
			dm:     []dm{{"A figures report exists for every account", false, ""}, {"The totals match the ledger", false, ""}},
			checks: []string{"make report-check"}, plan: []string{"Collect the data", "Build the report", "Compare the totals"},
			steps: []stepSpec{ok("research", cl, "sonnet", 360, "data sources listed"), died("build", cl, "sonnet", 1900, "building the account tables", "no heartbeat for 20 minutes", "timeout")},
			idle:  1500, created: 50000},
		{id: "T-47",
			prio: "routine", reason: "routine: hygiene", effort: "small",
			owner:  "Get rid of the old CSV export if nobody needs it.",
			dm:     []dm{{"The old export is removed or kept on purpose", false, ""}},
			checks: []string{"grep -rn invoice_export src"}, plan: []string{"Find who uses it", "Ask the owner", "Remove it"},
			steps: []stepSpec{ok("research", cl, "sonnet", 270, "two partners still fetch it weekly")}, idle: 900, created: 7000},
		{id: "T-48",
			prio: "routine", reason: "routine: hygiene", effort: "small",
			owner:  "Once a month, prove that a backup restores.",
			wait:   &waitSpec{kind: "date", detail: "the restore drill runs on the first Monday", wakeIn: 172800, ago: 20000},
			dm:     []dm{{"A backup was restored to a scratch machine", false, ""}},
			checks: []string{"make restore-drill"}, plan: []string{"Wait for the date", "Restore", "Compare"},
			steps: []stepSpec{ok("docs", cl, "sonnet", 140, "drill steps written down")}, idle: 20000, created: 90000},
		{id: "T-56",
			prio: "routine", reason: "routine: hygiene", effort: "large",
			owner:  "The bank changed its statement format. Read the new one.",
			dm:     []dm{{"New and old statements import to the same rows", true, "fixture: 3 statements, 61 rows, 0 differences"}, {"Unknown columns are reported, not dropped", false, ""}, {"The import is documented", false, ""}, {"A sample file is in the test data", false, ""}, {"Errors name the line", false, ""}},
			checks: []string{"go test ./bank/... -run Import"}, plan: []string{"Read the format", "Parse both", "Report unknown columns"},
			steps: []stepSpec{ok("research", cl, "sonnet", 300, "format notes written"), ok("build", cx, "gpt-large", 1500, "parser handles the new format"), failed("build", cx, "gpt-large", 800, "parser handles the old format", "agent exited without a result", "model").J("J-85"),
				ok("review", cl, "sonnet", 480, "fix needed: unknown columns are dropped")},
			idle: 9000, created: 80000, badge: "FIX_NEEDED", review: "R-5", verdict: "FIX_NEEDED", reviewFam: "anthropic", builderFam: "openai"},
		{id: "T-57",
			prio: "important", reason: "advances outcome: the 2.5 release is out before the quarter ends", effort: "medium",
			owner:  "The monthly balance report has to match the books.",
			dm:     []dm{{"The report matches the ledger to the cent", true, "reconcile: 14,022 lines, 0 differences"}, {"Every difference found is explained", true, "none found; the check ran on 3 months"}, {"A summary for the owner is written", false, ""}},
			checks: []string{"make reconcile"}, plan: []string{"Run the reconcile", "Explain differences", "Write the summary"},
			steps: []stepSpec{ok("research", cl, "sonnet", 200, "plan for the reconcile"), died("build", cl, "sonnet", 90, "git push to the shared branch", "hook denied `git push`", "tool_denied"), ok("build", cl, "sonnet", 820, "reconcile code written"), ok("test", sh, "", 160, "reconcile passed"),
				ok("review", cx, "gpt-large", 410, "approved"), run("build", cl, "sonnet", 500, 20, "writing the summary for the owner").J("J-90"),
				run("research", lo, "local-27b", 260, 30, "reading the bank's export notes").J("J-172").P(),
				run("test", sh, "", 80, 6, "running the report checks").J("J-173").P(),
				run("docs", cl, "sonnet", 120, 11, "drafting the note for the owner").J("J-174").P()},
			created: 20000, badge: "VERIFIED", review: "R-7"},
		{id: "T-64", after: []string{"T-56", "T-57"},
			prio: "routine", reason: "routine: hygiene", effort: "medium",
			owner:  "Each line needs a tax category.",
			dm:     []dm{{"Every line shows its tax category", false, ""}},
			checks: []string{"make test"}, plan: []string{"Add the column", "Fill it from the rules"}, created: 6000},
	}
}

// demoQuill is the mobile app coordinator's work.
func demoQuill() []taskSpec {
	return []taskSpec{
		{id: "T-37",
			prio: "urgent", reason: "urgent trigger: the app crashes on first start", effort: "small",
			owner:  "The app crashes if you have no reading list yet.",
			dm:     []dm{{"The app opens with an empty list", true, "TestEmptyList passes"}},
			checks: []string{"make test"}, plan: []string{"Reproduce", "Guard the empty case"},
			steps:   []stepSpec{ok("build", cl, "sonnet", 420, "guarded the empty case, added a test")},
			created: 8000, noReview: "one-line fix, covered by the new test"},
		{id: "T-59",
			prio: "important", reason: "advances outcome: the 2.5 release is out before the quarter ends", effort: "large",
			owner:  "I read on trains. The list must work without a connection.",
			dm:     []dm{{"The list opens and scrolls offline", true, "e2e offline test: 3 of 3"}, {"New items sync when the connection returns", false, ""}, {"Conflicts keep the newer edit", false, ""}},
			checks: []string{"make test", "make e2e-offline"}, plan: []string{"Store the list locally", "Sync on reconnect", "Resolve conflicts"},
			steps: []stepSpec{ok("research", cl, "opus", 500, "local database fits"), run("build", cl, "sonnet", 2000, 61, "storing the list in the local database").J("J-94"), run("test", sh, "", 100, 5, "running the unit tests").J("J-95").P(), ok("docs", cl, "sonnet", 130, "sync notes drafted").P(),
				run("review", cx, "gpt-large", 150, 7, "reviewing the offline cache").J("J-175").P()},
			created: 30000, badge: "PROVISIONAL", review: "R-8", reviewFam: "anthropic", builderFam: "anthropic"},
		{id: "T-65", after: []string{"T-59"},
			prio: "routine", reason: "routine: hygiene", effort: "medium",
			owner:  "I want to send a list to a friend with a link.",
			dm:     []dm{{"A link opens the list read-only", false, ""}},
			checks: []string{"make test"}, plan: []string{"Define the link", "Render read-only"}, created: 15000},
		{id: "T-66",
			prio: "routine", reason: "routine: hygiene", effort: "small",
			owner:  "New icon from the design folder.",
			dm:     []dm{{"The new icon is in every size", false, ""}},
			checks: []string{"make icons-check"}, plan: []string{"Export the sizes"},
			steps: []stepSpec{queued("build", cl, "sonnet", "waiting for a free slot").J("J-96")}, created: 2000},
		{id: "T-67",
			prio: "routine", reason: "routine: hygiene", effort: "small",
			owner:  "Scripts need machine-readable output from quill.",
			dm:     []dm{{"quill list --json prints valid JSON", false, ""}},
			checks: []string{"go test ./cmd/..."}, plan: []string{"Add the flag"},
			steps: []stepSpec{run("build", cl, "sonnet", 140, 8, "wrote the flag, adding the test")}, created: 400},
	}
}

// demoEmber is the infrastructure coordinator's work.
func demoEmber() []taskSpec {
	return []taskSpec{
		{id: "T-80",
			prio: "important", reason: "advances outcome: the 2.5 release is out before the quarter ends", effort: "medium",
			owner:  "The status page must show the three regions.",
			dm:     []dm{{"The page shows the three regions", true, "screenshot status/regions.png attached to the job"}, {"A failing check turns its region red within a minute", false, ""}},
			checks: []string{"make status-check"}, plan: []string{"Deploy the page to three regions", "Check the red path"},
			steps: []stepSpec{ok("research", cl, "sonnet", 200, "runbook found"), ok("deploy", cl, "sonnet", 360, "region eu deployed"), ok("deploy", cl, "sonnet", 340, "region us deployed").P(), run("deploy", cl, "sonnet", 300, 14, "region asia: waiting for the health check").P(),
				run("test", sh, "", 120, 3, "probing the status page endpoints").J("J-177").P()},
			created: 7000},
		{id: "T-81",
			prio: "important", reason: "advances outcome: the old storage is switched off by the end of the month", effort: "medium",
			owner:  "Alerts and their history must move over without gaps.",
			dm:     []dm{{"Alert history is readable from the new store", false, ""}, {"No alert was lost during the move", false, ""}},
			checks: []string{"make alerts-verify"}, plan: []string{"Export history", "Import to the new store", "Compare counts"},
			steps: []stepSpec{ok("research", cl, "sonnet", 190, "history is 3 GB"), died("build", cl, "sonnet", 640, "importing the history", "out of memory: the importer loaded the whole history", "oom"), run("build", cl, "sonnet", 420, 17, "importing in batches of 10,000").J(""),
				run("review", cx, "gpt-large", 220, 10, "reviewing the alert rule move").J("J-178").P()},
			created: 12000},
		{id: "T-82", after: []string{"T-49"},
			prio: "important", reason: "advances outcome: no certificate expires unnoticed", effort: "medium",
			owner:  "The certificates expire next month. Rotate them, after the storage move so nothing breaks twice.",
			dm:     []dm{{"Every certificate is valid for at least 80 days", false, ""}},
			checks: []string{"make certs-check"}, plan: []string{"List the certificates", "Rotate one by one"}, created: 25000},
		{id: "T-83",
			prio: "routine", reason: "routine: hygiene", effort: "small",
			owner:  "The build server is full of old artefacts.",
			dm:     []dm{{"Artefacts older than 60 days are removed", true, "du: 412 GB to 96 GB"}, {"A rule keeps them from piling up again", true, "cron entry added, listed in docs/ops.md"}},
			checks: []string{"df -h /srv/build"}, plan: []string{"Delete by age", "Add the rule"},
			steps:   []stepSpec{died("build", cl, "sonnet", 120, "reading the build store", "panic: nil pointer in the cleanup script", "crash"), ok("build", cl, "sonnet", 260, "pruned and scheduled"), ok("review", cx, "gpt-large", 180, "approved")},
			created: 120000, badge: "UNCHECKED", review: "R-9",
			note:    "the code was not re-checked: git did not answer within 10 seconds",
			lessons: []string{"Dry-run a delete script before the real run."}},
		{id: "T-84",
			prio: "routine", reason: "routine: hygiene", effort: "small",
			owner:  "Every Monday, send a test alert and see it arrive.",
			wait:   &waitSpec{kind: "date", detail: "the weekly check runs on Monday morning", wakeIn: 108000, ago: 40000},
			dm:     []dm{{"The test alert arrived within one minute", false, ""}},
			checks: []string{"make alert-ping"}, plan: []string{"Send", "Wait for the notification"},
			steps: []stepSpec{ok("test", sh, "", 95, "alert arrived in 12 s")}, idle: 40000, created: 300000},
		{id: "T-99",
			prio: "routine", reason: "routine: hygiene", effort: "small",
			owner:   "This is a test task of the demo. Its text holds markup that a page must never run: <script>alert('owner-words')</script> and [a link](javascript:alert(1)).",
			dm:      []dm{{"The page shows this task as plain text and links only", false, ""}, {"Nothing in `this` task runs <img src=x onerror=alert(2)>", false, ""}},
			checks:  []string{"echo '<script>alert(3)</script>'", "echo '[x](javascript:alert(4))'"},
			plan:    []string{"Look at the text: <script>alert('plan')</script>", "Click [this](javascript:alert('plan-link')) and nothing happens", "<img src=x onerror=alert('plan-img')>", "A safe link: [the handbook](https://example.com/handbook) and [a task](#/agents/task/T-52)"},
			created: 600},
	}
}
