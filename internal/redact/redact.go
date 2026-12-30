// Package redact is the single place where text is cleaned of secrets before
// it reaches the browser, the event log or the program's own log.
//
// Every string that leaves the process must pass through String (or Line,
// which calls String). The rules are deliberately greedy: a false positive
// shows "[redacted]" in a harmless sentence, a false negative leaks a key.
package redact

import (
	"io"
	"path"
	"regexp"
	"strings"
	"unicode/utf8"
)

// Mask replaces every secret.
const Mask = "[redacted]"

type rule struct {
	re   *regexp.Regexp
	repl string                  // replacement template (regexp syntax)
	fn   func(m []string) string // replacement built from submatches
}

var (
	// Private key blocks, also when the END line is missing (cut-off text).
	privateKeyRe = regexp.MustCompile(`(?s)-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----.*?(?:-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----|\z)`)

	// Webhook URLs carry their secret in the path, so the whole URL goes.
	webhookRe = regexp.MustCompile(`(?i)\bhttps?://(?:` +
		`hooks\.slack\.com/` +
		`|(?:[a-z0-9-]+\.)*discord(?:app)?\.com/api/webhooks/` +
		`|[a-z0-9.-]*webhook\.office\.com/` +
		`|outlook\.office(?:365)?\.com/webhook` +
		`|[a-z0-9.-]+(?::[0-9]+)?/(?:[^\s/?#"'<>]+/)*webhooks?\b` +
		`)[^\s"'<>]*`)

	// user:password@ inside any URL.
	urlPasswordRe = regexp.MustCompile(`\b([A-Za-z][A-Za-z0-9+.-]*://)([^/\s:@"'<>]*):([^/\s@"'<>]+)@`)

	// Authorization schemes.
	authSchemeRe = regexp.MustCompile(`(?i)\b(bearer|basic)(\s+)[A-Za-z0-9._~+/=-]{8,}`)

	// key = value style secrets; the key stays visible, the value goes.
	keyValueRe = regexp.MustCompile(`(?i)\b([a-z0-9_.-]*(?:password|passwd|passphrase|pwd|secret|token|api[_-]?key|apikey|access[_-]?key|private[_-]?key|client[_-]?secret|session[_-]?key|credentials?)s?)(\s*["']?\s*[:=]\s*["']?)([^\s"',;&<>]{4,})`)

	// Authorization headers: keep the scheme word, mask the value.
	authHeaderRe = regexp.MustCompile(`(?i)\b(authorization["']?\s*[:=]\s*["']?)(?:(bearer|basic|token|digest)\s+)?([^\s"',;&<>]{4,})`)

	// Well-known token shapes.
	prefixRules = []*regexp.Regexp{
		// Minimum lengths are low on purpose: the prefixes are distinctive,
		// and shortened or made-up tokens must be caught too.
		regexp.MustCompile(`\bsk-[A-Za-z0-9_-]{6,}`),
		regexp.MustCompile(`\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{4,}`),
		regexp.MustCompile(`\bgh[pousr]_[A-Za-z0-9]{4,}`),
		regexp.MustCompile(`\bgithub_pat_[A-Za-z0-9_]{4,}`),
		regexp.MustCompile(`\bglpat-[A-Za-z0-9_-]{6,}`),
		regexp.MustCompile(`\bxox[abposre]-[A-Za-z0-9-]{4,}`),
		regexp.MustCompile(`\bxapp-[A-Za-z0-9-]{6,}`),
		regexp.MustCompile(`\b(?:AKIA|ASIA|AGPA|AIDA|AROA|ANPA|ANVA|AIPA)[A-Z0-9]{8,}`),
		regexp.MustCompile(`\bAIza[0-9A-Za-z_-]{10,}`),
		regexp.MustCompile(`\bya29\.[0-9A-Za-z_-]{8,}`),
		regexp.MustCompile(`\bnpm_[A-Za-z0-9]{8,}`),
		regexp.MustCompile(`\bpypi-[A-Za-z0-9_-]{8,}`),
		regexp.MustCompile(`\bhf_[A-Za-z0-9]{8,}`),
		regexp.MustCompile(`\bshp(?:at|ca|pa|ss)_[A-Fa-f0-9]{8,}`),
		regexp.MustCompile(`\bSG\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}`),
		regexp.MustCompile(`\bdop_v1_[a-f0-9]{8,}`),
		regexp.MustCompile(`\beyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}`),
	}

	// Candidates for the "long random-looking string" heuristic.
	candidateRe = regexp.MustCompile(`[A-Za-z0-9+/_=-]{20,}`)
)

var rules = func() []rule {
	r := []rule{
		{re: privateKeyRe},
		{re: webhookRe},
		{re: urlPasswordRe, repl: "${1}${2}:" + Mask + "@"},
		{re: authSchemeRe, repl: "${1}${2}" + Mask},
	}
	for _, p := range prefixRules {
		r = append(r, rule{re: p})
	}
	r = append(r, rule{re: authHeaderRe, fn: func(m []string) string {
		if m[2] != "" {
			return m[1] + m[2] + " " + Mask
		}
		return m[1] + Mask
	}})
	// key=value runs after the token shapes so that "token=ghp_..." is masked
	// once and reads "token=[redacted]".
	r = append(r, rule{re: keyValueRe, repl: "${1}${2}" + Mask})
	return r
}()

