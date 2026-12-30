package containers

import (
	"bufio"
	"bytes"
	"encoding/binary"
	"errors"
	"io"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"agentmonitor/internal/redact"
)

// LogLine is one redacted log line as the page gets it.
type LogLine struct {
	Time   string `json:"t,omitempty"` // RFC 3339 in UTC, when the runtime gave one
	Stream string `json:"s"`           // "stdout" or "stderr"
	Text   string `json:"text"`
}

const (
	maxRawLine   = 8 << 10 // bytes kept of one line before the rest is dropped
	maxShownLine = 1000    // runes shown of one line
)

// splitter collects bytes of one output stream into lines.
type splitter struct {
	stream   string
	buf      []byte
	dropping bool // the current line is too long: skip to its end
	emit     func(LogLine)
}

func (s *splitter) write(p []byte) {
	for len(p) > 0 {
		i := bytes.IndexByte(p, '\n')
		chunk := p
		if i >= 0 {
			chunk = p[:i]
		}
		if !s.dropping {
			room := maxRawLine - len(s.buf)
			if len(chunk) > room {
				s.buf = append(s.buf, chunk[:room]...)
				s.dropping = true
			} else {
				s.buf = append(s.buf, chunk...)
			}
		}
		if i < 0 {
			return
		}
		s.flush(true)
		p = p[i+1:]
	}
}

// flush emits the collected line. complete is false at the end of the
// stream for a last line without a newline.
func (s *splitter) flush(complete bool) {
	if !complete && len(s.buf) == 0 {
		return
	}
	cut := s.dropping
	line := s.buf
	s.buf = s.buf[:0]
	s.dropping = false
	s.emit(makeLine(s.stream, line, cut))
}

var ansiRe = regexp.MustCompile(`\x1b(\[[0-9;?]*[ -/]*[@-~]|\][^\x07\x1b]*(\x07|\x1b\\)?|[@-Z\\-_])`)

// makeLine parses the timestamp the runtime puts first, cleans the text
// (terminal escapes, carriage-return redraws, control characters), redacts
// it and cuts it to a readable length. Redaction runs on the whole line
// before any cut.
func makeLine(stream string, raw []byte, cut bool) LogLine {
	text := string(raw)
	if !utf8.ValidString(text) {
		text = strings.ToValidUTF8(text, "�")
	}
	l := LogLine{Stream: stream}
	if sp := strings.IndexByte(text, ' '); sp > 0 && sp <= 40 {
		if t, err := time.Parse(time.RFC3339Nano, text[:sp]); err == nil {
			l.Time = t.UTC().Format(time.RFC3339Nano)
			text = text[sp+1:]
		}
	}
	text = strings.TrimRight(text, "\r")
	if i := strings.LastIndexByte(text, '\r'); i >= 0 {
		text = text[i+1:] // a progress line redrawn in place: keep what shows last
	}
	text = ansiRe.ReplaceAllString(text, "")
	text = strings.Map(func(r rune) rune {
		switch {
		case r == '\t':
			return r
		case r < 0x20 || r == 0x7f || (r >= 0x80 && r < 0xa0):
			return -1
		}
		return r
	}, text)
	text = redact.String(text)
	if utf8.RuneCountInString(text) > maxShownLine {
		runes := []rune(text)
		t := string(runes[:maxShownLine-1])
		if i := strings.LastIndex(t, "[redacted"); i >= 0 && !strings.HasPrefix(t[i:], redact.Mask) {
			t = t[:i]
		}
		text, cut = t, true
	}
	if cut {
		text = strings.TrimRight(text, " ") + "…"
	}
	l.Text = text
	return l
}

// readLogs reads a log stream until it ends and emits every line. The
// runtime sends either raw bytes (containers with a terminal) or frames
// with an 8-byte header: stream (1 stdout, 2 stderr), three zero bytes and
// the big-endian payload length. Which one it is shows in the first bytes.
func readLogs(r io.Reader, emit func(LogLine)) error {
	br := bufio.NewReaderSize(r, 32<<10)
	out := &splitter{stream: "stdout", emit: emit}
	errs := &splitter{stream: "stderr", emit: emit}
	defer func() {
		out.flush(false)
		errs.flush(false)
	}()
	head, err := br.Peek(8)
	if err != nil {
		if errors.Is(err, io.EOF) || errors.Is(err, bufio.ErrBufferFull) {
			rest, _ := io.ReadAll(br)
			out.write(rest)
			return nil
		}
		return err
	}
	if !isFrameHeader(head) {
		buf := make([]byte, 16<<10)
		for {
			n, err := br.Read(buf)
			out.write(buf[:n])
			if err != nil {
				return ignoreEOF(err)
			}
		}
	}
	var hdr [8]byte
	buf := make([]byte, 16<<10)
	for {
		if _, err := io.ReadFull(br, hdr[:]); err != nil {
			return ignoreEOF(err)
		}
		if !isFrameHeader(hdr[:]) {
			return errors.New("the log stream is garbled")
		}
		dst := out
		if hdr[0] == 2 {
			dst = errs
		}
		size := int64(binary.BigEndian.Uint32(hdr[4:]))
		for size > 0 {
			want := int64(len(buf))
			if size < want {
				want = size
			}
			n, err := io.ReadFull(br, buf[:want])
			dst.write(buf[:n])
			size -= int64(n)
			if err != nil {
				return ignoreEOF(err)
			}
		}
	}
}

func isFrameHeader(h []byte) bool {
	return len(h) >= 8 && h[0] <= 2 && h[1] == 0 && h[2] == 0 && h[3] == 0
}

func ignoreEOF(err error) error {
	if errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) {
		return nil
	}
	return err
}
