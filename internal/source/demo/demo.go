// Package demo is a data source that invents plausible activity for
// whatever bots the configuration lists: tasks handed down the tree every
// few seconds, replies, questions, reviews, occasional helpers, work notes
// and a daily schedule per manager; with projects also reviews between the
// bots of each project box and a little mail between a loose bot beside the
// top bot and the top bot or a few other bots. The activity follows the
// structure of the setup only: no role word means anything to it. Everything
// is computed from the clock and a seed; it reads no files and runs no
// commands.
package demo

import (
	"context"
	"fmt"
	"hash/fnv"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"

	"agentmonitor/internal/config"
	"agentmonitor/internal/model"
	"agentmonitor/internal/source"
)

// Tick is the length of one demo time slot; each slot may start one episode.
const Tick = 8 * time.Second

// Lookback is how far back each reading reports mail and happenings.
const Lookback = 60 * time.Minute

// jobRun is how long a scheduled job keeps its bot working.
const jobRun = 90 * time.Second

func init() {
	source.Register(config.SourceDemo, func(c *config.Config) (source.Source, error) {
		return New(c.Seed(), time.Now()), nil
	})
}

// Demo is the demo source. It is safe for concurrent use.
type Demo struct {
	seed  int64
	start time.Time

	mu         sync.Mutex
	lastActive map[string]time.Time
}

// New makes a demo source. start anchors the invented "last active" times of
// bots that have not done anything yet.
func New(seed int64, start time.Time) *Demo {
	return &Demo{seed: seed, start: start, lastActive: map[string]time.Time{}}
}

// Name implements source.Source.
func (d *Demo) Name() string { return config.SourceDemo }

// Interval implements source.Interval.
func (d *Demo) Interval() time.Duration { return time.Second }

type rng struct{ s uint64 }

func newRng(seed int64, k int64, salt uint64) *rng {
	r := &rng{s: uint64(seed)*0x9E3779B97F4A7C15 ^ uint64(k)*0xBF58476D1CE4E5B9 ^ salt} //nolint:gosec // a seed: the bits count, not the number
	r.next()
	return r
}

func (r *rng) next() uint64 { // splitmix64
	r.s += 0x9E3779B97F4A7C15
	z := r.s
	z = (z ^ (z >> 30)) * 0xBF58476D1CE4E5B9
	z = (z ^ (z >> 27)) * 0x94D049BB133111EB
	return z ^ (z >> 31)
}

func (r *rng) intn(n int) int {
	if n <= 0 {
		return 0
	}
	return int(r.next() % uint64(n)) //nolint:gosec // under n, an int
}

func (r *rng) float() float64 { return float64(r.next()>>11) / (1 << 53) }

func (r *rng) pick(list []string) string { return list[r.intn(len(list))] }

func hashOf(s string, seed int64) uint64 {
	h := fnv.New64a()
	h.Write([]byte(s))
	return h.Sum64() ^ uint64(seed) //nolint:gosec // a hash: the bits count, not the number
}

var (
	topics = []string{
		"update the setup guide", "fix the flaky test", "tidy the release notes", "check the nightly build",
		"add a missing translation", "improve the error messages", "rename a config option", "speed up the search page",
		"write the weekly summary", "sort the open tasks",
	}
	activities = []string{
		"Reading the task", "Running the tests", "Writing the change", "Checking the build",
		"Looking through the notes", "Comparing two versions", "Drafting a reply",
	}
	sayings = []string{
		"Done. The tests pass.", "Finished; the summary is in my notes.", "All set, nothing left open.",
		"Change ready for review.", "Answered the question.", "Looked into it; no action needed.",
	}
	questions = []string{
		"Which branch should I start from?", "Is the old option still needed?", "Can I merge after the review?",
		"Should the summary include last week?", "Who owns the build script?",
	}
	helperJobs  = []string{"Searching the docs", "Running the long test suite", "Collecting build logs", "Checking links"}
	helperTypes = []string{"search helper", "test runner", "log collector", "link checker"}
	deletions   = []string{"old-branch-12", "stale-preview-3", "tmp-build-cache", "draft-notes-old", "unused-worktree-7"}
	noteTexts   = []string{
		"Checked the nightly build; all green.", "Moved two tasks to done.", "Wrote down the open questions for tomorrow.",
		"Found a flaky test and noted it.", "Summarised the review feedback.", "Cleaned up the task list.",
	}
	jobNames = []string{"Morning review", "Daily summary", "Inbox sweep", "Evening check"}
)

