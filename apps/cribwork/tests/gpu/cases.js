/* Test matrices for the graphics-card solver, straight from the element routines. Runs in Node and in a worker.  TR.gpuCases[name](n) -> {A, b, o, label} */
(function () {
  'use strict';
  const TR = globalThis.TR, S = globalThis.TRSamples || (typeof require === 'function' ? require('../samples') : null), K = (TR.gpuCases = {});
  const steel = () => Object.assign({}, TR.schema.materials ? TR.schema.materials[0] : {}, { E: 2e11, nu: 0.3, k: 50, cp: 460, rho: 7850 });
  /* held at x = 0, pushed sideways at x = lx. soft(e) scales the stiffness of an element */
  K.solid = function (type, n, size, soft) {
    const m = S.box('p1', type, n, size), B = m.blocks[0], N = TR.ET[type].npe, eqOf = new Int32Array(3 * m.nn), nodes = [], dirs = []; let k = 0; for (let i = 0; i < m.nn; i++) for (let c = 0; c < 3; c++) if (m.X[3 * i] < 1e-9 * size[0]) eqOf[3 * i + c] = -1; else { eqOf[3 * i + c] = k++; nodes.push(i); dirs.push(c); }
    const eq = new Int32Array(B.ne * 3 * N); for (let e = 0; e < B.ne; e++) for (let i = 0; i < N; i++) for (let c = 0; c < 3; c++) eq[(e * N + i) * 3 + c] = eqOf[3 * B.conn[e * N + i] + c];
    const P = TR.la.pattern(k, [{ ne: B.ne, m: 3 * N, eq }]), A = TR.la.matrix(P), xe = new Float64Array(3 * N), Ke = new Float64Array(9 * N * N), mat = steel(); for (let e = 0; e < B.ne; e++) { for (let i = 0; i < N; i++) for (let c = 0; c < 3; c++) xe[3 * i + c] = m.X[3 * B.conn[e * N + i] + c]; TR.el.K(type, xe, mat, {}, Ke); A.addElem(0, e, Ke, soft ? soft(xe) : 1); }
    const b = new Float64Array(k); let tip = 0; for (let i = 0; i < m.nn; i++) if (m.X[3 * i] > size[0] * (1 - 1e-9)) tip++; for (let i = 0; i < m.nn; i++) if (m.X[3 * i] > size[0] * (1 - 1e-9)) { b[eqOf[3 * i + 2]] = 1000 / tip; b[eqOf[3 * i + 1]] = 300 / tip; }
    return { A, b, o: { nodes: Int32Array.from(nodes), dirs: Uint8Array.from(dirs), coords: m.X } };
  };
  K.heat = function (type, n, size) {
    const m = S.box('p1', type, n, size), B = m.blocks[0], N = TR.ET[type].npe, own = new Uint8Array(m.nn), b = new Float64Array(m.nn), P = TR.la.pattern(m.nn, [{ ne: B.ne, m: N, eq: B.conn }]), A = TR.la.matrix(P), xe = new Float64Array(3 * N), Ke = new Float64Array(N * N), mat = steel();
    for (let e = 0; e < B.ne; e++) { for (let i = 0; i < N; i++) for (let c = 0; c < 3; c++) xe[3 * i + c] = m.X[3 * B.conn[e * N + i] + c]; TR.el.KT(type, xe, mat, {}, Ke); A.addElem(0, e, Ke); }
    for (let i = 0; i < m.nn; i++) { b[i] = 1 / m.nn; if (m.X[3 * i] < 1e-9 * size[0]) { own[i] = 1; b[i] = 0; } } for (let c = 0; c < m.nn; c++) for (let k = P.ptr[c]; k < P.ptr[c + 1]; k++) if (own[c] || own[P.idx[k]]) A.a[k] = P.idx[k] === c ? 1 : 0;
    return { A, b, o: { scalar: true, coords: m.X } };
  };
  /* nodes that turn as well: a plate of shells, alone or growing out of the top edge of a block (then only some nodes turn). Rollers hold single directions, and
     springs tie single directions of nodes far apart, so blocks come in every shape there is. */
  K.shells = function (nx, ny, block) {
    const X = [], id = (i, j) => i * (ny + 1) + j, h = 1 / nx; for (let i = 0; i <= nx; i++) for (let j = 0; j <= ny; j++) X.push(i * h, j * h, 0.05 * Math.sin(3 * i * h)); const q4 = []; for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) q4.push(id(i, j), id(i + 1, j), id(i + 1, j + 1), id(i, j + 1));
    const ns = X.length / 3, hex = [], at = new Map(); if (block) { const node = (i, j, k) => { if (!i && !k) return id(0, j); const q = i + '/' + j + '/' + k; let v = at.get(q); if (v === undefined) { v = X.length / 3; at.set(q, v); X.push(-i * h, j * h, -k * h); } return v; }; for (let i = 0; i < block; i++) for (let j = 0; j < ny; j++) for (let k = 0; k < block; k++) hex.push(node(i + 1, j, k + 1), node(i, j, k + 1), node(i, j + 1, k + 1), node(i + 1, j + 1, k + 1), node(i + 1, j, k), node(i, j, k), node(i, j + 1, k), node(i + 1, j + 1, k)); }
    const nn = X.length / 3, eqOf = new Int32Array(6 * nn).fill(-1), nodes = [], dirs = []; let n = 0; for (let i = 0; i < nn; i++) for (let d = 0; d < (i < ns ? 6 : 3); d++) { const end = block ? X[3 * i] < -h * (block - 0.5) : X[3 * i] < 0.5 * h; if (end || (d === 2 && X[3 * i + 1] < 0.5 * h && X[3 * i] > 0.7) || (d === 4 && i % 17 === 3 && i < ns)) continue; eqOf[6 * i + d] = n++; nodes.push(i); dirs.push(d); }
    const s4 = Int32Array.from(q4, (v) => v), e4 = new Int32Array(6 * q4.length), e8 = new Int32Array(3 * hex.length), sp = []; q4.forEach((v, a) => { for (let d = 0; d < 6; d++) e4[6 * a + d] = eqOf[6 * v + d]; }); hex.forEach((v, a) => { for (let d = 0; d < 3; d++) e8[3 * a + d] = eqOf[6 * v + d]; });
    for (let i = 5; i + 40 < ns; i += 23) { const a = eqOf[6 * i + (i % 3)], b = eqOf[6 * (i + 37) + ((i + 1) % 3)]; if (a >= 0 && b >= 0) sp.push(a, b); }
    const parts = [{ ne: q4.length / 4, m: 24, eq: e4 }, { ne: sp.length / 2, m: 2, eq: Int32Array.from(sp) }]; if (hex.length) parts.push({ ne: hex.length / 8, m: 24, eq: e8 }); const P = TR.la.pattern(n, parts), A = TR.la.matrix(P), mat = steel(), xe = new Float64Array(24), Ke = new Float64Array(576);
    for (let e = 0; e < parts[0].ne; e++) { for (let a = 0; a < 4; a++) for (let c = 0; c < 3; c++) xe[3 * a + c] = X[3 * s4[4 * e + a] + c]; TR.el.K('shl4', xe, mat, { th: h / 2 }, Ke); A.addElem(0, e, Ke); } for (let e = 0; e < parts[1].ne; e++) A.addElem(1, e, Float64Array.of(1e8, -1e8, -1e8, 1e8));
    for (let e = 0; e < hex.length / 8; e++) { for (let a = 0; a < 8; a++) for (let c = 0; c < 3; c++) xe[3 * a + c] = X[3 * hex[8 * e + a] + c]; TR.el.K('hex8', xe, mat, {}, Ke); A.addElem(2, e, Ke); }
    const b = new Float64Array(n); for (let i = 0; i < ns; i++) if (X[3 * i] > 1 - 0.5 * h) { const q = eqOf[6 * i]; if (q >= 0) b[q] = 100; const z = eqOf[6 * i + 2]; if (z >= 0) b[z] = 10; } return { A, b, o: { nodes: Int32Array.from(nodes), dirs: Uint8Array.from(dirs), coords: Float64Array.from(X) } };
  };
  const half = (x) => { let s = 0; for (let i = 0; i < x.length; i += 3) s += x[i]; return s / (x.length / 3) > 0.5 ? 1e-3 : 1; };
  /* k scales the mesh; the comments give equations at k = 1 */
  K.list = {
    'tet10 block': (k) => K.solid('tet10', [8, 8, 8].map((v) => Math.round(v * k)), [1, 1, 1]),
    'hex20 block': (k) => K.solid('hex20', [10, 10, 10].map((v) => Math.round(v * k)), [1, 1, 1]),
    'hex8 block': (k) => K.solid('hex8', [16, 16, 16].map((v) => Math.round(v * k)), [1, 1, 1]),
    /* these grow wider with k at the same thickness, so the elements keep their shape (about 2 to 1) and the part gets more slender */
    'thin plate, tet10': (k) => K.solid('tet10', [Math.round(28 * k), Math.round(28 * k), 1], [Math.round(28 * k) / 28, Math.round(28 * k) / 28, 0.02]),
    'thin plate, hex20': (k) => K.solid('hex20', [Math.round(28 * k), Math.round(28 * k), 1], [Math.round(28 * k) / 28, Math.round(28 * k) / 28, 0.02]),
    /* always 100 times as long as thick; more elements along it as k grows (2 to 1 at k = 1) */
    'slender beam': (k) => K.solid('tet10', [Math.round(100 * k * k * k), 2, 2], [1, 0.01, 0.01]),
    /* the weak spot: one layer of elements six times as wide as they are thick */
    'flattened elements': (k) => K.solid('tet10', [Math.round(28 * k), Math.round(28 * k), 1], [1, 1, 0.006 / k]),
    'stiff and soft, 1000 to 1': (k) => K.solid('tet10', [8, 8, 8].map((v) => Math.round(v * k)), [1, 1, 1], half),
    'shells': (k) => K.shells(Math.round(30 * k), Math.round(20 * k), 0),
    'shells on a block': (k) => K.shells(Math.round(24 * k), Math.round(16 * k), Math.round(6 * k)),
    'heat, tet10': (k) => K.heat('tet10', [11, 11, 11].map((v) => Math.round(v * k)), [1, 1, 1])
  };
})();