// String returns s with every secret replaced by Mask. It is idempotent:
// String(String(s)) == String(s).
func String(s string) string {
	if s == "" {
		return s
	}
	if !utf8.ValidString(s) {
		s = strings.ToValidUTF8(s, "�")
	}
	for _, r := range rules {
		switch {
		case r.fn != nil:
			re, fn := r.re, r.fn
			s = re.ReplaceAllStringFunc(s, func(m string) string { return fn(re.FindStringSubmatch(m)) })
		case r.repl == "":
			s = r.re.ReplaceAllLiteralString(s, Mask)
		default:
			s = r.re.ReplaceAllString(s, r.repl)
		}
	}
	s = candidateRe.ReplaceAllStringFunc(s, func(tok string) string {
		if looksRandom(tok) {
			return Mask
		}
		return tok
	})
	return s
}

// Line redacts s, folds it into one line (all whitespace runs become one
// space) and cuts it to at most max runes, ending with "…" when cut.
// Redaction happens before cutting so a cut can never expose part of a token.
// max <= 0 means no limit.
func Line(s string, max int) string {
	s = String(s)
	s = strings.Join(strings.Fields(s), " ")
	if max > 0 && utf8.RuneCountInString(s) > max {
		runes := []rune(s)
		cut := strings.TrimRight(string(runes[:max-1]), " ")
		// Never leave a half mask behind.
		if i := strings.LastIndex(cut, "[redacted"); i >= 0 && !strings.HasPrefix(cut[i:], Mask) {
			cut = strings.TrimRight(cut[:i], " ")
		}
		s = cut + "…"
	}
	return s
}

// projectRunes is the most of a compose project's name that is told.
const projectRunes = 60

// Project is a compose project's name as it is told: redacted, on one line and
// cut where long.
func Project(name string) string { return Line(name, projectRunes) }

// looksRandom decides whether a run of token characters is a random-looking
// secret. Ordinary words, paths, branch names, dates and identifiers have
// few switches between lower case, upper case and digits; keys have many.
//
// Policy (documented for other parts of the app): full 40-character git
// commit hashes and UUIDs count as random and are masked; short hashes (up to
// 12 characters) are kept.
func looksRandom(tok string) bool {
	core := strings.TrimRight(tok, "=")
	n := len(core)
	if n < 20 {
		return false
	}
	lower, upper, digits, switches := mix(core)
	letters := lower + upper
	if digits < 2 || letters < 2 {
		return false
	}
	if n >= 32 {
		return switches*5 >= n
	}
	// 20..31 characters: only clearly mixed base64-like strings.
	return digits >= 3 && upper >= 2 && lower >= 2 && switches*5 >= n*2
}

// mix counts the lower-case letters, capitals and digits of s and the switches
// from one of those classes to another; other bytes are separators and do not
// count.
func mix(s string) (lower, upper, digits, switches int) {
	prev := 0
	for i := 0; i < len(s); i++ {
		c := s[i]
		cls := 0
		switch {
		case c >= 'a' && c <= 'z':
			lower++
			cls = 1
		case c >= 'A' && c <= 'Z':
			upper++
			cls = 2
		case c >= '0' && c <= '9':
			digits++
			cls = 3
		default:
			continue
		}
		if prev != 0 && cls != prev {
			switches++
		}
		prev = cls
	}
	return lower, upper, digits, switches
}

// IsSecretFile reports whether a file name looks like it holds secrets. Such
// files are never opened.
func IsSecretFile(name string) bool {
	base := strings.ToLower(path.Base(strings.ReplaceAll(name, `\`, "/")))
	if base == "" || base == "." || base == "/" {
		return false
	}
	switch base {
	case ".env", ".netrc", "_netrc", ".npmrc", ".pypirc", ".git-credentials", ".htpasswd", "id_rsa", "id_dsa", "id_ecdsa", "id_ed25519", "known_hosts", "authorized_keys":
		return true
	}
	if strings.HasPrefix(base, ".env.") || strings.HasPrefix(base, "id_rsa") || strings.HasPrefix(base, "id_ed25519") || strings.HasPrefix(base, "id_ecdsa") {
		return true
	}
	for _, ext := range []string{".env", ".pem", ".key", ".p12", ".pfx", ".jks", ".keystore", ".crt", ".der", ".gpg", ".asc", ".kdbx", ".ppk"} {
		if strings.HasSuffix(base, ext) {
			return true
		}
	}
	for _, word := range []string{"secret", "credential", "password", "passwd", "token", "private-key", "private_key", "privatekey"} {
		if strings.Contains(base, word) {
			return true
		}
	}
	return false
}

// Writer redacts everything written through it. Each Write is redacted on
// its own, so callers should write whole lines (the log package does).
type Writer struct{ w io.Writer }

// NewWriter wraps w.
func NewWriter(w io.Writer) *Writer { return &Writer{w: w} }

// Write redacts p and writes it. It reports len(p) on success so callers
// do not mistake a changed length for a short write.
func (rw *Writer) Write(p []byte) (int, error) {
	if _, err := io.WriteString(rw.w, String(string(p))); err != nil {
		return 0, err
	}
	return len(p), nil
}
