/* From loose triangles to something the solver can use: joined corners, neighbours, outward normals, sharp edges, and a tree for fast rays.
   Works for closed solids and for thin sheets, which are lit from either side. */
(function () {
  'use strict';
  const SW = globalThis.SW, mesh = (SW.mesh = {});

  /* joins corners closer than a millionth of the size and drops empty triangles */
  mesh.weld = function (P, T) {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity]; for (let i = 0; i < P.length; i++) { const c = i % 3; if (P[i] < lo[c]) lo[c] = P[i]; if (P[i] > hi[c]) hi[c] = P[i]; }
    const size = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]), tol = size * 2e-6 || 1, map = new Map(), at = new Uint32Array(P.length / 3), Q = [], U = [];
    for (let i = 0; i < at.length; i++) {
      const g = [0, 1, 2].map((c) => (P[3 * i + c] - lo[c]) / tol), b = g.map(Math.floor); let hit = -1;
      /* look in the box and its neighbours on the near side, so a pair split by a box wall still joins */
      const s = g.map((v, c) => (v - b[c] < 0.5 ? -1 : 1)); for (let m = 0; m < 8 && hit < 0; m++) { const v = map.get(b[0] + (m & 1 ? s[0] : 0) + ',' + (b[1] + (m & 2 ? s[1] : 0)) + ',' + (b[2] + (m & 4 ? s[2] : 0))); if (v !== undefined) hit = v; }
      if (hit < 0) { hit = Q.length / 3; Q.push(P[3 * i], P[3 * i + 1], P[3 * i + 2]); map.set(b.join(), hit); } at[i] = hit;
    }
    for (let t = 0; t < T.length; t += 3) { const a = at[T[t]], b = at[T[t + 1]], c = at[T[t + 2]]; if (a !== b && b !== c && c !== a) U.push(a, b, c); }
    return { P: Float64Array.from(Q), T: Uint32Array.from(U), lo, hi, size };
  };

  /* { P, T } -> model.  edgeAngle: a crease sharper than this many degrees diffracts */
  mesh.prepare = function (m, o) {
    const w = mesh.weld(m.P, m.T), { P, T } = w, n = T.length / 3, NV = P.length / 3; if (!n) throw Error('There are no triangles in this shape.');
    const pairs = new Map(); for (let t = 0; t < n; t++) for (let c = 0; c < 3; c++) { const a = T[3 * t + c], b = T[3 * t + ((c + 1) % 3)], k = a < b ? a * NV + b : b * NV + a, l = pairs.get(k); if (l) l.push(t, a < b ? 1 : -1); else pairs.set(k, [t, a < b ? 1 : -1]); }
    /* spread one winding over each connected piece, then turn closed pieces the right way out */
    const near = Array.from({ length: n }, () => []); let open = 0, odd = 0; for (const l of pairs.values()) { if (l.length === 2) open++; else if (l.length === 4) { const same = l[1] === l[3]; near[l[0]].push([l[2], same]); near[l[2]].push([l[0], same]); } else odd++; }
    const part = new Int32Array(n).fill(-1), flip = new Uint8Array(n); let parts = 0;
    for (let s = 0; s < n; s++) if (part[s] < 0) { const stack = [s]; part[s] = parts; while (stack.length) { const t = stack.pop(); for (const [q, same] of near[t]) if (part[q] < 0) { part[q] = parts; flip[q] = flip[t] ^ (same ? 1 : 0); stack.push(q); } } parts++; }
    for (let t = 0; t < n; t++) if (flip[t]) { const q = T[3 * t + 1]; T[3 * t + 1] = T[3 * t + 2]; T[3 * t + 2] = q; }
    const closed = !open && !odd; let fc = SW.shapes.facets({ P, T });
    if (closed) { const vol = new Float64Array(parts); for (let t = 0; t < n; t++) vol[part[t]] += (fc.A[t] * (fc.V[9 * t] * fc.N[3 * t] + fc.V[9 * t + 1] * fc.N[3 * t + 1] + fc.V[9 * t + 2] * fc.N[3 * t + 2])) / 3; let any = false; for (let t = 0; t < n; t++) if (vol[part[t]] < 0) { const q = T[3 * t + 1]; T[3 * t + 1] = T[3 * t + 2]; T[3 * t + 2] = q; any = true; } if (any) fc = SW.shapes.facets({ P, T }); }
    /* edges: free rims, and creases. dent = some crease folds inward, so parts can shade each other and rays can bounce between them */
    const limit = Math.cos((((o && o.edgeAngle) || 30) * Math.PI) / 180), E = []; let dent = parts > 1 || odd > 0, bow = 0;
    const N = (t) => [fc.N[3 * t], fc.N[3 * t + 1], fc.N[3 * t + 2]], pt = (i) => [P[3 * i], P[3 * i + 1], P[3 * i + 2]], third = (t, a, b) => { for (let c = 0; c < 3; c++) { const v = T[3 * t + c]; if (v !== a && v !== b) return v; } };
    for (const [k, l] of pairs) {
      const a = Math.floor(k / NV), b = k % NV, A = pt(a), B = pt(b), d = [B[0] - A[0], B[1] - A[1], B[2] - A[2]], L = Math.hypot(...d), t = d.map((v) => v / L);
      const inward = (f) => { const C = pt(third(f, a, b)), v = [C[0] - A[0], C[1] - A[1], C[2] - A[2]], s = SW.dot(v, t); return SW.unit([v[0] - s * t[0], v[1] - s * t[1], v[2] - s * t[2]]); };
      if (l.length === 2) { E.push({ a: A, t, L, x: inward(l[0]), x2: null, y: N(l[0]) }); continue; }
      const fs = []; for (let i = 0; i < l.length; i += 2) fs.push(l[i]);
      for (let i = 0; i < fs.length; i++) for (let j = i + 1; j < fs.length; j++) {
        const p = N(fs[i]), q = N(fs[j]), c = SW.dot(p, q), xi = inward(fs[i]), xj = inward(fs[j]), folded = Math.abs(SW.dot(xi, p)) > 2 || SW.dot(p, xj) > 1e-6; // the neighbour rises on the normal side
        if (folded || !closed) if (SW.dot(xi, xj) > -1 + 1e-9) dent = dent || folded || (!closed && c < 1 - 1e-9);
        if (c > limit) { bow = Math.max(bow, (Math.acos(Math.max(-1, Math.min(1, c))) * Math.min(1, 1) * Math.max((2 * fc.A[fs[i]]) / L, (2 * fc.A[fs[j]]) / L)) / 8); continue; }
        if (closed && folded) continue; E.push({ a: A, t, L, x: xi, x2: xj, y: p });
      }
    }
    return { P, T, fc, closed, dent, parts, edges: E, bow, lo: w.lo, hi: w.hi, size: w.size, tree: mesh.tree(fc), openEdges: open, oddEdges: odd };
  };

  /* bounding-box tree over the triangles, split at the middle of the longest side */
  mesh.tree = function (fc) {
    const n = fc.n, V = fc.V, order = Uint32Array.from({ length: n }, (_, i) => i), cen = new Float64Array(3 * n), box = [], node = []; // node: [first, count] for a leaf, [right child, -1] otherwise; the left child is next
    for (let t = 0; t < n; t++) for (let c = 0; c < 3; c++) cen[3 * t + c] = (V[9 * t + c] + V[9 * t + 3 + c] + V[9 * t + 6 + c]) / 3;
    const build = (s, e) => {
      const id = node.length / 2, lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity], cl = [Infinity, Infinity, Infinity], ch = [-Infinity, -Infinity, -Infinity];
      for (let i = s; i < e; i++) { const t = order[i]; for (let c = 0; c < 3; c++) { for (let v = 0; v < 9; v += 3) { const x = V[9 * t + v + c]; if (x < lo[c]) lo[c] = x; if (x > hi[c]) hi[c] = x; } const x = cen[3 * t + c]; if (x < cl[c]) cl[c] = x; if (x > ch[c]) ch[c] = x; } }
      node.push(s, e - s); box.push(...lo, ...hi); if (e - s <= 4) return;
      let ax = 0; for (let c = 1; c < 3; c++) if (ch[c] - cl[c] > ch[ax] - cl[ax]) ax = c; const mid = (cl[ax] + ch[ax]) / 2; let i = s, j = e - 1;
      while (i <= j) { if (cen[3 * order[i] + ax] < mid) i++; else { const q = order[i]; order[i] = order[j]; order[j--] = q; } } if (i === s || i === e) { i = (s + e) >> 1; order.subarray(s, e).sort((p, q) => cen[3 * p + ax] - cen[3 * q + ax]); }
      build(s, i); node[2 * id] = node.length / 2; node[2 * id + 1] = -1; build(i, e);
    };
    build(0, n); const X = new Float64Array(9 * n); // corner and two sides, in tree order
    for (let i = 0; i < n; i++) { const t = 9 * order[i]; for (let c = 0; c < 3; c++) { X[9 * i + c] = V[t + c]; X[9 * i + 3 + c] = V[t + 3 + c] - V[t + c]; X[9 * i + 6 + c] = V[t + 6 + c] - V[t + c]; } }
    return { box: Float64Array.from(box), node: Int32Array.from(node), order, X };
  };
  /* nearest hit along a ray, beyond `near`: returns the triangle or -1, with the distance in hit.t.  any: stop at the first one found */
  const stack = new Int32Array(128), hit = (mesh.hit = { t: 0 });
  mesh.ray = function (tree, ox, oy, oz, dx, dy, dz, near, any) {
    const { box, node, order, X } = tree, ix = 1 / dx, iy = 1 / dy, iz = 1 / dz; let sp = 0, best = Infinity, who = -1; stack[sp++] = 0;
    while (sp) {
      const q = stack[--sp], b = 6 * q; let a0 = (box[b] - ox) * ix, a1 = (box[b + 3] - ox) * ix, lo = a0 < a1 ? a0 : a1, hi = a0 < a1 ? a1 : a0;
      if (dx === 0) { if (ox < box[b] || ox > box[b + 3]) continue; lo = -Infinity; hi = Infinity; }
      if (dy === 0) { if (oy < box[b + 1] || oy > box[b + 4]) continue; } else { a0 = (box[b + 1] - oy) * iy; a1 = (box[b + 4] - oy) * iy; if (a0 > a1) { const s = a0; a0 = a1; a1 = s; } if (a0 > lo) lo = a0; if (a1 < hi) hi = a1; }
      if (dz === 0) { if (oz < box[b + 2] || oz > box[b + 5]) continue; } else { a0 = (box[b + 2] - oz) * iz; a1 = (box[b + 5] - oz) * iz; if (a0 > a1) { const s = a0; a0 = a1; a1 = s; } if (a0 > lo) lo = a0; if (a1 < hi) hi = a1; }
      if (hi < near || lo > hi * (hi > 0 ? 1.0000001 : 1) + 1e-300 || lo > best) continue;
      if (node[2 * q + 1] < 0) { stack[sp++] = node[2 * q]; stack[sp++] = q + 1; continue; }
      for (let i = node[2 * q], e = i + node[2 * q + 1]; i < e; i++) {
        const o = 9 * i, ux = X[o + 3], uy = X[o + 4], uz = X[o + 5], vx = X[o + 6], vy = X[o + 7], vz = X[o + 8], px = dy * vz - dz * vy, py = dz * vx - dx * vz, pz = dx * vy - dy * vx, det = ux * px + uy * py + uz * pz; if (det > -1e-300 && det < 1e-300) continue;
        const f = 1 / det, sx = ox - X[o], sy = oy - X[o + 1], sz = oz - X[o + 2], u = f * (sx * px + sy * py + sz * pz); if (u < -1e-9 || u > 1 + 1e-9) continue;
        const qx = sy * uz - sz * uy, qy = sz * ux - sx * uz, qz = sx * uy - sy * ux, v = f * (dx * qx + dy * qy + dz * qz); if (v < -1e-9 || u + v > 1 + 1e-9) continue;
        const t = f * (vx * qx + vy * qy + vz * qz); if (t > near && t < best) { best = t; who = order[i]; if (any) { hit.t = t; return who; } }
      }
    }
    hit.t = best; return who;
  };
})();
