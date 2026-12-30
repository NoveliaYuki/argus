package usagesys

import (
	"context"
	"strings"
	"testing"
)

func TestTheStatusSaysWhatIsUnavailable(t *testing.T) {
	s, _ := newLive(t, map[string]string{"status.json": `{"unavailable":{
	  "usage":"the usage cache is busy",
	  "memory_probe":"memory probe failing since 2026-12-18 (checks 5); ` + "`asys memory probe`" + ` shows the counts"}}`})
	v := s.SystemSources(context.Background())
	if len(v.Unavailable) != 2 || v.Unavailable[0].Name != "memory_probe" || v.Unavailable[1].Text != "the usage cache is busy" {
		t.Fatalf("unavailable: %+v", v.Unavailable)
	}
	if v.MemoryProbe != nil {
		t.Fatalf("a failing line alone is no test on record: %+v", v.MemoryProbe)
	}
}

func TestUnavailableRefusesOddShapes(t *testing.T) {
	for name, v := range map[string]any{
		"nothing":        nil,
		"a list":         []any{"memory_probe"},
		"a text":         "memory_probe",
		"odd values":     map[string]any{"usage": 3.0, "vault": nil, "tasks": []any{"x"}, "memory": map[string]any{}, "workers": ""},
		"hostile names":  map[string]any{"__proto__": "x", "<img src=x>": "x", "Usage": "x", strings.Repeat("a", 41): "x"},
		"hostile texts":  map[string]any{"usage": "a\u202eb", "vault": "a\x1b[31mb"},
		"direction turn": map[string]any{"memory_probe": "memory probe failing since 2026-12-18 (\u2066)"},
		"a token's name": map[string]any{"ghp_inventedonlyforthetest": "no answer"},
	} {
		if got := ParseUnavailable(v); got == nil || len(got) != 0 {
			t.Errorf("%s: %+v", name, got)
		}
	}
	long := ParseUnavailable(map[string]any{"usage": strings.Repeat("word ", 400)})
	if len(long) != 1 || len([]rune(long[0].Text)) > 500 {
		t.Errorf("a long text is cut: %+v", long)
	}
}

func TestTheStatusSaysTheLastMemoryTest(t *testing.T) {
	for name, c := range map[string]struct{ probe, want string }{
		"passed":              {`{"ok":true,"at":"2026-12-19T06:02:00Z","failed":[]}`, `{"ok":true,"at":"2026-12-19T06:02:00Z","failed":[]}`},
		"failed":              {`{"ok":false,"at":"2026-12-19T06:02:00Z","failed":[5,7],"note":"x"}`, `{"ok":false,"at":"2026-12-19T06:02:00Z","failed":[5,7]}`},
		"could not run":       {`{"ok":false,"at":"2026-12-19T06:02:00Z","failed":[]}`, `{"ok":false,"at":"2026-12-19T06:02:00Z","failed":[]}`},
		"null":                {`null`, `null`},
		"a text":              {`"passed"`, `null`},
		"a list":              {`[true]`, `null`},
		"empty":               {`{}`, `null`},
		"ok text":             {`{"ok":"true","at":"2026-12-19T06:02:00Z","failed":[]}`, `null`},
		"no ok":               {`{"at":"2026-12-19T06:02:00Z","failed":[]}`, `null`},
		"no time":             {`{"ok":true,"failed":[]}`, `null`},
		"a hostile time":      {`{"ok":true,"at":"<img src=x>","failed":[]}`, `null`},
		"a time that is none": {`{"ok":true,"at":"2026-13-45T00:00:00Z","failed":[]}`, `null`},
		"no list":             {`{"ok":true,"at":"2026-12-19T06:02:00Z","failed":"5"}`, `null`},
		"hostile numbers":     {`{"ok":false,"at":"2026-12-19T06:02:00Z","failed":["<x>",-1,1.5,1e300,null,{},3]}`, `{"ok":false,"at":"2026-12-19T06:02:00Z","failed":[3]}`},
	} {
		t.Run(name, func(t *testing.T) {
			s, _ := newLive(t, map[string]string{"status.json": `{"memory_probe":` + c.probe + `}`})
			if got := asJSON(t, s.SystemSources(context.Background()).MemoryProbe); got != c.want {
				t.Errorf("got %s, want %s", got, c.want)
			}
		})
	}
	s, _ := newLive(t, map[string]string{"status.json": `{}`})
	if got := s.SystemSources(context.Background()).MemoryProbe; got != nil {
		t.Errorf("no key: %+v", got)
	}
}

func TestAHugeMemoryTestAnswerIsCut(t *testing.T) {
	failed := make([]any, 100000)
	for i := range failed {
		failed[i] = float64(i + 1)
	}
	got := ParseMemoryProbe(map[string]any{"ok": false, "at": "2026-12-19T06:02:00Z", "failed": failed})
	if got == nil || len(got.Failed) != maxFailedChecks {
		t.Fatalf("got %+v", got)
	}
}
