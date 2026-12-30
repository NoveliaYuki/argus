package config

import (
	"fmt"
	"regexp"
	"sort"
)

// MaxRepos is the most local clones prDrafts.repos may name.
const MaxRepos = 200

// loginRe is a GitHub login.
var loginRe = regexp.MustCompile(`^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$`)

// repoNameRe is a repository as drafts name it: "owner/name".
var repoNameRe = regexp.MustCompile(`^[A-Za-z0-9_.-]{1,100}/[A-Za-z0-9_.-]{1,100}$`)

// validateRepos checks prDrafts.repos: a draft's repository ("owner/name")
// to the full path of a local clone.
func validateRepos(repos map[string]string, ps *Problems) {
	if len(repos) > MaxRepos {
		ps.add("prDrafts.repos", fmt.Sprintf("names %d repositories; at most %d are allowed", len(repos), MaxRepos))
		return
	}
	names := make([]string, 0, len(repos))
	for k := range repos {
		names = append(names, k)
	}
	sort.Strings(names)
	for _, k := range names {
		if !repoNameRe.MatchString(k) {
			ps.add("prDrafts.repos", fmt.Sprintf("has the key %q; a key is a repository as the drafts name it, \"owner/name\" (letters, digits, \".\", \"_\" and \"-\")", cutRunes(k, 60)))
			continue
		}
		where := "prDrafts.repos." + k
		if repos[k] == "" {
			ps.add(where, "is empty; give the full path of a local clone of "+k)
			continue
		}
		checkPath(where, repos[k], ps)
	}
}

func cutRunes(s string, n int) string {
	if r := []rune(s); len(r) > n {
		return string(r[:n-1]) + "…"
	}
	return s
}
