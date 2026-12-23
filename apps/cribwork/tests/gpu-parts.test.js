/* The processor half of the graphics-card solver on all cores (desktop/native/src/mg.h) against the same steps in JavaScript: every step on its own, then the
   whole hierarchy, on 1, 2 and 8 threads. Skips with a note when the engine has not been built. node tests/gpu-parts.test.js */
const TR = require('./load'), la = TR.la, G = TR.gpu; require('./gpu/cases.js');
const N = require('../desktop/native').attach(TR); if (!N || !N.mgShape) { console.log('ok   skipped: ' + (require('../desktop/native').note || 'an engine from before this')); process.exit(0); }
let bad = 0; const ok = (c, t) => { console.log((c ? 'ok   ' : 'FAIL ') + t); if (!c) bad++; };
const { hand: H, cores: C, strong, aggregate, rowSums } = G.parts;
/* largest difference over the largest number, and Infinity for another length */
const off = (a, b) => { if (a.length !== b.length) return Infinity; let d = 0, m = 0; for (let i = 0; i < a.length; i++) { d = Math.max(d, Math.abs(a[i] - b[i])); m = Math.max(m, Math.abs(b[i])); } return m ? d / m : d; };
const same = (a, b) => { if (!a !== !b) return false; if (!a) return true; if (a.length !== b.length) return false; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false; return true; };
const cols = (A, B) => same(A.len, B.len) && A.chunks.length === B.chunks.length && A.chunks.every((c, i) => same(c.sp, B.chunks[i].sp) && same(c.cols, B.chunks[i].cols)), vals = (A, B) => Math.max(...A.chunks.map((c, i) => off(c.vals, B.chunks[i].vals)));
/* one number for all bits of a hierarchy */
const print = (H) => { let h = 7; const eat = (a) => { if (!a) return; const v = new Uint32Array(a.buffer, a.byteOffset, a.byteLength >> 2); for (let i = 0; i < v.length; i++) h = (Math.imul(h, 16777619) ^ v[i]) >>> 0; h = (Math.imul(h, 31) + v.length) >>> 0; }, sell = (S) => { if (S) for (const c of S.chunks) { eat(c.sp); eat(c.cols); eat(c.vals); } }; const sh = H.shape; [sh.pos, sh.len, sh.at, sh.node, sh.map && sh.map.src, sh.map && sh.map.blk].forEach(eat); for (const L of H.levels) { sell(L.A); if (L.pairs) eat(L.pairs.cv); eat(L.D); eat(L.I); eat(L.S); eat(L.inv); eat(Float64Array.of(L.top || 0)); if (L.T) { sell(L.T.P); sell(L.T.R); } } return h; };

