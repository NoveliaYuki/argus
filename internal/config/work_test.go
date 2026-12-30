package config

import (
	"reflect"
	"strings"
	"testing"
)

func TestWorkDefaults(t *testing.T) {
	c := mustParse(t, minimal)
	if c.WorkInterval() != 5 || c.WorkTimeout() != 10 {
		t.Errorf("defaults: interval %d timeout %d", c.WorkInterval(), c.WorkTimeout())
	}
}

func TestWorkSettingsParse(t *testing.T) {
	c := mustParse(t, `{"version":1,"bots":[{"id":"a","name":"A"}],"work":{"command":["asys","status","--json"],"interval":9,"timeout":30,"answer_command":["/opt/asys","answer","{task}","{option}","{words}"]}}`)
	if c.WorkInterval() != 9 || c.WorkTimeout() != 30 || !reflect.DeepEqual(c.Work.Command, []string{"asys", "status", "--json"}) {
		t.Errorf("work: %+v", c.Work)
	}
	if got := c.Work.AnswerCommand; len(got) != 5 || got[0] != "/opt/asys" {
		t.Errorf("answer command: %q", got)
	}
	c = mustParse(t, `{"version":1,"bots":[{"id":"a","name":"A"}],"work":{"file":"~/state/status.json"}}`)
	if c.Work.File != "~/state/status.json" {
		t.Errorf("file: %+v", c.Work)
	}
}

func TestWorkProblems(t *testing.T) {
	const head = `{"version":1,"bots":[{"id":"a","name":"A"}],"work":`
	long := strings.Repeat("a", MaxWorkArgLen+1)
	for name, c := range map[string]struct{ work, want string }{
		"both":              {`{"command":["asys"],"file":"/tmp/s.json"}`, "both command and file"},
		"relative file":     {`{"file":"state.json"}`, "work.file"},
		"empty program":     {`{"command":[" ","x"]}`, "work.command[0]"},
		"newline in arg":    {`{"command":["asys","a\nb"]}`, "work.command[1]"},
		"long arg":          {`{"command":["asys","` + long + `"]}`, "work.command[1]"},
		"no task":           {`{"answer_command":["asys","{option}"]}`, "{task}"},
		"no option":         {`{"answer_command":["asys","{task}"]}`, "{option}"},
		"interval too big":  {`{"interval":99999}`, "work.interval"},
		"interval negative": {`{"interval":-1}`, "work.interval"},
		"timeout too big":   {`{"timeout":1000}`, "work.timeout"},
		"unknown key":       {`{"cmd":["asys"]}`, "cmd"},
		"command a string":  {`{"command":"asys status"}`, "command"},
	} {
		_, err := Parse([]byte(head + c.work + `}`))
		if err == nil || !strings.Contains(err.Error(), c.want) {
			t.Errorf("%s: want a problem naming %q, got %v", name, c.want, err)
		}
	}
}

func TestWorkChangeNeedsARestart(t *testing.T) {
	a := mustParse(t, minimal)
	b := mustParse(t, `{"version":1,"bots":[{"id":"hub","name":"Hub"},{"id":"spoke","name":"Spoke","parent":"hub"}],"work":{"interval":9}}`)
	_, restart := Merge(a, b)
	found := false
	for _, r := range restart {
		found = found || r == "work"
	}
	if !found {
		t.Errorf("a changed work section is not listed as needing a restart: %v", restart)
	}
}

func TestWorkAsysSettings(t *testing.T) {
	c := mustParse(t, minimal)
	if c.AsysConfigured() || c.AsysTimeout() != 15 {
		t.Errorf("defaults: %v %d", c.AsysConfigured(), c.AsysTimeout())
	}
	c = mustParse(t, `{"version":1,"bots":[{"id":"a","name":"A"}],"work":{"asys":{"bin":"/opt/asys/bin/asys","env":{"ASYS_HOME":"~/state","ASYS_PYTHON":"/usr/bin/python3"},"timeout":30}}}`)
	if !c.AsysConfigured() || c.AsysTimeout() != 30 || c.Work.Asys.Bin != "/opt/asys/bin/asys" {
		t.Errorf("asys: %+v", c.Work.Asys)
	}
	env := c.AsysEnv()
	if env["ASYS_PYTHON"] != "/usr/bin/python3" || strings.HasPrefix(env["ASYS_HOME"], "~") || !strings.HasSuffix(env["ASYS_HOME"], "/state") {
		t.Errorf("env: %v", env)
	}
}

func TestWorkAsysProblems(t *testing.T) {
	const head = `{"version":1,"bots":[{"id":"a","name":"A"}],"work":{"asys":`
	for name, c := range map[string]struct{ asys, want string }{
		"relative bin":  {`{"bin":"asys"}`, "work.asys.bin"},
		"newline bin":   {`{"bin":"/a\nb"}`, "work.asys.bin"},
		"env no bin":    {`{"env":{"ASYS_HOME":"/x"}}`, "work.asys.bin"},
		"bad env name":  {`{"bin":"/a","env":{"PATH":"/x"}}`, "work.asys.env.PATH"},
		"lower env":     {`{"bin":"/a","env":{"ASYS_home":"/x"}}`, "work.asys.env.ASYS_home"},
		"env newline":   {`{"bin":"/a","env":{"ASYS_HOME":"a\nb"}}`, "work.asys.env.ASYS_HOME"},
		"timeout big":   {`{"bin":"/a","timeout":500}`, "work.asys.timeout"},
		"unknown key":   {`{"bin":"/a","shell":true}`, "shell"},
		"too many envs": {`{"bin":"/a","env":{"ASYS_A":"1","ASYS_B":"1","ASYS_C":"1","ASYS_D":"1","ASYS_E":"1","ASYS_F":"1","ASYS_G":"1","ASYS_H":"1","ASYS_I":"1"}}`, "more than 8"},
	} {
		_, err := Parse([]byte(head + c.asys + `}}`))
		if err == nil || !strings.Contains(err.Error(), c.want) {
			t.Errorf("%s: want a problem naming %q, got %v", name, c.want, err)
		}
	}
}
