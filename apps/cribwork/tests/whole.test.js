/* What the desktop engine does around the equation solver, against the JavaScript it stands in for: ordering, matrices of whole blocks of solids, stress.
   Skips with a note when the addon has not been built. Run: node tests/whole.test.js */
const TR = require('./load'), S = require('./samples'), Sc = TR.schema, la = TR.la, FE = TR.fe;
const N = require('../desktop/native').attach(TR);
if (!N) { console.log('ok   skipped: ' + require('../desktop/native').note); process.exit(0); }
let bad = 0;
const ok = (c, t) => { console.log((c ? 'ok   ' : 'FAIL ') + t); if (!c) bad++; };
const diff = (a, b) => { let d = 0, s = 0; for (let i = 0; i < a.length; i++) { d += (a[i] - b[i]) ** 2; s += b[i] ** 2; } return Math.sqrt(d / (s || 1)); };
const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
const face = (p, ...f) => ({ kind: 'face', items: f.map((i) => [p, i]) }), L = (k, o) => Sc.newLoad(k, Object.assign({ id: k + Math.random() }, o));
/* the box with every inner and outer node moved a little, so no element is a plain brick */
const bent = (m, by) => { for (let i = 0; i < m.nn; i++) { const [x, y, z] = m.X.subarray(3 * i, 3 * i + 3); m.X[3 * i] += by * Math.sin(170 * y + 90 * z); m.X[3 * i + 1] += by * Math.sin(140 * x + 60 * z + 1); m.X[3 * i + 2] += by * Math.sin(110 * x + 150 * y + 2); } return m; };
const system = (doc, mesh, loads, set) => { const keep = TR.mesh.pick, a = Sc.newAnalysis('static', { id: 'a' + Math.random(), loads }); Object.assign(a.set, set); doc.analyses.push(a); TR.mesh.pick = S.pick; try { return FE.build(doc, null, mesh, a, TR.testCtx()); } finally { TR.mesh.pick = keep; } };
const both = (f) => { la.use('wasm'); const w = f(); la.use('native'); la.threads(3); return [w, f()]; };
(async () => {
  la.use('wasm'); await la.ready();
  const ortho = { ortho: [[1.4e11, 9e9, 1.1e10, 0.3, 0.4, 0.28, 5e9, 3.5e9, 4.5e9]] };
  for (const type of ['tet4', 'tet10', 'hex8', 'hex20', 'wedge6', 'wedge15']) for (const [name, over, by] of [['steel', {}, 0], ['steel, bent', {}, 4e-4], ['nearly incompressible, bent', { nu: 0.49 }, 4e-4], ['orthotropic, bent', ortho, 4e-4]]) {
    const mesh = bent(S.box('p1', type, [5, 4, 3], [0.05, 0.04, 0.03]), by), doc = S.doc(['p1']); Object.assign(doc.materials[0], over);
    /* a remote load brings elements with constrained nodes, which go the old way */
    const loads = [L('fixed', { scope: face('p1', 0) }), L('remoteForce', { scope: face('p1', 1), at: [0.1, 0.02, 0.01], mag: 100, behave: 'rigid' })], v = (n) => Float64Array.from({ length: n }, (_, i) => 1e-6 * Math.sin(i * 12.9898));
    const [w, x] = both(() => { const s = system(doc, mesh, loads), sc = Float64Array.from({ length: mesh.stats.ne }, (_, i) => 0.2 + (i % 7) / 9), u = v(s.nf); return { used: !!FE.packed(s.blocks[0], null), K: s.Kmat().a, Ks: s.Kmat({ scale: sc }).a, M: s.Mmat().a, Ml: s.Mmat({ lumped: true }).a, ku: s.Kmul(u), mu: s.Mmul(u), st: TR.statics.stresses(s, u, null, null) }; });
    const d = { K: diff(x.K, w.K), scaled: diff(x.Ks, w.Ks), M: diff(x.M, w.M), lumped: diff(x.Ml, w.Ml), Ku: diff(x.ku, w.ku), Mu: diff(x.mu, w.mu), stress: diff(x.st.sig, w.st.sig), strain: diff(x.st.eps, w.st.eps) }, top = Math.max(...Object.values(d));
    ok(x.used && !w.used && top < 1e-13, type + ', ' + name + ': largest difference ' + top.toExponential(1) + (top < 1e-13 ? '' : ' ' + JSON.stringify(d)));
  }
  /* a curved, warped sheet of shells */
  const sheet = (type, nx, ny) => { const X = [], c = [], id = (i, j) => i + (nx + 1) * j; for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) { const x = i / nx, y = j / ny; X.push(0.1 * x + 0.002 * Math.sin(9 * y), 0.08 * y + 0.001 * Math.sin(7 * x), 0.01 * Math.sin(3 * x) * Math.cos(2 * y)); } for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) { const q = [id(i, j), id(i + 1, j), id(i + 1, j + 1), id(i, j + 1)]; if (type === 'shl4') c.push(...q); else c.push(q[0], q[1], q[2], q[0], q[2], q[3]); }
    const nn = X.length / 3, conn = Int32Array.from(c), ne = c.length / TR.ET[type].npe, line = []; for (let j = 0; j < ny; j++) line.push(id(0, j), id(0, j + 1)); return { nn, X: Float64Array.from(X), blocks: [{ type, part: 'p1', ne, conn, e0: 0 }], facets: {}, lines: { 'p1:0': { npl: 2, n: ny, conn: Int32Array.from(line) } }, points: {}, partNodes: { p1: Int32Array.from({ length: nn }, (_, i) => i) }, h: { p1: 0.01 }, stats: { ne }, warnings: [] }; };
  for (const type of ['shl4', 'shl3']) for (const [name, over, part] of [['steel', {}, {}], ['orthotropic', ortho, {}], ['nodes on the top face', {}, { shellOff: 'top' }]]) {
    const mesh = sheet(type, 9, 7), doc = S.doc(['p1']); Object.assign(doc.materials[0], over); Object.assign(doc.parts[0], { kind: 'surface', thick: 0.003 }, part);
    const [w, x] = both(() => { const s = system(doc, mesh, [L('fixed', { scope: { kind: 'edge', items: [['p1', 0]] } })]), u = Float64Array.from({ length: s.nf }, (_, i) => 1e-5 * Math.sin(i * 7.77)); return { used: !!FE.packed(s.blocks[0], null), K: s.Kmat().a, M: s.Mmat().a, Ml: s.Mmat({ lumped: true }).a, ku: s.Kmul(u), mu: s.Mmul(u) }; });
    const d = { K: diff(x.K, w.K), M: diff(x.M, w.M), lumped: diff(x.Ml, w.Ml), Ku: diff(x.ku, w.ku), Mu: diff(x.mu, w.mu) }, top = Math.max(...Object.values(d)); ok(x.used && !w.used && top < 1e-13, type + ', ' + name + ': largest difference ' + top.toExponential(1) + (top < 1e-13 ? '' : ' ' + JSON.stringify(d)));
  }
  /* large strain, yielding, rubber: forces, tangent and history after three looks, forward and back, then the stress */
  const mats = { elastic: {}, 'yielding, straight curve': { plastic: 'bilinear', Sy: 2.5e8, Et: 5e9 }, 'yielding, back stress': { plastic: 'multi', hard: 'kin', curve: [[0, 2.4e8], [0.01, 3e8], [0.05, 3.6e8]] }, 'yielding, softer again': { plastic: 'multi', curve: [[0, 2.4e8], [0.01, 3e8], [0.05, 2.8e8]] }, orthotropic: ortho,
    'rubber, neo-Hooke': { hyper: 'neo', hc: [[6e5]], d1: 1e-8 }, 'rubber, five constants': { hyper: 'mr5', hc: [[2e5], [1e5], [1e4], [5e3], [2e3]], d1: 2e-8 }, 'rubber, Yeoh': { hyper: 'yeoh', hc: [[3e5], [-1e4], [2e3]], d1: 2e-8 }, 'rubber, Ogden': { hyper: 'ogden1', hc: [[6e5], [2.6]], d1: 2e-8 } };
  for (const type of ['tet4', 'tet10', 'hex8', 'hex20', 'wedge6', 'wedge15']) { let top = 0, worst = '', used = true, runs = 0; for (const name in mats) for (const large of [false, true]) for (const hot of [false, true]) {
    if (hot && !/elastic|back/.test(name)) continue; if (!large && !/yield|rubber/.test(name)) continue; // those are linear
    const mesh = bent(S.box('p1', type, [5, 4, 3], [0.05, 0.04, 0.03]), 4e-4), doc = S.doc(['p1']); Object.assign(doc.materials[0], mats[name]); const soft = /rubber/.test(name), loads = [L('fixed', { scope: face('p1', 0) }), L('remoteDisp', { scope: face('p1', 1), uz: -1e-4 })]; if (hot) loads.push(L('tempLoad', { T: { fn: '330+800*x' } }));
    const [w, x] = both(() => {
      const sys = system(doc, mesh, loads, { large }), m = new TR.statics.Model(sys), o = {}, amp = soft ? 4e-3 : 3e-4; m.start(0); o.used = !!FE.packedNL(sys.blocks[0], null, large); m.step(1, 1);
      for (const [k, f] of [[1, 1], [2, 1.6], [3, -0.8]]) { const u = Float64Array.from({ length: sys.nf }, (_, i) => 0); for (let n = 0; n < sys.nn; n++) { const [a, b, c] = sys.X.subarray(3 * n, 3 * n + 3), d = sys.off[n]; u[d] = f * amp * Math.sin(30 * a) * (1 + 20 * c); u[d + 1] = f * amp * 0.7 * Math.sin(40 * a + 20 * b); u[d + 2] = -f * amp * (50 * a) ** 2 * 0.4; } o['ok' + k] = m.eval(u, { K: true }); o['f' + k] = m.fnl; o['r' + k] = m.rhs.slice(); o['K' + k] = m.A.a.slice(); o['h' + k] = m.h1[0].slice(); m.commit(u); o.u = u; }
      const st = TR.statics.stresses(sys, o.u, m.h0, m.T); o.sig = st.sig; o.eps = st.eps; if (st.epeq) o.epeq = st.epeq; return o; });
    runs++; used = used && x.used && !w.used; for (const k in w) { const e = typeof w[k] === 'boolean' ? (k !== 'used' && w[k] !== x[k] ? 1 : 0) : diff(x[k], w[k]); if (!(e <= top)) { top = e; worst = name + (large ? ', large' : '') + (hot ? ', hot' : '') + ': ' + k; } if (k[0] === 'o' && k !== 'ok' && w[k] === false) worst += ' (' + k + ' refused)'; }
  } ok(used && top < 1e-11, type + ', ' + runs + ' nonlinear cases: largest difference ' + top.toExponential(1) + ' (' + worst + ')'); }
  { // an orthotropic part that is turned keeps its own axes: those blocks stay with the JavaScript
    const mesh = S.box('p1', 'hex8', [5, 4, 3], [0.05, 0.04, 0.03]), doc = S.doc(['p1']); Object.assign(doc.materials[0], ortho); doc.parts[0].place = { t: [0, 0, 0], r: [0, 0, 0.5] };
    const [w, x] = both(() => { const s = system(doc, mesh, [L('fixed', { scope: face('p1', 0) })]); return { K: s.Kmat().a, free: !FE.packed(s.blocks[0], null) && !FE.packedNL(s.blocks[0], null, true) }; }); ok(x.free && diff(x.K, w.K) < 1e-14, 'turned orthotropic part'); }
  { // same bits on any number of threads
    const mesh = bent(S.box('p1', 'tet10', [14, 9, 8], [0.14, 0.09, 0.08]), 4e-4), doc = S.doc(['p1']), s = system(doc, mesh, [L('fixed', { scope: face('p1', 0) })]), u = Float64Array.from({ length: s.nf }, (_, i) => Math.sin(i));
    const run = (t) => { la.threads(t); return [s.Kmat().a, s.Kmul(u), TR.statics.stresses(s, u, null, null).sig]; }, a = run(1); ok([2, 3, 8].every((t) => run(t).every((r, i) => same(r, a[i]))), 'one, two, three and eight threads give the same bits');
    const flip = { ...mesh, X: mesh.X.map((q, i) => (i % 3 === 0 ? -q : q)) }; let msg = ''; try { system(doc, flip, [L('gravity', {})], { weak: true }).Kmat(); } catch (e) { msg = e.message; } ok(/inside out/.test(msg), 'folded elements are refused: ' + msg);
  }
  /* ordering, matrix layout and the choice of a solver */
  const layout = (mesh, nd) => { const b = mesh.blocks[0], npe = TR.ET[b.type].npe, m = npe * nd, eq = new Int32Array(b.ne * m); b.conn.forEach((q, i) => { for (let k = 0; k < nd; k++) eq[nd * i + k] = nd * q + k - 3 * nd; }); return la.pattern(nd * mesh.nn - 3 * nd, [{ ne: b.ne, m, eq }]); };
  for (const [name, mesh, nd] of [['tet10 block', S.box('p1', 'tet10', [16, 9, 8], [0.2, 0.1, 0.1]), 3], ['hex20 plate', S.box('p1', 'hex20', [20, 20, 3], [0.2, 0.2, 0.03]), 3], ['hex8 bar, one unknown a node', S.box('p1', 'hex8', [60, 12, 12], [0.6, 0.1, 0.1]), 1], ['shells', sheet('shl4', 60, 60), 6]]) {
    const [w, x] = both(() => layout(mesh, nd)); ok(same(x.ptr, w.ptr) && same(x.idx, w.idx), name + ': the matrix has the same places, ' + x.nnz);
    la.use('wasm'); const a = la.symbolic(w); la.use('native'); const runs = [1, 2, 7].map((t) => { la.threads(t); return N.order(x.n, x.ptr, x.idx); }), b = runs[0], seen = new Uint8Array(x.n); for (const v of b.perm) seen[v]++;
    ok(seen.every((v) => v === 1) && runs.every((r) => ['perm', 'fc', 'rp', 'rows', 'px', 'spar', 'bpos', 'inv', 'eqAt', 'snOf'].every((k) => same(r[k], b[k]))) && b.nnz < 1.08 * a.nnz && b.flops < 1.2 * a.flops, name + ': same order on one, two and seven threads; factor ' + (b.nnz / a.nnz).toFixed(3) + ' and work ' + (b.flops / a.flops).toFixed(3) + ' times the JavaScript one’s');
    const g = la.guess(x), e = la.estimate(x), r = [g.bytes / e.bytes, g.flops / e.flops]; ok(r[0] > 0.6 && r[0] < 1.65 && r[1] > 0.41 && r[1] < 2.4, name + ': memory guessed ' + r[0].toFixed(2) + ' and work ' + r[1].toFixed(2) + ' times the true numbers');
    const f = layout(mesh, nd); ok(la.fits(f, { bytes: 10 * e.bytes, flops: 10 * e.flops }) && !la.fits(f, { bytes: e.bytes / 10 }) && !la.fits(f, { flops: e.flops / 10 }) && !f._sym && la.fits(f, { bytes: 1.01 * e.bytes, flops: 1.01 * e.flops }) && !!f._sym && !la.fits(layout(mesh, nd), { bytes: 0.99 * e.bytes }), name + ': the full ordering is made only when it is close');
  }
  { const sys = system(S.doc(['p1']), S.box('p1', 'tet10', [10, 5, 5], [0.2, 0.1, 0.1]), [L('fixed', { scope: face('p1', 0) })]), A = sys.Kmat(), T = new TR.statics.Solver('iterative'), b = Float64Array.from({ length: sys.n }, (_, i) => Math.sin(i)); T.set(A); const x = T.solve(b), none = !A.P._sym, e = T.est; T.free(); ok(none && x.length === sys.n && e.bytes > 0 && !!A.P._sym, 'the iterative solver never orders the matrix, but the cost of a direct one can still be asked for'); }
  process.exitCode = bad ? 1 : 0;
})();
