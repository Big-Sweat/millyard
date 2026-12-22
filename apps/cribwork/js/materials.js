/* Cribwork materials: property lookup, elastic matrices, hardening curves, beam sections.

   TR.mat.at(mat, T)          -> {E, nu, G, lam, K, alpha, k, cp, rho, Tref}   (shared object when nothing depends on temperature; read only)
   TR.mat.D(mat, T, flat)     -> Float64Array(36), order xx yy zz xy yz xz, engineering shear. flat 'pstress' has the zz row condensed out;
                                 'pstrain', 'axi' and 3D return the full matrix. Orthotropic axes are the global axes. Read only.
   TR.mat.yield(mat, epeq)    -> {sy, H}   flow stress and its slope against plastic strain
   TR.mat.section(part)       -> beam section numbers, see below
   TR.mat.prep(mat)           -> compiled form used by the nonlinear elements (model, curves, rubber constants) */
(function () {
  'use strict';
  const TR = (globalThis.TR = globalThis.TR || {});
  const MT = (TR.mat = TR.mat || {});

  /* ---------- compiled materials ----------
     Documents are plain JSON that the app may change in place, so the compiled copy is checked against the
     source on every use. The check is a few compares and a short sum over tables: far cheaper than one element. */
  const store = new WeakMap();
  const SCALARS = ['E', 'nu', 'alpha', 'k', 'cp', 'rho', 'Tref', 'Sy', 'Et', 'plastic', 'hard', 'hyper', 'd1'];
  const TDEP = ['E', 'nu', 'alpha', 'k', 'cp'];
  const tabSum = (t) => {
    let h = 1;
    if (t) for (let i = 0; i < t.length; i++) { const r = t[i]; if (typeof r === 'number') h = h * 1.37 + r * (i + 1); else if (r) for (let j = 0; j < r.length; j++) h = h * 1.37 + +r[j] * (i + 1.5 + j); }
    return h;
  };
  function fresh(c, m) {
    if (c.E !== m.E || c.nu !== m.nu || c.alpha !== m.alpha || c.k !== m.k || c.cp !== m.cp || c.rho !== m.rho || c.Tref !== m.Tref || c.Sy !== m.Sy || c.Et !== m.Et || c.plastic !== m.plastic || c.hard !== m.hard || c.hyper !== m.hyper || c.d1 !== m.d1) return false;
    if (c.curve !== m.curve || c.ortho !== m.ortho || c.hc !== m.hc) return false;
    if (c.anyTab && c.sum !== sums(m)) return false;
    return true;
  }
  function sums(m) {
    let h = 0;
    for (const q of TDEP) if (m[q] && m[q].tab) h = h * 1.7 + tabSum(m[q].tab);
    if (m.curve) h = h * 1.7 + tabSum(m.curve);
    if (m.ortho) h = h * 1.7 + tabSum(m.ortho);
    if (m.hc) h = h * 1.7 + tabSum(m.hc);
    return h;
  }
  const num = (v, T, d) => (v == null || v === '' ? d : typeof v === 'number' ? v : v.tab ? TR.tab(v.tab, T) : +v || 0);
  function props(m, T) {
    const E = num(m.E, T, 2e11), nu = Math.min(0.4999, Math.max(-0.99, num(m.nu, T, 0.3))), G = E / (2 * (1 + nu));
    return { E, nu, G, lam: (E * nu) / ((1 + nu) * (1 - 2 * nu)), K: E / (3 * (1 - 2 * nu)), alpha: num(m.alpha, T, 0), k: num(m.k, T, 0), cp: num(m.cp, T, 0), rho: num(m.rho, T, 0), Tref: m.Tref == null ? 295.15 : +m.Tref };
  }

  const prep = (MT.prep = function (mat) {
    let c = store.get(mat);
    if (c && fresh(c, mat)) return c;
    c = { D: {} };
    for (const q of SCALARS) c[q] = mat[q];
    c.curve = mat.curve; c.ortho = mat.ortho; c.hc = mat.hc;
    c.tdep = TDEP.some((q) => mat[q] && typeof mat[q] === 'object');
    c.anyTab = c.tdep || !!(mat.curve || mat.ortho || mat.hc);
    c.sum = sums(mat);
    c.p = props(mat, mat.Tref == null ? 295.15 : +mat.Tref);
    const or = mat.ortho && mat.ortho[0] && +mat.ortho[0][0] > 0 ? mat.ortho[0].map(Number) : null;
    c.or = or;
    /* first match wins: rubber, plastic, orthotropic, plain elastic */
    c.model = mat.hyper && mat.hyper !== 'none' ? 'hyper' : mat.plastic && mat.plastic !== 'none' ? 'plastic' : or ? 'ortho' : 'iso';
    if (c.model === 'plastic') compileCurve(c, mat);
    if (c.model === 'hyper') compileRubber(c, mat);
    store.set(mat, c);
    return c;
  });

  /* Hardening as a piecewise-linear curve: pe (plastic strain), ps (stress), and the slope after each point. */
  function compileCurve(c, mat) {
    let pe, ps;
    const rows = mat.plastic === 'multi' && mat.curve ? mat.curve.map((r) => [Math.max(0, +r[0] || 0), +r[1] || 0]).filter((r) => r[1] > 0).sort((a, b) => a[0] - b[0]) : null;
    if (rows && rows.length) {
      if (rows[0][0] > 0) rows.unshift([0, rows[0][1]]);
      pe = []; ps = [];
      for (const r of rows) if (!pe.length || r[0] > pe[pe.length - 1] + 1e-14) { pe.push(r[0]); ps.push(r[1]); }
    } else { pe = [0]; ps = [+mat.Sy || 2.5e8]; }
    const n = pe.length, ph = new Float64Array(n);
    for (let i = 0; i + 1 < n; i++) ph[i] = (ps[i + 1] - ps[i]) / (pe[i + 1] - pe[i]);
    if (!(rows && rows.length)) {
      const E = c.p.E, Et = Math.min(Math.max(0, num(mat.Et, 0, 0)), 0.99 * E);
      ph[0] = mat.plastic === 'multi' ? 0 : (E * Et) / (E - Et);
    }
    c.pe = Float64Array.from(pe); c.ps = Float64Array.from(ps); c.ph = ph; c.kin = mat.hard === 'kin'; c.soft = ph.some((h) => h < 0);
  }

  /* Rubber: W = Wiso(I1, I2 or principal stretches, volume change removed) + (K/2)(J-1)^2 with K = 2/D1.
     Ogden uses W = (mu1/alpha1)(l1^a + l2^a + l3^a - 3), so the small-strain shear modulus is mu1*alpha1/2.
     D1 = 0 means "incompressible": a bulk modulus of 1000 times the initial shear modulus is used (Poisson's ratio 0.4995). */
  function compileRubber(c, mat) {
    const v = (mat.hc || []).map((r) => +(Array.isArray(r) ? r[0] : r) || 0), C = new Float64Array(5);
    c.ogden = false;
    if (mat.hyper === 'neo') C[0] = (v[0] || c.p.G) / 2;
    else if (mat.hyper === 'mr2') { C[0] = v[0] || 0; C[1] = v[1] || 0; }
    else if (mat.hyper === 'mr5') { for (let i = 0; i < 5; i++) C[i] = v[i] || 0; }
    else if (mat.hyper === 'yeoh') { C[0] = v[0] || 0; C[2] = v[1] || 0; c.C30 = v[2] || 0; }
    else if (mat.hyper === 'ogden1') { c.ogden = true; c.mu1 = v[0] || 0; c.a1 = v[1] || 2; }
    c.C = C; c.C30 = c.C30 || 0;                                  // C10 C01 C20 C11 C02 and C30
    c.mu0 = c.ogden ? (c.mu1 * c.a1) / 2 : 2 * (C[0] + C[1]);
    if (!(c.mu0 > 0)) TR.fail('“' + (mat.name || 'This material') + '” has rubber constants that give no initial stiffness.', 'Check the hyperelastic constants. The first ones must add up to more than zero.');
    c.Kb = +mat.d1 > 0 ? 2 / +mat.d1 : 1000 * c.mu0;
    /* linear stand-in for shells, beams and small-strain use */
    const K = c.Kb, G = c.mu0, E = (9 * K * G) / (3 * K + G), nu = (3 * K - 2 * G) / (2 * (3 * K + G));
    c.p = Object.assign({}, c.p, { E, nu, G, K, lam: K - (2 * G) / 3 });
    c.tdep = false;
  }

  MT.at = function (mat, T) {
    const c = prep(mat);
    if (!c.tdep) return c.p;
    if (T == null) return c.p;
    if (c.lastT === T) return c.lastP;
    c.lastT = T;
    return (c.lastP = props(mat, T));
  };

  /* ---------- elastic matrix ---------- */
  function orthoD(or) {
    const [Ex, Ey, Ez, nxy, nyz, nxz, Gxy, Gyz, Gxz] = or;
    const s00 = 1 / Ex, s11 = 1 / Ey, s22 = 1 / Ez, s01 = -nxy / Ex, s02 = -nxz / Ex, s12 = -nyz / Ey;
    const c00 = s11 * s22 - s12 * s12, c01 = s02 * s12 - s01 * s22, c02 = s01 * s12 - s02 * s11, det = s00 * c00 + s01 * c01 + s02 * c02;
    if (!(det > 0) || !(c00 > 0) || !(s00 * s11 - s01 * s01 > 0)) TR.fail('The orthotropic Poisson’s ratios and moduli don’t fit together.', 'Lower the Poisson’s ratios: the material would create energy as entered.');
    const D = new Float64Array(36);
    D[0] = c00 / det; D[1] = D[6] = c01 / det; D[2] = D[12] = c02 / det;
    D[7] = (s00 * s22 - s02 * s02) / det; D[8] = D[13] = (s01 * s02 - s00 * s12) / det; D[14] = (s00 * s11 - s01 * s01) / det;
    D[21] = Gxy; D[28] = Gyz; D[35] = Gxz;
    return D;
  }
  MT.D = function (mat, T, flat) {
    const c = prep(mat), key = flat === 'pstress' ? 's' : 'f', live = c.tdep && c.model !== 'ortho';
    if (!live && c.D[key]) return c.D[key];
    if (live && T != null && c.D[key] && c.D[key].T === T) return c.D[key];
    let D;
    if (c.model === 'ortho') D = orthoD(c.or);
    else {
      const p = MT.at(mat, T); D = new Float64Array(36);
      D[0] = D[7] = D[14] = p.lam + 2 * p.G; D[1] = D[2] = D[6] = D[8] = D[12] = D[13] = p.lam; D[21] = D[28] = D[35] = p.G;
    }
    if (key === 's') {
      const z = D[14], a = D[2], b = D[8];
      D[0] -= (a * a) / z; D[1] -= (a * b) / z; D[6] = D[1]; D[7] -= (b * b) / z;
      D[2] = D[12] = D[8] = D[13] = D[14] = D[28] = D[35] = 0;
    }
    if (live) D.T = T;
    c.D[key] = D;
    return D;
  };

  /* flow stress on the piecewise-linear curve; flat after the last point of a table */
  const segment = (c, p) => { let i = 0; while (i + 1 < c.pe.length && p >= c.pe[i + 1]) i++; return i; };
  MT.yield = function (mat, epeq) {
    const c = prep(mat);
    if (c.model !== 'plastic') return { sy: +mat.Sy || 0, H: 0 };
    const p = Math.max(0, epeq || 0), i = segment(c, p);
    return { sy: c.ps[i] + c.ph[i] * (p - c.pe[i]), H: c.ph[i] };
  };

  /* ---------- beam sections ----------
     Axes: x along the beam, z = the section's "up" direction, y = z × x. Height is along z, width along y, origin at the centroid.
       A; Iy = ∫z²dA (bending in the x-z plane, the strong way of an I-beam); Iz = ∫y²dA; Iyz = ∫yz dA (angles);
       J torsion constant; ky, kz shear factors (shear area = k*A) along y and z;
       cy, cz farthest fibre from the centroid; y0,y1,z0,z1 the extents; ct largest wall thickness or radius, so shear from torque = T*ct/J;
       fib = [y, z, area] triplets for spreading of yield; outline:[[y,z],...] closed loops, for drawing. */
  const rectJ = (a, b) => {                                       // exact series for a solid rectangle
    if (b > a) [a, b] = [b, a];
    let s = 0;
    for (let n = 1; n < 12; n += 2) s += Math.tanh((n * Math.PI * a) / (2 * b)) / n ** 5;
    return ((a * b ** 3) / 3) * (1 - ((192 * b) / (Math.PI ** 5 * a)) * s);
  };
  const FIB = 24;                                                 // fibres per section (fixed, so the history size is fixed)
  MT.NFIB = FIB;
  function fromRects(rs) {                                        // rs: [y centre, z centre, width, height]
    let A = 0, y = 0, z = 0;
    for (const r of rs) { const a = r[2] * r[3]; A += a; y += a * r[0]; z += a * r[1]; }
    y /= A; z /= A;
    const s = { A, Iy: 0, Iz: 0, Iyz: 0, y0: 1e99, y1: -1e99, z0: 1e99, z1: -1e99 };
    for (const r of rs) {
      const a = r[2] * r[3], dy = r[0] - y, dz = r[1] - z;
      s.Iy += a * (dz * dz + (r[3] * r[3]) / 12); s.Iz += a * (dy * dy + (r[2] * r[2]) / 12); s.Iyz += a * dy * dz;
      s.y0 = Math.min(s.y0, dy - r[2] / 2); s.y1 = Math.max(s.y1, dy + r[2] / 2); s.z0 = Math.min(s.z0, dz - r[3] / 2); s.z1 = Math.max(s.z1, dz + r[3] / 2);
    }
    if (Math.abs(s.Iyz) < 1e-12 * (s.Iy + s.Iz)) s.Iyz = 0;
    s.c = [y, z];
    /* fibres: split each rectangle into cells, more along its long side */
    const f = [], per = Math.floor(FIB / rs.length);
    for (const r of rs) {
      let ny = 1, nz = per;
      if (rs.length === 1) { ny = 4; nz = 6; if (r[2] > r[3]) { ny = 6; nz = 4; } } else if (r[2] > r[3]) { ny = per; nz = 1; }
      if (rs.length > 1 && per >= 6) { if (ny === 1) { ny = 2; nz = per >> 1; } else { nz = 2; ny = per >> 1; } }
      for (let i = 0; i < ny; i++) for (let j = 0; j < nz; j++) f.push(r[0] - y + r[2] * ((i + 0.5) / ny - 0.5), r[1] - z + r[3] * ((j + 0.5) / nz - 0.5), (r[2] * r[3]) / (ny * nz));
    }
    s.fib = f;
    return s;
  }
  /* stretch the fibres a little so that they give exactly the section's A, Iy and Iz while elastic */
  function trueFibres(s) {
    const f = s.fib, n = f.length / 3;
    let A = 0, y = 0, z = 0, Iy = 0, Iz = 0;
    for (let i = 0; i < n; i++) { A += f[3 * i + 2]; y += f[3 * i] * f[3 * i + 2]; z += f[3 * i + 1] * f[3 * i + 2]; }
    y /= A; z /= A;
    for (let i = 0; i < n; i++) { f[3 * i] -= y; f[3 * i + 1] -= z; f[3 * i + 2] *= s.A / A; Iy += f[3 * i + 1] ** 2 * f[3 * i + 2]; Iz += f[3 * i] ** 2 * f[3 * i + 2]; }
    const qy = Math.sqrt(s.Iz / Iz), qz = Math.sqrt(s.Iy / Iy);
    const out = new Float64Array(3 * FIB);
    for (let i = 0; i < Math.min(n, FIB); i++) { out[3 * i] = f[3 * i] * qy; out[3 * i + 1] = f[3 * i + 1] * qz; out[3 * i + 2] = f[3 * i + 2]; }
    s.fib = out;
  }
  const ring = (ro, ri) => {                                      // 8 sectors, 3 rings at equal-area radii
    const f = [];
    for (let j = 0; j < 3; j++) {
      const a = Math.sqrt(ri * ri + ((ro * ro - ri * ri) * j) / 3), b = Math.sqrt(ri * ri + ((ro * ro - ri * ri) * (j + 1)) / 3), r = Math.sqrt((a * a + b * b) / 2);
      for (let i = 0; i < 8; i++) { const t = ((i + 0.5) * Math.PI) / 4; f.push(r * Math.cos(t), r * Math.sin(t), (Math.PI * (b * b - a * a)) / 8); }
    }
    return f;
  };
  const circle = (r, n) => Array.from({ length: n || 24 }, (_, i) => [r * Math.cos((2 * Math.PI * i) / (n || 24)), r * Math.sin((2 * Math.PI * i) / (n || 24))]);
  const need = (ok, what) => { if (!ok) TR.fail('The beam section ' + what + '.', 'Check the section sizes of this part.'); };
  const secCache = new Map();
  /* An orthotropic material turns with its part. Returns the material itself, or a copy carrying `rot`: a 3x3 matrix whose columns are the part's own axes in global. */
  const turned = new WeakMap();
  MT.forPart = function (mat, part) {
    const r = part && part.place && part.place.r;
    if (!mat || !r || !r.some((a) => Math.abs(a) > 1e-9) || prep(mat).model !== 'ortho') return mat;
    const key = r.join(); let m = turned.get(mat);
    if (!m || m.src !== JSON.stringify(mat)) turned.set(mat, (m = { src: JSON.stringify(mat), by: new Map() }));
    if (!m.by.has(key)) m.by.set(key, Object.assign({}, mat, { rot: TR.rot(+r[0] || 0, +r[1] || 0, +r[2] || 0) }));
    return m.by.get(key);
  };

  MT.section = function (part) {
    const kind = part.sec || 'circ', raw = part.dims && part.dims.length === 1 && Array.isArray(part.dims[0]) && part.dims[0].length > 1 ? part.dims[0] : part.dims || [], d = raw.map((r) => +(Array.isArray(r) ? r[0] : r) || 0);
    const key = kind + '|' + d.join();
    let s = secCache.get(key);
    if (s) return s;
    const pi = Math.PI;
    if (kind === 'circ') {
      const r = d[0]; need(r > 0, 'needs a radius above zero');
      s = { A: pi * r * r, Iy: (pi * r ** 4) / 4, Iz: (pi * r ** 4) / 4, Iyz: 0, J: (pi * r ** 4) / 2, ky: 0.9, kz: 0.9, y0: -r, y1: r, z0: -r, z1: r, ct: r, fib: ring(r, 0), outline: [circle(r)] };
    } else if (kind === 'pipe') {
      const r = d[0], t = Math.min(d[1] || r / 10, r), q = r - t; need(r > 0 && t > 0, 'needs a radius and a wall above zero');
      const m2 = (q / r) ** 2, a = (1 + m2) ** 2, k = (6 * 1.3 * a) / (8.8 * a + 23.6 * m2);        // Cowper's hollow circle at nu = 0.3
      const I = (pi * (r ** 4 - q ** 4)) / 4;
      s = { A: pi * (r * r - q * q), Iy: I, Iz: I, Iyz: 0, J: 2 * I, ky: k, kz: k, y0: -r, y1: r, z0: -r, z1: r, ct: r, fib: ring(r, q), outline: q > 0 ? [circle(r), circle(q).reverse()] : [circle(r)] };
    } else if (kind === 'user') {
      const [A, Iy, Iz, J] = d; need(A > 0 && Iy > 0, 'needs an area and an Iyy above zero');
      const iz = Iz > 0 ? Iz : Iy, h = Math.sqrt((12 * Iy) / A), w = Math.sqrt((12 * iz) / A);       // rectangle with the same A and I, for fibres and drawing
      const q = fromRects([[0, 0, w, h]]);
      s = { A, Iy, Iz: iz, Iyz: 0, J: J > 0 ? J : Iy + iz, ky: 5 / 6, kz: 5 / 6, y0: -w / 2, y1: w / 2, z0: -h / 2, z1: h / 2, ct: Math.min(w, h), fib: q.fib, outline: [[[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]]] };
    } else {
      const w = d[0], h = d[1] || d[0]; need(w > 0 && h > 0, 'needs a width and a height above zero');
      if (kind === 'rect') {
        s = fromRects([[0, 0, w, h]]); s.J = rectJ(w, h); s.ky = s.kz = 5 / 6; s.ct = Math.min(w, h);
        s.outline = [[[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]]];
      } else if (kind === 'box') {
        const t = d[2]; need(t > 0 && 2 * t < Math.min(w, h), 'needs a wall between zero and half its smaller side');
        s = fromRects([[-(w - t) / 2, 0, t, h], [(w - t) / 2, 0, t, h], [0, -(h - t) / 2, w - 2 * t, t], [0, (h - t) / 2, w - 2 * t, t]]);
        const a = (w - t) * (h - t); s.J = (2 * a * a * t) / (w + h - 2 * t); s.ky = (2 * (w - t) * t) / s.A; s.kz = (2 * (h - t) * t) / s.A;
        s.ct = s.J / (2 * a * t);                                  // closed wall: shear = T/(2 a t)
        s.outline = [[[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]], [[t - w / 2, t - h / 2], [t - w / 2, h / 2 - t], [w / 2 - t, h / 2 - t], [w / 2 - t, t - h / 2]]];
      } else if (kind === 'L') {
        const t = d[2]; need(t > 0 && t < Math.min(w, h), 'needs a thickness smaller than its legs');
        s = fromRects([[w / 2, t / 2, w, t], [t / 2, (h + t) / 2, t, h - t]]);
        s.J = ((w + h - t) * t ** 3) / 3; s.ky = (((5 / 6) * w * t) / s.A); s.kz = (((5 / 6) * h * t) / s.A); s.ct = t;
        const [y, z] = s.c; s.outline = [[[0, 0], [w, 0], [w, t], [t, t], [t, h], [0, h]].map((p) => [p[0] - y, p[1] - z])];
      } else {
        const tw = d[2], tf = d[3] || d[2]; need(tw > 0 && tf > 0 && tw <= w && (kind === 'T' ? tf < h : 2 * tf < h), 'needs a web and flange that fit inside its width and height');
        if (kind === 'I') {
          s = fromRects([[0, (tf - h) / 2, w, tf], [0, 0, tw, h - 2 * tf], [0, (h - tf) / 2, w, tf]]);
          s.J = (2 * w * tf ** 3 + (h - tf) * tw ** 3) / 3; s.kz = (tw * (h - tf)) / s.A; s.ky = ((5 / 6) * 2 * w * tf) / s.A;
          const a = w / 2, b = h / 2, c = tw / 2, e = b - tf; s.outline = [[[-a, -b], [a, -b], [a, -e], [c, -e], [c, e], [a, e], [a, b], [-a, b], [-a, e], [-c, e], [-c, -e], [-a, -e]]];
        } else if (kind === 'C') {                                 // web on the -y side, flanges pointing to +y
          s = fromRects([[w / 2, tf / 2, w, tf], [tw / 2, h / 2, tw, h - 2 * tf], [w / 2, h - tf / 2, w, tf]]);
          s.J = (2 * w * tf ** 3 + (h - tf) * tw ** 3) / 3; s.kz = (tw * (h - tf)) / s.A; s.ky = ((5 / 6) * 2 * w * tf) / s.A;
          const [y, z] = s.c; s.outline = [[[0, 0], [w, 0], [w, tf], [tw, tf], [tw, h - tf], [w, h - tf], [w, h], [0, h]].map((p) => [p[0] - y, p[1] - z])];
        } else {                                                   // T: flange on top
          s = fromRects([[0, h - tf / 2, w, tf], [0, (h - tf) / 2, tw, h - tf]]);
          s.J = (w * tf ** 3 + (h - tf / 2) * tw ** 3) / 3; s.kz = ((5 / 6) * tw * h) / s.A; s.ky = ((5 / 6) * w * tf) / s.A;
          const z = s.c[1], a = w / 2, c = tw / 2, e = h - tf; s.outline = [[[-c, 0], [c, 0], [c, e], [a, e], [a, h], [-a, h], [-a, e], [-c, e]].map((p) => [p[0], p[1] - z])];
        }
        s.ct = Math.max(tw, tf);
      }
    }
    s.ky = Math.min(1, s.ky); s.kz = Math.min(1, s.kz);
    s.cy = Math.max(-s.y0, s.y1); s.cz = Math.max(-s.z0, s.z1); s.kind = kind;
    trueFibres(s);
    if (secCache.size > 200) secCache.clear();
    secCache.set(key, s);
    return s;
  };
})();
