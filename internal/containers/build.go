package containers

import (
	"context"
	"regexp"
	"slices"
	"sort"
	"strings"
	"time"

	"agentmonitor/internal/redact"
)

// Turning a runtime's list into what the page shows of its containers.

var hexID = regexp.MustCompile(`^[0-9a-f]{12,64}$`)

// builder builds the containers of one list of one runtime.
type builder struct {
	s             *Service
	conn          *rtConn
	now, listedAt time.Time // listedAt: when the list was asked for (this computer's clock)

	inspected, imagesAsked int // asked of the runtime for this list, each bounded
}

// build turns a runtime's list into redacted containers: the ones that run
// first, then the others, each by name.
func (s *Service) build(ctx context.Context, conn *rtConn, list []apiContainer, now, listedAt time.Time) []Container {
	out := make([]Container, 0, len(list))
	seen := map[string]bool{}
	s.dropForgotten(conn)
	b := builder{s: s, conn: conn, now: now, listedAt: listedAt}
	for _, a := range list {
		full := strings.ToLower(a.ID)
		if !hexID.MatchString(full) {
			continue
		}
		seen[full] = true
		out = append(out, b.container(ctx, a, full))
	}
	s.prune(conn, seen, len(list))
	sort.SliceStable(out, func(i, j int) bool {
		ri, rj := !ended(out[i].State), !ended(out[j].State)
		if ri != rj {
			return ri
		}
		return out[i].Name < out[j].Name
	})
	return out
}

// dropForgotten drops the details that are out of date.
func (s *Service) dropForgotten(conn *rtConn) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for id := range s.forgetIDs {
		// Ids are this runtime's when it holds details of them; the others
		// wait for their own runtime's reading.
		if _, mine := conn.inspects[id]; mine || len(s.forgetIDs) > 256 {
			delete(conn.inspects, id)
			delete(s.forgetIDs, id)
		}
	}
}

