package main

import (
	"bytes"
	"context"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"

	"agentmonitor/internal/config"
	"agentmonitor/internal/server"
)

// updateGolden writes the golden file anew. It pins what the commands answer:
// write it again only for a change of behaviour that is meant.
var updateGolden = flag.Bool("update-golden", false, "write the golden file anew")

// What a run makes anew: the port, this user's number and the time.
var (
	goldenPort = regexp.MustCompile(`127\.0\.0\.1:\d+`)
	goldenUID  = regexp.MustCompile(`gui/\d+`)
	goldenTime = regexp.MustCompile(`\d{4}/\d\d/\d\d \d\d:\d\d:\d\d `)
)

// plain takes out of a command's text what differs between runs.
func plain(home, s string) string {
	// Where the configuration lies differs between systems.
	if file, err := config.DefaultPath(); err == nil {
		s = strings.ReplaceAll(s, file, "CONFIGFILE")
	}
	s = strings.ReplaceAll(s, home, "HOME")
	if exe, err := os.Executable(); err == nil {
		s = strings.ReplaceAll(s, exe, "EXE")
		s = strings.ReplaceAll(s, filepath.Dir(exe), "EXEDIR")
	}
	s = goldenPort.ReplaceAllString(s, "127.0.0.1:PORT")
	s = goldenUID.ReplaceAllString(s, "gui/UID")
	return goldenTime.ReplaceAllString(s, "TIME ")
}

// servedTold starts the monitor, stops it as soon as it listens, and writes
// what it said and what it serves.
func servedTold(t *testing.T, home string, out *bytes.Buffer, args ...string) {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	var routes []string
	var files int
	onServer = func(s *server.Server) {
		routes = s.Routes()
		list, err := s.StaticFiles()
		if err != nil {
			t.Error(err)
		}
		files = min(len(list), 1)
	}
	onReady = func(string) { cancel() }
	defer func() { onServer, onReady = func(*server.Server) {}, func(string) {} }()
	var stdout, stderr syncBuffer
	code := run(ctx, args, &stdout, &stderr)
	fmt.Fprintf(out, "## %s\nexit %d, serves files %d\nstdout:\n%sstderr:\n%sroutes:\n%s\n",
		plain(home, strings.Join(args, " ")), code, files,
		plain(home, stdout.String()), plain(home, stderr.String()), strings.Join(routes, "\n"))
}

// ranTold runs a command on the invented host and writes what it said.
func ranTold(t *testing.T, home string, out *bytes.Buffer, h *host, args ...string) {
	t.Helper()
	code, stdout, stderr := setup(t, h, args...)
	fmt.Fprintf(out, "## %s\nexit %d\nstdout:\n%sstderr:\n%s", plain(home, strings.Join(args, " ")), code, plain(home, stdout), plain(home, stderr))
}

func serveTold(t *testing.T, home string, out *bytes.Buffer) {
	t.Helper()
	for _, args := range [][]string{
		{"serve", "-example", "studio", "-port", "0"},
		{"-example", "solo", "-port", "0", "-no-web", "-no-containers"},
		{"-example", "solo", "-port", "0", "-web-dir", filepath.Join("..", "..", "web")},
		{"-example", "solo", "-port", "0", "-web-dir", home},
		{"-example", "solo", "-port", "70000"},
		{"-example", "solo", "-port", "0", "-tailnet-port", "4000"},
		{"-example", "nobody"},
		{"-config", filepath.Join(home, "missing.json")},
		{"-port", "x"},
		{"-unknown"},
		{"serve", "extra"},
		{"serve", "-h"},
		{"frobnicate"},
		{"version"},
		{"check"},
		{"check", "-example", "studio"},
	} {
		servedTold(t, home, out, args...)
	}
}

func setupTold(t *testing.T, home string, out *bytes.Buffer) {
	t.Helper()
	h, _ := testHost()
	h.lookPath = notFound
	for _, args := range [][]string{
		{"init", "--dry-run"}, {"init"}, {"init"}, {"init", "--force", "--dry-run"}, {"init", "--force"},
		{"init", "extra"}, {"init", "--nope"},
		{"service"}, {"service", "help"}, {"service", "nope"}, {"service", "status", "extra"},
		{"service", "show"}, {"service", "status"}, {"service", "restart"}, {"service", "uninstall"},
		{"service", "install", "-port", "0"}, {"service", "install", "-port", "5", "-tailnet-port", "5"},
		{"service", "install", "-config", " "}, {"service", "install", "-config", filepath.Join(home, "none")},
		{"service", "install", "extra"}, {"service", "install", "-nope"},
		{"service", "install", "-port", "7999"}, {"service", "install", "-port", "7999"},
		{"service", "show"}, {"service", "status"}, {"service", "restart"}, {"service", "install", "-port", "7998"},
		{"service", "uninstall"},
	} {
		ranTold(t, home, out, h, args...)
	}
}

func TestCommandsAnswerTheSame(t *testing.T) {
	home := isolate(t)
	var out bytes.Buffer
	serveTold(t, home, &out)
	setupTold(t, home, &out)
	path := filepath.Join("testdata", "commands.golden")
	if *updateGolden {
		if err := os.MkdirAll("testdata", 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, out.Bytes(), 0o644); err != nil {
			t.Fatal(err)
		}
		return
	}
	want, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(out.Bytes(), want) {
		t.Errorf("commands.golden differs:\n%s", out.Bytes())
	}
}
