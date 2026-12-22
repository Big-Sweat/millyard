/* Cribwork graphics-card solver: conjugate gradients on WebGPU with a multigrid preconditioner.

   await TR.gpu.ready() -> {ok, name, vendor, software, maxBinding, maxBuffer}     ok:false, quietly, when there is no usable card
   await TR.gpu.pcg(A, b, {tol, maxIter, x0, nodes, dirs, coords, scalar, onIter, signal, tick}) -> {x, iters, res, ok, why, updates, levels, bytes, time}
   S = await TR.gpu.setup(A, {nodes, dirs, coords, scalar})    keeps everything on the card for more right-hand sides or new values:
     S.solve(b, o) , S.update(A2) (same pattern) , S.free()
   TR.gpu.shape(A.P, o) and TR.gpu.hierarchy(A, o) are the processor half on their own; TR.gpu.precond(H) runs the same cycle in plain JavaScript.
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
  const OPT = (G.opt = { theta: 0.08, degree: 2, ratio: 12, dense: 700, omega: 4 / 3, maxLevels: 10 });
  G.off = false; G.minEq = 150000;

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
    const ob = new Int32Array(n), comp = new Uint8Array(n), bf = [], unitB = [], rot = [], unitNode = [];
    if (bs === 1) { for (let i = 0; i < n; i++) ob[i] = i; } else for (let j = 0, node = -1, d0 = -1; j < n; j++) { const nd = nodes[j], d = dirs[j]; if (nd !== node || ((d / 3) | 0) !== ((d0 / 3) | 0) || d <= d0) { const paired = nd === node && d0 < 3 && d > 2 && bf.length - unitB[unitB.length - 1] === 1; if (!paired) { unitB.push(bf.length); unitNode.push(nd); } bf.push(j); rot.push(d > 2 ? 1 : 0); } node = nd; d0 = d; ob[j] = bf.length - 1; comp[j] = d % 3; }
    const nb = bs === 1 ? n : bf.length, nu = bs === 1 ? n : unitB.length, first = bs === 1 ? null : Int32Array.from(bf); if (bs === 3) unitB.push(nb);
    const fst = (b) => (bs === 1 ? b : b < nb ? first[b] : n), ub = (u) => (bs === 1 ? u : unitB[u]);
    const len = new Int32Array(nb), mark = new Int32Array(nb).fill(-1); let wide = 0;
    for (let b = 0; b < nb; b++) { let w = 0; mark[b] = b; for (let p = ptr[fst(b)], e = ptr[fst(b + 1)]; p < e; p++) { const I = ob[idx[p]]; if (mark[I] !== b) { mark[I] = b; w++; len[I]++; } } len[b] += w; if (w > wide) wide = w; }
    /* order of units */
    const key = new Float64Array(nu), nodeOf = (u) => (bs === 1 ? (nodes ? nodes[u] : u) : unitNode[u]), M = 4194304;
    if (o.coords) {
      const X = o.coords, lo = [1e99, 1e99, 1e99], hi = [-1e99, -1e99, -1e99]; for (let u = 0; u < nu; u++) for (let k = 0; k < 3; k++) { const v = X[3 * nodeOf(u) + k]; if (v < lo[k]) lo[k] = v; if (v > hi[k]) hi[k] = v; }
      const h = 1023.99 / Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2], 1e-300), spread = (v) => { v = (v | (v << 16)) & 0x030000ff; v = (v | (v << 8)) & 0x0300f00f; v = (v | (v << 4)) & 0x030c30c3; return (v | (v << 2)) & 0x09249249; };
      for (let u = 0; u < nu; u++) { const q = 3 * nodeOf(u); key[u] = ((spread((X[q] - lo[0]) * h | 0) | (spread((X[q + 1] - lo[1]) * h | 0) << 1) | (spread((X[q + 2] - lo[2]) * h | 0) << 2)) >>> 0) * M + u; }
    } else for (let u = 0; u < nu; u++) key[u] = u;
    key.sort(); let ord = new Int32Array(nu), n2 = 0, k = 0; const two = (u) => ub(u + 1) - ub(u) > 1;
    for (let t = 0; t < 2; t++) { for (let i = 0; i < nu; i++) { const u = key[i] % M; if (bs === 3 && two(u) ? t === 0 : t === 1) ord[k++] = u; } if (!t) n2 = k; }
    for (let i = 0; i < nu; i++) key[i] = ((i < n2 ? 0 : 1) + 2 * (i >> 10)) * 4398046511104 * 2 + (2097151 - Math.min(2097151, len[ub(ord[i])])) * M + i;
    if (nu < M) { key.sort(); ord = Int32Array.from(key, (v) => ord[v % M]); }
    if (n2) { const a = [], c = []; for (const u of ord) (two(u) ? a : c).push(u); ord = Int32Array.from(a.concat(c)); }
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

  /* inverse of a small symmetric positive matrix in place; false when it isn't positive */
  function invert(M, n, W) {
    for (let i = 0; i < n; i++) { let d = M[i * n + i]; const d0 = d; for (let k = 0; k < i; k++) d -= W[i * n + k] ** 2; if (!(d > 1e-13 * Math.abs(d0)) || !(d > 0)) return false; const g = Math.sqrt(d); W[i * n + i] = g; for (let r = i + 1; r < n; r++) { let v = M[r * n + i]; for (let k = 0; k < i; k++) v -= W[r * n + k] * W[i * n + k]; W[r * n + i] = v / g; } }
    for (let j = 0; j < n; j++) { W[j * n + j] = 1 / W[j * n + j]; for (let i = j + 1; i < n; i++) { let v = 0; for (let k = j; k < i; k++) v -= W[i * n + k] * W[k * n + j]; W[i * n + j] = v / W[i * n + i]; } } // L^-1, column by column; the diagonal below is still L's
    for (let i = 0; i < n; i++) for (let j = 0; j <= i; j++) { let v = 0; for (let k = i; k < n; k++) v += W[k * n + i] * W[k * n + j]; M[i * n + j] = M[j * n + i] = v; }
    return true;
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
    let cap = 1024, si = new Int32Array(cap), sw = new Float32Array(cap), k = 0; const seen = new Int32Array(nu).fill(-1);
    for (let u = 0; u < nu; u++) {
      const b0 = firstOf(L, u), b1 = u < L.n2 ? b0 + 2 : b0 + 1;
      for (let r = b0; r < b1; r++) { const c = A.chunks[A.chunkOf[r >> 5]], l = r & 31, V = c.vals; if (k + A.len[r] > cap) { cap = 2 * cap + A.len[r]; const a = new Int32Array(cap), b = new Float32Array(cap); a.set(si); b.set(sw); si = a; sw = b; }
        for (let q = 0, p = c.sp[(r >> 5) - c.s0]; q < A.len[r]; q++, p += LANES) { const j = c.cols[p + l], v = unitOf(L, j); if (v === u) continue; let w = 0; for (let m = 0; m < bb; m++) { const x = V[p * bb + l + LANES * m]; w += x * x * g[bs * r + ((m / bs) | 0)] * g[bs * j + (m % bs)]; } if (w <= t2) continue; if (seen[v] >= sp[u]) { if (w > sw[seen[v]]) sw[seen[v]] = w; } else { seen[v] = k; si[k] = v; sw[k++] = w; } } }
      sp[u + 1] = k;
    }
    return { sp, si, sw };
  }
  function aggregate(nu, { sp, si, sw }) {
    const g = new Int32Array(nu).fill(-1); let na = 0;
    for (let u = 0; u < nu; u++) { if (g[u] >= 0) continue; let free = true; for (let k = sp[u]; k < sp[u + 1]; k++) if (g[si[k]] >= 0) { free = false; break; } if (!free || sp[u] === sp[u + 1]) continue; g[u] = na; for (let k = sp[u]; k < sp[u + 1]; k++) g[si[k]] = na; na++; }
    const h = g.slice(); for (let u = 0; u < nu; u++) if (h[u] < 0) { let b = -1, w = 0; for (let k = sp[u]; k < sp[u + 1]; k++) if (h[si[k]] >= 0 && sw[k] > w) { w = sw[k]; b = h[si[k]]; } if (b >= 0) g[u] = b; }
    for (let u = 0; u < nu; u++) { if (g[u] >= 0) continue; g[u] = na; for (let k = sp[u]; k < sp[u + 1]; k++) if (g[si[k]] < 0) g[si[k]] = na; na++; }
    return { g, na };
  }
  /* splits the near-null space B over the aggregates and makes it orthonormal there: Q is the unsmoothed transfer, R the near-null space one level up */
  function tentative(L, g, na) {
    const { nu, bs, nk, B } = L, ms = new Int32Array(na + 1), ls = new Int32Array(nu); for (let u = 0; u < nu; u++) ms[g[u] + 1]++; for (let a = 0; a < na; a++) ms[a + 1] += ms[a]; const fill = ms.slice(); for (let u = 0; u < nu; u++) ls[fill[g[u]]++] = u;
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
      const b0 = firstOf(L, u), nr = u < L.n2 ? 2 : 1; list.length = 0; const slot = (a) => { let s = seen[a]; if (s < 0) { s = seen[a] = list.length; list.push(a); if (2 * list.length * e > T.length) { const t = new Float64Array(2 * T.length); t.set(T); T = t; } T.fill(0, 2 * s * e, 2 * (s + 1) * e); } return s; }; slot(g[u]);
      for (let q = 0; q < nr; q++) {
        const r = b0 + q, c = A.chunks[A.chunkOf[r >> 5]], l = r & 31, S = c.vals;
        if (bs === 1) { T[2 * seen[g[u]]] += D[r] * Q[r]; for (let i = 0, p = c.sp[(r >> 5) - c.s0]; i < A.len[r]; i++, p += LANES) { const j = c.cols[p + l], s = slot(g[j]); T[2 * s] += S[p + l] * Q[j]; } continue; }
        { let t = (2 * seen[g[u]] + q) * e, d = 9 * r, o = 3 * r * nk; for (let m = 0; m < nk; m++) { const x = Q[o + m], y = Q[o + nk + m], z = Q[o + 2 * nk + m]; T[t + m] += D[d] * x + D[d + 1] * y + D[d + 2] * z; T[t + nk + m] += D[d + 3] * x + D[d + 4] * y + D[d + 5] * z; T[t + 2 * nk + m] += D[d + 6] * x + D[d + 7] * y + D[d + 8] * z; } }
        for (let i = 0, p = c.sp[(r >> 5) - c.s0]; i < A.len[r]; i++, p += LANES) {
          const j = c.cols[p + l], v = p * 9 + l, t = (2 * slot(g[unitOf(L, j)]) + q) * e, o = 3 * j * nk, a0 = S[v], a1 = S[v + 32], a2 = S[v + 64], b0 = S[v + 96], b1 = S[v + 128], b2 = S[v + 160], c0 = S[v + 192], c1 = S[v + 224], c2 = S[v + 256];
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
        for (let q = pp[j], q1 = pp[j + 1]; q < q1; q++) { const t = slot(J[q]) * e, o = q * e; for (let m = 0; m < nk; m++) { const x = V[o + m], y = V[o + nk + m], z = V[o + 2 * nk + m]; T[t + m] += a0 * x + a1 * y + a2 * z; T[t + nk + m] += b0 * x + b1 * y + b2 * z; T[t + 2 * nk + m] += c0 * x + c1 * y + c2 * z; } }
      }
      for (let q = pp[r]; q < pp[r + 1]; q++) { const a = J[q], o = q * e; for (let s = 0; s < list.length; s++) { const b = list[s]; if (b < a) continue; const h = find(a, b) * kk, t = s * e;
        if (bs === 1) { hv[h] += V[q] * T[t]; continue; }
        for (let i = 0; i < nk; i++) { const x = V[o + i], y = V[o + nk + i], z = V[o + 2 * nk + i], w = h + i * nk; for (let m = 0; m < nk; m++) hv[w + m] += x * T[t + m] + y * T[t + nk + m] + z * T[t + 2 * nk + m]; } } }
      for (let s = 0; s < list.length; s++) seen[list[s]] = -1;
    }
    /* into blocks: nk = 6 makes two block rows per aggregate */
    const cb = nk / bs, cn = na * cb, len = new Int32Array(cn), bb = bs * bs; for (let s = 0; s < nnz; s++) for (let q = 0; q < cb; q++) { len[hi[s] * cb + q] += hi[s] === hj[s] ? cb - 1 : cb; if (hi[s] !== hj[s]) len[hj[s] * cb + q] += cb; }
    const C = { nb: cn, nu: na, n2: cb === 2 ? na : 0, bs, nk, B: R, A: new Sell(cn, bs, len, limit, Float64Array), D: new Float64Array(cn * bb), scale: 1 }, cnt = new Int32Array(cn);
    const put = (r, c, h, i0, j0, flip) => { const ch = C.A.chunks[C.A.chunkOf[r >> 5]], p = ch.sp[(r >> 5) - ch.s0] + LANES * cnt[r]++, l = r & 31; ch.cols[p + l] = c; for (let i = 0; i < bs; i++) for (let j = 0; j < bs; j++) ch.vals[p * bb + l + LANES * (bs * i + j)] = flip ? hv[h + (j0 + j) * nk + i0 + i] : hv[h + (i0 + i) * nk + j0 + j]; };
    for (let s = 0; s < nnz; s++) { const a = hi[s], b = hj[s], h = s * kk; for (let x = 0; x < cb; x++) for (let y = 0; y < cb; y++) if (a === b && x === y) for (let i = 0; i < bs; i++) for (let j = 0; j < bs; j++) C.D[(a * cb + x) * bb + bs * i + j] = 0.5 * (hv[h + (bs * x + i) * nk + bs * x + j] + hv[h + (bs * x + j) * nk + bs * x + i]); else { put(a * cb + x, b * cb + y, h, bs * x, bs * y, false); if (a !== b) put(b * cb + y, a * cb + x, h, bs * y, bs * x, true); } }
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

  /* ================================================================ the whole hierarchy */
  G.hierarchy = function (A, o) {
    o = Object.assign({}, OPT, o); const t0 = clock(), sh = o.shape || G.shape(A.P, o), { nb, nu, n2, bs, nk } = sh, limit = o.limit, levels = []; let L = { nb, nu, n2, bs, nk, held: sh.held }; fine(A, sh, L, limit); blockJacobi(L);
    /* rigid moves and turns about the middle, in units of the model's size */
    const B = (L.B = new Float64Array(nb * bs * nk)); if (nk === 1) B.fill(1); else { const X = sh.coords, c = [0, 0, 0]; let s = 1; if (X) { for (let u = 0; u < nu; u++) for (let k = 0; k < 3; k++) c[k] += X[3 * sh.node[u] + k] / nu; s = 0; for (let u = 0; u < nu; u++) for (let k = 0; k < 3; k++) s = Math.max(s, Math.abs(X[3 * sh.node[u] + k] - c[k])); s = 1 / (s || 1); }
      for (let r = 0; r < nb; r++) { const q = 3 * sh.node[unitOf(L, r)], b = 3 * r * nk; if (sh.kind[r]) { if (nk === 6) for (let i = 0; i < 3; i++) B[b + i * 6 + 3 + i] = s; continue; } for (let i = 0; i < 3; i++) B[b + i * nk + i] = 1; if (nk === 6) { const x = (X[q] - c[0]) * s, y = (X[q + 1] - c[1]) * s, z = (X[q + 2] - c[2]) * s; B[b + 4] = z; B[b + 5] = -y; B[b + 9] = -z; B[b + 11] = x; B[b + 15] = y; B[b + 16] = -x; } } }
    for (let i = 0; i < nb * bs; i++) if (sh.held[i]) for (let k = 0; k < nk; k++) B[i * nk + k] = 0;
    levels.push(L); let theta = o.theta;
    while (levels.length < o.maxLevels) {
      L.top = 1.08 * topEig(L, levels.length > 1 ? 12 : 8); if (L.nb * bs <= o.dense) break;
      let ag = null; for (let t = 0; t < 3; t++) { ag = aggregate(L.nu, strong(L, theta)); if (ag.na < 0.5 * L.nu) break; theta *= 0.3; } if (ag.na > 0.8 * L.nu) break; // it no longer shrinks
      const { Q, R } = tentative(L, ag.g, ag.na), P = smoothP(L, ag.g, ag.na, Q, o.omega); L.B = null; const C = galerkin(L, ag.na, P, R, limit); blockJacobi(C); L.T = transfers(L, C, P, limit); levels.push(C); L = C; theta *= 0.5;
    }
    L.B = null; if (L.nb * bs <= 3 * o.dense) L.inv = denseInverse(L); // else the last level is only smoothed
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
})();
