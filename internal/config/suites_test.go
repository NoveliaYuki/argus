package config

import "testing"

func suitesConfig(s string) string {
	return `{"version":1,"source":{"kind":"demo"},"suites":` + s + `,"bots":[{"id":"a","name":"A"}]}`
}

func TestSuitesSettings(t *testing.T) {
	c, err := Parse([]byte(suitesConfig(`{"dir":"~/q","command":"/opt/tools/queue"}`)))
	if err != nil || c.SuitesCommand() != "/opt/tools/queue" || c.SuitesDir() == "~/q" {
		t.Fatalf("%v %+v", err, c.Suites)
	}
	for name, s := range map[string]string{
		"relative dir": `{"dir":"q"}`, "relative command": `{"command":"q"}`,
		"shell symbols": `{"command":"/opt/q; rm x"}`, "a folder": `{"command":"/opt/q/"}`, "unknown": `{"folder":"/x"}`,
	} {
		if _, err := Parse([]byte(suitesConfig(s))); err == nil {
			t.Errorf("%s: want a problem", name)
		}
	}
	run, _ := Parse([]byte(suitesConfig(`{}`)))
	re, _ := Parse([]byte(suitesConfig(`{"dir":"/x/y","command":"/x/t"}`)))
	if m, _ := Merge(run, re); m.Suites.Dir != "/x/y" || m.Suites.Command != "/x/t" {
		t.Fatalf("applies at once: %+v", m.Suites)
	}
}
