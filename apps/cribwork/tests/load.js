/* Loads whatever modules exist, in contract order, into one global TR. Usage: const TR = require('./load')  */
const fs = require('fs'), path = require('path'), vm = require('vm');
const root = path.join(__dirname, '..', 'js');
const order = 'base schema la-wasm la elements materials fe statics contact dynamics thermal topo explicit-wasm explicit post fatigue geom step fem-asset io deck-k deck-apdl mesh-surf mesh-tet mesh-map mesh quick-wasm quick script'.split(' ');
for (const f of order) {
  const p = path.join(root, f + '.js');
  if (!fs.existsSync(p)) continue;
  try { vm.runInThisContext(fs.readFileSync(p, 'utf8'), { filename: p }); }
  catch (e) { console.error('load: ' + f + '.js is broken right now: ' + e.message); } // someone may be mid-edit; the rest still loads
}
const TR = (module.exports = globalThis.TR);
TR.testCtx = (o) => Object.assign({ results: {}, assets: {}, progress() {}, async tick() {} }, o || {});
