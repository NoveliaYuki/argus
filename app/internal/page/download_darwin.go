package page

import (
	"context"
	"log"
	"path/filepath"

	"github.com/egoist/mygo"
)

// Save keeps what an address of the page answers in the Downloads folder and
// says in the window how that went.
func (d *Downloads) Save(address string) {
	dir, err := mygo.App.Path(mygo.PathDownloads)
	var name string
	if err == nil {
		name, err = d.Handler.save(context.Background(), address, dir)
	}
	if err != nil {
		log.Printf("the download was not saved: %v", err)
		d.Handler.Notice(NotSaved)
		return
	}
	log.Printf("saved %s", name)
	d.Handler.Notice("Saved " + filepath.Base(name) + " to " + filepath.Base(dir))
}
