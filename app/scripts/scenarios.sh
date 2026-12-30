#!/bin/sh
# Runs the window's scenarios (drive/scenarios) in the test build: a window
# nobody sees, a server of its own on a free port with invented data, and
# throwaway folders for its home, the window's memory and Downloads. Needs a
# Mac with a login session.
#
#   app/scripts/scenarios.sh                        shell and clicks
#   app/scripts/scenarios.sh [NAME ...]             only those named:
#     shell          the window's own behaviour (with shell-again and bad-port)
#     clicks         built-in themes under Professional, and real slime clicks
#                    with a temporary synthetic theme pack
#     update         (not in the default run) test versions 0.1.0 to 0.3.0,
#                    signed with a key made for the run, update themselves
#                    from the run's own server (drive/scenarios/update)
#                    not in the default run: clicks-busy (at 220 % in a busy
#                    page), clicks-amid and clicks-theme (something happens
#                    between press and release)
#     NAME           drive/scenarios/NAME.txt, not in the default run:
#       behaviour    drag interact long-outage look own pages presses reach reacts
#                    same sharp sharp-pages sharp-slimes
#       pictures     compare outfits-compare docs-wait
#       Memory       map-theme
#       trackpad     trackpad
#       idle cost    idle-spin-professional-14 idle-spin-professional-25
#                    idle-spin-slimes-14 idle-spin-slimes-25
#                    idle idle-slimes idle-still causes causes-layers clock
#                    controls final groups layered many memory spike sweep
#                    tune ways
#       frame times  canvas frames live-pan many-canvas pan-both pointer
#                    perf-cards perf-causes perf-diagram-real perf-first
#                    perf-map perf-pages perf-scroll perf-zoom-25 perf-zoom-60
#       the drive    focus focus-early focus-named focus-start probe probe-gl
#
# Each run works in a new folder under build/argus.noindex and leaves only
# its pictures there, in out/; `make -C app clean` removes them.
set -eu

here="$(cd "$(dirname "$0")" && pwd)"
module="$(cd "$here/.." && pwd)"
repo="$(cd "$module/.." && pwd)"
build="$repo/build/argus.noindex"
app="$build/Argus test.app"
lsregister=/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister
unset ARGUS_UPSTREAM_PORT ARGUS_OWN_SERVER ARGUS_OWN_ARGS ARGUS_OWN_HOME ARGUS_COMPARE_PID ASYS_HOME

