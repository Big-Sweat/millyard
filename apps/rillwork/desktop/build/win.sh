#!/usr/bin/env bash
# Windows packages from a finished folder: the installer and the portable zip.
# Usage: win.sh <stage> <icons> <version> <out-folder> <target>
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
stage=$1 icons=$2 version=$3 out=$4 t=$5 work=$(dirname "$1")
cp "$here/notes/windows.txt" "$stage/First start.txt"
sed -i 's/\r*$/\r/' "$stage/First start.txt"
# what the uninstaller takes away: exactly these files, then the folders if they are empty
( cd "$stage"
  find . -type f -printf '%P\n' | sort | while IFS= read -r f; do printf 'Delete "$INSTDIR\\%s"\n' "${f//\//\\}"; done
  find . -mindepth 1 -type d -printf '%P\n' | sort -r | while IFS= read -r d; do printf 'RMDir "$INSTDIR\\%s"\n' "${d//\//\\}"; done
) > "$work/files.nsh"
: > "$work/exts.nsh"; : > "$work/unexts.nsh"
for e in $(cat "$here/extensions.txt"); do echo "!insertmacro OPENS \"$e\"" >> "$work/exts.nsh"; echo "!insertmacro CLOSES \"$e\"" >> "$work/unexts.nsh"; done
setup="$out/Rillwork-$version-$t-setup.exe"
makensis -V2 ${MILLRACE_FAST:+-DFAST} -DVERSION="$version" -DSTAGE="$stage" -DICONS="$icons" -DOUT="$setup" -DFILES="$work/files.nsh" -DEXTS="$work/exts.nsh" -DUNEXTS="$work/unexts.nsh" "$here/installer.nsi"
# the portable copy: the same files, with a folder for settings that also tells the program to use it
name="Rillwork-$version-$t-portable"
port=$(mktemp -d "$work/portable.XXXXXX")
cp -al "$stage" "$port/$name"
mkdir "$port/$name/Rillwork data"
printf 'This copy of Rillwork keeps its settings and autosaved work in this folder.\r\nDelete the folder to use the ones of your Windows account instead.\r\n' > "$port/$name/Rillwork data/About this folder.txt"
( cd "$port" && zip -q ${MILLRACE_FAST:+-3} -r new.zip "$name" )
mv -f "$port/new.zip" "$out/$name.zip"
rm -r "${port:?}"
ls -l "$setup" "$out/$name.zip" | awk '{print "  "$NF, $5}'
