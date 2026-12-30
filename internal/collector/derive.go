package collector

import (
	"fmt"
	"sort"
	"strings"
	"time"

	"agentmonitor/internal/config"
	"agentmonitor/internal/humanize"
	"agentmonitor/internal/model"
	"agentmonitor/internal/redact"
	"agentmonitor/internal/theme"
)

// Text limits of a bot's status.
const (
	activityMax = 140
	saidMax     = 200
	noteMax     = 200
	maxNotes    = 3
	helperMax   = 80
	maxHelpers  = 5
)

// MailWindow is how long mail is remembered: for waiting detection, links
// and duplicate removal.
const MailWindow = 24 * time.Hour

// maxMails bounds the mail memory.
const maxMails = 5000

// mailStore remembers recent mail by id.
type mailStore struct {
	byID map[string]model.Mail
}

func newMailStore() *mailStore { return &mailStore{byID: map[string]model.Mail{}} }

// add stores m and reports whether it is new. Mail older than the window is
// ignored entirely, so it can never come back as "new".
func (s *mailStore) add(m model.Mail, now time.Time) bool {
	if m.ID == "" || now.Sub(m.Time) > MailWindow {
		return false
	}
	if _, ok := s.byID[m.ID]; ok {
		return false
	}
	s.byID[m.ID] = m
	return true
}

// prune drops old mail and keeps at most maxMails.
func (s *mailStore) prune(now time.Time) {
	for id, m := range s.byID {
		if now.Sub(m.Time) > MailWindow {
			delete(s.byID, id)
		}
	}
	if len(s.byID) <= maxMails {
		return
	}
	all := make([]model.Mail, 0, len(s.byID))
	for _, m := range s.byID {
		all = append(all, m)
	}
	sort.Slice(all, func(i, j int) bool { return all[i].Time.Before(all[j].Time) })
	for _, m := range all[:len(all)-maxMails] {
		delete(s.byID, m.ID)
	}
}

type pair struct{ a, b string }

// waiting returns, per bot, the bots it asked a question that is not
// answered yet, the time of its oldest open question, and per asker and
// asked bot the time of the newest open question. A question counts as
// answered by a reply to it, or by any later mail from the asked bot back
// to the asker.
func (s *mailStore) waiting() (map[string][]string, map[string]time.Time, map[pair]time.Time) {
	replied := map[string]bool{}
	lastBack := map[pair]time.Time{}
	for _, m := range s.byID {
		if m.ReplyTo != "" {
			replied[m.ReplyTo] = true
		}
		k := pair{m.From, m.To}
		if m.Time.After(lastBack[k]) {
			lastBack[k] = m.Time
		}
	}
	whom := map[string]map[string]bool{}
	since := map[string]time.Time{}
	newest := map[pair]time.Time{}
	for _, m := range s.byID {
		if m.Type != model.MailQuestion || replied[m.ID] {
			continue
		}
		if back, ok := lastBack[pair{m.To, m.From}]; ok && back.After(m.Time) {
			continue
		}
		if whom[m.From] == nil {
			whom[m.From] = map[string]bool{}
		}
		whom[m.From][m.To] = true
		if t, ok := since[m.From]; !ok || m.Time.Before(t) {
			since[m.From] = m.Time
		}
		if k := (pair{m.From, m.To}); m.Time.After(newest[k]) {
			newest[k] = m.Time
		}
	}
	out := map[string][]string{}
	for from, set := range whom {
		for to := range set {
			out[from] = append(out[from], to)
		}
	}
	return out, since, newest
}

// linksOf lists the bot pairs with a mail among events (the history the
// page holds), newest first. An arc thus exists exactly when the log holds
// a mail that explains it, and its "last" is the newest such mail.
func linksOf(events []model.Event, order map[string]int) []model.Link {
	type agg struct {
		last  time.Time
		count int
	}
	m := map[pair]*agg{}
	for _, e := range events {
		if !e.Mail || len(e.To) == 0 {
			continue
		}
		a, b := e.Bot, e.To[0]
		_, okA := order[a]
		_, okB := order[b]
		if !okA || !okB || a == b {
			continue
		}
		if order[a] > order[b] {
			a, b = b, a
		}
		k := pair{a, b}
		g := m[k]
		if g == nil {
			g = &agg{}
			m[k] = g
		}
		g.count++
		if e.Time.After(g.last) {
			g.last = e.Time
		}
	}
	out := make([]model.Link, 0, len(m))
	for k, g := range m {
		out = append(out, model.Link{A: k.a, B: k.b, Last: g.last.UTC(), Count: g.count})
	}
	sort.Slice(out, func(i, j int) bool {
		if !out[i].Last.Equal(out[j].Last) {
			return out[i].Last.After(out[j].Last)
		}
		if out[i].A != out[j].A {
			return order[out[i].A] < order[out[j].A]
		}
		return order[out[i].B] < order[out[j].B]
	})
	return out
}

