package usagesys

import (
	"strings"
	"testing"
)

// A ledger's row of the project under its old name, beside those of the bot.
func oldNameDoc(project string) map[string]any {
	row := func(bot, name, kind string, n float64) map[string]any {
		return map[string]any{"day": "2026-12-19", "bot": bot, "name": name, "kind": kind, "input": n}
	}
	return map[string]any{"rows": []any{
		row("Lumen-worker", "Argus", "bot", 10),
		row("project:"+project, project, "project", 5),
		row("project:other-thing", "other-thing", "project", 2),
	}}
}

func TestTheProjectsOldNameIsJoinedToItsBot(t *testing.T) {
	known := []Known{{ID: "lumen", Name: "Argus", Folder: "/x/Lumen-worker"}}
	for _, project := range []string{"agent-monitor", "Agent-Monitor", "Argus"} {
		for what, k := range map[string][]Known{"known": known, "not known": nil} {
			named, _ := nameSources(oldNameDoc(project), k, nil)
			rows, _ := ParseRows(named, []string{"2026-12-19"})
			if len(rows) != 2 || rows[0].Bot != "Argus" || rows[0].Kind != "bot" || rows[0].Input != 15 || rows[1].Bot != "other-thing" {
				t.Errorf("%s, bot %s, the running week: %+v", project, what, rows)
			}
		}
	}
}

func TestASavedWeekHasOneNameForTheProject(t *testing.T) {
	doc := oldNameDoc("agent-monitor")
	doc["top_bots"] = []any{
		map[string]any{"bot": "Lumen-worker", "name": "Argus", "kind": "bot", "tokens": 10.0},
		map[string]any{"bot": "project:agent-monitor", "name": "agent-monitor", "kind": "project", "tokens": 5.0},
	}
	doc["other_bots_tokens"], doc["week_used"] = 2.0, 17.0
	for _, detail := range []bool{true, false} {
		u := parseWeekUsage(doc, detail, crew{})
		if len(u.TopBots) != 1 && !detail {
			t.Fatalf("top bots of the list: %s", asJSON(t, u.TopBots))
		}
		if u.TopBots[0].Name != "Argus" || *u.TopBots[0].Tokens != 15 || *u.WeekUsed != 17 || strings.Contains(asJSON(t, u), "agent-monitor") {
			t.Errorf("detail %v: %s", detail, asJSON(t, u))
		}
		if !detail {
			continue
		}
		all := *u.OtherBotsTokens
		for _, b := range u.TopBots {
			all += *b.Tokens
		}
		if len(u.Rows) != 2 || u.Rows[0].Name != "Argus" || u.Rows[0].Input != 15 || all != 17 {
			t.Errorf("rows and the rest: %s", asJSON(t, u))
		}
	}
}

func TestOnlyTheOldNameItselfIsRenamed(t *testing.T) {
	for _, project := range []string{"agent-monitor-2", "my-agent-monitor", "agent monitor", "agent-monitor\u202e"} {
		named, _ := nameSources(oldNameDoc(project), nil, nil)
		rows, _ := ParseRows(named, []string{"2026-12-19"})
		// By their tokens: a name that may not be shown is one of the other folders.
		by := map[int64]string{}
		for _, r := range rows {
			by[r.Input] = r.Bot
		}
		if len(rows) != 3 || by[10] != "Argus" || by[5] == "" || by[5] == "Argus" {
			t.Errorf("%q beside the bot's row: %+v", project, rows)
		}
	}
}