[ "$#" -gt 0 ] || set -- shell clicks
for name in "$@"; do
	# shell-again and bad-port are steps of shell, not runs of their own.
	case "$name" in
	shell | clicks | update) continue ;;
	shell-again | bad-port | */*) ;;
	*) [ ! -f "$module/drive/scenarios/$name.txt" ] || continue ;;
	esac
	echo "scenarios: no scenario named $name" >&2
	exit 2
done

mkdir -p "$build"
work="$(mktemp -d "$build/run.XXXXXX")"
temp="${TMPDIR:-/tmp}"
temp="${temp%/}"
synth_dir="$(mktemp -d "$temp/argus-synth-theme.XXXXXX")"
# A run leaves only its pictures: out/. MyGo keeps the file of a
# single-instance lock, and after a run that fails or takes too long its socket
# too, in the temporary folder, under a name made of the id and the app's name,
# which holds ARGUS_INSTANCE: they are removed here.
finish() {
	# -10814 says that the app was not listed; any other failure is told.
	if [ -e "$app" ] && ! said="$("$lsregister" -u "$app" 2>&1)"; then
		case "$said" in
		*-10814*) ;;
		*) echo "scenarios.sh: $app may still be registered: $said" >&2 ;;
		esac
	fi
	# An update's run has a copy of the app, which MyGo opens through Launch
	# Services, its key and its releases.
	if [ -e "$work/installed" ]; then
		pkill -f "$work/" || true
		said="$("$lsregister" -u "$work/installed/Argus test.app" 2>&1)" || true
	fi
	rm -rf "$work/keys" "$work/installed" "$work/releases" "$work/feed" "$work"/built-* "$module/build/update-${work##*/}"
	lock="$(printf 'io.github.noveliayuki.argus.test\nArgus test %s' "${work##*/}" | shasum -a 256 | cut -c1-12)"
	temp="${TMPDIR:-/tmp}"
	temp="${temp%/}"
	user="$(id -u)"
	for kind in lock sock; do
		rm -f "$temp/mygo-$user/$lock.$kind" "$temp/mygo-$user-$lock.$kind"
	done
	rm -rf "$work/agent-monitor" "$work/home" "$work/Downloads" "$work"/*.json "$work"/activity-log.jsonl* "$synth_dir"
}
trap finish EXIT
trap 'exit 1' INT TERM
mkdir "$work/out" "$work/home" "$work/Downloads"
echo old >"$work/Downloads/health"
cat >"$work/config.json" <<'JSON'
{"version": 1, "ui": {"theme": "light"}, "source": {"kind": "demo", "seed": 3},
 "bots": [{"id": "scout", "name": "Scout", "role": "builder"}]}
JSON
for theme in example default; do
	named=""
	if [ "$theme" = example ]; then
		named=', "theme": {"builtin": "example"}'
	fi
	cat >"$work/$theme.json" <<JSON
{"version": 1, "source": {"kind": "demo", "seed": 11}, "logo": {"outfits": true}$named,
 "bots": [{"id": "keeper", "name": "Keeper"}, {"id": "scribe", "name": "Scribe", "parent": "keeper"}, {"id": "runner", "name": "Runner", "parent": "scribe"}]}
JSON
done
# Minimal synthetic theme pack generated at runtime so slime clicks are tested
# without bundling slime art in the built-in themes.
mkdir -p "$synth_dir/items"
cat >"$synth_dir/items/badge.svg" <<'SVG'
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"><circle cx="60" cy="24" r="12" fill="#e3b341"/></svg>
SVG
cat >"$synth_dir/items/cap.svg" <<'SVG'
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"><circle cx="60" cy="26" r="11" fill="var(--project)"/></svg>
SVG
cat >"$synth_dir/items/drink.svg" <<'SVG'
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"><g class="t-cup"><circle cx="96" cy="80" r="11" fill="#e3b341"/></g></svg>
SVG
cat >"$synth_dir/items/lamp.svg" <<'SVG'
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"><circle cx="96" cy="74" r="11" fill="#f6c453"/></svg>
SVG
cat >"$synth_dir/theme.json" <<'JSON'
{
  "format": "agent-monitor-theme/1",
  "name": "Synth",
  "items": {
    "badge": {"label": "Badge", "kind": "worn", "parts": [{"drawing": "items/badge.svg"}]},
    "cap": {"label": "Cap", "kind": "worn", "parts": [{"drawing": "items/cap.svg"}]}
  },
  "aliases": {},
  "looks": {
    "roles": [{"words": ["builder", "worker"], "item": "badge"}],
    "markers": [],
    "top": "cap",
    "emblems": ["badge"]
  },
  "logo": {
    "item": "badge",
    "outfits": {
      "cloudy": {"label": "Cloudy", "worn": [{"name": "cap", "drawing": "items/cap.svg", "origin": [60, 24]}]},
      "rain": {"label": "Rain", "worn": [{"name": "cap", "drawing": "items/cap.svg", "origin": [60, 24]}]},
      "sunny": {"label": "Sunny", "props": [{"name": "drink", "drawing": "items/drink.svg", "origin": [96, 80]}]},
      "night": {"label": "Night", "props": [{"name": "lamp", "drawing": "items/lamp.svg", "origin": [96, 74]}]}
    },
    "props": {
      "drink": {"outfit": "sunny", "part": "drink", "tip": "Take a sip", "hit": [82, 66, 28, 28], "ms": 1700, "drink": {"carry": "t-cup", "touch": [96, 72]}},
      "lamp": {"outfit": "night", "part": "lamp", "tip": "Turn off", "tipOff": "Turn on", "switch": true, "initial": "on", "hit": [82, 60, 28, 28]}
    }
  }
}
JSON
cat >"$work/synth.json" <<JSON
{"version": 1, "source": {"kind": "demo", "seed": 11}, "logo": {"outfits": true}, "theme": {"dir": "$synth_dir"},
 "bots": [{"id": "keeper", "name": "Keeper"}, {"id": "scribe", "name": "Scribe", "parent": "keeper"}, {"id": "runner", "name": "Runner", "parent": "scribe"}]}
JSON

go -C "$repo" build -o "$work/agent-monitor" ./cmd/agent-monitor
"$here/bundle.sh" --test

# The window's memory of the run at hand.
window="$work/window.json"

# run <scenario> [NAME=value...]: the app and what it starts get the run's
# home, both as HOME and as the home Cocoa and WebKit ask for.
run() {
	scenario="$1"
	shift
	echo "== $scenario"
	env "$@" HOME="$work/home" CFFIXED_USER_HOME="$work/home" ARGUS_SCENARIO="$module/drive/scenarios/$scenario" ARGUS_OUT="$work/out" \
		ARGUS_WINDOW_FILE="$window" ARGUS_DOWNLOADS="$work/Downloads" \
		ARGUS_INSTANCE="${work##*/}" \
		"$app/Contents/MacOS/Argus test" ${argument:+"$argument"}
}
# What a step hands the app on its command line.
argument=

