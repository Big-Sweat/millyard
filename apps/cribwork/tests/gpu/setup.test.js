/* The processor half of the graphics-card solver, in plain Node: block layout, multigrid set-up, and how many iterations it takes. Run: node tests/gpu/setup.test.js */
const TR = require('../load'); require('./cases.js'); let bad = 0; const yes = (name, ok, more) => { if (!ok) bad++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${more}`); };
(async () => {
  await TR.la.ready(); yes('no card in Node, and no noise about it', !(await TR.gpu.ready()).ok && !(await TR.gpu.wants({ n: 1e6 }, { want: 'gpu' })), TR.gpu.info().why);
  const run = (name, k) => { const c = TR.gpuCases.list[name](k), H = TR.gpu.hierarchy(c.A, c.o), R = TR.la.pcg(c.A, c.b, { tol: 1e-8, maxIter: 300, precond: TR.gpu.precond(H) }), y = TR.la.mul(c.A, R.x); let s = 0, t = 0; for (let i = 0; i < y.length; i++) { s += (y[i] - c.b[i]) ** 2; t += c.b[i] ** 2; } return { n: c.A.n, its: R.iters, res: Math.sqrt(s / t), B: H.bytes / c.A.n, est: TR.gpu.estimate(c.A.P, c.o) / c.A.n }; };
  for (const [name, most, tol, k0 = 0.7, k1 = 1.2] of [['tet10 block', 24, 2e-8], ['hex20 block', 42, 2e-8], ['hex8 block', 18, 2e-8], ['stiff and soft, 1000 to 1', 26, 2e-8], ['heat, tet10', 24, 2e-8], ['slender beam', 90, 1e-5, 1, 1.3], ['thin plate, tet10', 90, 1e-6]]) { const a = run(name, k0), b = run(name, k1); yes(name, a.its <= most && b.its <= most && b.its <= 1.4 * a.its + 3 && a.res < tol && b.res < tol, `${a.n} and ${b.n} equations, ${a.its} and ${b.its} iterations, residual ${b.res.toExponential(1)}, ${b.B.toFixed(0)} bytes each (${b.est.toFixed(0)} guessed)`); }
  process.exit(bad ? 1 : 0);
})();
