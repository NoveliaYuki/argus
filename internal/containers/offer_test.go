package containers

import (
	"encoding/json"
	"testing"
	"time"
)

func sent(sub *viewSub) (View, bool) {
	select {
	case b := <-sub.ch:
		var v View
		_ = json.Unmarshal(b, &v)
		return v, true
	default:
		return View{}, false
	}
}

// A view is offered again after every check, because the page's "checked N
// ago" is true only then; the same view with the same check time is not.
func TestViewIsOfferedAgainAfterEveryCheck(t *testing.T) {
	s := &Service{}
	sub := &viewSub{ch: make(chan []byte, 4)}
	at := time.Date(2030, 1, 2, 3, 4, 5, 0, time.UTC)
	v := View{Status: "ok", Containers: []Container{}, CheckedAt: at}

	s.offerLocked(sub, v)
	if got, ok := sent(sub); !ok || !got.CheckedAt.Equal(at) {
		t.Fatalf("first offer: %v %v", ok, got.CheckedAt)
	}
	s.offerLocked(sub, v)
	if _, ok := sent(sub); ok {
		t.Error("the same view and check time was offered twice")
	}
	v.CheckedAt = at.Add(3 * time.Second)
	s.offerLocked(sub, v)
	if got, ok := sent(sub); !ok || !got.CheckedAt.Equal(v.CheckedAt) {
		t.Errorf("a newer check was not offered: %v %v", ok, got.CheckedAt)
	}
	v.Status = "down"
	s.offerLocked(sub, v)
	if got, ok := sent(sub); !ok || got.Status != "down" {
		t.Errorf("a changed view was not offered: %v %+v", ok, got)
	}
}

// The check-time-free sum does not move with the check time.
func TestViewSumLeavesTheCheckTimeOut(t *testing.T) {
	a := View{Status: "ok", Containers: []Container{}, CheckedAt: time.Unix(1, 0)}
	b := a
	b.CheckedAt = time.Unix(2, 0)
	if viewSum(a) != viewSum(b) {
		t.Error("the sum depends on the check time")
	}
	b.Status = "down"
	if viewSum(a) == viewSum(b) {
		t.Error("the sum ignores the status")
	}
}
