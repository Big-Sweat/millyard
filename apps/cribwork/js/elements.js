/* Cribwork element library: shape functions, quadrature, and element matrices for solids, 2D, shells and beams.
   Matrices are full, row-major Float64Array. Stress and strain order xx yy zz xy yz xz with engineering shear.

   Conventions the callers need to know
   - Unknowns per node: solids 3; 2D (o.flat = 'pstress' | 'pstrain' | 'axi') 2; shells and beams 6 (ux uy uz rx ry rz).
     xe is always 3 numbers per node; 2D reads x and y. Axisymmetric is about Y: x is the radius, zz is the hoop direction, everything is per full turn (2πr).
   - o.th = thickness for shells, plane stress and plane strain (default 1). o.T = temperature the stiffness is taken at.
   - Facet calls (facet, press) always use 3 numbers per facet node in and out, also for 2D (the third is 0). Kf is (3n) x (3n).
     line2/line3 with o.flat: q and p in Pa, times thickness or 2πr. Without o.flat: q is force per length.
     Pressure on a shell acts against its normal when positive.
   - A line load on a beam: TR.el.body('beam2', xe, q/A at each node, ...) gives the consistent end moments too.
   - Shell offset o.off: 'mid' | 'top' | 'bot' (which surface the nodes lie on) or metres from the nodes to the middle surface along the normal.
   - nl: rotations in ue are total rotation vectors that the solver adds up component by component; moments are conjugate to them.
   - Orthotropic axes are the global axes; on shells, axis 1 is global X laid onto the surface; beams use Ex and Gxy.
   - locate returns also `out` (how far outside, in natural units) and `d` (distance from the point to the element). */
