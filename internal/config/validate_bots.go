package config

import (
	"fmt"
	"strings"
)

// The bots of a settings file: each one's own fields, then the tree they
// form, then the teams they name.

func botWhere(i int, b Bot) string {
	if b.Name != "" {
		return fmt.Sprintf("bots[%d] (%q)", i, b.Name)
	}
	if b.ID != "" {
		return fmt.Sprintf("bots[%d] (%q)", i, b.ID)
	}
	return fmt.Sprintf("bots[%d]", i)
}

// botIDs are the ids taken so far: as written, and in lower case, since two
// that differ only in case are one.
type botIDs struct{ exact, lower map[string]int }

func validateBots(c *Config, ps *Problems) {
	if len(c.Bots) == 0 {
		ps.add("bots", "the list is empty; describe at least one bot")
		return
	}
	if len(c.Bots) > maxBots {
		ps.add("bots", fmt.Sprintf("has %d bots; at most %d are supported", len(c.Bots), maxBots))
	}
	ids := botIDs{map[string]int{}, map[string]int{}}
	for i, b := range c.Bots {
		w := botWhere(i, b)
		checkBotID(w, i, b, ids, ps)
		checkBotTexts(w, b, ps)
		checkBotNames(w, b, ps)
		checkBotFolder(w, b.Folder, ps)
	}
	checkParents(c, ids.exact, ps)
	checkRoots(c.Bots, ps)
	checkLoops(c, ids.exact, ps)
}

func checkBotID(w string, i int, b Bot, ids botIDs, ps *Problems) {
	switch {
	case b.ID == "":
		ps.add(w+".id", "is missing")
	case !idRe.MatchString(b.ID):
		ps.add(w+".id", fmt.Sprintf("%q may only use letters, digits, '.', '-' and '_', start with a letter or digit, and be at most 64 characters", b.ID))
	default:
		if j, dup := ids.lower[strings.ToLower(b.ID)]; dup {
			ps.add(w+".id", fmt.Sprintf("%q is already used by bots[%d]; every bot needs its own id", b.ID, j))
			return
		}
		ids.lower[strings.ToLower(b.ID)] = i
		ids.exact[b.ID] = i
	}
}

// checkBotTexts checks the free text of a bot.
func checkBotTexts(w string, b Bot, ps *Problems) {
	// The name is optional: the orca source shows the name Orca gives the
	// bot, and this one is only a fallback.
	if strings.TrimSpace(b.Name) != "" {
		checkText(w+".name", b.Name, maxName, ps)
	}
	if b.Role != "" {
		checkText(w+".role", b.Role, maxRole, ps)
	}
	if b.Description != "" {
		checkText(w+".description", b.Description, maxDescription, ps)
	}
	if b.Model != "" {
		checkText(w+".model", b.Model, maxModel, ps)
	}
}

// checkBotNames checks the fields of a bot that name something: its look,
// its side and its team.
func checkBotNames(w string, b Bot, ps *Problems) {
	if b.Character != "" && !tokenRe.MatchString(b.Character) {
		ps.add(w+".character", fmt.Sprintf("%q must be a short lower-case name like \"slime\"", b.Character))
	}
	if b.Item != "" {
		checkItem(w+".item", b.Item, ps)
	}
	if b.Side != "" && b.Side != "left" && b.Side != "right" {
		ps.add(w+".side", fmt.Sprintf("%q must be \"left\" or \"right\"", b.Side))
	}
	if b.Team != "" && !teamKeyRe.MatchString(b.Team) {
		ps.add(w+".team", fmt.Sprintf("%q must be a short lower-case key like \"core\"", b.Team))
	}
}

