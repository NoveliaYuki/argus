package config

import (
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"agentmonitor/internal/theme"
)

// The golden files hold the exact answer of the settings reader to invented
// files. go test -run Golden -update writes them anew; read the difference
// before committing it.
var update = flag.Bool("update", false, "write the golden files anew")

func golden(t *testing.T, name, got string) {
	t.Helper()
	path := filepath.Join("testdata", name)
	if *update {
		err := os.MkdirAll("testdata", 0o755)
		if err == nil {
			err = os.WriteFile(path, []byte(got), 0o600)
		}
		if err != nil {
			t.Fatal(err)
		}
		return
	}
	want, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	gl, wl := strings.Split(got, "\n"), strings.Split(string(want), "\n")
	for i := 0; i < len(gl) || i < len(wl); i++ {
		if i >= len(gl) || i >= len(wl) || gl[i] != wl[i] {
			t.Fatalf("%s: line %d differs\n got: %.300q\nwant: %.300q", name, i+1, gl[min(i, len(gl)-1)], wl[min(i, len(wl)-1)])
		}
	}
}

// with is a file of one bot and the given further settings.
func with(rest string) string {
	return `{"version":1,"bots":[{"id":"top","name":"Top"}],` + rest + `}`
}

// team is a file whose top bot has the given bots under it.
func team(bots, rest string) string {
	if rest != "" {
		rest = "," + rest
	}
	return `{"version":1,"bots":[{"id":"top","name":"Top"},` + bots + `]` + rest + `}`
}

var (
	long  = strings.Repeat("x", 90)
	many  = func(n int, s string) string { return strings.TrimSuffix(strings.Repeat(s+",", n), ",") }
	named = `{"id":"a","parent":"top","project":"p","part":"web"}`
)

