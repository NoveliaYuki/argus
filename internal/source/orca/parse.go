package orca

import (
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"
)

// The JSON shapes of the orca commands, as far as this source uses them.
// docs/DATA-SOURCES.md describes them. Unknown fields are ignored; missing
// ones stay zero, so new or older orca versions never break the reading.

// envelope is the outer object of every --json answer.
type envelope struct {
	OK     *bool           `json:"ok"`
	Result json.RawMessage `json:"result"`
	Error  json.RawMessage `json:"error"`
}

// decode unwraps the envelope into v.
func decode(data []byte, v any) error {
	var env envelope
	if err := json.Unmarshal(data, &env); err != nil {
		return fmt.Errorf("unexpected output (not JSON): %w", err)
	}
	if env.OK != nil && !*env.OK {
		return fmt.Errorf("orca reported a problem: %s", errorText(env.Error))
	}
	if len(env.Result) == 0 || string(env.Result) == "null" {
		return errors.New("unexpected output (no result)")
	}
	if err := json.Unmarshal(env.Result, v); err != nil {
		return fmt.Errorf("unexpected output: %w", err)
	}
	return nil
}

func errorText(raw json.RawMessage) string {
	var s string
	if json.Unmarshal(raw, &s) == nil && s != "" {
		return s
	}
	var o struct {
		Message string `json:"message"`
		Code    string `json:"code"`
	}
	if json.Unmarshal(raw, &o) == nil {
		if o.Message != "" {
			return o.Message
		}
		if o.Code != "" {
			return o.Code
		}
	}
	return "unknown error"
}

// millis is a time in milliseconds since 1970 (orca's number timestamps).
// It also accepts an RFC 3339 string and null.
type millis struct{ time.Time }

// UnmarshalJSON reads a time in any of the forms orca writes; anything
// else is the zero time.
func (m *millis) UnmarshalJSON(b []byte) error {
	s := strings.TrimSpace(string(b))
	if s == "null" || s == "" {
		m.Time = time.Time{}
		return nil
	}
	if s[0] == '"' {
		var str string
		if err := json.Unmarshal(b, &str); err != nil {
			return nil
		}
		m.Time = parseTime(str)
		return nil
	}
	var f float64
	if err := json.Unmarshal(b, &f); err != nil || f <= 0 {
		m.Time = time.Time{}
		return nil
	}
	m.Time = time.UnixMilli(int64(f)).UTC()
	return nil
}

func parseTime(s string) time.Time {
	s = strings.TrimSpace(s)
	for _, layout := range []string{time.RFC3339Nano, "2006-01-02 15:04:05", "2006-01-02T15:04:05"} {
		if t, err := time.Parse(layout, s); err == nil {
			return t.UTC()
		}
	}
	return time.Time{}
}

// text accepts a string, null, or anything else (kept as compact JSON text
// only when it is a string; other values become "").
type text string

// UnmarshalJSON reads a string and takes any other value as "".
func (t *text) UnmarshalJSON(b []byte) error {
	var s string
	if json.Unmarshal(b, &s) == nil {
		*t = text(s)
		return nil
	}
	*t = ""
	return nil
}

// psResult is the answer of `orca worktree ps --json --since <window>`.
type psResult struct {
	Worktrees []psWorktree  `json:"worktrees"`
	OtherBots []rosterEntry `json:"otherBots"`
}

type psWorktree struct {
	WorktreeID       text      `json:"worktreeId"`
	ParentWorktreeID text      `json:"parentWorktreeId"`
	Bot              botRef    `json:"bot"`
	BotHome          bool      `json:"botHome"`
	LastActivityAt   millis    `json:"lastActivityAt"`
	Agents           []psAgent `json:"agents"`
}

// botRef is the "bot" field of a workspace: a name, null, or (defensively)
// an object with a name.
type botRef string

// UnmarshalJSON reads either form of the field.
func (r *botRef) UnmarshalJSON(b []byte) error {
	var s string
	if json.Unmarshal(b, &s) == nil {
		*r = botRef(s)
		return nil
	}
	var o struct {
		Name string `json:"name"`
	}
	if json.Unmarshal(b, &o) == nil {
		*r = botRef(o.Name)
		return nil
	}
	*r = ""
	return nil
}

// psAgent is an agent row of a workspace. The same shape decodes the
// entries of an agent's "children" list, which carry their own fields:
// kind ("agent" for a sub-agent, "command" for a background shell command),
// membership ("live" while it belongs to the running agent, "settled" once
// it finished and only lingers in the list), id, name, description (what it
// was asked), firstObservedAt (when it started) and settledAt (when it
// finished).
type psAgent struct {
	Kind            text   `json:"kind"`
	Membership      text   `json:"membership"`
	ID              text   `json:"id"`
	Name            text   `json:"name"`
	Description     text   `json:"description"`
	FirstObservedAt millis `json:"firstObservedAt"`
	SettledAt       millis `json:"settledAt"`

	PaneKey              text `json:"paneKey"`
	ParentPaneKey        text `json:"parentPaneKey"`
	OrcaSessionID        text `json:"orcaSessionId"`
	State                text `json:"state"`
	AgentType            text `json:"agentType"`
	TaskTitle            text `json:"taskTitle"`
	DisplayName          text `json:"displayName"`
	LastAssistantMessage text `json:"lastAssistantMessage"`
	// Prompt is what the session was asked. Only its first words are ever
	// looked at, to recognise Orca's own suggestion runs (see
	// isSuggestion); it is never kept or shown.
	Prompt              text         `json:"prompt"`
	ToolName            text         `json:"toolName"`
	ToolInput           text         `json:"toolInput"`
	StateStartedAt      millis       `json:"stateStartedAt"`
	UpdatedAt           millis       `json:"updatedAt"`
	Children            []psAgent    `json:"children"`
	SubagentObservation text         `json:"subagentObservation"`
	Subagents           []psSubagent `json:"subagents"`
	Activity            struct {
		Status text `json:"status"`
		Title  text `json:"title"`
	} `json:"activity"`
}

