/* Cribwork graphics-card solver: conjugate gradients on WebGPU with a multigrid preconditioner.

   await TR.gpu.ready() -> {ok, name, vendor, software, maxBinding, maxBuffer}     ok:false, quietly, when there is no usable card
   await TR.gpu.pcg(A, b, {tol, maxIter, x0, nodes, dirs, coords, scalar, onIter, signal, tick}) -> {x, iters, res, ok, why, updates, levels, bytes, time}
   S = await TR.gpu.setup(A, {nodes, dirs, coords, scalar})    keeps everything on the card for more right-hand sides or new values:
     S.solve(b, o) , S.update(A2) (same pattern) , S.free()
   TR.gpu.shape(A.P, o) and TR.gpu.hierarchy(A, o) are the processor half on their own; TR.gpu.precond(H) runs the same cycle in plain JavaScript.
   Every result says where the time went, in seconds: setup on the processor, upload, compile (waiting for shaders) and iterate. await TR.gpu.warm() compiles the shaders early.
   With the desktop engine the set-up runs on all cores (desktop/native/src/mg.h); in a browser the same steps run here.
   TR.gpu.off = true turns it off. TR.gpu.minEq is the size from which 'auto' prefers the card. TR.gpu.wants(P, o) is that decision.

   nodes  Int32Array(n)   node of every equation (rising)          dirs    Uint8Array(n)  direction at that node, 0-2 moves, 3-5 turns
   coords Float64Array    x y z per node, for the rigid-body modes scalar  true for heat: one unknown per node

   How it works. A card only has 32-bit numbers here, so the card iterates on a correction in 32 bits while the processor keeps the answer and the true
   residual in 64 bits and hands the card a fresh residual whenever it has dropped by a few orders ("reliable updates"). The search direction survives
   that hand-over, because every new direction is made conjugate to the last one from q = A p rather than from residuals.
   A product is taken as  sum of Aij (xj - xi) + Si xi  with Si the row sum: stiffness knows nothing of a rigid shift, so subtracting first keeps the
   digits that a slender part would otherwise lose in 32 bits.
   The preconditioner is smoothed-aggregation multigrid (Vanek, Mandel, Brezina 1996) with Chebyshev smoothing over block-Jacobi and a dense inverse at
   the bottom. It is set up on the processor and runs entirely on the card. Every matrix, transfers between levels included, is cut into 3x3 blocks
   (1x1 for heat) in sliced-ELL form, 32 rows to a slice, so one shader does all products. */
