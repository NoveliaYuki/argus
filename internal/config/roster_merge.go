package config

import "strings"

// rosterMerge puts the bots of a roster into a copy of a configuration.
type rosterMerge struct {
	out      Config
	top      string
	projects map[string]Project
	// have are the ids of the configuration and known also those of the
	// roster bots to add, rbyID the roster's bots; all by lower-case id.
	have, known map[string]bool
	rbyID       map[string]rosterBot
	after       map[string]string // lead id (lower case) -> the last bot placed after it
}

// applyRoster returns the configuration with the roster's bots added. It
// never changes c. A bot the configuration lists (same id, in any case)
// stays as written there; the roster only adds the bots the configuration
// lacks. A roster bot of a lead's group (its own `project`, its `group`, or
// a parent that has a project) takes that lead's project and part, hangs
// under the top bot as the bots of a project do and stands right after the
// lead's other bots; any other roster bot hangs under its roster parent
// (the top bot when that is unknown). The look keys of the roster are not
// read. When the merged setup would not be valid, nothing is added and the
// returned info says why.
func applyRoster(c *Config, rd *rosterData) (*Config, RosterInfo) {
	if rd == nil || len(rd.bots) == 0 {
		return c, RosterInfo{}
	}
	m := newRosterMerge(c)
	added := parentsFirst(m.accept(rd.bots))
	if len(added) == 0 {
		return c, RosterInfo{}
	}
	for _, rb := range added {
		m.add(rb)
	}
	if ps := Validate(&m.out, nil); len(ps) > 0 {
		return c, RosterInfo{Note: "the roster's bots could not be added to the setup (" + ps[0].String() + ")"}
	}
	return &m.out, RosterInfo{Added: len(added)}
}

func newRosterMerge(c *Config) *rosterMerge {
	m := &rosterMerge{
		out: *c, top: c.Root(), projects: map[string]Project{},
		have: map[string]bool{}, known: map[string]bool{},
		rbyID: map[string]rosterBot{}, after: map[string]string{},
	}
	m.out.Bots = append([]Bot(nil), c.Bots...)
	for _, b := range c.Bots {
		m.have[strings.ToLower(b.ID)] = true
		m.known[strings.ToLower(b.ID)] = true
	}
	for _, p := range c.Projects {
		m.projects[p.Key] = p
	}
	return m
}

// accept notes the roster's bots and returns those the configuration lacks:
// the first of each valid id.
func (m *rosterMerge) accept(bots []rosterBot) []rosterBot {
	var out []rosterBot
	for _, rb := range bots {
		k := strings.ToLower(rb.id)
		if _, dup := m.rbyID[k]; dup || !idRe.MatchString(rb.id) {
			continue
		}
		m.rbyID[k] = rb
		if !m.have[k] {
			out = append(out, rb)
			m.known[k] = true
		}
	}
	return out
}

// byID finds a bot among those in the setup so far.
func (m *rosterMerge) byID(id string) (Bot, bool) {
	for _, b := range m.out.Bots {
		if strings.EqualFold(b.ID, id) {
			return b, true
		}
	}
	return Bot{}, false
}

// lead finds the bot, among those in the setup so far, whose project the
// roster bot shares: its group, else one up its parent chain in the roster.
func (m *rosterMerge) lead(rb rosterBot) (Bot, bool) {
	if rb.group != "" {
		if b, ok := m.byID(rb.group); ok && b.Project != "" {
			return b, true
		}
	}
	cur := rb.parent
	for steps := 0; cur != "" && steps <= len(m.rbyID); steps++ {
		if b, ok := m.byID(cur); ok && b.Project != "" {
			return b, true
		}
		next, ok := m.rbyID[strings.ToLower(cur)]
		if !ok {
			break
		}
		cur = next.parent
	}
	return Bot{}, false
}

// parentOf is the roster parent when it ends up in the setup and its chain
// does not come back to the bot; else the top bot.
func (m *rosterMerge) parentOf(rb rosterBot) string {
	cur, seen := rb.parent, map[string]bool{strings.ToLower(rb.id): true}
	for cur != "" {
		k := strings.ToLower(cur)
		if seen[k] || !m.known[k] {
			return m.top
		}
		seen[k] = true
		next, ok := m.rbyID[k]
		if !ok || m.have[k] {
			break // a bot of the configuration: its chain is valid
		}
		cur = next.parent
	}
	if rb.parent == "" {
		return m.top
	}
	return rb.parent
}

// botOf is what a roster bot says of itself.
func botOf(rb rosterBot) Bot {
	b := Bot{
		ID: rb.id, Name: oneLine(rb.name, maxName), Role: oneLine(rb.role, maxRole),
		Description: oneLine(rb.description, maxDescription), Model: oneLine(rb.model, maxModel),
	}
	if rb.side == "left" || rb.side == "right" {
		b.Side = rb.side
	}
	if f := rb.folder; f != "" && validRosterFolder(f) {
		b.Folder = f
	}
	return b
}

// add puts one roster bot into the setup, in its place in the tree and in
// the list.
func (m *rosterMerge) add(rb rosterBot) {
	b := botOf(rb)
	at := -1
	if l, ok := m.lead(rb); ok {
		b.Project, b.Part, b.Parent, b.Side = l.Project, l.Part, m.top, ""
		at = m.behind(l.ID)
		m.after[strings.ToLower(l.ID)] = b.ID
	} else if p, ok := m.projects[rb.project]; ok && rb.project != "" && partFits(p, rb.part) {
		b.Project, b.Part, b.Parent, b.Side = p.Key, rb.part, m.top, ""
		at = m.behindProject(p.Key, rb.part)
	} else {
		b.Parent = m.parentOf(rb)
	}
	if at < 0 || at > len(m.out.Bots) {
		m.out.Bots = append(m.out.Bots, b)
		return
	}
	m.out.Bots = append(m.out.Bots[:at], append([]Bot{b}, m.out.Bots[at:]...)...)
}

// behind is the place after a lead and the bots already placed after it (-1:
// the end).
func (m *rosterMerge) behind(lead string) int {
	anchor := lead
	if last, ok := m.after[strings.ToLower(lead)]; ok {
		anchor = last
	}
	at := -1
	for i, x := range m.out.Bots {
		if x.ID == anchor {
			at = i + 1
		}
	}
	return at
}

// behindProject is the place after the last bot of a project's part (-1: the
// end).
func (m *rosterMerge) behindProject(project, part string) int {
	at := -1
	for i, x := range m.out.Bots {
		if x.Project == project && x.Part == part {
			at = i + 1
		}
	}
	return at
}