# with_server <scenario> [ARGS]: the arguments are split at spaces, so they are
# given from inside the folder.
with_server() {
	run "$1" ARGUS_OWN_SERVER="$work/agent-monitor" \
		ARGUS_OWN_ARGS="${2:--config config.json}" ARGUS_OWN_HOME="$work/home"
}

# clicks: built-in empty themes are checked under Professional, and real slime
# clicks are checked with the temporary synthetic theme pack, each in a window
# that remembers nothing from the runs before it.
clicks() {
	status=0
	for theme in example default; do
		window="$work/window-$theme.json"
		log="$work/out/clicks-$theme.log"
		code=0
		with_server clicks-pro.txt "-config $theme.json" >"$log" 2>&1 || code=$?
		grep -E 'FAIL|not clicked|took too long|expectation' "$log" || true
		echo "clicks, the $theme theme (Professional): $(grep -c ' ok ' "$log" || true) ok, exit $code ($log)"
		[ "$code" = 0 ] || status=1
	done
	window="$work/window-synth.json"
	log="$work/out/clicks-synth.log"
	code=0
	with_server clicks.txt "-config synth.json" >"$log" 2>&1 || code=$?
	grep -E 'FAIL|not clicked|took too long|expectation' "$log" || true
	echo "clicks, the synthetic theme: $(grep -c ' ok ' "$log" || true) ok, exit $code ($log)"
	[ "$code" = 0 ] || status=1
	window="$work/window.json"
	return "$status"
}

# release VERSION [LDFLAGS]: a test build of that version with updates, signed
# with the run's key ($keys), its release left in releases/VERSION ($name, when
# set, in place of VERSION). Its project is
# drive/mygo.json's, with the version and the key. go builds a package of a
# module only from inside it, so the project is under the app's ignored build/.
release() {
	as="${name_of_release:-$1}"
	project="$module/build/update-${work##*/}/p-$as"
	out="$work/built-$as"
	mkdir -p "$project" "$work/releases/$as"
	cat >"$project/mygo.json" <<JSON
{"name": "Argus test", "slug": "argus-test", "main": "../../..",
 "identifier": "io.github.noveliayuki.argus.test", "version": "$1",
 "icon": "../../../resources/icon.png",
 "macos": {"icon": "../../../resources/AppIcon.icns", "minimumSystemVersion": "13.0",
  "signCommand": "sh '$here/finish.sh' %1",
  "infoPlist": {"CFBundleIconFile": "AppIcon", "NSAppTransportSecurity": {"NSAllowsLocalNetworking": true}, "LSUIElement": true}},
 "updates": {"publicKey": "$(cat "$keys/mygo-update.pub")", "url": "https://127.0.0.1:1/updates",
  "changelog": "../CHANGELOG.md", "deltas": 0}}
JSON
	GOFLAGS=-tags=drive MYGO_LDFLAGS="${2:-}" CGO_ENABLED=1 \
		CGO_CFLAGS="-mmacosx-version-min=13.0" CGO_LDFLAGS="-mmacosx-version-min=13.0" \
		MYGO_UPDATER_PRIVATE_KEY="$(cat "$keys/mygo-update.key")" \
		go -C "$module" tool mygo build -skip-dmg -o "$out" "$project" >"$work/out/build-$as.log" 2>&1 ||
		{
			cat "$work/out/build-$as.log" >&2
			return 1
		}
	cp "$out"/darwin-*/*.tar.gz "$out"/darwin-*/update-darwin-*.json "$work/releases/$as/"
}

