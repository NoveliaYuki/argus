package redact

import (
	"bytes"
	"log"
	"strings"
	"testing"
	"unicode/utf8"
)

// tok joins fragments at run time so invented test tokens do not appear as
// contiguous provider-shaped literals in source files.
func tok(parts ...string) string { return strings.Join(parts, "") }

// All tokens below are invented for the tests. They only have the shape of
// real credentials.
var secretCases = []struct {
	name, in, secret string
}{
	{"sk prefix", "key is " + tok("sk-", "abcdefghijklmnop1234567890XYZ") + " ok", tok("sk-", "abcdefghijklmnop1234567890XYZ")},
	{"sk prefix with sub-prefix", "use " + tok("sk-", "ant-", "api03-", "Zz9Yy8Xx7Ww6Vv5Uu4Tt3Ss2Rr1Qq0Pp") + " now", tok("sk-", "ant-", "api03-", "Zz9Yy8Xx7Ww6Vv5Uu4Tt3Ss2Rr1Qq0Pp")}, //gitleaks:allow
	{"project key", tok("sk-", "proj-", "AbCdEfGhIjKlMnOpQrStUv"), tok("sk-", "proj-", "AbCdEfGhIjKlMnOpQrStUv")},
	{"stripe live", tok("sk_", "live_", "51Hx9TestInventedValue00"), tok("sk_", "live_", "51Hx9TestInventedValue00")},
	{"stripe publishable", tok("pk_", "test_", "InventedValue1234567"), tok("pk_", "test_", "InventedValue1234567")},
	{"github classic", "token " + tok("ghp", "_", "aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789") + " pushed", tok("ghp", "_", "aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789")},
	{"github oauth", tok("gho", "_", "InventedInventedInvented1234"), tok("gho", "_", "InventedInventedInvented1234")},
	{"github server", tok("ghs", "_", "0123456789abcdefghijABCDEFGHIJ"), tok("ghs", "_", "0123456789abcdefghijABCDEFGHIJ")},
	{"github fine grained", tok("github_", "pat_", "11AAAAAAA0Invented_TokenValueForTests0099"), tok("github_", "pat_", "11AAAAAAA0Invented_TokenValueForTests0099")},
	{"gitlab", tok("glpat", "-", "Invented12345678901"), tok("glpat", "-", "Invented12345678901")},
	{"slack bot", tok("xox", "b-", "1111111111-", "2222222222-InventedSlackValue"), tok("xox", "b-", "1111111111-", "2222222222-InventedSlackValue")},
	{"slack user", tok("xox", "p-", "0000-invented-value"), tok("xox", "p-", "0000-invented-value")},
	{"slack app", tok("xapp", "-", "1-A000-0000-inventedvalue"), tok("xapp", "-", "1-A000-0000-inventedvalue")},
	{"aws access key", tok("AK", "IA", "ABCDEFGHIJKLMNOP") + " in config", tok("AK", "IA", "ABCDEFGHIJKLMNOP")},
	{"aws temp key", tok("AS", "IA", "0123456789ABCDEF"), tok("AS", "IA", "0123456789ABCDEF")},
	{"google api", tok("AIza", "Sy", "Invented_Value-0123456789abcdefghij"), tok("AIza", "Sy", "Invented_Value-0123456789abcdefghij")},
	{"google oauth", tok("ya29", ".", "InventedAccessTokenValue_0123456789"), tok("ya29", ".", "InventedAccessTokenValue_0123456789")},
	{"npm", tok("npm", "_", "InventedInventedInventedInvented12"), tok("npm", "_", "InventedInventedInventedInvented12")},
	{"pypi", tok("pypi", "-", "AgEIcHlwaS5vcmcInventedValue0123456789"), tok("pypi", "-", "AgEIcHlwaS5vcmcInventedValue0123456789")},
	{"hugging face", tok("hf", "_", "InventedInventedInvented123"), tok("hf", "_", "InventedInventedInvented123")},
	{"sendgrid", tok("SG", ".", "InventedValue0123456.InventedValue6543210"), tok("SG", ".", "InventedValue0123456.InventedValue6543210")},
	{"jwt", "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ0ZXN0In0.InventedSignature0123", "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ0ZXN0In0.InventedSignature0123"}, //gitleaks:allow
	{"bearer header", "Authorization: Bearer abc.DEF-123_456~xyz", "abc.DEF-123_456~xyz"},
	{"basic header", "sent Basic dXNlcjpwYXNzd29yZA== to it", "dXNlcjpwYXNzd29yZA=="},
	{"url password", "clone https://alice:Hunter2Invented@example.com/repo.git", "Hunter2Invented"},
	{"url password postgres", "postgres://svc:pa55word@db.example.internal:5432/app", "pa55word"},
	{"slack webhook", "post to https://" + tok("hooks.slack.com/", "services/", "T000/B000/InventedValue"), tok("hooks.slack.com/", "services/", "T000/B000/InventedValue")},
	{"discord webhook", "https://discord.com/api/webhooks/123456/Invented-Value_xyz", "discord.com/api/webhooks/123456/Invented-Value_xyz"},
	{"generic webhook", "https://ci.example.org/api/webhooks/abc123def", "ci.example.org/api/webhooks/abc123def"},
	{"office webhook", "https://example.webhook.office.com/webhookb2/abc", "example.webhook.office.com/webhookb2/abc"},
	{"password field", "password: correct-horse-battery", "correct-horse-battery"},
	{"api key field", `{"api_key": "invented-value-0001"}`, "invented-value-0001"},
	{"client secret", "CLIENT_SECRET=InventedSecretValue", "InventedSecretValue"},
	{"token query", "https://example.com/cb?access_token=InventedValue99&x=1", "InventedValue99"},
	{"random base64", "blob Zm9vYmFyMTIzNDU2Nzg5MGFiY2RlZmdoaWprbG1u end", "Zm9vYmFyMTIzNDU2Nzg5MGFiY2RlZmdoaWprbG1u"},
	{"random hex 40", "commit 3f9a1c2b7d4e8f6a0b5c9d1e2f3a4b5c6d7e8f90 done", "3f9a1c2b7d4e8f6a0b5c9d1e2f3a4b5c6d7e8f90"},
	{"uuid", "session 123e4567-e89b-12d3-a456-426614174000 ended", "123e4567-e89b-12d3-a456-426614174000"},
	{"random mixed 24", "id Xk3Lp9Qr2Vw7Zt5Ny8Hb4Jd1 here", "Xk3Lp9Qr2Vw7Zt5Ny8Hb4Jd1"},
	// Short made-up tokens with distinctive prefixes.
	{"short sk", "try " + tok("sk-", "test12345") + " now", tok("sk-", "test12345")},
	{"short sk dashes", tok("sk-", "abc-def-1"), tok("sk-", "abc-def-1")},
	{"short github", tok("ghp", "_", "abc123") + " leaked", tok("ghp", "_", "abc123")},
	{"short github pat", tok("github_", "pat_", "ab12"), tok("github_", "pat_", "ab12")},
	{"short aws", tok("AK", "IA", "ABCDEFGH1234"), tok("AK", "IA", "ABCDEFGH1234")},
	{"long aws", tok("AK", "IA", "ABCDEFGHIJKLMNOPQRSTU"), tok("AK", "IA", "ABCDEFGHIJKLMNOPQRSTU")},
	{"short slack", tok("xox", "b-", "1234"), tok("xox", "b-", "1234")},
	{"short stripe", tok("sk_", "test_", "abcd"), tok("sk_", "test_", "abcd")},
	{"short gitlab", tok("glpat", "-", "abc123"), tok("glpat", "-", "abc123")},
	{"short google", tok("AIza", "Sy", "Abc12345"), tok("AIza", "Sy", "Abc12345")},
	{"short npm", tok("npm", "_", "abcd1234"), tok("npm", "_", "abcd1234")},
	{"short hugging face", tok("hf", "_", "abcd1234"), tok("hf", "_", "abcd1234")},
	{"short jwt", "eyJhbGci.eyJzdWIi.abcd1234", "eyJhbGci.eyJzdWIi.abcd1234"},
}

