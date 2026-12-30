// Package themes holds the theme packs built into the program: "default"
// (the app's own logo and a few plain items) and "example" (a small
// documented pack of invented items). Each folder is a pack in the format
// docs/THEMES.md describes; internal/theme reads them through the same
// checks as a pack in a folder of the user's.
package themes

import "embed"

// FS holds the built-in packs, one folder each.
//
//go:embed default example
var FS embed.FS
