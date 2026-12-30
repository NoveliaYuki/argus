package theme

import (
	"encoding/json"
	"fmt"
	"math"
	"reflect"
	"sort"
	"strings"
)

// checkShape walks the decoded theme file against the Go type and reports
// unknown fields, missing required fields (tag req:"1") and values of the
// wrong kind, each with its place ("items.lantern.parts[0].layer").
func checkShape(v any, t reflect.Type, path string, add func(where, msg string)) {
	if t.Kind() == reflect.Pointer {
		t = t.Elem()
	}
	if v == nil {
		add(path, fmt.Sprintf("is null; give %s or leave the field out", kindWords(t)))
		return
	}
	switch t.Kind() {
	case reflect.Struct:
		checkObject(v, t, path, add)
	case reflect.Slice:
		arr, ok := v.([]any)
		if !ok {
			add(path, fmt.Sprintf("should be a list [...], not %s", jsonKind(v)))
			return
		}
		for i, e := range arr {
			checkShape(e, t.Elem(), fmt.Sprintf("%s[%d]", path, i), add)
		}
	case reflect.Map:
		obj, ok := v.(map[string]any)
		if !ok {
			add(path, fmt.Sprintf("should be an object {...}, not %s", jsonKind(v)))
			return
		}
		for _, k := range sortedKeys(obj) {
			checkShape(obj[k], t.Elem(), join(path, k), add)
		}
	default:
		if msg := scalarFault(v, t.Kind()); msg != "" {
			add(path, msg)
		}
	}
}

// checkObject checks an object against a struct: its fields by their JSON
// names, and that the required ones are there.
func checkObject(v any, t reflect.Type, path string, add func(where, msg string)) {
	obj, ok := v.(map[string]any)
	if !ok {
		add(path, fmt.Sprintf("should be an object {...}, not %s", jsonKind(v)))
		return
	}
	fields := map[string]reflect.StructField{}
	var names []string
	for i := 0; i < t.NumField(); i++ {
		f := t.Field(i)
		name, _, _ := strings.Cut(f.Tag.Get("json"), ",")
		fields[name] = f
		names = append(names, name)
	}
	for _, k := range sortedKeys(obj) {
		f, ok := fields[k]
		if !ok {
			msg := fmt.Sprintf("unknown field %q", k)
			if s := suggest(k, names); s != "" {
				msg += fmt.Sprintf(" (did you mean %q?)", s)
			}
			add(path, msg)
			continue
		}
		checkShape(obj[k], f.Type, join(path, k), add)
	}
	for _, name := range names {
		if fields[name].Tag.Get("req") == "1" {
			if _, ok := obj[name]; !ok {
				add(join(path, name), "is missing")
			}
		}
	}
}

// scalarFault says why v is not a value of a text, truth or number field;
// "" when it is.
func scalarFault(v any, kind reflect.Kind) string {
	switch kind {
	case reflect.String:
		if _, ok := v.(string); !ok {
			return fmt.Sprintf("should be text in quotes, not %s", jsonKind(v))
		}
	case reflect.Bool:
		if _, ok := v.(bool); !ok {
			return fmt.Sprintf("should be true or false, not %s", jsonKind(v))
		}
	case reflect.Int:
		n, ok := v.(json.Number)
		if !ok {
			return fmt.Sprintf("should be a whole number, not %s", jsonKind(v))
		}
		if i, err := n.Int64(); err != nil || i < -1e6 || i > 1e6 {
			return fmt.Sprintf("should be a small whole number, not %s", n)
		}
	case reflect.Float64:
		n, ok := v.(json.Number)
		if !ok {
			return fmt.Sprintf("should be a number, not %s", jsonKind(v))
		}
		if f, err := n.Float64(); err != nil || math.IsInf(f, 0) || math.IsNaN(f) {
			return fmt.Sprintf("should be a number, not %s", n)
		}
	}
	return ""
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

// suggest finds a known field close to an unknown one.
func suggest(k string, names []string) string {
	best, bestD := "", 3
	sorted := append([]string(nil), names...)
	sort.Strings(sorted)
	for _, n := range sorted {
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