func TestStringRedactsSecrets(t *testing.T) {
	for _, tc := range secretCases {
		t.Run(tc.name, func(t *testing.T) {
			out := String(tc.in)
			if strings.Contains(out, tc.secret) {
				t.Fatalf("secret survived:\n in: %q\nout: %q", tc.in, out)
			}
			if !strings.Contains(out, Mask) {
				t.Fatalf("no mask in output %q", out)
			}
		})
	}
}

func TestStringKeepsContextAroundSecrets(t *testing.T) {
	cases := map[string]string{
		"Authorization: Bearer abcdefgh12345678":                                     "Authorization: Bearer [redacted]",
		"https://alice:Hunter2Invented@example.com/repo.git":                         "https://alice:[redacted]@example.com/repo.git",
		"password = invented-secret-value":                                           "password = [redacted]",
		"see " + tok("AK", "IA", "ABCDEFGHIJKLMNOP") + " now":                        "see [redacted] now",
		"token=" + tok("ghp", "_", "aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789"):           "token=[redacted]",
		"-----BEGIN RSA PRIVATE KEY-----\nMIIB\n-----END RSA PRIVATE KEY----- after": "[redacted] after", //gitleaks:allow
	}
	for in, want := range cases {
		if got := String(in); got != want {
			t.Errorf("String(%q)\n got %q\nwant %q", in, got, want)
		}
	}
}

