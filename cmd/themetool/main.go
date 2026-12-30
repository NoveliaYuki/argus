// Command themetool is the pack tool for theme packs made of pictures
// (docs/THEMES.md "Items made of pictures"). It runs on your own
// computer, reads folders of frames, and writes files into a pack folder;
// it needs no other program and opens no connection.
//
//	themetool frames -name NAME -out PACK [flags] CLIP...
//
// A CLIP is NAME=FOLDER followed by comma-separated settings, for example
//
//	sleep=frames/sleep,loop
//	wake=frames/wake
//	fly=frames/fly,loop
//	land=@wake
//
// FOLDER holds the clip's frames (.png, and .gif whose frames are taken
// in), in the order of their names. "@wake" plays the sheet of the clip
// wake backwards. See docs/THEMES.md for every flag.
package main

import (
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"image/color"
	"io"
	"math"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"

	"agentmonitor/internal/pics"
	"agentmonitor/internal/theme"
)

func main() {
	os.Exit(run(os.Args[1:], os.Stdout, os.Stderr))
}

func run(args []string, stdout, stderr io.Writer) int {
	if len(args) == 0 || args[0] == "-h" || args[0] == "--help" || args[0] == "help" {
		usage(stderr)
		return 2
	}
	switch args[0] {
	case "frames":
		return frames(args[1:], stdout, stderr)
	}
	fmt.Fprintf(stderr, "themetool: %q is not a command (the command is frames)\n", args[0])
	usage(stderr)
	return 2
}

func usage(w io.Writer) {
	fmt.Fprint(w, `themetool turns folders of frames into the pictures of a theme pack.

  themetool frames -name NAME -out PACK [flags] CLIP...

  CLIP     NAME=FOLDER[,loop][,pose=P][,from=A][,to=B][,fps=N][,exit=0;3]
           NAME=@OTHER[,from=A][,to=B]   the sheet of clip OTHER played backwards

  -name    the item's name in theme.json (required)
  -out     the pack's folder (required); sheets go to PACK/pics/
  -key     the key colour to remove, default #00ff00
  -no-key  keep the frames' own transparency instead of keying
  -tolerance, -softness   the key's edge (0 to 1, not both 0, default 0.2 and 0.2)
  -width   the width it is drawn at, in the slime's box units (default 40)
  -scale   sheet pixels per unit (default 2)
  -fps     frames a second (default 12)
  -at      where the anchor lands in the box, x,y (default 60,70)
  -anchor  the anchor as fractions of the frame, x,y (default 0.5,0.5)
  -cols    frames to a row of a sheet (default: as many as fit 4096 pixels)
  -label   the item's label
  -no-roam the item stays where it is drawn (default: declared as a roaming companion)
  -merge   put the item into PACK/theme.json (it is rewritten, keys sorted)

The clips sleep, wake, fly, land and idle have the poses curled and open by
default (sleep and land end curled; fly, idle and the end of wake are open).
It writes the sheets and PACK/NAME.item.json, the entry for "items".
`)
}

var (
	itemName = regexp.MustCompile(`^[a-z][a-z0-9-]{0,39}$`)
	// clipName is the rule a pack's clips follow; a clip's name is part of
	// its sheet's file name.
	clipName = regexp.MustCompile(`^[a-z][a-z0-9-]{0,23}$`)
)

// errUsage is a mistake the flag reader has already told the user about.
var errUsage = errors.New("usage")

// framesOptions is what the frames command was asked to do.
type framesOptions struct {
	name, out, label string
	noRoam, merge    bool
	build            pics.BuildOptions
	clips            []string
}

func frames(args []string, stdout, stderr io.Writer) int {
	o, err := parseFrames(args, stderr)
	if errors.Is(err, errUsage) {
		return 2
	}
	if err == nil {
		err = o.write(stdout)
	}
	if err != nil {
		fmt.Fprintf(stderr, "themetool: %v\n", err)
		return 1
	}
	return 0
}

