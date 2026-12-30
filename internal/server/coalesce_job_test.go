package server

import (
	"testing"

	"agentmonitor/internal/collector"
)

// Waiting job stamps say the same thing: the newest replaces the others.
func TestWaitingJobStampsReplaceEachOther(t *testing.T) {
	var c coalescer
	c.add(collector.Message{Event: "job", Rev: 1})
	if !c.hasStamp() {
		t.Error("a waiting job stamp is not seen")
	}
	c.add(collector.Message{Event: "job", Rev: 2})
	if got := c.take(); len(got) != 1 || got[0].Rev != 2 {
		t.Errorf("waiting: %+v", got)
	}
}