// settings are good, malformed and hostile settings files.
var settings = []string{
	``, `   `, "\xef\xbb\xbf", `{`, `{"version":1,`, "{\n \"version\": 1,\n}", `[1]`, `"x"`, `null`, `7`, `{} {}`, "{}\nmore", "{\"a\":\"\x01\"}",
	`{}`, `{"version":2,"bots":[]}`, `{"version":"1"}`, `{"version":1.5}`, `{"version":1e99}`, `{"version":1,"bots":[]}`,
	with(`"vershion":1,"Port":2,"zzzzzz":3`), with(`"source":{"kin":"x","nothing_like_it":1}`),
	with(`"port":null,"source":null,"teams":null,"mailPhrases":null,"logo":null,"ui":null`),
	with(`"port":"x","source":[],"teams":{},"mailPhrases":[],"theme":7,"ui":true,"weather":{"enabled":1,"latitude":"1","longitude":1e999}`),
	with(`"port":0`), with(`"port":65536`), with(`"port":-1`), with(`"port":1.5`),
	with(`"source":{"kind":"ssh","botsDir":"rel","dataDir":" /x","orcaCommand":"a b","staleAfterMinutes":-1,"seed":-1,"refreshSeconds":0}`),
	with(`"source":{"botsDir":"/a\nb","orcaCommand":"/bin/orca;rm","refreshSeconds":100000,"staleAfterMinutes":10081}`),
	with(`"activityLog":{"days":-1,"maxMB":0}`), with(`"activityLog":{"days":100000,"maxMB":100000}`),
	with(`"containers":{"socket":"x","stacks":{"dir":"../y","hosts":["` + "h\"," + `"https://x.example","a:1","-x","` + long + `"]}}`),
	with(`"containers":{"stacks":{"hosts":[` + many(11, `"a.example"`) + `]}}`),
	with(`"prDrafts":{"dir":"x","repos":{"no-slash":"/a","o/empty":"","o/rel":"rel"},"authorAvatar":"y","author":"not a login!","staleFetchHours":9000}`),
	with(`"prDrafts":{"dir":" /d","repos":{"a/b/c":"/a","o/space":"/a ","o/zero":"/a\u0000b"},"authorAvatar":"/a\nb","staleFetchHours":-1,"author":"` + long + `"}`),
	with(`"prDrafts":{"repos":{` + clones(201) + `}}`),
	with(`"roster":{"file":"rel"}`), with(`"roster":{"file":"/r","enabled":"no"}`),
	with(`"board":{"dir":"d","command":"/tool;x/","reviewerRoles":["", "` + long + `","ok\n",` + many(12, `"r"`) + `]}`),
	with(`"board":{"command":"C:\\"}`), with(`"suites":{"dir":"d","command":"q'/"}`), with(`"suites":{"command":"/q\\"}`),
	with(`"work":{"command":["a"],"file":"f","interval":-1,"timeout":100000,"answer_command":[" ","x\ny"]}`),
	with(`"work":{"command":["",` + many(40, `"a"`) + `],"answer_command":["run","{task}"],"interval":100000,"timeout":-1}`),
	with(`"work":{"asys":{"env":{"ASYS_HOME":"/x"}}}`), with(`"work":{"asys":{"timeout":5}}`),
	with(`"work":{"asys":{"watch":{"other":["/a"]}}}`), with(`"work":{"asys":{"watch":{"memory":["rel",` + many(40, `"/a"`) + `]}}}`),
	with(`"work":{"asys":{"bin":"asys","env":{"PATH":"a\nb"},"timeout":100000}}`), with(`"work":{"asys":{"bin":"/asys","env":{` + envs(40) + `}}}`),
	with(`"access":{"tailnet":true}`),
	with(`"access":{"tailnet":true,"tailnet_port":80,"tailnet_host":"HTTPS://A.ts.net","tailnet_logins":["tagged-devices","a b",` + many(16, `"a@example.com"`) + `]}`),
	with(`"weather":{"enabled":true}`), with(`"weather":{"enabled":true,"label":"a\nb","latitude":91,"longitude":-181,"timeZone":"Local"}`),
	with(`"weather":{"enabled":true,"label":"` + long + `","latitude":1,"timeZone":"No/Where"}`), with(`"weather":{"enabled":false,"latitude":900}`),
	with(`"theme":{"dir":"/a","builtin":"b"}`), with(`"theme":{"dir":"a"}`), with(`"theme":{"builtin":"nope"}`), with(`"ui":{"theme":"blue"}`),
	with(`"mailPhrases":{"task":"x","TOO MANY WORDS IN THIS VERY SUBJECT":"","OK":"  ","A":"{from} {to} {to}\n` + long + `"}`),
	with(`"teams":[{},{"key":"Bad","label":"a\tb","color":"red"},{"key":"unused"},{"key":"unused"}]`),
	team(`{},{"id":"top"},{"id":"TOP","parent":"top"},{"id":"-x","parent":"top"},{"id":"`+long+`","parent":"gone"},{"name":"Named","parent":"Named"}`, ""),
	team(`{"id":"a","parent":"a","name":"`+long+`","role":"`+long+`","description":"a\nb","model":"`+long+`","character":"Big","item":"A","side":"up","team":"T!","folder":"a/b"}`, ""),
	team(`{"id":"a","parent":"top","item":"hat+hat","folder":".."},{"id":"b","parent":"top","item":"a+b+c+d","folder":"x\u0000y"},{"id":"c","parent":"top","folder":"/abs","item":"a+"}`, ""),
	`{"version":1,"bots":[{"id":"a","parent":"b"},{"id":"b","parent":"a"}]}`,
	team(`{"id":"a","parent":"b"},{"id":"b","parent":"c"},{"id":"c","parent":"a"}`, ""),
	`{"version":1,"bots":[` + many(501, `{}`) + `]}`,
	team(named, `"projects":[{},{"key":"Bad"},{"key":"p","label":"`+long+`","about":"a\nb","color":"#12","emblem":"E","repos":["x",`+many(50, `"o/n"`)+`],"parts":[{},{"key":"Bad"},{"key":"web","label":"`+long+`","about":"a\nb","color":"blue","emblem":"E","repos":["`+long+`",`+many(50, `"o/n"`)+`]},{"key":"web"},{"key":"idle"}]},{"key":"p"},{"key":"empty"}]`),
	team(named+`,{"id":"b","parent":"a","part":"x","team":"p"},{"id":"c","parent":"top","project":"p","team":"z"},{"id":"d","parent":"top","project":"Bad"},{"id":"e","parent":"top","project":"q","part":"z"},{"id":"f","parent":"a","project":"r"},{"id":"g","parent":"b","project":"p","part":"no"}`,
		`"teams":[{"key":"p"}],"projects":[{"key":"p","parts":[{"key":"web"},{"key":"app"}]},{"key":"r"}]`),
	`{"version":1,"bots":[{"id":"top","project":"p"},{"id":"a","parent":"top","project":"p","part":"x"}],"projects":[{"key":"p"}]}`,
	// Good files.
	with(`"source":{"kind":"demo","seed":7}`),
	team(`{"id":"h","name":"A","parent":"top","team":"core","item":"hat+lantern","side":"left","folder":"a-dir"},`+named+`,{"id":"b","parent":"top","project":"p","part":"app"},{"id":"c","parent":"top","project":"solo"},{"id":"d","parent":"top","team":"other"}`,
		`"port":7000,"teams":[{"key":"core","label":"Core","color":"#abc"}],"projects":[{"key":"p","about":"x","color":"#4fd1c5","emblem":"lantern","repos":["o/n"],"prPreviews":true,"parts":[{"key":"web","repos":["o/w"]},{"key":"app","label":"App","about":"y","emblem":"kite","color":"#000000"}]},{"key":"solo","label":"Solo"}],"mailPhrases":{"TASK":"hands {to} a task"},"access":{"tailnet":true,"tailnet_port":7443,"tailnet_host":"box.example-tailnet.ts.net","tailnet_logins":["owner@example.com"]},"activityLog":{"record":false,"days":0,"maxMB":5},"containers":{"enabled":false,"socket":"/s.sock","stacks":{"dir":"~/s","hosts":["gitlab.com"]}},"work":{"command":["tool","list"],"answer_command":["tool","{task}","{option}"],"asys":{"bin":"/asys","env":{"ASYS_HOME":"/h"},"watch":{"memory":["/m"]}}},"ui":{"theme":"light"},"weather":{"enabled":true,"label":"Harbour","latitude":1,"longitude":2,"timeZone":"Europe/Berlin"},"prDrafts":{"dir":"~/drafts","author":"someone","staleFetchHours":3},"suites":{"command":"/q","dir":"/d"},"board":{"command":"/b","dir":"/bd","reviewerRoles":["reviewer"]}`),
}

