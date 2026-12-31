#!/bin/sh
# Privacy check of the working tree, part of `make check`: nothing of a
# private theme pack and no forbidden term may be in the repository.
#
#   scripts/privacy-check.sh [--repo DIR]
#
# Its inputs come only from the environment, both outside the repository:
#   AGENT_MONITOR_PRIVATE_THEME    a private theme pack folder
#   AGENT_MONITOR_FORBIDDEN_TERMS  a term list (see scan-forbidden.sh)
# With neither set it says in one line that it is skipped, and passes.
# `make check` also takes them from an optional local.mk in the repository
# folder (see the Makefile). When that file exists it must hold only those
# two settings (blank lines and # comments aside) and git must ignore it;
# otherwise the check refuses to run (it names only the line).
#
# It scans the working tree: tracked files and untracked files that are
# not ignored, their contents and (for terms) their names. The git history
# is scanned separately, by hand (scripts/scan-forbidden.sh). It fails when
# a file of the repository
#   - has the same content as a file of the private pack (its .git folder
#     and empty files left out),
#   - holds the path data (d="...", 40 characters or more) of one of the
#     pack's drawings, also when it is spread over other lines,
#   - holds a line of 40 or more characters of one of the pack's .json or
#     .css files (surrounding spaces left out),
#   - or holds a forbidden term (scan-forbidden.sh --tree-only).
#
# It prints places only ("tree: docs/x.md: line 12"), never the matching
# text, the private pack's file names or contents, or the terms. Exit
# status: 0 clean (or skipped), 1 on any hit, 2 when it cannot run (for
# example a pack folder or term list inside the repository).
set -eu

REPO=""
while [ $# -gt 0 ]; do
	case "$1" in
	--repo)
		[ $# -ge 2 ] || { echo "privacy-check: --repo needs a folder" >&2; exit 2; }
		REPO="$2"
		shift 2
		;;
	-h | --help)
		awk 'NR > 1 && /^#/ { sub(/^# ?/, ""); print; next } NR > 1 { exit }' "$0"
		exit 0
		;;
	*)
		echo "privacy-check: unknown argument: $1 (the inputs come from the environment)" >&2
		exit 2
		;;
	esac
done

SCRIPTS="$(cd "$(dirname "$0")" && pwd)"

# local.mk names private places of this machine: only the two paths, and
# never published.
LOCAL_DIR="${REPO:-$SCRIPTS/..}"
if [ -f "$LOCAL_DIR/local.mk" ]; then
	bad="$(tr -d '\r' <"$LOCAL_DIR/local.mk" | awk '
		/^[ \t]*$/ || /^[ \t]*#/ { next }
		/^[ \t]*AGENT_MONITOR_(PRIVATE_THEME|FORBIDDEN_TERMS)[ \t]*[:?]?=[ \t]*[^ \t$\\;#][^$\\;#]*$/ { next }
		{ print NR; exit }')"
	if [ -n "$bad" ]; then
		echo "privacy-check: local.mk may hold only the two paths (AGENT_MONITOR_PRIVATE_THEME = ... and AGENT_MONITOR_FORBIDDEN_TERMS = ...); line $bad is something else" >&2
		exit 2
	fi
	if (cd "$LOCAL_DIR" && git ls-files --error-unmatch local.mk >/dev/null 2>&1); then
		echo "privacy-check: local.mk is tracked by git; remove it from the index (git rm --cached local.mk)" >&2
		exit 2
	fi
	if ! (cd "$LOCAL_DIR" && git check-ignore -q local.mk); then
		echo "privacy-check: git does not ignore local.mk; add /local.mk to .gitignore" >&2
		exit 2
	fi
fi

PACK="${AGENT_MONITOR_PRIVATE_THEME:-}"
TERMS="${AGENT_MONITOR_FORBIDDEN_TERMS:-}"
case "$PACK" in
"~/"*) PACK="$HOME/${PACK#??}" ;;
esac
case "$TERMS" in
"~/"*) TERMS="$HOME/${TERMS#??}" ;;
esac

if [ -z "$PACK" ] && [ -z "$TERMS" ]; then
	echo "privacy check skipped: AGENT_MONITOR_PRIVATE_THEME and AGENT_MONITOR_FORBIDDEN_TERMS are not set (a private theme pack folder and a term list, both outside the repository)"
	exit 0
fi

if [ -z "$REPO" ]; then
	REPO="$SCRIPTS/.."
fi
REPO="$(cd "$REPO" && git rev-parse --show-toplevel 2>/dev/null)" || {
	echo "privacy-check: not a git repository" >&2
	exit 2
}
REPO_REAL="$(cd "$REPO" && pwd -P)"