func tptr(t time.Time) *time.Time {
	if t.IsZero() {
		return nil
	}
	u := t.UTC()
	return &u
}

// helperView describes one running helper of bot. Its id is stable while
// the helper runs: from the source's own id, else from what is known
// about it (session, kind, type, task, start), else its position.
func helperView(bot string, s *model.Session, i int, h model.Helper, now time.Time) model.HelperView {
	kind := h.Kind
	if kind != model.HelperWorker {
		kind = model.HelperSubagent
	}
	key := h.ID
	if key == "" {
		key = fmt.Sprintf("%s|%s|%s|%d", kind, h.Type, h.Description, h.Started.UnixNano())
		if h.Type == "" && h.Description == "" && h.Started.IsZero() {
			key = fmt.Sprintf("#%d", i)
		}
	}
	what := redact.Line(h.Type, helperMax)
	if what == "" {
		what = "helper"
		if kind == model.HelperWorker {
			what = "helper worker"
		}
	}
	var started *time.Time
	if !h.Started.IsZero() && !h.Started.After(now) {
		started = tptr(h.Started)
	}
	return model.HelperView{
		ID:      "h" + shortHash(bot+"\x00"+s.ID+"\x00"+key),
		Kind:    kind,
		What:    what,
		Asked:   redact.Line(h.Description, helperMax),
		Started: started,
		State:   "running",
	}
}

// botTimes are the source's own times behind a bot's status. They date the
// bot's state events (see states).
type botTimes struct {
	// workEnded is when its last real work ended: the newest end of a
	// finished turn (or a stale session's last report) and its LastActive.
	workEnded time.Time
	// asked holds, per bot it waits for, the time of its newest open
	// question to that bot.
	asked map[string]time.Time
	// helperEnded holds, by helper id (as in HelperView), when a helper
	// that no longer runs stopped, as far as the source tells.
	helperEnded map[string]time.Time
}

// openQuestions is what the mail says about who waits for whom.
type openQuestions struct {
	whom  map[string][]string  // the bots a bot waits for
	since map[string]time.Time // its oldest open question
	asked map[pair]time.Time   // the newest open question of a pair
	order map[string]int       // the bots' places in the configuration
}

// deriveStatus decides the state of every configured
// bot: working when a fresh session runs; waiting when an open
// question exists and the bot is not working; sleeping otherwise; unknown
// when the source does not know the bot. It also returns the source's
// times behind each status.
func deriveStatus(cfg *config.Config, obs *model.Observation, mails *mailStore, now time.Time, stale time.Duration, prev map[string]model.BotStatus) (map[string]model.BotStatus, map[string]botTimes) {
	q := openQuestions{order: botOrder(cfg)}
	q.whom, q.since, q.asked = mails.waiting()
	out := make(map[string]model.BotStatus, len(cfg.Bots))
	times := make(map[string]botTimes, len(cfg.Bots))
	for _, b := range cfg.Bots {
		bo, ok := obs.Bots[b.ID]
		st := model.BotStatus{WaitingFor: []string{}, HelperInfo: []string{}, HelperList: []model.HelperView{}, Notes: []string{}, Jobs: []model.JobView{}}
		if !ok || !bo.Known {
			st.State = model.StateUnknown
			out[b.ID] = st
			continue
		}
		r := botReading{id: b.ID, now: now, stale: stale, st: st,
			times: botTimes{asked: map[string]time.Time{}, helperEnded: map[string]time.Time{}}}
		for _, o := range q.whom[b.ID] {
			r.times.asked[o] = q.asked[pair{b.ID, o}]
		}
		for i := range bo.Sessions {
			r.session(&bo.Sessions[i])
		}
		r.times.workEnded = later(bo.LastActive, r.lastEnd)
		times[b.ID] = r.times
		r.decide(&bo, &q, prev[b.ID])
		describeBot(&r.st, &bo, r.lastMessage)
		out[b.ID] = r.st
	}
	return out, times
}

// later is the later of two times (the first when they are the same moment).
func later(a, b time.Time) time.Time {
	if b.After(a) {
		return b
	}
	return a
}

