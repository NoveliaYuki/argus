package config

import (
	"fmt"
	"sort"
	"strings"

	"agentmonitor/internal/theme"
)

// validateProjects checks the projects list and the bots that name a
// project: every project is listed once and used, its bots hang directly
// under the top bot, have no bots under them, and name a part when the
// project is split into parts.
func validateProjects(c *Config, ps *Problems) {
	listed := checkProjectList(c, ps)
	ids := map[string]Bot{}
	for _, b := range c.Bots {
		ids[b.ID] = b
	}
	m := membership{listed: listed, ids: ids, top: c.Root()}
	for i, b := range c.Bots {
		if b.Project == "" {
			m.checkOutsider(botWhere(i, b), b, ps)
		} else {
			m.checkMember(botWhere(i, b), b, ps)
		}
	}
}

// projectUse is which project keys are taken by teams and which projects
// and parts ("project/part") the bots name.
type projectUse struct{ teams, projects, parts map[string]bool }

func useOfProjects(c *Config) projectUse {
	u := projectUse{map[string]bool{}, map[string]bool{}, map[string]bool{}}
	for _, t := range c.Teams {
		u.teams[t.Key] = true
	}
	for _, b := range c.Bots {
		if b.Project != "" {
			u.projects[b.Project] = true
			if b.Part != "" {
				u.parts[b.Project+"/"+b.Part] = true
			}
		}
	}
	return u
}

// checkProjectList checks the entries of projects and returns them by key.
func checkProjectList(c *Config, ps *Problems) map[string]Project {
	use := useOfProjects(c)
	listed := map[string]Project{}
	for i, p := range c.Projects {
		w := fmt.Sprintf("projects[%d]", i)
		if p.Key != "" {
			w = fmt.Sprintf("projects[%d] (%q)", i, p.Key)
		}
		_, twice := listed[p.Key]
		checkProjectKey(w, p.Key, twice, use, ps)
		if p.Key != "" && !twice {
			listed[p.Key] = p
		}
		shown{p.Label, p.About, p.Color, p.Emblem, p.Repos}.check(w, ps)
		validateParts(p, w, use.parts, ps)
	}
	return listed
}

func checkProjectKey(w, key string, twice bool, use projectUse, ps *Problems) {
	switch {
	case key == "":
		ps.add(w+".key", "is missing")
	case !teamKeyRe.MatchString(key):
		ps.add(w+".key", fmt.Sprintf("%q must be a short lower-case key like \"orchard\"", key))
	case twice:
		ps.add(w+".key", fmt.Sprintf("%q is listed twice", key))
	case use.teams[key]:
		ps.add(w+".key", fmt.Sprintf("%q is also listed under teams; a project is a team of its own, so list it only here", key))
	case !use.projects[key]:
		ps.add(w+".key", fmt.Sprintf("%q is not used by any bot (set \"project\": %q on its bots, or remove this entry)", key, key))
	}
}

// shown is what a project and a part of one both have for the page.
type shown struct {
	label, about, color, emblem string
	repos                       []string
}

func (s shown) check(w string, ps *Problems) {
	if s.label != "" {
		checkText(w+".label", s.label, maxLabel, ps)
	}
	if s.about != "" {
		checkText(w+".about", s.about, maxAbout, ps)
	}
	if s.color != "" && !colorRe.MatchString(s.color) {
		ps.add(w+".color", fmt.Sprintf("%q must be a colour like \"#4fd1c5\"", s.color))
	}
	if s.emblem != "" {
		checkEmblem(w+".emblem", s.emblem, ps)
	}
	if len(s.repos) > 50 {
		ps.add(w+".repos", "names more than 50 repositories")
	}
	for j, r := range s.repos {
		if !repoNameRe.MatchString(r) {
			ps.add(fmt.Sprintf("%s.repos[%d]", w, j), fmt.Sprintf("%q must be a repository as the drafts name it, \"owner/name\"", cutRunes(r, 60)))
		}
	}
}