type tree struct {
	bots     []config.Bot
	root     string
	parent   map[string]string
	children map[string][]string
	managers []string
	// With projects only: the bots of every project box that holds two or
	// more (one of them asks another for a review), and the loose bots
	// beside the top bot (bots of the top bot with no project and no bots
	// under them), each with a few partners picked by its id. Both stay
	// empty without projects.
	boxes   [][]string
	loose   []string
	friends map[string][]string
}

// looseFriends is how many bots besides the top bot a loose bot writes to.
const looseFriends = 3

func makeTree(c *config.Config) *tree {
	t := &tree{bots: c.Bots, root: c.Root(), parent: map[string]string{}, children: map[string][]string{}, friends: map[string][]string{}}
	for _, b := range c.Bots {
		t.parent[b.ID] = b.Parent
		if b.Parent != "" {
			t.children[b.Parent] = append(t.children[b.Parent], b.ID)
		}
	}
	for _, b := range c.Bots {
		if len(t.children[b.ID]) > 0 {
			t.managers = append(t.managers, b.ID)
		}
	}
	if len(c.Projects) > 0 {
		t.addBoxes()
		for _, l := range t.loose {
			t.friends[l] = t.friendsOf(l)
		}
	}
	return t
}

// addBoxes finds the project boxes with two bots or more, and the loose bots.
func (t *tree) addBoxes() {
	var order []string
	members := map[string][]string{}
	for _, b := range t.bots {
		if box := config.BoxOf(b); box != "" {
			if members[box] == nil {
				order = append(order, box)
			}
			members[box] = append(members[box], b.ID)
		} else if b.Parent == t.root && len(t.children[b.ID]) == 0 {
			t.loose = append(t.loose, b.ID)
		}
	}
	for _, box := range order {
		if len(members[box]) > 1 {
			t.boxes = append(t.boxes, members[box])
		}
	}
}

// friendsOf picks a loose bot's partners, the same at every reading.
func (t *tree) friendsOf(loose string) []string {
	var others, out []string
	for _, b := range t.bots {
		if b.ID != loose && b.ID != t.root {
			others = append(others, b.ID)
		}
	}
	h := hashOf(loose, 0)
	for len(others) > 0 && len(out) < looseFriends {
		i := int(h % uint64(len(others))) //nolint:gosec // under the length, an int
		out = append(out, others[i])
		others = append(others[:i], others[i+1:]...)
		h = h/7 + 13
	}
	return out
}

// jobFor returns a manager's daily job: name, hour and minute (local time).
func (d *Demo) jobFor(bot string) (string, int, int) {
	h := hashOf(bot, d.seed)
	return jobNames[h%uint64(len(jobNames))], 6 + int(h/7%14), int(h/101%4) * 15
}

// occurrences returns the last run at or before now and the next run.
func occurrences(now time.Time, hour, minute int) (last, next time.Time) {
	y, m, dd := now.Date()
	today := time.Date(y, m, dd, hour, minute, 0, 0, now.Location())
	if !today.After(now) {
		return today, today.AddDate(0, 0, 1)
	}
	return today.AddDate(0, 0, -1), today
}

// Read implements source.Source.
func (d *Demo) Read(ctx context.Context, req source.Request) (*model.Observation, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	now := req.Now
	t := makeTree(req.Config)
	obs := &model.Observation{At: now, Bots: make(map[string]model.BotObservation, len(t.bots))}
	past := d.history(obs, t, now)
	jobs := d.addJobs(t, past.spans, now)

	d.mu.Lock()
	defer d.mu.Unlock()
	for _, b := range t.bots {
		bo := model.BotObservation{Known: true, Jobs: jobs[b.ID]}
		d.addSessions(&bo, b.ID, past.spans[b.ID], now)
		bo.LastActive = d.lastActiveOf(b.ID)
		bo.Notes = d.notesOf(b.ID, past.notes[b.ID])
		obs.Bots[b.ID] = bo
	}
	return obs, nil
}

// history is what the episodes so far hold for each bot: its spans of work
// and when it wrote a note.
type history struct {
	spans map[string][]span
	notes map[string][]time.Time
}

