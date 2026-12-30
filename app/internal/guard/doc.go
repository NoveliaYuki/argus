// Package guard has no code: its test keeps the app module's promise that
// it talks to this computer only. The main module has a test like it
// (TestNoOutboundCode in cmd/agent-monitor), which skips this module because
// it has its own go.mod.
package guard
