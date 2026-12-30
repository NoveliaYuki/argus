package config

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"reflect"
	"sort"
	"strings"
)

// MaxFileSize bounds the configuration file.
const MaxFileSize = 1 << 20

// Problem is one thing wrong with a configuration file, in plain words.
type Problem struct {
	// Where points at the setting, for example `bots[2] ("Lumen").parent`.
	// Empty for problems with the whole file.
	Where   string
	Message string
}

// String words the problem, with the setting it is about.
func (p Problem) String() string {
	if p.Where == "" {
		return p.Message
	}
	return p.Where + ": " + p.Message
}

// Problems is a list of problems; it is the error type returned by Parse and
// Load when a file is not valid.
type Problems []Problem

// Error words every problem, one to a line.
func (ps Problems) Error() string {
	lines := make([]string, len(ps))
	for i, p := range ps {
		lines[i] = p.String()
	}
	return strings.Join(lines, "\n")
}

// Load reads and validates a configuration file.
func Load(path string) (*Config, error) {
	data, err := readFile(path)
	if err != nil {
		return nil, err
	}
	return Parse(data)
}

func readFile(path string) ([]byte, error) {
	f, err := os.Open(path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil, Problems{{Message: fmt.Sprintf("there is no configuration file at %s", path)}}
		}
		return nil, Problems{{Message: fmt.Sprintf("cannot open the configuration file: %v", err)}}
	}
	defer func() { _ = f.Close() }() // only read
	st, err := f.Stat()
	if err != nil {
		return nil, Problems{{Message: fmt.Sprintf("cannot read the configuration file: %v", err)}}
	}
	if st.IsDir() {
		return nil, Problems{{Message: fmt.Sprintf("%s is a folder, not a configuration file", path)}}
	}
	data, err := io.ReadAll(io.LimitReader(f, MaxFileSize+1))
	if err != nil {
		return nil, Problems{{Message: fmt.Sprintf("cannot read the configuration file: %v", err)}}
	}
	if len(data) > MaxFileSize {
		return nil, Problems{{Message: "the configuration file is larger than 1 MiB; that is far more than any setup needs"}}
	}
	return data, nil
}

// Parse decodes and validates configuration JSON. On failure the error is
// Problems listing everything that is wrong.
func Parse(data []byte) (*Config, error) {
	data = bytes.TrimPrefix(data, []byte("\xef\xbb\xbf")) // tolerate a UTF-8 byte order mark
	if len(bytes.TrimSpace(data)) == 0 {
		return nil, Problems{{Message: "the file is empty; it needs at least {\"version\": 1, \"bots\": [...]}"}}
	}
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.UseNumber()
	var raw any
	if err := dec.Decode(&raw); err != nil {
		return nil, Problems{{Message: syntaxMessage(data, err)}}
	}
	if _, err := dec.Token(); err != io.EOF {
		off := dec.InputOffset()
		line, col := position(data, off)
		return nil, Problems{{Message: fmt.Sprintf("line %d, column %d: there is more text after the end of the settings; the file must hold exactly one JSON object", line, col)}}
	}
	var ps Problems
	checkShape(raw, reflect.TypeOf(Config{}), "", &ps)
	if len(ps) > 0 {
		return nil, ps
	}
	var c Config
	if err := json.Unmarshal(data, &c); err != nil {
		// checkShape should have caught everything; keep a plain fallback.
		return nil, Problems{{Message: "the settings could not be read: " + strings.TrimPrefix(err.Error(), "json: ")}}
	}
	if ps := Validate(&c, raw); len(ps) > 0 {
		return nil, ps
	}
	c.AuthorAliases = c.NormalizedAuthorAliases()
	c.AuthorMarks = c.NormalizedAuthorMarks()
	return &c, nil
}

func syntaxMessage(data []byte, err error) string {
	var se *json.SyntaxError
	if errors.As(err, &se) {
		line, col := position(data, se.Offset)
		return fmt.Sprintf("line %d, column %d: this is not valid JSON (%s); check for a missing comma, quote or bracket", line, col, strings.TrimPrefix(se.Error(), "json: "))
	}
	if errors.Is(err, io.ErrUnexpectedEOF) {
		return "the file ends too early; a closing } or ] is probably missing"
	}
	return "this is not valid JSON: " + err.Error()
}

func position(data []byte, off int64) (line, col int) {
	if off > int64(len(data)) {
		off = int64(len(data))
	}
	line, col = 1, 1
	for _, b := range data[:off] {
		if b == '\n' {
			line++
			col = 1
		} else {
			col++
		}
	}
	return line, col
}

