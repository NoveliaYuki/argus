package v3

import (
	"context"
	"encoding/json"
	"net/http"
	"regexp"
	"strconv"
	"time"
)

var (
	taskIDRe = regexp.MustCompile(`^T-[0-9]{1,12}$`)
	jobIDRe  = regexp.MustCompile(`^J-[0-9]{1,12}$`)
)

func init() { registrars = append(registrars, registerPipeline) }

// pipelineTTL: a polling page costs one run of asys per this time.
const pipelineTTL = 2 * time.Second

func registerPipeline(s *Service, r Router) {
	r.Handle("GET /api/v3/pipeline", http.HandlerFunc(s.handlePipeline))
	r.Handle("GET /api/v3/task/{id}", http.HandlerFunc(s.handleTask))
	r.Handle("GET /api/v3/job/{id}", http.HandlerFunc(s.handleJob))
}

func badID(w http.ResponseWriter, what string) {
	writeJSON(w, http.StatusBadRequest, obj{"error": "not a " + what + " id", "source": "none"})
}

// GET /api/v3/pipeline -> asys pipeline --json. Demo only: ?scale=N (1..30)
// serves a synthetic big pipeline with N coordinator lanes.
func (s *Service) handlePipeline(w http.ResponseWriter, r *http.Request) {
	scale := 0
	if s.o.Demo {
		if q := r.URL.Query().Get("scale"); q != "" {
			n, err := strconv.Atoi(q)
			if err != nil || n < 1 || n > MaxScale {
				writeJSON(w, http.StatusBadRequest, obj{"error": "scale must be a number from 1 to " + strconv.Itoa(MaxScale), "source": "demo"})
				return
			}
			scale = n
		}
	}
	s.askedAt.Store(time.Now().UnixNano())
	s.respond(w, r, ask{
		argv: []string{"pipeline", "--json"},
		ttl:  pipelineTTL,
		read: func(body map[string]json.RawMessage) {
			if s.o.Lanes != nil {
				s.o.Lanes(body["lanes"])
			}
		},
		demo: func(now time.Time) (obj, int) {
			d := s.demoData(now, scale)
			return d.pipelineJSON(), http.StatusOK
		},
	})
}

// clickKey holds, in a request's context, when the reader's click for it came.
type clickKey struct{}

// byClick marks a request with "?click": the page asks for what the reader has
// just clicked, so its commands go before those read again in the background
// (runlimit.Click).
func byClick(r *http.Request) *http.Request {
	if !r.URL.Query().Has("click") {
		return r
	}
	return r.WithContext(context.WithValue(r.Context(), clickKey{}, time.Now()))
}

// GET /api/v3/task/{id} -> asys task show <id> --json --with-md
func (s *Service) handleTask(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if !taskIDRe.MatchString(id) {
		badID(w, "task")
		return
	}
	s.respond(w, byClick(r), ask{
		argv:  showArgv(id),
		ttl:   time.Second,
		names: id,
		demo: func(now time.Time) (obj, int) {
			if lt := s.findTask(now, id); lt != nil {
				return lt.d.taskShow(lt.t), http.StatusOK
			}
			return obj{"error": "not found: " + id}, http.StatusNotFound
		},
	})
}

// GET /api/v3/job/{id} -> asys worker show <id> --json --with-files
func (s *Service) handleJob(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if !jobIDRe.MatchString(id) {
		badID(w, "job")
		return
	}
	if s.o.JobRead != nil {
		s.o.JobRead(id)
	}
	s.respond(w, byClick(r), ask{
		argv:  showArgv(id),
		ttl:   time.Second,
		names: id,
		read: func(body map[string]json.RawMessage) {
			var task string
			if s.o.JobTask != nil && json.Unmarshal(body["task"], &task) == nil && taskIDRe.MatchString(task) {
				s.o.JobTask(id, task)
			}
		},
		demo: func(now time.Time) (obj, int) {
			if j := s.findJob(now, id); j != nil {
				return j.d.jobShow(j.p, j.t), http.StatusOK
			}
			return obj{"error": "not found: " + id}, http.StatusNotFound
		},
	})
}