// botReading gathers one bot's sessions into its status.
type botReading struct {
	id      string
	now     time.Time
	stale   time.Duration
	st      model.BotStatus
	times   botTimes
	started time.Time      // the earliest start of the running sessions
	lastEnd time.Time      // the newest end of the others
	current *model.Session // the running session that reported last

	lastMessage   string
	lastMessageAt time.Time
}

// session folds one session into the bot's reading.
func (r *botReading) session(s *model.Session) {
	r.helpersEnded(s)
	r.said(s)
	// A session that waits for its own running helper reports nothing
	// itself meanwhile (on a real team a session's last report was ten
	// minutes old while its sub-agent worked): it is not stale.
	fresh := s.Running && (r.now.Sub(s.Updated) <= r.stale || helping(s))
	if s.Running && !fresh {
		r.st.Stale = true
	}
	if !fresh {
		r.over(s)
		return
	}
	if !s.Started.IsZero() && (r.started.IsZero() || s.Started.Before(r.started)) {
		r.started = s.Started
	}
	if r.current == nil || s.Updated.After(r.current.Updated) {
		r.current = s
	}
	r.helpers(s)
}

func (r *botReading) helpersEnded(s *model.Session) {
	for i, h := range s.Helpers {
		if !h.Running && !h.Ended.IsZero() {
			r.times.helperEnded[helperView(r.id, s, i, h, r.now).ID] = h.Ended
		}
	}
}

// said keeps the newest last message of the bot's sessions.
func (r *botReading) said(s *model.Session) {
	at := s.Ended
	if s.Running || at.IsZero() {
		at = s.Updated
	}
	if s.LastMessage != "" && !at.Before(r.lastMessageAt) {
		r.lastMessage, r.lastMessageAt = s.LastMessage, at
	}
}

// over notes when a session's real work ended: the end of its last turn,
// never a bare update (those move without work). A stale session stopped at
// its last report. Sources that cannot tell the end leave Ended zero; their
// update time is the best guess.
func (r *botReading) over(s *model.Session) {
	end := s.Ended
	if s.Running || end.IsZero() {
		end = s.Updated
	}
	if end.After(r.lastEnd) && !end.After(r.now) {
		r.lastEnd = end
	}
}

// helpers counts and lists the running helpers of a fresh session.
func (r *botReading) helpers(s *model.Session) {
	for i, h := range s.Helpers {
		if !h.Running {
			continue
		}
		r.st.Helpers++
		if len(r.st.HelperInfo) < maxHelpers && h.Description != "" {
			r.st.HelperInfo = append(r.st.HelperInfo, redact.Line(h.Description, helperMax))
		}
		if len(r.st.HelperList) < model.MaxHelperList {
			r.st.HelperList = append(r.st.HelperList, helperView(r.id, s, i, h, r.now))
		}
	}
}

// decide gives the status its state and since when. p is the bot's status at
// the previous reading (zero when there was none).
func (r *botReading) decide(bo *model.BotObservation, q *openQuestions, p model.BotStatus) {
	st := &r.st
	var since time.Time
	switch {
	case r.current != nil:
		since = r.working(p)
	case len(q.whom[r.id]) > 0:
		st.State = model.StateWaiting
		others := q.whom[r.id]
		sort.Slice(others, func(i, j int) bool { return q.order[others[i]] < q.order[others[j]] })
		st.WaitingFor = others
		since = q.since[r.id]
	default:
		since = r.sleeping(bo, p)
	}
	// A time nothing tells is never made up (it is not when the program or
	// the page first saw the bot): the page then shows the state word alone.
	if since.IsZero() && st.SinceUnknown == "" {
		st.SinceUnknown = model.SinceNone
	}
	st.Since = tptr(since)
	if st.State != model.StateWorking {
		st.Helpers, st.HelperInfo, st.HelperList = 0, []string{}, []model.HelperView{}
	}
}

// working marks the status working and returns since when the current
// running streak began: the earliest start of its running sessions, or
// earlier when the bot was already working at the previous reading (one
// session took over from another, or a turn followed the last one without a
// pause).
func (r *botReading) working(p model.BotStatus) time.Time {
	r.st.State = model.StateWorking
	r.st.Stale = false
	r.st.Activity = redact.Line(r.current.Activity, activityMax)
	since := r.started
	if p.State == model.StateWorking && p.Since != nil && (since.IsZero() || p.Since.Before(since)) {
		since = *p.Since
	}
	return since
}

