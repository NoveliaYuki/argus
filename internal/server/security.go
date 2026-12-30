package server

import (
	"fmt"
	"net"
	"net/http"
	"strconv"
	"strings"
)

// ListenHost is the only address the server ever listens on. There is no
// option to change it.
const ListenHost = "127.0.0.1"

// ContentSecurityPolicy is sent with every response. Scripts may only come
// from the app itself (no inline scripts, nothing remote). Inline styles
// are allowed because SVG mascots use style attributes; nothing can be
// loaded from anywhere but the app. Frames may show only the app's own
// documents (the PR previews' sandboxed diagram frame, which a handler
// sends with its own, stricter policy).
const ContentSecurityPolicy = "default-src 'none'; " +
	"script-src 'self'; " +
	"style-src 'self' 'unsafe-inline'; " +
	"img-src 'self' data: blob:; " +
	"font-src 'self'; " +
	"connect-src 'self'; " +
	"frame-src 'self'; " +
	"manifest-src 'self'; " +
	"base-uri 'none'; " +
	"form-action 'none'; " +
	"frame-ancestors 'none'"

// PermissionsPolicy switches off powerful browser features.
const PermissionsPolicy = "accelerometer=(), camera=(), geolocation=(), gyroscope=(), magnetometer=(), microphone=(), payment=(), usb=()"

// TokenHeader carries the per-run secret token on state-changing requests.
const TokenHeader = "X-Agent-Monitor-Token"

// CheckLoopback refuses any listening address other than 127.0.0.1.
func CheckLoopback(addr string) error {
	host, port, err := net.SplitHostPort(addr)
	if err != nil {
		return fmt.Errorf("refusing to listen on %q: %v", addr, err)
	}
	if host != ListenHost {
		return fmt.Errorf("refusing to listen on %q: agent-monitor only listens on %s", addr, ListenHost)
	}
	ip := net.ParseIP(host)
	if ip == nil || !ip.IsLoopback() || ip.To4() == nil {
		return fmt.Errorf("refusing to listen on %q: not the IPv4 loopback address", addr)
	}
	if n, err := strconv.Atoi(port); err != nil || n < 0 || n > 65535 {
		return fmt.Errorf("refusing to listen on %q: bad port", addr)
	}
	return nil
}

// Tailnet is the one way the page may be reached from another device: a
// request that `tailscale serve` forwarded from inside the owner's tailnet
// (docs/v2/MOBILE.md). The program still listens on 127.0.0.1 only.
type Tailnet struct {
	// Logins are the Tailscale logins allowed in (compared without regard
	// to case).
	Logins []string
	// Host is the exact name the page is served under, for example
	// "studio.example-tailnet.ts.net" (no scheme, no port).
	Host string
}

// IdentityHeader carries the login that `tailscale serve` adds to each
// request it forwards.
const IdentityHeader = "Tailscale-User-Login"

// guard holds what the request checks need to know.
type guard struct {
	port    int
	tailnet *Tailnet // nil: no forwarded request is accepted
	// remote marks the remote listener's guard: every request there must
	// pass tailnetCheck, forwarded headers or not. The main listener's
	// guard has no tailnet, so it refuses every forwarded request.
	remote bool
}

func (g guard) hosts() []string {
	p := strconv.Itoa(g.port)
	return []string{ListenHost + ":" + p, "localhost:" + p}
}

func (g guard) origins() []string {
	p := strconv.Itoa(g.port)
	return []string{"http://" + ListenHost + ":" + p, "http://localhost:" + p}
}

func contains(list []string, s string) bool {
	for _, x := range list {
		if x == s {
			return true
		}
	}
	return false
}

// isSafeMethod reports methods that never change anything.
func isSafeMethod(m string) bool { return m == http.MethodGet || m == http.MethodHead }

// forwarded reports whether a request looks like it went through a proxy:
// it carries a Tailscale-*, X-Forwarded-*, Forwarded or X-Real-Ip header.
// Fail closed: a request with any of them is never treated as a local one,
// whatever its Host says (a proxy may rewrite the Host to the loopback
// address), so it must pass the tailnet rules below or it is refused.
func forwarded(r *http.Request) bool {
	for k := range r.Header {
		k = strings.ToLower(k)
		if strings.HasPrefix(k, "tailscale-") || strings.HasPrefix(k, "x-forwarded-") || k == "forwarded" || k == "x-real-ip" {
			return true
		}
	}
	return false
}

