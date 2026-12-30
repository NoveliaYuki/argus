// Package web holds the program's interface (the page, its scripts,
// styles, slimes and vendored libraries) and embeds it, so the binary
// serves it without any file beside it.
package web

import (
	"embed"
	"io/fs"
)

//go:embed app v3 slimes/engine slimes/catalogue sections vendor index.html favicon.svg manifest.webmanifest icons
var files embed.FS

// FS returns the embedded interface with index.html at its root.
func FS() fs.FS { return files }
