/* Rillwork free-surface flow: two fluids that do not mix, with a sharp interface between them (volume of fluid).

   Volume fraction   planes are fitted in every mixed cell (least-squares normals refined with a reconstructed distance function), and the
                     volume that crosses a face in a time step is the exact time integral of the wetted part of the face as the plane sweeps
                     over it. A flux-corrected limiter keeps the fraction between 0 and 1 and conserves volume to round-off on any mesh.
   Momentum          one velocity field; mass fluxes are the ones that moved the interface, so heavy and light fluid carry their own momentum.
   Pressure          projection on volume fluxes with the modified pressure P = p - rho g.x. Weight and surface tension act on faces, at the
                     height of the fitted plane, in exact balance with the pressure difference, so still fluid stays still.
   Surface tension   continuum surface force with curvature from a volume-matched parabola or paraboloid through nearby planes.

   Sources: Hirt & Nichols 1981 (volume of fluid); Zalesak 1979 (flux-corrected transport); Brackbill, Kothe & Zemach 1992 (surface force);
   Francois et al. 2006 (balanced force); Roenby, Bredmose & Jasak 2016 and Scheufler & Roenby 2019 (planes and swept faces on general cells);
   Popinet 2009 (curvature from fitted surfaces). The energy-consistent face force is derived at forces(). */
