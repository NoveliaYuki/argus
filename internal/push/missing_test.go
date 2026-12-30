package push

import (
	"errors"
	"testing"

	"agentmonitor/internal/filewatch"
)

// A folder that is not there is polled alone; the others keep their notices.
func TestOneMissingFolderIsPolledAlone(t *testing.T) {
	here, gone := filewatch.Folder{Dir: "here", Names: []string{"a"}}, filewatch.Folder{Dir: "gone", Names: []string{"b"}}
	got := unnoticed([]filewatch.Folder{gone, here}, nil, nil, map[string]error{"gone": errors.New("missing")}, nil)
	if len(got) != 1 || got[0].Dir != "gone" {
		t.Fatalf("polled %v", got)
	}
}
