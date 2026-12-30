package prdrafts

// Syntax highlighting of fenced code in the "Render like GitHub" mode,
// written for this app. The scanners (highlight_scan.go), told by each
// language's table what to look for, mark comments, strings, numbers,
// keywords, constants, function names, variables and tags with the class
// names of GitHub's own highlighting ("pl-c", "pl-k", ...), which the page
// colours in GitHub's dark and light palettes. Unknown languages, and code
// too large to be worth it, stay plain. They read each byte a bounded number
// of times, so the cost is linear.

import (
	"strings"
)

// The classes, named as GitHub names them.
const (
	plComment  = "pl-c"
	plKeyword  = "pl-k"
	plString   = "pl-s"
	plConstant = "pl-c1"
	plEntity   = "pl-en"
	plVariable = "pl-v"
	plTag      = "pl-ent"
	plAttr     = "pl-e"
	plInserted = "pl-mi1"
	plDeleted  = "pl-md"
	plRange    = "pl-mdr"
	plHeading  = "pl-mh"
)

// maxHighlight is the largest code block that is highlighted.
const maxHighlight = 128 << 10

type hlLang struct {
	scope        string // GitHub's "highlight-<scope>" class
	line         []string
	block        [][2]string
	quotes       string // string delimiters
	triple       bool   // """ and ''' strings
	raw          byte   // a raw string delimiter without escapes (Go's backtick)
	keywords     map[string]bool
	constants    map[string]bool
	types        map[string]bool
	vars         bool // $name and ${...} are variables (shells, PHP, Perl)
	at           bool // @name is a decorator/annotation
	fold         bool // keywords ignore case (SQL)
	keyColon     bool // "key:" at the start of a line is a tag (YAML)
	jsonKeys     bool // a string followed by ":" is a key (JSON)
	markup       bool // HTML and XML
	css          bool
	noFuncCalls  bool
	hashIsLine   bool // "#" starts a comment only at a line start or after space
	dashKeywords bool // identifiers may contain '-' (CSS, shells)
}

func words(s string) map[string]bool { return setOf(strings.Fields(s)...) }

