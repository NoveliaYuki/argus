#!/bin/sh
# Builds Argus.app into build/argus.noindex/ with `go tool mygo build`,
# which packages and signs it from mygo.json (finish.sh), and takes it out of
# LaunchServices again, so it is listed nowhere. The app is only built here,
# never started. What this script adds is what mygo build has no answer for:
# the version, the server port, the test build and the unregistering.
#
#   app/scripts/bundle.sh [--test] [--port=NUMBER]
#
# The app's version is that of the newest release in CHANGELOG.md, so that the
# next release is newer (without one, the date of the commit built), its build
# number the number of commits, and the About panel names the commit: a build
# of the same commit says the same. A checkout with changes that are not
# committed, new files included, builds something else than the commit, and
# the words after the commit say so. VERSION (environment) replaces the
# version.
# --port sets the server port the app asks by default. Without it, a build that
# carries the updates key (mygo.json) asks 7850 for updates.github or the port
# of updates.url, as every release does, and a build without the key 7842. No
# variable of the environment sets it, so a PORT set for something else is not
# built in.
#
# --test builds "Argus test.app" beside it, as drive/mygo.json says, which
# drives itself from a scenario file (app/drive): no Dock icon, a window no
# screen ever shows, no updates key.
set -eu

here="$(cd "$(dirname "$0")" && pwd)"
module="$(cd "$here/.." && pwd)"
repo="$(cd "$module/.." && pwd)"
out="$repo/build/argus.noindex"
lsregister=/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister

name=Argus
project=.
tags=
cgo=0
port=
for arg in "$@"; do
	case "$arg" in
	--test)
		name="Argus test"
		project=drive
		tags=-tags=drive
		cgo=1
		;;
	--port=*)
		port="${arg#--port=}"
		case "$port" in
		*[!0-9]* | "" | 0* | ??????*) port=0 ;;
		esac
		if [ "$port" -lt 1 ] || [ "$port" -gt 65535 ]; then
			echo "bundle.sh: not a port: $arg" >&2
			exit 1
		fi
		;;
	*)
		echo "bundle.sh: unknown argument: $arg" >&2
		exit 1
		;;
	esac
done
app="$out/$name.app"
config="$module/$project/mygo.json"
if [ -z "$port" ] && plutil -extract updates.publicKey raw -o - "$config" >/dev/null 2>&1; then
	port="$("$here/update-port.sh" "$config")"
fi

if ! commit="$(git -C "$repo" rev-parse --short=8 HEAD 2>/dev/null)"; then
	echo "bundle.sh: not a git checkout with a commit: $repo" >&2
	exit 1
fi
build="$(git -C "$repo" rev-list --count HEAD)"
# Read before anything is built, and whatever the checkout is set to show.
changes="$(git -C "$repo" status --porcelain --untracked-files=normal)"
words="$commit${changes:+ with uncommitted changes}"
version="${VERSION:-}"
if [ -z "$version" ] && [ -f "$repo/CHANGELOG.md" ]; then
	version="$(sed -n 's/^## *\[\{0,1\}\([0-9][0-9.]*\).*/\1/p' "$repo/CHANGELOG.md" | head -n 1)"
fi
if [ -z "$version" ]; then
	version="$(git -C "$repo" log -1 --format=%cd --date=format:%Y.%m.%d | sed 's/\.0/./g')"
fi
# Info.plist wants a plain number: v1.2.0 becomes 1.2.0.
version="${version#v}"
case "$version" in
*[!0-9.]* | "")
	echo "bundle.sh: VERSION must be numbers and dots: $version" >&2
	exit 1
	;;
esac

flags=
if [ -n "$port" ]; then
	flags="-X main.defaultPort=$port"
fi

# What finish.sh writes into the app, when mygo build runs it too.
export ARGUS_BUILD="$build" ARGUS_WORDS="$words"

mkdir -p "$out"
stage="$(mktemp -d "$out/stage.XXXXXX")"
trap 'rm -rf "$stage"' EXIT
rm -rf "$app"
# Each variable is set here whatever the shell holds: only --test builds the
# code that drives the app, and only --port and mygo.json set the port.
GOFLAGS="$tags" MYGO_LDFLAGS="$flags" CGO_ENABLED="$cgo" \
	CGO_CFLAGS="-mmacosx-version-min=13.0" CGO_LDFLAGS="-mmacosx-version-min=13.0" \
	go -C "$module" tool mygo build -skip-dmg -version "$version" -o "$stage" "$project"
mv "$stage"/darwin-*/"$name.app" "$app"
"$here/finish.sh" "$app"
# -10814 says that the app was not listed; any other failure is told.
if ! said="$("$lsregister" -u "$app" 2>&1)"; then
	case "$said" in
	*-10814*) ;;
	*) echo "bundle.sh: $app may still be registered: $said" >&2 ;;
	esac
fi
echo "built $app ($version build $build, commit $words, server port ${port:-7842})"
