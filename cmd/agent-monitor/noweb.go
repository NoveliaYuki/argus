package main

import "os"

// noWebEnv is the environment variable that switches the browser pages off
// like -no-web does ("1" or "true").
const noWebEnv = "AGENT_MONITOR_NO_WEB"

// noWebNote is the sentence serve, check and print use to show the setting.
const noWebNote = "Browser pages are off (-no-web): the page, its scripts, styles, fonts and images answer 404; the API, the streams and the theme pack files are served as usual."

// noWebOn tells whether the flag or the environment variable is set.
func noWebOn(flagSet bool) bool {
	if flagSet {
		return true
	}
	switch os.Getenv(noWebEnv) {
	case "1", "true":
		return true
	}
	return false
}