// membership is what the bots are checked against: the listed projects, the
// bots by id and the top bot.
type membership struct {
	listed map[string]Project
	ids    map[string]Bot
	top    string
}

// checkOutsider checks a bot that names no project.
func (m membership) checkOutsider(w string, b Bot, ps *Problems) {
	if b.Part != "" {
		ps.add(w+".part", "is set, but the bot names no project; add \"project\" too, or leave out part")
	}
	if _, isProject := m.listed[b.Team]; b.Team != "" && isProject {
		ps.add(w+".team", fmt.Sprintf("%q is a project; write \"project\": %q instead of team", b.Team, b.Team))
	}
	if p, ok := m.ids[b.Parent]; ok && p.Project != "" {
		ps.add(w+".parent", fmt.Sprintf("%q belongs to project %q, and the bots of a project have no bots under them; hang this bot under the top bot", b.Parent, p.Project))
	}
}

// checkMember checks a bot of a project.
func (m membership) checkMember(w string, b Bot, ps *Problems) {
	if b.Team != "" {
		ps.add(w+".team", fmt.Sprintf("leave it out: a bot of a project belongs to the project's own team (%q)", b.Project))
	}
	p, ok := m.listed[b.Project]
	switch {
	case !teamKeyRe.MatchString(b.Project):
		ps.add(w+".project", fmt.Sprintf("%q must be a short lower-case key like \"orchard\"", b.Project))
		return
	case !ok:
		ps.add(w+".project", fmt.Sprintf("%q is not listed under projects; add {\"key\": %q, \"label\": ..., \"color\": ...} there", b.Project, b.Project))
		return
	}
	m.checkPlace(w, b, ps)
	checkBotPart(w, b, p, ps)
}

// checkPlace checks that a project's bot hangs directly under the top bot.
func (m membership) checkPlace(w string, b Bot, ps *Problems) {
	if b.Parent == "" {
		ps.add(w+".project", "the top bot stands above the projects; leave out project")
		return
	}
	parent, known := m.ids[b.Parent]
	switch {
	case !known || m.top == "" || b.Parent == m.top:
	case parent.Project != "":
		ps.add(w+".parent", fmt.Sprintf("%q belongs to project %q, and the bots of a project have no bots under them; a project's bots hang directly under the top bot (%q)", b.Parent, parent.Project, m.top))
	default:
		ps.add(w+".parent", fmt.Sprintf("is %q, but the bots of a project hang directly under the top bot; set \"parent\": %q", b.Parent, m.top))
	}
}

// validateParts checks the parts list of one project.
func validateParts(p Project, w string, usedPart map[string]bool, ps *Problems) {
	seen := map[string]bool{}
	for j, part := range p.Parts {
		pw := fmt.Sprintf("%s.parts[%d]", w, j)
		if part.Key != "" {
			pw = fmt.Sprintf("%s.parts[%d] (%q)", w, j, part.Key)
		}
		switch {
		case part.Key == "":
			ps.add(pw+".key", "is missing")
		case !teamKeyRe.MatchString(part.Key):
			ps.add(pw+".key", fmt.Sprintf("%q must be a short lower-case key like \"web\"", part.Key))
		case seen[part.Key]:
			ps.add(pw+".key", fmt.Sprintf("%q is listed twice in this project", part.Key))
		case p.Key != "" && !usedPart[p.Key+"/"+part.Key]:
			ps.add(pw+".key", fmt.Sprintf("%q is not used by any bot (set \"project\": %q and \"part\": %q on its bots, or remove this part)", part.Key, p.Key, part.Key))
		}
		seen[part.Key] = true
		shown{part.Label, part.About, part.Color, part.Emblem, part.Repos}.check(pw, ps)
	}
}

// checkEmblem checks the shape of a project's or part's emblem: a short
// lower-case name. Whether the theme offers it is checked against the pack
// (CheckEmblems), since the pack can change while the program runs.
func checkEmblem(where, emblem string, ps *Problems) {
	if !tokenRe.MatchString(emblem) {
		ps.add(where, fmt.Sprintf("%q must be a short lower-case name of an emblem the theme offers, like \"lantern\"", emblem))
	}
}