# installed: the version of the run's installed copy, which for a moment after
# the app has quit for an update is not there to be read.
installed() {
	plutil -extract CFBundleShortVersionString raw -o - "$work/installed/Argus test.app/Contents/Info.plist" 2>/dev/null ||
		echo "a copy being swapped"
}

# feed VERSION: the run's server offers that release alone.
feed() {
	rm -rf "$work/feed"
	mkdir "$work/feed"
	cp "$work/releases/$1"/* "$work/feed/"
}

# step NAME: runs drive/scenarios/update/NAME.txt in the installed copy,
# against a server of its own that serves the feed.
step() {
	with_server "update/$1.txt" "-config update.json" >"$work/out/update-$1.log" 2>&1 || {
		cat "$work/out/update-$1.log" >&2
		echo "scenarios.sh: update/$1 failed" >&2
		exit 1
	}
	grep -E 'FAIL|TIMED OUT' "$work/out/update-$1.log" && exit 1
	echo "ok update/$1: $(grep -c ' ok ' "$work/out/update-$1.log") expectations, on $(installed)"
}

# reopened VERSION: after an update the app is installed and opened again, as
# that version; it says so beside its bundle and ends.
reopened() {
	n=0
	until [ "$(cat "$work/installed/reopened" 2>/dev/null)" = "$1" ]; do
		n=$((n + 1))
		if [ "$n" -gt 300 ]; then
			echo "scenarios.sh: not opened again as $1 (installed: $(installed))" >&2
			exit 1
		fi
		sleep 0.1
	done
	rm -f "$work/installed/reopened"
	if [ "$(installed)" != "$1" ]; then
		echo "scenarios.sh: installed is $(installed), not $1" >&2
		exit 1
	fi
	echo "ok installed and opened again as $1"
}

# from VERSION: a fresh installed copy of that version, which remembers nothing.
from() {
	rm -rf "$work/installed" "$work/home"
	mkdir "$work/installed" "$work/home"
	cp -R "$work/built-$1"/darwin-*/"Argus test.app" "$work/installed/"
}

updates() {
	go -C "$module" tool mygo keygen -o "$work/keys" >/dev/null
	mkdir -p "$module/build/update-${work##*/}"
	cat >"$module/build/update-${work##*/}/CHANGELOG.md" <<'LOG'
# Changelog

## [0.3.0] - 2031-03-04

- A thing that does not start.

## [0.2.1] - 2031-03-03

- The newest thing.

## [0.2.0] - 2031-03-02

### Added

- A second thing, with **bold** words and `code`.

## [0.1.0] - 2031-03-01

- The first thing.
LOG
	keys="$work/keys"
	name_of_release=
	release 0.1.0
	release 0.2.0
	release 0.2.1
	release 0.3.0 "-X main.panicsAtStart=1"
	# 0.2.1 signed with another key.
	go -C "$module" tool mygo keygen -o "$work/keys/other" >/dev/null
	keys="$work/keys/other"
	name_of_release=wrongkey
	release 0.2.1
	keys="$work/keys"
	name_of_release=
	# 0.2.1 with one byte of its archive turned over: the size the manifest
	# says, so that only the signature can tell.
	mkdir "$work/releases/changed"
	cp "$work/releases/0.2.1"/* "$work/releases/changed/"
	for archive in "$work/releases/changed"/*.tar.gz; do
		size="$(wc -c <"$archive")"
		at=$((size / 2))
		byte="$(dd if="$archive" bs=1 skip="$at" count=1 2>/dev/null | od -An -tu1 | tr -d ' ')"
		printf "\\$(printf '%03o' $((byte ^ 255)))" | dd of="$archive" bs=1 seek="$at" conv=notrunc 2>/dev/null
		[ "$(wc -c <"$archive")" -eq "$size" ] && ! cmp -s "$archive" "$work/releases/0.2.1/${archive##*/}" || {
			echo "scenarios.sh: the changed archive is not changed in place" >&2
			exit 1
		}
	done
	printf '{"version": 1, "source": {"kind": "demo", "seed": 3}, "bots": [{"id": "scout", "name": "Scout"}], "updates": {"dir": "%s"}}\n' "$work/feed" >"$work/update.json"
	app="$work/installed/Argus test.app"
	export ARGUS_RELEASES="$work/releases" ARGUS_FEED="$work/feed"

	# No releases folder: that could not be checked, one line in the log each
	# time.
	from 0.1.0
	rm -rf "$work/feed"
	step unchecked
	grep -q 'updates were not checked: .*the monitor answers 404' "$work/out/update-unchecked.log" || {
		echo "scenarios.sh: the check without a folder was not logged" >&2
		exit 1
	}

	# A feed without a manifest, as before the first release.
	from 0.1.0
	mkdir "$work/feed"
	step unreleased
	! grep -q 'updates were not checked' "$work/out/update-unreleased.log" || {
		echo "scenarios.sh: a feed without a release counted as not checked" >&2
		exit 1
	}

	# The manifest goes while its version is offered.
	from 0.1.0
	feed 0.2.0
	step kept
	reopened 0.2.0

	from 0.1.0
	feed 0.2.0
	step later
	[ "$(installed)" = 0.1.0 ] || exit 1

	from 0.1.0
	feed 0.2.0
	step pages
	grep -E 'popup .* over' "$work/out/update-pages.log" || true

	from 0.1.0
	feed 0.2.0
	step newer
	reopened 0.2.1

	from 0.1.0
	feed 0.2.0
	step once
	reopened 0.2.0

	feed 0.2.0
	step refused
	[ "$(installed)" = 0.2.0 ] || exit 1
	# Both were refused by the signature, not by their size or anything else.
	said="$(grep -c "version 0.2.1 was not installed: .*not signed with the app's key" "$work/out/update-refused.log" || true)"
	[ "$said" = 2 ] || {
		echo "scenarios.sh: $said refusals by the signature, not 2" >&2
		exit 1
	}
	echo "ok the changed archive and the other key were refused by the signature"

	feed 0.2.0
	step fails
	reopened 0.3.0
	# 0.3.0 panics at its start; the start after that puts 0.2.0 back. Neither
	# has a server, which an exit like these would leave running.
	code=0
	run update/quit.txt >"$work/out/update-ends.log" 2>&1 || code=$?
	[ "$code" != 0 ] || { echo "scenarios.sh: 0.3.0 did not end" >&2; exit 1; }
	argument=--argus-restores
	run update/quit.txt >"$work/out/update-restores.log" 2>&1 || true
	argument=
	reopened 0.2.0
	echo "ok 0.3.0 panicked at its start and 0.2.0 was put back"
	step back
	app="$build/Argus test.app"
}

