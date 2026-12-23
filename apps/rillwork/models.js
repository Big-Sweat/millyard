/* Rillwork models: material library, property models, extra turbulence models and the everyday helper formulas.
   Loaded by the worker (after solver.js) and by the page. No DOM code here.
   Everything comes from published equations; the source is named beside each one. */
(function (G) {
  'use strict';
  const MR = (G.MR = G.MR || {});
  const KAPPA = 0.4187,
    E_WALL = 9.793,
    CMU = 0.09;
  const num = (v, d) => (v === undefined || v === null || v === '' || !isFinite(+v) ? d : +v);

  /* ================================================================== 1. material library
   Values near 300 K and 1 atm unless the name says otherwise. SI units: rho kg/m3, mu Pa s, cp J/kgK, kt W/mK, M kg/kmol, beta 1/K.
   A property that no source gave us is left out, never guessed. Gas densities are ideal-gas values at 300 K and 1 atm. */
  const CRC = 'CRC Handbook of Chemistry and Physics',
    INC = 'Incropera and DeWitt, Fundamentals of Heat and Mass Transfer, appendix A',
    NIST = 'NIST REFPROP / Chemistry WebBook (rounded)',
    ETB = 'Engineering ToolBox',
    ASM = 'ASM / MatWeb data sheet';
  const gas = (id, name, M, mu, cp, kt, note, source) => ({
    id,
    name,
    kind: 'fluid',
    phase: 'gas',
    M,
    rho: +((101325 * M) / (8314.462 * 300)).toPrecision(5),
    mu,
    cp,
    kt,
    beta: +(1 / 300).toPrecision(4),
    note,
    source,
  });
  const liq = (id, name, rho, mu, cp, kt, x, note, source) => ({
    id,
    name,
    kind: 'fluid',
    phase: 'liquid',
    rho,
    mu,
    ...(cp ? { cp } : {}),
    ...(kt ? { kt } : {}),
    ...x,
    note,
    source,
  });
  const sol = (id, name, rho, cp, kt, note, source) => ({
    id,
    name,
    kind: 'solid',
    group: note.split(':')[0],
    rho,
    ...(cp ? { cp } : {}),
    ...(kt ? { kt } : {}),
    note: note.split(':').slice(1).join(':').trim(),
    source,
  });

  MR.materials = [
    {
      id: 'air-isa',
      name: 'Air, 15 °C sea level',
      kind: 'fluid',
      phase: 'gas',
      rho: 1.225,
      mu: 1.7894e-5,
      cp: 1006.43,
      kt: 0.0242,
      M: 28.966,
      beta: 0.00347,
      note: 'Standard atmosphere at sea level.',
      source: 'ISO 2533 standard atmosphere',
    },
    gas('air', 'Air, 27 °C', 28.966, 1.86e-5, 1007, 0.0262, 'Dry air.', CRC),
    {
      id: 'air-t',
      name: 'Air, varying with temperature',
      kind: 'fluid',
      phase: 'gas',
      rho: 1.1767,
      mu: 1.846e-5,
      cp: 1004.4,
      kt: 0.0263,
      M: 28.966,
      beta: 0.003333,
      set: { density: 'ideal-gas', muModel: 'sutherland', ktModel: 'library', cpModel: 'library' },
      laws: { kt: 'air', cp: 'air' },
      note: 'Ideal-gas density, Sutherland viscosity and conductivity, heat capacity rising with temperature. Good from about 200 to 1000 K.',
      source: 'White, Viscous Fluid Flow; Moran and Shapiro, table A-21 polynomial',
    },
    gas('nitrogen', 'Nitrogen', 28.014, 1.79e-5, 1041, 0.026, 'Gas.', CRC),
    gas('oxygen', 'Oxygen', 31.999, 2.08e-5, 920, 0.0263, 'Gas.', CRC),
    gas('argon', 'Argon', 39.948, 2.29e-5, 520.3, 0.0179, 'Gas. Common welding shield gas.', CRC),
    gas('helium', 'Helium', 4.0026, 2.0e-5, 5193, 0.1567, 'Gas.', CRC),
    gas('hydrogen', 'Hydrogen', 2.016, 9.0e-6, 14310, 0.1869, 'Gas.', CRC),
    gas('co2', 'Carbon dioxide', 44.01, 1.5e-5, 851, 0.0168, 'Gas.', CRC),
    gas('co', 'Carbon monoxide', 28.01, 1.78e-5, 1040, 0.025, 'Gas.', CRC),
    gas('methane', 'Methane', 16.043, 1.12e-5, 2232, 0.0341, 'Gas. Main part of natural gas.', CRC),
    gas('propane', 'Propane', 44.097, 8.3e-6, 1676, 0.018, 'Gas.', CRC),
    gas('ammonia', 'Ammonia', 17.031, 1.02e-5, 2158, 0.0244, 'Gas.', CRC + '; ' + INC),
    gas('sf6', 'Sulphur hexafluoride', 146.06, 1.53e-5, 667, 0.013, 'Heavy insulating and tracer gas.', CRC),
    {
      id: 'steam-400',
      name: 'Steam, 127 °C and 1 atm',
      kind: 'fluid',
      phase: 'gas',
      rho: 0.5542,
      mu: 1.344e-5,
      cp: 2014,
      kt: 0.0261,
      M: 18.015,
      beta: 0.0025,
      note: 'Superheated steam at 400 K.',
      source: INC,
    },
    {
      id: 'r134a-v',
      name: 'R-134a vapour, 25 °C saturated',
      kind: 'fluid',
      phase: 'gas',
      rho: 32.35,
      mu: 1.18e-5,
      cp: 1032,
      kt: 0.0138,
      M: 102.03,
      note: 'At its saturation pressure, 666 kPa.',
      source: NIST,
    },
    liq(
      'water',
      'Water, 25 °C',
      997.05,
      8.9e-4,
      4181.6,
      0.6065,
      { M: 18.015, beta: 2.57e-4 },
      'Fresh water.',
      'IAPWS formulations; ITTC 7.5-02-01-03',
    ),
    liq(
      'water-20',
      'Water, 20 °C',
      998.21,
      1.0016e-3,
      4184.4,
      0.5984,
      { M: 18.015, beta: 2.07e-4 },
      'Fresh water.',
      'IAPWS formulations; ITTC 7.5-02-01-03',
    ),
    liq(
      'water-t',
      'Water, varying with temperature',
      997.05,
      8.9e-4,
      4181.6,
      0.6065,
      {
        M: 18.015,
        beta: 2.57e-4,
        set: { density: 'library', muModel: 'library', cpModel: 'library', ktModel: 'library' },
        laws: { rho: 'water', mu: 'water', cp: 'water', kt: 'water' },
      },
      'Liquid water from 0 to 100 °C at 1 atm.',
      'Kell 1975; Kestin et al. 1978; Ramires et al. 1995',
    ),
    liq('seawater', 'Seawater, 25 °C', 1023.4, 9.59e-4, 3995, 0.6, { beta: 2.97e-4 }, 'Salinity 35 g/kg.', 'ITTC 7.5-02-01-03; Sharqawy et al. 2010'),
    liq('glycol', 'Ethylene glycol', 1114.4, 0.0157, 2415, 0.252, { M: 62.07, beta: 6.5e-4 }, 'Pure, 300 K.', INC),
    liq(
      'glycol-50',
      'Ethylene glycol and water, 50/50 by volume',
      1077,
      2.8e-3,
      3490,
      0,
      {},
      'About 27 °C. Freezes near -37 °C. The source gives no conductivity; published values sit near 0.38 to 0.40 W/mK.',
      ETB,
    ),
    liq('pg', 'Propylene glycol', 1032.8, 0.0404, 2508, 0.2, { M: 76.09 }, 'Pure, 25 °C.', CRC),
    liq('glycerol', 'Glycerol', 1259.9, 0.799, 2427, 0.286, { M: 92.09, beta: 4.8e-4 }, 'Pure, 300 K. Viscosity falls fast as it warms.', INC),
    liq('engine-oil', 'Engine oil, 27 °C', 884.1, 0.486, 1909, 0.145, { beta: 7e-4 }, 'Unused oil, 300 K.', INC),
    liq(
      'engine-oil-t',
      'Engine oil, varying with temperature',
      884.1,
      0.486,
      1909,
      0.145,
      {
        beta: 7e-4,
        set: { density: 'library', muModel: 'library', cpModel: 'library', ktModel: 'library' },
        laws: {
          rho: { poly: [1061.1, -0.59] },
          mu: { vogel: [-9.4058, 1008.4, 183.88] },
          cp: { poly: [625, 4.28] },
          kt: { poly: [0.178, -0.00011] },
        },
      },
      'Our own fit through published values at 300, 350 and 400 K. Use from 295 to 400 K.',
      'Fitted by us to ' + INC,
    ),
    liq('ethanol', 'Ethanol', 785.1, 1.074e-3, 2438, 0.169, { M: 46.068, beta: 1.09e-3 }, '25 °C.', CRC),
    liq('methanol', 'Methanol', 786.6, 5.44e-4, 2531, 0.2, { M: 32.042, beta: 1.19e-3 }, '25 °C.', CRC),
    liq('acetone', 'Acetone', 784.5, 3.06e-4, 2175, 0.161, { M: 58.08, beta: 1.46e-3 }, '25 °C.', CRC),
    liq('toluene', 'Toluene', 862.2, 5.6e-4, 1704, 0.1311, { M: 92.14, beta: 1.08e-3 }, '25 °C.', CRC),
    liq(
      'heptane',
      'n-Heptane (petrol stand-in)',
      679.5,
      3.87e-4,
      2242,
      0.1228,
      { M: 100.2, beta: 1.26e-3 },
      '25 °C. A reference fuel often used in place of petrol.',
      CRC,
    ),
    liq(
      'dodecane',
      'n-Dodecane (kerosene stand-in)',
      745.3,
      1.37e-3,
      2207,
      0,
      { M: 170.33, beta: 9.7e-4 },
      '25 °C. Often used in place of jet fuel or diesel. Conductivity left out: sources disagree.',
      CRC,
    ),
    liq('silicone-100', 'Silicone oil, 100 cSt', 965, 0.0965, 1500, 0.16, { beta: 9.5e-4 }, '25 °C.', 'Shin-Etsu KF-96 data sheet'),
    liq(
      'fc72',
      'Dielectric coolant FC-72',
      1680,
      6.4e-4,
      1100,
      0.057,
      { M: 338, beta: 1.56e-3 },
      '25 °C. Used to cool electronics.',
      '3M data sheet',
    ),
    liq('r134a', 'R-134a liquid, 25 °C saturated', 1206.7, 1.944e-4, 1425, 0.0811, { M: 102.03 }, 'At its saturation pressure, 666 kPa.', NIST),
    liq('mercury', 'Mercury', 13529, 1.523e-3, 139.3, 8.54, { M: 200.59, beta: 1.81e-4 }, 'Liquid metal, 300 K.', INC),
    liq('sodium', 'Sodium, liquid, 371 °C', 860.2, 2.813e-4, 1300, 72.3, { M: 22.99 }, 'Reactor and heat-pipe coolant.', INC),
    liq('ln2', 'Liquid nitrogen, 77.4 K', 806.1, 1.607e-4, 2041, 0.1448, { M: 28.014 }, 'Boiling point at 1 atm.', NIST),
    liq('lox', 'Liquid oxygen, 90.2 K', 1141.2, 1.95e-4, 1699, 0.151, { M: 31.999 }, 'Boiling point at 1 atm.', NIST),
    liq('lng', 'Liquid methane, 111.7 K', 422.4, 1.17e-4, 3481, 0.184, { M: 16.043 }, 'Boiling point at 1 atm. Stands in for LNG.', NIST),
    liq('lh2', 'Liquid hydrogen, 20.3 K', 70.85, 1.33e-5, 9770, 0.104, { M: 2.016 }, 'Parahydrogen at its boiling point.', NIST),
    liq(
      'blood',
      'Blood, constant viscosity',
      1060,
      3.45e-3,
      3617,
      0.52,
      {},
      '37 °C, high shear rate. Fine for large arteries.',
      'IT’IS tissue database; Cho and Kensey 1991',
    ),
    liq(
      'blood-carreau',
      'Blood, shear thinning',
      1060,
      3.45e-3,
      3617,
      0.52,
      { set: { muModel: 'carreau', mu0: 0.056, muInf: 0.00345, lambda: 3.313, n: 0.3568, a: 2 } },
      '37 °C, Carreau model.',
      'Cho and Kensey 1991',
    ),

    sol('al', 'Aluminium, pure', 2702, 903, 237, 'Metals:', INC),
    sol('al-6061', 'Aluminium 6061-T6', 2700, 896, 167, 'Metals: The usual machined and extruded alloy.', ASM),
    sol('al-2024', 'Aluminium 2024-T6', 2770, 875, 177, 'Metals: Aircraft alloy.', INC),
    sol('al-7075', 'Aluminium 7075-T6', 2810, 960, 130, 'Metals: High-strength aircraft alloy.', ASM),
    sol('cu', 'Copper, pure', 8933, 385, 401, 'Metals:', INC),
    sol('brass', 'Brass, 70/30', 8530, 380, 110, 'Metals: Cartridge brass.', INC),
    sol('bronze', 'Aluminium bronze, 90/10', 8800, 420, 52, 'Metals:', INC),
    sol('iron', 'Iron, pure', 7870, 447, 80.2, 'Metals:', INC),
    sol('steel-1010', 'Carbon steel, AISI 1010', 7832, 434, 63.9, 'Metals: Mild steel.', INC),
    sol('ss304', 'Stainless steel 304', 7900, 477, 14.9, 'Metals:', INC),
    sol('ss316', 'Stainless steel 316', 8238, 468, 13.4, 'Metals:', INC),
    sol('ti', 'Titanium, pure', 4500, 522, 21.9, 'Metals:', INC),
    sol('ti64', 'Titanium Ti-6Al-4V', 4430, 526, 6.7, 'Metals:', ASM),
    sol('in718', 'Inconel 718', 8190, 435, 11.4, 'Metals: Turbine alloy.', 'Special Metals data sheet'),
    sol('ni', 'Nickel, pure', 8900, 444, 90.7, 'Metals:', INC),
    sol('mg', 'Magnesium, pure', 1740, 1024, 156, 'Metals:', INC),
    sol('zn', 'Zinc, pure', 7140, 389, 116, 'Metals:', INC),
    sol('sn', 'Tin, pure', 7310, 227, 66.6, 'Metals:', INC),
    sol('pb', 'Lead, pure', 11340, 129, 35.3, 'Metals:', INC),
    sol('ag', 'Silver, pure', 10500, 235, 429, 'Metals:', INC),
    sol('au', 'Gold, pure', 19300, 129, 317, 'Metals:', INC),
    sol('wolfram', 'Tungsten, pure', 19300, 132, 174, 'Metals:', INC),
    sol('mo', 'Molybdenum, pure', 10240, 251, 138, 'Metals:', INC),
    sol('si', 'Silicon', 2330, 712, 148, 'Electronics: Chip material.', INC),
    sol(
      'fr4',
      'Circuit board FR-4, through the board',
      1850,
      0,
      0.29,
      'Electronics: Across the layers. Along the board it is about 0.8 W/mK, and far higher with copper planes. The source gives no heat capacity.',
      'Laminate data sheets',
    ),
    sol('alumina', 'Alumina', 3970, 765, 36, 'Electronics: Polycrystalline aluminium oxide.', INC),
    sol('glass', 'Glass, soda lime', 2500, 750, 1.4, 'Glass and stone: Window glass.', INC),
    sol('pyrex', 'Glass, borosilicate', 2225, 835, 1.4, 'Glass and stone:', INC),
    sol('silica', 'Fused silica', 2220, 745, 1.38, 'Glass and stone:', INC),
    sol('concrete', 'Concrete, stone mix', 2300, 880, 1.4, 'Glass and stone:', INC),
    sol('brick', 'Brick, common', 1920, 835, 0.72, 'Glass and stone:', INC),
    sol('granite', 'Granite', 2630, 775, 2.79, 'Glass and stone:', INC),
    sol('ice', 'Ice, 0 °C', 920, 2040, 1.88, 'Glass and stone:', INC),
    sol('oak', 'Wood, hardwood', 720, 1255, 0.16, 'Wood and board: Oak or maple, across the grain.', INC),
    sol('pine', 'Wood, softwood', 510, 1380, 0.12, 'Wood and board: Fir or pine, across the grain.', INC),
    sol('plywood', 'Plywood', 545, 1215, 0.12, 'Wood and board:', INC),
    sol('fibreglass', 'Glass-fibre insulation', 32, 835, 0.038, 'Insulation: Duct liner or batt.', INC),
    sol('eps', 'Polystyrene foam, moulded', 16, 1210, 0.04, 'Insulation:', INC),
    sol('xps', 'Polystyrene foam, extruded', 55, 1210, 0.027, 'Insulation:', INC),
    sol('pur', 'Polyurethane foam, rigid', 70, 1045, 0.026, 'Insulation:', INC),
    sol('ptfe', 'PTFE', 2200, 1000, 0.25, 'Plastics:', 'Goodfellow polymer data'),
    sol('pa66', 'Nylon 6/6', 1140, 1670, 0.25, 'Plastics:', 'Goodfellow polymer data'),
    sol('pc', 'Polycarbonate', 1200, 1200, 0.2, 'Plastics:', 'Goodfellow polymer data'),
    sol('pmma', 'Acrylic (PMMA)', 1190, 1450, 0.18, 'Plastics:', 'Goodfellow polymer data'),
    sol('hdpe', 'Polyethylene, high density', 950, 1900, 0.48, 'Plastics:', 'Goodfellow polymer data'),
    sol('abs', 'ABS', 1050, 0, 0.17, 'Plastics: The source gives no heat capacity.', 'Goodfellow polymer data'),
    sol('peek', 'PEEK', 1300, 1340, 0.25, 'Plastics:', 'Goodfellow polymer data'),
  ];
  // headings for the fluid list
  const GROUPS = {
    Water: 'water water-20 water-t seawater',
    'Coolants and glycols': 'glycol glycol-50 pg glycerol fc72 r134a r134a-v',
    Oils: 'engine-oil engine-oil-t silicone-100',
    'Fuels and solvents': 'heptane dodecane ethanol methanol acetone toluene',
    'Liquid metals': 'mercury sodium',
    'Cold liquids': 'ln2 lox lng lh2',
    Blood: 'blood blood-carreau'
  };
  for (const m of MR.materials) if (m.kind === 'fluid') m.group = Object.keys(GROUPS).find(g => GROUPS[g].split(' ').includes(m.id)) || (/^air/.test(m.id) ? 'Air' : 'Gases');
  // choosing a fluid also resets the property laws, so nothing is left over from the one before
  for (const m of MR.materials) if (m.kind === 'fluid') m.set = { muModel: 'constant', cpModel: 'constant', ktModel: 'constant', ...m.set };
  MR.material = id => MR.materials.find(m => m.id === id) || null;
  // copy a library entry into a setup (fluid) or into any plain object (solid zone); returns the names of properties the library lacks
  MR.applyMaterial = function (target, id) {
    const m = MR.material(id);
    if (!m) throw Error('There is no material called "' + id + '" in the library.');
    const o = target.material || target,
      missing = [];
    for (const k of ['rho', ...(m.kind === 'fluid' ? ['mu'] : []), 'cp', 'kt'])
      if (m[k] === undefined) missing.push(k);
      else o[k] = m[k];
    o.name = m.name;
    o.lib = id;
    if (m.kind === 'fluid') {
      if (m.M) o.M = m.M;
      if (m.beta) o.beta = m.beta;
      o.Tref = m.beta && m.phase === 'gas' ? 300 : num(o.Tref, 300);
      const keep = (o.density === 'boussinesq' && m.beta) || (o.density === 'ideal-gas' && m.phase === 'gas');
      if (!keep) o.density = 'constant';
      Object.assign(o, m.set);
    }
    return missing;
  };

  /* ================================================================== 2. property models */
  // pairs from an array, or from text such as "300 0.00085; 320 0.00058" or one pair per line
  const parsePairs = (v, what) => {
    let P = v;
    if (typeof v === 'string') {
      const n = (v.match(/[-+]?\d*\.?\d+(?:[eE][-+]?\d+)?/g) || []).map(Number);
      P = [];
      for (let i = 0; i + 1 < n.length; i += 2) P.push([n[i], n[i + 1]]);
      if (n.length % 2) throw Error('The ' + what + ' table has a temperature without a value.');
    }
    if (!Array.isArray(P) || P.length < 2) throw Error('The ' + what + ' table needs at least two rows of temperature and value.');
    P = P.map(p => [+p[0], +p[1]]).sort((a, b) => a[0] - b[0]);
    for (let i = 1; i < P.length; i++) if (!(P[i][0] > P[i - 1][0])) throw Error('The ' + what + ' table repeats a temperature.');
    return P;
  };
  const parseList = (v, what) => {
    const L = Array.isArray(v) ? v.map(Number) : (String(v === undefined ? '' : v).match(/[-+]?\d*\.?\d+(?:[eE][-+]?\d+)?/g) || []).map(Number);
    if (!L.length || L.some(q => !isFinite(q))) throw Error('The ' + what + ' polynomial needs its coefficients, lowest power first.');
    return L;
  };
  // smooth table lookup that never overshoots (Fritsch and Carlson 1980); held constant beyond its ends
  function tableFn(P) {
    const n = P.length,
      h = [],
      s = [],
      m = new Array(n);
    for (let i = 0; i < n - 1; i++) {
      h.push(P[i + 1][0] - P[i][0]);
      s.push((P[i + 1][1] - P[i][1]) / h[i]);
    }
    m[0] = s[0];
    m[n - 1] = s[n - 2];
    for (let i = 1; i < n - 1; i++)
      m[i] = s[i - 1] * s[i] <= 0 ? 0 : (3 * (h[i - 1] + h[i])) / ((2 * h[i] + h[i - 1]) / s[i - 1] + (h[i] + 2 * h[i - 1]) / s[i]);
    return T => {
      if (T <= P[0][0]) return P[0][1];
      if (T >= P[n - 1][0]) return P[n - 1][1];
      let a = 0,
        b = n - 1;
      while (b - a > 1) {
        const c = (a + b) >> 1;
        P[c][0] > T ? (b = c) : (a = c);
      }
      const t = (T - P[a][0]) / h[a],
        u = 1 - t;
      return P[a][1] * (1 + 2 * t) * u * u + P[b][1] * t * t * (3 - 2 * t) + h[a] * (m[a] * t * u * u - m[b] * t * t * u);
    };
  }
  const polyFn = (c, lo, hi) => T => {
    const x = lo !== undefined && T < lo ? lo : hi !== undefined && T > hi ? hi : T;
    let v = 0;
    for (let i = c.length - 1; i >= 0; i--) v = v * x + c[i];
    return v;
  };
  const clampT = (f, lo, hi) => T => f(T < lo ? lo : T > hi ? hi : T);
  MR.water = {
    // liquid water at 1 atm, T in kelvin, 0 to 100 C
    rho: clampT(
      T => {
        const t = T - 273.15;
        return (
          (999.83952 + t * (16.945176 + t * (-7.9870401e-3 + t * (-46.170461e-6 + t * (105.56302e-9 - t * 280.54253e-12))))) / (1 + 16.87985e-3 * t)
        );
      },
      273.15,
      373.15,
    ), // Kell 1975
    mu: clampT(
      T => {
        const t = T - 273.15,
          d = 20 - t;
        return 1.0016e-3 * Math.pow(10, (d / (t + 96)) * (1.2378 - 1.303e-3 * d + 3.06e-6 * d * d + 2.55e-8 * d ** 3));
      },
      273.15,
      423.15,
    ), // Kestin, Sokolov, Wakeham 1978
    kt: clampT(
      T => {
        const x = T / 298.15;
        return 0.6065 * (-1.48445 + 4.12292 * x - 1.63866 * x * x);
      },
      273.15,
      373.15,
    ), // Ramires et al. 1995
    cp: tableFn([
      [273.16, 4219.9],
      [283.15, 4195.5],
      [293.15, 4184.4],
      [298.15, 4181.6],
      [303.15, 4180.1],
      [313.15, 4179.6],
      [323.15, 4181.5],
      [333.15, 4185.1],
      [343.15, 4190.2],
      [353.15, 4196.9],
      [363.15, 4205.3],
      [373.12, 4215.7],
    ]), // IAPWS-95 values
  };
  MR.air = {
    kt: T => (0.02414 * Math.pow(T / 273.15, 1.5) * (273.15 + 194.4)) / (T + 194.4), // Sutherland form, White
    cp: clampT(T => 287.05 * (3.653 + T * (-1.337e-3 + T * (3.294e-6 + T * (-1.913e-9 + T * 0.2763e-12)))), 250, 1200), // Moran and Shapiro
  };
  // one property of temperature: which = rho | mu | cp | kt; returns null when it is constant
  function propFn(M, which) {
    const kind = which === 'rho' ? M.density : M[which + 'Model'],
      label = { rho: 'density', mu: 'viscosity', cp: 'heat capacity', kt: 'conductivity' }[which];
    if (kind === 'poly') return polyFn(parseList(M[which + 'Poly'], label), num(M.Tlo), num(M.Thi));
    if (kind === 'table') return tableFn(parsePairs(M[which + 'Table'], label));
    if (kind === 'vogel') return vogel(num(M.vA, 0), num(M.vB, 0), num(M.vC, 0));
    if (kind === 'library') {
      const e = MR.materials.find(m => m.name === M.name) || MR.material(M.lib),
        law = e && e.laws && e.laws[which];
      if (!law) return null;
      return law === 'water'
        ? MR.water[which]
        : law === 'air'
          ? MR.air[which]
          : law.poly
            ? polyFn(law.poly)
            : law.table
              ? tableFn(law.table)
              : law.vogel
                ? vogel(...law.vogel)
                : null;
    }
    return null;
  }
  const vogel = (A, B, C) => T => Math.exp(A + B / Math.max(T - C, 1)); // ln(mu) = A + B/(T - C)
  // generalised Newtonian fluids: viscosity as a function of shear rate g (1/s)
  const RHEO = {
    'power-law': M => {
      const K = num(M.K, num(M.mu, 1)),
        n = num(M.n, 1);
      return g => K * Math.pow(g, n - 1);
    },
    carreau: M => {
      const m0 = num(M.mu0, 1),
        mi = num(M.muInf, 0),
        L = num(M.lambda, 1),
        n = num(M.n, 0.5),
        a = num(M.a, 2);
      return a === 2
        ? g => mi + (m0 - mi) * Math.pow(1 + (L * g) ** 2, (n - 1) / 2)
        : g => mi + (m0 - mi) * Math.pow(1 + Math.pow(L * g, a), (n - 1) / a);
    },
    cross: M => {
      const m0 = num(M.mu0, 1),
        mi = num(M.muInf, 0),
        L = num(M.lambda, 1),
        n = num(M.n, 0.5);
      return g => mi + (m0 - mi) / (1 + Math.pow(L * g, 1 - n));
    },
    'herschel-bulkley': M => {
      const K = num(M.K, num(M.mu, 1)),
        n = num(M.n, 1),
        t0 = num(M.tau0, 0),
        m = num(M.m, 200);
      return g => K * Math.pow(g, n - 1) + (t0 * (1 - Math.exp(-m * g))) / g;
    }, // Papanastasiou 1987
  };
  MR.viscosity = function (M, g = 0, T = 300) {
    // apparent viscosity for plots and checks
    const r = RHEO[M.muModel],
      f = propFn(M, 'mu');
    if (M.muModel === 'sutherland') return (1.716e-5 * Math.pow(T / 273.11, 1.5) * 383.67) / (T + 110.56);
    if (r) return Math.min(num(M.muMax, Infinity), Math.max(num(M.muMin, 0), r(M)(Math.max(g, 1e-6))));
    return f ? f(T) : M.mu;
  };
  MR.property = (M, which, T) => {
    const f = propFn(M, which);
    return f ? f(T) : which === 'mu' ? MR.viscosity(M, 0, T) : M[which];
  };

  /* Solver side of the property models */
  const WALL = 0,
    INLET = 1,
    POUT = 2,
    PIN = 4,
    FAR = 6;
  function strainAt(S, i, c) {
    // tangential shear rate at a wall face
    const f = i + S.m.nInt,
      s = S.Sm[f] || 1e-300,
      g = S.g,
      nx = g.Sx[f] / s,
      ny = g.Sy[f] / s,
      nz = g.Sz[f] / s,
      a = S.u[c] - S.ub[i],
      b = S.v[c] - S.vb[i],
      d = S.w[c] - S.wb[i],
      n = a * nx + b * ny + d * nz;
    return (Math.hypot(a - n * nx, b - n * ny, d - n * nz) * S.gD[f]) / s;
  }
  // viscosity evaluated from the shear rate at each interior face, so thin yield surfaces are not smeared by averaging
  function faceViscosity(S, P, a) {
    const m = S.m,
      { nInt, owner, neigh } = m,
      G = [S.gr.u, S.gr.v, S.gr.w],
      V = [S.u, S.v, S.w],
      { dx, dy, dz, fw } = S,
      first = !S.muf,
      F = S.muf || (S.muf = new Float64Array(nInt)),
      g = new Float64Array(9);
    for (let f = 0; f < nInt; f++) {
      const p = owner[f],
        n = neigh[f],
        q = 3 * p,
        r = 3 * n,
        x = fw[f],
        y = 1 - x,
        X = dx[f],
        Y = dy[f],
        Z = dz[f],
        d2 = X * X + Y * Y + Z * Z;
      for (let i = 0; i < 3; i++) {
        // mean of the two cell gradients, corrected so that its component along the line of centres is the actual difference
        const A = G[i],
          a0 = x * A[q] + y * A[r],
          a1 = x * A[q + 1] + y * A[r + 1],
          a2 = x * A[q + 2] + y * A[r + 2],
          e = (V[i][n] - V[i][p] - a0 * X - a1 * Y - a2 * Z) / d2;
        g[3 * i] = a0 + e * X;
        g[3 * i + 1] = a1 + e * Y;
        g[3 * i + 2] = a2 + e * Z;
      }
      let s = 2 * (g[0] * g[0] + g[4] * g[4] + g[8] * g[8]) + (g[1] + g[3]) ** 2 + (g[2] + g[6]) ** 2 + (g[5] + g[7]) ** 2;
      if (m.axi) s += 2 * ((x * S.v[p] + y * S.v[n]) / Math.max(S.g.fy[f], 1e-300)) ** 2;
      const e = P.eval(Math.sqrt(s));
      F[f] = first ? e : Math.exp((1 - a) * Math.log(F[f]) + a * Math.log(e));
    }
  }
  const props = {
    set(S) {
      const M = S.s_.material,
        P = {
          rho: propFn(M, 'rho'),
          mu: propFn(M, 'mu'),
          cp: propFn(M, 'cp'),
          kt: propFn(M, 'kt'),
          rheo: RHEO[M.muModel] ? RHEO[M.muModel](M) : null,
          heat: !!S.s_.models.viscousHeating,
        };
      S.rhoVar = !!P.rho;
      S.hOf = null;
      S.muf = null;
      S._mp = P.rho || P.mu || P.cp || P.kt || P.rheo || P.heat ? P : null;
      if (!S._mp) return;
      const gr = S.s_.general.gravity;
      if (P.rho && gr.some(v => v)) S.grav = gr;
      if (P.rheo) {
        const f = P.rheo,
          K = num(M.K, num(M.mu0, M.mu));
        P.lo = num(M.muMin, 1e-4 * K);
        P.hi = num(M.muMax, M.muModel === 'herschel-bulkley' ? 1e8 * K : 1e4 * K);
        P.eval = g => Math.min(P.hi, Math.max(P.lo, f(Math.max(g, 1e-9))));
        if (S._mu && S._mu.length !== S.m.nc) S._mu = null;
        S.stiff = true;
      }
      if (P.cp) {
        // enthalpy by integrating cp; the solver keeps a constant reference cp and this add-on supplies the difference
        let T0 = 0,
          n = 0;
        S.zb.forEach(b => {
          if ((b.type === 'wall' && b.thermal === 'temp') || /inlet|far/.test(b.type)) {
            const v = +b.T;
            if (v > 0) {
              T0 += v;
              n++;
            }
          }
        });
        T0 = n ? T0 / n : 300;
        const c0 = (M.cp = P.cp(T0)),
          dT = 1,
          lo = 50,
          N = 4000,
          H = new Float64Array(N + 1);
        for (let i = 1; i <= N; i++) {
          const a = lo + (i - 1) * dT;
          H[i] = H[i - 1] + (dT / 6) * (P.cp(a) + 4 * P.cp(a + dT / 2) + P.cp(a + dT));
        }
        const at = T => {
            const x = Math.max(0, Math.min(N - 1e-9, (T - lo) / dT)),
              i = Math.floor(x);
            return H[i] + (x - i) * (H[i + 1] - H[i]);
          },
          h298 = at(298.15);
        P.h = T => at(T) - h298;
        S.hOf = P.h;
        P.psi = T => P.h(T) / c0 - (T - 298.15);
      }
    },
    reset(S) {
      S._mu = S.muf = null;
    },
    init(S) {
      const P = S._mp;
      if (P && P.rheo) {
        S.props(1, true);
      }
    },
    before(S) {
      const P = S._mp;
      if (P && P.rho && S.s_.material.muModel === 'constant') S.props(1);
    },
    props(S) {
      const P = S._mp;
      if (!P) return;
      const { nc } = S.m,
        { T, rho, mu } = S;
      if (P.rho) {
        const lo = 1e-3 * S.s_.material.rho;
        for (let c = 0; c < nc; c++) rho[c] = Math.max(P.rho(T[c]), lo);
      }
      if (P.mu) for (let c = 0; c < nc; c++) mu[c] = P.mu(T[c]);
      if (P.rheo) {
        const g = S.gr.u && S.inited ? S.strain() : null,
          M = S.s_.material,
          g0 = num(M.g0, 10);
        if (!g) {
          mu.fill(P.eval(g0));
          return;
        }
        const old = S._mu,
          a = 0.6;
        if (!old) {
          S._mu = new Float64Array(nc);
          for (let c = 0; c < nc; c++) S._mu[c] = mu[c] = P.eval(g[c]);
        } else for (let c = 0; c < nc; c++) mu[c] = old[c] = Math.exp((1 - a) * Math.log(old[c]) + a * Math.log(P.eval(g[c])));
        if (!S.turb) faceViscosity(S, P, a);
      }
    },
    boundary(S) {
      // wall shear, wall heat and inlet density from the local properties
      const P = S._mp;
      if (!P) return;
      const { nInt, owner, nf } = S.m,
        M = S.s_.material,
        g = S.g,
        c0 = M.cp;
      if (P.rho)
        for (let i = 0; i < S.nb; i++) {
          S.rhob[i] = P.rho(S.Tb[i]);
          if (S.kind[i] === INLET) {
            const f = i + nInt;
            S.md[f] = S.rhob[i] * (S.ub[i] * g.Sx[f] + S.vb[i] * g.Sy[f] + S.wb[i] * g.Sz[f]);
          }
        }
      if (P.rheo && !S.turb)
        for (let i = 0; i < S.nb; i++)
          if (S.kind[i] === WALL && S.mw[i]) {
            const c = owner[i + nInt],
              q = strainAt(S, i, c);
            S.mw[i] = P.eval(q);
            S.utau[i] = Math.sqrt((S.mw[i] * q) / S.rho[c]);
          }
      if (P.kt || P.cp)
        for (let i = 0; i < S.nb; i++) {
          const c = owner[i + nInt],
            wall = S.kind[i] === WALL,
            T = wall ? 0.5 * (S.Tb[i] + S.T[c]) : S.T[c],
            k = P.kt ? P.kt(T) : M.kt,
            cp = P.cp ? P.cp(T) : c0;
          let kw = k / c0;
          if (!wall) kw += (S.mut[c] / M.Prt) * (cp / c0);
          else if (S.turb && S.yp[i] > 11.225) {
            const Pr = (S.mu[c] * cp) / k,
              yp = S.yp[i];
            kw = Math.max(
              kw,
              ((cp / c0) * S.mu[c] * yp) /
                (M.Prt * (Math.log(E_WALL * yp) / KAPPA + 9.24 * (Math.pow(Pr / M.Prt, 0.75) - 1) * (1 + 0.28 * Math.exp((-0.007 * Pr) / M.Prt)))),
            );
          }
          S.gamb[i] = kw;
        }
    },
    energy(S, Su) {
      const P = S._mp;
      if (!P) return;
      const m = S.m,
        { nc, nInt, nf, owner, neigh } = m,
        M = S.s_.material,
        c0 = M.cp,
        { T, md, gam } = S,
        V = S.g.V,
        [t0, t1, t2] = S.timeCoef();
      if (P.kt || P.cp) for (let c = 0; c < nc; c++) gam[c] = (P.kt ? P.kt(T[c]) : M.kt) / c0 + ((S.mut[c] / M.Prt) * (P.cp ? P.cp(T[c]) : c0)) / c0;
      if (P.heat && !S.inv) {
        const g = S.strain();
        for (let c = 0; c < nc; c++) Su[c] += ((S.mu[c] + S.mut[c]) * g[c] * g[c]) / c0;
      }
      if (P.cp) {
        // difference between true and constant-cp enthalpy, carried explicitly
        const Q = P.psi,
          G = S.gr.T,
          ho = S.s_.methods.energy !== 'first' && G;
        for (let f = 0; f < nInt; f++) {
          const F = md[f],
            a = owner[f],
            b = neigh[f],
            c = F >= 0 ? a : b,
            X = F >= 0 ? S.rPx : S.rNx,
            Y = F >= 0 ? S.rPy : S.rNy,
            Z = F >= 0 ? S.rPz : S.rNz,
            q = Q(ho ? T[c] + G[3 * c] * X[f] + G[3 * c + 1] * Y[f] + G[3 * c + 2] * Z[f] : T[c]);
          Su[a] -= (F * (q - Q(T[a]))) / V[a];
          Su[b] += (F * (q - Q(T[b]))) / V[b];
        }
        for (let f = nInt; f < nf; f++)
          if (md[f] < 0) {
            const c = owner[f];
            Su[c] -= (md[f] * (Q(S.Tb[f - nInt]) - Q(T[c]))) / V[c];
          }
        if (t0) {
          const a = S.old,
            b = S.old2 || a;
          for (let c = 0; c < nc; c++) Su[c] -= S.rho[c] * (t0 * Q(T[c]) - t1 * Q(a.T[c]) - t2 * Q(b.T[c]));
        }
      }
    },
    field(S, name, set) {
      const M = S.s_.material,
        P = S._mp || {};
      if (name === 'heat-capacity') return set(c => (P.cp ? P.cp(S.T[c]) : M.cp));
      if (name === 'conductivity') return set(c => (P.kt ? P.kt(S.T[c]) : M.kt));
      if (name === 'effective-viscosity') return set(c => S.mu[c] + S.mut[c]);
      if (name === 'shear-stress') {
        S.grad('u', S.u, S.ub);
        S.grad('v', S.v, S.vb);
        if (!S.two) S.grad('w', S.w, S.wb);
        const g = Float64Array.from(S.strain());
        return set(c => (S.mu[c] + S.mut[c]) * g[c]);
      }
    },
  };

  /* ================================================================== 3. turbulence */
  const inflow = S => i => S.kind[i] === INLET || S.kind[i] === FAR || S.kind[i] === PIN;
  function gradU(S) {
    S.grad('u', S.u, S.ub);
    S.grad('v', S.v, S.vb);
    if (!S.two) S.grad('w', S.w, S.wb);
    else if (!S.gr.w) S.gr.w = new Float64Array(3 * S.m.nc);
  }
  function faceGamma(S, k = 1) {
    const gb = S.tgb || (S.tgb = new Float64Array(S.nb)),
      { nInt, owner } = S.m;
    for (let i = 0; i < S.nb; i++) {
      const c = owner[i + nInt];
      gb[i] = S.kind[i] === WALL ? S.mu[c] * k : S.gam[c];
    }
    return gb;
  }
  const arr = (S, k) => {
    const a = S[k];
    return a && a.length === S.m.nc ? a : (S[k] = new Float64Array(S.m.nc));
  };
  const noSlip = (S, i) => S.kind[i] === WALL && S.zb[S.bz[i]].slip !== 'slip';
  // largest cell width, for the detached-eddy length scale
  function cellWidth(S) {
    if (S._hm) return S._hm;
    const { nf, nInt, owner, neigh, nc } = S.m,
      h = (S._hm = new Float64Array(nc)),
      [X, Y, Z] = S.pS;
    for (let f = 0; f < nf; f++) {
      const s = Math.hypot(X[f], Y[f], Z[f]) || 1e-300,
        a = (2 * Math.abs(S.rPx[f] * X[f] + S.rPy[f] * Y[f] + S.rPz[f] * Z[f])) / s;
      if (a > h[owner[f]]) h[owner[f]] = a;
      if (f < nInt) {
        const b = (2 * Math.abs(S.rNx[f] * X[f] + S.rNy[f] * Y[f] + S.rNz[f] * Z[f])) / s;
        if (b > h[neigh[f]]) h[neigh[f]] = b;
      }
    }
    return h;
  }

  /* ---- one wall law for every y+ (Reichardt 1951, constants tied to the solver's log law) ---- */
  const RC = Math.log(E_WALL / KAPPA) / KAPPA;
  const uPlus = y => Math.log(1 + KAPPA * y) / KAPPA + RC * (1 - Math.exp(-y / 11) - (y / 11) * Math.exp(-y / 3));
  const duPlus = y => 1 / (1 + KAPPA * y) + RC * (Math.exp(-y / 11) / 11 - Math.exp(-y / 3) / 11 + (y / 33) * Math.exp(-y / 3));
  const tPlus = (y, Pr) => {
    const G = (0.01 * (Pr * y) ** 4) / (1 + 5 * Pr ** 3 * y),
      b = (3.85 * Math.cbrt(Pr) - 1.3) ** 2 + 2.12 * Math.log(Pr);
    return Pr * y * Math.exp(-G) + (G > 1e-9 ? (2.12 * Math.log(1 + y) + b) * Math.exp(-1 / G) : 0);
  }; // Kader 1981
  MR.wallLaw = { uPlus, duPlus, tPlus };
  const CL = KAPPA * Math.pow(CMU, -0.75),
    A_BL = 30 / Math.atanh(0.98); // two-layer constants: Wolfstein 1969, Chen and Patel 1988, blending after Jongen 1998
  const keFam = S => S.fam === 'ke' || S.fam === 'rng',
    layered = S => S.s_.models.nearWall === 'two-layer' && keFam(S);
  function wallState(S, i, c, f) {
    const s = S.Sm[f] || 1e-300,
      y = s / S.gD[f],
      Ut = Math.max(strainAt(S, i, c) * y, 1e-12),
      nu = S.mu[c] / S.rho[c],
      k = Math.max(S.k[c], 0),
      Re = (y * Math.sqrt(k)) / nu,
      ga = Math.exp(-Re / 11),
      us = Math.sqrt((ga * nu * Ut) / y + (1 - ga) * Math.sqrt(CMU) * k),
      yp = (y * us) / nu;
    return { y, Ut, nu, us, yp, Re, tw: (S.rho[c] * us * Ut) / uPlus(yp) };
  }
  function layerBoundary(S) {
    // friction and heat from the all-y+ law
    const { nInt, owner } = S.m,
      M = S.s_.material,
      P = S._mp || {};
    for (let i = 0; i < S.nb; i++) {
      if (!noSlip(S, i)) continue;
      const f = i + nInt,
        c = owner[f],
        w = wallState(S, i, c, f);
      S.mw[i] = (w.tw * w.y) / w.Ut;
      S.utau[i] = Math.sqrt(w.tw / S.rho[c]);
      S.yp[i] = (w.y * S.utau[i]) / w.nu;
      const k = P.kt ? P.kt(S.T[c]) : M.kt,
        cp = P.cp ? P.cp(S.T[c]) : M.cp,
        Pr = (S.mu[c] * cp) / k;
      S.gamb[i] = ((cp / M.cp) * S.mu[c] * w.yp) / Math.max(tPlus(w.yp, Pr), 1e-30);
    }
  }

  /* ---- k-epsilon family: standard, RNG and realizable, with wall functions or a two-layer wall region ---- */
  function cmuRealizable(S) {
    // Shih et al. 1995
    const { nc } = S.m,
      A = S.gr.u,
      B = S.gr.v,
      C = S.gr.w,
      out = arr(S, '_cmu'),
      axi = S.m.axi;
    for (let c = 0; c < nc; c++) {
      const q = 3 * c;
      let xx = A[q],
        yy = B[q + 1],
        zz = axi ? S.v[c] / S.g.cy[c] : C[q + 2];
      const tr = (xx + yy + zz) / 3;
      xx -= tr;
      yy -= tr;
      zz -= tr;
      const xy = 0.5 * (A[q + 1] + B[q]),
        xz = 0.5 * (A[q + 2] + C[q]),
        yz = 0.5 * (B[q + 2] + C[q + 1]),
        ox = 0.5 * (A[q + 1] - B[q]),
        oy = 0.5 * (A[q + 2] - C[q]),
        oz = 0.5 * (B[q + 2] - C[q + 1]);
      const SS = xx * xx + yy * yy + zz * zz + 2 * (xy * xy + xz * xz + yz * yz),
        OO = 2 * (ox * ox + oy * oy + oz * oz),
        t3 = xx ** 3 + yy ** 3 + zz ** 3 + 3 * (xx * (xy * xy + xz * xz) + yy * (xy * xy + yz * yz) + zz * (xz * xz + yz * yz)) + 6 * xy * xz * yz;
      const W = SS > 1e-30 ? t3 / Math.pow(SS, 1.5) : 0,
        As = Math.sqrt(6) * Math.cos(Math.acos(Math.max(-1, Math.min(1, Math.sqrt(6) * W))) / 3);
      out[c] = 1 / (4.04 + (As * Math.sqrt(SS + OO) * S.k[c]) / S.e[c]);
    }
    return out;
  }
  function keStep(S, res, [t0, t1, t2], o) {
    const m = S.m,
      { nc, nInt, nf, owner, neigh } = m,
      { rho, mu, mut, Su, Sp, gam, k, e, wd } = S,
      ct = S.s_.controls,
      sch = S.s_.methods.turb,
      inn = inflow(S),
      rng = o.kind === 'rng',
      rke = o.kind === 'rke';
    gradU(S);
    const St = Float64Array.from(S.strain()),
      Om = o.kl ? Float64Array.from(S.vort()) : St,
      pin = arr(S, 'pin'),
      Gk = arr(S, 'Gk'),
      cn = arr(S, 'cn');
    pin.fill(0);
    cn.fill(0);
    Gk.fill(-1);
    for (let f = nInt; f < nf; f++) {
      const i = f - nInt;
      if (!noSlip(S, i)) continue;
      const c = owner[f],
        r = rho[c];
      if (Gk[c] < 0) Gk[c] = 0;
      if (o.layer) {
        const w = wallState(S, i, c, f),
          d = duPlus(w.yp);
        Gk[c] += ((w.tw * w.tw) / mu[c]) * d * Math.max(0, 1 - d);
        pin[c] += Math.pow(k[c], 1.5) / (w.y * CL * (1 - Math.exp(-Math.max(w.Re, 1e-8) / (2 * CL))));
      } else {
        const y = S.Sm[f] / S.gD[f],
          nu = mu[c] / r,
          us = Math.pow(CMU, 0.25) * Math.sqrt(k[c]),
          tw = r * S.utau[i] ** 2;
        Gk[c] += (tw * tw) / (KAPPA * r * Math.max(us, (11.225 * nu) / y) * y);
        pin[c] += (Math.pow(CMU, 0.75) * Math.pow(k[c], 1.5)) / (KAPPA * y);
      }
      cn[c]++;
    }
    for (let c = 0; c < nc; c++)
      if (cn[c]) {
        pin[c] = Math.max(pin[c] / cn[c], 1e-20);
        Gk[c] /= cn[c];
      }
    const P = c => (Gk[c] >= 0 ? Gk[c] : mut[c] * St[c] * Om[c]),
      se = rng ? 0.7194 : rke ? 1.2 : 1.3,
      sk = rng ? 0.7194 : 1,
      C1 = rng ? 1.42 : 1.44,
      C2 = rng ? 1.68 : 1.92,
      Cm = rng ? 0.0845 : CMU;
    for (let c = 0; c < nc; c++) {
      gam[c] = mu[c] + mut[c] / se;
      const r = rho[c];
      if (rke) {
        const et = (St[c] * k[c]) / e[c];
        Su[c] = r * Math.max(0.43, et / (et + 5)) * St[c] * e[c];
        Sp[c] = (1.9 * r * e[c]) / (k[c] + Math.sqrt((mu[c] / r) * e[c]));
      } else {
        let c2 = C2;
        if (rng) {
          const et = Math.min((St[c] * k[c]) / e[c], 50);
          c2 += (Cm * et ** 3 * (1 - et / 4.38)) / (1 + 0.012 * et ** 3);
        }
        Su[c] = (C1 * P(c) * e[c]) / k[c] + (Math.max(0, -c2) * r * e[c] ** 2) / k[c];
        Sp[c] = (Math.max(0, c2) * r * e[c]) / k[c];
      }
    }
    if (o.layer) {
      // near the wall epsilon follows from k and the wall distance; the two are blended row by row
      const B = arr(S, '_bl'),
        lam = arr(S, '_lam'),
        md = S.md;
      B.fill(0);
      for (let f = 0; f < nInt; f++) {
        const a = owner[f],
          b = neigh[f],
          x = S.fw[f],
          D = (x * gam[a] + (1 - x) * gam[b]) * S.gD[f];
        B[a] += D + Math.max(-md[f], 0);
        B[b] += D + Math.max(md[f], 0);
      }
      for (let c = 0; c < nc; c++) {
        const Re = (wd[c] * Math.sqrt(k[c]) * rho[c]) / mu[c],
          L = (lam[c] = 0.5 * (1 + Math.tanh((Re - 200) / A_BL)));
        if (L > 0.9999) continue;
        const ea = Math.pow(k[c], 1.5) / (wd[c] * CL * (1 - Math.exp(-Math.max(Re, 1e-8) / (2 * CL)))),
          q = ((B[c] / S.g.V[c] + Sp[c]) * (1 - L)) / Math.max(L, 1e-7);
        Su[c] += q * ea;
        Sp[c] += q;
      }
    }
    res.eps = S.scalar('e', faceGamma(S), inn, ct.e, sch, t0, t1, t2, pin, 1e-14);
    for (let c = 0; c < nc; c++) {
      gam[c] = mu[c] + mut[c] / sk;
      Su[c] = P(c);
      Sp[c] = (rho[c] * e[c]) / k[c];
    }
    res.k = S.scalar('k', faceGamma(S), inn, ct.k, sch, t0, t1, t2, null, 1e-14);
    S.S_ = St;
    keEddy(S, ct.mut, o);
    S.applyBC();
  }
  function keEddy(S, al, o) {
    const { nc } = S.m,
      { rho, mu, mut, k, e, wd } = S,
      Cm = o.kind === 'rke' && S.gr.u && S.inited ? cmuRealizable(S) : null,
      c0 = o.kind === 'rng' ? 0.0845 : CMU,
      lam = o.layer && S._lam;
    for (let c = 0; c < nc; c++) {
      let v = (rho[c] * (Cm ? Cm[c] : c0) * k[c] ** 2) / e[c];
      if (o.layer) {
        const Re = (wd[c] * Math.sqrt(k[c]) * rho[c]) / mu[c],
          L = lam ? 0.5 * (1 + Math.tanh((Re - 200) / A_BL)) : 1;
        if (L < 0.9999) v = L * v + (1 - L) * rho[c] * CMU * Math.sqrt(k[c]) * wd[c] * CL * (1 - Math.exp(-Re / 70));
      }
      v = Math.min(v, 1e5 * mu[c]);
      mut[c] += al * (v - mut[c]);
    }
  }

  /* ---- k-omega family: SST (Menter 2003), Wilcox 2006, and delayed detached-eddy SST (Gritskevich et al. 2012) ---- */
  function kwStep(S, res, [t0, t1, t2], o) {
    const m = S.m,
      { nc, nInt, nf, owner } = m,
      { rho, mu, mut, Su, Sp, gam, k, e, wd } = S,
      ct = S.s_.controls,
      sch = S.s_.methods.turb,
      inn = inflow(S),
      wil = o.kind === 'kw',
      b1 = wil ? 0.0708 : 0.075;
    gradU(S);
    const St = Float64Array.from(S.strain()),
      Om = o.kl || o.des ? Float64Array.from(S.vort()) : St,
      Pw = o.kl ? Om : St,
      pin = arr(S, 'pin'),
      Gk = arr(S, 'Gk'),
      cn = arr(S, 'cn');
    pin.fill(0);
    cn.fill(0);
    Gk.fill(-1);
    const lim = wil ? 20 : 10,
      prod = c => Math.min(mut[c] * St[c] * Pw[c], lim * CMU * rho[c] * k[c] * e[c]);
    for (let f = nInt; f < nf; f++) {
      const i = f - nInt;
      if (!noSlip(S, i)) continue;
      const c = owner[f],
        y = S.Sm[f] / S.gD[f],
        r = rho[c],
        nu = mu[c] / r,
        us = Math.pow(CMU, 0.25) * Math.sqrt(k[c]);
      if (Gk[c] < 0) Gk[c] = 0;
      cn[c]++;
      if (S.sstw && !S.rgh) {
        S.sstWall(i, c, y, nu, r);
        continue;
      }
      pin[c] += Math.hypot((6 * nu) / (b1 * y * y), Math.sqrt(k[c]) / (Math.pow(CMU, 0.25) * KAPPA * y));
      if ((y * us) / nu > 11.225) {
        const tw = r * S.utau[i] ** 2;
        Gk[c] += (tw * tw) / (KAPPA * r * us * y);
      } else Gk[c] += prod(c);
    }
    for (let c = 0; c < nc; c++)
      if (cn[c]) {
        pin[c] /= cn[c];
        Gk[c] /= cn[c];
      }
    const Ga = S.grad('k', k, S.kb),
      Gw = S.grad('e', e, S.eb),
      F1 = S.f1,
      cross = c => Ga[3 * c] * Gw[3 * c] + Ga[3 * c + 1] * Gw[3 * c + 1] + Ga[3 * c + 2] * Gw[3 * c + 2];
    if (wil) {
      const ax = m.axi,
        A = S.gr.u,
        B = S.gr.v,
        C = S.gr.w;
      for (let c = 0; c < nc; c++) {
        // Wilcox 2006: cross-diffusion only where k and omega fall together, round-jet factor from the vortex-stretching term
        const r = rho[c],
          q = 3 * c,
          cd = cross(c),
          wt = Math.max(e[c], (0.875 * St[c]) / 0.3);
        let fb = 1;
        if (ax || !S.two) {
          const zz = ax ? S.v[c] / S.g.cy[c] : C[q + 2],
            h = 0.5 * (A[q] + B[q + 1] + zz),
            o3 = 0.5 * (A[q + 1] - B[q]),
            o2 = 0.5 * (A[q + 2] - C[q]),
            o1 = 0.5 * (B[q + 2] - C[q + 1]),
            O = [
              [0, o3, o2],
              [-o3, 0, o1],
              [-o2, -o1, 0],
            ],
            T = [
              [A[q] - h, 0.5 * (A[q + 1] + B[q]), 0.5 * (A[q + 2] + C[q])],
              [0, B[q + 1] - h, 0.5 * (B[q + 2] + C[q + 1])],
              [0, 0, zz - h],
            ];
          T[1][0] = T[0][1];
          T[2][0] = T[0][2];
          T[2][1] = T[1][2];
          let s = 0;
          for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) for (let l = 0; l < 3; l++) s += O[i][j] * O[j][l] * T[l][i];
          const x = Math.abs(s / (CMU * e[c]) ** 3);
          fb = (1 + 85 * x) / (1 + 100 * x);
        }
        gam[c] = mu[c] + (0.5 * r * k[c]) / e[c];
        Su[c] = (0.52 * r * e[c] * St[c] * Pw[c]) / wt + (cd > 0 ? (0.125 * r * cd) / e[c] : 0);
        Sp[c] = b1 * fb * r * e[c];
      }
    } else {
      const CD = S.sz;
      for (let c = 0; c < nc; c++) {
        const cd = ((2 * 0.856) / e[c]) * cross(c),
          y = wd[c],
          nu = mu[c] / rho[c],
          a1 = Math.min(
            Math.max(Math.sqrt(k[c]) / (0.09 * e[c] * y), (500 * nu) / (y * y * e[c])),
            (4 * 0.856 * k[c]) / (Math.max(cd, 1e-10) * y * y),
          );
        F1[c] = Math.tanh(a1 ** 4);
        CD[c] = cd;
      }
      for (let c = 0; c < nc; c++) {
        const f = F1[c],
          r = rho[c],
          ga = (f * 5) / 9 + (1 - f) * 0.44,
          be = f * 0.075 + (1 - f) * 0.0828,
          cr = (1 - f) * r * CD[c];
        gam[c] = mu[c] + mut[c] * (f * 0.5 + (1 - f) * 0.856);
        Su[c] = Math.min(((ga * r) / Math.max(mut[c], 1e-12 * mu[c])) * prod(c), ga * r * St[c] * Pw[c]) + Math.max(cr, 0);
        Sp[c] = be * r * e[c] + Math.max(-cr, 0) / e[c];
      }
    }
    // omega beside walls follows its true power law between cells, as in the built-in SST
    const keep = S.gf;
    if (S.omFace) {
      const gf = S.omFace(gam);
      for (let c = 0; c < nc; c++) if (S.omr[c] !== 1) Sp[c] += (S.omr[c] - 1) * (wil ? b1 : F1[c] * 0.075 + (1 - F1[c]) * 0.0828) * rho[c] * e[c];
      S.gf = gf;
    }
    res.omega = S.scalar('e', faceGamma(S), inn, ct.e, sch, t0, t1, t2, pin, 1e-12);
    S.gf = keep;
    const fd = o.des ? arr(S, '_fd') : null,
      hm = o.des ? cellWidth(S) : null;
    for (let c = 0; c < nc; c++) {
      const f = F1[c],
        r = rho[c];
      gam[c] = mu[c] + (wil ? (0.6 * r * k[c]) / e[c] : mut[c] * (f * 0.85 + 1 - f));
      Su[c] = Gk[c] >= 0 ? Gk[c] : prod(c);
      Sp[c] = CMU * r * e[c];
      if (o.des) {
        const lr = Math.sqrt(k[c]) / (CMU * e[c]),
          ll = (0.78 * f + 0.61 * (1 - f)) * hm[c],
          rd = (mut[c] + mu[c]) / r / ((0.41 * wd[c]) ** 2 * Math.max(Math.sqrt(0.5 * (St[c] ** 2 + Om[c] ** 2)), 1e-10)),
          F = (fd[c] = 1 - Math.tanh((20 * rd) ** 3)),
          l = lr - F * Math.max(0, lr - ll);
        Sp[c] = (r * Math.sqrt(k[c])) / Math.max(l, 1e-12);
      }
    }
    res.k = S.scalar('k', faceGamma(S), inn, ct.k, sch, t0, t1, t2, null, 1e-14);
    S.S_ = St;
    kwEddy(S, ct.mut, o);
    S.applyBC();
  }
  function kwEddy(S, al, o) {
    const { nc } = S.m,
      { rho, mu, mut, k, e, wd } = S,
      St = S.S_ && S.S_.length === nc ? S.S_ : S.zero;
    for (let c = 0; c < nc; c++) {
      let v;
      if (o.kind === 'kw') v = (rho[c] * k[c]) / Math.max(e[c], (0.875 * St[c]) / 0.3);
      else {
        const nu = mu[c] / rho[c],
          y = wd[c],
          a2 = Math.max((2 * Math.sqrt(k[c])) / (0.09 * e[c] * y), (500 * nu) / (y * y * e[c]));
        v = (rho[c] * 0.31 * k[c]) / Math.max(0.31 * e[c], St[c] * Math.tanh(a2 * a2));
      }
      v = Math.min(v, 1e5 * mu[c]);
      mut[c] += al * (v - mut[c]);
    }
  }

  /* ---- Spalart-Allmaras as delayed detached-eddy simulation (Spalart et al. 2006) ---- */
  function saStep(S, res, [t0, t1, t2], o) {
    const { nc } = S.m,
      { rho, mu, mut, Su, Sp, gam, nt, wd } = S,
      ct = S.s_.controls;
    gradU(S);
    const O = S.vort(),
      Gn = S.grad('nt', nt, S.ntb),
      A = S.gr.u,
      B = S.gr.v,
      C = S.gr.w,
      hm = cellWidth(S),
      fd = arr(S, '_fd'),
      cb1 = 0.1355,
      cb2 = 0.622,
      sg = 2 / 3,
      kp = 0.41,
      cw1 = cb1 / kp ** 2 + (1 + cb2) / sg;
    for (let c = 0; c < nc; c++) {
      const q = 3 * c,
        r = rho[c],
        nu = mu[c] / r,
        n = Math.max(nt[c], 0),
        X = n / nu,
        f1 = X ** 3 / (X ** 3 + 357.911),
        f2 = 1 - X / (1 + X * f1),
        uu = Math.sqrt(
          A[q] ** 2 + A[q + 1] ** 2 + A[q + 2] ** 2 + B[q] ** 2 + B[q + 1] ** 2 + B[q + 2] ** 2 + C[q] ** 2 + C[q + 1] ** 2 + C[q + 2] ** 2,
        ),
        rd = (n * f1 + nu) / (Math.max(uu, 1e-10) * (kp * wd[c]) ** 2),
        F = (fd[c] = 1 - Math.tanh((8 * rd) ** 3));
      const psi = Math.sqrt(Math.min(100, (1 - (cb1 / (cw1 * kp * kp * 0.424)) * f2) / Math.max(f1, 1e-10))),
        d = wd[c] - F * Math.max(0, wd[c] - (psi > 0 ? psi : 1) * 0.65 * hm[c]),
        kd = (kp * d) ** 2; // psi removes the low-Reynolds terms once in eddy-resolving mode
      const s = Math.max(O[c] + (n / kd) * f2, 0.3 * O[c], 1e-12),
        R = Math.min(n / (s * kd), 10),
        g = R + 0.3 * (R ** 6 - R),
        fw = g * Math.pow(65 / (g ** 6 + 64), 1 / 6);
      gam[c] = (mu[c] + r * n) / sg;
      Su[c] = r * (cb1 * s * n + (cb2 / sg) * (Gn[q] ** 2 + Gn[q + 1] ** 2 + Gn[q + 2] ** 2));
      Sp[c] = (r * cw1 * fw * n) / d ** 2;
    }
    const inn = inflow(S);
    res.nut = S.scalar('nt', faceGamma(S, 1.5), i => inn(i) || S.kind[i] === WALL, ct.k, S.s_.methods.turb, t0, t1, t2, null, 0);
    for (let c = 0; c < nc; c++) {
      const X = (Math.max(nt[c], 0) * rho[c]) / mu[c],
        v = Math.min((mu[c] * X ** 4) / (X ** 3 + 357.911), 1e6 * mu[c]);
      mut[c] += ct.mut * (v - mut[c]);
    }
    S.applyBC();
  }

  /* ---- large-eddy models: Smagorinsky 1963 and its dynamic form (Germano et al. 1991, Lilly 1992) ---- */
  function smagStep(S) {
    const { nc } = S.m,
      { rho, mut, wd } = S;
    gradU(S);
    const St = S.strain(),
      Cs = num(S.s_.models.cs, 0.1);
    for (let c = 0; c < nc; c++) mut[c] = rho[c] * Math.min(KAPPA * wd[c], Cs * Math.pow(S.pV[c], 1 / S.D)) ** 2 * St[c];
    S.applyBC();
  }
  function testFilter(S, a) {
    const { nc, nInt, owner, neigh } = S.m,
      V = S.pV,
      o = new Float64Array(nc),
      w =
        S._tf ||
        (S._tf = (() => {
          const q = Float64Array.from(V);
          for (let f = 0; f < nInt; f++) {
            q[owner[f]] += V[neigh[f]];
            q[neigh[f]] += V[owner[f]];
          }
          return q;
        })());
    for (let c = 0; c < nc; c++) o[c] = V[c] * a[c];
    for (let f = 0; f < nInt; f++) {
      const p = owner[f],
        n = neigh[f];
      o[p] += V[n] * a[n];
      o[n] += V[p] * a[p];
    }
    for (let c = 0; c < nc; c++) o[c] /= w[c];
    return o;
  }
  function dynStep(S) {
    const { nc } = S.m,
      { rho, mut, u, v, w } = S;
    gradU(S);
    const St = Float64Array.from(S.strain()),
      A = S.gr.u,
      B = S.gr.v,
      C = S.gr.w,
      V = S.pV,
      D = S.D,
      U = [u, v, w],
      fil = a => testFilter(S, a),
      uf = U.map(fil),
      mk = fn => {
        const a = new Float64Array(nc);
        for (let c = 0; c < nc; c++) a[c] = fn(c);
        return a;
      };
    const I = [
        [0, 0],
        [1, 1],
        [2, 2],
        [0, 1],
        [0, 2],
        [1, 2],
      ],
      gr = [A, B, C],
      s = I.map(([i, j]) => mk(c => 0.5 * (gr[i][3 * c + j] + gr[j][3 * c + i]))),
      sf = s.map(fil),
      L = I.map(([i, j]) => {
        const q = fil(mk(c => U[i][c] * U[j][c]));
        return mk(c => q[c] - uf[i][c] * uf[j][c]);
      }),
      sm = s.map(a => fil(mk(c => St[c] * a[c]))),
      LM = new Float64Array(nc),
      MM = new Float64Array(nc);
    for (let c = 0; c < nc; c++) {
      const d2 = Math.pow(V[c], 2 / D),
        dh = Math.pow(S._tf[c], 2 / D);
      let q = 0;
      for (let k = 0; k < 6; k++) q += (k < 3 ? 1 : 2) * sf[k][c] ** 2;
      const Sh = Math.sqrt(2 * q),
        tr = (L[0][c] + L[1][c] + L[2][c]) / 3;
      for (let k = 0; k < 6; k++) {
        const M = 2 * (d2 * sm[k][c] - dh * Sh * sf[k][c]),
          l = L[k][c] - (k < 3 ? tr : 0),
          g = k < 3 ? 1 : 2;
        LM[c] += g * l * M;
        MM[c] += g * M * M;
      }
    }
    const a = fil(fil(LM)),
      b = fil(fil(MM)),
      out = arr(S, '_cs');
    for (let c = 0; c < nc; c++) {
      const q = Math.min(0.0529, Math.max(0, b[c] > 1e-60 ? a[c] / b[c] : 0));
      out[c] = Math.sqrt(q);
      mut[c] = rho[c] * q * Math.pow(V[c], 2 / D) * St[c];
    }
    S.applyBC();
  }

  /* ---- registration. The built-in models keep their own code unless one of the options below is switched on ---- */
  const opts = (S, kind) => ({ kind, layer: layered(S), kl: S.s_.models.prodLimit === 'kato-launder' });
  const builtin = (S, res, co) => {
    const x = S.xt;
    S.xt = null;
    try {
      S.turbulence(res, ...co);
    } finally {
      S.xt = x;
    }
  };
  const wrap = (family, run) => ({
    family,
    step(S, res, co) {
      const o = opts(S, S.s_.models.visc);
      if (o.layer || o.kl) run(S, res, co, o);
      else builtin(S, res, co);
    },
  });
  const none = () => {};
  MR.turb = Object.assign(MR.turb || {}, {
    ke: wrap('ke', keStep),
    rng: wrap('rng', keStep),
    sst: wrap('sst', kwStep),
    rke: { family: 'ke', step: (S, res, co) => keStep(S, res, co, opts(S, 'rke')), eddy: (S, al) => keEddy(S, al, opts(S, 'rke')) },
    kw: { family: 'sst', step: (S, res, co) => kwStep(S, res, co, opts(S, 'kw')), eddy: (S, al) => kwEddy(S, al, opts(S, 'kw')) },
    sstdes: { family: 'sst', step: (S, res, co) => kwStep(S, res, co, { ...opts(S, 'sst'), des: true }) },
    sades: { family: 'sa', step: (S, res, co) => saStep(S, res, co, {}) },
    smag: { family: 'les', step: smagStep, eddy: none },
    dsmag: { family: 'les', step: dynStep, eddy: none },
  });
  const turbExt = {
    boundary(S) {
      if (!S.turb) return;
      if (layered(S)) layerBoundary(S);
      S.zb.forEach((b, q) => {
        // inlet turbulence given by length scale, hydraulic diameter or direct values
        if (!b.turbBy || b.turbBy === 'ratio' || !/inlet|outlet|far/.test(b.type)) return;
        const E = S.ex[q],
          z = S.m.zones[q],
          nI = S.m.nInt;
        for (let f = z.start; f < z.start + z.count; f++) {
          const i = f - nI,
            kd = S.kind[i];
          if (!(kd === INLET || kd === FAR || S.md[f] < 0)) continue;
          const e = S.env(f),
            nu = S.mub[i] / S.rhob[i];
          let U = Math.hypot(S.ub[i], S.vb[i], S.wb[i]);
          if (kd === POUT || kd === PIN) U = Math.max(U, 0.5 * (S.Uref || 0));
          let t;
          if (b.turbBy === 'values') {
            const k = Math.max(E.kin ? E.kin(e) : 0, 1e-14),
              v = Math.max(E.ein ? E.ein(e) : 0, 1e-14);
            t = S.fam === 'sst' ? { k, omega: v, eps: 0 } : { k, eps: v, omega: 0 };
            t.nut = S.fam === 'sst' ? k / v : (CMU * k * k) / v;
          } else
            t = MR.inletTurbulence({
              U,
              TI: E.TI ? E.TI(e) : 5,
              L: b.turbBy === 'length' && E.Lt ? E.Lt(e) : undefined,
              Dh: b.turbBy === 'diameter' && E.Dh ? E.Dh(e) : undefined,
              nu,
            });
          S.kb[i] = Math.max(t.k, 1e-14);
          S.eb[i] = Math.max(S.fam === 'sst' ? t.omega : t.eps, 1e-14);
          S.ntb[i] = nuTilda(t.nut / nu) * nu;
        }
      });
    },
    init(S) {
      // start the interior from the same inlet values
      if (!S.turb) return;
      const q = S.zb.findIndex(b => /inlet|far/.test(b.type));
      if (q < 0) return;
      const b = S.zb[q];
      if (!b.turbBy || b.turbBy === 'ratio') return;
      const z = S.m.zones[q];
      let k = 0,
        e = 0,
        n = 0;
      for (let f = z.start; f < z.start + z.count; f++) {
        const i = f - S.m.nInt;
        k += S.kb[i] / z.count;
        e += S.eb[i] / z.count;
        n += S.ntb[i] / z.count;
      }
      S.k.fill(k);
      S.e.fill(e);
      S.nt.fill(n);
      if (S.fam !== 'les') S.eddy(1);
      S.applyBC();
    },
    field(S, name, set) {
      if (name === 'des-shielding' && S._fd) return set(c => S._fd[c]);
      if (name === 'smagorinsky-constant' && S._cs) return set(c => S._cs[c]);
      if (name === 'turbulence-intensity' && S.turb && S.fam !== 'sa' && S.fam !== 'les') {
        const U = S.s_.ref.U || 1;
        return set(c => (100 * Math.sqrt((2 / 3) * S.k[c])) / U);
      }
      if (name === 'turbulent-length-scale' && (keFam(S) || S.fam === 'sst'))
        return set(c => (keFam(S) ? (Math.pow(CMU, 0.75) * Math.pow(S.k[c], 1.5)) / S.e[c] : Math.sqrt(S.k[c]) / (Math.pow(CMU, 0.25) * S.e[c])));
    },
  };
  function nuTilda(r) {
    let X = r + 5;
    for (let i = 0; i < 40; i++) {
      const f = X ** 4 / (X ** 3 + 357.911) - r,
        d = (4 * X ** 3 * (X ** 3 + 357.911) - 3 * X ** 6) / (X ** 3 + 357.911) ** 2;
      X = Math.max(X - f / d, 1e-6);
    }
    return X;
  }
  MR.ext = MR.ext || [];
  MR.bcText = Object.assign(MR.bcText || {}, { turbBy: 1 }); // a choice, not a formula
  // named, so other files can tell them from an add-on they don't know, wherever they stand in the list
  props.id = 'material-models';
  turbExt.id = 'turbulence-models';
  MR.ext.push(props, turbExt);

  /* ================================================================== 4. everyday formulas (used by the page and the solver) */
  // turbulence at an inlet from intensity (percent) and one of: viscosity ratio mr, length scale L, hydraulic diameter Dh
  MR.inletTurbulence = function ({ U, TI = 5, mr, L, Dh, nu }) {
    const I = TI / 100,
      k = 1.5 * (U * I) ** 2;
    let eps, omega, nut;
    if (L === undefined && Dh !== undefined) L = 0.07 * Dh;
    if (L !== undefined) {
      eps = (Math.pow(CMU, 0.75) * Math.pow(k, 1.5)) / L;
      omega = Math.sqrt(k) / (Math.pow(CMU, 0.25) * L);
      nut = k / omega;
    } else {
      nut = (mr === undefined ? 10 : mr) * nu;
      omega = k / nut;
      eps = (CMU * k * k) / nut;
      L = Math.sqrt(k) / (Math.pow(CMU, 0.25) * omega);
    }
    return { k, eps, omega, nut, ratio: nut / nu, L, nuTilda: nu ? nuTilda(nut / nu) * nu : undefined };
  };
  MR.pipeIntensity = Re => 16 * Math.pow(Re, -1 / 8); // percent, core of fully developed pipe flow
  // skin friction: flat plate at its far end (White), or fully developed pipe or duct (Haaland, smooth)
  MR.skinFriction = (Re, kind = 'plate') =>
    kind === 'plate'
      ? Re < 5e5
        ? 0.664 / Math.sqrt(Re)
        : 0.455 / Math.log(0.06 * Re) ** 2
      : Re < 2300
        ? 16 / Re
        : Math.pow(-1.8 * Math.log10(6.9 / Re), -2) / 4;
  // first cell height for a target y+. L is the distance along the plate, or the hydraulic diameter for a pipe or duct
  MR.firstLayer = function ({ U, L, rho, mu, yplus = 1, kind = 'plate', growth = 1.2 }) {
    if (!(U > 0 && L > 0 && rho > 0 && mu > 0)) throw Error('Give a speed, a length, a density and a viscosity, all above zero.');
    const Re = (rho * U * L) / mu,
      cf = MR.skinFriction(Re, kind),
      ut = U * Math.sqrt(cf / 2),
      yc = (yplus * mu) / (rho * ut),
      delta = kind === 'plate' ? (Re < 5e5 ? (4.91 * L) / Math.sqrt(Re) : (0.37 * L) / Math.pow(Re, 0.2)) : L / 2;
    const first = 2 * yc,
      layers = Math.max(1, Math.ceil(growth > 1.0001 ? Math.log(1 + (delta * (growth - 1)) / first) / Math.log(growth) : delta / first));
    return { Re, cf, utau: ut, tauw: rho * ut * ut, centre: yc, first, delta, layers }; // centre: wall to cell centre; first: full height of the first cell
  };
  // the usual dimensionless groups for a case
  MR.numbers = function ({ U = 0, L = 1, rho, mu, cp, kt, beta = 0, dT = 0, g = 9.81, T = 300, M = 0 }) {
    const nu = mu / rho,
      o = { nu, Re: (U * L) / nu };
    if (cp && kt) {
      o.alpha = kt / (rho * cp);
      o.Pr = nu / o.alpha;
      o.Pe = o.Re * o.Pr;
    }
    if (M && cp) {
      const R = 8314.462 / M,
        ga = cp / (cp - R);
      o.a = Math.sqrt(ga * R * T);
      o.Mach = U / o.a;
    }
    if (beta && dT) {
      o.Gr = (Math.abs(g) * beta * Math.abs(dT) * L ** 3) / nu ** 2;
      if (o.Pr) o.Ra = o.Gr * o.Pr;
      if (U) o.Ri = o.Gr / o.Re ** 2;
    }
    if (U) o.Fr = U / Math.sqrt(Math.abs(g) * L);
    return o;
  };
  MR.caseNumbers = function (setup) {
    // same, read from a setup and its reference values
    const M = setup.material,
      r = setup.ref || {},
      T = [];
    for (const z in setup.bc || {}) {
      const b = setup.bc[z];
      if (((b.type === 'wall' && b.thermal === 'temp') || /inlet/.test(b.type)) && +b.T > 0) T.push(+b.T);
    }
    const g = setup.general ? Math.hypot(...setup.general.gravity) : 0,
      Tm = T.length ? T.reduce((a, b) => a + b, 0) / T.length : 300;
    return MR.numbers({
      U: +r.U,
      L: +r.L,
      rho: MR.property(M, 'rho', Tm) || M.rho,
      mu: MR.property(M, 'mu', Tm) || M.mu,
      cp: MR.property(M, 'cp', Tm),
      kt: MR.property(M, 'kt', Tm),
      beta: M.density === 'ideal-gas' ? 1 / Tm : +M.beta,
      dT: T.length ? Math.max(...T) - Math.min(...T) : 0,
      g,
      T: Tm,
      M: +M.M,
    });
  };

  /* ================================================================== 5. how it all appears on screen (see SPEC.md) */
  const F = (path, label, type, x) => ({ path, label, type, ...x });
  const isV =
      (...v) =>
      s =>
        v.includes(s.models.visc),
    heat = s => s.models.energy || s.material.density === 'ideal-gas',
    muIs =
      (...k) =>
      s =>
        s.models.visc !== 'inviscid' && k.includes(s.material.muModel),
    rheo = muIs('power-law', 'carreau', 'cross', 'herschel-bulkley'),
    keModels = isV('ke', 'rng', 'rke'),
    twoEq = isV('ke', 'rng', 'rke', 'sst', 'kw', 'sstdes'),
    modelled = s => !['laminar', 'inviscid', 'les', 'smag', 'dsmag'].includes(s.models.visc),
    byRatio = l => !l.turbBy || l.turbBy === 'ratio';
  const inletFields = [
    F('turbBy', 'Turbulence size set by', 'select', {
      def: 'ratio',
      options: [
        ['ratio', 'Viscosity ratio'],
        ['length', 'Length scale'],
        ['diameter', 'Hydraulic diameter'],
        ['values', 'k and ε or ω'],
      ],
      show: modelled,
    }),
    F('Lt', 'Length scale', 'expr', {
      unit: 'm',
      def: 0.01,
      help: 'Typical size of the large eddies.',
      show: (s, l) => modelled(s) && l.turbBy === 'length',
    }),
    F('Dh', 'Hydraulic diameter', 'expr', {
      unit: 'm',
      def: 0.1,
      help: 'Four times the flow area over the wetted perimeter. For a round pipe, its diameter. The eddy size is taken as 7% of it.',
      show: (s, l) => modelled(s) && l.turbBy === 'diameter',
    }),
    F('kin', 'Turbulent kinetic energy k', 'expr', { unit: 'm²/s²', def: 0.001, show: (s, l) => modelled(s) && l.turbBy === 'values' }),
    F('ein', 'Dissipation: ε for k-ε models, ω for k-ω models', 'expr', { def: 0.01, show: (s, l) => modelled(s) && l.turbBy === 'values' }),
  ];
  // terms the base search lists as missing or with outdated advice, now covered here
  const covered = ['Realizable k-epsilon', 'Standard k-omega', 'Detached eddy simulation', 'Hydraulic diameter', 'Power-law fluid', 'Wall function'];
  const table = 'Pairs of temperature in kelvin and value, such as 300 0.00085; 320 0.00058; 340 0.00042.',
    poly = 'Coefficients from the lowest power up: a0, a1, a2 gives a0 + a1·T + a2·T².';
  const law = (k, label, unit) => [
    F('material.' + k + 'Poly', label + ' coefficients', 'text', {
      help: poly,
      unit,
      show: s => (k === 'rho' ? s.material.density : s.material[k + 'Model']) === 'poly' && (k === 'rho' || k === 'mu' || heat(s)),
    }),
    F('material.' + k + 'Table', label + ' table', 'text', {
      help: table,
      unit,
      show: s => (k === 'rho' ? s.material.density : s.material[k + 'Model']) === 'table' && (k === 'rho' || k === 'mu' || heat(s)),
    }),
  ];
  const byT = [
    ['constant', 'Constant'],
    ['poly', 'Polynomial in temperature'],
    ['table', 'Table against temperature'],
    ['library', 'From the material library'],
  ];
  let patched = false;
  (MR.schemaExt = MR.schemaExt || []).push({
    panels: [
      {
        id: 'models',
        alias: ['turbulence model', 'realizable', 'k-omega', 'DES', 'near-wall treatment', 'viscous heating'],
        fields: [
          F('models.visc', 'Flow model', 'select', {
            options: [
              ['rke', 'k-ε, realizable'],
              ['kw', 'k-ω, Wilcox 2006'],
              ['sstdes', 'Detached eddy, SST'],
              ['sades', 'Detached eddy, Spalart–Allmaras'],
              ['smag', 'Large eddy (Smagorinsky)'],
              ['dsmag', 'Large eddy (dynamic Smagorinsky)'],
            ],
          }),
          F(
            '',
            'The safer k-ε choice for jets, swirl and separation: its eddy viscosity responds to the local strain. Wants y+ of about 30 to 300 unless you pick the two-layer wall treatment.',
            'note',
            { show: isV('rke') },
          ),
          F('', 'Good inside boundary layers and pipes. More sensitive than SST to the ω you give at the inlet.', 'note', { show: isV('kw') }),
          F(
            '',
            'Averages the flow near walls and resolves the large eddies away from them. Needs a 3D mesh, a transient run and small time steps. Central momentum differencing suits it best.',
            'note',
            { show: isV('sstdes', 'sades') },
          ),
          F(
            '',
            'Resolves the large eddies in time and models only the smallest. Needs a 3D mesh, a transient run and fine cells at the walls.',
            'note',
            { show: isV('smag', 'dsmag') },
          ),
          F('models.nearWall', 'Near the wall', 'select', {
            def: 'wall-function',
            options: [
              ['wall-function', 'Wall functions, y+ 30 to 300'],
              ['two-layer', 'Two layers, any y+'],
            ],
            help: 'Two layers works on fine and coarse wall meshes. Use it when the first cell is well below y+ 30.',
            show: keModels,
          }),
          F('models.prodLimit', 'Limit turbulence at stagnation points', 'select', {
            def: 'standard',
            options: [
              ['standard', 'Built-in limit only'],
              ['kato-launder', 'Kato–Launder'],
            ],
            help: 'Two-equation models make too much turbulence where flow hits a nose or an edge. Kato–Launder removes most of it.',
            show: twoEq,
          }),
          F('models.cs', 'Smagorinsky constant', 'number', { def: 0.1, min: 0, max: 0.3, step: 0.01, show: isV('smag') }),
          F('models.viscousHeating', 'Heat from friction', 'bool', {
            help: 'Matters for thick fluids and thin gaps, such as polymers and bearings.',
            show: s => heat(s) && s.models.visc !== 'inviscid',
          }),
        ],
      },
      {
        id: 'material',
        alias: ['non-Newtonian', 'Carreau', 'Herschel–Bulkley', 'temperature-dependent properties', 'material database'],
        fields: [
          F('material.density', 'Density', 'select', { options: byT.slice(1) }),
          F('material.muModel', 'Viscosity', 'select', {
            options: [['carreau', 'Carreau'], ['cross', 'Cross'], ['herschel-bulkley', 'Herschel–Bulkley (yield stress)'], ...byT.slice(1)],
          }),
          F('material.mu0', 'Viscosity at rest', 'number', { unit: 'Pa·s', def: 1, min: 0, show: muIs('carreau', 'cross') }),
          F('material.muInf', 'Viscosity at high shear', 'number', { unit: 'Pa·s', def: 0, min: 0, show: muIs('carreau', 'cross') }),
          F('material.lambda', 'Time constant', 'number', {
            unit: 's',
            def: 1,
            min: 0,
            help: 'Thinning starts near a shear rate of one over this.',
            show: muIs('carreau', 'cross'),
          }),
          F('material.a', 'Transition sharpness', 'number', { def: 2, min: 0.1, help: '2 gives the usual Carreau curve.', show: muIs('carreau') }),
          F('material.tau0', 'Yield stress', 'number', {
            unit: 'Pa',
            def: 0,
            min: 0,
            help: 'Below this stress the material barely moves.',
            show: muIs('herschel-bulkley'),
          }),
          F('material.K', 'Consistency', 'number', { unit: 'Pa·sⁿ', def: 1, min: 0, show: muIs('herschel-bulkley') }),
          F('material.n', 'Flow index', 'number', {
            def: 1,
            min: 0.05,
            max: 3,
            help: 'Below 1 thins when sheared, above 1 thickens.',
            show: rheo,
          }),
          F('material.m', 'Yield sharpness', 'number', {
            unit: 's',
            def: 200,
            min: 1,
            help: 'Higher follows the yield stress more closely but settles more slowly. Aim for 100 to 300 divided by a typical shear rate.',
            show: muIs('herschel-bulkley'),
          }),
          F('', 'Slow, thick flows settle quicker with the momentum factor under Solution Controls raised to about 0.9.', 'note', { show: rheo }),
          ...law('rho', 'Density', 'kg/m³'),
          ...law('mu', 'Viscosity', 'Pa·s'),
          F('material.cpModel', 'Specific heat law', 'select', { def: 'constant', options: byT, show: heat }),
          ...law('cp', 'Specific heat', 'J/kg·K'),
          F('material.ktModel', 'Conductivity law', 'select', { def: 'constant', options: byT, show: heat }),
          ...law('kt', 'Conductivity', 'W/m·K'),
          F('', 'Tables are held at their first and last values outside their range.', 'note', {
            show: s => [s.material.density, s.material.muModel, s.material.cpModel, s.material.ktModel].includes('table'),
          }),
        ],
      },
    ],
    get bc() {
      const S = MR.schema;
      if (S && !patched) {
        // the viscosity-ratio box only makes sense while the turbulence size is set by it; drop search entries that say a covered feature is missing
        patched = true;
        for (const t in S.bc)
          for (const f of S.bc[t])
            if (f.path === 'mr' && !f.byRatio) {
              const old = f.show;
              f.byRatio = true;
              f.show = (s, l, g) => byRatio(l || {}) && (!old || old(s, l, g));
            }
        // a constant value has no effect while a law is active, so its box steps aside
        const hide = {
          'material.rho': s => ['poly', 'table', 'library'].includes(s.material.density),
          'material.cp': s => (s.material.cpModel || 'constant') !== 'constant',
          'material.kt': s => (s.material.ktModel || 'constant') !== 'constant',
        };
        for (const p of S.panels)
          for (const f of p.fields || [])
            if (hide[f.path] && !f.lawful) {
              const old = f.show,
                off = hide[f.path];
              f.lawful = true;
              f.show = (s, l, g) => !off(s) && (!old || old(s, l, g));
            }
        S.search = S.search.filter(e => !covered.includes(e.term));
      }
      return Object.fromEntries(['velocity-inlet', 'mass-flow-inlet', 'pressure-inlet', 'pressure-outlet', 'far-field'].map(t => [t, inletFields]));
    },
    results: [
      {
        id: 'effective-viscosity',
        label: 'Effective viscosity',
        unit: 'Pa·s',
        group: 'Turbulence',
        show: s => !['laminar', 'inviscid'].includes(s.models.visc),
      },
      { id: 'turbulence-intensity', label: 'Turbulence intensity', unit: '%', group: 'Turbulence', show: twoEq },
      { id: 'turbulent-length-scale', label: 'Turbulent length scale', unit: 'm', group: 'Turbulence', show: twoEq },
      { id: 'des-shielding', label: 'Eddy-resolving region', unit: '', group: 'Turbulence', show: isV('sstdes', 'sades') },
      { id: 'smagorinsky-constant', label: 'Smagorinsky constant', unit: '', group: 'Turbulence', show: isV('dsmag') },
      { id: 'shear-stress', label: 'Shear stress in the fluid', unit: 'Pa', group: 'Material', show: s => s.models.visc !== 'inviscid' },
      { id: 'density', label: 'Density', unit: 'kg/m³', group: 'Material', show: s => ['poly', 'table', 'library'].includes(s.material.density) },
      {
        id: 'heat-capacity',
        label: 'Specific heat',
        unit: 'J/kg·K',
        group: 'Material',
        show: s => heat(s) && !!s.material.cpModel && s.material.cpModel !== 'constant',
      },
      {
        id: 'conductivity',
        label: 'Conductivity',
        unit: 'W/m·K',
        group: 'Material',
        show: s => heat(s) && !!s.material.ktModel && s.material.ktModel !== 'constant',
      },
    ],
    search: [
      { term: 'Realizable k-epsilon', go: 'models', field: 'models.visc', alias: ['realizable', 'realisable', 'rke', 'realizable ke'] },
      { term: 'Wilcox k-omega', go: 'models', field: 'models.visc', alias: ['k-omega standard', 'standard k-omega', 'wilcox', 'kw model', 'k-w'] },
      {
        term: 'Detached eddy simulation',
        go: 'models',
        field: 'models.visc',
        alias: ['DES', 'DDES', 'delayed DES', 'IDDES', 'hybrid RANS LES', 'detached eddy'],
      },
      {
        term: 'Smagorinsky model',
        go: 'models',
        field: 'models.visc',
        alias: ['smagorinsky-lilly', 'dynamic smagorinsky', 'germano', 'subgrid model', 'cs constant'],
      },
      {
        term: 'Wall functions',
        go: 'models',
        field: 'models.nearWall',
        alias: ['wall function', 'standard wall functions', 'scalable wall functions', 'near-wall treatment', 'near wall treatment'],
        note: 'k-ε models: choose the wall treatment here. SST, k-ω and Spalart–Allmaras adapt to the wall spacing by themselves.',
      },
      {
        term: 'Enhanced wall treatment',
        go: 'models',
        field: 'models.nearWall',
        alias: ['two-layer model', 'two layer', 'low-Re wall treatment', 'low Re', 'all y+'],
      },
      {
        term: 'Kato–Launder limiter',
        go: 'models',
        field: 'models.prodLimit',
        alias: ['kato launder', 'production limiter', 'stagnation point anomaly', 'turbulence at the leading edge'],
      },
      {
        term: 'Viscous heating',
        go: 'models',
        field: 'models.viscousHeating',
        alias: ['viscous dissipation', 'frictional heating', 'shear heating'],
      },
      {
        term: 'Hydraulic diameter',
        go: 'bcs',
        alias: ['intensity and hydraulic diameter', 'Dh'],
        note: 'Pick an inlet, then set the turbulence size by hydraulic diameter.',
      },
      {
        term: 'Turbulent length scale',
        go: 'bcs',
        alias: ['length scale', 'intensity and length scale', 'eddy size', 'mixing length at the inlet'],
        note: 'Pick an inlet, then set the turbulence size by length scale.',
      },
      {
        term: 'Inlet k and epsilon',
        go: 'bcs',
        alias: ['k and omega at inlet', 'specify k', 'inlet dissipation'],
        note: 'Pick an inlet, then set the turbulence size by k and ε or ω.',
      },
      {
        term: 'Non-Newtonian fluid',
        go: 'material',
        field: 'material.muModel',
        alias: ['shear thinning', 'shear thickening', 'polymer melt', 'slurry', 'paint', 'viscosity law', 'rheology'],
      },
      { term: 'Power-law fluid', go: 'material', field: 'material.muModel', alias: ['power law viscosity', 'ostwald-de waele', 'flow index'] },
      { term: 'Carreau model', go: 'material', field: 'material.muModel', alias: ['carreau', 'carreau-yasuda', 'blood viscosity'] },
      { term: 'Cross model', go: 'material', field: 'material.muModel', alias: ['cross viscosity'] },
      {
        term: 'Yield stress',
        go: 'material',
        field: 'material.muModel',
        alias: ['herschel-bulkley', 'bingham', 'bingham plastic', 'drilling mud', 'toothpaste', 'concrete flow'],
      },
      {
        term: 'Property tables',
        go: 'material',
        field: 'material.muModel',
        alias: [
          'piecewise linear',
          'piecewise-linear',
          'polynomial',
          'piecewise polynomial',
          'temperature-dependent properties',
          'variable properties',
        ],
      },
      {
        term: 'Water properties with temperature',
        go: 'material',
        alias: ['steam tables', 'IAPWS', 'hot water'],
        note: 'Choose “Water, varying with temperature” from the library.',
      },
    ],
    examples: [
      {
        id: 'artery',
        title: 'Blood through a narrowed artery',
        text: 'Blood gets thinner where it is sheared hardest. Watch its viscosity drop at the narrowing and recover downstream.',
        template: 'nozzle',
        params: { kind: 'axisymmetric', r1: 0.002, rt: 0.0012, r2: 0.002, L1: 0.006, L2: 0.018, nx: 130, ny: 24, bias: 3 },
        setup(s) {
          MR.applyMaterial(s, 'blood-carreau');
          Object.assign(s.bc.inlet, { U: '0.4*(1-(y/0.002)^2)' });
          Object.assign(s.ref, { rho: 1060, U: 0.2, A: 1.2566e-5, L: 0.004 });
          s.controls.u = 0.8;
        },
        run: { iter: 300 },
        view: { field: 'viscosity' },
      },
    ],
  });
})(typeof globalThis !== 'undefined' ? globalThis : self);
