package config

import (
	"encoding/json"
	"path/filepath"
	"strings"
	"testing"
)

// activityLog: the history file is on by
// default with 365 days and 20 MB (days 0: by size only), its limits are checked, printed, in the
// schema and applied on a reload; switching it needs a restart.

func TestActivityLogSettings(t *testing.T) {
	const bots = `"bots":[{"id":"a","name":"A"}]`
	c := mustParse(t, `{"version":1,`+bots+`}`)
	if !c.ActivityLogRecord() || c.ActivityLogDays() != 365 || c.ActivityLogMaxMB() != 20 {
		t.Errorf("defaults: %v %d %d", c.ActivityLogRecord(), c.ActivityLogDays(), c.ActivityLogMaxMB())
	}
	c = mustParse(t, `{"version":1,"activityLog":{"record":false,"days":7,"maxMB":2},`+bots+`}`)
	if c.ActivityLogRecord() || c.ActivityLogDays() != 7 || c.ActivityLogMaxMB() != 2 {
		t.Errorf("read: %v %d %d", c.ActivityLogRecord(), c.ActivityLogDays(), c.ActivityLogMaxMB())
	}
	if c := mustParse(t, `{"version":1,"activityLog":{"days":0},`+bots+`}`); c.ActivityLogDays() != 0 {
		t.Errorf("days 0 (by size only) read as %d", c.ActivityLogDays())
	}
	for _, bad := range []string{"3651", "-1"} {
		expectProblem(t, `{"version":1,"activityLog":{"days":`+bad+`},`+bots+`}`, "activityLog.days", "from 0 to 3650")
	}
	for _, bad := range []string{"0", "201"} {
		expectProblem(t, `{"version":1,"activityLog":{"maxMB":`+bad+`},`+bots+`}`, "activityLog.maxMB", "from 1 to 200")
	}
	expectProblem(t, `{"version":1,"activityLog":{"keep":true},`+bots+`}`, "activityLog", "keep")
	expectProblem(t, `{"version":1,"activityLog":{"record":"no"},`+bots+`}`, "activityLog.record", "")
}

func TestActivityLogPrintedAndInTheSchema(t *testing.T) {
	c := mustParse(t, `{"version":1,"bots":[{"id":"a","name":"A"}]}`)
	e := Effective(c, nil)
	if e.ActivityLog.Record == nil || !*e.ActivityLog.Record || e.ActivityLog.Days == nil || *e.ActivityLog.Days != 365 || e.ActivityLog.MaxMB != 20 {
		t.Errorf("printed: %+v", e.ActivityLog)
	}
	var schema map[string]any
	if err := json.Unmarshal(SchemaJSON(), &schema); err != nil {
		t.Fatal(err)
	}
	al, ok := schema["properties"].(map[string]any)["activityLog"].(map[string]any)
	if !ok || al["additionalProperties"] != false {
		t.Fatalf("schema: %v", al)
	}
	props := al["properties"].(map[string]any)
	if d := props["days"].(map[string]any); d["default"] != float64(365) || d["minimum"] != float64(0) || d["maximum"] != float64(3650) {
		t.Errorf("schema days: %v", d)
	}
}

func TestActivityLogReload(t *testing.T) {
	run := mustParse(t, `{"version":1,"bots":[{"id":"a","name":"A"}]}`)
	next := mustParse(t, `{"version":1,"activityLog":{"days":3,"maxMB":1},"bots":[{"id":"a","name":"A"}]}`)
	m, restart := Merge(run, next)
	if len(restart) != 0 || m.ActivityLogDays() != 3 || m.ActivityLogMaxMB() != 1 {
		t.Errorf("limits: %d %d, restart %v", m.ActivityLogDays(), m.ActivityLogMaxMB(), restart)
	}
	off := mustParse(t, `{"version":1,"activityLog":{"record":false},"bots":[{"id":"a","name":"A"}]}`)
	m, restart = Merge(run, off)
	if strings.Join(restart, ",") != "activityLog.record" || !m.ActivityLogRecord() {
		t.Errorf("switching the record off: restart %v, on %v", restart, m.ActivityLogRecord())
	}
}

func TestActivityLogPath(t *testing.T) {
	dir := filepath.Join("some", "folder")
	for cfg, want := range map[string]string{
		"config.json": "activity-log.jsonl",
		"team.json":   "team.activity-log.jsonl",
		"studio":      "studio.activity-log.jsonl",
	} {
		if got := ActivityLogPath(filepath.Join(dir, cfg)); got != filepath.Join(dir, want) {
			t.Errorf("%s: %s, want %s", cfg, got, filepath.Join(dir, want))
		}
	}
}
