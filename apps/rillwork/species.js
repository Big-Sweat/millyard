/* Rillwork species add-on: mixtures of common gases, humidity, and simple steady burners.

   For every gas but the last in the mixture list (the carrier, which takes up the remainder):
     d(rho Y)/dt + div(rho u Y) = div((rho D + mut/Sct) grad Y) + w
   and one energy equation for the absolute enthalpy h = sum Y_k h_k(T), heat of formation included:
     d(rho h)/dt + div(rho u h) = div(k_eff grad T) - div(sum h_k J_k) + sources
   Because formation enthalpy travels with the gases, burning needs no separate heat source and the balance closes by itself.
   Density is the low-speed ideal gas law, rho = p_operating W / (Ru T): sound waves and Mach numbers above about 0.3 are out of scope.

   Published sources
     heat capacity and enthalpy  McBride, Gordon, Reno, NASA TM-4513 (1993), seven-term fits, 200 to 6000 K
     viscosity, conductivity     our own fits to kinetic-theory values from the GRI-Mech 3.0 Lennard-Jones parameters, 200 to 3200 K;
                                 mixed by Wilke (1950) and by Mathur, Tondon and Saxena (1967)
     diffusion                   Fuller, Schettler, Giddings (1966), mixture-averaged
     mixing-limited burning      Magnussen and Hjertager (1976): A = 4, B = 0.5
     one-step rates              Westbrook and Dryer (1981) for methane and propane; Marinov, Westbrook, Pitz (1996) for hydrogen
     mixture fraction            Bilger (1989)
     saturation pressure         Buck (1981, 1996 revision)
   Loaded by the page (names and settings only) and by the worker, so there is no DOM code here. */