(async () => {
  la.use('wasm'); await la.ready(); la.use('native');
  const sizes = { 'tet10 block': 0.9, 'hex20 block': 0.8, 'hex8 block': 1, 'thin plate, tet10': 0.8, 'slender beam': 1, 'flattened elements': 0.45, 'stiff and soft, 1000 to 1': 0.9, 'heat, tet10': 1, shells: 1.5, 'shells on a block': 1.4 };
  for (const name of Object.keys(sizes)) {
    const c = TR.gpuCases.list[name](sizes[name]), o = Object.assign({ limit: name === 'hex8 block' ? 1e6 : undefined }, c.o); la.threads(2);
    /* the steps one by one, each on what JavaScript made of the step before */
    const a = G.shape(c.A.P, Object.assign({ plain: true }, o)), b = G.shape(c.A.P, o), P = c.A.P; let e = 0; const worst = (what, v, most) => { if (!(v <= most)) { ok(false, `${name}: ${what} off by ${v}`); } e = Math.max(e, v); }, equal = (what, v) => { if (!v) ok(false, `${name}: ${what} differs`); };
    equal('shape', b.map && ['nb', 'nu', 'n2', 'bs', 'nk', 'wide'].every((k) => a[k] === b[k]) && ['pos', 'ob', 'comp', 'at', 'len', 'held', 'kind', 'node'].every((k) => same(a[k], b[k])) && (!a.first || same(a.first, b.first.subarray(0, a.nb))));
    const lev = (sh) => ({ nb: sh.nb, nu: sh.nu, n2: sh.n2, bs: sh.bs, nk: sh.nk, held: sh.held }); let L = lev(a), M = lev(b); H.fine(c.A, a, L, o.limit); C.fine(c.A, b, M, o.limit); equal('columns', cols(M.A, L.A)); worst('values', vals(M.A, L.A), 2e-7); worst('diagonal', off(M.D, L.D), 1e-13); worst('row sums', off(M.S, rowSums(L)), 2e-7); worst('scale', Math.abs(M.scale / L.scale - 1), 1e-13);
    H.jacobi(L); C.jacobi(M); worst('block inverses', off(M.I, L.I), 3e-6); L.B = H.modes(a, a.nk); worst('rigid motions', off(C.modes(b, b.nk), L.B), 1e-12);
    let theta = a.bs === 1 ? G.opt.thetaHeat : G.opt.theta, depth = 0;
    for (; L.nb * L.bs > 60 && depth < 4; depth++) {
      const s = strong(L, theta), s2 = N.mgStrong(L, theta); equal('strong ties', same(s2.sp, s.sp) && same(s2.si, s.si.subarray(0, s2.si.length)) && same(s2.lone, s.lone)); worst('strengths', off(s2.sw, s.sw.subarray(0, s2.sw.length)), 1e-6);
      const t = H.ties(L, theta, 8), u = C.ties(L, theta, 8); equal('aggregates', u.na === t.na && same(u.g, t.g) && u.theta === t.theta); worst('eigenvalue', Math.abs(u.top / t.top - 1), 1e-9); L.top = 1.08 * t.top; theta = t.theta; if (t.na > 0.8 * L.nu) break;
      const q = H.tentative(L, t), r = C.tentative(L, Object.assign({}, u)); worst('transfer before smoothing', off(r.Q, q.Q), 1e-9); worst('its near-null space', off(r.R, q.R), 1e-9);
      const p = H.smooth(L, t, q.Q, G.opt.omega), D = H.galerkin(L, t.na, p, q.R, o.limit), T = H.transfers(L, D, p, o.limit), p2 = C.smooth(L, u, q.Q, G.opt.omega, o.limit); equal('transfer', cols(p2, T.P)); worst('transfer values', vals(p2, T.P), 3e-6);
      T.P.chunks.forEach((c, i) => p2.chunks[i].vals.set(c.vals)); // the same numbers for what follows
      let D2 = null; for (const from of depth ? [L, M] : [M]) { D2 = C.galerkin(from, t.na, p2, q.R, o.limit); equal('coarse matrix', cols(D2.A, D.A) && same(D2.held, D.held)); worst('coarse values', vals(D2.A, D.A), 2e-7); worst('coarse diagonal', off(D2.D, D.D), 1e-10); worst('coarse row sums', off(D2.S, rowSums(D)), 1e-6); } // from the sliced form, and from the pairs of the level before

      const T2 = C.transfers(L, D, p2, o.limit); equal('transpose', cols(T2.R, T.R) && !vals(T2.R, T.R)); H.jacobi(D); D.B = q.R; const I = D.I; C.jacobi(D2); worst('coarse block inverses', off(D2.I, I), 1e-5); L = D; M = D2; theta *= 0.5;
    }
    { const n = L.nb * L.bs; let d = 0; if (n <= 1050) { const x = H.dense(L); for (const from of [L, M]) { const y = C.dense(from); equal('an inverse', !x === !y); if (x) d = Math.max(d, off(y, x)); } worst('dense inverse', d, 1e-3); } }
    ok(true, `${name}, ${c.A.n} equations: all steps agree on ${depth} levels, worst ${e.toExponential(0)}`);
    /* all of it together */
    const its = (K) => la.pcg(c.A, c.b, { tol: 1e-8, maxIter: 400, precond: G.precond(K) }), W = G.hierarchy(c.A, Object.assign({ plain: true }, o)), seen = []; let X = null; for (const t of [1, 2, 8]) { la.threads(t); X = G.hierarchy(c.A, o); seen.push(print(X)); } la.threads(2); const i0 = its(W), i1 = its(X);
    ok(new Set(seen).size === 1, `${name}: the same bits on 1, 2 and 8 threads`);
    ok(X.levels.length === W.levels.length && i1.iters <= i0.iters + 2, `${name}: ${i1.iters} iterations, ${i0.iters} from JavaScript, levels ${X.levels.map((l) => l.nb * l.bs).join(' ')}`);
    N.simd('sse2'); const Y = G.hierarchy(c.A, o), i2 = its(Y); N.simd(''); ok(Y.levels.length === W.levels.length && i2.iters <= i0.iters + 2, `${name}: ${i2.iters} iterations with the plain instruction set`);
  }
  la.threads(0); process.exitCode = bad ? 1 : 0;
})();
