package theme

// PageTokens are the page's colour tokens (web/app/tokens.css) a pack's
// stylesheet may use with var(). Each has a value in the dark
// and in the light theme, so a rule that uses one follows the page's
// appearance by itself; a pack may also write rules of its own for one
// theme under :root[data-theme="light"] or [data-theme="dark"]. The list
// is documented in docs/THEMES.md ("Colour tokens"); a test in the main
// package checks that every one is defined in both themes.
var PageTokens = []string{
	"--bg", "--bg-main", "--panel", "--card", "--card-hover",
	"--border", "--border-strong", "--connector",
	"--text", "--text-2", "--muted", "--faint",
	"--gold", "--orange", "--green", "--blue", "--sky", "--red", "--violet", "--idle", "--focus",
	"--slime-body", "--slime-outline", "--slime-shadow", "--slime-z", "--star-core", "--star-glow",
}

// IsPageToken reports whether name is one of PageTokens.
func IsPageToken(name string) bool {
	for _, t := range PageTokens {
		if t == name {
			return true
		}
	}
	return false
}