type psSubagent struct {
	ID          text   `json:"id"`
	State       text   `json:"state"`
	AgentType   text   `json:"agentType"`
	Description text   `json:"description"`
	StartedAt   millis `json:"startedAt"`
}

// rosterEntry is a bot as "worktree ps" (otherBots) and "bot list" report it.
type rosterEntry struct {
	ID   text `json:"id"`
	Name text `json:"name"`
}

// botListResult is the answer of `orca bot list --json`.
type botListResult struct {
	Bots []rosterEntry `json:"bots"`
}

// chatsResult is the answer of `orca bot chats --bot <name> --json`.
type chatsResult struct {
	Bot   text `json:"bot"`
	Chats []struct {
		ID             text   `json:"id"`
		LastActivityAt millis `json:"lastActivityAt"`
		LastSaid       text   `json:"lastSaid"`
		Closed         bool   `json:"closed"`
	} `json:"chats"`
}

// inboxResult is the answer of `orca orchestration inbox --json --full --limit <n>`.
type inboxResult struct {
	Messages []inboxMessage `json:"messages"`
}

type inboxMessage struct {
	ID         text            `json:"id"`
	FromHandle text            `json:"from_handle"`
	ToHandle   text            `json:"to_handle"`
	Subject    text            `json:"subject"`
	Body       text            `json:"body"`
	Type       text            `json:"type"`
	ThreadID   text            `json:"thread_id"`
	Payload    json.RawMessage `json:"payload"`
	CreatedAt  millis          `json:"created_at"`

	// verdict is the review verdict found in Body when the message was
	// kept (see mergeInbox); the body itself is not kept.
	verdict string
}

// payloadSender reads the sender's bot name that orca puts into the
// payload of bot mail ({"botRequest":{"from":...}} or
// {"botAnswer":{"from":...}}). The payload is a JSON string holding JSON,
// or an object.
func payloadSender(raw json.RawMessage) string {
	if len(raw) == 0 {
		return ""
	}
	var s string
	if json.Unmarshal(raw, &s) == nil {
		raw = json.RawMessage(s)
	}
	var p struct {
		BotRequest struct {
			From string `json:"from"`
		} `json:"botRequest"`
		BotAnswer struct {
			From string `json:"from"`
		} `json:"botAnswer"`
	}
	if json.Unmarshal(raw, &p) != nil {
		return ""
	}
	if p.BotRequest.From != "" {
		return p.BotRequest.From
	}
	return p.BotAnswer.From
}

// automationsResult is the answer of `orca automations list --json`.
type automationsResult struct {
	Automations []automation `json:"automations"`
	Items       []struct {
		AutomationID text `json:"automationId"`
		UsageSummary struct {
			LastRunStatus text   `json:"lastRunStatus"`
			LastRunAt     millis `json:"lastRunAt"`
		} `json:"usageSummary"`
	} `json:"items"`
}

type automation struct {
	ID   text `json:"id"`
	Name text `json:"name"`
	Bot  struct {
		BotID text `json:"botId"`
	} `json:"bot"`
	RRule     text   `json:"rrule"`
	Schedule  text   `json:"schedule"`
	Enabled   *bool  `json:"enabled"`
	LastRunAt millis `json:"lastRunAt"`
	NextRunAt millis `json:"nextRunAt"`
}

// runsResult is the answer of `orca automations runs --id <id> --json`.
type runsResult struct {
	Runs []runEntry `json:"runs"`
	// NextCursor names the next (older) page when the history has more
	// than one answer holds; "" when it is all.
	NextCursor text `json:"nextCursor"`
}

type runEntry struct {
	ID          text            `json:"id"`
	RunNumber   json.RawMessage `json:"runNumber"`
	Status      text            `json:"status"`
	CreatedAt   millis          `json:"createdAt"`
	StartedAt   millis          `json:"startedAt"`
	FinishedAt  millis          `json:"finishedAt"`
	CompletedAt millis          `json:"completedAt"`
	EndedAt     millis          `json:"endedAt"`
	Error       json.RawMessage `json:"error"`
	ErrorText   text            `json:"errorMessage"`
	Reason      text            `json:"reason"`
}

// ended is when a run ended, or (unknown) began.
func (r runEntry) ended() time.Time {
	for _, t := range []millis{r.FinishedAt, r.CompletedAt, r.EndedAt, r.StartedAt, r.CreatedAt} {
		if !t.IsZero() {
			return t.Time
		}
	}
	return time.Time{}
}

// reason is why a run failed, as far as the answer says.
func (r runEntry) reason() string {
	if s := strings.TrimSpace(string(r.ErrorText)); s != "" {
		return s
	}
	var s string
	if json.Unmarshal(r.Error, &s) == nil && strings.TrimSpace(s) != "" {
		return strings.TrimSpace(s)
	}
	var o struct {
		Message text `json:"message"`
	}
	if json.Unmarshal(r.Error, &o) == nil && strings.TrimSpace(string(o.Message)) != "" {
		return strings.TrimSpace(string(o.Message))
	}
	return strings.TrimSpace(string(r.Reason))
}

// key identifies a run within its job: its id, else its number, else its
// creation time.
func (r runEntry) key() string {
	if id := strings.TrimSpace(string(r.ID)); id != "" {
		return id
	}
	if n := strings.Trim(strings.TrimSpace(string(r.RunNumber)), `"`); n != "" && n != "null" {
		return "n" + n
	}
	return fmt.Sprintf("t%d", r.CreatedAt.UnixMilli())
}
