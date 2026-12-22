/* Reading APDL-style input decks: .inp .mac .txt .dat .cdb files made for the older command-driven solver.

   TR.deckApdl.sniff(text)            -> true when the text looks like such a deck (and not Abaqus or a keyword file)
   TR.deckApdl.read(text, {name, units, include(name)})
        -> { doc, assets, script, issues:[{line, text, why, level:'skipped'|'changed'|'note'}], requests, summary, warnings:[text] }
        Nothing is dropped silently: every line that has no place here is listed in issues with the reason.
        text may be the bytes of the file. A deck that carries a finished mesh (NBLOCK and EBLOCK, as front ends export it) is read by the
        second half of this file, which keeps contacts, remote points, joints, bolts and load steps; anything that builds shapes goes the first way.
   TR.deckApdl.session({units})       -> { line(text) -> {out:[text], issues}, build() }   one line at a time, for a console
   TR.deckApdl.write(doc, geom, mesh, result, res, opts) -> text of a deck with the mesh, materials, loads and settings of a project

   Meshes in a deck become geometry through TR.femAsset (js/fem-asset.js).

   Written from the publicly known command syntax. */
(function () {
  'use strict';
  const TR = globalThis.TR, S = TR.schema, v3 = TR.v3;
  const D = (TR.deckApdl = {});

  /* =====================================================================================
     What the deck's element types, commands and labels mean here
     ===================================================================================== */
  /* number: [class, heat?, note] ; class: solid plane shell beam beam2d link link2d pipe mass spring surf contact joint none */
  const ET = {
    45: ['solid'], 185: ['solid'], 73: ['solid'], 64: ['solid', 0, 'its directional stiffness comes from TB,ANEL, which is not read'], 65: ['solid', 0, 'cracking and crushing are not modelled'], 5: ['solid'], 62: ['solid'], 95: ['solid'], 186: ['solid'], 92: ['solid'], 187: ['solid'], 285: ['solid'], 98: ['solid'], 148: ['solid'], 147: ['solid'], 190: ['solid', 0, 'a solid-shell; ordinary solid elements are used'], 164: ['solid'], 226: ['solid'], 227: ['solid'],
    70: ['solid', 1], 90: ['solid', 1], 87: ['solid', 1], 278: ['solid', 1], 279: ['solid', 1], 291: ['solid', 1],
    42: ['plane'], 182: ['plane'], 82: ['plane'], 183: ['plane'], 2: ['plane'], 13: ['plane'], 162: ['plane'], 223: ['plane'], 55: ['plane', 1], 77: ['plane', 1], 35: ['plane', 1], 292: ['plane', 1], 293: ['plane', 1],
    63: ['shell'], 181: ['shell'], 43: ['shell'], 143: ['shell'], 41: ['shell', 0, 'a membrane only; bending stiffness is included here'], 93: ['shell'], 281: ['shell'], 28: ['shell'], 163: ['shell'], 57: ['shell', 1], 131: ['shell', 1], 132: ['shell', 1],
    188: ['beam'], 189: ['beam'], 4: ['beam'], 44: ['beam'], 3: ['beam2d'], 23: ['beam2d'], 54: ['beam2d'], 24: ['beam'], 161: ['beam'], 16: ['pipe'], 20: ['pipe'], 288: ['pipe'], 289: ['pipe'],
    1: ['link2d'], 8: ['link'], 180: ['link'], 160: ['link'], 10: ['link', 0, 'tension-only or compression-only behaviour is not kept'], 167: ['link', 0, 'tension-only behaviour is not kept'], 32: ['link2d', 1], 33: ['link', 1],
    21: ['mass'], 71: ['mass', 1], 14: ['spring'], 39: ['spring', 0, 'the force-deflection curve is replaced by its first slope'], 40: ['spring', 0, 'only the first spring rate is used'],
    151: ['surf', 1], 152: ['surf', 1], 153: ['surf'], 154: ['surf'], 156: ['surf'], 169: ['contact'], 170: ['contact'], 171: ['contact'], 172: ['contact'], 173: ['contact'], 174: ['contact'], 175: ['contact'], 176: ['contact'], 177: ['contact'], 178: ['contact'], 179: ['contact', 0, 'bolt pretension sections are not read'], 184: ['joint'], 200: ['none']
  };
  const KINDTEXT = { surf: 'surface-effect elements only carry loads, which go to the face under them', contact: 'contact elements are not read; add the contact in Cribwork', joint: 'rigid links and joints between nodes are not read; add a joint in Cribwork' };
  /* heads that only affect pictures, listings, files or speed */
  const QUIET = ('/PREP7 /SOLU /POST1 /POST26 /AUX2 /AUX12 /AUX15 /CONFIG /BATCH /VIEW /VUP /ANGLE /ANG1 /AUTO /DIST /FOCUS /REPLOT EPLOT NPLOT APLOT VPLOT LPLOT KPLOT GPLOT /PNUM /NUMBER /SHOW /GRAPHICS /GROPT /GFORMAT /ERASE /ESHAPE /EFACET /EDGE /TYPE /CPLANE /DSCALE /DEVICE /PLOPTS /TRIAD /WINDOW /PBC /PSF /PSYMB /CONTOUR /CVAL /COLOR /RGB /UI /MENU /NERR /UIS /STATUS /NOPR /GOPR /OUTPUT /HEADER /FORMAT /PAGE /WAIT /DELETE /COPY /RENAME /FILNAME /CWD /SYS /PMETH /SHADE /LIGHT /TRLCY /ZOOM /USER /XRANGE /YRANGE /AXLAB /GRID /GTHK /GRTYP /GCMD /GMARKER /GMFACE /LSPEC /ANNOT /TLABEL /NOERASE /IMAGE /ANFILE /EXPAND /VERIFY /VSCALE /CLABEL /CTYPE /LARC /LINE /POLYGON /DV3D /RATIO /SEG /VCONE /CFORMAT /UDOC /COLOUR /PRED /STAT /DFLAB /LGWRITE ' +
    'SAVE FINISH WSORT WAVES WFRONT NLIST ELIST KLIST LLIST ALIST VLIST DLIST FLIST SFLIST SFELIST BFLIST MPLIST TBLIST RLIST SLIST ETLIST DKLIST CMLIST CSLIST CPLIST CELIST PARSAV STAT *STATUS *LIST ERNORM CHECK KSUM LSUM ASUM VSUM MONITOR OUTPR OUTRES ERESX RESCONTROL CDWRITE MXPAND EXPASS SMRTSIZE MOPT MSHCOPY MSHMID ESHAPE NUMSTR NUMOFF NUMCMP MCHECK CMGRP SHPP CDOPT PCGOPT BCSOPTION DSPOPTION PIVCHECK LGWRITE UNDO KEYW NUMVAR STORE TIMP *MSG *VWRITE *CFOPEN *CFCLOS *VMASK *VLEN *VCOL ETCONTROL PLVAROPT XVAR VARNAM VARDEL SUMTYPE AVPRIN AVRES LAYER SHELL RSYS RESET FORCE FILE INRES SUBSET NSORT ESORT NUSORT EUSORT PLTIME LINES PRTIME PRITER NPRINT SOLCONTROL OPNCONTROL NCNV PRED CUTCONTROL SSTIF ADAPT ARCTRM WPLANE WPSTYL PSCONTROL DMPOPTION THOPT QUOT TINTP MSAVE').split(/\s+/);
  /* first four letters are enough for most commands */
  const quiet = new Set(QUIET.map((w) => w.slice(0, 4)));
  /* commands that are understood but have no counterpart, with the reason */
  const NODES = 'coupled degrees of freedom between nodes have no counterpart yet', NOSPEC = 'response spectrum input is not read; add a response spectrum analysis in Cribwork';
  const NOWAY = {
    CP: NODES, CPIN: NODES, CPLG: NODES, CPNG: NODES, CE: 'constraint equations between nodes have no counterpart yet', CEIN: 'constraint equations have no counterpart; use bonded contact between the two parts', CERI: 'rigid regions are not read; use a remote force or a rigid joint on the face', RBE3: 'load-spreading elements are not read; use a remote force on the face',
    IC: 'starting conditions on nodes are not read; set the starting velocity or temperature in the analysis', SE: 'superelements are not supported', CBDO: 'submodelling is not supported', EKIL: 'element birth and death is not supported', EALI: 'element birth and death is not supported', TBFT: 'curve fitting of materials is not supported', FC: 'failure criteria for layered materials are not supported', PSDU: 'random vibration input is not read; add a random vibration analysis in Cribwork', PSDV: 'random vibration input is not read', PSDF: 'random vibration input is not read', SV: NOSPEC, SVTY: NOSPEC, FREQ: NOSPEC, SED: NOSPEC,
    NROT: 'turned node axes are not read, so a condition in those axes is not kept', KSCA: 'scaling is not supported', NSCA: 'scaling is not supported', ARSC: 'scaling is not supported', VLSC: 'scaling is not supported', ENOR: 'normals of shells are taken as they come', RESU: 'saved databases can’t be opened; use the text deck that made it', CDRE: 'the other file is not part of this deck', '/INP': 'the other file is not part of this deck', '*TRE': 'the data file is not part of this deck', '*VRE': 'the data file is not part of this deck', IGES: 'the CAD file is not part of this deck; open it in Cribwork', '~PAR': 'the CAD file is not part of this deck; open it in Cribwork',
    AFLI: 'fluid meshing is not supported', CEDE: 'there are no constraint equations to delete', CPDE: 'there are no coupled sets to delete', VROT: 'turning an area into a solid is not read; build it with a revolved profile', VDRA: 'dragging an area along a path is not read; build it as an extruded profile', AROT: 'turning a line into an area is not read', ADRA: 'dragging a line is not read', ASKI: 'skinned areas are not supported', AFIL: 'fillets between areas are not supported', LFIL: 'fillets between lines are not read; build the outline as a profile', BSPL: 'splines are not read', SPLI: 'splines are not read', LTAN: 'tangent lines are not read', LANG: 'lines at an angle are not read', LCDE: 'combining load cases is not read', LCOP: 'combining load cases is not read', LCAS: 'combining load cases is not read', LCWR: 'combining load cases is not read', LCZE: 'combining load cases is not read'
  };
  const SFACE = { hex: [0, 2, 3, 4, 5, 1], tet: [0, 1, 2, 3], wedge: [0, 2, 3, null, 4, 1], pyr: [0, 1, 2, 3, 4], quad: [0, 1, 2, 3], tri: [0, 1, null, 2] }; // load key 1.. -> our side number

  class Skip extends Error {} // a line that can't be used, with the reason

  /* =====================================================================================
     Reading and running the deck
     ===================================================================================== */
  const cut = (s) => { const out = []; let d = 0, q = false, b = ''; for (const c of s) { if (c === "'") q = !q; if (!q) { if (c === '(') d++; if (c === ')') d--; if (c === ',' && d <= 0) { out.push(b.trim()); b = ''; continue; } } b += c; } out.push(b.trim()); return out; };
  const uncomment = (s) => { let q = false; for (let i = 0; i < s.length; i++) { if (s[i] === "'") q = !q; if (s[i] === '!' && !q) return s.slice(0, i); } return s; };
  const splitDollar = (s) => { if (!s.includes('$')) return [s]; const o = []; let q = false, b = ''; for (const c of s) { if (c === "'") q = !q; if (c === '$' && !q) { o.push(b); b = ''; } else b += c; } o.push(b); return o; };
  /* column widths of a format like (3i9,6e21.13e3) */
  const readFormat = (f) => { const w = []; for (const m of f.toLowerCase().matchAll(/(\d*)([iefgd])(\d+)(\.\d+)?(e\d+)?/g)) for (let i = 0; i < (m[1] ? +m[1] : 1); i++) w.push(+m[3]); return w; };
  class Arr { // *DIM: arrays count from 1; tables keep their row and column headings at index 0
    constructor(type, dims) { this.dim = dims; this.type = type; this.v = new Map(); }
    key(ix) { const t = this.type === 'TABLE'; return [0, 1, 2].map((i) => Math.round(ix[i] == null ? 1 : ix[i] === 0 && !t ? 1 : ix[i])).join(); }
    get(ix) { const v = this.v.get(this.key(ix)); return v === undefined ? (this.type === 'CHAR' || this.type === 'STRING' ? '' : 0) : v; }
    set(ix, v) { this.v.set(this.key(ix), v); }
    column(c) { const o = []; for (let i = 1; i <= this.dim[0]; i++) o.push([+this.get([i, 0]) || 0, +this.get([i, c || 1]) || 0]); return o; }
  }

  class Deck {
    constructor(o) {
      o = o || {};
      Object.assign(this, { name: o.name || 'deck', opt: o, par: new Map(), macros: new Map(), issues: [], requests: [], deg: false, title: '', n: 0, text: '', depth: 0 });
      this.reset();
    }
    reset() {
      Object.assign(this, {
        et: new Map(), mp: new Map(), tb: new Map(), real: new Map(), sec: new Map(), mptemp: [], tbNow: null, secNow: null,
        cur: { type: 1, mat: 1, real: 1, sec: 1, esys: 0 }, node: new Map(), elem: new Map(), kp: new Map(), line: new Map(), area: new Map(), vol: new Map(), shapes: [], cs: new Map(), csys: 0, wp: { o: [0, 0, 0], R: [1, 0, 0, 0, 1, 0, 0, 0, 1] },
        sel: { node: null, elem: null, kp: null, line: null, area: null, vol: null }, comp: new Map(), esize: 0, ediv: 0, meshShape: null, sizes: [], glued: false, vnode: new Map(),
        d: new Map(), f: new Map(), sf: new Map(), sfb: new Map(), bf: new Map(), bfe: new Map(), geo: { d: [], sf: [], f: [] }, accel: [0, 0, 0], omega: [0, 0, 0], tunif: null, tref: null, toffst: null, grad: null,
        an: { type: 'static', id: 0 }, anN: 0, set: {}, runs: [], thermalFrom: null, unitsWord: '', times: []
      });
    }
    say(level, why, line) { const i = { line: line || this.n, text: String(this.text || '').trim(), why, level }; if (!this.issues.some((x) => x.line === i.line && x.why === i.why)) this.issues.push(i); }

    /* ---- expressions ---- */
    num(s, d) { if (s == null || s === '') return d === undefined ? 0 : d; const v = this.value(s); if (typeof v === 'number') return v; const x = parseFloat(v); if (Number.isNaN(x)) throw new Skip('“' + s + '” is not a number.'); return x; }
    int(s, d) { return Math.round(this.num(s, d)); }
    str(s) { s = (s || '').trim(); const m = /^'(.*)'$/.exec(s); return this.fill(m ? m[1] : s); }
    /* a label: a parameter that holds text stands for that text */
    word(s) { const w = this.str(s).toUpperCase(), p = /^[A-Z_]\w*$/.test(w) && !/'/.test(s || '') ? this.par.get(w) : null; return typeof p === 'string' ? p.toUpperCase() : w; }
    fill(s) { return s.replace(/%([^%]+)%/g, (_, e) => { const v = this.value(e); return typeof v === 'number' ? String(+v.toPrecision(12)) : String(v); }); }
    value(src) {
      const s = String(src), me = this; let i = 0;
      const ws = () => { while (s[i] === ' ' || s[i] === '\t') i++; };
      const bad = () => { throw new Skip('The expression “' + s + '” could not be read.'); };
      const n = (v) => (typeof v === 'number' ? v : +v);
      const sum = () => { ws(); let l = mul(); for (;;) { ws(); if (s[i] === '+') { i++; l = n(l) + n(mul()); } else if (s[i] === '-') { i++; l = n(l) - n(mul()); } else return l; } };
      const mul = () => { let l = una(); for (;;) { ws(); if (s[i] === '*' && s[i + 1] !== '*') { i++; l = n(l) * n(una()); } else if (s[i] === '/') { i++; l = n(l) / n(una()); } else return l; } };
      const una = () => { ws(); if (s[i] === '-') { i++; return -n(una()); } if (s[i] === '+') { i++; return una(); } return pow(); };
      const pow = () => { const l = prim(); ws(); if (s[i] === '*' && s[i + 1] === '*') { i += 2; return Math.pow(n(l), n(una())); } return l; };
      const prim = () => {
        ws();
        if (s[i] === '(') { i++; const v = sum(); ws(); if (s[i] !== ')') bad(); i++; return v; }
        if (s[i] === "'") { const e = s.indexOf("'", i + 1); if (e < 0) bad(); const t = s.slice(i + 1, e); i = e + 1; return me.fill(t); }
        let m = /^(\d+(\.\d*)?|\.\d+)([eEdD][+-]?\d+)?/.exec(s.slice(i));
        if (m) { i += m[0].length; return parseFloat(m[0].replace(/[dD]/, 'e')); }
        m = /^%([^%]+)%/.exec(s.slice(i)); if (m) { i += m[0].length; return me.value(m[1]); }
        m = /^[A-Za-z_]\w*/.exec(s.slice(i));
        if (!m) bad();
        const name = m[0].toUpperCase(); i += m[0].length; ws();
        if (s[i] === '(') { i++; const a = []; ws(); while (s[i] !== ')') { if (i >= s.length) bad(); a.push(sum()); ws(); if (s[i] === ',') { i++; ws(); if (s[i] === ')') a.push(0); } } i++; return me.fn(name, a, s); }
        if (me.par.has(name)) return me.par.get(name);
        if (me.loose && s.trim() === m[0]) return m[0]; // a bare word on its own is text
        throw new Skip('“' + m[0] + '” has no value.');
      };
      const v = sum(); ws(); if (i < s.length) bad();
      return v;
    }
    fn(name, a, s) {
      const p = this.par.get(name), A = (x) => (this.deg ? (x * Math.PI) / 180 : x), B = (x) => (this.deg ? (x * 180) / Math.PI : x);
      if (p instanceof Arr) return p.type === 'TABLE' ? TR.tab(p.column(1), a[0]) : p.get(a);
      const pos = (map, id, w) => { const q = map.get(Math.round(id)); if (!q) throw new Skip(w + ' ' + id + ' does not exist.'); return this.toLocal(q); };
      switch (name) {
        case 'SIN': return Math.sin(A(a[0])); case 'COS': return Math.cos(A(a[0])); case 'TAN': return Math.tan(A(a[0])); case 'ASIN': return B(Math.asin(a[0])); case 'ACOS': return B(Math.acos(a[0])); case 'ATAN': return B(Math.atan(a[0])); case 'ATAN2': return B(Math.atan2(a[0], a[1]));
        case 'SINH': return Math.sinh(a[0]); case 'COSH': return Math.cosh(a[0]); case 'TANH': return Math.tanh(a[0]); case 'SQRT': return Math.sqrt(a[0]); case 'EXP': return Math.exp(a[0]); case 'LOG': return Math.log(a[0]); case 'LOG10': return Math.log10(a[0]); case 'ABS': return Math.abs(a[0]); case 'NINT': return Math.round(a[0]); case 'MOD': return a[0] % a[1]; case 'SIGN': return a[1] < 0 ? -Math.abs(a[0]) : Math.abs(a[0]); case 'MAX': return Math.max(...a); case 'MIN': return Math.min(...a);
        case 'RAND': this.say('changed', 'RAND gives the middle of its range, so the deck reads the same every time.'); return (a[0] + a[1]) / 2;
        case 'NODE': return this.closest('node', this.toGlobal(a)); case 'KP': return this.closest('kp', this.toGlobal(a));
        case 'NX': case 'NY': case 'NZ': return pos(this.node, a[0], 'Node')['XYZ'.indexOf(name[1])]; case 'KX': case 'KY': case 'KZ': return pos(this.kp, a[0], 'Keypoint')['XYZ'.indexOf(name[1])];
        case 'DISTND': return v3.len(v3.sub(this.node.get(a[0]) || [0, 0, 0], this.node.get(a[1]) || [0, 0, 0])); case 'DISTKP': return v3.len(v3.sub(this.kp.get(a[0]) || [0, 0, 0], this.kp.get(a[1]) || [0, 0, 0]));
        case 'NDNEXT': return this.next('node', a[0]); case 'ELNEXT': return this.next('elem', a[0]); case 'KPNEXT': return this.next('kp', a[0]); case 'LSNEXT': return this.next('line', a[0]); case 'ARNEXT': return this.next('area', a[0]); case 'VLNEXT': return this.next('vol', a[0]);
        case 'NSEL': case 'ESEL': case 'KSEL': case 'LSEL': case 'ASEL': case 'VSEL': { const k = { N: 'node', E: 'elem', K: 'kp', L: 'line', A: 'area', V: 'vol' }[name[0]]; return this[k].has(a[0]) ? (!this.sel[k] || this.sel[k].has(a[0]) ? 1 : -1) : 0; }
        case 'NELEM': return (this.elem.get(a[0]) || { n: [] }).n[a[1] - 1] || 0;
        case 'CENTRX': case 'CENTRY': case 'CENTRZ': { const e = this.elem.get(a[0]); return e ? this.centroid(e)['XYZ'.indexOf(name[5])] : 0; }
        case 'UX': case 'UY': case 'UZ': case 'TEMP': case 'ROTX': case 'ROTY': case 'ROTZ': return NaN; // a result
      }
      throw new Skip('“' + name + '( )” in “' + s + '” is not a function or array this reader knows.');
    }
    next(k, n) { let b = Infinity; for (const q of this.picked(k)) if (q > n && q < b) b = q; return b === Infinity ? 0 : b; }
    closest(k, p) { let b = 0, bd = Infinity; const sel = this.sel[k]; for (const [i, q] of this[k]) { if (sel && !sel.has(i)) continue; const d = (q[0] - p[0]) ** 2 + (q[1] - p[1]) ** 2 + (q[2] - p[2]) ** 2; if (d < bd) { bd = d; b = i; } } if (!b) throw new Skip('There is no selected ' + (k === 'node' ? 'node' : 'keypoint') + ' to look for.'); return b; }

    /* ---- coordinate systems: type 0 cartesian, 1 cylindrical, 2 spherical, angles in degrees ---- */
    csOf(id) {
      if (!id) return null;
      if (id === 1) return { type: 1, o: [0, 0, 0], R: null }; if (id === 2) return { type: 2, o: [0, 0, 0], R: null }; if (id === 5) return { type: 1, o: [0, 0, 0], R: [1, 0, 0, 0, 0, 1, 0, -1, 0] };
      if (id === 4) return { type: 0, o: this.wp.o, R: this.wp.R };
      const c = this.cs.get(id); if (!c) throw new Skip('Coordinate system ' + id + ' is not defined.'); return c;
    }
    toGlobal(a, id) {
      const c = this.csOf(id == null ? this.csys : id), p = [a[0] || 0, a[1] || 0, a[2] || 0], r = Math.PI / 180; if (!c) return p;
      let q = p; if (c.type === 1) q = [p[0] * Math.cos(p[1] * r), p[0] * Math.sin(p[1] * r), p[2]]; if (c.type === 2) q = [p[0] * Math.cos(p[2] * r) * Math.cos(p[1] * r), p[0] * Math.cos(p[2] * r) * Math.sin(p[1] * r), p[0] * Math.sin(p[2] * r)];
      return v3.add(c.R ? TR.mv(c.R, q) : q, c.o);
    }
    toLocal(p, id) {
      const c = this.csOf(id == null ? this.csys : id); if (!c) return p;
      const d = v3.sub(p, c.o), R = c.R, q = R ? [R[0] * d[0] + R[3] * d[1] + R[6] * d[2], R[1] * d[0] + R[4] * d[1] + R[7] * d[2], R[2] * d[0] + R[5] * d[1] + R[8] * d[2]] : d, g = 180 / Math.PI;
      if (c.type === 1) return [Math.hypot(q[0], q[1]), Math.atan2(q[1], q[0]) * g, q[2]];
      if (c.type === 2) { const r = v3.len(q); return [r, Math.atan2(q[1], q[0]) * g, Math.asin(r ? q[2] / r : 0) * g]; }
      return q;
    }

    /* ---- control flow ---- */
    run(src) { this.exec(String(src).split(/\r\n|\n|\r/).map((t, i) => ({ t, n: i + 1 }))); return this; }
    static pairs(L) { // where every *DO, *IF and *CREATE ends
      const st = [], to = new Map();
      L.forEach((l, i) => {
        if (!/\*/.test(l.t)) return;
        const w = uncomment(l.t).trim().toUpperCase(), h = w.split(/[,\s]/)[0];
        if (h === '*DO' || h === '*DOWHILE' || h === '*CREATE' || (h === '*IF' && /,\s*THEN\s*$/.test(w))) st.push([i]);
        else if ((h === '*ELSEIF' || h === '*ELSE') && st.length) st[st.length - 1].push(i);
        else if ((h === '*ENDIF' || h === '*ENDDO' || h === '*END') && st.length) { const s = st.pop(); s.forEach((k, j) => to.set(k, { next: s[j + 1] == null ? i : s[j + 1], end: i })); }
      });
      to.open = st.length;
      return to;
    }
    exec(L) {
      const to = Deck.pairs(L), loops = [];
      const leave = (exit) => { const f = loops[loops.length - 1]; if (!f) return null; if (exit) { loops.pop(); return f.end; } return f.i - 1; };
      const jump = (label) => { const t = L.findIndex((q) => q.t.trim().toUpperCase() === label); if (t < 0) throw new Skip('There is no label “' + label + '”.'); return t; };
      for (let i = 0; i < L.length; i++) {
        const l = L[i]; this.n = l.n; this.text = l.t;
        if (l.bulk) { this.takeBulk(l.bulk); continue; }
        const w = uncomment(l.t).trim(); if (!w) continue;
        const u = w.toUpperCase(), h = u.split(/[,\s]/)[0];
        try {
          if (h === '*DO' || h === '*DOWHILE') {
            const P = to.get(i), a = cut(w); if (!P) throw new Skip('This *DO has no *ENDDO.');
            let f = loops[loops.length - 1];
            if (f && f.i === i) { f.k++; if (f.name) f.v += f.st; } else { f = h === '*DO' ? { i, end: P.end, name: a[1].toUpperCase(), v: this.num(a[2]), last: this.num(a[3], this.num(a[2])), st: this.num(a[4], 1), k: 0 } : { i, end: P.end, cond: a[1], k: 0 }; if (f.st === 0) throw new Skip('This loop has a step of zero.'); loops.push(f); }
            if (f.k > 2e6) throw new Skip('This loop never ends.');
            const eps = 1e-9 * Math.abs(f.last || 0) + 1e-12, go = f.cond != null ? this.num(f.cond) > 0 : f.st > 0 ? f.v <= f.last + eps : f.v >= f.last - eps;
            if (!go) { loops.pop(); i = f.end; } else if (f.name) this.par.set(f.name, f.v);
          } else if (h === '*ENDDO') { const f = loops[loops.length - 1]; if (f) i = f.i - 1; } else if (h === '*EXIT' || h === '*CYCLE') { const k = leave(h === '*EXIT'); if (k != null) i = k; } else if (h === '*IF') {
            const a = cut(w), P = to.get(i), last = (a[a.length - 1] || '').toUpperCase(), yes = this.test(a);
            if (last === 'THEN') { if (!P) throw new Skip('This *IF has no *ENDIF.'); if (!yes) i = this.arm(L, to, i); } else if (yes) {
              if (/^\*?(EXIT|CYCLE)$/.test(last)) { const k = leave(/EXIT/.test(last)); if (k != null) i = k; } else if (last[0] === ':') i = jump(last); else if (last === 'STOP') return; else throw new Skip('“' + last + '” after *IF is not supported.');
            }
          } else if (h === '*ELSEIF' || h === '*ELSE') { const P = to.get(i); if (P) i = P.end; } else if (h === '*ENDIF' || h === '*END' || h[0] === ':') { /* nothing left to do */ } else if (h === '*GO') { const k = jump(cut(u)[1]); if (k <= i && (this.jumps = (this.jumps || 0) + 1) > 1e5) throw new Skip('This jump never ends.'); i = k; } else if (h === '*REPEAT') this.repeat(cut(w));
          else if (h === '*CREATE') { const P = to.get(i), e = P ? P.end : L.length; this.macros.set(cut(u)[1].replace(/\.MAC$/, ''), L.slice(i + 1, e)); i = e; } else if (h === 'NBLOCK' || h === 'EBLOCK' || h === 'CMBLOCK') i = this.block(h, cut(w), L, i);
          else if (h === '/EXIT' || h === '/QUIT' || h === '/EOF') return; else if (h === '/COM' || h === '/STITLE' || h === 'C***') { if (this.comment) this.comment(w); } else if (h === '/TITLE') this.title = w.slice(7).trim();
          else for (const part of splitDollar(w)) this.command(part.trim());
        } catch (x) {
          if (x instanceof Skip || (x && x.plain)) this.say('skipped', x.message); else { if (globalThis.TR_DEBUG) console.error(x); this.say('skipped', 'This line could not be read (' + (x && x.message) + ').'); }
          if (/^\*DO/.test(h) && to.get(i)) { if (loops.length && loops[loops.length - 1].i === i) loops.pop(); i = to.get(i).end; }
        }
      }
    }
    /* the first *ELSEIF or *ELSE arm that applies, or the end */
    arm(L, to, i) {
      for (let k = to.get(i).next; ; k = to.get(k).next) {
        const w = uncomment(L[k].t).trim(), u = w.toUpperCase();
        if (!u.startsWith('*ELSEIF')) return k;
        this.n = L[k].n; this.text = L[k].t; if (this.test(cut(w))) return k;
      }
    }
    test(a) {
      const one = (x, o, y) => {
        let p, q; this.loose = true; try { p = this.value(x || '0'); q = this.value(y || '0'); } finally { this.loose = false; }
        if (typeof p === 'string' || typeof q === 'string') { p = String(p).toUpperCase().trim(); q = String(q).toUpperCase().trim(); } else if (Number.isNaN(p) || Number.isNaN(q)) this.say('changed', 'This test uses a result that is only known after solving; it was taken as not true.');
        switch (o.toUpperCase()) { case 'EQ': return typeof p === 'number' ? Math.abs(p - q) < 1e-10 : p === q; case 'NE': return typeof p === 'number' ? Math.abs(p - q) >= 1e-10 : p !== q; case 'LT': return p < q; case 'GT': return p > q; case 'LE': return p <= q; case 'GE': return p >= q; case 'ABLT': return Math.abs(p) < Math.abs(q); case 'ABGT': return Math.abs(p) > Math.abs(q); }
        throw new Skip('“' + o + '” is not a comparison this reader knows.');
      };
      const v = one(a[1], a[2] || '', a[3]);
      if (!/^(AND|OR|XOR)$/i.test(a[4] || '')) return v;
      const w = one(a[5], a[6] || '', a[7]), o = a[4].toUpperCase(); return o === 'AND' ? v && w : o === 'OR' ? v || w : v !== w;
    }
    repeat(a) { // runs the command before it again, adding to its fields
      if (!this.lastCmd) throw new Skip('There is no command before *REPEAT.');
      const n = this.int(a[1]), inc = a.slice(2).map((x) => this.num(x, 0)), f = cut(this.lastCmd), keep = this.lastCmd;
      for (let k = 1; k < n; k++) { const g = f.slice(); inc.forEach((d, i) => { if (d && g[i + 1]) g[i + 1] = String(this.num(f[i + 1]) + d * k); }); this.command(g.join(',')); }
      this.lastCmd = keep;
    }
    command(w) {
      if (!w) return;
      const m = /^([A-Za-z_]\w*)\s*(\([^=]*\))?\s*=\s*(.*)$/.exec(w);
      if (m) return this.assign(m[1], m[2], m[3]);
      const a = cut(w), h = a[0].toUpperCase(), s = h.slice(0, 4);
      if (s !== '*REP') this.lastCmd = w;
      if (this.own) { const g = this.own(h, s, a, w); if (g) return g.call(this, a, w); }
      const f = H[h] || (h.length >= 4 && h[0] !== '*' && SHORT[s] ? H[SHORT[s]] : null);
      if (f) return f.call(this, a, w);
      if (this.macros.has(h)) return this.use([h, ...a]);
      const why = NOWAY[h] || NOWAY[s]; if (why) throw new Skip(why[0].toUpperCase() + why.slice(1) + '.');
      if (quiet.has(s)) { this.hush = (this.hush || 0) + 1; return; } // pictures, listings, files
      const inc = this.opt.include && this.opt.include(h); if (inc) return this.use([h, ...a], inc);
      throw new Skip('“' + a[0] + '” isn’t a command this reader knows.');
    }
    use(a, src) {
      const name = this.str(a[1]).toUpperCase().replace(/\.MAC$/, ''), L = this.macros.get(name) || (src && src.split(/\r?\n/).map((t, i) => ({ t, n: i + 1 })));
      if (!L) throw new Skip('The macro “' + a[1] + '” is not in this deck.');
      if (this.depth > 20) throw new Skip('Macros are calling each other in a circle.');
      const keep = new Map(), n = this.n, t = this.text;
      for (let i = 1; i <= 19; i++) { const k = 'ARG' + i, x = a[i + 1]; keep.set(k, this.par.get(k)); this.loose = true; let v = 0; try { if (x) v = this.value(x); } finally { this.loose = false; } this.par.set(k, v); }
      this.depth++;
      try { this.exec(L); } finally { this.depth--; this.n = n; this.text = t; keep.forEach((v, k) => (v === undefined ? this.par.delete(k) : this.par.set(k, v))); }
    }
    assign(name, idx, val) {
      name = name.toUpperCase(); let list; this.loose = true;
      try { list = cut(val).map((x) => (x === '' ? null : this.value(x))); } finally { this.loose = false; }
      if (list.length === 1 && list[0] == null) { this.par.delete(name); return; }
      if (idx) { const p = this.par.get(name); if (!(p instanceof Arr)) throw new Skip('“' + name + '” is not an array; it needs a *DIM first.'); const ix = cut(idx.slice(1, -1)).map((x) => this.num(x)); list.forEach((v, k) => { if (v != null) p.set([ix[0] + k, ...ix.slice(1)], v); }); return; }
      this.par.set(name, list[0]);
      if (typeof list[0] === 'number' && Number.isNaN(list[0])) this.say('changed', '“' + name + '” depends on a result, so it only has a value after solving.');
    }

    /* ---- NBLOCK, EBLOCK, CMBLOCK: data in fixed columns under a format line ---- */
    block(h, a, L, i) {
      const F = /^\s*\(/.test((L[i + 1] || { t: '' }).t) ? readFormat(L[i + 1].t) : null; let k = i + (F ? 2 : 1);
      const split = (t) => { if (!F) return t.trim().split(/[\s,]+/).map(Number); const o = []; let p = 0; for (const wd of F) { if (p >= t.length) break; const x = t.slice(p, p + wd).trim(); o.push(x === '' ? 0 : +x.replace(/[dD]/, 'e')); p += wd; } return o; };
      const stop = (t) => /^\s*-1\s*,?\s*$/.test(t) || /^\s*[A-Za-z/*!]/.test(t);
      if (h === 'NBLOCK') {
        const ints = F ? F.filter((x) => x === F[0]).length : 0, off = (a[2] || '').toUpperCase() === 'SOLID' || ints === 3 ? 3 : 1;
        for (; k < L.length && !stop(L[k].t); k++) { const v = split(L[k].t); if (!(v[0] > 0)) continue; this.addNode(v[0], [v[off] || 0, v[off + 1] || 0, v[off + 2] || 0]); }
        return L[k] && /^\s*(-1|N\s*,)/i.test(L[k].t) ? k : k - 1;
      }
      if (h === 'EBLOCK') {
        const solid = (a[2] || '').toUpperCase() === 'SOLID'; let cnt = 0;
        while (k < L.length && !stop(L[k].t)) {
          let v = split(L[k++].t);
          if (solid) { const need = v[8]; while (v.length < 11 + need && k < L.length && !stop(L[k].t)) v = v.concat(split(L[k++].t)); this.addElem(v[10], v.slice(11, 11 + need), { mat: v[0], type: v[1], real: v[2], sec: v[3], esys: v[4] }); } else this.addElem(v[0], v.slice(5).filter((x) => x > 0), { sec: v[1], real: v[2], mat: v[3], esys: v[4], type: this.cur.type });
          cnt++;
        }
        if (!cnt) this.say('note', 'This block has no elements.');
        return L[k] && /^\s*-1/.test(L[k].t) ? k : k - 1;
      }
      const type = (a[2] || '').toUpperCase().startsWith('ELEM') ? 'elem' : 'node', total = this.int(a[3], 0), ids = new Set(); let last = 0, got = 0;
      for (; k < L.length && got < total; k++) for (const v of split(L[k].t)) { if (!v || got >= total) continue; got++; if (v < 0) { for (let q = last + 1; q <= -v; q++) ids.add(q); last = -v; } else { ids.add(v); last = v; } }
      this.comp.set(a[1].toUpperCase().trim(), { type, ids });
      return k - 1;
    }

    /* ---- nodes and elements ---- */
    addNode(id, p) { id = id || this.top('node') + 1; if (id > (this.maxN || 0)) this.maxN = id; this.node.set(id, p); if (this.sel.node) this.sel.node.add(id); return id; }
    addElem(id, n, c) { id = id || this.top('elem') + 1; c = c || this.cur; this.elem.set(id, { n: n.slice(), type: c.type, mat: c.mat, real: c.real, sec: c.sec, esys: c.esys }); if (this.sel.elem) this.sel.elem.add(id); return id; }
    top(k) { let x = 0; for (const i of this[k].keys()) if (i > x) x = i; return x; }
    centroid(e) { const c = [0, 0, 0]; let n = 0; for (const k of new Set(e.n)) { const p = this.node.get(k); if (p) { n++; for (let i = 0; i < 3; i++) c[i] += p[i]; } } return c.map((x) => x / (n || 1)); }

    /* ---- selections ---- */
    all(k) { return [...this[k].keys()]; }
    picked(k) { return this.sel[k] ? [...this.sel[k]] : this.all(k); }
    choose(k, how, ids) {
      ids = new Set(ids);
      switch (how || 'S') {
        case 'S': this.sel[k] = ids; break;
        case 'R': this.sel[k] = new Set(this.picked(k).filter((x) => ids.has(x))); break;
        case 'A': if (this.sel[k]) for (const x of ids) this.sel[k].add(x); break;
        case 'U': this.sel[k] = new Set(this.picked(k).filter((x) => !ids.has(x))); break;
        case 'ALL': this.sel[k] = null; break;
        case 'NONE': this.sel[k] = new Set(); break;
        case 'INVE': { const c = new Set(this.picked(k)); this.sel[k] = new Set(this.all(k).filter((x) => !c.has(x))); break; }
        default: throw new Skip('“' + how + '” is not a way of selecting this reader knows.');
      }
    }
    /* ids named by a field: ALL, blank, a number, a component, or a range */
    ids(k, f, end, inc) {
      const w = this.word(f || 'ALL');
      if (w === 'ALL') return this.picked(k);
      const c = this.comp.get(w); if (c && c.type === k) return [...c.ids].filter((x) => this[k].has(x) && (!this.sel[k] || this.sel[k].has(x)));
      if (w === 'P') throw new Skip('Picking on the screen (P) can’t be replayed.');
      const a = this.int(f), b = end ? this.int(end) : a, s = Math.abs(inc ? this.int(inc) || 1 : 1), o = []; for (let q = a; q <= b; q += s) if (this[k].has(q)) o.push(q);
      if (!o.length) throw new Skip('There is no ' + { node: 'node', elem: 'element', kp: 'keypoint', line: 'line', area: 'area', vol: 'volume' }[k] + ' ' + (b !== a ? a + ' to ' + b : a) + '.' + (k === 'node' && this.vnode.size ? ' Cribwork makes its own mesh for shapes, so node numbers from the old mesh don’t apply.' : ''));
      return o;
    }
    select(k, a, spot) {
      const how = this.word(a[1]) || 'S'; if (how === 'STAT') return; if (['ALL', 'NONE', 'INVE'].includes(how)) return this.choose(k, how, []);
      const item = this.word(a[2]), comp = this.word(a[3]), own = { node: 'NODE', elem: 'ELEM', kp: 'KP', line: 'LINE', area: 'AREA', vol: 'VOLU' }[k], kabs = this.word(a[7]) === '1';
      const isId = item === '' || item.slice(0, 4) === own;
      if (isId) { const w = this.word(a[4]); if (w === 'ALL') return this.choose(k, how, this.all(k)); if (this.comp.has(w)) return this.choose(k, how, this.comp.get(w).ids); }
      const lo = this.num(a[4]), hi = this.num(a[5], lo), inc = this.num(a[6], 1) || 1, tol = hi === lo ? (lo === 0 ? 5e-7 : Math.abs(0.005 * lo)) : 1e-8 * Math.abs(hi - lo);
      const near = (v) => { const x = kabs ? Math.abs(v) : v; return x >= lo - tol && x <= hi + tol; };
      let test;
      if (isId) test = (id) => id >= lo && id <= hi && Math.abs((id - lo) % inc) < 1e-9;
      else if (item === 'LOC' || (item === 'CENT' && k === 'elem')) { const c = 'XYZ'.indexOf(comp[0]); if (c < 0) throw new Skip('Selecting by “' + comp + '” is not supported.'); test = (id) => { const p = spot.call(this, id); return !!p && near(this.toLocal(p)[c]); }; } else if (k === 'elem' && ['MAT', 'TYPE', 'REAL', 'SEC', 'SECN', 'ESYS'].includes(item)) { const q = { SECN: 'sec' }[item] || item.toLowerCase(); test = (id) => near(this.elem.get(id)[q]); } else if (k === 'elem' && item === 'ENAM') test = (id) => { const t = this.et.get(this.elem.get(id).type); return !!t && near(t.num); };
      else if (['line', 'area', 'vol'].includes(k) && ['MAT', 'TYPE', 'REAL', 'SEC'].includes(item)) test = (id) => near((this[k].get(id).at || {})[item.toLowerCase()]); else if (k === 'line' && item.startsWith('LENG')) test = (id) => near(this.line.get(id).len || 0); else if (k === 'line' && item.startsWith('RADI')) test = (id) => near(this.line.get(id).r || 0);
      else if (k === 'node' && item === 'EXT') return this.choose(k, how, this.skinNodes()); else if (k === 'node' && ['D', 'F'].includes(item)) { const src = item === 'D' ? this.d : this.f; test = (id) => { const v = src.get(id); return !!v && (!comp || comp in v || (comp === 'U' && ['UX', 'UY', 'UZ'].some((q) => q in v))); }; } else throw new Skip('Selecting by “' + item + (comp ? ' ' + comp : '') + '” is not supported.');
      const hit = (how === 'R' || how === 'U' ? this.picked(k) : this.all(k)).filter(test);
      this.choose(k, how, hit);
      if (!hit.length) this.say('note', 'This selects nothing.');
    }
    skinNodes() { const cnt = new Map(); for (const e of this.elem.values()) { const q = this.shapeOf(e)[0]; if (!q || TR.ET[q.type].dim !== 3) continue; for (const f of TR.ET[q.type].faces) { const ns = f.map((i) => q.n[i]), key = ns.slice().sort((x, y) => x - y).join(); cnt.set(key, cnt.has(key) ? null : ns); } } const s = new Set(); for (const v of cnt.values()) if (v) v.forEach((n) => s.add(n)); return s; }
  }

  /* =====================================================================================
     Shapes the deck builds itself (BLOCK, RECTNG, A, V, booleans ...)
     A shape is { spec:{shape, p} | {gpart}, place, dim, at (attributes), meshed }. Its corners, edges and faces get keypoint, line and
     area numbers. Meshing it scatters sample nodes over corners, edges and faces, so that selecting nodes by place still works;
     a selected set of samples is turned back into the faces, edges or corners it covers.
     ===================================================================================== */
  Object.assign(Deck.prototype, {
    gp(sh) { if (!sh.g) sh.g = TR.geom.transform(sh.spec.gpart || TR.geom.part({ type: 'shape', shape: sh.spec.shape, p: sh.spec.p }, {}, 'm'), { t: sh.place.t, r: sh.place.r }); return sh.g; },
    fresh(k) { return this.top(k) + 1; },
    addKp(p, id) { id = id || this.fresh('kp'); this.kp.set(id, p); if (this.sel.kp) this.sel.kp.add(id); return id; },
    put(k, o) { const id = this.fresh(k); this[k].set(id, o); if (this.sel[k]) this.sel[k].add(id); return id; },
    addShape(spec, place, dim) { const sh = { spec, place: Object.assign({ t: [0, 0, 0], r: [0, 0, 0] }, place), dim, at: null, meshed: false, id: this.shapes.length }; this.shapes.push(sh); return sh; },
    /* the working plane moves primitives; BLOCK and friends are given in its axes */
    onWp(t) { const w = this.wp, R = w.R, still = R[0] === 1 && R[4] === 1 && R[8] === 1; const r = still ? [0, 0, 0] : euler(R); return { t: v3.add(TR.mv(R, t), w.o), r }; },
    addVol(spec, place, order) {
      const sh = this.addShape(spec, place, 3), g = this.gp(sh); sh.lines = []; sh.areas = [];
      g.verts.forEach((v) => this.addKp(v.p));
      g.edges.forEach((e) => sh.lines.push(this.put('line', { sh, edges: [e.id], len: e.len, r: e.r || 0, mid: midOf(e.P) })));
      for (const f of order || g.faces.map((q) => [q.id])) sh.areas.push(this.put('area', { sh, faces: f, c: g.faces[f[0]].c }));
      sh.vol = this.put('vol', { sh, areas: sh.areas, c: g.c }); return sh;
    },
    /* a flat area from corner points in space; `runs` gives the line number behind each stretch of the outline */
    addArea(pts, runs, holes) {
      let n = [0, 0, 0]; const o = pts[0]; for (let i = 1; i + 1 < pts.length; i++) n = v3.add(n, v3.cross(v3.sub(pts[i], o), v3.sub(pts[i + 1], o)));
      const size = Math.sqrt(v3.len(n)); if (!(size > 0)) throw new Skip('These points don’t enclose an area.'); n = v3.unit(n);
      if (pts.some((p) => Math.abs(v3.dot(v3.sub(p, o), n)) > 1e-6 * size)) throw new Skip('Only flat areas can be read; these points don’t lie in one plane.');
      let place, two;
      if (Math.abs(n[2]) > 1 - 1e-9) { place = { t: [0, 0, o[2]], r: [0, 0, 0] }; two = pts.map((p) => [p[0], p[1]]); } else { const x = v3.unit(v3.sub(pts[1], o)), y = v3.cross(n, x), R = [x[0], y[0], n[0], x[1], y[1], n[1], x[2], y[2], n[2]]; place = { t: o, r: euler(R) }; two = pts.map((p) => { const d = v3.sub(p, o); return [v3.dot(d, x), v3.dot(d, y)]; }); }
      const H = (holes || []).map((h) => [h[0], h[1], h[2]]), sh = this.addShape({ shape: 'sheetProfile', p: { pts: two, holes: H.length ? H : null } }, place, 2);
      sh.lines = []; const g = this.gp(sh); let e = 0;
      for (const r of runs || pts.map(() => [1])) { const ids = []; for (let k = 0; k < r[0]; k++) ids.push(e++); const E = g.edges[ids[0]]; const id = r[1] || this.put('line', { sh, edges: ids, len: ids.reduce((a, q) => a + g.edges[q].len, 0), r: 0, mid: midOf(E.P) }); const l = this.line.get(id); (l.on = l.on || []).push({ sh, edges: ids }); sh.lines.push(id); }
      for (; e < g.edges.length; e++) sh.lines.push(this.put('line', { sh, edges: [e], on: [{ sh, edges: [e] }], len: g.edges[e].len, r: g.edges[e].r || 0, mid: midOf(g.edges[e].P) }));
      sh.area = this.put('area', { sh, faces: [0], c: g.c, own: true, pts, runs, holes: H }); return sh;
    },
    rect(x1, x2, y1, y2) { [x1, x2] = [Math.min(x1, x2), Math.max(x1, x2)]; [y1, y2] = [Math.min(y1, y2), Math.max(y1, y2)]; const w = this.onWp([0, 0, 0]), P = [[x1, y1, 0], [x2, y1, 0], [x2, y2, 0], [x1, y2, 0]].map((p) => v3.add(TR.mv(TR.rot(...w.r), p), w.t)); P.forEach((p) => this.addKp(p)); return this.addArea(P); },
    box(x1, x2, y1, y2, z1, z2) { const lo = [Math.min(x1, x2), Math.min(y1, y2), Math.min(z1, z2)], d = [Math.abs(x2 - x1), Math.abs(y2 - y1), Math.abs(z2 - z1)]; if (!(d[0] && d[1] && d[2])) throw new Skip('This block has no volume.'); return this.addVol({ shape: 'box', p: { x: d[0], y: d[1], z: d[2] } }, this.onWp(lo), [[4], [5], [2], [1], [3], [0]]); },
    /* full or partial cylinder about the working z axis through (x, y) */
    cylinder(x, y, r1, r2, z1, z2, t1, t2) {
      const ri = Math.min(r1, r2), ro = Math.max(r1, r2), z = Math.min(z1, z2), h = Math.abs(z2 - z1), a = t2 - t1 || 360; if (!(ro > 0 && h > 0)) throw new Skip('This cylinder has no volume.');
      const w = this.onWp([x, y, z]);
      if (Math.abs(Math.abs(a) - 360) < 1e-6) return ri > 0 ? this.addVol({ shape: 'tube', p: { ro, ri, h } }, w, [[0], [1], [2], [2], [3], [3]]) : this.addVol({ shape: 'cyl', p: { r: ro, h } }, w, [[0], [1], [2], [2]]);
      const R = matMul(TR.rot(...w.r), rotZ((t1 * Math.PI) / 180));
      return this.addVol({ shape: 'revolve', p: { pts: [[ri, 0], [ro, 0], [ro, h], [ri, h]], deg: (Math.abs(a) * Math.PI) / 180 } }, { t: w.t, r: euler(R) });
    },
    /* a disc, ring or wedge of one; round edges become short straight pieces */
    disc(x, y, r1, r2, t1, t2) {
      const ri = Math.min(r1, r2), ro = Math.max(r1, r2), full = Math.abs(Math.abs(t2 - t1 || 360) - 360) < 1e-6, w = this.onWp([0, 0, 0]), up = (p) => v3.add(TR.mv(TR.rot(...w.r), [p[0], p[1], 0]), w.t);
      const arc = (r, a, b, n) => Array.from({ length: n }, (_, i) => { const t = ((a + ((b - a) * i) / n) * Math.PI) / 180; return [x + r * Math.cos(t), y + r * Math.sin(t)]; });
      let sh;
      if (full) { sh = this.addArea(arc(ro, 0, 360, 96).map(up), [[24], [24], [24], [24]], ri > 0 ? [[x, y, ri]] : null); } else { const n = Math.max(4, Math.ceil(Math.abs(t2 - t1) / 3.75)), P = arc(ro, t1, t2, n).concat([[x + ro * Math.cos((t2 * Math.PI) / 180), y + ro * Math.sin((t2 * Math.PI) / 180)]]); if (ri > 0) { P.push(...arc(ri, t2, t1, n), [x + ri * Math.cos((t1 * Math.PI) / 180), y + ri * Math.sin((t1 * Math.PI) / 180)]); sh = this.addArea(P.map(up), [[n], [1], [n], [1]]); } else { P.push([x, y]); sh = this.addArea(P.map(up), [[n], [1], [1]]); } }
      Object.assign(this.area.get(sh.area), { disc: { c: [x, y], r: ro, ri, full } }); if (full) this.say('changed', 'The round outline of this disc is written as 96 short straight pieces.');
      return sh;
    },
    drop(k, id) { const o = this[k].get(id); if (!o) return; this[k].delete(id); if (this.sel[k]) this.sel[k].delete(id); if (o.sh && (k === 'vol' || o.own)) { this.shapes = this.shapes.filter((s) => s !== o.sh); for (const l of o.sh.lines || []) { const q = this.line.get(l); if (q && q.sh === o.sh) this.line.delete(l); } if (k === 'vol') for (const a of o.areas) this.area.delete(a); } },
    extrude(id, d) { // an area pushed square to itself
      const A = this.area.get(id); if (!A || !A.own) throw new Skip('Only a flat area made by the deck can be extruded; area ' + id + ' isn’t one.');
      const sh = A.sh, R = TR.rot(...sh.place.r), n = [R[2], R[5], R[8]], h = v3.dot(d, n); if (Math.abs(h) < 1e-9 * v3.len(d) || v3.len(v3.sub(d, v3.mul(n, h))) > 1e-6 * v3.len(d)) throw new Skip('Only extrusions square to the area can be read.');
      const t = h > 0 ? sh.place.t : v3.add(sh.place.t, v3.mul(n, h)), pts = sh.spec.p.pts;
      const v = this.addVol({ shape: 'extrude', p: { pts, holes: sh.spec.p.holes || null, h: Math.abs(h) } }, { t, r: sh.place.r }); v.at = sh.at; return v;
    },
    /* subtracting a disc from a flat area: the outline is cut where the circle crosses it, exactly on the circle */
    areaMinusDisc(A, C) {
      const sh = A.sh, R = TR.rot(...sh.place.r), z = [R[2], R[5], R[8]], c3 = v3.sub(this.discCentre(C), sh.place.t), c = [v3.dot(c3, [R[0], R[3], R[6]]), v3.dot(c3, [R[1], R[4], R[7]])], r = C.disc.r, P = sh.spec.p.pts, holes = (sh.spec.p.holes || []).slice(), eps = 1e-9 * r; void z;
      const inside = (p) => { let w = false; for (let i = 0, j = P.length - 1; i < P.length; j = i++) if (P[i][1] > p[1] !== P[j][1] > p[1] && p[0] < ((P[j][0] - P[i][0]) * (p[1] - P[i][1])) / (P[j][1] - P[i][1]) + P[i][0]) w = !w; return w; };
      const keep = []; let crossed = false, ccw = 0; P.forEach((p, i) => { const q = P[(i + 1) % P.length]; ccw += p[0] * q[1] - q[0] * p[1]; });
      P.forEach((p, i) => { // stretches of every side outside the circle
        const q = P[(i + 1) % P.length], d = [q[0] - p[0], q[1] - p[1]], L2 = d[0] ** 2 + d[1] ** 2, m = [p[0] - c[0], p[1] - c[1]], b = (m[0] * d[0] + m[1] * d[1]) / L2, k = b * b - (m[0] ** 2 + m[1] ** 2 - r * r) / L2, at1 = (t) => [p[0] + d[0] * t, p[1] + d[1] * t];
        if (k <= 1e-12) { keep.push([p, q]); return; }
        const t1 = Math.max(0, -b - Math.sqrt(k)), t2 = Math.min(1, -b + Math.sqrt(k)); if (t1 >= 1 - 1e-9 || t2 <= 1e-9) { keep.push([p, q]); return; }
        crossed = true; if (t1 > 1e-9) keep.push([p, at1(t1)]); if (t2 < 1 - 1e-9) keep.push([at1(t2), q]);
      });
      if (!crossed) { if (!inside(c)) throw new Skip('The circle doesn’t touch the area.'); holes.push([c[0], c[1], r]); return { pts: P, holes }; }
      const out = [], runs = []; let gaps = 0;
      keep.forEach(([p, q], i) => {
        const nx = keep[(i + 1) % keep.length][0]; out.push(p); runs.push([1]);
        if (Math.hypot(nx[0] - q[0], nx[1] - q[1]) > eps * 1e3) { // fill the gap along the circle, going the way that keeps the disc outside
          gaps++; let a = Math.atan2(q[1] - c[1], q[0] - c[0]), b = Math.atan2(nx[1] - c[1], nx[0] - c[0]); if (ccw > 0) { while (b >= a) b -= 2 * Math.PI; } else while (b <= a) b += 2 * Math.PI;
          const n = Math.max(3, Math.ceil(Math.abs(b - a) / ((3.75 * Math.PI) / 180))); out.push(q); runs.push([n]); for (let k = 1; k < n; k++) { const t = a + ((b - a) * k) / n; out.push([c[0] + r * Math.cos(t), c[1] + r * Math.sin(t)]); }
        }
      });
      if (gaps !== 1) throw new Skip('This cut leaves more than one piece, which is not read.');
      return { pts: out, runs, holes: holes.filter((h) => Math.hypot(h[0] - c[0], h[1] - c[1]) >= r) };
    },
    discCentre(A) { if (A.c3) return A.c3; const w = A.sh.place, R = TR.rot(...w.r), d = A.disc.c; return Math.abs(R[8]) > 1 - 1e-9 && !w.r.some(Boolean) ? [d[0], d[1], w.t[2]] : this.gp(A.sh).c; },

    /* ---- meshing a shape: attributes, and sample nodes over it ---- */
    meshShapeNow(sh, given) {
      const at1 = Object.assign({}, this.cur, sh.at || {}, given || {}), t = this.et.get(at1.type); sh.at = at1;
      const cls = t ? (ET[t.num] || [])[0] : null;
      if (sh.dim === 2 && !['plane', 'shell'].includes(cls)) { if (cls !== 'none') this.say('changed', 'This area is meshed with element type ' + at1.type + (t ? '' : ', which is not defined') + '; a shell is used.'); if (cls === 'none') return; }
      if (sh.meshed) return; sh.meshed = true; sh.size = this.esize; sh.ediv = this.ediv; sh.how = this.meshShape;
      const g = this.gp(sh), ext = Math.max(g.bbox[3] - g.bbox[0], g.bbox[4] - g.bbox[1], g.bbox[5] - g.bbox[2]), size = sh.size || ext / (sh.ediv || 8);
      const add = (p, k, e) => { const id = this.addNode(0, p); this.vnode.set(id, { sh, k, e }); return id; };
      sh.V = g.verts.map((v) => [add(v.p, 'v', v.id)]);
      sh.E = g.edges.map((e) => { const o = (e.vs || []).map((v) => sh.V[v][0]), n = Math.max(2, Math.min(40, Math.round(e.len / size))); for (let i = e.closed ? 0 : 1; i < n; i++) o.push(add(along(e.P, i / n), 'e', e.id)); return o; });
      sh.F = g.faces.map((f) => [...new Set(f.edges.flatMap((e) => sh.E[e]))]);
      if (g.kind !== 'line') { const cnt = new Map(), every = new Map(); for (const f of g.TF) every.set(f, (every.get(f) || 0) + 1); for (let i = 0; i < g.TF.length; i++) { const f = g.TF[i], c = cnt.get(f) || 0; cnt.set(f, c + 1); if (c % Math.max(1, Math.ceil(every.get(f) / 40))) continue; const q = [0, 1, 2].map((k) => (g.V[3 * g.T[3 * i] + k] + g.V[3 * g.T[3 * i + 1] + k] + g.V[3 * g.T[3 * i + 2] + k]) / 3); sh.F[f].push(add(TR.geom.project(g, f, q), 'f', f)); } }
      sh.B = g.kind === 'solid' ? [add(g.c, 'b', 0)] : [];
    },
    /* sample nodes -> what they cover: [{sh, kind, ids, n}] */
    covered(ids) {
      const by = new Map(), out = []; for (const i of ids) { const v = this.vnode.get(i); if (v) { if (!by.has(v.sh)) by.set(v.sh, new Set()); by.get(v.sh).add(i); } }
      for (const [sh, set] of by) {
        const left = new Set(set), all = (l) => l.length && l.every((i) => set.has(i));
        const total = new Set([...sh.V.flat(), ...sh.E.flat(), ...sh.F.flat(), ...sh.B]); if (set.size === total.size) { out.push({ sh, kind: 'body', ids: [0], n: set.size }); continue; }
        for (const [kind, list] of [['face', sh.F], ['edge', sh.E], ['vertex', sh.V]]) { const hit = []; list.forEach((l, i) => { if (all(l) && l.some((x) => left.has(x))) hit.push(i); }); if (!hit.length) continue; let n = 0; hit.forEach((i) => list[i].forEach((x) => { if (left.delete(x)) n++; })); out.push({ sh, kind, ids: hit, n }); }
      }
      return out;
    }
  });
  const midOf = (P) => along(P, 0.5);
  function along(P, f) { const n = P.length / 3, s = [0]; for (let i = 1; i < n; i++) s.push(s[i - 1] + Math.hypot(P[3 * i] - P[3 * i - 3], P[3 * i + 1] - P[3 * i - 2], P[3 * i + 2] - P[3 * i - 1])); const h = f * s[n - 1]; let i = 1; while (i < n - 1 && s[i] < h) i++; const t = (h - s[i - 1]) / (s[i] - s[i - 1] || 1); return [0, 1, 2].map((k) => P[3 * i - 3 + k] * (1 - t) + P[3 * i + k] * t); }
  const rotZ = (t) => [Math.cos(t), -Math.sin(t), 0, Math.sin(t), Math.cos(t), 0, 0, 0, 1];
  const matMul = (A, B) => { const R = []; for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) R.push(A[3 * i] * B[j] + A[3 * i + 1] * B[3 + j] + A[3 * i + 2] * B[6 + j]); return R; };
  const euler = (R) => { const z = (x) => (Math.abs(x) < 1e-14 ? 0 : x); if (Math.abs(R[6]) > 1 - 1e-12) return [0, R[6] < 0 ? Math.PI / 2 : -Math.PI / 2, z(Math.atan2(-R[1], R[4]))]; return [z(Math.atan2(R[7], R[8])), z(Math.asin(-R[6])), z(Math.atan2(R[3], R[0]))]; }; // inverse of TR.rot

  /* =====================================================================================
     Commands. Each runs with `this` = the deck and gets the fields as text, a[0] being the command itself.
     ===================================================================================== */
  const DOF = ['UX', 'UY', 'UZ', 'ROTX', 'ROTY', 'ROTZ'], FORCES = { FX: 0, FY: 1, FZ: 2, MX: 3, MY: 4, MZ: 5, HEAT: 6 };
  const dofs = (deck, lab) => { if (lab === 'ALL') return deck.isHeat() ? ['TEMP'] : DOF; if (lab === 'U') return DOF.slice(0, 3); if (lab === 'ROT') return DOF.slice(3); if (DOF.includes(lab) || lab === 'TEMP') return [lab]; if (/^(TBOT|TTOP|TE\d+)$/.test(lab)) return ['TEMP']; throw new Skip('A condition on “' + lab + '” has no counterpart here.'); };
  const loadLab = (l) => { if (/^PRES/.test(l)) return 'PRES'; if (/^CONV/.test(l)) return 'CONV'; if (/^HFLU/.test(l)) return 'HFLUX'; if (/^RDSF/.test(l)) return 'RDSF'; throw new Skip('A surface load of type “' + l + '” has no counterpart here.'); };
  Object.assign(Deck.prototype, {
    isHeat() { let heat = 0, not = 0; for (const e of this.et.values()) { const q = ET[e.num]; if (!q || ['surf', 'contact', 'none', 'joint'].includes(q[0])) continue; if (q[1]) heat++; else not++; } return heat > 0 && !not; },
    /* a load value: a number, or a table against time given as %name% */
    load(s) { const m = /^%\s*([A-Za-z_]\w*)\s*%$/.exec((s || '').trim()); if (m) { const p = this.par.get(m[1].toUpperCase()); if (p instanceof Arr) return { tab: p.column(1) }; } return this.num(s); },
    setD(ids, labs, v) { for (const i of ids) { let q = this.d.get(i); if (!q) this.d.set(i, (q = {})); else this.d.set(i, (q = Object.assign({}, q))); for (const l of labs) q[l] = v; } },
    /* element sides whose nodes are all in the set, on the outside of the model */
    sides(nodes) {
      const N = new Set(nodes), out = [], cnt = new Map(), el = this.picked('elem');
      for (const id of el) {
        const e = this.elem.get(id); if (!e.n.some((n) => N.has(n))) continue; const q = this.shapeOf(e); if (!q.length) continue; const E = TR.ET[q[0].type];
        if (E.dim === 1) continue;
        if (E.shell) { if (q.every((p) => p.n.slice(0, E.nc).every((n) => N.has(n) || n < 0))) out.push([id, 0, 'shell']); continue; }
        E.faces.forEach((f, s) => { const ns = f.map((k) => q[0].n[k]); if (!ns.every((n) => N.has(n) || n < 0)) return; const key = ns.slice().sort((a, b) => a - b).join(); if (cnt.has(key)) { out[cnt.get(key)] = null; return; } cnt.set(key, out.length); out.push([id, s]); });
      }
      return out.filter(Boolean);
    },
    setSf(id, side, lab, v) { let q = this.sf.get(id); q = Object.assign({}, q); q[side] = Object.assign({}, q[side], { [lab]: v }); this.sf.set(id, q); },
    snapshot() {
      const c = (m) => new Map(m), g = this.geo;
      return { line: this.n, an: Object.assign({}, this.an), set: Object.assign({}, this.set), d: c(this.d), f: c(this.f), sf: c(this.sf), sfb: c(this.sfb), bf: c(this.bf), bfe: c(this.bfe), geo: { d: g.d.slice(), sf: g.sf.slice(), f: g.f.slice() }, accel: this.accel.slice(), omega: this.omega.slice(), tunif: this.tunif, heat: this.isHeat(), from: this.thermalFrom, post: [], elems: this.sel.elem ? new Set(this.sel.elem) : null };
    },
    ask(o) { const r = this.runs[this.runs.length - 1]; o.line = this.n; o.set = this.setNow == null ? 'last' : this.setNow; this.requests.push(o); if (r) r.post.push(o); else this.say('changed', 'This result is asked for before anything is solved.'); }
  });
  const sfGeo = (deck, k, ids, lab, v, v2) => ids.forEach((id) => deck.geo.sf.push({ k, id, lab, v, v2 }));
  /* D by keypoint, line or area: a later one on the same place and label takes over */
  const dGeo = (deck, k, ids, labs, v) => ids.forEach((id) => { deck.geo.d = deck.geo.d.filter((q) => !(q.k === k && q.id === id && labs.includes(q.lab))); labs.forEach((lab) => deck.geo.d.push({ k, id, lab, v })); });

  const H = {
    /* ---- general ---- */
    '*TAXIS'(a) { const m = /^(\w+)(\(.*\))?$/.exec(a[1].replace(/\s/g, '')), p = m && this.par.get(m[1].toUpperCase()); if (!(p instanceof Arr)) throw new Skip('“' + a[1] + '” is not a table.'); const ix = m[2] ? cut(m[2].slice(1, -1)).map((x) => this.num(x)) : [1], ax = this.int(a[2], 1); a.slice(3).forEach((v, i) => { if (v === '') return; const k = [ax === 1 ? ix[0] + i : 0, ax === 2 ? (ix[ax - 1] || 1) + i : ax === 1 ? 0 : 0, 1]; p.set(k, this.num(v)); }); },
    '/CLEAR'() { const p = this.par; this.reset(); this.par = p; this.par.clear(); }, '*SET'(a) { this.assign(a[1], /\(/.test(a[1]) ? a[1].slice(a[1].indexOf('(')) : null, a.slice(2).join(',')); },
    '/UNITS'(a) { this.unitsWord = this.word(a[1]); }, '*AFUN'(a) { this.deg = this.word(a[1]).startsWith('DEG'); }, '*ULIB'() { throw new Skip('Macro libraries are not part of this deck.'); }, '*USE'(a) { this.use(a); }, '/PMACRO'() {}, 'PARRES'() { throw new Skip('Saved parameters are not part of this deck.'); },
    FINISH() {}, '/SOLU'() { if (this.runs.length) this.an = Object.assign({}, this.an, { id: ++this.anN }); }, '/PREP7'() {}, '*ASK'(a) { this.par.set(this.word(a[1]), this.num(a[3], 0)); this.say('changed', 'The deck asks for a value here; its default was used.'); },
    '*DIM'(a) { const t = this.word(a[2]) || 'ARRAY'; this.par.set(a[1].toUpperCase(), new Arr(t.startsWith('TAB') ? 'TABLE' : t.startsWith('CHAR') || t.startsWith('STR') ? 'CHAR' : 'ARRAY', [this.int(a[3], 1), this.int(a[4], 1), this.int(a[5], 1)])); },
    '*DEL'(a) { this.par.delete(this.word(a[1])); },
    '*VFILL'(a) { const m = /^(\w+)(\(.*\))?$/.exec(a[1].replace(/\s/g, '')), p = m && this.par.get(m[1].toUpperCase()); if (!(p instanceof Arr)) throw new Skip('“' + a[1] + '” is not an array.'); const f = this.word(a[2]), ix = m[2] ? cut(m[2].slice(1, -1)).map((x) => this.num(x)) : [1], c = a.slice(3).map((x) => this.num(x)); if (f === 'RAMP') for (let i = ix[0]; i <= p.dim[0]; i++) p.set([i, ...ix.slice(1)], c[0] + (c[1] || 0) * (i - ix[0])); else if (f === 'DATA') c.forEach((v, i) => p.set([ix[0] + i, ...ix.slice(1)], v)); else throw new Skip('*VFILL with “' + f + '” is not read.'); },
    '*VGET'() { throw new Skip('*VGET is not read; use *GET in a loop.'); }, '*VPUT'() { throw new Skip('Results can’t be written by a deck here.'); }, '*VOPER'() { throw new Skip('Array operations are not read.'); }, '*VFUN'() { throw new Skip('Array operations are not read.'); }, '*VSCFUN'() { throw new Skip('Array operations are not read.'); }, '*MFOURI'() { throw new Skip('Array operations are not read.'); },
    '*GET'(a) { get.call(this, a); },

    /* ---- element types, constants, sections ---- */
    ET(a) { const id = this.int(a[1]), w = this.word(a[2]), num = +(/(\d+)\s*$/.exec(w) || [])[1]; if (!num) throw new Skip('“' + a[2] + '” is not an element type.'); const e = { num, key: {} }; a.slice(3).forEach((v, i) => { if (v) e.key[i + 1] = this.num(v); }); this.et.set(id, e); if (!ET[num]) throw new Skip('Element type ' + num + ' has no counterpart here, so its elements are left out.'); const q = ET[num]; if (KINDTEXT[q[0]]) this.say('changed', 'Type ' + num + ': ' + KINDTEXT[q[0]] + '.'); else if (q[2]) this.say('changed', 'Type ' + num + ': ' + q[2] + '.'); },
    KEYOPT(a) { const e = this.et.get(this.int(a[1])); if (!e) throw new Skip('Element type ' + a[1] + ' is not defined.'); e.key[this.int(a[2])] = this.num(a[3]); },
    ETCHG(a) { // same mesh, other physics
      const w = this.word(a[1]), H2S = { 70: 185, 90: 186, 87: 187, 278: 185, 279: 186, 291: 187, 55: 182, 77: 183, 35: 183, 57: 181, 131: 181, 132: 281, 33: 180, 32: 1, 292: 182, 293: 183 }, S2H = { 185: 70, 45: 70, 186: 90, 95: 90, 187: 87, 92: 87, 182: 55, 42: 55, 183: 77, 82: 77, 181: 57, 63: 57, 180: 33, 8: 33 }, m = w === 'TTS' ? H2S : w === 'STT' ? S2H : null; if (!m) throw new Skip('Only changing between thermal and structural elements is read.'); for (const e of this.et.values()) if (m[e.num]) e.num = m[e.num]; this.d = new Map([...this.d].map(([k, v]) => { const q = Object.assign({}, v); delete q.TEMP; return [k, q]; })); this.sf = new Map(); this.geo.sf = []; this.f = new Map(); },
    TYPE(a) { this.cur.type = this.int(a[1]); }, MAT(a) { this.cur.mat = this.int(a[1]); }, REAL(a) { this.cur.real = this.int(a[1]); }, SECNUM(a) { this.cur.sec = this.int(a[1]); }, ESYS(a) { this.cur.esys = this.int(a[1]); if (this.cur.esys) this.say('changed', 'Turned element axes only matter for directional materials and are not kept.'); },
    R(a) { this.real.set(this.int(a[1]), a.slice(2).map((v) => (v === '' ? 0 : this.num(v)))); }, RMORE(a) { const k = [...this.real.keys()].pop(), v = this.real.get(k); if (!v) return; while (v.length % 6) v.push(0); v.push(...a.slice(1).map((x) => (x === '' ? 0 : this.num(x)))); }, RMODIF(a) { const v = this.real.get(this.int(a[1])) || [], k = this.int(a[2]) - 1; a.slice(3).forEach((x, i) => { if (x !== '') v[k + i] = this.num(x); }); this.real.set(this.int(a[1]), v); },
    SECTYPE(a) { this.secNow = this.int(a[1]); this.sec.set(this.secNow, { type: this.word(a[2]), sub: this.word(a[3]), data: [], line: this.n }); }, SECDATA(a) { const s = this.sec.get(this.secNow); if (!s) throw new Skip('There is no SECTYPE before this.'); const v = a.slice(1).map((x) => (x === '' ? 0 : this.num(x))); if (s.type === 'SHELL') { s.layers = (s.layers || []).concat([v]); if (s.layers.length > 1) this.say('changed', 'Layers are not kept; the shell gets their total thickness.'); } else s.data = v; }, SECOFFSET(a) { const w = this.word(a[1]), s = this.sec.get(this.secNow); if (s && s.type === 'SHELL') { if (w === 'TOP' || w === 'BOT') s.off = w.toLowerCase(); } else if (w && w !== 'CENT') this.say('changed', 'Beams run through the centroid of their section here; the offset is not kept.'); }, SECCONTROL() { this.say('note', 'Shear and hourglass overrides are not needed here.'); }, SECREAD() { throw new Skip('Section files are not part of this deck.'); }, SECFUNCTION() { throw new Skip('A thickness that varies is not read.'); }, SECBLOCK() { throw new Skip('Section cells are not read.'); },

    /* ---- materials ---- */
    MP(a) { const l = this.word(a[1]), id = this.int(a[2], 1), m = this.matOf(id), c = [3, 4, 5, 6, 7].map((i) => (a[i] ? this.num(a[i]) : 0)); if (l === 'UVID') return; if (!MPLAB[l]) throw new Skip('Material property “' + l + '” is not used here.'); m[l] = c.slice(1).some(Boolean) ? { poly: c } : c[0]; if (l === 'REFT') m.REFT = c[0]; },
    MPTEMP(a) { if (a.length < 2 || a.slice(1).every((x) => !x)) { this.mptemp = []; return; } const s = this.int(a[1], 1); a.slice(2).forEach((x, i) => { if (x !== '') this.mptemp[s - 1 + i] = this.num(x); }); }, MPTGEN(a) { const s = this.int(a[1], 1), n = this.int(a[2]); for (let i = 0; i < n; i++) this.mptemp[s - 1 + i] = this.num(a[3]) + i * this.num(a[4]); },
    MPDATA(a) { const l = this.word(a[1]); let i = 4, st = 1; if (l === 'UVID') return; if (!MPLAB[l]) throw new Skip('Material property “' + l + '” is not used here.'); if (/^\s*$/.test(a[3] || '') || Number.isInteger(+a[3])) st = this.int(a[3], 1); else i = 3; const m = this.matOf(this.int(a[2], 1)); if (!m[l] || !m[l].tab) m[l] = { tab: [], T: this.mptemp }; m[l].T = this.mptemp.slice(); a.slice(i).forEach((x, k) => { if (x !== '') m[l].tab[st - 1 + k] = this.num(x); }); },
    MPDELE(a) { const m = this.matOf(this.int(a[2], 1)); delete m[this.word(a[1])]; }, MPCHG(a) { const m = this.int(a[1]); for (const e of this.ids('elem', a[2])) this.elem.get(e).mat = m; }, EMODIF(a) { const k = { MAT: 'mat', TYPE: 'type', REAL: 'real', SECN: 'sec' }[this.word(a[2])]; if (!k) throw new Skip('Changing single nodes of elements is not read.'); for (const e of this.ids('elem', a[1])) this.elem.get(e)[k] = this.int(a[3]); },
    MPCOPY() { throw new Skip('Copying materials is not read.'); },
    TB(a) { const l = this.word(a[1]), id = this.int(a[2], 1), o = { lab: l, opt: this.word(a[5]), npts: a[4] ? this.int(a[4], 0) : 0, temps: [], sets: [], data: [], pts: [], line: this.n, text: this.text }; if (l === 'DAMA' || l === 'FAIL') throw new Skip('Material damage is not supported.'); if (!TBLAB.has(l)) throw new Skip('The material model “' + l + '”' + (o.opt ? ' (' + o.opt + ')' : '') + ' is not supported.'); this.tb.set(id, (this.tb.get(id) || []).filter((x) => x.lab !== l).concat(o)); this.tbNow = o; },
    TBTEMP(a) { const t = this.tbNow; if (!t) return; const v = this.num(a[1]); t.temps.push(v); t.next = 0; t.sets.push({ T: v, data: t.temps.length === 1 ? t.data : [] }); if (t.temps.length === 2 && !t.lab.startsWith('ELAS')) this.say('changed', 'Only the data at the first temperature is kept for this material model.'); }, TBDATA(a) { const t = this.tbNow; if (!t) throw new Skip('There is no material model this belongs to.'); const to = t.sets.length ? t.sets[t.sets.length - 1].data : t.data, s = this.int(a[1], (t.next || 0) + 1) || 1; a.slice(2).forEach((x, i) => { if (x !== '') to[s - 1 + i] = this.num(x); }); t.next = s - 1 + a.length - 2; }, TBPT(a) { const t = this.tbNow; if (!t) throw new Skip('There is no material model this belongs to.'); if (t.temps.length > 1) return; t.pts.push(/^[A-Z]/i.test(a[1] || 'D') ? [this.num(a[2]), this.num(a[3])] : [this.num(a[1]), this.num(a[2])]); }, TBDELE(a) { this.tb.set(this.int(a[2], 1), (this.tb.get(this.int(a[2], 1)) || []).filter((x) => x.lab !== this.word(a[1]))); }, TBCOPY() { throw new Skip('Copying materials is not read.'); }, TBFIELD() { throw new Skip('Properties that depend on other fields are not supported.'); },
    TREF(a) { this.tref = this.num(a[1]); }, TOFFST(a) { this.toffst = this.num(a[1]); },

    /* ---- nodes and elements by hand ---- */
    N(a) { const id = a[1] ? this.int(a[1]) : 0; if (id < 0) return; this.addNode(id, this.toGlobal([this.num(a[2]), this.num(a[3]), this.num(a[4])])); },
    NGEN(a) { const n = this.int(a[1], 1), inc = this.int(a[2], 1), ids = this.ids('node', a[3], a[4], a[5]), d = [this.num(a[6]), this.num(a[7]), this.num(a[8])]; for (let k = 1; k < n; k++) for (const i of ids) { const p = this.toLocal(this.node.get(i)); this.addNode(i + k * inc, this.toGlobal([p[0] + k * d[0], p[1] + k * d[1], p[2] + k * d[2]])); } },
    FILL(a) { const all = this.all('node').sort((x, y) => x - y), n1 = this.int(a[1], all[all.length - 2]), n2 = this.int(a[2], all[all.length - 1]), nf = this.int(a[3], Math.abs(n2 - n1) - 1), st = this.int(a[4], n1 + Math.sign(n2 - n1) * Math.max(1, Math.round(Math.abs(n2 - n1) / (nf + 1)))), inc = this.int(a[5], Math.round((n2 - n1) / (nf + 1))) || 1, rep = this.int(a[6], 1), ri = this.int(a[7], 1), sp = this.num(a[8], 1) || 1; for (let r = 0; r < rep; r++) { const p = this.node.get(n1 + r * ri), q = this.node.get(n2 + r * ri); if (!p || !q) throw new Skip('The nodes to fill between do not exist.'); const A = this.toLocal(p), B = this.toLocal(q); let sum = 0; const w = Array.from({ length: nf + 1 }, (_, i) => { const x = Math.pow(sp, i / Math.max(1, nf)); sum += x; return x; }); let t = 0; for (let i = 0; i < nf; i++) { t += w[i] / sum; this.addNode(st + i * inc + r * ri, this.toGlobal([0, 1, 2].map((k) => A[k] + (B[k] - A[k]) * t))); } } },
    NMODIF(a) { for (const i of this.ids('node', a[1])) { const p = this.toLocal(this.node.get(i)).slice(); [2, 3, 4].forEach((k) => { if (a[k]) p[k - 2] = this.num(a[k]); }); this.node.set(i, this.toGlobal(p)); } }, NDELE(a) { for (const i of this.ids('node', a[1], a[2], a[3])) this.node.delete(i); }, NSYM(a) { const c = 'XYZ'.indexOf(this.word(a[1])), inc = this.int(a[2]); for (const i of this.ids('node', a[3], a[4], a[5])) { const p = this.node.get(i).slice(); p[c] = -p[c]; this.addNode(i + inc, p); } }, MOVE() { throw new Skip('Moving nodes to an intersection is not read.'); },
    E(a) { this.addElem(0, a.slice(1).map((x) => (x === '' ? 0 : this.int(x)))); }, EN(a) { this.addElem(this.int(a[1]), a.slice(2).map((x) => (x === '' ? 0 : this.int(x)))); }, EMORE(a) { const id = this.top('elem'), e = this.elem.get(id); if (!e) throw new Skip('There is no element before this.'); while (e.n.length < 8) e.n.push(0); while (e.n.length > 8 && e.n.length < 16) e.n.push(0); e.n.push(...a.slice(1).map((x) => (x === '' ? 0 : this.int(x)))); },
    EGEN(a) { const n = this.int(a[1], 1), inc = this.int(a[2]), last = this.top('elem'), ids = a[3] === '' || a[3] == null ? [last] : this.int(a[3]) < 0 ? this.all('elem').sort((x, y) => x - y).slice(this.int(a[3])) : this.ids('elem', a[3], a[4], a[5]); const dm = this.int(a[6], 0), dt = this.int(a[7], 0), dr = this.int(a[8], 0), ds = this.int(a[9], 0); for (let k = 1; k < n; k++) for (const i of ids) { const e = this.elem.get(i); this.addElem(0, e.n.map((x) => (x ? x + k * inc : 0)), { type: e.type + k * dt, mat: e.mat + k * dm, real: e.real + k * dr, sec: e.sec + k * ds, esys: e.esys }); } },
    EDELE(a) { for (const i of this.ids('elem', a[1], a[2], a[3])) this.elem.delete(i); }, EINTF() { throw new Skip('Elements between matching nodes are not read; use contact or springs.'); }, ESURF() { throw new Skip('Elements laid over a surface are not read; put the load on the face, or add contact in Cribwork.'); },
    NUMMRG(a) { const w = this.word(a[1]); if (w !== 'NODE' && w !== 'ALL' && w !== '') return; const tol = this.num(a[2], 1e-4), key = new Map(), to = new Map(), q = Math.max(tol, 1e-12) * 4; for (const [i, p] of [...this.node].sort((x, y) => x[0] - y[0])) { if (this.vnode.has(i)) continue; const c = p.map((x) => Math.floor(x / q)); let hit = 0; for (let k = 0; k < 27 && !hit; k++) { const l = key.get([c[0] + (k % 3) - 1, c[1] + ((k / 3 | 0) % 3) - 1, c[2] + (k / 9 | 0) - 1].join()); if (l) for (const j of l) if (v3.len(v3.sub(this.node.get(j), p)) <= tol) { hit = j; break; } } if (hit) to.set(i, hit); else { const s = c.join(); if (!key.has(s)) key.set(s, []); key.get(s).push(i); } } if (to.size) { for (const e of this.elem.values()) e.n = e.n.map((x) => to.get(x) || x); for (const i of to.keys()) this.node.delete(i); } if (this.shapes.filter((s) => s.meshed).length > 1) { this.glued = true; this.say('changed', 'Shapes that touch are joined with bonded contact.'); } },

    /* ---- selecting ---- */
    ALLSEL(a) { const w = this.word(a[1]); if (w && w !== 'ALL') { this.say('changed', 'Everything is selected here, not only what lies below.'); } for (const k in this.sel) this.sel[k] = null; },
    NSEL(a) { this.select('node', a, function (i) { return this.node.get(i); }); }, ESEL(a) { this.select('elem', a, function (i) { return this.centroid(this.elem.get(i)); }); }, KSEL(a) { this.select('kp', a, function (i) { return this.kp.get(i); }); }, LSEL(a) { this.select('line', a, function (i) { return this.line.get(i).mid; }); }, ASEL(a) { this.select('area', a, function (i) { return this.area.get(i).c; }); }, VSEL(a) { this.select('vol', a, function (i) { return this.vol.get(i).c; }); },
    NSLE(a) { const s = new Set(); for (const i of this.picked('elem')) this.elem.get(i).n.forEach((n) => n && s.add(n)); if (!s.size && this.vnode.size) for (const i of this.vnode.keys()) s.add(i); this.choose('node', this.word(a[1]) || 'S', s); },
    ESLN(a) { const N = new Set(this.picked('node')), all = this.word(a[2]) === '1'; this.choose('elem', this.word(a[1]) || 'S', this.all('elem').filter((i) => { const n = this.elem.get(i).n.filter(Boolean); return all ? n.every((x) => N.has(x)) : n.some((x) => N.has(x)); })); },
    NSLA(a) { this.nodesOf('area', a, 'F'); }, NSLL(a) { this.nodesOf('line', a, 'E'); }, NSLK(a) { const o = []; for (const i of this.picked('kp')) { const p = this.kp.get(i); for (const [n, v] of this.vnode) if (v.k === 'v' && v3.len(v3.sub(this.node.get(n), p)) < 1e-9 + 1e-7 * v3.len(p)) o.push(n); } this.choose('node', this.word(a[1]) || 'S', o); }, NSLV(a) { this.nodesOf('vol', a, 'B'); },
    LSLA(a) { this.choose('line', this.word(a[1]) || 'S', this.picked('area').flatMap((i) => { const A = this.area.get(i), g = this.gp(A.sh), e = new Set(A.faces.flatMap((f) => g.faces[f].edges)); return A.sh.lines.filter((l) => this.edgesOf(l, A.sh).some((x) => e.has(x))); })); }, ASLV(a) { this.choose('area', this.word(a[1]) || 'S', this.picked('vol').flatMap((i) => this.vol.get(i).areas)); }, KSLL(a) { const o = new Set(); for (const l of this.picked('line')) (this.line.get(l).k || []).forEach((k) => o.add(k)); this.choose('kp', this.word(a[1]) || 'S', o); }, ESLA() { throw new Skip('The elements of an area are not known, because Cribwork makes its own mesh for shapes.'); }, ESLV() { throw new Skip('The elements of a volume are not known, because Cribwork makes its own mesh for shapes.'); }, ESLL() { throw new Skip('The elements of a line are not known, because Cribwork makes its own mesh for shapes.'); }, SELTOL() { this.say('changed', 'The usual selection tolerance is used.'); },
    CM(a) { const t = { NODE: 'node', ELEM: 'elem', KP: 'kp', LINE: 'line', AREA: 'area', VOLU: 'vol' }[this.word(a[2])]; if (!t) throw new Skip('“' + a[2] + '” can’t be put in a component.'); this.comp.set(this.str(a[1]).toUpperCase(), { type: t, ids: new Set(this.picked(t)) }); },
    CMSEL(a) { const w = this.word(a[1]) || 'S', c = this.comp.get(this.str(a[2]).toUpperCase()); if (w === 'ALL') return; if (!c) throw new Skip('There is no component “' + a[2] + '”.'); this.choose(c.type, w, [...c.ids].filter((i) => this[c.type].has(i))); }, CMDELE(a) { this.comp.delete(this.str(a[1]).toUpperCase()); },

    /* ---- coordinate systems and working plane ---- */
    CSYS(a) { this.csOf(this.int(a[1])); this.csys = this.int(a[1]); }, DSYS() {}, LOCAL(a) { const id = this.int(a[1]), r = [6, 7, 8].map((i) => (this.num(a[i]) * Math.PI) / 180); this.cs.set(id, { type: this.int(a[2]), o: [this.num(a[3]), this.num(a[4]), this.num(a[5])], R: zxy(r) }); this.csys = id; }, CLOCAL(a) { H.LOCAL.call(this, a); }, CSKP(a) { const [o, x, p] = [3, 4, 5].map((i) => this.kp.get(this.int(a[i]))); this.cs.set(this.int(a[1]), { type: this.int(a[2]), o, R: frame(o, x, p) }); this.csys = this.int(a[1]); }, CS(a) { const [o, x, p] = [3, 4, 5].map((i) => this.node.get(this.int(a[i]))); this.cs.set(this.int(a[1]), { type: this.int(a[2]), o, R: frame(o, x, p) }); this.csys = this.int(a[1]); }, CSDELE(a) { this.cs.delete(this.int(a[1])); }, CSWPLA(a) { this.cs.set(this.int(a[1]), { type: this.int(a[2]), o: this.wp.o, R: this.wp.R }); this.csys = this.int(a[1]); },
    WPOFFS(a) { this.wp.o = v3.add(this.wp.o, TR.mv(this.wp.R, [this.num(a[1]), this.num(a[2]), this.num(a[3])])); }, WPROTA(a) { this.wp.R = matMul(this.wp.R, zxy([1, 2, 3].map((i) => (this.num(a[i]) * Math.PI) / 180))); }, WPAVE(a) { this.wp.o = [this.num(a[1]), this.num(a[2]), this.num(a[3])]; }, KWPAVE(a) { const p = a.slice(1).filter(Boolean).map((x) => this.kp.get(this.int(x))); this.wp.o = [0, 1, 2].map((k) => p.reduce((s, q) => s + q[k], 0) / p.length); }, NWPAVE(a) { const p = a.slice(1).filter(Boolean).map((x) => this.node.get(this.int(x))); this.wp.o = [0, 1, 2].map((k) => p.reduce((s, q) => s + q[k], 0) / p.length); }, WPCSYS(a) { const c = this.csOf(a[2] ? this.int(a[2]) : 0); this.wp = { o: c ? c.o : [0, 0, 0], R: (c && c.R) || [1, 0, 0, 0, 1, 0, 0, 0, 1] }; },

    /* ---- solid modelling ---- */
    K(a) { this.addKp(this.toGlobal([this.num(a[2]), this.num(a[3]), this.num(a[4])]), a[1] ? this.int(a[1]) : 0); }, KBETW(a) { const p = this.kp.get(this.int(a[1])), q = this.kp.get(this.int(a[2])), t = this.num((a[5] || '').replace(/^RATI,?/i, ''), 0.5); this.addKp([0, 1, 2].map((k) => p[k] + (q[k] - p[k]) * t), a[3] ? this.int(a[3]) : 0); }, KCENTER() { throw new Skip('Centre points of arcs are not worked out.'); }, KNODE(a) { this.addKp(this.node.get(this.int(a[2])), a[1] ? this.int(a[1]) : 0); }, KGEN(a) { const n = this.int(a[1], 1), ids = this.ids('kp', a[2], a[3], a[4]), d = [this.num(a[5]), this.num(a[6]), this.num(a[7])], inc = this.int(a[8], 0); for (let k = 1; k < n; k++) for (const i of ids) { const p = this.toLocal(this.kp.get(i)); this.addKp(this.toGlobal([0, 1, 2].map((q) => p[q] + k * d[q])), inc ? i + k * inc : 0); } }, KDELE(a) { for (const i of this.ids('kp', a[1], a[2], a[3])) this.kp.delete(i); }, KFILL(a) { const p = this.kp.get(this.int(a[1])), q = this.kp.get(this.int(a[2])), n = this.int(a[3], 1); for (let i = 1; i <= n; i++) this.addKp([0, 1, 2].map((k) => p[k] + ((q[k] - p[k]) * i) / (n + 1)), a[4] ? this.int(a[4]) + (i - 1) * this.int(a[5], 1) : 0); },
    L(a) { this.lineBetween(this.int(a[1]), this.int(a[2]), a[3] ? this.int(a[3]) : 0); }, LSTR(a) { this.lineBetween(this.int(a[1]), this.int(a[2])); }, LARC(a) { const [p, q, c] = [1, 2, 3].map((i) => this.kp.get(this.int(a[i]))); this.arcLine(this.int(a[1]), this.int(a[2]), p, q, c, a[4] ? this.num(a[4]) : 0); },
    CIRCLE(a) { const c = this.kp.get(this.int(a[1])), r = this.num(a[2]), arc = this.num(a[5], 360), n = this.int(a[6], Math.max(1, Math.ceil(arc / 90 - 1e-9))); let x = [1, 0, 0], z = [0, 0, 1]; if (a[3]) z = v3.unit(v3.sub(this.kp.get(this.int(a[3])), c)); if (a[4]) x = v3.unit(v3.sub(this.kp.get(this.int(a[4])), c)); else x = v3.unit(v3.sub(x, v3.mul(z, v3.dot(x, z)))); if (!v3.len(x)) x = v3.perp(z); const y = v3.cross(z, x), at1 = (t) => v3.add(c, v3.add(v3.mul(x, r * Math.cos(t)), v3.mul(y, r * Math.sin(t)))), w = (arc * Math.PI) / 180, full = arc > 359.999; let k0 = this.addKp(at1(0)); const first = k0; for (let i = 1; i <= n; i++) { const k1 = full && i === n ? first : this.addKp(at1((w * i) / n)); this.arcPts(k0, k1, Array.from({ length: 13 }, (_, j) => at1((w * (i - 1 + j / 12)) / n)), r); k0 = k1; } },
    LDIV() { throw new Skip('Dividing lines is not read.'); }, LGEN() { throw new Skip('Copying lines is not read.'); }, LDELE(a) { for (const i of this.ids('line', a[1], a[2], a[3])) this.line.delete(i); }, LCOMB() { this.say('note', 'Joining lines for meshing is not needed here.'); }, LCCAT() { this.say('note', 'Joining lines for meshing is not needed here.'); }, ACCAT() { this.say('note', 'Joining areas for meshing is not needed here.'); },
    A(a) { const k = a.slice(1).filter(Boolean).map((x) => this.int(x)), ls = k.map((p, i) => this.lineBetween(p, k[(i + 1) % k.length])); this.areaFromLines(ls, k[0]); }, AL(a) { const w = this.word(a[1]); this.areaFromLines(w === 'ALL' ? this.picked('line') : a.slice(1).filter(Boolean).map((x) => Math.abs(this.int(x)))); },
    RECTNG(a) { this.rect(this.num(a[1]), this.num(a[2]), this.num(a[3]), this.num(a[4])); }, PCIRC(a) { this.disc(0, 0, this.num(a[1]), this.num(a[2]), this.num(a[3]), this.num(a[4], 360)); }, BLC4(a) { const [x, y, w, h, d] = [1, 2, 3, 4, 5].map((i) => this.num(a[i])); if (d) this.box(x, x + w, y, y + h, 0, d); else this.rect(x, x + w, y, y + h); }, BLC5(a) { const [x, y, w, h, d] = [1, 2, 3, 4, 5].map((i) => this.num(a[i])); if (d) this.box(x - w / 2, x + w / 2, y - h / 2, y + h / 2, 0, d); else this.rect(x - w / 2, x + w / 2, y - h / 2, y + h / 2); },
    CYL4(a) { const v = [1, 2, 3, 4, 5, 6, 7].map((i) => this.num(a[i])), t2 = a[6] ? v[5] : v[3] + 360; if (v[6]) this.cylinder(v[0], v[1], v[2], v[4], 0, v[6], v[3], t2); else this.disc(v[0], v[1], v[2], v[4], v[3], t2); }, BLOCK(a) { this.box(...[1, 2, 3, 4, 5, 6].map((i) => this.num(a[i]))); }, CYLIND(a) { this.cylinder(0, 0, this.num(a[1]), this.num(a[2]), this.num(a[3]), this.num(a[4]), this.num(a[5]), this.num(a[6], 360)); },
    SPHERE(a) { const r = [this.num(a[1]), this.num(a[2])]; if (Math.abs(this.num(a[4], 360) - this.num(a[3], 0)) < 359.99) throw new Skip('Only whole spheres are read.'); this.addVol({ shape: 'sphere', p: { r: Math.max(...r), ri: Math.min(...r) } }, this.onWp([0, 0, 0])); }, SPH4(a) { const r = [this.num(a[3]), this.num(a[4])]; this.addVol({ shape: 'sphere', p: { r: Math.max(...r), ri: Math.min(...r) } }, this.onWp([this.num(a[1]), this.num(a[2]), 0])); }, CONE(a) { if (Math.abs(this.num(a[6], 360) - this.num(a[5], 0)) < 359.99) throw new Skip('Only whole cones are read.'); const z1 = this.num(a[3]), z2 = this.num(a[4]); this.addVol({ shape: 'cone', p: { r1: this.num(a[z2 > z1 ? 1 : 2]), r2: this.num(a[z2 > z1 ? 2 : 1]), h: Math.abs(z2 - z1) } }, this.onWp([0, 0, Math.min(z1, z2)])); }, CON4(a) { const h = this.num(a[5]); this.addVol({ shape: 'cone', p: { r1: this.num(a[3]), r2: this.num(a[4]), h: Math.abs(h) } }, this.onWp([this.num(a[1]), this.num(a[2]), Math.min(0, h)])); },
    V(a) { const k = a.slice(1).filter(Boolean).map((x) => this.int(x)), p = [...new Set(k)].map((i) => this.kp.get(i)); if (p.some((q) => !q)) throw new Skip('One of these keypoints does not exist.'); const m = p.length / 2; if (!Number.isInteger(m) || m < 3) throw new Skip('Only prisms (6 or 8 points) can be read as a volume.'); const d = v3.sub(p[m], p[0]); for (let i = 0; i < m; i++) if (v3.len(v3.sub(v3.sub(p[m + i], p[i]), d)) > 1e-6 * v3.len(d)) throw new Skip('Only straight prisms can be read; these two ends differ.'); const s = this.addArea(p.slice(0, m)), id = s.area; this.extrude(id, d); this.drop('area', id); },
    VEXT(a) { const d = [this.num(a[4]), this.num(a[5]), this.num(a[6])]; for (const i of this.ids('area', a[1], a[2], a[3])) this.extrude(i, d); }, VOFFST(a) { const i = this.int(a[1]), A = this.area.get(i); if (!A) throw new Skip('There is no area ' + i + '.'); const R = TR.rot(...A.sh.place.r); this.extrude(i, v3.mul([R[2], R[5], R[8]], this.num(a[2]))); },
    VA() { throw new Skip('A volume from its areas is not read; build it as a block or an extruded profile.'); }, VGEN(a) { copyShapes.call(this, 'vol', a); }, AGEN(a) { copyShapes.call(this, 'area', a); }, VSYMM() { throw new Skip('Mirroring volumes is not read.'); }, ARSYM() { throw new Skip('Mirroring areas is not read.'); },
    VDELE(a) { for (const i of this.ids('vol', a[1], a[2], a[3])) this.drop('vol', i); }, ADELE(a) { for (const i of this.ids('area', a[1], a[2], a[3])) if (this.area.get(i).own) this.drop('area', i); },
    ASBA(a) { const A = this.area.get(this.int(a[1])), cs = this.word(a[2]) === 'ALL' ? this.picked('area').filter((i) => i !== this.int(a[1])) : this.ids('area', a[2]); if (!A || !A.own) throw new Skip('There is no flat area ' + a[1] + ' to cut.'); for (const i of cs) { const C = this.area.get(i); if (!C.disc || !C.disc.full || C.disc.ri) throw new Skip('Only full round holes can be cut from an area.'); const q = this.areaMinusDisc(this.area.get(this.lastCut || this.int(a[1])) || A, C); const sh0 = A.sh, up = (p) => v3.add(TR.mv(TR.rot(...sh0.place.r), [p[0], p[1], 0]), sh0.place.t); this.drop('area', i); this.drop('area', this.int(a[1])); const s = this.addArea(q.pts.map(up), q.runs, null); s.spec.p.holes = q.holes.length ? q.holes : null; s.g = null; refreshArea.call(this, s); this.lastCut = s.area; if (cs.length > 1) { A.sh = s; } } this.lastCut = 0; },
    VSBV(a) { boolVol.call(this, 'subtract', this.int(a[1]), this.word(a[2]) === 'ALL' ? this.picked('vol').filter((i) => i !== this.int(a[1])) : this.ids('vol', a[2])); }, VADD(a) { const l = this.word(a[1]) === 'ALL' ? this.picked('vol') : a.slice(1).filter(Boolean).map((x) => this.int(x)); boolVol.call(this, 'union', l[0], l.slice(1)); }, VINV(a) { const l = this.word(a[1]) === 'ALL' ? this.picked('vol') : a.slice(1).filter(Boolean).map((x) => this.int(x)); boolVol.call(this, 'intersect', l[0], l.slice(1)); },
    VGLUE() { this.glued = true; this.say('changed', 'Glued volumes stay separate parts, joined with bonded contact.'); }, VOVLAP() { this.glued = true; this.say('changed', 'Overlapping volumes are not split; parts that touch are joined with bonded contact.'); }, AGLUE() { this.glued = true; this.say('changed', 'Glued areas stay separate parts, joined with bonded contact.'); }, AOVLAP() { this.glued = true; this.say('changed', 'Overlapping areas are not split; parts that touch are joined with bonded contact.'); }, AADD() { throw new Skip('Joining areas is not read; draw one outline instead.'); }, VSBW() { throw new Skip('Cutting volumes for meshing is not needed; the whole volume is kept.'); }, ASBW() { throw new Skip('Cutting areas for meshing is not needed; the whole area is kept.'); }, VSBA() { throw new Skip('Cutting volumes for meshing is not needed; the whole volume is kept.'); }, LSBL() { throw new Skip('Cutting lines is not read.'); }, LOVLAP() { throw new Skip('Cutting lines is not read.'); }, BTOL() {}, BOPTN() {},

    /* ---- meshing ---- */
    ESIZE(a) { this.esize = this.num(a[1]); this.ediv = this.int(a[2], 0); }, AESIZE(a) { if (this.word(a[1]) === 'ALL') this.esize = this.num(a[2]); else this.say('changed', 'The size for single areas is not kept.'); }, LESIZE(a) { const w = this.word(a[1]), size = this.num(a[2]), div = Math.abs(this.int(a[4], 0)); if (this.num(a[5], 0) && this.num(a[5]) !== 1) this.say('changed', 'Uneven spacing along lines is not kept.'); for (const l of w === 'ALL' ? this.picked('line') : this.ids('line', a[1])) this.line.get(l).div = { size, div }; }, KESIZE() { this.say('changed', 'Mesh sizes at points are not kept.'); }, MSHAPE(a) { const w = this.word(a[1]); this.meshShape = w === '1' ? 'tet' : w === '0' ? 'hex' : null; }, MSHKEY() {}, VSWEEP(a) { this.meshShape = 'hex'; H.VMESH.call(this, a); }, AMAP(a) { H.AMESH.call(this, a); }, ACLEAR() { throw new Skip('A mesh can’t be taken off again.'); }, VCLEAR() { throw new Skip('A mesh can’t be taken off again.'); },
    VATT(a) { for (const i of this.picked('vol')) this.vol.get(i).sh.at = attrs(this, a); }, AATT(a) { for (const i of this.picked('area')) { const A = this.area.get(i); if (A.own) A.sh.at = attrs(this, a); } }, LATT(a) { for (const i of this.picked('line')) { const l = this.line.get(i); l.at = { mat: this.int(a[1], 1), real: this.int(a[2], 1), type: this.int(a[3], 1), sec: this.int(a[7], 1) }; if (a[5]) l.up = this.kp.get(this.int(a[5])); } }, KATT() { throw new Skip('Attributes of keypoints are not used.'); },
    VMESH(a) { for (const i of this.ids('vol', a[1], a[2], a[3])) this.meshShapeNow(this.vol.get(i).sh); }, AMESH(a) { for (const i of this.ids('area', a[1], a[2], a[3])) { const A = this.area.get(i); if (A.own) this.meshShapeNow(A.sh); else throw new Skip('Only the area of a solid is meshed here; mesh the volume instead.'); } }, KMESH() { throw new Skip('Masses on keypoints are not read; add a point mass in Cribwork.'); },
    LMESH(a) { // one frame per set of attributes
      const by = new Map(); for (const i of this.ids('line', a[1], a[2], a[3])) { const l = this.line.get(i), at1 = Object.assign({}, this.cur, l.at || {}), k = [at1.type, at1.mat, at1.real, at1.sec, l.up || ''].join(); if (!l.pts) throw new Skip('Line ' + i + ' has no points of its own.'); if (!by.has(k)) by.set(k, { at: at1, up: l.up, ids: [] }); by.get(k).ids.push(i); }
      for (const g of by.values()) {
        const P = [], key = new Map(), M = [], on = []; const pt = (p) => { const s = p.map((x) => Math.round(x * 1e9)).join(); if (!key.has(s)) { key.set(s, P.length + 1); P.push(p); } return key.get(s); };
        for (const i of g.ids) { const l = this.line.get(i), e = []; for (let k = 0; k + 1 < l.pts.length; k++) { e.push(M.length); M.push([pt(l.pts[k]), pt(l.pts[k + 1])]); } on.push([l, e]); }
        const sh = this.addShape({ shape: 'frame', p: { nodes: P, members: M } }, null, 1); sh.lines = g.ids; sh.up = g.up; for (const [l, e] of on) (l.on = l.on || []).push({ sh, edges: e }); const div = this.line.get(g.ids[0]).div; if (div) { sh.div = div; if (div.size) this.esizeKeep = this.esize; } this.meshShapeNow(sh, g.at);
      }
      if (by.size > 1 || this.shapes.filter((s) => s.dim === 1).length > 1) this.glued = true;
    },

    /* ---- conditions and loads ---- */
    D(a) { const labs = [a[2] || 'ALL', ...a.slice(7)].filter(Boolean).flatMap((l) => dofs(this, this.word(l))), v = this.load(a[3]); this.setD(this.ids('node', a[1], a[5], a[6]), labs, v); }, DDELE(a) { const l = this.word(a[2] || 'ALL'), labs = l === 'ALL' ? [...DOF, 'TEMP'] : dofs(this, l); for (const i of this.ids('node', a[1], a[3], a[4])) { const q = Object.assign({}, this.d.get(i)); labs.forEach((k) => delete q[k]); this.d.set(i, q); } }, DSYM(a) { const s = this.word(a[1]), c = 'XYZ'.indexOf(this.word(a[2])); if (this.int(a[3], 0)) throw new Skip('Symmetry in turned axes is not read.'); const nor = DOF[c], other = [0, 1, 2].filter((k) => k !== c); this.setD(this.picked('node'), s.startsWith('ASYM') ? [DOF[other[0]], DOF[other[1]], DOF[3 + c]] : [nor, DOF[3 + other[0]], DOF[3 + other[1]]], 0); }, DCUM() {}, FCUM() {}, SFCUM() {}, BFCUM() {},
    F(a) { const l = this.word(a[2]), v = this.load(a[3]); if (!(l in FORCES)) throw new Skip('A load of type “' + l + '” has no counterpart here.'); if (a[4] && this.num(a[4])) this.say('changed', 'The imaginary part of this load is not kept.'); for (const i of this.ids('node', a[1], a[5], a[6])) this.f.set(i, Object.assign({}, this.f.get(i), { [l]: v })); }, FDELE(a) { const l = this.word(a[2] || 'ALL'); for (const i of this.ids('node', a[1], a[3], a[4])) { if (l === 'ALL') this.f.delete(i); else { const q = Object.assign({}, this.f.get(i)); delete q[l]; this.f.set(i, q); } } },
    SF(a) { const lab = loadLab(this.word(a[2])), ids = this.ids('node', a[1]), v = this.load(a[3]), v2 = a[4] ? this.load(a[4]) : 0; let n = 0; for (const [e, s, sh] of this.sides(ids)) { this.setSf(e, s, lab, { v: sh && lab === 'PRES' && typeof v === 'number' ? -v : v, v2, grad: this.grad }); n++; } for (const c of this.covered(ids)) if (c.kind === 'face' || (c.kind === 'edge' && c.sh.dim === 2)) { this.geo.sf.push({ sh: c.sh, kind: c.kind, ids: c.ids, lab, v, v2, grad: this.grad }); n++; } if (!n) throw new Skip('No whole face or edge is covered by the selected nodes.'); },
    SFE(a) { const lab = loadLab(this.word(a[3])), key = this.int(a[2]), kv = this.int(a[4], 0), vals = [5, 6, 7, 8].map((i) => (a[i] ? this.load(a[i]) : null)), v = vals[0] == null ? 0 : vals[0]; if (vals.slice(1).some((x) => x != null && x !== v)) this.say('changed', 'A pressure that differs between the corners of an element is replaced by its value at the first one.'); const el = this.word(a[1]) === 'ALL' ? this.picked('elem') : this.ids('elem', a[1]); let miss = 0; for (const i of el) { const s = this.sideOf(this.elem.get(i), key); if (s == null) { miss++; continue; } const e = s[2] || i, q = ((this.sf.get(e) || {})[s[0]] || {})[lab] || { v: 0, v2: 0 }; this.setSf(e, s[0], lab, kv === 2 ? Object.assign({}, q, { v2: v }) : { v: typeof v === 'number' ? v * s[1] : v, v2: q.v2 || 0 }); } if (miss) throw new Skip(miss === el.length ? 'These elements have no face ' + key + ' to load here.' : miss + ' of these elements have no face ' + key + '.'); },
    SFBEAM(a) { const lab = this.word(a[3]); if (lab !== 'PRES') throw new Skip('Only pressures on beams are read.'); const v = this.load(a[4]), w = a[5] ? this.load(a[5]) : v; if (w !== v) this.say('changed', 'A line load that changes along the beam is replaced by its value at the first end.'); if (a[6] || a[7]) this.say('changed', 'The load covers the whole element here.'); for (const i of this.word(a[1]) === 'ALL' ? this.picked('elem') : this.ids('elem', a[1])) this.sfb.set(i, Object.assign({}, this.sfb.get(i), { [this.int(a[2], 1)]: v })); }, SFDELE() { this.sf = new Map(); this.geo.sf = []; }, SFEDELE() { this.sf = new Map(); }, SFGRAD(a) { if (a.length < 3 || !a[1]) { this.grad = null; return; } if (this.int(a[2], 0)) throw new Skip('A pressure slope in turned axes is not read.'); this.grad = { k: 'XYZ'.indexOf(this.word(a[3])), z: this.num(a[4]), s: this.num(a[5]) }; }, SFFUN() { throw new Skip('A pressure per node from an array is not read.'); },
    BF(a) { const l = this.word(a[2]), v = this.load(a[3]); if (l === 'HGEN') { for (const i of this.ids('node', a[1])) this.bf.set(i, Object.assign({}, this.bf.get(i), { HGEN: v })); return; } if (l !== 'TEMP') throw new Skip('A body load of type “' + l + '” has no counterpart here.'); for (const i of this.ids('node', a[1])) this.bf.set(i, Object.assign({}, this.bf.get(i), { TEMP: v })); }, BFE(a) { const l = this.word(a[2]), v = this.load(a[4]); if (l !== 'TEMP' && l !== 'HGEN') throw new Skip('A body load of type “' + l + '” has no counterpart here.'); for (const i of this.ids('elem', a[1])) this.bfe.set(i, Object.assign({}, this.bfe.get(i), { [l]: v })); }, BFUNIF(a) { if (this.word(a[1]) !== 'TEMP') throw new Skip('Only an even temperature is read.'); this.tunif = this.num(a[2]); }, TUNIF(a) { this.tunif = this.num(a[1]); }, BFDELE() { this.bf = new Map(); }, BFEDELE() { this.bfe = new Map(); }, BFV(a) { this.geo.d.push({ k: 'vol', ids: this.ids('vol', a[1]), lab: this.word(a[2]), v: this.load(a[3]) }); }, BFA() { throw new Skip('Body loads on areas are not read; use the volume.'); },
    DK(a) { const labs = [a[2] || 'ALL', ...a.slice(6)].filter(Boolean).flatMap((l) => dofs(this, this.word(l))); dGeo(this, 'kp', this.ids('kp', a[1]), labs, this.load(a[3])); }, DL(a) { const l = this.word(a[3] || 'ALL'); dGeo(this, 'line', this.ids('line', a[1]), l.startsWith('SYMM') || l.startsWith('ASYM') ? [l.slice(0, 4)] : dofs(this, l), this.load(a[4])); }, DA(a) { const l = this.word(a[2] || 'ALL'); dGeo(this, 'area', this.ids('area', a[1]), l.startsWith('SYMM') || l.startsWith('ASYM') ? [l.slice(0, 4)] : dofs(this, l), this.load(a[3])); }, FK(a) { const l = this.word(a[2]); if (!(l in FORCES)) throw new Skip('A load of type “' + l + '” has no counterpart here.'); for (const id of this.ids('kp', a[1])) { this.geo.f = this.geo.f.filter((q) => !(q.id === id && q.lab === l)); this.geo.f.push({ id, lab: l, v: this.load(a[3]) }); } }, DKDELE(a) { const k = new Set(this.ids('kp', a[1])); this.geo.d = this.geo.d.filter((q) => !(q.k === 'kp' && k.has(q.id))); }, DLDELE(a) { const k = new Set(this.ids('line', a[1])); this.geo.d = this.geo.d.filter((q) => !(q.k === 'line' && k.has(q.id))); }, DADELE(a) { const k = new Set(this.ids('area', a[1])); this.geo.d = this.geo.d.filter((q) => !(q.k === 'area' && k.has(q.id))); }, FKDELE(a) { const k = new Set(this.ids('kp', a[1])); this.geo.f = this.geo.f.filter((q) => !k.has(q.id)); },
    SFA(a) { sfGeo(this, 'area', this.ids('area', a[1]), loadLab(this.word(a[3])), this.load(a[4]), a[5] ? this.load(a[5]) : 0); }, SFL(a) { sfGeo(this, 'line', this.ids('line', a[1]), loadLab(this.word(a[2])), this.load(a[3]), a[5] ? this.load(a[5]) : 0); if (a[4] && this.word(a[2]).startsWith('PRES') && this.num(a[4]) !== this.num(a[3])) this.say('changed', 'A pressure that changes along the line is replaced by its value at the first end.'); }, SFADELE() { this.geo.sf = this.geo.sf.filter((q) => q.k !== 'area'); }, SFLDELE() { this.geo.sf = this.geo.sf.filter((q) => q.k !== 'line'); }, SBCTRAN() {}, DTRAN() {}, FTRAN() {}, SFTRAN() {}, BFTRAN() {}, LSCLEAR() { this.d = new Map(); this.f = new Map(); this.sf = new Map(); this.sfb = new Map(); this.bf = new Map(); this.bfe = new Map(); this.geo = { d: [], sf: [], f: [] }; this.accel = [0, 0, 0]; this.omega = [0, 0, 0]; },
    ACEL(a) { this.accel = [this.num(a[1]), this.num(a[2]), this.num(a[3])]; }, OMEGA(a) { this.omega = [this.num(a[1]), this.num(a[2]), this.num(a[3])]; }, CMOMEGA() { throw new Skip('Spinning a component about its own axis is not read; add a rotational velocity in Cribwork.'); }, DOMEGA() { throw new Skip('Rotational acceleration is not read; add it in Cribwork.'); }, LDREAD(a) { if (this.word(a[1]) !== 'TEMP') throw new Skip('Only temperatures are carried over from an earlier analysis.'); const r = this.runs.map((x, i) => (x.heat ? i : -1)).filter((i) => i >= 0).pop(); if (r == null) throw new Skip('There is no thermal solution before this to read.'); this.thermalFrom = r; }, IRLF(a) { this.set.inertiaRelief = this.int(a[1]) === 1; }, PSLOAD() { throw new Skip('Bolt pretension is not read; add a bolt pretension in Cribwork.'); }, SLOAD() { throw new Skip('Bolt pretension is not read; add a bolt pretension in Cribwork.'); }, PSMESH() { throw new Skip('Bolt pretension is not read; add a bolt pretension in Cribwork.'); },

    /* ---- analysis settings and solving ---- */
    ANTYPE(a) { const w = this.word(a[1]), t = { 0: 'static', STAT: 'static', 1: 'buckling', BUCK: 'buckling', 2: 'modal', MODA: 'modal', 3: 'harmonic', HARM: 'harmonic', 4: 'transient', TRAN: 'transient', 8: 'spectrum', SPEC: 'spectrum' }[w.slice(0, 4)]; if (this.word(a[2]).startsWith('REST')) throw new Skip('Restarting is not supported.'); if (!t) throw new Skip('The analysis type “' + a[1] + '” is not supported.'); this.an = { type: t, id: ++this.anN }; const keep = this.set.pstres; this.set = { pstres: keep }; if (t === 'spectrum') throw new Skip('Response spectrum input is not read; add a response spectrum analysis in Cribwork.'); },
    MODOPT(a) { this.set.nModes = this.int(a[2], 0) || undefined; this.set.fMin = this.num(a[3], 0); this.set.fMax = this.num(a[4], 0); }, BUCOPT(a) { this.set.nModes = this.int(a[2], 1); }, HARFRQ(a) { this.set.f0 = this.num(a[1]); this.set.f1 = this.num(a[2], this.set.f0); }, HROPT(a) { this.set.method = /^(MSUP|KRYL)/.test(this.word(a[1])) ? 'msup' : 'full'; }, HROUT(a) { if (this.word(a[2]) === 'ON') this.set.spacing = 'cluster'; }, TRNOPT(a) { this.set.method = this.word(a[1]).startsWith('MSUP') ? 'msup' : 'full'; }, LUMPM() { this.say('note', 'Cribwork chooses the mass matrix itself.'); },
    NLGEOM(a) { this.set.large = !['OFF', '0', 'NO'].includes(this.word(a[1])); }, NSUBST(a) { this.set.nsub = [1, 2, 3].map((i) => (a[i] ? this.int(a[i]) : 0)); this.set.deltim = null; }, DELTIM(a) { this.set.deltim = [1, 2, 3].map((i) => (a[i] ? this.num(a[i]) : 0)); this.set.nsub = null; }, AUTOTS(a) { this.set.auto = !['OFF', '0'].includes(this.word(a[1])); }, TIME(a) { this.set.time = this.num(a[1]); }, KBC(a) { this.set.kbc = this.int(a[1]); }, NEQIT(a) { this.set.maxIt = this.int(a[1]); }, CNVTOL(a) { const l = this.word(a[1]), v = this.num(a[3], 0); if (v && l === 'F') this.set.tolF = v; if (v && l === 'U') this.set.tolU = v; }, LNSRCH(a) { this.set.lineSearch = !['OFF', '0'].includes(this.word(a[1])); }, STABILIZE() { this.set.stabil = 1e-4; this.say('changed', 'Stabilization is switched on with Cribwork’s usual amount.'); }, PSTRES(a) { this.set.pstres = this.word(a[1]) !== 'OFF'; }, EQSLV(a) { const w = this.word(a[1]); this.set.solver = /PCG|JCG|ICCG|QMR/.test(w) ? 'iterative' : 'direct'; }, NROPT() {}, TIMINT(a) { if (this.word(a[1]) === 'OFF') { this.set.noInertia = true; this.say('changed', 'A step without inertia is solved as an ordinary step.'); } }, ALPHAD(a) { this.set.alpha = this.num(a[1]); }, BETAD(a) { this.set.beta = this.num(a[1]); }, DMPRAT(a) { this.set.zeta = this.num(a[1]); }, MDAMP() { throw new Skip('Damping per mode is not read; one ratio is used for all modes.'); }, SPOPT() { throw new Skip('Response spectrum input is not read; add a response spectrum analysis in Cribwork.'); }, NCNV() {}, ARCLEN() { throw new Skip('Arc-length control is not available; use small substeps or stabilization.'); }, CUTCONTROL() {},
    SOLVE() { this.runs.push(this.snapshot()); }, LSWRITE(a) { (this.steps = this.steps || new Map()).set(this.int(a[1], (this.steps ? Math.max(0, ...this.steps.keys()) : 0) + 1), this.snapshot()); }, LSSOLVE(a) { if (!this.steps) throw new Skip('No load steps were written.'); const n0 = this.int(a[1], 1), n1 = this.int(a[2], n0), inc = this.int(a[3], 1) || 1; for (let i = n0; i <= n1; i += inc) if (this.steps.has(i)) this.runs.push(Object.assign({}, this.steps.get(i), { post: [] })); }, LSREAD() { throw new Skip('Reading a load step back is not supported.'); }, LSDELE() { this.steps = null; },

    /* ---- results asked for ---- */
    SET(a) { const w = this.word(a[1]); if (w === 'LIST') { if ((this.runs[this.runs.length - 1] || { an: {} }).an.type === 'modal') this.ask({ kind: 'frequencies' }); return; } if (!w || w === 'LAST') { this.setNow = null; return; } if (w === 'FIRST') { this.setNow = 1; return; } if (w === 'NEXT') { this.setNow = (this.setNow || 0) + 1; return; } this.setNow = this.int(a[2] || a[1], 1); if (this.setNow === 1 && (this.runs[this.runs.length - 1] || { an: {} }).an.type === 'static') this.setNow = null; },
    PLNSOL(a) { this.ask({ kind: 'plot', item: this.word(a[1]), comp: this.word(a[2]) }); }, PLESOL(a) { this.ask({ kind: 'plot', item: this.word(a[1]), comp: this.word(a[2]), avg: 'raw' }); }, PLDISP() { this.ask({ kind: 'plot', item: 'U', comp: 'SUM' }); }, PRNSOL(a) { this.ask({ kind: 'plot', item: this.word(a[1]), comp: this.word(a[2]) }); }, PRESOL(a) { this.ask({ kind: 'plot', item: this.word(a[1]), comp: this.word(a[2]), avg: 'raw' }); }, PLVECT(a) { this.ask({ kind: 'plot', item: this.word(a[1]), comp: '' }); }, PRRSOL() { this.ask({ kind: 'reaction' }); }, PRRFOR() { this.ask({ kind: 'reaction' }); }, PRNLD() { this.ask({ kind: 'reaction' }); }, FSUM() { this.ask({ kind: 'reaction' }); }, NFORCE() { this.ask({ kind: 'reaction' }); },
    ETABLE(a) { const it = this.word(a[2]); if (!it || it === 'ERAS' || it === 'REFL') return; if (['SMISC', 'LS', 'NMISC', 'LEPEL', 'LEPTO'].includes(it)) { (this.etab = this.etab || new Map()).set(this.word(a[1]) || it + a[3], { item: it, comp: this.word(a[3]) }); this.ask({ kind: 'member', item: it, comp: this.word(a[3]) }); } else this.ask({ kind: 'plot', item: it, comp: this.word(a[3]), avg: 'elem' }); }, PRETAB() {}, PLETAB() {}, PLLS() { this.ask({ kind: 'member', item: 'SMISC', comp: '1' }); }, SADD() { throw new Skip('Sums of result tables are not read; use a formula result in Cribwork.'); }, SMULT() { throw new Skip('Sums of result tables are not read; use a formula result in Cribwork.'); }, SEXP() { throw new Skip('Sums of result tables are not read; use a formula result in Cribwork.'); }, SSUM() { throw new Skip('Totals of result tables are not read.'); }, NSORT(a) { this.lastSort = [this.word(a[1]), this.word(a[2])]; }, ESORT() { this.lastSort = null; }, ESOL(a) { throw new Skip('A history for one element is not read; ' + (a ? 'use the time history of a point.' : '')); },
    PATH(a) { this.path = { name: this.word(a[1]), pts: [], map: [] }; }, PPATH(a) { if (!this.path) return; const n = a[2] ? this.node.get(this.int(a[2])) : null; this.path.pts[this.int(a[1]) - 1] = n || this.toGlobal([this.num(a[3]), this.num(a[4]), this.num(a[5])]); }, LPATH(a) { this.path = { name: '', pts: a.slice(1).filter(Boolean).map((x) => this.node.get(this.int(x))), map: [] }; }, PDEF(a) { if (this.path && this.path.pts.length > 1) this.ask({ kind: 'path', pts: this.path.pts.filter(Boolean), item: this.word(a[2]), comp: this.word(a[3]) }); }, PLPATH() {}, PRPATH() {}, PLPAGM() {}, PRSECT() { if (this.path && this.path.pts.length > 1) this.ask({ kind: 'path', pts: this.path.pts.filter(Boolean), item: 'S', comp: 'EQV', linear: true }); }, PLSECT() { H.PRSECT.call(this); },
    NSOL(a) { this.ask({ kind: 'history', node: this.int(a[2]), item: this.word(a[3]), comp: this.word(a[4]) }); }, RFORCE() { this.ask({ kind: 'reaction' }); }, PLVAR() {}, PRVAR() {}, EXTREME() {}, DERIV() { throw new Skip('Sums of histories are not read.'); }, PROD() { throw new Skip('Sums of histories are not read.'); }, ADD() { throw new Skip('Sums of histories are not read.'); }
  };
  /* names worth abbreviating: the first four letters say which command is meant, unless two share them */
  const SHORT = {}; { const twice = new Set(); for (const h of Object.keys(H)) { if (h.length < 4) continue; const s = h.slice(0, 4); if (SHORT[s] && SHORT[s] !== h) twice.add(s); else SHORT[s] = h; } for (const s of twice) if (!H[s]) SHORT[s] = { SFED: 'SFEDELE', SECD: 'SECDATA', ESEL: 'ESEL', ESLV: 'ESLV' }[s] || SHORT[s]; }
  const MPLAB = Object.fromEntries('EX EY EZ NUXY NUYZ NUXZ PRXY PRYZ PRXZ GXY GYZ GXZ ALPX ALPY ALPZ CTEX CTEY CTEZ REFT DENS KXX KYY KZZ C MU DAMP BETD DMPR DMPS HF EMIS ALPD ENTH'.split(' ').map((k) => [k, 1]));
  const TBLAB = new Set('BISO MISO BKIN KINH MKIN PLAS HYPE ELAS MOON SDAM FRIC'.split(' ').concat('PLASTIC', 'HYPER', 'ELASTIC', 'NEO', 'MOONEY', 'CHAB', 'SDAMP'));
  const zxy = ([z, x, y]) => { const c = Math.cos, s = Math.sin, Z = rotZ(z), X = [1, 0, 0, 0, c(x), -s(x), 0, s(x), c(x)], Y = [c(y), 0, s(y), 0, 1, 0, -s(y), 0, c(y)]; return matMul(matMul(Z, X), Y); };
  const frame = (o, x, p) => { if (!o || !x) throw new Skip('A point of this axis system does not exist.'); const X = v3.unit(v3.sub(x, o)), z = v3.unit(v3.cross(X, v3.sub(p || v3.add(o, v3.perp(X)), o))), y = v3.cross(z, X); return [X[0], y[0], z[0], X[1], y[1], z[1], X[2], y[2], z[2]]; };
  const attrs = (d, a) => ({ mat: d.int(a[1], 1), real: d.int(a[2], 1), type: d.int(a[3], 1), sec: d.int(a[5], 1) });
  function refreshArea(sh) { const g = this.gp(sh), n = sh.spec.p.pts.length; for (let e = n; e < g.edges.length; e++) sh.lines.push(this.put('line', { sh, edges: [e], on: [{ sh, edges: [e] }], len: g.edges[e].len, r: g.edges[e].r || 0, mid: midOf(g.edges[e].P) })); const A = this.area.get(sh.area); A.c = g.c; }
  /* a block or extrusion drilled right through, square to one of its sides, stays an extruded profile with editable sizes */
  function drill(d, A, C) {
    const cs = C.sh.spec, as = A.sh.spec; if (cs.shape !== 'cyl' || !['box', 'extrude'].includes(as.shape)) return null;
    const col = (R, k) => [R[k], R[3 + k], R[6 + k]], RA = TR.rot(...A.sh.place.r), a = v3.unit(col(TR.rot(...C.sh.place.r), 2)), up = (p) => v3.add(TR.mv(RA, p), A.sh.place.t); let k = -1; for (let i = 0; i < 3; i++) if (Math.abs(v3.dot(col(RA, i), a)) > 1 - 1e-9 && (as.shape === 'box' || i === 2)) k = i; if (k < 0) return null;
    const n = col(RA, k), t = as.shape === 'box' ? as.p['xyz'[k]] : as.p.h, i = (k + 1) % 3, j = (k + 2) % 3, at1 = (u, v) => { const p = [0, 0, 0]; p[i] = u; p[j] = v; return p; };
    const pts = as.shape === 'box' ? [[0, 0], [as.p['xyz'[i]], 0], [as.p['xyz'[i]], as.p['xyz'[j]]], [0, as.p['xyz'[j]]]].map(([u, v]) => up(at1(u, v))) : as.p.pts.map((p) => up([p[0], p[1], 0])), z0 = v3.dot(pts[0], n), e0 = v3.dot(C.sh.place.t, n), e1 = e0 + cs.p.h * v3.dot(a, n), eps = 1e-6 * t;
    if (Math.min(e0, e1) > z0 + eps || Math.max(e0, e1) < z0 + t - eps) return null;
    const old = as.shape === 'extrude' ? (as.p.holes || []).map((h) => [up([h[0], h[1], 0]), h[2]]) : [];
    const one = d.addArea(pts), R1 = TR.rot(...one.place.r), flat = (p) => { const q = v3.sub(p, one.place.t); return [v3.dot(q, col(R1, 0)), v3.dot(q, col(R1, 1))]; };
    one.spec.p.holes = old.map(([c, r]) => [...flat(c), r]);
    let q; try { q = d.areaMinusDisc(d.area.get(one.area), { c3: v3.add(C.sh.place.t, v3.mul(n, z0 - e0)), disc: { r: cs.p.r } }); } finally { d.drop('area', one.area); }
    const two = d.addArea(q.pts.map((p) => v3.add(TR.mv(R1, [p[0], p[1], 0]), one.place.t)), q.runs, null); two.spec.p.holes = q.holes.length ? q.holes : null; two.g = null;
    const id = two.area, v = d.extrude(id, v3.mul(n, t)); d.drop('area', id); return v;
  }
  function boolVol(op, id, others) {
    let A = this.vol.get(id); if (!A) throw new Skip('There is no volume ' + id + '.'); if (!others.length) throw new Skip('There is no second volume to use.');
    const at1 = A.sh.at;
    for (const i of others) {
      const C = this.vol.get(i), v = op === 'subtract' ? drill(this, A, C) : null;
      if (v) { this.drop('vol', i); this.drop('vol', id); id = v.vol; A = this.vol.get(id); v.at = at1; continue; }
      if (!TR.geom.boolean) throw new Skip(op === 'subtract' ? 'Only round holes that go right through a block or profile, square to a side, can be cut.' : 'Joining and intersecting volumes is not read.');
      const g = Object.assign({}, TR.geom.boolean(op, this.gp(A.sh), this.gp(C.sh)), { prim: null, place: null }); this.drop('vol', i); this.drop('vol', id); const sh = this.addVol({ gpart: g }, null); sh.at = at1; id = sh.vol; A = this.vol.get(id); this.say('changed', 'The result of this cut is kept as a finished body; its sizes can’t be edited any more.');
    }
    this.say('changed', 'After a cut the areas have new numbers; loads placed by area number should be checked.');
  }
  function copyShapes(k, a) { const n = this.int(a[1], 1), ids = this.ids(k, a[2], a[3], a[4]), d = [this.num(a[5]), this.num(a[6]), this.num(a[7])], away = this.int(a[10], 0) === 1; for (const i of ids) { const sh = this[k].get(i).sh; if (away) { sh.place.t = v3.add(sh.place.t, d); sh.g = null; if (k === 'area') this.area.get(i).c = this.gp(sh).c; continue; } for (let j = 1; j < n; j++) { const pl = { t: v3.add(sh.place.t, v3.mul(d, j)), r: sh.place.r }; if (k === 'vol') this.addVol(sh.spec, pl, null).at = sh.at; else { const A = this.area.get(i); const s = this.addArea(A.pts.map((p) => v3.add(p, v3.mul(d, j))), A.runs, A.holes); s.at = sh.at; } } } }
  Object.assign(Deck.prototype, {
    matOf(id) { if (!this.mp.has(id)) this.mp.set(id, {}); return this.mp.get(id); },
    edgesOf(l, sh) { const L = this.line.get(l); if (!L) return []; const o = (L.on || []).filter((q) => q.sh === sh).flatMap((q) => q.edges); return L.sh === sh ? o.concat(L.edges || []) : o; },
    lineBetween(i, j, id) { for (const [k, l] of this.line) if (l.k && ((l.k[0] === i && l.k[1] === j) || (l.k[0] === j && l.k[1] === i))) return k; const p = this.kp.get(i), q = this.kp.get(j); if (!p || !q) throw new Skip('Keypoint ' + (p ? j : i) + ' does not exist.'); id = id || this.fresh('line'); this.line.set(id, { k: [i, j], pts: [p, q], len: v3.len(v3.sub(q, p)), r: 0, mid: v3.mul(v3.add(p, q), 0.5), on: [] }); if (this.sel.line) this.sel.line.add(id); return id; },
    arcPts(i, j, pts, r) { const id = this.fresh('line'); let len = 0; for (let k = 1; k < pts.length; k++) len += v3.len(v3.sub(pts[k], pts[k - 1])); this.line.set(id, { k: [i, j], pts, len, r, mid: pts[pts.length >> 1], on: [] }); if (this.sel.line) this.sel.line.add(id); return id; },
    arcLine(i, j, p, q, c, r) { // c shows the side the centre is on; without a radius it is a point the arc passes through
      if (!p || !q || !c) throw new Skip('A keypoint of this arc does not exist.');
      const m = v3.mul(v3.add(p, q), 0.5), u = v3.unit(v3.sub(q, p)), h = v3.len(v3.sub(q, p)) / 2, w = v3.sub(c, m), s = v3.sub(w, v3.mul(u, v3.dot(w, u))), side = v3.unit(s); let cen;
      if (!r) { const A = v3.sub(q, p), B = v3.sub(c, p), n = v3.cross(A, B), n2 = v3.dot(n, n); if (!n2) throw new Skip('These points lie on a straight line.'); cen = v3.add(p, v3.mul(v3.add(v3.mul(v3.cross(n, A), v3.dot(B, B)), v3.mul(v3.cross(B, n), v3.dot(A, A))), 1 / (2 * n2))); r = v3.len(v3.sub(p, cen)); } else { const d = Math.sqrt(Math.max(0, r * r - h * h)); cen = v3.add(m, v3.mul(side, r > 0 ? d : -d)); r = Math.abs(r); }
      const a = v3.unit(v3.sub(p, cen)), b = v3.unit(v3.sub(q, cen)), t = Math.acos(Math.max(-1, Math.min(1, v3.dot(a, b)))), y = v3.unit(v3.sub(b, v3.mul(a, v3.dot(a, b)))), n = Math.max(4, Math.ceil(t / ((3.75 * Math.PI) / 180)));
      return this.arcPts(i, j, Array.from({ length: n + 1 }, (_, k) => v3.add(cen, v3.add(v3.mul(a, r * Math.cos((t * k) / n)), v3.mul(y, r * Math.sin((t * k) / n))))), r);
    },
    areaFromLines(ids) { // follows the lines end to end; closed loops inside the first become holes when they are circles
      const left = ids.map((i) => { const l = this.line.get(i); if (!l || !l.pts) throw new Skip('Line ' + i + ' can’t be used for an area.'); return { i, l }; }), loops = [];
      while (left.length) { const a = left.shift(), run = [{ i: a.i, p: a.l.pts }]; let end = a.l.k[1]; const start = a.l.k[0]; while (end !== start) { const k = left.findIndex((q) => q.l.k.includes(end)); if (k < 0) throw new Skip('These lines don’t close.'); const b = left.splice(k, 1)[0], fwd = b.l.k[0] === end; run.push({ i: b.i, p: fwd ? b.l.pts : b.l.pts.slice().reverse() }); end = b.l.k[fwd ? 1 : 0]; } loops.push(run); }
      const [o, ...inner] = loops, holes = inner.map((r) => { const all = r.flatMap((q) => q.p.slice(0, -1)), c = [0, 1, 2].map((k) => all.reduce((s, p) => s + p[k], 0) / all.length), d = all.map((p) => v3.len(v3.sub(p, c))); if (Math.max(...d) - Math.min(...d) > 1e-3 * d[0]) throw new Skip('Only round openings can be read inside an area.'); return [c[0], c[1], d[0]]; });
      return this.addArea(o.flatMap((q) => q.p.slice(0, -1)), o.map((q) => [q.p.length - 1, q.i]), holes);
    },
    nodesOf(k, a, field) { const o = new Set(), all = this.word(a[2]) === '1'; for (const i of this.picked(k)) { const E = this[k].get(i), list = k === 'line' ? (E.sh ? [{ sh: E.sh, edges: E.edges }] : []).concat(E.on || []) : [{ sh: E.sh, faces: E.faces }]; for (const q of list) { if (!q.sh.meshed) continue; if (k === 'vol') { for (const [n, v] of this.vnode) if (v.sh === q.sh) o.add(n); continue; } for (const e of q.faces || q.edges) { const l = q.sh[field][e]; if (all) l.forEach((n) => o.add(n)); else { const rim = new Set(field === 'F' ? this.gp(q.sh).faces[e].edges.flatMap((x) => q.sh.E[x]) : (this.gp(q.sh).edges[e].vs || []).flatMap((x) => q.sh.V[x])); l.forEach((n) => { if (!rim.has(n)) o.add(n); }); } } } } this.choose('node', this.word(a[1]) || 'S', o); }
  });

  /* *GET: what the deck itself knows. Results are only known after solving, so those values stay open. */
  function get(a) {
    const name = a[1].toUpperCase(), ent = this.word(a[2]), it = this.word(a[4]), c = this.word(a[5]); let v;
    const map = { NODE: 'node', ELEM: 'elem', KP: 'kp', LINE: 'line', AREA: 'area', VOLU: 'vol' }[ent], num = a[3] ? this.num(a[3]) : 0;
    const put = (x) => { const m = /^(\w+)\((.*)\)$/.exec(name); if (m) { const p = this.par.get(m[1]); if (p instanceof Arr) { p.set(cut(m[2]).map((q) => this.num(q)), x); return; } } this.par.set(name, x); };
    if (map) {
      const l = () => this.picked(map), P = map === 'node' ? this.node : this.kp, sort = (k, f) => { const x = l().map((i) => (map === 'elem' ? this.centroid(this.elem.get(i)) : map === 'node' || map === 'kp' ? this.toLocal(P.get(i)) : this[map].get(i).c || this[map].get(i).mid)['XYZ'.indexOf(k)]); return x.reduce((p, q) => f(p, q)); };
      if (it === 'COUNT') v = l().length; else if (it === 'NUM' && (c === 'MAX' || c === 'MIN')) v = l().length ? l().reduce((p, q) => Math[c.toLowerCase()](p, q)) : 0; else if (it === 'NUM' && c === 'MAXD') v = this.top(map); else if (it === 'MXLOC' || it === 'MNLOC') v = sort(c, it === 'MXLOC' ? Math.max : Math.min);
      else if (it === 'LOC' && P && P.has(num)) v = this.toLocal(P.get(num))['XYZ'.indexOf(c)]; else if (it === 'CENT' && map === 'elem') v = this.centroid(this.elem.get(num))['XYZ'.indexOf(c)]; else if (it === 'NXTH') v = this.next(map, num); else if (it === 'NXTL') v = Math.max(0, ...l().filter((x) => x < num)); else if (it === 'LENG' && map === 'line') v = this.line.get(num).len; else if (it === 'ATTR') v = (map === 'elem' ? this.elem.get(num) : (this[map].get(num).sh || {}).at || {})[c.toLowerCase().slice(0, 4)] || 0; else if (it === 'AREA' && map === 'area') { const A = this.area.get(num); v = A.faces.reduce((s, f) => s + this.gp(A.sh).faces[f].area, 0); } else if (it === 'VOLU' && map === 'vol') v = this.gp(this.vol.get(num).sh).vol;
    }
    if (ent === 'ACTIVE') v = it === 'CSYS' ? this.csys : it === 'MAT' ? this.cur.mat : 0;
    if (ent === 'PARM') v = this.par.size;
    if (v !== undefined) return put(v);
    if (this.runs.length && (map || ['MODE', 'FSUM', 'SORT', 'PLNSOL', 'SSUM', 'ACTIVE', 'SECR', 'PATH', 'VARI', 'PRNSOL'].includes(ent))) { put(NaN); const p = ent === 'NODE' && num ? this.node.get(num) : null; if (ent === 'MODE') this.ask({ kind: 'value', name, mode: num, item: 'FREQ' }); else if (p) this.ask({ kind: 'value', name, p, item: it, comp: c }); else if (ent === 'FSUM') this.ask({ kind: 'reaction', name }); else this.ask({ kind: 'value', name, item: this.lastSort ? this.lastSort[0] : '', comp: this.lastSort ? this.lastSort[1] : '', ext: c === 'MIN' ? 'min' : 'max' }); return; }
    put(0); throw new Skip('*GET can’t find “' + [ent, it, c].filter(Boolean).join(' ') + '”; 0 was used.');
  }

  /* =====================================================================================
     From what the deck built to a Cribwork project
     ===================================================================================== */
  const TETMID = [[0, 1], [1, 2], [2, 0], [0, 3], [1, 3], [2, 3]];
  Object.assign(Deck.prototype, {
    pos(i) { return i < 0 ? this.extra[-i - 1] : this.node.get(i); },
    between(w) { // a node the deck doesn't have: the middle of a side, or the centre of a shell that is split
      this.extra = this.extra || []; this.extraAt = this.extraAt || new Map(); const k = w.map((q) => q[0]).sort((a, b) => a - b).join(), had = this.extraAt.get(k); if (had) return had;
      const p = [0, 0, 0]; for (const [i, f] of w) { const q = this.pos(i); for (let c = 0; c < 3; c++) p[c] += f * q[c]; } this.extra.push(p); const id = -this.extra.length; this.extraAt.set(k, id); return id;
    },
    /* an element as one or more of ours: [{type, n, sides: deck face number -> our side}] */
    shapeOf(e) {
      const t = this.et.get(e.type), num = t ? t.num : 0;
      if (e.q && e.qn === e.n && e.qt === num) return e.q;
      e.qn = e.n; e.qt = num; e.q = [];
      const cls = (ET[num] || [])[0]; if (!cls || e.n.some((i) => i && !this.node.has(i))) return e.q;
      const P = (i) => this.pos(i), vol = (a, b, c, d) => v3.dot(v3.cross(v3.sub(P(b), P(a)), v3.sub(P(c), P(a))), v3.sub(P(d), P(a))), mid = (m, a, b) => m || this.between([[a, 0.5], [b, 0.5]]);
      const n = e.n; let r = null;
      if (cls === 'solid') {
        const tet = [92, 187, 87, 98, 148, 227, 285, 291].includes(num) || n.length === 4 || n.length === 10;
        if (tet) { let c = n.slice(0, 4), m = n.length >= 10 ? n.slice(4, 10) : null, sides = [0, 1, 2, 3]; if (vol(...c) < 0) { c = [c[0], c[2], c[1], c[3]]; if (m) m = [m[2], m[1], m[0], m[3], m[5], m[4]]; sides = [0, 3, 2, 1]; } r = { type: m && m.some(Boolean) ? 'tet10' : 'tet4', n: m && m.some(Boolean) ? c.concat(TETMID.map(([a, b], i) => mid(m[i], c[a], c[b]))) : c, sides }; } else {
          const c = n.slice(0, 8), M = n.length > 8 ? n.slice(8, 20) : null, q = M && M.some(Boolean); while (c.length < 8) c.push(c[c.length - 1]);
          const apex = c[4] === c[5] && c[5] === c[6] && c[6] === c[7], m = (i, a, b) => mid(M[i], a, b);
          if (apex && c[2] === c[3]) { const k = [c[0], c[1], c[2], c[4]]; r = { type: q ? 'tet10' : 'tet4', n: q ? k.concat([m(0, k[0], k[1]), m(1, k[1], k[2]), m(3, k[2], k[0]), m(8, k[0], k[3]), m(9, k[1], k[3]), m(10, k[2], k[3])]) : k, sides: [0, 1, 2, null, 3] }; } else if (apex) { const k = c.slice(0, 5); r = { type: q ? 'pyr13' : 'pyr5', n: q ? k.concat([m(0, k[0], k[1]), m(1, k[1], k[2]), m(2, k[2], k[3]), m(3, k[3], k[0]), m(8, k[0], k[4]), m(9, k[1], k[4]), m(10, k[2], k[4]), m(11, k[3], k[4])]) : k, sides: SFACE.pyr }; } else if (c[2] === c[3] && c[6] === c[7]) { const k = [c[0], c[1], c[2], c[4], c[5], c[6]]; r = { type: q ? 'wedge15' : 'wedge6', n: q ? k.concat([m(0, k[0], k[1]), m(1, k[1], k[2]), m(3, k[2], k[0]), m(4, k[3], k[4]), m(5, k[4], k[5]), m(7, k[5], k[3]), m(8, k[0], k[3]), m(9, k[1], k[4]), m(10, k[2], k[5])]) : k, sides: SFACE.wedge }; if (vol(k[0], k[1], k[2], k[3]) < 0) r = flipWedge(r); } else if (new Set(c).size === 8) { r = { type: q ? 'hex20' : 'hex8', n: q ? c.concat(TR.ET.hex20.edges.map(([a, b], i) => m(i, c[a], c[b]))) : c, sides: SFACE.hex }; if (vol(c[0], c[1], c[3], c[4]) < 0) r = flipHex(r); }
        }
      } else if (cls === 'plane') {
        const tri = n[2] === n[3] || n.length === 3 || num === 2 || num === 35, c = tri ? n.slice(0, 3) : n.slice(0, 4); let M = num === 2 || num === 35 ? n.slice(3, 6) : n.length > 4 ? (tri ? [n[4], n[5], n[7]] : n.slice(4, 8)) : null; if (M && !M.some(Boolean)) M = null;
        const A = v3.cross(v3.sub(P(c[1]), P(c[0])), v3.sub(P(c[2]), P(c[0])))[2]; let sides = tri ? (num === 2 || num === 35 ? [0, 1, 2] : SFACE.tri) : SFACE.quad, k = c, m = M;
        if (A < 0) { const L = c.length; k = [c[0], ...c.slice(1).reverse()]; if (M) m = M.slice().reverse(); sides = sides.map((s) => (s == null ? null : L - 1 - s)); }
        const L = k.length; r = { type: (tri ? (m ? 'tri6' : 'tri3') : m ? 'quad8' : 'quad4'), n: m ? k.concat(k.map((x, i) => mid(m[i], x, k[(i + 1) % L]))) : k, sides };
      } else if (cls === 'shell') {
        const c = n[2] === n[3] || n.length === 3 ? n.slice(0, 3) : n.slice(0, 4), L = c.length, M = n.length >= 8 ? (L === 3 ? [n[4], n[5], n[7]] : n.slice(4, 8)) : null;
        if (!M || !M.some(Boolean)) r = { type: L === 3 ? 'shl3' : 'shl4', n: c }; else { const m = c.map((x, i) => mid(M[i], x, c[(i + 1) % L])); if (L === 3) { e.q = [[c[0], m[0], m[2]], [m[0], c[1], m[1]], [m[2], m[1], c[2]], [m[0], m[1], m[2]]].map((x) => ({ type: 'shl3', n: x })); return e.q; } const o = this.between([...c.map((x) => [x, -0.25]), ...m.map((x) => [x, 0.5])]); e.q = c.map((x, i) => ({ type: 'shl4', n: [x, m[i], o, m[(i + 3) % 4]] })); return e.q; }
      } else if (['beam', 'beam2d', 'pipe', 'link', 'link2d'].includes(cls)) { if (n[0] === n[1]) return e.q; if ((num === 189 || num === 289) && n[2]) { e.q = [{ type: 'beam2', n: [n[0], n[2]] }, { type: 'beam2', n: [n[2], n[1]] }]; return e.q; } r = { type: 'beam2', n: [n[0], n[1]] }; }
      if (r) e.q = [r];
      return e.q;
    },
    /* deck face number -> [our side, sign, element underneath] */
    sideOf(e, key) {
      const t = this.et.get(e.type), cls = t && (ET[t.num] || [])[0];
      if (cls === 'surf') { if (key !== 1) return null; if (!this.under || this.under.size0 !== this.elem.size) { this.under = new Map(); this.under.size0 = this.elem.size; for (const [i, x] of this.elem) { const q = this.shapeOf(x)[0]; if (!q || TR.ET[q.type].dim < 2 || TR.ET[q.type].shell) continue; const E = TR.ET[q.type]; E.faces.forEach((f, s) => { const nc = E.dim === 2 ? 2 : E.order === 2 ? f.length / 2 : f.length; this.under.set(f.slice(0, nc).map((k) => q.n[k]).sort((a, b) => a - b).join(), [s, 1, i]); }); } } const nc = t.num === 151 || t.num === 153 ? 2 : 4; return this.under.get([...new Set(e.n.slice(0, nc))].sort((a, b) => a - b).join()) || null; }
      const q = this.shapeOf(e)[0]; if (!q) return null; if (TR.ET[q.type].shell) return key === 1 ? [0, -1] : key === 2 ? [0, 1] : null;
      const s = q.sides && q.sides[key - 1]; return s == null ? null : [s, 1];
    }
  });
  const flipHex = (r) => ({ type: r.type, n: [4, 5, 6, 7, 0, 1, 2, 3, ...(r.n.length > 8 ? [12, 13, 14, 15, 8, 9, 10, 11, 16, 17, 18, 19] : [])].map((i) => r.n[i]), sides: r.sides.map((s) => (s === 0 ? 1 : s === 1 ? 0 : s)) });
  const flipWedge = (r) => ({ type: r.type, n: [3, 4, 5, 0, 1, 2, ...(r.n.length > 6 ? [9, 10, 11, 6, 7, 8, 12, 13, 14] : [])].map((i) => r.n[i]), sides: r.sides.map((s) => (s === 0 ? 1 : s === 1 ? 0 : s)) });

  /* ---- which units the numbers are in ---- */
  const SYS = { m: { L: 1, F: 1, f: 0, name: 'metres, newtons and pascals' }, mm: { L: 1e-3, F: 1, f: 0, name: 'millimetres, newtons and megapascals' }, in: { L: 0.0254, F: 4.4482216152605, f: 1, name: 'inches, pounds of force and psi' }, ft: { L: 0.3048, F: 4.4482216152605, f: 1, name: 'feet, pounds of force and pounds per square foot' }, cgs: { L: 0.01, F: 1e-5, f: 0, doc: 'mm', name: 'centimetres, grams and seconds' }, um: { L: 1e-6, F: 1e-6, f: 0, doc: 'mm', name: 'micrometres, kilograms and seconds' } };
  function guessUnits(d) {
    const w = { SI: 'm', MKS: 'm', MPA: 'mm', BIN: 'in', BFT: 'ft', CGS: 'cgs', UMKS: 'um' }[d.unitsWord]; if (d.opt.units && SYS[d.opt.units]) return [d.opt.units, 'as you chose'];
    if (w) return [w, 'from its /UNITS line'];
    let E = 0, rho = 0; for (const m of d.mp.values()) { const v = first(m.EX); if (v) E = Math.max(E, v); if (m.DENS) rho = Math.max(rho, first(m.DENS)); }
    if (rho > 0) { if (rho > 90) return ['m', 'guessed from the density']; if (rho < 5e-8 && rho > 1e-11) return ['mm', 'guessed from the density']; if (rho < 5e-3 && rho > 2e-5) return ['in', 'guessed from the density']; }
    if (E >= 3e9) return ['m', 'guessed from the stiffness']; if (E >= 9e5 && E < 9e7) return ['in', 'guessed from the stiffness']; if (E >= 1 && E < 9e5) return ['mm', 'guessed from the stiffness'];
    return ['m', 'guessed'];
  }
  const first = (v) => (v == null ? 0 : typeof v === 'number' ? v : v.tab ? v.tab.find((x) => x != null) || 0 : v.poly[0]);
  const keyOf = (ids) => { let a = 5381, b = 0x811c9dc5; for (const i of ids) { a = (Math.imul(a, 33) + i) | 0; b = Math.imul(b ^ i, 16777619); } return ids.length + ':' + (a >>> 0).toString(36) + (b >>> 0).toString(36); };

  /* units, scaling and materials, shared by both ways of building a project */
  Deck.prototype.toolkit = function () {
    const me = this, [sys, how] = guessUnits(this), Un = SYS[sys], L = Un.L, F = Un.F, P = F / (L * L), kT = Un.f ? 1 / 1.8 : 1;
    const heatAny = this.runs.some((r) => r.heat) || this.isHeat(), W = this.btu ? 1055.05585 : F * L; // watts per unit of heat flow
    const off0 = this.toffst != null ? this.toffst : Un.f ? 459.67 : 273.15, off = Math.abs(off0 - 273) < 1 ? 273.15 : Math.abs(off0 - 460) < 1 ? 459.67 : off0, T = (v) => (v + off) * kT;
    const note = (level, why, line, text) => { if (!me.issues.some((x) => x.why === why && x.line === (line || 0))) me.issues.push({ line: line || 0, text: text || '', why, level }); };
    const doc = S.newDoc(this.title || this.name.replace(/\.\w+$/, '')); doc.units = Un.doc || sys; doc.materials = [];
    const scale = (v, k) => (v && v.tab ? { tab: v.tab.map(([t, x]) => [t, x * k]) } : v * k), temp = (v) => (v && v.tab ? { tab: v.tab.map(([t, x]) => [t, T(x)]) } : T(v));
    const zero = (v) => (typeof v === 'number' ? v === 0 : v.tab.every((r) => !r[1])), plus = (a, b) => (typeof a === 'number' ? a + b : a);

    /* ---- materials ---- */
    const usedMat = new Set(), matName = (id) => 'mat' + id;
    const prop = (m, l, k) => { const v = m[l]; if (v == null) return undefined; if (typeof v === 'number') return v * k; if (v.tab) { const r = v.tab.map((x, i) => [T(v.T[i] == null ? 0 : v.T[i]), x * k]).filter((x) => !Number.isNaN(x[1])); return r.length === 1 || r.every((x) => x[1] === r[0][1]) ? r[0][1] : { tab: r.sort((a, b) => a[0] - b[0]) }; } note('changed', 'A property given as a formula of temperature is read off at 12 temperatures.'); return { tab: Array.from({ length: 12 }, (_, i) => { const t = -100 + 100 * i; return [T(t), v.poly.reduce((s, c, p) => s + c * Math.pow(t, p), 0) * k]; }) }; };
    const material = (id) => {
      if (usedMat.has(id)) return matName(id); usedMat.add(id);
      const m = this.mp.get(id) || {}, o = Object.assign(S.defaults(S.material), { id: matName(id), name: 'Material ' + id, Sy: 0, Su: 0 });
      const E = prop(m, 'EX', P), nu = prop(m, 'PRXY', 1), nu2 = prop(m, 'NUXY', 1); if (E != null) o.E = E; else if (!heatAny || Object.keys(m).length === 0) note('changed', 'Material ' + id + ' has no stiffness (EX) in the deck; structural steel is used for what is missing.');
      o.nu = nu != null ? nu : nu2 != null ? nu2 : 0.3; if (nu == null && nu2 != null && m.EX != null && m.EY == null) o.nu = nu2; if (typeof o.nu === 'number') o.nu = Math.min(0.4999, o.nu);
      const set = (k, l, f) => { const v = prop(m, l, f); if (v != null) o[k] = v; }; set('rho', 'DENS', F / L ** 4); if (typeof o.rho !== 'number') o.rho = o.rho.tab[0][1]; set('k', 'KXX', W / L / kT); set('cp', 'C', (W * L) / F / kT); set('alpha', m.ALPX != null ? 'ALPX' : 'CTEX', 1 / kT); if (m.ALPX == null && m.CTEX != null) note('changed', 'CTEX (instant expansion) is used as the average one.');
      if (m.DENS == null) o.rho = 1e-9; if (m.DENS == null && this.runs.some((r) => r.an.type !== 'static' || r.accel.some(Boolean) || r.omega.some(Boolean)) && !heatAny) note('changed', 'Material ' + id + ' has no density in the deck, so it has almost no mass.');
      o.Tref = T(m.REFT != null ? m.REFT : this.tref != null ? this.tref : 0); if (m.DMPR != null) o.zetaM = first(m.DMPR);
      if ((m.EY != null && first(m.EY) !== first(m.EX)) || (m.EZ != null && first(m.EZ) !== first(m.EX)) || m.GXY != null) { const g = (l, f, d) => (m[l] != null ? first(m[l]) * f : d), ex = g('EX', P, 0), ey = g('EY', P, ex), ez = g('EZ', P, ex), pr = (a, b, ea, eb, d) => (m['PR' + a] != null ? first(m['PR' + a]) : m['NU' + a] != null ? (first(m['NU' + a]) * ea) / eb : d); if (ex) { const xy = pr('XY', 0, ex, ey, 0.3), yz = pr('YZ', 0, ey, ez, xy), xz = pr('XZ', 0, ex, ez, xy); const iso = ex / (2 * (1 + xy)); if (ey !== ex || ez !== ex || Math.abs(g('GXY', P, iso) - iso) > 1e-3 * iso) o.ortho = [[ex, ey, ez, xy, yz, xz, g('GXY', P, iso), g('GYZ', P, iso), g('GXZ', P, iso)]]; } }
      for (const t of this.tb.get(id) || []) {
        const l = t.lab, d = t.data.map((x) => x || 0), bad = () => note('skipped', 'The material model “' + l + (t.opt ? ', ' + t.opt : '') + '” is not supported.', t.line, t.text), e0 = typeof o.E === 'number' ? o.E : o.E.tab[0][1];
        if (l === 'BISO' || l === 'BKIN' || (l.startsWith('PLAS') && /^B/.test(t.opt))) { o.plastic = 'bilinear'; o.Sy = d[0] * P; o.Et = (d[1] || 0) * P; o.hard = l === 'BKIN' || /KIN/.test(t.opt) ? 'kin' : 'iso'; } else if (['MISO', 'KINH', 'MKIN'].includes(l) || (l.startsWith('PLAS') && /^(MISO|KINH)/.test(t.opt))) { const plastic = l.startsWith('PLAS'), c = t.pts.map(([x, y]) => [plastic ? x : Math.max(0, x - (y * P) / e0), y * P]).filter((q) => q[1] > 0); if (!c.length) { bad(); continue; } if (!(c[0][0] < 1e-9)) c.unshift([0, c[0][1]]); c[0][0] = 0; o.plastic = 'multi'; o.curve = c; o.Sy = c[0][1]; o.hard = l === 'KINH' || l === 'MKIN' || t.opt === 'KINH' ? 'kin' : 'iso'; } else if (l.startsWith('HYPE') || l.startsWith('MOON') || l === 'NEO') {
          const w = t.opt || (l === 'NEO' ? 'NEO' : 'MOON'), n = d.length, put = (h, c, dd) => { o.hyper = h; o.hc = c.map((x) => [x]); o.d1 = dd ? dd / P : 0; };
          if (w.startsWith('NEO')) put('neo', [d[0] * P], d[1]); else if (w.startsWith('MOON') && n <= 3) put('mr2', [d[0] * P, (d[1] || 0) * P], d[2]); else if (w.startsWith('MOON') && (t.npts === 3 || n === 4)) put('mr5', [d[0], d[1], 0, d[2], 0].map((x) => (x || 0) * P), d[3]); else if (w.startsWith('MOON') && n <= 6) put('mr5', [0, 1, 2, 3, 4].map((i) => (d[i] || 0) * P), d[5]); else if (w.startsWith('YEOH')) { const k = t.npts > 0 && t.npts < 4 ? t.npts : n > 4 ? 3 : n > 2 ? 2 : 1; put('yeoh', [0, 1, 2].map((i) => (i < k ? (d[i] || 0) * P : 0)), d[k]); } else if (w.startsWith('OGDE') && n <= 3) put('ogden1', [d[0] * P, d[1]], d[2]); else bad();
        } else if (l.startsWith('ELAS')) {
          if (/^AEL/.test(t.opt)) bad(); else if (/^(OEL|ORTH)/.test(t.opt)) { const q = [0, 1, 2, 6, 7, 8, 3, 4, 5].map((i) => d[i]); o.ortho = [[q[0] * P, q[1] * P, q[2] * P, q[3], q[4], q[5], q[6] * P, q[7] * P, q[8] * P]]; if (typeof o.E === 'number' && m.EX == null) { o.E = q[0] * P; o.nu = q[3]; } } else {
            const rows = t.sets && t.sets.length > 1 ? t.sets.filter((x) => x.data[0]) : []; if (rows.length > 1) { o.E = { tab: rows.map((x) => [T(x.T), x.data[0] * P]).sort((p, q) => p[0] - q[0]) }; o.nu = rows.every((x) => x.data[1] === rows[0].data[1]) ? rows[0].data[1] : { tab: rows.map((x) => [T(x.T), x.data[1]]).sort((p, q) => p[0] - q[0]) }; } else { if (d[0]) o.E = d[0] * P; if (d[1]) o.nu = d[1]; }
          }
        } else if (l.startsWith('SDAM')) { // damping that belongs to the material
          if (/^(STRU|ISTR|)$/.test(t.opt) && d[0]) o.zetaM = d[0] / 2; else if (t.opt.startsWith('DMPR') && d[0]) o.zetaM = d[0]; else if (d[0]) note('skipped', 'Mass or stiffness damping that belongs to one material is not kept; set it in the analysis.', t.line, t.text);
        } else if (l.startsWith('FRIC')) { /* read with the contact that uses it */ } else bad();
      }
      doc.materials.push(o); return o.id;
    };
    return { sys, how, Un, L, F, P, kT, W, T, heatAny, note, doc, scale, temp, zero, plus, material };
  };

  Deck.prototype.build = function () {
    const me = this, { sys, how, Un, L, F, P, kT, T, heatAny, note, doc, scale, temp, zero, material } = this.toolkit(), assets = {};

    /* ---- elements into bodies: one per material, thickness, section and plane type ---- */
    const groups = new Map(), lone = { mass: [], spring: [] }, out = new Map();
    const vert = (e) => { const a = this.pos(e.n[0]), b = this.pos(e.n[1]), x = v3.unit(v3.sub(b, a)); return [x, a]; };
    for (const [id, e] of this.elem) {
      const t = this.et.get(e.type), cls = t ? (ET[t.num] || [])[0] : null;
      const miss = !t ? 'their type ' + e.type + ' is not defined' : !cls ? 'their type has no counterpart here' : ['contact', 'joint'].includes(cls) ? KINDTEXT[cls] : null;
      if (cls === 'mass' || cls === 'spring') { lone[cls].push([id, e, t]); continue; } if (cls === 'none' || cls === 'surf') continue;
      const q = miss ? [] : this.shapeOf(e); if (!q.length) { const w = miss || 'their nodes are missing or fold up'; out.set(w, (out.get(w) || 0) + 1); continue; }
      const re = this.real.get(e.real) || [], sc = this.sec.get(e.sec); let g = { cls, mat: e.mat, heat: !!ET[t.num][1] }, k = [cls, e.mat];
      if (cls === 'plane') { const k3 = t.key[3] || 0; g.flat = k3 === 1 ? 'axi' : k3 === 2 || k3 === 5 ? 'pstrain' : 'pstress'; g.th = (g.flat === 'pstress' && k3 === 3 && re[0] ? re[0] : 1) * L; k.push(g.flat, g.th); } else if (cls === 'shell') { g.th = (sc && sc.layers ? sc.layers.reduce((s, x) => s + x[0], 0) : re[0] || 0) * L; g.off = (sc && sc.off) || 'mid'; k.push(g.th, g.off); if (!g.th) { g.th = L; note('changed', 'Shell elements without a thickness get 1 unit of length.'); } } else if (cls !== 'solid') {
        const [x] = vert(e), S1 = section(cls, t, re, sc, note, L); let up = [0, 0, 1]; const k3 = e.n[2]; g.link = cls === 'link' || cls === 'link2d'; g.two = cls === 'beam2d' || cls === 'link2d';
        if (g.link) up = Math.abs(x[2]) > 0.999 ? [1, 0, 0] : [0, 0, 1]; else if (g.two) up = v3.unit(v3.cross([0, 0, 1], x)); else if (k3 && this.node.has(k3) && ![189, 289, 288, 16].includes(t.num)) up = v3.unit(v3.sub(this.node.get(k3), this.node.get(e.n[0]))); else if (Math.abs(x[2]) > 0.9999) up = [-Math.sign(x[2]), 0, 0];
        if (g.two && Math.abs(up[1]) > 0.02) up = [0, up[1] > 0 ? 1 : -1, 0]; const c = v3.cross(x, up); if (v3.len(c) < 1e-3) up = v3.perp(x); g.up = up.map((v) => Math.round(v * 1e6) / 1e6 + 0); g.sec = S1.sec; g.dims = S1.dims; k.push(S1.sec, S1.dims.join(), g.up.join(), g.link);
      }
      k = k.join('|'); if (!groups.has(k)) groups.set(k, Object.assign(g, { els: [] })); groups.get(k).els.push([id, e, q]);
    }
    for (const [w, n] of out) note('skipped', n + ' element' + (n > 1 ? 's are' : ' is') + ' left out: ' + w + '.');
    if (!this.elem.size && !this.shapes.some((s) => s.meshed) && this.shapes.length) { this.shapes.forEach((s) => { if (s.dim === 3 || !this.shapes.some((q) => q.dim === 3)) { s.meshed = 1; s.at = s.at || this.cur; } }); note('changed', 'Nothing is meshed in the deck; all its shapes are kept.'); }

    const bodies = [], where = new Map(), elAt = new Map(), CLS = { solid: 'Solid', plane: 'Plane part', shell: 'Shell', beam: 'Beam', beam2d: 'Beam', pipe: 'Pipe', link: 'Truss', link2d: 'Truss' };
    for (const g of groups.values()) {
      const idx = new Map(), X = [], ids = [], blk = new Map(), bi = bodies.length, loc = (i) => { let q = idx.get(i); if (q === undefined) { q = ids.length; idx.set(i, q); ids.push(i); const p = this.pos(i); X.push(p[0] * L, p[1] * L, p[2] * L); if (!where.has(i)) where.set(i, []); where.get(i).push(bi); } return q; };
      for (const [id, , q] of g.els) for (const r of q) { if (!blk.has(r.type)) blk.set(r.type, { type: r.type, conn: [], own: [] }); const b = blk.get(r.type); b.own.push(id); for (const i of r.n) b.conn.push(loc(i)); }
      let e0 = 0; for (const b of blk.values()) { b.own.forEach((id, i) => { if (!elAt.has(id)) elAt.set(id, []); elAt.get(id).push([bi, e0 + i]); }); e0 += b.own.length; }
      const same = [...groups.values()].filter((q) => q.cls === g.cls).length, part = S.newPart(g.cls === 'solid' ? 'solid' : g.cls === 'plane' || g.cls === 'shell' ? 'surface' : 'line', { type: 'mesh', asset: 'deck', body: bi }, { name: CLS[g.cls] + (same > 1 ? ' ' + (bodies.filter((b) => b.g.cls === g.cls).length + 1) : ''), mat: material(g.mat) });
      if (g.th) part.thick = g.th; if (g.flat) part.flat = g.flat; if (g.off) part.shellOff = g.off; if (g.sec) { part.sec = g.sec; part.dims = g.dims.map((v) => [v]); part.up = g.up; }
      bodies.push({ g, part, raw: { name: part.name, X, blocks: [...blk.values()].map((b) => ({ type: b.type, conn: b.conn })), ids, nodeSets: [], facetSets: [] }, idx }); doc.parts.push(part);
    }
    const shapeParts = new Map();
    for (const sh of this.shapes) {
      if (!sh.meshed) continue; const at1 = sh.at || this.cur, t = this.et.get(at1.type), num = t ? t.num : sh.dim === 3 ? 185 : 181, cls = (ET[num] || ['solid'])[0], re = this.real.get(at1.real) || [], sc = this.sec.get(at1.sec), g = { cls, heat: !!(ET[num] || [])[1], flat: null };
      let src; if (sh.spec.gpart) { const k = 'cut' + (Object.keys(assets).length + 1); const G = TR.geom.transform(scaled(sh.spec.gpart, L), null); G.id = null; delete G.place; assets[k] = { kind: 'file', name: 'Cut body', bodies: [{ name: 'Cut body', geom: G }] }; src = { type: 'file', asset: k, body: 0 }; } else src = { type: 'shape', shape: sh.spec.shape, p: scaleP(sh.spec.shape, sh.spec.p, L) };
      const p = S.newPart(sh.dim === 3 ? 'solid' : sh.dim === 2 ? 'surface' : 'line', src, { mat: material(at1.mat), name: this.nameFor(doc, sh) }); p.place = { t: sh.place.t.map((v) => v * L), r: sh.place.r.slice() };
      if (cls === 'plane') { const k3 = t.key[3] || 0; g.flat = p.flat = k3 === 1 ? 'axi' : k3 === 2 || k3 === 5 ? 'pstrain' : 'pstress'; p.thick = (k3 === 3 && re[0] ? re[0] : 1) * L; } else if (sh.dim === 2) { p.thick = (sc && sc.layers ? sc.layers.reduce((s, x) => s + x[0], 0) : re[0] || 1) * L; if (sc && sc.off) p.shellOff = sc.off; }
      if (sh.dim === 1) { const q = section(cls, t || { num: 188, key: {} }, re, sc, note, L); p.sec = q.sec; p.dims = q.dims.map((v) => [v]); g.link = /^link/.test(cls); g.two = /2d$/.test(cls); g.cls = cls; p.up = g.two ? [0, 1, 0] : sh.up ? v3.unit(v3.sub(sh.up, this.gp(sh).verts[0].p)) : [0, 0, 1]; }
      shapeParts.set(sh, { p, g }); doc.parts.push(p);
      const size = sh.size || 0; if (size && !doc.mesh.size) doc.mesh.size = size * L; else if (size && Math.abs(size * L - doc.mesh.size) > 1e-9) doc.mesh.locals.push(S.newMeshLocal('size', { scope: { kind: 'body', items: [[p.id, 0]] }, how: 'size', size: size * L }));
      const nd = (sh.div && sh.div.div) || (!size && sh.ediv); if (nd) doc.mesh.locals.push(S.newMeshLocal('size', { scope: { kind: 'edge', items: this.gp(sh).edges.map((e) => [p.id, e.id]) }, how: 'div', div: nd, name: 'Divisions' }));
      for (const l of sh.lines || []) { const q = this.line.get(l), d = q && sh.dim > 1 && q.div; if (d && (d.div || d.size)) { const ed = this.edgesOf(l, sh); if (ed.length) doc.mesh.locals.push(S.newMeshLocal('size', Object.assign({ scope: { kind: 'edge', items: ed.map((e) => [p.id, e]) }, name: 'Line ' + l }, d.div ? { how: 'div', div: Math.max(1, Math.round(d.div / ed.length)) } : { how: 'size', size: d.size * L }))); } }
      if (sh.how) doc.mesh.method = sh.how; if ([185, 45, 182, 42, 181, 63, 70, 55, 5].includes(num) && sh.dim === 3) doc.mesh.order = sh.how === 'tet' ? 'quadratic' : 'linear'; if ([187, 92, 87].includes(num)) doc.mesh.method = 'tet';
    }
    if (!doc.materials.length) doc.materials.push(JSON.parse(JSON.stringify(S.library[0])));
    if (!doc.parts.length) note('note', 'The deck builds no elements and no shapes, so there is no part to show.');

    /* ---- loads: first said in terms of nodes, element sides and shape faces, turned into selections once the bodies have faces ---- */
    const reg = new Map(), cuts = new Set(), owner = (i) => (where.get(i) || [])[0];
    const nodeSet = (ids, vertex) => { ids = ids.filter((i) => where.has(i)).sort((a, b) => a - b); if (!ids.length) return null; const k = (vertex ? 'v' : 'n') + keyOf(ids); if (!reg.has(k)) { reg.set(k, true); bodies.forEach((b, bi) => { const l = ids.filter((i) => (vertex ? owner(i) === bi : b.idx.has(i))).map((i) => b.idx.get(i)); if (l.length) b.raw.nodeSets.push({ name: k, nodes: l, kind: vertex ? 'vertex' : 'auto' }); }); } return { set: k, n: ids.length }; };
    const sideSet = (l) => { const flat = l.filter(([i]) => bodies[elAt.get(i)[0][0]].g.cls === 'plane'), solid = l.filter((x) => !flat.includes(x)), out1 = []; if (flat.length) { const N = new Set(); for (const [i, s] of flat) { const q = this.shapeOf(this.elem.get(i))[0]; TR.ET[q.type].faces[s].forEach((k) => N.add(q.n[k])); } out1.push(nodeSet([...N])); } if (solid.length) { const k = 's' + reg.size; reg.set(k, true); const by = new Map(); for (const [i, s] of solid) for (const [b, e] of elAt.get(i)) { if (!by.has(b)) by.set(b, []); by.get(b).push([e, s]); } for (const [b, x] of by) bodies[b].raw.facetSets.push({ name: k, list: x }); out1.push({ set: k }); } return out1; };
    const shapeAt = (sh, kind, ids) => (shapeParts.has(sh) ? { items: ids.map((i) => [shapeParts.get(sh).p.id, i]), kind } : null);
    const geoAt = (k, id) => { // a line, area or keypoint -> where it is on the meshed shapes
      const o = []; if (k === 'area') { const A = this.area.get(id); if (A) o.push(shapeAt(A.sh, 'face', A.faces)); } else if (k === 'line') { const l = this.line.get(id); if (l) for (const q of (l.sh ? [{ sh: l.sh, edges: l.edges }] : []).concat(l.on || [])) o.push(shapeAt(q.sh, 'edge', q.edges)); } else { const p = this.kp.get(id); if (p) for (const sh of shapeParts.keys()) for (const v of this.gp(sh).verts) if (v3.len(v3.sub(v.p, p)) <= 1e-7 * (1 + v3.len(p))) o.push(shapeAt(sh, 'vertex', [v.id])); }
      return o.filter(Boolean).filter((x, i, l) => l.findIndex((y) => JSON.stringify(y) === JSON.stringify(x)) === i);
    };
    const feat = (pl) => { const g = new Set(); if (pl.set) for (const b of bodies) { if (b.raw.nodeSets.some((s) => s.name === pl.set) || b.raw.facetSets.some((s) => s.name === pl.set)) g.add(b.g); } else for (const it of pl.items) for (const q of shapeParts.values()) if (q.p.id === it[0]) g.add(q.g); const l = [...g]; return { rot: l.some((x) => !['solid', 'plane'].includes(x.cls)), flat: l.length > 0 && l.every((x) => x.cls === 'plane'), two: l.length > 0 && l.every((x) => x.two || x.cls === 'plane'), link: l.length > 0 && l.every((x) => x.link) }; };

    const loadsOf = (r) => {
      const O = [], push = (kind, pl, f, name) => { if (pl) O.push(Object.assign({ kind, pl, name }, { f })); };
      /* held and moved nodes: labels that cover the same nodes go together */
      const by = new Map(); for (const [i, q] of r.d) for (const l in q) { const v = q[l], k = l + '|' + JSON.stringify(v); if (!by.has(k)) by.set(k, { l, v, ids: [] }); by.get(k).ids.push(i); }
      const spots = new Map(), into = (pl, l, v) => { const k = JSON.stringify(pl.set || [pl.kind, pl.items]); if (!spots.has(k)) spots.set(k, { pl, q: {} }); spots.get(k).q[l] = v; };
      for (const { l, v, ids } of by.values()) { if (ids.some((i) => this.vnode.has(i))) for (const c of this.covered(ids)) { const pl = shapeAt(c.sh, c.kind, c.ids); if (pl) into(pl, l, v); } const pl = nodeSet(ids); if (pl) into(pl, l, v); }
      const seen = new Set();
      for (const q of r.geo.d) {
        if (q.k === 'vol') { for (const id of q.ids) { const V = this.vol.get(id), pl = V && shapeAt(V.sh, 'body', [0]); if (q.lab === 'HGEN') push('heatGen', pl, { g: scale(q.v, (F / L) * 1 / L) }); else if (q.lab === 'TEMP') push('tempLoad', pl, { T: temp(q.v) }); } continue; }
        for (const pl of geoAt(q.k, q.id)) { if (q.lab === 'SYMM') push('frictionless', pl, {}, 'Symmetry'); else if (q.lab === 'ASYM') note('skipped', 'Antisymmetric borders of lines and areas are not read.', r.line); else into(pl, q.lab, q.v); }
      }
      for (const { pl, q } of spots.values()) {
        const ft = feat(pl), k = JSON.stringify(pl); if (seen.has(k)) continue; seen.add(k); if (ft.flat || ft.two) { delete q.UZ; delete q.ROTX; delete q.ROTY; } if (!ft.rot || ft.link) { delete q.ROTX; delete q.ROTY; delete q.ROTZ; }
        if ('TEMP' in q) { push('temp', pl, { T: temp(q.TEMP) }); delete q.TEMP; }
        const u = DOF.slice(0, ft.flat || ft.two ? 2 : 3), rots = ft.rot && !ft.link ? (ft.two ? ['ROTZ'] : DOF.slice(3)) : [], held = u.every((l) => l in q && zero(q[l])) && rots.every((l) => l in q && zero(q[l]));
        if (held) { push('fixed', pl, {}); continue; }
        if (u.some((l) => l in q)) push('disp', pl, { ux: q.UX == null ? null : scale(q.UX, L), uy: q.UY == null ? null : scale(q.UY, L), uz: q.UZ == null ? null : scale(q.UZ, L) });
        const R = rots.filter((l) => l in q); if (R.length) { if (R.every((l) => zero(q[l]))) push('fixedRot', pl, { rx: 'ROTX' in q, ry: 'ROTY' in q, rz: 'ROTZ' in q }); else note('skipped', 'A rotation other than zero on nodes is not read; use a remote displacement.', r.line); }
      }
      /* forces on nodes: every node gets the same share, so the total is value times count */
      const fb = new Map(); for (const [i, q] of r.f) for (const l in q) { if (zero(q[l])) continue; const k = l + '|' + JSON.stringify(q[l]); if (!fb.has(k)) fb.set(k, { l, v: q[l], ids: [] }); fb.get(k).ids.push(i); }
      const fs = new Map(), addF = (pl, l, v, n) => { const k = JSON.stringify(pl.set || [pl.kind, pl.items]) + (FORCES[l] < 3 ? 'F' : l === 'HEAT' ? 'H' : 'M'); if (!fs.has(k)) fs.set(k, { pl, v: [0, 0, 0], l }); const q = fs.get(k); q.v[FORCES[l] % 3] = scale(v, n * F * (FORCES[l] > 2 ? L : 1)); };
      for (const { l, v, ids } of fb.values()) { for (const c of this.covered(ids)) { const pl = shapeAt(c.sh, c.kind, c.ids); if (pl) addF(pl, l, v, c.n); } const pl = nodeSet(ids, true); if (pl) addF(pl, l, v, pl.n); else if (!ids.some((i) => this.vnode.has(i))) note('skipped', 'A force acts on nodes that belong to no element.', r.line); }
      for (const q of r.geo.f) for (const pl of geoAt('kp', q.id).slice(0, 1)) if (!zero(q.v)) addF(pl, q.lab, q.v, 1);
      for (const { pl, v, l } of fs.values()) { if (l === 'HEAT') push('heatFlow', pl, { Q: v[0] }); else push(FORCES[l] < 3 ? 'force' : 'moment', pl, { by: 'comp', x: v[0], y: v[1], z: v[2] }); }
      /* pressures, convection, heat flux */
      const surf = (lab, v, v2, grad, pl) => {
        if (lab === 'PRES') { let p = scale(v, P); if (grad && grad.s && typeof v === 'number') p = { fn: num12(v * P) + ' + ' + num12((grad.s * P) / L) + '*(' + 'xyz'[grad.k] + ' - ' + num12(grad.z * L) + ')' }; if (typeof p !== 'number' || p) push('pressure', pl, { p }); } else if (lab === 'CONV') push('convection', pl, { h: scale(v, F / L / kT), T: temp(v2 || 0) }); else if (lab === 'HFLUX') push('heatFlux', pl, { q: scale(v, F / L) }); else push('radiation', pl, { eps: +v, T: temp(v2 || 0) });
      };
      const sb = new Map(); for (const [i, q] of r.sf) { if (!elAt.has(i)) continue; for (const s in q) for (const lab in q[s]) { const x = q[s][lab], k = lab + JSON.stringify([x.v, x.v2, x.grad]); if (!sb.has(k)) sb.set(k, { lab, x, l: [] }); sb.get(k).l.push([i, +s]); } }
      for (const { lab, x, l } of sb.values()) for (const pl of sideSet(l)) if (pl) surf(lab, x.v, x.v2, x.grad, pl);
      for (const q of r.geo.sf) { if (q.sh) { surf(q.lab, q.sh.dim === 2 && q.kind === 'face' && typeof q.v === 'number' && q.lab === 'PRES' ? -q.v : q.v, q.v2, q.grad, shapeAt(q.sh, q.kind, q.ids)); continue; } const own = q.k === 'area' && (this.area.get(q.id) || {}).own; for (const pl of geoAt(q.k, q.id)) surf(q.lab, own && typeof q.v === 'number' && q.lab === 'PRES' ? -q.v : q.v, q.v2, q.grad, pl); }
      /* loads along beams */
      const bl = new Map(); for (const [i, q] of r.sfb) { if (!elAt.has(i)) continue; const e = this.elem.get(i), b = bodies[elAt.get(i)[0][0]]; const x = v3.unit(v3.sub(this.pos(e.n[1]), this.pos(e.n[0]))), up = b.g.up, z = v3.unit(v3.sub(up, v3.mul(x, v3.dot(up, x)))), y = v3.cross(z, x); for (const k in q) { const d = b.g.two ? (k === '1' ? v3.mul(z, -1) : x) : k === '1' ? v3.mul(z, -1) : k === '2' ? v3.mul(y, -1) : k === '3' ? x : null; if (!d) continue; const key = JSON.stringify([q[k], d.map((c) => Math.round(c * 1e5))]); if (!bl.has(key)) bl.set(key, { v: q[k], d, l: new Set() }); bl.get(key).l.add(i); } }
      for (const { v, d, l } of bl.values()) { const cnt = new Map(), tot = new Map(); for (const i of l) for (const s of this.shapeOf(this.elem.get(i))) for (const n of s.n) cnt.set(n, (cnt.get(n) || 0) + 1); for (const [i, e] of this.elem) if (elAt.has(i)) for (const s of this.shapeOf(e)) for (const n of s.n) if (cnt.has(n)) tot.set(n, (tot.get(n) || 0) + 1); for (const [n, c] of cnt) if (c < tot.get(n)) cuts.add(n); push('linePressure', { beams: l }, { by: 'vector', mag: scale(v, F / L), dir: d }); }
      /* weight, spin, temperature */
      const A = r.accel.map((v) => v * L), a = v3.len(A); if (a) { const g = Math.abs(a - TR.g0) < 0.01 * TR.g0 || (Un.f && Math.abs(a - TR.g0) < 0.02 * TR.g0); if (g) push('gravity', {}, { dir: v3.mul(v3.unit(A), -1) }); else push('accel', {}, { by: 'comp', x: A[0], y: A[1], z: A[2] }); }
      const w = v3.len(r.omega); if (w) push('rotvel', { all: 1 }, { w, dir: v3.unit(r.omega), o: [0, 0, 0] });
      if (!r.heat) {
        const t0 = this.tref != null ? this.tref : 0; if (r.tunif != null && r.tunif !== t0) push('tempLoad', { all: 1 }, { T: T(r.tunif) });
        const tb = new Map(); for (const [i, q] of r.bf) if (q.TEMP != null) { const k = JSON.stringify(q.TEMP); if (!tb.has(k)) tb.set(k, { v: q.TEMP, ids: [] }); tb.get(k).ids.push(i); }
        for (const { v, ids } of tb.values()) { if (ids.length === this.node.size) { push('tempLoad', { all: 1 }, { T: temp(v) }); continue; } const N = new Set(ids); let hit = 0; bodies.forEach((b) => { if (b.raw.ids.every((i) => i < 0 || N.has(i))) { hit++; push('tempLoad', { kind: 'body', items: [[b.part.id, 0]] }, { T: temp(v) }); } }); for (const c of this.covered(ids)) if (c.kind === 'body') { hit++; push('tempLoad', shapeAt(c.sh, 'body', [0]), { T: temp(v) }); } if (!hit) note('skipped', 'A temperature on only some nodes of a part is not read; a part has one temperature or a formula here.', r.line); }
        for (const lab of ['TEMP']) bodyLoad(r.bfe, lab, (pl, v) => push('tempLoad', pl, { T: temp(v) }));
      } else { bodyLoad(r.bfe, 'HGEN', (pl, v) => push('heatGen', pl, { g: scale(v, F / L / L) })); const N = [...r.bf].filter(([, q]) => q.HGEN != null); if (N.length) { if (N.length === this.node.size) push('heatGen', { kind: 'body', items: doc.parts.map((p) => [p.id, 0]) }, { g: scale(N[0][1].HGEN, F / L / L) }); else note('skipped', 'Heat made in only some nodes is not read; put it on elements or a whole part.', r.line); } }
      return O;
    };
    const bodyLoad = (m, lab, fn) => { const by = new Map(); for (const [i, q] of m) if (q[lab] != null && elAt.has(i)) { const b = elAt.get(i)[0][0], k = b + JSON.stringify(q[lab]); if (!by.has(k)) by.set(k, { b, v: q[lab], n: 0 }); by.get(k).n++; } for (const { b, v, n } of by.values()) { if (n === bodies[b].g.els.length) fn({ kind: 'body', items: [[bodies[b].part.id, 0]] }, v); else note('skipped', 'A temperature or heat on only some elements of a part is not read.'); } };
    const runs = this.runs.length ? this.runs : [Object.assign(this.snapshot(), { ghost: true })], made = runs.map(loadsOf);
    /* masses, springs */
    const conn = []; for (const [id, e, t] of lone.mass) { const re = this.real.get(e.real) || [], m = re[0] || 0, k3 = t.key[3] || 0, at1 = nodeSet([e.n[0]], true); if (!at1) { note('skipped', 'Mass element ' + id + ' sits on a node no other element uses.'); continue; } conn.push([S.newConnection('pointMass', { name: 'Mass ' + id, m: m * (F / L), Ix: k3 === 0 ? (re[3] || 0) * F * L : 0, Iy: k3 === 0 ? (re[4] || 0) * F * L : 0, Iz: k3 === 0 ? (re[5] || 0) * F * L : (k3 === 3 ? (re[1] || 0) * F * L : 0) }), at1, null]); }
    for (const [id, e, t] of lone.spring) { const re = this.real.get(e.real) || [], p = this.node.get(e.n[0]), q = this.node.get(e.n[1]); if (!p || !q) continue; if (v3.len(v3.sub(p, q)) < 1e-9) { note('skipped', 'Spring ' + id + ' has no length, so it has no direction here; use an elastic support instead.'); continue; } if (t.key[3] === 1) { note('skipped', 'Spring ' + id + ' is a turning spring, which is not read.'); continue; } let k = re[0] || 0; if (t.num === 39) k = re[0] ? re[1] / re[0] : 0; if (t.num === 14 && this.sec.get(e.sec) && this.sec.get(e.sec).data.length && !re.length) k = this.sec.get(e.sec).data[0]; const A = nodeSet([e.n[0]], true), B = nodeSet([e.n[1]], true), far = A ? q : p; conn.push([S.newConnection('spring', Object.assign({ name: 'Spring ' + id, k: (k * F) / L, c: ((re[1] || 0) * F) / L }, A && B ? {} : { ground: true, gp: far.map((v) => v * L) })), A && B ? A : null, A && B ? B : A || B]); if (t.num !== 14) conn[conn.length - 1][0].c = 0; }
    if (cuts.size) nodeSet([...cuts], true);

    /* ---- now the bodies get faces, and every place becomes a selection ---- */
    let sets = []; if (bodies.length) { const r = TR.femAsset('deck', bodies.map((b) => b.raw), { shared: bodies.length > 1 }); assets.deck = r.asset; sets = r.sets; bodies.forEach((b, i) => { b.gp = r.asset.bodies[i]; }); }
    const scopesOf = (pl) => {
      if (!pl) return [null]; if (pl.all) return [{ kind: 'all' }]; if (pl.items) return [{ kind: pl.kind, items: pl.items }];
      if (pl.beams) { const items = [], segs = new Map(); bodies.forEach((b, bi) => { const S1 = new Set(); for (const i of pl.beams) if (elAt.get(i)[0][0] === bi) for (const s of this.shapeOf(this.elem.get(i))) S1.add(s.n.slice().sort((x, y) => x - y).join()); if (!S1.size) return; segs.set(bi, S1); for (const k in b.gp.fem.lines) { const c = b.gp.fem.lines[k].conn; let ok = true; for (let j = 0; j < c.length && ok; j += 2) ok = S1.has([b.raw.ids[c[j]], b.raw.ids[c[j + 1]]].sort((x, y) => x - y).join()); if (ok) items.push([b.part.id, +k]); } }); return items.length ? [{ kind: 'edge', items }] : []; }
      if (!pl.set) return [null];
      const by = {}; for (const s of sets) if (s.name === pl.set) (by[s.kind] = by[s.kind] || []).push(...s.ids.map((i) => [bodies[s.body].part.id, i])); return Object.entries(by).map(([kind, items]) => ({ kind, items }));
    };
    for (const [o, a, b] of conn) { if (o.kind === 'pointMass') o.a = scopesOf(a)[0]; else { o.a = a ? scopesOf(a)[0] : null; o.b = scopesOf(b)[0]; } doc.connections.push(o); }
    if (this.glued && shapeParts.size > 1) { try { const g = TR.geom.build(doc, assets), l = TR.contact.detect(g); for (const q of l) doc.connections.push(S.newConnection('contact', { a: q.a, b: q.b, type: 'bonded', name: 'Glued ' + (doc.connections.length + 1) })); if (!l.length) note('changed', 'No touching faces were found to glue.'); } catch (e) { note('skipped', 'The glued parts could not be joined: ' + e.message); } }

    /* ---- analyses ---- */
    const heldFlat = (an) => { // directions a 2D beam or a truss has no stiffness in
      const edges = (f) => { const items = []; for (const b of bodies) if (f(b.g)) b.gp.edges.forEach((e) => items.push([b.part.id, e.id])); for (const [sh, q] of shapeParts) if (f(q.g)) this.gp(sh).edges.forEach((e) => items.push([q.p.id, e.id])); return items; };
      const two = edges((g) => g.two), link = edges((g) => g.link), flatBeam = edges((g) => g.two && !g.link);
      if (two.length) an.loads.push(S.newLoad('disp', { name: 'Stays in the XY plane', scope: { kind: 'edge', items: two }, uz: 0 })); if (flatBeam.length) an.loads.push(S.newLoad('fixedRot', { name: 'Turns only about Z', scope: { kind: 'edge', items: flatBeam }, rx: true, ry: true, rz: false })); if (link.length) an.loads.push(S.newLoad('fixedRot', { name: 'Truss members don’t turn', scope: { kind: 'edge', items: link } }));
    };
    const ids = [], sig = (l) => JSON.stringify([l.kind, l.pl, l.name]); let prev = null;
    runs.forEach((r, ri) => {
      const s = r.set, heat = r.heat, type = heat ? (r.an.type === 'transient' ? 'thermalT' : 'thermal') : r.an.type, steps = prev && prev.an.id === r.an.id && !r.ghost && prev.type === type && (type === 'transient' || type === 'thermalT' || ((type === 'static' || type === 'thermal') && s.time && s.time > prev.time && (s.large || (this.tb.size && !heat)))) ? prev : null;
      if (steps) { steps.runs.push(ri); steps.time = s.time || steps.time + 1; ids[ri] = steps.a.id; return; }
      const a = S.newAnalysis(type), n = doc.analyses.filter((x) => x.type === type).length; a.name = S.analysis[type].label + (n ? ' ' + (n + 1) : ''); doc.analyses.push(a); ids[ri] = a.id;
      prev = { an: r.an, type, a, runs: [ri], time: s.time || 1 }; (this.groupsOut = this.groupsOut || []).push(prev);
    });
    const lastOf = (t, before) => { for (let i = before - 1; i >= 0; i--) { const a = doc.analyses.find((x) => x.id === ids[i]); if (a.type === t) return a.id; } return null; };
    for (const g of this.groupsOut || []) {
      const a = g.a, last = runs[g.runs[g.runs.length - 1]], s = last.set, z = a.set, ri = g.runs[0], P1 = (k, v) => { if (v != null && k in z) z[k] = v; };
      const times = g.runs.map((i, k) => runs[i].set.time || k + 1), many = g.runs.length > 1, timed = a.type === 'transient' || a.type === 'thermalT';
      if (a.type === 'static') { P1('large', !!s.large); if (many) { z.steps = g.runs.length; z.endTimes = times.map((t) => [t]); } if (s.nsub && s.nsub[0]) { z.sub0 = s.nsub[0]; z.subMin = s.nsub[2] || Math.min(s.nsub[0], z.subMin); z.subMax = Math.max(s.nsub[1] || (s.auto === false ? s.nsub[0] : Math.max(100, s.nsub[0])), s.nsub[0]); z.autoSub = s.auto !== false && !(s.auto == null && !s.nsub[1]); } else if (s.deltim && s.deltim[0]) z.sub0 = Math.max(1, Math.round((s.time || 1) / s.deltim[0])); P1('tolF', s.tolF); P1('tolU', s.tolU); P1('lineSearch', s.lineSearch); P1('stabil', s.stabil); P1('inertiaRelief', s.inertiaRelief); }
      if (a.type === 'modal') { P1('nModes', s.nModes); P1('fMin', s.fMin); P1('fMax', s.fMax >= 1e7 ? 0 : s.fMax); if (s.pstres) a.from = lastOf('static', ri); } if (a.type === 'buckling') { P1('nModes', s.nModes); a.from = lastOf('static', ri); if (!a.from) note('changed', 'Buckling needs a static analysis before it that holds the loads.', runs[ri].line); }
      if (a.type === 'harmonic') { P1('f0', s.f0); P1('f1', s.f1); z.nf = Math.max(1, (s.nsub && s.nsub[0]) || 20); z.method = s.method || 'full'; P1('spacing', s.spacing); }
      if (timed) { z.tEnd = times[times.length - 1]; const dt = s.deltim && s.deltim[0] ? s.deltim[0] : s.nsub && s.nsub[0] ? (times[times.length - 1] - (times[times.length - 2] || 0)) / s.nsub[0] : z.tEnd / 50; z.dt = dt; if ('autoDt' in z) z.autoDt = !!s.auto; if (a.type === 'transient') { z.method = s.method || 'full'; P1('large', !!s.large); } else if (last.tunif != null || runs[ri].tunif != null) z.t0 = T(runs[ri].tunif != null ? runs[ri].tunif : last.tunif); }
      if (a.type === 'thermal' && runs[ri].tunif != null) z.t0 = T(runs[ri].tunif);
      for (const k of ['maxIt', 'solver', 'zeta', 'alpha', 'beta']) P1(k, s[k]); if (last.from != null && !heatType(a.type)) a.from = ids[last.from];
      if (!heatType(a.type)) heldFlat(a);
      /* a load that lives through several steps becomes one with a table against time */
      const all = new Map(); g.runs.forEach((i, k) => { for (const l of made[i]) { const q = sig(l); if (!all.has(q)) all.set(q, { l, f: [] }); all.get(q).f[k] = l.f; } });
      const noLoads = a.type === 'modal' || a.type === 'buckling' || a.type === 'spectrum';
      for (const { l, f } of all.values()) {
        const def = S.load[l.kind]; if (!def) continue; if (!def.on.includes(a.type)) { if (!noLoads) note('skipped', def.label + ' can’t be used in a ' + S.analysis[a.type].label.toLowerCase() + ' analysis.', last.line); continue; }
        const v = Object.assign({}, f.find(Boolean)); if (many || (timed && s.kbc !== 1)) for (const x of def.fields) if (x.load && x.k in v && typeof v[x.k] === 'number') { const base = x.q === 'temp' ? z.t0 || 0 : 0, val = g.runs.map((_, k) => (f[k] ? f[k][x.k] : base)); if (x.q === 'temp' && l.kind !== 'tempLoad' && !many) continue; const kbc = runs[ri].set.kbc || 0; if (!many && (kbc === 1 || !timed)) continue; const tab = [[0, kbc === 1 ? val[0] : base]]; val.forEach((y, k) => { if (kbc === 1 && k) tab.push([times[k - 1] * (1 + 1e-6), y]); tab.push([times[k], y]); }); if (val.some((y) => y !== base)) v[x.k] = { tab }; }
        for (const sc of scopesOf(l.pl)) { if (l.pl && !l.pl.all && !sc && def.fields.some((x) => x.t === 'scope')) continue; const kinds = (def.fields.find((x) => x.k === 'scope') || { allow: '' }).allow; const o = S.newLoad(l.kind, v); if (l.name) o.name = l.name; if (sc) o.scope = sc; if (sc && sc.kind !== 'all' && kinds && !kinds.includes(sc.kind) && !(l.kind === 'pressure' && sc.kind === 'edge') && !(l.kind === 'heatFlux' && sc.kind === 'edge')) { note('skipped', def.label + ' from the deck covers ' + { vertex: 'single points', edge: 'an edge', body: 'a whole part', face: 'a face' }[sc.kind] + ', which it can’t be put on here.', last.line); continue; } const same = a.loads.filter((x) => x.name.replace(/ \d+$/, '') === o.name).length; if (same) o.name += ' ' + (same + 1); a.loads.push(o); }
      }
      /* the results the deck asks for */
      const have = new Set(), res = (kind, o) => { if (!S.result[kind].on.includes(a.type)) return; const k = kind + JSON.stringify(o || {}); if (have.has(k)) return; have.add(k); const q = S.newResult(kind, o); if (q.comp) q.name = S.result[kind].label + ' ' + (q.comp.length ? q.comp.toUpperCase() : ''); a.results.push(q); };
      for (const i of g.runs) for (const q of runs[i].post || []) {
        const set = q.set === 'last' || q.set == null ? {} : { set: Math.max(0, q.set - 1) };
        if (q.kind === 'plot') { const l = plotOf(q.item, q.comp); if (!l) { note('skipped', 'The result “' + [q.item, q.comp].filter(Boolean).join(' ') + '” has no counterpart here.', q.line); continue; } l.forEach(([k, o]) => res(k, Object.assign({}, o, set, q.avg && S.result[k].fields.some((x) => x.k === 'avg') ? { avg: q.avg } : {}))); } else if (q.kind === 'reaction') a.loads.filter((l) => ['fixed', 'disp', 'frictionless', 'fixedRot'].includes(l.kind) && !/^(Stays|Turns|Truss)/.test(l.name)).forEach((l) => res('reaction', { load: l.id, name: 'Reaction at ' + l.name })); else if (q.kind === 'member') { const m = { 1: 'axial', 2: 'momentY', 3: 'momentZ', 4: 'torsion', 5: 'shearZ', 6: 'shearY' }; res('beamForces', { show: q.item === 'SMISC' ? m[q.comp] || 'axial' : 'combined' }); } else if (q.kind === 'path') { const f = (plotOf(q.item, q.comp) || [])[0]; if (f) for (let k = 0; k + 1 < q.pts.length; k++) res('path', { a: q.pts[k].map((v) => v * L), b: q.pts[k + 1].map((v) => v * L), field: S.result[f[0]].field(Object.assign(S.defaults(S.result[f[0]]), f[1])), linear: !!q.linear, name: 'Path ' + (q.linear ? 'through the wall' : q.item) }); } else if (q.kind === 'history' || (q.kind === 'value' && q.p)) { const f = (plotOf(q.item, q.comp) || [])[0], p = q.kind === 'history' ? this.node.get(q.node) : q.p; if (f && p) { const fld = S.result[f[0]].field(Object.assign(S.defaults(S.result[f[0]]), f[1])); if (q.kind === 'value') res('probe', { p: p.map((v) => v * L), field: fld, name: q.name + ' (' + q.item + ' ' + q.comp + ')' }); else { const sc = scopesOf(nodeSetNow(q.node))[0]; if (sc) res('history', { scope: sc, field: fld, name: 'History at node ' + q.node }); else note('skipped', 'The history of node ' + q.node + ' is not kept; pick the point in Cribwork.', q.line); } } }
      }
      if (!a.results.length) { if (heatType(a.type)) res('temperature'); else { res('deform'); res('vonMises'); } }
    }
    function nodeSetNow(n) { const s = sets.find((x) => x.kind === 'vertex' && bodies[x.body].idx.has(n) && x.ids.some((i) => bodies[x.body].gp.fem.points[i] === bodies[x.body].idx.get(n))); if (!s) return null; const b = bodies[s.body]; return { kind: 'vertex', items: [[b.part.id, s.ids.find((i) => b.gp.fem.points[i] === b.idx.get(n))]] }; }
    if (!this.runs.length) { for (const a of doc.analyses) if (!a.loads.length) doc.analyses = doc.analyses.filter((x) => x !== a); note('note', 'The deck never solves; its loads are kept in an analysis ready to run.'); }
    note('note', 'Numbers are taken as ' + Un.name + ' (' + how + '). If that is wrong, open the deck again and choose the units.');
    if (heatAny && Un.f) note('changed', 'Heat in this deck is taken in pounds, ' + (sys === 'in' ? 'inches' : 'feet') + ' and seconds. Decks in Btu need their conductivities, films and heat loads checked.');
    this.doc = doc; this.assets = assets;
    return { doc, assets };
  };
  const heatType = (t) => t === 'thermal' || t === 'thermalT', num12 = (v) => String(+v.toPrecision(12));
  Deck.prototype.nameFor = function (doc, sh) { const w = sh.spec.gpart ? 'Cut body' : S.shape[sh.spec.shape].label; let n = w, k = 2; while (doc.parts.some((p) => p.name === n)) n = w + ' ' + k++; return n; };
  function scaleP(shape, p, L) { const o = {}; for (const f of S.shape[shape].fields) { const v = p[f.k]; if (v == null) { o[f.k] = f.d && typeof f.d === 'object' ? null : f.d === undefined ? null : f.t === 'table' ? null : f.q === 'length' ? 0 : f.d; continue; } o[f.k] = f.q === 'length' ? (Array.isArray(v) ? v.map((x) => x * L) : v * L) : f.t === 'table' ? v.map((r) => r.map((x, i) => (((f.cols || [])[i] || [])[1] === 'length' ? x * L : x))) : v; } return o; }
  function scaled(g, k) { if (k === 1) return g; const m = (a) => (a ? Array.from(a, (x) => x * k) : a); return Object.assign({}, g, { V: Float64Array.from(g.V, (x) => x * k), faces: g.faces.map((f) => Object.assign({}, f, { area: f.area * k * k, c: m(f.c), r: f.r ? f.r * k : f.r, axis: f.axis ? { o: m(f.axis.o), d: f.axis.d } : null })), edges: g.edges.map((e) => Object.assign({}, e, { P: Float64Array.from(e.P, (x) => x * k), len: e.len * k, c: m(e.c), r: e.r ? e.r * k : e.r })), verts: g.verts.map((v) => Object.assign({}, v, { p: m(v.p) })), vol: g.vol * k ** 3, area: g.area * k * k, c: m(g.c), bbox: m(g.bbox) }); }
  /* element results of the deck -> [[result kind, settings]] */
  function plotOf(it, c) {
    const ax = { X: 'x', Y: 'y', Z: 'z' }, sh = { XY: 'xy', YZ: 'yz', XZ: 'xz' }, i = it.replace(/\d+$/, '');
    if (i === 'U') return c in ax ? [['deformDir', { comp: ax[c] }]] : [['deform', {}]];
    if (i === 'S') return c in ax ? [['normalStress', { comp: ax[c] }]] : c in sh ? [['shearStress', { comp: sh[c] }]] : '123'.includes(c) && c ? [['principal', { comp: c }]] : c === 'INT' ? [['intensity', {}]] : c === 'EQV' ? [['vonMises', {}]] : c === 'PRIN' || !c ? [['principal', { comp: '1' }], ['principal', { comp: '3' }], ['vonMises', {}]] : c === 'COMP' ? [['normalStress', { comp: 'x' }], ['normalStress', { comp: 'y' }], ['shearStress', { comp: 'xy' }]] : null;
    if (['EPTO', 'EPEL', 'EPTT'].includes(i)) return c in ax ? [['normalStrain', { comp: ax[c] }]] : c in sh ? [['shearStrain', { comp: sh[c] }]] : '123'.includes(c) && c ? [['prinStrain', { comp: c }]] : [['eqStrain', {}]];
    if (i === 'EPPL' || i === 'NL' || i === 'EPSW') return [['plasticStrain', {}]]; if (i === 'EPTH') return [['thermalStrain', {}]]; if (i === 'TEMP' || i === 'BFE' || i === 'BF' || i === 'TTOP') return [['temperature', {}]]; if (i === 'TF') return c in ax ? [['heatFluxDir', { comp: ax[c] }]] : [['heatFluxR', {}]];
    if (i === 'CONT') { const s = { PRES: 'pressure', STAT: 'status', GAP: 'gap', PENE: 'penetration', SFRI: 'friction', SLID: 'slide' }[c.slice(0, 4)]; return s ? [['contactTool', { show: s }]] : null; } if (i === 'V' || i === 'VEL') return [['velocity', {}]]; if (i === 'A' || i === 'ACC') return [['acceleration', {}]]; if (i === 'SEND' || i === 'SENE') return [['energy', {}]]; if (i === 'F' || i === 'M') return null;
    return null;
  }
  /* beam sections: -> our section and sizes in metres */
  function section(cls, t, re, sc, note, L) {
    const m = (a) => a.map((v) => v * L), d = (sc && sc.data) || [], l2 = L * L, l4 = L ** 4, link = cls === 'link' || cls === 'link2d';
    if (link) { const A = (sc && sc.type === 'LINK' && d[0] ? d[0] : re[0] || d[0] || 1) * l2, I = 1e-6 * A * A; return { sec: 'user', dims: [A, I, I, I] }; } // almost no bending stiffness: a pin at each end
    if (cls === 'pipe') { const o = (sc && d[0]) || re[0] || 1, w = (sc && d[1]) || re[1] || o / 20; return { sec: 'pipe', dims: m([o / 2, w]) }; }
    if (sc && (sc.type.startsWith('BEAM') || sc.type === 'PIPE')) {
      const w = sc.type === 'PIPE' ? 'PIPE' : sc.sub.slice(0, 4), diff = (a, b, x) => { if (Math.abs(a - b) > 1e-9 * Math.abs(a)) note('changed', 'A section with unequal ' + x + ' gets their average.', sc.line); return (a + b) / 2; };
      switch (w) {
        case 'PIPE': return { sec: 'pipe', dims: m([d[0] / 2, d[1]]) }; case 'RECT': return { sec: 'rect', dims: m([d[0], d[1]]) }; case 'CSOL': return { sec: 'circ', dims: m([d[0]]) }; case 'CTUB': return { sec: 'pipe', dims: m([d[1], d[1] - d[0]]) }; case 'I': return { sec: 'I', dims: m([diff(d[0], d[1], 'flanges'), d[2], d[5], diff(d[3], d[4], 'flanges')]) }; case 'CHAN': return { sec: 'C', dims: m([diff(d[0], d[1], 'flanges'), d[2], d[5], diff(d[3], d[4], 'flanges')]) }; case 'HREC': return { sec: 'box', dims: m([d[0], d[1], (d[2] + d[3] + d[4] + d[5]) / 4]) }; case 'L': return { sec: 'L', dims: m([d[0], d[1], diff(d[2], d[3], 'legs')]) }; case 'T': return { sec: 'T', dims: m([d[0], d[1], d[3], d[2]]) }; case 'ASEC': return { sec: 'user', dims: [d[0] * l2, d[1] * l4, d[3] * l4, (d[5] || d[1] + d[3]) * l4] };
      }
      note('changed', 'The beam section “' + sc.sub + '” is not read; a square of 1 unit is used.', sc.line); return { sec: 'rect', dims: m([1, 1]) };
    }
    if (cls === 'beam2d') { const [A, I, h] = re; if (!A || !I) { note('changed', 'A beam without a section gets a square of 1 unit.'); return { sec: 'rect', dims: m([1, 1]) }; } if (h && Math.abs((A * h * h) / 12 - I) < 0.02 * I) return { sec: 'rect', dims: m([A / h, h]) }; return { sec: 'user', dims: [A * l2, I * l4, I * l4, 2 * I * l4] }; }
    if (re[0]) return { sec: 'user', dims: [re[0] * l2, (re[2] || re[1]) * l4, re[1] * l4, (re[7] || re[1] + (re[2] || re[1])) * l4] };
    note('changed', 'A beam without a section gets a square of 1 unit.'); return { sec: 'rect', dims: m([1, 1]) };
  }

  /* =====================================================================================
     Front door
     ===================================================================================== */
  D.sniff = function (text) {
    const s = String(text).slice(0, 60000).toUpperCase(); if (/^\s*\*(HEADING|NODE\b|KEYWORD|ELEMENT|PART\b|INCLUDE\b)/m.test(s)) return false;
    let n = 0; for (const re of [/^\s*\/PREP7/m, /^\s*(ET|KEYOPT|MP|TB)\s*,/m, /^\s*(N|E|K|L|A|V)\s*,\s*[-\d]/m, /^\s*NBLOCK\s*,/m, /^\s*EBLOCK\s*,/m, /^\s*\/(SOLU|POST1|COM|TITLE|CLEAR)/m, /^\s*(BLOCK|RECTNG|CYLIND|CYL4|BLC4|NGEN|EGEN|D|F|SF|NSEL|ANTYPE)\s*,/m, /^\s*(SOLVE|FINISH|FINI)\s*$/m, /^\s*\*(SET|DIM|DO|GET|IF)\s*,/m]) if (re.test(s)) n++;
    return n >= 2;
  };
  const finish = (d) => {
    const { doc, assets } = d.build(), it = d.issues.sort((a, b) => a.line - b.line), c = (l) => it.filter((x) => x.level === l).length;
    let script = ''; if (TR.script && TR.script.fromDoc) { try { script = TR.script.fromDoc(doc, { geom: doc.parts.length ? TR.geom.build(doc, assets) : null }) + asks(d); } catch (e) { d.issues.push({ line: 0, text: '', why: 'No script could be written for this deck: ' + e.message, level: 'note' }); } }
    const sk = c('skipped'), ch = c('changed'), summary = { nodes: d.node.size - d.vnode.size, elements: d.elem.size, parts: doc.parts.length, analyses: doc.analyses.length, skipped: sk, changed: ch };
    const warnings = [...it.filter((x) => x.level === 'skipped').map((x) => (x.line ? 'Line ' + x.line + ' (' + x.text.slice(0, 60) + '): ' : '') + x.why), ...it.filter((x) => x.level !== 'skipped').map((x) => (x.line ? 'Line ' + x.line + ': ' : '') + x.why)];
    if (sk) warnings.unshift(sk + (sk === 1 ? ' line of the deck was' : ' lines of the deck were') + ' not used. Each one is listed with the reason.');
    return { doc, assets, script, issues: it, requests: d.requests, summary, warnings };
  };
  /* values the deck fetches from results, as script lines */
  function asks(d) {
    const o = [], u = d.doc.units, w = { mm: 'mm', m: 'm', in: 'in', ft: 'ft' }[u], fw = (it, c) => { const f = (plotOf(it, c) || [])[0]; return f ? { deform: 'deformation', deformDir: 'deformation', vonMises: 'stress', normalStress: 'stress', shearStress: 'stress', principal: 'stress', temperature: 'temperature', heatFluxR: 'flux', heatFluxDir: 'flux', eqStrain: 'strain', normalStrain: 'strain', plasticStrain: 'plastic' }[f[0]] + (f[1].comp ? '.' + f[1].comp : '') : null; };
    for (const q of d.requests) { if (q.kind === 'frequencies') o.push('print frequencies()'); if (q.kind !== 'value') continue; const f = fw(q.item || 'U', q.comp || 'SUM'); if (q.mode) o.push('print "' + q.name.toLowerCase() + ' =", frequency(' + q.mode + ')'); else if (f && q.p) o.push('print "' + q.name.toLowerCase() + ' =", ' + f + ' at [' + q.p.map((v) => num12(v) + (v ? w : '')).join(', ') + ']'); else if (f) o.push('print "' + q.name.toLowerCase() + ' =", ' + (q.ext || 'max') + '(' + f + ')'); }
    return o.length ? '\nsolve all\n' + [...new Set(o)].join('\n') + '\n' : '';
  }
  /* for the second half of this file */
  D._ = { Deck, Arr, Skip, H, SHORT, ET, SYS, NOWAY, quiet, readFormat, cut, first, keyOf, zxy, matMul, section, plotOf, heatType, num12, DOF, FORCES, dofs, asks, SFACE, TETMID, flipHex, flipWedge };
  D.read = function (text, o) { return finish(new Deck(o).run(typeof text === 'string' ? text : new TextDecoder().decode(text))); };
  /* one line at a time; a line that opens *DO, *IF or a data block waits for the rest */
  D.session = function (o) {
    const d = new Deck(o); let wait = [], n = 0;
    const open = () => { const p = Deck.pairs(wait.map((t) => ({ t }))).open > 0; if (p) return true; const h = (wait[0] || '').trim().toUpperCase().split(',')[0]; return (h === 'NBLOCK' || h === 'EBLOCK') && !/^\s*(-1|N\s*,)/i.test(wait[wait.length - 1]) ; };
    return {
      deck: d, get waiting() { return wait.length > 0; },
      line(t) { n++; wait.push(t); if (open()) return { out: [], issues: [], more: true }; const L = wait.map((x, i) => ({ t: x, n: n - wait.length + 1 + i })), k = d.issues.length, a = [d.node.size - d.vnode.size, d.elem.size, d.shapes.length, d.runs.length], q = d.requests.length; wait = []; d.exec(L); const b = [d.node.size - d.vnode.size, d.elem.size, d.shapes.length, d.runs.length], out = []; ['node', 'element', 'shape', 'solution'].forEach((w, i) => { if (b[i] !== a[i]) out.push(b[i] + ' ' + w + (b[i] === 1 ? '' : 's') + (i === 3 ? ' queued' : '')); }); const m = /^\s*([A-Za-z_]\w*)\s*=/.exec(t); if (m && d.par.has(m[1].toUpperCase()) && typeof d.par.get(m[1].toUpperCase()) !== 'object') out.push(m[1].toUpperCase() + ' = ' + d.par.get(m[1].toUpperCase())); return { out, issues: d.issues.slice(k), asked: d.requests.slice(q), solve: b[3] !== a[3] }; },
      drop() { wait = []; }, build() { const keep = d.issues.slice(); d.groupsOut = null; const r = finish(d); d.issues = keep; return r; }
    };
  };

  /* =====================================================================================
     Writing a project as a deck, in metres, newtons and kelvin differences (temperatures in °C)
     ===================================================================================== */
  const TO20 = { // our nodes in the order of a brick with folded corners
    wedge6: [0, 1, 2, 2, 3, 4, 5, 5], pyr5: [0, 1, 2, 3, 4, 4, 4, 4], tri3: [0, 1, 2, 2], shl3: [0, 1, 2, 2], tri6: [0, 1, 2, 2, 3, 4, 2, 5],
    wedge15: [0, 1, 2, 2, 3, 4, 5, 5, 6, 7, 2, 8, 9, 10, 5, 11, 12, 13, 14, 14], pyr13: [0, 1, 2, 3, 4, 4, 4, 4, 5, 6, 7, 8, 4, 4, 4, 4, 9, 10, 11, 12]
  };
  const FACENO = { hex8: [1, 6, 2, 3, 4, 5], wedge6: [1, 6, 2, 3, 5], pyr5: [1, 2, 3, 4, 5], tet4: [1, 2, 3, 4], quad4: [1, 2, 3, 4], tri3: [1, 2, 4] }; Object.assign(FACENO, { hex20: FACENO.hex8, wedge15: FACENO.wedge6, pyr13: FACENO.pyr5, tet10: FACENO.tet4, quad8: FACENO.quad4, tri6: FACENO.tri3 });
  const SOLIDNO = { tet4: [285, 278], tet10: [187, 291], hex8: [185, 70], wedge6: [185, 70], pyr5: [185, 70], hex20: [186, 90], wedge15: [186, 90], pyr13: [186, 90], quad4: [182, 55], tri3: [182, 55], quad8: [183, 77], tri6: [183, 77], shl4: [181, 131], shl3: [181, 131], beam2: [188, 33] };
  D.write = async function (doc, geom, mesh, result, res, o) {
    void result; void res; void o; const out = [], left = [], w = (...a) => out.push(a.map((x) => (typeof x === 'number' ? String(+x.toPrecision(12)) : x)).join(',')), C = (v) => v - 273.15, pad = (v, n) => String(v).padStart(n), miss = (n, why) => left.push('! Not written: ' + n + ' - ' + why);
    const parts = doc.parts.filter((p) => !p.suppressed), num = new Map(parts.map((p, i) => [p.id, i + 1])), matNo = new Map(doc.materials.map((m, i) => [m.id, i + 1])), heatOnly = doc.analyses.length > 0 && doc.analyses.every((a) => heatType(a.type)), v1 = (v, t) => (v == null ? 0 : TR.val(v, t == null ? 1 : t));
    out.push('/TITLE,' + doc.name.replace(/[\n!$]/g, ' ').slice(0, 70), '! Written by Cribwork. Metres, newtons, pascals, kilograms, seconds, degrees Celsius.', '/UNITS,SI', '/PREP7', 'TOFFST,273.15');
    for (const m of doc.materials) {
      const n = matNo.get(m.id); if (!parts.some((p) => p.mat === m.id)) continue; out.push('! ' + m.name);
      const put = (l, v, k) => { if (v == null) return; if (typeof v === 'number') w('MP', l, n, v * (k || 1)); else { out.push('MPTEMP'); v.tab.forEach((r, i) => w('MPTEMP', i + 1, C(r[0]))); v.tab.forEach((r, i) => w('MPDATA', l, n, i + 1, r[1] * (k || 1))); } };
      if (m.ortho) { const q = m.ortho[0]; ['EX', 'EY', 'EZ', 'PRXY', 'PRYZ', 'PRXZ', 'GXY', 'GYZ', 'GXZ'].forEach((l, i) => w('MP', l, n, q[i])); } else { put('EX', m.E); put('PRXY', m.nu); } put('DENS', m.rho); put('ALPX', m.alpha); w('MP', 'REFT', n, C(m.Tref)); put('KXX', m.k); put('C', m.cp);
      if (m.hyper !== 'none' && m.hc) { const h = { neo: 'NEO', mr2: 'MOONEY', mr5: 'MOONEY', yeoh: 'YEOH', ogden1: 'OGDEN' }[m.hyper], c = m.hc.map((r) => r[0]), np = { mr2: 2, mr5: 5, yeoh: 3, ogden1: 1 }[m.hyper] || ''; w('TB', 'HYPER', n, 1, np, h); w('TBDATA', 1, ...c.concat(m.d1 || 0)); } else if (m.plastic === 'bilinear') { w('TB', m.hard === 'kin' ? 'BKIN' : 'BISO', n, 1, 2); w('TBDATA', 1, m.Sy, m.Et); } else if (m.plastic === 'multi' && m.curve) { w('TB', 'PLASTIC', n, 1, m.curve.length, m.hard === 'kin' ? 'KINH' : 'MISO'); m.curve.forEach((r) => w('TBPT', 'DEFI', r[0], r[1])); }
    }
    /* element types, sections, nodes, elements */
    const types = new Map(); let nx = mesh.nn; const extra = [];
    for (const b of mesh.blocks) { const p = parts.find((q) => q.id === b.part), k = b.type.replace(/^wedge6$|^pyr5$/, 'hex8').replace(/^wedge15$|^pyr13$/, 'hex20').replace(/^tri3$/, 'quad4').replace(/^tri6$/, 'quad8').replace('shl3', 'shl4') + '|' + (b.flat || ''); if (!types.has(k)) { types.set(k, types.size + 1); const id = types.get(k); w('ET', id, SOLIDNO[b.type][heatOnly ? 1 : 0]); if (b.flat) w('KEYOPT', id, 3, { pstress: 3, axi: 1, pstrain: 2 }[b.flat]); } b.t = types.get(k); void p; }
    for (const p of parts) {
      const n = num.get(p.id); if (p.kind === 'surface' && p.flat && p.flat !== 'shell') w('R', n, p.thick); else if (p.kind === 'surface') { w('SECTYPE', n, 'SHELL'); w('SECDATA', p.thick, matNo.get(p.mat)); if (p.shellOff !== 'mid') w('SECOFFSET', p.shellOff.toUpperCase()); } else if (p.kind === 'line') { const d = (p.dims || []).map((r) => (Array.isArray(r) ? r[0] : r)), sc = TR.mat.section(p), S1 = { circ: ['CSOLID', d[0]], pipe: ['CTUBE', d[0] - d[1], d[0]], rect: ['RECT', d[0], d[1]], box: ['HREC', d[0], d[1], d[2], d[2], d[2], d[2]], I: ['I', d[0], d[0], d[1], d[3], d[3], d[2]], C: ['CHAN', d[0], d[0], d[1], d[3], d[3], d[2]], L: ['L', d[0], d[1], d[2], d[2]], T: ['T', d[0], d[1], d[3], d[2]], user: ['ASEC', sc.A, sc.Iy, 0, sc.Iz, 0, sc.J] }[p.sec]; w('SECTYPE', n, 'BEAM', S1[0]); w('SECDATA', ...S1.slice(1)); }
    }
    const e13 = (v) => { const [m, e] = v.toExponential(13).split('e'); return (m + 'E' + e[0] + e.slice(1).padStart(2, '0')).padStart(21); };
    const el = []; let en = 0; for (const b of mesh.blocks) { const E = TR.ET[b.type], p = parts.find((q) => q.id === b.part), map = TO20[b.type] || Array.from({ length: E.npe }, (_, i) => i); let k = 0; if (b.type === 'beam2') { const i = b.conn[0], j = b.conn[1], X = mesh.X, up = p.up || [0, 0, 1], l = Math.hypot(X[3 * j] - X[3 * i], X[3 * j + 1] - X[3 * i + 1], X[3 * j + 2] - X[3 * i + 2]) * 1e4; extra.push([++nx, [0, 1, 2].map((c) => X[3 * i + c] + up[c] * l)]); k = nx; }
      for (let e = 0; e < b.ne; e++) { const ns = map.map((i) => b.conn[e * E.npe + i] + 1).concat(k || []), head = [matNo.get(p.mat) || 1, b.t, num.get(p.id), num.get(p.id), 0, 0, 0, 0, ns.length, 0, ++en]; el.push(head.concat(ns.slice(0, 8)).map((v) => pad(v, 9)).join('')); if (ns.length > 8) el.push(ns.slice(8).map((v) => pad(v, 9)).join('')); } delete b.t; }
    out.push('NBLOCK,6,SOLID', '(3i9,6e21.13e2)'); for (let i = 0; i < mesh.nn; i++) out.push(pad(i + 1, 9) + '        0        0' + e13(mesh.X[3 * i]) + e13(mesh.X[3 * i + 1]) + e13(mesh.X[3 * i + 2])); for (const [i, p] of extra) out.push(pad(i, 9) + '        0        0' + p.map(e13).join('')); out.push('N,R5.3,LOC,       -1,', 'EBLOCK,19,SOLID', '(19i9)', ...el, '       -1');
    for (const c of doc.connections.filter((x) => !x.off)) miss('“' + c.name + '”', 'connections between parts have to be made again');
    /* analyses: supports as D, pressures as SFE, everything else as the forces it puts on the nodes */
    let nc = 0; const group = (nodes) => { const n = 'SET' + ++nc; out.push('CMBLOCK,' + n + ',NODE,' + nodes.length, '(8i10)'); for (let i = 0; i < nodes.length; i += 8) out.push(Array.from(nodes.slice(i, i + 8), (x) => pad(x + 1, 10)).join('')); out.push('CMSEL,S,' + n); }, pick = (sc) => TR.mesh.pick(doc, geom, mesh, sc);
    let first = true;
    for (const a of doc.analyses.filter((x) => !x.off)) {
      const T = { static: 'STATIC', modal: 'MODAL', harmonic: 'HARMIC', transient: 'TRANS', buckling: 'BUCKLE', thermal: 'STATIC', thermalT: 'TRANS' }[a.type], s = a.set, heat = heatType(a.type); if (!T) { miss('“' + a.name + '”', 'this kind of analysis has no plain counterpart'); continue; } if (heat && !heatOnly) { miss('“' + a.name + '”', 'a heat analysis is written only when the project has no other kind'); continue; }
      out.push('FINISH', '/SOLU', '! ' + a.name); if (!first) out.push('ALLSEL', 'LSCLEAR,ALL'); first = false; out.push('ANTYPE,' + T); const end = a.type === 'transient' || a.type === 'thermalT' ? s.tEnd : s.steps > 1 && s.endTimes ? s.endTimes[s.endTimes.length - 1][0] : 1;
      if (a.from && !heatType((doc.analyses.find((x) => x.id === a.from) || {}).type)) out.push('PSTRES,ON'); if (a.type === 'static') { out.push('NLGEOM,' + (s.large ? 'ON' : 'OFF')); if (s.large || s.sub0 > 1) w('NSUBST', s.sub0, s.subMax, s.subMin); if (s.steps > 1) miss('load steps of “' + a.name + '”', 'only the final values are written'); if (doc.analyses.some((x) => x.from === a.id && ['modal', 'buckling'].includes(x.type))) out.push('PSTRES,ON'); } if (a.type === 'modal') w('MODOPT', 'LANB', s.nModes, s.fMin, s.fMax || ''); if (a.type === 'buckling') w('BUCOPT', 'LANB', s.nModes); if (a.type === 'harmonic') { w('HARFRQ', s.f0, s.f1); w('NSUBST', s.nf); w('HROPT', s.method === 'full' ? 'FULL' : 'MSUP'); w('DMPRAT', s.zeta); } if (a.type === 'transient' || a.type === 'thermalT') { w('TIME', s.tEnd); w('DELTIM', s.dt); if (a.type === 'transient') w('NLGEOM', s.large ? 'ON' : 'OFF'); }
      let sys = null; const nodal = async (l) => { if (!sys) sys = await TR.fe.build(doc, geom, mesh, a, { results: {}, assets: {}, progress() {}, async tick() {} }); const f = sys.loadFull(end, { only: l.id }), F1 = Object.keys(FORCES); let any = false; for (let i = 0; i < mesh.nn; i++) for (let k = 0; k < Math.min(6, sys.off[i + 1] - sys.off[i]); k++) { const v = f[sys.off[i] + k]; if (Math.abs(v) > 1e-12) { any = true; w('F', i + 1, F1[k], v); } } if (!any) miss('“' + l.name + '”', 'it puts no force on the mesh'); };
      for (const l of a.loads.filter((x) => !x.off)) {
        out.push('! ' + l.name); if (Object.values(l).some((v) => v && v.tab)) out.push('! Its value changes with time; the last one is written.'); const sided = (lab, v, v2) => { const p = pick(l.scope); if (!p.facets.length) return false; for (const f of p.facets) for (let i = 0; i < f.n; i++) { const e = f.elem[i], b = mesh.blocks.find((q) => e >= q.e0 && e < q.e0 + q.ne), k = TR.ET[b.type].shell ? 2 : FACENO[b.type][f.side[i]]; w('SFE', e + 1, k, lab, lab === 'CONV' ? 1 : '', v); if (v2 != null) w('SFE', e + 1, k, lab, 2, v2); } return true; };
        switch (l.kind) {
          case 'fixed': group(pick(l.scope).nodes); out.push('D,ALL,ALL,0', 'ALLSEL'); break;
          case 'disp': if (l.cs !== 'global') { miss('“' + l.name + '”', 'its axes are turned'); break; } group(pick(l.scope).nodes); for (const [k, d] of [['ux', 'UX'], ['uy', 'UY'], ['uz', 'UZ']]) if (l[k] != null) w('D', 'ALL', d, v1(l[k], end)); out.push('ALLSEL'); break;
          case 'fixedRot': group(pick(l.scope).nodes); for (const [k, d] of [['rx', 'ROTX'], ['ry', 'ROTY'], ['rz', 'ROTZ']]) if (l[k]) w('D', 'ALL', d, 0); out.push('ALLSEL'); break;
          case 'simpleSup': group(pick(l.scope).nodes); out.push('D,ALL,UX,0,,,,UY,UZ', 'ALLSEL'); break;
          case 'frictionless': { const sc = l.scope.kind === 'named' ? doc.named.find((q) => q.id === l.scope.id).scope : l.scope; for (const [pi, fi] of sc.items || []) { const g = geom.parts.find((q) => q.id === pi), f = sc.kind === 'face' && g && g.faces[fi], k = f && f.n ? f.n.findIndex((c) => Math.abs(c) > 1 - 1e-6) : -1; if (k < 0) { miss('a face of “' + l.name + '”', 'it isn’t square to an axis'); continue; } group(pick({ kind: 'face', items: [[pi, fi]] }).nodes); w('D', 'ALL', DOF[k], 0); out.push('ALLSEL'); } break; }
          case 'pressure': if (l.dirBy !== 'vector' && !TR.isSpatial(l.p) && sided('PRES', v1(l.p, end))) break; await nodal(l); break;
          case 'gravity': w('ACEL', ...v3.mul(v3.unit(l.dir), -TR.g0)); break; case 'accel': w('ACEL', ...TR.loadVec(l, end)); break; case 'rotvel': if (v3.len(l.o || [0, 0, 0]) > 1e-9) { miss('“' + l.name + '”', 'its axis doesn’t pass through the origin'); break; } w('OMEGA', ...v3.mul(v3.unit(l.dir), v1(l.w, end))); break;
          case 'tempLoad': if (l.scope && l.scope.kind !== 'all') { group(pick(l.scope).nodes); w('BF', 'ALL', 'TEMP', C(v1(l.T, end))); out.push('ALLSEL'); } else w('BFUNIF', 'TEMP', C(v1(l.T, end))); break;
          case 'temp': group(pick(l.scope).nodes); w('D', 'ALL', 'TEMP', C(v1(l.T, end))); out.push('ALLSEL'); break; case 'convection': if (!sided('CONV', v1(l.h, end), C(v1(l.T, end)))) miss('“' + l.name + '”', 'convection on an edge'); break; case 'heatFlux': if (!sided('HFLUX', v1(l.q, end))) miss('“' + l.name + '”', 'it is not on faces'); break; case 'insulated': break;
          case 'heatFlow': { const n = pick(l.scope).nodes; out.push('! The heat is shared evenly by the nodes.'); group(n); w('F', 'ALL', 'HEAT', v1(l.Q, end) / n.length); out.push('ALLSEL'); break; } case 'heatGen': { const p = pick(l.scope); for (const e of p.elems || []) w('BFE', e + 1, 'HGEN', '', v1(l.g, end)); break; }
          case 'force': case 'remoteForce': case 'moment': case 'bearing': case 'linePressure': case 'hydro': case 'rotacc': await nodal(l); break;
          default: miss('“' + l.name + '”', 'a ' + S.load[l.kind].label.toLowerCase() + ' has no plain counterpart');
        }
      }
      out.push('ALLSEL', 'SOLVE');
    }
    out.push('FINISH', '/POST1', 'SET,LAST', heatOnly ? 'PLNSOL,TEMP' : 'PLNSOL,S,EQV'); if (left.length) out.splice(5, 0, ...left);
    return out.join('\n') + '\n';
  };

  /* the page keeps its console decks here, in the worker, where geometry and contact search are loaded */
  const open = new Map(), jobs = (TR.jobs = TR.jobs || {});
  jobs['apdl.line'] = async ({ sid, text, units }) => { if (!open.has(sid)) open.set(sid, D.session({ units, name: 'Typed deck' })); return { out: open.get(sid).line(text) }; };
  jobs['apdl.build'] = async ({ sid }) => { const s = open.get(sid); if (!s) TR.fail('Nothing has been typed yet.'); return { out: s.build() }; };
  jobs['apdl.drop'] = async ({ sid }) => { open.delete(sid); return { out: true }; };
  jobs['apdl.read'] = async ({ text, name, units }) => ({ out: D.read(text, { name, units }) });
})();