(function () {
  'use strict';
  const TR = globalThis.TR, G = (TR.gpu = TR.gpu || {});
  const LANES = 32, clock = () => (globalThis.performance ? performance.now() : Date.now()) / 1000;
  const OPT = (G.opt = { theta: 0.08, thetaHeat: 0.03, degree: 2, ratio: 12, dense: 700, omega: 4 / 3, maxLevels: 10 });
  G.off = false; G.minEq = 100000;
  /* the desktop app's engine does the set-up on all cores (desktop/native/src/mg.h); null in a browser, where the same steps run here */
  const native = () => (TR.la && TR.la.backend === 'native' && TR.native && TR.native.mgShape ? TR.native : null);

  /* ================================================================ sliced-ELL storage
     Rows are grouped by 32; a slice is as wide as its longest row. Entry k of lane l sits at c = start + 32 k + l, its value m at (start + 32 k) bb + 32 m + l.
     Chunks are runs of whole slices small enough for one buffer binding. */
  class Sell {
    constructor(rows, bs, len, limit, Arr) {
      this.rows = rows; this.bs = bs; this.len = len; this.chunks = []; const bb = bs * bs, ns = Math.ceil(rows / LANES); this.chunkOf = new Uint16Array(ns); this.blocks = 0; this.used = 0;
      const width = new Int32Array(ns); for (let r = 0; r < rows; r++) { this.used += len[r]; if (len[r] > width[r >> 5]) width[r >> 5] = len[r]; }
      const cap = Math.floor((limit || 1 << 27) / (4 * bb)); // blocks per chunk
      for (let s = 0; s < ns;) { let e = s, t = 0; while (e < ns && (e === s || t + width[e] * LANES <= cap) && e - s < 100000) t += width[e++] * LANES; const c = { s0: s, r0: s * LANES, r1: Math.min(rows, e * LANES), sp: new Uint32Array(e - s + 1), cols: new Uint32Array(Math.max(1, t)), vals: new Arr(Math.max(1, t) * bb) }; for (let q = s; q < e; q++) { c.sp[q - s + 1] = c.sp[q - s] + width[q] * LANES; this.chunkOf[q] = this.chunks.length; } this.blocks += t; this.chunks.push(c); s = e; }
    }
    bytes(width = 4) { return this.blocks * (width * this.bs * this.bs + 4) + this.rows / 8; }
  }
  /* y = A x, y = b - A x, or y += A x. D: the diagonal blocks live apart and the difference form is used; without D it is a plain rectangular product */
  function sellMul(A, D, x, y, b, add) {
    const bs = A.bs, bb = bs * bs;
    for (const c of A.chunks) for (let r = c.r0; r < c.r1; r++) {
      const s = (r >> 5) - c.s0, l = r & 31, w = A.len[r]; let p = c.sp[s];
      if (bs === 1) { let t = 0; for (let k = 0; k < w; k++, p += LANES) t += c.vals[p + l] * x[c.cols[p + l]]; if (D) t += D[r] * x[r]; y[r] = b ? b[r] - t : add ? y[r] + t : t; continue; }
      let a0 = 0, a1 = 0, a2 = 0; const V = c.vals;
      for (let k = 0; k < w; k++, p += LANES) { const j = 3 * c.cols[p + l], q = p * 9 + l, x0 = x[j], x1 = x[j + 1], x2 = x[j + 2]; a0 += V[q] * x0 + V[q + 32] * x1 + V[q + 64] * x2; a1 += V[q + 96] * x0 + V[q + 128] * x1 + V[q + 160] * x2; a2 += V[q + 192] * x0 + V[q + 224] * x1 + V[q + 256] * x2; }
      const i = 3 * r; if (D) { const d = bb * r, x0 = x[i], x1 = x[i + 1], x2 = x[i + 2]; a0 += D[d] * x0 + D[d + 1] * x1 + D[d + 2] * x2; a1 += D[d + 3] * x0 + D[d + 4] * x1 + D[d + 5] * x2; a2 += D[d + 6] * x0 + D[d + 7] * x1 + D[d + 8] * x2; }
      if (b) { y[i] = b[i] - a0; y[i + 1] = b[i + 1] - a1; y[i + 2] = b[i + 2] - a2; } else if (add) { y[i] += a0; y[i + 1] += a1; y[i + 2] += a2; } else { y[i] = a0; y[i + 1] = a1; y[i + 2] = a2; }
    }
    return y;
  }

  /* ================================================================ from equations to blocks
     A block is the up to three moves (or turns) of one node; a unit is a node: one block, or two for nodes that turn as well. Directions that are held
     get a 1 on the diagonal. Nodes are renumbered along a space-filling curve and then by row length inside windows, which keeps neighbours close in
     memory and slices tight. */
  G.shape = function (P, o) {
    o = o || {}; const n = P.n, { ptr, idx } = P, bs = o.scalar ? 1 : 3; let nodes = o.nodes, dirs = o.dirs;
    if (bs === 3 && !nodes) { // no map given: consecutive equations with the same row structure belong together
      nodes = new Int32Array(n); dirs = new Uint8Array(n); let run = 0, q = 0;
      for (let j = 1; j < n; j++) { const a = ptr[j - 1] + 1, L = ptr[j] - a; let same = run < 2 && L === ptr[j + 1] - ptr[j]; for (let k = 0; same && k < L; k++) if (idx[a + k] !== idx[ptr[j] + k]) same = false; if (same) run++; else { run = 0; q++; } nodes[j] = q; dirs[j] = run; }
      if (n > 6 && q + 1 > n / 1.8) return G.shape(P, { scalar: true });
    }
    const N = o.plain ? null : native(); if (N && (nodes === undefined || nodes === null || nodes instanceof Int32Array) && (bs === 1 || dirs instanceof Uint8Array) && (!o.coords || o.coords instanceof Float64Array)) {
      const { nb, nu, n2, pos, ob, comp, at, first, len, wide, held, kind, node, back, rp, blk, src, odd } = N.mgShape(P, nodes || null, dirs || null, o.coords || null, bs) || {};
      if (nb) return { n, nb, nu, n2, bs, pos, ob, comp, at, first: first || null, len, wide, held, kind, node, coords: o.coords || null, nk: bs === 1 ? 1 : o.coords ? 6 : 3, map: { first, back, rp, blk, src, odd } }; // map: where the numbers of A.a go, row by row
    }
    const ob = new Int32Array(n), comp = new Uint8Array(n), bf = [], unitB = [], rot = [], unitNode = [];
    if (bs === 1) { for (let i = 0; i < n; i++) ob[i] = i; } else for (let j = 0, node = -1, d0 = -1; j < n; j++) { const nd = nodes[j], d = dirs[j]; if (nd !== node || ((d / 3) | 0) !== ((d0 / 3) | 0) || d <= d0) { const paired = nd === node && d0 < 3 && d > 2 && bf.length - unitB[unitB.length - 1] === 1; if (!paired) { unitB.push(bf.length); unitNode.push(nd); } bf.push(j); rot.push(d > 2 ? 1 : 0); } node = nd; d0 = d; ob[j] = bf.length - 1; comp[j] = d % 3; }
    const nb = bs === 1 ? n : bf.length, nu = bs === 1 ? n : unitB.length, first = bs === 1 ? null : Int32Array.from(bf); if (bs === 3) unitB.push(nb);
    const fst = (b) => (bs === 1 ? b : b < nb ? first[b] : n), ub = (u) => (bs === 1 ? u : unitB[u]);
    const len = new Int32Array(nb), mark = new Int32Array(nb).fill(-1); let wide = 0;
    for (let b = 0; b < nb; b++) { let w = 0; mark[b] = b; for (let p = ptr[fst(b)], e = ptr[fst(b + 1)]; p < e; p++) { const I = ob[idx[p]]; if (mark[I] !== b) { mark[I] = b; w++; len[I]++; } } len[b] += w; if (w > wide) wide = w; }
    /* order of units */
    if (nu >= 4194304) throw Error('too many nodes');
    const key = new Float64Array(nu), nodeOf = (u) => (bs === 1 ? (nodes ? nodes[u] : u) : unitNode[u]), M = 4194304;
    if (o.coords) {
      const X = o.coords, lo = [1e99, 1e99, 1e99], hi = [-1e99, -1e99, -1e99]; for (let u = 0; u < nu; u++) for (let k = 0; k < 3; k++) { const v = X[3 * nodeOf(u) + k]; if (v < lo[k]) lo[k] = v; if (v > hi[k]) hi[k] = v; }
      const h = 1023.99 / Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2], 1e-300), spread = (v) => { v = (v | (v << 16)) & 0x030000ff; v = (v | (v << 8)) & 0x0300f00f; v = (v | (v << 4)) & 0x030c30c3; return (v | (v << 2)) & 0x09249249; };
      for (let u = 0; u < nu; u++) { const q = 3 * nodeOf(u); key[u] = ((spread((X[q] - lo[0]) * h | 0) | (spread((X[q + 1] - lo[1]) * h | 0) << 1) | (spread((X[q + 2] - lo[2]) * h | 0) << 2)) >>> 0) * M + u; }
    } else for (let u = 0; u < nu; u++) key[u] = u;
    key.sort(); const ord = new Int32Array(nu); let n2 = 0, k = 0; const two = (u) => ub(u + 1) - ub(u) > 1;
    for (let t = 0; t < 2; t++) { for (let i = 0; i < nu; i++) { const u = key[i] % M; if (bs === 3 && two(u) ? t === 0 : t === 1) ord[k++] = u; } if (!t) n2 = k; }
    for (const [from, to] of [[0, n2], [n2, nu]]) for (let a = from; a < to; a += 1024) { const e = Math.min(to, a + 1024), w = key.subarray(a, e), o1 = ord.slice(a, e); for (let i = a; i < e; i++) w[i - a] = (2097151 - Math.min(2097151, len[ub(ord[i])])) * 1024 + i - a; w.sort(); for (let i = a; i < e; i++) ord[i] = o1[w[i - a] % 1024]; }
    const at = new Int32Array(nb), kind = new Uint8Array(nb), node = new Int32Array(nu); let b1 = 0;
    for (let i = 0; i < nu; i++) { const u = ord[i]; node[i] = nodeOf(u); for (let b = ub(u); b < ub(u + 1); b++) { kind[b1] = bs === 3 ? rot[b] : 0; at[b] = b1++; } }
    const pos = new Uint32Array(n), L2 = new Int32Array(nb), held = new Uint8Array(nb * bs).fill(1); for (let i = 0; i < n; i++) { pos[i] = bs * at[ob[i]] + comp[i]; held[pos[i]] = 0; } for (let b = 0; b < nb; b++) L2[at[b]] = len[b];
    return { n, nb, nu, n2, bs, pos, ob, comp, at, first, len: L2, wide, held, kind, node, coords: o.coords || null, nk: bs === 1 ? 1 : o.coords ? 6 : 3 };
  };

  /* the matrix of the finest level in 32 bits. D takes what rounding took from its row, so a rigid shift still costs nothing. */
  function fine(A, sh, L, limit) {
    const { n, nb, bs, ob, comp, at, first } = sh, bb = bs * bs, { ptr, idx } = A.P, a = A.a; let s = 0, m = 0; for (let i = 0; i < n; i++) { const v = a[ptr[i]]; if (v > 0) { s += v; m++; } } if (!s) throw Error('empty matrix'); const scale = m / s;
    if (!L.A) L.A = new Sell(nb, bs, sh.len, limit, Float32Array); const S = L.A, D = L.D || (L.D = new Float64Array(nb * bb)), cnt = new Int32Array(nb), where = new Int32Array(nb).fill(-1), mark = new Int32Array(nb).fill(-1), list = new Int32Array(sh.wide + 1), T = new Float64Array((sh.wide + 1) * bb), f = Math.fround; D.fill(0);
    const put = (r, c, t, flip) => { // one block into row r, returns nothing: D collects the rounding
      const ch = S.chunks[S.chunkOf[r >> 5]], p = ch.sp[(r >> 5) - ch.s0] + LANES * cnt[r]++, l = r & 31, d = bb * r; ch.cols[p + l] = c; const V = ch.vals, q = p * bb + l;
      if (bs === 1) { const v = T[t], g = f(v); V[q] = g; D[d] += v - g; return; }
      for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) { const v = flip ? T[t + 3 * j + i] : T[t + 3 * i + j], g = f(v); V[q + LANES * (3 * i + j)] = g; D[d + 3 * i + j] += v - g; }
    };
    for (let b = 0; b < nb; b++) {
      const j0 = bs === 1 ? b : first[b], j1 = bs === 1 ? b + 1 : b + 1 < nb ? first[b + 1] : n, r = at[b], d = bb * r; let w = 0; mark[b] = b;
      for (let j = j0; j < j1; j++) { const cj = comp[j]; for (let p = ptr[j], e = ptr[j + 1]; p < e; p++) { const i = idx[p], I = ob[i], v = a[p] * scale, ci = comp[i]; if (I === b) { D[d + bs * ci + cj] += v; if (ci !== cj) D[d + bs * cj + ci] += v; } else { if (mark[I] !== b) { mark[I] = b; where[I] = w * bb; list[w++] = I; } T[where[I] + bs * ci + cj] += v; } } }
      for (let k = 0; k < w; k++) { const R = at[list[k]]; put(R, r, k * bb, false); put(r, R, k * bb, true); } T.fill(0, 0, w * bb);
    }
    for (let i = 0; i < nb * bs; i++) if (sh.held[i]) D[bb * ((i / bs) | 0) + (bs + 1) * (i % bs)] = 1;
    L.scale = scale; return L;
  }

  /* inverse of a small symmetric positive matrix in place; false when it isn't positive. Everything runs along rows, which matters at a few hundred. */
  function invert(M, n, W) {
    for (let i = 0; i < n; i++) { const a = i * n; for (let j = 0; j <= i; j++) { const c = j * n; let v = M[a + j]; for (let k = 0; k < j; k++) v -= W[a + k] * W[c + k]; if (j < i) W[a + j] = v / W[c + j]; else { if (!(v > 1e-13 * Math.abs(M[a + i])) || !(v > 0)) return false; W[a + i] = Math.sqrt(v); } } }
    for (let i = 0; i < n; i++) { const a = i * n, g = 1 / W[a + i]; for (let j = 0; j < n; j++) M[a + j] = 0; for (let k = 0; k < i; k++) { const c = k * n, v = W[a + k]; if (v) for (let j = 0; j <= k; j++) M[a + j] -= v * M[c + j]; } for (let j = 0; j < i; j++) M[a + j] *= g; M[a + i] = g; } // M = L^-1
    for (let i = 0; i < n * n; i++) W[i] = M[i]; for (let i = 0; i < n * n; i++) M[i] = 0;
    for (let k = 0; k < n; k++) { const c = k * n; for (let i = 0; i <= k; i++) { const a = i * n, v = W[c + i]; if (v) for (let j = 0; j <= i; j++) M[a + j] += v * W[c + j]; } }
    for (let i = 0; i < n; i++) for (let j = 0; j < i; j++) M[j * n + i] = M[i * n + j]; return true;
  }
  /* block-Jacobi: a 3x3 inverse per block, or 6x6 over the two blocks of a unit kept as two 3x3 per row */
  function blockJacobi(L) {
    const { nb, bs, n2, A, D } = L, bb = bs * bs, dc = n2 ? 2 : 1, I = L.I && L.I.length === nb * dc * bb ? L.I : (L.I = new Float32Array(nb * dc * bb)); L.dc = dc; I.fill(0);
    if (bs === 1) { for (let i = 0; i < nb; i++) I[i] = D[i] > 0 ? 1 / D[i] : 1; return; }
    const M = new Float64Array(36), W = new Float64Array(36);
    for (let r = 0; r < nb;) {
      const w = r < 2 * n2 ? 2 : 1, m = 3 * w; M.fill(0);
      for (let q = 0; q < w; q++) for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) M[(3 * q + i) * m + 3 * q + j] = 0.5 * (D[9 * (r + q) + 3 * i + j] + D[9 * (r + q) + 3 * j + i]);
      if (w === 2) { const c = A.chunks[A.chunkOf[r >> 5]], l = r & 31; for (let k = 0, p = c.sp[(r >> 5) - c.s0]; k < A.len[r]; k++, p += LANES) if (c.cols[p + l] === r + 1) for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) M[i * 6 + 3 + j] = M[(3 + j) * 6 + i] = c.vals[p * 9 + l + LANES * (3 * i + j)]; }
      const d = [0, 1, 2, 3, 4, 5].map((i) => (i < m ? M[i * m + i] : 0)); if (!invert(M, m, W)) { M.fill(0); for (let i = 0; i < m; i++) M[i * m + i] = d[i] > 0 ? 0.5 / d[i] : 1; }
      for (let q = 0; q < w; q++) for (let p = 0; p < w; p++) for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) I[((r + q) * dc + p) * 9 + 3 * i + j] = M[(3 * q + i) * m + 3 * p + j];
      r += w;
    }
  }
  const pair = (L, r, k) => (r < 2 * L.n2 ? (r & ~1) + k : r); // block column of entry k of the inverse in row r
  function jacobiMul(L, x, y) { // y = D^-1 x
    const { nb, bs, dc, I } = L; if (bs === 1) { for (let i = 0; i < nb; i++) y[i] = I[i] * x[i]; return y; }
    for (let r = 0; r < nb; r++) { let a = 0, b = 0, c = 0; for (let k = 0; k < dc; k++) { const j = 3 * pair(L, r, k), q = 9 * (r * dc + k), x0 = x[j], x1 = x[j + 1], x2 = x[j + 2]; a += I[q] * x0 + I[q + 1] * x1 + I[q + 2] * x2; b += I[q + 3] * x0 + I[q + 4] * x1 + I[q + 5] * x2; c += I[q + 6] * x0 + I[q + 7] * x1 + I[q + 8] * x2; } y[3 * r] = a; y[3 * r + 1] = b; y[3 * r + 2] = c; } return y;
  }
  /* largest eigenvalue of D^-1 A: a few Lanczos steps written as preconditioned conjugate gradients on a rough right-hand side */
  function topEig(L, steps) {
    const m = L.nb * L.bs, r = new Float64Array(m), z = new Float64Array(m), p = new Float64Array(m), q = new Float64Array(m), al = [], be = []; let seed = 7, rz = 0;
    for (let i = 0; i < m; i++) { seed = (seed * 16807) % 2147483647; r[i] = L.held && L.held[i] ? 0 : (seed / 1073741824 - 1) * Math.sqrt(Math.max(0, L.D[L.bs * L.bs * ((i / L.bs) | 0) + (L.bs + 1) * (i % L.bs)])); }
    for (let k = 0; k < steps; k++) { jacobiMul(L, r, z); let s = 0; for (let i = 0; i < m; i++) s += r[i] * z[i]; if (!(s > 0)) break; const b = k ? s / rz : 0; rz = s; for (let i = 0; i < m; i++) p[i] = z[i] + b * p[i]; sellMul(L.A, L.D, p, q); let pq = 0; for (let i = 0; i < m; i++) pq += p[i] * q[i]; if (!(pq > 0)) break; const a = rz / pq; for (let i = 0; i < m; i++) r[i] -= a * q[i]; al.push(a); be.push(b); }
    const k = al.length; if (!k) return 1; const d = al.map((a, i) => 1 / a + (i ? be[i] / al[i - 1] : 0)), e = al.map((a, i) => (i ? Math.sqrt(be[i]) / al[i - 1] : 0)); // the tridiagonal matrix CG leaves behind
    let lo = 0, hi = 0; for (let i = 0; i < k; i++) hi = Math.max(hi, d[i] + e[i] + (i + 1 < k ? e[i + 1] : 0)); for (let t = 0; t < 40; t++) { const x = (lo + hi) / 2; let v = 1, above = false; for (let i = 0; i < k; i++) { v = d[i] - x - (i ? (e[i] * e[i]) / v : 0); if (v > 0) { above = true; break; } if (!v) v = -1e-30; } if (above) lo = x; else hi = x; } return hi;
  }

  /* ================================================================ one level of coarsening */
  const unitOf = (L, b) => (b < 2 * L.n2 ? b >> 1 : b - L.n2), firstOf = (L, u) => (u < L.n2 ? 2 * u : u + L.n2);
  /* neighbours that pull hard enough, per unit */
  function strong(L, theta) {
    const { A, D, nb, nu, bs } = L, bb = bs * bs, g = new Float64Array(nb * bs), sp = new Int32Array(nu + 1), t2 = theta * theta * bs; for (let i = 0; i < nb * bs; i++) { const d = D[bb * ((i / bs) | 0) + (bs + 1) * (i % bs)]; g[i] = d > 0 ? 1 / d : 1; }
    const lone = new Uint8Array(nu); let cap = 1024, si = new Int32Array(cap), sw = new Float32Array(cap), k = 0; const seen = new Int32Array(nu).fill(-1);
    for (let u = 0; u < nu; u++) {
      const b0 = firstOf(L, u), b1 = u < L.n2 ? b0 + 2 : b0 + 1; let any = 0;
      for (let r = b0; r < b1; r++) { const c = A.chunks[A.chunkOf[r >> 5]], l = r & 31, V = c.vals; if (k + A.len[r] > cap) { cap = 2 * cap + A.len[r]; const a = new Int32Array(cap), b = new Float32Array(cap); a.set(si); b.set(sw); si = a; sw = b; }
        for (let q = 0, p = c.sp[(r >> 5) - c.s0]; q < A.len[r]; q++, p += LANES) { const j = c.cols[p + l], v = unitOf(L, j); if (v === u) continue; let w = 0; for (let m = 0; m < bb; m++) { const x = V[p * bb + l + LANES * m]; w += x * x * g[bs * r + ((m / bs) | 0)] * g[bs * j + (m % bs)]; } any += w; if (w <= t2) continue; if (seen[v] >= sp[u]) { if (w > sw[seen[v]]) sw[seen[v]] = w; } else { seen[v] = k; si[k] = v; sw[k++] = w; } } }
      sp[u + 1] = k; if (!any) lone[u] = 1; // tied to nothing, like a node of given temperature: smoothing alone solves it, so it stays out of the coarser levels
    }
    return { sp, si, sw, lone };
  }
  function aggregate(nu, { sp, si, sw, lone }) { // between equals the first one wins, and rounding doesn't get a say in who is equal
    const g = new Int32Array(nu).fill(-1); let na = 0;
    for (let u = 0; u < nu; u++) { if (g[u] >= 0 || lone[u]) continue; let free = true; for (let k = sp[u]; k < sp[u + 1]; k++) if (g[si[k]] >= 0) { free = false; break; } if (!free || sp[u] === sp[u + 1]) continue; g[u] = na; for (let k = sp[u]; k < sp[u + 1]; k++) g[si[k]] = na; na++; }
    const h = g.slice(); for (let u = 0; u < nu; u++) if (h[u] < 0) { let b = -1, w = 0; for (let k = sp[u]; k < sp[u + 1]; k++) if (h[si[k]] >= 0 && sw[k] > w * 1.00001) { w = sw[k]; b = h[si[k]]; } if (b >= 0) g[u] = b; }
    for (let u = 0; u < nu; u++) { if (g[u] >= 0 || lone[u]) continue; g[u] = na; for (let k = sp[u]; k < sp[u + 1]; k++) if (g[si[k]] < 0) g[si[k]] = na; na++; }
    return { g, na };
  }
  /* splits the near-null space B over the aggregates and makes it orthonormal there: Q is the unsmoothed transfer, R the near-null space one level up */
  function tentative(L, g, na) {
    const { nu, bs, nk, B } = L, ms = new Int32Array(na + 1), ls = new Int32Array(nu); for (let u = 0; u < nu; u++) if (g[u] >= 0) ms[g[u] + 1]++; for (let a = 0; a < na; a++) ms[a + 1] += ms[a]; const fill = ms.slice(); for (let u = 0; u < nu; u++) if (g[u] >= 0) ls[fill[g[u]]++] = u;
    const Q = new Float64Array(B.length), R = new Float64Array(na * nk * nk); let W = new Float64Array(0);
    for (let a = 0; a < na; a++) {
      let m = 0; for (let k = ms[a]; k < ms[a + 1]; k++) m += bs * (ls[k] < L.n2 ? 2 : 1); if (W.length < m * nk) W = new Float64Array(2 * m * nk); let at = 0;
      const each = (cb) => { at = 0; for (let k = ms[a]; k < ms[a + 1]; k++) { const u = ls[k], b0 = firstOf(L, u) * bs, w = bs * (u < L.n2 ? 2 : 1); for (let i = 0; i < w; i++, at++) cb(b0 + i, at); } };
      each((i, t) => { for (let q = 0; q < nk; q++) W[q * m + t] = B[i * nk + q]; });
      for (let q = 0; q < nk; q++) {
        const o = q * m; let n0 = 0; for (let t = 0; t < m; t++) n0 += W[o + t] ** 2;
        for (let pass = 0; pass < 2; pass++) for (let p = 0; p < q; p++) { let s = 0; for (let t = 0; t < m; t++) s += W[p * m + t] * W[o + t]; for (let t = 0; t < m; t++) W[o + t] -= s * W[p * m + t]; R[(a * nk + p) * nk + q] += s; }
        let n1 = 0; for (let t = 0; t < m; t++) n1 += W[o + t] ** 2; if (n1 <= 1e-18 * n0 || !n1) { W.fill(0, o, o + m); continue; } // this mode adds nothing here
        const s = Math.sqrt(n1); R[(a * nk + q) * nk + q] = s; for (let t = 0; t < m; t++) W[o + t] /= s;
      }
      each((i, t) => { for (let q = 0; q < nk; q++) Q[i * nk + q] = W[q * m + t]; });
    }
    return { Q, R };
  }
  /* P = (I - w D^-1 A) Q, one row of blocks at a time: entry = aggregate, bs x nk values */
  function smoothP(L, g, na, Q, omega) {
    const { A, D, I, dc, nb, nu, bs, nk } = L, e = bs * nk, pp = new Int32Array(nb + 1), seen = new Int32Array(na).fill(-1), list = []; let cap = nb * 4 * e, V = new Float32Array(cap), J = new Int32Array(nb * 4), k = 0; let T = new Float64Array(2 * 64 * e); const w = -omega / L.top;
    for (let u = 0; u < nu; u++) {
      const b0 = firstOf(L, u), nr = u < L.n2 ? 2 : 1; if (g[u] < 0) { for (let q = 0; q < nr; q++) pp[b0 + q + 1] = k; continue; } list.length = 0; const slot = (a) => { let s = seen[a]; if (s < 0) { s = seen[a] = list.length; list.push(a); if (2 * list.length * e > T.length) { const t = new Float64Array(2 * T.length); t.set(T); T = t; } T.fill(0, 2 * s * e, 2 * (s + 1) * e); } return s; }; slot(g[u]);
      for (let q = 0; q < nr; q++) {
        const r = b0 + q, c = A.chunks[A.chunkOf[r >> 5]], l = r & 31, S = c.vals;
        if (bs === 1) { T[2 * seen[g[u]]] += D[r] * Q[r]; for (let i = 0, p = c.sp[(r >> 5) - c.s0]; i < A.len[r]; i++, p += LANES) { const j = c.cols[p + l]; if (g[j] >= 0) T[2 * slot(g[j])] += S[p + l] * Q[j]; } continue; }
        { let t = (2 * seen[g[u]] + q) * e, d = 9 * r, o = 3 * r * nk; for (let m = 0; m < nk; m++) { const x = Q[o + m], y = Q[o + nk + m], z = Q[o + 2 * nk + m]; T[t + m] += D[d] * x + D[d + 1] * y + D[d + 2] * z; T[t + nk + m] += D[d + 3] * x + D[d + 4] * y + D[d + 5] * z; T[t + 2 * nk + m] += D[d + 6] * x + D[d + 7] * y + D[d + 8] * z; } }
        for (let i = 0, p = c.sp[(r >> 5) - c.s0]; i < A.len[r]; i++, p += LANES) {
          const j = c.cols[p + l], G1 = g[unitOf(L, j)]; if (G1 < 0) continue; const v = p * 9 + l, t = (2 * slot(G1) + q) * e, o = 3 * j * nk, a0 = S[v], a1 = S[v + 32], a2 = S[v + 64], b0 = S[v + 96], b1 = S[v + 128], b2 = S[v + 160], c0 = S[v + 192], c1 = S[v + 224], c2 = S[v + 256];
          for (let m = 0; m < nk; m++) { const x = Q[o + m], y = Q[o + nk + m], z = Q[o + 2 * nk + m]; T[t + m] += a0 * x + a1 * y + a2 * z; T[t + nk + m] += b0 * x + b1 * y + b2 * z; T[t + 2 * nk + m] += c0 * x + c1 * y + c2 * z; }
        }
      }
      const nl = list.length; if ((k + 2 * nl) * e > cap) { cap = 2 * cap + 2 * nl * e; const v = new Float32Array(cap), j = new Int32Array(cap / e); v.set(V); j.set(J); V = v; J = j; }
      for (let q = 0; q < nr; q++) { const r = b0 + q; for (let s = 0; s < nl; s++) { J[k] = list[s]; for (let i = 0; i < bs; i++) for (let m = 0; m < nk; m++) { let v = 0; for (let h = 0; h < nr; h++) for (let j = 0; j < bs; j++) v += I[(r * dc + h) * bs * bs + bs * i + j] * T[(2 * s + h) * e + j * nk + m]; V[k * e + i * nk + m] = w * v + (list[s] === g[u] ? Q[(bs * r + i) * nk + m] : 0); } k++; } pp[r + 1] = k; }
      for (let s = 0; s < nl; s++) seen[list[s]] = -1;
    }
    return { pp, J: J.slice(0, k), V: V.slice(0, k * e) };
  }
  /* the coarse matrix P' A P as a new level. Built a fine row at a time, upper half only, into a hash of aggregate pairs. */
  function galerkin(L, na, P, R, limit) {
    const { A, D, nb, bs, nk } = L, e = bs * nk, kk = nk * nk, { pp, J, V } = P; let size = 1 << 12, cap = 1024, nnz = 0; while (size < na * 40) size <<= 1; let tab = new Int32Array(size).fill(-1), hi = new Int32Array(cap), hj = new Int32Array(cap), hv = new Float64Array(cap * kk);
    const find = (i, j) => {
      let h = (Math.imul(i, 73856093) ^ Math.imul(j, 19349663)) & (size - 1); for (;;) { const s = tab[h]; if (s < 0) break; if (hi[s] === i && hj[s] === j) return s; h = (h + 1) & (size - 1); }
      if (nnz === cap) { cap *= 2; const a = new Int32Array(cap), b = new Int32Array(cap), v = new Float64Array(cap * kk); a.set(hi); b.set(hj); v.set(hv); hi = a; hj = b; hv = v; } hi[nnz] = i; hj[nnz] = j; tab[h] = nnz++;
      if (nnz * 2 > size) { size *= 2; tab = new Int32Array(size).fill(-1); for (let s = 0; s < nnz; s++) { let q = (Math.imul(hi[s], 73856093) ^ Math.imul(hj[s], 19349663)) & (size - 1); while (tab[q] >= 0) q = (q + 1) & (size - 1); tab[q] = s; } } return nnz - 1;
    };
    const seen = new Int32Array(na).fill(-1), list = []; let T = new Float64Array(64 * e);
    const slot = (a) => { let s = seen[a]; if (s < 0) { s = seen[a] = list.length; list.push(a); if (list.length * e > T.length) { const t = new Float64Array(2 * T.length); t.set(T); T = t; } T.fill(0, s * e, (s + 1) * e); } return s; };
    for (let r = 0; r < nb; r++) {
      const c = A.chunks[A.chunkOf[r >> 5]], l = r & 31, S = c.vals; let p = c.sp[(r >> 5) - c.s0]; list.length = 0;
      for (let i = -1; i < A.len[r]; i++) {
        let j, a0, a1, a2, b0, b1, b2, c0, c1, c2;
        if (bs === 1) { if (i < 0) { j = r; a0 = D[r]; } else { j = c.cols[p + l]; a0 = S[p + l]; p += LANES; } for (let q = pp[j]; q < pp[j + 1]; q++) { const t = slot(J[q]); T[t] += a0 * V[q]; } continue; }
        if (i < 0) { const d = 9 * r; j = r; a0 = D[d]; a1 = D[d + 1]; a2 = D[d + 2]; b0 = D[d + 3]; b1 = D[d + 4]; b2 = D[d + 5]; c0 = D[d + 6]; c1 = D[d + 7]; c2 = D[d + 8]; }
        else { const v = p * 9 + l; j = c.cols[p + l]; a0 = S[v]; a1 = S[v + 32]; a2 = S[v + 64]; b0 = S[v + 96]; b1 = S[v + 128]; b2 = S[v + 160]; c0 = S[v + 192]; c1 = S[v + 224]; c2 = S[v + 256]; p += LANES; }
        if (nk === 6) { for (let q = pp[j], q1 = pp[j + 1]; q < q1; q++) { // written out: this is where the set-up spends its time
          const g = J[q], g1 = seen[g], t = (g1 < 0 ? slot(g) : g1) * 18, o = q * 18; let x, y, z;
          x = V[o + 0]; y = V[o + 6]; z = V[o + 12]; T[t + 0] += a0 * x + a1 * y + a2 * z; T[t + 6] += b0 * x + b1 * y + b2 * z; T[t + 12] += c0 * x + c1 * y + c2 * z;
          x = V[o + 1]; y = V[o + 7]; z = V[o + 13]; T[t + 1] += a0 * x + a1 * y + a2 * z; T[t + 7] += b0 * x + b1 * y + b2 * z; T[t + 13] += c0 * x + c1 * y + c2 * z;
          x = V[o + 2]; y = V[o + 8]; z = V[o + 14]; T[t + 2] += a0 * x + a1 * y + a2 * z; T[t + 8] += b0 * x + b1 * y + b2 * z; T[t + 14] += c0 * x + c1 * y + c2 * z;
          x = V[o + 3]; y = V[o + 9]; z = V[o + 15]; T[t + 3] += a0 * x + a1 * y + a2 * z; T[t + 9] += b0 * x + b1 * y + b2 * z; T[t + 15] += c0 * x + c1 * y + c2 * z;
          x = V[o + 4]; y = V[o + 10]; z = V[o + 16]; T[t + 4] += a0 * x + a1 * y + a2 * z; T[t + 10] += b0 * x + b1 * y + b2 * z; T[t + 16] += c0 * x + c1 * y + c2 * z;
          x = V[o + 5]; y = V[o + 11]; z = V[o + 17]; T[t + 5] += a0 * x + a1 * y + a2 * z; T[t + 11] += b0 * x + b1 * y + b2 * z; T[t + 17] += c0 * x + c1 * y + c2 * z;
        } continue; }
        for (let q = pp[j], q1 = pp[j + 1]; q < q1; q++) { const t = slot(J[q]) * e, o = q * e; for (let m = 0; m < nk; m++) { const x = V[o + m], y = V[o + nk + m], z = V[o + 2 * nk + m]; T[t + m] += a0 * x + a1 * y + a2 * z; T[t + nk + m] += b0 * x + b1 * y + b2 * z; T[t + 2 * nk + m] += c0 * x + c1 * y + c2 * z; } }
      }
      for (let q = pp[r]; q < pp[r + 1]; q++) { const a = J[q], o = q * e; for (let s = 0; s < list.length; s++) { const b = list[s]; if (b < a) continue; const h = find(a, b) * kk, t = s * e;
        if (bs === 1) { hv[h] += V[q] * T[t]; continue; }
        if (nk === 6) { for (let i = 0; i < 6; i++) { const x = V[o + i], y = V[o + 6 + i], z = V[o + 12 + i], w = h + i * 6; hv[w + 0] += x * T[t + 0] + y * T[t + 6] + z * T[t + 12]; hv[w + 1] += x * T[t + 1] + y * T[t + 7] + z * T[t + 13]; hv[w + 2] += x * T[t + 2] + y * T[t + 8] + z * T[t + 14]; hv[w + 3] += x * T[t + 3] + y * T[t + 9] + z * T[t + 15]; hv[w + 4] += x * T[t + 4] + y * T[t + 10] + z * T[t + 16]; hv[w + 5] += x * T[t + 5] + y * T[t + 11] + z * T[t + 17]; } continue; }
        for (let i = 0; i < nk; i++) { const x = V[o + i], y = V[o + nk + i], z = V[o + 2 * nk + i], w = h + i * nk; for (let m = 0; m < nk; m++) hv[w + m] += x * T[t + m] + y * T[t + nk + m] + z * T[t + 2 * nk + m]; } } }
      for (let s = 0; s < list.length; s++) seen[list[s]] = -1;
    }
    /* into blocks: nk = 6 makes two block rows per aggregate */
    const cb = nk / bs, cn = na * cb, len = new Int32Array(cn), bb = bs * bs; for (let s = 0; s < nnz; s++) for (let q = 0; q < cb; q++) { len[hi[s] * cb + q] += hi[s] === hj[s] ? cb - 1 : cb; if (hi[s] !== hj[s]) len[hj[s] * cb + q] += cb; }
    const C = { nb: cn, nu: na, n2: cb === 2 ? na : 0, bs, nk, B: R, A: new Sell(cn, bs, len, limit, Float64Array), D: new Float64Array(cn * bb), scale: 1 }, cnt = new Int32Array(cn);
    const put = (r, c, h, i0, j0, flip) => { const ch = C.A.chunks[C.A.chunkOf[r >> 5]], p = ch.sp[(r >> 5) - ch.s0] + LANES * cnt[r]++, l = r & 31; ch.cols[p + l] = c; for (let i = 0; i < bs; i++) for (let j = 0; j < bs; j++) ch.vals[p * bb + l + LANES * (bs * i + j)] = flip ? hv[h + (j0 + j) * nk + i0 + i] : hv[h + (i0 + i) * nk + j0 + j]; };
    const sorted = (from, key) => { const c = new Int32Array(na + 1), o = new Int32Array(nnz); for (let s = 0; s < nnz; s++) c[key[s] + 1]++; for (let a = 0; a < na; a++) c[a + 1] += c[a]; for (let i = 0; i < nnz; i++) { const s = from ? from[i] : i; o[c[key[s]]++] = s; } return o; }, ord = sorted(sorted(null, hj), hi); // so that every row ends up sorted by column
    for (let i0 = 0; i0 < nnz; i0++) { const s = ord[i0], a = hi[s], b = hj[s], h = s * kk; for (let x = 0; x < cb; x++) for (let y = 0; y < cb; y++) if (a === b && x === y) for (let i = 0; i < bs; i++) for (let j = 0; j < bs; j++) C.D[(a * cb + x) * bb + bs * i + j] = 0.5 * (hv[h + (bs * x + i) * nk + bs * x + j] + hv[h + (bs * x + j) * nk + bs * x + i]); else { put(a * cb + x, b * cb + y, h, bs * x, bs * y, false); if (a !== b) put(b * cb + y, a * cb + x, h, bs * y, bs * x, true); } }
    C.held = new Uint8Array(cn * bs); for (let i = 0; i < cn * bs; i++) { const d = bb * ((i / bs) | 0) + (bs + 1) * (i % bs); if (!(C.D[d] > 1e-14)) { C.D[d] = 1; C.held[i] = 1; } } // modes an aggregate doesn't have
    return C;
  }
  /* transfers as block matrices: P has a block row per fine block, its transpose one per coarse block */
  function transfers(L, C, P, limit) {
    const { nb, bs, nk } = L, cb = nk / bs, e = bs * nk, bb = bs * bs, { pp, J, V } = P, lp = new Int32Array(nb), lr = new Int32Array(C.nb); for (let r = 0; r < nb; r++) { lp[r] = (pp[r + 1] - pp[r]) * cb; for (let q = pp[r]; q < pp[r + 1]; q++) for (let x = 0; x < cb; x++) lr[J[q] * cb + x]++; }
    const T = new Sell(nb, bs, lp, limit, Float32Array), U = new Sell(C.nb, bs, lr, limit, Float32Array), cnt = new Int32Array(C.nb);
    for (let r = 0; r < nb; r++) { const c = T.chunks[T.chunkOf[r >> 5]], l = r & 31; let p = c.sp[(r >> 5) - c.s0]; for (let q = pp[r]; q < pp[r + 1]; q++) for (let x = 0; x < cb; x++, p += LANES) { const R = J[q] * cb + x, d = U.chunks[U.chunkOf[R >> 5]], k = d.sp[(R >> 5) - d.s0] + LANES * cnt[R]++, m = R & 31; c.cols[p + l] = R; d.cols[k + m] = r; for (let i = 0; i < bs; i++) for (let j = 0; j < bs; j++) { const v = V[q * e + i * nk + bs * x + j]; c.vals[p * bb + l + LANES * (bs * i + j)] = v; d.vals[k * bb + m + LANES * (bs * j + i)] = v; } } }
    return { P: T, R: U };
  }
  /* the smallest level as a dense inverse, 32-bit */
  function denseInverse(L) {
    const n = L.nb * L.bs, bs = L.bs, bb = bs * bs, M = new Float64Array(n * n), A = L.A; for (let r = 0; r < L.nb; r++) { const c = A.chunks[A.chunkOf[r >> 5]], l = r & 31; for (let i = 0; i < bs; i++) for (let j = 0; j < bs; j++) { M[(bs * r + i) * n + bs * r + j] = L.D[bb * r + bs * i + j]; for (let k = 0, p = c.sp[(r >> 5) - c.s0]; k < A.len[r]; k++, p += LANES) M[(bs * r + i) * n + bs * c.cols[p + l] + j] = c.vals[p * bb + l + LANES * (bs * i + j)]; } }
    const W = new Float64Array(n * n); for (let t = 0, s = 0; t < 8; t++, s = s ? s * 30 : 1e-10) { const N = M.slice(); if (s) for (let i = 0; i < n; i++) N[i * n + i] *= 1 + s; if (invert(N, n, W)) return Float32Array.from(N); W.fill(0); } return null;
  }

  /* rigid moves and turns about the middle, in units of the model's size, as columns for every number of the finest level */
  function modes(sh, nk) {
    const { nb, nu, n2, bs } = sh, B = new Float64Array(nb * bs * nk); if (nk === 1) B.fill(1); else { const X = sh.coords, c = [0, 0, 0]; let s = 1; if (X) { for (let u = 0; u < nu; u++) for (let k = 0; k < 3; k++) c[k] += X[3 * sh.node[u] + k] / nu; s = 0; for (let u = 0; u < nu; u++) for (let k = 0; k < 3; k++) s = Math.max(s, Math.abs(X[3 * sh.node[u] + k] - c[k])); s = 1 / (s || 1); }
      for (let r = 0; r < nb; r++) { const q = 3 * sh.node[r < 2 * n2 ? r >> 1 : r - n2], b = 3 * r * nk; if (sh.kind[r]) { if (nk === 6) for (let i = 0; i < 3; i++) B[b + i * 6 + 3 + i] = s; continue; } for (let i = 0; i < 3; i++) B[b + i * nk + i] = 1; if (nk === 6) { const x = (X[q] - c[0]) * s, y = (X[q + 1] - c[1]) * s, z = (X[q + 2] - c[2]) * s; B[b + 4] = z; B[b + 5] = -y; B[b + 9] = -z; B[b + 11] = x; B[b + 15] = y; B[b + 16] = -x; } } }
    for (let i = 0; i < nb * bs; i++) if (sh.held[i]) for (let k = 0; k < nk; k++) B[i * nk + k] = 0; return B;
  }
  /* the largest eigenvalue, and who belongs to which aggregate: weaker ties count too when the level would hardly shrink */
  function ties(L, theta, steps) { let ag = null; for (let t = 0; t < 3; t++) { ag = aggregate(L.nu, strong(L, theta)); if (ag.na < 0.5 * L.nu) break; theta *= 0.3; } return { top: topEig(L, steps), g: ag.g, na: ag.na, theta }; }

  /* ================================================================ the whole hierarchy
     Two sets of the same steps on the same arrays: in JavaScript, and on all cores by the desktop engine. */
  const HAND = { fine, jacobi: blockJacobi, modes, top: topEig, ties, begin: (L, theta, steps) => () => ties(L, theta, steps), tentative: (L, t) => tentative(L, t.g, t.na), smooth: (L, t, Q, omega) => smoothP(L, t.g, t.na, Q, omega), galerkin, transfers, dense: denseInverse };
  const CORES = {
    fine(A, sh, L, limit) {
      const m = sh.nb * sh.bs * sh.bs; if (!L.A) L.A = new Sell(sh.nb, sh.bs, sh.len, limit, Float32Array); if (!L.D) L.D = new Float64Array(m); if (!L.S) L.S = new Float32Array(m); L.nk = L.nk || 1;
      L.scale = native().mgFine(A.P, A.a, sh, L); if (!L.scale) throw Error('empty matrix'); return L;
    },
    jacobi(L) { const m = L.nb * L.bs * L.bs * (L.dc = L.n2 ? 2 : 1); if (!L.I || L.I.length !== m) L.I = new Float32Array(m); native().mgJacobi(L); },
    modes(sh, nk) { const B = new Float64Array(sh.nb * sh.bs * nk); native().mgModes(sh, sh.coords, nk, B); return B; },
    top: (L, steps) => native().mgTop(L, steps),
    ties: (L, theta, steps) => native().mgTiesEnd(native().mgTiesStart(L, theta, steps)),
    begin(L, theta, steps) { const N = native(), t = N.mgTiesStart(L, theta, steps); return () => N.mgTiesEnd(t); }, // the engine's threads are at it while this one goes on
    tentative(L, t) { const Q = new Float64Array(L.B.length), R = new Float64Array(t.na * L.nk * L.nk); native().mgTentative(L, t.na, t.ms, t.ls, Q, R); return { Q, R }; },
    /* here P is made straight in the sliced form it travels in, and read back from that */
    smooth(L, t, Q, omega, limit) { const len = new Int32Array(L.nb); native().mgReach(L, t.g, t.na, len); const P = new Sell(L.nb, L.bs, len, limit, Float32Array); native().mgSmooth(L, t.g, t.na, Q, -omega / L.top, P); return P; },
    /* a coarse matrix stands in 32 bits, as the card gets it; the next product and the dense inverse take the exact numbers from the pairs it was made of */
    galerkin(L, na, P, R, limit) {
      const { bs, nk } = L, cb = nk / bs, cn = na * cb, m = cn * bs, pairs = native().mgTriple(L, na, P), C = { nb: cn, nu: na, n2: cb === 2 ? na : 0, bs, nk, B: R, A: new Sell(cn, bs, pairs.len, limit, Float32Array), pairs, D: new Float64Array(m * bs), S: new Float32Array(m * bs), held: new Uint8Array(m), scale: 1 }; native().mgCoarse(C); return C;
    },
    transfers(L, C, P, limit) { const cb = L.nk / L.bs, t = native().mgTurn(P, C.nu, cb), R = new Sell(C.nb, L.bs, t.lr, limit, Float32Array); native().mgTranspose(P, C.nu, cb, t, R); return { P, R }; },
    dense(L) { const n = L.nb * L.bs, M = new Float32Array(n * n); return native().mgDense(L, M) ? M : null; }
  };
  const steps = (sh) => (native() && (!sh || sh.map) ? CORES : HAND);
  G.parts = { hand: HAND, cores: CORES, strong, aggregate, rowSums, Sell }; // for the tests
  /* o.ready(L, l, U) hears of every level above the dense one once its matrix, inverses and row sums stand (and of the level U before it once its transfers do), so that
     they can travel to the card while the next one is made */
  G.hierarchy = function (A, o) {
    o = Object.assign({}, OPT, o); const t0 = clock(), sh = o.shape || G.shape(A.P, o), { nb, nu, n2, bs, nk } = sh, limit = o.limit, levels = [], by = o.plain ? HAND : steps(sh); let L = { nb, nu, n2, bs, nk, held: sh.held }; by.fine(A, sh, L, limit); by.jacobi(L); L.B = by.modes(sh, nk);
    levels.push(L); let theta = bs === 1 ? o.thetaHeat : o.theta;
    while (levels.length < o.maxLevels && L.nb * bs > o.dense) {
      const l = levels.length - 1, end = by.begin(L, theta, l ? 12 : 8); let t; try { if (o.ready) o.ready(L, l, l ? levels[l - 1] : null); } finally { t = end(); } L.top = 1.08 * t.top; theta = t.theta; if (t.na > 0.8 * L.nu) break; // it no longer shrinks
      const { Q, R } = by.tentative(L, t), P = by.smooth(L, t, Q, o.omega, limit); L.B = null; const C = by.galerkin(L, t.na, P, R, limit); by.jacobi(C); L.T = by.transfers(L, C, P, limit); levels.push(C); L = C; theta *= 0.5;
    }
    L.B = null; if (L.nb * bs <= 1.5 * o.dense) L.inv = by.dense(L); if (!L.inv && !L.top) L.top = 1.08 * by.top(L, 12); // no inverse: the last level is only smoothed
    const H = { shape: sh, levels, opt: o, scale: levels[0].scale, bytes: 0 }; H.bytes = bytesOf(H); H.time = clock() - t0; return H;
  };
  const bytesOf = (H) => { let s = 0; for (const L of H.levels) { s += L.A.bytes() + 2 * L.I.length * 4 + 4 * 5 * L.nb * L.bs; if (L.T) s += L.T.P.bytes() + L.T.R.bytes(); if (L.inv) s += 4 * L.inv.length; } return s + 5 * 4 * H.levels[0].nb * H.levels[0].bs; };
  /* Chebyshev steps on [top/ratio, top] of D^-1 A: weights of the old direction and of the new residual */
  const cheby = (L, o) => { const hi = L.top, lo = hi / o.ratio, th = (hi + lo) / 2, de = (hi - lo) / 2, sg = th / de, w = [[0, 1 / th]]; let rho = 1 / sg; for (let k = 1; k < o.degree; k++) { const r1 = 1 / (2 * sg - rho); w.push([r1 * rho, (2 * r1) / de]); rho = r1; } return w; };

  /* the same cycle on the processor, as a preconditioner for TR.la.pcg: z = M r */
  G.precond = function (H) {
    const sh = H.shape, vs = H.levels.map((L) => { const m = L.nb * L.bs; return { b: new Float64Array(m), x: new Float64Array(m), d: new Float64Array(m), r: new Float64Array(m), t: new Float64Array(m), w: cheby(L, H.opt) }; });
    const smooth = (L, v, zero) => { v.w.forEach(([c1, c2], k) => { if (k || !zero) sellMul(L.A, L.D, v.x, v.r, v.b); jacobiMul(L, k || !zero ? v.r : v.b, v.t); for (let i = 0; i < v.x.length; i++) { v.d[i] = c1 * v.d[i] + c2 * v.t[i]; v.x[i] = k || !zero ? v.x[i] + v.d[i] : v.d[i]; } }); };
    const cycle = (l) => { const L = H.levels[l], v = vs[l]; if (L.inv) { const n = v.x.length; for (let i = 0; i < n; i++) { let s = 0; for (let j = 0; j < n; j++) s += L.inv[i * n + j] * v.b[j]; v.x[i] = s; } return; } smooth(L, v, true); if (L.T) { sellMul(L.A, L.D, v.x, v.r, v.b); sellMul(L.T.R, null, v.r, vs[l + 1].b); cycle(l + 1); sellMul(L.T.P, null, vs[l + 1].x, v.x, null, true); } smooth(L, v, false); };
    return (r, z) => { const v = vs[0]; for (let i = 0; i < r.length; i++) v.b[sh.pos[i]] = r[i]; cycle(0); for (let i = 0; i < r.length; i++) z[i] = v.x[sh.pos[i]] * H.scale; };
  };

  /* ================================================================ the card */
  let dev = null, info = null, opening = null, losses = 0;
  const no = (why) => (info = { ok: false, why, name: '', vendor: '', maxBinding: 0, maxBuffer: 0 });
  G.ready = async function () { if (G.off) return no('turned off'); if (dev) return info; if (losses > 1) return no('lost too often'); if (!opening) opening = open().catch((e) => no(String(e && e.message))).finally(() => { opening = null; }); return opening; };
  async function open() {
    const gpu = globalThis.navigator && navigator.gpu; if (!gpu) return no('no WebGPU here'); const ad = await gpu.requestAdapter({ powerPreference: 'high-performance' }); if (!ad) return no('no graphics card found');
    const L = ad.limits, a = ad.info || {}, name = [a.description, a.device, a.architecture].find((v) => v) || a.vendor || 'Graphics card', soft = !!(a.isFallbackAdapter || ad.isFallbackAdapter) || /swiftshader|llvmpipe|basic render|software/i.test([a.vendor, a.architecture, a.description, a.device].join(' '));
    const d = await ad.requestDevice({ requiredLimits: { maxBufferSize: L.maxBufferSize, maxStorageBufferBindingSize: L.maxStorageBufferBindingSize } }); dev = { d, pipes: new Map() };
    d.lost.then((e) => { if (dev && dev.d === d) dev = null; if (e.reason !== 'destroyed') { losses++; G.lost = e.message || 'the driver was reset'; if (G.onLost) G.onLost(G.lost); } });
    return (info = { ok: true, name, vendor: a.vendor || '', software: soft, maxBinding: Math.min(L.maxStorageBufferBindingSize, L.maxBufferSize), maxBuffer: L.maxBufferSize });
  }
  G.info = () => info; G.close = () => { if (dev) { const d = dev.d; dev = null; d.destroy(); } };

  /* ---------- shaders ---------- */
  const at3 = (v, i) => `vec3f(${v}[${i}], ${v}[${i} + 1u], ${v}[${i} + 2u])`, W = 64;
  const CODE = {
    /* mode 'set' y = A x, 'res' y = b - A x, 'add' y += A x. near: difference form with row sums S. u = first row, rows */
    mul: (bs, mode, near) => `
@group(0) @binding(0) var<uniform> u: vec4u;
@group(0) @binding(1) var<storage, read> sp: array<u32>;
@group(0) @binding(2) var<storage, read> cols: array<u32>;
@group(0) @binding(3) var<storage, read> vals: array<f32>;
@group(0) @binding(4) var<storage, read> x: array<f32>;
@group(0) @binding(5) var<storage, read_write> y: array<f32>;
${near ? '@group(0) @binding(6) var<storage, read> S: array<f32>;' : ''}
${mode === 'res' ? '@group(0) @binding(7) var<storage, read> b: array<f32>;' : ''}
@compute @workgroup_size(${W}) fn main(@builtin(global_invocation_id) g: vec3u) {
  let i = g.x; if (i >= u.y) { return; } let l = i & 31u; let r = u.x + i; let e = sp[(i >> 5u) + 1u];
${bs === 3 ? `  let o = 3u * r; ${near ? `let xi = ${at3('x', 'o')};` : ''} var a = vec3f();
  for (var p = sp[i >> 5u]; p < e; p += 32u) { let j = 3u * cols[p + l]; let q = p * 9u + l; let d = ${at3('x', 'j')}${near ? ' - xi' : ''};
    a += vec3f(vals[q] * d.x + vals[q + 32u] * d.y + vals[q + 64u] * d.z, vals[q + 96u] * d.x + vals[q + 128u] * d.y + vals[q + 160u] * d.z, vals[q + 192u] * d.x + vals[q + 224u] * d.y + vals[q + 256u] * d.z); }
  ${near ? `let s = 9u * r; a += vec3f(dot(${at3('S', 's')}, xi), dot(${at3('S', '(s + 3u)')}, xi), dot(${at3('S', '(s + 6u)')}, xi));` : ''}
  ${[0, 1, 2].map((k) => `y[o + ${k}u] = ${mode === 'res' ? `b[o + ${k}u] - ` : mode === 'add' ? `y[o + ${k}u] + ` : ''}a.${'xyz'[k]};`).join(' ')}` : `  ${near ? 'let xi = x[r];' : ''} var a = 0.0;
  for (var p = sp[i >> 5u]; p < e; p += 32u) { a += vals[p + l] * (x[cols[p + l]]${near ? ' - xi' : ''}); }
  ${near ? 'a += S[r] * xi;' : ''} y[r] = ${mode === 'res' ? 'b[r] - ' : mode === 'add' ? 'y[r] + ' : ''}a;`}
}`,
    /* d = c1 d + c2 D^-1 r, x += d (or x = d on the first step from zero). u = blocks, blocks in pairs, blocks per row of the inverse, first */
    smooth: (bs) => `
struct U { n: u32, pairs: u32, dc: u32, first: u32, c1: f32, c2: f32 }
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<storage, read> I: array<f32>;
@group(0) @binding(2) var<storage, read> r: array<f32>;
@group(0) @binding(3) var<storage, read_write> d: array<f32>;
@group(0) @binding(4) var<storage, read_write> x: array<f32>;
@compute @workgroup_size(${W}) fn main(@builtin(global_invocation_id) g: vec3u) {
  let i = g.x; if (i >= u.n) { return; }
${bs === 3 ? `  var t = vec3f(); let two = i < u.pairs;
  for (var k = 0u; k < u.dc; k++) { if (k == 1u && !two) { break; } let j = 3u * select(i, (i & ~1u) + k, two); let q = 9u * (i * u.dc + k); let v = ${at3('r', 'j')}; t += vec3f(dot(${at3('I', 'q')}, v), dot(${at3('I', '(q + 3u)')}, v), dot(${at3('I', '(q + 6u)')}, v)); }
  for (var c = 0u; c < 3u; c++) { let o = 3u * i + c; let w = u.c2 * t[c] + select(u.c1 * d[o], 0.0, u.first == 1u); d[o] = w; x[o] = w + select(x[o], 0.0, u.first == 1u); }` : `  let w = u.c2 * I[i] * r[i] + select(u.c1 * d[i], 0.0, u.first == 1u); d[i] = w; x[i] = w + select(x[i], 0.0, u.first == 1u);`}
}`,
    dense: () => `
@group(0) @binding(0) var<uniform> u: vec4u;
@group(0) @binding(1) var<storage, read> M: array<f32>;
@group(0) @binding(2) var<storage, read> b: array<f32>;
@group(0) @binding(3) var<storage, read_write> x: array<f32>;
@compute @workgroup_size(${W}) fn main(@builtin(global_invocation_id) g: vec3u) { let n = u.x; if (g.x >= n) { return; } var s = 0.0; for (var j = 0u; j < n; j++) { s += M[j * n + g.x] * b[j]; } x[g.x] = s; }`,
    /* two dot products at once: every workgroup leaves the sums of its 2048 numbers in part[] */
    dots: () => `
@group(0) @binding(0) var<uniform> u: vec4u;
@group(0) @binding(1) var<storage, read> a: array<f32>;
@group(0) @binding(2) var<storage, read> b: array<f32>;
@group(0) @binding(3) var<storage, read> c: array<f32>;
@group(0) @binding(4) var<storage, read> d: array<f32>;
@group(0) @binding(5) var<storage, read_write> part: array<vec2f>;
var<workgroup> t: array<vec2f, ${W}>;
@compute @workgroup_size(${W}) fn main(@builtin(workgroup_id) w: vec3u, @builtin(local_invocation_index) l: u32) {
  var s = vec2f(); for (var i = w.x * 2048u + l; i < min(u.x, (w.x + 1u) * 2048u); i += ${W}u) { s += vec2f(a[i] * b[i], c[i] * d[i]); } t[l] = s; workgroupBarrier();
  if (l == 0u) { var v = vec2f(); for (var k = 0u; k < ${W}u; k++) { v += t[k]; } part[w.x] = v; }
}`,
    /* adds up part[] and turns it into the step length (stage 0) or the direction weight and one line of history (stage 1). s = step, weight, p.q, iteration, then rr and p.q per iteration */
    scalar: (stage) => `
@group(0) @binding(0) var<uniform> u: vec4u;
@group(0) @binding(1) var<storage, read> part: array<vec2f>;
@group(0) @binding(2) var<storage, read_write> s: array<f32>;
var<workgroup> t: array<vec2f, ${W}>;
@compute @workgroup_size(${W}) fn main(@builtin(local_invocation_index) l: u32) {
  var a = vec2f(); for (var i = l; i < u.x; i += ${W}u) { a += part[i]; } t[l] = a; workgroupBarrier();
  if (l == 0u) { var v = vec2f(); for (var k = 0u; k < ${W}u; k++) { v += t[k]; }
    ${stage === 0 ? 's[2] = v.y; if (v.y > 0.0) { s[0] = v.x / v.y; } else { s[0] = 0.0; }' : 'let i = u32(s[3]); s[4u + 2u * i] = v.x; s[5u + 2u * i] = s[2]; s[3] = f32(i + 1u); if (s[2] > 0.0) { s[1] = -v.y / s[2]; } else { s[1] = 0.0; }'} }
}`,
    /* x += a p, r -= a q */
    step: () => `
@group(0) @binding(0) var<uniform> u: vec4u;
@group(0) @binding(1) var<storage, read> s: array<f32>;
@group(0) @binding(2) var<storage, read> p: array<f32>;
@group(0) @binding(3) var<storage, read> q: array<f32>;
@group(0) @binding(4) var<storage, read_write> x: array<f32>;
@group(0) @binding(5) var<storage, read_write> r: array<f32>;
@compute @workgroup_size(${4 * W}) fn main(@builtin(global_invocation_id) g: vec3u) { let i = g.x; if (i >= u.x) { return; } let a = s[0]; x[i] += a * p[i]; r[i] -= a * q[i]; }`,
    /* p = z + b p, or p = z to start */
    turn: (start) => `
@group(0) @binding(0) var<uniform> u: vec4u;
@group(0) @binding(1) var<storage, read> s: array<f32>;
@group(0) @binding(2) var<storage, read> z: array<f32>;
@group(0) @binding(3) var<storage, read_write> p: array<f32>;
@compute @workgroup_size(${4 * W}) fn main(@builtin(global_invocation_id) g: vec3u) { let i = g.x; if (i >= u.x) { return; } p[i] = z[i]${start ? '; _ = s[0]' : ' + s[1] * p[i]'}; }`
  };
  const plan = (k, kind, a) => ({ label: k, layout: 'auto', compute: { module: dev.d.createShaderModule({ label: k, code: CODE[kind](...a) }), entryPoint: 'main' } });
  function pipe(kind, ...a) { const k = kind + a.join(); let p = dev.pipes.get(k); if (!p) { p = dev.d.createComputePipeline(plan(k, kind, a)); dev.pipes.set(k, p); } return p; }
  /* Compiles every shader ahead of time, side by side, without holding anything up. bs: 3 for stiffness, 1 for heat, both when left out. Call it early (it is cheap to
     call again): the first solve then finds them ready. G.setup starts it by itself and builds the hierarchy meanwhile. Returns the seconds it took, 0 when all were there. */
  G.warm = async function (bs) {
    if (!(await G.ready()).ok) return 0; const D = dev, t = clock(), all = []; if (!D.coming) D.coming = new Map();
    for (const b of bs ? [bs] : [3, 1]) for (const [kind, ...a] of [['mul', b, 'res', true], ['mul', b, 'set', true], ['mul', b, 'set', false], ['mul', b, 'add', false], ['smooth', b], ['dense'], ['dots'], ['scalar', 0], ['scalar', 1], ['step'], ['turn', 1], ['turn', 0]]) {
      const k = kind + a.join(); if (D.pipes.has(k)) continue; let c = D.coming.get(k); if (!c) { c = D.d.createComputePipelineAsync(plan(k, kind, a)).then((p) => { if (!D.pipes.has(k)) D.pipes.set(k, p); }, () => {}).then(() => { D.coming.delete(k); }); D.coming.set(k, c); } all.push(c); // one that fails is tried again by pipe(), which says why
    }
    if (all.length) D.d.queue.submit([]); await Promise.all(all); return all.length ? clock() - t : 0; // the empty submit sends the orders off now rather than when this thread next rests
  };

  /* ================================================================ a matrix on the card */
  class Lost extends Error {}
  const HIST = 64;
  class Session {
    constructor(A, o) { const t = clock(); this.o = o; this.dev = dev; this.d = dev.d; this.warm = G.warm(o.scalar ? 1 : 3); this.shape = o.shape || G.shape(A.P, o); this.lead = clock() - t; this.limit = Math.min(o.limit || G.limit || Infinity, info.maxBinding, 1 << 30); this.A = A; this.all = []; this.bytes = 0; this.stale = false; this.base = 0; this.builds = 0; this.times = { setup: 0, upload: 0, compile: 0 }; }
    /* data on the card */
    buf(size, data, extra) {
      const b = this.d.createBuffer({ size: Math.max(16, Math.ceil(size / 4) * 4), usage: 128 | 8 | (extra || 0) }); this.all.push(b); this.bytes += b.size; if (data) this.put(b, data); return b; // storage + copy target
    }
    put(b, data) { const piece = 1 << 26; for (let o = 0; o < data.byteLength; o += piece) this.d.queue.writeBuffer(b, o, data.buffer, data.byteOffset + o, Math.min(piece, data.byteLength - o)); }
    uni(a) { const b = this.d.createBuffer({ size: 32, usage: 64 | 8 }); this.all.push(b); const t = new Uint32Array(8), f = new Float32Array(t.buffer); a.forEach((v, i) => { if (i < 4) t[i] = v; else f[i] = v; }); this.d.queue.writeBuffer(b, 0, t); return b; }
    job(p, bufs, nx) { const entries = []; bufs.forEach((b, i) => { if (b) entries.push({ binding: i, resource: { buffer: b } }); }); return { p, g: this.d.createBindGroup({ layout: p.getBindGroupLayout(0), entries }), n: nx }; }
    async guard(fn) { // runs fn; throws when the card ran out of memory or refused something
      const d = this.d; d.pushErrorScope('validation'); d.pushErrorScope('out-of-memory'); let bad = null; try { fn(); } catch (e) { bad = e; } const a = await d.popErrorScope(), b = await d.popErrorScope(); if (dev !== this.dev) throw new Lost('the graphics card was lost'); if (a) throw Error('the graphics card is out of memory'); if (bad) throw bad; if (b) throw Error(b.message);
    }
    /* Sets up on the processor and sends every level off as soon as it stands: the card's own process stores one while the next is made. */
    async build(A) {
      const t0 = clock() - this.lead; this.lead = 0; this.free(); this.lv = []; let sent = 0, H = null; const ready = (L, l, U) => { const t = clock(); if (L.nb * this.shape.bs > 1.5 * (this.o.dense || OPT.dense)) this.place(L, l); if (U) this.pass(U, l - 1); this.d.queue.submit([]); sent += clock() - t; };
      try { await this.guard(() => { H = G.hierarchy(A, Object.assign({}, this.o, { shape: this.shape, limit: this.limit, ready })); const t = clock(); H.levels.forEach((L, l) => { if (!this.lv[l]) this.place(L, l); if (L.T && !this.lv[l].P) this.pass(L, l); }); this.vectors(H); this.d.queue.submit([]); sent += clock() - t; }); } catch (e) { this.free(); throw e; }
      this.H = H; this.A = A; this.scale = H.scale; this.stale = false; this.base = 0; this.builds++; const t1 = clock(); await this.warm; const t2 = clock(); await this.guard(() => this.link(H)); await this.d.queue.onSubmittedWorkDone();
      this.times = { setup: t1 - t0 - sent, upload: sent + clock() - t2, compile: t2 - t1 }; this.setup = this.times.setup;
      for (const L of H.levels) { L.size = L.A.blocks; L.A = L.D = L.I = L.S = L.inv = L.T = L.pairs = null; } return this; // the card has it now
    }
    floats(a) { if (a instanceof Float32Array) return a; const N = native(); if (!N) return new Float32Array(a); const f = new Float32Array(a.length); N.mgNarrow(a, f); return f; }
    sell(S) { return S.chunks.map((c) => ({ rows: c.r1 - c.r0, u: this.uni([c.r0, c.r1 - c.r0]), sp: this.buf(c.sp.byteLength, c.sp), cols: this.buf(c.cols.byteLength, c.cols), vals: this.buf(c.vals.length * 4, this.floats(c.vals)) })); }
    muls(M, S, mode, x, y, b) { return M.map((c) => this.job(pipe('mul', this.shape.bs, mode, !!S), [c.u, c.sp, c.cols, c.vals, x, y, S || null, mode === 'res' ? b : null], Math.ceil(c.rows / W))); }
    /* one level's matrix with its row sums and block inverses, or the dense inverse */
    place(L, l) { const bs = this.shape.bs, m = L.nb * bs; this.lv[l] = L.inv ? { m, inv: this.buf(4 * L.inv.length, L.inv), S: null, A: null, I: null, P: null, R: null } : { m, inv: null, P: null, R: null, S: this.buf(4 * bs * m, L.S || rowSums(L)), A: this.sell(L.A), I: this.buf(4 * L.I.length, L.I) }; }
    pass(L, l) { this.lv[l].P = this.sell(L.T.P); this.lv[l].R = this.sell(L.T.R); } // its transfers
    /* the vectors */
    vectors(H) {
      const n = H.levels[0].nb * this.shape.bs, vec = (m, ex) => this.buf(4 * m, null, ex), np = Math.ceil(n / 2048); this.n = n;
      const v = (this.v = { x: vec(n, 4), r: vec(n), z: vec(n), p: vec(n), q: vec(n), s: this.buf(4 * (4 + 2 * HIST), null, 4), part: this.buf(8 * np) }); this.read = this.d.createBuffer({ size: 4 * n, usage: 1 | 8 }); this.hist = this.d.createBuffer({ size: v.s.size, usage: 1 | 8 }); this.all.push(this.read, this.hist);
      H.levels.forEach((L, l) => { const q = this.lv[l], m = q.m; Object.assign(q, { b: l ? vec(m) : v.r, x: l ? vec(m) : v.z, d: L.inv ? null : vec(m), t: L.inv ? null : vec(m) }); });
    }
    /* what to run in which order */
    link(H) {
      const bs = this.shape.bs, { n, v, lv } = this, np = Math.ceil(n / 2048), un = this.uni([n]), up = this.uni([np]);
      const cyc = [], down = (l) => {
        const L = H.levels[l], q = lv[l]; if (L.inv) { cyc.push(this.job(pipe('dense'), [this.uni([q.m]), q.inv, q.b, q.x], Math.ceil(q.m / W))); return; }
        const w = cheby(L, H.opt), ps = pipe('smooth', bs), sm = (k, first) => { const u = this.uni([L.nb, 2 * L.n2, L.dc, first ? 1 : 0, w[k][0], w[k][1]]); if (!l) this.cheb.push([u, k]); return this.job(ps, [u, q.I, first ? q.b : q.t, q.d, q.x], Math.ceil(L.nb / W)); };
        for (let k = 0; k < w.length; k++) { if (k) cyc.push(...this.muls(q.A, q.S, 'res', q.x, q.t, q.b)); cyc.push(sm(k, !k)); }
        if (L.T) { cyc.push(...this.muls(q.A, q.S, 'res', q.x, q.t, q.b), ...this.muls(q.R, null, 'set', q.t, lv[l + 1].b)); down(l + 1); cyc.push(...this.muls(q.P, null, 'add', lv[l + 1].x, q.x)); }
        for (let k = 0; k < w.length; k++) cyc.push(...this.muls(q.A, q.S, 'res', q.x, q.t, q.b), sm(k, false));
      }; this.cheb = []; down(0); this.cycle = cyc;
      const g4 = Math.ceil(n / (4 * W)), dots = (a, b, c, d) => this.job(pipe('dots'), [un, a, b, c, d, v.part], np), sc = (k) => this.job(pipe('scalar', k), [up, v.part, v.s], 1);
      this.begin = [...cyc, this.job(pipe('turn', 1), [un, v.s, v.z, v.p], g4)];
      this.iter = [...this.muls(lv[0].A, lv[0].S, 'set', v.p, v.q), dots(v.p, v.r, v.p, v.q), sc(0), this.job(pipe('step'), [un, v.s, v.p, v.q, v.x, v.r], g4), ...cyc, dots(v.r, v.r, v.z, v.q), sc(1), this.job(pipe('turn', 0), [un, v.s, v.z, v.p], g4)];
    }
    /* new values on the same pattern. The coarser levels are kept while they still do their job: only the finest matrix and its smoother are replaced. */
    async update(A) {
      if (this.dev !== dev) throw new Lost('the graphics card was lost'); if (this.stale || !this.lv) return this.build(A);
      const t0 = clock(), sh = this.shape, by = steps(sh), L = this.spare || { nb: sh.nb, nu: sh.nu, n2: sh.n2, bs: sh.bs, nk: sh.nk, held: sh.held }; this.spare = L; by.fine(A, sh, L, this.limit); by.jacobi(L); L.top = 1.08 * by.top(L, 6); const q = this.lv[0], w = cheby(L, this.H.opt), t1 = clock(); this.A = A; this.scale = L.scale; // the arrays are kept for the next time
      await this.guard(() => { L.A.chunks.forEach((c, i) => this.put(q.A[i].vals, c.vals)); this.put(q.S, L.S || rowSums(L)); this.put(q.I, L.I); for (const [u, k] of this.cheb) this.d.queue.writeBuffer(u, 16, Float32Array.from(w[k])); }); await this.d.queue.onSubmittedWorkDone(); this.times = { setup: t1 - t0, upload: clock() - t1, compile: 0 }; return this;
    }
    send(enc, jobs, times) { const c = enc.beginComputePass(); for (let t = 0; t < times; t++) for (const j of jobs) { c.setPipeline(j.p); c.setBindGroup(0, j.g); c.dispatchWorkgroups(j.n); } c.end(); }
    async fetch(from, to) { const e = this.d.createCommandEncoder(); e.copyBufferToBuffer(from, 0, to, 0, to.size); this.d.queue.submit([e.finish()]); return this.map(to); }
    async map(b) { try { await b.mapAsync(1); } catch (e) { throw new Lost('the graphics card was lost'); } const a = new Float32Array(b.getMappedRange().slice(0)); b.unmap(); return a; }

    /* the relative residual that rounding alone leaves in 64 bits: |A| |x| eps over |b|, with some room */
    floor(x, b, w) { const { ptr, idx } = this.A.P, a = this.A.a, n = x.length; w.fill(0); for (let j = 0; j < n; j++) for (let p = ptr[j]; p < ptr[j + 1]; p++) { const i = idx[p], v = Math.abs(a[p]); w[i] += v * Math.abs(x[j]); if (i !== j) w[j] += v * Math.abs(x[i]); } let s = 0, t = 0; for (let i = 0; i < n; i++) { s += w[i] * w[i]; t += b[i] * b[i]; } return 5e-16 * Math.sqrt(s / t); }
    /* A x = b to o.tol in 64 bits */
    async solve(b, o) {
      o = o || {}; const t0 = clock(), { pos } = this.shape, A = this.A, n = b.length, tol = o.tol || 1e-8, most = o.maxIter || 2000, x = o.x0 ? Float64Array.from(o.x0) : new Float64Array(n), N = native(); if (!(b instanceof Float64Array)) b = Float64Array.from(b);
      const dot = N ? N.dot : (a, b) => { let s = 0; for (let i = 0; i < n; i++) s += a[i] * b[i]; return s; }, bn = Math.sqrt(dot(b, b)), out = { x, iters: 0, res: 0, ok: true, why: '', updates: 0, rounds: [], bytes: this.bytes, levels: this.H.levels.length };
      if (this.dev !== dev) throw new Lost('the graphics card was lost'); if (!bn) { x.fill(0); return out; }
      const r = new Float64Array(n), q = new Float64Array(n), p = new Float64Array(n), z = new Float64Array(n), f = new Float32Array(this.n);
      /* the processor's share of a round, on all cores when the engine is there. less: r = b - q; load: the residual to the card; take: its correction back; aim: p = z + be p; move: along p. */
      const { less, load1, take, aim, move } = N ? { less: () => N.mgLess(b, q, r), load1: (g) => N.mgLoad(r, pos, g, f), take: (d, s) => N.mgTake(d, pos, s, z, q), aim: (be) => N.mgAim(z, be, p, r), move: (a) => N.mgMove(a, p, q, x, r) } : {
        less() { let s = 0; for (let i = 0; i < n; i++) { const v = (r[i] = b[i] - q[i]); s += v * v; } return s; }, load1(g) { for (let i = 0; i < n; i++) f[pos[i]] = r[i] / g; },
        take(d, s) { let t = 0; for (let i = 0; i < n; i++) { z[i] = s * d[pos[i]]; t += z[i] * q[i]; } return t; }, aim(be) { let a = 0; for (let i = 0; i < n; i++) { p[i] = z[i] + be * p[i]; a += p[i] * r[i]; } return a; }, move(a) { let s = 0; for (let i = 0; i < n; i++) { x[i] += a * p[i]; const v = (r[i] -= a * q[i]); s += v * v; } return s; }
      }, residual = () => { TR.la.mul(A, x, q); return Math.sqrt(less()) / bn; };
      let res = o.x0 ? residual() : (r.set(b), 1); if (o.x0 && res > 1) { x.fill(0); r.set(b); res = 1; } // a guess worse than none
      const from = res, g = res * bn, { v } = this, load = () => { load1(g); this.put(v.r, f); const e = this.d.createCommandEncoder(); e.clearBuffer(v.x); this.d.queue.submit([e.finish()]); };
      let fresh = true, drop = 1e-3, sec = 0, rate = this.base ? Math.min(2, 2.3 / this.base) : 1.2, /* how much of the logarithm of the residual one iteration takes off: too high only costs a look, too low costs iterations */ slips = 0, deads = 0, its = 0, best = res, last = 0; out.res = res; load();
      while (res > tol) {
        const goal = Math.max(0.6 * tol, drop * res); let now = res, dead = false, seen = [];
        while (now > goal && its < most) {
          const want = Math.ceil(Math.log(now / goal) / rate), per = sec || (dev.pace || 0) * this.bytes, cap = per ? Math.max(1, Math.floor(0.15 / per)) : 2, k = Math.max(1, Math.min(want, cap, HIST, most - its, this.base ? HIST : Math.max(6, its))), t = clock(); // short bursts: a driver kills work that runs for seconds. How fast this card is comes from the last burst, of an earlier model if need be. The first few iterations are slow ones, so until a solve has been through once no burst is longer than all before it
          this.d.queue.writeBuffer(v.s, 12, new Float32Array(1)); const e = this.d.createCommandEncoder(); if (fresh) this.send(e, this.begin, 1); fresh = false; this.send(e, this.iter, k); e.copyBufferToBuffer(v.s, 0, this.hist, 0, this.hist.size); this.d.queue.submit([e.finish()]);
          const h = await this.map(this.hist); if (this.dev !== dev) throw new Lost('the graphics card was lost'); sec = (clock() - t) / k; dev.pace = sec / this.bytes; const n0 = now;
          for (let i = 0; i < k; i++) { const rr = h[4 + 2 * i], pq = h[5 + 2 * i]; if (!(pq > 0) || !(rr >= 0) || rr > 1e30) { dead = true; break; } its++; now = (Math.sqrt(rr) * g) / bn; seen.push(now); if (o.onIter && o.onIter(its, now) === false) { out.why = 'stopped'; break; } }
          rate = Math.max(0.02, Math.min(2, Math.log(n0 / now) / k || 0.02)); if (dead || out.why) break; if (o.tick) await o.tick(); if (o.signal && o.signal.aborted) { out.why = 'stopped'; break; }
          if (seen.length > 40 && now > 0.9 * Math.min(...seen.slice(0, -20))) break; // 32 bits can't take it further from here
        }
        /* The processor takes the card's correction as one direction of its own flexible conjugate gradients in 64 bits. On a well-shaped part the step is 1 and this is
           plain iterative refinement. On a slender one the rounded matrix bends a little differently from the real one, and the step length and weight make up for it. */
        const d = await this.fetch(v.x, this.read); const zq = take(d, g * this.scale); let a = aim(last ? -zq / last : 0); TR.la.mul(A, p, q); const pq = dot(p, q);
        if (!(pq > 0) || !isFinite(a)) { out.why = 'not positive definite'; break; } last = pq; a /= pq; res = Math.sqrt(move(a)) / bn; out.updates++; if (res <= tol) { res = residual(); last = 0; if (res > tol) { const f = this.floor(x, b, q); if (res <= f) out.floor = f; } }
        out.rounds.push([its, now, res]); // iterations so far, what the card thought was left, what is
        if (res < 0.7 * best) slips = 0; else slips++; best = Math.min(best, res); if (res <= tol || out.floor || out.why || its >= most) break; if (slips > 7) { out.why = 'stalled'; break; }
        if (dead) { fresh = true; if (++deads > 2) { out.why = 'not positive definite'; break; } } drop = Math.max(1e-5, Math.min(0.03, res > 3 * now ? drop * 10 : drop * 0.3)); load();
      }
      if (res > tol && !out.floor) { const f = this.floor(x, b, q); if (res <= f) { out.floor = f; out.why = ''; } } // as good as 64-bit numbers allow
      out.res = res; out.ok = res <= tol || !!out.floor; out.iters = its; if (!out.ok && !out.why) out.why = 'too many iterations'; out.iterate = out.time = clock() - t0; Object.assign(out, this.times); // where the time went: setup, upload, compile, iterate
      const pace = its / Math.max(1, Math.log10(from / Math.max(res, 1e-16))); if (out.ok) { if (!this.base) this.base = pace; else if (pace > 1.6 * this.base + 0.5) this.stale = true; } else if (this.base) this.stale = true; return out; // iterations per digit: when they creep up, the next update sets up afresh
    }
    free() { for (const b of this.all) b.destroy(); this.all = []; this.bytes = 0; this.lv = this.spare = null; }
  }
  /* sum of every row of blocks, diagonal included */
  function rowSums(L) { const { A, D, nb, bs } = L, bb = bs * bs, S = Float64Array.from(D); for (const c of A.chunks) for (let r = c.r0; r < c.r1; r++) { const l = r & 31, d = bb * r; for (let k = 0, p = c.sp[(r >> 5) - c.s0]; k < A.len[r]; k++, p += LANES) for (let m = 0; m < bb; m++) S[d + m] += c.vals[p * bb + l + LANES * m]; } return Float32Array.from(S); }

  /* ================================================================ for the solvers that pick a method */
  /* which node and direction every equation of a TR.fe system belongs to */
  G.map = function (sys) {
    if (sys._gpuMap && sys._gpuMap.version === sys.version) return sys._gpuMap; const n = sys.n, nodes = new Int32Array(n), dirs = new Uint8Array(n), { eqOf, dofNode, off } = sys; let turns = 0;
    for (let d = 0; d < eqOf.length; d++) { const e = eqOf[d]; if (e < 0) continue; const i = dofNode[d]; nodes[e] = i; if ((dirs[e] = Math.min(5, d - off[i])) > 2) turns++; } return (sys._gpuMap = { version: sys.version, nodes, dirs, coords: sys.X, turning: turns / Math.max(1, n) });
  };
  /* memory on the card, from the size of the pattern (fitted to measured set-ups, good to about 15%) */
  G.estimate = (P, o) => (o && o.scalar ? 1.1 * (2 * P.nnz - P.n) * 8 + 180 * P.n : 1.55 * ((2 * P.nnz - P.n) / 9) * 41 + 640 * P.n);
  /* should this matrix go to the card? o.want is the solver setting. 'gpu' is always obeyed. 'auto' goes by what earlier solves took on this computer (js/pace.js), on real hardware
     only, never below G.minEq equations, and not for models made mostly of shells or beams, which a direct solver handles better. The answer and the reason stay in o.choice,
     and the same o gets the same answer, so a run of many solves doesn't change engines half way. */
  G.wants = async function (P, o) {
    o = o || {}; const w = o.want || 'auto', T = TR.pace; if (G.off || (w !== 'gpu' && w !== 'auto') || P.n < 300) return false; if (w === 'gpu') return (await G.ready()).ok;
    if (!T) return P.n >= G.minEq * (TR.la.backend === 'native' ? 3 : 1) && !(o.turning > 0.3) && (await G.ready()).ok && !info.software;
    if (!o.choice) { const ask = P.n >= G.minEq && !(o.turning > 0.3) && (TR.la.backend !== 'native' || P.n >= 3 * G.minEq || T.now.runs.some((r) => r.e === 'card')); o.choice = T.choose({ n: P.n, nz: P.nnz, turning: o.turning, heat: o.heat, least: G.minEq, card: ask ? await G.ready() : null }); } // opening the card takes a moment too
    return o.choice.card && (await G.ready()).ok;
  };
  /* The card as a stand-in for a factorisation, with the processor behind it. Every solver keeps one:
       if (await C.take(A, map)) x = await C.solve(b, o)          both answer false or null when the processor has to do it; C.why then says why in plain words */
  let holder = null; // one model on the card at a time: a run that was stopped half way may not have cleaned up
  G.Card = class {
    constructor(want, say) { this.want = want || 'auto'; this.say = say || (() => {}); this.S = null; this.P = null; this.on = false; this.gone = false; this.iters = 0; this.odd = 0; }
    get used() { return this.iters > 0 && !this.gone; } // for the report
    async take(A, map) {
      this.on = false; if (this.gone) return false;
      if (!this.q || this.q.P !== A.P) this.q = { P: A.P, want: this.want, turning: map && map.turning, heat: !!(map && map.scalar) };
      if (!(await G.wants(A.P, this.q))) { if (this.want === 'gpu' && A.P.n >= 300) { this.gone = true; const i = G.info(); this.say(`The graphics card can’t be used here (${(i && i.why) || 'turned off'}), so the processor did the work.`); } return false; }
      try { if (this.S && this.P === A.P) await this.S.update(A); else { this.free(); if (holder) holder.free(); holder = this; const t = clock(); this.S = await G.setup(A, map); this.P = A.P; this.prep = clock() - t; } this.A = A; return (this.on = true); } catch (e) { return this.drop(e); }
    }
    async solve(b, o) {
      if (!this.on) return null; let R; try { R = await this.S.solve(b, o); if (!R.ok && this.S.stale && !/positive|stopped/.test(R.why)) { await this.S.build(this.S.A); const Q = await this.S.solve(b, Object.assign({}, o, { x0: R.res < 1 ? R.x : undefined })); Q.iters += R.iters; R = Q; } } catch (e) { if (e.cancelled) { this.free(); throw e; } this.drop(e); return null; }
      if (TR.pace) TR.pace.card(this.A, R, { prep: this.prep, tol: o && o.tol, x0: o && o.x0, heat: this.q && this.q.heat }); this.prep = null; // for the next choice
      this.iters += R.iters; if (R.ok || R.res < 1e-6) { this.odd = 0; return R.x; } this.on = false;
      if (/positive/.test(R.why)) { if (++this.odd > 2) this.gone = true; return null; } // an unstable tangent, which is no fault of the card: the direct solver takes this one
      this.gone = true; this.say(`The graphics card stopped at a relative error of ${R.res.toExponential(1)}, so the processor took over.`); return null;
    }
    drop(e) { this.on = false; this.gone = true; this.free(); this.say(e instanceof Lost || !dev ? 'The graphics card stopped responding, so the processor took over.' : `The graphics card couldn’t take this model (${e.message}), so the processor did the work.`); return false; }
    free() { if (this.S) this.S.free(); this.S = null; this.P = null; this.A = null; this.on = false; if (holder === this) holder = null; }
  };

  G.setup = async function (A, o) { const i = await G.ready(); if (!i.ok) throw Error(i.why); const S = new Session(A, o || {}); try { return await S.build(A); } catch (e) { S.free(); throw e; } };
  G.pcg = async function (A, b, o) { const t = clock(), S = await G.setup(A, o); try { const r = await S.solve(b, o); r.time = clock() - t; return r; } finally { S.free(); } };
})();
