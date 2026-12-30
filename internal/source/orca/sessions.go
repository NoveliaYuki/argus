package orca

import (
	"sort"
	"strings"
	"time"

	"agentmonitor/internal/model"
)

// The sessions and helpers of the bots, from the workspaces.

// Agent states that mean a session is running right now. Orca reports
// "working" while a turn runs and "done" afterwards; the others are
// accepted defensively. Any other state counts as not running, unless the
// session's activity status says "working".
var runningStates = map[string]bool{
	"working": true, "running": true, "busy": true, "thinking": true,
	"responding": true, "streaming": true, "tool": true, "starting": true,
	"permission": true, "awaiting-permission": true, "awaiting_permission": true,
}

// isSuggestion reports whether a session is one of Orca's own suggestion
// runs (its prompt starts with "Look around"). They are not the bot's work:
// they never count as working, as helpers or as activity, however long
// they claim to run.
func isSuggestion(a *psAgent) bool {
	return startsLookAround(string(a.Prompt))
}

func startsLookAround(s string) bool {
	s = strings.TrimSpace(s)
	const p = "look around"
	return len(s) >= len(p) && strings.EqualFold(s[:len(p)], p)
}

func isRunning(a *psAgent) bool {
	st := norm(string(a.State))
	if runningStates[st] {
		return true
	}
	return st == "" && norm(string(a.Activity.Status)) == "working"
}

// helperWork is the agents of a workspace that works for a bot.
type helperWork struct {
	bot     string
	helpers []model.Helper
}

// sessionsFrom turns the workspaces into sessions per bot, and remembers
// which session belongs to which bot (for mail senders).
func (s *Source) sessionsFrom(wts []psWorktree, ix *index, now time.Time) map[string][]model.Session {
	out := map[string][]model.Session{}
	wtBot := map[string]string{}
	for _, w := range wts {
		if id := ix.byName(string(w.Bot)); id != "" && w.WorktreeID != "" {
			wtBot[string(w.WorktreeID)] = id
		}
	}
	var workers []helperWork
	for _, w := range wts {
		bot := ix.byName(string(w.Bot))
		if bot == "" {
			// Not a bot's workspace. A workspace started from a bot's
			// workspace is a helper worker of that bot; any other one is
			// none of the monitor's business and is ignored entirely.
			if p := wtBot[string(w.ParentWorktreeID)]; p != "" && w.Bot == "" {
				workers = append(workers, workerOf(p, w))
			}
			continue
		}
		out[bot] = append(out[bot], s.workspaceSessions(w, bot, now)...)
	}
	giveWorkers(out, workers)
	s.forgetSessions(now)
	return out
}

// workerOf is the helper work of a workspace for a bot.
func workerOf(bot string, w psWorktree) helperWork {
	out := helperWork{bot: bot}
	for i := range w.Agents {
		out.helpers = append(out.helpers, agentHelper(&w.Agents[i], model.HelperWorker, string(w.WorktreeID)))
	}
	return out
}

// workspace is a bot's workspace while its agents are sorted into sessions
// and their helpers.
type workspace struct {
	bot   string
	now   time.Time
	panes map[string]int // pane key -> agent index
	pos   map[int]int    // agent index -> index in list
	list  []model.Session
}

// workspaceSessions are the sessions of a bot's workspace, with the helpers
// that run in panes of their own.
func (s *Source) workspaceSessions(w psWorktree, bot string, now time.Time) []model.Session {
	ws := &workspace{bot: bot, now: now, panes: map[string]int{}, pos: map[int]int{}}
	for i := range w.Agents {
		if k := string(w.Agents[i].PaneKey); k != "" {
			ws.panes[k] = i
		}
	}
	for i := range w.Agents {
		s.addSession(ws, i, &w.Agents[i])
	}
	for i := range w.Agents {
		s.addPaneHelper(ws, &w.Agents[i])
	}
	return ws.list
}

