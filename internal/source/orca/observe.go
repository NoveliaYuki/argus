package orca

import (
	"slices"
	"strings"
	"time"

	"agentmonitor/internal/config"
	"agentmonitor/internal/model"
)

// The observation of a reading, put together from everything read so far.

// observe puts the observation together from everything read so far.
// statusRead: this reading read the status.
func (s *Source) observe(cfg *config.Config, idents map[string]identity, statusRead, resume bool, now time.Time) *model.Observation {
	ix, known, orcaName := s.whoIsWho(cfg, idents)

	sessions := s.sessionsFrom(s.ps.Worktrees, ix, now)
	s.holdVanished(sessions, statusRead, resume, now)
	s.busy = anyRunning(sessions)

	mails := s.readMail(ix, now)
	jobs := s.jobsFor(ix)
	runs := s.runsFor(ix)
	s.noteRunsWanted(ix, now)
	s.noteChatBots(cfg, known, orcaName)
	s.nameBots(cfg, orcaName)

	// A bot whose chats never answered since the start: its last activity
	// is not known yet (its newest chat may be newer than anything else).
	unread := map[string]bool{}
	for _, cb := range s.chatBots {
		unread[cb.id] = s.unread(cb.name)
	}
	obs := &model.Observation{At: now, Bots: map[string]model.BotObservation{}, Mails: mails}
	lastSent := lastSentBy(mails, now)
	for _, b := range cfg.Bots {
		bo := model.BotObservation{Known: known[b.ID], Name: orcaName[b.ID]}
		bo.Sessions = sessions[b.ID]
		bo.Jobs = jobs[b.ID]
		bo.Runs = runs[b.ID]
		s.sayActivity(&bo, orcaName[b.ID], lastSent[b.ID], now)
		bo.LastActivePending = unread[b.ID]
		if len(bo.Sessions) > 0 || bo.LastActive.After(time.Time{}) {
			// A bot with sessions or activity is known to Orca.
			bo.Known = true
		}
		obs.Bots[b.ID] = bo
	}
	// Files last: nothing after this can fail, so happenings are reported
	// exactly once.
	s.scanFolders(cfg, obs)
	return obs
}

// anyRunning reports whether a session or a helper runs.
func anyRunning(sessions map[string][]model.Session) bool {
	for _, list := range sessions {
		for _, ss := range list {
			if ss.Running || slices.ContainsFunc(ss.Helpers, func(h model.Helper) bool { return h.Running }) {
				return true
			}
		}
	}
	return false
}

// readMail maps the inbox to mail between bots. A handle that cannot be
// resolved makes the chat lists be read again soon, once (at the next
// reading that reads chats): some handles never resolve (sessions of no
// bot). Not when this reading has just read every bot's chats (the first
// one): reading them again cannot help.
func (s *Source) readMail(ix *index, now time.Time) []model.Mail {
	mails, unresolved := s.mailsFrom(s.inbox.Messages, ix, now)
	fresh := s.chatsReadAt(now)
	for _, h := range unresolved {
		if _, tried := s.triedHandle[h]; !tried {
			s.wantChats = s.wantChats || !fresh
			s.triedHandle[h] = now
		}
	}
	for h, t := range s.triedHandle {
		if now.Sub(t) > mailMemory {
			delete(s.triedHandle, h)
		}
	}
	return mails
}

// nameBots keeps each bot's display name, for WatchHealth.
func (s *Source) nameBots(cfg *config.Config, orcaName map[string]string) {
	clear(s.botNames)
	for _, b := range cfg.Bots {
		s.botNames[b.ID] = b.Name
		if n := orcaName[b.ID]; n != "" {
			s.botNames[b.ID] = n
		}
	}
}

// lastSentBy is when each bot last sent mail, up to now.
func lastSentBy(mails []model.Mail, now time.Time) map[string]time.Time {
	out := map[string]time.Time{}
	for _, m := range mails {
		if m.Time.After(out[m.From]) && !m.Time.After(now) {
			out[m.From] = m.Time
		}
	}
	return out
}

// sayActivity fills in when a bot was last active and, when its chats hold
// newer words than its sessions, what it last said. name is the bot's name
// in Orca, sent when it last sent mail.
func (s *Source) sayActivity(bo *model.BotObservation, name string, sent, now time.Time) {
	last := sent
	var msgAt time.Time
	for _, ss := range bo.Sessions {
		// The end of a finished turn is real work; a running session's
		// times are the collector's business (working, or stale).
		if !ss.Ended.After(now) && ss.Ended.After(last) {
			last = ss.Ended
		}
		if at := saidAt(ss); ss.LastMessage != "" && at.After(msgAt) {
			msgAt = at
		}
	}
	if ci := s.chats[strings.ToLower(name)]; ci != nil && name != "" {
		if !ci.lastActive.After(now) && ci.lastActive.After(last) {
			last = ci.lastActive
		}
		if ci.lastSaid != "" && ci.lastSaidAt.After(msgAt) {
			bo.LastSaid = ci.lastSaid
		}
	}
	bo.LastActive = last
}

// scanFolders adds what happened in the bots' folders, and their notes.
func (s *Source) scanFolders(cfg *config.Config, obs *model.Observation) {
	for _, b := range cfg.Bots {
		w := s.folders[b.ID]
		if w == nil {
			continue
		}
		obs.Happenings = append(obs.Happenings, w.scan(b.ID)...)
		if bo, ok := obs.Bots[b.ID]; ok {
			bo.Notes = append([]string(nil), w.notes...)
			obs.Bots[b.ID] = bo
		}
	}
}

// saidAt is when a session's last message was said: the end of its last
// turn, or its last report while it runs.
func saidAt(ss model.Session) time.Time {
	if ss.Running || ss.Ended.IsZero() {
		return ss.Updated
	}
	return ss.Ended
}
