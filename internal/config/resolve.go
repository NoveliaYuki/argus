package config

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

// Environment variables that override the configuration.
const (
	EnvConfig = "AGENT_MONITOR_CONFIG"
	EnvPort   = "AGENT_MONITOR_PORT"
)

// ExamplePrefix lets -config and AGENT_MONITOR_CONFIG name a built-in
// example, as in "-config example:studio".
const ExamplePrefix = "example:"

// DefaultPath returns the default configuration file location inside the
// operating system's user configuration folder:
// macOS ~/Library/Application Support/agent-monitor/config.json,
// Linux ~/.config/agent-monitor/config.json (or $XDG_CONFIG_HOME),
// Windows %AppData%\agent-monitor\config.json.
func DefaultPath() (string, error) {
	dir, err := os.UserConfigDir()
	if err != nil {
		return "", fmt.Errorf("cannot find the user configuration folder: %w", err)
	}
	return filepath.Join(dir, "agent-monitor", "config.json"), nil
}

// Origin tells where the running configuration came from.
type Origin struct {
	// Path of the file, empty for a built-in example.
	Path string
	// Example is the name of the built-in example in use, if any.
	Example string
	// Demo is true when no file existed and the studio example is shown.
	Demo bool
	// Note is a sentence to print at start ("" when there is nothing to say).
	Note string
	// Roster says what the roster file added (see WithRoster).
	Roster RosterInfo
}

// ResolveOptions are the inputs of Resolve. Zero functions use the real
// environment and file system.
type ResolveOptions struct {
	ConfigFlag  string // value of -config
	ExampleFlag string // value of -example
	Getenv      func(string) string
	DefaultPath func() (string, error)
	Stat        func(string) (fs.FileInfo, error)
}

// Resolve finds and loads the configuration: a named example, the -config
// flag, the AGENT_MONITOR_CONFIG variable, or the default location. When the
// default file does not exist, the studio example runs in demo mode.
func Resolve(o ResolveOptions) (*Config, Origin, error) {
	o = o.withDefaults()
	if o.ExampleFlag != "" {
		return loadExample(o.ExampleFlag)
	}
	path, from := o.ConfigFlag, "the -config flag"
	if path == "" {
		path, from = o.Getenv(EnvConfig), "the "+EnvConfig+" environment variable"
	}
	if name, ok := strings.CutPrefix(path, ExamplePrefix); ok {
		return loadExample(name)
	}
	if path != "" {
		return loadNamed(ExpandHome(path), from)
	}
	return o.loadDefault()
}

// withDefaults fills in the real environment and file system.
func (o ResolveOptions) withDefaults() ResolveOptions {
	if o.Getenv == nil {
		o.Getenv = os.Getenv
	}
	if o.DefaultPath == nil {
		o.DefaultPath = DefaultPath
	}
	if o.Stat == nil {
		o.Stat = os.Stat
	}
	return o
}

// loadNamed loads the file the user named; from says how.
func loadNamed(path, from string) (*Config, Origin, error) {
	c, origin, err := loadFile(path)
	if err != nil {
		var ps Problems
		if errors.As(err, &ps) && len(ps) == 1 && strings.HasPrefix(ps[0].Message, "there is no configuration file") {
			return nil, Origin{}, fmt.Errorf("%s points to %s, but there is no file there", from, path)
		}
	}
	return c, origin, err
}

// loadFile loads a settings file with its roster.
func loadFile(path string) (*Config, Origin, error) {
	c, err := Load(path)
	if err != nil {
		return nil, Origin{Path: path}, err
	}
	c, ro := WithRoster(c, path)
	return c, Origin{Path: path, Roster: ro}, nil
}

// loadDefault loads the file of the default location, or the studio example
// when there is none.
func (o ResolveOptions) loadDefault() (*Config, Origin, error) {
	def, err := o.DefaultPath()
	if err != nil {
		return nil, Origin{}, err
	}
	if _, err := o.Stat(def); err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			c, _ := Example(ExampleStudio)
			return c, Origin{
				Example: ExampleStudio,
				Demo:    true,
				Note: fmt.Sprintf("No configuration file at %s, so this is demo mode with an invented team. "+
					"Write a file there (see 'agent-monitor schema') or start with -config <file>.", def),
			}, nil
		}
		return nil, Origin{}, fmt.Errorf("cannot look at %s: %w", def, err)
	}
	return loadFile(def)
}

func loadExample(name string) (*Config, Origin, error) {
	c, ok := Example(name)
	if !ok {
		return nil, Origin{}, fmt.Errorf("there is no built-in example called %q; choose one of: %s", name, strings.Join(ExampleNames(), ", "))
	}
	return c, Origin{Example: name, Note: fmt.Sprintf("Showing the built-in %q example team with invented activity.", name)}, nil
}

// ResolvePort picks the port: the -port flag when given, else
// AGENT_MONITOR_PORT, else the file, else 7842. 0 from a flag or the
// environment means "any free port".
func ResolvePort(flagSet bool, flagValue int, getenv func(string) string, c *Config) (int, error) {
	if getenv == nil {
		getenv = os.Getenv
	}
	if flagSet {
		if flagValue < 0 || flagValue > 65535 {
			return 0, fmt.Errorf("the -port flag is %d; it must be between 0 and 65535", flagValue)
		}
		return flagValue, nil
	}
	if v := strings.TrimSpace(getenv(EnvPort)); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 0 || n > 65535 {
			return 0, fmt.Errorf("%s is %q; it must be a number between 0 and 65535", EnvPort, v)
		}
		return n, nil
	}
	return c.EffectivePort(), nil
}
