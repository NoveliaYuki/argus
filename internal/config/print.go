package config

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"strings"

	"agentmonitor/internal/redact"
	"agentmonitor/internal/theme"
)

// Effective returns a copy of c with every default filled in, so that
// printing it shows exactly what the program uses. Every bot's item is its
// whole look under the theme t (Config.ItemOf), so the printed file can be
// read back and looks the same.
func Effective(c *Config, t *theme.Theme) *Config {
	out := *c
	if out.Theme == (ThemeSetting{}) {
		out.Theme.Builtin = theme.BuiltinDefault
	}
	out.Port = c.EffectivePort()
	out.UI.Theme = c.UITheme()
	out.Source = effectiveSource(c)
	out.PRDrafts.StaleFetchHours = c.StaleFetchHours()
	out.Expenses.FallbackFXRate = c.ExpensesFallbackFXRate()
	enabled := c.ContainersEnabled()
	out.Containers.Enabled = &enabled
	record := c.ActivityLogRecord()
	days := c.ActivityLogDays()
	out.ActivityLog = ActivityLog{Record: &record, Days: &days, MaxMB: c.ActivityLogMaxMB()}
	rosterOn := c.RosterOn()
	out.Roster.Enabled = &rosterOn
	out.MailPhrases = c.Phrases()
	out.AuthorAliases = c.NormalizedAuthorAliases()
	out.AuthorMarks = c.NormalizedAuthorMarks()
	out.Teams = nil
	colors := map[string]string{}
	for _, t := range c.EffectiveTeams() {
		colors[t.Key] = t.Color
		if !t.Project {
			out.Teams = append(out.Teams, Team{Key: t.Key, Label: t.Label, Color: t.Color})
		}
	}
	out.Projects = nil
	for _, p := range c.Projects {
		out.Projects = append(out.Projects, effectiveProject(p, colors[p.Key]))
	}
	out.Bots = effectiveBots(c, t)
	return &out
}

func effectiveSource(c *Config) Source {
	s := c.Source
	s.Kind = c.SourceKind()
	if s.BotsDir == "" {
		s.BotsDir = DefaultBotsDir
	}
	if s.OrcaCommand == "" {
		s.OrcaCommand = DefaultOrcaCommand
	}
	s.Seed = c.Seed()
	s.StaleAfterMinutes = c.StaleAfterMinutes()
	s.RefreshSeconds = c.RefreshSeconds()
	return s
}

// effectiveProject fills in a project and its parts, which take what they
// leave out from the project; color is its team's.
func effectiveProject(p Project, color string) Project {
	if p.Label == "" {
		p.Label = p.Key
	}
	if p.Color == "" {
		p.Color = color
	}
	var parts []Part
	for _, part := range p.Parts {
		if part.Label == "" {
			part.Label = part.Key
		}
		if part.Color == "" {
			part.Color = p.Color
		}
		if part.Emblem == "" {
			part.Emblem = p.Emblem
		}
		parts = append(parts, part)
	}
	p.Parts = parts
	return p
}

func effectiveBots(c *Config, t *theme.Theme) []Bot {
	out := make([]Bot, len(c.Bots))
	for i, b := range c.Bots {
		b.Character = EffectiveCharacter(b)
		b.Item = c.ItemOf(b, t)
		if b.Folder == "" {
			b.Folder = b.ID
		}
		out[i] = b
	}
	return out
}

// Scrubbed renders the effective configuration (looks under the theme t)
// as indented JSON with every text value passed through redaction and the
// home folder shown as "~".
func Scrubbed(c *Config, t *theme.Theme) ([]byte, error) {
	eff := Effective(c, t)
	home, _ := os.UserHomeDir()
	scrubValue(reflect.ValueOf(eff).Elem(), home)
	return json.MarshalIndent(eff, "", "  ")
}

func scrubValue(v reflect.Value, home string) {
	switch v.Kind() {
	case reflect.Pointer:
		if !v.IsNil() {
			scrubValue(v.Elem(), home)
		}
	case reflect.Struct:
		for i := 0; i < v.NumField(); i++ {
			if v.Type().Field(i).IsExported() {
				scrubValue(v.Field(i), home)
			}
		}
	case reflect.Slice:
		for i := 0; i < v.Len(); i++ {
			scrubValue(v.Index(i), home)
		}
	case reflect.Map:
		for _, k := range v.MapKeys() {
			if v.MapIndex(k).Kind() == reflect.String {
				v.SetMapIndex(k, reflect.ValueOf(scrubString(v.MapIndex(k).String(), home)))
			}
		}
	case reflect.String:
		if v.CanSet() {
			v.SetString(scrubString(v.String(), home))
		}
	}
}

func scrubString(s, home string) string {
	if home != "" && len(home) > 1 {
		if s == home {
			s = "~"
		} else if strings.HasPrefix(s, home+string(filepath.Separator)) || strings.HasPrefix(s, home+"/") {
			s = "~" + s[len(home):]
		}
	}
	return redact.String(s)
}
