#!/bin/sh
# Runs a command once for each local time of day given, each time with TZ
# set to a time zone in which it is about that time right now, so that the
# program, the tests, Node and Chrome all see the same moved local clock
# (and, near midnight, another date). It proves that the checks do not
# depend on the time of day, the date or the time zone of the machine.
#
#   scripts/at-times.sh [HH:MM ...] -- command [args...]
#   scripts/at-times.sh 03:00 12:00 22:30 -- make check browser-check
#
# Without times it uses 03:00, 12:00 and 22:30. It picks, among time zones
# with whole, half and quarter hour offsets (some with summer time), the
# one whose local time is nearest to each wanted time, runs the command
# with TZ set to it, and exits non-zero when any run failed.
set -u

times=""
while [ $# -gt 0 ] && [ "$1" != "--" ]; do
	times="$times $1"
	shift
done
if [ $# -lt 2 ] || [ "$1" != "--" ]; then
	echo "usage: $0 [HH:MM ...] -- command [args...]" >&2
	exit 2
fi
shift
[ -n "$times" ] || times="03:00 12:00 22:30"

zones="Etc/GMT+12 Etc/GMT+11 Pacific/Honolulu Pacific/Marquesas America/Anchorage Etc/GMT+9 America/Los_Angeles
Etc/GMT+8 Etc/GMT+7 America/Chicago Etc/GMT+6 America/New_York Etc/GMT+5 Etc/GMT+4 America/St_Johns Etc/GMT+3
America/Sao_Paulo Etc/GMT+2 Atlantic/Azores Etc/GMT+1 UTC Europe/London Europe/Berlin Etc/GMT-1 Etc/GMT-2 Europe/Athens
Etc/GMT-3 Asia/Tehran Etc/GMT-4 Asia/Kabul Etc/GMT-5 Asia/Kolkata Asia/Kathmandu Etc/GMT-6 Asia/Yangon Etc/GMT-7
Etc/GMT-8 Australia/Eucla Etc/GMT-9 Australia/Darwin Australia/Adelaide Etc/GMT-10 Australia/Sydney Australia/Lord_Howe
Etc/GMT-11 Etc/GMT-12 Pacific/Auckland Pacific/Chatham Etc/GMT-13 Etc/GMT-14"

# HH:MM -> minutes after midnight (leading zeros dropped: no octal).
minutes() {
	echo $(($(echo "$1" | cut -c1-2 | sed 's/^0//') * 60 + $(echo "$1" | cut -c4-5 | sed 's/^0//')))
}

failed=""
for want in $times; do
	case "$want" in
	[0-2][0-9]:[0-5][0-9]) ;;
	*)
		echo "at-times: $want is not HH:MM" >&2
		exit 2
		;;
	esac
	target=$(minutes "$want")
	best=""
	bestd=10000
	for z in $zones; do
		now=$(minutes "$(TZ=$z date +%H:%M)")
		d=$((now - target))
		[ $d -lt 0 ] && d=$((-d))
		[ $d -gt 720 ] && d=$((1440 - d))
		if [ $d -lt $bestd ]; then
			bestd=$d
			best=$z
		fi
	done
	echo "== at $want: TZ=$best (there it is $(TZ=$best date '+%a %d %b %H:%M %Z')): $*"
	if TZ=$best "$@"; then
		echo "== at $want (TZ=$best): passed"
	else
		echo "== at $want (TZ=$best): FAILED"
		failed="$failed $want"
	fi
done
if [ -n "$failed" ]; then
	echo "at-times: failed at$failed"
	exit 1
fi
echo "at-times: passed at every time ($times )"
