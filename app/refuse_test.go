package main

import (
	"errors"
	"testing"
)

func TestNoRuleNoWindow(t *testing.T) {
	for _, rule := range []error{nil, errors.New("not installed")} {
		opened, refused := false, false
		openRuled(rule, func() { opened = true }, func() { refused = true })
		if opened != (rule == nil) || refused != (rule != nil) {
			t.Errorf("%v: opened %v, refused %v", rule, opened, refused)
		}
	}
}
