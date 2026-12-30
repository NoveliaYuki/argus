package orca

import (
	"regexp"
	"sort"
	"strings"
	"time"

	"agentmonitor/internal/model"
)

// Mail between bots, from the inbox.

// verdictRe finds a review verdict in a mail body.
var verdictRe = regexp.MustCompile(`(?i)\bverdict\s*[:=]?\s*[*_]*\s*(approved?|send\s*back)\b`)

func verdictOf(body string) string {
	all := verdictRe.FindAllStringSubmatch(body, -1)
	if len(all) == 0 {
		return ""
	}
	if strings.HasPrefix(strings.ToLower(all[len(all)-1][1]), "approve") {
		return model.VerdictApprove
	}
	return model.VerdictSendBack
}

const sessionPrefix = "orca_session_id:"

// resolve turns a mail handle into a bot id: "bot:<Name>" by name, a
// session id through the workspaces seen so far.
func (s *Source) resolve(handle string, ix *index) (bot string, isSession bool) {
	h := strings.TrimSpace(handle)
	switch {
	case strings.HasPrefix(h, "bot:"):
		return ix.byName(h[len("bot:"):]), false
	case strings.HasPrefix(h, sessionPrefix):
		h = h[len(sessionPrefix):]
	}
	if h == "" {
		return "", false
	}
	if sb, ok := s.sessions[h]; ok {
		return sb.bot, true
	}
	return "", true
}

// mailsFrom maps the inbox to mail between configured bots. Bodies are only
// searched for a review verdict and then dropped. It also returns the
// session handles that could not be resolved.
func (s *Source) mailsFrom(msgs []inboxMessage, ix *index, now time.Time) ([]model.Mail, []string) {
	// Senders first, so that replies can find whom they answer even when
	// the question comes later in the list.
	from, unresolved := s.senders(msgs, ix, now)
	var out []model.Mail
	for i := range msgs {
		m := &msgs[i]
		id := string(m.ID)
		t := m.CreatedAt.Time
		if id == "" || t.IsZero() || from[i] == "" {
			continue
		}
		reply := string(m.ThreadID)
		if reply == id {
			reply = ""
		}
		to, isSession := s.resolve(string(m.ToHandle), ix)
		if to == "" && reply != "" {
			to = s.mailFrom[reply].bot
		}
		if to == "" {
			if isSession {
				unresolved = append(unresolved, string(m.ToHandle))
			}
			continue
		}
		if to == from[i] {
			continue
		}
		out = append(out, model.Mail{
			ID:      id,
			From:    from[i],
			To:      to,
			Subject: string(m.Subject),
			Type:    norm(string(m.Type)),
			Time:    t,
			ReplyTo: reply,
			Verdict: m.verdict,
		})
	}
	for id, sb := range s.mailFrom {
		if now.Sub(sb.seen) > mailMemory {
			delete(s.mailFrom, id)
		}
	}
	return out, unresolved
}

// senders finds the bot that sent each message ("" for none) and remembers
// it by message id.
func (s *Source) senders(msgs []inboxMessage, ix *index, now time.Time) (from, unresolved []string) {
	from = make([]string, len(msgs))
	for i := range msgs {
		m := &msgs[i]
		f, isSession := s.resolve(string(m.FromHandle), ix)
		if f == "" {
			f = ix.byName(payloadSender(m.Payload))
		}
		if f == "" && isSession {
			unresolved = append(unresolved, string(m.FromHandle))
		}
		from[i] = f
		if f != "" && m.ID != "" {
			s.mailFrom[string(m.ID)] = seenBot{bot: f, seen: now}
		}
	}
	return from, unresolved
}

// mergeInbox adds the messages of an inbox answer to the ones known,
// newest first: the newest InboxLimit, and beyond them what is younger
// than mailMemory (at most maxMailbox). Each message keeps only its review
// verdict of the body; the body itself is dropped here. It returns how
// many of the answer's messages were known already.
func (s *Source) mergeInbox(msgs []inboxMessage, now time.Time) int {
	known := 0
	for _, m := range msgs {
		id := string(m.ID)
		if id == "" {
			continue
		}
		m.verdict = verdictOf(string(m.Body))
		m.Body = ""
		if _, ok := s.mailbox[id]; ok {
			known++
		}
		s.mailbox[id] = m
	}
	list := make([]inboxMessage, 0, len(s.mailbox))
	for _, m := range s.mailbox {
		list = append(list, m)
	}
	sort.Slice(list, func(i, j int) bool {
		ti, tj := list[i].CreatedAt.Time, list[j].CreatedAt.Time
		if !ti.Equal(tj) {
			return ti.After(tj)
		}
		return list[i].ID > list[j].ID
	})
	cut := len(list)
	for i := InboxLimit; i < len(list); i++ {
		if i >= maxMailbox || now.Sub(list[i].CreatedAt.Time) > mailMemory {
			cut = i
			break
		}
	}
	for _, m := range list[cut:] {
		delete(s.mailbox, string(m.ID))
	}
	s.inbox.Messages = list[:cut]
	return known
}
