package main

import (
	"os"
	"os/exec"

	"agentmonitor/internal/config"
)

// feedFilesKnown tells whether every file the work command reads is in the
// watched list of home: it is the status command of the configured asys, and
// the home it reads (ASYS_HOME of the program's own environment, else the
// default of asys) is that one. The files of another command are not known.
func feedFilesKnown(command []string, bin, home string) bool {
	if home == "" || len(command) < 2 || command[1] != "status" {
		return false
	}
	path, err := exec.LookPath(command[0])
	if err != nil {
		return false
	}
	read := os.Getenv("ASYS_HOME")
	if read == "" {
		read = config.ExpandHome("~/.agent-sys")
	}
	return sameFile(path, config.ExpandHome(bin)) && sameFile(read, home)
}

// sameFile tells whether both paths name one existing file or folder.
func sameFile(a, b string) bool {
	x, err := os.Stat(a)
	if err != nil {
		return false
	}
	y, err := os.Stat(b)
	return err == nil && os.SameFile(x, y)
}