(function () {
  'use strict';
  const TR = (globalThis.TR = globalThis.TR || {});
  const EL = (TR.el = TR.el || {}), ET = TR.ET, MT = TR.mat = TR.mat || {};
  const F64 = Float64Array, sqrt = Math.sqrt, abs = Math.abs, PI = Math.PI;

  /* =====================================================================
     Quadrature. Points are natural coordinates (r,s,t).
     tet: corners 000 100 010 001; tri the same in 2D; hex and quad -1..1; wedge triangle x -1..1; pyramid base -1..1 at t=0, apex t=1
     ===================================================================== */
  const G1 = { 1: [[0, 2]], 2: [[-1 / sqrt(3), 1], [1 / sqrt(3), 1]], 3: [[-sqrt(0.6), 5 / 9], [0, 8 / 9], [sqrt(0.6), 5 / 9]] };
  const TRI = {
    1: [[1 / 3, 1 / 3, 0.5]],
    3: [[1 / 6, 1 / 6, 1 / 6], [2 / 3, 1 / 6, 1 / 6], [1 / 6, 2 / 3, 1 / 6]],
    6: tri3(0.445948490915965, 0.223381589678011).concat(tri3(0.091576213509771, 0.109951743655322)),
    7: [[1 / 3, 1 / 3, 0.1125]].concat(tri3(0.470142064105115, 0.132394152788506), tri3(0.101286507323456, 0.125939180544827))
  };
  function tri3(a, w) { return [[a, a, w / 2], [1 - 2 * a, a, w / 2], [a, 1 - 2 * a, w / 2]]; }
  const TET4 = (() => { const a = (5 - sqrt(5)) / 20, b = 1 - 3 * a, w = 1 / 24; return [[a, a, a, w], [b, a, a, w], [a, b, a, w], [a, a, b, w]]; })();
  const TET14 = (() => {
    const out = [], c = (a, w) => { const b = 1 - 3 * a; out.push([a, a, a, w / 6], [b, a, a, w / 6], [a, b, a, w / 6], [a, a, b, w / 6]); };
    c(0.3108859192633006, 0.11268792571801585); c(0.09273525031089123, 0.07349304311636195);
    const a = 0.04550370412564965, b = 0.5 - a, w = 0.04254602077708147 / 6;
    out.push([a, a, b, w], [a, b, a, w], [b, a, a, w], [a, b, b, w], [b, a, b, w], [b, b, a, w]);
    return out;
  })();
  /* Gauss points on 0..1 with weight u² (u = 1 - t) for pyramids */
  const JAC = {
    2: [0.4558481559887747, 0.8774851773445586],
    3: [0.2949977901115016, 0.6529962339619537, 0.9270059759268500]
  };
  function jacobi(n) {
    const u = JAC[n], w = [];
    for (let i = 0; i < n; i++) {                                  // weight = moment of the Lagrange polynomial
      let c = [1], d = 1;
      for (let j = 0; j < n; j++) if (j !== i) { const q = new Array(c.length + 1).fill(0); c.forEach((v, k) => { q[k + 1] += v; q[k] -= v * u[j]; }); c = q; d *= u[i] - u[j]; }
      w.push(c.reduce((s, v, k) => s + v / (k + 3), 0) / d);
    }
    return u.map((q, i) => [1 - q, w[i]]);
  }
  const cube = (n) => { const o = []; for (const t of G1[n]) for (const s of G1[n]) for (const r of G1[n]) o.push([r[0], s[0], t[0], r[1] * s[1] * t[1]]); return o; };
  const square = (n) => { const o = []; for (const s of G1[n]) for (const r of G1[n]) o.push([r[0], s[0], 0, r[1] * s[1]]); return o; };
  const prism = (nt, nz) => { const o = []; for (const z of G1[nz]) for (const p of TRI[nt]) o.push([p[0], p[1], z[0], p[2] * z[1]]); return o; };
  const pyram = (n, nz) => { const o = []; for (const z of jacobi(nz)) for (const s of G1[n]) for (const r of G1[n]) o.push([r[0] * (1 - z[0]), s[0] * (1 - z[0]), z[0], r[1] * s[1] * z[1]]); return o; };
  const flat3 = (a) => a.map((p) => [p[0], p[1], 0, p[2]]);
  const RULE = {
    tet1: [[0.25, 0.25, 0.25, 1 / 6]], tet4: TET4, tet14: TET14,
    hex8: cube(2), hex27: cube(3),
    /* 14 points, exact to degree 5: corners first so that point i is the one nearest node-order of the 2x2x2 rule */
    hex14: (() => { const a = sqrt(19 / 33), b = sqrt(19 / 30), v = 121 / 361, w = 320 / 361, o = []; for (const t of [-a, a]) for (const s of [-a, a]) for (const r of [-a, a]) o.push([r, s, t, v]); for (const q of [-b, b]) o.push([q, 0, 0, w], [0, q, 0, w], [0, 0, q, w]); return o; })(),
    wed6: prism(3, 2), wed9: prism(3, 3), wed18: prism(6, 3),
    pyr8: pyram(2, 2), pyr18: pyram(3, 2), pyr27: pyram(3, 3),
    tri1: flat3(TRI[1]), tri3: flat3(TRI[3]), tri6: flat3(TRI[6]), tri7: flat3(TRI[7]), quad4: square(2), quad9: square(3),
    line1: G1[1].map((p) => [p[0], 0, 0, p[1]]), line2: G1[2].map((p) => [p[0], 0, 0, p[1]]), line3: G1[3].map((p) => [p[0], 0, 0, p[1]])
  };

  /* =====================================================================
     Shape functions. dN is 3 per node (d/dr, d/ds, d/dt), unused ones zero.
     ===================================================================== */
  const HX = [[-1, -1, -1], [1, -1, -1], [1, 1, -1], [-1, 1, -1], [-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]];
  const mids = (type, C) => ET[type].edges.map(([a, b]) => C[a].map((v, i) => (v + C[b][i]) / 2));
  const TC = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1]], WC = [[0, 0, -1], [1, 0, -1], [0, 1, -1], [0, 0, 1], [1, 0, 1], [0, 1, 1]];
  const PC = [[-1, -1, 0], [1, -1, 0], [1, 1, 0], [-1, 1, 0], [0, 0, 1]], QC = HX.slice(0, 4).map((p) => [p[0], p[1], 0]), RC = TC.slice(0, 3);
  const NODES = {
    tet4: TC, tet10: TC.concat(mids('tet10', TC)), hex8: HX, hex20: HX.concat(mids('hex20', HX)), wedge6: WC, wedge15: WC.concat(mids('wedge15', WC)),
    pyr5: PC, pyr13: PC.concat(mids('pyr13', PC)), tri3: RC, shl3: RC, tri6: RC.concat(mids('tri6', RC)), quad4: QC, shl4: QC, quad8: QC.concat(mids('quad8', QC)),
    line2: [[-1, 0, 0], [1, 0, 0]], beam2: [[-1, 0, 0], [1, 0, 0]], line3: [[-1, 0, 0], [1, 0, 0], [0, 0, 0]]
  };
  const NPE = {}; for (const k in NODES) NPE[k] = NODES[k].length;
  const FAMILY = (t) => (t[0] === 't' ? (t[1] === 'e' ? 'tet' : 'tri') : t === 'shl3' ? 'tri' : t === 'shl4' ? 'quad' : t[0] === 'h' ? 'hex' : t[0] === 'w' ? 'wedge' : t[0] === 'p' ? 'pyr' : t[0] === 'q' ? 'quad' : 'line');
  const E10 = ET.tet10.edges, E6 = ET.tri6.edges, H20 = NODES.hex20, Q8 = NODES.quad8;

  function shape(type, r, s, t, N, D) {
    switch (type) {
      case 'tet4': {
        N[0] = 1 - r - s - t; N[1] = r; N[2] = s; N[3] = t;
        D[0] = D[1] = D[2] = -1; D[3] = 1; D[4] = D[5] = 0; D[6] = 0; D[7] = 1; D[8] = 0; D[9] = D[10] = 0; D[11] = 1; return;
      }
      case 'tet10': {
        const L = [1 - r - s - t, r, s, t], g = [[-1, -1, -1], [1, 0, 0], [0, 1, 0], [0, 0, 1]];
        for (let i = 0; i < 4; i++) { N[i] = L[i] * (2 * L[i] - 1); for (let k = 0; k < 3; k++) D[3 * i + k] = (4 * L[i] - 1) * g[i][k]; }
        for (let e = 0; e < 6; e++) { const [a, b] = E10[e]; N[4 + e] = 4 * L[a] * L[b]; for (let k = 0; k < 3; k++) D[12 + 3 * e + k] = 4 * (L[a] * g[b][k] + L[b] * g[a][k]); }
        return;
      }
      case 'hex8': {
        for (let i = 0; i < 8; i++) {
          const [a, b, c] = HX[i], u = 1 + a * r, v = 1 + b * s, w = 1 + c * t;
          N[i] = (u * v * w) / 8; D[3 * i] = (a * v * w) / 8; D[3 * i + 1] = (b * u * w) / 8; D[3 * i + 2] = (c * u * v) / 8;
        }
        return;
      }
      case 'hex20': {
        for (let i = 0; i < 20; i++) {
          const [a, b, c] = H20[i], u = 1 + a * r, v = 1 + b * s, w = 1 + c * t, q = 3 * i;
          if (i < 8) {
            const m = a * r + b * s + c * t - 2;
            N[i] = (u * v * w * m) / 8; D[q] = (a * v * w * (m + u)) / 8; D[q + 1] = (b * u * w * (m + v)) / 8; D[q + 2] = (c * u * v * (m + w)) / 8;
          } else if (a === 0) { const p = 1 - r * r; N[i] = (p * v * w) / 4; D[q] = (-2 * r * v * w) / 4; D[q + 1] = (p * b * w) / 4; D[q + 2] = (p * v * c) / 4; }
          else if (b === 0) { const p = 1 - s * s; N[i] = (p * u * w) / 4; D[q] = (p * a * w) / 4; D[q + 1] = (-2 * s * u * w) / 4; D[q + 2] = (p * u * c) / 4; }
          else { const p = 1 - t * t; N[i] = (p * u * v) / 4; D[q] = (p * a * v) / 4; D[q + 1] = (p * u * b) / 4; D[q + 2] = (-2 * t * u * v) / 4; }
        }
        return;
      }
      case 'wedge6': {
        const L = [1 - r - s, r, s], g = [[-1, -1], [1, 0], [0, 1]];
        for (let k = 0; k < 2; k++) { const c = k ? 1 : -1, w = (1 + c * t) / 2; for (let i = 0; i < 3; i++) { const n = 3 * k + i; N[n] = L[i] * w; D[3 * n] = g[i][0] * w; D[3 * n + 1] = g[i][1] * w; D[3 * n + 2] = (L[i] * c) / 2; } }
        return;
      }
      case 'wedge15': {
        const L = [1 - r - s, r, s], g = [[-1, -1], [1, 0], [0, 1]], p = 1 - t * t;
        for (let k = 0; k < 2; k++) {
          const c = k ? 1 : -1, w = 1 + c * t;
          for (let i = 0; i < 3; i++) {
            const n = 3 * k + i, l = L[i], dl = (4 * l - 1) * w * 0.5 - p / 2;
            N[n] = (l * (2 * l - 1) * w) / 2 - (l * p) / 2; D[3 * n] = dl * g[i][0]; D[3 * n + 1] = dl * g[i][1]; D[3 * n + 2] = (l * (2 * l - 1) * c) / 2 + l * t;
            const m = 6 + n, a = i, b = (i + 1) % 3;
            N[m] = 2 * L[a] * L[b] * w; D[3 * m] = 2 * w * (L[a] * g[b][0] + L[b] * g[a][0]); D[3 * m + 1] = 2 * w * (L[a] * g[b][1] + L[b] * g[a][1]); D[3 * m + 2] = 2 * L[a] * L[b] * c;
          }
        }
        for (let i = 0; i < 3; i++) { const m = 12 + i; N[m] = L[i] * p; D[3 * m] = g[i][0] * p; D[3 * m + 1] = g[i][1] * p; D[3 * m + 2] = -2 * t * L[i]; }
        return;
      }
      case 'pyr5': case 'pyr13': {                                 // rational functions; a = r/(1-t), b = s/(1-t) stay within -1..1
        const w = Math.max(1 - t, 1e-12), a = r / w, b = s / w, quad = type === 'pyr13';
        for (let i = 0; i < 4; i++) {
          const x = PC[i][0], y = PC[i][1], A = 1 + x * a, B = 1 + y * b, f = w * A * B, fr = x * B, fs = y * A, ft = x * y * a * b - 1;
          if (!quad) { N[i] = f / 4; D[3 * i] = fr / 4; D[3 * i + 1] = fs / 4; D[3 * i + 2] = ft / 4; continue; }
          const m = x * r + y * s - 1;
          N[i] = (m * f) / 4; D[3 * i] = (x * f + m * fr) / 4; D[3 * i + 1] = (y * f + m * fs) / 4; D[3 * i + 2] = (m * ft) / 4;
          const v = 9 + i; N[v] = t * f; D[3 * v] = t * fr; D[3 * v + 1] = t * fs; D[3 * v + 2] = f + t * ft;
          const n = 5 + i, q = 3 * n;                              // base mid-edges: 0 and 2 run along r, 1 and 3 along s
          if (i % 2 === 0) { const Y = i ? 1 : -1, k = 1 + Y * b; N[n] = (w * w * (1 - a * a) * k) / 2; D[q] = -r * k; D[q + 1] = (w * (1 - a * a) * Y) / 2; D[q + 2] = (-w * (2 + Y * b + a * a * Y * b)) / 2; }
          else { const X = i === 1 ? 1 : -1, k = 1 + X * a; N[n] = (w * w * (1 - b * b) * k) / 2; D[q + 1] = -s * k; D[q] = (w * (1 - b * b) * X) / 2; D[q + 2] = (-w * (2 + X * a + b * b * X * a)) / 2; }
        }
        if (quad) { N[4] = t * (2 * t - 1); D[12] = D[13] = 0; D[14] = 4 * t - 1; } else { N[4] = t; D[12] = D[13] = 0; D[14] = 1; }
        return;
      }
      case 'tri3': case 'shl3': N[0] = 1 - r - s; N[1] = r; N[2] = s; D[0] = D[1] = -1; D[2] = 0; D[3] = 1; D[4] = D[5] = 0; D[6] = 0; D[7] = 1; D[8] = 0; return;
      case 'tri6': {
        const L = [1 - r - s, r, s], g = [[-1, -1], [1, 0], [0, 1]];
        for (let i = 0; i < 3; i++) {
          N[i] = L[i] * (2 * L[i] - 1); D[3 * i] = (4 * L[i] - 1) * g[i][0]; D[3 * i + 1] = (4 * L[i] - 1) * g[i][1]; D[3 * i + 2] = 0;
          const [a, b] = E6[i], q = 9 + 3 * i; N[3 + i] = 4 * L[a] * L[b]; D[q] = 4 * (L[a] * g[b][0] + L[b] * g[a][0]); D[q + 1] = 4 * (L[a] * g[b][1] + L[b] * g[a][1]); D[q + 2] = 0;
        }
        return;
      }
      case 'quad4': case 'shl4':
        for (let i = 0; i < 4; i++) { const a = HX[i][0], b = HX[i][1]; N[i] = ((1 + a * r) * (1 + b * s)) / 4; D[3 * i] = (a * (1 + b * s)) / 4; D[3 * i + 1] = (b * (1 + a * r)) / 4; D[3 * i + 2] = 0; }
        return;
      case 'quad8':
        for (let i = 0; i < 8; i++) {
          const a = Q8[i][0], b = Q8[i][1], u = 1 + a * r, v = 1 + b * s, q = 3 * i; D[q + 2] = 0;
          if (i < 4) { const m = a * r + b * s - 1; N[i] = (u * v * m) / 4; D[q] = (a * v * (m + u)) / 4; D[q + 1] = (b * u * (m + v)) / 4; }
          else if (a === 0) { N[i] = ((1 - r * r) * v) / 2; D[q] = -r * v; D[q + 1] = ((1 - r * r) * b) / 2; }
          else { N[i] = ((1 - s * s) * u) / 2; D[q] = ((1 - s * s) * a) / 2; D[q + 1] = -s * u; }
        }
        return;
      case 'line2': case 'beam2': N[0] = (1 - r) / 2; N[1] = (1 + r) / 2; D[0] = -0.5; D[3] = 0.5; D[1] = D[2] = D[4] = D[5] = 0; return;
      case 'line3': N[0] = (r * (r - 1)) / 2; N[1] = (r * (r + 1)) / 2; N[2] = 1 - r * r; D[0] = r - 0.5; D[3] = r + 0.5; D[6] = -2 * r; D[1] = D[2] = D[4] = D[5] = D[7] = D[8] = 0; return;
      default: throw Error('unknown element type ' + type);
    }
  }
  EL.shape = shape;
  EL.nodes = NODES;                                                // natural coordinates of the nodes

  /* low-order polynomial basis used for extrapolating point values to nodes and for the averaged volume change */
  const BASIS = {
    tet: (p) => [1, p[0], p[1], p[2]], pyr: (p) => [1, p[0], p[1], p[2]], tri: (p) => [1, p[0], p[1]],
    hex: (p) => [1, p[0], p[1], p[2], p[0] * p[1], p[1] * p[2], p[0] * p[2], p[0] * p[1] * p[2]],
    wedge: (p) => [1, p[0], p[1], p[2], p[0] * p[2], p[1] * p[2]], quad: (p) => [1, p[0], p[1], p[0] * p[1]], line: (p) => [1, p[0]]
  };

  /* shape-function tables at the points of a rule, made once */
  const tabs = new Map();
  function table(type, rule) {
    const key = type + rule;
    let t = tabs.get(key);
    if (t) return t;
    const R = RULE[rule], n = R.length, npe = NPE[type], N = new F64(n * npe), dN = new F64(3 * n * npe), w = new F64(n), p = new F64(3 * n), a = new F64(npe), b = new F64(3 * npe);
    for (let g = 0; g < n; g++) { shape(type, R[g][0], R[g][1], R[g][2], a, b); N.set(a, g * npe); dN.set(b, 3 * g * npe); w[g] = R[g][3]; p.set(R[g].slice(0, 3), 3 * g); }
    t = { type, rule, n, npe, N, dN, w, p };
    tabs.set(key, t);
    return t;
  }
  /* matrix (nodes x points) that turns values at the points of a rule into nodal values by weighted least squares */
  const fits = new Map();
  function fit(type, rule) {
    const key = type + rule;
    let E = fits.get(key);
    if (E) return E;
    const R = RULE[rule], f = R.length === 1 ? () => [1] : BASIS[FAMILY(type)], nb = f([0, 0, 0]).length, nn = NPE[type], ng = R.length;
    const A = new F64(nb * nb), phi = R.map(f);
    for (let g = 0; g < ng; g++) for (let i = 0; i < nb; i++) for (let j = 0; j < nb; j++) A[i * nb + j] += R[g][3] * phi[g][i] * phi[g][j];
    const I = inverse(A, nb);
    E = new F64(nn * ng);
    for (let a = 0; a < nn; a++) { const q = f(NODES[type][a]); for (let g = 0; g < ng; g++) { let s = 0; for (let i = 0; i < nb; i++) for (let j = 0; j < nb; j++) s += q[i] * I[i * nb + j] * phi[g][j]; E[a * ng + g] = s * R[g][3]; } }
    fits.set(key, E);
    return E;
  }
  function inverse(A, n) {
    const a = Float64Array.from(A), B = new F64(n * n);
    for (let i = 0; i < n; i++) B[i * n + i] = 1;
    for (let c = 0; c < n; c++) {
      let p = c; for (let r = c + 1; r < n; r++) if (abs(a[r * n + c]) > abs(a[p * n + c])) p = r;
      if (p !== c) for (let k = 0; k < n; k++) { let q = a[c * n + k]; a[c * n + k] = a[p * n + k]; a[p * n + k] = q; q = B[c * n + k]; B[c * n + k] = B[p * n + k]; B[p * n + k] = q; }
      const d = 1 / a[c * n + c];
      for (let k = 0; k < n; k++) { a[c * n + k] *= d; B[c * n + k] *= d; }
      for (let r = 0; r < n; r++) if (r !== c) { const f = a[r * n + c]; if (f) for (let k = 0; k < n; k++) { a[r * n + k] -= f * a[c * n + k]; B[r * n + k] -= f * B[c * n + k]; } }
    }
    return B;
  }

  /* per-type choices.
     k: rule for stiffness and history, m: mass and body loads, s: points stresses are sampled at (superconvergent where they exist)
     vol: terms kept in the volume change when it is averaged to avoid locking (1 = one value per element, 3/4 = linear)
     im: incompatible bending modes
     A tet10 with one volume value has three motions that only change volume linearly and would cost nothing. They keep
     a share of the volume stiffness of STAB times 2G/3: too little to lock, enough to hold single elements and thin meshes. */
  const CFG = {
    tet4: { k: 'tet1', m: 'tet4', s: 'tet1', vol: 0, im: 0 },
    tet10: { k: 'tet4', m: 'tet14', s: 'tet4', vol: 1, im: 0 },
    hex8: { k: 'hex8', m: 'hex8', s: 'hex8', vol: 4, im: 3 },
    hex20: { k: 'hex14', m: 'hex27', s: 'hex8', vol: 4, im: 0 },
    wedge6: { k: 'wed6', m: 'wed6', s: 'wed6', vol: 1, im: 0 },
    wedge15: { k: 'wed9', m: 'wed18', s: 'wed6', vol: 4, im: 0 },
    pyr5: { k: 'pyr8', m: 'pyr27', s: 'pyr8', vol: 1, im: 0 },
    pyr13: { k: 'pyr18', m: 'pyr27', s: 'pyr8', vol: 4, im: 0 },
    tri3: { k: 'tri1', m: 'tri6', s: 'tri1', vol: 0, im: 0 },
    tri6: { k: 'tri3', m: 'tri7', s: 'tri3', vol: 1, im: 0 },
    quad4: { k: 'quad4', m: 'quad4', s: 'quad4', vol: 3, im: 2 },
    quad8: { k: 'quad9', m: 'quad9', s: 'quad4', vol: 3, im: 0 },
    shl3: { k: 'tri3', m: 'tri6', s: 'tri3', vol: 0, im: 0 },
    shl4: { k: 'quad4', m: 'quad4', s: 'quad4', vol: 0, im: 2 }
  };
  /* one point in an axisymmetric triangle leaves a motion without stiffness, so tri3 takes three there */
  const ruleK = (type, o) => (type === 'tri3' && o.flat === 'axi' ? 'tri3' : CFG[type].k);
  const ruleS = (type, o) => (type === 'tri3' && o.flat === 'axi' ? 'tri3' : CFG[type].s);
  const isFlat = (type) => ET[type].dim === 2 && !ET[type].shell;
  const STAB = (type) => (type === 'tet10' ? 4 : 0);
  const NU_LOCK = 0.45;                                            // from here on the volume change is averaged in elements that would lock
  EL.nd = function (type, o) { const e = ET[type]; return e.rot ? 6 : e.dim === 3 ? 3 : 2; };

  /* =====================================================================
     Gradients. G[(a*ng + g)*3 + i] = dNa/dxi at point g ; W[g] = weight * volume
     2D uses the third slot for Na/r (hoop strain) in the axisymmetric case.
     ===================================================================== */
  const MAXG = 27, MAXN = 24;
  const G = new F64(3 * MAXG * MAXN), GW = new F64(3 * MAXG * MAXN), W = new F64(MAXG), G2 = new F64(3 * MAXG * MAXN), W2 = new F64(MAXG);
  const IJ = new F64(9);
  const badElement = () => TR.fail('Part of the mesh is folded: an element is turned inside out.', 'Use a smaller element size near sharp or curved corners, then make the mesh again.');

  /* inverse of dx/dxi at one point of a table; returns the determinant */
  function jac3(xe, dN, q, n) {
    let a = 0, b = 0, c = 0, d = 0, e = 0, f = 0, g = 0, h = 0, i = 0;
    for (let k = 0; k < n; k++, q += 3) {
      const x = xe[3 * k], y = xe[3 * k + 1], z = xe[3 * k + 2], r = dN[q], s = dN[q + 1], t = dN[q + 2];
      a += r * x; b += r * y; c += r * z; d += s * x; e += s * y; f += s * z; g += t * x; h += t * y; i += t * z;
    }
    const A = e * i - f * h, B = f * g - d * i, C = d * h - e * g, det = a * A + b * B + c * C, v = 1 / det;
    IJ[0] = A * v; IJ[1] = (c * h - b * i) * v; IJ[2] = (b * f - c * e) * v;
    IJ[3] = B * v; IJ[4] = (a * i - c * g) * v; IJ[5] = (c * d - a * f) * v;
    IJ[6] = C * v; IJ[7] = (b * g - a * h) * v; IJ[8] = (a * e - b * d) * v;
    return det;
  }
  const centre = { hex8: [0, 0, 0], quad4: [0, 0, 0] };
  const sN = new F64(20), sD = new F64(60);

  /* 3D gradients at all points of a rule; returns the node count including incompatible modes, or 0 if the element is folded */
  function grad3(type, xe, tb, im, out, w) {
    const ng = tb.n, n = tb.npe, dN = tb.dN;
    for (let g = 0; g < ng; g++) {
      const det = jac3(xe, dN, 3 * g * n, n);
      if (!(det > 0)) return 0;
      w[g] = tb.w[g] * det;
      const a = IJ[0], b = IJ[1], c = IJ[2], d = IJ[3], e = IJ[4], f = IJ[5], p = IJ[6], h = IJ[7], i = IJ[8];
      let q = 3 * g * n, o = 3 * g;
      for (let k = 0; k < n; k++, q += 3, o += 3 * ng) { const r = dN[q], s = dN[q + 1], t = dN[q + 2]; out[o] = a * r + b * s + c * t; out[o + 1] = d * r + e * s + f * t; out[o + 2] = p * r + h * s + i * t; }
    }
    if (!im) return n;
    /* incompatible modes 1-r², 1-s², 1-t²: gradients taken with the centre Jacobian so that a constant stress does no work on them */
    const c0 = table(type, 'hex8c'), j0 = jac3(xe, c0.dN, 0, n);
    if (!(j0 > 0)) return 0;
    for (let g = 0; g < ng; g++) {
      const f = (-2 * j0 * tb.w[g]) / w[g];
      for (let k = 0; k < 3; k++) { const o = 3 * ((n + k) * ng + g), v = f * tb.p[3 * g + k]; out[o] = v * IJ[k]; out[o + 1] = v * IJ[3 + k]; out[o + 2] = v * IJ[6 + k]; }
    }
    return n + 3;
  }
  RULE.hex8c = [[0, 0, 0, 8]]; RULE.quad4c = [[0, 0, 0, 4]];

  /* 2D gradients, weights include thickness or 2πr */
  function grad2(type, xe, tb, im, out, w, o) {
    const ng = tb.n, n = tb.npe, dN = tb.dN, axi = o.flat === 'axi', th = axi ? 1 : o.th || 1;
    let j0 = 0, r0 = 0, c0 = 0, c1 = 0, c2 = 0, c3 = 0;
    if (im) {
      const c = table(type, 'quad4c').dN; let a = 0, b = 0, d = 0, e = 0;
      for (let k = 0; k < n; k++) { const x = xe[3 * k], y = xe[3 * k + 1]; a += c[3 * k] * x; b += c[3 * k] * y; d += c[3 * k + 1] * x; e += c[3 * k + 1] * y; r0 += x / n; }
      j0 = a * e - b * d; c0 = e / j0; c1 = -b / j0; c2 = -d / j0; c3 = a / j0;
    }
    for (let g = 0; g < ng; g++) {
      let a = 0, b = 0, d = 0, e = 0, r = 0, q = 3 * g * n;
      for (let k = 0; k < n; k++, q += 3) { const x = xe[3 * k], y = xe[3 * k + 1]; a += dN[q] * x; b += dN[q] * y; d += dN[q + 1] * x; e += dN[q + 1] * y; r += tb.N[g * n + k] * x; }
      const det = a * e - b * d;
      if (!(det > 0)) return 0;
      if (axi && !(r > 0)) TR.fail('An axisymmetric part crosses the Y axis.', 'Keep the whole section at X = 0 or more.');
      w[g] = tb.w[g] * det * (axi ? 2 * PI * r : th);
      const v = 1 / det; q = 3 * g * n;
      let p = 3 * g;
      for (let k = 0; k < n; k++, q += 3, p += 3 * ng) { const x = dN[q], y = dN[q + 1]; out[p] = (e * x - b * y) * v; out[p + 1] = (a * y - d * x) * v; out[p + 2] = axi ? tb.N[g * n + k] / r : 0; }
      if (im) {
        const f = -2 * (j0 / det) * (axi ? r0 / r : 1), u = f * tb.p[3 * g], s = f * tb.p[3 * g + 1];
        p = 3 * (n * ng + g); out[p] = u * c0; out[p + 1] = u * c2; out[p + 2] = 0;
        p += 3 * ng; out[p] = s * c1; out[p + 1] = s * c3; out[p + 2] = 0;
      }
    }
    return im ? n + 2 : n;
  }

  /* The 14-point brick rule is not exact on distorted bricks. This makes volume and mean gradients exact (27 points),
     which is what a constant stress needs; on parallelepipeds nothing changes and the step is skipped. */
  function fix20(xe, tb) {
    let skew = 0, size = 0;
    for (let i = 0; i < 3; i++) {
      for (const f of [[0, 1, 2, 3], [4, 5, 6, 7], [0, 1, 5, 4]]) skew = Math.max(skew, abs(xe[3 * f[0] + i] - xe[3 * f[1] + i] + xe[3 * f[2] + i] - xe[3 * f[3] + i]));
      for (let e = 0; e < 12; e++) { const [a, b] = ET.hex20.edges[e]; skew = Math.max(skew, abs(xe[3 * a + i] + xe[3 * b + i] - 2 * xe[24 + 3 * e + i])); }
      size = Math.max(size, abs(xe[18 + i] - xe[i]));
    }
    if (skew < 1e-10 * size) return true;
    const t27 = table('hex20', 'hex27'), ng = tb.n;
    if (!grad3('hex20', xe, t27, false, G2, W2)) return false;
    let v = 0, v14 = 0;
    for (let g = 0; g < 27; g++) v += W2[g];
    for (let g = 0; g < ng; g++) v14 += W[g];
    const f = v / v14; for (let g = 0; g < ng; g++) W[g] *= f;
    for (let a = 0; a < 20; a++) for (let i = 0; i < 3; i++) {
      let s = 0; for (let g = 0, q = 81 * a + i; g < 27; g++, q += 3) s += W2[g] * G2[q];
      let m = 0; const q0 = 3 * a * ng + i; for (let g = 0; g < ng; g++) m += W[g] * G[q0 + 3 * g];
      s = (s - m) / v; for (let g = 0; g < ng; g++) G[q0 + 3 * g] += s;
    }
    return true;
  }

  /* gradients at the stiffness points for any solid or 2D type; returns nodes + modes */
  function gradK(type, xe, tb, im, o) {
    const n = isFlat(type) ? grad2(type, xe, tb, im, G, W, o) : grad3(type, xe, tb, im, G, W);
    if (n && type === 'hex20' && !fix20(xe, tb)) return 0;
    return n;
  }

  /* =====================================================================
     Averaged volume change. The trace of the strain is replaced by its weighted projection onto {1} or {1,r,s,t}.
     PV[k][dof] after volRows holds orthonormal rows: trace(point) = sum_k PH[k][point] * (PV[k] . u)
     ===================================================================== */
  const PH = new F64(4 * MAXG), PV = new F64(4 * 3 * MAXN), PM = new F64(16);
  function volBasis(tb, np, w) {                                    // orthonormal polynomials over the element, by Cholesky
    const ng = tb.n; let V = 0;
    PM.fill(0);
    for (let g = 0; g < ng; g++) {
      V += w[g];
      for (let i = 0; i < np; i++) { const a = i ? tb.p[3 * g + i - 1] : 1; for (let j = 0; j <= i; j++) PM[4 * i + j] += w[g] * a * (j ? tb.p[3 * g + j - 1] : 1); }
    }
    for (let i = 0; i < np; i++) for (let j = 0; j <= i; j++) { let s = PM[4 * i + j]; for (let k = 0; k < j; k++) s -= PM[4 * i + k] * PM[4 * j + k]; PM[4 * i + j] = i === j ? sqrt(s) : s / PM[4 * j + j]; }
    for (let g = 0; g < ng; g++) volAt(tb.p, 3 * g, np, g, ng);
    return V;
  }
  function volAt(p, q, np, g, ng) { for (let i = 0; i < np; i++) { let s = i ? p[q + i - 1] : 1; for (let k = 0; k < i; k++) s -= PM[4 * i + k] * PH[k * ng + g]; PH[i * ng + g] = s / PM[4 * i + i]; } }
  function volRows(n, ng, np, nd) {
    for (let k = 0; k < np; k++) for (let a = 0; a < n; a++) {
      let x = 0, y = 0, z = 0, q = 3 * a * ng;
      for (let g = 0; g < ng; g++, q += 3) { const f = PH[k * ng + g] * W[g]; x += f * G[q]; y += f * G[q + 1]; z += f * G[q + 2]; }
      const d = 3 * MAXN * k + nd * a;
      if (nd === 3) { PV[d] = x; PV[d + 1] = y; PV[d + 2] = z; } else { PV[d] = x + z; PV[d + 1] = y; }
    }
  }

  /* =====================================================================
     Linear stiffness of solids and 2D
     ===================================================================== */
  const KK = new F64(75 * 75), FA = new F64(75);
  const useVol = (type, c, nu) => (c.model === 'ortho' ? 0 : type === 'hex8' || nu > NU_LOCK ? CFG[type].vol : 0);

  /* builds the lower triangle into K (row length m) for n nodes+modes; vol = number of averaged-volume rows */
  function stiff(K, m, n, ng, nd, D, vol, keep) {
    let d00 = D[0], d01 = D[1], d02 = D[2], d11 = D[7], d12 = D[8], d22 = D[14]; const gxy = D[21], gyz = D[28], gxz = D[35];
    let bulk = 0;
    if (vol) { const g = ((1 - keep) * 2 * gxy) / 3; bulk = d01 + g; d00 = d11 = d22 = 2 * gxy - g; d01 = d02 = d12 = -g; }   // shape-changing part per point, volume part averaged
    for (let a = 0, q = 0; a < n; a++) for (let g = 0; g < ng; g++, q += 3) { const w = W[g]; GW[q] = w * G[q]; GW[q + 1] = w * G[q + 1]; GW[q + 2] = w * G[q + 2]; }
    const s3 = 3 * ng;
    for (let a = 0; a < n; a++) for (let b = 0; b <= a; b++) {
      let s00 = 0, s01 = 0, s02 = 0, s10 = 0, s11 = 0, s12 = 0, s20 = 0, s21 = 0, s22 = 0;
      for (let p = a * s3, q = b * s3, e = p + s3; p < e; p += 3, q += 3) {
        const x = GW[p], y = GW[p + 1], z = GW[p + 2], u = G[q], v = G[q + 1], w = G[q + 2];
        s00 += x * u; s01 += x * v; s02 += x * w; s10 += y * u; s11 += y * v; s12 += y * w; s20 += z * u; s21 += z * v; s22 += z * w;
      }
      if (nd === 3) {
        const i = 3 * a * m + 3 * b, j = i + m, k = j + m;
        K[i] = d00 * s00 + gxy * s11 + gxz * s22; K[i + 1] = d01 * s01 + gxy * s10; K[i + 2] = d02 * s02 + gxz * s20;
        K[j] = d01 * s10 + gxy * s01; K[j + 1] = d11 * s11 + gxy * s00 + gyz * s22; K[j + 2] = d12 * s12 + gyz * s21;
        K[k] = d02 * s20 + gxz * s02; K[k + 1] = d12 * s21 + gyz * s12; K[k + 2] = d22 * s22 + gxz * s00 + gyz * s11;
      } else {
        const i = 2 * a * m + 2 * b, j = i + m;                    // slot 2 is the hoop term N/r
        K[i] = d00 * s00 + gxy * s11 + d02 * (s02 + s20) + d22 * s22; K[i + 1] = d01 * s01 + gxy * s10 + d12 * s21;
        K[j] = d01 * s10 + gxy * s01 + d12 * s12; K[j + 1] = d11 * s11 + gxy * s00;
      }
    }
    if (vol) {
      volRows(n, ng, vol, nd);
      const N = nd * n;
      for (let k = 0; k < vol; k++) { const o = 3 * MAXN * k; for (let i = 0; i < N; i++) { const f = bulk * PV[o + i], r = i * m; if (f) for (let j = 0; j <= i; j++) K[r + j] += f * PV[o + j]; } }
    }
  }
  /* eliminate the last na unknowns of an N-square lower triangle; the rows left behind serve recover() */
  function condense(K, m, N, na, f) {
    for (let p = N - 1; p >= N - na; p--) {
      const rp = p * m, d = 1 / K[rp + p];
      for (let i = 0; i < p; i++) { const l = K[rp + i] * d; if (l === 0) continue; const ri = i * m; for (let j = 0; j <= i; j++) K[ri + j] -= l * K[rp + j]; if (f) f[i] -= l * f[p]; }
    }
  }
  function recover(K, m, N, na, u, f) {                            // u has N slots, the last na are filled in
    for (let p = N - na; p < N; p++) { let s = f ? f[p] : 0; const r = p * m; for (let j = 0; j < p; j++) s -= K[r + j] * u[j]; u[p] = s / K[r + p]; }
  }
  function mirror(K, m, N) { for (let i = 0; i < N; i++) for (let j = 0; j < i; j++) K[j * m + i] = K[i * m + j]; }

  const tempOf = (o) => (o && o.T != null ? o.T : undefined);
  /* makes KK (with modes, not condensed) for a solid or 2D element; returns {n, N, na, vol, tb, D} in scratch object Q */
  const Q = { n: 0, N: 0, na: 0, nd: 3, vol: 0, keep: 0, tb: null, D: null, c: null, V: 0 };
  function setup(type, xe, mat, o, T, build) {
    const c = MT.prep(mat), nd = isFlat(type) ? 2 : 3, tb = table(type, ruleK(type, o)), im = CFG[type].im;
    const flat = nd === 2 ? o.flat || 'pstress' : null, D = MT.D(mat, T, flat), nu = MT.at(mat, T).nu;
    const n = gradK(type, xe, tb, im, o);
    if (!n) badElement();
    const vol = flat === 'pstress' ? 0 : useVol(type, c, nu);
    if (vol) Q.V = volBasis(tb, vol, W);
    Q.n = n; Q.N = nd * n; Q.na = nd * im; Q.nd = nd; Q.vol = vol; Q.tb = tb; Q.D = D; Q.c = c;
    Q.keep = vol ? STAB(type) : 0;
    if (build) stiff(KK, Q.N, n, tb.n, nd, D, vol, Q.keep);
    return Q;
  }
  function solidK(type, xe, mat, o, Ke) {
    const q = setup(type, xe, mat, o, tempOf(o), true), N = q.N, nn = N - q.na;
    if (q.na) condense(KK, N, N, q.na, null);
    for (let i = 0; i < nn; i++) for (let j = 0; j <= i; j++) Ke[i * nn + j] = Ke[j * nn + i] = KK[i * N + j];
    return Ke;
  }

  /* ---------- loads from free thermal expansion ---------- */
  const tAt = (N, off, Te, n) => { let t = 0; for (let k = 0; k < n; k++) t += N[off + k] * Te[k]; return t; };
  const mean = (Te, n) => { let s = 0; for (let i = 0; i < n; i++) s += Te[i]; return s / n; };
  const expand = (mat, T, Tref) => MT.at(mat, T).alpha * (T - Tref);
  /* fills f (all unknowns incl. modes) with ∫ B' D eps_thermal; needs setup() just before */
  function thermalRaw(q, mat, Te, Tref, f) {
    const { n, nd, tb, D, vol } = q, ng = tb.n, npe = tb.npe;
    f.fill(0, 0, q.N);
    const b0 = D[0] + D[1] + D[2], b1 = D[6] + D[7] + D[8], b2 = D[12] + D[13] + D[14];
    for (let g = 0; g < ng; g++) {
      const e = expand(mat, tAt(tb.N, g * npe, Te, npe), Tref) * W[g];
      const s = vol ? q.keep * 2 * D[21] : 0, c0 = vol ? s : b0, c1 = vol ? s : b1, c2 = vol ? s : b2;   // point share, averaged share
      if (c0) for (let a = 0; a < n; a++) { const p = 3 * (a * ng + g); if (nd === 3) { f[3 * a] += e * c0 * G[p]; f[3 * a + 1] += e * c1 * G[p + 1]; f[3 * a + 2] += e * c2 * G[p + 2]; } else { f[2 * a] += e * (c0 * G[p] + c2 * G[p + 2]); f[2 * a + 1] += e * c1 * G[p + 1]; } }
      for (let k = 0; k < vol; k++) { const h = e * (b0 - s) * PH[k * ng + g], r = 3 * MAXN * k; for (let i = 0; i < q.N; i++) f[i] += h * PV[r + i]; }
    }
  }
  function solidThermal(type, xe, mat, Te, Tref, o, fe) {
    const n0 = NPE[type], T = o.T != null ? o.T : mean(Te, n0), q = setup(type, xe, mat, o, T, true);
    thermalRaw(q, mat, Te, Tref, FA);
    if (q.na) condense(KK, q.N, q.N, q.na, FA);
    for (let i = 0; i < q.N - q.na; i++) fe[i] = FA[i];
    return fe;
  }

  /* ---------- linear strain and stress at the points of a rule ---------- */
  const EP = new F64(6 * MAXG), SG = new F64(6 * MAXG), UA = new F64(75), VC = new F64(4);
  /* strain (mechanical) into EP and stress into SG at `rule` points. Leaves G,W for the stiffness points when rule is the stiffness rule. */
  function linPoints(type, xe, ue, mat, o, rule) {
    const npe = NPE[type], hot = o.Te != null, T = o.T != null ? o.T : hot ? mean(o.Te, npe) : undefined, Tref = o.Tref != null ? o.Tref : MT.at(mat).Tref;
    const im = CFG[type].im, q = setup(type, xe, mat, o, T, im > 0), nd = q.nd, N = q.N, D = q.D, vol = q.vol;
    for (let i = 0; i < nd * npe; i++) UA[i] = ue[i];
    if (vol && !im) volRows(q.n, q.tb.n, vol, nd);
    if (im) {
      if (hot) thermalRaw(q, mat, o.Te, Tref, FA);
      condense(KK, N, N, q.na, hot ? FA : null);
      recover(KK, N, N, q.na, UA, hot ? FA : null);
    }
    for (let k = 0; k < vol; k++) {                                // averaged volume change, less the free thermal part
      let s = 0; for (let i = 0; i < N; i++) s += PV[3 * MAXN * k + i] * UA[i];
      if (hot) for (let g = 0; g < q.tb.n; g++) s -= 3 * W[g] * PH[k * q.tb.n + g] * expand(mat, tAt(q.tb.N, g * npe, o.Te, npe), Tref);
      VC[k] = s;
    }
    const pull = vol ? (1 - (q.keep * 2 * D[21]) / (D[0] + D[1] + D[2])) / 3 : 0;
    const tb = table(type, rule), ng = tb.n; let H = G, n = q.n;
    if (tb !== q.tb) { H = G2; n = nd === 3 ? grad3(type, xe, tb, im, G2, W2) : grad2(type, xe, tb, im, G2, W2, o); if (!n) badElement(); }
    for (let g = 0; g < ng; g++) {
      let xx = 0, yy = 0, zz = 0, xy = 0, yz = 0, xz = 0;
      for (let a = 0; a < n; a++) {
        const p = 3 * (a * ng + g), x = H[p], y = H[p + 1], z = H[p + 2];
        if (nd === 3) { const u = UA[3 * a], v = UA[3 * a + 1], w = UA[3 * a + 2]; xx += x * u; yy += y * v; zz += z * w; xy += y * u + x * v; yz += z * v + y * w; xz += z * u + x * w; }
        else { const u = UA[2 * a], v = UA[2 * a + 1]; xx += x * u; yy += y * v; zz += z * u; xy += y * u + x * v; }
      }
      if (hot) { const e = expand(mat, tAt(tb.N, g * npe, o.Te, npe), Tref); xx -= e; yy -= e; zz -= e; }
      if (vol) { volAt(tb.p, 3 * g, vol, g, ng); let t = 0; for (let k = 0; k < vol; k++) t += PH[k * ng + g] * VC[k]; t = (t - xx - yy - zz) * pull; xx += t; yy += t; zz += t; }
      const i = 6 * g;
      if (nd === 2 && (o.flat || 'pstress') === 'pstress') zz = thickStrain(mat, T, xx, yy);
      EP[i] = xx; EP[i + 1] = yy; EP[i + 2] = zz; EP[i + 3] = xy; EP[i + 4] = yz; EP[i + 5] = xz;
      SG[i] = D[0] * xx + D[1] * yy + D[2] * zz; SG[i + 1] = D[6] * xx + D[7] * yy + D[8] * zz; SG[i + 2] = D[12] * xx + D[13] * yy + D[14] * zz;
      SG[i + 3] = D[21] * xy; SG[i + 4] = D[28] * yz; SG[i + 5] = D[35] * xz;
    }
    return q;
  }
  const thickStrain = (mat, T, xx, yy) => { const F = MT.D(mat, T, null); return -(F[12] * xx + F[13] * yy) / F[14]; };
  function solidStress(type, xe, ue, mat, o, sig, eps) {
    const r = ruleS(type, o); linPoints(type, xe, ue, mat, o, r);
    toNodes(type, r, SG, sig, 6); if (eps) toNodes(type, r, EP, eps, 6);
  }
  function toNodes(type, rule, v, out, m) {
    const E = fit(type, rule), ng = RULE[rule].length, n = NPE[type];
    for (let a = 0; a < n; a++) for (let i = 0; i < m; i++) { let s = 0; for (let g = 0; g < ng; g++) s += E[a * ng + g] * v[m * g + i]; out[m * a + i] = s; }
  }

  /* ---------- stress stiffness of solids and 2D ---------- */
  function solidGeo(type, xe, ue, mat, o, Kg) {
    const q = linPoints(type, xe, ue, mat, o, ruleK(type, o)), n = NPE[type], ng = q.tb.n, nd = q.nd, m = nd * n;
    Kg.fill(0, 0, m * m);
    for (let g = 0; g < ng; g++) {
      const w = W[g], i = 6 * g, a0 = SG[i] * w, a1 = SG[i + 1] * w, a2 = SG[i + 2] * w, a3 = SG[i + 3] * w, a4 = SG[i + 4] * w, a5 = SG[i + 5] * w;
      for (let a = 0; a < n; a++) {
        const p = 3 * (a * ng + g), x = G[p], y = G[p + 1], z = G[p + 2];
        if (nd === 3) {
          const u = a0 * x + a3 * y + a5 * z, v = a3 * x + a1 * y + a4 * z, s = a5 * x + a4 * y + a2 * z;
          for (let b = 0; b <= a; b++) { const r = 3 * (b * ng + g); Kg[3 * a * m + 3 * b] += u * G[r] + v * G[r + 1] + s * G[r + 2]; }
        } else {
          const u = a0 * x + a3 * y, v = a3 * x + a1 * y;
          for (let b = 0; b <= a; b++) { const r = 3 * (b * ng + g), k = u * G[r] + v * G[r + 1], j = 2 * a * m + 2 * b; Kg[j] += k + a2 * z * G[r + 2]; Kg[j + m + 1] += k; }
        }
      }
    }
    if (nd === 3) for (let a = 0; a < n; a++) for (let b = 0; b <= a; b++) { const j = 3 * a * m + 3 * b, k = Kg[j]; Kg[j + m + 1] = Kg[j + 2 * m + 2] = k; }
    mirror(Kg, m, m);
    return Kg;
  }

  /* =====================================================================
     Mass, body loads, volume
     ===================================================================== */
  const MW = new F64(MAXG);
  function weights(type, xe, tb, o) {                              // volume weights only; shells: area; beams: length
    const ng = tb.n, n = tb.npe, dN = tb.dN, dim = ET[type].dim; let V = 0;
    for (let g = 0; g < ng; g++) {
      let a = 0, b = 0, c = 0, d = 0, e = 0, f = 0, i = 0, h = 0, j = 0, r = 0;
      for (let k = 0, q = 3 * g * n; k < n; k++, q += 3) {
        const x = xe[3 * k], y = xe[3 * k + 1], z = xe[3 * k + 2];
        a += dN[q] * x; b += dN[q] * y; c += dN[q] * z; d += dN[q + 1] * x; e += dN[q + 1] * y; f += dN[q + 1] * z; i += dN[q + 2] * x; h += dN[q + 2] * y; j += dN[q + 2] * z; r += tb.N[g * n + k] * x;
      }
      let w;
      if (dim === 3) w = a * (e * j - f * h) + b * (f * i - d * j) + c * (d * h - e * i);
      else if (dim === 1) w = Math.hypot(a, b, c);
      else if (ET[type].shell) w = Math.hypot(b * f - c * e, c * d - a * f, a * e - b * d);
      else w = (a * e - b * d) * (o.flat === 'axi' ? 2 * PI * r : o.th || 1);
      V += MW[g] = w * tb.w[g];
    }
    return V;
  }
  EL.vol = function (type, xe, o) {
    o = o || {};
    if (type === 'beam2') return Math.hypot(xe[3] - xe[0], xe[4] - xe[1], xe[5] - xe[2]) * (o.sec ? o.sec.A : 1);
    return weights(type, xe, table(type, CFG[type].m), o) * (ET[type].shell ? o.th || 1 : 1);
  };
  /* scalar mass matrix ∫ f Na Nb, full or lumped (diagonal scaled to the right total, always positive) */
  const SM = new F64(400);
  function scalarMass(type, xe, f, o, lumped) {
    const tb = table(type, CFG[type].m), n = tb.npe, V = weights(type, xe, tb, o) * f;
    SM.fill(0, 0, n * n);
    for (let g = 0; g < tb.n; g++) for (let a = 0, q = g * n; a < n; a++) { const w = MW[g] * f * tb.N[q + a]; for (let b = 0; b <= a; b++) SM[a * n + b] += w * tb.N[q + b]; }
    if (lumped) { let t = 0; for (let a = 0; a < n; a++) t += SM[a * n + a]; for (let a = 0; a < n; a++) for (let b = 0; b < n; b++) SM[a * n + b] = a === b ? (SM[a * n + a] * V) / t : 0; }
    else mirror(SM, n, n);
    return n;
  }
  function solidM(type, xe, mat, o, Me, lumped) {
    const n = scalarMass(type, xe, MT.at(mat).rho, o, lumped), nd = EL.nd(type), m = nd * n;
    Me.fill(0, 0, m * m);
    for (let a = 0; a < n; a++) for (let b = 0; b < n; b++) for (let i = 0; i < nd; i++) Me[(nd * a + i) * m + nd * b + i] = SM[a * n + b];
    return Me;
  }
  /* =====================================================================
     Structural elements: helpers shared by beams and shells
     ===================================================================== */
  const R3 = new F64(9), KL = new F64(28 * 28), UL = new F64(28), FL = new F64(28), T3 = new F64(9);
  /* K (n x n, blocks of 3) from local to global axes: R' K R with the local axes in the rows of R */
  function rotateK(K, n, R, out) {
    for (let a = 0; a < n; a += 3) for (let b = 0; b <= a; b += 3) {
      for (let i = 0; i < 3; i++) { const x = K[(a + i) * n + b], y = K[(a + i) * n + b + 1], z = K[(a + i) * n + b + 2]; for (let j = 0; j < 3; j++) T3[3 * i + j] = x * R[j] + y * R[3 + j] + z * R[6 + j]; }
      for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) { const v = R[i] * T3[j] + R[3 + i] * T3[3 + j] + R[6 + i] * T3[6 + j]; out[(a + i) * n + b + j] = v; out[(b + j) * n + a + i] = v; }
    }
    return out;
  }
  const toLocal = (R, u, n, out) => { for (let a = 0; a < n; a += 3) { const x = u[a], y = u[a + 1], z = u[a + 2]; out[a] = R[0] * x + R[1] * y + R[2] * z; out[a + 1] = R[3] * x + R[4] * y + R[5] * z; out[a + 2] = R[6] * x + R[7] * y + R[8] * z; } };
  const toGlobal = (R, u, n, out) => { for (let a = 0; a < n; a += 3) { const x = u[a], y = u[a + 1], z = u[a + 2]; out[a] = R[0] * x + R[3] * y + R[6] * z; out[a + 1] = R[1] * x + R[4] * y + R[7] * z; out[a + 2] = R[2] * x + R[5] * y + R[8] * z; } };

  /* =====================================================================
     beam2: straight Timoshenko beam with the exact cubic/quadratic interpolation (Friedman-Kosmatka form).
     Local x runs from node 0 to node 1, z is the section's up direction squared to x, y = z × x.
     Section forces: stress = N/A + My z/Iy - Mz y/Iz.
     ===================================================================== */
  const BM = { L: 0, E: 0, G: 0, A: 0, Iy: 0, Iz: 0, J: 0, py: 0, pz: 0, phi: 0 };
  function beamAxes(xe, up, R) {
    let x = xe[3] - xe[0], y = xe[4] - xe[1], z = xe[5] - xe[2]; const L = Math.hypot(x, y, z);
    if (!(L > 0)) badElement();
    x /= L; y /= L; z /= L;
    let u = up || [0, 0, 1], l = Math.hypot(u[0], u[1], u[2]) || 1, d = (u[0] * x + u[1] * y + u[2] * z) / l;
    if (abs(d) > 0.9999) { u = abs(x) < 0.9 ? [1, 0, 0] : [0, 1, 0]; l = 1; d = u[0] * x + u[1] * y; }   // up along the beam: fall back to global X (or Y)
    let a = u[0] / l - d * x, b = u[1] / l - d * y, c = u[2] / l - d * z; l = Math.hypot(a, b, c); a /= l; b /= l; c /= l;
    R[0] = x; R[1] = y; R[2] = z; R[3] = b * z - c * y; R[4] = c * x - a * z; R[5] = a * y - b * x; R[6] = a; R[7] = b; R[8] = c;
    return L;
  }
  /* axes for drawing and for reading section forces: rows x, y, z */
  EL.beamAxes = (xe, up) => { const R = new F64(9); beamAxes(xe, up, R); return R; };
  const UNIT = { A: 1, Iy: 1, Iz: 1, J: 1 };
  /* fills BM and R3; for sections with Iyz the frame is turned to the principal axes by BM.phi */
  function beamSetup(xe, mat, o, T) {
    const s = o.sec || UNIT, B = BM, c = MT.prep(mat); B.L = beamAxes(xe, o.up, R3); B.phi = 0;
    if (c.model === 'ortho') { B.E = c.or[0]; B.G = c.or[6]; } else { const p = MT.at(mat, T); B.E = p.E; B.G = p.G; }
    B.A = s.A; B.Iy = s.Iy; B.Iz = s.Iz; B.J = s.J; let ky = s.ky, kz = s.kz;
    if (s.Iyz) {
      const f = 0.5 * Math.atan2(2 * s.Iyz, s.Iz - s.Iy), k = Math.cos(f), q = Math.sin(f), m = (s.Iy + s.Iz) / 2, d = Math.hypot((s.Iz - s.Iy) / 2, s.Iyz);
      B.phi = f; B.Iz = m + d; B.Iy = m - d;
      for (let i = 0; i < 3; i++) { const y = R3[3 + i], z = R3[6 + i]; R3[3 + i] = k * y + q * z; R3[6 + i] = k * z - q * y; }
      if (ky && kz) { const a = k * k * ky + q * q * kz; kz = q * q * ky + k * k * kz; ky = a; } else ky = kz = 0;
    }
    const L2 = B.L * B.L;
    B.pz = kz ? (12 * B.E * B.Iy) / (B.G * B.A * kz * L2) : 0;     // shear flexibility, bending in x-z
    B.py = ky ? (12 * B.E * B.Iz) / (B.G * B.A * ky * L2) : 0;     // and in x-y
    return B;
  }
  function beamKl(K) {                                             // 12 x 12 in local axes
    const { L, E, G: Gm, A, Iy, Iz, J, py, pz } = BM; K.fill(0, 0, 144);
    const set = (i, j, v) => { K[12 * i + j] = K[12 * j + i] = v; };
    const ax = (E * A) / L, to = (Gm * J) / L;
    set(0, 0, ax); set(6, 6, ax); set(0, 6, -ax); set(3, 3, to); set(9, 9, to); set(3, 9, -to);
    const a = (E * Iz) / (L ** 3 * (1 + py)), b = (E * Iy) / (L ** 3 * (1 + pz));
    set(1, 1, 12 * a); set(7, 7, 12 * a); set(1, 7, -12 * a); set(1, 5, 6 * L * a); set(1, 11, 6 * L * a); set(5, 7, -6 * L * a); set(7, 11, -6 * L * a); set(5, 5, (4 + py) * L * L * a); set(11, 11, (4 + py) * L * L * a); set(5, 11, (2 - py) * L * L * a);
    set(2, 2, 12 * b); set(8, 8, 12 * b); set(2, 8, -12 * b); set(2, 4, -6 * L * b); set(2, 10, -6 * L * b); set(4, 8, 6 * L * b); set(8, 10, 6 * L * b); set(4, 4, (4 + pz) * L * L * b); set(10, 10, (4 + pz) * L * L * b); set(4, 10, (2 - pz) * L * L * b);
    return K;
  }
  function beamK(type, xe, mat, o, Ke) { beamSetup(xe, mat, o, tempOf(o)); return rotateK(beamKl(KL), 12, R3, Ke); }
  /* deflection and rotation functions at x = L*q for shear flexibility p: w = N.[w0 s0 w1 s1], s = slope-like rotation */
  const HN = new F64(4), HT = new F64(4), HD = new F64(4);
  function hermite(q, p, L) {
    const f = 1 / (1 + p), q2 = q * q, q3 = q2 * q;
    HN[0] = f * (2 * q3 - 3 * q2 - p * q + 1 + p); HN[1] = L * f * (q3 - (2 + p / 2) * q2 + (1 + p / 2) * q); HN[2] = -f * (2 * q3 - 3 * q2 - p * q); HN[3] = L * f * (q3 - (1 - p / 2) * q2 - (p / 2) * q);
    HT[0] = (6 * f * (q2 - q)) / L; HT[1] = f * (3 * q2 - (4 + p) * q + 1 + p); HT[2] = -HT[0]; HT[3] = f * (3 * q2 - (2 - p) * q);
    HD[0] = (f * (6 * q2 - 6 * q - p)) / L; HD[1] = f * (3 * q2 - (4 + p) * q + 1 + p / 2); HD[2] = -HD[0]; HD[3] = f * (3 * q2 - (2 - p) * q - p / 2);
  }
  const G4 = (() => { const a = sqrt(3 / 7 - (2 / 7) * sqrt(6 / 5)), b = sqrt(3 / 7 + (2 / 7) * sqrt(6 / 5)), w = (18 + sqrt(30)) / 72, v = (18 - sqrt(30)) / 72; return [[(1 - b) / 2, v], [(1 - a) / 2, w], [(1 + a) / 2, w], [(1 + b) / 2, v]]; })();
  const DV = [1, 5, 7, 11], DW = [2, 4, 8, 10], SV = [1, 1, 1, 1], SW4 = [1, -1, 1, -1];   // slope of w is -ry
  function beamM(type, xe, mat, o, Me, lumped) {
    const B = beamSetup(xe, mat, o), rho = MT.at(mat).rho, m = rho * B.A * B.L, Ip = B.Iy + B.Iz;
    if (lumped) {
      Me.fill(0, 0, 144);
      const d = [0.5 * rho * Ip * B.L, m * B.L * B.L / 78 + 0.5 * rho * B.Iy * B.L, m * B.L * B.L / 78 + 0.5 * rho * B.Iz * B.L];
      for (let n = 0; n < 2; n++) for (let i = 0; i < 3; i++) { Me[13 * (6 * n + i)] = m / 2; Me[13 * (6 * n + 3 + i)] = d[0] * R3[i] ** 2 + d[1] * R3[3 + i] ** 2 + d[2] * R3[6 + i] ** 2; }
      return Me;
    }
    const K = KL; K.fill(0, 0, 144);
    for (const [i, v] of [[0, m], [3, rho * Ip * B.L]]) { K[13 * i] = K[13 * (i + 6)] = v / 3; K[12 * i + i + 6] = K[12 * (i + 6) + i] = v / 6; }
    for (const [q, w] of G4) for (const [D, S, p, I] of [[DV, SV, B.py, B.Iz], [DW, SW4, B.pz, B.Iy]]) {
      hermite(q, p, B.L); const a = w * m, b = w * rho * I * B.L;
      for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) K[12 * D[i] + D[j]] += S[i] * S[j] * (a * HN[i] * HN[j] + b * HT[i] * HT[j]);
    }
    return rotateK(K, 12, R3, Me);
  }
  /* consistent end forces and moments of a load b (N/m3 at the two nodes) times the section area; local result in FL */
  function beamLoad(b, B) {
    FL.fill(0, 0, 12); const l0 = [0, 0, 0], l1 = [0, 0, 0];
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) { l0[i] += R3[3 * i + j] * b[j]; l1[i] += R3[3 * i + j] * b[3 + j]; }
    for (const [q, w] of G4) {
      const f = w * B.L * B.A, x = f * (l0[0] * (1 - q) + l1[0] * q), y = f * (l0[1] * (1 - q) + l1[1] * q), z = f * (l0[2] * (1 - q) + l1[2] * q);
      FL[0] += (1 - q) * x; FL[6] += q * x;
      hermite(q, B.py, B.L); for (let i = 0; i < 4; i++) FL[DV[i]] += HN[i] * y;
      hermite(q, B.pz, B.L); for (let i = 0; i < 4; i++) FL[DW[i]] += SW4[i] * HN[i] * z;
    }
  }
  function beamBody(xe, b, o, fe) { const B = beamSetup(xe, DUMMY, o); beamLoad(b, B); toGlobal(R3, FL, 12, fe); return fe; }
  const DUMMY = { E: 1, nu: 0.3 };                                 // load sharing depends only on the shear flexibility, which has no modulus in it for given nu
  function beamThermal(type, xe, mat, Te, Tref, o, fe) {
    const T = (Te[0] + Te[1]) / 2, B = beamSetup(xe, mat, o, o.T != null ? o.T : T), n = B.E * B.A * expand(mat, T, Tref);
    FL.fill(0, 0, 12); FL[0] = -n; FL[6] = n; toGlobal(R3, FL, 12, fe); return fe;
  }
  /* section forces at both ends, each [node 0, node 1]. Pass o.Te/o.Tref for thermal strain and o.b (what body() was given) for loads along the beam. */
  EL.beamForces = function (type, xe, ue, mat, o) {
    o = o || NONE;
    const hot = o.Te != null, T = o.T != null ? o.T : hot ? (o.Te[0] + o.Te[1]) / 2 : undefined, B = beamSetup(xe, mat, o, T), f = new F64(12);
    beamKl(KL); toLocal(R3, ue, 12, UL);
    for (let i = 0; i < 12; i++) { let s = 0; for (let j = 0; j < 12; j++) s += KL[12 * i + j] * UL[j]; f[i] = s; }
    if (hot) { const n = B.E * B.A * expand(mat, T, o.Tref != null ? o.Tref : MT.at(mat).Tref); f[0] += n; f[6] -= n; }
    if (o.b) { beamLoad(o.b, B); for (let i = 0; i < 12; i++) f[i] -= FL[i]; }
    return ends(f, B.phi, R3);
  };
  function ends(f, phi, R) {
    const c = Math.cos(phi), s = Math.sin(phi), back = (y, z) => [c * y - s * z, s * y + c * z];   // principal to section axes
    const v0 = back(-f[1], -f[2]), v1 = back(f[7], f[8]), m0 = back(-f[4], -f[5]), m1 = back(f[10], f[11]);
    const Q = F64.from(R); for (let i = 0; i < 3; i++) { Q[3 + i] = c * R[3 + i] - s * R[6 + i]; Q[6 + i] = s * R[3 + i] + c * R[6 + i]; }
    return { N: [-f[0], f[6]], Vy: [v0[0], v1[0]], Vz: [v0[1], v1[1]], T: [-f[3], f[9]], My: [m0[0], m1[0]], Mz: [m0[1], m1[1]], R: Q };
  }
  /* Beam stress is given in the beam's own axes: xx = axial + bending at the worst fibre, xy = shear from torque.
     o.layer 1 = highest xx, -1 = lowest, 0 = axial part only, not given = largest magnitude. */
  function fibreStress(F, s, k, layer) {
    const N = F.N[k] / s.A, My = F.My[k], Mz = F.Mz[k];
    if (layer === 0) return N;
    let hi, lo; const D = s.Iy * s.Iz - (s.Iyz || 0) ** 2, Iyz = s.Iyz || 0;
    if (s.kind === 'circ' || s.kind === 'pipe') { hi = (Math.hypot(My, Mz) * s.z1) / s.Iy; lo = -hi; }
    else {
      const cz = (My * s.Iz + Mz * Iyz) / D, cy = -(Mz * s.Iy + My * Iyz) / D; hi = -1e99; lo = 1e99;   // stress = cz z + cy y, also for angles
      const pts = s.outline ? s.outline[0] : [[s.cy || 0, s.cz || 0], [-(s.cy || 0), s.cz || 0], [s.cy || 0, -(s.cz || 0)], [-(s.cy || 0), -(s.cz || 0)]];
      for (const p of pts) { const v = cy * p[0] + cz * p[1]; if (v > hi) hi = v; if (v < lo) lo = v; }
    }
    return layer === 1 ? N + hi : layer === -1 ? N + lo : abs(N + hi) >= abs(N + lo) ? N + hi : N + lo;
  }
  function fillBeamStress(F, mat, o, sig, eps) {
    const s = o.sec || UNIT, p = MT.at(mat);
    sig.fill(0, 0, 12); if (eps) eps.fill(0, 0, 12);
    for (let k = 0; k < 2; k++) {
      const x = fibreStress(F, s, k, o.layer), t = o.layer === 0 ? 0 : (F.T[k] * (s.ct || 0)) / s.J;
      sig[6 * k] = x; sig[6 * k + 3] = t; if (eps) { eps[6 * k] = x / p.E; eps[6 * k + 1] = eps[6 * k + 2] = (-p.nu * x) / p.E; eps[6 * k + 3] = t / p.G; }
    }
  }
  function beamStress(type, xe, ue, mat, o, sig, eps) { fillBeamStress(EL.beamForces(type, xe, ue, mat, o), mat, o, sig, eps); }

  /* =====================================================================
     Shells. Everything is written in the element's own axes (rows of RS), about the middle surface.
     Rows of BS at each in-plane point: 0-2 membrane xx yy xy, 3-5 curvature (strain = membrane + z*curvature), 6-7 transverse shear xz yz, 8 drilling.
     shl4: bilinear with transverse shear tied at the edge midpoints (MITC4), incompatible membrane modes, true warped surface in the strains.
     shl3: linear bending with a quadratic rotation along each edge set by the shear condition (discrete-shear triangle),
           membrane with drilling rotations after Felippa's optimal triangle, so it bends in its plane without locking.
     ===================================================================== */
  const NR = 9, BS = new F64(4 * NR * 24), BI = new F64(4 * 3 * 4), SA = new F64(4), RS = new F64(9), XL = new F64(12), DM = new F64(9), DS = new F64(4), CX = new F64(3);
  /* Drilling stiffness of shl4 as a part of G*h. It ties the rotation about the normal to the in-plane rotation of the surface.
     Small, so thin curved shells stay free to bend without stretching; larger for thick elements, where neighbours that
     meet at an angle pass a part of their bending moment through it. */
  const drill = (h, area) => Math.min(0.1, 0.002 + (0.5 * h * h) / area);
  const shellArm = (o) => { const h = o.th || 1, f = o.off; return !f || f === 'mid' ? 0 : f === 'top' ? -h / 2 : f === 'bot' ? h / 2 : +f || 0; };   // from the nodes to the middle surface along +normal

  /* element axes from two vectors: e1 along c, e3 = c × d. Rows of R. */
  function frame(R, c0, c1, c2, d0, d1, d2) {
    let x = c1 * d2 - c2 * d1, y = c2 * d0 - c0 * d2, z = c0 * d1 - c1 * d0; const h = Math.hypot(x, y, z), l = Math.hypot(c0, c1, c2);
    if (!(h > 0)) badElement();
    x /= h; y /= h; z /= h; c0 /= l; c1 /= l; c2 /= l;
    R[0] = c0; R[1] = c1; R[2] = c2; R[3] = y * c2 - z * c1; R[4] = z * c0 - x * c2; R[5] = x * c1 - y * c0; R[6] = x; R[7] = y; R[8] = z;
  }
  function shellFrame(n, x, R) {
    if (n === 3) return frame(R, x[3] - x[0], x[4] - x[1], x[5] - x[2], x[6] - x[0], x[7] - x[1], x[8] - x[2]);
    const g = (i, a, b, c, d) => x[a + i] + x[b + i] - x[c + i] - x[d + i];
    return frame(R, g(0, 3, 6, 0, 9), g(1, 3, 6, 0, 9), g(2, 3, 6, 0, 9), g(0, 6, 9, 0, 3), g(1, 6, 9, 0, 3), g(2, 6, 9, 0, 3));
  }
  /* element axes RS, centre CX and local node positions XL */
  function shellGeom(n, xe) {
    shellFrame(n, xe, RS); CX.fill(0);
    for (let a = 0; a < n; a++) for (let i = 0; i < 3; i++) CX[i] += xe[3 * a + i] / n;
    for (let a = 0; a < n; a++) { const x = xe[3 * a] - CX[0], y = xe[3 * a + 1] - CX[1], z = xe[3 * a + 2] - CX[2]; for (let i = 0; i < 3; i++) XL[3 * a + i] = RS[3 * i] * x + RS[3 * i + 1] * y + RS[3 * i + 2] * z; }
  }
  /* plane-stress and transverse shear moduli in element axes */
  function shellD(mat, T) {
    const c = MT.prep(mat), D = MT.D(mat, T, 'pstress');
    if (c.model !== 'ortho') { const p = MT.at(mat, T); DM.set([D[0], D[1], 0, D[6], D[7], 0, 0, 0, D[21]]); DS[0] = DS[3] = p.G; DS[1] = DS[2] = 0; return; }
    let x = RS[0], y = RS[3]; if (x * x + y * y < 1e-6) { x = RS[1]; y = RS[4]; }   // global X (or Y) laid onto the element plane
    const l = Math.hypot(x, y), k = x / l, s = y / l;
    /* strain in material axes = A * strain in element axes */
    const A = [k * k, s * s, k * s, s * s, k * k, -k * s, -2 * k * s, 2 * k * s, k * k - s * s], Q = [D[0], D[1], 0, D[6], D[7], 0, 0, 0, D[21]];
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) { let v = 0; for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) v += A[3 * a + i] * Q[3 * a + b] * A[3 * b + j]; DM[3 * i + j] = v; }
    const g1 = c.or[8], g2 = c.or[7]; DS[0] = k * k * g1 + s * s * g2; DS[3] = s * s * g1 + k * k * g2; DS[1] = DS[2] = k * s * (g1 - g2);
  }
  const SG1 = [-1 / sqrt(3), 1 / sqrt(3)];
  function shell4B(X) {
    BS.fill(0);
    /* tying rows for transverse shear: e13 at s = -1, +1 and e23 at r = -1, +1 (natural components). Director = element normal. */
    const pairs = [[0, 1], [3, 2], [0, 3], [1, 2]], l = (X[3] + X[6] - X[0] - X[9]) / 4, d1 = (X[6] + X[9] - X[0] - X[3]) / 4, d2 = (X[7] + X[10] - X[1] - X[4]) / 4, j0 = l * d2;
    for (let g = 0; g < 4; g++) {
      const r = SG1[g & 1], s = SG1[g >> 1], o = g * NR * 24;
      let a0 = 0, a1 = 0, a2 = 0, b0 = 0, b1 = 0, b2 = 0;
      for (let a = 0; a < 4; a++) { const p = HX[a], u = (p[0] * (1 + p[1] * s)) / 4, v = (p[1] * (1 + p[0] * r)) / 4; a0 += u * X[3 * a]; a1 += u * X[3 * a + 1]; a2 += u * X[3 * a + 2]; b0 += v * X[3 * a]; b1 += v * X[3 * a + 1]; b2 += v * X[3 * a + 2]; }
      let nx = a1 * b2 - a2 * b1, ny = a2 * b0 - a0 * b2, nz = a0 * b1 - a1 * b0; const j = Math.hypot(nx, ny, nz); if (!(nz > 0)) badElement();
      nx /= j; ny /= j; nz /= j; SA[g] = j;
      /* tangent axes: element x laid into the tangent plane */
      let tx = 1 - nx * nx, ty = -nx * ny, tz = -nx * nz; const tl = Math.hypot(tx, ty, tz); tx /= tl; ty /= tl; tz /= tl;
      const sx = ny * tz - nz * ty, sy = nz * tx - nx * tz, sz = nx * ty - ny * tx;
      const j11 = a0 * tx + a1 * ty + a2 * tz, j12 = a0 * sx + a1 * sy + a2 * sz, j21 = b0 * tx + b1 * ty + b2 * tz, j22 = b0 * sx + b1 * sy + b2 * sz;
      const rx = j22 / j, sX = -j12 / j, ry = -j21 / j, sY = j11 / j;
      for (let a = 0; a < 4; a++) {
        const p = HX[a], u = (p[0] * (1 + p[1] * s)) / 4, v = (p[1] * (1 + p[0] * r)) / 4, N = ((1 + p[0] * r) * (1 + p[1] * s)) / 4, dx = u * rx + v * sX, dy = u * ry + v * sY, q = o + 6 * a;
        BS[q] = dx * tx; BS[q + 1] = dx * ty; BS[q + 2] = dx * tz;
        BS[q + 24] = dy * sx; BS[q + 25] = dy * sy; BS[q + 26] = dy * sz;
        BS[q + 48] = dy * tx + dx * sx; BS[q + 49] = dy * ty + dx * sy; BS[q + 50] = dy * tz + dx * sz;
        /* t.(theta × n) with n = (0,0,1): theta.(n × t) = (-ty, tx, 0) */
        BS[q + 72 + 3] = -dx * ty; BS[q + 72 + 4] = dx * tx; BS[q + 96 + 3] = -dy * sy; BS[q + 96 + 4] = dy * sx; BS[q + 120 + 3] = -dy * ty - dx * sy; BS[q + 120 + 4] = dy * tx + dx * sx;
        BS[q + 192] = (dy * tx - dx * sx) / 2; BS[q + 193] = (dy * ty - dx * sy) / 2; BS[q + 194] = (dy * tz - dx * sz) / 2;
        BS[q + 195] = N * nx; BS[q + 196] = N * ny; BS[q + 197] = N * nz;
      }
      for (let k = 0; k < 4; k++) {
        const [a, b] = pairs[k], f = k === 0 ? (1 - s) / 2 : k === 1 ? (1 + s) / 2 : k === 2 ? (1 - r) / 2 : (1 + r) / 2, cx = f * (k < 2 ? rx : sX), cy = f * (k < 2 ? ry : sY);
        const ex = X[3 * b] - X[3 * a], ey = X[3 * b + 1] - X[3 * a + 1], ez = X[3 * b + 2] - X[3 * a + 2], gx = ex / 4, gy = ey / 4, t = ez / (ex * ex + ey * ey + ez * ez), n0 = -t * ex, n1 = -t * ey, n2 = 1 - t * ez;
        /* on a warped element an edge is not square to the director; its own stretching must not read as shear, so that part is taken out */
        for (const [n, w] of [[a, -0.5], [b, 0.5]]) { const q = o + 144 + 6 * n; BS[q] += cx * w * n0; BS[q + 1] += cx * w * n1; BS[q + 2] += cx * w * n2; BS[q + 24] += cy * w * n0; BS[q + 25] += cy * w * n1; BS[q + 26] += cy * w * n2; BS[q + 3] -= cx * gy; BS[q + 27] -= cy * gy; BS[q + 4] += cx * gx; BS[q + 28] += cy * gx; }
      }
      /* incompatible membrane modes 1-r², 1-s² (u and v each) */
      const c = (-2 * j0) / j, g0x = (c * r) / l, g0y = (-c * r * d1) / j0, g1y = (c * s) / d2, i = 12 * g;
      BI.fill(0, i, i + 12); BI[i] = g0x; BI[i + 5] = g0y; BI[i + 8] = g0y; BI[i + 9] = g0x; BI[i + 7] = g1y; BI[i + 10] = g1y;
    }
    return 4;
  }
  const B1 = [1, 2, 1, 0, 1, -1, -1, -1, -2], TT = new F64(27), TE = new F64(9), HB = new F64(27);
  function shell3B(X, h) {
    BS.fill(0);
    const x = (i, j) => X[3 * i] - X[3 * j], y = (i, j) => X[3 * i + 1] - X[3 * j + 1], A2 = x(1, 0) * y(2, 0) - x(2, 0) * y(1, 0), A = A2 / 2; if (!(A > 0)) badElement();
    const nxt = [1, 2, 0], prv = [2, 0, 1], nu = Math.min(0.499, Math.max(0, DM[1] / DM[4])), b0 = 1.5 * sqrt(Math.max(0.5 * (1 - 4 * nu * nu), 0.01));
    const dx = [0, 1, 2].map((i) => y(nxt[i], prv[i]) / A2), dy = [0, 1, 2].map((i) => x(prv[i], nxt[i]) / A2);
    const l2 = [0, 1, 2].map((k) => x(nxt[k], k) ** 2 + y(nxt[k], k) ** 2);   // side k runs from node k to the next
    /* rotation relative to the constant-strain rotation: rows of TT (3 x 9 membrane unknowns u v rz) */
    for (let r = 0; r < 3; r++) for (let i = 0; i < 3; i++) { TT[9 * r + 3 * i] = x(prv[i], nxt[i]) / (4 * A); TT[9 * r + 3 * i + 1] = y(prv[i], nxt[i]) / (4 * A); TT[9 * r + 3 * i + 2] = r === i ? 1 : 0; }
    /* natural (side) strains to cartesian */
    for (let k = 0; k < 3; k++) {
      const a = k, b = nxt[k], c = prv[k], f = l2[k] / (4 * A * A);
      TE[k] = y(b, c) * y(a, c) * f; TE[3 + k] = x(b, c) * x(a, c) * f; TE[6 + k] = (y(b, c) * x(c, a) + x(c, b) * y(a, c)) * f;
    }
    /* bending: edge rotation increments d_k = e_k . unknowns. Shear flexibility of each side from the average moduli */
    const Db = ((DM[0] + DM[4]) / 2) * (h ** 3 / 12), Dg = (5 / 6) * ((DS[0] + DS[3]) / 2) * h;
    for (let g = 0; g < 3; g++) {
      const P = TRI[3][g], L = [1 - P[0] - P[1], P[0], P[1]], o = g * NR * 24; SA[g] = 2 * A * P[2];
      /* membrane: constant part from the lumping matrix with drilling (alpha = 3/2), linear part from TE Q TT */
      for (let i = 0; i < 3; i++) {
        const q = o + 6 * i, j = nxt[i], k = prv[i], al = 1.5;
        BS[q] = dx[i]; BS[q + 25] = dy[i]; BS[q + 48] = dy[i]; BS[q + 49] = dx[i];
        BS[q + 5] = ((al / 6) * y(j, k) * (y(i, k) - y(j, i))) / A2; BS[q + 29] = ((al / 6) * x(k, j) * (x(k, i) - x(i, j))) / A2; BS[q + 53] = ((al / 3) * (x(k, i) * y(i, k) - x(i, j) * y(j, i))) / A2;
      }
      for (let r = 0; r < 3; r++) for (let c = 0; c < 9; c++) { let s = 0; for (let k = 0; k < 3; k++) { const f = (2 * A) / (3 * l2[r]); let q = 0; for (let n = 0; n < 3; n++) q += L[n] * B1[QI[n][3 * r + k]]; s += f * q * TT[9 * k + c]; } HB[9 * r + c] = s; }
      for (let r = 0; r < 3; r++) for (let c = 0; c < 9; c++) { const v = b0 * (TE[3 * r] * HB[c] + TE[3 * r + 1] * HB[9 + c] + TE[3 * r + 2] * HB[18 + c]), n = (c / 3) | 0, i = c % 3; BS[o + 24 * r + 6 * n + (i === 2 ? 5 : i)] += v; }
      /* curvature of the linear part: displacement = z*(ry, -rx) */
      for (let i = 0; i < 3; i++) { const q = o + 72 + 6 * i; BS[q + 4] = dx[i]; BS[q + 24 + 3] = -dy[i]; BS[q + 48 + 4] = dy[i]; BS[q + 48 + 3] = -dx[i]; }
      for (let k = 0; k < 3; k++) {
        const a = k, b = nxt[k], cx = x(b, a), cy = y(b, a), len = sqrt(l2[k]), C = cx / len, Sn = cy / len, ph = (12 * Db) / (Dg * l2[k]), f = -3 / (2 * len * (1 + ph));
        const Px = 4 * (L[a] * dx[b] + L[b] * dx[a]), Py = 4 * (L[a] * dy[b] + L[b] * dy[a]);
        /* row of d_k: f*(wb - wa + len/2*(bsa + bsb)), bs = C*ry - S*rx */
        const add = (row, v) => { const q = o + 24 * row; BS[q + 6 * b + 2] += v * f; BS[q + 6 * a + 2] -= v * f; for (const n of [a, b]) { BS[q + 6 * n + 4] += (v * f * cx) / 2; BS[q + 6 * n + 3] -= (v * f * cy) / 2; } };
        add(3, Px * C); add(4, Py * Sn); add(5, Py * C + Px * Sn);
        /* side shear g_k = -(2/3) ph d_k carried to x,y with edge functions La grad Lb - Lb grad La */
        const w = (-2 / 3) * ph * len; add(6, w * (L[a] * dx[b] - L[b] * dx[a])); add(7, w * (L[a] * dy[b] - L[b] * dy[a]));
      }
    }
    return 3;
  }
  /* which of the nine template numbers sit where in Q1, Q2, Q3 */
  const QI = [[0, 1, 2, 3, 4, 5, 6, 7, 8], [8, 6, 7, 2, 0, 1, 5, 3, 4], [4, 5, 3, 7, 8, 6, 1, 2, 0]];

  /* strain rows for the current geometry; returns the number of points. arm: nodes to middle surface */
  function shellB(n, X, h, arm) {
    const ng = n === 4 ? shell4B(X) : shell3B(X, h);
    if (arm) for (let g = 0; g < ng; g++) for (let r = 0; r < NR; r++) { const q = (g * NR + r) * 24; for (let a = 0; a < n; a++) { BS[q + 6 * a + 4] += arm * BS[q + 6 * a]; BS[q + 6 * a + 3] -= arm * BS[q + 6 * a + 1]; } }
    return ng;
  }
  const DBS = new F64(NR * 24), DI = new F64(12);
  /* local stiffness, lower triangle, membrane modes last; m = row length */
  function shellKl(K, n, ng, h) {
    const N = 6 * n, na = n === 4 ? 4 : 0, m = N + na, b3 = h ** 3 / 12, sh = (5 / 6) * h, dr = n === 4 ? drill(h, SA[0] + SA[1] + SA[2] + SA[3]) * DM[8] * h : 0;
    for (let i = 0; i < m; i++) K.fill(0, i * m, i * m + i + 1);
    for (let g = 0; g < ng; g++) {
      const w = SA[g], o = g * NR * 24;
      for (let j = 0; j < N; j++) {
        const a = BS[o + j], b = BS[o + 24 + j], c = BS[o + 48 + j], d = BS[o + 72 + j], e = BS[o + 96 + j], f = BS[o + 120 + j], p = BS[o + 144 + j], q = BS[o + 168 + j];
        for (let i = 0; i < 3; i++) { DBS[24 * i + j] = w * h * (DM[3 * i] * a + DM[3 * i + 1] * b + DM[3 * i + 2] * c); DBS[72 + 24 * i + j] = w * b3 * (DM[3 * i] * d + DM[3 * i + 1] * e + DM[3 * i + 2] * f); }
        DBS[144 + j] = w * sh * (DS[0] * p + DS[1] * q); DBS[168 + j] = w * sh * (DS[2] * p + DS[3] * q); DBS[192 + j] = w * dr * BS[o + 192 + j];
      }
      const R = dr ? NR : NR - 1;
      for (let r = 0; r < R; r++) for (let i = 0; i < N; i++) { const v = BS[o + 24 * r + i]; if (v === 0) continue; const t = i * m, q = 24 * r; for (let j = 0; j <= i; j++) K[t + j] += v * DBS[q + j]; }
      for (let i = 0; i < na; i++) {
        const t = (N + i) * m, u = 12 * g + i;
        for (let r = 0; r < 3; r++) DI[r] = w * h * (DM[3 * r] * BI[u] + DM[3 * r + 1] * BI[u + 4] + DM[3 * r + 2] * BI[u + 8]);
        for (let j = 0; j < N; j++) K[t + j] += DI[0] * BS[o + j] + DI[1] * BS[o + 24 + j] + DI[2] * BS[o + 48 + j];
        for (let j = 0; j <= i; j++) K[t + N + j] += DI[0] * BI[12 * g + j] + DI[1] * BI[12 * g + 4 + j] + DI[2] * BI[12 * g + 8 + j];
      }
    }
    return m;
  }
  function squeeze(K, m, N) { if (m > N) for (let i = 0; i < N; i++) for (let j = 0; j <= i; j++) K[i * N + j] = K[i * m + j]; mirror(K, N, N); }
  function shellK(type, xe, mat, o, Ke) {
    const n = NPE[type], h = o.th || 1, N = 6 * n; shellGeom(n, xe); shellD(mat, tempOf(o));
    const ng = shellB(n, XL, h, shellArm(o)), m = shellKl(KL, n, ng, h); if (m > N) condense(KL, m, m, m - N, null);
    squeeze(KL, m, N); return rotateK(KL, N, RS, Ke);
  }
  const SF = new F64(28);
  function shellThermRow(type, mat, Te, Tref, h, n, ng, out) {      // ∫ B' D eps_thermal on the middle surface
    const tb = table(type, CFG[type].k), N = 6 * n; out.fill(0);
    for (let g = 0; g < ng; g++) {
      const e = expand(mat, tAt(tb.N, g * n, Te, n), Tref) * SA[g] * h, a = e * (DM[0] + DM[1]), b = e * (DM[3] + DM[4]), c = e * (DM[6] + DM[7]), o = g * NR * 24;
      for (let j = 0; j < N; j++) out[j] += a * BS[o + j] + b * BS[o + 24 + j] + c * BS[o + 48 + j];
      if (n === 4) for (let j = 0; j < 4; j++) out[N + j] += a * BI[12 * g + j] + b * BI[12 * g + 4 + j] + c * BI[12 * g + 8 + j];
    }
  }
  function shellThermal(type, xe, mat, Te, Tref, o, fe) {
    const n = NPE[type], h = o.th || 1, N = 6 * n; shellGeom(n, xe); shellD(mat, o.T != null ? o.T : mean(Te, n));
    const ng = shellB(n, XL, h, shellArm(o)); shellThermRow(type, mat, Te, Tref, h, n, ng, SF);
    if (n === 4) { const m = shellKl(KL, n, ng, h); condense(KL, m, m, m - N, SF); }
    toGlobal(RS, SF, N, fe); return fe;
  }
  /* membrane strain, curvature, shear at each point (8 numbers per point in SE), thermal part taken off */
  const SE = new F64(4 * 8);
  function shellStrains(type, xe, ue, mat, o) {
    const n = NPE[type], h = o.th || 1, N = 6 * n, hot = o.Te != null, T = o.T != null ? o.T : hot ? mean(o.Te, n) : undefined, Tref = o.Tref != null ? o.Tref : MT.at(mat).Tref;
    shellGeom(n, xe); shellD(mat, T); const ng = shellB(n, XL, h, shellArm(o)); toLocal(RS, ue, N, UL);
    if (n === 4) { if (hot) shellThermRow(type, mat, o.Te, Tref, h, n, ng, SF); const m = shellKl(KL, n, ng, h); condense(KL, m, m, 4, hot ? SF : null); recover(KL, m, m, 4, UL, hot ? SF : null); }
    const tb = table(type, CFG[type].k);
    for (let g = 0; g < ng; g++) {
      for (let r = 0; r < 8; r++) { let s = 0; const q = (g * NR + r) * 24; for (let j = 0; j < N; j++) s += BS[q + j] * UL[j]; if (r < 3 && n === 4) for (let j = 0; j < 4; j++) s += BI[12 * g + 4 * r + j] * UL[N + j]; SE[8 * g + r] = s; }
      if (hot) { const e = expand(mat, tAt(tb.N, g * n, o.Te, n), Tref); SE[8 * g] -= e; SE[8 * g + 1] -= e; }
    }
    return ng;
  }
  function shellStress(type, xe, ue, mat, o, sig, eps) {
    const ng = shellStrains(type, xe, ue, mat, o), z = ((o.layer == null ? 1 : o.layer) * (o.th || 1)) / 2, f = 1.25 * (1 - (o.layer == null ? 1 : o.layer) ** 2);   // shear is parabolic through the thickness; 1.25 = 1.5 * 5/6
    for (let g = 0; g < ng; g++) {
      const q = 8 * g, i = 6 * g, x = SE[q] + z * SE[q + 3], y = SE[q + 1] + z * SE[q + 4], xy = SE[q + 2] + z * SE[q + 5];
      SG[i] = DM[0] * x + DM[1] * y + DM[2] * xy; SG[i + 1] = DM[3] * x + DM[4] * y + DM[5] * xy; SG[i + 3] = DM[6] * x + DM[7] * y + DM[8] * xy; SG[i + 2] = 0;
      SG[i + 5] = f * (DS[0] * SE[q + 6] + DS[1] * SE[q + 7]); SG[i + 4] = f * (DS[2] * SE[q + 6] + DS[3] * SE[q + 7]);
      EP[i] = x; EP[i + 1] = y; EP[i + 2] = thickStrain(mat, undefined, x, y); EP[i + 3] = xy; EP[i + 5] = f * SE[q + 6]; EP[i + 4] = f * SE[q + 7];
    }
    shellOut(type, RS, sig, eps);
  }
  /* point values in element axes (SG, EP) to nodes in global axes */
  function shellOut(type, R, sig, eps) {
    const n = NPE[type], rule = CFG[type].s; toNodes(type, rule, SG, sig, 6); if (eps) toNodes(type, rule, EP, eps, 6);
    for (let a = 0; a < n; a++) { turnSym(R, sig, 6 * a, 1); if (eps) turnSym(R, eps, 6 * a, 2); }
  }
  const T9 = new F64(9);
  function turnSym(R, v, i, e) {                                   // local to global for a stress (e=1) or strain (e=2) 6-vector
    const xx = v[i], yy = v[i + 1], zz = v[i + 2], xy = v[i + 3] / e, yz = v[i + 4] / e, xz = v[i + 5] / e;
    for (let j = 0; j < 3; j++) { const a = R[j], b = R[3 + j], c = R[6 + j]; T9[j] = xx * a + xy * b + xz * c; T9[3 + j] = xy * a + yy * b + yz * c; T9[6 + j] = xz * a + yz * b + zz * c; }
    const s = (p, q) => R[p] * T9[q] + R[3 + p] * T9[3 + q] + R[6 + p] * T9[6 + q];
    v[i] = s(0, 0); v[i + 1] = s(1, 1); v[i + 2] = s(2, 2); v[i + 3] = e * s(0, 1); v[i + 4] = e * s(1, 2); v[i + 5] = e * s(0, 2);
  }
  /* move a local matrix from the middle surface to the nodes: u_mid = u + rot × (arm n) */
  function shiftK(K, n, arm) {
    const N = 6 * n;
    for (let i = 0; i < N; i++) for (let a = 0; a < n; a++) { const q = i * N + 6 * a; K[q + 4] += arm * K[q]; K[q + 3] -= arm * K[q + 1]; }
    for (let a = 0; a < n; a++) for (let j = 0; j < N; j++) { K[(6 * a + 4) * N + j] += arm * K[6 * a * N + j]; K[(6 * a + 3) * N + j] -= arm * K[(6 * a + 1) * N + j]; }
  }
  function shellShift(type, xe, o, fe) {
    const arm = shellArm(o); if (!arm) return; const n = NPE[type]; shellFrame(n, xe, RS);
    const a = arm * RS[6], b = arm * RS[7], c = arm * RS[8];
    for (let k = 0; k < n; k++) { const x = fe[6 * k], y = fe[6 * k + 1], z = fe[6 * k + 2]; fe[6 * k + 3] += b * z - c * y; fe[6 * k + 4] += c * x - a * z; fe[6 * k + 5] += a * y - b * x; }
  }
  function shellM(type, xe, mat, o, Me, lumped) {
    const n = NPE[type], h = o.th || 1, arm = shellArm(o), N = 6 * n, rot = (h * h) / 12;
    scalarMass(type, xe, MT.at(mat).rho * h, o, lumped);
    const K = arm && !lumped ? KL : Me; K.fill(0, 0, N * N);
    for (let a = 0; a < n; a++) for (let b = 0; b < n; b++) { const m = SM[a * n + b]; for (let i = 0; i < 3; i++) { K[(6 * a + i) * N + 6 * b + i] = m; K[(6 * a + 3 + i) * N + 6 * b + 3 + i] = m * (rot + (lumped ? arm * arm : 0)); } }
    if (K === Me) return Me;
    shellFrame(n, xe, RS); shiftK(KL, n, arm); return rotateK(KL, N, RS, Me);
  }
  function shellGeo(type, xe, ue, mat, o, Kg) {
    const ng = shellStrains(type, xe, ue, mat, o), n = NPE[type], N = 6 * n, h = o.th || 1, arm = shellArm(o), t = (h * h) / 12, tb = table(type, CFG[type].k);
    KL.fill(0, 0, N * N);
    for (let g = 0; g < ng; g++) {
      const q = 8 * g, w = SA[g] * h, x = SE[q], y = SE[q + 1], xy = SE[q + 2], a0 = w * (DM[0] * x + DM[1] * y + DM[2] * xy), a1 = w * (DM[3] * x + DM[4] * y + DM[5] * xy), a2 = w * (DM[6] * x + DM[7] * y + DM[8] * xy);
      let a = 0, b = 0, c = 0, d = 0; for (let k = 0; k < n; k++) { const u = tb.dN[3 * (g * n + k)], v = tb.dN[3 * (g * n + k) + 1]; a += u * XL[3 * k]; b += u * XL[3 * k + 1]; c += v * XL[3 * k]; d += v * XL[3 * k + 1]; }
      const J = 1 / (a * d - b * c);
      for (let k = 0; k < n; k++) { const u = tb.dN[3 * (g * n + k)], v = tb.dN[3 * (g * n + k) + 1]; G2[2 * k] = (d * u - b * v) * J; G2[2 * k + 1] = (a * v - c * u) * J; }
      for (let k = 0; k < n; k++) for (let l = 0; l < n; l++) {
        const v = G2[2 * k] * (a0 * G2[2 * l] + a2 * G2[2 * l + 1]) + G2[2 * k + 1] * (a2 * G2[2 * l] + a1 * G2[2 * l + 1]), r = 6 * k * N + 6 * l;
        KL[r] += v; KL[r + N + 1] += v; KL[r + 2 * N + 2] += v; KL[r + 3 * N + 3] += t * v; KL[r + 4 * N + 4] += t * v;
      }
    }
    if (arm) shiftK(KL, n, arm);
    return rotateK(KL, N, RS, Kg);
  }

  /* =====================================================================
     Public linear calls
     ===================================================================== */
  const NONE = {};
  const kind = (type) => (type === 'beam2' ? 2 : ET[type].shell ? 1 : 0);
  EL.K = (type, xe, mat, o, Ke) => { const k = kind(type); return (k === 0 ? solidK : k === 1 ? shellK : beamK)(type, xe, mat, o || NONE, Ke); };
  EL.M = (type, xe, mat, o, Me, lumped) => { const k = kind(type); return (k === 0 ? solidM : k === 1 ? shellM : beamM)(type, xe, mat, o || NONE, Me, lumped); };
  /* what desktop/native/src/elem.cpp needs to make K, M and the stress of a whole block at once. null: this element, material or matrix is done here only.
     hot = the elements have different temperatures, what: 'K', 'M' or 'S' */
  EL.pack = function (type, mat, o, hot, what) {
    const c = MT.prep(mat), g = CFG[type], sh = kind(type) === 1, T = tempOf(o); if (kind(type) === 2 || isFlat(type) || (c.tdep && hot) || turns(type, mat, o)) return null;
    const p = MT.at(mat, T);
    if (sh) { const arm = shellArm(o); return what === 'S' || (what === 'M' && arm) ? null : { npe: NPE[type], nd: 6, im: 0, vol: 0, keep: 0, rho: p.rho || 0, D: MT.D(mat, T, 'pstress'), ortho: c.model === 'ortho' ? 1 : 0, g1: c.model === 'ortho' ? c.or[8] : p.G, g2: c.model === 'ortho' ? c.or[7] : p.G, th: o.th || 1, arm, m: table(type, g.m) }; }
    const vol = useVol(type, c, p.nu);
    return { npe: NPE[type], nd: 3, im: g.im, vol, keep: vol ? STAB(type) : 0, rho: p.rho || 0, D: MT.D(mat, T, null), k: table(type, g.k), c: g.im ? table(type, 'hex8c') : null, full: type === 'hex20' ? table(type, 'hex27') : null, m: table(type, g.m), s: table(type, g.s), fit: fit(type, g.s) };
  };
  EL.thermal = (type, xe, mat, Te, Tref, o, fe) => { const k = kind(type); return (k === 0 ? solidThermal : k === 1 ? shellThermal : beamThermal)(type, xe, mat, Te, Tref, o || NONE, fe); };
  EL.stress = (type, xe, ue, mat, o, sig, eps) => { const k = kind(type); return (k === 0 ? solidStress : k === 1 ? shellStress : beamStress)(type, xe, ue, mat, o || NONE, sig, eps); };
  EL.geo = (type, xe, ue, mat, o, Kg) => { const k = kind(type); return (k === 0 ? solidGeo : k === 1 ? shellGeo : beamGeo)(type, xe, ue, mat, o || NONE, Kg); };
  EL.body = function (type, xe, b, o, fe) {
    o = o || NONE;
    if (type === 'beam2') return beamBody(xe, b, o, fe);
    const tb = table(type, CFG[type].m), n = tb.npe, nd = EL.nd(type), f = ET[type].shell ? o.th || 1 : 1;
    weights(type, xe, tb, o); fe.fill(0, 0, nd * n);
    for (let g = 0, q = 0; g < tb.n; g++, q += n) {
      let x = 0, y = 0, z = 0;
      for (let k = 0; k < n; k++) { const N = tb.N[q + k]; x += N * b[3 * k]; y += N * b[3 * k + 1]; z += N * b[3 * k + 2]; }
      const w = MW[g] * f;
      for (let k = 0; k < n; k++) { const N = tb.N[q + k] * w; fe[nd * k] += N * x; fe[nd * k + 1] += N * y; if (nd > 2) fe[nd * k + 2] += N * z; }
    }
    if (nd === 6) shellShift(type, xe, o, fe);
    return fe;
  };

  /* =====================================================================
     Facets: traction, follower pressure, film coefficient
     ===================================================================== */
  const FR = { tri3: 'tri3', tri6: 'tri7', quad4: 'quad4', quad8: 'quad9', line2: 'line2', line3: 'line3' };
  /* area vector weights of a facet at each point into MW; nx,ny,nz unit normal not needed here */
  function facetWeights(ftype, xf, tb, o) {
    const n = tb.npe, line = ftype[0] === 'l', axi = o.flat === 'axi', th = line && o.flat ? (axi ? 1 : o.th || 1) : 1;
    for (let g = 0; g < tb.n; g++) {
      let a = 0, b = 0, c = 0, d = 0, e = 0, f = 0, r = 0;
      for (let k = 0, q = 3 * g * n; k < n; k++, q += 3) { const x = xf[3 * k], y = xf[3 * k + 1], z = xf[3 * k + 2]; a += tb.dN[q] * x; b += tb.dN[q] * y; c += tb.dN[q] * z; d += tb.dN[q + 1] * x; e += tb.dN[q + 1] * y; f += tb.dN[q + 1] * z; r += tb.N[g * n + k] * x; }
      MW[g] = tb.w[g] * th * (line ? Math.hypot(a, b, c) * (axi ? 2 * PI * r : 1) : Math.hypot(b * f - c * e, c * d - a * f, a * e - b * d));
    }
  }
  EL.facet = function (ftype, xf, q, o, ff) {
    o = o || NONE;
    const tb = table(ftype, FR[ftype]), n = tb.npe; facetWeights(ftype, xf, tb, o); ff.fill(0, 0, 3 * n);
    for (let g = 0, i = 0; g < tb.n; g++, i += n) {
      let x = 0, y = 0, z = 0;
      for (let k = 0; k < n; k++) { const N = tb.N[i + k]; x += N * q[3 * k]; y += N * q[3 * k + 1]; z += N * q[3 * k + 2]; }
      for (let k = 0; k < n; k++) { const N = tb.N[i + k] * MW[g]; ff[3 * k] += N * x; ff[3 * k + 1] += N * y; ff[3 * k + 2] += N * z; }
    }
    return ff;
  };
  EL.facetH = function (ftype, xf, h, o, Ke) {                      // ∫ h Na Nb ; h a number or one per node
    o = o || NONE;
    const tb = table(ftype, FR[ftype]), n = tb.npe; facetWeights(ftype, xf, tb, o); Ke.fill(0, 0, n * n);
    for (let g = 0, i = 0; g < tb.n; g++, i += n) {
      const w = MW[g] * (typeof h === 'number' ? h : tAt(tb.N, i, h, n));
      for (let a = 0; a < n; a++) for (let b = 0; b < n; b++) Ke[a * n + b] += w * tb.N[i + a] * tb.N[i + b];
    }
    return Ke;
  };
  /* pressure on the current shape. ff = -∫ N p n dA, Kf = -d(ff)/dx */
  EL.press = function (ftype, xf, p, o, ff, Kf) {
    o = o || NONE;
    const tb = table(ftype, FR[ftype]), n = tb.npe, m = 3 * n, line = ftype[0] === 'l', axi = o.flat === 'axi', th = axi ? 2 * PI : o.th || 1;
    ff.fill(0, 0, m); if (Kf) Kf.fill(0, 0, m * m);
    for (let g = 0, i = 0; g < tb.n; g++, i += n) {
      let a = 0, b = 0, c = 0, d = 0, e = 0, f = 0, r = 0, pg = 0;
      for (let k = 0, q = 3 * i; k < n; k++, q += 3) { const x = xf[3 * k], y = xf[3 * k + 1], z = xf[3 * k + 2]; a += tb.dN[q] * x; b += tb.dN[q] * y; c += tb.dN[q] * z; d += tb.dN[q + 1] * x; e += tb.dN[q + 1] * y; f += tb.dN[q + 1] * z; r += tb.N[i + k] * x; pg += tb.N[i + k] * p[k]; }
      if (line) {                                                  // outward normal of a counter-clockwise boundary: (dy, -dx)
        const w = tb.w[g] * pg * th, R = axi ? r : 1;
        for (let k = 0; k < n; k++) {
          const N = tb.N[i + k] * w; ff[3 * k] -= N * b * R; ff[3 * k + 1] += N * a * R;
          if (Kf) for (let l = 0; l < n; l++) { const D = tb.dN[3 * (i + l)], M = axi ? tb.N[i + l] : 0; Kf[3 * k * m + 3 * l + 1] += N * D * R; Kf[3 * k * m + 3 * l] += N * b * M; Kf[(3 * k + 1) * m + 3 * l] -= N * (D * R + a * M); }
        }
        continue;
      }
      const w = tb.w[g] * pg, X = b * f - c * e, Y = c * d - a * f, Z = a * e - b * d;
      for (let k = 0; k < n; k++) {
        const N = tb.N[i + k] * w; ff[3 * k] -= N * X; ff[3 * k + 1] -= N * Y; ff[3 * k + 2] -= N * Z;
        if (Kf) for (let l = 0; l < n; l++) {                       // d(xr × xs) = δxr × xs + xr × δxs = v × δx with v = Ns xr - Nr xs
          const R = tb.dN[3 * (i + l)], S = tb.dN[3 * (i + l) + 1], u = N * (S * a - R * d), v = N * (S * b - R * e), z = N * (S * c - R * f), j = 3 * k * m + 3 * l;
          Kf[j + 1] -= z; Kf[j + 2] += v; Kf[j + m] += z; Kf[j + m + 2] -= u; Kf[j + 2 * m] -= v; Kf[j + 2 * m + 1] += u;
        }
      }
    }
    return ff;
  };

  /* =====================================================================
     Finding a point in an element
     ===================================================================== */
  const cN = new F64(20), cD = new F64(60);
  const outside = {                                                // how far beyond the element in natural units, 0 = inside
    tet: (r, s, t) => Math.max(-r, -s, -t, r + s + t - 1, 0), hex: (r, s, t) => Math.max(abs(r), abs(s), abs(t), 1) - 1,
    wedge: (r, s, t) => Math.max(-r, -s, r + s - 1, abs(t) - 1, 0), pyr: (r, s, t) => Math.max(-t, t - 1, abs(r) - 1 + t, abs(s) - 1 + t, 0),
    tri: (r, s) => Math.max(-r, -s, r + s - 1, 0), quad: (r, s) => Math.max(abs(r), abs(s), 1) - 1, line: (r) => Math.max(abs(r), 1) - 1
  };
  const start = { tet: [0.25, 0.25, 0.25], hex: [0, 0, 0], wedge: [1 / 3, 1 / 3, 0], pyr: [0, 0, 0.2], tri: [1 / 3, 1 / 3, 0], quad: [0, 0, 0], line: [0, 0, 0] };
  EL.locate = function (type, xe, p) {
    const fam = FAMILY(type), dim = fam === 'line' ? 1 : fam === 'tri' || fam === 'quad' ? 2 : 3, n = NPE[type];
    let [r, s, t] = start[fam], ok = false, dist = 0;
    let L = 0; for (let k = 1; k < n; k++) L = Math.max(L, abs(xe[3 * k] - xe[0]), abs(xe[3 * k + 1] - xe[1]), abs(xe[3 * k + 2] - xe[2]));
    for (let it = 0; it < 30; it++) {
      shape(type, r, s, t, cN, cD);
      let x = p[0], y = p[1], z = p[2] || 0, a = 0, b = 0, c = 0, d = 0, e = 0, f = 0, g = 0, h = 0, i = 0;
      for (let k = 0; k < n; k++) {
        const X = xe[3 * k], Y = xe[3 * k + 1], Z = xe[3 * k + 2], u = cD[3 * k], v = cD[3 * k + 1], w = cD[3 * k + 2], N = cN[k];
        x -= N * X; y -= N * Y; z -= N * Z; a += u * X; b += u * Y; c += u * Z; d += v * X; e += v * Y; f += v * Z; g += w * X; h += w * Y; i += w * Z;
      }
      let dr, ds = 0, dt = 0;
      if (dim === 3) {
        const A = e * i - f * h, B = f * g - d * i, C = d * h - e * g, v = 1 / (a * A + b * B + c * C || 1e-300);
        dr = (x * A + y * B + z * C) * v; ds = (x * (c * h - b * i) + y * (a * i - c * g) + z * (b * g - a * h)) * v; dt = (x * (b * f - c * e) + y * (c * d - a * f) + z * (a * e - b * d)) * v;
        dist = 0;
      } else if (dim === 2) {                                      // closest point on the surface (Gauss-Newton)
        const rr = a * a + b * b + c * c, ss = d * d + e * e + f * f, rs = a * d + b * e + c * f, u = x * a + y * b + z * c, v = x * d + y * e + z * f, q = 1 / (rr * ss - rs * rs || 1e-300);
        dr = (ss * u - rs * v) * q; ds = (rr * v - rs * u) * q;
        const X = b * f - c * e, Y = c * d - a * f, Z = a * e - b * d; dist = (x * X + y * Y + z * Z) / (Math.hypot(X, Y, Z) || 1);
      } else { const rr = a * a + b * b + c * c || 1e-300; dr = (x * a + y * b + z * c) / rr; dist = sqrt(Math.max(0, x * x + y * y + z * z - (x * a + y * b + z * c) ** 2 / rr)); }
      const big = Math.max(abs(dr), abs(ds), abs(dt)), k = big > 1 ? 1 / big : 1;
      r += k * dr; s += k * ds; t += k * dt;
      if (dim === 3 && fam === 'pyr' && t > 1 - 1e-9) t = 1 - 1e-9;
      if (big < 1e-12) { ok = true; break; }
      if (abs(r) > 50 || abs(s) > 50 || abs(t) > 50) break;
      if (it > 6 && big < 1e-9) { ok = true; break; }
    }
    const out = ok ? outside[fam](r, s, t) : 1e9;
    /* true distance: to the nearest point of the clamped element for points outside */
    let d = abs(dist);
    if (out > 0 && ok) {
      let [u, v, w] = [r, s, t]; const c1 = (q) => Math.max(-1, Math.min(1, q)), c0 = (q) => Math.max(0, Math.min(1, q));
      if (fam === 'hex' || fam === 'quad' || fam === 'line') { u = c1(u); v = c1(v); w = c1(w); }
      else if (fam === 'pyr') { w = c0(w); u = Math.max(w - 1, Math.min(1 - w, u)); v = Math.max(w - 1, Math.min(1 - w, v)); }
      else { u = c0(u); v = c0(v); w = fam === 'wedge' ? c1(w) : c0(w); const m = u + v + (fam === 'tet' ? w : 0); if (m > 1) { u /= m; v /= m; if (fam === 'tet') w /= m; } }
      shape(type, u, v, dim === 3 ? w : 0, cN, cD); let x = p[0], y = p[1], z = p[2] || 0;
      for (let k = 0; k < n; k++) { x -= cN[k] * xe[3 * k]; y -= cN[k] * xe[3 * k + 1]; z -= cN[k] * xe[3 * k + 2]; }
      d = Math.hypot(x, y, z);
    }
    return { r, s, t: dim === 3 ? t : dist, inside: out < 1e-6 && (dim === 3 || abs(dist) < 1e-6 * L), out, d };
  };

  /* =====================================================================
     Heat: one unknown per node
     ===================================================================== */
  /* in-plane or spatial gradients for conduction at the points of a table: G and W. Shells use local axes and give global fluxes through SH */
  const SH = new F64(9 * MAXG);
  function heatGrad(type, xe, tb, o) {
    if (type === 'beam2') {
      const dx = xe[3] - xe[0], dy = xe[4] - xe[1], dz = xe[5] - xe[2], L2 = dx * dx + dy * dy + dz * dz, L = sqrt(L2), A = o.sec ? o.sec.A : 1;
      for (let g = 0; g < tb.n; g++) { W[g] = (tb.w[g] / 2) * L * A; G.set([-dx / L2, -dy / L2, -dz / L2], 3 * g); G.set([dx / L2, dy / L2, dz / L2], 3 * (tb.n + g)); }
      return 2;
    }
    if (!ET[type].shell) { const n = isFlat(type) ? grad2(type, xe, tb, 0, G, W, o) : grad3(type, xe, tb, 0, G, W); if (!n) badElement(); if (isFlat(type)) for (let i = 2; i < 3 * n * tb.n; i += 3) G[i] = 0; return n; }
    const n = tb.npe, th = o.th || 1;                              // surface gradient in 3D from the metric
    for (let g = 0; g < tb.n; g++) {
      let a = 0, b = 0, c = 0, d = 0, e = 0, f = 0;
      for (let k = 0, q = 3 * g * n; k < n; k++, q += 3) { a += tb.dN[q] * xe[3 * k]; b += tb.dN[q] * xe[3 * k + 1]; c += tb.dN[q] * xe[3 * k + 2]; d += tb.dN[q + 1] * xe[3 * k]; e += tb.dN[q + 1] * xe[3 * k + 1]; f += tb.dN[q + 1] * xe[3 * k + 2]; }
      const rr = a * a + b * b + c * c, ss = d * d + e * e + f * f, rs = a * d + b * e + c * f, j2 = rr * ss - rs * rs; if (!(j2 > 0)) badElement();
      W[g] = tb.w[g] * sqrt(j2) * th;
      for (let k = 0, q = 3 * g * n; k < n; k++, q += 3) { const u = (ss * tb.dN[q] - rs * tb.dN[q + 1]) / j2, v = (rr * tb.dN[q + 1] - rs * tb.dN[q]) / j2, p = 3 * (k * tb.n + g); G[p] = u * a + v * d; G[p + 1] = u * b + v * e; G[p + 2] = u * c + v * f; }
    }
    return n;
  }
  EL.KT = function (type, xe, mat, o, Ke) {
    o = o || NONE;
    const tb = table(type, type === 'beam2' ? 'line2' : CFG[type].k), k = MT.at(mat, o.T).k, n = heatGrad(type, xe, tb, o), ng = tb.n;
    for (let a = 0; a < n; a++) for (let b = 0; b <= a; b++) { let s = 0; for (let g = 0; g < ng; g++) { const p = 3 * (a * ng + g), q = 3 * (b * ng + g); s += W[g] * (G[p] * G[q] + G[p + 1] * G[q + 1] + G[p + 2] * G[q + 2]); } Ke[a * n + b] = Ke[b * n + a] = k * s; }
    return Ke;
  };
  EL.CT = function (type, xe, mat, o, Ke, lumped) {
    o = o || NONE;
    const p = MT.at(mat, o.T), f = p.rho * p.cp;
    if (type === 'beam2') { const v = f * EL.vol(type, xe, o); Ke[0] = Ke[3] = lumped ? v / 2 : v / 3; Ke[1] = Ke[2] = lumped ? 0 : v / 6; return Ke; }
    const n = scalarMass(type, xe, f * (ET[type].shell ? o.th || 1 : 1), o, lumped);
    for (let i = 0; i < n * n; i++) Ke[i] = SM[i];
    return Ke;
  };
  EL.flux = function (type, xe, Te, mat, o, q) {
    o = o || NONE;
    const rule = type === 'beam2' ? 'line2' : CFG[type].s, tb = table(type, rule), n = heatGrad(type, xe, tb, o), ng = tb.n;
    for (let g = 0; g < ng; g++) {
      let x = 0, y = 0, z = 0; for (let a = 0; a < n; a++) { const p = 3 * (a * ng + g), T = Te[a]; x += G[p] * T; y += G[p + 1] * T; z += G[p + 2] * T; }
      const k = MT.at(mat, tAt(tb.N, g * n, Te, n)).k; EP[3 * g] = -k * x; EP[3 * g + 1] = -k * y; EP[3 * g + 2] = -k * z;
    }
    toNodes(type, rule, EP, q, 3);
    return q;
  };
  /* =====================================================================
     Nonlinear material points.
     Large strain uses the logarithmic strain E = ½ ln(F'F) in the undeformed axes: the small-strain laws (elastic, orthotropic,
     J2 plasticity, thermal expansion) act on E, and the result is carried to the current shape with exact derivatives. That is
     objective for any rotation. Rubber works on principal stretches. Results are Kirchhoff stress TAU (stress times volume ratio)
     and the matching spatial tangent CC, both global; for small strain simply stress and tangent.
     History per point: plastic strain (6), back stress (6), equivalent plastic strain, largest back stress so far; 2D adds the thickness stretch.
     ===================================================================== */
  const PS = 14, PS2 = 15, NLAY = 5, PSH = 8, NBP = 3, FIBN = 24;
  const TAU = new F64(6), CC = new F64(36), EE = new F64(6), TL = new F64(6), DL = new F64(36), EL6 = new F64(6), EPL = new F64(6), BTL = new F64(6), QL = new F64(6), QM = new F64(36), QW = new F64(36), NV = new F64(9);
  const X3 = new F64(3), V3 = new F64(9), LM = new F64(3), D1 = new F64(9), GG = new F64(6);
  const VI = [0, 3, 5, 3, 1, 4, 5, 4, 2];                          // pair (a,b) -> position in xx yy zz xy yz xz
  const PA = [0, 1, 2, 0, 1, 0], PB = [0, 1, 2, 1, 2, 2];
  let PEQ = 0, HEFF = 0, DBK = 0;

  /* eigenvalues X3 and unit eigenvectors (rows of V3) of a symmetric 3x3, cyclic Jacobi */
  function eig3(a, b, c, d, e, f) {                                // xx yy zz xy yz xz
    let v0 = 1, v1 = 0, v2 = 0, v3 = 0, v4 = 1, v5 = 0, v6 = 0, v7 = 0, v8 = 1;
    const tol = 1e-34 * (a * a + b * b + c * c + 2 * (d * d + e * e + f * f));
    for (let it = 0; it < 30; it++) {
      if (d * d + e * e + f * f <= tol) break;
      if (d !== 0) { const h = (b - a) / (2 * d), t = (h >= 0 ? 1 : -1) / (abs(h) + sqrt(h * h + 1)), k = 1 / sqrt(t * t + 1), s = t * k; a -= t * d; b += t * d; d = 0; let q = f; f = k * q - s * e; e = s * q + k * e; q = v0; v0 = k * q - s * v3; v3 = s * q + k * v3; q = v1; v1 = k * q - s * v4; v4 = s * q + k * v4; q = v2; v2 = k * q - s * v5; v5 = s * q + k * v5; }
      if (f !== 0) { const h = (c - a) / (2 * f), t = (h >= 0 ? 1 : -1) / (abs(h) + sqrt(h * h + 1)), k = 1 / sqrt(t * t + 1), s = t * k; a -= t * f; c += t * f; f = 0; let q = d; d = k * q - s * e; e = s * q + k * e; q = v0; v0 = k * q - s * v6; v6 = s * q + k * v6; q = v1; v1 = k * q - s * v7; v7 = s * q + k * v7; q = v2; v2 = k * q - s * v8; v8 = s * q + k * v8; }
      if (e !== 0) { const h = (c - b) / (2 * e), t = (h >= 0 ? 1 : -1) / (abs(h) + sqrt(h * h + 1)), k = 1 / sqrt(t * t + 1), s = t * k; b -= t * e; c += t * e; e = 0; let q = d; d = k * q - s * f; f = s * q + k * f; q = v3; v3 = k * q - s * v6; v6 = s * q + k * v6; q = v4; v4 = k * q - s * v7; v7 = s * q + k * v7; q = v5; v5 = k * q - s * v8; v8 = s * q + k * v8; }
    }
    X3[0] = a; X3[1] = b; X3[2] = c; V3[0] = v0; V3[1] = v1; V3[2] = v2; V3[3] = v3; V3[4] = v4; V3[5] = v5; V3[6] = v6; V3[7] = v7; V3[8] = v8;
  }
  /* divided differences of ½ ln x, safe for equal arguments: series when they are close, plain quotient otherwise */
  function dd1(x, y) {
    const m = (x + y) / 2, u = (x - y) / (x + y);
    if (abs(u) < 0.05) { const q = u * u; return ((1 + q * (1 / 3 + q * (1 / 5 + q * (1 / 7 + q * (1 / 9 + q / 11))))) * 0.5) / m; }
    return (0.5 * Math.log(x / y)) / (x - y);
  }
  function dd2(x, y, z) {
    let lo = Math.min(x, y, z), hi = Math.max(x, y, z); const m = (x + y + z) / 3;
    if (hi - lo < 0.1 * m) {
      const a = (x - m) / m, b = (y - m) / m, c = (z - m) / m, n = hi - lo < 1e-3 * m ? 6 : 13;
      let s = 0, ha = 1, hb = 1, hc = 1, sg = -0.5;                 // complete symmetric polynomials of the three distances
      for (let k = 2; k < n; k++) { s += (sg / k) * hc; ha *= a; hb = b * hb + ha; hc = c * hc + hb; sg = -sg; }
      return s / (m * m);
    }
    return (dd1(hi, x + y + z - hi - lo) - dd1(lo, x + y + z - hi - lo)) / (hi - lo);
  }

  /* hardening after an extra plastic strain dp. Isotropic: flow stress at p0 + dp. Kinematic: growth of the back stress along the
     flow direction, following the curve doubled in size while it swings back from the largest value so far (Masing's rule). */
  const curveAt = (c, p) => { const e = c.pe, n = e.length; let i = 0; while (i + 1 < n && p >= e[i + 1]) i++; HEFF = c.ph[i]; return c.ps[i] + c.ph[i] * (p - e[i]); };
  const curveInv = (c, s) => { const v = c.ps, n = v.length; let i = 0; while (i + 1 < n && s >= v[i + 1]) i++; return c.ph[i] > 0 ? c.pe[i] + (s - v[i]) / c.ph[i] : c.pe[i]; };
  let kP = 0, kQ = 0, kU = 0, kV = 0;                               // start and end on the doubled curve, stresses there
  function kinStart(c, b, bmax) {
    const s0 = c.ps[0]; bmax = Math.max(bmax, abs(b)); kQ = curveInv(c, s0 + bmax); kP = b >= bmax * (1 - 1e-12) ? kQ : Math.min(kQ, curveInv(c, s0 + (b + bmax) / 2));
    kU = curveAt(c, kP); kV = curveAt(c, kQ);
  }
  function kinGrow(c, dp) { const d1 = 2 * (kQ - kP); return dp < d1 ? 2 * (curveAt(c, kP + dp / 2) - kU) : 2 * (kV - kU) + curveAt(c, kQ + dp - d1) - kV; }
  /* solves q - 3G dp - hardening = flow stress for dp; sets HEFF to the slope and DBK to the back stress growth */
  function plasticStep(c, q, G3, p0, kin) {
    const s0 = c.ps[0]; let lo = 0, hi = (q - (kin || c.soft ? 0 : curveAt(c, p0))) / G3, dp = 0, r = 0;
    for (let it = 0; it < 60; it++) {
      const h = kin ? s0 + kinGrow(c, dp) : curveAt(c, p0 + dp); r = q - G3 * dp - h;
      if (abs(r) <= 1e-14 * q) break;
      if (r > 0) lo = dp; else hi = dp;
      let nx = dp + r / (G3 + HEFF); if (!(nx > lo && nx < hi)) nx = r > 0 && nx >= hi ? hi : (lo + hi) / 2;
      if (nx === dp) break;
      dp = nx;
    }
    if (kin) DBK = kinGrow(c, dp);
    return dp;
  }

  /* J2 with isotropic elasticity. e: strain less thermal part; ep, bt: plastic strain and back stress in the same axes.
     TL, DL out; ep and bt are updated in place; returns the plastic strain increment. */
  function j2(c, K, G2m, e, ep, bt, p0, bmax) {
    const G3 = 1.5 * G2m;
    let a = e[0] - ep[0], b = e[1] - ep[1], d = e[2] - ep[2]; const xy = 0.5 * (e[3] - ep[3]), yz = 0.5 * (e[4] - ep[4]), xz = 0.5 * (e[5] - ep[5]), tr = a + b + d, m = tr / 3, kin = c.kin;
    TL[0] = G2m * (a - m); TL[1] = G2m * (b - m); TL[2] = G2m * (d - m); TL[3] = G2m * xy; TL[4] = G2m * yz; TL[5] = G2m * xz;
    let n0 = TL[0], n1 = TL[1], n2 = TL[2], n3 = TL[3], n4 = TL[4], n5 = TL[5];
    if (kin) { n0 -= bt[0]; n1 -= bt[1]; n2 -= bt[2]; n3 -= bt[3]; n4 -= bt[4]; n5 -= bt[5]; }
    const nn = sqrt(n0 * n0 + n1 * n1 + n2 * n2 + 2 * (n3 * n3 + n4 * n4 + n5 * n5)), q = sqrt(1.5) * nn, sy = kin ? c.ps[0] : curveAt(c, p0);
    let th = 1, tb = 0, dp = 0; const pr = K * tr;
    if (q > sy * (1 + 1e-10)) {
      n0 /= nn; n1 /= nn; n2 /= nn; n3 /= nn; n4 /= nn; n5 /= nn;
      if (kin) { const b0 = sqrt(1.5 * (bt[0] * bt[0] + bt[1] * bt[1] + bt[2] * bt[2] + 2 * (bt[3] * bt[3] + bt[4] * bt[4] + bt[5] * bt[5]))), along = n0 * bt[0] + n1 * bt[1] + n2 * bt[2] + 2 * (n3 * bt[3] + n4 * bt[4] + n5 * bt[5]);
        /* the size of the back stress is known before the step, so the tangent stays exact and symmetric; its sign says whether flow continues or reverses */
        kinStart(c, along < 0 ? -b0 : b0, bmax); }
      dp = plasticStep(c, q, G3, p0, kin);
      const g = sqrt(1.5) * dp, k = G2m * g;
      TL[0] -= k * n0; TL[1] -= k * n1; TL[2] -= k * n2; TL[3] -= k * n3; TL[4] -= k * n4; TL[5] -= k * n5;
      ep[0] += g * n0; ep[1] += g * n1; ep[2] += g * n2; ep[3] += 2 * g * n3; ep[4] += 2 * g * n4; ep[5] += 2 * g * n5;
      if (kin) { const f = sqrt(2 / 3) * DBK; bt[0] += f * n0; bt[1] += f * n1; bt[2] += f * n2; bt[3] += f * n3; bt[4] += f * n4; bt[5] += f * n5; }
      th = 1 - (G3 * dp) / q; tb = G3 / (G3 + HEFF) - (1 - th);
    }
    TL[0] += pr; TL[1] += pr; TL[2] += pr;
    const u = G2m * th, v = K - u / 3, w = G2m * tb; DL.fill(0);
    DL[0] = DL[7] = DL[14] = v + u; DL[1] = DL[2] = DL[6] = DL[8] = DL[12] = DL[13] = v; DL[21] = DL[28] = DL[35] = u / 2;
    if (w) { NN[0] = n0; NN[1] = n1; NN[2] = n2; NN[3] = n3; NN[4] = n4; NN[5] = n5; for (let i = 0; i < 6; i++) for (let j = 0; j < 6; j++) DL[6 * i + j] -= w * NN[i] * NN[j]; }
    return dp;
  }
  const NN = new F64(6);
  const elastic = (K, G2m, e) => {
    const l = K - G2m / 3, t = l * (e[0] + e[1] + e[2]);
    TL[0] = t + G2m * e[0]; TL[1] = t + G2m * e[1]; TL[2] = t + G2m * e[2]; TL[3] = 0.5 * G2m * e[3]; TL[4] = 0.5 * G2m * e[4]; TL[5] = 0.5 * G2m * e[5];
    DL.fill(0); DL[0] = DL[7] = DL[14] = l + G2m; DL[1] = DL[2] = DL[6] = DL[8] = DL[12] = DL[13] = l; DL[21] = DL[28] = DL[35] = G2m / 2;
  };
  const linear6 = (D, e, t) => { for (let i = 0; i < 6; i++) { let s = 0; for (let j = 0; j < 6; j++) s += D[6 * i + j] * e[j]; t[i] = s; } };

  /* 6-vectors between axes. R: rows are the new axes. f = 1 for stress, 2 for strain (engineering shear). to: into the new axes */
  function turnTo(R, v, o, out, f) {
    const xx = v[o], yy = v[o + 1], zz = v[o + 2], xy = v[o + 3] / f, yz = v[o + 4] / f, xz = v[o + 5] / f;
    for (let a = 0; a < 3; a++) { const p = R[3 * a], q = R[3 * a + 1], r = R[3 * a + 2]; T9[3 * a] = xx * p + xy * q + xz * r; T9[3 * a + 1] = xy * p + yy * q + yz * r; T9[3 * a + 2] = xz * p + yz * q + zz * r; }
    for (let i = 0; i < 6; i++) { const a = 3 * PA[i], b = 3 * PB[i]; out[i] = (T9[a] * R[b] + T9[a + 1] * R[b + 1] + T9[a + 2] * R[b + 2]) * (i > 2 ? f : 1); }
  }
  function turnBack(R, v, out, o, f) {
    const xx = v[0], yy = v[1], zz = v[2], xy = v[3] / f, yz = v[4] / f, xz = v[5] / f;
    for (let i = 0; i < 3; i++) { const p = R[i], q = R[3 + i], r = R[6 + i]; T9[3 * i] = xx * p + xy * q + xz * r; T9[3 * i + 1] = xy * p + yy * q + yz * r; T9[3 * i + 2] = xz * p + yz * q + zz * r; }
    for (let i = 0; i < 6; i++) { const a = 3 * PA[i], b = PB[i]; out[o + i] = (T9[a] * R[b] + T9[a + 1] * R[3 + b] + T9[a + 2] * R[6 + b]) * (i > 2 ? f : 1); }
  }
  /* strain transformation: QM * strain(old axes) = strain(axes in the rows of R) */
  function strainTurn(R) {
    for (let i = 0; i < 6; i++) {
      const a = 3 * PA[i], b = 3 * PB[i], f = i > 2 ? 2 : 1, o = 6 * i, h = i > 2 ? 1 : 0.5;
      QM[o] = f * R[a] * R[b]; QM[o + 1] = f * R[a + 1] * R[b + 1]; QM[o + 2] = f * R[a + 2] * R[b + 2];
      QM[o + 3] = h * (R[a] * R[b + 1] + R[a + 1] * R[b]); QM[o + 4] = h * (R[a + 1] * R[b + 2] + R[a + 2] * R[b + 1]); QM[o + 5] = h * (R[a] * R[b + 2] + R[a + 2] * R[b]);
    }
  }
  function congruence(C, out) {                                    // out = QM' C QM (C symmetric)
    for (let i = 0; i < 6; i++) for (let j = 0; j < 6; j++) { let s = 0; for (let k = 0; k < 6; k++) { const c = C[6 * i + k]; if (c) s += c * QM[6 * k + j]; } QW[6 * i + j] = s; }
    for (let i = 0; i < 6; i++) for (let j = 0; j <= i; j++) { let s = 0; for (let k = 0; k < 6; k++) s += QM[6 * k + i] * QW[6 * k + j]; out[6 * i + j] = out[6 * j + i] = s; }
  }

  /* one point. A: displacement gradient (9, row = component), ft: factor on the deformation from volume averaging, eth: free thermal strain,
     s0/s1 + i: history in and out (s0 may be null). large: finite strain. want: tangent needed. Returns false when it can't be evaluated. */
  const IDN = [1, 0, 0, 0, 1, 0, 0, 0, 1], DLG = new F64(36);
  function point(c, mat, T, A, ft, eth, s0, s1, i, large) {
    const model = c.model;
    if (model === 'hyper') return rubber(c, A, ft, eth);
    const p = c.tdep ? MT.at(mat, T) : c.p, G2m = 2 * p.G, K = p.K; PEQ = 0;
    if (!large) {
      const a = A[0], b = A[4], d = A[8], t = ft - eth;             // ft is the shift of the mean strain here
      EL6[0] = a + t; EL6[1] = b + t; EL6[2] = d + t; EL6[3] = A[1] + A[3]; EL6[4] = A[5] + A[7]; EL6[5] = A[2] + A[6];
      if (model === 'plastic') {
        for (let k = 0; k < 6; k++) { EPL[k] = s0 ? s0[i + k] : 0; BTL[k] = s0 ? s0[i + 6 + k] : 0; }
        const p0 = s0 ? s0[i + 12] : 0, bm = s0 ? s0[i + 13] : 0, dp = j2(c, K, G2m, EL6, EPL, BTL, p0, bm);
        if (s1) save(c, s1, i, p0 + dp, bm); PEQ = p0 + dp; TAU.set(TL); CC.set(DL);
      } else if (model === 'ortho') { const D = MT.D(mat, T); linear6(D, EL6, TAU); CC.set(D); } else { elastic(K, G2m, EL6); TAU.set(TL); CC.set(DL); }
      EE.set(EL6); return true;
    }
    /* C - I from the displacement gradient, scaled by the volume averaging */
    const r2 = ft * ft, q = r2 - 1, a = A[0], b = A[1], d = A[2], e = A[3], f = A[4], g = A[5], h = A[6], k = A[7], l = A[8];
    eig3(r2 * (2 * a + a * a + e * e + h * h) + q, r2 * (2 * f + b * b + f * f + k * k) + q, r2 * (2 * l + d * d + g * g + l * l) + q, r2 * (b + e + a * b + e * f + h * k), r2 * (g + k + b * d + f * g + k * l), r2 * (d + h + a * d + e * g + h * l));
    for (let n = 0; n < 3; n++) { if (!(X3[n] > -0.9999)) return false; EL6[n] = 0.5 * Math.log1p(X3[n]) - eth; X3[n] += 1; LM[n] = sqrt(X3[n]); EL6[3 + n] = 0; }
    EE.set(EL6);
    let full = false;                                              // is the stress more than diagonal in these axes?
    if (model === 'plastic') {
      let any = false; if (s0) for (let n = 0; n < 12; n++) if (s0[i + n] !== 0) { any = true; break; }
      if (any) { turnTo(V3, s0, i, EPL, 2); turnTo(V3, s0, i + 6, BTL, 1); full = true; } else { EPL.fill(0); BTL.fill(0); }
      const p0 = s0 ? s0[i + 12] : 0, bm = s0 ? s0[i + 13] : 0, dp = j2(c, K, G2m, EL6, EPL, BTL, p0, bm); PEQ = p0 + dp;
      if (s1) { if (dp > 0) { turnBack(V3, EPL, s1, i, 2); if (c.kin) { turnBack(V3, BTL, s1, i + 6, 1); let n2 = 0; for (let n = 0; n < 6; n++) n2 += BTL[n] * BTL[n] * (n > 2 ? 2 : 1); s1[i + 13] = Math.max(bm, sqrt(1.5 * n2)); } else { for (let n = 6; n < 12; n++) s1[i + n] = 0; s1[i + 13] = 0; } } else for (let n = 0; n < 14; n++) s1[i + n] = s0 ? s0[i + n] : 0; s1[i + 12] = p0 + dp; }
    } else if (model === 'ortho') {
      turnBack(V3, EL6, QL, 0, 2); const D = MT.D(mat, T); linear6(D, QL, TAU); turnTo(V3, TAU, 0, TL, 1); full = true;
      for (let n = 0; n < 3; n++) for (let m = 0; m < 3; m++) NV[3 * n + m] = V3[3 * m + n]; strainTurn(NV); congruence(D, DL);
    } else elastic(K, G2m, EL6);
    /* carry to the current shape: exact first and second derivatives of the logarithm */
    for (let n = 0; n < 6; n++) { const u = PA[n], v = PB[n], z = u === v ? 0.5 / X3[u] : dd1(X3[u], X3[v]); GG[n] = 2 * z * LM[u] * LM[v]; }
    for (let n = 0; n < 6; n++) { QL[n] = GG[n] * TL[n]; for (let m = 0; m < 6; m++) DLG[6 * n + m] = GG[n] * DL[6 * n + m] * GG[m]; }
    for (let u = 0; u < 3; u++) for (let v = 0; v <= u; v++) {
      const t = TL[VI[3 * u + v]]; if (t === 0 || (u !== v && !full)) continue;
      for (let w = 0; w < 3; w++) {
        const m = (u === v ? 1 : 2) * 4 * t * dd2(X3[u], X3[w], X3[v]) * LM[u] * LM[v] * X3[w] * (u === w ? 1 : 0.5) * (v === w ? 1 : 0.5), x = VI[3 * u + w], y = VI[3 * w + v];
        DLG[6 * x + y] += m; DLG[6 * y + x] += m;
      }
    }
    /* current principal axes: n = F N / stretch (the averaging factor cancels) */
    for (let n = 0; n < 3; n++) { const x = V3[3 * n], y = V3[3 * n + 1], z = V3[3 * n + 2], s = ft / LM[n]; NV[3 * n] = s * (x + a * x + b * y + d * z); NV[3 * n + 1] = s * (y + e * x + f * y + g * z); NV[3 * n + 2] = s * (z + h * x + k * y + l * z); }
    turnBack(NV, QL, TAU, 0, 1); turnBack(NV, EE, EE, 0, 2); strainTurn(NV); congruence(DLG, CC);
    return true;
  }
  function save(c, s1, i, p, bm) {
    let n2 = 0; for (let k = 0; k < 6; k++) { s1[i + k] = EPL[k]; s1[i + 6 + k] = BTL[k]; n2 += BTL[k] * BTL[k] * (k > 2 ? 2 : 1); }
    s1[i + 12] = p; s1[i + 13] = c.kin ? Math.max(bm, sqrt(1.5 * n2)) : 0;
  }

  /* rubber in principal stretches of the left stretch tensor */
  const BE = new F64(3), XB = new F64(3), HB3 = new F64(9);
  function rubber(c, A, ft, eth) {
    const a = 1 + A[0], b = A[1], d = A[2], e = A[3], f = 1 + A[4], g = A[5], h = A[6], k = A[7], l = 1 + A[8]; PEQ = 0;
    const sc = ft * Math.exp(-eth), r2 = sc * sc, J = sc * sc * sc * (a * (f * l - g * k) - b * (e * l - g * h) + d * (e * k - f * h));
    if (!(J > 1e-6)) return false;
    eig3(r2 * (a * a + b * b + d * d), r2 * (e * e + f * f + g * g), r2 * (h * h + k * k + l * l), r2 * (a * e + b * f + d * g), r2 * (e * h + f * k + g * l), r2 * (a * h + b * k + d * l));
    const v = J ** (-2 / 3), x0 = (XB[0] = v * X3[0]), x1 = (XB[1] = v * X3[1]), x2 = (XB[2] = v * X3[2]); if (!(Math.min(x0, x1, x2) > 0)) return false;
    let g01, g12, g02;                                             // (stress difference)/(stretch² difference), exact also when equal
    if (c.ogden) {
      const p = c.a1 / 2, m = c.mu1, pd = (x, y) => { const u = Math.log(x / y); return abs(u) < 1e-9 ? p * y ** (p - 1) : (y ** (p - 1) * Math.expm1(p * u)) / Math.expm1(u); };
      for (let i = 0; i < 3; i++) { BE[i] = m * XB[i] ** p; for (let j = 0; j < 3; j++) HB3[3 * i + j] = i === j ? c.a1 * BE[i] : 0; }
      g01 = m * pd(x0, x1); g12 = m * pd(x1, x2); g02 = m * pd(x0, x2);
    } else {
      const C = c.C, I1 = x0 + x1 + x2, I2 = 1 / x0 + 1 / x1 + 1 / x2, p = I1 - 3, q = I2 - 3;
      const W1 = C[0] + 2 * C[2] * p + C[3] * q + 3 * c.C30 * p * p, W2 = C[1] + C[3] * p + 2 * C[4] * q, W11 = 2 * C[2] + 6 * c.C30 * p, W12 = C[3], W22 = 2 * C[4];
      for (let i = 0; i < 3; i++) {
        const x = XB[i]; BE[i] = 2 * x * (W1 + W2 * (I1 - x));
        for (let j = 0; j < 3; j++) { const y = XB[j], z = I1 - y; HB3[3 * i + j] = 4 * y * x * (W11 + W12 * z + (W12 + W22 * z) * (I1 - x) + (i === j ? 0 : W2)) + (i === j ? 2 * BE[i] : 0); }
      }
      g01 = 2 * (W1 + W2 * x2); g12 = 2 * (W1 + W2 * x0); g02 = 2 * (W1 + W2 * x1);
    }
    const m = (BE[0] + BE[1] + BE[2]) / 3, pr = c.Kb * J * (J - 1), kp = c.Kb * J * (2 * J - 1);
    let all = 0; const rs = [0, 0, 0]; for (let i = 0; i < 3; i++) { for (let j = 0; j < 3; j++) rs[i] += HB3[3 * i + j]; all += rs[i]; }
    DLG.fill(0); QL.fill(0);
    for (let i = 0; i < 3; i++) { QL[i] = BE[i] - m + pr; for (let j = 0; j < 3; j++) DLG[6 * i + j] = HB3[3 * i + j] - (rs[i] + rs[j]) / 3 + all / 9 + kp - (i === j ? 2 * QL[i] : 0); }
    DLG[21] = x0 * g01 - QL[0]; DLG[28] = x1 * g12 - QL[1]; DLG[35] = x0 * g02 - QL[0];
    for (let i = 0; i < 3; i++) { EE[i] = 0.5 * Math.log(X3[i]); EE[3 + i] = 0; }
    turnBack(V3, QL, TAU, 0, 1); turnBack(V3, EE, EE, 0, 2); strainTurn(V3); congruence(DLG, CC);
    return true;
  }

  /* =====================================================================
     Solids and 2D, small or large strain.
     Volume averaging: the volume ratio J at a point is replaced by its projection onto a low-order field (the same rows as in the
     linear stiffness), with the full derivative of that projection in force and tangent, so the tangent stays symmetric.
     Incompatible bending modes are extra "nodes" whose values are found inside the element by Newton steps from the last converged state.
     ===================================================================== */
  const GS = new F64(3 * MAXG * MAXN), TA = new F64(6 * MAXG), CA = new F64(36 * MAXG), EA = new F64(6 * MAXG), JP = new F64(MAXG), TH = new F64(MAXG), QH = new F64(MAXG), AG = new F64(9 * MAXG), PG = new F64(MAXG);
  const AD = new F64(9), YB = new F64(75), ZB = new F64(4 * 75), CP = new F64(16), VB = new F64(4), HOT = new F64(MAXG), TP = new F64(MAXG), ZERO = new F64(400), WASTE = new F64(400);
  /* share of the volume stiffness kept at the points when a tet10 is averaged, see STAB: factor on the unaveraged part of J */
  const KEEPP = 0.4;
  function volPlan(type, c, o, large) {
    const flat = isFlat(type) ? o.flat || 'pstress' : null;
    if (flat === 'pstress' || c.model === 'ortho') return 0;
    if (c.model === 'hyper') return type === 'hex8' || type === 'quad4' ? 1 : CFG[type].vol;   // rubber bricks: one volume value and no extra modes, the robust choice in strong compression
    return c.model === 'plastic' || type === 'hex8' || c.p.nu > NU_LOCK ? CFG[type].vol : 0;
  }
  const NS = {}, ALPHA = {};                                        // history sizes; where the internal modes sit
  for (const t in CFG) {
    if (ET[t].shell) { const ng = RULE[CFG[t].k].length; ALPHA[t] = ng * NLAY * PSH; NS[t] = ALPHA[t] + (t === 'shl4' ? 4 : 0); continue; }
    const fl = ET[t].dim === 2, ng = t === 'tri3' ? 3 : RULE[CFG[t].k].length; ALPHA[t] = ng * (fl ? PS2 : PS); NS[t] = ALPHA[t] + (fl ? 2 : 3) * CFG[t].im;
  }
  NS.beam2 = NBP * FIBN * 4;
  EL.ns = (type) => NS[type];
  EL.init = function (type, mat, s) { s.fill(0, 0, NS[type]); if (ET[type].dim === 2 && !ET[type].shell) for (let i = PS2 - 1; i < ALPHA[type]; i += PS2) s[i] = 1; return s; };

  const S = { n: 0, ng: 0, nd: 0, na: 0, vol: 0, keep: 0, large: false, ps: 0, flat: null, c: null, tb: null };
  /* reference gradients, temperatures, averaging basis */
  function nlSetup(type, xe, mat, o) {
    const c = MT.prep(mat), nd = isFlat(type) ? 2 : 3, tb = table(type, ruleK(type, o)), im = c.model === 'hyper' ? 0 : CFG[type].im, npe = tb.npe;
    const n = gradK(type, xe, tb, im, o); if (!n) badElement();
    S.c = c; S.nd = nd; S.tb = tb; S.ng = tb.n; S.n = n; S.na = nd * (n - npe); S.flat = nd === 2 ? o.flat || 'pstress' : null; S.ps = nd === 2 ? PS2 : PS;
    S.large = !!o.large || c.model === 'hyper'; S.vol = volPlan(type, c, o); S.keep = 0;
    if (S.vol) { volBasis(tb, S.vol, W); if (type === 'tet10') S.keep = Math.min(1, sqrt(((c.model === 'plastic' ? KEEPP : STAB(type)) * 2 * c.p.G) / (3 * c.p.K))); if (S.keep >= 1) S.vol = 0; }
    const hot = o.Te != null, Tref = o.Tref != null ? o.Tref : c.p.Tref;
    for (let g = 0; g < tb.n; g++) { const T = hot ? tAt(tb.N, g * npe, o.Te, npe) : o.T != null ? o.T : c.p.Tref; TP[g] = T; HOT[g] = hot ? expand(mat, T, Tref) : 0; }
  }
  /* strains, stresses and tangents at all points for the unknowns in UA. Fills TA, CA (after thickness condensation), GS, TH, JP. */
  function nlPoints(mat, s0, s1) {
    const { n, ng, nd, vol, large, c, ps, flat, keep } = S;
    for (let g = 0; g < ng; g++) {
      AD.fill(0);
      for (let a = 0; a < n; a++) {
        const p = 3 * (a * ng + g), x = G[p], y = G[p + 1], z = G[p + 2];
        if (nd === 3) { const u = UA[3 * a], v = UA[3 * a + 1], w = UA[3 * a + 2]; AD[0] += u * x; AD[1] += u * y; AD[2] += u * z; AD[3] += v * x; AD[4] += v * y; AD[5] += v * z; AD[6] += w * x; AD[7] += w * y; AD[8] += w * z; }
        else { const u = UA[2 * a], v = UA[2 * a + 1]; AD[0] += u * x; AD[1] += u * y; AD[3] += v * x; AD[4] += v * y; AD[8] += u * z; }
      }
      AG.set(AD, 9 * g);
      if (!large) { JP[g] = AD[0] + AD[4] + AD[8]; for (let a = 0, p = 3 * g; a < n; a++, p += 3 * ng) { GS[p] = G[p]; GS[p + 1] = G[p + 1]; GS[p + 2] = G[p + 2]; } continue; }
      const a = 1 + AD[0], b = AD[1], d = AD[2], e = AD[3], f = 1 + AD[4], h = AD[5], k = AD[6], l = AD[7], m = 1 + AD[8];
      const A = f * m - h * l, B = h * k - e * m, C = e * l - f * k, J = a * A + b * B + d * C; if (!(J > 1e-6)) return false;
      JP[g] = J; const v = 1 / J;
      /* spatial gradient = F^-T * reference gradient */
      const i0 = A * v, i1 = (d * l - b * m) * v, i2 = (b * h - d * f) * v, i3 = B * v, i4 = (a * m - d * k) * v, i5 = (d * e - a * h) * v, i6 = C * v, i7 = (b * k - a * l) * v, i8 = (a * f - b * e) * v;
      if (nd === 3) for (let q = 0, p = 3 * g; q < n; q++, p += 3 * ng) { const x = G[p], y = G[p + 1], z = G[p + 2]; GS[p] = i0 * x + i3 * y + i6 * z; GS[p + 1] = i1 * x + i4 * y + i7 * z; GS[p + 2] = i2 * x + i5 * y + i8 * z; }
      else for (let q = 0, p = 3 * g; q < n; q++, p += 3 * ng) { const x = G[p], y = G[p + 1]; GS[p] = i0 * x + i3 * y; GS[p + 1] = i1 * x + i4 * y; GS[p + 2] = G[p + 2] / m; }
    }
    if (vol) for (let k = 0; k < vol; k++) { let s = 0; for (let g = 0; g < ng; g++) s += W[g] * PH[k * ng + g] * JP[g]; VB[k] = s; }
    for (let g = 0; g < ng; g++) {
      let t = JP[g], ft = large ? 1 : 0;
      if (vol) { t = 0; for (let k = 0; k < vol; k++) t += PH[k * ng + g] * VB[k]; t = (1 - keep) * t + keep * JP[g]; if (large) { if (!(t > 1e-6)) return false; ft = Math.cbrt(t / JP[g]); } else ft = (t - JP[g]) / 3; }
      TH[g] = t; AD.set(AG.subarray(9 * g, 9 * g + 9));
      const i = g * ps;
      if (flat === 'pstress') { if (!thickness(c, mat, TP[g], ft, HOT[g], s0, s1, i, large)) return false; }
      else if (!point(c, mat, TP[g], AD, ft, HOT[g], s0, s1, i, large)) return false;
      PG[g] = PEQ; TA.set(TAU, 6 * g); CA.set(CC, 36 * g); EA.set(EE, 6 * g);
    }
    return true;
  }
  /* plane stress: find the thickness stretch that makes the out-of-plane stress vanish, then take it out of the tangent */
  function thickness(c, mat, T, ft, eth, s0, s1, i, large) {
    let z = s0 && s0[i + PS2 - 1] > 0 ? s0[i + PS2 - 1] : 1, d = 0;
    if (!large && !(c.model === 'plastic')) { const p = c.model === 'ortho' ? MT.D(mat, T) : null, q = c.tdep ? MT.at(mat, T) : c.p, x = AD[0] - eth, y = AD[4] - eth; z = 1 + eth + (p ? -(p[12] * x + p[13] * y) / p[14] : (-q.nu / (1 - q.nu)) * (x + y)); }
    let ok = false, scale = 0;
    for (let it = 0; it < 40; it++) {
      AD[8] = z - 1; if (!point(c, mat, T, AD, ft, eth, s0, s1, i, large)) return false;
      const k = CC[14] + (large ? 2 * TAU[2] : 0); scale = 1e-13 * (abs(TAU[0]) + abs(TAU[1]) + abs(TAU[3])) + 2e-15 * CC[14];   // the last part is rounding in stiff-volume rubber
      if (abs(TAU[2]) <= scale) { ok = true; break; }
      d = -TAU[2] / k; if (!(abs(d) < 0.3)) d = d > 0 ? 0.3 : -0.3;
      const y = large ? z * Math.exp(d) : z + d; if (y === z) { ok = true; break; }
      z = y;
      if (it > 25 && abs(TAU[2]) < 1e4 * scale) { ok = true; break; }
    }
    if (!ok) return false;
    if (s1) s1[i + PS2 - 1] = z;
    const k = 1 / CC[14]; for (let a = 0; a < 6; a++) QL[a] = CC[12 + a];
    for (let a = 0; a < 6; a++) for (let b = 0; b < 6; b++) CC[6 * a + b] -= QL[a] * QL[b] * k;
    for (let a = 0; a < 6; a++) CC[12 + a] = CC[6 * a + 2] = 0;
    TAU[2] = 0;
    return true;
  }
  /* internal force of all unknowns into FA */
  function nlForce() {
    const { n, ng, nd, vol, large, keep } = S; FA.fill(0, 0, nd * n);
    if (vol) {
      for (let k = 0; k < vol; k++) { let s = 0; for (let g = 0; g < ng; g++) s += (W[g] * PH[k * ng + g] * (TA[6 * g] + TA[6 * g + 1] + TA[6 * g + 2])) / (3 * (large ? TH[g] : 1)); VB[k] = s; }
      for (let g = 0; g < ng; g++) { let s = 0; for (let k = 0; k < vol; k++) s += PH[k * ng + g] * VB[k]; QH[g] = W[g] * ((1 - keep) * s + (keep * (TA[6 * g] + TA[6 * g + 1] + TA[6 * g + 2])) / (3 * (large ? TH[g] : 1))) * (large ? JP[g] : 1); }
    }
    for (let g = 0; g < ng; g++) {
      const w = W[g], i = 6 * g, p = vol ? QH[g] - (w * (TA[i] + TA[i + 1] + TA[i + 2])) / 3 : 0, a = w * TA[i] + p, b = w * TA[i + 1] + p, d = w * TA[i + 2] + p, e = w * TA[i + 3], f = w * TA[i + 4], h = w * TA[i + 5];
      if (nd === 3) for (let q = 0, r = 3 * g; q < n; q++, r += 3 * ng) { const x = GS[r], y = GS[r + 1], z = GS[r + 2]; FA[3 * q] += a * x + e * y + h * z; FA[3 * q + 1] += e * x + b * y + f * z; FA[3 * q + 2] += h * x + f * y + d * z; }
      else for (let q = 0, r = 3 * g; q < n; q++, r += 3 * ng) { const x = GS[r], y = GS[r + 1]; FA[2 * q] += a * x + e * y + d * GS[r + 2]; FA[2 * q + 1] += e * x + b * y; }
    }
  }
  const CH = new F64(36);
  /* tangent, lower triangle in K (row length m), for the unknowns of nodes n0..n-1 only (n0 = 0: all; n0 = nodes: the extra modes) */
  function nlTangent(K, m, n0) {
    const { n, ng, nd, vol, large, keep } = S, N = nd * n; for (let i = nd * n0; i < N; i++) K.fill(0, i * m + nd * n0, i * m + i + 1);
    if (vol) { ZB.fill(0); CP.fill(0); for (let k = 0; k < vol; k++) for (let a = 0; a < n; a++) { let x = 0, y = 0, z = 0; for (let g = 0, r = 3 * a * ng; g < ng; g++, r += 3) { const f = PH[k * ng + g] * W[g] * (large ? JP[g] : 1); x += f * GS[r]; y += f * GS[r + 1]; z += f * GS[r + 2]; } const d = 3 * MAXN * k + nd * a; if (nd === 3) { PV[d] = x; PV[d + 1] = y; PV[d + 2] = z; } else { PV[d] = x + z; PV[d + 1] = y; } } }
    for (let g = 0; g < ng; g++) {
      const w = W[g], c0 = 36 * g, t0 = 6 * g; let hh = 0;
      if (!vol) for (let i = 0; i < 36; i++) CH[i] = w * CA[c0 + i];
      else {
        const tr = TA[t0] + TA[t0 + 1] + TA[t0 + 2], p = large ? tr / 3 : 0, r = keep * (large ? JP[g] / TH[g] : 1), rho = 1 - r, th = large ? TH[g] : 1; let kap = 0;
        for (let i = 0; i < 6; i++) { YB[i] = CA[c0 + i] + CA[c0 + 6 + i] + CA[c0 + 12 + i] + (large ? 2 * TA[t0 + i] : 0); if (i < 3) kap += YB[i]; }
        const M = kap, q = large ? QH[g] : 0, f = (M * rho * rho) / 9 - p * r * r + q / w;   // M = I:c:I + 2 tr(tau)
        for (let i = 0; i < 6; i++) for (let j = 0; j < 6; j++) CH[6 * i + j] = w * (CA[c0 + 6 * i + j] - (rho / 3) * ((i < 3 ? YB[j] : 0) + (j < 3 ? YB[i] : 0)) + (i < 3 && j < 3 ? f : 0));
        hh = w * p - q;
        /* couplings with the averaged rows, gathered over the points */
        const s = 1 - keep, sh = (M * rho) / 9 + p * r, z0 = YB[0] / 3 - sh, z1 = YB[1] / 3 - sh, z2 = YB[2] / 3 - sh, z3 = YB[3] / 3, z4 = YB[4] / 3, z5 = YB[5] / 3;
        for (let k = 0; k < vol; k++) {
          const u = (w * s * PH[k * ng + g]) / th, o = 75 * k;
          if (nd === 3) for (let a = n0, e = 3 * (n0 * ng + g); a < n; a++, e += 3 * ng) { const x = GS[e], y = GS[e + 1], z = GS[e + 2]; ZB[o + 3 * a] += u * (z0 * x + z3 * y + z5 * z); ZB[o + 3 * a + 1] += u * (z3 * x + z1 * y + z4 * z); ZB[o + 3 * a + 2] += u * (z5 * x + z4 * y + z2 * z); }
          else for (let a = n0, e = 3 * (n0 * ng + g); a < n; a++, e += 3 * ng) { const x = GS[e], y = GS[e + 1], z = GS[e + 2]; ZB[o + 2 * a] += u * (z0 * x + z3 * y + z2 * z); ZB[o + 2 * a + 1] += u * (z3 * x + z1 * y); }
          for (let l = 0; l <= k; l++) CP[4 * k + l] += (u * s * PH[l * ng + g] * (M / 9 - p)) / th;
        }
      }
      const s0 = large ? w * TA[t0] : 0, s1 = large ? w * TA[t0 + 1] : 0, s2 = large ? w * TA[t0 + 2] : 0, s3 = large ? w * TA[t0 + 3] : 0, s4 = large ? w * TA[t0 + 4] : 0, s5 = large ? w * TA[t0 + 5] : 0, st = 3 * ng;
      if (nd === 3) {
        const c00 = CH[0], c01 = CH[1], c02 = CH[2], c03 = CH[3], c04 = CH[4], c05 = CH[5], c11 = CH[7], c12 = CH[8], c13 = CH[9], c14 = CH[10], c15 = CH[11], c22 = CH[14], c23 = CH[15], c24 = CH[16], c25 = CH[17], c33 = CH[21], c34 = CH[22], c35 = CH[23], c44 = CH[28], c45 = CH[29], c55 = CH[35];
        for (let a = n0, e = 3 * (n0 * ng + g); a < n; a++, e += st) {
          const x = GS[e], y = GS[e + 1], z = GS[e + 2];
          /* D times the columns of B_a: rows xx yy zz xy yz xz */
          const p0 = c00 * x + c03 * y + c05 * z, p1 = c01 * x + c13 * y + c15 * z, p2 = c02 * x + c23 * y + c25 * z, p3 = c03 * x + c33 * y + c35 * z, p4 = c04 * x + c34 * y + c45 * z, p5 = c05 * x + c35 * y + c55 * z;
          const q0 = c03 * x + c01 * y + c04 * z, q1 = c13 * x + c11 * y + c14 * z, q2 = c23 * x + c12 * y + c24 * z, q3 = c33 * x + c13 * y + c34 * z, q4 = c34 * x + c14 * y + c44 * z, q5 = c35 * x + c15 * y + c45 * z;
          const r0 = c05 * x + c04 * y + c02 * z, r1 = c15 * x + c14 * y + c12 * z, r2 = c25 * x + c24 * y + c22 * z, r3 = c35 * x + c34 * y + c23 * z, r4 = c45 * x + c44 * y + c24 * z, r5 = c55 * x + c45 * y + c25 * z;
          const t0 = s0 * x + s3 * y + s5 * z, t1 = s3 * x + s1 * y + s4 * z, t2 = s5 * x + s4 * y + s2 * z, hx = hh * x, hy = hh * y, hz = hh * z;
          let i = 3 * a * m + 3 * n0;
          for (let b = n0, f = 3 * (n0 * ng + g); b <= a; b++, f += st, i += 3) {
            const u = GS[f], v = GS[f + 1], s = GS[f + 2], t = t0 * u + t1 * v + t2 * s;
            K[i] += p0 * u + p3 * v + p5 * s + t + hx * u; K[i + 1] += p3 * u + p1 * v + p4 * s + hy * u; K[i + 2] += p5 * u + p4 * v + p2 * s + hz * u;
            const j = i + m, k = j + m;
            K[j] += q0 * u + q3 * v + q5 * s + hx * v; K[j + 1] += q3 * u + q1 * v + q4 * s + t + hy * v; K[j + 2] += q5 * u + q4 * v + q2 * s + hz * v;
            K[k] += r0 * u + r3 * v + r5 * s + hx * s; K[k + 1] += r3 * u + r1 * v + r4 * s + hy * s; K[k + 2] += r5 * u + r4 * v + r2 * s + t + hz * s;
          }
        }
      } else {
        const c00 = CH[0], c01 = CH[1], c02 = CH[2], c03 = CH[3], c11 = CH[7], c12 = CH[8], c13 = CH[9], c22 = CH[14], c23 = CH[15], c33 = CH[21];
        for (let a = n0, e = 3 * (n0 * ng + g); a < n; a++, e += st) {
          const x = GS[e], y = GS[e + 1], z = GS[e + 2];
          const p0 = c00 * x + c03 * y + c02 * z, p1 = c01 * x + c13 * y + c12 * z, p2 = c02 * x + c23 * y + c22 * z, p3 = c03 * x + c33 * y + c23 * z;
          const q0 = c03 * x + c01 * y, q1 = c13 * x + c11 * y, q2 = c23 * x + c12 * y, q3 = c33 * x + c13 * y;
          const t0 = s0 * x + s3 * y, t1 = s3 * x + s1 * y, t2 = s2 * z, hx = hh * x, hy = hh * y;
          for (let b = n0, f = 3 * (n0 * ng + g); b <= a; b++, f += st) {
            const u = GS[f], v = GS[f + 1], s = GS[f + 2], t = t0 * u + t1 * v, i = 2 * a * m + 2 * b;
            K[i] += p0 * u + p3 * v + p2 * s + t + (t2 + hh * z) * s + hx * u; K[i + 1] += p3 * u + p1 * v + hy * u;
            K[i + m] += q0 * u + q3 * v + q2 * s + hx * v; K[i + m + 1] += q3 * u + q1 * v + t + hy * v;
          }
        }
      }
    }
    if (vol) for (let k = 0; k < vol; k++) {
      const o = 3 * MAXN * k, z = 75 * k;
      for (let i = nd * n0; i < N; i++) {
        let e = 0; for (let l = 0; l < vol; l++) e += (l <= k ? CP[4 * k + l] : CP[4 * l + k]) * PV[3 * MAXN * l + i];
        const u = PV[o + i], v = ZB[z + i] + e, r = i * m; for (let j = nd * n0; j <= i; j++) K[r + j] += u * ZB[z + j] + v * PV[o + j];
      }
    }
  }
  const MF = new F64(9), DIR = new F64(9), A0 = new F64(9);
  function meanF() {                                               // mean deformation gradient of the nodal motion
    const { n, na, nd, ng, large } = S; MF.fill(0); MF[0] = MF[4] = MF[8] = 1; if (!large) return;
    let V = 0; for (let g = 0; g < ng; g++) V += W[g];
    for (let a = 0; a < n - na / nd; a++) for (let j = 0; j < nd; j++) { let m = 0; for (let g = 0, r = 3 * a * ng + j; g < ng; g++, r += 3) m += W[g] * G[r]; m /= V; for (let i = 0; i < nd; i++) MF[3 * i + j] += m * UA[nd * a + i]; }
  }
  function keepModes(s1, at, N0) {
    const { na, nd } = S, [a, b, c, d, e, f, g, h, i] = MF, A = e * i - f * h, B = f * g - d * i, C = d * h - e * g, v = 1 / (a * A + b * B + c * C);
    const I = [A * v, (c * h - b * i) * v, (b * f - c * e) * v, B * v, (a * i - c * g) * v, (c * d - a * f) * v, C * v, (b * g - a * h) * v, (a * e - b * d) * v];
    for (let q = 0; q < na; q += nd) for (let k = 0; k < nd; k++) { let t = 0; for (let l = 0; l < nd; l++) t += I[3 * k + l] * UA[N0 + q + l]; s1[at + q + k] = t; }
  }
  /* finds the internal unknowns UA[N0..N0+na) of an element. force() fills FA, tangent() their part of KK, scale() is the size of the stresses */
  function settle(N0, na, N, len, force, tangent, scale) {
    /* Newton with a line search: yielding makes the residual kink, and full steps can then bounce between two states for ever */
    let step = 0, lo = 0, hi = 0, g0 = 0, glo = 0, ghi = 0;
    for (let it = 0, tries = 0; it < 30;) {
      const fine = force(); if (!fine && !it) return false;
            if (it && tries < 12) {                                      // was the last step too long?
        let g = 0; if (fine) for (let i = 0; i < na; i++) g += FA[N0 + i] * DIR[i];
        if (!fine || g > 0.5 * -g0) {
          tries++; hi = step; ghi = g; let q = fine && ghi > glo ? lo + ((hi - lo) * -glo) / (ghi - glo) : (lo + hi) / 2; q = Math.max(lo + 0.1 * (hi - lo), Math.min(hi - 0.1 * (hi - lo), q));
          step = q; for (let i = 0; i < na; i++) UA[N0 + i] = A0[i] + step * DIR[i]; continue;
        }
        if (g < 0.8 * g0 && hi) { tries++; lo = step; glo = g; step = (lo + hi) / 2; for (let i = 0; i < na; i++) UA[N0 + i] = A0[i] + step * DIR[i]; continue; }
      } else if (!fine) return false;
      let r = 0; for (let i = N0; i < N; i++) r = Math.max(r, abs(FA[i]));
      const sc = scale();
      tangent();
      if (r <= 1e-11 * (sc / len) || r <= 1e-15 * len * KK[N0 * N + N0]) return true;
      /* solve the small system in place */
      for (let i = 0; i < na; i++) DIR[i] = -FA[N0 + i];
      for (let p = N0; p < N; p++) { const d = KK[p * N + p]; if (!(abs(d) > 0)) return false; for (let i = p + 1; i < N; i++) { const l = KK[i * N + p] / d; DIR[i - N0] -= l * DIR[p - N0]; for (let j = p + 1; j <= i; j++) KK[i * N + j] -= l * KK[j * N + p]; } }
      for (let p = N - 1; p >= N0; p--) { let s = DIR[p - N0]; for (let i = p + 1; i < N; i++) s -= KK[i * N + p] * DIR[i - N0]; DIR[p - N0] = s / KK[p * N + p]; }
      let big = 0, moved = false; for (let i = 0; i < na; i++) big = Math.max(big, abs(DIR[i])); step = big > 0.2 * len ? (0.2 * len) / big : 1; g0 = 0;
      for (let i = 0; i < na; i++) { const u = UA[N0 + i]; A0[i] = u; g0 += FA[N0 + i] * DIR[i]; UA[N0 + i] = u + step * DIR[i]; if (UA[N0 + i] !== u) moved = true; }
      it++; tries = 0; lo = hi = 0; glo = g0;
      if (!moved || (it > 12 && r <= 1e-9 * (sc / len))) return force();
    }
    return false;
  }
  /* full solve of an element: finds the internal modes, leaves point data in place. Returns false when the step is too big. */
  function nlSolve(type, xe, ue, s0, s1, mat, o) {
    nlSetup(type, xe, mat, o);
    const { nd, n, na } = S, N = nd * n, N0 = N - na, at = ALPHA[type];
    for (let i = 0; i < N0; i++) UA[i] = ue[i];
    if (!na) { if (!nlPoints(mat, s0, s1)) return false; nlForce(); return true; }
    /* modes are stored relative to the mean deformation, so they start right after any rotation */
    meanF(); for (let i = 0; i < na; i += nd) for (let k = 0; k < nd; k++) { let v = 0; if (s0) for (let l = 0; l < nd; l++) v += MF[3 * k + l] * s0[at + i + l]; UA[N0 + i + k] = v; }
    let V = 0; for (let g = 0; g < S.ng; g++) V += W[g]; const len = Math.cbrt(V / (nd === 2 ? S.flat === 'axi' ? 1 : o.th || 1 : 1));
    const k = N0 / nd;
    if (!settle(N0, na, N, len, () => { if (!nlPoints(mat, s0, s1)) return false; nlForce(); return true; }, () => nlTangent(KK, N, k),
      () => { let sc = 0; for (let g = 0; g < S.ng; g++) { let t = 0; for (let i = 0; i < 6; i++) t = Math.max(t, abs(TA[6 * g + i])); sc += W[g] * t; } return sc; })) return false;
    if (s1) keepModes(s1, at, N0); return true;
  }
  function solidNL(type, xe, ue, s0, s1, mat, o, fe, Ke) {
    if (!nlSolve(type, xe, ue, s0, s1, mat, o)) return false;
    const { nd, n, na } = S, N = nd * n, N0 = N - na;
    if (Ke) {
      nlTangent(KK, N, 0); if (na) condense(KK, N, N, na, null);
      for (let i = 0; i < N0; i++) for (let j = 0; j <= i; j++) Ke[i * N0 + j] = Ke[j * N0 + i] = KK[i * N + j];
    }
    for (let i = 0; i < N0; i++) { if (!(abs(FA[i]) < 1e300)) return false; fe[i] = FA[i]; }
    return true;
  }
  /* stress at nodes from stored history: extrapolated while elastic; once an element has yielded each node takes the value of its nearest
     point, so that no node shows more than the material can carry */
  const NEAR = new Map();
  function nearest(type, rule) {
    const key = type + rule; let m = NEAR.get(key); if (m) return m;
    const P = NODES[type], R = RULE[rule], nc = ET[type].nc; m = [];
    for (let a = 0; a < P.length; a++) { const src = a < nc ? [a] : ET[type].edges[a - nc]; m.push(src.map((q) => { let b = 0, d = 1e9; R.forEach((r, g) => { const e = (r[0] - P[q][0]) ** 2 + (r[1] - P[q][1]) ** 2 + (r[2] - P[q][2]) ** 2; if (e < d - 1e-12) { d = e; b = g; } }); return b; })); }
    NEAR.set(key, m); return m;
  }
  function spread(type, rule, v, out, m, copy) { if (!copy) return toNodes(type, rule, v, out, m); nearest(type, rule).forEach((g, a) => { for (let i = 0; i < m; i++) out[m * a + i] = g.length === 1 ? v[m * g[0] + i] : (v[m * g[0] + i] + v[m * g[1] + i]) / 2; }); }
  function solidStressNL(type, xe, ue, s, mat, o, sig, eps, epeq) {
    if (!nlSolve(type, xe, ue, s, WASTE, mat, o)) return false;
    const { ng, vol, large } = S, rule = ruleK(type, o); let p = 0, flow = false;
    for (let g = 0; g < ng; g++) if (PG[g] > 0) flow = true;
    if (vol && type === 'tet10') { let v = 0; for (let g = 0; g < ng; g++) { p += (W[g] * (TA[6 * g] + TA[6 * g + 1] + TA[6 * g + 2])) / 3; v += W[g]; } p /= v; }   // its pressure is one value per element
    for (let g = 0; g < ng; g++) {
      const i = 6 * g, v = large ? 1 / TH[g] : 1, d = vol && type === 'tet10' ? p - (TA[i] + TA[i + 1] + TA[i + 2]) / 3 : 0;
      for (let k = 0; k < 6; k++) SG[i + k] = (TA[i + k] + (k < 3 ? d : 0)) * v;
    }
    spread(type, rule, SG, sig, 6, flow); if (eps) spread(type, rule, EA, eps, 6, flow); if (epeq) spread(type, rule, PG, epeq, 1, true);
    return true;
  }
  /* =====================================================================
     Beams and shells with large rotations (corotational). The element's axes follow the element; what is left after taking that rotation
     out is a small local displacement d, and the local element gives forces f(d) and tangent K(d). Forces and tangent below are the exact
     first and second derivatives of f.d with respect to node positions and total rotation vectors, so the tangent is symmetric.
     Axes: built from two vectors c and d. Shells: the two mid-side directions. Beams: c = the chord, d = mean of the turned y axes of both ends.
     ===================================================================== */
  const cM = new F64(9), cQ = new F64(36), cP = new F64(12), cR = new F64(9), cq = new F64(12), cT = new F64(36), cL = new F64(24), cF = new F64(24), cK = new F64(576), cS = new F64(24), cH = new F64(576), cd = new F64(24), cf = new F64(24), cC = new F64(12);
  /* coefficients of T(psi) = I + a psi× + b psi×psi× and their derivatives divided by the angle; c is the one of the inverse map */
  const RO = [0, 0, 0, 0, 0, 0];
  function rotCoef(t2) {
    if (t2 < 1e-3) { RO[0] = 0.5 - t2 / 24 + (t2 * t2) / 720; RO[1] = 1 / 6 - t2 / 120 + (t2 * t2) / 5040; RO[2] = -1 / 12 + t2 / 180 - (t2 * t2) / 6720; RO[3] = -1 / 60 + t2 / 1260 - (t2 * t2) / 60480; RO[4] = 1 / 12 + t2 / 720 + (t2 * t2) / 30240; RO[5] = 1 / 360 + t2 / 7560 + (t2 * t2) / 201600; return; }
    const t = sqrt(t2), s = Math.sin(t), k = Math.cos(t), h = t / 2, ct = Math.cos(h) / Math.sin(h), si2 = Math.sin(h) ** 2;
    RO[0] = (1 - k) / t2; RO[1] = (t - s) / (t2 * t); RO[2] = (s / t - 2 * RO[0]) / t2; RO[3] = (RO[0] - 3 * RO[1]) / t2;
    RO[4] = (1 - h * ct) / t2; RO[5] = ((-0.5 * (ct - h / si2)) / t - 2 * RO[4]) / t2;
  }
  function expRot(x, y, z, Q, o) {                                 // rotation matrix, rows are components
    const t2 = x * x + y * y + z * z, t = sqrt(t2), a = t < 1e-4 ? 1 - t2 / 6 : Math.sin(t) / t; rotCoef(t2); const b = RO[0];
    Q[o] = 1 - b * (y * y + z * z); Q[o + 1] = b * x * y - a * z; Q[o + 2] = b * x * z + a * y; Q[o + 3] = b * x * y + a * z; Q[o + 4] = 1 - b * (x * x + z * z); Q[o + 5] = b * y * z - a * x; Q[o + 6] = b * x * z - a * y; Q[o + 7] = b * y * z + a * x; Q[o + 8] = 1 - b * (x * x + y * y);
  }
  function logRot(M, out, o) {                                     // through the quaternion, safe up to half a turn
    const t = M[0] + M[4] + M[8]; let w, x, y, z;
    if (t > 0) { w = sqrt(1 + t) / 2; const f = 0.25 / w; x = (M[7] - M[5]) * f; y = (M[2] - M[6]) * f; z = (M[3] - M[1]) * f; }
    else if (M[0] >= M[4] && M[0] >= M[8]) { x = sqrt(1 + M[0] - M[4] - M[8]) / 2; const f = 0.25 / x; w = (M[7] - M[5]) * f; y = (M[1] + M[3]) * f; z = (M[2] + M[6]) * f; }
    else if (M[4] >= M[8]) { y = sqrt(1 + M[4] - M[0] - M[8]) / 2; const f = 0.25 / y; w = (M[2] - M[6]) * f; x = (M[1] + M[3]) * f; z = (M[5] + M[7]) * f; }
    else { z = sqrt(1 + M[8] - M[0] - M[4]) / 2; const f = 0.25 / z; w = (M[3] - M[1]) * f; x = (M[2] + M[6]) * f; y = (M[5] + M[7]) * f; }
    if (w < 0) { w = -w; x = -x; y = -y; z = -z; }
    const v = Math.hypot(x, y, z), k = v < 1e-8 ? 2 : (2 * Math.atan2(v, w)) / v; out[o] = k * x; out[o + 1] = k * y; out[o + 2] = k * z;
  }
  const cr = (A, i, B, j, O, k, f) => { const a = A[i], b = A[i + 1], c = A[i + 2], x = B[j], y = B[j + 1], z = B[j + 2]; O[k] += f * (b * z - c * y); O[k + 1] += f * (c * x - a * z); O[k + 2] += f * (a * y - b * x); };
  const COEF = { b: [[-1, 1], [0, 0]], 3: [[-1, 1, 0], [-1, 0, 1]], 4: [[-0.5, 0.5, 0.5, -0.5], [-0.5, -0.5, 0.5, 0.5]] };
  const wv = new F64(3), mv = new F64(3), dv = new F64(3), zv = new F64(3), gc = new F64(3), gd = new F64(3), hc = new F64(3), hd = new F64(3), dc = new F64(3), dd = new F64(3), tv = new F64(3), dM = new F64(3), MO = new F64(3), dq = new F64(12), dfx = new F64(12), dms = new F64(12);
  /* m + s/2 th×m + c th×(th×m): transpose of the inverse map for s = 1 */
  function invMap(th, i, m, j, out, k, s) { rotCoef(th[i] ** 2 + th[i + 1] ** 2 + th[i + 2] ** 2); const c = RO[4]; tv.fill(0); cr(th, i, m, j, tv, 0, 1); zv[0] = tv[0]; zv[1] = tv[1]; zv[2] = tv[2]; for (let q = 0; q < 3; q++) out[k + q] = m[j + q] + 0.5 * s * zv[q]; cr(th, i, zv, 0, out, k, c); }

  /* n nodes; x, r: displaced positions and rotation vectors; X0: starting local positions about the centre; R0: starting axes; arm: nodes to middle surface.
     local(d, f, K|null) -> bool fills f (6n) and the full K (6n x 6n). The turned axes are left in cR, the local displacement in cL. */
  function corot(n, beam, x, r, X0, R0, arm, local, fe, Ke) {
    const co = COEF[beam ? 'b' : n], ga = co[0], de = co[1], N = 6 * n, ax = beam ? 3 : 6;
    dc.fill(0); dd.fill(0); mv.fill(0);
    for (let a = 0; a < n; a++) {
      expRot(r[3 * a], r[3 * a + 1], r[3 * a + 2], cQ, 9 * a);
      for (let i = 0; i < 3; i++) { const q = cQ[9 * a + 3 * i] * R0[ax] + cQ[9 * a + 3 * i + 1] * R0[ax + 1] + cQ[9 * a + 3 * i + 2] * R0[ax + 2], p = x[3 * a + i] + arm * q; cq[3 * a + i] = q; cC[3 * a + i] = p; mv[i] += p / n; dc[i] += ga[a] * p; dd[i] += beam ? q / 2 : de[a] * p; }
    }
    const h0 = Math.hypot(dc[1] * dd[2] - dc[2] * dd[1], dc[2] * dd[0] - dc[0] * dd[2], dc[0] * dd[1] - dc[1] * dd[0]); if (!(h0 > 1e-9 * Math.hypot(dc[0], dc[1], dc[2]) * Math.hypot(dd[0], dd[1], dd[2]))) return false;
    frame(cR, dc[0], dc[1], dc[2], dd[0], dd[1], dd[2]); const R = cR;
    const rot = (v, i, out, k) => { const a = v[i], b = v[i + 1], c = v[i + 2]; for (let q = 0; q < 3; q++) out[k + q] = R[3 * q] * a + R[3 * q + 1] * b + R[3 * q + 2] * c; };
    rot(dc, 0, dc, 0); rot(dd, 0, dd, 0); const l = dc[0], d1 = dd[0], d2 = dd[1];
    for (let a = 0; a < n; a++) {
      for (let i = 0; i < 3; i++) wv[i] = cC[3 * a + i] - mv[i]; rot(wv, 0, cP, 3 * a); rot(cq, 3 * a, cq, 3 * a);
      /* relative rotation R Q R0' */
      for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) { let s = 0; for (let k = 0; k < 3; k++) { let t = 0; for (let m = 0; m < 3; m++) t += R[3 * i + m] * cQ[9 * a + 3 * m + k]; s += t * R0[3 * j + k]; } cM[3 * i + j] = s; }
      logRot(cM, cL, 6 * a + 3); for (let i = 0; i < 3; i++) cL[6 * a + i] = cP[3 * a + i] - X0[3 * a + i];
    }
    if (!local(cL, cF, Ke ? cK : null)) return false;
    /* moments on spins, total moment about the centre, and what the turning axes add */
    MO.fill(0); for (let a = 0; a < n; a++) { invMap(cL, 6 * a + 3, cF, 6 * a + 3, cS, 6 * a + 3, 1); for (let i = 0; i < 3; i++) { MO[i] += cS[6 * a + 3 + i]; cS[6 * a + i] = cF[6 * a + i]; } cr(cP, 3 * a, cF, 6 * a, MO, 0, 1); }
    const s1 = d1 / (l * d2); gc[0] = 0; gc[1] = MO[2] / l; gc[2] = -MO[0] * s1 - MO[1] / l; gd[0] = gd[1] = 0; gd[2] = MO[0] / d2;
    for (let a = 0; a < n; a++) {
      for (let i = 0; i < 3; i++) cS[6 * a + i] -= ga[a] * gc[i] + de[a] * gd[i];
      if (beam) cr(cq, 3 * a, gd, 0, cS, 6 * a + 3, -0.5); else if (arm) cr(cq, 3 * a, cS, 6 * a, cS, 6 * a + 3, arm);
    }
    /* T(psi) of each node and the forces in global axes */
    const back = (v, i, out, k) => { const a = v[i], b = v[i + 1], c = v[i + 2]; for (let q = 0; q < 3; q++) out[k + q] = R[q] * a + R[3 + q] * b + R[6 + q] * c; };
    for (let a = 0; a < n; a++) {
      const p = r[3 * a], q = r[3 * a + 1], s = r[3 * a + 2]; rotCoef(p * p + q * q + s * s); const A = RO[0], B = RO[1], o = 9 * a;
      cT[o] = 1 - B * (q * q + s * s); cT[o + 1] = B * p * q - A * s; cT[o + 2] = B * p * s + A * q; cT[o + 3] = B * p * q + A * s; cT[o + 4] = 1 - B * (p * p + s * s); cT[o + 5] = B * q * s - A * p; cT[o + 6] = B * p * s - A * q; cT[o + 7] = B * q * s + A * p; cT[o + 8] = 1 - B * (p * p + q * q);
      back(cS, 6 * a, fe, 6 * a); back(cS, 6 * a + 3, wv, 0); for (let i = 0; i < 3; i++) fe[6 * a + 3 + i] = cT[o + i] * wv[0] + cT[o + 3 + i] * wv[1] + cT[o + 6 + i] * wv[2];
    }
    if (!Ke) return true;
    /* one column per unit motion (translation or spin of one node, element axes) */
    for (let j = 0; j < N; j++) {
      const b = (j / 6) | 0, k = j % 6, sp = k > 2; wv.fill(0); dv.fill(0);   // wv: spin, dv: middle-surface motion of node b
      if (sp) { wv[k - 3] = 1; if (arm) cr(wv, 0, cq, 3 * b, dv, 0, arm); } else dv[k] = 1;
      const cx = ga[b] * dv[0], cy = ga[b] * dv[1], cz = ga[b] * dv[2]; let ex = de[b] * dv[0], ey = de[b] * dv[1], ez = de[b] * dv[2];
      if (beam && sp) { tv.fill(0); cr(wv, 0, cq, 3 * b, tv, 0, 0.5); ex = tv[0]; ey = tv[1]; ez = tv[2]; }
      const w0 = (ez - (d1 / l) * cz) / d2, w1 = -cz / l, w2 = cy / l; dM[0] = w0; dM[1] = w1; dM[2] = w2;   // spin of the axes
      const dl = cx, dd1 = ex + w2 * d2, dd2 = ey - w2 * d1;
      for (let a = 0; a < n; a++) {
        const o = 6 * a; for (let i = 0; i < 3; i++) cd[o + i] = a === b ? dv[i] : 0; cr(dM, 0, cP, 3 * a, cd, o, -1);
        for (let i = 0; i < 3; i++) zv[i] = (a === b ? wv[i] : 0) - dM[i]; mv[0] = zv[0]; mv[1] = zv[1]; mv[2] = zv[2];
        dq[3 * a] = dq[3 * a + 1] = dq[3 * a + 2] = 0; cr(mv, 0, cq, 3 * a, dq, 3 * a, 1); invMap(cL, o + 3, mv, 0, cd, o + 3, -1);
      }
      for (let i = 0; i < N; i++) { let s = 0; for (let m = 0; m < N; m++) s += cK[N * i + m] * cd[m]; cf[i] = s; }
      hd.fill(0);                                                  // change of the total moment
      for (let a = 0; a < n; a++) {
        const o = 6 * a + 3; invMap(cL, o, cf, o, dms, 3 * a, 1);
        /* change of the inverse map itself, with m = local moment, e = change of the local rotation */
        rotCoef(cL[o] ** 2 + cL[o + 1] ** 2 + cL[o + 2] ** 2); const c = RO[4], cp = RO[5] * (cL[o] * cd[o] + cL[o + 1] * cd[o + 1] + cL[o + 2] * cd[o + 2]);
        cr(cd, o, cF, o, dms, 3 * a, 0.5); zv.fill(0); cr(cL, o, cF, o, zv, 0, 1); cr(cL, o, zv, 0, dms, 3 * a, cp); cr(cd, o, zv, 0, dms, 3 * a, c); tv.fill(0); cr(cd, o, cF, o, tv, 0, 1); cr(cL, o, tv, 0, dms, 3 * a, c);
        for (let i = 0; i < 3; i++) hd[i] += dms[3 * a + i]; cr(cd, 6 * a, cF, 6 * a, hd, 0, 1); cr(cP, 3 * a, cf, 6 * a, hd, 0, 1);
      }
      const m0 = hd[0], m1 = hd[1], m2 = hd[2], ds1 = dd1 / (l * d2) - s1 * (dl / l + dd2 / d2);
      hc[0] = 0; hc[1] = m2 / l - (MO[2] * dl) / (l * l); hc[2] = -m0 * s1 - MO[0] * ds1 - m1 / l + (MO[1] * dl) / (l * l); hd[0] = hd[1] = 0; hd[2] = m0 / d2 - (MO[0] * dd2) / (d2 * d2);
      for (let a = 0; a < n; a++) {
        for (let i = 0; i < 3; i++) dfx[3 * a + i] = cf[6 * a + i] - ga[a] * hc[i] - de[a] * hd[i];
        if (beam) { cr(dq, 3 * a, gd, 0, dms, 3 * a, -0.5); cr(cq, 3 * a, hd, 0, dms, 3 * a, -0.5); } else if (arm) { cr(dq, 3 * a, cS, 6 * a, dms, 3 * a, arm); cr(cq, 3 * a, dfx, 3 * a, dms, 3 * a, arm); }
        cr(dM, 0, cS, 6 * a, dfx, 3 * a, 1); cr(dM, 0, cS, 6 * a + 3, dms, 3 * a, 1);
        for (let i = 0; i < 3; i++) { cH[(6 * a + i) * N + j] = dfx[3 * a + i]; cH[(6 * a + 3 + i) * N + j] = dms[3 * a + i]; }
      }
    }
    /* to global axes and rotation-vector unknowns */
    const L = cM, U = zv;
    for (let a = 0; a < N; a += 3) for (let b = 0; b < N; b += 3) {
      for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) { let s = 0; for (let k = 0; k < 3; k++) { let t = 0; for (let m = 0; m < 3; m++) t += cH[(a + k) * N + b + m] * R[3 * m + j]; s += R[3 * k + i] * t; } L[3 * i + j] = s; }
      if (b % 6) { const T = 9 * ((b / 6) | 0); for (let i = 0; i < 3; i++) { for (let j = 0; j < 3; j++) U[j] = L[3 * i] * cT[T + j] + L[3 * i + 1] * cT[T + 3 + j] + L[3 * i + 2] * cT[T + 6 + j]; L[3 * i] = U[0]; L[3 * i + 1] = U[1]; L[3 * i + 2] = U[2]; } }
      if (a % 6) { const T = 9 * ((a / 6) | 0); for (let j = 0; j < 3; j++) { for (let i = 0; i < 3; i++) U[i] = cT[T + i] * L[j] + cT[T + 3 + i] * L[3 + j] + cT[T + 6 + i] * L[6 + j]; L[j] = U[0]; L[3 + j] = U[1]; L[6 + j] = U[2]; } }
      for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) Ke[(a + i) * N + b + j] = L[3 * i + j];
    }
    /* change of T'(psi) m with psi at fixed moment m */
    for (let a = 0; a < n; a++) {
      back(cS, 6 * a + 3, mv, 0); const o = 3 * a, p = r[o], q = r[o + 1], s = r[o + 2]; rotCoef(p * p + q * q + s * s); const A = RO[0], B = RO[1], Ap = RO[2], Bp = RO[3];
      dv.fill(0); cr(r, o, mv, 0, dv, 0, 1); gc.fill(0); cr(r, o, dv, 0, gc, 0, 1);
      for (let j = 0; j < 3; j++) { wv.fill(0); wv[j] = 1; hc.fill(0); cr(wv, 0, mv, 0, hc, 0, 1); hd.fill(0); cr(wv, 0, dv, 0, hd, 0, B); cr(r, o, hc, 0, hd, 0, B); for (let i = 0; i < 3; i++) Ke[(6 * a + 3 + i) * N + 6 * a + 3 + j] += hd[i] - A * hc[i] + r[o + j] * (Bp * gc[i] - Ap * dv[i]); }
    }
    for (let i = 0; i < N; i++) for (let j = 0; j < i; j++) Ke[i * N + j] = Ke[j * N + i] = (Ke[i * N + j] + Ke[j * N + i]) / 2;
    return true;
  }

  /* ---------- beam in its own axes ---------- */
  const BB = new F64(36), BG = new F64(144), bX = new F64(6), bx = new F64(6), br = new F64(6), HK = new F64(4), FB = { on: false, hi: [0, 0], lo: [0, 0], pe: [0, 0] }, UB = new F64(12);
  /* ∫ w'w' (and the torsion part of it): how a pull stiffens the element between its ends */
  function beamBow(B) {
    BG.fill(0); const { L } = B, ip = (B.Iy + B.Iz) / (B.A * L); BG[39] = BG[117] = ip; BG[45] = BG[111] = -ip;
    for (const [q, w] of G4) for (const [D, S4, p] of [[DV, SV, B.py], [DW, SW4, B.pz]]) { hermite(q, p, L); for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) BG[12 * D[i] + D[j]] += w * L * S4[i] * S4[j] * HD[i] * HD[j]; }
  }
  const uni = [0, 0];                                              // stress, tangent of one fibre
  function fibre(c, E, e, s0, s1, i) {
    let ep = s0 ? s0[i] : 0, b = s0 ? s0[i + 1] : 0, p = s0 ? s0[i + 2] : 0, m = s0 ? s0[i + 3] : 0, s = E * (e - ep), Et = E; const x = s - b, g = x < 0 ? -1 : 1, q = abs(x);
    if (q > (c.kin ? c.ps[0] : curveAt(c, p)) * (1 + 1e-10)) { if (c.kin) kinStart(c, b * g, m); const dp = plasticStep(c, q, E, p, c.kin); s -= E * dp * g; ep += dp * g; p += dp; Et = (E * HEFF) / (E + HEFF); if (c.kin) { b += DBK * g; m = Math.max(m, abs(b)); } }
    if (s1) { s1[i] = ep; s1[i + 1] = b; s1[i + 2] = p; s1[i + 3] = m; }
    uni[0] = s; uni[1] = Et; return p;
  }
  function beamLocal(c, B, o, eth, s0, s1, large, d, f, K) {       // d, f 12, K 12x12 or null
    const { L, E, A } = B; if (large) beamBow(B);
    BB.fill(0); BB[0] = -1 / L; BB[6] = 1 / L; let e0 = (d[6] - d[0]) / L;
    if (large) for (let i = 0; i < 12; i++) { let s = 0; for (let j = 0; j < 12; j++) s += BG[12 * i + j] * d[j]; BB[i] += s / L; e0 += (0.5 * s * d[i]) / L; }
    const fib = c.model === 'plastic' && o.sec && o.sec.fib; FB.on = !!fib;
    if (K) K.fill(0, 0, 144); f.fill(0, 0, 12);
    if (!fib) {
      const n = E * A * (e0 - eth); beamKl(KL); KL[0] = KL[78] = KL[6] = KL[72] = 0;
      for (let i = 0; i < 12; i++) { let s = n * L * BB[i]; for (let j = 0; j < 12; j++) { s += KL[12 * i + j] * d[j]; if (K) K[12 * i + j] = KL[12 * i + j] + E * A * L * BB[i] * BB[j] + (large ? n * BG[12 * i + j] : 0); } f[i] = s; }
      return true;
    }
    /* yielding spreads over fibres at both ends and the middle; twist and transverse shear stay elastic */
    const to = (B.G * B.J) / L, t = to * (d[9] - d[3]); f[3] -= t; f[9] += t; if (K) { K[39] += to; K[117] += to; K[45] -= to; K[111] -= to; }
    for (const [D, S4, p, I] of [[DV, SV, B.py, B.Iz], [DW, SW4, B.pz, B.Iy]]) if (p > 0) {
      const k = ((12 * E * I) / (p * L * L)) * L, g = p / (1 + p), v = [-g / L, -g / 2, g / L, -g / 2]; let s = 0; for (let i = 0; i < 4; i++) { v[i] *= S4[i]; s += v[i] * d[D[i]]; }
      for (let i = 0; i < 4; i++) { f[D[i]] += k * s * v[i]; if (K) for (let j = 0; j < 4; j++) K[12 * D[i] + D[j]] += k * v[i] * v[j]; }
    }
    const ck = Math.cos(B.phi), sk = Math.sin(B.phi), nf = fib.length / 3; let N = 0;
    for (let g = 0; g < NBP; g++) {
      const q = g / 2, w = (g === 1 ? 4 / 6 : 1 / 6) * L; BB.fill(0, 12);
      for (const [D, p, r, sg] of [[DW, B.pz, 12, SW4.map((v) => -v)], [DV, B.py, 24, SV]]) { const h = 1 / (1 + p); HK[0] = (6 * h * (2 * q - 1)) / (L * L); HK[1] = (h * (6 * q - 4 - p)) / L; HK[2] = -HK[0]; HK[3] = (h * (6 * q - 2 + p)) / L; for (let i = 0; i < 4; i++) BB[r + D[i]] = sg[i] * HK[i]; }
      let ky = 0, kz = 0; for (let i = 0; i < 12; i++) { ky += BB[12 + i] * d[i]; kz += BB[24 + i] * d[i]; }
      let n = 0, my = 0, mz = 0, a00 = 0, a01 = 0, a02 = 0, a11 = 0, a12 = 0, a22 = 0, hi = -1e99, lo = 1e99, pm = 0;
      for (let k = 0; k < nf; k++) {
        const ar = fib[3 * k + 2]; if (!(ar > 0)) continue; const y = -(ck * fib[3 * k] + sk * fib[3 * k + 1]), z = ck * fib[3 * k + 1] - sk * fib[3 * k];
        const pe = fibre(c, E, e0 - eth + z * ky + y * kz, s0, s1, 4 * (g * FIBN + k)), s = uni[0], m = uni[1] * ar; hi = Math.max(hi, s); lo = Math.min(lo, s); pm = Math.max(pm, pe);
        n += s * ar; my += s * ar * z; mz += s * ar * y; a00 += m; a01 += m * z; a02 += m * y; a11 += m * z * z; a12 += m * z * y; a22 += m * y * y;
      }
      if (g !== 1) { FB.hi[g >> 1] = hi; FB.lo[g >> 1] = lo; FB.pe[g >> 1] = pm; }
      N += w * n;
      for (let i = 0; i < 12; i++) {
        const p = BB[i], r = BB[12 + i], s = BB[24 + i]; f[i] += w * (n * p + my * r + mz * s);
        if (K) { const u = w * (a00 * p + a01 * r + a02 * s), v = w * (a01 * p + a11 * r + a12 * s), x = w * (a02 * p + a12 * r + a22 * s); for (let j = 0; j < 12; j++) K[12 * i + j] += u * BB[j] + v * BB[12 + j] + x * BB[24 + j]; }
      }
    }
    if (K && large) for (let i = 0; i < 144; i++) K[i] += (N / L) * BG[i];
    return true;
  }
  const beamRot = new F64(9);
  function beamNL(type, xe, ue, s0, s1, mat, o, fe, Ke) {
    const c = MT.prep(mat), hot = o.Te != null, T = o.T != null ? o.T : hot ? (o.Te[0] + o.Te[1]) / 2 : undefined, B = beamSetup(xe, mat, o, T), eth = hot ? expand(mat, T, o.Tref != null ? o.Tref : c.p.Tref) : 0;
    beamRot.set(R3);
    if (!o.large) {
      toLocal(R3, ue, 12, UB); beamLocal(c, B, o, eth, s0, s1, false, UB, cF, Ke ? cK : null); cR.set(R3);
      toGlobal(R3, cF, 12, fe); if (Ke) rotateK(cK, 12, R3, Ke); return true;
    }
    split(xe, ue, 2); bX.fill(0); bX[0] = -B.L / 2; bX[3] = B.L / 2;
    return corot(2, true, bx, br, bX, beamRot, 0, (d, f, K) => beamLocal(c, B, o, eth, s0, s1, true, d, f, K), fe, Ke);
  }
  function split(xe, ue, n) { for (let a = 0; a < n; a++) for (let i = 0; i < 3; i++) { sx[3 * a + i] = xe[3 * a + i] + ue[6 * a + i]; sr[3 * a + i] = ue[6 * a + 3 + i]; } bx.set(sx.subarray(0, 6)); br.set(sr.subarray(0, 6)); }
  const sx = new F64(12), sr = new F64(12), sF = new F64(24);
  /* section forces of the deformed beam, in its current axes; same layout as beamForces */
  EL.beamForcesNL = function (xe, ue, s, mat, o) { beamNL('beam2', xe, ue, s, null, mat, o || NONE, sF, null); return ends(cF, BM.phi, cR); };
  function beamStressNL(type, xe, ue, s, mat, o, sig, eps, epeq) {
    fillBeamStress(EL.beamForcesNL(xe, ue, s, mat, o), mat, o, sig, eps); if (epeq) epeq.fill(0, 0, 2);
    if (FB.on) for (let k = 0; k < 2; k++) { const hi = FB.hi[k], lo = FB.lo[k]; if (o.layer !== 0) sig[6 * k] = o.layer === 1 ? hi : o.layer === -1 ? lo : abs(hi) >= abs(lo) ? hi : lo; if (epeq) epeq[k] = FB.pe[k]; }
    return true;
  }
  function beamGeo(type, xe, ue, mat, o, Kg) {
    const hot = o.Te != null, T = o.T != null ? o.T : hot ? (o.Te[0] + o.Te[1]) / 2 : undefined, B = beamSetup(xe, mat, o, T), f = new F64(12); beamKl(KL); toLocal(R3, ue, 12, UL);
    for (let i = 0; i < 12; i++) { let s = 0; for (let j = 0; j < 12; j++) s += KL[12 * i + j] * UL[j]; f[i] = s; }
    if (hot) { const n = B.E * B.A * expand(mat, T, o.Tref != null ? o.Tref : MT.at(mat).Tref); f[0] += n; f[6] -= n; }
    beamRot.set(R3); beamBow(B); bX.fill(0); bX[0] = -B.L / 2; bX[3] = B.L / 2; bx.set(xe.subarray ? xe.subarray(0, 6) : xe); br.fill(0);
    corot(2, true, bx, br, bX, beamRot, 0, (d, g, K) => { g.set(f); const n = f[6]; for (let i = 0; i < 144; i++) K[i] = n * BG[i]; return true; }, sF, Kg);
    return Kg;
  }

  /* ---------- shell in its own axes ---------- */
  const LZ = [-1, -0.5, 0, 0.5, 1], LW = [1 / 12, 1 / 3, 1 / 6, 1 / 3, 1 / 12];   // through the thickness, both faces included; exact for elastic bending and for the fully plastic moment
  const LS = new F64(4 * NLAY * 3), LP = new F64(4 * NLAY), LEN = new F64(4 * 8), GP = new F64(4 * 42), P3 = [0, 1, 3], pD = new F64(9), pS = new F64(3), SHX = { n: 4, ng: 4, h: 1, N: 24, m: 28, th: new F64(4) };
  /* plane-stress plasticity of one layer: finds the thickness strain that leaves no stress across the sheet */
  function sheet(c, K, G2m, x, y, xy, s0, s1, i) {
    const g = (k) => (s0 ? s0[i + k] : 0), p0 = g(6), bm = g(7), nu = c.p.nu; let z = (-nu / (1 - nu)) * (x + y - g(0) - g(1)) - g(0) - g(1), dp = 0;
    for (let it = 0; it < 40; it++) {
      EL6[0] = x; EL6[1] = y; EL6[2] = z; EL6[3] = xy; EL6[4] = EL6[5] = 0; EPL[0] = g(0); EPL[1] = g(1); EPL[2] = -EPL[0] - EPL[1]; EPL[3] = g(2); EPL[4] = EPL[5] = 0; BTL[0] = g(3); BTL[1] = g(4); BTL[2] = -BTL[0] - BTL[1]; BTL[3] = g(5); BTL[4] = BTL[5] = 0;
      dp = j2(c, K, G2m, EL6, EPL, BTL, p0, bm); const v = z - TL[2] / DL[14]; if (abs(TL[2]) <= 1e-13 * (abs(TL[0]) + abs(TL[1]) + abs(TL[3])) + 1e-17 * K || v === z) break; z = v; if (it === 39) return false;
    }
    if (s1) { s1[i] = EPL[0]; s1[i + 1] = EPL[1]; s1[i + 2] = EPL[3]; s1[i + 3] = BTL[0]; s1[i + 4] = BTL[1]; s1[i + 5] = BTL[3]; s1[i + 6] = p0 + dp; s1[i + 7] = c.kin ? Math.max(bm, sqrt(1.5 * (BTL[0] ** 2 + BTL[1] ** 2 + BTL[2] ** 2 + 2 * BTL[3] ** 2))) : 0; }
    for (let a = 0; a < 3; a++) { pS[a] = TL[P3[a]]; for (let b = 0; b < 3; b++) pD[3 * a + b] = DL[6 * P3[a] + P3[b]] - (DL[6 * P3[a] + 2] * DL[12 + P3[b]]) / DL[14]; }
    PEQ = p0 + dp; return true;
  }
  /* all layers for the unknowns in UA (d and the membrane modes); section forces and moduli into LEN and GP */
  function layers(c, mat, T, s0, s1) {
    const { ng, N, n, h, th } = SHX, p = c.tdep ? MT.at(mat, T) : c.p; LEN.fill(0); GP.fill(0);
    for (let g = 0; g < ng; g++) {
      const e = [0, 0, 0, 0, 0, 0, 0, 0]; for (let r = 0; r < 8; r++) { let s = 0; const q = (g * NR + r) * 24; for (let j = 0; j < N; j++) s += BS[q + j] * UA[j]; if (r < 3 && n === 4) for (let j = 0; j < 4; j++) s += BI[12 * g + 4 * r + j] * UA[N + j]; e[r] = s; SE[8 * g + r] = s; }
      for (let k = 0; k < NLAY; k++) {
        const z = (LZ[k] * h) / 2, w = LW[k] * h; if (!sheet(c, p.K, 2 * p.G, e[0] + z * e[3] - th[g], e[1] + z * e[4] - th[g], e[2] + z * e[5], s0, s1, (g * NLAY + k) * PSH)) return false;
        for (let a = 0; a < 3; a++) { LS[(g * NLAY + k) * 3 + a] = pS[a]; LEN[8 * g + a] += w * pS[a]; LEN[8 * g + 3 + a] += w * z * pS[a]; for (let b = 0; b < 3; b++) { const v = w * pD[3 * a + b], q = 42 * g; GP[q + 6 * a + b] += v; GP[q + 6 * a + 3 + b] += v * z; GP[q + 6 * (a + 3) + b] += v * z; GP[q + 6 * (a + 3) + 3 + b] += v * z * z; } }
        LP[g * NLAY + k] = PEQ;
      }
      const f = (5 / 6) * h; LEN[8 * g + 6] = f * (DS[0] * e[6] + DS[1] * e[7]); LEN[8 * g + 7] = f * (DS[2] * e[6] + DS[3] * e[7]);
    }
    return true;
  }
  const mk = new F64(6 * 28), mk2 = new F64(6 * 28);
  function shellLocal(c, mat, o, T, s0, s1, d, f, K) {
    const { n, ng, h, N, m, th } = SHX, na = m - N, at = ALPHA[n === 4 ? 'shl4' : 'shl3'];
    if (c.model !== 'plastic') {
      SF.fill(0); let hot = false; for (let g = 0; g < ng; g++) if (th[g]) { hot = true; const e = th[g] * SA[g] * h, a = e * (DM[0] + DM[1]), b = e * (DM[3] + DM[4]), k = e * (DM[6] + DM[7]), q = g * NR * 24; for (let j = 0; j < N; j++) SF[j] += a * BS[q + j] + b * BS[q + 24 + j] + k * BS[q + 48 + j]; for (let j = 0; j < na; j++) SF[N + j] += a * BI[12 * g + j] + b * BI[12 * g + 4 + j] + k * BI[12 * g + 8 + j]; }
      shellKl(KL, n, ng, h); if (na) condense(KL, m, m, na, hot ? SF : null); squeeze(KL, m, N);
      for (let i = 0; i < N; i++) { let s = -SF[i]; for (let j = 0; j < N; j++) s += KL[i * N + j] * d[j]; f[i] = s; } if (K) for (let i = 0; i < N * N; i++) K[i] = KL[i];
      return true;
    }
    const dr = n === 4 ? drill(h, SA[0] + SA[1] + SA[2] + SA[3]) * DM[8] * h : 0;
    for (let i = 0; i < N; i++) UA[i] = d[i]; for (let i = 0; i < na; i++) UA[N + i] = s0 ? s0[at + i] : 0;
    const force = () => {
      if (!layers(c, mat, T, s0, s1)) return false; FA.fill(0, 0, m);
      for (let g = 0; g < ng; g++) { const w = SA[g], q = g * NR * 24; for (let r = 0; r < 8; r++) { const v = w * LEN[8 * g + r]; for (let j = 0; j < N; j++) FA[j] += v * BS[q + 24 * r + j]; if (r < 3) for (let j = 0; j < na; j++) FA[N + j] += v * BI[12 * g + 4 * r + j]; } if (dr) { let s = 0; for (let j = 0; j < N; j++) s += BS[q + 192 + j] * UA[j]; for (let j = 0; j < N; j++) FA[j] += w * dr * s * BS[q + 192 + j]; } }
      return true;
    };
    const tangent = (from) => {
      for (let i = from; i < m; i++) KK.fill(0, i * m, i * m + i + 1);
      for (let g = 0; g < ng; g++) {
        const w = SA[g], q = g * NR * 24, D = 42 * g; for (let r = 0; r < 6; r++) for (let j = from; j < m; j++) mk[28 * r + j] = j < N ? BS[q + 24 * r + j] : r < 3 ? BI[12 * g + 4 * r + j - N] : 0;
        for (let r = 0; r < 6; r++) for (let j = from; j < m; j++) { let s = 0; for (let t = 0; t < 6; t++) s += GP[D + 6 * r + t] * mk[28 * t + j]; mk2[28 * r + j] = w * s; }
        for (let i = from; i < m; i++) for (let r = 0; r < 6; r++) { const v = mk[28 * r + i]; if (v) for (let j = from; j <= i; j++) KK[i * m + j] += v * mk2[28 * r + j]; }
        if (!from) { const u = w * (5 / 6) * h, a = q + 144, b = q + 168, k = q + 192; for (let i = 0; i < N; i++) { const p = u * (DS[0] * BS[a + i] + DS[1] * BS[b + i]), s = u * (DS[2] * BS[a + i] + DS[3] * BS[b + i]), t = w * dr * BS[k + i]; for (let j = 0; j <= i; j++) KK[i * m + j] += p * BS[a + j] + s * BS[b + j] + t * BS[k + j]; } }
      }
    };
    let A = 0; for (let g = 0; g < ng; g++) A += SA[g]; const len = sqrt(A);
    if (na) { if (!settle(N, na, m, len, force, () => tangent(N), () => { let s = 0; for (let g = 0; g < ng; g++) s += SA[g] * (abs(LEN[8 * g]) + abs(LEN[8 * g + 1]) + abs(LEN[8 * g + 2]) + (abs(LEN[8 * g + 3]) + abs(LEN[8 * g + 4])) / h); return s; })) return false; if (s1) for (let i = 0; i < na; i++) s1[at + i] = UA[N + i]; } else if (!force()) return false;
    for (let i = 0; i < N; i++) f[i] = FA[i];
    if (K) { tangent(0); if (na) condense(KK, m, m, na, null); for (let i = 0; i < N; i++) for (let j = 0; j <= i; j++) K[i * N + j] = K[j * N + i] = KK[i * m + j]; }
    return true;
  }
  const sR = new F64(9), sX = new F64(12);
  function shellNL(type, xe, ue, s0, s1, mat, o, fe, Ke) {
    const n = NPE[type], c = MT.prep(mat), hot = o.Te != null, T = o.T != null ? o.T : hot ? mean(o.Te, n) : undefined, Tref = o.Tref != null ? o.Tref : c.p.Tref, h = o.th || 1, N = 6 * n, tb = table(type, CFG[type].k);
    shellGeom(n, xe); shellD(mat, T); const large = !!o.large, arm = shellArm(o), ng = shellB(n, XL, h, large ? 0 : arm);
    SHX.n = n; SHX.ng = ng; SHX.h = h; SHX.N = N; SHX.m = N + (n === 4 ? 4 : 0); for (let g = 0; g < ng; g++) SHX.th[g] = hot ? expand(mat, tAt(tb.N, g * n, o.Te, n), Tref) : 0;
    if (!large) { toLocal(RS, ue, N, cL); if (!shellLocal(c, mat, o, T, s0, s1, cL, cF, Ke ? cK : null)) return false; cR.set(RS); toGlobal(RS, cF, N, fe); if (Ke) rotateK(cK, N, RS, Ke); return true; }
    sR.set(RS); sX.set(XL); for (let a = 0; a < n; a++) for (let i = 0; i < 3; i++) { sx[3 * a + i] = xe[3 * a + i] + ue[6 * a + i]; sr[3 * a + i] = ue[6 * a + 3 + i]; }
    return corot(n, false, sx, sr, sX, sR, arm, (d, f, K) => shellLocal(c, mat, o, T, s0, s1, d, f, K), fe, Ke);
  }
  function shellStressNL(type, xe, ue, s, mat, o, sig, eps, epeq) {
    if (!shellNL(type, xe, ue, s, null, mat, o, sF, null)) return false;
    const c = MT.prep(mat), n = NPE[type], { ng, h, N, m, th } = SHX, ly = o.layer == null ? 1 : o.layer, z = (ly * h) / 2, q = 1.25 * (1 - ly * ly), flow = c.model === 'plastic'; let k = 2; if (flow) for (let i = 0; i < NLAY; i++) if (abs(LZ[i] - ly) < abs(LZ[k] - ly)) k = i;
    if (!flow) {                                                   // strains of the elastic shell from its local displacement
      for (let i = 0; i < N; i++) UL[i] = cL[i];
      if (n === 4) { shellKl(KL, n, ng, h); SF.fill(0); for (let g = 0; g < ng; g++) { const e = th[g] * SA[g] * h, a = e * (DM[0] + DM[1]), b = e * (DM[3] + DM[4]), w = e * (DM[6] + DM[7]); if (e) { const u = g * NR * 24; for (let j = 0; j < N; j++) SF[j] += a * BS[u + j] + b * BS[u + 24 + j] + w * BS[u + 48 + j]; for (let j = 0; j < 4; j++) SF[N + j] += a * BI[12 * g + j] + b * BI[12 * g + 4 + j] + w * BI[12 * g + 8 + j]; } } condense(KL, m, m, 4, SF); recover(KL, m, m, 4, UL, SF); }
      for (let g = 0; g < ng; g++) for (let r = 0; r < 8; r++) { let v = 0; const u = (g * NR + r) * 24; for (let j = 0; j < N; j++) v += BS[u + j] * UL[j]; if (r < 3 && n === 4) for (let j = 0; j < 4; j++) v += BI[12 * g + 4 * r + j] * UL[N + j]; SE[8 * g + r] = v; }
    }
    let any = false;
    for (let g = 0; g < ng; g++) {
      const e = 8 * g, i = 6 * g, x = SE[e] + z * SE[e + 3] - th[g], y = SE[e + 1] + z * SE[e + 4] - th[g], xy = SE[e + 2] + z * SE[e + 5], l = (g * NLAY + k) * 3; let ez = thickStrain(mat, undefined, x, y);
      if (flow) { SG[i] = LS[l]; SG[i + 1] = LS[l + 1]; SG[i + 3] = LS[l + 2]; PG[g] = LP[g * NLAY + k]; if (PG[g] > 0) any = true; const p = -(c.p.nu / c.p.E) * (SG[i] + SG[i + 1]); ez = p - (x - (SG[i] - c.p.nu * SG[i + 1]) / c.p.E) - (y - (SG[i + 1] - c.p.nu * SG[i]) / c.p.E); }
      else { SG[i] = DM[0] * x + DM[1] * y + DM[2] * xy; SG[i + 1] = DM[3] * x + DM[4] * y + DM[5] * xy; SG[i + 3] = DM[6] * x + DM[7] * y + DM[8] * xy; PG[g] = 0; }
      SG[i + 2] = 0; SG[i + 5] = q * (DS[0] * SE[e + 6] + DS[1] * SE[e + 7]); SG[i + 4] = q * (DS[2] * SE[e + 6] + DS[3] * SE[e + 7]); EP[i] = x; EP[i + 1] = y; EP[i + 2] = ez; EP[i + 3] = xy; EP[i + 5] = q * SE[e + 6]; EP[i + 4] = q * SE[e + 7];
    }
    const rule = CFG[type].s; spread(type, rule, SG, sig, 6, any); if (eps) spread(type, rule, EP, eps, 6, any); if (epeq) spread(type, rule, PG, epeq, 1, true);
    for (let a = 0; a < n; a++) { turnSym(cR, sig, 6 * a, 1); if (eps) turnSym(cR, eps, 6 * a, 2); }
    return true;
  }
  EL.nl = function (type, xe, ue, s0, s1, mat, o, fe, Ke) { const k = kind(type); return (k === 0 ? solidNL : k === 1 ? shellNL : beamNL)(type, xe, ue, s0, s1, mat, o || NONE, fe, Ke); };
  EL.stressNL = function (type, xe, ue, s, mat, o, sig, eps, epeq) { const k = kind(type); return (k === 0 ? solidStressNL : k === 1 ? shellStressNL : beamStressNL)(type, xe, ue, s, mat, o || NONE, sig, eps, epeq); };

  /* the same for the nonlinear solids: what elemNl in desktop/native/src/elem.cpp needs */
  EL.packNL = function (type, mat, o, hot) {
    if (kind(type) !== 0 || isFlat(type) || MT.prep(mat).tdep || turns(type, mat, o)) return null;
    const c = MT.prep(mat), g = CFG[type], P = EL.pack(type, mat, o, hot, 'K'), im = c.model === 'hyper' ? 0 : g.im; let vol = volPlan(type, c, o), keep = 0; if (!P) return null;
    if (vol && type === 'tet10') { keep = Math.min(1, sqrt(((c.model === 'plastic' ? KEEPP : STAB(type)) * 2 * c.p.G) / (3 * c.p.K))); if (keep >= 1) vol = 0; }
    return Object.assign(P, { im, vol, keep, c: im ? P.c : null, model: { plastic: 1, ortho: 2, hyper: 3 }[c.model] || 0, G: c.p.G, K: c.p.K, pe: c.pe, ps: c.ps, ph: c.ph, kin: +!!c.kin, soft: +!!c.soft, ogden: +!!c.ogden, Kb: c.Kb || 0, a1: c.a1 || 0, mu1: c.mu1 || 0, C30: c.C30 || 0, C: c.C,
      large: +(!!o.large || c.model === 'hyper'), at: ALPHA[type], ns: NS[type], alpha: c.p.alpha || 0, Tref: o.Tref != null ? o.Tref : c.p.Tref, fitK: fit(type, g.k), near: Int32Array.from(nearest(type, g.k).flatMap((q) => [q[0], q[q.length - 1]])) });
  };

  /* ================= materials that turn with their part =================
     An orthotropic material with `rot` has its axes along the part's own axes. The element is worked out in those axes and the answer is turned back,
     so everything above only ever sees material axes that line up with x, y, z. Solids and shells; beams only use the lengthwise modulus. */
  const turnV = (R, a, b, out) => { // out = R a for every 3-vector (b = 1), or R' a (b = 0)
    for (let i = 0; i < a.length; i += 3) { const x = a[i], y = a[i + 1], z = a[i + 2]; if (b) { out[i] = R[0] * x + R[1] * y + R[2] * z; out[i + 1] = R[3] * x + R[4] * y + R[5] * z; out[i + 2] = R[6] * x + R[7] * y + R[8] * z; } else { out[i] = R[0] * x + R[3] * y + R[6] * z; out[i + 1] = R[1] * x + R[4] * y + R[7] * z; out[i + 2] = R[2] * x + R[5] * y + R[8] * z; } }
    return out;
  };
  const turnK = (R, K, m) => { // K = R K R' block by block, in place
    const B = new Float64Array(9);
    for (let i = 0; i < m; i += 3) for (let j = 0; j < m; j += 3) {
      for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) { let v = 0; for (let c = 0; c < 3; c++) v += R[3 * a + c] * K[(i + c) * m + j + b]; B[3 * a + b] = v; }
      for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) K[(i + a) * m + j + b] = B[3 * a] * R[3 * b] + B[3 * a + 1] * R[3 * b + 1] + B[3 * a + 2] * R[3 * b + 2];
    }
  };
  const turnT = (R, t, half) => { // symmetric tensors, part axes to global; half = 0.5 for engineering shear strain
    for (let i = 0; i < t.length; i += 6) {
      const M = [t[i], half * t[i + 3], half * t[i + 5], half * t[i + 3], t[i + 1], half * t[i + 4], half * t[i + 5], half * t[i + 4], t[i + 2]], g = (a, b) => { let v = 0; for (let c = 0; c < 3; c++) for (let d = 0; d < 3; d++) v += R[3 * a + c] * M[3 * c + d] * R[3 * b + d]; return v; };
      const q = [g(0, 0), g(1, 1), g(2, 2), g(0, 1) / half, g(1, 2) / half, g(0, 2) / half]; for (let c = 0; c < 6; c++) t[i + c] = q[c];
    }
  };
  const turns = (type, mat, o) => mat.rot && !(o && o.flat) && !ET[type].beam;
  const plainEL = { K: EL.K, thermal: EL.thermal, stress: EL.stress, geo: EL.geo, nl: EL.nl, stressNL: EL.stressNL }, loc = (R, a) => turnV(R, a, 0, new Float64Array(a.length));
  EL.K = (type, xe, mat, o, Ke) => { if (!turns(type, mat, o)) return plainEL.K(type, xe, mat, o, Ke); const r = plainEL.K(type, loc(mat.rot, xe), mat, o, Ke); turnK(mat.rot, Ke, ET[type].npe * EL.nd(type, o)); return r; };
  EL.thermal = (type, xe, mat, Te, Tref, o, fe) => { if (!turns(type, mat, o)) return plainEL.thermal(type, xe, mat, Te, Tref, o, fe); const m = ET[type].npe * EL.nd(type, o), f = new Float64Array(m), r = plainEL.thermal(type, loc(mat.rot, xe), mat, Te, Tref, o, f); fe.set(turnV(mat.rot, f, 1, f)); return r; };
  EL.stress = (type, xe, ue, mat, o, sig, eps) => { if (!turns(type, mat, o)) return plainEL.stress(type, xe, ue, mat, o, sig, eps); const r = plainEL.stress(type, loc(mat.rot, xe), loc(mat.rot, ue), mat, o, sig, eps), n = 6 * ET[type].npe; if (sig) turnT(mat.rot, sig.subarray(0, n), 1); if (eps) turnT(mat.rot, eps.subarray(0, n), 0.5); return r; };
  EL.geo = (type, xe, ue, mat, o, Kg) => { if (!turns(type, mat, o)) return plainEL.geo(type, xe, ue, mat, o, Kg); const r = plainEL.geo(type, loc(mat.rot, xe), loc(mat.rot, ue), mat, o, Kg); turnK(mat.rot, Kg, ET[type].npe * EL.nd(type, o)); return r; };
  EL.nl = (type, xe, ue, s0, s1, mat, o, fe, Ke) => { if (!turns(type, mat, o)) return plainEL.nl(type, xe, ue, s0, s1, mat, o, fe, Ke); const m = ET[type].npe * EL.nd(type, o), r = plainEL.nl(type, loc(mat.rot, xe), loc(mat.rot, ue), s0, s1, mat, o, fe, Ke); const f = fe.subarray(0, m); turnV(mat.rot, f, 1, f); if (Ke) turnK(mat.rot, Ke, m); return r; };
  EL.stressNL = (type, xe, ue, s, mat, o, sig, eps, epeq) => { if (!turns(type, mat, o)) return plainEL.stressNL(type, xe, ue, s, mat, o, sig, eps, epeq); const r = plainEL.stressNL(type, loc(mat.rot, xe), loc(mat.rot, ue), s, mat, o, sig, eps, epeq), n = 6 * ET[type].npe; if (sig) turnT(mat.rot, sig.subarray(0, n), 1); if (eps) turnT(mat.rot, eps.subarray(0, n), 0.5); return r; };
})();
