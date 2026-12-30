package updating

import (
	"context"

	"github.com/egoist/mygo"
)

// Changed tells the pages what the popup says now (page/shell/update.js).
var Changed = mygo.NewEvent[State]("argus:update")

// Updating is the service the popup calls (mygo.Bind): Updating.State,
// Updating.Later and Updating.Update. Its calls return at once.
type Updating struct{ Updater *Updater }

// State is what the popup shows now, for a page that has just loaded.
func (s *Updating) State() State { return s.Updater.State() }

// Later puts the popup away.
func (s *Updating) Later() { s.Updater.Later() }

// Update installs the newest version and starts the app again.
func (s *Updating) Update() { go s.Updater.Update(context.Background()) }
