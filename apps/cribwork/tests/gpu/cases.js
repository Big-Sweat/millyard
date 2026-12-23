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
    'heat, tet10': (k) => K.heat('tet10', [11, 11, 11].map((v) => Math.round(v * k)), [1, 1, 1])
  };
})();
