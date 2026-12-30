package theme

// No bytes may crash the reader of a part of a pack. The tests run the
// seeds; go test ./internal/theme -run '^$' -fuzz FuzzCSS searches further.

import "testing"

func FuzzCSS(f *testing.F) {
	for _, src := range cssRefusals {
		f.Add([]byte(src))
	}
	f.Fuzz(func(_ *testing.T, data []byte) { _, _ = sanitizeCSS("theme.css", data) })
}

func FuzzSVG(f *testing.F) {
	for _, src := range svgRefusals {
		f.Add([]byte(src))
		f.Add([]byte(refusalRoot + src + "</svg>"))
	}
	f.Fuzz(func(_ *testing.T, data []byte) { _, _ = sanitizeSVG("a.svg", data) })
}

func FuzzThemeFile(f *testing.F) {
	for _, change := range themeRefusals {
		th := richTheme()
		apply(th, change)
		f.Add(richFiles(th)[FileName].Data)
	}
	f.Fuzz(func(_ *testing.T, data []byte) {
		m := richFiles(richTheme())
		m[FileName].Data = data
		_, _, _ = Load(m, "", "")
	})
}
