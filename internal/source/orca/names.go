package orca

import (
	"context"
	"strings"

	"agentmonitor/internal/config"
)

// CurrentNames asks Orca (the read-only "bot list" command, once) for its
// bots and returns, by configured bot id, the name Orca gives each one.
// Bots are matched exactly as the running source matches them: by the id in
// the bot's bot.json, else by name. A bot Orca does not list is absent from
// the result. It is meant for "agent-monitor check" and never runs while a
// page is served.
func CurrentNames(ctx context.Context, cfg *config.Config) (map[string]string, error) {
	return currentNames(ctx, cfg, execRunner{})
}

func currentNames(ctx context.Context, cfg *config.Config, r Runner) (map[string]string, error) {
	var bl botListResult
	if err := newSource(cfg.OrcaCommand(), r).runInto(ctx, argsBotList(), &bl); err != nil {
		return nil, err
	}
	idents := map[string]identity{}
	for _, b := range cfg.Bots {
		if id, _, err := readBotJSON(cfg.BotFolder(b)); err == nil {
			idents[b.ID] = id
		}
	}
	ix := newIndex(cfg, idents)
	names := map[string]string{}
	for _, e := range bl.Bots {
		if id := ix.byRoster(e); id != "" && names[id] == "" && strings.TrimSpace(string(e.Name)) != "" {
			names[id] = string(e.Name)
		}
	}
	return names, nil
}
