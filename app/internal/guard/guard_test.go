package guard

import (
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"testing"
)

// moduleRoot is the app module's folder, seen from this package.
const moduleRoot = "../.."

// networkFiles are the only files that may build an HTTP client. Each one is
// also checked to name only 127.0.0.1.
var networkFiles = map[string]string{
	"internal/page/page.go": "passes the window's data requests to the monitor on 127.0.0.1",
}

// docsHosts are hosts a comment or page may link to (documentation, never
// something the program connects to). Add one here when a comment needs it.
var docsHosts = map[string]bool{}

// appHosts are names the program never connects to: Android's web view shows
// the app's own pages under this one, and the app answers them itself.
var appHosts = map[string]bool{"mygo.localhost": true}

var (
	// scheme://host, with the host cut at the first slash, colon or quote
	// (a host in square brackets, an IPv6 address, is kept whole).
	urlLiteral = regexp.MustCompile("([a-zA-Z][a-zA-Z0-9+.-]*)://(\\[[0-9a-fA-F:]+\\]|[^/:\\s\"'`<>()]*)")
	// a page asking for a resource with a protocol-relative address.
	protocolRelative = regexp.MustCompile(`["'(]//[A-Za-z0-9]`)
	// four numbers with dots: an IPv4 address.
	ipv4 = regexp.MustCompile(`\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b`)
	// a network name as Dial and Listen take it.
	networkName = regexp.MustCompile(`"(?:tcp|tcp4|tcp6|udp)[46]?"`)
)

// networkNames are calls that open a connection or a listener, on anything.
var networkNames = map[string]bool{
	"Dial": true, "DialContext": true, "DialTimeout": true, "DialTCP": true,
	"DialUDP": true, "DialTLS": true, "DialTLSContext": true,
	"Listen": true, "ListenTCP": true, "ListenUDP": true, "ListenPacket": true,
	"ListenAndServe": true, "ListenAndServeTLS": true,
}

// httpNames are parts of net/http that reach the network by themselves.
var httpNames = map[string]bool{
	"DefaultClient": true, "DefaultTransport": true, "Transport": true, "Server": true,
}

var httpShortcuts = map[string]bool{"Get": true, "Post": true, "Head": true, "PostForm": true}

func isLoopback(host string) bool {
	return host == "127.0.0.1" || host == "localhost" || host == "[::1]"
}

// complaint notes one thing a file does that it may not.
type complaint func(format string, args ...any)

// check reports what in one source file would reach beyond this computer.
// path is the module-relative name with slashes.
func check(path string, src []byte) []string {
	var out []string
	add := func(format string, args ...any) {
		out = append(out, path+": "+sprintf(format, args...))
	}
	_, networkAllowed := networkFiles[path]
	// A dot written for a regular expression (127\.0\.0\.1) is a dot.
	text := strings.ReplaceAll(string(src), `\.`, ".")

	checkAddresses(text, networkAllowed, add)
	if strings.HasSuffix(path, ".html") {
		if protocolRelative.MatchString(text) {
			add("the page asks for a resource with a protocol-relative address")
		}
		return out
	}
	if networkAllowed && !strings.Contains(text, `"127.0.0.1`) {
		add("is allowed to use the network but does not name 127.0.0.1")
	}
	checkCode(path, src, text, networkAllowed, add)
	return out
}

func checkAddresses(text string, networkAllowed bool, add complaint) {
	for _, m := range urlLiteral.FindAllStringSubmatch(text, -1) {
		scheme, host := strings.ToLower(m[1]), m[2]
		switch {
		case scheme == "file":
			// not a network address
		case host == "" && networkAllowed:
			// "http://" + host: the host is checked below
		case isLoopback(host), docsHosts[host], appHosts[host]:
		default:
			add("%s://%s is not a loopback address", scheme, host)
		}
	}
	for _, ip := range ipv4.FindAllString(text, -1) {
		if ip != "127.0.0.1" {
			add("address %s is not 127.0.0.1", ip)
		}
	}
}

// checkCode reads a Go file's syntax for what builds a client, dials or listens.
func checkCode(path string, src []byte, text string, networkAllowed bool, add complaint) {
	f, err := parser.ParseFile(token.NewFileSet(), path, src, 0)
	if err != nil {
		add("cannot be parsed: %v", err)
		return
	}
	if networkName.MatchString(text) {
		// "tcp" next to a call is only reachable through a Dial or Listen,
		// which are refused below; this catches a network name passed around.
		add("names a network protocol (tcp or udp)")
	}
	ast.Inspect(f, func(n ast.Node) bool {
		switch n := n.(type) {
		case *ast.CompositeLit:
			// http.Client{...}: the one thing networkFiles may build.
			checkClient(n.Type, networkAllowed, add)
		case *ast.CallExpr:
			if fn, ok := n.Fun.(*ast.Ident); ok && fn.Name == "new" && len(n.Args) == 1 {
				checkClient(n.Args[0], networkAllowed, add)
			}
		case *ast.SelectorExpr:
			checkSelector(n, add)
		}
		return true
	})
}