func TestPrivateKeyBlocks(t *testing.T) {
	inputs := []string{
		"x -----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\n-----END PRIVATE KEY----- y",     //gitleaks:allow
		"-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAA\n-----END OPENSSH PRIVATE KEY-----", //gitleaks:allow
		"-----BEGIN EC PRIVATE KEY-----\ncut off here without an end",                                      //gitleaks:allow
		"-----BEGIN PGP PRIVATE KEY BLOCK-----\nlQOYBF\n-----END PGP PRIVATE KEY BLOCK-----",
	}
	for _, in := range inputs {
		out := String(in)
		if strings.Contains(out, "BEGIN") || strings.Contains(out, "MII") || strings.Contains(out, "b3Bl") || strings.Contains(out, "cut off") {
			t.Errorf("key material survived: %q -> %q", in, out)
		}
	}
}

func TestStringLeavesOrdinaryTextAlone(t *testing.T) {
	plain := []string{
		"",
		"Lumen delivered a task to Lumen-Builder",
		"VERIFY ping",
		"Merged branch feature/add-activity-dock into main",
		"docs/database-readers-no-access",
		"2026-12-07T08:00:00Z",
		"20261207080000",
		"version v1.22.4 released",
		"commit abc1234 and 0a1b2c3d4e5f",
		"/Users/example/Library/Application Support/agent-monitor/config.json",
		"agent-monitor-v2-release-candidate-2026",
		"Build_2026_release_candidate_number_42_final",
		"internationalization-configuration-settings",
		"ThisIsAVeryLongIdentifierNameForTesting",
		"The reviewer asked for a token budget estimate",
		"reset the password for the test account",
		"secretary meeting at 10:30",
		"risk-assessment-for-the-quarterly-report",
		"https://example.com/docs/getting-started?lang=en",
		"pneumonoultramicroscopicsilicovolcanoconiosis",
		"Running go test -race ./... in the sandbox",
		"The bearer of good news",
		"12345678901234567890123456789012345",
	}
	for _, s := range plain {
		if got := String(s); got != s {
			t.Errorf("ordinary text changed:\n in: %q\nout: %q", s, got)
		}
	}
}