// parseFrames reads and checks the flags of the frames command.
func parseFrames(args []string, stderr io.Writer) (framesOptions, error) {
	var o framesOptions
	fs := flag.NewFlagSet("frames", flag.ContinueOnError)
	fs.SetOutput(stderr)
	fs.StringVar(&o.name, "name", "", "")
	fs.StringVar(&o.out, "out", "", "")
	key := fs.String("key", "#00ff00", "")
	fs.BoolVar(&o.build.NoKey, "no-key", false, "")
	fs.Float64Var(&o.build.Key.Tolerance, "tolerance", 0.2, "")
	fs.Float64Var(&o.build.Key.Softness, "softness", 0.2, "")
	fs.Float64Var(&o.build.Width, "width", 40, "")
	fs.Float64Var(&o.build.Scale, "scale", 2, "")
	fs.Float64Var(&o.build.Fps, "fps", 12, "")
	at := fs.String("at", "60,70", "")
	anchor := fs.String("anchor", "0.5,0.5", "")
	fs.IntVar(&o.build.MaxCols, "cols", 0, "")
	fs.StringVar(&o.label, "label", "", "")
	fs.BoolVar(&o.noRoam, "no-roam", false, "")
	fs.BoolVar(&o.merge, "merge", false, "")
	if err := fs.Parse(args); err != nil {
		return o, errUsage
	}
	o.clips = fs.Args()
	switch {
	case !itemName.MatchString(o.name):
		return o, errors.New("-name must be a lower-case name like \"glowfin\" (letters, digits and '-')")
	case o.out == "":
		return o, errors.New("-out must name the pack's folder")
	case len(o.clips) == 0:
		return o, errors.New("name at least one clip, like sleep=frames/sleep,loop")
	}
	if err := o.checkNumbers(); err != nil {
		return o, err
	}
	var err error
	if o.build.Key.Color, err = parseColor(*key); err != nil {
		return o, fmt.Errorf("-key: %v", err)
	}
	if o.build.At, err = parsePair(*at); err != nil {
		return o, fmt.Errorf("-at: %v", err)
	}
	if o.build.Anchor, err = parsePair(*anchor); err != nil {
		return o, fmt.Errorf("-anchor: %v", err)
	}
	o.build.Dir, o.build.Prefix = "pics/", o.name+"-"
	return o, nil
}

// checkNumbers refuses the numbers of the flags that are no numbers, and
// those the builder would put its own default in the place of.
func (o framesOptions) checkNumbers() error {
	type number struct {
		flag string
		v    float64
	}
	key, b := o.build.Key, o.build
	for _, f := range []number{{"-tolerance", key.Tolerance}, {"-softness", key.Softness}, {"-width", b.Width}, {"-scale", b.Scale}, {"-fps", b.Fps}} {
		if !finite(f.v) {
			return fmt.Errorf("%s: %v is not a number", f.flag, f.v)
		}
	}
	for _, f := range []number{{"-width", b.Width}, {"-scale", b.Scale}, {"-fps", b.Fps}} {
		if f.v <= 0 {
			return fmt.Errorf("%s: %v must be more than 0", f.flag, f.v)
		}
	}
	// One of the two may be 0; with both the builder takes its default key.
	if min(key.Tolerance, key.Softness) < 0 || max(key.Tolerance, key.Softness) > 1 || key.Tolerance == 0 && key.Softness == 0 {
		return fmt.Errorf("-tolerance %v and -softness %v must be from 0 to 1, and not both 0", key.Tolerance, key.Softness)
	}
	if b.MaxCols < 0 {
		return fmt.Errorf("-cols: %d must be 0 (as many as fit) or more", b.MaxCols)
	}
	return nil
}

// write builds the sheets and writes them and the item's entry.
func (o framesOptions) write(stdout io.Writer) error {
	// The file to merge into is read first: a refusal leaves the folder as
	// it was.
	themeFile := filepath.Join(o.out, "theme.json")
	var doc map[string]any
	if o.merge {
		var err error
		if doc, err = readTheme(themeFile); err != nil {
			return err
		}
	}
	clips, err := readClips(o.clips)
	if err != nil {
		return err
	}
	built, err := pics.Build(clips, o.build)
	if err != nil {
		return err
	}
	if err := o.readerRefuses(built.Set); err != nil {
		return err
	}
	if err := writeSheets(o.out, built.Sheets, stdout); err != nil {
		return err
	}
	item := o.item(built.Set)
	frag, err := json.MarshalIndent(map[string]any{o.name: item}, "", "  ")
	if err != nil {
		return err
	}
	fragFile := filepath.Join(o.out, o.name+".item.json")
	if err := os.WriteFile(fragFile, append(frag, '\n'), 0o644); err != nil {
		return err
	}
	fmt.Fprintf(stdout, "wrote %s (the entry for \"items\" of theme.json)\n", fragFile)
	if !o.merge {
		return nil
	}
	if err := mergeInto(themeFile, doc, o.name, item); err != nil {
		return err
	}
	fmt.Fprintf(stdout, "put %q into %s\n", o.name, themeFile)
	return nil
}