// history plays the episodes of the last Lookback, putting the mail and the
// happenings up to now into obs.
func (d *Demo) history(obs *model.Observation, t *tree, now time.Time) history {
	step := int64(Tick / time.Second)
	past := history{map[string][]span{}, map[string][]time.Time{}}
	for k := floorDiv(now.Add(-Lookback).Unix(), step); k <= floorDiv(now.Unix(), step); k++ {
		ep := d.episode(k, t)
		for _, m := range ep.mails {
			if !m.Time.After(now) {
				obs.Mails = append(obs.Mails, m)
			}
		}
		for _, s := range ep.spans {
			if !s.start.After(now) {
				past.spans[s.bot] = append(past.spans[s.bot], s)
			}
		}
		for _, h := range ep.haps {
			if h.Time.After(now) {
				continue
			}
			obs.Happenings = append(obs.Happenings, h)
			if h.Kind == model.HappenNote {
				past.notes[h.Bot] = append(past.notes[h.Bot], h.Time)
			}
		}
	}
	return past
}

// addJobs gives every manager its daily scheduled job, and the span of work
// of a run within Lookback.
func (d *Demo) addJobs(t *tree, spans map[string][]span, now time.Time) map[string][]model.Job {
	jobs := map[string][]model.Job{}
	for _, m := range t.managers {
		name, hour, minute := d.jobFor(m)
		last, next := occurrences(now.In(time.Local), hour, minute)
		jobs[m] = []model.Job{{Name: name, Schedule: fmt.Sprintf("%d %d * * *", minute, hour), Enabled: true, LastRun: last, LastResult: "ok", NextRun: next}}
		if now.Sub(last) < Lookback {
			spans[m] = append(spans[m], span{bot: m, start: last, end: last.Add(jobRun), activity: "Running " + strings.ToLower(name), said: name + " done."})
		}
	}
	return jobs
}

// addSessions makes a bot's running sessions and its last finished one, and
// remembers when that ended (d.mu held).
func (d *Demo) addSessions(bo *model.BotObservation, bot string, list []span, now time.Time) {
	sort.Slice(list, func(i, j int) bool { return list[i].start.Before(list[j].start) })
	var done *span
	for i := range list {
		s := list[i]
		if now.Before(s.end) {
			bo.Sessions = append(bo.Sessions, running(bot, s, now))
			continue
		}
		if done == nil || s.end.After(done.end) {
			done = &list[i]
		}
	}
	if done == nil {
		return
	}
	bo.Sessions = append(bo.Sessions, model.Session{ID: fmt.Sprintf("demo-%s-%d", bot, done.start.Unix()), Started: done.end, Updated: done.end, Ended: done.end, LastMessage: done.said})
	bo.LastSaid = done.said
	if done.end.After(d.lastActive[bot]) {
		d.lastActive[bot] = done.end
	}
}

// running is the session of a span of work that goes on, with the helpers
// started so far.
func running(bot string, s span, now time.Time) model.Session {
	sess := model.Session{ID: fmt.Sprintf("demo-%s-%d", bot, s.start.Unix()), Running: true, Started: s.start, Updated: now, Activity: s.activity}
	for i, h := range s.helpers {
		if !now.Before(h.start) {
			sess.Helpers = append(sess.Helpers, model.Helper{ID: fmt.Sprintf("help-%d-%d", h.start.Unix(), i), Type: helperType(h.job), Description: h.job, Started: h.start, Running: now.Before(h.end)})
		}
	}
	return sess
}

// lastActiveOf is when a bot was last active, an invented time before the
// start for one not seen at work (d.mu held).
func (d *Demo) lastActiveOf(bot string) time.Time {
	if la, ok := d.lastActive[bot]; ok {
		return la
	}
	h := hashOf(bot, d.seed)
	return d.start.Add(-time.Duration(1+h%40) * time.Hour).Add(-time.Duration(h/40%60) * time.Minute)
}

// notesOf words a bot's latest notes, at most three different ones.
func (d *Demo) notesOf(bot string, at []time.Time) []string {
	var out []string
	for i := len(at) - 1; i >= 0 && len(out) < 3; i-- {
		text := noteTexts[hashOf(fmt.Sprintf("%s-%d", bot, at[i].Unix()), d.seed)%uint64(len(noteTexts))]
		if !slices.Contains(out, text) {
			out = append(out, text)
		}
	}
	return out
}

// helperType says what kind of helper does a job.
func helperType(job string) string {
	for i, j := range helperJobs {
		if j == job {
			return helperTypes[i]
		}
	}
	return "helper"
}

func floorDiv(a, b int64) int64 {
	q := a / b
	if (a%b != 0) && ((a < 0) != (b < 0)) {
		q--
	}
	return q
}
