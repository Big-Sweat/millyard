#!/bin/sh
# Builds the addon without node-gyp, straight with the compiler (Linux and macOS). Usage: build-local.sh <folder with node_api.h> [out folder]
# CXX picks the compiler, EXTRA adds flags (for example -fsanitize=thread -g). The normal way is `npx node-gyp rebuild`, see binding.gyp.
set -e
here="$(cd "$(dirname "$0")" && pwd)"; inc="$1"; out="${2:-$here/build/Release}"; mkdir -p "$out"; tmp="$(mktemp -d)"
CXX="${CXX:-c++}"; F="-std=c++17 -O3 -fPIC -fvisibility=hidden -DNAPI_VERSION=8 -I$inc -Wno-unknown-pragmas $EXTRA"
case "$(uname -m)" in x86_64|amd64) A2="-mavx2 -mfma"; A2E="-mavx2"; A5="$A2 -mavx512f -mavx512dq -mavx512vl";; *) A2=""; A2E=""; A5="";; esac
cd "$here/src"
for f in addon pool ldl iter kern_base explicit order elem; do $CXX $F -ffp-contract=off -c $f.cpp -o "$tmp/$f.o"; done
$CXX $F $A2 -c kern_avx2.cpp -o "$tmp/k2.o"; $CXX $F $A5 -c kern_avx512.cpp -o "$tmp/k5.o"
$CXX $F -ffp-contract=off $A2E -c elem_avx2.cpp -o "$tmp/e2.o"
$CXX $F -ffast-math -c quick.cpp -o "$tmp/q.o"; $CXX $F -ffast-math $A2 -c quick_avx2.cpp -o "$tmp/q2.o"
for f in mg mg_bind; do $CXX $F -ffp-contract=off -c $f.cpp -o "$tmp/$f.o"; done; $CXX $F $A2 -c mg_avx2.cpp -o "$tmp/mg2.o"
if [ "$(uname)" = Darwin ]; then L="-bundle -undefined dynamic_lookup"; else L="-shared -lpthread"; fi
$CXX $EXTRA -o "$out/cribwork.node" "$tmp"/*.o $L
rm -r "$tmp"
