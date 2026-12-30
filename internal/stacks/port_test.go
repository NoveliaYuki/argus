package stacks

import (
	"net"
	"testing"
)

func TestSystemPortBusy(t *testing.T) {
	for _, addr := range []string{"0.0.0.0:0", "127.0.0.1:0"} {
		l, err := net.Listen("tcp", addr)
		if err != nil {
			t.Fatal(err)
		}
		port := l.Addr().(*net.TCPAddr).Port
		if !systemPortBusy(port) {
			t.Errorf("a listener on %s makes the port busy", addr)
		}
		must(t, l.Close())
		if systemPortBusy(port) {
			t.Errorf("port %d is free again after the listener closed", port)
		}
	}
	if systemPortBusy(0) || systemPortBusy(70000) {
		t.Errorf("out of range is not busy")
	}
}
