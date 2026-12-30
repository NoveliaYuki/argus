#!/bin/sh
# Scans the repository for forbidden terms (names of a real team, personal
# paths, e-mail addresses, host names, ...).
#
#   scripts/scan-forbidden.sh [--repo DIR] [--tree-only] [TERMS_FILE]
#
# The terms come from a file OUTSIDE the repository, given as the argument
# or in AGENT_MONITOR_FORBIDDEN_TERMS: one term per line, matched as plain
# text without regard to case; blank lines and lines starting with # are
# ignored.
#
# It scans
#   - the working tree: tracked files and untracked files that are not
#     ignored, their contents and their names;
#   - the whole git history: every file version reachable from any ref or
#     the reflog, every commit message and author/committer, and ref names
#     (left out with --tree-only, as the privacy check in `make check` does).
#
# Every hit is printed as a place (file and line, or commit), never with the
# matching text, and the term list itself is never printed. Exit status: 0
# when nothing was found, 1 on any hit, 2 when the scan could not run.
set -eu

REPO=""
TREE_ONLY=0
TERMS="${AGENT_MONITOR_FORBIDDEN_TERMS:-}"

usage() {
	# The comment block at the top of this file, without the "#".
	awk 'NR > 1 && /^#/ { sub(/^# ?/, ""); print; next } NR > 1 { exit }' "$0"
}

while [ $# -gt 0 ]; do
	case "$1" in
	--repo)
		[ $# -ge 2 ] || { echo "scan-forbidden: --repo needs a folder" >&2; exit 2; }
		REPO="$2"
		shift 2
		;;
	--tree-only)
		TREE_ONLY=1
		shift
		;;
	-h | --help)
		usage
		exit 0
		;;
	-*)
		echo "scan-forbidden: unknown option: $1" >&2
		exit 2
		;;
	*)
		TERMS="$1"
		shift
		;;
	esac
done

if [ -z "$REPO" ]; then
	REPO="$(cd "$(dirname "$0")/.." && pwd)"
fi
REPO="$(cd "$REPO" && git rev-parse --show-toplevel 2>/dev/null)" || {
	echo "scan-forbidden: not a git repository" >&2
	exit 2
}

# A leading "~/" (not expanded by every shell in "TERMS=~/...") means home.
case "$TERMS" in
"~/"*) TERMS="$HOME/${TERMS#??}" ;;
esac
if [ -z "$TERMS" ]; then
	echo "scan-forbidden: give the terms file as the argument or in AGENT_MONITOR_FORBIDDEN_TERMS" >&2
	exit 2
fi
if [ ! -f "$TERMS" ] || [ ! -r "$TERMS" ]; then
	echo "scan-forbidden: cannot read the terms file" >&2
	exit 2
