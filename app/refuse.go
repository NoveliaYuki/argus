package main

// Without the navigation rule any page could take the window over, so there is
// then no window: the app says so and ends.

import (
	"log"

	"github.com/egoist/mygo"
)

const noRule = "Argus cannot keep its window on its own page, so it will close."

// openRuled opens the window only when the rule is in place.
func openRuled(rule error, open, refuse func()) {
	if rule != nil {
		log.Print(rule)
		refuse()
		return
	}
	open()
}

// refuseToRun shows one message, and quits.
func refuseToRun(quit func()) {
	if _, err := mygo.Dialog.Message(mygo.MessageOptions{Type: mygo.MessageError, Title: "Argus", Message: noRule, Buttons: []string{"Quit"}}); err != nil {
		log.Print(err)
	}
	quit()
}
