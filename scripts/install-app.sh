#!/bin/sh
# Builds Argus.app from this checkout and installs it for this user,
# with nothing but Go and the Xcode command line tools (no Homebrew).
#
#   scripts/install-app.sh [--dry-run]
#
# The app asks the monitor on port 7850 (or the port of updates.url in
# app/mygo.json), as every release does; its settings.json names another one
# (docs/DESKTOP.md).
#
# Environment:
#   APP_DIR      the folder to install into (default: ~/Applications); it is
#                created when it is missing. Use another folder to try the
#                install without touching the real one.
#   VERSION      the version stamped into the app (default: the newest release
#                in CHANGELOG.md; without one, the commit's date). The app
#                offers a newer release of the monitor's in a popup.
#   LSREGISTER   the lsregister program (default: the one of macOS); tests
#                point it at a stand-in
#
# Steps, in order (each is printed before it runs):
#   1. check that the tools are there and that the installed app is not
#      running, before the long build, so that no running program has its
#      files replaced;
#   2. build the app into build/argus.noindex with app/scripts/bundle.sh
#      (one program for this Mac; ad hoc signature);
#   3. copy the app next to the old one under a temporary name and check its
#      signature there, so a failed copy never replaces a working app;
#   4. check once more that the app is not running, then put it in place (the
#      old app is moved aside first and deleted only when the new one is in
#      place; on a failure it is put back) and remove the quarantine mark;
#   5. tell Launch Services about it (only for the real ~/Applications), so
#      that Launchpad and Spotlight list it.
#
# Nothing here starts the app. --dry-run prints the steps and changes nothing
# (it never runs lsregister either).
set -eu

DRY=0
usage() {
	awk 'NR > 1 && /^#/ { sub(/^# ?/, ""); print; next } NR > 1 { exit }' "$0"
}
for arg in "$@"; do
	case "$arg" in
	--dry-run | -n) DRY=1 ;;
	-h | --help)
		usage
		exit 0
		;;
	*)
		echo "install-app.sh: unknown argument: $arg" >&2
		usage >&2
		exit 2
		;;
	esac
done

fail() {
	echo "install-app.sh: $*" >&2
	exit 1
}

sh_quote() {
	printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"
}

# Refuse when any program inside $target/Contents/MacOS/ is running.
# Distinguish the GUI app executable (which Cmd+Q quits) from a kept-running
# server or background process (which Cmd+Q cannot stop).
check_not_running() {
	when="$1"
	pgrep -f "$pattern" >/dev/null 2>&1 || return 0
	if pgrep -f "$app_pattern" >/dev/null 2>&1; then
		if [ "$when" = before ]; then
			fail "$app_name is running from $target: quit it (Cmd+Q) and run this again"
		fi
		fail "$app_name was started during the build: quit it (Cmd+Q) and run this again"
	fi
	stop_cmd="pkill -f $(sh_quote "$pattern")"
	if [ "$when" = before ]; then
		fail "a server or background process is still running from $target: stop it (for example: $stop_cmd) and run this again"
	fi
	fail "a server or background process from $target was started during the build: stop it (for example: $stop_cmd) and run this again"
}

cleanup() {
	rm -rf "$staged" 2>/dev/null || true
	if [ -e "$aside" ]; then
		if [ -e "$target" ]; then
			rm -rf "$aside" 2>/dev/null || true
		else
			mv "$aside" "$target" 2>/dev/null || true
		fi
	fi
}

pid_alive() {
	kill -0 "$1" 2>/dev/null || ps -p "$1" >/dev/null 2>&1
}

# Remove leftover hidden copies (.Argus.app.old.PID / .Argus.app.new.PID) left
# by earlier interrupted runs whose process no longer lives.
prune_leftovers() {
	for kind in old new; do
		prefix="$dir/.$app_name.app.$kind."
		for entry in "$prefix"*; do
			[ -e "$entry" ] || [ -L "$entry" ] || continue
			pid="${entry#"$prefix"}"
			case "$pid" in
			"" | *[!0-9]* | 0*) continue ;;
			esac
			if ! pid_alive "$pid"; then
				rm -rf "$entry" 2>/dev/null || true
			fi
		done
	done
}

[ -n "${HOME:-}" ] || fail "HOME is not set"

