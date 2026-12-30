#!/bin/sh
# Finishes a built app with what `mygo build` has no setting for: the build
# number, the commit for About, and the signature over both. mygo build runs
# it as macos.signCommand, so that the archive an update installs holds the
# app as it is installed; bundle.sh runs it on the app it built.
#
#   app/scripts/finish.sh <app>
#
# ARGUS_BUILD and ARGUS_WORDS (environment) are the build number and the
# words after "Commit"; without them they are read from the checkout.
set -eu

app="$1"
repo="$(cd "$(dirname "$0")/../.." && pwd)"
build="${ARGUS_BUILD:-}"
if [ -z "$build" ]; then
	build="$(git -C "$repo" rev-list --count HEAD)"
fi
words="${ARGUS_WORDS:-}"
if [ -z "$words" ]; then
	commit="$(git -C "$repo" rev-parse --short=8 HEAD)"
	changes="$(git -C "$repo" status --porcelain --untracked-files=normal)"
	words="$commit${changes:+ with uncommitted changes}"
fi

# mygo build writes the version as the build number too. The About panel shows
# the bundle's Credits file under the version, in a grey that reads in both
# appearances.
plutil -replace CFBundleVersion -string "$build" "$app/Contents/Info.plist"
mkdir -p "$app/Contents/Resources"
printf '{\\rtf1\\ansi{\\colortbl;\\red128\\green128\\blue128;}\\qc\\cf1\\fs22 Commit %s}\n' "$words" >"$app/Contents/Resources/Credits.rtf"
# The signature covers both files: signed again, ad hoc, as mygo build does.
if ! said="$(codesign --force --deep --sign - "$app" 2>&1)"; then
	echo "finish.sh: could not sign $app: $said" >&2
	exit 1
fi
