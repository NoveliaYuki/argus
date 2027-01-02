package main

import (
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strconv"

	"agentmonitor/internal/config"
)

// starterConfig is what `agent-monitor init` writes: the format's version,
// the data source and one invented starting bot (the format needs at least
// one). Nothing in it belongs to a person or a setup.
type starterConfig struct {
	Version int           `json:"version"`
	Source  config.Source `json:"source"`
	Bots    []config.Bot  `json:"bots"`
}

// starterFor makes the first configuration: the live source with the
// Orca command found on this computer, or, when there is none, the demo
// source (the invented team of the format's smallest example).
func starterFor(orcaPath string) starterConfig {
	solo, _ := config.Example(config.ExampleSolo)
	c := starterConfig{Version: config.Version, Bots: solo.Bots}
	if orcaPath == "" {
		c.Source = config.Source{Kind: config.SourceDemo}
	} else {
		c.Source = config.Source{Kind: config.SourceOrca, OrcaCommand: withTilde(orcaPath)}
	}
	return c
}

// render writes the starter as the file's text and checks that the
// program itself accepts it.
func (c starterConfig) render() ([]byte, error) {
	data, err := json.MarshalIndent(c, "", "  ")
	if err != nil {
		return nil, err
	}
	data = append(data, '\n')
	if _, err := config.Parse(data); err != nil {
		return nil, fmt.Errorf("the starting configuration is not valid: %w", err)
	}
	return data, nil
}

const initUsage = `Usage: agent-monitor init [--dry-run] [--force]

Finds Orca and writes a first configuration file in the standard place,
with generic settings only. An existing file is never changed: run again,
it says so. --force replaces it (the old file is kept beside it as .bak).
--dry-run prints what would be written and writes nothing.
`

func initCommand(h *host, args []string, stdout, stderr io.Writer) int {
	flags := flag.NewFlagSet("init", flag.ContinueOnError)
	flags.SetOutput(stderr)
	flags.Usage = func() { fmt.Fprint(stderr, initUsage) }
	dry := flags.Bool("dry-run", false, "print what would be written and write nothing")
	force := flags.Bool("force", false, "replace an existing file (kept as .bak)")
	if code := parse(flags, args); code >= 0 {
		return code
	}
	path, err := config.DefaultPath()
	if err != nil {
		fmt.Fprintf(stderr, "agent-monitor init: %v\n", err)
		return 1
	}

	found := findOrca(h, nil)
	data, err := starterFor(found.Path).render()
	if err != nil {
		fmt.Fprintf(stderr, "agent-monitor init: %v\n", err)
		return 1
	}
	tellOrca(found, stdout)

	_, statErr := os.Stat(path)
	exists := statErr == nil
	if statErr != nil && !errors.Is(statErr, fs.ErrNotExist) {
		fmt.Fprintf(stderr, "agent-monitor init: cannot look at %s: %v\n", path, statErr)
		return 1
	}
	if exists && !*force {
		fmt.Fprintf(stdout, "There is a configuration file at %s already, so nothing was changed.\n", path)
		fmt.Fprintf(stdout, "Check it with 'agent-monitor doctor'; 'agent-monitor init --force' starts over (the old file is kept as %s).\n", filepath.Base(path)+".bak")
		return 0
	}

	if *dry {
		tellDryRun(stdout, path, exists, data)
		return orcaExit(found, stderr)
	}
	if err := writeStarter(path, data, exists, stdout); err != nil {
		fmt.Fprintf(stderr, "agent-monitor init: %v\n", err)
		return 1
	}
	tellWritten(h, stdout, path, found)
	return orcaExit(found, stderr)
}

// tellOrca says where Orca was found and what of it cannot be read yet.
func tellOrca(found orcaInfo, stdout io.Writer) {
	if found.Path == "" {
		return
	}
	fmt.Fprintf(stdout, "Orca found: %s\n", found.Path)
	if found.BotsErr != nil {
		fmt.Fprintf(stdout, "Its bots folder %s cannot be read yet (%s); start Orca once and it appears.\n", found.BotsDir, reasonOf(found.BotsErr))
	}
}

// tellDryRun prints what would be written to path.
func tellDryRun(stdout io.Writer, path string, exists bool, data []byte) {
	fmt.Fprintf(stdout, "Dry run: nothing is written. Would write %s", path)
	if exists {
		fmt.Fprintf(stdout, " (the old file would be kept as %s)", backupName(path))
	}
	fmt.Fprintf(stdout, ":\n%s", data)
}

// tellWritten says what the new file does and what to run next.
func tellWritten(h *host, stdout io.Writer, path string, found orcaInfo) {
	fmt.Fprintf(stdout, "Wrote %s.\n", path)
	if found.Path == "" {
		fmt.Fprintln(stdout, "It uses the demo source (an invented team) until Orca is found.")
	} else {
		fmt.Fprintln(stdout, "It uses the live source. Describe your own bots in the file (docs/TEAM.md); the one in it is an invented placeholder.")
	}
	next := "Next: 'agent-monitor doctor' checks the setup, 'agent-monitor service install' starts it at login."
	// A service file of the user's own is not to be replaced.
	if _, _, err := installedService(); err != nil && h.goos == "darwin" {
		next = "Next: 'agent-monitor doctor' checks the setup."
	}
	fmt.Fprintln(stdout, next)
}

// writeStarter writes the file at path, keeping the one that is there.
func writeStarter(path string, data []byte, exists bool, stdout io.Writer) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return fmt.Errorf("cannot make the folder %s: %w", filepath.Dir(path), err)
	}
	if exists {
		bak := backupName(path)
		if err := os.Rename(path, bak); err != nil {
			return fmt.Errorf("cannot keep the old file as %s: %w", bak, err)
		}
		fmt.Fprintf(stdout, "The old file is kept as %s.\n", bak)
	}
	// O_EXCL: a file that appeared in the meantime is never overwritten.
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o644)
	if err != nil {
		return fmt.Errorf("cannot write %s: %w", path, err)
	}
	if _, err = f.Write(data); err == nil {
		err = f.Close()
	} else {
		_ = f.Close() // the write's error is the one told
	}
	if err != nil {
		return fmt.Errorf("cannot write %s: %w", path, err)
	}
	return nil
}

// orcaExit reports a missing Orca with its fix and gives the exit code:
// 0 when Orca was found, 1 when not.
func orcaExit(in orcaInfo, stderr io.Writer) int {
	if in.Path != "" {
		return 0
	}
	fmt.Fprintf(stderr, "Orca was not found: there is no %q command on the PATH.\n", in.Command)
	fmt.Fprintln(stderr, "Fix: install Orca and its command line tool so that 'orca' works in a terminal, then run 'agent-monitor init --force'.")
	return 1
}

// backupName is the first free name for the old file: config.json.bak,
// then config.json.bak.1 and so on.
func backupName(path string) string {
	name := path + ".bak"
	for i := 1; ; i++ {
		if _, err := os.Lstat(name); errors.Is(err, fs.ErrNotExist) {
			return name
		}
		name = path + ".bak." + strconv.Itoa(i)
	}
}

// reasonOf is a short plain reason for a file system error.
func reasonOf(err error) string {
	switch {
	case errors.Is(err, fs.ErrNotExist):
		return "it does not exist"
	case errors.Is(err, fs.ErrPermission):
		return "permission denied"
	}
	return err.Error()
}