func checkBotFolder(w, f string, ps *Problems) {
	switch {
	case f == "":
	case strings.ContainsAny(f, "\x00\n\r"):
		ps.add(w+".folder", "contains a line break or a zero byte")
	case isFullPath(f):
	case strings.ContainsAny(f, `/\`) || f == "." || f == "..":
		ps.add(w+".folder", fmt.Sprintf("%q must be a folder name inside the bots folder, or a full path", f))
	}
}

// checkParents checks that every parent named is another bot of the file.
func checkParents(c *Config, ids map[string]int, ps *Problems) {
	for i, b := range c.Bots {
		switch {
		case b.Parent == "":
		case b.Parent == b.ID:
			ps.add(botWhere(i, b)+".parent", "a bot cannot be its own parent")
		default:
			if _, ok := ids[b.Parent]; !ok {
				ps.add(botWhere(i, b)+".parent", fmt.Sprintf("%q is not the id of a bot in this file", b.Parent))
			}
		}
	}
}

// checkRoots checks that exactly one bot is at the top of the tree.
func checkRoots(bots []Bot, ps *Problems) {
	var roots []string
	for _, b := range bots {
		if b.Parent == "" {
			roots = append(roots, fmt.Sprintf("%q", b.ID))
		}
	}
	switch {
	case len(roots) == 0:
		ps.add("bots", "no bot is at the top of the tree; exactly one bot must have no parent")
	case len(roots) > 1:
		ps.add("bots", fmt.Sprintf("%d bots have no parent (%s); exactly one bot may be at the top of the tree", len(roots), strings.Join(roots, ", ")))
	}
}

// checkLoops reports each loop of parents once.
func checkLoops(c *Config, ids map[string]int, ps *Problems) {
	reported := map[string]bool{}
	for i, b := range c.Bots {
		seen := map[string]bool{b.ID: true}
		cur := b.Parent
		for steps := 0; cur != "" && steps <= len(c.Bots); steps++ {
			if seen[cur] {
				if !reported[cur] {
					reported[cur] = true
					ps.add(botWhere(i, b)+".parent", "the parents form a loop; follow the parent settings upward and one bot comes back around")
				}
				break
			}
			seen[cur] = true
			j, ok := ids[cur]
			if !ok {
				break
			}
			cur = c.Bots[j].Parent
		}
	}
}

// checkItem checks a bot's item: one short lower-case name, or up to
// MaxItems of them joined by ItemSeparator, each named once. The names
// themselves are open: one the theme does not have shows nothing.
func checkItem(where, item string, ps *Problems) {
	names := strings.Split(item, ItemSeparator)
	seen := map[string]bool{}
	for _, n := range names {
		if !tokenRe.MatchString(n) {
			ps.add(where, fmt.Sprintf("%q must be a short lower-case name like \"hat\" or \"party-hat\", or up to %d such names joined by %q like \"hat+lantern\"", item, MaxItems, ItemSeparator))
			return
		}
		if seen[n] {
			ps.add(where, fmt.Sprintf("%q names %q twice; name each item once", item, n))
			return
		}
		seen[n] = true
	}
	if len(names) > MaxItems {
		ps.add(where, fmt.Sprintf("%q combines %d items; a mascot wears at most %d at once", item, len(names), MaxItems))
	}
}

func validateTeams(c *Config, ps *Problems) {
	used := map[string]bool{}
	for _, b := range c.Bots {
		if b.Team != "" {
			used[b.Team] = true
		}
		// A key that is also a project is reported once, under projects.
		if b.Project != "" {
			used[b.Project] = true
		}
	}
	seen := map[string]bool{}
	for i, t := range c.Teams {
		w := fmt.Sprintf("teams[%d]", i)
		if t.Key != "" {
			w = fmt.Sprintf("teams[%d] (%q)", i, t.Key)
		}
		switch {
		case t.Key == "":
			ps.add(w+".key", "is missing")
		case !teamKeyRe.MatchString(t.Key):
			ps.add(w+".key", fmt.Sprintf("%q must be a short lower-case key like \"core\"", t.Key))
		case seen[t.Key]:
			ps.add(w+".key", fmt.Sprintf("%q is listed twice", t.Key))
		case !used[t.Key]:
			ps.add(w+".key", fmt.Sprintf("%q is not used by any bot (set \"team\": %q on its bots, or remove this entry)", t.Key, t.Key))
		}
		seen[t.Key] = true
		if t.Label != "" {
			checkText(w+".label", t.Label, maxLabel, ps)
		}
		if t.Color != "" && !colorRe.MatchString(t.Color) {
			ps.add(w+".color", fmt.Sprintf("%q must be a colour like \"#4fd1c5\"", t.Color))
		}
	}
}
