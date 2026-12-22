/* Cribwork surface mesher.
   1. SizeField: how big an element should be at any point (global size, curvature, narrow places, local sizing, growth).
   2. SurfMesh: takes the triangles of a part and rebuilds them as even, well-shaped triangles of the wanted size.
      The whole part is one shared triangle mesh, so the result is watertight by construction: every change
      (split, collapse, flip, move) acts on all triangles that touch the edge or vertex. Geometry edges and
      vertices are tagged and never lost.
   Methods: explicit isotropic remeshing after Botsch and Kobbelt (2004), with the edge curves divided first. */
(function () {
  'use strict';
  const TR = globalThis.TR, MS = (TR.msurf = {});
  const { sqrt, abs, max, min, hypot, cos, sin, acos, PI, floor, ceil, round } = Math;

  /* ================= size field =================
     h(x) = min over sources of ( h_i + g * distance(x, source_i) ), capped above by the global size and below by the smallest size.
     A source is a triangle, segment or point (a triangle with repeated corners), optionally swollen to a radius (sphere of influence).
     Kept in a bounding-box tree, so the exact minimum takes about a microsecond. */
  const NS = 11; // 9 coordinates, radius, size
  class SizeField {
    constructor(hmax, growth, hmin) {
      this.hmax = hmax; this.hmin = hmin || 0; this.g = min(0.8, 0.75 * max(0.05, (growth || 1.6) - 1));
      this.src = []; this.n = 0; this.ready = false;
    }
    tri(a, b, c, h, r) {
      if (!(h > 0) || h >= this.hmax) return;
      this.src.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2], r || 0, h); this.n++; this.ready = false;
    }
    seg(a, b, h, r) { this.tri(a, b, b, h, r); }
    point(p, h, r) { this.tri(p, p, p, h, r); }
    build() {
      const n = this.n, s = this.S = Float64Array.from(this.src);
      this.ready = true;
      this.idx = new Int32Array(n);
      const box = this.box = new Float64Array(6 * max(1, 2 * n)), low = this.low = new Float64Array(max(1, 2 * n)), rad = this.rad = new Float64Array(max(1, 2 * n));
      const kid = this.kid = new Int32Array(max(1, 2 * n)), cnt = this.cnt = new Int32Array(max(1, 2 * n)), idx = this.idx;
      if (!n) return this;
      const cen = new Float64Array(3 * n);
      for (let i = 0; i < n; i++) { idx[i] = i; for (let k = 0; k < 3; k++) cen[3 * i + k] = (s[NS * i + k] + s[NS * i + 3 + k] + s[NS * i + 6 + k]) / 3; }
      let used = 1;
      const stack = [[0, 0, n]];
      while (stack.length) {
        const [nd, a, b] = stack.pop(), bo = 6 * nd;
        for (let k = 0; k < 3; k++) { box[bo + k] = Infinity; box[bo + 3 + k] = -Infinity; }
        let hl = Infinity, rm = 0; const cl = [Infinity, Infinity, Infinity], ch = [-Infinity, -Infinity, -Infinity];
        for (let q = a; q < b; q++) {
          const i = idx[q], o = NS * i;
          for (let k = 0; k < 9; k++) { const v = s[o + k], c = k % 3; if (v < box[bo + c]) box[bo + c] = v; if (v > box[bo + 3 + c]) box[bo + 3 + c] = v; }
          for (let k = 0; k < 3; k++) { const v = cen[3 * i + k]; if (v < cl[k]) cl[k] = v; if (v > ch[k]) ch[k] = v; }
          if (s[o + 10] < hl) hl = s[o + 10]; if (s[o + 9] > rm) rm = s[o + 9];
        }
        low[nd] = hl; rad[nd] = rm;
        if (b - a <= 4) { kid[nd] = a; cnt[nd] = b - a; continue; }
        let ax = 0; for (let k = 1; k < 3; k++) if (ch[k] - cl[k] > ch[ax] - cl[ax]) ax = k;
        const m = (a + b) >> 1;
        nth(idx, cen, ax, a, b - 1, m);
        kid[nd] = used; cnt[nd] = 0; stack.push([used, a, m], [used + 1, m, b]); used += 2;
      }
      return this;
    }
    at(x, y, z) {
      if (!this.ready) this.build();
      let best = this.hmax; const n = this.n, g = this.g, hmin = this.hmin;
      if (n) {
        const { box, low, rad, kid, cnt, idx, S } = this, st = STK; let sp = 0;
        st[sp++] = 0;
        while (sp) {
          const nd = st[--sp], o = 6 * nd;
          if (low[nd] >= 0.95 * best) continue; // 5% slack: a point on the axis of a hole is equally far from everything
          let dx = box[o] - x, dy = box[o + 1] - y, dz = box[o + 2] - z;
          const ex = x - box[o + 3], ey = y - box[o + 4], ez = z - box[o + 5];
          if (ex > dx) dx = ex; if (ey > dy) dy = ey; if (ez > dz) dz = ez; if (dx < 0) dx = 0; if (dy < 0) dy = 0; if (dz < 0) dz = 0;
          let d = sqrt(dx * dx + dy * dy + dz * dz) - rad[nd]; if (d < 0) d = 0;
          if (low[nd] + g * d >= 0.95 * best) continue;
          if (cnt[nd]) {
            for (let q = kid[nd], e = q + cnt[nd]; q < e; q++) {
              const i = NS * idx[q], h = S[i + 10]; if (h >= best) continue;
              let r = sqrt(triDist2(S, i, x, y, z)) - S[i + 9]; if (r < 0) r = 0;
              const v = h + g * r; if (v < best) best = v;
            }
          } else {
            const a = kid[nd], b = a + 1, da = boxDist(box, 6 * a, x, y, z), db = boxDist(box, 6 * b, x, y, z);
            if (low[a] + g * da < low[b] + g * db) { st[sp++] = b; st[sp++] = a; } else { st[sp++] = a; st[sp++] = b; }
          }
        }
      }
      return best > hmin ? best : hmin;
    }
  }
  const STK = new Int32Array(256);
  const boxDist = (B, o, x, y, z) => { let dx = max(B[o] - x, x - B[o + 3], 0), dy = max(B[o + 1] - y, y - B[o + 4], 0), dz = max(B[o + 2] - z, z - B[o + 5], 0); return sqrt(dx * dx + dy * dy + dz * dz); };
  /* quickselect on an index array by one coordinate */
  function nth(idx, c, ax, lo, hi, k) {
    while (lo < hi) {
      const p = c[3 * idx[(lo + hi) >> 1] + ax]; let i = lo, j = hi;
      while (i <= j) { while (c[3 * idx[i] + ax] < p) i++; while (c[3 * idx[j] + ax] > p) j--; if (i <= j) { const t = idx[i]; idx[i++] = idx[j]; idx[j--] = t; } }
      if (k <= j) hi = j; else if (k >= i) lo = i; else return;
    }
  }
  /* squared distance from a point to the triangle stored at S[o..o+8] (degenerate triangles are fine) */
  function triDist2(S, o, x, y, z) {
    const ax = S[o], ay = S[o + 1], az = S[o + 2], abx = S[o + 3] - ax, aby = S[o + 4] - ay, abz = S[o + 5] - az, acx = S[o + 6] - ax, acy = S[o + 7] - ay, acz = S[o + 8] - az;
    const px = x - ax, py = y - ay, pz = z - az;
    const d1 = abx * px + aby * py + abz * pz, d2 = acx * px + acy * py + acz * pz;
    const q = (u, v) => { const ex = px - u * abx - v * acx, ey = py - u * aby - v * acy, ez = pz - u * abz - v * acz; return ex * ex + ey * ey + ez * ez; };
    if (d1 <= 0 && d2 <= 0) return px * px + py * py + pz * pz;
    const bb = abx * abx + aby * aby + abz * abz, cc = acx * acx + acy * acy + acz * acz, bc = abx * acx + aby * acy + abz * acz;
    const d3 = d1 - bb, d4 = d2 - bc; if (d3 >= 0 && d4 <= d3) return q(1, 0);
    const vc = d1 * d4 - d3 * d2; if (vc <= 0 && d1 >= 0 && d3 <= 0) return q(bb > 0 ? d1 / bb : 0, 0);
    const d5 = d1 - bc, d6 = d2 - cc; if (d6 >= 0 && d5 <= d6) return q(0, 1);
    const vb = d5 * d2 - d1 * d6; if (vb <= 0 && d2 >= 0 && d6 <= 0) return q(0, cc > 0 ? d2 / cc : 0);
    const va = d3 * d6 - d5 * d4; if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) { const l = d4 - d3 + d5 - d6, w = l > 0 ? (d4 - d3) / l : 0; return q(1 - w, w); }
    const s = va + vb + vc; if (!(s > 0)) return px * px + py * py + pz * pz;
    return q(vb / s, vc / s);
  }
  MS.SizeField = SizeField;
  MS.triDist2 = triDist2;

  /* ================= box tree over triangles: rays and closest points ================= */
  class TriTree {
    constructor(V, T, list) {
      const n = list ? list.length : T.length / 3;
      this.V = V; this.T = T; this.n = n;
      const idx = this.idx = new Int32Array(n), cen = new Float64Array(3 * (T.length / 3));
      for (let q = 0; q < n; q++) { const i = (idx[q] = list ? list[q] : q); for (let k = 0; k < 3; k++) cen[3 * i + k] = (V[3 * T[3 * i] + k] + V[3 * T[3 * i + 1] + k] + V[3 * T[3 * i + 2] + k]) / 3; }
      const box = this.box = new Float64Array(6 * max(1, 2 * n)), kid = this.kid = new Int32Array(max(1, 2 * n)), cnt = this.cnt = new Int32Array(max(1, 2 * n));
      let used = 1; const stack = n ? [[0, 0, n]] : [];
      while (stack.length) {
        const [nd, a, b] = stack.pop(), bo = 6 * nd;
        for (let k = 0; k < 3; k++) { box[bo + k] = Infinity; box[bo + 3 + k] = -Infinity; }
        for (let q = a; q < b; q++) for (let c = 0; c < 3; c++) { const v = 3 * T[3 * idx[q] + c]; for (let k = 0; k < 3; k++) { const w = V[v + k]; if (w < box[bo + k]) box[bo + k] = w; if (w > box[bo + 3 + k]) box[bo + 3 + k] = w; } }
        if (b - a <= 4) { kid[nd] = a; cnt[nd] = b - a; continue; }
        let ax = 0; for (let k = 1; k < 3; k++) if (box[bo + 3 + k] - box[bo + k] > box[bo + 3 + ax] - box[bo + ax]) ax = k;
        const m = (a + b) >> 1; nth(idx, cen, ax, a, b - 1, m);
        kid[nd] = used; stack.push([used, a, m], [used + 1, m, b]); used += 2;
      }
    }
    /* every hit of a ray: calls fn(triangle, distance, side) with side = sign of direction . normal */
    ray(o, d, tMax, fn) {
      if (!this.n) return;
      const { V, T, box, kid, cnt, idx } = this, st = [0], ix = 1 / d[0], iy = 1 / d[1], iz = 1 / d[2];
      while (st.length) {
        const nd = st.pop(), b = 6 * nd;
        let t0 = 0, t1 = tMax;
        for (let k = 0; k < 3; k++) {
          const inv = k === 0 ? ix : k === 1 ? iy : iz, lo = box[b + k] - o[k], hi = box[b + 3 + k] - o[k];
          if (abs(d[k]) < 1e-300) { if (lo > 0 || hi < 0) { t0 = 1; t1 = 0; break; } continue; }
          let a = lo * inv, c = hi * inv; if (a > c) { const s = a; a = c; c = s; } if (a > t0) t0 = a; if (c < t1) t1 = c;
        }
        if (t0 > t1 * (1 + 1e-12) + 1e-300) continue;
        if (!cnt[nd]) { st.push(kid[nd], kid[nd] + 1); continue; }
        for (let q = kid[nd], e = q + cnt[nd]; q < e; q++) {
          const t = idx[q], a = 3 * T[3 * t], c1 = 3 * T[3 * t + 1], c2 = 3 * T[3 * t + 2];
          const e1x = V[c1] - V[a], e1y = V[c1 + 1] - V[a + 1], e1z = V[c1 + 2] - V[a + 2], e2x = V[c2] - V[a], e2y = V[c2 + 1] - V[a + 1], e2z = V[c2 + 2] - V[a + 2];
          const px = d[1] * e2z - d[2] * e2y, py = d[2] * e2x - d[0] * e2z, pz = d[0] * e2y - d[1] * e2x, det = e1x * px + e1y * py + e1z * pz;
          if (det === 0) continue;
          const sx = o[0] - V[a], sy = o[1] - V[a + 1], sz = o[2] - V[a + 2], u = (sx * px + sy * py + sz * pz) / det; if (u < 0 || u > 1) continue;
          const qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x, v = (d[0] * qx + d[1] * qy + d[2] * qz) / det; if (v < 0 || u + v > 1) continue;
          const tt = (e2x * qx + e2y * qy + e2z * qz) / det;
          if (tt > 0 && tt < tMax) fn(t, tt, det < 0 ? 1 : -1); // det = -d.n(unnormalised)
        }
      }
    }
    /* closest triangle to a point; returns { t, d2 } and leaves it in this.hit */
    near(x, y, z, limit2) {
      const { V, T, box, kid, cnt, idx } = this; let best = limit2 == null ? Infinity : limit2, bt = -1, sp = 0; const st = STK2;
      if (this.n) st[sp++] = 0;
      while (sp) {
        const nd = st[--sp]; const d0 = boxDist(box, 6 * nd, x, y, z); if (d0 * d0 >= best) continue;
        if (cnt[nd]) {
          for (let q = kid[nd], e = q + cnt[nd]; q < e; q++) {
            const t = idx[q]; for (let c = 0; c < 3; c++) { const v = 3 * T[3 * t + c]; TMP[3 * c] = V[v]; TMP[3 * c + 1] = V[v + 1]; TMP[3 * c + 2] = V[v + 2]; }
            const d = triDist2(TMP, 0, x, y, z); if (d < best) { best = d; bt = t; }
          }
        } else {
          const a = kid[nd], da = boxDist(box, 6 * a, x, y, z), db = boxDist(box, 6 * a + 6, x, y, z);
          if (da < db) { st[sp++] = a + 1; st[sp++] = a; } else { st[sp++] = a; st[sp++] = a + 1; }
        }
      }
      return { t: bt, d2: best };
    }
    /* winding-robust inside test: majority of three skew rays */
    inside(p) {
      let yes = 0; const far = 1e30;
      for (const d of [[0.5377, 0.8339, -0.1241], [-0.6588, 0.3192, 0.6812], [0.2131, -0.5912, 0.7778]]) { let w = 0; this.ray(p, d, far, (t, r, s) => { w += s; }); if (w > 0) yes++; }
      return yes >= 2;
    }
  }
  const STK2 = new Int32Array(512), TMP = new Float64Array(9);
  MS.TriTree = TriTree;

  /* ================= true surfaces =================
     project(face, p) and normal(face, p) without garbage for the common types; anything else goes through TR.geom. */
  class Shape {
    constructor(gp) {
      this.gp = gp; const { V, T, TF } = gp;
      this.fIdx = new Map(gp.faces.map((f, i) => [f.id, i])); this.eIdx = new Map(gp.edges.map((e, i) => [e.id, i]));
      this.sign = new Float64Array(gp.faces.length).fill(1); this.cosA = new Float64Array(gp.faces.length); this.trees = new Map(); this.byFace = null; this.out = new Float64Array(3);
      /* outward sign and cone angle from the largest triangle of each face */
      const best = new Float64Array(gp.faces.length);
      for (let t = 0; t < T.length / 3; t++) {
        const fi = this.fIdx.get(TF[t]), f = gp.faces[fi]; if (!f) continue;
        const n = triN(V, T[3 * t], T[3 * t + 1], T[3 * t + 2]), A = hypot(n[0], n[1], n[2]); if (A <= best[fi]) continue; best[fi] = A;
        n[0] /= A; n[1] /= A; n[2] /= A;
        const c = [0, 1, 2].map((k) => (V[3 * T[3 * t] + k] + V[3 * T[3 * t + 1] + k] + V[3 * T[3 * t + 2] + k]) / 3);
        if (f.type === 'plane' && f.n) this.sign[fi] = n[0] * f.n[0] + n[1] * f.n[1] + n[2] * f.n[2] < 0 ? -1 : 1;
        else if (f.axis || f.type === 'sphere') {
          const o = f.type === 'sphere' ? (f.axis ? f.axis.o : f.c) : f.axis.o, d = f.axis ? f.axis.d : [0, 0, 1], r = [c[0] - o[0], c[1] - o[1], c[2] - o[2]];
          if (f.type !== 'sphere') { const a = r[0] * d[0] + r[1] * d[1] + r[2] * d[2]; r[0] -= a * d[0]; r[1] -= a * d[1]; r[2] -= a * d[2]; }
          this.sign[fi] = n[0] * r[0] + n[1] * r[1] + n[2] * r[2] < 0 ? -1 : 1; this.cosA[fi] = n[0] * d[0] + n[1] * d[1] + n[2] * d[2];
        }
      }
    }
    tree(fi) {
      let t = this.trees.get(fi); if (t) return t;
      if (!this.byFace) { this.byFace = this.gp.faces.map(() => []); for (let k = 0; k < this.gp.TF.length; k++) { const i = this.fIdx.get(this.gp.TF[k]); if (i !== undefined) this.byFace[i].push(k); } }
      t = new TriTree(this.gp.V, this.gp.T, this.byFace[fi]); this.trees.set(fi, t); return t;
    }
    project(fi, x, y, z) {
      const f = this.gp.faces[fi], o = this.out; o[0] = x; o[1] = y; o[2] = z;
      if (f.type === 'plane' && f.n && f.c) { const n = f.n, d = (x - f.c[0]) * n[0] + (y - f.c[1]) * n[1] + (z - f.c[2]) * n[2]; o[0] -= d * n[0]; o[1] -= d * n[1]; o[2] -= d * n[2]; return o; }
      if (f.type === 'cylinder' && f.axis && f.r) {
        const a = f.axis.o, d = f.axis.d; let rx = x - a[0], ry = y - a[1], rz = z - a[2]; const s = rx * d[0] + ry * d[1] + rz * d[2]; rx -= s * d[0]; ry -= s * d[1]; rz -= s * d[2];
        const r = sqrt(rx * rx + ry * ry + rz * rz); if (r > 1e-9 * f.r) { const k = f.r / r - 1; o[0] += k * rx; o[1] += k * ry; o[2] += k * rz; } return o;
      }
      if (f.type === 'free' || !TR.geom || !TR.geom.project) {
        const tr = this.tree(fi), h = tr.near(x, y, z); if (h.t >= 0) { closest(this.gp.V, this.gp.T, h.t, x, y, z, o); } return o;
      }
      const p = TR.geom.project(this.gp, f.id, [x, y, z]); if (p && p[0] === p[0]) { o[0] = p[0]; o[1] = p[1]; o[2] = p[2]; } return o;
    }
    /* outward unit normal of the face near a point, into N */
    normal(fi, x, y, z, N) {
      const f = this.gp.faces[fi], s = this.sign[fi];
      if (f.type === 'plane' && f.n) { N[0] = s * f.n[0]; N[1] = s * f.n[1]; N[2] = s * f.n[2]; return N; }
      if (f.type === 'sphere' || ((f.type === 'cylinder' || f.type === 'cone') && f.axis)) {
        const sp = f.type === 'sphere', a = sp ? (f.axis ? f.axis.o : f.c) : f.axis.o; let rx = x - a[0], ry = y - a[1], rz = z - a[2], c = 0, d = null;
        if (!sp) { d = f.axis.d; const q = rx * d[0] + ry * d[1] + rz * d[2]; rx -= q * d[0]; ry -= q * d[1]; rz -= q * d[2]; if (f.type === 'cone') c = this.cosA[fi]; }
        const r = sqrt(rx * rx + ry * ry + rz * rz);
        if (r > 0) { const k = (s * sqrt(max(0, 1 - c * c))) / r; N[0] = k * rx; N[1] = k * ry; N[2] = k * rz; if (c) { N[0] += c * d[0]; N[1] += c * d[1]; N[2] += c * d[2]; } return N; }
      }
      const h = this.tree(fi).near(x, y, z); if (h.t < 0) { N[0] = N[1] = 0; N[2] = 1; return N; }
      const T = this.gp.T, n = triN(this.gp.V, T[3 * h.t], T[3 * h.t + 1], T[3 * h.t + 2]), l = hypot(n[0], n[1], n[2]) || 1; N[0] = n[0] / l; N[1] = n[1] / l; N[2] = n[2] / l; return N;
    }
    projectEdge(ei, x, y, z) {
      const e = this.gp.edges[ei], o = this.out; o[0] = x; o[1] = y; o[2] = z;
      if (e.type === 'circle' && e.c && e.axis && e.r) {
        const a = e.c, d = e.axis; let rx = x - a[0], ry = y - a[1], rz = z - a[2]; const s = rx * d[0] + ry * d[1] + rz * d[2]; rx -= s * d[0]; ry -= s * d[1]; rz -= s * d[2];
        const r = sqrt(rx * rx + ry * ry + rz * rz); if (r > 1e-9 * e.r) { const k = e.r / r; o[0] = a[0] + k * rx; o[1] = a[1] + k * ry; o[2] = a[2] + k * rz; return o; }
      }
      if (e.type === 'line' && e.P.length >= 6) { const P = e.P, m = P.length - 3, dx = P[m] - P[0], dy = P[m + 1] - P[1], dz = P[m + 2] - P[2], l2 = dx * dx + dy * dy + dz * dz; if (l2 > 0) { const s = max(0, min(1, ((x - P[0]) * dx + (y - P[1]) * dy + (z - P[2]) * dz) / l2)); o[0] = P[0] + s * dx; o[1] = P[1] + s * dy; o[2] = P[2] + s * dz; return o; } }
      if (TR.geom && TR.geom.projectEdge) { const p = TR.geom.projectEdge(this.gp, e.id, [x, y, z]); if (p && p[0] === p[0]) { o[0] = p[0]; o[1] = p[1]; o[2] = p[2]; } }
      return o;
    }
  }
  MS.Shape = Shape;
  function closest(V, T, t, x, y, z, o) {
    const a = 3 * T[3 * t], b = 3 * T[3 * t + 1], c = 3 * T[3 * t + 2];
    const ab = [V[b] - V[a], V[b + 1] - V[a + 1], V[b + 2] - V[a + 2]], ac = [V[c] - V[a], V[c + 1] - V[a + 1], V[c + 2] - V[a + 2]], p = [x - V[a], y - V[a + 1], z - V[a + 2]];
    const dt = (u, v) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2], bb = dt(ab, ab), cc = dt(ac, ac), bc = dt(ab, ac), d1 = dt(ab, p), d2 = dt(ac, p), D = bb * cc - bc * bc;
    let u = 0, v = 0, ok = false;
    if (D > 1e-14 * bb * cc) { u = (cc * d1 - bc * d2) / D; v = (bb * d2 - bc * d1) / D; ok = u >= 0 && v >= 0 && u + v <= 1; }
    if (!ok) {
      let best = Infinity; const tryE = (s, uu, vv) => { const ex = p[0] - uu * ab[0] - vv * ac[0], ey = p[1] - uu * ab[1] - vv * ac[1], ez = p[2] - uu * ab[2] - vv * ac[2], d = ex * ex + ey * ey + ez * ez; if (d < best) { best = d; u = uu; v = vv; } };
      let s = bb > 0 ? max(0, min(1, d1 / bb)) : 0; tryE(s, s, 0); s = cc > 0 ? max(0, min(1, d2 / cc)) : 0; tryE(s, 0, s);
      const l = bb + cc - 2 * bc; s = l > 0 ? max(0, min(1, (bb - bc - d1 + d2) / l)) : 0; tryE(s, 1 - s, s);
    }
    for (let k = 0; k < 3; k++) o[k] = V[a + k] + u * ab[k] + v * ac[k];
  }
  function triN(V, a, b, c) {
    a *= 3; b *= 3; c *= 3; const ux = V[b] - V[a], uy = V[b + 1] - V[a + 1], uz = V[b + 2] - V[a + 2], vx = V[c] - V[a], vy = V[c + 1] - V[a + 1], vz = V[c + 2] - V[a + 2];
    return [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
  }
  MS.triN = triN;

  /* ================= sizes that come from the shape itself ================= */
  /* o: { angle, capture, minSize, gapK } ; adds curvature, short-edge and narrow-place sources to the field */
  MS.shapeSizes = function (gp, F, o) {
    const { V, T, TF } = gp, hmax = F.hmax, nt = T.length / 3, k2 = 2 * sin(min(PI / 2, o.angle || PI / 6) / 2), P = (i) => [V[3 * i], V[3 * i + 1], V[3 * i + 2]];
    const faces = gp.faces, fIdx = new Map(faces.map((f, i) => [f.id, i]));
    const floorH = o.minSize || 0, put = (a, b, c, h) => { h = max(h, floorH); if (h < hmax) F.tri(a, b, c, h); };
    const nrm = new Float64Array(3 * nt), ar = new Float64Array(nt);
    for (let t = 0; t < nt; t++) { const n = triN(V, T[3 * t], T[3 * t + 1], T[3 * t + 2]), l = hypot(n[0], n[1], n[2]); ar[t] = l / 2; if (l > 0) for (let k = 0; k < 3; k++) nrm[3 * t + k] = n[k] / l; }
    /* curvature */
    if (o.capture !== false) {
      const edge = new Map(), rt = new Float64Array(nt).fill(Infinity), nv = V.length / 3;
      for (let t = 0; t < nt; t++) for (let e = 0; e < 3; e++) {
        const a = T[3 * t + e], b = T[3 * t + ((e + 1) % 3)], key = a < b ? a * nv + b : b * nv + a, u = edge.get(key);
        if (u === undefined) { edge.set(key, t); continue; }
        if (TF[u] !== TF[t]) continue;
        const f = faces[fIdx.get(TF[t])]; if (!f || (f.type !== 'free' && f.type !== 'cone' && f.type !== 'torus')) continue;
        const c = nrm[3 * t] * nrm[3 * u] + nrm[3 * t + 1] * nrm[3 * u + 1] + nrm[3 * t + 2] * nrm[3 * u + 2]; if (c > 0.99999) continue;
        const th = acos(max(-1, min(1, c))), le = hypot(V[3 * a] - V[3 * b], V[3 * a + 1] - V[3 * b + 1], V[3 * a + 2] - V[3 * b + 2]) || 1e-300;
        const w = (ar[t] + ar[u]) / le, r = w / (2 * sin(min(th, PI / 2) / 2)); if (r < rt[t]) rt[t] = r; if (r < rt[u]) rt[u] = r;
      }
      /* the radius changes along a cone: cut its long triangles until each has about one radius. Not down to zero at the tip */
      const coneR = (f, p) => { const d = f.axis.d, q = [p[0] - f.axis.o[0], p[1] - f.axis.o[1], p[2] - f.axis.o[2]], s = q[0] * d[0] + q[1] * d[1] + q[2] * d[2]; return hypot(q[0] - s * d[0], q[1] - s * d[1], q[2] - s * d[2]); };
      const coneTop = new Map(); for (let t = 0; t < nt; t++) { const f = faces[fIdx.get(TF[t])]; if (f && f.type === 'cone' && f.axis) for (let c = 0; c < 3; c++) coneTop.set(f.id, max(coneTop.get(f.id) || 0, coneR(f, P(T[3 * t + c])))); }
      const coneBits = (f, a, b, c, dep) => {
        const ra = coneR(f, a), rb = coneR(f, b), rc = coneR(f, c), least = 0.1 * coneTop.get(f.id), l = max(least, min(ra, rb, rc)), h = max(least, ra, rb, rc);
        if (h < 1.4 * l || dep > 9) { if (sqrt(l * h) * k2 < hmax) put(a, b, c, sqrt(l * h) * k2); return; }
        const s = [[ra, rb, a, b, c], [rb, rc, b, c, a], [rc, ra, c, a, b]].sort((p, q) => abs(q[0] - q[1]) - abs(p[0] - p[1]))[0], m = [0, 1, 2].map((k) => (s[2][k] + s[3][k]) / 2);
        coneBits(f, s[2], m, s[4], dep + 1); coneBits(f, m, s[3], s[4], dep + 1);
      };
      for (let t = 0; t < nt; t++) {
        const f = faces[fIdx.get(TF[t])]; if (!f || f.type === 'plane') continue;
        let r = f.type === 'cylinder' || f.type === 'sphere' ? f.r : rt[t];
        if (f.type === 'cone' && f.axis) { coneBits(f, P(T[3 * t]), P(T[3 * t + 1]), P(T[3 * t + 2]), 0); continue; }
        if (r > 0 && r * k2 < hmax) put(P(T[3 * t]), P(T[3 * t + 1]), P(T[3 * t + 2]), r * k2);
      }
      for (const e of gp.edges) {
        const E = e.P, m = E.length / 3; if (e.type === 'line' || m < 3) continue;
        if (e.type === 'circle' && e.r) { if (e.r * k2 < hmax) for (let i = 0; i + 1 < m; i++) { const a = [E[3 * i], E[3 * i + 1], E[3 * i + 2]], b = [E[3 * i + 3], E[3 * i + 4], E[3 * i + 5]]; put(a, b, b, e.r * k2); } continue; }
        for (let i = 0; i + 2 < m + (e.closed ? 1 : 0); i++) {
          const q = (j) => { j = j >= m ? j - m + 1 : j; return [E[3 * j], E[3 * j + 1], E[3 * j + 2]]; }, a = q(i), b = q(i + 1), c = q(i + 2);
          const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - b[0], c[1] - b[1], c[2] - b[2]], lu = hypot(...u), lv = hypot(...v); if (!lu || !lv) continue;
          const co = (u[0] * v[0] + u[1] * v[1] + u[2] * v[2]) / (lu * lv); if (co > 0.99999) continue;
          const r = (lu + lv) / 2 / (2 * sin(acos(max(-1, co)) / 2)); if (r * k2 < hmax) { put(a, b, b, r * k2); put(b, c, c, r * k2); }
        }
      }
    }
    /* edges shorter than the element size ask for elements of about their own length */
    if (o.short !== false) for (const e of gp.edges) if (!e.closed && e.len < 0.9 * hmax) { const E = e.P; for (let i = 0; i + 1 < E.length / 3; i++) { const a = [E[3 * i], E[3 * i + 1], E[3 * i + 2]], b = [E[3 * i + 3], E[3 * i + 4], E[3 * i + 5]]; put(a, b, b, e.len * 1.1); } }
    const gapK = o.gapK || 0; if (!gapK) return;
    /* narrow strips on a face: distance between edges of the same face that don't touch */
    const byId = new Map(gp.edges.map((e) => [e.id, e]));
    const eb = new Map(gp.edges.map((e) => { const b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]; for (let i = 0; i < e.P.length; i++) { b[i % 3] = min(b[i % 3], e.P[i]); b[3 + (i % 3)] = max(b[3 + (i % 3)], e.P[i]); } return [e.id, b]; }));
    const S9 = new Float64Array(9);
    for (const f of faces) {
      const es = (f.edges || []).map((i) => byId.get(i)).filter(Boolean); if (es.length < 2) continue;
      for (const e of es) {
        const E = e.P, m = E.length / 3 - 1;
        for (let i = 0; i < m; i++) {
          const L = hypot(E[3 * i + 3] - E[3 * i], E[3 * i + 4] - E[3 * i + 1], E[3 * i + 5] - E[3 * i + 2]), ns = min(24, max(1, ceil(L / (0.5 * hmax))));
          for (let s = 0; s < ns; s++) {
            const at = (w) => [0, 1, 2].map((k) => E[3 * i + k] + (E[3 * i + 3 + k] - E[3 * i + k]) * w), p = at((s + 0.5) / ns); let best = (hmax / gapK) ** 2, hit = false;
            for (const g of es) {
              if (g === e || e.vs.some((v) => g.vs.includes(v))) continue;
              const bb = eb.get(g.id), bd = boxDist(bb, 0, p[0], p[1], p[2]); if (bd * bd >= best) continue;
              const G = g.P; for (let j = 0; j + 1 < G.length / 3; j++) { for (let k = 0; k < 6; k++) S9[k] = G[3 * j + k]; S9[6] = S9[3]; S9[7] = S9[4]; S9[8] = S9[5]; const d = triDist2(S9, 0, p[0], p[1], p[2]); if (d < best) { best = d; hit = true; } }
            }
            if (hit) { const a = at(s / ns), b = at((s + 1) / ns); put(a, b, b, gapK * sqrt(best)); }
          }
        }
      }
    }
    /* wall thickness: rays from the surface straight through the material */
    if (gp.kind !== 'solid') return;
    const tree = new TriTree(V, T), adj = new Map(faces.map((f) => [f.id, new Set()]));
    for (const e of gp.edges) if (e.faces && e.faces.length > 1 && adj.has(e.faces[0]) && adj.has(e.faces[1])) { adj.get(e.faces[0]).add(e.faces[1]); adj.get(e.faces[1]).add(e.faces[0]); }
    const flat = (id) => faces[fIdx.get(id)].type === 'plane';
    const area = ar.reduce((a, b) => a + b, 0), step = max(0.75 * hmax, sqrt(area / 6000)); let rays = 0;
    const go = (a, b, c, t, dep) => {
      const l = [[a, b], [b, c], [c, a]].map(([p, q]) => hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2])), m = max(...l);
      if (m > step && dep < 14) {
        const i = l.indexOf(m), [p, q, r] = i === 0 ? [a, b, c] : i === 1 ? [b, c, a] : [c, a, b], h = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2, (p[2] + q[2]) / 2];
        go(p, h, r, t, dep + 1); go(h, q, r, t, dep + 1); return;
      }
      if (rays++ > 40000) return;
      const n = [nrm[3 * t], nrm[3 * t + 1], nrm[3 * t + 2]], o0 = [0, 1, 2].map((k) => (a[k] + b[k] + c[k]) / 3), d = [-n[0], -n[1], -n[2]]; let best = hmax / gapK, hit = -1; const eps = 1e-7 * hmax;
      const st = [o0[0] + d[0] * eps, o0[1] + d[1] * eps, o0[2] + d[2] * eps];
      tree.ray(st, d, best, (u, r, s) => { if (s > 0 && u !== t && r < best) { best = r; hit = u; } });
      if (hit < 0) return;
      const co = -(n[0] * nrm[3 * hit] + n[1] * nrm[3 * hit + 1] + n[2] * nrm[3 * hit + 2]);
      if (co < 0.5) return;                                                               // looking at a side wall, not at the far side of a thin one
      if (TF[hit] !== TF[t] && adj.has(TF[t]) && adj.get(TF[t]).has(TF[hit]) && (co < 0.99 || (flat(TF[t]) && flat(TF[hit])))) return; // the two sides of a sharp corner: nothing to refine
      if (TF[hit] === TF[t] && co < 0.7) return;
      put(a, b, c, gapK * best);
    };
    for (let t = 0; t < nt; t++) if (ar[t] > 0) go(P(T[3 * t]), P(T[3 * t + 1]), P(T[3 * t + 2]), t, 0);
  };

  /* ================= dividing an edge curve ================= */
  /* returns arc-length positions s[0..n] for an edge polyline; closed curves leave out the repeat at the end */
  function divide(E, F, o) {
    const m = E.length / 3, cum = new Float64Array(m); let L = 0, turn = 0;
    for (let i = 1; i < m; i++) { L += hypot(E[3 * i] - E[3 * i - 3], E[3 * i + 1] - E[3 * i - 2], E[3 * i + 2] - E[3 * i - 1]); cum[i] = L; }
    for (let i = 1; i + 1 < m; i++) { const u = [0, 1, 2].map((k) => E[3 * i + k] - E[3 * i - 3 + k]), v = [0, 1, 2].map((k) => E[3 * i + 3 + k] - E[3 * i + k]), l = hypot(...u) * hypot(...v); if (l > 0) turn += acos(max(-1, min(1, (u[0] * v[0] + u[1] * v[1] + u[2] * v[2]) / l))); }
    if (!(L > 0)) return { L: 0, cum, s: [0, 0] };
    const S = [0], I = [0]; let prev = 1 / F.at(E[0], E[1], E[2]);
    for (let i = 0; i + 1 < m; i++) {
      const l = cum[i + 1] - cum[i]; if (!l) continue;
      let n = min(400, max(1, ceil((l * prev) * 2)));
      n = max(n, min(400, ceil(2 * l / F.at(E[3 * i + 3], E[3 * i + 4], E[3 * i + 5]))), min(40, ceil((l / L) * 24)));
      for (let q = 1; q <= n; q++) { const w = q / n, c = 1 / F.at(E[3 * i] + w * (E[3 * i + 3] - E[3 * i]), E[3 * i + 1] + w * (E[3 * i + 4] - E[3 * i + 1]), E[3 * i + 2] + w * (E[3 * i + 5] - E[3 * i + 2])); S.push(cum[i] + w * l); I.push(I[I.length - 1] + ((prev + c) / 2) * (l / n)); prev = c; }
    }
    const tot = I[I.length - 1];
    let n = o.div ? o.div : max(1, round(tot - 0.05));
    if (o.closed) n = max(n, o.div ? 3 : 4); else if (!o.div && turn > 0.9) n = max(n, ceil(turn / 1.1));
    const s = [0]; let j = 0;
    for (let k = 1; k < n; k++) {
      if (o.div) { s.push((L * k) / n); continue; }
      const g = (tot * k) / n; while (I[j + 1] < g) j++;
      s.push(S[j] + ((S[j + 1] - S[j]) * (g - I[j])) / (I[j + 1] - I[j] || 1));
    }
    s.push(L); return { L, cum, s };
  }
  MS.divide = divide;

  /* ================= editable triangle mesh ================= */
  class SurfMesh {
    /* vk: 0 inside a face, 1 on an edge curve, 2 fixed point. vg: index of that face, edge or vertex. TE: per triangle side, edge curve index or -1 */
    constructor(gp, F) {
      this.gp = gp; this.F = F; this.shape = new Shape(gp);
      this.P = Array.from(gp.V); const nv = gp.V.length / 3, nt = gp.T.length / 3;
      this.T = Array.from(gp.T); this.TF = new Array(nt); for (let t = 0; t < nt; t++) this.TF[t] = this.shape.fIdx.get(gp.TF[t]);
      this.TE = new Array(3 * nt).fill(-1); this.TQ = new Array(nt).fill(NaN); this.vt = Array.from({ length: nv }, () => []); this.vk = new Array(nv).fill(0); this.vg = new Array(nv).fill(-1); this.keep = new Array(nv).fill(0); this.H = new Array(nv).fill(0); this.moved = new Array(nv).fill(0);
      this.nLive = nt; this.warn = [];
      for (let t = 0; t < nt; t++) for (let c = 0; c < 3; c++) { const v = this.T[3 * t + c]; this.vt[v].push(t); if (this.vg[v] < 0) this.vg[v] = this.TF[t]; }
      /* drop zero-area duplicates with repeated corners */
      for (let t = 0; t < nt; t++) { const a = this.T[3 * t], b = this.T[3 * t + 1], c = this.T[3 * t + 2]; if (a === b || b === c || a === c) this.kill(t); }
      this.tagEdges();
      for (let v = 0; v < nv; v++) this.H[v] = F.at(this.P[3 * v], this.P[3 * v + 1], this.P[3 * v + 2]);
    }
    kill(t) { for (let c = 0; c < 3; c++) { const L = this.vt[this.T[3 * t + c]], i = L.indexOf(t); if (i >= 0) { L[i] = L[L.length - 1]; L.pop(); } } this.T[3 * t] = -1; this.nLive--; }
    add(a, b, c, f, ea, eb, ec) { const t = this.TF.length; this.T.push(a, b, c); this.TE.push(ea, eb, ec); this.TF.push(f); this.TQ.push(NaN); this.vt[a].push(t); this.vt[b].push(t); this.vt[c].push(t); this.nLive++; return t; }
    addV(x, y, z, k, g) { const v = this.vk.length; this.P.push(x, y, z); this.vk.push(k); this.vg.push(g); this.vt.push([]); this.keep.push(0); this.moved.push(0); this.H.push(this.F.at(x, y, z)); return v; }
    /* triangles that contain both a and b */
    ring(a, b) { const r = [], T = this.T; for (const t of this.vt[a]) if (T[3 * t] === b || T[3 * t + 1] === b || T[3 * t + 2] === b) r.push(t); return r; }
    sideOf(t, a, b) { const T = this.T; for (let e = 0; e < 3; e++) { const p = T[3 * t + e], q = T[3 * t + ((e + 1) % 3)]; if ((p === a && q === b) || (p === b && q === a)) return e; } return -1; }
    len(a, b) { const P = this.P; return hypot(P[3 * a] - P[3 * b], P[3 * a + 1] - P[3 * b + 1], P[3 * a + 2] - P[3 * b + 2]); }
    rel(a, b) { return (2 * this.len(a, b)) / (this.H[a] + this.H[b]); }
    /* find the mesh vertices along each geometry edge and tag the triangle sides */
    tagEdges() {
      const gp = this.gp, P = this.P; this.chain = []; this.vertNode = new Map();
      let find = null;
      const near = (x, y, z) => {
        if (!find) { find = new Map(); const b = gp.bbox || [0, 0, 0, 1, 1, 1]; find.s = 1e-6 * hypot(b[3] - b[0], b[4] - b[1], b[5] - b[2]) || 1e-9; for (let v = 0; v < this.vk.length; v++) if (this.vt[v].length) { const k = [0, 1, 2].map((c) => round(P[3 * v + c] / (4 * find.s))).join(); find.set(k, v); } }
        let best = -1, bd = (2 * find.s) ** 2; const k0 = [x, y, z].map((q) => round(q / (4 * find.s)));
        for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (let k = -1; k <= 1; k++) { const v = find.get([k0[0] + i, k0[1] + j, k0[2] + k].join()); if (v === undefined) continue; const d = (P[3 * v] - x) ** 2 + (P[3 * v + 1] - y) ** 2 + (P[3 * v + 2] - z) ** 2; if (d <= bd) { bd = d; best = v; } }
        return best;
      };
      gp.verts.forEach((q, i) => { this.vertNode.set(q.id, -1); });
      gp.edges.forEach((e, ei) => {
        const k = e.P.length / 3, ch = [];
        for (let i = 0; i < k; i++) { let v = e.vi && e.vi.length >= k - (e.closed ? 1 : 0) ? e.vi[i === k - 1 && e.closed ? 0 : i] : -1; if (v == null || v < 0) v = near(e.P[3 * i], e.P[3 * i + 1], e.P[3 * i + 2]); ch.push(v); }
        for (let i = 0; i < k; i++) if (ch[i] >= 0) { const v = ch[i]; if (this.vk[v] < 1) { this.vk[v] = 1; this.vg[v] = ei; } else if (this.vk[v] === 1 && this.vg[v] !== ei) { this.vk[v] = 2; } }
        for (let i = 0; i + 1 < k; i++) { const a = ch[i], b = ch[i + 1]; if (a < 0 || b < 0 || a === b) continue; for (const t of this.ring(a, b)) this.TE[3 * t + this.sideOf(t, a, b)] = ei; }
        this.chain.push(ch);
      });
      gp.verts.forEach((q, i) => { let v = -1; for (let ei = 0; ei < gp.edges.length && v < 0; ei++) { const e = gp.edges[ei], w = e.vs ? e.vs.indexOf(q.id) : -1; if (w >= 0) v = this.chain[ei][w === 0 ? 0 : this.chain[ei].length - 1]; } if (v < 0) v = near(q.p[0], q.p[1], q.p[2]); if (v >= 0) { this.vk[v] = 2; this.vg[v] = i; this.vertNode.set(q.id, v); } });
      /* triangle sides between two faces that no geometry edge covers still have to stay (safety for odd input) */
      for (let t = 0; t < this.TF.length; t++) if (this.T[3 * t] >= 0) for (let c = 0; c < 3; c++) if (this.TE[3 * t + c] < 0) { const a = this.T[3 * t + c], b = this.T[3 * t + ((c + 1) % 3)], r = this.ring(a, b); if (r.length !== 2 || this.TF[r[0]] !== this.TF[r[1]]) { for (const u of r) this.TE[3 * u + this.sideOf(u, a, b)] = -2; this.vk[a] = this.vk[b] = 2; } }
    }
    /* triangle quality 0..1, negative when it faces away from the true surface; also refuses strong tilt */
    qual(a, b, c, f, loose) {
      const P = this.P; a *= 3; b *= 3; c *= 3;
      const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2], vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2], wx = vx - ux, wy = vy - uy, wz = vz - uz;
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, A = sqrt(nx * nx + ny * ny + nz * nz), l = ux * ux + uy * uy + uz * uz + vx * vx + vy * vy + vz * vz + wx * wx + wy * wy + wz * wz;
      if (!(A > 0)) return -1;
      const N = this.shape.normal(f, (P[a] + P[b] + P[c]) / 3, (P[a + 1] + P[b + 1] + P[c + 1]) / 3, (P[a + 2] + P[b + 2] + P[c + 2]) / 3, NN), co = (nx * N[0] + ny * N[1] + nz * N[2]) / A;
      const q = (2 * sqrt(3) * A) / l;
      const lim = loose ? 0.1 : 0.5; if (co < lim) return co - lim - 1e-3;
      return co < 0.8 ? q * (co / 0.8) : q;
    }
    tq(t) { let q = this.TQ[t]; if (q !== q) { const T = this.T; q = this.TQ[t] = this.qual(T[3 * t], T[3 * t + 1], T[3 * t + 2], this.TF[t]); } return q; }
    /* put a vertex in the middle of side ab; at = position or null for the curve or surface point */
    split(a, b, at) {
      const r = this.ring(a, b); if (!r.length) return -1;
      const P = this.P, e0 = this.TE[3 * r[0] + this.sideOf(r[0], a, b)], f0 = this.TF[r[0]]; let x = (P[3 * a] + P[3 * b]) / 2, y = (P[3 * a + 1] + P[3 * b + 1]) / 2, z = (P[3 * a + 2] + P[3 * b + 2]) / 2, k = 0, g = f0;
      const mx = x, my = y, mz = z;
      if (at) { x = at[0]; y = at[1]; z = at[2]; k = e0 >= 0 ? 1 : e0 === -2 ? 2 : 0; g = e0 >= 0 ? e0 : f0; }
      else if (e0 >= 0) { k = 1; g = e0; const q = this.shape.projectEdge(e0, x, y, z); x = q[0]; y = q[1]; z = q[2]; } else if (e0 === -2) { k = 2; } else { const q = this.shape.project(f0, x, y, z); x = q[0]; y = q[1]; z = q[2]; }
      const v = this.addV(x, y, z, k, g);
      if (!at && (x !== mx || y !== my || z !== mz)) { // moving to the true surface must not fold a triangle over
        for (const t of r) {
          const s = this.sideOf(t, a, b), p = this.T[3 * t + s], q = this.T[3 * t + ((s + 1) % 3)], c = this.T[3 * t + ((s + 2) % 3)], f = this.TF[t], q1 = min(this.qual(p, v, c, f, true), this.qual(v, q, c, f, true));
          P[3 * v] = mx; P[3 * v + 1] = my; P[3 * v + 2] = mz; const q0 = min(this.qual(p, v, c, f, true), this.qual(v, q, c, f, true));
          if (q1 < 0.3 * q0 && q0 > 0) break; P[3 * v] = x; P[3 * v + 1] = y; P[3 * v + 2] = z;
        }
      }
      for (const t of r) {
        const s = this.sideOf(t, a, b), p = this.T[3 * t + s], q = this.T[3 * t + ((s + 1) % 3)], c = this.T[3 * t + ((s + 2) % 3)], f = this.TF[t], e = this.TE[3 * t + s], eq = this.TE[3 * t + ((s + 1) % 3)], ep = this.TE[3 * t + ((s + 2) % 3)];
        this.kill(t); this.add(p, v, c, f, e, -1, ep); this.add(v, q, c, f, e, eq, -1);
      }
      return v;
    }
    /* remove vertex a by pulling it onto b. force: only topology and folding are checked */
    collapse(a, b, force, maxLen) {
      const T = this.T, r = this.ring(a, b); if (!r.length || this.vk[a] === 2) return false;
      const e0 = this.TE[3 * r[0] + this.sideOf(r[0], a, b)];
      if (this.vk[a] === 1 && e0 !== this.vg[a]) return false;
      if (this.vk[a] === 0 && r.length !== 2) return false;
      /* link condition: the only shared neighbours are the corners opposite ab */
      const nb = new Set(); for (const t of this.vt[a]) for (let c = 0; c < 3; c++) { const v = T[3 * t + c]; if (v !== a) nb.add(v); }
      const opp = new Set(r.map((t) => T[3 * t] + T[3 * t + 1] + T[3 * t + 2] - a - b)); let shared = 0; const seen = new Set();
      for (const t of this.vt[b]) for (let c = 0; c < 3; c++) { const v = T[3 * t + c]; if (v !== b && v !== a && !seen.has(v) && nb.has(v)) { seen.add(v); shared++; if (!opp.has(v)) return false; } }
      if (shared !== opp.size) return false;
      if (this.vk[a] === 1) { // a closed curve needs three segments, and no two curves may fall together
        for (const t of r) { const c = T[3 * t] + T[3 * t + 1] + T[3 * t + 2] - a - b, s = this.TE[3 * t + this.sideOf(t, a, c)], s2 = this.TE[3 * t + this.sideOf(t, b, c)]; if (s !== -1) return false; if (s2 !== -1 && r.length === 2 && false) return false; }
      }
      /* shapes of what stays */
      let qOld = Infinity, qNew = Infinity, was = 0, now = 0;
      for (const t of this.vt[a]) {
        const i = T[3 * t], j = T[3 * t + 1], k = T[3 * t + 2], qt = this.qual(i, j, k, this.TF[t], true); qOld = min(qOld, qt); if (qt <= 1e-3) was++;
        if (i === b || j === b || k === b) continue;
        const q = this.qual(i === a ? b : i, j === a ? b : j, k === a ? b : k, this.TF[t], force > 1); if (q <= 0 && !force) return false; if (q <= 1e-3) now++; qNew = min(qNew, q);
        if (maxLen) for (const v of [i, j, k]) if (v !== a && this.rel(b, v) > maxLen) return false;
      }
      if (qNew === Infinity) return false;
      if (now && now >= was) return false; // already folded or flat spots may only get fewer
      if (!force && qNew < 0.3 && qNew < qOld) return false;
      if (force === 1 && qNew < 0.02 && qNew < qOld) return false;
      const gone = r.slice(), move = this.vt[a].filter((t) => !gone.includes(t));
      /* keep curve tags of the sides that merge */
      for (const t of gone) {
        const c = T[3 * t] + T[3 * t + 1] + T[3 * t + 2] - a - b, tag = this.TE[3 * t + this.sideOf(t, a, c)], tagB = this.TE[3 * t + this.sideOf(t, b, c)], keepTag = tag !== -1 ? tag : tagB;
        if (keepTag !== -1) { for (const u of this.ring(a, c)) this.TE[3 * u + this.sideOf(u, a, c)] = keepTag; for (const u of this.ring(b, c)) this.TE[3 * u + this.sideOf(u, b, c)] = keepTag; }
      }
      for (const t of gone) this.kill(t);
      for (const t of move) { for (let c = 0; c < 3; c++) if (T[3 * t + c] === a) T[3 * t + c] = b; this.TQ[t] = NaN; this.vt[b].push(t); }
      this.vt[a] = []; return true;
    }
    /* swap the diagonal of the two triangles on ab when that makes the worse one better */
    flip(a, b, gain) {
      const T = this.T, r = this.ring(a, b); if (r.length !== 2) return false;
      const old = min(this.tq(r[0]), this.tq(r[1])); if (old > 0.9 && !(gain < 0)) return false;
      const s0 = this.sideOf(r[0], a, b), s1 = this.sideOf(r[1], a, b), f = this.TF[r[0]]; if (this.TE[3 * r[0] + s0] !== -1 || this.TF[r[1]] !== f) return false;
      const p = T[3 * r[0] + s0], q = T[3 * r[0] + ((s0 + 1) % 3)], c = T[3 * r[0] + ((s0 + 2) % 3)], d = T[3 * r[1] + ((s1 + 2) % 3)];
      if (c === d || T[3 * r[1] + s1] !== q || this.ring(c, d).length) return false;
      const nw = min(this.qual(c, d, q, f), this.qual(d, c, p, f)); // new: (p,d,c) and (q,c,d)
      if (!(nw > old + (gain || 1e-9 + 2e-3 * abs(old)))) return false;
      if (this.gp.faces[f].type !== 'plane' && this.off(c, d, f) > max(1.03 * this.off(a, b, f), 0.08 * min(this.H[c], this.H[d]))) return false; // no chords through a curved wall
      const e1 = this.TE[3 * r[0] + ((s0 + 1) % 3)], e2 = this.TE[3 * r[0] + ((s0 + 2) % 3)], g1 = this.TE[3 * r[1] + ((s1 + 1) % 3)], g2 = this.TE[3 * r[1] + ((s1 + 2) % 3)];
      this.kill(r[0]); this.kill(r[1]);
      this.add(p, d, c, f, g1, -1, e2); this.add(q, c, d, f, e1, -1, g2);
      if (this.queue) this.queue.push(p, d, d, q, q, c, c, p); return true;
    }
    /* how far the middle of a side is from the true surface */
    off(a, b, f) { const P = this.P, x = (P[3 * a] + P[3 * b]) / 2, y = (P[3 * a + 1] + P[3 * b + 1]) / 2, z = (P[3 * a + 2] + P[3 * b + 2]) / 2, p = this.shape.project(f, x, y, z); return hypot(p[0] - x, p[1] - y, p[2] - z); }
    /* move a free vertex towards the size-weighted centre of its triangles */
    smooth(v) {
      if (this.vk[v] !== 0) return false;
      const P = this.P, T = this.T, L = this.vt[v]; if (!L.length) return false;
      let w = 0, x = 0, y = 0, z = 0, q0 = Infinity; const f = this.vg[v], ox = P[3 * v], oy = P[3 * v + 1], oz = P[3 * v + 2];
      for (const t of L) {
        const a = T[3 * t], b = T[3 * t + 1], c = T[3 * t + 2], n = triN(P, a, b, c), h = (this.H[a] + this.H[b] + this.H[c]) / 3, m = sqrt(n[0] * n[0] + n[1] * n[1] + n[2] * n[2]) / (h * h * h);
        x += (m * (P[3 * a] + P[3 * b] + P[3 * c])) / 3; y += (m * (P[3 * a + 1] + P[3 * b + 1] + P[3 * c + 1])) / 3; z += (m * (P[3 * a + 2] + P[3 * b + 2] + P[3 * c + 2])) / 3; w += m; q0 = min(q0, this.tq(t));
      }
      if (!(w > 0)) return false; x /= w; y /= w; z /= w;
      const hv = 0.02 * this.H[v]; if (q0 > 0.5 && abs(x - ox) + abs(y - oy) + abs(z - oz) < hv) return false;
      for (let k = 0, s = 1; k < 3; k++, s *= 0.5) {
        const p = this.shape.project(f, ox + s * (x - ox), oy + s * (y - oy), oz + s * (z - oz)); P[3 * v] = p[0]; P[3 * v + 1] = p[1]; P[3 * v + 2] = p[2];
        let q1 = Infinity; for (const t of L) { q1 = min(q1, this.qual(T[3 * t], T[3 * t + 1], T[3 * t + 2], f)); if (q1 <= 0 && q1 <= q0) break; }
        if ((q1 > 0 || q1 > q0 + 1e-3) && (q1 >= q0 || q1 > 0.55)) { this.moved[v] += hypot(p[0] - ox, p[1] - oy, p[2] - oz); if (this.moved[v] > 0.15 * this.H[v]) { this.H[v] = this.F.at(p[0], p[1], p[2]); this.moved[v] = 0; } for (const t of L) this.TQ[t] = NaN; return true; }
      }
      P[3 * v] = ox; P[3 * v + 1] = oy; P[3 * v + 2] = oz; return false;
    }
    /* every side once, as pairs with the lower vertex first */
    sides(fn) {
      const T = this.T;
      for (let t = 0, n = this.TF.length; t < n; t++) if (T[3 * t] >= 0) for (let e = 0; e < 3; e++) {
        const a = T[3 * t + e], b = T[3 * t + (e === 2 ? 0 : e + 1)], tag = this.TE[3 * t + e];
        if (a < b || (tag !== -1 && this.ring(a, b)[0] === t)) fn(a, b, tag); // plain sides belong to two triangles that run opposite ways
      }
    }
    /* place the wanted points on the edge curves. divs: Map edge id -> exact count */
    divideCurves(divs) {
      this.old = []; // vertices of the starting polyline that should go
      this.gp.edges.forEach((e, ei) => {
        const ch = this.chain[ei]; if (ch.some((v) => v < 0)) return;
        const E = e.P, div = divs && divs.get(e.id), D = divide(E, this.F, { closed: e.closed, div }), m = ch.length; if (!D.L) return;
        const keep = new Set([ch[0], ch[m - 1]]); let i = 0;
        const cur = ch.slice(0, m), pos = Array.from(D.cum); // current vertex chain and its positions
        for (let k = 1; k < D.s.length - 1; k++) {
          const s = D.s[k], tol = 0.02 * min(D.s[k + 1] - s, s - D.s[k - 1]);
          while (i + 1 < pos.length - 1 && pos[i + 1] <= s) i++;
          if (abs(pos[i] - s) <= tol && !keep.has(cur[i])) { keep.add(cur[i]); continue; }
          if (abs(pos[i + 1] - s) <= tol && !keep.has(cur[i + 1])) { keep.add(cur[i + 1]); continue; }
          const w = (s - pos[i]) / (pos[i + 1] - pos[i]), a = 3 * cur[i], b = 3 * cur[i + 1], P = this.P;
          const q = this.shape.projectEdge(ei, P[a] + w * (P[b] - P[a]), P[a + 1] + w * (P[b + 1] - P[a + 1]), P[a + 2] + w * (P[b + 2] - P[a + 2])), v = this.split(cur[i], cur[i + 1], [q[0], q[1], q[2]]);
          if (v < 0) continue; cur.splice(i + 1, 0, v); pos.splice(i + 1, 0, s); keep.add(v); i++;
        }
        for (const v of cur) { if (keep.has(v)) this.keep[v] = 1; else if (this.vk[v] === 1) this.old.push(v); }
      });
    }
    dropOld(force) {
      const left = [];
      for (const v of this.old) {
        if (!this.vt[v].length) continue;
        const nb = []; for (const t of this.vt[v]) for (let e = 0; e < 3; e++) { const a = this.T[3 * t + e], b = this.T[3 * t + ((e + 1) % 3)]; if ((a === v || b === v) && this.TE[3 * t + e] === this.vg[v]) { const o = a === v ? b : a; if (!nb.includes(o)) nb.push(o); } }
        nb.sort((p, q) => this.len(v, p) - this.len(v, q));
        if (!nb.some((o) => this.collapse(v, o, force))) left.push(v);
      }
      this.old = left; return left.length;
    }
    minQ() { let q = 1; const T = this.T; for (let t = 0; t < this.TF.length; t++) if (T[3 * t] >= 0) q = min(q, this.qual(T[3 * t], T[3 * t + 1], T[3 * t + 2], this.TF[t], true)); return q; }
    run(opt) {
      const o = Object.assign({ iters: 9 }, opt), T = this.T;
      this.divideCurves(o.divs);
      this.flips(30); this.dropOld(1); this.flips(30); // curve points come in as fans to far corners; swapping spreads them out
      const maxT = o.maxTri || 4e5;
      for (let it = 0; it < o.iters; it++) {
        this.changes = 0;
        /* split what is too long, longest first, so that skinny starting triangles break up evenly */
        for (let pass = 0; pass < 12; pass++) {
          const L = []; this.sides((a, b, e) => { if (e !== -1) return; const r = this.rel(a, b); if (r > 1.4 && !(r < 6 && this.needle(a, b))) L.push([r, a, b]); });
          if (!L.length) break; L.sort((p, q) => q[0] - p[0]); const top = L[0][0] * 0.5;
          for (const [r, a, b] of L) { if (r < top && r > 1.4 && L[0][0] > 2.9) break; if (this.ring(a, b).length) { this.split(a, b); this.changes++; } if (this.nLive > maxT) TR.fail('This element size would make more than ' + maxT.toLocaleString('en-US') + ' surface triangles.', 'Use a larger element size.'); }
          if (top > 1.4) { this.shorten(0.6, 1.2 * top); this.flips(1); } // halving skinny triangles leaves crowds of points; thin them before going on
        }
        if (this.old.length) this.dropOld(it > 1 ? 2 : 1);
        for (let pass = 0; pass < 4 && this.shorten(0.75, 1.45); pass++);
        this.flips(3);
        for (let k = 0; k < 2; k++) for (let v = 0; v < this.vk.length; v++) if (this.vk[v] === 0 && this.vt[v].length) this.smooth(v);
        if (it > 1 && !this.old.length && this.changes < 0.004 * this.nLive) break;
      }
      if (this.old.length) this.dropOld(2);
      this.polish();
      return this;
    }
    /* true when ab belongs to a triangle with a tiny side: splitting that only breeds more slivers */
    needle(a, b) { for (const t of this.ring(a, b)) { const c = this.T[3 * t] + this.T[3 * t + 1] + this.T[3 * t + 2] - a - b; if (this.rel(a, c) < 0.2 || this.rel(b, c) < 0.2) return true; } return false; }
    /* collapse sides shorter than lo element sizes unless that would make a side longer than hi */
    shorten(lo, hi) {
      const L = []; this.sides((a, b, e) => { if (e !== -1) return; const r = this.rel(a, b); if (r < lo) L.push([r, a, b]); }); L.sort((p, q) => p[0] - q[0]); let n = 0;
      for (const [r, a, b] of L) {
        if (!this.vt[a].length || !this.vt[b].length || !this.ring(a, b).length) continue;
        const ka = this.vk[a], kb = this.vk[b];
        const fc = r < 0.3 ? 1 : 0; // a near-duplicate point has to go even if the shapes around it are poor for now
        if (ka === 0 && (kb !== 0 || a > b) && this.collapse(a, b, fc, hi)) n++; else if (kb === 0 && this.collapse(b, a, fc, hi)) n++; else if (ka === 0 && this.collapse(a, b, fc, hi)) n++;
      }
      this.changes += n; return n;
    }
    /* swap sides until nothing improves; each swap queues the four sides around it */
    flips(n) {
      const Q = this.queue || (this.queue = []); Q.length = 0; let c = 0; this.sides((a, b, e) => { if (e === -1) Q.push(a, b); });
      const cap = Q.length * (n || 3);
      for (let i = 0; i < Q.length && i < cap; i += 2) if (this.flip(Q[i], Q[i + 1])) c++;
      Q.length = 0; return c;
    }
    /* hunt down the few poor triangles that are left */
    polish() {
      const T = this.T;
      for (let it = 0; it < 6; it++) {
        const bad = []; for (let t = 0; t < this.TF.length; t++) if (T[3 * t] >= 0) { const q = this.qual(T[3 * t], T[3 * t + 1], T[3 * t + 2], this.TF[t], true); if (q < 0.55) bad.push([q, t]); }
        if (!bad.length) break; bad.sort((p, q) => p[0] - q[0]); let n = 0;
        for (const [, t] of bad) {
          if (T[3 * t] < 0) continue; const v = [T[3 * t], T[3 * t + 1], T[3 * t + 2]], q0 = this.qual(v[0], v[1], v[2], this.TF[t], true);
          const es = [[v[0], v[1]], [v[1], v[2]], [v[2], v[0]]].sort((p, q) => this.len(q[0], q[1]) - this.len(p[0], p[1]));
          if (es.some(([a, b]) => this.flip(a, b, 0.01))) { n++; continue; }
          for (const w of v) if (this.vk[w] === 0) this.smooth(w);
          if (T[3 * t] < 0) continue; if (this.qual(v[0], v[1], v[2], this.TF[t], true) > max(0.5, q0 + 0.05)) { n++; continue; }
          const [a, b] = es[2]; // shortest side
          if (this.rel(a, b) < 0.9 && ((this.vk[a] === 0 && this.collapseIf(a, b, q0)) || (this.vk[b] === 0 && this.collapseIf(b, a, q0)))) { n++; continue; }
          /* a flat triangle with its free corner almost on the long side: pull the free corner out */
          let done = false; for (const w of v) if (this.vk[w] === 0 && !done) for (const [p, q] of es) if ((p === w || q === w) && this.collapseIf(w, p === w ? q : p, q0)) { done = true; n++; break; }
        }
        this.flips(2); for (let v = 0; v < this.vk.length; v++) if (this.vk[v] === 0 && this.vt[v].length) this.smooth(v);
        if (!n) break;
      }
    }
    collapseIf(a, b, q0) { // only when the worst triangle around a ends up better than q0
      let q = Infinity; const T = this.T; for (const t of this.vt[a]) { const i = T[3 * t], j = T[3 * t + 1], k = T[3 * t + 2]; if (i === b || j === b || k === b) continue; q = min(q, this.qual(i === a ? b : i, j === a ? b : j, k === a ? b : k, this.TF[t])); for (const v of [i, j, k]) if (v !== a && this.rel(b, v) > 1.9) return false; }
      return q > q0 + 0.02 && this.collapse(a, b, 1);
    }
    /* one new point inside triangle t */
    poke(t, pos) {
      const T = this.T, a = T[3 * t], b = T[3 * t + 1], c = T[3 * t + 2], f = this.TF[t], [e0, e1, e2] = [0, 1, 2].map((i) => this.TE[3 * t + i]), v = this.addV(pos[0], pos[1], pos[2], 0, f);
      this.kill(t); this.add(a, b, v, f, e0, -1, -1); this.add(b, c, v, f, e1, -1, -1); this.add(c, a, v, f, e2, -1, -1); return v;
    }
    /* renumber in place so that vertices and triangles have no gaps */
    compact() {
      const r = this.out(), n = r.nv; this.P = Array.from(r.P); this.T = Array.from(r.T); this.TF = Array.from(r.TF); this.TE = Array.from(r.TE); this.vk = Array.from(r.vk); this.vg = Array.from(r.vg); this.vertNode = r.vert;
      this.TQ = new Array(r.nt).fill(NaN); this.vt = Array.from({ length: n }, () => []); for (let t = 0; t < r.nt; t++) for (let c = 0; c < 3; c++) this.vt[this.T[3 * t + c]].push(t);
      this.H = new Array(n); for (let v = 0; v < n; v++) this.H[v] = this.F.at(this.P[3 * v], this.P[3 * v + 1], this.P[3 * v + 2]);
      this.keep = new Array(n).fill(0); this.moved = new Array(n).fill(0); this.nLive = r.nt; this.queue = null; this.old = []; return this;
    }
    /* compact arrays for the volume mesher */
    out() {
      const map = new Int32Array(this.vk.length).fill(-1), P = [], vk = [], vg = [], T = [], TF = [], TE = []; let n = 0;
      for (let t = 0; t < this.TF.length; t++) if (this.T[3 * t] >= 0) { for (let c = 0; c < 3; c++) { const v = this.T[3 * t + c]; if (map[v] < 0) { map[v] = n++; P.push(this.P[3 * v], this.P[3 * v + 1], this.P[3 * v + 2]); vk.push(this.vk[v]); vg.push(this.vg[v]); } T.push(map[v]); TE.push(this.TE[3 * t + c]); } TF.push(this.TF[t]); }
      const vert = new Map(); for (const [id, v] of this.vertNode) if (v >= 0 && map[v] >= 0) vert.set(id, map[v]);
      return { nv: n, P: Float64Array.from(P), vk: Uint8Array.from(vk), vg: Int32Array.from(vg), nt: TF.length, T: Int32Array.from(T), TF: Int32Array.from(TF), TE: Int32Array.from(TE), vert };
    }
  }
  const NN = new Float64Array(3);
  MS.SurfMesh = SurfMesh;
  /* one call: part + field -> clean triangles. divs: Map(edge id -> number of divisions) */
  MS.remesh = (gp, F, opt) => { const m = new SurfMesh(gp, F); m.run(opt); const r = m.out(); r.shape = m.shape; r.warn = m.warn; return r; };
  MS.skin = (gp, F, opt) => new SurfMesh(gp, F).run(opt).compact();
  /* simple facts for tests and stats */
  MS.check = function (m, F) {
    const E = new Map(); let open = 0, area = 0, vol = 0, qmin = 1, qsum = 0; const P = m.P, c0 = [P[0], P[1], P[2]];
    for (let t = 0; t < m.nt; t++) {
      const v = [m.T[3 * t], m.T[3 * t + 1], m.T[3 * t + 2]], n = triN(P, v[0], v[1], v[2]), A = hypot(...n) / 2; area += A; vol += ((P[3 * v[0]] - c0[0]) * n[0] + (P[3 * v[0] + 1] - c0[1]) * n[1] + (P[3 * v[0] + 2] - c0[2]) * n[2]) / 6;
      let l = 0; for (let e = 0; e < 3; e++) { const a = v[e], b = v[(e + 1) % 3]; l += (P[3 * a] - P[3 * b]) ** 2 + (P[3 * a + 1] - P[3 * b + 1]) ** 2 + (P[3 * a + 2] - P[3 * b + 2]) ** 2; const k = a < b ? a * m.nv + b : b * m.nv + a; E.set(k, (E.get(k) || 0) + (a < b ? 1 : 65536)); }
      const q = (4 * sqrt(3) * A) / l; qsum += q; if (q < qmin) qmin = q;
    }
    for (const c of E.values()) if (c !== 65537) open++;
    return { open, area, vol, qmin, qavg: qsum / m.nt, nt: m.nt, nv: m.nv };
  };
})();
