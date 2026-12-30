// Package trace prints stage timestamps for the freshness breakdown.
//
// With AGENT_MONITOR_TRACE_STAGES=1 in the environment, Mark writes one line
// "TRACE <microseconds since 1970> <stage>" to standard error; without it
// Mark does nothing (one flag test). The lines in the server's log can be
// read next to a client's own timestamps.
package trace

import (
	"fmt"
	"os"
	"time"
)

// On tells whether stage marks are written.
var On = os.Getenv("AGENT_MONITOR_TRACE_STAGES") == "1"

// MarkOf is Mark for a stage about one thing: the two are joined only when
// marks are written.
func MarkOf(stage, what string) {
	if On {
		Mark(stage + " " + what)
	}
}

// Mark writes the current time with the stage name.
func Mark(stage string) {
	if !On {
		return
	}
	fmt.Fprintf(os.Stderr, "TRACE %d %s\n", time.Now().UnixMicro(), stage)
}
