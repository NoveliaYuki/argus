package page

import (
	"context"
	"log"

	"github.com/egoist/mygo"
)

// Save has the person choose, with the system's own "save as", where what an
// address of the page answers goes, and says in the window how that went.
// Choosing nowhere says nothing.
func (d *Downloads) Save(address string) {
	root, err := mygo.App.Path(mygo.PathTemp)
	var name string
	if err == nil {
		name, err = d.Handler.saveAs(context.Background(), address, root, mygo.Dialog.SaveCopy)
	}
	if err != nil {
		log.Printf("the download was not saved: %v", err)
		d.Handler.Notice(NotSaved)
		return
	}
	if name != "" {
		d.Handler.Notice("Saved " + name)
	}
}
