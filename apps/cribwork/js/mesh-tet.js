/* Cribwork volume mesher: fills a closed triangle skin with tetrahedra.
   Steps
   1. Delaunay mesh of the skin's points inside a big box (cavity insertion; validity rests on an exact orientation test).
   2. Bring back every skin edge and triangle: swap skin diagonals on flat spots, local flips, and as a last resort new
      points on the skin (allowed, because the skin triangles are simply divided with it). Splitting at the crossing
      points ends after finitely many steps, so this only fails when the skin cuts through itself.
   3. Mark inside and outside from the skin's orientation.
   4. Insert interior points along edges that are longer than the size field allows.
   5. Improve: edge removal, 2-3 flips, skin diagonal swaps, smoothing, collapses, aimed at the worst elements first.
   Published methods used: Bowyer-Watson insertion, Shewchuk's expansion arithmetic, boundary recovery after George,
   Klincsek's polygon triangulation for edge removal, hill-climbing improvement after Freitag/Ollivier-Gooch and Klingner/Shewchuk. */
(function () {
  'use strict';
  const TR = globalThis.TR, MT = (TR.mtet = {});
  const { sqrt, abs, max, min, hypot, round, floor } = Math;

  /* ================= exact sign of a 3x3 determinant of point differences ================= */
  const SPL = 134217729;
  let hi = 0, lo = 0; // results of the two-term operations
  const tSum = (a, b) => { hi = a + b; const bv = hi - a; lo = a - (hi - bv) + (b - bv); };
  const tMul = (a, b) => { hi = a * b; let c = SPL * a; const ah = c - (c - a), al = a - ah; c = SPL * b; const bh = c - (c - b), bl = b - bh; lo = al * bl - (hi - ah * bh - al * bh - ah * bl); };
  /* expansions are arrays of doubles, smallest first, exact sum = value */
  function eAdd(e, f) {
    const h = []; let i = 0, j = 0, q; const n = e.length, m = f.length;
    if (!n) return f; if (!m) return e;
    q = abs(e[0]) < abs(f[0]) ? e[i++] : f[j++];
    while (i < n || j < m) { const x = j >= m || (i < n && abs(e[i]) < abs(f[j])) ? e[i++] : f[j++]; tSum(q, x); q = hi; if (lo) h.push(lo); }
    if (q) h.push(q); return h;
  }
  function eScale(e, b) { const h = []; if (!e.length || !b) return h; tMul(e[0], b); let q = hi; if (lo) h.push(lo); for (let i = 1; i < e.length; i++) { tMul(e[i], b); const t1 = hi, t0 = lo; tSum(q, t0); if (lo) h.push(lo); const s = hi; tSum(t1, s); if (lo) h.push(lo); q = hi; } if (q) h.push(q); return h; }
  const eMul = (e, f) => { let r = []; for (const b of f) r = eAdd(r, eScale(e, b)); return r; };
  const eNeg = (e) => e.map((x) => -x);
  const eDiff = (a, b) => { tSum(a, -b); return lo ? [lo, hi] : hi ? [hi] : []; };
  const eSign = (e) => (e.length ? Math.sign(e[e.length - 1]) : 0);
  function orientExact(ax, ay, az, bx, by, bz, cx, cy, cz, dx, dy, dz) {
    const ux = eDiff(bx, ax), uy = eDiff(by, ay), uz = eDiff(bz, az), vx = eDiff(cx, ax), vy = eDiff(cy, ay), vz = eDiff(cz, az), wx = eDiff(dx, ax), wy = eDiff(dy, ay), wz = eDiff(dz, az);
    const m = (p, q, r, s) => eAdd(eMul(p, q), eNeg(eMul(r, s)));
    return eSign(eAdd(eAdd(eMul(ux, m(vy, wz, vz, wy)), eMul(uy, m(vz, wx, vx, wz))), eMul(uz, m(vx, wy, vy, wx))));
  }
  MT.stats = { exact: 0 };
  /* (b-a)x(c-a).(d-a), sign always right */
  function orient(ax, ay, az, bx, by, bz, cx, cy, cz, dx, dy, dz) {
    const ux = bx - ax, uy = by - ay, uz = bz - az, vx = cx - ax, vy = cy - ay, vz = cz - az, wx = dx - ax, wy = dy - ay, wz = dz - az;
    const p = vy * wz, q = vz * wy, r = vz * wx, s = vx * wz, t = vx * wy, o = vy * wx, det = ux * (p - q) + uy * (r - s) + uz * (t - o);
    const err = 1e-15 * ((abs(p) + abs(q)) * abs(ux) + (abs(r) + abs(s)) * abs(uy) + (abs(t) + abs(o)) * abs(uz));
    if (det > err || -det > err) return det; if (err === 0) return 0;
    MT.stats.exact++; return 1e-300 * orientExact(ax, ay, az, bx, by, bz, cx, cy, cz, dx, dy, dz);
  }
  MT.orient = orient;

  /* face f is opposite corner f; its corners are listed so that corner f is on the positive side */
  const FV = [[1, 3, 2], [0, 2, 3], [0, 3, 1], [0, 1, 2]], F0 = [1, 0, 0, 0], F1 = [3, 2, 3, 1], F2 = [2, 3, 1, 2];
  const EV = [[0, 1], [1, 2], [2, 0], [0, 3], [1, 3], [2, 3]];

  class Tets {
    constructor(np) {
      const cap = max(64, np * 8); this.capT = cap; this.capV = max(64, np * 2 + 16);
      this.tv = new Int32Array(4 * cap).fill(-1); this.tn = new Int32Array(4 * cap).fill(-1); this.tg = new Int32Array(4 * cap).fill(-1); this.mark = new Int32Array(cap); this.reg = new Int8Array(cap); this.age = new Int32Array(cap); this.now = 0;
      this.nt = 0; this.free = []; this.live = 0; this.P = new Float64Array(3 * this.capV); this.H = new Float64Array(this.capV); this.v2t = new Int32Array(this.capV).fill(-1); this.vm = new Int32Array(this.capV); this.nv = 0;
      this.stamp = 0; this.vs = 0; this.last = 0; this.seed = 12345; this.lockE = null; this.lockF = null; this.q = volLen;
    }
    rnd() { this.seed = (this.seed * 1103515245 + 12345) & 0x7fffffff; return this.seed; }
    addV(x, y, z, h) {
      if (this.nv === this.capV) { const c = (this.capV *= 2); const g = (A, T, k) => { const B = new T(k * c); B.set(A); return B; }; this.P = g(this.P, Float64Array, 3); this.H = g(this.H, Float64Array, 1); const o = this.v2t.length; this.v2t = g(this.v2t, Int32Array, 1); this.v2t.fill(-1, o); this.vm = g(this.vm, Int32Array, 1); }
      const v = this.nv++; this.P[3 * v] = x; this.P[3 * v + 1] = y; this.P[3 * v + 2] = z; this.H[v] = h || 0; this.v2t[v] = -1; return v;
    }
    newT(a, b, c, d, r) {
      let t; if (this.free.length) t = this.free.pop();
      else {
        if (this.nt === this.capT) { const c2 = (this.capT *= 2); const g = (A, T, k, f) => { const B = new T(k * c2); B.set(A); if (f) B.fill(f, A.length); return B; }; this.tv = g(this.tv, Int32Array, 4, -1); this.tn = g(this.tn, Int32Array, 4, -1); this.tg = g(this.tg, Int32Array, 4, -1); this.mark = g(this.mark, Int32Array, 1); this.reg = g(this.reg, Int8Array, 1); this.age = g(this.age, Int32Array, 1); }
        t = this.nt++;
      }
      const o = 4 * t, tv = this.tv; tv[o] = a; tv[o + 1] = b; tv[o + 2] = c; tv[o + 3] = d; this.tn[o] = this.tn[o + 1] = this.tn[o + 2] = this.tn[o + 3] = -1; this.tg[o] = this.tg[o + 1] = this.tg[o + 2] = this.tg[o + 3] = -1; this.reg[t] = r; this.mark[t] = 0; this.age[t] = this.now;
      const w = this.v2t; w[a] = w[b] = w[c] = w[d] = t; this.live++; return t;
    }
    delT(t) { this.tv[4 * t] = -1; this.free.push(t); this.live--; }
    ori(a, b, c, d) { const P = this.P; a *= 3; b *= 3; c *= 3; d *= 3; return orient(P[a], P[a + 1], P[a + 2], P[b], P[b + 1], P[b + 2], P[c], P[c + 1], P[c + 2], P[d], P[d + 1], P[d + 2]); }
    /* > 0 when point e is inside the sphere through a tet's corners; near-ties count as outside */
    inSphere(t, e) {
      const P = this.P, tv = this.tv, o = 4 * t, a = 3 * tv[o], b = 3 * tv[o + 1], c = 3 * tv[o + 2], d = 3 * tv[o + 3]; e *= 3; const ex = P[e], ey = P[e + 1], ez = P[e + 2];
      const ax = P[a] - ex, ay = P[a + 1] - ey, az = P[a + 2] - ez, bx = P[b] - ex, by = P[b + 1] - ey, bz = P[b + 2] - ez, cx = P[c] - ex, cy = P[c + 1] - ey, cz = P[c + 2] - ez, dx = P[d] - ex, dy = P[d + 1] - ey, dz = P[d + 2] - ez;
      const ab = ax * by - bx * ay, bc = bx * cy - cx * by, cd = cx * dy - dx * cy, da = dx * ay - ax * dy, ac = ax * cy - cx * ay, bd = bx * dy - dx * by;
      const la = ax * ax + ay * ay + az * az, lb = bx * bx + by * by + bz * bz, lc = cx * cx + cy * cy + cz * cz, ld = dx * dx + dy * dy + dz * dz;
      const s1 = ld * (az * bc - bz * ac + cz * ab), s2 = lc * (dz * ab + az * bd + bz * da), s3 = lb * (cz * da + dz * ac + az * cd), s4 = la * (bz * cd - cz * bd + dz * bc), det = s2 - s1 + (s4 - s3);
      return det > 1e-14 * (abs(s1) + abs(s2) + abs(s3) + abs(s4)) ? det : 0;
    }
    /* big box around everything */
    box(b, pad) {
      const lo3 = [0, 1, 2].map((k) => b[k] - pad), hi3 = [0, 1, 2].map((k) => b[3 + k] + pad), c = []; for (let i = 0; i < 8; i++) c.push(this.addV(i & 1 ? hi3[0] : lo3[0], i & 2 ? hi3[1] : lo3[1], i & 4 ? hi3[2] : lo3[2]));
      const T = [[0, 1, 3, 7], [0, 3, 2, 7], [0, 2, 6, 7], [0, 6, 4, 7], [0, 4, 5, 7], [0, 5, 1, 7]].map((q) => { const v = q.map((i) => c[i]); return this.newT(v[0], v[1], v[2], v[3], 0); });
      this.linkAll(T);
    }
    linkAll(list) {
      const m = new Map(), N = this.nv;
      for (const t of list) for (let f = 0; f < 4; f++) { const v = FV[f].map((i) => this.tv[4 * t + i]).sort((p, q) => p - q), k = (v[0] * N + v[1]) * N + v[2], u = m.get(k); if (u === undefined) m.set(k, 4 * t + f); else { this.tn[4 * t + f] = u; this.tn[u] = 4 * t + f; m.delete(k); } }
      return m;
    }
    /* walk to the tet that holds vertex v */
    locate(v, t) {
      const tv = this.tv, tn = this.tn; if (t == null || t < 0 || tv[4 * t] < 0) t = this.last; if (tv[4 * t] < 0) for (t = 0; tv[4 * t] < 0; t++);
      let from = -1; const lim = 200 + 4 * Math.cbrt(this.live) * 20;
      for (let n = 0; n < lim; n++) {
        const o = 4 * t, r = this.rnd() >> 8; let go = -1;
        for (let k = 0; k < 4; k++) { const f = (r + k) & 3; if (tn[o + f] >= 0 && tn[o + f] >> 2 === from) continue; if (this.ori(tv[o + F0[f]], tv[o + F1[f]], tv[o + F2[f]], v) < 0) { go = tn[o + f]; if (go < 0) return -1; break; } }
        if (go < 0) { this.last = t; return t; } from = t; t = go >> 2;
      }
      for (t = 0; t < this.nt; t++) if (tv[4 * t] >= 0) { let ok = true; for (let f = 0; f < 4 && ok; f++) ok = this.ori(tv[4 * t + F0[f]], tv[4 * t + F1[f]], tv[4 * t + F2[f]], v) >= 0; if (ok) return (this.last = t); }
      return -1;
    }
    /* put vertex v into the mesh. t0: a tet that holds it (or -1 to search). o.ring: tets that must go (an edge being split);
       o.plain: only split, no Delaunay cavity; o.test(cavity faces): may refuse. Returns true when done. */
    insert(v, t0, o) {
      o = o || {}; const tv = this.tv, tn = this.tn, mark = this.mark; let t = t0 >= 0 ? t0 : this.locate(v, -1); if (t < 0) return false;
      const S = (this.stamp += 3), B = S + 1, cav = []; // mark: S = in cavity, B = holds v and must go
      if (o.ring) for (const r of o.ring) { mark[r] = B; cav.push(r); } else { mark[t] = B; cav.push(t); }
      for (let i = 0; i < cav.length; i++) {
        t = cav[i]; const oo = 4 * t;
        for (let f = 0; f < 4; f++) {
          const n = tn[oo + f]; if (n < 0) continue; const u = n >> 2; if (mark[u] >= S) continue;
          if (mark[t] === B && !o.ring && this.ori(tv[oo + F0[f]], tv[oo + F1[f]], tv[oo + F2[f]], v) === 0) { if (this.tg[oo + f] >= 0) return false; mark[u] = B; cav.push(u); continue; }
          if (o.plain || this.tg[oo + f] >= 0) continue;
          if (this.inSphere(u, v) > 0) { mark[u] = S; cav.push(u); }
        }
      }
      /* the cavity has to be visible from v, may not swallow a vertex, and may not lose anything that is locked */
      const locks = this.lockE;
      for (let guard = 0; ; guard++) {
        let ch = false; const vs = ++this.vs, vm = this.vm;
        for (const c of cav) if (mark[c] >= S) for (let f = 0; f < 4; f++) {
          const oo = 4 * c, n = tn[oo + f]; if (n >= 0 && mark[n >> 2] >= S) continue;
          const a = tv[oo + F0[f]], b = tv[oo + F1[f]], d = tv[oo + F2[f]];
          if (!(this.ori(a, b, d, v) > 0)) { if (mark[c] === B) return false; mark[c] = 0; ch = true; break; }
          vm[a] = vm[b] = vm[d] = vs;
        }
        if (!ch) for (const c of cav) if (mark[c] === S) { const oo = 4 * c; if (vm[tv[oo]] !== vs || vm[tv[oo + 1]] !== vs || vm[tv[oo + 2]] !== vs || vm[tv[oo + 3]] !== vs) { mark[c] = 0; ch = true; break; } }
        if (!ch && locks) ch = this.guardLocks(cav, S, B);
        if (ch === null) return false;
        if (!ch) break; if (guard > 400) return false;
      }
      const faces = [], edgeAt = this.edgeAt || (this.edgeAt = new Map()); edgeAt.clear();
      for (const c of cav) if (mark[c] >= S) for (let f = 0; f < 4; f++) { const n = tn[4 * c + f]; if (n < 0 || mark[n >> 2] < S) faces.push(4 * c + f); }
      if (o.test && !o.test(faces)) { for (const c of cav) mark[c] = 0; return false; }
      const N = this.nv, made = [], reg = this.reg[cav[0]];
      const F = faces.map((q) => { const c = q & ~3, f = q & 3; return [tv[c + F0[f]], tv[c + F1[f]], tv[c + F2[f]], tn[q], this.tg[q], this.reg[q >> 2]]; });
      for (const c of cav) if (mark[c] >= S) { mark[c] = 0; this.delT(c); }
      for (const [a, b, c, n, g, rg] of F) {
        const u = this.newT(a, b, c, v, rg == null ? reg : rg), oo = 4 * u; made.push(u); this.tg[oo + 3] = g; this.tn[oo + 3] = n; if (n >= 0) this.tn[n] = oo + 3;
        for (const [f, p, q] of [[2, a, b], [0, b, c], [1, c, a]]) { const k = p < q ? p * N + q : q * N + p, w = edgeAt.get(k); if (w === undefined) edgeAt.set(k, oo + f); else { this.tn[oo + f] = w; this.tn[w] = oo + f; } }
      }
      this.last = made[0]; this.made = made; return true;
    }
    guardLocks(cav, S, B) {
      const { mark, tv, tn } = this, N = this.kN, on = new Set(); let hit = -1;
      for (const c of cav) if (mark[c] >= S) for (let f = 0; f < 4; f++) {
        const oo = 4 * c, n = tn[oo + f], a = tv[oo + F0[f]], b = tv[oo + F1[f]], d = tv[oo + F2[f]];
        if (n < 0 || mark[n >> 2] < S) { on.add(ekey(a, b, N)); on.add(ekey(b, d, N)); on.add(ekey(d, a, N)); }
        else if (this.lockF.size && this.lockF.has(fkey(a, b, d, N))) { if (mark[c] === S) { mark[c] = 0; return true; } if (mark[n >> 2] === S) { mark[n >> 2] = 0; return true; } hit = 1; }
      }
      if (hit > 0) return null;
      for (const c of cav) if (mark[c] >= S) for (let e = 0; e < 6; e++) { const k = ekey(tv[4 * c + EV[e][0]], tv[4 * c + EV[e][1]], N); if (this.lockE.has(k) && !on.has(k)) { if (mark[c] === S) { mark[c] = 0; return true; } hit = 1; } }
      if (hit > 0) { // only must-go tets hold it: some other tet round it would have helped, so give up unless one is optional
        return null;
      }
      return false;
    }
    /* any tet with edge ab, or -1 */
    edgeTet(a, b) {
      const { tv, tn, mark } = this; let t = this.v2t[a]; if (t < 0) return -1; const S = (this.stamp += 3), st = this.stk || (this.stk = []); st.length = 0; st.push(t); mark[t] = S;
      while (st.length) { t = st.pop(); const o = 4 * t; let ia = -1; for (let i = 0; i < 4; i++) { const v = tv[o + i]; if (v === b) return t; if (v === a) ia = i; } for (let f = 0; f < 4; f++) if (f !== ia) { const n = tn[o + f]; if (n >= 0 && mark[n >> 2] !== S) { mark[n >> 2] = S; st.push(n >> 2); } } }
      return -1;
    }
    /* all tets that touch vertex a */
    star(a) {
      const { tv, tn, mark } = this, t0 = this.v2t[a]; if (t0 < 0) return []; const S = (this.stamp += 3), L = [t0]; mark[t0] = S;
      for (let i = 0; i < L.length; i++) { const o = 4 * L[i]; for (let f = 0; f < 4; f++) if (tv[o + f] !== a) { const n = tn[o + f]; if (n >= 0 && mark[n >> 2] !== S) { mark[n >> 2] = S; L.push(n >> 2); } } }
      return L;
    }
    faceTet(a, b, c) { let t = this.edgeTet(a, b); if (t < 0) return -1; const R = this.ring(t, a, b); const i = R.v.indexOf(c); return i < 0 ? -1 : R.t[i < R.t.length ? i : i - 1]; }
    /* tets round edge ab in order. v[i], v[i+1] are the other corners of t[i], with (a, b, v[i], v[i+1]) positive.
       closed: v has as many entries as t; open (edge on the outer skin): one more */
    ring(t0, a, b) {
      const { tv, tn } = this, T = [], V = [], put = (t) => { const o = 4 * t; let ia = 0, ib = 0; for (let i = 0; i < 4; i++) { if (tv[o + i] === a) ia = i; else if (tv[o + i] === b) ib = i; } const r = REST[ia * 4 + ib]; return r; }; // r = [i, j] with (a,b,i,j) positive
      let t = t0;
      /* go backwards to the skin first */
      for (let n = 0; n < 1000; n++) { const r = put(t), k = tn[4 * t + r[1]]; if (k < 0) break; t = k >> 2; if (t === t0) break; }
      const first = t;
      for (let n = 0; n < 1000; n++) { const r = put(t), o = 4 * t; T.push(t); V.push(tv[o + r[0]]); const k = tn[o + r[0]]; if (k < 0) { V.push(tv[o + r[1]]); return { t: T, v: V, closed: false }; } t = k >> 2; if (t === first) break; }
      return { t: T, v: V, closed: true };
    }
    /* swap a group of tets for another group that fills the same space. tags: Map(face key -> tag) for new skin faces */
    replace(old, neu, reg, newTags) {
      const { tv, tn, tg } = this, ks = [], ns = [], gs = [], os = this.stamp += 3, mark = this.mark;
      for (const t of old) mark[t] = os;
      for (const t of old) for (let f = 0; f < 4; f++) { const o = 4 * t, n = tn[o + f]; if (n >= 0 && mark[n >> 2] === os) continue; ks.push(tv[o + F0[f]], tv[o + F1[f]], tv[o + F2[f]]); ns.push(n); gs.push(tg[o + f]); }
      for (const t of old) { mark[t] = 0; this.delT(t); }
      const made = neu.map((q) => this.newT(q[0], q[1], q[2], q[3], reg)), open = [];
      for (const t of made) for (let f = 0; f < 4; f++) {
        const o = 4 * t, a = this.tv[o + F0[f]], b = this.tv[o + F1[f]], c = this.tv[o + F2[f]]; let hit = false;
        for (let i = 0; i < ns.length; i++) { const p = ks[3 * i], q = ks[3 * i + 1], r = ks[3 * i + 2]; if (p >= 0 && (p === a || q === a || r === a) && (p === b || q === b || r === b) && (p === c || q === c || r === c)) { this.tn[o + f] = ns[i]; this.tg[o + f] = gs[i]; if (ns[i] >= 0) this.tn[ns[i]] = o + f; ks[3 * i] = -1; hit = true; break; } }
        if (hit) continue;
        for (let i = 0; i < open.length; i++) { const [w, p, q, r] = open[i]; if ((p === a || q === a || r === a) && (p === b || q === b || r === b) && (p === c || q === c || r === c)) { this.tn[o + f] = w; this.tn[w] = o + f; open[i] = open[open.length - 1]; open.pop(); hit = true; break; } }
        if (!hit) open.push([o + f, a, b, c]);
      }
      /* an old border face nobody took: the space next to it is gone, so its neighbour is on the skin now */
      for (let i = 0; i < ns.length; i++) if (ks[3 * i] >= 0 && ns[i] >= 0) { this.tn[ns[i]] = -1; if (newTags) this.tg[ns[i]] = newTags(ks[3 * i], ks[3 * i + 1], ks[3 * i + 2]); for (let c = 0; c < 3; c++) this.v2t[ks[3 * i + c]] = ns[i] >> 2; }
      if (newTags) for (const [w, a, b, c] of open) this.tg[w] = newTags(a, b, c);
      this.made = made; return made;
    }
    /* best way to fill the ring polygon after taking edge ab out: new tets, or null when nothing beats qMin.
       bad(p, q): true for a diagonal that may not be made */
    unedge(R, a, b, qMin, bad, exact) {
      const v = R.v, n = v.length; if (n < 3 || n > 11) return null;
      const Q = DPQ, K = DPK, qf = this.q; let any = false;
      for (let i = 0; i + 1 < n; i++) Q[i * 12 + i + 1] = Infinity;
      for (let d = 2; d < n; d++) for (let i = 0; i + d < n; i++) {
        const j = i + d; let best = -Infinity, bk = -1;
        if (!(bad && d < n - 1 && bad(v[i], v[j]))) for (let k = i + 1; k < j; k++) {
          const s = min(Q[i * 12 + k], Q[k * 12 + j]); if (s <= best || s <= qMin) continue;
          let w = qf(this.P, v[i], v[k], v[j], b); if (w <= best || w <= qMin) continue; w = min(w, qf(this.P, v[i], v[j], v[k], a), s); if (w <= best || w <= qMin) continue;
          if (exact && !(this.ori(v[i], v[k], v[j], b) > 0 && this.ori(v[i], v[j], v[k], a) > 0)) continue;
          best = w; bk = k;
        }
        Q[i * 12 + j] = best; K[i * 12 + j] = bk; if (bk >= 0) any = true;
      }
      if (!any || K[n - 1] < 0 || !(Q[n - 1] > qMin)) return null;
      const out = [], st = [[0, n - 1]]; while (st.length) { const [i, j] = st.pop(); if (j - i < 2) continue; const k = K[i * 12 + j]; out.push([v[i], v[k], v[j], b], [v[i], v[j], v[k], a]); st.push([i, k], [k, j]); }
      out.q = Q[n - 1]; return out;
    }
    /* 2-3 flip data for face f of t: the three new tets or null */
    unface(t, f, qMin, exact) {
      const { tv, tn } = this, o = 4 * t, n = tn[o + f]; if (n < 0 || this.tg[o + f] >= 0) return null;
      const a = tv[o + F0[f]], b = tv[o + F1[f]], c = tv[o + F2[f]], p = tv[o + f], u = n >> 2, w = tv[4 * u + (n & 3)], q = this.q; let m = Infinity; const out = [[a, b, w, p], [b, c, w, p], [c, a, w, p]];
      for (const x of out) { const s = q(this.P, x[0], x[1], x[2], x[3]); if (!(s > qMin)) return null; if (exact && !(this.ori(x[0], x[1], x[2], x[3]) > 0)) return null; m = min(m, s); }
      out.q = m; out.u = u; return out;
    }
  }
  const ekey = (a, b, N) => (a < b ? a * N + b : b * N + a);
  const fkey = (a, b, c, N) => { if (a > b) { const t = a; a = b; b = t; } if (b > c) { const t = b; b = c; c = t; } if (a > b) { const t = a; a = b; b = t; } return (a * N + b) * N + c; };
  /* the two corners besides i, j in the order that makes (i, j, k, l) an even arrangement */
  const REST = (() => { const R = []; const even = (p) => { let s = 1; for (let i = 0; i < 4; i++) for (let j = i + 1; j < 4; j++) if (p[i] > p[j]) s = -s; return s > 0; }; for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) { if (i === j) { R.push([0, 0]); continue; } const [k, l] = [0, 1, 2, 3].filter((q) => q !== i && q !== j); R.push(even([i, j, k, l]) ? [k, l] : [l, k]); } return R; })();
  const DPQ = new Float64Array(144), DPK = new Int32Array(144);
  MT.Tets = Tets;

  /* ================= element quality, 1 = regular, <= 0 = flat or inside out ================= */
  /* volume against edge lengths: cheap and smooth */
  function volLen(P, a, b, c, d) {
    a *= 3; b *= 3; c *= 3; d *= 3; const ax = P[a], ay = P[a + 1], az = P[a + 2], ux = P[b] - ax, uy = P[b + 1] - ay, uz = P[b + 2] - az, vx = P[c] - ax, vy = P[c + 1] - ay, vz = P[c + 2] - az, wx = P[d] - ax, wy = P[d + 1] - ay, wz = P[d + 2] - az;
    const det = ux * (vy * wz - vz * wy) + uy * (vz * wx - vx * wz) + uz * (vx * wy - vy * wx);
    const p = ux - vx, q = uy - vy, r = uz - vz, s = ux - wx, t = uy - wy, o = uz - wz, e = vx - wx, f = vy - wy, g = vz - wz;
    const l = (ux * ux + uy * uy + uz * uz + vx * vx + vy * vy + vz * vz + wx * wx + wy * wy + wz * wz + p * p + q * q + r * r + s * s + t * t + o * o + e * e + f * f + g * g) / 6;
    return (1.4142135623730951 * det) / (l * sqrt(l));
  }
  /* smallest sine of the six dihedral angles (scaled so a regular tet gives 1), negative when inside out */
  function minSine(P, a, b, c, d) {
    a *= 3; b *= 3; c *= 3; d *= 3; const ax = P[a], ay = P[a + 1], az = P[a + 2], ux = P[b] - ax, uy = P[b + 1] - ay, uz = P[b + 2] - az, vx = P[c] - ax, vy = P[c + 1] - ay, vz = P[c + 2] - az, wx = P[d] - ax, wy = P[d + 1] - ay, wz = P[d + 2] - az;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, det = nx * wx + ny * wy + nz * wz;
    const mx = vy * wz - vz * wy, my = vz * wx - vx * wz, mz = vx * wy - vy * wx, kx = wy * uz - wz * uy, ky = wz * ux - wx * uz, kz = wx * uy - wy * ux;
    const px = vx - ux, py = vy - uy, pz = vz - uz, qx = wx - ux, qy = wy - uy, qz = wz - uz, rx = wx - vx, ry = wy - vy, rz = wz - vz, jx = py * qz - pz * qy, jy = pz * qx - px * qz, jz = px * qy - py * qx;
    const Ad = nx * nx + ny * ny + nz * nz, Ab = mx * mx + my * my + mz * mz, Ac = kx * kx + ky * ky + kz * kz, Aa = jx * jx + jy * jy + jz * jz; // squared, twice the area
    const m = min((ux * ux + uy * uy + uz * uz) / (Ad * Ac), (vx * vx + vy * vy + vz * vz) / (Ad * Ab), (wx * wx + wy * wy + wz * wz) / (Ab * Ac), (px * px + py * py + pz * pz) / (Ad * Aa), (qx * qx + qy * qy + qz * qz) / (Ac * Aa), (rx * rx + ry * ry + rz * rz) / (Ab * Aa));
    return m > 0 && m < Infinity ? (det * sqrt(m)) / 0.9428090415820634 : -1;
  }
  /* smallest and largest dihedral angle in degrees */
  function dihedral(P, a, b, c, d) {
    const v = [a, b, c, d].map((i) => [P[3 * i], P[3 * i + 1], P[3 * i + 2]]), n = FV.map((f) => { const [p, q, r] = f.map((i) => v[i]), x = TR.v3.cross(TR.v3.sub(q, p), TR.v3.sub(r, p)); return TR.v3.unit(x); }); let lo2 = 180, hi2 = 0;
    for (let i = 0; i < 4; i++) for (let j = i + 1; j < 4; j++) { const t = 180 - (Math.acos(max(-1, min(1, TR.v3.dot(n[i], n[j])))) * 180) / Math.PI; lo2 = min(lo2, t); hi2 = max(hi2, t); }
    return [lo2, hi2];
  }
  MT.volLen = volLen; MT.minSine = minSine; MT.dihedral = dihedral;

  /* ================= step 1 and 2: Delaunay mesh of the skin and its recovery ================= */
  const OFF = 8; // box corners come first
  /* order of insertion: random rounds that double in size, each sorted along a space-filling curve */
  function order(P, n, b) {
    const s = max(b[3] - b[0], b[4] - b[1], b[5] - b[2]) || 1, key = new Float64Array(n), idx = Array.from({ length: n }, (_, i) => i); let seed = 7;
    const spread = (x) => { let r = 0; for (let i = 0, m = 1; i < 10; i++, m *= 8) if ((x >> i) & 1) r += m; return r; };
    for (let i = 0; i < n; i++) { let lev = 0; seed = (seed * 16807) % 2147483647; let r = seed / 2147483647; while (r < 0.5 && lev < 12) { r *= 2; lev++; } const q = [0, 1, 2].map((k) => min(1023, floor(((P[3 * i + k] - b[k]) / s) * 1024))); key[i] = (12 - lev) * 2 ** 31 + spread(q[0]) + 2 * spread(q[1]) + 4 * spread(q[2]); }
    return idx.sort((p, q) => key[p] - key[q]);
  }
  class Fail extends Error { constructor(why, at) { super(why); this.why = why; this.at = at || []; } }
  MT.Fail = Fail;

  function skinMesh(S, F) {
    const n = S.vk.length, T = new Tets(n + 64), b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    for (let i = 0; i < 3 * n; i++) { const v = S.P[i]; if (v < b[i % 3]) b[i % 3] = v; if (v > b[3 + (i % 3)]) b[3 + (i % 3)] = v; }
    const dia = hypot(b[3] - b[0], b[4] - b[1], b[5] - b[2]); T.dia = dia; T.box(b, 2.5 * dia);
    for (let i = 0; i < n; i++) T.addV(S.P[3 * i], S.P[3 * i + 1], S.P[3 * i + 2], S.H[i]);
    for (const i of order(S.P, n, b)) if (!T.insert(i + OFF, -1)) { T.last = 0; if (!T.insert(i + OFF, -1, { plain: true })) throw new Fail('point', [[S.P[3 * i], S.P[3 * i + 1], S.P[3 * i + 2]]]); }
    return T;
  }

  function recover(T, S, o) {
    T.kN = 2 ** 17; // keys a*N*N stay exact up to 2^17 vertices on the skin
    if (T.nv > T.kN / 2) throw new Fail('size');
    const lockE = (T.lockE = new Map()), lockF = (T.lockF = new Set()), N = T.kN, log = (T.log = { edges: 0, faces: 0, flipSkin: 0, flips: 0, split: 0, poke: 0 }), P = (v) => [T.P[3 * v], T.P[3 * v + 1], T.P[3 * v + 2]];
    const todoE = [], todoF = [], depth = new Map(), n0 = S.vk.length; let budget = 400 + 4 * n0;
    const hasE = (a, b) => T.edgeTet(a, b) >= 0;
    const lockEdge = (a, b) => lockE.set(ekey(a, b, N), 1);
    const queueTri = (t) => { todoF.push(S.T[3 * t], S.T[3 * t + 1], S.T[3 * t + 2]); };
    /* put a new point on skin edge ab (S numbering) at pos */
    const splitEdge = (a, b, pos) => {
      if (--budget < 0) throw new Fail('budget', [pos]);
      const A = a + OFF, B = b + OFF, tris = S.ring(a, b); lockE.delete(ekey(A, B, N));
      for (const t of tris) lockF.delete(fkey(S.T[3 * t] + OFF, S.T[3 * t + 1] + OFF, S.T[3 * t + 2] + OFF, N));
      const t0 = T.edgeTet(A, B), v = S.split(a, b, pos), V = T.addV(pos[0], pos[1], pos[2], S.H[v]); if (V !== v + OFF) throw new Fail('number');
      let ok = false;
      if (t0 >= 0) { const R = T.ring(t0, A, B); ok = T.insert(V, t0, { ring: R.t }); if (!ok) { const neu = []; for (let i = 0; i < R.t.length; i++) { const p = R.v[i], q = R.v[(i + 1) % R.v.length]; neu.push([A, V, p, q], [V, B, p, q]); } if (neu.every((x) => T.ori(x[0], x[1], x[2], x[3]) > 0)) { T.replace(R.t, neu, 0); ok = true; } } }
      else { const t = T.locate(V, T.v2t[A]); ok = t >= 0 && (T.insert(V, t) || T.insert(V, t, { plain: true })); }
      if (!ok) throw new Fail('touch', [pos]);
      log.split++; depth.set(v, (max(depth.get(a) || 0, depth.get(b) || 0)) + 1);
      todoE.push(a, v, v, b); for (const t of S.vt[v]) { for (let c = 0; c < 3; c++) { const w = S.T[3 * t + c]; if (w !== v && w !== a && w !== b) todoE.push(v, w); } queueTri(t); }
      return v;
    };
    /* first thing the segment from A towards B runs into: { t, f } face, { e:[x,y] } edge or { v } vertex */
    const firstHit = (A, B) => {
      for (const t of T.star(A)) {
        const o = 4 * t; let f = 0; while (T.tv[o + f] !== A) f++;
        const x = T.tv[o + F0[f]], y = T.tv[o + F1[f]], z = T.tv[o + F2[f]]; // A on the positive side of xyz
        const s1 = T.ori(A, y, x, B), s2 = T.ori(A, z, y, B), s3 = T.ori(A, x, z, B); if (s1 < 0 || s2 < 0 || s3 < 0) continue;
        const z1 = s1 === 0, z2 = s2 === 0, z3 = s3 === 0; if (z1 + z2 + z3 === 3) continue;
        if (z1 + z2 + z3 === 2) return { v: z1 && z2 ? y : z2 && z3 ? z : x };
        if (z1 || z2 || z3) return { t, e: z1 ? [x, y] : z2 ? [y, z] : [z, x] };
        return { t, f };
      }
      return null;
    };
    const dropEdge = (x, y, bad) => { if (lockE.has(ekey(x, y, N))) return false; const t = T.edgeTet(x, y); if (t < 0) return false; const R = T.ring(t, x, y); if (!R.closed || R.t.length > 9) return false; const neu = T.unedge(R, x, y, 0, bad, true); if (!neu) return false; T.replace(R.t, neu, 0); log.flips++; return true; };
    const flipEdgeIn = (a, b) => {
      const A = a + OFF, B = b + OFF;
      for (let n = 0; n < 60; n++) {
        if (hasE(A, B)) return true; let done = false;
        for (const [p, q] of n % 2 ? [[B, A], [A, B]] : [[A, B], [B, A]]) {
          const h = firstHit(p, q); if (!h || h.v !== undefined) continue;
          if (h.e) { if (dropEdge(h.e[0], h.e[1])) { done = true; break; } continue; }
          const o = 4 * h.t, x = T.tv[o + F0[h.f]], y = T.tv[o + F1[h.f]], z = T.tv[o + F2[h.f]];
          if (!lockF.has(fkey(x, y, z, N))) { const u = T.unface(h.t, h.f, 0, true); if (u) { T.replace([h.t, u.u], u, 0); log.flips++; done = true; break; } }
          /* the pair is dented along a side: take that side out */
          const w = T.tn[o + h.f]; if (w < 0) continue; const W = T.tv[4 * (w >> 2) + (w & 3)];
          for (const [e1, e2] of [[x, y], [y, z], [z, x]]) if (!(T.ori(e1, e2, W, p) > 0) && dropEdge(e1, e2)) { done = true; break; }
          if (done) break;
        }
        if (!done) return false;
      }
      return hasE(A, B);
    };
    const mid = (a, b, w) => [0, 1, 2].map((k) => S.P[3 * a + k] + w * (S.P[3 * b + k] - S.P[3 * a + k]));
    /* where along ab the obstacles sit; the crossing nearest the middle keeps the number of new points finite */
    const crossing = (a, b) => { const A = a + OFF, B = b + OFF, h = firstHit(A, B); if (!h || h.v !== undefined) return 0.5; const o = 4 * h.t; if (h.e) return 0.5; const s0 = T.ori(T.tv[o + F0[h.f]], T.tv[o + F1[h.f]], T.tv[o + F2[h.f]], A), s1 = T.ori(T.tv[o + F0[h.f]], T.tv[o + F1[h.f]], T.tv[o + F2[h.f]], B), w = s0 / (s0 - s1); return w > 0.02 && w < 0.98 ? w : 0.5; };
    const inSkin = (a, b) => S.vt[a].length && S.vt[b].length && S.ring(a, b).length > 0;
    /* swap the skin's own diagonal when the other one is already there */
    const trySkin = (a, b) => {
      const r = S.ring(a, b); if (r.length !== 2 || S.TE[3 * r[0] + S.sideOf(r[0], a, b)] !== -1) return false;
      const c = S.T[3 * r[0]] + S.T[3 * r[0] + 1] + S.T[3 * r[0] + 2] - a - b, d = S.T[3 * r[1]] + S.T[3 * r[1] + 1] + S.T[3 * r[1] + 2] - a - b; if (c === d || !hasE(c + OFF, d + OFF)) return false;
      const f = S.TF[r[0]], s0 = S.sideOf(r[0], a, b), p = S.T[3 * r[0] + s0], q = p === a ? b : a, old = min(S.qual(p, q, c, f), S.qual(q, p, d, f)), nw = min(S.qual(p, d, c, f), S.qual(q, c, d, f));
      if (!(nw > 0.25 && nw > 0.45 * old)) return false; if (S.TF[r[1]] !== f || S.ring(c, d).length) return false;
      for (const t of r) lockF.delete(fkey(S.T[3 * t] + OFF, S.T[3 * t + 1] + OFF, S.T[3 * t + 2] + OFF, N));
      if (!S.flip(a, b, -2)) return false; lockE.delete(ekey(a + OFF, b + OFF, N)); lockEdge(c + OFF, d + OFF); for (const t of S.ring(c, d)) queueTri(t); log.flipSkin++; return true;
    };
    const doEdge = (a, b) => {
      if (!inSkin(a, b)) return; const A = a + OFF, B = b + OFF;
      if (hasE(A, B)) { lockEdge(A, B); return; }
      log.edges++;
      if (trySkin(a, b)) return;
      if (flipEdgeIn(a, b)) { lockEdge(A, B); return; }
      const h = firstHit(A, B); if (h && h.v !== undefined && h.v >= OFF) throw new Fail('touch', [P(h.v)]);
      const dp = max(depth.get(a) || 0, depth.get(b) || 0); if (dp > 14) throw new Fail('cross', [mid(a, b, 0.5)]);
      splitEdge(a, b, mid(a, b, dp > 2 ? crossing(a, b) : 0.5));
    };
    const doFace = (a, b, c) => {
      if (!inSkin(a, b)) return; const tri = S.ring(a, b).find((t) => S.T[3 * t] === c || S.T[3 * t + 1] === c || S.T[3 * t + 2] === c); if (tri === undefined) return;
      const V = [S.T[3 * tri] + OFF, S.T[3 * tri + 1] + OFF, S.T[3 * tri + 2] + OFF];
      for (let guard = 0; guard < 80; guard++) {
        for (let e = 0; e < 3; e++) if (!hasE(V[e], V[(e + 1) % 3])) { lockE.delete(ekey(V[e], V[(e + 1) % 3], N)); todoE.push(V[e] - OFF, V[(e + 1) % 3] - OFF); todoF.push(a, b, c); return; }
        if (T.faceTet(V[0], V[1], V[2]) >= 0) { lockF.add(fkey(V[0], V[1], V[2], N)); return; }
        if (!guard) log.faces++;
        /* the tet at a side of the triangle whose far edge pokes through it */
        let pq = null;
        for (let e = 0; e < 3 && !pq; e++) { const A = V[e], B = V[(e + 1) % 3], C = V[(e + 2) % 3], R = T.ring(T.edgeTet(A, B), A, B); for (let i = 0; i < R.t.length; i++) { const p = R.v[i], q = R.v[(i + 1) % R.v.length]; if (T.ori(A, B, p, C) > 0 && T.ori(A, B, C, q) > 0) { pq = [p, q, C]; break; } } }
        if (!pq) throw new Fail('face', [P(V[0])]);
        const [p, q] = pq; if (lockE.has(ekey(p, q, N))) throw new Fail('cross', [P(V[0]), P(V[1]), P(V[2]), P(p), P(q)]);
        const pierce = (x, y) => { if (V.includes(x) || V.includes(y)) return false; const s = T.ori(V[0], V[1], V[2], x), u = T.ori(V[0], V[1], V[2], y); if (s * u >= 0) return false; const m = T.ori(x, y, V[0], V[1]), n = T.ori(x, y, V[1], V[2]), k = T.ori(x, y, V[2], V[0]); return (m >= 0 && n >= 0 && k >= 0) || (m <= 0 && n <= 0 && k <= 0); };
        if (dropEdge(p, q, pierce)) continue;
        /* stuck: divide the skin triangle, first at its longest side, later where the edge pokes through */
        const t = S.ring(V[0] - OFF, V[1] - OFF).find((w) => [0, 1, 2].every((i) => V.includes(S.T[3 * w + i] + OFF))); if (t === undefined) return;
        const L = [0, 1, 2].map((e) => S.len(V[e] - OFF, V[(e + 1) % 3] - OFF)), e = L.indexOf(max(...L)), dp = max(...V.map((v) => depth.get(v - OFF) || 0));
        if (dp > 16) throw new Fail('cross', [P(V[0])]);
        if (dp < 3) { splitEdge(V[e] - OFF, V[(e + 1) % 3] - OFF, mid(V[e] - OFF, V[(e + 1) % 3] - OFF, 0.5)); return; }
        if (--budget < 0) throw new Fail('budget', [P(V[0])]);
        const s = abs(T.ori(V[0], V[1], V[2], p)), u = abs(T.ori(V[0], V[1], V[2], q)), w = s / (s + u), pos = [0, 1, 2].map((k) => T.P[3 * p + k] + w * (T.P[3 * q + k] - T.P[3 * p + k]));
        const v = S.poke(t, pos), X = T.addV(pos[0], pos[1], pos[2], S.H[v]), R = T.ring(T.edgeTet(p, q), p, q), neu = []; for (let i = 0; i < R.t.length; i++) { const y = R.v[i], z = R.v[(i + 1) % R.v.length]; neu.push([p, X, y, z], [X, q, y, z]); }
        if (!neu.every((x) => T.ori(x[0], x[1], x[2], x[3]) > 0)) throw new Fail('touch', [pos]);
        T.replace(R.t, neu, 0); log.poke++; depth.set(v, dp + 1); for (const y of S.vt[v]) queueTri(y); for (const y of V) todoE.push(v, y - OFF); return;
      }
      /* too many flips without an end: divide */
      splitEdge(V[0] - OFF, V[1] - OFF, mid(V[0] - OFF, V[1] - OFF, 0.5));
    };
    S.sides((a, b) => { if (hasE(a + OFF, b + OFF)) lockEdge(a + OFF, b + OFF); else todoE.push(a, b); });
    for (let t = 0; t < S.TF.length; t++) if (S.T[3 * t] >= 0) queueTri(t);
    for (let round = 0; round < 6; round++) {
      while (todoE.length || todoF.length) {
        while (todoE.length) { const b = todoE.pop(), a = todoE.pop(); doEdge(a, b); }
        if (todoF.length) { const c = todoF.pop(), b = todoF.pop(), a = todoF.pop(); doFace(a, b, c); }
      }
      /* final look at everything */
      S.sides((a, b) => { if (!hasE(a + OFF, b + OFF)) { lockE.delete(ekey(a + OFF, b + OFF, N)); todoE.push(a, b); } });
      for (let t = 0; t < S.TF.length; t++) if (S.T[3 * t] >= 0) { const V = [0, 1, 2].map((c) => S.T[3 * t + c] + OFF); if (T.faceTet(V[0], V[1], V[2]) < 0) { lockF.delete(fkey(V[0], V[1], V[2], N)); queueTri(t); } }
      if (!todoE.length && !todoF.length) break; if (round === 5) throw new Fail('rounds');
    }
    /* tag the skin faces and find the inside */
    const skinTri = [];
    for (let t = 0; t < S.TF.length; t++) if (S.T[3 * t] >= 0) {
      const V = [0, 1, 2].map((c) => S.T[3 * t + c] + OFF), u = T.faceTet(V[0], V[1], V[2]), o = 4 * u; let f = 0; while (V.includes(T.tv[o + f])) f++;
      T.tg[o + f] = S.TF[t]; const n = T.tn[o + f]; T.tg[n] = S.TF[t]; skinTri.push(T.ori(V[0], V[1], V[2], T.tv[o + f]) < 0 ? [u, n >> 2] : [n >> 2, u]);
    }
    T.lockE = T.lockF = null; T.reg.fill(0);
    const st = []; const set = (t, r) => { if (T.reg[t] === r) return; if (T.reg[t]) throw new Fail('leak', [P(T.tv[4 * t])]); T.reg[t] = r; st.push(t); };
    for (const [a, b] of skinTri) { set(a, 1); set(b, 2); }
    while (st.length) { const t = st.pop(), r = T.reg[t]; for (let f = 0; f < 4; f++) { const n = T.tn[4 * t + f]; if (n >= 0 && T.tg[4 * t + f] < 0) set(n >> 2, r); } }
    return T;
  }

  /* ================= step 4: interior points ================= */
  function refine(T, F, o) {
    const maxV = o.maxNodes || 3e5; let total = 0; T.now = 1;
    for (let pass = 0; pass < 14; pass++) {
      const cand = [], seen = new Set(), N = 2 ** 25, since = T.now; T.now++; // later passes only look at elements that changed
      for (let t = 0; t < T.nt; t++) if (T.tv[4 * t] >= 0 && T.reg[t] === 1 && (!pass || T.age[t] >= since)) for (let e = 0; e < 6; e++) {
        const a = T.tv[4 * t + EV[e][0]], b = T.tv[4 * t + EV[e][1]], P = T.P, dx = P[3 * a] - P[3 * b], dy = P[3 * a + 1] - P[3 * b + 1], dz = P[3 * a + 2] - P[3 * b + 2], L = sqrt(dx * dx + dy * dy + dz * dz), ha = T.H[a], hb = T.H[b];
        if (L < 1.35 * min(ha, hb)) continue; const k = a < b ? a * N + b : b * N + a; if (seen.has(k)) continue; seen.add(k); cand.push(a, b, t);
      }
      const pts = [];
      for (let i = 0; i < cand.length; i += 3) {
        const a = cand[i], b = cand[i + 1], P = T.P, L = hypot(P[3 * a] - P[3 * b], P[3 * a + 1] - P[3 * b + 1], P[3 * a + 2] - P[3 * b + 2]);
        /* walk along the edge from both ends in steps of the local size */
        const at = (s) => [P[3 * a] + (s / L) * (P[3 * b] - P[3 * a]), P[3 * a + 1] + (s / L) * (P[3 * b + 1] - P[3 * a + 1]), P[3 * a + 2] + (s / L) * (P[3 * b + 2] - P[3 * a + 2])];
        const ha = T.H[a], hb = T.H[b], g = F.g, hLow = max(ha, hb) - (g * L) / 2;
        if (hLow > 0 && (L / 6) * (1 / ha + 4 / hLow + 1 / hb) < 1.38) continue; // sizes can't change faster than g, so this edge is short enough for sure
        const mid = at(L / 2), hm = F.at(mid[0], mid[1], mid[2]), I = (L / 6) * (1 / ha + 4 / hm + 1 / hb); if (I < 1.38) continue;
        /* equal steps in size-weighted length; between the three known sizes use the steepest growth allowed */
        const M = min(200, 8 * round(I) + 8), W = [0], hs = (s) => min(ha + g * s, hb + g * (L - s), hm + g * abs(s - L / 2)); let prev = 1 / ha; for (let j = 1; j <= M; j++) { const c = 1 / hs((L * j) / M); W.push(W[j - 1] + ((prev + c) * L) / (2 * M)); prev = c; }
        const n = max(2, round(W[M])); if (n === 2) { pts.push([mid, hm, cand[i + 2]]); continue; }
        let j = 0; for (let q = 1; q < n; q++) { const w = (W[M] * q) / n; while (W[j + 1] < w) j++; const p = at((L / M) * (j + (w - W[j]) / (W[j + 1] - W[j]))); pts.push([p, 0, cand[i + 2]]); }
      }
      if (!pts.length) break; let n = 0; const keep = pass < 6 ? 0.72 : 0.62;
      /* a scattered order avoids rows of points fighting each other */
      for (let i = pts.length - 1; i > 0; i--) { const j = T.rnd() % (i + 1), q = pts[i]; pts[i] = pts[j]; pts[j] = q; }
      for (const [p, h0, t0] of pts) {
        const v = T.addV(p[0], p[1], p[2], 0), t = T.locate(v, T.tv[4 * t0] >= 0 && T.reg[t0] === 1 ? t0 : -1);
        if (t < 0 || T.reg[t] !== 1) { T.nv--; continue; }
        const h = h0 || F.at(p[0], p[1], p[2]), r2 = (keep * h) ** 2, okd = (faces) => {
          for (const q of faces) {
            const c = q & ~3, f = q & 3, ids = [T.tv[c + F0[f]], T.tv[c + F1[f]], T.tv[c + F2[f]]], P = T.P;
            for (const w of ids) { const dx = P[3 * w] - p[0], dy = P[3 * w + 1] - p[1], dz = P[3 * w + 2] - p[2]; if (dx * dx + dy * dy + dz * dz < r2) return false; }
            if (T.tg[q] >= 0) { const nn = triArea(P, ids[0], ids[1], ids[2]), hgt = abs(T.ori(ids[0], ids[1], ids[2], v)) / nn; if (hgt < 0.42 * h) return false; }
          }
          return true;
        };
        if (T.insert(v, t, { test: okd })) { n++; T.H[v] = h; } else T.nv--;
        if (T.nv > maxV) TR.fail('This element size would make more than ' + maxV.toLocaleString('en-US') + ' nodes in one part.', 'Use a larger element size.');
      }
      total += n; if (n < 1 + 0.002 * T.nv) break;
    }
    return total;
  }
  const triArea = (P, a, b, c) => { a *= 3; b *= 3; c *= 3; const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2], vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2]; return hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) || 1e-300; };

  /* drop everything outside and leave the skin faces without a neighbour */
  function peel(T) {
    for (let t = 0; t < T.nt; t++) if (T.tv[4 * t] >= 0 && T.reg[t] === 1) for (let f = 0; f < 4; f++) if (T.tg[4 * t + f] >= 0) T.tn[4 * t + f] = -1;
    for (let t = 0; t < T.nt; t++) if (T.tv[4 * t] >= 0 && T.reg[t] !== 1) T.delT(t);
    T.v2t.fill(-1); for (let t = 0; t < T.nt; t++) if (T.tv[4 * t] >= 0) for (let c = 0; c < 4; c++) T.v2t[T.tv[4 * t + c]] = t;
    T.last = T.v2t.find((t) => t >= 0);
  }

  /* ================= step 5: improvement ================= */
  class Improver {
    constructor(T, S) {
      this.T = T; this.shape = S.shape; const n = S.vk.length; this.nS = n + OFF; this.S = S;
      this.kind = (v) => (v < this.nS ? S.vk[v - OFF] : 3); this.feat = new Map(); this.N = 2 ** 25;
      S.sides((a, b, e) => { if (e !== -1) this.feat.set(ekey(a + OFF, b + OFF, this.N), e); });
    }
    tq(t) { const o = 4 * t, tv = this.T.tv; return this.T.q(this.T.P, tv[o], tv[o + 1], tv[o + 2], tv[o + 3]); }
    /* cosine between a skin triangle (any winding) and the true surface; also accepts how it was before */
    tilt(a, b, c, f) { const P = this.T.P, n = TR.msurf.triN(P, a, b, c), N = this.shape.normal(f, (P[3 * a] + P[3 * b] + P[3 * c]) / 3, (P[3 * a + 1] + P[3 * b + 1] + P[3 * c + 1]) / 3, (P[3 * a + 2] + P[3 * b + 2] + P[3 * c + 2]) / 3, NV), l = hypot(n[0], n[1], n[2]); return l > 0 ? (n[0] * N[0] + n[1] * N[1] + n[2] * N[2]) / l : -1; }
    /* try edge removals and face flips on one bad tet; true when something got better */
    fix(t, deep) {
      const T = this.T, o = 4 * t, q0 = this.tq(t), v = [T.tv[o], T.tv[o + 1], T.tv[o + 2], T.tv[o + 3]]; let best = null, bq = q0 + 1e-3 + 0.01 * abs(q0);
      for (const [i, j] of EV) {
        const a = v[i], b = v[j], R = T.ring(t, a, b);
        if (R.t.length > (deep ? 10 : 7)) continue;
        if (!R.closed) {
          if (this.feat.has(ekey(a, b, this.N))) continue; const m = R.v.length, c = R.v[0], d = R.v[m - 1];
          const f = T.tg[this.faceOf(R.t[0], a, b, c)]; if (f !== T.tg[this.faceOf(R.t[m - 2], a, b, d)]) continue;
          /* swapping the skin's diagonal ab for cd; seen from outside the triangles are (b,a,c) and (a,b,d) */
          const tl = min(this.tilt(b, a, c, f), this.tilt(a, b, d, f)), tn = min(this.tilt(a, c, d, f), this.tilt(b, d, c, f)); if (tn < 0.5 && tn < tl) continue;
          const dev = abs(T.ori(a, b, c, d)), A = triArea(T.P, a, b, c) + triArea(T.P, a, b, d), len = sqrt(A); if (dev > 0.2 * A * len || (dev > 1e-6 * A * len && !this.planar(f) && this.off(c, d, f) > max(1.03 * this.off(a, b, f), 0.004 * len))) continue; // a swap may not cut deeper into a curved wall
          if (m === 2) { // one tet with two skin faces: simply take it off when it is almost flat
            const n1 = this.nbOpp(t, a), n2 = this.nbOpp(t, b); if (n1 < 0 || n2 < 0 || dev > 0.02 * A * len) continue; if (this.planar(f) && dev > 1e-7 * A * len) continue;
            this.cut(t, f); return true;
          }
          if (T.edgeTet(c, d) >= 0) continue; let qo = Infinity; for (const u of R.t) qo = min(qo, this.tq(u)); if (qo > q0) qo = q0; const neu = T.unedge(R, a, b, max(qo + 1e-3, bq), null); if (neu && neu.q > bq) { bq = neu.q; best = [R.t, neu, f]; }
          continue;
        }
        const neu = T.unedge(R, a, b, bq, null); if (neu) { bq = neu.q; best = [R.t, neu, -1]; }
      }
      for (let f = 0; f < 4; f++) { const u = T.unface(t, f, bq); if (u) { bq = u.q; best = [[t, u.u], u, -1]; } }
      if (!best) return false;
      T.replace(best[0], best[1], 1, best[2] >= 0 ? () => best[2] : null); return true;
    }
    /* how far the middle of a skin edge is from the true surface */
    off(a, b, f) { const P = this.T.P, x = (P[3 * a] + P[3 * b]) / 2, y = (P[3 * a + 1] + P[3 * b + 1]) / 2, z = (P[3 * a + 2] + P[3 * b + 2]) / 2, p = this.shape.project(f, x, y, z); return hypot(p[0] - x, p[1] - y, p[2] - z); }
    planar(f) { return this.shape.gp.faces[f].type === 'plane'; }
    faceOf(t, a, b, c) { const T = this.T, o = 4 * t; for (let f = 0; f < 4; f++) { const w = T.tv[o + f]; if (w !== a && w !== b && w !== c) return o + f; } return o; }
    nbOpp(t, a) { const T = this.T, o = 4 * t; for (let f = 0; f < 4; f++) if (T.tv[o + f] === a) return T.tn[o + f]; return -1; }
    cut(t, f) { const T = this.T, o = 4 * t; for (let k = 0; k < 4; k++) { const n = T.tn[o + k]; if (n >= 0) { T.tn[n] = -1; T.tg[n] = f; for (let c = 0; c < 4; c++) if (c !== (n & 3)) T.v2t[T.tv[(n & ~3) + c]] = n >> 2; } } T.delT(t); }
    starQ(L) { let q = Infinity; const T = this.T, tv = T.tv, P = T.P, f = T.q; for (const t of L) { const o = 4 * t, x = f(P, tv[o], tv[o + 1], tv[o + 2], tv[o + 3]); if (x < q) { q = x; if (q <= -1) break; } } return q; }
    /* skin triangles round v: [a, b, c, face index] seen from outside */
    skinAt(v, L) { const T = this.T, R = []; for (const t of L) for (let f = 0; f < 4; f++) { const o = 4 * t; if (T.tg[o + f] >= 0 && T.tn[o + f] < 0 && T.tv[o + f] !== v) R.push([T.tv[o + F0[f]], T.tv[o + F2[f]], T.tv[o + F1[f]], T.tg[o + f]]); } return R; }
    skinTilt(K) { let m = 1; for (const k of K) m = min(m, this.tilt(k[0], k[1], k[2], k[3])); return m; }
    /* largest distance of the skin edges at v from curved walls, as a share of their length */
    sag(v, K) { let m = 0; const P = this.T.P; for (const k of K) if (!this.planar(k[3])) for (let c = 0; c < 3; c++) if (k[c] !== v) m = max(m, this.off(v, k[c], k[3]) / (hypot(P[3 * v] - P[3 * k[c]], P[3 * v + 1] - P[3 * k[c] + 1], P[3 * v + 2] - P[3 * k[c] + 2]) || 1)); return m; }
    /* move one vertex so that the worst element round it gets better. hill: also search when plain averaging doesn't help */
    move(v, hill) {
      const T = this.T, P = T.P, kd = this.kind(v); if (kd === 2) return false; const L = T.star(v); if (!L.length) return false;
      let q0 = this.starQ(L); const i = 3 * v, h = T.H[v], ox = P[i], oy = P[i + 1], oz = P[i + 2], q00 = q0; let K = null, tl = 1, cv = -1, nb = null, sg = 0;
      if (kd < 3) { K = this.skinAt(v, L); tl = min(0.5, this.skinTilt(K) - 0.02); sg = max(0.004, 1.02 * this.sag(v, K)); if (kd === 1) { cv = this.S.vg[v - OFF]; if (!hill || q0 > hill) return false; } else cv = this.S.vg[v - OFF]; }
      const put = (x, y, z) => { if (kd === 0) { const p = this.shape.project(cv, x, y, z); x = p[0]; y = p[1]; z = p[2]; } else if (kd === 1) { const p = this.shape.projectEdge(cv, x, y, z); x = p[0]; y = p[1]; z = p[2]; } P[i] = x; P[i + 1] = y; P[i + 2] = z; const q = this.starQ(L); return q > q0 && K && (this.skinTilt(K) < tl || this.sag(v, K) > sg) ? -2 : q; };
      let bx = ox, by = oy, bz = oz;
      /* average of the neighbours, weighted so that close ones don't pull */
      if (kd !== 1) {
        let x = 0, y = 0, z = 0, w = 0; const vm = T.vm, s = ++T.vs; vm[v] = s;
        if (kd === 3) for (const t of L) for (let c = 0; c < 4; c++) { const u = T.tv[4 * t + c]; if (vm[u] !== s) { vm[u] = s; x += P[3 * u]; y += P[3 * u + 1]; z += P[3 * u + 2]; w++; } }
        else for (const k of K) for (let c = 0; c < 3; c++) { const u = k[c]; if (vm[u] !== s) { vm[u] = s; x += P[3 * u]; y += P[3 * u + 1]; z += P[3 * u + 2]; w++; } }
        if (w) { x /= w; y /= w; z /= w; let q = put(x, y, z); if (q <= q0) q = put((x + ox) / 2, (y + oy) / 2, (z + oz) / 2); if (q > q0) { q0 = q; bx = P[i]; by = P[i + 1]; bz = P[i + 2]; } }
      }
      if (hill && q0 < hill) {
        let step = 0.2 * h; let dirs;
        if (kd === 3) dirs = AX; else if (kd === 0) { const n = this.shape.normal(cv, bx, by, bz, NV), a = TR.v3.perp([n[0], n[1], n[2]]), b = TR.v3.cross([n[0], n[1], n[2]], a); dirs = [a, b, a.map((q) => -q), b.map((q) => -q), [0, 1, 2].map((k) => 0.7 * (a[k] + b[k])), [0, 1, 2].map((k) => -0.7 * (a[k] + b[k])), [0, 1, 2].map((k) => 0.7 * (a[k] - b[k])), [0, 1, 2].map((k) => -0.7 * (a[k] - b[k]))]; }
        else { nb = []; for (const k of K) for (let c = 0; c < 3; c++) { const u = k[c]; if (u !== v && this.feat.has(ekey(u, v, this.N)) && !nb.includes(u)) nb.push(u); } dirs = nb.map((u) => TR.v3.unit([P[3 * u] - bx, P[3 * u + 1] - by, P[3 * u + 2] - bz])); }
        for (let it = 0; it < 24 && step > 0.004 * h; it++) {
          let q1 = q0, cx = 0, cy = 0, cz = 0; const D = dirs;
          for (const d of D) { const q = put(bx + step * d[0], by + step * d[1], bz + step * d[2]); if (q > q1) { q1 = q; cx = P[i]; cy = P[i + 1]; cz = P[i + 2]; } }
          if (q1 > q0 + 1e-4) { q0 = q1; bx = cx; by = cy; bz = cz; if (q0 > hill) break; } else step *= 0.5;
        }
      }
      P[i] = bx; P[i + 1] = by; P[i + 2] = bz; return q0 > q00 + 1e-6;
    }
    /* pull vertex v onto u when every element round v gets better than qMin */
    join(v, u, qMin) {
      const T = this.T, kd = this.kind(v), ku = this.kind(u); if (kd === 2 || kd === 1) return false; if (kd === 0 && ku === 3) return false;
      const L = T.star(v), keep = [], old = L; let K = null; if (kd === 0) { K = this.skinAt(v, L); if (!K.some((k) => k.includes(u))) return false; }
      /* shared neighbours must be exactly those of the elements between v and u */
      const R = T.ring(T.edgeTet(v, u), v, u), on = new Set(R.v), Lu = T.star(u), nv = new Set(); for (const t of L) for (let c = 0; c < 4; c++) nv.add(T.tv[4 * t + c]); const su = new Set(); for (const t of Lu) for (let c = 0; c < 4; c++) su.add(T.tv[4 * t + c]);
      for (const w of su) if (w !== u && w !== v && nv.has(w) && !on.has(w)) return false;
      const rim = new Set(); for (let i = 0; i < R.t.length; i++) rim.add(ekey(R.v[i], R.v[(i + 1) % R.v.length], this.N));
      const across = (L, a, b, fn) => { for (const t of L) { const q = [0, 1, 2, 3].map((c) => T.tv[4 * t + c]).filter((w) => w !== a && w !== b); for (let i = 0; i < q.length; i++) for (let j = i + 1; j < q.length; j++) if (fn(ekey(q[i], q[j], this.N))) return true; } return false; }, lv = new Set(); across(L, v, u, (k) => { lv.add(k); return false; });
      if (across(Lu, u, v, (k) => lv.has(k) && !rim.has(k))) return false; // two triangles would fall together
      if (K) { const sv = new Set(K.flatMap((k) => k.slice(0, 3))), ends = new Set(K.filter((k) => k.includes(u)).flatMap((k) => k.slice(0, 3))); for (const k of this.skinAt(u, Lu)) for (let c = 0; c < 3; c++) if (sv.has(k[c]) && !ends.has(k[c])) return false; } // nor may the skin pinch
      for (const t of L) { const q = [0, 1, 2, 3].map((c) => T.tv[4 * t + c]); if (q.includes(u)) continue; const w = q.map((x) => (x === v ? u : x)), s = T.q(T.P, w[0], w[1], w[2], w[3]); if (!(s > qMin)) return false; keep.push(w); }
      if (!keep.length) return false;
      const tags = [], sg = K ? max(0.004, 1.02 * this.sag(v, K)) : 0; if (K) for (const k of K) if (!k.slice(0, 3).includes(u)) { const w = k.slice(0, 3).map((x) => (x === v ? u : x)); const tl = this.tilt(w[0], w[1], w[2], k[3]); if (tl < 0.7) return false; tags.push([w, k[3]]); }
      if (K && this.sag(u, tags.map((q) => [...q[0], q[1]])) > sg) return false;
      T.replace(old, keep, 1, (a, b, c) => { for (const [w, f] of tags) if (w.includes(a) && w.includes(b) && w.includes(c)) return f; return -1; });
      T.v2t[v] = -1; return true;
    }
    /* put a new point on the longest edge of a flat element and let it find a good place */
    addAt(t) {
      const T = this.T, o = 4 * t, v = [0, 1, 2, 3].map((c) => T.tv[o + c]), P = T.P, q0 = this.tq(t); let best = null, bl = 0;
      for (const [i, j] of EV) { const a = v[i], b = v[j], l = hypot(P[3 * a] - P[3 * b], P[3 * a + 1] - P[3 * b + 1], P[3 * a + 2] - P[3 * b + 2]); if (l > bl) { const R = T.ring(t, a, b); if (R.closed) { bl = l; best = [a, b, R]; } } }
      if (!best) return false; const [a, b, R] = best; let old = Infinity; for (const u of R.t) old = min(old, this.tq(u));
      const x = T.addV((P[3 * a] + P[3 * b]) / 2, (P[3 * a + 1] + P[3 * b + 1]) / 2, (P[3 * a + 2] + P[3 * b + 2]) / 2, (T.H[a] + T.H[b]) / 2), back = R.t.map((u) => [0, 1, 2, 3].map((c) => T.tv[4 * u + c])), neu = []; for (let i = 0; i < R.t.length; i++) { const p = R.v[i], q = R.v[(i + 1) % R.v.length]; neu.push([a, x, p, q], [x, b, p, q]); }
      T.replace(R.t, neu, 1); for (let k = 0; k < 3; k++) if (!this.move(x, 0.5)) break; const L = T.star(x), q1 = this.starQ(L);
      if (q1 > old + 0.01 && q1 > q0 + 0.01) return true;
      /* no good: undo */
      T.replace(L, back, 1); T.v2t[x] = -1; if (x === T.nv - 1) T.nv--; return false;
    }
    list(thr) { const T = this.T, L = []; for (let t = 0; t < T.nt; t++) if (T.tv[4 * t] >= 0) { const q = this.tq(t); if (q < thr) L.push([q, t]); } L.sort((a, b) => a[0] - b[0]); return L; }
    sweep(thr, deep) { let n = 0; for (const [, t] of this.list(thr)) { if (this.T.tv[4 * t] < 0) continue; let g = 0; let u = t; while (g < 4 && this.T.tv[4 * u] >= 0 && this.tq(u) < thr && this.fix(u, deep)) { n++; g++; u = this.T.made && this.T.made.length ? this.T.made.reduce((p, q) => (this.T.tv[4 * q] >= 0 && (this.T.tv[4 * p] < 0 || this.tq(q) < this.tq(p)) ? q : p)) : u; } } return n; }
    /* vertices of bad elements */
    verts(thr) { const T = this.T, V = new Set(); for (const [, t] of this.list(thr)) for (let c = 0; c < 4; c++) V.add(T.tv[4 * t + c]); return V; }
    run(o) {
      const T = this.T, log = []; const t0 = Date.now(), tMax = (o && o.time) || 8000, late = () => Date.now() - t0 > tMax;
      T.q = volLen;
      for (let it = 0; it < 4 && !late(); it++) {
        const n = this.sweep(it ? 0.55 : 0.45); let m = 0; const lim = it < 2 ? 0.75 : 0.6, V = this.verts(lim); for (const v of V) if (T.v2t[v] >= 0 && this.move(v, it ? 0.35 : 0.2)) m++;
        log.push(n, m); if (n + m < 0.002 * T.live) break;
      }
      T.q = minSine; const S1 = 0.38; // sine of about 21 degrees
      for (let it = 0; it < 7 && !late(); it++) {
        const n = this.sweep(S1, true); let m = 0, j = 0, k = 0; for (const v of this.verts(S1)) if (T.v2t[v] >= 0 && this.move(v, S1)) m++;
        if (it > 0) for (const [q, t] of this.list(it < 3 ? 0.22 : 0.3)) {
          if (T.tv[4 * t] < 0 || this.tq(t) > q + 1e-6) continue; const v = [0, 1, 2, 3].map((c) => T.tv[4 * t + c]); let ok = false;
          const E = EV.map(([a, b]) => [hypot(T.P[3 * v[a]] - T.P[3 * v[b]], T.P[3 * v[a] + 1] - T.P[3 * v[b] + 1], T.P[3 * v[a] + 2] - T.P[3 * v[b] + 2]), v[a], v[b]]).sort((a, b) => a[0] - b[0]);
          for (const [, a, b] of E) { if ((ok = this.join(a, b, q + 0.02) || this.join(b, a, q + 0.02))) break; } if (ok) { j++; continue; }
          if (it > 1 && this.addAt(t)) k++;
        }
        log.push([n, m, j, k].join('.')); if (n + m + j + k < 2) break;
      }
      this.log = log; return this;
    }
  }
  const NV = new Float64Array(3), AX = (() => { const s = 1 / sqrt(3), D = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]; for (const a of [-s, s]) for (const b of [-s, s]) for (const c of [-s, s]) D.push([a, b, c]); return D; })();
  MT.Improver = Improver;


  /* ================= results: node lists, skin facets, curved mid-side nodes ================= */
  /* smallest det(J) of a 10-node tet over its nodes and centre, against the straight tet */
  const T10 = (() => { const L = [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1], [0.25, 0.25, 0.25, 0.25]]; for (const [a, b] of EV) { const l = [0, 0, 0, 0]; l[a] = l[b] = 0.5; L.push(l); } return L.map((l) => { const d = []; const g = [[-1, -1, -1], [1, 0, 0], [0, 1, 0], [0, 0, 1]]; for (let i = 0; i < 4; i++) d.push(g[i].map((x) => (4 * l[i] - 1) * x)); for (const [a, b] of EV) d.push([0, 1, 2].map((k) => 4 * (g[a][k] * l[b] + g[b][k] * l[a]))); return d; }); })();
  function jac10(X, c, o) {
    let m = Infinity;
    for (const d of T10) { let a = 0, b = 0, e = 0, f = 0, g = 0, h = 0, p = 0, q = 0, r = 0; for (let i = 0; i < 10; i++) { const v = 3 * c[o + i], x = X[v], y = X[v + 1], z = X[v + 2], w = d[i]; a += w[0] * x; b += w[0] * y; e += w[0] * z; f += w[1] * x; g += w[1] * y; h += w[1] * z; p += w[2] * x; q += w[2] * y; r += w[2] * z; } const D = a * (g * r - h * q) + b * (h * p - f * r) + e * (f * q - g * p); if (D < m) m = D; }
    return m;
  }
  MT.jac10 = jac10;
  /* T: improved mesh, I: its Improver (knows skin kinds and curves) */
  function pack(T, I, quad) {
    const S = I.S, gp = I.shape.gp, map = new Int32Array(T.nv).fill(-1), X = []; let n = 0; const conn = [];
    for (let t = 0; t < T.nt; t++) if (T.tv[4 * t] >= 0) for (let c = 0; c < 4; c++) { const v = T.tv[4 * t + c]; if (map[v] < 0) { map[v] = n++; X.push(T.P[3 * v], T.P[3 * v + 1], T.P[3 * v + 2]); } }
    const ne = T.live, ec = new Int32Array(ne * (quad ? 10 : 4)), id = new Int32Array(T.nt), npe = quad ? 10 : 4; let e = 0;
    const mids = new Map(), N = 2 ** 25, bent = []; // bent: mid nodes that left the straight line: [node, a, b, x, y, z]
    /* what each skin edge lies on: curve index (feature) or face */
    const on = new Map(); if (quad) for (let t = 0; t < T.nt; t++) if (T.tv[4 * t] >= 0) for (let f = 0; f < 4; f++) if (T.tn[4 * t + f] < 0) { const v = [T.tv[4 * t + F0[f]], T.tv[4 * t + F1[f]], T.tv[4 * t + F2[f]]]; for (let k = 0; k < 3; k++) { const q = ekey(v[k], v[(k + 1) % 3], N); if (!on.has(q)) on.set(q, T.tg[4 * t + f]); } }
    const midOf = (a, b) => {
      const k = ekey(a, b, N); let m = mids.get(k); if (m !== undefined) return m; m = n++; mids.set(k, m); const P = T.P, x = (P[3 * a] + P[3 * b]) / 2, y = (P[3 * a + 1] + P[3 * b + 1]) / 2, z = (P[3 * a + 2] + P[3 * b + 2]) / 2; X.push(x, y, z);
      const ce = I.feat.get(k), f = on.get(k); let p = null;
      if (ce !== undefined && ce >= 0) p = I.shape.projectEdge(ce, x, y, z); else if (f !== undefined && gp.faces[f].type !== 'plane') p = I.shape.project(f, x, y, z);
      if (p) { const d = hypot(p[0] - x, p[1] - y, p[2] - z), l = hypot(P[3 * a] - P[3 * b], P[3 * a + 1] - P[3 * b + 1], P[3 * a + 2] - P[3 * b + 2]); if (d > 1e-9 * l && d < 0.35 * l) { X[3 * m] = p[0]; X[3 * m + 1] = p[1]; X[3 * m + 2] = p[2]; bent.push([m, x, y, z]); } }
      return m;
    };
    for (let t = 0; t < T.nt; t++) if (T.tv[4 * t] >= 0) { id[t] = e; const o = e * npe, v = [T.tv[4 * t], T.tv[4 * t + 1], T.tv[4 * t + 2], T.tv[4 * t + 3]]; for (let c = 0; c < 4; c++) ec[o + c] = map[v[c]]; if (quad) for (let k = 0; k < 6; k++) ec[o + 4 + k] = midOf(v[EV[k][0]], v[EV[k][1]]); e++; }
    /* pull curved mid nodes back towards the straight edge until no element is inside out or badly squeezed */
    let pulled = 0;
    if (bent.length) {
      const base = new Map(bent.map((b) => [b[0], b])), els = []; for (let i = 0; i < ne; i++) for (let k = 4; k < 10; k++) if (base.has(ec[10 * i + k])) { els.push(i); break; }
      for (let it = 0; it < 12; it++) {
        const move = new Set();
        for (const i of els) { const o = 10 * i, a = 3 * ec[o], b = 3 * ec[o + 1], c = 3 * ec[o + 2], d = 3 * ec[o + 3], V = orient(X[a], X[a + 1], X[a + 2], X[b], X[b + 1], X[b + 2], X[c], X[c + 1], X[c + 2], X[d], X[d + 1], X[d + 2]); if (jac10(X, ec, o) < 0.15 * V) for (let k = 4; k < 10; k++) if (base.has(ec[o + k])) move.add(ec[o + k]); }
        if (!move.size) break; pulled += it ? 0 : move.size;
        for (const m of move) { const b = base.get(m), w = it < 9 ? 0.6 : 0; for (let k = 0; k < 3; k++) X[3 * m + k] = b[1 + k] + w * (X[3 * m + k] - b[1 + k]); }
      }
    }
    /* skin facets per face, in the app's side numbering */
    const SIDE = [2, 3, 1, 0], FN = TR.ET[quad ? 'tet10' : 'tet4'].faces, facets = {}; // side of the app's tables that lies opposite corner f
    for (let t = 0; t < T.nt; t++) if (T.tv[4 * t] >= 0) for (let f = 0; f < 4; f++) if (T.tn[4 * t + f] < 0) { const fid = gp.faces[T.tg[4 * t + f]].id, g = (facets[fid] = facets[fid] || { type: quad ? 'tri6' : 'tri3', conn: [], elem: [], side: [] }), s = SIDE[f], o = id[t] * npe; for (const k of FN[s]) g.conn.push(ec[o + k]); g.elem.push(id[t]); g.side.push(s); }
    const lines = {}, points = {};
    for (const [k, ei] of I.feat) { if (ei < 0) continue; const a = floor(k / N), b = k - a * N; if (map[a] < 0 || map[b] < 0) continue; const g = (lines[gp.edges[ei].id] = lines[gp.edges[ei].id] || { npl: quad ? 3 : 2, conn: [] }); g.conn.push(map[a], map[b]); if (quad) { const m = mids.get(k); if (m === undefined) { g.conn.length -= 2; continue; } g.conn.push(m); } }
    for (const [vid, v] of S.vertNode) if (map[v + OFF] >= 0) points[vid] = map[v + OFF];
    return { X, blocks: [{ type: quad ? 'tet10' : 'tet4', conn: ec }], facets, lines, points, pulled };
  }

  /* ================= the whole way for one part =================
     o: { quad, divs, tick, maxNodes }. field(level): size field; higher levels are finer and used when the skin gets in its own way.
     Throws MT.Fail when nothing works. */
  MT.mesh = async function (gp, field, o) {
    const extra = []; let last = null;
    for (let level = 0; level < 6; level++) {
      const F = field(level); for (const [p, h, r] of extra) F.point(p, h, r); F.build();
      const S = TR.msurf.skin(gp, F, { divs: o.divs, maxTri: o.maxTri }); if (o.tick) await o.tick(0.25, 'surface');
      try {
        const T = skinMesh(S, F); if (o.tick) await o.tick(0.35, 'volume');
        recover(T, S, {}); if (o.tick) await o.tick(0.45, 'volume');
        refine(T, F, { maxNodes: o.maxNodes }); peel(T); if (o.tick) await o.tick(0.65, 'improving');
        const I = new Improver(T, S).run({ time: o.time }); if (o.tick) await o.tick(0.9, 'nodes');
        const r = pack(T, I, o.quad); r.levels = level; r.skin = S; return r;
      } catch (e) {
        if (!(e instanceof Fail)) throw e; last = e;
        for (const p of e.at) { const h = F.at(p[0], p[1], p[2]); extra.push([p, 0.5 * h, 1.5 * h]); }
      }
    }
    throw last;
  };

  Object.assign(MT, { skinMesh, recover, refine, peel, OFF, FV, EV, F0, F1, F2, ekey, triArea });
})();
