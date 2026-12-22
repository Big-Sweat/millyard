/* Cribwork mapped and swept meshes: hexahedra (with a few wedges) for anything that is one flat outline pushed straight through
   space, and quads for flat or cylindrical sheets.
     TR.mmap.solid(gpart, F, {quad, divs, strict}) -> piece or null when the shape can't be swept (or only badly, with strict)
     TR.mmap.sheet(gpart, F, {quad, divs, method})  -> piece or null
   piece = { X, blocks:[{type, conn, face?}], facets, lines, points } with ids of the geometry, numbered from 0.
   The flat outline is meshed by the first of these that fits:
     grid     every straight side runs along one of two square directions; round holes sit in their own ring of the grid
     disk     one circle: a soft square in the middle and a ring round it
     ring     two circles with one centre
     free     anything else: even triangles, joined in pairs to quads where the pair is well shaped */
(function () {
  'use strict';
  const TR = globalThis.TR, MM = (TR.mmap = {}), v3 = TR.v3;
  const { sqrt, abs, max, min, hypot, cos, sin, atan2, PI, round, ceil } = Math;
  const pt = (E, i) => [E[3 * i], E[3 * i + 1], E[3 * i + 2]], lerp = (a, b, w) => a.map((x, k) => x + w * (b[k] - x));

  /* ================= flat patches =================
     patch = { X:[[x,y,z]...], cells:[[3 or 4 nodes]...] counter-clockwise about n, segs:[[a, b, edge id]...], verts:{id: node}, mid(a,b,edge) } */
  function frame(gp, f, n, F, divs) {
    const es = f.edges.map((i) => gp.edges.find((e) => e.id === i)), lines = es.filter((e) => e.type === 'line'), rounds = es.filter((e) => e.closed && e.type === 'circle' && e.r);
    if (lines.length + rounds.length !== es.length) return null;
    const o = lines.length ? pt(lines[0].P, 0) : rounds[0].c, u = lines.length ? v3.unit(v3.sub(pt(lines[0].P, lines[0].P.length / 3 - 1), o)) : v3.unit(v3.sub(pt(rounds[0].P, 0), rounds[0].c)), w = v3.cross(n, u);
    return { es, lines, rounds, o, u, w, F, divs, to: (p) => { const q = v3.sub(p, o); return [v3.dot(q, u), v3.dot(q, w)]; }, from: (a, b) => [0, 1, 2].map((k) => o[k] + a * u[k] + b * w[k]) };
  }
  const around = (A, e, least) => { const d = A.divs && A.divs.get(e.id); if (d) return d; let s = 0; for (let i = 0; i < 16; i++) { const j = round((i * (e.P.length / 3 - 1)) / 16), p = pt(e.P, j); s += 1 / A.F.at(p[0], p[1], p[2]); } return max(least, (2 * PI * e.r * s) / 16); };

  function disk(A) {
    if (A.lines.length || A.rounds.length !== 1) return null;
    const e = A.rounds[0], r = e.r, m = max(2, round(around(A, e, 8) / 4)), N = 4 * m, c = A.to(e.c), X = [], cells = [], segs = [], h = (2 * PI * r) / N, nR = max(1, round((0.42 * r) / h));
    const p0 = A.to(pt(e.P, 0)), a0 = atan2(p0[1] - c[1], p0[0] - c[0]), on = (k, s) => { const a = a0 + (2 * PI * k) / N; return [c[0] + s * r * cos(a), c[1] + s * r * sin(a)]; };
    const put = (p) => { X.push(A.from(p[0], p[1])); return X.length - 1; }, s0 = 0.58, sq = (k) => { const q = Math.floor(k / m) % 4, t = (k % m) / m, a = on(q * m, s0), b = on((q + 1) * m, s0), l = lerp(a, b, t), o = on(k, s0); return lerp(l, o, 0.45); };
    const G = []; // soft square: sides 0..3 follow the rim
    for (let j = 0; j <= m; j++) { G.push([]); for (let i = 0; i <= m; i++) { const s = i / m, t = j / m, B = sq(i), T = sq(3 * m - i), L = sq((4 * m - j) % N), R = sq(m + j), c0 = sq(0), c1 = sq(m), c2 = sq(2 * m), c3 = sq(3 * m); G[j].push(put([0, 1].map((k) => (1 - t) * B[k] + t * T[k] + (1 - s) * L[k] + s * R[k] - ((1 - s) * (1 - t) * c0[k] + s * (1 - t) * c1[k] + s * t * c2[k] + (1 - s) * t * c3[k])))); } }
    for (let j = 0; j < m; j++) for (let i = 0; i < m; i++) cells.push([G[j][i], G[j][i + 1], G[j + 1][i + 1], G[j + 1][i]]);
    let prev = []; for (let k = 0; k < N; k++) prev.push(k < m ? G[0][k] : k < 2 * m ? G[k - m][m] : k < 3 * m ? G[m][3 * m - k] : G[4 * m - k][0]);
    for (let l = 1; l <= nR; l++) { const cur = []; for (let k = 0; k < N; k++) cur.push(put(lerp(sq(k), on(k, 1), l / nR))); for (let k = 0; k < N; k++) cells.push([prev[k], cur[k], cur[(k + 1) % N], prev[(k + 1) % N]]); prev = cur; }
    for (let k = 0; k < N; k++) segs.push([prev[k], prev[(k + 1) % N], e.id]);
    return { X, cells, segs };
  }
  function ring(A) {
    if (A.lines.length || A.rounds.length !== 2) return null; const [p, q] = A.rounds[0].r > A.rounds[1].r ? [A.rounds[0], A.rounds[1]] : [A.rounds[1], A.rounds[0]];
    if (v3.len(v3.sub(p.c, q.c)) > 1e-6 * p.r) return null; const c = A.to(p.c), rm = (p.r + q.r) / 2, x = A.from(c[0] + rm, c[1]), h = A.F.at(x[0], x[1], x[2]);
    const N = round((A.divs && (A.divs.get(p.id) || A.divs.get(q.id))) || max(around(A, q, 8), (2 * PI * rm) / h, 8)), nR = max(1, round((p.r - q.r) / h)), X = [], cells = [], segs = [];
    const s0 = A.to(pt(p.P, 0)), a0 = atan2(s0[1] - c[1], s0[0] - c[0]);
    for (let l = 0; l <= nR; l++) for (let k = 0; k < N; k++) { const a = a0 + (2 * PI * k) / N, r = q.r + ((p.r - q.r) * l) / nR; X.push(A.from(c[0] + r * cos(a), c[1] + r * sin(a))); }
    for (let l = 0; l < nR; l++) for (let k = 0; k < N; k++) { const k1 = (k + 1) % N; cells.push([l * N + k, (l + 1) * N + k, (l + 1) * N + k1, l * N + k1]); }
    for (let k = 0; k < N; k++) segs.push([(k + 1) % N, k, q.id], [nR * N + k, nR * N + ((k + 1) % N), p.id]);
    return { X, cells, segs };
  }
  function grid(A) {
    if (A.lines.length < 4) return null;
    const L = A.lines.map((e) => ({ id: e.id, a: A.to(pt(e.P, 0)), b: A.to(pt(e.P, e.P.length / 3 - 1)), e })), H = A.rounds.map((e) => ({ e, c: A.to(e.c), r: e.r })), all = L.flatMap((l) => [l.a, l.b]), size = max(...[0, 1].map((k) => max(...all.map((p) => p[k])) - min(...all.map((p) => p[k])))), tol = 1e-6 * size;
    for (const l of L) { const d = [abs(l.a[0] - l.b[0]), abs(l.a[1] - l.b[1])]; if (min(...d) > tol) return null; l.k = d[0] > d[1] ? 0 : 1; }
    /* every hole gets a box: up to 2.6 radii, or half way to the next hole, or all the way to a near side */
    for (const h of H) {
      h.ext = [[0, 0], [0, 0]];
      for (let k = 0; k < 2; k++) for (let s = 0; s < 2; s++) {
        const sg = s ? 1 : -1; let d = 2.6 * h.r;
        for (const l of L) if (l.k !== k) { const g = sg * (l.a[k] - h.c[k]), lo = min(l.a[1 - k], l.b[1 - k]), hi = max(l.a[1 - k], l.b[1 - k]); if (g > 0 && lo < h.c[1 - k] + h.r && hi > h.c[1 - k] - h.r && g < 1.5 * d) d = g; }
        for (const g of H) if (g !== h) { const e = sg * (g.c[k] - h.c[k]); if (e > 0 && abs(g.c[1 - k] - h.c[1 - k]) < h.r + g.r && e - g.r - h.r < 3.4 * h.r) d = min(d, h.r + (e - g.r - h.r) / 2); }
        if (d < 1.08 * h.r) return null; h.ext[k][s] = h.c[k] + sg * d;
      }
    }
    for (const g of H) for (const h of H) if (g !== h && [0, 1].every((k) => g.ext[k][0] < h.ext[k][1] - tol && h.ext[k][0] < g.ext[k][1] - tol)) return null;
    const cuts = [0, 1].map((k) => { const v = [...all.map((p) => p[k]), ...H.flatMap((h) => h.ext[k])].sort((a, b) => a - b), o = []; for (const x of v) if (!o.length || x - o[o.length - 1] > 2 * tol) o.push(x); return o; });
    const least = min(...cuts.map((c) => min(...c.slice(1).map((x, i) => x - c[i])))), hTop = min(A.F.hmax, 8 * least); if (H.length && least < 0.12 * min(A.F.hmax, ...H.map((h) => 2 * h.r))) return null;
    const at = (c, x) => { let i = 0; while (i < c.length - 1 && c[i] < x - 2 * tol) i++; return i; }, V = [0, 1].map((k) => {
      const c = cuts[k], n = c.slice(1).map((x, i) => {
        let hh = hTop; const mid = (c[i] + x) / 2; for (const l of L) if (l.k === k && min(l.a[k], l.b[k]) < mid && max(l.a[k], l.b[k]) > mid) for (const w of [0.02, 0.5, 0.98]) { const u = c[i] + w * (x - c[i]), p = k ? A.from(l.a[0], u) : A.from(u, l.a[1]); hh = min(hh, A.F.at(p[0], p[1], p[2])); }
        return max(1, round((x - c[i]) / hh));
      });
      for (const h of H) { const i0 = at(c, h.ext[k][0]), i1 = at(c, h.ext[k][1]), want = ceil(around(A, h.e, 8) / 4), have = n.slice(i0, i1).reduce((a, b) => a + b, 0); if (have < want) for (let i = i0; i < i1; i++) n[i] = ceil((n[i] * want) / have); }
      if (A.divs) for (const l of L) if (l.k === k && A.divs.has(l.id)) { const i0 = at(c, min(l.a[k], l.b[k])), i1 = at(c, max(l.a[k], l.b[k])), d = A.divs.get(l.id); let left = max(d, i1 - i0); for (let i = i0; i < i1; i++) { n[i] = i === i1 - 1 ? left : max(1, min(left - (i1 - 1 - i), round((d * (c[i + 1] - c[i])) / (c[i1] - c[i0])))); left -= n[i]; } }
      const o = [c[0]]; for (let i = 0; i + 1 < c.length; i++) for (let j = 1; j <= n[i]; j++) o.push(j === n[i] ? c[i + 1] : c[i] + ((c[i + 1] - c[i]) * j) / n[i]); return o;
    });
    const [U, W] = V, nu = U.length, nw = W.length; if (nu * nw > 4e5) return null;
    const inside = (x, y) => { let s = false; for (const l of L) if (l.k === 1) { const y0 = min(l.a[1], l.b[1]), y1 = max(l.a[1], l.b[1]); if (y > y0 && y < y1 && l.a[0] > x) s = !s; } return s; };
    const X = [], id = new Int32Array(nu * nw).fill(-1), put = (a, b) => { X.push(A.from(a, b)); return X.length - 1; }, node = (i, j) => { const k = j * nu + i; if (id[k] < 0) id[k] = put(U[i], W[j]); return id[k]; }, cells = [], segs = [], verts = {};
    const box = H.map((h) => [at(U, h.ext[0][0]), at(U, h.ext[0][1]), at(W, h.ext[1][0]), at(W, h.ext[1][1])]);
    for (let j = 0; j + 1 < nw; j++) for (let i = 0; i + 1 < nu; i++) { if (box.some((b) => i >= b[0] && i < b[1] && j >= b[2] && j < b[3])) continue; if (inside((U[i] + U[i + 1]) / 2, (W[j] + W[j + 1]) / 2)) cells.push([node(i, j), node(i + 1, j), node(i + 1, j + 1), node(i, j + 1)]); }
    H.forEach((h, q) => {
      const [i0, i1, j0, j1] = box[q], R = []; for (let i = i0; i < i1; i++) R.push([i, j0, 0, (i - i0) / (i1 - i0)]); for (let j = j0; j < j1; j++) R.push([i1, j, 1, (j - j0) / (j1 - j0)]); for (let i = i1; i > i0; i--) R.push([i, j1, 2, (i1 - i) / (i1 - i0)]); for (let j = j1; j > j0; j--) R.push([i0, j, 3, (j1 - j) / (j1 - j0)]);
      const N = R.length, ang = (i, j) => atan2(W[j] - h.c[1], U[i] - h.c[0]), C = [ang(i0, j0), ang(i1, j0), ang(i1, j1), ang(i0, j1)]; for (let k = 1; k < 4; k++) while (C[k] < C[k - 1]) C[k] += 2 * PI; C.push(C[0] + 2 * PI);
      const rim = R.map(([i, j, s, t]) => { let a = ang(i, j); while (a < C[s] - 1e-9) a += 2 * PI; const b = C[s] + t * (C[s + 1] - C[s]), m = (a + b) / 2; return [h.c[0] + h.r * cos(m), h.c[1] + h.r * sin(m)]; });
      const out = R.map(([i, j]) => [U[i], W[j]]), gap = out.reduce((s, p, k) => s + hypot(p[0] - rim[k][0], p[1] - rim[k][1]), 0) / N, h0 = (2 * PI * h.r) / N, h1 = out.reduce((s, p, k) => { const z = out[(k + 1) % N]; return s + hypot(p[0] - z[0], p[1] - z[1]); }, 0) / N, nR = max(1, round((2 * gap) / (h0 + h1))), g = nR > 1 ? (h1 / h0) ** (1 / (nR - 1)) : 1;
      let tot = 0; const st = [0]; for (let l = 0; l < nR; l++) { tot += g ** l; st.push(tot); } let prev = rim.map((p) => put(p[0], p[1]));
      for (let k = 0; k < N; k++) segs.push([prev[(k + 1) % N], prev[k], h.e.id]);
      for (let l = 1; l <= nR; l++) { const cur = R.map(([i, j], k) => { if (l === nR) return node(i, j); const p = lerp(rim[k], out[k], st[l] / tot); return put(p[0], p[1]); }); for (let k = 0; k < N; k++) cells.push([prev[k], cur[k], cur[(k + 1) % N], prev[(k + 1) % N]]); prev = cur; }
    });
    for (const l of L) { const k = l.k, c = k ? W : U, f = k ? at(U, l.a[0]) : at(W, l.a[1]), i0 = at(c, l.a[k]), i1 = at(c, l.b[k]), s = i1 > i0 ? 1 : -1; for (let i = i0; i !== i1; i += s) segs.push(k ? [node(f, i), node(f, i + s), l.id] : [node(i, f), node(i + s, f), l.id]); }
    return { X, cells, segs };
  }
  /* even triangles joined to quads; works on any sheet, not only flat ones */
  function free(sub, F, divs) {
    const m = TR.msurf.skin(sub, F, { divs }), n = m.vk.length, X = []; for (let v = 0; v < n; v++) X.push(pt(m.P, v));
    const used = new Uint8Array(m.TF.length), C = [], cells = [], faceOf = [], T = m.T, q4 = (c) => quadQ(X, c);
    m.sides((a, b, e) => { if (e !== -1) return; const r = m.ring(a, b); if (r.length !== 2) return; const s = m.sideOf(r[0], a, b), p = T[3 * r[0] + s], q = T[3 * r[0] + ((s + 1) % 3)], c = T[3 * r[0] + ((s + 2) % 3)], d = T[3 * r[1]] + T[3 * r[1] + 1] + T[3 * r[1] + 2] - a - b, w = [p, d, q, c], z = q4(w); if (z > 0.35) C.push([z, r[0], r[1], w]); });
    C.sort((a, b) => b[0] - a[0]); for (const [, a, b, w] of C) if (!used[a] && !used[b]) { used[a] = used[b] = 1; cells.push(w); faceOf.push(m.TF[a]); }
    for (let t = 0; t < m.TF.length; t++) if (!used[t]) { cells.push([T[3 * t], T[3 * t + 1], T[3 * t + 2]]); faceOf.push(m.TF[t]); }
    /* even out the free points, keeping every corner angle healthy */
    const at = Array.from({ length: n }, () => []); cells.forEach((c, i) => c.forEach((v) => at[v].push(i)));
    for (let it = 0; it < 12; it++) for (let v = 0; v < n; v++) if (m.vk[v] === 0) {
      const old = X[v], nb = new Map(); let q0 = 1; for (const i of at[v]) { const c = cells[i], k = c.indexOf(v), L = c.length; nb.set(c[(k + 1) % L], 1); nb.set(c[(k + L - 1) % L], 1); q0 = min(q0, quadQ(X, c)); }
      const s = [0, 0, 0]; for (const u of nb.keys()) for (let k = 0; k < 3; k++) s[k] += X[u][k] / nb.size; const p = m.shape.project(m.vg[v], s[0], s[1], s[2]); X[v] = [p[0], p[1], p[2]]; let q1 = 1; for (const i of at[v]) q1 = min(q1, quadQ(X, cells[i])); if (q1 < q0 && q1 < 0.6) X[v] = old;
    }
    const segs = []; m.sides((a, b, e) => { if (e >= 0) { const r = m.ring(a, b), s = m.sideOf(r[0], a, b); segs.push(T[3 * r[0] + s] === a ? [a, b, sub.edges[e].id] : [b, a, sub.edges[e].id]); } });
    const verts = {}; for (const [i, v] of m.vertNode) if (v >= 0) verts[i] = v;
    return { X, cells, segs, verts, face: faceOf.map((f) => sub.faces[f].id), shape: m.shape, fi: faceOf };
  }
  function quadQ(X, c) { const n = c.length, N = v3.unit(n === 4 ? v3.cross(v3.sub(X[c[2]], X[c[0]]), v3.sub(X[c[3]], X[c[1]])) : v3.cross(v3.sub(X[c[1]], X[c[0]]), v3.sub(X[c[2]], X[c[0]]))); let q = 1; for (let i = 0; i < n; i++) { const u = v3.sub(X[c[(i + 1) % n]], X[c[i]]), v = v3.sub(X[c[(i + n - 1) % n]], X[c[i]]); q = min(q, v3.dot(v3.cross(u, v), N) / (v3.len(u) * v3.len(v) || 1)); } return q; }
  const only = (gp, f) => { const T = []; for (let t = 0; t < gp.TF.length; t++) if (gp.TF[t] === f.id) T.push(gp.T[3 * t], gp.T[3 * t + 1], gp.T[3 * t + 2]); const edges = gp.edges.filter((e) => f.edges.includes(e.id)), vs = new Set(edges.flatMap((e) => e.vs)); return { id: gp.id, kind: 'surface', V: gp.V, T: Uint32Array.from(T), TF: new Int32Array(T.length / 3).fill(f.id), faces: [f], edges, verts: gp.verts.filter((v) => vs.has(v.id)), bbox: gp.bbox }; };
  function patch(gp, f, n, F, divs) {
    const A = frame(gp, f, n, F, divs); let p = A && (disk(A) || ring(A) || grid(A)); if (p) { p.kind = 'map'; return p; }
    p = free(only(gp, f), F, divs); p.kind = 'free'; // the skin's own winding: turn it to run about n
    const c = p.cells[0]; if (v3.dot(v3.cross(v3.sub(p.X[c[1]], p.X[c[0]]), v3.sub(p.X[c[2]], p.X[c[0]])), n) < 0) { p.cells.forEach((q) => q.reverse()); p.segs.forEach((s) => { const t = s[0]; s[0] = s[1]; s[1] = t; }); }
    return p;
  }
  const ekey = (a, b) => (a < b ? a * 1e7 + b : b * 1e7 + a);
  const curveMid = (gp, id, a, b) => { const m = lerp(a, b, 0.5), e = gp.edges.find((q) => q.id === id); if (e.type === 'line') return m; if (e.type === 'circle' && e.c && e.axis && e.r) { const q = v3.sub(m, e.c), s = v3.dot(q, e.axis), r = v3.sub(q, v3.mul(e.axis, s)), l = v3.len(r); return l > 1e-9 * e.r ? v3.add(e.c, v3.mul(r, e.r / l)) : m; } const p = TR.geom.projectEdge(gp, id, m); return [p[0], p[1], p[2]]; };

  /* ================= sweeps ================= */
  /* two flat faces that match, with every other face running straight from one to the other */
  function sweeps(gp) {
    const out = [], P = gp.faces.filter((f) => f.type === 'plane' && f.n);
    for (const a of P) for (const b of P) {
      if (a.id >= b.id || v3.dot(a.n, b.n) > -0.99999999 || abs(a.area - b.area) > 1e-5 * a.area || a.edges.length !== b.edges.length) continue;
      const d = v3.mul(a.n, -1), L = v3.dot(v3.sub(b.c, a.c), d); if (!(L > 0)) continue; if (v3.len(v3.sub(v3.sub(b.c, a.c), v3.mul(d, L))) > 1e-5 * (L + sqrt(a.area))) continue;
      const side = new Set(gp.faces.filter((f) => f !== a && f !== b).map((f) => f.id)); let ok = true;
      for (let t = 0; t < gp.TF.length && ok; t++) if (side.has(gp.TF[t])) { const n = TR.msurf.triN(gp.V, gp.T[3 * t], gp.T[3 * t + 1], gp.T[3 * t + 2]); if (abs(v3.dot(n, d)) > 1e-5 * v3.len(n)) ok = false; }
      if (!ok || gp.edges.some((e) => !a.edges.includes(e.id) && !b.edges.includes(e.id) && !(e.type === 'line' && abs(e.len - L) < 1e-5 * L))) continue;
      out.push({ a, b, d, L });
    }
    return out;
  }
  MM.sweeps = sweeps;
  MM.solid = function (gp, F, o) {
    const S = sweeps(gp); if (!S.length) return null; const divs = o.divs && o.divs.size ? o.divs : null;
    /* prefer an outline the structured patterns can do, then the largest cap */
    const rank = (s) => { const A = frame(gp, s.a, s.d, F, null); if (!A) return 1; if (disk(A) || ring(A)) return 3; return grid(A) ? 3 : 1; };
    S.forEach((s) => (s.rank = S.length > 1 ? rank(s) : 1)); S.sort((p, q) => q.rank - p.rank || q.a.area - p.a.area);
    const { a, b, d, L } = S[0], twin = new Map(), scale = 1e-4 * (L + sqrt(a.area)), mid = (e) => pt(e.P, Math.floor((e.P.length / 3 - 1) / 2)), byId = (i) => gp.edges.find((e) => e.id === i), sideOf = (e, cap) => e.faces.find((f) => f !== cap.id);
    for (const i of a.edges) { const e = byId(i), m = b.edges.map(byId).filter((q) => sideOf(q, b) === sideOf(e, a)).map((q) => [q, e.closed ? 0 : min(...[0, q.P.length / 3 - 1].map((k) => v3.len(v3.sub(pt(q.P, k), v3.add(pt(e.P, 0), v3.mul(d, L))))))]).sort((p, q) => p[1] - q[1] || 0); if (!m.length) return null; twin.set(i, m[0][0]); }
    /* a count asked for on the far cap holds for the near one too */
    const D = divs ? new Map(divs) : null; if (D) for (const [i, q] of twin) if (D.has(q.id) && !D.has(i)) D.set(i, D.get(q.id));
    const p = patch(gp, a, d, F, D), ups = gp.edges.filter((e) => !a.edges.includes(e.id) && !b.edges.includes(e.id)); let nL = 0; if (D) for (const e of ups) if (D.has(e.id)) nL = max(nL, D.get(e.id));
    if (!nL) { let h = F.hmax; for (const e of ups.slice(0, 200)) for (const w of [0, 0.5, 1]) { const q = lerp(pt(e.P, 0), pt(e.P, e.P.length / 3 - 1), w); h = min(h, F.at(q[0], q[1], q[2])); } let s = 0; for (const [x, y] of p.segs) s += v3.len(v3.sub(p.X[x], p.X[y])); h = min(h, 6 * (s / p.segs.length)); nL = max(o.quad ? 1 : 2, round(L / h)); }
    const np = p.X.length; if (p.cells.length * nL > 3e5) return null; const X = [], Q = o.quad, mids = [], mk = new Map(), tag = new Map(p.segs.map((s) => [ekey(s[0], s[1]), s[2]]));
    if (Q) for (const c of p.cells) for (let k = 0; k < c.length; k++) { const x = c[k], y = c[(k + 1) % c.length], q = ekey(x, y); if (mk.has(q)) continue; mk.set(q, mids.length); mids.push(tag.has(q) ? curveMid(gp, tag.get(q), p.X[x], p.X[y]) : lerp(p.X[x], p.X[y], 0.5)); }
    /* node numbers: whole levels carry corners then mids; half levels carry corners only */
    const nm = mids.length, lev = np + nm + (Q ? np : 0), at = (k, v) => k * lev + v, atM = (k, x, y) => k * lev + np + mk.get(ekey(x, y)), half = (k, v) => k * lev + np + nm + v, up = (q, s) => X.push(q[0] + s * d[0], q[1] + s * d[1], q[2] + s * d[2]);
    for (let k = 0; k <= nL; k++) { const s = (L * k) / nL; for (const q of p.X) up(q, s); for (const q of mids) up(q, s); if (Q && k < nL) for (const q of p.X) up(q, s + L / nL / 2); }
    const B = {}, first = []; const names = Q ? { 4: 'hex20', 3: 'wedge15' } : { 4: 'hex8', 3: 'wedge6' }; let e0 = 0;
    for (const n of [4, 3]) { const cs = p.cells.map((c, i) => [c, i]).filter((c) => c[0].length === n); if (!cs.length) continue; const type = names[n], E = TR.ET[type], conn = new Int32Array(cs.length * nL * E.npe); let w = 0; cs.forEach(([, i], j) => (first[i] = e0 + j)); for (let k = 0; k < nL; k++) for (const [c] of cs) { for (const z of [k, k + 1]) for (const v of c) conn[w++] = at(z, v); if (Q) { for (const z of [k, k + 1]) for (let i = 0; i < n; i++) conn[w++] = atM(z, c[i], c[(i + 1) % n]); for (const v of c) conn[w++] = half(k, v); } } B[n] = { type, conn, per: cs.length, e0, E }; e0 += cs.length * nL; }
    const facets = {}, elem = (i, k) => first[i] + k * B[p.cells[i].length].per, conn = (n, e, i) => B[n].conn[(e - B[n].e0) * B[n].E.npe + i];
    const put = (fid, i, k, side) => { const n = p.cells[i].length, e = elem(i, k), fc = B[n].E.faces[side], t = TR.facetType(true, fc.length), l = (facets[fid] = facets[fid] || {}), g = (l[t] = l[t] || { type: t, conn: [], elem: [], side: [] }); for (const q of fc) g.conn.push(conn(n, e, q)); g.elem.push(e); g.side.push(side); };
    p.cells.forEach((c, i) => { put(a.id, i, 0, 0); put(b.id, i, nL - 1, 1); for (let s = 0; s < c.length; s++) { const t = tag.get(ekey(c[s], c[(s + 1) % c.length])); if (t !== undefined) for (let k = 0; k < nL; k++) put(sideOf(byId(t), a), i, k, 2 + s); } });
    for (const f in facets) facets[f] = Object.values(facets[f]);
    const lines = {}, points = {}, seg = (id, x, y, m) => { const g = (lines[id] = lines[id] || { npl: Q ? 3 : 2, conn: [] }); g.conn.push(x, y); if (Q) g.conn.push(m); };
    for (const [x, y, e] of p.segs) { seg(e, at(0, x), at(0, y), Q && atM(0, x, y)); seg(twin.get(e).id, at(nL, x), at(nL, y), Q && atM(nL, x, y)); }
    const rim = [...new Set(p.segs.flatMap((s) => [s[0], s[1]]))], near = (q) => { let bv = -1, bd = scale; for (const v of rim) { const l = v3.len(v3.sub(p.X[v], q)); if (l < bd) { bd = l; bv = v; } } return bv; };
    for (const v of gp.verts) { const h = v3.dot(v3.sub(v.p, a.c), d), top = h > L / 2, n = near(v3.sub(v.p, v3.mul(d, top ? L : 0))); if (n < 0) return null; points[v.id] = at(top ? nL : 0, n); }
    for (const e of ups) { const q = pt(e.P, 0), n = near(v3.sub(q, v3.mul(d, v3.dot(v3.sub(q, a.c), d)))); if (n < 0) return null; for (let k = 0; k < nL; k++) seg(e.id, at(k, n), at(k + 1, n), Q && half(k, n)); }
    const blocks = Object.values(B).sort((x, y) => x.e0 - y.e0).map((q) => ({ type: q.type, conn: q.conn }));
    if (o.strict) { let q = 1; for (const c of p.cells) q = min(q, quadQ(p.X, c)); if (q < 0.2) return null; }
    return { X, blocks, facets, lines, points, kind: p.kind };
  };

  /* ================= sheets ================= */
  function tubeSheet(gp, F, divs) { // one thin cylinder, whole or part
    if (gp.faces.length !== 1 || gp.faces[0].type !== 'cylinder') return null; const cs = gp.edges.filter((e) => e.type === 'circle'), ls = gp.edges.filter((e) => e.type === 'line'); if (cs.length !== 2 || cs.length + ls.length !== gp.edges.length || (ls.length && ls.length !== 2)) return null;
    const f = gp.faces[0], d = f.axis.d, h = (e) => v3.dot(v3.sub(e.c, f.axis.o), d), [lo, hi] = h(cs[0]) < h(cs[1]) ? cs : [cs[1], cs[0]], full = lo.closed, A = { F, divs }, arc = lo.len / (2 * PI * lo.r), N = max(full ? 4 : 1, round(around(A, lo, 8 * arc) * ((divs && divs.has(lo.id)) ? 1 : arc))), H = h(hi) - h(lo), q = lerp(pt(lo.P, 0), v3.add(pt(lo.P, 0), v3.mul(d, H)), 0.5);
    let nH = max(1, round(H / F.at(q[0], q[1], q[2]))); if (divs) for (const e of ls) if (divs.has(e.id)) nH = divs.get(e.id); const m = (lo.P.length / 3 - 1), u = v3.unit(v3.sub(pt(lo.P, 0), lo.c)), turn = v3.dot(v3.cross(u, v3.sub(pt(lo.P, 1), lo.c)), d) > 0 ? 1 : -1, w = v3.mul(v3.cross(d, u), turn), span = 2 * PI * arc; void m;
    const X = [], cells = [], segs = [], nc = full ? N : N + 1; for (let j = 0; j <= nH; j++) for (let i = 0; i < nc; i++) { const a = (span * i) / N; X.push([0, 1, 2].map((k) => lo.c[k] + (d[k] * H * j) / nH + lo.r * (cos(a) * u[k] + sin(a) * w[k]))); }
    const id = (i, j) => j * nc + (i % nc); for (let j = 0; j < nH; j++) for (let i = 0; i < N; i++) cells.push(turn > 0 ? [id(i, j), id(i + 1, j), id(i + 1, j + 1), id(i, j + 1)] : [id(i + 1, j), id(i, j), id(i, j + 1), id(i + 1, j + 1)]);
    for (let i = 0; i < N; i++) segs.push([id(i, 0), id(i + 1, 0), lo.id], [id(i, nH), id(i + 1, nH), hi.id]);
    for (const e of ls) { const at0 = v3.len(v3.sub(pt(e.P, 0), X[0])) < 1e-5 * (lo.r + H) || v3.len(v3.sub(pt(e.P, e.P.length / 3 - 1), X[0])) < 1e-5 * (lo.r + H); for (let j = 0; j < nH; j++) segs.push([id(at0 ? 0 : N, j), id(at0 ? 0 : N, j + 1), e.id]); }
    const n = TR.msurf.triN(gp.V, gp.T[0], gp.T[1], gp.T[2]), g = pt(gp.V, gp.T[0]), r = v3.sub(g, lo.c); if (v3.dot(n, v3.sub(r, v3.mul(d, v3.dot(r, d)))) < 0) cells.forEach((c) => c.reverse());
    return { X, cells, segs };
  }
  MM.sheet = function (gp, F, o) {
    if (o.method === 'tet') return null; const divs = o.divs && o.divs.size ? o.divs : null; let p = tubeSheet(gp, F, divs);
    if (!p && gp.faces.length === 1 && gp.faces[0].type === 'plane' && gp.faces[0].n) p = patch(gp, gp.faces[0], gp.faces[0].n, F, divs);
    if (!p) p = free(gp, F, divs);
    const f0 = gp.faces[0], X = p.X.flat(), tag = new Map(p.segs.map((s) => [ekey(s[0], s[1]), s[2]])), mk = new Map(), blocks = [], shape = p.shape || (f0.type !== 'plane' ? new TR.msurf.Shape(gp) : null);
    const mid = (a, b, fi) => { const k = ekey(a, b); let m = mk.get(k); if (m !== undefined) return m; m = X.length / 3; mk.set(k, m); let q; if (tag.has(k)) q = curveMid(gp, tag.get(k), p.X[a], p.X[b]); else { q = lerp(p.X[a], p.X[b], 0.5); if (shape) { const r = shape.project(fi, q[0], q[1], q[2]); q = [r[0], r[1], r[2]]; } } X.push(q[0], q[1], q[2]); return m; };
    for (const n of [4, 3]) { const conn = [], face = []; p.cells.forEach((c, i) => { if (c.length !== n) return; conn.push(...c); if (o.quad) for (let k = 0; k < n; k++) conn.push(mid(c[k], c[(k + 1) % n], p.fi ? p.fi[i] : 0)); face.push(p.face ? p.face[i] : f0.id); }); if (conn.length) blocks.push({ type: n === 4 ? (o.quad ? 'quad8' : 'quad4') : o.quad ? 'tri6' : 'tri3', conn: Int32Array.from(conn), face }); }
    const lines = {}, points = {}; for (const [a, b, e] of p.segs) { const g = (lines[e] = lines[e] || { npl: o.quad ? 3 : 2, conn: [] }); g.conn.push(a, b); if (o.quad) g.conn.push(mid(a, b, 0)); }
    const tol = 1e-4 * hypot(gp.bbox[3] - gp.bbox[0], gp.bbox[4] - gp.bbox[1], gp.bbox[5] - gp.bbox[2]); for (const v of gp.verts) { if (p.verts && p.verts[v.id] !== undefined) { points[v.id] = p.verts[v.id]; continue; } let bd = tol; for (const [a, b] of p.segs) for (const q of [a, b]) { const l = v3.len(v3.sub(p.X[q], v.p)); if (l < bd) { bd = l; points[v.id] = q; } } }
    return { X, blocks, lines, points };
  };
  MM.patch = patch;
})();
