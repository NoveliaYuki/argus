package config

import (
	"fmt"
	"strings"
	"testing"
)

func TestPRDraftRepos(t *testing.T) {
	const bots = `"bots":[{"id":"a","name":"A"}]`
	c := mustParse(t, `{"version":1,"prDrafts":{"dir":"~/drafts","repos":{"example/sample":"~/code/sample","example/tools":"/srv/tools"}},`+bots+`}`)
	if c.PRDrafts.Repos["example/sample"] != "~/code/sample" || len(c.PRDrafts.Repos) != 2 {
		t.Errorf("repos not read: %+v", c.PRDrafts.Repos)
	}
	expectProblem(t, `{"version":1,"prDrafts":{"repos":{"example/sample":"code/sample"}},`+bots+`}`, "prDrafts.repos.example/sample", "full path")
	expectProblem(t, `{"version":1,"prDrafts":{"repos":{"example/sample":""}},`+bots+`}`, "prDrafts.repos.example/sample", "is empty")
	expectProblem(t, `{"version":1,"prDrafts":{"repos":{"no-slash":"/x"}},`+bots+`}`, "prDrafts.repos", `"owner/name"`)
	expectProblem(t, `{"version":1,"prDrafts":{"repos":{"a/b/c":"/x"}},`+bots+`}`, "prDrafts.repos", `"owner/name"`)
	var many []string
	for i := 0; i <= MaxRepos; i++ {
		many = append(many, fmt.Sprintf(`"o/r%d":"/x"`, i))
	}
	expectProblem(t, `{"version":1,"prDrafts":{"repos":{`+strings.Join(many, ",")+`}},`+bots+`}`, "prDrafts.repos", "at most")

	// A change of the clones needs a restart (and is noticed at all).
	running := mustParse(t, `{"version":1,"prDrafts":{"repos":{"example/sample":"/a"}},`+bots+`}`)
	reloaded := mustParse(t, `{"version":1,"prDrafts":{"repos":{"example/sample":"/b"}},`+bots+`}`)
	if _, restart := Merge(running, reloaded); !strings.Contains(strings.Join(restart, ","), "prDrafts") {
		t.Errorf("a changed clone is not reported for a restart: %v", restart)
	}
}

func TestPRDraftAuthorAndPartRepos(t *testing.T) {
	const bots = `"bots":[{"id":"t","name":"T"},{"id":"a","name":"A","parent":"t","project":"p","part":"web"}]`
	c := mustParse(t, `{"version":1,"prDrafts":{"author":"example-owner"},"projects":[{"key":"p","prPreviews":true,"parts":[{"key":"web","repos":["acme/web"]}]}],`+bots+`}`)
	if c.PRDrafts.Author != "example-owner" {
		t.Errorf("author = %q", c.PRDrafts.Author)
	}
	got := c.EffectiveTeams()
	if len(got) != 1 || !got[0].PRPreviews || len(got[0].Repos) != 1 || got[0].Repos[0] != "acme/web" {
		t.Errorf("teams = %+v", got)
	}
	expectProblem(t, `{"version":1,"prDrafts":{"author":"not a login"},"bots":[{"id":"a","name":"A"}]}`, "prDrafts.author", "GitHub login")
	expectProblem(t, `{"version":1,"projects":[{"key":"p","parts":[{"key":"web","repos":["bad"]}]}],`+bots+`}`, `projects[0] ("p").parts[0] ("web").repos[0]`, "owner/name")
}

func TestPRDraftStaleFetchHours(t *testing.T) {
	const bots = `"bots":[{"id":"a","name":"A"}]`
	if got := mustParse(t, `{"version":1,`+bots+`}`).StaleFetchHours(); got != 24 {
		t.Errorf("default = %d", got)
	}
	if got := mustParse(t, `{"version":1,"prDrafts":{"staleFetchHours":6},`+bots+`}`).StaleFetchHours(); got != 6 {
		t.Errorf("set = %d", got)
	}
	expectProblem(t, `{"version":1,"prDrafts":{"staleFetchHours":-3},`+bots+`}`, "prDrafts.staleFetchHours", "from 1 to 8760")
	expectProblem(t, `{"version":1,"prDrafts":{"staleFetchHours":"x"},`+bots+`}`, "prDrafts.staleFetchHours", "whole number")
}
