#!/bin/sh
# Checks the structure of a built Argus.app without starting it.
#
#   app/scripts/bundle-check.sh [app] [arm64|x86_64]
#
# The app defaults to build/argus.noindex/Argus.app, the architecture to
# this Mac's. Checks: name, bundle id, version, icon, one executable of that
# architecture, the signature, the minimum system, a Dock icon and no code of
# the test build.
set -eu

here="$(cd "$(dirname "$0")" && pwd)"
app="$here/../../build/argus.noindex/Argus.app"
want="$(uname -m)"
for arg in "$@"; do
	case "$arg" in
	arm64 | x86_64) want="$arg" ;;
	*) app="$arg" ;;
	esac
done
if [ ! -d "$app" ]; then
	echo "bundle-check.sh: no such app: $app" >&2
	exit 2
fi

failures=0
ok() { echo "ok    $*"; }
bad() {
	echo "FAIL  $*"
	failures=$((failures + 1))
}
plist="$app/Contents/Info.plist"
value() { plutil -extract "$1" raw -o - "$plist" 2>/dev/null || echo '<missing>'; }
# key EXPECTED NAME: the property list's value equals EXPECTED.
key() {
	got="$(value "$2")"
	if [ "$got" = "$1" ]; then ok "$2 = $1"; else bad "$2 is '$got', expected '$1'"; fi
}

if plutil -lint "$plist" >/dev/null 2>&1; then ok "Info.plist lints"; else bad "Info.plist does not lint"; fi
key Argus CFBundleName
key Argus CFBundleDisplayName
key io.github.noveliayuki.argus CFBundleIdentifier
key Argus CFBundleExecutable
key AppIcon CFBundleIconFile
key APPL CFBundlePackageType
key 13.0 LSMinimumSystemVersion
key false LSUIElement

version="$(value CFBundleShortVersionString)"
case "$version" in
*[!0-9.]* | "") bad "version '$version' is not numbers and dots" ;;
*) ok "version $version" ;;
esac
build="$(value CFBundleVersion)"
case "$build" in
*[!0-9]* | "" | 0) bad "build number '$build' is not a count of commits" ;;
*) ok "build number $build" ;;
esac
if grep -q ' Commit [0-9a-f]' "$app/Contents/Resources/Credits.rtf" 2>/dev/null; then ok "the commit for About"; else bad "Resources/Credits.rtf names no commit"; fi

if [ -s "$app/Contents/Resources/AppIcon.icns" ]; then ok "icon"; else bad "Resources/AppIcon.icns is missing"; fi

# mygo build names the executable after the app.
binary="$app/Contents/MacOS/Argus"
if [ "$(ls "$app/Contents/MacOS" 2>/dev/null)" = Argus ] && [ -x "$binary" ]; then
	ok "one executable"
else
	bad "Contents/MacOS must hold the executable Argus and nothing else"
fi
have="$(lipo -archs "$binary" 2>/dev/null || true)"
if [ "$have" = "$want" ]; then ok "architectures: $have"; else bad "architectures '$have', expected '$want'"; fi
minos="$(otool -l "$binary" 2>/dev/null | awk '$1 == "minos" { print $2; exit }')"
if [ "$minos" = 13.0 ]; then ok "built for macOS $minos"; else bad "built for macOS '$minos', expected 13.0"; fi
# Names only the test build's code holds: its package and what it reads.
if grep -aqE 'ARGUS_SCENARIO|agentmonitor/app/drive\.' "$binary" 2>/dev/null; then
	bad "the test build's code is inside"
else
	ok "no code of the test build"
fi
if codesign --verify --deep --strict "$app" >/dev/null 2>&1; then ok "signature"; else bad "the signature does not verify"; fi

if [ "$failures" -ne 0 ]; then
	echo "bundle-check: $failures check(s) failed"
	exit 1
fi
echo "bundle-check: all checks passed"
