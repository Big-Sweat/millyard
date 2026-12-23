#!/usr/bin/env bash
# Builds the installed versions of Rillwork.
# Usage: build.sh <app-folder> <out-folder> [win-x64] [mac-arm64] [mac-x64] [linux-x64]      (all four when none is named)
#   app-folder   where index.html, app.js, parts.json and step/ are
# Settings from the environment:
#   MILLRACE_CACHE      where downloads are kept (default: desktop/cache)
#   MILLRACE_ADDONS     folders to look in for native.js, gpu.js and <target>/millrace-*.node, separated by colons
#   MILLRACE_BUNDLE_ID  the Mac bundle identifier (default below)
#   MILLRACE_FAST=1     larger packages in a fraction of the time, for trying things out
# Needs bash, curl, unzip, zip, node 20 or later, python3 with Pillow, rsvg-convert, and for Windows makensis.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
[ $# -ge 2 ] || { sed -n '2,10p' "$0"; exit 2; }
app=$(cd "$1" && pwd); mkdir -p "$2"; out=$(cd "$2" && pwd); shift 2
targets=("$@"); [ ${#targets[@]} -gt 0 ] || targets=(win-x64 mac-arm64 mac-x64 linux-x64)
[ -f "$app/index.html" ] && [ -f "$app/app.js" ] || { echo "There is no index.html with app.js in $app." >&2; exit 1; }
cache=${MILLRACE_CACHE:-$here/cache}; mkdir -p "$cache"; cache=$(cd "$cache" && pwd)
IFS=: read -r -a addons <<<"${MILLRACE_ADDONS:-$app}"
version=$(node -p "require('$here/package.json').version")
# the Mac bundle identifier: choose it once and keep it, because macOS knows the program by it
export MILLRACE_BUNDLE_ID=${MILLRACE_BUNDLE_ID:-org.millyard.rillwork}
work="$out/work"; icons="$work/icons"; mkdir -p "$work"

"$here/build/fetch.sh" "$cache" "${targets[@]}"
python3 "$here/build/icons.py" "$icons"
for t in "${targets[@]}"; do
  echo "== $t"
  stage="$work/$t"
  node "$here/build/pack.mjs" "$app" "$cache" "$icons" "$stage" "$t" "${addons[@]}"
  case $t in
    win-*) "$here/build/win.sh" "$stage" "$icons" "$version" "$out" "$t" ;;
    mac-*) "$here/build/mac.sh" "$stage" "$cache" "$version" "$out" "$t" ;;
    linux-*)
      name="Rillwork-$version-$t"
      cp "$here/build/notes/linux.txt" "$stage/First start.txt"
      tar -C "$work" --transform "s,^$t,$name," --owner=0 --group=0 -czf "$out/$name.tar.gz" "$t"
      ls -l "$out/$name.tar.gz" | awk '{print "  "$NF, $5}' ;;
  esac
done
