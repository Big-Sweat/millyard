#!/bin/bash
# Signs Rillwork with your own Developer ID, has Apple notarize it, and makes the disk image people download.
# Run it in Terminal on a Mac, in the folder it came in:
#
#     bash sign-mac.sh Rillwork-0.3.0-mac-apple-silicon.zip
#
# It takes a zip from build.sh or a Rillwork.app, or several, and leaves Rillwork-<version>-mac-<apple-silicon|intel>.dmg beside each.
# It never asks for a password itself. Apple's own tools do that, in this window, and keep the answer in your keychain.

# The name macOS knows the program by. Choose it once and keep it: settings, permissions and file types hang on it.
BUNDLE_ID="org.millyard.rillwork"
# The name under which notarytool finds your sign-in in the keychain
PROFILE="millrace-notary"

set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
say() { printf '\n\033[1m%s\033[0m\n' "$*"; }
stop() { printf '\n%s\n' "$*" >&2; exit 1; }

# ---------- what this needs ----------
[ "$(uname -s)" = Darwin ] || stop "This script signs a Mac program, and only a Mac can do that. Copy this folder to your Mac and run it there."
[ $# -ge 1 ] || stop "Name the zip or the app to sign, for example:  bash sign-mac.sh Rillwork-0.3.0-mac-apple-silicon.zip"
for f in "$@"; do [ -e "$f" ] || stop "There is no $f here."; done
entitlements="$here/entitlements.plist"
[ -f "$entitlements" ] || entitlements="$here/build/entitlements.plist"
[ -f "$entitlements" ] || stop "entitlements.plist is missing. It belongs in the same folder as this script."
xcode-select -p >/dev/null 2>&1 || stop "Apple's developer tools are not installed. Install Xcode from the App Store, open it once, then run this script again."
for t in codesign notarytool stapler; do
  xcrun --find "$t" >/dev/null 2>&1 || stop "The tool $t was not found. It comes with Xcode 13 or later:
  1. Install Xcode from the App Store and open it once.
  2. Run:  sudo xcode-select -s /Applications/Xcode.app
  3. Run this script again."
done

# ---------- your certificate ----------
ids=$(security find-identity -v -p codesigning | sed -n 's/^ *[0-9]*) \([0-9A-F]\{40\}\) "\(Developer ID Application: .*\)"$/\1 \2/p')
if [ -z "$ids" ]; then
  if security find-identity -p codesigning | grep -q '"Developer ID Application: '; then
    stop "Your Developer ID Application certificate is in the keychain, but macOS does not accept it: it has expired, or its private key or
Apple's intermediate certificate is missing. In Xcode, open Settings, Accounts, your team, Manage Certificates, and look at it there."
  fi
  stop "There is no \"Developer ID Application\" certificate in your keychain. An Apple Development or Apple Distribution certificate will not
do for a program that people download. To make one:
  1. Your Apple Account must be in the paid Apple Developer Program, and you must be its Account Holder.
  2. In Xcode, open Settings, Accounts, add your Apple Account if it is not listed, and choose your team.
  3. Choose Manage Certificates, then the + button, then Developer ID Application.
  4. Run this script again."
fi
n=$(printf '%s\n' "$ids" | wc -l | tr -d ' ')
pick=1
if [ "$n" -gt 1 ]; then
  say "You have $n Developer ID certificates:"
  printf '%s\n' "$ids" | cut -d' ' -f2- | nl -w2 -s') '
  while :; do
    printf 'Which one should sign Rillwork? [1-%s] ' "$n"
    read -r pick || stop "No certificate was chosen."
    case $pick in '' | *[!0-9]*) continue ;; esac
    if [ "$pick" -ge 1 ] && [ "$pick" -le "$n" ]; then break; fi
  done
fi
line=$(printf '%s\n' "$ids" | sed -n "${pick}p")
hash=${line%% *} who=${line#* }
team=$(printf '%s' "$who" | sed -n 's/.*(\([A-Z0-9]*\))$/\1/p')
say "Signing as: $who"

# ---------- your sign-in for the notary service ----------
known() { answer=$(xcrun notarytool history --keychain-profile "$PROFILE" 2>&1); }
if ! known; then
  say "Apple's notary service needs to know you, once."
  printf 'Its answer so far was:\n%s\n\n' "$answer"
  echo "If that speaks of the connection, check your internet and run this again. Otherwise:"
  cat <<TEXT
Apple's tool will now ask for your sign-in and store it in your keychain as "$PROFILE". It asks for:
  - a path to an App Store Connect API key: press Return to skip it, unless you use one
  - your Apple Account email
  - an app-specific password: NOT your normal password. Make one at account.apple.com, under Sign-In and Security,
    App-Specific Passwords. Nothing appears while you type or paste it.
  - your team ID: ${team:-the ten characters in brackets after your name in the certificate}
This script does not see any of it.
TEXT
  printf 'Go on? [Y/n] '
  read -r go || go=n
  case $go in [nN]*) stop "Nothing was signed. You can do this step yourself with:  xcrun notarytool store-credentials \"$PROFILE\"" ;; esac
  xcrun notarytool store-credentials "$PROFILE" || stop "The sign-in was not stored. If Apple refused it, check that you used an app-specific password, that the team ID is right, and that
your membership and Apple's latest agreements are in order at developer.apple.com/account."
  known || stop "The sign-in is stored but the notary service did not accept it. Look at developer.apple.com/account for an expired membership or