# The app refuses to start with two homes. No scenario is named, so it opens
# no window either way.
refused="$(env HOME="$work/out" CFFIXED_USER_HOME="$work/home" "$app/Contents/MacOS/Argus test" 2>&1)" && refused="it ran: $refused"
case "$refused" in
*"a folder of its own"*) echo "ok refused without a home of its own" ;;
*)
	echo "scenarios.sh: not refused: $refused" >&2
	exit 1
	;;
esac

cd "$work"
failed=0
for name in "$@"; do
	# Each name starts afresh: what a page or the window stored in one, the
	# look or the size, is not the next one's.
	rm -rf "$work/home" "$work/window.json"
	mkdir "$work/home"
	case "$name" in
	update) updates ;;
	shell)
		with_server shell.txt
		# It quit during a download: looked at again now that the app is gone.
		left="$(ls -A "$work/Downloads" | tr '\n' '|')"
		if [ "$left" != "health|health (2)|health (3)|" ]; then
			echo "scenarios.sh: after quitting during a download: $left" >&2
			exit 1
		fi
		with_server shell-again.txt
		run bad-port.txt ARGUS_UPSTREAM_PORT=x
		;;
	clicks) clicks || failed=1 ;;
	clicks-busy | clicks-amid | clicks-theme) with_server "$name.txt" "-config synth.json" ;;
	# Twenty starts, the later ones with the window's place kept.
	focus-start)
		n=0
		while [ "$n" -lt 20 ]; do
			with_server "$name.txt" "-example studio -no-containers" || failed=1
			n=$((n + 1))
		done
		;;
	# A first start, then one with the window's place kept from it.
	focus)
		with_server focus.txt "-example studio -no-containers"
		with_server focus.txt "-example studio -no-containers"
		;;
	# Slime interactions and logo outfits with the synthetic theme pack.
	interact | outfits-compare | reacts | same) with_server "$name.txt" "-config synth.json" ;;
	*) with_server "$name.txt" "-example studio -no-containers" ;;
	esac
done
[ "$failed" = 0 ] || exit 1
echo "scenarios: all expectations held (pictures in $work/out)"
