/* The desktop engine (desktop/native) against the browser's WebAssembly one: every kind of matrix, and whole impact and Quick runs.
   Skips with a note when the addon has not been built. node tests/native.test.js [threads] */
const TR = require('./load'), vm = require('vm'), fs = require('fs'), path = require('path'), la = TR.la;
if (!TR.speedTest) vm.runInThisContext(fs.readFileSync(path.join(__dirname, '../js/speed.js'), 'utf8'), { filename: 'speed.js' });
const N = require('../desktop/native').attach(TR);
if (!N) { console.log('ok   skipped: ' + require('../desktop/native').note); process.exit(0); }
let bad = 0;
const ok = (c, t) => { console.log((c ? 'ok   ' : 'FAIL ') + t); if (!c) bad++; };
const diff = (a, b) => { let d = 0, s = 0; for (let i = 0; i < a.length; i++) { d += (a[i] - b[i]) ** 2; s += b[i] ** 2; } return Math.sqrt(d / (s || 1)); };
const both = (f) => { la.use('wasm'); const w = f(); la.use('native'); return [w, f()]; };
const seeded = (n, s) => { const v = new Float64Array(n); for (let i = 0; i < n; i++) v[i] = ((s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff) / 0x7fffffff) - 0.5; return v; };
(async () => {
  la.use('wasm'); await la.ready();
  const T = +process.argv[2] || 2;
  ok(la.use('native') === 'native' && la.maxBytes > 1e9 && la.threads(T) === T, 'attached: ' + JSON.stringify(la.info()));
  const B = TR.speedBlock(24, 12, 12), n = B.n, rhs = Array.from({ length: 5 }, (_, i) => seeded(n, 7 + i)), P = B.K.P;
  { // product
    const [w, x] = both(() => la.mul(B.K, rhs[0])); ok(diff(x, w) < 1e-14, 'product, difference ' + diff(x, w).toExponential(1)); }
  for (const simd of ['sse2', 'avx2', 'avx512']) { // every instruction set this computer has
    if (N.simd(simd) !== simd) continue;
    const [w, x] = both(() => { const F = la.factor(B.K), r = { neg: F.neg, tiny: F.tiny.length, one: F.solve(B.b), many: F.solveMany(rhs), bare: F.solve(B.b, { refine: 0 }) }; F.refactor(B.K.clone().scale(2)); r.half = F.solve(B.b); r.last = F.last.res; F.free(); return r; });
    const d = Math.max(diff(x.one, w.one), diff(x.bare, w.bare), ...x.many.map((v, i) => diff(v, w.many[i])), 2 * diff(x.half, w.half));
    ok(d < 1e-9 && x.neg === 0 && !x.tiny && x.last < 1e-11, 'positive definite, ' + simd + ': difference ' + d.toExponential(1));
    const A = la.combine(1, B.K, -((3 * 2 * Math.PI * 1500) ** 2), B.M);
    const [wi, xi] = both(() => { const F = la.factor(A), r = { neg: F.neg, x: F.solve(B.b), res: F.last.res }; F.free(); return r; });
    ok(xi.neg === wi.neg && wi.neg > 0 && diff(xi.x, wi.x) < 1e-6 && xi.res < 1e-10, 'indefinite, ' + simd + ': ' + xi.neg + ' negative pivots, difference ' + diff(xi.x, wi.x).toExponential(1));
    const C = B.K.clone().scale(0.04); C.axpy(1e4, B.M);
    const [wc, xc] = both(() => { const F = la.factorC(A, C), r = F.solve(B.b, rhs[1].map((v) => 20 * v)), l = F.last.res; F.refactor(A, C); const q = F.solve(B.b, null); F.free(); return { r, q, l }; });
    ok(Math.max(diff(xc.r[0], wc.r[0]), diff(xc.r[1], wc.r[1]), diff(xc.q[1], wc.q[1])) < 1e-9 && xc.l < 1e-11, 'complex, ' + simd + ': difference ' + diff(xc.r[1], wc.r[1]).toExponential(1));
  }
  N.simd('');
  { // singular: a free block has six rigid motions; a zero diagonal needs the other scaling
    const G = TR.speedBlock(16, 8, 8, { free: true }), f = la.mul(G.K, seeded(G.n, 3)), [w, x] = both(() => { const F = la.factor(G.K), r = { tiny: F.tiny.length, neg: F.neg, x: F.solve(f), res: F.last.res }; F.free(); return r; });
    ok(w.tiny === 6 && x.tiny === 6 && x.neg === 0 && x.res < 1e-8, 'singular: ' + x.tiny + ' free motions, residual ' + x.res.toExponential(1));
    const Z = la.matrix(la.pattern(3, [{ ne: 1, m: 3, eq: Int32Array.of(0, 1, 2) }])); [[0, 0, 2], [1, 0, 1], [1, 1, 0], [2, 1, 3], [2, 2, 1]].forEach(([i, j, v]) => Z.add(i, j, v));
    const [zw, zx] = both(() => { const F = la.factor(Z), r = [F.neg, F.solve(Float64Array.of(1, 2, 3))]; F.free(); return r; }); ok(zw[0] === zx[0] && diff(zx[1], zw[1]) < 1e-12, 'zero on the diagonal: ' + zx[0] + ' negative pivots');
    const nan = B.K.clone(); nan.a[1000] = NaN; let msg = ''; try { la.factor(nan).free(); } catch (e) { msg = e.message; } ok(/finite/.test(msg), 'numbers that are not finite are refused');
  }
  { // the same answer on any number of threads
    const run = (t) => { la.threads(t); const F = la.factor(B.K), x = F.solveMany(rhs); F.free(); return x; }, a = run(1), b = run(2), c = run(5); la.threads(T);
    ok(a.every((v, i) => diff(b[i], v) < 1e-13 && diff(c[i], v) < 1e-13), 'one, two and five threads agree, ' + Math.max(...a.map((v, i) => diff(c[i], v))).toExponential(1)); }
  { // many more threads than cores, over and over: a hang here means threads are waiting for each other
    const { Worker } = require('worker_threads'), dog = new Worker("setTimeout(() => { require('fs').writeSync(1, 'FAIL the engine stopped responding\\n'); process.kill(process.pid, 'SIGKILL'); }, 120000)", { eval: true }); dog.unref();
    let worst = 0; const x0 = la.factor(B.K).solve(B.b); for (let k = 0; k < 24; k++) { la.threads([5, 8, 3, 12][k & 3]); const F = la.factor(B.K); worst = Math.max(worst, diff(F.solve(B.b), x0)); F.free(); } la.threads(T); await dog.terminate();
    ok(worst < 1e-13, '24 solves with up to 12 threads, largest difference ' + worst.toExponential(1)); }
  { // conjugate gradients
    for (const precond of ['ic', 'jacobi']) { const [w, x] = both(() => { let seen = 0; const r = la.pcg(B.K, B.b, { tol: 1e-9, precond, onIter: () => { seen++; } }); r.seen = seen; return r; }); ok(x.ok && diff(x.x, w.x) < 1e-6 && x.seen === x.iters && x.iters < 2 * w.iters, 'conjugate gradients, ' + precond + ': ' + x.iters + ' steps (browser ' + w.iters + '), difference ' + diff(x.x, w.x).toExponential(1)); }
    const H = la.matrix(la.pattern(6000, [{ ne: 5999, m: 2, eq: Int32Array.from({ length: 11998 }, (_, i) => (i + 1) >> 1) }])); for (let e = 0; e < 5999; e++) H.addElem(0, e, [1, -1, -1, 1]); for (let i = 0; i < 6000; i++) H.addDiag(i, 0.001);
    const f = seeded(6000, 5), [w, x] = both(() => la.pcg(H, f, { tol: 1e-10 })); ok(x.ok && diff(x.x, w.x) < 1e-7, 'conjugate gradients, one unknown per node: ' + x.iters + ' steps'); }
  { // frequencies, held and free
    const [w, x] = both(() => la.eigs({ K: B.K, M: B.M, n: 8 })); ok(x.ok && x.checked && diff(x.vals, w.vals) < 1e-8 && Math.max(...x.res) < 1e-6, 'eight frequencies, difference ' + diff(x.vals, w.vals).toExponential(1));
    const G = TR.speedBlock(12, 6, 6, { free: true }), [wf, xf] = both(() => la.eigs({ K: G.K, M: G.M, n: 9 })); ok(xf.vals.slice(0, 6).every((v) => v === 0) && diff(xf.vals, wf.vals) < 1e-7, 'free block: six zeros, then ' + Math.sqrt(xf.vals[6] / 39.478).toFixed(0) + ' Hz'); }
  { // stop, progress, no leftovers
    const G = TR.speedBlock(40, 20, 20), stop = new Int32Array(new SharedArrayBuffer(4)); let calls = 0, msg = '';
    try { la.factor(G.K, { stop, onProgress: () => { calls++; Atomics.store(stop, 0, 1); } }); } catch (e) { msg = e.message; } ok(calls > 0 && msg === 'Stopped.', 'Stop ends a factorisation');
    let ticks = 0; const F = await la.factorAsync(G.K, { tick: async () => { ticks++; await new Promise((r) => setImmediate(r)); } }), x = F.solve(G.b); ok(ticks > 0 && F.last.res < 1e-10 && x.length === G.n, 'in the background, ' + ticks + ' turns for the messages'); F.free();
    const est = la.estimate(G.K.P); ok(est.ok && est.bytes > 8 * est.nnz && est.seconds > 0, 'estimate ' + (est.bytes / 1e6).toFixed(0) + ' MB, ' + est.seconds.toFixed(1) + ' s'); }
  { // Quick and impact: whole runs with each engine
    const q = require('./native-cases'); await q.quick(TR, la, ok, diff); await q.impact(TR, la, ok, diff); }
  la.use('native'); la.threads(0);
  process.exitCode = bad ? 1 : 0;
})();