fi
TERMS_ABS="$(cd "$(dirname "$TERMS")" && pwd -P)/$(basename "$TERMS")"
REPO_REAL="$(cd "$REPO" && pwd -P)"
case "$TERMS_ABS" in
"$REPO_REAL"/*)
	echo "scan-forbidden: the terms file must live outside the repository" >&2
	exit 2
	;;
esac

WORK="$(mktemp -d "${TMPDIR:-/tmp}/scan-forbidden.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT INT TERM
LIST="$WORK/terms"
# Clean list: no carriage returns, no surrounding blanks, no comments, no
# empty lines (an empty pattern would match everything).
tr -d '\r' <"$TERMS" | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' | grep -v -e '^#' -e '^$' >"$LIST" || true
COUNT="$(wc -l <"$LIST" | tr -d ' ')"
if [ "$COUNT" -eq 0 ]; then
	echo "scan-forbidden: the terms file holds no terms; a scan for nothing proves nothing" >&2
	exit 2
fi

HITS="$WORK/hits"
: >"$HITS"
hit() {
	printf '%s\n' "$*" >>"$HITS"
}

# mask prints its input with every term replaced by *** (for names that
# must be shown, such as a file name), case-insensitively.
mask() {
	awk -v list="$LIST" '
		BEGIN { while ((getline t < list) > 0) terms[++n] = tolower(t) }
		{
			line = $0
			for (i = 1; i <= n; i++) {
				out = ""; rest = line
				while ((p = index(tolower(rest), terms[i])) > 0) {
					out = out substr(rest, 1, p - 1) "***"
					rest = substr(rest, p + length(terms[i]))
				}
				line = out rest
			}
			print line
		}'
}

# lines prints the numbers of the lines of standard input that hold a term.
lines() {
	LC_ALL=C grep -n -I -i -F -f "$LIST" 2>/dev/null | cut -d: -f1 | tr '\n' ' ' | sed 's/ $//'
}

cd "$REPO"

# 1. The working tree: contents and names.
files=0
git ls-files -z --cached --others --exclude-standard >"$WORK/files"
tr '\0' '\n' <"$WORK/files" | while IFS= read -r f; do
	[ -f "$f" ] || continue
	n="$(lines <"$f")"
	if [ -n "$n" ]; then
		hit "tree: $(printf '%s' "$f" | mask): line $n"
	fi
done
tr '\0' '\n' <"$WORK/files" | LC_ALL=C grep -i -F -f "$LIST" | mask | while IFS= read -r f; do
	hit "tree: a file name holds a forbidden term: $f"
done
files="$(tr '\0' '\n' <"$WORK/files" | grep -c . || true)"

if [ "$TREE_ONLY" -eq 1 ]; then
	found="$(grep -c . "$HITS" || true)"
	if [ "$found" -gt 0 ]; then
		cat "$HITS"
		echo "scan-forbidden: $found place(s) in the working tree hold forbidden terms ($COUNT terms; $files files scanned; history not scanned)." >&2
		exit 1
	fi
	echo "scan-forbidden: working tree clean ($COUNT terms; $files files scanned; history not scanned)."
	exit 0
fi

# 2. History: every file version, once per blob.
blobs=0
git rev-list --all --reflog --objects >"$WORK/objects" 2>/dev/null || git rev-list --all --objects >"$WORK/objects"
cut -d' ' -f1 "$WORK/objects" | git cat-file --batch-check='%(objectname) %(objecttype)' | awk '$2 == "blob" { print $1 }' | sort -u >"$WORK/blobs"
blobs="$(wc -l <"$WORK/blobs" | tr -d ' ')"
# The first path each blob was seen under.
awk 'NF >= 2 { sha = $1; $1 = ""; sub(/^ /, ""); if (!(sha in seen)) { seen[sha] = 1; print sha " " $0 } }' "$WORK/objects" >"$WORK/paths"
while IFS= read -r b; do
	n="$(git cat-file blob "$b" | lines)"
	if [ -n "$n" ]; then
		p="$(awk -v b="$b" '$1 == b { $1 = ""; sub(/^ /, ""); print; exit }' "$WORK/paths")"
		short="$(printf '%s' "$b" | cut -c1-12)"
		hit "history: $(printf '%s' "${p:-?}" | mask) (version $short): line $n"
	fi
done <"$WORK/blobs"
# Paths that ever existed.
cut -d' ' -f2- "$WORK/paths" | sort -u | LC_ALL=C grep -i -F -f "$LIST" | mask | while IFS= read -r p; do
	hit "history: a file name holds a forbidden term: $p"
done

# 3. Commit messages, authors and committers.
commits=0
git rev-list --all --reflog >"$WORK/commits" 2>/dev/null || git rev-list --all >"$WORK/commits"
sort -u "$WORK/commits" -o "$WORK/commits"
commits="$(wc -l <"$WORK/commits" | tr -d ' ')"
while IFS= read -r c; do
	if git cat-file commit "$c" | LC_ALL=C grep -q -i -F -f "$LIST"; then
		hit "history: commit $(printf '%s' "$c" | cut -c1-12): message, author or committer holds a forbidden term"
	fi
done <"$WORK/commits"

# 4. Ref names (branches, tags).
git for-each-ref --format='%(refname)' | LC_ALL=C grep -i -F -f "$LIST" | mask | while IFS= read -r r; do
	hit "refs: a ref name holds a forbidden term: $r"
done

found="$(grep -c . "$HITS" || true)"
if [ "$found" -gt 0 ]; then
	cat "$HITS"
	echo "scan-forbidden: $found place(s) hold forbidden terms ($COUNT terms; $files files, $commits commits, $blobs file versions scanned)." >&2
	exit 1
fi
echo "scan-forbidden: clean ($COUNT terms; $files files, $commits commits, $blobs file versions scanned)."
