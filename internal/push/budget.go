package push

import (
	"fmt"
	"slices"
	"sync"
	"sync/atomic"

	"agentmonitor/internal/filewatch"
)

// MaxDescriptors is the most file descriptors that the file watches of all
// streams hold together: kqueue needs one per followed file and one per
// folder. What does not fit is looked at by polling (and the limit is logged
// once), so a huge store can never use up the process's descriptors.
const MaxDescriptors = 1500

// Budget counts the descriptors the watches hold.
type Budget struct {
	mu          sync.Mutex
	limit, used int
}

// NewBudget makes a budget of limit descriptors.
func NewBudget(limit int) *Budget { return &Budget{limit: limit} }

// shared is the budget of the program.
var shared = NewBudget(MaxDescriptors)

// Used is the number of descriptors held now.
func (b *Budget) Used() int {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.used
}

// take grants up to n descriptors and returns how many.
func (b *Budget) take(n int) int {
	b.mu.Lock()
	defer b.mu.Unlock()
	if free := b.limit - b.used; n > free {
		n = max(free, 0)
	}
	b.used += n
	return n
}

func (b *Budget) give(n int) {
	b.mu.Lock()
	b.used = max(b.used-n, 0)
	b.mu.Unlock()
}

// split keeps the folders (and, inside one, the files) that fit into the
// budget and returns them with the number of descriptors taken and the rest,
// which is to be polled. Folders of named files (the databases) come before
// whole folders. A folder costs one descriptor and every file one more; a
// whole folder is followed by itself even without room for a file, and its
// newest files first.
func (b *Budget) split(folders []filewatch.Folder) (kept, rest []filewatch.Folder, taken int) {
	order := slices.Clone(folders)
	slices.SortStableFunc(order, func(x, y filewatch.Folder) int {
		switch {
		case x.All == y.All:
			return 0
		case y.All:
			return -1
		}
		return 1
	})
	for _, f := range order {
		got := b.take(1 + len(f.Names))
		if got == 1+len(f.Names) {
			kept, taken = append(kept, f), taken+got
			continue
		}
		if got < 1 || got < 2 && !f.All { // nothing of it can be followed
			b.give(got)
			rest = append(rest, f)
			continue
		}
		names := f.Names
		if f.All {
			names = slices.Clone(names)
			newestFirst(f.Dir, names)
		}
		n := got - 1
		kept = append(kept, filewatch.Folder{Dir: f.Dir, Names: names[:n], All: f.All})
		rest = append(rest, filewatch.Folder{Dir: f.Dir, Names: names[n:]})
		taken += got
	}
	return kept, rest, taken
}

var (
	logFn  atomic.Pointer[func(string)]
	warned sync.Map
)

// SetLog gives the function that receives the notices of this package (a
// limit that was reached); each one is sent once. Nil: they are dropped.
func SetLog(f func(string)) {
	if f == nil {
		logFn.Store(nil)
		return
	}
	logFn.Store(&f)
}

// warnOnce logs a notice, the first time its key is seen.
func warnOnce(key, format string, args ...any) {
	if _, dup := warned.LoadOrStore(key, true); dup {
		return
	}
	if f := logFn.Load(); f != nil {
		(*f)(fmt.Sprintf(format, args...))
	}
}