// prune forgets what is kept of containers that are not in the list any more.
func (s *Service) prune(conn *rtConn, seen map[string]bool, listed int) {
	for id := range conn.inspects {
		if !seen[id] {
			delete(conn.inspects, id)
		}
	}
	if len(conn.images) > 4*listed+32 {
		conn.images = map[string]imageEntry{}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	for k := range s.stopped {
		if strings.HasPrefix(k, conn.key+"/") && !seen[strings.TrimPrefix(k, conn.key+"/")] {
			delete(s.stopped, k)
		}
	}
}

// fromList is what the list itself says of a container.
func fromList(a apiContainer, full, rt string) Container {
	return Container{
		ID:       full[:12],
		full:     full,
		rt:       rt,
		Name:     containerName(a),
		Image:    imageName(a.Image),
		RawState: strings.ToLower(a.State),
		Status:   redact.Line(a.Status, 80),
		Health:   healthFromStatus(a.Status),
		Created:  time.Unix(a.Created, 0).UTC(),
		Ports:    formatPorts(a.Ports),
		Links:    publishedTCP(a.Ports),
		Project:  redact.Project(a.Labels["com.docker.compose.project"]),
	}
}

// container is one entry of the list, with what the runtime's details, its
// image and this program's own stops add.
func (b *builder) container(ctx context.Context, a apiContainer, full string) Container {
	c := fromList(a, full, b.conn.key)
	if key := b.s.opts.ProjectKey; key != nil {
		c.ProjectKey = key(a.Labels["com.docker.compose.project"])
	}
	live := slices.Contains([]string{"running", "paused", "restarting"}, c.RawState)
	code, hasCode := exitCodeFromStatus(a.Status)
	// Exited ones are looked at closer only when their words do not tell
	// enough: no exit code, or 137 (stopped, or killed for memory).
	exitedUnclear := c.RawState == "exited" && (!hasCode || code == 137)
	e, ok := b.conn.inspects[full]
	if live || exitedUnclear {
		e, ok = b.details(ctx, full, c.RawState, live && freshStatus(a.Status))
	}
	if live && ok {
		addRunning(&c, e)
	}
	b.addImage(ctx, &c, a.ImageID)
	if c.RawState == "exited" {
		c.ExitCode = exitCode(code, hasCode, e, ok)
	}
	if !live {
		c.Health = "" // a stopped container has no health to show
	}
	stoppedHere := b.stoppedHere(full, live)
	oom := ok && e.state == "exited" && e.oom
	c.State = displayState(c.RawState, c.Health)
	if c.State == "stopped" {
		c.State = endState(c.RawState, c.ExitCode, oom, stoppedHere)
	}
	return c
}

// exitCode is the code an exited container ended with, nil when none is
// known: the one the runtime's words say (said), else that of its details.
func exitCode(code int, said bool, e inspectEntry, detailed bool) *int {
	// Each path copies the number: the address of an argument would move it to
	// the heap for every container, with or without a code.
	switch {
	case said:
		n := code
		return &n
	case detailed && e.hasCode && e.state == "exited":
		n := e.exitCode
		return &n
	}
	return nil
}

// details returns what is known of a container, asking the runtime again when
// that is out of date. fresh says that it started just now.
func (b *builder) details(ctx context.Context, full, state string, fresh bool) (inspectEntry, bool) {
	e, ok := b.conn.inspects[full]
	stale := !ok || e.state != state || b.now.Sub(e.fetched) > time.Minute ||
		(fresh && b.now.Sub(e.startedAt) > 3*time.Minute)
	if !stale || b.inspected >= maxInspectsPerRead {
		return e, ok
	}
	b.inspected++
	in, err := b.conn.cl.inspect(ctx, full)
	if err != nil {
		return e, ok
	}
	e = entryOf(in, state, b.now)
	b.conn.inspects[full] = e
	return e, true
}

// entryOf keeps what is used of a container's details.
func entryOf(in apiInspect, state string, now time.Time) inspectEntry {
	e := inspectEntry{state: state, fetched: now, exitCode: in.State.ExitCode, hasCode: true, oom: in.State.OOMKilled, restarts: in.RestartCount}
	if t, err := time.Parse(time.RFC3339Nano, in.State.StartedAt); err == nil && t.Year() > 1 {
		e.startedAt = t.UTC()
	}
	if in.State.Health != nil {
		e.health = strings.ToLower(in.State.Health.Status)
		if e.health == "none" {
			e.health = ""
		}
	}
	return e
}

// addRunning adds what the details say of a container that runs.
func addRunning(c *Container, e inspectEntry) {
	if c.Health == "" && e.state == c.RawState {
		// The runtime's words do not say it; its details do (a minute old at
		// most; the words win as soon as they say it).
		c.Health = e.health
	}
	if !e.startedAt.IsZero() {
		t := e.startedAt
		c.StartedAt = &t
		if e.restarts > 0 {
			c.Restarts = e.restarts
			c.RestartedAt = &t
		}
	}
}

// addImage adds when the container's image was built, asking once for each
// image (and again a minute after a failure).
func (b *builder) addImage(ctx context.Context, c *Container, imageID string) {
	id := strings.ToLower(imageID)
	if id == "" || len(id) > 80 {
		return
	}
	im, have := b.conn.images[id]
	if (!have || (im.built.IsZero() && b.now.Sub(im.fetched) > time.Minute)) && b.imagesAsked < maxImagesPerRead {
		b.imagesAsked++
		t, err := b.conn.cl.imageBuilt(ctx, id)
		im = imageEntry{built: t, fetched: b.now}
		if err != nil {
			im.built = time.Time{}
		}
		b.conn.images[id] = im
	}
	if !im.built.IsZero() {
		t := im.built
		c.ImageBuilt = &t
	}
}

// stoppedHere tells whether this program stopped the container and it has not
// run again since.
func (b *builder) stoppedHere(full string, live bool) bool {
	s := b.s
	s.mu.Lock()
	defer s.mu.Unlock()
	sk := b.conn.key + "/" + full
	if at, ok := s.stopped[sk]; ok && live && s.acting[full] == "" && b.listedAt.After(at) {
		// It runs again, in a list asked for after the stop ended (not one that
		// was on its way while the stop ran): its next end is its own.
		delete(s.stopped, sk)
	}
	_, stopped := s.stopped[sk]
	return stopped
}