here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/.." && pwd)"
app_name="Argus"
built="$repo/build/argus.noindex/$app_name.app"
default_dir="$HOME/Applications"
dir="${APP_DIR:-$default_dir}"
case "$dir" in
/*) ;;
*) fail "APP_DIR must be an absolute path: $dir" ;;
esac
# All trailing slashes go: "//" is the root folder too.
while [ "${dir%/}" != "$dir" ]; do
	dir="${dir%/}"
done
[ -n "$dir" ] || fail "APP_DIR must not be the root folder"
target="$dir/$app_name.app"
staged="$dir/.$app_name.app.new.$$"
aside="$dir/.$app_name.app.old.$$"
lsregister="${LSREGISTER:-/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister}"

# The path of the app's programs as a pattern for pgrep (an extended regular
# expression): every character that means something in one is escaped.
# app_pattern matches only the GUI app executable, not a server or helper
# binary beside it in Contents/MacOS/.
pattern="$(printf '%s' "$target/Contents/MacOS/" | sed 's/[][\\.*^$+?(){}|]/\\&/g')"
app_pattern="${pattern}$(printf '%s' "$app_name" | sed 's/[][\\.*^$+?(){}|]/\\&/g')([[:space:]]|\$)"

if [ "$DRY" = 1 ]; then
	echo "dry run: nothing is built, copied or registered"
	run() { echo "would run: $*"; }
else
	[ "$(uname -s)" = "Darwin" ] || fail "this installs a macOS app and needs macOS"
	for tool in go clang ditto codesign xattr pgrep; do
		command -v "$tool" >/dev/null 2>&1 || fail "$tool is not installed (the Xcode command line tools and Go are needed)"
	done
	run() { "$@"; }
fi

echo "==> 1/5 check that $app_name is not running from $dir"
if [ "$DRY" = 1 ]; then
	echo "would run: pgrep -f '$pattern'"
else
	check_not_running before
fi

echo "==> 2/5 build the app into build/argus.noindex"
run env VERSION="${VERSION:-}" "$repo/app/scripts/bundle.sh"

echo "==> 3/5 copy the app to $staged and check its signature"
if [ "$DRY" = 1 ]; then
	echo "would run: mkdir -p '$dir'"
	echo "would run: ditto '$built' '$staged'"
	echo "would run: codesign --verify --deep --strict '$staged'"
else
	[ -d "$built" ] || fail "the build left no $built"
	mkdir -p "$dir"
	# On any exit the staged copy goes; an old app moved aside is deleted if
	# the new one is already in place, or put back if not. Ctrl-C and kill end
	# the script (status 1).
	trap 'cleanup' EXIT
	trap 'trap - EXIT; trap "" INT TERM; cleanup; exit 1' INT TERM
	rm -rf "$staged" "$aside"
	ditto "$built" "$staged"
	codesign --verify --deep --strict "$staged" || fail "the copy's signature does not verify"
fi

echo "==> 4/5 put it in place as $target"
if [ "$DRY" = 1 ]; then
	echo "would run: pgrep -f '$pattern' (again, right before the swap)"
	echo "would run: move the old app aside, move the copy in, delete the old app"
	echo "would run: xattr -dr com.apple.quarantine '$target'"
else
	# The build takes minutes: the app may have been started meanwhile.
	check_not_running during
	if [ -e "$target" ]; then
		mv "$target" "$aside" || fail "could not move the old app aside; it is left as it was"
	fi
	if ! mv "$staged" "$target"; then
		if [ -e "$aside" ]; then
			mv "$aside" "$target" || fail "could not put the new app in place, and the old one is at $aside"
		fi
		fail "could not put the new app in place; the old app is back"
	fi
	rm -rf "$aside"
	trap - EXIT INT TERM
	prune_leftovers
	# A locally built app has no quarantine mark; the command only makes sure.
	xattr -dr com.apple.quarantine "$target" 2>/dev/null || true
fi

echo "==> 5/5 register it with Launch Services"
if [ "$dir" != "$default_dir" ]; then
	echo "skipped: $dir is not ~/Applications, so the app is not added to Launchpad or Spotlight"
elif [ "$DRY" = 1 ]; then
	echo "would run: $lsregister -f '$target'"
elif [ -x "$lsregister" ]; then
	"$lsregister" -f "$target" || echo "could not register it; it still opens from Finder"
else
	echo "skipped: lsregister not found; the app still opens from Finder"
fi

echo
echo "installed: $target"
echo "open it from Finder (Applications in your home folder), Spotlight or Launchpad."
echo "The first time macOS may refuse it, as it has no Apple signature: see docs/DESKTOP.md."