// checkClient refuses the type of an http.Client where none may be built.
func checkClient(typ ast.Expr, networkAllowed bool, add complaint) {
	if sel, ok := typ.(*ast.SelectorExpr); ok && isPkg(sel.X, "http") && sel.Sel.Name == "Client" && !networkAllowed {
		add("builds an http.Client, which only %v may", keys(networkFiles))
	}
}

func checkSelector(n *ast.SelectorExpr, add complaint) {
	switch {
	case isPkg(n.X, "http") && httpShortcuts[n.Sel.Name]:
		add("calls http.%s", n.Sel.Name)
	case isPkg(n.X, "http") && httpNames[n.Sel.Name]:
		add("uses http.%s", n.Sel.Name)
	case networkNames[n.Sel.Name]:
		add("uses %s, which opens a connection or a listener", n.Sel.Name)
	}
}

func isPkg(x ast.Expr, name string) bool {
	id, ok := x.(*ast.Ident)
	return ok && id.Name == name
}

func keys(m map[string]string) []string {
	var k []string
	for name := range m {
		k = append(k, name)
	}
	sort.Strings(k)
	return k
}

// TestDesktopModuleTalksToLoopbackOnly scans the module's own sources (not
// the libraries it uses, and not test files) and fails on anything that dials
// or listens outside this computer.
func TestDesktopModuleTalksToLoopbackOnly(t *testing.T) {
	seen := map[string]bool{}
	var scanned int
	err := filepath.WalkDir(moduleRoot, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			if p != moduleRoot && strings.HasPrefix(d.Name(), ".") {
				return filepath.SkipDir
			}
			return nil
		}
		name := d.Name()
		isGo := strings.HasSuffix(name, ".go") && !strings.HasSuffix(name, "_test.go")
		if !isGo && !strings.HasSuffix(name, ".html") {
			return nil
		}
		src, err := os.ReadFile(p)
		if err != nil {
			return err
		}
		rel, _ := filepath.Rel(moduleRoot, p)
		rel = filepath.ToSlash(rel)
		scanned++
		seen[rel] = true
		for _, problem := range check(rel, src) {
			t.Error(problem)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	for file := range networkFiles {
		if !seen[file] {
			t.Errorf("%s is named as a network file but was not scanned: is the list still right?", file)
		}
	}
	for _, must := range []string{"main.go", "internal/page/page.go", "internal/page/shell/offline.html", "drive/drive_darwin.go"} {
		if !seen[must] {
			t.Errorf("the scan did not reach %s (%d files)", must, scanned)
		}
	}
}

// TestCheckCatchesWhatItIsFor makes sure the scan is not empty: each sample
// must be refused, and the loopback ones accepted.
func TestCheckCatchesWhatItIsFor(t *testing.T) {
	bad := map[string]string{
		"a.go": `package a
import "net/http"
var u = "https://example.org/x"
var _ = http.Get`,
		"b.go": `package b
import "net"
func f() { net.Listen("tcp", ":0") }`,
		"c.go": `package c
import "net"
func f() { net.Dial("tcp", "10.0.0.5:80") }`,
		"d.go": `package d
import "net/http"
var c = &http.Client{}`,
		"e.go": `package e
// bind to 0.0.0.0
var s = "x"`,
		"internal/page/page.go": `package main
import "net/http"
var c = &http.Client{}
var u = "http://" + host + "/"
var h = "1.2.3.4:80"`,
		"f.html": `<html><script src="https://cdn.example.org/x.js"></script></html>`,
		"g.html": `<html><link href="//cdn.example.org/x.css"></html>`,
		"h.go": `package h
import "net/http"
var c = new(http.Client)`,
		"main.go": `package main
import "net/http"
var s = http.Server{}`,
	}
	for name, src := range bad {
		if got := check(name, []byte(src)); len(got) == 0 {
			t.Errorf("%s was not refused", name)
		}
	}
	good := map[string]string{
		"a.go": `package a
// the monitor is at http://127.0.0.1:7842/ or http://localhost:7842/
var u = "http://[::1]:7842/"`,
		"internal/page/page.go": `package main
import "net/http"
var c = &http.Client{}
var host = "127.0.0.1:" + port
var u = "http://" + host + "/api/snapshot"`,
		"f.html": `<html><body>Starting&hellip;</body></html>`,
	}
	for name, src := range good {
		if got := check(name, []byte(src)); len(got) != 0 {
			t.Errorf("%s was refused: %v", name, got)
		}
	}
	if u, err := url.Parse("http://127.0.0.1:1/"); err != nil || !isLoopback(u.Hostname()) {
		t.Fatal("isLoopback does not accept 127.0.0.1")
	}
}

func sprintf(format string, args ...any) string { return fmt.Sprintf(format, args...) }
