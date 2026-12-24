/* Runs every tests/*.test.js in turn and prints one line for each. node tests/all.js [name ...] */
const { spawnSync } = require('child_process'), fs = require('fs'), path = require('path');
const want = process.argv.slice(2), files = fs.readdirSync(__dirname).filter((f) => f.endsWith('.test.js') && (!want.length || want.includes(f.replace('.test.js', ''))));
let bad = 0;
for (const f of files) {
  const t = Date.now(), r = spawnSync(process.execPath, [path.join(__dirname, f)], { encoding: 'utf8', timeout: 300000, maxBuffer: 1 << 26 }), out = r.stdout + r.stderr;
  const fails = out.split('\n').filter((l) => /^\s*FAIL/.test(l));
  console.log((r.status === 0 ? 'pass  ' : 'FAIL  ') + f.padEnd(24) + (out.match(/^\s*ok/gim) || []).length + ' checks, ' + ((Date.now() - t) / 1000).toFixed(1) + ' s');
  if (r.status !== 0) { bad++; console.log(fails.slice(0, 20).join('\n') || out.slice(-1500)); }
}
process.exit(bad ? 1 : 0);
