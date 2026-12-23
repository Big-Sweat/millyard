/* Cribwork impact solver, page/worker/Node side: turns a project and its mesh into arrays for the kernel in src/explicit.c,
   runs it in slices, and collects results, time histories and a plain summary.

   TR.solvers.explicit(doc, geom, mesh, analysis, ctx) -> Result (see CONTRACT.md), with
     sets[i] = { label, t, u, rot|null, v, a, alive:Uint8Array (per element), sig, epeq (made on demand from compact element values) }
     curve   = { key: { label, q, x:'time', series:[{ name, pts:[[t, v], ...] }] } }   energy, balance, wall, contact, drive, speed, accel, travel, step
     impact  = { peaks and flags used by the summary }
   ctx.progress also carries frame:{ t, u:Float32Array, v, alive, vm, ep, skin? } a few times a second for a live picture.
   Worker jobs for the Impact workspace: impact.presets, impact.skin, impact.estimate, impact.play (all frames of a solved run).
   TR.explicit.estimate(...) guesses the time step and run time without solving. TR.explicit.filter is the SAE J211 low-pass. */
(function () {
  'use strict';
  const TR = globalThis.TR, V = TR.v3, X6 = (TR.explicit = {});
  TR.solvers = TR.solvers || {};

  /* ---------- names of the kernel's settings: same order as the enums in src/explicit.c ---------- */
  const names = (s) => Object.fromEntries(s.split(' ').map((k, i) => [k, i]));
  const I = names('NN NB BI BD MAT X V FI FC FE MASS MINV W MOM IR IRINV RV ROT NODEFLAG NCON CONI CONN NTAB TABP TABN NRB RBI RBD RBN NWALL WALLD NLOAD LOADI LOADD NPRESS PRESSI PRESSD NTIE TIEI TIED NPT PTI PTD NSPR SPRI SPRD NF FN FA FB FPART FT FDEP FST EFP EFL NPART PAIRMU NODEPART NODET PF CONTACT MAXPAIR WORK NVA NVB NPR NVP EROSIONS TETNODES NTETN MC ALIVE NELIVE REBUILDS NPAIR ELEMNODE ERR VO NODELIVE REACT COUNT');
  const D = names('T DT SAFETY DTFIX C1 C2 GX GY GZ KE IE HG CE ER WX KN HGC DAMP TETA DTE WG ME FRB CDAMP MINDT ST SIE SHG SCE SWX SWG COUNT');
  const P = names('KIND E NU RHO K G C SY HP KIN NCUR CUR CSC CSP A B N JC M EPS0 TROOM TMELT RCP EPSF D1 D2 D3 D4 D5 JCF C10 C01 C20 C11 C02 C30 KAP OGM OGA NFOAM FOAM CUT HGF LINEAR S1F RATE');
  const TYPE = { hex1: 1, hex8: 2, tet4: 3, shl4: 4, shl3: 5, beam: 6 }, KIND = { elastic: 0, j2: 1, jc: 2, rubber: 3, foam: 4 };
  const BSIZE = 20;

  /* ---------- WebAssembly ---------- */
  let module = null;
  async function kernel() {
    const native = TR.native && TR.la.backend === 'native'; // desktop app: the same kernel on all cores
    if (!module && !native) {
      if (!TR.explicitWasm || typeof WebAssembly !== 'object') TR.fail('The impact solver could not start in this browser.', 'Use a current version of Chrome, Edge, Firefox or Safari.');
      const s = typeof atob === 'function' ? atob(TR.explicitWasm) : Buffer.from(TR.explicitWasm, 'base64').toString('binary'), b = new Uint8Array(s.length);
      for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i);
      try { module = await WebAssembly.compile(b); } catch (e) { TR.fail('The impact solver could not start in this browser.', 'It needs WebAssembly SIMD. Use a current version of Chrome, Edge, Firefox or Safari.'); }
    }
    const x = native ? TR.native.explicit() : (await WebAssembly.instantiate(module, {})).exports;
    if (x.counts() !== I.COUNT * 1000 + D.COUNT) throw Error('explicit.js and explicit-wasm.js are from different versions');
    const put = (A) => (n) => { const len = typeof n === 'number' ? n : n.length, p = x.alloc(Math.max(8, len * A.BYTES_PER_ELEMENT)) >>> 0; if (!p) TR.fail('This model needs more memory than the ' + (native ? 'impact solver can use' : 'browser allows') + '.', 'Use larger elements.'); if (typeof n === 'number') new Uint8Array(x.memory.buffer, p, len * A.BYTES_PER_ELEMENT).fill(0); else new A(x.memory.buffer, p, len).set(n); return p; };
    return {
      x, f8: put(Float64Array), i4: put(Int32Array), u1: put(Uint8Array),
      F: (p, n) => new Float64Array(x.memory.buffer, p, n), N: (p, n) => new Int32Array(x.memory.buffer, p, n), B: (p, n) => new Uint8Array(x.memory.buffer, p, n),
      get ints() { return new Int32Array(x.memory.buffer, x.ints(), I.COUNT); }, get dbls() { return new Float64Array(x.memory.buffer, x.dbls(), D.COUNT); }
    };
  }

  /* ================= SAE J211 channel filter: 2-pole Butterworth run forward and back, so nothing shifts in time ================= */
  X6.filter = function (y, dt, cfc) {
    const n = y.length, wd = 2 * Math.PI * cfc * 2.0775;
    if (n < 5 || !(cfc > 0) || (wd * dt) / 2 > 1.4) return Float64Array.from(y);
    const wa = Math.tan((wd * dt) / 2), r2 = Math.SQRT2, d = 1 + r2 * wa + wa * wa, a0 = (wa * wa) / d, a1 = 2 * a0, b1 = (-2 * (wa * wa - 1)) / d, b2 = (-1 + r2 * wa - wa * wa) / d;
    /* mirrored padding keeps the ends from ringing */
    const pad = Math.min(n - 1, Math.ceil(2 / (cfc * dt))), m = n + 2 * pad, z = new Float64Array(m), w = new Float64Array(m);
    for (let i = 0; i < m; i++) { const k = i - pad; z[i] = k < 0 ? 2 * y[0] - y[-k] : k >= n ? 2 * y[n - 1] - y[2 * n - 2 - k] : y[k]; }
    w[0] = z[0]; w[1] = z[1];
    for (let i = 2; i < m; i++) w[i] = a0 * z[i] + a1 * z[i - 1] + a0 * z[i - 2] + b1 * w[i - 1] + b2 * w[i - 2];
    z[m - 1] = w[m - 1]; z[m - 2] = w[m - 2];
    for (let i = m - 3; i >= 0; i--) z[i] = a0 * w[i] + a1 * w[i + 1] + a0 * w[i + 2] + b1 * z[i + 1] + b2 * z[i + 2];
    return z.slice(pad, pad + n);
  };

  /* ================= materials ================= */
  /* ready-made impact data; strengths and rate constants from Johnson & Cook (1983, 1985) and Cowper & Symonds */
  const dC = (c) => 273.15 + c;
  X6.materials = [
    { id: 'im-steel', name: 'Mild steel', rho: 7850, E: 2.07e11, nu: 0.3, Sy: 2.5e8, Su: 4.2e8, plastic: 'multi', curve: [[0, 2.5e8], [0.02, 2.85e8], [0.05, 3.3e8], [0.1, 3.8e8], [0.2, 4.4e8], [0.5, 5.3e8], [1, 6e8]], rate: 'cs', csC: 40.4, csP: 5, failStrain: 0.6, cp: 460, color: '#8d979c' },
    { id: 'im-4340', name: 'Steel 4340', rho: 7830, E: 2.05e11, nu: 0.29, Sy: 7.92e8, Su: 1.1e9, plastic: 'bilinear', Et: 6e8, rate: 'jc', jc: [[7.92e8, 5.1e8, 0.26, 0.014, 1.03, 1, 1793]], jcD: [[0.05, 3.44, -2.12, 0.002, 0.61]], cp: 477, color: '#737d83' },
    { id: 'im-al6061', name: 'Aluminum 6061-T6', rho: 2700, E: 6.89e10, nu: 0.33, Sy: 3.24e8, Su: 3.6e8, plastic: 'bilinear', Et: 5e8, rate: 'jc', jc: [[3.24e8, 1.14e8, 0.42, 0.002, 1.34, 1, 925]], jcD: [[-0.77, 1.45, -0.47, 0, 1.6]], cp: 896, color: '#c3cacc' },
    { id: 'im-cu', name: 'Copper, annealed', rho: 8960, E: 1.24e11, nu: 0.34, Sy: 9e7, Su: 2.2e8, plastic: 'bilinear', Et: 1e8, rate: 'jc', jc: [[9e7, 2.92e8, 0.31, 0.025, 1.09, 1, 1356]], jcD: [[0.54, 4.89, -3.03, 0.014, 1.12]], cp: 383, color: '#c07a52' },
    { id: 'im-ti64', name: 'Titanium Ti-6Al-4V', rho: 4430, E: 1.138e11, nu: 0.342, Sy: 8.62e8, Su: 9.5e8, plastic: 'bilinear', Et: 1.25e9, rate: 'jc', jc: [[8.62e8, 3.31e8, 0.34, 0.012, 0.8, 1, 1878]], jcD: [[-0.09, 0.25, -0.5, 0.014, 3.87]], cp: 526, color: '#a2a49e' },
    { id: 'im-abs', name: 'ABS plastic', rho: 1050, E: 2.3e9, nu: 0.38, Sy: 4.2e7, Su: 4.5e7, plastic: 'bilinear', Et: 3e7, rate: 'none', failStrain: 0.35, cp: 1400, color: '#d9d5c7' },
    { id: 'im-pc', name: 'Polycarbonate', rho: 1200, E: 2.35e9, nu: 0.38, Sy: 6.2e7, Su: 6.8e7, plastic: 'bilinear', Et: 5e7, rate: 'none', failStrain: 0.9, cp: 1200, color: '#bcd0d8' },
    { id: 'im-rubber', name: 'Rubber', rho: 1100, E: 3e6, nu: 0.495, Sy: 0, Su: 1.5e7, hyper: 'mr2', hc: [[4e5], [1e5]], d1: 2e-8, cp: 1900, color: '#3b3d3f' },
    { id: 'im-foam', name: 'Packing foam', rho: 40, E: 5e6, nu: 0, Sy: 0, Su: 3e5, foam: [[0, 1.5e5], [0.4, 1.9e5], [0.6, 3e5], [0.7, 5e5], [0.8, 1.3e6], [0.9, 6e6]], foamCut: 2e5, cp: 1400, color: '#e8e3d3' }
  ];
  const num = (v, T) => TR.val(v && v.tab ? v : v, T || 295.15);
  function material(k, mat, isShell, notes) {
    const r = new Float64Array(64), set = (o) => { for (const q in o) r[P[q]] = o[q]; };
    let E = num(mat.E), nu = num(mat.nu);
    if (!(E > 0) || !(mat.rho > 0)) TR.fail(`“${mat.name}” needs a density and a Young’s modulus above zero.`, 'Set them in the material.');
    let kind = KIND.elastic;
    if (mat.ortho && mat.ortho.length) notes.add(`“${mat.name}” is treated as the same in every direction here.`);
    if (mat.hyper && mat.hyper !== 'none') {
      const c = (mat.hc || []).map((q) => +(Array.isArray(q) ? q[0] : q) || 0), h = mat.hyper;
      const C = h === 'neo' ? [c[0] / 2] : h === 'mr2' ? [c[0], c[1]] : h === 'mr5' ? c.slice(0, 5) : h === 'yeoh' ? [c[0], 0, c[1], 0, 0, c[2]] : [];
      const mu = h === 'ogden1' ? (c[0] * c[1]) / 2 : 2 * ((C[0] || 0) + (C[1] || 0));
      if (!(mu > 0)) TR.fail(`The rubber constants of “${mat.name}” give no stiffness.`, 'Check them in the material.');
      let kap = +mat.d1 > 0 ? 2 / mat.d1 : 100 * mu;
      if (kap > 400 * mu) { kap = 400 * mu; notes.add(`“${mat.name}” is made slightly more compressible so the time step stays practical.`); }
      nu = (3 * kap - 2 * mu) / (2 * (3 * kap + mu)); E = 2 * mu * (1 + nu);
      if (isShell) notes.add(`“${mat.name}” on a surface part uses its starting stiffness.`);
      else { kind = KIND.rubber; set({ C10: C[0] || 0, C01: C[1] || 0, C20: C[2] || 0, C11: C[3] || 0, C02: C[4] || 0, C30: C[5] || 0, KAP: kap, OGM: h === 'ogden1' ? c[0] : 0, OGA: h === 'ogden1' ? c[1] : 0 }); }
    }
    const G = E / (2 * (1 + nu)), K = E / (3 * (1 - 2 * Math.min(nu, 0.4995)));
    set({ E, NU: nu, RHO: +mat.rho, K, G, C: K + (4 * G) / 3, KIN: 1, EPSF: +mat.failStrain || 0, TROOM: 295.15, TMELT: 1800, EPS0: 1, HGF: 1 });
    const extra = { kind, curve: null, foam: null };
    const foam = mat.foam && mat.foam.length ? mat.foam.map((q) => [+q[0], +q[1]]) : null;
    if (foam && !isShell && kind === KIND.elastic) {
      extra.kind = KIND.foam; extra.foam = foam.sort((a, b) => a[0] - b[0]);
      const g = E / 2; set({ NU: 0, G: g, K: E / 3, C: E / 3 + (4 * g) / 3, CUT: +mat.foamCut || 0, HGF: 0.3 });
    } else if (kind === KIND.elastic && mat.rate === 'jc' && mat.jc && mat.jc[0]) {
      const j = mat.jc[0].map(Number), d = mat.jcD && mat.jcD[0] ? mat.jcD[0].map(Number) : null;
      if (!(j[0] > 0)) TR.fail(`“${mat.name}” has a Johnson-Cook strength without a yield value A.`, 'Fill in its row, or turn speed effects off.');
      extra.kind = KIND.jc;
      set({ A: j[0], B: j[1] || 0, N: j[2] || 1, JC: j[3] || 0, M: j[4] || 1, EPS0: j[5] || 1, TMELT: j[6] > 300 ? j[6] : 1800, SY: j[0], RCP: (+mat.rho || 0) * num(mat.cp), RATE: 1 });
      if (d) set({ D1: d[0] || 0, D2: d[1] || 0, D3: d[2] || 0, D4: d[3] || 0, D5: d[4] || 0, JCF: 1 });
    } else if (kind === KIND.elastic && mat.plastic && mat.plastic !== 'none') {
      extra.kind = KIND.j2;
      const cs = mat.rate === 'cs' && mat.csC > 0 && mat.csP > 0;
      if (cs) set({ CSC: +mat.csC, CSP: +mat.csP, RATE: 1 });
      if (mat.plastic === 'multi' && mat.curve && mat.curve.length) {
        const c = mat.curve.map((q) => [+q[0], +q[1]]).sort((a, b) => a[0] - b[0]);
        extra.curve = c; set({ SY: c[0][1], NCUR: c.length });
        if (mat.hard === 'kin') notes.add(`“${mat.name}” hardens evenly in all directions here; one-sided hardening needs a straight-line curve.`);
      } else {
        const Et = Math.min(+mat.Et || 0, 0.99 * E), H = (E * Et) / (E - Et);
        if (!(mat.Sy > 0)) TR.fail(`“${mat.name}” can yield but has no yield strength.`, 'Set it in the material, or turn plasticity off.');
        const kin = mat.hard === 'kin' && !cs && !isShell;
        if (mat.hard === 'kin' && !kin) notes.add(`“${mat.name}” hardens evenly in all directions here.`);
        set({ SY: +mat.Sy, HP: H, KIN: kin ? 0 : 1, LINEAR: cs ? 0 : 1 });
      }
      if (!(r[P.SY] > 0)) TR.fail(`“${mat.name}” can yield but has no yield strength.`, 'Set it in the material, or turn plasticity off.');
      set({ RCP: 0 });
    }
    r[P.KIND] = extra.kind;
    if (extra.curve) r[P.CUR] = k.f8(extra.curve.flat());
    if (extra.foam) { r[P.NFOAM] = extra.foam.length; r[P.FOAM] = k.f8(extra.foam.flat()); }
    return { r, kind: extra.kind, E, nu, rho: +mat.rho, G, K, name: mat.name, yields: extra.kind === KIND.j2 || extra.kind === KIND.jc, fails: +mat.failStrain > 0 || r[P.JCF] > 0 };
  }

  /* ================= element conversion ================= */
  /* tet10 -> 8 tet4: four corners and an inner octahedron cut along its shortest diagonal */
  const TET8 = (() => {
    const R = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1], [0.5, 0, 0], [0.5, 0.5, 0], [0, 0.5, 0], [0, 0, 0.5], [0.5, 0, 0.5], [0, 0.5, 0.5]];
    const right = (t) => (V.dot(V.cross(V.sub(R[t[1]], R[t[0]]), V.sub(R[t[2]], R[t[0]])), V.sub(R[t[3]], R[t[0]])) > 0 ? t : [t[1], t[0], t[2], t[3]]);
    const cut = (a, b, ring) => ring.map((r, i) => right([a, b, r, ring[(i + 1) % 4]]));
    const corners = [[0, 4, 6, 7], [4, 1, 5, 8], [6, 5, 2, 9], [7, 8, 9, 3]].map(right);
    return [[4, 9, [5, 6, 7, 8]], [5, 7, [4, 6, 9, 8]], [6, 8, [4, 5, 9, 7]]].map(([a, b, r]) => ({ a, b, tets: [...corners, ...cut(a, b, r)] }));
  })();
  const PRISM = [[0, 1, 2, 3, 4, 5], [1, 2, 0, 4, 5, 3], [2, 0, 1, 5, 3, 4], [3, 5, 4, 0, 2, 1], [4, 3, 5, 1, 0, 2], [5, 4, 3, 2, 1, 0]];

  const hexVolume = (X, c, o) => {
    const m = (i, s) => { let v = 0; for (let k = 0; k < 8; k++) v += s[k] * X[3 * c[o + k] + i]; return v / 8; };
    const S = [[-1, 1, 1, -1, -1, 1, 1, -1], [-1, -1, 1, 1, -1, -1, 1, 1], [-1, -1, -1, -1, 1, 1, 1, 1], [1, 1, -1, -1, -1, -1, 1, 1], [1, -1, -1, 1, -1, 1, 1, -1], [1, -1, 1, -1, 1, -1, 1, -1]].map((s) => [m(0, s), m(1, s), m(2, s)]);
    const [a, b, c3, g1, g2, g3] = S, t = (p, q, r) => V.dot(p, V.cross(q, r));
    return 8 * (t(a, b, c3) + (t(g2, g1, c3) + t(g3, b, g1) + t(a, g3, g2)) / 3);
  };
  const tetVolume = (X, a, b, c, d) => {
    const ax = X[3 * b] - X[3 * a], ay = X[3 * b + 1] - X[3 * a + 1], az = X[3 * b + 2] - X[3 * a + 2], bx = X[3 * c] - X[3 * a], by = X[3 * c + 1] - X[3 * a + 1], bz = X[3 * c + 2] - X[3 * a + 2], cx = X[3 * d] - X[3 * a], cy = X[3 * d + 1] - X[3 * a + 1], cz = X[3 * d + 2] - X[3 * a + 2];
    return (ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)) / 6;
  };

  /* Splits the mesh into the kernel's elements. Each solver block remembers which mesh elements it came from. */
  function convert(doc, mesh, parts, set) {
    const X = Float64Array.from(mesh.X), out = [], mids = [], notes = new Set();
    for (const b of mesh.blocks) {
      const pi = parts.findIndex((p) => p.id === b.part);
      if (pi < 0) continue;
      if (b.flat) TR.fail('Impact works on solids, surfaces and beams in 3D, not on flat 2D sections.', `Set “${parts[pi].name}” to “Shell in 3D”, or model a slice as a solid.`);
      const E = TR.ET[b.type], ne = b.ne, npe = E.npe, c = b.conn, nk = E.nc, B = { block: b, part: pi, ne, conn: c, per: 1 };
      if (E.order === 2 && nk !== 4) for (let e = 0; e < ne; e++) E.edges.forEach(([p, q], i) => mids.push(c[e * npe + nk + i], c[e * npe + p], c[e * npe + q]));
      const corners = (n) => { if (npe === n) return Int32Array.from(c); const o = new Int32Array(ne * n); for (let e = 0; e < ne; e++) for (let k = 0; k < n; k++) o[e * n + k] = c[e * npe + k]; return o; };
      if (E.order === 2 && nk !== 4) notes.add('Mid-side nodes of bricks and wedges follow the corners in an impact run.');
      if (nk === 8) { B.type = set.hexForm === 'full' ? 'hex8' : 'hex1'; B.npe = 8; B.conn = corners(8); }
      else if (b.type === 'tet4') { B.type = 'tet4'; B.npe = 4; B.conn = corners(4); }
      else if (b.type === 'tet10') {
        B.type = 'tet4'; B.npe = 4; B.per = 8; B.conn = new Int32Array(32 * ne); B.cut = new Uint8Array(ne);
        for (let e = 0; e < ne; e++) {
          const d = TET8.map((t) => { const p = 3 * c[e * 10 + t.a], q = 3 * c[e * 10 + t.b]; return (X[p] - X[q]) ** 2 + (X[p + 1] - X[q + 1]) ** 2 + (X[p + 2] - X[q + 2]) ** 2; }), w = d[0] <= d[1] && d[0] <= d[2] ? 0 : d[1] <= d[2] ? 1 : 2;
          B.cut[e] = w;
          TET8[w].tets.forEach((t, i) => t.forEach((n, j) => { B.conn[32 * e + 4 * i + j] = c[e * 10 + n]; }));
        }
      } else if (nk === 6 || nk === 5) {
        B.type = 'tet4'; B.npe = 4; B.per = nk === 6 ? 3 : 2; B.conn = new Int32Array(ne * 4 * B.per);
        for (let e = 0; e < ne; e++) {
          const n = (i) => c[e * npe + i]; let T;
          if (nk === 6) { // cut every shared face the same way from both sides: through its lowest node number
            let m = 0; for (let i = 1; i < 6; i++) if (n(i) < n(m)) m = i;
            const v = PRISM[m].map(n);
            T = Math.min(v[1], v[5]) < Math.min(v[2], v[4]) ? [[v[0], v[1], v[2], v[5]], [v[0], v[1], v[5], v[4]], [v[0], v[4], v[5], v[3]]] : [[v[0], v[1], v[2], v[4]], [v[0], v[4], v[2], v[5]], [v[0], v[4], v[5], v[3]]];
          } else T = Math.min(n(0), n(2)) < Math.min(n(1), n(3)) ? [[n(0), n(1), n(2), n(4)], [n(0), n(2), n(3), n(4)]] : [[n(0), n(1), n(3), n(4)], [n(1), n(2), n(3), n(4)]];
          T.forEach((t, i) => { if (tetVolume(X, ...t) < 0) t = [t[1], t[0], t[2], t[3]]; B.conn.set(t, 4 * (e * B.per + i)); });
        }
      } else if (E.shell) { B.type = nk === 4 ? 'shl4' : 'shl3'; B.npe = nk; B.conn = corners(nk); }
      else if (E.beam) { B.type = 'beam'; B.npe = 2; }
      else TR.fail(`Impact can’t use ${b.type} elements.`, 'Mesh the parts as solids, shells or beams.');
      B.n = B.ne * B.per;
      out.push(B);
    }
    if (!out.length) TR.fail('There is nothing to run: no part has a mesh.', 'Make the mesh first.');
    return { X, blocks: out, mids: Int32Array.from(mids), notes };
  }

  /* section fibres for beams: [y, z, area] and the resultants */
  function beamSection(part) {
    const d = (part.dims && part.dims[0] ? part.dims.map((q) => (Array.isArray(q) ? +q[0] : +q)) : [0.01]), row = Array.isArray(part.dims && part.dims[0]) && part.dims[0].length > 1 ? part.dims[0].map(Number) : d, f = [], box = (y0, y1, z0, z1, ny, nz) => { for (let i = 0; i < ny; i++) for (let j = 0; j < nz; j++) f.push([y0 + ((y1 - y0) * (i + 0.5)) / ny, z0 + ((z1 - z0) * (j + 0.5)) / nz, ((y1 - y0) * (z1 - z0)) / (ny * nz)]); };
    const [a, b, c, e] = row, ring = (r0, r1, nr) => { for (let i = 0; i < nr; i++) { const p = r0 + ((r1 - r0) * i) / nr, q = r0 + ((r1 - r0) * (i + 1)) / nr, A = (Math.PI * (q * q - p * p)) / 8, r = Math.sqrt((p * p + q * q) / 2); for (let k = 0; k < 8; k++) { const t = ((k + 0.5) * Math.PI) / 4; f.push([r * Math.cos(t), r * Math.sin(t), A]); } } };
    let J = 0;
    switch (part.sec) {
      case 'pipe': ring(Math.max(a - b, 0), a, 2); J = (Math.PI * (a ** 4 - Math.max(a - b, 0) ** 4)) / 2; break;
      case 'rect': { box(-a / 2, a / 2, -b / 2, b / 2, 5, 5); const l = Math.max(a, b), s = Math.min(a, b); J = l * s ** 3 * (1 / 3 - 0.21 * (s / l) * (1 - s ** 4 / (12 * l ** 4))); break; }
      case 'box': box(-a / 2, a / 2, b / 2 - c, b / 2, 5, 1); box(-a / 2, a / 2, -b / 2, c - b / 2, 5, 1); box(-a / 2, c - a / 2, c - b / 2, b / 2 - c, 1, 5); box(a / 2 - c, a / 2, c - b / 2, b / 2 - c, 1, 5); J = (2 * c * (a - c) ** 2 * (b - c) ** 2) / (a + b - 2 * c); break;
      case 'I': box(-a / 2, a / 2, b / 2 - e, b / 2, 5, 1); box(-a / 2, a / 2, -b / 2, e - b / 2, 5, 1); box(-c / 2, c / 2, e - b / 2, b / 2 - e, 1, 5); J = (2 * a * e ** 3 + (b - 2 * e) * c ** 3) / 3; break;
      case 'C': box(0, a, b / 2 - e, b / 2, 5, 1); box(0, a, -b / 2, e - b / 2, 5, 1); box(0, c, e - b / 2, b / 2 - e, 1, 5); J = (2 * a * e ** 3 + (b - 2 * e) * c ** 3) / 3; break;
      case 'T': box(-a / 2, a / 2, b - e, b, 5, 1); box(-c / 2, c / 2, 0, b - e, 1, 5); J = (a * e ** 3 + (b - e) * c ** 3) / 3; break;
      case 'L': box(0, a, 0, c, 5, 1); box(0, c, c, b, 1, 5); J = ((a + b - c) * c ** 3) / 3; break;
      case 'user': { const [A, Iy, Iz, j] = row, y = Math.sqrt(Iz / A), z = Math.sqrt(Iy / A); for (const s of [-1, 1]) for (const t of [-1, 1]) f.push([s * y, t * z, A / 4]); J = j; break; }
      default: ring(0, a, 3); J = (Math.PI * a ** 4) / 2;
    }
    let A = 0, y = 0, z = 0, Iy = 0, Iz = 0;
    for (const q of f) { A += q[2]; y += q[2] * q[0]; z += q[2] * q[1]; }
    y /= A; z /= A;
    for (const q of f) { q[0] -= y; q[1] -= z; Iy += q[2] * q[1] * q[1]; Iz += q[2] * q[0] * q[0]; }
    if (!(A > 0)) TR.fail(`“${part.name}” has a beam section with no area.`, 'Set the section sizes.');
    return { A, Iy, Iz, J: J || Iy + Iz, fib: f, r: Math.sqrt(A / Math.PI) };
  }

  /* every face of every element, shared ones found by sorting their node numbers into a hash table */
  function buildFaces(X, blocks, total, thick) {
    const cap = blocks.reduce((s, b) => s + b.n * (b.npe === 8 ? 6 : b.type === 'tet4' ? 4 : b.type === 'beam' ? 0 : 1), 0);
    const FN = new Int32Array(4 * cap), FA = new Int32Array(cap), FB = new Int32Array(cap).fill(-1), FP = new Int32Array(cap), FT = new Float64Array(cap), FD = new Float64Array(cap), ST = new Uint8Array(cap), key = new Int32Array(4 * cap);
    const EP = new Int32Array(total + 1), EL = new Int32Array(cap);
    let size = 1024; while (size < 2 * cap) size *= 2;
    const table = new Int32Array(size).fill(-1), k4 = [0, 0, 0, 0];
    let nf = 0, at = 0, g = 0;
    const face = (q, e, part, dep, shell, half) => {
      for (let i = 0; i < 4; i++) { let v = q[i], j = i; while (j > 0 && k4[j - 1] > v) { k4[j] = k4[j - 1]; j--; } k4[j] = v; }
      if (!shell) {
        let h = (Math.imul(k4[0], 73856093) ^ Math.imul(k4[1], 19349663) ^ Math.imul(k4[2], 83492791) ^ Math.imul(k4[3], 39916801)) & (size - 1), f;
        while ((f = table[h]) >= 0) { if (key[4 * f] === k4[0] && key[4 * f + 1] === k4[1] && key[4 * f + 2] === k4[2] && key[4 * f + 3] === k4[3]) break; h = (h + 1) & (size - 1); }
        if (f >= 0) { if (FB[f] < 0) { FB[f] = e; ST[f] = 0; FD[f] = Math.min(FD[f], dep); EL[at++] = f; } return; }
        table[h] = nf;
      }
      for (let i = 0; i < 4; i++) { FN[4 * nf + i] = q[i]; key[4 * nf + i] = k4[i]; }
      FA[nf] = e; FP[nf] = part; FD[nf] = dep; FT[nf] = half; ST[nf] = shell ? 3 : 1; EL[at++] = nf++;
    };
    const area = (q) => { const a = [0, 1, 2].map((i) => X[3 * q[2] + i] - X[3 * q[0] + i]), b = [0, 1, 2].map((i) => X[3 * q[3] + i] - X[3 * q[1] + i]); return 0.5 * V.len(V.cross(a, b)); };
    const H = TR.ET.hex8.faces, T = TR.ET.tet4.faces;
    for (const b of blocks) for (let e = 0; e < b.n + (b.n & 1); e++, g++) {
      EP[g] = at; if (e >= b.n) continue;
      const o = e * b.npe, c = b.conn;
      if (b.npe === 8) for (const f of H) { const q = [c[o + f[0]], c[o + f[1]], c[o + f[2]], c[o + f[3]]]; face(q, g, b.part, b.V0[e] / area(q), false, 0); }
      else if (b.type === 'tet4') for (const f of T) { const q = [c[o + f[0]], c[o + f[1]], c[o + f[2]], c[o + f[2]]]; face(q, g, b.part, (1.8 * b.V0[e]) / area(q), false, 0); }
      else if (b.type !== 'beam') { const q = [c[o], c[o + 1], c[o + 2], c[o + (b.npe === 4 ? 3 : 2)]], t = thick[b.part]; let m = 1e30; for (let i = 0; i < b.npe; i++) { const p = c[o + i], r = c[o + ((i + 1) % b.npe)]; m = Math.min(m, Math.hypot(X[3 * p] - X[3 * r], X[3 * p + 1] - X[3 * r + 1], X[3 * p + 2] - X[3 * r + 2])); } face(q, g, b.part, t, true, Math.min(t / 2, 0.4 * m)); }
    }
    EP[g] = at;
    return { nf, FN: FN.subarray(0, 4 * nf), FA: FA.subarray(0, nf), FB: FB.subarray(0, nf), FP: FP.subarray(0, nf), FT: FT.subarray(0, nf), FD: FD.subarray(0, nf), ST: ST.subarray(0, nf), EP, EL: EL.subarray(0, at) };
  }

  /* symmetric 3x3 inverse */
  const inv3 = (m) => { const [a, b, c, d, e, f, g, h, i] = m, D_ = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g); return [(e * i - f * h) / D_, (c * h - b * i) / D_, (b * f - c * e) / D_, (f * g - d * i) / D_, (a * i - c * g) / D_, (c * d - a * f) / D_, (d * h - e * g) / D_, (b * g - a * h) / D_, (a * e - b * d) / D_]; };

  /* forces on nodes that add up to a given force and moment about a point (weights w) */
  function spreadWrench(X, nodes, w, F, M, at) {
    let W = 0; const c = [0, 0, 0]; nodes.forEach((n, k) => { W += w[k]; for (let i = 0; i < 3; i++) c[i] += w[k] * X[3 * n + i]; }); for (let i = 0; i < 3; i++) c[i] /= W;
    const p = at || c, T = V.add(M, V.cross(V.sub(p, c), F)), J = [0, 0, 0, 0, 0, 0, 0, 0, 0]; let tr = 0;
    nodes.forEach((n, k) => { const r = [X[3 * n] - c[0], X[3 * n + 1] - c[1], X[3 * n + 2] - c[2]], l = V.dot(r, r); tr += w[k] * l; for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) J[3 * i + j] += w[k] * ((i === j ? l : 0) - r[i] * r[j]); });
    let q = [0, 0, 0];
    if (V.len(T) > 0 && tr > 0) { for (let i = 0; i < 3; i++) J[4 * i] += 1e-9 * tr; q = TR.mv(inv3(J), T); }
    return nodes.map((n, k) => { const r = [X[3 * n] - c[0], X[3 * n + 1] - c[1], X[3 * n + 2] - c[2]], t = V.cross(q, r); return [0, 1, 2].map((i) => w[k] * (F[i] / W + t[i])); });
  }

  /* ================= putting the model into the kernel ================= */
  X6.build = async function (doc, geom, mesh, analysis, ctx) {
    const set = Object.assign(TR.schema.defaults(TR.schema.analysis.explicit), analysis.set), tEnd = +set.tEnd;
    if (!(tEnd > 0)) TR.fail('The end time must be above zero.', 'Impacts usually last a few milliseconds.');
    const warnings = new Set(), log = [], live = (l) => (l || []).filter((o) => !o.off), parts = doc.parts.filter((p) => !p.suppressed && mesh.blocks.some((b) => b.part === p.id));
    const pIdx = Object.fromEntries(parts.map((p, i) => [p.id, i])), rigid = parts.map((p) => p.stiffness === 'rigid');
    const conv = convert(doc, mesh, parts, set), X = conv.X, nn = mesh.nn, blocks = conv.blocks;
    conv.notes.forEach((t) => log.push(t));
    const k = await kernel(), notes = new Set();
    const mats = parts.map((p) => {
      const m = doc.materials.find((q) => q.id === p.mat) || doc.materials[0], shell = p.kind === 'surface' || blocks.some((b) => b.part === pIdx[p.id] && /shl|beam/.test(b.type));
      return material(k, m, shell, notes);
    });
    const thick = parts.map((p) => +p.thick || 0.001);

    /* ---- element volumes, masses, nodes ---- */
    let total = 0;
    const m = new Float64Array(nn), Ir = new Float64Array(nn), nodePart = new Int32Array(nn).fill(-1), nodeLive = new Int32Array(nn), nodeT = new Float64Array(nn), lonely = new Uint8Array(nn), used = new Uint8Array(nn);
    let rot = false, badVol = 0;
    for (const b of blocks) {
      const M = mats[b.part], n = b.n, c = b.conn;
      b.e0 = total; total += n + (n & 1);                      // a lone last element gets an empty partner
      b.V0 = new Float64Array(n + 1); b.me = new Float64Array(n + 1).fill(1);
      if (b.type === 'beam') b.sec = beamSection(parts[b.part]);
      for (let e = 0; e < n; e++) {
        const o = e * b.npe; let v;
        if (b.npe === 8) v = hexVolume(X, c, o);
        else if (b.type === 'tet4') v = tetVolume(X, c[o], c[o + 1], c[o + 2], c[o + 3]);
        else if (b.type === 'beam') { const L = Math.hypot(X[3 * c[o]] - X[3 * c[o + 1]], X[3 * c[o] + 1] - X[3 * c[o + 1] + 1], X[3 * c[o] + 2] - X[3 * c[o + 1] + 2]); v = L * b.sec.A; const a = b.sec, al = Math.min((3 * Math.max(a.Iy, a.Iz)) / a.A, (L * L) / 10) + a.J / a.A; for (let i = 0; i < 2; i++) { Ir[c[o + i]] += 0.5 * M.rho * v * al; nodeT[c[o + i]] = a.r; lonely[c[o + i]] = 8; } rot = true; }
        else {
          const q = b.npe === 4 ? [0, 1, 2, 3] : [0, 1, 2, 2], a = [0, 1, 2].map((i) => X[3 * c[o + q[2]] + i] - X[3 * c[o] + i]), d = [0, 1, 2].map((i) => X[3 * c[o + q[3]] + i] - X[3 * c[o + 1] + i]), A = 0.5 * V.len(V.cross(a, d)), t = thick[b.part];
          v = A * t; for (let i = 0; i < b.npe; i++) { Ir[c[o + i]] += ((M.rho * v) / b.npe) * Math.max((t * t) / 12, A / (b.npe === 4 ? 8 : 6)); nodeT[c[o + i]] = t / 2; } rot = true;
        }
        if (!(v > 0)) badVol++;
        b.V0[e] = v; b.me[e] = M.rho * v;
        for (let i = 0; i < b.npe; i++) { m[c[o + i]] += b.me[e] / b.npe; if (!(nodePart[c[o + i]] >= 0 && rigid[nodePart[c[o + i]]])) nodePart[c[o + i]] = b.part; nodeLive[c[o + i]]++; used[c[o + i]] = 1; }
      }
      b.V0[n] = 1;
    }
    if (badVol) TR.fail(`${badVol} element${badVol > 1 ? 's are' : ' is'} inside out or flat, so an impact run can’t start.`, 'Refine the mesh or change the meshing method.');
    const connAll = blocks.map((b) => { const c = new Int32Array(b.npe * (b.n + (b.n & 1))); c.set(b.conn); if (b.n & 1) c.copyWithin(b.npe * b.n, b.npe * (b.n - 1), b.npe * b.n); return c; });
    const F = buildFaces(X, blocks, total, thick), alive = new Uint8Array(total);
    for (const b of blocks) alive.fill(1, b.e0, b.e0 + b.n);

    /* ---- point masses, before anything reads the mass ---- */
    const pick = (scope) => TR.mesh.pick(doc, geom, mesh, scope), solid = (list) => Array.from(list).filter((n) => used[n]);
    const partSolved = (scope) => scope && (scope.kind !== 'body' || scope.items.length);
    const facetsOf = (p) => p.facets.flatMap((g) => { const E = { tri3: 3, tri6: 3, quad4: 4, quad8: 4 }[g.type]; if (!E) return []; const npe = { tri3: 3, tri6: 6, quad4: 4, quad8: 8 }[g.type], o = []; for (let i = 0; i < g.n; i++) { const c = g.conn.subarray(i * npe, i * npe + npe); if (g.type === 'tri6') for (const t of [[0, 3, 5], [3, 1, 4], [5, 4, 2], [3, 4, 5]]) o.push({ q: [c[t[0]], c[t[1]], c[t[2]], c[t[2]]], e: g.elem[i] }); else o.push({ q: E === 3 ? [c[0], c[1], c[2], c[2]] : [c[0], c[1], c[2], c[3]], e: g.elem[i] }); } return o; });
    const fArea = (q) => { const a = [0, 1, 2].map((i) => X[3 * q[2] + i] - X[3 * q[0] + i]), b = [0, 1, 2].map((i) => X[3 * q[3] + i] - X[3 * q[1] + i]); return V.mul(V.cross(a, b), 0.5); };
    /* share of a face, edge, vertex or body that each node stands for */
    function weights(scope) {
      const p = pick(scope), w = new Map(), add = (n, v) => { if (used[n]) w.set(n, (w.get(n) || 0) + v); };
      const fs = facetsOf(p);
      if (fs.length) for (const f of fs) { const A = V.len(fArea(f.q)), tri = f.q[2] === f.q[3]; for (let i = 0; i < (tri ? 3 : 4); i++) add(f.q[i], A / (tri ? 3 : 4)); }
      else if (p.lines.length) for (const l of p.lines) for (let i = 0; i < l.n; i++) { const a = l.conn[i * l.npl], b = l.conn[i * l.npl + 1], L = Math.hypot(X[3 * a] - X[3 * b], X[3 * a + 1] - X[3 * b + 1], X[3 * a + 2] - X[3 * b + 2]); if (l.npl === 3 && used[l.conn[i * 3 + 2]]) { add(a, L / 4); add(b, L / 4); add(l.conn[i * 3 + 2], L / 2); } else { add(a, L / 2); add(b, L / 2); } }
      else if (p.elems) for (const n of p.nodes) add(n, m[n]);
      else for (const n of p.nodes) add(n, 1);
      return { nodes: [...w.keys()], w: [...w.values()], fs, p };
    }
    let added = 0;
    for (const c of live(doc.connections)) if (c.kind === 'pointMass' && c.a) {
      const s = weights(c.a), W = s.w.reduce((a, b) => a + b, 0);
      if (!W) continue;
      s.nodes.forEach((n, i) => { m[n] += (c.m * s.w[i]) / W; if (Ir[n]) Ir[n] *= 1; }); added += +c.m || 0;
      if (c.Ix || c.Iy || c.Iz) warnings.add(`The rotational inertia of “${c.name}” is left out in an impact run.`);
    }

    /* ---- time tables ---- */
    const tabs = [], tabOf = new Map();
    const table = (rows) => { tabs.push(rows); return tabs.length - 1; };
    const isT = (v) => v != null && typeof v === 'object';
    /* returns [table index, factor]: constants act at full size from the start */
    function timed(v, x) {
      if (!isT(v)) return [-1, +v || 0];
      if (v.tab) { const key = JSON.stringify(v.tab); if (!tabOf.has(key)) tabOf.set(key, table(v.tab.map((r) => [+r[0], +r[1]]).sort((a, b) => a[0] - b[0]))); return [tabOf.get(key), 1]; }
      const spatial = TR.isSpatial(v), varies = /\b(t|time)\b/.test(v.fn), p = x || [0, 0, 0];
      if (!varies) return [-1, TR.val(v, 0, ...p)];
      const key = v.fn + (spatial ? p.map((q) => q.toPrecision(6)).join() : '');
      if (!tabOf.has(key)) { const n = spatial ? 100 : 1000; tabOf.set(key, table(Array.from({ length: n + 1 }, (_, i) => [(tEnd * i) / n, TR.val(v, (tEnd * i) / n, ...p)]))); }
      return [tabOf.get(key), 1];
    }

    /* ---- supports, motion and loads ---- */
    const con = [], loadsN = [], press = [], walls = [], wallInfo = [], grav = [0, 0, 0], reactName = [], v = new Float64Array(3 * nn), w0 = new Float64Array(3 * nn), hold = parts.map(() => ({ t: 0, r: 0, tab: [-1, -1, -1] })), touched = new Uint8Array(nn), drive = [];
    const isRig = (n) => rigid[nodePart[n]];
    for (let n = 0; n < nn; n++) if (used[n]) for (let i = 0; i < 3; i++) v[3 * n + i] = +((set.v0 || [])[i] || 0);
    const constrain = (n, dir, tab, scale, spin, id) => { con.push([n, tab, spin ? 1 : 0, id, dir[0], dir[1], dir[2], scale]); touched[n] = 1; };
    /* what holding these nodes does to a rigid part */
    const rigidHold = (nodes, axes, tab, id, name) => {
      const by = new Map(); nodes.forEach((n) => { if (isRig(n)) { const p = nodePart[n]; by.set(p, (by.get(p) || []).concat(n)); } });
      for (const [p, ns] of by) {
        axes.forEach((a, i) => { if (a) { hold[p].t |= 1 << i; if (tab && tab[i] >= 0) hold[p].tab[i] = tab[i]; } });
        let spread = 0; for (const n of ns) spread = Math.max(spread, Math.hypot(X[3 * n] - X[3 * ns[0]], X[3 * n + 1] - X[3 * ns[0] + 1], X[3 * n + 2] - X[3 * ns[0] + 2]));
        if (ns.length > 2 && spread > 0 && axes.every((a) => a)) hold[p].r = 7;
        else if (ns.length > 2 && spread > 0) { for (let i = 0; i < 3; i++) if (axes[(i + 1) % 3] || axes[(i + 2) % 3]) hold[p].r |= 1 << i; }
      }
    };
    const U = [[1, 0, 0], [0, 1, 0], [0, 0, 1]], empty = (l) => { warnings.add(`“${l.name}” has nothing picked, so it was skipped.`); };
    const LOAD = {
      fixed(l, id) { const ns = solid(pick(l.scope).nodes); rigidHold(ns, [1, 1, 1], null, id); for (const n of ns) if (!isRig(n)) { for (const d of U) { constrain(n, d, -1, 0, 0, id); if (Ir[n]) constrain(n, d, -1, 0, 1, id); } } },
      simpleSup(l, id) { const ns = solid(pick(l.scope).nodes); rigidHold(ns, [1, 1, 1], null, id); for (const n of ns) if (!isRig(n)) for (const d of U) constrain(n, d, -1, 0, 0, id); },
      fixedRot(l, id) { for (const n of solid(pick(l.scope).nodes)) if (Ir[n]) ['rx', 'ry', 'rz'].forEach((q, i) => { if (l[q]) constrain(n, U[i], -1, 0, 1, id); }); },
      disp(l, id) {
        const cs = TR.csys(doc, l.cs), ns = solid(pick(l.scope).nodes), R = cs.R, val = [l.ux, l.uy, l.uz].map((q) => (q === '' || q == null ? null : q));
        const go = (n, dirs) => dirs.forEach((d, i) => {
          if (val[i] == null) return;
          const [t, f] = isT(val[i]) ? timed(val[i], [X[3 * n], X[3 * n + 1], X[3 * n + 2]]) : [val[i] ? rampOf(+val[i]) : -1, val[i] ? 1 : 0];
          constrain(n, d, t, t < 0 ? 0 : f, 0, id);
        });
        const rampOf = (d) => { const key = 'ramp' + d; if (!tabOf.has(key)) tabOf.set(key, table(Array.from({ length: 101 }, (_, i) => { const s = i / 100; return [tEnd * s, d * s]; }))); return tabOf.get(key); };
        const rn = ns.filter(isRig);
        if (rn.length) {
          if (Math.abs(R[0] - 1) + Math.abs(R[4] - 1) > 1e-6 || cs.type === 'cyl') warnings.add(`“${l.name}” moves a rigid part, so it acts along the global axes.`);
          rigidHold(rn, val.map((q) => q != null), val.map((q) => (q == null || q === 0 ? -1 : isT(q) ? timed(q)[0] : rampOf(+q))), id);
        }
        for (const n of ns) if (!isRig(n)) go(n, cs.type === 'cyl' ? cylAxes(cs, n) : [0, 1, 2].map((i) => [R[i], R[3 + i], R[6 + i]]));
        if (val.some((q) => q != null && q !== 0)) drive.push(id);
      },
      remoteDisp(l, id) { if ([l.rx, l.ry, l.rz].some((q) => q != null && q !== '' && q !== 0)) warnings.add(`The rotations of “${l.name}” are held at zero in an impact run.`); LOAD.disp(l, id); },
      frictionless(l, id) {
        const N = new Map(); for (const f of facetsOf(pick(l.scope))) { const a = fArea(f.q); for (const n of new Set(f.q)) { const s = N.get(n) || [0, 0, 0]; N.set(n, V.add(s, a)); } }
        rigidHold([...N.keys()], (() => { let a = [0, 0, 0]; N.forEach((q) => (a = V.add(a, q))); const u = V.unit(a); return u.map((q) => Math.abs(q) > 0.9); })(), null, id);
        N.forEach((a, n) => { if (used[n] && !isRig(n)) constrain(n, V.unit(a), -1, 0, 0, id); });
      },
      cylSup(l, id) {
        for (const it of (l.scope && l.scope.items) || []) {
          const g = geom && geom.parts.find((q) => q.id === it[0]), f = g && g.faces.find((q) => q.id === it[1]); if (!f || !f.axis) { warnings.add(`“${l.name}” needs a cylindrical face.`); continue; }
          const z = V.unit(f.axis.d), cs = { o: f.axis.o, R: null, z };
          for (const n of solid(pick({ kind: 'face', items: [it] }).nodes)) { if (isRig(n)) continue; const [r, t, a] = cylAxes(cs, n); if (l.radial === 'fixed') constrain(n, r, -1, 0, 0, id); if (l.tangential === 'fixed') constrain(n, t, -1, 0, 0, id); if (l.axial === 'fixed') constrain(n, a, -1, 0, 0, id); }
        }
      },
      force(l) {
        const s = weights(l.scope), W = s.w.reduce((a, b) => a + b, 0), R = TR.csys(doc, l.cs).R; if (!W) return empty(l);
        const line = l.kind === 'linePressure';
        s.nodes.forEach((n, i) => { const x = [X[3 * n], X[3 * n + 1], X[3 * n + 2]], share = line ? s.w[i] : s.w[i] / W; compVals(l, x).forEach(([t, f, d]) => { const D_ = TR.mv(R, d); loadsN.push([n, t, D_[0] * f * share, D_[1] * f * share, D_[2] * f * share]); }); });
      },
      linePressure(l) { LOAD.force(l); },
      remoteForce(l, id, moment) {
        const s = weights(l.scope), R = TR.csys(doc, l.cs).R; if (!s.nodes.length) return empty(l);
        for (const [t, f, d] of compVals(l, [0, 0, 0])) { const D_ = V.mul(TR.mv(R, d), f); spreadWrench(X, s.nodes, s.w, moment ? [0, 0, 0] : D_, moment ? D_ : [0, 0, 0], moment ? null : l.at).forEach((q, i) => loadsN.push([s.nodes[i], t, ...q])); }
      },
      moment(l, id) { LOAD.remoteForce(l, id, true); },
      pressure(l) {
        const dir = l.dirBy === 'vector' ? V.unit(l.dir || [0, 0, -1]) : [0, 0, 0];
        const cut = new Map(); blocks.forEach((b) => { if (b.per > 1) cut.set(b, 1); });
        for (const f of facetsOf(pick(l.scope))) { const q = f.q, c = [0, 1, 2].map((i) => (X[3 * q[0] + i] + X[3 * q[1] + i] + X[3 * q[2] + i] + X[3 * q[3] + i]) / 4), [t, s] = timed(l.p, c), own = solverElement(f.e); press.push([...q, t, own, s, ...dir]); }
      },
      gravity(l) { const d = V.unit(l.dir || [0, 0, -1]); for (let i = 0; i < 3; i++) grav[i] += d[i] * TR.g0; },
      accel(l) { const R = TR.csys(doc, l.cs).R; for (const [t, f, d] of compVals(l, [0, 0, 0])) { if (t >= 0) { warnings.add(`“${l.name}” changes with time. An impact run uses its value at the start.`); } const a = TR.mv(R, d), s = t < 0 ? f : f * tabs[t][0][1]; for (let i = 0; i < 3; i++) grav[i] -= a[i] * s; } },
      initVel(l) {
        const s = pick(l.scope), u = TR.loadVec(l, 0), w = +l.w || 0, c = [0, 0, 0]; let W = 0;
        const ns = solid(s.nodes);
        for (const n of ns) { W += m[n]; for (let i = 0; i < 3; i++) c[i] += m[n] * X[3 * n + i]; }
        const a = V.mul(V.unit(l.axis || [0, 0, 1]), w);
        for (const n of ns) { const r = [0, 1, 2].map((i) => X[3 * n + i] - c[i] / W), q = V.cross(a, r); for (let i = 0; i < 3; i++) { v[3 * n + i] = u[i] + q[i]; if (Ir[n]) w0[3 * n + i] = a[i]; } }
      },
      rigidWall(l) {
        const n = V.unit(l.dir || [0, 0, 1]), vv = l.motion === 'still' ? 0 : l.v, [t, f] = timed(vv);
        walls.push({ l, d: [...(l.p || [0, 0, 0]), ...n, ...V.mul(n, t < 0 ? f : tabs[t][0][1]), l.motion === 'mass' ? Math.max(+l.m || 0, 1e-9) : 0, l.mu == null ? 0.2 : +l.mu, 0, 0, 0, l.motion === 'speed' && t >= 0 ? t : -1, +l.size || 0, 0, 0] });
      }
    };
    const cylAxes = (cs, n) => { const z = cs.z || [cs.R[2], cs.R[5], cs.R[8]], p = V.sub([X[3 * n], X[3 * n + 1], X[3 * n + 2]], cs.o), r0 = V.sub(p, V.mul(z, V.dot(p, z))), r = V.len(r0) > 1e-9 ? V.unit(r0) : V.perp(z); return [r, V.cross(z, r), z]; };
    const compVals = (l, x) => (l.by === 'comp' ? ['x', 'y', 'z'].map((q, i) => [...timed(l[q], x), U[i]]).filter((q) => q[1] !== 0) : [[...timed(l.mag, x), V.unit(l.dir || [0, 0, -1])]]);
    const solverElement = (e) => { const b = blocks.find((q) => e >= q.block.e0 && e < q.block.e0 + q.block.ne); return b ? b.e0 + (e - b.block.e0) * b.per : -1; };
    for (const l of live(analysis.loads)) {
      const fn = LOAD[l.kind];
      if (!fn) { warnings.add(`“${l.name}” isn’t used in an impact run.`); continue; }
      if ('scope' in l && !partSolved(l.scope)) { empty(l); continue; }
      reactName.push(l.id); fn(l, reactName.length - 1);
    }

    /* ---- contact pairs and ties ---- */
    const np = parts.length, pairMu = new Float64Array(np * np).fill(set.auto ? +set.mu || 0 : -1), ties = [], slaveOf = new Map(), masters = new Set();
    const setPair = (a, b, mu) => { for (const p of a) for (const q of b) { pairMu[pIdx[p] * np + pIdx[q]] = mu; pairMu[pIdx[q] * np + pIdx[p]] = mu; } };
    for (let i = 0; i < np; i++) if (rigid[i]) pairMu[i * np + i] = -1;
    for (const c of live(doc.connections)) {
      if (c.kind !== 'contact' || !c.a || !c.b) continue;
      const A = pick(c.a), B = pick(c.b), pa = A.parts.filter((p) => p in pIdx), pb = B.parts.filter((p) => p in pIdx);
      if (!pa.length || !pb.length) continue;
      if (c.type === 'bonded' || c.type === 'nosep') { tie(c, A, B); setPair(pa, pb, -1); if (c.type === 'nosep') warnings.add(`“${c.name}” is glued in an impact run, so it can’t slide.`); }
      else setPair(pa, pb, c.type === 'frictionless' ? 0 : c.type === 'rough' ? 1e3 : +c.mu || 0);
    }
    function tie(c, A, B) {
      let fa = facetsOf(A), fb = facetsOf(B);
      if (!fb.length || (fa.length && solid(B.nodes).length > solid(A.nodes).length * 1.3)) { [A, B] = [B, A]; [fa, fb] = [fb, fa]; }  // the finer side follows the coarser one
      if (!fb.length) return void warnings.add(`“${c.name}” needs a face on at least one side, so it was skipped.`);
      const h = Math.sqrt(fb.reduce((s, f) => s + V.len(fArea(f.q)), 0) / fb.length), ext = Math.max(...A.parts.concat(B.parts).map((p) => (parts[pIdx[p]].kind === 'surface' ? thick[pIdx[p]] : 0)), 0), reach = +c.pinball > 0 ? +c.pinball : 0.35 * h + ext;
      /* master faces in a grid of cells */
      const cell = Math.max(1.2 * h, 2 * reach), grid = new Map(), key = (i, j, l) => i + ',' + j + ',' + l;
      fb.forEach((f, i) => { const lo = [0, 1, 2].map((d) => Math.floor((Math.min(...f.q.map((n) => X[3 * n + d])) - reach) / cell)), hi = [0, 1, 2].map((d) => Math.floor((Math.max(...f.q.map((n) => X[3 * n + d])) + reach) / cell)); for (let a = lo[0]; a <= hi[0]; a++) for (let b = lo[1]; b <= hi[1]; b++) for (let e = lo[2]; e <= hi[2]; e++) { const q = key(a, b, e); if (!grid.has(q)) grid.set(q, []); grid.get(q).push(i); } });
      let n0 = 0, missed = 0;
      for (const n of solid(A.nodes)) {
        const x = [X[3 * n], X[3 * n + 1], X[3 * n + 2]], list = grid.get(key(...x.map((q) => Math.floor(q / cell)))) || []; let best = null;
        for (const i of list) { const r = nearest(x, fb[i].q); if (r.out <= 1.05 && r.gap <= reach && (!best || r.gap + 0.1 * h * Math.max(0, r.out - 1) < best.gap)) best = { ...r, q: fb[i].q, e: fb[i].e }; }
        if (!best) { missed++; continue; }
        const mode = isRig(n) || best.q.some((q) => isRig(q) || slaveOf.has(q)) || masters.has(n) || slaveOf.has(n) || touched[n] ? 1 : 0;
        if (mode === 0) { slaveOf.set(n, 1); best.q.forEach((q) => masters.add(q)); }
        const off = [0, 1, 2].map((i) => x[i] - best.W.reduce((s, w, j) => s + w * X[3 * best.q[j] + i], 0));
        ties.push([n, ...best.q, mode, solverElement(best.e), ...best.W, ...off, 0]); n0++;
      }
      if (!n0) warnings.add(`“${c.name}” found nothing to glue within ${(reach * 1000).toPrecision(2)} mm.`);
      else log.push(`“${c.name}”: ${n0} nodes glued${missed ? `, ${missed} too far from the other side` : ''}.`);
    }
    function nearest(p, q) {
      const g = (n) => [X[3 * n], X[3 * n + 1], X[3 * n + 2]], a = g(q[0]), b = g(q[1]), c = g(q[2]), d = g(q[3]);
      if (q[2] === q[3]) { const u = V.sub(b, a), w = V.sub(c, a), r = V.sub(p, a), uu = V.dot(u, u), ww = V.dot(w, w), uw = V.dot(u, w), ru = V.dot(r, u), rw = V.dot(r, w), D_ = uu * ww - uw * uw; let s = (ww * ru - uw * rw) / D_, t = (uu * rw - uw * ru) / D_; const out = 1 - 2 * Math.min(1 - s - t, s, t); s = Math.max(0, Math.min(1, s)); t = Math.max(0, Math.min(1 - s, t)); const y = V.add(a, V.add(V.mul(u, s), V.mul(w, t))); return { out, gap: V.len(V.sub(p, y)), W: [1 - s - t, s, t, 0] }; }
      let r = 0, s = 0; const sh = () => [0.25 * (1 - r) * (1 - s), 0.25 * (1 + r) * (1 - s), 0.25 * (1 + r) * (1 + s), 0.25 * (1 - r) * (1 + s)], at = (W) => [0, 1, 2].map((i) => W[0] * a[i] + W[1] * b[i] + W[2] * c[i] + W[3] * d[i]);
      for (let it = 0; it < 6; it++) { const t1 = [0, 1, 2].map((i) => 0.25 * ((b[i] - a[i]) * (1 - s) + (c[i] - d[i]) * (1 + s))), t2 = [0, 1, 2].map((i) => 0.25 * ((d[i] - a[i]) * (1 - r) + (c[i] - b[i]) * (1 + r))), e = V.sub(p, at(sh())), A = V.dot(t1, t1), B = V.dot(t2, t2), C = V.dot(t1, t2), R = V.dot(e, t1), S = V.dot(e, t2), D_ = A * B - C * C; if (!(D_ > 0)) break; r += (B * R - C * S) / D_; s += (A * S - C * R) / D_; r = Math.max(-2, Math.min(2, r)); s = Math.max(-2, Math.min(2, s)); }
      const out = Math.max(Math.abs(r), Math.abs(s)); r = Math.max(-1, Math.min(1, r)); s = Math.max(-1, Math.min(1, s)); const W = sh(); return { out, gap: V.len(V.sub(p, at(W))), W };
    }

    /* ---- springs and joints ---- */
    const pts = [], spr = [], sprInfo = [];
    const point = (scope) => { const s = weights(scope), W = s.w.reduce((a, b) => a + b, 0); if (!W) return -2; pts.push({ n: s.nodes, w: s.w.map((q) => q / W) }); return pts.length - 1; };
    const where = (p) => { const c = [0, 0, 0]; pts[p].n.forEach((n, i) => { for (let j = 0; j < 3; j++) c[j] += pts[p].w[i] * X[3 * n + j]; }); return c; };
    for (const c of live(doc.connections)) {
      if (!['spring', 'joint', 'beamConn'].includes(c.kind)) continue;
      const a = c.ground ? -1 : c.a ? point(c.a) : -2, b = c.b ? point(c.b) : -2;
      if (a === -2 || b === -2) { warnings.add(`“${c.name}” is missing an end, so it was skipped.`); continue; }
      const xb = where(b), xa = a < 0 ? (c.kind === 'spring' ? (c.gp || [0, 0, 0]).map(Number) : xb) : where(a), r = V.sub(xb, xa);
      if (c.kind === 'spring') spr.push([a, b, 0, 0, +c.k || 0, +c.c || 0, +c.preload || 0, V.len(r), ...xa, 0, 0, 0, { tension: 1, compression: 2 }[c.works] || 0, 0, 0, 0, 0, 0]);
      else {
        if (c.kind === 'joint' && c.type !== 'spherical') warnings.add(`“${c.name}” keeps its two points together but leaves them free to turn in an impact run. Use bonded contact for a stiff joint.`);
        spr.push([a, b, 1, 7, 0, 0, 0, 0, ...xa, ...r, 0, 0, 0, 0, 0, 0]);
      }
      sprInfo.push(c);
    }

    /* ---- rigid parts ---- */
    const minv = new Float64Array(nn), mc = new Float64Array(nn), flag = new Uint8Array(nn), rbI = [], rbD = [], rbN = [], rbR = [], mass0 = Float64Array.from(m);
    for (let n = 0; n < nn; n++) { mc[n] = m[n]; flag[n] = (rigid[nodePart[n]] ? 1 : 0) | lonely[n]; }
    parts.forEach((p, i) => {
      if (!rigid[i]) return;
      const ns = []; let M = 0; const c = [0, 0, 0], P0 = [0, 0, 0], L = [0, 0, 0], J = [0, 0, 0, 0, 0, 0, 0, 0, 0];
      for (let n = 0; n < nn; n++) if (nodePart[n] === i) { ns.push(n); M += m[n]; for (let j = 0; j < 3; j++) { c[j] += m[n] * X[3 * n + j]; P0[j] += m[n] * v[3 * n + j]; } }
      for (let j = 0; j < 3; j++) { c[j] /= M; P0[j] /= M; }
      let size = 0;
      for (const n of ns) { const r = [0, 1, 2].map((j) => X[3 * n + j] - c[j]), l = V.dot(r, r), q = V.cross(r, [v[3 * n], v[3 * n + 1], v[3 * n + 2]]); size = Math.max(size, l); for (let a = 0; a < 3; a++) { L[a] += m[n] * q[a]; for (let b = 0; b < 3; b++) J[3 * a + b] += m[n] * ((a === b ? l : 0) - r[a] * r[b]); } }
      const tr = J[0] + J[4] + J[8]; for (let j = 0; j < 3; j++) J[4 * j] += 1e-6 * tr + 1e-30;
      const H = hold[i], Ji = inv3(J), w = TR.mv(Ji, L);
      rbI.push([rbN.length, ns.length, H.t, H.r, ...H.tab, i]);
      rbD.push([M, ...c, ...P0, ...L, 1, 0, 0, 0, ...Ji, ...w, 0, 0, 0, ...new Array(11).fill(0)]);
      for (const n of ns) { rbN.push(n); rbR.push(X[3 * n] - c[0], X[3 * n + 1] - c[1], X[3 * n + 2] - c[2]); }
      /* a contact node of a rigid part pushes with more than its own mass, but never with the whole body's */
      const Mi = H.t === 7 ? 1e3 * M : M / (1 + (M * size) / (Math.min(J[0], J[4], J[8]) || 1));
      for (const n of ns) mc[n] = Math.max(m[n], Math.sqrt(m[n] * Mi) * 0.5);
    });
    /* ---- tied nodes hand their mass to the face they follow ---- */
    for (const t of ties) if (t[5] === 0) { const n = t[0]; t[14] = m[n]; for (let j = 0; j < 4; j++) m[t[1 + j]] += t[7 + j] * m[n]; flag[n] |= 2; }
    for (const t of ties) if (t[5] === 0) m[t[0]] = 0;
    for (let n = 0; n < nn; n++) { if (!(flag[n] & 1) && m[n] > 0) { minv[n] = 1 / m[n]; mc[n] = m[n]; } }

    /* ---- tetrahedra share pressure through their nodes ---- */
    const tetK = new Float64Array(nn), tetN = [];
    for (const b of blocks) if (b.type === 'tet4' && !rigid[b.part]) { const M = mats[b.part], K = M.kind === KIND.rubber ? -M.r[P.KAP] : M.K; for (let i = 0; i < b.n * 4; i++) { const n = b.conn[i]; if (!tetK[n]) { tetK[n] = K; tetN.push(n); } } }

    /* ================= write it all ================= */
    const ip = {}, BI = [], hasContact = F.nf > 0 && pairMu.some((q) => q >= 0);
    const aliveP = k.u1(alive), failP = k.u1(total), freeP = k.u1(total), free = new Uint8Array(total);
    for (const b of blocks) if (b.npe === 8) for (let e = b.e0; e < b.e0 + b.n; e++) { let q = 0; for (let a = F.EP[e]; a < F.EP[e + 1]; a++) if (F.ST[F.EL[a]]) q++; free[e] = q; }
    k.B(freeP, total).set(free);
    const nip = Math.max(1, Math.min(5, set.nip | 0 || 5));
    blocks.forEach((b, i) => {
      const M = mats[b.part], n = b.n, n2 = (n + 1) >> 1, ext = M.kind === KIND.rubber ? 9 : M.r[P.KIN] < 1 ? 6 : 0, base = 10 + ext;
      b.nh = b.type === 'hex1' ? base + 14 : b.type === 'hex8' ? 8 * base + 2 : b.type === 'tet4' ? base + 2 : b.type === 'beam' ? 8 + 2 * b.sec.fib.length : 8 + 8 * nip;
      b.base = base; b.nip = nip;
      const pair = b.type !== 'beam';
      b.hist = k.f8(b.nh * (pair ? 2 * n2 : n));
      const h = k.F(b.hist, b.nh * (pair ? 2 * n2 : n)), put = (e, j, val) => { h[pair ? (e >> 1) * b.nh * 2 + 2 * j + (e & 1) : e * b.nh + j] = val; };
      const pointsN = b.type === 'hex8' ? 8 : 1;
      if (b.type === 'beam') { const up = V.unit(parts[b.part].up || [0, 0, 1]); for (let e = 0; e < n; e++) { const a = b.conn[2 * e], c = b.conn[2 * e + 1], x = V.unit([0, 1, 2].map((j) => X[3 * c + j] - X[3 * a + j])); let y = V.cross(up, x); if (V.len(y) < 1e-6) y = V.perp(x); y = V.unit(y); for (let j = 0; j < 3; j++) put(e, j, y[j]); } }
      else if (/shl/.test(b.type)) for (let e = 0; e < 2 * n2; e++) { put(e, 0, thick[b.part]); for (let q = 0; q < nip; q++) put(e, 8 + 8 * q + 6, 295.15); }
      else for (let e = 0; e < 2 * n2; e++) for (let q = 0; q < pointsN; q++) { put(e, q * base + 7, 295.15); if (M.kind === KIND.rubber) for (const j of [0, 4, 8]) put(e, q * base + 10 + j, 1); }
      b.meP = k.f8(b.me); b.w2P = k.f8(n + 1);
      const rec = new Array(BSIZE).fill(0);
      b.live = !rigid[b.part];
      Object.assign(rec, [TYPE[b.type], n, k.i4(connAll[i]), b.hist, b.nh, b.part, aliveP + b.e0, b.meP, k.f8(b.V0), b.part, nip, b.e0, freeP + b.e0, b.sec ? k.f8([b.sec.A, b.sec.Iy, b.sec.Iz, b.sec.J, ...b.sec.fib.flat()]) : 0, b.sec ? b.sec.fib.length : 0, failP + b.e0, b.w2P, b.npe]);
      if (b.live) BI.push(rec);
    });
    const en = new Int32Array(8 * total).fill(-1); blocks.forEach((b, i) => { for (let e = 0; e < b.n; e++) for (let j = 0; j < b.npe; j++) en[8 * (b.e0 + e) + j] = connAll[i][b.npe * e + j]; });
    const n3 = 3 * nn, flat = (rows, n, from) => { const o = new Float64Array(rows.length * n); rows.forEach((r, i) => { for (let j = 0; j < n; j++) o[i * n + j] = r[from + j]; }); return o; };
    const ints = {
      NN: nn, NB: BI.length, BI: k.i4(BI.flat()), MAT: k.f8(mats.reduce((a, q, i) => { a.set(q.r, 64 * i); return a; }, new Float64Array(64 * mats.length))),
      X: k.f8(X), V: k.f8(v), VO: k.f8(v), FI: k.f8(n3), FC: k.f8(n3), FE: k.f8(n3), MASS: k.f8(m), MINV: k.f8(minv), MC: k.f8(mc), NODEFLAG: k.u1(flag), NODELIVE: k.i4(nodeLive),
      W: rot ? k.f8(w0) : 0, MOM: rot ? k.f8(n3) : 0, IR: rot ? k.f8(Ir) : 0, IRINV: rot ? k.f8(Ir.map((q, i) => (q > 0 && !(flag[i] & 1) ? 1 / q : 0))) : 0, ROT: rot ? k.f8(n3) : 0,
      NCON: con.length, CONI: k.i4(con.flatMap((c) => c.slice(0, 4))), CONN: k.f8(con.flatMap((c) => c.slice(4))), REACT: k.f8(3 * Math.max(1, reactName.length)),
      NLOAD: loadsN.length, LOADI: k.i4(loadsN.sort((a, b) => a[1] - b[1]).flatMap((q) => [q[0], q[1]])), LOADD: k.f8(flat(loadsN, 3, 2)),
      NPRESS: press.length, PRESSI: k.i4(press.sort((a, b) => a[4] - b[4]).flatMap((q) => q.slice(0, 6))), PRESSD: k.f8(flat(press, 4, 6)),
      NRB: rbI.length, RBI: k.i4(rbI.flat()), RBD: k.f8(rbD.flat()), RBN: k.i4(rbN), RV: k.f8(rbR),
      NTIE: ties.length, TIEI: k.i4(ties.flatMap((t) => t.slice(0, 7))), TIED: k.f8(flat(ties, 8, 7)),
      NPT: pts.length, PTI: 0, PTD: 0, NSPR: spr.length, SPRI: k.i4(spr.flatMap((s) => s.slice(0, 4))), SPRD: k.f8(flat(spr, 16, 4)),
      NF: F.nf, FN: k.i4(F.FN), FA: k.i4(F.FA), FB: k.i4(F.FB), FPART: k.i4(F.FP), FT: k.f8(F.FT), FDEP: k.f8(F.FD), FST: k.u1(F.ST), EFP: k.i4(F.EP), EFL: k.i4(F.EL), ELEMNODE: k.i4(en),
      NPART: np, PAIRMU: k.f8(pairMu), NODEPART: k.i4(nodePart), NODET: k.f8(nodeT), PF: k.f8(3 * np), CONTACT: hasContact ? 1 : 0, MAXPAIR: Math.max(20000, 14 * nn),
      ALIVE: aliveP, NELIVE: blocks.reduce((s, b) => s + b.n, 0), NTETN: tetN.length, TETNODES: k.i4(tetN), NVA: tetN.length ? k.f8(nn) : 0, NVB: tetN.length ? k.f8(nn) : 0, NPR: tetN.length ? k.f8(nn) : 0, NVP: tetN.length ? k.f8(tetK) : 0
    };
    /* points: [first, count] pairs, then one long node list */
    let q0 = 0; const pi = [], pn = [], pw = [];
    for (const p of pts) { pi.push(q0, p.n.length); q0 += p.n.length; for (const n of p.n) pn.push(n); pw.push(...p.w); }
    ints.PTI = k.i4([...pi, ...pn]); ints.PTD = k.f8(pw);
    ints.NTAB = tabs.length; ints.TABP = k.i4(tabs.map((t) => k.f8(t.flat()))); ints.TABN = k.i4(tabs.map((t) => t.length));
    /* walls: which nodes can touch each one */
    const wn = []; for (let n = 0; n < nn; n++) if (nodeLive[n]) wn.push(n);
    ints.NWALL = walls.length; const wd = new Float64Array(24 * walls.length), wnP = walls.length ? k.i4(wn) : 0;
    walls.forEach((w, i) => { w.d[16] = wnP; w.d[17] = wn.length; wd.set(w.d, 24 * i); });
    ints.WALLD = k.f8(wd);
    const safety = Math.max(0.1, Math.min(0.95, +set.safety || 0.8));
    const dbl = { SAFETY: safety, DTFIX: +set.massScale || 0, C1: set.visc == null ? 0.06 : +set.visc, C2: 1.5, GX: grav[0], GY: grav[1], GZ: grav[2], KN: 0.1, CDAMP: 0, HGC: 1, TETA: 0.05, DTE: tEnd / 20, MINDT: 0, FRB: 3 };
    /* an all-rigid model has no elastic wave to time: use the one its material would have */
    if (!BI.length) { let dt = 1e30; for (const b of blocks) { const c = Math.sqrt((mats[b.part].K + (4 * mats[b.part].G) / 3) / mats[b.part].rho); let mn = 1e30; for (let e = 0; e < b.n; e++) mn = Math.min(mn, b.V0[e]); dt = Math.min(dt, (0.8 * Math.cbrt(mn)) / c); } dbl.DTE = Math.min(dbl.DTE, dt); }
    { const a = k.ints; for (const q in ints) { if (!(q in I)) throw Error('unknown slot ' + q); a[I[q]] = ints[q]; } const d = k.dbls; for (const q in dbl) d[D[q]] = dbl[q]; }
    for (const t of notes) log.push(t);
    const code = k.x.init();
    if (code < 0) TR.fail('The time step could not be worked out.', 'Check that the materials have sensible stiffness and density.');
    const M0 = mass0.reduce((a, b) => a + b, 0), toMesh = new Int32Array(total);
    for (const b of blocks) for (let e = 0; e < b.n; e++) toMesh[b.e0 + e] = b.block.e0 + Math.floor(e / b.per);
    return { k, set, tEnd, toMesh, parts, mats, rigid, blocks, F, X, nn, mesh, doc, ptr: ints, warnings, log, walls, reactName, sprInfo, drive, rot, mids: conv.mids, nodePart, mass: mass0, totalMass: M0, total, thick, nip, ties, added, used, hasContact, grav };
  };

  /* ================= reading the kernel back ================= */
  const VM = (s, o) => Math.sqrt(Math.max(0, 0.5 * ((s[o] - s[o + 1]) ** 2 + (s[o + 1] - s[o + 2]) ** 2 + (s[o + 2] - s[o]) ** 2) + 3 * (s[o + 3] ** 2 + s[o + 4] ** 2 + s[o + 5] ** 2)));
  /* global axes of a shell element as the kernel builds them */
  function shellAxes(x, c, o, npe) {
    const g = (i) => { const n = 3 * c[o + i]; return [x[n], x[n + 1], x[n + 2]]; }, p = [0, 1, 2].map(g);
    if (npe === 3) { const e1 = V.unit(V.sub(p[1], p[0])), e3 = V.unit(V.cross(e1, V.sub(p[2], p[0]))); return [e1, V.cross(e3, e1), e3]; }
    p.push(g(3));
    const a = V.sub(V.add(p[1], p[2]), V.add(p[0], p[3])), b = V.sub(V.add(p[2], p[3]), V.add(p[0], p[1])), e3 = V.unit(V.cross(a, b)), e1 = V.unit(V.add(V.unit(V.cross(b, e3)), V.unit(a)));
    return [e1, V.cross(e3, e1), e3];
  }
  /* stress and plastic strain per kernel element: sig (top of shells), bot, ep, plus von Mises */
  function elementState(M) {
    const { k, blocks, total, nip } = M, sig = new Float32Array(6 * total), ep = new Float32Array(total), vm = new Float32Array(total), x = k.F(M.ptr.X, 3 * M.nn), th = M.blocks.some((b) => /shl/.test(b.type)) ? new Float32Array(total) : null, bot = th ? new Float32Array(6 * total) : null;
    for (const b of blocks) {
      if (!b.live) continue;
      const pair = b.type !== 'beam', h = k.F(b.hist, b.nh * (pair ? b.n + (b.n & 1) : b.n)), at = pair ? (e, j) => h[(e >> 1) * b.nh * 2 + 2 * j + (e & 1)] : (e, j) => h[e * b.nh + j];
      for (let e = 0; e < b.n; e++) {
        const g = b.e0 + e, o = 6 * g;
        if (b.type === 'hex1' || b.type === 'tet4') { for (let j = 0; j < 6; j++) sig[o + j] = at(e, j); ep[g] = at(e, 6); }
        else if (b.type === 'hex8') { for (let q = 0; q < 8; q++) { for (let j = 0; j < 6; j++) sig[o + j] += at(e, q * b.base + j) / 8; ep[g] += at(e, q * b.base + 6) / 8; } }
        else if (b.type === 'beam') {
          let N = 0, A = 0; for (let q = 0; q < b.sec.fib.length; q++) { const a = b.sec.fib[q][2]; N += a * at(e, 8 + 2 * q); A += a; ep[g] = Math.max(ep[g], at(e, 9 + 2 * q)); }
          const p = 3 * b.conn[2 * e], r = 3 * b.conn[2 * e + 1], d = V.unit([x[r] - x[p], x[r + 1] - x[p + 1], x[r + 2] - x[p + 2]]), s = N / A;
          sig[o] = s * d[0] * d[0]; sig[o + 1] = s * d[1] * d[1]; sig[o + 2] = s * d[2] * d[2]; sig[o + 3] = s * d[0] * d[1]; sig[o + 4] = s * d[1] * d[2]; sig[o + 5] = s * d[0] * d[2];
        } else {
          const R = shellAxes(x, b.conn, e * b.npe, b.npe), turn = (q, out) => { const a = [0, 1, 2, 3, 4].map((j) => at(e, 8 + 8 * q + j)), S = [[a[0], a[2], a[4]], [a[2], a[1], a[3]], [a[4], a[3], 0]]; [[0, 0], [1, 1], [2, 2], [0, 1], [1, 2], [0, 2]].forEach(([i, j], z) => { let s = 0; for (let p = 0; p < 3; p++) for (let r = 0; r < 3; r++) s += R[p][i] * S[p][r] * R[r][j]; out[o + z] = s; }); };
          turn(nip - 1, sig); turn(0, bot); th[g] = at(e, 0);
          for (let q = 0; q < nip; q++) ep[g] = Math.max(ep[g], at(e, 8 + 8 * q + 5));
        }
        vm[g] = Math.max(VM(sig, o), bot ? VM(bot, o) : 0);
      }
    }
    return { sig, ep, vm, th, bot };
  }
  /* kernel elements that make up each mesh element, and those around each of its nodes */
  function mapping(M) {
    const { mesh } = M; let ne = 0, nen = 0; for (const b of mesh.blocks) { ne = Math.max(ne, b.e0 + b.ne); nen += b.ne * TR.ET[b.type].npe; }
    const first = new Int32Array(ne).fill(-1), per = new Uint8Array(ne); for (const b of M.blocks) for (let e = 0; e < b.ne; e++) { first[b.block.e0 + e] = b.e0 + e * b.per; per[b.block.e0 + e] = b.per; }
    return { ne, nen, first, per };
  }
  function expand(M, map, data, comps, pick) {   // element values -> values at element nodes, in block order
    const out = new Float32Array(comps * map.nen); let w = 0;
    for (const mb of M.mesh.blocks) {
      const npe = TR.ET[mb.type].npe, b = M.blocks.find((q) => q.block === mb);
      if (!b) { w += comps * mb.ne * npe; continue; }
      for (let e = 0; e < mb.ne; e++) for (let a = 0; a < npe; a++) {
        const g0 = b.e0 + e * b.per;
        if (b.per === 1) for (let c = 0; c < comps; c++) out[w++] = data[comps * g0 + c];
        else {
          const n = mb.conn[e * npe + a]; let k = 0;
          for (let s = 0; s < b.per; s++) { const o = 4 * (e * b.per + s); if (b.conn[o] === n || b.conn[o + 1] === n || b.conn[o + 2] === n || b.conn[o + 3] === n) { k++; for (let c = 0; c < comps; c++) out[w + c] += data[comps * (g0 + s) + c]; } }
          if (k) for (let c = 0; c < comps; c++) out[w + c] /= k; else for (let c = 0; c < comps; c++) out[w + c] = data[comps * g0 + c];
          w += comps;
        }
      }
    }
    return out;
  }
  const lift = (M, map, data, how) => { const o = new Float32Array(map.ne); for (let e = 0; e < map.ne; e++) { const f = map.first[e]; if (f < 0) continue; let s = how === 'max' ? 0 : 0; for (let i = 0; i < map.per[e]; i++) s = how === 'max' ? Math.max(s, data[f + i]) : s + data[f + i] / map.per[e]; o[e] = s; } return o; };
  /* a mesh element stays on screen while at least half of it is left */
  const aliveOf = (M, map) => { const a = M.k.B(M.ptr.ALIVE, M.total), o = new Uint8Array(map.ne); for (let e = 0; e < map.ne; e++) { const f = map.first[e]; if (f < 0) continue; let s = 0; for (let i = 0; i < map.per[e]; i++) s += a[f + i]; o[e] = 2 * s >= map.per[e] ? 1 : 0; } return o; };
  const fixMids = (M, a) => { const q = M.mids; for (let i = 0; i < q.length; i += 3) for (let j = 0; j < 3; j++) a[3 * q[i] + j] = 0.5 * (a[3 * q[i + 1] + j] + a[3 * q[i + 2] + j]); return a; };

  /* What to draw. Faces between two elements are inside the part until one of them fails, so with `gone` (what had failed by the end)
     those faces are added too, once for each side; hiding failed elements then shows the raw hole instead of an empty shell. */
  function skin(M, gone) {
    const { F, parts, blocks } = M, G = parts.map((p) => ({ part: p.id, tri: [], face: [], elem: [], line: [] })), own = M.toMesh;
    const put = (f, e, back) => {
      const g = G[F.FP[f]], o = 4 * f, q = [F.FN[o], F.FN[o + 1], F.FN[o + 2], F.FN[o + 3]], n = q[3] === q[2] ? 3 : 4; if (back) q.splice(0, n, ...q.slice(0, n).reverse());
      for (let i = 1; i < n - 1; i++) { g.tri.push(q[0], q[i], q[i + 1]); g.face.push(0); g.elem.push(own[e]); }
      for (let i = 0; i < n; i++) { const a = q[i], b = q[(i + 1) % n]; if (a < b || F.ST[f] !== 1) g.line.push(a, b); }
    };
    for (let f = 0; f < F.nf; f++) { const a = F.FA[f], b = F.FB[f]; if (b < 0) put(f, a); else if (gone && (gone[a] || gone[b])) { put(f, a); put(f, b, true); } }
    for (const b of blocks) if (b.type === 'beam') { const g = G[b.part]; for (let e = 0; e < b.n; e++) { g.line.push(b.conn[2 * e], b.conn[2 * e + 1]); g.elem.push(b.block.e0 + e); } }
    return { X: Float32Array.from(M.X), groups: G.map((g) => ({ part: g.part, tri: Uint32Array.from(g.tri), face: Int32Array.from(g.face), elem: Int32Array.from(g.elem), line: Uint32Array.from(g.line) })) };
  }
  const deadNow = (M) => { const a = M.k.B(M.ptr.ALIVE, M.total), o = new Uint8Array(M.total); for (const b of M.blocks) for (let e = b.e0; e < b.e0 + b.n; e++) o[e] = a[e] ? 0 : 1; return o; };

  /* rough guess of steps and seconds before running: element count, step from the kernel, speed measured so far on this machine */
  X6.speed = { hex1: 260, hex8: 1900, tet4: 230, shl4: 750, shl3: 700, beam: 400 };   // ns per element and step
  X6.estimate = async function (doc, geom, mesh, analysis, ctx) {
    const M = await X6.build(doc, geom, mesh, analysis, ctx), d = M.k.dbls, dt = d[D.DT], steps = Math.ceil(M.tEnd / dt);
    let ns = M.nn * 40 * (M.hasContact ? 2 : 1); for (const b of M.blocks) if (b.live) ns += b.n * (X6.speed[b.type] + (M.mats[b.part].r[P.RATE] ? 420 : 0)) * (M.nip > 2 && /shl/.test(b.type) ? M.nip / 5 : 1);
    return { dt, steps, seconds: (steps * ns * (X6.factor || 1)) / 1e9, elements: M.blocks.reduce((s, b) => s + b.n, 0), nodes: M.used.reduce((a, b) => a + b, 0), addedMass: d[D.ME] / M.totalMass, mass: M.totalMass, warnings: [...M.warnings] };
  };

  /* ================= solve ================= */
  TR.solvers.explicit = async function (doc, geom, mesh, analysis, ctx) {
    const t00 = Date.now();
    ctx = Object.assign({ progress() {}, async tick() {} }, ctx);
    ctx.progress({ phase: 'Setting up', pct: 0, text: 'Building the impact model' });
    const M = await X6.build(doc, geom, mesh, analysis, ctx), { k, tEnd, nn, parts, set } = M, np = parts.length, map = mapping(M), n3 = 3 * nn;
    const ints = k.ints, dbls = k.dbls, x = k.F(M.ptr.X, n3), v = k.F(M.ptr.V, n3), m = k.F(M.ptr.MASS, nn), pf = k.F(M.ptr.PF, 3 * np), wd = k.F(M.ptr.WALLD, 24 * M.walls.length), rea = k.F(M.ptr.REACT, 3 * Math.max(1, M.reactName.length)), rotA = M.rot ? k.F(M.ptr.ROT, n3) : null, rbd = k.F(M.ptr.RBD, 40 * ints[I.NRB]), rbi = k.N(M.ptr.RBI, 8 * ints[I.NRB]);
    const nOut = Math.max(1, Math.min(400, set.nOut | 0 || 40)), dt0 = dbls[D.DT], est = Math.ceil(tEnd / dt0), nS = Math.max(nOut, Math.min(4000, est)), sets = [], hist = { t: [], ke: [], ie: [], hg: [], ce: [], er: [], ex: [], bal: [], dt: [], wall: M.walls.map(() => []), wallV: M.walls.map(() => []), pf: parts.map(() => []), pv: parts.map(() => []), px: parts.map(() => []), rea: M.drive.map(() => []) };
    if (est > 5e7) TR.fail(`This would take about ${est.toExponential(1)} steps.`, 'Shorten the end time, use larger elements, or set a smallest time step to scale the mass.');
    const spec = (n) => M.nodePart[n], slave = new Uint8Array(nn); for (const t of M.ties) if (t[5] === 0) slave[t[0]] = 1;
    /* momentum and position of each part; tied nodes carry their own mass here so the numbers belong to the part */
    const own = M.mass, partMass = new Float64Array(np); for (let n = 0; n < nn; n++) if (M.nodePart[n] >= 0) partMass[spec(n)] += own[n];
    const nodeFlag = k.B(M.ptr.NODEFLAG, nn);
    function motion() {
      const p = new Float64Array(3 * np), c = new Float64Array(3 * np), w = new Float64Array(np);
      for (let n = 0; n < nn; n++) { const q = M.nodePart[n]; if (q < 0 || nodeFlag[n] & 4) continue; const a = own[n]; w[q] += a; for (let i = 0; i < 3; i++) { p[3 * q + i] += a * v[3 * n + i]; c[3 * q + i] += a * x[3 * n + i]; } }
      for (let q = 0; q < np; q++) if (w[q] > 0) for (let i = 0; i < 3; i++) { p[3 * q + i] /= w[q]; c[3 * q + i] /= w[q]; }
      return { p, c };
    }
    const lastPf = new Float64Array(3 * np), lastW = new Float64Array(3 * M.walls.length), lastR = new Float64Array(rea.length), rest0 = motion();
    let e0 = null, tPrev = 0, steps = 0, worst = 0, eRef = 1e-30;
    /* before the first step: the kinetic energy that everything is measured against */
    function kinetic0() { let s = 0; for (let n = 0; n < nn; n++) if (!(nodeFlag[n] & 1)) s += 0.5 * m[n] * (v[3 * n] ** 2 + v[3 * n + 1] ** 2 + v[3 * n + 2] ** 2); if (M.rot) { const w = k.F(M.ptr.W, n3), ir = k.F(M.ptr.IR, nn); for (let i = 0; i < n3; i++) if (!(nodeFlag[(i / 3) | 0] & 1)) s += 0.5 * ir[(i / 3) | 0] * w[i] ** 2; } for (let b = 0; b < ints[I.NRB]; b++) { const q = 40 * b; for (let i = 0; i < 3; i++) s += 0.5 * rbd[q] * rbd[q + 4 + i] ** 2 + 0.5 * rbd[q + 7 + i] * rbd[q + 23 + i]; } return s; }
    const wallKE = () => { let s = 0; M.walls.forEach((w, i) => { if (wd[24 * i + 9] > 0) s += 0.5 * wd[24 * i + 9] * (wd[24 * i + 6] ** 2 + wd[24 * i + 7] ** 2 + wd[24 * i + 8] ** 2); }); return s; };
    const wallKE0 = wallKE();
    dbls[D.KE] = kinetic0();
    function sample(t) {
      const d = dbls, dt = t - tPrev, mo = motion(), ke = d[D.KE] + wallKE(), ex = d[D.SWX] + d[D.SWG] + (M.walls.length ? wallG() : 0);
      if (e0 == null) e0 = ke;
      const tot = ke + d[D.SIE] + d[D.SHG] + d[D.SCE] + d[D.ER], base = e0 + ex;
      eRef = Math.max(eRef, Math.abs(e0), Math.abs(base), Math.abs(d[D.SIE]));
      const bal = tot - base;                                  // joules here, turned into a share of the largest energy at the end
      hist.t.push(t); hist.ke.push(ke); hist.ie.push(d[D.SIE]); hist.hg.push(d[D.SHG]); hist.ce.push(d[D.SCE]); hist.er.push(d[D.ER]); hist.ex.push(ex); hist.bal.push(bal); hist.dt.push(d[D.DT]);
      M.walls.forEach((w, i) => { const f = [0, 1, 2].map((j) => (dt > 0 ? (wd[24 * i + 11 + j] - lastW[3 * i + j]) / dt : 0)); for (let j = 0; j < 3; j++) lastW[3 * i + j] = wd[24 * i + 11 + j]; hist.wall[i].push(f[0] * wd[24 * i + 3] + f[1] * wd[24 * i + 4] + f[2] * wd[24 * i + 5]); hist.wallV[i].push(wd[24 * i + 6] * wd[24 * i + 3] + wd[24 * i + 7] * wd[24 * i + 4] + wd[24 * i + 8] * wd[24 * i + 5]); });
      for (let q = 0; q < np; q++) { hist.pf[q].push([0, 1, 2].map((j) => { const f = dt > 0 ? (pf[3 * q + j] - lastPf[3 * q + j]) / dt : 0; lastPf[3 * q + j] = pf[3 * q + j]; return f; })); hist.pv[q].push([mo.p[3 * q], mo.p[3 * q + 1], mo.p[3 * q + 2]]); hist.px[q].push([0, 1, 2].map((j) => mo.c[3 * q + j] - rest0.c[3 * q + j])); }
      M.drive.forEach((id, i) => { hist.rea[i].push([0, 1, 2].map((j) => { const f = dt > 0 ? (rea[3 * id + j] - lastR[3 * id + j]) / dt : 0; lastR[3 * id + j] = rea[3 * id + j]; return f; })); });
      tPrev = t;
    }
    /* gravity's work on a moving-mass wall */
    let wallX = M.walls.map((w, i) => [wd[24 * i], wd[24 * i + 1], wd[24 * i + 2]]);
    const wallG = () => { let s = 0; M.walls.forEach((w, i) => { if (wd[24 * i + 9] > 0) for (let j = 0; j < 3; j++) s += wd[24 * i + 9] * M.grav[j] * (wd[24 * i + j] - wallX[i][j]); }); return s; };
    const U = () => { const u = new Float64Array(n3); for (let i = 0; i < n3; i++) u[i] = x[i] - M.X[i]; return fixMids(M, u); };
    let vPrev = null, tSet = 0;
    function keep(t) {
      const st = elementState(M), vv = fixMids(M, Float32Array.from(v)), a = new Float32Array(n3), s = { label: TR_time(t), t, u: U(), rot: rotA ? Float64Array.from(rotA) : null, v: vv, a, alive: aliveOf(M, map) };
      const fi = k.F(k.ints[I.FI] >>> 0, n3), fc = k.F(M.ptr.FC, n3), fe = k.F(M.ptr.FE, n3);
      for (let n = 0; n < nn; n++) { const mi = m[n] > 0 ? 1 / m[n] : 0; for (let i = 0; i < 3; i++) a[3 * n + i] = (fc[3 * n + i] + fe[3 * n + i] - fi[3 * n + i]) * mi; }
      Object.defineProperty(s, '_el', { value: st });
      const lazy = (name, data, comps) => { if (!data) return; let c = null; Object.defineProperty(s, name, { enumerable: false, configurable: true, get() { const w = c && c.deref ? c.deref() : c; if (w) return w; const o = expand(M, map, data, comps); c = typeof WeakRef === 'function' ? new WeakRef(o) : o; return o; } }); };
      lazy('sig', st.sig, 6); lazy('epeq', st.ep, 1); lazy('sigBot', st.bot, 6);
      s.peak = { vm: st.vm.reduce((p, q, e) => Math.max(p, q), 0), ep: st.ep.reduce((p, q) => Math.max(p, q), 0) };
      sets.push(s);
    }
    sample(0); keep(0);
    let iS = 1, iO = 1, tick = Date.now(), frame = 0, chunk = 20, shown = 0; const start = Date.now();
    while (dbls[D.T] < tEnd * (1 - 1e-9)) {
      const tS = (tEnd * iS) / nS, tO = (tEnd * iO) / nOut, stop = Math.min(tS, tO), before = Date.now(), r = k.x.run(chunk, stop);
      const now = Date.now();
      if (r > 0) { steps += r; if (now - before < 15) chunk = Math.min(5000, chunk * 2); else if (now - before > 60) chunk = Math.max(1, chunk >> 1); }
      const t = dbls[D.T];
      if (r < 0) {
        const why = r === -2 ? 'the time step became too small' : 'the numbers ran away';
        if (sets.length < 3) TR.fail(`The run stopped at ${TR_time(t)} because ${why}.`, 'Try a smaller safety factor, a finer mesh where parts crush, or a failure strain so worn-out elements are removed.');
        M.warnings.add(`The run stopped early, at ${TR_time(t)}, because ${why}. Results up to then are kept.`);
        break;
      }
      if (t >= tS * (1 - 1e-9)) { sample(t); iS = Math.max(iS + 1, Math.floor((t / tEnd) * nS * (1 + 1e-9)) + 1); }
      if (t >= tO * (1 - 1e-9)) { keep(t); iO = Math.max(iO + 1, Math.floor((t / tEnd) * nOut * (1 + 1e-9)) + 1); }
      if (now - tick > 60) {
        const el = (now - start) / 1000, pct = t / tEnd, p = { phase: 'Running', pct, text: `${TR_time(t)} of ${TR_time(tEnd)}, ${steps.toLocaleString('en-US')} steps, about ${left((el * (1 - pct)) / pct)} left`, t, steps, eroded: ints[I.EROSIONS] };
        if (now - frame > 220) {
          frame = now; const st = elementState(M), n = hist.t.length;
          p.frame = { t, u: Float32Array.from(U()), v: fixMids(M, Float32Array.from(v)), alive: aliveOf(M, map), vm: lift(M, map, st.vm, 'max'), ep: lift(M, map, st.ep, 'max') };
          if (ints[I.EROSIONS] !== shown && M.total < 60000) { shown = ints[I.EROSIONS]; p.frame.skin = skin(M, deadNow(M)); }
          p.live = { t, ke: hist.ke[n - 1], ie: hist.ie[n - 1], force: Math.max(...M.walls.map((w, i) => Math.abs(hist.wall[i][n - 1])), ...hist.pf.map((q) => V.len(q[n - 1])), 0) };
          p.series = { 'Kinetic energy': thin(hist.t, hist.ke, 200), 'Internal energy': thin(hist.t, hist.ie, 200) };
        }
        ctx.progress(p); tick = now; await ctx.tick(); tick = Date.now();
      }
    }
    if (hist.t[hist.t.length - 1] < dbls[D.T] * (1 - 1e-9)) sample(dbls[D.T]);
    const secs = (Date.now() - start) / 1000;
    { let ns = nn * 40 * (M.hasContact ? 2 : 1); for (const b of M.blocks) if (b.live) ns += b.n * (X6.speed[b.type] + (M.mats[b.part].r[P.RATE] ? 420 : 0)); if (steps * ns > 3e8) X6.factor = Math.max(0.2, Math.min(10, (secs * 1e9) / (steps * ns))); }

    hist.bal = hist.bal.map((q) => q / eRef); worst = hist.bal.reduce((a, b) => (Math.abs(b) > Math.abs(a) ? b : a), 0);
    /* ---------- histories ---------- */
    const n = hist.t.length, dtS = hist.t[n - 1] / Math.max(1, n - 1), cfc = pickCfc(tEnd), curve = {}, impact = { cfc, peakG: [], walls: [], parts: [] };
    const line = (name, y, o) => Object.assign({ name, pts: thin(hist.t, y, 800) }, o);
    curve.energy = { label: 'Energy', q: 'energy', x: 'time', series: [line('Kinetic', hist.ke), line('Internal', hist.ie), line('Hourglass', hist.hg), line('Contact and friction', hist.ce)].concat(ints[I.EROSIONS] ? [line('Removed elements', hist.er)] : [], hist.ex.some((q) => Math.abs(q) > 1e-6 * e0) ? [line('Work of loads', hist.ex)] : []) };
    curve.total = { label: 'Energy balance', q: 'percent', x: 'time', series: [line('Gained or lost', hist.bal)] };
    const smooth = (y) => X6.filter(y, dtS, cfc);
    M.walls.forEach((w, i) => { w.f = smooth(hist.wall[i]); let p = 0, tp = 0, sum = 0; w.f.forEach((q, j) => { if (Math.abs(q) > Math.abs(p)) { p = q; tp = hist.t[j]; } sum += hist.wall[i][j] * (j ? hist.t[j] - hist.t[j - 1] : 0); }); impact.walls.push({ id: w.l.id, name: w.l.name, peak: p, t: tp, impulse: sum, mean: sum / hist.t[n - 1] }); });
    if (M.walls.length) curve.wall = { label: M.walls.length === 1 ? 'Force on the ' + M.walls[0].l.name.toLowerCase() : 'Force on the walls', q: 'force', x: 'time', series: M.walls.map((w) => line(w.l.name, w.f)) };
    const movedV = M.walls.map((w, i) => (w.l.motion !== 'still' ? i : -1)).filter((i) => i >= 0); if (movedV.length) curve.wallSpeed = { label: 'Wall speed', q: 'velocity', x: 'time', series: movedV.map((i) => line(M.walls[i].l.name, hist.wallV[i])) };
    const touching = parts.map((p, i) => i).filter((i) => hist.pf[i].some((f) => V.len(f) > 0));
    if (touching.length) curve.contact = { label: 'Contact force', q: 'force', x: 'time', series: touching.filter((i) => { const pair = touching.length === 2; if (pair && i === touching[1]) impact.parts[i] = { copy: touching[0] }; return !(pair && i === touching[1]); }).map((i) => { const c = [0, 1, 2].map((j) => smooth(hist.pf[i].map((f) => f[j]))), y = c[0].map((_, j) => Math.hypot(c[0][j], c[1][j], c[2][j])); let p = 0, tp = 0; y.forEach((q, j) => { if (q > p) { p = q; tp = hist.t[j]; } }); impact.parts[i] = { peakForce: p, tForce: tp }; return line(touching.length === 2 ? 'Between the two' : parts[i].name, y); }) };
    if (touching.length === 2) impact.parts[touching[1]] = { ...impact.parts[touching[0]] };   // equal and opposite
    if (M.drive.length) curve.drive = { label: 'Driving force', q: 'force', x: 'time', series: M.drive.map((id, i) => { const c = [0, 1, 2].map((j) => smooth(hist.rea[i].map((f) => f[j]))); return line((analysis.loads.find((l) => l.id === M.reactName[id]) || {}).name || 'Motion', c[0].map((_, j) => Math.hypot(c[0][j], c[1][j], c[2][j]))); }) };
    const speed = [], accel = [], travel = [];
    parts.forEach((p, i) => {
      const pv = hist.pv[i], a = [0, 1, 2].map((j) => { const y = new Float64Array(n); for (let q = 1; q < n; q++) y[q] = (pv[q][j] - pv[q - 1][j]) / Math.max(1e-30, hist.t[q] - hist.t[q - 1]); y[0] = y[1] || 0; return smooth(y); }), g = a[0].map((_, q) => Math.hypot(a[0][q], a[1][q], a[2][q]) / TR.g0);
      let pk = 0, tp = 0; g.forEach((q, j) => { if (q > pk) { pk = q; tp = hist.t[j]; } });
      const v0 = pv[0], v1 = pv[n - 1];
      impact.parts[i] = Object.assign({ id: p.id, name: p.name, mass: partMass[i], peakG: pk, tG: tp, v0, v1, rigid: M.rigid[i], move: hist.px[i][n - 1] }, impact.parts[i]);
      speed.push(line(p.name, pv.map((q) => V.len(q)))); accel.push(line(p.name, g)); travel.push(line(p.name, hist.px[i].map((q) => V.len(q))));
    });
    curve.speed = { label: 'Speed of each part', q: 'velocity', x: 'time', series: speed };
    curve.accel = { label: 'Acceleration of each part', q: 'g', x: 'time', note: `Filtered to channel class ${cfc}`, series: accel };
    curve.travel = { label: 'Travel of each part', q: 'length', x: 'time', series: travel };
    curve.step = { label: 'Time step', q: 'time', x: 'time', series: [line('Time step', hist.dt)] };
    X6.raw = null;

    /* ---------- summary ---------- */
    const last = sets[sets.length - 1], er = ints[I.EROSIONS], count = M.blocks.reduce((s, b) => s + b.n, 0), alive = k.B(M.ptr.ALIVE, M.total);
    parts.forEach((p, i) => {
      const q = impact.parts[i]; let dead = 0, all = 0, ep = 0, vm = 0, V0 = 0, yv = 0;
      for (const b of M.blocks) if (b.part === i) for (let e = 0; e < b.n; e++) { all++; V0 += b.V0[e]; const g = b.e0 + e; if (!alive[g]) dead++; else { ep = Math.max(ep, last._el.ep[g]); if (last._el.ep[g] > 1e-4) yv += b.V0[e]; } }
      for (const s of sets) for (const b of M.blocks) if (b.part === i) for (let e = 0; e < b.n; e++) if (s._el.vm[b.e0 + e] > vm) vm = s._el.vm[b.e0 + e];
      Object.assign(q, { removed: dead, elements: all, maxPlastic: ep, peakStress: vm, yielded: V0 > 0 ? yv / V0 : 0, canYield: M.mats[i].yields, canFail: M.mats[i].fails, yield: M.mats[i].r[P.SY] || 0 });
    });
    impact.removed = er; impact.balance = worst; impact.addedMass = dbls[D.ME] / M.totalMass; impact.hourglass = hist.hg[n - 1] / Math.max(hist.ie[n - 1] + hist.hg[n - 1] + hist.er[n - 1], 1e-30); impact.energy0 = e0; impact.absorbed = hist.ie[n - 1] + hist.er[n - 1]; impact.tEnd = dbls[D.T]; impact.search = ints[I.REBUILDS];
    if (Math.abs(worst) > 0.1) M.warnings.add(`Energy is off by ${(100 * Math.abs(worst)).toFixed(0)}% at its worst, so treat the numbers with care. A smaller safety factor or finer mesh usually helps.`);
    /* elastic bending through one brick lives in these modes by design, so only a yielding model is warned */
    if (impact.hourglass > 0.2 && impact.parts.some((q) => q.maxPlastic > 0.01)) M.warnings.add(`${(100 * impact.hourglass).toFixed(0)}% of the deformation is bending inside single elements, so the mesh is coarse for this. Smaller elements will firm up the numbers.`);
    if (impact.addedMass > 0.05) M.warnings.add(`Mass scaling added ${(100 * impact.addedMass).toFixed(0)}% to the total mass, which slows real motion.`);
    if (ints[I.ERR] & 4) M.warnings.add('Some contact pairs were left out because too many surfaces are close together.');
    if (er) M.log.push(`${er} of ${count} elements failed and were removed.`);
    M.log.push(`${steps.toLocaleString('en-US')} steps, first ${dt0.toExponential(2)} s, last ${dbls[D.DT].toExponential(2)} s, contact searched ${ints[I.REBUILDS]} times.`);
    const react = {}; M.walls.forEach((w, i) => { react[w.l.id] = { F: [0, 1, 2].map((j) => -M.walls[i].f[n - 1] * wd[24 * i + 3 + j]) }; });
    last.react = react;
    const out = { analysis: analysis.id, type: 'explicit', ok: true, sets, curve, impact, warnings: [...M.warnings], log: M.log, stats: { eqs: 3 * M.used.reduce((a, b) => a + b, 0), elements: count, method: 'Central difference, explicit', steps, dt: dt0, time: (Date.now() - t00) / 1000, rate: secs > 0 ? (steps * count) / secs : 0, energy: { kinetic: hist.ke[n - 1], strain: hist.ie[n - 1], hourglass: hist.hg[n - 1], contact: hist.ce[n - 1], eroded: hist.er[n - 1], external: hist.ex[n - 1] } } };
    Object.defineProperty(out, '_play', { value: () => ({ skin: skin(M, deadNow(M)), sets: sets.map((q) => ({ t: q.t, label: q.label, u: Float32Array.from(q.u), v: q.v, vm: lift(M, map, q._el.vm, 'max'), ep: lift(M, map, q._el.ep, 'max'), alive: q.alive })) }) });
    return out;
  };

  /* ---------- jobs the page can ask the worker for ---------- */
  const jobs = (TR.jobs = TR.jobs || {}), one = (doc, id) => doc.analyses.find((a) => a.id === id);
  const loose = (o, out = []) => { if (ArrayBuffer.isView(o)) { if (!out.includes(o.buffer)) out.push(o.buffer); } else if (o && typeof o === 'object') for (const q in o) loose(o[q], out); return out; };
  jobs['impact.presets'] = async () => ({ out: X6.materials });
  jobs['impact.skin'] = async ({ doc, id }, ctx) => { const out = skin(await X6.build(doc, await ctx.geom(doc), await ctx.mesh(doc), one(doc, id), ctx), null); return { out, transfer: loose(out) }; };
  jobs['impact.estimate'] = async ({ doc, id }, ctx) => ({ out: await X6.estimate(doc, await ctx.geom(doc), await ctx.mesh(doc), one(doc, id), ctx) });
  jobs['impact.play'] = async ({ id }) => { const r = TR.held && TR.held.results[id]; if (!r || !r._play) TR.fail('Run this impact first.'); const out = r._play(); return { out, transfer: loose(out.skin) }; };

  const TR_time = (t) => (t >= 1 ? t.toPrecision(3) + ' s' : t >= 1e-3 ? (t * 1e3).toPrecision(3) + ' ms' : t > 0 ? (t * 1e6).toPrecision(3) + ' µs' : '0 s');
  X6.timeText = TR_time;
  const left = (s) => (!(s < 1e7) ? 'a while' : s < 60 ? Math.max(1, Math.round(s)) + ' s' : s < 3600 ? Math.round(s / 60) + ' min' : (s / 3600).toFixed(1) + ' h');
  X6.left = left;
  /* highest standard channel class that still leaves a readable curve over the run */
  const pickCfc = (T) => { const want = 12 / T; for (const c of [60, 180, 600, 1000]) if (c >= want) return c; return Math.ceil(want / 1000) * 1000; };
  function thin(t, y, max) {   // keeps peaks: each kept pair is the low and high of its stretch
    const n = t.length, out = []; if (n <= max) { for (let i = 0; i < n; i++) out.push([t[i], y[i]]); return out; }
    const s = Math.ceil((2 * n) / max); for (let i = 0; i < n; i += s) { let a = i, b = i; for (let j = i; j < Math.min(n, i + s); j++) { if (y[j] < y[a]) a = j; if (y[j] > y[b]) b = j; } if (a > b) [a, b] = [b, a]; out.push([t[a], y[a]]); if (b !== a) out.push([t[b], y[b]]); }
    if (out[out.length - 1][0] < t[n - 1]) out.push([t[n - 1], y[n - 1]]); return out;
  }
})();
