/* Runs inside a Web Worker of the test page: loads the app's modules and the test matrices, then does what it is told. */
self.window = undefined; const root = self.location.href.replace(/tests\/gpu\/.*$/, '');
'base schema la-wasm la pace gpu elements materials fe statics contact dynamics thermal topo speed'.split(' ').forEach((f) => importScripts(root + 'js/' + f + '.js'));
self.exports = {}; self.require = () => self.TR; importScripts(root + 'tests/samples.js'); self.TRSamples = self.exports; self.TR.mesh.pick = self.exports.pick; importScripts(root + 'tests/gpu/cases.js'); importScripts(root + 'tests/gpu/jobs.js');
self.onmessage = async (e) => { try { self.postMessage({ out: await self.JOBS[e.data[0]](...e.data.slice(1)) }); } catch (x) { self.postMessage({ err: String(x && (x.stack || x.message || x)) + (x && x.hint ? ' | ' + x.hint : '') }); } };