// readerRefuses is the first thing the reader of packs would find wrong with
// the entry, so that no entry is written that a pack cannot be loaded with.
func (o framesOptions) readerRefuses(set *pics.Set) error {
	if msg := theme.LabelProblem(o.label); msg != "" {
		return fmt.Errorf("-label: %s", msg)
	}
	var first error
	// The sheets are named by the tool itself, so their names need no check.
	set.Check("pictures", !o.noRoam, func(string) string { return "" }, func(where, msg string) {
		if first == nil {
			first = fmt.Errorf("the pack reader would refuse this item: %s: %s", where, msg)
		}
	})
	return first
}

// readClips reads every clip argument, then the frames of each clip that
// has a folder of its own.
func readClips(specs []string) ([]pics.ClipInput, error) {
	var clips []pics.ClipInput
	var folders []string
	for _, spec := range specs {
		c, folder, err := parseClip(spec)
		if err != nil {
			return nil, err
		}
		clips = append(clips, c)
		folders = append(folders, folder)
	}
	for i := range clips {
		if clips[i].ReverseOf != "" {
			continue
		}
		fr, err := pics.ReadFrames(folders[i])
		if err != nil {
			return nil, fmt.Errorf("clip %s: %v", clips[i].Name, err)
		}
		clips[i].Frames = fr
	}
	return clips, nil
}

func writeSheets(out string, sheets map[string][]byte, stdout io.Writer) error {
	for file, data := range sheets {
		dst := filepath.Join(out, filepath.FromSlash(file))
		if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
			return err
		}
		if err := os.WriteFile(dst, data, 0o644); err != nil {
			return err
		}
		fmt.Fprintf(stdout, "wrote %s (%d KiB)\n", dst, (len(data)+1023)>>10)
	}
	return nil
}

// item is the entry for "items" of theme.json.
func (o framesOptions) item(set *pics.Set) map[string]any {
	part := map[string]any{"layer": "back", "pictures": set}
	item := map[string]any{"kind": "independent", "parts": []any{part}}
	if o.label != "" {
		item["label"] = o.label
	}
	if o.noRoam {
		return item
	}
	part["roams"] = true
	radius := max(set.Size[0], set.Size[1]) / 2
	item["roam"] = map[string]any{
		"center": set.At, "radius": round1(min(60, max(2, radius))),
		"zone": map[string]any{"left": 0.9, "right": 0.9, "above": 0.8, "below": 0},
	}
	return item
}

// finite reports whether v is a number: the float reader also takes NaN
// and Inf, which JSON cannot hold.
func finite(v float64) bool { return !math.IsNaN(v) && !math.IsInf(v, 0) }

func round1(v float64) float64 { return float64(int(v*10+0.5)) / 10 }

// readTheme reads the pack's theme.json as plain JSON and checks that an
// item can be put into it.
func readTheme(file string) (map[string]any, error) {
	data, err := os.ReadFile(file)
	if err != nil {
		return nil, fmt.Errorf("-merge needs %s: %v", file, err)
	}
	var value any
	if err := json.Unmarshal(data, &value); err != nil {
		return nil, fmt.Errorf("%s is not valid JSON: %v", file, err)
	}
	doc, ok := value.(map[string]any)
	if !ok {
		return nil, fmt.Errorf("%s is not a JSON object", file)
	}
	if _, ok := doc["items"].(map[string]any); !ok && doc["items"] != nil {
		return nil, fmt.Errorf("%s: \"items\" is not a JSON object", file)
	}
	return doc, nil
}

