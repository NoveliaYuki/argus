package prdrafts

// What is refused of the inputs that the other tests only meet in passing:
// the text git prints and the parameters of a request.

import (
	"context"
	"net/http"
	"net/http/httptest"
	"runtime"
	"strings"
	"testing"
)

// gitSays is a clone whose git prints the given things.
func gitSays(t *testing.T, say map[string]string) clone {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("the stand-in for git is a shell script")
	}
	return clone{dir: standInGit(t, say)}
}

func TestGitOutputThatIsNoIDIsRefused(t *testing.T) {
	ctx, id := context.Background(), strings.Repeat("a", 40)
	for name, said := range map[string]string{"malformed": "not a commit\n", "hostile": "--output=/tmp/x\n", "two": id + "\n" + id} {
		c := gitSays(t, map[string]string{"rev/main": said, "base/" + id + "." + id: said, "rev-list": said})
		if got, found, err := c.resolve(ctx, "main"); err == nil || found || got != "" {
			t.Errorf("%s: rev-parse gave %q", name, got)
		}
		if got, err := c.mergeBase(ctx, id, id); err == nil || got != "" {
			t.Errorf("%s: merge-base gave %q", name, got)
		}
		if _, total, err := c.commits(ctx, id, id); err == nil || total != 0 {
			t.Errorf("%s: rev-list counted %d", name, total)
		}
	}
}

func TestGitRecordsAndRemotesRefused(t *testing.T) {
	ctx := context.Background()
	records := "junk\x00--help\x1f\x1fa\x1f\x1fm\x00abc\x1f\x1fa\x1f\x1fm\x00\x1f\x1f\x1f\x1f\x00"
	if list := parseCommits([]byte(records)); len(list) != 0 {
		t.Errorf("commits of records without an id: %+v", list)
	}
	if _, err := gitSays(t, map[string]string{"log": records}).commit(ctx, strings.Repeat("a", 40)); err == nil {
		t.Error("a commit read from records without an id")
	}
	if files, add, del := numstatTotals([]byte("junk\x00x\ty\x00")); files != 0 || add != 0 || del != 0 {
		t.Errorf("counted %d files, +%d -%d", files, add, del)
	}
	// A remote's name ends up in a ref name handed to git, so a bad one is
	// left out.
	var config strings.Builder
	for _, name := range []string{"-x", "a..b", "a b", "up^", ""} {
		config.WriteString("remote." + name + ".url\nhttps://example.com/example/sample\x00")
	}
	config.WriteString("no newline\x00other.key\nhttps://example.com/example/sample\x00")
	got, err := gitSays(t, map[string]string{"config": config.String()}).remotes(ctx, "example/sample")
	if err != nil || strings.Join(got, ",") != "origin" {
		t.Errorf("remotes: %q, %v", got, err)
	}
}

func TestLongNamesInTheAddressAreRefused(t *testing.T) {
	mux := http.NewServeMux()
	New(Options{}).Register(mux)
	long := strings.Repeat("a", 1025)
	for _, query := range []string{"base=" + long, "compare=" + long, "compare=" + strings.Repeat("%00", 1025)} {
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, httptest.NewRequest("GET", "/api/prdrafts/draft/"+SampleID+"/compare?"+query, nil))
		if rec.Code != http.StatusBadRequest {
			t.Errorf("%.20s...: status %d", query, rec.Code)
		}
	}
}
