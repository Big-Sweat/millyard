/* Loads the modules into one global SW, in page order. const SW = require('./load') */
const fs = require('fs'), path = require('path'), vm = require('vm'), root = path.join(__dirname, '..', 'js');
for (const f of ['base', 'fast-wasm', 'fast', 'coat', 'mie', 'shapes', 'po', 'mesh', 'solve', 'remesh', 'mom', 'map', 'io', 'checks', 'bench', 'coats']) { const p = path.join(root, f + '.js'); if (fs.existsSync(p)) vm.runInThisContext(fs.readFileSync(p, 'utf8'), { filename: p }); }
globalThis.SW.io.make = (o) => require('../vendor/occt-import-js.js')(o);
module.exports = globalThis.SW;
