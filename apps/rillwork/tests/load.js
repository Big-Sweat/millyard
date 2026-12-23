/* The whole engine in plain Node, in the finished program's load order, with the native core and the graphics card of this computer.
   const MR = require('./load.js')
   Environment: NATIVE=0 leaves the native core out, CARD=0 the graphics card, THREADS=n limits the processor (default: all). */
const fs = require('fs'),
  os = require('os'),
  path = require('path'),
  vm = require('vm'),
  dir = path.join(__dirname, '..'),
  target = { win32: 'win-x64', linux: 'linux-x64', darwin: 'mac-' + process.arch }[process.platform];
globalThis.self = globalThis;
globalThis.Delaunator = require(path.join(dir, 'delaunator.min.js'));
globalThis.postMessage = m => m.ev === 'log' && !process.env.QUIET && console.log('  | ' + m.text);
if (process.env.NATIVE !== '0') {
  // both add-ons have to lie in one folder, as they do in the installed program
  const at = fs.mkdtempSync(path.join(os.tmpdir(), 'rillwork-'));
  for (const [part, file] of [['core', 'millrace-core.node'], ['gpu', 'millrace-gpu.node']]) {
    const from = path.join(dir, part, 'bin', target, file);
    if (fs.existsSync(from) && !(part === 'gpu' && process.env.CARD === '0')) fs.copyFileSync(from, path.join(at, file));
  }
  globalThis.MRHOST = { require, addons: at, cores: os.cpus().length, os: process.platform };
  process.on('exit', () => {
    try {
      fs.rmSync(at, { recursive: true, force: true });
    } catch (e) {} // Windows keeps a loaded library locked until the program has gone
  });
}
const parts = JSON.parse(fs.readFileSync(path.join(dir, 'parts.json'), 'utf8'));
for (const f of ['mesh.js', 'solver.js', 'native.js', 'gpu.js', ...parts.worker, ...parts.both, 'schema.js', 'worker.js'])
  if (fs.existsSync(path.join(dir, f))) vm.runInThisContext(fs.readFileSync(path.join(dir, f), 'utf8'), { filename: f });
const MR = globalThis.MR;
if (process.env.THREADS && MR.core) MR.core.setThreads(+process.env.THREADS);
// every built-in example as a ready solver
MR.testCases = () => {
  const all = [...MR.schema.examples];
  for (const e of MR.schemaExt || []) for (const x of e.examples || []) if (!all.some(q => q.id === x.id)) all.push(x);
  return all;
};
MR.testSolver = x => {
  const s = MR.defaultSetup();
  let m = MR.build(x.template, x.params, x.extra);
  for (const z of m.zones) s.bc[z.name] = MR.defaultBC(z.type, z.name);
  if (x.setup) x.setup(s);
  if (MR.prepareMesh) m = MR.prepareMesh(m, s) || m;
  for (const z of m.zones) if (!s.bc[z.name]) s.bc[z.name] = MR.defaultBC(z.type, z.name);
  return new MR.Solver(m, s);
};
module.exports = MR;