// mergeInto puts the item into the theme.json that readTheme read and writes
// it back, so its keys come out sorted.
func mergeInto(file string, doc map[string]any, name string, item map[string]any) error {
	items, ok := doc["items"].(map[string]any)
	if !ok {
		items = map[string]any{}
	}
	// Through JSON, so the set's types become plain values.
	raw, _ := json.Marshal(item)
	var plain any
	_ = json.Unmarshal(raw, &plain)
	items[name] = plain
	doc["items"] = items
	enc, err := json.MarshalIndent(doc, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(file, append(enc, '\n'), 0o644)
}

func parseColor(s string) (color.NRGBA, error) {
	s = strings.TrimPrefix(strings.TrimSpace(s), "#")
	if len(s) == 3 {
		s = string([]byte{s[0], s[0], s[1], s[1], s[2], s[2]})
	}
	if len(s) != 6 {
		return color.NRGBA{}, fmt.Errorf("%q is not a colour like #00ff00", s)
	}
	rgb, err := hex.DecodeString(s)
	if err != nil {
		return color.NRGBA{}, fmt.Errorf("%q is not a colour like #00ff00", s)
	}
	return color.NRGBA{rgb[0], rgb[1], rgb[2], 255}, nil
}

func parsePair(s string) ([]float64, error) {
	parts := strings.Split(s, ",")
	if len(parts) != 2 {
		return nil, fmt.Errorf("%q must be two numbers like 60,70", s)
	}
	var out []float64
	for _, p := range parts {
		v, err := strconv.ParseFloat(strings.TrimSpace(p), 64)
		if err != nil || !finite(v) {
			return nil, fmt.Errorf("%q is not a number", p)
		}
		out = append(out, v)
	}
	return out, nil
}

// The poses the clips the page knows have unless a clip says otherwise.
var defaultPoses = map[string][3]string{ // pose, from, to
	"sleep": {"curled", "", ""},
	"idle":  {"open", "", ""},
	"fly":   {"open", "", ""},
	"wake":  {"", "curled", "open"},
	"land":  {"", "open", "curled"},
}

// parseClip reads one clip argument: the clip and the folder of its frames
// ("" for a clip that plays another one's sheet backwards).
func parseClip(spec string) (c pics.ClipInput, folder string, err error) {
	head, rest, _ := strings.Cut(spec, ",")
	name, src, ok := strings.Cut(head, "=")
	if !ok || name == "" || src == "" {
		return c, "", fmt.Errorf("clip %q must look like sleep=frames/sleep,loop", spec)
	}
	if !clipName.MatchString(name) {
		return c, "", fmt.Errorf("%q is not a clip name; use lower-case letters, digits and '-' (at most 24)", name)
	}
	c.Name = name
	if strings.HasPrefix(src, "@") {
		c.ReverseOf = src[1:]
	} else {
		folder = src
	}
	for _, opt := range strings.Split(rest, ",") {
		if err := clipSetting(&c, opt); err != nil {
			return c, "", err
		}
	}
	defaultPose(&c)
	return c, folder, nil
}

// clipSetting applies one setting of a clip argument, such as fps=8.
func clipSetting(c *pics.ClipInput, opt string) error {
	k, v, _ := strings.Cut(opt, "=")
	switch k {
	case "":
	case "loop":
		c.Loop = true
	case "pose":
		c.Pose = v
	case "from":
		c.From = v
	case "to":
		c.To = v
	case "fps":
		f, err := strconv.ParseFloat(v, 64)
		if err != nil || !finite(f) {
			return fmt.Errorf("clip %s: fps=%q is not a number", c.Name, v)
		}
		c.Fps = &f
	case "exit":
		for _, e := range strings.Split(v, ";") {
			n, err := strconv.Atoi(e)
			if err != nil {
				return fmt.Errorf("clip %s: exit=%q must be frame numbers like 0;3", c.Name, v)
			}
			c.Exit = append(c.Exit, n)
		}
	default:
		return fmt.Errorf("clip %s: %q is not a setting (loop, pose, from, to, fps, exit)", c.Name, k)
	}
	return nil
}

func defaultPose(c *pics.ClipInput) {
	d, known := defaultPoses[c.Name]
	if !known {
		return
	}
	if d[0] != "" {
		c.Loop = true
		if c.Pose == "" {
			c.Pose = d[0]
		}
		return
	}
	if c.From == "" {
		c.From = d[1]
	}
	if c.To == "" {
		c.To = d[2]
	}
}
