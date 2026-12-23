#!/usr/bin/env bash
# Gets what the packages are made of and checks every file against the checksum written here before anything uses it.
# Usage: fetch.sh <cache-folder> [target...]   targets: win-x64 mac-arm64 mac-x64 linux-x64
set -euo pipefail
cache=$1; shift
mkdir -p "$cache"/{electron,npm,rcodesign}
electron=45.8.2
get() { # url sha256 file
  if [ ! -f "$3" ] || ! echo "$2  $3" | sha256sum -c --status; then
    echo "Downloading ${3##*/}"
    curl -sSfL --retry 3 -o "$3.part" "$1"
    echo "$2  $3.part" | sha256sum -c --status || { echo "The checksum of ${3##*/} is wrong. It was not used." >&2; rm -f "$3.part"; exit 1; }
    mv "$3.part" "$3"
  fi
}
# checksums from https://github.com/electron/electron/releases/download/v45.8.2/SHASUMS256.txt
declare -A sum=(
  [win32-x64]=995589212d0daceb6e37e828dcc565765c343aba9bf2b7acbc4f912c8b1be3b3
  [darwin-arm64]=4b70082b29acbb746d1a0d4f20290ca7f988f2c07a29a2082b2b3b88bac79b1e
  [darwin-x64]=5f24b6b10fdc4c40ca1ff4927cc4f7f29a3743f63230a4970d10c282f5b8ab2f
  [linux-x64]=fac4e412c83c71d4fe78c098aba46486db84e76e7511bce28dfe914ee2c737a3
)
mac=
for t in "$@"; do
  e=${t/win-/win32-}; e=${e/mac-/darwin-}
  get "https://github.com/electron/electron/releases/download/v$electron/electron-v$electron-$e.zip" "${sum[$e]}" "$cache/electron/$t.zip"
  case $t in mac-*) mac=1 ;; esac
done
# fonts (SIL Open Font License) and the editor for the icon and version block of a Windows program (MIT)
npm() { # package version sha256
  local f="$cache/npm/${1##*/}-$2.tgz" d="$cache/npm/node_modules/$1"
  get "https://registry.npmjs.org/$1/-/${1##*/}-$2.tgz" "$3" "$f"
  if [ ! -f "$d/.v$2" ]; then rm -rf "$d"; mkdir -p "$d"; tar -xzf "$f" -C "$d" --strip-components=1; touch "$d/.v$2"; fi
}
npm @fontsource/barlow 5.3.1 3d83afd956abe8a194d66af0d922b2e732e497c3bc65299c1382798c8b2ebaad
npm @fontsource/barlow-semi-condensed 5.3.1 0e5baabc1fbdc10cbb5b1ff32eb6f1fee7f38d05fc51f28b2d46d33de9ddc806
npm @fontsource/ibm-plex-mono 5.3.2 e73bc289e7aa6fce40fd3b2fae6fe7e2d8c1d3398993eecbf2c7f4d7f45ce4a2
npm resedit 3.1.1 11bbe2a8b75f7f57f15eaa18af4c0bcb124c60a1b9b7672d2d4255944a4bd15e
npm pe-library 2.0.3 a0e56f1c62c6e813458923c8936e57e36f23a2075708e41c73e536448c428dd1
if [ -n "$mac" ]; then
  # checksum as published next to the release of apple-platform-rs
  get "https://github.com/indygreg/apple-platform-rs/releases/download/apple-codesign%2F0.29.0/apple-codesign-0.29.0-x86_64-unknown-linux-musl.tar.gz" \
    dbe85cedd8ee4217b64e9a0e4c2aef92ab8bcaaa41f20bde99781ff02e600002 "$cache/rcodesign/rcodesign.tar.gz"
  [ -x "$cache/rcodesign/rcodesign" ] || tar -xzf "$cache/rcodesign/rcodesign.tar.gz" -C "$cache/rcodesign" --strip-components=1
fi
