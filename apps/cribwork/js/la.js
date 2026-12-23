/* Cribwork linear algebra. Everything a solver needs: sparse symmetric matrices, direct factorisation, iterative
   solvers, eigenvalues, small dense helpers. Works in the page, a worker and Node. See the notes above each function.
   TR.la.backend says what does the heavy work: 'native' (all cores, the desktop app's engine in TR.native), 'wasm' (one core) or 'js'. */
(function () {
  'use strict';
  const TR = (globalThis.TR = globalThis.TR || {});
  const la = (TR.la = { backend: 'js' });
  const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
  const fail = (t, h) => (TR.fail ? TR.fail(t, h) : (() => { throw Error(t); })());

  /* ================= sparse pattern and matrix =================
     P = TR.la.pattern(n, [{ne, m, eq:Int32Array(ne*m)}])
     Column j holds the rows i >= j in rising order, the diagonal first: idx[ptr[j]] === j.
     (Read the other way round it is the upper triangle by rows.) Every equation has a diagonal, even if no element uses it. */
  la.pattern = function (n, blocks) {
    blocks = (blocks || []).map((b) => ({ ne: b.ne, m: b.m, eq: b.eq }));
    if (nat && nat.layout && n > 3000 && blocks.every((b) => b.eq instanceof Int32Array)) { const r = nat.layout(n, blocks); if (r) return new Pattern(n, r.ptr, r.idx, blocks); } // the same on all cores
    let ng = 0;
    const off = [];
    for (const b of blocks) { off.push(ng); ng += b.ne; }
    const blk = new Int32Array(ng), start = new Int32Array(n + 1);
    blocks.forEach((b, k) => {
      blk.fill(k, off[k], off[k] + b.ne);
      const eq = b.eq, L = b.ne * b.m;
      for (let q = 0; q < L; q++) if (eq[q] >= 0) { if (eq[q] >= n) throw Error('la.pattern: equation ' + eq[q] + ' is out of range (n = ' + n + ')'); start[eq[q] + 1]++; }
    });
    for (let i = 0; i < n; i++) start[i + 1] += start[i];
    // equation -> elements that use it
    const inc = new Int32Array(start[n]), nx = start.slice(0, n);
    blocks.forEach((b, k) => { const { eq, m, ne } = b; for (let e = 0, q = 0; e < ne; e++) for (let i = 0; i < m; i++, q++) if (eq[q] >= 0) inc[nx[eq[q]]++] = off[k] + e; });
    // equations next to each other with the same elements (the dofs of a node) share one neighbour list
    const mark = new Int32Array(n).fill(-1), cnt = new Int32Array(n + 1), lead = [], leadPtr = [0];
    let buf = new Int32Array(Math.max(1024, 32 * n)), nb = 0;
    for (let j = 0; j < n;) {
      let k = j + 1;
      const a = start[j], len = start[j + 1] - a;
      for (; k < n && start[k + 1] - start[k] === len && len > 0; k++) { let same = true; for (let q = 0, c = start[k]; q < len; q++) if (inc[a + q] !== inc[c + q]) { same = false; break; } if (!same) break; }
      const last = k - 1, s0 = nb;
      let need = 1;
      for (let q = a; q < a + len; q++) need += blocks[blk[inc[q]]].m;
      if (nb + need > buf.length) { const g = new Int32Array(Math.max(nb + need, Math.ceil(buf.length * 1.6))); g.set(buf); buf = g; }
      for (let q = a; q < a + len; q++) {
        const g = inc[q], b = blocks[blk[g]], m = b.m, eq = b.eq;
        for (let i = 0, p = (g - off[blk[g]]) * m; i < m; i++, p++) { const r = eq[p]; if (r >= 0 && r <= last && mark[r] !== j) { mark[r] = j; buf[nb++] = r; } }
      }
      if (len === 0) buf[nb++] = j;
      for (let c = j; c <= last; c++) for (let q = s0; q < nb; q++) if (buf[q] <= c) cnt[buf[q] + 1]++;
      lead.push(j); leadPtr.push(nb);
      j = k;
    }
    let tot = 0;
    for (let i = 0; i < n; i++) { tot += cnt[i + 1]; cnt[i + 1] = tot; }
    if (tot > 2147483647) fail('This model is too large to solve in a browser tab.', 'Use a coarser mesh.');
    const ptr = cnt, idx = new Int32Array(tot), at = ptr.slice(0, n);
    lead.push(n);
    for (let g = 0; g + 1 < lead.length; g++) for (let c = lead[g]; c < lead[g + 1]; c++) for (let q = leadPtr[g]; q < leadPtr[g + 1]; q++) { const r = buf[q]; if (r <= c) idx[at[r]++] = c; }
    return new Pattern(n, ptr, idx, blocks);
  };
  /* from ready-made lower columns (rows need not be sorted) */
  la.patternFrom = (n, ptr, idx) => new Pattern(n, ptr, idx, []);

  class Pattern {
    constructor(n, ptr, idx, blocks) { this.n = n; this.ptr = ptr; this.idx = idx; this.nnz = ptr[n]; this.blocks = blocks; this._ord = []; this._slot = []; this._sym = null; }
    /* local dofs of every element of block b in rising equation order */
    order(b) {
      if (this._ord[b]) return this._ord[b];
      const { ne, m, eq } = this.blocks[b], o = m < 256 ? new Uint8Array(ne * m) : new Uint16Array(ne * m);
      for (let e = 0; e < ne; e++) { const q = e * m; for (let i = 0; i < m; i++) { const v = eq[q + i]; let k = i - 1; while (k >= 0 && eq[q + o[q + k]] > v) { o[q + k + 1] = o[q + k]; k--; } o[q + k + 1] = i; } }
      return (this._ord[b] = o);
    }
    /* position of entry (i, j) in the value array, -1 when it is not in the pattern */
    find(i, j) {
      if (i < j) { const t = i; i = j; j = t; }
      let a = this.ptr[j], b = this.ptr[j + 1] - 1;
      const idx = this.idx;
      while (a <= b) { const m = (a + b) >> 1, v = idx[m]; if (v === i) return m; if (v < i) a = m + 1; else b = m - 1; }
      return -1;
    }
    /* scatter map: value a[slot[e*m*m + i*m + j]] += Ke[i*m + j]; -1 = skip (eliminated, or held by the other triangle) */
    slot(b) {
      if (this._slot[b]) return this._slot[b];
      const { ne, m, eq } = this.blocks[b], s = new Int32Array(ne * m * m).fill(-1);
      for (let e = 0; e < ne; e++) for (let j = 0; j < m; j++) { const c = eq[e * m + j]; if (c < 0) continue; for (let i = 0; i < m; i++) { const r = eq[e * m + i]; if (r >= c) s[(e * m + i) * m + j] = this.find(r, c); } }
      return (this._slot[b] = s);
    }
  }

  /* A = TR.la.matrix(P): symmetric, lower triangle stored in A.a */
  class Matrix {
    constructor(P, a) { this.P = P; this.n = P.n; this.a = a || new Float64Array(P.nnz); }
    zero() { this.a.fill(0); return this; }
    /* Ke is a full m*m symmetric matrix; equations < 0 are left out */
    addElem(b, e, Ke, scale) {
      const P = this.P, B = P.blocks[b], m = B.m, eq = B.eq, o = P._ord[b] || P.order(b), q0 = e * m, { ptr, idx } = P, a = this.a, s = scale === undefined ? 1 : scale;
      let c = 0;
      while (c < m && eq[q0 + o[q0 + c]] < 0) c++;
      for (; c < m; c++) {
        const lj = o[q0 + c], J = eq[q0 + lj], end = ptr[J + 1];
        let p = ptr[J];
        if (c > 0 && eq[q0 + o[q0 + c - 1]] === J) for (let r = c - 1; r >= 0 && eq[q0 + o[q0 + r]] === J; r--) a[p] += s * Ke[o[q0 + r] * m + lj]; // same equation twice in one element
        for (let r = c; r < m; r++) {
          const li = o[q0 + r], I = eq[q0 + li];
          if (idx[p] !== I) {
            if (p + 1 < end && idx[p + 1] === I) p++;
            else { let step = 4, hi = p + 4; while (hi < end && idx[hi] < I) { p = hi; step <<= 1; hi += step; } let lo = p; if (hi >= end) hi = end - 1; while (lo < hi) { const h = (lo + hi) >> 1; if (idx[h] < I) lo = h + 1; else hi = h; } p = lo; if (idx[p] !== I) throw Error('la.addElem: element ' + e + ' of block ' + b + ' does not fit the pattern'); }
          }
          a[p] += s * Ke[li * m + lj];
        }
      }
    }
    addDiag(i, v) { this.a[this.P.ptr[i]] += v; }
    add(i, j, v) { const p = this.P.find(i, j); if (p < 0) throw Error('la.add: entry (' + i + ', ' + j + ') is not in the pattern'); this.a[p] += v; }
    get(i, j) { const p = this.P.find(i, j); return p < 0 ? 0 : this.a[p]; }
    diag() { const d = new Float64Array(this.n), { ptr } = this.P; for (let i = 0; i < this.n; i++) d[i] = this.a[ptr[i]]; return d; }
    clone() { return new Matrix(this.P, this.a.slice()); }
    scale(s) { const a = this.a; for (let i = 0; i < a.length; i++) a[i] *= s; return this; }
    /* this += s*B. Different patterns are fine as long as every entry of B exists here. B may also be a diagonal (Float64Array n). */
    axpy(s, B) {
      const a = this.a;
      if (B instanceof Float64Array) { const p = this.P.ptr; for (let i = 0; i < this.n; i++) a[p[i]] += s * B[i]; return this; }
      const b = B.a;
      if (B.P === this.P) { for (let i = 0; i < a.length; i++) a[i] += s * b[i]; return this; }
      const { ptr, idx } = B.P, p2 = this.P.ptr, i2 = this.P.idx;
      for (let j = 0; j < this.n; j++) { let q = p2[j]; const e = p2[j + 1]; for (let p = ptr[j]; p < ptr[j + 1]; p++) { if (b[p] === 0) continue; const r = idx[p]; while (q < e && i2[q] < r) q++; if (q >= e || i2[q] !== r) throw Error('la.axpy: entry (' + r + ', ' + j + ') is not in the pattern'); a[q] += s * b[p]; } }
      return this;
    }
  }
  la.Matrix = Matrix;
  la.Pattern = Pattern;
  la.matrix = (P) => new Matrix(P);
  /* s*A + t*B with a pattern that holds both. B may be a diagonal. */
  la.combine = function (s, A, t, B) {
    if (B instanceof Float64Array || B.P === A.P) { const C = A.clone(); if (s !== 1) C.scale(s); return C.axpy(t, B); }
    const key = B.P;
    let U = A.P._union && A.P._union.key === key ? A.P._union.U : null;
    if (!U) {
      const n = A.n, pa = A.P.ptr, ia = A.P.idx, pb = B.P.ptr, ib = B.P.idx, ptr = new Int32Array(n + 1), idx = new Int32Array(pa[n] + pb[n]);
      let k = 0;
      for (let j = 0; j < n; j++) { let p = pa[j], q = pb[j]; const e = pa[j + 1], f = pb[j + 1]; while (p < e || q < f) { const x = p < e ? ia[p] : 2147483647, y = q < f ? ib[q] : 2147483647; idx[k++] = x < y ? x : y; if (x <= y) p++; if (y <= x) q++; } ptr[j + 1] = k; }
      U = k === pa[n] ? A.P : new Pattern(n, ptr, idx.slice(0, k), []);
      A.P._union = { key, U };
    }
    return new Matrix(U).axpy(s, A).axpy(t, B);
  };

  /* y = A x. A may be a Matrix or a diagonal (Float64Array). y is optional and returned. */
  la.mul = function (A, x, y) {
    if (nat && A.P && A.a.length > 20000 && x !== y) { y = y || new Float64Array(A.n); nat.mul(handleOf(A.P), A.a, x, y); return y; }
    if (A instanceof Float64Array) { const n = A.length; y = y || new Float64Array(n); for (let i = 0; i < n; i++) y[i] = A[i] * x[i]; return y; }
    const n = A.n, { ptr, idx } = A.P, a = A.a;
    if (y) y.fill(0); else y = new Float64Array(n);
    for (let j = 0, p = 0; j < n; j++) {
      const xj = x[j], e = ptr[j + 1];
      let s = a[p] * xj;
      for (p++; p < e; p++) { const i = idx[p], v = a[p]; s += v * x[i]; y[i] += v * xj; }
      y[j] += s;
    }
    return y;
  };
  const wide = 60000; // vectors from this length on are worth all cores
  const dot = (la.dot = (a, b) => { if (nat && a.length > wide && a instanceof Float64Array && b instanceof Float64Array) return nat.dot(a, b); let s = 0, s1 = 0; const n = a.length, m = n & ~1; for (let i = 0; i < m; i += 2) { s += a[i] * b[i]; s1 += a[i + 1] * b[i + 1]; } if (m < n) s += a[m] * b[m]; return s + s1; });
  const norm = (la.norm = (a) => Math.sqrt(dot(a, a)));
  const axpy = (la.axpy = (s, x, y) => { for (let i = 0, n = x.length; i < n; i++) y[i] += s * x[i]; return y; });

  /* ================= ordering and symbolic analysis =================
     Equations that share a row structure (the dofs of a node) are treated as one weighted vertex. The vertex graph is
     ordered by nested dissection: multilevel vertex separators refined with Fiduccia-Mattheyses moves, and exact minimum
     degree (with the already placed separators as a halo) on the small leaves. Then elimination tree, column counts,
     supernodes, and amalgamation of small supernodes. All integer work, so it lives here and serves both backends. */
  const LEAF = 120, SLICE = 480;

  /* runs of consecutive equations with identical rows and columns; returns the start of each run */
  function groups(P) {
    const { n, ptr, idx } = P, brk = new Uint8Array(n + 1);
    brk[0] = 1; brk[n] = 1;
    for (let j = 0; j + 1 < n; j++) {
      const a = ptr[j] + 1, b = ptr[j + 1], len = b - a;
      if (len !== ptr[j + 2] - b || idx[a] !== j + 1) { brk[j + 1] = 1; continue; }
      for (let k = 0; k < len; k++) if (idx[a + k] !== idx[b + k]) { brk[j + 1] = 1; break; }
    }
    for (let j = 0; j < n; j++) {
      let prev = j - 1;
      const e = ptr[j + 1];
      for (let p = ptr[j]; p < e; p++) { const i = idx[p]; if (i !== prev + 1) { if (p > ptr[j]) brk[prev + 1] = 1; brk[i] = 1; } prev = i; }
      if (prev + 1 < n && prev >= 0) brk[prev + 1] = 1;
    }
    let ng = 0;
    for (let j = 0; j < n; j++) ng += brk[j];
    const g = new Int32Array(ng + 1);
    for (let j = 0, k = 0; j <= n; j++) if (brk[j]) g[k++] = j;
    return g;
  }

  /* max-heap over vertex numbers with changeable keys */
  class Heap {
    constructor(n) { this.key = new Float64Array(n); this.at = new Int32Array(n).fill(-1); this.h = new Int32Array(n); this.n = 0; }
    clear() { for (let i = 0; i < this.n; i++) this.at[this.h[i]] = -1; this.n = 0; }
    _up(i) { const { h, key, at } = this, v = h[i], k = key[v]; while (i > 0) { const p = (i - 1) >> 1, w = h[p]; if (key[w] >= k) break; h[i] = w; at[w] = i; i = p; } h[i] = v; at[v] = i; }
    _down(i) { const { h, key, at, n } = this, v = h[i], k = key[v]; for (;;) { let c = 2 * i + 1; if (c >= n) break; if (c + 1 < n && key[h[c + 1]] > key[h[c]]) c++; const w = h[c]; if (key[w] <= k) break; h[i] = w; at[w] = i; i = c; } h[i] = v; at[v] = i; }
    set(v, k) { const i = this.at[v]; if (i < 0) { this.key[v] = k; this.h[this.n] = v; this.at[v] = this.n; this._up(this.n++); } else { const o = this.key[v]; this.key[v] = k; if (k > o) this._up(i); else if (k < o) this._down(i); } }
    del(v) { const i = this.at[v]; if (i < 0) return; this.at[v] = -1; const w = this.h[--this.n]; if (w !== v) { this.h[i] = w; this.at[w] = i; this._up(i); this._down(this.at[w]); } }
    has(v) { return this.at[v] >= 0; }
    top() { return this.h[0]; }
  }

  /* where: 0, 1 = sides, 2 = separator. Moves separator vertices to a side, pulling their neighbours on the other side in. */
  function refineSep(g, where, pw, passes, H0, H1, maxSide, stall) {
    const { n, xadj, adj, vw } = g, ed = [new Float64Array(n), new Float64Array(n)], H = [H0, H1], lock = new Uint8Array(n);
    const calc = (v) => { let a = 0, b = 0; for (let p = xadj[v], e = xadj[v + 1]; p < e; p++) { const u = adj[p], w = where[u]; if (w === 0) a += vw[u]; else if (w === 1) b += vw[u]; } ed[0][v] = a; ed[1][v] = b; };
    for (let pass = 0; pass < passes; pass++) {
      H0.clear(); H1.clear(); lock.fill(0);
      for (let v = 0; v < n; v++) if (where[v] === 2) { calc(v); H0.set(v, vw[v] - ed[1][v]); H1.set(v, vw[v] - ed[0][v]); }
      const log = [], pull = [], pullAt = [0], sep0 = pw[2];
      const score = () => pw[2] + 0.02 * Math.abs(pw[0] - pw[1]) + 10 * Math.max(0, Math.max(pw[0], pw[1]) - maxSide);
      let best = score(), bestN = 0;
      const start = best;
      while (log.length - bestN < stall) {
        let s = -1, v = -1, gBest = -Infinity;
        const heavy = pw[0] > maxSide ? 0 : pw[1] > maxSide ? 1 : -1;
        for (let t = 0; t < 2; t++) {
          if (t === heavy || !H[t].n) continue;
          const u = H[t].top();
          if (heavy < 0 && pw[t] + vw[u] > maxSide) continue;
          const k = H[t].key[u];
          if (k > gBest || (k === gBest && pw[t] < pw[1 - t])) { gBest = k; s = t; v = u; }
        }
        if (s < 0) break;
        const o = 1 - s, ho = H[o], hs = H[s];
        H0.del(v); H1.del(v); lock[v] = 1; where[v] = s; pw[2] -= vw[v]; pw[s] += vw[v];
        for (let p = xadj[v], e = xadj[v + 1]; p < e; p++) {
          const u = adj[p], w = where[u];
          if (w === 2) { ed[s][u] += vw[v]; if (ho.has(u)) ho.set(u, vw[u] - ed[s][u]); }
          else if (w === o) {
            where[u] = 2; pw[o] -= vw[u]; pw[2] += vw[u]; pull.push(u);
            for (let q = xadj[u], f = xadj[u + 1]; q < f; q++) { const x = adj[q]; if (where[x] === 2 && x !== u) { ed[o][x] -= vw[u]; if (hs.has(x)) hs.set(x, vw[x] - ed[o][x]); } }
            calc(u);
            if (!lock[u]) { H0.set(u, vw[u] - ed[1][u]); H1.set(u, vw[u] - ed[0][u]); }
          }
        }
        log.push(v); pullAt.push(pull.length);
        const c = score();
        if (c < best - 1e-9) { best = c; bestN = log.length; }
      }
      for (let k = log.length - 1; k >= bestN; k--) {
        const v = log[k], s = where[v], o = 1 - s;
        where[v] = 2; pw[s] -= vw[v]; pw[2] += vw[v];
        for (let q = pullAt[k]; q < pullAt[k + 1]; q++) { const u = pull[q]; where[u] = o; pw[o] += vw[u]; pw[2] -= vw[u]; }
      }
      if (!(best < start - 1e-9) || sep0 === 0) break;
    }
    return pw[2] + 0.02 * Math.abs(pw[0] - pw[1]) + 10 * Math.max(0, Math.max(pw[0], pw[1]) - maxSide);
  }

  let rs = 1;
  const rint = (n) => { rs ^= rs << 13; rs ^= rs >>> 17; rs ^= rs << 5; return (rs >>> 0) % n; };

  /* pair vertices along heavy edges and contract */
  function coarsen(g, maxW) {
    const { n, xadj, adj, vw, ew } = g, map = new Int32Array(n).fill(-1), ord = new Int32Array(n);
    for (let i = 0; i < n; i++) ord[i] = i;
    for (let i = n - 1; i > 0; i--) { const j = rint(i + 1), t = ord[i]; ord[i] = ord[j]; ord[j] = t; }
    const mate = new Int32Array(n).fill(-1);
    let nc = 0;
    for (let k = 0; k < n; k++) {
      const v = ord[k];
      if (mate[v] >= 0) continue;
      let b = -1, bw = -1;
      for (let p = xadj[v], e = xadj[v + 1]; p < e; p++) { const u = adj[p]; if (mate[u] < 0 && vw[v] + vw[u] <= maxW) { const w = ew ? ew[p] : 1; if (w > bw) { bw = w; b = u; } } }
      if (b < 0) mate[v] = v; else { mate[v] = b; mate[b] = v; map[b] = nc; }
      map[v] = nc++;
    }
    const cx = new Int32Array(nc + 1), ca = new Int32Array(adj.length), ce = new Int32Array(adj.length), cw = new Float64Array(nc), at = new Int32Array(nc).fill(-1);
    let q = 0, c = 0;
    for (let k = 0; k < n; k++) {
      const v = ord[k];
      if (map[v] !== c) continue; // coarse vertices are numbered in visiting order
      const s0 = q;
      for (let t = 0, x = v; t < 2; t++) {
        cw[c] += vw[x];
        for (let p = xadj[x], e = xadj[x + 1]; p < e; p++) { const u = map[adj[p]]; if (u === c) continue; const w = ew ? ew[p] : 1, a = at[u]; if (a >= s0) ce[a] += w; else { at[u] = q; ca[q] = u; ce[q++] = w; } }
        if (mate[v] === v) break;
        x = mate[v];
      }
      cx[++c] = q;
    }
    return { g: { n: nc, xadj: cx, adj: ca.subarray(0, q), ew: ce.subarray(0, q), vw: cw }, map };
  }

  /* vertex separator of a connected graph: Uint8Array of 0, 1, 2 */
  function separator(g0, tries) {
    let tot = 0;
    for (let i = 0; i < g0.n; i++) tot += g0.vw[i];
    const levels = [], small = 100;
    let g = g0;
    while (g.n > small) {
      const c = coarsen(g, Math.max(1.5 * tot / small, 0));
      if (c.g.n > 0.95 * g.n) break;
      levels.push([g, c.map]); g = c.g;
    }
    const H0 = new Heap(g0.n), H1 = new Heap(g0.n), side = 0.58 * tot;
    let best = null, bc = Infinity;
    for (let t = 0; t < tries; t++) {
      const w = new Uint8Array(g.n).fill(1), pw = [0, tot, 0], seed = rint(g.n), { xadj, adj, vw } = g;
      w[seed] = 2; pw[1] -= vw[seed]; pw[2] = vw[seed];
      // grow side 0, always taking the separator vertex that drags the least weight in
      const H = H0; H.clear();
      const pullW = (v) => { let s = 0; for (let p = xadj[v]; p < xadj[v + 1]; p++) if (w[adj[p]] === 1) s += vw[adj[p]]; return s; };
      H.set(seed, 0);
      while (pw[0] < pw[1]) {
        if (!H.n) { let s = -1; for (let i = 0; i < g.n; i++) if (w[i] === 1) { s = i; break; } if (s < 0) break; w[s] = 2; pw[1] -= vw[s]; pw[2] += vw[s]; H.set(s, 0); }
        const v = H.top(); H.del(v); w[v] = 0; pw[2] -= vw[v]; pw[0] += vw[v];
        const add = [];
        for (let p = xadj[v]; p < xadj[v + 1]; p++) { const u = adj[p]; if (w[u] === 1) { w[u] = 2; pw[1] -= vw[u]; pw[2] += vw[u]; add.push(u); } }
        for (const u of add) { H.set(u, vw[u] - pullW(u)); for (let p = xadj[u]; p < xadj[u + 1]; p++) { const x = adj[p]; if (H.has(x)) H.set(x, vw[x] - pullW(x)); } }
      }
      const c = refineSep(g, w, pw, 6, H0, H1, side, 60);
      if (c < bc && pw[0] > 0 && pw[1] > 0) { bc = c; best = w; }
    }
    if (!best) return null;
    let where = best;
    for (let l = levels.length - 1; l >= 0; l--) {
      const [f, map] = levels[l], w = new Uint8Array(f.n), pw = [0, 0, 0];
      for (let i = 0; i < f.n; i++) { w[i] = where[map[i]]; pw[w[i]] += f.vw[i]; }
      bc = refineSep(f, w, pw, 5, H0, H1, side, Math.min(400, 40 + (f.n >> 4)));
      where = w;
    }
    return { where, cost: bc };
  }

  /* exact weighted minimum degree on a small vertex set; vertices around it that are ordered later count towards the degree */
  function leafOrder(vs, xadj, adj, vw, loc, out, pos) {
    const nl = vs.length;
    if (nl < 3) { for (let i = 0; i < nl; i++) out[pos + i] = vs[i]; return; }
    for (let i = 0; i < nl; i++) loc[vs[i]] = i;
    const halo = [], cap = 1500;
    for (let i = 0; i < nl; i++) for (let p = xadj[vs[i]], e = xadj[vs[i] + 1]; p < e; p++) { const u = adj[p]; if (loc[u] < 0 && halo.length < cap) { loc[u] = nl + halo.length; halo.push(u); } }
    const N = nl + halo.length, W = (N + 31) >> 5, B = new Int32Array(nl * W), w = new Float64Array(N), deg = new Float64Array(nl), done = new Uint8Array(nl);
    let uniform = true;
    for (let i = 0; i < N; i++) { w[i] = vw[i < nl ? vs[i] : halo[i - nl]]; if (w[i] !== w[0]) uniform = false; }
    for (let i = 0; i < nl; i++) { const r = i * W; for (let p = xadj[vs[i]], e = xadj[vs[i] + 1]; p < e; p++) { const u = loc[adj[p]]; if (u >= 0) B[r + (u >> 5)] |= 1 << (u & 31); } B[r + (i >> 5)] |= 1 << (i & 31); }
    const weigh = (i) => {
      let s = 0; const r = i * W;
      if (uniform) { for (let k = 0; k < W; k++) { let x = B[r + k]; if (x === 0) continue; x -= (x >>> 1) & 0x55555555; x = (x & 0x33333333) + ((x >>> 2) & 0x33333333); s += Math.imul((x + (x >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24; } return s * w[0]; }
      for (let k = 0; k < W; k++) { let x = B[r + k]; while (x) { const b = 31 - Math.clz32(x & -x); s += w[(k << 5) + b]; x &= x - 1; } }
      return s;
    };
    for (let i = 0; i < nl; i++) deg[i] = weigh(i);
    let last = -1;
    for (let k = 0; k < nl; k++) {
      let m = -1, md = Infinity;
      for (let i = 0; i < nl; i++) if (!done[i] && (deg[i] < md || (deg[i] === md && last >= 0 && m >= 0 && (B[last * W + (i >> 5)] >>> (i & 31)) & 1 && !((B[last * W + (m >> 5)] >>> (m & 31)) & 1)))) { md = deg[i]; m = i; }
      done[m] = 1; out[pos + k] = vs[m]; last = m;
      const r = m * W, mw = m >> 5, mb = ~(1 << (m & 31));
      B[r + mw] &= mb;
      for (let c = 0, e = (nl + 31) >> 5; c < e; c++) { let x = B[r + c]; while (x) { const b = 31 - Math.clz32(x & -x); x &= x - 1; const i = (c << 5) + b; if (i >= nl) break; if (done[i]) continue; const q = i * W; for (let t = 0; t < W; t++) B[q + t] |= B[r + t]; B[q + mw] &= mb; deg[i] = weigh(i); } }
    }
    for (let i = 0; i < nl; i++) loc[vs[i]] = -1;
    for (const u of halo) loc[u] = -1;
  }

  /* fill-reducing order of a weighted graph: out[new] = old */
  function dissect(nv, xadj, adj, vw) {
    const out = new Int32Array(nv), loc = new Int32Array(nv).fill(-1);
    rs = 20260101;
    // vertices tied to a large share of the model (remote points, rigid bodies) go last
    const lim = Math.max(200, 12 * Math.sqrt(nv)), hub = [], rest = [];
    for (let i = 0; i < nv; i++) (xadj[i + 1] - xadj[i] > lim ? hub : rest).push(i);
    hub.sort((a, b) => xadj[a + 1] - xadj[a] - xadj[b + 1] + xadj[b]).forEach((v, i) => (out[rest.length + i] = v));
    const stack = [[Int32Array.from(rest), 0, 0]];
    while (stack.length) {
      const [vs, pos, depth] = stack.pop(), n = vs.length;
      if (!n) continue;
      if (n <= LEAF) { leafOrder(vs, xadj, adj, vw, loc, out, pos); continue; }
      for (let i = 0; i < n; i++) loc[vs[i]] = i;
      let m = 0;
      for (let i = 0; i < n; i++) m += xadj[vs[i] + 1] - xadj[vs[i]];
      const x = new Int32Array(n + 1), a = new Int32Array(m), w = new Float64Array(n);
      m = 0;
      for (let i = 0; i < n; i++) { const v = vs[i]; w[i] = vw[v]; for (let p = xadj[v], e = xadj[v + 1]; p < e; p++) { const u = loc[adj[p]]; if (u >= 0) a[m++] = u; } x[i + 1] = m; }
      for (let i = 0; i < n; i++) loc[vs[i]] = -1;
      const g = { n, xadj: x, adj: a.subarray(0, m), vw: w, ew: null };
      // separate pieces are ordered on their own
      const comp = new Int32Array(n).fill(-1), que = new Int32Array(n);
      let nc = 0, t = 0;
      for (let s = 0; s < n; s++) { if (comp[s] >= 0) continue; let h = t; comp[s] = nc; que[t++] = s; while (h < t) { const v = que[h++]; for (let p = x[v]; p < x[v + 1]; p++) if (comp[a[p]] < 0) { comp[a[p]] = nc; que[t++] = a[p]; } } nc++; }
      if (nc > 1) {
        // small pieces are packed together into leaves
        let s = 0, k = 0, at = pos;
        while (k < n) { let e = k; do { const c = comp[que[e]]; let f = e; while (f < n && comp[que[f]] === c) f++; if (e > k && f - k > LEAF) break; e = f; } while (e < n && e - k < LEAF); const sub = new Int32Array(e - k); for (let i = k; i < e; i++) sub[i - k] = vs[que[i]]; stack.push([sub, at, depth]); at += e - k; k = e; s++; }
        if (s > 1) continue;
      }
      let S = null;
      if (nc === 1) for (let q = 0, nt = depth < 2 ? 3 : depth < 5 ? 2 : 1; q < nt; q++) { const c = separator(g, n > 2000 ? 8 : 5); if (c && (!S || c.cost < S.cost)) S = c; }
      let c0 = 0, c1 = 0;
      if (S) for (let i = 0; i < n; i++) { if (S.where[i] === 0) c0++; else if (S.where[i] === 1) c1++; }
      if (!S || !c0 || !c1 || n - c0 - c1 > 0.6 * n) {
        // no useful separator (nearly dense graph): minimum degree when it is affordable, else as is
        if (n <= 4000) leafOrder(vs, xadj, adj, vw, loc, out, pos); else out.set(vs, pos);
        continue;
      }
      const A = new Int32Array(c0), Bq = new Int32Array(c1), Sp = new Int32Array(n - c0 - c1);
      let i0 = 0, i1 = 0, i2 = 0;
      // breadth-first order keeps neighbours in a separator close to each other
      for (let k = 0; k < n; k++) { const i = que[k], v = vs[i], q = S.where[i]; if (q === 0) A[i0++] = v; else if (q === 1) Bq[i1++] = v; else Sp[i2++] = v; }
      out.set(Sp, pos + c0 + c1);
      stack.push([A, pos, depth + 1], [Bq, pos + c0, depth + 1]);
    }
    return out;
  }

  /* the vertex graph of a pattern: gs = first equation of each vertex, vw = its size, lp and li = lower part in the old numbering, xadj and adj = both directions */
  function graphOf(P) {
    if (P._graph) return P._graph;
    const n = P.n, gs = groups(P), ng = gs.length - 1, { ptr, idx } = P, grp = new Int32Array(n), vw = new Float64Array(ng);
    for (let g = 0; g < ng; g++) { vw[g] = gs[g + 1] - gs[g]; grp.fill(g, gs[g], gs[g + 1]); }
    const lp = new Int32Array(ng + 1);
    let m = 0;
    for (let g = 0; g < ng; g++) { const j = gs[g]; for (let p = ptr[j] + (gs[g + 1] - j), e = ptr[j + 1]; p < e; p += vw[grp[idx[p]]]) m++; lp[g + 1] = m; }
    const li = new Int32Array(m), xadj = new Int32Array(ng + 1);
    m = 0;
    for (let g = 0; g < ng; g++) { const j = gs[g]; for (let p = ptr[j] + (gs[g + 1] - j), e = ptr[j + 1]; p < e;) { const h = grp[idx[p]]; li[m++] = h; xadj[g + 1]++; xadj[h + 1]++; p += vw[h]; } }
    for (let g = 0; g < ng; g++) xadj[g + 1] += xadj[g];
    const adj = new Int32Array(2 * m), nx = xadj.slice(0, ng);
    for (let g = 0; g < ng; g++) for (let p = lp[g]; p < lp[g + 1]; p++) { adj[nx[g]++] = li[p]; adj[nx[li[p]]++] = g; }
    return (P._graph = { ng, gs, vw, lp, li, xadj, adj });
  }
  /* elimination tree and factor size of a graph taken in the order ord: { ord, inv, par, cc }, renumbered so that children come first. cc = column counts */
  function treeOf(ng, xadj, adj, vw, ord) {
    let inv = new Int32Array(ng);
    const par = new Int32Array(ng).fill(-1), anc = new Int32Array(ng).fill(-1);
    for (let i = 0; i < ng; i++) inv[ord[i]] = i;
    for (let i = 0; i < ng; i++) for (let v = ord[i], p = xadj[v], e = xadj[v + 1]; p < e; p++) { let k = inv[adj[p]]; while (k < i && k !== -1) { const u = anc[k]; anc[k] = i; if (u === -1) { par[k] = i; break; } if (u === i) break; k = u; } }
    const post = postorder(par, ng), rank = new Int32Array(ng);
    for (let i = 0; i < ng; i++) rank[post[i]] = i;
    { const o = new Int32Array(ng), q = new Int32Array(ng); for (let i = 0; i < ng; i++) { o[i] = ord[post[i]]; const p = par[post[i]]; q[i] = p < 0 ? -1 : rank[p]; } ord = o; par.set(q); for (let i = 0; i < ng; i++) inv[ord[i]] = i; }

    // weighted column counts from the leaves of each row subtree
    const cc = new Float64Array(ng), first = new Int32Array(ng).fill(-1), maxf = new Int32Array(ng).fill(-1), prev = new Int32Array(ng).fill(-1), up = new Int32Array(ng);
    for (let i = 0; i < ng; i++) { up[i] = i; for (let k = i; k !== -1 && first[k] === -1; k = par[k]) first[k] = i; }
    for (let j = 0; j < ng; j++) if (first[j] === j) cc[j] = vw[ord[j]];
    for (let j = 0; j < ng; j++) {
      const v = ord[j];
      if (par[j] >= 0) cc[par[j]] -= vw[v];
      for (let p = xadj[v], e = xadj[v + 1]; p < e; p++) {
        const u = adj[p], i = inv[u];
        if (i <= j || first[j] <= maxf[i]) continue;
        maxf[i] = first[j]; cc[j] += vw[u];
        let q = prev[i];
        if (q >= 0) { let r = q; while (r !== up[r]) r = up[r]; while (q !== r) { const s = up[q]; up[q] = r; q = s; } cc[r] -= vw[u]; }
        prev[i] = j;
      }
      if (par[j] >= 0) up[j] = par[j];
    }
    for (let j = 0; j < ng; j++) if (par[j] >= 0) cc[par[j]] += cc[j];

    return { ord, inv, par, cc };
  }

  /* a coarse picture of the matrix: neighbours join in groups of about eight, the groups are ordered as if they were vertices, and the size of that small
     factor tells how big the full one will be. Takes about a tenth of the time of the full ordering */
  function coarse(P) {
    if (nat && nat.guess) return nat.guess(P.n, P.ptr, P.idx);
    const { ng, xadj, adj, vw } = graphOf(P), grp = new Int32Array(ng).fill(-1), w = [], size = [], cap = 8;
    let nc = 0;
    for (let v = 0; v < ng; v++) {
      if (grp[v] >= 0) continue;
      let k = 1, b = -1;
      grp[v] = nc; w.push(vw[v]);
      for (let p = xadj[v], e = xadj[v + 1]; p < e && k < cap; p++) { const u = adj[p]; if (grp[u] < 0) { grp[u] = nc; w[nc] += vw[u]; k++; } }
      // too small to stand alone: joins the smallest group next door
      if (2 * k < cap) { for (let p = xadj[v], e = xadj[v + 1]; p < e; p++) { const g = grp[adj[p]]; if (g >= 0 && g !== nc && (b < 0 || size[g] < size[b])) b = g; } if (b >= 0 && size[b] < 2 * cap) { for (let p = xadj[v], e = xadj[v + 1]; p < e; p++) if (grp[adj[p]] === nc) grp[adj[p]] = b; grp[v] = b; w[b] += w[nc]; size[b] += k; w.pop(); continue; } }
      size.push(k); nc++;
    }
    const head = new Int32Array(nc).fill(-1), next = new Int32Array(ng), at = new Int32Array(nc).fill(-1), cx = new Int32Array(nc + 1), ca = [];
    for (let v = ng - 1; v >= 0; v--) { next[v] = head[grp[v]]; head[grp[v]] = v; }
    for (let c = 0; c < nc; c++) { for (let v = head[c]; v >= 0; v = next[v]) for (let p = xadj[v], e = xadj[v + 1]; p < e; p++) { const g = grp[adj[p]]; if (g !== c && at[g] !== c) { at[g] = c; ca.push(g); } } cx[c + 1] = ca.length; }
    const cw = Float64Array.from(w), ca2 = Int32Array.from(ca), T = treeOf(nc, cx, ca2, cw, dissect(nc, cx, ca2, cw));
    let nnz = 0, flops = 0;
    for (let i = 0; i < nc; i++) { const W = cw[T.ord[i]], h = T.cc[i]; nnz += tri(W, h); flops += (W * (W + 1) * (2 * W + 1)) / 6 + (h - W) * W * h; }
    return { nnz, flops, ng, nc };
  }

  /* everything about the factor that depends on the pattern only. Cached on P. */
  function symbolic(P) {
    if (P._sym) return P._sym;
    if (nat && nat.order) return (P._graph = null), (P._sym = nat.order(P.n, P.ptr, P.idx)); // the same steps on all cores
    const t0 = now(), n = P.n, { ng, gs, vw, lp, li, xadj, adj } = graphOf(P), m = li.length;
    const t1 = now();
    let ord = dissect(ng, xadj, adj, vw);
    const t2 = now(), T = treeOf(ng, xadj, adj, vw, ord), { inv, par, cc } = T;
    ord = T.ord;

    // supernodes of the exact factor
    const sOf = new Int32Array(ng), s0 = [0];
    for (let j = 1; j < ng; j++) { if (!(par[j - 1] === j && cc[j - 1] === cc[j] + vw[ord[j - 1]])) s0.push(j); sOf[j] = s0.length - 1; }
    let ns = s0.length;
    s0.push(ng);
    // merge a supernode into its parent when that adds few zeros: bigger dense blocks run faster
    const w = new Float64Array(ns), h = new Float64Array(ns), sp = new Int32Array(ns), nz = new Float64Array(ns), alive = new Uint8Array(ns).fill(1), kids = Array.from({ length: ns }, () => null), cols = new Array(ns);
    for (let s = 0; s < ns; s++) { for (let j = s0[s]; j < s0[s + 1]; j++) w[s] += vw[ord[j]]; h[s] = cc[s0[s]]; nz[s] = tri(w[s], h[s]); const p = par[s0[s + 1] - 1]; sp[s] = p < 0 ? -1 : sOf[p]; if (sp[s] >= 0) (kids[sp[s]] || (kids[sp[s]] = [])).push(s); }
    for (let s = 0; s < ns; s++) {
      cols[s] = [s];
      let ks = kids[s];
      if (!ks) continue;
      for (let again = true; again && ks.length;) {
        again = false;
        let b = -1, bz = Infinity, bw = 0;
        for (let q = 0; q < ks.length; q++) {
          const c = ks[q], W = w[c] + w[s], z = tri(W, W + h[s] - w[s]) - nz[c] - nz[s], T = tri(W, W + h[s] - w[s]), f = z / T;
          if (z <= 0 || W <= 12 || (W <= 32 && f < 0.35) || (W <= 96 && f < 0.12) || f < 0.03) if (f < bz) { bz = f; b = q; bw = W; }
        }
        if (b >= 0) { const c = ks[b], H = bw + h[s] - w[s]; nz[s] += nz[c]; w[s] = bw; h[s] = H; alive[c] = 0; cols[s] = cols[c].concat(cols[s]); cols[c] = null; ks.splice(b, 1); if (kids[c]) for (const k of kids[c]) { ks.push(k); sp[k] = s; } kids[c] = null; again = true; }
      }
    }
    // final numbering: children first
    const roots = [], seq = new Int32Array(ng), snum = [];
    for (let s = 0; s < ns; s++) if (alive[s] && sp[s] < 0) roots.push(s);
    { const st = roots.reverse().map((s) => [s, 0]); while (st.length) { const t = st[st.length - 1], ks = kids[t[0]]; if (ks && t[1] < ks.length) st.push([ks[t[1]++], 0]); else { snum.push(t[0]); st.pop(); } } }
    // very wide supernodes are cut into slices: no storage for the unused upper triangle, and regular progress reports
    const gf = [0], fc = [0];
    let k = 0, eq = 0;
    for (const s of snum) {
      const cut = w[s] > 1.3 * SLICE ? w[s] / Math.round(w[s] / SLICE) : Infinity;
      let c = 0;
      for (const t of cols[s]) for (let j = s0[t]; j < s0[t + 1]; j++) { if (c >= cut) { gf.push(k); fc.push(eq); c -= cut; } seq[k++] = ord[j]; c += vw[ord[j]]; eq += vw[ord[j]]; }
      gf.push(k); fc.push(eq);
    }
    const nS = gf.length - 1;
    ord = seq;
    for (let i = 0; i < ng; i++) inv[ord[i]] = i;
    const eqAt = new Int32Array(ng + 1), snOf = new Int32Array(ng); // first new equation of each vertex (new numbering), its supernode
    for (let i = 0; i < ng; i++) eqAt[i + 1] = eqAt[i] + vw[ord[i]];
    for (let s = 0; s < nS; s++) for (let i = gf[s]; i < gf[s + 1]; i++) snOf[i] = s;

    // rows below each supernode, by vertices, and the place of every vertex block of A inside the panels
    const rp = new Int32Array(nS + 1), below = new Array(nS), mark = new Int32Array(ng).fill(-1), spar = new Int32Array(nS).fill(-1), relRow = new Int32Array(ng), bpos = new Int32Array(m), px = new Float64Array(nS + 1);
    let nnz = 0, flops = 0, maxW = 0, maxB = 0;
    const kid2 = Array.from({ length: nS }, () => null);
    // entries of the lower vertex graph by their column in the new order
    const cp = new Int32Array(ng + 1), ce = new Int32Array(m);
    for (let g = 0; g < ng; g++) for (let p = lp[g]; p < lp[g + 1]; p++) cp[Math.min(inv[g], inv[li[p]]) + 1]++;
    for (let i = 0; i < ng; i++) cp[i + 1] += cp[i];
    { const q = cp.slice(0, ng); for (let g = 0; g < ng; g++) for (let p = lp[g]; p < lp[g + 1]; p++) ce[q[Math.min(inv[g], inv[li[p]])]++] = p; }
    const colOf = new Int32Array(m);
    for (let g = 0; g < ng; g++) for (let p = lp[g]; p < lp[g + 1]; p++) colOf[p] = g;
    for (let s = 0; s < nS; s++) {
      const end = gf[s + 1], list = [];
      for (let i = gf[s]; i < end; i++) for (let q = cp[i]; q < cp[i + 1]; q++) { const p = ce[q], r = Math.max(inv[colOf[p]], inv[li[p]]); if (r >= end && mark[r] !== s) { mark[r] = s; list.push(r); } }
      if (kid2[s]) for (const c of kid2[s]) { const b = below[c]; for (let q = 0; q < b.length; q++) { const r = b[q]; if (r >= end && mark[r] !== s) { mark[r] = s; list.push(r); } } }
      const b = (below[s] = Int32Array.from(list).sort());
      kid2[s] = null;
      if (b.length) { const p = (spar[s] = snOf[b[0]]); (kid2[p] || (kid2[p] = [])).push(s); }
      const W = fc[s + 1] - fc[s];
      let nr = W;
      for (let i = gf[s]; i < end; i++) relRow[i] = eqAt[i] - fc[s];
      for (let q = 0; q < b.length; q++) { relRow[b[q]] = nr; nr += vw[ord[b[q]]]; }
      for (let i = gf[s]; i < end; i++) for (let q = cp[i]; q < cp[i + 1]; q++) { const p = ce[q]; bpos[p] = relRow[Math.max(inv[colOf[p]], inv[li[p]])]; }
      rp[s + 1] = rp[s] + nr - W;
      px[s + 1] = px[s] + W * nr + ((W * nr) & 1);
      nnz += tri(W, nr); flops += (W * (W + 1) * (2 * W + 1)) / 6 + (nr - W) * W * nr; // multiply-adds times two, close enough
      if (W > maxW) maxW = W;
      if (nr - W > maxB) maxB = nr - W;
    }
    const rows = new Int32Array(rp[nS]);
    for (let s = 0, q = 0; s < nS; s++) { const b = below[s]; for (let i = 0; i < b.length; i++) for (let e = eqAt[b[i]], f = eqAt[b[i] + 1]; e < f; e++) rows[q++] = e; }
    const perm = new Int32Array(n);
    for (let i = 0; i < ng; i++) for (let e = 0, o = gs[ord[i]]; e < vw[ord[i]]; e++) perm[eqAt[i] + e] = o + e;
    const t3 = now();
    P._graph = null;
    return (P._sym = { n, ng, gs, vw, lp, li, bpos, inv, eqAt, snOf, ns: nS, fc: Int32Array.from(fc), rp, rows, px, size: px[nS], perm, spar, nnz, flops, maxW, maxB, time: { graph: t1 - t0, order: t2 - t1, rest: t3 - t2, total: t3 - t0 } });
  }
  const tri = (w, h) => w * h - (w * (w - 1)) / 2;
  function postorder(par, n) {
    const head = new Int32Array(n).fill(-1), next = new Int32Array(n), out = new Int32Array(n), st = new Int32Array(n);
    for (let i = n - 1; i >= 0; i--) if (par[i] >= 0) { next[i] = head[par[i]]; head[par[i]] = i; }
    let k = 0;
    for (let r = 0; r < n; r++) { if (par[r] >= 0) continue; let t = 0; st[0] = r; while (t >= 0) { const v = st[t], c = head[v]; if (c < 0) { out[k++] = v; t--; } else { head[v] = next[c]; st[++t] = c; } } }
    return out;
  }

  /* ================= WebAssembly ================= */
  let mod = null, tried = false;
  function bytesOf(b64) {
    if (typeof Buffer !== 'undefined' && Buffer.from) return Buffer.from(b64, 'base64');
    const s = atob(b64), u = new Uint8Array(s.length);
    for (let i = 0; i < u.length; i++) u[i] = s.charCodeAt(i);
    return u;
  }
  const pickBytes = () => {
    if (typeof WebAssembly === 'undefined' || !TR.laWasm) return null;
    for (const k of ['relaxed', 'simd']) { const b = bytesOf(TR.laWasm[k]); if (WebAssembly.validate(b)) { la.variant = k; return b; } }
    return null;
  };
  const accept = (m) => { mod = m; la.backend = 'wasm'; };
  /* Compiles the native kernels. Everything also works without it, only slower. */
  la.ready = async function () {
    if (nat) return la.backend;
    if (!mod && la.backend !== 'off') try { const b = pickBytes(); if (b) accept(await WebAssembly.compile(b)); } catch (e) { la.note = String(e); }
    tried = true;
    return la.backend;
  };
  /* used when someone factors before ready(): workers and Node may compile on the spot */
  function needWasm() {
    if (nat) return null;
    if (!tried) { tried = true; try { const b = pickBytes(); if (b) accept(new WebAssembly.Module(b)); } catch (e) { la.note = String(e); } }
    return la.backend === 'wasm' ? mod : null;
  }
  /* the desktop app's engine, null in a browser */
  let nat = null, spec = null;
  const handleOf = (P) => P._nat || (P._nat = nat.pattern(P.n, P.ptr, P.idx));
  /* picks an engine: 'native', 'wasm' or 'js'. Without a name, or when that one is missing, the fastest there is. Returns the one in use */
  la.use = (b) => {
    nat = null; la.maxBytes = 3.4e9;
    if ((!b || b === 'native') && TR.native) { nat = TR.native; spec = nat.info(); la.backend = 'native'; la.maxBytes = 0.85 * spec.memory; }
    else if (b === 'js') { tried = true; la.backend = 'js'; }
    else { tried = !!mod; la.backend = mod ? 'wasm' : 'js'; needWasm(); }
    return la.backend;
  };
  /* how many cores the solvers use. la.threads(n) sets it, 0 = all of them. Always 1 in a browser */
  la.threads = (n) => (!nat ? 1 : n === undefined ? nat.threads() : nat.threads(n));
  la.info = () => (nat ? Object.assign({}, spec, { threads: nat.threads() }) : { simd: la.variant || la.backend, cores: 1, threads: 1 });
  la.maxBytes = 3.4e9;

  const gb = (b) => (b > 1e9 ? (b / 1e9).toFixed(1) + ' GB' : Math.ceil(b / 1e6) + ' MB');
  const tooBig = (b) => fail('The direct solver needs about ' + gb(b) + ' of memory for this model, more than ' + (nat ? 'this computer' : 'a browser tab') + ' can give it.', 'Use a coarser mesh or switch to the iterative solver.');

  /* What a direct factorisation of this pattern costs. bytes is the whole solver memory; ok = it fits; seconds is a rough guess. */
  la.symbolic = (P) => symbolic(P);
  la.estimate = function (P) {
    const S = symbolic(P), bytes = footprint(S, 1);
    if (nat) return { n: P.n, nnz: S.nnz, bytes, flops: S.flops, ok: bytes < la.maxBytes, seconds: S.flops / (0.7 * spec.rate * nat.threads()) + S.nnz * 2e-9 };
    return { n: P.n, nnz: S.nnz, bytes, flops: S.flops, ok: bytes < la.maxBytes, seconds: S.flops / (la.backend === 'wasm' ? 9e9 : 1.2e9) + S.nnz * 4e-9 };
  };
  /* bytes and flops of a direct factor without the full ordering, which is as much work as many a solution. Checked against la.estimate on 104 patterns (bricks,
     plates, bars, hollow sections, shells, meshed parts; linear and quadratic) of 20 thousand to 1.7 million equations: flops 0.5 to 1.95 times the true
     number, bytes 0.7 to 1.45 times */
  la.guess = function (P) {
    const g = coarse(P), r = Math.log(g.ng / g.nc), nnz = Math.exp(0.05 - 0.191 * r) * Math.pow(g.nnz, 0.949);
    return { bytes: 8.8 * nnz + (nat ? Math.max(60, 4 * (nat.threads() + 6)) * P.n + 1e6 * nat.threads() : 60 * P.n), flops: Math.exp(-0.75 - 0.287 * r) * Math.pow(g.flops, 0.967) };
  };
  /* Would a direct factor of this pattern stay below lim.bytes and lim.flops? Makes the full ordering only when the guess is too close to call */
  la.fits = function (P, lim) {
    const B = lim.bytes || Infinity, W = lim.flops || Infinity, n = P.n;
    if (!P._sym) {
      if (P.nnz < 150 * n && 570 * Math.pow(n, 4 / 3) < B && 100 * n * n < W) return true; // even a solid cube of quadratic bricks would fit
      const g = la.guess(P);
      if (g.bytes > 1.65 * B || g.flops > 2.4 * W) return false;
      if (1.65 * g.bytes < B && 2.4 * g.flops < W) return true;
    }
    const e = la.estimate(P);
    return e.bytes < B && e.flops < W;
  };
  const footprint = (S, z) => nat ? 8 * z * S.size + 4 * (6 * S.ns + 3 * S.rows.length + (nat.threads() + 6) * S.n) + 1e6 * nat.threads() : 8 * z * S.size + 4 * (6 * S.ns + 2 * S.rows.length + 2 * (S.n + S.maxB)) + 8 * z * 6 * S.n + 4e5;

  /* numeric storage and kernels, native */
  class NativeStore {
    constructor(S, cz) {
      const z = cz ? 2 : 1, ns = S.ns, n = S.n;
      let at = 200704; // past the module's stack and constants
      const take = (b) => { const a = at; at += Math.ceil(b / 16) * 16; return a; };
      const o = { ctx: take(112), fc: take(4 * ns + 4), rp: take(4 * ns + 4), rows: take(4 * S.rows.length + 4), px: take(4 * ns + 4), head: take(4 * ns), next: take(4 * ns), lpos: take(4 * ns), map: take(4 * (n + S.maxB + S.maxW + 16)), pack: take(8 * 256 * 100), dg: take(8 * z * (S.maxW + 2)), tiny: take(8 * n), force: take(n), x: take(8 * z * 4 * n), L: 0 };
      at = Math.ceil(at / 64) * 64; o.L = at;
      const total = at + 8 * z * S.size + 64;
      if (total > la.maxBytes) tooBig(total);
      let mem;
      try { mem = new WebAssembly.Memory({ initial: Math.ceil(total / 65536), maximum: 65536 }); } catch (e) { tooBig(total); }
      this.k = new WebAssembly.Instance(mod, { env: { memory: mem } }).exports;
      const b = mem.buffer;
      this.bytes = total; this.S = S; this.z = z; this.o = o;
      const I = (p, len) => new Uint32Array(b, p, len);
      I(o.fc, ns + 1).set(S.fc); I(o.rp, ns + 1).set(S.rp); I(o.rows, S.rows.length).set(S.rows); I(o.px, ns + 1).set(cz ? S.px.map((v) => 2 * v) : S.px);
      this.head = I(o.head, ns);
      this.ci = I(o.ctx, 26); this.cf = new Float64Array(b, o.ctx, 12);
      this.L = new Float64Array(b, o.L, z * S.size); this.x = new Float64Array(b, o.x, z * 4 * n); this.tiny = new Float64Array(b, o.tiny, n); this.force = new Uint8Array(b, o.force, n);
      this.fresh = true;
    }
    begin(tol, pert) {
      const { o, S, ci, cf } = this;
      this.head.fill(0xffffffff);
      [S.n, S.ns, this.z - 1, o.fc, o.rp, o.rows, o.px, o.L, o.head, o.next, o.lpos, o.map, o.pack, o.dg, o.tiny, 0, 0].forEach((v, i) => (ci[i] = v));
      cf[9] = tol; cf[10] = pert; cf[11] = Infinity; ci[24] = o.force;
    }
    factor(a, b) { this.k.factor(this.o.ctx, a, b); }
    result() { return { neg: this.ci[16], tiny: Array.from(this.tiny.subarray(0, this.ci[15])), minp: this.cf[11] }; }
    solve1(what, sa, sb) { this.k.solve1(this.o.ctx, this.o.x, what || 7, sa || 0, sb || this.S.ns); }
    solve4() { this.k.solve4(this.o.ctx, this.o.x); }
    solvez() { this.k.solvez(this.o.ctx, this.o.x); }
  }

  /* the same algorithm in plain JS */
  class JsStore {
    constructor(S) {
      this.S = S; this.bytes = 8 * S.size;
      if (this.bytes > la.maxBytes) tooBig(this.bytes);
      try { this.L = new Float64Array(S.size); } catch (e) { tooBig(this.bytes); }
      this.x = new Float64Array(4 * S.n); this.fresh = true;
      this.head = new Int32Array(S.ns); this.next = new Int32Array(S.ns); this.lpos = new Int32Array(S.ns); this.map = new Int32Array(S.n); this.rel = new Int32Array(S.maxB + 1);
      this.D = new Float64Array(S.n); this.pk = new Float64Array(NBJ * (S.maxW + 1)); this.force = new Uint8Array(S.n);
    }
    begin(tol, pert) { this.head.fill(-1); this.tol = tol; this.pert = pert; this.neg = 0; this.tinyL = []; this.minp = Infinity; }
    result() { return { neg: this.neg, tiny: this.tinyL, minp: this.minp }; }
    /* L[t + rel[i]*w + rel[j]] -= sum_k L[a + i*la + k] * pk[j*K + k]  for the lower part */
    _update(a, lda, m, n, K, t, w, rel, r0) {
      const L = this.L, pk = this.pk;
      for (let i = 0; i < m; i += 2) {
        const two = i + 1 < m, p0 = a + i * lda, p1 = two ? p0 + lda : p0, t0 = t + (rel ? rel[r0 + i] : i) * w, t1 = two ? t + (rel ? rel[r0 + i + 1] : i + 1) * w : t0, lim = Math.min(n, i + 2);
        for (let j = 0; j < lim; j += 2) {
          const q0 = j * K, q1 = j + 1 < n ? q0 + K : q0;
          let s00 = 0, s01 = 0, s10 = 0, s11 = 0;
          for (let k = 0; k < K; k++) { const x = L[p0 + k], y = L[p1 + k], u = pk[q0 + k], v = pk[q1 + k]; s00 += x * u; s01 += x * v; s10 += y * u; s11 += y * v; }
          const c0 = rel ? rel[r0 + j] : j, c1 = j + 1 < n ? (rel ? rel[r0 + j + 1] : j + 1) : -1;
          L[t0 + c0] -= s00; if (c1 >= 0) L[t0 + c1] -= s01;
          if (two) { L[t1 + c0] -= s10; if (c1 >= 0) L[t1 + c1] -= s11; }
        }
      }
    }
    factor(sa, sb) {
      const { S, L, head, next, lpos, map, rel, D, pk } = this, { fc, rp, rows, px, ns } = S;
      const owner = (r, lo) => { let hi = ns - 1; while (lo < hi) { const h = (lo + hi + 1) >> 1; if (fc[h] <= r) lo = h; else hi = h - 1; } return lo; };
      for (let s = sa; s < sb; s++) {
        const c0 = fc[s], c1 = fc[s + 1], w = c1 - c0, nb = rp[s + 1] - rp[s], P = px[s], nr = w + nb;
        for (let i = 0; i < nb; i++) map[rows[rp[s] + i]] = w + i;
        for (let d = head[s], dn; d !== -1; d = dn) {
          dn = next[d];
          const dw = fc[d + 1] - fc[d], e = rp[d + 1], p1 = rp[d] + lpos[d], A = px[d] + (dw + lpos[d]) * dw, m = e - p1;
          let n = 1; while (p1 + n < e && rows[p1 + n] < c1) n++;
          for (let i = 0; i < m; i++) rel[i] = i < n ? rows[p1 + i] - c0 : map[rows[p1 + i]];
          for (let j0 = 0; j0 < n; j0 += NBJ) {
            const jn = Math.min(NBJ, n - j0);
            for (let j = 0, q = 0; j < jn; j++) for (let k = 0, b = A + (j0 + j) * dw; k < dw; k++) pk[q++] = L[b + k] * D[fc[d] + k];
            this._update(A + j0 * dw, dw, m - j0, jn, dw, P, w, rel, j0);
          }
          if (p1 + n < e) { lpos[d] += n; const o = owner(rows[p1 + n], s + 1); next[d] = head[o]; head[o] = d; }
        }
        for (let b0 = 0; b0 < w; b0 += NBJ) {
          const b1 = Math.min(w, b0 + NBJ);
          if (b0) { for (let j = b0, q = 0; j < b1; j++) for (let k = 0, b = P + j * w; k < b0; k++) pk[q++] = L[b + k] * D[c0 + k]; this._update(P + b0 * w, w, nr - b0, b1 - b0, b0, P + b0 * w + b0, w, null, 0); }
          for (let i = b0; i < nr; i++) {
            const r = P + i * w, je = Math.min(i, b1);
            for (let j = b0; j < je; j++) { let v = L[r + j]; for (let k = b0, q = P + j * w; k < j; k++) v -= L[r + k] * L[q + k]; L[r + j] = v; }
            if (i < b1) {
              let d = L[r + i];
              for (let k = b0; k < i; k++) { const l = L[r + k] / D[c0 + k]; d -= l * L[r + k]; L[r + k] = l; }
              const a = Math.abs(d);
              if (a < this.minp) this.minp = a;
              if (!(a > this.tol) || this.force[c0 + i]) { this.tinyL.push(c0 + i); d = this.pert; } else if (d < 0) this.neg++;
              L[r + i] = D[c0 + i] = d;
            } else for (let k = b0; k < b1; k++) L[r + k] /= D[c0 + k];
          }
        }
        if (nb) { lpos[s] = 0; const o = owner(rows[rp[s]], s + 1); next[s] = head[o]; head[o] = s; }
      }
    }
    solve1(what, sa, sb) {
      const { S, L, x } = this, { fc, rp, rows, px, ns } = S;
      what = what || 7; sa = sa || 0; sb = sb || ns;
      if (what & 1) for (let s = sa; s < sb; s++) {
        const c = fc[s], w = fc[s + 1] - c;
        let p = px[s];
        for (let i = 0; i < w; i++, p += w) { let v = x[c + i]; for (let k = 0; k < i; k++) v -= L[p + k] * x[c + k]; x[c + i] = v; }
        for (let q = rp[s]; q < rp[s + 1]; q++, p += w) { let v = 0; for (let k = 0; k < w; k++) v += L[p + k] * x[c + k]; x[rows[q]] -= v; }
      }
      if (what & 4) for (let s = sb - 1; s >= sa; s--) {
        const c = fc[s], w = fc[s + 1] - c;
        let p = px[s] + w * w;
        if (what & 2) for (let i = 0; i < w; i++) x[c + i] /= L[px[s] + i * w + i];
        for (let q = rp[s]; q < rp[s + 1]; q++, p += w) { const v = x[rows[q]]; if (v) for (let k = 0; k < w; k++) x[c + k] -= L[p + k] * v; }
        for (let i = w - 1; i > 0; i--) { const v = x[c + i]; p = px[s] + i * w; for (let k = 0; k < i; k++) x[c + k] -= L[p + k] * v; }
      }
    }
  }
  const NBJ = 32;

  /* ================= direct solver =================
     F = TR.la.factor(A, {onProgress(fraction), tol, scale}) : P A P' = L D L' with every pivot 1x1.
       F.solve(b [, x] [, {refine}])  b is not changed. By default refines against A until the residual stops shrinking; {refine:0} is the bare solve.
       F.solveMany([b...], {refine})  several right-hand sides, about three times faster per vector than one at a time
       F.neg   number of negative pivots = number of negative eigenvalues of A (Sylvester)
       F.tiny  equations whose pivot vanished (relative to their diagonal), rising. Not empty = A is singular to working precision:
               a free body, a mechanism, or a shift that hits an eigenvalue. They were replaced by small pivots so solves still run.
       F.minPivot  smallest pivot relative to the diagonal: 1e-6 is a slender model, 1e-12 is singular
       F.last  {res, steps} of the latest solve
       F.refactor(A)  new values, same pattern (or a different pattern: then it starts over). Cheapest way to refactor in a loop.
       F.free()  gives the memory back.
     The matrix values are copied, so the caller may change A afterwards. */
  class Factor {
    constructor(A, o, Ai) { this.o = o || {}; this.cz = !!Ai; this._load(A, Ai); const g = this._steps(); while (!g.next().done); }
    _load(A, Ai) {
      const P = A.P, S = symbolic(P);
      this.t0 = now();
      if (!this.st || this.S !== S) { if (this.st) this.free(); this.st = needWasm() ? new NativeStore(S, this.cz) : new JsStore(S); }
      this.S = S; this.P = P; this.n = S.n; this.nnz = S.nnz; this.flops = S.flops; this.bytes = this.st.bytes;
      // symmetric scaling to a unit diagonal, by powers of two so it adds no rounding
      const { ptr, idx } = P, n = S.n, a = A.a, s = (this.s = new Float64Array(n)), p2 = (v) => Math.pow(2, -Math.round(Math.log2(v) / 2));
      let bad = false;
      for (let j = 0; j < n; j++) { let d = Math.abs(a[ptr[j]]); if (Ai) d = Math.max(d, Math.abs(Ai.a[ptr[j]])); if (d > 0 && d < Infinity) s[j] = p2(d); else { s[j] = 0; bad = true; } }
      let big = 0;
      if (!bad) for (let j = 0; j < n; j++) { const sj = s[j]; for (let p = ptr[j] + 1, e = ptr[j + 1]; p < e; p++) { const v = Math.abs(a[p] * sj * s[idx[p]]); if (v > big) big = v; } }
      if (bad || big > 8) {
        // weak or missing diagonal: scale rows and columns by their largest entry instead
        s.fill(1);
        const r = new Float64Array(n);
        for (let it = 0; it < 6; it++) {
          r.fill(0);
          for (let j = 0; j < n; j++) for (let p = ptr[j], e = ptr[j + 1]; p < e; p++) { const i = idx[p]; let v = Math.abs(a[p]); if (Ai) v = Math.max(v, Math.abs(Ai.a[p])); v *= s[j] * s[i]; if (v > r[j]) r[j] = v; if (v > r[i]) r[i] = v; }
          for (let j = 0; j < n; j++) if (r[j] > 0) s[j] *= p2(r[j]);
        }
      }
      if (!this.st.fresh) { this.st.L.fill(0); if (this.st.force) this.st.force.fill(0); }
      this.st.fresh = false;
      scatter(S, P, a, s, this.st.L, this.cz ? 2 : 1, 0);
      if (Ai) scatter(S, P, Ai.a, s, this.st.L, 2, 1);
      this.a = this.o.keep === false ? a : a.slice(); this.ai = Ai ? Ai.a.slice() : null;
    }
    *_steps() {
      const { S, st, o } = this, goal = o.chunk || 3e9;
      st.begin(o.tol || 2e-11, 1e-8);
      let done = 0;
      for (let s = 0; s < S.ns;) {
        let e = s, f = 0;
        while (e < S.ns && f < goal) { const w = S.fc[e + 1] - S.fc[e], h = w + S.rp[e + 1] - S.rp[e]; f += w * h * h; e++; }
        st.factor(s, e); s = e; done += f;
        if (o.onProgress) o.onProgress(Math.min(1, e === S.ns ? 1 : done / Math.max(done, S.total3 || (S.total3 = total3(S)))));
        yield;
      }
      const r = st.result(), g = S.perm;
      this.neg = r.neg; this.minPivot = r.minp; this.tiny = r.tiny.map((i) => g[i]).sort((a, b) => a - b);
      if (r.minp !== r.minp) fail('The stiffness matrix contains numbers that are not finite.', 'Check material values and element shapes.');
      this.redo = false;
      if (!this.cz && this.minPivot < 1e-6) this._suspects();
      this.time = (now() - this.t0) / 1000;
    }
    /* A small pivot is either a slender but sound structure or a rigid motion drowned in rounding. Its null vector tells:
       x = L^-T e_j has x'Ax = pivot, and rounding alone gives x'Ax about 1e-16 * x'x (unit diagonal). */
    _suspects() {
      const { S, st } = this, z = st.x.subarray(0, S.n), cand = [];
      let neg = 0;
      for (let s = 0; s < S.ns; s++) for (let w = S.fc[s + 1] - S.fc[s], i = 0, p = S.px[s]; i < w; i++, p += w + 1) { const d = st.L[p]; if (Math.abs(d) < 1e-6 && !(d === 1e-8)) { cand.push([S.fc[s] + i, d, s]); if (d < 0) neg++; } }
      if (!cand.length || neg !== this.neg) return; // truly indefinite: a small pivot says nothing there
      cand.sort((a, b) => Math.abs(a[1]) - Math.abs(b[1]));
      const hit = [], first = Int32Array.from({ length: S.ns }, (_, i) => i); // first supernode of each subtree
      for (let s = 0; s < S.ns; s++) if (S.spar[s] >= 0 && first[s] < first[S.spar[s]]) first[S.spar[s]] = first[s];
      for (const [j, d, s] of cand.slice(0, 600)) {
        const v = z.subarray(S.fc[first[s]], S.fc[s + 1]);
        v.fill(0); z[j] = 1;
        st.solve1(4, first[s], s + 1);
        if (Math.abs(d) < 6e-15 * dot(v, v)) { hit.push(S.perm[j]); st.force[j] = 1; if (d < 0) this.neg--; }
      }
      if (hit.length) { this.tiny = this.tiny.concat(hit).sort((a, b) => a - b); this.redo = true; }
    }
    /* before the first solve with a singular matrix: factor again with all vanishing pivots taken out at once */
    _again() {
      const { S, st, P } = this, t = this.tiny, neg = this.neg;
      for (const e of t) st.force[S.perm.indexOf(e)] = 1;
      this.redo = false;
      st.L.fill(0);
      scatter(S, P, this.a, this.s, st.L, 1, 0);
      st.begin(2e-11, 1e-8);
      st.factor(0, S.ns);
      this.tiny = Array.from(new Set(t.concat(st.result().tiny.map((i) => S.perm[i])))).sort((a, b) => a - b); this.neg = neg;
    }
    refactor(A, Ai) { this._load(A, Ai); const g = this._steps(); while (!g.next().done); return this; }
    _bare(b) {
      if (this.redo) this._again();
      const { S, st, s } = this, { perm, n } = S, x = st.x, out = new Float64Array(n);
      for (let i = 0; i < n; i++) { const e = perm[i]; x[i] = b[e] * s[e]; }
      st.solve1();
      for (let i = 0; i < n; i++) { const e = perm[i]; out[e] = x[i] * s[e]; }
      return out;
    }
    solve(b, x, o) {
      if (!this.st) throw Error('la: this factor was freed');
      if (x && !(x instanceof Float64Array)) { o = x; x = null; }
      const n = this.n, max = o && o.refine != null ? o.refine : this.tiny.length || this.neg ? 5 : 2;
      let y = this._bare(b), res = NaN, steps = 0;
      if (max > 0) {
        const A = { P: this.P, n, a: this.a }, r = new Float64Array(n), bn = norm(b);
        const resid = (v) => { la.mul(A, v, r); let t = 0; for (let i = 0; i < n; i++) { r[i] = b[i] - r[i]; t += r[i] * r[i]; } return bn ? Math.sqrt(t) / bn : 0; };
        res = resid(y);
        while (steps < max && res > 1e-13) {
          const d = this._bare(r);
          for (let i = 0; i < n; i++) d[i] += y[i];
          const keep = r.slice(), q = resid(d);
          steps++;
          if (!(q < res)) { r.set(keep); break; }
          const slow = q > 0.3 * res;
          y = d; res = q;
          if (slow) break;
        }
        if (res > 1e-8 && max > 1 && bn) {
          // replaced pivots spoil plain refinement; Krylov steps on the same factor recover it
          const g = la.gmres((u, v) => la.mul(A, u, v), b, { x0: y, tol: 1e-11, maxIter: 40, restart: 40, precond: (u, v) => v.set(this._bare(u)) });
          if (g.res < res) { y = g.x; res = g.res; steps += g.iters; }
        }
      }
      this.last = { res, steps };
      if (x) { x.set(y); return x; }
      return y;
    }
    solveMany(bs, o) {
      if (this.redo) this._again();
      const { S, st, s } = this, { perm, n } = S, out = [];
      if (!st.solve4 || (o && o.refine)) return bs.map((b) => this.solve(b, null, o));
      for (let q = 0; q < bs.length; q += 4) {
        const m = Math.min(4, bs.length - q), x = st.x, B = bs.slice(q, q + m);
        if (m === 1) { out.push(this._bare(B[0])); break; }
        if (m < 4) x.fill(0);
        for (let k = 0; k < m; k++) { const b = B[k]; for (let i = 0, p = k; i < n; i++, p += 4) { const e = perm[i]; x[p] = b[e] * s[e]; } }
        st.solve4();
        for (let k = 0; k < m; k++) { const v = new Float64Array(n); for (let i = 0, p = k; i < n; i++, p += 4) { const e = perm[i]; v[e] = x[p] * s[e]; } out.push(v); }
      }
      return out;
    }
    _bareZ(br, bi) {
      const { S, st, s } = this, { perm, n } = S, x = st.x, xr = new Float64Array(n), xi = new Float64Array(n);
      for (let i = 0; i < n; i++) { const e = perm[i]; x[2 * i] = br[e] * s[e]; x[2 * i + 1] = bi ? bi[e] * s[e] : 0; }
      st.solvez();
      for (let i = 0; i < n; i++) { const e = perm[i]; xr[e] = x[2 * i] * s[e]; xi[e] = x[2 * i + 1] * s[e]; }
      return [xr, xi];
    }
    free() { this.st = null; this.a = null; this.ai = null; }
  }
  /* the same factor on all cores: the engine holds the panels, this side only the pattern and a copy of the matrix for refinement.
     It works in the background while this thread waits in short naps, so progress and Stop keep working. o.stop may be an Int32Array on
     shared memory: set to anything but 0 it ends the factorisation. */
  class NativeFactor extends Factor {
    _load(A, Ai) {
      const P = A.P, S = symbolic(P), z = Ai ? 2 : 1;
      this.t0 = now();
      if (!this.st || this.S !== S) {
        if (this.st) this.free();
        const need = footprint(S, z);
        if (need > la.maxBytes) tooBig(need);
        try { this.st = nat.ldl(S._nat || (S._nat = nat.symbolic(S)), z); } catch (e) { if (e.code === 'ENOMEM') tooBig(need); throw e; }
        this.bytes = need;
      }
      this.S = S; this.P = P; this.n = S.n; this.nnz = S.nnz; this.flops = S.flops;
      nat.ldlLoad(this.st, P.ptr, P.idx, A.a, Ai ? Ai.a : undefined);
      this.a = this.o.keep === false ? A.a : A.a.slice(); this.ai = Ai ? Ai.a.slice() : null;
    }
    *_steps() {
      const { st, o } = this, nap = o.chunk ? 12 : 40;
      let f = 0;
      nat.ldlStart(st, o.tol || 2e-11, 1e-8);
      try {
        for (;;) {
          f = nat.ldlWait(st, nap);
          if (f === 2 || f < 0) break;
          if (o.stop && Atomics.load(o.stop, 0)) { const E = TR.Cancelled || Error; throw new E('Stopped.'); }
          if (o.onProgress) o.onProgress(f);
          yield;
        }
      } finally { if (f !== 2) nat.ldlCancel(st); }
      if (f < 0) tooBig(this.bytes);
      const r = nat.ldlResult(st);
      if (r.minp !== r.minp) fail('The stiffness matrix contains numbers that are not finite.', 'Check material values and element shapes.');
      if (!this.cz && r.minp < 1e-6) nat.ldlSuspects(st);
      this._read();
      this.minPivot = r.minp;
      if (o.onProgress) o.onProgress(1);
      this.time = (now() - this.t0) / 1000;
    }
    _read() { const r = nat.ldlResult(this.st), g = this.S.perm; this.neg = r.neg; this.redo = !!r.redo; this.tiny = Array.from(r.tiny, (i) => g[i]).sort((a, b) => a - b); }
    _again() { nat.ldlAgain(this.st, this.P.ptr, this.P.idx, this.a, Int32Array.from(this.tiny)); this._read(); this.redo = false; }
    _bare(b) { if (this.redo) this._again(); const x = new Float64Array(this.n); nat.ldlSolve(this.st, [b], [x]); return x; }
    solveMany(bs, o) {
      if (this.redo) this._again();
      if (o && o.refine) return bs.map((b) => this.solve(b, null, o));
      const out = bs.map(() => new Float64Array(this.n));
      nat.ldlSolve(this.st, bs, out);
      return out;
    }
    _bareZ(br, bi) { const xr = new Float64Array(this.n), xi = new Float64Array(this.n); nat.ldlSolveZ(this.st, br, bi || null, xr, xi); return [xr, xi]; }
    free() { if (this.st) nat ? nat.ldlFree(this.st) : TR.native.ldlFree(this.st); super.free(); }
  }
  const total3 = (S) => { let t = 0; for (let e = 0; e < S.ns; e++) { const w = S.fc[e + 1] - S.fc[e], h = w + S.rp[e + 1] - S.rp[e]; t += w * h * h; } return t; };
  /* copy the entries of A into their places in the panels */
  function scatter(S, P, a, sc, L, z, im) {
    const { gs, vw, lp, li, bpos, inv, eqAt, snOf, fc, rp, px, ng } = S, { ptr } = P;
    for (let g = 0; g < ng; g++) {
      const j0 = gs[g], m = gs[g + 1] - j0, ig = inv[g], sg = snOf[ig], cg = eqAt[ig] - fc[sg], wg = fc[sg + 1] - fc[sg];
      for (let c = 0; c < m; c++) {
        const j = j0 + c, sj = sc[j];
        let p = ptr[j], q = px[sg] + (cg + c) * wg + cg + c;
        for (let r = c; r < m; r++, p++, q += wg) L[z * q + im] = a[p] * sj * sc[j0 + r];
        for (let e = lp[g]; e < lp[g + 1]; e++) {
          const h = li[e], mh = vw[h], ih = inv[h], i0 = gs[h];
          if (ih > ig) { q = px[sg] + bpos[e] * wg + cg + c; for (let r = 0; r < mh; r++, p++, q += wg) L[z * q + im] = a[p] * sj * sc[i0 + r]; }
          else { const sh = snOf[ih], wh = fc[sh + 1] - fc[sh]; q = px[sh] + (bpos[e] + c) * wh + eqAt[ih] - fc[sh]; for (let r = 0; r < mh; r++, p++, q++) L[z * q + im] = a[p] * sj * sc[i0 + r]; }
        }
      }
    }
  }
  la.factor = (A, o) => (nat ? new NativeFactor(A, o) : new Factor(A, o));
  /* same, but gives way between chunks: await TR.la.factorAsync(A, {tick: ctx.tick, onProgress}) */
  la.factorAsync = async function (A, o) {
    o = Object.assign({ chunk: 6e8 }, o);
    const F = Object.create((nat ? NativeFactor : Factor).prototype);
    F.o = o; F.cz = false; F._load(A);
    for (const _ of F._steps()) if (o.tick) await o.tick();
    return F;
  };

  /* complex symmetric system (Ar + i Ai) x = b, for full harmonic response:
     FC = TR.la.factorC(Ar, Ai); [xr, xi] = FC.solve(br, bi); FC.refactor(Ar, Ai) for the next frequency; FC.free() */
  la.factorC = function (Ar, Ai, o) {
    if (Ai.P !== Ar.P) { const a = la.combine(1, Ar, 0, Ai); Ai = a.P === Ai.P ? Ai : new Matrix(a.P).axpy(1, Ai); Ar = a; }
    if (!nat && !needWasm()) return new RealForm(Ar, Ai, o);
    const F = nat ? new NativeFactor(Ar, o, Ai) : new Factor(Ar, o, Ai);
    F.solve = function (br, bi, o2) {
      const n = this.n, R = { P: this.P, n, a: this.a }, I = { P: this.P, n, a: this.ai }, t = new Float64Array(n), rr = new Float64Array(n), ri = new Float64Array(n), max = o2 && o2.refine != null ? o2.refine : 2;
      let [xr, xi] = this._bareZ(br, bi), res = NaN;
      const bn = Math.hypot(norm(br), bi ? norm(bi) : 0);
      const resid = (u, v) => { la.mul(R, u, rr); la.mul(I, v, t); for (let i = 0; i < n; i++) rr[i] = br[i] - rr[i] + t[i]; la.mul(R, v, ri); la.mul(I, u, t); for (let i = 0; i < n; i++) ri[i] = (bi ? bi[i] : 0) - ri[i] - t[i]; return bn ? Math.hypot(norm(rr), norm(ri)) / bn : 0; };
      if (max) { res = resid(xr, xi); for (let k = 0; k < max && res > 1e-13; k++) { const [dr, di] = this._bareZ(rr, ri); axpy(1, xr, dr); axpy(1, xi, di); const q = resid(dr, di); if (!(q < res)) break; const slow = q > 0.3 * res; xr = dr; xi = di; res = q; if (slow) break; } }
      this.last = { res };
      return [xr, xi];
    };
    F.refactor = function (R, I) { if (I.P !== R.P) { const a = la.combine(1, R, 0, I); I = a.P === I.P ? I : new Matrix(a.P).axpy(1, I); R = a; } this._load(R, I); const g = this._steps(); while (!g.next().done); return this; };
    return F;
  };
  /* without native kernels: [Ar -Ai; -Ai -Ar] [xr; xi] = [br; -bi], real symmetric of twice the size, each pair side by side */
  class RealForm {
    constructor(Ar, Ai, o) { this.o = o; this.refactor(Ar, Ai); }
    refactor(Ar, Ai) {
      const P = Ar.P, n = P.n, { ptr, idx } = P;
      let Q = P._pair;
      if (!Q) {
        const pp = new Int32Array(2 * n + 1), ii = new Int32Array(4 * P.nnz - n);
        for (let j = 0, k = 0; j < n; j++) { for (let p = ptr[j]; p < ptr[j + 1]; p++) { ii[k++] = 2 * idx[p]; ii[k++] = 2 * idx[p] + 1; } pp[2 * j + 1] = k; ii[k++] = 2 * j + 1; for (let p = ptr[j] + 1; p < ptr[j + 1]; p++) { ii[k++] = 2 * idx[p]; ii[k++] = 2 * idx[p] + 1; } pp[2 * j + 2] = k; }
        Q = P._pair = new Pattern(2 * n, pp, ii, []);
      }
      const M2 = new Matrix(Q), a = M2.a, r = Ar.a, m = Ai.a;
      for (let j = 0, k = 0; j < n; j++) { for (let p = ptr[j]; p < ptr[j + 1]; p++) { a[k++] = r[p]; a[k++] = -m[p]; } a[k++] = -r[ptr[j]]; for (let p = ptr[j] + 1; p < ptr[j + 1]; p++) { a[k++] = -m[p]; a[k++] = -r[p]; } }
      if (this.F) this.F.refactor(M2); else this.F = la.factor(M2, this.o);
      this.n = n; this.tiny = this.F.tiny; this.nnz = this.F.nnz;
      return this;
    }
    solve(br, bi) { const n = this.n, b = new Float64Array(2 * n), xr = new Float64Array(n), xi = new Float64Array(n); for (let i = 0; i < n; i++) { b[2 * i] = br[i]; b[2 * i + 1] = bi ? -bi[i] : 0; } const x = this.F.solve(b); this.last = this.F.last; for (let i = 0; i < n; i++) { xr[i] = x[2 * i]; xi[i] = x[2 * i + 1]; } return [xr, xi]; }
    free() { this.F.free(); }
  }

  /* ================= iterative solvers ================= */
  /* incomplete factor on the pattern of A. Raises the diagonal and tries again if a pivot goes negative. */
  function ic0(A) {
    const { n, ptr, idx } = A.P, nnz = A.P.nnz, s = new Float64Array(n);
    for (let i = 0; i < n; i++) { const d = A.a[ptr[i]]; s[i] = d > 0 ? 1 / Math.sqrt(d) : 1; }
    const L = new Float64Array(nnz), head = new Int32Array(n), next = new Int32Array(n), pos = new Int32Array(n), w = new Float64Array(n);
    for (let shift = 0, tries = 0; tries < 14; tries++, shift = shift ? shift * 2.5 : 2e-3) {
      let ok = true;
      head.fill(-1);
      for (let j = 0; j < n && ok; j++) {
        const p0 = ptr[j], e = ptr[j + 1];
        for (let p = p0; p < e; p++) w[idx[p]] = A.a[p] * s[j] * s[idx[p]];
        w[j] = A.a[p0] > 0 ? 1 + shift : 1;
        for (let k = head[j], nk; k !== -1; k = nk) {
          nk = next[k];
          const q0 = pos[k], qe = ptr[k + 1], l = L[q0];
          // w holds only positions in column j's pattern; others are written and wiped below
          for (let q = q0; q < qe; q++) w[idx[q]] -= l * L[q];
          if (q0 + 1 < qe) { pos[k] = q0 + 1; const r = idx[q0 + 1]; next[k] = head[r]; head[r] = k; }
          stray[ns++] = k;
        }
        const d = w[j];
        if (!(d > 1e-8)) ok = false;
        const g = 1 / Math.sqrt(d);
        L[p0] = 1 / g;
        for (let p = p0 + 1; p < e; p++) L[p] = w[idx[p]] * g;
        for (let p = p0; p < e; p++) w[idx[p]] = 0;
        for (let t = 0; t < ns; t++) { const k = stray[t]; for (let q = pos[k], qe = ptr[k + 1]; q < qe; q++) w[idx[q]] = 0; }
        ns = 0;
        if (p0 + 1 < e) { pos[j] = p0 + 1; const r = idx[p0 + 1]; next[j] = head[r]; head[r] = j; }
      }
      if (ok) return (r, z) => {
        for (let i = 0; i < n; i++) z[i] = r[i] * s[i];
        for (let j = 0; j < n; j++) { const v = (z[j] /= L[ptr[j]]); for (let p = ptr[j] + 1; p < ptr[j + 1]; p++) z[idx[p]] -= L[p] * v; }
        for (let j = n - 1; j >= 0; j--) { let v = z[j]; for (let p = ptr[j] + 1; p < ptr[j + 1]; p++) v -= L[p] * z[idx[p]]; z[j] = v / L[ptr[j]]; }
        for (let i = 0; i < n; i++) z[i] *= s[i];
      };
    }
    return null;
  }
  let stray = new Int32Array(1024), ns = 0;
  const icSafe = (A) => { if (stray.length < A.n) stray = new Int32Array(A.n); ns = 0; return ic0(A); };
  const jacobi = (A) => { const d = A instanceof Float64Array ? A : A.diag(), g = d.map((v) => (v ? 1 / Math.abs(v) : 1)); return (r, z) => { for (let i = 0; i < r.length; i++) z[i] = r[i] * g[i]; }; };

  /* all cores: one incomplete factor per core, each on its own slice of the model, plus a small dense problem in which groups of nodes move
     as rigid bodies; that one ties the slices together. For it the caller passes what TR.gpu.pcg takes too: o.nodes (Int32Array, node of
     each equation), o.dirs (Uint8Array, 0-2 moves, 3-5 turns) and o.coords (xyz per node). Without them groups only shift.
     onIter hears of every step, in small batches. */
  function pcgNative(A, b, o) {
    const n = b.length, H = handleOf(A.P), tol = o.tol || 1e-8, maxIter = o.maxIter || Math.max(1000, Math.min(20000, n)), x = new Float64Array(n), hist = new Float64Array(200);
    let res = nat.cgStart(H, A.a, b, o.x0 ? (o.x0 instanceof Float64Array ? o.x0 : Float64Array.from(o.x0)) : null, o.precond === 'jacobi' ? 1 : 0, o.nodes, o.dirs, o.coords), it = 0, batch = 2;
    if (res < 0) return null;
    for (let go = true; go && res > tol && it < maxIter;) {
      const t = now();
      let k = nat.cgRun(H, Math.min(batch, maxIter - it), tol, hist);
      if (k < 0) { k = -1 - k; go = false; }
      for (let i = 0; i < k; i++) { res = hist[i]; it++; if (o.onIter && o.onIter(it, res) === false) go = false; }
      if (now() - t < 25) batch = Math.min(200, batch * 2); else if (now() - t > 80) batch = Math.max(1, batch >> 1);
    }
    nat.cgAnswer(H, x);
    return { x, iters: it, res, ok: res <= tol };
  }
  /* conjugate gradients for a positive definite A. precond: 'ic' | 'jacobi' | 'amg' | function(r, z) */
  la.pcg = function (A, b, o) {
    o = o || {};
    if (nat && A.P && b.length > 3000 && typeof o.precond !== 'function') { const r = pcgNative(A, b, o); if (r) return r; }
    const n = b.length, tol = o.tol || 1e-8, maxIter = o.maxIter || Math.max(1000, Math.min(20000, n)), x = o.x0 ? Float64Array.from(o.x0) : new Float64Array(n);
    const M = typeof o.precond === 'function' ? o.precond : (o.precond !== 'jacobi' && icSafe(A)) || jacobi(A);
    const r = new Float64Array(n), z = new Float64Array(n), q = new Float64Array(n);
    la.mul(A, x, q);
    for (let i = 0; i < n; i++) r[i] = b[i] - q[i];
    const bn = norm(b) || 1;
    let res = norm(r) / bn, it = 0;
    M(r, z);
    const p = z.slice();
    let rz = dot(r, z);
    while (res > tol && it < maxIter) {
      la.mul(A, p, q);
      const pq = dot(p, q);
      if (!(pq > 0)) break;
      const al = rz / pq;
      let rr = 0;
      for (let i = 0; i < n; i++) { x[i] += al * p[i]; r[i] -= al * q[i]; rr += r[i] * r[i]; }
      res = Math.sqrt(rr) / bn; it++;
      if (o.onIter && o.onIter(it, res) === false) break;
      if (res <= tol) break;
      M(r, z);
      const rz1 = dot(r, z), be = rz1 / rz;
      rz = rz1;
      for (let i = 0; i < n; i++) p[i] = z[i] + be * p[i];
    }
    return { x, iters: it, res, ok: res <= tol };
  };

  /* restarted GMRES for any operator. mulFn(x, y) writes y = A x. precond(r, z) writes z = M^-1 r (right preconditioning). */
  la.gmres = function (mulFn, b, o) {
    o = o || {};
    const n = b.length, tol = o.tol || 1e-8, maxIter = o.maxIter || 1000, m = Math.min(o.restart || 50, n), x = o.x0 ? Float64Array.from(o.x0) : new Float64Array(n), M = o.precond || ((r, z) => z.set(r));
    const V = [], Z = [], bn = norm(b) || 1, w = new Float64Array(n);
    let it = 0, res = 1;
    for (;;) {
      mulFn(x, w);
      const v0 = V[0] || (V[0] = new Float64Array(n));
      for (let i = 0; i < n; i++) v0[i] = b[i] - w[i];
      let be = norm(v0);
      res = be / bn;
      if (res <= tol || it >= maxIter) break;
      for (let i = 0; i < n; i++) v0[i] /= be;
      const H = [], cs = [], sn = [], g = [be];
      let k = 0;
      for (; k < m && it < maxIter; k++) {
        const z = Z[k] || (Z[k] = new Float64Array(n));
        M(V[k], z); mulFn(z, w); it++;
        const h = new Float64Array(k + 2);
        for (let pass = 0; pass < 2; pass++) for (let i = 0; i <= k; i++) { const c = dot(w, V[i]); h[i] += c; axpy(-c, V[i], w); }
        const hn = (h[k + 1] = norm(w));
        const v = V[k + 1] || (V[k + 1] = new Float64Array(n));
        if (hn > 0) for (let i = 0; i < n; i++) v[i] = w[i] / hn;
        for (let i = 0; i < k; i++) { const t = cs[i] * h[i] + sn[i] * h[i + 1]; h[i + 1] = -sn[i] * h[i] + cs[i] * h[i + 1]; h[i] = t; }
        const d = Math.hypot(h[k], h[k + 1]) || 1;
        cs[k] = h[k] / d; sn[k] = h[k + 1] / d; h[k] = d; g[k + 1] = -sn[k] * g[k]; g[k] *= cs[k]; H.push(h);
        res = Math.abs(g[k + 1]) / bn;
        if (o.onIter && o.onIter(it, res) === false) return { x, iters: it, res, ok: false };
        if (res <= tol || hn === 0) { k++; break; }
      }
      const y = new Float64Array(k);
      for (let i = k - 1; i >= 0; i--) { let s = g[i]; for (let j = i + 1; j < k; j++) s -= H[j][i] * y[j]; y[i] = s / H[i][i]; }
      for (let i = 0; i < k; i++) axpy(y[i], Z[i], x);
    }
    return { x, iters: it, res, ok: res <= tol };
  };
  la.bicgstab = function (mulFn, b, o) {
    o = o || {};
    const n = b.length, tol = o.tol || 1e-8, maxIter = o.maxIter || 2000, x = o.x0 ? Float64Array.from(o.x0) : new Float64Array(n), M = o.precond || ((r, z) => z.set(r));
    const A = () => new Float64Array(n), r = A(), p = A(), v = A(), ph = A(), sh = A(), t = A(), bn = norm(b) || 1;
    mulFn(x, v);
    for (let i = 0; i < n; i++) r[i] = b[i] - v[i];
    let r0 = r.slice(), rho = 1, al = 1, om = 1, it = 0, res = norm(r) / bn;
    v.fill(0);
    while (res > tol && it < maxIter) {
      let rh = dot(r0, r);
      if (Math.abs(rh) < 1e-300) { r0 = r.slice(); rh = dot(r, r); p.fill(0); v.fill(0); rho = al = om = 1; }
      const be = (rh / rho) * (al / om);
      rho = rh;
      for (let i = 0; i < n; i++) p[i] = r[i] + be * (p[i] - om * v[i]);
      M(p, ph); mulFn(ph, v);
      al = rho / dot(r0, v);
      for (let i = 0; i < n; i++) r[i] -= al * v[i];
      M(r, sh); mulFn(sh, t);
      const tt = dot(t, t);
      om = tt ? dot(t, r) / tt : 0;
      for (let i = 0; i < n; i++) { x[i] += al * ph[i] + om * sh[i]; r[i] -= om * t[i]; }
      it++; res = norm(r) / bn;
      if (o.onIter && o.onIter(it, res) === false) break;
      if (!isFinite(res) || om === 0) break;
    }
    return { x, iters: it, res, ok: res <= tol };
  };

  /* ================= eigenvalues =================
     R = TR.la.eigs({K, M, n, sigma:0, mode:'freq'|'buckle', tol:1e-8, sign, check, onIter(pass, converged, values), onProgress})
     K x = lambda M x, the n values nearest sigma. R = {vals, vecs, ok, res, sigma, checked, factors, time}
     freq:   M positive (semi)definite: vals rising, x'Mx = 1. A free or partly free model is fine: rigid modes come out as exactly 0.
     buckle: K positive definite, M indefinite. The load multipliers of (K + lambda*Kg) x = 0 need M = -Kg, that is
             M = Gmat(u).scale(-1). vals sorted by |lambda|, both signs; sign:'+' returns only positive ones. Largest entry of x is 1.
     M may be a Matrix (any pattern) or a lumped diagonal (Float64Array).
     check: count the modes below the last one with the inertia of K - mu*M, so none is missed. Costs one more factorisation,
            on by default unless the model is big (R.checked tells). R.res are true relative residuals.
     Method: shift-and-invert block Krylov, full reorthogonalisation, thick restart.
     eigsAsync is the same and awaits o.tick() between steps. */
  la.eigs = (o) => { const g = eigGen(o); let r; while (!(r = g.next()).done); return r.value; };
  la.eigsAsync = async (o) => { const g = eigGen(o); let r; while (!(r = g.next()).done) if (o.tick) await o.tick(); return r.value; };

  function* eigGen(o) {
    const t0 = now(), { K, M } = o, N = K.n, buckle = o.mode === 'buckle', nev = Math.min(o.n || 6, N), tol = o.tol || 1e-8, plus = buckle && o.sign === '+';
    const dK = K.diag(), dM = M instanceof Float64Array ? M : M.diag(), opt = { onProgress: o.onProgress, keep: false };
    let sigma = o.sigma || 0, F = null, factors = 0, alpha = 0, tk = 0, tm = 0;
    for (let i = 0; i < N; i++) { tk += dK[i]; tm += Math.abs(dM[i]); }
    if (!(tm > 0)) { if (!buckle) fail('The model has no mass, so it has no natural frequencies.', 'Give the material a density.'); if (!M.a || !M.a.some((v) => v !== 0)) fail('The load causes no stress that could make this part buckle.', 'Check that the earlier analysis has a load and a result.'); }
    const top = tk / (tm || 1); // on the order of the highest eigenvalue
    const setShift = (s) => { sigma = s; const A = s ? la.combine(1, K, -s, M) : K; if (F) F.refactor(A); else F = la.factor(A, opt); factors++; };
    setShift(sigma);
    yield;
    if (F.tiny.length) {
      if (buckle) { const t = F.tiny; F.free(); const e = Error('Part of the model can move freely, so it can’t be checked for buckling.'); e.plain = true; e.hint = 'Add supports or contacts that hold every part.'; e.tiny = t; throw e; }
      if (sigma) setShift(sigma + Math.max(1e-4 * Math.abs(sigma), 1e-9 * top));
      else { alpha = 1e-7 * top; setShift(-alpha); }
      yield;
    }
    const negAt = F.neg, inner = buckle ? K : M, rhs = buckle && sigma ? K : M;
    const toL = buckle ? (t) => (sigma ? (sigma * t) / (t - 1) : 1 / t) : (t) => sigma + 1 / t;
    const bs = Math.min(o.block || (nat ? 8 : 4), N), tmp = new Float64Array(N);
    let goal = nev, mmax = 0, V = [], H = [], nq = 0, seed = 12345;
    const room = () => { mmax = Math.min(N, Math.max(2 * goal + 4 * bs, goal + 32)); };
    room();
    const rnd = () => ((seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) / 0x7fffffff - 0.5);
    const op = (qs) => F.solveMany(qs.map((q) => la.mul(rhs, q)), { refine: 0 });
    /* takes the V part out of w and normalises it: [coefficients, norm], norm 0 = nothing left */
    const orth = (w) => {
      const c = new Float64Array(V.length);
      la.mul(inner, w, tmp);
      const n0 = Math.sqrt(Math.max(0, dot(w, tmp)));
      let nn = n0;
      for (let pass = 0; pass < 4; pass++) {
        if (nat && V.length) { const d = new Float64Array(V.length); nat.mdot(V, tmp, d); nat.maxpy(V, d, -1, w); for (let i = 0; i < d.length; i++) c[i] += d[i]; }
        else for (let i = 0; i < V.length; i++) { const d = dot(V[i], tmp); c[i] += d; if (pass) axpy(-d, V[i], w); else coef[i] = d; }
        if (!nat && !pass) for (let i = 0; i < V.length; i++) axpy(-coef[i], V[i], w);
        la.mul(inner, w, tmp);
        const n1 = Math.sqrt(Math.max(0, dot(w, tmp)));
        if (pass && n1 > 0.5 * nn) { nn = n1; break; }
        nn = n1;
      }
      if (!(nn > 1e-11 * n0) || !(nn > 0)) return [c, 0];
      const g = 1 / nn;
      for (let i = 0; i < N; i++) w[i] *= g;
      return [c, nn];
    };
    const coef = [];
    const push = (w) => { V.push(w); for (const r of H) r.push(0); H.push(new Array(V.length).fill(0)); };
    /* new random directions, passed once through the operator so they lie in its range */
    const fresh = (k, start) => { let m = 0; const W = op(Array.from({ length: k }, (_, q) => { const w = new Float64Array(N); if (start && start[q]) w.set(start[q]); else for (let i = 0; i < N; i++) w[i] = rnd(); return w; })); for (const w of W) if (orth(w)[1] > 0) { push(w); m++; } return m; };
    nq = fresh(bs);
    let ritz = null, last = null, passes = 0, reshift = 0, extra = 0, full = false, best = Infinity, stall = 0;
    const maxIter = o.maxIter || 100;

    /* one round: grow the basis to mmax, project, restart. Returns true when goal modes have converged */
    const grow = function* () {
      const base0 = V.length;
      for (;;) {
        const k0 = V.length - nq, base = V.length, W = op(V.slice(k0)), coup = [], nw = [];
        for (let j = 0; j < nq; j++) {
          const [c, nn] = orth(W[j]);
          for (let i = 0; i < base; i++) { H[i][k0 + j] = c[i]; H[k0 + j][i] = c[i]; }
          const u = Array.from(c.subarray(base));
          if (nn > 0) { u.push(nn); V.push(W[j]); nw.push(W[j]); }
          coup.push(u);
        }
        V.length = base;
        last = { base, k0, nw, coup, nq };
        yield;
        if (!nw.length) { full = true; break; }
        if (base + nw.length > mmax && base > base0) break;
        for (const w of nw) push(w);
        nq = nw.length;
      }
      const { base, k0, nw, coup } = last, S = new Float64Array(base * base);
      for (let i = 0; i < base; i++) for (let j = 0; j < base; j++) S[i * base + j] = 0.5 * (H[i][j] + H[j][i]);
      const eg = la.dense.eigSym(S, base), ord = Array.from({ length: base }, (_, i) => i).sort((a, b) => (plus ? eg.w[b] - eg.w[a] : Math.abs(eg.w[b]) - Math.abs(eg.w[a])));
      const th = ord.map((i) => eg.w[i]), rs = ord.map((i) => { let s = 0; for (let r = 0; r < nw.length; r++) { let t = 0; for (let j = 0; j < last.nq; j++) t += (coup[j][r] || 0) * eg.V[(k0 + j) * base + i]; s += t * t; } return Math.sqrt(s); });
      ritz = { th, rs, eg, ord, base, nw };
    };
    const vectors = (k) => { const { eg, ord, base } = ritz, X = []; if (nat) { const C = new Float64Array(base * k); for (let j = 0; j < base; j++) for (let q = 0; q < k; q++) C[j * k + q] = eg.V[j * base + ord[q]]; for (let q = 0; q < k; q++) X.push(new Float64Array(N)); nat.comb(V.slice(0, base), C, X); return X; } for (let q = 0; q < k; q++) { const x = new Float64Array(N); for (let j = 0; j < base; j++) { const c = eg.V[j * base + ord[q]]; if (c) axpy(c, V[j], x); } X.push(x); } return X; };
    const restart = (keep) => { const X = vectors(keep), th = ritz.th, nw = ritz.nw; V = []; H = []; for (let q = 0; q < keep; q++) { push(X[q]); H[q][q] = th[q]; } for (const w of nw) push(w); nq = nw.length; };

    let checked = false, ok = false, muUsed = null;
    for (;;) {
      let want, nc;
      for (;;) {
        yield* grow();
        passes++;
        const { th, rs, base } = ritz;
        want = Math.min(goal, base);
        if (plus) { let k = 0; while (k < want && th[k] > 0) k++; if (k < want && (full || k === 0 || rs[k - 1] <= tol * th[k - 1])) want = k; }
        const lim = Math.abs(th[0] || 1);
        nc = 0;
        while (nc < want && (full || rs[nc] <= Math.max(tol * Math.abs(th[nc]), 1e-14 * lim))) nc++;
        if (o.onIter) o.onIter(passes, nc, th.slice(0, want).map(toL));
        // free body: is the shift near the first elastic mode?
        if (alpha && reshift < 3 && !full) {
          let l1 = Infinity;
          for (let q = 0; q < base; q++) if (rs[q] < 0.05 * Math.abs(th[q])) { const l = toL(th[q]); if (l > 1e-5 * alpha && l < l1) l1 = l; }
          if (l1 < 0.02 * alpha) {
            reshift++;
            const X = vectors(Math.min(base, 8)), st = Array.from({ length: bs }, (_, q) => { const w = X[q].slice(); if (X[q + bs]) axpy(1, X[q + bs], w); return w; });
            alpha = Math.max(3 * l1, 1e-14 * top); setShift(-alpha);
            V = []; H = []; nq = fresh(bs, st); passes = 0; best = Infinity;
            yield; continue;
          }
        }
        if (nc >= want || full || passes >= maxIter) break;
        // rounding sets a floor on what a very slender model can reach: accept when nothing moves any more
        const worst = Math.max(...rs.slice(0, want).map((r, i) => r / Math.abs(th[i])));
        if (worst < 0.5 * best) { best = worst; stall = 0; } else if (++stall >= 6 && worst < 1e-5) { nc = want; break; }
        restart(Math.min(base - 1, Math.max(want + 2 * bs, (want + mmax) >> 1)));
        yield;
      }
      ok = nc >= want || full;
      if (!ok || checked || full || o.check === false || (o.check !== true && F.flops > 6e10)) break;
      // inertia check on each side of the shift that holds wanted modes
      const l = ritz.th.slice(0, ritz.base).map(toL), mine = l.slice(0, want), hi = Math.max(sigma, ...mine), lo = Math.min(sigma, ...mine), rest = l.slice(want).filter((v) => isFinite(v));
      let miss = 0;
      const count = (edge, dir) => {
        const next = Math.min(Infinity, ...rest.map((v) => (v - edge) * dir).filter((d) => d > 0)), scale = Math.abs(edge - sigma) || Math.abs(edge);
        const mu = edge + dir * Math.max(Math.min(0.5 * next, 0.01 * scale), 1e-7 * scale), s0 = sigma;
        const G = la.factor(la.combine(1, K, -mu, M), opt);
        factors++;
        const n = G.neg; G.free();
        const have = l.filter((v, i) => (i < want || ritz.rs[i] < 1e-3 * Math.abs(ritz.th[i])) && (v - s0) * dir > 0 && (v - mu) * dir < 0).length;
        return Math.max(0, (buckle && !sigma ? n : dir > 0 ? n - negAt : negAt - n) - have);
      };
      if (hi > sigma) miss += count(hi, 1);
      yield;
      if (!plus && lo < sigma && (buckle || negAt > 0)) miss += count(lo, -1);
      checked = true;
      if (!miss) break;
      extra += miss; goal = Math.min(N, nev + extra); room();
      if (extra > 3 * nev + 20) { checked = false; break; }
      checked = false;
      restart(Math.min(ritz.base - 1, want + 2 * bs));
      nq += fresh(bs);
      best = Infinity; stall = 0;
      if (extra > 0 && passes > maxIter) break;
      yield;
    }
    const found = Math.min(plus ? ritz.th.filter((t) => t > 0).length : ritz.base, Math.max(nev, goal)), X = vectors(found), own = F;
    own.free();
    // Rayleigh quotients, residuals, normalisation
    const out = [], kx = new Float64Array(N), mx = new Float64Array(N);
    for (const x of X) {
      la.mul(K, x, kx); la.mul(M, x, mx);
      const xk = dot(x, kx), xm = dot(x, mx);
      let l = xk / xm, noise = 0, s;
      for (let i = 0; i < N; i++) noise += x[i] * x[i] * Math.abs(dK[i]);
      if (buckle) { s = 0; for (let i = 0; i < N; i++) if (Math.abs(x[i]) > Math.abs(s)) s = x[i]; s = 1 / s; }
      else { if (Math.abs(xk) < 2e-14 * noise) l = 0; s = 1 / Math.sqrt(xm); } // x'Kx of a rigid motion is rounding noise
      let r = 0, a = 0;
      for (let i = 0; i < N; i++) { const e = kx[i] - l * mx[i]; r += e * e; a += (dK[i] * x[i]) ** 2; x[i] *= s; }
      out.push([l, x, Math.sqrt(r / (a || 1))]);
    }
    out.sort((a, b) => Math.abs(a[0] - (o.sigma || 0)) - Math.abs(b[0] - (o.sigma || 0)));
    out.length = Math.min(out.length, nev);
    if (!buckle) out.sort((a, b) => a[0] - b[0]);
    return { vals: Float64Array.from(out, (e) => e[0]), vecs: out.map((e) => e[1]), res: out.map((e) => e[2]), ok: ok && (out.length === nev || full || plus), iters: passes, sigma, checked, factors, time: (now() - t0) / 1000 };
  }

  /* ================= small dense helpers (row-major) ================= */
  const D = (la.dense = {});
  /* eigenvalues of [xx xy xz; xy yy yz; xz yz zz], input order as in the app: xx yy zz xy yz xz. Returns [e1 >= e2 >= e3]; out is optional. */
  D.eig3 = function (xx, yy, zz, xy, yz, xz, out) {
    out = out || [0, 0, 0];
    const m = (xx + yy + zz) / 3, a = xx - m, b = yy - m, c = zz - m, off = xy * xy + yz * yz + xz * xz, p2 = (a * a + b * b + c * c + 2 * off) / 6;
    if (p2 <= 1e-32 * (m * m + p2)) { out[0] = out[1] = out[2] = m; return out; }
    const p = Math.sqrt(p2), r = (a * (b * c - yz * yz) - xy * (xy * c - yz * xz) + xz * (xy * yz - b * xz)) / (2 * p * p2);
    if (off === 0 || Math.abs(r) > 1 - 1e-5) { eig3J(xx, yy, zz, xy, yz, xz, null); out[0] = w3[0]; out[1] = w3[1]; out[2] = w3[2]; return out; }
    const phi = Math.acos(r) / 3, e1 = 2 * p * Math.cos(phi), e3 = 2 * p * Math.cos(phi + 2.0943951023931953);
    out[0] = m + e1; out[2] = m + e3; out[1] = m - e1 - e3;
    return out;
  };
  /* values and unit vectors: {w:[3], v:[[3],[3],[3]]}, largest first, right-handed */
  D.eig3v = function (xx, yy, zz, xy, yz, xz) {
    const V = new Float64Array(9);
    eig3J(xx, yy, zz, xy, yz, xz, V);
    const v = [[V[0], V[1], V[2]], [V[3], V[4], V[5]], [0, 0, 0]], a = v[0], b = v[1];
    v[2] = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    return { w: [w3[0], w3[1], w3[2]], v };
  };
  const w3 = new Float64Array(3), m3 = new Float64Array(9), r3 = new Float64Array(9);
  function eig3J(xx, yy, zz, xy, yz, xz, V) {
    const a = m3, R = r3;
    a[0] = xx; a[4] = yy; a[8] = zz; a[1] = a[3] = xy; a[5] = a[7] = yz; a[2] = a[6] = xz;
    if (V) { R.fill(0); R[0] = R[4] = R[8] = 1; }
    for (let sweep = 0; sweep < 30; sweep++) {
      const off = a[1] * a[1] + a[2] * a[2] + a[5] * a[5];
      if (off <= 1e-34 * (a[0] * a[0] + a[4] * a[4] + a[8] * a[8]) || off < 1e-300) break;
      for (let k = 0; k < 3; k++) {
        const p = k === 2 ? 1 : 0, q = k === 0 ? 1 : 2, r = 3 - p - q, g = a[3 * p + q];
        if (g === 0) continue;
        const th = (a[4 * q] - a[4 * p]) / (2 * g), t = (th >= 0 ? 1 : -1) / (Math.abs(th) + Math.sqrt(th * th + 1)), c = 1 / Math.sqrt(t * t + 1), s = t * c;
        a[4 * p] -= t * g; a[4 * q] += t * g; a[3 * p + q] = a[3 * q + p] = 0;
        const u = a[3 * r + p], v = a[3 * r + q];
        a[3 * r + p] = a[3 * p + r] = c * u - s * v; a[3 * r + q] = a[3 * q + r] = s * u + c * v;
        if (V) for (let i = 0; i < 3; i++) { const x = R[3 * p + i], y = R[3 * q + i]; R[3 * p + i] = c * x - s * y; R[3 * q + i] = s * x + c * y; }
      }
    }
    let i = 0, j = 1, k = 2, t;
    if (a[0] < a[4]) { i = 1; j = 0; }
    if (a[4 * j] < a[8]) { t = j; j = 2; k = t; if (a[4 * i] < a[8]) { t = i; i = j; j = t; } }
    w3[0] = a[4 * i]; w3[1] = a[4 * j]; w3[2] = a[4 * k];
    if (V) for (let q = 0; q < 3; q++) { V[q] = R[3 * i + q]; V[3 + q] = R[3 * j + q]; V[6 + q] = R[3 * k + q]; }
  }
  /* inverse of a 3x3; returns the determinant (0 = singular, out untouched) */
  D.inv3 = function (a, out) {
    const c0 = a[4] * a[8] - a[5] * a[7], c1 = a[5] * a[6] - a[3] * a[8], c2 = a[3] * a[7] - a[4] * a[6], det = a[0] * c0 + a[1] * c1 + a[2] * c2;
    if (det === 0) return 0;
    const g = 1 / det, a0 = a[0], a1 = a[1], a2 = a[2], a3 = a[3], a4 = a[4], a5 = a[5], a6 = a[6], a7 = a[7], a8 = a[8];
    out[0] = c0 * g; out[1] = (a2 * a7 - a1 * a8) * g; out[2] = (a1 * a5 - a2 * a4) * g; out[3] = c1 * g; out[4] = (a0 * a8 - a2 * a6) * g; out[5] = (a2 * a3 - a0 * a5) * g; out[6] = c2 * g; out[7] = (a1 * a6 - a0 * a7) * g; out[8] = (a0 * a4 - a1 * a3) * g;
    return det;
  };
  /* LU with partial pivoting on a copy. {lu, p, det, ok} */
  D.lu = function (A, n) {
    const a = Float64Array.from(A), p = Int32Array.from({ length: n }, (_, i) => i);
    let det = 1, ok = true;
    for (let k = 0; k < n; k++) {
      let m = k; for (let i = k + 1; i < n; i++) if (Math.abs(a[i * n + k]) > Math.abs(a[m * n + k])) m = i;
      const d = a[m * n + k];
      if (d === 0 || d !== d) { ok = false; det = 0; break; }
      if (m !== k) { for (let j = 0; j < n; j++) { const t = a[k * n + j]; a[k * n + j] = a[m * n + j]; a[m * n + j] = t; } const t = p[k]; p[k] = p[m]; p[m] = t; det = -det; }
      det *= d;
      for (let i = k + 1; i < n; i++) { const f = (a[i * n + k] /= d); if (f) for (let j = k + 1; j < n; j++) a[i * n + j] -= f * a[k * n + j]; }
    }
    return { lu: a, p, det, ok, n };
  };
  D.luSolve = function (f, b) {
    const { lu, p, n } = f, x = new Float64Array(n);
    for (let i = 0; i < n; i++) { let s = b[p[i]]; for (let j = 0; j < i; j++) s -= lu[i * n + j] * x[j]; x[i] = s; }
    for (let i = n - 1; i >= 0; i--) { let s = x[i]; for (let j = i + 1; j < n; j++) s -= lu[i * n + j] * x[j]; x[i] = s / lu[i * n + i]; }
    return x;
  };
  /* x with A x = b for a general n*n matrix; null when singular */
  D.solve = (A, b, n) => { n = n || b.length; const f = D.lu(A, n); return f.ok ? D.luSolve(f, b) : null; };
  /* full inverse; null when singular */
  D.inverse = D.inv = function (A, n) {
    const f = D.lu(A, n);
    if (!f.ok) return null;
    const out = new Float64Array(n * n), e = new Float64Array(n);
    for (let j = 0; j < n; j++) { e.fill(0); e[j] = 1; const x = D.luSolve(f, e); for (let i = 0; i < n; i++) out[i * n + j] = x[i]; }
    return out;
  };
  /* cyclic Jacobi for small symmetric matrices: {w rising, V} with eigenvector k in column k of V */
  D.jacobi = function (A, n) {
    const a = Float64Array.from(A), V = new Float64Array(n * n);
    for (let i = 0; i < n; i++) V[i * n + i] = 1;
    for (let sweep = 0; sweep < 60; sweep++) {
      let off = 0, dg = 0;
      for (let i = 0; i < n; i++) { dg += a[i * n + i] ** 2; for (let j = 0; j < i; j++) off += a[i * n + j] ** 2; }
      if (off <= 1e-32 * dg || off === 0) break;
      for (let p = 0; p < n; p++) for (let q = p + 1; q < n; q++) {
        const g = a[p * n + q]; if (g === 0) continue;
        const th = (a[q * n + q] - a[p * n + p]) / (2 * g), t = (th >= 0 ? 1 : -1) / (Math.abs(th) + Math.sqrt(th * th + 1)), c = 1 / Math.sqrt(t * t + 1), s = t * c;
        for (let k = 0; k < n; k++) { const x = a[k * n + p], y = a[k * n + q]; a[k * n + p] = c * x - s * y; a[k * n + q] = s * x + c * y; }
        for (let k = 0; k < n; k++) { const x = a[p * n + k], y = a[q * n + k]; a[p * n + k] = c * x - s * y; a[q * n + k] = s * x + c * y; }
        a[p * n + q] = a[q * n + p] = 0;
        for (let k = 0; k < n; k++) { const x = V[k * n + p], y = V[k * n + q]; V[k * n + p] = c * x - s * y; V[k * n + q] = s * x + c * y; }
      }
    }
    return sortEig(Float64Array.from({ length: n }, (_, i) => a[i * n + i]), V, n);
  };
  function sortEig(w, V, n) {
    const o = Array.from({ length: n }, (_, i) => i).sort((a, b) => w[a] - w[b]), W = new Float64Array(n), U = new Float64Array(n * n);
    o.forEach((k, j) => { W[j] = w[k]; for (let i = 0; i < n; i++) U[i * n + j] = V[i * n + k]; });
    return { w: W, V: U };
  }
  /* symmetric eigenproblem of any moderate size (Householder to tridiagonal, then implicit QL). Same output as jacobi. */
  D.eigSym = function (A, n) {
    if (n <= 8) return D.jacobi(A, n);
    const a = Float64Array.from(A), d = new Float64Array(n), e = new Float64Array(n), v = new Float64Array(n), p = new Float64Array(n), Q = new Float64Array(n * n), hs = [];
    for (let k = 0; k < n - 2; k++) {
      let s = 0; for (let i = k + 1; i < n; i++) s += a[i * n + k] ** 2;
      const x0 = a[(k + 1) * n + k], al = x0 > 0 ? -Math.sqrt(s) : Math.sqrt(s);
      d[k] = a[k * n + k]; e[k] = al;
      if (s - x0 * x0 <= 1e-300) { e[k] = x0; hs.push(null); continue; }
      for (let i = k + 1; i < n; i++) v[i] = a[i * n + k];
      v[k + 1] -= al;
      const be = 1 / (s - x0 * al); // 2 / v'v
      let kk = 0;
      for (let i = k + 1; i < n; i++) { let t = 0; const r = i * n; for (let j = k + 1; j < n; j++) t += a[r + j] * v[j]; p[i] = be * t; kk += p[i] * v[i]; }
      kk *= be / 2;
      for (let i = k + 1; i < n; i++) p[i] -= kk * v[i];
      for (let i = k + 1; i < n; i++) { const r = i * n, vi = v[i], pi = p[i]; for (let j = k + 1; j < n; j++) a[r + j] -= vi * p[j] + pi * v[j]; }
      hs.push([be, v.slice(k + 1)]);
    }
    d[n - 2] = a[(n - 2) * n + n - 2]; d[n - 1] = a[n * n - 1]; e[n - 2] = a[(n - 1) * n + n - 2];
    for (let i = 0; i < n; i++) Q[i * n + i] = 1;
    // Q is kept transposed (rows = vectors) so the rotations below run along memory
    for (let k = n - 3; k >= 0; k--) { if (!hs[k]) continue; const [be, u] = hs[k]; for (let j = k + 1; j < n; j++) { let t = 0; for (let i = 0; i < u.length; i++) t += u[i] * Q[j * n + k + 1 + i]; t *= be; for (let i = 0; i < u.length; i++) Q[j * n + k + 1 + i] -= t * u[i]; } }
    for (let l = 0; l < n; l++) {
      for (let it = 0; it < 80; it++) {
        let m = l;
        for (; m < n - 1; m++) if (Math.abs(e[m]) <= 2.3e-16 * (Math.abs(d[m]) + Math.abs(d[m + 1]))) break;
        if (m === l) break;
        let g = (d[l + 1] - d[l]) / (2 * e[l]), r = Math.hypot(g, 1);
        g = d[m] - d[l] + e[l] / (g + (g >= 0 ? r : -r));
        let s = 1, c = 1, q = 0, i = m - 1;
        for (; i >= l; i--) {
          let f = s * e[i]; const b = c * e[i];
          r = Math.hypot(f, g); e[i + 1] = r;
          if (r === 0) { d[i + 1] -= q; e[m] = 0; break; }
          s = f / r; c = g / r; g = d[i + 1] - q; r = (d[i] - g) * s + 2 * c * b; q = s * r; d[i + 1] = g + q; g = c * r - b;
          const x = i * n, y = x + n;
          for (let k = 0; k < n; k++) { f = Q[y + k]; Q[y + k] = s * Q[x + k] + c * f; Q[x + k] = c * Q[x + k] - s * f; }
        }
        if (r === 0 && i >= l) continue;
        d[l] -= q; e[l] = g; e[m] = 0;
      }
    }
    const T = new Float64Array(n * n);
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) T[j * n + i] = Q[i * n + j];
    return sortEig(d, T, n);
  };

  /* the desktop app: Electron gives its workers require(), and the engine lies next to the app (desktop/native/index.js) */
  if (typeof require === 'function' && typeof process === 'object' && process.versions && (process.versions.electron || process.env.CRIBWORK_NATIVE)) {
    const path = require('path'), at = [globalThis.CRIBWORK_NATIVE, process.env.CRIBWORK_NATIVE], here = globalThis.TR_JS || globalThis.TR_BASE || '';
    if (process.resourcesPath) for (const d of ['native', 'app/desktop/native', 'app.asar/desktop/native', 'app.asar.unpacked/desktop/native']) at.push(path.join(process.resourcesPath, d));
    if (/^file:/.test(here)) at.push(path.join(require('url').fileURLToPath(here), '..', 'desktop', 'native'));
    for (const d of at) if (d && !TR.native) try { require(path.join(d, 'index.js')).attach(TR); } catch (e) { la.note = String(e); }
  }
  if (TR.native) la.use('native');
})();
