#!/bin/sh
# Builds millrace-core.node for every target into core/bin/<target>/. Usage: core/build.sh [target ...]; needs python3 with the ziglang package.
# Targets: win-x64 mac-arm64 mac-x64 linux-x64. The oldest systems supported are Windows 10, macOS 13 and Linux with glibc 2.28.
set -e
cd "$(dirname "$0")"
CC="python3 -m ziglang cc"
FLAGS="-std=gnu11 -O3 -fno-math-errno -fno-trapping-math -ffp-contract=off -fvisibility=hidden -fno-sanitize=all -g0 -Wall -Wextra -Wno-psabi"
[ $# -gt 0 ] || set -- win-x64 mac-arm64 mac-x64 linux-x64
tmp=$(mktemp -d)
trap 'rm -rf "${tmp:?}"' EXIT
for t in "$@"; do
  w="$tmp/$t"
  mkdir -p "$w" "bin/$t"
  case $t in
    win-x64) T="-target x86_64-windows-gnu" L="-Wl,--strip-all" X=1 ;;
    mac-arm64) T="-target aarch64-macos.13.0" L="-Wl,-undefined,dynamic_lookup" X=0 ;;
    mac-x64) T="-target x86_64-macos.13.0" L="-Wl,-undefined,dynamic_lookup" X=1 ;;
    linux-x64) T="-target x86_64-linux-gnu.2.28" L="-lpthread -ldl -Wl,--strip-all" X=1 ;;
    *) echo "unknown target $t"; exit 1 ;;
  esac
  case $t in mac-arm64) BASE="-mcpu=apple_m1" NAME=neon ;; *) BASE="-mcpu=x86_64" NAME=sse2 ;; esac
  $CC $T $FLAGS $BASE -DISA=$NAME -DKSET=kernels_base -c kernels.c -o "$w/base.o"
  O="$w/base.o"
  if [ $X = 1 ]; then
    $CC $T $FLAGS -mcpu=x86_64_v3 -DISA=avx2 -DKSET=kernels_avx2 -c kernels.c -o "$w/avx2.o"
    O="$O $w/avx2.o"
  fi
  $CC $T $FLAGS $BASE -c pool.c -o "$w/pool.o"
  $CC $T $FLAGS $BASE -c napi.c -o "$w/napi.o"
  $CC $T -shared $O "$w/pool.o" "$w/napi.o" $L -o "$w/millrace-core.node"
  cp "$w/millrace-core.node" "bin/$t/millrace-core.node"
  ls -l "bin/$t/millrace-core.node" | awk '{print $5, $9}'
done