(function (G) {
  'use strict';
  const MR = (G.MR = G.MR || {});
  MR.bcText = Object.assign(MR.bcText || {}, { basis: 1, wallgas: 1 }); // boundary settings that are choices, not formulas
  const RU = 8314.462,
    KAPPA = 0.4187,
    E_WALL = 9.793,
    CMU = 0.09,
    TMIN = 150,
    TMAX = 4500,
    T0 = 298.15;

  /* ---------- gas data ----------
     W kg/kmol, v Fuller diffusion volume, el atoms per molecule, hi and lo: NASA a1..a6 above and below 1000 K,
     mu and k: ln(property) = c0 + c1 x + c2 x^2 + c3 x^3 + c4 x^4 with x = ln T, in Pa s and W/m K */
  const gas = (name, W, v, el, hi, lo, mu, k) => ({ name, W, v, el, hi, lo, mu, k });
  const GAS = {
    N2: gas(
      'Nitrogen',
      28.0134,
      18.5,
      { N: 2 },
      [2.95257626, 0.00139690057, -4.92631691e-7, 7.86010367e-11, -4.60755321e-15, -923.948645],
      [3.53100528, -0.000123660987, -5.02999437e-7, 2.43530612e-9, -1.40881235e-12, -1046.97628],
      [-28.8008, 8.20337, -1.50483, 0.133321, -0.00443374],
      [10.3681, -8.90376, 1.85086, -0.151529, 0.00443007],
    ),
    O2: gas(
      'Oxygen',
      31.9988,
      16.3,
      { O: 2 },
      [3.66096083, 0.000656365523, -1.41149485e-7, 2.05797658e-11, -1.29913248e-15, -1215.97725],
      [3.78245636, -0.00299673415, 9.847302e-6, -9.68129508e-9, 3.24372836e-12, -1063.94356],
      [-30.3618, 9.06669, -1.66932, 0.147306, -0.00488125],
      [53.3041, -36.0898, 8.22521, -0.80778, 0.0294975],
    ),
    CO2: gas(
      'Carbon dioxide',
      44.0095,
      26.9,
      { C: 1, O: 2 },
      [4.63659493, 0.00274131991, -9.95828531e-7, 1.60373011e-10, -9.16103468e-15, -49024.9341],
      [2.35677352, 0.00898459677, -7.12356269e-6, 2.45919022e-9, -1.43699548e-13, -48371.9697],
      [-34.5595, 9.98385, -1.63356, 0.12707, -0.00370908],
      [44.9366, -33.8157, 8.10427, -0.817879, 0.0302438],
    ),
    H2O: gas(
      'Water vapour',
      18.0153,
      13.1,
      { H: 2, O: 1 },
      [2.67703787, 0.00297318329, -7.7376969e-7, 9.44336689e-11, -4.26900959e-15, -29885.8938],
      [4.19864056, -0.0020364341, 6.52040211e-6, -5.48797062e-9, 1.77197817e-12, -30293.7267],
      [16.02, -18.3169, 4.13224, -0.383981, 0.0130319],
      [-139.388, 79.3237, -17.7023, 1.77683, -0.0666219],
    ),
    CO: gas(
      'Carbon monoxide',
      28.0101,
      18.0,
      { C: 1, O: 1 },
      [3.04848583, 0.00135172818, -4.85794075e-7, 7.88536486e-11, -4.69807489e-15, -14266.1171],
      [3.57953347, -0.00061035368, 1.01681433e-6, 9.07005884e-10, -9.04424499e-13, -14344.086],
      [-28.9088, 8.24908, -1.51344, 0.134045, -0.00445658],
      [34.8776, -23.4781, 5.07002, -0.465001, 0.0157912],
    ),
    CH4: gas(
      'Methane',
      16.0425,
      25.14,
      { C: 1, H: 4 },
      [1.63552643, 0.0100842795, -3.36916254e-6, 5.34958667e-10, -3.15518833e-14, -10005.6455],
      [5.14987613, -0.0136709788, 4.91800599e-5, -4.84743026e-8, 1.66693956e-11, -10246.6476],
      [-35.7053, 11.4217, -2.10498, 0.18332, -0.00600416],
      [189.675, -114.976, 25.0799, -2.38201, 0.0839802],
    ),
    C3H8: gas(
      'Propane',
      44.0956,
      66.18,
      { C: 3, H: 8 },
      [6.66789363, 0.0206120214, -7.36553027e-6, 1.18440761e-9, -7.0695321e-14, -16274.8521],
      [4.2110262, 0.00171599803, 7.06183472e-5, -9.19594116e-8, 3.64421372e-11, -14381.2106],
      [-31.7936, 7.89913, -1.16266, 0.080935, -0.00204341],
      [122.979, -81.4947, 18.7822, -1.85836, 0.0677103],
    ),
    H2: gas(
      'Hydrogen',
      2.01588,
      6.12,
      { H: 2 },
      [2.93286579, 0.000826607967, -1.46402335e-7, 1.54100359e-11, -6.88804432e-16, -813.065597],
      [2.34433112, 0.00798052075, -1.9478151e-5, 2.01572094e-8, -7.37611761e-12, -917.935173],
      [-17.7628, 1.99851, -0.278008, 0.0253811, -0.000869101],
      [-99.0289, 56.1792, -12.2643, 1.1945, -0.0432186],
    ),
    He: gas(
      'Helium',
      4.002602,
      2.67,
      { He: 1 },
      [2.5, 0, 0, 0, 0, -745.375],
      [2.5, 0, 0, 0, 0, -745.375],
      [-14.7282, 0.788522, -0.0351937, 0.00386839, -0.000161113],
      [-5.82624, 0.8228, -0.0426722, 0.00459013, -0.000187113],
    ),
    Ar: gas(
      'Argon',
      39.948,
      16.2,
      { Ar: 1 },
      [2.5, 0, 0, 0, 0, -745.375],
      [2.5, 0, 0, 0, 0, -745.375],
      [-34.3725, 11.1124, -2.04817, 0.178647, -0.00585882],
      [-30.2008, 12.5677, -2.36579, 0.209309, -0.00696364],
    ),
  };
  // dry air as one gas: 78.09 % N2, 20.95 % O2, 0.96 % Ar by volume
  {
    const x = { N2: 0.7809, O2: 0.2095, Ar: 0.0096 },
      mix = k => GAS.N2[k].map((_, i) => Object.keys(x).reduce((s, g) => s + x[g] * GAS[g][k][i], 0));
    GAS.air = gas(
      'Air (dry)',
      Object.keys(x).reduce((s, g) => s + x[g] * GAS[g].W, 0),
      19.7,
      { N: 2 * x.N2, O: 2 * x.O2, Ar: x.Ar },
      mix('hi'),
      mix('lo'),
      [-29.4184, 8.5526, -1.57532, 0.139685, -0.00465037],
      [10.5322, -9.36669, 2.02857, -0.175674, 0.00553775],
    );
  }
  // per kg: heat capacity J/kg K and absolute enthalpy J/kg of one gas
  const cpOf = (g, T) => {
    const a = T > 1000 ? g.hi : g.lo;
    return (RU / g.W) * (a[0] + T * (a[1] + T * (a[2] + T * (a[3] + T * a[4]))));
  };
  const hOf = (g, T) => {
    const a = T > 1000 ? g.hi : g.lo;
    return (RU / g.W) * (a[5] + T * (a[0] + T * (a[1] / 2 + T * (a[2] / 3 + T * (a[3] / 4 + (T * a[4]) / 5)))));
  };
  // the same enthalpy from the ready-made table of a mixture (gas number k)
  const hFast = (c, k, T) => {
    const o = 12 * k + (T > 1000 ? 0 : 6);
    return c[o] + T * (c[o + 1] + T * (c[o + 2] + T * (c[o + 3] + T * (c[o + 4] + T * c[o + 5]))));
  };
  // property tables on a 10 K grid, read by linear interpolation
  const DT = 10,
    NT = Math.round((TMAX - TMIN) / DT) + 1;
  for (const id in GAS) {
    const g = GAS[id],
      ev = c =>
        Float64Array.from({ length: NT }, (_, i) => {
          const x = Math.log(TMIN + i * DT);
          return Math.exp(c[0] + x * (c[1] + x * (c[2] + x * (c[3] + x * c[4]))));
        });
    g.id = id;
    g.tmu = ev(g.mu);
    g.tk = ev(g.k);
    g.h0 = hOf(g, T0);
  }
  const look = (t, T) => {
    const x = (Math.min(TMAX - 1, Math.max(TMIN, T)) - TMIN) / DT,
      i = x | 0;
    return t[i] + (x - i) * (t[i + 1] - t[i]);
  };
  // saturation pressure of water over liquid, Pa (Buck); good from about -40 to 50 C, usable to 100 C
  const psat = T => {
    const c = Math.min(100, Math.max(-60, T - 273.15));
    return 611.21 * Math.exp(((18.678 - c / 234.5) * c) / (257.14 + c));
  };

  /* ---------- mixtures and reactions ---------- */
  const MIX = {
    'humid-air': { label: 'Humid air', list: ['H2O', 'air'] },
    'co2-air': { label: 'Carbon dioxide in air', list: ['CO2', 'air'] },
    'room-air': { label: 'Room air: carbon dioxide and moisture', list: ['CO2', 'H2O', 'air'] },
    'helium-air': { label: 'Helium in air', list: ['He', 'air'] },
    'gas-leak': { label: 'Methane in air, not burning', list: ['CH4', 'air'] },
    exhaust: { label: 'Exhaust gas', list: ['CO2', 'H2O', 'CO', 'O2', 'N2'] },
    methane: { label: 'Methane and air, can burn', list: ['CH4', 'O2', 'CO2', 'H2O', 'N2'] },
    propane: { label: 'Propane and air, can burn', list: ['C3H8', 'O2', 'CO2', 'H2O', 'N2'] },
    hydrogen: { label: 'Hydrogen and air, can burn', list: ['H2', 'O2', 'H2O', 'N2'] },
  };
  const IDS = Object.keys(GAS);
  function listOf(o) {
    if (o.mix !== 'custom') return (MIX[o.mix] || MIX['humid-air']).list.slice();
    const want = String(o.list || '')
        .split(/[\s,;]+/)
        .filter(Boolean),
      out = [];
    for (const w of want) {
      const id = IDS.find(k => k.toLowerCase() === w.toLowerCase());
      if (!id) throw Error('"' + w + '" is not in the gas list. Available gases: ' + IDS.join(', ') + '.');
      if (!out.includes(id)) out.push(id);
    }
    if (out.length < 2) throw Error('A mixture needs at least two gases, for example: CO2, air.');
    return out;
  }
  /* one-step reactions, per kmol of fuel. Rate: k = A exp(-Ta / T) [fuel]^a [O2]^b in mol, cm3, s */
  const BURN = {
    CH4: { o2: 2, out: { CO2: 1, H2O: 2 }, A: 8.3e5, Ta: 15098, a: -0.3, b: 1.3 },
    C3H8: { o2: 5, out: { CO2: 3, H2O: 4 }, A: 8.6e11, Ta: 15098, a: 0.1, b: 1.65 },
    H2: { o2: 0.5, out: { H2O: 1 }, A: 1.8e16, Ta: 17614, a: 1, b: 0.5 },
  };
  MR.gases = { data: GAS, mixtures: MIX, cp: (id, T) => cpOf(GAS[id], T), h: (id, T) => hOf(GAS[id], T), psat, listOf };
  MR.speciesDefaults = () => ({
    on: false,
    mix: 'humid-air',
    list: 'CO2, H2O, air',
    density: 'mixture',
    props: 'mixture',
    diff: 'mixture',
    D: 2.88e-5,
    Sct: 0.7,
    react: 'off',
    A: 4,
    B: 0.5,
    ignite: 'all',
    where: 'x > 0',
    Tign: 1800,
    capOn: false,
    Tcap: 2300,
    start: 'inlet',
    relaxY: 0.95,
    relaxT: 0.98,
    relaxRho: 0.7,
  });

  /* ---------- the add-on object that hangs on a solver ---------- */
  const WALL = 0,
    INLET = 1,
    POUT = 2,
    PIN = 4,
    FAR = 6;
  // values one and two time steps back
  const old = (S, key) => [S.old[key], (S.old2 && S.old2[key]) || S.old[key]];

  function install(S, o) {
    const list = listOf(o),
      key = list.join(),
      nc = S.m.nc,
      nb = S.nb,
      F = n => new Float64Array(n);
    if (!S.sp || S.sp.key !== key) {
      const sp = (S.sp = { key, ids: list, g: list.map(id => GAS[id]), N: list.length });
      sp.Y = list.map(id => (S['Y_' + id] = F(nc)));
      sp.Yb = list.map(id => (S['Y_' + id + 'b'] = F(nb)));
      sp.gam = list.map(() => F(nc));
      sp.gbY = list.map(() => F(nb));
      for (const k of ['W', 'cp', 'kt', 'rho', 'mu', 'keff', 'su', 'sk']) sp[k] = F(nc);
      sp.hb = F(nb);
      sp.ready = false;
      // enthalpy polynomials ready to evaluate: 6 numbers above 1000 K, then 6 below, for each gas
      sp.hc = new Float64Array(12 * sp.N);
      sp.g.forEach((g, k) =>
        [g.hi, g.lo].forEach((a, z) =>
          [a[5], a[0], a[1] / 2, a[2] / 3, a[3] / 4, a[4] / 5].forEach((v, j) => (sp.hc[12 * k + 6 * z + j] = (v * RU) / g.W)),
        ),
      );
      // Wilke constants and Fuller pair factors
      sp.q = list.map((_, i) => sp.g.map(gj => Math.pow(gj.W / sp.g[i].W, 0.25)));
      sp.r = list.map((_, i) => sp.g.map(gj => 1 / Math.sqrt(8 * (1 + sp.g[i].W / gj.W))));
      sp.d = list.map((_, i) => sp.g.map(gj => Math.sqrt(1 / sp.g[i].W + 1 / gj.W) / (Math.cbrt(sp.g[i].v) + Math.cbrt(gj.v)) ** 2));
      S.old2 = null;
    }
    const sp = S.sp;
    sp.o = o;
    // reactions: mass of each gas made (+) or used (-) per kg of fuel
    sp.rx = [];
    if (o.react !== 'off') {
      const fuels = list.filter(id => BURN[id]);
      if (!fuels.length || !list.includes('O2'))
        sp.stop = 'Burning needs a fuel and oxygen listed as separate gases. Choose the methane, propane or hydrogen mixture under Gases.';
      else {
        sp.stop = null;
        for (const id of fuels) {
          const R = BURN[id],
            miss = Object.keys(R.out).find(p => !list.includes(p));
          if (miss) {
            sp.stop = 'Burning ' + GAS[id].name.toLowerCase() + ' makes ' + GAS[miss].name.toLowerCase() + ', so add ' + miss + ' to the mixture.';
            continue;
          }
          const nu = new Float64Array(sp.N),
            W = GAS[id].W;
          nu[list.indexOf(id)] = -1;
          nu[list.indexOf('O2')] = (-R.o2 * GAS.O2.W) / W;
          for (const p in R.out) nu[list.indexOf(p)] = (R.out[p] * GAS[p].W) / W;
          // close the mass balance to rounding error, so no mass is made or lost
          const made = Object.keys(R.out),
            err = nu.reduce((a, b) => a + b, 0);
          nu[list.indexOf(made[made.length - 1])] -= err;
          let dH = 0;
          for (let k = 0; k < sp.N; k++) dH -= nu[k] * sp.g[k].h0;
          sp.rx.push({
            id,
            R,
            nu,
            s: -nu[list.indexOf('O2')],
            kF: list.indexOf(id),
            kO: list.indexOf('O2'),
            kP: made.map(p => list.indexOf(p)),
            dH,
            w: F(nc),
          });
        }
      }
    } else sp.stop = null;
    if (o.react !== 'off') S.s_.models.energy = true;
    S.comp = false;
    S.varRho = o.density !== 'constant';
    const g = S.s_.general.gravity;
    if (S.varRho && g.some(v => v)) S.grav = g;
    const P = Object.getPrototypeOf(S);
    S.energy = (t0, t1, t2) => step(S, [t0, t1, t2]);
    S.applyBC = function () {
      P.applyBC.call(S);
      edges(S);
    };
    S.wallVisc = function () {
      P.wallVisc.call(S);
      walls(S);
    };
    S.fluxes = () => fluxes(S, P);
    S.state = function () {
      const r = P.state.call(S);
      for (const id of sp.ids) r.f['Y_' + id] = Float64Array.from(S['Y_' + id]);
      return r;
    };
  }
  function uninstall(S) {
    if (!S.sp) return;
    for (const k of ['energy', 'applyBC', 'wallVisc', 'fluxes', 'state']) delete S[k];
    S.sp = null;
    S.varRho = false;
  }

  /* ---------- mixture properties ---------- */
  // mole fractions of cell c into X; returns the mean molecular weight
  function moles(sp, Y, c, X) {
    let s = 0;
    for (let k = 0; k < sp.N; k++) s += X[k] = Y[k][c] / sp.g[k].W;
    for (let k = 0; k < sp.N; k++) X[k] /= s;
    return 1 / s;
  }
  // mixture polynomial of cell c: fills A (0..5 above 1000 K, 6..11 below), per kg
  function poly(sp, Y, c, A) {
    A.fill(0);
    for (let k = 0; k < sp.N; k++) {
      const g = sp.g[k],
        y = (Y[k][c] * RU) / g.W;
      for (let j = 0; j < 6; j++) {
        A[j] += y * g.hi[j];
        A[6 + j] += y * g.lo[j];
      }
    }
  }
  const cpA = (A, T) => {
    const o = T > 1000 ? 0 : 6;
    return A[o] + T * (A[o + 1] + T * (A[o + 2] + T * (A[o + 3] + T * A[o + 4])));
  };
  const hA = (A, T) => {
    const o = T > 1000 ? 0 : 6;
    return A[o + 5] + T * (A[o] + T * (A[o + 1] / 2 + T * (A[o + 2] / 3 + T * (A[o + 3] / 4 + (T * A[o + 4]) / 5))));
  };
  const A_ = new Float64Array(12);

  // molecular weight, density, viscosity, conductivity, heat capacity and diffusivities of every cell
  function properties(S, al) {
    const sp = S.sp,
      o = sp.o,
      N = sp.N,
      M = S.s_.material,
      pop = S.s_.general.pop,
      nc = S.m.nc,
      X = new Float64Array(N),
      m = new Float64Array(N),
      sq = new Float64Array(N),
      mix = o.props !== 'constant',
      inv = S.inv,
      { T, mut } = S;
    for (let c = 0; c < nc; c++) {
      const W = moles(sp, sp.Y, c, X),
        t = Math.min(TMAX, Math.max(TMIN, T[c]));
      sp.W[c] = W;
      poly(sp, sp.Y, c, A_);
      const cp = (sp.cp[c] = cpA(A_, t)),
        rho = o.density === 'constant' ? M.rho : (pop * W) / (RU * t);
      sp.rho[c] = al < 1 ? sp.rho[c] + al * (rho - sp.rho[c]) : rho;
      let mu = M.mu,
        kt = M.kt;
      if (mix) {
        let a = 0,
          b = 0;
        for (let k = 0; k < N; k++) {
          m[k] = look(sp.g[k].tmu, t);
          sq[k] = Math.sqrt(m[k]);
          const lam = look(sp.g[k].tk, t);
          a += X[k] * lam;
          b += X[k] / lam;
        }
        kt = 0.5 * (a + 1 / b);
        mu = 0;
        for (let i = 0; i < N; i++) {
          if (X[i] < 1e-12) continue;
          let den = 0;
          for (let j = 0; j < N; j++) {
            const f = 1 + (sq[i] / sq[j]) * sp.q[i][j];
            den += X[j] * f * f * sp.r[i][j];
          }
          mu += (X[i] * m[i]) / den;
        }
      }
      if (inv) {
        mu = 1e-30;
        kt = 0;
      }
      sp.mu[c] = mu;
      sp.kt[c] = kt;
      sp.keff[c] = kt + (mut[c] * cp) / M.Prt;
      const r = sp.rho[c],
        turb = mut[c] / o.Sct;
      if (o.diff === 'constant') for (let k = 0; k < N; k++) sp.gam[k][c] = r * o.D + turb;
      else if (o.diff === 'lewis') for (let k = 0; k < N; k++) sp.gam[k][c] = kt / cp + turb;
      else {
        const f = (r * 1.0112e-2 * Math.pow(t, 1.75)) / pop; // Fuller, SI
        for (let i = 0; i < N; i++) {
          let num = 0,
            den = 0;
          for (let j = 0; j < N; j++)
            if (j !== i) {
              const x = X[j] + 1e-12;
              num += x;
              den += x / sp.d[i][j];
            }
          sp.gam[i][c] = (f * num) / den + turb;
        }
      }
    }
    S.rho.set(sp.rho);
    S.mu.set(sp.mu);
  }

  /* ---------- boundary values ---------- */
  // mass fractions a boundary supplies at face f, into out
  function supplied(S, q, f, Tb, out) {
    const sp = S.sp,
      E = S.ex[q],
      b = S.zb[q],
      e = S.env(f),
      n = sp.N - 1,
      mass = !b.basis || b.basis === 'mass';
    let s = 0;
    for (let k = 0; k < n; k++) {
      const id = sp.ids[k],
        x = E['Y_' + id];
      let v = x ? +x(e) : 0;
      if (b.basis === 'humidity' && id === 'H2O') v = ((E.RH ? E.RH(e) : 50) / 100) * (psat(Tb) / S.s_.general.pop);
      v = v > 0 ? v : 0;
      out[k] = v;
      s += v;
    }
    if (s > 1) {
      for (let k = 0; k < n; k++) out[k] /= s;
      s = 1;
    }
    out[n] = 1 - s;
    if (!mass) {
      let t = 0;
      for (let k = 0; k <= n; k++) t += out[k] *= sp.g[k].W;
      for (let k = 0; k <= n; k++) out[k] /= t;
    }
  }
  // composition, enthalpy and density on the boundary, after the flow boundaries are set
  function edges(S) {
    const sp = S.sp;
    if (!sp || !sp.ready) return;
    const m = S.m,
      g = S.g,
      { nInt, owner } = m,
      N = sp.N,
      y = new Float64Array(N),
      pop = S.s_.general.pop,
      cons = sp.o.density === 'constant';
    m.zones.forEach((z, q) => {
      const b = S.zb[q];
      for (let f = z.start; f < z.start + z.count; f++) {
        const i = f - nInt,
          c = owner[f],
          K = S.kind[i],
          flow = K === INLET || K === POUT || K === PIN || K === FAR,
          given = K === INLET || (flow && S.md[f] < 0) || (K === WALL && b.wallgas === 'given');
        if (given) {
          supplied(S, q, f, S.Tb[i], y);
          for (let k = 0; k < N; k++) sp.Yb[k][i] = y[k];
        } else for (let k = 0; k < N; k++) sp.Yb[k][i] = sp.Y[k][c];
        poly(sp, sp.Yb, i, A_);
        sp.hb[i] = hA(A_, Math.min(TMAX, Math.max(TMIN, S.Tb[i])));
        if (given && flow) {
          let s = 0;
          for (let k = 0; k < N; k++) s += y[k] / sp.g[k].W;
          S.rhob[i] = cons ? S.s_.material.rho : pop / s / (RU * S.Tb[i]);
          if (K === INLET) S.md[f] = S.rhob[i] * (S.ub[i] * g.Sx[f] + S.vb[i] * g.Sy[f] + S.wb[i] * g.Sz[f]);
        }
      }
    });
  }
  // conductances of the wall layer for heat and for gases held at the wall
  function walls(S) {
    const sp = S.sp;
    if (!sp || !sp.ready) return;
    const { nInt, nf, owner } = S.m,
      M = S.s_.material,
      law = (Pr, Prt, yp) =>
        Prt * (Math.log(E_WALL * yp) / KAPPA + 9.24 * (Math.pow(Pr / Prt, 0.75) - 1) * (1 + 0.28 * Math.exp((-0.007 * Pr) / Prt)));
    for (let f = nInt; f < nf; f++) {
      const i = f - nInt,
        c = owner[f];
      if (S.kind[i] !== WALL) continue;
      const b = S.zb[S.bz[i]],
        mu = S.mu[c],
        cp = sp.cp[c],
        yp = S.yp[i],
        turb = S.turb && b.slip !== 'slip' && yp > 11.225;
      let kw = sp.kt[c];
      if (turb) kw = Math.max(kw, (mu * yp * cp) / law((mu * cp) / Math.max(sp.kt[c], 1e-30), M.Prt, yp));
      S.gamb[i] = kw / M.cp; // the solver multiplies by the reference heat capacity again
      if (b.wallgas === 'given')
        for (let k = 0; k < sp.N - 1; k++) {
          const gm = sp.gam[k][c] - S.mut[c] / sp.o.Sct;
          sp.gbY[k][i] = (turb ? Math.max(gm, (mu * yp) / law(mu / Math.max(gm, 1e-30), sp.o.Sct, yp)) : gm) * S.gD[f];
        }
      else for (let k = 0; k < sp.N - 1; k++) sp.gbY[k][i] = 0;
    }
  }

  /* ---------- transport of one gas ---------- */
  // gradient held back so that no face value leaves the range of the neighbouring cells; reuses its work arrays
  function limited(S, name, phi, pb) {
    const G = S.grad(name, phi, pb),
      sp = S.sp,
      { nc, nInt, nf, owner, neigh } = S.m,
      { rPx, rPy, rPz, rNx, rNy, rNz } = S,
      mn = sp.mn || (sp.mn = new Float64Array(nc)),
      mx = sp.mx || (sp.mx = new Float64Array(nc)),
      L = sp.lim || (sp.lim = new Float64Array(nc));
    mn.set(phi);
    mx.set(phi);
    for (let f = 0; f < nInt; f++) {
      const P = owner[f],
        N = neigh[f],
        a = phi[P],
        b = phi[N];
      if (b < mn[P]) mn[P] = b;
      if (b > mx[P]) mx[P] = b;
      if (a < mn[N]) mn[N] = a;
      if (a > mx[N]) mx[N] = a;
    }
    const heat = name === 'sp_T';
    for (let f = nInt; f < nf; f++) {
      const P = owner[f],
        i = f - nInt,
        b = pb[i];
      if (heat && S.kind[i] === WALL && !(S.fix[i] & 1) && !S.q[i]) continue; // an insulated wall only repeats what the cell has: no news about the range
      if (b < mn[P]) mn[P] = b;
      if (b > mx[P]) mx[P] = b;
    }
    for (let c = 0; c < nc; c++) {
      const u = mx[c] - phi[c],
        v = phi[c] - mn[c];
      mn[c] = u < v ? u : v; // room on the tighter side
      L[c] = 1;
    }
    for (let f = 0; f < nInt; f++) {
      const P = owner[f],
        N = neigh[f],
        p = 3 * P,
        n = 3 * N;
      let d = G[p] * rPx[f] + G[p + 1] * rPy[f] + G[p + 2] * rPz[f];
      if (d < 0) d = -d;
      if (d * L[P] > mn[P]) L[P] = mn[P] / d;
      d = G[n] * rNx[f] + G[n + 1] * rNy[f] + G[n + 2] * rNz[f];
      if (d < 0) d = -d;
      if (d * L[N] > mn[N]) L[N] = mn[N] / d;
    }
    for (let f = nInt; f < nf; f++) {
      const P = owner[f],
        p = 3 * P;
      let d = G[p] * rPx[f] + G[p + 1] * rPy[f] + G[p + 2] * rPz[f];
      if (d < 0) d = -d;
      if (d * L[P] > mn[P]) L[P] = mn[P] / d;
    }
    for (let c = 0; c < nc; c++) {
      const l = L[c],
        q = 3 * c;
      if (l < 1) {
        G[q] *= l;
        G[q + 1] *= l;
        G[q + 2] *= l;
      }
    }
    return G;
  }
  // Slow recirculating flow makes these matrices nearly singular, where a small residual can hide a large smooth error.
  // So: incomplete-factor BiCGStab first, multigrid if diffusion rules or if that did not get there.
  function linear(S, x, b, tol) {
    const sp = S.sp,
      nc = S.m.nc,
      { ia, ja, a, diag: d } = S,
      left = () => {
        let s = 0;
        for (let i = 0; i < nc; i++) {
          let q = b[i] - d[i] * x[i];
          for (let k = ia[i]; k < ia[i + 1]; k++) q -= a[k] * x[ja[k]];
          s += q * q;
        }
        return Math.sqrt(s);
      },
      amg = () => {
        const L = sp.amg || (sp.amg = new MR.AMG(nc, ia, ja));
        L.setup(a, d, !L.ready || S.iter % 40 === 0);
        L.solve(x, b, tol, 15, false);
      };
    if (sp.slow || !S.ilu) return amg();
    const r0 = left();
    if (!(r0 > 0)) return;
    S.ilu.factor(a, d);
    S.ilu.solve(x, b, tol, 8);
    if (left() > 3 * tol * r0) amg();
  }
  // conservative time term: v = V (t1 rho1 (x - x1) + t2 rho2 (x - x2)), which matches continuity when density changes
  function timeTerm(S, key, coef, add) {
    const [t0, t1, t2] = coef;
    if (!t0) return;
    const [x1, x2] = old(S, key),
      V = S.g.V,
      r1 = S.old.rho,
      r2 = (S.old2 || S.old).rho;
    for (let c = 0; c < S.m.nc; c++) add(c, V[c] * t1 * r1[c], x1[c], V[c] * t2 * r2[c], x2[c]);
  }
  function solveGas(S, k, coef) {
    const sp = S.sp,
      { nc, nInt, nf, owner, neigh } = S.m,
      { a, diag: d, bb: b, md, gD, fw, dx, dy, dz, rPx, rPy, rPz, rNx, rNy, rNz } = S,
      { Sx, Sy, Sz, V } = S.g,
      phi = sp.Y[k],
      pb = sp.Yb[k],
      gam = sp.gam[k],
      gb = sp.gbY[k],
      { su, sk } = sp,
      ho = S.s_.methods.energy !== 'first',
      G = limited(S, 'Y_' + sp.ids[k], phi, pb);
    d.fill(0);
    b.fill(0);
    let dif = 0,
      con = 0;
    for (let f = 0; f < nInt; f++) {
      const P = owner[f],
        N = neigh[f],
        F = md[f],
        x = fw[f],
        y = 1 - x,
        ga = x * gam[P] + y * gam[N],
        D = ga * gD[f],
        aO = D + (F < 0 ? -F : 0),
        aN = D + (F > 0 ? F : 0),
        p = 3 * P,
        n = 3 * N;
      dif += D;
      con += F > 0 ? F : -F;
      a[S.pO[f]] = -aO;
      a[S.pN[f]] = -aN;
      d[P] += aO;
      d[N] += aN;
      let z =
        ga *
        ((x * G[p] + y * G[n]) * (Sx[f] - gD[f] * dx[f]) +
          (x * G[p + 1] + y * G[n + 1]) * (Sy[f] - gD[f] * dy[f]) +
          (x * G[p + 2] + y * G[n + 2]) * (Sz[f] - gD[f] * dz[f]));
      if (ho) z -= F * (F >= 0 ? G[p] * rPx[f] + G[p + 1] * rPy[f] + G[p + 2] * rPz[f] : G[n] * rNx[f] + G[n + 1] * rNy[f] + G[n + 2] * rNz[f]);
      b[P] += z;
      b[N] -= z;
    }
    if (S.iter % 20 === 0 && k === 0) sp.slow = dif > 10 * con;
    for (let f = nInt; f < nf; f++) {
      const i = f - nInt,
        c = owner[f],
        q = gb[i] + (md[f] < 0 ? -md[f] : 0);
      if (q) {
        d[c] += q;
        b[c] += q * pb[i];
      }
    }
    for (let c = 0; c < nc; c++) {
      b[c] += su[c] * V[c];
      d[c] += sk[c] * V[c];
    }
    timeTerm(S, 'Y_' + sp.ids[k], coef, (c, m1, x1, m2, x2) => {
      d[c] += m1 + m2;
      b[c] += m1 * x1 + m2 * x2;
    });
    let r = 0,
      s = 0;
    for (let i = 0; i < nc; i++) {
      let q = b[i] - d[i] * phi[i];
      for (let j = S.ia[i]; j < S.ia[i + 1]; j++) q -= a[j] * phi[S.ja[j]];
      r += q < 0 ? -q : q;
      s += d[i] * (phi[i] + 1e-4); // trace amounts should not hold up convergence
    }
    const al = coef[0] ? 1 : sp.o.relaxY;
    if (al < 1)
      for (let i = 0; i < nc; i++) {
        const D = d[i] * (1 + S.hold1(i, al, d[i])); // held against the flow through the cell, as in the main solver
        b[i] += (D - d[i]) * phi[i];
        d[i] = D;
      }
    linear(S, phi, b, 0.01);
    for (let i = 0; i < nc; i++) if (!(phi[i] > 0)) phi[i] = 0;
    return r / Math.max(s, 1e-30);
  }

  /* ---------- energy ----------
     The balance of absolute enthalpy minus sum h_k(T) times each gas balance: the same solution, but errors left in the gas equations
     (multiplied by formation enthalpies of 10 MJ/kg) can no longer push the temperature around while the solution is still settling.
     Solved for the change in temperature, so the fluxes on the right are exact whatever the matrix approximates. */
  function solveTemperature(S, coef) {
    const sp = S.sp,
      N = sp.N,
      N1 = N - 1,
      { g: gs, hc } = sp,
      { nc, nInt, nf, owner, neigh } = S.m,
      { a, diag: d, bb: R, md, gD, fw, dx, dy, dz, rPx, rPy, rPz, rNx, rNy, rNz, T, Tb, Su, Sp } = S,
      { Sx, Sy, Sz, V } = S.g,
      M = S.s_.material,
      { cp, keff } = sp,
      ho = S.s_.methods.energy !== 'first',
      GT = S.grad('T', T, Tb),
      GL = limited(S, 'sp_T', T, Tb),
      GY = [],
      hk = sp.hk || (sp.hk = gs.map(() => new Float64Array(nc)));
    for (let k = 0; k < N1; k++) GY.push(S.gr['Y_' + sp.ids[k]]);
    for (let k = 0; k < N; k++) for (let c = 0; c < nc; c++) hk[k][c] = hFast(hc, k, T[c]);
    d.fill(0);
    R.fill(0);
    for (let f = 0; f < nInt; f++) {
      const P = owner[f],
        Q = neigh[f],
        F = md[f],
        x = fw[f],
        y = 1 - x,
        p = 3 * P,
        n = 3 * Q,
        kf = x * keff[P] + y * keff[Q],
        tx = Sx[f] - gD[f] * dx[f],
        ty = Sy[f] - gD[f] * dy[f],
        tz = Sz[f] - gD[f] * dz[f],
        Tm = x * T[P] + y * T[Q],
        U = F >= 0 ? P : Q,
        u3 = 3 * U,
        X = ho ? (F >= 0 ? rPx[f] : rNx[f]) : 0,
        Yy = ho ? (F >= 0 ? rPy[f] : rNy[f]) : 0,
        Z = ho ? (F >= 0 ? rPz[f] : rNz[f]) : 0,
        Tu = T[U] + GL[u3] * X + GL[u3 + 1] * Yy + GL[u3 + 2] * Z,
        q = kf * (gD[f] * (T[Q] - T[P]) + (x * GT[p] + y * GT[n]) * tx + (x * GT[p + 1] + y * GT[n + 1]) * ty + (x * GT[p + 2] + y * GT[n + 2]) * tz);
      let RP = q,
        RQ = -q,
        rest = 1,
        Jl = 0;
      // each gas brings its own enthalpy, by convection (same face values as in its own equation) and by diffusion
      for (let k = 0; k < N; k++) {
        let v, J;
        if (k < N1) {
          const g = GY[k],
            Y = sp.Y[k],
            ga = x * sp.gam[k][P] + y * sp.gam[k][Q];
          v = Y[U] + g[u3] * X + g[u3 + 1] * Yy + g[u3 + 2] * Z;
          J = ga * (gD[f] * (Y[Q] - Y[P]) + (x * g[p] + y * g[n]) * tx + (x * g[p + 1] + y * g[n + 1]) * ty + (x * g[p + 2] + y * g[n + 2]) * tz);
          rest -= v;
          Jl -= J;
        } else {
          v = rest;
          J = Jl;
        }
        const Fv = F * v,
          hu = hFast(hc, k, Tu),
          hm = J ? hFast(hc, k, Tm) : 0,
          hP = hk[k][P],
          hQ = hk[k][Q];
        RP += (J ? J * (hm - hP) : 0) - Fv * (hu - hP);
        RQ -= (J ? J * (hm - hQ) : 0) - Fv * (hu - hQ);
      }
      R[P] += RP;
      R[Q] += RQ;
      const D = kf * gD[f],
        aO = D + (F < 0 ? -F * cp[Q] : 0),
        aN = D + (F > 0 ? F * cp[P] : 0);
      a[S.pO[f]] = -aO;
      a[S.pN[f]] = -aN;
      d[P] += aO;
      d[Q] += aN;
    }
    for (let f = nInt; f < nf; f++) {
      const i = f - nInt,
        c = owner[f];
      if (S.kind[i] === WALL) {
        if (S.fix[i] & 1) {
          const G = S.gamb[i] * M.cp * gD[f];
          R[c] += G * (Tb[i] - T[c] - S.along(GT, f, c)); // from the temperature straight behind the wall face, as the main solver does
          d[c] += G;
        } else R[c] += S.q[i] * S.Sm[f];
        if (S.zb[S.bz[i]].wallgas === 'given') {
          const hl = hFast(hc, N1, Tb[i]) - hk[N1][c];
          for (let k = 0; k < N1; k++) R[c] += sp.gbY[k][i] * (sp.Yb[k][i] - sp.Y[k][c]) * (hFast(hc, k, Tb[i]) - hk[k][c] - hl);
        }
      } else if (md[f] < 0) {
        let q = 0;
        for (let k = 0; k < N; k++) q += sp.Yb[k][i] * (hFast(hc, k, Tb[i]) - hk[k][c]);
        R[c] -= md[f] * q;
        d[c] -= md[f] * cp[c];
      }
    }
    // heat released by burning, at the local temperature
    for (const r of sp.rx)
      for (let c = 0; c < nc; c++)
        if (r.w[c]) {
          let q = 0;
          for (let k = 0; k < N; k++) q -= r.nu[k] * hk[k][c];
          R[c] += r.w[c] * q * V[c];
        }
    // sources from other parts of the program: per volume and divided by the reference heat capacity
    Su.fill(0);
    Sp.fill(0);
    S.hook('energy', Su, Sp);
    const zs = S.zsrc,
      zq = zs.some(z => z.q),
      g = S.g;
    for (let c = 0; c < nc; c++) {
      let q = M.cp * (Su[c] - Sp[c] * T[c]);
      if (zq) {
        const z = zs[S.m.cellZone[c]];
        if (z.q) q += z.q({ x: g.cx[c], y: g.cy[c], z: g.cz[c], t: S.time, T: T[c] });
      }
      R[c] += q * V[c];
      d[c] += M.cp * Sp[c] * V[c];
    }
    if (coef[0])
      // stored heat: what the gas of one and two steps ago gains in reaching today's temperature
      for (const [o, t] of [
        [S.old, coef[1]],
        [S.old2 && S.old2['Y_' + sp.ids[0]] ? S.old2 : S.old, coef[2]],
      ]) {
        if (!t) continue;
        const Yo = sp.ids.map(id => o['Y_' + id]);
        for (let c = 0; c < nc; c++) {
          const w = V[c] * t * o.rho[c];
          let q = 0;
          for (let k = 0; k < N; k++) q += Yo[k][c] * (hk[k][c] - hFast(hc, k, o.T[c]));
          R[c] -= w * q;
          d[c] += w * cp[c];
        }
      }
    let r = 0,
      s = 0;
    for (let c = 0; c < nc; c++) {
      r += R[c] < 0 ? -R[c] : R[c];
      s += d[c] * T[c];
    }
    const al = coef[0] ? 1 : sp.o.relaxT;
    if (al < 1) for (let c = 0; c < nc; c++) d[c] *= 1 + S.hold1(c, al, d[c] / cp[c]);
    const dT = sp.dT || (sp.dT = new Float64Array(nc)),
      cap = sp.o.capOn ? +sp.o.Tcap : TMAX - 1;
    dT.fill(0);
    linear(S, dT, R, 0.005);
    for (let c = 0; c < nc; c++) T[c] = Math.min(cap, Math.max(TMIN + 1, T[c] + dT[c]));
    return r / Math.max(s, 1e-30);
  }

  /* ---------- burning rate, kg of fuel per m3 and second ---------- */
  // published one-step rate for given density, mass fractions and temperature
  function arrhenius(R, Wf, rho, F, O, T) {
    if (!(O > 0) || !(F > 0)) return 0;
    const cf = (rho * F * 1e-3) / Wf, // mol per cm3
      co = (rho * O * 1e-3) / GAS.O2.W;
    return R.A * Math.exp(-R.Ta / T) * Math.pow(cf, R.a) * Math.pow(co, R.b) * 1e3 * Wf;
  }
  MR.gases.rate = (id, rho, F, O, T) => arrhenius(BURN[id], GAS[id].W, rho, F, O, T);
  function rates(S) {
    const sp = S.sp,
      o = sp.o,
      nc = S.m.nc,
      fam = S.fam,
      chem = o.react === 'both';
    for (const x of sp.rx) {
      const yf = sp.Y[x.kF],
        yo = sp.Y[x.kO],
        w = x.w,
        Wf = sp.g[x.kF].W;
      for (let c = 0; c < nc; c++) {
        const F = yf[c],
          O = yo[c],
          r = sp.rho[c];
        // burnt gas must be present before mixing alone may burn; with chemistry switched on, temperature decides that instead
        let P = Infinity;
        if (!chem) {
          P = 0;
          for (const k of x.kP) P += sp.Y[k][c];
        }
        const mixing = fam === 'sst' ? CMU * S.e[c] : S.e[c] / S.k[c]; // eps / k
        let q = o.A * r * mixing * Math.min(F, O / x.s, (o.B * P) / (1 + x.s));
        if (chem) {
          const k = arrhenius(x.R, Wf, r, Math.max(F, 1e-7), O, S.T[c]); // a trace floor keeps the negative methane exponent finite
          q = Math.min(q, F > 1e-7 ? k : (k * F) / 1e-7);
        }
        w[c] = Math.max(0, q);
      }
    }
  }

  /* ---------- one pass over gases, energy and properties ---------- */
  function step(S, coef) {
    const sp = S.sp,
      o = sp.o,
      nc = S.m.nc,
      N = sp.N,
      r = (sp.res = {});
    if (sp.rx.length) rates(S);
    // fuel first, then oxygen, then the rest. Sinks are implicit, and after each solve the burning rate is cut back to what was
    // really consumed, so products and heat always match the fuel that disappeared
    const order = [...new Set([...sp.rx.map(x => x.kF), ...sp.rx.map(x => x.kO), ...sp.ids.keys()])].filter(k => k < N - 1),
      { su, sk } = sp,
      was = sp.was || (sp.was = new Float64Array(nc));
    for (const k of order) {
      const Y = sp.Y[k];
      su.fill(0);
      sk.fill(0);
      let used = false;
      for (const x of sp.rx) {
        const nu = x.nu[k];
        if (nu > 0) for (let c = 0; c < nc; c++) su[c] += nu * x.w[c];
        else if (nu < 0) {
          used = true;
          for (let c = 0; c < nc; c++) if (x.w[c]) sk[c] -= (nu * x.w[c]) / Math.max(Y[c], 1e-12);
        }
      }
      if (used) was.set(Y);
      // a gas that is nowhere, comes from nowhere and is not being made needs no solve
      if (!used && !su.some(v => v) && !Y.some(v => v) && !sp.Yb[k].some(v => v)) {
        S.gr['Y_' + sp.ids[k]] = S.gr['Y_' + sp.ids[k]] || new Float64Array(3 * nc);
        r['Y_' + sp.ids[k]] = 0;
        continue;
      }
      r['Y_' + sp.ids[k]] = solveGas(S, k, coef);
      if (used)
        for (const x of sp.rx) if (x.nu[k] < 0) for (let c = 0; c < nc; c++) if (x.w[c]) x.w[c] *= Math.min(1.5, Y[c] / Math.max(was[c], 1e-12));
    }
    const Yl = sp.Y[N - 1];
    for (let c = 0; c < nc; c++) {
      let s = 0;
      for (let k = 0; k < N - 1; k++) s += sp.Y[k][c];
      if (s > 1) {
        for (let k = 0; k < N - 1; k++) sp.Y[k][c] /= s;
        s = 1;
      }
      Yl[c] = 1 - s;
    }
    let e = 0;
    if (S.s_.models.energy) e = solveTemperature(S, coef);
    properties(S, coef[0] ? 1 : o.relaxRho);
    S.applyBC();
    return e;
  }

  /* ---------- starting state ---------- */
  function startMix(S) {
    const sp = S.sp,
      o = sp.o,
      m = S.m,
      nc = m.nc,
      N = sp.N,
      y = new Float64Array(N);
    sp.ready = true;
    y[N - 1] = 1;
    if (o.start !== 'custom') {
      let best = -1,
        A = 0;
      m.zones.forEach((z, q) => {
        if (!/inlet|far/.test(S.zb[q].type) || S.zb[q].type === 'pressure-outlet') return;
        let s = 0;
        for (let f = z.start; f < z.start + z.count; f++) {
          const i = f - m.nInt; // volume flow, or area alone where the speed is not known yet
          s += Math.abs(S.ub[i] * S.g.Sx[f] + S.vb[i] * S.g.Sy[f] + S.wb[i] * S.g.Sz[f]) + 1e-6 * S.Sm[f];
        }
        if (s > A) {
          A = s;
          best = q;
        }
      });
      if (best >= 0) {
        const f = m.zones[best].start,
          E = S.ex[best];
        supplied(S, best, f, E.T ? E.T(S.env(f)) : 300, y);
      }
      for (let k = 0; k < N; k++) sp.Y[k].fill(y[k]);
    } else {
      const E = sp.ids.map(id => (o['Y0_' + id] === undefined || o['Y0_' + id] === '' ? null : MR.expr(o['Y0_' + id]))),
        g = S.g;
      for (let c = 0; c < nc; c++) {
        const e = { x: g.cx[c], y: g.cy[c], z: g.cz[c], t: 0 };
        let s = 0;
        for (let k = 0; k < N - 1; k++) s += sp.Y[k][c] = E[k] ? Math.max(0, E[k](e)) : 0;
        if (s > 1) for (let k = 0; k < N - 1; k++) sp.Y[k][c] /= s;
        sp.Y[N - 1][c] = Math.max(0, 1 - s);
      }
    }
  }
  // hot burnt gas in the chosen region, so a flame can catch
  function spark(S) {
    const sp = S.sp,
      o = sp.o,
      g = S.g;
    if (!sp.rx.length || o.ignite === 'off') return;
    const E = o.ignite === 'region' ? MR.expr(o.where) : null,
      x = sp.rx[0],
      made = x.kP.reduce((s, k) => s + x.nu[k], 0);
    for (let c = 0; c < S.m.nc; c++) {
      if (E && !E({ x: g.cx[c], y: g.cy[c], z: g.cz[c], t: 0 })) continue;
      S.T[c] = +o.Tign;
      for (let k = 0; k < sp.N; k++) sp.Y[k][c] *= 0.9;
      for (const k of x.kP) sp.Y[k][c] += (0.1 * x.nu[k]) / made;
    }
  }

  /* ---------- reports and result fields ---------- */
  // heat adds up to zero at steady state. With burning it is absolute enthalpy (chemical energy included, 25 C elements = 0);
  // without burning it is the ordinary heat content above 25 C, which is easier to read
  function fluxes(S, P) {
    const sp = S.sp,
      m = S.m,
      M = S.s_.material,
      N1 = sp.N - 1,
      en = S.s_.models.energy;
    return P.fluxes.call(S).map((row, q) => {
      const z = m.zones[q],
        gasFlow = new Float64Array(sp.N),
        zero = sp.g.map(g => (sp.rx.length ? 0 : g.h0));
      let H = 0;
      for (let f = z.start; f < z.start + z.count; f++) {
        const i = f - m.nInt,
          c = m.owner[f];
        if (S.kind[i] === WALL) {
          if (en) H += S.fix[i] & 1 ? S.conduct(i, c) : S.q[i] * S.Sm[f];
          if (S.zb[q].wallgas === 'given')
            for (let k = 0; k < N1; k++) {
              const j = sp.gbY[k][i] * (sp.Yb[k][i] - sp.Y[k][c]);
              gasFlow[k] += j;
              gasFlow[N1] -= j;
              H += j * (hOf(sp.g[k], S.Tb[i]) - zero[k] - hOf(sp.g[N1], S.Tb[i]) + zero[N1]);
            }
        } else {
          H -= S.md[f] * sp.hb[i];
          for (let k = 0; k <= N1; k++) {
            gasFlow[k] -= S.md[f] * sp.Yb[k][i];
            H += S.md[f] * sp.Yb[k][i] * zero[k];
          }
        }
      }
      row.heat = H;
      row.species = Object.fromEntries(sp.ids.map((id, k) => [id, gasFlow[k]]));
      return row;
    });
  }
  // Bilger's coupling function per kg: 2 C + H/2 - O, in kmol of atoms
  const bilger = (sp, y) => {
    let b = 0;
    for (let k = 0; k < sp.N; k++) {
      const e = sp.g[k].el;
      b += (y(k) / sp.g[k].W) * (2 * (e.C || 0) + 0.5 * (e.H || 0) - (e.O || 0));
    }
    return b;
  };
  function streams(S) {
    const sp = S.sp,
      y = new Float64Array(sp.N);
    let lo = Infinity,
      hi = -Infinity;
    S.m.zones.forEach((z, q) => {
      if (![INLET, PIN].includes(S.kind[z.start - S.m.nInt])) return;
      supplied(S, q, z.start, S.Tb[z.start - S.m.nInt], y);
      const b = bilger(sp, k => y[k]);
      lo = Math.min(lo, b);
      hi = Math.max(hi, b);
    });
    return [lo, hi];
  }
  function field(S, name, set) {
    const sp = S.sp;
    if (!sp) return;
    let r = /^(mass|mole)-fraction-(\w+)$/.exec(name);
    if (r) {
      const k = sp.ids.findIndex(id => id.toLowerCase() === r[2].toLowerCase());
      if (k < 0) return;
      if (r[1] === 'mass')
        return set(
          c => sp.Y[k][c],
          i => sp.Yb[k][i],
        );
      const x = (Y, c) => {
        let s = 0;
        for (let j = 0; j < sp.N; j++) s += Y[j][c] / sp.g[j].W;
        return Y[k][c] / sp.g[k].W / s;
      };
      return set(
        c => x(sp.Y, c),
        i => x(sp.Yb, i),
      );
    }
    switch (name) {
      case 'mixture-fraction': {
        const [lo, hi] = streams(S),
          d = hi - lo || 1;
        return set(
          c => (bilger(sp, k => sp.Y[k][c]) - lo) / d,
          i => (bilger(sp, k => sp.Yb[k][i]) - lo) / d,
        );
      }
      case 'heat-release-rate':
        return set(c => sp.rx.reduce((s, x) => s + x.w[c] * x.dH, 0));
      case 'molecular-weight':
        return set(c => sp.W[c]);
      case 'specific-heat':
        return set(c => sp.cp[c]);
      case 'enthalpy':
        return set(
          c => sp.g.reduce((s, g, k) => s + sp.Y[k][c] * hOf(g, S.T[c]), 0),
          i => sp.hb[i],
        );
      case 'relative-humidity': {
        const w = sp.ids.indexOf('H2O'),
          pop = S.s_.general.pop;
        if (w < 0) return;
        const rh = (Y, c, T) => {
          let s = 0;
          for (let j = 0; j < sp.N; j++) s += Y[j][c] / sp.g[j].W;
          return (100 * pop * (Y[w][c] / sp.g[w].W / s)) / psat(T);
        };
        return set(
          c => rh(sp.Y, c, S.T[c]),
          i => rh(sp.Yb, i, S.Tb[i]),
        );
      }
    }
  }

  /* ---------- hooks into the solver ---------- */
  (MR.ext = MR.ext || []).push({
    id: 'species',
    set(S) {
      const o = S.s_.species;
      if (o && o.on) install(S, { ...MR.speciesDefaults(), ...o });
      else uninstall(S);
    },
    props(S, al, force) {
      const sp = S.sp;
      if (!sp) return;
      if (!sp.ready) {
        startMix(S);
        force = true;
      }
      if (force) properties(S, 1);
      else {
        S.rho.set(sp.rho);
        S.mu.set(sp.mu);
      }
    },
    reset(S) {
      if (S.sp) S.sp.ready = false;
    },
    init(S) {
      const sp = S.sp;
      if (!sp) return;
      startMix(S);
      spark(S);
      S.props(1, true);
      S.applyBC();
      S.flux(true);
      // still air outside an open boundary must feel no net buoyancy
      const q = S.zb.findIndex(b => b.type === 'pressure-outlet');
      if (q >= 0 && S.varRho) {
        const f = S.m.zones[q].start,
          T = S.ex[q].T ? S.ex[q].T(S.env(f)) : 300,
          y = new Float64Array(sp.N);
        supplied(S, q, f, T, y);
        S.rhoOp = S.s_.general.pop / y.reduce((s, v, k) => s + v / sp.g[k].W, 0) / (RU * T);
      }
    },
    before(S) {
      const sp = S.sp;
      if (!sp) return;
      if (sp.stop) throw Error(sp.stop);
      if (S.kind.some(k => k === FAR))
        throw Error('A far-field boundary is for high-speed flow of a single gas. Use a velocity or pressure inlet with a gas mixture.');
      if (sp.rx.length && !['ke', 'rng', 'sst'].includes(S.fam))
        throw Error('Burning here is for turbulent flames. Choose k-epsilon, RNG or SST under Models, or switch the reaction off.');
    },
    after(S, res, coef) {
      if (!S.sp) return;
      if (!S.s_.models.energy) step(S, coef);
      Object.assign(res, S.sp.res);
    },
    step(S) {
      if (!S.sp) return;
      for (const id of S.sp.ids) S.old['Y_' + id] = Float64Array.from(S['Y_' + id]);
    },
    converged(S, res) {
      return !S.sp || S.sp.ids.every(id => !(res['Y_' + id] > (S.s_.conv.s || 1e-5)));
    },
    field,
  });
  /* ---------- mesh shapes for these cases ---------- */
  const par = (k, label, val, unit, extra) => ({ k, label, val, unit, ...extra });
  const SHAPES = [
    {
      id: 'burner',
      name: 'Gas burner (axisymmetric)',
      params: [
        par('rf', 'Fuel hole radius', 0.0025, 'm'),
        par('rp', 'Burner plate radius', 0.012, 'm'),
        par('R', 'Chamber radius', 0.05, 'm'),
        par('L', 'Chamber length', 0.8, 'm'),
        par('nx', 'Cells along', 100),
        par('nf', 'Cells across the fuel hole', 6),
        par('np', 'Cells across the plate', 12),
        par('na', 'Cells across the air gap', 26),
        par('bias', 'Refinement near the burner', 8, '×'),
      ],
      build(p) {
        const { spacing, tensor } = MR,
          ys = [...spacing(0, p.rf, p.nf), ...spacing(p.rf, p.rp, p.np, 1.6, 'both').slice(1), ...spacing(p.rp, p.R, p.na, 4, 'start').slice(1)];
        return tensor(spacing(0, p.L, p.nx, p.bias, 'start'), ys, {
          axi: true,
          tag: (x, y, d) =>
            d === 'v'
              ? x > p.L / 2
                ? 'outlet'
                : y < p.rf
                  ? 'inlet-fuel'
                  : y < p.rp
                    ? 'burner-plate'
                    : 'inlet-air'
              : y < p.rf / 99
                ? 'axis'
                : 'chamber-wall',
        });
      },
    },
    {
      id: 'room-air',
      name: 'Ventilated room (2D section)',
      params: [
        par('L', 'Room length', 5, 'm'),
        par('H', 'Room height', 2.6, 'm'),
        par('hs', 'Supply slot height', 0.15, 'm'),
        par('hx', 'Extract slot height', 0.3, 'm'),
        par('xs', 'Source starts at', 2, 'm'),
        par('ws', 'Source width', 0.6, 'm'),
        par('d', 'Cell size', 0.05, 'm'),
      ],
      build(p) {
        const { spacing, tensor } = MR,
          seg = (a, b, bias, side) => spacing(a, b, Math.max(2, Math.round((b - a) / p.d)), bias, side),
          xs = [...seg(0, p.xs, 3, 'start'), ...seg(p.xs, p.xs + p.ws).slice(1), ...seg(p.xs + p.ws, p.L, 3, 'end').slice(1)],
          ys = [
            ...spacing(0, p.hx, Math.max(6, Math.round((1.6 * p.hx) / p.d)), 2, 'start'),
            ...seg(p.hx, p.H - p.hs).slice(1),
            ...spacing(p.H - p.hs, p.H, Math.max(6, Math.round((2 * p.hs) / p.d)), 2, 'end').slice(1),
          ];
        return tensor(xs, ys, {
          tag: (x, y, d) =>
            d === 'v'
              ? x < p.L / 2
                ? y > p.H - p.hs
                  ? 'inlet-supply'
                  : 'wall-left'
                : y < p.hx
                  ? 'outlet-extract'
                  : 'wall-right'
              : y > p.H / 2
                ? 'ceiling'
                : x > p.xs && x < p.xs + p.ws
                  ? 'inlet-source'
                  : 'floor',
        });
      },
    },
  ];
  if (MR.templates) for (const t of SHAPES) if (!MR.templates.some(x => x.id === t.id)) MR.templates.push(t);

  /* ---------- settings, search words, result fields and examples shown on screen ---------- */
  const opt = r => ({ ...MR.speciesDefaults(), ...((r && r.species) || {}) }),
    on = r => !!(r && r.species && r.species.on),
    gases = r => {
      try {
        return on(r) ? listOf(opt(r)) : [];
      } catch (e) {
        return [];
      }
    },
    given = id => r => {
      const l = gases(r);
      return l.includes(id) && l[l.length - 1] !== id;
    },
    canBurn = r => gases(r).includes('O2') && gases(r).some(id => BURN[id]),
    burning = r => canBurn(r) && opt(r).react !== 'off',
    low = id => id.toLowerCase();
  const composition = (title, when = () => true) => [
    { type: 'heading', label: title, show: (r, l) => on(r) && when(l) },
    {
      path: 'basis',
      label: 'Composition given as',
      type: 'select',
      def: 'mass',
      options: [
        ['mass', 'Mass fractions'],
        ['mole', 'Mole (volume) fractions'],
        ['humidity', 'Mole fractions, water from relative humidity'],
      ],
      show: (r, l) => on(r) && when(l),
    },
    {
      path: 'RH',
      label: 'Relative humidity',
      type: 'expr',
      unit: '%',
      def: 50,
      show: (r, l) => given('H2O')(r) && l.basis === 'humidity' && when(l),
    },
    ...IDS.map(id => ({
      path: 'Y_' + id,
      label: GAS[id].name,
      type: 'expr',
      def: 0,
      show: (r, l) => given(id)(r) && when(l) && !(id === 'H2O' && l.basis === 'humidity'),
    })),
    { type: 'note', label: 'The last gas in the mixture list fills whatever is left.', show: (r, l) => on(r) && when(l) },
  ];
  const atInlet = composition('Gas mixture'),
    atOutlet = composition('Gas mixture if flow comes back in'),
    zone = (s, name, type, props) =>
      (s.bc[name] = Object.assign(
        MR.defaultBC ? MR.defaultBC(type, name) : { type },
        s.bc[name] && s.bc[name].type === type ? s.bc[name] : {},
        props,
      ));
  (MR.schemaExt = MR.schemaExt || []).push({
    id: 'species',
    panels: [
      {
        id: 'species',
        group: 'setup',
        title: 'Gases and burning',
        alias: ['species', 'species transport', 'mixture', 'combustion', 'reacting flow', 'humidity', 'multi-species'],
        note: 'Mix common gases, follow moisture or carbon dioxide through a room, and burn methane, propane or hydrogen in air. For speeds below about Mach 0.3.',
        fields: [
          {
            path: 'species.on',
            label: 'Solve for a gas mixture',
            type: 'bool',
            def: false,
            help: 'Replaces the single material with a mixture whose density, viscosity, conductivity and heat capacity follow temperature and composition.',
          },
          {
            path: 'species.mix',
            label: 'Gases',
            type: 'select',
            def: 'humid-air',
            options: [...Object.keys(MIX).map(k => [k, MIX[k].label]), ['custom', 'My own list']],
            show: on,
          },
          {
            path: 'species.list',
            label: 'Gas list, carrier last',
            type: 'text',
            def: 'CO2, H2O, air',
            help: 'Available: ' + IDS.join(', ') + '. The last one fills whatever the others leave.',
            show: r => on(r) && opt(r).mix === 'custom',
          },
          { type: 'heading', label: 'Burning', show: canBurn },
          {
            path: 'species.react',
            label: 'Reaction',
            type: 'select',
            def: 'off',
            options: [
              ['off', 'Off'],
              ['mixing', 'Limited by mixing (eddy dissipation)'],
              ['both', 'Slower of chemistry and mixing (finite rate and eddy dissipation)'],
            ],
            help: 'One-step, complete burning to carbon dioxide and water. Real flames above about 1900 K are cooler than this, because hot products partly break apart again.',
            show: canBurn,
          },
          { path: 'species.A', label: 'Mixing constant A', type: 'number', def: 4, min: 0, show: burning },
          {
            path: 'species.B',
            label: 'Mixing constant B (products)',
            type: 'number',
            def: 0.5,
            min: 0,
            show: r => burning(r) && opt(r).react === 'mixing',
          },
          {
            path: 'species.ignite',
            label: 'Lighting the flame at the start',
            type: 'select',
            def: 'all',
            options: [
              ['all', 'Hot burnt gas everywhere'],
              ['region', 'Hot burnt gas in a region'],
              ['off', 'Cold start, no flame'],
            ],
            help: 'Applied when you press Initialize.',
            show: burning,
          },
          {
            path: 'species.where',
            label: 'Region',
            type: 'expr',
            def: 'x > 0',
            help: 'For example: x < 0.1 && y < 0.02',
            show: r => burning(r) && opt(r).ignite === 'region',
          },
          {
            path: 'species.Tign',
            label: 'Lighting temperature',
            type: 'number',
            unit: 'K',
            def: 1800,
            min: 300,
            show: r => burning(r) && opt(r).ignite !== 'off',
          },
          {
            path: 'species.capOn',
            label: 'Limit the highest temperature',
            type: 'bool',
            def: false,
            help: 'A crude stand-in for dissociation. It removes heat, so the energy balance will no longer close.',
            show: burning,
          },
          { path: 'species.Tcap', label: 'Highest temperature', type: 'number', unit: 'K', def: 2300, show: r => burning(r) && opt(r).capOn },
          { type: 'heading', label: 'Properties and diffusion', show: on },
          {
            path: 'species.density',
            label: 'Density',
            type: 'select',
            def: 'mixture',
            options: [
              ['mixture', 'From temperature and mixture'],
              ['constant', 'Constant (from Materials)'],
            ],
            show: on,
          },
          {
            path: 'species.props',
            label: 'Viscosity and conductivity',
            type: 'select',
            def: 'mixture',
            options: [
              ['mixture', 'From temperature and mixture'],
              ['constant', 'Constant (from Materials)'],
            ],
            show: on,
          },
          {
            path: 'species.diff',
            label: 'Diffusion',
            type: 'select',
            def: 'mixture',
            options: [
              ['mixture', 'Each gas through the mixture (Fuller)'],
              ['lewis', 'Same as heat (Lewis number 1)'],
              ['constant', 'One constant value'],
            ],
            show: on,
          },
          {
            path: 'species.D',
            label: 'Diffusion coefficient',
            type: 'number',
            unit: 'm²/s',
            def: 2.88e-5,
            show: r => on(r) && opt(r).diff === 'constant',
          },
          { path: 'species.Sct', label: 'Turbulent Schmidt number', type: 'number', def: 0.7, min: 0.1, show: on },
          { type: 'heading', label: 'Filling the domain at the start', show: on },
          {
            path: 'species.start',
            label: 'Start with',
            type: 'select',
            def: 'inlet',
            options: [
              ['inlet', 'The largest inlet’s mixture'],
              ['custom', 'My own mass fractions'],
            ],
            show: on,
          },
          ...IDS.map(id => ({
            path: 'species.Y0_' + id,
            label: GAS[id].name + ', mass fraction',
            type: 'expr',
            def: 0,
            show: r => given(id)(r) && opt(r).start === 'custom',
          })),
          { type: 'heading', label: 'Settling', show: on },
          { path: 'species.relaxY', label: 'Under-relaxation, gases', type: 'number', def: 0.95, min: 0.1, max: 1, step: 0.05, show: on },
          { path: 'species.relaxT', label: 'Under-relaxation, temperature', type: 'number', def: 0.98, min: 0.1, max: 1, step: 0.05, show: on },
          { path: 'species.relaxRho', label: 'Under-relaxation, density', type: 'number', def: 0.7, min: 0.05, max: 1, step: 0.05, show: on },
        ],
      },
    ],
    bc: {
      'velocity-inlet': atInlet,
      'mass-flow-inlet': atInlet,
      'pressure-inlet': atInlet,
      'pressure-outlet': atOutlet,
      wall: [
        {
          path: 'wallgas',
          label: 'Gas at the wall',
          type: 'select',
          def: 'none',
          options: [
            ['none', 'Nothing passes through'],
            ['given', 'Held at a given mixture (wet or porous surface)'],
          ],
          show: on,
        },
        ...composition('Mixture held at the wall', l => l.wallgas === 'given'),
      ],
    },
    results: [
      ...IDS.map(id => ({
        id: 'mass-fraction-' + low(id),
        label: GAS[id].name + ', mass fraction',
        unit: '',
        group: 'Gas mixture',
        show: r => gases(r).includes(id),
      })),
      ...IDS.map(id => ({
        id: 'mole-fraction-' + low(id),
        label: GAS[id].name + ', mole fraction',
        unit: '',
        group: 'Gas mixture',
        show: r => gases(r).includes(id),
      })),
      { id: 'relative-humidity', label: 'Relative humidity', unit: '%', group: 'Gas mixture', show: r => gases(r).includes('H2O') },
      { id: 'mixture-fraction', label: 'Mixture fraction', unit: '', group: 'Gas mixture', show: canBurn },
      { id: 'heat-release-rate', label: 'Heat released by burning', unit: 'W/m³', group: 'Gas mixture', show: burning },
      { id: 'molecular-weight', label: 'Molecular weight', unit: 'kg/kmol', group: 'Gas mixture', show: on },
      { id: 'specific-heat', label: 'Heat capacity', unit: 'J/kg K', group: 'Gas mixture', show: on },
      { id: 'enthalpy', label: 'Absolute enthalpy', unit: 'J/kg', group: 'Gas mixture', show: on },
    ],
    search: [
      {
        term: 'Species transport',
        go: 'species',
        alias: [
          'species model',
          'species',
          'multi-component',
          'mass transfer',
          'gas mixing',
          'concentration',
          'contaminant',
          'ventilation effectiveness',
          'purge',
        ],
      },
      {
        term: 'Mass fraction and mole fraction',
        go: 'species',
        alias: ['mole fraction', 'mass fraction', 'volume fraction of gas', 'ppm', 'composition', 'inlet composition'],
      },
      {
        term: 'Humidity',
        go: 'species',
        alias: [
          'relative humidity',
          'moisture',
          'water vapour',
          'water vapor',
          'humid air',
          'dew point',
          'psychrometric',
          'evaporation from a wet wall',
        ],
      },
      {
        term: 'Eddy dissipation',
        go: 'species',
        alias: ['EDM', 'eddy-dissipation model', 'Magnussen', 'mixing-limited combustion', 'diffusion flame', 'non-premixed', 'nonpremixed'],
      },
      {
        term: 'Finite-rate chemistry',
        go: 'species',
        alias: [
          'finite rate',
          'Arrhenius',
          'reaction rate',
          'one-step reaction',
          'global reaction',
          'Westbrook Dryer',
          'volumetric reactions',
          'premixed',
          'activation energy',
        ],
      },
      {
        term: 'Combustion',
        go: 'species',
        alias: [
          'burning',
          'flame',
          'burner',
          'furnace',
          'reacting flow',
          'methane',
          'propane',
          'hydrogen',
          'natural gas',
          'fuel',
          'heat of reaction',
          'adiabatic flame temperature',
          'heat release',
        ],
      },
      { term: 'Ignition', go: 'species', alias: ['spark', 'patch', 'hot patch', 'patch temperature', 'light the flame', 'flame will not light'] },
      {
        term: 'Mixture material',
        go: 'species',
        alias: [
          'mixture template',
          'NASA polynomials',
          'thermally perfect',
          'temperature-dependent cp',
          'cp polynomial',
          'kinetic theory',
          'ideal gas mixing law',
          'incompressible ideal gas',
        ],
      },
      {
        term: 'Schmidt and Lewis numbers',
        go: 'species',
        alias: [
          'turbulent Schmidt number',
          'Sct',
          'Lewis number',
          'diffusion coefficient',
          'binary diffusion',
          'mass diffusivity',
          'full multicomponent diffusion',
        ],
      },
      { term: 'Mixture fraction', go: 'species', alias: ['Bilger', 'equivalence ratio', 'stoichiometric', 'fuel-air ratio', 'lambda'] },
      { term: 'User-defined scalar', go: 'species', alias: ['UDS', 'passive scalar', 'extra transport equation'] },
    ],
    templates: MR.templates ? [] : SHAPES.map(({ id, name, params }) => ({ id, name, params })),
    limits: {
      remove: ['reactions'],
      add: [
        {
          id: 'flames',
          text: 'Detailed flame chemistry. Burning is one step and complete, so peak flame temperatures read 100 to 150 K high, and soot, carbon monoxide from flames and NOx are not predicted.',
        },
      ],
    },
    examples: [
      {
        id: 'room-air',
        title: 'Room ventilation with carbon dioxide and moisture',
        text: 'Cool, dry supply air enters high on the left and leaves low on the right, while people-warm, moist, carbon-dioxide-rich air rises from the floor. Shows where stale air collects.',
        template: 'room-air',
        params: { hs: 0.08 },
        setup(s) {
          s.models.visc = 'ke';
          s.models.energy = true;
          s.general.gravity = [0, -9.81, 0];
          s.species = { on: true, mix: 'room-air' };
          zone(s, 'inlet-supply', 'velocity-inlet', { U: 1, T: 293, TI: 10, mr: 20, basis: 'humidity', RH: 40, Y_CO2: 0.00042 });
          zone(s, 'inlet-source', 'velocity-inlet', { U: 0.03, T: 301, TI: 10, mr: 10, basis: 'humidity', RH: 80, Y_CO2: 0.02 });
          zone(s, 'outlet-extract', 'pressure-outlet', { T: 295, basis: 'humidity', RH: 45, Y_CO2: 0.0006 });
          s.ref = { ...s.ref, U: 1, L: 2.6 };
        },
        run: { iter: 1500 }, // carbon dioxide fills the room slowly: 16% of it is still unaccounted for after 500 iterations, under 1% after 1400
        view: { field: 'mole-fraction-co2' },
      },
      {
        id: 'methane-burner',
        title: 'Methane burner',
        text: 'A 14 kW methane jet burns in a cooled chamber behind a flat burner plate. Shows flame shape, heat to the walls and what leaves the exit.',
        template: 'burner',
        params: {},
        setup(s) {
          s.models.visc = 'ke';
          s.models.energy = true;
          s.species = { on: true, mix: 'methane', react: 'mixing' };
          zone(s, 'inlet-fuel', 'velocity-inlet', { U: 20, T: 298, TI: 10, mr: 50, Y_CH4: 1 });
          zone(s, 'inlet-air', 'velocity-inlet', { U: 1.6, T: 298, TI: 10, mr: 10, Y_O2: 0.2315 });
          zone(s, 'outlet', 'pressure-outlet', { T: 1000, Y_O2: 0.2315 });
          zone(s, 'chamber-wall', 'wall', { thermal: 'temp', T: 500 });
          s.ref = { ...s.ref, U: 20, L: 0.005 };
        },
        run: { iter: 700 },
        view: { field: 'temperature' },
      },
    ],
  });
})(typeof globalThis !== 'undefined' ? globalThis : self);