// addSession adds the agent as a session, unless it is a helper of another
// pane or one of Orca's suggestion runs.
func (s *Source) addSession(ws *workspace, i int, a *psAgent) {
	if p := string(a.ParentPaneKey); p != "" {
		if _, ok := ws.panes[p]; ok {
			return // a helper, added after the sessions
		}
	}
	sid := string(a.OrcaSessionID)
	if sid != "" {
		s.sessions[sid] = seenBot{bot: ws.bot, seen: ws.now}
	}
	if isSuggestion(a) {
		// Remembered (its chat must not count as activity either) but
		// never a session of the bot; its helpers go with it.
		if sid != "" {
			s.suggestions[sid] = ws.now
		}
		return
	}
	if sid == "" {
		sid = string(a.PaneKey)
	}
	ws.pos[i] = len(ws.list)
	ws.list = append(ws.list, sessionOf(a, sid))
}

// addPaneHelper adds the agent to the session of its parent pane.
func (s *Source) addPaneHelper(ws *workspace, a *psAgent) {
	pi, ok := ws.panes[string(a.ParentPaneKey)]
	if !ok || string(a.ParentPaneKey) == "" {
		return
	}
	if li, ok := ws.pos[pi]; ok {
		ws.list[li].Helpers = append(ws.list[li].Helpers, agentHelper(a, model.HelperSubagent, ""))
	}
	if sid := string(a.OrcaSessionID); sid != "" {
		s.sessions[sid] = seenBot{bot: ws.bot, seen: ws.now}
	}
}

// giveWorkers gives each helper worker to its bot's most recently updated
// session.
func giveWorkers(out map[string][]model.Session, workers []helperWork) {
	for _, x := range workers {
		list := out[x.bot]
		if len(list) == 0 {
			continue
		}
		newest := 0
		for i := range list {
			if list[i].Updated.After(list[newest].Updated) {
				newest = i
			}
		}
		list[newest].Helpers = append(list[newest].Helpers, x.helpers...)
	}
}

// forgetSessions keeps the session memory bounded.
func (s *Source) forgetSessions(now time.Time) {
	for id, sb := range s.sessions {
		if now.Sub(sb.seen) > sessionMemory {
			delete(s.sessions, id)
		}
	}
	for id, seen := range s.suggestions {
		if now.Sub(seen) > sessionMemory {
			delete(s.suggestions, id)
		}
	}
	if len(s.sessions) > maxSessions {
		trimOldest(s.sessions, maxSessions)
	}
}

func trimOldest(m map[string]seenBot, keep int) {
	type kv struct {
		k string
		t time.Time
	}
	all := make([]kv, 0, len(m))
	for k, v := range m {
		all = append(all, kv{k, v.seen})
	}
	sort.Slice(all, func(i, j int) bool { return all[i].t.Before(all[j].t) })
	for _, e := range all[:len(all)-keep] {
		delete(m, e.k)
	}
}

// sessionOf maps one agent row.
func sessionOf(a *psAgent, id string) model.Session {
	ss := model.Session{
		ID:          id,
		Running:     isRunning(a),
		Started:     a.StateStartedAt.Time,
		Updated:     a.UpdatedAt.Time,
		LastMessage: string(a.LastAssistantMessage),
	}
	if ss.Updated.IsZero() {
		ss.Updated = ss.Started
	}
	if ss.Running {
		ss.Activity = activityOf(a)
	} else {
		// A finished turn ended when the session's current (done) state
		// began. updatedAt is not used: it moves without any work, for
		// example on a bot's home session when its title is touched.
		ss.Ended = ss.Started
		if ss.Ended.IsZero() {
			ss.Ended = ss.Updated
		}
	}
	live := norm(string(a.SubagentObservation))
	for _, sub := range a.Subagents {
		desc := strings.TrimSpace(string(sub.Description))
		if desc == "" {
			desc = string(sub.AgentType)
		}
		st := norm(string(sub.State))
		ss.Helpers = append(ss.Helpers, model.Helper{
			ID:          strings.TrimSpace(string(sub.ID)),
			Kind:        model.HelperSubagent,
			Type:        strings.TrimSpace(string(sub.AgentType)),
			Description: desc,
			Started:     sub.StartedAt.Time,
			// Only subagents Orca can actually observe as live count.
			Running: (live == "" || live == "live") && runningStates[st],
		})
	}
	seen := map[string]bool{}
	for _, h := range ss.Helpers {
		if h.ID != "" {
			seen[h.ID] = true
		}
	}
	for i := range a.Children {
		h, ok := childHelper(&a.Children[i])
		if !ok || (h.ID != "" && seen[h.ID]) {
			continue // not a helper, or already listed as a subagent
		}
		if h.ID != "" {
			seen[h.ID] = true
		}
		ss.Helpers = append(ss.Helpers, h)
	}
	return ss
}

