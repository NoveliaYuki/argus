package weather

import "testing"

func TestLoopbackEndpoint(t *testing.T) {
	for in, ok := range map[string]bool{
		"http://127.0.0.1:5123/v1/forecast": true,
		"http://localhost:9/x":              true,
		"https://127.0.0.1:5123/":           false,
		"http://example.com/v1/forecast":    false,
		"http://127.0.0.2/":                 false,
		"http://user:pw@127.0.0.1/":         false,
		"http://127.0.0.1/?a=b":             false,
		"ftp://127.0.0.1/":                  false,
		"not a url":                         false,
		"http://127.0.0.1.example.com/":     false,
	} {
		if _, got := LoopbackEndpoint(in); got != ok {
			t.Errorf("LoopbackEndpoint(%q) = %v, want %v", in, got, ok)
		}
	}
}