var (
	cFamilyConst = words("true false null nullptr NULL nil undefined this self super NaN Infinity")
	langGo       = &hlLang{scope: "source-go", line: []string{"//"}, block: [][2]string{{"/*", "*/"}}, quotes: "\"'", raw: '`',
		keywords:  words("break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var"),
		constants: words("true false nil iota"),
		types:     words("bool byte complex64 complex128 error float32 float64 int int8 int16 int32 int64 rune string uint uint8 uint16 uint32 uint64 uintptr any comparable append cap close complex copy delete imag len make new panic print println real recover min max clear")}
	langJS = &hlLang{scope: "source-js", line: []string{"//"}, block: [][2]string{{"/*", "*/"}}, quotes: "\"'`", at: true,
		keywords:  words("async await break case catch class const continue debugger default delete do else export extends finally for from function get if import in instanceof let new of return set static switch throw try typeof var void while with yield as implements interface package private protected public type enum declare namespace readonly abstract keyof infer is satisfies"),
		constants: cFamilyConst,
		types:     words("string number boolean any unknown never object symbol bigint void Array Promise Map Set Object String Number Boolean Error JSON Math console window document")}
	langPython = &hlLang{scope: "source-python", line: []string{"#"}, quotes: "\"'", triple: true, at: true,
		keywords:  words("and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield match case"),
		constants: words("True False None self cls"),
		types:     words("int float str bool list dict set tuple bytes object type len range print open isinstance super Exception ValueError TypeError KeyError")}
	langShell = &hlLang{scope: "source-shell", line: []string{"#"}, quotes: "\"'", vars: true, hashIsLine: true, noFuncCalls: true, dashKeywords: true,
		keywords:  words("if then else elif fi for while until do done case esac in function return break continue local export readonly declare unset shift source alias set trap exit"),
		constants: words("true false"),
		types:     words("echo printf cd ls cat grep sed awk find xargs mkdir rm cp mv chmod chown curl git go make npm node python3 test read eval exec sudo tar kill")}
	langJSON = &hlLang{scope: "source-json", quotes: "\"", jsonKeys: true, noFuncCalls: true,
		constants: words("true false null")}
	langYAML = &hlLang{scope: "source-yaml", line: []string{"#"}, quotes: "\"'", keyColon: true, hashIsLine: true, noFuncCalls: true,
		constants: words("true false null yes no on off True False Null ~")}
	langTOML = &hlLang{scope: "source-toml", line: []string{"#"}, quotes: "\"'", triple: true, keyColon: true, noFuncCalls: true,
		constants: words("true false")}
	langRust = &hlLang{scope: "source-rust", line: []string{"//"}, block: [][2]string{{"/*", "*/"}}, quotes: "\"",
		keywords:  words("as async await break const continue crate dyn else enum extern fn for if impl in let loop match mod move mut pub ref return static struct super trait type unsafe use where while"),
		constants: words("true false self Self None Some Ok Err"),
		types:     words("i8 i16 i32 i64 i128 isize u8 u16 u32 u64 u128 usize f32 f64 bool char str String Vec Option Result Box")}
	langJava = &hlLang{scope: "source-java", line: []string{"//"}, block: [][2]string{{"/*", "*/"}}, quotes: "\"'", at: true,
		keywords:  words("abstract assert break case catch class const continue default do else enum extends final finally for goto if implements import instanceof interface native new package private protected public return static strictfp super switch synchronized throw throws transient try volatile while var val fun object when is in out override open data sealed companion lateinit"),
		constants: cFamilyConst,
		types:     words("boolean byte char double float int long short void String Integer Object List Map Unit Any")}
	langC = &hlLang{scope: "source-c", line: []string{"//"}, block: [][2]string{{"/*", "*/"}}, quotes: "\"'",
		keywords:  words("auto break case catch class const constexpr continue default delete do else enum explicit extern for friend goto if inline namespace new noexcept operator private protected public register return sizeof static struct switch template this throw try typedef typename union using virtual volatile while #include #define #ifdef #ifndef #endif #if #else #pragma"),
		constants: cFamilyConst,
		types:     words("bool char double float int long short signed unsigned void size_t int8_t int16_t int32_t int64_t uint8_t uint16_t uint32_t uint64_t std string vector auto")}
	langCSharp = &hlLang{scope: "source-cs", line: []string{"//"}, block: [][2]string{{"/*", "*/"}}, quotes: "\"'",
		keywords:  words("abstract as async await base break case catch class const continue default delegate do else enum event explicit extern finally fixed for foreach goto if implicit in interface internal is lock namespace new operator out override params private protected public readonly ref return sealed sizeof static struct switch throw try typeof unchecked unsafe using var virtual void volatile while"),
		constants: cFamilyConst,
		types:     words("bool byte char decimal double float int long object sbyte short string uint ulong ushort")}
	langRuby = &hlLang{scope: "source-ruby", line: []string{"#"}, quotes: "\"'", vars: false,
		keywords:  words("alias and begin break case class def defined? do else elsif end ensure for if in module next not or redo rescue retry return self super then undef unless until when while yield require attr_accessor attr_reader puts"),
		constants: words("true false nil")}
	langSQL = &hlLang{scope: "source-sql", line: []string{"--"}, block: [][2]string{{"/*", "*/"}}, quotes: "'\"", fold: true, noFuncCalls: false,
		keywords:  words("select from where and or not insert into values update set delete create table drop alter add primary key foreign references index on join left right inner outer full cross group by order having limit offset as distinct union all exists in is like between case when then else end begin commit rollback with returning default unique constraint view if"),
		constants: words("null true false"),
		types:     words("int integer bigint smallint text varchar char boolean date timestamp numeric decimal real serial uuid json jsonb count sum avg min max")}
	langCSS    = &hlLang{scope: "source-css", block: [][2]string{{"/*", "*/"}}, quotes: "\"'", css: true, noFuncCalls: false, dashKeywords: true}
	langHTML   = &hlLang{scope: "text-html-basic", quotes: "\"'", markup: true, block: [][2]string{{"<!--", "-->"}}}
	langDocker = &hlLang{scope: "source-dockerfile", line: []string{"#"}, quotes: "\"'", vars: true, fold: true, hashIsLine: true, noFuncCalls: true,
		keywords: words("from as run cmd label maintainer expose env add copy entrypoint volume user workdir arg onbuild stopsignal healthcheck shell")}
	langMake = &hlLang{scope: "source-makefile", line: []string{"#"}, quotes: "\"'", vars: true, hashIsLine: true, noFuncCalls: true,
		keywords: words("ifeq ifneq ifdef ifndef else endif include define endef export .PHONY")}
	langLua = &hlLang{scope: "source-lua", line: []string{"--"}, quotes: "\"'",
		keywords:  words("and break do else elseif end for function goto if in local not or repeat return then until while"),
		constants: words("true false nil")}
	langPHP = &hlLang{scope: "text-html-php", line: []string{"//", "#"}, block: [][2]string{{"/*", "*/"}}, quotes: "\"'", vars: true,
		keywords:  words("abstract and array as break callable case catch class clone const continue declare default do echo else elseif empty enddeclare endfor endforeach endif endswitch endwhile extends final finally fn for foreach function global goto if implements include include_once instanceof insteadof interface isset list match namespace new or print private protected public readonly require require_once return static switch throw trait try unset use var while xor yield"),
		constants: words("true false null TRUE FALSE NULL")}
	langSwift = &hlLang{scope: "source-swift", line: []string{"//"}, block: [][2]string{{"/*", "*/"}}, quotes: "\"", at: true,
		keywords:  words("associatedtype class deinit enum extension fileprivate func import init inout internal let open operator private protocol public rethrows static struct subscript typealias var break case continue default defer do else fallthrough for guard if in repeat return switch where while as catch is throw throws try async await some any"),
		constants: words("true false nil self Self super"),
		types:     words("Int Double Float String Bool Character Array Dictionary Set Optional Void")}
	langINI = &hlLang{scope: "source-ini", line: []string{";", "#"}, quotes: "\"'", keyColon: true, hashIsLine: true, noFuncCalls: true}
)

