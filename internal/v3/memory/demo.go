package memory

import (
	_ "embed"
	"encoding/json"
	"net/http"
	"regexp"
	"sort"
	"strings"
	"time"
	"unicode"
)

// demoNotes are the invented notes of the demo mode (names are made up).
// The graph, the notes and the search are all derived from this one file, so
// the three endpoints cannot disagree. Its dates are moved when it is read
// (see moveDates).
//
//go:embed demo_notes.json
var demoNotes []byte

type demoNote struct {
	ID           string  `json:"id"`
	Title        string  `json:"title"`
	Kind         string  `json:"kind"`
	Scope        string  `json:"scope"`
	Namespace    string  `json:"namespace"`
	Owner        string  `json:"owner"`
	Date         string  `json:"date"`
	Source       string  `json:"source"`
	Quote        *string `json:"quote"`
	Confidence   string  `json:"confidence"`
	Status       string  `json:"status"`
	SupersededBy *string `json:"superseded_by"`
	ReviewDate   *string `json:"review_date"`
	Expires      *string `json:"expires"`
	Task         *string `json:"task"`
	Topic        *string `json:"topic"`
	Body         string  `json:"body"`
}

type edge struct {
	From string `json:"from"`
	To   string `json:"to"`
	Type string `json:"type"`
}

type demoStore struct {
	notes map[string]*demoNote
	order []*demoNote // by date, then id
	edges []edge
	links map[string][]link
}

type link struct {
	To   string `json:"to"`
	Type string `json:"type"`
}

var taskRe = regexp.MustCompile(`^T-[0-9]+$`)
var idInText = regexp.MustCompile(`[0-9]{8}-[a-z0-9-]+-[0-9a-f]{4}`)

var (
	isoDate = regexp.MustCompile(`\b[0-9]{4}-[0-9]{2}-[0-9]{2}\b`)
	idDate  = regexp.MustCompile(`\b[0-9]{8}-`) // the day an id begins with
)

// moveDates moves every date of the notes by the same number of days, so that
// the newest note is of the day of now and the demo does not grow old: the
// order of the dates and the days between them stay. A note's own date, its
// review and expiry dates, the date its id begins with (also where another
// note names the id) and every full date in its text move. A month or a day
// told without a year is part of the story and stays.
func moveDates(list []*demoNote, now time.Time) {
	newest := ""
	for _, n := range list {
		newest = max(newest, n.Date)
	}
	last, err := time.Parse(time.DateOnly, newest)
	if err != nil {
		panic("demo_notes.json: " + err.Error())
	}
	y, m, day := now.Date()
	by := int(time.Date(y, m, day, 0, 0, 0, 0, time.UTC).Sub(last) / (24 * time.Hour))
	move := func(layout, s string) string {
		t, err := time.Parse(layout, s)
		if err != nil {
			return s
		}
		return t.AddDate(0, 0, by).Format(layout)
	}
	// Ids first: a month named by a title ("2026-08") is not a full date.
	text := func(s string) string {
		s = idDate.ReplaceAllStringFunc(s, func(id string) string { return move("20060102-", id) })
		return isoDate.ReplaceAllStringFunc(s, func(d string) string { return move(time.DateOnly, d) })
	}
	for _, n := range list {
		for _, p := range []*string{&n.ID, &n.Date, &n.Body, n.SupersededBy, n.ReviewDate, n.Expires, n.Quote} {
			if p != nil {
				*p = text(*p)
			}
		}
	}
}

func newDemoStore(now time.Time) *demoStore {
	var list []*demoNote
	if err := json.Unmarshal(demoNotes, &list); err != nil {
		panic("demo_notes.json: " + err.Error())
	}
	moveDates(list, now)
	d := &demoStore{notes: map[string]*demoNote{}, links: map[string][]link{}}
	for _, n := range list {
		d.notes[n.ID] = n
	}
	sort.SliceStable(list, func(i, j int) bool {
		if list[i].Date != list[j].Date {
			return list[i].Date < list[j].Date
		}
		return list[i].ID < list[j].ID
	})
	d.order = list
	d.edges = d.deriveEdges()
	for _, e := range d.edges {
		d.links[e.From] = append(d.links[e.From], link{e.To, e.Type})
		d.links[e.To] = append(d.links[e.To], link{e.From, e.Type})
	}
	return d
}

