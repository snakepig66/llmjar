#!/usr/bin/env bash
# Regenerate launcher icons and the splash mark from the SVG sources in art/.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ART="$ROOT/art"
RES="$ROOT/res"

render() {
  local src="$1" size="$2" out="$3"
  if command -v rsvg-convert >/dev/null 2>&1; then
    rsvg-convert -w "$size" -h "$size" -o "$out" "$src"
  else
    convert -background none "$src" -resize "${size}x${size}" "$out"
  fi
}

for spec in mdpi:48:108 hdpi:72:162 xhdpi:96:216 xxhdpi:144:324 xxxhdpi:192:432; do
  IFS=: read -r density legacy foreground <<< "$spec"
  mkdir -p "$RES/mipmap-$density"
  render "$ART/ic_launcher.svg" "$legacy" "$RES/mipmap-$density/ic_launcher.png"
  render "$ART/ic_launcher_round.svg" "$legacy" "$RES/mipmap-$density/ic_launcher_round.png"
  render "$ART/ic_launcher_foreground.svg" "$foreground" "$RES/mipmap-$density/ic_launcher_foreground.png"
done

mkdir -p "$RES/drawable-xxhdpi"
render "$ART/ic_launcher.svg" 288 "$RES/drawable-xxhdpi/splash_logo.png"

echo "icons written under $RES"
