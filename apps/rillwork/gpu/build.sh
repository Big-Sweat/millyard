#!/bin/sh
# Builds millrace-gpu.node for every target with zig (pip install ziglang==0.17.1). Usage: gpu/build.sh [target ...]
# The kernels are embedded as text; graphics drivers compile them on the user's computer.
set -e
here=$(cd "$(dirname "$0")" && pwd)
cd "$here"
python3 - <<'PY'
import re
for name in ('kernels', 'flow', 'gas'):
    s = open('src/' + name + '.cl').read()
    s = re.sub(r'/\*.*?\*/', '', s, flags=re.S)
    s = '\n'.join(l.rstrip() for l in s.split('\n') if l.strip())
    b = s.encode('ascii') + b'\n'
    with open('src/' + name + '.inc', 'w') as f:
        f.write('/* made by build.sh from %s.cl */\nstatic const unsigned char %s_cl[] = {\n' % (name, name))
        for i in range(0, len(b), 32):
            f.write(','.join(str(c) for c in b[i:i + 32]) + ',\n')
        f.write('};\n')
PY
[ $# -gt 0 ] || set -- win-x64 mac-arm64 mac-x64 linux-x64
src="src/addon.c src/napi.c src/ocl.c src/pool.c src/amg.c src/device.c src/sys.c"
common="-std=gnu11 -O3 -DNDEBUG -Wall -Wextra -Werror -fvisibility=hidden -fno-math-errno -ffp-contract=off -s -shared"
for t in "$@"; do
  mkdir -p "bin/$t"
  out="bin/$t/millrace-gpu.node"
  case $t in
    win-x64) python3 -m ziglang cc -target x86_64-windows-gnu -mcpu=x86_64_v2 $common $src -o "$out" ;;
    mac-arm64) python3 -m ziglang cc -target aarch64-macos.11.0 $common -Wl,-headerpad_max_install_names $src -o "$out" ;;
    mac-x64) python3 -m ziglang cc -target x86_64-macos.11.0 $common -Wl,-headerpad_max_install_names $src -o "$out" ;;
    linux-x64) python3 -m ziglang cc -target x86_64-linux-gnu.2.28 -mcpu=x86_64_v2 $common $src -lpthread -ldl -lm -o "$out" ;;
    *) echo "unknown target $t" >&2; exit 1 ;;
  esac
  rm -f "bin/$t"/*.pdb "bin/$t"/*.lib
  ls -l "$out"
done
