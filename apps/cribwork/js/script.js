/* Cribwork's command language: tokenizer, parser, interpreter, help, completion, and "write a script that rebuilds this project".
   Runs in the page, in a worker and in Node. Nothing here touches the DOM and nothing is eval'd.

   One command a line. Words, numbers with units, names:
     part bar = block 100mm 20mm 10mm
     analysis s1 = static
     fix bar.x-
     force bar.x+ 500N down
     solve
     print max(stress), at

   await TR.script.run(text, host, { onLine, signal, vars }) -> { vars, out }     throws ScriptError {message, line, col, len, hint}
   host = { doc, edit(label, fn(doc)), build() -> geom, mesh() -> mesh, solve(id, onProgress) -> result, field(id, name, {set, scope, avg}),
            say(text, level), save(name, data, mime) }   plus optional reaction, probe, path, result, show, load(name) for include, record */
(function () {
  'use strict';
  const TR = globalThis.TR, S = TR.schema, v3 = TR.v3;
  const script = (TR.script = {});

  /* ================= errors ================= */
  class ScriptError extends Error {
    constructor(text, node, hint) {
      super(text);
      this.plain = true;
      this.hint = hint || '';
      this.line = node && node.line ? node.line : 0;
      this.col = node && node.col ? node.col : 0;
      const z = node ? (node.end != null ? node.end : node.e) : 0; // tokens end at e, syntax nodes at end
      this.len = node && z > node.s ? z - node.s : 1;
    }
    get where() { return this.line ? 'Line ' + this.line + ', column ' + this.col : ''; }
  }
  script.Error = ScriptError;
  const err = (node, text, hint) => { throw new ScriptError(text, node, hint); };

  /* edit distance with swaps, for "did you mean" */
  function dist(a, b) {
    const n = a.length, m = b.length;
    let p2 = null, p = Array.from({ length: m + 1 }, (_, j) => j);
    for (let i = 1; i <= n; i++) {
      const c = [i];
      for (let j = 1; j <= m; j++) {
        c[j] = Math.min(p[j] + 1, c[j - 1] + 1, p[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) c[j] = Math.min(c[j], p2[j - 2] + 1);
      }
      p2 = p; p = c;
    }
    return p[m];
  }
  function nearest(word, list) {
    const w = String(word).toLowerCase();
    let best = null, bd = Infinity;
    for (const c of list) {
      const k = String(c).toLowerCase();
      let d = dist(w, k);
      if (w.length >= 3 && (k.startsWith(w) || w.startsWith(k)) && k.length >= 3) d = Math.min(d, 1.5);
      if (d < bd) { bd = d; best = c; }
    }
    return bd <= Math.max(1, Math.min(3, w.length / 2.6)) ? best : null;
  }
  const mean = (word, list, more) => { const n = nearest(word, list); return (n ? 'Did you mean “' + n + '”?' : '') + (more ? (n ? ' ' : '') + more : ''); };
  const slug = (s) => String(s).toLowerCase().replace(/[’']/g, '').replace(/²/g, '2').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  const listWords = (a, or) => (a.length < 2 ? a.join('') : a.slice(0, -1).join(', ') + (or ? ' or ' : ' and ') + a[a.length - 1]);

  /* ================= quantities ================= 
     A plain JS number has no unit. A Qty holds the SI value, its dimensions [m, kg, s, K, angle] and, when known, the kind of quantity it is. */
  const D = (m, kg, s, K, a) => [m || 0, kg || 0, s || 0, K || 0, a || 0];
  const DIM = {
    length: D(1), area: D(2), volume: D(3), inertia: D(4), angle: D(0, 0, 0, 0, 1), force: D(1, 1, -2), moment: D(2, 1, -2), stress: D(-1, 1, -2), pressure: D(-1, 1, -2),
    linePressure: D(0, 1, -2), stiffness: D(0, 1, -2), rotStiffness: D(2, 1, -2), foundation: D(-2, 1, -2), mass: D(0, 1), density: D(-3, 1), accel: D(1, 0, -2), velocity: D(1, 0, -1),
    rotvel: D(0, 0, -1, 0, 1), time: D(0, 0, 1), freq: D(0, 0, -1), temp: D(0, 0, 0, 1), dtemp: D(0, 0, 0, 1), cte: D(0, 0, 0, -1), conductivity: D(1, 1, -3, -1), specificHeat: D(2, 0, -2, -1),
    filmCoef: D(0, 1, -3, -1), heatFlux: D(0, 1, -3), heatFlow: D(2, 1, -3), heatGen: D(-1, 1, -3), energy: D(2, 1, -2), energyDensity: D(-1, 1, -2), psdG: D(2, 0, -3), g: D(1, 0, -2),
    // named only here: fields the schema leaves without a quantity but that do have a dimension
    damping: D(0, 1, -1), massInertia: D(2, 1), rotaccel: D(0, 0, -2, 0, 1), compliance: D(1, -1, 2)
  };
  const BARE = new Set(['none', 'strain', 'cycles', 'percent', 'psdG', 'g']); // a number without a unit is taken as written
  const GUESS = ['length', 'force', 'stress', 'moment', 'area', 'volume', 'mass', 'time', 'angle', 'temp', 'density', 'accel', 'velocity', 'rotvel', 'freq', 'stiffness', 'foundation', 'inertia', 'heatFlow', 'heatFlux', 'heatGen', 'filmCoef', 'conductivity', 'specificHeat', 'cte'];
  const NAMEQ = { length: 'a length like 10mm', area: 'an area like 5cm^2', force: 'a force like 500N', moment: 'a moment like 20N*m', stress: 'a stress like 250MPa', pressure: 'a pressure like 2MPa', mass: 'a mass like 2kg', density: 'a density like 7850kg/m^3', time: 'a time like 0.5s', freq: 'a frequency like 50Hz', temp: 'a temperature like 80degC', dtemp: 'a temperature difference like 20K', angle: 'an angle like 30deg', velocity: 'a speed like 3m/s', accel: 'an acceleration like 2g', rotvel: 'a speed like 1200rpm', stiffness: 'a stiffness like 100N/mm', linePressure: 'a force per length like 5N/mm', foundation: 'a foundation stiffness like 50N/mm^3', filmCoef: 'a film coefficient like 25W/m^2/K', heatFlux: 'a heat flux like 500W/m^2', heatFlow: 'a heat flow like 20W', heatGen: 'heat per volume like 1e6W/m^3', conductivity: 'a conductivity like 50W/m/K', specificHeat: 'a specific heat like 460J/kg/K', cte: 'an expansion coefficient like 12e-6/K' };
  const sameDim = (a, b) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2] && a[3] === b[3];
  const isBareDim = (d) => !(d[0] || d[1] || d[2] || d[3] || d[4]);
  class Qty {
    constructor(v, d, q) { this.v = v; this.d = d; this.q = q || ''; }
    valueOf() { return this.v; }
  }
  script.Qty = Qty;
  const mk = (v, d, q) => (isBareDim(d) ? v : new Qty(v, d, q));
  const ofQ = (v, q) => (v == null ? null : BARE.has(q) || !DIM[q] ? v : new Qty(v, DIM[q], q));
  const isNum = (x) => typeof x === 'number' || x instanceof Qty;
  const dimOf = (x) => (x instanceof Qty ? x.d : D());

  /* name: [factor to SI, dimensions, kind of quantity, offset] */
  const inch = 0.0254, lbf = 4.4482216152605, psi = lbf / (inch * inch), lbm = 0.45359237;
  const U = {};
  const unit = (names, f, q, off) => names.split(' ').forEach((n) => { U[n] = { f, d: DIM[q] || q, q: DIM[q] ? q : '', off: off || 0 }; });
  unit('m', 1, 'length'); unit('mm', 1e-3, 'length'); unit('cm', 1e-2, 'length'); unit('dm', 0.1, 'length'); unit('km', 1e3, 'length'); unit('um µm μm micron', 1e-6, 'length'); unit('nm', 1e-9, 'length');
  unit('in inch inches', inch, 'length'); unit('ft', 0.3048, 'length'); unit('yd', 0.9144, 'length'); unit('mil thou', inch / 1000, 'length'); unit('cc', 1e-6, 'volume');
  unit('N', 1, 'force'); unit('mN', 1e-3, 'force'); unit('kN', 1e3, 'force'); unit('MN', 1e6, 'force'); unit('GN', 1e9, 'force'); unit('lbf', lbf, 'force'); unit('kip kips klbf', 1000 * lbf, 'force'); unit('kgf', TR.g0, 'force'); unit('ozf', lbf / 16, 'force'); unit('dyn', 1e-5, 'force');
  unit('Nm', 1, 'moment'); unit('Nmm', 1e-3, 'moment'); unit('kNm', 1e3, 'moment'); unit('lbfin inlbf', lbf * inch, 'moment'); unit('lbfft ftlbf', lbf * 0.3048, 'moment');
  unit('Pa', 1, 'stress'); unit('kPa', 1e3, 'stress'); unit('MPa', 1e6, 'stress'); unit('GPa', 1e9, 'stress'); unit('hPa mbar', 100, 'stress'); unit('bar', 1e5, 'stress'); unit('atm', 101325, 'stress'); unit('psi', psi, 'stress'); unit('ksi', 1e3 * psi, 'stress'); unit('Msi', 1e6 * psi, 'stress'); unit('psf', psi / 144, 'stress'); unit('ksf', (1000 * psi) / 144, 'stress');
  unit('kg', 1, 'mass'); unit('gram grams', 1e-3, 'mass'); unit('mg', 1e-6, 'mass'); unit('tonne', 1e3, 'mass'); unit('lb lbm', lbm, 'mass'); unit('oz', lbm / 16, 'mass'); unit('slug', 14.59390294, 'mass');
  unit('s sec', 1, 'time'); unit('ms', 1e-3, 'time'); unit('us µs μs', 1e-6, 'time'); unit('min', 60, 'time'); unit('hr', 3600, 'time');
  unit('Hz', 1, 'freq'); unit('kHz', 1e3, 'freq'); unit('MHz', 1e6, 'freq'); unit('rpm', Math.PI / 30, 'rotvel');
  unit('rad', 1, 'angle'); unit('mrad', 1e-3, 'angle'); unit('deg °', Math.PI / 180, 'angle'); unit('rev', 2 * Math.PI, 'angle');
  unit('K', 1, 'temp'); unit('degC °C C', 1, 'temp', 273.15); unit('degF °F F', 1 / 1.8, 'temp', 459.67);
  unit('J', 1, 'energy'); unit('mJ', 1e-3, 'energy'); unit('kJ', 1e3, 'energy'); unit('MJ', 1e6, 'energy'); unit('Btu', 1055.05585262, 'energy'); unit('kWh', 3.6e6, 'energy');
  unit('W', 1, 'heatFlow'); unit('mW', 1e-3, 'heatFlow'); unit('kW', 1e3, 'heatFlow'); unit('MW', 1e6, 'heatFlow'); unit('hp', 745.6998716, 'heatFlow');
  unit('g', TR.g0, 'accel');
  script.units = Object.keys(U);

  /* reads a unit like N/mm^2 at src[i]; null when there is none. Temperatures standing alone are absolute, inside a compound they are differences. */
  const FACTOR = /([A-Za-z°µμ]+)(\^-?\d+|[²³⁴]|[2-4](?![\d.A-Za-z_]))?/y;
  function readUnit(src, i) {
    if (src[i] === '%') return { end: i + 1, f: 0.01, d: D(), q: '', off: 0, text: '%' };
    let f = 1, d = D(), at = i, n = 0, sign = 1, first = null;
    for (;;) {
      FACTOR.lastIndex = at;
      const m = FACTOR.exec(src);
      if (!m) break;
      let u = Object.prototype.hasOwnProperty.call(U, m[1]) ? U[m[1]] : null;
      if (!u || /[\w]/.test(src[at + m[0].length] || '') ) break;
      if (m[1] === 'g' && !m[2] && /^\/((mm|cm|m|in|ft)(\^3|3|³)|cc)/.test(src.slice(at + 1, at + 8))) u = U.gram; // g/cm^3 can only be grams
      const p = sign * (m[2] ? ({ '²': 2, '³': 3, '⁴': 4 }[m[2]] || +m[2].replace('^', '')) : 1);
      f *= Math.pow(u.f, p);
      d = d.map((x, k) => x + p * u.d[k]);
      at += m[0].length; n++;
      if (n === 1) first = p === 1 ? u : null;
      const c = src[at];
      if (c === '/' || c === '*' || c === '·' || c === '⋅') {
        FACTOR.lastIndex = at + 1;
        const m2 = FACTOR.exec(src);
        if (!m2 || !Object.prototype.hasOwnProperty.call(U, m2[1])) break;
        sign = c === '/' ? -1 : c === '*' ? 1 : sign; at++; // W/m·°C is written the way the app shows it: everything after the slash divides
        continue;
      }
      break;
    }
    if (!n) return null;
    const alone = n === 1 && first;
    return { end: at, f, d, q: alone ? first.q : '', off: alone ? first.off : 0, text: src.slice(i, at) };
  }
  script.readUnit = readUnit;

  const trim = (v, digits) => {
    if (!isFinite(v)) return Number.isNaN(v) ? 'not a number' : v > 0 ? 'infinity' : '-infinity';
    if (v === 0) return '0';
    const a = Math.abs(v);
    let s = a >= 1e7 || a < 1e-4 ? v.toExponential(digits - 1) : v.toPrecision(digits);
    if (/e/.test(s)) { let [m, e] = s.split('e'); if (/\./.test(m)) m = m.replace(/\.?0+$/, ''); if (a >= 1e7 || a < 1e-4) return m + 'e' + (+e); s = String(+s); }
    return /\./.test(s) ? s.replace(/\.?0+$/, '') : s;
  };
  function guessQ(d) { for (const q of GUESS) if (sameDim(DIM[q], d) && DIM[q][4] === d[4]) return q; for (const q of GUESS) if (sameDim(DIM[q], d)) return q; return ''; }
  /* number and unit as separate strings, in the project's units */
  function shown(x, sys, digits) {
    digits = digits || 5;
    if (typeof x === 'number') return [trim(x, digits), ''];
    if (isBareDim(x.d) && !x.as) return [trim(x.v, digits), ''];
    if (x.as) return [trim((x.v / x.as.f) - x.as.off, digits), x.as.text];
    const q = x.q && DIM[x.q] && sameDim(DIM[x.q], x.d) ? x.q : guessQ(x.d);
    if (q) return [trim(TR.toShown(x.v, q, sys), digits), TR.unit(q, sys)[0]];
    const names = ['m', 'kg', 's', 'K', 'rad'], sup = (p) => (p === 1 ? '' : String(p).replace(/[-\d]/g, (c) => '⁰¹²³⁴⁵⁶⁷⁸⁹'[+c] || '⁻'));
    return [trim(x.v, digits), x.d.map((p, k) => (p ? names[k] + sup(p) : '')).filter(Boolean).join('·')];
  }
  const fmtQ = (x, sys, digits) => { const [n, u] = shown(x, sys, digits); return u ? n + (u === '°' ? '' : ' ') + u : n; };
  script.format = (x, sys, digits) => text(x, sys || 'mm', digits);

  /* ================= tokens ================= */
  const PREPS = new Set(['on', 'to', 'at', 'from', 'of', 'in', 'as', 'named', 'after', 'about', 'using', 'turned']);
  const WORDS = new Set(['if', 'else', 'elseif', 'then', 'for', 'while', 'repeat', 'end', 'function', 'return', 'break', 'skip', 'include', 'and', 'or', 'not', 'where', 'by', 'first', 'last', 'step', 'within', 'global']);
  const LISTY = new Set(['print', 'assert', 'add']);
  const ENTITY = { face: 'face', faces: 'face', edge: 'edge', edges: 'edge', vertex: 'vertex', vertices: 'vertex', corner: 'vertex', corners: 'vertex', body: 'body', bodies: 'body' };
  const isId = (c) => (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c === '_';
  const isDig = (c) => c >= '0' && c <= '9';

  /* `taken` holds names the script gives to things, so "5 m" isn't read as metres when m is a variable */
  function lex(src, taken, problems) {
    const out = [];
    let i = 0, line = 1, ls = 0, depth = 0;
    const n = src.length, NUM = /(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?/y;
    const push = (t, v, s, e, o) => { const tok = { t, v, s, e, line, col: s - ls + 1, sp: s === 0 || /\s/.test(src[s - 1]), sa: e >= n || /\s/.test(src[e]) }; if (o) Object.assign(tok, o); out.push(tok); return tok; };
    const bad = (s, e, text, hint) => { const x = new ScriptError(text, { line, col: s - ls + 1, s, e }, hint); if (problems) problems.push(x); else throw x; };
    while (i < n) {
      const c = src[i];
      if (c === '\n') {
        const last = out[out.length - 1];
        const open = depth > 0 || (last && last.t === 'op' && last.line === line && /^([,+\-*/&|=<>]|[<>!=]=|\\|[+\-*/]=)$/.test(last.v));
        if (last && last.t === 'op' && last.v === '\\') out.pop();
        if (!open) push('nl', '\n', i, i + 1);
        i++; line++; ls = i;
        continue;
      }
      if (c === ' ' || c === '\t' || c === '\r' || c === '\u00a0') { i++; continue; }
      if (c === '#' || (c === '/' && src[i + 1] === '/')) {
        let e = src.indexOf('\n', i); if (e < 0) e = n;
        push('com', src.slice(i, e), i, e); i = e; continue;
      }
      if (c === '"' || c === '“' || c === "'" || c === '‘') {
        const close = { '"': '"', '“': '”', "'": "'", '‘': '’' }[c];
        let e = i + 1;
        while (e < n && src[e] !== close && src[e] !== '\n') e++;
        if (src[e] !== close) { bad(i, e, 'This text has no closing quote.', 'Add ' + close + ' at the end.'); push('str', src.slice(i + 1, e), i, e, { raw: c === "'" || c === '‘' }); i = e; continue; }
        push('str', src.slice(i + 1, e), i, e + 1, { raw: c === "'" || c === '‘' }); i = e + 1; continue;
      }
      const prev = out[out.length - 1], tight = prev && prev.e === i && (prev.t === 'id' || (prev.t === 'op' && (prev.v === ')' || prev.v === ']')));
      if (c === '.' && tight) {
        push('op', '.', i, i + 1); i++;
        // a side of a part: bar.x+  bar.z-    (bar.x - 3 and bar.x-3mm stay sums)
        const m = /^([xyz])([+-])(?![\w(])(?!\.\d)/.exec(src.slice(i, i + 4));
        if (m) { push('id', m[0], i, i + 2, { side: true }); i += 2; continue; }
        if (isDig(src[i])) { let e = i; while (isDig(src[e])) e++; push('id', src.slice(i, e), i, e); i = e; }
        continue;
      }
      if (isDig(c) || (c === '.' && isDig(src[i + 1] || ''))) {
        NUM.lastIndex = i;
        const m = NUM.exec(src);
        let e = i + m[0].length, u = null, us = e;
        if (/[A-Za-z°µμ%]/.test(src[e] || '')) {
          u = readUnit(src, e);
          if (!u) { let k = e; while (k < n && /[\w°µμ^/²³]/.test(src[k])) k++; const w = src.slice(e, k); bad(e, k, '“' + w + '” isn’t a unit I know.', mean(w, script.units)); push('num', +m[0], i, k); i = k; continue; }
        } else if (/[ \t]/.test(src[e] || '')) {
          const g = /^[ \t]+/.exec(src.slice(e, e + 20))[0].length, k = readUnit(src, e + g);
          if (k && k.text !== '%' && !/^\s*(=(?!=)|\.|\()/.test(src.slice(k.end, k.end + 12)) && !(taken && taken.has(k.text))) { u = k; us = e + g; }
        }
        push('num', +m[0], i, u ? u.end : e, { unit: u, us, ne: e }); i = u ? u.end : e;
        continue;
      }
      if (isId(c)) {
        let e = i + 1;
        while (e < n && (isId(src[e]) || isDig(src[e]))) e++;
        push('id', src.slice(i, e), i, e); i = e; continue;
      }
      if (c === '`') { let e = src.indexOf('`', i + 1); if (e < 0 || src.slice(i, e).includes('\n')) { bad(i, i + 1, 'This name has no closing `.'); i++; continue; } push('id', src.slice(i + 1, e), i, e + 1, { quoted: true }); i = e + 1; continue; }
      const two = src.slice(i, i + 2);
      if (['==', '!=', '<=', '>=', '<>', '+=', '-=', '*=', '/=', '**'].includes(two)) { push('op', { '<>': '!=', '**': '^' }[two] || two, i, i + 2); i += 2; continue; }
      const alt = { '≤': '<=', '≥': '>=', '≠': '!=', '×': '*', '·': '*', '÷': '/', '−': '-' }[c];
      if (alt || '+-*/^()[]{},=<>&|.:;\\'.includes(c)) {
        if (c === '(' || c === '[' || c === '{') depth++;
        if (c === ')' || c === ']' || c === '}') depth = Math.max(0, depth - 1);
        push('op', alt || c, i, i + 1); i++; continue;
      }
      bad(i, i + 1, '“' + c + '” can’t be used here.'); i++;
    }
    push('nl', '', n, n);
    push('eof', '', n, n);
    return out;
  }
  /* names given on the left of "=" at the start of a line, as loop variables or as function inputs */
  function names(src) {
    const s = new Set();
    for (const m of src.matchAll(/^[ \t]*(?:[A-Za-z_]\w*[ \t]+)?([A-Za-z_]\w*)[ \t]*=(?!=)/gm)) s.add(m[1]);
    for (const m of src.matchAll(/\bfor[ \t]+([A-Za-z_]\w*)/g)) s.add(m[1]);
    for (const m of src.matchAll(/^[ \t]*function[ \t]+\w+[ \t]*\(([^)]*)\)/gm)) m[1].split(',').forEach((a) => s.add(a.split('=')[0].trim()));
    return s;
  }

  /* ================= parser ================= */
  class Parser {
    constructor(src, o) {
      this.src = src; this.problems = o && o.collect ? [] : null;
      const taken = names(src);
      if (o && o.known) for (const k of o.known) taken.add(k);
      this.k = lex(src, taken, this.problems).filter((t) => t.t !== 'com');
      this.p = 0;
    }
    get t() { return this.k[this.p]; }
    peek(n) { return this.k[Math.min(this.p + (n || 1), this.k.length - 1)]; }
    op(v) { return this.t.t === 'op' && this.t.v === v; }
    word(w) { return this.t.t === 'id' && !this.t.quoted && this.t.v === w; }
    eat() { return this.k[this.p++]; }
    take(v, why) { if (this.op(v)) return this.eat(); err(this.t, 'Expected “' + v + '”' + (why ? ' ' + why : '') + ', found ' + this.name(this.t) + '.'); }
    name(t) { return t.t === 'nl' || t.t === 'eof' ? 'the end of the line' : '“' + (t.t === 'str' ? '"' + t.v + '"' : this.src.slice(t.s, t.e)) + '”'; }
    get eol() { return this.t.t === 'nl' || this.t.t === 'eof' || this.op(';') || (!!this.inline && this.word('else')); }
    span(a, node) { const z = this.k[this.p - 1] || a; return Object.assign(node, { line: a.line, col: a.col, s: a.s, end: Math.max(z.e, a.e) }); }

    program() {
      const body = this.block([]);
      if (this.t.t !== 'eof') {
        const w = this.t.v, x = new ScriptError('“' + w + '” has nothing to close or belong to.', this.t, w === 'end' ? 'There is one “end” too many, or a block above was closed early.' : '');
        if (!this.problems) throw x;
        this.problems.push(x); this.eat(); body.push(...this.program());
      }
      return body;
    }
    skipLine() { while (this.t.t !== 'nl' && this.t.t !== 'eof') this.p++; }
    block(stops) {
      const out = [];
      for (;;) {
        while (this.t.t === 'nl' || this.op(';')) this.p++;
        if (this.t.t === 'eof') return out;
        if (this.t.t === 'id' && !this.t.quoted && ['end', 'else', 'elseif'].includes(this.t.v) && !(this.peek().t === 'op' && this.peek().v === '=')) return out;
        try {
          const s = this.statement();
          if (s) out.push(s);
          if (!this.eol) err(this.t, 'Didn’t expect ' + this.name(this.t) + ' here.', this.t.t === 'num' && this.k[this.p - 1].side ? 'For a subtraction put a space before the minus sign as well.' : '');
        } catch (x) {
          if (!this.problems || !(x instanceof ScriptError)) throw x;
          this.problems.push(x); this.skipLine();
        }
      }
    }
    close(a, what) {
      if (this.word('end')) { this.eat(); if (this.t.t === 'id' && [what, 'function', 'if', 'for', 'while', 'repeat'].includes(this.t.v)) this.eat(); return; }
      const x = new ScriptError('This “' + what + '” has no matching “end”.', a, 'Add a line with “end” after the last line that belongs to it.');
      x.open = true;
      throw x;
    }
    statement() {
      const a = this.t;
      if (a.t === 'id' && !a.quoted && !(this.peek().t === 'op' && ['=', '+=', '-=', '*=', '/='].includes(this.peek().v))) {
        switch (a.v) {
          case 'if': return this.ifs(a);
          case 'for': return this.fors(a);
          case 'while': { this.eat(); const c = this.expr(); this.opt('do'); const body = this.block(); this.close(a, 'while'); return this.span(a, { k: 'while', c, body }); }
          case 'repeat': { this.eat(); const c = this.expr(); this.opt('times'); const body = this.block(); this.close(a, 'repeat'); return this.span(a, { k: 'repeat', c, body }); }
          case 'function': return this.func(a);
          case 'return': { this.eat(); const e = this.eol ? null : this.expr(); return this.span(a, { k: 'return', e }); }
          case 'break': this.eat(); return this.span(a, { k: 'break' });
          case 'skip': this.eat(); return this.span(a, { k: 'skip' });
          case 'include': { this.eat(); const e = this.expr(); return this.span(a, { k: 'include', e }); }
          case 'global': { this.eat(); const g = []; while (!this.eol) { if (this.op(',')) { this.eat(); continue; } if (this.t.t !== 'id') err(this.t, 'Expected a variable name.'); g.push(this.eat().v); } return this.span(a, { k: 'global', g }); }
        }
      }
      // assignment: name = , name.field = , name[2] =
      if (a.t === 'id') {
        const save = this.p;
        let j = this.p + 1, d = 0;
        while (this.k[j].t !== 'nl' && this.k[j].t !== 'eof') {
          const t = this.k[j];
          if (t.t === 'op') {
            if (t.v === '[' || t.v === '(') { if (!d && t.sp) break; d++; } else if (t.v === ']' || t.v === ')') d--; else if (!d && t.v !== '.') break;
          } else if (!d && !(this.k[j - 1].t === 'op' && this.k[j - 1].v === '.')) break;
          j++;
        }
        const t = this.k[j];
        if (t.t === 'op' && ['=', '+=', '-=', '*=', '/='].includes(t.v)) {
          const target = this.postfix(false);
          this.p = j + 1;
          if (this.eol) err(this.t, 'Expected a value after “' + t.v + '”.');
          let value = this.expr();
          if (this.op(',')) { const list = [value]; while (this.op(',')) { this.eat(); list.push(this.expr()); } value = this.span(a, { k: 'arr', a: list }); }
          return this.span(a, { k: 'assign', op: t.v, target, value });
        }
        this.p = save;
      }
      // command: a word followed by something that can't continue an expression
      if (a.t === 'id') {
        const b = this.peek();
        const cont = b.t === 'op' && (b.v === '.' ? !b.sp : b.v === '(' ? !b.sp : b.v === '[' ? !b.sp : /^(\*|\/|\^|==|!=|<|>|<=|>=|&|\|)$/.test(b.v) || ((b.v === '+' || b.v === '-') && b.sa));
        if (!cont && !(ENTITY[a.v] && b.t === 'id' && ['of', 'where', 'by'].includes(b.v)) && !['not'].includes(a.v)) {
          const next = b.t === 'id' && !b.quoted && (['and', 'or', 'within'].includes(b.v) || (['of', 'on', 'at', 'in'].includes(b.v) && !isCommand(a.v)));
          if (!next) return this.command();
        }
      }
      const e = this.expr();
      const list = [e];
      while (this.op(',')) { this.eat(); list.push(this.expr()); }
      return this.span(a, { k: 'expr', list });
    }
    opt(w) { if (this.word(w)) this.eat(); if (this.op(':')) this.eat(); }
    ifs(a) {
      this.eat();
      const arms = [];
      let c = this.expr(), other = null;
      this.opt('then');
      if (!this.eol) { this.inline = true; let s; try { s = this.statement(); } finally { this.inline = false; } arms.push({ c, body: [s] }); if (this.word('else')) { this.eat(); other = [this.statement()]; } return this.span(a, { k: 'if', arms, other }); }
      arms.push({ c, body: this.block() });
      for (;;) {
        if (this.word('elseif') || (this.word('else') && this.peek().t === 'id' && this.peek().v === 'if')) {
          if (this.eat().v === 'else') this.eat();
          c = this.expr(); this.opt('then'); arms.push({ c, body: this.block() });
        } else if (this.word('else') && !other) { this.eat(); this.opt('then'); other = this.block(); } else break;
      }
      this.close(a, 'if');
      return this.span(a, { k: 'if', arms, other });
    }
    fors(a) {
      this.eat();
      if (this.t.t !== 'id') err(this.t, 'Expected a name for the loop variable, like “for i = 1 to 10”.');
      const v = this.eat().v;
      let n;
      if (this.word('in')) { this.eat(); n = { k: 'for', v, list: this.expr() }; } else {
        this.take('=', 'or “in” after the loop variable');
        n = { k: 'for', v, from: this.expr() };
        if (!this.word('to')) err(this.t, 'Expected “to” and the last value, found ' + this.name(this.t) + '.', 'For example “for i = 1 to 10”, or “for h in [5mm, 10mm]”.');
        this.eat(); n.to = this.expr();
        if (this.word('step')) { this.eat(); n.step = this.expr(); }
      }
      this.opt('do');
      n.body = this.block(); this.close(a, 'for');
      return this.span(a, n);
    }
    func(a) {
      this.eat();
      if (this.t.t !== 'id') err(this.t, 'Expected a name for the function.');
      const name = this.eat().v, params = [];
      if (this.op('(')) {
        this.eat();
        while (!this.op(')')) {
          if (this.t.t !== 'id') err(this.t, 'Expected the name of an input, found ' + this.name(this.t) + '.');
          const p = { name: this.eat().v };
          if (this.op('=')) { this.eat(); p.def = this.expr(); }
          params.push(p);
          if (!this.op(')')) this.take(',', 'between inputs');
        }
        this.eat();
      }
      const body = this.block(); this.close(a, 'function');
      return this.span(a, { k: 'func', name, params, body });
    }

    command() {
      const a = this.eat(), args = [];
      if (LISTY.has(a.v)) { // print, assert, add: whole expressions with commas between them
        while (!this.eol) {
          const b = this.t;
          if (this.op(',')) { this.eat(); continue; }
          if (args.length && (this.word('to') || this.word('as'))) { this.eat(); args.push(this.span(b, { a: 'prep', w: b.v, e: this.expr() })); continue; }
          args.push(this.span(b, { a: 'pos', e: this.expr() }));
          if (!this.eol && !this.op(',') && !this.word('to') && !this.word('as')) err(this.t, 'Didn’t expect ' + this.name(this.t) + ' here.', 'Put commas between the things to ' + a.v + '.');
        }
        return this.span(a, { k: 'cmd', name: a.v, tok: a, args });
      }
      if ((a.v === 'units' || a.v === 'help') && this.t.t === 'id') { while (this.t.t === 'id') { const b = this.eat(); args.push(this.span(b, { a: 'pos', e: this.span(b, { k: 'id', name: b.v }) })); } return this.span(a, { k: 'cmd', name: a.v, tok: a, args }); } // “in” and “if” are plain words here
      while (!this.eol) {
        if (this.op(',')) { this.eat(); continue; }
        if (this.t.t === 'id' && !this.t.quoted && ['with', 'and'].includes(this.t.v) && this.peek().t !== 'op') { this.eat(); continue; }
        const b = this.t;
        if ((b.t === 'id' || b.t === 'str') && !b.side && this.peek().t === 'op' && this.peek().v === '=') {
          this.eat(); this.eat();
          if (this.eol) err(this.t, 'Expected a value after “' + this.src.slice(b.s, b.e) + ' =”.');
          const next = this.peek(), prep = this.t.t === 'id' && ((next.t === 'op' && next.v === '=') || (PREPS.has(this.t.v) && !(this.t.v === 'on' && this.valueEnds(1)))); // “m = rho=…” and “m = on …”: only a name so far
          args.push(this.span(b, { a: 'key', name: b.t === 'str' ? null : b.v, nameStr: b.t === 'str' ? this.string(b) : null, tok: b, e: prep ? null : this.expr(true) }));
          continue;
        }
        if (b.t === 'id' && !b.quoted && PREPS.has(b.v) && !(this.peek().t === 'op' && this.peek().v === '.' && !this.peek().sp)) {
          this.eat();
          if (this.eol) err(this.t, 'Expected something after “' + b.v + '”.');
          args.push(this.span(b, { a: 'prep', w: b.v, e: this.expr(true) }));
          continue;
        }
        if (b.t === 'id' && !b.quoted && ['where', 'by'].includes(b.v)) { // refine whatever selection came before
          args.push(this.span(b, { a: 'tail', q: this.tail({}) }));
          continue;
        }
        args.push(this.span(b, { a: 'pos', e: this.expr(true) }));
      }
      return this.span(a, { k: 'cmd', name: a.v, tok: a, args });
    }
    /* is the word n tokens on the end of a value? tells "large=on" from "x = on bar.x-" */
    valueEnds(n) { const t = this.peek(n); return t.t === 'nl' || t.t === 'eof' || (t.t === 'op' && /[,;)\]]/.test(t.v)) || (t.t === 'id' && (PREPS.has(t.v) || (this.peek(n + 1).t === 'op' && this.peek(n + 1).v === '='))); }

    /* ---- expressions. `cmd` is true for an argument typed directly after a command, where a space separates arguments:
       "move bar 10mm -5mm" has two values, "move bar 10mm - 5mm" one. ---- */
    expr(cmd) { return this.or(cmd); }
    or(cmd) { const a = this.t; let l = this.and(cmd); while (this.word('or')) { this.eat(); l = this.span(a, { k: 'or', l, r: this.and(cmd) }); } return l; }
    and(cmd) { const a = this.t; let l = this.not(cmd); while (this.word('and') && !cmd) { this.eat(); l = this.span(a, { k: 'and', l, r: this.not(cmd) }); } return l; }
    not(cmd) { const a = this.t; if (this.word('not')) { this.eat(); return this.span(a, { k: 'not', e: this.not(cmd) }); } return this.cmp(cmd); }
    cmp(cmd) {
      const a = this.t;
      let l = this.sum(cmd);
      while (this.t.t === 'op' && ['=', '==', '!=', '<', '>', '<=', '>='].includes(this.t.v)) {
        const o = this.eat().v;
        l = this.span(a, { k: 'cmp', o: o === '==' ? '=' : o, l, r: this.sum(cmd) });
        if (this.word('within')) { this.eat(); l.tol = this.sum(cmd); this.span(a, l); }
      }
      return l;
    }
    splits(cmd) { return cmd && this.t.sp && !this.t.sa; }
    sum(cmd) {
      const a = this.t;
      let l = this.mul(cmd);
      while (this.t.t === 'op' && (this.t.v === '+' || this.t.v === '-' || this.t.v === '|') && !this.splits(cmd)) { const o = this.eat(); l = this.span(a, { k: 'bin', o: o.v === '|' ? '+' : o.v, ot: o, l, r: this.mul(cmd) }); }
      if (this.word('in') && !cmd) {
        this.eat();
        const b = this.t, u = b.t === 'id' ? readUnit(this.src, b.s) : null;
        if (!u) err(b, 'Expected a unit after “in”, found ' + this.name(b) + '.', b.t === 'id' ? mean(b.v, script.units) : 'For example “max(stress) in MPa”.');
        while (this.t.s < u.end) this.p++;
        l = this.span(a, { k: 'as', e: l, u });
      }
      return l;
    }
    mul(cmd) {
      const a = this.t;
      let l = this.unary(cmd);
      while (this.t.t === 'op' && (this.t.v === '*' || this.t.v === '/' || this.t.v === '&')) { const o = this.eat(); l = this.span(a, { k: 'bin', o: o.v, ot: o, l, r: this.unary(cmd) }); }
      return l;
    }
    unary(cmd) {
      const a = this.t;
      if (this.op('-') || this.op('+')) { this.eat(); return this.span(a, { k: 'un', o: a.v, e: this.unary(cmd) }); }
      const l = this.postfix(cmd);
      if (this.op('^')) { const o = this.eat(); return this.span(a, { k: 'bin', o: '^', ot: o, l, r: this.unary(cmd) }); }
      return l;
    }
    postfix(cmd, plain) {
      const a = this.t;
      let l = this.primary(cmd);
      for (;;) {
        if (this.op('.') && !this.t.sp) {
          this.eat();
          if (this.t.t !== 'id') err(this.t, 'Expected a name after the dot, found ' + this.name(this.t) + '.');
          l = this.span(a, { k: 'dot', e: l, name: this.t.v, tok: this.t, side: !!this.eat().side });
          this.span(a, l);
        } else if (this.op('(') && !(cmd && this.t.sp)) {
          this.eat(); l = this.span(a, { k: 'call', f: l, args: this.callArgs() }); this.span(a, l);
        } else if (this.op('[') && !(this.t.sp)) {
          this.eat(); const i = this.expr(); this.take(']'); l = this.span(a, { k: 'idx', e: l, i });
        } else if (!cmd && !plain && this.t.t === 'id' && !this.t.quoted && ['of', 'on', 'at'].includes(this.t.v)) {
          const w = this.eat().v;
          if (l.k !== 'query') l = { k: 'query', e: l };
          l[w] = this.postfix(false, true);
          this.span(a, l);
        } else return l;
      }
    }
    callArgs() {
      const args = [];
      while (!this.op(')')) {
        const b = this.t;
        if (b.t === 'id' && this.peek().t === 'op' && this.peek().v === '=') { this.eat(); this.eat(); args.push(this.span(b, { key: b.v, e: this.expr() })); } else args.push(this.span(b, { e: this.expr() }));
        if (!this.op(')')) this.take(',', 'or “)”');
      }
      this.eat();
      return args;
    }
    tail(q) {
      for (;;) {
        if (this.word('where')) { this.eat(); const c = this.expr(); q.where = q.where ? { k: 'and', l: q.where, r: c, line: c.line, col: c.col, s: c.s, end: c.end } : c; } else if (this.word('by')) { this.eat(); q.by = this.sum(); } else if (this.word('first') || this.word('last')) { q.cut = this.eat().v; q.n = this.t.t === 'num' ? this.eat().v : 1; } else return q;
      }
    }
    /* "text with {values}": pieces are parsed now so mistakes show before anything runs */
    string(tok) {
      const s = tok.v;
      if (tok.raw || !s.includes('{')) return { k: 'str', v: s, line: tok.line, col: tok.col, s: tok.s, end: tok.e };
      const parts = [];
      let i = 0, buf = '';
      while (i < s.length) {
        if (s[i] === '{' && s[i + 1] === '{') { buf += '{'; i += 2; continue; }
        if (s[i] === '}' && s[i + 1] === '}') { buf += '}'; i += 2; continue; }
        if (s[i] !== '{') { buf += s[i++]; continue; }
        const e = s.indexOf('}', i);
        if (e < 0) err({ line: tok.line, col: tok.col + 1 + i, s: 0, e: 1 }, 'This “{” in the text has no “}”.', 'Write {{ for a plain brace.');
        let body = s.slice(i + 1, e), digits = 0;
        const m = /:\s*(\d+)\s*$/.exec(body);
        if (m) { digits = +m[1]; body = body.slice(0, m.index); }
        const off = tok.col + 1 + i;
        let sub;
        try { sub = new Parser(body); } catch (x) { x.line = tok.line; x.col += off; throw x; }
        for (const t of sub.k) { t.line = tok.line; t.col += off; }
        if (sub.eol) err({ line: tok.line, col: off, s: 0, e: 2 }, 'There is nothing between these braces.');
        const ex = sub.expr();
        if (!sub.eol) err(sub.t, 'Didn’t expect ' + sub.name(sub.t) + ' inside the braces.');
        if (buf) parts.push(buf); buf = '';
        parts.push({ e: ex, digits });
        i = e + 1;
      }
      if (buf) parts.push(buf);
      return { k: 'tpl', parts, line: tok.line, col: tok.col, s: tok.s, end: tok.e };
    }
    primary(cmd) {
      const a = this.t;
      if (a.t === 'num') { this.eat(); return this.span(a, { k: 'num', v: a.v, u: a.unit }); }
      if (a.t === 'str') { this.eat(); return this.string(a); }
      if (this.op('(')) { this.eat(); const was = this.inner; this.inner = false; const e = this.expr(); this.inner = was; this.take(')', 'to close the bracket'); return this.span(a, { k: 'par', e }); }
      if (this.op('[')) {
        this.eat();
        const list = [];
        while (!this.op(']')) { list.push(this.expr()); if (!this.op(']')) this.take(',', 'or “]”'); }
        this.eat();
        return this.span(a, { k: 'arr', a: list });
      }
      if (a.t === 'id') {
        const b = this.peek();
        if (!a.quoted && ENTITY[a.v] && b.t === 'id' && ['of', 'where', 'by', 'first', 'last'].includes(b.v)) {
          this.eat();
          const q = { k: 'sel', kind: ENTITY[a.v] };
          if (this.word('of')) { this.eat(); const was = this.inner; this.inner = true; q.of = this.postfix(false, true); this.inner = was; } // “faces of edges of a where …”: the condition is about the faces
          if (!this.inner) this.tail(q);
          return this.span(a, q);
        }
        if (!a.quoted && WORDS.has(a.v) && !['last', 'first', 'step', 'by'].includes(a.v)) err(a, '“' + a.v + '” can’t be used here.', a.v === 'end' ? 'Put “end” on its own line.' : '');
        this.eat();
        return this.span(a, { k: 'id', name: a.v, quoted: !!a.quoted });
      }
      err(a, a.t === 'nl' || a.t === 'eof' ? 'Something is missing at the end of this line.' : 'Expected a value, found ' + this.name(a) + '.');
    }
  }
  script.parse = (text, o) => new Parser(String(text), o).program();
  /* every syntax problem in a script, for marks in the editor */
  script.check = function (text) {
    let p;
    try { p = new Parser(String(text), { collect: true }); p.program(); } catch (x) { if (x instanceof ScriptError) return [...((p && p.problems) || []), x]; throw x; }
    return p.problems.concat(checkWords(text));
  };
  /* a console line that opens a block or a bracket wants more lines before it runs */
  script.needsMore = function (text) {
    try { new Parser(text).program(); } catch (x) { if (x.open) return true; }
    let d = 0;
    try { for (const t of lex(text, null, [])) if (t.t === 'op') { if ('([{'.includes(t.v)) d++; if (')]}'.includes(t.v)) d--; } } catch (x) { return false; }
    return d > 0 || /[,\\]\s*$/.test(text);
  };

  /* ================= names: what people type for each kind of object and field ================= */
  const ALIAS = {
    analysis: { static: 'stress structural', modal: 'modes vibration frequencies', harmonic: 'sweep_response frequency_response', transient: 'dynamic', explicit: 'impact drop', buckling: 'buckle', spectrum: 'shock response_spectrum', random: 'psd_response', thermal: 'heat steady_thermal', thermalT: 'transient_thermal thermal_transient heating', topo: 'optimize optimise topology' },
    shape: { box: 'block brick', cyl: 'cylinder rod', tube: 'pipe', sphere: 'ball', plateHole: 'plate holed_plate', bracket: 'angle_bracket', ibeam: 'i_beam', channel: 'c_channel', bolt: 'hexbolt', disk: 'disc rotor', fin: 'heatsink fins', extrude: 'extrusion extruded', revolve: 'lathe revolved turned_profile', sheet: 'flat', sheetProfile: 'profile outline', shellCyl: 'shell thin_tube', beamLine: 'beam bar_line', frame: 'truss' },
    load: { fixed: 'fix clamp', disp: 'displacement hold', frictionless: 'roller slide', compOnly: 'compression_only', cylSup: 'pin', elasticSup: 'foundation', simpleSup: 'simple', fixedRot: 'norotation', force: '', hydro: 'hydrostatic', linePressure: 'line_load', moment: 'torque', bolt: 'pretension preload', accel: 'acceleration', rotvel: 'spin', tempLoad: 'body_temperature', baseExc: 'shake', psdIn: 'psd', temp: 'temperature', insulated: 'insulate', heatGen: 'heat_generation', heatFlux: 'heat_flux', heatFlow: 'heat_flow', remoteDisp: 'remote_displacement', rigidWall: 'wall', initVel: 'initial_velocity launch' },
    connection: { contact: '', joint: '', spring: '', beamConn: 'link', pointMass: 'point_mass' },
    meshLocal: { size: '', method: '', refine: '', contactSize: '' },
    result: { deform: 'deformation displacement deflection', vonMises: 'stress von_mises seqv mises', eqStrain: 'strain', plasticStrain: 'plastic plastic_strain', heatFluxR: 'flux heat_flux', safety: 'safety factor_of_safety', density: 'layout', contactTool: 'contact_pressure', beamForces: 'axial_force', maxShear: 'shear max_shear', thermalStrain: 'thermal_strain', custom: 'formula', temperature: '', velocity: '', acceleration: '', principal: '', intensity: 'tresca', energy: '', error: '', fatigue: 'life' }
  };
  /* short words for fields, beside the key itself and the label shown in the app */
  const SHORT = {
    modes: 'nModes', duration: 'tEnd', end: 'tEnd', step: 'dt', nlgeom: 'large', substeps: 'sub0', fmin: 'fMin', fmax: 'fMax', points: 'nf nodes n', size: 'mag', magnitude: 'mag', value: 'mag', direction: 'dir', along: 'dir', x: 'ux', y: 'uy', z: 'uz',
    pressure: 'p', temperature: 'T', temp: 'T', film: 'h', ambient: 'T', material: 'mat', thickness: 'thick t', section: 'sec', sizes: 'dims', friction: 'mu', stiffness: 'k', damping: 'c zeta', preload: 'F preload', mass: 'm', density: 'rho', youngs: 'E', modulus: 'E', poisson: 'nu', yield: 'Sy', ultimate: 'Su', expansion: 'alpha', conductivity: 'k', specific_heat: 'cp', tangent: 'Et',
    speed: 'w', emissivity: 'eps', component: 'comp', averaging: 'avg', radius: 'r', diameter: 'dia', height: 'h', length: 'l', width: 'w', center: 'c', centre: 'c', origin: 'o', divisions: 'div', behaviour: 'behave', behavior: 'behave', members: 'members', field: 'field', formula: 'expr', outline: 'pts', start: 'a', order: 'order', keep: 'keep', load: 'load', heat: 'Q', flux: 'q', scale: 'scale', time: 'set', values: 'vals', velocity: 'v0', inner: 'ri', outer: 'ro', layer: 'layer', frequencies: 'nf', mode: 'set', axis: 'dir axis', damping_ratio: 'zeta', point: 'p at o surf'
  };
  const words = (s) => (s ? s.split(' ') : []);
  const lc = (s) => String(s).toLowerCase();
  const kindNames = {};
  for (const g of ['analysis', 'shape', 'load', 'connection', 'meshLocal', 'result']) {
    const m = (kindNames[g] = new Map());
    const add = (n, k) => { if (n && !m.has(lc(n))) m.set(lc(n), k); };
    for (const k in S[g]) { add(k, k); }
    for (const k in S[g]) { words((ALIAS[g] || {})[k]).forEach((w) => { add(w, k); add(w.replace(/_/g, ''), k); }); }
    for (const k in S[g]) { const s = slug(S[g][k].label); add(s, k); add(s.replace(/_/g, ''), k); }
  }
  const kindOf = (group, word) => kindNames[group].get(lc(word)) || null;
  const primaryName = (group, kind) => { const a = words((ALIAS[group] || {})[kind]); return a[0] || (kind === lc(kind) ? kind : slug(S[group][kind].label)); };
  /* the first of these that exists wins: exact key, short word, label, same letters in another case, start of the label */
  function findField(fields, name) {
    let f = fields.find((x) => x.k === name);
    if (f) return f;
    for (const k of words(SHORT[lc(name)])) if ((f = fields.find((x) => x.k === k))) return f;
    const n = lc(name);
    f = fields.find((x) => slug(x.label) === n) || fields.find((x) => lc(x.k) === n) || fields.find((x) => slug(x.label).replace(/_/g, '') === n.replace(/_/g, ''));
    if (f) return f;
    if (n.length >= 3) { const c = fields.filter((x) => slug(x.label).startsWith(n)); if (c.length === 1) return c[0]; }
    return null;
  }
  const EXTRAQ = { spring: { c: 'damping' }, pointMass: { Ix: 'massInertia', Iy: 'massInertia', Iz: 'massInertia' }, rotacc: { a: 'rotaccel' }, material: { d1: 'compliance' } };
  const quantityOf = (f, kind) => (EXTRAQ[kind] && EXTRAQ[kind][f.k]) || f.q || 'none';
  const fieldNames = (fields) => fields.map((f) => f.k);

  /* ================= values ================= */
  /* geometry picked from parts: the plain `scope` the document stores, plus set operations */
  class Sel { constructor(kind, items, label) { this.kind = kind; this.items = items; this.label = label || ''; } }
  class Ref { constructor(g, id, name) { this.g = g; this.id = id; this.name = name; } } // points at an object of the project by id
  class Field { constructor(kind, o) { this.kind = kind; this.o = o || {}; } } // a result such as stress.x, before it is read anywhere
  class Query { constructor(f) { this.f = f; this.of = null; this.on = null; this.set = null; this.p = null; } }
  class Table { constructor(name, cols) { this.name = name; this.cols = cols; this.rows = []; } }
  class Func { constructor(name, params, body) { this.name = name; this.params = params; this.body = body; } }
  const FREE = { free: true }, ALL = { all: true };
  Object.assign(script, { Sel, Ref, Field, Table });
  const dirOf = (d) => { const a = d.slice(); a.dir = true; return a; };
  const DIRS = { up: [0, 0, 1], down: [0, 0, -1], left: [-1, 0, 0], right: [1, 0, 0], back: [0, 1, 0], front: [0, -1, 0], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };
  const SIDES = { top: 'z+', bottom: 'z-', left: 'x-', right: 'x+', front: 'y-', back: 'y+' };
  const CONST = { pi: Math.PI, on: true, off: false, true: true, false: false, yes: true, no: false, free: FREE, all: ALL, everything: ALL, none: null, infinity: Infinity };
  const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many || one + 's');
  const KINDWORD = { face: ['face', 'faces'], edge: ['edge', 'edges'], vertex: ['corner', 'corners'], body: ['body', 'bodies'] };

  const fieldDef = (f) => S.result[f.kind];
  const fieldObj = (f) => Object.assign(S.defaults(fieldDef(f)), f.o);
  const fieldKey = (f) => { const d = fieldDef(f); return d.field ? d.field(fieldObj(f)) : f.kind; };
  function fieldQ(f) { const d = fieldDef(f), o = fieldObj(f); if (f.kind === 'fatigue' && o.show !== 'life') return o.show === 'alt' ? 'stress' : 'none'; if (f.kind === 'contactTool') return { pressure: 'pressure', friction: 'pressure', gap: 'length', penetration: 'length', slide: 'length' }[o.show] || 'none'; if (f.kind === 'beamForces') return /moment|torsion/.test(o.show) ? 'moment' : o.show === 'combined' ? 'stress' : 'force'; return d.q; }
  function fieldLabel(f) { const d = fieldDef(f), o = fieldObj(f), bits = []; for (const x of d.fields) if (x.t === 'opt' && Array.isArray(x.opts) && x.k !== 'avg' && o[x.k] !== x.d) { const p = x.opts.find((q) => q[0] === o[x.k]); if (p) bits.push(p[1]); } if (['deformDir', 'normalStress', 'shearStress', 'heatFluxDir', 'normalStrain', 'shearStrain', 'principal', 'prinStrain'].includes(f.kind)) { const c = d.fields.find((x) => x.k === 'comp').opts.find((q) => q[0] === o.comp); return d.label + ' ' + (c ? c[1] : ''); } return d.label + (bits.length ? ', ' + bits.join(', ').toLowerCase() : ''); }
  /* stress.x, stress.xy, stress.1, deformation.z, safety.tresca ... */
  const FAMILY = {
    vonMises: { x: ['normalStress', 'x'], y: ['normalStress', 'y'], z: ['normalStress', 'z'], xx: ['normalStress', 'x'], yy: ['normalStress', 'y'], zz: ['normalStress', 'z'], xy: ['shearStress', 'xy'], yz: ['shearStress', 'yz'], xz: ['shearStress', 'xz'], 1: ['principal', '1'], 2: ['principal', '2'], 3: ['principal', '3'], max: ['principal', '1'], mid: ['principal', '2'], min: ['principal', '3'], shear: ['maxShear'], intensity: ['intensity'], tresca: ['intensity'], mises: ['vonMises'] },
    eqStrain: { x: ['normalStrain', 'x'], y: ['normalStrain', 'y'], z: ['normalStrain', 'z'], xx: ['normalStrain', 'x'], yy: ['normalStrain', 'y'], zz: ['normalStrain', 'z'], xy: ['shearStrain', 'xy'], yz: ['shearStrain', 'yz'], xz: ['shearStrain', 'xz'], 1: ['prinStrain', '1'], 2: ['prinStrain', '2'], 3: ['prinStrain', '3'], max: ['prinStrain', '1'], min: ['prinStrain', '3'], plastic: ['plasticStrain'], thermal: ['thermalStrain'] },
    deform: { x: ['deformDir', 'x'], y: ['deformDir', 'y'], z: ['deformDir', 'z'] },
    heatFluxR: { x: ['heatFluxDir', 'x'], y: ['heatFluxDir', 'y'], z: ['heatFluxDir', 'z'] }
  };
  function fieldMember(f, name, node) {
    const fam = FAMILY[f.kind] && FAMILY[f.kind][name];
    if (fam) return new Field(fam[0], Object.assign({}, f.o, fam[1] ? { comp: fam[1] } : {}));
    const opts = [];
    for (const x of fieldDef(f).fields) if (x.t === 'opt' && Array.isArray(x.opts)) for (const o of x.opts) { if (o[0] === name || slug(o[1]) === lc(name)) return new Field(f.kind, Object.assign({}, f.o, { [x.k]: o[0] })); opts.push(o[0]); }
    const all = [...Object.keys(FAMILY[f.kind] || {}), ...opts];
    return err(node, fieldDef(f).label + ' has no “' + name + '”.', mean(name, all, all.length ? 'It has ' + listWords(all.map((x) => '.' + x), true) + '.' : ''));
  }
  function fieldByName(name) {
    const n = lc(name);
    if (n === 'life') return new Field('fatigue', { show: 'life' });
    if (n === 'damage') return new Field('fatigue', { show: 'damage' });
    if (n === 'gap') return new Field('contactTool', { show: 'gap' });
    const k = kindOf('result', name);
    return k && S.result[k].field && k !== 'custom' ? new Field(k) : null;
  }
  const RESULT_WORDS = [...kindNames.result.keys()].filter((k) => S.result[kindNames.result.get(k)].field).concat(['life', 'damage', 'gap']);

  /* any value as text, in the project's units */
  function text(x, sys, digits) {
    if (x == null) return 'none';
    if (typeof x === 'boolean') return x ? 'yes' : 'no';
    if (typeof x === 'string') return x;
    if (isNum(x)) return fmtQ(x, sys, digits);
    if (Array.isArray(x)) {
      if (x.dir) { const a = AXW.find((q) => q[1].every((v, i) => Math.abs(v - +x[i]) < 1e-9)); if (a) return a[0]; }
      if (x.length && x.length < 200 && x.every((v) => v instanceof Qty)) { const big = Math.max(...x.map((v) => Math.abs(v.v))), p = x.map((v) => shown(x.length === 3 && Math.abs(v.v) < 1e-9 * big && v.q !== 'temp' ? new Qty(0, v.d, v.q) : v, sys, digits)); if (p.every((v) => v[1] === p[0][1])) return '(' + p.map((v) => v[0]).join(', ') + ')' + (p[0][1] ? ' ' + p[0][1] : ''); }
      return '[' + x.slice(0, 200).map((v) => text(v, sys, digits)).join(', ') + (x.length > 200 ? ', … ' + x.length + ' in all' : '') + ']';
    }
    if (x instanceof Sel) return x.items.length ? plural(x.items.length, ...KINDWORD[x.kind]) + (x.label ? ' (' + x.label + ')' : '') : 'nothing selected';
    if (x instanceof Ref) return x.name;
    if (x instanceof Field) return fieldLabel(x);
    if (x instanceof Query) return fieldLabel(x.f);
    if (x instanceof Table) return 'table “' + x.name + '”, ' + plural(x.rows.length, 'row');
    if (x instanceof Func) return 'function ' + x.name;
    if (x === FREE) return 'free';
    if (x === ALL) return 'all bodies';
    return String(x);
  }
  const what = (x) => (x == null ? 'nothing' : x instanceof Qty ? (NAMEQ[x.q || guessQ(x.d)] || 'a value with units').replace(/ like .*/, '') : typeof x === 'number' ? 'a plain number' : typeof x === 'string' ? 'text' : typeof x === 'boolean' ? 'yes/no' : Array.isArray(x) ? 'a list' : x instanceof Sel ? 'a selection' : x instanceof Ref ? 'an object' : x instanceof Field || x instanceof Query ? 'a result' : x instanceof Table ? 'a table' : 'that');

  /* to an SI number for a field of the given quantity. A bare number is read in the project's units, exactly as if typed into that field in the app. */
  function toSI(x, q, sys, node) {
    if (typeof x === 'number') return BARE.has(q) || !TR.Q[q] ? x : TR.fromShown(x, q, sys);
    if (!(x instanceof Qty)) err(node, 'Expected ' + (NAMEQ[q] || 'a number') + ', found ' + what(x) + '.');
    if (q === 'psdG') { if (sameDim(x.d, DIM.psdG)) return x.v / (TR.g0 * TR.g0); } else if (q === 'g') { if (sameDim(x.d, DIM.g)) return x.v / TR.g0; } else if (q === 'strain' || q === 'percent' || q === 'none' || q === 'cycles') { if (sameDim(x.d, D())) return x.v; } else if (DIM[q] && sameDim(DIM[q], x.d)) return x.v;
    if (q === 'mass' && x.q === 'accel') err(node, '“g” means standard gravity here.', 'Write “gram” or “kg” for a mass.');
    if (['force', 'moment', 'stress', 'pressure', 'linePressure', 'stiffness'].includes(q) && x.d[1] === 1 && x.d[2] === 0) err(node, 'A mass can’t be used as ' + (NAMEQ[q] || 'a force').replace(/ like .*/, '') + '.', 'For pounds of force write “lbf”.');
    return err(node, (q === 'none' || q === 'strain' ? 'This is a plain number, without a unit' : 'This needs ' + (NAMEQ[q] || q)) + '; ' + fmtQ(x, sys) + ' is ' + what(x) + '.');
  }

  /* ---- arithmetic with units ---- */
  const isTemp = (x) => x instanceof Qty && x.q === 'temp';
  function add(a, b, sg, node, sys) {
    if (typeof a === 'string' || typeof b === 'string') { if (sg < 0) err(node, 'Text can’t be subtracted.'); return text(a, sys) + text(b, sys); }
    if (a instanceof Ref) a = selOf(a); if (b instanceof Ref) b = selOf(b);
    if (a instanceof Sel && b instanceof Sel) {
      if (!a.items.length && sg > 0) return b; if (!b.items.length) return a;
      if (a.kind !== b.kind) err(node, 'Can’t combine ' + KINDWORD[a.kind][1] + ' with ' + KINDWORD[b.kind][1] + '.', 'Both sides have to be the same kind of geometry.');
      const k = new Set(b.items.map(String));
      return new Sel(a.kind, sg > 0 ? uniq(a.items.concat(b.items)) : a.items.filter((i) => !k.has(String(i))));
    }
    if (Array.isArray(a) || Array.isArray(b)) return zip(a, b, (p, q) => add(p, q, sg, node, sys), node);
    if (!isNum(a) || !isNum(b)) err(node, 'Can’t ' + (sg > 0 ? 'add ' : 'subtract ') + (sg > 0 ? what(a) + ' and ' + what(b) : what(b) + ' from ' + what(a)) + '.');
    const da = dimOf(a), db = dimOf(b);
    if (!sameDim(da, db)) {
      if (+a === 0 && !(a instanceof Qty)) return sg > 0 ? b : new Qty(-b.v, b.d, b.q);
      if (+b === 0 && !(b instanceof Qty)) return a;
      const plain = !(a instanceof Qty) ? a : !(b instanceof Qty) ? b : null;
      err(node, plain != null ? trim(plain, 5) + ' has no unit, but the other side is ' + what(plain === a ? b : a) + '.' : 'Can’t ' + (sg > 0 ? 'add ' : 'subtract ') + what(a) + ' and ' + what(b) + '.', plain != null ? 'Write a unit after the number.' : '');
    }
    const q = isTemp(a) && isTemp(b) && sg < 0 ? 'dtemp' : isTemp(b) && !isTemp(a) ? b.q : a instanceof Qty ? a.q : b.q;
    return mk(+a + sg * +b, a instanceof Qty ? a.d : db, q);
  }
  function mul(a, b, node) {
    if (Array.isArray(a) || Array.isArray(b)) return zip(a, b, (p, q) => mul(p, q, node), node);
    if (a instanceof Table) a = null;
    if (!isNum(a) || !isNum(b)) err(node, 'Can’t multiply ' + what(a) + ' and ' + what(b) + '.');
    if (!(a instanceof Qty) && !(b instanceof Qty)) return a * b;
    const da = dimOf(a), db = dimOf(b);
    return mk(+a * +b, da.map((x, i) => x + db[i]), !(b instanceof Qty) ? a.q : !(a instanceof Qty) ? b.q : '');
  }
  function div(a, b, node) {
    if (Array.isArray(a) || Array.isArray(b)) return zip(a, b, (p, q) => div(p, q, node), node);
    if (!isNum(a) || !isNum(b)) err(node, 'Can’t divide ' + what(a) + ' by ' + what(b) + '.');
    if (+b === 0) err(node, 'This divides by zero.');
    const da = dimOf(a), db = dimOf(b);
    return mk(+a / +b, da.map((x, i) => x - db[i]), a instanceof Qty && !(b instanceof Qty) ? a.q : '');
  }
  function pow(a, b, node) {
    if (Array.isArray(a)) return a.map((x) => pow(x, b, node));
    if (!isNum(a) || typeof b !== 'number') err(node, 'A power needs a number on each side, and the exponent can’t have a unit.');
    return a instanceof Qty ? mk(Math.pow(a.v, b), a.d.map((x) => x * b), '') : Math.pow(a, b);
  }
  function zip(a, b, f, node) {
    if (Array.isArray(a) && Array.isArray(b)) { if (a.length !== b.length) err(node, 'These lists have different lengths, ' + a.length + ' and ' + b.length + '.'); return a.map((x, i) => f(x, b[i])); }
    return Array.isArray(a) ? a.map((x) => f(x, b)) : b.map((x) => f(a, x));
  }
  const neg = (x, node) => (Array.isArray(x) ? Object.assign(x.map((v) => neg(v, node)), x.dir ? { dir: true } : {}) : x instanceof Qty ? new Qty(-x.v, x.d, x.q) : typeof x === 'number' ? -x : err(node, 'Can’t put a minus sign on ' + what(x) + '.'));
  const uniq = (items) => { const m = new Map(items.map((i) => [i[0] + ':' + i[1], i])); return [...m.values()]; };
  const selOf = (r) => (r.g === 'part' ? new Sel('body', [[r.id, 0]], r.name) : r);
  function equal(a, b, tol) {
    if (a instanceof Ref || b instanceof Ref) { const id = (x) => (x instanceof Ref ? x.id : null), nm = (x) => (x instanceof Ref ? x.name : x); return a instanceof Ref && b instanceof Ref ? id(a) === id(b) : String(nm(a)) === String(nm(b)); }
    if (isNum(a) && isNum(b)) { const p = +a, q = +b; return p === q || Math.abs(p - q) <= tol * Math.max(Math.abs(p), Math.abs(q)); }
    if (typeof a === 'string' && typeof b === 'string') return b.includes('*') || a.includes('*') ? glob(a, b) || glob(b, a) : a === b;
    if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => equal(x, b[i], tol));
    return a === b;
  }
  const glob = (pat, s) => new RegExp('^' + pat.split('*').map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$', 'i').test(s);

  /* ================= geometry queries ================= */
  const faceCache = new WeakMap();
  /* per part: bounds of every face, and which cylinders are holes */
  function faceInfo(gp) {
    let c = faceCache.get(gp);
    if (c) return c;
    c = {};
    const at = (i) => [gp.V[3 * i], gp.V[3 * i + 1], gp.V[3 * i + 2]];
    if (gp.T && gp.TF) for (let t = 0; t < gp.TF.length; t++) {
      const o = (c[gp.TF[t]] = c[gp.TF[t]] || { lo: [Infinity, Infinity, Infinity], hi: [-Infinity, -Infinity, -Infinity], tri: [], tip: 0 });
      const p = [at(gp.T[3 * t]), at(gp.T[3 * t + 1]), at(gp.T[3 * t + 2])];
      for (const q of p) for (let k = 0; k < 3; k++) { if (q[k] < o.lo[k]) o.lo[k] = q[k]; if (q[k] > o.hi[k]) o.hi[k] = q[k]; }
      o.tri.push(p);
    }
    for (const f of gp.faces || []) {
      const o = c[f.id]; if (!o) continue;
      if (f.type === 'cylinder' && f.axis) {
        let s = 0;
        for (const [a, b, d] of o.tri) { const n = v3.cross(v3.sub(b, a), v3.sub(d, a)), m = v3.mul(v3.add(v3.add(a, b), d), 1 / 3), r = v3.sub(m, f.axis.o), ax = v3.unit(f.axis.d), rad = v3.sub(r, v3.mul(ax, v3.dot(r, ax))); s += v3.dot(n, rad); }
        o.hole = s < 0;
      }
    }
    faceCache.set(gp, c);
    return c;
  }
  const lineBox = (P) => { const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity]; for (let i = 0; i < P.length; i++) { const k = i % 3; if (P[i] < lo[k]) lo[k] = P[i]; if (P[i] > hi[k]) hi[k] = P[i]; } return { lo, hi }; };
  /* the outermost flat face (solid), edge (sheet) or point (beam) on one side */
  function side(gp, s) {
    const k = 'xyz'.indexOf(s[0]), sg = s[1] === '+' ? 1 : -1, size = Math.max(gp.bbox[3] - gp.bbox[0], gp.bbox[4] - gp.bbox[1], gp.bbox[5] - gp.bbox[2]) || 1, end = gp.bbox[(sg > 0 ? 3 : 0) + k], tol = 1e-6 * size;
    if (gp.kind === 'line') return { kind: 'vertex', ids: gp.verts.filter((v) => Math.abs(v.p[k] - end) <= tol).map((v) => v.id) };
    if (gp.kind === 'surface') {
      const flatIn = gp.bbox[3 + k] - gp.bbox[k] < 1e-6 * size;
      if (!flatIn) return { kind: 'edge', ids: gp.edges.filter((e) => { const b = lineBox(e.P); return Math.abs((sg > 0 ? b.lo : b.hi)[k] - end) <= tol; }).map((e) => e.id) };
      return { kind: 'face', ids: gp.faces.map((f) => f.id) };
    }
    const info = faceInfo(gp);
    let best = -Infinity; const ids = [];
    const cand = gp.faces.filter((f) => f.type === 'plane' && f.n && sg * f.n[k] > 0.9998);
    for (const f of cand) best = Math.max(best, sg * f.c[k]);
    for (const f of cand) if (sg * f.c[k] >= best - tol) ids.push(f.id);
    if (!ids.length) for (const f of gp.faces) if (info[f.id] && info[f.id].lo[k] === info[f.id].hi[k] && Math.abs(info[f.id].lo[k] - end) <= tol) ids.push(f.id);
    return { kind: 'face', ids };
  }
  function triDist(p, [a, b, c]) { // closest distance to a triangle (Ericson's region test)
    const ab = v3.sub(b, a), ac = v3.sub(c, a), ap = v3.sub(p, a), d1 = v3.dot(ab, ap), d2 = v3.dot(ac, ap);
    const to = (q) => v3.len(v3.sub(p, q));
    if (d1 <= 0 && d2 <= 0) return to(a);
    const bp = v3.sub(p, b), d3 = v3.dot(ab, bp), d4 = v3.dot(ac, bp);
    if (d3 >= 0 && d4 <= d3) return to(b);
    const vc = d1 * d4 - d3 * d2;
    if (vc <= 0 && d1 >= 0 && d3 <= 0) return to(v3.add(a, v3.mul(ab, d1 / (d1 - d3 || 1))));
    const cp = v3.sub(p, c), d5 = v3.dot(ab, cp), d6 = v3.dot(ac, cp);
    if (d6 >= 0 && d5 <= d6) return to(c);
    const vb = d5 * d2 - d1 * d6;
    if (vb <= 0 && d2 >= 0 && d6 <= 0) return to(v3.add(a, v3.mul(ac, d2 / (d2 - d6 || 1))));
    const va = d3 * d6 - d5 * d4;
    if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) return to(v3.add(b, v3.mul(v3.sub(c, b), (d4 - d3) / (d4 - d3 + (d5 - d6) || 1))));
    const s = 1 / (va + vb + vc || 1);
    return to(v3.add(a, v3.add(v3.mul(ab, vb * s), v3.mul(ac, vc * s))));
  }
  function segDist(p, a, b) { const d = v3.sub(b, a), l = v3.dot(d, d) || 1, t = Math.max(0, Math.min(1, v3.dot(v3.sub(p, a), d) / l)); return v3.len(v3.sub(p, v3.add(a, v3.mul(d, t)))); }
  function entityDist(gp, kind, e, p) {
    if (kind === 'vertex') return v3.len(v3.sub(p, e.p));
    if (kind === 'edge') { let m = Infinity; for (let i = 0; i + 5 < e.P.length; i += 3) m = Math.min(m, segDist(p, [e.P[i], e.P[i + 1], e.P[i + 2]], [e.P[i + 3], e.P[i + 4], e.P[i + 5]])); return m; }
    let m = Infinity; const info = faceInfo(gp);
    for (const id in info) if (kind === 'body' || +id === e.id) for (const t of info[id].tri) m = Math.min(m, triDist(p, t));
    return m;
  }
  const gpLine = (part) => part.src.type === 'shape' && part.src.shape === 'beamLine';
  const nearVert = (gp, p) => gp.verts.reduce((a, v) => (v3.len(v3.sub(v.p, p)) < v3.len(v3.sub(a.p, p)) ? v : a)).id;
  const entities = (gp, kind) => (kind === 'body' ? [gp] : (kind === 'face' ? gp.faces : kind === 'edge' ? gp.edges : gp.verts) || []);
  const TYPEWORD = { plane: 'plane flat planar', cylinder: 'cylinder round cylindrical', cone: 'cone conical', sphere: 'sphere spherical', torus: 'torus fillet', free: 'free curved', line: 'line straight', circle: 'circle arc round' };
  const ATTR = {
    face: { area: 'Area', radius: 'Radius of a round face', normal: 'Direction the face looks', axis: 'Axis direction of a round face', type: 'plane, cylinder, cone, sphere, torus or free', hole: 'yes for the wall of a hole', x: 'Position of the centre', y: '', z: '', center: 'Centre point', id: 'Number shown in the app', part: 'The part it belongs to' },
    edge: { length: 'Length', radius: 'Radius of an arc', dir: 'Direction of a straight edge', type: 'line, circle or free', x: 'Position of the middle', y: '', z: '', center: 'Middle point', id: 'Number shown in the app', part: 'The part it belongs to' },
    vertex: { x: 'Position', y: '', z: '', center: 'Position', id: 'Number shown in the app', part: 'The part it belongs to' },
    body: { volume: 'Volume', area: 'Surface area', x: 'Position of the centre', y: '', z: '', center: 'Centre of volume', name: 'Name', material: 'Material', id: 'Always 0', part: 'The part itself' }
  };
  script.attributes = ATTR;
  function attr(gp, kind, e, name, doc) {
    if (!(name in ATTR[kind])) return undefined;
    const part = doc.parts.find((p) => p.id === gp.id) || {};
    const c = kind === 'vertex' ? e.p : kind === 'edge' ? (() => { if (e.closed && e.c) return e.c; const n = e.P.length / 3, len = [0]; for (let i = 1; i < n; i++) len.push(len[i - 1] + Math.hypot(e.P[3 * i] - e.P[3 * i - 3], e.P[3 * i + 1] - e.P[3 * i - 2], e.P[3 * i + 2] - e.P[3 * i - 1])); const h = len[n - 1] / 2; let i = 1; while (i < n - 1 && len[i] < h) i++; const t = (h - len[i - 1]) / (len[i] - len[i - 1] || 1); return [0, 1, 2].map((k) => e.P[3 * i - 3 + k] * (1 - t) + e.P[3 * i + k] * t); })() : e.c;
    const len = (v) => (v == null ? null : new Qty(v, DIM.length, 'length'));
    switch (name) {
      case 'x': return len(c[0]); case 'y': return len(c[1]); case 'z': return len(c[2]);
      case 'center': return [len(c[0]), len(c[1]), len(c[2])];
      case 'area': return e.area == null ? null : new Qty(e.area, DIM.area, 'area');
      case 'volume': return new Qty(e.vol || 0, DIM.volume, 'volume');
      case 'length': return len(e.len);
      case 'radius': return len(e.r);
      case 'normal': return e.n ? dirOf([...e.n]) : null;
      case 'axis': return e.axis ? dirOf(v3.unit(e.axis.d || e.axis)) : null;
      case 'dir': { if (e.type !== 'line') return null; const n = e.P.length; return dirOf(v3.unit([e.P[n - 3] - e.P[0], e.P[n - 2] - e.P[1], e.P[n - 1] - e.P[2]])); }
      case 'type': return e.type;
      case 'hole': return !!(faceInfo(gp)[e.id] || {}).hole;
      case 'id': return kind === 'body' ? 0 : e.id;
      case 'name': case 'part': return new Ref('part', gp.id, part.name);
      case 'material': { const m = doc.materials.find((q) => q.id === part.mat); return m ? new Ref('material', m.id, m.name) : null; }
    }
  }

  /* ================= project objects ================= */
  const GROUPS = { part: (d) => d.parts, analysis: (d) => d.analyses, load: (d) => d.analyses.flatMap((a) => a.loads), result: (d) => d.analyses.flatMap((a) => a.results), named: (d) => d.named, connection: (d) => d.connections, coord: (d) => d.coords, material: (d) => d.materials, meshLocal: (d) => d.mesh.locals };
  const REFOF = { materials: 'material', coords: 'coord', loads: 'load', connections: 'connection', parts: 'part', analyses: 'analysis', named: 'named' };
  const GROUPWORD = { part: 'part', analysis: 'analysis', load: 'load or support', result: 'result', named: 'group', connection: 'connection', coord: 'axis system', material: 'material', meshLocal: 'mesh control', mesh: 'mesh', project: 'project' };
  const findObj = (doc, r) => (r.g === 'mesh' ? doc.mesh : r.g === 'project' ? doc : GROUPS[r.g](doc).find((x) => x.id === r.id) || (r.g === 'material' ? S.library.find((x) => x.id === r.id) : undefined));
  const analysisOf = (doc, r) => doc.analyses.find((a) => (r.g === 'load' ? a.loads : a.results).some((x) => x.id === r.id));
  function findByName(doc, name, exact, prefer) {
    const hit = (o) => (exact ? o.name === name : slug(o.name) === lc(name));
    const near = doc.analyses.find((a) => a.id === prefer);
    for (const g of exact || !near ? [] : ['load', 'result']) { const o = near[g + 's'].find(hit); if (o) return new Ref(g, o.id, o.name); }
    if (near) for (const g of ['load', 'result']) { const o = near[g + 's'].find(hit); if (o) return new Ref(g, o.id, o.name); }
    for (const g in GROUPS) { const o = GROUPS[g](doc).find(hit); if (o) return new Ref(g, o.id, o.name); }
    return null;
  }
  /* al6061, steel: materials also answer to their short library name */
  const doc0 = (doc, name) => { const m = doc.materials.find((x) => x.id === name) || S.library.find((x) => x.id === name); return m ? new Ref('material', m.id, m.name) : null; };
  /* the schema fields an object really has right now, and the object that stores them */
  function fieldsOf(doc, r) {
    const o = findObj(doc, r);
    if (!o) return null;
    switch (r.g) {
      case 'part': { const sh = o.src.type === 'shape' ? S.shape[o.src.shape] : null; return [...(sh ? [{ fields: sh.fields, box: () => o.src.p, kind: o.src.shape }] : []), { fields: S.part.fields, box: () => o, kind: 'part', ctx: { kind: o.kind } }]; }
      case 'analysis': return [{ fields: S.analysis[o.type].fields, box: () => o.set, kind: o.type }];
      case 'load': return [{ fields: S.load[o.kind].fields, box: () => o, kind: o.kind, ctx: analysisOf(doc, r) }];
      case 'result': return [{ fields: S.result[o.kind].fields, box: () => o, kind: o.kind }];
      case 'connection': return [{ fields: S.connection[o.kind].fields, box: () => o, kind: o.kind }];
      case 'meshLocal': return [{ fields: S.meshLocal[o.kind].fields, box: () => o, kind: o.kind }];
      case 'material': return [{ fields: S.material.fields, box: () => o, kind: 'material' }];
      case 'coord': return [{ fields: S.coord.fields, box: () => o, kind: 'coord' }];
      case 'named': return [{ fields: [{ k: 'scope', label: 'Applied to', t: 'scope', allow: 'face edge vertex body' }], box: () => o, kind: 'named' }];
      case 'mesh': return [{ fields: S.mesh.fields, box: () => o, kind: 'mesh' }];
      case 'project': return [{ fields: [{ k: 'name', label: 'Name', t: 'text' }, { k: 'units', label: 'Units', t: 'opt', opts: TR.unitSystems.map((u) => [u.id, u.label]) }], box: () => o, kind: 'project' }];
    }
  }
  /* makes a hidden setting count: giving a force x=... switches it to components, a bolt torque=... to torque */
  function reveal(fields, box, fd, ctx) {
    if (!fd.show || fd.show(box, ctx)) return true;
    for (const f of fields) if (f.t === 'opt' && Array.isArray(f.opts)) { const was = box[f.k]; for (const [v] of f.opts) { box[f.k] = v; if (fd.show(box, ctx)) return true; } box[f.k] = was; } else if (f.t === 'bool') { box[f.k] = !box[f.k]; if (fd.show(box, ctx)) return true; box[f.k] = !box[f.k]; }
    return false;
  }

  class Stop { constructor(k, v) { this.k = k; this.v = v; } } // break, skip, return

  /* ================= interpreter ================= */
  class Interp {
    constructor(host, o) {
      this.host = asHost(host);
      this.globals = new Map();
      this.funcs = new Map();
      this.frame = null;
      this.cur = null; // id of the analysis new loads go to
      this.last = null; // the object the last command made
      this.at = null; // where the last maximum or minimum was
      this.picked = null;
      this.out = [];
      this.depth = 0;
      this.files = [];
      if (o && o.vars) for (const k in o.vars) this.globals.set(k, o.vars[k]);
    }
    get doc() { return this.host.doc; }
    get sys() { return this.doc.units || 'mm'; }
    emit(kind, txt, o) {
      const item = Object.assign({ kind, text: txt, line: this.node ? this.node.line : 0 }, o || {});
      if (this.keep) this.out.push(item);
      if (this.onLine) this.onLine(item); else if (this.host.say) this.host.say(txt, kind === 'text' ? 'info' : kind);
    }
    async edit(label, fn) { await this.host.edit(label, fn); }
    async tick() {
      if (this.signal && this.signal.aborted) throw Object.assign(new ScriptError('Stopped.', this.node), { cancelled: true });
      const now = Date.now();
      if (now - (this.lastTick || 0) > 40) { this.lastTick = now; await new Promise((r) => setTimeout(r, 0)); if (this.signal && this.signal.aborted) throw Object.assign(new ScriptError('Stopped.', this.node), { cancelled: true }); }
    }

    async run(src, o) {
      o = o || {};
      this.onLine = o.onLine || null; this.signal = o.signal || null; this.keep = !this.onLine || !!o.keep; this.out = []; this.node = null; this.onStep = o.onStep || null;
      const known = [...this.globals.keys()];
      const body = script.parse(src, { known });
      try { await this.block(body); } catch (x) {
        if (x instanceof Stop) { if (x.k !== 'return') throw new ScriptError('“' + x.k + '” only works inside a loop.', this.node); } else throw this.dress(x);
      } finally { if (this.host.flush) await this.host.flush(); }
      return { vars: Object.fromEntries(this.globals), out: this.out, last: this.last };
    }
    /* gives errors from the solver, mesher and so on the line they happened on */
    dress(x) {
      if (x instanceof ScriptError) { if (!x.line && this.node) { x.line = this.node.line; x.col = this.node.col; x.len = Math.max(1, this.node.end - this.node.s); } if (this.files.length && !x.file) x.file = this.files[this.files.length - 1]; return x; }
      if (x && (x.cancelled || x.name === 'Cancelled' || (TR.Cancelled && x instanceof TR.Cancelled))) return Object.assign(new ScriptError('Stopped.', this.node), { cancelled: true });
      const y = new ScriptError(x && x.message ? x.message : String(x), this.node, x && x.hint);
      y.cause = x; y.plain = !!(x && x.plain);
      return y;
    }
    async block(list) { for (const s of list) await this.stmt(s); }
    get(name) { if (this.frame && this.frame.vars.has(name)) return this.frame.vars.get(name); return this.globals.get(name); }
    has(name) { return (this.frame && this.frame.vars.has(name)) || this.globals.has(name); }
    set(name, v) { if (this.frame && !this.frame.global.has(name)) this.frame.vars.set(name, v); else this.globals.set(name, v); }

    async stmt(s) {
      this.node = s;
      if (this.onStep) this.onStep(s);
      await this.tick();
      switch (s.k) {
        case 'cmd': return this.command(s);
        case 'assign': return this.assign(s);
        case 'expr': {
          const vals = [];
          for (const e of s.list) vals.push(await this.read(await this.ev(e)));
          if (vals.length === 1 && vals[0] instanceof Table) return this.showTable(vals[0]);
          if (vals.length === 1 && vals[0] === undefined) return;
          return this.emit('text', vals.map((v) => text(v, this.sys)).join('  '), { value: vals[0] });
        }
        case 'if':
          for (const a of s.arms) if (this.truth(await this.ev(a.c), a.c)) return this.block(a.body);
          return s.other ? this.block(s.other) : undefined;
        case 'for': {
          let list;
          if (s.list) { list = await this.ev(s.list); if (list instanceof Table) list = list.rows; else if (list instanceof Sel) list = list.items.map((i) => new Sel(list.kind, [i])); else if (!Array.isArray(list)) err(s.list, 'A loop needs a list here, like “for h in [5mm, 10mm]”; this is ' + what(list) + '.'); } else {
            const a = await this.ev(s.from), b = await this.ev(s.to), d = s.step ? await this.ev(s.step) : null;
            for (const [x, n] of [[a, s.from], [b, s.to], [d, s.step]]) if (n && !isNum(x)) err(n, 'Expected a number, found ' + what(x) + '.');
            if (!sameDim(dimOf(a), dimOf(b)) && +a !== 0) err(s.to, 'The loop starts at ' + fmtQ(a, this.sys) + ' and ends at ' + fmtQ(b, this.sys) + '; both need the same kind of unit.');
            const st = d == null ? (b instanceof Qty ? err(s.to, 'With units the loop needs a step.', 'For example “for h = 5mm to 20mm step 5mm”.') : +b >= +a ? 1 : -1) : +d;
            if (!st || (+b - +a) * st < 0) list = +a === +b ? [a] : []; else { const n = Math.floor((+b - +a) / st + 1e-9); list = Array.from({ length: n + 1 }, (_, i) => { const v = +a + i * st, u = b instanceof Qty ? b : a; return u instanceof Qty ? mk(v, u.d, u.q) : +v.toPrecision(14); }); }
          }
          for (const v of list) { this.set(s.v, v); if (await this.loop(s.body)) break; }
          return;
        }
        case 'while': { let n = 0; while (this.truth(await this.ev(s.c), s.c)) { if (await this.loop(s.body)) break; if (++n > 1e6) err(s, 'This loop ran a million times and was stopped.'); this.node = s; await this.tick(); } return; }
        case 'repeat': { const n = await this.ev(s.c); if (typeof n !== 'number') err(s.c, 'Expected how many times to repeat, found ' + what(n) + '.'); for (let i = 0; i < n; i++) if (await this.loop(s.body)) break; return; }
        case 'func': this.funcs.set(s.name, new Func(s.name, s.params, s.body)); return;
        case 'return': throw new Stop('return', s.e ? await this.ev(s.e) : undefined);
        case 'break': case 'skip': throw new Stop(s.k);
        case 'global': if (this.frame) s.g.forEach((g) => this.frame.global.add(g)); return;
        case 'include': {
          const name = text(await this.ev(s.e), this.sys);
          if (!this.host.load) err(s, 'Saved scripts can’t be opened from here.');
          if (this.files.length > 8) err(s, 'Scripts include each other in a circle: ' + this.files.join(' > ') + '.');
          const src = await this.host.load(name);
          if (src == null) { const all = this.host.scripts ? await this.host.scripts() : []; err(s.e, 'There is no saved script called “' + name + '”.', mean(name, all)); }
          this.files.push(name);
          try { await this.block(script.parse(src, { known: [...this.globals.keys()] })); } catch (x) { if (x instanceof Stop) { if (x.k !== 'return') throw x; } else { if (x instanceof ScriptError && !x.file) { x.file = name; } throw this.dress(x); } }
          this.files.pop();
          return;
        }
      }
    }
    async loop(body) { try { await this.block(body); } catch (x) { if (!(x instanceof Stop) || x.k === 'return') throw x; return x.k === 'break'; } return false; }
    truth(v, node) { if (typeof v === 'boolean') return v; if (isNum(v)) return +v !== 0; if (v instanceof Sel) return v.items.length > 0; if (Array.isArray(v)) return v.length > 0; if (v == null) return false; return err(node, 'Expected something that is yes or no, found ' + what(v) + '.'); }

    /* ---- expressions ---- */
    async ev(n, ent) {
      switch (n.k) {
        case 'num': { if (!n.u) return n.v; if (n.u.text === '%') return n.v / 100; const u = n.u; return mk((n.v + (u.off || 0)) * u.f, u.d, u.q || ''); }
        case 'str': case 'val': return n.v;
        case 'tpl': { let s = ''; for (const p of n.parts) s += typeof p === 'string' ? p : text(await this.read(await this.ev(p.e, ent)), this.sys, p.digits); return s; }
        case 'par': return this.ev(n.e, ent);
        case 'arr': { const a = []; for (const x of n.a) a.push(await this.ev(x, ent)); return a; }
        case 'id': return this.ident(n, ent);
        case 'un': {
          if (n.o === '-' && n.e.k === 'num' && n.e.u && n.e.u.off) return new Qty((n.e.u.off - n.e.v) * n.e.u.f, n.e.u.d, 'temp'); // -40degC
          const v = await this.read(await this.ev(n.e, ent)); return n.o === '-' ? neg(v, n) : v; }
        case 'and': return this.truth(await this.ev(n.l, ent), n.l) && this.truth(await this.ev(n.r, ent), n.r);
        case 'or': return this.truth(await this.ev(n.l, ent), n.l) || this.truth(await this.ev(n.r, ent), n.r);
        case 'not': return !this.truth(await this.ev(n.e, ent), n.e);
        case 'cmp': return this.cmp(n, ent);
        case 'bin': {
          const a = await this.read(await this.ev(n.l, ent)), b = await this.read(await this.ev(n.r, ent)), t = n;
          if (n.o === '+') return add(a, b, 1, t, this.sys);
          if (n.o === '-') return add(a, b, -1, t, this.sys);
          if (n.o === '*') return mul(a, b, t);
          if (n.o === '/') return div(a, b, t);
          if (n.o === '^') return pow(a, b, t);
          if (n.o === '&') { const p = a instanceof Ref ? selOf(a) : a, q = b instanceof Ref ? selOf(b) : b; if (!(p instanceof Sel && q instanceof Sel)) err(n, '“&” keeps what two selections share; found ' + what(a) + ' and ' + what(b) + '.', 'For conditions write “and”.'); if (p.kind !== q.kind) err(n, 'Can’t compare ' + KINDWORD[p.kind][1] + ' with ' + KINDWORD[q.kind][1] + '.'); const k = new Set(q.items.map(String)); return new Sel(p.kind, p.items.filter((i) => k.has(String(i)))); }
          break;
        }
        case 'as': {
          const v = await this.read(await this.ev(n.e, ent));
          const conv = (x) => { if (Array.isArray(x)) return x.map(conv); if (typeof x === 'number' && !isBareDim(n.u.d)) err(n, 'This has no unit, so it can’t be shown in ' + n.u.text + '.'); if (typeof x === 'number') return x; if (!(x instanceof Qty)) err(n, 'Can’t show ' + what(x) + ' in ' + n.u.text + '.'); if (!sameDim(x.d, n.u.d)) err(n, 'Can’t show ' + what(x) + ' in ' + n.u.text + '.'); const y = new Qty(x.v, x.d, x.q); y.at = x.at; y.as = n.u.off && x.q === 'dtemp' ? Object.assign({}, n.u, { off: 0 }) : n.u; return y; };
          return conv(v);
        }
        case 'sel': return this.select(n);
        case 'dot': return this.member(n, ent);
        case 'idx': {
          const a = await this.ev(n.e, ent);
          let i = await this.ev(n.i, ent);
          if (a instanceof Table) { if (typeof i === 'string') return this.column(a, i, n.i); if (typeof i === 'number') return this.pick(a.rows, i, n.i, 'row'); }
          if (a instanceof Sel && typeof i === 'number') return new Sel(a.kind, [this.pick(a.items, i, n.i, 'item')]);
          if (typeof a === 'string' && typeof i === 'number') return this.pick([...a], i, n.i, 'letter');
          if (!Array.isArray(a)) err(n, 'Only a list can be followed by [ ]; this is ' + what(a) + '.');
          if (Array.isArray(i)) { const r = []; for (const k of i) r.push(this.pick(a, k, n.i, 'item')); return r; }
          if (typeof i !== 'number') err(n.i, 'Expected a position in the list, found ' + what(i) + '.');
          return this.pick(a, i, n.i, 'item');
        }
        case 'call': return this.call(n, ent);
        case 'query': {
          const v = await this.ev(n.e, ent);
          const q = v instanceof Query ? Object.assign(new Query(v.f), v) : v instanceof Field ? new Query(v) : err(n.e, '“of”, “on” and “at” go after a result, like “stress on bar”; this is ' + what(v) + '.');
          if (n.of) { const a = await this.ev(n.of, ent); if (!(a instanceof Ref && a.g === 'analysis')) err(n.of, 'Expected an analysis after “of”, found ' + what(a) + '.', this.namesOf('analysis')); q.of = a.id; }
          if (n.on) { const a = await this.ev(n.on, ent); q.on = await this.toScope(a, 'face edge vertex body', n.on); }
          if (n.at) { const a = await this.ev(n.at, ent); this.whenWhere(q, a, n.at); }
          return q;
        }
      }
      return err(n, 'This can’t be worked out.');
    }
    whenWhere(q, a, node) {
      if (Array.isArray(a) || (a instanceof Sel && a.kind === 'vertex')) { q.p = a; q.pn = node; return; }
      if (isNum(a) || (typeof a === 'string' && ['last', 'max'].includes(a))) { q.set = a; q.setN = node; return; }
      err(node, 'After “at” give a point like [10mm, 0, 5mm], a time like 0.5s, or a mode number.');
    }
    pick(a, i, node, w) {
      const k = i < 0 ? a.length + i : i - 1;
      if (!Number.isInteger(i) || i === 0) err(node, 'Positions are whole numbers and start at 1.');
      if (k < 0 || k >= a.length) err(node, a.length ? 'There is no ' + w + ' ' + i + '; the last one is ' + a.length + '.' : 'This list is empty.');
      return a[k];
    }
    column(t, name, node) { const i = t.cols.findIndex((c) => lc(c) === lc(name) || slug(c) === slug(name)); if (i < 0) err(node, 'The table “' + t.name + '” has no column “' + name + '”.', mean(name, t.cols, 'It has ' + listWords(t.cols) + '.')); return t.rows.map((r) => r[i]); }

    async ident(n, ent) {
      const name = n.name;
      if (ent) { const v = attr(ent.gp, ent.kind, ent.e, name, this.doc); if (v !== undefined && !n.quoted) return v; }
      if (this.has(name)) return this.get(name);
      const o = findByName(this.doc, name, true, this.cur);
      if (o) return o;
      if (n.quoted) { const q = findByName(this.doc, name, false, this.cur); if (q) return q; err(n, 'There is nothing called “' + name + '” in this project.', mean(name, this.objNames())); }
      if (name === 'at') { if (!this.at) err(n, '“at” is where the last maximum or minimum was. Ask for one first, like “print max(stress), at”.'); return this.at; }
      if (name === 'last') { if (!this.last) err(n, 'Nothing has been made yet for “last” to mean.'); return this.last; }
      if (name === 'picked') { if (!this.picked) err(n, 'Nothing is selected yet. Use “select” first.'); return this.picked; }
      if (name in CONST) return CONST[name];
      if (name === 'mesh') return new Ref('mesh', 'mesh', 'mesh');
      if (name === 'project') return new Ref('project', 'project', 'project');
      const lists = { parts: 'part', analyses: 'analysis', loads: 'load', results: 'result', groups: 'named', connections: 'connection', materials: 'material' };
      if (lists[name]) return GROUPS[lists[name]](this.doc).map((x) => new Ref(lists[name], x.id, x.name));
      if (DIRS[name]) return dirOf(DIRS[name]);
      const mat = doc0(this.doc, name); if (mat) return mat;
      const f = fieldByName(name);
      if (f) return f;
      const l = findByName(this.doc, name, false, this.cur);
      if (l) return l;
      if (this.funcs.has(name)) return this.funcs.get(name);
      if (Object.prototype.hasOwnProperty.call(U, name)) return mk(U[name].f, U[name].d, U[name].q === 'temp' ? 'dtemp' : U[name].q);
      if (FN[name]) err(n, '“' + name + '” needs brackets: ' + FN[name].use + '.');
      const all = [...this.globals.keys(), ...(this.frame ? this.frame.vars.keys() : []), ...this.objNames(), ...RESULT_WORDS, ...Object.keys(FN), ...Object.keys(CONST), ...(ent ? Object.keys(ATTR[ent.kind]) : [])];
      return err(n, '“' + name + '” isn’t something I know here.', mean(name, all));
    }
    objNames() { const r = []; for (const g in GROUPS) for (const o of GROUPS[g](this.doc)) r.push(/^[A-Za-z_]\w*$/.test(o.name) ? o.name : slug(o.name)); return r; }
    namesOf(g) { const l = GROUPS[g](this.doc).map((o) => o.name); return l.length ? 'This project has ' + listWords(l) + '.' : 'This project has none yet.'; }

    async cmp(n, ent) {
      const nm = n.l.k === 'id' ? n.l.name : '';
      if (ent && ['normal', 'axis', 'dir'].includes(nm) && attr(ent.gp, ent.kind, ent.e, nm, this.doc) !== undefined) { // directions: within about 1 degree, or the angle given with "within"
        const a = attr(ent.gp, ent.kind, ent.e, nm, this.doc), b = await this.ev(n.r, null);
        if (!Array.isArray(b) || b.length !== 3) err(n.r, 'Expected a direction like +z, down or [1, 1, 0], found ' + what(b) + '.');
        if (!a) return n.o === '!=';
        let c = v3.dot(v3.unit(a.map(Number)), v3.unit(b.map(Number)));
        if (nm !== 'normal') c = Math.abs(c);
        const tol = n.tol ? toSI(await this.ev(n.tol), 'angle', this.sys, n.tol) : Math.PI / 180;
        const same = Math.acos(Math.max(-1, Math.min(1, c))) <= tol;
        if (n.o === '=') return same; if (n.o === '!=') return !same;
        err(n, 'A direction can only be compared with = or !=.');
      }
      if (ent && nm === 'type' && n.r.k === 'id' && !this.has(n.r.name)) {
        const w = lc(n.r.name), t = ent.e.type;
        if (w === 'hole') { const h = attr(ent.gp, ent.kind, ent.e, 'hole', this.doc); return n.o === '=' ? !!h : !h; }
        const k = Object.keys(TYPEWORD).filter((q) => words(TYPEWORD[q]).includes(w));
        if (!k.length) err(n.r, '“' + n.r.name + '” isn’t a type of ' + ent.kind + '.', mean(w, Object.values(TYPEWORD).flatMap(words)));
        return (n.o === '=') === k.includes(t);
      }
      if (ent && ['name', 'part', 'material'].includes(nm) && n.r.k === 'id') {
        const a = attr(ent.gp, ent.kind, ent.e, nm, this.doc);
        const o = this.has(n.r.name) ? this.get(n.r.name) : findByName(this.doc, n.r.name, true) || findByName(this.doc, n.r.name, false) || n.r.name;
        const m = a && (equal(a, o, 0) || slug(a.name) === lc(n.r.name) || a.id === n.r.name);
        return (n.o === '=') === !!m;
      }
      const a = await this.read(await this.ev(n.l, ent)), b = await this.read(await this.ev(n.r, ent));
      if (a == null || b == null || a === FREE || b === FREE) { if (n.o === '=') return a === b; if (n.o === '!=') return a !== b; return false; }
      if (n.o === '=' || n.o === '!=') {
        if (isNum(a) && isNum(b) && !sameDim(dimOf(a), dimOf(b)) && +a !== 0 && +b !== 0) this.unlike(a, b, n);
        if (a instanceof Sel && b instanceof Sel) return (n.o === '=') === (a.kind === b.kind && a.items.length === b.items.length && !add(a, b, -1, n).items.length);
        let same;
        if (n.tol) { const t = await this.ev(n.tol); if (typeof t === 'number') same = equal(a, b, t + 1e-12); else same = Math.abs(+add(a, b, -1, n)) <= +t; } else if (ent && isNum(a) && isNum(b)) same = Math.abs(+a - +b) <= 1e-4 * Math.max(Math.abs(+a), Math.abs(+b)) || (dimOf(a)[0] === 1 && Math.abs(+a - +b) <= 1e-6 * v3.len([ent.gp.bbox[3] - ent.gp.bbox[0], ent.gp.bbox[4] - ent.gp.bbox[1], ent.gp.bbox[5] - ent.gp.bbox[2]])); else same = equal(a, b, 1e-9);
        return n.o === '=' ? same : !same;
      }
      if (typeof a === 'string' && typeof b === 'string') return n.o === '<' ? a < b : n.o === '>' ? a > b : n.o === '<=' ? a <= b : a >= b;
      if (!isNum(a) || !isNum(b)) err(n, 'Can’t compare ' + what(a) + ' with ' + what(b) + '.');
      if (!sameDim(dimOf(a), dimOf(b)) && +a !== 0 && +b !== 0) this.unlike(a, b, n);
      return n.o === '<' ? +a < +b : n.o === '>' ? +a > +b : n.o === '<=' ? +a <= +b : +a >= +b;
    }
    unlike(a, b, n) { const p = typeof a === 'number' ? a : typeof b === 'number' ? b : null; err(n, 'Can’t compare ' + what(a) + ' with ' + what(b) + '.', p != null ? 'Write a unit after ' + trim(p, 5) + '.' : ''); }

    /* ---- selections ---- */
    async geom() { return this.host.build(); }
    async gpart(id, node) { const g = await this.geom(), p = g.parts.find((x) => x.id === id); if (!p) err(node, 'This part has no geometry.', 'It may be left out of the project.'); return p; }
    async select(n) {
      const g = await this.geom();
      let from = null; // null = every part
      if (n.of) { let s = await this.ev(n.of); if (s instanceof Ref) s = s.g === 'part' ? selOf(s) : s.g === 'named' ? this.plain(s) : err(n.of, 'Expected a part or a selection after “of”, found ' + what(s) + '.'); if (Array.isArray(s) && s.every((x) => x instanceof Ref && x.g === 'part')) s = new Sel('body', s.map((x) => [x.id, 0])); if (s === ALL) s = null; if (s && !(s instanceof Sel)) err(n.of, 'Expected a part or a selection after “of”, found ' + what(s) + '.'); from = s; }
      let list = [];
      for (const gp of g.parts) {
        let ents = entities(gp, n.kind);
        if (from) {
          const mine = from.items.filter((i) => i[0] === gp.id).map((i) => i[1]);
          if (!mine.length) continue;
          if (from.kind !== 'body') ents = this.touching(gp, from.kind, new Set(mine), n.kind);
        }
        for (const e of ents) list.push({ gp, e, kind: n.kind });
      }
      if (n.where) { const keep = []; let c = 0; for (const x of list) { if (this.truth(await this.ev(n.where, x), n.where)) keep.push(x); if (++c % 200 === 0) await this.tick(); } list = keep; }
      if (n.by) {
        const v = [];
        for (const x of list) { const q = await this.ev(n.by, x); if (q != null && !isNum(q)) err(n.by, 'Sorting needs a number such as area or x, found ' + what(q) + '.'); if (q != null) v.push([+q, x]); }
        v.sort((a, b) => a[0] - b[0]); list = v.map((x) => x[1]);
      }
      if (n.cut) { const k = Math.max(0, Math.round(n.n)); list = n.cut === 'first' ? list.slice(0, k) : k ? list.slice(-k) : []; }
      return new Sel(n.kind, list.map((x) => [x.gp.id, n.kind === 'body' ? 0 : x.e.id]));
    }
    /* neighbours: edges of a face, faces of an edge, corners of an edge ... */
    touching(gp, k0, ids, k1) {
      if (k0 === k1) return entities(gp, k1).filter((e) => ids.has(e.id));
      if (k1 === 'body') return [gp];
      const edgeOfFace = gp.edges.filter((e) => (e.faces || []).some((f) => ids.has(f)));
      if (k0 === 'face') { if (k1 === 'edge') return edgeOfFace; const vs = new Set(edgeOfFace.flatMap((e) => e.vs || [])); return gp.verts.filter((v) => vs.has(v.id)); }
      if (k0 === 'edge') { const es = gp.edges.filter((e) => ids.has(e.id)); if (k1 === 'face') { const fs = new Set(es.flatMap((e) => e.faces || [])); return gp.faces.filter((f) => fs.has(f.id)); } const vs = new Set(es.flatMap((e) => e.vs || [])); return gp.verts.filter((v) => vs.has(v.id)); }
      const es = gp.edges.filter((e) => (e.vs || []).some((v) => ids.has(v)));
      if (k1 === 'edge') return es;
      const fs = new Set(es.flatMap((e) => e.faces || [])); return gp.faces.filter((f) => fs.has(f.id));
    }
    plain(r) { const o = findObj(this.doc, r), s = o && o.scope; return s && s.items ? new Sel(s.kind, s.items, o.name) : new Sel('body', []); }
    /* any value people would point at geometry with -> the plain scope the document stores */
    async toScope(v, allow, node, forWhat) {
      const ok = words(allow);
      if (v === ALL || v === 'all') { if (!ok.includes('body')) err(node, (forWhat || 'This') + ' goes on ' + listWords(ok.map((k) => KINDWORD[k][1]), true) + ', not on whole bodies.'); return { kind: 'all' }; }
      if (Array.isArray(v) && v.length && v.every((x) => x instanceof Sel || x instanceof Ref)) v = v.reduce((a, b) => add(a, b, 1, node));
      if (v instanceof Ref && v.g === 'named') { const s = this.plain(v); this.allowed(s, ok, node, forWhat); return { kind: 'named', id: v.id }; }
      if (v instanceof Ref && v.g === 'part') v = selOf(v);
      if (!(v instanceof Sel)) err(node, 'Expected geometry such as “bar.x+” or “faces of bar where …”, found ' + what(v) + '.');
      if (!v.items.length) err(node, 'Nothing matches this selection.', 'Use “select …” to try it out first.');
      this.allowed(v, ok, node, forWhat);
      return { kind: v.kind, items: v.items.map((i) => [i[0], i[1]]) };
    }
    allowed(s, ok, node, forWhat) {
      if (ok.includes(s.kind)) return;
      const eg = { face: 'bar.x+', edge: 'edges of bar.x+', vertex: 'corners of bar', body: 'bar' }[ok[0]];
      err(node, (forWhat || 'This') + ' goes on ' + listWords(ok.map((k) => KINDWORD[k][1]), true) + ', and this is ' + (s.kind === 'body' ? 'a whole body' : KINDWORD[s.kind][1]) + '.', 'For example “' + eg + '”.');
    }

    /* ---- members ---- */
    async member(n, ent) {
      const o = await this.ev(n.e, ent), name = n.name, at = Object.assign({}, n.tok);
      if (o == null || o === FREE) err(n, 'There is nothing here to take “' + name + '” from.');
      if (o instanceof Field) return fieldMember(o, name, at);
      if (o instanceof Query) { const q = Object.assign(new Query(fieldMember(o.f, name, at)), { of: o.of, on: o.on, set: o.set, p: o.p }); return q; }
      if (o instanceof Qty || typeof o === 'number') { if (name === 'at' && o.at) return o.at; if (name === 'value') return o instanceof Qty ? parseFloat(shown(o, this.sys, 15)[0]) : o; err(at, 'A number has no “' + name + '”.'); }
      if (Array.isArray(o)) {
        const k = { x: 0, y: 1, z: 2 }[name];
        if (k != null && o.length === 3) return o[k];
        if (name === 'length' || name === 'count') return o.length;
        if (['size', 'mag', 'magnitude'].includes(name)) return norm(o, n);
        err(at, 'A list has no “' + name + '”.', 'It has .count, and .x .y .z .size when it has three numbers.');
      }
      if (o instanceof Table) { if (name === 'rows') return o.rows; if (name === 'count') return o.rows.length; if (name === 'columns') return o.cols; return this.column(o, name, at); }
      if (o instanceof Sel) return this.selMember(o, name, at);
      if (o instanceof Ref) return this.refMember(o, name, at, n.side);
      return err(at, 'There is no “' + name + '” in ' + what(o) + '.');
    }
    async selMember(s, name, at) {
      if (name === 'count') return s.items.length;
      if (ENTITY[name]) return this.select({ kind: ENTITY[name], of: { k: 'val', v: s }, line: at.line, col: at.col, s: at.s, end: at.e }, s);
      if (!(name in ATTR[s.kind])) err(at, KINDWORD[s.kind][1][0].toUpperCase() + KINDWORD[s.kind][1].slice(1) + ' have no “' + name + '”.', mean(name, Object.keys(ATTR[s.kind])));
      const vals = await this.attrs(s, name);
      if (!vals.length) err(at, 'This selection is empty.');
      if (['area', 'length', 'volume'].includes(name)) return vals.reduce((a, b) => add(a, b, 1, at));
      if (['x', 'y', 'z', 'center'].includes(name) && vals.length > 1) { const w = await this.attrs(s, s.kind === 'face' ? 'area' : s.kind === 'edge' ? 'length' : s.kind === 'body' ? 'volume' : 'x'), wt = s.kind === 'vertex' ? w.map(() => 1) : w.map(Number), t = wt.reduce((a, b) => a + b, 0) || 1; const m = (f) => vals.reduce((a, v, i) => a + f(v) * wt[i], 0) / t; return name === 'center' ? [0, 1, 2].map((k) => new Qty(m((v) => +v[k]), DIM.length, 'length')) : new Qty(m(Number), DIM.length, 'length'); }
      return vals.length === 1 ? vals[0] : vals;
    }
    async attrs(s, name) { const g = await this.geom(), out = []; for (const [p, id] of s.items) { const gp = g.parts.find((x) => x.id === p); if (!gp) continue; const e = s.kind === 'body' ? gp : entities(gp, s.kind).find((x) => x.id === id); if (e) out.push(attr(gp, s.kind, e, name, this.doc)); } return out; }
    fieldValue(fd, raw, kind) {
      const q = quantityOf(fd, kind);
      if (raw == null) return fd.free ? FREE : null;
      if (fd.t === 'num' || fd.t === 'int') { if (typeof raw === 'number') return ofQ(raw, q); if (raw.fn != null) return raw.fn; if (raw.tab) return raw.tab.map((r) => [fd.tdep ? ofQ(r[0], 'temp') : ofQ(r[0], 'time'), ofQ(r[1], q)]); }
      if (fd.t === 'vec' && Array.isArray(raw)) return fd.dir ? dirOf(raw) : raw.map((v) => ofQ(v, q));
      if (fd.t === 'scope') return raw.kind === 'all' ? ALL : raw.kind === 'named' ? new Ref('named', raw.id, (this.doc.named.find((x) => x.id === raw.id) || {}).name) : new Sel(raw.kind, raw.items);
      if (fd.t === 'ref') { const g = REFOF[fd.of], o = GROUPS[g](this.doc).find((x) => x.id === raw); return o ? new Ref(g, o.id, o.name) : raw; }
      if (fd.t === 'table') { const r = raw.map((row) => row.map((v, i) => ofQ(v, ((fd.cols || [])[i] || [])[1] || 'none'))); return fd.one ? r[0] : r; }
      return raw;
    }
    async refMember(r, name, at, sideName) {
      const doc = this.doc, o = findObj(doc, r);
      if (!o) err(at, '“' + r.name + '” isn’t in the project any more.');
      if (name === 'name') return o.name;
      if (r.g === 'part') {
        if (sideName || SIDES[name]) { const gp = await this.gpart(r.id, at), s = side(gp, SIDES[name] || name); if (!s.ids.length) err(at, '“' + r.name + '” has no flat ' + s.kind + ' on its ' + (SIDES[name] || name) + ' side.', 'Use “faces of ' + r.name + ' where …” instead.'); return new Sel(s.kind, s.ids.map((i) => [r.id, i]), r.name + '.' + name); }
        const src = o.src.type === 'shape' ? S.shape[o.src.shape] : null, fd = src && src.fields.find((f) => f.k === name);
        if (fd) return this.fieldValue(fd, o.src.p[fd.k], o.src.shape);
        if (name === 'position' || name === 'at') return o.place.t.map((v) => ofQ(v, 'length'));
        if (name === 'turned') return o.place.r.map((v) => ofQ(v, 'angle'));
        if (ENTITY[name] && /s$|ies$/.test(name)) return this.select({ kind: ENTITY[name], of: { k: 'val', v: r }, line: at.line, col: at.col, s: at.s, end: at.e });
        if (name === 'holes' || name === 'hole') { const gp = await this.gpart(r.id, at), inf = faceInfo(gp); return new Sel('face', gp.faces.filter((f) => (inf[f.id] || {}).hole).map((f) => [r.id, f.id]), r.name + '.' + name); }
        if (['volume', 'area', 'center'].includes(name)) return this.selMember(selOf(r), name, at);
        if (name === 'mass') { const gp = await this.gpart(r.id, at), m = doc.materials.find((x) => x.id === o.mat) || {}; return new Qty(this.volume(gp, o) * (m.rho || 0), DIM.mass, 'mass'); }
        if ((name === 'start' || name === 'end') && gpLine(o)) { const p = o.src.p[name === 'start' ? 'a' : 'b'], gp = await this.gpart(r.id, at), w = v3.add(TR.mv(TR.rot(...o.place.r), p), o.place.t); return new Sel('vertex', [[r.id, nearVert(gp, w)]], r.name + '.' + name); }
        if (name === 'face' || name === 'edge' || name === 'vertex' || name === 'corner' || name === 'point') err(at, 'Give a number or a point: “' + r.name + '.' + name + '(2)”.');
      }
      if (r.g === 'analysis') {
        const l = o.loads.find((x) => x.name === name || slug(x.name) === lc(name)); if (l) return new Ref('load', l.id, l.name);
        const q = o.results.find((x) => x.name === name || slug(x.name) === lc(name)); if (q) return new Ref('result', q.id, q.name);
        if (name === 'loads' || name === 'results') return o[name].map((x) => new Ref(name.slice(0, -1), x.id, x.name));
        if (name === 'type') return o.type;
        if (name === 'solved') return this.host.status(o.id) === 'solved';
        if (name === 'from') { const p = doc.analyses.find((x) => x.id === o.from); return p ? new Ref('analysis', p.id, p.name) : null; }
        if (['equations', 'iterations', 'seconds', 'warnings', 'sets', 'times'].includes(name)) { const s = await this.result(o.id, at); if (name === 'warnings') return s.warnings || []; if (name === 'sets') return (s.sets || []).map((x) => x.label); if (name === 'times') return (s.sets || []).filter((x) => x.t != null).map((x) => ofQ(x.t, 'time')); const st = s.stats || {}; return { equations: st.eqs, iterations: st.iters, seconds: ofQ(st.time || 0, 'time') }[name] || 0; }
      }
      if (r.g === 'mesh') { if (['nodes', 'elements', 'quality'].includes(name)) { const m = await this.host.mesh(), s = m.stats || {}; return { nodes: s.nn || m.nn, elements: s.ne, quality: s.qmin }[name]; } }
      if (r.g === 'named' && !['scope'].includes(name)) return this.selMember(this.plain(r), name, at);
      const groups = fieldsOf(doc, r);
      for (const g of groups) { const fd = findField(g.fields, name); if (fd) return this.fieldValue(fd, g.box()[fd.k], g.kind); }
      const all = groups.flatMap((g) => fieldNames(g.fields.filter((f) => !f.show || g.kind !== 'part' || f.show(g.box(), g.ctx))));
      if (r.g === 'part') all.push('x+', 'x-', 'y+', 'y-', 'z+', 'z-', 'volume', 'area', 'mass', 'center', 'holes', 'faces', 'edges');
      return err(at, '“' + r.name + '” has no “' + name + '”.', mean(name, all, 'It has ' + listWords(all.slice(0, 14)) + (all.length > 14 ? ' and more' : '') + '.'));
    }
    volume(gp, part) { if (gp.kind === 'surface') return (gp.area || 0) * (part.thick || 0); if (gp.kind === 'line') { const len = gp.edges.reduce((a, e) => a + e.len, 0), A = TR.mat && TR.mat.section ? TR.mat.section(part).A : 0; return len * A; } return gp.vol || 0; }

    async assign(s) {
      const t = s.target;
      let v = await this.read(await this.ev(s.value));
      if (s.op !== '=') { const old = await this.read(await this.ev(t)); const o = s.op[0]; v = Array.isArray(old) && o === '+' && !Array.isArray(v) ? old.concat([v]) : o === '+' ? (Array.isArray(old) && !old.dir && old.length !== v.length ? old.concat(v) : add(old, v, 1, s, this.sys)) : o === '-' ? add(old, v, -1, s, this.sys) : o === '*' ? mul(old, v, s) : div(old, v, s); }
      if (t.k === 'id') {
        if (!t.quoted && (t.name in CONST || t.name === 'at' || t.name === 'last')) err(t, '“' + t.name + '” has a meaning already, so it can’t be a variable.');
        const o = !this.has(t.name) && findByName(this.doc, t.name, true, this.cur);
        if (o && s.op === '=' && !(v instanceof Ref)) err(t, '“' + t.name + '” is the name of a ' + GROUPWORD[o.g] + ', so it can’t be a variable too.', 'Pick another name for the value.');
        this.set(t.name, v); return;
      }
      if (t.k === 'idx') {
        const a = await this.ev(t.e), i = await this.ev(t.i);
        if (!Array.isArray(a)) err(t, 'Only an item of a list can be set this way; this is ' + what(a) + '.');
        if (typeof i !== 'number' || !Number.isInteger(i) || i < 1) err(t.i, 'Positions are whole numbers and start at 1.');
        if (i > a.length + 1) err(t.i, 'This list has ' + plural(a.length, 'item') + '; the next free position is ' + (a.length + 1) + '.');
        a[i - 1] = v; return;
      }
      if (t.k === 'dot') {
        const o = await this.ev(t.e);
        if (!(o instanceof Ref)) err(t, 'Only settings of project objects can be set with a dot; this is ' + what(o) + '.');
        return this.setMember(o, t.name, s.op === '=' ? s.value : { k: 'val', v, line: s.line, col: s.col, s: s.s, end: s.end }, t.tok);
      }
      err(t, 'This can’t be given a value.');
    }
    /* object.field = value, for every field in the schema */
    async setMember(r, name, valueNode, at) {
      const doc = this.doc, o = findObj(doc, r);
      if (!o) err(at, '“' + r.name + '” isn’t in the project any more.');
      if (r.g === 'part' && ['at', 'position', 'turned'].includes(name)) { const k = name === 'turned' ? 'r' : 't', v = await this.vec(valueNode, k === 'r' ? 'angle' : 'length'); return this.edit('Move ' + o.name, (d) => { findObj(d, r).place[k] = v; }); }
      if (name === 'name') { const v = text(await this.ev(valueNode), this.sys); return this.edit('Rename', (d) => { findObj(d, r).name = v; }); }
      if (name === 'off') { const v = this.truth(await this.ev(valueNode), valueNode); return this.edit(v ? 'Turn off' : 'Turn on', (d) => { findObj(d, r).off = v; }); }
      if (r.g === 'analysis' && name === 'from') { const v = await this.ev(valueNode); return this.edit('Change ' + o.name, (d) => { findObj(d, r).from = v instanceof Ref ? v.id : null; }); }
      if (r.g === 'material' && !doc.materials.some((m) => m.id === r.id)) await this.material(r.id, at); // changing a library material changes the project's own copy
      for (const g of fieldsOf(this.doc, r)) {
        const fd = findField(g.fields, name);
        if (!fd) continue;
        const v = await this.coerce(fd, valueNode, { kind: g.kind, box: g.box(), an: r.g === 'load' ? analysisOf(doc, r) : null });
        return this.edit('Change ' + o.name, (d) => {
          const h = fieldsOf(d, r).find((x) => x.kind === g.kind), box = h.box();
          reveal(h.fields, box, fd, h.ctx); box[fd.k] = v;
        });
      }
      await this.refMember(r, name, at); // gives the "has no ..." message
      err(at, '“' + name + '” can’t be set.');
    }

    /* ---- values going into fields ---- */
    async vec(node, q) {
      const v = await this.ev(node);
      if (v instanceof Sel || (v instanceof Ref && (v.g === 'part' || v.g === 'named'))) return (await this.selMember(v instanceof Ref ? (v.g === 'part' ? selOf(v) : this.plain(v)) : v, 'center', node)).map(Number);
      if (!Array.isArray(v) || v.length !== 3) err(node, 'Expected three values like [10mm, 0, 5mm], found ' + what(v) + '.');
      return v.map((x) => (q ? toSI(x, q, this.sys, node) : +x));
    }
    optionOf(fd, node) { // a bare word that names one of the choices, unless it is a variable
      const w = node.k === 'id' ? node.name : node.k === 'str' ? node.v : node.k === 'val' && typeof node.v === 'string' ? node.v : node.k === 'num' && !node.u ? String(node.v) : null;
      if (w == null || (node.k === 'id' && this.has(w))) return null;
      return matchOption(fd, w);
    }
    async coerce(fd, node, o) {
      o = o || {};
      const q = quantityOf(fd, o.kind), sys = this.sys;
      if (fd.t === 'opt') {
        if (fd.opts === 'sets') { if (node.k === 'id' && ['last', 'max'].includes(node.name) && !this.has(node.name)) return node.name; const v = await this.ev(node); return isNum(v) ? await this.setIndexFor(v, node, o) : v === 'last' || v === 'max' ? v : err(node, 'Expected “last”, “max”, a time, a frequency or a mode number.'); }
        if (fd.opts === 'fields') { if (node.k === 'str' && Object.values(S.fields).flat().some((x) => x[0] === node.v)) return node.v; const v = await this.ev(node); if (v instanceof Field) return fieldKey(v); err(node, 'Expected a result like stress or deformation.z, found ' + what(v) + '.'); }
        const w = this.optionOf(fd, node);
        if (w != null) return w;
        const v = node.k === 'id' && !this.has(node.name) ? node.name : await this.ev(node), names = fd.opts.map((x) => optionName(x)), t = typeof v === 'boolean' ? (v ? 'on' : 'off') : text(v, sys);
        const m = matchOption(fd, t);
        if (m != null) return m;
        err(node, '“' + t + '” isn’t a choice for “' + fd.label + '”.', mean(t, names, 'Choose ' + listWords(names, true) + '.'));
      }
      if (fd.t === 'bool') return this.truth(await this.ev(node), node);
      if (fd.t === 'ref') {
        const g = REFOF[fd.of], v = node.k === 'id' && !this.has(node.name) ? node.name : await this.ev(node);
        if (v instanceof Ref) { if (v.g !== g) err(node, '“' + fd.label + '” needs a ' + GROUPWORD[g] + ', and “' + v.name + '” is a ' + GROUPWORD[v.g] + '.'); return v.id; }
        const nm = String(text(v, sys));
        if (['global', 'all', 'none'].includes(nm)) return nm === 'none' ? null : nm;
        if (g === 'material') return this.material(nm, node);
        const l = GROUPS[g](this.doc), hit = l.find((x) => x.name === nm) || l.find((x) => slug(x.name) === lc(nm)) || l.find((x) => x.id === nm);
        if (!hit) err(node, 'There is no ' + GROUPWORD[g] + ' called “' + nm + '”.', mean(nm, l.map((x) => x.name), this.namesOf(g)));
        return hit.id;
      }
      if (fd.t === 'scope') {
        const v = await this.ev(node), flat2 = (s) => s instanceof Sel && s.kind === 'edge' && s.items.every((i) => { const p = this.doc.parts.find((x) => x.id === i[0]); return p && p.kind === 'surface' && p.flat && p.flat !== 'shell'; });
        return this.toScope(v, o.kind === 'pressure' ? (flat2(v instanceof Ref && v.g === 'named' ? this.plain(v) : v) ? 'face edge' : 'face') : fd.allow, node, o.label); // on a 2D part the edges are what a pressure pushes on
      }
      if (fd.t === 'text' || fd.t === 'color') return text(await this.ev(node), sys);
      if (fd.t === 'vec') {
        const v = await this.ev(node);
        if (v == null || v === FREE) return null;
        if (fd.dir) {
          if (v instanceof Sel) { const d = await this.selMember(v, v.kind === 'edge' ? 'dir' : 'normal', node) || await this.selMember(v, 'axis', node); if (!d) err(node, 'This geometry has no single direction.'); return d.slice(0, 3); }
          if (!Array.isArray(v) || v.length !== 3) err(node, 'Expected a direction like +x, down or [1, 0, 1], found ' + what(v) + '.');
          return v.map(Number);
        }
        return this.vec({ k: 'val', v, line: node.line, col: node.col, s: node.s, end: node.end }, q === 'none' ? null : q);
      }
      if (fd.t === 'table') {
        let v = await this.ev(node);
        if (v == null) return null;
        if (v instanceof Table) v = v.rows;
        if (!Array.isArray(v)) v = [v];
        const cols = fd.cols || [['Value', 'none']], raw = o.box && o.box.sec === 'user';
        if (!Array.isArray(v[0])) v = cols.length === 1 || fd.one || (fd.k === 'dims') ? (cols.length === 1 ? v.map((x) => [x]) : [v]) : [v];
        return v.map((r) => {
          if (!Array.isArray(r) || r.length > cols.length || (r.length < cols.length && !fd.one)) err(node, 'Each row of “' + fd.label + '” needs ' + plural(cols.length, 'value') + ': ' + listWords(cols.map((c) => c[0].toLowerCase())) + '.');
          return r.map((x, i) => (raw ? +x : toSI(x, cols[i][1], sys, node)));
        });
      }
      // numbers: constant, table against time (or temperature), or a formula in quotes
      const v = await this.read(await this.ev(node));
      if (v === FREE || v == null) { if (fd.free || fd.d === null) return null; err(node, '“' + fd.label + '” needs a value.'); }
      if (typeof v === 'boolean') err(node, 'Expected a number for “' + fd.label + '”.');
      if (typeof v === 'string') {
        if (!fd.load) err(node, '“' + fd.label + '” needs ' + (NAMEQ[q] || 'a number') + ', not text.');
        try { TR.compileFn(v); } catch (x) { err(node, x.message, 'A formula can use x, y, z, time, freq and temp in metres, seconds and kelvin, and gives SI units.'); }
        return { fn: v };
      }
      if (Array.isArray(v) || v instanceof Table) {
        const rows = v instanceof Table ? v.rows : v;
        if (!fd.load && !fd.tdep) err(node, '“' + fd.label + '” takes one value, not a list.');
        if (!rows.every((r) => Array.isArray(r) && r.length === 2)) err(node, 'A table is a list of pairs, like [[0s, 0N], [1s, 500N]].');
        const c0 = fd.tdep ? 'temp' : o.an && o.an.type === 'harmonic' ? 'freq' : 'time';
        return { tab: rows.map((r) => [toSI(r[0], c0, sys, node), toSI(r[1], q, sys, node)]) };
      }
      const x = toSI(v, q, sys, node);
      if (fd.t === 'int') { if (Math.abs(x - Math.round(x)) > 1e-9) err(node, '“' + fd.label + '” is a whole number.'); }
      if ((fd.min != null && x < fd.min - 1e-12) || (fd.max != null && x > fd.max + 1e-12)) err(node, '“' + fd.label + '” has to be ' + (fd.min != null && fd.max != null ? 'from ' + fd.min + ' to ' + fd.max : fd.min != null ? 'at least ' + fd.min : 'at most ' + fd.max) + '.');
      return fd.t === 'int' ? Math.round(x) : x;
    }
    /* a material by name: in the project, else from the library, which adds it to the project */
    async material(nm, node) {
      const l = this.doc.materials, f = (m) => m.id === nm || m.name === nm || slug(m.name) === lc(nm) || lc(m.id) === lc(nm);
      let m = l.find((x) => x.name === nm) || l.find(f);
      if (m) return m.id;
      m = S.library.find(f);
      if (!m) err(node, 'There is no material called “' + nm + '”.', mean(nm, [...l.map((x) => x.name), ...S.library.map((x) => x.id)], 'Type “list materials” to see them all.'));
      const c = JSON.parse(JSON.stringify(m));
      await this.edit('Add ' + c.name, (d) => { d.materials.push(c); });
      return c.id;
    }

    /* Settings typed after a command, in any order: words that name a choice, key=value, "on"/"to"/"at" phrases, and bare values matched to
       fields by their unit or, without one, by order. Fills `box`. */
    async apply(args, fields, box, o) {
      o = o || {};
      const used = new Set(o.used || []), ctx = o.ctx, scopes = fields.filter((f) => f.t === 'scope');
      const setF = async (fd, node) => { reveal(fields, box, fd, ctx); box[fd.k] = await this.coerce(fd, node, { kind: o.kind, box, an: o.an, label: o.label }); used.add(fd.k); };
      const val = (v, node) => ({ k: 'val', v, line: node.line, col: node.col, s: node.s, end: node.end });
      for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (a.a === 'tail') err(a, '“where” goes right after “faces of …”, “edges of …” and so on.');
        if (a.a === 'key') {
          const nm = a.name || (a.nameStr && a.nameStr.v), fd = findField(fields, nm);
          if (!fd) { if (o.extra && (await o.extra(nm, a.e, a))) continue; err(a.tok, o.title + ' has no setting called “' + nm + '”.', mean(nm, [...fieldNames(fields), ...fields.map((f) => slug(f.label))], 'It has ' + listWords(fieldNames(fields.filter((f) => f.t !== 'scope')).slice(0, 16)) + '.')); }
          await setF(fd, a.e); continue;
        }
        if (a.a === 'prep') {
          if (a.w === 'named') { box.name = text(await this.ev(a.e), this.sys); continue; }
          if (a.w === 'as') { box.name = a.e.k === 'id' ? a.e.name : text(await this.ev(a.e), this.sys); continue; }
          let fd = null;
          if (a.w === 'on') fd = scopes.find((f) => !used.has(f.k)) || scopes[0];
          if (a.w === 'from') fd = fields.find((f) => f.k === 'a') || fields.find((f) => f.k === 'f0');
          if (a.w === 'to') fd = fields.find((f) => f.k === 'b') || fields.find((f) => f.k === 'f1');
          if (a.w === 'of') fd = fields.find((f) => f.t === 'ref' && f.of !== 'coords' && f.of !== 'materials');
          if (a.w === 'in') { const v = await this.ev(a.e); if (v instanceof Ref && v.g === 'analysis') { o.target = v.id; continue; } fd = fields.find((f) => f.k === 'cs'); }
          if (a.w === 'about') fd = fields.find((f) => f.t === 'vec' && f.dir);
          if (a.w === 'at') {
            const v = await this.ev(a.e);
            if ((Array.isArray(v) || v instanceof Sel || v instanceof Ref || (isNum(v) && args[i + 1] && args[i + 1].a === 'pos' && args[i + 2] && args[i + 2].a === 'pos' && isNum(await this.ev(args[i + 1].e)))) && (fd = fields.find((f) => f.t === 'vec' && f.point && (!f.show || f.show(box, ctx))) || fields.find((f) => f.t === 'vec' && f.point))) {
              if (isNum(v)) { await setF(fd, val([v, await this.ev(args[i + 1].e), await this.ev(args[i + 2].e)], a.e)); i += 2; } else await setF(fd, val(v, a.e));
              continue;
            }
            fd = fields.find((f) => f.k === 'set');
          }
          if (!fd) err(a, '“' + a.w + '” doesn’t go with ' + (o.title || 'this') + '.', o.usage ? 'Try “' + o.usage + '”.' : '');
          await setF(fd, a.e); continue;
        }
        // bare values
        const e = a.e;
        if (e.k === 'id' && !this.has(e.name)) {
          const b = fields.find((f) => f.t === 'bool' && !used.has(f.k) && (f.k === e.name || slug(f.label) === lc(e.name)));
          if (b) { box[b.k] = true; used.add(b.k); continue; }
          let done = false;
          for (const f of fields) if (f.t === 'opt' && Array.isArray(f.opts) && !used.has(f.k)) { const w = matchOption(f, e.name); if (w != null) { reveal(fields, box, f, ctx); box[f.k] = w; used.add(f.k); done = true; break; } }
          if (done) continue;
          if (o.word && (await o.word(e.name, a))) continue;
        }
        let v;
        try { v = await this.read(await this.ev(e)); } catch (x) { // a misspelt choice deserves the right suggestion
          if (e.k === 'id' && x instanceof ScriptError && !x.hint) x.hint = mean(e.name, fields.flatMap((f) => (f.t === 'opt' && Array.isArray(f.opts) ? f.opts.map(optionName) : f.t === 'bool' ? [f.k] : [])));
          throw x;
        }
        const nv = val(v, e);
        if (v instanceof Sel || v === ALL || (v instanceof Ref && (v.g === 'part' || v.g === 'named')) || (Array.isArray(v) && v.length && v.every((x) => x instanceof Sel || x instanceof Ref))) {
          const fd = scopes.find((f) => !used.has(f.k) && !(f.k === 'a' && box.ground)); if (!fd) err(e, 'There is one selection too many here.', 'To use several at once write them with “+” between spaces: “bar.x- + bar.x+”.');
          await setF(fd, nv); continue;
        }
        if (v instanceof Ref) { const fd = fields.find((f) => f.t === 'ref' && REFOF[f.of] === v.g); if (fd) { await setF(fd, nv); continue; } err(e, '“' + v.name + '” is a ' + GROUPWORD[v.g] + ', which doesn’t go here.'); }
        if (v === FREE) { const fd = fields.find((f) => f.free && !used.has(f.k)); if (!fd) err(e, '“free” only goes with a displacement.'); box[fd.k] = null; used.add(fd.k); continue; }
        if (Array.isArray(v) && v.dir) { const fd = fields.find((f) => f.t === 'vec' && f.dir && !used.has(f.k)); if (!fd) err(e, (o.title || 'This') + ' has no direction to set.'); if (fields.some((f) => f.k === 'by')) box.by = 'vector'; await setF(fd, nv); continue; }
        if (Array.isArray(v) || v instanceof Table) {
          const by = fields.find((f) => f.k === 'by');
          if (by && v.length === 3 && v.every(isNum)) { if (used.has('mag') && v.every((x) => typeof x === 'number')) { await setF(fields.find((f) => f.k === 'dir'), nv); } else { box.by = 'comp'; for (let k = 0; k < 3; k++) await setF(fields.find((f) => f.k === 'xyz'[k]), val(v[k], e)); } continue; }
          const pairs = v instanceof Table || (v.length && v.every(Array.isArray)), fd = (pairs && fields.find((f) => f.load && !used.has(f.k) && (!f.show || f.show(box, ctx)))) || fields.find((f) => (f.t === (pairs ? 'table' : 'vec') || (!pairs && f.t === 'table')) && !used.has(f.k) && (!f.show || f.show(box, ctx))) || (fields.some((f) => f.load) && fields.find((f) => f.load && !used.has(f.k) && (!f.show || f.show(box, ctx))));
          if (!fd) err(e, 'This list doesn’t fit any setting of ' + (o.title || 'this') + '.');
          await setF(fd, nv); continue;
        }
        if (typeof v === 'string') { const fd = fields.find((f) => (f.load || f.t === 'text') && !used.has(f.k) && (!f.show || f.show(box, ctx))); if (!fd) err(e, 'Didn’t expect text here.'); await setF(fd, nv); continue; }
        if (!isNum(v)) err(e, 'Didn’t expect ' + what(v) + ' here.');
        const nums = fields.filter((f) => (f.t === 'num' || f.t === 'int') && !used.has(f.k)), seen = nums.filter((f) => !f.show || f.show(box, ctx));
        const fits = (f) => { const q = quantityOf(f, o.kind); return v instanceof Qty ? (DIM[q] ? sameDim(DIM[q], v.d) && (q !== 'angle' || v.d[4]) : false) : true; };
        const fd = seen.find(fits) || nums.find(fits);
        if (!fd) err(e, v instanceof Qty ? fmtQ(v, this.sys) + ' is ' + what(v) + ', and ' + (o.title || 'this') + ' has no setting left that takes one.' : 'There is one number too many here.', v instanceof Qty && v.q === 'mass' && fields.some((f) => f.q === 'force') ? 'For pounds of force write “lbf”.' : o.usage ? 'Try “' + o.usage + '”.' : '');
        await setF(fd, nv);
      }
      return used;
    }

    /* ---- results ---- */
    /* a point or "at" on a query turns into a number as soon as it is used */
    async read(v) { return v instanceof Query && v.p ? this.probe(v) : v; }
    solvedFor(f, of, node) {
      const doc = this.doc, on = f ? fieldDef(f).on : null, ok = (a) => a && !a.off && (!on || on.includes(a.type));
      if (of) { const a = doc.analyses.find((x) => x.id === of); if (!ok(a)) err(node, fieldDef(f).label + ' isn’t a result of a ' + S.analysis[a.type].label.toLowerCase() + ' analysis.'); return this.ready(a, node); }
      const cur = doc.analyses.find((a) => a.id === this.cur), list = [cur, ...doc.analyses.slice().reverse()].filter(ok);
      if (!list.length) err(node, doc.analyses.length ? 'No analysis here gives ' + (f ? fieldDef(f).label.toLowerCase() : 'results') + '.' : 'There is no analysis yet.', f ? 'It comes from ' + listWords(on.map((t) => S.analysis[t].label.toLowerCase()), true) + '.' : 'Start one with “analysis s1 = static”.');
      const s = list.find((a) => this.host.status(a.id) === 'solved');
      return this.ready(s || list[0], node);
    }
    ready(a, node) {
      const st = this.host.status(a.id);
      if (st === 'solved') return a;
      if (st === 'stale') err(node, 'The model changed after “' + a.name + '” was solved.', 'Put “solve” before this line.');
      if (st === 'failed') err(node, '“' + a.name + '” didn’t solve, so it has no results.');
      return err(node, '“' + a.name + '” hasn’t been solved yet.', 'Put “solve” before this line.');
    }
    async result(id, node) { const a = this.doc.analyses.find((x) => x.id === id); this.ready(a, node); return this.host.result(id); }
    /* "at 0.5s", "at 120Hz", "at 3": the number of the stored result set, counted from 0, or 'last' / 'max' */
    async setOf(a, v, node) {
      if (v == null || v === 'last' || v === 'max') return v || 'last';
      const r = await this.host.result(a.id), sets = r.sets || [];
      if (typeof v === 'number') { if (!Number.isInteger(v) || v < 1 || v > sets.length) err(node, '“' + a.name + '” has ' + plural(sets.length, 'result set') + '; ' + trim(v, 6) + ' isn’t one of them.'); return v - 1; }
      const key = sameDim(v.d, DIM.freq) ? 'freq' : sameDim(v.d, DIM.time) ? 't' : err(node, 'Expected a time, a frequency or a number of a mode or step, found ' + what(v) + '.');
      let best = -1, bd = Infinity;
      sets.forEach((s, i) => { if (s[key] != null && Math.abs(s[key] - v.v) < bd) { bd = Math.abs(s[key] - v.v); best = i; } });
      if (best < 0) err(node, '“' + a.name + '” has no results at a ' + (key === 't' ? 'time' : 'frequency') + '.');
      return best;
    }
    async setIndexFor(v, node, o) { const a = o.an || this.doc.analyses.find((x) => x.id === this.cur); if (a && this.host.status(a.id) === 'solved') return this.setOf(a, v, node); return typeof v === 'number' ? v - 1 : err(node, 'A time or frequency can be chosen after the analysis is solved.'); }
    async fieldData(f, node) { // f: Field or Query
      const q = f instanceof Query ? f : new Query(f), a = this.solvedFor(q.f, q.of, node), set = await this.setOf(a, q.set, q.setN || node);
      return { a, q, r: await this.host.field(a.id, fieldKey(q.f), { set, scope: q.on, avg: fieldObj(q.f).avg, res: Object.assign({ kind: q.f.kind }, fieldObj(q.f)) }) };
    }
    async probe(q) {
      const a = this.solvedFor(q.f, q.of, q.pn), set = await this.setOf(a, q.set, q.setN || q.pn), p = q.p instanceof Sel ? (await this.selMember(q.p, 'center', q.pn)).map(Number) : q.p.map((x) => toSI(x, 'length', this.sys, q.pn));
      const v = await this.host.probe(a.id, fieldKey(q.f), p, { set, avg: fieldObj(q.f).avg, res: Object.assign({ kind: q.f.kind }, fieldObj(q.f)) });
      if (v == null || Number.isNaN(v)) err(q.pn, 'There is no part at that point.', 'Points are ' + (this.sys === 'mm' ? 'in millimetres' : 'in the project’s units') + ' unless you give a unit.');
      const y = new Qty(v, DIM[fieldQ(q.f)] || D(), fieldQ(q.f)); y.at = p.map((x) => ofQ(x, 'length')); return y;
    }
    async extreme(f, kind, node) {
      const { q, r } = await this.fieldData(f, node), qn = fieldQ(q.f);
      if (kind === 'avg') { let s = 0, n = 0; for (const x of r.v) if (!Number.isNaN(x)) { s += x; n++; } return new Qty(r.avg != null ? r.avg : s / (n || 1), DIM[qn] || D(), qn); }
      const v = kind === 'max' ? r.max : r.min, p = kind === 'max' ? r.maxAt : r.minAt;
      const y = new Qty(v, DIM[qn] || D(), qn);
      if (p) { y.at = (Array.isArray(p) ? p : [p.x, p.y, p.z]).map((x) => new Qty(x, DIM.length, 'length')); this.at = y.at; }
      return y;
    }

    /* ---- function calls ---- */
    async call(n, ent) {
      if (n.f.k === 'dot') { // bar.face(3), bar.point(2)
        const o = await this.ev(n.f.e, ent), nm = n.f.name;
        if (o instanceof Ref && o.g === 'part' && ENTITY[nm] || (o instanceof Ref && nm === 'point')) {
          const kind = ENTITY[nm] || 'vertex', gp = await this.gpart(o.id, n), ids = [];
          for (const a of n.args) {
            const v = await this.ev(a.e);
            if (nm === 'point') { const part = findObj(this.doc, o), pts = part.src.p && (part.src.p.nodes || (part.src.p.a && [part.src.p.a, part.src.p.b])); if (!pts || typeof v !== 'number' || !pts[v - 1]) err(a, '“' + o.name + '” has no point ' + text(v, this.sys) + '.'); ids.push(nearVert(gp, v3.add(TR.mv(TR.rot(...part.place.r), pts[v - 1]), part.place.t))); continue; }
            const ents = entities(gp, kind);
            if (typeof v === 'number') { if (!ents.some((e) => e.id === v)) err(a, '“' + o.name + '” has no ' + KINDWORD[kind][0] + ' ' + v + '.', 'It has ' + ents.length + '; “list ' + KINDWORD[kind][1].replace('corners', 'corners') + ' of ' + o.name + '” shows them.'); ids.push(v); } else if (Array.isArray(v)) { const p = await this.vec({ k: 'val', v, line: a.line, col: a.col }, 'length'); let b = null, bd = Infinity; for (const e of ents) { const d = entityDist(gp, kind, e, p); if (d < bd) { bd = d; b = e; } } ids.push(b.id); } else err(a, 'Expected a number or a point, found ' + what(v) + '.');
          }
          return new Sel(kind, uniq(ids.map((i) => [o.id, i])));
        }
        err(n, '“' + nm + '” can’t be called like a function.');
      }
      if (n.f.k !== 'id') err(n, 'Only a function name can be followed by brackets.');
      const name = n.f.name;
      let fn = this.funcs.get(name);
      const held = this.has(name) ? this.get(name) : null;
      if (held instanceof Func) fn = held;
      if (fn) { const pos = [], key = {}; for (const a of n.args) { const v = await this.read(await this.ev(a.e, ent)); if (a.key) key[a.key] = [v, a]; else pos.push([v, a]); } return this.callFn(fn, pos, key, n); }
      const b = Object.prototype.hasOwnProperty.call(FN, name) ? FN[name] : null;
      if (!b) { const c = commandOf(name); if (c) return this.command({ k: 'cmd', name, tok: n.f, args: n.args.map((a) => (a.key ? { a: 'key', name: a.key, tok: a, e: a.e, line: a.line, col: a.col, s: a.s, end: a.end } : { a: 'pos', e: a.e, line: a.line, col: a.col, s: a.s, end: a.end })), line: n.line, col: n.col, s: n.s, end: n.end }); err(n.f, 'There is no function called “' + name + '”.', mean(name, [...Object.keys(FN), ...this.funcs.keys()])); }
      if (b.lazy) return b.run(this, n.args, n, ent);
      const v = [], key = {};
      for (const a of n.args) { const x = await this.read(await this.ev(a.e, ent)); if (a.key) key[a.key] = x; else v.push(x); }
      if (v.length < (b.min || 0) || v.length > (b.max == null ? Infinity : b.max)) err(n, '“' + name + '” is used like this: ' + b.use + '.');
      return b.run(this, v, n, key);
    }
    async callFn(fn, pos, key, node) {
      if (this.depth > 60) err(node, 'Functions are calling each other too deeply.');
      if (pos.length > fn.params.length) err(node, '“' + fn.name + '” takes ' + plural(fn.params.length, 'input') + ', and this gives ' + pos.length + '.');
      const vars = new Map();
      for (let i = 0; i < fn.params.length; i++) { const p = fn.params[i]; if (i < pos.length) vars.set(p.name, pos[i][0]); else if (key[p.name]) { vars.set(p.name, key[p.name][0]); delete key[p.name]; } else if (p.def) vars.set(p.name, await this.ev(p.def)); else err(node, '“' + fn.name + '” needs a value for “' + p.name + '”.'); }
      for (const k in key) err(key[k][1], '“' + fn.name + '” has no input called “' + k + '”.', mean(k, fn.params.map((p) => p.name)));
      const old = this.frame;
      this.frame = { vars, global: new Set() }; this.depth++;
      try { await this.block(fn.body); return undefined; } catch (x) { if (x instanceof Stop && x.k === 'return') return x.v; throw x; } finally { this.frame = old; this.depth--; this.node = node; }
    }

    /* ---- commands ---- */
    async command(s) {
      const c = commandOf(s.name);
      if (!c) {
        const fn = this.funcs.get(s.name);
        if (fn) { const pos = [], key = {}; for (const a of s.args) { if (a.a === 'key') key[a.name] = [await this.read(await this.ev(a.e)), a]; else if (a.a === 'pos') pos.push([await this.read(await this.ev(a.e)), a]); else err(a, 'Didn’t expect “' + a.w + '” here.'); } return void (await this.callFn(fn, pos, key, s)); }
        const known = this.has(s.name) || findByName(this.doc, s.name, false, this.cur) || fieldByName(s.name) || s.name in CONST || ['at', 'last', 'picked', 'parts', 'loads', 'materials', 'groups', 'analyses', 'results', 'connections'].includes(s.name);
        if (!s.args.length && known) return this.stmt({ k: 'expr', list: [{ k: 'id', name: s.name, line: s.line, col: s.col, s: s.s, end: s.end }], line: s.line, col: s.col, s: s.s, end: s.end });
        if (known) err(s.tok, '“' + s.name + '” is ' + (this.has(s.name) ? 'a variable' : 'a name') + ', not a command.', 'To set a value write “' + s.name + ' = …”.');
        err(s.tok, 'There is no command called “' + s.name + '”.', mean(s.name, [...COMMAND_WORDS, ...this.funcs.keys(), ...RESULT_WORDS], 'Type “help” to see what there is.'));
      }
      return c.run(this, s, c);
    }
    /* splits off "name =" at the front. `always`: the first key is a name even when a setting is called the same */
    async nameArg(s, fields, always) {
      const a = s.args[0];
      if (!a || a.a !== 'key') return { name: null, args: s.args };
      let nm = a.name;
      if (a.nameStr) nm = text(await this.ev(a.nameStr), this.sys);
      let is = always || !!a.nameStr || !findField(fields, nm);
      if (!is && a.e) { const fd = findField(fields, nm); if (!['scope', 'ref', 'vec'].includes(fd.t) && (a.e.k === 'dot' || a.e.k === 'sel' || a.e.k === 'id')) { const v = await this.ev(a.e).catch(() => null); if (v instanceof Sel || v instanceof Ref || v === ALL) is = true; } }
      if (!is) return { name: null, args: s.args };
      if (!always && a.e && ['num', 'tpl'].includes(a.e.k) && nearest(nm, [...fieldNames(fields), ...fields.map((f) => slug(f.label))])) err(a.tok, 'There is no setting called “' + nm + '” here.', mean(nm, [...fieldNames(fields), ...fields.map((f) => slug(f.label))]));
      if (nm in CONST || DIRS[nm]) err(a.tok, '“' + nm + '” has a meaning already, so it can’t be a name.');
      return { name: nm, args: [...(a.e ? [{ a: 'pos', e: a.e, line: a.e.line, col: a.e.col, s: a.e.s, end: a.e.end }] : []), ...s.args.slice(1)] };
    }
    freeName(list, base) { let n = base, k = 2; while (list.some((x) => x.name === n)) n = base + ' ' + k++; return n; }
    /* adds an object, or puts it in place of the one that has the same name, so a script can be run again */
    async put(g, obj, name, where, label) {
      if (name) obj.name = obj.name && obj.named ? obj.name : name;
      delete obj.named;
      const ref = new Ref(g, obj.id, obj.name);
      await this.edit(label || 'Add ' + obj.name, (d) => {
        const list = where(d), i = name ? list.findIndex((x) => x.name === obj.name) : -1;
        if (i >= 0) { obj.id = list[i].id; list[i] = obj; } else { if (!name) obj.name = this.freeName(list, obj.name); list.push(obj); }
        ref.id = obj.id; ref.name = obj.name;
      });
      this.globals.delete(obj.name);
      this.last = ref;
      return ref;
    }
    /* the analysis new loads and results go to; the first load typed starts a static one */
    async target(id, node, kindInfo) {
      const doc = this.doc;
      let a = doc.analyses.find((x) => x.id === (id || this.cur));
      if (!a) a = doc.analyses[doc.analyses.length - 1];
      if (!a) {
        const type = kindInfo && !kindInfo.on.includes('static') ? kindInfo.on[0] : 'static';
        const n = S.newAnalysis(type); await this.edit('Add analysis', (d) => { d.analyses.push(n); }); a = this.doc.analyses.find((x) => x.id === n.id);
        this.emit('note', 'Started a ' + S.analysis[type].label.toLowerCase() + ' analysis for this.');
      }
      this.cur = a.id;
      return a;
    }
    showTable(t, o) { this.emit('table', t.name, Object.assign({ table: tableData(t, this.sys) }, o || {})); }
  }

  const norm = (a, node) => { if (!a.every(isNum)) err(node, 'This list isn’t all numbers.'); const d = a.map(dimOf).find((x) => !isBareDim(x)) || D(), q = (a.find((x) => x instanceof Qty) || {}).q; return mk(Math.hypot(...a.map(Number)), d, q); };
  const optionName = (o) => (/^[a-z]+$/i.test(o[0]) || /^\d/.test(o[0]) ? o[0] : slug(o[1]));
  function matchOption(fd, w) {
    const n = slug(w), l = fd.opts;
    let h = l.find((o) => o[0] === w) || l.find((o) => lc(o[0]) === lc(w)) || l.find((o) => slug(o[1]) === n);
    if (!h && n.length >= 3) { const c = l.filter((o) => slug(o[1]).split('_').includes(n)); if (c.length === 1) h = c[0]; }
    if (!h && n.length >= 4) { const c = l.filter((o) => slug(o[1]).startsWith(n)); if (c.length === 1) h = c[0]; }
    return h ? h[0] : null;
  }
  /* a table ready to draw: every column in one unit, numbers as numbers */
  function tableData(t, sys) {
    const cols = t.cols.map((name, k) => {
      const q0 = t.rows.map((r) => r[k]).find((v) => v instanceof Qty);
      if (!q0) return { label: name, unit: '', q: 'none', num: t.rows.length > 0 && t.rows.every((r) => typeof r[k] === 'number' || r[k] == null) };
      const q = isBareDim(q0.d) ? '' : q0.q && DIM[q0.q] ? q0.q : guessQ(q0.d), as = q0.as;
      return { label: name, unit: as ? as.text : q ? TR.unit(q, sys)[0] : shown(q0, sys)[1], q: q || 'none', as, num: true };
    });
    const val = (v, c) => (v instanceof Qty ? (c.as ? v.v / c.as.f - c.as.off : c.q !== 'none' ? TR.toShown(v.v, c.q, sys) : v.v) : v);
    return { name: t.name, cols, rows: t.rows.map((r) => cols.map((c, k) => { const v = val(r[k], c); return typeof v === 'number' || v == null ? v : text(v, sys); })), si: t.rows.map((r) => r.map((v) => (v instanceof Qty ? v.v : v))) };
  }
  script.tableText = function (d) {
    const cell = (v) => (typeof v === 'number' ? trim(v, 6) : v == null ? '' : String(v)), head = d.cols.map((c) => c.label + (c.unit ? ' [' + c.unit + ']' : '')), rows = d.rows.map((r) => r.map(cell));
    const w = head.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)));
    const line = (r) => r.map((c, i) => (d.cols[i].num ? c.padStart(w[i]) : c.padEnd(w[i]))).join('  ').trimEnd();
    return [line(head), w.map((n) => '-'.repeat(n)).join('  '), ...rows.map(line)].join('\n');
  };
  script.tableCSV = (d) => [d.cols.map((c) => c.label + (c.unit ? ' [' + c.unit + ']' : '')), ...d.rows].map((r) => r.map((v) => (typeof v === 'string' && /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v == null ? '' : v)).join(',')).join('\n') + '\n';

  /* ================= functions =================  use: how to write it; text: what it gives */
  const num1 = (f) => (I, [x], n) => (Array.isArray(x) ? x.map((v) => f(v, n)) : f(x, n));
  const plainOr = (x, n) => (typeof x === 'number' ? x : x instanceof Qty && sameDim(x.d, D()) ? x.v : err(n, 'This function needs a plain number or an angle, not ' + what(x) + '.'));
  const ang = (v) => new Qty(v, DIM.angle, 'angle');
  const flat = (v) => v.flatMap((x) => (Array.isArray(x) ? flat(x) : x instanceof Table ? flat(x.rows) : [x]));
  const extremum = (kind) => async (I, v, n) => {
    if (v.length === 1 && (v[0] instanceof Field || v[0] instanceof Query)) return I.extreme(v[0], kind, n);
    const l = flat(v);
    if (!l.length) err(n, 'There is nothing to compare here.');
    const bad = l.find((x) => !isNum(x)); if (bad !== undefined) err(n, 'Expected numbers or one result like “max(stress)”, found ' + what(bad) + '.');
    for (const x of l) if (!sameDim(dimOf(x), dimOf(l[0])) && +x !== 0 && +l[0] !== 0) err(n, 'These have different kinds of units: ' + what(l[0]) + ' and ' + what(x) + '.');
    if (kind === 'avg') return div(l.reduce((a, b) => add(a, b, 1, n)), l.length, n);
    return l.reduce((a, b) => (kind === 'max' ? (+b > +a ? b : a) : +b < +a ? b : a));
  };
  const attrFn = (name, w) => async (I, [s], n) => { if (s instanceof Ref && s.g === 'part') return I.refMember(s, name, n); if (s instanceof Ref && s.g === 'named') s = I.plain(s); if (!(s instanceof Sel)) err(n, 'Expected ' + w + ', found ' + what(s) + '.'); return I.selMember(s, name, n); };
  const pt = async (I, v, n) => (await I.vec({ k: 'val', v, line: n.line, col: n.col, s: n.s, end: n.end }, 'length'));
  const objFn = (g) => async (I, [nm], n) => { const l = GROUPS[g](I.doc), o = l.find((x) => x.name === nm) || l.find((x) => slug(x.name) === slug(nm || '')); if (!o) err(n, 'There is no ' + GROUPWORD[g] + ' called “' + nm + '”.', mean(String(nm), l.map((x) => x.name), I.namesOf(g))); return new Ref(g, o.id, o.name); };
  const reactFn = (key, q) => async (I, v, n) => {
    const doc = I.doc; let ls = v.filter((x) => x instanceof Ref && x.g === 'load'); const anR = v.find((x) => x instanceof Ref && x.g === 'analysis');
    if (ls.length + (anR ? 1 : 0) !== v.length) err(n, 'Give the name of a support, or nothing for all of them.');
    let a = anR ? doc.analyses.find((x) => x.id === anR.id) : ls.length ? analysisOf(doc, ls[0]) : null;
    if (!a) a = doc.analyses.find((x) => x.id === I.cur && I.host.status(x.id) === 'solved') || doc.analyses.slice().reverse().find((x) => I.host.status(x.id) === 'solved' && (S.analysis[x.type].phys === 'heat') === (key === 'Q')) || doc.analyses.find((x) => x.id === I.cur);
    if (!a) err(n, 'There is no analysis yet.');
    I.ready(a, n);
    if (!ls.length) ls = a.loads.filter((l) => !l.off && (key === 'Q' ? ['temp', 'convection', 'radiation'] : ['fixed', 'disp', 'remoteDisp', 'frictionless', 'compOnly', 'cylSup', 'elasticSup', 'simpleSup', 'fixedRot']).includes(l.kind)).map((l) => new Ref('load', l.id, l.name));
    let sum = key === 'Q' ? 0 : [0, 0, 0], any = false;
    for (const l of ls) { const r = await I.host.reaction(a.id, l.id, 'last'); const x = r && r[key]; if (x == null) continue; any = true; if (key === 'Q') sum += x; else sum = sum.map((s, i) => s + x[i]); }
    if (!any) err(n, 'No reaction was found.', 'Reactions belong to supports in static, transient and thermal analyses.');
    return key === 'Q' ? new Qty(sum, DIM[q], q) : sum.map((x) => new Qty(x, DIM[q], q));
  };
  const curveTable = (nm, c0, q0, f, r) => { const t = new Table(nm, [c0, fieldLabel(f)]), q = fieldQ(f); t.rows = r.map(([x, y]) => [ofQ(x, q0), new Qty(y, DIM[q] || D(), q)]); return t; };
  const FN = {
    sin: { use: 'sin(angle)', text: 'Sine. Plain numbers are radians; sin(30deg) works too.', min: 1, max: 1, run: num1((x, n) => Math.sin(plainOr(x, n))) },
    cos: { use: 'cos(angle)', text: 'Cosine.', min: 1, max: 1, run: num1((x, n) => Math.cos(plainOr(x, n))) },
    tan: { use: 'tan(angle)', text: 'Tangent.', min: 1, max: 1, run: num1((x, n) => Math.tan(plainOr(x, n))) },
    asin: { use: 'asin(x)', text: 'Angle whose sine is x.', min: 1, max: 1, run: num1((x, n) => ang(Math.asin(plainOr(x, n)))) },
    acos: { use: 'acos(x)', text: 'Angle whose cosine is x.', min: 1, max: 1, run: num1((x, n) => ang(Math.acos(plainOr(x, n)))) },
    atan: { use: 'atan(x)', text: 'Angle whose tangent is x.', min: 1, max: 1, run: num1((x, n) => ang(Math.atan(plainOr(x, n)))) },
    atan2: { use: 'atan2(y, x)', text: 'Angle of the direction (x, y).', min: 2, max: 2, run: (I, [y, x], n) => { add(x, y, 1, n); return ang(Math.atan2(+y, +x)); } },
    sqrt: { use: 'sqrt(x)', text: 'Square root; units follow, so sqrt(4mm^2) is 2 mm.', min: 1, max: 1, run: num1((x, n) => (+x < 0 ? err(n, 'The square root of a negative number isn’t real.') : pow(x, 0.5, n))) },
    abs: { use: 'abs(x)', text: 'Size without the sign.', min: 1, max: 1, run: num1((x, n) => (isNum(x) ? (+x < 0 ? neg(x, n) : x) : err(n, 'Expected a number, found ' + what(x) + '.'))) },
    exp: { use: 'exp(x)', text: 'e to the power x.', min: 1, max: 1, run: num1((x, n) => Math.exp(plainOr(x, n))) },
    ln: { use: 'ln(x)', text: 'Natural logarithm.', min: 1, max: 1, run: num1((x, n) => Math.log(plainOr(x, n))) },
    log10: { use: 'log10(x)', text: 'Logarithm to base 10.', min: 1, max: 1, run: num1((x, n) => Math.log10(plainOr(x, n))) },
    round: { use: 'round(x, step)', text: 'Nearest whole number, or nearest multiple of a step: round(12.3mm, 0.5mm).', min: 1, max: 2, run: (I, [x, s], n) => (s == null ? (x instanceof Qty ? err(n, 'With units give the step as well, like round(x, 1mm).') : Math.round(x)) : mul(s, Math.round(+div(x, s, n)), n)) },
    floor: { use: 'floor(x)', text: 'Next whole number down.', min: 1, max: 1, run: num1((x, n) => Math.floor(plainOr(x, n))) },
    ceil: { use: 'ceil(x)', text: 'Next whole number up.', min: 1, max: 1, run: num1((x, n) => Math.ceil(plainOr(x, n))) },
    sign: { use: 'sign(x)', text: '1, 0 or -1.', min: 1, max: 1, run: num1((x) => Math.sign(+x)) },
    mod: { use: 'mod(a, b)', text: 'What is left after dividing a by b.', min: 2, max: 2, run: (I, [a, b], n) => { const k = Math.floor(+div(a, b, n)); return add(a, mul(b, k, n), -1, n); } },
    max: { use: 'max(stress on bar.x-), or max(a, b, …)', text: 'Largest value of a result, a list or several numbers. After max(result), “at” is where it was.', min: 1, run: extremum('max') },
    min: { use: 'min(stress), or min(a, b, …)', text: 'Smallest value of a result, a list or several numbers.', min: 1, run: extremum('min') },
    avg: { use: 'avg(stress on bar.x-), or avg(list)', text: 'Average over the nodes of the selection, or of numbers.', min: 1, run: extremum('avg') },
    sum: { use: 'sum(list)', text: 'All values added up.', min: 1, run: (I, v, n) => { const l = flat(v); return l.length ? l.reduce((a, b) => add(a, b, 1, n)) : 0; } },
    count: { use: 'count(list or selection)', text: 'How many there are.', min: 1, max: 1, run: (I, [x], n) => (x instanceof Sel ? x.items.length : Array.isArray(x) || typeof x === 'string' ? x.length : x instanceof Table ? x.rows.length : x instanceof Ref && x.g === 'named' ? I.plain(x).items.length : err(n, 'Can’t count ' + what(x) + '.')) },
    spread: { use: 'spread(from, to, n)', text: 'n values evenly spaced from the first to the last.', min: 3, max: 3, run: (I, [a, b, n], node) => { if (typeof n !== 'number' || n < 2) err(node, 'spread needs at least 2 values.'); const d = add(b, a, -1, node); return Array.from({ length: Math.round(n) }, (_, i) => add(a, mul(d, i / (Math.round(n) - 1), node), 1, node)); } },
    sort: { use: 'sort(list)', text: 'The list from small to large.', min: 1, max: 1, run: (I, [a], n) => (Array.isArray(a) ? a.slice().sort((p, q) => (typeof p === 'string' ? (p < q ? -1 : p > q ? 1 : 0) : +p - +q)) : err(n, 'Expected a list.')) },
    reverse: { use: 'reverse(list)', text: 'The list from back to front.', min: 1, max: 1, run: (I, [a], n) => (Array.isArray(a) ? a.slice().reverse() : err(n, 'Expected a list.')) },
    join: { use: 'join(list, ", ")', text: 'A list as text with something between the items.', min: 1, max: 2, run: (I, [a, s], n) => (Array.isArray(a) ? a.map((x) => text(x, I.sys)).join(s == null ? ', ' : s) : err(n, 'Expected a list.')) },
    text: { use: 'text(value, digits)', text: 'A value as text.', min: 1, max: 2, run: (I, [x, d]) => text(x, I.sys, d) },
    number: { use: 'number(value, "mm")', text: 'The plain number of a quantity in a unit you choose.', min: 2, max: 2, run: (I, [x, u], n) => { const k = readUnit(String(u), 0); if (!k || k.end !== String(u).length) err(n, '“' + u + '” isn’t a unit I know.', mean(u, script.units)); if (!isNum(x) || !sameDim(dimOf(x), k.d)) err(n, what(x) + ' can’t be given in ' + u + '.'); return +x / k.f - k.off; } },
    lookup: { use: 'lookup([[0mm, 1], [10mm, 5]], x)', text: 'Reads a value from pairs, with straight lines between them.', min: 2, max: 2, run: (I, [t, x], n) => { const r = t instanceof Table ? t.rows : t; if (!Array.isArray(r) || !r.every((p) => Array.isArray(p) && p.length >= 2)) err(n, 'Expected a list of pairs.'); if (+x <= +r[0][0]) return r[0][1]; for (let i = 1; i < r.length; i++) if (+x <= +r[i][0]) return add(r[i - 1][1], mul(add(r[i][1], r[i - 1][1], -1, n), (+x - +r[i - 1][0]) / (+r[i][0] - +r[i - 1][0]), n), 1, n); return r[r.length - 1][1]; } },
    size: { use: 'size([fx, fy, fz])', text: 'Length of a vector.', min: 1, max: 1, run: (I, [a], n) => (Array.isArray(a) ? norm(a, n) : isNum(a) ? FN.abs.run(I, [a], n) : err(n, 'Expected a list of numbers.')) },
    dot: { use: 'dot(a, b)', text: 'Dot product of two vectors.', min: 2, max: 2, run: (I, [a, b], n) => zip(a, b, (p, q) => mul(p, q, n), n).reduce((p, q) => add(p, q, 1, n)) },
    cross: { use: 'cross(a, b)', text: 'Cross product of two vectors.', min: 2, max: 2, run: (I, [a, b], n) => [[1, 2], [2, 0], [0, 1]].map(([i, j]) => add(mul(a[i], b[j], n), mul(a[j], b[i], n), -1, n)) },
    near: { use: 'near(a, b, 5%)', text: 'yes when a and b differ by no more than the tolerance.', min: 3, max: 3, run: (I, [a, b, t], n) => { const d = Math.abs(+add(a, b, -1, n)); return typeof t === 'number' ? d <= t * Math.max(Math.abs(+a), Math.abs(+b)) : d <= +t; } },
    area: { use: 'area(bar.x+)', text: 'Area of faces, or of the skin of a part.', min: 1, max: 1, run: attrFn('area', 'faces or a part') },
    length: { use: 'length(edges of bar.x+)', text: 'Total length of edges.', min: 1, max: 1, run: (I, v, n) => (Array.isArray(v[0]) ? v[0].length : attrFn('length', 'edges')(I, v, n)) },
    volume: { use: 'volume(bar)', text: 'Volume of a part.', min: 1, max: 1, run: attrFn('volume', 'a part') },
    mass: { use: 'mass(bar), or mass() for everything', text: 'Mass from the volume and the material.', min: 0, run: async (I, v, n) => { const l = v.length ? flat(v) : I.doc.parts.filter((p) => !p.suppressed).map((p) => new Ref('part', p.id, p.name)); let m = new Qty(0, DIM.mass, 'mass'); for (const r of l) { if (!(r instanceof Ref && r.g === 'part')) err(n, 'Expected a part, found ' + what(r) + '.'); m = add(m, await I.refMember(r, 'mass', n), 1, n); } return m; } },
    center: { use: 'center(bar.x+)', text: 'Centre point of a part or a selection.', min: 1, max: 1, run: attrFn('center', 'a part or a selection') },
    radius: { use: 'radius(plate.hole)', text: 'Radius of a round face or edge.', min: 1, max: 1, run: attrFn('radius', 'a round face or edge') },
    normal: { use: 'normal(bar.x+)', text: 'Direction a flat face looks.', min: 1, max: 1, run: attrFn('normal', 'a flat face') },
    distance: { use: 'distance(a, b)', text: 'Distance between two points, or the centres of two selections.', min: 2, max: 2, run: async (I, [a, b], n) => new Qty(v3.len(v3.sub(await pt(I, a, n), await pt(I, b, n))), DIM.length, 'length') },
    nearest: { use: 'nearest(faces of bar, [10mm, 0, 5mm])', text: 'The one item of a selection closest to a point.', min: 2, max: 2, run: async (I, [s, p], n) => { if (s instanceof Ref) s = s.g === 'part' ? selOf(s) : I.plain(s); if (!(s instanceof Sel)) err(n, 'Expected a selection, found ' + what(s) + '.'); const q = await pt(I, p, n), g = await I.geom(); let b = null, bd = Infinity; for (const it of s.items) { const gp = g.parts.find((x) => x.id === it[0]); if (!gp) continue; const e = s.kind === 'body' ? gp : entities(gp, s.kind).find((x) => x.id === it[1]), d = entityDist(gp, s.kind, e, q); if (d < bd) { bd = d; b = it; } } return new Sel(s.kind, b ? [b] : []); } },
    part: { use: 'part("Part 1")', text: 'A part by its name, for names with spaces or made-up ones like part("leg{i}").', min: 1, max: 1, run: objFn('part') },
    load: { use: 'load("Fixed support")', text: 'A load or support by its name.', min: 1, max: 1, run: objFn('load') },
    analysis: { use: 'analysis("Modal")', text: 'An analysis by its name.', min: 1, max: 1, run: objFn('analysis') },
    group: { use: 'group("Bolt holes")', text: 'A named group of geometry.', min: 1, max: 1, run: objFn('named') },
    material: { use: 'material("Structural steel")', text: 'A material by its name.', min: 1, max: 1, run: objFn('material') },
    connection: { use: 'connection("Contact")', text: 'A contact, joint, spring or point mass by its name.', min: 1, max: 1, run: objFn('connection') },
    reaction: { use: 'reaction(fix1), or reaction() for all supports', text: 'Force a support carries, as [x, y, z].', min: 0, run: reactFn('F', 'force') },
    moment_reaction: { use: 'moment_reaction(fix1)', text: 'Moment a support carries about its centre, as [x, y, z].', min: 0, run: reactFn('M', 'moment') },
    heat_reaction: { use: 'heat_reaction(hot)', text: 'Heat that flows through a temperature, convection or radiation boundary.', min: 0, run: reactFn('Q', 'heatFlow') },
    frequency: { use: 'frequency(1), or frequency(1, m1)', text: 'Natural frequency of a mode.', min: 1, max: 2, run: async (I, [k, a], n) => { const f = await FN.frequencies.run(I, a ? [a] : [], n); return I.pick(f, k, n, 'mode'); } },
    frequencies: { use: 'frequencies()', text: 'All natural frequencies found, as a list.', min: 0, max: 1, run: async (I, [r], n) => { const a = I.solvedType(['modal'], r, n), s = await I.host.result(a.id); return (s.sets || []).map((x, i) => ofQ(x.freq != null ? x.freq : s.modes.f[i], 'freq')); } },
    multiplier: { use: 'multiplier(1)', text: 'Buckling load multiplier: the applied load times this is where the part buckles.', min: 0, max: 2, run: async (I, [k, r], n) => { const a = I.solvedType(['buckling'], r, n), s = await I.host.result(a.id); return I.pick((s.sets || []).map((x) => x.factor), k == null ? 1 : k, n, 'mode'); } },
    path: { use: 'path(stress, from, to, 50)', text: 'Values along a straight line, as a table of distance and value.', min: 3, max: 4, run: async (I, [f, a, b, m], n) => { if (!(f instanceof Field || f instanceof Query)) err(n, 'The first input is a result like stress.'); const q = f instanceof Query ? f : new Query(f), an = I.solvedFor(q.f, q.of, n), set = await I.setOf(an, q.set, n), r = await I.host.path(an.id, fieldKey(q.f), await pt(I, a, n), await pt(I, b, n), m || 50, { set, avg: fieldObj(q.f).avg }); return curveTable('path', 'Distance', 'length', q.f, r); } },
    history: { use: 'history(stress on bar.x-)', text: 'Largest value at every stored time, frequency or load step, as a table.', min: 1, max: 2, run: async (I, [f, st], n) => { if (!(f instanceof Field || f instanceof Query)) err(n, 'The first input is a result like stress.'); const q = f instanceof Query ? f : new Query(f), an = I.solvedFor(q.f, q.of, n), r = await I.host.history(an.id, fieldKey(q.f), { scope: q.on, p: q.p ? await pt(I, q.p, n) : null, stat: st || 'max', avg: fieldObj(q.f).avg }); return curveTable('history', r.x === 'freq' ? 'Frequency' : 'Time', r.x || 'time', q.f, r.pts); } },
    formula: { use: 'max(formula("sqrt(sx^2 + 3*sxy^2)"))', text: 'A result of your own from ux uy uz sx sy sz sxy syz sxz s1 s2 s3 seqv ex ey ez T x y z, in SI units.', min: 1, max: 1, run: (I, [s]) => new Field('custom', { expr: String(s) }) },
    table: { use: 'table("Height", "Stress")', text: 'An empty table with these columns.', min: 1, run: (I, v) => new Table('table', flat(v).map((x) => text(x, I.sys))) }
  };
  Interp.prototype.solvedType = function (types, r, node) {
    if (r instanceof Ref && r.g === 'analysis') return this.ready(this.doc.analyses.find((x) => x.id === r.id), node);
    const l = this.doc.analyses.filter((a) => types.includes(a.type) && !a.off), c = l.find((a) => a.id === this.cur) || l[l.length - 1];
    if (!c) err(node, 'This needs a ' + listWords(types.map((t) => S.analysis[t].label.toLowerCase()), true) + ' analysis, and there is none.');
    return this.ready(this.host.status(c.id) === 'solved' ? c : l.find((a) => this.host.status(a.id) === 'solved') || c, node);
  };
  script.functions = Object.fromEntries(Object.entries(FN).map(([k, f]) => [k, { use: f.use, text: f.text }]));

  /* ================= commands ================= */
  const COMMANDS = [], byWord = new Map();
  function cmd(name, group, o) { const c = Object.assign({ name, group, words: [name, ...words(o.also)] }, o); COMMANDS.push(c); for (const w of c.words) if (!byWord.has(lc(w))) byWord.set(lc(w), c); return c; }
  const commandOf = (w) => byWord.get(lc(w)) || null;
  const isCommand = (w) => byWord.has(lc(w));
  const noArgs = (s) => { if (s.args.length) err(s.args[0], '“' + s.name + '” doesn’t take anything after it.'); };
  const asText = async (I, a) => (a.e.k === 'id' && !I.has(a.e.name) ? a.e.name : text(await I.ev(a.e), I.sys));

  /* "at 0 0 5mm" / "at [0, 0, 5mm]" / "turned 0 0 90deg" / "turned 90deg about z" taken out of an argument list */
  async function takePlace(I, args) {
    const rest = [], out = { t: null, r: null };
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (a.a !== 'prep' || (a.w !== 'at' && a.w !== 'turned')) { rest.push(a); continue; }
      const ang1 = a.w === 'turned', q = ang1 ? 'angle' : 'length', v = await I.ev(a.e), nx = args[i + 1], n2 = args[i + 2];
      if (isNum(v) && nx && nx.a === 'pos' && n2 && n2.a === 'pos') { out[ang1 ? 'r' : 't'] = [toSI(v, q, I.sys, a.e), toSI(await I.ev(nx.e), q, I.sys, nx.e), toSI(await I.ev(n2.e), q, I.sys, n2.e)]; i += 2; } else if (ang1 && isNum(v)) {
        if (!nx || nx.a !== 'prep' || nx.w !== 'about') err(a, 'Say which axis to turn about.', 'For example “turned 90deg about z”.');
        out.r = euler(axisRot(await I.coerce({ k: 'd', t: 'vec', dir: true, label: 'axis' }, nx.e), toSI(v, 'angle', I.sys, a.e))); i++;
      } else out[ang1 ? 'r' : 't'] = await I.vec(a.e, q);
    }
    return Object.assign(out, { rest });
  }
  const axisRot = (d, a) => { const [x, y, z] = v3.unit(d), c = Math.cos(a), s = Math.sin(a), t = 1 - c; return [t * x * x + c, t * x * y - s * z, t * x * z + s * y, t * x * y + s * z, t * y * y + c, t * y * z - s * x, t * x * z - s * y, t * y * z + s * x, t * z * z + c]; };
  const matMul = (A, B) => { const R = []; for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) R.push(A[3 * i] * B[j] + A[3 * i + 1] * B[3 + j] + A[3 * i + 2] * B[6 + j]); return R; };
  const euler = (R) => { const z = (x) => (Math.abs(x) < 1e-15 ? 0 : x); if (Math.abs(R[6]) > 1 - 1e-12) { const s = R[6] < 0 ? 1 : -1; return [0, (s * Math.PI) / 2, z(Math.atan2(-R[1], R[4]))]; } return [z(Math.atan2(R[7], R[8])), z(Math.asin(-R[6])), z(Math.atan2(R[3], R[0]))]; }; // inverse of TR.rot

  cmd('part', 'Parts', { use: 'part bar = block 100mm 20mm 10mm at 0 0 5mm material=al6061', text: 'Adds a part from a built-in shape. Sizes go in the order shown by “help shapes”, or by name. Running it again with the same name replaces the part.', async run(I, s) {
    const { name, args } = await I.nameArg(s, [], true);
    if (!args.length) return commandOf('list').run(I, { args: [{ a: 'pos', e: { k: 'id', name: 'parts' } }] });
    const pl = await takePlace(I, args), rest = pl.rest, a0 = rest[0];
    if (!a0 || a0.a !== 'pos' || a0.e.k !== 'id') err(a0 || s, 'Expected a shape after “part ' + (name || 'name') + ' =”.', 'For example “part bar = block 100mm 20mm 10mm”. “help shapes” lists them.');
    const w = a0.e.name, isFile = lc(w) === 'file' || lc(w) === 'femesh';
    let src, kind, sf = [], used = 1;
    if (isFile) {
      const asset = rest[1] && rest[1].a === 'pos' ? await asText(I, rest[1]) : err(a0, 'Give the name of the imported file.');
      src = { type: lc(w) === 'file' ? 'file' : 'mesh', asset }; used = 2; kind = 'solid';
      const as = I.host.assets && I.host.assets[asset];
      if (!as) err(rest[1], 'There is no imported file called “' + asset + '” in this project.', mean(asset, Object.keys(I.host.assets || {}), 'Open the file in the app first.'));
    } else {
      const k = kindOf('shape', w);
      if (!k) err(a0.e, 'There is no shape called “' + w + '”.', mean(w, [...kindNames.shape.keys()], '“help shapes” lists them.'));
      const def = S.shape[k]; kind = def.kind; sf = def.fields; src = { type: 'shape', shape: k, p: S.defaults(def) };
    }
    const mats = I.doc.materials, p = S.newPart(kind, src, { name: name || (src.shape ? S.shape[src.shape].label : 'Part') });
    if (!mats.some((m) => m.id === p.mat) && mats.length) p.mat = mats[0].id;
    if (pl.t) p.place.t = pl.t; if (pl.r) p.place.r = pl.r;
    const mine = [], other = [];
    for (const a of rest.slice(used)) {
      if (a.a === 'key') {
        const nm = a.name;
        if (nm === 'body') { src.body = Math.round(+(await I.ev(a.e))); continue; }
        if (nm === 'type' || nm === 'kind') { p.kind = text(await I.ev(a.e), I.sys); continue; }
        const ex = sf.find((f) => f.k === nm);
        if (ex) mine.push(a); else if (['d', 'diameter'].includes(lc(nm)) && sf.some((f) => f.k === 'r' || f.k === 'ro')) { const f = sf.find((x) => x.k === 'r' || x.k === 'ro'); src.p[f.k] = toSI(await I.ev(a.e), 'length', I.sys, a.e) / 2; } else if (S.part.fields.some((f) => f.k === nm) || (!findField(sf, nm) && findField(S.part.fields, nm))) other.push(a); else mine.push(a);
      } else if (a.a === 'prep' && ['named', 'as'].includes(a.w)) other.push(a); else mine.push(a);
    }
    if (isFile) { const b = I.host.assets[src.asset].bodies || [], g = b[src.body || 0]; if (g && (g.kind || (g.geom && g.geom.kind))) p.kind = g.kind || g.geom.kind; if (src.body == null) delete src.body; }
    await I.apply(mine, sf, src.p, { kind: src.shape, title: src.shape ? 'A ' + S.shape[src.shape].label.toLowerCase() : 'An imported part', usage: src.shape ? shapeUse(src.shape) : '' });
    const nm = p.name; p.name = '';
    await I.apply(other, S.part.fields, p, { kind: 'part', ctx: { kind: p.kind }, title: 'A part' });
    p.named = !!p.name; p.name = p.name || nm;
    if (!p.named) delete p.named;
    await I.put('part', p, name ? nm : null, (d) => d.parts, 'Add ' + p.name);
  } });
  cmd('copy', 'Parts', { use: 'copy bar as bar2 at 0 50mm 0', text: 'Makes another part with the same shape, material and settings.', async run(I, s) {
    const pl = await takePlace(I, s.args), a = pl.rest[0], as = pl.rest.find((x) => x.a === 'prep' && x.w === 'as');
    const r = a && a.a === 'pos' ? await I.ev(a.e) : null;
    if (!(r instanceof Ref && r.g === 'part')) err(a || s, 'Expected a part to copy.', I.namesOf('part'));
    const o = JSON.parse(JSON.stringify(findObj(I.doc, r))); o.id = TR.uid('p');
    if (pl.t) o.place.t = pl.t; if (pl.r) o.place.r = pl.r;
    const nm = as ? await asText(I, as) : null; o.name = nm || o.name;
    await I.put('part', o, nm, (d) => d.parts, 'Copy ' + r.name);
  } });
  cmd('move', 'Parts', { use: 'move bar 10mm 0 0', text: 'Shifts a part. “move bar to 0 0 5mm” puts its origin at a point instead.', async run(I, s) {
    const a = s.args[0], r = a && a.a === 'pos' ? await I.ev(a.e) : null;
    const l = r instanceof Ref && r.g === 'part' ? [r.id] : r instanceof Sel && r.kind === 'body' ? r.items.map((i) => i[0]) : err(a || s, 'Expected a part to move.', I.namesOf('part'));
    const b = s.args[1]; if (!b) err(s, 'Say how far, like “move bar 10mm 0 0”.');
    const abs = b.a === 'prep' && b.w === 'to', v = await I.ev(b.e), more = s.args.slice(2).filter((x) => x.a === 'pos');
    const d3 = Array.isArray(v) ? await I.vec(b.e, 'length') : more.length === 2 ? [toSI(v, 'length', I.sys, b.e), toSI(await I.ev(more[0].e), 'length', I.sys, more[0].e), toSI(await I.ev(more[1].e), 'length', I.sys, more[1].e)] : err(b, 'Expected three distances: x, y and z.');
    await I.edit('Move ' + (r.name || 'parts'), (d) => { for (const p of d.parts) if (l.includes(p.id)) p.place.t = abs ? d3.slice() : v3.add(p.place.t, d3); });
  } });
  cmd('turn', 'Parts', { also: 'rotate', use: 'turn bar 90deg about z', text: 'Turns a part about an axis through its own origin, or through a point given with “at”.', async run(I, s) {
    const pos = s.args.filter((x) => x.a === 'pos'), ab = s.args.find((x) => x.a === 'prep' && x.w === 'about'), at = s.args.find((x) => x.a === 'prep' && x.w === 'at');
    const r = pos[0] ? await I.ev(pos[0].e) : null;
    if (!(r instanceof Ref && r.g === 'part')) err(pos[0] || s, 'Expected a part to turn.', I.namesOf('part'));
    if (!pos[1] || !ab) err(s, 'Say how far and about which axis, like “turn bar 90deg about z”.');
    const R = axisRot(await I.coerce({ k: 'd', t: 'vec', dir: true, label: 'axis' }, ab.e), toSI(await I.ev(pos[1].e), 'angle', I.sys, pos[1].e)), c = at ? await I.vec(at.e, 'length') : null;
    await I.edit('Turn ' + r.name, (d) => { const p = findObj(d, r), o = c || p.place.t; p.place.r = euler(matMul(R, TR.rot(...p.place.r))); p.place.t = v3.add(o, TR.mv(R, v3.sub(p.place.t, o))); });
  } });
  cmd('material', 'Parts', { use: 'material al6061 on bar', text: 'Gives parts a material, from the library or the project. “material hard = steel E=210GPa Sy=700MPa” makes your own from another one.', async run(I, s) {
    const { name, args } = await I.nameArg(s, [], true);
    if (!args.length) return commandOf('list').run(I, { args: [{ a: 'pos', e: { k: 'id', name: 'materials' } }] });
    const on = args.filter((a) => a.a === 'prep' && a.w === 'on'), rest = args.filter((a) => !on.includes(a));
    let id, base = null;
    if (rest[0] && rest[0].a === 'pos') { const nm = await (rest[0].e.k === 'id' && !I.has(rest[0].e.name) ? rest[0].e.name : I.ev(rest[0].e)); base = nm instanceof Ref ? nm.id : await (name ? libraryMaterial(I, String(nm), rest[0].e) : I.material(String(nm), rest[0].e)); rest.shift(); }
    if (name) {
      const from = typeof base === 'object' && base ? base : I.doc.materials.find((m) => m.id === base) || S.defaults(S.material);
      const m = Object.assign(JSON.parse(JSON.stringify(from)), { id: TR.uid('m'), name });
      await I.apply(rest, S.material.fields, m, { kind: 'material', title: 'A material' });
      if (m.name !== name) m.named = true;
      id = (await I.put('material', m, name, (d) => d.materials, 'Add ' + name)).id;
    } else {
      if (!base) err(s, 'Say which material, like “material al6061 on bar”.', '“list materials” shows what there is.');
      id = base;
      if (rest.length) { const m = JSON.parse(JSON.stringify(I.doc.materials.find((x) => x.id === id))); await I.apply(rest, S.material.fields, m, { kind: 'material', title: 'A material' }); await I.edit('Change ' + m.name, (d) => { d.materials[d.materials.findIndex((x) => x.id === id)] = m; }); }
      const m = I.doc.materials.find((x) => x.id === id); I.last = new Ref('material', id, m.name);
    }
    for (const a of on) {
      const sc = await I.toScope(await I.ev(a.e), 'body', a.e, 'A material'), ids = sc.kind === 'all' ? null : (sc.kind === 'named' ? I.plain({ g: 'named', id: sc.id }) : sc).items.map((i) => i[0]);
      await I.edit('Set material', (d) => { for (const p of d.parts) if (!ids || ids.includes(p.id)) p.mat = id; });
    }
  } });
  async function libraryMaterial(I, nm, node) { const f = (m) => m.id === nm || m.name === nm || slug(m.name) === lc(nm) || lc(m.id) === lc(nm); return I.doc.materials.find(f) || S.library.find(f) || err(node, 'There is no material called “' + nm + '”.', mean(nm, [...I.doc.materials.map((x) => x.name), ...S.library.map((x) => x.id)])); }
  cmd('axes', 'Parts', { also: 'csys', use: 'axes c1 = cylindrical at 0 0 0 z=+z', text: 'Adds an axis system for loads and results: cartesian, or cylindrical about its z axis.', async run(I, s) {
    const { name, args } = await I.nameArg(s, [], true), c = Object.assign({ id: TR.uid('c') }, S.defaults(S.coord));
    c.name = name || 'Axes';
    await I.apply(args, S.coord.fields.filter((f) => f.k !== 'name'), c, { kind: 'coord', title: 'An axis system', usage: 'axes c1 = cylindrical at 0 0 0 z=+z' });
    if (c.name !== (name || 'Axes')) c.named = true;
    await I.put('coord', c, name, (d) => d.coords, 'Add ' + c.name);
  } });
  cmd('group', 'Parts', { use: 'group holes = faces of plate where hole', text: 'Gives a selection a name that loads can use.', async run(I, s) {
    const { name, args } = await I.nameArg(s, [], true), a = args[0];
    if (!name || !a || a.a !== 'pos') err(s, 'Write a name and a selection.', 'For example “group holes = faces of plate where hole”.');
    const sc = await I.toScope(await I.ev(a.e), 'face edge vertex body', a.e, 'A group'), as = args.find((x) => x.a === 'prep' && x.w === 'named');
    const o = { id: TR.uid('n'), name, scope: sc.kind === 'named' ? JSON.parse(JSON.stringify(I.doc.named.find((x) => x.id === sc.id).scope)) : sc };
    if (as) { o.name = await asText(I, as); o.named = true; }
    await I.put('named', o, name, (d) => d.named, 'Add ' + o.name);
  } });
  cmd('select', 'Parts', { use: 'select faces of bar where normal = +z and area > 1cm^2', text: 'Finds geometry and lists it. “picked” is the last thing selected.', async run(I, s) {
    let v = null;
    for (const a of s.args) { if (a.a !== 'pos') err(a, 'Didn’t expect “' + (a.w || a.name || 'where') + '” here.'); let x = await I.ev(a.e); if (x instanceof Ref) x = x.g === 'named' ? I.plain(x) : selOf(x); if (x === ALL) x = await I.select({ kind: 'body', line: a.line, col: a.col, s: a.s, end: a.end }); if (!(x instanceof Sel)) err(a, 'Expected geometry, found ' + what(x) + '.', 'For example “select faces of bar where normal = +z”.'); v = v ? add(v, x, 1, a) : x; }
    if (!v) err(s, 'Say what to select.', 'For example “select faces of bar where normal = +z”.');
    I.picked = v;
    await listSel(I, v);
    if (I.host.show) await I.host.show({ kind: 'select', scope: { kind: v.kind, items: v.items } });
  } });
  async function listSel(I, v) {
    if (!v.items.length) return I.emit('text', 'Nothing matches.');
    const cols = { face: ['part', 'id', 'type', 'area', 'radius', 'x', 'y', 'z'], edge: ['part', 'id', 'type', 'length', 'radius', 'x', 'y', 'z'], vertex: ['part', 'id', 'x', 'y', 'z'], body: ['part', 'material', 'volume', 'x', 'y', 'z'] }[v.kind], t = new Table(plural(v.items.length, ...KINDWORD[v.kind]), cols.map((c) => (c === 'id' ? 'Number' : c[0].toUpperCase() + c.slice(1))));
    const w = await Promise.all(cols.map((c) => I.attrs(new Sel(v.kind, v.items.slice(0, 60)), c)));
    for (let i = 0; i < w[0].length; i++) t.rows.push(w.map((c) => (c[i] instanceof Ref ? c[i].name : c[i])));
    if (cols.includes('radius') && t.rows.every((r) => r[4] == null)) { t.cols.splice(4, 1); t.rows.forEach((r) => r.splice(4, 1)); }
    I.showTable(t, { more: v.items.length > 60 ? v.items.length - 60 : 0 });
  }

  /* contact, joint, spring, link, point mass: the same code, driven by the schema */
  const CONN = {
    contact: ['contact c1 = bonded bar.x+ to plate.z-', 'Joins two sets of faces: bonded, nosep, frictionless, rough or frictional. “contact auto” finds the faces that touch.'],
    joint: ['joint j1 = revolute arm.hole to base.hole', 'Joins two parts so that they can still move in some directions.'],
    spring: ['spring s1 = ground to bar.x+ k=100N/mm', 'A spring between two places, or from the ground.'],
    beamConn: ['link l1 = plate.hole to cover.hole r=5mm', 'A stiff round bar between two places, a quick stand-in for a bolt.'],
    pointMass: ['pointmass m1 = bar.x+ 2kg', 'A mass attached to geometry.']
  };
  for (const kind in CONN) cmd(primaryName('connection', kind) === 'point_mass' ? 'pointmass' : primaryName('connection', kind), 'Connections', { also: kind + ' ' + words(ALIAS.connection[kind]).join(' '), kind: ['connection', kind], use: CONN[kind][0], text: CONN[kind][1], async run(I, s, c) {
    const def = S.connection[kind], { name, args } = await I.nameArg(s, def.fields, false);
    if (kind === 'contact' && args.length && args[0].a === 'pos' && args[0].e.k === 'id' && args[0].e.name === 'auto') {
      if (!I.host.contacts) err(args[0], 'Finding contacts by itself only works in the app.');
      const l = await I.host.contacts(); if (!l.length) return I.emit('note', 'No faces of different parts touch.');
      for (const q of l) { const o = S.newConnection('contact', { a: q.a, b: q.b }); await I.apply(args.slice(1), def.fields, o, { kind, title: 'A contact', used: ['a', 'b'] }); await I.put('connection', o, null, (d) => d.connections); }
      return I.emit('text', plural(l.length, 'contact') + ' added.');
    }
    const o = S.newConnection(kind);
    const nm = o.name = name || def.label;
    await I.apply(args, def.fields, o, { kind, title: 'A ' + def.label.toLowerCase(), label: 'A ' + def.label.toLowerCase(), usage: c.use });
    for (const k of ['a', 'b']) if (def.fields.some((f) => f.k === k) && !o[k] && !(k === 'a' && o.ground)) err(s, 'A ' + def.label.toLowerCase() + ' needs ' + (def.fields.some((f) => f.k === 'b') ? 'two places' : 'a place to sit') + '.', 'For example “' + c.use + '”.');
    if (o.name !== nm) o.named = true;
    await I.put('connection', o, name, (d) => d.connections);
  } });

  cmd('mesh', 'Mesh', { use: 'mesh size 4mm', text: 'Settings and local controls, or with nothing after it builds the mesh. Also: “mesh size 1mm on plate.holes”, “mesh refine bar.x- 2”, “mesh divisions 10 on edges of bar.x+”, “mesh hex on bar”, “mesh sphere at 0 0 0 r=5mm size=1mm on bar”.', kind: ['mesh'], async run(I, s) {
    if (!s.args.length) { const m = await I.host.mesh(), st = m.stats || {}; I.emit('text', 'Mesh: ' + (st.nn || m.nn).toLocaleString('en-US') + ' nodes, ' + (st.ne || 0).toLocaleString('en-US') + ' elements' + (st.qmin != null ? ', lowest quality ' + trim(st.qmin, 2) : '') + '.'); for (const w of m.warnings || []) I.emit('warn', typeof w === 'string' ? w : w.text); if (I.host.show) await I.host.show({ kind: 'mesh' }); return; }
    let args = s.args.slice(), a0 = args[0], w = a0.a === 'pos' && a0.e.k === 'id' && !I.has(a0.e.name) ? lc(a0.e.name) : '';
    const local = args.some((a) => a.a === 'prep' && a.w === 'on') || ['refine', 'refinement', 'sphere', 'divisions'].includes(w) || (args.length > 1 && args.some((a) => a.a === 'pos' && a.e.k === 'dot' && a.e.side));
    if (!local) {
      if (w === 'size') args.shift();
      const box = Object.assign({}, I.doc.mesh);
      await I.apply(args, S.mesh.fields, box, { kind: 'mesh', title: 'The mesh', usage: 'mesh size 4mm', word: async (x, a) => { if (x === 'settings') return true; err(a, '“' + x + '” isn’t a mesh setting.', mean(x, [...fieldNames(S.mesh.fields), 'tet', 'hex', 'linear', 'quadratic', 'refine', 'divisions'])); } });
      return I.edit('Change the mesh', (d) => { for (const f of S.mesh.fields) d.mesh[f.k] = box[f.k]; });
    }
    const kind = ['refine', 'refinement'].includes(w) ? 'refine' : ['hex', 'tet', 'auto', 'method'].includes(w) ? 'method' : 'size', def = S.meshLocal[kind], o = S.newMeshLocal(kind);
    if (w === 'sphere') o.how = 'sphere'; if (w === 'divisions') o.how = 'div';
    if (w && !['hex', 'tet', 'auto'].includes(w)) args.shift();
    const nm = o.name;
    await I.apply(args, def.fields, o, { kind, title: 'A mesh control', label: 'This mesh control', usage: 'mesh size 1mm on plate.holes' });
    if (!o.scope) err(s, 'Say where, like “mesh size 1mm on plate.holes”.');
    await I.put('meshLocal', o, o.name === nm ? null : o.name, (d) => d.mesh.locals);
  } });

  cmd('analysis', 'Analysis', { use: 'analysis s1 = static large=on', text: 'Starts an analysis: ' + Object.keys(S.analysis).map((k) => primaryName('analysis', k) && k).join(', ') + '. Loads typed after it go into it. “from” takes a start or prestress from an earlier one: “analysis b1 = buckling from s1”.', async run(I, s) {
    const { name, args } = await I.nameArg(s, [], true), a0 = args[0];
    if (!a0) return commandOf('list').run(I, { args: [{ a: 'pos', e: { k: 'id', name: 'analyses' } }] });
    if (a0.a !== 'pos' || a0.e.k !== 'id') err(a0, 'Expected the type of analysis.', 'For example “analysis s1 = static”.');
    const k = kindOf('analysis', a0.e.name);
    if (!k) err(a0.e, 'There is no analysis type called “' + a0.e.name + '”.', mean(a0.e.name, [...kindNames.analysis.keys()], 'Choose ' + listWords(Object.keys(S.analysis), true) + '.'));
    const def = S.analysis[k], n = S.newAnalysis(k), rest = [], old = I.doc.analyses.find((x) => name && x.name === name);
    n.name = name || def.label;
    for (const a of args.slice(1)) {
      if (a.a === 'prep' && (a.w === 'from' || a.w === 'after')) { const v = await I.ev(a.e); if (v instanceof Ref && v.g === 'analysis') { const p = findObj(I.doc, v); if (!(def.from || []).includes(p.type)) err(a, 'A ' + def.label.toLowerCase() + ' analysis can’t start from a ' + S.analysis[p.type].label.toLowerCase() + ' one.', def.from ? 'It can use ' + listWords(def.from.map((t) => S.analysis[t].label.toLowerCase()), true) + '.' : ''); n.from = v.id; continue; } if (a.w === 'after' || !isNum(v)) err(a.e, 'Expected an earlier analysis, found ' + what(v) + '.', I.namesOf('analysis')); }
      if (a.a === 'key' && a.name === 'from' && !S.analysis[k].fields.some((f) => f.k === 'f0')) { const v = await I.ev(a.e); if (v instanceof Ref) { n.from = v.id; continue; } }
      if (a.a === 'prep' && a.w === 'named') { n.name = await asText(I, a); n.named = true; continue; }
      rest.push(a);
    }
    if (def.needsFrom && !n.from) { const p = [I.doc.analyses.find((x) => x.id === I.cur), ...I.doc.analyses.slice().reverse()].find((x) => x && def.from.includes(x.type) && x !== old); if (!p) err(s, 'A ' + def.label.toLowerCase() + ' analysis needs a static one that holds the loads.', 'For example “analysis b1 = buckling from s1”.'); n.from = p.id; }
    await I.apply(rest, def.fields, n.set, { kind: k, title: 'A ' + def.label.toLowerCase() + ' analysis', an: n });
    const r = await I.put('analysis', n, name, (d) => d.analyses);
    I.cur = r.id;
  } });
  cmd('use', 'Analysis', { use: 'use s1', text: 'Makes an analysis the one that new loads, “solve” and results refer to.', async run(I, s) { const v = s.args[0] && s.args[0].a === 'pos' ? await I.ev(s.args[0].e) : null; if (!(v instanceof Ref && v.g === 'analysis')) err(s.args[0] || s, 'Expected an analysis.', I.namesOf('analysis')); I.cur = v.id; } });

  /* every load and support in the schema is a command */
  const LOADEG = { fixed: 'fix bar.x-', disp: 'displacement bar.x- z=0', remoteDisp: 'remote_displacement bar.x+ y=1mm rz=0', frictionless: 'frictionless bar.z-', cylSup: 'pin bracket.hole axial=free', elasticSup: 'foundation slab.z- 50N/mm^3', simpleSup: 'simple edges of plate.z-', fixedRot: 'fixed_rotation beam1.start', force: 'force bar.x+ 500N down', pressure: 'pressure plate.z+ 2MPa', hydro: 'hydrostatic tank.x- at 0 0 2m', linePressure: 'line_load edges of bar.z+ 5N/mm down', remoteForce: 'remote_force bar.x+ 500N down at 200mm 0 0', bearing: 'bearing plate.hole 2kN +x', moment: 'moment shaft.z+ 20N*m +z', bolt: 'bolt stud 15kN', gravity: 'gravity down', accel: 'acceleration 5g +x', rotvel: 'spin all 3000rpm +z', rotacc: 'rotational_acceleration all a=100', tempLoad: 'body_temperature all 80degC', baseExc: 'shake 1g +z', spectrumIn: 'spectrum_input +z tab=[[1Hz, 1g], [30Hz, 1g]]', psdIn: 'psd +z tab=[[20Hz, 0.01], [2000Hz, 0.01]]', temp: 'temperature sink.z- 90degC', convection: 'convection sink.z+ 25W/m^2/K 20degC', radiation: 'radiation sink.z+ 0.8 20degC', heatFlux: 'heat_flux chip.z- 5000W/m^2', heatFlow: 'heat_flow chip.z- 20W', heatGen: 'heat_generation chip 1e6W/m^3', insulated: 'insulate bar.y+', compOnly: 'compression_only bar.z-', rigidWall: 'wall up at 0 0 -1mm', initVel: 'initial_velocity bar 3m/s down' };
  for (const kind in S.load) {
    const def = S.load[kind], nm = primaryName('load', kind), also = [...kindNames.load].filter(([w, k]) => k === kind && w !== nm).map(([w]) => w).join(' ');
    cmd(nm, def.group === 'Supports' ? 'Supports' : def.group === 'Thermal' ? 'Heat' : 'Loads', { also, kind: ['load', kind], use: LOADEG[kind] || nm, text: def.label + '. Works in ' + listWords(def.on.map((t) => S.analysis[t].label.toLowerCase())) + '.', async run(I, s, c) {
      let k = kind, d = def, tid = null;
      for (const a of s.args) if (a.a === 'prep' && a.w === 'in') { const v = await I.ev(a.e); if (v instanceof Ref && v.g === 'analysis') tid = v.id; }
      const an = await I.target(tid, s, d), phys = S.analysis[an.type].phys;
      if (k === 'temp' && phys === 'struct') k = 'tempLoad'; else if (k === 'tempLoad' && phys === 'heat') k = 'temp';
      d = S.load[k];
      if (!d.on.includes(an.type)) err(s.tok, d.label + ' can’t be used in “' + an.name + '”, which is a ' + S.analysis[an.type].label.toLowerCase() + ' analysis.', 'It works in ' + listWords(d.on.map((t) => S.analysis[t].label.toLowerCase())) + '.');
      const { name, args } = await I.nameArg(s, d.fields, false), o = S.newLoad(k), nm0 = (o.name = name || d.label);
      const used = await I.apply(args, d.fields, o, { kind: k, ctx: an, an, title: d.label, label: d.label, usage: c.use });
      if (d.fields.some((f) => f.t === 'scope') && !o.scope) err(s, 'Say where it goes.', 'For example “' + c.use + '”.');
      const sized = d.fields.find((f) => ['mag', 'p', 'F', 'q', 'Q'].includes(f.k) && (!f.show || f.show(o, an)));
      if (sized && !used.has(sized.k) && o[sized.k] === 0) I.emit('warn', '“' + (name || d.label) + '” has no size yet, so it does nothing. Give it one, like “' + c.use + '”.');
      if (['disp', 'remoteDisp'].includes(k) && ['ux', 'uy', 'uz', 'rx', 'ry', 'rz'].every((q) => o[q] == null)) err(s, 'Say which directions to hold.', 'For example “' + c.use + '”; directions you leave out stay free.');
      if (o.name !== nm0) o.named = true;
      await I.put('load', o, name, (doc) => doc.analyses.find((x) => x.id === an.id).loads);
    } });
  }

  cmd('solve', 'Analysis', { also: 'run', use: 'solve', text: 'Solves the current analysis and any it depends on. “solve s1”, “solve all”.', async run(I, s) {
    let l = [];
    for (const a of s.args) { const v = a.a === 'pos' ? await I.ev(a.e) : err(a, 'Didn’t expect this after “solve”.'); if (v === ALL) l = I.doc.analyses.filter((x) => !x.off).map((x) => x.id); else if (v instanceof Ref && v.g === 'analysis') l.push(v.id); else err(a, 'Expected an analysis, found ' + what(v) + '.', I.namesOf('analysis')); }
    if (!l.length) { const a = I.doc.analyses.find((x) => x.id === I.cur) || I.doc.analyses[I.doc.analyses.length - 1]; if (!a) err(s, 'There is no analysis to solve.', 'Start one with “analysis s1 = static”.'); l = [a.id]; }
    for (const id of l) {
      const a = I.doc.analyses.find((x) => x.id === id), t0 = Date.now();
      const r = await I.host.solve(id, (p) => I.emit('progress', p.text || '', { pct: p.pct, series: p.series }), I.signal);
      const st = r.stats || {};
      I.emit(r.ok === false ? 'warn' : 'done', '“' + a.name + '” ' + (r.ok === false ? 'stopped before it was finished' : 'solved') + (st.eqs ? ': ' + st.eqs.toLocaleString('en-US') + ' equations' : '') + ', ' + trim((Date.now() - t0) / 1000, 2) + ' s.', { analysis: id });
      for (const w of r.warnings || []) I.emit('warn', typeof w === 'string' ? w : w.text || String(w));
      await I.tick();
    }
  } });
  cmd('result', 'Results', { use: 'result peak = stress on bar.x-', text: 'Adds a result to the project, so it appears in the app. “result r = reaction of fix1”, “result p = path from [0,0,0] to [10mm,0,0] field=stress”.', async run(I, s) {
    let { name, args } = await I.nameArg(s, [], true);
    const a0 = args[0]; if (!a0 || a0.a !== 'pos') err(s, 'Say which result, like “result peak = stress on bar.x-”.');
    let kind = null, over = {};
    const k = a0.e.k === 'id' && kindOf('result', a0.e.name);
    if (a0.e.k === 'id' && ['reaction', 'force_reaction'].includes(lc(a0.e.name))) kind = 'reaction'; else if (k && !I.has(a0.e.name) && !(S.result[k].field && k !== 'custom')) kind = k; else { const v = await I.ev(a0.e); if (v instanceof Field) { kind = v.kind; over = v.o; } else if (v instanceof Query) { kind = v.f.kind; over = v.f.o; } else err(a0.e, 'Expected a result like stress or deformation.z, found ' + what(v) + '.', '“help results” lists them.'); }
    const def = S.result[kind];
    let tid = null; for (const a of args) if (a.a === 'prep' && (a.w === 'in' || a.w === 'of')) { const v = await I.ev(a.e); if (v instanceof Ref && v.g === 'analysis') { tid = v.id; args = args.filter((x) => x !== a); } }
    let an = await I.target(tid, s, def);
    if (!def.on.includes(an.type)) { const b = !tid && I.doc.analyses.slice().reverse().find((x) => def.on.includes(x.type)); if (!b) err(a0.e, def.label + ' isn’t a result of a ' + S.analysis[an.type].label.toLowerCase() + ' analysis.', 'It comes from ' + listWords(def.on.map((t) => S.analysis[t].label.toLowerCase()), true) + '.'); an = b; }
    const o = S.newResult(kind, Object.assign({}, over)), nm0 = (o.name = name || fieldLabelOf(kind, over)), fields = def.fields.map((f) => (f.k === 'load' ? Object.assign({}, f) : f));
    await I.apply(args.slice(1), fields, o, { kind, ctx: an, an, title: def.label, label: def.label });
    if (o.name !== nm0) o.named = true;
    await I.put('result', o, name, (d) => d.analyses.find((x) => x.id === an.id).results);
  } });
  const fieldLabelOf = (kind, o) => (S.result[kind].field ? fieldLabel(new Field(kind, o)) : S.result[kind].label);
  cmd('show', 'Results', { use: 'show stress', text: 'Shows a result on the model with its highest and lowest value. “show max stress on bar.x-”, “show deformation at 2”, “show mesh”, “show bar.x+”.', async run(I, s) {
    let mark = null, q = null, args = s.args.slice(), scale = null;
    while (args[0] && args[0].a === 'pos' && args[0].e.k === 'id' && ['max', 'min', 'maximum', 'minimum'].includes(lc(args[0].e.name))) { mark = lc(args[0].e.name).slice(0, 3); args.shift(); }
    const a = args.shift(); if (!a) err(s, 'Say what to show, like “show stress”.');
    if (a.a !== 'pos') err(a, 'Say what to show first, like “show stress on bar”.');
    if (a.e.k === 'id' && ['geometry', 'model', 'parts'].includes(a.e.name)) { if (I.host.show) await I.host.show({ kind: 'geometry' }); return; }
    if (a.e.k === 'id' && a.e.name === 'mesh') { await I.host.mesh(); if (I.host.show) await I.host.show({ kind: 'mesh' }); return; }
    const v = await I.ev(a.e);
    if (v instanceof Table) return I.showTable(v);
    if (v instanceof Sel || (v instanceof Ref && ['part', 'named'].includes(v.g))) { const x = v instanceof Ref ? (v.g === 'part' ? selOf(v) : I.plain(v)) : v; if (I.host.show) await I.host.show({ kind: 'select', scope: { kind: x.kind, items: x.items } }); return I.emit('text', text(x, I.sys)); }
    if (v instanceof Ref && v.g === 'result') { const o = findObj(I.doc, v); if (!S.result[o.kind].field) err(a, '“' + v.name + '” can’t be drawn on the model.'); const over = Object.assign({}, o); q = new Query(new Field(o.kind, over)); q.of = analysisOf(I.doc, v).id; q.on = o.scope && o.scope.kind !== 'all' ? o.scope : null; q.set = o.set === 'last' || o.set === 'max' ? o.set : o.set + 1; } else if (v instanceof Field || v instanceof Query) q = v instanceof Query ? v : new Query(v); else err(a, 'Can’t show ' + what(v) + '.', 'Use “print” for numbers.');
    for (const b of args) {
      if (b.a === 'prep' && b.w === 'on') q.on = await I.toScope(await I.ev(b.e), 'body face edge vertex', b.e);
      else if (b.a === 'prep' && b.w === 'of') { const x = await I.ev(b.e); if (!(x instanceof Ref && x.g === 'analysis')) err(b.e, 'Expected an analysis.', I.namesOf('analysis')); q.of = x.id; } else if (b.a === 'prep' && b.w === 'at') I.whenWhere(q, await I.ev(b.e), b.e); else if (b.a === 'key' && b.name === 'scale') scale = +(await I.ev(b.e)); else err(b, 'Didn’t expect this here.', 'For example “show stress on bar at 0.5s scale=20”.');
    }
    if (q.p) return I.emit('text', fieldLabel(q.f) + ' there: ' + text(await I.probe(q), I.sys));
    const { a: an, r } = await I.fieldData(q, s), qn = fieldQ(q.f), at = (p) => (p ? ' at ' + text((Array.isArray(p) ? p : [p.x, p.y, p.z]).map((x) => new Qty(x, DIM.length, 'length')), I.sys, 4) : ''), Y = (x) => fmtQ(new Qty(x, DIM[qn] || D(), qn), I.sys);
    if (r.maxAt) I.at = (Array.isArray(r.maxAt) ? r.maxAt : [r.maxAt.x, r.maxAt.y, r.maxAt.z]).map((x) => new Qty(x, DIM.length, 'length'));
    I.emit('result', fieldLabel(q.f) + ' in “' + an.name + '”: ' + (mark === 'min' ? '' : 'highest ' + Y(r.max) + at(r.maxAt)) + (mark ? '' : ', ') + (mark === 'max' ? '' : 'lowest ' + Y(r.min) + at(r.minAt)), { analysis: an.id });
    let data = r, marks = null; // numbers from an edge or a corner are read there, but drawn on the whole part
    if (I.host.show && q.on && ['edge', 'vertex'].includes(q.on.kind)) { const w = Object.assign(new Query(q.f), { of: an.id, set: q.set, setN: q.setN }); data = Object.assign({}, (await I.fieldData(w, s)).r, { maxAt: r.maxAt, minAt: r.minAt }); marks = { max: r.max, min: r.min }; }
    if (I.host.show) await I.host.show({ kind: 'field', analysis: an.id, key: fieldKey(q.f), res: Object.assign({ kind: q.f.kind }, fieldObj(q.f)), q: qn, label: fieldLabel(q.f), data, marks, set: await I.setOf(an, q.set, s), scope: q.on, mark, scale });
  } });
  cmd('view', 'Results', { use: 'view iso', text: 'Turns the 3D view: iso, front, back, left, right, top, bottom, or fit.', async run(I, s) { const w = s.args[0] && s.args[0].a === 'pos' ? await asText(I, s.args[0]) : 'fit', v = { iso: 'iso', fit: 'fit', top: 'z', bottom: '-z', front: '-y', back: 'y', left: '-x', right: 'x', x: 'x', y: 'y', z: 'z' }[lc(w)]; if (!v) err(s.args[0], '“' + w + '” isn’t a view.', mean(w, ['iso', 'fit', 'top', 'bottom', 'front', 'back', 'left', 'right'])); if (I.host.show) await I.host.show({ kind: 'view', view: v }); } });
  cmd('print', 'Results', { use: 'print max(stress), at', text: 'Writes values, separated by commas. In quotes, {braces} hold values: print "peak {max(stress):3} at {at}". “in” changes the unit: print max(stress) in ksi.', async run(I, s) {
    const out = [];
    for (const a of s.args) { if (a.a !== 'pos') err(a, 'Didn’t expect “' + a.w + '” here.'); const v = await I.read(await I.ev(a.e)); if (v instanceof Table && s.args.length === 1) return I.showTable(v); out.push(v instanceof Field || v instanceof Query ? err(a.e, 'A result has many values. Ask for one of them.', 'For example “max(' + (a.e.k === 'id' ? a.e.name : 'stress') + ')”, or “' + (a.e.k === 'id' ? a.e.name : 'stress') + ' at [0, 0, 0]”.') : text(v, I.sys)); }
    I.emit('text', out.join('  '));
  } });
  cmd('assert', 'Results', { use: 'assert max(stress) < 200MPa, "too weak"', text: 'Stops the script when something isn’t true. “assert max(deformation) = 2mm within 5%” allows a tolerance.', async run(I, s) {
    const a = s.args[0]; if (!a) err(s, 'Say what should be true.');
    const c = a.e;
    if (I.truth(await I.ev(c), c)) return;
    const msg = s.args[1] ? text(await I.ev(s.args[1].e), I.sys) : '';
    let got = '';
    if (c.k === 'cmp') { const l = await I.read(await I.ev(c.l)), r = await I.read(await I.ev(c.r)); got = 'It is ' + text(l, I.sys) + (c.r.k === 'num' ? '' : ', and the other side is ' + text(r, I.sys)) + '.'; }
    err(c, 'This check failed' + (msg ? ': ' + msg.replace(/[.\s]+$/, '') : '') + '.', got);
  } });
  cmd('table', 'Results', { use: 'table sweep = "Height", "Stress"', text: 'Starts a table with these column names. Rows go in with “add h, max(stress) to sweep”.', async run(I, s) {
    const { name, args } = await I.nameArg(s, [], true); if (!name) err(s, 'Give the table a name.', 'For example “table sweep = "Height", "Stress"”.');
    const cols = []; for (const a of args) { const v = await I.ev(a.e); cols.push(...(Array.isArray(v) ? v : [v]).map((x) => text(x, I.sys))); }
    if (!cols.length) err(s, 'Give the columns names.'); I.set(name, new Table(name, cols));
  } });
  cmd('add', 'Results', { use: 'add h, max(stress) to sweep', text: 'Adds a row to a table, or an item to a list.', async run(I, s) {
    const to = s.args.find((a) => a.a === 'prep' && a.w === 'to'); if (!to) err(s, 'Say where to add it.', 'For example “add h, max(stress) to sweep”.');
    const t = await I.ev(to.e), v = []; for (const a of s.args) if (a.a === 'pos') { const x = await I.read(await I.ev(a.e)); v.push(x instanceof Field || x instanceof Query ? err(a.e, 'A result has many values. Use max( ), min( ) or avg( ).') : x); }
    if (Array.isArray(t)) { t.push(...v); return; }
    if (!(t instanceof Table)) err(to.e, 'Expected a table or a list, found ' + what(t) + '.');
    const row = v.length === 1 && Array.isArray(v[0]) && t.cols.length > 1 ? v[0] : v;
    if (row.length !== t.cols.length) err(s, 'The table “' + t.name + '” has ' + plural(t.cols.length, 'column') + ', and this gives ' + plural(row.length, 'value') + '.');
    t.rows.push(row);
  } });
  cmd('chart', 'Results', { also: 'plot', use: 'chart sweep', text: 'Draws a table: the first column across, the others up. “chart sweep x="Height" y="Stress"”, “chart path(stress, a, b) title="Through the wall"”, or two lists: “chart xs, ys”.', async run(I, s) {
    let title = '', X = null, Y = null, log = ''; const pos = [];
    for (const a of s.args) { if (a.a === 'pos') { const v = await I.read(await I.ev(a.e)); if (v instanceof Query || v instanceof Field) err(a.e, 'A chart needs a table.', 'Use history( ) or path( ) to make one.'); pos.push(v); } else if (a.a === 'key' && a.name === 'title') title = text(await I.ev(a.e), I.sys); else if (a.a === 'key' && a.name === 'x') X = await asText(I, a); else if (a.a === 'key' && a.name === 'y') { const v = await I.ev(a.e); Y = Array.isArray(v) ? v : [text(v, I.sys)]; } else if (a.a === 'key' && a.name === 'log') log = text(await asText(I, a), I.sys); else err(a, 'Didn’t expect this here.', 'A chart takes a table, x, y, title and log.'); }
    const t = pos[0]; let tb = t;
    if (Array.isArray(t)) { const ys = pos.slice(1); if (!ys.length) { tb = new Table('Values', ['Number', 'Value']); tb.rows = t.every((r) => Array.isArray(r) && r.length === 2) ? t : t.map((v, i) => [i + 1, v]); } else { tb = new Table('Values', ['x', ...ys.map((_, i) => (ys.length > 1 ? 'y' + (i + 1) : 'y'))]); tb.rows = t.map((v, i) => [v, ...ys.map((y) => y[i])]); } }
    if (!(tb instanceof Table)) err(s.args[0] || s, 'A chart needs a table or lists of numbers.');
    if (!tb.rows.length) err(s, 'The table “' + tb.name + '” is empty.');
    const d = tableData(tb, I.sys), col = (n) => { const i = tb.cols.findIndex((c) => slug(c) === slug(n)); return i < 0 ? err(s, 'The table has no column “' + n + '”.', mean(n, tb.cols)) : i; }, xi = X ? col(X) : 0, yi = Y ? Y.map(col) : tb.cols.map((_, i) => i).filter((i) => i !== xi && d.cols[i].num);
    if (!d.cols[xi].num) { // names across the bottom: bars
      I.emit('chart', title || tb.name, { chart: { title, cats: d.rows.map((r) => String(r[xi])), series: yi.map((i) => ({ name: d.cols[i].label, unit: d.cols[i].unit, q: d.cols[i].q, v: d.rows.map((r) => r[i]), si: d.si.map((r) => r[i]) })), x: { label: d.cols[xi].label }, y: { label: yi.length === 1 ? d.cols[yi[0]].label : '', unit: d.cols[yi[0]].unit, q: d.cols[yi[0]].q } } }); return;
    }
    const q0 = d.cols[yi[0]];
    I.emit('chart', title || tb.name, { chart: { title: title || (tb.name === 'Values' ? '' : ''), x: { label: d.cols[xi].label, unit: d.cols[xi].unit, q: d.cols[xi].q, log: /x|both|on|yes/.test(log) && log !== 'y' }, y: { label: yi.length === 1 ? q0.label : '', unit: q0.unit, q: q0.q, log: /y|both|on|yes/.test(log) }, series: yi.map((i) => ({ name: d.cols[i].label, unit: d.cols[i].unit, q: d.cols[i].q, pts: d.rows.map((r) => [r[xi], r[i]]).filter((p) => p[0] != null && p[1] != null), si: d.si.map((r) => [r[xi], r[i]]).filter((p) => p[0] != null && p[1] != null) })) } });
  } });
  cmd('save', 'Results', { also: 'export', use: 'save results "bar.vtk"', text: 'Writes a file: results (.vtk, .csv), mesh (.vtk, .inp), geometry (.stl), a table (.csv), project (.json) or script (.txt).', async run(I, s) {
    const strs = s.args.filter((a) => a.a === 'prep' ? ['as', 'to'].includes(a.w) : a.a === 'pos' && ['str', 'tpl'].includes(a.e.k)), a = s.args.find((x) => !strs.includes(x) && x.a === 'pos');
    if (!strs.length) err(s, 'Give the file a name.', 'For example “save results "bar.vtk"”.');
    const file = text(await I.ev(strs[0].e), I.sys), ext = lc((/\.(\w+)$/.exec(file) || [])[1] || ''), w = a && a.e.k === 'id' && !I.has(a.e.name) ? lc(a.e.name) : '';
    if (!I.host.save) err(s, 'Files can’t be saved from here.');
    let data, t = a && !['results', 'mesh', 'project', 'script', 'geometry'].includes(w) ? await I.read(await I.ev(a.e)) : null;
    if (t instanceof Table) data = script.tableCSV(tableData(t, I.sys));
    else if (w === 'project' || (!a && ext === 'json')) data = JSON.stringify(I.doc, null, 1);
    else if (w === 'script' || (!a && ext === 'txt')) data = script.fromDoc(I.doc, { geom: await I.geom().catch(() => null) });
    else {
      if (!I.host.export) err(s, 'This can’t be exported from here.');
      const res = t instanceof Field || t instanceof Query ? t : null, f = res instanceof Query ? res.f : res, an = w === 'results' || res ? I.solvedFor(f, res instanceof Query ? res.of : null, s) : null;
      if (w && !['results', 'mesh', 'geometry'].includes(w) && !res) err(a, 'Can’t save “' + w + '”.', 'Choose results, mesh, geometry, project, script or the name of a table.');
      data = await I.host.export(ext || 'vtk', an ? an.id : null, f ? Object.assign({ kind: f.kind }, fieldObj(f)) : null, { what: w || (res ? 'results' : 'mesh') });
    }
    await I.host.save(file, data); I.emit('done', 'Saved ' + file + '.');
  } });
  cmd('list', 'Project', { use: 'list faces of bar', text: 'Lists parts, materials, loads, analyses, results, groups, connections, or any selection.', async run(I, s) {
    const doc = I.doc, a = s.args[0], w = a && a.a === 'pos' && a.e.k === 'id' ? lc(a.e.name) : a ? '' : 'parts', T = (n, cols, rows) => (rows.length ? I.showTable(Object.assign(new Table(n, cols), { rows })) : I.emit('text', 'There are none.'));
    const mat = (id) => (doc.materials.find((m) => m.id === id) || { name: id }).name;
    if (w === 'parts') return T('Parts', ['Name', 'Shape', 'Material', 'At'], doc.parts.map((p) => [p.name, p.src.type === 'shape' ? S.shape[p.src.shape].label : p.src.type === 'mesh' ? 'Imported mesh' : 'Imported file', mat(p.mat), text(p.place.t.map((v) => ofQ(v, 'length')), I.sys, 4)]));
    if (w === 'materials') { const row = (m, where) => [m.id.length < 12 && S.library.some((l) => l.id === m.id) ? m.id : slug(m.name), m.name, ofQ(typeof m.E === 'number' ? m.E : m.E.tab[0][1], 'stress'), ofQ(m.rho, 'density'), ofQ(m.Sy, 'stress'), where]; return T('Materials', ['Type this', 'Name', 'Young’s modulus', 'Density', 'Yield', 'In'], [...doc.materials.map((m) => row(m, 'project')), ...S.library.filter((l) => !doc.materials.some((m) => m.id === l.id)).map((m) => row(m, 'library'))]); }
    if (w === 'loads') return T('Loads and supports', ['Name', 'Kind', 'Analysis', 'On'], doc.analyses.flatMap((x) => x.loads.map((l) => [l.name, S.load[l.kind].label, x.name, scopeText(doc, l.scope)])));
    if (w === 'analyses') return T('Analyses', ['Name', 'Type', 'Loads', 'State'], doc.analyses.map((x) => [x.name, S.analysis[x.type].label, x.loads.length, { solved: 'solved', stale: 'needs solving again', failed: 'failed' }[I.host.status(x.id)] || 'not solved']));
    if (w === 'results') return T('Results', ['Name', 'Kind', 'Analysis'], doc.analyses.flatMap((x) => x.results.map((l) => [l.name, S.result[l.kind].label, x.name])));
    if (w === 'groups') return T('Groups', ['Name', 'Holds'], doc.named.map((n) => [n.name, scopeText(doc, n.scope)]));
    if (w === 'connections') return T('Connections', ['Name', 'Kind', 'Type'], doc.connections.map((c) => [c.name, S.connection[c.kind].label, c.type && c.type !== c.kind ? c.type : '']));
    if (w === 'shapes') return I.emit('help', helpText('shapes'), { help: helpTopic('shapes') });
    if (w === 'variables') return T('Variables', ['Name', 'Value'], [...I.globals].map(([k, v]) => [k, text(v, I.sys)]));
    let v = await I.ev(a.e); if (v instanceof Ref && v.g === 'part') v = selOf(v); else if (v instanceof Ref && v.g === 'named') v = I.plain(v);
    if (v instanceof Sel) return listSel(I, v);
    I.emit('text', text(await I.read(v), I.sys));
  } });
  function scopeText(doc, sc) { if (!sc) return ''; if (sc.kind === 'all') return 'all bodies'; if (sc.kind === 'named') return (doc.named.find((n) => n.id === sc.id) || {}).name || ''; const ps = [...new Set(sc.items.map((i) => i[0]))].map((id) => (doc.parts.find((p) => p.id === id) || {}).name); return sc.kind === 'body' ? ps.join(', ') : plural(sc.items.length, ...KINDWORD[sc.kind]) + ' of ' + ps.join(', '); }
  cmd('delete', 'Project', { also: 'remove', use: 'delete bar2', text: 'Removes objects from the project by name.', async run(I, s) {
    if (!s.args.length) err(s, 'Say what to delete.');
    for (const a of s.args) {
      let v = a.a === 'pos' ? await I.ev(a.e) : err(a, 'Expected the name of something in the project.');
      const l = (Array.isArray(v) ? v : [v]).flatMap((x) => (x instanceof Sel && x.kind === 'body' ? x.items.map((i) => new Ref('part', i[0], '')) : [x]));
      for (const r of l) {
        if (!(r instanceof Ref) || !GROUPS[r.g]) err(a, 'Can’t delete ' + what(r) + '.');
        await I.edit('Delete ' + r.name, (d) => {
          if (r.g === 'load' || r.g === 'result') { const an = analysisOf(d, r); if (an) an[r.g + 's'] = an[r.g + 's'].filter((x) => x.id !== r.id); return; }
          const L = GROUPS[r.g](d); L.splice(L.findIndex((x) => x.id === r.id), 1);
          if (r.g === 'analysis') for (const x of d.analyses) if (x.from === r.id) x.from = null;
          if (r.g === 'part') { // geometry that is gone can't stay selected
            const cut = (o, k) => { if (o[k] && o[k].items) { o[k].items = o[k].items.filter((i) => i[0] !== r.id); if (!o[k].items.length) o[k] = null; } };
            d.named.forEach((n) => cut(n, 'scope')); d.connections.forEach((c) => { cut(c, 'a'); cut(c, 'b'); }); d.mesh.locals.forEach((c) => cut(c, 'scope')); d.analyses.forEach((x) => { x.loads.forEach((q) => cut(q, 'scope')); x.results.forEach((q) => cut(q, 'scope')); });
          }
        });
        if (r.id === I.cur) I.cur = null;
        if (I.last && I.last.id === r.id) I.last = null;
      }
    }
  } });
  cmd('rename', 'Project', { use: 'rename bar as beam', text: 'Changes the name of something in the project.', async run(I, s) { const a = s.args[0], b = s.args[1], v = a && a.a === 'pos' ? await I.ev(a.e) : null; if (!(v instanceof Ref) || !b) err(s, 'Write the old name and the new one, like “rename bar as beam”.'); const nm = await asText(I, b); await I.edit('Rename', (d) => { findObj(d, v).name = nm; }); } });
  for (const [w, off, t] of [['disable', true, 'Leaves a part, load, result or connection out without deleting it.'], ['enable', false, 'Puts back what “disable” left out.']]) cmd(w, 'Project', { use: w + ' f1', text: t, async run(I, s) { if (!s.args.length) err(s, 'Say what to ' + w + '.'); for (const a of s.args) { const v = await I.ev(a.e); if (!(v instanceof Ref) || !GROUPS[v.g]) err(a, 'Expected the name of something in the project, found ' + what(v) + '.'); await I.edit(w === 'disable' ? 'Turn off' : 'Turn on', (d) => { const o = findObj(d, v); if (v.g === 'part') o.suppressed = off; else o.off = off; }); } } });
  cmd('new', 'Project', { use: 'new project "Bracket study"', text: 'Clears everything and starts an empty project. Units stay as they were.', async run(I, s) {
    const a = s.args.filter((x) => !(x.a === 'pos' && x.e.k === 'id' && x.e.name === 'project')), nm = a[0] ? text(await I.ev(a[0].e), I.sys) : 'Untitled', u = I.doc.units;
    if (I.host.reset) await I.host.reset(Object.assign(S.newDoc(nm), { units: u })); else await I.edit('New project', (d) => { for (const k in d) delete d[k]; Object.assign(d, S.newDoc(nm), { units: u }); });
    I.cur = null; I.last = null; I.at = null; I.picked = null;
  } });
  cmd('project', 'Project', { use: 'project "Bracket study"', text: 'Names the project.', async run(I, s) { if (!s.args.length) return I.emit('text', I.doc.name); const nm = await asText(I, s.args[0]); await I.edit('Rename project', (d) => { d.name = nm; }); } });
  cmd('units', 'Project', { use: 'units mm', text: 'Units for numbers typed without one and for everything printed: mm (N, MPa), m (N, Pa), in (lbf, psi), ft (lbf, ksf) or inksi (kip, ksi).', async run(I, s) { if (!s.args.length) return I.emit('text', TR.unitSystems.find((u) => u.id === I.sys).label); const w = await (s.args[0].e.k === 'id' ? s.args[0].e.name : asText(I, s.args[0])), u = TR.unitSystems.find((x) => x.id === w); if (!u) err(s.args[0], '“' + w + '” isn’t one of the unit choices.', 'Choose ' + listWords(TR.unitSystems.map((x) => x.id), true) + '.'); await I.edit('Units', (d) => { d.units = w; }); } });
  cmd('help', 'Project', { use: 'help force', text: 'Explains a command, a function, a shape, a result or a topic.', async run(I, s) { const w = s.args.map((a) => (a.e && a.e.k === 'id' ? a.e.name : a.e && a.e.k === 'str' ? a.e.v : a.w || '')).filter(Boolean).join(' '), h = helpTopic(w); if (!h) err(s.args[0] || s, 'There is no help on “' + w + '”.', mean(w, topics().map((t) => t.name))); I.emit('help', helpText(w), { help: h }); } });
  const COMMAND_WORDS = COMMANDS.map((c) => c.name);
  const shapeUse = (k) => primaryName('shape', k) + ' ' + S.shape[k].fields.filter((f) => ['num', 'int', 'vec'].includes(f.t) && f.d != null).map((f) => (f.t === 'vec' ? '[0, 0, 0]' : f.t === 'int' ? String(f.d) : fmtQ(ofQ(f.d, f.q), 'mm').replace(' ', ''))).join(' ');
  /* unknown first words, found without running anything */
  function checkWords(src) {
    const out = [], funcs = new Set(), seen = new Set(names(src)); let ast;
    try { ast = new Parser(src, { collect: true }).program(); } catch (x) { return out; }
    const walk = (l) => { for (const s of l || []) { if (!s) continue; if (s.k === 'func') { funcs.add(s.name); walk(s.body); } if (s.k === 'include') funcs.add('*'); if (s.arms) s.arms.forEach((a) => walk(a.body)); walk(s.other); if (s.k !== 'func' && s.body) walk(s.body); } };
    walk(ast);
    const look = (l) => { for (const s of l || []) { if (!s) continue; if (s.k === 'cmd' && !isCommand(s.name) && !funcs.has(s.name) && !funcs.has('*') && s.args.length) out.push(new ScriptError('There is no command called “' + s.name + '”.', s.tok, seen.has(s.name) ? 'To set a value write “' + s.name + ' = …”.' : mean(s.name, [...COMMAND_WORDS, ...funcs]))); if (s.arms) s.arms.forEach((a) => look(a.body)); look(s.other); look(s.body); } };
    look(ast);
    return out;
  }

  /* ================= help ================= */
  const TOPICS = {
    start: ['Getting started', ['One command goes on each line. A line starts with what to do, then what to do it to.', 'A command can be given a name, “force pull = bar.x+ 500N down”, and the name works everywhere after that: “pull.mag = 800N”.', 'Settings that aren’t obvious go in as name=value, in any order.', 'Text after # is a note to yourself.'],
      ['part bar = block 100mm 20mm 10mm', 'material al6061 on bar', 'analysis s1 = static', 'fix bar.x-', 'force bar.x+ 500N down', 'solve', 'print max(stress), at']],
    units: ['Units', ['Put the unit straight after the number: 10mm, 2.5kN, 80degC, 12N/mm^2, 7.85g/cm^3.', 'A number without a unit is read in the project’s units, as if you had typed it in the app. “units mm” sets them.', 'Units are checked, so adding a length to a force is an error instead of a wrong answer.', '“in” shows a value in another unit. °C and °F alone are temperatures; in 1/degC they are differences.', 'In a spoken sum such as 10mm/L, put spaces round the slash when what follows is a variable called like a unit.'],
      ['L = 100mm', 'P = 2.5kN', 'print P / (20mm * 10mm) in ksi']],
    variables: ['Variables and sums', ['“name = value” keeps a number, a list, text or a selection.', '+ - * / ^ and brackets work as usual, and also on whole lists. += adds to what is there.', 'A list is [1, 2, 3]. Its first item is list[1] and its last is list[-1].', 'After a command, a space starts the next value: “move bar 10mm -5mm 0” has three. Write “10mm - 5mm” with spaces on both sides for a subtraction.'],
      ['h = 12mm', 'I = 20mm * h^3 / 12', 'loads = [100N, 200N, 400N]', 'print loads[2] * 1.5']],
    selections: ['Selecting geometry', ['bar.x+ is the outermost face looking along +x; also x- y+ y- z+ z-, and top, bottom, left, right, front, back. On a sheet they mean edges, on a beam its ends.', '“faces of bar where …” picks by any of: ' + Object.keys(ATTR.face).join(', ') + '. Edges have ' + ['length', 'radius', 'dir', 'type', 'x', 'y', 'z'].join(', ') + '.', '“by area last 1” sorts and keeps the largest one. “first 2” keeps the two smallest.', 'Selections add with + , take away with - and overlap with & .', '“edges of bar.x+” are the edges round that face; “faces of” an edge are the ones that meet there.', 'bar.face(3) uses the number shown in the app, and bar.face([10mm, 0, 5mm]) the face closest to a point.', '“group name = …” saves a selection in the project.'],
      ['select faces of bar where normal = +z and area > 1cm^2', 'fix faces of plate where hole and radius = 5mm', 'top = edges of bar.z+ by length last 2', 'group ends = bar.x- + bar.x+']],
    if: ['Decisions', ['Lines between “if” and “end” run only when the condition is true. “else if” and “else” are optional.', 'Compare with = != < > <= >= and join with and, or, not. “a = b within 5%” allows a tolerance.', 'A short one fits on a line: if h > 10mm then print "thick"'],
      ['if max(stress) > 200MPa', '  print "too weak"', 'else if max(deformation) > 1mm', '  print "too soft"', 'else', '  print "fine"', 'end']],
    loops: ['Repeating', ['“for” runs lines once for each value; “while” runs them as long as something is true; “repeat 5” runs them five times.', '“break” leaves the loop and “skip” goes on with the next round.'],
      ['for h in [8mm, 10mm, 12mm]', '  bar.z = h', '  solve', '  print h, max(stress)', 'end', 'for i = 1 to 4', '  part "leg{i}" = cylinder 5mm 50mm at i * 20mm 0 0', 'end']],
    functions: ['Your own commands', ['“function” gives a group of lines a name. It can take inputs, with defaults, and give back a value.', 'Call it with brackets inside a sum, or like a command with the inputs after it.', 'Variables made inside stay inside unless you write “global name”.'],
      ['function peg(name, x, r = 5mm)', '  part "{name}" = cylinder r 30mm at x 0 0', '  return pi * r^2', 'end', 'A = peg("p1", 20mm)', 'peg "p2" 40mm r=8mm']],
    results: ['Reading results', ['max( ), min( ) and avg( ) read a result: ' + ['stress', 'stress.x', 'stress.xy', 'stress.1', 'deformation', 'deformation.z', 'strain', 'plastic', 'temperature', 'flux', 'safety', 'life'].join(', ') + '.', '“on” limits it to a selection, “of” picks an analysis and “at” a point, a time, a frequency or a mode number.', 'After max or min, “at” is the place it was found.', 'Others: reaction(fix1), frequency(1), multiplier(1), path(stress, from, to), history(stress).'],
      ['print max(stress), at', 'print max(stress.x on bar.x-) in ksi', 'print stress at [50mm, 10mm, 10mm]', 'print max(deformation of m1 at 2)', 'print reaction(fix1).z']],
    tables: ['Tables and charts', ['“table” names the columns, “add … to” puts in a row, “print” shows it and “chart” draws it.', 'sweep.Height is one column as a list. “save sweep "sweep.csv"” writes a file.'],
      ['table sweep = "Height", "Stress"', 'add 10mm, 120MPa to sweep', 'add 12mm, 84MPa to sweep', 'print sweep', 'chart sweep']],
    text: ['Text', ['Text goes in quotes. {braces} hold values: "peak {max(stress)}". “{x:3}” keeps three digits and “{x in MPa}” changes the unit.', 'Names with spaces need backquotes or a function: `Fixed support`.mag, or load("Fixed support").'],
      ['print "h = {12mm:3}"']],
    settings: ['Changing settings', ['Every setting shown in the app can be read and set as object.setting, by its short key or its label: s1.large = on, bar.material = al6061, mesh.growth = 1.3, al6061.Sy = 270MPa.', '“help” with a command, shape, analysis or result lists its settings.', 'A load value can also be a table against time, [[0s, 0N], [1s, 500N]], or a formula in quotes, "1e6*(1 - z/0.1)", which uses metres and seconds and gives SI units.'],
      ['s1.large = on', 's1.sub0 = 10', 'pull.mag = [[0s, 0N], [1s, 500N]]']],
    include: ['Scripts inside scripts', ['“include "name"” runs another saved script at that point, for functions and materials you use often.'], ['include "my materials"']],
    shapes: ['Shapes', null, null], analyses: ['Analyses', null, null], commands: ['All commands', null, null]
  };
  const TOPICALIAS = { unit: 'units', variable: 'variables', arrays: 'variables', lists: 'variables', expressions: 'variables', selection: 'selections', faces: 'selections', edges: 'selections', where: 'selections', else: 'if', conditions: 'if', for: 'loops', while: 'loops', repeat: 'loops', loop: 'loops', function: 'functions', macros: 'functions', macro: 'functions', queries: 'results', charts: 'tables', strings: 'text', fields: 'settings', shape: 'shapes', '': 'start', language: 'start' };
  const fieldRow = (f, kind) => ({ key: f.k, label: f.label, unit: NAMEQ[quantityOf(f, kind)] ? NAMEQ[quantityOf(f, kind)].replace(/^.* like /, '') : '', def: f.d == null || typeof f.d === 'object' ? '' : f.t === 'num' || f.t === 'int' ? fmtQ(ofQ(f.d, quantityOf(f, kind)), 'mm') : f.t === 'bool' ? (f.d ? 'on' : 'off') : String(f.d), opts: Array.isArray(f.opts) ? f.opts.map((o) => [optionName(o), o[1]]) : null, tip: f.tip || '', type: f.t });
  /* {name, title, text:[...], use, example:[lines], fields:[rows], list:[[name, text]]} for a word, or null */
  function helpTopic(word) {
    const w = lc(word || '').trim().replace(/\s+/g, '_'), t = TOPICALIAS[w] || w;
    if (t === 'shapes') return { name: 'shapes', title: 'Shapes', text: ['Write “part name = shape sizes”. Sizes go in this order, or by name.'], list: Object.keys(S.shape).map((k) => [primaryName('shape', k), S.shape[k].label + ': ' + S.shape[k].fields.map((f) => f.k + ' (' + f.label.toLowerCase() + ')').join(', ')]) };
    if (t === 'analyses') return { name: 'analyses', title: 'Analyses', text: ['Write “analysis name = type settings”.'], list: Object.keys(S.analysis).map((k) => [k, S.analysis[k].label + ': ' + S.analysis[k].fields.slice(0, 6).map((f) => f.k).join(', ') + (S.analysis[k].fields.length > 6 ? ' and more' : '')]) };
    if (t === 'commands') return { name: 'commands', title: 'All commands', text: [], list: COMMANDS.map((c) => [c.name, c.use]) };
    const cat = [];
    if (TOPICS[t]) return { name: t, title: TOPICS[t][0], text: TOPICS[t][1], example: TOPICS[t][2] };
    const c = commandOf(w);
    if (c) {
      const def = c.kind ? (c.kind[0] === 'mesh' ? S.mesh : S[c.kind[0]][c.kind[1]]) : c.name === 'material' ? S.material : null;
      cat.push({ name: c.name, title: c.name, group: c.group, use: c.use, text: [c.text], also: c.words.slice(1), fields: def ? def.fields.filter((f) => f.k !== 'name').map((f) => fieldRow(f, c.kind && c.kind[1])) : null });
      if (c.name === 'analysis') cat[0].list = helpTopic('analyses').list;
    }
    if (Object.prototype.hasOwnProperty.call(FN, w)) cat.push({ name: w, title: w + '( )', use: FN[w].use, text: [FN[w].text] });
    const a = kindOf('analysis', w); if (a) cat.push({ name: a, title: S.analysis[a].label + ' analysis', use: 'analysis a1 = ' + a, text: [], fields: S.analysis[a].fields.map((f) => fieldRow(f, a)) });
    const s = kindOf('shape', w); if (s) cat.push({ name: primaryName('shape', s), title: S.shape[s].label, use: 'part p1 = ' + shapeUse(s), text: [], fields: S.shape[s].fields.map((f) => fieldRow(f, s)) });
    const f = kindOf('result', w); if (f) { const d = S.result[f], fam = Object.keys(FAMILY[f] || {}).filter((x) => !/^(xx|yy|zz)$/.test(x)), nm = primaryName('result', f); cat.push({ name: nm, title: d.label, use: d.field ? 'print max(' + nm + ')' : 'result r1 = ' + nm, text: ['From ' + listWords(d.on.map((x) => S.analysis[x].label.toLowerCase())) + ' analyses.' + (fam.length ? ' Parts of it: ' + fam.map((x) => '.' + x).join(' ') + '.' : '')], fields: d.fields.filter((x) => x.t !== 'scope').map((x) => fieldRow(x, f)) }); }
    const m = S.library.find((x) => x.id === w || slug(x.name) === w); if (m && !cat.length) cat.push({ name: m.id, title: m.name, use: 'material ' + m.id + ' on bar', text: [], fields: S.material.fields.filter((x) => (x.t === 'num' && typeof m[x.k] === 'number' && m[x.k])).map((x) => Object.assign(fieldRow(x, 'material'), { def: fmtQ(ofQ(m[x.k], quantityOf(x, 'material')), 'mm') })) });
    if (!cat.length) return null;
    return Object.assign({}, cat[0], cat.length > 1 ? { more: cat.slice(1) } : {});
  }
  function helpText(w) {
    const one = (h) => {
      const l = [h.title];
      for (const t of h.text || []) l.push('  ' + t);
      if (h.use) l.push('  Write:  ' + h.use);
      if (h.also && h.also.length) l.push('  Also:   ' + h.also.join(', '));
      if (h.example) l.push('  Example:', ...h.example.map((x) => '    ' + x));
      if (h.fields && h.fields.length) { l.push('  Settings:'); for (const f of h.fields) l.push('    ' + f.key.padEnd(12) + f.label + (f.opts ? ': ' + f.opts.map((o) => o[0]).join(', ') : f.unit ? ', ' + f.unit : '') + (f.def ? ' (' + f.def + ' unless you say otherwise)' : '')); }
      if (h.list) for (const [a, b] of h.list) l.push('    ' + a.padEnd(16) + b);
      return l.join('\n');
    };
    const h = helpTopic(w); if (!h) return '';
    return [h, ...(h.more || [])].map(one).join('\n\n') + (lc(w || '') === '' ? '\n\n  More: help ' + Object.keys(TOPICS).filter((t) => t !== 'start').join(', help ') : '');
  }
  /* everything there is help on, for a searchable list: {name, title, group, text, words} */
  let topicList = null;
  function topics() {
    if (topicList) return topicList;
    const out = [], add = (name, title, group, txt, w) => out.push({ name, title, group, text: txt || '', words: (name + ' ' + title + ' ' + (w || '')).toLowerCase() });
    for (const t in TOPICS) add(t, TOPICS[t][0], 'Language', (TOPICS[t][1] || [''])[0]);
    for (const c of COMMANDS) add(c.name, c.name, c.group, c.use, c.words.join(' ') + ' ' + c.text + ' ' + (c.kind && c.kind[1] && S[c.kind[0]][c.kind[1]].aka || ''));
    for (const k in S.shape) add(primaryName('shape', k), S.shape[k].label, 'Shapes', shapeUse(k), words(ALIAS.shape[k]).join(' '));
    for (const k in S.analysis) add(k, S.analysis[k].label, 'Analyses', 'analysis a1 = ' + k, S.analysis[k].aka);
    for (const k in S.result) add(primaryName('result', k), S.result[k].label, 'Result names', S.result[k].field ? 'max(' + primaryName('result', k) + ')' : 'result r1 = ' + primaryName('result', k), S.result[k].aka);
    for (const k in FN) add(k, k + '( )', 'Functions', FN[k].text, FN[k].use);
    for (const m of S.library) add(m.id, m.name, 'Materials', 'material ' + m.id + ' on bar', '');
    return (topicList = out);
  }
  Object.assign(script, { help: helpTopic, helpText, topics, commands: () => COMMANDS.map((c) => ({ name: c.name, group: c.group, use: c.use, text: c.text, words: c.words })) });

  /* ================= colouring =================  -> [{s, e, c}] with c one of: com str num unit cmd kw name op side fn field */
  script.tokens = function (src) {
    const out = [], known = names(src), t = lex(src, known, []);
    let start = true;
    for (let i = 0; i < t.length; i++) {
      const k = t[i], n = t[i + 1];
      if (k.t === 'nl') { start = true; continue; }
      if (k.t === 'eof') break;
      let c = '';
      if (k.t === 'com') { out.push({ s: k.s, e: k.e, c: 'com' }); continue; }
      if (k.t === 'str') {
        if (k.raw || !k.v.includes('{')) c = 'str'; else { let p = k.s; for (const m of src.slice(k.s, k.e).matchAll(/\{[^{}]*\}/g)) { const a = k.s + m.index; if (a > p) out.push({ s: p, e: a, c: 'str' }); out.push({ s: a, e: a + m[0].length, c: 'name' }); p = a + m[0].length; } if (p < k.e) out.push({ s: p, e: k.e, c: 'str' }); start = false; continue; }
      } else if (k.t === 'num') { out.push({ s: k.s, e: k.unit ? k.us : k.e, c: 'num' }); if (k.unit) out.push({ s: k.us, e: k.e, c: 'unit' }); start = false; continue; } else if (k.t === 'op') { c = 'op'; if (k.v === ';') { out.push({ s: k.s, e: k.e, c }); start = true; continue; } } else {
        const prev = t[i - 1], dot = prev && prev.t === 'op' && prev.v === '.' && prev.e === k.s;
        if (dot) c = k.side ? 'side' : 'field';
        else if (start && WORDS.has(k.v)) c = 'kw';
        else if (start && isCommand(k.v) && !(n && n.t === 'op' && (n.v === '=' || n.v === '.'))) c = 'cmd';
        else if (WORDS.has(k.v) && k.v !== 'last') c = 'kw';
        else if (PREPS.has(k.v) && !(n && n.t === 'op' && n.v === '=')) c = 'kw';
        else if (n && n.t === 'op' && n.v === '(' && n.s === k.e) c = 'fn';
        else if (n && n.t === 'op' && n.v === '=' && !start) c = 'field';
        else c = 'name';
        if (start && c === 'kw' && ['else', 'then'].includes(k.v)) { out.push({ s: k.s, e: k.e, c }); continue; }
      }
      out.push({ s: k.s, e: k.e, c }); start = false;
    }
    return out;
  };

  /* ================= completion =================  what could be typed at `pos`: {from, to, items:[{text, detail, kind}]} */
  script.complete = function (src, pos, doc, vars) {
    const ls = src.lastIndexOf('\n', pos - 1) + 1, line = src.slice(ls, pos), hash = line.search(/#/);
    if (hash >= 0 && !/["'][^"']*#[^"']*$/.test(line)) return null;
    if ((line.match(/"/g) || []).length % 2) return null;
    const m = /([A-Za-z_]\w*)?$/.exec(line), word = m[1] || '', from = pos - word.length, before = line.slice(0, line.length - word.length);
    if (!word && /\d$/.test(before)) return null;
    const items = [], seen = new Set(), add = (t, detail, kind) => { if (!seen.has(t)) { seen.add(t); items.push({ text: t, detail: detail || '', kind: kind || 'name' }); } };
    doc = doc || S.newDoc();
    const objs = () => { for (const g in GROUPS) for (const o of GROUPS[g](doc)) { const n = o.name; add(/^[A-Za-z_]\w*$/.test(n) ? n : slug(n), GROUPWORD[g], g); } };
    /* names the script itself gives to things, with what they are */
    const made = {}; for (const q of src.matchAll(/^[ \t]*(?:([A-Za-z_]\w*)[ \t]+)?([A-Za-z_]\w*)[ \t]*=(?!=)[ \t]*([A-Za-z_]\w*)?/gm)) made[q[2]] = [q[1] || '', q[3] || ''];
    const unitAt = /(\d(?:\.\d*)?(?:e[+-]?\d+)?)$/i.test(before) && word;
    const start = /^\s*$/.test(before) || /;\s*$/.test(before) || /\bthen\s+$/.test(before);
    const cw = /^\s*([A-Za-z_]\w*)/.exec(before), c = cw && commandOf(cw[1]);
    const dot = /([A-Za-z_]\w*|\)|\])\.$/.exec(before);
    const optsOf = (fields, key) => { const f = findField(fields, key); if (!f) return; if (f.t === 'bool') { add('on', f.label, 'value'); add('off', f.label, 'value'); } if (Array.isArray(f.opts)) for (const o of f.opts) add(optionName(o), o[1], 'value'); if (f.t === 'ref' && f.of === 'materials') { doc.materials.forEach((x) => add(S.library.some((l) => l.id === x.id) ? x.id : slug(x.name), x.name, 'material')); S.library.forEach((x) => add(x.id, x.name, 'material')); } };
    const keysOf = (fields, box, ctx) => { for (const f of fields) if (f.t !== 'scope' && f.k !== 'name') add(f.k + '=', f.label, 'setting'); void box; void ctx; };
    if (unitAt) { for (const u of script.units) if (/^[A-Za-z°µ]/.test(u)) add(u, U[u].q && NAMEQ[U[u].q] ? NAMEQ[U[u].q].replace(/^an? /, '').replace(/ like .*/, '') : '', 'unit'); } else if (dot) {
      const nm = dot[1], obj = doc.parts.find((p) => p.name === nm || slug(p.name) === nm), g = obj ? null : findByName(doc, nm, true) || findByName(doc, nm, false);
      const mk1 = made[nm];
      if (obj || (mk1 && ['part', 'copy'].includes(mk1[0]))) {
        const sh = obj ? (obj.src.type === 'shape' ? obj.src.shape : null) : kindOf('shape', mk1[1]);
        for (const s of ['x+', 'x-', 'y+', 'y-', 'z+', 'z-']) add(s, 'the ' + { 'x+': 'right', 'x-': 'left', 'y+': 'back', 'y-': 'front', 'z+': 'top', 'z-': 'bottom' }[s] + ' side', 'side');
        if (sh) for (const f of S.shape[sh].fields) add(f.k, f.label, 'setting');
        for (const f of S.part.fields) if (!f.show || (obj ? f.show(obj, { kind: obj.kind }) : sh && f.show({ sec: '' }, { kind: S.shape[sh].kind }))) add(f.k, f.label, 'setting');
        for (const [a, b] of [['holes', 'walls of the holes'], ['faces', 'all faces'], ['edges', 'all edges'], ['corners', 'all corners'], ['face(', 'a face by number or point'], ['edge(', 'an edge by number or point'], ['volume', ''], ['mass', ''], ['center', 'centre of volume'], ['at', 'position']]) add(a, b, 'field');
      } else if (g || nm === 'mesh') { const r = g || new Ref('mesh', 'mesh', 'mesh'); for (const q of fieldsOf(doc, r) || []) for (const f of q.fields) add(f.k, f.label, 'setting'); if (r.g === 'mesh') { add('nodes', 'how many', 'field'); add('elements', 'how many', 'field'); } if (r.g === 'analysis') { const o = findObj(doc, r); o.loads.forEach((l) => add(slug(l.name), 'load', 'load')); add('solved', 'yes or no', 'field'); add('equations', 'how many', 'field'); } } else if (mk1 && mk1[0] === 'analysis' && kindOf('analysis', mk1[1])) for (const f of S.analysis[kindOf('analysis', mk1[1])].fields) add(f.k, f.label, 'setting');
      else if (mk1 && commandOf(mk1[0]) && commandOf(mk1[0]).kind && commandOf(mk1[0]).kind[1]) { const k = commandOf(mk1[0]).kind; for (const f of S[k[0]][k[1]].fields) add(f.k, f.label, 'setting'); } else { const f = fieldByName(nm); if (f) { for (const k of Object.keys(FAMILY[f.kind] || {})) if (!/^(xx|yy|zz)$/.test(k)) { const x = FAMILY[f.kind][k]; add(k, fieldLabel(new Field(x[0], x[1] ? { comp: x[1] } : {})), 'field'); } for (const x of fieldDef(f).fields) if (x.t === 'opt' && Array.isArray(x.opts) && x.k !== 'avg') for (const o of x.opts) add(o[0], o[1], 'field'); } }
    } else if (start) {
      for (const k of COMMANDS) add(k.name, k.use, 'command');
      for (const [w, d] of [['if', 'do something only when …'], ['for', 'for h in [5mm, 10mm]'], ['while', 'repeat as long as …'], ['repeat', 'repeat 5'], ['function', 'your own command'], ['include', 'run a saved script here'], ['end', 'closes if, for, while, repeat, function'], ['else', '']]) add(w, d, 'keyword');
      for (const v in made) add(v, made[v][0] || 'variable', 'name'); objs();
    } else {
      const eq = /([A-Za-z_]\w*)\s*=\s*$/.exec(before), first = eq && /^\s*[A-Za-z_]\w*\s+[A-Za-z_]\w*\s*=\s*$/.test(before);
      const kind = c && c.kind && c.kind[1] ? S[c.kind[0]][c.kind[1]] : c && c.kind ? S.mesh : null;
      if (c && c.name === 'part') {
        const sh = /=\s*([A-Za-z_]\w*)/.exec(before), k = sh && kindOf('shape', sh[1]);
        if (first) for (const q in S.shape) add(primaryName('shape', q), S.shape[q].label + ': ' + S.shape[q].fields.map((f) => f.k).join(' '), 'shape');
        else if (eq && k) optsOf([...S.shape[k].fields, ...S.part.fields], eq[1]);
        else if (k) { keysOf(S.shape[k].fields); keysOf(S.part.fields.filter((f) => !f.show || f.show({ sec: '' }, { kind: S.shape[k].kind }))); add('at', 'position', 'keyword'); add('turned', 'rotation', 'keyword'); }
      } else if (c && c.name === 'analysis') {
        const t = /=\s*([A-Za-z_]\w*)/.exec(before), k = t && kindOf('analysis', t[1]);
        if (first) for (const q in S.analysis) add(q, S.analysis[q].label, 'analysis'); else if (eq && k) optsOf(S.analysis[k].fields, eq[1]); else if (k) { keysOf(S.analysis[k].fields); add('from', 'start or prestress from', 'keyword'); }
      } else if (c && c.name === 'material') { if (/^\s*\w+\s+$/.test(before) || first) { doc.materials.forEach((x) => add(slug(x.name), x.name, 'material')); S.library.forEach((x) => add(x.id, x.name, 'material')); } else if (/\bon\s+$/.test(before)) objs(); else { keysOf(S.material.fields); add('on', 'which parts', 'keyword'); } } else if (c && c.name === 'units') TR.unitSystems.forEach((u) => add(u.id, u.label, 'value'));
      else if (c && c.name === 'help') topics().forEach((t) => add(t.name, t.title, 'help'));
      else if (c && c.name === 'view') ['iso', 'fit', 'top', 'bottom', 'front', 'back', 'left', 'right'].forEach((x) => add(x, '', 'value'));
      else if (eq && kind) optsOf(kind.fields, eq[1]);
      else {
        for (const v in made) add(v, made[v][0] || 'variable', made[v][0] || 'name');
        if (vars) for (const v in vars) add(v, 'variable', 'name');
        objs();
        if (kind) { for (const f of kind.fields) { if (Array.isArray(f.opts) && f.opts.length < 9 && ['type', 'how'].includes(f.k)) for (const o of f.opts) add(optionName(o), o[1], 'value'); } keysOf(kind.fields); for (const d of ['down', 'up', 'left', 'right']) if (kind.fields.some((f) => f.t === 'vec' && f.dir)) add(d, 'direction', 'value'); }
        const inWhere = /\bwhere\b[^)]*$/.test(before) && /\b(faces|edges|corners|vertices|bodies)\b/.exec(before);
        if (inWhere) { const k = ENTITY[inWhere[1]]; for (const a in ATTR[k]) add(a, ATTR[k][a], 'field'); if (/type\s*!?=\s*$/.test(before)) ['plane', 'cylinder', 'cone', 'sphere', 'torus', 'free', 'line', 'circle', 'hole'].forEach((x) => add(x, 'type', 'value')); add('and', '', 'keyword'); add('or', '', 'keyword'); }
        for (const w of ['faces', 'edges', 'corners']) add(w + ' of ', 'selection', 'keyword');
        if (!kind) { for (const k in S.result) if (S.result[k].field && k !== 'custom') add(primaryName('result', k), S.result[k].label, 'result'); for (const f in FN) add(f + '(', FN[f].text, 'function'); }
        if (c && (c.name === 'result' || c.name === 'show')) for (const k in S.result) add(primaryName('result', k), S.result[k].label, 'result');
      }
    }
    const w = lc(word), rank = (i) => { const t = lc(i.text); return t === w ? 0 : t.startsWith(w) ? 1 : t.includes(w) ? 2 : lc(i.detail).split(/[^a-z0-9]+/).some((p) => p.startsWith(w)) && w.length > 2 ? 3 : 9; };
    const list = items.map((i, k) => [rank(i), k, i]).filter((x) => !w || x[0] < 9).sort((a, b) => a[0] - b[0] || (w ? a[2].text.length - b[2].text.length : 0) || a[1] - b[1]).map((x) => x[2]);
    return { from, to: pos, word, items: list.slice(0, 60) };
  };

  /* ================= writing a script from a project ================= */
  const exact = (v) => { for (let p = 4; p < 17; p++) { const s = v.toPrecision(p); if (Math.abs(+s - v) <= 1e-13 * Math.abs(v)) return tidy(s); } return String(v); };
  function tidy(s) { let [m, e] = s.split('e'); if (/\./.test(m)) m = m.replace(/\.?0+$/, ''); if (e == null) return m; e = +e; return e > -5 && e < 7 ? String(+(m + 'e' + e)) : m + 'e' + e; }
  const TYPED = { 'N·mm': 'N*mm', 'N·m': 'N*m', 'lbf·in': 'lbf*in', 'lbf·ft': 'lbf*ft', 'kip·in': 'kip*in', 'mm²': 'mm^2', 'mm³': 'mm^3', 'mm⁴': 'mm^4', 'm²': 'm^2', 'in²': 'in^2', 'ft²': 'ft^2', 'N/mm³': 'N/mm^3', 'N/m³': 'N/m^3', 'lbf/in³': 'lbf/in^3', 'lbf/ft³': 'lbf/ft^3', 'mm/s²': 'mm/s^2', 'm/s²': 'm/s^2', 'in/s²': 'in/s^2', 'ft/s²': 'ft/s^2', 'kg/m³': 'kg/m^3', 'lb/in³': 'lb/in^3', 'lb/ft³': 'lb/ft^3', '°': 'deg', '°C': 'degC', '°F': 'degF' };
  function writeNum(v, q, sys) {
    if (typeof v !== 'number') return String(v);
    if (BARE.has(q) || !TR.Q[q] || q === 'dtemp') return exact(v);
    if (v === 0 && q !== 'temp') return '0';
    const u = TR.unit(q, sys), w = TYPED[u[0]] || u[0], ok = readUnit(w, 0);
    const s = exact(TR.toShown(v, q, sys)), back = TR.fromShown(+s, q, sys);
    if (!ok || ok.end !== w.length || Math.abs((+s + ok.off) * ok.f - v) > 1e-11 * Math.abs(v)) return s; // no exact way to type the unit: a bare number means the project's unit
    return (Math.abs(back - v) <= 1e-12 * Math.abs(v) || v === 0 ? s : exact(TR.toShown(v, q, sys))) + w;
  }
  const AXW = [['+x', [1, 0, 0]], ['-x', [-1, 0, 0]], ['+y', [0, 1, 0]], ['-y', [0, -1, 0]], ['+z', [0, 0, 1]], ['-z', [0, 0, -1]]];
  const writeDir = (d) => { const a = AXW.find((x) => x[1].every((v, i) => v === d[i])); return a ? a[0] : '[' + d.map(exact).join(', ') + ']'; };
  /* names people can type: kept when they already work, else made from the label */
  function namer(doc, vars) {
    const used = new Set([...Object.keys(CONST), ...Object.keys(DIRS), 'at', 'last', 'picked', 'mesh', 'project', 'parts', 'loads', 'results', ...(vars || [])]), m = new Map();
    const give = (o, base) => { let n = /^[A-Za-z_]\w*$/.test(o.name || '') && !used.has(o.name) && !WORDS.has(o.name) && !PREPS.has(o.name) ? o.name : slug(o.name || base) || base; if (/^\d/.test(n)) n = base + '_' + n; if (WORDS.has(n) || PREPS.has(n)) n += '1'; let k = n, i = 2; while (used.has(k)) k = n.replace(/_?\d+$/, '') + '_' + i++; used.add(k); m.set(o.id, k); return k; }, clear = (o, g) => { if (findField(S[g][o.kind].fields, slug(o.name || g))) { const n = o.name; o = { id: o.id, name: slug(n) + '1' }; } return o; };
    for (const p of doc.parts) give(p, 'part'); for (const a of doc.analyses) give(a, 'analysis'); for (const x of doc.materials) give(x, 'material'); for (const x of doc.coords || []) give(x, 'axes'); for (const x of doc.named || []) give(x, 'group'); for (const x of doc.connections || []) give(clear(x, 'connection'), 'connection');
    for (const a of doc.analyses) { for (const l of a.loads) give(clear(l, 'load'), 'load'); for (const r of a.results) give(r, 'result'); }
    return m;
  }
  /* text in quotes that aren't in it; double and curly quotes read {braces} as values, single quotes don't */
  function quote(t) { t = String(t).replace(/\n/g, ' '); if (t.includes('"') && !t.includes("'")) return "'" + t + "'"; return '"' + t.replace(/"/g, '”').replace(/\{/g, '{{').replace(/\}/g, '}}') + '"'; }
  class Writer {
    constructor(doc, o) { this.doc = doc; this.sys = doc.units || 'mm'; this.geom = (o && o.geom) || null; this.nm = namer(doc); }
    n(id) { return this.nm.get(id) || id; }
    scope(sc) {
      if (!sc) return null;
      if (sc.kind === 'all') return 'all';
      if (sc.kind === 'named') return this.n(sc.id);
      const by = new Map(); for (const [p, i] of sc.items || []) { if (!by.has(p)) by.set(p, []); by.get(p).push(i); }
      const out = [];
      for (const [p, ids] of by) {
        const nm = this.n(p);
        if (sc.kind === 'body') { out.push(nm); continue; }
        let left = ids.slice();
        const gp = this.geom && this.geom.parts.find((g) => g.id === p);
        if (gp) for (const s of ['x-', 'x+', 'y-', 'y+', 'z-', 'z+']) { const q = side(gp, s); if (q.kind === sc.kind && q.ids.length && q.ids.every((i) => left.includes(i)) && (sc.kind !== 'edge' || q.ids.length)) { out.push(nm + '.' + s); left = left.filter((i) => !q.ids.includes(i)); if (!left.length) break; } }
        if (left.length) out.push(nm + '.' + { face: 'face', edge: 'edge', vertex: 'vertex' }[sc.kind] + '(' + left.join(', ') + ')');
      }
      return out.length ? out.join(' + ') : null;
    }
    value(f, v, kind, box) {
      const q = quantityOf(f, kind), sys = this.sys;
      if (v == null) return 'none';
      if (f.t === 'num' || f.t === 'int') { if (typeof v === 'number') return writeNum(v, q, sys); if (v.fn != null) return '"' + v.fn + '"'; if (v.tab) return '[' + v.tab.map((r) => '[' + writeNum(r[0], f.tdep ? 'temp' : this.xq || 'time', sys) + ', ' + writeNum(r[1], q, sys) + ']').join(', ') + ']'; }
      if (f.t === 'bool') return v ? 'on' : 'off';
      if (f.t === 'vec') return f.dir ? writeDir(v) : '[' + v.map((x) => writeNum(x, q, sys)).join(', ') + ']';
      if (f.t === 'scope') return this.scope(v);
      if (f.t === 'ref') { if (v === 'global' || v === 'all') return v; return f.of === 'materials' ? this.mat(v) : this.n(v); }
      if (f.t === 'opt') { if (typeof v === 'number') return String(v + 1); if (f.opts === 'fields') return '"' + v + '"'; if (Array.isArray(f.opts)) { const o = f.opts.find((x) => x[0] === v); return o ? optionName(o) : '"' + v + '"'; } return String(v); }
      if (f.t === 'table') { const raw = box && box.sec === 'user' && f.k === 'dims', rows = v.map((r) => '[' + r.map((x, i) => (raw ? exact(x) : writeNum(x, ((f.cols || [])[i] || [0, 'none'])[1], sys))).join(', ') + ']'); return f.one && rows.length === 1 ? rows[0] : f.k === 'dims' && rows.length === 1 ? rows[0] : '[' + rows.join(', ') + ']'; }
      return quote(v);
    }
    mat(id) { const m = this.doc.materials.find((x) => x.id === id), l = S.library.find((x) => x.id === id); return m && l && this.sameMat(m, l) ? id : this.n(id); }
    sameMat(m, l) { return S.material.fields.every((f) => JSON.stringify(m[f.k] == null ? null : m[f.k]) === JSON.stringify(l[f.k] == null ? null : l[f.k])); }
    label(o) { return o.name === this.n(o.id) ? '' : ' named ' + quote(o.name); }
    /* key=value for everything that differs from a new object */
    keys(fields, box, kind, ctx, skip, base) {
      const def = base || S.defaults({ fields }), out = [];
      for (const f of fields) {
        if ((skip && skip.includes(f.k)) || f.k === 'name') continue;
        const v = box[f.k];
        if (v === undefined || JSON.stringify(v) === JSON.stringify(def[f.k] === undefined ? null : def[f.k])) continue;
        if (f.show && !f.show(box, ctx)) continue;
        const s = this.value(f, v, kind, box); if (s != null) out.push(f.k + '=' + s);
      }
      return out.length ? ' ' + out.join(' ') : '';
    }
    place(p) { const z = (a) => a.every((v) => !v); return (z(p.t) ? '' : ' at [' + p.t.map((v) => writeNum(v, 'length', this.sys)).join(', ') + ']') + (z(p.r) ? '' : ' turned [' + p.r.map((v) => writeNum(v, 'angle', this.sys)).join(', ') + ']'); }
    part(p) {
      let s = 'part ' + this.n(p.id) + ' = ', skip = ['mat'];
      if (p.src.type === 'shape') {
        const def = S.shape[p.src.shape], all = Object.assign(S.defaults(def), p.src.p), plain = def.fields.every((f) => f.t === 'num' || f.t === 'int' || f.t === 'vec');
        s += primaryName('shape', p.src.shape);
        if (plain && def.fields.length <= 4) s += def.fields.map((f) => ' ' + this.value(f, all[f.k], p.src.shape)).join('').replace(/ -/g, ' -'); else s += this.keys(def.fields, all, p.src.shape);
      } else s += (p.src.type === 'mesh' ? 'femesh' : 'file') + ' "' + p.src.asset + '"' + (p.kind !== 'solid' ? ' kind="' + p.kind + '"' : '');
      if (p.src.body != null) s += ' body=' + p.src.body;
      const first = this.doc.materials[0], mat = p.mat && !(first && first.id === p.mat && p.mat === 'steel') ? ' material=' + this.mat(p.mat) : '';
      return s + this.place(p.place) + mat + this.keys(S.part.fields, p, 'part', { kind: p.kind }, skip) + this.label(p);
    }
    material(m) {
      const l = S.library.find((x) => x.id === m.id);
      if (l && this.sameMat(m, l)) return m.id === 'steel' ? null : 'material ' + m.id;
      const base = S.defaults(S.material);
      let best = null, b = 1e9; for (const x of S.library) { const n = S.material.fields.filter((f) => f.k !== 'name' && JSON.stringify(m[f.k] == null ? null : m[f.k]) !== JSON.stringify(x[f.k] == null ? null : x[f.k])).length; if (n < b) { b = n; best = x; } }
      const own = this.keys(S.material.fields, m, 'material', null, null, base), from = b < 8 ? this.keys(S.material.fields, m, 'material', null, null, Object.assign({}, base, best)) : null;
      return 'material ' + this.n(m.id) + ' =' + (from != null ? ' ' + best.id + from : own || ' steel') + this.label(m);
    }
    load(l, a) {
      const def = S.load[l.kind], bits = [], skip = ['scope'], sc = def.fields.find((f) => f.k === 'scope'), cmdw = primaryName('load', l.kind);
      this.xq = a && a.type === 'harmonic' ? 'freq' : 'time';
      if (sc) { const s = this.scope(l.scope); if (s && !(l.scope.kind === 'all' && sc.d && sc.d.kind === 'all')) bits.push(s); }
      if (def.fields.some((f) => f.k === 'by')) { skip.push('by'); if (l.by === 'comp' && ['x', 'y', 'z'].every((k) => typeof l[k] === 'number')) { bits.push('[' + ['x', 'y', 'z'].map((k) => this.value(def.fields.find((f) => f.k === k), l[k], l.kind)).join(', ') + ']'); skip.push('x', 'y', 'z'); } else if (l.by === 'comp') { bits.push('x=' + this.value(def.fields.find((f) => f.k === 'x'), l.x, l.kind), 'y=' + this.value(def.fields.find((f) => f.k === 'y'), l.y, l.kind), 'z=' + this.value(def.fields.find((f) => f.k === 'z'), l.z, l.kind)); skip.push('x', 'y', 'z'); } else { bits.push(this.value(def.fields.find((f) => f.k === 'mag'), l.mag, l.kind), writeDir(l.dir)); skip.push('mag', 'dir'); } }
      if (!bits.length && l.dir && def.fields.some((f) => f.k === 'dir' && !f.show)) { const d = writeDir(l.dir); bits.push((d[0] === '[' ? 'dir=' : '') + d); skip.push('dir'); }
      return cmdw + ' ' + this.n(l.id) + ' = ' + (bits.length ? bits.join(' ') : '') + this.keys(def.fields, l, l.kind, a, skip).slice(bits.length ? 0 : 1) + (l.label || '') + this.label(l) + (l.off ? '\ndisable ' + this.n(l.id) : '');
    }
    result(r, a) {
      const def = S.result[r.kind], sc = def.fields.find((f) => f.k === 'scope'), s = sc && r.scope && r.scope.kind !== 'all' ? this.scope(r.scope) : null, nm = r.kind === 'reaction' ? 'reaction' : r.kind;
      return 'result ' + this.n(r.id) + ' = ' + nm + (s ? ' on ' + s : '') + this.keys(def.fields, r, r.kind, a, ['scope']) + this.label(r) + (r.off ? '\ndisable ' + this.n(r.id) : '');
    }
    connection(c) { const def = S.connection[c.kind], w = c.kind === 'pointMass' ? 'pointmass' : primaryName('connection', c.kind); return w + ' ' + this.n(c.id) + ' = ' + (c.ground ? '' : c.a ? this.scope(c.a) || '' : '') + (c.b ? ' to ' + this.scope(c.b) : '') + this.keys(def.fields, c, c.kind, null, ['a', 'b']) + this.label(c) + (c.off ? '\ndisable ' + this.n(c.id) : ''); }
    local(l) { const def = S.meshLocal[l.kind], w = { size: 'mesh size', method: 'mesh method', refine: 'mesh refine' }[l.kind]; if (!w || !l.scope) return '# a mesh control that a script can’t make yet: ' + l.name; const opts = this.keys(def.fields, l, l.kind, null, ['scope'], {}); return w + opts + ' on ' + this.scope(l.scope) + (l.name !== S.meshLocal[l.kind].label ? ' named ' + quote(l.name) : ''); }
    analysis(a) { return 'analysis ' + this.n(a.id) + ' = ' + a.type + (a.from ? ' from ' + this.n(a.from) : '') + this.keys(S.analysis[a.type].fields, a.set, a.type, a.set) + this.label(a) + (a.off ? '\ndisable ' + this.n(a.id) : ''); }
    all() {
      const d = this.doc, out = [], sec = (l) => { const x = l.filter(Boolean); if (x.length) out.push('', ...x); };
      out.push('new project ' + quote(d.name), 'units ' + this.sys);
      sec(d.materials.map((m) => this.material(m)));
      sec(d.parts.map((p) => this.part(p)));
      sec((d.coords || []).map((c) => 'axes ' + this.n(c.id) + ' = ' + (c.type === 'cyl' ? 'cylindrical' : 'cartesian') + this.keys(S.coord.fields, c, 'coord', null, ['type']) + this.label(c)));
      sec((d.named || []).filter((n) => n.scope && this.scope(n.scope)).map((n) => 'group ' + this.n(n.id) + ' = ' + this.scope(n.scope) + this.label(n)));
      sec((d.connections || []).filter((c) => c.a || c.b || c.ground).map((c) => this.connection(c)));
      const mk1 = this.keys(S.mesh.fields, d.mesh, 'mesh'); sec([mk1 ? 'mesh' + mk1 : '', ...(d.mesh.locals || []).map((l) => this.local(l) + (l.off ? '\ndisable last' : ''))]);
      for (const a of d.analyses) { sec([this.analysis(a), ...a.loads.map((l) => this.load(l, a)), ...a.results.map((r) => this.result(r, a))]); }
      return out.join('\n').replace(/\n{3,}/g, '\n\n') + '\n';
    }
  }
  /* A script that rebuilds the project. With o.geom sides are written as bar.x+ instead of bar.face(1). o.solve adds "solve" lines */
  script.fromDoc = (doc, o) => { const s = new Writer(doc, o).all(); return o && o.solve ? s + '\nsolve all\n' : s; };

  /* What changed between two versions of the project, as the lines that would have done it. Used to show the commands behind clicks. */
  script.diff = function (a, b, o) {
    const W = new Writer(b, o), WA = new Writer(a, {}), out = [], J = JSON.stringify;
    if (J(a) === J(b)) return out;
    if (a.units !== b.units) { out.push('units ' + b.units); }
    if (a.name !== b.name) out.push('project ' + quote(b.name));
    const change = (nm, fields, p, q, kind, ctx) => { for (const f of fields) { if (f.k === 'name' || f.k === 'by') continue; if (J(p[f.k] === undefined ? null : p[f.k]) !== J(q[f.k] === undefined ? null : q[f.k])) { const v = W.value(f, q[f.k], kind, q); if (v != null) out.push(nm + '.' + f.k + ' = ' + (f.t === 'opt' && /^[A-Za-z]/.test(v) ? v : v)); } } void ctx; };
    const each = (la, lb, make, edit, group) => {
      for (const x of la) if (!lb.some((y) => y.id === x.id)) out.push('delete ' + WA.n(x.id));
      for (const y of lb) { const x = la.find((z) => z.id === y.id); if (!x) { const s = make(y); if (s) out.push(s); } else if (J(x) !== J(y)) { if (x.name !== y.name) out.push('rename ' + WA.n(x.id) + ' as ' + (/^[A-Za-z_]\w*$/.test(y.name) ? y.name : quote(y.name))); if (!!x.off !== !!y.off) out.push((y.off ? 'disable ' : 'enable ') + W.n(y.id)); edit(W.n(y.id), x, y); } }
      void group;
    };
    each(a.materials, b.materials, (m) => W.material(m), (n, x, y) => change(W.mat(y.id), S.material.fields, x, y, 'material'));
    each(a.parts, b.parts, (p) => W.part(p), (n, x, y) => {
      if (x.src.type === 'shape' && y.src.type === 'shape' && x.src.shape === y.src.shape) change(n, S.shape[y.src.shape].fields, x.src.p, y.src.p, y.src.shape); else if (J(x.src) !== J(y.src)) out.push(W.part(y));
      if (J(x.place.t) !== J(y.place.t)) out.push(n + '.at = [' + y.place.t.map((v) => writeNum(v, 'length', W.sys)).join(', ') + ']');
      if (J(x.place.r) !== J(y.place.r)) out.push(n + '.turned = [' + y.place.r.map((v) => writeNum(v, 'angle', W.sys)).join(', ') + ']');
      if (x.mat !== y.mat) out.push('material ' + W.mat(y.mat) + ' on ' + n);
      if (!!x.suppressed !== !!y.suppressed) out.push((y.suppressed ? 'disable ' : 'enable ') + n);
      change(n, S.part.fields.filter((f) => !['mat', 'suppressed'].includes(f.k)), x, y, 'part');
    });
    each(a.coords || [], b.coords || [], (c) => 'axes ' + W.n(c.id) + ' = ' + (c.type === 'cyl' ? 'cylindrical' : 'cartesian') + W.keys(S.coord.fields, c, 'coord', null, ['type']) + W.label(c), (n, x, y) => change(n, S.coord.fields, x, y, 'coord'));
    each(a.named || [], b.named || [], (c) => (c.scope ? 'group ' + W.n(c.id) + ' = ' + W.scope(c.scope) + W.label(c) : null), (n, x, y) => { if (J(x.scope) !== J(y.scope) && y.scope) out.push(n + '.scope = ' + W.scope(y.scope)); });
    each(a.connections || [], b.connections || [], (c) => (c.a || c.b || c.ground ? W.connection(c) : null), (n, x, y) => { if (!(x.a || x.b || x.ground) && (y.a || y.b || y.ground)) out.push(W.connection(y)); else change(n, S.connection[y.kind].fields, x, y, y.kind); });
    const mk1 = []; for (const f of S.mesh.fields) if (J(a.mesh[f.k]) !== J(b.mesh[f.k])) mk1.push(f.k + '=' + W.value(f, b.mesh[f.k], 'mesh')); if (mk1.length) out.push('mesh ' + mk1.join(' '));
    for (const y of b.mesh.locals) { const x = a.mesh.locals.find((z) => z.id === y.id); if ((!x || J(x) !== J(y)) && y.scope) out.push(W.local(y)); }
    for (const x of a.mesh.locals) if (!b.mesh.locals.some((y) => y.id === x.id)) out.push('# deleted mesh control “' + x.name + '”');
    each(a.analyses, b.analyses, (n) => [W.analysis(n), ...n.loads.filter(complete).map((l) => W.load(l, n)), ...n.results.map((r) => W.result(r, n))].join('\n'), (n, x, y) => {
      change(n, S.analysis[y.type].fields, x.set, y.set, y.type);
      if (x.from !== y.from) out.push(n + '.from = ' + (y.from ? W.n(y.from) : 'none'));
      const start = out.length;
      each(x.loads, y.loads, (l) => (complete(l) ? W.load(l, y) : null), (m, p, q) => { if (!complete(p) && complete(q)) out.push(W.load(q, y)); else if (complete(q)) change(m, S.load[q.kind].fields, p, q, q.kind); });
      each(x.results, y.results, (r) => W.result(r, y), (m, p, q) => change(m, S.result[q.kind].fields, p, q, q.kind));
      if (out.length > start && b.analyses.length > 1) out.splice(start, 0, 'use ' + n);
    });
    return out;
  };
  const complete = (l) => { const f = S.load[l.kind].fields.find((x) => x.t === 'scope'); return !f || !!l.scope; };

  /* ================= hosts: where a script runs ================= */
  const strip = (o) => { const r = Object.assign({}, o); delete r.name; delete r.color; return r; };
  const live = (l) => (l || []).filter((x) => !x.off).map(strip);
  const meshSig = (d) => JSON.stringify([d.parts.filter((p) => !p.suppressed).map((p) => [p.id, p.kind, p.src, p.place, p.flat, p.kind === 'line' ? [p.sec, p.dims] : 0]), Object.assign({}, d.mesh, { locals: live(d.mesh.locals) }), d.mesh.locals.length ? live(d.named) : 0]);
  const anSig = (d, id, k) => { const a = d.analyses.find((x) => x.id === id); return a ? meshSig(d) + JSON.stringify([d.parts.filter((p) => !p.suppressed).map(strip), d.materials.map(strip), live(d.connections), live(d.coords), live(d.named), a.type, a.set, live(a.loads)]) + (a.from && (k || 0) < 6 ? anSig(d, a.from, (k || 0) + 1) : '') : ''; };
  /* Straight on the solver modules, for Node and for a worker. o = {doc, assets, say, scripts:{name:text}, files:{} collects what is saved} */
  script.host = function (o) {
    o = o || {};
    const K = { doc: o.doc || S.newDoc('Untitled'), geom: null, gs: '', mesh: null, ms: '', results: {}, sig: {}, failed: {} };
    const assets = o.assets || {}, files = o.files || {};
    const ctx = (onP, sig) => ({ results: K.results, assets, progress: (p) => onP && onP(p), async tick() { await new Promise((r) => setImmediateish(r)); if (sig && sig.aborted) throw Object.assign(Error('Stopped.'), { cancelled: true, plain: true }); } });
    const held = (id) => { const r = K.results[id]; if (!r) TR.fail('Solve this analysis first.'); return r; };
    const post = (name, id, ...a) => { if (!TR.post || !TR.post[name]) TR.fail('Reading results isn’t available in this copy of Cribwork.'); const r = held(id); return TR.post[name](K.doc, r._geom, r._mesh, r, ...a); };
    const h = {
      get doc() { return K.doc; }, assets, files, state: K,
      edit(label, fn) { return fn(K.doc); },
      reset(doc) { K.doc = doc; K.geom = K.mesh = null; K.gs = K.ms = ''; K.results = {}; K.sig = {}; K.failed = {}; },
      async build() { const s = JSON.stringify([K.doc.units, K.doc.parts.filter((p) => !p.suppressed).map((p) => [p.id, p.name, p.kind, p.src, p.place])]); if (K.geom && K.gs === s) return K.geom; if (!TR.geom || !TR.geom.build) TR.fail('Building geometry isn’t available in this copy of Cribwork.'); K.geom = await TR.geom.build(K.doc, assets); K.gs = s; return K.geom; },
      async mesh(onP, sig) { const s = meshSig(K.doc); if (K.mesh && K.ms === s) return K.mesh; if (!K.doc.parts.some((p) => !p.suppressed)) TR.fail('There is nothing to mesh yet.', 'Add a part first.'); const g = await h.build(); if (!TR.mesh || !TR.mesh.build) TR.fail('Meshing isn’t available in this copy of Cribwork.'); const c = ctx(onP, sig); K.mesh = await TR.mesh.build(K.doc, g, (p, t) => c.progress(typeof p === 'object' && p ? p : { pct: p, text: t }), c); K.ms = s; return K.mesh; },
      async solve(id, onP, sig) {
        const a = K.doc.analyses.find((x) => x.id === id), g = await h.build(), m = await h.mesh(onP, sig);
        if (a.from && h.status(a.from) !== 'solved') await h.solve(a.from, onP, sig);
        for (const k in K.results) if (h.status(k) === 'stale') delete K.results[k];
        delete K.failed[id];
        try { const r = await TR.solve(K.doc, g, m, id, ctx(onP, sig)); r._geom = g; r._mesh = m; K.results[id] = r; K.sig[id] = anSig(K.doc, id); if (r.ok === false) K.failed[id] = K.sig[id]; return r; } catch (e) { K.failed[id] = anSig(K.doc, id); throw e; }
      },
      status(id) { const s = anSig(K.doc, id); if (K.failed[id] === s && !K.results[id]) return 'failed'; return K.results[id] ? (K.sig[id] === s ? 'solved' : 'stale') : 'none'; },
      result: (id) => held(id),
      async field(id, name, q) { return post('field', id, name, q); },
      async probe(id, name, p, q) { return post('probe', id, null, Object.assign({}, q, { p, field: name })).v; },
      async path(id, name, a, b, n, q) { const r = post('path', id, null, Object.assign({}, q, { a, b, n, field: name })); return Array.from(r.s, (s, i) => [s, r.v[i]]).filter((x) => !Number.isNaN(x[1])); },
      async history(id, name, q) { const r = post('history', id, null, Object.assign({}, q, { field: name })); return { x: r.xq === 'none' ? 'none' : r.xq, pts: Array.from(r.x, (x, i) => [x, r.y[i]]) }; },
      async reaction(id, load, set) { try { return post('reaction', id, null, { load, set }); } catch (e) { if (e.plain) return null; throw e; } },
      async export(ext, id, res, q) { return exportNow(K, h, ext, id, res, q); },
      async save(name, data) { files[name] = data; if (o.save) await o.save(name, data); },
      async load(name) { return o.scripts && name in o.scripts ? o.scripts[name] : null; },
      async scripts() { return Object.keys(o.scripts || {}); },
      say: o.say || (() => {})
    };
    return h;
  };
  const setImmediateish = (r) => (typeof setImmediate === 'function' ? setImmediate(r) : setTimeout(r, 0));
  async function exportNow(K, h, ext, id, res, q) {
    const P = TR.post || {}, IO = TR.io || {}, r = id ? K.results[id] : null, m = r ? r._mesh : q.what === 'geometry' ? null : await h.mesh(), g = r ? r._geom : await h.build();
    const need = (f) => f || TR.fail('Files of type .' + ext + ' can’t be written here.', 'Try .vtk or .csv.');
    if (ext === 'csv') return need(P.exportCSV)(K.doc, g, m, r, res, {});
    if (ext === 'vtk' || ext === 'vtu') return need(P.exportVTK)(K.doc, g, m, r, res, { format: ext });
    if (ext === 'stl') return need(IO.writeSTL || IO.exportSTL)(K.doc, g, m, r, res, {});
    return need({ inp: IO.writeInp || IO.exportInp, k: TR.deckK && TR.deckK.write, cdb: TR.deckApdl && TR.deckApdl.write }[ext])(K.doc, g, m, r, res, {});
  }

  /* On the page: edits go to a working copy and reach the project in one undo step before anything is built, meshed or solved, and at the end. */
  script.appHost = function (app) {
    let work = null, label = '';
    const h = {
      app, get doc() { return work || app.doc; }, get assets() { return app.assets; },
      edit(l, fn) { if (!work) { work = app.clone ? app.clone(app.doc) : JSON.parse(JSON.stringify(app.doc)); label = l; } else label = 'Run commands'; fn(work); },
      reset(doc) { work = null; app.load(doc); },
      flush() { if (!work) return; const w = work, l = label; work = null; app.edit(l, (d) => { for (const k in d) if (!(k in w)) delete d[k]; Object.assign(d, w); }); },
      async build() { h.flush(); return app.build(); },
      async mesh() { h.flush(); return app.makeMesh(); },
      async solve(id, onP, sig) { h.flush(); const off = app.on('job', (j) => { if (j && onP) onP({ pct: j.pct, text: j.text, series: j.series }); }), stop = () => app.cancel(); if (sig) sig.addEventListener('abort', stop); try { return await app.run(id); } finally { off(); if (sig) sig.removeEventListener('abort', stop); } },
      status(id) { if (work) { const was = JSON.stringify(app.doc.analyses.map((a) => a.id)); void was; h.flush(); } return app.status(id); },
      result: (id) => app.results[id],
      field: (id, name, q) => app.rpc('field', { id, name, set: q.set, scope: q.scope, avg: q.avg, res: Object.assign({}, q.res, { set: q.set, scope: q.scope || { kind: 'all' } }) }),
      async probe(id, name, p, q) { return (await app.rpc('post', { fn: 'probe', id, args: [null, Object.assign({}, q, { p, field: name })] })).v; },
      async path(id, name, a, b, n, q) { const r = await app.rpc('post', { fn: 'path', id, args: [null, Object.assign({}, q, { a, b, n, field: name })] }); return Array.from(r.s, (s, i) => [s, r.v[i]]).filter((x) => !Number.isNaN(x[1])); },
      async history(id, name, q) { const r = await app.rpc('post', { fn: 'history', id, args: [null, Object.assign({}, q, { field: name })] }); return { x: r.xq, pts: Array.from(r.x, (x, i) => [x, r.y[i]]) }; },
      async reaction(id, load, set) { try { return await app.rpc('post', { fn: 'reaction', id, args: [null, { load, set }] }); } catch (e) { if (e.plain) return null; throw e; } },
      async contacts() { h.flush(); return app.rpc('contacts', {}); },
      async export(ext, id, res, q) { h.flush(); return app.rpc('export', { what: ext === 'vtu' ? 'vtk' : ext === 'cdb' ? 'apdl' : ext, id, res, opts: { format: ext, what: q.what } }); },
      save: (name, data) => app.save(name, data),
      async load(name) { const l = app.scripts ? await app.scripts() : {}; return name in l ? l[name] : null; },
      async scripts() { return Object.keys(app.scripts ? await app.scripts() : {}); },
      say: (t, l) => app.say(t, l === 'bad' || l === 'warn' ? 'bad' : 'info'),
      show: app.showResult || null
    };
    return h;
  };
  function asHost(h) {
    if (!h) return script.host();
    if (h.rpc && h.edit && !h.field) return script.appHost(h);
    if (!h.status) h.status = () => 'solved';
    return h;
  }

  /* ================= running ================= */
  script.run = async function (src, host, o) { const it = (o && o.session) || new Interp(host, o); return it.run(String(src), o); };
  /* keeps variables and functions between lines, for a console */
  script.session = (host, o) => new Interp(host, o);
  script.format = (v, sys, digits) => text(v, sys || 'mm', digits);
  script.kinds = kindNames;
  script.nameOfKind = primaryName;
})();
