/* Rillwork add-on: freezing and melting on a fixed mesh (enthalpy-porosity method).

   Physics, from the published method of Voller and Prakash (1987), Brent, Voller and Reid (1988) and Voller and Swaminathan (1991):
   - Each cell holds a liquid fraction f. Its enthalpy is H = c(f) (T - Tr) + f L, with c(f) = f cl + (1 - f) cs and Tr the middle of the melting range.
   - f follows temperature between solidus and liquidus. For a pure material the two are equal and f comes from the cell's heat balance instead.
   - The change of H is added to the temperature equation as a linearised source, so the front can cross cells without small time steps.
   - A drag C (1 - f)^2 / (f^3 + q) brings the velocity to rest in the solid (or to the pull speed, for casting).
   Liquid properties are the ones in the Material settings. Solid conductivity and heat capacity are set here. One density serves both phases.

   Settings: setup.melt = {on, preset, Ts, Tl, L, ks, cs, C, q, start, T0, u, v, w, water, zones}. */
(function (G) {
  'use strict';
  const MR = (G.MR = G.MR || {});

  const DEFAULTS = {
    on: false,
    preset: 'gallium',
    Ts: 302.93, // solidus, K
    Tl: 302.93, // liquidus, K
    L: 80160, // latent heat, J/kg
    ks: 32, // solid conductivity, W/m-K
    cs: 381.5, // solid heat capacity, J/kg-K
    C: 1.6e6, // mushy-zone drag, kg/m3-s
    q: 1e-3, // keeps the drag finite in full solid
    start: 'solid', // phase of cells that start exactly at the melting point
    T0: '', // starting temperature (number or expression); empty keeps the one from Initialize
    u: 0, // pull velocity of the solid, m/s
    v: 0,
    w: 0,
    water: false, // buoyancy from water's own density curve, with its maximum at 4 C
    zones: '', // cell zones that can melt; empty means all
  };
  MR.meltDefaults = () => ({ ...DEFAULTS });

  /* Ready-made materials. The liquid values go to the Material settings, the solid ones to the melting settings.
     src says where the numbers come from. */
  const PRESETS = {
    gallium: {
      name: 'Gallium',
      Ts: 302.93,
      Tl: 302.93,
      L: 80160,
      ks: 32,
      cs: 381.5,
      liquid: { rho: 6093, mu: 1.81e-3, cp: 381.5, kt: 32, beta: 1.2e-4 },
      src: 'the values Brent, Voller and Reid (1988) used for the melting experiment of Gau and Viskanta',
    },
    ice: {
      name: 'Water and ice',
      Ts: 273.15,
      Tl: 273.15,
      L: 333600,
      ks: 2.22,
      cs: 2050,
      water: true,
      liquid: { rho: 999.97, mu: 1.518e-3, cp: 4205, kt: 0.57, beta: 0 },
      src: 'ice at 0 °C from the Engineering ToolBox, water near 5 °C and the latent heat from the CRC Handbook, density curve of Gebhart and Mollendorf (1977)',
    },
    octadecane: {
      name: 'Paraffin wax (octadecane)',
      Ts: 301.13,
      Tl: 301.13,
      L: 236980,
      ks: 0.334,
      cs: 1921,
      liquid: { rho: 776.9, mu: 3.96e-3, cp: 2230, kt: 0.152, beta: 8.68e-4 },
      src: 'the property review of Faden and others, Materials 12 (2019) 2974',
    },
    aluminium: {
      name: 'Aluminium, pure',
      Ts: 933.5,
      Tl: 933.5,
      L: 397000,
      ks: 211,
      cs: 1190,
      liquid: { rho: 2378, mu: 1.34e-3, cp: 1180, kt: 91, beta: 1.31e-4 },
      src: 'Valencia and Quested, Thermophysical Properties, ASM Handbook volume 15',
    },
    a356: {
      name: 'Casting aluminium, A356',
      Ts: 840,
      Tl: 887,
      L: 425000,
      ks: 147,
      cs: 1090,
      liquid: { rho: 2401, mu: 1.38e-3, cp: 1160, kt: 70, beta: 1.1e-4 },
      src: 'Valencia and Quested, ASM Handbook volume 15, after Mills; the viscosity is an estimate',
    },
  };
  MR.meltPresets = PRESETS;
  // put a preset into a settings object
  MR.applyMeltPreset = function (s, id) {
    const p = PRESETS[id];
    s.melt = { ...DEFAULTS, ...s.melt, preset: id, filled: id };
    if (!p) return s;
    for (const k of ['Ts', 'Tl', 'L', 'ks', 'cs']) s.melt[k] = p[k];
    s.melt.water = !!p.water;
    Object.assign(s.material, p.liquid, { name: p.name, density: p.water ? 'constant' : 'boussinesq', Tref: p.Tl, muModel: 'constant' });
    s.models.energy = true;
    return s;
  };

  const active = S => !!(S.s_.melt && S.s_.melt.on);

  /* Water density near freezing: rho = rho_max (1 - a |T - 4.0293 C|^q), fit of Gebhart and Mollendorf (1977) for fresh water at 1 atm. */
  const WATER = { rho: 999.972, a: 9.297173e-6, q: 1.894816, Tmax: 277.179325 };

  /* ---------- per-solver data ---------- */
  function data(S) {
    const nc = S.m.nc;
    if (!S.fl || S.fl.length !== nc) S.fl = new Float64Array(nc).fill(1); // liquid fraction: kept on S so saved states carry it
    if (!S.melt_ || S.melt_.nc !== nc)
      S.melt_ = { nc, f1: new Float64Array(nc).fill(1), f2: new Float64Array(nc).fill(1), can: new Uint8Array(nc), win: null };
    return S.melt_;
  }
  function settings(S) {
    const m = { ...DEFAULTS, ...S.s_.melt },
      D = data(S);
    for (const k of ['Ts', 'Tl', 'L', 'ks', 'cs', 'C', 'q', 'u', 'v', 'w']) m[k] = +m[k];
    if (!(m.L > 0)) throw Error('Freezing and melting needs a latent heat above zero.');
    if (!(m.ks > 0) || !(m.cs > 0)) throw Error('Freezing and melting needs a conductivity and a heat capacity for the solid.');
    if (m.Ts > m.Tl) [m.Ts, m.Tl] = [m.Tl, m.Ts];
    m.kl = S.s_.material.kt;
    m.cl = S.s_.material.cp;
    m.Tr = (m.Ts + m.Tl) / 2;
    // slope of f against T; a pure material gets a very steep one, which pins its front cells to the melting point
    m.range = m.Tl - m.Ts;
    m.slope = 1 / Math.max(m.range, 1e-5 * Math.max(1, m.L / m.cl / 100));
    m.pull = m.u || m.v || m.w ? [m.u, m.v, m.w] : null;
    const want = String(m.zones || '')
      .split(/[,;]+/)
      .map(z => z.trim())
      .filter(Boolean);
    const ok = S.m.cellZones.map(z => z.type !== 'solid' && (!want.length || want.includes(z.name)));
    for (let c = 0; c < S.m.nc; c++) D.can[c] = ok[S.m.cellZone[c]] ? 1 : 0;
    D.m = m;
    if (m.pull) solidInflow(S);
    return m;
  }
  // mass of moving solid that enters each cell, for the pull velocity
  function solidInflow(S) {
    const { nInt, nf, owner, neigh, nc } = S.m,
      g = S.g,
      D = S.melt_,
      [u, v, w] = D.m.pull,
      ms = (D.ms = new Float64Array(nf)),
      win = (D.win = new Float64Array(nc)),
      rho = S.s_.material.rho;
    for (let f = 0; f < nf; f++) {
      const q = (ms[f] = rho * (u * g.Sx[f] + v * g.Sy[f] + w * g.Sz[f]));
      if (q < 0) win[owner[f]] -= q;
      else if (f < nInt) win[neigh[f]] += q;
    }
  }
  const fOf = (m, T) => (T >= m.Tl ? (T > m.Tl || m.start === 'liquid' || m.range > 0 ? 1 : 0) : T <= m.Ts ? 0 : (T - m.Ts) / m.range);
  const Tinv = (m, f) => m.Ts + f * m.range;
  const heat = (m, f) => f * m.cl + (1 - f) * m.cs;
  /* Conductivity between two temperatures, from the integral of k dT (Kirchhoff's transformation). A cell holding the front sits at the
     melting point, so heat reaches it through the phase next to it, not through a blend of both. */
  const theta = (m, T) =>
    T <= m.Ts
      ? m.ks * (T - m.Ts)
      : T >= m.Tl
        ? ((m.ks + m.kl) / 2) * m.range + m.kl * (T - m.Tl)
        : (T - m.Ts) * (m.ks + ((m.kl - m.ks) * (T - m.Ts)) / (2 * m.range));
  const between = (m, a, b, fallback) => (Math.abs(a - b) > 1e-6 ? (theta(m, a) - theta(m, b)) / (a - b) : fallback);
  // enthalpy per kg above solid at Tr
  const H = (m, T, f) => heat(m, f) * (T - m.Tr) + f * m.L;

  /* ---------- hooks ---------- */
  const melt = {
    id: 'melt',
    active,
    set(S) {
      const m = S.s_.melt;
      // a preset that was named but never filled in (from a script, say) is filled in here
      if (m.preset && m.preset !== 'custom' && m.filled !== m.preset && PRESETS[m.preset]) {
        const own = { ...m };
        MR.applyMeltPreset(S.s_, m.preset);
        for (const k in own) if (k !== 'filled' && k !== 'preset' && k !== 'water' && (!(k in PRESETS[m.preset]) || own[k] !== DEFAULTS[k])) S.s_.melt[k] = own[k]; // values given beside the name win
        const g = S.s_.general.gravity;
        S.grav = g.some(v => v) && S.s_.material.density !== 'constant' ? g : null;
      }
      S.s_.models.energy = true;
      settings(S);
    },
    before(S) {
      if (S.s_.species && S.s_.species.on) throw Error('Freezing and melting follows one material, not a mixture of gases. Switch one of them off.');
    },
    reset(S) {
      if (S.melt_) S.melt_.live = null;
    },
    init(S) {
      const m = settings(S),
        D = S.melt_,
        g = S.g;
      if (m.T0 !== '' && m.T0 !== null && m.T0 !== undefined) {
        const E = MR.expr(m.T0);
        for (let c = 0; c < S.m.nc; c++) S.T[c] = E({ x: g.cx[c], y: g.cy[c], z: g.cz[c], t: 0 });
        S.props(1, true);
      }
      for (let c = 0; c < S.m.nc; c++) {
        S.fl[c] = D.can[c] ? fOf(m, S.T[c]) : 1;
        if (S.fl[c] < 0.5) S.u[c] = S.v[c] = S.w[c] = 0;
      }
      if (m.pull) for (let c = 0; c < S.m.nc; c++) if (S.fl[c] < 0.5) [S.u[c], S.v[c], S.w[c]] = m.pull;
      D.f1.set(S.fl);
      D.f2.set(S.fl);
      S.applyBC();
      S.flux(true);
    },
    step(S) {
      const D = data(S);
      D.f2.set(D.f1);
      D.f1.set(S.fl);
    },
    momentum(S, d, bu, bv, bw) {
      const D = S.melt_,
        m = D.m,
        V = S.g.V,
        f = S.fl,
        P = m.pull || [0, 0, 0];
      for (let c = 0; c < S.m.nc; c++) {
        if (f[c] >= 1 || !D.can[c]) continue;
        const s = 1 - f[c],
          A = ((m.C * s * s) / (f[c] ** 3 + m.q)) * V[c];
        d[c] += A;
        bu[c] += A * P[0];
        bv[c] += A * P[1];
        bw[c] += A * P[2];
      }
      if (m.water) {
        const G = S.s_.general.gravity,
          r = S.s_.material.rho;
        for (let c = 0; c < S.m.nc; c++) {
          const b = -r * WATER.a * Math.pow(Math.abs(S.T[c] - WATER.Tmax), WATER.q) * V[c];
          bu[c] += b * G[0];
          bv[c] += b * G[1];
          bw[c] += b * G[2];
        }
      }
    },
    energy(S, Su, Sp) {
      const D = S.melt_,
        m = D.m,
        { nc, nInt, nf, owner, neigh } = S.m,
        { T, fl: f, rho } = S,
        cr = m.cl,
        [t0, t1, t2] = S.timeCoef(),
        o1 = S.old,
        o2 = S.old2 || S.old,
        V = S.g.V;
      const same = m.ks === m.kl;
      if (!same) {
        const gf = D.gf || (D.gf = new Float64Array(nInt)),
          Pt = S.s_.material.Prt;
        for (let k = 0; k < nInt; k++) {
          const a = owner[k],
            b = neigh[k],
            x = S.fw[k];
          if (D.can[a] && D.can[b]) {
            const ka = f[a] * m.kl + (1 - f[a]) * m.ks,
              kb = f[b] * m.kl + (1 - f[b]) * m.ks;
            gf[k] = between(m, T[a], T[b], (ka + kb) / 2) / cr + (S.turb ? (x * S.mut[a] + (1 - x) * S.mut[b]) / Pt : 0);
          } else gf[k] = x * S.gam[a] + (1 - x) * S.gam[b];
        }
        S.gf = gf;
      }
      for (let c = 0; c < nc; c++) {
        if (!D.can[c]) continue;
        const fc = f[c],
          Ti = Tinv(m, fc),
          // is this cell changing phase, or about to?
          live = (fc > 0 && fc < 1) || (fc === 0 && T[c] > m.Ts) || (fc === 1 && T[c] < m.Tl);
        D.live[c] = live ? 1 : 0;
        if (fc < 1) S.gam[c] += ((1 - fc) * (m.ks - m.kl)) / cr;
        const cc = heat(m, fc),
          Le = m.L + (m.cl - m.cs) * (T[c] - m.Tr),
          sl = live ? m.slope * Le : 0;
        if (t0) {
          const r = rho[c] / cr,
            a = o1.T[c],
            b = o2.T[c];
          Sp[c] += r * t0 * (cc - cr + sl);
          Su[c] -= r * (t0 * (fc * m.L - cc * m.Tr - sl * Ti) - t1 * (H(m, a, D.f1[c]) - cr * a) - t2 * (H(m, b, D.f2[c]) - cr * b));
        }
        if (m.pull) {
          const w = D.win[c] / (cr * V[c]);
          Su[c] += w * ((1 - fc) * Le + sl * Ti);
          Sp[c] += w * sl;
        }
      }
      if (m.pull) {
        // heat carried by the moving solid entering each cell
        const psi = c => (D.can[c] ? (1 - f[c]) * (m.L + (m.cl - m.cs) * (T[c] - m.Tr)) : 0);
        for (let k = 0; k < nf; k++) {
          const q = D.ms[k];
          if (k < nInt) {
            const up = q >= 0 ? owner[k] : neigh[k],
              dn = q >= 0 ? neigh[k] : owner[k];
            Su[dn] -= (Math.abs(q) * psi(up)) / (cr * V[dn]);
          } else if (q < 0) {
            const Tb = S.Tb[k - nInt];
            Su[owner[k]] += (q * (1 - fOf(m, Tb)) * (m.L + (m.cl - m.cs) * (Tb - m.Tr))) / (cr * V[owner[k]]);
          }
        }
      }
    },
    stepped(S) {
      const D = S.melt_;
      D.close = true;
      S.energy(...S.timeCoef());
      D.close = false;
    },
    after(S, res) {
      if (S.turb) for (let c = 0; c < S.m.nc; c++) S.mut[c] *= S.fl[c];
      res.front = S.melt_.df;
    },
    converged(S) {
      return S.melt_.df < 1e-4;
    },
    field(S, name, set) {
      const D = S.melt_,
        m = D && D.m;
      if (!m) return;
      const wall = (i, c) => S.fl[c];
      if (name === 'liquid-fraction') return set(c => S.fl[c], wall);
      if (name === 'solid-fraction')
        return set(
          c => 1 - S.fl[c],
          (i, c) => 1 - S.fl[c],
        );
      if (name === 'solid-density') return set(c => (1 - S.fl[c]) * S.rho[c]);
      if (name === 'stored-heat') return set(c => S.rho[c] * H(m, S.T[c], S.fl[c]));
      if (name === 'mushy-drag') return set(c => (m.C * (1 - S.fl[c]) ** 2) / (S.fl[c] ** 3 + m.q));
    },
  };
  (MR.ext = MR.ext || []).push(melt);

  /* After each temperature solve, move the liquid fraction by the heat each changing cell gained or lost.
     Returns the largest change. */
  function update(S, round) {
    const D = S.melt_,
      m = D.m,
      { T, fl: f } = S;
    if (!round) D.way.fill(1);
    let big = 0;
    for (let c = 0; c < S.m.nc; c++) {
      if (!D.can[c]) continue;
      if (!D.live[c]) {
        // left single-phase but crossed the melting range: go round again with this cell switched on
        if ((f[c] === 1 && T[c] < m.Tl - 1e-9) || (f[c] === 0 && T[c] > m.Ts + 1e-9)) big = Math.max(big, 1);
        continue;
      }
      const r = Math.min(1, Math.max(0, f[c] + m.slope * (T[c] - Tinv(m, f[c])))) - f[c];
      // a cell whose change swings back and forth gets a shorter step (Aitken's rule)
      if (round && r * D.last[c] < 0) D.way[c] = Math.max(0.1, (D.way[c] * D.last[c]) / (D.last[c] - r));
      D.last[c] = r;
      f[c] += D.way[c] * r;
      if (Math.abs(r) > big) big = Math.abs(r);
    }
    return big;
  }

  /* The temperature equation and the liquid fraction are solved together, a few rounds per flow iteration. */
  const P = MR.Solver.prototype,
    energy0 = P.energy;
  P.energy = function (t0, t1, t2) {
    if (!active(this)) return energy0.call(this, t0, t1, t2);
    const D = this.melt_;
    if (!D.live) {
      D.live = new Uint8Array(D.nc);
      D.way = new Float64Array(D.nc);
      D.last = new Float64Array(D.nc);
    }
    let first = 0;
    // a few rounds while the flow is still changing; the end of each time step closes the heat balance fully
    const rounds = D.close ? 40 : t0 ? 3 : 4;
    for (let k = 0; k < rounds; k++) {
      const r = energy0.call(this, t0, t1, t2);
      this.gf = null;
      if (!k) first = r;
      D.df = update(this, k);
      D.rounds = k + 1;
      if (D.df < 1e-6 && r < 1e-7) break;
    }
    return first;
  };
  // solid conductivity at walls
  const wall0 = P.wallVisc;
  P.wallVisc = function () {
    wall0.call(this);
    if (!active(this) || !this.melt_ || !this.melt_.m) return;
    const m = this.melt_.m,
      { nInt, owner } = this.m;
    for (let i = 0; i < this.nb; i++) {
      const c = owner[i + nInt];
      if (this.melt_.can[c] && m.ks !== m.kl) this.gamb[i] *= between(m, this.Tb[i], this.T[c], this.fl[c] * m.kl + (1 - this.fl[c]) * m.ks) / m.kl;
    }
  };
  // boundary heat report: solid that is pulled through a boundary carries its enthalpy without the latent heat
  const fluxes0 = P.fluxes;
  P.fluxes = function () {
    const R = fluxes0.call(this),
      D = this.melt_;
    if (!active(this) || !D || !D.m || !D.m.pull) return R;
    const m = D.m;
    this.m.zones.forEach((z, k) => {
      for (let f = z.start; f < z.start + z.count; f++) {
        const i = f - this.m.nInt,
          c = this.m.owner[f],
          s = D.ms[f] < 0 ? 1 - fOf(m, this.Tb[i]) : 1 - this.fl[c];
        if (this.kind[i] !== 0 && this.kind[i] !== 3) R[k].heat += D.ms[f] * s * (m.L + (m.cl - m.cs) * (this.Tb[i] - m.Tr));
      }
    });
    return R;
  };
  // saved states carry the liquid fraction
  const state0 = P.state,
    restore0 = P.restore;
  P.state = function () {
    const o = state0.call(this);
    if (active(this)) o.f.fl = Float64Array.from(this.fl);
    return o;
  };
  P.restore = function (o) {
    if (active(this)) data(this);
    restore0.call(this, o);
    if (active(this)) {
      this.melt_.f1.set(this.fl);
      this.melt_.f2.set(this.fl);
    }
  };

  /* ---------- on screen ---------- */
  const val = (s, k) => (s.melt && s.melt[k] !== undefined ? s.melt[k] : DEFAULTS[k]),
    on = s => !!(s.melt && s.melt.on),
    F = (path, label, type, extra) => ({ path, label, type, show: on, ...extra }),
    fill = (s, v) => MR.applyMeltPreset(s, v);
  (MR.schemaExt = MR.schemaExt || []).push({
    panels: [
      {
        id: 'melt',
        group: 'setup',
        title: 'Freezing and melting',
        alias: ['solidification', 'melting', 'phase change', 'casting', 'ice'],
        fields: [
          {
            path: 'melt.on',
            label: 'Material can freeze or melt',
            type: 'bool',
            def: false,
            help: 'Follows a front between solid and liquid through the mesh, with the heat it takes up or gives off.',
            // filled in by the page when the switch or the material changes
            apply: (s, v) => v && !(s.melt && s.melt.filled) && fill(s, val(s, 'preset')),
          },
          F('melt.preset', 'Material', 'select', {
            def: DEFAULTS.preset,
            options: Object.entries(PRESETS)
              .map(([k, p]) => [k, p.name])
              .concat([['custom', 'Your own values']]),
            help: 'Sets the liquid under Materials and the solid here.',
            apply: fill,
          }),
          ...Object.entries(PRESETS).map(([k, p]) => ({
            path: '',
            label: `Melts at ${p.Ts === p.Tl ? p.Tl : p.Ts + ' to ' + p.Tl} K and takes ${p.L / 1000} kJ/kg to do it. Values: ${p.src}.`,
            type: 'note',
            show: s => on(s) && val(s, 'preset') === k,
          })),
          F('melt.Ts', 'Fully solid below', 'number', {
            unit: 'K',
            def: DEFAULTS.Ts,
            help: 'Solidus. For a pure material, enter the melting point here and in the next field.',
          }),
          F('melt.Tl', 'Fully liquid above', 'number', { unit: 'K', def: DEFAULTS.Tl, help: 'Liquidus.' }),
          F('melt.L', 'Latent heat', 'number', { unit: 'J/kg', def: DEFAULTS.L, min: 0 }),
          F('melt.ks', 'Solid conductivity', 'number', { unit: 'W/m·K', def: DEFAULTS.ks, min: 0 }),
          F('melt.cs', 'Solid heat capacity', 'number', { unit: 'J/kg·K', def: DEFAULTS.cs, min: 0 }),
          F('melt.water', 'Water density curve', 'bool', {
            def: false,
            show: s => on(s) && val(s, 'preset') === 'ice',
            help: 'Fresh water is heaviest at 4 °C, so melt colder than that rises. Replaces the density choice under Materials.',
          }),
          F('melt.T0', 'Starting temperature', 'expr', {
            unit: 'K',
            opt: true,
            help: 'A number or a formula in x, y and z. Decides what starts solid. Empty keeps the temperature from Initialization.',
          }),
          F('melt.start', 'Exactly at the melting point', 'select', {
            def: DEFAULTS.start,
            options: [
              ['solid', 'Start solid'],
              ['liquid', 'Start liquid'],
            ],
            show: s => on(s) && +val(s, 'Ts') === +val(s, 'Tl'),
          }),
          F('', 'Pulling the solid', 'heading'),
          F('', 'For continuous casting: the solid moves at this speed through the fixed mesh. Leave at zero otherwise.', 'note'),
          F('melt.u', 'Speed in x', 'number', { unit: 'm/s', def: 0 }),
          F('melt.v', 'Speed in y', 'number', { unit: 'm/s', def: 0 }),
          F('melt.w', 'Speed in z', 'number', { unit: 'm/s', def: 0, show: (s, l, geo) => on(s) && !!geo && geo.dim === 3 }),
          F('', 'Fine tuning', 'heading'),
          F('melt.C', 'Drag in part-frozen cells', 'number', {
            unit: 'kg/m³·s',
            def: DEFAULTS.C,
            min: 0,
            help: 'Mushy-zone constant. Holds the solid still. Between 1e5 and 1e8 is usual; results with a melting range can depend on it, so try two values.',
          }),
          F('melt.zones', 'Only in these cell zones', 'text', { def: '', help: 'Names separated by commas. Empty means everywhere.' }),
          F(
            '',
            'Solid and liquid share one density, so shrinking and swelling are left out. Use a transient run, with first-order time steps.',
            'note',
          ),
        ],
      },
    ],
    results: [
      { id: 'liquid-fraction', label: 'Liquid fraction', unit: '', group: 'Melting', show: on },
      { id: 'solid-fraction', label: 'Solid fraction', unit: '', group: 'Melting', show: on },
      { id: 'solid-density', label: 'Solid mass per volume', unit: 'kg/m³', group: 'Melting', show: on },
      { id: 'stored-heat', label: 'Heat stored above the melting point', unit: 'J/m³', group: 'Melting', show: on },
    ],
    search: [
      {
        term: 'Freezing and melting',
        go: 'melt',
        alias: ['solidification', 'melting', 'solidification and melting model', 'enthalpy-porosity', 'phase change', 'thaw', 'defrost', 'freeze'],
      },
      { term: 'Phase change material', go: 'melt', alias: ['PCM', 'paraffin', 'wax', 'latent heat storage', 'thermal storage', 'octadecane'] },
      { term: 'Latent heat', go: 'melt', alias: ['heat of fusion', 'pure solvent melting heat', 'enthalpy of fusion', 'latent'] },
      {
        term: 'Solidus and liquidus',
        go: 'melt',
        alias: ['solidus temperature', 'liquidus temperature', 'melting point', 'freezing point', 'freezing range'],
      },
      { term: 'Mushy zone', go: 'melt', alias: ['mushy zone parameter', 'Amush', 'mush', 'Carman-Kozeny', 'permeability of the mush', 'Darcy drag'] },
      { term: 'Casting', go: 'melt', alias: ['continuous casting', 'pull velocity', 'strand', 'mould', 'mold', 'shell thickness', 'ingot'] },
      { term: 'Ice', go: 'melt', alias: ['icing of a pipe', 'frozen pipe', 'water freezing', 'density anomaly', 'ice melting'] },
      { term: 'Liquid fraction', go: 'contours', alias: ['melt fraction', 'solid fraction', 'melted share', 'volume fraction of solid'] },
      { term: 'Melting front', go: 'planes', alias: ['solid-liquid interface', 'phase front', 'freezing front', 'interface position'] },
      { term: 'Solid mass', go: 'reports', alias: ['mass of ice', 'frozen mass', 'shell mass', 'melted volume'] },
    ],
    limits: { add: [{ id: 'melt-density', text: 'Shrinking or swelling as a material freezes. Solid and liquid share one density.' }] },
    examples: [
      {
        id: 'gallium',
        title: 'Melting metal',
        text: 'A block of solid gallium warmed from the left. The melt starts to turn, and the front leans over as it eats faster at the top. Follows a well-known 1986 experiment.',
        template: 'cavity',
        params: { L: 0.0889, H: 0.0635, nx: 56, ny: 40, bias: 1 },
        setup(s) {
          s.melt = { on: true };
          MR.applyMeltPreset(s, 'gallium');
          s.melt.T0 = 301.45;
          s.general.time = 'transient';
          s.general.gravity = [0, -9.81, 0];
          Object.assign(s.bc['wall-left'], { thermal: 'temp', T: 311.15 });
          Object.assign(s.bc['wall-right'], { thermal: 'temp', T: 301.45 });
          s.methods.time = 'first';
          s.controls.u = 0.8;
          Object.assign(s.conv, { cont: 1e-3 });
          Object.assign(s.run, { dt: 4, steps: 285, inner: 5 });
          Object.assign(s.ref, { rho: 6093, U: 0.02, A: 0.0635, L: 0.0635 });
          s.monitors = [{ id: 'melted', name: 'Melted share', kind: 'volume', field: 'liquid-fraction', how: 'mean' }];
        },
        view: {
          field: 'temperature',
          map: 'thermal',
          iso: { field: 'liquid-fraction', value: 0.5 },
          vectors: { n: 420, field: 'velocity-magnitude' },
        },
      },
      {
        id: 'strand',
        title: 'Casting a strand',
        text: 'Molten aluminium alloy is pulled steadily through a cooled mould. The frozen shell thickens along the wall until the middle sets too.',
        template: 'channel',
        params: { L: 0.8, H: 0.05, nx: 100, ny: 24, bias: 1.5 },
        setup(s) {
          s.melt = { on: true };
          MR.applyMeltPreset(s, 'a356');
          Object.assign(s.melt, { u: 0.003, T0: 940 });
          s.general.time = 'steady';
          s.material.density = 'constant';
          Object.assign(s.bc.inlet, { U: 0.003, T: 940 });
          for (const w of ['wall-top', 'wall-bottom'])
            Object.assign(s.bc[w], { motion: 'moving', u: 0.003, thermal: 'convection', h: 'x < 0.05 ? 0 : 1500', Tinf: 300 });
          Object.assign(s.ref, { rho: 2401, U: 0.003, A: 0.05, L: 0.05 });
          s.run.iter = 200;
          s.monitors = [{ id: 'frozen', name: 'Frozen share', kind: 'volume', field: 'solid-fraction', how: 'mean' }];
        },
        view: { field: 'temperature', map: 'thermal', stretch: true, iso: { field: 'liquid-fraction', value: 0.5 } },
      },
    ],
  });
})(typeof globalThis !== 'undefined' ? globalThis : self);