STATUS=0
note() {
	# The worst exit status wins: 2 (cannot run) over 1 (hits) over 0.
	if [ "$1" -eq 2 ] || { [ "$1" -eq 1 ] && [ "$STATUS" -ne 2 ]; }; then
		STATUS=$1
	fi
}

# 1. Forbidden terms in the working tree.
if [ -n "$TERMS" ]; then
	code=0
	"$SCRIPTS/scan-forbidden.sh" --tree-only --repo "$REPO" "$TERMS" || code=$?
	note "$code"
else
	echo "privacy check: no term list (AGENT_MONITOR_FORBIDDEN_TERMS is not set), so terms are not scanned"
fi

# 2. The private theme pack.
if [ -z "$PACK" ]; then
	echo "privacy check: no private theme (AGENT_MONITOR_PRIVATE_THEME is not set), so no theme files are compared"
	exit "$STATUS"
fi
if [ ! -d "$PACK" ] || [ ! -r "$PACK" ]; then
	echo "privacy-check: cannot read the private theme folder (AGENT_MONITOR_PRIVATE_THEME)" >&2
	exit 2
fi
PACK_REAL="$(cd "$PACK" && pwd -P)"
case "$PACK_REAL/" in
"$REPO_REAL"/*)
	echo "privacy-check: the private theme folder must live outside the repository" >&2
	exit 2
	;;
esac
case "$REPO_REAL/" in
"$PACK_REAL"/*)
	echo "privacy-check: the private theme folder must not contain the repository" >&2
	exit 2
	;;
esac

WORK="$(mktemp -d "${TMPDIR:-/tmp}/privacy-check.XXXXXX")"
# One work folder per run, removed only when this run ends. A signal must
# END the run (a trap that only cleans up lets a shell go on running with
# its work folder gone: the hits file is then missing and the count empty).
trap 'rm -rf "$WORK"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# The private files, without the pack's own git folder.
find "$PACK_REAL" -name .git -prune -o -type f -print >"$WORK/private"
private="$(grep -c . "$WORK/private" || true)"
private="${private:-0}"

# Contents to look for (kept in the work folder only, never printed):
#   same   - the git object ids of the non-empty private files;
#   lines  - every line of 40 or more characters (spaces around it left
#            out) of a .json or .css file, and of a drawing's path data;
#   flat   - each drawing's path data of 40 or more characters with every
#            run of white space made one space (for copies wrapped
#            differently).
: >"$WORK/same"
: >"$WORK/lines"
: >"$WORK/flat"
while IFS= read -r f; do
	[ -s "$f" ] || continue
	git hash-object --no-filters -- "$f" >>"$WORK/same"
	case "$f" in
	*.json | *.css | *.JSON | *.CSS)
		# The two @media rules the format allows say nothing private, and
		# every stylesheet may hold them.
		tr -d '\r' <"$f" | awk '
			{ sub(/^[[:space:]]+/, ""); sub(/[[:space:]]+$/, "") }
			/^@media[[:space:]]*\([[:space:]]*prefers-reduced-motion[[:space:]]*:[[:space:]]*(reduce|no-preference)[[:space:]]*\)[[:space:]]*\{?$/ { next }
			length($0) >= 40 { print }' >>"$WORK/lines"
		;;
	*.svg | *.SVG)
		tr -d '\r' <"$f" | awk -v lines="$WORK/lines" -v flat="$WORK/flat" '
			{ text = text $0 "\n" }
			END {
				s = text
				while (match(s, /[[:space:]]d[[:space:]]*=[[:space:]]*("[^"]*"|\047[^\047]*\047)/)) {
					v = substr(s, RSTART, RLENGTH)
					s = substr(s, RSTART + RLENGTH)
					sub(/^[^"\047]*["\047]/, "", v)
					v = substr(v, 1, length(v) - 1)
					n = split(v, part, "\n")
					for (i = 1; i <= n; i++) {
						l = part[i]
						sub(/^[[:space:]]+/, "", l); sub(/[[:space:]]+$/, "", l)
						if (length(l) >= 40) print l >> lines
					}
					gsub(/[[:space:]]+/, " ", v)
					sub(/^ /, "", v); sub(/ $/, "", v)
					if (length(v) >= 40) print v >> flat
				}
			}'
		;;
	esac
done <"$WORK/private"
sort -u "$WORK/same" -o "$WORK/same"
sort -u "$WORK/lines" -o "$WORK/lines"
sort -u "$WORK/flat" -o "$WORK/flat"

# mask hides forbidden terms in a file name that must be printed.
: >"$WORK/terms"
if [ -n "$TERMS" ] && [ -r "$TERMS" ]; then
	tr -d '\r' <"$TERMS" | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' | grep -v -e '^#' -e '^$' >"$WORK/terms" || true
fi
mask() {
	if [ ! -s "$WORK/terms" ]; then
		cat
		return
	fi
	awk -v list="$WORK/terms" '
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

HITS="$WORK/hits"
: >"$HITS"
cd "$REPO"
git ls-files -z --cached --others --exclude-standard | tr '\0' '\n' >"$WORK/files"

# Keep only existing regular files once so every pass works on the same list.
# Note: "./" prefix avoids special handling for paths starting with "-" or '"' or containing "=".
: >"$WORK/reg"
: >"$WORK/reg_dot"
files=0
while IFS= read -r f; do
	[ -f "$f" ] || continue
	printf '%s\n' "$f" >>"$WORK/reg"
	printf './%s\n' "$f" >>"$WORK/reg_dot"
	files=$((files + 1))
done <"$WORK/files"

# 2a. Exact content matches (batched git hash-object instead of one call per file).
: >"$WORK/hit_same"
: >"$WORK/reg_nosame"
if [ -s "$WORK/same" ] && [ -s "$WORK/reg" ]; then
	git hash-object --no-filters --stdin-paths <"$WORK/reg_dot" >"$WORK/hashes"
	awk -v same_file="$WORK/same" -v reg_file="$WORK/reg" \
		-v hits_out="$WORK/hit_same" -v rest_out="$WORK/reg_nosame" '
		BEGIN {
			while ((getline h < same_file) > 0) same[h] = 1
			close(same_file)
		}
		{
			if ((getline f < reg_file) <= 0) exit 2
			if ($0 in same) print f >> hits_out
			else print f >> rest_out
		}
	' "$WORK/hashes"
else
	cp "$WORK/reg" "$WORK/reg_nosame"
fi

# 2b/2c helper: filter to non-empty text files once (same binary handling as -I).
: >"$WORK/text_nosame"
if { [ -s "$WORK/lines" ] || [ -s "$WORK/flat" ]; } && [ -s "$WORK/reg_nosame" ]; then
	awk '{ print "./" $0 }' "$WORK/reg_nosame" | tr '\n' '\0' |
		LC_ALL=C xargs -0 grep -l -I . -- 2>/dev/null >"$WORK/text_nosame" || true
fi

# 2b. Line matches: exact literal substring search using a strided k-gram hash
# index in awk (O(1) per stride instead of BSD grep -F -f's O(patterns*bytes)).
# Prints pairs of lines: "<n1> <n2> ..." then "<path>".
: >"$WORK/hit_lines"
: >"$WORK/hit_lines_detail"
if [ -s "$WORK/lines" ] && [ -s "$WORK/text_nosame" ]; then
	tr '\n' '\0' <"$WORK/text_nosame" | LC_ALL=C xargs -0 awk -v pat_file="$WORK/lines" '
		BEGIN {
			K = 16
			np = 0
			minlen = 0
			while ((getline p < pat_file) > 0) {
				if (p == "") continue
				np++
				pat[np] = p
				l = length(p)
				plen[np] = l
				if (minlen == 0 || l < minlen) minlen = l
			}
			close(pat_file)
			if (np == 0) exit 0
			if (minlen < K) K = minlen
			S = minlen - K + 1
			for (i = 1; i <= np; i++) {
				p = pat[i]
				for (o = 1; o <= S; o++) {
					g = substr(p, o, K)
					nb++
					b_id[nb] = i
					b_off[nb] = o
					b_next[nb] = head[g]
					head[g] = nb
				}
			}
		}
		function has_match(text,    L, lim, t, g, e, id, off) {
			L = length(text)
			if (L < minlen) return 0
			lim = L - K + 1
			for (t = 1; t <= lim; t += S) {
				g = substr(text, t, K)
				if (g in head) {
					for (e = head[g]; e != ""; e = b_next[e]) {
						id = b_id[e]
						off = b_off[e]
						if (t >= off && t - off + plen[id] <= L && substr(text, t - off + 1, plen[id]) == pat[id]) {
							return 1
						}
					}
				}
			}
			return 0
		}
		function flush() {
			if (nums != "") {
				sub(/^\.\//, "", cur)
				print nums
				print cur
			}
		}
		FNR == 1 {
			flush()
			cur = FILENAME
			nums = ""
		}
		{
			if (has_match($0)) nums = (nums == "" ? FNR : nums " " FNR)
		}
		END { flush() }
	' >"$WORK/hit_lines_detail"
	awk 'NR % 2 == 0' "$WORK/hit_lines_detail" >"$WORK/hit_lines"
fi

# Build remaining text file list (neither same-content nor line-matched).
: >"$WORK/text_left"
if [ -s "$WORK/hit_lines" ] && [ -s "$WORK/text_nosame" ]; then
	awk -v skip_file="$WORK/hit_lines" '
		BEGIN {
			while ((getline s < skip_file) > 0) skip["./" s] = 1
			close(skip_file)
		}
		!($0 in skip) { print }
	' "$WORK/text_nosame" >"$WORK/text_left"
else
	cp "$WORK/text_nosame" "$WORK/text_left"
fi

# 2c. Flattened drawing path matches: same strided k-gram hash index over
# whitespace-collapsed text with a bounded sliding buffer to avoid O(n^2) growth.
: >"$WORK/hit_flat"
if [ -s "$WORK/flat" ] && [ -s "$WORK/text_left" ]; then
	tr '\n' '\0' <"$WORK/text_left" | LC_ALL=C xargs -0 awk -v pat_file="$WORK/flat" '
		BEGIN {
			K = 16
			np = 0
			minlen = 0
			maxlen = 0
			while ((getline p < pat_file) > 0) {
				if (p == "") continue
				np++
				pat[np] = p
				l = length(p)
				plen[np] = l
				if (minlen == 0 || l < minlen) minlen = l
				if (l > maxlen) maxlen = l
			}
			close(pat_file)
			if (np == 0) exit 0
			if (minlen < K) K = minlen
			S = minlen - K + 1
			flush_at = maxlen + 65536
			for (i = 1; i <= np; i++) {
				p = pat[i]
				for (o = 1; o <= S; o++) {
					g = substr(p, o, K)
					nb++
					b_id[nb] = i
					b_off[nb] = o
					b_next[nb] = head[g]
					head[g] = nb
				}
			}
		}
		function has_match(text,    L, lim, t, g, e, id, off) {
			L = length(text)
			if (L < minlen) return 0
			lim = L - K + 1
			for (t = 1; t <= lim; t += S) {
				g = substr(text, t, K)
				if (g in head) {
					for (e = head[g]; e != ""; e = b_next[e]) {
						id = b_id[e]
						off = b_off[e]
						if (t >= off && t - off + plen[id] <= L && substr(text, t - off + 1, plen[id]) == pat[id]) {
							return 1
						}
					}
				}
			}
			return 0
		}
		function emit(name) {
			sub(/^\.\//, "", name)
			print name
		}
		FNR == 1 {
			if (cur != "" && !found && has_match(buf)) emit(cur)
			cur = FILENAME
			buf = ""
			found = 0
		}
		found { next }
		{
			line = $0
			gsub(/[[:space:]]+/, " ", line)
			sub(/^ /, "", line)
			sub(/ $/, "", line)
			if (line != "") {
				buf = (buf == "" ? line : buf " " line)
				if (length(buf) >= flush_at) {
					if (has_match(buf)) {
						found = 1
						emit(cur)
						buf = ""
					} else if (maxlen > 1) {
						buf = substr(buf, length(buf) - maxlen + 2)
					} else {
						buf = ""
					}
				}
			}
		}
		END {
			if (cur != "" && !found && has_match(buf)) emit(cur)
		}
	' >"$WORK/hit_flat"
fi

# Record hits in deterministic order, running mask only on actual hits.
while IFS= read -r f; do
	shown="$(printf '%s' "$f" | mask)"
	printf 'tree: %s: the same content as a file of the private theme\n' "$shown" >>"$HITS"
done <"$WORK/hit_same"
while IFS= read -r n && IFS= read -r f; do
	shown="$(printf '%s' "$f" | mask)"
	printf 'tree: %s: line %s\n' "$shown" "$n" >>"$HITS"
done <"$WORK/hit_lines_detail"
while IFS= read -r f; do
	shown="$(printf '%s' "$f" | mask)"
	printf 'tree: %s: path data of a private drawing, spread over other lines\n' "$shown" >>"$HITS"
done <"$WORK/hit_flat"

# The work folder must still be here: never read a missing file as "no hits".
[ -f "$HITS" ] || { echo "privacy-check: its work folder vanished while it ran" >&2; exit 2; }
found="$(grep -c . "$HITS" || true)"
case "$found" in
'' | *[!0-9]*) echo "privacy-check: could not count its hits" >&2; exit 2 ;;
esac
if [ "$found" -gt 0 ]; then
	cat "$HITS"
	echo "privacy-check: $found place(s) hold content of the private theme ($private private files compared with $files files of the working tree)." >&2
	note 1
else
	echo "privacy check: no content of the private theme in the working tree ($private private files compared with $files files)."
fi
exit "$STATUS"
