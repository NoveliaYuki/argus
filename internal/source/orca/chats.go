package orca

import (
	"context"
	"sort"
	"strings"
	"sync"
	"time"
)

// The chats of the bots: what each last did and said.

// chatNext is when a bot's chats are due: every hour, at once after a run
// of its scheduled job, sooner while some mail sender is unknown.
func (s *Source) chatNext(id, name string) time.Time {
	sc := s.sched["chats:"+norm(name)]
	if sc == nil {
		return time.Time{}
	}
	next := sc.next
	if sc.failures == 0 {
		if s.wantChats {
			if soon := next.Add(chatsSoon - chatsEvery); soon.Before(next) {
				next = soon
			}
		}
		if s.chatsNow[id] {
			next = time.Time{}
		}
	}
	return next
}

// readChats reads up to max due bots' chat lists, one after another, the
// bots whose chats never answered since the start first. A chat's id is
// the session id of that conversation, which helps resolving mail senders.
// It runs in the slow lane without the source's lock, which it takes only
// to decide and to keep each answer.
func (s *Source) readChats(ctx context.Context, max int, now time.Time) {
	type cand struct {
		bot    chatBot
		unread bool
		next   time.Time
	}
	s.mu.Lock()
	var due []cand
	for _, cb := range s.chatBots {
		next := s.chatNext(cb.id, cb.name)
		if now.Before(next) {
			continue
		}
		due = append(due, cand{cb, s.unread(cb.name), next})
	}
	s.mu.Unlock()
	sort.SliceStable(due, func(i, j int) bool {
		if due[i].unread != due[j].unread {
			return due[i].unread
		}
		return due[i].next.Before(due[j].next)
	})
	for i, c := range due {
		if i == max || !s.roomFor(ctx) {
			break
		}
		s.readChatsOf(ctx, c.bot, now)
	}
}

// readUnread reads the chats of every known bot that never answered since
// the start and is due (an idle bot's "since" comes from them; one that
// failed is due again after its back-off), side by side, chatsAtOnce at a
// time. It starts none after chatsFirstFor, or when the reading's deadline
// leaves no room; those left are read by the next reading (startupDue).
// It reports how many it ran and how many were due. It runs in the slow
// lane without the source's lock.
func (s *Source) readUnread(ctx context.Context, now time.Time) (ran, due int) {
	s.mu.Lock()
	var bots []chatBot
	for _, cb := range s.chatBots {
		if s.unread(cb.name) && !now.Before(s.chatNext(cb.id, cb.name)) {
			bots = append(bots, cb)
		}
	}
	s.mu.Unlock()
	began := time.Now()
	slots := make(chan struct{}, chatsAtOnce)
	var wg sync.WaitGroup
	for _, cb := range bots {
		slots <- struct{}{}
		if time.Since(began) > chatsFirstFor || !s.roomFor(ctx) {
			break
		}
		ran++
		wg.Add(1)
		go func(cb chatBot) {
			defer wg.Done()
			defer func() { <-slots }()
			s.readChatsOf(ctx, cb, now)
		}(cb)
	}
	wg.Wait()
	return ran, len(bots)
}

// readChatsOf reads one bot's chat list and keeps the answer: its last
// activity (every chat counts, except Orca's own suggestion runs), what it
// last said, and its chat ids. A bot whose chats never answered is asked
// again soon (unreadRetry), others after the usual back-off. It takes the
// source's lock only to keep the answer.
func (s *Source) readChatsOf(ctx context.Context, c chatBot, now time.Time) {
	key := "chats:" + norm(c.name)
	var cr chatsResult
	err := s.runInto(ctx, argsBotChats(c.name), &cr)
	s.mu.Lock()
	defer s.mu.Unlock()
	retry := retryFirst
	if s.unread(c.name) {
		retry = unreadRetry
	}
	if err == nil {
		ci := &chatInfo{read: now}
		for _, ch := range cr.Chats {
			sid := strings.TrimSpace(string(ch.ID))
			if sid != "" {
				if _, ok := s.sessions[sid]; !ok {
					s.sessions[sid] = seenBot{bot: c.id, seen: now}
				}
			}
			// Every chat counts (automation runs and mail-started
			// chats too), except Orca's own suggestion runs.
			if _, sug := s.suggestions[sid]; sug && sid != "" {
				continue
			}
			t := ch.LastActivityAt.Time
			if t.After(ci.lastActive) {
				ci.lastActive = t
			}
			if string(ch.LastSaid) != "" && t.After(ci.lastSaidAt) {
				ci.lastSaid, ci.lastSaidAt = string(ch.LastSaid), t
			}
		}
		s.chats[norm(c.name)] = ci
	}
	s.doneRetry(key, now, chatsEvery, retry, err)
	s.note(partChats, key, now, err)
	delete(s.chatsNow, c.id)
}
