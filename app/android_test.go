package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// What mygo.json says of the Android app: its package and icon, the splash in
// the colours of the page's top bar, and nothing that lets a release build be
// debugged or reach a server over plain http from its pages.
func TestTheAndroidApp(t *testing.T) {
	data, err := os.ReadFile("mygo.json")
	if err != nil {
		t.Fatal(err)
	}
	var c struct {
		Identifier string
		Version    string
		Android    map[string]any
	}
	if err := json.Unmarshal(data, &c); err != nil {
		t.Fatal(err)
	}
	if c.Android["identifier"] != c.Identifier || c.Identifier != "io.github.noveliayuki.argus" || c.Version == "" {
		t.Errorf("package %v of %q, version %q", c.Android["identifier"], c.Identifier, c.Version)
	}
	icon, _ := c.Android["adaptiveIcon"].(map[string]any)
	if foreground, _ := icon["foreground"].(string); !strings.HasPrefix(foreground, "resources/") {
		t.Errorf("the icon is %v", icon)
	} else if _, err := os.Stat(foreground); err != nil {
		t.Error(err)
	}
	for _, field := range []string{"cleartextLocalhost", "permissions", "debuggable"} {
		if v, ok := c.Android[field]; ok {
			t.Errorf("android.%s is %v", field, v)
		}
	}
	checkSplashColours(t, c.Android)
}

// The same two colours, wherever the phone's bars or splash are coloured.
func checkSplashColours(t *testing.T, android map[string]any) {
	t.Helper()
	window, err := os.ReadFile("app_android.go")
	if err != nil {
		t.Fatal(err)
	}
	tokens, err := os.ReadFile("../web/app/tokens.css")
	if err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"splash", "splashDark"} {
		colour, _ := android[key].(string)
		if colour == "" || !strings.Contains(string(window), `"`+colour+`"`) || !strings.Contains(string(tokens), "--v3-bg: "+colour+";") {
			t.Errorf("%s is %q, which app_android.go or the page does not use", key, colour)
		}
	}
}

// Only the test build of a Mac may be looked into: nothing that ships asks for
// the web inspector, which MyGo leaves off in a release build, and the phone's
// window refuses it in any build.
func TestNothingThatShipsAsksForTheInspector(t *testing.T) {
	files, err := filepath.Glob("*.go")
	if err != nil {
		t.Fatal(err)
	}
	inside, err := filepath.Glob("internal/*/*.go")
	if err != nil {
		t.Fatal(err)
	}
	for _, file := range append(files, inside...) {
		if strings.HasSuffix(file, "_test.go") {
			continue
		}
		source, err := os.ReadFile(file)
		if err != nil {
			t.Fatal(err)
		}
		if strings.Contains(string(source), "DevToolsEnabled") {
			t.Errorf("%s asks for the inspector", file)
		}
	}
	window, err := os.ReadFile("app_android.go")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(window), "DevTools: mygo.DevToolsDisabled") {
		t.Error("the phone's window does not refuse the inspector")
	}
}
