/* Cribwork vibration, time-history and buckling solvers: modal, harmonic, transient, eigenvalue buckling, response spectrum, random vibration.

   Two layers. The first (TR.dyn.*) works on plain matrices K, M, C and load vectors, so it can be checked on small spring-mass systems.
   The second builds those matrices with TR.fe.build and packs results.

   Modes are mass-normalised (phi' M phi = 1). Every superposition run adds residual vectors: the static response to each load that the
   kept modes miss, made M-orthogonal to them. They act like extra modes above the kept range, so stresses near loads come out right with few modes. */
(function () {
  'use strict';
  const TR = globalThis.TR, DY = (TR.dyn = {}), TAU = 2 * Math.PI;
  TR.solvers = TR.solvers || {};
  const la = () => TR.la;
  const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };
  const now = () => (globalThis.performance ? performance.now() : Date.now()) / 1000;
  const hz = (w2) => (w2 > 0 ? Math.sqrt(w2) / TAU : 0);

  /* ================= layer 1: matrices ================= */

  /* number of modes below lambda (inertia of the shifted matrix) */
  function countBelow(K, M, lam) { const F = la().factor(la().combine(1, K, -lam, M)); const n = F.neg; F.free(); return n; }

  /* lowest n modes, or the first n at or above fMin, none above fMax. Checks by inertia count that none was skipped. */
  DY.modes = async function (K, M, o, ctx) {
    const N = K.n, n = Math.min(o.n || 6, N), lo = o.fMin > 0 ? (TAU * o.fMin) ** 2 : 0, hi = o.fMax > 0 ? (TAU * o.fMax) ** 2 : Infinity, notes = [];
    const tick = ctx && ctx.tick ? ctx.tick : async () => {};
    const run = (m, sigma) => la().eigs({ K, M, n: Math.min(m, N), sigma, mode: 'freq', tol: 1e-9 });
    let r = null, L = [];
    const take = () => { L = []; for (let i = 0; i < r.vals.length; i++) if (r.vals[i] >= lo * (1 - 1e-9) && r.vals[i] <= hi) L.push([r.vals[i], r.vecs[i]]); };
    if (!lo) {
      r = run(n, 0); take(); await tick();
      const top = r.vals[r.vals.length - 1];
      if (o.check !== false && r.vals.length < N && N < 80000 && top > 0) {
        const below = countBelow(K, M, top * (1 + 1e-7)); await tick();
        const have = r.vals.filter((v) => v <= top * (1 + 1e-7)).length;
        if (below > have) { r = run(below + 2, 0); take(); await tick(); }
      }
    } else {
      let m = n + 4;
      for (let k = 0; k < 7; k++) { r = run(m, lo * (1 + 1e-6)); take(); await tick(); const top = Math.max(...r.vals); if (L.length >= n || r.vals.length >= N || top > hi) break; m = Math.min(N, m + 2 * (n - L.length) + 4); }
    }
    if (hi < Infinity && L.length >= n && L.length === n && N < 80000) { const all = countBelow(K, M, hi) - (lo ? countBelow(K, M, lo) : 0); if (all > n) notes.push('There are ' + all + ' modes in that frequency range and only ' + n + ' were asked for.'); }
    L = L.slice(0, n);
    return { w2: Float64Array.from(L, (q) => Math.max(q[0], 0)), phi: L.map((q) => q[1]), ok: r.ok, notes };
  };

  /* extra shapes for a list of load vectors. Returns {w2, phi} of pseudo-modes, all M- and K-orthogonal to the kept ones. */
  DY.residual = function (K, M, md, loads) {
    const N = K.n, A = la(), out = { w2: [], phi: [] };
    loads = loads.filter((f) => f && dot(f, f) > 0);
    if (!loads.length || md.phi.length >= N) return out;
    const rigid = md.w2.length && md.w2[0] < 1e-6 * (md.w2[md.w2.length - 1] || 1);
    /* a free body has no static answer: take the rigid part of the load out, then a small shift makes the solve regular */
    let s = 0; if (rigid || !md.w2.length) { const w = md.w2.find((v) => v > 1e-6 * md.w2[md.w2.length - 1]); s = -1e-3 * (w || 1); }
    const F = A.factor(s ? A.combine(1, K, -s, M) : K), Mphi = md.phi.map((p) => A.mul(M, p)), V = [], MV = [];
    for (const f of loads) {
      const g = f.slice(); md.phi.forEach((p, i) => { const c = dot(p, f); A.axpy(-c, Mphi[i], g); }); // load minus what the modes carry
      const x = F.solve(g); let n0 = 0;
      for (let pass = 0; pass < 2; pass++) {
        md.phi.forEach((p, i) => A.axpy(-dot(Mphi[i], x), p, x)); V.forEach((p, i) => A.axpy(-dot(MV[i], x), p, x));
        if (!pass) { const xf = F.solve(f); n0 = Math.sqrt(Math.abs(dot(xf, A.mul(M, xf)))); }
      }
      const mx = A.mul(M, x), nn = Math.sqrt(Math.max(0, dot(x, mx)));
      if (!(nn > 1e-6 * n0)) continue;
      for (let i = 0; i < N; i++) { x[i] /= nn; mx[i] /= nn; } V.push(x); MV.push(mx);
    }
    F.free();
    const m = V.length; if (!m) return out;
    const KV = V.map((v) => A.mul(K, v)), S = new Float64Array(m * m); for (let i = 0; i < m; i++) for (let j = 0; j < m; j++) S[i * m + j] = (dot(V[i], KV[j]) + dot(V[j], KV[i])) / 2;
    const e = A.dense.eigSym(S, m);
    for (let k = 0; k < m; k++) { const x = new Float64Array(N); for (let i = 0; i < m; i++) A.axpy(e.V[i * m + k], V[i], x); out.w2.push(e.w[k]); out.phi.push(x); }
    return out;
  };
  DY.join = (md, rv) => ({ w2: Float64Array.from([...md.w2, ...rv.w2]), phi: [...md.phi, ...rv.phi], kept: md.phi.length });

  /* modal damping matrix: ratio + Rayleigh on the diagonal, dashpots in full. Returns {d: 2 zeta w per mode, full: n*n or null} */
  DY.damping = function (md, o, C) {
    const n = md.phi.length, d = new Float64Array(n), z = new Float64Array(n);
    for (let i = 0; i < n; i++) { const w = Math.sqrt(md.w2[i]); d[i] = 2 * (o.zeta || 0) * w + (o.alpha || 0) + (o.beta || 0) * md.w2[i]; }
    let full = null;
    if (C) {
      full = new Float64Array(n * n); let off = 0, dg = 0;
      for (let j = 0; j < n; j++) { const c = la().mul(C, md.phi[j]); for (let i = 0; i < n; i++) { const v = dot(md.phi[i], c); full[i * n + j] = v; if (i === j) { d[i] += v; dg = Math.max(dg, Math.abs(v)); } else off = Math.max(off, Math.abs(v)); } }
      if (off <= 1e-9 * dg || dg === 0) full = null; else for (let i = 0; i < n; i++) full[i * n + i] = d[i];
    }
    for (let i = 0; i < n; i++) z[i] = md.w2[i] > 0 ? d[i] / (2 * Math.sqrt(md.w2[i])) : 0;
    return { d, zeta: z, full };
  };

  /* complex modal amplitudes at circular frequency W for modal loads (pr, pi) */
  DY.modalSolve = function (md, dm, W, pr, pi) {
    const n = md.w2.length, yr = new Float64Array(n), yi = new Float64Array(n);
    if (!dm.full) {
      for (let i = 0; i < n; i++) { const a = md.w2[i] - W * W, b = W * dm.d[i], q = a * a + b * b; if (q === 0) continue; yr[i] = (pr[i] * a + pi[i] * b) / q; yi[i] = (pi[i] * a - pr[i] * b) / q; }
      return [yr, yi];
    }
    const m = 2 * n, A = new Float64Array(m * m), b = new Float64Array(m);
    for (let i = 0; i < n; i++) { for (let j = 0; j < n; j++) { const a = i === j ? md.w2[i] - W * W : 0, c = W * dm.full[i * n + j]; A[i * m + j] = a; A[i * m + n + j] = -c; A[(n + i) * m + j] = c; A[(n + i) * m + n + j] = a; } b[i] = pr[i]; b[n + i] = pi[i]; }
    const x = la().dense.solve(A, b, m); yr.set(x.subarray(0, n)); yi.set(x.subarray(n)); return [yr, yi];
  };

  /* one decoupled mode through a load that is straight between samples: exact recurrence, any damping, rigid modes included */
  DY.recurrence = function (w2, d, h) {
    /* state z = (y, y'), z' = A z + (0, p). Exponential by scaling and squaring, plus its two load integrals */
    const n = Math.max(0, Math.ceil(Math.log2(Math.max(1e-12, h * Math.max(Math.sqrt(w2), d)))) + 4), s = h / 2 ** n, A = [0, 1, -w2, -d];
    const mul = (a, b) => [a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3], a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3]];
    /* series: E = e^{As}, G1 = int_0^s e^{A(s-u)} du, G2 = int_0^s e^{A(s-u)} u du */
    let E = [1, 0, 0, 1], G1 = [s, 0, 0, s], G2 = [(s * s) / 2, 0, 0, (s * s) / 2], P = [1, 0, 0, 1], c = 1;
    for (let k = 1; k < 14; k++) { P = mul(P, A); c *= s / k; for (let i = 0; i < 4; i++) { E[i] += c * P[i]; G1[i] += (c * s * P[i]) / (k + 1); G2[i] += (c * s * s * P[i]) / ((k + 1) * (k + 2)); } }
    let t = s;
    for (let k = 0; k < n; k++) { const EG1 = mul(E, G1), EG2 = mul(E, G2); G2 = [0, 1, 2, 3].map((i) => EG2[i] + G2[i] + t * G1[i]); G1 = [0, 1, 2, 3].map((i) => EG1[i] + G1[i]); E = mul(E, E); t *= 2; }
    /* p(u) = p0 + (p1 - p0) u/h acting on the second state */
    return { E, b0: [G1[1] - G2[1] / h, G1[3] - G2[3] / h], b1: [G2[1] / h, G2[3] / h] };
  };

  /* ---------- random vibration integrals ---------- */
  const GL5 = [[-0.906179845938664, 0.236926885056189], [-0.538469310105683, 0.478628670499366], [0, 0.568888888888889], [0.538469310105683, 0.478628670499366], [0.906179845938664, 0.236926885056189]];
  /* value of a table drawn with straight lines on log-log axes; zero outside its range */
  DY.loglog = function (tab, f) {
    const n = tab.length; if (!n || f < tab[0][0] * (1 - 1e-12) || f > tab[n - 1][0] * (1 + 1e-12)) return 0;
    if (n === 1) return tab[0][1];
    let i = 1; while (i < n - 1 && f > tab[i][0]) i++;
    const [a, u] = tab[i - 1], [b, v] = tab[i];
    if (b <= a) return v; if (!(u > 0) || !(v > 0) || !(a > 0)) return u + ((v - u) * (f - a)) / (b - a);
    return u * Math.pow(f / a, Math.log(v / u) / Math.log(b / a));
  };
  /* quadrature points that follow every resonance: panels grow from half a bandwidth outward */
  DY.psdPoints = function (tab, f, zeta) {
    const lo = tab[0][0], hi = tab[tab.length - 1][0], cut = new Set([lo, hi]);
    for (const r of tab) cut.add(r[0]);
    for (let a = Math.max(lo, hi * 1e-6); a < hi; a *= 1.35) if (a > lo) cut.add(a);
    for (let i = 0; i < f.length; i++) { const z = Math.max(zeta[i], 1e-5); if (!(f[i] > 0)) continue; for (const s of [-1, 1]) for (let c = 0; c < 1 / z; c = c ? c * 1.7 : 0.4) { const x = f[i] * (1 + s * z * c); if (x > lo && x < hi) cut.add(x); } }
    const p = [...cut].sort((a, b) => a - b), F = [], W = [];
    for (let i = 1; i < p.length; i++) { const h = (p[i] - p[i - 1]) / 2, m = (p[i] + p[i - 1]) / 2; if (h < 1e-13 * m) continue; for (const [x, w] of GL5) { const q = m + h * x, g = DY.loglog(tab, q); if (g > 0) { F.push(q); W.push(w * h * g); } } }
    return { f: Float64Array.from(F), w: Float64Array.from(W) };
  };
  /* covariances of the modal responses to one base acceleration PSD (level already in (m/s2)^2/Hz):
     U: relative displacement per unit participation, V: relative velocity, A: absolute acceleration with a leading "moves with the base" term */
  DY.covariance = function (tab, w2, d, zeta) {
    const n = w2.length, f = Array.from(w2, hz), { f: F, w: Wt } = DY.psdPoints(tab, f, zeta), U = new Float64Array(n * n), V = new Float64Array(n * n), A = new Float64Array((n + 1) * (n + 1));
    const hr = new Float64Array(n), hi = new Float64Array(n), er = new Float64Array(n + 1), ei = new Float64Array(n + 1), m = n + 1;
    for (let k = 0; k < F.length; k++) {
      const W = TAU * F[k], W2 = W * W, g = Wt[k];
      er[0] = 1; ei[0] = 0;
      for (let i = 0; i < n; i++) { const a = w2[i] - W2, b = W * d[i], q = 1 / (a * a + b * b); hr[i] = a * q; hi[i] = -b * q; er[i + 1] = 1 + W2 * hr[i]; ei[i + 1] = W2 * hi[i]; }
      for (let i = 0; i < n; i++) for (let j = 0; j <= i; j++) { const c = g * (hr[i] * hr[j] + hi[i] * hi[j]); U[i * n + j] += c; V[i * n + j] += W2 * c; }
      for (let i = 0; i < m; i++) for (let j = 0; j <= i; j++) A[i * m + j] += g * (er[i] * er[j] + ei[i] * ei[j]);
    }
    for (let i = 0; i < n; i++) for (let j = 0; j < i; j++) { U[j * n + i] = U[i * n + j]; V[j * n + i] = V[i * n + j]; }
    for (let i = 0; i < m; i++) for (let j = 0; j < i; j++) A[j * m + i] = A[i * m + j];
    return { U, V, A, points: F.length };
  };
  /* square-root factor of a covariance: S = L L', columns that carry nothing dropped. L is n*r row-major. */
  DY.sqrtCov = function (S, n) {
    const e = la().dense.eigSym(S, n), top = Math.max(e.w[n - 1], 0), cols = []; for (let k = n - 1; k >= 0; k--) if (e.w[k] > 1e-13 * top && e.w[k] > 0) cols.push(k);
    const r = cols.length, L = new Float64Array(n * r); cols.forEach((k, c) => { const s = Math.sqrt(e.w[k]); for (let i = 0; i < n; i++) L[i * r + c] = e.V[i * n + k] * s; });
    return { L, r };
  };

  /* correlation between two modes for a white input (CQC) */
  DY.cqc = function (wi, wj, zi, zj) {
    if (wi === wj && zi === zj) return 1; if (!(wi > 0) || !(wj > 0)) return 0;
    const r = wj / wi, a = 8 * Math.sqrt(zi * zj) * (zi + r * zj) * Math.pow(r, 1.5), b = (1 - r * r) ** 2 + 4 * zi * zj * r * (1 + r * r) + 4 * (zi * zi + zj * zj) * r * r;
    return b > 0 ? a / b : 0;
  };

  /* ---------- time integration, linear, constant matrices (HHT-alpha; a = 0 is Newmark average acceleration) ----------
     M a1 + (1-a)(C v1 + K u1 - F1) + a (C v0 + K u0 - F0) = 0 */
  DY.Hht = function (K, M, C, a) {
    const A = la(), be = (1 + a) ** 2 / 4, ga = 0.5 + a, keep = new Map(), n = K.n;
    const factor = (h) => {
      const key = h.toPrecision(9); let F = keep.get(key); if (F) return F;
      let S = A.combine(1 - a, K, 1 / (be * h * h), M); if (C) S = A.combine(1, S, ((1 - a) * ga) / (be * h), C);
      F = A.factor(S); keep.set(key, F); if (keep.size > 3) { const [k, f] = keep.entries().next().value; f.free(); keep.delete(k); } return F;
    };
    const t1 = new Float64Array(n), t2 = new Float64Array(n);
    return {
      be, ga, factors: 0,
      step(h, s, F0, F1) { // s = {u, v, a}; returns the new state
        const F = factor(h), c0 = 1 / (be * h * h), c1 = 1 / (be * h), c2 = 1 / (2 * be) - 1, d0 = ga / (be * h), d1 = ga / be - 1, d2 = h * (ga / (2 * be) - 1), r = new Float64Array(n);
        for (let i = 0; i < n; i++) t1[i] = c0 * s.u[i] + c1 * s.v[i] + c2 * s.a[i];
        A.mul(M, t1, t2); for (let i = 0; i < n; i++) r[i] = t2[i] + (1 - a) * F1[i] + a * F0[i];
        if (C) { for (let i = 0; i < n; i++) t1[i] = (1 - a) * (d0 * s.u[i] + d1 * s.v[i] + d2 * s.a[i]) - a * s.v[i]; A.mul(C, t1, t2); for (let i = 0; i < n; i++) r[i] += t2[i]; }
        if (a) { A.mul(K, s.u, t2); for (let i = 0; i < n; i++) r[i] -= a * t2[i]; }
        const u = Float64Array.from(F.solve(r)), v = new Float64Array(n), q = new Float64Array(n);
        for (let i = 0; i < n; i++) { q[i] = c0 * (u[i] - s.u[i]) - c1 * s.v[i] - c2 * s.a[i]; v[i] = s.v[i] + h * ((1 - ga) * s.a[i] + ga * q[i]); }
        return { u, v, a: q };
      },
      free() { for (const f of keep.values()) f.free(); keep.clear(); }
    };
  };
  /* starting acceleration: M a = F - C v - K u */
  DY.accel0 = function (K, M, C, F, u, v) {
    const A = la(), r = F.slice(), t = A.mul(K, u); for (let i = 0; i < r.length; i++) r[i] -= t[i];
    if (C) { A.mul(C, v, t); for (let i = 0; i < r.length; i++) r[i] -= t[i]; }
    if (!dot(r, r)) return r;
    const q = A.pcg(M, r, { tol: 1e-10, precond: 'jacobi', maxIter: 2000 });
    if (q.ok) return Float64Array.from(q.x);
    const F1 = A.factor(M), x = Float64Array.from(F1.solve(r)); F1.free(); return x;
  };

  /* ================= layer 2: from a document to a result ================= */
  const AX = ['x', 'y', 'z'], live = (l) => (l || []).filter((q) => q && !q.off), hasTimed = (l) => Object.values(l).some((v) => TR.fe.timed(v));
  const fmt = (v, d) => (v === 0 ? '0' : Math.abs(v) >= 1e6 || Math.abs(v) < 1e-3 ? v.toExponential(3) : String(+v.toPrecision(d || 5)));

  /* the same matrices over every dof, supports included: for reactions and for loads caused by moving supports */
  function fullOps(sys, zeta) {
    if (sys._ops) return sys._ops;
    const twin = Object.create(sys), sets = sys.baseSets().filter((s) => !s.C || !s.live), P = la().pattern(sys.nf, sets.map((s) => ({ ne: s.ne, m: s.m, eq: s.dofs })));
    twin.asm = { sets, matrix: () => la().matrix(P), add: (A, s, e, Ke, f) => A.addElem(s, e, Ke, f === undefined ? 1 : f), flush: (A) => A }; twin.P = P; twin.weakK = 0;
    const o = { twin, K: twin.Kmat({ t: sys._tK }), M: twin.Mmat() };
    if (sys._pre) { if (sys._pre.K) o.K = sys._pre.make(twin); else o.K.axpy(1, stressK(twin, sys._pre.u, { t: sys._tK })); }
    return (sys._ops = o);
  }

  /* Stress stiffness. Until the element library has its own routine for beams, beams get the classic one here: axial force on cubic bending
     shapes, plus the same force acting on twist. The force is the same in both bending planes, so any pair of cross axes will do. */
  let beamOK = null;
  function stressK(sys, u, o) {
    const beams = sys.blocks.filter((b) => b.E.beam && !b.rigid); if (!beams.length) return sys.Gmat(u, o);
    if (beamOK === null) { const b = beams[0]; try { TR.el.geo('beam2', TR.fe.gather(sys.X, b, 0, new Float64Array(6)), new Float64Array(12), b.mat, sys.elemO(b, 0, null), new Float64Array(144)); beamOK = true; } catch (e) { beamOK = false; } }
    if (beamOK) return sys.Gmat(u, o);
    const asm = sys.assembler(), rest = Object.create(asm), twin = Object.create(sys), T = sys.matTemp(o && o.t); rest.sets = asm.sets.map((s) => (s.block && s.block.E.beam ? { block: { rigid: true } } : s)); twin.asm = rest; const A = twin.Gmat(u, o);
    asm.sets.forEach((s, k) => {
      const b = s.block; if (!b || !b.E.beam || b.rigid) return; const xe = new Float64Array(6), Kg = new Float64Array(144);
      for (let e = 0; e < b.ne; e++) {
        TR.fe.gather(sys.X, b, e, xe); const d = [xe[3] - xe[0], xe[4] - xe[1], xe[5] - xe[2]], len = TR.v3.len(d), x = TR.v3.unit(d), y = TR.v3.perp(x), z = TR.v3.cross(x, y), eo = sys.elemO(b, e, T), m = TR.mat.at(b.mat, eo.T), S = eo.sec, q = b.dofs.subarray(12 * e, 12 * e + 12); let st = 0;
        for (let c = 0; c < 3; c++) st += (x[c] * (u[q[6 + c]] - u[q[c]])) / len; if (T) st -= m.alpha * (eo.T - b.Tref); const N = m.E * S.A * st, r2 = (S.Iy + S.Iz) / S.A; Kg.fill(0);
        /* rows: displacement direction and rotation direction of each bending plane; v' = +rz in x-y and -ry in x-z */
        for (const [v, w, g] of [[y, z, 1], [z, y, -1]]) { const p = [[v, 0], [w, 3], [v, 6], [w, 9]], c = N / (30 * len), a = 3 * len * g, h = len * len, k4 = [[36, a, -36, a], [a, 4 * h, -a, -h], [-36, -a, 36, -a], [a, -h, -a, 4 * h]]; for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) for (let f = 0; f < 3; f++) for (let t = 0; t < 3; t++) Kg[12 * (p[i][1] + f) + p[j][1] + t] += c * k4[i][j] * p[i][0][f] * p[j][0][t]; }
        for (let i = 0; i < 2; i++) for (let j = 0; j < 2; j++) for (let f = 0; f < 3; f++) for (let t = 0; t < 3; t++) Kg[12 * (3 + 6 * i + f) + 3 + 6 * j + t] += ((i === j ? 1 : -1) * N * r2 * x[f] * x[t]) / len;
        asm.add(A, k, e, Kg, 1);
      }
    });
    return asm.flush(A);
  }

  /* tangent stiffness of the deformed, stressed state left by a large-deflection static run. Plastic parts respond elastically to small vibration. */
  function tangent(sys, u, t) {
    const A = sys.Kmat({ t, skip: () => true }), asm = sys.assembler(), T = sys.matTemp(t), X = sys.X;
    asm.sets.forEach((s, k) => {
      if (!s.block || s.block.rigid) return; const b = s.block, ns = TR.el.ns(b.type), s0 = new Float64Array(ns), s1 = new Float64Array(ns), xe = new Float64Array(3 * b.npe), ue = new Float64Array(b.m), fe = new Float64Array(b.m), Ke = new Float64Array(b.m * b.m), Te = new Float64Array(b.npe), mat = b.mat.plastic && b.mat.plastic !== 'none' ? Object.assign({}, b.mat, { plastic: 'none' }) : b.mat;
      for (let e = 0; e < b.ne; e++) {
        TR.fe.gather(X, b, e, xe); for (let i = 0; i < b.m; i++) ue[i] = u[b.dofs[e * b.m + i]];
        const o = Object.assign({}, sys.elemO(b, e, T), { large: true, Tref: b.Tref }); if (T) { for (let i = 0; i < b.npe; i++) { const q = b.conn[e * b.npe + i]; Te[i] = q < sys.nn ? T[q] : b.Tref; } o.Te = Te; }
        s0.fill(0); TR.el.init(b.type, mat, s0); TR.el.nl(b.type, xe, ue, s0, s1, mat, o, fe, Ke); asm.add(A, k, e, Ke, 1);
      }
    });
    return asm.flush(A);
  }

  /* K and M of an analysis, with the stress stiffness of the static run it starts from */
  async function setup(doc, geom, mesh, an, ctx, o) {
    await la().ready(); o = o || {};
    ctx.progress({ phase: 'Setting up', pct: 0.02, text: 'Building the equations' });
    const sys = o.sys || TR.fe.build(doc, geom, mesh, an, ctx), pre = an.from && !o.noPre && ctx.results ? ctx.results[an.from] : null, notes = [], q = { sys, pre: null };
    await ctx.tick();
    if (pre && pre.type === 'static' && pre.sets.length) {
      const sa = (doc.analyses || []).find((a) => a.id === an.from) || an, last = pre.sets[pre.sets.length - 1], t = TR.fe.endTime(sa);
      if (last.u.length !== 3 * mesh.nn) TR.fail('The static result this starts from was solved on a different mesh.', 'Solve the static analysis again.');
      if (sa.from || live(sa.loads).some((l) => l.kind === 'tempLoad')) { const ss = TR.fe.build(doc, geom, mesh, sa, ctx); if (ss.hasTemp) { sys.temp = ss.temp; sys.hasTemp = true; } }
      const u = sys.join(last), large = !!(sa.set && sa.set.large) && TR.el.nl;
      q.K = large ? tangent(sys, u, t) : sys.Kmat({ t }).axpy(1, stressK(sys, u, { t })); sys._tK = t;
      sys._pre = { u, K: !!large, make: (s) => tangent(s, u, t) }; q.pre = last; notes.push('Prestress taken from “' + (sa.name || 'the static run') + '”' + (large ? ', at its deformed shape' : ''));
    } else q.K = sys.Kmat();
    await ctx.tick();
    q.M = sys.Mmat(); await ctx.tick();
    if (!q.M.a.some((v) => v)) TR.fail('Nothing in this model has mass.', 'Give the materials a density.');
    q.notes = notes; q.log = [sys.n + ' unknowns'].concat(notes);
    return q;
  }
  /* damping pieces: dashpot matrix and the stiffness weighted by each material's own ratio */
  function dampers(sys) {
    const dash = sys.Cmat() || null; let kz = null;
    if (sys.blocks.some((b) => b.mat.zetaM > 0)) { kz = sys.Cmat({ omega: 2 }); if (dash) kz.axpy(-1, dash); }
    return { dash, kz };
  }
  const modalDamping = (md, set, dm) => { const d = DY.damping(md, set, dm.dash); if (dm.kz) for (let i = 0; i < d.d.length; i++) { const e = dot(md.phi[i], la().mul(dm.kz, md.phi[i])), w = Math.sqrt(md.w2[i]); if (w > 0) { const a = (2 * e) / w; d.d[i] += a; if (d.full) d.full[i * d.d.length + i] += a; d.zeta[i] = d.d[i] / (2 * w); } } return d; };

  /* unit rigid motions over all dofs: x y z rx ry rz about the global origin */
  function rigidVec(sys, k) {
    if (k < 3) return sys.influence([k === 0 ? 1 : 0, k === 1 ? 1 : 0, k === 2 ? 1 : 0]);
    const v = new Float64Array(sys.nf), w = [0, 0, 0]; w[k - 3] = 1;
    for (let i = 0; i < sys.nx; i++) { const d = sys.off[i], n = sys.nd[i]; if (n < 2) continue; const q = TR.v3.cross(w, sys.xOf(i)); v[d] = q[0]; v[d + 1] = q[1]; if (n > 2) v[d + 2] = q[2]; if (n === 6) v[d + 3 + k - 3] = 1; }
    return v;
  }
  /* per mode and direction: participation factor g, effective mass m, share of the total r */
  function participation(sys, phi) {
    const keys = ['x', 'y', 'z', 'rx', 'ry', 'rz'], part = phi.map(() => ({})), total = {}, flat = sys.is2D;
    keys.forEach((key, k) => {
      if (flat && (k === 2 || k === 3 || k === 4)) { part.forEach((p) => (p[key] = { g: 0, m: 0, r: 0 })); total[key] = 0; return; }
      const r = rigidVec(sys, k), Mr = sys.Mmul(r), tot = dot(r, Mr), red = sys.reduce(Mr); total[key] = tot;
      phi.forEach((p, i) => { const g = dot(p, red); part[i][key] = { g, m: g * g, r: tot > 0 ? (g * g) / tot : 0 }; });
    });
    return { part, total };
  }
  const pack = (sys, q, more) => Object.assign(sys.split(sys.expand(q)), more);
  const done = (sys, an, sets, o, t0) => ({ analysis: an.id, type: an.type, ok: o.ok !== false, sets, warnings: sys.warnings.concat(o.warnings || []), log: o.log || [], stats: Object.assign({ eqs: sys.n, nnz: sys.P ? sys.P.nnz : 0, method: o.method || 'direct', iters: o.iters || 0, time: now() - t0 }, o.stats || {}), conv: {} });

  async function findModes(q, set, ctx, n) {
    ctx.progress({ phase: 'Finding modes', pct: 0.15, text: (n || set.nModes) + ' modes, ' + q.sys.n + ' unknowns' });
    await ctx.tick();
    const md = await DY.modes(q.K, q.M, { n: n || set.nModes || 6, fMin: set.fMin, fMax: set.fMax }, ctx);
    if (!md.phi.length) TR.fail('There are no modes in that frequency range.', 'Widen the range or leave the limits at 0.');
    if (!md.ok) q.sys.warn('The mode search stopped before every mode reached full accuracy.');
    md.notes.forEach((s) => q.sys.warn(s));
    return md;
  }

  /* ---------- modal ---------- */
  TR.solvers.modal = async function (doc, geom, mesh, an, ctx) {
    const t0 = now(), q = await setup(doc, geom, mesh, an, ctx), { sys, K, M } = q, set = an.set, md = await findModes(q, set, ctx);
    ctx.progress({ phase: 'Mass participation', pct: 0.85 });
    if (q.pre) { const F = la().factor(K); if (F.neg) sys.warn('With that prestress the part has already buckled: the stiffness is no longer positive, so some frequencies are missing.'); F.free(); }
    const f = Array.from(md.w2, hz), pt = participation(sys, md.phi), sets = md.phi.map((p, i) => pack(sys, p, { label: 'Mode ' + (i + 1) + ', ' + fmt(f[i]) + ' Hz', freq: f[i], v: null, a: null }));
    const rigid = f.filter((v) => v < 1e-4 * f[f.length - 1]).length;
    q.log.push(f.length + ' modes from ' + fmt(f[0]) + ' to ' + fmt(f[f.length - 1]) + ' Hz'); if (rigid) q.log.push(rigid + ' of them are the part moving freely, at 0 Hz');
    const r = done(sys, an, sets, { log: q.log, method: 'block Krylov' }, t0); r.modes = { f, part: pt.part, total: pt.total }; ctx.progress({ phase: 'Done', pct: 1, text: q.log[q.log.length - 1] });
    return r;
  };

  /* ---------- eigenvalue buckling ---------- */
  TR.solvers.buckling = async function (doc, geom, mesh, an, ctx) {
    const t0 = now(); await la().ready();
    const sa = (doc.analyses || []).find((a) => a.id === an.from), pre = ctx.results && ctx.results[an.from];
    if (!sa || !pre || !pre.sets || !pre.sets.length) TR.fail('Buckling needs a solved static analysis for its loads.', 'Pick one under “Load case from” and solve it first.');
    ctx.progress({ phase: 'Setting up', pct: 0.05, text: 'Stress stiffness of the static loads' });
    /* supports, connections and temperatures are those of the static run; contact is taken as it stands */
    const like = live(sa.loads).some((l) => l.kind === 'bolt') ? sa : Object.assign({}, sa, { type: 'buckling', set: Object.assign({}, sa.set, { large: false, tEnd: TR.fe.endTime(sa) }) });
    const sys = TR.fe.build(doc, geom, mesh, like, ctx), t = TR.fe.endTime(sa), last = pre.sets[pre.sets.length - 1];
    if (last.u.length !== 3 * mesh.nn) TR.fail('The static result was solved on a different mesh.', 'Solve the static analysis again.');
    if (sa.set && sa.set.large) sys.warn('The static run used large deflection. Buckling factors here use its stresses on the undeformed shape.');
    const u = sys.join(last), K = sys.Kmat({ t }); await ctx.tick();
    const G = stressK(sys, u, { t }).scale(-1); await ctx.tick();
    if (!G.a.some((v) => v)) TR.fail('The static result carries no stress, so nothing can buckle.', 'Check its loads.');
    const n = an.set.nModes || 3, neg = !!an.set.negative;
    ctx.progress({ phase: 'Finding load factors', pct: 0.3, text: n + ' modes, ' + sys.n + ' unknowns' }); await ctx.tick();
    const r = la().eigs({ K, M: G, n, sigma: 0, mode: 'buckle', sign: neg ? undefined : '+', tol: 1e-8 }), L = [];
    for (let i = 0; i < r.vals.length; i++) if (isFinite(r.vals[i]) && Math.abs(r.vals[i]) < 1e12 && (neg || r.vals[i] > 0)) L.push([r.vals[i], r.vecs[i]]);
    if (!L.length) TR.fail('These loads don’t cause buckling: they put no part of the model in enough compression.', 'Turn on “Include reversed loads” to see the factors for the opposite direction.');
    if (!r.ok) sys.warn('The search for load factors stopped before every one reached full accuracy.');
    const sets = L.slice(0, n).map(([v, x], i) => { const s = pack(sys, x, { label: 'Mode ' + (i + 1) + ', load factor ' + fmt(v), factor: v }); let m = 0; for (const c of s.u) m = Math.max(m, Math.abs(c)); if (m > 0) { for (let k = 0; k < s.u.length; k++) s.u[k] /= m; if (s.rot) for (let k = 0; k < s.rot.length; k++) s.rot[k] /= m; } return s; });
    const log = [sys.n + ' unknowns', 'Loads from “' + sa.name + '”', 'First load factor ' + fmt(L[0][0])]; if (L[0][0] > 0 && L[0][0] < 1) sys.warn('The first load factor is below 1: the part buckles before the full load is reached.');
    ctx.progress({ phase: 'Done', pct: 1, text: log[2] });
    return done(sys, an, sets, { log, iters: r.iters, method: 'block Krylov' }, t0);
  };

  /* ---------- loads against time or frequency ---------- */
  /* spatial shapes the loads can take: used to make residual vectors */
  function loadShapes(sys, at) {
    const out = [], ids = [...new Set(sys.terms.map((q) => q.id))];
    for (const id of ids) for (const p of at) { const f = sys.loadFull(p.t || 0, { only: id, freq: p.f }); out.push(sys.reduce(f)); const l = sys.terms.find((q) => q.id === id).l; if (!l || !hasTimed(l)) break; }
    if (sys.hasTemp && at[0].t !== undefined) { const f = new Float64Array(sys.nf); sys.addThermal(f, at[at.length - 1].t, 1, 1); out.push(sys.reduce(f)); }
    for (const p of at) { const g = sys.g(p.t || 0, { freq: p.f }); if (g.any) { const o = fullOps(sys); out.push(sys.reduce(la().mul(o.K, g)), sys.reduce(la().mul(o.M, g))); } }
    return out.slice(0, 24);
  }
  /* keep results inside a memory budget by leaving out sets evenly */
  const budget = (sys, per) => Math.max(8, Math.floor(6.5e8 / Math.max(1, 24 * sys.nn * per)));

  /* ---------- harmonic ---------- */
  DY.freqList = function (set, modes, zeta) {
    const f0 = Math.max(0, set.f0 || 0), f1 = set.f1, n = Math.max(1, set.nf || 1), out = [];
    if (!(f1 > f0)) { if (f0 > 0 || f1 > 0) return [f1 > 0 ? f1 : f0]; TR.fail('The highest frequency must be above the lowest.', 'Set the range in the analysis settings.'); }
    if (n === 1) return [f1];
    if (set.spacing === 'log') { const a = f0 > 0 ? f0 : f1 / 1000; for (let i = 0; i < n; i++) out.push(a * Math.pow(f1 / a, i / (n - 1))); return out; }
    if (set.spacing === 'cluster' && modes) {
      const p = modes.map((f, i) => [f, zeta ? zeta[i] : 0.02]).filter(([f]) => f > f0 && f < f1 && f > 0);
      if (p.length) {
        /* each mode gets its own frequency plus points that thin out away from it, half a bandwidth at a time, up to the midpoint to its neighbour */
        const each = Math.max(2, Math.round(n / p.length / 2)), S = new Set([f1]); if (f0 > 0) S.add(f0);
        p.forEach(([f, z], i) => { const lo = i ? (p[i - 1][0] + f) / 2 : f0, hi = i < p.length - 1 ? (p[i + 1][0] + f) / 2 : f1, b = Math.max(z, 1e-4) * f; S.add(f); for (const [e, s] of [[lo, -1], [hi, 1]]) { const D = Math.abs(e - f); if (D <= 0) continue; const k = D / b; for (let j = 1; j <= each; j++) { const x = f + s * b * (k > 1 ? Math.sinh((Math.asinh(k) * j) / each) : (k * j) / each); if (x > 0) S.add(x); } } });
        return [...S].filter((f) => f >= f0 && f <= f1 * (1 + 1e-12)).sort((a, b) => a - b).filter((f, i, a) => !i || f - a[i - 1] > 1e-9 * f);
      }
    }
    if (f0 > 0) for (let i = 0; i < n; i++) out.push(f0 + ((f1 - f0) * i) / (n - 1)); else for (let i = 1; i <= n; i++) out.push((f1 * i) / n);
    return out;
  };
  TR.solvers.harmonic = async function (doc, geom, mesh, an, ctx) {
    const t0 = now(), q = await setup(doc, geom, mesh, an, ctx), { sys, K, M } = q, set = an.set, A = la(), n = sys.n, dm = dampers(sys), sup = Object.keys(sys.owners), loads = live(an.loads), full = set.method === 'full';
    if (!sys.terms.length && !loads.some((l) => l.kind === 'disp' || l.kind === 'remoteDisp')) TR.fail('Nothing shakes this model.', 'Add a force, pressure, moving support or base excitation.');
    const varies = loads.some((l) => hasTimed(l)), damped = (set.zeta || 0) > 0 || (set.alpha || 0) > 0 || (set.beta || 0) > 0 || dm.dash || dm.kz;
    if (!damped) sys.warn('There is no damping, so the answer at a natural frequency has no limit.');
    let md = null, dmp = null, F = null;
    if (!full || set.spacing === 'cluster') {
      md = await findModes(q, { nModes: set.nModes || 12 }, ctx); dmp = modalDamping(md, set, dm); const f = Array.from(md.w2, hz); F = DY.freqList(set, f, dmp.zeta);
      if (!full && f[f.length - 1] < F[F.length - 1] && md.phi.length < n) sys.warn('The highest mode used is ' + fmt(f[f.length - 1]) + ' Hz, below the top of the sweep. Use more modes for the upper end.');
      if (!full) { ctx.progress({ phase: 'Static corrections', pct: 0.35 }); const at = varies ? [F[0], F[F.length >> 1], F[F.length - 1]].map((x) => ({ f: x })) : [{ f: F[F.length - 1] }], rv = DY.residual(K, M, md, loadShapes(sys, at)); const nk = md.phi.length; md = DY.join(md, rv); dmp = modalDamping(md, set, dm); q.log.push(nk + ' modes and ' + rv.phi.length + ' static corrections'); await ctx.tick(); }
    } else F = DY.freqList(set);
    const cap = budget(sys, 2); if (F.length > cap) { const k = F.length / cap; F = F.filter((_, i) => Math.floor(i / k) !== Math.floor((i - 1) / k)); sys.warn('Only ' + F.length + ' of the frequencies were kept so that the results fit in memory.'); }
    /* base excitation: solve relative to the base, then add the base's own motion so that results are what a fixed observer sees */
    const base = loads.filter((l) => l.kind === 'baseExc'), sets = [], need = sup.length > 0;
    let P0 = null, C0 = null, ops = null, peak = [], pr = null, pi = null;
    const dirs = base.map((l) => ({ l, r: sys.influence(l.dir || [0, 0, 1]) }));
    for (let k = 0; k < F.length; k++) {
      const f = F[k], W = TAU * f; let P = P0; const g = sys.g(0, { freq: f });
      if (!P || varies || g.any) {
        P = sys.loadC(f);
        if (g.any) { ops = ops || fullOps(sys); const kg = A.mul(ops.K, g), mg = A.mul(ops.M, g), re = new Float64Array(sys.nf), im = new Float64Array(sys.nf), be = W * (set.beta || 0) + 2 * (set.zeta || 0), al = W * (set.alpha || 0); for (let i = 0; i < re.length; i++) { re[i] = -kg[i] + W * W * mg[i]; im[i] = -be * kg[i] - al * mg[i]; } const a = sys.reduce(re), b = sys.reduce(im); for (let i = 0; i < n; i++) { P[0][i] += a[i]; P[1][i] += b[i]; } }
        P0 = P; pr = null;
      }
      let xr, xi;
      if (full) {
        const Ar = A.combine(1, K, -W * W, M), Ai = A.combine(2 * (set.zeta || 0) + W * (set.beta || 0), K, W * (set.alpha || 0), M); if (dm.kz) Ai.axpy(2, dm.kz); if (dm.dash) Ai.axpy(W, dm.dash);
        const FC = A.factorC(Ar, Ai); [xr, xi] = FC.solve(P[0], P[1]); if (FC.free) FC.free();
      } else {
        if (!pr) { pr = Float64Array.from(md.phi, (p) => dot(p, P[0])); pi = Float64Array.from(md.phi, (p) => dot(p, P[1])); }
        const [yr, yi] = DY.modalSolve(md, dmp, W, pr, pi); xr = new Float64Array(n); xi = new Float64Array(n); md.phi.forEach((p, i) => { if (yr[i]) A.axpy(yr[i], p, xr); if (yi[i]) A.axpy(yi[i], p, xi); });
      }
      const ur = sys.addT(xr, g.any ? Float64Array.from(g) : new Float64Array(sys.nf)), ui = sys.addT(xi, new Float64Array(sys.nf)), react = {};
      if (need) { // support forces: everything the structure needs minus what is applied to it
        ops = ops || fullOps(sys); const kr = A.mul(ops.K, ur), ki = A.mul(ops.K, ui), mr = A.mul(ops.M, ur), mi = A.mul(ops.M, ui), c = 2 * (set.zeta || 0) + W * (set.beta || 0), a = W * (set.alpha || 0), W2 = W * W, rr = new Float64Array(sys.nf), ri = new Float64Array(sys.nf);
        for (let i = 0; i < rr.length; i++) { rr[i] = kr[i] - W2 * mr[i] - c * ki[i] - a * mi[i]; ri[i] = ki[i] - W2 * mi[i] + c * kr[i] + a * mr[i]; }
        for (const t of sys.terms) { const co = Math.cos(t.phase), si = Math.sin(t.phase); if (Math.abs(co) > 1e-14) t.add(rr, 0, 1, f, -co); if (Math.abs(si) > 1e-14) t.add(ri, 0, 1, f, -si); }
        for (const id of sup) { const a1 = sys.reaction(id, rr, ur), b1 = sys.reaction(id, ri, ui); react[id] = { F: a1.F, M: a1.M, Fi: b1.F, Mi: b1.M, c: a1.c }; }
      }
      for (const { l, r } of dirs) if (W > 0) { const a = -TR.val(l.a, 0, 0, 0, 0, f) / (W * W), c = Math.cos(+l.phase || 0), s = Math.sin(+l.phase || 0); for (let i = 0; i < r.length; i++) if (r[i]) { ur[i] += a * c * r[i]; ui[i] += a * s * r[i]; } }
      const a = sys.split(ur), b = sys.split(ui); let m = 0; for (let i = 0; i < a.u.length; i++) m = Math.max(m, a.u[i] * a.u[i] + b.u[i] * b.u[i]); peak.push([f, Math.sqrt(m)]);
      sets.push({ label: fmt(f) + ' Hz', freq: f, u: a.u, rot: a.rot, ui: b.u, roti: b.rot, react });
      ctx.progress({ phase: 'Sweeping', pct: 0.4 + (0.6 * (k + 1)) / F.length, text: fmt(f) + ' Hz', series: { 'Largest movement': peak } }); await ctx.tick();
    }
    if (base.length) q.log.push('Movement is absolute: it includes the shaking of the base');
    q.log.push(F.length + ' frequencies, ' + (full ? 'full' : 'mode superposition')); const r = done(sys, an, sets, { log: q.log, method: full ? 'full harmonic' : 'mode superposition' }, t0); r.curve = { peak }; if (md) r.modes = { f: Array.from(md.w2.subarray(0, md.kept || md.w2.length), hz) };
    return r;
  };

  /* ---------- stress of a displacement field at element nodes, for sums over modes ---------- */
  function stressMaker(sys) {
    const nEn = sys.mesh.blocks.reduce((s, b) => s + b.conn.length, 0), en0 = new Map(); let k = 0; for (const b of sys.mesh.blocks) { en0.set(b, k); k += b.conn.length; }
    const jobs = sys.blocks.map((b) => ({ b, at: en0.get(sys.mesh.blocks.find((q) => q.e0 === b.e0 && q.type === b.type && q.part === b.part.id)) })), two = sys.blocks.some((b) => b.nd === 6), S = new Float64Array(6 * nEn), T = sys.hasTemp ? sys.matTemp(sys._tK) : null;
    return { n: nEn, layers: two ? [1, -1] : [1], of(u, layer) { for (const { b, at } of jobs) { const xe = new Float64Array(3 * b.npe), ue = new Float64Array(b.m), sg = new Float64Array(6 * b.npe), ep = new Float64Array(6 * b.npe); for (let e = 0; e < b.ne; e++) { TR.fe.gather(sys.X, b, e, xe); for (let i = 0; i < b.m; i++) ue[i] = u[b.dofs[e * b.m + i]]; const o = sys.elemO(b, e, T); o.layer = layer; TR.el.stress(b.type, xe, ue, b.mat, o, sg, ep); o.layer = undefined; S.set(sg, 6 * (at + e * b.npe)); } } return S; } };
  }
  const vm2 = (S, j) => { const a = S[j], b = S[j + 1], c = S[j + 2], d = S[j + 3], e = S[j + 4], f = S[j + 5]; return a * a + b * b + c * c - a * b - b * c - a * c + 3 * (d * d + e * e + f * f); };
  /* sum of squares over displacement columns, at the stress level: components, and the equivalent stress as the quadratic form it is */
  function stressSums(sys, columns, tick) {
    const mk = stressMaker(sys), L = mk.layers.map(() => ({ c: new Float64Array(6 * mk.n), v: new Float64Array(mk.n) }));
    return (async () => {
      for (const u of columns) { mk.layers.forEach((l, k) => { const S = mk.of(u, l), c = L[k].c, v = L[k].v; for (let j = 0; j < c.length; j++) c[j] += S[j] * S[j]; for (let i = 0; i < v.length; i++) v[i] += vm2(S, 6 * i); }); await tick(); }
      return L;
    })();
  }
  const worst = (L) => { const a = L[0]; if (L[1]) for (let i = 0; i < a.v.length; i++) if (L[1].v[i] > a.v[i]) { a.v[i] = L[1].v[i]; for (let c = 0; c < 6; c++) a.c[6 * i + c] = L[1].c[6 * i + c]; } return a; };
  const root = (a, s) => { const o = new Float64Array(a.length); for (let i = 0; i < a.length; i++) o[i] = s * Math.sqrt(Math.max(0, a[i])); return o; };

  /* modes, participation along each input, pseudo-modes from the inertia loads the modes miss */
  async function baseModes(doc, geom, mesh, an, ctx, inputs, correct) {
    const q = await setup(doc, geom, mesh, an, ctx), { sys, K, M } = q; if (sys.free.length) TR.fail('This model isn’t held: ' + TR.fe.sayFree(sys, sys.free) + '.', 'Base shaking acts through the supports, so add them first.');
    const kept = await findModes(q, { nModes: an.set.nModes || 12 }, ctx), Mr = inputs.map((l) => sys.Mmul(sys.influence(l.dir || [0, 0, 1]))), red = Mr.map((v) => sys.reduce(v));
    const md = correct ? DY.join(kept, DY.residual(K, M, kept, red)) : Object.assign({ kept: kept.phi.length }, kept), dm = modalDamping(md, an.set, dampers(sys)), gam = red.map((r) => Float64Array.from(md.phi, (p) => dot(p, r)));
    q.log.push(kept.phi.length + ' modes from ' + fmt(hz(kept.w2[0])) + ' to ' + fmt(hz(kept.w2[kept.w2.length - 1])) + ' Hz');
    inputs.forEach((l, i) => { const r = sys.influence(l.dir || [0, 0, 1]), tot = dot(r, Mr[i]), rest = tot, got = gam[i].slice(0, md.kept).reduce((s, g) => s + g * g, 0); q.log.push('Modes carry ' + ((100 * got) / rest).toFixed(1) + ' percent of the mass along “' + l.name + '”'); if (got < 0.8 * rest) sys.warn('The modes used carry only ' + ((100 * got) / rest).toFixed(0) + ' percent of the mass along “' + l.name + '”. Use more modes.'); });
    return Object.assign(q, { md, dm, gam, red, f: Array.from(md.w2, hz), full: md.phi.map((p) => sys.expand(p)) });
  }
  const column = (full, c) => { const u = new Float64Array(full[0].length); full.forEach((p, i) => { if (c[i]) la().axpy(c[i], p, u); }); return u; };

  /* ---------- response spectrum ---------- */
  /* `vals` says what the table holds; acceleration when absent */
  DY.spectrumAccel = function (l, f) { // table value at f as an acceleration
    const t = l.tab, x = Math.min(Math.max(f, t[0][0]), t[t.length - 1][0]), v = (l.scale == null ? 1 : l.scale) * DY.loglog(t, x), w = TAU * f; return l.vals === 'disp' ? v * w * w : l.vals === 'vel' ? v * w : v;
  };
  TR.solvers.spectrum = async function (doc, geom, mesh, an, ctx) {
    const t0 = now(), inputs = live(an.loads).filter((l) => l.kind === 'spectrumIn' && l.tab && l.tab.length); if (!inputs.length) TR.fail('There is no spectrum to apply.', 'Add a spectrum input.');
    const q = await baseModes(doc, geom, mesh, an, ctx, inputs, false), { sys, md, dm, gam, f, full } = q, set = an.set, n = md.phi.length, nf = sys.nf, U = new Float64Array(nf), cols = [], rows = [], absS = [];
    for (let k = 0; k < inputs.length; k++) {
      const l = inputs[k], amp = Float64Array.from(f, (v, i) => (gam[k][i] * DY.spectrumAccel(l, v)) / md.w2[i]); amp.forEach((v, i) => rows.push({ input: l.name, mode: i + 1, f: f[i], accel: DY.spectrumAccel(l, f[i]), factor: gam[k][i], coef: v }));
      if (set.combine === 'abs') absS.push(amp);
      else {
        if (set.combine === 'cqc') { const S = new Float64Array(n * n); for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) S[i * n + j] = amp[i] * amp[j] * DY.cqc(Math.sqrt(md.w2[i]), Math.sqrt(md.w2[j]), dm.zeta[i], dm.zeta[j]); const { L, r } = DY.sqrtCov(S, n); for (let c = 0; c < r; c++) cols.push(column(full, Float64Array.from({ length: n }, (_, i) => L[i * r + c]))); }
        else for (let i = 0, e; i < n; i = e) { // modes that share a frequency move together: which mix of them the eigen solver returns is arbitrary, so they count as one
          for (e = i + 1; e < n && f[e] - f[i] <= 1e-3 * f[i]; e++); const c = new Float64Array(n); let any = false; for (let j = i; j < e; j++) { c[j] = amp[j]; if (amp[j]) any = true; } if (any) cols.push(column(full, c));
        }
      }
      if (set.missing) { // mass the modes leave out follows the ground without amplification
        const w = q.red[k].slice(); md.phi.forEach((p, i) => la().axpy(-gam[k][i], la().mul(q.M, p), w)); const F = la().factor(q.K), x = F.solve(w); F.free(); const z = DY.spectrumAccel(l, l.tab[l.tab.length - 1][0]); for (let i = 0; i < x.length; i++) x[i] *= z; cols.push(sys.expand(x)); q.log.push('Missing mass added at ' + fmt(z) + ' m/s²');
      }
    }
    ctx.progress({ phase: 'Combining modes', pct: 0.6, text: cols.length + absS.length * n + ' stress fields' });
    for (const u of cols) for (let i = 0; i < nf; i++) U[i] += u[i] * u[i];
    const L = await stressSums(sys, cols, ctx.tick);
    if (absS.length) { // plain sums of sizes inside a direction, root-sum-square between directions
      const mk = stressMaker(sys);
      for (const amp of absS) { const ua = new Float64Array(nf), acc = mk.layers.map(() => ({ c: new Float64Array(6 * mk.n), v: new Float64Array(mk.n) })); for (let i = 0; i < n; i++) { if (!amp[i]) continue; const u = column(full, Float64Array.from({ length: n }, (_, j) => (j === i ? amp[i] : 0))); for (let d = 0; d < nf; d++) ua[d] += Math.abs(u[d]); mk.layers.forEach((l, k) => { const S = mk.of(u, l); for (let j = 0; j < S.length; j++) acc[k].c[j] += Math.abs(S[j]); for (let j = 0; j < mk.n; j++) acc[k].v[j] += Math.sqrt(vm2(S, 6 * j)); }); await ctx.tick(); } for (let d = 0; d < nf; d++) U[d] += ua[d] * ua[d]; acc.forEach((a, k) => { for (let j = 0; j < a.c.length; j++) L[k].c[j] += a.c[j] * a.c[j]; for (let j = 0; j < a.v.length; j++) L[k].v[j] += a.v[j] * a.v[j]; }); }
    }
    const w = worst(L), sp = sys.split(root(U, 1)), how = { srss: 'SRSS', cqc: 'CQC', abs: 'absolute sum' }[set.combine] || 'SRSS';
    q.log.push('Combined by ' + how); const r = done(sys, an, [Object.assign(sp, { label: 'Combined response', factor: 1, sig: root(w.c, 1), svm: root(w.v, 1) })], { log: q.log, method: how }, t0); r.modes = { f }; r.curve = { modes: rows }; ctx.progress({ phase: 'Done', pct: 1 });
    return r;
  };

  /* ---------- random vibration ---------- */
  TR.solvers.random = async function (doc, geom, mesh, an, ctx) {
    const t0 = now(), inputs = live(an.loads).filter((l) => l.kind === 'psdIn' && l.tab && l.tab.length > 1).map((l) => Object.assign({}, l, { G: l.tab.map(([f, g]) => [+f, +g * TR.g0 * TR.g0]) })); if (!inputs.length) TR.fail('There is no vibration level to apply.', 'Add a PSD base excitation with at least two rows.');
    if (!(an.set.zeta > 0)) TR.fail('Random vibration needs some damping: without it the response has no limit.', 'Set a damping ratio above zero, 2 percent is common.');
    const q = await baseModes(doc, geom, mesh, an, ctx, inputs, true), { sys, md, dm, gam, f, full } = q, n = md.phi.length, nf = sys.nf, cols = [], vU = new Float64Array(nf), vV = new Float64Array(nf), vA = new Float64Array(nf);
    const top = Math.max(...inputs.map((l) => l.G[l.G.length - 1][0])); if (hz(md.w2[md.kept - 1]) < top && md.kept < sys.n) q.log.push('The input reaches ' + fmt(top) + ' Hz, past the highest mode used');
    for (let k = 0; k < inputs.length; k++) {
      ctx.progress({ phase: 'Integrating the spectrum', pct: 0.45 + (0.1 * k) / inputs.length }); await ctx.tick();
      const l = inputs[k], cv = DY.covariance(l.G, md.w2, dm.d, dm.zeta), g = gam[k], S = new Float64Array(n * n); l.cv = cv;
      const add = (R, m, shapes, out, keep) => { const { L, r } = DY.sqrtCov(R, m); for (let c = 0; c < r; c++) { const u = column(shapes, Float64Array.from({ length: m }, (_, i) => L[i * r + c])); for (let i = 0; i < nf; i++) out[i] += u[i] * u[i]; if (keep) cols.push(u); } };
      for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) S[i * n + j] = cv.U[i * n + j] * g[i] * g[j]; add(S, n, full, vU, true);
      for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) S[i * n + j] = cv.V[i * n + j] * g[i] * g[j]; add(S, n, full, vV);
      /* absolute acceleration: the part that simply rides on the base, plus each mode */
      const rho = Float64Array.from(sys.influence(l.dir || [0, 0, 1])); full.forEach((p, i) => la().axpy(-g[i], p, rho)); l.rho = rho; const m = n + 1, Q = new Float64Array(m * m), gg = [1, ...g]; for (let i = 0; i < m; i++) for (let j = 0; j < m; j++) Q[i * m + j] = cv.A[i * m + j] * gg[i] * gg[j]; add(Q, m, [rho, ...full], vA);
    }
    ctx.progress({ phase: 'Combining stresses', pct: 0.6, text: cols.length + ' stress fields' });
    /* equivalent stress from the covariance of the stress components: mean square of the quadratic form, exact for a Gaussian response */
    const w = worst(await stressSums(sys, cols, ctx.tick)), sets = [1, 2, 3].map((s) => { const a = sys.split(root(vU, s)), v = sys.split(root(vV, s)).u, b = sys.split(root(vA, s)).u; return Object.assign(a, { label: s + ' sigma', factor: s, v, a: b, sig: root(w.c, s), svm: root(w.v, s) }); });
    inputs.forEach((l) => { let s = 0; const p = DY.psdPoints(l.G, [], []); for (const x of p.w) s += x; q.log.push('“' + l.name + '” is ' + fmt(Math.sqrt(s) / TR.g0, 4) + ' g overall'); });
    const r = done(sys, an, sets, { log: q.log, method: 'modal covariance' }, t0); r.modes = { f: f.slice(0, md.kept) };
    /* response PSD of any picked nodes, from the modal pieces kept here */
    const keep = { f, w2: md.w2, d: dm.d, zeta: dm.zeta, phi: full, gam, inputs: inputs.map((l) => ({ G: l.G, rho: l.rho })), sys };
    r.rpsd = (o) => DY.responsePSD(keep, o); ctx.progress({ phase: 'Done', pct: 1 });
    return r;
  };
  /* o: {nodes, field:'u'|'v'|'a'|'s', comp:'x'|'y'|'z', stat} -> {f, psd, rms}. 'avg' is the motion of the average point, 'max' the node with the largest rms */
  DY.responsePSD = function (k, o) {
    const { sys } = k, n = k.phi.length, fld = String(o.field || 'u')[0], c = Math.max(0, AX.indexOf(o.comp || 'x')), nodes = Array.from(o.nodes || []), rows = [];
    /* output rows: value of every mode at each output (for stress: 6 components per node, averaged over the elements that meet there) */
    if (fld === 's') {
      const pick = nodes.slice(0, 40), idx = new Map(pick.map((p, i) => [p, i])), acc = pick.map(() => ({ v: k.phi.map(() => new Float64Array(6)), w: 0 }));
      for (const b of sys.blocks) { const xe = new Float64Array(3 * b.npe), ue = new Float64Array(b.m), sg = new Float64Array(6 * b.npe), ep = new Float64Array(6 * b.npe); for (let e = 0; e < b.ne; e++) { let hit = false; for (let i = 0; i < b.npe; i++) if (idx.has(b.conn[e * b.npe + i])) hit = true; if (!hit) continue; TR.fe.gather(sys.X, b, e, xe); k.phi.forEach((p, m) => { for (let i = 0; i < b.m; i++) ue[i] = p[b.dofs[e * b.m + i]]; const q = sys.elemO(b, e, null); q.layer = 1; TR.el.stress(b.type, xe, ue, b.mat, q, sg, ep); q.layer = undefined; for (let i = 0; i < b.npe; i++) { const h = idx.get(b.conn[e * b.npe + i]); if (h !== undefined) { for (let s = 0; s < 6; s++) acc[h].v[m][s] += sg[6 * i + s]; if (!m) acc[h].w++; } } }); } }
      for (const a of acc) rows.push({ s: a.v.map((v) => v.map((x) => x / (a.w || 1))) });
    } else {
      const at = nodes.filter((i) => c < sys.nd[i]).map((i) => sys.off[i] + c); if (!at.length) return { f: [], psd: [], rms: 0 };
      if (o.stat === 'max') for (const d of at.slice(0, 200)) rows.push({ p: k.phi.map((p) => p[d]), rho: k.inputs.map((l) => l.rho[d]) }); else rows.push({ p: k.phi.map((p) => at.reduce((s, d) => s + p[d], 0) / at.length), rho: k.inputs.map((l) => at.reduce((s, d) => s + l.rho[d], 0) / at.length) });
    }
    const lo = Math.min(...k.inputs.map((l) => l.G[0][0])), hi = Math.max(...k.inputs.map((l) => l.G[l.G.length - 1][0])), F = new Set([lo, hi]); for (let i = 0; i <= 160; i++) F.add(lo * Math.pow(hi / Math.max(lo, 1e-6), i / 160)); for (const l of k.inputs) for (const r of l.G) F.add(r[0]);
    k.f.forEach((f, i) => { for (const s of [0, 0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4, 6, 9, 14, 20]) for (const g of [-1, 1]) { const x = f * (1 + g * s * Math.max(k.zeta[i], 1e-5)); if (x > lo && x < hi) F.add(x); } });
    const f = [...F].filter((x) => x >= lo && x <= hi).sort((a, b) => a - b), psd = rows.map(() => new Float64Array(f.length)), hr = new Float64Array(n), hi2 = new Float64Array(n);
    f.forEach((x, q) => {
      const W = TAU * x; for (let i = 0; i < n; i++) { const a = k.w2[i] - W * W, b = W * k.d[i], z = a * a + b * b; hr[i] = a / z; hi2[i] = -b / z; }
      k.inputs.forEach((l, j) => {
        const G = DY.loglog(l.G, x); if (!G) return; const g = k.gam[j];
        rows.forEach((r, m) => {
          if (r.s) { const a = new Float64Array(6), b = new Float64Array(6); for (let i = 0; i < n; i++) for (let s = 0; s < 6; s++) { a[s] += g[i] * hr[i] * r.s[i][s]; b[s] += g[i] * hi2[i] * r.s[i][s]; } psd[m][q] += G * (vm2(a, 0) + vm2(b, 0)); return; }
          let a = 0, b = 0; for (let i = 0; i < n; i++) { a += g[i] * hr[i] * r.p[i]; b += g[i] * hi2[i] * r.p[i]; }
          if (fld === 'v') psd[m][q] += G * W * W * (a * a + b * b); else if (fld === 'a') { let e = r.rho[j], h = 0; for (let i = 0; i < n; i++) { e += g[i] * r.p[i] * (1 + W * W * hr[i]); h += g[i] * r.p[i] * W * W * hi2[i]; } psd[m][q] += G * (e * e + h * h); } else psd[m][q] += G * (a * a + b * b);
        });
      });
    });
    /* area under each curve with straight log-log pieces */
    const area = (p) => { let s = 0; for (let i = 1; i < f.length; i++) { const u = p[i - 1], v = p[i], a = f[i - 1], b = f[i]; if (!(u > 0 && v > 0 && a > 0)) { s += ((u + v) / 2) * (b - a); continue; } const m = Math.log(v / u) / Math.log(b / a); s += Math.abs(m + 1) < 1e-6 ? u * a * Math.log(b / a) : (v * b - u * a) / (m + 1); } return s; }, A = psd.map(area); let best = 0; A.forEach((v, i) => { if (v > A[best]) best = i; });
    if (rows.length > 1 && o.stat !== 'max') { const m = new Float64Array(f.length); psd.forEach((p) => p.forEach((v, i) => (m[i] += v / psd.length))); return { f, psd: Array.from(m), rms: Math.sqrt(area(m)) }; }
    return { f, psd: Array.from(psd[best]), rms: Math.sqrt(A[best]) };
  };

  /* ---------- transient ---------- */
  const needsNewton = (sys, set) => !!(set.large || sys.blocks.some((b) => (b.mat.plastic && b.mat.plastic !== 'none') || (b.mat.hyper && b.mat.hyper !== 'none')) || sys.contacts.length || sys.ground.length || sys.springs.some((s) => s.kind !== 'both'));
  const wref = async (q, ctx) => { const r = await DY.modes(q.K, q.M, { n: 7, check: false }, ctx), w = r.w2.find((v) => v > 1e-6 * r.w2[r.w2.length - 1]); return Math.sqrt(w || 1); };

  /* loads at a time: applied forces, plus what moving supports do through stiffness, damping and mass */
  function Loads(sys, dampOf) {
    const loads = live(sys.analysis.loads), varies = loads.some((l) => hasTimed(l)), Tc = sys.hasTemp && !sys.tempVaries; let thermal = null, fixed = null;
    const eps = 1e-7 * (sys.analysis.set.tEnd || 1);
    return {
      varies, start() { const g = sys.g(0), g1 = sys.g(eps), v = new Float64Array(sys.nf); if (varies) for (let i = 0; i < v.length; i++) v[i] = (g1[i] - g[i]) / eps; return { t: 0, g, v, a: new Float64Array(sys.nf) }; },
      move(m, t) { if (!varies) return { t, g: m.g, v: new Float64Array(sys.nf), a: new Float64Array(sys.nf) }; const h = t - m.t, g = sys.g(t), v = new Float64Array(sys.nf), a = new Float64Array(sys.nf); if (g.any || m.g.any) for (let i = 0; i < g.length; i++) { v[i] = (g[i] - m.g[i]) / h; a[i] = (v[i] - m.v[i]) / h; } return { t, g, v, a }; },
      at(t, m, u) {
        if (!varies && fixed && !u) return fixed; if (Tc && !thermal) { thermal = new Float64Array(sys.nf); sys.addThermal(thermal, t, 1, 1); }
        const full = sys.loadFull(t, { mech: Tc, u }); if (Tc) for (let i = 0; i < full.length; i++) full[i] += thermal[i];
        let net = full; if (m && (m.g.any || m.v.some((x) => x))) { const o = fullOps(sys), k = la().mul(o.K, m.g), i2 = la().mul(o.M, m.a), c = dampOf ? dampOf(m.v) : null; net = full.slice(); for (let i = 0; i < net.length; i++) net[i] -= k[i] + i2[i] + (c ? c[i] : 0); }
        const r = { full, F: sys.reduce(net) }; if (!varies) fixed = r; return r;
      }
    };
  }

  /* ---------- transient with large deflection, yielding, rubber or changing contact ----------
     Shares the element, spring, pressure and contact routines of statics through TR.statics.Model. Time marching is done on all dofs, so
     supports that move, rigid parts and remote points get their inertia from the motion they really make.
     Balance at the end of a step:  (1-a) r1 + a r0 - T'[ M a1 + (1-a) C v1 + a C v0 ] = 0,  r = applied - internal */
  async function newmarkNL(o) {
    const { doc, geom, mesh, an, ctx, st0, t0 } = o, set = an.set, A = la(), ST = TR.statics, tEnd = set.tEnd, al = Math.min(1 / 3, Math.max(0, set.numDamp == null ? 0.05 : set.numDamp)), be = (1 + al) ** 2 / 4, ga = 0.5 + al;
    const sys = o.sys, M = new ST.Model(sys), Mr = sys.Mmat(), MF = fullOps(sys).M, C = o.C, CF = o.dampFull, nf = sys.nf, log = o.log, base = live(an.loads).filter((l) => l.kind === 'baseExc').map((l) => ({ l, r: sys.influence(l.dir || [0, 0, 1]) }));
    const nrm = (x) => Math.sqrt(dot(x, x)), size = (() => { const X = mesh.X; let s = 0; for (let d = 0; d < 3; d++) { let a = Infinity, b = -Infinity; for (let i = d; i < X.length; i += 3) { if (X[i] < a) a = X[i]; if (X[i] > b) b = X[i]; } s += (b - a) ** 2; } return Math.sqrt(s) || 1; })();
    let u = new Float64Array(nf), v = new Float64Array(nf), a = new Float64Array(nf), t = 0;
    M.start(); M.step(0, 1, 1); if (st0) u = sys.join(st0); else { const g = sys.g(0); if (g.any) u = Float64Array.from(g); }
    const sp = Math.hypot(...(set.v0 || [0, 0, 0])); if (sp > 0) { const f = sys.influence(set.v0), q = sys.pickFree(f); for (let i = 0; i < q.length; i++) q[i] *= sp; sys.addT(q, v); }
    if (!M.eval(u, { K: true })) TR.fail('The starting shape turns an element inside out.', 'Check the starting state and the mesh.');
    let r0 = Float64Array.from(M.r), cv0 = CF ? CF(v) : null; if (st0) M.commit(u); // yielding of the static run is taken in one go
    { const f = Float64Array.from(r0); if (cv0) { const c = sys.reduce(cv0); for (let i = 0; i < f.length; i++) f[i] -= c[i]; } if (dot(f, f) > 0) { const q = A.pcg(Mr, f, { tol: 1e-9, precond: 'jacobi', maxIter: 2000 }); sys.addT(q.x, a); } }
    const sets = [], conv = { force: [], forceTol: [], time: [] }, big = [], kin = [], inner = [], nEn = mesh.blocks.reduce((s, b) => s + b.conn.length, 0), stress = M.nlb.some((q) => q), cap = Math.max(8, Math.floor(6.5e8 / (72 * mesh.nn + (stress ? 100 * nEn : 0)))); let every = Math.max(1, set.outEvery | 0 || 1), kept = 0, eInt = 0, fOld = null;
    const inertia = (a1, v1, w) => { const f = A.mul(MF, a1); if (CF) { const c = CF(v1); for (let i = 0; i < nf; i++) f[i] += w * c[i] + (1 - w) * cv0[i]; } return f; };
    const store = (last) => {
      const F = M.full(u), f = A.mul(MF, a), c = CF ? CF(v) : null, resid = new Float64Array(nf); for (let i = 0; i < nf; i++) resid[i] = F.fint[i] - F.fext[i] + f[i] + (c ? c[i] : 0);
      if (fOld) for (let i = 0; i < nf; i++) eInt += 0.5 * (F.fint[i] + fOld.f[i]) * (u[i] - fOld.u[i]); fOld = { f: F.fint, u }; let ek = 0; { const p = A.mul(MF, v); ek = dot(v, p) / 2; } kin.push([t, ek]); inner.push([t, eInt]);
      const s = sys.split(u); let mx = 0; for (let i = 0; i < s.u.length; i += 3) mx = Math.max(mx, Math.hypot(s.u[i], s.u[i + 1], s.u[i + 2])); big.push([t, mx]); if (!last && kept++ % every) return;
      const ab = Float64Array.from(a); for (const { l, r } of base) { const g = TR.val(l.a, t, 0, 0, 0); for (let i = 0; i < nf; i++) ab[i] += g * r[i]; }
      const R = { label: fmt(t) + ' s', t, u: s.u, rot: s.rot, v: sys.split(v).u, a: sys.split(ab).u, react: ST.reactions(sys, resid, u), contact: {} }; if (stress) Object.assign(R, ST.stresses(sys, u, M.h0, M.T)); if (M.T) R.T = Float64Array.from(M.T);
      for (const K of [...sys.contacts, ...sys.linContacts]) { if (!sys.contacts.includes(K)) K.linState(u); R.contact[K.id] = K.result(); }
      sets.push(R); if (sets.length > cap) { for (let k = sets.length - 2; k > 0; k--) if (k % 2) sets.splice(k, 1); every *= 2; }
    };
    if (!st0) M.commit(u); store();
    const marks = new Set([tEnd]); for (const l of live(an.loads)) for (const q of Object.values(l)) if (q && q.tab) for (const r of q.tab) if (r[0] > 1e-9 * tEnd && r[0] < tEnd * (1 - 1e-9)) marks.add(r[0]);
    const auto = !!set.autoDt, dt0 = Math.min(set.dt, tEnd), stops = [...marks].sort((x, y) => x - y), tolF = +set.tolF || 0.005, maxIt = Math.max(4, set.maxIt || 20), hMin = dt0 / 4096, hMax = auto ? 16 * dt0 : dt0; let h = dt0, si = 0, steps = 0, total = 0, cuts = 0, refTop = 0, top = 0, stop = null;
    while (t < tEnd * (1 - 1e-10)) {
      /* fixed steps stay on their grid; a step that fails is split and the grid is met again */
      const goal = Math.min(stops[si], auto ? Infinity : (Math.floor(t / dt0 + 1e-6) + 1) * dt0); let hh = h, hit = false; if (t + hh >= goal - 1e-6 * hh) { hh = goal - t; hit = true; } const t1 = hit ? goal : t + hh;
      const c0 = 1 / (be * hh * hh), c1 = 1 / (be * hh), c2 = 1 / (2 * be) - 1, d0 = ga / (be * hh), a1 = new Float64Array(nf), v1 = new Float64Array(nf), kinem = (w) => { for (let i = 0; i < nf; i++) { a1[i] = c0 * (w[i] - u[i]) - c1 * v[i] - c2 * a[i]; v1[i] = v[i] + hh * ((1 - ga) * a[i] + ga * a1[i]); } };
      M.step(t1, 1, 1); let w = Float64Array.from(u), good = false, bad = '', it = 0, R = null, rn = 0, slow = 0, best = Infinity;
      /* predictor: carry on with the present velocity where nothing holds the node */
      { const q = sys.pickFree(v), q2 = sys.pickFree(a); for (let i = 0; i < q.length; i++) q[i] = hh * q[i] + 0.5 * hh * hh * q2[i] * (al ? 0 : 1); sys.addT(q, w); }
      const residual = (x, K) => { if (!M.eval(x, { K })) return false; kinem(x); const f = sys.reduce(inertia(a1, v1, 1 - al)); R = new Float64Array(sys.n); for (let i = 0; i < sys.n; i++) R[i] = (1 - al) * M.r[i] + al * r0[i] - f[i]; rn = nrm(R); const ref = Math.max(M.ref, nrm(f), 1e-6 * refTop); refTop = Math.max(refTop, ref); residual.ref = ref; return isFinite(rn); };
      if (!residual(w, true)) { w = Float64Array.from(u); if (!residual(w, true)) bad = 'an element turned inside out'; }
      if (!bad) for (it = 1; it <= maxIt; it++) {
        total++; await ctx.tick(); const J = M.A; if (al) J.scale(1 - al); J.axpy(c0, Mr); if (C) J.axpy((1 - al) * d0, C); if (al && M.anti.length) for (let q = 1; q < M.anti.length; q += 2) for (let i = 0; i < M.anti[q].length; i++) M.anti[q][i] *= 1 - al;
        let rhs = R; if (M.miss > 0) { const g = M.gd, x = new Float64Array(nf), y = new Float64Array(nf); for (let i = 0; i < nf; i++) { x[i] = c0 * g[i]; y[i] = d0 * g[i]; } const f = A.mul(MF, x), c = CF ? CF(y) : null; if (c) for (let i = 0; i < nf; i++) f[i] += (1 - al) * c[i]; const q = sys.reduce(f); rhs = new Float64Array(sys.n); for (let i = 0; i < sys.n; i++) rhs[i] = R[i] + (1 - al) * (M.rhs[i] - M.r[i]) - q[i]; }
        let dq; try { dq = M.solve(rhs); } catch (e) { if (e.cancelled) throw e; bad = e.message; break; } if (!dq || !isFinite(nrm(dq))) { bad = 'the equations became singular'; break; }
        const step = sys.addT(dq, Float64Array.from(M.gd)), old = rn; let big1 = 0; for (const x of step) big1 = Math.max(big1, Math.abs(x)); if (big1 > 20 * size) { bad = 'part of the model flew off'; break; }
        let s = 1, ok = false, x = null; for (let k = 0; k < 6; k++) { x = Float64Array.from(w); A.axpy(s, step, x); ok = residual(x, true); if (ok && (it === 1 || rn <= 2 * old || k > 2 || M.changes)) break; s *= 0.5; } if (!ok) { bad = 'an element turned inside out'; break; }
        w = x; conv.force.push([total, rn]); conv.forceTol.push([total, tolF * residual.ref]); conv.time.push([total, t1]);
        if (rn <= tolF * residual.ref && M.miss <= 1e-9 * size && M.changes <= Math.floor(0.002 * M.closed) && (it > 1 || rn <= 0.02 * tolF * residual.ref || !sys.large)) { good = true; break; }
        if (residual.ref < 1e-290) { good = true; break; } if (rn < 0.9 * best) { best = rn; slow = 0; } else if (++slow > 7) { bad = 'the forces stopped getting closer to balance'; break; }
      }
      if (!good) {
        M.revert(); M.A = null; cuts++; h = hh * (it <= 2 ? 0.25 : 0.5); if (h < hMin || cuts > 400) { stop = bad || 'the forces were not in balance after ' + maxIt + ' iterations'; break; } if (cuts < 20) log.push('At ' + fmt(t1) + ' s: ' + (bad || 'the forces were not in balance after ' + maxIt + ' iterations') + '. Trying a smaller step.'); continue;
      }
      if (auto) { const d = new Float64Array(nf); for (let i = 0; i < nf; i++) d[i] = a1[i] - a[i]; top = Math.max(top, nrm(w)); const e = (Math.abs(be - 1 / 6) * hh * hh * nrm(d)) / (top || 1); if (e > 5e-3 && hh > dt0 / 256) { M.revert(); h = hh / 2; continue; } h = e < 3e-4 && it <= 6 && !hit ? Math.min(hMax, h * 1.5) : it > 12 ? h * 0.7 : h; } else if (h < dt0 && it <= 8) h = Math.min(dt0, h * 2);
      r0 = Float64Array.from(M.r); M.commit(w); u = w; v = Float64Array.from(v1); a = Float64Array.from(a1); if (CF) cv0 = CF(v); t = t1; steps++; if (Math.abs(t - stops[si]) < 1e-12 * tEnd) si++;
      const end = t >= tEnd * (1 - 1e-10); store(end); if (steps % 2 === 0 || end) ctx.progress({ phase: 'Stepping', pct: 0.1 + (0.9 * t) / tEnd, text: 'Time ' + fmt(t) + ' s of ' + fmt(tEnd) + ' s, ' + it + ' iterations' + (sys.contacts.length ? ', ' + M.closed + ' points in contact' : ''), series: { force: conv.force, forceTol: conv.forceTol } });
      if (steps > 1e5) TR.fail('That run needs more than 100,000 steps.', 'Use a longer time step or a shorter run.');
    }
    if (stop) { if (sets.length < 2) TR.fail('The run didn’t get past its first step: ' + stop + '.', 'Use a shorter time step, or check the supports and contacts.'); sys.warn('Stopped at ' + fmt(t) + ' s: ' + stop + '. Results up to there are kept. Try a shorter time step.'); }
    log.push(steps + ' steps, ' + total + ' iterations' + (cuts ? ', ' + cuts + ' steps split' : '')); if (base.length) log.push('Movement is relative to the shaken base; acceleration includes the base');
    const method = 'Newton-Raphson in time, ' + (M.S.method || 'direct'); M.free(); const r = done(sys, an, sets, { ok: !stop, log, iters: total, method, stats: { ...M.S.told(), steps, cuts, energy: { strain: eInt, kinetic: kin[kin.length - 1][1] } } }, t0); r.conv = conv; r.curve = { kinetic: kin, strain: inner, peak: big }; ctx.progress({ phase: 'Done', pct: 1 });
    return r;
  }

  TR.solvers.transient = async function (doc, geom, mesh, an, ctx) {
    /* contact that can open, close or slide is only followed when the nonlinear state of statics is there to do it */
    const canNL = !!(TR.statics && TR.statics.Model && TR.el.nl), t0 = now(), q = await setup(doc, geom, mesh, an, canNL ? Object.assign({}, ctx, { nlContact: true }) : ctx, { noPre: true }), { sys, K, M } = q, set = an.set, A = la(), n = sys.n, tEnd = set.tEnd;
    if (!(tEnd > 0) || !(set.dt > 0)) TR.fail('The end time and the time step must be above zero.', 'Set them in the analysis settings.');
    const from = an.from && ctx.results && ctx.results[an.from], st0 = from && from.type === 'static' && from.sets.length ? from.sets[from.sets.length - 1] : null; if (st0 && st0.u.length !== 3 * mesh.nn) TR.fail('The static result this starts from was solved on a different mesh.', 'Solve the static analysis again.');
    const dm = dampers(sys), kw = dm.kz ? 2 / (await wref(q, ctx)) : 0, al = set.alpha || 0, be = set.beta || 0; let C = dm.dash ? dm.dash.clone() : null;
    if (al || be || dm.kz) { C = A.combine(be, K, al, M); if (dm.dash) C.axpy(1, dm.dash); if (dm.kz) C.axpy(kw, dm.kz); }
    /* damping forces on all dofs, for reactions and moving supports */
    let Cf = null; const dampFull = C ? (v) => { const o = fullOps(sys); if (!Cf) { Cf = A.combine(be, o.K, al, o.M); const d = o.twin.Cmat(dm.kz ? { omega: 2 / kw } : undefined); if (d) Cf.axpy(1, d); } return A.mul(Cf, v); } : null;
    if (needsNewton(sys, set)) {
      if (canNL) { if (set.method === 'msup') sys.warn('Mode superposition can’t follow large deflection, yielding or changing contact, so the full method was used.'); return newmarkNL({ doc, geom, mesh, an, ctx, sys, C, dampFull, st0, t0, log: q.log }); }
      sys.warn('Large deflection, yielding and contact changes need a module that isn’t loaded, so this run is linear.');
    }
    const msup = set.method === 'msup', ld = Loads(sys, dampFull), sup = Object.keys(sys.owners), base = live(an.loads).filter((l) => l.kind === 'baseExc').map((l) => ({ l, r: sys.influence(l.dir || [0, 0, 1]) }));
    /* fixed steps are stretched to end exactly on time; automatic steps land on the rows of load tables */
    const marks = new Set([tEnd]); if (set.autoDt) for (const l of live(an.loads)) for (const v of Object.values(l)) if (v && v.tab) for (const r of v.tab) if (r[0] > 1e-9 * tEnd && r[0] < tEnd * (1 - 1e-9)) marks.add(r[0]);
    const stops = [...marks].sort((a, b) => a - b), steps0 = Math.max(1, Math.ceil(tEnd / set.dt - 1e-6)); let h = tEnd / steps0; const h0 = h, hMin = h / 1024, hMax = 16 * h;
    const cap = budget(sys, 3); let every = Math.max(1, set.outEvery | 0 || 1, Math.ceil(steps0 / cap)); if (every > (set.outEvery || 1)) sys.warn('Every ' + every + 'th step was kept so that the results fit in memory.');
    let m = ld.start(), L0 = ld.at(0, m), s = { u: new Float64Array(n), v: new Float64Array(n), a: null };
    if (st0) { const u = sys.join(st0); for (let i = 0; i < u.length; i++) u[i] -= m.g[i]; s.u = sys.pickFree(u); }
    const v0 = set.v0 || [0, 0, 0], sp = Math.hypot(...v0); if (sp > 0) { const f = sys.influence(v0); for (let i = 0; i < f.length; i++) f[i] = f[i] * sp - m.v[i]; s.v = sys.pickFree(f); }
    const sets = [], kin = [], str = [], big = [], needR = sup.length > 0;
    const store = (t, s, m, L) => {
      const uf = sys.addT(s.u, Float64Array.from(m.g)), vf = sys.addT(s.v, Float64Array.from(m.v)), af = sys.addT(s.a, Float64Array.from(m.a)), react = {};
      if (needR) { const o = fullOps(sys), r = A.mul(o.K, uf), i2 = A.mul(o.M, af), c = dampFull ? dampFull(vf) : null; for (let i = 0; i < r.length; i++) r[i] += i2[i] + (c ? c[i] : 0) - L.full[i]; for (const id of sup) react[id] = sys.reaction(id, r, uf); }
      for (const { l, r } of base) { const a = TR.val(l.a, t, 0, 0, 0); for (let i = 0; i < r.length; i++) af[i] += a * r[i]; }
      const a = sys.split(uf), e = { label: fmt(t) + ' s', t, u: a.u, rot: a.rot, v: sys.split(vf).u, a: sys.split(af).u, react }; if (sys.hasTemp) e.T = sys.tempVaries || !sets.length ? Float64Array.from(sys.temp(t, 1)) : sets[0].T; sets.push(e); // stress needs the heating taken out of the strain
      let mx = 0; for (let i = 0; i < a.u.length; i += 3) mx = Math.max(mx, Math.hypot(a.u[i], a.u[i + 1], a.u[i + 2])); big.push([t, mx]); kin.push([t, dot(s.v, A.mul(M, s.v)) / 2]); str.push([t, dot(s.u, A.mul(K, s.u)) / 2]);
      if (sets.length > 2 * cap) { for (let k = sets.length - 2; k > 0; k--) if (k % 2) sets.splice(k, 1); every *= 2; }
    };
    const say = (t) => ctx.progress({ phase: 'Stepping', pct: 0.3 + (0.7 * t) / tEnd, text: 'Time ' + fmt(t) + ' s of ' + fmt(tEnd) + ' s', series: { 'Largest movement': big } });
    let k = 0, t = 0, redo = 0;

    if (msup) {
      const kept = await findModes(q, { nModes: set.nModes || 12 }, ctx), top = hz(kept.w2[kept.w2.length - 1]), rv = DY.residual(K, M, kept, loadShapes(sys, ld.varies ? [{ t: 0 }, { t: tEnd / 2 }, { t: tEnd }] : [{ t: 0 }])), dp = modalDamping(kept, { alpha: al, beta: be }, dm), nm = kept.phi.length, R = Array.from(kept.w2, (w2, i) => (dp.full ? null : DY.recurrence(w2, dp.d[i], h)));
      if (top > 0 && h > 1 / (4 * top) && ld.varies) q.log.push('The time step is long next to the period of the highest mode used');
      const Mu = A.mul(M, s.u), Mv = A.mul(M, s.v), y = Float64Array.from(kept.phi, (p) => dot(p, Mu)), z = Float64Array.from(kept.phi, (p) => dot(p, Mv)); let p = Float64Array.from(kept.phi, (f) => dot(f, L0.F)), pq = Float64Array.from(rv.phi, (f) => dot(f, L0.F)), dy = new Float64Array(nm), dense = null;
      const accel = () => { for (let i = 0; i < nm; i++) { let a = p[i] - kept.w2[i] * y[i]; if (dp.full) for (let j = 0; j < nm; j++) a -= dp.full[i * nm + j] * z[j]; else a -= dp.d[i] * z[i]; dy[i] = a; } };
      if (dp.full) { const S = new Float64Array(nm * nm); for (let i = 0; i < nm; i++) for (let j = 0; j < nm; j++) S[i * nm + j] = (i === j ? 4 / (h * h) + kept.w2[i] : 0) + (2 / h) * dp.full[i * nm + j]; dense = A.dense.lu(S, nm); }
      const build = (pqOld, hh) => { const o = { u: new Float64Array(n), v: new Float64Array(n), a: new Float64Array(n) }; kept.phi.forEach((f, i) => { A.axpy(y[i], f, o.u); A.axpy(z[i], f, o.v); A.axpy(dy[i], f, o.a); }); rv.phi.forEach((f, i) => { A.axpy(pq[i] / rv.w2[i], f, o.u); if (pqOld) A.axpy((pq[i] - pqOld[i]) / (hh * rv.w2[i]), f, o.v); }); return o; };
      accel(); store(0, build(null), m, L0);
      for (k = 1; k <= steps0; k++) {
        t = k === steps0 ? tEnd : k * h; m = ld.move(m, t); const L = ld.at(t, m), p1 = Float64Array.from(kept.phi, (f) => dot(f, L.F)), q1 = Float64Array.from(rv.phi, (f) => dot(f, L.F));
        if (dense) { const b = new Float64Array(nm), w = new Float64Array(nm); for (let i = 0; i < nm; i++) { b[i] = p1[i] + (4 / (h * h)) * y[i] + (4 / h) * z[i] + dy[i]; for (let j = 0; j < nm; j++) b[i] += dp.full[i * nm + j] * ((2 / h) * y[j] + z[j]); } w.set(A.dense.luSolve(dense, b)); for (let i = 0; i < nm; i++) { const v1 = (2 / h) * (w[i] - y[i]) - z[i]; y[i] = w[i]; z[i] = v1; } }
        else for (let i = 0; i < nm; i++) { const r = R[i], a = r.E[0] * y[i] + r.E[1] * z[i] + r.b0[0] * p[i] + r.b1[0] * p1[i], b = r.E[2] * y[i] + r.E[3] * z[i] + r.b0[1] * p[i] + r.b1[1] * p1[i]; y[i] = a; z[i] = b; }
        p = p1; const old = pq; pq = q1; accel(); if (k % every === 0 || k === steps0) { store(t, build(old, h), m, L); say(t); } if (k % 8 === 0) await ctx.tick();
      }
      q.log.push(nm + ' modes and ' + rv.phi.length + ' static corrections, ' + steps0 + ' steps of ' + fmt(h) + ' s');
    } else {
      s.a = DY.accel0(K, M, C, L0.F, s.u, s.v); store(0, s, m, L0);
      const I = DY.Hht(K, M, C, Math.min(1 / 3, Math.max(0, set.numDamp == null ? 0.05 : set.numDamp))), nrm = (x) => Math.sqrt(dot(x, x)); let si = 0, top = 0, calm = 0;
      ctx.progress({ phase: 'Factoring', pct: 0.25, text: n + ' unknowns' }); await ctx.tick();
      while (t < tEnd * (1 - 1e-10)) {
        let hh = h, hit = false; if (set.autoDt) { if (t + hh >= stops[si] - 1e-6 * hh) { hh = stops[si] - t; hit = true; } } else if (k + 1 === steps0) hh = tEnd - t;
        const t1 = hit ? stops[si] : !set.autoDt && k + 1 === steps0 ? tEnd : t + hh; if (Math.abs(hh - h) < 1e-7 * h) hh = h;
        const m1 = ld.move(m, t1), L1 = ld.at(t1, m1), s1 = I.step(hh, s, L0.F, L1.F);
        if (set.autoDt) { // size of the term the step leaves out, against the largest movement so far
          const d = new Float64Array(n); for (let i = 0; i < n; i++) d[i] = s1.a[i] - s.a[i]; const nu = nrm(s1.u); top = Math.max(top, nu); const e = (Math.abs(I.be - 1 / 6) * hh * hh * nrm(d)) / (top || 1);
          if (e > 2e-3 && hh > hMin * 1.01 && redo < 4000) { h = hh / 2 >= hMin ? h / 2 : h; if (hit && h > hh / 2) h = h0 / 2 ** Math.ceil(Math.log2(h0 / (hh / 2))); calm = 0; redo++; continue; }
          calm = e < 1.2e-4 ? calm + 1 : 0; if (calm >= 4 && h * 2 <= hMax && !hit) { h *= 2; calm = 0; }
        }
        s = s1; m = m1; L0 = L1; t = t1; k++; if (hit) si++;
        if (!s.u.every(Number.isFinite)) TR.fail('The motion grew without limit at ' + fmt(t) + ' s.', 'Check the supports and the time step.');
        if (k % every === 0 || t >= tEnd * (1 - 1e-10)) { store(t, s, m, L0); say(t); } if (k % 4 === 0) await ctx.tick();
        if (k > 2e5) TR.fail('That run needs more than 200,000 steps.', 'Use a longer time step or a shorter run.');
      }
      I.free(); q.log.push(k + ' steps' + (set.autoDt ? ', ' + redo + ' redone smaller' : ' of ' + fmt(h) + ' s'));
    }
    if (base.length) q.log.push('Movement is relative to the shaken base; acceleration includes the base');
    const r = done(sys, an, sets, { log: q.log, iters: k, method: msup ? 'mode superposition' : 'implicit, one factorization per step size', stats: { steps: k, energy: { strain: str[str.length - 1][1], kinetic: kin[kin.length - 1][1] } } }, t0); r.curve = { kinetic: kin, strain: str, peak: big }; ctx.progress({ phase: 'Done', pct: 1 });
    return r;
  };
})();
