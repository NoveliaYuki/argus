package theme

import (
	"path"
	"regexp"
	"strconv"
	"strings"

	"agentmonitor/internal/redact"
)

var (
	// nameRe: names of items, aliases, outfits' parts, effects and props.
	nameRe = regexp.MustCompile(`^[a-z][a-z0-9-]{0,39}$`)
	// wordRe: a role word of looks.
	wordRe = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,39}$`)
	// classRe: a class of the pack (drawings, stylesheet, animation targets).
	classRe = regexp.MustCompile(`^t-[A-Za-z0-9_-]{1,61}$`)
	// varNameRe: a custom property of the pack.
	varNameRe = regexp.MustCompile(`^--t-[A-Za-z0-9_-]{1,60}$`)
	colorRe   = regexp.MustCompile(`^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$`)
	// fileSegRe: one segment of a file name of the pack.
	fileSegRe = regexp.MustCompile(`^[a-z0-9_-][a-z0-9._-]*$`)
	numRe     = `[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?`
	// transformRe: one function of a restricted transform.
	transformRe = regexp.MustCompile(`^\s*(?:` +
		`translate\(\s*` + numRe + `px\s*,\s*` + numRe + `px\s*\)|` +
		`translate[XY]\(\s*` + numRe + `px\s*\)|` +
		`rotate\(\s*` + numRe + `deg\s*\)|` +
		`scale\(\s*` + numRe + `\s*(?:,\s*` + numRe + `\s*)?\)|` +
		`scale[XY]\(\s*` + numRe + `\s*\))`)
	cubicRe = regexp.MustCompile(`^cubic-bezier\(\s*(` + numRe + `)\s*,\s*(` + numRe + `)\s*,\s*(` + numRe + `)\s*,\s*(` + numRe + `)\s*\)$`)
	stepsRe = regexp.MustCompile(`^steps\(\s*(\d{1,3})\s*(?:,\s*(?:start|end|jump-start|jump-end|jump-none|jump-both)\s*)?\)$`)
)

// States of a slime an item can react to, in the order they apply.
var itemStates = []string{"working", "waiting", "sleeping", "calm", "happy", "click", "hover"}

// spinStates are the states a spin has a speed for.
var spinStates = []string{"working", "waiting", "sleeping", "calm", "happy"}

// outfitNames are the logo's outfits; transitions also know "none".
var outfitNames = []string{"night", "rain", "cloudy", "sunny"}

// faceNames are the mascot faces a pack may supply SVG drawings for.
var faceNames = []string{"bright", "sleep", "sad", "calm", "happy", "delighted", "joyful", "drink"}

func oneOf(s string, list []string) bool {
	for _, x := range list {
		if x == s {
			return true
		}
	}
	return false
}

// validTransform reports whether s is a restricted transform: a list of
// translate(Xpx, Ypx), translateX(Xpx), translateY(Ypx), rotate(Ndeg),
// scale(N), scale(N, N), scaleX(N) and scaleY(N) with plain numbers.
func validTransform(s string) bool {
	if strings.TrimSpace(s) == "" || len(s) > 400 {
		return false
	}
	rest := s
	for strings.TrimSpace(rest) != "" {
		loc := transformRe.FindStringIndex(rest)
		if loc == nil {
			return false
		}
		rest = rest[loc[1]:]
	}
	return true
}

// validEasing reports whether s is a CSS easing this program passes on:
// a keyword, cubic-bezier() with x in 0..1, or steps().
func validEasing(s string) bool {
	switch s {
	case "linear", "ease", "ease-in", "ease-out", "ease-in-out", "step-start", "step-end":
		return true
	}
	if m := cubicRe.FindStringSubmatch(s); m != nil {
		x1, _ := strconv.ParseFloat(m[1], 64)
		x2, _ := strconv.ParseFloat(m[3], 64)
		return x1 >= 0 && x1 <= 1 && x2 >= 0 && x2 <= 1
	}
	if m := stepsRe.FindStringSubmatch(s); m != nil {
		n, _ := strconv.Atoi(m[1])
		return n >= 1
	}
	return false
}

// checkFileName checks a file name the theme file gives: a relative path of
// lower-case letters, digits, '.', '_' and '-' separated by '/', with the
// extension ext. It returns "" when it is fine, else what is wrong.
func checkFileName(name, ext string) string {
	switch {
	case name == "":
		return "is empty"
	case len(name) > 200:
		return "is longer than 200 characters"
	case strings.HasPrefix(name, "/") || strings.Contains(name, `\`) || strings.Contains(name, ":"):
		return "must be a path inside the pack (like \"items/hat" + ext + "\"), not an absolute path"
	}
	for _, seg := range strings.Split(name, "/") {
		switch {
		case seg == "..":
			return "must not use \"..\"; name a file inside the pack"
		case seg == "" || seg == ".":
			return "has an empty or \".\" part; write it like \"items/hat" + ext + "\""
		case strings.HasPrefix(seg, "."):
			return "names a hidden file or folder; hidden names are never read"
		case !fileSegRe.MatchString(seg):
			return "may only use lower-case letters, digits, '.', '_' and '-', with '/' between folders"
		case redact.IsSecretFile(seg):
			return "looks like the name of a secret; such files are never read"
		}
	}
	if path.Ext(name) != ext {
		return "must end in " + ext
	}
	return ""
}
