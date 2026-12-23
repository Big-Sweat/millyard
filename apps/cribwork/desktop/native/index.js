/* Finds the compiled engine and hands it to Cribwork as TR.native. Works in Node, in Electron's main process and in its workers.
     require('cribwork-native').attach(TR)  -> TR.native, or null when there is no build for this computer (then the browser engine stays in use)
   js/la.js does this by itself in Electron; set globalThis.CRIBWORK_NATIVE to this folder if it lives somewhere unusual. */
'use strict';
const path = require('path'), fs = require('fs');

function load() {
  const real = __dirname.replace(/app\.asar(?=[\\/]|$)/, 'app.asar.unpacked'), tag = process.platform + '-' + process.arch, tries = [], notes = [];
  for (const d of new Set([real, __dirname])) tries.push(path.join(d, 'build', 'Release', 'cribwork.node'), path.join(d, 'prebuilds', tag, 'cribwork.node'), path.join(d, 'cribwork.node'));
  for (const f of tries) if (fs.existsSync(f)) try { return { addon: require(f), file: f }; } catch (e) { notes.push(f + ': ' + e.message); }
  exports.note = notes.join('\n') || 'no compiled engine for ' + tag;
  return null;
}

/* a model in its own growing memory: the same object the WebAssembly build gives */
function model(make) { const memory = new WebAssembly.Memory({ initial: 256, maximum: 65536 }), x = make(memory); x.memory = memory; return x; }

let engine; // undefined = not looked for yet
function get() {
  if (engine !== undefined) return engine;
  const l = load();
  if (!l) return (engine = null);
  const a = l.addon;
  return (engine = Object.assign({}, a, { file: l.file, quick: () => model(a.quick), explicit: () => model(a.explicit) }));
}
exports.get = get;
exports.attach = function (TR) {
  const n = get();
  if (!n) return null;
  TR.native = n;
  if (TR.la && TR.la.use) TR.la.use('native');
  return n;
};
