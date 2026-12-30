package push

import (
	"os"
	"path/filepath"
	"slices"
	"sync"
	"time"
)

// How long a job's run folder is followed after its document was last read,
// and how many are followed at once.
const (
	jobKept = 2 * time.Minute
	jobMost = 3
)

// Jobs follows the run folders (runs/<task>/<job>) of the jobs whose document
// was read lately, so that the log and the journal of an open working job
// show as they are written. The folders of other jobs are not followed.
type Jobs struct {
	home  string
	now   func() time.Time
	again chan struct{}

	mu   sync.Mutex
	at   map[string]time.Time
	task map[string]string // by job id, where the document named it
}

// NewJobs prepares the list for the work system's home.
func NewJobs(home string) *Jobs {
	return &Jobs{home: home, now: time.Now, again: make(chan struct{}, 1), at: map[string]time.Time{}, task: map[string]string{}}
}

// Read notes that the document of the job id was read. id must be a checked
// job id: it becomes part of a path.
func (j *Jobs) Read(id string) {
	now := j.now()
	j.mu.Lock()
	was, had := j.at[id]
	j.at[id] = now
	for len(j.at) > jobMost {
		oldest := id
		for k, t := range j.at {
			if t.Before(j.at[oldest]) {
				oldest = k
			}
		}
		delete(j.at, oldest)
		delete(j.task, oldest)
	}
	j.mu.Unlock()
	if !had || now.Sub(was) >= jobKept {
		j.relist()
	}
}

// Of notes the task of a job that was read, so that its run folder can be
// waited for while it is not there yet. Both ids must be checked ids.
func (j *Jobs) Of(id, task string) {
	j.mu.Lock()
	_, read := j.at[id]
	news := read && j.task[id] != task
	if news {
		j.task[id] = task
	}
	j.mu.Unlock()
	if news {
		j.relist()
	}
}

func (j *Jobs) relist() {
	select {
	case j.again <- struct{}{}:
	default:
	}
}

// Paths lists the run folders followed now. The folder of a job whose task
// is known is listed also before it is there.
func (j *Jobs) Paths() []string {
	now := j.now()
	j.mu.Lock()
	var ids []string
	of := map[string]string{}
	for id, t := range j.at {
		if now.Sub(t) >= jobKept {
			delete(j.at, id)
			delete(j.task, id)
			continue
		}
		ids = append(ids, id)
		of[id] = j.task[id]
	}
	j.mu.Unlock()
	slices.Sort(ids)
	runs := filepath.Join(j.home, "runs")
	tasks, _ := os.ReadDir(runs)
	var out []string
next:
	for _, id := range ids {
		for _, t := range tasks {
			p := filepath.Join(runs, t.Name(), id)
			if st, err := os.Stat(p); err == nil && st.IsDir() {
				out = append(out, p)
				continue next
			}
		}
		if of[id] != "" {
			out = append(out, filepath.Join(runs, of[id], id))
		}
	}
	return out
}

// Files is the watch of these folders: it sends the event "job".
func (j *Jobs) Files() *Files {
	return &Files{Event: "job", Source: j.Paths, Again: j.again}
}