func TestStringIsIdempotent(t *testing.T) {
	all := []string{}
	for _, tc := range secretCases {
		all = append(all, tc.in)
	}
	all = append(all, "token: [redacted]", "Bearer [redacted]", "https://a:[redacted]@h/x", Mask+Mask)
	for _, s := range all {
		once := String(s)
		twice := String(once)
		if once != twice {
			t.Errorf("not idempotent:\n once %q\ntwice %q", once, twice)
		}
	}
}

func TestStringHandlesInvalidUTF8(t *testing.T) {
	out := String("bad \xff\xfe byte sk-abcdefghijklmnop1234567890")
	if !utf8.ValidString(out) {
		t.Fatalf("output not valid UTF-8: %q", out)
	}
	if strings.Contains(out, "sk-abc") {
		t.Fatalf("secret survived: %q", out)
	}
}

func TestLine(t *testing.T) {
	if got := Line("  hello\n\tworld  \r\n again ", 0); got != "hello world again" {
		t.Errorf("fold: got %q", got)
	}
	if got := Line("abcdefghij", 5); got != "abcd…" {
		t.Errorf("cut: got %q", got)
	}
	if got := Line("äöüßéèêëîï", 4); got != "äöü…" {
		t.Errorf("rune cut: got %q", got)
	}
	if got := Line("short", 10); got != "short" {
		t.Errorf("no cut: got %q", got)
	}
	// Redaction happens before cutting: a cut must never expose a prefix of
	// a token that would no longer match.
	in := "x " + tok("ghp", "_", "aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789")
	for max := 1; max < len(in)+2; max++ {
		out := Line(in, max)
		if strings.Contains(out, tok("ghp", "_")) {
			t.Fatalf("Line(%d) exposed token prefix: %q", max, out)
		}
		if strings.Contains(out, "[redacted") && !strings.Contains(out, Mask) {
			t.Fatalf("Line(%d) left half a mask: %q", max, out)
		}
	}
}

func TestIsSecretFile(t *testing.T) {
	secret := []string{
		".env", "prod.env", ".env.local", "server.pem", "tls.key", "id_rsa", "id_rsa.pub", "id_ed25519",
		"client_secret.json", "my-secrets.yaml", "credentials", "credentials.json", "aws_credentials",
		".netrc", ".npmrc", ".pypirc", ".git-credentials", "store.p12", "cert.pfx", "keys.kdbx",
		"api-token.txt", "dir/sub/.ENV", `C:\Users\x\secret.txt`, "password.txt",
	}
	for _, s := range secret {
		if !IsSecretFile(s) {
			t.Errorf("IsSecretFile(%q) = false, want true", s)
		}
	}
	ok := []string{"digest.md", "tasks.md", "bugs.md", "SOUL.md", "bot.json", "config.json", "README.md", "environment.md", "keyboard.txt", "", "."}
	for _, s := range ok {
		if IsSecretFile(s) {
			t.Errorf("IsSecretFile(%q) = true, want false", s)
		}
	}
}

func TestWriterRedactsLog(t *testing.T) {
	var buf bytes.Buffer
	l := log.New(NewWriter(&buf), "", 0)
	l.Printf("connecting with sk-abcdefghijklmnop1234567890")
	if strings.Contains(buf.String(), "sk-abc") || !strings.Contains(buf.String(), Mask) {
		t.Fatalf("log not redacted: %q", buf.String())
	}
	n, err := NewWriter(&buf).Write([]byte("Bearer abcdefgh12345678\n"))
	if err != nil || n != len("Bearer abcdefgh12345678\n") {
		t.Fatalf("Write returned %d, %v", n, err)
	}
}

func FuzzStringNeverPanicsAndIsIdempotent(f *testing.F) {
	for _, tc := range secretCases {
		f.Add(tc.in)
	}
	f.Fuzz(func(t *testing.T, s string) {
		once := String(s)
		if String(once) != once {
			t.Fatalf("not idempotent for %q", s)
		}
		_ = Line(s, 17)
	})
}
