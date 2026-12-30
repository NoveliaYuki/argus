package config

import (
	"strings"
	"testing"
)

const accessHead = `{"version":1,"bots":[{"id":"a","name":"A"}],"access":`

func TestAccessDefaultsOff(t *testing.T) {
	c := mustParse(t, minimal)
	if c.Access.Tailnet || len(c.Access.TailnetLogins) != 0 || c.Access.TailnetHost != "" {
		t.Errorf("default access: %+v", c.Access)
	}
}

// The remote door switched on, and written down but off.
const (
	accessOn  = accessHead + `{"tailnet":true,"tailnet_logins":["owner@example.com"],"tailnet_host":"studio.example-tailnet.ts.net","tailnet_port":8790}}`
	accessOff = accessHead + `{"tailnet":false,"tailnet_port":8790}}`
)

func TestAccessParses(t *testing.T) {
	c := mustParse(t, accessOn)
	if !c.Access.Tailnet || c.Access.TailnetLogins[0] != "owner@example.com" || c.Access.TailnetHost != "studio.example-tailnet.ts.net" || c.Access.TailnetPort != 8790 {
		t.Errorf("access: %+v", c.Access)
	}
	if p := c.RemotePort(0); p != 8790 {
		t.Errorf("RemotePort(0) = %d, want the configured 8790", p)
	}
	if p := c.RemotePort(9000); p != 9000 {
		t.Errorf("RemotePort(9000) = %d, want the flag's 9000", p)
	}
	// Written down but off: fine without logins and host.
	mustParse(t, accessHead+`{"tailnet":false}}`)
	off := mustParse(t, accessOff)
	if p := off.RemotePort(9000); p != 0 {
		t.Errorf("RemotePort with the mode off = %d, want 0", p)
	}
}

// The port of the remote door: the configured one, the flag's, and what is
// refused.
func TestResolveRemote(t *testing.T) {
	c := mustParse(t, accessOn)
	off := mustParse(t, accessOff)
	if p, err := c.ResolveRemote(0, 7842); p != 8790 || err != nil {
		t.Errorf("ResolveRemote(0) = %d, %v", p, err)
	}
	if p, err := c.ResolveRemote(9000, 7842); p != 9000 || err != nil {
		t.Errorf("ResolveRemote(9000) = %d, %v", p, err)
	}
	if _, err := c.ResolveRemote(0, 8790); err == nil || !strings.Contains(err.Error(), "main port") {
		t.Errorf("same as the main port: %v", err)
	}
	if _, err := c.ResolveRemote(80, 7842); err == nil || !strings.Contains(err.Error(), "not usable") {
		t.Errorf("port 80: %v", err)
	}
	if p, err := off.ResolveRemote(0, 7842); p != 0 || err != nil {
		t.Errorf("mode off, no flag = %d, %v", p, err)
	}
	if _, err := off.ResolveRemote(9000, 7842); err == nil || !strings.Contains(err.Error(), "access.tailnet is off") {
		t.Errorf("mode off with a flag: %v", err)
	}
}

func TestAccessProblems(t *testing.T) {
	for name, c := range map[string]struct{ access, want string }{
		"on without logins":    {`{"tailnet":true,"tailnet_host":"studio.example-tailnet.ts.net"}`, "access.tailnet_logins"},
		"on without host":      {`{"tailnet":true,"tailnet_logins":["owner@example.com"]}`, "access.tailnet_host"},
		"on without port":      {`{"tailnet":true,"tailnet_logins":["owner@example.com"],"tailnet_host":"a.b.ts.net"}`, "access.tailnet_port"},
		"port too low":         {`{"tailnet_port":80}`, "access.tailnet_port"},
		"port too high":        {`{"tailnet_port":70000}`, "access.tailnet_port"},
		"login not an address": {`{"tailnet":true,"tailnet_logins":["owner"],"tailnet_host":"a.b.ts.net"}`, "access.tailnet_logins[0]"},
		"login with a space":   {`{"tailnet_logins":["o w@example.com"]}`, "access.tailnet_logins[0]"},
		"tagged devices":       {`{"tailnet_logins":["tagged-devices"]}`, "access.tailnet_logins[0]"},
		"host with a scheme":   {`{"tailnet_host":"https://studio.example-tailnet.ts.net"}`, "access.tailnet_host"},
		"host with a port":     {`{"tailnet_host":"studio.example-tailnet.ts.net:8443"}`, "access.tailnet_host"},
		"host not a ts.net":    {`{"tailnet_host":"studio.example.org"}`, "access.tailnet_host"},
		"upper-case host":      {`{"tailnet_host":"Studio.example-tailnet.ts.net"}`, "access.tailnet_host"},
		"too many logins":      {`{"tailnet_logins":["a@e.com","b@e.com","c@e.com","d@e.com","e@e.com","f@e.com","g@e.com","h@e.com","i@e.com","j@e.com","k@e.com","l@e.com","m@e.com","n@e.com","o@e.com","p@e.com","q@e.com"]}`, "more than"},
		"unknown key":          {`{"tailnet_public":true}`, "tailnet_public"},
		"tailnet a string":     {`{"tailnet":"yes"}`, "tailnet"},
	} {
		_, err := Parse([]byte(accessHead + c.access + `}`))
		if err == nil || !strings.Contains(err.Error(), c.want) {
			t.Errorf("%s: want a problem naming %q, got %v", name, c.want, err)
		}
	}
}