(function (G) {
  'use strict';
  const MR = (G.MR = G.MR || {});
  const F64 = n => new Float64Array(n);
  const EPS = 1e-6; // fractions closer than this to 0 or 1 count as unmixed
  const WALL = 0,
    INLET = 1,
    POUT = 2,
    SYM = 3,
    PIN = 4,
    OUTF = 5,
    FAR = 6;

  /* ---------- small geometry kernels ----------
     Share of a triangle or tetrahedron lying below a level, from its corner levels in rising order. */
  function triBelow(a, b, c, l) {
    if (l <= a) return 0;
    if (l >= c) return 1;
    return l <= b ? ((l - a) * (l - a)) / ((b - a) * (c - a)) : 1 - ((c - l) * (c - l)) / ((c - a) * (c - b));
  }
  function tetBelow(a, b, c, d, l) {
    if (l <= a) return 0;
    if (l >= d) return 1;
    if (l <= b) return (l - a) ** 3 / ((b - a) * (c - a) * (d - a));
    if (l >= c) return 1 - (d - l) ** 3 / ((d - a) * (d - b) * (d - c));
    const ac = (l - a) / (c - a),
      ad = (l - a) / (d - a),
      bc = (l - b) / (c - b),
      bd = (l - b) / (d - b);
    return ac * ad + ac * bd * (1 - ad) + bc * bd * (1 - ac);
  }
  // integral over the level of the wetted share of a segment (corner levels p <= q) or triangle (a <= b <= c)
  const segSwept = (p, q, l) => (l <= p ? 0 : l >= q ? l - (p + q) / 2 : ((l - p) * (l - p)) / (2 * (q - p)));
  const segWet = (p, q, l) => (l <= p ? 0 : l >= q ? 1 : (l - p) / (q - p));
  function triSwept(a, b, c, l) {
    if (l <= a) return 0;
    if (l >= c) return l - (a + b + c) / 3;
    if (l <= b) return (l - a) ** 3 / (3 * (b - a) * (c - a));
    return l - (a + b + c) / 3 + (c - l) ** 3 / (3 * (c - a) * (c - b));
  }

  class FreeSurface {
    constructor(S) {
      Object.defineProperty(this, 'S', { value: S, writable: true }); // hidden, so that copying a solution never walks round in a circle
      const m = S.m,
        nc = m.nc,
        nf = m.nf,
        nb = S.nb,
        { cf, cfl } = S;
      this.two = S.two;
      for (const k of ['al', 'P', 'r0', 'lam', 'size', 'kap', 'psi', 'Pp', 'Pm', 'low', 'hx', 'hy', 'hz', 'b0', 'b1', 'b2', 'rA', 'rb'])
        this[k] = F64(nc);
      for (const k of ['n', 'xc', 'A', 'ur', 'Gu', 'Gv', 'Gw', 'tmp']) this[k] = F64(3 * nc);
      for (const k of ['phi', 'W', 'dA', 'ph', 'cf_', 'B']) this[k] = F64(nf);
      for (const k of ['ab', 'pw', 'fed', 'fedAt', 'levAt', 'levIn']) this[k] = F64(nb);
      this.on = new Uint8Array(nc);
      this.frag = new Uint8Array(nc);
      this.seen = new Int32Array(nc).fill(-1);
      this.tick = 0;
      this.list = new Int32Array(nc);
      this.nl = 0;
      this.near = new Array(nc);
      this.poly = new Array(nc);
      if (m.per && m.per.length) {
        this.sh = F64(3 * m.nInt);
        for (const p of m.per) for (let f = p.start; f < p.start + p.count; f++) this.sh.set(p.T, 3 * f);
        this.across = new Uint8Array(m.nInt);
        for (const p of m.per) this.across.fill(1, p.start, p.start + p.count);
      }
      // cell nodes, and the cells around every node; faces of a periodic pair carry the nodes of the owner's side only
      const nn = m.nodes.length / 3,
        stamp = new Int32Array(nn).fill(-1),
        cn = [],
        co = new Int32Array(nc + 1);
      let ms = 0;
      for (let c = 0; c < nc; c++) {
        let ns = 0;
        for (let q = cf[c]; q < cf[c + 1]; q++) {
          const f = cfl[q];
          ns += this.two ? 1 : m.fOff[f + 1] - m.fOff[f];
          if (this.sh && f < m.nInt && this.across[f] && m.owner[f] !== c) continue;
          for (let k = m.fOff[f]; k < m.fOff[f + 1]; k++)
            if (stamp[m.fN[k]] !== c) {
              stamp[m.fN[k]] = c;
              cn.push(m.fN[k]);
            }
        }
        co[c + 1] = cn.length;
        ms = Math.max(ms, ns);
      }
      this.cn = Int32Array.from(cn);
      this.cno = co;
      const no = (this.no = new Int32Array(nn + 1));
      for (const v of this.cn) no[v + 1]++;
      for (let i = 0; i < nn; i++) no[i + 1] += no[i];
      const pos = no.slice(),
        nl = (this.ncl = new Int32Array(cn.length));
      for (let c = 0; c < nc; c++) for (let k = co[c]; k < co[c + 1]; k++) nl[pos[this.cn[k]]++] = c;
      let h = 1e300;
      for (let c = 0; c < nc; c++) h = Math.min(h, Math.pow(S.pV[c], 1 / S.D));
      this.h = h;
      this.sv = F64(ms + 4); // simplex volumes and sorted corner levels of the cell being worked on
      this.sl = F64(4 * ms + 16);
      this.pt = F64(3 * (4 * ms + 16));
      if (this.sh) {
        this.far = new Array(nc); // offsets of neighbours seen across a periodic pair
        this.images();
      }
      // least-squares map from face-normal fluxes to a cell vector
      const M = (this.M = F64(6 * nc)),
        g = S.g;
      for (let f = 0; f < nf; f++) {
        const s = S.Sm[f];
        if (!(s > 1e-290)) continue;
        const x = g.Sx[f],
          y = g.Sy[f],
          z = g.Sz[f];
        for (const c of f < m.nInt ? [m.owner[f], m.neigh[f]] : [m.owner[f]]) {
          const k = 6 * c;
          M[k] += (x * x) / s;
          M[k + 1] += (x * y) / s;
          M[k + 2] += (x * z) / s;
          M[k + 3] += (y * y) / s;
          M[k + 4] += (y * z) / s;
          M[k + 5] += (z * z) / s;
        }
      }
      for (let c = 0; c < nc; c++) invert(M, 6 * c, this.two);
      this.amg = new MR.AMG(nc, S.ia, S.ja);
      this.age = 0;
      this.fg = 0.3; // safety factors on the ripple limits: gravity, surface tension
      this.fs = 0.7;
      this.reach = 1.5; // reach of the curvature fit, in cells squared
      this.info = { dt: 0, sub: 0, co: 0, volume: 0, lost: 0 };
      this.dt = 0;
    }
    /* ---------- settings ---------- */
    set() {
      const S = this.S,
        v = S.s_.vof,
        num = (x, d) => (x === undefined || x === '' || !isFinite(+x) ? d : +x);
      this.r1 = num(v.rho1, 998.2);
      this.r2 = num(v.rho2, 1.225);
      this.m1 = S.inv ? 0 : num(v.mu1, 1.002e-3);
      this.m2 = S.inv ? 0 : num(v.mu2, 1.789e-5);
      this.sigma = Math.max(0, num(v.sigma, 0));
      this.co = num(v.co, 1);
      this.coi = num(v.coi, 0.4);
      this.nCorr = Math.max(2, Math.round(num(v.correctors, 3)));
      if (!(this.r1 > 0) || !(this.r2 > 0)) throw Error('Both phases need a density above zero.');
      if (!(this.m1 >= 0) || !(this.m2 >= 0)) throw Error('Viscosity cannot be negative.');
      this.gvec = S.s_.general.gravity.map(Number);
      this.g = Math.hypot(...this.gvec);
      const zb = S.zb;
      // inlets bring liquid and outlets return gas unless told otherwise
      const given = x => x !== undefined && x !== '';
      this.vf = zb.map(b => MR.expr(given(b.vf) ? b.vf : /inlet/.test(b.type) ? 1 : 0));
      this.moves = zb.map(b => /\bt\b/.test(String(b.vf)));
      this.lev = zb.map(b => {
        if (!(b.open === undefined ? given(b.level) : b.open)) return null;
        if (!this.g) throw Error('An open channel needs gravity. Set it under General.');
        return MR.expr(given(b.level) ? b.level : 0);
      });
      this.fedAt.fill(NaN);
      this.levAt.fill(NaN);
      // pressures set on boundaries hold at the highest open point; lower down the weight of the gas is added
      this.high = 1e300;
      for (let f = S.m.nInt; f < S.m.nf; f++) {
        const k = S.kind[f - S.m.nInt];
        if (k === POUT || k === PIN) this.high = Math.min(this.high, this.weight(f));
      }
      const rad = x => (Math.min(175, Math.max(5, x)) * Math.PI) / 180;
      this.angle = rad(num(v.angle, 90));
      this.ang = zb.map(b => (b.wet === 'own' || (!b.wet && given(b.contact)) ? rad(num(b.contact, 90)) : this.angle));
      S.vofWall = this.pw;
    }
    props() {
      const { al, r1, r2, m1, m2 } = this,
        { rho, mu } = this.S;
      for (let c = 0; c < al.length; c++) {
        rho[c] = r2 + al[c] * (r1 - r2);
        mu[c] = m2 + al[c] * (m1 - m2);
      }
    }
    // gravity times position at a face: minus g times height
    weight(f) {
      const g = this.S.g,
        G = this.gvec;
      return G[0] * g.fx[f] + G[1] * g.fy[f] + G[2] * g.fz[f];
    }
    // fraction, density, flux and pressure on the boundary; called once in every boundary pass
    bc() {
      const S = this.S,
        m = S.m,
        g = S.g,
        { al, ab, r1, r2, m1, m2 } = this;
      for (let f = m.nInt; f < m.nf; f++) {
        const i = f - m.nInt,
          c = m.owner[f],
          q = S.bz[i],
          k = S.kind[i],
          open = k === POUT || k === PIN;
        let a = al[c];
        if (open) {
          const G = this.weight(f);
          S.pb[i] += r2 * (G - this.high);
          if (this.lev[q]) {
            const L = this.lev[q](S.env(f));
            if (L !== this.levAt[i]) {
              this.levAt[i] = L;
              this.levIn[i] = this.below(c, L);
            }
            S.pb[i] += (r1 - r2) * this.levIn[i] * (this.g * L + G);
          }
        }
        if (k === INLET || (open && this.phi[f] < 0)) a = this.lev[q] ? this.wetShare(f, this.lev[q](S.env(f))) : this.fraction(f, i, q);
        ab[i] = a;
        S.rhob[i] = r2 + a * (r1 - r2);
        S.mub[i] = m2 + a * (m1 - m2);
        if (k === INLET) {
          this.phi[f] = S.ub[i] * g.Sx[f] + S.vb[i] * g.Sy[f] + S.wb[i] * g.Sz[f];
          S.md[f] = S.rhob[i] * this.phi[f];
        }
      }
    }
    // share of a cell that lies below a flat level, measured upwards against gravity
    below(c, L) {
      const n = this.g ? this.gvec.map(x => -x / this.g) : [0, 1, 0],
        g = this.S.g;
      this.levels(c, n[0], n[1], n[2]);
      return this.share(L - (n[0] * g.cx[c] + n[1] * g.cy[c] + n[2] * g.cz[c]));
    }
    // share of a face that lies below a flat level
    wetShare(f, L) {
      const { m, g } = this.S,
        X = m.nodes,
        o = m.fOff[f],
        e = m.fOff[f + 1],
        G = this.gvec,
        up = v => -(G[0] * X[v] + G[1] * X[v + 1] + G[2] * X[v + 2]) / this.g;
      if (this.two) {
        const a = up(3 * m.fN[o]),
          b = up(3 * m.fN[o + 1]);
        return segWet(Math.min(a, b), Math.max(a, b), L);
      }
      const t = -this.weight(f) / this.g;
      let s = 0,
        w = 0;
      for (let i = o; i < e; i++) {
        const A = 3 * m.fN[i],
          B = 3 * m.fN[i + 1 < e ? i + 1 : o],
          a = [X[A] - g.fx[f], X[A + 1] - g.fy[f], X[A + 2] - g.fz[f]],
          b = [X[B] - g.fx[f], X[B + 1] - g.fy[f], X[B + 2] - g.fz[f]],
          ar = Math.hypot(...cross(a, b)),
          l = [up(A), up(B), t].sort((p, q) => p - q);
        s += ar * triBelow(l[0], l[1], l[2], L);
        w += ar;
      }
      return w ? s / w : 0;
    }
    // liquid fraction entering through a face: the formula averaged over the face, kept until time moves on
    fraction(f, i, q) {
      const S = this.S,
        E = this.vf[q],
        cut = v => Math.min(1, Math.max(0, +v));
      if (E.constant) return cut(E.value);
      if (this.fedAt[i] === S.time || (this.fedAt[i] === this.fedAt[i] && !this.moves[q])) return this.fed[i];
      const m = S.m,
        X = m.nodes,
        o = m.fOff[f],
        e = m.fOff[f + 1],
        F = S.env(f),
        K = this.two ? 16 : 4;
      let s = 0,
        w = 0;
      if (this.two) {
        const A = 3 * m.fN[o],
          B = 3 * m.fN[o + 1];
        for (let k = 0; k < K; k++) {
          const t = (k + 0.5) / K;
          s += cut(E({ ...F, x: X[A] + t * (X[B] - X[A]), y: X[A + 1] + t * (X[B + 1] - X[A + 1]) }));
          w++;
        }
      } else
        for (let j = o; j < e; j++) {
          const A = 3 * m.fN[j],
            B = 3 * m.fN[j + 1 < e ? j + 1 : o],
            a = [X[A] - F.x, X[A + 1] - F.y, X[A + 2] - F.z],
            b = [X[B] - F.x, X[B + 1] - F.y, X[B + 2] - F.z],
            ar = Math.hypot(a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]);
          for (let p = 0; p < K; p++)
            for (let r = 0; r < K - p; r++)
              for (let t = 0; t < (p + r < K - 1 ? 2 : 1); t++) {
                const x = (p + (1 + t) / 3) / K,
                  y = (r + (1 + t) / 3) / K;
                s += ar * cut(E({ ...F, x: F.x + x * a[0] + y * b[0], y: F.y + x * a[1] + y * b[1], z: F.z + x * a[2] + y * b[2] }));
                w += ar;
              }
        }
      this.fedAt[i] = S.time;
      return (this.fed[i] = w ? s / w : 0);
    }
    /* ---------- starting shape ---------- */
    fill() {
      const S = this.S,
        v = S.s_.vof,
        nc = S.m.nc,
        { al } = this;
      al.fill(0);
      this.on.fill(0);
      const has = x => x !== undefined && x !== '',
        kind = !has(v.init) && !has(v.level) ? 'none' : v.fill || (has(v.init) ? 'expr' : 'level');
      if (kind === 'level' && has(v.level)) {
        // a flat pool: exact cut of every cell by a plane square to gravity
        const G = this.g,
          n = G ? this.gvec.map(x => -x / G) : [0, 1, 0];
        for (let c = 0; c < nc; c++) {
          al[c] = this.below(c, +v.level);
          if (al[c] > EPS && al[c] < 1 - EPS) {
            this.on[c] = 1;
            this.n.set(n, 3 * c);
          }
        }
      } else if (kind === 'expr' && has(v.init)) {
        const E = MR.expr(v.init),
          at = (x, y, z) => Math.min(1, Math.max(0, +E({ x, y, z, t: 0 })));
        for (let c = 0; c < nc; c++) al[c] = this.average(c, at);
      }
      for (let c = 0; c < nc; c++)
        if (al[c] < EPS) al[c] = 0;
        else if (al[c] > 1 - EPS) al[c] = 1;
      // a surface lying exactly on mesh lines leaves no mixed cell for surface tension and contact angle to act on: put a trace of liquid above it
      const { nInt, owner, neigh } = S.m,
        trace = [];
      for (let f = 0; f < nInt; f++) if (Math.abs(al[owner[f]] - al[neigh[f]]) === 1) trace.push(al[owner[f]] ? neigh[f] : owner[f]);
      for (const c of trace) al[c] = 10 * EPS;
    }
    // cell average of a function that is mostly constant, by finer sampling only where the corners disagree
    average(c, fn) {
      const { S, two } = this,
        m = S.m,
        g = S.g,
        X = m.nodes,
        o = [g.cx[c], g.cy[c], g.cz[c]],
        v0 = fn(o[0], o[1], o[2]);
      let same = true;
      for (let k = this.cno[c]; k < this.cno[c + 1] && same; k++) {
        const v = 3 * this.cn[k];
        for (const t of [0.999, 0.5])
          if (fn(o[0] + t * (X[v] - o[0]), o[1] + t * (X[v + 1] - o[1]), o[2] + t * (X[v + 2] - o[2])) !== v0) same = false;
      }
      if (same) return v0;
      let s = 0,
        w = 0;
      const K = two ? 16 : 6;
      for (let q = S.cf[c]; q < S.cf[c + 1]; q++) {
        const f = S.cfl[q],
          a = m.fOff[f],
          e = m.fOff[f + 1],
          far = this.sh && f < m.nInt && m.owner[f] !== c,
          O = far ? [0, 1, 2].map(d => o[d] - this.sh[3 * f + d]) : o; // the cell centre as the face's own side sees it
        if (two) {
          const A = 3 * m.fN[a],
            B = 3 * m.fN[a + 1],
            ax = X[A] - O[0],
            ay = X[A + 1] - O[1],
            bx = X[B] - O[0],
            by = X[B + 1] - O[1],
            ar = Math.abs(ax * by - ay * bx) / (K * K);
          for (let i = 0; i < K; i++)
            for (let j = 0; j < K - i; j++)
              for (let t = 0; t < (i + j < K - 1 ? 2 : 1); t++) {
                const p = (i + (1 + t) / 3) / K,
                  r = (j + (1 + t) / 3) / K;
                s += ar * fn(o[0] + p * ax + r * bx, o[1] + p * ay + r * by, 0);
                w += ar;
              }
        } else
          for (let k = a; k < e; k++) {
            const A = 3 * m.fN[k],
              B = 3 * m.fN[k + 1 < e ? k + 1 : a],
              p = [X[A] - O[0], X[A + 1] - O[1], X[A + 2] - O[2]],
              r = [X[B] - O[0], X[B + 1] - O[1], X[B + 2] - O[2]],
              t = [g.fx[f] - O[0], g.fy[f] - O[1], g.fz[f] - O[2]],
              vo = Math.abs(p[0] * (r[1] * t[2] - r[2] * t[1]) + p[1] * (r[2] * t[0] - r[0] * t[2]) + p[2] * (r[0] * t[1] - r[1] * t[0]));
            for (let i = 0; i < K; i++)
              for (let j = 0; j < K - i; j++)
                for (let l = 0; l < K - i - j; l++) {
                  const x = (i + 0.25) / K,
                    y = (j + 0.25) / K,
                    z = (l + 0.25) / K;
                  s += vo * fn(o[0] + x * p[0] + y * r[0] + z * t[0], o[1] + x * p[1] + y * r[1] + z * t[1], o[2] + x * p[2] + y * r[2] + z * t[2]);
                  w += vo;
                }
          }
      }
      return s / w;
    }
    // start from the settings: shape of the liquid, still fluid unless velocities were given
    reset(o = {}) {
      const S = this.S;
      this.set();
      this.fill();
      this.info.lost = 0;
      if (o.mode !== 'values' && o.mode !== 'expr') for (const k of ['u', 'v', 'w']) S[k].fill(0);
      this.restart();
    }
    // set off from the liquid and the velocities there are now
    restart() {
      const S = this.S,
        m = S.m,
        g = S.g;
      this.P.fill(0);
      this.A.fill(0);
      this.phi.fill(0);
      S.md.fill(0);
      this.dt = 0;
      this.cold = this.begun = this.stale = true;
      S.props(1, true);
      S.applyBC();
      S.applyBC();
      for (let f = 0; f < m.nInt; f++) {
        const a = S.fw[f],
          b = 1 - a,
          P = m.owner[f],
          N = m.neigh[f];
        this.phi[f] = (a * S.u[P] + b * S.u[N]) * g.Sx[f] + (a * S.v[P] + b * S.v[N]) * g.Sy[f] + (a * S.w[P] + b * S.w[N]) * g.Sz[f];
      }
      this.planes();
      this.project();
      this.forces();
      this.pressure();
      S.uf.set(this.phi);
      S.ubar.set(this.phi);
      this.measure();
    }
    // make the starting velocities conserve volume; otherwise what flows in during the first step would vanish
    project() {
      const S = this.S,
        { phi, P, A, B, rA } = this;
      if (!phi.some(x => x)) return;
      (this.po || (this.po = F64(S.m.nf))).set(phi);
      B.fill(0);
      for (let c = 0; c < S.m.nc; c++) rA[c] = 1 / S.rho[c];
      this.kick = true;
      for (let k = 0; k < 3; k++) this.correct(1, true, k === 2);
      this.kick = false;
      for (let c = 0; c < S.m.nc; c++) {
        S.u[c] += A[3 * c];
        S.v[c] += A[3 * c + 1];
        if (!S.two) S.w[c] += A[3 * c + 2];
      }
      P.fill(0);
      A.fill(0);
    }
    /* ---------- fitting planes ----------
       Normals point from liquid to gas; the plane sits at level lam above the cell centre along the normal. */
    levels(c, nx, ny, nz) {
      const S = this.S,
        m = S.m,
        g = S.g,
        X = m.nodes,
        { cf, cfl } = S,
        { fOff, fN, owner, nInt } = m,
        { sv, sl, sh } = this,
        cx = g.cx[c],
        cy = g.cy[c],
        cz = g.cz[c];
      let k = 0,
        lo = 0,
        hi = 0,
        tot = 0;
      for (let q = cf[c]; q < cf[c + 1]; q++) {
        const f = cfl[q],
          o = fOff[f],
          e = fOff[f + 1],
          far = sh && f < nInt && owner[f] !== c,
          ox = cx - (far ? sh[3 * f] : 0),
          oy = cy - (far ? sh[3 * f + 1] : 0),
          oz = cz - (far ? sh[3 * f + 2] : 0);
        if (this.two) {
          const A = 3 * fN[o],
            B = 3 * fN[o + 1],
            ax = X[A] - ox,
            ay = X[A + 1] - oy,
            bx = X[B] - ox,
            by = X[B + 1] - oy,
            la = nx * ax + ny * ay,
            lb = nx * bx + ny * by,
            p = Math.min(la, lb),
            r = Math.max(la, lb),
            v = Math.abs(ax * by - ay * bx) / 2;
          if (p < lo) lo = p;
          if (r > hi) hi = r;
          sl[4 * k] = Math.min(p, 0);
          sl[4 * k + 1] = p > 0 ? p : r < 0 ? r : 0;
          sl[4 * k + 2] = Math.max(r, 0);
          sv[k++] = v;
          tot += v;
        } else {
          const tx = g.fx[f] - ox,
            ty = g.fy[f] - oy,
            tz = g.fz[f] - oz,
            lt = nx * tx + ny * ty + nz * tz;
          for (let i = o; i < e; i++) {
            const A = 3 * fN[i],
              B = 3 * fN[i + 1 < e ? i + 1 : o],
              ax = X[A] - ox,
              ay = X[A + 1] - oy,
              az = X[A + 2] - oz,
              bx = X[B] - ox,
              by = X[B + 1] - oy,
              bz = X[B + 2] - oz,
              la = nx * ax + ny * ay + nz * az,
              lb = nx * bx + ny * by + nz * bz,
              v = Math.abs(ax * (by * tz - bz * ty) + ay * (bz * tx - bx * tz) + az * (bx * ty - by * tx)) / 6;
            if (la < lo) lo = la;
            if (la > hi) hi = la;
            sort4(sl, 4 * k, 0, lt, la, lb);
            sv[k++] = v;
            tot += v;
          }
        }
      }
      this.ns = k;
      this.lo = lo;
      this.hi = hi;
      this.tot = tot;
    }
    share(l) {
      const { sv, sl, ns, two } = this;
      let s = 0;
      for (let i = 0; i < ns; i++) {
        const k = 4 * i;
        s += sv[i] * (two ? triBelow(sl[k], sl[k + 1], sl[k + 2], l) : tetBelow(sl[k], sl[k + 1], sl[k + 2], sl[k + 3], l));
      }
      return s / this.tot;
    }
    // place the plane so that it cuts off exactly the cell's liquid volume, then find the middle of the cut
    fit(c) {
      const n = this.n,
        nx = n[3 * c],
        ny = n[3 * c + 1],
        nz = n[3 * c + 2],
        t = this.al[c];
      this.levels(c, nx, ny, nz);
      let a = this.lo,
        b = this.hi,
        fa = -t,
        fb = 1 - t,
        l = 0,
        side = 0;
      const tiny = 1e-14 * (b - a);
      for (let it = 0; it < 80; it++) {
        l = (a * fb - b * fa) / (fb - fa);
        if (!(l > a && l < b)) l = (a + b) / 2;
        const f = this.share(l) - t;
        if (Math.abs(f) < 1e-14) break;
        if (f > 0) {
          b = l;
          fb = f;
          if (side === 1) fa /= 2;
          side = 1;
        } else {
          a = l;
          fa = f;
          if (side === -1) fb /= 2;
          side = -1;
        }
        if (b - a < tiny) break;
      }
      this.lam[c] = l;
      this.section(c, nx, ny, nz, l);
    }
    section(c, nx, ny, nz, l) {
      const S = this.S,
        m = S.m,
        g = S.g,
        X = m.nodes,
        { cf, cfl } = S,
        { fOff, fN, owner, nInt } = m,
        { pt, sh, xc } = this,
        cx = g.cx[c],
        cy = g.cy[c],
        cz = g.cz[c];
      let k = 0;
      for (let q = cf[c]; q < cf[c + 1]; q++) {
        const f = cfl[q],
          o = fOff[f],
          e = fOff[f + 1],
          far = sh && f < nInt && owner[f] !== c,
          ox = cx - (far ? sh[3 * f] : 0),
          oy = cy - (far ? sh[3 * f + 1] : 0),
          oz = cz - (far ? sh[3 * f + 2] : 0),
          k0 = k;
        for (let i = o; i < e; i++) {
          if (this.two && i > o) break;
          const A = 3 * fN[i],
            B = 3 * fN[i + 1 < e ? i + 1 : o],
            ax = X[A] - ox,
            ay = X[A + 1] - oy,
            az = X[A + 2] - oz,
            bx = X[B] - ox,
            by = X[B + 1] - oy,
            bz = X[B + 2] - oz,
            la = nx * ax + ny * ay + nz * az,
            lb = nx * bx + ny * by + nz * bz;
          if (la < l === lb < l) continue;
          const t = (l - la) / (lb - la);
          pt[3 * k] = ax + t * (bx - ax);
          pt[3 * k + 1] = ay + t * (by - ay);
          pt[3 * k + 2] = az + t * (bz - az);
          k++;
        }
        if (!this.two && (k - k0) % 2) k = k0; // an odd count means the plane only touches this face
      }
      let mx = nx * l,
        my = ny * l,
        mz = nz * l,
        size = 0;
      if (this.two) {
        if (k >= 2) {
          mx = (pt[0] + pt[3]) / 2;
          my = (pt[1] + pt[4]) / 2;
          size = Math.hypot(pt[0] - pt[3], pt[1] - pt[4]);
          this.poly[c] = [cx + pt[0], cy + pt[1], cx + pt[3], cy + pt[4]];
        } else this.poly[c] = null;
      } else if (k >= 4) {
        let x = 0,
          y = 0,
          z = 0,
          sx = 0,
          sy = 0,
          sz = 0;
        for (let i = 0; i < k; i++) {
          x += pt[3 * i] / k;
          y += pt[3 * i + 1] / k;
          z += pt[3 * i + 2] / k;
        }
        const P = new Float64Array(3 * k + 3);
        P[0] = x + cx;
        P[1] = y + cy;
        P[2] = z + cz;
        for (let i = 0; i < k; i += 2) {
          const a = 3 * i,
            b = a + 3,
            ux = pt[a] - x,
            uy = pt[a + 1] - y,
            uz = pt[a + 2] - z,
            vx = pt[b] - x,
            vy = pt[b + 1] - y,
            vz = pt[b + 2] - z,
            ar = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
          size += ar;
          sx += (ar * (pt[a] + pt[b] + x)) / 3;
          sy += (ar * (pt[a + 1] + pt[b + 1] + y)) / 3;
          sz += (ar * (pt[a + 2] + pt[b + 2] + z)) / 3;
          for (let j = 0; j < 6; j++) P[3 + a + j] = pt[a + j] + (j % 3 === 0 ? cx : j % 3 === 1 ? cy : cz);
        }
        if (size > 0) {
          mx = sx / size;
          my = sy / size;
          mz = sz / size;
        }
        this.poly[c] = P;
      } else this.poly[c] = null;
      xc[3 * c] = cx + mx;
      xc[3 * c + 1] = cy + my;
      xc[3 * c + 2] = cz + mz;
      this.size[c] = size;
    }
    // the node that each node on a periodic pair corresponds to on the other side
    images() {
      const m = this.S.m,
        X = m.nodes,
        img = (this.img = new Map()),
        link = (v, w, T) => {
          const l = img.get(v) || img.set(v, []).get(v);
          if (!l.some(q => q[0] === w)) l.push([w, T]);
        };
      for (const p of m.per)
        for (let f = p.start; f < p.start + p.count; f++)
          for (let k = m.fOff[f]; k < m.fOff[f + 1]; k++) {
            const v = m.fN[k],
              N = m.neigh[f];
            let w = -1,
              b = (1e-3 * this.h) ** 2;
            for (let q = this.cno[N]; q < this.cno[N + 1]; q++) {
              const j = this.cn[q],
                d = (X[3 * v] + p.T[0] - X[3 * j]) ** 2 + (X[3 * v + 1] + p.T[1] - X[3 * j + 1]) ** 2 + (X[3 * v + 2] + p.T[2] - X[3 * j + 2]) ** 2;
              if (j !== v && d < b) {
                b = d;
                w = j;
              }
            }
            if (w < 0) continue;
            link(v, w, p.T);
            link(
              w,
              v,
              p.T.map(x => -x),
            );
          }
    }
    // cells that share a node with cell c, also across periodic pairs
    around(c) {
      if (this.near[c]) return this.near[c];
      const { cno: co, cn, no, ncl, img } = this,
        out = [],
        off = [];
      this.tick++;
      const t = this.tick,
        s = this.seen;
      let any = false;
      s[c] = t;
      const take = (v, T) => {
        for (let q = no[v]; q < no[v + 1]; q++)
          if (s[ncl[q]] !== t) {
            s[ncl[q]] = t;
            out.push(ncl[q]);
            if (img) off.push(T[0], T[1], T[2]);
          }
      };
      const O = [0, 0, 0];
      for (let k = co[c]; k < co[c + 1]; k++) take(cn[k], O);
      if (img)
        for (let k = co[c]; k < co[c + 1]; k++) {
          if (!img.has(cn[k])) continue;
          const seen = new Set([cn[k]]),
            todo = [[cn[k], O]];
          while (todo.length) {
            const [v, T] = todo.pop();
            for (const [w, D] of img.get(v) || [])
              if (!seen.has(w)) {
                seen.add(w);
                const Q = [T[0] + D[0], T[1] + D[1], T[2] + D[2]],
                  n = out.length;
                todo.push([w, Q]);
                take(w, Q);
                if (out.length > n) any = true;
              }
          }
        }
      if (any) this.far[c] = Float64Array.from(off);
      return (this.near[c] = Int32Array.from(out));
    }
    // least-squares gradient over all node neighbours; phi may hold several interleaved components
    slope(c, phi, nk = 1, k0 = 0) {
      const g = this.S.g,
        N = this.around(c),
        O = this.far && this.far[c],
        cx = g.cx[c],
        cy = g.cy[c],
        cz = g.cz[c],
        p0 = phi[nk * c + k0];
      let a = 0,
        b = 0,
        d = 0,
        e = 0,
        f = 0,
        i = 0,
        X = 0,
        Y = 0,
        Z = 0;
      for (let q = 0; q < N.length; q++) {
        const n = N[q],
          x = g.cx[n] - cx - (O ? O[3 * q] : 0),
          y = g.cy[n] - cy - (O ? O[3 * q + 1] : 0),
          z = g.cz[n] - cz - (O ? O[3 * q + 2] : 0),
          w = 1 / (x * x + y * y + z * z),
          D = w * (phi[nk * n + k0] - p0);
        a += w * x * x;
        b += w * x * y;
        d += w * x * z;
        e += w * y * y;
        f += w * y * z;
        i += w * z * z;
        X += D * x;
        Y += D * y;
        Z += D * z;
      }
      const r = 1e-9 * (a + e + i) + 1e-300;
      a += r;
      e += r;
      i += r;
      const A = e * i - f * f,
        B = d * f - b * i,
        C = b * f - d * e,
        q = 1 / (a * A + b * B + d * C),
        o = this.out || (this.out = [0, 0, 0]);
      o[0] = q * (A * X + B * Y + C * Z);
      o[1] = q * (B * X + (a * i - d * d) * Y + (b * d - a * f) * Z);
      o[2] = this.two ? 0 : q * (C * X + (b * d - a * f) * Y + (a * e - b * b) * Z);
      return o;
    }
    planes(rounds = 4) {
      const { al, on, n, list, xc, psi, tmp } = this,
        g = this.S.g,
        nc = this.S.m.nc;
      let nl = 0;
      for (let c = 0; c < nc; c++)
        if (al[c] > EPS && al[c] < 1 - EPS) list[nl++] = c;
        else on[c] = 0;
      this.nl = nl;
      for (let q = 0; q < nl; q++) {
        const c = list[q],
          s = this.slope(c, al),
          L = Math.hypot(s[0], s[1], s[2]),
          k = 3 * c,
          near = this.near[c];
        // a scrap one cell wide looks the same from both sides: it has no slope, and so no surface that could be followed
        let lo = al[c],
          hi = al[c];
        for (let i = 0; i < near.length; i++) {
          const a = al[near[i]];
          if (a < lo) lo = a;
          if (a > hi) hi = a;
        }
        this.frag[c] = L * Math.pow(this.S.pV[c], 1 / this.S.D) < 0.1 * (hi - lo) ? 1 : 0;
        let x = -s[0] / (L || 1),
          y = -s[1] / (L || 1),
          z = -s[2] / (L || 1);
        if (!(L > 0)) {
          x = on[c] ? n[k] : 0;
          y = on[c] ? n[k + 1] : 1;
          z = on[c] ? n[k + 2] : 0;
        }
        // last step's normal is the better first guess when it still points the same way
        if (on[c] && x * n[k] + y * n[k + 1] + z * n[k + 2] > 0.85) continue;
        n[k] = x;
        n[k + 1] = y;
        n[k + 2] = z;
      }
      for (let q = 0; q < nl; q++) {
        on[list[q]] = 1;
        this.fit(list[q]);
      }
      for (let it = 0; it < rounds && nl; it++) {
        // distance to the nearby planes, at every mixed cell and its neighbours
        const t = ++this.tick,
          s = this.seen;
        const dist = k => {
          const X = g.cx[k],
            Y = g.cy[k],
            Z = g.cz[k];
          if (on[k]) {
            const j = 3 * k;
            psi[k] = n[j] * (X - xc[j]) + n[j + 1] * (Y - xc[j + 1]) + n[j + 2] * (Z - xc[j + 2]);
            return;
          }
          let S = 0,
            W = 0,
            S2 = 0,
            W2 = 0;
          const N = this.near[k],
            O = this.far && this.far[k];
          for (let q = 0; q < N.length; q++) {
            const c = N[q];
            if (!on[c]) continue;
            const j = 3 * c,
              x = X - xc[j] + (O ? O[3 * q] : 0),
              y = Y - xc[j + 1] + (O ? O[3 * q + 1] : 0),
              z = Z - xc[j + 2] + (O ? O[3 * q + 2] : 0),
              d = n[j] * x + n[j + 1] * y + n[j + 2] * z,
              w = (d * d) / (x * x + y * y + z * z) + 1e-9;
            S2 += w * d;
            W2 += w;
            if (al[k] > 0.5 ? d > 0 : d < 0) continue; // the far side of a thin film
            S += w * d;
            W += w;
          }
          psi[k] = W ? S / W : W2 ? S2 / W2 : 0;
        };
        const todo = [];
        for (let q = 0; q < nl; q++) {
          const c = list[q],
            N = this.around(c);
          if (s[c] !== t) {
            s[c] = t;
            todo.push(c);
          }
          for (let r = 0; r < N.length; r++)
            if (s[N[r]] !== t) {
              s[N[r]] = t;
              todo.push(N[r]);
            }
        }
        for (const k of todo) if (!on[k]) this.around(k);
        for (const k of todo) dist(k);
        let err = 0;
        for (let q = 0; q < nl; q++) {
          const c = list[q],
            k = 3 * c,
            s = this.slope(c, psi),
            L = Math.hypot(s[0], s[1], s[2]);
          if (!(L > 0.2) || s[0] * n[k] + s[1] * n[k + 1] + s[2] * n[k + 2] < 0.3 * L) {
            tmp[k] = n[k];
            tmp[k + 1] = n[k + 1];
            tmp[k + 2] = n[k + 2];
            continue;
          }
          tmp[k] = s[0] / L;
          tmp[k + 1] = s[1] / L;
          tmp[k + 2] = s[2] / L;
          err = Math.max(err, Math.abs(tmp[k] - n[k]) + Math.abs(tmp[k + 1] - n[k + 1]) + Math.abs(tmp[k + 2] - n[k + 2]));
        }
        for (let q = 0; q < nl; q++) {
          const c = list[q],
            k = 3 * c;
          n[k] = tmp[k];
          n[k + 1] = tmp[k + 1];
          n[k + 2] = tmp[k + 2];
          this.fit(c);
        }
        if (err < 1e-9) break;
      }
      this.stale = false;
    }
    /* ---------- moving the interface ---------- */
    advect(dt) {
      const S = this.S,
        m = S.m,
        { nInt, nf, owner, neigh } = m,
        { al, on, phi, W, list } = this,
        g = S.g;
      W.fill(0);
      // sub-steps so that the interface never crosses more than a set part of a cell at a time
      const rate = this.rate || (this.rate = F64(m.nc));
      rate.fill(0);
      for (let f = 0; f < nf; f++) {
        const q = Math.abs(phi[f]);
        rate[owner[f]] += q;
        if (f < nInt) rate[neigh[f]] += q;
      }
      let r = 0;
      if (this.stale !== false) this.planes();
      for (let q = 0; q < this.nl; q++) {
        const c = list[q];
        r = Math.max(r, rate[c] / g.V[c]);
        for (let k = S.ia[c]; k < S.ia[c + 1]; k++) r = Math.max(r, rate[S.ja[k]] / g.V[S.ja[k]]);
      }
      const n = Math.max(1, Math.ceil((0.5 * r * dt) / this.coi - 1e-9)),
        h = dt / n;
      for (let k = 0; k < n; k++) {
        if (k) this.planes();
        this.sweep(h);
      }
      this.stale = true;
      this.info.sub = n;
    }
    sweep(dt) {
      const S = this.S,
        m = S.m,
        { nInt, nf, owner, neigh } = m,
        g = S.g,
        V = g.V,
        { al, ab, phi, W, dA, low, list, nl, Pp, Pm } = this;
      this.cellVelocity();
      // low-order step: upwind, always within bounds. The part of a flux that only makes up for leftover divergence is taken out,
      // so that unmixed fluid stays exactly unmixed
      low.fill(0);
      for (let f = 0; f < nInt; f++) {
        const F = phi[f],
          q = F * dt * al[F >= 0 ? owner[f] : neigh[f]];
        dA[f] = q;
        low[owner[f]] += al[owner[f]] * F * dt - q;
        low[neigh[f]] += q - al[neigh[f]] * F * dt;
      }
      for (let f = nInt; f < nf; f++) {
        const F = phi[f],
          q = F * dt * (F >= 0 ? al[owner[f]] : ab[f - nInt]);
        dA[f] = q;
        low[owner[f]] += al[owner[f]] * F * dt - q;
      }
      for (let f = 0; f < nf; f++) W[f] += dA[f];
      for (let c = 0; c < m.nc; c++) low[c] = al[c] + low[c] / V[c];
      // sharp fluxes out of mixed cells, as corrections to the upwind ones
      const F = this.fl || (this.fl = []);
      F.length = 0;
      Pp.fill(0);
      Pm.fill(0);
      for (let q = 0; q < nl; q++) {
        const c = list[q],
          k = 3 * c,
          nx = this.n[k],
          ny = this.n[k + 1],
          nz = this.n[k + 2];
        if (this.frag[c]) continue; // moves on with the plain upwind flux
        const ux = this.at(c, 0),
          uy = this.at(c, 1),
          uz = this.two ? 0 : this.at(c, 2),
          un = ux * nx + uy * ny + uz * nz;
        for (let p = S.cf[c]; p < S.cf[c + 1]; p++) {
          const f = S.cfl[p],
            own = owner[f] === c;
          if (own ? phi[f] <= 0 : phi[f] >= 0) continue;
          const d = (this.swept(c, f, nx, ny, nz, this.lam[c], un, dt) - al[c]) * phi[f] * dt;
          dA[f] = d;
          F.push(f);
          const P = owner[f],
            N = f < nInt ? neigh[f] : -1;
          if (d > 0) {
            Pm[P] += d;
            if (N >= 0) Pp[N] += d;
          } else {
            Pp[P] -= d;
            if (N >= 0) Pm[N] -= d;
          }
        }
      }
      // limiter: no cell may be over-filled or over-drained
      const up = c => (Pp[c] > 0 ? Math.min(1, (Math.max(0, 1 - low[c]) * V[c]) / Pp[c]) : 1),
        dn = c => (Pm[c] > 0 ? Math.min(1, (Math.max(0, low[c]) * V[c]) / Pm[c]) : 1);
      for (const f of F) {
        const d = dA[f],
          P = owner[f],
          N = f < nInt ? neigh[f] : -1;
        dA[f] = d * (d > 0 ? Math.min(dn(P), N >= 0 ? up(N) : 1) : Math.min(up(P), N >= 0 ? dn(N) : 1));
      }
      for (const f of F) {
        const d = dA[f];
        low[owner[f]] -= d / V[owner[f]];
        if (f < nInt) low[neigh[f]] += d / V[neigh[f]];
        W[f] += d;
      }
      let lost = 0;
      for (let c = 0; c < m.nc; c++) {
        const a = low[c],
          b = a < 1e-12 ? 0 : a > 1 - 1e-12 ? 1 : a;
        lost += (a - b) * V[c];
        al[c] = b;
      }
      this.info.lost += lost;
    }
    // time-averaged wetted share of face f while the plane of cell c moves with normal speed un
    swept(c, f, nx, ny, nz, l0, un, dt) {
      const S = this.S,
        m = S.m,
        g = S.g,
        X = m.nodes,
        o = m.fOff[f],
        e = m.fOff[f + 1],
        far = this.sh && f < m.nInt && m.owner[f] !== c,
        ox = g.cx[c] - (far ? this.sh[3 * f] : 0),
        oy = g.cy[c] - (far ? this.sh[3 * f + 1] : 0),
        oz = g.cz[c] - (far ? this.sh[3 * f + 2] : 0),
        move = un * dt,
        l1 = l0 + move,
        still = Math.abs(move) < 1e-7 * (this.hi - this.lo || this.h);
      const lev = v => nx * (X[v] - ox) + ny * (X[v + 1] - oy) + nz * (X[v + 2] - oz);
      if (this.two) {
        const a = lev(3 * m.fN[o]),
          b = lev(3 * m.fN[o + 1]),
          p = Math.min(a, b),
          q = Math.max(a, b);
        if (still) return segWet(p, q, l0 + move / 2);
        if (q - p < 1e-12 * this.h) return Math.min(1, Math.max(0, move > 0 ? (l1 - p) / move : (l0 - p) / -move));
        return Math.min(1, Math.max(0, (segSwept(p, q, l1) - segSwept(p, q, l0)) / move));
      }
      const tx = g.fx[f],
        ty = g.fy[f],
        tz = g.fz[f],
        lt = nx * (tx - ox) + ny * (ty - oy) + nz * (tz - oz);
      let s = 0,
        w = 0;
      for (let i = o; i < e; i++) {
        const A = 3 * m.fN[i],
          B = 3 * m.fN[i + 1 < e ? i + 1 : o],
          ax = X[A] - tx,
          ay = X[A + 1] - ty,
          az = X[A + 2] - tz,
          bx = X[B] - tx,
          by = X[B + 1] - ty,
          bz = X[B + 2] - tz,
          ar = Math.hypot(ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx),
          la = lev(A),
          lb = lev(B),
          p = Math.min(la, lb, lt),
          r = Math.max(la, lb, lt),
          q = la + lb + lt - p - r;
        let v;
        if (still) v = triBelow(p, q, r, l0 + move / 2);
        else if (r - p < 1e-12 * this.h) v = move > 0 ? (l1 - p) / move : (l0 - p) / -move;
        else v = (triSwept(p, q, r, l1) - triSwept(p, q, r, l0)) / move;
        s += ar * Math.min(1, Math.max(0, v));
        w += ar;
      }
      return w > 0 ? s / w : 0;
    }
    // cell velocity that reproduces the face fluxes
    cellVelocity() {
      this.gather(this.phi, this.ur);
    }
    gather(q, out) {
      const S = this.S,
        { nInt, nf, owner, neigh, nc } = S.m,
        g = S.g,
        Sm = S.Sm,
        M = this.M;
      out.fill(0);
      for (let f = 0; f < nf; f++) {
        const s = Sm[f];
        if (!(s > 1e-290)) continue;
        const v = q[f] / s,
          x = v * g.Sx[f],
          y = v * g.Sy[f],
          z = v * g.Sz[f],
          P = 3 * owner[f];
        out[P] += x;
        out[P + 1] += y;
        out[P + 2] += z;
        if (f < nInt) {
          const N = 3 * neigh[f];
          out[N] += x;
          out[N + 1] += y;
          out[N + 2] += z;
        }
      }
      for (let c = 0; c < nc; c++) {
        const k = 6 * c,
          p = 3 * c,
          a = out[p],
          b = out[p + 1],
          d = out[p + 2];
        out[p] = M[k] * a + M[k + 1] * b + M[k + 2] * d;
        out[p + 1] = M[k + 1] * a + M[k + 3] * b + M[k + 4] * d;
        out[p + 2] = M[k + 2] * a + M[k + 4] * b + M[k + 5] * d;
      }
    }
    // velocity component at the middle of cell c's interface piece
    at(c, k) {
      const s = this.slope(c, this.ur, 3, k),
        g = this.S.g,
        j = 3 * c;
      return this.ur[j + k] + s[0] * (this.xc[j] - g.cx[c]) + s[1] * (this.xc[j + 1] - g.cy[c]) + s[2] * (this.xc[j + 2] - g.cz[c]);
    }
    /* ---------- curvature and face forces ----------
       A parabola (2D) or paraboloid (3D) is fitted through the nearby planes so that it cuts off the same volumes they do. The weights fall off
       within about one cell: a wider fit looks smoother but answers ripples two cells long the wrong way round, and they grow. */
    curvature() {
      const { on, list, nl, n, xc, size, kap, two, poly } = this,
        S = this.S,
        K = two ? 3 : 6,
        M = this.fm || (this.fm = F64(48)),
        row = this.fr || (this.fr = F64(7));
      for (let q = 0; q < nl; q++) {
        const c = list[q],
          k = 3 * c,
          e3 = [n[k], n[k + 1], n[k + 2]],
          t = two ? [0, 0, 1] : Math.abs(e3[0]) < 0.7 ? [1, 0, 0] : [0, 1, 0],
          e1 = norm(cross(t, e3)),
          e2 = two ? [0, 0, 1] : cross(e3, e1),
          h = Math.pow(S.pV[c], 1 / S.D),
          x0 = xc[k],
          y0 = xc[k + 1],
          z0 = xc[k + 2],
          far = this.far;
        let ox = x0,
          oy = y0,
          oz = z0;
        // see a neighbour across a periodic pair where it would be on this side
        const from = (o, q, p, r) => {
          const a = o && 3 * q,
            b = p && 3 * r;
          ox = x0 + (o ? o[a] : 0) + (p ? p[b] : 0);
          oy = y0 + (o ? o[a + 1] : 0) + (p ? p[b + 1] : 0);
          oz = z0 + (o ? o[a + 2] : 0) + (p ? p[b + 2] : 0);
        };
        M.fill(0);
        let cnt = 0;
        const add = w => {
          for (let i = 0; i < K; i++) for (let j = 0; j <= K; j++) M[i * (K + 1) + j] += w * row[i] * row[j];
        };
        const use = j => {
          const p = 3 * j;
          if (!on[j] || !poly[j] || n[p] * e3[0] + n[p + 1] * e3[1] + n[p + 2] * e3[2] < 0.35) return;
          const P = poly[j];
          if (two) {
            const x1 = (P[0] - ox) * e1[0] + (P[1] - oy) * e1[1],
              z1 = (P[0] - ox) * e3[0] + (P[1] - oy) * e3[1],
              x2 = (P[2] - ox) * e1[0] + (P[3] - oy) * e1[1],
              z2 = (P[2] - ox) * e3[0] + (P[3] - oy) * e3[1],
              x = (x1 + x2) / 2,
              L = Math.abs(x2 - x1);
            if (L < 1e-3 * h) return;
            row[0] = (x * x + (L * L) / 12) / (h * h); // the parabola and the plane cut off the same volume
            row[1] = x / h;
            row[2] = 1;
            row[3] = (z1 + z2) / 2 / h;
            add((L / h) * Math.exp(-(x * x) / (this.reach * h * h)));
          } else {
            let A = 0,
              sx = 0,
              sy = 0,
              sz = 0,
              xx = 0,
              xy = 0,
              yy = 0;
            const loc = i => {
              const a = P[i] - ox,
                b = P[i + 1] - oy,
                d = P[i + 2] - oz;
              return [a * e1[0] + b * e1[1] + d * e1[2], a * e2[0] + b * e2[1] + d * e2[2], a * e3[0] + b * e3[1] + d * e3[2]];
            };
            const a = loc(0);
            for (let i = 3; i + 5 < P.length; i += 6) {
              const b = loc(i),
                d = loc(i + 3),
                ar = Math.abs((b[0] - a[0]) * (d[1] - a[1]) - (b[1] - a[1]) * (d[0] - a[0])) / 2;
              A += ar;
              sx += (ar * (a[0] + b[0] + d[0])) / 3;
              sy += (ar * (a[1] + b[1] + d[1])) / 3;
              sz += (ar * (a[2] + b[2] + d[2])) / 3;
              xx += (ar * (a[0] * a[0] + b[0] * b[0] + d[0] * d[0] + a[0] * b[0] + b[0] * d[0] + a[0] * d[0])) / 6;
              yy += (ar * (a[1] * a[1] + b[1] * b[1] + d[1] * d[1] + a[1] * b[1] + b[1] * d[1] + a[1] * d[1])) / 6;
              xy +=
                (ar *
                  (2 * (a[0] * a[1] + b[0] * b[1] + d[0] * d[1]) +
                    a[0] * b[1] +
                    b[0] * a[1] +
                    b[0] * d[1] +
                    d[0] * b[1] +
                    a[0] * d[1] +
                    d[0] * a[1])) /
                12;
            }
            if (!(A > 1e-6 * h * h)) return;
            row[0] = xx / A / (h * h);
            row[1] = yy / A / (h * h);
            row[2] = xy / A / (h * h);
            row[3] = sx / A / h;
            row[4] = sy / A / h;
            row[5] = 1;
            row[6] = sz / A / h;
            add((A / (h * h)) * Math.exp(-(row[3] ** 2 + row[4] ** 2) / this.reach));
          }
          cnt++;
        };
        use(c);
        const N = this.around(c),
          t0 = ++this.tick,
          s = this.seen;
        s[c] = t0;
        for (let r = 0; r < N.length; r++) s[N[r]] = t0;
        const F1 = far && far[c];
        for (let r = 0; r < N.length; r++) {
          if (F1) from(F1, r);
          use(N[r]);
        }
        if (two || cnt < 8)
          for (let r = 0; r < N.length; r++) {
            const R = on[N[r]] && this.near[N[r]];
            if (!R) continue;
            const F2 = far && far[N[r]];
            for (let p = 0; p < R.length; p++)
              if (s[R[p]] !== t0) {
                s[R[p]] = t0;
                if (far) from(F1, r, F2, p);
                use(R[p]);
              }
          }
        if (far) from();
        // contact angle: the surface meets a wall at a set slope
        for (let p = S.cf[c]; p < S.cf[c + 1]; p++) {
          const f = S.cfl[p],
            i = f - S.m.nInt;
          if (i < 0 || (S.kind[i] !== WALL && S.kind[i] !== SYM) || !(S.Sm[f] > 1e-290)) continue;
          const g = S.g,
            Sm = S.Sm[f],
            nw = [g.Sx[f] / Sm, g.Sy[f] / Sm, g.Sz[f] / Sm],
            th = S.kind[i] === WALL ? this.ang[S.bz[i]] : Math.PI / 2,
            d = dot(e3, nw),
            tg = norm([e3[0] - d * nw[0], e3[1] - d * nw[1], e3[2] - d * nw[2]]),
            nd = [0, 1, 2].map(q => -Math.cos(th) * nw[q] + Math.sin(th) * tg[q]),
            w1 = dot(nw, e1),
            w2 = two ? 0 : dot(nw, e2),
            wl = Math.hypot(w1, w2),
            up = dot(nd, e3);
          if (wl < 0.3 || up < 0.25) continue;
          const c1 = w1 / wl,
            c2 = w2 / wl,
            slope = -(dot(nd, e1) * c1 + (two ? 0 : dot(nd, e2) * c2)) / up,
            r = Math.min(2, Math.max(0, ((g.fx[f] - ox) * nw[0] + (g.fy[f] - oy) * nw[1] + (g.fz[f] - oz) * nw[2]) / wl / h));
          if (two) {
            row[0] = 2 * r;
            row[1] = c1;
            row[2] = 0;
            row[3] = slope;
          } else {
            row[0] = 2 * r * c1 * c1;
            row[1] = 2 * r * c2 * c2;
            row[2] = 2 * r * c1 * c2;
            row[3] = c1;
            row[4] = c2;
            row[5] = 0;
            row[6] = slope;
          }
          add(4);
          cnt++;
        }
        let kp = NaN;
        if (cnt >= K && solveK(M, K)) {
          if (two) kp = (-2 * M[3]) / h / Math.pow(1 + M[7] * M[7], 1.5);
          else {
            const fxx = (2 * M[6]) / h,
              fyy = (2 * M[13]) / h,
              fxy = M[20] / h,
              fx = M[27],
              fy = M[34];
            kp = -((1 + fy * fy) * fxx - 2 * fx * fy * fxy + (1 + fx * fx) * fyy) / Math.pow(1 + fx * fx + fy * fy, 1.5);
          }
        }
        if (S.m.axi) kp += e3[1] / Math.max(oy, 0.25 * h); // the hoop curvature of a round surface
        const lim = (two && !S.m.axi ? 1 : 2) / (0.5 * h);
        kap[c] = Number.isFinite(kp) ? Math.max(-lim, Math.min(lim, kp)) : NaN;
      }
      // cells without enough neighbours borrow the average around them
      for (let q = 0; q < nl; q++) {
        const c = list[q];
        if (Number.isFinite(kap[c])) continue;
        let s = 0,
          w = 0;
        for (const j of this.around(c))
          if (on[j] && Number.isFinite(kap[j])) {
            s += kap[j] * size[j];
            w += size[j];
          }
        kap[c] = w ? s / w : 0;
      }
    }
    /* Weight and surface tension on faces, as differences between cell pairs (to be multiplied by gD).
       Swapping gas for liquid at the surface of cell c costs psi[c] = (r1 - r2) g h + sigma k per unit volume, where h is the height of the
       middle of its plane and k its curvature. A face whose wetted share is s passes liquid from surface to surface, so the force
           B = (a_N - s) psi_N + (s - a_P) psi_P
       does exactly the work that this energy gives up. It vanishes into a pressure difference when psi is uniform (still liquid, round drop),
       on any mesh, and it cannot pump energy into ripples. */
    forces() {
      const S = this.S,
        m = S.m,
        { nInt, owner, neigh } = m,
        g = S.g,
        { al, on, B, kap, n, xc, gvec: gv, lam, list, sigma } = this,
        dr = this.r1 - this.r2,
        E = this.en || (this.en = F64(m.nc)),
        wet = this.wt || (this.wt = F64(m.nf)),
        cnt = this.wc || (this.wc = new Uint8Array(m.nf));
      if (this.stale !== false) this.planes();
      if (sigma) this.curvature();
      B.fill(0);
      cnt.fill(0);
      wet.fill(0);
      for (let q = 0; q < this.nl; q++) {
        const c = list[q],
          k = 3 * c;
        E[c] = -dr * (gv[0] * xc[k] + gv[1] * xc[k + 1] + gv[2] * xc[k + 2]) + (sigma ? sigma * kap[c] : 0);
        for (let p = S.cf[c]; p < S.cf[c + 1]; p++) {
          const f = S.cfl[p];
          wet[f] += this.swept(c, f, n[k], n[k + 1], n[k + 2], lam[c], 0, 0);
          cnt[f]++;
        }
      }
      const sh = this.sh;
      for (let f = 0; f < nInt; f++) {
        const P = owner[f],
          N = neigh[f],
          a = al[P],
          b = al[N],
          gT = sh ? gv[0] * sh[3 * f] + gv[1] * sh[3 * f + 1] + gv[2] * sh[3 * f + 2] : 0; // gravity along a periodic direction drives the flow
        if (Math.abs(b - a) < 1e-14 && !cnt[f]) {
          if (gT) B[f] = -(this.r2 + dr * b) * gT;
          continue;
        }
        if (on[P] && on[N]) {
          // a cell that is all but full or empty has no surface worth speaking of: let it take its neighbour's value
          const p = Math.min(1, 100 * Math.min(a, 1 - a)),
            q = Math.min(1, 100 * Math.min(b, 1 - b)),
            s = wet[f] / cnt[f];
          let eP = E[P],
            eN = E[N] + dr * gT;
          const d = eN - eP;
          if (p < q) eP += (1 - p) * d;
          else if (q < p) eN -= (1 - q) * d;
          B[f] = (b - s) * eN + (s - a) * eP;
        } else if (on[P]) B[f] = (b - a) * E[P];
        else if (on[N]) B[f] = (b - a) * (E[N] + dr * gT);
        else {
          // the surface lies exactly on this face
          let k = 0,
            w = 0;
          if (sigma)
            for (const c of [P, N])
              for (const j of this.around(c))
                if (on[j]) {
                  k += kap[j];
                  w++;
                }
          B[f] = (b - a) * (-dr * (gv[0] * g.fx[f] + gv[1] * g.fy[f] + gv[2] * g.fz[f]) + (w ? (sigma * k) / w : 0));
        }
        if (gT) B[f] -= (this.r2 + dr * b) * gT;
      }
      for (let f = nInt; f < m.nf; f++) {
        const i = f - nInt;
        if (S.kind[i] === POUT || S.kind[i] === PIN) B[f] = -(gv[0] * g.fx[f] + gv[1] * g.fy[f] + gv[2] * g.fz[f]) * dr * (this.ab[i] - al[owner[f]]);
      }
    }
    /* ---------- momentum and pressure ---------- */
    // velocity gradients weighted by density: light fluid hardly influences the slope inside heavy fluid
    velocitySlopes() {
      const S = this.S,
        { nc, nInt, nf, owner, neigh } = S.m,
        { dx, dy, dz, rPx, rPy, rPz, u, v, w, rho, ub, vb, wb, two } = S,
        { Gu, Gv, Gw } = this,
        M = this.lm || (this.lm = F64(6 * nc)),
        lo = this.lo_ || (this.lo_ = [0, 1, 2].map(() => F64(nc))),
        hi = this.hi_ || (this.hi_ = [0, 1, 2].map(() => F64(nc))),
        U = [u, v, w],
        Ub = [ub, vb, wb],
        Q = [Gu, Gv, Gw],
        nk = two ? 2 : 3;
      M.fill(0);
      for (let k = 0; k < 3; k++) {
        Q[k].fill(0);
        lo[k].set(U[k]);
        hi[k].set(U[k]);
      }
      const add = (c, x, y, z, w) => {
        const k = 6 * c;
        M[k] += w * x * x;
        M[k + 1] += w * x * y;
        M[k + 2] += w * x * z;
        M[k + 3] += w * y * y;
        M[k + 4] += w * y * z;
        M[k + 5] += w * z * z;
      };
      for (let f = 0; f < nInt; f++) {
        const P = owner[f],
          N = neigh[f],
          x = dx[f],
          y = dy[f],
          z = dz[f],
          r = 1 / (x * x + y * y + z * z),
          s = 2 / (rho[P] + rho[N]),
          wP = r * rho[N] * s,
          wN = r * rho[P] * s;
        add(P, x, y, z, wP);
        add(N, x, y, z, wN);
        for (let k = 0; k < nk; k++) {
          const a = U[k][P],
            b = U[k][N],
            d = b - a,
            G = Q[k];
          G[3 * P] += wP * d * x;
          G[3 * P + 1] += wP * d * y;
          G[3 * P + 2] += wP * d * z;
          G[3 * N] += wN * d * x;
          G[3 * N + 1] += wN * d * y;
          G[3 * N + 2] += wN * d * z;
          if (rho[N] > 0.05 * rho[P]) {
            if (b < lo[k][P]) lo[k][P] = b;
            if (b > hi[k][P]) hi[k][P] = b;
          }
          if (rho[P] > 0.05 * rho[N]) {
            if (a < lo[k][N]) lo[k][N] = a;
            if (a > hi[k][N]) hi[k][N] = a;
          }
        }
      }
      for (let f = nInt; f < nf; f++) {
        const P = owner[f],
          i = f - nInt,
          x = rPx[f],
          y = rPy[f],
          z = rPz[f],
          r = 1 / (x * x + y * y + z * z);
        add(P, x, y, z, r);
        for (let k = 0; k < nk; k++) {
          const b = Ub[k][i],
            d = r * (b - U[k][P]),
            G = Q[k];
          G[3 * P] += d * x;
          G[3 * P + 1] += d * y;
          G[3 * P + 2] += d * z;
          if (b < lo[k][P]) lo[k][P] = b;
          if (b > hi[k][P]) hi[k][P] = b;
        }
      }
      for (let c = 0; c < nc; c++) {
        const r = 1e-6 * (M[6 * c] + M[6 * c + 3] + M[6 * c + 5]);
        M[6 * c] += r;
        M[6 * c + 3] += r;
        M[6 * c + 5] += r;
        invert(M, 6 * c, two);
        const j = 6 * c,
          p = 3 * c;
        for (let k = 0; k < nk; k++) {
          const G = Q[k],
            a = G[p],
            b = G[p + 1],
            d = G[p + 2];
          G[p] = M[j] * a + M[j + 1] * b + M[j + 2] * d;
          G[p + 1] = M[j + 1] * a + M[j + 3] * b + M[j + 4] * d;
          G[p + 2] = M[j + 2] * a + M[j + 4] * b + M[j + 5] * d;
        }
      }
      // smooth limiter, per component
      const L = this.lt || (this.lt = [0, 1, 2].map(() => F64(nc))),
        e2 = (0.02 * (S.Uref || 0)) ** 2 + 1e-30;
      for (let k = 0; k < nk; k++) {
        L[k].fill(1);
        const l = L[k],
          G = Q[k],
          a = U[k],
          mn = lo[k],
          mx = hi[k];
        const go = (c, x, y, z) => {
          const d = G[3 * c] * x + G[3 * c + 1] * y + G[3 * c + 2] * z;
          if (d * d < 1e-30) return;
          const D = d > 0 ? mx[c] - a[c] : mn[c] - a[c],
            q = (D * D + e2 + 2 * d * D) / (D * D + 2 * d * d + D * d + e2);
          if (q < l[c]) l[c] = q;
        };
        for (let f = 0; f < nInt; f++) {
          go(owner[f], rPx[f], rPy[f], rPz[f]);
          go(neigh[f], S.rNx[f], S.rNy[f], S.rNz[f]);
        }
        for (let f = nInt; f < nf; f++) go(owner[f], rPx[f], rPy[f], rPz[f]);
      }
      return [Gu, Gv, Gw, L];
    }
    matrix(dt) {
      const S = this.S,
        m = S.m,
        { nc, nInt, nf, owner, neigh } = m,
        g = S.g,
        V = g.V,
        { u, v, w, md, a, diag: d, gD, mu, mut, fw, two } = S,
        { b0, b1, b2, r0 } = this,
        [Gu, Gv, Gw, Li] = this.velocitySlopes(),
        ho = S.s_.methods.mom !== 'first',
        cen = S.s_.methods.mom === 'central',
        o1 = S.old;
      d.fill(0);
      b0.fill(0);
      b1.fill(0);
      b2.fill(0);
      for (let f = 0; f < nInt; f++) {
        const P = owner[f],
          N = neigh[f],
          F = md[f],
          wP = fw[f],
          wN = 1 - wP,
          nu = wP * (mu[P] + mut[P]) + wN * (mu[N] + mut[N]),
          D = nu * gD[f],
          aO = D + Math.max(-F, 0),
          aN = D + Math.max(F, 0),
          p = 3 * P,
          n = 3 * N;
        a[S.pO[f]] = -aO;
        a[S.pN[f]] = -aN;
        d[P] += aO;
        d[N] += aN;
        const sx = g.Sx[f],
          sy = g.Sy[f],
          sz = g.Sz[f],
          tx = sx - gD[f] * S.dx[f],
          ty = sy - gD[f] * S.dy[f],
          tz = sz - gD[f] * S.dz[f],
          ux = wP * Gu[p] + wN * Gu[n],
          uy = wP * Gu[p + 1] + wN * Gu[n + 1],
          uz = wP * Gu[p + 2] + wN * Gu[n + 2],
          vx = wP * Gv[p] + wN * Gv[n],
          vy = wP * Gv[p + 1] + wN * Gv[n + 1],
          vz = wP * Gv[p + 2] + wN * Gv[n + 2],
          wx = wP * Gw[p] + wN * Gw[n],
          wy = wP * Gw[p + 1] + wN * Gw[n + 1],
          wz = wP * Gw[p + 2] + wN * Gw[n + 2];
        let x = nu * (ux * tx + uy * ty + uz * tz + ux * sx + vx * sy + wx * sz),
          y = nu * (vx * tx + vy * ty + vz * tz + uy * sx + vy * sy + wy * sz),
          z = nu * (wx * tx + wy * ty + wz * tz + uz * sx + vz * sy + wz * sz);
        if (ho) {
          const c = F >= 0 ? P : N,
            k = 3 * c,
            X = F >= 0 ? S.rPx[f] : S.rNx[f],
            Y = F >= 0 ? S.rPy[f] : S.rNy[f],
            Z = F >= 0 ? S.rPz[f] : S.rNz[f];
          let hx = Li[0][c] * (Gu[k] * X + Gu[k + 1] * Y + Gu[k + 2] * Z),
            hy = Li[1][c] * (Gv[k] * X + Gv[k + 1] * Y + Gv[k + 2] * Z),
            hz = two ? 0 : Li[2][c] * (Gw[k] * X + Gw[k + 1] * Y + Gw[k + 2] * Z);
          if (cen && Math.abs(S.rho[P] - S.rho[N]) < 0.05 * (S.rho[P] + S.rho[N])) {
            hx = 0.9 * (wP * u[P] + wN * u[N] - u[c]) + 0.1 * hx;
            hy = 0.9 * (wP * v[P] + wN * v[N] - v[c]) + 0.1 * hy;
            hz = 0.9 * (wP * w[P] + wN * w[N] - w[c]) + 0.1 * hz;
          }
          x -= F * hx;
          y -= F * hy;
          z -= F * hz;
        }
        b0[P] += x;
        b1[P] += y;
        b2[P] += z;
        b0[N] -= x;
        b1[N] -= y;
        b2[N] -= z;
      }
      for (let f = nInt; f < nf; f++) {
        const i = f - nInt,
          c = owner[f],
          k = S.kind[i],
          D = S.mw[i] * gD[f],
          s = S.Sm[f] || 1e-300,
          nx = g.Sx[f] / s,
          ny = g.Sy[f] / s,
          nz = g.Sz[f] / s;
        if (k === WALL || k === SYM) {
          if (k === WALL && !S.mw[i]) continue;
          const U = k === WALL ? S.ub[i] : 0,
            Y = k === WALL ? S.vb[i] : 0,
            Z = k === WALL ? S.wb[i] : 0,
            un = (u[c] - U) * nx + (v[c] - Y) * ny + (w[c] - Z) * nz;
          d[c] += D;
          if (k === WALL) {
            b0[c] += D * (U + un * nx);
            b1[c] += D * (Y + un * ny);
            b2[c] += D * (Z + un * nz);
          } else {
            b0[c] += D * (u[c] - un * nx);
            b1[c] += D * (v[c] - un * ny);
            b2[c] += D * (w[c] - un * nz);
          }
        } else {
          const q = (k === INLET ? D : 0) + Math.max(-md[f], 0);
          d[c] += q;
          b0[c] += q * S.ub[i];
          b1[c] += q * S.vb[i];
          b2[c] += q * S.wb[i];
        }
      }
      const zs = S.zsrc,
        some = zs.some(z => z.por || z.fx || z.fy || z.fz);
      for (let c = 0; c < nc; c++) {
        const r = (r0[c] * V[c]) / dt;
        d[c] += r;
        b0[c] += r * o1.u[c];
        b1[c] += r * o1.v[c];
        b2[c] += r * o1.w[c];
        if (m.axi) {
          const h = (2 * (mu[c] + mut[c]) * V[c]) / g.cy[c] ** 2;
          d[c] += h;
          b0[c] += h * u[c];
        }
        if (some) {
          const z = zs[m.cellZone[c]];
          if (z.por) d[c] += V[c] * (mu[c] * (+z.por.perm || 0) + 0.5 * S.rho[c] * (+z.por.C2 || 0) * Math.hypot(u[c], v[c], w[c]));
          if (z.fx || z.fy || z.fz) {
            const e = { x: g.cx[c], y: g.cy[c], z: g.cz[c], t: S.time, u: u[c], v: v[c], w: w[c], T: S.T[c], vf: this.al[c] };
            if (z.fx) b0[c] += V[c] * z.fx(e);
            if (z.fy) b1[c] += V[c] * z.fy(e);
            if (z.fz) b2[c] += V[c] * z.fz(e);
          }
        }
      }
      for (let c = 0; c < nc; c++) this.rA[c] = V[c] / d[c];
    }
    // acceleration times dt that the current pressure, weight and surface tension give each cell
    push() {
      const S = this.S,
        { nInt, nf, owner, neigh } = S.m,
        g = S.g,
        { P, B, rA, ph, A } = this,
        { fw, gD } = S;
      ph.fill(0);
      for (let f = 0; f < nInt; f++) {
        const p = owner[f],
          n = neigh[f],
          a = fw[f],
          b = 1 - a,
          r = 1 / (a / rA[p] + b / rA[n]),
          i = 3 * p,
          j = 3 * n;
        ph[f] =
          r * gD[f] * (P[p] - P[n] + B[f]) +
          (g.Sx[f] - gD[f] * S.dx[f]) * (a * A[i] + b * A[j]) +
          (g.Sy[f] - gD[f] * S.dy[f]) * (a * A[i + 1] + b * A[j + 1]) +
          (g.Sz[f] - gD[f] * S.dz[f]) * (a * A[i + 2] + b * A[j + 2]);
      }
      for (let f = nInt; f < nf; f++) {
        const i = f - nInt,
          c = owner[f];
        if (S.kind[i] === POUT || S.kind[i] === PIN) ph[f] = rA[c] * gD[f] * (P[c] - this.outer(f) + B[f]);
      }
      this.gather(ph, this.tmp);
      A.set(this.tmp);
    }
    // modified pressure on a pressure boundary
    outer(f) {
      const S = this.S,
        i = f - S.m.nInt;
      return this.kick ? 0 : S.pb[i] - S.rhob[i] * this.weight(f);
    }
    flow(dt, res) {
      const S = this.S,
        { nc, nInt, nf, owner, neigh } = S.m,
        { u, v, w, a, diag: d, bu, bv, bw } = S,
        { b0, b1, b2, phi, A } = this,
        oldPhi = this.po || (this.po = F64(nf));
      oldPhi.set(phi);
      this.matrix(dt);
      if (this.cold) {
        // first step: find the pressure that carries the weight before anything is allowed to move
        A.fill(0);
        for (let k = 0; k < 4; k++) this.correct(dt, true, k === 3);
        this.cold = false;
      }
      this.push();
      for (let c = 0; c < nc; c++) {
        bu[c] = b0[c] + d[c] * A[3 * c];
        bv[c] = b1[c] + d[c] * A[3 * c + 1];
        bw[c] = b2[c] + d[c] * A[3 * c + 2];
      }
      const rs = S.resid3(Math.max(S.Uref || 0, 1e-9));
      res.u = rs[0];
      res.v = rs[1];
      if (!S.two) res.w = rs[2];
      if (S.stiff) {
        const L = S.ilu || (S.ilu = new MR.ILU(nc, S.ia, S.ja));
        L.factor(a, d);
        L.solve(u, bu, 1e-3, 6);
        L.solve(v, bv, 1e-3, 6);
        if (!S.two) L.solve(w, bw, 1e-3, 6);
      } else
        for (let k = 0; k < 2; k++) {
          S.gs3(true);
          S.gs3(false);
        }
      for (let k = 0; k < this.nCorr; k++) this.correct(dt, false, k === this.nCorr - 1);
      // what is left of the volume imbalance
      const div = this.rb;
      div.fill(0);
      let flow = 0;
      for (let f = 0; f < nf; f++) {
        div[owner[f]] += phi[f];
        if (f < nInt) div[neigh[f]] -= phi[f];
        flow = Math.max(flow, Math.abs(phi[f]));
      }
      let e = 0;
      for (let c = 0; c < nc; c++) e = Math.max(e, Math.abs(div[c]));
      res.cont = e / Math.max(flow, 1e-30);
    }
    // one pressure correction: make the volume fluxes divergence-free, then push the cell velocities the same way
    correct(dt, cold, last) {
      const S = this.S,
        { nc, nInt, nf, owner, neigh } = S.m,
        g = S.g,
        V = g.V,
        { u, v, w, a, diag: d, fw, gD, ia, ja, ap, dp, bb, old } = S,
        { b0, b1, b2, rA, hx, hy, hz, ph, phi, P, B, A, r0, tmp, po: oldPhi } = this,
        div = this.rb,
        open = i => S.kind[i] === POUT || S.kind[i] === PIN;
      const hasP = S.kind.some((k, i) => open(i));
      let scale = 0;
      for (let c = 0; c < nc; c++) scale += V[c] * V[c];
      scale = Math.sqrt(scale) / dt;
      // velocities without the pressure push
      if (!cold)
        for (let c = 0; c < nc; c++) {
          let x = b0[c],
            y = b1[c],
            z = b2[c];
          for (let q = ia[c]; q < ia[c + 1]; q++) {
            const j = ja[q],
              t = a[q];
            x -= t * u[j];
            y -= t * v[j];
            z -= t * w[j];
          }
          hx[c] = x / d[c];
          hy[c] = y / d[c];
          hz[c] = z / d[c];
        }
      dp.fill(0);
      bb.fill(0);
      for (let f = 0; f < nInt; f++) {
        // a face feels the mass on both sides, so densities (not their inverses) are averaged, and heavy fluid sets the face velocity
        const p = owner[f],
          n = neigh[f],
          i = 3 * p,
          j = 3 * n,
          r = 1 / (fw[f] / rA[p] + (1 - fw[f]) / rA[n]),
          s = (fw[f] * r) / rA[p],
          t = 1 - s,
          c = r * gD[f];
        let q = oldPhi[f];
        if (!cold) {
          const keep = (s * r0[p] * rA[p] + t * r0[n] * rA[n]) / dt,
            was = (s * old.u[p] + t * old.u[n]) * g.Sx[f] + (s * old.v[p] + t * old.v[n]) * g.Sy[f] + (s * old.w[p] + t * old.w[n]) * g.Sz[f];
          q = (s * hx[p] + t * hx[n]) * g.Sx[f] + (s * hy[p] + t * hy[n]) * g.Sy[f] + (s * hz[p] + t * hz[n]) * g.Sz[f] + keep * (oldPhi[f] - was);
        }
        ph[f] = q; // flux before the pressure push
        q +=
          c * B[f] +
          (g.Sx[f] - gD[f] * S.dx[f]) * (s * A[i] + t * A[j]) +
          (g.Sy[f] - gD[f] * S.dy[f]) * (s * A[i + 1] + t * A[j + 1]) +
          (g.Sz[f] - gD[f] * S.dz[f]) * (s * A[i + 2] + t * A[j + 2]);
        phi[f] = q;
        ap[S.pO[f]] = -c;
        ap[S.pN[f]] = -c;
        dp[p] += c;
        dp[n] += c;
        bb[p] -= q;
        bb[n] += q;
      }
      let inn = 0,
        out = 0;
      for (let f = nInt; f < nf; f++) {
        const i = f - nInt,
          c = owner[f];
        if (open(i)) {
          const e = rA[c] * gD[f];
          ph[f] = cold ? oldPhi[f] : hx[c] * g.Sx[f] + hy[c] * g.Sy[f] + hz[c] * g.Sz[f];
          phi[f] = ph[f] + e * (B[f] - this.outer(f));
          dp[c] += e;
          bb[c] -= phi[f];
        } else if (S.kind[i] === OUTF) {
          phi[f] = ph[f] = Math.max(1e-30 * S.Sm[f], cold ? oldPhi[f] : hx[c] * g.Sx[f] + hy[c] * g.Sy[f] + hz[c] * g.Sz[f]);
          out += phi[f];
        } else {
          if (S.kind[i] !== INLET) phi[f] = 0;
          ph[f] = phi[f];
          inn -= phi[f];
        }
      }
      for (let f = nInt; f < nf; f++) {
        const i = f - nInt;
        if (open(i)) continue;
        if (S.kind[i] === OUTF) {
          if (!hasP) phi[f] *= inn / out;
          ph[f] = phi[f];
        }
        bb[owner[f]] -= phi[f];
      }
      if (!hasP) {
        if (!out && Math.abs(inn) > 1e-9 * scale)
          throw Error('Both fluids are incompressible, so a closed tank cannot be filled. Add an outlet or a vent.');
        let s = 0;
        for (let c = 0; c < nc; c++) s += bb[c];
        s /= nc;
        for (let c = 0; c < nc; c++) bb[c] -= s;
      }
      // solve to a fixed share of the cell volume per step, whatever the starting guess
      this.amg.setup(ap, dp, !this.amg.ready || this.age++ % 60 === 0);
      MR.AMG.mul({ n: nc, ia, ja, a: ap, d: dp }, P, div);
      let r = 0;
      for (let c = 0; c < nc; c++) r += (bb[c] - div[c]) ** 2;
      r = Math.sqrt(r);
      const goal = (last ? 1e-8 : 1e-5) * scale;
      this.pit = r > goal ? this.amg.solve(P, bb, Math.max(1e-12, goal / r), 80, true) : 0;
      if (!hasP) {
        const p0 = P[this.top()];
        for (let c = 0; c < nc; c++) P[c] -= p0;
      }
      for (let f = 0; f < nInt; f++) phi[f] += (P[owner[f]] - P[neigh[f]]) * -ap[S.pO[f]];
      for (let f = nInt; f < nf; f++) if (open(f - nInt)) phi[f] += rA[owner[f]] * gD[f] * P[owner[f]];
      for (let f = 0; f < nf; f++) ph[f] = phi[f] - ph[f];
      this.gather(ph, tmp);
      A.set(tmp);
      if (cold) return;
      for (let c = 0; c < nc; c++) {
        u[c] = hx[c] + A[3 * c];
        v[c] = hy[c] + A[3 * c + 1];
        w[c] = S.two ? 0 : hz[c] + A[3 * c + 2];
      }
    }
    // the highest cell: its pressure is the zero of a closed tank
    top() {
      if (this.tc !== undefined && this.tg === this.gvec.join()) return this.tc;
      const g = this.S.g,
        d = this.g ? this.gvec : [0, -1, 0];
      let b = 0,
        s = 1e300;
      for (let c = 0; c < this.S.m.nc; c++) {
        const q = d[0] * g.cx[c] + d[1] * g.cy[c] + d[2] * g.cz[c];
        if (q < s) {
          s = q;
          b = c;
        }
      }
      this.tg = this.gvec.join();
      return (this.tc = b);
    }
    // ordinary pressure from the modified one, in cells and on boundaries
    pressure() {
      const S = this.S,
        m = S.m,
        g = S.g,
        { gvec: gv, P, A, rA, pw } = this;
      let p0 = 0;
      if (!S.kind.some(k => k === POUT || k === PIN)) {
        const c = this.top();
        p0 = P[c] + S.rho[c] * (gv[0] * g.cx[c] + gv[1] * g.cy[c] + gv[2] * g.cz[c]);
      }
      const fresh = !this.dt;
      for (let c = 0; c < m.nc; c++) S.p[c] = fresh ? 0 : P[c] + S.rho[c] * (gv[0] * g.cx[c] + gv[1] * g.cy[c] + gv[2] * g.cz[c]) - p0;
      for (let f = m.nInt; f < m.nf; f++) {
        const i = f - m.nInt,
          c = m.owner[f],
          k = S.kind[i];
        if (k === POUT || k === PIN) {
          pw[i] = S.pb[i];
          continue;
        }
        const nx = S.dx[f],
          ny = S.dy[f],
          nz = S.dz[f],
          j = 3 * c,
          t = this.on[c] || !rA[c] ? 0 : (A[j] * (S.rPx[f] - nx) + A[j + 1] * (S.rPy[f] - ny) + A[j + 2] * (S.rPz[f] - nz)) / rA[c];
        pw[i] = fresh ? 0 : P[c] - t + S.rho[c] * (gv[0] * g.fx[f] + gv[1] * g.fy[f] + gv[2] * g.fz[f]) - p0;
        S.pb[i] = pw[i];
      }
    }
    /* ---------- stepping ---------- */
    // before every step: start if that has not happened, and stop clearly at models whose equations these steps would skip
    ready() {
      const S = this.S,
        s = S.s_,
        no = Object.entries({
          'the ideal gas law': S.comp,
          'heat transfer': s.models.energy,
          'the tracer': s.models.scalar,
          'a gas mixture': s.species && s.species.on,
          'freezing and melting': s.melt && s.melt.on,
          'moving parts': s.motion && s.motion.on,
          particles: s.particles && s.particles.on,
          'solid parts': S.solid,
          'rotating zones': S.spinData,
          'fans and porous jumps': S.jf || S.vi,
          'a far-field boundary': S.kind.some(k => k === FAR),
        }).find(([, on]) => on);
      if (S.m.axi) throw Error('The free surface does not work on an axisymmetric mesh yet. Use a planar or a 3D one.');
      if (no) throw Error('The free surface does not work together with ' + no[0] + ' yet. Turn one of the two off.');
      if (!this.begun) this.reset();
    }
    // largest step allowed by the flow, by gravity from rest and by surface-tension ripples
    limit() {
      const S = this.S,
        { nInt, nf, owner, neigh, nc } = S.m,
        r = this.rate || (this.rate = F64(nc)),
        V = S.g.V;
      r.fill(0);
      for (let f = 0; f < nf; f++) {
        const q = Math.abs(this.phi[f]);
        r[owner[f]] += q;
        if (f < nInt) r[neigh[f]] += q;
      }
      let x = 0;
      for (let c = 0; c < nc; c++) x = Math.max(x, (0.5 * r[c]) / V[c]);
      this.speed = x;
      let dt = x > 0 ? this.co / x : 1e300;
      if (this.g) dt = Math.min(dt, this.fg * Math.sqrt(this.h / this.g));
      if (this.sigma) dt = Math.min(dt, this.fs * Math.sqrt(((this.r1 + this.r2) * this.h ** 3) / (4 * Math.PI * this.sigma)));
      if (this.dt) dt = Math.min(dt, 1.3 * this.dt);
      return dt;
    }
    substep(dt, res) {
      const S = this.S,
        m = S.m;
      S.saveOld();
      this.r0.set(S.rho);
      this.advect(dt);
      this.dt = dt;
      S.time += dt;
      // mass flux carried by the moving interface
      const { r1, r2, phi, W } = this;
      for (let f = 0; f < m.nf; f++) S.md[f] = (W[f] * (r1 - r2)) / dt + phi[f] * r2;
      S.props(1);
      const mdb = S.md.slice(m.nInt);
      S.applyBC();
      for (let i = 0; i < S.nb; i++) if (S.kind[i] !== INLET) S.md[i + m.nInt] = mdb[i];
      let U = 1e-9;
      for (let c = 0; c < m.nc; c++) U = Math.max(U, S.u[c] ** 2 + S.v[c] ** 2 + S.w[c] ** 2);
      for (let i = 0; i < S.nb; i++) U = Math.max(U, S.ub[i] ** 2 + S.vb[i] ** 2 + S.wb[i] ** 2);
      S.Uref = Math.sqrt(U);
      this.forces();
      this.flow(dt, res);
      if (S.turb) {
        if (!S.gr.w) S.gr.w = F64(3 * m.nc); // the strain rate reads all three gradients, in 2D as well
        S.turbulence(res, 1 / dt, 1 / dt, 0);
      }
      S.uf.set(phi);
      S.ubar.set(phi);
      for (let f = m.nInt; f < m.nf; f++) {
        const i = f - m.nInt,
          k = S.kind[i];
        if (k === POUT || k === PIN || k === OUTF) S.md[f] = phi[f] * (phi[f] < 0 ? r2 + this.ab[i] * (r1 - r2) : S.rho[m.owner[f]]);
      }
      S.applyBC();
      this.pressure();
      S.iter++;
      S.last = res;
      if (!isFinite(res.cont) || !isFinite(res.u) || U > 1e14)
        throw Error(
          'The free-surface run diverged at time ' +
            S.time.toPrecision(4) +
            ' s. Use a smaller time step or Courant number, or check the mesh and boundaries.',
        );
      return res;
    }
    advance() {
      this.ready();
      const S = this.S,
        end = S.time + S.s_.run.dt;
      S.step++;
      S.dtWas = S.dtNow;
      S.dtNow = S.s_.run.dt;
      S.levels = 0; // if the model is switched off, time stepping starts afresh
      S.hook('step');
      const res = {};
      let n = 0,
        most = 0;
      while (S.time < end - 1e-9 * S.s_.run.dt) {
        const left = end - S.time,
          lim = this.limit(),
          k = Math.max(1, Math.ceil(left / lim - 1e-9));
        this.substep(left / k, res);
        most = Math.max(most, this.speed * this.dt);
        if (++n > 20000) throw Error('This time step needs more than 20,000 sub-steps. Use a smaller time step.');
      }
      Object.assign(this.info, { steps: n, dt: this.dt, co: most });
      this.measure();
      S.hook('stepped');
      S.averages();
      return res;
    }
    // steady setting: march in time with the largest safe step
    iterate() {
      this.ready();
      const res = {},
        dt = Math.min(this.limit(), 1e3);
      this.substep(dt, res);
      Object.assign(this.info, { steps: 1, dt, co: this.speed * dt });
      if (this.S.iter % 10 === 0) this.measure();
      return res;
    }
    measure() {
      const { al } = this,
        V = this.S.g.V;
      let v = 0;
      for (let c = 0; c < al.length; c++) v += al[c] * V[c];
      this.info.volume = v;
      return v;
    }
  }

  /* ---------- helpers ---------- */
  function invert(M, k, two) {
    const a = M[k],
      b = M[k + 1],
      d = M[k + 2],
      e = M[k + 3],
      f = M[k + 4],
      i = two ? 1 : M[k + 5];
    const A = e * i - f * f,
      B = d * f - b * i,
      C = b * f - d * e,
      D = 1 / (a * A + b * B + d * C);
    if (!isFinite(D)) {
      M[k] = M[k + 3] = M[k + 5] = 0;
      return;
    }
    M[k] = A * D;
    M[k + 1] = B * D;
    M[k + 2] = C * D;
    M[k + 3] = (a * i - d * d) * D;
    M[k + 4] = (b * d - a * f) * D;
    M[k + 5] = two ? 0 : (a * e - b * b) * D;
  }
  function sort4(o, k, a, b, c, d) {
    let t;
    if (a > b) (t = a), (a = b), (b = t);
    if (c > d) (t = c), (c = d), (d = t);
    if (a > c) (t = a), (a = c), (c = t);
    if (b > d) (t = b), (b = d), (d = t);
    if (b > c) (t = b), (b = c), (c = t);
    o[k] = a;
    o[k + 1] = b;
    o[k + 2] = c;
    o[k + 3] = d;
  }
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const norm = a => {
    const l = Math.hypot(a[0], a[1], a[2]) || 1;
    return [a[0] / l, a[1] / l, a[2] / l];
  };
  // Gaussian elimination with pivoting on a K x (K+1) row-major system; the answer lands in the last column
  function solveK(M, K) {
    const w = K + 1;
    for (let i = 0; i < K; i++) {
      let p = i;
      for (let r = i + 1; r < K; r++) if (Math.abs(M[r * w + i]) > Math.abs(M[p * w + i])) p = r;
      if (!(Math.abs(M[p * w + i]) > 1e-10)) return false;
      if (p !== i)
        for (let j = 0; j < w; j++) {
          const t = M[i * w + j];
          M[i * w + j] = M[p * w + j];
          M[p * w + j] = t;
        }
      for (let r = 0; r < K; r++) {
        if (r === i) continue;
        const f = M[r * w + i] / M[i * w + i];
        if (f) for (let j = i; j < w; j++) M[r * w + j] -= f * M[i * w + j];
      }
    }
    for (let i = 0; i < K; i++) M[i * w + K] /= M[i * w + i];
    return true;
  }
  /* ---------- joining the solver ---------- */
  Object.assign((MR.bcText = MR.bcText || {}), { open: 1, wet: 1 }); // boundary settings that are choices, not formulas
  MR.ext = MR.ext || [];
  MR.ext.push({
    id: 'vof',
    active: S => !!(S.s_ && S.s_.vof && S.s_.vof.on),
    set(S) {
      if (!S.vof) S.vof = new FreeSurface(S);
      S.vof.set();
    },
    init: (S, o) => S.vof.reset(o),
    props: S => S.vof && S.vof.props(),
    phases: S => S.vof.bc(),
    iterate: S => S.vof.iterate(),
    advance: S => S.vof.advance(),
    converged: () => false, // steady marching goes on for as many steps as were asked for: a small change per step does not mean settled
    save: S => ({
      al: Float64Array.from(S.vof.al),
      P: Float64Array.from(S.vof.P),
      A: Float64Array.from(S.vof.A),
      phi: Float64Array.from(S.vof.phi),
      n: Float64Array.from(S.vof.n),
      on: Uint8Array.from(S.vof.on),
      dt: S.vof.dt,
    }),
    load(S, o) {
      const v = S.vof;
      for (const k of ['al', 'P', 'A', 'phi', 'n', 'on']) if (o[k] && o[k].length === v[k].length) v[k].set(o[k]);
      v.dt = o.dt;
      v.stale = v.begun = true;
      v.cold = false;
    },
    // the mesh was refined or coarsened: the same liquid in new cells
    remeshed(S) {
      const v = S.vof;
      v.S = S;
      v.set();
      v.on.fill(0);
      for (let c = 0; c < S.m.nc; c++) v.al[c] = v.al[c] < EPS ? 0 : v.al[c] > 1 - EPS ? 1 : v.al[c];
      v.restart();
    },
    field(S, name, set) {
      const v = S.vof;
      if (name === 'volume-fraction')
        return set(
          c => v.al[c],
          i => v.ab[i],
        );
      if (name === 'liquid-volume')
        return set(
          c => v.al[c] * S.g.V[c],
          i => v.al[S.m.owner[i + S.m.nInt]] * S.g.V[S.m.owner[i + S.m.nInt]],
        );
      if (name === 'mixture-density')
        return set(
          c => S.rho[c],
          i => S.rhob[i],
        );
      if (name === 'interface-curvature') return set(c => (v.on[c] ? v.kap[c] : 0));
    },
  });
  MR.FreeSurface = FreeSurface;

  /* ---------- geometry: a rectangular tank, open or closed, with an optional block on the floor ---------- */
  const P = (k, label, val, unit, extra) => ({ k, label, val, unit, ...extra });
  MR.templates.push({
    id: 'tank',
    name: 'Tank',
    params: [
      P('L', 'Width', 1, 'm'),
      P('H', 'Height', 0.6, 'm'),
      P('top', 'Top', 'open', '', { opts: ['open', 'closed'] }),
      P('n', 'Cells across width', 80),
      P('bx', 'Block, distance from left', 0.52, 'm'),
      P('bw', 'Block width, 0 for none', 0.04, 'm'),
      P('bh', 'Block height, 0 for none', 0.075, 'm'),
    ],
    build(p) {
      const h = p.L / Math.max(2, Math.round(p.n)),
        e = 1e-6 * p.L,
        some = p.bw > 0 && p.bh > 0;
      if (some && !(p.bx >= 0 && p.bx + p.bw <= p.L + e && p.bh < p.H - e))
        throw Error('The block does not fit in the tank. Make it smaller or move it.');
      // mesh lines through the stops, equal cells in between
      const line = stops => {
        const o = [0];
        for (const b of stops) {
          const a = o[o.length - 1],
            n = Math.max(1, Math.round((b - a) / h));
          if (b - a > e) for (let i = 1; i <= n; i++) o.push(i < n ? a + ((b - a) * i) / n : b);
        }
        return o;
      };
      return MR.tensor(line(some ? [p.bx, p.bx + p.bw, p.L] : [p.L]), line(some ? [p.bh, p.H] : [p.H]), {
        mask: (x, y) => !some || y > p.bh || x < p.bx || x > p.bx + p.bw,
        tag: (x, y, d) =>
          d === 'v'
            ? x < e
              ? 'wall-left'
              : x > p.L - e
                ? 'wall-right'
                : 'block'
            : y < e
              ? 'floor'
              : y > p.H - e
                ? p.top === 'closed'
                  ? 'lid'
                  : 'outlet-top'
                : 'block',
      });
    },
  });

  /* ---------- on screen: panel, boundary fields, results, search words and the ready-made case ---------- */
  const on = s => !!(s.vof && s.vof.on),
    wets = s => on(s) && +s.vof.sigma > 0,
    F = (path, label, type, extra) => ({ path, label, type, show: on, ...extra }),
    head = (label, show = on) => ({ path: '', label, type: 'heading', show }),
    note = (label, show = on) => ({ path: '', label, type: 'note', show }),
    find = (term, go, alias, field, note) => ({ term, go, alias: alias.split('|'), field, note }),
    levelHelp = 'Height of the liquid, measured upwards against gravity. A number, or a formula in t.',
    inlet = [
      head('Multiphase'),
      F('open', 'Open channel', 'bool', { def: false, help: 'Liquid enters below a set level and gas above it.' }),
      F('level', 'Free-surface level', 'expr', { unit: 'm', def: 0, help: levelHelp, show: (s, b) => on(s) && !!b.open }),
      F('vf', 'Volume fraction, liquid', 'expr', {
        def: 1,
        help: '1 is liquid, 0 is gas. A formula can split the inlet: y < 0.5 ? 1 : 0.',
        show: (s, b) => on(s) && !b.open,
      }),
    ];
  (MR.schemaExt = MR.schemaExt || []).push({
    id: 'vof',
    panels: [
      {
        id: 'vof',
        group: 'setup',
        title: 'Multiphase',
        alias: ['free surface', 'VOF', 'volume of fluid', 'two-phase', 'phases', 'open channel', 'surface tension', 'water level'],
        note: 'Two fluids that do not mix, such as water and air, with a sharp surface between them.',
        fields: [
          F('vof.on', 'Volume of fluid (VOF)', 'bool', {
            def: false,
            show: null,
            help: 'Follows the surface between a liquid and a gas through time. Press Initialize after changing where the liquid starts.',
          }),
          note(
            'Heat transfer, the tracer and the ideal gas law do not work together with this model yet. Turn them off before you run.',
            s => on(s) && (s.models.energy || s.models.scalar || s.material.density === 'ideal-gas'),
          ),
          note('This mesh is axisymmetric. The free surface needs a planar or a 3D one for now.', (s, b, geo) => on(s) && !!(geo && geo.axi)),
          note(
            'Time is set to Steady, so this marches forward with the largest safe step. Choose Transient under General to get results at set times.',
            s => on(s) && s.general.time !== 'transient',
          ),
          note('Gravity is zero. Set it under General if weight matters, for example -9.81 along y.', s => on(s) && !s.general.gravity.some(g => +g)),
          head('Liquid phase'),
          F('vof.rho1', 'Density', 'number', { unit: 'kg/m³', def: 998.2, min: 1e-12 }),
          F('vof.mu1', 'Viscosity', 'number', { unit: 'Pa·s', def: 1.002e-3, min: 0 }),
          head('Gas phase'),
          F('vof.rho2', 'Density', 'number', { unit: 'kg/m³', def: 1.225, min: 1e-12 }),
          F('vof.mu2', 'Viscosity', 'number', { unit: 'Pa·s', def: 1.789e-5, min: 0 }),
          head('Phase interaction'),
          F('vof.sigma', 'Surface tension coefficient', 'number', {
            unit: 'N/m',
            def: 0,
            min: 0,
            help: '0 leaves it out. Clean water in air at 20 °C has 0.0728. Matters for drops and films of a few millimetres; small cells then need small time steps.',
          }),
          F('vof.angle', 'Contact angle', 'number', {
            unit: '°',
            def: 90,
            min: 5,
            max: 175,
            help: 'Measured through the liquid. Below 90° the liquid wets the walls, above 90° it beads. Any wall can set its own under Boundary Conditions.',
            show: wets,
          }),
          head('Initial volume fraction'),
          F('vof.fill', 'Liquid at the start', 'select', {
            def: 'level',
            options: [
              ['level', 'Flat level'],
              ['expr', 'Region by formula'],
            ],
          }),
          F('vof.level', 'Free-surface level', 'number', {
            unit: 'm',
            help: 'Everything below this height is liquid, measured upwards against gravity.',
            show: s => on(s) && s.vof.fill !== 'expr',
          }),
          F('vof.init', 'Volume fraction, liquid', 'expr', {
            help: '1 is liquid, 0 is gas, in x, y and z. Example: x < 0.25 && y < 0.4 ? 1 : 0',
            show: s => on(s) && s.vof.fill === 'expr',
          }),
          head('Courant number limits'),
          F('vof.coi', 'Interface Courant number', 'number', {
            def: 0.4,
            min: 0.01,
            max: 1,
            step: 0.05,
            help: 'The largest share of a cell the surface may cross at once. The surface moves in several small moves when one would be too large.',
          }),
          F('vof.co', 'Global Courant number', 'number', {
            def: 1,
            min: 0.01,
            max: 2,
            step: 0.05,
            help: 'Each time step is split into as many sub-steps as this limit asks for, so a long time step stays safe but takes longer.',
          }),
        ],
      },
      { id: 'material', fields: [note('The free surface is on, so density and viscosity come from its two phases.')] },
    ],
    bc: {
      'velocity-inlet': inlet,
      'mass-flow-inlet': inlet,
      'pressure-inlet': inlet,
      'pressure-outlet': [
        head('Multiphase'),
        F('open', 'Open channel', 'bool', { def: false, help: 'Liquid stands at a set level outside, and its weight is added to the pressure.' }),
        F('level', 'Free-surface level', 'expr', { unit: 'm', def: 0, help: levelHelp, show: (s, b) => on(s) && !!b.open }),
        F('vf', 'Backflow volume fraction', 'expr', {
          def: 0,
          help: 'What comes back in if the flow turns round: 0 is gas, 1 is liquid.',
          show: (s, b) => on(s) && !b.open,
        }),
      ],
      wall: [
        head('Multiphase', wets),
        F('wet', 'Wall adhesion', 'select', {
          def: 'all',
          options: [
            ['all', 'Same contact angle as all walls'],
            ['own', 'Own contact angle'],
          ],
          show: wets,
        }),
        F('contact', 'Contact angle', 'number', { unit: '°', def: 90, min: 5, max: 175, show: (s, b) => wets(s) && b.wet === 'own' }),
      ],
    },
    results: [
      { id: 'volume-fraction', label: 'Volume fraction, liquid', unit: '', group: 'Free surface', show: on },
      { id: 'liquid-volume', label: 'Liquid volume in each cell', unit: 'm³', group: 'Free surface', show: on },
      { id: 'mixture-density', label: 'Mixture density', unit: 'kg/m³', group: 'Free surface', show: on },
      { id: 'interface-curvature', label: 'Interface curvature', unit: '1/m', group: 'Free surface', show: wets },
    ],
    search: [
      find(
        'Volume of fluid (VOF)',
        'vof',
        'VOF|multiphase|two phase|two-phase|multiphase model|immiscible fluids|water and air|eulerian|mixture model|explicit VOF',
        'vof.on',
      ),
      find(
        'Free surface',
        'vof',
        'interface|water surface|sloshing|dam break|waves|splash|tank filling|filling|drops|droplet|bubble|bubbles|jet in air',
        'vof.on',
      ),
      find('Phases', 'vof', 'primary phase|secondary phase|phase properties|liquid density|gas density|two fluids', 'vof.rho1'),
      find('Surface tension', 'vof', 'sigma|CSF|continuum surface force|capillary|weber number|phase interaction', 'vof.sigma'),
      find(
        'Contact angle',
        'vof',
        'wall adhesion|wetting|hydrophobic|hydrophilic|meniscus',
        'vof.angle',
        'Shown once surface tension is above zero.',
      ),
      find(
        'Initial volume fraction',
        'vof',
        'patch liquid|patch volume fraction|starting water level|water column|liquid level|fill level',
        'vof.fill',
      ),
      find(
        'Interface Courant number',
        'vof',
        'courant number for VOF|volume fraction courant|sub-time step|sub-steps|maximum number of sub-steps',
        'vof.coi',
      ),
      find(
        'Interface reconstruction',
        'vof',
        'PLIC|geo-reconstruct|geometric reconstruction|compressive scheme|HRIC|CICSAM|sharp interface|volume fraction scheme',
        'vof.on',
        'Built in: a plane is fitted in every cell the surface cuts, so there is no scheme to choose.',
      ),
      find('Volume fraction at an inlet', 'bcs', 'inlet volume fraction|phase volume fraction|liquid inlet|backflow volume fraction', 'bc:vf'),
      find(
        'Open channel',
        'bcs',
        'open channel flow|free surface level|water level|river|weir|spillway|flume|downstream level|tailwater',
        'bc:open@pressure-outlet',
        'Turn on the free surface first.',
      ),
      find(
        'Liquid volume',
        'reports',
        'volume of liquid|amount of water|liquid holdup',
        '#volume',
        'Take the integral of the liquid volume fraction.',
      ),
    ],
    examples: [
      {
        id: 'dam-break',
        title: 'Dam break',
        text: 'A column of water collapses, shoots along the floor, leaps over a block and slams into the far wall, with a little splashing over the rim. A transient run you can watch live.',
        template: 'tank',
        params: {},
        setup(s) {
          s.general.time = 'transient';
          s.general.gravity = [0, -9.81, 0];
          s.vof = {
            on: true,
            rho1: 998.2,
            mu1: 1.002e-3,
            rho2: 1.225,
            mu2: 1.789e-5,
            sigma: 0,
            fill: 'expr',
            init: 'x < 0.25 && y < 0.42 ? 1 : 0',
          };
          Object.assign(s.ref, { rho: 998.2, U: 2, A: 0.25, L: 0.25 });
          s.monitors = [
            { id: 'liquid', name: 'Liquid volume', kind: 'volume', field: 'volume-fraction', how: 'integral' },
            { id: 'slam', name: 'Highest pressure on the right wall', kind: 'surface', zone: 'wall-right', field: 'pressure', how: 'max' },
          ];
        },
        run: { dt: 0.01, steps: 160, inner: 1 },
        view: { field: 'volume-fraction', map: 'current', range: [0, 1], iso: { field: 'volume-fraction', value: 0.5 } },
        draw:
          '<path d="M44 4v64h152V4" fill="none" stroke="currentColor" stroke-width="4"/><path d="M46 20c22-2 30 12 36 26 5 12 16 16 30 16h8V66H46z" fill="currentColor" opacity=".45"/>' +
          '<path d="M124 52h7v14h-7z" fill="currentColor"/><path d="M118 60c4-14 12-26 30-32M150 27l6-2M160 25l5 0" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
      },
    ],
    limits: {
      remove: ['multiphase'],
      add: [
        {
          id: 'multiphase',
          text: 'Boiling and condensation, more than two fluids, or bubbles and drops smaller than a few cells. The free surface follows two fluids that do not mix.',
        },
      ],
    },
  });
})(typeof globalThis !== 'undefined' ? globalThis : self);