// sleeping marks the status sleeping and returns since when its last real
// work ended. While the source has not read all it comes from (after the
// start), it is not known: a time from what was read so far may be too old.
func (r *botReading) sleeping(bo *model.BotObservation, p model.BotStatus) time.Time {
	r.st.State = model.StateSleeping
	if bo.LastActivePending {
		r.st.SinceUnknown = model.SincePending
		return time.Time{}
	}
	since := later(bo.LastActive, r.lastEnd)
	if since.After(r.now) {
		since = r.now
	}
	if since.IsZero() && p.State == model.StateSleeping && p.Since != nil {
		since = *p.Since
	}
	return since
}

// describeBot adds a bot's texts and jobs.
func describeBot(st *model.BotStatus, bo *model.BotObservation, lastMessage string) {
	said := bo.LastSaid
	if said == "" {
		said = lastMessage
	}
	st.LastSaid = redact.Line(said, saidMax)
	for _, n := range bo.Notes {
		if len(st.Notes) == maxNotes {
			break
		}
		if n = redact.Line(n, noteMax); n != "" {
			st.Notes = append(st.Notes, n)
		}
	}
	for _, j := range bo.Jobs {
		st.Jobs = append(st.Jobs, model.JobView{
			Name:       redact.Line(j.Name, 60),
			Schedule:   humanize.Schedule(redact.Line(j.Schedule, 80)),
			Enabled:    j.Enabled,
			LastRun:    tptr(j.LastRun),
			LastResult: redact.Line(j.LastResult, 80),
			NextRun:    tptr(j.NextRun),
		})
	}
}

// helping reports whether a session has a running helper.
func helping(s *model.Session) bool {
	for _, h := range s.Helpers {
		if h.Running {
			return true
		}
	}
	return false
}

func countStates(status map[string]model.BotStatus) model.Counts {
	var c model.Counts
	for _, s := range status {
		c.Total++
		c.Helpers += s.Helpers
		switch s.State {
		case model.StateWorking:
			c.Working++
		case model.StateWaiting:
			c.Waiting++
		case model.StateSleeping:
			c.Sleeping++
		default:
			c.Unknown++
		}
	}
	return c
}

func botOrder(cfg *config.Config) map[string]int {
	m := make(map[string]int, len(cfg.Bots))
	for i, b := range cfg.Bots {
		m[b.ID] = i
	}
	return m
}

// botViews lists the configured bots as the interface draws them, each
// with its whole look under the theme th.
func botViews(cfg *config.Config, th *theme.Theme, live map[string]string) []model.BotView {
	parent := map[string]string{}
	for _, b := range cfg.Bots {
		parent[b.ID] = b.Parent
	}
	depth := func(id string) int {
		d := 0
		for p := parent[id]; p != "" && d <= len(cfg.Bots); p = parent[p] {
			d++
		}
		return d
	}
	out := make([]model.BotView, len(cfg.Bots))
	for i, b := range cfg.Bots {
		item := cfg.ItemOf(b, th)
		emblem, mark := lookParts(cfg, b, th, item)
		out[i] = model.BotView{
			ID:          b.ID,
			Name:        displayName(b, live),
			Parent:      b.Parent,
			Depth:       depth(b.ID),
			Role:        redact.Line(b.Role, 40),
			Description: redact.Line(b.Description, 300),
			Model:       redact.Line(b.Model, 80),
			Character:   config.EffectiveCharacter(b),
			Item:        item,
			Emblem:      emblem,
			Mark:        mark,
			Team:        config.TeamOf(b),
			Project:     b.Project,
			Box:         config.BoxOf(b),
			Side:        b.Side,
		}
	}
	return out
}

// lookParts splits a bot's look into the project's emblem (the main shape of
// its small icon) and the role's mark (the badge on its corner): the
// emblem is the first part of the look when the bot's project has one from
// the theme; the mark is what is left (the first part of it).
func lookParts(cfg *config.Config, b config.Bot, th *theme.Theme, item string) (emblem, mark string) {
	parts := strings.Split(item, config.ItemSeparator)
	if item == "" {
		return "", ""
	}
	if b.Project != "" && b.Item == "" {
		if e, ok := th.Emblem(cfg.EmblemOf(b)); ok && parts[0] == e {
			emblem, parts = e, parts[1:]
		}
	}
	if len(parts) > 0 {
		mark = parts[0]
	}
	return emblem, mark
}

// displayName is the name shown for a bot: its current name in the data
// source (live, by bot id), else the configured name, else the id.
func displayName(b config.Bot, live map[string]string) string {
	if n := live[b.ID]; n != "" {
		return n
	}
	if n := strings.TrimSpace(b.Name); n != "" {
		return redact.Line(n, 64)
	}
	return redact.Line(b.ID, 64)
}
