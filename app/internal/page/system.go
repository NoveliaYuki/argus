package page

// What the web view of one system needs of the handler. Both are told here, so
// that the tests of either run anywhere; system_darwin.go and system_android.go
// choose.

// androidOrigin is the page's origin on Android, whose web view loads no scheme
// of an app's own: it serves mygo://localhost as this.
const androidOrigin = "https://mygo.localhost"

type system struct {
	// origin is what the page's requests and links name as their origin.
	origin string
	// parts go at the end of <head>.
	parts string
	// padding follows each event of a stream (stream.go).
	padding []byte
	// namedStreams is set where the page names its streams and says which it
	// closed, as the web view does not (stream.go).
	namedStreams bool
	// badSetting is what the window says of a server setting it cannot use.
	badSetting string
}

// macParts are the window's stylesheets, the double-click of the bar,
// downloads, the menus, the focus that comes without a key, the app's one short
// line and the popup about versions. The scripts call the bridge by name
// (window.mygo.call, window.mygo.on): the pages have no build step that could
// compile MyGo's typed bindings.
const macParts = `<link rel="stylesheet" href="shell/window.css">
<link rel="stylesheet" href="shell/notice.css">
<script src="shell/fill.js"></script>
<script src="shell/download.js"></script>
<script src="shell/menu.js"></script>
<script src="shell/keys.js"></script>
<script src="shell/notice.js" defer></script>
<script src="shell/update.js" defer></script>
`

// androidParts have no title bar and no menus: a bar with no room for window
// buttons, downloads, the app's line, the names of the streams and the colours of the system's bars.
const androidParts = `<link rel="stylesheet" href="shell/android.css">
<link rel="stylesheet" href="shell/notice.css">
<script src="shell/download.js"></script>
<script src="shell/streams.js"></script>
<script src="shell/bars.js"></script>
<script src="shell/notice.js" defer></script>
`

func macSystem() system {
	return system{origin: Origin, parts: macParts, badSetting: "The port setting cannot be used"}
}

// eventPadding is how much follows each event on Android: its web view hands
// the page what the app wrote only once more follows, and 4 KiB were enough on
// the one it was tried on.
const eventPadding = 4096

func androidSystem() system {
	return system{
		origin:       androidOrigin,
		parts:        androidParts,
		padding:      comment(eventPadding),
		namedStreams: true,
		badSetting:   "The address setting cannot be used",
	}
}