// CheckEmblems reports every project and part whose emblem the theme does
// not offer (its looks.emblems, or an alias of one). `agent-monitor check`
// prints them as problems; while the program runs they are a notice, and
// those bots wear no emblem.
func CheckEmblems(c *Config, t *theme.Theme) Problems {
	var ps Problems
	check := func(where, emblem string) {
		if emblem == "" || !tokenRe.MatchString(emblem) {
			return
		}
		if _, ok := t.Emblem(emblem); ok {
			return
		}
		name := "the theme"
		if t != nil {
			name = fmt.Sprintf("the theme %q", t.Name)
		}
		offered := t.EmblemNames()
		if len(offered) == 0 {
			ps.add(where, fmt.Sprintf("%q is not an emblem of %s, which offers none; leave emblem out or choose another theme", emblem, name))
			return
		}
		ps.add(where, fmt.Sprintf("%q is not an emblem of %s; choose one of: %s", emblem, name, strings.Join(offered, ", ")))
	}
	for i, p := range c.Projects {
		w := fmt.Sprintf("projects[%d] (%q)", i, p.Key)
		check(w+".emblem", p.Emblem)
		for j, part := range p.Parts {
			check(fmt.Sprintf("%s.parts[%d] (%q).emblem", w, j, part.Key), part.Emblem)
		}
	}
	return ps
}

// CheckDesigns reports every design the configuration names that the theme
// pack does not have: a project's or part's emblem
// (CheckEmblems) and each item of a bot's own look ("hat", or up to three
// joined by "+"; an alias of an item counts, "none" is no item). Each
// problem names the bot or project and the missing name, and lists the
// names the pack has. `agent-monitor check` fails on them, and a
// configuration reload with them is refused (the last good settings stay
// in use); a pack that stops having a name the configuration uses is a
// notice (those bots wear nothing for it).
func CheckDesigns(c *Config, t *theme.Theme) Problems {
	ps := CheckEmblems(c, t)
	name := "the theme"
	var offered []string
	if t != nil {
		name = fmt.Sprintf("the theme %q", t.Name)
		for n := range t.Items {
			offered = append(offered, n)
		}
		sort.Strings(offered)
	}
	for i, b := range c.Bots {
		if b.Item == "" {
			continue
		}
		w := fmt.Sprintf("bots[%d] (%q).item", i, b.ID)
		for _, item := range strings.Split(b.Item, ItemSeparator) {
			if item == NoItem || !tokenRe.MatchString(item) {
				continue
			}
			if _, ok := t.Item(item); ok {
				continue
			}
			if len(offered) == 0 {
				ps.add(w, fmt.Sprintf("%q is not an item of %s, which has none; leave item out or choose another theme", item, name))
				continue
			}
			ps.add(w, fmt.Sprintf("%q is not an item of %s; choose one of: %s (or \"none\")", item, name, strings.Join(offered, ", ")))
		}
	}
	return ps
}

// NoItem is the item name that means no item at all.
const NoItem = "none"

// checkBotPart checks a bot's part against its project's parts.
func checkBotPart(w string, b Bot, p Project, ps *Problems) {
	if len(p.Parts) == 0 {
		if b.Part != "" {
			ps.add(w+".part", fmt.Sprintf("project %q is not split into parts; leave out part (or give the project a \"parts\" list)", b.Project))
		}
		return
	}
	keys := make([]string, len(p.Parts))
	has := false
	for j, part := range p.Parts {
		keys[j] = part.Key
		has = has || part.Key == b.Part
	}
	switch {
	case b.Part == "":
		ps.add(w+".part", fmt.Sprintf("is missing; project %q is split into parts (%s), so name the one this bot belongs to", b.Project, strings.Join(keys, ", ")))
	case !has:
		ps.add(w+".part", fmt.Sprintf("%q is not a part of project %q (its parts: %s)", b.Part, b.Project, strings.Join(keys, ", ")))
	}
}
