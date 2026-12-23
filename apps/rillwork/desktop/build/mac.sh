#!/usr/bin/env bash
# Signs a finished Rillwork.app ad hoc, checks every signature, and packs it as a zip that keeps links and permissions.
# An ad hoc signature carries no name, but without one Apple silicon refuses to run a program at all.
# It is made without the hardened runtime, so macOS lets the program load our add-ons although no team signed them.
# Usage: mac.sh <stage> <cache> <version> <out-folder> <target>
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
stage=$1 cache=$2 version=$3 out=$4 t=$5
app="$stage/Rillwork.app" sign="$cache/rcodesign/rcodesign"
F="$app/Contents/Frameworks/Electron Framework.framework/Versions/A"
quiet() { local log; log=$("$@" 2>&1) || { echo "$log" | tail -20 >&2; exit 1; }; }
# from the inside out: loose programs and libraries first, then the bundles, which seal what they hold
while IFS= read -r -d '' f; do
  case $(od -An -N4 -tx1 "$f" | tr -d ' ') in
    cffaedfe | cafebabe) quiet "$sign" sign --binary-identifier "$(basename "${f%.*}")" "$f" ;;
  esac
done < <(find "$F/Libraries" "$F/Helpers" "$app/Contents/Resources/addons" "$app/Contents/Frameworks/Squirrel.framework/Versions/A/Resources" -type f -print0)
quiet "$sign" sign --entitlements-xml-file "$here/entitlements.plist" "$app"
python3 -I "$here/check-mac.py" "$app"
name="Rillwork-$version-$t"
name=${name/mac-arm64/mac-apple-silicon}; name=${name/mac-x64/mac-intel}
new=$(mktemp -d "$out/work/mac.XXXXXX")
( cd "$stage" && zip -q ${MILLRACE_FAST:+-3} -r -y "$new/new.zip" Rillwork.app )
# unpack it again and compare: a lost link or permission would stop the program from opening
mkdir "$new/back"; unzip -q "$new/new.zip" -d "$new/back"
diff <(cd "$stage" && find Rillwork.app -printf '%p %y %m %l\n' | sort) <(cd "$new/back" && find Rillwork.app -printf '%p %y %m %l\n' | sort) > /dev/null || { echo "The zip does not hold the same links and permissions as the program." >&2; exit 1; }
python3 -I "$here/check-mac.py" "$new/back/Rillwork.app" > /dev/null
mv -f "$new/new.zip" "$out/$name.zip"
# what goes to the person's own Mac to sign it with a Developer ID
mkdir -p "$out/mac-signing"
cp "$here/../sign-mac.sh" "$here/entitlements.plist" "$here/notes/mac.txt" "$here/notes/mac-signing.txt" "$out/mac-signing/"
rm -r "${new:?}"
ls -l "$out/$name.zip" | awk '{print "  "$NF, $5}'
