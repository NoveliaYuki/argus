package prdrafts

import (
	"strings"
	"time"
)

// Built-in demo repositories, worktrees, refs, commits, and diffs used when
// Demo is enabled and neither Dir nor Repos is configured. All names and
// content are invented.

func boolPtr(v bool) *bool { return &v }

func demoRepoNames() []string {
	return []string{"example/sample", "example/tools"}
}

func demoSampleRepo() RepoInfo {
	return RepoInfo{
		Repo:        "example/sample",
		Name:        "sample",
		Clone:       true,
		Sample:      true,
		DefaultBase: "main",
		Worktrees: []Worktree{
			{ID: "sample-docs", Name: "sample-docs", Branch: "docs/example", Head: "5a1e3c9000000000000000000000000000000001", Short: "5a1e3c9", Dirty: boolPtr(true), Current: true},
			{ID: "sample", Name: "sample", Branch: "main", Head: "1a2b3c4000000000000000000000000000000002", Short: "1a2b3c4", Dirty: boolPtr(false)},
			{ID: "sample-preview", Name: "sample-preview", Head: "7e8f9a0000000000000000000000000000000003", Short: "7e8f9a0", Detached: true, Dirty: boolPtr(false)},
		},
	}
}

func demoToolsRepo() RepoInfo {
	return RepoInfo{
		Repo:        "example/tools",
		Name:        "tools",
		Clone:       true,
		Sample:      true,
		DefaultBase: "main",
		Worktrees: []Worktree{
			{ID: "tools-cli", Name: "tools-cli", Branch: "feat/output-format", Head: "b7d204e000000000000000000000000000000004", Short: "b7d204e", Dirty: boolPtr(false), Current: true},
			{ID: "tools", Name: "tools", Branch: "main", Head: "0c9f6a2000000000000000000000000000000005", Short: "0c9f6a2", Dirty: boolPtr(false)},
		},
	}
}

func demoRepos() ReposReply {
	return ReposReply{
		Sample: true,
		Repos:  []RepoInfo{demoSampleRepo(), demoToolsRepo()},
	}
}

func demoFindRepo(repo string) (RepoInfo, bool) {
	for _, r := range demoRepos().Repos {
		if r.Repo == repo {
			return r, true
		}
	}
	return RepoInfo{}, false
}

func demoRepoRefs(repo string) (RefsReply, error) {
	info, ok := demoFindRepo(repo)
	if !ok {
		return RefsReply{}, ErrRepoNotFound
	}
	t := time.Date(2026, 12, 15, 10, 0, 0, 0, time.UTC)
	var refs []GitRef
	for _, wt := range info.Worktrees {
		if wt.Branch != "" {
			refs = append(refs, GitRef{Name: wt.Branch, Value: wt.Branch, Kind: "branch", ID: wt.Head, Date: &t})
		}
	}
	refs = append(refs, GitRef{Name: "origin/main", Value: "origin/main", Kind: "remote", ID: info.Worktrees[len(info.Worktrees)-1].Head, Date: &t})
	refs = append(refs, GitRef{Name: "v0.1.0", Value: "v0.1.0", Kind: "tag", ID: info.Worktrees[len(info.Worktrees)-1].Head, Date: &t})
	return RefsReply{
		Configured: true,
		Clone:      true,
		Repo:       repo,
		Base:       info.DefaultBase,
		Head:       info.Worktrees[0].Branch,
		Refs:       refs,
		Recent:     sampleCommits(t),
	}, nil
}

func demoRepoCompare(repo, baseQ, compareQ string, started time.Time) (CompareReply, error) {
	info, ok := demoFindRepo(repo)
	if !ok {
		return CompareReply{}, ErrRepoNotFound
	}
	if baseQ == "" {
		baseQ = info.DefaultBase
	}
	if compareQ == "" {
		compareQ = info.Worktrees[0].Branch
	}
	baseID := info.Worktrees[len(info.Worktrees)-1].Head
	cmpID := info.Worktrees[0].Head
	if baseQ == compareQ {
		empty := Diff{Files: []DiffFile{}}
		return CompareReply{
			Configured:  true,
			Clone:       true,
			Base:        &Side{Asked: baseQ, Name: baseQ, ID: baseID},
			Compare:     &Side{Asked: compareQ, Name: compareQ, ID: baseID},
			MergeBase:   baseID,
			Diff:        &empty,
			Commits:     []GitCommit{},
			CommitsFrom: "clone",
		}, nil
	}
	d := ParseDiff(builtInSampleDiff())
	if repo == "example/tools" {
		d = ParseDiff(demoToolsDiff())
	}
	commits := sampleCommits(started)
	return CompareReply{
		Configured:  true,
		Clone:       true,
		Base:        &Side{Asked: baseQ, Name: baseQ, ID: baseID},
		Compare:     &Side{Asked: compareQ, Name: compareQ, ID: cmpID},
		MergeBase:   baseID,
		Diff:        &d,
		Commits:     commits,
		Total:       len(commits),
		CommitsFrom: "clone",
	}, nil
}

func demoToolsDiff() string {
	var b strings.Builder
	b.WriteString("diff --git a/cmd/fmt.go b/cmd/fmt.go\n" +
		"index 1111111..2222222 100644\n" +
		"--- a/cmd/fmt.go\n+++ b/cmd/fmt.go\n" +
		"@@ -1,4 +1,5 @@\n package main\n \n func format() string {\n-\treturn \"plain\"\n+\treturn \"table\"\n }\n")
	return b.String()
}

func demoRepoCommit(repo, sha string, started time.Time) (CommitReply, error) {
	if _, ok := demoFindRepo(repo); !ok {
		return CommitReply{}, ErrRepoNotFound
	}
	for _, c := range sampleCommits(started) {
		if strings.HasPrefix(c.ID, sha) || strings.HasPrefix(sha, c.ID) || c.Short == sha {
			d := ParseDiff(builtInSampleDiff())
			if repo == "example/tools" {
				d = ParseDiff(demoToolsDiff())
			}
			return CommitReply{Commit: c, Diff: d}, nil
		}
	}
	return CommitReply{}, errNoCommit
}

func demoRepoSource(repo, compareQ string, staleHours int) (SourceReply, error) {
	info, ok := demoFindRepo(repo)
	if !ok {
		return SourceReply{}, ErrRepoNotFound
	}
	if compareQ == "" {
		compareQ = info.Worktrees[0].Branch
	}
	return SourceReply{
		Configured: true,
		Clone:      true,
		Name:       info.Name,
		Branch:     compareQ,
		Tip:        info.Worktrees[0].Short,
		ReadAt:     time.Now().UTC(),
		StaleHours: staleHours,
		Warnings:   []Warning{},
	}, nil
}
