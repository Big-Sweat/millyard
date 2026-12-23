/* Times the desktop engine on one core and on all of them, next to the browser's engine.
   node bench.js [nx,ny,nz] [threads]      default block 60,24,24 and every core */
'use strict';
const path = require('path'), fs = require('fs'), vm = require('vm'), root = path.join(__dirname, '..', '..');
const TR = require(path.join(root, 'tests', 'load.js'));
if (!TR.speedTest) vm.runInThisContext(fs.readFileSync(path.join(root, 'js', 'speed.js'), 'utf8'), { filename: 'speed.js' });
const N = require('./index.js').attach(TR), la = TR.la;
if (!N) { console.log(require('./index.js').note); process.exit(1); }
const size = (process.argv[2] || '60,24,24').split(',').map(Number), all = +process.argv[3] || la.threads(0);
const best = (n, f) => { let b = Infinity; for (let i = 0; i < n; i++) { const t = performance.now(); f(); b = Math.min(b, performance.now() - t); } return b; };
(async () => {
  la.use('wasm'); await la.ready();
  const B = TR.speedBlock(...size), S = la.symbolic(B.K.P), i = N.info(), Q = TR.quick, rows = {}, eight = Array.from({ length: 8 }, () => B.b);
  console.log(`${i.simd}, ${i.cores} cores (${i.logical} threads), ${(i.memory / 1e9).toFixed(0)} GB. Block of ${size.join(' x ')} bricks: ${B.n} equations, factor ${(S.nnz / 1e6).toFixed(1)} M numbers, ${(S.flops / 1e9).toFixed(1)} Gflop`);
  const put = (k, v, f) => { (rows[k] = rows[k] || [])[f] = v; };
  const block = Q && Object.assign(Q.newModel(), { features: [Q.newFeature('block', { id: 'b', p: { x: 0.12, y: 0.06, z: 0.03 } }), Q.newFeature('hole', { id: 'h', at: [0, 0, 0.03], p: { r: 0.012 } })], marks: [Q.newMark('held', ['b:0:0:0']), Q.newMark('force', ['b:0:0:1'], { F: [0, 0, -500] })] });
  for (const [col, engine, threads] of [[0, 'wasm', 1], [1, 'native', 1], [2, 'native', all]]) {
    la.use(engine); if (engine === 'native') la.threads(threads);
    let F = null;
    put('factorise', best(3, () => { if (F) F.refactor(B.K); else F = la.factor(B.K); }), col);
    put('solve, 1 load', best(3, () => F.solve(B.b, { refine: 0 })), col); put('solve, 8 loads', best(3, () => F.solveMany(eight)), col); F.free();
    put('10 products', best(3, () => { for (let k = 0; k < 10; k++) la.mul(B.K, B.b); }), col);
    put('conjugate gradients', best(2, () => la.pcg(B.K, B.b, { tol: 1e-8, ...B.at })), col);
    put('10 frequencies', best(1, () => la.eigs({ K: B.K, M: B.M, n: 10, check: false })), col);
    if (Q) { const o = { model: block, mat: TR.schema.library[0], level: 1, warm: false, keep: false, tune: { cells: 1e6, tris: 20000 } }; let t = Infinity; for (let k = 0; k < 2; k++) { const a = performance.now(); await Q.solve(o); t = Math.min(t, performance.now() - a); } put('Quick, 1 M cells', t, col); }
    if (TR.solvers && TR.solvers.explicit) put('impact, 200 steps', await impact(), col);
  }
  const p = (s, n) => String(s).padStart(n);
  console.log('milliseconds'.padEnd(22) + p('browser', 10) + p('1 core', 10) + p(all + ' cores', 10) + p('from cores', 12) + p('from browser', 14));
  for (const k in rows) { const [w, a, b] = rows[k]; console.log(k.padEnd(22) + p(w.toFixed(0), 10) + p(a.toFixed(0), 10) + p(b.toFixed(0), 10) + p((a / b).toFixed(2) + 'x', 12) + p((w / b).toFixed(2) + 'x', 14)); }
})();

/* an aluminium plate hit by a steel ball, time per 200 steps */
let hit = null;
async function impact() {
  const S = TR.schema, lib = (id) => Object.assign(S.defaults(S.material), JSON.parse(JSON.stringify(TR.explicit.materials.find((m) => m.id === id))), { id, name: id });
  const part = (id, shape, p, mat, t) => S.newPart(S.shape[shape].kind, { type: 'shape', shape, p: Object.assign(S.defaults(S.shape[shape]), p) }, { id, name: id, mat, place: { t, r: [0, 0, 0] } });
  if (!hit) {
    const d = S.newDoc('t'); d.materials = [lib('im-al6061'), lib('im-4340')]; d.parts = [part('plate', 'box', { x: 0.06, y: 0.06, z: 0.006 }, 'im-al6061', [0, 0, 0]), part('ball', 'sphere', { r: 0.006 }, 'im-4340', [0, 0, 0.0125])]; Object.assign(d.mesh, { order: 'linear', method: 'hex', size: 0.001 });
    const a = S.newAnalysis('explicit'); Object.assign(a.set, { tEnd: 6e-6, nOut: 1 }); a.loads = [S.newLoad('initVel', { scope: { kind: 'body', items: [['ball', 0]] }, mag: 600, dir: [0, 0, -1] })]; d.analyses = [a];
    const c = TR.testCtx(), g = await TR.geom.build(d, {}), m = await TR.mesh.build(d, g, () => {}, c); hit = [d, g, m, a, c];
  }
  const t = performance.now(), r = await TR.solvers.explicit(...hit); return ((performance.now() - t) * 200) / r.stats.steps;
}
