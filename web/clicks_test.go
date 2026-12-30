package web_test

import (
	"encoding/json"
	"os"
	"regexp"
	"testing"
)

// Every design, every part the logo wears and every prop of the built-in
// packs has a row in the list of special clicks.
func TestSpecialClicksAreListed(t *testing.T) {
	doc, err := os.ReadFile("slimes/README.md")
	if err != nil {
		t.Fatal(err)
	}
	listed := map[string]bool{}
	for _, m := range regexp.MustCompile("(?m)^\\| `([a-z]+/[a-z.-]+)` \\|").FindAllSubmatch(doc, -1) {
		listed[string(m[1])] = true
	}
	type part struct{ Name string }
	for _, pack := range []string{"default", "example"} {
		raw, err := os.ReadFile("../themes/" + pack + "/theme.json")
		if err != nil {
			t.Fatal(err)
		}
		var th struct {
			Items map[string]json.RawMessage
			Logo  struct {
				Props   map[string]json.RawMessage
				Outfits map[string]struct{ Worn, Props []part }
			}
		}
		if err := json.Unmarshal(raw, &th); err != nil {
			t.Fatal(err)
		}
		want := []string{}
		for d := range th.Items {
			want = append(want, pack+"/"+d)
		}
		for o, x := range th.Logo.Outfits {
			for _, p := range x.Worn {
				want = append(want, pack+"/"+o+"."+p.Name)
			}
			for _, p := range x.Props {
				if th.Logo.Props[p.Name] != nil {
					want = append(want, pack+"/"+o+"."+p.Name)
				}
			}
		}
		for _, k := range want {
			if !listed[k] {
				t.Errorf("%s is not in the special clicks of web/slimes/README.md", k)
			}
		}
	}
}