// checkShape walks the decoded JSON against the Go type and reports unknown
// settings and wrong value types with their path.
func checkShape(v any, t reflect.Type, path string, ps *Problems) {
	if t.Kind() == reflect.Pointer {
		t = t.Elem()
	}
	if v == nil {
		ps.add(path, fmt.Sprintf("is null; give %s or leave the setting out", kindWords(t)))
		return
	}
	switch t.Kind() {
	case reflect.Struct:
		checkSection(v, t, path, ps)
	case reflect.Slice:
		checkList(v, t.Elem(), path, ps)
	case reflect.Map:
		checkTable(v, t.Elem(), path, ps)
	case reflect.String:
		if _, ok := v.(string); !ok {
			ps.add(path, fmt.Sprintf("should be text in quotes, not %s", jsonKind(v)))
		}
	case reflect.Bool:
		if _, ok := v.(bool); !ok {
			ps.add(path, fmt.Sprintf("should be true or false, not %s", jsonKind(v)))
		}
	case reflect.Int, reflect.Int64:
		checkNumber(v, "a whole number", path, ps, func(n json.Number) error {
			_, err := n.Int64()
			return err
		})
	case reflect.Float64:
		checkNumber(v, "a number", path, ps, func(n json.Number) error {
			_, err := n.Float64()
			return err
		})
	}
}

// checkSection checks an object with settings of fixed names.
func checkSection(v any, t reflect.Type, path string, ps *Problems) {
	obj, ok := v.(map[string]any)
	if !ok {
		ps.add(path, fmt.Sprintf("should be an object {...}, not %s", jsonKind(v)))
		return
	}
	fields := jsonFields(t)
	for _, k := range sortedKeys(obj) {
		f, ok := fields[k]
		if ok {
			checkShape(obj[k], f.Type, join(path, k), ps)
			continue
		}
		msg := fmt.Sprintf("unknown setting %q", k)
		if s := suggest(k, fields); s != "" {
			msg += fmt.Sprintf(" (did you mean %q?)", s)
		}
		ps.add(path, msg)
	}
}

func checkList(v any, elem reflect.Type, path string, ps *Problems) {
	arr, ok := v.([]any)
	if !ok {
		ps.add(path, fmt.Sprintf("should be a list [...], not %s", jsonKind(v)))
		return
	}
	for i, e := range arr {
		checkShape(e, elem, fmt.Sprintf("%s[%d]", path, i), ps)
	}
}

// checkTable checks an object whose keys the file chooses.
func checkTable(v any, elem reflect.Type, path string, ps *Problems) {
	obj, ok := v.(map[string]any)
	if !ok {
		ps.add(path, fmt.Sprintf("should be an object {...}, not %s", jsonKind(v)))
		return
	}
	for _, k := range sortedKeys(obj) {
		checkShape(obj[k], elem, join(path, k), ps)
	}
}

// checkNumber checks a number of the kind named by want; parse says whether
// it fits.
func checkNumber(v any, want, path string, ps *Problems, parse func(json.Number) error) {
	n, ok := v.(json.Number)
	if !ok {
		ps.add(path, fmt.Sprintf("should be %s, not %s", want, jsonKind(v)))
		return
	}
	if parse(n) != nil {
		ps.add(path, fmt.Sprintf("should be %s, not %s", want, n))
	}
}

func (ps *Problems) add(where, msg string) {
	*ps = append(*ps, Problem{Where: where, Message: msg})
}

func join(path, key string) string {
	if path == "" {
		return key
	}
	return path + "." + key
}

func sortedKeys(m map[string]any) []string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}

type fieldInfo struct{ Type reflect.Type }

func jsonFields(t reflect.Type) map[string]fieldInfo {
	out := map[string]fieldInfo{}
	for i := 0; i < t.NumField(); i++ {
		f := t.Field(i)
		name, _, _ := strings.Cut(f.Tag.Get("json"), ",")
		if name == "-" || !f.IsExported() {
			continue
		}
		if name == "" {
			name = f.Name
		}
		out[name] = fieldInfo{Type: f.Type}
	}
	return out
}

func jsonKind(v any) string {
	switch x := v.(type) {
	case nil:
		return "null"
	case bool:
		return fmt.Sprintf("%v", x)
	case json.Number:
		return "the number " + x.String()
	case string:
		return fmt.Sprintf("the text %q", x)
	case []any:
		return "a list"
	case map[string]any:
		return "an object"
	}
	return "something else"
}

func kindWords(t reflect.Type) string {
	switch t.Kind() {
	case reflect.Struct, reflect.Map:
		return "an object"
	case reflect.Slice:
		return "a list"
	case reflect.String:
		return "text"
	case reflect.Bool:
		return "true or false"
	default:
		return "a number"
	}
}

// suggest finds a known setting close to an unknown one.
func suggest(k string, fields map[string]fieldInfo) string {
	best, bestD := "", 3
	names := make([]string, 0, len(fields))
	for n := range fields {
		names = append(names, n)
	}
	sort.Strings(names)
	for _, n := range names {
		if strings.EqualFold(n, k) {
			return n
		}
		if d := editDistance(strings.ToLower(k), strings.ToLower(n)); d < bestD {
			best, bestD = n, d
		}
	}
	return best
}

func editDistance(a, b string) int {
	ra, rb := []rune(a), []rune(b)
	prev := make([]int, len(rb)+1)
	cur := make([]int, len(rb)+1)
	for j := range prev {
		prev[j] = j
	}
	for i := 1; i <= len(ra); i++ {
		cur[0] = i
		for j := 1; j <= len(rb); j++ {
			cost := 1
			if ra[i-1] == rb[j-1] {
				cost = 0
			}
			cur[j] = min(prev[j]+1, cur[j-1]+1, prev[j-1]+cost)
		}
		prev, cur = cur, prev
	}
	return prev[len(rb)]
}
