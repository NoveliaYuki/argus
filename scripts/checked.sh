#!/bin/sh
# Records which commits `make check` passed on, for app/scripts/release.sh.
# The record is in the repository's common git folder, so every worktree sees
# it: argus-checked/<commit>. The newest 20 are kept.
#
#   scripts/checked.sh begin    before the gates: notes a clean commit
#   scripts/checked.sh end      after them: records it, if it is still clean
set -eu

repo="$(cd "$(dirname "$0")/.." && pwd)"
begun="$repo/build/check-begun"

# clean_commit prints the commit checked out, or nothing when the checkout
# holds anything that is not in it.
clean_commit() {
	changes="$(git -C "$repo" status --porcelain --untracked-files=normal 2>/dev/null)" || return 0
	[ -z "$changes" ] || return 0
	git -C "$repo" rev-parse --verify HEAD 2>/dev/null || true
}

case "${1:-}" in
begin)
	mkdir -p "$repo/build"
	clean_commit >"$begun"
	;;
end)
	was="$(cat "$begun" 2>/dev/null || true)"
	rm -f "$begun"
	now="$(clean_commit)"
	if [ -z "$was" ] || [ "$was" != "$now" ]; then
		echo "check: no record for a release: the checkout was not one clean commit throughout"
		exit 0
	fi
	records="$(cd "$repo" && cd "$(git rev-parse --git-common-dir)" && pwd)/argus-checked"
	mkdir -p "$records"
	: >"$records/$now"
	# shellcheck disable=SC2012 # the names are commit ids
	ls -t "$records" | tail -n +21 | while read -r old; do rm -f "$records/$old"; done
	echo "check: recorded $now as checked"
	;;
*)
	echo "usage: scripts/checked.sh begin|end" >&2
	exit 2
	;;
esac
