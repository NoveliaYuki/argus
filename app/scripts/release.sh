#!/bin/sh
# Releases Argus: builds the version from main's tip, signed for the app's
# updater, into the folder the monitor serves (updates.dir), and tags it.
# Nothing is uploaded.
#
#   app/scripts/release.sh <version> [--dry-run]
#   app/scripts/release.sh <version> --by-hand [--dry-run]
#
# Needs a clean checkout at the tip of main that `make check` passed on, a
# version newer than the last tag with its section in CHANGELOG.md, the public
# key in app/mygo.json (updates) and the private key in
# MYGO_UPDATER_PRIVATE_KEY, which is read by `mygo build` alone, never printed
# and never written. ARGUS_RELEASES (environment) is the folder,
# ~/argus-releases without it. --dry-run builds and signs, writes nothing there
# and makes no tag. The manifest is written last, so that the app never sees
# one whose files are missing.
#
# --by-hand is for the version that is put in place by hand, the first one:
# the same refusals but no private key, the app is built into
# build/argus.noindex/ by bundle.sh and tagged, and no release is written.
#
# The server port the app asks is the one of updates.url in app/mygo.json.
set -eu

here="$(cd "$(dirname "$0")" && pwd)"
module="$(cd "$here/.." && pwd)"
repo="$(cd "$module/.." && pwd)"
lsregister=/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister

fail() {
	echo "release.sh: $*" >&2
	exit 1
}

version=
dry=
hand=
for arg in "$@"; do
	case "$arg" in
	--dry-run) dry=1 ;;
	--by-hand) hand=1 ;;
	-*) fail "unknown argument: $arg" ;;
	*)
		[ -z "$version" ] || fail "one version at a time"
		version="$arg"
		;;
	esac
done
[ -n "$version" ] || fail "usage: app/scripts/release.sh <version> [--by-hand] [--dry-run]"
printf '%s\n' "$version" | grep -Eqx '(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)' ||
	fail "a version is three numbers, such as 0.2.0: $version"

changes="$(git -C "$repo" status --porcelain --untracked-files=normal)"
[ -z "$changes" ] || fail "the checkout has changes that are not committed"
head="$(git -C "$repo" rev-parse --verify HEAD)"
main="$(git -C "$repo" rev-parse --verify refs/heads/main 2>/dev/null)" || fail "there is no branch main"
[ "$head" = "$main" ] || fail "not at the tip of main"
# Written by `make check` (scripts/checked.sh), seen by every worktree.
common="$(cd "$repo" && cd "$(git rev-parse --git-common-dir)" && pwd)"
[ -f "$common/argus-checked/$head" ] ||
	fail "make check has not passed on this commit: run it in a clean checkout first"

newest() { sort -t. -k1,1n -k2,2n -k3,3n | tail -n 1; }
last="$(git -C "$repo" tag -l 'v[0-9]*' | sed 's/^v//' | newest)"
if [ -n "$last" ]; then
	if [ "$version" = "$last" ] || [ "$(printf '%s\n%s\n' "$last" "$version" | newest)" != "$version" ]; then
		fail "$version is not newer than the last release, $last"
	fi
fi
escaped="$(printf '%s' "$version" | sed 's/\./\\./g')"
grep -Eq "^## +(\[$escaped\]|$escaped)( |\$)" "$repo/CHANGELOG.md" 2>/dev/null ||
	fail "CHANGELOG.md has no section for $version: add \"## [$version] - $(date +%Y-%m-%d)\""

plutil -extract updates.publicKey raw -o - "$module/mygo.json" >/dev/null 2>&1 ||
	fail "app/mygo.json has no updates.publicKey: see \"Releases\" in app/README.md"
port="$("$here/update-port.sh" "$module/mygo.json")"

if [ -n "$hand" ]; then
	VERSION="$version" "$here/bundle.sh" "--port=$port"
	if [ -n "$dry" ]; then
		echo "release.sh: a dry run of $version: built, no tag"
		exit 0
	fi
	git -C "$repo" tag "v$version"
	echo "release.sh: put build/argus.noindex/Argus.app in place by hand: $version is tagged v$version"
	exit 0
fi
[ -n "${MYGO_UPDATER_PRIVATE_KEY:-}" ] ||
	fail "set MYGO_UPDATER_PRIVATE_KEY to the private key of \`mygo keygen\`"

folder="${ARGUS_RELEASES:-$HOME/argus-releases}"
ARGUS_BUILD="$(git -C "$repo" rev-list --count HEAD)"
ARGUS_WORDS="$(git -C "$repo" rev-parse --short=8 HEAD)"
export ARGUS_BUILD ARGUS_WORDS

mkdir -p "$repo/build/argus.noindex"
stage="$(mktemp -d "$repo/build/argus.noindex/release.XXXXXX")"
# The app built on the way is taken out of LaunchServices, as bundle.sh does,
# so that it is listed nowhere.
finish() {
	for app in "$stage"/darwin-*/*.app; do
		[ -e "$app" ] || continue
		# -10814 says that the app was not listed; any other failure is told.
		if ! said="$("$lsregister" -u "$app" 2>&1)"; then
			case "$said" in
			*-10814*) ;;
			*) echo "release.sh: $app may still be registered: $said" >&2 ;;
			esac
		fi
	done
	rm -rf "$stage"
}
trap finish EXIT
trap 'exit 1' INT TERM
GOFLAGS= MYGO_LDFLAGS="-X main.defaultPort=$port" CGO_ENABLED=0 \
	CGO_CFLAGS="-mmacosx-version-min=13.0" CGO_LDFLAGS="-mmacosx-version-min=13.0" \
	go -C "$module" tool mygo build -skip-dmg -version "$version" -o "$stage" .

set -- "$stage"/darwin-*/update-darwin-*.json
[ -f "$1" ] || fail "mygo build wrote no manifest: is the private key the one of updates.publicKey?"
manifest="$1"
built="$(dirname "$manifest")"
set -- "$built"/*-"$version"-darwin-*.tar.gz
[ -f "$1" ] || fail "mygo build wrote no archive"

if [ -n "$dry" ]; then
	echo "release.sh: a dry run of $version: built and signed, nothing written to $folder, no tag"
	exit 0
fi

mkdir -p "$folder"
# Each file takes its place in one step; the manifest is the last.
put() {
	cp "$1" "$folder/.new-release"
	mv -f "$folder/.new-release" "$folder/$(basename "$1")"
}
for file in "$built"/*.tar.gz "$built"/*.delta; do
	[ ! -f "$file" ] || put "$file"
done
put "$manifest"
git -C "$repo" tag "v$version"
echo "release.sh: $version is in $folder and tagged v$version"