// taskOf is the task a note belongs to: its own field, else its source when
// that names a task.
func taskOf(n *demoNote) string {
	if n.Task != nil && *n.Task != "" {
		return *n.Task
	}
	if taskRe.MatchString(n.Source) {
		return n.Source
	}
	return ""
}

func (d *demoStore) deriveEdges() []edge {
	var out []edge
	seen := map[[2]string]bool{}
	add := func(from, to, typ string) {
		if from == to {
			return
		}
		a, b := from, to
		if a > b {
			a, b = b, a
		}
		k := [2]string{a + "|" + typ, b}
		if seen[k] {
			return
		}
		seen[k] = true
		out = append(out, edge{from, to, typ})
	}
	byTask := map[string][]*demoNote{}
	byTopic := map[string][]*demoNote{}
	for _, n := range d.order {
		if n.SupersededBy != nil {
			add(*n.SupersededBy, n.ID, "supersedes")
		}
		for _, m := range idInText.FindAllString(n.Body, -1) {
			if _, ok := d.notes[m]; ok {
				add(n.ID, m, "mentions")
			}
		}
		if t := taskOf(n); t != "" {
			byTask[t] = append(byTask[t], n)
		}
		if n.Topic != nil && *n.Topic != "" {
			byTopic[*n.Topic] = append(byTopic[*n.Topic], n)
		}
	}
	chain := func(groups map[string][]*demoNote, typ string) {
		keys := make([]string, 0, len(groups))
		for k := range groups {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		for _, k := range keys {
			g := groups[k]
			for i := 1; i < len(g); i++ {
				add(g[i-1].ID, g[i].ID, typ)
			}
		}
	}
	chain(byTask, "same_task")
	chain(byTopic, "same_topic")
	return out
}

var excerptStrip = regexp.MustCompile("(?s)```.*?```|[*_`#>|]+|\\[|\\]")

// Excerpt is the first 200 characters of a body without Markdown marks.
func Excerpt(body string) string {
	s := excerptStrip.ReplaceAllString(body, " ")
	s = strings.Join(strings.Fields(s), " ")
	r := []rune(s)
	if len(r) > 200 {
		return strings.TrimSpace(string(r[:199])) + "…"
	}
	return s
}

func str(p *string) any {
	if p == nil || *p == "" {
		return nil
	}
	return *p
}

func (d *demoStore) graphJSON(now time.Time) ([]byte, error) {
	counts := map[string]int{}
	var nodes []map[string]any
	for _, n := range d.order {
		counts[n.Namespace]++
		var task any
		if t := taskOf(n); t != "" {
			task = t
		}
		nodes = append(nodes, map[string]any{
			"id": n.ID, "title": n.Title, "kind": n.Kind, "namespace": n.Namespace, "scope": n.Scope,
			"owner": n.Owner, "date": n.Date, "confidence": shownConfidence(n.Confidence, n.Source), "status": n.Status,
			"excerpt": Excerpt(n.Body), "task": task, "topic": str(n.Topic),
		})
	}
	names := make([]string, 0, len(counts))
	for k := range counts {
		names = append(names, k)
	}
	sort.Strings(names)
	var nss []map[string]any
	for _, k := range names {
		nss = append(nss, map[string]any{"name": k, "count": counts[k]})
	}
	return json.Marshal(map[string]any{
		"schema": 1, "generated_at": now.UTC().Format("2006-01-02T15:04:05Z"), "origin": SourceDemo,
		"namespaces": nss, "nodes": nodes, "edges": d.edges,
	})
}

func (d *demoStore) noteJSON(id string) ([]byte, error) {
	n, ok := d.notes[id]
	if !ok {
		return nil, &apiError{Status: http.StatusNotFound, Msg: "there is no such note"}
	}
	links := d.links[id]
	if links == nil {
		links = []link{}
	}
	return json.Marshal(map[string]any{
		"id": n.ID, "title": n.Title, "kind": n.Kind, "scope": n.Scope, "namespace": n.Namespace, "owner": n.Owner,
		"date": n.Date, "source": n.Source, "quote": n.Quote, "confidence": shownConfidence(n.Confidence, n.Source), "status": n.Status,
		"superseded_by": n.SupersededBy, "review_date": n.ReviewDate, "expires": n.Expires, "body": n.Body,
		"task": str2(taskOf(n)), "topic": str(n.Topic), "links": links, "origin": SourceDemo,
	})
}

func str2(s string) any {
	if s == "" {
		return nil
	}
	return s
}

// related lists, per word, the words a meaning-based search would also look
// for. It stands in for the embedding model in the demo only.
var related = map[string][]string{
	"money": {"budget", "spend", "cost", "tokens", "ledger"}, "cost": {"budget", "spend", "tokens"}, "expensive": {"budget", "spend", "tokens"},
	"crash": {"died", "death", "timeout", "failed", "lock"}, "dying": {"died", "death", "timeouts", "retry"}, "died": {"death", "timeout", "retry"},
	"slow": {"performance", "faster", "timeouts", "minutes"}, "fast": {"faster", "performance"}, "safe": {"security", "injection", "argument"},
	"checking": {"review", "reviewer", "checks", "test"}, "quality": {"review", "checks", "verified"}, "ship": {"release", "package", "tag"},
	"rules": {"policy", "decision", "must"}, "mistake": {"lesson", "postmortem", "failure"}, "owner": {"quote", "words", "verbatim"},
}

func words(s string) []string {
	return strings.FieldsFunc(strings.ToLower(s), func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsDigit(r) })
}