// tailnetCheck decides a forwarded request. It returns the one origin such
// a request may carry ("https://<host>") or an HTTP status and reason.
func (g guard) tailnetCheck(r *http.Request) (origin string, code int, why string) {
	t := g.tailnet
	if t == nil || t.Host == "" || len(t.Logins) == 0 {
		return "", http.StatusForbidden, "forwarded requests are not accepted"
	}
	// The served host: the Host header, or, when a proxy rewrote that to
	// the loopback address, the single X-Forwarded-Host.
	host := strings.ToLower(r.Host)
	if contains(g.hosts(), host) {
		xs := r.Header.Values("X-Forwarded-Host")
		if len(xs) != 1 {
			return "", http.StatusMisdirectedRequest, "unexpected Host header"
		}
		host = strings.ToLower(strings.TrimSpace(xs[0]))
	}
	if host != strings.ToLower(t.Host) {
		return "", http.StatusMisdirectedRequest, "unexpected Host header"
	}
	ids := r.Header.Values(IdentityHeader)
	if len(ids) != 1 || strings.TrimSpace(ids[0]) == "" {
		return "", http.StatusForbidden, "no Tailscale identity"
	}
	login := strings.TrimSpace(ids[0])
	ok := false
	for _, l := range t.Logins {
		if strings.EqualFold(l, login) {
			ok = true
		}
	}
	if !ok {
		return "", http.StatusForbidden, "this Tailscale login may not open the page"
	}
	return "https://" + host, 0, ""
}

// check returns an HTTP status and reason when a request must be refused,
// or 0 when it may pass.
//
//   - Host must be the loopback address or localhost with our port (defends
//     against DNS rebinding); with the tailnet mode on, a request that went
//     through `tailscale serve` instead must be for the configured host and
//     carry the identity of a login on the list (tailnetCheck).
//   - A present Origin must be our own (for a forwarded request, the served
//     https address).
//   - Fetch metadata: API requests must be same-origin (or typed by the
//     user, "none"); other sites may at most navigate to the page itself.
//   - State-changing requests need our Origin, and same-origin fetch
//     metadata when the browser sends it.
func (g guard) check(r *http.Request) (int, string) {
	origins, code, why := g.allowedOrigins(r)
	if code != 0 {
		return code, why
	}
	origin := r.Header.Get("Origin")
	if origin != "" && !contains(origins, origin) {
		return http.StatusForbidden, "cross-origin request refused"
	}
	site := r.Header.Get("Sec-Fetch-Site")
	if !siteAllowed(r, site) {
		return http.StatusForbidden, "cross-site request refused"
	}
	return checkMethod(r.Method, origin, site)
}

// allowedOrigins checks where the request is from and returns the origins it
// may carry, or an HTTP status and reason.
func (g guard) allowedOrigins(r *http.Request) ([]string, int, string) {
	if g.remote || forwarded(r) {
		o, code, why := g.tailnetCheck(r)
		return []string{o}, code, why
	}
	if !contains(g.hosts(), strings.ToLower(r.Host)) {
		return nil, http.StatusMisdirectedRequest, "unexpected Host header"
	}
	return g.origins(), 0, ""
}

// siteAllowed reports whether the fetch metadata lets the request through:
// absent, same-origin or typed by the user; from another site only a
// navigation to a page.
func siteAllowed(r *http.Request, site string) bool {
	if site == "" || site == "same-origin" || site == "none" {
		return true
	}
	return isSafeMethod(r.Method) && r.Header.Get("Sec-Fetch-Mode") == "navigate" && !strings.HasPrefix(r.URL.Path, "/api/")
}

// checkMethod refuses a state-changing request without an Origin or from
// another site, and every method the server has no use for.
func checkMethod(method, origin, site string) (int, string) {
	switch method {
	case http.MethodGet, http.MethodHead:
	case http.MethodPost, http.MethodPut, http.MethodPatch, http.MethodDelete:
		if origin == "" {
			return http.StatusForbidden, "missing Origin on a state-changing request"
		}
		if site != "" && site != "same-origin" {
			return http.StatusForbidden, "cross-site request refused"
		}
	default:
		return http.StatusMethodNotAllowed, "method not allowed"
	}
	return 0, ""
}

// secure wraps every handler: security headers on every response, then the
// request checks.
func (g guard) secure(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("Content-Security-Policy", ContentSecurityPolicy)
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("X-Frame-Options", "DENY")
		h.Set("Referrer-Policy", "no-referrer")
		h.Set("Cross-Origin-Opener-Policy", "same-origin")
		h.Set("Cross-Origin-Resource-Policy", "same-origin")
		h.Set("Permissions-Policy", PermissionsPolicy)
		if code, why := g.check(r); code != 0 {
			h.Set("Cache-Control", "no-store")
			if code == http.StatusMethodNotAllowed {
				h.Set("Allow", "GET, HEAD, POST")
			}
			http.Error(w, why, code)
			return
		}
		next.ServeHTTP(w, r)
	})
}
