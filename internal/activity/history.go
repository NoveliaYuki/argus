package activity

import (
	"sort"
	"sync"
	"time"

	"agentmonitor/internal/model"
)

// Default history sizes.
const (
	DefaultKeep        = 300 // newest events over all teams
	DefaultKeepPerTeam = 30  // newest events kept for every team
)

// History is the bounded event log. It keeps the newest events overall and,
// separately, the newest events of every team, so that a quiet team still
// shows its last events after a busy team has filled the overall list.
// Memory is bounded by keep + teams*keepPerTeam events.
type History struct {
	mu          sync.Mutex
	keep        int
	keepPerTeam int
	all         []model.Event            // sorted oldest first
	teams       map[string][]model.Event // sorted oldest first; "" holds team-less events
}

// NewHistory makes a history. Sizes below 1 use the defaults.
func NewHistory(keep, keepPerTeam int) *History {
	if keep < 1 {
		keep = DefaultKeep
	}
	if keepPerTeam < 1 {
		keepPerTeam = DefaultKeepPerTeam
	}
	return &History{keep: keep, keepPerTeam: keepPerTeam, teams: map[string][]model.Event{}}
}

// Add stores an event. It returns false when the history already holds an
// event with its id (a line given back by the record and read again from
// the source), or when it is older than everything a full history keeps
// (it would be dropped at once).
func (h *History) Add(e model.Event) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.hasLocked(e.ID) {
		return false
	}
	kept := false
	var ok bool
	h.all, ok = insert(h.all, e, h.keep)
	kept = kept || ok
	keys := e.Teams
	if len(keys) == 0 {
		keys = []string{""}
	}
	for _, k := range keys {
		h.teams[k], ok = insert(h.teams[k], e, h.keepPerTeam)
		kept = kept || ok
	}
	return kept
}

// addUnique stores an event the caller knows is not held yet (no scan
// for its id).
func (h *History) addUnique(e model.Event) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.all, _ = insert(h.all, e, h.keep)
	keys := e.Teams
	if len(keys) == 0 {
		keys = []string{""}
	}
	for _, k := range keys {
		h.teams[k], _ = insert(h.teams[k], e, h.keepPerTeam)
	}
}

// Replace puts a newer version of an event the history holds in its
// place (a day's summary that counted on, a bot's last activity that
// moved), or adds it when it holds none. It reports whether anything
// changed.
func (h *History) Replace(e model.Event) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	changed := false
	drop := func(list []model.Event) []model.Event {
		out := list[:0]
		for _, x := range list {
			if x.ID == e.ID {
				if x.Time.Equal(e.Time) && x.Text == e.Text && x.Subject == e.Subject {
					out = append(out, x)
					continue
				}
				changed = true
				continue
			}
			out = append(out, x)
		}
		return out
	}
	had := h.hasLocked(e.ID)
	h.all = drop(h.all)
	for k, list := range h.teams {
		h.teams[k] = drop(list)
	}
	if had && !changed {
		return false
	}
	var kept, ok bool
	h.all, ok = insert(h.all, e, h.keep)
	kept = kept || ok
	keys := e.Teams
	if len(keys) == 0 {
		keys = []string{""}
	}
	for _, k := range keys {
		h.teams[k], ok = insert(h.teams[k], e, h.keepPerTeam)
		kept = kept || ok
	}
	return changed || kept
}

// Remove takes the event with this id out of the history. It reports
// whether it held one.
func (h *History) Remove(id string) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	found := false
	drop := func(list []model.Event) []model.Event {
		out := list[:0]
		for _, x := range list {
			if x.ID == id {
				found = true
				continue
			}
			out = append(out, x)
		}
		return out
	}
	h.all = drop(h.all)
	for k, list := range h.teams {
		h.teams[k] = drop(list)
	}
	return found
}

// Oldest returns the time of the oldest event of the overall list (the
// newest events, without the older ones kept for quiet teams), or zero.
func (h *History) Oldest() time.Time {
	h.mu.Lock()
	defer h.mu.Unlock()
	if len(h.all) == 0 {
		return time.Time{}
	}
	return h.all[0].Time
}

// Get returns the event the history holds with this id.
func (h *History) Get(id string) (model.Event, bool) {
	h.mu.Lock()
	defer h.mu.Unlock()
	for _, e := range h.all {
		if e.ID == id {
			return e, true
		}
	}
	for _, list := range h.teams {
		for _, e := range list {
			if e.ID == id {
				return e, true
			}
		}
	}
	return model.Event{}, false
}

// NewestOf returns the time of the newest event that involves the bot
// (its actor or one of the others), leaving out events of the kind
// except; zero when there is none.
func (h *History) NewestOf(bot, except string) time.Time {
	h.mu.Lock()
	defer h.mu.Unlock()
	var newest time.Time
	look := func(list []model.Event) {
		for _, e := range list {
			if e.Kind == except || !e.Time.After(newest) {
				continue
			}
			if e.Bot == bot {
				newest = e.Time
				continue
			}
			for _, o := range e.To {
				if o == bot {
					newest = e.Time
					break
				}
			}
		}
	}
	look(h.all)
	for _, list := range h.teams {
		look(list)
	}
	return newest
}

// Has reports whether the history holds an event with this id.
func (h *History) Has(id string) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.hasLocked(id)
}

// hasLocked reports whether any list holds an event with this id. The
// lists are short (bounded), so a scan is cheap.
func (h *History) hasLocked(id string) bool {
	for _, e := range h.all {
		if e.ID == id {
			return true
		}
	}
	for _, list := range h.teams {
		for _, e := range list {
			if e.ID == id {
				return true
			}
		}
	}
	return false
}

func before(a, b model.Event) bool {
	if a.Time.Equal(b.Time) {
		return a.ID < b.ID
	}
	return a.Time.Before(b.Time)
}

// insert puts e into the time-sorted list and trims the oldest beyond max.
func insert(list []model.Event, e model.Event, max int) ([]model.Event, bool) {
	i := sort.Search(len(list), func(i int) bool { return before(e, list[i]) })
	if len(list) >= max && i == 0 {
		return list, false // older than everything kept
	}
	list = append(list, model.Event{})
	copy(list[i+1:], list[i:])
	list[i] = e
	if len(list) > max {
		list = append(list[:0:0], list[len(list)-max:]...)
	}
	return list, true
}

// List returns all kept events, newest first, without duplicates.
func (h *History) List() []model.Event {
	h.mu.Lock()
	defer h.mu.Unlock()
	seen := make(map[string]bool, len(h.all))
	out := make([]model.Event, 0, len(h.all))
	add := func(es []model.Event) {
		for _, e := range es {
			if !seen[e.ID] {
				seen[e.ID] = true
				out = append(out, e)
			}
		}
	}
	add(h.all)
	keys := make([]string, 0, len(h.teams))
	for k := range h.teams {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		add(h.teams[k])
	}
	sort.Slice(out, func(i, j int) bool { return before(out[j], out[i]) })
	return out
}

// Len returns the number of distinct kept events.
func (h *History) Len() int { return len(h.List()) }

// Retain drops the per-team lists of teams not in keys (after a
// configuration change removed a team). The "" list always stays.
func (h *History) Retain(keys []string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	keep := map[string]bool{"": true}
	for _, k := range keys {
		keep[k] = true
	}
	for k := range h.teams {
		if !keep[k] {
			delete(h.teams, k)
		}
	}
}