// hit is a note a demo search found.
type hit struct {
	n     *demoNote
	score float64
	at    int // the first word's place in the body, -1 for none
}

func (d *demoStore) searchJSON(q string, semantic bool) ([]byte, error) {
	want := words(q)
	if len(want) == 0 {
		return json.Marshal(map[string]any{"query": q, "mode": modeName(semantic), "results": []any{}, "origin": SourceDemo})
	}
	hits := d.hits(want, semantic)
	results := make([]map[string]any, 0, len(hits))
	for _, h := range hits {
		results = append(results, map[string]any{
			"id": h.n.ID, "title": h.n.Title, "kind": h.n.Kind, "namespace": h.n.Namespace, "date": h.n.Date,
			"score": float64(int(h.score*100)) / 100, "excerpt": snippet(h.n.Body, h.at),
		})
	}
	return json.Marshal(map[string]any{"query": q, "mode": modeName(semantic), "results": results, "origin": SourceDemo})
}

// weights gives each word searched for its weight: 1 for the words asked for
// and, by meaning, half for those related to them.
func weights(want []string, semantic bool) map[string]float64 {
	expanded := map[string]float64{}
	for _, w := range want {
		expanded[w] = 1
		if semantic {
			for _, r := range related[w] {
				if _, ok := expanded[r]; !ok {
					expanded[r] = 0.5
				}
			}
		}
	}
	return expanded
}

// hits are the best notes for the words, at most SearchLimit. A search by words
// takes the notes that hold all of them; one by meaning also those that hold a
// related word.
func (d *demoStore) hits(want []string, semantic bool) []hit {
	expanded := weights(want, semantic)
	var hits []hit
	for _, n := range d.order {
		title, body := strings.ToLower(n.Title), strings.ToLower(n.Body)
		all := holdsAll(title+" "+body+" "+strings.ToLower(n.Namespace+" "+n.Owner+" "+n.ID), want)
		if !semantic && !all {
			continue
		}
		h := scored(n, title, body, expanded)
		if h.score == 0 {
			if !all {
				continue
			}
			h.score = 0.1
		}
		hits = append(hits, h)
	}
	sort.SliceStable(hits, func(i, j int) bool { return hits[i].score > hits[j].score })
	return hits[:min(len(hits), SearchLimit)]
}

func holdsAll(hay string, want []string) bool {
	for _, w := range want {
		if !strings.Contains(hay, w) {
			return false
		}
	}
	return true
}

// scored counts the words in a note's title, which count three times, and body,
// both given in lower case.
func scored(n *demoNote, title, body string, expanded map[string]float64) hit {
	h := hit{n: n, at: -1}
	for w, wt := range expanded {
		c := strings.Count(body, w)
		t := strings.Count(title, w)
		if c+t == 0 {
			continue
		}
		h.score += wt * (float64(t)*3 + float64(c))
		if i := strings.Index(body, w); i >= 0 && (h.at < 0 || i < h.at) {
			h.at = i
		}
	}
	return h
}

func modeName(semantic bool) string {
	if semantic {
		return "semantic"
	}
	return "fts"
}

func snippet(body string, at int) string {
	flat := Excerpt(body)
	if at <= 80 {
		return flat
	}
	r := []rune(strings.Join(strings.Fields(body), " "))
	if at > len(r) {
		return flat
	}
	start := at - 60
	if start < 0 {
		start = 0
	}
	end := start + 200
	if end > len(r) {
		end = len(r)
	}
	return "…" + strings.TrimSpace(string(r[start:end]))
}
