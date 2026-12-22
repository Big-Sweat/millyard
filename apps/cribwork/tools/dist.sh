#!/bin/sh
# Copies just what the published page needs into dist/ (tests, sources and notes stay behind). Unfinished files that don't parse are left out.
set -e
cd "$(dirname "$0")/.."
rm -rf dist && mkdir -p dist/js dist/css dist/vendor
for f in js/*.js; do node --check "$f" 2>/dev/null && cp "$f" dist/js/ || echo "left out $f"; done
cp css/*.css dist/css/
cp vendor/occt-import-js.js vendor/occt-import-js.wasm.js vendor/*.txt dist/vendor/
# drop tags for files that aren't there yet
python3 - <<'P'
import re, os
s = open('index.html').read()
s = re.sub(r'<(?:script src|link rel="stylesheet" href)="((?:js|css)/[^"]+)">(?:</script>)?\n', lambda m: m.group(0) if os.path.exists('dist/' + m.group(1)) else '', s)
if not os.path.exists('dist/js/quick-ui.js'): s = s.replace(' It also has a quick modelling workspace, an impact workspace and typed commands.', '')
open('dist/index.html', 'w').write(s)
P
du -sh dist; find dist -type f | wc -l
