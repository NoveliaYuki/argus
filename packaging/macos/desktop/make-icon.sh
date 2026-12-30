#!/bin/sh
# Regenerates app/resources/AppIcon.icns (and app/resources/icon.png when no
# output path is given) from web/favicon.svg.
#
#   packaging/macos/desktop/make-icon.sh [output.icns]
#
# The geometric Argus mark is put on a rounded tile (the shape of a macOS app
# icon, with the usual margin), drawn at 1024 pixels, scaled down to every size
# of an iconset and packed with iconutil. Only tools that ship with macOS are
# used (sips draws the SVG with its transparency, which qlmanage does not keep),
# so it runs without a screen. The icons are committed; run this only when the
# favicon or the tile changes.
set -eu

here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../../.." && pwd)"
src="$repo/web/favicon.svg"
out="${1:-$repo/app/resources/AppIcon.icns}"
png_out=""
if [ "$#" -eq 0 ]; then
	png_out="$repo/app/resources/icon.png"
fi

if [ "$(uname -s)" != "Darwin" ]; then
	echo "make-icon.sh: needs macOS (sips, iconutil)" >&2
	exit 1
fi

tmp="$(mktemp -d "${TMPDIR:-/tmp}/make-icon.XXXXXX")"
trap 'rm -rf "$tmp"' EXIT INT TERM

# Extract just the geometric mark group so we place it directly on the macOS
# rounded tile without nesting a second rounded tile inside it.
mark="$(sed -n 's/.*\(<g class="argus-mark".*<\/g>\).*/\1/p' "$src")"
if [ -z "$mark" ]; then
	echo "make-icon.sh: could not find argus-mark group in $src" >&2
	exit 1
fi

# 824 pixel tile centred on 1024; the 120x120 mark scaled to fill the tile.
cat >"$tmp/icon.svg" <<SVG
<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024"><defs><linearGradient id="tile" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#6b77e5"/><stop offset="1" stop-color="#3f4796"/></linearGradient></defs><rect x="100" y="100" width="824" height="824" rx="185" fill="url(#tile)"/><g transform="translate(100 100) scale(6.8667)">$mark</g></svg>
SVG

sips -s format png "$tmp/icon.svg" --out "$tmp/icon_1024.png" >/dev/null
if [ -n "$png_out" ]; then
	cp "$tmp/icon_1024.png" "$png_out"
	echo "wrote $png_out"
fi

set_dir="$tmp/AppIcon.iconset"
mkdir "$set_dir"
for size in 16 32 64 128 256 512 1024; do
	sips -z "$size" "$size" "$tmp/icon_1024.png" --out "$tmp/s$size.png" >/dev/null
done
cp "$tmp/s16.png" "$set_dir/icon_16x16.png"
cp "$tmp/s32.png" "$set_dir/icon_16x16@2x.png"
cp "$tmp/s32.png" "$set_dir/icon_32x32.png"
cp "$tmp/s64.png" "$set_dir/icon_32x32@2x.png"
cp "$tmp/s128.png" "$set_dir/icon_128x128.png"
cp "$tmp/s256.png" "$set_dir/icon_128x128@2x.png"
cp "$tmp/s256.png" "$set_dir/icon_256x256.png"
cp "$tmp/s512.png" "$set_dir/icon_256x256@2x.png"
cp "$tmp/s512.png" "$set_dir/icon_512x512.png"
cp "$tmp/s1024.png" "$set_dir/icon_512x512@2x.png"

iconutil -c icns "$set_dir" -o "$out"
echo "wrote $out"
