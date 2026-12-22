/* Rillwork units: reads numbers with any reasonable unit, and shows results in the units a person prefers.
   Settings and the engine stay in the unit each field is stored in (SI, plus degrees and percent); only text on screen changes.
   Conversion factors are built from exact definitions as given in NIST Special Publication 811 (2008), Appendix B,
   and the International Yard and Pound: 1 in = 25.4 mm, 1 lb = 0.45359237 kg, standard gravity 9.80665 m/s2,
   International Table Btu, conventional millimetre of mercury and of water.
   No DOM code: the page and the worker both load this file. */
(function (G) {
  'use strict';
  const MR = (G.MR = G.MR || {});
  const PI = Math.PI;

  /* ---------- unit table ----------
     dimensions: [length, mass, time, temperature, angle, amount, current] */
  const D = (L = 0, M = 0, T = 0, K = 0, A = 0, N = 0, I = 0) => [L, M, T, K, A, N, I];
  const G0 = 9.80665,
    IN = 0.0254,
    FT = 0.3048,
    LB = 0.45359237,
    LBF = LB * G0,
    PSI = LBF / (IN * IN),
    BTU = (4.1868 * 1000 * LB * 5) / 9,
    GAL = 231 * IN ** 3,
    HG = 133.322387415, // pascals in a conventional millimetre of mercury
    FTLBF = FT * LBF;
  const dim = {
    one: D(),
    L: D(1),
    A: D(2),
    V: D(3),
    M: D(0, 1),
    T: D(0, 0, 1),
    K: D(0, 0, 0, 1),
    ang: D(0, 0, 0, 0, 1),
    mol: D(0, 0, 0, 0, 0, 1),
    amp: D(0, 0, 0, 0, 0, 0, 1),
    volt: D(2, 1, -3, 0, 0, 0, -1),
    F: D(1, 1, -2),
    P: D(-1, 1, -2),
    E: D(2, 1, -2),
    W: D(2, 1, -3),
    vel: D(1, 0, -1),
    acc: D(1, 0, -2),
    Q: D(3, 0, -1),
    mu: D(-1, 1, -1),
    nu: D(2, 0, -1),
    om: D(0, 0, -1, 0, 1),
    hz: D(0, 0, -1),
  };
  // names -> meanings; the first meaning is the usual one, later ones are used when only they fit the field
  const table = new Map(),
    lower = new Map();
  const PRE = { G: 1e9, M: 1e6, k: 1e3, h: 100, da: 10, d: 0.1, c: 0.01, m: 1e-3, u: 1e-6, μ: 1e-6, n: 1e-9, p: 1e-12 };
  const LONG = { giga: 1e9, mega: 1e6, kilo: 1e3, hecto: 100, deca: 10, deci: 0.1, centi: 0.01, milli: 1e-3, micro: 1e-6, nano: 1e-9, pico: 1e-12 };
  const SHORT = {
    giga: 'G',
    mega: 'M',
    kilo: 'k',
    hecto: 'h',
    deca: 'da',
    deci: 'd',
    centi: 'c',
    milli: 'm',
    micro: 'µ',
    nano: 'n',
    pico: 'p',
    u: 'µ',
    μ: 'µ',
  };
  const put = (name, m) => {
    const list = table.get(name);
    if (list) list.push(m);
    else table.set(name, [m]);
    const l = name.toLowerCase();
    if (!lower.has(l)) lower.set(l, []);
    if (!lower.get(l).includes(name)) lower.get(l).push(name);
  };
  const prefixed = [];
  // def('names ...', dimension, factor, {pre:'k m', long:'meter', off, cyc, note})
  function def(names, d, k, o = {}) {
    const id = names.split(' ')[0], // one name for every spelling
      m = { id: o.id || id, d, k, off: o.off, abs: o.abs, diff: o.diff, cyc: o.cyc, std: o.std };
    names.split(' ').forEach(n => put(n, m));
    if (o.pre) prefixed.push([id, m, o.pre.split(' '), PRE]);
    if (o.long)
      o.long.split(' ').forEach(n => {
        put(n, m);
        prefixed.push([n, m, Object.keys(LONG), LONG]);
      });
  }
  def('m', dim.L, 1, { pre: 'k d c m u μ n', long: 'meter metre' });
  def('in inch inches " inchs', dim.L, IN);
  def("ft foot feet '", dim.L, FT);
  def('yd yard yards', dim.L, 3 * FT);
  def('mi mile miles', dim.L, 5280 * FT);
  def('nmi NM', dim.L, 1852);
  def('mil thou', dim.L, IN / 1000);
  def('micron', dim.L, 1e-6);
  def('Å angstrom', dim.L, 1e-10);
  def('acre', dim.A, 43560 * FT * FT);
  def('ha hectare', dim.A, 1e4);
  def('L l', dim.V, 1e-3, { pre: 'd c m u μ', long: 'liter litre' });
  put('ml', { id: 'mL', d: dim.V, k: 1e-6 });
  def('cc ccm', dim.V, 1e-6);
  def('gal gallon', dim.V, GAL);
  def('impgal ukgal', dim.V, 4.54609e-3);
  def('qt quart', dim.V, GAL / 4);
  def('floz', dim.V, GAL / 128);
  def('bbl barrel', dim.V, 42 * GAL);
  def('g', dim.M, 1e-3, { pre: 'k m u μ', long: 'gram gramme' });
  put('g', { id: 'gn', d: dim.acc, k: G0, alt: 1 }); // 1 g as an acceleration
  def('gn G g0 gee', dim.acc, G0);
  def('t tonne', dim.M, 1000);
  def('lb lbs lbm pound', dim.M, LB);
  for (const n of ['lb', 'lbs', 'pound']) put(n, { id: 'lbf', d: dim.F, k: LBF, alt: 1 }); // everyday "pounds" for a force
  def('oz ounce', dim.M, LB / 16);
  put('oz', { id: 'ozf', d: dim.F, k: LBF / 16, alt: 1 });
  def('gr grain', dim.M, LB / 7000);
  def('slug', dim.M, LBF / FT);
  def('ton', dim.M, 2000 * LB);
  put('ton', { id: 'TR', d: dim.W, k: (12000 * BTU) / 3600, alt: 1 }); // tons of cooling
  put('ton', { id: 'tonf', d: dim.F, k: 2000 * LBF, alt: 1 });
  def('longton', dim.M, 2240 * LB);
  def('s sec secs', dim.T, 1, { pre: 'm u μ n', long: 'second' });
  def('min mins minute', dim.T, 60);
  def('h hr hrs hour', dim.T, 3600);
  def('d day', dim.T, 86400);
  def('wk week', dim.T, 7 * 86400);
  def('yr year', dim.T, 365.25 * 86400);
  def('K kelvin degK', dim.K, 1, { off: 0, abs: 1 });
  def('degC C celsius centigrade', dim.K, 1, { off: 273.15, abs: 1 });
  def('degF F fahrenheit', dim.K, 5 / 9, { off: (459.67 * 5) / 9, abs: 1 });
  def('degR R rankine', dim.K, 5 / 9, { off: 0, abs: 1 });
  def('ΔK deltaK', dim.K, 1, { diff: 1 });
  def('ΔC deltaC', dim.K, 1, { diff: 1, id: 'Δ°C' });
  def('ΔF deltaF', dim.K, 5 / 9, { diff: 1, id: 'Δ°F' });
  def('ΔR deltaR', dim.K, 5 / 9, { diff: 1, id: 'Δ°R' });
  def('rad', dim.ang, 1, { pre: 'm', long: 'radian' });
  def('deg degree °', dim.ang, PI / 180);
  def('gon grad', dim.ang, PI / 200);
  def('arcmin', dim.ang, PI / 10800);
  def('arcsec', dim.ang, PI / 648000);
  def('rev turn revolution cycle', dim.ang, 2 * PI);
  def('mol', dim.mol, 1, { pre: 'k m', long: 'mole' });
  def('lbmol', dim.mol, 1000 * LB);
  def('A amp ampere', dim.amp, 1, { pre: 'm k' });
  def('V volt', dim.volt, 1, { pre: 'm k' });
  def('N', dim.F, 1, { pre: 'M k da m u μ', long: 'newton' });
  def('lbf', dim.F, LBF);
  def('ozf', dim.F, LBF / 16);
  def('kgf kp', dim.F, G0);
  def('dyn dyne', dim.F, 1e-5);
  def('pdl poundal', dim.F, LB * FT);
  def('kip', dim.F, 1000 * LBF);
  def('tonf', dim.F, 2000 * LBF);
  def('Pa', dim.P, 1, { pre: 'G M k h d m u μ', long: 'pascal' });
  def('bar', dim.P, 1e5, { pre: 'k m u μ' });
  def('psi', dim.P, PSI);
  def('ksi', dim.P, 1000 * PSI);
  def('psf', dim.P, LBF / (FT * FT));
  for (const [n, k] of [
    ['psi', PSI],
    ['bar', 1e5],
    ['kPa', 1e3],
    ['Pa', 1],
  ]) {
    put(n + 'g', { id: n, d: dim.P, k, note: 'gauge' });
    put(n + 'a', { id: n, d: dim.P, k, note: 'absolute' });
  }
  def('atm atmosphere', dim.P, 101325);
  def('at', dim.P, 98066.5);
  def('torr', dim.P, 101325 / 760, { pre: 'm' });
  def('mmHg', dim.P, HG);
  def('cmHg', dim.P, 10 * HG);
  def('inHg', dim.P, 25.4 * HG);
  def('mmWater', dim.P, G0);
  def('cmWater', dim.P, 10 * G0);
  def('mWater', dim.P, 1000 * G0);
  def('inWater', dim.P, 25.4 * G0);
  def('ftWater', dim.P, 304.8 * G0);
  def('Nm', dim.E, 1, { pre: 'k m M' });
  def('ftlb ftlbs ftlbf lbft lbfft', dim.E, FTLBF);
  def('inlb inlbs inlbf lbin lbfin', dim.E, FTLBF / 12);
  def('J', dim.E, 1, { pre: 'G M k m u μ', long: 'joule' });
  def('Wh', dim.E, 3600, { pre: 'G M k' });
  def('cal', dim.E, 4.184, { pre: 'k', long: 'calorie' });
  def('Cal', dim.E, 4184);
  def('calIT', dim.E, 4.1868, { pre: 'k' });
  def('BTU Btu btu', dim.E, BTU);
  def('MMBTU MMBtu', dim.E, 1e6 * BTU);
  def('therm', dim.E, 1.054804e8);
  def('erg', dim.E, 1e-7);
  def('eV', dim.E, 1.602176634e-19, { pre: 'M k' });
  def('W', dim.W, 1, { pre: 'G M k m u μ', long: 'watt' });
  def('hp horsepower', dim.W, 550 * FTLBF);
  def('PS', dim.W, 75 * G0);
  def('BTUh Btuh btuh BTUH', dim.W, BTU / 3600, { id: 'BTU/h' });
  def('MBH', dim.W, (1000 * BTU) / 3600);
  def('TR tonref', dim.W, (12000 * BTU) / 3600);
  def('Hz', dim.hz, 1, { pre: 'G M k m', long: 'hertz', cyc: 1 });
  def('rpm RPM', dim.om, (2 * PI) / 60);
  def('rps', dim.om, 2 * PI);
  def('mph', dim.vel, (5280 * FT) / 3600);
  def('kph kmh kmph', dim.vel, 1 / 3.6, { id: 'km/h' });
  def('mps', dim.vel, 1, { id: 'm/s' });
  def('kn knot kt kts', dim.vel, 1852 / 3600);
  def('fps', dim.vel, FT);
  def('fpm', dim.vel, FT / 60);
  def('cfm acfm', dim.Q, FT ** 3 / 60);
  def('cfs cusec', dim.Q, FT ** 3);
  def('cfh', dim.Q, FT ** 3 / 3600);
  def('gpm', dim.Q, GAL / 60);
  def('gph', dim.Q, GAL / 3600);
  def('gpd', dim.Q, GAL / 86400);
  def('mgd MGD', dim.Q, (1e6 * GAL) / 86400);
  def('lpm LPM', dim.Q, 1e-3 / 60);
  def('lps LPS', dim.Q, 1e-3);
  def('cmh CMH', dim.Q, 1 / 3600);
  def('scfm sccm slpm slm scfh sccs SLPM', dim.Q, NaN, { std: 1 });
  def('P poise', dim.mu, 0.1, { pre: 'c m u μ', long: 'poise' });
  def('Pas', dim.mu, 1, { pre: 'm u μ' });
  def('reyn', dim.mu, PSI);
  def('St stoke stokes', dim.nu, 1e-4, { pre: 'c m' });
  put('centistokes', { id: 'cSt', d: dim.nu, k: 1e-6 });
  put('centistoke', { id: 'cSt', d: dim.nu, k: 1e-6 });
  def('darcy', dim.A, 1e-11 / 10.1325, { pre: 'm', long: 'darcy' });
  def('%', dim.one, 0.01);
  def('percent pct', dim.one, 0.01);
  def('‰', dim.one, 1e-3);
  def('ppm', dim.one, 1e-6);
  def('ppb', dim.one, 1e-9);
  def('×', dim.one, 1);
  for (const [n, m, ps, P] of prefixed)
    for (const p of ps)
      if (!table.has(p + n) || (P === LONG && !table.get(p + n).includes(m))) put(p + n, { ...m, id: (SHORT[p] || p) + m.id, k: m.k * P[p] });

  /* ---------- reading unit text ---------- */
  class UnitError extends Error {}
  const fail = msg => {
    throw new UnitError(msg);
  };
  const VULGAR = {
    '½': '1/2',
    '¼': '1/4',
    '¾': '3/4',
    '⅓': '1/3',
    '⅔': '2/3',
    '⅛': '1/8',
    '⅜': '3/8',
    '⅝': '5/8',
    '⅞': '7/8',
    '⅕': '1/5',
    '⅙': '1/6',
  };
  const SUP = { '⁰': '0', '¹': '1', '²': '2', '³': '3', '⁴': '4', '⁵': '5', '⁶': '6', '⁷': '7', '⁸': '8', '⁹': '9', '⁻': '-', '⁺': '+' };
  // one spelling for everything that has several
  function tidy(s) {
    s = String(s)
      .replace(/[½¼¾⅓⅔⅛⅜⅝⅞⅕⅙]/g, c => ' ' + VULGAR[c])
      .replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹⁻⁺]+/g, e => '^' + [...e].map(c => SUP[c]).join(''))
      .replace(/^(\s*[-+−]?\s*(?:\d+\.?\d*|\.\d+))\s*[x×*·]\s*10\s*(?:\^|\*\*)\s*\(?([-+−]?\d+)\)?/, '$1e$2')
      .replace(/₂/g, '2')
      .replace(/℃/g, '°C')
      .replace(/℉/g, '°F')
      .replace(/[−–—‐‑]/g, '-')
      .replace(/[µ]/g, 'μ')
      .replace(/Å/g, 'Å')
      .replace(/[″“”]|''/g, '"')
      .replace(/[′’‘]/g, "'")
      .replace(/[·⋅∙•]/g, '*')
      .replace(/[\u00a0\u2000-\u200a\u202f]/g, ' ')
      .replace(/\u2044/g, '/');
    return s.replace(/e−/g, 'e-').trim();
  }
  // spelled-out and spaced forms of unit names
  function words(s) {
    return s
      .replace(/(?:°|\bdeg(?:rees?)?\.?)\s*(c|f|r|k)(?![A-Za-z])/gi, (_, a) => ' deg' + a.toUpperCase())
      .replace(/\bdeg(?:rees?)?\.?\s*(celsius|centigrade|fahrenheit|rankine|kelvin)\b/gi, ' $1')
      .replace(/(?:Δ|\bdelta)\s*deg/g, 'Δ')
      .replace(
        /(?:\b(in|inch|inches|mm|cm|m|ft|feet)\.?|")\s*(?:of\s+)?(?:H2O|water|w\.?\s?[cg]\.?|aq)(?![A-Za-z0-9])/gi,
        (_, a) =>
          ' ' +
          (a || 'in')
            .toLowerCase()
            .replace(/inch(es)?/, 'in')
            .replace('feet', 'ft') +
          'Water',
      )
      .replace(/\biwc\b/gi, 'inWater')
      .replace(/\b(in|inch|inches|mm|cm)\.?\s*(?:of\s+)?(?:Hg|mercury)\b/gi, (_, a) => ' ' + a.toLowerCase().replace(/inch(es)?/, 'in') + 'Hg')
      .replace(/\bfl\.?\s*oz\.?/gi, 'floz')
      .replace(/\b(?:imp(?:erial)?|uk)\.?\s*gal(?:lons?)?\b/gi, 'impgal')
      .replace(/\btons?\s+(?:of\s+)?(?:refrigeration|cooling|ref)\b/gi, 'tonref')
      .replace(/\b(?:nautical\s+miles?)\b/gi, 'nmi')
      .replace(/\s+squared\b/gi, '^2')
      .replace(/\s+cubed\b/gi, '^3')
      .replace(/\b(?:square|sq)\b\.?\s*([A-Za-z]+)\.?/gi, '$1^2')
      .replace(/\b(?:cubic|cu)\b\.?\s*([A-Za-z]+)\.?/gi, '$1^3')
      .replace(/\bsq(ft|in|m|mm|cm|yd)\b/gi, '$1^2')
      .replace(/\bcu(ft|in|m|mm|cm|yd)\b/gi, '$1^3')
      .replace(/\s+per\s+/gi, '/')
      .replace(/\bper\s+/gi, '1/')
      .replace(/([A-Za-z])\.(?=\s|$|\/|\))/g, '$1'); // "in." and "ft."
  }
  const isL = c => /[A-Za-zμÅΔ]/.test(c);
  // unit text -> list of tokens: {n:name, p:power} , '/', '(', ')', '*'
  function lex(s) {
    const out = [];
    let i = 0;
    while (i < s.length) {
      const c = s[i];
      if (c === ' ') i++;
      else if (c === '/' || c === '(' || c === ')') out.push(c), i++;
      else if (c === '*' && s[i + 1] !== '*') out.push('*'), i++;
      else if ((c === '-' || c === '.') && out.length && /^\s*[A-Za-zμÅΔ°]/.test(s.slice(i + 1))) out.push('*'), i++;
      else if (c === '1' && !/[\d.]/.test(s[i + 1] || '')) out.push({ one: 1 }), i++;
      else if (isL(c) || '°%‰\'"×'.includes(c)) {
        let j = i + 1;
        if (isL(c)) while (j < s.length && isL(s[j])) j++;
        const n = s.slice(i, j);
        let p = 1,
          m =
            /^\s*(?:\^|\*\*)\s*(?:\(\s*([-+]?\d+(?:\.\d+)?)(?:\s*\/\s*(\d+))?\s*\)|([-+]?\d+(?:\.\d+)?))/.exec(s.slice(j)) ||
            (isL(s[j - 1]) && /^(-?\d+)()()/.exec(s.slice(j)));
        if (m) {
          p = +(m[1] || m[3]) / (m[2] ? +m[2] : 1);
          j += m[0].length;
        } else if (/^\s*(\^|\*\*)/.test(s.slice(j))) fail('There is a power sign with no number after it.');
        out.push({ n, p });
        i = j;
      } else if (/\d/.test(c)) fail('"' + s.trim() + '" is not a unit. Put the number first and the unit after it.');
      else fail('"' + c + '" does not belong in a unit.');
    }
    return out;
  }
  // tokens -> flat list of {n, p}; tight: everything after a slash, up to the next slash, is below the line ("W/m2 K")
  function flat(tk, tight) {
    let i = 0;
    const list = (sign, depth) => {
      const out = [];
      let under = 1,
        need = true,
        any = false;
      while (i < tk.length) {
        const t = tk[i];
        if (t === ')') {
          if (!depth) fail('There is a closing bracket with no opening one.');
          break;
        }
        if (t === '*') {
          if (need) fail('Something is missing before the multiplication sign in that unit.');
          need = true;
          i++;
          continue;
        }
        if (t === '/') {
          if (need && any) fail('There are two dividing signs in a row in that unit.');
          under = -1;
          need = true;
          any = true;
          i++;
          continue;
        }
        if (t === '(') {
          i++;
          const sub = list(1, depth + 1);
          if (tk[i] !== ')') fail('A bracket is not closed in that unit.');
          i++;
          for (const q of sub) out.push({ n: q.n, p: q.p * under * sign });
        } else {
          if (!t.one) out.push({ n: t.n, p: t.p * under * sign });
          i++;
        }
        need = false;
        any = true;
        if (!tight && under < 0 && tk[i] !== '/') under = 1;
      }
      if (need && any) fail('That unit ends too early.');
      return out;
    };
    const r = list(1, 0);
    if (i < tk.length) fail('There is a closing bracket with no opening one.');
    return r;
  }
  // meanings of one name: exact, then plural, then ignoring capitals
  function meanings(n) {
    let m = table.get(n);
    if (m) return m.map(q => ({ ...q, name: n }));
    if (n.length > 2 && /s$/i.test(n) && (m = table.get(n.slice(0, -1)))) return m.map(q => ({ ...q, name: n.slice(0, -1) }));
    // run together: W/mK, J/kgK, Ns
    const pair = /^(.+?)(K|C|F|R|s|h)$/.exec(n);
    if (pair && table.has(pair[1]) && table.has(pair[2])) {
      const a = table.get(pair[1])[0],
        b = table.get(pair[2])[0];
      return [{ id: a.id + '*' + b.id, d: a.d.map((v, i) => v + b.d[i]), k: a.k * b.k, name: n, both: [a, b] }];
    }
    let l = lower.get(n.toLowerCase());
    if (!l && n.length > 2 && /s$/i.test(n)) l = lower.get(n.toLowerCase().slice(0, -1));
    if (l) return l.flatMap(q => table.get(q).map(r => ({ ...r, name: q, guess: l.length > 1 })));
    if (/^(mach|ma)$/i.test(n)) fail('A Mach number depends on the gas and its temperature. Type a speed instead, such as 340 m/s.');
    if (/^nm3$|^ncm|^ncmh/i.test(n))
      fail('"' + n + '" is a flow at standard conditions and depends on the gas. Type a mass flow instead, such as 0.05 kg/s.');
    const near = suggest(n);
    fail('"' + n + '" is not a unit this program knows.' + (near ? ' Did you mean ' + near + '?' : ''));
  }
  function suggest(n) {
    const a = n.toLowerCase();
    let best = '',
      bd = a.length > 3 ? 2 : 1.5;
    if (a.length < 2) return '';
    for (const l of lower.keys()) {
      if (Math.abs(l.length - a.length) > 1 || l.length < 2) continue;
      const w = a.length,
        h = l.length,
        d = Array.from({ length: w + 1 }, (_, i) => [i]);
      for (let j = 0; j <= h; j++) d[0][j] = j;
      for (let i = 1; i <= w; i++)
        for (let j = 1; j <= h; j++) {
          d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === l[j - 1] ? 0 : 1));
          if (i > 1 && j > 1 && a[i - 1] === l[j - 2] && a[i - 2] === l[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 0.9);
        }
      if (d[w][h] < bd) (bd = d[w][h]), (best = lower.get(l)[0]);
    }
    return best && best.length > 1 ? best.replace('Water', 'H2O') : '';
  }
  const same = (a, b) => a.every((v, i) => i === 4 || Math.abs(v - b[i]) < 1e-9); // angle is checked separately
  // every way of reading a unit text; each: {d, k, off (only when it is a lone temperature), abs, diff, cyc, parts, note}
  function readings(text) {
    const s = words(tidy(text)).trim();
    if (/^N\s?m\^?3/.test(s)) stdFlow(s);
    if (!s) return [{ d: dim.one, k: 1, parts: [] }];
    const tk = lex(s),
      out = [];
    for (const tight of [true, false]) {
      const parts = flat(tk, tight);
      let rows = [{ d: D(), k: 1, parts: [], w: tight ? 0 : 1 }];
      for (const q of parts) {
        const ms = meanings(q.n);
        rows = rows
          .flatMap(r =>
            ms.map((m, i) => ({
              d: r.d.map((v, j) => v + m.d[j] * q.p),
              k: r.k * Math.pow(m.k, q.p),
              cyc: (r.cyc || 0) + (m.cyc || 0) * q.p,
              std: r.std || m.std,
              note: r.note || m.note,
              guess: r.guess || m.guess,
              parts: r.parts.concat((m.both || [m]).map(b => ({ n: b.id, p: q.p, m: b }))),
              w: r.w + (m.alt ? 2 : 0) + (i ? 0.01 : 0),
            })),
          )
          .slice(0, 256);
      }
      for (const r of rows) {
        const only = r.parts.length === 1 && r.parts[0].p === 1 ? r.parts[0].m : null;
        if (only && only.abs) (r.abs = 1), (r.off = only.off);
        if (only && only.diff) r.diff = 1;
        out.push(r);
      }
      if (!tk.includes('/')) break;
    }
    return out.sort((a, b) => a.w - b.w);
  }
  const cache = new Map();
  // the usual reading of a unit written by us (schema strings, display units); null when it is only a word such as "chords"
  function known(unit) {
    const key = unit || '';
    if (cache.has(key)) return cache.get(key);
    let r = null;
    try {
      r = readings(key)[0];
      if (r.std) r = null;
    } catch (e) {
      if (!(e instanceof UnitError)) throw e;
    }
    cache.set(key, r);
    return r;
  }

  /* ---------- numbers ---------- */
  const NUM = '(?:\\d+\\.?\\d*|\\.\\d+)(?:[eE][-+]?\\d+)?';
  const reMixed = /^(\d+)(?:\s+|\s*-\s*)(\d+)\s*\/\s*(\d+)(?![\d.])/,
    reFrac = new RegExp('^(' + NUM + ')\\s*\\/\\s*(' + NUM + ')'),
    reNum = new RegExp('^' + NUM);
  function number(s) {
    // -> [value, characters used] or null; s starts at a digit or point
    let m = reMixed.exec(s);
    if (m && (/\s/.test(m[0].slice(m[1].length, m[1].length + 1)) || /^\s*("|in|inch|inches|ft|feet|')/i.test(s.slice(m[0].length)))) {
      if (!+m[3]) fail('That fraction divides by zero.');
      return [+m[1] + m[2] / m[3], m[0].length];
    }
    m = reFrac.exec(s);
    if (m) {
      if (!+m[2]) fail('That divides by zero.');
      return [m[1] / m[2], m[0].length];
    }
    m = reNum.exec(s);
    return m ? [+m[0], m[0].length] : null;
  }
  // where the unit after a number ends: at a new number that starts another part ("6 ft 2 in")
  function unitEnd(s) {
    let i = 0,
      last = '';
    while (i < s.length) {
      const c = s[i];
      if (/[\d.]/.test(c) && /[\d]/.test(c === '.' ? s[i + 1] || '' : c)) {
        const prev = s[i - 1] || '';
        const attached = isL(prev) || '^*-+.(/'.includes(prev) || (prev && /[\d]/.test(prev) && last === 'p');
        if (!attached) return i;
        last = 'p';
      } else last = c === ' ' ? '' : c;
      i++;
    }
    return i;
  }
  /* text -> list of parts [{v, u}], sign; u is unit text, '' when none */
  function split(text) {
    let s = tidy(text),
      sign = 1;
    if (/^[-+]/.test(s)) (sign = s[0] === '-' ? -1 : 1), (s = s.slice(1).trim());
    // "6ft2in", "5lb3oz", "1h30min": digits touching the first unit are a new part, not a power
    s = s.replace(/^(\d[\d.]*\s*)(ft|feet|foot|lb|lbs|h|hr)(\d[\d.]*(?:\s+\d+\/\d+|\/\d+)?\s*)(in|inch|inches|"|oz|min)\.?$/i, '$1$2 $3$4');
    const out = [];
    while (s) {
      const n = number(s);
      if (!n) fail(out.length ? 'That could not be read as a number with a unit.' : 'Type a number, with a unit if you like.');
      s = s.slice(n[1]).replace(/^\s+1\s*\/\s*(?=[A-Za-zμ°(])/, ' /'); // "5 1/s" is 5 per second
      if (/^\s*\/\s*$/.test(s)) fail('That ends with a dividing sign.');
      if (/^\s+\d/.test(s))
        fail(/^\s+\d{3}(?!\d)/.test(s) ? 'Leave spaces out of numbers: type 1000, not 1 000.' : 'There are two numbers with nothing between them.');
      const raw = words(s.replace(/^\s+/, ' ')),
        end = unitEnd(raw);
      out.push({ v: n[0], u: raw.slice(0, end).trim() });
      s = raw.slice(end).trim();
    }
    if (!out.length) fail('Type a number, with a unit if you like.');
    return { sign, parts: out };
  }

  /* ---------- quantities ----------
     a: how messages name it; si, practical, us, cgs: the unit each system shows; more: other choices offered; as: unit texts that mean this one */
  // prettier-ignore
  const Q = [
    { id: 'velocity', name: 'Speed', a: 'a speed', si: 'm/s', practical: 'm/s', us: 'ft/s', cgs: 'cm/s', more: ['km/h', 'mph', 'knot', 'ft/min', 'mm/s'], eg: ['5 m/s', '10 mph'] },
    { id: 'length', name: 'Length', a: 'a length', si: 'm', practical: 'mm', us: 'in', cgs: 'cm', more: ['ft', 'km', 'µm', 'mil', 'yd', 'mi'], eg: ['0.1 m', '3/8 in'] },
    { id: 'pressure', name: 'Pressure', a: 'a pressure', si: 'Pa', practical: 'kPa', us: 'psi', cgs: 'dyn/cm²', more: ['bar', 'mbar', 'MPa', 'atm', 'mmHg', 'inHg', 'inH₂O', 'mmH₂O', 'psf'], eg: ['500 Pa', '2 psi'] },
    { id: 'temperature', name: 'Temperature', a: 'a temperature', si: 'K', practical: '°C', us: '°F', cgs: 'K', more: ['°R'], eg: ['300 K', '72 F'] },
    { id: 'tempdiff', name: 'Temperature difference', a: 'a temperature difference', si: 'ΔK', practical: 'Δ°C', us: 'Δ°F', cgs: 'ΔK', more: [], eg: ['10 K', '18 F'] },
    { id: 'massflow', name: 'Mass flow', a: 'a mass flow', si: 'kg/s', practical: 'kg/s', us: 'lb/s', cgs: 'g/s', more: ['kg/h', 'kg/min', 'g/min', 'lb/min', 'lb/h', 't/h'], eg: ['0.5 kg/s', '60 lb/min'] },
    { id: 'volumeflow', name: 'Volume flow', a: 'a volume flow', si: 'm³/s', practical: 'L/min', us: 'cfm', cgs: 'cm³/s', more: ['L/s', 'm³/h', 'gpm', 'ft³/s'], eg: ['0.1 m3/s', '250 cfm'] },
    { id: 'force', name: 'Force', a: 'a force', si: 'N', practical: 'N', us: 'lbf', cgs: 'dyn', more: ['kN', 'mN', 'kgf'], eg: ['20 N', '5 lbf'] },
    { id: 'lineforce', name: 'Force per length, surface tension', a: 'a force per length', si: 'N/m', practical: 'N/m', us: 'lbf/ft', cgs: 'dyn/cm', more: ['mN/m', 'kN/m', 'lbf/in'], eg: ['0.072 N/m', '72 dyn/cm'] },
    { id: 'torque', name: 'Torque', a: 'a torque', si: 'N·m', practical: 'N·m', us: 'lbf·ft', cgs: 'dyn·cm', more: ['lbf·in', 'kN·m', 'mN·m'], eg: ['3 N m', '2 lbf ft'], as: ['Nm', 'N m', 'ftlb', 'inlb', 'kNm', 'mNm', 'ozf in', 'kgf m'] },
    { id: 'energy', name: 'Energy', a: 'an energy', si: 'J', practical: 'kJ', us: 'BTU', cgs: 'erg', more: ['MJ', 'kWh', 'kcal', 'ft·lbf'], eg: ['500 J', '2 BTU'] },
    { id: 'power', name: 'Power, heat flow', a: 'a power', si: 'W', practical: 'W', us: 'BTU/h', cgs: 'erg/s', more: ['kW', 'MW', 'hp', 'ton of cooling', 'kcal/h'], eg: ['100 W', '400 BTU/h'] },
    { id: 'heatflux', name: 'Heat flux', a: 'a heat flux', si: 'W/m²', practical: 'W/m²', us: 'BTU/(h·ft²)', cgs: 'erg/(s·cm²)', more: ['kW/m²', 'W/cm²'], eg: ['500 W/m2', '100 BTU/(h ft2)'] },
    { id: 'heatsource', name: 'Heat per volume', a: 'a heat source per volume', si: 'W/m³', practical: 'W/m³', us: 'BTU/(h·ft³)', cgs: 'erg/(s·cm³)', more: ['kW/m³', 'MW/m³', 'W/cm³'], eg: ['1000 W/m3', '5 W/cm3'] },
    { id: 'lineheat', name: 'Heat per length', a: 'a heat flow per length', si: 'W/m', practical: 'W/m', us: 'BTU/(h·ft)', cgs: 'erg/(s·cm)', more: ['kW/m'], eg: ['50 W/m'] },
    { id: 'htc', name: 'Heat transfer coefficient', a: 'a heat transfer coefficient', si: 'W/(m²·K)', practical: 'W/(m²·K)', us: 'BTU/(h·ft²·°F)', cgs: 'erg/(s·cm²·K)', more: ['kW/(m²·K)'], eg: ['35 W/m2K', '2 BTU/(h ft2 F)'] },
    { id: 'conductivity', name: 'Thermal conductivity', a: 'a thermal conductivity', si: 'W/(m·K)', practical: 'W/(m·K)', us: 'BTU/(h·ft·°F)', cgs: 'erg/(s·cm·K)', more: ['mW/(m·K)', 'BTU·in/(h·ft²·°F)'], eg: ['0.6 W/mK'] },
    { id: 'heatcapacity', name: 'Specific heat', a: 'a specific heat', si: 'J/(kg·K)', practical: 'kJ/(kg·K)', us: 'BTU/(lb·°F)', cgs: 'erg/(g·K)', more: ['cal/(g·K)'], eg: ['4182 J/kgK', '1 BTU/(lb F)'] },
    { id: 'specificenergy', name: 'Energy per mass', a: 'an energy per mass', si: 'J/kg', practical: 'kJ/kg', us: 'BTU/lb', cgs: 'erg/g', more: ['MJ/kg', 'cal/g'], eg: ['334 kJ/kg'] },
    { id: 'density', name: 'Density', a: 'a density', si: 'kg/m³', practical: 'kg/m³', us: 'lb/ft³', cgs: 'g/cm³', more: ['slug/ft³', 'g/L', 'lb/in³', 'lb/gal'], eg: ['1.2 kg/m3', '62.4 lb/ft3'] },
    { id: 'viscosity', name: 'Viscosity', a: 'a dynamic viscosity', si: 'Pa·s', practical: 'mPa·s', us: 'cP', cgs: 'P', more: ['µPa·s', 'lb/(ft·s)', 'lb/(ft·h)'], eg: ['0.001 Pa s', '1 cP'], as: ['kg/(m s)', 'N s/m2', 'Pas', 'mPas', 'µPas', 'reyn'] },
    { id: 'diffusivity', name: 'Kinematic viscosity, diffusivity', a: 'a kinematic viscosity or diffusivity', si: 'm²/s', practical: 'mm²/s', us: 'ft²/s', cgs: 'cm²/s', more: ['cSt', 'ft²/h'], eg: ['1e-6 m2/s', '20 cSt'] },
    { id: 'tke', name: 'Turbulence energy', a: 'a turbulence energy', si: 'm²/s²', practical: 'm²/s²', us: 'ft²/s²', cgs: 'cm²/s²', more: [], eg: ['0.4 m2/s2'] },
    { id: 'dissipation', name: 'Turbulence dissipation', a: 'a turbulence dissipation rate', si: 'm²/s³', practical: 'm²/s³', us: 'ft²/s³', cgs: 'cm²/s³', more: [], eg: ['2 m2/s3'] },
    { id: 'angularspeed', name: 'Rotation speed', a: 'a rotation speed', si: 'rad/s', practical: 'rpm', us: 'rpm', cgs: 'rad/s', more: ['°/s', 'rev/s'], eg: ['10 rad/s', '1800 rpm'] },
    { id: 'frequency', name: 'Frequency', a: 'a frequency', si: 'Hz', practical: 'Hz', us: 'Hz', cgs: 'Hz', more: ['kHz'], eg: ['5 Hz'] },
    { id: 'rate', name: 'Rate', a: 'a rate per second', si: '1/s', practical: '1/s', us: '1/s', cgs: '1/s', more: ['1/min', '1/h'], eg: ['10 1/s'] },
    { id: 'angle', name: 'Angle', a: 'an angle', si: '°', practical: '°', us: '°', cgs: '°', more: ['rad'], eg: ['15 deg'] },
    { id: 'time', name: 'Time', a: 'a time', si: 's', practical: 's', us: 's', cgs: 's', more: ['ms', 'µs', 'min', 'h'], eg: ['0.01 s', '5 ms'] },
    { id: 'mass', name: 'Mass', a: 'a mass', si: 'kg', practical: 'kg', us: 'lb', cgs: 'g', more: ['g', 'mg', 't', 'oz', 'slug'], eg: ['2 kg', '5 lb'] },
    { id: 'area', name: 'Area', a: 'an area', si: 'm²', practical: 'm²', us: 'ft²', cgs: 'cm²', more: ['mm²', 'cm²', 'in²'], eg: ['0.2 m2', '4 ft2'] },
    { id: 'volume', name: 'Volume', a: 'a volume', si: 'm³', practical: 'L', us: 'ft³', cgs: 'cm³', more: ['mL', 'mm³', 'in³', 'gal'], eg: ['1 L', '2 gal'] },
    { id: 'acceleration', name: 'Acceleration', a: 'an acceleration', si: 'm/s²', practical: 'm/s²', us: 'ft/s²', cgs: 'cm/s²', more: ['gn'], eg: ['9.81 m/s2', '1 g'] },
    { id: 'pressuregradient', name: 'Force per volume, pressure gradient', a: 'a force per volume', si: 'N/m³', practical: 'N/m³', us: 'lbf/ft³', cgs: 'dyn/cm³', more: ['Pa/m', 'kPa/m', 'psi/ft', 'inH₂O/ft'], eg: ['100 Pa/m'] },
    { id: 'massflux', name: 'Mass flux', a: 'a mass flow per area', si: 'kg/(m²·s)', practical: 'kg/(m²·s)', us: 'lb/(ft²·s)', cgs: 'g/(cm²·s)', more: ['kg/(m²·h)'], eg: ['2 kg/m2s'] },
    { id: 'expansion', name: 'Thermal expansion', a: 'a value per degree', si: '1/K', practical: '1/°C', us: '1/°F', cgs: '1/K', more: [], eg: ['0.0034 1/K'] },
    { id: 'perlength', name: 'Per length', a: 'a value per length', si: '1/m', practical: '1/m', us: '1/ft', cgs: '1/cm', more: ['1/mm', '1/in'], eg: ['20 1/m'] },
    { id: 'perarea', name: 'Per area', a: 'a value per area', si: '1/m²', practical: '1/m²', us: '1/ft²', cgs: '1/cm²', more: ['1/mm²', '1/in²'], eg: ['1e8 1/m2'] },
    { id: 'molarmass', name: 'Molecular weight', a: 'a molecular weight', si: 'kg/kmol', practical: 'g/mol', us: 'lb/lbmol', cgs: 'g/mol', more: ['kg/mol'], eg: ['28.97 g/mol'] },
    { id: 'amount', name: 'Amount', a: 'an amount of substance', si: 'mol', practical: 'mol', us: 'lbmol', cgs: 'mol', more: ['kmol'], eg: ['1 mol'] },
    { id: 'percent', name: 'Percent', a: 'a percentage', si: '%', practical: '%', us: '%', cgs: '%', more: [], eg: ['5 %'] }
  ];
  // things we only need to be able to name in a message
  const EXTRA = [
    [dim.amp, 'an electric current'],
    [dim.volt, 'a voltage'],
    [D(1, 1), 'a mass times a length'],
    [D(3, 0, 0), 'a volume'],
  ];
  // the same quantity gets the same tag whatever the spelling or the order: sorted parts with powers
  const tagOf = r => {
    const m = {};
    for (const p of r.parts) m[p.n] = (m[p.n] || 0) + p.p;
    return Object.keys(m)
      .filter(k => m[k])
      .sort()
      .map(k => k + '^' + m[k])
      .join(' ');
  };
  const tag = u => {
    const r = known(u);
    return r ? tagOf(r) : null;
  };
  // N s/m and kg/s have the same dimensions but are not the same kind of thing
  const kind = r =>
    [
      ...new Set(
        r.parts.map(p => (p.m.d === dim.F ? 'force' : p.m.d === dim.P ? 'pressure' : p.m.d === dim.E ? 'energy' : p.m.d === dim.W ? 'power' : '')),
      ),
    ]
      .filter(Boolean)
      .sort()
      .join();
  const byTag = new Map(),
    byId = new Map();
  for (const q of Q) {
    byId.set(q.id, q);
    q.units = [...new Set([q.si, q.practical, q.us, q.cgs, ...q.more])];
    for (const u of [...q.units, ...(q.as || [])]) {
      if (!known(u)) throw Error('units.js: cannot read its own unit "' + u + '"');
      if (!byTag.has(tag(u))) byTag.set(tag(u), q);
    }
  }
  function quantity(unit, strict) {
    if (byId.has(unit)) return byId.get(unit);
    const r = known(unit);
    if (!r || !unit) return null;
    if (r.diff) return byId.get('tempdiff');
    const t = byTag.get(tag(unit));
    if (t) return t;
    if (!r.parts.length) return null;
    const hit = Q.filter(q => same(known(q.si).d, r.d) && (!strict || q.units.some(u => kind(known(u)) === kind(r))));
    return hit.find(q => known(q.si).d[4] === r.d[4]) || hit[0] || null;
  }
  function describe(r) {
    if (r.diff) return 'a temperature difference';
    if (same(r.d, dim.one)) return r.d[4] ? 'an angle' : r.parts.length ? 'a plain ratio' : 'a plain number';
    const q = byTag.get(tagOf(r)) || Q.find(v => same(known(v.si).d, r.d) && known(v.si).d[4] === r.d[4]) || Q.find(v => same(known(v.si).d, r.d));
    if (q) return q.a;
    const e = EXTRA.find(v => same(v[0], r.d));
    return e ? e[1] : 'measured in ' + SIname(r.d);
  }
  const SIname = d => {
    const n = ['m', 'kg', 's', 'K', 'rad', 'mol', 'A'],
      f = (s, p) => s + (p === 1 ? '' : '^' + p),
      a = [],
      b = [];
    d.forEach((p, i) => (p > 0 ? a.push(f(n[i], p)) : p < 0 && b.push(f(n[i], -p))));
    return pretty((a.join('*') || '1') + (b.length ? '/' + (b.length > 1 ? '(' + b.join('*') + ')' : b[0]) : ''));
  };

  /* ---------- typography ---------- */
  const SUPS = { 0: '⁰', 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵', 6: '⁶', 7: '⁷', 8: '⁸', 9: '⁹', '-': '⁻' };
  const FACE = {
    degC: '°C',
    degF: '°F',
    degR: '°R',
    deg: '°',
    gn: 'g',
    TR: 'tons of cooling',
    floz: 'fl oz',
    impgal: 'imp gal',
    Nm: 'N·m',
    ftlb: 'lbf·ft',
    inlb: 'lbf·in',
    kNm: 'kN·m',
    mNm: 'mN·m',
    Pas: 'Pa·s',
    mPas: 'mPa·s',
    µPas: 'µPa·s',
  };
  const face = id => FACE[id] || id.replace('Water', 'H₂O');
  // any spelling of a unit -> the way it is printed: BTU/(h ft2 F) -> BTU/(h·ft²·°F)
  function pretty(u) {
    if (!u) return '';
    if (u === 'x') return '×';
    let tk;
    try {
      tk = lex(words(tidy(u)));
      const one = t => {
        if (t.one) return '1';
        const n = face(meanings(t.n)[0].id);
        return n + (t.p === 1 ? '' : Number.isInteger(t.p) ? [...String(t.p)].map(c => SUPS[c]).join('') : '^' + t.p);
      };
      let i = 0;
      const run = () => {
        // factors up to a slash, a closing bracket or the end
        const out = [];
        while (i < tk.length && tk[i] !== '/' && tk[i] !== ')') {
          if (tk[i] === '*') i++;
          else if (tk[i] === '(') {
            i++;
            const inner = whole();
            i++;
            out.push(inner.includes('/') ? '(' + inner + ')' : inner);
          } else out.push(one(tk[i++]));
        }
        return out;
      };
      const whole = () => {
        let t = run().join('·') || '1';
        while (tk[i] === '/') {
          i++;
          const d = run().join('·');
          t += '/' + (d.includes('·') && !/^\(.*\)$/.test(d) ? '(' + d + ')' : d);
        }
        return t;
      };
      return whole();
    } catch (e) {
      if (e instanceof UnitError) return u; // a word such as chords
      throw e;
    }
  }

  /* ---------- display systems ---------- */
  const SYSTEMS = [
    { id: 'si', label: 'SI', text: 'm, m/s, Pa, K' },
    { id: 'practical', label: 'SI, everyday sizes', text: 'mm, m/s, kPa, °C, L/min' },
    { id: 'us', label: 'US', text: 'in, ft/s, psi, °F, cfm, BTU/h' },
    { id: 'cgs', label: 'CGS', text: 'cm, cm/s, dyn/cm², K' },
    { id: 'custom', label: 'My own mix', text: 'one of the above, with your own choice for any quantity' },
  ];
  // for unit texts with no quantity of their own, swap each symbol for its cousin
  const SWAP = {
    us: {
      m: 'ft',
      mm: 'in',
      cm: 'in',
      kg: 'lb',
      g: 'lb',
      K: '°F',
      degC: '°F',
      N: 'lbf',
      Pa: 'psi',
      kPa: 'psi',
      W: 'BTU/h',
      kW: 'BTU/h',
      J: 'BTU',
      kJ: 'BTU',
      L: 'gal',
      kmol: 'lbmol',
    },
    cgs: { m: 'cm', mm: 'cm', kg: 'g', N: 'dyn', Pa: 'dyn/cm²', kPa: 'dyn/cm²', W: 'erg/s', kW: 'erg/s', J: 'erg', kJ: 'erg' },
  };
  const U = {
    system: 'si',
    base: 'si', // what the custom mix starts from
    custom: {},
  };
  const effective = () => (U.system === 'custom' ? U.base : U.system);
  // the unit text a field stored in `unit` is shown in
  function target(unit) {
    const r = known(unit);
    if (!unit || !r || !r.parts.length) return unit || '';
    const q = quantity(unit, true),
      sys = effective();
    if (q) {
      const own = U.system === 'custom' && U.custom[q.id];
      if (own && known(own) && same(known(own).d, r.d)) return own;
      if (sys === 'si') return unit; // SI shows each field the way it is stored
      return q[sys];
    }
    const map = SWAP[sys];
    if (!map) return unit;
    const up = [],
      dn = [];
    for (const p of r.parts) {
      const s = map[p.n] || p.n,
        a = Math.abs(p.p);
      const add = (list, txt, pow) => list.push(pow === 1 ? txt : /[/]/.test(txt) ? '(' + txt + ')' : txt + '^' + pow);
      const cut = s.indexOf('/');
      if (cut < 0) add(p.p > 0 ? up : dn, s, a);
      else {
        add(p.p > 0 ? up : dn, s.slice(0, cut), a);
        add(p.p > 0 ? dn : up, s.slice(cut + 1), a);
      }
    }
    const t = (up.join('*') || '1') + (dn.length ? '/' + (dn.length > 1 ? '(' + dn.join('*') + ')' : dn[0]) : '');
    const k = known(t);
    return k && same(k.d, r.d) ? t : unit;
  }
  // number stored in unit `a` -> number in unit `b`
  function convert(v, a, b) {
    if (a === b) return v;
    let p = known(a),
      q = known(b);
    if (!p || !q) readings(a), readings(b), fail('One of those is not a unit this program knows.');
    if (!same(p.d, q.d)) {
      // a second meaning may fit: 1 g as an acceleration, 5 lb as a force
      const B = readings(b),
        x = readings(a).find(r => B.some(t => same(t.d, r.d)));
      if (x) (p = x), (q = B.find(t => same(t.d, x.d)));
    }
    return between(v, p, q);
  }
  function between(v, p, q) {
    if (!same(p.d, q.d)) fail('Those two units measure different things: ' + describe(p) + ' and ' + describe(q) + '.');
    const abs = p.abs && q.abs;
    let si = v * p.k + (abs ? p.off : 0);
    if (p.d[4] !== q.d[4]) {
      if (p.cyc && !q.cyc && q.d[4])
        si *= 2 * PI; // cycles per second into a rotation speed
      else if (q.cyc && !p.cyc && p.d[4]) si /= 2 * PI;
    }
    return (si - (abs ? q.off : 0)) / q.k;
  }

  /* ---------- text for numbers ---------- */
  const trim = s => (s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s);
  function digits(v, sig = 5) {
    if (v === null || v === undefined || Number.isNaN(+v)) return '–';
    v = +v;
    if (!isFinite(v)) return v > 0 ? '∞' : '-∞';
    const a = Math.abs(v);
    if (a < 1e-300) return '0';
    if (a >= 1e7 || a < 1e-3) {
      const [m, e] = v.toExponential(sig - 1).split('e');
      return trim(m) + 'e' + +e;
    }
    return trim(v.toFixed(Math.min(12, Math.max(0, sig - 1 - Math.floor(Math.log10(a) + 1e-12)))));
  }
  // plain text for a number with p significant digits
  function plain(v, p) {
    const t = Number(v.toPrecision(p)),
      a = Math.abs(t);
    return a !== 0 && (a >= 1e9 || a < 1e-4)
      ? String(t).includes('e')
        ? String(t).replace('e+', 'e')
        : trim(t.toExponential(p - 1).split('e')[0]) + 'e' + +t.toExponential(p - 1).split('e')[1]
      : String(t);
  }
  // text for an input box: the number itself, or in converted units the shortest text that reads back the same, up to nine digits
  function exact(v, back) {
    if (!isFinite(v)) return digits(v);
    if (!back) return plain(v, 15);
    const w = back(v);
    for (let p = 1; p < 9; p++) if (Math.abs(back(Number(v.toPrecision(p))) - w) <= 1e-12 * Math.abs(w)) return plain(v, p);
    return plain(v, 9);
  }
  const isNum = v => typeof v === 'number' || (typeof v === 'string' && v.trim() !== '' && isFinite(+v));

  /* ---------- small calculator, for fields where someone types 2*3.5 ---------- */
  const FUN = {
    sqrt: Math.sqrt,
    sin: Math.sin,
    cos: Math.cos,
    tan: Math.tan,
    exp: Math.exp,
    log: Math.log,
    log10: Math.log10,
    abs: Math.abs,
    min: Math.min,
    max: Math.max,
    atan: Math.atan,
    pow: Math.pow,
  };
  const VARS = ['x', 'y', 'z', 't', 'u', 'v', 'w', 'p', 'T', 'rho', 'mu', 'mut', 'k', 's', 'V', 'iter'];
  const FNAMES = Object.keys(FUN).concat(['asin', 'acos', 'atan2', 'sinh', 'cosh', 'tanh', 'floor', 'step', 'if']);
  function calc(s) {
    const tk = s.match(/(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?|[A-Za-z_]\w*|\*\*|[-+*/^(),]/g) || [];
    if (tk.join('') !== s.replace(/\s+/g, '')) return null;
    let i = 0;
    const bad = () => {
      throw null;
    };
    const atom = () => {
      const t = tk[i++];
      if (t === '(') {
        const v = sum();
        return tk[i++] === ')' ? v : bad();
      }
      if (t === '-') return -power();
      if (t === '+') return power();
      if (/^[\d.]/.test(t || '')) return +t;
      if (/^pi$/i.test(t || '')) return PI;
      if (Object.prototype.hasOwnProperty.call(FUN, t) && tk[i++] === '(') {
        const a = [sum()];
        while (tk[i] === ',') i++, a.push(sum());
        return tk[i++] === ')' ? FUN[t](...a) : bad();
      }
      return bad();
    };
    const power = () => {
      const a = atom();
      if (tk[i] === '^' || tk[i] === '**') {
        i++;
        const neg = tk[i] === '-' && ++i;
        const b = power();
        return Math.pow(a, neg ? -b : b);
      }
      return a;
    };
    const mul = () => {
      let a = power();
      while (tk[i] === '*' || tk[i] === '/') a = tk[i++] === '*' ? a * power() : a / power();
      return a;
    };
    const sum = () => {
      let a = tk[i] === '-' ? (i++, -mul()) : mul();
      while (tk[i] === '+' || tk[i] === '-') a = tk[i++] === '+' ? a + mul() : a - mul();
      return a;
    };
    try {
      const v = sum();
      return i === tk.length ? v : null;
    } catch (e) {
      if (e === null) return null;
      throw e;
    }
  }
  const namesIn = s => (s.replace(/(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g, ' ').match(/[A-Za-z_]\w*/g) || []).filter(n => !/^pi$/i.test(n));
  const isFormula = s => {
    const n = namesIn(s);
    return (
      n.every(v => VARS.includes(v) || FNAMES.includes(v)) &&
      (/[-+*/^(),<>?:=&|]/.test(s.replace(/^\s*[-+]/, '')) || (n.length === 1 && s.trim().replace(/^[-+]/, '') === n[0]))
    );
  };

  /* ---------- formulas with units: 3[mph]*(1-(y/0.5[in])^2) ---------- */
  function expand(src) {
    const s = String(src);
    if (!s.includes('[')) return s;
    let out = '',
      i = 0;
    while (i < s.length) {
      const a = s.indexOf('[', i);
      if (a < 0) {
        out += s.slice(i);
        break;
      }
      const b = s.indexOf(']', a);
      if (b < 0) fail('A square bracket is not closed in that formula.');
      const unit = s.slice(a + 1, b),
        before = s.slice(i, a),
        m = /((?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)\s*$/.exec(before);
      if (!unit.trim()) fail('There is an empty pair of square brackets in that formula.');
      const r = readings(unit)[0];
      if (r.std) stdFlow(unit);
      if (r.guess) ambiguous(readings(unit));
      if (m && !/[A-Za-z_]$/.test(before.slice(0, m.index))) {
        let head = before.slice(0, m.index),
          v = +m[1];
        if (r.abs && r.off) {
          // a leading minus belongs to the temperature: -40[F]
          const neg = /(^|[-+*/^(,<>=?:&|])\s*-\s*$/.exec(out + head);
          if (neg) (v = -v), (head = (out + head).replace(/-\s*$/, '')), (out = '');
          if (v * r.k + r.off < -1e-9) fail('That temperature is below absolute zero.');
        }
        const n = Number((v * r.k + (r.abs ? r.off : 0)).toPrecision(15));
        out += head + (n < 0 ? '(' + n + ')' : n);
      } else if (/\)\s*$/.test(before)) {
        if (r.abs && r.off) fail('Put °C and °F straight after a number, such as 72[F].');
        out += before + '*' + Number(r.k.toPrecision(15));
      } else if (/[A-Za-z_]\w*\s*$/.test(before)) {
        const v = /([A-Za-z_]\w*)\s*$/.exec(before)[1];
        fail(v + ' already has its own unit (lengths are in m, time in s). Put square brackets after numbers only, such as ' + v + '/0.5[in].');
      } else fail('Put the square brackets straight after a number, such as 3[mph].');
      i = b + 1;
    }
    return out;
  }
  const stdFlow = u =>
    fail('"' + u.trim() + '" is a flow at standard conditions, so it depends on the gas. Type a mass flow instead, such as 0.05 kg/s.');
  function ambiguous(rs) {
    // same letters, different capitals: only a problem when the sizes differ
    const a = rs[0],
      b = rs.find(r => r.guess && same(r.d, a.d) && Math.abs(r.k / a.k - 1) > 1e-9);
    if (!b) return;
    const t = r => pretty(r.parts.map(p => p.n + (p.p === 1 ? '' : '^' + p.p)).join('*'));
    fail('Capitals matter here: ' + t(a) + ' and ' + t(b) + ' are different sizes. Type the one you mean.');
  }

  /* ---------- reading what someone typed ----------
     read(text, unit, {expr, rho, bare}) -> {ok:true, value, note?} | {ok:true, expr} | {ok:false, error}
       unit   the unit the setting is stored in (the schema's unit text)
       expr   true when the field also takes formulas in x, y, z, t (formulas work in SI)
       rho    density in kg/m3, to turn cSt into a viscosity or cfm into a mass flow
       bare   what a number without a unit means: 'display' (default, the unit shown beside the field) or 'stored' */
  function read(text, unit = '', o = {}) {
    try {
      return { ok: true, ...interpret(String(text === null || text === undefined ? '' : text), unit, o) };
    } catch (e) {
      if (e instanceof UnitError) return { ok: false, error: e.message };
      throw e;
    }
  }
  // "15 chords" typed into a field that counts chords
  const singular = u => u.toLowerCase().trim().replace(/s$/, '');
  const counts = (u, unit, F) => !F && !!unit && singular(u) === singular(unit);
  const COMMA = 'Leave commas out of numbers. Type 1000 for one thousand, or 1.5 for one and a half.';
  function interpret(text, unit, o) {
    const s = tidy(text).replace(/^=\s*/, '');
    if (!s) fail('Type a number.');
    const F = known(unit), // null when the field counts something, such as chords
      shown = o.bare === 'stored' ? unit : target(unit),
      bare = v => (F && F.parts.length ? convert(v, shown, unit) : v),
      sane = v => {
        if (!isFinite(v)) fail('That is not a number this program can use.');
        if (F && F.abs && v * F.k + F.off < 0) {
          if (v * F.k + F.off < -1e-9) fail('That is below absolute zero.');
          return F.off ? -F.off / F.k : 0;
        }
        return v;
      };
    if (s.includes('[')) {
      const e = expand(s),
        v = calc(e);
      if (v !== null) return { value: sane(F && F.parts.length ? (v - (F.abs ? F.off : 0)) / F.k : v) };
      if (!isFormula(e)) fail('That formula could not be read.');
      if (!o.expr) fail('This field takes one number, not a formula.');
      return { expr: e };
    }
    if (/,/.test(s) && !/[A-Za-z_]\w*\s*\(/.test(s)) fail(COMMA);
    if (/^[-+]?(inf(inity)?|nan)$/i.test(s)) fail('That is not a number this program can use.');
    if (/\d*\.\d*\.\d/.test(s)) fail('There are two decimal points in that number.');
    // first as a number or a quantity ("5", "3/8 in", "6 ft 2 in"), then as arithmetic ("2*3.5"), then as a formula ("6*y")
    let P, err;
    try {
      P = split(s);
      for (const p of P.parts) if (p.u && !counts(p.u, unit, F)) readings(p.u);
    } catch (e) {
      if (!(e instanceof UnitError)) throw e;
      err = e;
      P = null;
    }
    if (!P) {
      const v = calc(s);
      if (v !== null) return { value: sane(bare(v)) };
      if (isFormula(s)) {
        if (!o.expr) fail('This field takes one number, not a formula.');
        return { expr: s };
      }
      const one = /^[-+]?\s*([\d.]+(?:e[-+]?\d+)?)\s*([xyz])$/i.exec(s);
      if (one) fail('Write the multiplication sign: ' + one[1] + '*' + one[2] + '.');
      if (o.expr && /[-+*/^(]\s*[xyzt]\b/.test(s) && /\d\s*[A-Za-z°%]/.test(s))
        fail('To use units inside a formula, put them in square brackets, such as 3[mph]*(1-(y/0.5[in])^2).');
      throw err;
    }
    const lone = P.parts.length === 1 && P.parts[0];
    // fields that only count something
    if (!F || !F.parts.length) {
      if (lone && (!lone.u || lone.u === '×' || counts(lone.u, unit, F))) return { value: sane(P.sign * lone.v) };
      const r = lone && readings(lone.u)[0];
      if (lone && r && same(r.d, dim.one) && !r.d[4] && !unit) return { value: sane(P.sign * lone.v * r.k) };
      const is = r ? 'That is ' + describe(r) + '. ' : '';
      fail(
        is +
          (!unit || F
            ? 'This field takes a plain number without a unit.'
            : /^[a-z ]+$/i.test(unit)
              ? 'This field counts ' + unit + ', so type a plain number.'
              : 'This field takes a plain number in ' + unit + '.'),
      );
    }
    if (lone && !lone.u) return { value: sane(bare(P.sign * lone.v)) };
    let total = 0,
      note;
    P.parts.forEach((p, i) => {
      let u = p.u;
      if (!u) {
        // 6'2 means 6 ft 2 in
        if (i === 1 && P.parts.length === 2 && /^('|ft|feet|foot)$/i.test(P.parts[0].u) && p.v < 12) u = 'in';
        else fail('The last number has no unit. Write it like 6 ft 2 in.');
      }
      if (i && /°|deg/.test(P.parts[0].u)) u = u === "'" ? 'arcmin' : u === '"' ? 'arcsec' : u;
      const rs = readings(u),
        fits = rs.filter(r => same(r.d, F.d));
      if (rs[0].std) stdFlow(u);
      let r = fits[0],
        k = 1;
      if (!r) {
        [r, k, note] = throughDensity(rs[0], F, o.rho, p, unit, u) || [];
        if (!r) mismatch(rs[0], unit, F, P, i, u);
      }
      if (fits.length > 1 && r.guess) ambiguous(fits);
      if (P.parts.length > 1 && r.abs) fail('Type one temperature at a time.');
      if (r.diff && F.abs) fail('That is a temperature difference. This field needs a temperature, such as 300 K or 72 F.');
      if (r.note)
        note =
          'Read as ' +
          digits(p.v) +
          ' ' +
          r.parts[0].n.replace(/[ga]$/, '') +
          ' ' +
          r.note +
          '. Check whether this field expects gauge or absolute pressure.';
      const v = (P.parts.length > 1 ? p.v : P.sign * p.v) * k;
      total += between(v, r, F.abs && !r.abs ? { ...F, abs: 0 } : F);
    });
    if (P.parts.length > 1) total *= P.sign;
    return note ? { value: sane(tidyNumber(total)), note } : { value: sane(tidyNumber(total)) };
  }
  // drop the last bit or two of rounding noise, so 1.5 in is stored as 0.0381
  const tidyNumber = v => {
    const t = Number(v.toPrecision(15));
    return Math.abs(t - v) <= 4e-16 * Math.abs(v) + 0 ? t : v;
  };
  const unitOk = u => {
    try {
      readings(u);
      return true;
    } catch (e) {
      if (e instanceof UnitError) return false;
      throw e;
    }
  };
  function throughDensity(r, F, rho, p, unit, u) {
    const pair =
      same(r.d, dim.nu) && same(F.d, dim.mu)
        ? 1
        : same(r.d, dim.mu) && same(F.d, dim.nu)
          ? -1
          : same(r.d, dim.Q) && same(F.d, D(0, 1, -1))
            ? 1
            : same(r.d, D(0, 1, -1)) && same(F.d, dim.Q)
              ? -1
              : 0;
    if (!pair) return null;
    if (rho > 0) return [{ ...r, d: F.d, k: r.k * Math.pow(rho, pair), abs: 0 }, 1, 'Used a density of ' + digits(rho) + ' kg/m³.'];
    const visc = same(r.d, dim.nu) || same(r.d, dim.mu);
    if (pair > 0)
      fail(
        visc
          ? pretty(u) +
              ' is viscosity divided by density, and this field needs the viscosity itself. Multiply by the density first: in water, ' +
              digits(p.v) +
              ' ' +
              pretty(u) +
              ' is ' +
              digits((p.v * r.k * 998.2) / F.k, 3) +
              ' ' +
              pretty(unit) +
              '.'
          : 'That is a volume flow, and this field needs a mass flow. Multiply by the density first: for air at 1.2 kg/m³, ' +
              digits(p.v) +
              ' ' +
              pretty(u) +
              ' is ' +
              digits((p.v * r.k * 1.2) / F.k, 3) +
              ' ' +
              pretty(unit) +
              '.',
      );
    fail(
      visc
        ? 'That is a dynamic viscosity, and this field needs viscosity divided by density. Divide by the density first.'
        : 'That is a mass flow, and this field needs a volume flow. Divide by the density first.',
    );
  }
  function mismatch(r, unit, F, P, i, u) {
    const q = quantity(unit);
    if (P.parts.length > 1 && i) {
      const first = readings(P.parts[0].u)[0];
      if (!same(first.d, r.d)) fail('That mixes ' + describe(first) + ' with ' + describe(r) + '.');
    }
    let tip = '';
    if (same(r.d, dim.M) && same(F.d, dim.F)) tip = ' For kilogram-force, type kgf.';
    if (/^m$/i.test(u) && same(F.d, dim.T)) tip = ' For minutes, type min.';
    if (/^t$/.test(u) && same(F.d, dim.T) === false && P.parts.length === 1)
      tip = ' (t alone means tonnes. For time in a formula, write ' + P.parts[0].v + '*t.)';
    const eg = q && q.eg.length ? ', such as ' + (q.eg.length > 1 ? q.eg.join(' or ') : q.eg[0]) : '';
    fail('That is ' + describe(r) + '. This field needs ' + (q ? q.a : 'something ' + describe(F)) + eg + '.' + tip);
  }

  /* ---------- public interface ---------- */
  const api = {
    systems: SYSTEMS,
    get system() {
      return U.system;
    },
    set system(id) {
      api.set(id);
    },
    get base() {
      return U.base;
    },
    get custom() {
      return { ...U.custom };
    },
    // set('us') | set('custom', {base:'us', for:{velocity:'mph'}})
    set(system, o = {}) {
      if (!SYSTEMS.some(s => s.id === system)) return false;
      if (system === 'custom') {
        U.base = SYSTEMS.some(s => s.id === o.base && s.id !== 'custom') ? o.base : effective();
        if (o.for) {
          U.custom = {};
          for (const k in o.for) if (o.for[k] && byId.has(k) && byId.get(k).units.includes(o.for[k])) U.custom[k] = o.for[k];
        }
      }
      U.system = system;
      return true;
    },
    // choose a unit for one quantity; turns the current system into a custom mix
    prefer(q, unit) {
      const d = byId.get(q) || quantity(q);
      if (!d || !d.units.includes(unit)) return false;
      if (U.system !== 'custom') (U.base = U.system), (U.custom = {}), (U.system = 'custom');
      U.custom[d.id] = unit;
      return true;
    },
    // settings as stored in setup.general: {units, unitsBase, unitsFor}
    fromSetup(general) {
      const g = general || {};
      if (!g.units) return api.set('si');
      return api.set(g.units, { base: g.unitsBase, for: g.unitsFor || {} });
    },
    toSetup(general) {
      general.units = U.system;
      if (U.system === 'custom') (general.unitsBase = U.base), (general.unitsFor = { ...U.custom });
      return general;
    },
    read,
    why: '', // the reason the last parse() returned null
    parse(text, unit, o) {
      const r = read(text, unit, o);
      api.why = r.ok ? (r.expr === undefined ? '' : 'This field takes one number, not a formula.') : r.error;
      return r.ok && r.value !== undefined ? r.value : null;
    },
    expand(src) {
      return expand(tidyFormula(src));
    },
    // for readouts: rounded text
    show(value, unit = '', o = {}) {
      const r = known(unit);
      if (typeof value === 'string' && !isNum(value)) return { text: value, unit: pretty(unit) };
      if (!r || !r.parts.length || !isNum(value)) return { text: digits(isNum(value) ? +value : NaN, o.digits), unit: pretty(unit) };
      const t = target(unit);
      return { text: digits(convert(+value, unit, t), o.digits), unit: label(t) };
    },
    // for input boxes: nothing is lost by rounding; formulas stay as they are, in the stored unit
    edit(value, unit = '') {
      const r = known(unit);
      if (!isNum(value))
        return {
          text: value === undefined || value === null ? '' : String(value),
          unit: pretty(unit),
          formula: typeof value === 'string' && value.trim() !== '',
        };
      if (!r || !r.parts.length) return { text: exact(+value), unit: pretty(unit), formula: false };
      const t = target(unit);
      return { text: t === unit ? exact(+value) : exact(convert(+value, unit, t), v => convert(v, t, unit)), unit: label(t), formula: false };
    },
    // for plots, colour bars and tables: one label and two functions
    display(unit = '') {
      const r = known(unit);
      if (!r || !r.parts.length) return { unit: pretty(unit), to: v => v, from: v => v };
      const t = target(unit);
      return { unit: label(t), to: v => convert(v, unit, t), from: v => convert(v, t, unit) };
    },
    // round tick marks for an axis or colour bar: positions in the stored unit, labels in the shown one
    axis(lo, hi, unit = '', n = 6) {
      const d = api.display(unit);
      let a = d.to(lo),
        b = d.to(hi);
      if (a > b) [a, b] = [b, a];
      if (!(b > a)) return { unit: d.unit, ticks: [{ value: lo, text: digits(a) }] };
      const raw = (b - a) / Math.max(1, n),
        m = Math.pow(10, Math.floor(Math.log10(raw))),
        step = [1, 2, 2.5, 5, 10].map(k => k * m).find(k => k >= raw * 0.999),
        v = [];
      for (let i = Math.ceil(a / step - 1e-9); i * step <= b + 1e-9 * step; i++) v.push(i * step);
      const t = api.ticks(v.map(d.from), unit);
      return { unit: d.unit, ticks: v.map((q, i) => ({ value: d.from(q), text: t.text[i] })) };
    },
    // labels with the same number of decimals, for axes
    ticks(values, unit = '') {
      const d = api.display(unit),
        v = values.map(d.to),
        top = Math.max(...v.map(Math.abs), 0),
        gaps = v
          .slice(1)
          .map((q, i) => Math.abs(q - v[i]))
          .filter(q => q > 0),
        step = gaps.length ? Math.min(...gaps) : top || 1;
      const text =
        top >= 1e5 || (top < 1e-3 && top > 0)
          ? v.map(q => digits(q, Math.max(2, Math.min(6, 2 + Math.ceil(Math.log10(top / step))))))
          : v.map(q => (Math.abs(q) < step * 1e-9 ? 0 : q).toFixed(Math.min(10, Math.max(0, 1 - Math.floor(Math.log10(step) + 1e-9)))));
      const cut = text.some(q => q.includes('e')) ? 0 : Math.min(...text.map(q => (q.includes('.') ? /0*$/.exec(q)[0].length : 0)));
      return { unit: d.unit, text: text.map(q => (cut ? q.slice(0, -cut).replace(/\.$/, '') : q)) };
    },
    digits,
    label: unit => label(target(unit)),
    quantity(unit) {
      const q = quantity(unit);
      return q ? { id: q.id, name: q.name, a: q.a, si: q.si } : null;
    },
    get quantities() {
      return Q.map(q => ({ id: q.id, name: q.name, si: q.si, units: q.units.slice() }));
    },
    // display choices for a quantity id or a field's unit
    options(q) {
      const d = byId.get(q) || quantity(q);
      return d ? d.units.map(u => ({ unit: u, label: label(u) })) : [];
    },
    // example text for a field's placeholder or help
    hint(unit) {
      const q = quantity(unit);
      return q ? q.eg.join(' or ') : '';
    },
    to(value, from, into) {
      return convert(value, from, into);
    },
    // console: convert 65 mph m/s | 6 ft 2 in to cm | 72 F
    convert(text, o = {}) {
      try {
        return { ok: true, ...console_(String(text), o) };
      } catch (e) {
        if (e instanceof UnitError) return { ok: false, error: e.message };
        throw e;
      }
    },
  };
  const tidyFormula = s =>
    String(s)
      .replace(/[−–]/g, '-')
      .replace(/[·×](?![^[]*\])/g, '*');
  function label(t) {
    return pretty(t);
  }
  function console_(text, o) {
    const s = tidy(text).replace(/^convert\s+/i, '');
    if (!s) fail('Type a value and a unit, such as: convert 65 mph m/s');
    const known_ = u => {
      try {
        const r = readings(u);
        return r[0].std ? null : r;
      } catch (e) {
        if (e instanceof UnitError) return null;
        throw e;
      }
    };
    const run = (a, b) => {
      const rs = known_(b);
      if (!rs || !rs[0].parts.length) return null;
      const first = split(a).parts[0].u;
      if (!first) return null;
      for (const r of rs) {
        const res = read(a, b, { bare: 'stored', rho: o.rho });
        if (!res.ok) return res;
        return { value: res.value, note: res.note, r };
      }
    };
    const done = (a, b, r) => {
      const t = pretty(b.trim());
      return { value: r.value, unit: t, note: r.note, text: nice(a) + ' = ' + digits(r.value, 7) + ' ' + t };
    };
    const nice = a => {
      const p = split(a);
      return (p.sign < 0 ? '-' : '') + p.parts.map(q => exact(q.v) + ' ' + pretty(q.u.replace(/^"$/, 'in').replace(/^'$/, 'ft'))).join(' ');
    };
    let m = /^(.*?\S)\s+(?:to|into|as|->|→|=)\s+(\S.*)$/i.exec(s) || /^(.*?\S)\s*(?:->|→|=)\s*(\S.*)$/.exec(s);
    if (m) {
      const r = run(m[1], m[2]);
      if (!r) {
        readings(m[2]);
        fail('Type a value and a unit, then the unit you want, such as: convert 65 mph to m/s');
      }
      if (r.ok === false) fail(/This field/.test(r.error) ? cross(m[1], m[2]) : r.error);
      return done(m[1], m[2], r);
    }
    // no separator: try each space, from the right
    const cuts = [];
    for (let i = s.length - 1; i > 0; i--) if (s[i] === ' ') cuts.push([s.slice(0, i), s.slice(i + 1)]);
    const alt = /^(.*\S)\s+in\s+(\S.*)$/i.exec(s);
    if (alt) cuts.push([alt[1], alt[2]]);
    let worst = null;
    for (const [a, b] of cuts) {
      let r;
      try {
        r = run(a, b);
      } catch (e) {
        if (e instanceof UnitError) continue;
        throw e;
      }
      if (r && r.ok !== false) return done(a, b, r);
      if (r && r.error && known_(b) && !worst) worst = [a, b];
    }
    // only a value: list the usual alternatives
    const p = split(s);
    if (!p.parts[0].u) fail('Add a unit after the number, such as: convert 65 mph m/s');
    let r;
    try {
      r = readings(p.parts[0].u)[0];
    } catch (e) {
      if (worst && e instanceof UnitError) fail(cross(...worst));
      throw e;
    }
    if (worst && !byTag.has(tag(p.parts[p.parts.length - 1].u))) fail(cross(...worst));
    const q = Q.find(v => v.units.some(u => tag(u) === tag(p.parts[0].u))) || Q.find(v => same(known(v.si).d, r.d) && known(v.si).d[4] === r.d[4]);
    if (!q) fail('That is ' + describe(r) + '. Add the unit you want, such as: convert 65 mph m/s');
    const list = q.units
      .map(u => {
        const v = read(s, u, { bare: 'stored' });
        return v.ok ? { value: v.value, unit: label(u), text: digits(v.value, 7) + ' ' + label(u) } : null;
      })
      .filter(Boolean);
    if (!list.length) fail(read(s, q.si, { bare: 'stored' }).error);
    return { value: list[0].value, unit: list[0].unit, list, text: nice(s) + ' = ' + list.map(v => v.text).join(', ') };
  }
  function cross(a, b) {
    const u = split(a).parts[0].u,
      p = readings(u)[0],
      q = readings(b)[0];
    if (p.std) stdFlow(u);
    if (q.std) stdFlow(b);
    return 'Those measure different things: ' + describe(p) + ' and ' + describe(q) + '.';
  }
  MR.units = api;

  /* ---------- settings panel and search ---------- */
  const custom = s => s.general && s.general.units === 'custom';
  (MR.schemaExt = MR.schemaExt || []).push({
    panels: [
      {
        id: 'general', // joins the General panel
        group: 'setup',
        title: 'General',
        alias: [
          'units',
          'unit system',
          'imperial',
          'US units',
          'metric',
          'SI',
          'CGS',
          'mph',
          'psi',
          'Fahrenheit',
          'Celsius',
          'inches',
          'feet',
          'set units',
        ],
        fields: [
          { type: 'heading', label: 'Units' },
          {
            path: 'general.units',
            label: 'Show values in',
            type: 'select',
            def: 'si',
            options: SYSTEMS.map(s => [s.id, s.label + ' (' + s.text + ')']),
          },
          {
            path: 'general.unitsBase',
            label: 'Start from',
            type: 'select',
            def: 'us',
            options: SYSTEMS.filter(s => s.id !== 'custom').map(s => [s.id, s.label]),
            show: custom,
          },
          ...Q.filter(q => q.units.length > 1).map(q => ({
            path: 'general.unitsFor.' + q.id,
            label: q.name,
            type: 'select',
            def: '',
            options: [['', 'Same as the starting system'], ...q.units.map(u => [u, label(u)])],
            show: custom,
          })),
        ],
      },
    ],
    search: [
      {
        term: 'Units',
        go: 'general',
        field: 'general.units',
        alias: [
          'unit system',
          'imperial units',
          'US customary',
          'English units',
          'metric',
          'SI units',
          'CGS',
          'convert units',
          'display units',
          'set units',
        ],
      },
      { term: 'Miles per hour, feet per second', go: 'general', field: 'general.units', alias: ['mph', 'ft/s', 'fps', 'knots', 'km/h'] },
      {
        term: 'Fahrenheit and Celsius',
        go: 'general',
        field: 'general.units',
        alias: ['degrees F', 'degrees C', 'temperature units', 'Rankine', 'kelvin'],
      },
      {
        term: 'Psi, bar and inches of water',
        go: 'general',
        field: 'general.units',
        alias: ['psi', 'bar', 'inH2O', 'in wc', 'mmHg', 'atm', 'pressure units'],
      },
      {
        term: 'Cubic feet per minute, gallons per minute',
        go: 'general',
        field: 'general.units',
        alias: ['cfm', 'gpm', 'L/min', 'lpm', 'flow units'],
      },
      {
        term: 'Inches, feet and millimetres',
        go: 'general',
        field: 'general.units',
        alias: ['inch', 'feet', 'mm', 'length units', 'fractions of an inch'],
      },
      {
        term: 'BTU, horsepower and tons of cooling',
        go: 'general',
        field: 'general.units',
        alias: ['BTU/h', 'hp', 'refrigeration ton', 'heat units', 'power units'],
      },
      { term: 'Units inside a formula', go: 'general', field: 'general.units', alias: ['units in expressions', 'square brackets', 'profile in mph'] },
    ],
  });
})(typeof globalThis !== 'undefined' ? globalThis : self);
