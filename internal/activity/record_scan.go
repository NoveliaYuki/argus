package activity

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"time"

	"agentmonitor/internal/model"
	"agentmonitor/internal/redact"
)

// Reading the record's file: line by line, each checked, nothing trusted.

// checkLine says what is wrong with a line, or nil.
func checkLine(l recordLine) error {
	switch {
	case !recordIDRe.MatchString(l.ID):
		return errors.New("an id that is not one")
	case l.Time.IsZero():
		return errors.New("no time")
	case !recordKindRe.MatchString(l.Kind):
		return errors.New("an unknown kind")
	case !recordBotRe.MatchString(l.Bot):
		return errors.New("a bot id that is not one")
	case l.Text == "":
		return errors.New("no sentence")
	case len(l.To) > recordMaxTo:
		return errors.New("too many bots")
	}
	for _, b := range l.To {
		if !recordBotRe.MatchString(b) {
			return errors.New("a bot id that is not one")
		}
	}
	for _, t := range l.Teams {
		if !recordTeamRe.MatchString(t) {
			return errors.New("a team key that is not one")
		}
	}
	return nil
}

// recordInfo tells what reading a record found besides its lines.
type recordInfo struct {
	torn          bool   // the last line had no line break (dropped)
	missingHeader bool   // an empty file
	newer         bool   // written by a newer version of the format
	problem       string // why the file cannot be read ("" when it can)
}

// index reads the record at path line by line and returns its index: the
// newest version of every line, the days that hold lines, its size and
// the time it started.
func (r *Record) index(path string) (recordIndex, recordInfo, error) {
	ix := r.emptyIndex()
	info, err := scanRecord(path, func(h recordHeader) { ix.started = h.Started }, func(l model.Event, raw int) {
		ix.note(l.ID, keyInfo{t: l.Time.UnixNano(), h: lineHash(l), n: int64(raw)})
	}, &ix.size)
	return ix, info, err
}

// tail returns the newest lines of the record (the newest version of
// each, within the retention): what the log keeps, the newest 300 and the
// newest 30 of every team, oldest first. It reads the file line by line.
func (r *Record) tail(path string, now time.Time) []model.Event {
	r.mu.Lock()
	keys := r.ix.keys
	r.mu.Unlock()
	h := NewHistory(DefaultKeep, DefaultKeepPerTeam)
	// What could be read is what is shown: opening the record said what is
	// wrong with the rest.
	_ = scanLines(path, func(l model.Event, _ int) {
		cur, ok := keys[l.ID]
		if !ok || !cur.same(keyInfo{t: l.Time.UnixNano(), h: lineHash(l)}) || r.tooOld(l.Time, now, 0) {
			return
		}
		h.addUnique(l)
	})
	list := h.List()
	for i, j := 0, len(list)-1; i < j; i, j = i+1, j-1 {
		list[i], list[j] = list[j], list[i]
	}
	return list
}

// scanLines calls fn for every good line of the record at path, in file
// order, with its size in bytes.
func scanLines(path string, fn func(l model.Event, raw int)) error {
	_, err := scanRecord(path, nil, fn, nil)
	return err
}

type scanner struct {
	info     recordInfo
	n        int // lines read
	onHeader func(recordHeader)
	fn       func(l model.Event, raw int)
}

// problem keeps the first thing found wrong.
func (s *scanner) problem(why string) {
	if s.info.problem == "" {
		s.info.problem = why
	}
}

// scanRecord reads a record line by line: the header (to onHeader), every
// good line (to fn, with its size), and what else it found. A missing
// file is fs.ErrNotExist. size, when given, gets the file's size in
// bytes as read.
func scanRecord(path string, onHeader func(recordHeader), fn func(l model.Event, raw int), size *int64) (recordInfo, error) {
	s := scanner{onHeader: onHeader, fn: fn}
	f, err := os.Open(path)
	if err != nil {
		s.info.missingHeader = errors.Is(err, fs.ErrNotExist)
		return s.info, err
	}
	defer func() { _ = f.Close() }() // only read
	br := bufio.NewReaderSize(f, 64<<10)
	for {
		raw, err := readLine(br)
		if size != nil && (len(raw) > 0 || err == nil) {
			*size += int64(len(raw))
		}
		switch {
		case errors.Is(err, io.EOF):
			s.info.torn = len(raw) > 0 // a last line a crash cut short
			s.info.missingHeader = s.n == 0
			return s.info, nil
		case errors.Is(err, errLongLine):
			s.n++
			s.problem(fmt.Sprintf("line %d is too long", s.n))
		case err != nil:
			return s.info, err
		case !s.line(raw):
			return s.info, nil
		}
	}
}

// line takes one whole line. It returns false when the file is of a newer
// version and is not to be read further.
func (s *scanner) line(raw []byte) bool {
	s.n++
	body := bytes.TrimSpace(raw)
	if s.n == 1 {
		var h recordHeader
		if json.Unmarshal(body, &h) == nil && h.Format == RecordFormat && h.Version > RecordVersion {
			s.info.newer = true
			return false
		}
		if h.Format == RecordFormat && h.Version == RecordVersion {
			if s.onHeader != nil {
				s.onHeader(h)
			}
			return true
		}
		// Not the header: the file is not a record as written, but this
		// line may still be one of its lines.
		s.info.problem = "its first line is not the header"
	}
	if len(body) > 0 {
		s.event(body, len(raw))
	}
	return true
}

// event takes a line that should hold an event: refused unless it is one.
func (s *scanner) event(body []byte, size int) {
	var l recordLine
	dec := json.NewDecoder(bytes.NewReader(body))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&l); err != nil {
		s.problem(fmt.Sprintf("line %d is not a history line", s.n))
		return
	}
	if err := checkLine(l); err != nil {
		s.problem(fmt.Sprintf("line %d has %s", s.n, err))
		return
	}
	if s.fn != nil {
		s.fn(model.Event{
			ID: l.ID, Time: l.Time.UTC(), Kind: l.Kind, Bot: l.Bot, To: l.To, Teams: l.Teams, Mail: l.Mail,
			Text: redact.Line(l.Text, recordMaxText), Subject: redact.Line(l.Subject, recordMaxSubject),
		}, size)
	}
}

var errLongLine = errors.New("line too long")

// readLine returns one line with its line break; at the end of the file
// the rest without one and io.EOF. A line longer than recordMaxLine is
// skipped and reported as errLongLine.
func readLine(br *bufio.Reader) ([]byte, error) {
	var out []byte
	for {
		chunk, err := br.ReadSlice('\n')
		if len(out)+len(chunk) > recordMaxLine {
			for errors.Is(err, bufio.ErrBufferFull) {
				_, err = br.ReadSlice('\n')
			}
			if errors.Is(err, io.EOF) {
				return []byte{0}, io.EOF // a torn, overlong tail
			}
			return nil, errLongLine
		}
		out = append(out, chunk...)
		if errors.Is(err, bufio.ErrBufferFull) {
			continue
		}
		return out, err
	}
}