// hlLangs maps a fence's language word to its lexer.
var hlLangs = map[string]*hlLang{
	"go": langGo, "golang": langGo,
	"js": langJS, "javascript": langJS, "jsx": langJS, "mjs": langJS, "cjs": langJS, "ts": langJS, "typescript": langJS, "tsx": langJS,
	"python": langPython, "py": langPython, "python3": langPython,
	"sh": langShell, "bash": langShell, "shell": langShell, "zsh": langShell, "console": langShell, "shellsession": langShell, "fish": langShell,
	"json": langJSON, "jsonc": langJSON, "json5": langJSON, "geojson": langJSON,
	"yaml": langYAML, "yml": langYAML,
	"toml": langTOML,
	"rust": langRust, "rs": langRust,
	"java": langJava, "kotlin": langJava, "kt": langJava, "scala": langJava, "groovy": langJava,
	"c": langC, "h": langC, "cpp": langC, "c++": langC, "cc": langC, "hpp": langC, "cxx": langC, "objc": langC, "objective-c": langC,
	"cs": langCSharp, "csharp": langCSharp, "c#": langCSharp,
	"ruby": langRuby, "rb": langRuby,
	"sql": langSQL, "postgresql": langSQL, "mysql": langSQL, "sqlite": langSQL,
	"css": langCSS, "scss": langCSS, "less": langCSS,
	"html": langHTML, "xml": langHTML, "svg": langHTML, "xhtml": langHTML, "vue": langHTML, "plist": langHTML,
	"dockerfile": langDocker, "docker": langDocker, "containerfile": langDocker,
	"makefile": langMake, "make": langMake, "mk": langMake,
	"lua":   langLua,
	"php":   langPHP,
	"swift": langSwift,
	"ini":   langINI, "cfg": langINI, "conf": langINI, "properties": langINI, "editorconfig": langINI,
}

// highlighter writes highlighted, escaped code.
type highlighter struct {
	b       strings.Builder
	lang    *hlLang
	src     string
	plain   int    // where the text not yet written starts
	first   []bool // first[i]: src[i] is the first of its line that is not blank
	inBlock []bool // CSS: inBlock[i]: src[i] is inside "{ }"
}

func (h *highlighter) span(class, text string) {
	if text == "" {
		return
	}
	if class == "" {
		h.b.WriteString(esc(text))
		return
	}
	// A span never crosses a line, so the page can number and wrap lines.
	lines := strings.Split(text, "\n")
	for i, l := range lines {
		if i > 0 {
			h.b.WriteByte('\n')
		}
		if l != "" {
			h.b.WriteString(`<span class="` + class + `">` + esc(l) + `</span>`)
		}
	}
}

// Highlight returns the code as escaped HTML with GitHub's highlighting
// classes, and false when the language is unknown or the code too large
// (the caller then writes it plain).
func Highlight(lang, code string) (string, bool) {
	l := hlLangs[strings.ToLower(lang)]
	if l == nil || len(code) > maxHighlight {
		return "", false
	}
	h := &highlighter{lang: l}
	if l.markup {
		h.markup(code)
	} else {
		h.code(code)
	}
	return h.b.String(), true
}

// HighlightScope is the "highlight-..." class GitHub gives a language's
// code block ("" when it is not highlighted).
func HighlightScope(lang string) string {
	switch strings.ToLower(lang) {
	case "diff", "patch":
		return "source-diff"
	}
	if l := hlLangs[strings.ToLower(lang)]; l != nil {
		return l.scope
	}
	return ""
}

func isIdentStart(c byte) bool {
	return c == '_' || c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= 0x80
}

func isIdent(c byte) bool { return isIdentStart(c) || c >= '0' && c <= '9' }

func isDigit(c byte) bool { return c >= '0' && c <= '9' }

// highlightDiff writes a ```diff block: added lines green, removed lines
// red, hunk headers and file headers marked.
func highlightDiff(code string) string {
	var b strings.Builder
	for i, l := range strings.Split(code, "\n") {
		if i > 0 {
			b.WriteByte('\n')
		}
		class := ""
		switch {
		case strings.HasPrefix(l, "+++") || strings.HasPrefix(l, "---") || strings.HasPrefix(l, "diff ") || strings.HasPrefix(l, "index "):
			class = plHeading
		case strings.HasPrefix(l, "@@"):
			class = plRange
		case strings.HasPrefix(l, "+") || strings.HasPrefix(l, ">"):
			class = plInserted
		case strings.HasPrefix(l, "-") || strings.HasPrefix(l, "<"):
			class = plDeleted
		}
		if class == "" || l == "" {
			b.WriteString(esc(l))
			continue
		}
		b.WriteString(`<span class="` + class + `">` + esc(l) + `</span>`)
	}
	return b.String()
}
