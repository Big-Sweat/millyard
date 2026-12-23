/* Rillwork particles: droplets, dust and sprays carried by the flow.
   Each parcel stands for many identical particles. It is followed cell by cell through the mesh, feels drag and other forces, may heat up
   and evaporate, and can push back on the flow (two-way coupling: particle-source-in-cell method, Crowe, Sharma and Stock 1977).
   Published models are named where they are used. Point particles only: they take no space and don't hit each other. */
(function (G) {
  'use strict';
  const MR = (G.MR = G.MR || {});
  const PI = Math.PI,
    KB = 1.380649e-23,
    RU = 8314.462;
  // face kinds, as in solver.js
  const WALL = 0,
    INLET = 1,
    SYM = 3;

  /* ---------- settings ---------- */
  MR.particleDefaults = () => ({
    on: false,
    coupling: 'one-way', // one-way | two-way
    every: 10, // steady two-way runs: flow iterations between particle passes
    relax: 0.5, // steady two-way runs: share of the new pass that goes into the flow
    seed: 1,
    drag: 'sphere', // sphere | shape | stokes
    sphericity: 1,
    slip: false, // Cunningham slip correction for very small particles
    gravity: true,
    pressure: false,
    virtualMass: false,
    lift: false,
    brownian: false,
    dispersion: false,
    CL: 0.15,
    tries: 5,
    life: 'random', // random | fixed
    heat: false,
    evaporate: false,
    humidity: 0, // kg of vapour per kg of gas far from the droplets
    vapour: false, // carry the vapour in the tracer
    maxSteps: 5000,
    maxTime: '',
    accuracy: 0.5, // largest step, as a fraction of a cell
    wearK: 2e-9,
    wearN: 2.6,
    wearRho: 7800,
    show: 150,
    colour: 'speed', // speed | time | diameter | temperature
    injections: {},
  });
  MR.injectionDefaults = () => ({
    on: false,
    kind: 'surface', // surface | point | line | cone
    zone: '',
    spread: 'flow', // flow (same concentration everywhere) | area (same mass per area)
    n: 60,
    perStep: 5,
    x: 0,
    y: 0,
    z: 0,
    x2: 0,
    y2: 0,
    z2: 0,
    nx: 1,
    ny: 0,
    nz: 0,
    angle: 20,
    hollow: false,
    substance: 'solid', // solid | water
    rho: 2500,
    cp: 800,
    T: 300,
    mdot: 0.001,
    motion: 'flow', // flow | speed | components
    U: 1,
    u: 0,
    v: 0,
    w: 0,
    size: 'one', // one | rosin-rammler | log-normal
    d: 1e-4,
    dmin: 1e-5,
    dmax: 5e-4,
    q: 3,
    gsd: 1.8,
    t0: 0,
    t1: '',
  });
  const num = (v, d) => (v === '' || v === null || v === undefined || !isFinite(+v) ? d : +v);

  /* ---------- random numbers ----------
     Every parcel owns a generator (xoroshiro64**, Blackman and Vigna) seeded from its identity, so runs repeat exactly
     and results don't depend on the order in which parcels are followed. */
  function seedOf(q, ...id) {
    let h = 0x9e3779b9;
    const mix = v => {
      h = Math.imul(h ^ (v | 0), 0x85ebca6b);
      h ^= h >>> 13;
      h = Math.imul(h, 0xc2b2ae35);
      h ^= h >>> 16;
      return h;
    };
    for (const v of id) mix(v + 0x7f4a7c15);
    q.s0 = mix(1) || 1;
    q.s1 = mix(2) || 2;
    for (let k = 0; k < 4; k++) rand(q);
  }
  function rand(q) {
    const a = q.s0;
    let b = q.s1;
    let r = Math.imul(a, 0x9e3779bb);
    r = Math.imul((r << 5) | (r >>> 27), 5);
    b ^= a;
    q.s0 = ((a << 26) | (a >>> 6)) ^ b ^ (b << 9);
    q.s1 = (b << 13) | (b >>> 19);
    return (r >>> 0) / 4294967296;
  }
  const gauss = q => Math.sqrt(-2 * Math.log(1 - rand(q))) * Math.cos(2 * PI * rand(q));
  // evenly filling sequences in several dimensions (additive recurrence on the generalised golden ratio)
  const golden = (() => {
    let g = 1;
    for (let k = 0; k < 60; k++) g = Math.pow(1 + g, 1 / 5);
    return [1 / g, 1 / g ** 2, 1 / g ** 3, 1 / g ** 4];
  })();
  const fill = (i, k) => (0.5 + (i + 1) * golden[k]) % 1;
  // inverse of the normal distribution (Acklam's rational fit, relative error below 1.2e-9)
  function probit(p) {
    const a = [-3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.38357751867269e2, -3.066479806614716e1, 2.506628277459239],
      b = [-5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1, -1.328068155288572e1],
      c = [-7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783],
      d = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416];
    if (p <= 0) return -8;
    if (p >= 1) return 8;
    if (p < 0.02425) {
      const q = Math.sqrt(-2 * Math.log(p));
      return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
    }
    if (p > 1 - 0.02425) return -probit(1 - p);
    const q = p - 0.5,
      r = q * q;
    return (
      ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q) / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1)
    );
  }

  /* ---------- sizes ----------
     Parcels carry equal mass, so sampling the mass distribution evenly gives the right mass in every size class. */
  function sizeOf(j, r) {
    if (j.size === 'rosin-rammler') {
      // share of mass coarser than d: exp(-(d/dbar)^q), cut to dmin..dmax
      const Y = d => Math.exp(-Math.pow(d / j.d, j.q)),
        a = Y(j.dmin),
        b = Y(j.dmax);
      return Math.min(j.dmax, Math.max(j.dmin, j.d * Math.pow(-Math.log(a + r * (b - a)), 1 / j.q)));
    }
    if (j.size === 'log-normal') return Math.min(j.dmax, Math.max(j.dmin, j.d * Math.exp(Math.log(j.gsd) * probit(r))));
    return j.d;
  }

  /* ---------- drag: correction to Stokes drag, Cd Re / 24 ---------- */
  // sphere: Clift and Gauvin (1970), Re up to 3e5. shape: Haider and Levenspiel (1989), by sphericity
  function dragLaw(p) {
    if (p.drag === 'stokes') return () => 1;
    if (p.drag === 'shape') {
      const s = Math.min(1, Math.max(0.05, +p.sphericity || 1)),
        A = Math.exp(2.3288 - 6.4581 * s + 2.4486 * s * s),
        B = 0.0964 + 0.5565 * s,
        C = Math.exp(4.905 - 13.8944 * s + 18.4222 * s * s - 10.2599 * s ** 3),
        D = Math.exp(1.4681 + 12.2584 * s - 20.7322 * s * s + 15.8855 * s ** 3);
      return Re => (Re < 1e-8 ? 1 : 1 + A * Math.pow(Re, B) + ((C * Re) / 24) * (Re / (Re + D)));
    }
    return Re => (Re < 1e-8 ? 1 : 1 + 0.15 * Math.pow(Re, 0.687) + (0.0175 * Re) / (1 + 42500 * Math.pow(Re, -1.16)));
  }

  /* ---------- water ---------- */
  // saturation pressure, Pa (Buck 1996); latent heat, J/kg (linear fit, 0 to 100 C); vapour diffusion in air, m2/s (Massman 1998)
  const psat = T => {
    const t = Math.max(T, 200) - 273.15;
    return 611.21 * Math.exp((18.678 - t / 234.5) * (t / (257.14 + t)));
  };
  const latent = T => 2.501e6 - 2369 * (T - 273.15);
  const diffusivity = (T, p) => 2.178e-5 * Math.pow(T / 273.15, 1.81) * (101325 / p);
  const MW = 18.015,
    CPV = 1870;
  /* one water droplet: evaporation rate (kg/s), heat drawn from the gas (W). Stagnant-film theory (Spalding) with
     Ranz and Marshall (1952) for the effect of slip; gas properties at the one-third film state */
  function droplet(o, Tp, d, Re, Tg, Y, p, k, mu, cpg, Mg) {
    const Xs = Math.min(psat(Tp) / p, 0.999),
      Ys = (Xs * MW) / (Xs * MW + (1 - Xs) * Mg),
      Tf = Tp + (Tg - Tp) / 3,
      Yf = Ys + (Y - Ys) / 3,
      Mf = 1 / (Yf / MW + (1 - Yf) / Mg),
      rho = (p * Mf) / (RU * Tf),
      D = diffusivity(Tf, p),
      Sc = mu / (rho * D),
      Pr = (mu * cpg) / k,
      s = 0.6 * Math.sqrt(Re),
      Sh = 2 + s * Math.cbrt(Sc),
      Nu = 2 + s * Math.cbrt(Pr),
      B = Math.max(-0.9, (Ys - Y) / (1 - Ys));
    o.m = PI * d * rho * D * Sh * Math.log(1 + B);
    // blowing of vapour thins the heat flux
    const z = (o.m * CPV) / (PI * d * k * Nu),
      cut = Math.abs(z) < 1e-6 ? 1 - z / 2 : z / (Math.exp(z) - 1);
    o.q = PI * d * k * Nu * (Tg - Tp) * cut;
    return o;
  }
  Object.assign(MR, { waterPsat: psat, waterLatent: latent, vapourDiffusivity: diffusivity });

  /* ---------- the tracker ---------- */
  class Particles {
    constructor(S) {
      this.S = S;
      const { nc, nInt, nf, cellZone } = S.m,
        nb = nf - nInt;
      this.h = new Float64Array(nc);
      for (let c = 0; c < nc; c++) this.h[c] = Math.pow(S.pV[c], 1 / S.D);
      // cells with two faces in the same plane (hanging nodes) need a check of which one was crossed
      this.multi = new Uint8Array(nc);
      const [X, Y, Z] = S.pS;
      for (let c = 0; c < nc; c++) {
        const a = S.cf[c],
          b = S.cf[c + 1];
        for (let i = a; i < b && !this.multi[c]; i++)
          for (let j = i + 1; j < b; j++) {
            const f = S.cfl[i],
              g = S.cfl[j],
              s = (S.m.owner[f] === c ? 1 : -1) * (S.m.owner[g] === c ? 1 : -1),
              dot = s * (X[f] * X[g] + Y[f] * Y[g] + Z[f] * Z[g]);
            if (dot > 0.98 * Math.hypot(X[f], Y[f], Z[f]) * Math.hypot(X[g], Y[g], Z[g])) {
              this.multi[c] = 1;
              break;
            }
          }
      }
      const F = n => new Float64Array(n);
      // sources to the flow, per cell: implicit drag, force, implicit heat, heat, vapour
      this.src = { B: F(nc), X: F(nc), Y: F(nc), Z: F(nc), H: F(nc), Q: F(nc), M: F(nc) };
      this.neu = { B: F(nc), X: F(nc), Y: F(nc), Z: F(nc), H: F(nc), Q: F(nc), M: F(nc) };
      this.at = { u: F(nc), v: F(nc), w: F(nc), T: F(nc) }; // flow the sources were worked out with
      this.conc = F(nc);
      this.dep = F(nb); // deposited mass (rate) and worn wall mass (rate), per boundary face
      this.wear = F(nb);
      this.ready = false; // true once sources exist
      this.parcels = [];
      this.clear();
      this.set();
    }
    clear() {
      this.fates = new Map();
      this.stay = []; // [time in the flow, mass]
      this.lines = [];
      this.sum = { in: 0, evaporated: 0, heat: 0, force: [0, 0, 0], impulse: [0, 0, 0], steps: 0, lost: 0 };
      this.conc.fill(0);
      this.dep.fill(0);
      this.wear.fill(0);
      this.count = 0;
    }
    set() {
      const S = this.S,
        s = S.s_,
        p = (this.p = { ...MR.particleDefaults(), ...(s.particles || {}) });
      this.g = p.gravity ? s.general.gravity.map(Number) : [0, 0, 0];
      this.f = dragLaw(p);
      const list = p.injections && Object.keys(p.injections).length ? p.injections : { 0: {} };
      this.inj = Object.entries(list)
        .map(([k, j], i) => {
          const o = { ...MR.injectionDefaults(), on: k === '0', ...j, key: k, i };
          for (const n of [
            'n',
            'perStep',
            'x',
            'y',
            'z',
            'x2',
            'y2',
            'z2',
            'nx',
            'ny',
            'nz',
            'angle',
            'rho',
            'cp',
            'T',
            'mdot',
            'U',
            'u',
            'v',
            'w',
            'd',
            'dmin',
            'dmax',
            'q',
            'gsd',
            't0',
          ])
            o[n] = num(o[n], MR.injectionDefaults()[n]);
          o.t1 = num(o.t1, Infinity);
          o.name = o.name || 'Injection ' + (isFinite(+k) ? +k + 1 : k);
          return o;
        })
        .filter(j => j.on);
      /* What each boundary does with a particle. Kept as plain numbers in the boundary's own settings:
         pdo 0 usual (walls bounce, openings let it out), 1 bounce, 2 stick, 3 leave; pen and pet: speed kept across and along the wall */
      this.rule = S.m.zones.map((z, i) => {
        const b = S.zb[i] || {},
          usual = b.type === 'wall' ? 'reflect' : /symmetry|axis/.test(b.type) ? 'mirror' : 'escape';
        return {
          name: z.name,
          kind: b.type,
          does: { 1: 'reflect', 2: 'trap', 3: 'escape' }[num(b.pdo, 0)] || usual,
          en: num(b.pen, 0.8),
          et: num(b.pet, 0.95),
        };
      });
    }

    /* ---------- where parcels start ---------- */
    // how many are released together, and parcel i of them
    release(j, i, n, serial) {
      const S = this.S,
        g = S.g,
        q = { inj: j, t: 0, age: 0, te: 0, r1: 0, r2: 0, r3: 0, wall: -1, hits: 0, u: 0, v: 0, w: 0, T: j.T, d0: 0, fly: true };
      const even = serial === undefined ? (i + 0.5) / n : fill(serial, 0),
        k = serial === undefined ? i : serial;
      let dir = [j.nx, j.ny, S.two ? 0 : j.nz],
        L = Math.hypot(...dir) || 1;
      dir = dir.map(v => v / L);
      if (j.kind === 'surface') {
        const T = this.table(j),
          r = even * T.total;
        let a = 0,
          b = T.f.length - 1;
        while (a < b) {
          const m = (a + b) >> 1;
          if (T.sum[m] > r) b = m;
          else a = m + 1;
        }
        const f = T.f[a],
          c = S.m.owner[f],
          low = a ? T.sum[a - 1] : 0,
          t = Math.min(0.999, Math.max(0.001, (r - low) / (T.sum[a] - low))),
          P = this.onFace(f, t, fill(k, 1));
        // a hair inside the owner cell
        q.c = c;
        q.x = P[0] + 1e-6 * (g.cx[c] - P[0]);
        q.y = P[1] + 1e-6 * (g.cy[c] - P[1]);
        q.z = P[2] + 1e-6 * (g.cz[c] - P[2]);
        const s = S.Sm[f] || 1e-300;
        dir = [-g.Sx[f] / s, -g.Sy[f] / s, -g.Sz[f] / s];
        if (j.motion === 'flow') {
          const b = f - S.m.nInt,
            wall = S.kind[b] === WALL;
          [q.u, q.v, q.w] = wall ? this.flowAt(c, q.x, q.y, q.z) : [S.ub[b], S.vb[b], S.wb[b]];
        }
      } else {
        const t = j.kind === 'line' ? even : 0;
        q.x = j.x + t * (j.x2 - j.x);
        q.y = j.y + t * (j.y2 - j.y);
        q.z = S.two ? 0 : j.z + t * (j.z2 - j.z);
        const key = q.x + ',' + q.y + ',' + q.z,
          C = this.found || (this.found = new Map());
        if (!C.has(key)) C.set(key, S.find(q.x, q.y, q.z));
        q.c = C.get(key);
        if (q.c < 0) return null;
        if (j.kind === 'cone') {
          const A = (Math.min(89, Math.max(0, j.angle)) * PI) / 180;
          if (S.two && !S.m.axi) {
            const th = j.hollow ? (k % 2 ? A : -A) : A * (2 * even - 1),
              C1 = Math.cos(th),
              S1 = Math.sin(th);
            dir = [dir[0] * C1 - dir[1] * S1, dir[0] * S1 + dir[1] * C1, 0];
          } else {
            const ct = j.hollow ? Math.cos(A) : 1 - even * (1 - Math.cos(A)),
              st = Math.sqrt(Math.max(0, 1 - ct * ct));
            if (S.m.axi) dir = [Math.sign(dir[0] || 1) * ct, st, 0];
            else {
              const az = 2 * PI * fill(k, 3),
                ax = Math.abs(dir[0]) < 0.8 ? [1, 0, 0] : [0, 1, 0],
                e = [dir[1] * ax[2] - dir[2] * ax[1], dir[2] * ax[0] - dir[0] * ax[2], dir[0] * ax[1] - dir[1] * ax[0]],
                l = Math.hypot(...e),
                a = e.map(v => v / l),
                b = [dir[1] * a[2] - dir[2] * a[1], dir[2] * a[0] - dir[0] * a[2], dir[0] * a[1] - dir[1] * a[0]];
              dir = dir.map((v, m) => v * ct + st * (a[m] * Math.cos(az) + b[m] * Math.sin(az)));
            }
          }
        }
        if (j.motion === 'flow') [q.u, q.v, q.w] = this.flowAt(q.c, q.x, q.y, q.z);
      }
      if (j.motion === 'speed') [q.u, q.v, q.w] = dir.map(v => v * j.U);
      else if (j.motion === 'components') [q.u, q.v, q.w] = [j.u, j.v, S.two ? 0 : j.w];
      q.d = q.d0 = sizeOf(j, fill(k, 2));
      return q;
    }
    // faces of the starting boundary with a running total of the chosen weight
    table(j) {
      const S = this.S,
        C = this.tables || (this.tables = new Map());
      if (C.has(j)) return C.get(j);
      const z = S.m.zones.find(z => z.name === j.zone) || S.m.zones.find((z, i) => /inlet/.test(S.zb[i].type));
      if (!z) throw Error(j.name + ' needs a boundary to start from.');
      const f = [],
        sum = [];
      let t = 0;
      for (const flow of [j.spread === 'flow', false]) {
        for (let k = z.start; k < z.start + z.count; k++) {
          const w = flow ? Math.max(0, -S.md[k]) : S.Sm[k];
          if (!(w > 0)) continue;
          f.push(k);
          sum.push((t += w));
        }
        if (f.length) break;
      }
      if (!f.length) throw Error(j.name + ': the boundary "' + z.name + '" has no area to start from.');
      const T = { f, sum, total: t };
      C.set(j, T);
      return T;
    }
    onFace(f, a, b) {
      const { nodes: X, fN, fOff, dim } = this.S.m,
        o = fOff[f],
        P = k => [X[3 * fN[o + k]], X[3 * fN[o + k] + 1], X[3 * fN[o + k] + 2]];
      if (dim === 2) {
        const A = P(0),
          B = P(1);
        if (this.S.m.axi && Math.abs(B[1] - A[1]) > 1e-12 * (Math.abs(A[1]) + Math.abs(B[1])))
          a = (Math.sqrt(A[1] ** 2 + a * (B[1] ** 2 - A[1] ** 2)) - A[1]) / (B[1] - A[1]);
        return A.map((v, d) => v + a * (B[d] - v));
      }
      // pick a triangle of the fan by area, then a point in it
      const n = fOff[f + 1] - o,
        A = P(0),
        tri = [];
      let t = 0;
      for (let k = 1; k + 1 < n; k++) {
        const B = P(k),
          C = P(k + 1),
          u = B.map((v, d) => v - A[d]),
          w = C.map((v, d) => v - A[d]);
        t += Math.hypot(u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]);
        tri.push([t, B, C]);
      }
      const r = a * t,
        i = tri.findIndex(q => q[0] >= r),
        [s, B, C] = tri[i],
        lo = i ? tri[i - 1][0] : 0;
      let p = (r - lo) / (s - lo),
        q = b;
      if (p + q > 1) {
        p = 1 - p;
        q = 1 - q;
      }
      return A.map((v, d) => v + p * (B[d] - v) + q * (C[d] - v));
    }

    /* ---------- the flow as a parcel sees it ---------- */
    look() {
      const S = this.S;
      this.Gu = S.grad('_pu', S.u, S.ub);
      this.Gv = S.grad('_pv', S.v, S.vb);
      this.Gw = S.two ? this.Gw || new Float64Array(3 * S.m.nc) : S.grad('_pw', S.w, S.wb);
      if (this.p.heat || this.p.evaporate) this.GT = S.grad('_pT', S.T, S.Tb);
      this.tables = null;
      this.found = null;
      const { u, v, w, T } = this.at;
      u.set(S.u);
      v.set(S.v);
      w.set(S.w);
      T.set(S.T);
      let U = 0;
      for (let c = 0; c < u.length; c++) U = Math.max(U, u[c] * u[c] + v[c] * v[c] + w[c] * w[c]);
      this.U = Math.sqrt(U);
      if (this.p.dispersion) this.eddies();
    }
    flowAt(c, x, y, z) {
      const S = this.S,
        g = S.g,
        q = 3 * c,
        a = x - g.cx[c],
        b = y - g.cy[c],
        e = z - g.cz[c],
        { Gu: U, Gv: V, Gw: W } = this;
      return [
        S.u[c] + U[q] * a + U[q + 1] * b + U[q + 2] * e,
        S.v[c] + V[q] * a + V[q + 1] * b + V[q + 2] * e,
        S.w[c] + W[q] * a + W[q + 1] * b + W[q + 2] * e,
      ];
    }
    // size of the velocity fluctuations, eddy time and eddy length in every cell
    eddies() {
      const S = this.S,
        nc = S.m.nc,
        up = this.up || (this.up = new Float64Array(nc)),
        TL = this.TL || (this.TL = new Float64Array(nc)),
        Le = this.Le || (this.Le = new Float64Array(nc)),
        fam = S.fam || S.s_.models.visc,
        CL = +this.p.CL;
      if (!S.turb) {
        up.fill(0);
        return;
      }
      const st = fam === 'sa' || fam === 'les' ? S.strain() : null;
      for (let c = 0; c < nc; c++) {
        let k, e;
        if (st) {
          // one-equation and subgrid models carry no k: recover it from the shear stress (Bradshaw)
          const nt = S.mut[c] / S.rho[c];
          k = (nt * st[c]) / 0.3;
          e = nt > 0 ? (0.09 * k * k) / nt : 0;
        } else {
          k = S.k[c];
          e = fam === 'sst' ? 0.09 * k * S.e[c] : S.e[c];
        }
        up[c] = Math.sqrt((2 * Math.max(k, 0)) / 3);
        TL[c] = e > 0 ? (CL * k) / e : 0;
        Le[c] = e > 0 ? (0.1643 * Math.pow(k, 1.5)) / e : 0;
      }
    }

    /* ---------- one parcel ----------
       Follows q until its clock reaches tEnd (returns null) or its story ends (returns [what, zone index]).
       w: particles per second it stands for (steady) or particles divided by the time step (transient). */
    follow(q, tEnd, w) {
      const S = this.S,
        m = S.m,
        g = S.g,
        p = this.p,
        [SX, SY, SZ] = S.pS,
        { rPx, rPy, rPz, rNx, rNy, rNz, cf, cfl } = S,
        { owner, neigh, nInt } = m,
        { cx, cy, cz } = g,
        { Gu, Gv, Gw, GT, at, h, multi, conc, sum } = this,
        N = this.neu,
        j = q.inj,
        rp = j.rho,
        M = S.s_.material,
        [gx, gy, gz] = this.g,
        water = j.substance === 'water' && p.evaporate,
        hot = p.heat || water,
        cfla = Math.max(0.02, +p.accuracy || 0.5),
        max = Math.max(100, +p.maxSteps),
        tr = S.tr && this.step > 0,
        o1 = S.old,
        ndt = 1 / (S.s_.run.dt || 1),
        two = S.two,
        film = this.film || (this.film = { m: 0, q: 0 });
      let still = 0;
      for (let n = 0; n < max; n++) {
        if (q.t >= tEnd) return null;
        sum.steps++;
        const c = q.c,
          i3 = 3 * c,
          rho = S.rho[c],
          mu = S.mu[c],
          d = q.d,
          hc = h[c];
        const ax = q.x - cx[c],
          ay = q.y - cy[c],
          az = q.z - cz[c];
        let nx = 0,
          ny = 0,
          nz = 0,
          held = false,
          sx = ax,
          sy = ay,
          sz = az;
        if (q.wall >= 0) {
          // lying on a wall: it feels the flow at the height of its own middle
          const f = q.wall,
            A = Math.sqrt(SX[f] * SX[f] + SY[f] * SY[f] + SZ[f] * SZ[f]) || 1e-300;
          nx = SX[f] / A;
          ny = SY[f] / A;
          nz = SZ[f] / A;
          sx -= 0.5 * d * nx;
          sy -= 0.5 * d * ny;
          sz -= 0.5 * d * nz;
        }
        let uf = S.u[c] + Gu[i3] * sx + Gu[i3 + 1] * sy + Gu[i3 + 2] * sz,
          vf = S.v[c] + Gv[i3] * sx + Gv[i3 + 1] * sy + Gv[i3 + 2] * sz,
          wf = two ? 0 : S.w[c] + Gw[i3] * sx + Gw[i3 + 1] * sy + Gw[i3 + 2] * sz;
        // drag
        let rx = uf - q.u,
          ry = vf - q.v,
          rz = wf - q.w,
          rel = Math.sqrt(rx * rx + ry * ry + rz * rz);
        let Cc = 1;
        if (p.slip || p.brownian) {
          // mean free path of the gas; slip correction of Davies (1945)
          const lam = (mu / rho) * Math.sqrt((PI * M.M) / (2 * RU * S.T[c])),
            Kn = (2 * lam) / d;
          Cc = 1 + Kn * (1.257 + 0.4 * Math.exp(-1.1 / Kn));
        }
        const it0 = (18 * mu) / (rp * d * d * Cc); // Stokes drag rate
        let it = it0 * this.f((rho * rel * d) / mu);
        // eddies: each lives for a while and gives a fixed velocity fluctuation (Gosman and Ioannides 1983)
        let ex = 0,
          ey = 0,
          ez = 0,
          eddy = false;
        if (p.dispersion && this.up[c] > 0) {
          if (q.te <= 0) {
            q.r1 = gauss(q);
            q.r2 = gauss(q);
            q.r3 = two ? 0 : gauss(q);
            const TL = this.TL[c];
            q.te = p.life === 'fixed' ? 2 * TL : -TL * Math.log(1 - rand(q));
            const z = (this.Le[c] * it) / (rel || 1e-30);
            if (z < 1) q.te = Math.min(q.te, -Math.log(1 - z) / it);
          }
          eddy = true;
          const s = this.up[c];
          ex = s * q.r1;
          ey = s * q.r2;
          ez = s * q.r3;
          uf += ex;
          vf += ey;
          wf += ez;
          rx += ex;
          ry += ey;
          rz += ez;
          rel = Math.sqrt(rx * rx + ry * ry + rz * rz);
          it = it0 * this.f((rho * rel * d) / mu);
        }
        // other forces, as accelerations; heavier-looking particle when it drags fluid along
        const s = rho / rp;
        let bx = gx * (1 - s),
          by = gy * (1 - s),
          bz = two ? 0 : gz * (1 - s),
          I = 1,
          Dx = 0,
          Dy = 0,
          Dz = 0,
          lx = 0,
          ly = 0,
          lz = 0;
        if (p.pressure || p.virtualMass) {
          Dx = uf * Gu[i3] + vf * Gu[i3 + 1] + wf * Gu[i3 + 2];
          Dy = uf * Gv[i3] + vf * Gv[i3 + 1] + wf * Gv[i3 + 2];
          Dz = uf * Gw[i3] + vf * Gw[i3 + 1] + wf * Gw[i3 + 2];
          if (tr && o1) {
            Dx += (S.u[c] - o1.u[c]) * ndt;
            Dy += (S.v[c] - o1.v[c]) * ndt;
            Dz += (S.w[c] - o1.w[c]) * ndt;
          }
          const k = s * ((p.pressure ? 1 : 0) + (p.virtualMass ? 0.5 : 0));
          bx += k * Dx;
          by += k * Dy;
          bz += k * Dz;
          if (p.virtualMass) I = 1 + 0.5 * s;
        }
        if (p.lift) {
          // Saffman (1965) with Mei's (1992) correction for finite Reynolds number
          const ox = Gw[i3 + 1] - Gv[i3 + 2],
            oy = Gu[i3 + 2] - Gw[i3],
            oz = Gv[i3] - Gu[i3 + 1],
            om = Math.sqrt(ox * ox + oy * oy + oz * oz);
          if (om > 1e-12 && rel > 1e-12) {
            const Re = (rho * rel * d) / mu,
              be = Math.min(0.4, Math.max(0.005, (0.5 * d * om) / rel)),
              J = Re <= 40 ? (1 - 0.3314 * Math.sqrt(be)) * Math.exp(-Re / 10) + 0.3314 * Math.sqrt(be) : 0.0524 * Math.sqrt(be * Re),
              k = (J * 1.615 * d * d * Math.sqrt((rho * mu) / om)) / ((rp * PI * d * d * d) / 6);
            lx = k * (ry * oz - rz * oy);
            ly = k * (rz * ox - rx * oz);
            lz = k * (rx * oy - ry * ox);
            bx += lx;
            by += ly;
            bz += lz;
          }
        }
        if (p.brownian) {
          // Li and Ahmadi (1992): white noise held for a short time, and carried on into the next cell if that time isn't up
          if (!(q.bt > 0)) {
            const S0 = (216 * (mu / rho) * KB * S.T[c]) / (PI * PI * rho * d ** 5 * (rp / rho) ** 2 * Cc);
            q.bt = Math.min(
              tEnd - q.t,
              (cfla * hc) / Math.max(Math.hypot(q.u, q.v, q.w), Math.hypot(uf, vf, wf), 1e-30),
              (cfla * hc * cfla * hc * 3 * PI * mu * d) / (2 * KB * S.T[c] * Cc),
            ); // typically well inside a cell
            const k = Math.sqrt((PI * S0) / q.bt);
            q.b1 = k * gauss(q);
            q.b2 = k * gauss(q);
            q.b3 = two ? 0 : k * gauss(q);
          }
          bx += q.b1;
          by += q.b2;
          bz += q.b3;
        }
        /* resting or sliding on a wall: drop whatever pushes into it */
        const ta = 1 / it;
        let qx = uf + bx * ta,
          qy = vf + by * ta,
          qz = wf + bz * ta; // the speed it is heading for
        if (q.wall >= 0) {
          const en = (qx - q.u) * nx + (qy - q.v) * ny + (qz - q.w) * nz;
          if (owner[q.wall] === c && en >= 0) {
            held = true;
            const vn = q.u * nx + q.v * ny + q.w * nz,
              qn = qx * nx + qy * ny + qz * nz;
            q.u -= vn * nx;
            q.v -= vn * ny;
            q.w -= vn * nz;
            qx -= qn * nx;
            qy -= qn * ny;
            qz -= qn * nz;
            if (Math.max(Math.hypot(q.u, q.v, q.w), Math.hypot(qx, qy, qz)) < 1e-3 * this.U) {
              const i = q.wall - nInt;
              this.dep[i] += (this.span * w * rp * PI * d ** 3) / 6;
              return ['settled', S.bz[i]];
            }
          } else q.wall = -1;
        }
        /* step length: part of a cell, inside the eddy's life, and short while the parcel is still catching up with the flow */
        const sp = Math.sqrt(q.u * q.u + q.v * q.v + q.w * q.w),
          eq = Math.sqrt(qx * qx + qy * qy + qz * qz),
          lag = Math.sqrt((qx - q.u) ** 2 + (qy - q.v) ** 2 + (qz - q.w) ** 2);
        let dt = (cfla * hc) / Math.max(sp, eq, 1e-30);
        if (lag > 0.01 * eq) dt = Math.min(dt, 0.4 * ta * I);
        if (eddy) dt = Math.min(dt, Math.max(q.te, 1e-12 * dt));
        if (tEnd < Infinity) dt = Math.min(dt, tEnd - q.t);
        else if (Math.max(sp, eq) < 1e-9 * hc && !p.brownian && !eddy) return ['still', -1]; // nothing will ever move it
        if (p.brownian) dt = Math.min(dt, q.bt);
        if (water) {
          droplet(film, q.T, d, (rho * rel * d) / mu, S.T[c], this.vapourAt(c), S.s_.general.pop + S.p[c], M.kt, mu, M.cp, M.M);
          const mass = (rp * PI * d ** 3) / 6;
          if (film.m > 0) dt = Math.min(dt, (0.1 * mass) / film.m);
        }
        /* Exact motion for constant surroundings, taken with the surroundings half a step ahead (second order).
           A step that would leave the cell is cut at the face and worked out again for the shorter time. */
        const u0 = uf,
          v0 = vf,
          w0 = wf,
          itA = it,
          a0 = cf[c],
          a1 = cf[c + 1];
        let k = 0,
          vx = 0,
          vy = 0,
          vz = 0,
          cxx = 0,
          cyy = 0,
          czz = 0,
          E = 0,
          px = 0,
          py = 0,
          pz = 0,
          Re = 0,
          ds = dt,
          bf = -1,
          bs = 1,
          bt = 1;
        for (let cut = 0; cut < 2; cut++) {
          k = itA / I;
          let t2 = 1 / k;
          vx = u0 + (bx / I) * t2;
          vy = v0 + (by / I) * t2;
          vz = w0 + (bz / I) * t2;
          const hh = 0.5 * ds,
            e2 = Math.exp(-hh * k),
            z = t2 * (1 - e2),
            mx = vx * hh + (q.u - vx) * z,
            my = vy * hh + (q.v - vy) * z,
            mz = vz * hh + (q.w - vz) * z,
            wx = vx + (q.u - vx) * e2,
            wy = vy + (q.v - vy) * e2,
            wz = vz + (q.w - vz) * e2;
          uf = u0 + Gu[i3] * mx + Gu[i3 + 1] * my + Gu[i3 + 2] * mz;
          vf = v0 + Gv[i3] * mx + Gv[i3 + 1] * my + Gv[i3 + 2] * mz;
          wf = two ? 0 : w0 + Gw[i3] * mx + Gw[i3 + 1] * my + Gw[i3 + 2] * mz;
          rel = Math.sqrt((uf - wx) ** 2 + (vf - wy) ** 2 + (wf - wz) ** 2);
          Re = (rho * rel * d) / mu;
          it = it0 * this.f(Re);
          k = it / I;
          t2 = 1 / k;
          vx = uf + (bx / I) * t2;
          vy = vf + (by / I) * t2;
          vz = wf + (bz / I) * t2;
          if (held) {
            const vn = vx * nx + vy * ny + vz * nz;
            vx -= vn * nx;
            vy -= vn * ny;
            vz -= vn * nz;
          }
          cxx = t2 * (q.u - vx);
          cyy = t2 * (q.v - vy);
          czz = t2 * (q.w - vz);
          E = 1 - Math.exp(-ds * k);
          px = vx * ds + cxx * E;
          py = vy * ds + cyy * E;
          pz = vz * ds + czz * E;
          if (!cut) {
            // the first face plane the step crosses, if any
            for (let e = a0; e < a1; e++) {
              const f = cfl[e],
                own = owner[f] === c,
                sg = own ? 1 : -1,
                dn = sg * (px * SX[f] + py * SY[f] + pz * SZ[f]);
              if (dn <= 0 || (held && f === q.wall)) continue;
              const di = own
                ? (rPx[f] - ax) * SX[f] + (rPy[f] - ay) * SY[f] + (rPz[f] - az) * SZ[f]
                : -((rNx[f] - ax) * SX[f] + (rNy[f] - ay) * SY[f] + (rNz[f] - az) * SZ[f]);
              if (di >= dn * bt) continue;
              bt = di > 0 ? di / dn : 0;
              bf = f;
              bs = sg;
            }
            if (bf < 0) break;
            if (multi[c]) [bf, bs, bt] = this.which(c, ax, ay, az, px, py, pz, bf, bs, bt);
          }
          // time at which the slightly curved path meets that plane
          const f = bf,
            di =
              bs > 0
                ? (rPx[f] - ax) * SX[f] + (rPy[f] - ay) * SY[f] + (rPz[f] - az) * SZ[f]
                : -((rNx[f] - ax) * SX[f] + (rNy[f] - ay) * SY[f] + (rNz[f] - az) * SZ[f]),
            vn = bs * (vx * SX[f] + vy * SY[f] + vz * SZ[f]),
            cn = bs * (cxx * SX[f] + cyy * SY[f] + czz * SZ[f]),
            gap = t => vn * t + cn * (1 - Math.exp(-t * k)) - di;
          if (di <= 0) {
            // already on it, or a rounding error past it
            ds = E = px = py = pz = 0;
            break;
          }
          let lo = 0,
            hi = ds,
            flo = -di,
            fhi = gap(hi);
          if (fhi < 0) {
            // the second look can fall just short: reach a little further, or stay in the cell
            hi = 1.5 * ds;
            fhi = gap(hi);
            if (fhi < 0) {
              bf = -1;
              break;
            }
          }
          let t = cut ? ds : ds * bt;
          for (let e = 0; e < 40; e++) {
            const v = gap(t);
            if (Math.abs(v) < 1e-10 * di) break;
            if (v > 0) {
              hi = t;
              fhi = v;
              flo *= 0.5;
            } else {
              lo = t;
              flo = v;
              fhi *= 0.5;
            }
            t = lo - (flo * (hi - lo)) / (fhi - flo);
          }
          ds = t;
          if (cut) {
            E = 1 - Math.exp(-ds * k);
            px = vx * ds + cxx * E;
            py = vy * ds + cyy * E;
            pz = vz * ds + czz * E;
          }
        }
        const nu = vx + (q.u - vx) * (1 - E),
          nv = vy + (q.v - vy) * (1 - E),
          nw = vz + (q.w - vz) * (1 - E),
          mass = (rp * PI * d * d * d) / 6,
          flow = w * mass;
        /* what the parcel does to the flow in this cell */
        const kd = flow * it;
        let jx = kd * (px - uf * ds),
          jy = kd * (py - vf * ds),
          jz = kd * (pz - wf * ds);
        if (p.lift) {
          jx -= flow * lx * ds;
          jy -= flow * ly * ds;
          jz -= flow * lz * ds;
        }
        if (p.virtualMass) {
          const e = 0.5 * s * flow;
          jx += e * (nu - q.u - Dx * ds);
          jy += e * (nv - q.v - Dy * ds);
          jz += e * (nw - q.w - Dz * ds);
        }
        N.B[c] += kd * ds;
        N.X[c] += jx;
        N.Y[c] += jy;
        N.Z[c] += jz;
        sum.force[0] += jx;
        sum.force[1] += jy;
        sum.force[2] += jz;
        conc[c] += flow * ds;
        /* heating and evaporation */
        if (hot && ds > 0) {
          const Tg = S.T[c] + GT[i3] * (ax + 0.5 * px) + GT[i3 + 1] * (ay + 0.5 * py) + GT[i3 + 2] * (az + 0.5 * pz);
          if (water) {
            const pa = S.s_.general.pop + S.p[c],
              Y = this.vapourAt(c),
              rate = T => {
                droplet(film, T, d, Re, Tg, Y, pa, M.kt, mu, M.cp, M.M);
                return (film.q - film.m * latent(T)) / (mass * j.cp);
              },
              r1 = rate(q.T + 0.05),
              r0 = rate(q.T), // leaves the present rates in film
              l = Math.max((r0 - r1) / 0.05, 1e-12),
              grow = -Math.expm1(-l * ds),
              Tn = q.T + (r0 / l) * grow,
              Tm = q.T + (r0 / l) * (1 - grow / (l * ds || 1)); // mean over the step
            rate(Tm);
            const d2 = Math.max(0, d * d - (4 * film.m * ds) / (PI * rp * d)),
              dn = Math.sqrt(d2),
              dm = mass - (rp * PI * d2 * dn) / 6,
              // heat drawn from the gas closes the droplet's own balance exactly
              heat = mass * j.cp * (Tn - q.T) + dm * latent(Tm);
            q.T = Tn;
            q.d = dn;
            N.M[c] += w * dm;
            N.Q[c] -= w * heat;
            if (Math.abs(Tg - Tm) > 0.01) N.H[c] += w * Math.max(0, film.q / (Tg - Tm)) * ds;
            // vapour joins the gas at the droplet's temperature and speed
            N.H[c] += w * dm * CPV;
            N.Q[c] += w * dm * CPV * (q.T - at.T[c]);
            N.B[c] += w * dm;
            N.X[c] += w * dm * (nu - at.u[c]);
            N.Y[c] += w * dm * (nv - at.v[c]);
            N.Z[c] += w * dm * (nw - at.w[c]);
            sum.evaporated += this.span * w * dm;
            sum.heat -= this.span * w * heat;
          } else {
            const Nu = 2 + 0.6 * Math.sqrt(Re) * Math.cbrt((mu * M.cp) / M.kt),
              hA = PI * d * M.kt * Nu,
              e = -Math.expm1((-hA * ds) / (mass * j.cp)),
              heat = mass * j.cp * (Tg - q.T) * e;
            q.T += (Tg - q.T) * e;
            N.Q[c] -= w * heat;
            N.H[c] += w * hA * ds;
            sum.heat -= this.span * w * heat;
          }
        }
        q.x += px;
        q.y += py;
        q.z += pz;
        q.u = nu;
        q.v = nv;
        q.w = nw;
        q.t += ds;
        q.age += ds;
        if (eddy) q.te -= ds;
        if (p.brownian) q.bt -= ds;
        if (q.rec) this.record(q, bf >= nInt);
        if (water && q.d < 0.05 * q.d0) {
          // the last 0.01 % of the mass goes in one go
          const r = (w * rp * PI * q.d ** 3) / 6;
          N.M[c] += r;
          N.Q[c] -= r * latent(q.T);
          sum.evaporated += this.span * r;
          return ['evaporated', -1];
        }
        if (bf < 0) {
          still = 0;
          continue;
        }
        if (bf < nInt) {
          // into the next cell; periodic faces jump by their shift
          const own = bs > 0,
            c2 = own ? neigh[bf] : owner[bf];
          if (m.per) {
            const sx = own ? cx[c] + rPx[bf] - cx[c2] - rNx[bf] : cx[c] + rNx[bf] - cx[c2] - rPx[bf],
              sy = own ? cy[c] + rPy[bf] - cy[c2] - rNy[bf] : cy[c] + rNy[bf] - cy[c2] - rPy[bf],
              sz = own ? cz[c] + rPz[bf] - cz[c2] - rNz[bf] : cz[c] + rNz[bf] - cz[c2] - rPz[bf];
            if (Math.abs(sx) + Math.abs(sy) + Math.abs(sz) > 1e-9 * hc) {
              if (q.rec) this.breakLine(q);
              q.x -= sx;
              q.y -= sy;
              q.z -= sz;
              if (q.rec) this.record(q, true);
            }
          }
          q.c = c2;
          q.wall = -1;
          // zero-length hops around a corner are normal; many in a row mean the walk is stuck
          still = ds > 0 ? 0 : still + 1;
          if (still > 60) {
            const f = S.find(q.x, q.y, q.z);
            if (f < 0 || still > 200) {
              sum.lost++;
              return ['lost', -1];
            }
            const e = 1e-3;
            q.c = f;
            q.x += e * (cx[f] - q.x);
            q.y += e * (cy[f] - q.y);
            q.z += e * (cz[f] - q.z);
            still++;
          }
          continue;
        }
        const end = this.hit(q, bf, w, hc, bx, by, bz, it, uf, vf, wf);
        if (end) return end;
        still = ds > 1e-9 * dt ? 0 : still + 1;
        if (still > 40) {
          // pinned in a corner
          this.dep[bf - nInt] += this.span * flow;
          return ['settled', S.bz[bf - nInt]];
        }
      }
      return ['limit', -1];
    }
    // hanging nodes: of the faces crossed, the one whose outline holds the crossing point
    which(c, ax, ay, az, px, py, pz, bf, bs, bt) {
      const S = this.S,
        [SX, SY, SZ] = S.pS,
        { owner, fOff, fN, nodes: X, dim } = S.m,
        g = S.g;
      let best = [bf, bs, bt],
        off = Infinity;
      for (let e = S.cf[c]; e < S.cf[c + 1]; e++) {
        const f = S.cfl[e],
          own = owner[f] === c,
          sg = own ? 1 : -1,
          ox = own ? S.rPx[f] : S.rNx[f],
          oy = own ? S.rPy[f] : S.rNy[f],
          oz = own ? S.rPz[f] : S.rNz[f],
          dn = sg * (px * SX[f] + py * SY[f] + pz * SZ[f]);
        if (dn <= 0) continue;
        const t = Math.max(0, (sg * ((ox - ax) * SX[f] + (oy - ay) * SY[f] + (oz - az) * SZ[f])) / dn);
        if (t > bt + 0.05) continue;
        // crossing point relative to the face centroid
        const X0 = ax + t * px - ox,
          Y0 = ay + t * py - oy,
          Z0 = az + t * pz - oz,
          o = fOff[f],
          n = fOff[f + 1] - o,
          s = Math.hypot(SX[f], SY[f], SZ[f]) || 1e-300;
        let out = 0;
        if (dim === 2) {
          const a = 3 * fN[o],
            b = 3 * fN[o + 1],
            lx = X[b] - X[a],
            ly = X[b + 1] - X[a + 1],
            r = Math.abs(X0 * lx + Y0 * ly) / (lx * lx + ly * ly);
          out = Math.max(0, r - 0.5);
        } else {
          const nx = SX[f] / s,
            ny = SY[f] / s,
            nz = SZ[f] / s;
          for (const way of [1, -1]) {
            let w = 0;
            for (let k = 0; k < n; k++) {
              const a = 3 * fN[o + k],
                b = 3 * fN[o + ((k + 1) % n)],
                qx = X[a] - g.fx[f],
                qy = X[a + 1] - g.fy[f],
                qz = X[a + 2] - g.fz[f],
                lx = X[b] - X[a],
                ly = X[b + 1] - X[a + 1],
                lz = X[b + 2] - X[a + 2],
                v = way * (nx * (ly * (Z0 - qz) - lz * (Y0 - qy)) + ny * (lz * (X0 - qx) - lx * (Z0 - qz)) + nz * (lx * (Y0 - qy) - ly * (X0 - qx)));
              w = Math.max(w, -v / (Math.hypot(lx, ly, lz) || 1e-300) / Math.sqrt(s));
            }
            out = way > 0 ? w : Math.min(out, w);
          }
        }
        if (out < off - 1e-9 || (out <= off + 1e-9 && t < best[2])) {
          off = Math.min(out, off);
          best = [f, sg, t];
        }
      }
      return best;
    }
    // a parcel meets a boundary; returns its fate, or null if it carries on
    hit(q, f, w, hc, bx, by, bz, it, uf, vf, wf) {
      const S = this.S,
        i = f - S.m.nInt,
        zi = S.bz[i],
        R = this.rule[zi],
        [SX, SY, SZ] = S.pS,
        A = Math.hypot(SX[f], SY[f], SZ[f]) || 1e-300,
        nx = SX[f] / A,
        ny = SY[f] / A,
        nz = SZ[f] / A,
        flow = (w * q.inj.rho * PI * q.d ** 3) / 6;
      if (R.does === 'escape') return ['escaped', zi];
      const vn = q.u * nx + q.v * ny + q.w * nz,
        sp = Math.hypot(q.u, q.v, q.w);
      if (R.does !== 'mirror' && R.kind === 'wall' && vn > 0 && sp > 0) {
        // metal loss by sand, DNV GL recommended practice RP-O501 (ductile steel): K v^n F(angle)
        const s = Math.min(1, vn / sp),
          F = 0.6 * Math.pow(s + 7.2 * (s - s * s), 0.6) * (1 - Math.exp(-20 * Math.asin(s)));
        this.wear[i] += this.span * flow * this.p.wearK * Math.pow(sp, this.p.wearN) * F;
      }
      if (R.does === 'trap') {
        this.dep[i] += this.span * flow;
        return ['trapped', zi];
      }
      const en = R.does === 'mirror' ? 1 : R.en,
        et = R.does === 'mirror' ? 1 : R.et,
        un = -en * vn;
      this.sum.impulse[0] -= w * ((q.inj.rho * PI * q.d ** 3) / 6) * ((un - et * vn) * nx + (et - 1) * q.u);
      this.sum.impulse[1] -= w * ((q.inj.rho * PI * q.d ** 3) / 6) * ((un - et * vn) * ny + (et - 1) * q.v);
      this.sum.impulse[2] -= w * ((q.inj.rho * PI * q.d ** 3) / 6) * ((un - et * vn) * nz + (et - 1) * q.w);
      q.u = et * (q.u - vn * nx) + un * nx;
      q.v = et * (q.v - vn * ny) + un * ny;
      q.w = et * (q.w - vn * nz) + un * nz;
      // the eddy is turned back too, otherwise light particles would pile up at walls
      const rn = q.r1 * nx + q.r2 * ny + q.r3 * nz;
      if (rn > 0) {
        q.r1 -= 2 * rn * nx;
        q.r2 -= 2 * rn * ny;
        q.r3 -= 2 * rn * nz;
      }
      if (this.p.brownian) {
        const bn = q.b1 * nx + q.b2 * ny + q.b3 * nz;
        if (bn > 0) {
          q.b1 -= 2 * bn * nx;
          q.b2 -= 2 * bn * ny;
          q.b3 -= 2 * bn * nz;
        }
      }
      // too little bounce left to matter: slide along the wall instead of hopping forever
      const push = ((uf - q.u) * it + bx) * nx + ((vf - q.v) * it + by) * ny + ((wf - q.w) * it + bz) * nz;
      if (push > 0 && (un * un < 2e-3 * push * hc || q.hits > 200)) {
        q.wall = f;
        q.u -= un * nx;
        q.v -= un * ny;
        q.w -= un * nz;
      }
      q.hits++;
      return null;
    }
    vapourAt(c) {
      return this.p.vapour && this.S.s_.models.scalar ? Math.min(0.99, Math.max(0, this.S.s[c])) : +this.p.humidity || 0;
    }

    /* ---------- tracks for the viewer ---------- */
    record(q, force) {
      const r = q.rec,
        P = r.p,
        n = P.length;
      if (!force && n) {
        const g = 0.2 * this.h[q.c],
          dx = q.x - P[n - 3],
          dy = q.y - P[n - 2],
          dz = q.z - P[n - 1];
        if (dx * dx + dy * dy + dz * dz < g * g) return;
      }
      if (n > 12000) return;
      P.push(q.x, q.y, q.z);
      const c = this.p.colour;
      r.v.push(c === 'time' ? q.age : c === 'diameter' ? q.d : c === 'temperature' ? q.T : Math.hypot(q.u, q.v, q.w));
      r.t.push(q.age);
    }
    breakLine(q) {
      this.keep(q);
      q.rec = { p: [], v: [], t: [] };
    }
    keep(q) {
      if (q.rec && q.rec.p.length >= 6)
        this.lines.push({ p: Float32Array.from(q.rec.p), v: Float32Array.from(q.rec.v), t: Float32Array.from(q.rec.t) });
    }

    /* ---------- steady flow: every parcel from start to finish ---------- */
    pass() {
      this.stamp = this.S.iter;
      this.step = 0;
      this.span = 1; // sums are rates, per second
      this.set();
      this.clear();
      const p = this.p,
        limit = num(p.maxTime, Infinity),
        N = this.neu;
      for (const k in N) N[k].fill(0);
      this.look();
      if (!this.inj.length) throw Error('No injections are switched on. Turn one on under Injections.');
      const random = p.dispersion && this.S.turb ? Math.max(1, Math.round(p.tries)) : 1,
        total = this.inj.reduce((s, j) => s + Math.max(1, Math.round(j.n)), 0) * random,
        skip = Math.max(1, Math.ceil(total / Math.max(1, +p.show)));
      let serial = 0,
        missed = 0;
      for (const j of this.inj) {
        const same = (j.kind === 'point' && j.size === 'one' && !p.brownian && random === 1) || !(j.n >= 1),
          n = same ? 1 : Math.round(j.n);
        for (let i = 0; i < n; i++) {
          for (let k = 0; k < random; k++, serial++) {
            const q = this.release(j, i, n);
            if (!q) {
              missed++;
              continue;
            }
            seedOf(q, +p.seed || 1, j.i, i, k);
            const w = j.mdot / (n * random) / ((j.rho * PI * q.d ** 3) / 6);
            this.sum.in += j.mdot / (n * random);
            this.count++;
            if (serial % skip === 0) {
              q.rec = { p: [], v: [], t: [] };
              this.record(q, true);
            }
            const e = this.follow(q, limit, w) || ['limit', -1];
            this.finish(q, e, w);
          }
        }
      }
      const V = this.S.g.V;
      for (let c = 0; c < V.length; c++) this.conc[c] /= V[c];
      if (missed) this.warn = missed + ' parcels start outside the mesh and were skipped.';
      else this.warn = null;
      if (!this.count) throw Error('Every injection starts outside the mesh. Check the positions.');
      return this;
    }
    // book the end of a parcel's story
    finish(q, [what, zone], w) {
      const mass = (w * q.inj.rho * PI * q.d ** 3) / 6,
        start = (w * q.inj.rho * PI * q.d0 ** 3) / 6,
        key = q.inj.name + '|' + what + '|' + zone;
      let e = this.fates.get(key);
      if (!e)
        this.fates.set(
          key,
          (e = {
            injection: q.inj.name,
            fate: what,
            zone: zone >= 0 ? this.S.m.zones[zone].name : '',
            parcels: 0,
            mass: 0,
            start: 0,
            time: 0,
            d: 0,
            T: 0,
            u: [0, 0, 0],
          }),
        );
      e.parcels++;
      e.mass += mass;
      e.start += start;
      e.time += start * q.age;
      e.d += start * q.d;
      e.T += start * q.T;
      e.u[0] += mass * q.u;
      e.u[1] += mass * q.v;
      e.u[2] += mass * q.w;
      if (what !== 'limit' && what !== 'lost' && what !== 'still') this.stay.push([q.age, start]);
      if (q.rec) {
        this.record(q, true);
        this.keep(q);
      }
    }
    // hand the new sources to the flow, blended with the old ones
    share(r) {
      const { src: A, neu: N } = this;
      if (!this.ready) r = Math.max(r, this.S.tr ? 1 : r);
      for (const k in A) {
        const a = A[k],
          n = N[k];
        for (let c = 0; c < a.length; c++) a[c] += r * (n[c] - a[c]);
      }
      this.ready = true;
      const M = A.M;
      let any = 0;
      for (let c = 0; c < M.length; c++) any += M[c];
      this.S.msrc = any > 0 ? M : null;
    }

    /* ---------- transient flow: the cloud moves one time step with the flow ---------- */
    advance(dt) {
      const S = this.S,
        p = this.p,
        N = this.neu;
      this.step = S.step || 1;
      this.span = dt; // sums are amounts since the start
      this.look();
      for (const k in N) N[k].fill(0);
      this.sum.force.fill(0);
      this.conc.fill(0);
      const t0 = S.time - dt, // hooks run after the clock moves on
        limit = num(p.maxTime, Infinity);
      for (const j of this.inj) {
        const a = Math.max(j.t0, t0),
          b = Math.min(j.t1, t0 + dt);
        if (b <= a) continue;
        const n = Math.max(1, Math.round(j.perStep));
        for (let i = 0; i < n; i++) {
          const serial = this.serial(j),
            q = this.release(j, i, n, serial),
            m = (j.mdot * (b - a)) / n;
          if (!q) continue;
          seedOf(q, +p.seed || 1, j.i, serial, S.step);
          q.k = m / ((j.rho * PI * q.d ** 3) / 6); // particles in the parcel
          q.t = a - t0 + ((i + rand(q)) / n) * (b - a); // spread over the step
          this.sum.in += m;
          this.count++;
          this.parcels.push(q);
        }
      }
      const live = [];
      for (const q of this.parcels) {
        const e = this.follow(q, dt, q.k / dt);
        q.t = 0;
        const done = e && e[0] !== 'limit' ? e : q.age > limit ? ['limit', -1] : null;
        if (done) this.finish(q, done, q.k);
        else live.push(q);
      }
      this.parcels = live;
      const V = S.g.V;
      for (let c = 0; c < V.length; c++) this.conc[c] /= V[c]; // mean over the step
    }
    serial(j) {
      const C = this.counters || (this.counters = new Map());
      C.set(j.key, (C.get(j.key) || 0) + 1);
      return C.get(j.key);
    }

    /* ---------- results ---------- */
    report() {
      const S = this.S,
        s = this.sum,
        rows = [...this.fates.values()].map(e => ({
          injection: e.injection,
          fate: e.fate,
          zone: e.zone,
          parcels: e.parcels,
          mass: e.start,
          left: e.mass,
          share: s.in > 0 ? e.start / s.in : 0,
          time: e.start ? e.time / e.start : 0,
          d: e.start ? e.d / e.start : 0,
          T: e.start ? e.T / e.start : 0,
          momentum: e.u,
        }));
      let air = 0;
      for (const q of this.parcels) air += (q.k * q.inj.rho * PI * q.d ** 3) / 6;
      if (this.parcels.length)
        rows.push({
          injection: '',
          fate: 'moving',
          zone: '',
          parcels: this.parcels.length,
          mass: air,
          left: air,
          share: s.in > 0 ? air / s.in : 0,
          time: 0,
          d: 0,
          T: 0,
          momentum: [0, 0, 0],
        });
      const st = this.stay.slice().sort((a, b) => a[0] - b[0]),
        W = st.reduce((a, b) => a + b[1], 0),
        at = f => {
          let t = 0;
          for (const [a, b] of st) if ((t += b) >= f * W * (1 - 1e-12)) return a;
          return st.length ? st[st.length - 1][0] : 0;
        },
        mean = W ? st.reduce((a, b) => a + b[0] * b[1], 0) / W : 0;
      const walls = S.m.zones
        .map((z, k) => {
          let dep = 0,
            wear = 0,
            peak = 0,
            where = null,
            area = 0;
          for (let f = z.start; f < z.start + z.count; f++) {
            const i = f - S.m.nInt,
              r = this.wear[i] / (S.Sm[f] || 1e-300);
            dep += this.dep[i];
            wear += this.wear[i];
            area += S.Sm[f];
            if (r > peak) {
              peak = r;
              where = [S.g.fx[f], S.g.fy[f], S.g.fz[f]];
            }
          }
          return { zone: z.name, area, deposited: dep, worn: wear, peak: this.depth(peak), where };
        })
        .filter(z => z.deposited > 0 || z.worn > 0);
      return {
        transient: !!S.tr,
        parcels: this.count,
        injected: s.in,
        rows,
        stay: {
          n: st.length,
          mean,
          min: st.length ? st[0][0] : 0,
          max: st.length ? st[st.length - 1][0] : 0,
          median: at(0.5),
          p10: at(0.1),
          p90: at(0.9),
        },
        walls,
        evaporated: s.evaporated,
        heat: s.heat,
        force: s.force.slice(),
        lost: s.lost,
        steps: s.steps,
        warning: this.warn || null,
        injections: this.inj.map(j => this.about(j)),
      };
    }
    // worn metal: steady kg/m2 s to millimetres a year; transient kg/m2 so far to millimetres
    depth(r) {
      return (r / (+this.p.wearRho || 7800)) * 1000 * (this.S.tr ? 1 : 31557600);
    }
    // response time and settling speed of the typical particle, to judge a case at a glance
    about(j) {
      const S = this.S,
        rho = S.rho[0],
        mu = S.mu[0],
        gr = Math.hypot(...this.g) || 9.81,
        tau0 = (j.rho * j.d * j.d) / (18 * mu);
      let v = 0;
      for (let k = 0; k < 60; k++) v = 0.5 * (v + (tau0 * gr * Math.abs(1 - rho / j.rho)) / this.f((rho * v * j.d) / mu));
      return { name: j.name, d: j.d, response: tau0 / this.f((rho * v * j.d) / mu), settling: v, Re: (rho * v * j.d) / mu };
    }
    points() {
      const n = this.parcels.length,
        pos = new Float32Array(3 * n),
        val = new Float32Array(n),
        size = new Float32Array(n),
        k = this.p.colour;
      this.parcels.forEach((q, i) => {
        pos.set([q.x, q.y, q.z], 3 * i);
        val[i] = k === 'time' ? q.age : k === 'diameter' ? q.d : k === 'temperature' ? q.T : Math.hypot(q.u, q.v, q.w);
        size[i] = q.d;
      });
      return { pos, val, size };
    }
  }
  MR.Particles = Particles;

  /* ---------- plugging into the solver ---------- */
  const active = S => !!(S.s_.particles && S.s_.particles.on),
    coupled = S => active(S) && S.s_.particles.coupling === 'two-way',
    cloud = S => S.dpm || (S.dpm = new Particles(S));
  MR.cloud = cloud;
  (MR.ext = MR.ext || []).push({
    name: 'particles',
    init(S) {
      S.dpm = null;
      S.msrc = null;
    },
    set(S) {
      if (!coupled(S)) S.msrc = null;
      if (!active(S)) return;
      if (S.dpm) S.dpm.set();
      // droplets need the gas temperature, and their vapour rides on the tracer
      if (S.s_.particles.evaporate || S.s_.particles.heat) S.s_.models.energy = true;
      if (S.s_.particles.evaporate && S.s_.particles.vapour) S.s_.models.scalar = true;
    },
    before(S) {
      if (coupled(S) && S.s_.particles.evaporate && S.s_.species && S.s_.species.on)
        throw Error('Evaporating droplets cannot add their vapour to a gas mixture yet. Switch the gas mixture off and let the droplets carry vapour in the tracer.');
      if (S.tr || !coupled(S)) return;
      const p = S.s_.particles,
        n = Math.max(1, Math.round(num(p.every, 10)));
      if (S.iter < n || S.iter % n) return;
      const P = cloud(S).pass();
      P.share(P.ready ? Math.min(1, Math.max(0.05, num(p.relax, 0.5))) : 1);
    },
    step(S) {
      if (!S.tr || !active(S)) return;
      const P = cloud(S);
      P.advance(S.s_.run.dt);
      if (coupled(S)) P.share(1);
    },
    momentum(S, d, bu, bv, bw) {
      const P = S.dpm;
      if (!P || !P.ready || !coupled(S)) return;
      const { B, X, Y, Z } = P.src,
        { u, v, w } = P.at;
      for (let c = 0; c < B.length; c++) {
        if (!B[c]) continue;
        d[c] += B[c];
        bu[c] += X[c] + B[c] * u[c];
        bv[c] += Y[c] + B[c] * v[c];
        bw[c] += Z[c] + B[c] * w[c];
      }
    },
    energy(S, Su, Sp) {
      const P = S.dpm;
      if (!P || !P.ready || !coupled(S)) return;
      const { H, Q } = P.src,
        T = P.at.T,
        V = S.g.V,
        cp = S.s_.material.cp;
      for (let c = 0; c < H.length; c++) {
        if (!H[c] && !Q[c]) continue;
        Su[c] += (Q[c] + H[c] * T[c]) / cp / V[c];
        Sp[c] += H[c] / cp / V[c];
      }
    },
    // vapour from droplets joins the tracer
    tracer(S, Su, Sp) {
      const P = S.dpm;
      if (!S.msrc || !P || !P.p.vapour) return;
      const V = S.g.V;
      for (let c = 0; c < V.length; c++)
        if (S.msrc[c]) {
          Su[c] += S.msrc[c] / V[c];
          Sp[c] += S.msrc[c] / V[c];
        }
    },
    field(S, name, set) {
      if (!name.startsWith('particle-') || !S.s_.particles) return;
      const P = cloud(S),
        A = i => S.Sm[i + S.m.nInt] || 1e-300;
      // one-way steady runs have no regular passes: follow the particles now and then while someone is looking
      if (!S.tr && active(S) && !coupled(S) && S.iter && !(S.iter - P.stamp < 50)) P.pass();
      if (name === 'particle-concentration') return set(c => P.conc[c]);
      if (name === 'particle-deposition')
        return set(
          () => 0,
          i => P.dep[i] / A(i),
        );
      if (name === 'particle-wear')
        return set(
          () => 0,
          i => P.depth(P.wear[i] / A(i)),
        );
      if (name === 'particle-evaporation') return set(c => P.src.M[c] / S.g.V[c]);
    },
  });
  const buffers = r => (r.lines || []).flatMap(l => [l.p.buffer, l.v.buffer, l.t.buffer]);
  Object.assign((MR.commands = MR.commands || {}), {
    // steady: follow every parcel through the present flow. transient: report the cloud as it is now
    'particles.track'({ S }, o = {}) {
      if (!S) throw Error('Build a mesh and apply the settings first.');
      if (!S.s_.particles) throw Error('Turn particles on first, under Discrete Phase.');
      const P = cloud(S);
      if (o.colour) S.s_.particles.colour = o.colour;
      if (S.tr) {
        P.p.colour = S.s_.particles.colour || P.p.colour;
        return { ...P.report(), points: P.points(), lines: [] };
      }
      P.pass();
      const r = { ...P.report(), lines: P.lines };
      return [r, buffers(r)];
    },
    'particles.report': ({ S }) => (S && S.dpm ? S.dpm.report() : null),
    'particles.points': ({ S }) => (S && S.dpm ? S.dpm.points() : null),
  });
  Object.assign(MR, { droplet, particleSize: sizeOf, probit });

  /* ---------- settings on screen ---------- */
  const F = (path, label, type, extra) => ({ path, label, type, ...extra }),
    P = (path, label, type, extra) => F('particles.' + path, label, type, extra),
    has = s => !!(s.particles && s.particles.on),
    val = (s, k) => (s.particles && s.particles[k] !== undefined ? s.particles[k] : MR.particleDefaults()[k]),
    turb = s => !['laminar', 'inviscid'].includes(s.models.visc),
    trans = s => s.general.time === 'transient',
    zones = () => (MR.app && MR.app.geo ? MR.app.geo.zones.map(z => [z.name, z.name]) : [['', 'First inlet']]);
  function slot(k) {
    const b = 'injections.' + k + '.',
      of = s => ({ ...MR.injectionDefaults(), on: k === 0, ...((s.particles && s.particles.injections && s.particles.injections[k]) || {}) }),
      on = f => s => has(s) && of(s).on && (!f || f(of(s), s)),
      two = (s, l, geo) => geo && geo.dim === 3,
      I = (path, label, type, extra) => P(b + path, label, type, { ...extra, show: on(extra && extra.show) }),
      D = MR.injectionDefaults(),
      zone = P(b + 'zone', 'Boundary', 'select', { show: on(j => j.kind === 'surface') });
    // the list follows the current mesh
    Object.defineProperty(zone, 'options', { enumerable: true, get: () => [['', 'First inlet'], ...zones().filter(z => z[0])] });
    return [
      F('', 'Injection ' + (k + 1), 'heading', { show: has }),
      P(b + 'on', 'Use this injection', 'bool', { def: k === 0, show: has }),
      I('kind', 'Starts from', 'select', {
        def: D.kind,
        options: [
          ['surface', 'A boundary'],
          ['cone', 'A spray nozzle'],
          ['point', 'A point'],
          ['line', 'A line'],
        ],
      }),
      zone,
      I('spread', 'Spread over it', 'select', {
        def: D.spread,
        options: [
          ['flow', 'Evenly mixed into the flow'],
          ['area', 'Same amount per area'],
        ],
        show: j => j.kind === 'surface',
      }),
      I('x', 'Start x', 'number', { unit: 'm', def: 0, show: j => j.kind !== 'surface' }),
      I('y', 'Start y', 'number', { unit: 'm', def: 0, show: j => j.kind !== 'surface' }),
      P(b + 'z', 'Start z', 'number', { unit: 'm', def: 0, show: (s, l, geo) => on(j => j.kind !== 'surface')(s) && two(s, l, geo) }),
      I('x2', 'End x', 'number', { unit: 'm', def: 0, show: j => j.kind === 'line' }),
      I('y2', 'End y', 'number', { unit: 'm', def: 0, show: j => j.kind === 'line' }),
      P(b + 'z2', 'End z', 'number', { unit: 'm', def: 0, show: (s, l, geo) => on(j => j.kind === 'line')(s) && two(s, l, geo) }),
      I('substance', 'Made of', 'select', {
        def: D.substance,
        options: [
          ['solid', 'Solid grains'],
          ['water', 'Water'],
        ],
        help: 'Water droplets can evaporate, if that is switched on under Discrete Phase.',
      }),
      I('rho', 'Density', 'number', { unit: 'kg/m³', def: D.rho, min: 0 }),
      I('mdot', 'Mass flow', 'number', {
        unit: 'kg/s',
        def: D.mdot,
        min: 0,
        help: 'In 2D this is per metre of depth. On an axisymmetric mesh it is for the full circle.',
      }),
      I('size', 'Size', 'select', {
        def: D.size,
        options: [
          ['one', 'All the same'],
          ['rosin-rammler', 'Rosin–Rammler spread'],
          ['log-normal', 'Log-normal spread'],
        ],
      }),
      I('d', 'Diameter', 'number', {
        unit: 'm',
        def: D.d,
        min: 0,
        help: 'With a spread: the characteristic size (Rosin–Rammler, 37 % of the mass is coarser) or the size that splits the mass in half (log-normal).',
      }),
      I('q', 'Spread exponent', 'number', {
        def: D.q,
        min: 0.1,
        help: 'Higher means more even sizes. Sprays are often 2 to 4.',
        show: j => j.size === 'rosin-rammler',
      }),
      I('gsd', 'Geometric deviation', 'number', { def: D.gsd, min: 1, show: j => j.size === 'log-normal' }),
      I('dmin', 'Smallest', 'number', { unit: 'm', def: D.dmin, min: 0, show: j => j.size !== 'one' }),
      I('dmax', 'Largest', 'number', { unit: 'm', def: D.dmax, min: 0, show: j => j.size !== 'one' }),
      I('motion', 'Starting speed', 'select', {
        def: D.motion,
        options: [
          ['flow', 'Same as the flow'],
          ['speed', 'A speed, straight in'],
          ['components', 'Components'],
        ],
      }),
      I('U', 'Speed', 'number', { unit: 'm/s', def: D.U, show: j => j.motion === 'speed' }),
      I('u', 'x speed', 'number', { unit: 'm/s', def: 0, show: j => j.motion === 'components' }),
      I('v', 'y speed', 'number', { unit: 'm/s', def: 0, show: j => j.motion === 'components' }),
      P(b + 'w', 'z speed', 'number', { unit: 'm/s', def: 0, show: (s, l, geo) => on(j => j.motion === 'components')(s) && two(s, l, geo) }),
      I('nx', 'Points toward x', 'number', { def: 1, show: j => j.kind === 'cone' || (j.kind !== 'surface' && j.motion === 'speed') }),
      I('ny', 'Points toward y', 'number', { def: 0, show: j => j.kind === 'cone' || (j.kind !== 'surface' && j.motion === 'speed') }),
      P(b + 'nz', 'Points toward z', 'number', {
        def: 0,
        show: (s, l, geo) => on(j => j.kind === 'cone' || (j.kind !== 'surface' && j.motion === 'speed'))(s) && two(s, l, geo),
      }),
      I('angle', 'Half angle', 'number', { unit: '°', def: D.angle, min: 0, max: 89, show: j => j.kind === 'cone' }),
      I('hollow', 'Hollow cone', 'bool', { def: false, show: j => j.kind === 'cone' }),
      I('T', 'Temperature', 'number', { unit: 'K', def: D.T, show: (j, s) => val(s, 'heat') || val(s, 'evaporate') }),
      I('cp', 'Heat capacity', 'number', { unit: 'J/kg·K', def: D.cp, show: (j, s) => val(s, 'heat') || val(s, 'evaporate') }),
      I('n', 'Parcels', 'number', {
        def: D.n,
        min: 1,
        help: 'Each parcel stands for many particles. More give smoother results and take longer.',
        show: (j, s) => !trans(s),
      }),
      I('perStep', 'Parcels per time step', 'number', { def: D.perStep, min: 1, show: (j, s) => trans(s) }),
      I('t0', 'Starts at', 'number', { unit: 's', def: 0, show: (j, s) => trans(s) }),
      I('t1', 'Stops at', 'number', { unit: 's', opt: true, show: (j, s) => trans(s) }),
    ];
  }
  const does = (first, ...more) => F('pdo', 'Particles', 'select', { def: 0, show: has, options: [[0, first], ...more] }),
    bounce = [
      F('pen', 'Bounce across the wall', 'number', {
        def: 0.8,
        min: 0,
        max: 1,
        show: (s, l) => has(s) && +(l.pdo || 0) < 2,
        help: 'Share of the speed toward the wall that is kept after a hit.',
      }),
      F('pet', 'Speed kept along the wall', 'number', { def: 0.95, min: 0, max: 1, show: (s, l) => has(s) && +(l.pdo || 0) < 2 }),
    ],
    opening = [does('Leave here', [1, 'Bounce back'], [2, 'Stick'])];
  const T = (term, go, alias, field, note) => ({ term, go, alias: alias.split('|'), ...(field ? { field } : {}), ...(note ? { note } : {}) });
  (MR.schemaExt = MR.schemaExt || []).push({
    panels: [
      {
        id: 'particles',
        group: 'setup',
        title: 'Particles and droplets',
        alias: ['discrete phase', 'DPM', 'lagrangian', 'dust', 'spray'],
        fields: [
          P('on', 'Particles', 'bool', { def: false, help: 'Follows dust, sand or droplets through the flow.' }),
          F('', 'Every particle is followed from start to finish through the settled flow.', 'note', { show: s => has(s) && !trans(s) }),
          F('', 'The cloud moves along with the flow, step by step.', 'note', { show: s => has(s) && trans(s) }),
          P('coupling', 'Effect on the flow', 'select', {
            def: 'one-way',
            show: has,
            options: [
              ['one-way', 'None: the flow carries them'],
              ['two-way', 'They push, cool and moisten it'],
            ],
          }),
          F(
            '',
            'Worth switching on once the particles weigh more than about a tenth of the fluid they travel with, or when droplets evaporate.',
            'note',
            { show: s => has(s) && val(s, 'coupling') === 'one-way' },
          ),
          P('every', 'Update every', 'number', {
            def: 10,
            min: 1,
            unit: 'iterations',
            show: s => has(s) && !trans(s) && val(s, 'coupling') === 'two-way',
          }),
          P('relax', 'Blend of each update', 'number', {
            def: 0.5,
            min: 0.05,
            max: 1,
            show: s => has(s) && !trans(s) && val(s, 'coupling') === 'two-way',
            help: 'Lower it if the residuals jump at every update.',
          }),
          F('', 'Forces', 'heading', { show: has }),
          P('drag', 'Drag', 'select', {
            def: 'sphere',
            show: has,
            options: [
              ['sphere', 'Round grains'],
              ['shape', 'Irregular grains'],
              ['stokes', 'Stokes, very slow only'],
            ],
          }),
          P('sphericity', 'Roundness', 'number', {
            def: 1,
            min: 0.05,
            max: 1,
            show: s => has(s) && val(s, 'drag') === 'shape',
            help: 'Sphericity: 1 is a perfect sphere, crushed sand is about 0.7 to 0.8.',
          }),
          P('gravity', 'Weight and buoyancy', 'bool', { def: true, show: has, help: 'Uses the gravity set under General.' }),
          P('dispersion', 'Scatter by turbulence', 'bool', {
            def: false,
            show: s => has(s) && turb(s),
            help: 'Adds random eddies from the turbulence model. The same seed gives the same result.',
          }),
          P('tries', 'Tries per parcel', 'number', { def: 5, min: 1, show: s => has(s) && turb(s) && !trans(s) && val(s, 'dispersion') }),
          P('CL', 'Eddy time constant', 'number', { def: 0.15, min: 0, show: s => has(s) && turb(s) && val(s, 'dispersion') }),
          P('virtualMass', 'Added mass', 'bool', {
            def: false,
            show: has,
            help: 'Matters when the particles are about as light as the fluid, such as bubbles.',
          }),
          P('pressure', 'Pressure-gradient force', 'bool', { def: false, show: has, help: 'Matters in liquids.' }),
          P('lift', 'Lift in sheared flow', 'bool', { def: false, show: has, help: 'Saffman lift, for small grains near walls.' }),
          P('brownian', 'Brownian motion', 'bool', { def: false, show: has, help: 'For particles below about 1 µm in a gas.' }),
          P('slip', 'Slip correction', 'bool', {
            def: false,
            show: s => has(s) && !val(s, 'brownian'),
            help: 'Less drag on particles below about 1 µm in a gas.',
          }),
          F('', 'Heat and evaporation', 'heading', { show: has }),
          P('evaporate', 'Water droplets evaporate', 'bool', { def: false, show: has }),
          P('heat', 'Particles warm and cool', 'bool', { def: false, show: s => has(s) && !val(s, 'evaporate') }),
          P('vapour', 'Track the moisture', 'bool', {
            def: false,
            show: s => has(s) && val(s, 'evaporate'),
            help: 'The tracer becomes kilograms of water vapour per kilogram of gas. Set its inlet value to the moisture coming in.',
          }),
          P('humidity', 'Moisture in the gas', 'number', {
            def: 0,
            min: 0,
            max: 0.9,
            unit: 'kg/kg',
            show: s => has(s) && val(s, 'evaporate') && !val(s, 'vapour'),
            help: 'Air at 20 °C and 50 % humidity holds about 0.007.',
          }),
          F('', 'Wall wear', 'heading', { show: has }),
          F('', 'Worked out for every hit with the DNV GL RP-O501 formula. The values below are for steel.', 'note', { show: has }),
          P('wearK', 'Wear constant', 'number', { def: 2e-9, min: 0, show: has }),
          P('wearN', 'Speed exponent', 'number', { def: 2.6, min: 0, show: has }),
          P('wearRho', 'Wall density', 'number', { def: 7800, min: 1, unit: 'kg/m³', show: has }),
          F('', 'Tracking', 'heading', { show: has }),
          P('accuracy', 'Longest step', 'number', { def: 0.5, min: 0.02, max: 1, unit: 'cells', show: has }),
          P('maxSteps', 'Most steps', 'number', {
            def: 5000,
            min: 100,
            show: has,
            help: 'Particles still going after this are counted as still moving.',
          }),
          P('maxTime', 'Longest time', 'number', { unit: 's', opt: true, show: has }),
          P('seed', 'Random seed', 'number', { def: 1, show: s => has(s) && (val(s, 'dispersion') || val(s, 'brownian')) }),
          P('show', 'Paths to draw', 'number', { def: 150, min: 1, show: s => has(s) && !trans(s) }),
        ],
      },
      {
        id: 'injections',
        group: 'setup',
        title: 'Injections',
        alias: ['spray', 'nozzle', 'particle source', 'release'],
        note: 'Where particles start, how many, how big and how fast.',
        fields: [
          F('', 'Switch particles on first, under Discrete Phase.', 'note', { show: s => !has(s) }),
          ...slot(0),
          ...slot(1),
          ...slot(2),
          ...slot(3),
        ],
      },
    ],
    bc: {
      wall: [does('Bounce off', [2, 'Stick'], [3, 'Pass through']), ...bounce],
      'velocity-inlet': opening,
      'mass-flow-inlet': opening,
      'pressure-inlet': opening,
      'pressure-outlet': opening,
      outflow: opening,
      'far-field': opening,
    },
    results: [
      { id: 'particle-concentration', label: 'Particle concentration', unit: 'kg/m³', group: 'Particles', show: has },
      { id: 'particle-deposition', label: 'Particles stuck to walls', unit: 'kg/m²·s', group: 'Particles', show: has },
      { id: 'particle-wear', label: 'Wall wear', unit: 'mm/year', group: 'Particles', show: s => has(s) && !trans(s) },
      {
        id: 'particle-evaporation',
        label: 'Evaporation',
        unit: 'kg/m³·s',
        group: 'Particles',
        show: s => has(s) && val(s, 'coupling') === 'two-way',
      },
    ],
    search: [
      T(
        'Particles and droplets',
        'particles',
        'discrete phase model|DPM|lagrangian particles|dust|sand|powder|aerosol|soot|droplets',
        'particles.on',
      ),
      T(
        'Injections',
        'injections',
        'injection|particle source|release|surface injection|group injection|solid cone|hollow cone|atomizer|nozzle|spray|sprinkler|mist',
      ),
      T(
        'Two-way coupling',
        'particles',
        'interaction with continuous phase|two way coupling|momentum exchange|source terms|mass loading',
        'particles.coupling',
      ),
      T(
        'Turbulent dispersion',
        'particles',
        'stochastic tracking|discrete random walk|DRW|eddy lifetime|random walk|number of tries|time scale constant',
        'particles.dispersion',
      ),
      T(
        'Rosin–Rammler size spread',
        'injections',
        'size distribution|rosin rammler|diameter distribution|SMD|sauter|log-normal|lognormal|droplet size',
      ),
      T(
        'Particle drag law',
        'particles',
        'spherical drag|nonspherical|non-spherical|shape factor|sphericity|haider|cunningham|stokes',
        'particles.drag',
      ),
      T('Saffman lift', 'particles', 'shear lift|lift force on particles', 'particles.lift'),
      T('Brownian motion', 'particles', 'submicron|sub-micron|nanoparticles|cunningham slip|diffusion of particles', 'particles.brownian'),
      T('Virtual mass force', 'particles', 'added mass|bubble tracking|virtual mass', 'particles.virtualMass'),
      T(
        'Droplet evaporation',
        'particles',
        'vaporization|vaporisation|evaporating droplets|humidity|wet bulb|evaporative cooling|cooling tower|spray dryer|multicomponent',
        'particles.evaporate',
      ),
      T(
        'Erosion',
        'particles',
        'erosion rate|wear|sand erosion|finnie|oka|mclaury|DNV|wall wear|accretion',
        'particles.wearK',
        'Set the wall data here, then show Wall wear under Contours.',
      ),
      T(
        'Restitution coefficients',
        'bcs',
        'reflect|rebound|bounce|escape|trap|wall jet|wall film|particle boundary condition|normal coefficient',
        undefined,
        'Open a wall to say whether particles bounce, stick or pass.',
      ),
      T(
        'Particle results',
        'ext:particles',
        'residence time|fate|particle summary|escaped|trapped|incomplete|track summary|collection efficiency|deposition|separation efficiency',
      ),
      T('Settling', 'ext:particles', 'sedimentation|terminal velocity|settling velocity|stokes number|response time|relaxation time'),
      {
        term: 'Dense particle flow',
        go: 'particles',
        missing: true,
        alias: [
          'DDPM',
          'DEM',
          'discrete element',
          'granular',
          'fluidised bed',
          'fluidized bed',
          'packed bed',
          'collisions between particles',
          'four-way coupling',
        ],
        near: 'Particles here take up no space and never hit each other, so keep them below about a tenth of the volume.',
        field: 'particles.on',
      },
      {
        term: 'Droplet breakup',
        go: 'injections',
        missing: true,
        alias: ['TAB', 'WAVE', 'KHRT', 'SSD', 'breakup model', 'coalescence', 'atomisation', 'atomization', 'wall film model'],
        near: 'Set the size spread the nozzle gives after breakup.',
      },
    ],
    limits: {
      add: [
        {
          id: 'particles',
          text: 'Particles so crowded that they hit each other or fill real space, as in fluidised beds. Droplets that break up, merge or form a film on walls.',
        },
      ],
    },
    examples: [
      {
        id: 'mist',
        title: 'Water mist cooling a duct',
        text: 'A nozzle sprays fine water into warm, dry air. The droplets evaporate, cool the air and leave it moister.',
        template: 'channel',
        params: { L: 2, H: 0.3, nx: 110, ny: 28, bias: 2 },
        setup(s) {
          Object.assign(s.material, {
            name: 'Air, 35 °C',
            density: 'constant',
            rho: 1.146,
            mu: 1.88e-5,
            cp: 1007,
            kt: 0.0265,
            M: 28.966,
            Dm: 2.6e-5,
            Sct: 0.85,
          });
          s.models.visc = 'ke';
          s.models.energy = true;
          s.models.scalar = true;
          Object.assign(s.bc.inlet, { U: 2.5, T: 308, s: 0.008, TI: 5, mr: 20 });
          Object.assign(s.bc.outlet, { T: 308, s: 0.008 });
          Object.assign(s.ref, { rho: 1.146, U: 2.5, A: 0.3, L: 0.3 });
          s.particles = {
            on: true,
            coupling: 'two-way',
            every: 15,
            relax: 0.6,
            evaporate: true,
            vapour: true,
            dispersion: true,
            tries: 4,
            show: 120,
            injections: {
              0: {
                on: true,
                kind: 'cone',
                x: 0.15,
                y: 0.15,
                nx: 1,
                ny: 0,
                angle: 32,
                substance: 'water',
                rho: 995,
                cp: 4180,
                T: 295,
                mdot: 0.0015,
                size: 'rosin-rammler',
                d: 3.5e-5,
                q: 3,
                dmin: 8e-6,
                dmax: 8e-5,
                motion: 'speed',
                U: 12,
                n: 40,
              },
            },
          };
          s.run.iter = 300;
          s.monitors = [{ id: 'tout', name: 'Outlet temperature', kind: 'surface', zone: 'outlet', field: 'temperature', how: 'mass' }];
        },
        view: { field: 'temperature', map: 'thermal' },
      },
      {
        id: 'grit',
        title: 'Sand wearing a pipe bend',
        text: 'Air carries sand round a 90° bend. The grains can’t follow the turn, so they strike the outer wall and wear one spot.',
        template: 'elbow',
        params: { n: 32, ns: 50 },
        setup(s) {
          Object.assign(s.material, { name: 'Air, 27 °C', density: 'constant', rho: 1.161, mu: 1.846e-5, cp: 1007, kt: 0.0263, M: 28.966 });
          s.models.visc = 'ke';
          Object.assign(s.bc.inlet, { U: 25, TI: 5, mr: 20 });
          Object.assign(s.ref, { rho: 1.161, U: 25, A: 0.00196, L: 0.05 });
          s.particles = {
            on: true,
            show: 120,
            injections: {
              0: { on: true, kind: 'surface', zone: 'inlet', spread: 'flow', n: 1500, d: 1.5e-4, rho: 2650, mdot: 0.002, motion: 'flow' },
            },
          };
          s.run.iter = 150;
        },
        view: { field: 'particle-wear', map: 'thermal' },
      },
    ],
  });

  /* ---------- on the page: live tracks and a summary table (the worker skips all of this) ---------- */
  if (typeof document === 'undefined') return;
  const ui = { app: null, box: null, last: null, colour: 'speed', show: true, busy: false, again: false, note: '', t: 0 };
  const COLOURS = {
    speed: ['Speed', 'm/s'],
    time: ['Time in the flow', 's'],
    diameter: ['Diameter', 'm'],
    temperature: ['Temperature', 'K'],
    plain: ['One colour', ''],
  };
  const TELL = {
    escaped: z => 'Left through ' + z,
    trapped: z => 'Stuck to ' + z,
    settled: z => 'Came to rest on ' + z,
    evaporated: () => 'Dried up completely',
    limit: () => 'Still moving at the step limit',
    still: () => 'Stopped in still fluid',
    moving: () => 'In the flow now',
    lost: () => 'Lost by the tracker',
  };
  const pct = v => (v >= 0.9995 ? '100' : v < 0.0005 && v > 0 ? 'under 0.1' : (100 * v).toFixed(1)) + ' %';
  // one row per ending, whatever the injection
  const endings = r => {
    const m = new Map();
    for (const x of r.rows) {
      const k = x.fate + '|' + x.zone,
        e = m.get(k) || { fate: x.fate, zone: x.zone, parcels: 0, mass: 0, share: 0, time: 0 };
      e.parcels += x.parcels;
      e.time += x.time * x.mass;
      e.mass += x.mass;
      e.share += x.share;
      m.set(k, e);
    }
    return [...m.values()].sort((a, b) => b.mass - a.mass);
  };
  // tracks after a steady run, dots during a transient one
  function layer(r) {
    const V = ui.app && ui.app.viewer;
    if (!V) return;
    if (!r || !ui.show) return V.setLayer('cloud', null);
    const plain = ui.colour === 'plain',
      look = plain ? { color: getComputedStyle(document.body).color } : { map: 'current', auto: true };
    if (r.points) V.setLayer('cloud', { type: 'points', pos: r.points.pos, val: plain ? undefined : r.points.val, size: 3.5, ...look });
    else V.setLayer('cloud', { type: 'lines', lines: r.lines, width: 1.3, ...look });
  }
  async function follow(manual) {
    const app = ui.app;
    if (!app || !app.geo || !app.setup || !has(app.setup)) {
      ui.last = null;
      layer(null);
      return paint();
    }
    if (ui.busy) {
      ui.again = true;
      return;
    }
    ui.busy = true;
    paint();
    try {
      if (manual) await app.apply();
      ui.last = await app.call('particles.track', { colour: ui.colour === 'plain' ? 'speed' : ui.colour });
      ui.note = ui.last.warning || '';
      layer(ui.last);
      if (ui.last.parcels)
        app.log(
          'Particles: ' +
            endings(ui.last)
              .slice(0, 4)
              .map(e => `${pct(e.share)} ${TELL[e.fate](e.zone).replace(/^./, c => c.toLowerCase())}`)
              .join(', ') +
            '.',
        );
      if (/^particle-/.test(app.viewState.field)) app.view({ field: app.viewState.field });
    } catch (e) {
      ui.last = null;
      ui.note = e.message;
      layer(null);
      app.log(e.message, 'err');
    }
    ui.busy = false;
    paint();
    if (ui.again) {
      ui.again = false;
      follow();
    }
  }
  async function dots() {
    if (ui.busy || !has(ui.app.setup) || !trans(ui.app.setup) || performance.now() - ui.t < 160) return;
    ui.t = performance.now();
    ui.busy = true;
    try {
      const p = await ui.app.call('particles.points');
      if (p) layer({ points: p });
    } catch (e) {
      /* the next step brings another chance */
    }
    ui.busy = false;
    ui.t = performance.now();
  }
  function csv() {
    const r = ui.last,
      q = v => (/[",\n]/.test(String(v)) ? '"' + String(v).replace(/"/g, '""') + '"' : v),
      unit = r.transient ? 'kg' : 'kg/s';
    return [
      [
        'injection',
        'ending',
        'boundary',
        'parcels',
        `mass released (${unit})`,
        `mass at the end (${unit})`,
        'share',
        'mean time (s)',
        'mean diameter (m)',
        'mean temperature (K)',
      ],
      ...r.rows.map(x => [x.injection, x.fate, x.zone, x.parcels, x.mass, x.left, x.share, x.time, x.d, x.T]),
    ]
      .map(l => l.map(q).join(','))
      .join('\n');
  }
  function paint() {
    const { box, app, last: r } = ui;
    if (!box || !app) return;
    const { h } = app,
      on = app.setup && has(app.setup),
      flow = r && r.transient ? 'kg' : 'kg/s',
      n = (v, u, k = 3) => app.text(v, u, k),
      cell = (t, num) => h(num ? 'td.n' : 'td', {}, t),
      table = (head, rows) =>
        h(
          'div.table',
          {},
          h(
            'table',
            {},
            h('thead', {}, h('tr', {}, ...head.map((t, i) => h(i ? 'th.n' : 'th', {}, t)))),
            h('tbody', {}, ...rows.map(c => h('tr', {}, ...c.map((t, i) => cell(t, i > 0))))),
          ),
        );
    const kids = [];
    if (!on) {
      kids.push(
        h('p.lead', {}, 'Particles are off. Switch them on to follow dust, sand or droplets through the flow.'),
        h('div.btns', {}, h('button.btn.main', { type: 'button', onclick: () => app.select('particles') }, 'Set up particles')),
      );
      return box.replaceChildren(...kids);
    }
    const pick = h(
      'select.in',
      { id: 'pt-colour', onchange: e => ((ui.colour = e.target.value), follow()) },
      ...Object.entries(COLOURS).map(([k, v]) => h('option', { value: k }, v[0])),
    );
    pick.value = ui.colour;
    kids.push(
      h(
        'div.btns',
        {},
        h(
          'button.btn.main',
          { type: 'button', disabled: ui.busy || app.running, onclick: () => follow(true) },
          ui.busy ? 'Following…' : trans(app.setup) ? 'Update' : 'Follow the particles',
        ),
      ),
      h(
        'div.row',
        {},
        h('label', { for: 'pt-show' }, 'Show them'),
        h(
          'div.ctl',
          {},
          h(
            'label.switch',
            {},
            h('input', { type: 'checkbox', id: 'pt-show', checked: ui.show, onchange: e => ((ui.show = e.target.checked), layer(ui.last)) }),
            h('span'),
          ),
        ),
      ),
      h('div.row', {}, h('label', { for: 'pt-colour' }, 'Color By'), h('div.ctl', {}, pick)),
    );
    if (ui.note) kids.push(h('p.issue', { role: 'alert' }, ui.note));
    if (r && r.parcels) {
      if (ui.colour !== 'plain' && ui.show) {
        let lo = Infinity,
          hi = -Infinity;
        for (const v of r.points ? [r.points.val] : r.lines.map(l => l.v))
          for (let i = 0; i < v.length; i++) {
            if (v[i] < lo) lo = v[i];
            if (v[i] > hi) hi = v[i];
          }
        if (lo <= hi) kids.push(h('p.note', {}, `Colors run from ${n(lo, COLOURS[ui.colour][1])} to ${n(hi, COLOURS[ui.colour][1])}.`));
      }
      kids.push(
        h('h3', {}, 'Where they end up'),
        table(
          ['Ending', r.transient ? 'Mass' : 'Mass flow', 'Share'],
          endings(r).map(e => [TELL[e.fate](e.zone), n(e.mass, flow), pct(e.share)]),
        ),
      );
      if (r.evaporated > 0)
        kids.push(
          h('p.note', {}, `Water evaporated: ${n(r.evaporated, flow, 4)}, taking ${n(-r.heat, r.transient ? 'J' : 'W', 4)} of heat from the gas. This includes what left droplets that are still wet.`),
        );
      if (r.stay.n)
        kids.push(
          h('h3', {}, 'Time in the flow'),
          table(
            ['', 'Seconds'],
            [
              ['Average', n(r.stay.mean, 's', 4)],
              ['Half have gone after', n(r.stay.median, 's', 4)],
              ['Shortest', n(r.stay.min, 's', 4)],
              ['Longest', n(r.stay.max, 's', 4)],
            ],
          ),
        );
      if (r.walls.length) {
        const worn = r.walls.some(w => w.worn > 0),
          stuck = r.walls.some(w => w.deposited > 0),
          top = r.walls.reduce((a, b) => (b.peak > a.peak ? b : a));
        kids.push(
          h('h3', {}, 'On the walls'),
          table(
            ['Wall', ...(stuck ? ['Stuck'] : []), ...(worn ? ['Deepest wear'] : [])],
            r.walls.map(w => [w.zone, ...(stuck ? [n(w.deposited, flow)] : []), ...(worn ? [n(w.peak, r.transient ? 'mm' : 'mm/year')] : [])]),
          ),
        );
        if (worn && top.where)
          kids.push(
            h(
              'p.note',
              {},
              `The deepest wear is on ${top.zone} at ${top.where
                .slice(0, app.geo.dim)
                .map(v => n(v, 'm'))
                .join(', ')}. Wear formulas are often off by a factor of two or more, so use them to compare designs.`,
            ),
          );
      }
      kids.push(
        h('h3', {}, 'What was released'),
        table(
          ['Injection', 'Settles at', 'Catches up in'],
          r.injections.map(j => [j.name, n(j.settling, 'm/s'), n(j.response, 's')]),
        ),
        h(
          'p.note',
          {},
          `${r.parcels.toLocaleString('en-US')} parcels carrying ${n(r.injected, flow)}. The settling speed is in still fluid; the last column is how long a particle needs to pick up the speed of the flow.`,
        ),
      );
      if (r.lost) kids.push(h('p.issue', {}, `${r.lost} parcels were lost by the tracker. The mesh may have badly shaped cells.`));
      const out = [h('button.btn', { type: 'button', onclick: () => app.copy(csv()) }, 'Copy as CSV')];
      if (app.canSave && app.canSave())
        out.unshift(h('button.btn', { type: 'button', onclick: () => app.save('particles.csv', csv()) }, 'Save as CSV'));
      kids.push(h('div.btns', {}, ...out));
    } else if (!ui.busy)
      kids.push(h('p.note', {}, app.running ? 'The table appears when the run ends.' : 'Run the flow first, then follow the particles through it.'));
    box.replaceChildren(...kids);
  }
  (MR.pageExt = MR.pageExt || []).push({
    id: 'particles',
    panel: {
      group: 'results',
      title: 'Particle results',
      alias: ['residence time', 'fate', 'deposition', 'erosion', 'collection efficiency', 'particle tracks'],
    },
    mount(el, app) {
      ui.app = app;
      ui.box = el;
      paint();
    },
    unmount() {
      ui.box = null;
    },
  });
  // the app starts after this file: join in once it is there
  (function join(k) {
    const app = MR.app;
    if (!app) return k < 600 ? setTimeout(join, 100, k + 1) : undefined;
    ui.app = app;
    app.on('done', m => m.why !== 'error' && has(app.setup) && follow());
    app.on('progress', dots);
    app.on('mesh', () => {
      ui.last = null;
      layer(null);
      paint();
    });
    app.on('setup', () => {
      if (!has(app.setup) && ui.last) {
        ui.last = null;
        layer(null);
      }
      paint();
    });
  })(0);
})(typeof globalThis !== 'undefined' ? globalThis : self);
