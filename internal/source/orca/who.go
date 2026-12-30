package orca

import (
	"strings"

	"agentmonitor/internal/config"
)

// Who is who: the configured bots as Orca knows them, by name and id.

// whoIsWho matches the configured bots with what Orca knows: the index of
// names and ids, which bots Orca knows, and each one's Orca name.
func (s *Source) whoIsWho(cfg *config.Config, idents map[string]identity) (*index, map[string]bool, map[string]string) {
	ps := s.ps
	ix := newIndex(cfg, idents)
	roster := ps.OtherBots
	if len(roster) == 0 {
		roster = s.roster
	}
	haveRoster := len(ps.OtherBots) > 0 || s.haveRoster
	known := map[string]bool{}
	orcaName := map[string]string{} // bot id -> orca name
	for _, r := range roster {
		if id := ix.byRoster(r); id != "" {
			known[id] = true
			orcaName[id] = string(r.Name)
			ix.addOrcaID(string(r.ID), id)
			// The bot's current name in Orca also names it in workspaces
			// and mail from now on, whatever it was called before.
			ix.addCurrentName(string(r.Name), id)
		}
	}
	for _, w := range ps.Worktrees {
		if id := ix.byName(string(w.Bot)); id != "" {
			known[id] = true
			if orcaName[id] == "" {
				orcaName[id] = string(w.Bot)
			}
		}
	}
	if !haveRoster {
		for id, idn := range idents {
			if idn.Name != "" {
				known[id] = true
			}
		}
	}
	return ix, known, orcaName
}

// noteChatBots lists the known bots whose chats can be read, and whether
// the chats of any of them never answered since the start.
func (s *Source) noteChatBots(cfg *config.Config, known map[string]bool, orcaName map[string]string) {
	s.chatBots = s.chatBots[:0]
	for _, b := range cfg.Bots {
		if name := orcaName[b.ID]; name != "" && known[b.ID] && botNameRe.MatchString(name) {
			s.chatBots = append(s.chatBots, chatBot{b.ID, name})
		}
	}
	for id := range s.chatsNow {
		readable := false
		for _, cb := range s.chatBots {
			readable = readable || cb.id == id
		}
		if !readable {
			delete(s.chatsNow, id) // its chats cannot be read
		}
	}
	s.chatsMissing = false
	for _, cb := range s.chatBots {
		if s.unread(cb.name) {
			s.chatsMissing = true
			break
		}
	}
}

// identities reads bot.json of every configured bot and drops the watches
// of bots that left the configuration.
func (s *Source) identities(cfg *config.Config) map[string]identity {
	s.ensureFolders(cfg)
	out := map[string]identity{}
	for _, b := range cfg.Bots {
		if id, ok := s.folders[b.ID].botIdentity(); ok {
			out[b.ID] = id
		}
	}
	return out
}

// ensureFolders keeps a folder watch for every configured bot (reading
// nothing) and drops those of bots that left the configuration.
func (s *Source) ensureFolders(cfg *config.Config) {
	keep := map[string]bool{}
	for _, b := range cfg.Bots {
		keep[b.ID] = true
		dir := cfg.BotFolder(b)
		if w := s.folders[b.ID]; w == nil || w.dir != dir {
			s.folders[b.ID] = &folderWatch{dir: dir}
		}
	}
	for id := range s.folders {
		if !keep[id] {
			delete(s.folders, id)
		}
	}
}

// index maps Orca's names and ids to configured bot ids.
type index struct {
	names  map[string]string // lower-case name -> bot id
	orcaID map[string]string // orca bot id (bot.json "id") -> bot id
}

func norm(s string) string { return strings.ToLower(strings.TrimSpace(s)) }

func newIndex(cfg *config.Config, idents map[string]identity) *index {
	ix := &index{names: map[string]string{}, orcaID: map[string]string{}}
	add := func(name, id string) {
		if k := norm(name); k != "" {
			if _, taken := ix.names[k]; !taken {
				ix.names[k] = id
			}
		}
	}
	// bot.json names win over configured names, which win over ids.
	for _, b := range cfg.Bots {
		add(idents[b.ID].Name, b.ID)
		ix.addOrcaID(idents[b.ID].ID, b.ID)
	}
	for _, b := range cfg.Bots {
		add(b.Name, b.ID)
	}
	for _, b := range cfg.Bots {
		add(b.ID, b.ID)
	}
	return ix
}

func (ix *index) byName(name string) string { return ix.names[norm(name)] }

// byRoster finds the configured bot an entry of Orca's bot list is: by the
// id in the bot's bot.json (which a rename in Orca does not change), else
// by name.
func (ix *index) byRoster(r rosterEntry) string {
	if k := norm(string(r.ID)); k != "" {
		if id := ix.orcaID[k]; id != "" {
			return id
		}
	}
	return ix.byName(string(r.Name))
}

// addCurrentName makes Orca's current name of a bot find it, taking the
// name over from nobody but the bot itself.
func (ix *index) addCurrentName(name, id string) {
	if k := norm(name); k != "" {
		ix.names[k] = id
	}
}

func (ix *index) addOrcaID(orcaID, id string) {
	if k := norm(orcaID); k != "" {
		if _, taken := ix.orcaID[k]; !taken {
			ix.orcaID[k] = id
		}
	}
}