// clones are n repositories of prDrafts.repos.
func clones(n int) string {
	var out []string
	for i := range n {
		out = append(out, fmt.Sprintf(`"o/r%d":"/a"`, i))
	}
	return strings.Join(out, ",")
}

func envs(n int) string {
	var out []string
	for i := range n {
		out = append(out, fmt.Sprintf(`"ASYS_V%d":"x"`, i))
	}
	return strings.Join(out, ",")
}

func TestGoldenSettings(t *testing.T) {
	t.Setenv("HOME", "/home/invented")
	pack := &theme.Theme{Name: "Invented"}
	var out strings.Builder
	for _, s := range settings {
		fmt.Fprintf(&out, "== %q\n", s)
		c, err := Parse([]byte(s))
		if err != nil {
			out.WriteString(err.Error() + "\n")
			continue
		}
		eff, err := Scrubbed(c, pack)
		if err != nil {
			t.Fatal(err)
		}
		fmt.Fprintf(&out, "%s\n", eff)
		boxes, err := json.Marshal([]any{c.EffectiveBoxes(), c.EffectiveTeams()})
		if err != nil {
			t.Fatal(err)
		}
		fmt.Fprintf(&out, "%s\n%s\n", boxes, CheckDesigns(c, pack).Error())
	}
	golden(t, "settings.golden", out.String())
}

// rosters are roster files merged into one configuration with projects.
var rosters = []string{
	``, `[]`, `nonsense`, `{}`, `{"schema_version":2}`, `{"schema_version":"1"}`, `{"schema_version":1}`, `{"schema_version":1,"bots":7}`,
	`{"schema_version":1,"bots":[1,{},{"id":"../x"},{"id":"TOP"},{"id":"lead","name":"Other"}]}`,
	`{"schema_version":1,"bots":[{"id":"w2","parent":"w1","name":"  Two\u0007\tspaces  ","role":"` + long + `","side":"left","folder":"../up"},{"id":"w1","parent":"lead","folder":"w-one","side":"up","model":"m"},{"id":"W1"},{"id":"g","group":"lead","description":"d"},{"id":"g2","group":"w1","parent":"nobody"},{"id":"g3","group":"nobody","parent":"top","side":"right","folder":"/abs"},{"id":"own","project":"p","part":"app","side":"left"},{"id":"own2","project":"p","part":"app"},{"id":"solo1","project":"solo"},{"id":"bad","project":"p","part":"nope"},{"id":"loop1","parent":"loop2"},{"id":"loop2","parent":"loop1"},{"id":"self","parent":"self","group":"self"},{"id":"under","parent":"mate"},{"id":"cyc","parent":"under","folder":".."}]}`,
}

func TestGoldenRoster(t *testing.T) {
	c, err := Parse([]byte(team(`{"id":"lead","parent":"top","project":"p","part":"web","side":"left"},{"id":"mate","parent":"top"},{"id":"lead2","parent":"top","project":"solo"},{"id":"lead3","parent":"top","project":"p","part":"app"}`,
		`"projects":[{"key":"p","parts":[{"key":"web"},{"key":"app"}]},{"key":"solo"}]`)))
	if err != nil {
		t.Fatal(err)
	}
	var out strings.Builder
	dir := t.TempDir()
	tooMany := make([]string, 501)
	for i := range tooMany {
		tooMany[i] = fmt.Sprintf(`{"id":"r%d"}`, i)
	}
	all := append(rosters, `{"schema_version":1,"bots":[`+strings.Join(tooMany, ",")+`]}`)
	for i, r := range all {
		p := filepath.Join(dir, fmt.Sprintf("r%d.json", i))
		if err := os.WriteFile(p, []byte(r), 0o600); err != nil {
			t.Fatal(err)
		}
		named := *c
		named.Roster.File = p
		m, info := WithRoster(&named, filepath.Join(dir, "settings.json"))
		bots, err := json.Marshal(m.Bots)
		if err != nil {
			t.Fatal(err)
		}
		fmt.Fprintf(&out, "== %q\nadded %d note %q\n%s\n", cutRunes(r, 700), info.Added, strings.ReplaceAll(info.Note, dir, "DIR"), bots)
	}
	golden(t, "roster.golden", out.String())
}

// must fails the test when a step of its setting up did not work.
func must(t testing.TB, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}