// childHelper turns an entry of an agent's "children" list into a helper.
// Only sub-agents (kind "agent") are helpers, and they run only while
// their membership is "live"; settled ones linger in the list and do not
// count. Background shell commands (kind "command") and any other kind are
// never helpers. An entry without a kind is read as an agent row.
func childHelper(c *psAgent) (model.Helper, bool) {
	switch norm(string(c.Kind)) {
	case "agent":
		desc := strings.TrimSpace(string(c.Description))
		if desc == "" {
			desc = strings.TrimSpace(string(c.Name))
		}
		if desc == "" {
			desc = strings.TrimSpace(string(c.AgentType))
		}
		started := c.FirstObservedAt.Time
		if started.IsZero() {
			started = c.StateStartedAt.Time
		}
		h := model.Helper{
			ID:          strings.TrimSpace(string(c.ID)),
			Kind:        model.HelperSubagent,
			Type:        strings.TrimSpace(string(c.AgentType)),
			Description: desc,
			Started:     started,
			Running:     norm(string(c.Membership)) == "live",
		}
		if !h.Running {
			// A settled sub-agent says when it finished.
			h.Ended = c.SettledAt.Time
		}
		return h, true
	case "":
		return agentHelper(c, model.HelperSubagent, ""), true
	}
	return model.Helper{}, false
}

// agentHelper describes an agent row that is a helper of a bot: a child
// agent of a session, or an agent in a helper worker's own workspace.
func agentHelper(a *psAgent, kind, worktree string) model.Helper {
	id := strings.TrimSpace(string(a.PaneKey))
	if id == "" {
		id = strings.TrimSpace(string(a.OrcaSessionID))
	}
	if id != "" && worktree != "" {
		id = worktree + "/" + id
	}
	typ := strings.TrimSpace(string(a.AgentType))
	if typ == "" {
		typ = strings.TrimSpace(string(a.DisplayName))
	}
	h := model.Helper{
		ID:          id,
		Kind:        kind,
		Type:        typ,
		Description: helperName(a),
		Started:     a.StateStartedAt.Time,
		Running:     isRunning(a),
	}
	if !h.Running {
		// Like a session's turn: it ended when its current (done) state
		// began.
		h.Ended = a.StateStartedAt.Time
	}
	return h
}

func helperName(a *psAgent) string {
	for _, s := range []text{a.TaskTitle, a.DisplayName, a.AgentType} {
		if v := strings.TrimSpace(string(s)); v != "" {
			return v
		}
	}
	return "helper"
}

// activityOf says what a running session does: its current tool (with the
// first line of the tool's input), or its task title.
func activityOf(a *psAgent) string {
	if tool := strings.TrimSpace(string(a.ToolName)); tool != "" {
		in := strings.TrimSpace(string(a.ToolInput))
		if i := strings.IndexByte(in, '\n'); i >= 0 {
			in = strings.TrimSpace(in[:i])
		}
		if in != "" {
			return tool + ": " + in
		}
		return tool
	}
	if t := strings.TrimSpace(string(a.TaskTitle)); t != "" {
		return t
	}
	return strings.TrimSpace(string(a.Activity.Title))
}