an agreement waiting for your answer, then run this script again."
fi

# ---------- the work, for each app ----------
work=$(mktemp -d "${TMPDIR:-/tmp}/millrace-sign.XXXXXX")
trap 'rm -rf "${work:?}"' EXIT
PB=/usr/libexec/PlistBuddy

# sends a file to Apple, waits, and shows what Apple found wrong if it refuses
notarize() {
  local out id
  out="$work/answer.txt"
  xcrun notarytool submit "$1" --keychain-profile "$PROFILE" --wait 2>&1 | tee "$out" || true
  id=$(sed -n 's/^ *id: *\([0-9a-fA-F-]\{36\}\).*/\1/p' "$out" | head -1)
  if ! grep -q '^ *status: Accepted' "$out"; then
    if [ -n "$id" ]; then
      say "Apple's report:"
      xcrun notarytool log "$id" --keychain-profile "$PROFILE" || true
    fi
    stop "Apple did not accept ${1##*/}. The lines above say why. If they speak of an agreement or a membership, open developer.apple.com/account.
If the connection broke, run the script again."
  fi
}
sign() { codesign --force --timestamp --options runtime --sign "$hash" "$@"; }

for input in "$@"; do
  one=$(mktemp -d "$work/one.XXXXXX")
  dest=$(cd "$(dirname "$input")" && pwd)
  case $input in
    *.zip) ditto -x -k "$input" "$one" ;;
    *.app | *.app/) ditto "${input%/}" "$one/Rillwork.app" ;;
    *) stop "$input is neither a zip nor an app." ;;
  esac
  app="$one/Rillwork.app"
  [ -d "$app" ] || stop "There is no Rillwork.app in $input."
  xattr -cr "$app"
  F="$app/Contents/Frameworks"
  version=$($PB -c 'Print :CFBundleShortVersionString' "$app/Contents/Info.plist")
  case $(lipo -archs "$app/Contents/MacOS/Rillwork") in arm64) arch=arm64 ;; x86_64) arch=x64 ;; *) arch=universal ;; esac
  say "Rillwork $version for $([ "$arch" = arm64 ] && echo "Apple silicon" || echo "Intel ($arch)")"

  was=$($PB -c 'Print :CFBundleIdentifier' "$app/Contents/Info.plist")
  if [ "$was" != "$BUNDLE_ID" ]; then
    echo "Bundle identifier: $was becomes $BUNDLE_ID"
    $PB -c "Set :CFBundleIdentifier $BUNDLE_ID" \
      -c "Set :CFBundleDocumentTypes:0:LSItemContentTypes:0 $BUNDLE_ID.case" \
      -c "Set :UTExportedTypeDeclarations:0:UTTypeIdentifier $BUNDLE_ID.case" "$app/Contents/Info.plist"
    for h in "$F"/Rillwork\ Helper*.app; do $PB -c "Set :CFBundleIdentifier $BUNDLE_ID.helper" "$h/Contents/Info.plist"; done
  fi

  echo "Signing from the inside out"
  # 1. every loose program and library: native add-ons, libraries and helper tools inside the frameworks
  find "$app/Contents/Resources" "$F"/*.framework/Versions/A/Libraries "$F"/*.framework/Versions/A/Helpers "$F"/*.framework/Versions/A/Resources -type f 2>/dev/null > "$one/files" || true
  while IFS= read -r f; do
    case $(file -b "$f") in Mach-O*) sign "$f" ;; esac
  done < "$one/files"
  # 2. the frameworks, 3. the helper programs, 4. the program around them. Only programs carry entitlements.
  for x in "$F"/*.framework; do sign "$x"; done
  for x in "$F"/*.app; do sign --entitlements "$entitlements" "$x"; done
  sign --entitlements "$entitlements" "$app"
  codesign --verify --deep --strict --verbose=2 "$app" || stop "The signature does not hold. Nothing was sent to Apple."

  # the app is notarized on its own first, so that it also opens without the internet after it left the disk image
  say "Sending the app to Apple. This usually takes a few minutes."
  ditto -c -k --keepParent "$app" "$one/Rillwork.zip"
  notarize "$one/Rillwork.zip"
  xcrun stapler staple "$app"

  say "Making the disk image"
  mkdir "$one/dmg"
  ditto "$app" "$one/dmg/Rillwork.app"
  ln -s /Applications "$one/dmg/Applications"
  case $arch in arm64) chip=apple-silicon ;; *) chip=intel ;; esac
  dmg="$one/Rillwork-$version-mac-$chip.dmg"
  hdiutil create -quiet -volname "Rillwork" -srcfolder "$one/dmg" -fs HFS+ -format UDZO "$dmg"
  codesign --force --timestamp --sign "$hash" "$dmg"
  say "Sending the disk image to Apple"
  notarize "$dmg"
  xcrun stapler staple "$dmg"

  say "Checking it the way a Mac that downloads it will"
  spctl --assess --type execute --verbose=2 "$app" || stop "macOS would not open the app. Do not hand it out."
  spctl --assess --type open --context context:primary-signature --verbose=2 "$dmg" || stop "macOS would not open the disk image. Do not hand it out."
  mv -f "$dmg" "$dest/"
  say "Done: $dest/${dmg##*/}"
done
echo "Anyone can open these by dragging Rillwork to Applications and double-clicking it."
