/* Cribwork base: namespace, element tables, units, load values, small vector helpers.
   Loaded first everywhere: page, worker, Node tests. No DOM, no imports. */
(function () {
  'use strict';
  const TR = (globalThis.TR = globalThis.TR || {});
  TR.version = '0.1.0';

  /* ---------- element types ----------
     Node order is the same everywhere in the app. Corner nodes first, then mid-edge nodes in `edges` order.
     Solid faces list nodes so that the right-hand normal points OUT of the element.
     tet:   (x1-x0)x(x2-x0).(x3-x0) > 0
     wedge: (x1-x0)x(x2-x0).(x3-x0) > 0
     hex:   0-3 counter-clockwise seen from 4-7, 4 above 0
     pyr:   0-3 counter-clockwise seen from the apex 4
     2D and shells: counter-clockwise about +z / the shell normal */
  const E = (o) => o;
  TR.ET = {
    tet4: E({ dim: 3, npe: 4, nc: 4, order: 1, vtk: 10, edges: [[0, 1], [1, 2], [2, 0], [0, 3], [1, 3], [2, 3]], faces: [[0, 2, 1], [0, 1, 3], [1, 2, 3], [2, 0, 3]] }),
    tet10: E({ dim: 3, npe: 10, nc: 4, order: 2, vtk: 24, edges: [[0, 1], [1, 2], [2, 0], [0, 3], [1, 3], [2, 3]], faces: [[0, 2, 1, 6, 5, 4], [0, 1, 3, 4, 8, 7], [1, 2, 3, 5, 9, 8], [2, 0, 3, 6, 7, 9]] }),
    hex8: E({ dim: 3, npe: 8, nc: 8, order: 1, vtk: 12, edges: [[0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4], [0, 4], [1, 5], [2, 6], [3, 7]], faces: [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]] }),
    hex20: E({ dim: 3, npe: 20, nc: 8, order: 2, vtk: 25, edges: [[0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4], [0, 4], [1, 5], [2, 6], [3, 7]], faces: [[0, 3, 2, 1, 11, 10, 9, 8], [4, 5, 6, 7, 12, 13, 14, 15], [0, 1, 5, 4, 8, 17, 12, 16], [1, 2, 6, 5, 9, 18, 13, 17], [2, 3, 7, 6, 10, 19, 14, 18], [3, 0, 4, 7, 11, 16, 15, 19]] }),
    wedge6: E({ dim: 3, npe: 6, nc: 6, order: 1, vtk: 13, edges: [[0, 1], [1, 2], [2, 0], [3, 4], [4, 5], [5, 3], [0, 3], [1, 4], [2, 5]], faces: [[0, 2, 1], [3, 4, 5], [0, 1, 4, 3], [1, 2, 5, 4], [2, 0, 3, 5]] }),
    wedge15: E({ dim: 3, npe: 15, nc: 6, order: 2, vtk: 26, edges: [[0, 1], [1, 2], [2, 0], [3, 4], [4, 5], [5, 3], [0, 3], [1, 4], [2, 5]], faces: [[0, 2, 1, 8, 7, 6], [3, 4, 5, 9, 10, 11], [0, 1, 4, 3, 6, 13, 9, 12], [1, 2, 5, 4, 7, 14, 10, 13], [2, 0, 3, 5, 8, 12, 11, 14]] }),
    pyr5: E({ dim: 3, npe: 5, nc: 5, order: 1, vtk: 14, edges: [[0, 1], [1, 2], [2, 3], [3, 0], [0, 4], [1, 4], [2, 4], [3, 4]], faces: [[0, 3, 2, 1], [0, 1, 4], [1, 2, 4], [2, 3, 4], [3, 0, 4]] }),
    pyr13: E({ dim: 3, npe: 13, nc: 5, order: 2, vtk: 27, edges: [[0, 1], [1, 2], [2, 3], [3, 0], [0, 4], [1, 4], [2, 4], [3, 4]], faces: [[0, 3, 2, 1, 8, 7, 6, 5], [0, 1, 4, 5, 10, 9], [1, 2, 4, 6, 11, 10], [2, 3, 4, 7, 12, 11], [3, 0, 4, 8, 9, 12]] }),
    tri3: E({ dim: 2, npe: 3, nc: 3, order: 1, vtk: 5, edges: [[0, 1], [1, 2], [2, 0]], faces: [[0, 1], [1, 2], [2, 0]] }),
    tri6: E({ dim: 2, npe: 6, nc: 3, order: 2, vtk: 22, edges: [[0, 1], [1, 2], [2, 0]], faces: [[0, 1, 3], [1, 2, 4], [2, 0, 5]] }),
    quad4: E({ dim: 2, npe: 4, nc: 4, order: 1, vtk: 9, edges: [[0, 1], [1, 2], [2, 3], [3, 0]], faces: [[0, 1], [1, 2], [2, 3], [3, 0]] }),
    quad8: E({ dim: 2, npe: 8, nc: 4, order: 2, vtk: 23, edges: [[0, 1], [1, 2], [2, 3], [3, 0]], faces: [[0, 1, 4], [1, 2, 5], [2, 3, 6], [3, 0, 7]] }),
    shl3: E({ dim: 2, npe: 3, nc: 3, order: 1, vtk: 5, rot: true, shell: true, edges: [[0, 1], [1, 2], [2, 0]], faces: [[0, 1], [1, 2], [2, 0]] }),
    shl4: E({ dim: 2, npe: 4, nc: 4, order: 1, vtk: 9, rot: true, shell: true, edges: [[0, 1], [1, 2], [2, 3], [3, 0]], faces: [[0, 1], [1, 2], [2, 3], [3, 0]] }),
    beam2: E({ dim: 1, npe: 2, nc: 2, order: 1, vtk: 3, rot: true, beam: true, edges: [[0, 1]], faces: [] })
  };
  /* facet (boundary piece) types by node count: 2,3 for edges of 2D; 3,6 tri; 4,8 quad */
  TR.facetType = (n3d, n) => (n3d ? { 3: 'tri3', 6: 'tri6', 4: 'quad4', 8: 'quad8' } : { 2: 'line2', 3: 'line3' })[n];

  /* ---------- symmetric tensor order: xx yy zz xy yz xz ; engineering shear strain in strain vectors ---------- */

  /* ---------- units: everything inside the app is SI (m, kg, s, N, Pa, K, W). Angles are radians inside, degrees shown. ----------
     TR.Q[quantity][system] = [symbol, factor]  shown = SI * factor  (temperature also has an offset) */
  TR.unitSystems = [
    { id: 'mm', label: 'mm, N, MPa' },
    { id: 'm', label: 'm, N, Pa' },
    { id: 'in', label: 'in, lbf, psi' },
    { id: 'ft', label: 'ft, lbf, ksf' },
    { id: 'inksi', label: 'in, kip, ksi' }
  ];
  const lbf = 4.4482216152605, inch = 0.0254, ft = 0.3048, psi = lbf / (inch * inch), ksf = (1000 * lbf) / (ft * ft), lbm = 0.45359237, Btu = 1055.05585262;
  const q = (mm, m, i, f, k) => ({ mm, m, in: i, ft: f, inksi: k || i });
  TR.Q = {
    none: q(['', 1], ['', 1], ['', 1], ['', 1]),
    length: q(['mm', 1e3], ['m', 1], ['in', 1 / inch], ['ft', 1 / ft]),
    area: q(['mm²', 1e6], ['m²', 1], ['in²', inch ** -2], ['ft²', ft ** -2]),
    volume: q(['mm³', 1e9], ['m³', 1], ['in³', inch ** -3], ['ft³', ft ** -3]),
    inertia: q(['mm⁴', 1e12], ['m⁴', 1], ['in⁴', inch ** -4], ['ft⁴', ft ** -4]),
    angle: q(['°', 180 / Math.PI], ['°', 180 / Math.PI], ['°', 180 / Math.PI], ['°', 180 / Math.PI]),
    force: q(['N', 1], ['N', 1], ['lbf', 1 / lbf], ['lbf', 1 / lbf], ['kip', 1e-3 / lbf]),
    moment: q(['N·mm', 1e3], ['N·m', 1], ['lbf·in', 1 / (lbf * inch)], ['lbf·ft', 1 / (lbf * ft)], ['kip·in', 1e-3 / (lbf * inch)]),
    stress: q(['MPa', 1e-6], ['Pa', 1], ['psi', 1 / psi], ['ksf', 1 / ksf], ['ksi', 1e-3 / psi]),
    pressure: q(['MPa', 1e-6], ['Pa', 1], ['psi', 1 / psi], ['ksf', 1 / ksf], ['ksi', 1e-3 / psi]),
    linePressure: q(['N/mm', 1e-3], ['N/m', 1], ['lbf/in', inch / lbf], ['lbf/ft', ft / lbf], ['kip/in', (1e-3 * inch) / lbf]),
    stiffness: q(['N/mm', 1e-3], ['N/m', 1], ['lbf/in', inch / lbf], ['lbf/ft', ft / lbf], ['kip/in', (1e-3 * inch) / lbf]),
    rotStiffness: q(['N·mm/rad', 1e3], ['N·m/rad', 1], ['lbf·in/rad', 1 / (lbf * inch)], ['lbf·ft/rad', 1 / (lbf * ft)]),
    foundation: q(['N/mm³', 1e-9], ['N/m³', 1], ['lbf/in³', inch ** 3 / lbf], ['lbf/ft³', ft ** 3 / lbf]),
    mass: q(['kg', 1], ['kg', 1], ['lb', 1 / lbm], ['lb', 1 / lbm]),
    density: q(['kg/m³', 1], ['kg/m³', 1], ['lb/in³', inch ** 3 / lbm], ['lb/ft³', ft ** 3 / lbm]),
    accel: q(['mm/s²', 1e3], ['m/s²', 1], ['in/s²', 1 / inch], ['ft/s²', 1 / ft]),
    velocity: q(['mm/s', 1e3], ['m/s', 1], ['in/s', 1 / inch], ['ft/s', 1 / ft]),
    rotvel: q(['rpm', 30 / Math.PI], ['rad/s', 1], ['rpm', 30 / Math.PI], ['rpm', 30 / Math.PI]),
    time: q(['s', 1], ['s', 1], ['s', 1], ['s', 1]),
    freq: q(['Hz', 1], ['Hz', 1], ['Hz', 1], ['Hz', 1]),
    temp: { mm: ['°C', 1, -273.15], m: ['°C', 1, -273.15], in: ['°F', 1.8, -459.67], ft: ['°F', 1.8, -459.67], inksi: ['°F', 1.8, -459.67] }, // shown = K*f + offset
    dtemp: q(['°C', 1], ['°C', 1], ['°F', 1.8], ['°F', 1.8]),
    cte: q(['1/°C', 1], ['1/°C', 1], ['1/°F', 1 / 1.8], ['1/°F', 1 / 1.8]),
    conductivity: q(['W/m·°C', 1], ['W/m·°C', 1], ['Btu/hr·ft·°F', 0.5777893], ['Btu/hr·ft·°F', 0.5777893]),
    specificHeat: q(['J/kg·°C', 1], ['J/kg·°C', 1], ['Btu/lb·°F', lbm / (Btu * 1.8)], ['Btu/lb·°F', lbm / (Btu * 1.8)]),
    filmCoef: q(['W/m²·°C', 1], ['W/m²·°C', 1], ['Btu/hr·ft²·°F', 0.1761102], ['Btu/hr·ft²·°F', 0.1761102]),
    heatFlux: q(['W/mm²', 1e-6], ['W/m²', 1], ['Btu/hr·ft²', 0.3169983], ['Btu/hr·ft²', 0.3169983]),
    heatFlow: q(['W', 1], ['W', 1], ['Btu/hr', 3.412142], ['Btu/hr', 3.412142]),
    heatGen: q(['W/mm³', 1e-9], ['W/m³', 1], ['Btu/hr·ft³', 0.09662109], ['Btu/hr·ft³', 0.09662109]),
    energy: q(['mJ', 1e3], ['J', 1], ['lbf·in', 1 / (lbf * inch)], ['lbf·ft', 1 / (lbf * ft)]),
    energyDensity: q(['mJ/mm³', 1e-6], ['J/m³', 1], ['psi', 1 / psi], ['ksf', 1 / ksf]),
    psdG: q(['g²/Hz', 1], ['g²/Hz', 1], ['g²/Hz', 1], ['g²/Hz', 1]),
    g: q(['g', 1], ['g', 1], ['g', 1], ['g', 1]),
    strain: q(['mm/mm', 1], ['m/m', 1], ['in/in', 1], ['ft/ft', 1]),
    cycles: q(['cycles', 1], ['cycles', 1], ['cycles', 1], ['cycles', 1]),
    percent: q(['%', 100], ['%', 100], ['%', 100], ['%', 100])
  };
  TR.unit = (quantity, sys) => (TR.Q[quantity] || TR.Q.none)[sys] || TR.Q.none.mm;
  TR.toShown = (v, quantity, sys) => { const u = TR.unit(quantity, sys); return v * u[1] + (u[2] || 0); };
  TR.fromShown = (v, quantity, sys) => { const u = TR.unit(quantity, sys); return (v - (u[2] || 0)) / u[1]; };
  TR.g0 = 9.80665;
  TR.sigmaSB = 5.670374419e-8;

  /* ---------- load values ----------
     A value in the document is one of
       12.5                                  constant (SI)
       { tab: [[t, v], ...] }                table against time (or frequency in a harmonic run), linear between rows, held flat outside
       { fn: '1e6*sin(2*pi*x)*time' }        function of x, y, z, time (alias t), freq, temp; metres/seconds/kelvin in, SI out
     TR.val(v, t, x, y, z) evaluates it. A plain constant in a static or transient run ramps or steps per analysis settings; that is the solver's job. */
  /* Formulas are parsed here and turned into closures. Nothing is ever handed to eval, so a formula in someone else's project file can only do arithmetic. */
  const cache = new Map();
  const FN = { sin: Math.sin, cos: Math.cos, tan: Math.tan, asin: Math.asin, acos: Math.acos, atan: Math.atan, atan2: Math.atan2, sinh: Math.sinh, cosh: Math.cosh, tanh: Math.tanh, exp: Math.exp, log: Math.log, ln: Math.log, log10: Math.log10, sqrt: Math.sqrt, abs: Math.abs, min: Math.min, max: Math.max, pow: Math.pow, sign: Math.sign, floor: Math.floor, ceil: Math.ceil, round: Math.round, step: (a) => (a >= 0 ? 1 : 0) };
  const ARITY = { atan2: 2, pow: 2, min: 0, max: 0 }; // 0 = any number, others take one
  const VARS = { x: 0, y: 1, z: 2, t: 3, time: 3, freq: 4, temp: 5 };
  const BIN = [['||'], ['&&'], ['==', '!=', '===', '!=='], ['<', '>', '<=', '>='], ['+', '-'], ['*', '/', '%']];
  const OP = {
    '||': (a, b) => (v) => (a(v) || b(v) ? 1 : 0), '&&': (a, b) => (v) => (a(v) && b(v) ? 1 : 0), '==': (a, b) => (v) => (a(v) === b(v) ? 1 : 0), '!=': (a, b) => (v) => (a(v) !== b(v) ? 1 : 0),
    '<': (a, b) => (v) => (a(v) < b(v) ? 1 : 0), '>': (a, b) => (v) => (a(v) > b(v) ? 1 : 0), '<=': (a, b) => (v) => (a(v) <= b(v) ? 1 : 0), '>=': (a, b) => (v) => (a(v) >= b(v) ? 1 : 0),
    '+': (a, b) => (v) => a(v) + b(v), '-': (a, b) => (v) => a(v) - b(v), '*': (a, b) => (v) => a(v) * b(v), '/': (a, b) => (v) => a(v) / b(v), '%': (a, b) => (v) => a(v) % b(v)
  };
  OP['==='] = OP['==']; OP['!=='] = OP['!='];
  TR.compileFn = function (src, extra) {
    const key = src + '|' + (extra ? extra.join() : '');
    let f = cache.get(key);
    if (f) return f;
    const s = String(src), tok = [], re = /\s+|(\d+\.?\d*(?:[eE][+-]?\d+)?|\.\d+(?:[eE][+-]?\d+)?)|([A-Za-z_]\w*)|(\*\*|===|!==|==|!=|<=|>=|&&|\|\||[-+*\/%^(),?:<>!])/y;
    let i = 0, m, p = 0;
    while (i < s.length) {
      re.lastIndex = i; m = re.exec(s);
      if (!m) throw Error(s[i] === '=' ? 'A formula can’t contain a single “=”.' : 'That formula has a character it can’t use: ' + s[i]);
      i = re.lastIndex;
      if (m[1] !== undefined) tok.push({ n: +m[1] }); else if (m[2]) tok.push({ w: m[2] }); else if (m[3]) tok.push({ o: m[3] === '**' ? '^' : m[3] });
    }
    const is = (o) => tok[p] && tok[p].o === o, eat = (o) => is(o) && ++p, need = (o) => { if (!eat(o)) throw Error('The formula is missing a “' + o + '”.'); };
    const choice = () => { const c = level(0); if (!eat('?')) return c; const a = choice(); need(':'); const b = choice(); return (v) => (c(v) ? a(v) : b(v)); };
    const level = (k) => { if (k === BIN.length) return unary(); let a = level(k + 1); while (tok[p] && BIN[k].includes(tok[p].o)) { const o = tok[p++].o; a = OP[o](a, level(k + 1)); } return a; };
    const unary = () => { if (eat('-')) { const a = unary(); return (v) => -a(v); } if (eat('+')) return unary(); if (eat('!')) { const a = unary(); return (v) => (a(v) ? 0 : 1); } return power(); }; // -2^2 is -4
    const power = () => { const a = atom(); if (!eat('^')) return a; const b = unary(); return (v) => Math.pow(a(v), b(v)); };
    const atom = () => {
      const q = tok[p++];
      if (!q) throw Error('That formula isn’t complete.');
      if (q.n !== undefined) return () => q.n;
      if (q.o === '(') { const a = choice(); need(')'); return a; }
      if (!q.w) throw Error('The formula has “' + q.o + '” where a number should be.');
      if (is('(')) {
        const args = []; p++;
        if (!eat(')')) { do args.push(choice()); while (eat(',')); need(')'); }
        const w = q.w, g = Object.prototype.hasOwnProperty.call(FN, w) && FN[w], want = w === 'if' ? 3 : ARITY[w] === undefined ? 1 : ARITY[w];
        if (!g && w !== 'if') throw Error('“' + w + '” isn’t a function a formula can use here.');
        if (want ? args.length !== want : !args.length) throw Error('“' + w + '” needs ' + (want || 'at least one') + (want === 1 || !want ? ' value.' : ' values.'));
        const [a, b, c] = args;
        if (w === 'if') return (v) => (a(v) ? b(v) : c(v));
        return args.length === 1 ? (v) => g(a(v)) : args.length === 2 ? (v) => g(a(v), b(v)) : (v) => g(...args.map((r) => r(v)));
      }
      const at = extra ? extra.indexOf(q.w) : -1;
      if (at >= 0) return (v) => +v[6 + at] || 0;
      if (Object.prototype.hasOwnProperty.call(VARS, q.w)) { const j = VARS[q.w]; return (v) => +v[j] || 0; }
      if (q.w === 'pi') return () => Math.PI;
      if (q.w === 'e') return () => Math.E;
      throw Error('“' + q.w + '” isn’t something a formula can use here.');
    };
    const run = tok.length ? choice() : () => 0;
    if (p < tok.length) throw Error('The formula has something extra after “' + s.slice(0, 40) + '”.');
    f = (...v) => run(v);
    cache.set(key, f);
    return f;
  };
  TR.tab = function (tab, t) {
    const n = tab.length;
    if (!n) return 0;
    if (t <= tab[0][0]) return tab[0][1];
    if (t >= tab[n - 1][0]) return tab[n - 1][1];
    let a = 0, b = n - 1;
    while (b - a > 1) { const m = (a + b) >> 1; if (tab[m][0] <= t) a = m; else b = m; }
    const [t0, v0] = tab[a], [t1, v1] = tab[b];
    return t1 === t0 ? v1 : v0 + ((v1 - v0) * (t - t0)) / (t1 - t0);
  };
  TR.val = function (v, t, x, y, z, freq, temp) {
    if (v == null || v === '') return 0;
    if (typeof v === 'number') return v;
    if (v.tab) return TR.tab(v.tab, freq != null ? freq : t);
    if (v.fn != null) return TR.compileFn(v.fn)(x || 0, y || 0, z || 0, t || 0, freq || 0, temp || 0);
    return +v || 0;
  };
  TR.isConst = (v) => v == null || typeof v === 'number';
  TR.isSpatial = (v) => !!(v && v.fn != null && /\b[xyz]\b/.test(v.fn));

  /* ---------- vectors ---------- */
  TR.v3 = {
    add: (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
    sub: (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
    mul: (a, s) => [a[0] * s, a[1] * s, a[2] * s],
    dot: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
    cross: (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
    len: (a) => Math.hypot(a[0], a[1], a[2]),
    unit: (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; },
    /* any unit vector square to n */
    perp: (n) => { const a = Math.abs(n[0]) < 0.8 ? [1, 0, 0] : [0, 1, 0]; const c = TR.v3.cross(n, a), l = Math.hypot(c[0], c[1], c[2]) || 1; return [c[0] / l, c[1] / l, c[2] / l]; }
  };
  /* rotation matrix (row-major 9) from XYZ Euler angles in radians, R = Rz*Ry*Rx */
  TR.rot = function (rx, ry, rz) {
    const a = Math.cos(rx), b = Math.sin(rx), c = Math.cos(ry), d = Math.sin(ry), e = Math.cos(rz), f = Math.sin(rz);
    return [c * e, b * d * e - a * f, a * d * e + b * f, c * f, b * d * f + a * e, a * d * f - b * e, -d, b * c, a * c];
  };
  TR.mv = (R, p) => [R[0] * p[0] + R[1] * p[1] + R[2] * p[2], R[3] * p[0] + R[4] * p[1] + R[5] * p[2], R[6] * p[0] + R[7] * p[1] + R[8] * p[2]];

  /* plain errors the user can act on */
  TR.fail = function (text, hint) { const e = Error(text); e.plain = true; if (hint) e.hint = hint; throw e; };
  TR.uid = (() => { let n = 0; return (p) => (p || 'o') + (Date.now() % 1e8).toString(36) + (n++).toString(36); })();
})();
