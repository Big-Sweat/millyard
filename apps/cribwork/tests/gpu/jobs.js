/* What the worker can be asked to do. Every job returns plain data; run.js judges it. */
(function () {
  'use strict';
  const TR = self.TR, now = () => performance.now() / 1000;
  self.JOBS = {
    async info() { await TR.la.ready(); return TR.gpu.ready(); },
    /* one matrix: the card against the direct solver */
    async linear(name, k, o, direct) {
      await TR.la.ready(); const c = TR.gpuCases.list[name](k), R = await TR.gpu.pcg(c.A, c.b, Object.assign({ tol: 1e-9 }, c.o, o)), n = c.b.length, y = TR.la.mul(c.A, R.x), out = { n, its: R.iters, ok: R.ok, why: R.why, res: R.res, updates: R.updates, rounds: R.rounds.map((r) => r[0] + ':' + r[1].toExponential(0) + '>' + r[2].toExponential(0)).join(' '), levels: R.levels, bytes: R.bytes / n, setup: R.setup, time: R.time };
      let s = 0, t = 0; for (let i = 0; i < n; i++) { s += (y[i] - c.b[i]) ** 2; t += c.b[i] ** 2; } out.res2 = Math.sqrt(s / t); // measured again, not taken on trust
      if (direct) { const F = TR.la.factor(c.A), x = F.solve(c.b); F.free(); let e = 0, m = 0; for (let i = 0; i < n; i++) { e = Math.max(e, Math.abs(x[i] - R.x[i])); m = Math.max(m, Math.abs(x[i])); } out.err = e / m; } return out;
    },
    /* whole analyses through TR.solve: the card against the processor */
    async solve(what) {
      await TR.la.ready(); const S = self.TRSamples, Sc = TR.schema, face = (p, ...f) => ({ kind: 'face', items: f.map((i) => [p, i]) }), L = (kind, o) => Sc.newLoad(kind, Object.assign({ id: kind + Math.random() }, o)), said = [];
      const heat = what === 'heat' || what === 'warming', box = S.box('p1', what === 'topo' ? 'hex8' : 'tet10', what === 'topo' ? [16, 8, 4] : heat ? [10, 8, 8] : [10, 4, 4], what === 'topo' ? [0.2, 0.1, 0.05] : [0.1, 0.04, 0.04]), A0 = face('p1', 0), A1 = face('p1', 1), out = {};
      const loads = heat ? [L('temp', { scope: A0, T: 300 }), L('convection', { scope: A1, h: 500, T: 400 })] : [L('fixed', { scope: A0 }), L('force', { scope: A1, mag: what === 'linear' ? 1000 : what === 'large' ? 4e5 : what === 'yield' ? 3.6e4 : 1000 })];
      for (const solver of ['direct', 'gpu']) {
        const doc = S.doc(['p1']); if (what === 'yield') Object.assign(doc.materials[0], { plastic: 'bilinear', Sy: 2.5e8, Et: 2e9 }); const type = what === 'heat' ? 'thermal' : what === 'warming' ? 'thermalT' : what === 'topo' ? 'topo' : 'static', set = Object.assign(Sc.defaults(Sc.analysis[type]), { solver }, what === 'large' ? { large: true } : what === 'warming' ? { tEnd: 50, dt: 5 } : what === 'topo' ? { iters: 12 } : {});
        const a = Sc.newAnalysis(type, { id: 'a', loads, set }); doc.analyses.push(a); TR.gpu.minEq = solver === 'gpu' ? 300 : 1e12; if (type !== 'static' && solver === 'gpu') set.solver = 'gpu';
        const t = now(), ctx = { results: {}, assets: {}, progress() {}, async tick() {} }, r = await TR.solve(doc, null, box, 'a', ctx), s = r.sets[r.sets.length - 1]; out[solver] = { method: r.stats.method, eqs: r.stats.eqs, iters: r.stats.iters, cg: r.stats.cg, time: now() - t, warnings: r.warnings, ok: r.ok }; said.push(what === 'topo' ? r.dens : heat ? s.T : s.u);
      }
      let e = 0, m = 0; for (let i = 0; i < said[0].length; i++) { e = Math.max(e, Math.abs(said[0][i] - said[1][i])); m = Math.max(m, Math.abs(said[0][i])); } out.off = e / m; return out;
    },
    /* the card disappears between two solves */
    async loss() {
      await TR.la.ready(); const c = TR.gpuCases.list['hex8 block'](0.6), said = [], C = new TR.gpu.Card('gpu', (t) => said.push(t)), a = await C.take(c.A, c.o), x = a && (await C.solve(c.b, {})); TR.gpu.close(); const b = await C.take(c.A, c.o), y = b && (await C.solve(c.b, {})), D = new TR.gpu.Card('gpu', (t) => said.push(t)), again = await D.take(c.A, c.o); D.free(); return { before: !!x, after: !!y, said, again };
    },
    /* a matrix that isn't positive definite has to be turned down, not answered */
    async odd() { await TR.la.ready(); const c = TR.gpuCases.list['hex8 block'](0.6), d = c.A.diag(); let s = 0; for (const v of d) s += v / d.length; for (let i = 0; i < d.length; i++) c.A.addDiag(i, -0.05 * s); const said = [], C = new TR.gpu.Card('gpu', (t) => said.push(t)), t = await C.take(c.A, c.o), x = t && (await C.solve(c.b, {})); C.free(); return { answered: !!x, said }; }
  };
})();
