/* Made-up parts, meshes and fields for looking at and testing the viewer. Nothing here is solved; the fields are textbook formulas. */
(function () {
  'use strict';
  const M = (globalThis.DEMO = {});
  /* plate with a hole: na points round, nr rings, nt layers. ids: faces 0 -x 1 +x 2 -y 3 +y 4 bottom 5 top 6 hole */
  M.plate = function (id, o) {
    const { lx = 0.2, ly = 0.1, lz = 0.012, r = 0.018, na = 48, nr = 1, nt = 1, at = [0, 0, 0], grade = 1.6 } = o || {}, X = [], q = na / 4, Q = [], side = [];
    for (let s = 0; s < 4; s++) for (let i = 0; i < q; i++) { const f = i / q; Q.push([[lx / 2, -ly / 2 + ly * f], [lx / 2 - lx * f, ly / 2], [-lx / 2, ly / 2 - ly * f], [-lx / 2 + lx * f, -ly / 2]][s]); side.push([1, 3, 0, 2][s]); }
    const node = (i, j, k) => ((i + na) % na) + na * (j + (nr + 1) * k);
    for (let k = 0; k <= nt; k++) for (let j = 0; j <= nr; j++) for (let i = 0; i < na; i++) { const [x, y] = Q[i], a = Math.atan2(y, x), f = Math.pow(j / nr, grade); X.push(at[0] + r * Math.cos(a) * (1 - f) + x * f, at[1] + r * Math.sin(a) * (1 - f) + y * f, at[2] + (lz * k) / nt); }
    const tri = [], face = [], elem = [], line = [], seen = new Set(), ln = (a, b) => { const k = a < b ? a * 1e7 + b : b * 1e7 + a; if (!seen.has(k)) { seen.add(k); line.push(a, b); } };
    let e = 0; const quad = (a, b, c, d, f) => { tri.push(a, b, c, a, c, d); face.push(f, f); elem.push(e, e); e++; ln(a, b); ln(b, c); ln(c, d); ln(d, a); };
    for (let i = 0; i < na; i++) {
      for (let j = 0; j < nr; j++) { quad(node(i, j, nt), node(i, j + 1, nt), node(i + 1, j + 1, nt), node(i + 1, j, nt), 5); quad(node(i, j, 0), node(i + 1, j, 0), node(i + 1, j + 1, 0), node(i, j + 1, 0), 4); }
      for (let k = 0; k < nt; k++) { quad(node(i, 0, k), node(i, 0, k + 1), node(i + 1, 0, k + 1), node(i + 1, 0, k), 6); quad(node(i, nr, k), node(i + 1, nr, k), node(i + 1, nr, k + 1), node(i, nr, k + 1), side[i]); }
    }
    const P = (n) => [X[3 * n], X[3 * n + 1], X[3 * n + 2]], edges = [], verts = [];
    for (const k of [0, nt]) { const c = []; for (let i = 0; i <= na; i++) c.push(...P(node(i, 0, k))); edges.push({ id: k ? 1 : 0, P: Float64Array.from(c) }); for (let s = 0; s < 4; s++) { const l = []; for (let i = 0; i <= q; i++) l.push(...P(node(s * q + i, nr, k))); edges.push({ id: 2 + s + (k ? 4 : 0), P: Float64Array.from(l) }); verts.push({ id: s + (k ? 4 : 0), p: P(node(s * q, nr, k)) }); } }
    for (let s = 0; s < 4; s++) edges.push({ id: 10 + s, P: Float64Array.from([...P(node(s * q, nr, 0)), ...P(node(s * q, nr, nt))]) });
    return { part: { id, kind: 'solid', name: id, V: Float32Array.from(X), T: Uint32Array.from(tri), TF: Int32Array.from(face), edges, verts }, X, group: { part: id, tri: Uint32Array.from(tri), face: Int32Array.from(face), elem: Int32Array.from(elem), line: Uint32Array.from(line) } };
  };
  /* stress and movement round a hole in a plate under uniform pull along x (Kirsch) */
  M.kirsch = function (X, at, r, S, E, nu) {
    const n = X.length / 3, vm = new Float32Array(n), u = new Float32Array(3 * n), sx = new Float32Array(n), G = E / (2 * (1 + nu)), k = (3 - nu) / (1 + nu);
    for (let i = 0; i < n; i++) {
      const x = X[3 * i] - at[0], y = X[3 * i + 1] - at[1], R = Math.max(Math.hypot(x, y), r), a = Math.atan2(y, x), q = (r * r) / (R * R), q2 = q * q, c = Math.cos(2 * a), s = Math.sin(2 * a);
      const sr = (S / 2) * (1 - q) + (S / 2) * (1 - 4 * q + 3 * q2) * c, st = (S / 2) * (1 + q) - (S / 2) * (1 + 3 * q2) * c, t = (-S / 2) * (1 + 2 * q - 3 * q2) * s; vm[i] = Math.sqrt(sr * sr - sr * st + st * st + 3 * t * t); sx[i] = sr * Math.cos(a) ** 2 + st * Math.sin(a) ** 2 - 2 * t * Math.sin(a) * Math.cos(a);
      const f = (S * r) / (8 * G), ux = f * ((R / r) * (k + 1) * Math.cos(a) + (2 * r) / R * ((1 + k) * Math.cos(a) + Math.cos(3 * a)) - 2 * (r / R) ** 3 * Math.cos(3 * a)), uy = f * ((R / r) * (k - 3) * Math.sin(a) + (2 * r) / R * ((1 - k) * Math.sin(a) + Math.sin(3 * a)) - 2 * (r / R) ** 3 * Math.sin(3 * a)); u[3 * i] = ux; u[3 * i + 1] = uy; u[3 * i + 2] = (-nu * (sr + st) * (X[3 * i + 2] - at[2])) / E;
    }
    return { vm, u, sx };
  };
  M.cyl = function (id, o) {
    const { r = 0.01, h = 0.05, n = 40, nh = 1, nr = 1, c = [0, 0, 0] } = o || {}, X = [], tri = [], face = [], line = [];
    for (let k = 0; k <= nh; k++) for (let i = 0; i < n; i++) { const a = (2 * Math.PI * i) / n; X.push(c[0] + r * Math.cos(a), c[1] + r * Math.sin(a), c[2] + (h * k) / nh); }
    const b0 = X.length / 3; X.push(c[0], c[1], c[2], c[0], c[1], c[2] + h); void nr;
    for (let k = 0; k < nh; k++) for (let i = 0; i < n; i++) { const a = i + n * k, b = ((i + 1) % n) + n * k; tri.push(a, b, b + n, a, b + n, a + n); face.push(0, 0); line.push(a, b, a, a + n); }
    for (let i = 0; i < n; i++) { const j = (i + 1) % n; tri.push(b0, j, i, b0 + 1, i + n * nh, j + n * nh); face.push(1, 2); line.push(i, b0, i + n * nh, b0 + 1, i + n * nh, j + n * nh); }
    const ring = (z) => { const P = []; for (let i = 0; i <= n; i++) { const a = (2 * Math.PI * i) / n; P.push(c[0] + r * Math.cos(a), c[1] + r * Math.sin(a), z); } return Float64Array.from(P); };
    return { part: { id, kind: 'solid', name: id, V: Float32Array.from(X), T: Uint32Array.from(tri), TF: Int32Array.from(face), edges: [{ id: 0, P: ring(c[2]) }, { id: 1, P: ring(c[2] + h) }], verts: [] }, X, group: { part: id, tri: Uint32Array.from(tri), face: Int32Array.from(face), elem: Int32Array.from(face, (_, i) => i), line: Uint32Array.from(line) } };
  };
  /* box with a regular grid, faces 0 -x 1 +x 2 -y 3 +y 4 -z 5 +z */
  M.box = function (id, o) {
    const { l = [0.1, 0.02, 0.01], n = [20, 4, 2], at = [0, 0, 0] } = o || {}, X = [], map = new Map(), tri = [], face = [], elem = [], line = [], seen = new Set();
    const node = (i, j, k) => { const q = i + 1e4 * (j + 1e4 * k); let m = map.get(q); if (m === undefined) { m = X.length / 3; map.set(q, m); X.push(at[0] + (l[0] * i) / n[0], at[1] + (l[1] * j) / n[1], at[2] + (l[2] * k) / n[2]); } return m; }, ln = (a, b) => { const k = a < b ? a * 1e7 + b : b * 1e7 + a; if (!seen.has(k)) { seen.add(k); line.push(a, b); } }; let e = 0;
    const quad = (a, b, c, d, f) => { tri.push(a, b, c, a, c, d); face.push(f, f); elem.push(e, e); e++; ln(a, b); ln(b, c); ln(c, d); ln(d, a); };
    for (const [ax, u, v] of [[0, 1, 2], [1, 2, 0], [2, 0, 1]]) for (const s of [0, 1]) for (let i = 0; i < n[u]; i++) for (let j = 0; j < n[v]; j++) { const at2 = (a, b) => { const p = [0, 0, 0]; p[ax] = s * n[ax]; p[u] = a; p[v] = b; return node(...p); }, a = at2(i, j), b = at2(i + 1, j), c = at2(i + 1, j + 1), d = at2(i, j + 1); if (s) quad(a, b, c, d, 2 * ax + 1); else quad(a, d, c, b, 2 * ax); }
    const edges = [], verts = [], cor = (i, j, k) => [at[0] + i * l[0], at[1] + j * l[1], at[2] + k * l[2]]; let ei = 0;
    for (const [i, j] of [[0, 0], [0, 1], [1, 0], [1, 1]]) for (const f of [(t) => cor(t, i, j), (t) => cor(i, t, j), (t) => cor(i, j, t)]) edges.push({ id: ei++, P: Float64Array.from([...f(0), ...f(1)]) });
    for (let c = 0; c < 8; c++) verts.push({ id: c, p: cor(c & 1, (c >> 1) & 1, c >> 2) });
    return { part: { id, kind: 'solid', name: id, V: Float32Array.from(X), T: Uint32Array.from(tri), TF: Int32Array.from(face), edges, verts }, X, group: { part: id, tri: Uint32Array.from(tri), face: Int32Array.from(face), elem: Int32Array.from(elem), line: Uint32Array.from(line) } };
  };
  M.torus = function (id, nu, nv, R = 0.06, r = 0.022) {
    const X = new Float32Array(3 * nu * nv), tri = new Uint32Array(6 * nu * nv), line = new Uint32Array(4 * nu * nv), v = new Float32Array(nu * nv); let t = 0, l = 0;
    for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) { const a = (2 * Math.PI * i) / nu, b = (2 * Math.PI * j) / nv, w = r * (1 + 0.12 * Math.sin(6 * a)), k = i * nv + j; X[3 * k] = (R + w * Math.cos(b)) * Math.cos(a); X[3 * k + 1] = (R + w * Math.cos(b)) * Math.sin(a); X[3 * k + 2] = w * Math.sin(b); v[k] = 1e8 * (1 + Math.sin(3 * a) * Math.cos(b)); const A = k, B = ((i + 1) % nu) * nv + j, C = ((i + 1) % nu) * nv + ((j + 1) % nv), D = i * nv + ((j + 1) % nv); tri.set([A, B, C, A, C, D], t); t += 6; line.set([A, B, A, D], l); l += 4; }
    return { X, v, group: { part: id, tri, face: new Int32Array(2 * nu * nv), elem: Int32Array.from({ length: 2 * nu * nv }, (_, i) => i >> 1), line } };
  };
  M.join = function (list) { let n = 0; const X = [], groups = []; for (const m of list) { for (const x of m.X) X.push(x); groups.push(Object.assign({}, m.group, { tri: m.group.tri.map((q) => q + n), line: m.group.line.map((q) => q + n) })); n += m.X.length / 3; } return { X: Float32Array.from(X), groups }; };
})();
